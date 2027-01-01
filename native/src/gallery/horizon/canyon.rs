//! A 34 degree landscape view from a ledge above a meandering river.
//! Low side light separates the cap rock from the eroded sandstone below.
use super::*;
use crate::texture::Texture;
use glam::Vec2;
use std::sync::Arc;

fn sample(i: u32) -> f32 {
    let a = i.wrapping_mul(747796405).wrapping_add(2891336453);
    let b = ((a >> ((a >> 28) + 4)) ^ a).wrapping_mul(277803737);
    ((b >> 22) ^ b) as f32 / u32::MAX as f32
}

fn sandstone(color: Vec3) -> Material {
    Material {
        pattern: 2,
        frequency: 0.72,
        contrast: 0.43,
        ..finish(color, 0.86, 0.)
    }
}

fn sky(s: &mut Scene) {
    let mut backdrop = Mesh::default();
    quad(
        &mut backdrop,
        [
            vec3(-80., -4., -112.),
            vec3(80., -4., -112.),
            vec3(80., 40., -112.),
            vec3(-80., 40., -112.),
        ],
    );
    let mut tex = Texture {
        finish: None,
        width: 512,
        height: 160,
        rgba: Vec::new(),
        uv: vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y],
    };
    for j in 0..tex.height {
        for i in 0..tex.width {
            let x = i as f32 / (tex.width - 1) as f32;
            let y = j as f32 / (tex.height - 1) as f32;
            let v = ((y - 0.27) / 0.47).clamp(0., 1.);
            let haze = vec3(1., 0.804, 0.605).lerp(vec3(0.109, 0.472, 0.697), v);
            let d = (x - 0.644).powi(2) * 12. + (y - 0.579).powi(2);
            let dusk = haze.lerp(vec3(1., 0.83, 0.571), (-12. * d).exp() * 0.85);
            tex.rgba.extend((dusk * 255.).to_array().map(|v| v as u8));
            tex.rgba.push(255);
        }
    }
    let sky = add(s, "Evening sky", backdrop, lit(Vec3::ONE, 0.98), false);
    sky.texture = Some(Arc::new(tex));
    sky.cast_shadow = false;
    let mut sun = Mesh::default();
    oval(&mut sun, vec3(22.2, 20.81, -107.), vec3(4.6, 4.6, 0.21), 64);
    add(
        s,
        "Setting sun",
        sun,
        lit(vec3(1., 0.809, 0.411), 3.2),
        true,
    )
    .cast_shadow = false;
}

fn mesa(m: &mut [Mesh; 4], base: Vec3, size: Vec3, seed: u32, n: usize) {
    let phase = sample(seed) * TAU;
    let ring = |i: usize, j: usize| {
        let a = TAU * (i % n) as f32 / n as f32;
        let (sn, cs) = a.sin_cos();
        let t = j as f32 / 24.;
        let ledge = match j {
            0..=5 => 0.69 * (1. - j as f32 / 6.),
            6..=8 => 0.082,
            9..=14 => 0.,
            15..=16 => 0.048,
            17..=20 => -0.058,
            21..=23 => 0.001,
            _ => -0.033,
        };
        let grooves = (4. * a + phase).cos() * 0.088
            + (9. * a - 2. * phase).sin() * 0.065
            + (23. * a + t * 1.3 + phase).cos() * 0.032
            + 0.069 * sample(i as u32 % n as u32 + seed * 97);
        let r = (0.93 - 0.15 * t + ledge + grooves + 0.035 * sample(seed * 353 + j as u32))
            / (sn.powi(4) + cs.powi(4)).sqrt().sqrt();
        let h = t
            + 0.018 * (2. * a + phase).sin()
            + 0.011 * (7. * a + phase).cos()
            + 0.025 * (1. - t) * sample(seed * 991 + (j * n + i % n) as u32);
        base + size * vec3(cs * r, h, sn * r)
    };
    for j in 0..24 {
        let k = match j {
            0..=5 | 13 | 20 => 0,
            6 | 9 | 16 | 21 => 1,
            22 | 23 => 2,
            _ => 3,
        };
        for i in 0..n {
            quad(
                &mut m[k],
                [
                    ring(i, j),
                    ring(i, j + 1),
                    ring(i + 1, j + 1),
                    ring(i + 1, j),
                ],
            );
        }
    }
    for i in 0..n {
        let roof = &mut m[2];
        let j = roof.positions.len() as u32;
        roof.positions
            .extend([base + Vec3::Y * size.y, ring(i + 1, 24), ring(i, 24)]);
        roof.triangles.push([j, j + 1, j + 2]);
    }
}

fn towers(s: &mut Scene) {
    for far in [false, true] {
        let mut strata = std::array::from_fn(|_| Mesh::default());
        if far {
            for i in 0..13 {
                let p = vec3(i as f32 * 8. - 48., -0.8, -79. + 11. * sample(i));
                let size = vec3(4. + sample(i * 7) * 6., 5. + sample(i * 5) * 5., 6.);
                mesa(&mut strata, p, size, i + 73, 40);
            }
        } else {
            for (i, (x, z, rx, h, rz)) in [
                (-13.8, -24., 4.33, 13.6, 5.1),
                (-8.1, -21., 1.25, 10.6, 1.88),
                (-6.58, -20.4, 0.64, 8.53, 0.97),
                (-20., -17., 4.91, 9.7, 6.32),
                (16.5, -30., 4.3, 11.4, 4.9),
                (21., -28., 3.36, 8.7, 4.),
                (11.1, -26.3, 1.21, 7.85, 1.98),
                (17., -10., 4.45, 7.32, 5.7),
                (11.88, -7.6, 1.88, 5.27, 2.1),
                (-3., -54., 3.8, 9.3, 4.63),
                (2.12, -55., 1.3, 7.37, 2.8),
                (-13.2, -4.2, 3.7, 5.4, 4.62),
            ]
            .into_iter()
            .enumerate()
            {
                mesa(
                    &mut strata,
                    vec3(x, -0.6, z),
                    vec3(rx, h, rz),
                    i as u32 + 1,
                    64,
                );
            }
        }
        let labels = ["Talus", "Ochre beds", "Cap rock", "Red shale"];
        let colors = [
            vec3(0.525, 0.143, 0.051),
            vec3(0.853, 0.354, 0.133),
            vec3(0.613, 0.207, 0.076),
            vec3(0.394, 0.079, 0.034),
        ];
        for (i, m) in strata.into_iter().enumerate() {
            let belt = if far { "Far" } else { "Near" };
            let color = if far {
                colors[i].lerp(vec3(0.24, 0.146, 0.185), 0.58)
            } else {
                colors[i]
            };
            add(
                s,
                &format!("{belt} {}", labels[i]),
                m,
                sandstone(color),
                false,
            )
            .cast_shadow = !far;
        }
    }
}

fn bank(z: f32, side: f32, d: f32) -> Vec3 {
    let center = 3.9 * (z * 0.203 - 2.467).sin() + 0.86 * (z * 0.434 + 0.53).sin();
    let width = 2.54 + 0.49 * (z * 0.29).cos() + 0.16 * (1.74 * z + side).sin();
    let shelf = (0.16 + d * 0.27).min(1.09) + 0.097 * (z * 0.73 + side).sin();
    vec3(
        center + side * (width + d),
        shelf + 0.053 * (2. * z - d).sin(),
        z,
    )
}

fn channel(s: &mut Scene) {
    let mut sand = Mesh::default();
    let mut land = Mesh::default();
    let mut greens = Mesh::default();
    let mut beach = Mesh::default();
    let mut river = Mesh::default();
    let mut foam = Mesh::default();
    let mut brush = Mesh::default();
    let mut boulders = Mesh::default();
    let surface = |z: f32, t: f32| {
        let x = bank(z, -1., 0.08).lerp(bank(z, 1., 0.08), t).x;
        vec3(
            x,
            0.026 * (z * 3.36 + x * 0.44).sin() + 0.014 * (x * 2.6 - z * 5.).cos(),
            z,
        )
    };
    let mut far = -82.;
    for j in 0..260 {
        let z = 10. - 92. * (1. - (j + 1) as f32 / 260.).powf(1.39);
        for i in 0..32 {
            let a = i as f32 / 32.;
            let b = (i + 1) as f32 / 32.;
            quad(
                &mut river,
                [
                    surface(far, a),
                    surface(z, a),
                    surface(z, b),
                    surface(far, b),
                ],
            );
        }
        let f = sample(j + 317) * 0.85 + 0.073;
        let g = surface(z, f) + Vec3::Y * 0.038;
        if sample(j * 17) > 0.44 {
            block(&mut foam, g, vec3(0.041 + 0.286 * sample(j), 0.009, 0.017));
        }
        for side in [-1., 1.] {
            let edge = |z: f32, i: usize| {
                let d = [-0.35, 0., 0.52, 1.1, 2.2, 3.7, 6., 12., 62.][i];
                let mut v = bank(z, side, d);
                if i == 0 {
                    v.y = -0.17;
                }
                v
            };
            for k in 0..8 {
                let m = match k {
                    0 => &mut beach,
                    1 | 2 => &mut sand,
                    3 => &mut greens,
                    _ => &mut land,
                };
                quad(
                    m,
                    [edge(far, k), edge(z, k), edge(z, k + 1), edge(far, k + 1)],
                );
            }
            if j > 91 {
                let n = j * 201 + u32::from(side > 0.);
                let p = bank(z, side, 1.03 + 3.18 * sample(n));
                let scale = 0.058 + 0.292 * sample(n * 7);
                let dst = if sample(n * 19) < 0.3 {
                    &mut boulders
                } else {
                    &mut brush
                };
                oval(dst, p, vec3(1.63, 1.16, 1.3) * scale, 8);
            }
        }
        far = z;
    }
    for (name, m, mat, smooth) in [
        (
            "River",
            river,
            finish(vec3(0.022, 0.299, 0.321), 0.265, 0.085),
            false,
        ),
        ("Sparkles", foam, lit(vec3(0.796, 0.891, 0.74), 0.5), false),
        (
            "Wet sand",
            beach,
            finish(vec3(0.41, 0.212, 0.082), 0.44, 0.),
            false,
        ),
        (
            "Floodplain",
            sand,
            sandstone(vec3(0.912, 0.512, 0.207)),
            false,
        ),
        (
            "Riparian shelf",
            greens,
            sandstone(vec3(0.257, 0.235, 0.066)),
            false,
        ),
        (
            "Desert floor",
            land,
            sandstone(vec3(0.683, 0.292, 0.088)),
            false,
        ),
        (
            "River scrub",
            brush,
            finish(vec3(0.121, 0.165, 0.051), 0.89, 0.),
            true,
        ),
        (
            "Loose rock",
            boulders,
            sandstone(vec3(0.433, 0.125, 0.045)),
            false,
        ),
    ] {
        add(s, name, m, mat, smooth).cast_shadow = false;
    }
}

fn ledge(s: &mut Scene) {
    let mut bank = Mesh::default();
    let mut shale = Mesh::default();
    let mut shrubs = Mesh::default();
    let mut stems = Mesh::default();
    let mut blooms = Mesh::default();
    let height = |x: f32, z: f32| {
        2.10 + (x.abs() - 2.9) * 0.256 + (z.min(8.4) - 5.) * 0.353 + 0.171 * (2. * x - z).sin()
    };
    let point = |i: usize, j: usize| {
        let x = i as f32 * 0.25 - 12.;
        let z = j as f32 * 0.274 - 0.3;
        vec3(x, height(x, z), z)
    };
    for i in 0..96 {
        let a = point(i, 0);
        let b = point(i + 1, 0);
        quad(&mut bank, [a, b, b - Vec3::Y * 5., a - Vec3::Y * 5.]);
        for j in 0..61 {
            quad(
                &mut bank,
                [
                    point(i, j),
                    point(i, j + 1),
                    point(i + 1, j + 1),
                    point(i + 1, j),
                ],
            );
        }
    }
    for i in 0..168 {
        let x = 7.9 * (2. * sample(411 * i) - 1.);
        let z = 2.7 + 5.6 * sample(i + 39);
        let c = vec3(x, height(x, z), z);
        if i % 3 == 0 {
            oval(
                &mut shale,
                c,
                vec3(1.43, 0.84, 1.12) * (0.063 + sample(8 * i) * 0.373),
                8,
            );
        } else {
            for j in 0..10 {
                let a = j as f32 * 2.4 + i as f32;
                let d = vec3(a.cos(), 0., a.sin());
                let v = Vec3::Y.cross(d) * 0.032;
                let top = c + (d * 0.27 + Vec3::Y * 0.6) * (0.26 + sample(97 * i + j));
                quad(&mut shrubs, [c - v, c + v, top + v * 0.36, top - v * 0.36]);
                if i % 7 == 0 && j % 2 == 0 {
                    oval(&mut blooms, top, vec3(0.045, 0.068, 0.045), 8);
                }
            }
        }
    }
    for (x, z, h) in [
        (-5.01, 5.77, 3.71),
        (-4.36, 6.06, 1.456),
        (5.72, 5.31, 1.91),
    ] {
        let p = vec3(x, height(x, z) - 0.155, z);
        let top = p + Vec3::Y * h;
        let r = h * 0.046;
        rod(&mut stems, p, top, r, 18);
        oval(&mut stems, top, Vec3::splat(r), 16);
        for side in [-1., 1.] {
            let o = p + Vec3::Y * (h * (0.416 + 0.083 * side));
            let d = Vec3::X * side;
            let pivot = o + (Vec3::Y + d) * h * 0.095;
            let mut a = o + d * h * 0.095;
            rod(&mut stems, o, a, r * 0.784, 12);
            for j in 1..=7 {
                let (sn, cs) = (PI * 0.5 * j as f32 / 7.).sin_cos();
                let b = pivot + (d * sn - Vec3::Y * cs) * h * 0.095;
                rod(&mut stems, a, b, r * 0.784, 12);
                a = b;
            }
            let tip = a + Vec3::Y * h * (0.226 - side * 0.037);
            rod(&mut stems, a, tip, r * 0.784, 12);
            oval(&mut stems, tip, Vec3::splat(r * 0.784), 12);
            for j in 0..4 {
                let d = Quat::from_rotation_y(j as f32 * PI * 0.5) * Vec3::X;
                oval(
                    &mut blooms,
                    tip + (d * 0.41 + Vec3::Y * 0.814) * r,
                    vec3(0.215, 0.36, 0.215) * r,
                    8,
                );
            }
        }
    }
    for (name, m, mat, smooth) in [
        ("Lookout", bank, sandstone(vec3(0.41, 0.126, 0.047)), false),
        ("Scree", shale, sandstone(vec3(0.284, 0.073, 0.034)), false),
        (
            "Yucca",
            shrubs,
            finish(vec3(0.207, 0.221, 0.051), 0.83, 0.),
            false,
        ),
        (
            "Saguaros",
            stems,
            finish(vec3(0.055, 0.135, 0.069), 0.81, 0.),
            true,
        ),
        (
            "Desert blooms",
            blooms,
            finish(vec3(1., 0.421, 0.025), 0.61, 0.),
            true,
        ),
    ] {
        add(s, name, m, mat, smooth);
    }
}

pub fn bend() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 5.39, -1.8),
        pitch: 0.147,
        yaw: 0.,
        distance: 23.2,
        fov: 34.,
    };
    s.background = vec3(0.591, 0.328, 0.261);
    s.sun = vec3(0.842, 0.436, -0.38).normalize();
    s.energy = 4.16;
    s.ambient = 0.119;
    s.soft_highlights = true;
    s.vignette = 0.246;
    s.fog = 0.0043;
    s.bloom = 0.082;
    s.lights.push(light(
        vec3(48., 25., -11.),
        vec3(1., 0.466, 0.13),
        86600.,
        1.,
    ));
    sky(&mut s);
    towers(&mut s);
    channel(&mut s);
    ledge(&mut s);
    s
}
