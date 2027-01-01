use super::*;
use crate::mesh::Mesh;
use crate::scene::{Object, Transform};

#[test]
fn last_bone_and_sample_budget_use_the_entire_armature() {
    let mut scene = Scene::empty();
    let mut o = Object::new("Fin", Mesh::cube(), false);
    o.bind_rig_count(64).unwrap();
    let rig = o.rig.as_mut().unwrap();
    rig.key(1, true);
    let mut poses = [Quat::IDENTITY; 64];
    poses[63] = Quat::from_rotation_x(0.5);
    rig.import_pose(poses, Some(11));
    scene.objects.push(o);
    scene.end = 11;
    let text = check(&scene, false).unwrap().text();
    assert!(
        text.contains("64 bone tracks") && text.contains("Fin bone 64"),
        "{text}"
    );
    scene.end = 32000;
    assert!(check(&scene, false).unwrap_err().contains("two million"));
}

fn clip() -> Scene {
    let mut scene = Scene::empty();
    scene.end = 11;
    let mut o = Object::new("Marker", Mesh::cube(), false);
    for f in 1..=scene.end {
        let pose = Transform {
            position: Vec3::X * (f - 1) as f32 * 0.1,
            ..Default::default()
        };
        o.keys.insert(f, pose);
    }
    scene.objects.push(o);
    scene
}

fn failure(scene: &Scene, looped: bool, expected: &str) {
    let report = check(scene, looped).unwrap();
    assert!(!report.passed(), "{}", report.text());
    assert!(
        report.failures.iter().any(|line| line.contains(expected)),
        "{}",
        report.text()
    );
}

#[test]
fn native_studies_wrap_without_moving_the_playhead() {
    for (mut scene, subject) in [
        (crate::motion::walk(), "heel slip"),
        (crate::rig::lotus(), "Local bone rotation"),
    ] {
        scene.seek(11).unwrap();
        let report = check(&scene, true).unwrap();
        assert!(report.passed(), "{}", report.text());
        assert!(report.text().contains(subject));
        assert!(report.text().contains("velocity change"));
        assert_eq!(scene.frame, 11);
    }
}

#[test]
fn walk_contacts_are_checked_on_both_sides() {
    let mut scene = crate::motion::walk();
    for (name, f, offset) in [
        ("Right sole", 2, Vec3::X),
        ("Left sole", 25, Vec3::Z),
        ("Right sole", 7, -Vec3::Y),
        ("Left sole", 19, Vec3::Y),
        ("Left thigh", 1, Vec3::Y),
    ] {
        let item = scene.objects.iter_mut().find(|o| o.name == name).unwrap();
        item.keys.get_mut(&f).unwrap().position += offset * 0.01;
    }
    let report = check(&scene, false).unwrap();
    for issue in [
        "heel slip",
        "toe slip",
        "ground penetration",
        "planted lift",
        "leg length error",
    ] {
        assert!(
            report.failures.iter().any(|s| s.contains(issue)),
            "{}",
            report.text()
        );
    }
}

#[test]
fn loop_checks_steps_and_velocity_separately() {
    let mut scene = clip();
    assert!(check(&scene, false).unwrap().passed());
    failure(&scene, true, "loop seam");
    // A parabolic arc ends exactly where it began but reverses velocity.
    for (&f, key) in scene.objects[0].keys.iter_mut() {
        key.position.x = (f as f32 - 6.).powi(2) * 0.02;
    }
    failure(&scene, true, "loop velocity change");
}

#[test]
fn warns_on_holds_and_local_spacing_without_failing() {
    let mut scene = clip();
    scene.objects[0].keys.get_mut(&6).unwrap().position.x += 0.5;
    let report = check(&scene, false).unwrap();
    assert!(report.passed());
    assert!(
        report
            .reviews
            .iter()
            .any(|s| s.contains("frame 6 (0.208 s)"))
    );
    scene.objects[0].keys.retain(|&k, _| k == 1 || k == 11);
    scene.objects[0].interpolation = Interpolation::Hold;
    scene.objects[0].keys.get_mut(&11).unwrap().position.x = 50.;
    let report = check(&scene, false).unwrap();
    assert!(report.passed());
    assert!(report.text().contains("9 held transitions"));
}

#[test]
fn jumps_in_pose_camera_and_bones_name_the_track() {
    let mut scene = clip();
    let key = scene.objects[0].keys.get_mut(&6).unwrap();
    key.position.y = 50.;
    key.rotation.z = 170.;
    key.scale.x = 4.;
    let mut cut = scene.camera;
    cut.yaw += 1.6;
    cut.fov += 30.;
    scene
        .camera_keys
        .extend([(1, scene.camera), (5, scene.camera), (6, cut)]);
    scene.objects[0].bind_rig().unwrap();
    let rig = scene.objects[0].rig.as_mut().unwrap();
    rig.key(5, true);
    let mut rotations = [Quat::IDENTITY; 4];
    rotations[2] = Quat::from_rotation_x(2.);
    rig.import_pose(rotations, Some(6));
    let report = check(&scene, false).unwrap();
    for issue in [
        "Object position",
        "Object rotation",
        "Object scale",
        "Camera position",
        "Camera rotation",
        "Camera FOV",
        "Marker bone 3",
    ] {
        assert!(
            report
                .failures
                .iter()
                .any(|s| s.contains(issue) && s.contains("frame 6")),
            "{}",
            report.text()
        );
    }
}

#[test]
fn equivalent_euler_angles_and_hidden_tracks_do_not_move_the_scene() {
    let mut scene = clip();
    scene.objects[0].visible = false;
    assert!(check(&scene, false).unwrap_err().contains("No motion"));
    scene.objects[0].visible = true;
    for (&f, key) in scene.objects[0].keys.iter_mut() {
        key.rotation.y = if f > 5 { 360. } else { 0. };
    }
    assert!(check(&scene, false).unwrap().passed());
    scene.fps = 0;
    assert!(check(&scene, false).is_err());
}
