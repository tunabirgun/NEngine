use super::*;
mod layers;

fn clip(n: u32) -> Clip {
    let mut s = Scene::empty();
    s.end = n;
    s.fps = 30;
    Clip::new("Shot".into(), s)
}

#[test]
fn smooth_playback_samples_both_sides_of_the_rate_conversion() {
    let mut c = clip(24);
    let scene = Arc::make_mut(&mut c.scene);
    scene.fps = 24;
    scene.loop_exposure = true;
    let frames: Vec<_> = (0..c.frames(30)).map(|i| c.source_time(30, i)).collect();
    assert_eq!(frames.len(), 30);
    assert!(frames.windows(2).all(|p| (p[1] - p[0] - 0.8).abs() < 1e-8));
    c.reverse = true;
    assert!((c.source_time(30, 29) - 24.8).abs() < 1e-8);
    c.first = 4;
    c.last = 19;
    assert_eq!(c.source_time(30, 19), 4.);
    assert_eq!(c.source_time(30, 1), 18.2);
    c.subframes = false;
    assert_eq!(c.source_time(30, 1), 19.);
}

#[test]
fn older_edits_keep_original_hold_timing() {
    let mut value = serde_json::to_value(Cut {
        clips: vec![clip(3)],
        ..Default::default()
    })
    .unwrap();
    value["version"] = 1.into();
    value["clips"][0]
        .as_object_mut()
        .unwrap()
        .remove("subframes");
    value["clips"][0]["scene"]["version"] = 5.into();
    let read: Cut = serde_json::from_value(value).unwrap();
    read.validate().unwrap();
    assert!(!read.clips[0].subframes);
    assert_eq!(read.clips[0].source_time(60, 1), 1.);
}

#[test]
fn slow_motion_holds_every_pose_equally_in_either_direction() {
    let mut c = clip(3);
    for speed in [25, 50, 100] {
        c.speed = speed;
        for rev in [false, true] {
            c.reverse = rev;
            let frames: Vec<_> = (0..c.frames(30)).map(|i| c.source_frame(30, i)).collect();
            let poses = if rev { [3, 2, 1] } else { [1, 2, 3] };
            assert_eq!(
                frames,
                poses
                    .into_iter()
                    .flat_map(|p| std::iter::repeat_n(p, (100 / speed) as usize))
                    .collect::<Vec<_>>()
            );
        }
    }
}
#[test]
fn trim_retime_and_reverse_respect_inclusive_bounds() {
    let mut c = clip(60);
    c.first = 11;
    c.last = 40;
    assert_eq!(c.frames(24), 24);
    assert_eq!(c.frames(60), 60);
    assert_eq!(c.source_frame(24, 8), 21);
    c.speed = 200;
    assert_eq!(c.frames(30), 15);
    assert_eq!(c.source_frame(30, 14), 39);
    c.reverse = true;
    assert_eq!(c.source_frame(30, 0), 40);
    assert_eq!(c.source_frame(30, 14), 12);
    c.speed = 25;
    assert_eq!(c.frames(60), 240);
    assert_eq!(c.source_frame(60, 239), 11);
}
#[test]
fn overlap_maps_both_sources_and_forbids_triple_blends() {
    let mut cut = Cut {
        clips: vec![clip(12), clip(10), clip(7)],
        ..Default::default()
    };
    cut.clips[1].dissolve = 4;
    cut.clips[2].dissolve = 6;
    assert!(cut.validate().is_err());
    cut.normalize();
    cut.validate().unwrap();
    assert_eq!(cut.clips[2].dissolve, 5);
    assert_eq!(cut.frames(), 20);
    assert_eq!(cut.start(1), 9);
    assert_eq!(cut.start(2), 14);
    assert!(cut.exposure(0).is_err());
    assert!(cut.exposure(21).is_err());
    for f in 1..=20 {
        let e = cut.exposure(f).unwrap();
        let shot = if f < 9 {
            0
        } else if f < 14 {
            1
        } else {
            2
        };
        assert_eq!(e.shot, shot);
        assert_eq!(e.source, (1 + f - cut.start(shot)) as f64);
        match f {
            9..=12 => assert_eq!(e.blend, Some((f as f64, (f - 8) as f32 / 5.))),
            14..=18 => assert_eq!(e.blend, Some(((f - 8) as f64, (f - 13) as f32 / 6.))),
            _ => assert_eq!(e.blend, None),
        }
    }
}
#[test]
fn every_valid_montage_frame_has_the_expected_contributors() {
    for length in 1..8 {
        for fade in 0..10 {
            let mut cut = Cut {
                clips: vec![clip(3), clip(length), clip(7), clip(1)],
                ..Default::default()
            };
            for c in &mut cut.clips {
                c.dissolve = fade;
            }
            cut.normalize();
            cut.validate().unwrap();
            for f in 1..=cut.frames() {
                let active: Vec<_> = cut
                    .clips
                    .iter()
                    .enumerate()
                    .filter(|(i, c)| {
                        let start = cut.start(*i);
                        (start..start + c.frames(cut.fps)).contains(&f)
                    })
                    .map(|(i, _)| i)
                    .collect();
                let e = cut.exposure(f).unwrap();
                assert_eq!(e.shot, *active.last().unwrap());
                assert_eq!(active.len(), 1 + usize::from(e.blend.is_some()));
            }
        }
    }
}
#[test]
fn dissolve_mixes_linear_light_and_preserves_opaque_pixels() {
    let mut incoming = [0, 255, 42, 255];
    dissolve(&mut incoming, &[255, 0, 42, 255], 0.5);
    assert_eq!(incoming, [188, 188, 42, 255]);
}

#[test]
fn dissolve_normalizes_coverage_before_returning_straight_color() {
    let mut a = [
        [255, 0, 0, 128],
        [235, 22, 11, 0],
        [35, 77, 93, 64],
        [1, 2, 3, 0],
        [0, 0, 0, 255],
    ];
    let b = [
        [0, 0, 255, 64],
        [0, 200, 80, 255],
        [25, 8, 200, 0],
        [40, 50, 60, 0],
        [255, 255, 255, 255],
    ];
    dissolve(a.as_flattened_mut(), b.as_flattened(), 0.5);
    // At equal time weights the first incoming shot contributes twice
    // the linear radiance because it has twice the coverage.
    assert_eq!(
        a,
        [
            [213, 0, 156, 96],
            [0, 200, 80, 128],
            [35, 77, 93, 32],
            [0; 4],
            [188, 188, 188, 255],
        ]
    );
    let mut edge = [255, 255, 255, 1];
    dissolve(&mut edge, &[0; 4], 0.25);
    assert_eq!(edge, [0; 4]);
}

#[test]
fn transparent_clips_upgrade_without_changing_opaque_shots() {
    let mut scene = Scene::empty();
    scene.transparent_background = true;
    let matte = Clip::new("Matte".into(), scene);
    assert_eq!(matte.scene.version, 12);
    let mut opaque = Scene::empty();
    opaque.version = 12;
    let held = Clip::new("Opaque".into(), opaque);
    assert_eq!(held.scene.version, 12);
    let cut = Cut {
        clips: vec![clip(4), matte, held],
        ..Default::default()
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Matte.noeticcut");
    cut.save(&path, false).unwrap();
    let restored = Cut::load(&path).unwrap();
    assert_eq!(restored.clips[0].scene.version, 6);
    assert!(!restored.clips[0].scene.transparent_background);
    assert!(restored.clips[1].scene.transparent_background);
    assert!(!restored.clips[2].scene.transparent_background);
}
#[test]
fn cut_roundtrip_is_self_contained_and_rejects_bad_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Reel.noeticcut");
    let mut cut = Cut::default();
    assert!(cut.save(&path, false).is_err());
    cut.clips.push(Clip::new("Studio".into(), Scene::default()));
    cut.clips.push(clip(1));
    cut.save(&path, false).unwrap();
    assert!(cut.save(&path, false).is_err());
    let read = Cut::load(&path).unwrap();
    assert_eq!(read.frames(), cut.frames());
    assert_eq!(
        read.clips[0].scene.objects[0].mesh,
        cut.clips[0].scene.objects[0].mesh
    );
    cut.clips[1].first = 2;
    assert!(cut.save(&path, true).is_err());
    assert_eq!(Cut::load(&path).unwrap().frames(), read.frames());
    cut.clips = vec![clip(100000), clip(1)];
    assert!(cut.validate().is_err());
    cut.clips = vec![clip(1); 32];
    assert!(cut.admit_clip(&clip(1)).is_err());
}

#[test]
fn rendered_shots_can_be_reversed_retimed_and_reopened_without_a_path() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Shot.mov");
    let doc = dir.path().join("Movie.noeticcut");
    let color = |i| [20 * i, 0, 0, 255];
    files::animation(
        &path,
        [4, 4],
        [6, 24],
        false,
        &std::sync::Mutex::new(false),
        |i| Ok(color(i as u8).repeat(16)),
    )
    .unwrap();
    let mut shot = Clip::load_source(&path).unwrap();
    assert!(shot.is_movie());
    assert!(!shot.subframes);
    shot.first = 2;
    shot.last = 5;
    shot.reverse = true;
    shot.speed = 50;
    let mut cut = Cut {
        fps: 24,
        clips: vec![shot],
        ..Default::default()
    };
    cut.save(&doc, false).unwrap();
    assert!(
        !std::fs::read_to_string(&doc)
            .unwrap()
            .contains(&*path.to_string_lossy())
    );
    let saved = Cut::load(&doc).unwrap();
    assert_eq!(saved.version, 3);
    assert_eq!(saved.frames(), 8);
    let mut clip = saved.clips[0].clone();
    let footage = clip.footage.as_ref().unwrap();
    for i in 0..8 {
        let t = clip.source_time(24, i);
        assert_eq!(
            footage.frame(t, [4, 4], false).unwrap(),
            color(5 - i as u8 / 2).repeat(16)
        );
    }
    clip.subframes = true;
    let mid = footage
        .frame(clip.source_time(24, 1), [4, 4], false)
        .unwrap();
    assert!((90..=91).contains(&mid[0]));
    let last = footage
        .frame(clip.source_time(24, 7), [4, 4], false)
        .unwrap();
    assert_eq!(last, color(2).repeat(16));
    Arc::make_mut(&mut cut.clips[0].scene).fps = 25;
    assert!(cut.save(&doc, true).is_err());
    assert_eq!(Cut::load(&doc).unwrap().frames(), 8);
}
