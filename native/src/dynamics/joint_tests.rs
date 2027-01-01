use super::*;
use crate::mesh::Mesh;
use glam::vec3;

const PIVOT: Vec3 = vec3(0., 2., 0.);
fn bob(kind: Kind, angle: f32) -> Object {
    let mut o = Object::new("Bob", Mesh::sphere(), true);
    let (s, c) = angle.sin_cos();
    o.transform.position = PIVOT + vec3(s, -c, 0.);
    o.transform.scale = Vec3::splat(0.2);
    o.body = Body {
        mode: Mode::Dynamic,
        shape: Shape::Sphere,
        joint: Some(Joint {
            kind,
            anchor: PIVOT,
        }),
        ..Body::default()
    };
    o
}

#[test]
fn small_angle_period_agrees_with_parallel_axis_theorem() {
    for kind in [Kind::Distance, Kind::HingeZ, Kind::Ball] {
        for fps in [24, 30, 60] {
            let mut s = Scene::empty();
            s.fps = fps;
            s.end = 4 * fps + 1;
            let o = bob(kind, 0.06);
            let arm = PIVOT - o.transform.position;
            let length = arm.length();
            // A sphere on a fixed pivot contributes 2/5 m r². The distance
            // joint transmits no torque and behaves as a point pendulum.
            let inertia = length * length
                + if kind == Kind::Distance {
                    0.
                } else {
                    0.4 * 0.2 * 0.2
                };
            let frequency = (o.body.gravity * length / inertia).sqrt();
            s.objects.push(o);
            bake(&mut s).unwrap();
            for (&frame, t) in s.objects[0].keys.iter() {
                let time = (frame - 1) as f32 / fps as f32;
                let expected = -arm.x * (frequency * time).cos();
                assert!(
                    (t.position.x - expected).abs() < 0.0004,
                    "{kind:?} {fps} {frame}: {t:?} vs {expected}"
                );
                assert!((t.position.distance(PIVOT) - length).abs() < 1e-6);
                if kind == Kind::Distance {
                    assert_eq!(t.rotation, Vec3::ZERO);
                } else {
                    assert!(
                        (t.position + (rotation(*t) * arm.as_dvec3()).as_vec3()).distance(PIVOT)
                            < 2e-6
                    );
                }
            }
        }
    }
}

#[test]
fn distance_preserves_tangent_speed_and_independent_spin_on_an_offset_mesh() {
    let mut o = bob(Kind::Distance, 0.);
    for p in &mut std::sync::Arc::make_mut(&mut o.mesh).positions {
        p.z += 2.;
    }
    o.transform.position.z -= 0.4;
    o.body.gravity = 0.;
    o.body.velocity = vec3(1., 10., 0.);
    o.body.spin = Vec3::X * 45.;
    let mut s = Scene::empty();
    s.objects.push(o);
    s.end = 241;
    bake(&mut s).unwrap();
    for (&i, t) in s.objects[0].keys.iter() {
        let time = (i - 1) as f32 / s.fps as f32;
        let center = t.matrix().transform_point3(Vec3::Z * 2.);
        assert!(center.distance(PIVOT + vec3(time.sin(), -time.cos(), 0.)) < 1e-5);
        assert!((t.rotation.x - time * 45.).abs() < 1e-4);
    }
}

#[test]
fn asymmetric_ball_socket_conserves_momentum_and_energy_in_free_rotation() {
    let mut o = bob(Kind::Ball, 0.5);
    o.mesh = Mesh::cube().into();
    o.transform.scale = vec3(0.2, 0.6, 0.32);
    o.transform.rotation = vec3(42., 10., -41.);
    o.body.shape = Shape::Box;
    o.body.spin = vec3(42., -26., 107.);
    o.body.velocity = vec3(1., 0., 1.5);
    o.body.gravity = 0.;
    let mut actor = Actor::from_mesh(0, &o).unwrap();
    let pivot = PIVOT.as_dvec3();
    let arm = actor.axes.transpose() * (actor.center - pivot);
    let state = |a: &Actor| {
        let spin = a.axes * (a.axes.transpose() * a.omega / a.inv_inertia);
        let momentum = spin + (a.center - pivot).cross(a.velocity / a.inv_mass);
        let energy = 0.5 * (spin.dot(a.omega) + a.velocity.length_squared() / a.inv_mass);
        (momentum, energy)
    };
    let (momentum, energy) = state(&actor);
    for _ in 0..2400 {
        actor.step(1. / 240.).unwrap();
        let (m, e) = state(&actor);
        assert!((actor.center - actor.axes * arm).distance(pivot) < 1e-12);
        assert!(m.distance(momentum) < 1e-8);
        assert!((e - energy).abs() < 1e-8);
    }
}

#[test]
fn constrained_impact_moves_the_receiver_without_breaking_the_joint() {
    for kind in [Kind::HingeZ, Kind::Ball, Kind::Distance] {
        let mut s = Scene::empty();
        s.end = 25;
        let mut o = bob(kind, 0.);
        o.body.gravity = 0.;
        o.body.friction = 0.;
        let mut projectile = o.clone();
        projectile.body.joint = None;
        projectile.body.velocity = Vec3::X * 2.;
        projectile.transform.position.x = -1.4;
        s.objects.extend([o, projectile]);
        bake(&mut s).unwrap();
        let t = s.objects[0].at(25);
        assert!(t.position.x > 0.4, "{kind:?} {t:?}");
        assert!((t.position.distance(PIVOT) - 1.).abs() < 1e-5);
        assert!(s.objects[1].at(25).position.x < 0.1);
    }
}

#[test]
fn floor_stops_a_swing_without_anchor_drift() {
    for kind in [Kind::HingeZ, Kind::Ball, Kind::Distance] {
        let mut s = Scene::empty();
        let mut o = bob(kind, 0.8);
        o.body.floor_height = 1.;
        o.body.restitution = 0.;
        o.body.friction = 0.;
        s.objects.push(o);
        bake(&mut s).unwrap();
        for t in s.objects[0].keys.values() {
            assert!(t.position.y > 1.19999, "{kind:?} {t:?}");
            assert!((t.position.distance(PIVOT) - 1.).abs() < 1e-5);
        }
        assert!((s.objects[0].at(s.end).position.y - 1.2).abs() < 1e-5);
    }
}

#[test]
fn joint_settings_round_trip_and_invalid_bakes_leave_keys_intact() {
    let legacy = serde_json::to_string(&Body::default()).unwrap();
    assert!(!legacy.contains("joint"));
    let old: Body = serde_json::from_str(&legacy).unwrap();
    assert!(!old.has_joint());
    let mut s = Scene::empty();
    let mut o = bob(Kind::Distance, 0.);
    let j = o.body.joint.unwrap();
    assert_eq!(
        serde_json::from_str::<Body>(&serde_json::to_string(&o.body).unwrap()).unwrap(),
        o.body
    );
    o.keys.insert(1, o.transform);
    o.body.joint = Some(Joint {
        anchor: o.transform.position,
        ..j
    });
    s.objects.push(o);
    for message in ["away from", "conflicts"] {
        let before = serde_json::to_vec(&s).unwrap();
        assert!(bake(&mut s).unwrap_err().contains(message));
        assert_eq!(serde_json::to_vec(&s).unwrap(), before);
        let o = &mut s.objects[0];
        o.body.joint = Some(Joint {
            kind: Kind::Ball,
            anchor: o.transform.position,
        });
        o.body.floor_height = 1.;
    }
    s.objects[0].body.joint.as_mut().unwrap().anchor.x = f32::NAN;
    assert!(s.validate().is_err());
}

#[test]
fn world_axes_filter_orthogonal_launch_motion_at_a_center_hinge() {
    for (kind, axis) in [
        (Kind::HingeX, V::X),
        (Kind::HingeY, V::Y),
        (Kind::HingeZ, V::Z),
    ] {
        let mut s = Scene::empty();
        let mut o = bob(kind, 0.);
        o.transform.position = PIVOT;
        o.body.velocity = vec3(4., 7., 1.);
        o.body.spin = Vec3::splat(60.);
        s.objects.push(o);
        s.end = s.fps + 1;
        bake(&mut s).unwrap();
        let t = s.objects[0].at(s.end);
        assert_eq!(t.position, PIVOT);
        assert!(
            rotation(t)
                .to_scaled_axis()
                .distance(axis * std::f64::consts::FRAC_PI_3)
                < 1e-6
        );
    }
}

#[test]
fn pendulum_study_rebakes_and_keeps_all_nine_bearings_fixed() {
    let mut s = pendulum();
    let markers = s.markers.clone();
    assert_eq!(s.objects.iter().filter(|o| o.body.has_joint()).count(), 9);
    let old = s.objects[0].keys.clone();
    bake(&mut s).unwrap();
    assert_eq!(s.markers, markers);
    assert_eq!(&*s.objects[0].keys, &*old);
    for (frame, direction) in [(50, 1.), (80, -1.)] {
        assert!(s.objects[0].at(frame).rotation.x * direction > 35.);
        assert!(s.objects[8].at(frame).rotation.x * direction < -35.);
    }
    for o in &s.objects[..9] {
        let anchor = o.body.joint.unwrap().anchor;
        for t in o.keys.values() {
            assert!(t.position.distance(anchor) < 1e-6);
            assert!(t.rotation.y.abs() + t.rotation.z.abs() < 1e-6);
        }
    }
}
