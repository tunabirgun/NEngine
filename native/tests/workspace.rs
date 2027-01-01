use std::{fs, path::Path, process::Command};
use tempfile::tempdir;

fn cli(dir: &Path, args: &[&str], success: bool) {
    let output = Command::new(env!("CARGO_BIN_EXE_noeticengine"))
        .current_dir(dir)
        .args(args)
        .output()
        .unwrap();
    assert_eq!(
        output.status.success(),
        success,
        "{args:?} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!String::from_utf8_lossy(&output.stderr).contains("panicked"));
    if success && args.first() == Some(&"--trace") {
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("Denoising failed"), "{args:?} {stderr}");
    }
}

fn collection_scene(p: &Path) {
    cli(p, &["--demo", "demo.noetic"], true);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("demo.noetic")).unwrap()).unwrap();
    // Give each small plane its own named track, in a known order.
    let plane = scene["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["name"] == "Stage")
        .unwrap()
        .clone();
    let tracks = ["Main rotor", "Pin", "LED", "Outside", "Spare"].map(|name| {
        let mut o = plane.clone();
        o["name"] = name.into();
        o["keys"] = serde_json::json!({"1": o["transform"], "9": o["transform"]});
        o
    });
    scene["objects"] = serde_json::json!(tracks);
    fs::write(p.join("In.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
}

#[test]
fn collection_commands_list_implicit_parents_and_keep_hidden_descendants() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    collection_scene(p);
    let original = fs::read(p.join("In.noetic")).unwrap();
    let edit = |input: &str, out: &str, command: &[&str], success| {
        let mut args = vec!["--collection", input, out];
        args.extend_from_slice(command);
        cli(p, &args, success);
    };
    edit(
        "In.noetic",
        "Drive.noetic",
        &["assign", "Engine/Drive", "Main rotor", "Pin"],
        true,
    );
    edit(
        "Drive.noetic",
        "Panel.noetic",
        &["assign", "Engine/Drive/Panel", "LED"],
        true,
    );
    edit(
        "Panel.noetic",
        "Group.noetic",
        &["assign", "EnginePlus", "Outside"],
        true,
    );
    edit(
        "Group.noetic",
        "Hidden.noetic",
        &["hide", "Engine/Drive/Panel"],
        true,
    );
    let output = Command::new(env!("CARGO_BIN_EXE_noeticengine"))
        .current_dir(p)
        .args(["--collections", "Hidden.noetic"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        [
            "Collection\tDirect\tTotal\tVisible",
            "/\t1\t5\t4",
            "Engine\t0\t3\t2",
            "Engine/Drive\t2\t3\t2",
            "Engine/Drive/Panel\t1\t1\t0",
            "EnginePlus\t1\t1\t1",
        ]
    );

    let read = |name: &str| {
        serde_json::from_slice::<serde_json::Value>(&fs::read(p.join(name)).unwrap()).unwrap()
    };
    edit(
        "Hidden.noetic",
        "Moved.noetic",
        &["rename", "Engine", "Motor/Çark"],
        true,
    );
    let moved = read("Moved.noetic");
    assert_eq!(moved["version"], 18);
    assert_eq!(moved["objects"][0]["collection"], "Motor/Çark/Drive");
    assert_eq!(moved["objects"][2]["collection"], "Motor/Çark/Drive/Panel");
    assert_eq!(moved["objects"][2]["visible"], false);
    assert_eq!(moved["objects"][3]["collection"], "EnginePlus");
    edit("Moved.noetic", "Shown.noetic", &["show", "/"], true);
    edit("Shown.noetic", "Root.noetic", &["assign", "/", "Pin"], true);
    let root = read("Root.noetic");
    assert!(root["objects"][1].get("collection").is_none());
    assert_eq!(root["objects"][2]["visible"], true);
    assert_eq!(
        root["objects"][0]["mesh"],
        read("In.noetic")["objects"][0]["mesh"]
    );

    let retime = |selector: &str, out: &str, success| {
        cli(
            p,
            &[
                "--retime",
                "Moved.noetic",
                out,
                "1",
                "9",
                "11",
                "27",
                "3",
                selector,
            ],
            success,
        )
    };
    retime("@collection:Motor", "Timed.noetic", true);
    let timed = read("Timed.noetic");
    for (index, key) in [(0, "27"), (1, "30")] {
        assert_eq!(
            timed["objects"][index]["keys"][key],
            moved["objects"][index]["keys"]["9"]
        );
        assert!(timed["objects"][index]["keys"]["9"].is_null());
    }
    for index in 2..5 {
        assert_eq!(timed["objects"][index], moved["objects"][index]);
    }
    retime("@collection:/", "All.noetic", true);
    assert!(read("All.noetic")["objects"][4]["keys"]["36"].is_object());
    for selector in [
        "@collection:",
        "@collection:Missing",
        "@collection:Motor/Çark/Drive/Panel",
    ] {
        retime(selector, "Invalid.noetic", false);
    }
    assert!(!p.join("Invalid.noetic").exists());
    assert_eq!(original, fs::read(p.join("In.noetic")).unwrap());
}

#[test]
fn collection_edits_reject_ambiguous_paths_and_never_overwrite() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    collection_scene(p);
    let file = "Branch.noetic";
    cli(
        p,
        &[
            "--collection",
            "In.noetic",
            file,
            "assign",
            "Top/Sub",
            "Pin",
        ],
        true,
    );
    let original = fs::read(p.join(file)).unwrap();
    let commands: &[&[&str]] = &[
        &["rename", "Top", "Top/Child"],
        &["rename", "Top/Sub", "Top"],
        &["rename", "/", "Root"],
        &["assign", "Top//Child", "Pin"],
        &["assign", "Top", "Missing"],
        &["assign", "Top", "Pin", "Pin"],
        &["assign", "Top"],
        &["hide", ""],
        &["show", "Missing"],
    ];
    for command in commands {
        let mut args = vec!["--collection", file, "Invalid.noetic"];
        args.extend_from_slice(command);
        cli(p, &args, false);
        assert!(!p.join("Invalid.noetic").exists());
    }
    cli(p, &["--collection", file, file, "hide", "Top"], false);
    cli(
        p,
        &["--collection", file, "Wrong.txt", "hide", "Top"],
        false,
    );
    assert!(!p.join("Wrong.txt").exists());
    assert_eq!(fs::read(p.join(file)).unwrap(), original);
}

#[test]
fn retime_preserves_the_source_and_keeps_camera_and_object_tracks_separate() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--gallery", "foundry", "In.noetic"], true);
    let original = fs::read(p.join("In.noetic")).unwrap();
    let input: serde_json::Value = serde_json::from_slice(&original).unwrap();
    let run = |track, end, name, ok| {
        cli(
            p,
            &[
                "--retime",
                "In.noetic",
                name,
                "1",
                "121",
                "1",
                end,
                "0",
                track,
            ],
            ok,
        );
    };
    let read = |name: &str| -> serde_json::Value {
        serde_json::from_slice(&fs::read(p.join(name)).unwrap()).unwrap()
    };
    run("Impeller", "241", "Rotor.noetic", true);
    let rotor = read("Rotor.noetic");
    assert_eq!(rotor["end"], 241);
    assert_eq!(rotor["camera_keys"], input["camera_keys"]);
    let i = input["objects"]
        .as_array()
        .unwrap()
        .iter()
        .position(|o| o["name"] == "Impeller")
        .unwrap();
    let original_key = &input["objects"][i]["keys"]["121"];
    assert!(original_key.is_object());
    assert_eq!(&rotor["objects"][i]["keys"]["241"], original_key);
    run("@camera", "241", "Camera.noetic", true);
    let camera = read("Camera.noetic");
    assert_eq!(camera["objects"][i]["keys"], input["objects"][i]["keys"]);
    assert_eq!(camera["camera_keys"]["241"], input["camera_keys"]["121"]);
    assert!(camera["camera_keys"]["2"].is_null());
    run("@camera", "60", "Collision.noetic", false);
    assert!(!p.join("Collision.noetic").exists());
    run("@all", "61", "In.noetic", false);
    assert_eq!(original, fs::read(p.join("In.noetic")).unwrap());
}

#[test]
fn build_overlay_edit_from_a_portable_express_folder() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--express", "Express"], true);
    cli(p, &["--express", "Express"], false);
    let folder = p.join("Express");
    let p = folder.as_path();
    cli(
        p,
        &["--assemble", "Base.noeticcut", "30", "0", "Base.noetic"],
        true,
    );
    let add = [
        "--overlay",
        "Base.noeticcut",
        "Overlay 1.noetic",
        "Overlay 1.json",
        "One.noeticcut",
    ];
    cli(p, &add, true);
    cli(p, &add, false);
    cli(
        p,
        &[
            "--overlay",
            "One.noeticcut",
            "Overlay 2.noetic",
            "Overlay 2.json",
            "Both.noeticcut",
        ],
        true,
    );
    let read = |name: &str| {
        serde_json::from_slice::<serde_json::Value>(&fs::read(p.join(name)).unwrap()).unwrap()
    };
    let edit = read("Both.noeticcut");
    let demo = read("Night Express.noeticcut");
    assert_eq!(edit["version"], 4);
    for i in 0..2 {
        assert_eq!(edit["layers"][i]["settings"], demo["layers"][i]["settings"]);
    }
    for recipe in [
        r#"{"from":{"scale":0}}"#,
        r#"{"start":0}"#,
        r#"{"key":{"spill":2}}"#,
        r#"{"opactiy":0.5}"#,
    ] {
        fs::write(p.join("Bad.json"), recipe).unwrap();
        cli(
            p,
            &[
                "--overlay",
                "Base.noeticcut",
                "Base.noetic",
                "Bad.json",
                "Bad.noeticcut",
            ],
            false,
        );
        assert!(!p.join("Bad.noeticcut").exists());
    }
}

#[test]
fn sweep_commands_preserve_recipes_and_refuse_overwrites() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    fs::write(
        p.join("rail.json"),
        r#"{"points":[[-2,0,0],[0,1,0],[2,0,0]],"radius":0.1,"steps":32}"#,
    )
    .unwrap();
    cli(p, &["--sweep", "@empty", "rail.json", "first.noetic"], true);
    cli(
        p,
        &["--sweep", "first.noetic", "rail.json", "pair.noetic"],
        true,
    );
    let output = "motion.noetic";
    cli(
        p,
        &["--follow-sweep", "pair.noetic", "Sweep", "Sweep", output],
        false,
    );
    assert!(!p.join(output).exists());
    let args = [
        "--follow-sweep",
        "pair.noetic",
        "Sweep.001",
        "Sweep",
        output,
    ];
    cli(p, &args, true);
    let bytes = fs::read(p.join(output)).unwrap();
    let doc: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(doc["version"], 17);
    assert_eq!(doc["objects"][0]["sweep"]["steps"], 32);
    assert_eq!(doc["objects"][1]["flight"]["orient"], true);
    assert_eq!(doc["objects"][1]["keys"].as_object().unwrap().len(), 120);
    cli(p, &args, false);
    assert_eq!(fs::read(p.join(output)).unwrap(), bytes);
    cli(p, &["--convert", output, "animation.glb"], true);
    fs::write(p.join("bad.json"), r#"{"sides":1}"#).unwrap();
    cli(p, &["--sweep", "@empty", "bad.json", "bad.noetic"], false);
    assert!(!p.join("bad.noetic").exists());
}

#[test]
fn join_and_separate_keep_membership_and_refuse_ambiguous_inputs() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    let read = |name: &str| -> serde_json::Value {
        serde_json::from_slice(&fs::read(p.join(name)).unwrap()).unwrap()
    };
    cli(p, &["--demo", "demo.noetic"], true);
    let mut scene = read("demo.noetic");
    let mut a = scene["objects"][0].clone();
    a["name"] = "Base".into();
    let mut b = a.clone();
    b["name"] = "Second piece".into();
    b["transform"]["position"][0] = 2.into();
    let n = a["mesh"]["triangles"].as_array().unwrap().len();
    scene["objects"] = serde_json::json!([a, b]);
    fs::write(p.join("in.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
    let args = [
        "--join",
        "in.noetic",
        "combined.noetic",
        "Second piece",
        "Base",
    ];
    cli(p, &args, true);
    let joined = read("combined.noetic");
    assert_eq!(joined["objects"].as_array().unwrap().len(), 1);
    assert_eq!(joined["objects"][0]["name"], "Second piece");
    assert_eq!(
        joined["objects"][0]["mesh"]["triangles"]
            .as_array()
            .unwrap()
            .len(),
        2 * n
    );
    cli(p, &args, false);
    assert_eq!(read("combined.noetic"), joined);
    cli(
        p,
        &[
            "--separate",
            "combined.noetic",
            "out.noetic",
            "Second piece",
        ],
        true,
    );
    let parts = read("out.noetic");
    assert_eq!(parts["objects"].as_array().unwrap().len(), 2);
    for o in parts["objects"].as_array().unwrap() {
        assert_eq!(o["mesh"]["triangles"].as_array().unwrap().len(), n);
        assert_eq!(o["transform"]["position"][0].as_f64(), Some(2.));
    }
    for name in ["Base", "Missing"] {
        cli(
            p,
            &["--join", "in.noetic", "bad.noetic", "Base", name],
            false,
        );
    }
    scene["objects"][1]["name"] = "Base".into();
    fs::write(
        p.join("duplicate.noetic"),
        serde_json::to_vec(&scene).unwrap(),
    )
    .unwrap();
    cli(
        p,
        &["--separate", "duplicate.noetic", "bad.noetic", "Base"],
        false,
    );
    assert!(!p.join("bad.noetic").exists());
}

#[test]
fn film_modes_roundtrip_without_overwriting_or_upgrading_ordinary_projects() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    let read = |name: &str| -> serde_json::Value {
        serde_json::from_slice(&fs::read(p.join(name)).unwrap()).unwrap()
    };
    cli(p, &["--demo", "base.noetic"], true);
    let original = read("base.noetic");
    assert!(original.get("transparent_background").is_none());
    cli(
        p,
        &["--film", "base.noetic", "opaque", "normal.noetic"],
        true,
    );
    assert_eq!(read("normal.noetic"), original);
    cli(
        p,
        &["--film", "base.noetic", "transparent", "matte.noetic"],
        true,
    );
    let mut expected = original.clone();
    expected["version"] = 12.into();
    expected["transparent_background"] = true.into();
    assert_eq!(read("matte.noetic"), expected);
    cli(
        p,
        &["--film", "matte.noetic", "opaque", "restored.noetic"],
        true,
    );
    let mut restored = original.clone();
    restored["version"] = 12.into();
    assert_eq!(read("restored.noetic"), restored);
    cli(
        p,
        &["--film", "base.noetic", "opaque", "matte.noetic"],
        false,
    );
    cli(
        p,
        &["--film", "base.noetic", "invalid", "bad.noetic"],
        false,
    );
    cli(p, &["--film", "base.noetic", "bad.noetic"], false);
    assert!(!p.join("bad.noetic").exists());
    assert_eq!(read("matte.noetic"), expected);
    assert_eq!(read("base.noetic"), original);
}

fn translucent_triangle(p: &Path) -> serde_json::Value {
    use serde_json::json;
    cli(p, &["--demo", "base.noetic"], true);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("base.noetic")).unwrap()).unwrap();
    // A single slanted silhouette with no rear face. Every hit contributes
    // exactly 0.25 red in linear light. Blue reveals any sky contamination.
    let mut tile = scene["objects"][0].take();
    tile["mesh"] = json!({
        "positions":[[-1.6,-1.,0.],[1.6,-1.,0.],[0.,1.,0.]],
        "triangles":[[0,1,2]]
    });
    tile["transform"] = json!({"position":[0,0,0], "rotation":[0,0,0], "scale":[1,1,1]});
    tile["material"] = json!({"color":[0.25,0.,0.],"emission":1.,"opacity":0.5});
    scene["objects"] = json!([tile]);
    scene["camera"] = json!({"target":[0,0,0],"yaw":0,"pitch":0,"distance":4,"fov":35});
    scene["background"] = json!([0, 0, 1]);
    scene["ambient"] = 0.into();
    scene["energy"] = 0.into();
    scene["export_samples"] = 4.into();
    scene
}

#[test]
#[ignore = "requires a native graphics and compute adapter"]
fn transparent_film_png_is_straight_and_exr_is_associated() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    let scene = translucent_triangle(p);
    fs::write(p.join("tile.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
    cli(
        p,
        &["--film", "tile.noetic", "transparent", "alpha.noetic"],
        true,
    );

    const WIDTH: usize = 71;
    const HEIGHT: usize = 45;
    let (w, h) = (WIDTH.to_string(), HEIGHT.to_string());
    let mut raw_matte = None;
    for mode in ["studio", "--trace-raw", "--trace"] {
        for (extension, command) in [("png", "--render"), ("exr", "--exr")] {
            let out = format!("{mode}.{extension}");
            if mode == "studio" {
                cli(p, &[command, "alpha.noetic", &out, &w, &h], true);
            } else {
                cli(p, &[mode, "alpha.noetic", &out, &w, &h, "64", "1"], true);
            }
        }
        let png = image::open(p.join(format!("{mode}.png")))
            .unwrap()
            .into_rgba8();
        assert_eq!(png.dimensions(), (WIDTH as u32, HEIGHT as u32));
        let exr = exr::prelude::read_first_rgba_layer_from_file(
            p.join(format!("{mode}.exr")),
            |size, _| vec![[0.; 4]; size.width() * size.height()],
            |v, pos, (r, g, b, a): (f32, f32, f32, f32)| {
                v[pos.y() * WIDTH + pos.x()] = [r, g, b, a]
            },
        )
        .unwrap();
        assert_eq!(exr.layer_data.size, exr::math::Vec2(WIDTH, HEIGHT));
        let matte = exr.layer_data.channel_data.pixels;
        assert_eq!(matte[0], [0.; 4]);
        let mut edges = 0;
        let mut center = 0.;
        for (i, (&[r, g, b, a], pixel)) in matte.iter().zip(png.pixels()).enumerate() {
            let [red, green, blue, coverage] = pixel.0;
            assert!((0.0..=1.).contains(&a), "{mode} pixel {i} alpha {a}");
            assert_eq!((g, b, green, blue), (0., 0., 0, 0), "{mode} pixel {i}");
            assert!(
                (r - 0.25 * a).abs() <= 0.00025,
                "{mode} pixel {i} red {r} alpha {a}"
            );
            assert!(
                coverage.abs_diff((a * 255.).round() as u8) <= 1,
                "{mode} pixel {i}"
            );
            if a == 0. {
                assert_eq!(pixel.0, [0; 4]);
                assert_eq!(r, 0.);
            } else {
                assert!(
                    red.abs_diff(137) <= 1,
                    "{mode} pixel {i} straight red {red}"
                );
                edges += usize::from(a < 0.3);
            }
            if (i % WIDTH).abs_diff(WIDTH / 2) < 4 && (i / WIDTH).abs_diff(HEIGHT / 2) < 4 {
                center += a;
            }
        }
        assert!(edges > 10, "{mode} lacks partially covered silhouettes");
        assert!(
            (center / 49. - 0.5).abs() < 0.06,
            "{mode} center opacity {}",
            center / 49.
        );
        if mode == "--trace-raw" {
            raw_matte = Some(matte);
        } else if mode == "--trace" {
            for (a, b) in matte.iter().zip(raw_matte.as_ref().unwrap()) {
                assert_eq!(a[3], b[3], "denoising changed coverage");
            }
        }
    }
}

#[test]
#[ignore = "requires a native graphics and compute adapter"]
fn lossless_movies_keep_rgba_order_rate_and_embedded_shots() {
    use serde_json::json;
    let dir = tempdir().unwrap();
    let p = dir.path();
    let mut scene = translucent_triangle(p);
    scene["version"] = 12.into();
    scene["transparent_background"] = true.into();
    scene["fps"] = 27.into();
    scene["end"] = 3.into();
    let mut left = scene["objects"][0]["transform"].clone();
    let mut right = left.clone();
    left["position"][0] = (-0.3).into();
    right["position"][0] = 0.3.into();
    scene["objects"][0]["keys"] = json!({"1":left,"3":right});
    fs::write(p.join("Move.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
    scene["objects"][0]["keys"] = json!({});
    scene["objects"][0]["material"]["color"] = json!([0., 0.25, 0.]);
    scene["end"] = 1.into();
    fs::write(p.join("Green.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();

    // A single edit exercises all three movie decoders and the scene renderer.
    // Compare every frame in that edit with the corresponding native APNG.
    let mut expected = Vec::new();
    for (name, prefix, suffix, count) in [
        ("Studio", "--", "", 3),
        ("Filtered", "--trace-", "", 2),
        ("Raw", "--trace-", "-raw", 2),
    ] {
        for (format, extension) in [("mov", "mov"), ("apng", "png")] {
            let command = format!("{prefix}{format}{suffix}");
            let output = format!("{name}.{extension}");
            let mut args = vec![command.as_str(), "Move.noetic", output.as_str(), "51", "31"];
            if count == 2 {
                args.extend(["16", "1", "2", "3", "90"]);
            }
            cli(p, &args, true);
        }
        let file = fs::File::open(p.join(format!("{name}.png"))).unwrap();
        let mut reader = png::Decoder::new(std::io::BufReader::new(file))
            .read_info()
            .unwrap();
        assert_eq!(reader.info().animation_control.unwrap().num_frames, count);
        let first = expected.len();
        for _ in 0..count {
            let mut frame = vec![0; 51 * 31 * 4];
            let header = reader.next_frame(&mut frame).unwrap();
            assert_eq!((header.width, header.height), (51, 31));
            let timing = reader.info().frame_control.unwrap();
            assert_eq!((timing.delay_num, timing.delay_den), (1, 27));
            assert_eq!(&frame[..4], &[0; 4]);
            assert!(frame.as_chunks::<4>().0.iter().any(|&[r, g, b, a]| {
                r.abs_diff(137) <= 1 && g == 0 && b == 0 && (1..255).contains(&a)
            }));
            expected.push(frame);
        }
        assert!(
            expected[first] != expected[first + 1],
            "{name} did not move"
        );
    }

    let original = fs::read(p.join("Studio.mov")).unwrap();
    cli(
        p,
        &["--mov", "Move.noetic", "Studio.mov", "51", "31"],
        false,
    );
    cli(p, &["--mov", "Move.noetic", "wrong.png", "51", "31"], false);
    assert!(!p.join("wrong.png").exists());
    assert_eq!(fs::read(p.join("Studio.mov")).unwrap(), original);
    cli(
        p,
        &[
            "--assemble",
            "Edit.noeticcut",
            "27",
            "0",
            "Studio.mov",
            "Filtered.mov",
            "Raw.mov",
            "Green.noetic",
        ],
        true,
    );
    let edit: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("Edit.noeticcut")).unwrap()).unwrap();
    assert_eq!(edit["version"], 3);
    assert_eq!(edit["fps"], 27);
    for (i, n) in [3, 2, 2, 1].into_iter().enumerate() {
        assert_eq!(edit["clips"][i]["scene"]["end"], n);
        assert_eq!(edit["clips"][i]["scene"]["fps"], 27);
    }
    let moved = p.join("Originals");
    fs::create_dir(&moved).unwrap();
    for name in [
        "Studio.mov",
        "Raw.mov",
        "Filtered.mov",
        "Green.noetic",
        "Move.noetic",
    ] {
        fs::rename(p.join(name), moved.join(name)).unwrap();
    }
    cli(
        p,
        &["--mov", "Edit.noeticcut", "Combined.mov", "51", "31"],
        true,
    );
    cli(
        p,
        &["--check-mov", "Combined.mov", "8", "27", "--alpha"],
        true,
    );
    cli(
        p,
        &["--check-mov", "Combined.mov", "8", "30", "--alpha"],
        false,
    );
    // The final scene has the same centered silhouette as studio frame two.
    let mut green = expected[1].clone();
    for pixel in green.as_chunks_mut::<4>().0 {
        pixel.swap(0, 1);
    }
    expected.push(green);
    for (i, frame) in expected.iter().enumerate().rev() {
        let index = (i + 1).to_string();
        let name = format!("Extract-{index}.png");
        cli(p, &["--mov-frame", "Combined.mov", &index, &name], true);
        let rgba = image::open(p.join(name)).unwrap().into_rgba8();
        assert_eq!(rgba.dimensions(), (51, 31));
        assert!(
            rgba.as_raw() == frame,
            "Incorrect RGBA in MOV frame {index}"
        );
    }
}

#[test]
fn commands_roundtrip_and_refuse_overwrites() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--demo", "Studio file.noetic"], true);
    let old = fs::read(p.join("Studio file.noetic")).unwrap();
    cli(p, &["--loggia", "Studio file.noetic"], false);
    assert_eq!(fs::read(p.join("Studio file.noetic")).unwrap(), old);
    cli(p, &["--convert", "Studio file.noetic", "Test.glb"], true);
    let glb = gltf::Gltf::open(p.join("Test.glb")).unwrap();
    assert_eq!(glb.meshes().count(), 5);
    cli(p, &["--convert", "Studio file.noetic", "Test.glb"], false);
    cli(
        p,
        &[
            "--render",
            "Studio file.noetic",
            "Invalid.png",
            "960",
            "600",
            "0",
        ],
        false,
    );
    assert!(!p.join("Invalid.png").exists());
    for bad in [b"{}".as_slice(), &old[..old.len() / 2]] {
        fs::write(p.join("incomplete.noetic"), bad).unwrap();
        cli(p, &["--convert", "incomplete.noetic", "Missing.obj"], false);
        assert!(!p.join("Missing.obj").exists());
    }
}

#[test]
#[ignore = "requires a native graphics adapter"]
fn timeline_and_still_match_without_editor_overlays() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--walk", "motion.noetic"], true);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("motion.noetic")).unwrap()).unwrap();
    scene["grid"] = true.into();
    scene["end"] = 3.into();
    fs::write(p.join("test.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
    cli(
        p,
        &["--sequence", "test.noetic", "frames", "317", "181"],
        true,
    );
    cli(
        p,
        &["--sequence", "test.noetic", "frames", "317", "181"],
        false,
    );
    scene["grid"] = false.into();
    fs::write(p.join("clean.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
    cli(
        p,
        &["--render", "clean.noetic", "still.png", "317", "181", "3"],
        true,
    );
    let pixels = |name: &str| image::open(p.join(name)).unwrap().into_rgba8();
    assert_eq!(pixels("still.png"), pixels("frames/frame-00003.png"));
    assert_ne!(pixels("still.png"), pixels("frames/frame-00001.png"));
    cli(
        p,
        &["--apng", "test.noetic", "play.png", "317", "181"],
        true,
    );
    let mut decoder = png::Decoder::new(std::io::BufReader::new(
        fs::File::open(p.join("play.png")).unwrap(),
    ))
    .read_info()
    .unwrap();
    assert_eq!(decoder.info().animation_control.unwrap().num_frames, 3);
    let mut frame = vec![0; 317 * 181 * 4];
    for i in 1..=3 {
        decoder.next_frame(&mut frame).unwrap();
        assert_eq!(&frame, pixels(&format!("frames/frame-{i:05}.png")).as_raw());
    }
}

#[test]
#[ignore = "requires a native graphics adapter"]
fn linear_film_keeps_hdr_and_ignores_the_display_transform() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--demo", "base.noetic"], true);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("base.noetic")).unwrap()).unwrap();
    scene["objects"][0]["material"]["emission"] = 12.into();
    scene["end"] = 2.into();
    let read = |path: &str| {
        let exr = exr::prelude::read_first_rgba_layer_from_file(
            p.join(path),
            |size, _| vec![[0.; 4]; size.width() * size.height()],
            |v, pos, (r, g, b, a): (f32, f32, f32, f32)| v[pos.y() * 127 + pos.x()] = [r, g, b, a],
        )
        .unwrap();
        assert_eq!(exr.layer_data.size, exr::math::Vec2(127, 73));
        let pixels = exr.layer_data.channel_data.pixels;
        assert!(pixels.iter().any(|c| c[0] > 1.));
        assert!(
            pixels
                .iter()
                .all(|c| c[3] == 1. && c.iter().all(|x| x.is_finite()))
        );
        pixels
    };
    for n in [1, 4] {
        scene["export_samples"] = n.into();
        for (i, exposure) in [-3., 2.].into_iter().enumerate() {
            scene["exposure"] = serde_json::json!(exposure);
            scene["soft_highlights"] = (i == 1).into();
            fs::write(p.join("input.noetic"), serde_json::to_vec(&scene).unwrap()).unwrap();
            let out = format!("image-{n}-{i}.exr");
            cli(p, &["--exr", "input.noetic", &out, "127", "73"], true);
            cli(p, &["--exr", "input.noetic", &out, "127", "73"], false);
        }
        assert_eq!(
            read(&format!("image-{n}-0.exr")),
            read(&format!("image-{n}-1.exr"))
        );
    }
    cli(
        p,
        &["--exr-sequence", "input.noetic", "linear", "127", "73"],
        true,
    );
    assert_eq!(read("linear/frame-00002.exr"), read("image-4-1.exr"));
    cli(
        p,
        &["--exr-sequence", "input.noetic", "linear", "127", "73"],
        false,
    );
}

#[test]
#[ignore = "requires a native graphics adapter"]
fn assembled_cut_renders_standalone_with_one_linear_dissolve() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--demo", "A.noetic"], true);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("A.noetic")).unwrap()).unwrap();
    scene["objects"] = serde_json::json!([]);
    scene["end"] = 3.into();
    scene["grid"] = false.into();
    scene["fps"] = 30.into();
    for (file, color) in [("First.noetic", 0.), ("Second.noetic", 1.)] {
        scene["background"] = serde_json::json!([color, color, color]);
        fs::write(p.join(file), serde_json::to_vec(&scene).unwrap()).unwrap();
    }
    let assemble = [
        "--assemble",
        "Mix.noeticcut",
        "30",
        "1",
        "First.noetic",
        "Second.noetic",
    ];
    cli(p, &assemble, true);
    cli(p, &assemble, false);
    for name in ["First.noetic", "Second.noetic"] {
        fs::rename(p.join(name), p.join(format!("moved-{name}"))).unwrap();
    }
    cli(p, &["--apng", "Mix.noeticcut", "Mix.png", "91", "53"], true);
    cli(
        p,
        &["--sequence", "Mix.noeticcut", "cuts", "91", "53"],
        true,
    );
    cli(
        p,
        &["--render", "Mix.noeticcut", "Cross.png", "91", "53", "3"],
        true,
    );
    cli(
        p,
        &["--render", "Mix.noeticcut", "Bad.png", "91", "53", "6"],
        false,
    );
    let still = image::open(p.join("Cross.png")).unwrap().into_rgba8();
    assert_eq!(
        still,
        image::open(p.join("cuts/frame-00003.png"))
            .unwrap()
            .into_rgba8()
    );
    let mut decoder = png::Decoder::new(std::io::BufReader::new(
        fs::File::open(p.join("Mix.png")).unwrap(),
    ))
    .read_info()
    .unwrap();
    assert_eq!(decoder.info().animation_control.unwrap().num_frames, 5);
    let mut frame = vec![0; 91 * 53 * 4];
    for (i, value) in [0, 0, 188, 255, 255].into_iter().enumerate() {
        decoder.next_frame(&mut frame).unwrap();
        if i == 2 {
            assert_eq!(&frame, still.as_raw());
        }
        let center = (26 * 91 + 45) * 4;
        assert_eq!(frame[center + 3], 255);
        assert!(
            frame[center].abs_diff(value) <= 1,
            "Expected {value}, observed {}",
            frame[center]
        );
    }
}

#[test]
fn animated_glb_import_is_editable_and_refuses_overwrites() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--lotus", "lamp.noetic"], true);
    cli(p, &["--convert", "lamp.noetic", "lamp.glb"], true);
    let glb = gltf::Gltf::open(p.join("lamp.glb")).unwrap();
    assert_eq!(glb.skins().count(), 17);
    assert_eq!(glb.animations().next().unwrap().channels().count(), 68);
    cli(p, &["--import", "lamp.glb", "import.noetic", "24"], true);
    let input = fs::read(p.join("import.noetic")).unwrap();
    let scene: serde_json::Value = serde_json::from_slice(&input).unwrap();
    assert_eq!(scene["version"], 2);
    assert_eq!(scene["end"], 144);
    assert_eq!(scene["fps"], 24);
    assert_eq!(
        scene["objects"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|o| o.get("rig").is_some())
            .count(),
        17
    );
    cli(p, &["--import", "lamp.glb", "import.noetic"], false);
    assert_eq!(fs::read(p.join("import.noetic")).unwrap(), input);
    cli(p, &["--import", "lamp.glb", "bad.noetic", "0"], false);
    assert!(!p.join("bad.noetic").exists());
    cli(p, &["--convert", "import.noetic", "open.obj", "1"], true);
    cli(p, &["--convert", "import.noetic", "closed.obj", "73"], true);
    assert_ne!(
        fs::read(p.join("open.obj")).unwrap(),
        fs::read(p.join("closed.obj")).unwrap()
    );
}

#[test]
#[ignore = "requires a native graphics adapter"]
fn rigged_composite_sequence_matches_still_and_bypass_changes_pixels() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--lotus", "lamp.noetic"], true);
    let mut v: serde_json::Value =
        serde_json::from_slice(&fs::read(p.join("lamp.noetic")).unwrap()).unwrap();
    v["export_samples"] = 4.into();
    v["shutter"] = 180.into();
    fs::write(p.join("sampled.noetic"), serde_json::to_vec(&v).unwrap()).unwrap();
    v["end"] = 2.into();
    fs::write(p.join("clip.noetic"), serde_json::to_vec(&v).unwrap()).unwrap();
    cli(
        p,
        &["--sequence", "clip.noetic", "sequence", "235", "159"],
        true,
    );
    cli(
        p,
        &["--render", "sampled.noetic", "still.png", "235", "159", "1"],
        true,
    );
    v["composite"]["bypass"] = true.into();
    fs::write(p.join("off.noetic"), serde_json::to_vec(&v).unwrap()).unwrap();
    cli(
        p,
        &["--render", "off.noetic", "off.png", "235", "159", "1"],
        true,
    );
    let pixels = |name: &str| image::open(p.join(name)).unwrap().into_rgb8().into_raw();
    let frame = pixels("sequence/frame-00001.png");
    assert_eq!(frame, pixels("still.png"));
    assert!(
        frame
            .iter()
            .zip(pixels("off.png"))
            .filter(|(a, b)| a.abs_diff(*b) > 1)
            .count()
            > 1000
    );
    assert_ne!(frame, pixels("sequence/frame-00002.png"));
}

#[test]
fn type_projects_preserve_editability_and_refuse_clobbering() {
    let dir = tempdir().unwrap();
    let p = dir.path();
    cli(p, &["--text", "Kıyı", "Type.noetic"], true);
    let before = fs::read(p.join("Type.noetic")).unwrap();
    let title: serde_json::Value = serde_json::from_slice(&before).unwrap();
    assert_eq!(title["version"], 10);
    assert_eq!(title["objects"][0]["lettering"]["text"], "Kıyı");
    cli(p, &["--cascade", "Hello", "Type.noetic"], false);
    assert_eq!(before, fs::read(p.join("Type.noetic")).unwrap());
    cli(p, &["--cascade", "Orbit", "Move.noetic"], true);
    cli(p, &["--convert", "Move.noetic", "Letters.glb"], true);
    let model = gltf::Gltf::open(p.join("Letters.glb")).unwrap();
    assert_eq!(model.meshes().count(), 6);
    assert!(model.animations().next().is_some());
    cli(p, &["--text", "  ", "Empty.noetic"], false);
    assert!(!p.join("Empty.noetic").exists());
}
