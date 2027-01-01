//! A kinetic light study with two independent rings of articulated petals.
use super::*;
use crate::scene::{Camera, Light, Material, Object, Scene};
use glam::vec3;
use std::f32::consts::{PI, TAU};

fn metal(name: &str, profile: &[(f32, f32)], color: Vec3) -> Object {
    let mut o = Object::new(name, Mesh::revolve(profile, 112, false), true);
    o.material = Material {
        color,
        metallic: 0.7,
        roughness: 0.29,
        ..Default::default()
    };
    o
}

fn petal(inner: bool) -> Object {
    let profile: Vec<_> = (0..=40)
        .map(|i| {
            let t = i as f32 / 40.;
            let width = if i == 0 || i == 40 {
                0.
            } else {
                0.33 * (PI * t).sin().powf(0.71) * (0.69 + t * 0.62)
            };
            (width, t * 1.82)
        })
        .collect();
    let mut mesh = Mesh::revolve(&profile, 28, false);
    for p in &mut mesh.positions {
        p.z = 0.145 * p.z + 0.69 * p.x * p.x;
    }
    let mut o = Object::new("Petal", mesh, true);
    o.material = Material {
        color: if inner {
            vec3(0.94, 0.42, 0.12)
        } else {
            vec3(0.035, 0.43, 0.43)
        },
        metallic: if inner { 0.54 } else { 0.32 },
        roughness: 0.39,
        ..Default::default()
    };
    o.bind_rig().unwrap();
    o
}

pub fn lotus() -> Scene {
    let mut s = Scene::empty();
    s.end = 144;
    s.fps = 24;
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 1.0, 0.),
        yaw: 0.21,
        pitch: 0.4,
        distance: 7.8,
        fov: 24.,
    };
    s.sun = vec3(-0.5, 0.77, 0.66).normalize();
    s.background = vec3(0.017, 0.03, 0.066);
    s.energy = 1.5;
    s.ambient = 0.21;
    s.bloom = 0.46;
    s.vignette = 0.38;
    s.soft_highlights = true;
    s.composite = crate::compositor::Composite::dusk();
    for inner in [false, true] {
        let prototype = petal(inner);
        let count = if inner { 7 } else { 10 };
        for j in 0..count {
            let angle = TAU * (j as f32 + 0.5) / count as f32;
            let mut o = prototype.clone();
            let layer = if inner { "Amber" } else { "Jade" };
            o.name = format!("{layer} · {:02}", j + 1);
            o.transform.position = vec3(angle.sin(), 0., angle.cos())
                * (if inner { 0.215 } else { 0.385 })
                + Vec3::Y * (if inner { 0.57 } else { 0.51 });
            o.transform.rotation.y = angle.to_degrees();
            if inner {
                o.transform.scale = Vec3::splat(0.77);
            }
            let rig = o.rig.as_mut().unwrap();
            for step in 0..=24 {
                let t = TAU * step as f32 / 24.;
                let wave =
                    0.5 + 0.5 * (t + 0.31 * angle.sin() + if inner { 0.47 } else { 0. }).cos();
                let opening = if inner { wave * 0.85 } else { wave };
                let angles = [
                    33. + opening * 28.,
                    -11. + opening * 12.,
                    -18. + opening * 27.,
                    -21. + opening * 45.,
                ];
                let pose = angles
                    .into_iter()
                    .map(|angle_x| vec3(angle_x, 2.7 * opening, 1.2 * (angle + t).sin()))
                    .collect();
                Arc::make_mut(&mut rig.keys).insert(1 + 6 * step, pose);
            }
            s.objects.push(o);
        }
    }
    let gold = vec3(0.91, 0.51, 0.17);
    let dark = vec3(0.045, 0.075, 0.097);
    s.objects.push(metal(
        "Plinth",
        &[
            (0., 0.01),
            (0.86, 0.01),
            (0.93, 0.035),
            (0.96, 0.08),
            (0.96, 0.18),
            (0.93, 0.22),
            (0.87, 0.235),
            (0., 0.235),
        ],
        dark,
    ));
    s.objects.push(metal(
        "Brass inlay",
        &[(0.945, 0.12), (0.966, 0.125), (0.966, 0.15), (0.945, 0.155)],
        gold,
    ));
    s.objects.push(metal(
        "Pedestal",
        &[
            (0., 0.229),
            (0.64, 0.23),
            (0.59, 0.26),
            (0.41, 0.31),
            (0.34, 0.4),
            (0.38, 0.47),
            (0.46, 0.53),
            (0.46, 0.55),
            (0., 0.55),
        ],
        gold,
    ));
    s.objects.push(metal(
        "Socket",
        &[
            (0., 0.54),
            (0.22, 0.54),
            (0.17, 0.66),
            (0.15, 0.8),
            (0.19, 0.88),
            (0., 0.89),
        ],
        dark,
    ));
    let mut bulb = Object::new("Opal", Mesh::sphere(), true);
    bulb.transform.position = Vec3::Y * 1.205;
    bulb.transform.scale = Vec3::splat(0.36);
    bulb.material.color = vec3(1., 0.85, 0.53);
    bulb.material.emission = 2.2;
    bulb.cast_shadow = false;
    s.objects.push(bulb);
    let mut ground = Object::new("Slate", Mesh::plane(), false);
    ground.transform.scale = Vec3::splat(20.);
    ground.material.color = vec3(0.023, 0.045, 0.068);
    ground.material.roughness = 0.49;
    s.objects.push(ground);
    for (position, color, power, radius) in [
        (vec3(0., 1.22, 0.), vec3(1., 0.57, 0.21), 19., 0.34),
        (vec3(-2.4, 2., -2.4), vec3(0.20, 0.68, 1.), 150., 0.6),
        (vec3(2.8, 3.7, 1.7), vec3(1., 0.72, 0.47), 81., 0.55),
    ] {
        s.lights.push(Light {
            position,
            color,
            power,
            radius,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    s.seek(1).unwrap();
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_pose_reopens_and_unbinding_recovers_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Lamp.noetic");
        let mut s = lotus();
        s.objects.truncate(2);
        s.seek(52).unwrap();
        let initial = s.objects[0].mesh.clone();
        let rest = s.objects[0].base.clone().unwrap();
        crate::files::save(&s, &path, false).unwrap();
        let mut reload = crate::files::load(&path).unwrap();
        assert_eq!(reload.version, 2);
        assert_eq!(reload.frame, 52);
        assert_eq!(reload.composite, s.composite);
        assert_eq!(reload.objects[0].mesh, initial);
        reload.seek(1).unwrap();
        assert_ne!(reload.objects[0].mesh, initial);
        reload.seek(52).unwrap();
        assert_eq!(reload.objects[0].mesh, initial);
        reload.objects[0].unbind();
        assert_eq!(reload.objects[0].mesh, rest);
        reload.objects[1].bake();
        assert!(reload.objects[1].rig.is_none());
        reload.validate().unwrap();
    }
    #[test]
    fn invalid_rig_does_not_advance_other_meshes_or_camera() {
        let mut s = lotus();
        s.objects.truncate(2);
        let first = s.objects[0].mesh.clone();
        let camera = s.camera;
        s.objects[1].base = None;
        assert!(s.seek(77).is_err());
        assert_eq!(s.frame, 1);
        assert_eq!(camera, s.camera);
        assert!(Arc::ptr_eq(&s.objects[0].mesh, &first));
    }
}
