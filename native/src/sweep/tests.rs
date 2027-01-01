use super::*;
use std::collections::HashMap;

fn straight(profile: Profile) -> Sweep {
    Sweep {
        points: vec![Vec3::ZERO, Vec3::Z * 4.0],
        profile,
        radius: 0.5,
        aspect: 0.5,
        steps: 8,
        sides: 12,
        ..Sweep::default()
    }
}

// Check that each interior edge is shared by exactly two oppositely wound
// faces. A nonzero positive signed volume distinguishes the outward winding.
fn check_edges(mesh: &Mesh, boundary: usize) -> f64 {
    mesh.validate().unwrap();
    let mut incidence = HashMap::new();
    let mut volume = 0.0;
    for &[a, b, c] in &mesh.triangles {
        for (i, j) in [(a, b), (b, c), (c, a)] {
            let (count, winding) = incidence.entry((i.min(j), i.max(j))).or_insert((0, 0));
            *count += 1;
            *winding += if i < j { 1 } else { -1 };
        }
        let [p, q, r] = [a, b, c].map(|i| mesh.positions[i as usize].as_dvec3());
        volume += p.dot(q.cross(r)) / 6.0;
    }
    assert!(incidence.values().all(|&e| matches!(e, (1, _) | (2, 0))));
    assert_eq!(incidence.values().filter(|e| e.0 == 1).count(), boundary);
    if boundary == 0 {
        assert!(volume > 0.0);
    }
    volume
}

#[test]
fn caps_weld_to_the_rim_and_face_outward() {
    for (profile, sides, volume) in [(Profile::Round, 12, 1.5), (Profile::Rectangle, 4, 2.0)] {
        let mut sweep = straight(profile);
        let mesh = sweep.mesh().unwrap();
        assert_eq!(mesh.positions.len(), sides * 9 + 2);
        assert_eq!(mesh.triangles.len(), sides * 18);
        assert!((check_edges(&mesh, 0) - volume).abs() < 1e-5);
        for tri in &mesh.triangles[sides * 16..] {
            let [a, b, c] = tri.map(|i| mesh.positions[i as usize]);
            assert_eq!(a.z, b.z);
            assert_eq!(b.z, c.z);
            assert!((b - a).cross(c - a).z * (a.z - 2.0) > 0.0);
        }
        sweep.caps = false;
        let open = sweep.mesh().unwrap();
        assert_eq!(open.positions.len(), sides * 9);
        check_edges(&open, 2 * sides);
    }
}

#[test]
fn oval_roll_and_taper_follow_distance() {
    let mut sweep = straight(Profile::Round);
    sweep.taper = 0.5;
    sweep.roll = 90.0;
    sweep.twist = -180.0;
    sweep.points.insert(1, Vec3::Z * 0.03);
    let mesh = sweep.mesh().unwrap();
    let p = &mesh.positions;
    assert!(p[0].distance(Vec3::Y * 0.5) < 1e-6);
    assert!(p[3].distance(-Vec3::X * 0.25) < 1e-6);
    assert!(p[4 * 12].distance(Vec3::new(0.375, 0.0, 2.0)) < 1e-6);
    assert!(p[8 * 12].distance(Vec3::new(0.0, -0.25, 4.0)) < 1e-6);
    check_edges(&mesh, 0);
}

#[test]
fn ribbon_is_one_open_strip_with_full_width_and_no_caps() {
    let mut sweep = straight(Profile::Ribbon);
    let mesh = sweep.mesh().unwrap();
    assert_eq!((mesh.positions.len(), mesh.triangles.len()), (18, 16));
    for pair in mesh.positions.as_chunks::<2>().0 {
        assert_eq!(pair[0].distance(pair[1]), 2.0 * sweep.radius);
    }
    assert!(mesh.normals().iter().all(|n| n.dot(Vec3::Y) > 0.9999));
    check_edges(&mesh, 18);
    sweep.caps = false;
    assert_eq!(mesh, sweep.mesh().unwrap());
}

#[test]
fn closed_spatial_path_reuses_the_first_ring_after_a_full_turn() {
    let mut sweep = Sweep {
        points: vec![
            Vec3::X * 2.0,
            Vec3::new(0.0, 0.4, 2.0),
            Vec3::new(-2.0, 0.7, 0.0),
            Vec3::new(0.0, -0.5, -2.0),
        ],
        closed: true,
        twist: 360.0,
        aspect: 0.6,
        sides: 16,
        ..Sweep::default()
    };
    for (profile, width) in [
        (Profile::Round, 16),
        (Profile::Rectangle, 4),
        (Profile::Ribbon, 2),
    ] {
        sweep.profile = profile;
        let mesh = sweep.mesh().unwrap();
        let steps = sweep.steps as usize;
        assert_eq!(mesh.positions.len(), steps * width);
        check_edges(
            &mesh,
            if profile == Profile::Ribbon {
                steps * 2
            } else {
                0
            },
        );
        let end = &mesh.positions[(steps - 1) * width..];
        for (first, last) in mesh.positions.iter().zip(end) {
            assert!(first.distance(*last) < 0.4);
        }
    }
}

#[test]
fn recipe_defaults_round_trip_and_ignore_no_misspelled_fields() {
    let sweep: Sweep = serde_json::from_str("{}").unwrap();
    assert_eq!(sweep, Sweep::default());
    check_edges(&sweep.mesh().unwrap(), 0);
    let encoded = serde_json::to_string(&sweep).unwrap();
    assert_eq!(serde_json::from_str::<Sweep>(&encoded).unwrap(), sweep);
    assert!(serde_json::from_str::<Sweep>(r#"{"raduis":0.2}"#).is_err());
}

#[test]
fn undersampled_twists_are_rejected_before_they_disappear() {
    let mut sweep = straight(Profile::Ribbon);
    sweep.steps = 4;
    for twist in [720., -720., 1440., -1440.] {
        sweep.twist = twist;
        assert!(sweep.mesh().is_err());
    }
    sweep.steps = 64;
    assert!(sweep.mesh().is_ok());
}

#[test]
fn invalid_settings_and_collapsed_geometry_are_rejected() {
    let base = Sweep::default();
    for sweep in [
        Sweep {
            radius: f32::NAN,
            ..base.clone()
        },
        Sweep {
            radius: 0.0,
            ..base.clone()
        },
        Sweep {
            taper: 101.0,
            ..base.clone()
        },
        Sweep {
            aspect: 0.001,
            ..base.clone()
        },
        Sweep {
            roll: 361.0,
            ..base.clone()
        },
        Sweep {
            twist: -3601.0,
            ..base.clone()
        },
        Sweep {
            closed: true,
            twist: 359.99,
            ..base.clone()
        },
        Sweep {
            closed: true,
            taper: 0.9,
            ..base.clone()
        },
        Sweep {
            steps: 2,
            ..base.clone()
        },
        Sweep {
            steps: u32::MAX,
            ..base.clone()
        },
        Sweep {
            sides: 65,
            ..base.clone()
        },
        Sweep {
            sides: 2,
            ..base.clone()
        },
    ] {
        assert!(sweep.validate().is_err());
        assert!(sweep.mesh().is_err());
    }
    for points in [
        vec![Vec3::ZERO],
        vec![Vec3::ZERO, Vec3::NAN],
        vec![Vec3::ZERO, Vec3::X * 1_000_001.0],
        vec![Vec3::ZERO, Vec3::ZERO],
        (0..65).map(|i| Vec3::X * i as f32).collect(),
    ] {
        assert!(
            Sweep {
                points,
                ..base.clone()
            }
            .validate()
            .is_err()
        );
    }
    let mut sweep = straight(Profile::Round);
    sweep.closed = true;
    assert!(sweep.validate().is_err());
    sweep.points.push(Vec3::ZERO);
    assert!(sweep.validate().is_err());
    sweep.closed = false;
    assert!(sweep.mesh().is_err()); // Exact reversal
    // A small but valid radius disappears at this world coordinate in f32.
    sweep.points = vec![Vec3::X * 1e6, Vec3::X * 1e6 + Vec3::Z];
    sweep.radius = 0.0001;
    sweep.validate().unwrap();
    assert!(sweep.mesh().is_err());
}
