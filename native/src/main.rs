mod app;
const DOCUMENT_LIMIT: usize = 32;
mod cloth;
mod collection_cli;
mod compositor;
mod cut;
mod dynamics;
mod editor;
mod effects;
mod environment;
mod files;
#[cfg(target_os = "macos")]
mod finder;
mod flight;
mod frame_check;
mod gallery;
mod gltf_io;
mod gpu;
#[path = "../packaging/icon.rs"]
mod icon;
mod lathe;
mod lettering;
mod loggia;
mod mesh;
mod modifiers;
mod motion;
mod motion_array;
mod motion_check;
mod movie_reader;
mod paint;
mod picking;
mod rig;
mod scene;
mod sculpt;
mod solid;
mod sweep;
mod texture;
mod topology;
mod trace;

use eframe::wgpu;
use scene::Scene;
use std::{path::Path, process::ExitCode, time::Instant};

fn dimensions(width: &str, height: &str) -> Result<(u32, u32), String> {
    let parse = |v: &str| {
        v.parse::<u32>()
            .ok()
            .filter(|x| (1..=4096).contains(x))
            .ok_or("Dimensions must be between 1 and 4096")
    };
    let (w, h) = (parse(width)?, parse(height)?);
    if w * h > 4096 * 2160 {
        return Err("Image exceeds the 4K pixel budget".into());
    }
    Ok((w, h))
}

fn trace_options(
    width: &str,
    height: &str,
    samples: &str,
    bounces: &str,
    denoise: bool,
) -> Result<trace::Options, String> {
    let options = trace::Options {
        size: [
            width
                .parse()
                .map_err(|_| "Use an integer width from 1 to 4096")?,
            height
                .parse()
                .map_err(|_| "Use an integer height from 1 to 4096")?,
        ],
        samples: samples
            .parse()
            .map_err(|_| "Use an integer sample count from 1 to 1024")?,
        bounces: bounces
            .parse()
            .map_err(|_| "Use an integer bounce limit from 1 to 12")?,
        motion_steps: 32,
        shutter: 0,
        denoise,
    };
    options.validate()?;
    Ok(options)
}

fn offscreen() -> Result<(wgpu::Device, wgpu::Queue), String> {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))
            .map_err(|e| e.to_string())?;
    pollster::block_on(adapter.request_device(&Default::default())).map_err(|e| e.to_string())
}

fn animation_target(flag: &str, out: &Path) -> Result<(), String> {
    let ext = files::extension(out);
    if flag.contains("mov") {
        if ext != "mov" {
            return Err("Choose a .mov filename".into());
        }
    } else if !matches!(ext.as_str(), "png" | "apng") {
        return Err("Choose a .png or .apng filename".into());
    }
    if out.try_exists().map_err(|e| e.to_string())? {
        return Err("Choose an unused animation filename".into());
    }
    Ok(())
}

fn object_index(scene: &Scene, name: &str) -> Result<usize, String> {
    let mut matches = scene
        .objects
        .iter()
        .enumerate()
        .filter(|(_, o)| o.name == name);
    let (i, _) = matches
        .next()
        .ok_or_else(|| format!("No object named {name}"))?;
    if matches.next().is_some() {
        return Err(format!(
            "More than one object named {name}. Use unique names."
        ));
    }
    Ok(i)
}

fn select_objects(ed: &mut editor::Editor, names: &[String]) -> Result<(), String> {
    let mut selected = std::collections::BTreeSet::new();
    for name in names {
        let i = object_index(&ed.state.scene, name)?;
        if !ed.state.scene.objects[i].visible || !selected.insert(i) {
            return Err("Choose distinct visible objects".into());
        }
    }
    ed.state.select_visible(selected);
    Ok(())
}

fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [flag,path,out] if flag=="--save-composite"=>{
            if files::extension(Path::new(out))!="json" {return Err("Choose an unused .json output path".into());}
            let scene=files::load(Path::new(path))?;
            files::save_composite(&scene.composite, Path::new(out))?;
        }
        [flag,path,source,out] if flag=="--composite"=>{
            if files::extension(Path::new(out))!="noetic" {return Err("Choose an unused .noetic output path".into());}
            let mut scene=files::load(Path::new(path))?;
            scene.composite=match source.as_str(){
                "@prism"=>compositor::Composite::prism(),
                "@clear"=>Default::default(),
                _ if files::extension(Path::new(source))=="json"=> {
                    let doc:serde_json::Value=serde_json::from_reader(files::input(Path::new(source))?).map_err(|e|e.to_string())?;
                    if !doc.get("layers").is_some_and(|v|v.is_array()){return Err("Expected composite JSON with a layers array".into());}
                    serde_json::from_value(doc).map_err(|e|e.to_string())?
                }
                _=>return Err("Choose @prism, @clear or a composite JSON file".into()),
            };
            files::save(&scene,Path::new(out),false)?;
        }
        [flag, path] if flag == "--collections" => collection_cli::list(Path::new(path))?,
        [flag, path, out, command @ ..] if flag == "--collection" => {
            collection_cli::edit(Path::new(path), Path::new(out), command)?;
        }
        [flag, path, out, first, last, start, end, step, tracks @ ..]
            if flag == "--retime" && !tracks.is_empty() =>
        {
            use editor::retime::{self, Scope, Settings};
            if files::extension(Path::new(out)) != "noetic" {
                return Err("Choose an unused .noetic output path".into());
            }
            let frame = |value: &str| {
                value
                    .parse::<u32>()
                    .map_err(|_| format!("Invalid frame {value}"))
            };
            let stagger = step
                .parse::<i32>()
                .map_err(|_| "Expected a signed frame stagger")?;
            let mut ed = editor::Editor::new(files::load(Path::new(path))?);
            let scope = match tracks {
                [name] if name == "@camera" => {
                    if stagger != 0 {
                        return Err("Use zero stagger for the camera".into());
                    }
                    Scope::Camera
                }
                [name] if name == "@all" => {
                    ed.state.select_visible(0..ed.state.scene.objects.len());
                    Scope::Selection
                }
                _ => {
                    if let [name] = tracks
                        && let Some(path) = name.strip_prefix("@collection:")
                    {
                        ed.select_collection(collection_cli::branch(path)?)?;
                    } else {
                        select_objects(&mut ed, tracks)?;
                    }
                    Scope::Selection
                }
            };
            retime::apply(
                &mut ed,
                Settings {
                    scope,
                    first: frame(first)?,
                    last: frame(last)?,
                    start: frame(start)?,
                    end: frame(end)?,
                    stagger,
                },
            )?;
            files::save(&ed.state.scene, Path::new(out), false)?;
            println!("{}", ed.status);
        }
        [flag, path, out, active, others @ ..]
            if (flag == "--join" && !others.is_empty())
                || (flag == "--separate" && others.is_empty()) =>
        {
            use editor::{Editor, MeshOperation};
            if files::extension(Path::new(out)) != "noetic" {
                return Err("Choose an unused .noetic output path".into());
            }
            let scene = files::load(Path::new(path))?;
            let mut selected = std::collections::BTreeSet::new();
            let target = object_index(&scene, active)?;
            for name in std::iter::once(active).chain(others) {
                let i = object_index(&scene, name)?;
                if !scene.objects[i].visible || !selected.insert(i) {
                    return Err("Choose distinct visible meshes".into());
                }
            }
            let mut ed = Editor::new(scene);
            ed.state.select(Some(target));
            ed.state.select_visible(selected);
            let operation = if flag == "--join" {
                MeshOperation::Join
            } else {
                MeshOperation::LooseParts
            };
            ed.assemble_mesh(operation)?;
            files::save(&ed.state.scene, Path::new(out), false)?;
            println!("{}", ed.status);
        }
        [flag, path, recipe, out] if flag == "--sweep" => {
            if files::extension(Path::new(out)) != "noetic" {
                return Err("Choose an unused .noetic output path".into());
            }
            let scene = if path == "@empty" {
                Scene::empty()
            } else {
                files::load(Path::new(path))?
            };
            let mut ed = editor::Editor::new(scene);
            let recipe: sweep::Sweep = files::load_recipe(Path::new(recipe))?;
            ed.commit_sweep(
                None,
                ed.generation,
                &recipe,
                recipe.profile == sweep::Profile::Round,
            )?;
            files::save(&ed.state.scene, Path::new(out), false)?;
        }
        [flag, path, name, recipe, out] if flag == "--follow" || flag == "--follow-sweep" => {
            if files::extension(Path::new(out)) != "noetic" {
                return Err("Choose an unused .noetic output path".into());
            }
            let mut scene = files::load(Path::new(path))?;
            let target = if name == "@camera" {
                flight::Target::Camera
            } else {
                flight::Target::Object(object_index(&scene, name)?)
            };
            let recipe = if flag == "--follow-sweep" {
                let id = object_index(&scene, recipe)?;
                if target == flight::Target::Object(id) {
                    return Err("Choose a different object to travel along the sweep".into());
                }
                flight::Path::from_sweep(&scene, id)?
            } else {
                flight::Path::load(Path::new(recipe))?
            };
            flight::apply(&mut scene, target, &recipe)?;
            files::save(&scene, Path::new(out), false)?;
        }
        [flag, path, name, image, out] if flag == "--finish" => {
            if files::extension(Path::new(out)) != "noetic" {
                return Err("Choose an unused .noetic output path".into());
            }
            let mut scene = files::load(Path::new(path))?;
            let i = object_index(&scene, name)?;
            scene.objects[i].set_finish(texture::FinishMap::load(Path::new(image))?)?;
            files::save(&scene, Path::new(out), false)?;
        }
        [flag, path, target, operation, source, out] if flag == "--boolean" => {
            use solid::Operation;
            let mut scene = files::load(Path::new(path))?;
            let op = match operation.as_str() {
                "difference" => Operation::Difference,
                "union" => Operation::Union,
                "intersection" => Operation::Intersection,
                _ => return Err("Choose difference, union or intersection".into()),
            };
            let i = object_index(&scene, target)?;
            let j = object_index(&scene, source)?;
            let mut stack = scene.objects[i].modifiers.clone();
            stack.push(modifiers::boolean_snapshot(
                &scene.objects[i],
                &scene.objects[j],
                op,
            )?);
            scene.objects[i].set_modifiers(stack)?;
            scene.objects[i].smooth = false;
            scene.objects[j].visible = false;
            files::save(&scene, Path::new(out), false)?;
        }
        [flag, path, mode, out] if flag == "--film" => {
            let mut scene = files::load(Path::new(path))?;
            scene.transparent_background = match mode.as_str() {
                "transparent" => true,
                "opaque" => false,
                _ => return Err("Choose transparent or opaque for --film".into()),
            };
            files::save(&scene, Path::new(out), false)?;
        }
        [
            flag,
            path,
            out,
            width,
            height,
            samples,
            bounces,
            first,
            last,
            angle,
            steps @ ..,
        ] if matches!(
            flag.as_str(),
            "--trace-apng" | "--trace-apng-raw" | "--trace-mov" | "--trace-mov-raw"
        ) && steps.len() <= 1 =>
        {
            let mut options =
                trace_options(width, height, samples, bounces, !flag.ends_with("-raw"))?;
            if let Some(limit) = steps.first() {
                options.motion_steps = limit
                    .parse()
                    .map_err(|_| "Use an integer temporal sample limit")?;
            }
            options.shutter = angle
                .parse()
                .map_err(|_| "Use an integer shutter angle from 0 to 360")?;
            options.validate()?;
            let path_out = Path::new(out);
            animation_target(flag, path_out)?;
            let start = first
                .parse::<u32>()
                .map_err(|_| "Use an integer start frame")?;
            let end = last
                .parse::<u32>()
                .map_err(|_| "Use an integer end frame")?;
            let mut scene = files::load(Path::new(path))?;
            scene.grid = false;
            let (device, queue) = offscreen()?;
            let output = trace::Animation {
                path: path_out,
                replace: false,
                frames: start..=end,
                cancelled: &std::sync::atomic::AtomicBool::new(false),
                file_stop: &std::sync::Mutex::new(false),
            };
            let started = Instant::now();
            trace::animation(&device, &queue, &mut scene, options, output, |_| {})?;
            println!(
                "Path traced frames {start}–{end} at {} fps in {:.3?}",
                scene.fps,
                started.elapsed()
            );
        }
        [flag, path, out, width, height, samples, bounces, extra @ ..]
            if matches!(flag.as_str(), "--trace" | "--trace-raw") && extra.len() <= 3 =>
        {
            let mut options = trace_options(width, height, samples, bounces, flag == "--trace")?;
            if let Some(limit) = extra.get(2) {
                options.motion_steps = limit
                    .parse()
                    .map_err(|_| "Use an integer temporal sample limit")?;
            }
            if let Some(angle) = extra.get(1) {
                options.shutter = angle
                    .parse()
                    .map_err(|_| "Use an integer shutter angle from 0 to 360")?;
                options.validate()?;
            }
            let [w, h] = options.size;
            let dest = Path::new(out);
            let ext = files::extension(dest);
            if !matches!(ext.as_str(), "png" | "exr") || dest.exists() {
                return Err("Choose an unused PNG or EXR filename".into());
            }
            let mut scene = files::load(Path::new(path))?;
            scene.grid = false;
            if let Some(frame) = extra.first() {
                let f = frame
                    .parse()
                    .ok()
                    .filter(|v| (1..=scene.end).contains(v))
                    .ok_or("Invalid frame")?;
                scene.seek(f)?;
            }
            let (device, queue) = offscreen()?;
            let started = Instant::now();
            let image = trace::render(
                &device,
                &queue,
                &scene,
                options,
                &std::sync::atomic::AtomicBool::new(false),
                None,
            )?;
            let elapsed = started.elapsed();
            if let Some(error) = &image.denoise_error {
                eprintln!("Denoising failed. Saving the raw path trace. {error}");
            }
            if ext == "exr" {
                files::open_exr(
                    dest,
                    &image.linear,
                    [w, h],
                    scene.transparent_background,
                    false,
                    &std::sync::Mutex::new(false),
                )?;
            } else {
                files::png(dest, &image.rgba, w, h, false)?;
            }
            println!(
                "Path traced {} × {} with {} samples and a {} bounce limit in {:.3?} before file encoding",
                w, h, options.samples, options.bounces, elapsed
            );
        }
        [flag] if flag == "--version" => println!("NoeticEngine {}", env!("CARGO_PKG_VERSION")),
        [flag, path, frames, fps, extra @ ..]
            if matches!(flag.as_str(), "--check-apng" | "--check-mov")
                && extra.len() <= 2
                && extra
                    .iter()
                    .all(|s| matches!(s.as_str(), "--loop" | "--alpha"))
                && (extra.len() < 2 || extra[0] != extra[1]) =>
        {
            let frames = frames
                .parse()
                .map_err(|_| "Choose an integer frame count")?;
            let fps = fps.parse().map_err(|_| "Choose an integer playback rate")?;
            println!(
                "{}",
                if flag == "--check-mov" {
                    frame_check::check_movie(
                        Path::new(path),
                        frames,
                        fps,
                        extra.iter().any(|s| s == "--loop"),
                        extra.iter().any(|s| s == "--alpha"),
                    )?
                } else if extra.iter().any(|s| s == "--alpha") {
                    frame_check::check_alpha(
                        Path::new(path),
                        frames,
                        fps,
                        extra.iter().any(|s| s == "--loop"),
                    )?
                } else {
                    frame_check::check(Path::new(path), frames, fps, !extra.is_empty())?
                }
            );
        }
        [flag, path, frame, out] if flag == "--mov-frame" => {
            let mut movie = movie_reader::Movie::open(Path::new(path))?;
            let frame = frame.parse().map_err(|_| "Use an integer frame number")?;
            let [w, h] = movie.size();
            let dest = Path::new(out);
            if files::extension(dest) != "png" {
                return Err("Choose a .png filename".into());
            }
            files::png(dest, &movie.read(frame)?, w, h, false)?;
        }
        [flag] if flag == "--gallery" => {
            for (id, title, _) in gallery::STUDIES {
                println!("{id}  {title}");
            }
        }
        [flag, id, out] if flag == "--gallery" => {
            files::save(&gallery::build(id)?, Path::new(out), false)?
        }
        [flag] if flag == "--help" => println!(
            "NoeticEngine [project.noetic|scene.glb|edit.noeticcut|movie.mov]\n  --express NEW_FOLDER\n  --overlay BASE.noeticcut SOURCE.noetic|CLIP.mov SETTINGS.json OUT.noeticcut\n  --assemble OUT.noeticcut FPS DISSOLVE_FRAMES PROJECT.noetic|CLIP.mov...\n  --demo FILE\n  --join FILE OUT.noetic ACTIVE OTHER...\n  --separate FILE OUT.noetic OBJECT\n  --save-composite FILE OUT.json\n  --composite FILE @prism|@clear|LOOK.json OUT.noetic\n  --collections FILE\n  --collection FILE OUT.noetic assign PATH OBJECT...\n  --collection FILE OUT.noetic rename FROM TO\n  --collection FILE OUT.noetic show|hide PATH\n  --retime FILE OUT.noetic FIRST LAST START END STAGGER @camera|@all|@collection:PATH|OBJECT...\n  Use / for the scene root. Collection visibility and retiming include descendants.\n  --sweep FILE|@empty SHAPE.json OUT.noetic\n  --follow-sweep FILE OBJECT|@camera SWEEP OUT.noetic\n  --follow FILE OBJECT|@camera PATH.json OUT.noetic\n  --finish FILE OBJECT MAP.png OUT.noetic\n  --boolean FILE TARGET difference|union|intersection CUTTER OUT.noetic\n  --film FILE opaque|transparent OUT.noetic\n  --text|--cascade TEXT OUT.noetic\n  --light-world FILE studio|coast|MAP.exr|MAP.png|MAP.jpg OUT.noetic\n  --save-world FILE OUT.exr\n  --physics FILE\n  --pendulum FILE\n  --drape FILE\n  --bake-cloth FILE OUT.noetic\n  --bake-physics FILE OUT.noetic\n  --gallery [ID OUT.noetic]\n  --check-mov FILE.mov FRAMES FPS [--loop] [--alpha]\n  --mov-frame FILE.mov FRAME OUT.png\n  --check-apng FILE.png FRAMES FPS [--loop] [--alpha]\n  --loggia FILE\n  --walk FILE\n  --lotus FILE\n  --import FILE.glb OUT.noetic [FPS [CLIP]]\n  --render FILE OUT.png WIDTH HEIGHT [FRAME]\n  --exr FILE OUT.exr WIDTH HEIGHT [FRAME]\n  --trace|--trace-raw FILE OUT.png|OUT.exr WIDTH HEIGHT SAMPLES BOUNCES [FRAME [SHUTTER_DEGREES [POSES]]]\n  --trace-mov|--trace-mov-raw FILE OUT.mov WIDTH HEIGHT SAMPLES BOUNCES START END SHUTTER_DEGREES [POSES]\n  --trace-apng|--trace-apng-raw FILE OUT.png WIDTH HEIGHT SAMPLES BOUNCES START END SHUTTER_DEGREES [POSES]\n  --check-motion FILE [--loop]\n  --benchmark FILE COUNT WIDTH HEIGHT\n  --benchmark-png FILE COUNT WIDTH HEIGHT\n  --mov FILE OUT.mov WIDTH HEIGHT\n  --apng FILE OUT.png WIDTH HEIGHT\n  --sequence FILE FOLDER WIDTH HEIGHT\n  --exr-sequence FILE FOLDER WIDTH HEIGHT\n  --convert FILE OUT.glb\n  --convert FILE OUT.obj [FRAME]"
        ),
        [flag, path, source, out] if flag == "--light-world" => {
            let mut scene = files::load(Path::new(path))?;
            let map = match source.as_str() {
                "studio" => environment::presets::studio(),
                "coast" => environment::presets::coast(),
                file => environment::Panorama::load(Path::new(file))?,
            };
            scene.environment = Some(environment::Environment::new(map));
            files::save(&scene, Path::new(out), false)?;
        }
        [flag, path, out] if flag == "--save-world" => {
            if files::extension(Path::new(out)) != "exr" {
                return Err("Choose a .exr filename".into());
            }
            let scene = files::load(Path::new(path))?;
            let env = scene
                .environment
                .as_ref()
                .ok_or("This scene has no panorama")?;
            env.map().save_exr(Path::new(out), false)?;
        }
        [flag, text, path] if matches!(flag.as_str(), "--text" | "--cascade") => {
            let output = if flag == "--text" {
                lettering::Output::Text
            } else {
                lettering::Output::Cascade
            };
            files::save(&lettering::project(text, output)?, Path::new(path), false)?;
        }
        [flag, path] if flag == "--demo" => files::save(&Scene::default(), Path::new(path), false)?,
        [flag, path] if flag == "--pendulum" => {
            files::save(&dynamics::pendulum(), Path::new(path), false)?
        }
        [flag, path] if flag == "--physics" => {
            files::save(&dynamics::demo(), Path::new(path), false)?
        }
        [flag, path] if flag == "--drape" => {
            let mut scene = gallery::drape()?;
            cloth::bake(&mut scene, |_| true)?;
            files::save(&scene, Path::new(path), false)?;
        }
        [flag, path, out] if flag == "--bake-cloth" => {
            let mut scene = files::load(Path::new(path))?;
            cloth::bake(&mut scene, |_| true)?;
            files::save(&scene, Path::new(out), false)?;
            println!("Baked cloth over {} frames at {} fps", scene.end, scene.fps);
        }
        [flag, path, out] if flag == "--bake-physics" => {
            let mut scene = files::load(Path::new(path))?;
            dynamics::bake(&mut scene)?;
            files::save(&scene, Path::new(out), false)?;
            println!("Baked {} frames at {} fps", scene.end, scene.fps);
        }
        [flag, path] if flag == "--walk" => files::save(&motion::walk(), Path::new(path), false)?,
        [flag, path] if flag == "--lotus" => files::save(&rig::lotus(), Path::new(path), false)?,
        [flag, path] if flag == "--loggia" => {
            files::save(&loggia::loggia(), Path::new(path), false)?
        }
        [flag, path, extra @ ..]
            if flag == "--check-motion" && (extra.is_empty() || extra == ["--loop"]) =>
        {
            let scene = files::load(Path::new(path))?;
            let report = motion_check::check(&scene, !extra.is_empty())?;
            println!("{}", report.text());
            if !report.passed() {
                return Err("Motion checks failed".into());
            }
        }
        [flag, path, out, extra @ ..] if flag == "--import" && extra.len() <= 2 => {
            let fps = extra
                .first()
                .map_or(Ok(30), |v| v.parse::<u32>())
                .map_err(|_| "FPS must be an integer")?;
            let clip = extra
                .get(1)
                .map_or(Ok(1), |v| v.parse::<usize>())
                .map_err(|_| "Clip must be an integer")?;
            let (scene, total) = gltf_io::import_clip(Path::new(path), fps, clip)?;
            files::save(&scene, Path::new(out), false)?;
            if total > 0 {
                println!("Imported clip {clip} of {total}");
            }
            println!(
                "Imported {} {} over {} frames at {} fps",
                scene.objects.len(),
                if scene.objects.len() == 1 {
                    "object"
                } else {
                    "objects"
                },
                scene.end,
                scene.fps
            );
        }
        [flag, path, out] if flag == "--convert" => {
            files::export(&files::load(Path::new(path))?, Path::new(out), false)?
        }
        [flag, path, out, frame]
            if flag == "--convert" && files::extension(Path::new(out)) == "obj" =>
        {
            let mut scene = files::load(Path::new(path))?;
            let frame = frame
                .parse::<u32>()
                .ok()
                .filter(|f| (1..=scene.end).contains(f))
                .ok_or("Frame is outside the project range")?;
            scene.seek(frame)?;
            files::export(&scene, Path::new(out), false)?;
        }
        [flag, folder] if flag == "--express" => {
            let cut = cut::express()?;
            let dir = Path::new(folder);
            std::fs::create_dir(dir).map_err(|e| e.to_string())?;
            cut.save(&dir.join("Night Express.noeticcut"), false)?;
            files::save(&cut.clips[0].scene, &dir.join("Base.noetic"), false)?;
            for (i, layer) in cut.layers.iter().enumerate() {
                files::save(
                    &layer.clip.scene,
                    &dir.join(format!("Overlay {}.noetic", i + 1)),
                    false,
                )?;
                files::save_json(
                    &layer.settings,
                    &dir.join(format!("Overlay {}.json", i + 1)),
                    false,
                    65536,
                )?;
            }
            println!(
                "Night Express · {} overlays · {} frames at {} fps",
                cut.layers.len(),
                cut.frames(),
                cut.fps
            );
        }
        [flag, file, source, recipe, out] if flag == "--overlay" => {
            let mut cut = cut::Cut::load(Path::new(file))?;
            let settings: cut::LayerSettings = files::load_recipe(Path::new(recipe))?;
            settings.validate()?;
            let clip = cut::Clip::load_source(Path::new(source))?;
            cut.admit_layer(&clip)?;
            cut.layers.push(cut::Layer { clip, settings });
            cut.normalize();
            cut.save(Path::new(out), false)?;
        }
        [flag, out, fps, fade, inputs @ ..] if flag == "--assemble" && !inputs.is_empty() => {
            let mut cut = cut::Cut::default();
            cut.fps = fps
                .parse()
                .ok()
                .filter(|fps| (1..=120).contains(fps))
                .ok_or("Choose a frame rate from 1 to 120")?;
            let overlap = fade
                .parse::<u32>()
                .map_err(|_| "Dissolve must be an integer frame count")?;
            for input in inputs {
                let path = Path::new(input);
                let mut clip = cut::Clip::load_source(path)?;
                cut.admit_clip(&clip)?;
                if !cut.clips.is_empty() {
                    clip.dissolve = overlap;
                }
                cut.clips.push(clip);
            }
            cut.save(Path::new(out), false)?;
            println!(
                "{} shots, {} frames at {} fps",
                cut.clips.len(),
                cut.frames(),
                cut.fps
            );
        }
        [flag, path, out, width, height, extra @ ..]
            if files::extension(Path::new(path)) == "noeticcut"
                && ((matches!(flag.as_str(), "--apng" | "--mov" | "--sequence")
                    && extra.is_empty())
                    || (flag == "--render" && extra.len() <= 1)) =>
        {
            let size = dimensions(width, height)?;
            if matches!(flag.as_str(), "--mov" | "--apng") {
                animation_target(flag, Path::new(out))?;
            }
            let cut = cut::Cut::load(Path::new(path))?;
            let (device, queue) = offscreen()?;
            let mut renderer = gpu::Renderer::new(&device);
            let mut pixels = |frame| {
                cut.pixels(
                    &mut renderer,
                    &device,
                    &queue,
                    [size.0, size.1],
                    frame,
                    false,
                )
            };
            if flag == "--sequence" {
                let folder = Path::new(out);
                std::fs::create_dir(folder).map_err(|e| e.to_string())?;
                for frame in 1..=cut.frames() {
                    files::png(
                        &folder.join(format!("frame-{frame:05}.png")),
                        &pixels(frame)?,
                        size.0,
                        size.1,
                        false,
                    )?;
                }
                return Ok(());
            }
            if matches!(flag.as_str(), "--apng" | "--mov") {
                return files::animation(
                    Path::new(out),
                    [size.0, size.1],
                    [cut.frames(), cut.fps],
                    false,
                    &std::sync::Mutex::new(false),
                    pixels,
                );
            }
            let frame = extra
                .first()
                .map(|f| f.parse::<u32>())
                .transpose()
                .map_err(|_| "Frame must be an integer")?
                .unwrap_or(1);
            files::png(Path::new(out), &pixels(frame)?, size.0, size.1, false)?;
        }
        [flag, path, out, width, height, extra @ ..]
            if (matches!(flag.as_str(), "--render" | "--exr") && extra.len() <= 1)
                || ((flag == "--sequence"
                    || flag == "--exr-sequence"
                    || flag == "--benchmark"
                    || flag == "--benchmark-png"
                    || flag == "--apng"
                    || flag == "--mov")
                    && extra.is_empty()) =>
        {
            let (w, h) = dimensions(width, height)?;
            if files::extension(Path::new(path)) == "noeticcut" {
                return Err("Use --render, --sequence, --mov or --apng for a shot sequence".into());
            }
            let mut scene = files::load(Path::new(path))?;
            scene.grid = false;
            let output = Path::new(out);
            if matches!(flag.as_str(), "--mov" | "--apng") {
                animation_target(flag, output)?;
            }
            let sequence = matches!(flag.as_str(), "--sequence" | "--exr-sequence");
            if let Some(requested) = extra.first() {
                let n = requested
                    .parse::<u32>()
                    .map_err(|_| "Frame must be an integer")?;
                if !(1..=scene.end).contains(&n) {
                    return Err("Frame is outside the project range".into());
                }
                scene.seek(n)?;
            }
            let (device, queue) = offscreen()?;
            let mut renderer = gpu::Renderer::new(&device);
            if flag == "--exr" {
                if files::extension(output) != "exr" {
                    return Err("Use an .exr output file".into());
                }
                let data = renderer.export_linear(&device, &queue, &scene, [w, h])?;
                return files::open_exr(
                    output,
                    &data,
                    [w, h],
                    scene.transparent_background,
                    false,
                    &std::sync::Mutex::new(false),
                );
            }
            if matches!(flag.as_str(), "--apng" | "--mov") {
                return files::animation(
                    output,
                    [w, h],
                    [scene.end, scene.fps],
                    false,
                    &std::sync::Mutex::new(false),
                    |frame| {
                        scene.seek(frame)?;
                        renderer.export_pixels(&device, &queue, &scene, w, h)
                    },
                );
            }
            if flag == "--benchmark" || flag == "--benchmark-png" {
                let count = out
                    .parse::<u32>()
                    .ok()
                    .filter(|n| (10..=600).contains(n))
                    .ok_or("Choose 10 to 600 frames")?;
                let mut timings = Vec::new();
                let directory = if flag == "--benchmark-png" {
                    Some(tempfile::tempdir().map_err(|e| e.to_string())?)
                } else {
                    None
                };
                let mut first = 0.;
                for index in 0..count + 5 {
                    let path = directory
                        .as_ref()
                        .map(|dir| dir.path().join(format!("frame-{}.png", index % 2)));
                    let start = Instant::now();
                    if path.is_none() {
                        scene.seek(index % scene.end + 1)?;
                    }
                    let pixels = renderer.export_pixels(&device, &queue, &scene, w, h)?;
                    if pixels.len() != w as usize * h as usize * 4 {
                        return Err("Incomplete GPU readback".into());
                    }
                    if let Some(path) = path {
                        files::png(&path, &pixels, w, h, true)?;
                    }
                    let elapsed = start.elapsed().as_secs_f64() * 1000.;
                    if index == 0 {
                        first = elapsed;
                    }
                    if index >= 5 {
                        timings.push(elapsed);
                    }
                }
                timings.sort_by(f64::total_cmp);
                let n = timings.len();
                let task = if directory.is_some() {
                    "fixed-pose PNG exports"
                } else {
                    "frames with seek and GPU readback"
                };
                println!(
                    "{count} {task} at {w} × {h} after 5 warmups. First {first:.3} ms, median {:.3} ms, p95 {:.3} ms, mean throughput {:.1} frames/s",
                    (timings[(n - 1) / 2] + timings[n / 2]) * 0.5,
                    timings[(95 * n).div_ceil(100) - 1],
                    1000. * n as f64 / timings.iter().sum::<f64>()
                );
                return Ok(());
            }
            if sequence {
                std::fs::create_dir(output).map_err(|e| e.to_string())?;
            }
            let range = if sequence {
                1..=scene.end
            } else {
                scene.frame..=scene.frame
            };
            for frame in range {
                let start = Instant::now();
                let dest = if sequence {
                    scene.seek(frame)?;
                    let ext = if flag == "--exr-sequence" {
                        "exr"
                    } else {
                        "png"
                    };
                    output.join(format!("frame-{frame:05}.{ext}"))
                } else {
                    output.to_owned()
                };
                if flag == "--exr-sequence" {
                    let data = renderer.export_linear(&device, &queue, &scene, [w, h])?;
                    files::open_exr(
                        &dest,
                        &data,
                        [w, h],
                        scene.transparent_background,
                        false,
                        &std::sync::Mutex::new(false),
                    )?;
                    continue;
                }
                let bytes = renderer.export_pixels(&device, &queue, &scene, w, h)?;
                let elapsed = start.elapsed();
                files::png(&dest, &bytes, w, h, false)?;
                println!(
                    "Frame {frame} at {w} × {h} rendered and read back in {:.2?}",
                    elapsed
                );
            }
        }
        [] => launch(None)?,
        [path] if !path.starts_with("-") => launch(Some(path.into()))?,
        _ => return Err("Use --help for command syntax".into()),
    }
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("NoeticEngine: {e}");
            ExitCode::FAILURE
        }
    }
}
fn launch(path: Option<std::path::PathBuf>) -> Result<(), String> {
    use eframe::egui;
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1320., 840.])
            .with_min_inner_size([840., 590.])
            .with_icon(egui::IconData {
                rgba: icon::rgba(128),
                width: 128,
                height: 128,
            }),
        ..Default::default()
    };
    let ctx = egui::Context::default();
    let (send, receive) = std::sync::mpsc::sync_channel(DOCUMENT_LIMIT);
    #[cfg(target_os = "macos")]
    let _finder = finder::Registration::new(send, ctx.clone())?;
    #[cfg(not(target_os = "macos"))]
    drop(send);
    eframe::run_native_ext(
        "NoeticEngine",
        options,
        Some(ctx),
        Box::new(move |cc| Ok(Box::new(app::App::new(cc, path, receive)?))),
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn trace_cli_checks_the_trace_budget_before_loading() {
        use super::trace_options;
        let valid = trace_options("4096", "2048", "1024", "12", false).unwrap();
        assert!(!valid.denoise);
        assert!(
            trace_options("3840", "2160", "1", "1", true)
                .unwrap()
                .denoise
        );
        assert!(
            trace_options("4096", "2049", "1", "1", true)
                .unwrap_err()
                .contains("8,388,608")
        );
        for (w, h, samples, bounces) in [
            ("0", "1", "1", "1"),
            ("1", "4097", "1", "1"),
            ("4294967295", "4294967295", "1", "1"),
            ("10", "10", "1025", "1"),
            ("10", "10", "0", "1"),
            ("10", "10", "1", "13"),
            ("10", "10", "1", "0"),
            ("10", "10", "-1", "1"),
            ("10", "10", "1", "bad"),
        ] {
            assert!(trace_options(w, h, samples, bounces, false).is_err());
        }
    }

    #[test]
    fn dimensions_reject_oversized_buffers() {
        assert!(super::dimensions("0", "720").is_err());
        assert!(super::dimensions("4096", "4096").is_err());
        assert!(super::dimensions("3840", "2160").is_ok());
    }
}
