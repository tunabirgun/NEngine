use super::*;

fn structure(s: &mut Scene) {
    let mut brass = Mesh::default();
    let mut ceramic = Mesh::default();
    let mut soil = Mesh::default();
    let mut frame = Mesh::default();
    let mut glazing = Mesh::default();
    spindle(
        &mut ceramic,
        Vec3::ZERO,
        Vec3::Y,
        &[
            (0., 0.),
            (1.66, 0.),
            (1.68, 0.07),
            (1.52, 0.14),
            (1.55, 0.2),
            (2.03, 0.49),
            (2.06, 0.6),
            (0., 0.6),
        ],
        72,
    );
    for (r, h, w) in [
        (1.66, 0.07, 0.04),
        (1.575, 0.2, 0.034),
        (2.01, 0.49, 0.055),
        (2.06, 0.61, 0.042),
        (1.92, 0.64, 0.015),
    ] {
        ring(&mut brass, Vec3::Y * h, Vec3::Y, r, w, 72);
    }
    oval(
        &mut soil,
        Vec3::Y * 0.54,
        vec3(1.88, 0.284, 1.92),
        Quat::IDENTITY,
        48,
    );

    // Leave the front of the faceted greenhouse open for a clear sightline.
    let layers = [
        (2.01, 0.622),
        (2.01, 1.62),
        (1.86, 2.37),
        (1.43, 3.03),
        (0.82, 3.51),
        (0.16, 3.7),
    ];
    for j in 0..layers.len() {
        let (r, h) = layers[j];
        let point = |ring: usize, i: u32| {
            let (rho, y) = layers[ring];
            let (sn, cs) = (-0.12 * PI + 1.24 * PI * i as f32 / 12.).sin_cos();
            vec3(rho * cs, y, -rho * sn)
        };
        for i in 0..12 {
            let a = point(j, i);
            let b = point(j, i + 1);
            tube(&mut frame, a, b, 0.025, 10);
            oval(&mut brass, a, Vec3::splat(0.047), Quat::IDENTITY, 10);
            if j > 0 {
                let c = point(j - 1, i);
                let d = point(j - 1, i + 1);
                tube(&mut frame, a, c, 0.031, 10);
                if i == 11 {
                    tube(&mut frame, b, d, 0.031, 10);
                }
                if (i + j as u32).is_multiple_of(2) {
                    tube(&mut brass, a, d, 0.012, 8);
                } else {
                    tube(&mut brass, b, c, 0.012, 8);
                }
                let index = glazing.positions.len() as u32;
                glazing.positions.extend([a, b, d, c]);
                face(&mut glazing, index, index + 1, index + 2, index + 3);
            }
        }
        if j >= 3 {
            ring(&mut brass, Vec3::Y * h, Vec3::Y, r, 0.022, 72);
        }
    }
    spindle(
        &mut brass,
        Vec3::Y * 3.65,
        Vec3::Y,
        &[
            (0., 0.),
            (0.183, 0.),
            (0.16, 0.14),
            (0.069, 0.19),
            (0., 0.19),
        ],
        32,
    );
    ring(&mut brass, vec3(0., 3.965, 0.), Vec3::Z, 0.142, 0.028, 36);
    add(
        s,
        "Patinated basin",
        ceramic,
        finish(0x18343a, 0.28, 0.57),
        true,
    );
    add(
        s,
        "Gilded filigree",
        brass,
        finish(0xf3c176, 0.27, 0.78),
        true,
    );
    add(
        s,
        "Iron mullions",
        frame,
        finish(0x3b584b, 0.37, 0.68),
        true,
    );
    add(
        s,
        "Reeded turquoise panels",
        glazing,
        Material {
            emission: 0.12,
            ..finish(0x367875, 0.38, 0.32)
        },
        false,
    )
    .cast_shadow = false;
    add(
        s,
        "Moss bed",
        soil,
        Material {
            pattern: 2,
            frequency: 4.,
            contrast: 0.78,
            ..finish(0x395324, 0.79, 0.)
        },
        true,
    );
}

fn leaf(m: &mut Mesh, rib: &mut Mesh, p: Vec3, d: Vec3, width: f32, arch: f32) {
    let axis = Vec3::Y.cross(d).normalize();
    let center = |u: f32| p + u * d + Vec3::Y * (arch * (PI * u).sin());
    let mut last = center(0.);
    let start = m.positions.len() as u32;
    for j in 0..=12 {
        let u = j as f32 / 12.;
        let c = center(u);
        let w = width * ((PI * u).sin().max(0.).powf(0.68) + 0.012) * (1.29 - 0.42 * u);
        for t in [-1_f32, -0.5, 0., 0.5, 1.] {
            let side = t * w * (1. + 0.09 * (24. * u + t).sin());
            m.positions
                .push(c + axis * side + Vec3::Y * (0.26 * side.abs() + 0.09 * side));
        }
        if j != 0 {
            let k = start + (j - 1) * 5;
            for i in 0..4 {
                face(m, k + i, k + i + 1, k + i + 6, k + i + 5);
            }
            tube(rib, last, c, (0.006 + width * 0.033) * (1. - 0.61 * u), 5);
        }
        last = c;
    }
}

fn plants(s: &mut Scene) {
    let mut greens: [Mesh; 4] = Default::default();
    let mut ribs = Mesh::default();
    let mut bark = Mesh::default();
    let mut gold = Mesh::default();
    let mut coral = Mesh::default();
    let mut pebbles = Mesh::default();
    for j in 0..13 {
        let a = j as f32 * 2.4;
        let r = if j < 4 { 0.65 } else { 1.31 };
        let p = vec3(r * a.cos(), 0.814 - 0.058 * r * r, r * a.sin());
        for k in 0..9 {
            let theta = a * 0.62 + k as f32 * 2.4;
            let u = k as f32 / 9.;
            let length = if j < 4 { 0.86 } else { 0.54 };
            let reach = length * (1. - u * 0.71);
            let mut d = vec3(
                theta.cos() * reach,
                length * (0.17 + 1.31 * u),
                theta.sin() * reach,
            );
            if p.z < 0. {
                d.y *= 1.36;
            }
            let pigment = (k + 3 * j) % 4;
            leaf(
                &mut greens[pigment],
                &mut ribs,
                p,
                d,
                length * (0.166 + 0.048 * theta.sin()),
                length * (0.19 + u * 0.086),
            );
        }
    }
    // Flower spikes rise from the rear bed. Rotate successive bracts around each stem.
    for (p, top) in [
        (vec3(-0.54, 0.73, -0.46), vec3(-0.80, 2.69, -0.23)),
        (vec3(-0.15, 0.74, -0.36), vec3(-0.18, 2.41, 0.04)),
        (vec3(0.83, 0.73, -0.31), vec3(1.03, 2.18, 0.08)),
        (vec3(0.35, 0.73, -0.55), vec3(0.50, 2.82, -0.43)),
        (vec3(-1.13, 0.67, 0.41), vec3(-1.24, 1.84, 0.66)),
        (vec3(0.40, 0.69, 0.91), vec3(0.53, 1.53, 1.14)),
    ] {
        tube(&mut bark, p, top, 0.021, 10);
        for i in 0..13 {
            let u = i as f32 / 13.;
            let angle = 2.4 * i as f32 + top.x;
            let anchor = top - Vec3::Y * (0.49 * (1. - u));
            let dir = vec3(
                (0.24 - 0.19 * u) * angle.cos(),
                0.21,
                (0.24 - 0.19 * u) * angle.sin(),
            );
            let q = Quat::from_rotation_arc(Vec3::Y, dir.normalize());
            oval(
                if i >= 10 { &mut gold } else { &mut coral },
                anchor + dir * 0.41,
                vec3(0.077, 0.57 * dir.length(), 0.052),
                q,
                12,
            );
        }
    }
    for i in 0..89 {
        let a = TAU * i as f32 / 89.;
        let r = 1.795 + 0.083 * (a * 27.).sin();
        let size = 0.09 + 0.022 * (a * 31.).cos();
        oval(
            &mut pebbles,
            vec3(r * a.cos(), 0.677, r * a.sin()),
            vec3(size, 0.72 * size, size),
            Quat::IDENTITY,
            10,
        );
    }
    for (i, mesh) in greens.into_iter().enumerate() {
        add(
            s,
            &format!("Broad leaves {}", i + 1),
            mesh,
            finish([0x387742, 0x4d9d48, 0x91b946, 0x206449][i], 0.45, 0.),
            true,
        );
    }
    add(s, "Leaf veins", ribs, finish(0xadbf56, 0.66, 0.), true);
    add(s, "Stems", bark, finish(0x59782c, 0.52, 0.), true);
    add(s, "Coral bracts", coral, finish(0xff4f26, 0.42, 0.), true);
    add(s, "Yellow tips", gold, finish(0xffc328, 0.45, 0.), true);
    add(
        s,
        "River pebbles",
        pebbles,
        finish(0x90846b, 0.75, 0.),
        true,
    );
}

pub fn canopy() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 1.74, 0.),
        distance: 9.88,
        yaw: 0.116,
        pitch: 0.254,
        fov: 31.2,
    };
    s.focus = 9.31;
    s.aperture = 0.106;
    s.vignette = 0.38;
    s.soft_highlights = true;
    s.energy = 3.46;
    s.ambient = 0.29;
    s.sun = vec3(-0.51, 0.84, 0.44).normalize();
    s.lights = vec![
        light(vec3(-2.8, 4.9, 2.5), vec3(1., 0.83, 0.54), 296., 0.82),
        light(vec3(2.74, 3.38, 1.1), vec3(0.42, 0.78, 1.), 122., 0.75),
        light(vec3(0., 2.89, -0.94), vec3(1., 0.83, 0.41), 39., 0.53),
    ];
    let mut table = Mesh::default();
    let mut wall = Mesh::default();
    let mut lattice = Mesh::default();
    block(&mut table, vec3(0., -0.14, 0.), vec3(25., 0.28, 15.));
    block(&mut wall, vec3(0., 4., -3.4), vec3(25., 9., 0.2));
    for i in -8..=8 {
        let x = i as f32 * 0.915;
        block(&mut lattice, vec3(x, 3., -3.18), vec3(0.05, 7., 0.05));
        for y in [1.23, 3.5, 5.77] {
            let c = vec3(x + 0.4575, y, -3.21);
            ring(&mut lattice, c, Vec3::Z, 0.449, 0.015, 36);
            ring(&mut lattice, c, Vec3::Z, 0.38, 0.013, 36);
        }
    }
    add(
        &mut s,
        "Walnut table",
        table,
        Material {
            pattern: 1,
            frequency: 1.6,
            contrast: 0.7,
            ..finish(0x795438, 0.39, 0.14)
        },
        false,
    );
    add(
        &mut s,
        "Green velvet",
        wall,
        finish(0x104447, 0.86, 0.),
        false,
    );
    add(
        &mut s,
        "Decorative screen",
        lattice,
        finish(0x92723e, 0.39, 0.74),
        true,
    );
    structure(&mut s);
    plants(&mut s);
    s
}
