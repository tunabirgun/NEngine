//! A quiet view down the centre aisle. The piano sits under a warm pool
//! of light between the fluted curtains and the brass fan on the back wall.
use super::*;

const DECK: f32 = 1.08;
fn lacquer() -> Material {
    finish(vec3(0.014, 0.019, 0.024), 0.174, 0.247)
}
fn gold() -> Material {
    finish(vec3(0.863, 0.452, 0.103), 0.303, 0.645)
}
fn walnut() -> Material {
    Material {
        pattern: 1,
        frequency: 1.32,
        contrast: 0.68,
        ..finish(vec3(0.182, 0.053, 0.022), 0.385, 0.)
    }
}
fn velvet() -> Material {
    finish(vec3(0.412, 0.012, 0.027), 0.91, 0.)
}
fn pearl() -> Material {
    lit(vec3(1., 0.569, 0.23), 2.34)
}

fn piano(s: &mut Scene) {
    let mut case = Mesh::default();
    let mut trim = Mesh::default();
    let mut keys = Mesh::default();
    let mut lid = Mesh::default();
    let mut plate = Mesh::default();
    let mut seat = Mesh::default();
    let profile = |t: f32| {
        let x = -1.19 + 2.91 * t;
        let front = 0.931 - 0.963 * t * t * (3. - 2. * t) + 0.162 * (TAU * t).sin()
            - 0.39 * ((t - 0.89).max(0.) / 0.11).powi(2);
        let rear = -0.927 + 0.163 * t + 0.177 * ((t - 0.78).max(0.) / 0.22).powi(2);
        (vec3(x, 1.20, front), vec3(x, 1.20, rear))
    };
    let hinged = |p: Vec3| {
        let hinge = vec3(0., 1.562, -0.92);
        hinge + Quat::from_rotation_x(-0.783) * vec3(p.x, 0., p.z + 0.92)
    };
    let plank = |m: &mut Mesh, a: Vec3, b: Vec3, c: Vec3, d: Vec3, h: f32| {
        quad(m, [a, b, c, d]);
        let dy = Vec3::Y * h;
        quad(m, [a + dy, d + dy, c + dy, b + dy]);
        quad(m, [a, d, d + dy, a + dy]);
        quad(m, [b, b + dy, c + dy, c]);
    };
    for i in 0..48 {
        let (a, b) = profile(i as f32 / 48.);
        let (d, c) = profile((i + 1) as f32 / 48.);
        plank(&mut case, a, b, c, d, 0.079);
        for (v, w) in [(a, d), (b, c)] {
            quad(&mut case, [v, v + Vec3::Y * 0.36, w + Vec3::Y * 0.36, w]);
            beam(&mut trim, v + Vec3::Y * 0.35, w + Vec3::Y * 0.35, 0.019);
            beam(&mut trim, hinged(v), hinged(w), 0.022);
        }
        plank(&mut lid, hinged(a), hinged(b), hinged(c), hinged(d), 0.054);
        if i % 4 == 0 {
            rod(
                &mut plate,
                a + Vec3::Y * 0.088,
                b + Vec3::Y * 0.088,
                0.013,
                8,
            );
        }
    }
    for t in [0., 1.] {
        let (a, b) = profile(t);
        quad(&mut case, [a, b, b + Vec3::Y * 0.36, a + Vec3::Y * 0.36]);
        let (a, b) = (hinged(a), hinged(b));
        quad(&mut lid, [a, b, b + Vec3::Y * 0.054, a + Vec3::Y * 0.054]);
        beam(&mut trim, a, b, 0.015);
    }
    let (a, _) = profile(0.19);
    rod(&mut trim, a + Vec3::Y * 0.335, hinged(a), 0.024, 12);
    block(&mut case, vec3(-1.393, 1.22, 0.), vec3(0.421, 0.131, 1.88));
    for i in 0..52 {
        let z = (i as f32 - 25.5) * 0.034;
        block(&mut keys, vec3(-1.395, 1.32, z), vec3(0.377, 0.067, 0.032));
        if !matches!(i % 7, 1 | 4) && i < 51 {
            block(
                &mut case,
                vec3(-1.317, 1.373, z + 0.017),
                vec3(0.226, 0.058, 0.017),
            );
        }
    }
    for sign in [-1., 1.] {
        block(
            &mut case,
            vec3(-1.408, 1.31, sign * 0.912),
            vec3(0.423, 0.15, 0.074),
        );
    }
    for (x, z) in [(-1.201, -0.786), (-1.201, 0.786), (1.37, -0.42)] {
        let p = vec3(x, 0., z);
        let leg = Mesh::revolve(
            &[(0.045, 0.12), (0.081, 1.), (0.123, 1.05), (0.123, 1.23)],
            8,
            false,
        );
        place(&mut case, leg, p, Quat::IDENTITY, Vec3::ONE);
        rod(
            &mut trim,
            p + Vec3::Y * 0.047,
            p + Vec3::Y * 0.219,
            0.069,
            12,
        );
        oval(&mut trim, p + Vec3::Y * 0.062, Vec3::splat(0.062), 12);
    }
    for dx in [-0.131, 0.131] {
        block(&mut case, vec3(-1.11, 0.687, dx), vec3(0.044, 1., 0.044));
    }
    block(&mut case, vec3(-1.11, 0.177, 0.), vec3(0.143, 0.122, 0.362));
    for z in [-0.074, 0., 0.074] {
        block(&mut trim, vec3(-1.241, 0.139, z), vec3(0.219, 0.041, 0.04));
    }
    let stool = vec3(-2.103, 0.774, 0.);
    place(
        &mut seat,
        Mesh::rounded_cube(),
        stool,
        Quat::IDENTITY,
        vec3(0.298, 0.09, 0.574),
    );
    for dx in [-0.228, 0.228] {
        for dz in [-0.514, 0.514] {
            let p = stool + vec3(dx, 0., dz);
            rod(&mut case, p, p - Vec3::Y * 0.774, 0.038, 10);
        }
    }
    for (name, m, mat, smooth) in [
        ("Piano case", case, lacquer(), false),
        ("Concert lid", lid, lacquer(), false),
        ("Pedals and lid trim", trim, gold(), false),
        (
            "Ivory keys",
            keys,
            finish(vec3(0.91, 0.821, 0.667), 0.312, 0.),
            false,
        ),
        ("Strings", plate, gold(), false),
        ("Piano bench", seat, velvet(), true),
    ] {
        let o = add(s, name, m, mat, smooth);
        o.transform.position = vec3(0.31, DECK, -1.894);
        o.transform.rotation.y = 21.;
    }
}

fn theatre(s: &mut Scene) {
    let mut floor = Mesh::default();
    let mut shell = Mesh::default();
    let mut panels = Mesh::default();
    let mut brass = Mesh::default();
    let mut lines = Mesh::default();
    let mut lamps = Mesh::default();
    let mut velvet_drop = Mesh::default();
    let mut stage = Mesh::default();
    block(&mut floor, vec3(0., -0.117, 0.), vec3(25., 0.23, 38.));
    block(&mut shell, vec3(0., 4.49, -5.22), vec3(21., 10., 0.324));
    block(&mut shell, vec3(0., 8.592, 0.), vec3(21., 0.27, 17.));
    block(&mut panels, vec3(0., 4.7, -4.94), vec3(11.62, 7.53, 0.223));
    block(&mut floor, vec3(0., 0.51, -2.86), vec3(16., 1.02, 6.92));
    for i in 0..27 {
        block(
            &mut stage,
            vec3(0., DECK - 0.031, 0.62 - i as f32 * 0.233),
            vec3(14.3, 0.062, 0.229),
        );
    }
    for i in 0..6 {
        let h = DECK * (6 - i) as f32 / 6.;
        let z = 0.742 + i as f32 * 0.31;
        block(
            &mut floor,
            vec3(0., h * 0.5, z),
            vec3(4.9 + i as f32 * 0.16, h, 0.313),
        );
        block(
            &mut brass,
            vec3(0., h - 0.032, z + 0.159),
            vec3(4.9 + i as f32 * 0.16, 0.045, 0.02),
        );
    }
    let emblem = vec3(0., 5.84, -4.72);
    let ray = |a: f32| vec3(a.sin(), a.cos(), 0.);
    for i in 0..56 {
        let angle = TAU * i as f32 / 56.;
        let d = ray(angle);
        let r = 1.15 + 0.538 * angle.sin().abs().powi(2);
        let delta = if i % 2 == 0 { 0.25 } else { 0. };
        let tip = emblem + d * (r + delta);
        quad(
            &mut brass,
            [
                emblem + ray(angle - 0.039) * 0.56,
                tip - Vec3::X * 0.008 * angle.cos() + Vec3::Y * 0.008 * angle.sin(),
                tip + Vec3::X * 0.008 * angle.cos() - Vec3::Y * 0.008 * angle.sin(),
                emblem + ray(angle + 0.039) * 0.56,
            ],
        );
    }
    for r in [0.423, 0.583, 0.642] {
        hoop(&mut brass, emblem, Vec3::Z, r, 0.023, 64);
    }
    oval(&mut lamps, emblem, vec3(0.404, 0.404, 0.072), 36);
    for i in 0..5 {
        let x = 6.49 - i as f32 * 0.176;
        let y = 7.86 - i as f32 * 0.163;
        let z = -0.41 - i as f32 * 0.16;
        let dst = if i % 2 == 0 { &mut brass } else { &mut lines };
        for sign in [-1., 1.] {
            let foot = vec3(sign * x, DECK, z);
            let top = vec3(sign * x, y - 1.684, z);
            let crown = vec3(sign * (x - 1.685), y, z);
            beam(dst, foot, top, 0.11);
            beam(dst, top, crown, 0.11);
            beam(dst, crown, vec3(0., y, z), 0.11);
        }
    }
    for side in [-1., 1.] {
        let c = vec3(side * 6.93, 4.12, -0.59);
        block(&mut shell, c, vec3(1.72, 8.79, 0.703));
        block(&mut panels, c + Vec3::Z * 0.432, vec3(1.397, 7.71, 0.208));
        for i in -5..=5 {
            let x = i as f32 * 0.118;
            let p = c + vec3(x, 0., 0.564);
            rod(&mut brass, p - Vec3::Y * 3.6, p + Vec3::Y * 3.6, 0.029, 10);
        }
        for i in -2_i32..=2 {
            let p = c + vec3(i as f32 * 0.156, 0., 0.761);
            let len = 1.556 - i.abs() as f32 * 0.19;
            rod(&mut lamps, p - Vec3::Y * len, p + Vec3::Y * len, 0.065, 16);
            for sign in [-1., 1.] {
                let q = p + Vec3::Y * len * sign;
                rod(&mut brass, q, q + Vec3::Y * sign * 0.185, 0.078, 12);
            }
        }
        for i in 0..22 {
            let x = side * (2.095 + i as f32 * 0.147);
            block(
                &mut brass,
                vec3(x, 4.158, -4.793),
                vec3(0.029, 6.048, 0.032),
            );
        }
        for i in 0..16 {
            let p = vec3(side * (2.87 + i as f32 * 0.216), 0.926, 0.767);
            oval(&mut lamps, p, vec3(0.053, 0.053, 0.042), 12);
        }
        let hem = |i: usize, j: usize| {
            let t = i as f32 / 152.;
            let y = j as f32 / 42.;
            let pull = (-6.2 * (y - 0.31).powi(2)).exp();
            let x = 1.914
                + 2.361 * pull
                + 0.849 * (1. - y)
                + t * (4.96 - 2.256 * pull - 0.821 * (1. - y));
            let fold = TAU * 11. * t + 0.424 * (8. * y + t * 4.).sin();
            let z = -1.588 + 0.174 * fold.sin() + 0.05 * (fold * 2.).sin() + 0.087 * pull;
            vec3(side * x, DECK + 0.02 + 6.655 * y + 0.025 * fold.sin(), z)
        };
        for i in 0..152 {
            for j in 0..42 {
                quad(
                    &mut velvet_drop,
                    [hem(i, j), hem(i + 1, j), hem(i + 1, j + 1), hem(i, j + 1)],
                );
            }
        }
        for j in [1, 13, 14] {
            for i in 0..152 {
                let front = Vec3::Z * 0.034;
                beam(&mut brass, hem(i, j) + front, hem(i + 1, j) + front, 0.037);
            }
        }
    }
    for (name, m, mat, smooth) in [
        ("Orchestra pit", floor, walnut(), false),
        ("Fly tower", shell, lacquer(), false),
        (
            "Stage boards",
            stage,
            Material {
                color: vec3(0.419, 0.159, 0.044),
                ..walnut()
            },
            false,
        ),
        (
            "Peacock panels",
            panels,
            finish(vec3(0.019, 0.109, 0.113), 0.49, 0.028),
            false,
        ),
        ("Gilded proscenium", brass, gold(), false),
        ("Cove lights", lines, pearl(), false),
        ("Pearl sconces", lamps, pearl(), true),
        ("Velvet curtains", velvet_drop, velvet(), false),
    ] {
        add(s, name, m, mat, smooth);
    }
}

fn seating(s: &mut Scene) {
    let mut velvet_seats = Mesh::default();
    let mut arms = Mesh::default();
    let mut trim = Mesh::default();
    let mut aisle = Mesh::default();
    block(&mut aisle, vec3(0., 0.017, 6.863), vec3(1.674, 0.04, 9.083));
    for sign in [-1., 1.] {
        block(
            &mut trim,
            vec3(sign * 0.72, 0.046, 6.863),
            vec3(0.035, 0.012, 9.08),
        );
        for row in 0..5 {
            for j in 0..7 {
                let x = (j as f32 * 0.772 + 1.213) * sign;
                let z = 3.92 + row as f32 * 0.957 - x * x * 0.028;
                let o = vec3(x, 0., z);
                block(
                    &mut arms,
                    o + vec3(0., 0.235, -0.17),
                    vec3(0.398, 0.47, 0.26),
                );
                block(
                    &mut velvet_seats,
                    o + vec3(0., 0.459, -0.18),
                    vec3(0.661, 0.099, 0.511),
                );
                let rim = |k: usize| {
                    let t = k as f32 / 10. - 0.5;
                    o + vec3(t * 0.686, 1.119 - t * t * 0.482, -0.244 * t * t)
                };
                for k in 0..10 {
                    let (a, b) = (rim(k), rim(k + 1));
                    let foot = |p: Vec3| vec3(p.x, 0.357, p.z - 0.055);
                    let depth = Vec3::Z * 0.113;
                    quad(&mut velvet_seats, [a, b, foot(b), foot(a)]);
                    quad(&mut velvet_seats, [a - depth, b - depth, b, a]);
                    quad(
                        &mut velvet_seats,
                        [a - depth, foot(a) - depth, foot(b) - depth, b - depth],
                    );
                    beam(&mut trim, a, b, 0.015);
                }
                for k in [0, 10] {
                    let p = rim(k);
                    block(
                        &mut arms,
                        vec3(p.x, 0.538, p.z - 0.104),
                        vec3(0.067, 0.884, 0.168),
                    );
                    block(
                        &mut trim,
                        vec3(p.x, 0.721, p.z - 0.246),
                        vec3(0.066, 0.051, 0.436),
                    );
                }
            }
        }
    }
    for (name, m, mat) in [
        ("Orchestra seats", velvet_seats, velvet()),
        ("Armrests", arms, walnut()),
        ("Seat piping", trim, gold()),
        (
            "Aisle runner",
            aisle,
            finish(vec3(0.196, 0.009, 0.013), 0.89, 0.),
        ),
    ] {
        add(s, name, m, mat, false);
    }
}

pub fn opera() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 3.19, -2.84),
        yaw: 0.,
        pitch: 0.038,
        distance: 17.18,
        fov: 36.7,
    };
    s.energy = 2.65;
    s.sun = vec3(-0.257, 0.512, 0.863).normalize();
    s.ambient = 0.114;
    s.background = vec3(0.026, 0.016, 0.021);
    s.vignette = 0.437;
    s.soft_highlights = true;
    s.bloom = 0.142;
    s.aperture = 0.084;
    s.focus = 16.14;
    let warm = vec3(1., 0.683, 0.367);
    for sign in [-1., 1.] {
        s.lights
            .push(light(vec3(sign * 4.6, 2.45, -0.239), warm, 141., 0.466));
        s.lights
            .push(light(vec3(sign * 6.24, 4., 0.973), warm, 132., 0.57));
    }
    s.lights
        .push(light(vec3(0., 4.677, -3.467), warm, 84., 0.491));
    s.lights.push(light(
        vec3(2.145, 5.117, -2.655),
        vec3(0.285, 0.563, 1.),
        236.,
        0.621,
    ));
    let key = vec3(-1.754, 6.593, 0.658);
    s.lights.push(Light {
        direction: (vec3(0., 1.09, -1.787) - key).normalize(),
        angle: 58.,
        ..light(key, vec3(1., 0.872, 0.65), 213., 0.671)
    });
    s.lights
        .push(light(vec3(-2.473, 3.859, 5.737), warm, 63., 0.414));
    theatre(&mut s);
    piano(&mut s);
    seating(&mut s);
    s
}
