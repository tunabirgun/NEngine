use super::*;

fn sky(scene: &mut Scene) {
    let mut twilight = Paint::default();
    let stops = [
        (-3.5, 0xf35b39),
        (0.75, 0xffac58),
        (1.95, 0xe97669),
        (3.35, 0x683a70),
        (5., 0x29275f),
        (6.5, 0x10183d),
    ];
    for pair in stops.windows(2) {
        let [(bottom, a), (top, b)] = [pair[0], pair[1]];
        twilight.quad(
            [
                at(-11., bottom, -12.),
                at(11., bottom, -12.),
                at(11., top, -12.),
                at(-11., top, -12.),
            ],
            a,
            b,
        );
    }
    twilight.finish(scene, "Afterglow", 1.);
    let mut stars = Paint::default();
    for i in 0..133 {
        let p = at(
            21. * sample(13 * i) - 10.5,
            2.12 + 4.2 * sample(13 * i + 1),
            -11.,
        );
        let size = 0.008 + 0.021 * sample(13 * i + 2).powi(3);
        stars.disc(p, size, if i % 4 == 0 { 0x93cdff } else { 0xffdeae }, 7);
        if i % 15 == 0 {
            for dir in [Vec3::X, Vec3::Y] {
                let arm = dir * size * 3.26;
                let side = dir.cross(Vec3::Z) * size * 0.61;
                stars.quad([p - arm, p - side, p + arm, p + side], 0xffdab3, 0xffedcd);
            }
        }
    }
    stars.finish(scene, "First stars", 1.26);
    let mut moon = Paint::default();
    moon.disc(at(4.37, 2.91, -10.), 1.53, 0xffdf98, 128);
    moon.finish(scene, "Harvest moon", 1.26);
    let mut clouds = Paint::default();
    for (x, y, w) in [
        (-2.25, 3.01, 2.4),
        (1.24, 2.23, 2.63),
        (3.4, 2.09, 1.33),
        (6.83, 2.53, 1.94),
        (8.02, 2.42, 1.86),
        (-6.82, 3.77, 1.36),
    ] {
        let j = 0.026 * w;
        clouds.quad(
            [
                at(x - w, y, -9.),
                at(x + w * 0.25, y - j, -9.),
                at(x + w, y + 0.011, -9.),
                at(x - 0.21 * w, y + j, -9.),
            ],
            0xffad72,
            0xf38a75,
        );
    }
    clouds.finish(scene, "Cirrus", 1.);
}

fn ridge(scene: &mut Scene, name: &str, peaks: &[(f32, f32)], depth: f32, palette: [u32; 4]) {
    let mut rock = Paint::default();
    let mut step = 0;
    for pair in peaks.windows(2) {
        let [(x0, y0), (x1, y1)] = [pair[0], pair[1]];
        let n = ((x1 - x0) * 6.).ceil() as u32;
        let mut a = at(x0, y0, depth);
        for i in 1..=n {
            step += 1;
            let t = i as f32 / n as f32;
            let x = x0 + (x1 - x0) * t;
            let y = y0
                + (y1 - y0) * t
                + if i < n {
                    0.34 * (sample(step) - 0.5)
                } else {
                    0.
                };
            let b = at(x, y, depth);
            let light = if y1 < y0 { palette[1] } else { palette[0] };
            let base = |v: Vec3| vec3(v.x * 0.998, -4., depth + 0.33);
            let snow = |v: Vec3, seed| {
                let drop = (v.y - 1.9).max(0.) * (0.19 + 0.36 * sample(seed));
                v + vec3(0.16 * drop, -drop, 0.028)
            };
            let p = snow(a, step + 45);
            let q = snow(b, step + 46);
            rock.quad([base(a), base(b), q, p], palette[0], light);
            let cap = if y1 < y0 { palette[3] } else { palette[2] };
            rock.quad(
                [p, q, b, a],
                if p.y < 1.92 { light } else { cap },
                if a.y < 1.92 { light } else { cap },
            );
            a = b;
        }
    }
    rock.finish(scene, name, 1.);
}

fn foothills(scene: &mut Scene) {
    for (j, (z, base, crest)) in [
        (-5., 0x373061, 0x824364),
        (-4., 0x142642, 0x383660),
        (-3., 0x0e1c39, 0x193250),
    ]
    .into_iter()
    .enumerate()
    {
        let mut hill = Paint::default();
        let crest_at = |x: f32| {
            let phase = j as f32 * 2.69;
            0.24 - 1.02 * j as f32
                + 0.45 * (x * 0.84 + phase).cos()
                + 0.87 * (x * 0.41 + phase).sin()
                + 0.007 * x * x
        };
        for i in 0..240 {
            let x = i as f32 * 0.1 - 12.;
            let y = crest_at(x);
            hill.quad(
                [
                    at(x, -3.64, z),
                    at(x + 0.1, -3.64, z),
                    at(x + 0.1, crest_at(x + 0.1), z),
                    at(x, y, z),
                ],
                base,
                crest,
            );
            let height = 0.097 + sample(i + j as u32 * 92) * 0.37;
            hill.tri(
                [
                    at(x - 0.095, y - 0.21, z + 0.025),
                    at(x + 0.095, y - 0.21, z + 0.025),
                    at(x, y + height, z + 0.025),
                ],
                crest,
            );
        }
        hill.finish(scene, &format!("Foothills {}", j + 1), 1.);
    }
    let mut houses = Paint::default();
    let mut lights = Paint::default();
    for i in 0..44 {
        let x = 20. * sample(i * 8) - 10.;
        let y = -3.11 + sample(i * 8 + 1) * 0.4;
        let p = at(x, y, -2.86 + i as f32 * 0.01);
        let h = 0.16 + 0.24 * sample(i * 8 + 2);
        houses.block(p, vec3(0.38, h, 0.16), 0x15223b);
        houses.tri(
            [
                p + vec3(-0.25, h * 0.48, 0.09),
                p + vec3(0.25, h * 0.48, 0.09),
                p + vec3(0., h * 0.48 + 0.16, 0.09),
            ],
            0x242442,
        );
        for offset in [-0.104, 0.104] {
            lights.block(
                p + vec3(offset, 0., 0.091),
                vec3(0.052, 0.082, 0.009),
                0xff9644,
            );
        }
    }
    houses.finish(scene, "Shore houses", 1.);
    lights.finish(scene, "Hearths", 1.89);
}

fn lake(scene: &mut Scene) {
    let mut water = Paint::default();
    water.quad(
        [
            at(-11., -7., -2.),
            at(11., -7., -2.),
            at(11., -3.15, -2.),
            at(-11., -3.15, -2.),
        ],
        0x092044,
        0x554471,
    );
    water.finish(scene, "Lake", 1.);
    for layer in 0..5 {
        let mut flecks = Paint::default();
        for i in 0..73 {
            let k = 17 * i + 3763 * layer;
            let moon = layer >= 3;
            let x = if moon {
                4.35 + 2.9 * (sample(k) + sample(k + 1) - 1.)
            } else {
                22. * sample(k) - 11.
            };
            let y = -3.17 - 3.25 * sample(k + 2);
            let width = 0.037 + 0.51 * sample(k + 3).powi(2);
            let height = 0.006 + 0.019 * sample(k + 4);
            let rgb = if moon {
                if (x - 4.35).abs() < 0.56 {
                    0xffad68
                } else {
                    0xb65e69
                }
            } else if i % 2 == 0 {
                0x866688
            } else {
                0x24517a
            };
            let p = at(x, y, -1.95 + layer as f32 * 0.06);
            flecks.quad(
                [
                    p - Vec3::X * width,
                    p - Vec3::Y * height,
                    p + Vec3::X * width,
                    p + Vec3::Y * height,
                ],
                rgb,
                rgb,
            );
        }
        flecks.finish(scene, &format!("Ripples {}", layer + 1), 1.06);
        animate(scene, |t| {
            let (s, c) = (t * TAU + layer as f32 * 2.53).sin_cos();
            Transform {
                position: vec3(0.18 * s, 0.047 * c, 0.),
                ..Default::default()
            }
        });
    }
}

pub(super) fn valley() -> Scene {
    let mut scene = source(false);
    scene.vignette = 0.31;
    scene.bloom = 0.24;
    sky(&mut scene);
    ridge(
        &mut scene,
        "Distant snow",
        &[
            (-11., 3.),
            (-8., 1.3),
            (-4., 2.75),
            (-3., 2.21),
            (-1.1, 3.28),
            (0.24, 1.65),
            (1.17, 2.07),
            (3.51, 0.81),
            (6.7, 1.28),
            (8.59, 3.59),
            (11., 1.6),
        ],
        -8.,
        [0x974668, 0xce6566, 0xc4798f, 0xffad8b],
    );
    ridge(
        &mut scene,
        "Alpenglow",
        &[
            (-11., 1.2),
            (-8.87, 2.84),
            (-7.82, 2.1),
            (-5.14, 4.53),
            (-4.32, 3.49),
            (-3.71, 3.7),
            (-2.13, 1.74),
            (-1.38, 1.93),
            (1.28, 0.39),
            (4., -1.),
            (6.2, 0.42),
            (7.2, 1.79),
            (7.69, 1.52),
            (9.5, 2.68),
            (11., 1.58),
        ],
        -6.5,
        [0x362657, 0x804068, 0x90668c, 0xff986e],
    );
    foothills(&mut scene);
    lake(&mut scene);
    scene
}
