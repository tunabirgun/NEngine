use super::*;
use crate::{
    cut::Clip,
    files,
    mesh::Mesh,
    scene::{Object, same_degrees},
};

fn orbit() -> Path {
    Path {
        points: vec![Vec3::Z, Vec3::X, -Vec3::Z, -Vec3::X],
        closed: true,
        start: 1,
        duration: 120,
        ease: false,
        orient: true,
        bank: 17.,
        target: Vec3::ZERO,
    }
}

fn studio() -> Scene {
    let mut s = Scene::empty();
    s.objects.push(Object::new("Pilot", Mesh::cube(), false));
    s.loop_exposure = true;
    s
}

#[test]
fn copied_sweep_uses_world_points_and_freezes_the_source_pose() {
    use crate::sweep::Sweep;
    let mut s = studio();
    s.end = 65;
    let curve = Sweep::default();
    let mut rail = Object::new("Guide", curve.mesh().unwrap(), true);
    rail.transform = Transform {
        position: Vec3::new(7., 3., -2.),
        rotation: Vec3::new(58., 7., -31.),
        scale: Vec3::splat(2.),
    };
    let matrix = rail.matrix();
    rail.sweep = Some(Arc::new(curve.clone()));
    s.objects.push(rail);
    let path = Path::from_sweep(&s, 1).unwrap();
    assert_eq!(path.duration, 64);
    assert!(!path.closed);
    assert!(path.orient);
    apply(&mut s, Target::Object(0), &path).unwrap();
    let local = Curve::new(&curve.points, false).unwrap();
    s.objects[1].transform.position = Vec3::ZERO;
    for frame in 1..=s.end {
        let (point, rotation) = local.sample((frame - 1) as f32 / 64.);
        let pose = s.objects[0].at(frame);
        assert!(matrix.transform_point3(point).distance(pose.position) < 1e-4);
        let direction = matrix.transform_vector3(rotation * Vec3::Z).normalize();
        assert!(pose.matrix().transform_vector3(Vec3::Z).dot(direction) > 0.9999);
    }
    assert!(Path::from_sweep(&s, 0).is_err());
    assert!(Path::from_sweep(&s, 999).is_err());
    s.objects[1].transform.scale.z = 0.5;
    assert!(Path::from_sweep(&s, 1).is_err());
}

#[test]
fn closed_track_keeps_distance_orientation_and_shutter_at_wrap() {
    let mut s = studio();
    s.seek(31).unwrap();
    let path = orbit();
    let curve = Curve::new(&path.points, true).unwrap();
    apply(&mut s, Target::Object(0), &path).unwrap();
    apply(&mut s, Target::Camera, &path).unwrap();
    let o = &s.objects[0];
    assert_eq!(s.end, 120);
    assert!(o.transform.position.distance(Vec3::X) < 1e-5);
    assert!(s.camera.eye().distance(Vec3::X) < 1e-5);
    assert!(same_degrees(o.keys[&1].rotation, o.keys[&121].rotation));
    assert!((s.camera_keys[&121].yaw - TAU).abs() < 1e-6);
    for i in 1..=120 {
        let a = o.keys[&i];
        let b = o.keys[&(i + 1)];
        let (p, r) = curve.sample((i - 1) as f32 / 120.);
        assert!(a.position.distance(p) < 1e-6);
        assert!((a.position.distance(b.position) * 120. / curve.length() - 1.).abs() < 0.002);
        assert!(s.camera_keys[&i].eye().distance(p) < 1e-5);
        let expected = r * Quat::from_rotation_z(path.bank.to_radians());
        for axis in [Vec3::X, Vec3::Y, Vec3::Z] {
            assert!(
                (a.matrix().transform_vector3(axis) - expected * axis).length() < 0.0001,
                "frame {i}"
            );
        }
    }
    s.seek(120).unwrap();
    let before = s.exposure_at(0.5).unwrap();
    s.seek(1).unwrap();
    let after = s.exposure_at(-0.5).unwrap();
    assert_eq!(before.camera, after.camera);
    assert_eq!(before.objects[0].transform, after.objects[0].transform);
    assert!(
        after.objects[0]
            .transform
            .matrix()
            .transform_vector3(Vec3::Z)
            .dot(Vec3::X)
            > 0.99
    );
}

#[test]
fn tilted_closed_path_uses_the_nearest_euler_branch_through_the_seam() {
    let mut s = studio();
    let mut path = orbit();
    path.bank = -23.;
    path.duration = 16;
    path.points = (0..16)
        .map(|i| {
            let q = (i as f32 + 0.5) * TAU / 16.;
            Quat::from_rotation_x(30f32.to_radians()) * Vec3::new(-q.cos(), 0., q.sin())
        })
        .collect();
    s.end = path.duration;
    apply(&mut s, Target::Object(0), &path).unwrap();
    let curve = Curve::new(&path.points, true).unwrap();
    s.seek(s.end).unwrap();
    let mid = s.exposure_at(0.5).unwrap();
    let expected = curve.sample(15.5 / 16.).1 * Quat::from_rotation_z(path.bank.to_radians());
    for axis in [Vec3::X, Vec3::Y, Vec3::Z] {
        let actual = mid.objects[0].matrix().transform_vector3(axis);
        assert!(
            actual.dot(expected * axis) > 0.98,
            "{axis} mapped to {actual}"
        );
    }
}

#[test]
fn open_eased_route_preserves_pose_and_other_tracks() {
    let mut s = studio();
    s.camera_keys.insert(1, s.camera);
    let pose = Transform {
        rotation: Vec3::splat(42.),
        scale: Vec3::new(1., 3., 2.),
        ..Default::default()
    };
    let o = &mut s.objects[0];
    o.keys.extend([(1, pose), (10, pose)]);
    o.shutter_cuts.push(10);
    o.interpolation = Interpolation::Hold;
    s.seek(1).unwrap();
    s.camera.distance = 42.;
    let path = Path {
        points: vec![Vec3::ZERO, Vec3::X],
        closed: false,
        orient: false,
        ease: true,
        start: 101,
        duration: 100,
        ..orbit()
    };
    apply(&mut s, Target::Object(0), &path).unwrap();
    assert_eq!(s.end, 201);
    let o = &s.objects[0];
    assert!(o.shutter_cuts.is_empty());
    assert_eq!(o.interpolation, Interpolation::Linear);
    assert_eq!(o.keys.len(), 101);
    assert_eq!(o.at(1), pose);
    assert_eq!(
        o.at(201),
        Transform {
            position: Vec3::X,
            ..pose
        }
    );
    assert!((o.at(126).position.x - 0.15625).abs() < 1e-6);
    assert_eq!(s.camera_keys.len(), 1);
    assert_eq!(s.camera.distance, 42.);
}

#[test]
fn paths_persist_in_project_and_cut_without_overriding_edited_keys() {
    let mut s = studio();
    let path = orbit();
    apply(&mut s, Target::Camera, &path).unwrap();
    apply(&mut s, Target::Object(0), &path).unwrap();
    s.objects[0].keys.get_mut(&2).unwrap().position = Vec3::Y;
    assert_eq!(Clip::new("Shot".into(), s.clone()).scene.version, 15);
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Flight.noetic");
    files::save(&s, &file, false).unwrap();
    let mut loaded = files::load(&file).unwrap();
    assert_eq!(loaded.version, 15);
    assert_eq!(loaded.camera_flight.as_deref(), Some(&path));
    assert_eq!(loaded.objects[0].flight.as_deref(), Some(&path));
    loaded.seek(2).unwrap();
    assert_eq!(loaded.objects[0].transform.position, Vec3::Y);
}

#[test]
fn invalid_route_or_camera_leaves_project_untouched() {
    let mut s = studio();
    let snapshot = serde_json::to_vec(&s).unwrap();
    for path in [
        Path {
            duration: 2,
            ..orbit()
        },
        Path {
            points: vec![Vec3::Y - Vec3::X, Vec3::Y + Vec3::X],
            closed: false,
            duration: 3,
            ..orbit()
        },
        Path {
            start: u32::MAX,
            ..orbit()
        },
        Path {
            duration: u32::MAX,
            ..orbit()
        },
        Path {
            target: Vec3::X,
            ..orbit()
        },
        Path {
            points: vec![Vec3::Z; 3],
            ..orbit()
        },
        Path {
            bank: f32::NAN,
            ..orbit()
        },
    ] {
        assert!(apply(&mut s, Target::Camera, &path).is_err());
        assert_eq!(serde_json::to_vec(&s).unwrap(), snapshot);
    }
    s.objects[0].body = crate::dynamics::Body::fixed_sphere();
    assert!(apply(&mut s, Target::Object(0), &orbit()).is_err());
    assert!(!s.has_flight());
}

#[test]
fn cli_path_input_is_bounded_and_rejects_unknown_options() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Flight.json");
    let recipe = r#"{"points":[[0,0,0],[0,1,0]],"duration":12}"#;
    std::fs::write(&file, recipe).unwrap();
    let path = Path::load(&file).unwrap();
    assert_eq!(path.start, 1);
    assert!(!path.closed);
    std::fs::write(&file, recipe.replace("12", "12,\"oops\":true")).unwrap();
    assert!(Path::load(&file).is_err());
    std::fs::write(&file, recipe.to_owned() + &" ".repeat(65536)).unwrap();
    assert!(Path::load(&file).is_err());
}
