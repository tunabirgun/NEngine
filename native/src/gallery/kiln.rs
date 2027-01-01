//! Kiln. Three wheel-thrown forms in afternoon light.
use crate::{
    environment::{Environment, presets},
    lathe::Profile,
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene},
};
use glam::{Quat, Vec2, Vec3, vec3};
use std::f32::consts::PI;

fn finish(rgb: u32, roughness: f32, pattern: u32, frequency: f32, contrast: f32) -> Material {
    let channel = |shift: u32| (((rgb >> shift) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(channel(16), channel(8), channel(0)),
        roughness,
        pattern,
        frequency,
        contrast,
        ..Default::default()
    }
}

fn place(s: &mut Scene, name: &str, mesh: Mesh, material: Material, position: Vec3) {
    let mut object = Object::new(name, mesh, true);
    object.transform.position = position;
    object.material = material;
    s.objects.push(object);
}

// Keep the local origin inside the pot and every ring intact. Placing the
// object in the set only changes its transform, so the profile can reopen.
fn pot(s: &mut Scene, name: &str, outline: &[(f32, f32)], glaze: Material, base: Vec3) {
    let center = outline.iter().map(|p| p.1).fold(0., f32::max) * 0.5;
    let profile = Profile {
        points: outline
            .iter()
            .map(|&(r, h)| Vec2::new(r, h - center))
            .collect(),
        closed: false,
        segments: 160,
    };
    let mesh = profile.mesh().expect("Valid ceramic profile");
    place(s, name, mesh, glaze, base + center * Vec3::Y);
}

const JAR: Vec3 = vec3(-1.23, 0., -0.02);
const NAPKIN: Vec3 = vec3(1.49, 0., 1.04);

fn ceramics(s: &mut Scene) {
    // The ribs broaden towards the shoulder. Each ridge has a soft crest
    // and a tighter cut below it to catch a thin strip of window light.
    let mut bottle = vec![
        (0., 0.064),
        (0.44, 0.064),
        (0.49, 0.048),
        (0.505, 0.008),
        (0.52, 0.),
        (0.60, 0.),
        (0.62, 0.024),
        (0.62, 0.081),
        (0.655, 0.102),
        (0.722, 0.145),
        (0.766, 0.208),
    ];
    for i in 0..11 {
        for (phase, lift) in [
            (0., 0.),
            (0.17, 0.007),
            (0.41, 0.024),
            (0.63, 0.026),
            (0.82, 0.017),
        ] {
            let t = (i as f32 + phase) / 11.;
            let r = 0.788 + 0.117 * (t * PI * 0.84).sin();
            bottle.push((r + lift, 0.266 + t * 1.386));
        }
    }
    bottle.extend([
        (0.844, 1.652),
        (0.837, 1.702),
        (0.826, 1.777),
        (0.801, 1.85),
        (0.743, 1.937),
        (0.665, 2.007),
        (0.466, 2.121),
        (0.370, 2.192),
        (0.319, 2.274),
        (0.299, 2.386),
        (0.297, 2.634),
        (0.311, 2.731),
        (0.356, 2.774),
        (0.366, 2.809),
        (0.362, 2.854),
        (0.345, 2.874),
        (0.322, 2.88),
        (0.273, 2.88),
        (0.254, 2.866),
        (0.248, 2.834),
        (0.233, 2.646),
        (0.234, 2.37),
        (0.25, 2.25),
        (0.307, 2.143),
        (0.42, 2.056),
        (0.62, 1.94),
        (0.721, 1.832),
        (0.763, 1.680),
        (0.828, 1.08),
        (0.803, 0.708),
        (0.711, 0.29),
        (0.658, 0.215),
        (0.548, 0.161),
        (0.389, 0.143),
        (0., 0.143),
    ]);
    pot(
        s,
        "Indigo · ribbed bottle",
        &bottle,
        finish(0x183c60, 0.213, 4, 2.4, 0.22),
        vec3(0.66, 0., -0.51),
    );

    pot(
        s,
        "Ivory · moon jar",
        &[
            (0., 0.062),
            (0.37, 0.062),
            (0.42, 0.049),
            (0.428, 0.012),
            (0.448, 0.),
            (0.524, 0.),
            (0.542, 0.015),
            (0.542, 0.068),
            (0.568, 0.106),
            (0.692, 0.175),
            (0.795, 0.26),
            (0.882, 0.38),
            (0.94, 0.525),
            (0.971, 0.678),
            (0.973, 0.818),
            (0.943, 0.965),
            (0.881, 1.109),
            (0.777, 1.244),
            (0.649, 1.342),
            (0.437, 1.454),
            (0.349, 1.514),
            (0.317, 1.572),
            (0.314, 1.67),
            (0.337, 1.731),
            (0.337, 1.76),
            (0.325, 1.773),
            (0.276, 1.773),
            (0.261, 1.755),
            (0.251, 1.681),
            (0.253, 1.568),
            (0.284, 1.483),
            (0.4, 1.391),
            (0.614, 1.278),
            (0.757, 1.154),
            (0.866, 0.946),
            (0.898, 0.752),
            (0.871, 0.547),
            (0.78, 0.351),
            (0.64, 0.233),
            (0.488, 0.163),
            (0.324, 0.144),
            (0., 0.143),
        ],
        finish(0xffefd9, 0.32, 2, 6.4, 0.155),
        JAR,
    );

    pot(
        s,
        "Persimmon · espresso bowl",
        &[
            (0., 0.065),
            (0.229, 0.065),
            (0.246, 0.055),
            (0.249, 0.016),
            (0.261, 0.),
            (0.326, 0.),
            (0.344, 0.014),
            (0.351, 0.085),
            (0.339, 0.112),
            (0.345, 0.128),
            (0.381, 0.15),
            (0.48, 0.186),
            (0.569, 0.247),
            (0.639, 0.328),
            (0.694, 0.432),
            (0.736, 0.584),
            (0.757, 0.737),
            (0.771, 0.796),
            (0.786, 0.813),
            (0.786, 0.831),
            (0.772, 0.845),
            (0.749, 0.846),
            (0.732, 0.835),
            (0.721, 0.801),
            (0.687, 0.598),
            (0.645, 0.457),
            (0.59, 0.363),
            (0.526, 0.296),
            (0.433, 0.244),
            (0.331, 0.213),
            (0.21, 0.198),
            (0., 0.195),
        ],
        finish(0xc5562c, 0.287, 4, 4.5, 0.25),
        NAPKIN + Vec3::Y * 0.016,
    );
}

fn twig(mesh: &mut Mesh, a: Vec3, b: Vec3, width: f32) {
    let d = b - a;
    let rotation = Quat::from_rotation_arc(Vec3::Y, d.normalize());
    let stem = Mesh::revolve(
        &[(width, 0.), (width * 0.84, d.length() + width * 0.5)],
        8,
        false,
    );
    let base = mesh.positions.len() as u32;
    mesh.positions
        .extend(stem.positions.iter().map(|&p| a + rotation * p));
    mesh.triangles
        .extend(stem.triangles.iter().map(|t| t.map(|i| i + base)));
}

// A folded central rib, curled tips and alternating angles show the silvery
// backs and deeper green upper faces of the leaves.
fn leaf(mesh: &mut Mesh, a: Vec3, d: Vec3, roll: f32) {
    let axis = d.normalize();
    let width = Quat::from_axis_angle(axis, roll) * axis.cross(Vec3::Z).normalize();
    let n = width.cross(axis);
    for j in 0..=12 {
        let t = j as f32 / 12.;
        let bow = (PI * t).sin().max(0.);
        let bend = a + d * t + Vec3::Y * (bow * 0.046) + n * (0.051 * t * t);
        for k in 0..=4 {
            let u = k as f32 * 0.5 - 1.;
            let arc = width * u + n * (0.42 * u.abs() + u * (t - 0.5));
            let i = mesh.positions.len() as u32;
            mesh.positions
                .push(bend + arc * (0.001 + 0.061 * bow.powf(0.83)));
            if j < 12 && k < 4 {
                mesh.triangles
                    .extend([[i, i + 1, i + 5], [i + 1, i + 6, i + 5]]);
            }
        }
    }
}

fn olive(s: &mut Scene) {
    let mut stems = Mesh::default();
    let mut deep = Mesh::default();
    let mut pale = Mesh::default();
    let a = vec3(0.065, 1.33, 0.);
    let b = vec3(-0.054, 1.84, -0.02);
    let c = vec3(-0.25, 2.174, 0.);
    let d = vec3(-0.594, 2.472, -0.043);
    let e = vec3(-0.87, 2.64, -0.11);
    let f = vec3(-0.27, 2.524, -0.12);
    let g = vec3(0.094, 2.14, 0.08);
    let h = vec3(0.35, 2.315, 0.023);
    for (p, q, r) in [
        (a, b, 0.019),
        (b, c, 0.016),
        (c, d, 0.013),
        (d, e, 0.009),
        (c, f, 0.009),
        (b, g, 0.011),
        (g, h, 0.008),
    ] {
        twig(&mut stems, p, q, r);
    }
    for (i, (p, vector, roll)) in [
        (b.lerp(c, 0.51), vec3(-0.422, -0.092, 0.018), 0.22),
        (c, vec3(-0.488, 0.012, 0.233), 0.78),
        (c, vec3(0.144, 0.231, 0.184), -0.37),
        (c.lerp(d, 0.52), vec3(-0.24, 0.464, 0.07), -0.64),
        (d, vec3(-0.49, -0.092, 0.135), 0.16),
        (d.lerp(e, 0.54), vec3(-0.18, 0.331, 0.182), 0.77),
        (e, vec3(-0.405, 0.172, -0.124), -0.42),
        (e, vec3(-0.406, -0.063, 0.176), 0.51),
        (f, vec3(-0.109, 0.443, 0.03), -0.23),
        (f, vec3(0.27, 0.298, -0.111), 0.85),
        (b.lerp(g, 0.76), vec3(0.424, -0.096, 0.136), 0.63),
        (g, vec3(0.122, 0.43, -0.121), -0.38),
        (h, vec3(0.432, 0.191, 0.123), -0.25),
        (h, vec3(0.324, -0.069, 0.217), 0.68),
    ]
    .into_iter()
    .enumerate()
    {
        let leaves = if i % 3 == 1 { &mut pale } else { &mut deep };
        leaf(leaves, p, vector, roll);
    }
    place(
        s,
        "Olive · branches",
        stems,
        finish(0x61432b, 0.68, 0, 1., 0.),
        JAR,
    );
    place(
        s,
        "Olive · leaves",
        deep,
        finish(0x455733, 0.56, 1, 5., 0.21),
        JAR,
    );
    place(
        s,
        "Olive · silver leaves",
        pale,
        finish(0x8a9559, 0.62, 1, 5., 0.26),
        JAR,
    );
}

fn set(s: &mut Scene) {
    let mut table = Mesh::plane();
    for p in &mut table.positions {
        *p *= vec3(6., 1., 3.);
    }
    place(
        s,
        "Honed limestone",
        table,
        finish(0xd9c1a3, 0.73, 2, 1.3, 0.16),
        Vec3::ZERO,
    );
    let mut wall = Mesh::plane();
    for p in &mut wall.positions {
        *p = vec3(p.x * 7., -p.z * 3., 0.);
    }
    place(
        s,
        "Lime plaster",
        wall,
        finish(0xc69b76, 0.84, 4, 4., 0.10),
        vec3(0., 3., -3.),
    );
    // Off-camera window head. Its lower edge casts a soft curve on the wall.
    let mut frame = Mesh::default();
    for i in 0..=48 {
        let x = i as f32 / 4. - 9.;
        let u = x + 4.2;
        let y = (5.48 - 0.43 * u - 0.049 * u * u).max(3.47);
        let k = frame.positions.len() as u32;
        frame
            .positions
            .extend([vec3(x, y, -0.55), vec3(x, 8., -0.55)]);
        if i < 48 {
            frame
                .triangles
                .extend([[k, k + 2, k + 1], [k + 1, k + 2, k + 3]]);
        }
    }
    place(
        s,
        "Window head",
        frame,
        finish(0x88654d, 0.74, 0, 1., 0.),
        Vec3::ZERO,
    );
}

// A folded napkin with two woven selvedges. Keep the cup's footprint flat.
fn linen(s: &mut Scene) {
    let mut cloth = Mesh::default();
    let mut yarn = Mesh::default();
    let borders = [
        0., 0.082, 0.107, 0.143, 0.19, 1.85, 1.897, 1.933, 1.958, 2.04,
    ];
    for (k, pair) in borders.windows(2).enumerate() {
        let mesh = if k % 2 == 1 { &mut yarn } else { &mut cloth };
        let steps = if k == 4 { 38 } else { 2 };
        for j in 0..=36 {
            let v = j as f32 / 36.;
            for i in 0..=steps {
                let u = pair[0] + (pair[1] - pair[0]) * i as f32 / steps as f32;
                let x = u - 1.02;
                let z = v * 2.16 - 0.86;
                let fade = ((x.abs() - 0.38) * 1.6).max(((z.abs() - 0.38) * 1.8).max(0.));
                let fold = (x * 14. + z * 2.).sin() + 0.53 * (x * 21. - z).cos();
                let point = vec3(x, 0.016 + 0.008 * fade * (1. + fold), z);
                let a = mesh.positions.len() as u32;
                mesh.positions.push(Quat::from_rotation_y(0.31) * point);
                if i < steps && j < 36 {
                    let b = a + steps + 1;
                    mesh.triangles.extend([[a, b, a + 1], [a + 1, b, b + 1]]);
                }
            }
        }
    }
    place(
        s,
        "Flax linen",
        cloth,
        finish(0xf4e5c9, 0.84, 4, 9., 0.43),
        NAPKIN,
    );
    place(
        s,
        "Woven stripes",
        yarn,
        finish(0x484143, 0.85, 4, 9., 0.45),
        NAPKIN,
    );
}

pub fn kiln() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.soft_highlights = true;
    s.export_samples = 8;
    s.camera = Camera {
        target: vec3(0., 1.22, 0.),
        yaw: 0.,
        pitch: 0.249,
        distance: 10.55,
        fov: 22.,
    };
    s.sun = vec3(-1., 0.85, 0.59).normalize();
    s.energy = 3.42;
    s.exposure = 0.12;
    s.vignette = 0.34;
    s.aperture = 0.24;
    s.focus = 10.14;
    let mut env = Environment::new(presets::studio());
    env.strength = 0.96;
    env.rotation = -10.;
    s.environment = Some(env);
    ceramics(&mut s);
    olive(&mut s);
    set(&mut s);
    linen(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_three_ceramics_are_reopenable_profiles() {
        let mut s = Scene::empty();
        ceramics(&mut s);
        assert_eq!(s.objects.len(), 3);
        for o in &s.objects {
            assert!(o.texture.is_none() && o.vertex_colors.is_none() && o.modifiers.is_empty());
            let profile = Profile::from_mesh(&o.mesh).unwrap();
            assert_eq!(&profile.mesh().unwrap(), o.mesh.as_ref());
        }
    }
}
