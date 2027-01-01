//! Matcha. A three-quarter still in late afternoon light. The focus plane
//! crosses the hand-thrown lip and the binding on the split bamboo whisk.
use super::*;

fn grain(o: &mut Object, frequency: f32) {
    o.material.pattern = 1;
    o.material.frequency = frequency;
    o.material.contrast = 0.57;
}

fn room(s: &mut Scene) {
    let cube = Mesh::cube();
    let mut wood = Mesh::default();
    let mut rails = Mesh::default();
    for i in -5..=5 {
        stamp(
            &mut wood,
            &cube,
            vec3(0., -0.066, i as f32 * 1.1),
            Quat::IDENTITY,
            vec3(9., 0.065, 0.546),
        );
    }
    let mut floor = piece("Elm boards", wood, 0x935737, 0.48);
    floor.smooth = false;
    grain(&mut floor, 1.8);
    s.objects.push(floor);
    for i in -9..=9 {
        stamp(
            &mut rails,
            &cube,
            vec3(i as f32 * 0.72, 2.1, -3.2),
            Quat::IDENTITY,
            vec3(if i % 5 == 0 { 0.065 } else { 0.018 }, 2.1, 0.04),
        );
    }
    for i in 0..=7 {
        stamp(
            &mut rails,
            &cube,
            vec3(0., i as f32 * 0.58, -3.185),
            Quat::IDENTITY,
            vec3(7., 0.022, 0.048),
        );
    }
    // A second screen outside the frame casts the oblique shadow on the tabletop.
    for i in -4..=4 {
        stamp(
            &mut rails,
            &cube,
            vec3(-4.8, 3., i as f32 * 1.52),
            Quat::IDENTITY,
            vec3(0.04, 3., 0.056),
        );
    }
    for y in [1.85, 4.2, 5.8] {
        stamp(
            &mut rails,
            &cube,
            vec3(-4.8, y, 0.),
            Quat::IDENTITY,
            vec3(0.04, 0.055, 8.),
        );
    }
    let mut screen = piece("Cedar lattice", rails, 0x573020, 0.6);
    screen.smooth = false;
    s.objects.push(screen);
    let mut paper = piece("Rice paper", cube, 0xffd5a7, 0.85);
    paper.smooth = false;
    paper.material.emission = 0.55;
    paper.transform.position = vec3(0., 2., -3.31);
    paper.transform.scale = vec3(8., 2.2, 0.04);
    s.objects.push(paper);
    let mut tray = piece("Walnut tray", Mesh::rounded_cube(), 0x4a2a24, 0.34);
    tray.transform.position = Vec3::Y * 0.067;
    tray.transform.scale = vec3(2.85, 0.067, 2.04);
    grain(&mut tray, 4.6);
    s.objects.push(tray);
    let mut edge = Mesh::default();
    for side in [-1., 1.] {
        stamp(
            &mut edge,
            &Mesh::rounded_cube(),
            vec3(0., 0.154, 1.995 * side),
            Quat::IDENTITY,
            vec3(2.83, 0.075, 0.045),
        );
        stamp(
            &mut edge,
            &Mesh::rounded_cube(),
            vec3(2.785 * side, 0.154, 0.),
            Quat::IDENTITY,
            vec3(0.045, 0.075, 1.96),
        );
    }
    let mut rim = piece("Bent rim", edge, 0x753726, 0.36);
    grain(&mut rim, 1.65);
    s.objects.push(rim);
}

const TABLE: f32 = 0.134;
fn bowl(s: &mut Scene) {
    let center = vec3(-0.54, TABLE, 0.29);
    // The lip wanders gently, with concentric throwing marks lower down.
    let mut shell = lathe(&[
        (0., 0.045),
        (0.32, 0.045),
        (0.33, 0.008),
        (0.36, 0.),
        (0.42, 0.),
        (0.445, 0.025),
        (0.442, 0.076),
        (0.48, 0.117),
        (0.66, 0.153),
        (0.76, 0.208),
        (0.828, 0.27),
        (0.88, 0.322),
        (0.897, 0.367),
        (0.932, 0.41),
        (0.96, 0.482),
        (0.975, 0.535),
        (0.99, 0.557),
        (1.014, 0.634),
        (1.035, 0.746),
        (1.041, 0.796),
        (1.054, 0.855),
        (1.061, 0.936),
        (1.073, 1.006),
        (1.069, 1.035),
        (1.052, 1.046),
        (1.026, 1.044),
        (1.009, 1.026),
        (0.996, 0.95),
        (0.968, 0.798),
        (0.92, 0.62),
        (0.839, 0.45),
        (0.732, 0.35),
        (0.6, 0.295),
        (0., 0.264),
    ]);
    for p in &mut shell.positions {
        let angle = p.z.atan2(p.x);
        let radial =
            1. + 0.009 * (angle * 5. + p.y * 2.3).sin() + 0.004 * (angle * 9. - p.y * 1.8).cos();
        p.x *= radial;
        p.z *= radial;
        p.y += p.y * p.y * (0.012 * (angle * 4. + 0.27).cos() + 0.009 * (angle * 6.).sin());
    }
    let mut stone = piece("Shino glaze", shell, 0xf3d6b4, 0.29);
    stone.transform.position = center;
    stone.material.pattern = 2;
    stone.material.contrast = 0.54;
    stone.material.frequency = 3.15;
    let fired = stone.mesh.clone();
    s.objects.push(stone);
    let mut tea = piece(
        "Whisked tea",
        lathe(&[
            (0., 0.53),
            (0.89, 0.53),
            (0.994, 0.79),
            (0.956, 0.778),
            (0.914, 0.771),
            (0., 0.769),
        ]),
        0x85a43b,
        0.32,
    );
    tea.transform.position = center;
    tea.material.pattern = 4;
    tea.material.contrast = 0.46;
    tea.material.frequency = 2.;
    s.objects.push(tea);
    let mut froth = Mesh::default();
    let bubble = oval(4);
    for i in 0..390 {
        let k = i as f32;
        let theta = k * 2.3999631;
        let (sn, cs) = theta.sin_cos();
        let q = (k * 0.613257).fract();
        let r = 0.93 - 0.79 * q.powi(4) * (0.6 + 0.39 * sn);
        let size = 0.003 + 0.014 * (k * 0.328451).fract().powi(3);
        let h = 0.769 + 0.009 * ((r - 0.82) * 9.).max(0.);
        stamp(
            &mut froth,
            &bubble,
            center + vec3(r * cs, h, r * sn),
            Quat::IDENTITY,
            vec3(size, 0.57 * size, size),
        );
    }
    s.objects.push(piece("Froth", froth, 0xc7d978, 0.45));
    // Dark iron oxide brushwork is flush with the outside of the fired bowl.
    let mut brush = Mesh::default();
    for (i, (lo, hi)) in [(11usize, 16usize), (19, 21)].into_iter().enumerate() {
        for row in lo..hi {
            for j in 0..80 {
                let a = TAU * j as f32 / 80.;
                let mark = (a * 4. + 0.45).sin() + 0.33 * (a * 8.7).cos();
                if (i == 0 && mark > -0.53 + 0.16 * (row - lo) as f32) || (i == 1 && mark < 0.02) {
                    continue;
                }
                let first = brush.positions.len() as u32;
                for (h, k) in [
                    (row, j),
                    (row + 1, j),
                    (row + 1, (j + 1) % 80),
                    (row, (j + 1) % 80),
                ] {
                    // The first section in the lathe profile is a single pole.
                    let v = fired.positions[1 + (h - 1) * 80 + k];
                    brush.positions.push(center + v * vec3(1.0012, 1., 1.0012));
                }
                brush
                    .triangles
                    .extend([[first, first + 1, first + 2], [first, first + 2, first + 3]]);
            }
        }
    }
    s.objects.push(piece("Iron slip", brush, 0x90472d, 0.32));
}

fn whisk(s: &mut Scene) {
    let c = vec3(1.25, TABLE, -0.39);
    let mut cane = piece(
        "Bamboo handle",
        lathe(&[
            (0.18, 0.792),
            (0.19, 0.822),
            (0.202, 0.845),
            (0.204, 0.895),
            (0.179, 0.924),
            (0.16, 1.01),
            (0.172, 1.45),
            (0.186, 1.51),
            (0.185, 1.55),
            (0.176, 1.56),
            (0.177, 1.82),
            (0.162, 1.833),
            (0.134, 1.821),
            (0.124, 1.47),
            (0., 1.44),
        ]),
        0xe8b969,
        0.48,
    );
    cane.transform.position = c;
    s.objects.push(cane);
    let mut cord = piece(
        "Black silk binding",
        lathe(&[
            (0.22, 0.75),
            (0.223, 0.752),
            (0.22, 0.773),
            (0.207, 0.776),
            (0.218, 0.791),
            (0.214, 0.809),
            (0.192, 0.819),
        ]),
        0x3e251f,
        0.45,
    );
    cord.transform.position = c;
    s.objects.push(cord);
    let mut ribs = Mesh::default();
    for i in 0..84 {
        let phi = i as f32 * TAU / 84.;
        let inner = i % 2 == 0;
        let profile = if inner {
            [
                (0.07, 0.051),
                (0.12, 0.106),
                (0.185, 0.283),
                (0.214, 0.527),
                (0.195, 0.797),
            ]
        } else {
            [
                (0.377, 0.056),
                (0.444, 0.),
                (0.48, 0.118),
                (0.364, 0.461),
                (0.198, 0.798),
            ]
        };
        patch(&mut ribs, 3, 18, |u, t| {
            let q = 1. - t;
            let weights = [
                q.powi(4),
                4. * q.powi(3) * t,
                6. * q * q * t * t,
                4. * q * t.powi(3),
                t.powi(4),
            ];
            let (mut r, mut y) = (0., 0.);
            for (w, (radius, height)) in weights.into_iter().zip(profile) {
                r += radius * w;
                y += height * w;
            }
            let (sn, cs) = (phi + 0.16 * (1. - t) + (u - 0.5) * (0.026 + t * 0.061)).sin_cos();
            c + vec3(r * cs, y - 0.036 * (1. - t), r * sn)
        });
    }
    let low = ribs.positions.iter().map(|p| p.y).fold(f32::MAX, f32::min);
    for p in &mut ribs.positions {
        p.y += TABLE - low;
    }
    s.objects
        .push(piece("Split bamboo tines", ribs, 0xffd488, 0.42));
}

fn utensils(s: &mut Scene) {
    let tin = vec3(-1.93, TABLE, -0.922);
    let mut can = piece(
        "Vermilion tea caddy",
        lathe(&[
            (0., 0.),
            (0.41, 0.),
            (0.477, 0.04),
            (0.528, 0.177),
            (0.562, 0.62),
            (0.566, 0.869),
            (0.559, 0.913),
            (0.529, 0.918),
            (0.541, 0.936),
            (0.567, 0.942),
            (0.573, 1.112),
            (0.559, 1.239),
            (0.499, 1.301),
            (0.29, 1.336),
            (0., 1.34),
        ]),
        0xb22d20,
        0.19,
    );
    can.transform.position = tin;
    s.objects.push(can);
    let mut foil = Mesh::default();
    for y in [0.879, 0.955] {
        stamp(
            &mut foil,
            &lathe(&[(0.566, y), (0.567, y + 0.011)]),
            tin,
            Quat::IDENTITY,
            Vec3::ONE,
        );
    }
    for i in 0..14 {
        let angle = TAU * i as f32 / 14.;
        for j in 0..5 {
            let center = tin
                + Quat::from_rotation_y(angle)
                    * vec3(0., 0.477 + 0.105 * (i as f32 * 2.).sin(), 0.557);
            let q = Quat::from_rotation_y(angle) * Quat::from_rotation_z(j as f32 * TAU / 5.);
            stamp(
                &mut foil,
                &oval(6),
                center + q * Vec3::Y * 0.052,
                q,
                vec3(0.035, 0.062, 0.014),
            );
        }
    }
    let mut gold = piece("Gilt plum blossom inlay", foil, 0xffca65, 0.3);
    gold.material.metallic = 0.42;
    s.objects.push(gold);
    let sweet = vec3(1.46, TABLE, 0.973);
    let mut plate = piece(
        "Celadon dish",
        lathe(&[
            (0., 0.),
            (0.35, 0.),
            (0.56, 0.062),
            (0.656, 0.15),
            (0.653, 0.174),
            (0.637, 0.181),
            (0.504, 0.108),
            (0.39, 0.074),
            (0., 0.074),
        ]),
        0x6fadb1,
        0.22,
    );
    plate.transform.position = sweet;
    s.objects.push(plate);
    let mut dough = Mesh::sphere();
    for p in &mut dough.positions {
        let w = (p.x * p.x + p.z * p.z).sqrt();
        let pleats = (6. * p.z.atan2(p.x)).cos().powi(10);
        *p =
            sweet + vec3(0.403 * p.x, 0.328 + 0.279 * p.y, 0.403 * p.z) * (1. - 0.077 * w * pleats);
    }
    s.objects
        .push(piece("Peach confection", dough, 0xffad94, 0.64));
    let mut pollen = Mesh::default();
    for i in 0..18 {
        let n = i as f32;
        let r = 0.018 * n.sqrt();
        stamp(
            &mut pollen,
            &oval(5),
            sweet + vec3(r * (n * 2.4).cos(), 0.607, r * (n * 2.4).sin()),
            Quat::IDENTITY,
            Vec3::splat(0.023),
        );
    }
    s.objects
        .push(piece("Sugar pearls", pollen, 0xffb833, 0.58));
    let mut spoon = Mesh::default();
    patch(&mut spoon, 50, 8, |t, v| {
        let curl = t.powi(10);
        let w = v * 2. - 1.;
        vec3(
            -1.62 + 2.23 * t,
            TABLE + 0.017 + 0.14 * curl + w * w * 0.013,
            -0.03 * t + 1.62 + w * (0.046 + 0.061 * t.powi(4)),
        )
    });
    s.objects.push(piece("Tea scoop", spoon, 0xe4ad68, 0.51));
}

pub fn matcha() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(-0.04, 0.55, 0.04),
        yaw: 0.203,
        pitch: 0.54,
        distance: 8.15,
        fov: 27.,
    };
    s.sun = vec3(-1., 1.03, -0.34).normalize();
    s.energy = 4.9;
    s.ambient = 0.205;
    s.vignette = 0.35;
    s.soft_highlights = true;
    s.focus = 7.93;
    s.aperture = 0.37;
    s.background = pigment(0xfbe3be);
    s.lights.push(Light {
        position: vec3(2.6, 3.4, 2.8),
        color: vec3(1., 0.79, 0.58),
        power: 183.,
        radius: 1.35,
        direction: Vec3::NEG_Y,
        angle: 0.,
        visible: true,
    });
    room(&mut s);
    bowl(&mut s);
    whisk(&mut s);
    utensils(&mut s);
    s
}
