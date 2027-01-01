use super::*;

fn layer(n: u32) -> Layer {
    Layer {
        clip: clip(n),
        settings: Default::default(),
    }
}

#[test]
fn overlay_time_holds_the_last_displayed_pose_and_keeps_full_turns() {
    let mut l = layer(15);
    l.clip.first = 3;
    l.clip.last = 10;
    l.clip.reverse = true;
    l.clip.speed = 200;
    l.settings.start = 5;
    l.settings.to = Some(Pose {
        angle: 720.,
        x: 1.,
        ..Default::default()
    });
    assert_eq!(l.frames(30), 4);
    assert!(l.sample(30, 4).is_none());
    assert_eq!(l.sample(30, 5), Some((10., Pose::default())));
    assert_eq!(l.sample(30, 8), Some((4., l.settings.to.unwrap())));
    assert!(l.sample(30, 9).is_none());
    l.settings.duration = 9;
    l.settings.ease = true;
    assert_eq!(l.sample(30, 7).unwrap().1.x, 0.15625);
    assert_eq!(l.sample(30, 9).unwrap().1.angle, 360.);
    assert_eq!(l.sample(30, 13), Some((4., l.settings.to.unwrap())));
    l.settings.fade_in = 2;
    l.settings.fade_out = 4;
    assert!(l.sample(30, 5).is_none());
    assert_eq!(l.sample(30, 6).unwrap().1.opacity, 0.5);
    assert_eq!(l.sample(30, 12).unwrap().1.opacity, 0.25);
    assert!(l.sample(30, 13).is_none());
    l.settings.duration = 2;
    assert!(l.sample(30, 7).is_none());
}

#[test]
fn version_four_requires_valid_layers_and_never_extends_the_base() {
    let temp = tempfile::tempdir().unwrap();
    let p = temp.path().join("Edit.noeticcut");
    let mut cut = Cut::default();
    assert!(cut.admit_layer(&clip(4)).is_err());
    cut.clips.push(clip(6));
    let mut l = layer(80);
    l.settings.key = Some(Chroma::default());
    l.settings.start = 4;
    cut.layers.push(l.clone());
    cut.save(&p, false).unwrap();
    let mut restored = Cut::load(&p).unwrap();
    assert_eq!(restored.version, 4);
    assert_eq!(restored.frames(), 6);
    assert_eq!(restored.layers[0].settings, l.settings);
    restored.version = 3;
    std::fs::write(&p, serde_json::to_vec(&restored).unwrap()).unwrap();
    assert!(Cut::load(&p).is_err());
    cut.layers[0].settings.from.scale = f32::NAN;
    assert!(cut.validate().is_err());
    cut.layers = vec![l.clone(); MAX_LAYERS];
    cut.validate().unwrap();
    assert!(cut.admit_layer(&clip(4)).is_err());
    cut.layers.push(l);
    assert!(cut.validate().is_err());
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn whole_frame_sampling_respects_single_frame_shutter_bounds() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = gpu::Renderer::new(&device);
    // At eight samples spatial jitter is identical for open and closed shutters.
    let mut scene = Scene {
        export_samples: 8,
        shutter: 360,
        ..Default::default()
    };
    for (frame, x) in [(1, -2.), (3, 2.)] {
        let mut camera = scene.camera;
        camera.target.x = x;
        scene.camera_keys.insert(frame, camera);
    }
    let mut shot = Clip::new("Moving".into(), scene);
    shot.first = 2;
    shot.last = 2;
    shot.subframes = false;
    let mut cut = Cut {
        clips: vec![shot],
        ..Default::default()
    };
    let mut render = |c: &Cut| {
        c.pixels(&mut renderer, &device, &queue, [96, 64], 1, false)
            .unwrap()
    };
    let held = render(&cut);
    cut.clips[0].subframes = true;
    let bounded = render(&cut);
    Arc::make_mut(&mut cut.clips[0].scene).shutter = 0;
    let closed = render(&cut);
    assert!(closed == bounded);
    assert!(
        closed == held,
        "A held frame borrowed motion outside the trim"
    );
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn embedded_overlay_spans_a_dissolve_and_respects_stack_order() {
    let temp = tempfile::tempdir().unwrap();
    let movie = |name: &str, color: [u8; 4]| {
        let p = temp.path().join(format!("{name}.mov"));
        files::animation(
            &p,
            [4, 4],
            [3, 30],
            false,
            &std::sync::Mutex::new(false),
            |_| Ok(color.repeat(16)),
        )
        .unwrap();
        Clip::load_source(&p).unwrap()
    };
    let red = movie("Red", [255, 0, 0, 255]);
    let mut blue = movie("Blue", [0, 0, 255, 255]);
    blue.dissolve = 1;
    let mut lower = layer(1);
    lower.clip = movie("Green", [0, 255, 0, 128]);
    lower.settings.start = 2;
    lower.settings.from.x = 0.5;
    let mut upper = layer(1);
    upper.clip = movie("White", [255; 4]);
    upper.settings.start = 3;
    let edit = Cut {
        clips: vec![red, blue],
        layers: vec![lower, upper],
        ..Default::default()
    };
    let path = temp.path().join("Layers.noeticcut");
    edit.save(&path, false).unwrap();
    let mut cut = Cut::load(&path).unwrap();
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = gpu::Renderer::new(&device);
    let mut pixel = |c: &Cut, f, draft| {
        c.pixels(&mut renderer, &device, &queue, [4, 4], f, draft)
            .unwrap()
    };
    assert_eq!(pixel(&cut, 3, false), [255; 64]);
    cut.layers.swap(0, 1);
    let ordered = pixel(&cut, 3, false);
    assert_eq!(&ordered[8..12], &[187, 255, 187, 255]);
    cut.layers[0].settings.enabled = false;
    let mixed = pixel(&cut, 3, false);
    assert_eq!(&mixed[0..4], &[188, 0, 188, 255]);
    assert_eq!(&mixed[8..12], &[137, 188, 137, 255]);
    assert_eq!(mixed, pixel(&cut, 3, true));
    assert_eq!(&pixel(&cut, 2, false)[8..12], &[187, 188, 0, 255]);
    assert_eq!(&pixel(&cut, 4, false)[8..12], &[0, 188, 187, 255]);
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn still_cache_distinguishes_world_visibility_resizes_and_source_edits() {
    let mut cut = Cut {
        clips: vec![clip(8)],
        layers: vec![layer(8)],
        ..Default::default()
    };
    Arc::make_mut(&mut cut.clips[0].scene).background = glam::Vec3::X;
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = gpu::Renderer::new(&device);
    let mut render = |c: &Cut, size| {
        c.pixels(&mut renderer, &device, &queue, size, 2, false)
            .unwrap()
    };
    let red = render(&cut, [40, 32]);
    assert_eq!(red, render(&cut, [40, 32]));
    cut.layers[0].settings.transparent = false;
    let world = render(&cut, [40, 32]);
    assert!(red != world);
    Arc::make_mut(&mut cut.layers[0].clip.scene).background = glam::Vec3::Z;
    let blue = render(&cut, [40, 32]);
    assert!(blue != world && blue != red);
    assert_eq!(render(&cut, [20, 16]).len(), 20 * 16 * 4);
    assert_eq!(blue, render(&cut, [40, 32]));
}
