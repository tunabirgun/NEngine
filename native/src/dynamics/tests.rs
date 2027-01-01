use super::*;
use crate::mesh::Mesh;
use glam::vec3;

fn dynamic(name: &str, shape: Shape, p: Vec3) -> Object {
    let mesh = match shape {
        Shape::Sphere => Mesh::sphere(),
        Shape::Box => Mesh::cube(),
    };
    let mut o = Object::new(name, mesh, false);
    o.body = Body {
        shape,
        mode: Mode::Dynamic,
        restitution: 0.,
        ..Default::default()
    };
    o.transform.position = p;
    o.transform.scale = Vec3::splat(0.5);
    o
}

#[test]
fn ballistic_flight_uses_scene_time_and_rebakes_identically() {
    let mut s = Scene::empty();
    let mut o = dynamic("Probe", Shape::Sphere, Vec3::Y * 7.);
    o.body.velocity = vec3(1., 0., 2.);
    o.body.spin = Vec3::Y * 60.;
    s.objects.push(o);
    s.seek(4).unwrap();
    let camera = s.camera;
    for fps in [24, 30, 60] {
        s.fps = fps;
        s.end = fps + 1;
        bake(&mut s).unwrap();
        let keys = s.objects[0].keys.clone();
        assert_eq!(keys.len(), s.end as usize);
        let last = keys[&s.end];
        assert!(
            last.position
                .abs_diff_eq(vec3(1., 7. - 9.81 / 2., 2.), 1e-5)
        );
        assert!(last.rotation.abs_diff_eq(Vec3::Y * 60., 1e-4));
        assert_eq!(s.objects[0].transform, keys[&4]);
        assert_eq!(s.frame, 4);
        assert_eq!(s.camera, camera);
        bake(&mut s).unwrap();
        assert_eq!(&*s.objects[0].keys, &*keys);
    }
}

#[test]
fn equal_mass_elastic_impact_exchanges_velocity() {
    let mut s = Scene::empty();
    s.end = 25;
    let mut a = dynamic("Incoming", Shape::Sphere, Vec3::NEG_X * 1.5);
    a.body.gravity = 0.;
    a.body.floor = false;
    a.body.restitution = 1.;
    let mut b = a.clone();
    b.name = "Receiver".into();
    b.transform.position = Vec3::ZERO;
    a.body.velocity = Vec3::X;
    s.objects.extend([a, b]);
    bake(&mut s).unwrap();
    let delta = |o: &Object| (o.at(25).position - o.at(24).position) * 24.;
    assert!(delta(&s.objects[0]).length() < 1e-4);
    assert!(delta(&s.objects[1]).abs_diff_eq(Vec3::X, 1e-4));
    assert!((s.objects[1].at(25).position.x - 0.5).abs() < 0.01);
}

#[test]
fn stack_supports_weight_through_a_long_hold() {
    let mut s = Scene::empty();
    for y in [0.5, 1.5, 2.5] {
        s.objects.push(dynamic("Brick", Shape::Box, Vec3::Y * y));
    }
    bake(&mut s).unwrap();
    for (i, o) in s.objects.iter().enumerate() {
        let start = Vec3::Y * (i as f32 + 0.5);
        for t in o.keys.values() {
            assert!(t.position.distance(start) < 0.006, "{i} {t:?}");
            assert!(t.rotation.length() < 0.3, "{i} {t:?}");
        }
    }
}

#[test]
fn resting_loads_remain_stable_at_different_rates_and_in_reverse_order() {
    let mut base = demo();
    base.objects.remove(0);
    for (fps, reversed) in [
        (24, false),
        (24, true),
        (30, false),
        (30, true),
        (60, false),
        (60, true),
    ] {
        let mut s = base.clone();
        s.fps = fps;
        s.end = 4 * fps;
        if reversed {
            s.objects.reverse();
        }
        bake(&mut s).unwrap();
        for o in s.objects.iter().filter(|o| o.body.is_dynamic()) {
            let start = o.at(1);
            let (frame, distance) = o
                .keys
                .iter()
                .map(|(&f, t)| (f, t.position.distance(start.position)))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap();
            assert!(
                distance < 0.01,
                "{} at {} fps (reversed {reversed}), peak drift {} on frame {}",
                o.name,
                fps,
                distance,
                frame
            );
            assert!(
                o.keys
                    .values()
                    .all(|t| t.rotation.distance(start.rotation) < 0.3),
                "{} at {fps} fps (reversed {reversed}) rotated under load",
                o.name
            );
        }
    }
}
#[test]
fn cancellation_errors_and_budget_leave_existing_keys_untouched() {
    let mut s = Scene::empty();
    let mut o = dynamic("Keep", Shape::Box, Vec3::Y);
    o.keys.insert(5, o.transform);
    o.shutter_cuts.push(5);
    s.objects.push(o);
    let before = serde_json::to_vec(&s).unwrap();
    let n = std::cell::Cell::new(0);
    let result = bake_with(&mut s, |f| {
        n.set(n.get() + 1);
        f < 15
    });
    assert_eq!(n.get(), 15);
    assert!(result.unwrap_err().contains("cancelled"));
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
    s.objects[0].body.mass = f32::NAN;
    assert!(bake(&mut s).is_err());
    s.objects[0].body.mass = 1.;
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
    s.objects = vec![s.objects[0].clone(); 3];
    s.end = 100000;
    assert!(bake(&mut s).unwrap_err().contains("dynamic keys"));
    assert!(
        s.objects
            .iter()
            .all(|o| o.keys.len() == 1 && o.shutter_cuts.contains(5))
    );
}

#[test]
fn keyed_platform_carries_a_sphere_without_overwriting_its_keys() {
    let mut s = Scene::empty();
    let mut base = dynamic("Platform", Shape::Box, Vec3::ZERO);
    base.body.mode = Mode::Animated;
    base.keys.insert(1, base.transform);
    base.keys.insert(
        25,
        Transform {
            position: Vec3::Y,
            ..base.transform
        },
    );
    let keys = base.keys.clone();
    let mut ball = dynamic("Ball", Shape::Sphere, Vec3::Y);
    ball.body.floor = false;
    s.objects.extend([base, ball]);
    s.end = 25;
    bake(&mut s).unwrap();
    assert_eq!(&*s.objects[0].keys, &*keys);
    for f in 1..=s.end {
        let gap = s.objects[1].at(f).position.y - s.objects[0].at(f).position.y;
        assert!((gap - 1.).abs() < 0.002, "{f} {gap}");
    }
}

#[test]
fn demo_hits_and_moves_the_rack() {
    let s = demo();
    s.validate().unwrap();
    assert!(s.objects[0].at(30).position.z < 0.);
    assert!(
        s.objects[1..=10]
            .iter()
            .any(|o| o.at(90).position.distance(o.at(1).position) > 0.4)
    );
    assert!(s.objects[10].at(90).position.y < 1.4);
    assert!(
        s.objects[1..=10]
            .iter()
            .all(|o| o.body.is_dynamic() && o.at(20).position.distance(o.at(1).position) < 0.01)
    );
}

#[test]
fn rotated_boxes_use_local_faces_and_exclude_aabb_only_pairs() {
    let mut box_a = dynamic("Thin box", Shape::Box, Vec3::ZERO);
    box_a.transform.scale = vec3(2., 0.1, 0.33);
    box_a.transform.rotation.z = 45.;
    let normal = Vec3::new(-1., 1., 0.).normalize();
    let a = Actor::from_mesh(0, &box_a).unwrap();
    let mut box_b = box_a.clone();
    box_b.transform.position = normal * 0.24;
    let far = Actor::from_mesh(1, &box_b).unwrap();
    assert!(contacts::pair(&far, &a).is_none());
    box_b.transform.position = normal * 0.185;
    let near = Actor::from_mesh(1, &box_b).unwrap();
    let ab = contacts::pair(&near, &a).unwrap();
    let ba = contacts::pair(&a, &near).unwrap();
    assert_eq!(ab.points.len(), 4);
    assert!(ab.normal.dot(normal.as_dvec3()) > 0.99999);
    assert!(ab.normal.dot(ba.normal) < -0.99999);
    assert!((ab.depth - 0.015).abs() < 1e-6);
    let sphere = dynamic("Sphere", Shape::Sphere, normal * 0.58);
    let hit = contacts::pair(&Actor::from_mesh(2, &sphere).unwrap(), &a).unwrap();
    assert!(hit.normal.dot(normal.as_dvec3()) > 0.99999);
    assert!((hit.depth - 0.02).abs() < 1e-5);
}

#[test]
fn fast_sphere_cannot_skip_a_thin_wall_on_a_long_frame() {
    let mut scene = Scene::empty();
    let mut wall = dynamic("Wall", Shape::Box, Vec3::ZERO);
    wall.body.mode = Mode::Fixed;
    wall.body.restitution = 1.;
    wall.transform.scale.x = 0.002;
    let mut sphere = dynamic("Ball", Shape::Sphere, Vec3::NEG_X * 2.);
    sphere.transform.scale = Vec3::splat(0.08);
    sphere.body.floor = false;
    sphere.body.gravity = 0.;
    sphere.body.restitution = 1.;
    sphere.body.velocity = Vec3::X * 60.;
    scene.objects.extend([sphere, wall]);
    scene.fps = 12;
    scene.end = 2;
    bake(&mut scene).unwrap();
    assert!(scene.objects[0].at(2).position.x < -2.);
}

#[test]
fn spinning_offset_mesh_stays_centered_on_its_collider() {
    let mut scene = Scene::empty();
    scene.end = 25;
    let mut o = dynamic("Offset", Shape::Box, Vec3::ZERO);
    for v in &mut std::sync::Arc::make_mut(&mut o.mesh).positions {
        v.x += 2.;
    }
    o.body.floor = false;
    o.body.gravity = 0.;
    o.body.spin = Vec3::Z * 90.;
    scene.objects.push(o);
    bake(&mut scene).unwrap();
    for frame in 1..=scene.end {
        let center = scene.objects[0]
            .at(frame)
            .matrix()
            .transform_point3(Vec3::X * 2.);
        assert!(center.abs_diff_eq(Vec3::X, 1e-5));
    }
}

#[test]
fn supported_body_keeps_deliberate_low_speed_motion() {
    let mut s = Scene::empty();
    s.end = 25;
    let mut o = dynamic("Slider", Shape::Sphere, Vec3::Y * 0.5);
    o.body.velocity = Vec3::X * 0.002;
    o.body.friction = 0.;
    s.objects.push(o);
    bake(&mut s).unwrap();
    assert!((s.objects[0].at(25).position.x - 0.002).abs() < 1e-6);
}

#[test]
fn invalid_colliders_and_a_cancel_at_the_last_frame_are_atomic() {
    let mut s = Scene::empty();
    let moving = dynamic("Sphere", Shape::Sphere, Vec3::Y * 4.);
    let mut floor = Object::new("Sheet", Mesh::plane(), false);
    floor.body.mode = Mode::Fixed;
    s.objects = vec![moving, floor];
    assert!(bake(&mut s).unwrap_err().contains("thickness"));
    assert!(s.objects[0].keys.is_empty());
    s.objects[1].body = Body::default();
    let end = s.end;
    assert!(
        bake_with(&mut s, |frame| frame < end)
            .unwrap_err()
            .contains("cancelled")
    );
    assert!(s.objects[0].keys.is_empty());
    assert!(s.objects[1].body.is_disabled());
}
