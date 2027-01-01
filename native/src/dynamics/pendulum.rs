//! Nine single-piece pendulums swing in parallel planes. Each is a uniform
//! box proxy about its own bearing. Different lengths create the phase wave.
use super::*;
use crate::{
    mesh::Mesh,
    scene::{Camera, Light},
};
use glam::vec3;

const BRASS: Vec3 = vec3(0.97, 0.57, 0.20);
const INK: Vec3 = vec3(0.023, 0.053, 0.074);
const HEIGHT: f32 = 3.16;

fn part(name: &str, mesh: Mesh, position: Vec3, scale: Vec3, color: Vec3, metal: f32) -> Object {
    let mut o = Object::new(name, mesh, true);
    o.transform.position = position;
    o.transform.scale = scale;
    o.material.color = color;
    o.material.metallic = metal;
    o.material.roughness = 0.24;
    o
}

fn arm(i: u32, x: f32) -> Object {
    let anchor = vec3(x, HEIGHT, 0.);
    let length = 2.78 / (1. + 0.093 * i as f32).powi(2);
    let mut profile = vec![(0., 0.), (0.055, 0.003), (0.087, 0.012)];
    for k in 0..=24 {
        let angle = (-65. + k as f32 * (130. / 24.)).to_radians();
        let (s, c) = angle.sin_cos();
        profile.push((0.228 * c, 0.23 + 0.228 * s));
    }
    profile.extend([
        (0.092, 0.45),
        (0.075, 0.46),
        (0.074, 0.51),
        (0.03, 0.52),
        (0.019, 0.55),
        (0.019, length - 0.11),
        (0.044, length - 0.08),
        (0.044, length),
        (0., length),
    ]);
    let mut mesh = Mesh::revolve(&profile, 64, false);
    let tint = vec3(0.025, 0.42, 0.46).lerp(vec3(0.035, 0.13, 0.45), i as f32 / 8.);
    let mut colors = Vec::with_capacity(mesh.positions.len());
    for p in &mut mesh.positions {
        let enamel = (0.023..0.437).contains(&p.y) && (p.y - 0.23).abs() > 0.026;
        colors.push(if enamel { tint } else { BRASS }.extend(1.));
        p.y -= length;
    }
    let mut o = part(
        &format!("Pendulum {}", i + 1),
        mesh,
        anchor,
        Vec3::ONE,
        Vec3::ONE,
        0.54,
    );
    o.vertex_colors = Some(colors.into());
    o.transform.rotation.x = -44.;
    o.body = Body {
        mode: Mode::Dynamic,
        joint: Some(Joint {
            kind: Kind::HingeX,
            anchor,
        }),
        ..Body::default()
    };
    o
}

fn cyclorama() -> Mesh {
    let mut mesh = Mesh::default();
    let mut add = |y, z| {
        let n = mesh.positions.len() as u32;
        mesh.positions.extend([vec3(-32., y, z), vec3(32., y, z)]);
        if n > 0 {
            mesh.triangles
                .extend([[n - 2, n - 1, n + 1], [n - 2, n + 1, n]]);
        }
    };
    add(-0.22, 24.);
    for k in 0..=32 {
        let (s, c) = (std::f32::consts::FRAC_PI_2 * k as f32 / 32.).sin_cos();
        add(3. * (1. - c) - 0.22, -4. - 3. * s);
    }
    add(20., -7.);
    mesh
}

pub fn pendulum() -> Scene {
    let mut s = Scene::empty();
    s.end = 150;
    s.fps = 30;
    s.markers.extend([
        (1, "Release".into()),
        (70, "Phase spread".into()),
        (150, "End".into()),
    ]);
    s.grid = false;
    s.shutter = 115;
    s.export_samples = 8;
    s.soft_highlights = true;
    s.ambient = 0.30;
    s.sun = vec3(-0.44, 0.79, 0.54).normalize();
    s.energy = 3.6;
    s.background = vec3(0.053, 0.082, 0.112);
    s.vignette = 0.2;
    s.camera = Camera {
        target: vec3(0., 1.32, 0.),
        yaw: 0.28,
        pitch: 0.14,
        distance: 9.4,
        fov: 32.,
    };
    s.camera_keys.insert(1, s.camera);
    s.camera_keys.insert(
        s.end,
        Camera {
            yaw: -0.71,
            pitch: 0.17,
            distance: 10.4,
            ..s.camera
        },
    );
    for (p, tint, power) in [
        (vec3(1.5, 4., -3.), vec3(1., 0.64, 0.32), 150.),
        (vec3(-3., 2.8, 2.), vec3(0.43, 0.79, 1.), 70.),
    ] {
        let mut light = Light::new(Vec3::ZERO, false, 1.);
        light.position = p;
        light.color = tint;
        light.power = power;
        light.radius = 0.54;
        s.lights.push(light);
    }
    for i in 0..9 {
        s.objects.push(arm(i, (i as f32 - 4.) * 0.59));
    }
    let mut rail = part(
        "Bearing shaft",
        Mesh::cylinder(),
        vec3(0., HEIGHT, 0.),
        vec3(0.046, 2.89, 0.046),
        BRASS,
        0.82,
    );
    rail.transform.rotation.z = 90.;
    s.objects.push(rail);
    for i in 0..9 {
        let mut collar = part(
            &format!("Bearing {}", i + 1),
            Mesh::cylinder(),
            vec3((i as f32 - 4.) * 0.59, HEIGHT, 0.),
            vec3(0.085, 0.079, 0.085),
            INK,
            0.43,
        );
        collar.transform.rotation.z = 90.;
        s.objects.push(collar);
    }
    for x in [-2.78, 2.78] {
        s.objects.push(part(
            "Upright",
            Mesh::rounded_cube(),
            vec3(x, 1.61, 0.),
            vec3(0.085, 1.66, 0.115),
            INK,
            0.39,
        ));
        for h in [0.04, 3.29] {
            s.objects.push(part(
                "Ferrule",
                Mesh::rounded_cube(),
                vec3(x, h, 0.),
                vec3(0.091, 0.055, 0.121),
                BRASS,
                0.68,
            ));
        }
    }
    s.objects.push(part(
        "Plinth",
        Mesh::rounded_cube(),
        vec3(0., -0.09, 0.),
        vec3(3.12, 0.09, 2.05),
        INK,
        0.36,
    ));
    s.objects.push(part(
        "Gold leaf",
        Mesh::rounded_cube(),
        vec3(0., -0.2, 0.),
        vec3(3.07, 0.02, 2.0),
        BRASS,
        0.76,
    ));
    let mut sweep = part(
        "Studio sweep",
        cyclorama(),
        Vec3::ZERO,
        Vec3::ONE,
        vec3(0.019, 0.037, 0.062),
        0.,
    );
    sweep.material.roughness = 0.94;
    s.objects.push(sweep);
    bake(&mut s).expect("Pendulum study must bake");
    s
}
