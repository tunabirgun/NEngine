//! A tabletop kinetic display. Two quarter-circle paths meet the midpoints
//! of every tile edge, so the figure reconnects after each pass of the wave.
//! The counter-rotating rows share four fixed axles and a 120-frame cycle.
use crate::{
    mesh::Mesh,
    scene::{Camera, Interpolation, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, TAU};

const PITCH: f32 = 0.25;
const FACE: f32 = 0.117;
const PIVOT: Vec3 = vec3(-0.226, 0.805, 0.162);
const INK: u32 = 0x17222b;
const IVORY: u32 = 0xffefd1;
const SIGNAL: u32 = 0xf83f22;
const HUES: [u32; 6] = [0xed4b32, 0xffb728, 0x1267ab, 0x0d9e99, 0xe64e73, 0x354689];

fn pigment(hex: u32) -> Vec3 {
    let channel = |i: u32| (((hex >> i) & 255) as f32 / 255.).powf(2.2);
    vec3(channel(16), channel(8), channel(0))
}
fn finish(hex: u32, roughness: f32, metallic: f32) -> Material {
    Material {
        color: pigment(hex),
        roughness,
        metallic,
        ..Material::default()
    }
}
fn add<'a>(s: &'a mut Scene, name: &str, m: Mesh, p: Vec3, material: Material) -> &'a mut Object {
    let mut o = Object::new(name, m, true);
    o.transform.position = p;
    o.material = material;
    s.objects.push(o);
    s.objects.last_mut().unwrap()
}
fn stamp(m: &mut Mesh, part: Mesh, p: Vec3, q: Quat) {
    let base = m.positions.len() as u32;
    m.positions
        .extend(part.positions.into_iter().map(|v| p + q * v));
    m.triangles
        .extend(part.triangles.into_iter().map(|t| t.map(|i| i + base)));
}

fn disk(r: f32, h: f32) -> Mesh {
    let b = (r * 0.07).min(h * 0.3);
    let shape = Mesh::revolve(
        &[
            (0., 0.),
            (r - b, 0.),
            (r, b),
            (r, h - b),
            (r - 0.28 * b, h - 0.28 * b),
            (r - b, h),
            (r - 2. * b, h),
            (0., h),
        ],
        48,
        false,
    );
    let mut m = Mesh::default();
    stamp(&mut m, shape, Vec3::ZERO, Quat::from_rotation_x(FRAC_PI_2));
    m
}

// Stitch rounded rectangles from the back of the housing toward the front.
// Separate edge loops beside each bevel keep highlights off the flat faces.
fn shell(profiles: &[(Vec3, f32, f32, f32)], cap: bool) -> Mesh {
    let mut m = Mesh::default();
    const STEPS: u32 = 6;
    const N: u32 = 4 * STEPS;
    for (row, &(center, w, h, r)) in profiles.iter().enumerate() {
        for i in 0..N {
            let corner = i / STEPS;
            let angle = (corner as f32 + (i % STEPS) as f32 / (STEPS - 1) as f32) * FRAC_PI_2;
            let (sin, cos) = angle.sin_cos();
            let x = if corner == 0 || corner == 3 {
                w * 0.5 - r
            } else {
                r - w * 0.5
            };
            let y = if corner < 2 { h * 0.5 - r } else { r - h * 0.5 };
            m.positions
                .push(center + vec3(x + r * cos, y + r * sin, 0.));
            if row > 0 {
                let base = row as u32 * N;
                let a = base + i;
                let b = base + (i + 1) % N;
                m.triangles.extend([[a - N, b - N, b], [a - N, b, a]]);
            }
        }
    }
    if cap {
        let k = m.positions.len() as u32;
        m.positions
            .extend([profiles[0].0, profiles.last().unwrap().0]);
        for i in 0..N {
            let j = (i + 1) % N;
            m.triangles
                .extend([[k, j, i], [k + 1, k - N + i, k - N + j]]);
        }
    }
    m
}

fn plate(w: f32, h: f32, d: f32, r: f32, b: f32) -> Mesh {
    let section = |inset: f32, z: f32| (Vec3::Z * z, w - inset * 2., h - inset * 2., r - inset);
    let half = d * 0.5;
    shell(
        &[
            section(1.5 * b, -half),
            section(b, -half),
            section(0.22 * b, -half + 0.35 * b),
            section(0., -half + b),
            section(0., half - b),
            section(0.22 * b, half - 0.35 * b),
            section(b, half),
            section(1.5 * b, half),
        ],
        true,
    )
}

fn keyed(
    o: &mut Object,
    curve: [f32; 4],
    keys: &[(u32, f32)],
    channel: impl Fn(&mut crate::scene::Transform, f32),
) {
    o.interpolation = Interpolation::Bezier(curve);
    for &(frame, value) in keys {
        let mut pose = o.transform;
        channel(&mut pose, value);
        o.keys.insert(frame, pose);
    }
    o.transform = o.keys[&1];
}

// One mesh per moving part. Vertex colors keep both inks and the molded
// edge on the same transform, including the fractional shutter samples.
fn tile(s: &mut Scene, col: u32, row: u32) {
    let index = (col + 9 * row) as usize;
    const FIELD: [[usize; 9]; 4] = [
        [0, 0, 1, 1, 3, 3, 2, 5, 5],
        [0, 4, 4, 1, 1, 3, 3, 2, 5],
        [5, 5, 4, 0, 0, 1, 1, 3, 3],
        [2, 5, 5, 4, 0, 0, 1, 1, 3],
    ];
    let hue = FIELD[row as usize][col as usize];
    let mut m = plate(2. * FACE, 2. * FACE, 0.044, 0.018, 0.005);
    let mut colors: Vec<_> = m
        .positions
        .iter()
        .map(|p| pigment(if p.z > 0. { HUES[hue] } else { INK }).extend(1.))
        .collect();
    for front in [true, false] {
        let reversed = if front {
            [0b000111001, 0b101010010, 0b110101010, 0b101110001][row as usize]
        } else {
            [0b101010101, 0b010101010, 0b010101010, 0b101010101][row as usize]
        };
        let sign = if reversed & (1 << col) != 0 { -1. } else { 1. };
        for sx in [-1., 1.] {
            let sy = sx * sign;
            // Leave enough depth for the raised enamel to remain distinct
            // from the vane even at the far end of the display.
            let height = if front { 0.024 } else { -0.024 };
            for k in 0..=18 {
                let (sin, cos) = (FRAC_PI_2 * k as f32 / 18.).sin_cos();
                let a = m.positions.len() as u32;
                for radius in [0.087, 0.135] {
                    m.positions.push(vec3(
                        sx * (0.111 - radius * cos),
                        sy * (0.111 - radius * sin),
                        height,
                    ));
                }
                if k > 0 {
                    let mut tris = [[a - 2, a - 1, a], [a, a - 1, a + 1]];
                    if (sign > 0.) != front {
                        for t in &mut tris {
                            t.swap(0, 1);
                        }
                    }
                    m.triangles.extend(tris);
                }
            }
            let ink = if front {
                IVORY
            } else {
                [0x50e7d3, 0xffc648, 0xff6551, 0x69c6fc][(col.div_ceil(2) + row / 2) as usize % 4]
            };
            colors.resize(m.positions.len(), pigment(ink).extend(1.));
        }
    }
    let center = PIVOT + vec3((col as f32 - 4.) * PITCH, (1.5 - row as f32) * PITCH, 0.);
    let o = add(
        s,
        &format!("Vane {:02}", index + 1),
        m,
        center,
        finish(0xffffff, 0.36, 0.055),
    );
    o.vertex_colors = Some(colors.into());
    // Opposite rows turn in opposite directions. Each closing key is an
    // entire turn from its start, so the wrap continues through the detent.
    let delay = 4 * col + 2 * row;
    let start = 1 + delay;
    let back = 99 - delay;
    let angle = if row.is_multiple_of(2) { 180. } else { -180. };
    keyed(
        o,
        [0.43, 0., 0.38, 1.],
        &[
            (1, 0.),
            (start, 0.),
            (start + 22, angle),
            (back, angle),
            (back + 22, angle * 2.),
            (121, angle * 2.),
        ],
        |pose, v| pose.rotation.x = v,
    );
    // Mirror the outgoing easing on the return segment. This override
    // belongs to the key so it follows any later retiming in the editor.
    o.timing.set(back, [0.62, 0., 0.57, 1.]);
}

fn housing(s: &mut Scene) {
    let cream = finish(0xebe7d6, 0.34, 0.065);
    let black = finish(INK, 0.39, 0.17);
    let brass = finish(0xe7b965, 0.30, 0.77);
    let center = Vec3::Y * PIVOT.y;
    add(
        s,
        "Rear case",
        plate(3.016, 1.33, 0.325, 0.145, 0.057),
        center - Vec3::Z * 0.169,
        cream,
    );
    add(
        s,
        "Case gasket",
        plate(2.994, 1.306, 0.027, 0.131, 0.005),
        center + Vec3::Z * 0.004,
        black,
    );
    let outer = |d: f32, z: f32| (Vec3::Z * z, 3.02 - 2. * d, 1.334 - 2. * d, 0.145 - d);
    let inner = |d: f32, z: f32| {
        (
            vec3(PIVOT.x, 0., z),
            2.316 + 2. * d,
            1.058 + 2. * d,
            0.049 + d,
        )
    };
    let rim = shell(
        &[
            outer(0.018, 0.014),
            outer(0.004, 0.02),
            outer(0., 0.035),
            outer(0., 0.174),
            outer(0.005, 0.195),
            outer(0.016, 0.211),
            outer(0.031, 0.223),
            outer(0.05, 0.227),
            outer(0.06, 0.227),
            inner(0.056, 0.227),
            inner(0.042, 0.227),
            inner(0.021, 0.223),
            inner(0.005, 0.208),
            inner(0., 0.185),
            inner(0., 0.023),
        ],
        false,
    );
    add(s, "Ivory enamel bezel", rim, center, cream);
    let well = shell(
        &[
            inner(-0.001, 0.022),
            inner(-0.001, 0.185),
            inner(-0.004, 0.195),
            inner(-0.011, 0.197),
            inner(-0.017, 0.19),
            inner(-0.018, 0.035),
        ],
        false,
    );
    add(s, "Anodized reveal", well, center, black);
    add(
        s,
        "Backplane",
        plate(2.332, 1.094, 0.016, 0.057, 0.005),
        PIVOT.with_z(0.026),
        finish(0x0f161e, 0.74, 0.),
    );
    let mut shafts = Mesh::default();
    let mut bushings = Mesh::default();
    let axle = Quat::from_rotation_y(FRAC_PI_2);
    for row in 0..4 {
        let line = PIVOT + Vec3::Y * ((1.5 - row as f32) * PITCH);
        let rod = Mesh::revolve(
            &[(0., -1.177), (0.013, -1.177), (0.013, 1.177), (0., 1.177)],
            12,
            false,
        );
        stamp(&mut shafts, rod, line, Quat::from_rotation_z(FRAC_PI_2));
        for side in [-1., 1.] {
            stamp(
                &mut bushings,
                disk(0.029, 0.017),
                line + Vec3::X * (side * 1.129 - 0.0085),
                axle,
            );
        }
    }
    add(
        s,
        "Four axles",
        shafts,
        Vec3::ZERO,
        finish(0xdbddcf, 0.28, 0.74),
    );
    add(s, "Axle bushings", bushings, Vec3::ZERO, brass);
    let mut feet = Mesh::default();
    let mut boots = Mesh::default();
    for x in [-1.108, 1.108] {
        for z in [-0.192, 0.105] {
            let offset = vec3(x, 0., z);
            stamp(
                &mut feet,
                Mesh::revolve(
                    &[
                        (0., 0.046),
                        (0.055, 0.046),
                        (0.061, 0.054),
                        (0.091, 0.138),
                        (0.091, 0.151),
                        (0., 0.151),
                    ],
                    24,
                    false,
                ),
                offset,
                Quat::IDENTITY,
            );
            stamp(
                &mut boots,
                Mesh::revolve(
                    &[
                        (0., 0.),
                        (0.054, 0.),
                        (0.061, 0.008),
                        (0.061, 0.041),
                        (0.056, 0.048),
                        (0., 0.048),
                    ],
                    24,
                    false,
                ),
                offset,
                Quat::IDENTITY,
            );
        }
    }
    add(s, "Satin feet", feet, Vec3::ZERO, brass);
    add(s, "Rubber soles", boots, Vec3::ZERO, black);
}

fn controls(s: &mut Scene) {
    let black = finish(INK, 0.36, 0.11);
    let red = finish(SIGNAL, 0.27, 0.06);
    let brass = finish(0xf2bb69, 0.23, 0.82);
    let x = 1.218;
    let dial = vec3(x, 1.103, 0.228);
    add(s, "Dial flange", disk(0.186, 0.018), dial, black);
    add(
        s,
        "Dial trim",
        disk(0.174, 0.012),
        dial + Vec3::Z * 0.018,
        brass,
    );
    let mut marks = Mesh::default();
    for i in 0u32..=20 {
        let a = (-115. + 11.5 * i as f32).to_radians();
        let q = Quat::from_rotation_z(a);
        let major = i.is_multiple_of(5);
        let tick = plate(
            if major { 0.012 } else { 0.007 },
            if major { 0.032 } else { 0.015 },
            0.002,
            0.002,
            0.00055,
        );
        stamp(&mut marks, tick, q * (Vec3::Y * 0.214), q);
    }
    add(s, "Dial scale", marks, dial, black);
    let mut rotor = disk(0.155, 0.083);
    let mut colors = vec![pigment(0x223040).extend(1.); rotor.positions.len()];
    for i in 0..48 {
        let a = TAU * i as f32 / 48.;
        let (sin, cos) = a.sin_cos();
        let d = Mesh::revolve(&[(0.004, 0.), (0.004, 0.058)], 6, false);
        stamp(
            &mut rotor,
            d,
            vec3(0.155 * cos, 0.155 * sin, 0.009),
            Quat::from_rotation_x(FRAC_PI_2),
        );
    }
    colors.resize(rotor.positions.len(), pigment(0x43505a).extend(1.));
    stamp(
        &mut rotor,
        plate(0.018, 0.094, 0.005, 0.0089, 0.001),
        vec3(0., 0.079, 0.084),
        Quat::IDENTITY,
    );
    colors.resize(rotor.positions.len(), pigment(IVORY).extend(1.));
    stamp(
        &mut rotor,
        disk(0.024, 0.006),
        Vec3::Z * 0.083,
        Quat::IDENTITY,
    );
    colors.resize(rotor.positions.len(), pigment(SIGNAL).extend(1.));
    let knob = add(
        s,
        "Timing knob",
        rotor,
        dial + Vec3::Z * 0.031,
        finish(0xffffff, 0.3, 0.24),
    );
    knob.vertex_colors = Some(colors.into());
    keyed(
        knob,
        [0.35, 0., 0.65, 1.],
        &[(1, 99.), (61, -99.), (121, 99.)],
        |t, v| t.rotation.z = v,
    );
    add(
        s,
        "Travel slot",
        plate(0.363, 0.059, 0.011, 0.028, 0.003),
        vec3(x, 0.745, 0.228),
        black,
    );
    let slider = add(
        s,
        "Travel indicator",
        plate(0.083, 0.044, 0.029, 0.018, 0.006),
        vec3(x, 0.745, 0.244),
        red,
    );
    keyed(
        slider,
        [0.23, 0., 0.69, 1.],
        &[(1, -0.13), (61, 0.13), (121, -0.13)],
        |t, v| t.position.x += v,
    );
    let mut grille = Mesh::default();
    let vent = plate(0.029, 0.027, 0.006, 0.013, 0.001);
    for row in 0..7 {
        for col in 0..7 {
            let (u, v) = (col as f32 - 3., row as f32 - 3.);
            if u * u + v * v <= 12. {
                stamp(
                    &mut grille,
                    vent.clone(),
                    vec3(u * 0.048, v * 0.048, 0.),
                    Quat::IDENTITY,
                );
            }
        }
    }
    add(
        s,
        "Perforated grille",
        grille,
        vec3(x, 0.462, 0.227),
        finish(0x17212a, 0.63, 0.16),
    );
    let cap = vec3(1.077, 1.47, -0.081);
    let q = Quat::from_rotation_x(-FRAC_PI_2);
    let mut collar = Mesh::default();
    stamp(&mut collar, disk(0.126, 0.022), Vec3::ZERO, q);
    add(s, "Switch collar", collar, cap, black);
    let mut button = Mesh::default();
    stamp(&mut button, disk(0.101, 0.079), Vec3::ZERO, q);
    let switch = add(s, "Changeover switch", button, cap, red);
    keyed(
        switch,
        [0.48, 0., 0.28, 1.],
        &[
            (1, -0.049),
            (10, 0.),
            (54, 0.),
            (61, -0.049),
            (70, 0.),
            (114, 0.),
            (121, -0.049),
        ],
        |t, v| t.position.y += v,
    );
}

fn desk(s: &mut Scene) {
    let mut wood = Mesh::cube();
    for v in &mut wood.positions {
        *v *= vec3(4.1, 0.061, 1.53);
    }
    let walnut = Material {
        pattern: 1,
        frequency: 4.8,
        contrast: 0.42,
        ..finish(0x925236, 0.47, 0.)
    };
    add(s, "Walnut desktop", wood, vec3(0., -0.061, 0.386), walnut).smooth = false;
    let mut background = Mesh::cube();
    for v in &mut background.positions {
        *v *= vec3(12., 7., 0.05);
    }
    add(
        s,
        "Teal backdrop",
        background,
        vec3(0., 0., -2.47),
        finish(0x2b5960, 0.82, 0.),
    )
    .smooth = false;
}

pub fn relay() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.end = 120;
    s.fps = 30;
    s.shutter = 102;
    s.loop_exposure = true;
    s.soft_highlights = true;
    s.local_shadows = true;
    s.camera = Camera {
        target: vec3(0., 0.754, 0.),
        yaw: 0.269,
        pitch: 0.184,
        distance: 4.97,
        fov: 26.8,
    };
    s.ambient = 0.35;
    s.background = pigment(0x2b5960);
    s.sun = vec3(-0.55, 0.76, 0.58).normalize();
    s.energy = 3.41;
    for (position, color, power, radius) in [
        (vec3(1.73, 2.57, 1.75), 0xffe9ce, 63., 0.64),
        (vec3(-1.56, 1.91, -0.98), 0xb4efff, 84., 0.46),
    ] {
        s.lights.push(Light {
            position,
            color: pigment(color),
            power,
            radius,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    s.markers.extend([
        (1, "Day face".into()),
        (31, "Across".into()),
        (61, "Night face".into()),
        (91, "Return".into()),
    ]);
    desk(&mut s);
    housing(&mut s);
    controls(&mut s);
    for row in 0..4 {
        for col in 0..9 {
            tile(&mut s, col, row);
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_tracks_close_without_losing_a_turn() {
        let s = relay();
        s.validate().unwrap();
        let moving: Vec<_> = s.objects.iter().filter(|o| !o.keys.is_empty()).collect();
        assert_eq!(moving.len(), 39);
        for o in moving {
            assert!(matches!(o.interpolation, Interpolation::Bezier(_)));
            assert!(o.keys.len() <= 7);
            assert!(o.at(1).matrix().abs_diff_eq(o.at(121).matrix(), 1e-5));
            if o.name.starts_with("Vane ") {
                assert_eq!(o.at(61).rotation.x.abs(), 180.);
                assert_eq!(o.at(121).rotation.x.abs(), 360.);
                for f in 1..=60 {
                    let total = o.at(f).rotation.x + o.at(122 - f).rotation.x;
                    assert!((total.abs() - 360.).abs() < 1e-4);
                }
                for v in &o.mesh.positions {
                    assert!(v.y.hypot(v.z) < PITCH * 0.5 && v.x.abs() < PITCH * 0.5);
                }
            }
        }
        let report = crate::motion_check::check(&s, true).unwrap();
        assert!(report.passed(), "{}", report.text());
    }
}
