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
    assert_eq!(segments.len(), 4);
    near(segments[0].0, Vec3::new(0., 2., 1.));
    near(segments[4 - 1].1, Vec3::new(6., 2., 1.));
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
    let mut pose = rig.rest_pose();
    pose[0] = Vec3::new(20., -18., 50.);
    pose[1].x = 12.;
    let target = rig.fk(&pose)[1].head + Vec3::new(0.25, 0.4, -0.2);
    rig.solve_ik(&mut pose, 2, target, Vec3::X);
    let joints = rig.fk(&pose);
    near(joints[2].tail, target);
    near(joints[3].head, target);
    assert_eq!(pose[0], Vec3::new(20., -18., 50.));
    assert_eq!(pose[3], Vec3::ZERO);
}

#[test]
fn ik_preserves_turns_on_the_degree_track() {
    let rig = Rig::bind(&Mesh::cube()).unwrap();
    let mut pose = rig.rest_pose();
    pose[0].z = 360.;
    let target = rig.root + Vec3::new(0.2, 0.8, 0.);
    rig.solve_ik(&mut pose, 1, target, Vec3::X);
    assert!((pose[0].z - 360.).abs() < 90.);
    near(rig.fk(&pose)[1].tail, target);
}

#[test]
fn ik_clamps_both_limits_and_handles_a_folded_chain() {
    let mut rig = Rig::bind(&Mesh::cube()).unwrap();
    let mut pose = rig.rest_pose();
    rig.solve_ik(&mut pose, 1, rig.root, Vec3::Y);
    near(rig.fk(&pose)[1].tail, rig.root);
    rig.solve_ik(&mut pose, 1, rig.root + Vec3::NEG_Z * 15., Vec3::Z);
    near(rig.fk(&pose)[1].tail, rig.root - Vec3::Z);
    rig.bones[1].offset *= 0.5;
    rig.solve_ik(&mut pose, 1, rig.root + Vec3::X * 0.1, Vec3::Y);
    near(rig.fk(&pose)[1].tail, rig.root + Vec3::X * 0.25);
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
    let mut end = rig.rest_pose();
    end[0].z = 180.;
    rig.keys = Arc::new(BTreeMap::from([(10, rig.rest_pose()), (30, end.clone())]));
    let serialized = serde_json::to_string(&rig).unwrap();
    let loaded: Rig = serde_json::from_str(&serialized).unwrap();
    loaded.validate(mesh.positions.len()).unwrap();
    assert_eq!(loaded.sample(1), rig.rest_pose());
    assert_eq!(loaded.sample(10), rig.rest_pose());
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
    for row in [[0.; 4], [-0.1, 0.5, 0.5, 0.1], [f32::NAN; 4]] {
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
    Arc::make_mut(&mut bad.keys).insert(0, rig.rest_pose());
    assert!(bad.validate(n).is_err());
    mesh.positions[0].x = f32::NAN;
    assert!(Rig::bind(&mesh).is_err());
    assert!(rig.deform(&mesh, 1).is_err());
}

#[test]
fn every_supported_count_preserves_rest_and_bounds_influences() {
    let mesh = Mesh::cube();
    assert!(Rig::bind_count(&mesh, 0).is_err());
    assert!(Rig::bind_count(&mesh, MAX_BONES + 1).is_err());
    for count in 1..=MAX_BONES {
        let mut rig = Rig::bind_count(&mesh, count).unwrap();
        assert_eq!(rig.len(), count);
        assert_eq!(rig.extended(), count != 4);
        assert_eq!(rig.joints().len(), count);
        assert_eq!(rig.orientations(1), vec![Quat::IDENTITY; count]);
        assert_eq!(rig.deform(&mesh, 1).unwrap(), mesh);
        near(rig.segments(1)[count - 1].1, Vec3::Y);
        let encoded = serde_json::to_value(&rig).unwrap();
        assert_eq!(encoded.get("indices").is_some(), count > 4);
        let copy: Rig = serde_json::from_value(encoded).unwrap();
        copy.validate(mesh.positions.len()).unwrap();
        assert_eq!(copy.influences(), rig.influences());
        for (v, p) in mesh.positions.iter().enumerate() {
            assert_eq!(rig.indices(v), copy.indices(v));
            assert!(rig.indices(v).iter().all(|&i| (i as usize) < count));
            let end = if p.y < 0. { 0 } else { count - 1 };
            assert!(rig.weight(v, end) > 0.);
            assert!(rig.influences()[v].iter().filter(|&&w| w > 0.).count() <= count.min(4));
        }
        if count == 1 {
            assert!(!rig.set_weight(0, 0, 0.));
            assert_eq!(rig.weight(0, 0), 1.);
        }
        if count == MAX_BONES {
            assert!(rig.add_child(0).is_err());
        }
    }
}

#[test]
fn legacy_dense_skin_round_trips_through_an_unweighted_branch() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind(&mesh).unwrap();
    rig.import_pose([Quat::from_rotation_z(0.08); 4], Some(5));
    let before = serde_json::to_vec(&rig).unwrap();
    let original = rig.deform(&mesh, 5).unwrap();
    let id = rig.add_child(0).unwrap();
    assert_eq!(id, 4);
    assert_eq!(rig.sample(5)[id], Vec3::ZERO);
    assert_eq!(rig.deform(&mesh, 5).unwrap(), original);
    assert!(
        rig.influences()
            .iter()
            .enumerate()
            .all(|(v, _)| rig.weight(v, id) == 0.)
    );
    assert!(rig.remove_leaf(0).is_err());
    assert!(rig.remove_leaf(1).is_err());
    assert!(rig.remove_leaf(5).is_err());
    rig.remove_leaf(id).unwrap();
    assert_eq!(serde_json::to_vec(&rig).unwrap(), before);
}

fn chain(count: usize, weights: Weights, ids: Indices) -> Result<Rig, String> {
    Rig::from_skin(
        (0..count).map(|i| Vec3::Y * i as f32).collect(),
        (0..count).map(|i| i.checked_sub(1)).collect(),
        vec![weights; 4],
        vec![ids; 4],
    )
}

#[test]
fn sparse_paint_replaces_the_weakest_and_preserves_cow_history() {
    let mut rig = chain(64, [0.1, 0.2, 0.3, 0.4], [3, 7, 13, 44]).unwrap();
    let before = rig.clone();
    assert!(rig.set_weight(1, 63, 0.55));
    assert_eq!(rig.weight(1, 63), 0.55);
    assert_eq!(rig.weight(1, 3), 0.);
    assert!((rig.weight(1, 7) - 0.1).abs() < 1e-6);
    assert_eq!(before.indices(1), [3, 7, 13, 44]);
    assert_eq!(before.weight(1, 3), 0.1);
    for (id, value) in [(63, 1.), (63, 0.), (11, 0.3), (44, 0.7), (21, 0.2)] {
        rig.set_weight(1, id, value);
        assert_eq!(rig.weight(1, id), value);
        rig.validate(4).unwrap();
    }
    assert!(!rig.set_weight(1, 64, 0.9));
    assert!(!rig.set_weight(4, 0, 0.9));
    assert!(!rig.set_weight(0, 0, f32::NAN));
    let mut rigid = chain(5, [1., 0., 0., 0.], [0; 4]).unwrap();
    assert!(rigid.set_weight(0, 0, 0.25));
    assert_eq!(rigid.influences()[0], [0.25; 4]);
    rigid.validate(4).unwrap();
}

#[test]
fn removing_an_interior_leaf_remaps_other_branches_keys_and_shared_weights() {
    let mut rig = chain(5, [0.125, 0.375, 0.25, 0.25], [0, 4, 3, 1]).unwrap();
    rig.bones[4].parent = Some(0);
    rig.add_child(3).unwrap();
    rig.add_child(5).unwrap();
    rig.pose[5] = Vec3::Z * 5.;
    rig.key(1, true);
    rig.key(9, true);
    rig.shutter_cuts.push(9);
    Arc::make_mut(&mut rig.keys).get_mut(&9).unwrap()[6] = Vec3::X * 30.;
    let old = rig.clone();
    rig.remove_leaf(4).unwrap();
    rig.validate(4).unwrap();
    assert_eq!(rig.len(), 6);
    assert_eq!(rig.bones[5].parent, Some(4));
    assert_eq!(rig.pose[4], Vec3::Z * 5.);
    assert_eq!(rig.sample(8)[5], Vec3::ZERO);
    assert_eq!(rig.sample(9)[5], Vec3::X * 30.);
    assert_eq!(rig.weight(0, 0), 0.5);
    assert_eq!(rig.weight(0, 3), 0.25);
    assert_eq!(rig.weight(0, 4), 0.);
    assert_eq!(old.weight(0, 4), 0.375);
    assert_eq!(old.sample(9).len(), 7);
    for leaf in (1..6).rev() {
        rig.remove_leaf(leaf).unwrap();
        rig.validate(4).unwrap();
    }
    assert_eq!(rig.weight(0, 0), 1.);
}

#[test]
fn last_joint_drives_the_skin_during_subframe_exposure_and_ik() {
    let mut rig = chain(64, [1., 0., 0., 0.], [63, 0, 0, 0]).unwrap();
    let mut q = vec![Quat::IDENTITY; 64];
    rig.import_pose(&q, Some(1));
    q[63] = Quat::from_rotation_y(1.);
    rig.import_pose(&q, Some(2));
    let mesh = Mesh::plane();
    let half = rig.deform_between(&mesh, 1, 2, 0.5).unwrap();
    for (&p, &rest) in half.positions.iter().zip(&mesh.positions) {
        near(p, Quat::from_rotation_y(0.5) * rest);
    }
    let target = Vec3::new(1., 63., 0.);
    let mut pose = rig.rest_pose();
    rig.solve_ik(&mut pose, 63, target, Vec3::Z);
    near(rig.fk(&pose)[63].tail, target);
}

#[test]
fn imported_single_and_short_skins_are_dense_and_connected() {
    let rig = chain(1, [1., 0., 0., 0.], [0; 4]).unwrap();
    assert_eq!(rig.segments(1), [(Vec3::ZERO, Vec3::Y)]);
    let rig = chain(3, [0.5, 0., 0.25, 0.25], [2, 0, 1, 0]).unwrap();
    assert_eq!(rig.indices(0), [0, 1, 2, 0]);
    assert_eq!(rig.influences()[0], [0.25, 0.25, 0.5, 0.]);
    assert!(chain(3, [1., 0., 0., 0.], [0, 1, 2, 3]).is_err());
    assert!(chain(5, [0.5, 0.5, 0., 0.], [2, 2, 0, 0]).is_err());
    assert!(chain(5, [1., 0., 0., 0.], [5, 0, 0, 0]).is_err());
    assert!(chain(0, [1., 0., 0., 0.], [0; 4]).is_err());
    assert!(chain(65, [1., 0., 0., 0.], [0; 4]).is_err());
    assert!(
        Rig::from_skin(
            vec![Vec3::ZERO, Vec3::Y, Vec3::X],
            vec![None, Some(0), Some(0)],
            vec![[0.25; 4]; 4],
            vec![[0, 1, 2, 0]; 4]
        )
        .is_err()
    );
}

#[test]
fn malformed_variable_length_buffers_are_rejected_before_deformation() {
    let mesh = Mesh::plane();
    let original = Rig::bind_count(&mesh, 8).unwrap();
    let mut rig = original.clone();
    rig.indices = None;
    assert!(rig.deform(&mesh, 1).is_err());
    let mut rig = original.clone();
    Arc::make_mut(rig.indices.as_mut().unwrap()).pop();
    assert!(rig.deform(&mesh, 1).is_err());
    let mut rig = original.clone();
    Arc::make_mut(rig.indices.as_mut().unwrap())[0][0] = 255;
    assert!(rig.deform(&mesh, 1).is_err());
    let mut rig = original.clone();
    rig.pose.pop();
    assert!(rig.deform(&mesh, 1).is_err());
    let mut rig = original;
    Arc::make_mut(&mut rig.keys).insert(1, vec![Vec3::ZERO; 7]);
    assert!(rig.deform(&mesh, 1).is_err());
    assert!(rig.segments(1).is_empty());
}
