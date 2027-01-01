use super::*;

fn lens(s: &mut Scene, center: Vec3, label: &str, f: f32) {
    let mut barrel = Mesh::default();
    let mut brass = Mesh::default();
    let mut silver = Mesh::default();
    let mut glass = Mesh::default();
    let mut marks = Mesh::default();
    let mut trim = Mesh::default();
    let z = Vec3::Z;
    spindle(
        &mut barrel,
        Vec3::ZERO,
        z,
        &[
            (0., 0.),
            (0.649, 0.),
            (0.666, 0.041),
            (0.651, 0.11),
            (0.592, 0.116),
            (0.592, 0.261),
            (0.61, 0.272),
            (0.61, 0.40),
            (0.577, 0.424),
            (0.577, 0.533),
            (0.56, 0.541),
            (0.388, 0.542),
            (0.372, 0.484),
            (0., 0.484),
        ],
        80,
    );
    for (radius, depth, w) in [
        (0.64, 0.106, 0.011),
        (0.62, 0.405, 0.014),
        (0.558, 0.539, 0.015),
        (0.411, 0.54, 0.009),
    ] {
        ring(&mut silver, z * depth, z, radius, w, 76);
    }
    for (radius, depth, w) in [
        (0.61, 0.251, 0.023),
        (0.376, 0.523, 0.009),
        (0.576, 0.481, 0.013),
    ] {
        ring(&mut brass, z * depth, z, radius, w, 76);
    }
    for i in 0..84 {
        let a = i as f32 * TAU / 84.;
        let q = Quat::from_rotation_z(a);
        place(
            &mut trim,
            Mesh::cube(),
            q * vec3(0., 0.609, 0.333),
            q,
            vec3(0.009, 0.013, 0.052),
        );
        if i % 2 == 0 {
            let size = if i % 6 == 0 { 0.036 } else { 0.016 };
            place(
                &mut marks,
                Mesh::cube(),
                q * vec3(0., 0.472, 0.544),
                q,
                vec3(0.006, size, 0.002),
            );
        }
        if i % 12 == 0 {
            let p = q * vec3(0., 0.614, 0.103);
            tube(&mut brass, p, p + z * 0.019, 0.022, 12);
        }
    }
    spindle(
        &mut glass,
        Vec3::Z * 0.487,
        z,
        &[
            (0., 0.),
            (0.36, 0.),
            (0.346, 0.029),
            (0.303, 0.052),
            (0.21, 0.079),
            (0.113, 0.094),
            (0., 0.099),
        ],
        76,
    );
    for (name, m, mat, smooth) in [
        ("Barrel", barrel, finish(0x151d26, 0.29, 0.35), true),
        ("Brass", brass, finish(0xe9ac5f, 0.23, 0.79), true),
        ("Chrome", silver, finish(0xd3d8d5, 0.24, 0.76), true),
        ("Coating", glass, finish(0x11355b, 0.11, 0.62), true),
        ("Calibration", marks, finish(0xf9e0ba, 0.52, 0.12), false),
        ("Knurling", trim, finish(0x464f54, 0.31, 0.67), false),
    ] {
        let o = add(s, &format!("{label} {name}"), m, mat, smooth);
        o.transform.position = center;
        o.transform.scale = Vec3::splat(f);
    }
}

fn body(s: &mut Scene) {
    let mut metal = Mesh::default();
    let mut ribs = Mesh::default();
    let mut leather = Mesh::default();
    let mut deck = Mesh::default();
    let mut brass = Mesh::default();
    let mut black = Mesh::default();
    let mut red = Mesh::default();
    let mut side = Mesh::default();
    let c = vec3(0., 1.71, 0.);
    place(
        &mut metal,
        Mesh::rounded_cube(),
        c,
        Quat::IDENTITY,
        vec3(1.088, 1.644, 0.81),
    );
    place(
        &mut leather,
        Mesh::rounded_cube(),
        c,
        Quat::IDENTITY,
        vec3(1.112, 1.46, 0.84),
    );
    place(
        &mut metal,
        Mesh::rounded_cube(),
        c + Vec3::Z * 0.87,
        Quat::IDENTITY,
        vec3(0.844, 1.407, 0.093),
    );
    place(
        &mut black,
        Mesh::rounded_cube(),
        c + Vec3::Z * 0.946,
        Quat::IDENTITY,
        vec3(0.803, 1.367, 0.043),
    );
    place(
        &mut black,
        Mesh::rounded_cube(),
        vec3(0., 0.083, 0.),
        Quat::IDENTITY,
        vec3(1.001, 0.083, 0.764),
    );
    for dir in [-1., 1.] {
        let axis = Vec3::X * dir;
        for h in [0.511, 2.893] {
            let p = vec3(dir * 0.663, h, 0.981);
            tube(&mut metal, p, p + Vec3::Z * 0.035, 0.047, 16);
            place(
                &mut deck,
                Mesh::cube(),
                p + Vec3::Z * 0.036,
                Quat::from_rotation_z(h),
                vec3(0.032, 0.007, 0.002),
            );
        }
        block(
            &mut deck,
            vec3(dir * 0.843, 1.72, 0.789),
            vec3(0.12, 2.82, 0.08),
        );
        for j in 0..28 {
            block(
                &mut ribs,
                vec3(dir * 0.938, 0.443 + j as f32 * 0.092, 0.812),
                vec3(0.096, 0.017, 0.035),
            );
        }
        for depth in [-0.615, 0.615] {
            block(
                &mut brass,
                vec3(dir * 1.096, 1.72, depth),
                vec3(0.014, 2.79, 0.022),
            );
        }
        let p = vec3(dir * 1.078, 2.84, 0.30);
        tube(&mut metal, p, p + 0.176 * axis, 0.102, 24);
        ring(
            &mut brass,
            p + 0.164 * axis - Vec3::Y * 0.137,
            Vec3::Z,
            0.145,
            0.023,
            36,
        );
        let p = vec3(dir * 1.096, 1.78, 0.063);
        spindle(
            &mut side,
            p,
            axis,
            &[
                (0., 0.),
                (0.465, 0.),
                (0.465, 0.079),
                (0.423, 0.096),
                (0.423, 0.336),
                (0.389, 0.353),
                (0., 0.353),
            ],
            56,
        );
        for i in 0..56 {
            let a = TAU * i as f32 / 56.;
            let q = Quat::from_rotation_x(a);
            place(
                &mut ribs,
                Mesh::cube(),
                p + axis * 0.21 + q * Vec3::Y * 0.421,
                q,
                vec3(0.114, 0.015, 0.009),
            );
        }
        ring(&mut metal, p + axis * 0.343, axis, 0.399, 0.017, 52);
        ring(&mut brass, p + axis * 0.354, axis, 0.305, 0.014, 48);
        tube(&mut metal, p + axis * 0.346, p + axis * 0.391, 0.226, 40);
        tube(&mut black, p + axis * 0.39, p + axis * 0.401, 0.162, 32);
        tube(&mut brass, p + axis * 0.394, p + axis * 0.42, 0.062, 16);
        let p = vec3(dir * 0.567, 1.735, 1.01);
        tube(&mut metal, p, p + Vec3::Z * 0.16, 0.155, 32);
        tube(
            &mut black,
            p + Vec3::Z * 0.16,
            p + Vec3::Z * 0.204,
            0.133,
            30,
        );
        ring(&mut brass, p + Vec3::Z * 0.2, Vec3::Z, 0.115, 0.014, 24);
    }
    tube(
        &mut red,
        vec3(0.567, 1.735, 1.21),
        vec3(0.567, 1.735, 1.243),
        0.09,
        24,
    );
    block(&mut deck, vec3(0., 3.36, -0.05), vec3(1.76, 0.059, 1.24));
    place(
        &mut black,
        Mesh::rounded_cube(),
        vec3(0., 3.441, -0.05),
        Quat::IDENTITY,
        vec3(0.814, 0.069, 0.574),
    );
    block(&mut brass, vec3(0., 3.464, 0.551), vec3(0.49, 0.075, 0.071));
    for i in -2..=2 {
        block(
            &mut ribs,
            vec3(i as f32 * 0.102, 3.504, -0.05),
            vec3(0.027, 0.028, 0.833),
        );
    }
    for (name, m, mat, smooth) in [
        (
            "Machined shell",
            metal,
            Material {
                pattern: 4,
                contrast: 0.19,
                ..finish(0xc7c8bd, 0.32, 0.77)
            },
            true,
        ),
        (
            "Leatherette",
            leather,
            Material {
                pattern: 4,
                frequency: 7.,
                contrast: 0.51,
                ..finish(0x68362b, 0.61, 0.08)
            },
            true,
        ),
        ("Bakelite", black, finish(0x17212a, 0.36, 0.27), true),
        ("Viewfinder", deck, finish(0x262832, 0.31, 0.57), false),
        ("Knob grips", ribs, finish(0x4e4946, 0.35, 0.63), false),
        ("Range wheels", side, finish(0x2d3435, 0.37, 0.53), true),
        ("Trim", brass, finish(0xf5bb71, 0.23, 0.75), true),
        ("Release", red, finish(0xee3518, 0.27, 0.23), true),
    ] {
        add(s, name, m, mat, smooth);
    }
    lens(s, vec3(0., 1.031, 0.983), "Taking", 1.);
    lens(s, vec3(0., 2.414, 0.983), "Viewing", 0.91);
}

fn film(s: &mut Scene) {
    let mut metal = Mesh::default();
    let mut amber = Mesh::default();
    let mut dark = Mesh::default();
    let mut frames = Mesh::default();
    for (i, x, z) in [(0, -1.81, 0.67), (1, -2.29, -0.209)] {
        let p = vec3(x, 0., z);
        tube(&mut dark, p, p + Vec3::Y * 1.127, 0.355, 42);
        tube(&mut metal, p, p + Vec3::Y * 0.078, 0.385, 44);
        tube(
            &mut metal,
            p + Vec3::Y * 1.08,
            p + Vec3::Y * 1.179,
            0.385,
            44,
        );
        tube(
            &mut dark,
            p + Vec3::Y * 1.179,
            p + Vec3::Y * 1.271,
            0.123,
            24,
        );
        if i == 0 {
            tube(
                &mut amber,
                p + Vec3::Y * 0.24,
                p + Vec3::Y * 0.89,
                0.363,
                40,
            );
            for y in [0.41, 0.74] {
                ring(&mut dark, p + Vec3::Y * y, Vec3::Y, 0.361, 0.013, 36);
            }
        } else {
            ring(&mut amber, p + Vec3::Y * 0.89, Vec3::Y, 0.354, 0.021, 40);
        }
    }
    let p = vec3(1.834, 0., 1.123);
    tube(&mut dark, p, p + Vec3::Y * 0.201, 0.582, 52);
    ring(&mut metal, p + Vec3::Y * 0.2, Vec3::Y, 0.52, 0.018, 52);
    ring(&mut dark, p + Vec3::Y * 0.2, Vec3::Y, 0.44, 0.023, 52);
    // Leave true perforations along both edges of the continuous film base.
    let strip = |j: u32, z: f32| {
        let u = j as f32 / 108.;
        vec3(
            -2.75 + 3.49 * u,
            0.002 + 0.148 * (u * PI).sin().powi(4),
            1.59 + u * 0.32 + z,
        )
    };
    let rails = [-0.237, -0.222, -0.181, -0.152, 0.152, 0.181, 0.222, 0.237];
    for i in 0..108 {
        for (j, band) in rails.windows(2).enumerate() {
            if (j == 1 || j == 5) && i % 4 == 1 {
                continue;
            }
            let mesh = if j == 3 && (1..11).contains(&(i % 12)) {
                &mut frames
            } else {
                &mut amber
            };
            let k = mesh.positions.len() as u32;
            mesh.positions.extend([
                strip(i, band[0]),
                strip(i, band[1]),
                strip(i + 1, band[1]),
                strip(i + 1, band[0]),
            ]);
            face(mesh, k, k + 1, k + 2, k + 3);
        }
    }
    add(
        s,
        "Cartridge rims",
        metal,
        finish(0xb3aaa0, 0.32, 0.64),
        true,
    );
    add(s, "Amber film", amber, finish(0xd17826, 0.37, 0.18), false);
    add(s, "Negatives", frames, finish(0x552816, 0.31, 0.12), false);
    add(
        s,
        "Lens cap and canisters",
        dark,
        finish(0x22272e, 0.52, 0.22),
        true,
    );
}

pub fn reflex() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 1.53, 0.395),
        distance: 10.82,
        yaw: 0.425,
        pitch: 0.246,
        fov: 26.7,
    };
    s.focus = 9.84;
    s.aperture = 0.091;
    s.vignette = 0.32;
    s.energy = 2.31;
    s.ambient = 0.29;
    s.sun = vec3(-0.54, 0.92, 0.46).normalize();
    s.soft_highlights = true;
    s.lights = vec![
        light(vec3(-1.83, 3.94, 3.96), vec3(1., 0.78, 0.51), 192., 0.96),
        light(vec3(2.81, 3.52, 1.95), vec3(0.56, 0.83, 1.), 182., 0.78),
        light(vec3(-0.63, 3.67, -2.19), vec3(1., 0.44, 0.20), 224., 0.56),
    ];
    let mut table = Mesh::default();
    let mut wall = Mesh::default();
    let mut wood = Mesh::default();
    let mut panel = Mesh::default();
    block(&mut table, vec3(0., -0.122, 0.), vec3(24., 0.244, 16.));
    block(&mut wall, vec3(0., 3.25, -4.16), vec3(28., 7., 0.16));
    for i in -12..=12 {
        let x = i as f32 * 0.547;
        block(&mut wood, vec3(x, 3.23, -3.98), vec3(0.044, 7., 0.089));
        if i % 3 == 0 {
            block(
                &mut panel,
                vec3(x + 0.244, 3.18, -3.99),
                vec3(0.028, 6.8, 0.038),
            );
        }
    }
    add(
        &mut s,
        "Ash worktop",
        table,
        Material {
            pattern: 1,
            frequency: 1.22,
            contrast: 0.58,
            ..finish(0x98684a, 0.54, 0.04)
        },
        false,
    );
    add(
        &mut s,
        "Darkroom",
        wall,
        finish(0x1b2c3b, 0.73, 0.18),
        false,
    );
    add(&mut s, "Battens", wood, finish(0x4a3c35, 0.48, 0.15), false);
    add(
        &mut s,
        "Safelights",
        panel,
        Material {
            emission: 1.18,
            ..finish(0xe47647, 0.45, 0.12)
        },
        false,
    );
    body(&mut s);
    film(&mut s);
    s
}
