use super::*;

fn near(actual: Vec3, expected: Vec3) {
    assert!(
        actual.distance(expected) < 1e-4,
        "{actual:?} != {expected:?}"
    );
}

#[test]
fn bind_follows_longest_axis_and_rest_is_exact() {
    let mut mesh = Mesh::cube();
    for p in &mut mesh.positions {
        *p = *p * Vec3::new(3., 1., 1.) + Vec3::new(3., 2., 1.);
    }
    let rig = Rig::bind(&mesh).unwrap();
    let segments = rig.segments(1);
    assert_eq!(segments.len(), BONES);
    near(segments[0].0, Vec3::new(0., 2., 1.));
    near(segments[BONES - 1].1, Vec3::new(6., 2., 1.));
    assert_eq!(rig.deform(&mesh, 10).unwrap(), mesh);
    assert!(rig.weights[0][0] > rig.weights[0][3]);
    assert!(rig.weights[1][3] > rig.weights[1][0]);
}

#[test]
fn parents_move_descendants_and_branch_independently() {
    let mut rig = Rig::bind(&Mesh::cube()).unwrap();
    rig.bones[3].parent = Some(0);
    rig.bones[3].offset = Vec3::X;
    rig.pose[0].z = 90.;
    rig.pose[1].z = -90.;
    let s = rig.segments(1);
    near(s[0].1, Vec3::new(-0.5, -1., 0.));
    near(s[2].1, Vec3::new(-0.5, 0., 0.));
    near(s[3].0, s[0].1);
    near(s[3].1, Vec3::new(-0.5, 0., 0.));
    rig.pose[1].x = 55.;
    assert_eq!(rig.segments(1)[3], s[3]);
}

#[test]
fn ik_reaches_in_object_space_below_a_rotated_parent() {
    let rig = Rig::bind(&Mesh::cube()).unwrap();
    let mut pose = REST;
    pose[0] = Vec3::new(20., -18., 50.);
    pose[1].x = 12.;
    let target = rig.fk(pose)[1].head + Vec3::new(0.25, 0.4, -0.2);
    rig.solve_ik(&mut pose, 2, target, Vec3::X);
    let joints = rig.fk(pose);
    near(joints[2].tail, target);
    near(joints[3].head, target);
    assert_eq!(pose[0], Vec3::new(20., -18., 50.));
    assert_eq!(pose[3], Vec3::ZERO);
}

#[test]
fn ik_preserves_turns_on_the_degree_track() {
    let rig = Rig::bind(&Mesh::cube()).unwrap();
    let mut pose = REST;
    pose[0].z = 360.;
    let target = rig.root + Vec3::new(0.2, 0.8, 0.);
    rig.solve_ik(&mut pose, 1, target, Vec3::X);
    assert!((pose[0].z - 360.).abs() < 90.);
    near(rig.fk(pose)[1].tail, target);
}

#[test]
fn ik_clamps_both_limits_and_handles_a_folded_chain() {
    let mut rig = Rig::bind(&Mesh::cube()).unwrap();
    let mut pose = REST;
    rig.solve_ik(&mut pose, 1, rig.root, Vec3::Y);
    near(rig.fk(pose)[1].tail, rig.root);
    rig.solve_ik(&mut pose, 1, rig.root + Vec3::NEG_Z * 15., Vec3::Z);
    near(rig.fk(pose)[1].tail, rig.root - Vec3::Z);
    rig.bones[1].offset *= 0.5;
    rig.solve_ik(&mut pose, 1, rig.root + Vec3::X * 0.1, Vec3::Y);
    near(rig.fk(pose)[1].tail, rig.root + Vec3::X * 0.25);
    assert!(valid_pose(&pose));
}

#[test]
fn paint_preserves_normalization_and_snapshot_isolation() {
    let mesh = Mesh::sphere();
    let mut rig = Rig::bind(&mesh).unwrap();
    let snapshot = rig.clone();
    assert!(Arc::ptr_eq(&snapshot.weights, &rig.weights));
    for amount in [1., 0., 0.7, 0.35] {
        assert!(rig.set_weight(0, 2, amount));
        assert_eq!(rig.weights[0][2], amount);
        assert!((rig.weights[0].iter().sum::<f32>() - 1.).abs() < 1e-6);
        rig.validate(mesh.positions.len()).unwrap();
    }
    assert_ne!(snapshot.weights[0], rig.weights[0]);
    rig.reweight(&mesh);
    assert_eq!(snapshot.weights, rig.weights);
}

#[test]
fn skinning_blends_about_joint_pivots_and_preserves_topology() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind(&mesh).unwrap();
    rig.pose[1].z = 45.;
    Arc::make_mut(&mut rig.weights)[0] = [0.5, 0.5, 0., 0.];
    let posed = rig.deform(&mesh, 1).unwrap();
    let pivot = rig.segments(1)[1].0;
    let p = mesh.positions[0];
    let rotated = pivot + Quat::from_rotation_z(45_f32.to_radians()) * (p - pivot);
    near(posed.positions[0], (p + rotated) * 0.5);
    assert_eq!(posed.triangles, mesh.triangles);
    assert!(
        posed
            .positions
            .iter()
            .all(|v| v.is_finite() && v.length() <= 5.)
    );
    assert_eq!(mesh, Mesh::cube());
}

#[test]
fn keys_interpolate_hold_endpoints_and_round_trip() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind(&mesh).unwrap();
    let mut end = REST;
    end[0].z = 180.;
    rig.keys = Arc::new(BTreeMap::from([(10, REST), (30, end)]));
    let serialized = serde_json::to_string(&rig).unwrap();
    let loaded: Rig = serde_json::from_str(&serialized).unwrap();
    loaded.validate(mesh.positions.len()).unwrap();
    assert_eq!(loaded.sample(1), REST);
    assert_eq!(loaded.sample(10), REST);
    assert_eq!(loaded.sample(20)[0].z, 90.);
    assert_eq!(loaded.sample(30), end);
    assert_eq!(loaded.sample(40), end);
    near(loaded.segments(20)[3].1, Vec3::new(-2., -1., 0.));
    let p = mesh.positions[0];
    let expected = loaded.root + Quat::from_rotation_z(90_f32.to_radians()) * (p - loaded.root);
    near(loaded.deform(&mesh, 20).unwrap().positions[0], expected);
}

#[test]
fn rejects_malformed_rigs_and_invalid_meshes() {
    assert!(Rig::bind(&Mesh::default()).is_err());
    let mut mesh = Mesh::cube();
    let rig = Rig::bind(&mesh).unwrap();
    let n = mesh.positions.len();
    assert!(rig.validate(n + 1).is_err());
    assert!(rig.deform(&Mesh::plane(), 1).is_err());
    for row in [[0.; BONES], [-0.1, 0.5, 0.5, 0.1], [f32::NAN; BONES]] {
        let mut bad = rig.clone();
        Arc::make_mut(&mut bad.weights)[0] = row;
        assert!(bad.validate(n).is_err());
    }
    let mut bad = rig.clone();
    bad.bones[1].parent = Some(2);
    assert!(bad.validate(n).is_err());
    assert!(bad.segments(1).is_empty());
    let mut bad = rig.clone();
    bad.bones[1].offset = Vec3::ZERO;
    assert!(bad.validate(n).is_err());
    let mut bad = rig.clone();
    bad.pose[0].x = f32::INFINITY;
    assert!(bad.deform(&mesh, 1).is_err());
    let mut bad = rig.clone();
    Arc::make_mut(&mut bad.keys).insert(0, REST);
    assert!(bad.validate(n).is_err());
    mesh.positions[0].x = f32::NAN;
    assert!(Rig::bind(&mesh).is_err());
    assert!(rig.deform(&mesh, 1).is_err());
}
