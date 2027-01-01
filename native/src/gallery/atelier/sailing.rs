//! Regatta. A six-second miniature theatre. The cutter rises over three
//! crests while a distant dinghy gains on it and falls back. A shallow
//! camera arc reveals the spacing between the painted wave boards.
use super::*;

fn sea(t: f32, layer: f32) -> Vec3 {
    let a = 3. * t + layer * 1.2;
    vec3(0.43 * a.sin(), 0.085 * a.cos(), 0.)
}
fn swell(x: f32, layer: f32) -> f32 {
    let a = x * 3.18 + layer * 1.47;
    0.132 * a.cos() + 0.041 * (2. * a + 0.8).cos()
}

fn water(s: &mut Scene) {
    let colors = [
        0x15425a, 0x126887, 0x168ba1, 0x20768c, 0x3292a2, 0x57b6bd, 0x7bc4c5,
    ];
    for (i, color) in colors.into_iter().enumerate() {
        let layer = i as f32;
        let z = 2.68 - 1.02 * layer;
        let height = -0.33 + 0.14 * layer.min(2.);
        let mut board = Mesh::default();
        let mut crest = Mesh::default();
        let mut lines = Mesh::default();
        let wave = |u: f32| {
            let x = 18. * u - 9.;
            vec3(x, height + swell(x, layer), z)
        };
        patch(&mut board, 460, 1, |u, v| wave(u) - Vec3::Y * (v * 3.6));
        patch(&mut crest, 460, 1, |u, v| {
            wave(u) + vec3(0., -0.039 * v, 0.008)
        });
        patch(&mut crest, 460, 1, |u, v| wave(u) - Vec3::Z * (v * 0.09));
        for j in 0..26 {
            let x = (j as f32 - 13.) * 0.574;
            for k in 0..3 {
                let n = k as f32;
                let y = height - 0.26 - 0.11 * n + 0.039 * (j as f32 * 3.9 + n).sin();
                let offset = 0.27 * (n * 1.6 + layer).sin();
                patch(&mut lines, 10, 1, |u, v| {
                    vec3(
                        x + offset + 0.269 * u,
                        y + 0.023 * (u * PI).sin() - 0.018 * v,
                        z + 0.01,
                    )
                });
            }
        }
        for (name, mesh, c) in [
            ("Wave", board, color),
            ("Seafoam", crest, 0xe3fff1),
            ("Glints", lines, 0x9fe8e3),
        ] {
            let o = piece(&format!("{} {:02}", name, i + 1), mesh, c, 0.57);
            animate(s, o, |t| Transform {
                position: sea(t, layer),
                ..Default::default()
            });
        }
    }
}

fn ride(t: f32, near: bool) -> Transform {
    let (x, z, layer, scale) = if near {
        (0.35 + 0.39 * t.sin(), 0.08, 2., 1.)
    } else {
        (-2.32 + 0.41 * (t + 1.25).sin(), -1.85, 4., 0.48)
    };
    let board = sea(t, layer);
    // Average the heights under the bow and stern to damp the pitching of
    // the deep keel. The topsides stay visible even on the highest crest.
    let height = |p: f32| board.y + swell(x + p * scale - board.x, layer);
    let a = height(-0.54);
    let b = height(0.54);
    Transform {
        position: vec3(x, 0.04 + 0.32 * (a + b) + 0.36 * height(0.), z),
        rotation: vec3(
            3.2 * (3. * t - 0.7).sin(),
            -8. + 3. * t.cos(),
            (0.33 * (b - a) / scale).atan().to_degrees(),
        ),
        scale: Vec3::splat(scale),
    }
}

fn cutter(s: &mut Scene, near: bool) {
    let prefix = if near { "Albatross" } else { "Minnow" };
    let mut put = |name: &str, m: Mesh, c: u32, rough: f32| {
        animate(s, piece(&format!("{prefix} {name}"), m, c, rough), |t| {
            ride(t, near)
        });
    };
    let deck = |x: f32| 0.381 + 0.065 * x * x + 0.023 * x;
    let freeboard = |scale: f32, offset: f32| {
        let mut m = Mesh::default();
        for side in [-1., 1.] {
            patch(&mut m, 54, 8, |u, v| {
                let x = 3.3 * u - 1.61;
                let w = 1. - (2. * u - 1.).powi(2);
                let depth = scale * v;
                vec3(
                    x * (1. - 0.35 * depth),
                    deck(x) - offset - depth,
                    side * (0.04 + 0.438 * w) * (1. - 0.76 * depth),
                )
            });
        }
        m
    };
    let red = if near { 0xd9412b } else { 0x153750 };
    let sand = if near { 0xffba45 } else { 0xd95938 };
    put("enamel hull", freeboard(0.98, 0.), red, 0.35);
    let mut inlay = freeboard(0.036, 0.085);
    for p in &mut inlay.positions {
        p.z *= 1.027;
    }
    put("boot stripe", inlay, 0xffedc7, 0.39);
    let mut trim = Mesh::default();
    patch(&mut trim, 54, 1, |u, v| {
        let x = 3.3 * u - 1.61;
        vec3(
            x,
            deck(x) + 0.01,
            (2. * v - 1.) * (0.052 + 0.438 * (1. - (2. * u - 1.).powi(2))),
        )
    });
    for side in [-1., 1.] {
        patch(&mut trim, 54, 1, |u, v| {
            let x = 3.3 * u - 1.61;
            vec3(
                x,
                deck(x) + 0.01 - 0.058 * v,
                side * (0.052 + 0.438 * (1. - (2. * u - 1.).powi(2))),
            )
        });
    }
    put("mahogany rail", trim, 0x753625, 0.45);
    let mut spar = Mesh::default();
    let mut wires = Mesh::default();
    let mut canvas = Mesh::default();
    let mut color = Mesh::default();
    let mut hems = Mesh::default();
    let peak = vec3(0.064, 314. / 100., 0.);
    strut(&mut spar, vec3(0.064, 0.37, 0.), peak, 0.033);
    strut(
        &mut spar,
        vec3(0.06, 0.709, 0.),
        vec3(-1.55, 0.85, 0.05),
        0.032,
    );
    strut(
        &mut wires,
        peak - Vec3::Y * 0.23,
        vec3(1.6, deck(1.6), 0.),
        0.009,
    );
    strut(
        &mut wires,
        peak - Vec3::Y * 0.09,
        vec3(-1.565, deck(-1.565), 0.),
        0.009,
    );
    for sign in [-1., 1.] {
        let port = sign > 0.;
        // Vary the belly across the chord of each sail and taper it at the head.
        let shape = |u: f32, v: f32| {
            let width = if port { 1.31 } else { 1.46 };
            let top = if port { 2.735 } else { 3.005 };
            let x = 0.063 + sign * (0.064 + width * u * (1. - 0.979 * v));
            let y = 0.769 + (top - 0.769) * v + u * (1. - v) * if port { -0.109 } else { 0.118 };
            let z = 0.028 + 0.242 * (PI * u).sin() * (1. - v) + 0.066 * (1. - v) * u;
            vec3(x, y, z)
        };
        for k in 0..10 {
            let stripe = if port {
                k == 1 || k == 2
            } else {
                k == 5 || k == 7 || k >= 9
            };
            let target = if stripe { &mut color } else { &mut canvas };
            patch(target, 24, 3, |u, v| shape(u, (k as f32 + v) * 0.1));
        }
        for v in [0.1, 0.3, 0.5, 0.7, 0.9] {
            patch(&mut hems, 24, 1, |u, w| {
                shape(u, v + 0.003 * w) + Vec3::Z * 0.003
            });
        }
        for u in [0., 0.993] {
            patch(&mut hems, 1, 16, |w, v| {
                shape(u + 0.007 * w, v) + Vec3::Z * 0.003
            });
        }
    }
    let mut flag = Mesh::default();
    patch(&mut flag, 16, 1, |u, v| {
        peak + vec3(
            -0.579 * u,
            0.029 - 0.149 * v * (1. - 0.94 * u) - u * 0.046,
            0.051 * (u * TAU).sin(),
        )
    });
    let mut rivets = Mesh::default();
    for i in -4..=4 {
        let x = i as f32 * 0.28;
        let u = (x + 1.61) / 3.3;
        let z = 0.04 + 0.438 * (1. - (2. * u - 1.).powi(2));
        stamp(
            &mut rivets,
            &oval(7),
            vec3(x, deck(x) - 0.213, z * 0.886),
            Quat::IDENTITY,
            vec3(0.044, 0.044, 0.025),
        );
    }
    put("brass bolts", rivets, 0xffc665, 0.32);
    put("pennant", flag, red, 0.47);
    put("spar and boom", spar, 0x80442a, 0.44);
    put("stays", wires, 0x1f3941, 0.6);
    put("sailcloth", canvas, 0xffefc8, 0.7);
    put("dyed panels", color, sand, 0.67);
    put("seams", hems, 0xb46c44, 0.57);
}

fn coast(s: &mut Scene) {
    let base = vec3(-5.13, 0.1, -4.46);
    let mut rocks = Mesh::default();
    let mut tower = Mesh::default();
    let mut red = Mesh::default();
    let mut iron = Mesh::default();
    for i in 0..13 {
        let u = i as f32;
        let rad = 1.35 - 0.062 * u;
        stamp(
            &mut rocks,
            &oval(6),
            base + vec3(-2.36 + 0.278 * u, -0.28, 0.36 * (u * 4.).sin()),
            Quat::from_rotation_z(0.3 * (u * 3.5).cos()),
            vec3(rad, rad * 0.89, 0.77),
        );
    }
    let station = base + Vec3::Y * 0.49;
    let band = |dst: &mut Mesh, a: f32, b: f32| {
        let r = |h: f32| 0.366 - 0.082 * h;
        stamp(
            dst,
            &lathe(&[(r(a), a), (r(b), b)]),
            station,
            Quat::IDENTITY,
            Vec3::ONE,
        );
    };
    band(&mut tower, 0., 0.63);
    band(&mut red, 0.63, 1.);
    band(&mut tower, 1., 1.4);
    band(&mut red, 1.4, 1.77);
    band(&mut tower, 1.77, 2.1);
    stamp(
        &mut iron,
        &lathe(&[(0.203, 2.02), (0.359, 2.12), (0.363, 2.19), (0.15, 2.19)]),
        station,
        Quat::IDENTITY,
        Vec3::ONE,
    );
    stamp(
        &mut red,
        &lathe(&[
            (0.25, 2.53),
            (0.315, 2.53),
            (0.326, 2.59),
            (0.033, 2.783),
            (0., 2.832),
        ]),
        station,
        Quat::IDENTITY,
        Vec3::ONE,
    );
    for i in 0..8 {
        let (sn, cs) = (i as f32 * PI / 4.).sin_cos();
        let p = station + vec3(0.213 * cs, 2.183, 0.213 * sn);
        strut(&mut iron, p, p + Vec3::Y * 0.36, 0.018);
    }
    let mut light = piece(
        "Lantern",
        lathe(&[(0.203, 2.181), (0.203, 2.589)]),
        0xffcc6b,
        0.31,
    );
    light.transform.position = station;
    light.material.emission = 2.15;
    s.objects.extend([
        piece("Bass rock", rocks, 0x46405a, 0.9),
        piece("Lime wash", tower, 0xe9ece6, 0.67),
        piece("Beacon stripes", red, 0xc23232, 0.41),
        piece("Gallery iron", iron, 0x283350, 0.45),
        light,
    ]);
}

fn sky(s: &mut Scene) {
    let mut sun = piece("Setting sun", Mesh::sphere(), 0xffd686, 0.7);
    sun.transform.scale = vec3(1.63, 1.63, 0.14);
    sun.transform.position = vec3(4.8, 2.44, -7.85);
    sun.material.emission = 1.21;
    sun.cast_shadow = false;
    s.objects.push(sun);
    for (i, (x, y, w)) in [(-4., 3.83, 2.03), (4.71, 1.73, 2.29), (2.88, 4.52, 1.66)]
        .into_iter()
        .enumerate()
    {
        let mut puff = Mesh::default();
        for k in 0..5 {
            let u = k as f32;
            stamp(
                &mut puff,
                &oval(9),
                vec3(x + (u - 2.) * 0.29 * w, y + 0.059 * (u * 1.9).cos(), -6.6),
                Quat::IDENTITY,
                vec3(0.446 * w, 0.196 + 0.246 * (u * 0.78).sin(), 0.26),
            );
        }
        let o = piece(&format!("Cirrus {}", i + 1), puff, 0xffdb95, 0.74);
        animate(s, o, |t| Transform {
            position: Vec3::X * (0.289 * (t + i as f32).sin()),
            ..Default::default()
        });
    }
    for i in 0..3 {
        let k = i as f32;
        let mut g = Mesh::default();
        for sign in [-1., 1.] {
            patch(&mut g, 16, 1, |u, v| {
                vec3(
                    sign * u * 0.37,
                    0.15 * (u * PI * 0.84).sin() - 0.067 * v * (1. - u * 0.96),
                    v * 0.113,
                )
            });
        }
        let o = piece(&format!("Cut paper gull {}", i + 1), g, 0x50354b, 0.71);
        animate(s, o, |t| Transform {
            position: vec3(
                2.72 + k * 0.68 + 0.54 * (t + 0.41 * k).cos(),
                3.57 - 0.38 * k + 0.19 * (2. * t - 0.5 * k).sin(),
                -3.6,
            ),
            rotation: Vec3::Z * (11. * (2. * t + k).cos()),
            ..Default::default()
        });
    }
}

pub fn regatta() -> Scene {
    let mut s = movie(6, 144, |t| Camera {
        target: vec3(0.098 * t.sin(), 1.215, 0.14),
        yaw: 0.06 + 0.068 * t.sin(),
        pitch: 0.13 + 0.014 * t.cos(),
        distance: 12.45 + 0.22 * t.cos(),
        fov: 25.,
    });
    s.sun = vec3(-0.66, 0.84, 0.92).normalize();
    s.energy = 3.51;
    s.ambient = 0.46;
    s.vignette = 0.183;
    s.focus = 12.4;
    s.aperture = 0.128;
    s.fog = 0.0028;
    s.background = pigment(0xff9870);
    water(&mut s);
    cutter(&mut s, true);
    cutter(&mut s, false);
    coast(&mut s);
    sky(&mut s);
    s
}
