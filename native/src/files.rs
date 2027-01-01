pub(crate) mod movie;

use crate::{
    mesh::Mesh,
    scene::{Object, Scene},
};
use glam::Vec3;
use std::{
    collections::HashMap,
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::Path,
    sync::{Arc, Mutex},
};
use tempfile::NamedTempFile;
const PROJECT_LIMIT: u64 = 192 * 1024 * 1024;

pub fn atomic(
    path: &Path,
    overwrite: bool,
    write: impl FnOnce(&mut BufWriter<&mut File>) -> Result<(), String>,
) -> Result<(), String> {
    atomic_if_active(path, overwrite, &Mutex::new(false), write)
}
fn atomic_if_active(
    path: &Path,
    overwrite: bool,
    cancelled: &Mutex<bool>,
    write: impl FnOnce(&mut BufWriter<&mut File>) -> Result<(), String>,
) -> Result<(), String> {
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut tmp = NamedTempFile::new_in(folder).map_err(err)?;
    {
        let mut buf = BufWriter::new(tmp.as_file_mut());
        write(&mut buf)?;
        buf.flush().map_err(err)?;
    }
    tmp.as_file().sync_all().map_err(err)?;
    let guard = cancelled.lock().map_err(err)?;
    if *guard {
        return Err("Cancelled".into());
    }
    if overwrite {
        tmp.persist(path)
    } else {
        tmp.persist_noclobber(path)
    }
    .map_err(err)?;
    Ok(())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn save(scene: &Scene, path: &Path, overwrite: bool) -> Result<(), String> {
    save_bounded(scene, path, overwrite, PROJECT_LIMIT)
}
struct Limited<W> {
    inner: W,
    remaining: u64,
}
impl<W: Write> Write for Limited<W> {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        if b.len() as u64 > self.remaining {
            return Err(std::io::Error::other(
                "Project exceeds the file size limit. Reduce image sizes or geometry, or split the scene.",
            ));
        }
        let n = self.inner.write(b)?;
        self.remaining -= n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}
// Large arrays share allocations in memory but repeat their data on disk.
// Reserve a byte in case saving upgrades the version to two digits.
pub(crate) fn check_project_size(scene: &Scene) -> Result<(), String> {
    check_size(scene, PROJECT_LIMIT - 1)
}
fn check_size(scene: &Scene, remaining: u64) -> Result<(), String> {
    serde_json::to_writer(
        Limited {
            inner: std::io::sink(),
            remaining,
        },
        scene,
    )
    .map_err(err)
}

// Native files and embedded sequence sources use the same feature levels.
pub(crate) fn project_version(scene: &Scene) -> u32 {
    if scene.version == 20 || scene.composite.has_nodes(){20} else if scene.version == 19
        || scene
            .objects
            .iter()
            .any(|o| o.rig.as_ref().is_some_and(|r| r.extended()))
    {
        19
    } else if scene.version == 18
        || !scene.occlusion.is_default()
        || scene.objects.iter().any(|o| !o.collection.is_empty())
    {
        18
    } else if scene.version == 17 || scene.objects.iter().any(|o| o.sweep.is_some()) {
        17
    } else if scene.version == 16 || scene.custom_sun() {
        16
    } else if scene.version == 15 || scene.has_flight() {
        15
    } else if scene.version == 14 || scene.objects.iter().any(Object::has_finish) {
        14
    } else if scene.version == 13 || scene.objects.iter().any(Object::has_boolean) {
        13
    } else if scene.version == 12 || scene.transparent_background {
        12
    } else if scene.version == 11 || scene.objects.iter().any(|o| o.material.glass.is_some()) {
        11
    } else if scene.version == 10 || scene.objects.iter().any(|o| o.lettering.is_some()) {
        10
    } else if scene.version == 9 || scene.environment.is_some() {
        9
    } else if scene.version == 8 || scene.objects.iter().any(|o| o.cloth.is_some()) {
        8
    } else if scene.version == 7 || scene.has_timing() {
        7
    } else if scene.version == 6
        || !scene.markers.is_empty()
        || scene.objects.iter().any(|o| o.body.has_joint())
    {
        6
    } else if scene.version == 5
        || scene
            .objects
            .iter()
            .any(|o| o.vertex_colors.is_some() || o.blended() || o.material.use_texture_alpha)
    {
        5
    } else if scene.reflections
        || scene.version == 4
        || scene.objects.iter().any(|o| o.body != Default::default())
    {
        4
    } else if scene.loop_exposure
        || scene.local_shadows
        || !scene.camera_shutter_cuts.is_empty()
        || scene.objects.iter().any(|o| {
            !o.shutter_cuts.is_empty() || o.rig.as_ref().is_some_and(|r| !r.shutter_cuts.is_empty())
        })
    {
        3
    } else if scene.version == 1
        && (scene.soft_highlights
            || scene.export_samples != 1
            || scene.shutter != 0
            || !scene.shutter_cuts.is_empty()
            || (scene.sample_light_radius && !scene.lights.is_empty())
            || scene.composite != Default::default()
            || scene.objects.iter().any(|o| o.rig.is_some()))
    {
        2
    } else {
        scene.version
    }
}

fn save_bounded(scene: &Scene, path: &Path, overwrite: bool, limit: u64) -> Result<(), String> {
    scene.validate()?;
    let mut upgraded;
    let version = project_version(scene);
    let scene = if version != scene.version {
        upgraded = scene.clone();
        upgraded.version = version;
        &upgraded
    } else {
        scene
    };
    save_json(scene, path, overwrite, limit)
}

pub(crate) fn save_json<T: serde::Serialize>(
    data: &T,
    path: &Path,
    overwrite: bool,
    limit: u64,
) -> Result<(), String> {
    atomic(path, overwrite, |out| {
        serde_json::to_writer(
            Limited {
                inner: out,
                remaining: limit,
            },
            data,
        )
        .map_err(err)
    })
}
pub fn save_composite(settings:&crate::compositor::Composite,path:&Path)->Result<(),String>{
    settings.validate()?;
    save_json(settings,path,false,PROJECT_LIMIT)
}
pub(crate) fn input(path: &Path) -> Result<BufReader<File>, String> {
    let f = File::open(path).map_err(err)?;
    let meta = f.metadata().map_err(err)?;
    if !meta.is_file() || meta.len() > PROJECT_LIMIT {
        return Err("Select a regular file up to 192 MiB".into());
    }
    Ok(BufReader::new(f))
}
pub fn load_recipe<T: serde::de::DeserializeOwned>(file: &Path) -> Result<T, String> {
    use std::io::Read;
    let mut data = Vec::new();
    std::fs::File::open(file)
        .and_then(|f| f.take(65537).read_to_end(&mut data))
        .map_err(|e| e.to_string())?;
    if data.len() > 65536 {
        return Err("Recipe JSON exceeds 64 KiB".into());
    }
    serde_json::from_slice(&data).map_err(|e| format!("Invalid recipe: {e}"))
}

pub fn load(path: &Path) -> Result<Scene, String> {
    let mut s: Scene = serde_json::from_reader(input(path)?).map_err(err)?;
    s.validate()?;
    prepare(&mut s)?;
    Ok(s)
}
pub(crate) fn prepare(s: &mut Scene) -> Result<(), String> {
    for object in &s.objects {
        if let Some(base) = &object.base {
            if let Some(sheet) = &object.cloth {
                sheet.check_cache(base)?;
            }
            let evaluated = if object.rig.is_some() || object.cloth.is_some() {
                object.pose(s.frame)?
            } else {
                Arc::new(crate::modifiers::evaluate(base, &object.modifiers)?)
            };
            if evaluated.triangles != object.mesh.triangles
                || evaluated.positions.len() != object.mesh.positions.len()
                || evaluated
                    .positions
                    .iter()
                    .zip(&object.mesh.positions)
                    .any(|(a, b)| !a.abs_diff_eq(*b, 1e-5 * (1. + b.abs().max_element())))
            {
                return Err(format!(
                    "{} has inconsistent evaluated geometry",
                    object.name
                ));
            }
        }
    }
    share_resources(&mut s.objects);
    Ok(())
}

// JSON repeats shared resources. All three streams must match by identity
// for a single instanced draw. Use exact bytes to retain signed zero and order.
fn share_resources(objects: &mut [Object]) {
    let mut seen = HashMap::new();
    let mut textures = HashMap::new();
    let mut colors = HashMap::new();
    let mut shared = Vec::with_capacity(objects.len());
    let mut layers = Vec::with_capacity(objects.len());
    for object in objects.iter() {
        for mesh in std::iter::once(&object.mesh).chain(&object.base) {
            let positions: &[u8] = bytemuck::cast_slice(&mesh.positions);
            let indices: &[u8] = bytemuck::cast_slice(&mesh.triangles);
            let first = seen.entry((positions, indices)).or_insert(mesh);
            shared.push(Arc::clone(first));
        }
        let map = object.texture.as_ref().map(|t| {
            let uv: &[u8] = bytemuck::cast_slice(&t.uv);
            let finish = t
                .finish
                .as_ref()
                .map(|m| (m.width, m.height, m.rgba.as_slice()));
            let key = (t.width, t.height, &t.rgba[..], uv, finish);
            Arc::clone(textures.entry(key).or_insert(t))
        });
        let color = object.vertex_colors.as_ref().map(|v| {
            let data: &[u8] = bytemuck::cast_slice(v);
            Arc::clone(colors.entry(data).or_insert(v))
        });
        layers.push((map, color));
    }
    // Release borrowed keys before replacing any allocations. Arc::make_mut
    // keeps subsequent edits local to the object being changed.
    drop((seen, textures, colors));
    for (object, (texture, vertex_colors)) in objects.iter_mut().zip(layers) {
        object.texture = texture;
        object.vertex_colors = vertex_colors;
    }
    let slots = objects
        .iter_mut()
        .flat_map(|o| std::iter::once(&mut o.mesh).chain(&mut o.base));
    for (slot, mesh) in slots.zip(shared) {
        *slot = mesh;
    }
}

pub fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

/// Only an existing file chosen under its exact name may be replaced.
/// An inferred suffix changes the target after the system dialog has closed.
pub fn destination(
    mut path: std::path::PathBuf,
    suffixes: &[&str],
) -> Result<(std::path::PathBuf, bool), String> {
    let preferred = suffixes[0];
    let inferred = path.extension().is_none();
    if inferred {
        path.set_extension(preferred);
    }
    if !suffixes.contains(&extension(&path).as_str()) {
        return Err(format!("Choose a .{preferred} filename"));
    }
    let exists = path.try_exists().map_err(err)?;
    if exists && inferred {
        return Err(format!(
            "Select the existing .{preferred} file by its full name to replace it"
        ));
    }
    Ok((path, exists))
}
pub fn import(path: &Path) -> Result<Vec<Object>, String> {
    let mut file = input(path)?;
    if extension(path) == "glb" {
        return crate::gltf_io::load(path);
    }
    if extension(path) != "obj" {
        return Err("Select a GLB or OBJ file".into());
    }
    let (models, _) = tobj::load_obj_buf(
        &mut file,
        &tobj::LoadOptions {
            triangulate: true,
            ignore_points: true,
            ignore_lines: true,
            ..Default::default()
        },
        |_| Ok(Default::default()),
    )
    .map_err(err)?;
    let mut objects = Vec::new();
    for m in models {
        let data = m.mesh;
        if data.indices.is_empty() {
            continue;
        }
        let mesh = Mesh {
            positions: data
                .positions
                .as_chunks::<3>()
                .0
                .iter()
                .map(|v| Vec3::from_array(*v))
                .collect(),
            triangles: data.indices.as_chunks::<3>().0.to_vec(),
        };
        mesh.validate()?;
        objects.push(Object::new(&m.name, mesh, !data.normals.is_empty()));
    }
    if objects.is_empty() {
        return Err("No mesh faces in this file".into());
    }
    Ok(objects)
}
pub fn export(scene: &Scene, path: &Path, overwrite: bool) -> Result<(), String> {
    scene.validate()?;
    if !scene.objects.iter().any(|o| o.visible) {
        return Err("No visible objects".into());
    }
    atomic(path, overwrite, |out| match extension(path).as_str() {
        "glb" => crate::gltf_io::write(scene, out),
        "obj" => {
            let mut offset = 1;
            for o in scene.objects.iter().filter(|o| o.visible) {
                writeln!(out, "o {}", o.name.replace(['\r', '\n'], " ")).map_err(err)?;
                let matrix = o.matrix();
                for &v in &o.mesh.positions {
                    let p = matrix.transform_point3(v);
                    writeln!(out, "v {} {} {}", p.x, p.y, p.z).map_err(err)?;
                }
                for &[a, b, c] in &o.mesh.triangles {
                    writeln!(out, "f {} {} {}", offset + a, offset + b, offset + c).map_err(err)?;
                }
                offset += o.mesh.positions.len() as u32;
            }
            Ok(())
        }
        _ => Err("Use an .obj or .glb extension".into()),
    })
}
pub fn animation(
    path: &Path,
    size: [u32; 2],
    timeline: [u32; 2],
    overwrite: bool,
    cancelled: &Mutex<bool>,
    mut render: impl FnMut(u32) -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    let [width, height] = size;
    let [frames, fps] = timeline;
    if !(1..=100_000).contains(&frames) || !(1..=240).contains(&fps) {
        return Err("Invalid animation range".into());
    }
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) || width * height > 4096 * 2160
    {
        return Err("Animation dimensions exceed the 4K render limits".into());
    }
    let mov = match extension(path).as_str() {
        "mov" => true,
        "png" | "apng" => false,
        _ => return Err("Choose an animated PNG or MOV filename".into()),
    };
    if !overwrite && path.try_exists().map_err(err)? {
        return Err("Animation output already exists".into());
    }
    atomic_if_active(path, overwrite, cancelled, |out| {
        // The GPU can begin the next frame while the encoder compresses the
        // previous one. A rendezvous bounds this to two RGBA images, even at 4K.
        std::thread::scope(|scope| {
            let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(0);
            let writer = std::thread::Builder::new()
                .name("Animation encoder".into())
                .spawn_scoped(scope, move || -> Result<(), String> {
                    let next = || -> Result<Vec<u8>, String> {
                        let rgba = rx.recv().map_err(|_| "Incomplete animation")?;
                        if *cancelled.lock().map_err(err)? {
                            return Err("Cancelled".into());
                        }
                        if rgba.len() != (width * height * 4) as usize {
                            return Err("Incomplete RGBA frame".into());
                        }
                        Ok(rgba)
                    };
                    if mov {
                        return movie::write(out, size, timeline, next);
                    }
                    let mut encoder = png::Encoder::new(out, width, height);
                    encoder.set_color(png::ColorType::Rgba);
                    encoder.set_depth(png::BitDepth::Eight);
                    encoder.set_compression(png::Compression::Fast);
                    encoder.set_filter(png::Filter::Paeth);
                    encoder.set_animated(frames, 0).map_err(err)?;
                    encoder.set_frame_delay(1, fps as u16).map_err(err)?;
                    let mut writer = encoder.write_header().map_err(err)?;
                    for _ in 0..frames {
                        writer.write_image_data(&next()?).map_err(err)?;
                    }
                    writer.finish().map_err(err)
                })
                .map_err(err)?;
            let rendered = (|| -> Result<(), String> {
                for frame in 1..=frames {
                    if *cancelled.lock().map_err(err)? {
                        return Err("Cancelled".into());
                    }
                    if tx.send(render(frame)?).is_err() {
                        break;
                    }
                }
                Ok(())
            })();
            drop(tx);
            let encoded = writer.join().map_err(|_| "Animation encoder stopped")?;
            rendered.and(encoded)
        })
    })
}

/// Linear half-float film. Opaque frames omit the fourth component.
/// Transparent frames carry associated RGB and coverage.
pub fn open_exr(
    path: &Path,
    rgba: &[u8],
    size: [u32; 2],
    alpha: bool,
    overwrite: bool,
    cancelled: &Mutex<bool>,
) -> Result<(), String> {
    use exr::prelude::{Encoding, Image, SpecificChannels, Vec2, WritableImage, f16};
    let [w, h] = size.map(|v| v as usize);
    if w == 0 || h == 0 || w.checked_mul(h).and_then(|n| n.checked_mul(8)) != Some(rgba.len()) {
        return Err("Incomplete half-float render".into());
    }
    if *cancelled.lock().map_err(err)? {
        return Err("Cancelled".into());
    }
    let pixel = |Vec2(x, y): Vec2<usize>| {
        let i = 8 * (y * w + x);
        let value = |k: usize| f16::from_le_bytes([rgba[i + k], rgba[i + k + 1]]);
        (value(0), value(2), value(4), value(6))
    };
    if alpha {
        // Both renderers supply associated scene-linear color. Never
        // multiply twice or perform a display conversion on the EXR path.
        let image = Image::from_encoded_channels(
            (w, h),
            Encoding::SMALL_LOSSLESS,
            SpecificChannels::rgba(pixel),
        );
        return atomic_if_active(path, overwrite, cancelled, |writer| {
            image
                .write()
                .non_parallel()
                .to_buffered(writer)
                .map_err(err)
        });
    }
    let channels = SpecificChannels::rgb(|p| {
        let (r, g, b, _) = pixel(p);
        (r, g, b)
    });
    let image = Image::from_encoded_channels((w, h), Encoding::SMALL_LOSSLESS, channels);
    atomic_if_active(path, overwrite, cancelled, |writer| {
        image
            .write()
            .non_parallel()
            .to_buffered(writer)
            .map_err(err)
    })
}

pub fn png(
    path: &Path,
    rgba: &[u8],
    width: u32,
    height: u32,
    overwrite: bool,
) -> Result<(), String> {
    render_png(path, rgba, width, height, overwrite, &Mutex::new(false))
}
pub fn render_png(
    path: &Path,
    rgba: &[u8],
    width: u32,
    height: u32,
    overwrite: bool,
    cancelled: &Mutex<bool>,
) -> Result<(), String> {
    use image::{
        ExtendedColorType, ImageEncoder,
        codecs::png::{CompressionType, FilterType, PngEncoder},
    };
    atomic_if_active(path, overwrite, cancelled, |out| {
        PngEncoder::new_with_quality(out, CompressionType::Fast, FilterType::Paeth)
            .write_image(rgba, width, height, ExtendedColorType::Rgba8)
            .map_err(err)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn variable_skeletons_roundtrip_and_upgrade_embedded_clips() {
        let dir = tempfile::tempdir().unwrap();
        for count in [1, 3, 4, 5, 16, crate::rig::MAX_BONES] {
            let mut scene = Scene::empty();
            let mut part = Object::new("Spine", Mesh::cube(), false);
            part.bind_rig_count(count).unwrap();
            let rig = part.rig.as_mut().unwrap();
            rig.key(1, true);
            let mut pose = vec![glam::Quat::IDENTITY; count];
            pose[count - 1] = glam::Quat::from_rotation_x(0.65);
            rig.import_pose(pose, Some(8));
            scene.objects.push(part);
            scene.seek(8).unwrap();
            let path = dir.path().join("Spine.noetic");
            save(&scene, &path, true).unwrap();
            let saved = load(&path).unwrap();
            let version = crate::cut::Clip::new("Spine".into(), scene.clone())
                .scene
                .version;
            assert_eq!(saved.version, if count == 4 { 2 } else { 19 });
            assert_eq!(version, saved.version.max(6));
            let rig = saved.objects[0].rig.as_ref().unwrap();
            assert_eq!(rig.len(), count);
            assert_eq!(rig.frames().collect::<Vec<_>>(), [1, 8]);
            assert!(
                saved.objects[0]
                    .mesh
                    .positions
                    .iter()
                    .zip(&scene.objects[0].mesh.positions)
                    .all(|(a, b)| a.abs_diff_eq(*b, 1e-5))
            );
        }
    }

    #[test]
    fn array_size_check_counts_repeated_resources_as_written() {
        let mut scene = Scene::empty();
        scene.objects = vec![Object::new("Tile", Mesh::plane(), false); 128];
        let bytes = serde_json::to_vec(&scene).unwrap().len() as u64;
        check_project_size(&scene).unwrap();
        check_size(&scene, bytes).unwrap();
        assert!(
            check_size(&scene, bytes - 1)
                .unwrap_err()
                .contains("size limit")
        );
    }

    #[test]
    fn contact_shading_round_trips_with_automatic_and_fixed_distance() {
        let mut scene = Scene::empty();
        let original = serde_json::to_string(&scene).unwrap();
        assert!(!original.contains("occlusion"));
        let legacy: Scene = serde_json::from_str(&original).unwrap();
        assert!(legacy.occlusion.is_default());
        assert_eq!(legacy.occlusion.distance(10.), 10. * 0.036);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Shade.noetic");
        for (strength, radius) in [(0., 0.), (1., 0.), (0.5, 0.1)] {
            scene.occlusion.strength = strength;
            scene.occlusion.radius = radius;
            save(&scene, &path, true).unwrap();
            let saved = load(&path).unwrap();
            assert_eq!(saved.version, 18);
            assert_eq!(saved.occlusion, scene.occlusion);
            assert_eq!(
                crate::cut::Clip::new("Shade".into(), scene.clone())
                    .scene
                    .version,
                18
            );
        }
        assert_eq!(scene.occlusion.distance(100.), 0.1);
        for (strength, radius) in [
            (-1., 0.),
            (1.01, 0.),
            (f32::NAN, 0.),
            (1., -0.1),
            (0., f32::INFINITY),
            (1., 0.00001),
        ] {
            scene.occlusion.strength = strength;
            scene.occlusion.radius = radius;
            assert!(scene.validate().is_err());
        }
    }

    #[test]
    fn sun_diameter_defaults_to_four_degrees_and_survives_project_and_clip() {
        let mut scene = Scene::empty();
        let original = serde_json::to_string(&scene).unwrap();
        assert!(!original.contains("sun_angle"));
        let legacy: Scene = serde_json::from_str(&original).unwrap();
        assert_eq!(legacy.sun_angle, 4.);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Late afternoon.noetic");
        scene.sun_angle = 0.53;
        save(&scene, &path, false).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 16);
        assert_eq!(loaded.sun_angle, scene.sun_angle);
        let clip = crate::cut::Clip::new("Late afternoon".into(), scene.clone());
        assert_eq!(clip.scene.version, 16);
        assert_eq!(clip.scene.sun_angle, scene.sun_angle);
        for angle in [0., 0.099, 20.1, f32::NAN, f32::INFINITY] {
            scene.sun_angle = angle;
            assert!(scene.validate().is_err());
        }
    }

    #[test]
    fn finish_survives_projects_and_clips_without_linking_different_layers() {
        use crate::texture::FinishMap;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Layered.noetic");
        let mut scene = Scene::empty();
        let mut tile = Object::new("Tile", Mesh::plane(), false);
        let mut finish = FinishMap {
            width: 2,
            height: 1,
            rgba: vec![9, 18, 27, 36, 45, 54, 63, 72],
        };
        tile.set_finish(finish.clone()).unwrap();
        assert_eq!((tile.material.roughness, tile.material.metallic), (1., 1.));
        assert_eq!(tile.texture.as_ref().unwrap().image_bytes(), 12);
        tile.material.roughness = 0.65;
        scene.objects = vec![tile.clone(); 2];
        finish.rgba[1] = 140;
        tile.set_finish(finish.clone()).unwrap();
        assert_eq!(tile.material.roughness, 0.65);
        scene.objects.push(tile);
        let clip = crate::cut::Clip::new("Detail".into(), scene.clone());
        assert_eq!(clip.scene.version, 14);
        save(&scene, &path, false).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 14);
        let map = |i: usize| loaded.objects[i].texture.as_ref().unwrap();
        assert!(Arc::ptr_eq(map(0), map(1)));
        assert!(!Arc::ptr_eq(map(0), map(2)));
        assert_eq!(map(2).finish.as_deref(), Some(&finish));
        assert_eq!(map(0).uv[2], glam::Vec2::X);
        finish.height = u32::MAX;
        assert!(scene.objects[0].set_finish(finish).is_err());
        assert_eq!(scene.objects[0].texture.as_ref(), Some(map(0)));
    }
    #[test]
    fn reload_shares_matching_maps_and_colors_without_linking_edits() {
        use crate::scene::Texture;
        use glam::{Vec2, Vec4};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Layers.noetic");
        let mut scene = Scene::empty();
        let mut tile = Object::new("Tile", Mesh::plane(), false);
        tile.texture = Some(Arc::new(Texture {
            finish: None,
            width: 2,
            height: 1,
            rgba: vec![32, 76, 96, 255, 255, 120, 0, 255],
            uv: vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y],
        }));
        tile.vertex_colors = Some(Arc::new(vec![Vec4::W; 4]));
        scene.objects = vec![tile; 128];
        let objects = &mut scene.objects;
        let reshaped = Arc::make_mut(objects[1].texture.as_mut().unwrap());
        reshaped.width = 1;
        reshaped.height = 2;
        Arc::make_mut(objects[2].texture.as_mut().unwrap()).rgba[0] = 33;
        Arc::make_mut(objects[3].texture.as_mut().unwrap()).uv[0].x = -0.;
        Arc::make_mut(objects[4].vertex_colors.as_mut().unwrap())[0].x = -0.;
        Arc::make_mut(objects[5].vertex_colors.as_mut().unwrap())[2].w = 0.5;
        objects[6].texture = None;
        objects[7].vertex_colors = None;
        save(&scene, &path, false).unwrap();
        let mut loaded = load(&path).unwrap().objects;
        let map = loaded[0].texture.clone().unwrap();
        let layer = loaded[0].vertex_colors.clone().unwrap();
        for (i, object) in loaded.iter().enumerate() {
            assert_eq!(
                object
                    .texture
                    .as_ref()
                    .is_some_and(|t| Arc::ptr_eq(t, &map)),
                !matches!(i, 1..=3 | 6)
            );
            assert_eq!(
                object
                    .vertex_colors
                    .as_ref()
                    .is_some_and(|c| Arc::ptr_eq(c, &layer)),
                !matches!(i, 4 | 5 | 7)
            );
        }
        assert!(
            loaded[3].texture.as_ref().unwrap().uv[0]
                .x
                .is_sign_negative()
        );
        assert!(
            loaded[4].vertex_colors.as_ref().unwrap()[0]
                .x
                .is_sign_negative()
        );
        assert!(loaded[6].texture.is_none() && loaded[7].vertex_colors.is_none());
        Arc::make_mut(loaded[127].texture.as_mut().unwrap()).rgba[0] = 0;
        Arc::make_mut(loaded[127].vertex_colors.as_mut().unwrap())[0].w = 0.;
        assert_eq!(map.rgba[0], 32);
        assert_eq!(layer[0].w, 1.);
        assert_eq!(loaded[127].texture.as_ref().unwrap().rgba[0], 0);
        assert_eq!(loaded[127].vertex_colors.as_ref().unwrap()[0].w, 0.);
    }

    #[test]
    fn loading_interns_only_identical_geometry_and_keeps_edits_local() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("instances.noetic");
        let mut scene = Scene::empty();
        let original = Object::new("Tile", Mesh::plane(), false);
        let mut other = original.clone();
        other.transform.position.x = 3.;
        other.material.color = Vec3::Y;
        let mut flipped = original.clone();
        Arc::make_mut(&mut flipped.mesh).flip_normals();
        let mut negative_zero = original.clone();
        Arc::make_mut(&mut negative_zero.mesh).positions[0].y = -0.;
        let mut modified = original.clone();
        modified
            .set_modifiers(vec![crate::modifiers::Modifier::Subdivide { levels: 1 }])
            .unwrap();
        scene.objects = vec![original, flipped, other, negative_zero, modified];
        save(&scene, &path, false).unwrap();
        let mut loaded = load(&path).unwrap().objects;
        let first = loaded[0].mesh.clone();
        assert!(!Arc::ptr_eq(&first, &loaded[1].mesh));
        assert!(Arc::ptr_eq(&first, &loaded[2].mesh));
        assert!(!Arc::ptr_eq(&first, &loaded[3].mesh));
        assert!(loaded[3].mesh.positions[0].y.is_sign_negative());
        assert!(Arc::ptr_eq(&first, loaded[4].base.as_ref().unwrap()));
        assert!(!Arc::ptr_eq(&first, &loaded[4].mesh));
        Arc::make_mut(&mut loaded[2].mesh).positions[0].y = 1.;
        assert_eq!(loaded[0].mesh.positions[0].y, 0.);
        assert_eq!(loaded[2].mesh.positions[0].y, 1.);
    }

    #[test]
    fn only_exact_existing_output_names_allow_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("Shot");
        let file = base.with_extension("png");
        let (new, replace) = destination(base.clone(), &["png"]).unwrap();
        assert_eq!(new, file);
        assert!(!replace);
        std::fs::write(&file, b"keep").unwrap();
        assert!(png(&new, &[0; 4], 1, 1, replace).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"keep");
        assert!(destination(base.clone(), &["png"]).is_err());
        assert!(destination(file, &["png"]).unwrap().1);
        for name in ["Scene.noetic", "Scene.noeticcut", "Scene.json", "Scene.glb"] {
            assert!(destination(dir.path().join(name), &["png", "apng"]).is_err());
        }
        assert!(!destination(dir.path().join("New.PNG"), &["png"]).unwrap().1);
        assert!(destination(base.with_extension("obj"), &["glb"]).is_err());
    }

    #[test]
    fn markers_roundtrip_and_validate_even_outside_playback() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Cues.noetic");
        let mut scene = Scene::empty();
        scene.markers.insert(401, "End of take".into());
        scene.markers.insert(2, "İlk vuruş".into());
        save(&scene, &path, false).unwrap();
        let read = load(&path).unwrap();
        assert_eq!(read.version, 6);
        assert_eq!(scene.markers, read.markers);
        for name in ["   ".to_owned(), "bad\ncue".into(), "a".repeat(65)] {
            scene.markers.insert(2, name);
            assert!(scene.validate().is_err());
        }
        scene.markers.clear();
        scene.markers.insert(0, "zero".into());
        assert!(scene.validate().is_err());
    }

    #[test]
    fn optical_glass_roundtrips_and_rejects_invalid_ranges() {
        use crate::scene::Glass;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Prism.noetic");
        let mut scene = Scene::default();
        assert!(scene.objects[0].material.glass.is_none());
        scene.objects[0].material.glass = Some(Glass {
            ior: 1.51,
            distance: 0.034,
        });
        save(&scene, &path, false).unwrap();
        let saved = load(&path).unwrap();
        assert_eq!(saved.version, 11);
        assert_eq!(saved.objects[0].material, scene.objects[0].material);
        for (ior, distance) in [(0.99, 1.), (2.51, 1.), (1.5, 0.), (1.5, f32::NAN)] {
            scene.objects[0].material.glass = Some(Glass { ior, distance });
            assert!(scene.validate().is_err());
        }
    }

    #[test]
    fn material_coverage_is_opt_in_and_requires_version_five() {
        let old: crate::scene::Material = serde_json::from_str(r#"{"roughness":0.12}"#).unwrap();
        assert_eq!(old.opacity, 1.);
        assert!(!old.use_texture_alpha);
        assert_eq!(old.alpha_cutoff, None);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Layers.noetic");
        let mut scene = Scene {
            reflections: true,
            ..Default::default()
        };
        scene.objects[0].material.opacity = 0.4;
        scene.objects[1].material.alpha_cutoff = Some(0.15);
        save(&scene, &path, false).unwrap();
        let restored = load(&path).unwrap();
        assert_eq!(restored.version, 5);
        for (a, b) in scene.objects.iter().zip(&restored.objects) {
            assert_eq!(a.material, b.material);
        }
        scene.objects[0].material.opacity = 1.2;
        assert!(scene.validate().is_err());
        scene.objects[0].material.opacity = 1.;
        scene.objects[1].material.alpha_cutoff = Some(-0.1);
        assert!(scene.validate().is_err());
    }

    #[test]
    fn version_four_preserves_baked_physics_and_opt_in_reflections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Physics.noetic");
        let mut scene = crate::dynamics::demo();
        scene.reflections = true;
        save(&scene, &path, false).unwrap();
        let reloaded = load(&path).unwrap();
        assert_eq!(reloaded.version, 4);
        assert!(reloaded.reflections);
        for (a, b) in reloaded.objects.iter().zip(&scene.objects) {
            assert_eq!(a.body, b.body);
            assert_eq!(&*a.keys, &*b.keys);
        }
    }
    #[test]
    fn shutter_features_upgrade_only_when_needed_and_preserve_old_cuts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("motion.noetic");
        let mut scene = Scene::empty();
        scene.camera_keys.insert(1, scene.camera);
        let mut moved = scene.camera;
        moved.target.x += 1.;
        scene.camera_keys.insert(2, moved);
        save(&scene, &path, false).unwrap();
        let original = load(&path).unwrap();
        assert_eq!(original.version, 1);
        let mut with_shadows = original.clone();
        with_shadows.local_shadows = true;
        save(&with_shadows, &path, true).unwrap();
        let reloaded = load(&path).unwrap();
        assert!(reloaded.local_shadows);
        assert_eq!(reloaded.version, 3);
        assert!(!original.loop_exposure);
        scene.shutter_cuts.push(2);
        save(&scene, &path, true).unwrap();
        let mut old = load(&path).unwrap();
        assert_eq!(old.version, 2);
        assert!(!old.loop_exposure);
        assert_eq!(old.exposure_at(0.25).unwrap().camera, old.camera);
        old.loop_exposure = true;
        save(&old, &path, true).unwrap();
        assert_eq!(old.version, 2);
        let looping = load(&path).unwrap();
        assert!(looping.loop_exposure);
        assert_eq!(looping.version, 3);
        assert_eq!(looping.shutter_cuts, [2]);
        let mut camera = original.clone();
        camera.camera_shutter_cuts.push(2);
        save(&camera, &path, true).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 3);
        assert!(loaded.camera_shutter_cuts.contains(2));
        let mut object = original;
        let mut o = Object::new("Mesh", Mesh::cube(), false);
        o.keys.insert(2, o.transform);
        o.shutter_cuts.push(2);
        object.objects.push(o);
        save(&object, &path, true).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 3);
        assert!(loaded.objects[0].shutter_cuts.contains(2));
        let o = &mut object.objects[0];
        o.shutter_cuts.remove(2);
        o.bind_rig().unwrap();
        let rig = o.rig.as_mut().unwrap();
        rig.key(2, true);
        rig.shutter_cuts.push(2);
        save(&object, &path, true).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.version, 3);
        assert!(
            loaded.objects[0]
                .rig
                .as_ref()
                .unwrap()
                .shutter_cuts
                .contains(2)
        );
    }
    #[test]
    fn byte_budget_stops_before_writing_excess() {
        let mut writer = Limited {
            inner: Vec::new(),
            remaining: 4,
        };
        assert!(writer.write_all(b"large").is_err());
        assert!(writer.inner.is_empty());
        writer.write_all(b"ab").unwrap();
        writer.write_all(b"cd").unwrap();
        assert!(writer.write_all(b"x").is_err());
        assert_eq!(writer.inner, b"abcd");
        let mut small = [0; 2];
        let mut sink = Limited {
            inner: &mut small[..],
            remaining: 4,
        };
        assert_eq!(sink.write(b"abcd").unwrap(), 2);
        assert_eq!(sink.remaining, 2);
    }
    #[test]
    fn animated_png_has_timing_and_correct_pixels() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("loop.png");
        animation(&path, [1, 1], [3, 24], false, &Mutex::new(false), |frame| {
            Ok(vec![frame as u8, 0, 0, 255])
        })
        .unwrap();
        let mut decoder = png::Decoder::new(input(&path).unwrap())
            .read_info()
            .unwrap();
        let control = decoder.info().animation_control.unwrap();
        assert_eq!((control.num_frames, control.num_plays), (3, 0));
        for i in 1..=3 {
            let mut pixel = [0; 4];
            decoder.next_frame(&mut pixel).unwrap();
            let frame = decoder.info().frame_control.unwrap();
            assert_eq!((frame.delay_num, frame.delay_den), (1, 24));
            assert_eq!(pixel, [i, 0, 0, 255]);
        }
    }
    #[test]
    fn animation_pipeline_preserves_the_destination_on_either_worker_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Existing.png");
        let cancel = Mutex::new(false);
        animation(&path, [1, 1], [2, 30], false, &cancel, |_| Ok(vec![42; 4])).unwrap();
        let original = std::fs::read(&path).unwrap();
        let error = animation(&path, [1, 1], [4, 30], true, &cancel, |n| {
            if n == 2 {
                Err("Frame error".to_owned())
            } else {
                Ok(vec![0; 4])
            }
        })
        .unwrap_err();
        assert_eq!(error, "Frame error");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(animation(&path, [1, 1], [4, 30], true, &cancel, |_| Ok(vec![0; 2])).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
    #[test]
    fn movie_export_is_atomic_on_cancel_or_bad_frame() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Render.mov");
        let stop = Mutex::new(false);
        let save = |replace, mode| {
            animation(&path, [3, 1], [4, 25], replace, &stop, |i| {
                if i == 4 {
                    match mode {
                        1 => *stop.lock().unwrap() = true,
                        2 => return Err("Missing source".into()),
                        3 => return Ok(vec![1, 2, 3]),
                        _ => {}
                    }
                }
                Ok([i as u8, 2, 3, 255].repeat(3))
            })
        };
        save(false, 0).unwrap();
        let original = std::fs::read(&path).unwrap();
        for mode in [2, 3, 1] {
            assert!(save(true, mode).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), original);
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }
    #[test]
    fn cancelling_during_last_frame_keeps_previous_animation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("movie.png");
        let cancel = Mutex::new(false);
        animation(&path, [1, 1], [2, 30], false, &cancel, |_| Ok(vec![10; 4])).unwrap();
        let original = std::fs::read(&path).unwrap();
        let result = animation(&path, [1, 1], [2, 30], true, &cancel, |n| {
            if n == 2 {
                *cancel.lock().unwrap() = true;
            }
            Ok(vec![0; 4])
        });
        assert_eq!(result, Err("Cancelled".into()));
        assert_eq!(std::fs::read(path).unwrap(), original);
    }
    #[test]
    fn cancelled_write_cannot_replace_output() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("image.png");
        let stop = Mutex::new(false);
        png(&path, &[0, 0, 0, 255], 1, 1, false).unwrap();
        let original = std::fs::read(&path).unwrap();
        let result = atomic_if_active(&path, true, &stop, |w| {
            w.write_all(b"temporary").unwrap();
            *stop.lock().unwrap() = true;
            Ok(())
        });
        assert_eq!(result, Err("Cancelled".into()));
        assert_eq!(original, std::fs::read(&path).unwrap());
    }
    #[test]
    fn invalid_edits_do_not_replace_a_good_save() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("scene.noetic");
        let mut scene = Scene::default();
        save(&scene, &path, false).unwrap();
        let original = std::fs::read(&path).unwrap();
        assert!(
            save_bounded(&scene, &path, true, 128)
                .unwrap_err()
                .contains("size limit")
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(save(&scene, &path, false).is_err());
        scene.energy = f32::NAN;
        assert!(save(&scene, &path, true).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(load(&path).unwrap().objects[0].name, "Porcelain");
        assert!(
            atomic(&path, true, |out| {
                out.write_all(b"partial").unwrap();
                Err("failed".into())
            })
            .is_err()
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }
    #[test]
    fn wavefront_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("scene.obj");
        let mut s = Scene::default();
        s.objects[0].visible = false;
        export(&s, &path, false).unwrap();
        let objects = import(&path).unwrap();
        assert_eq!(objects.len(), s.objects.len() - 1);
        for (o, source) in objects.iter().zip(s.objects.iter().skip(1)) {
            assert_eq!(o.mesh.triangles.len(), source.mesh.triangles.len());
            assert!(o.bounds().0.abs_diff_eq(source.bounds().0, 1e-5));
        }
    }
}
