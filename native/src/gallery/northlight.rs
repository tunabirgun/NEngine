//! Morning light through two arched openings. Geometry is built in metres.
//! The chair's upholstery and joinery, turned ceramics and relief print all
//! remain separate objects. No environment maps or baked shadows.
use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
    texture::Texture,
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, PI, TAU};

fn color(rgb: u32) -> Vec3 {
    let f = |shift: u32| (((rgb >> shift) & 255) as f32 / 255.).powf(2.2);
    vec3(f(16), f(8), f(0))
}
fn matte(rgb: u32) -> Material {
    Material {
        color: color(rgb),
        roughness: 0.73,
        ..Material::default()
    }
}
fn grain(rgb: u32, pattern: u32, frequency: f32, contrast: f32, roughness: f32) -> Material {
    Material {
        pattern,
        frequency,
        contrast,
        roughness,
        ..matte(rgb)
    }
}
fn oak() -> Material {
    grain(0xa96a3b, 1, 11., 0.57, 0.38)
}
fn brass() -> Material {
    Material {
        metallic: 0.85,
        roughness: 0.28,
        ..matte(0xd9a258)
    }
}

fn add<'a>(
    s: &'a mut Scene,
    name: &str,
    mut mesh: Mesh,
    material: Material,
    smooth: bool,
) -> &'a mut Object {
    let (lo, hi) = mesh.positions.iter().fold(
        (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
        |(lo, hi), &v| (lo.min(v), hi.max(v)),
    );
    let center = (lo + hi) * 0.5;
    for p in &mut mesh.positions {
        *p -= center;
    }
    let mut o = Object::new(name, mesh, smooth);
    o.transform.position = center;
    o.material = material;
    s.objects.push(o);
    s.objects.last_mut().unwrap()
}

fn arrange(objects: &mut [Object], center: Vec3, yaw: f32) {
    for o in objects {
        o.transform.position = center + Quat::from_rotation_y(yaw) * o.transform.position;
        o.transform.rotation.y = yaw.to_degrees();
    }
}

fn join(dst: &mut Mesh, mesh: Mesh, p: Vec3, q: Quat, scale: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions
        .extend(mesh.positions.into_iter().map(|v| p + q * (v * scale)));
    dst.triangles
        .extend(mesh.triangles.into_iter().map(|t| t.map(|i| i + base)));
}

fn block(m: &mut Mesh, center: Vec3, size: Vec3) {
    join(m, Mesh::cube(), center, Quat::IDENTITY, size * 0.5);
}
fn slab(s: &mut Scene, name: &str, p: Vec3, size: Vec3, mat: Material) {
    let mut m = Mesh::default();
    block(&mut m, p, size);
    add(s, name, m, mat, false);
}
fn quad(m: &mut Mesh, corners: [Vec3; 4]) {
    let i = m.positions.len() as u32;
    m.positions.extend(corners);
    m.triangles.extend([[i, i + 1, i + 2], [i, i + 2, i + 3]]);
}
fn lathe(p: Vec3, profile: &[(f32, f32)], n: u32) -> Mesh {
    let mut m = Mesh::revolve(profile, n, false);
    for v in &mut m.positions {
        *v += p;
    }
    m
}

fn rod(m: &mut Mesh, a: Vec3, b: Vec3, r: f32, n: u32) {
    let h = (b - a).length();
    let profile = [(0., 0.), (r, 0.), (r, h), (0., h)];
    join(
        m,
        Mesh::revolve(&profile, n, false),
        a,
        Quat::from_rotation_arc(Vec3::Y, (b - a) / h),
        Vec3::ONE,
    );
}

// Sweep elliptical sections down an open centerline. Parallel transport
// keeps the profile from twisting through the bends in the oak armrests.
fn sweep(
    m: &mut Mesh,
    points: &[Vec3],
    mut side: Vec3,
    n: u32,
    section: impl Fn(f32) -> (f32, f32),
) {
    let first = m.positions.len() as u32;
    let last = points.len() - 1;
    for (i, &p) in points.iter().enumerate() {
        let dir = (points[(i + 1).min(last)] - points[i.saturating_sub(1)]).normalize();
        side = (side - dir * dir.dot(side)).normalize();
        let up = dir.cross(side);
        let (w, h) = section(i as f32 / last as f32);
        for k in 0..n {
            let (s, c) = (TAU * k as f32 / n as f32).sin_cos();
            m.positions.push(p + side * (w * c) + up * (h * s));
        }
        if i > 0 {
            let row = first + i as u32 * n;
            for j in 0..n {
                let a = row + j;
                let b = row + (j + 1) % n;
                m.triangles.extend([[a - n, b - n, b], [a - n, b, a]]);
            }
        }
    }
    let end = first + last as u32 * n;
    for i in 1..n - 1 {
        m.triangles.extend([
            [first, first + i + 1, first + i],
            [end, end + i, end + i + 1],
        ]);
    }
}

fn architecture(s: &mut Scene) {
    let plaster = grain(0xeddfca, 2, 3.7, 0.115, 0.91);
    slab(
        s,
        "Limewash",
        vec3(0., 1.69, -1.01),
        vec3(9., 3.5, 0.16),
        plaster,
    );
    slab(
        s,
        "Skirting",
        vec3(0., 0.049, -0.915),
        vec3(7., 0.098, 0.026),
        matte(0xe4d2b5),
    );
    slab(
        s,
        "Skirting cap",
        vec3(0., 0.101, -0.913),
        vec3(7., 0.006, 0.034),
        matte(0xd1bd9f),
    );
    let x = -1.47;
    let mut wall = Mesh::default();
    let mut bars = Mesh::default();
    for (lo, hi) in [(-1.05, -0.69), (0.75, 0.96), (2.4, 4.0)] {
        block(
            &mut wall,
            vec3(x, 1.7, (lo + hi) * 0.5),
            vec3(0.12, 3.4, hi - lo),
        );
    }
    for z in [0.03, 1.68] {
        let radius = 0.72;
        let arch = |i: u32| {
            let (sin, cos) = (PI * i as f32 / 40.).sin_cos();
            vec3(x + 0.06, 1.66 + sin * radius, z - cos * radius)
        };
        let thickness = Vec3::X * 0.12;
        for i in 0..40 {
            let a = arch(i);
            let b = arch(i + 1);
            quad(&mut wall, [a, a.with_y(3.4), b.with_y(3.4), b]);
            quad(&mut wall, [a, b, b - thickness, a - thickness]);
            quad(
                &mut wall,
                [
                    b - thickness,
                    b.with_y(3.4) - thickness,
                    a.with_y(3.4) - thickness,
                    a - thickness,
                ],
            );
        }
        block(&mut wall, vec3(x, 0.093, z), vec3(0.12, 0.186, 1.44));
        block(
            &mut wall,
            vec3(x + 0.019, 0.197, z),
            vec3(0.16, 0.022, 1.44),
        );
        block(&mut bars, vec3(x, 1.65, z), vec3(0.05, 0.054, 1.44));
        block(&mut bars, vec3(x, 1.291, z), vec3(0.045, 2.166, 0.039));
    }
    add(s, "Arched loggia", wall, plaster, false);
    add(s, "Window muntins", bars, matte(0x605342), false);
    slab(
        s,
        "Shadow gaps",
        vec3(0., -0.043, 0.9),
        vec3(7., 0.02, 4.),
        matte(0x493425),
    );
    let mut boards = [Mesh::default(), Mesh::default(), Mesh::default()];
    for i in 0..16 {
        let z = -0.826 + i as f32 * 0.208;
        let cut = -1.56 + ((i * 7) % 13) as f32 * 0.255;
        for (k, (lo, hi)) in [(-3.4, cut), (cut, 3.4)].into_iter().enumerate() {
            block(
                &mut boards[(i + k) % 3],
                vec3((lo + hi) * 0.5, -0.017, z),
                vec3(hi - lo - 0.0015, 0.034, 0.2065),
            );
        }
    }
    for (i, m) in boards.into_iter().enumerate() {
        add(
            s,
            &format!("Oak boards {}", i + 1),
            m,
            grain(
                [0xba8456, 0xc48d5d, 0xc59669][i],
                1,
                7.8 + i as f32,
                0.48,
                0.47,
            ),
            false,
        );
    }
}

const RUG: f32 = 0.013;

// A single repeat of a woven diamond. Alternate warp and weft at each
// crossing, darkening the edge of the upper yarn and the two accent rows.
fn weave(m: &Mesh) -> Texture {
    let mut rgba = Vec::with_capacity(128 * 128 * 4);
    for y in 0..128_i32 {
        for x in 0..128_i32 {
            let (i, j) = (x / 4, y / 4);
            let d = (i - 16).abs() + (j - 16).abs();
            let strand = if (i + j) % 2 == 0 { x % 4 } else { y % 4 };
            let edge = if strand == 0 || strand == 3 { 14 } else { 0 };
            let line = match d {
                14 | 18 => 31,
                15 | 17 => 14,
                _ => 0,
            };
            let c = (255 - edge - line - (x * 17 + y * 7) % 9) as u8;
            rgba.extend([c, c, c, 255]);
        }
    }
    let uv = m
        .positions
        .iter()
        .map(|v| glam::vec2(v.x, v.z) / 0.31)
        .collect();
    Texture {
        finish: None,
        width: 128,
        height: 128,
        rgba,
        uv,
    }
}

fn carpet(s: &mut Scene) {
    let begin = s.objects.len();
    slab(
        s,
        "Flatweave",
        vec3(0., RUG * 0.5, 0.),
        vec3(1.98, RUG, 1.39),
        grain(0xf6e3bf, 4, 7.8, 0.59, 0.96),
    );
    let rug = &mut s.objects[begin];
    rug.texture = Some(weave(&rug.mesh).into());
    let mut selvedge = Mesh::default();
    let mut fringe = Mesh::default();
    for side in [-1., 1.] {
        for (inset, width) in [
            (0.029, 0.008),
            (0.048, 0.004),
            (0.09, 0.026),
            (0.132, 0.005),
        ] {
            block(
                &mut selvedge,
                vec3(side * (0.99 - inset), RUG, 0.),
                vec3(width, 0.001, 1.389),
            );
        }
        for k in 0..127 {
            let z = k as f32 * 0.0109 - 0.687;
            let j = (k as f32 * 13.73).sin();
            let end = vec3(side * (1.044 + j * 0.006), 0.0025, z + j * 0.006);
            rod(&mut fringe, vec3(0.989 * side, 0.007, z), end, 0.0026, 5);
        }
    }
    add(
        s,
        "Woven indigo border",
        selvedge,
        grain(0x374952, 4, 9., 0.61, 0.8),
        false,
    );
    add(s, "Knotted warp", fringe, matte(0xdfcbaa), true);
    arrange(&mut s.objects[begin..], vec3(-0.03, 0., 0.24), 0.075);
}

// A continuous stitched envelope. Inset rings give the panels a shallow
// crown. The back wraps forward at either side and pulls in at each button.
fn cushion(s: &mut Scene, back: bool) {
    let (name, h, p, q) = if back {
        (
            "Back",
            vec3(0.353, 0.297, 0.082),
            vec3(0., 0.669, -0.33),
            Quat::from_rotation_x(-0.285),
        )
    } else {
        (
            "Seat",
            vec3(0.348, 0.326, 0.083),
            vec3(0., 0.347, 0.041),
            Quat::from_rotation_x(-FRAC_PI_2 - 0.103),
        )
    };
    let tuft = |x: f32, y: f32| {
        let x = x - (x / 0.172).round().clamp(-1., 1.) * 0.172;
        0.021 * (-(x * x + (y - 0.046).powi(2)) * 575.).exp()
    };
    let shape = |mut v: Vec3| {
        if back {
            v.z += 0.057 * (v.x / h.x).powi(2);
            v.x *= 1. + 0.054 * v.y / h.y;
            if v.z > 0. {
                v.z -= tuft(v.x, v.y);
            }
        } else {
            v.z -= 0.008 * (1. - (v.x / h.x).powi(2)) * (1. - (v.y / h.y).powi(2));
        }
        p + q * v
    };
    // The ray from the center through each sample meets a soft rectangle.
    let samples = 96;
    let contour = |i: u32| {
        let (y, x) = (TAU * i as f32 / samples as f32).sin_cos();
        vec3(x * h.x, y * h.y, 0.) / (x.powi(6) + y.powi(6)).powf(1. / 6.)
    };
    let mut envelope = Mesh::default();
    let mut profile = vec![
        (0.2, -0.96),
        (0.65, -0.94),
        (0.83, -0.91),
        (0.91, -0.86),
        (0.956, -0.77),
        (0.988, -0.58),
        (1., -0.25),
        (1., 0.27),
        (0.992, 0.52),
        (0.963, 0.72),
        (0.919, 0.85),
        (0.87, 0.91),
    ];
    for j in (1..=17).rev() {
        let r = j as f32 * 0.048;
        profile.push((r, 1.07 - 0.205 * r * r));
    }
    for (i, (radius, z)) in profile.iter().copied().enumerate() {
        for k in 0..samples {
            envelope
                .positions
                .push(shape(contour(k) * radius + Vec3::Z * z * h.z));
            if i > 0 {
                let a = i as u32 * samples + k;
                let b = i as u32 * samples + (k + 1) % samples;
                envelope
                    .triangles
                    .extend([[a - samples, b - samples, b], [a - samples, b, a]]);
            }
        }
    }
    let first = envelope.positions.len() as u32;
    envelope.positions.extend([
        shape(Vec3::Z * (-0.96 * h.z)),
        shape(Vec3::Z * (1.07 * h.z)),
    ]);
    for k in 0..samples {
        let j = (k + 1) % samples;
        let last = first - samples;
        envelope
            .triangles
            .extend([[first, j, k], [first + 1, last + k, last + j]]);
    }
    let fabric = grain(0xc65332, 4, 11., 0.64, 0.82);
    add(s, &format!("{name} upholstery"), envelope, fabric, true);
    let mut seams = Mesh::default();
    for z in [-0.25, 0.27] {
        let path: Vec<_> = (0..=samples)
            .map(|k| shape(contour(k % samples) * 1.002 + Vec3::Z * z * h.z))
            .collect();
        sweep(&mut seams, &path, q * Vec3::Z, 7, |_| (0.003, 0.003));
    }
    add(s, &format!("{name} piping"), seams, matte(0x91371f), true);
    if back {
        let mut buttons = Mesh::default();
        for x in [-0.172, 0., 0.172] {
            let pos = shape(vec3(x, 0.046, h.z * (1.09 - 0.2 * (x / h.x).powi(2))));
            join(
                &mut buttons,
                Mesh::revolve(
                    &[
                        (0., -0.005),
                        (0.012, -0.003),
                        (0.012, 0.003),
                        (0.009, 0.005),
                        (0., 0.006),
                    ],
                    20,
                    false,
                ),
                pos,
                q * Quat::from_rotation_x(FRAC_PI_2),
                Vec3::ONE,
            );
        }
        add(s, "Covered buttons", buttons, matte(0xa23924), true);
    }
}
fn chair(s: &mut Scene) {
    let begin = s.objects.len();
    cushion(s, false);
    cushion(s, true);
    let mut pins = Mesh::default();
    let mut frame = Mesh::default();
    let mut arms = Mesh::default();
    for side in [-1., 1.] {
        let x = side * 0.391;
        // The right rear foot rests on the floor beyond the rug.
        let rear = if side > 0. { -RUG } else { 0. };
        for (foot, head) in [
            (vec3(x * 1.071, 0., 0.326), vec3(x, 0.568, 0.226)),
            (vec3(x * 1.071, rear, -0.404), vec3(x, 0.602, -0.164)),
        ] {
            let path = [0., 0.01, 0.2, 0.6, 0.96, 1.].map(|t| foot.lerp(head, t));
            sweep(&mut frame, &path, Vec3::X, 16, |t| {
                (0.019 + t * 0.009, 0.021 + t * 0.011)
            });
            let at = foot.lerp(head, 0.465);
            rod(&mut pins, at, at + Vec3::X * 0.026 * side, 0.009, 16);
        }
        let rail: Vec<_> = (0..=24)
            .map(|i| {
                let t = i as f32 / 24.;
                vec3(
                    x,
                    0.281 - 0.079 * t + 0.026 * (PI * t).sin(),
                    0.339 - 0.70 * t,
                )
            })
            .collect();
        sweep(&mut frame, &rail, Vec3::X, 14, |t| {
            (0.023, 0.032 + 0.015 * (PI * t).sin())
        });
        let arm: Vec<_> = (0..=36)
            .map(|i| {
                let t = i as f32 / 36.;
                vec3(
                    x + side * 0.023 * (t * PI).sin(),
                    0.568 + 0.107 * t * t - 0.012 * (-80. * t * t).exp(),
                    0.333 - 0.676 * t,
                )
            })
            .collect();
        sweep(&mut arms, &arm, Vec3::X, 18, |t| {
            let cap = (1. - ((t - 0.5).abs() * 2.).powi(18) * 0.92).sqrt();
            (cap * (0.041 + 0.014 * (t * PI * 1.4).sin()), cap * 0.023)
        });
        rod(
            &mut frame,
            vec3(x, 0.652, -0.303),
            vec3(x * 0.77, 0.652, -0.303),
            0.019,
            16,
        );
        rod(
            &mut pins,
            vec3(x, 0.652, -0.303),
            vec3(x + 0.033 * side, 0.652, -0.303),
            0.009,
            16,
        );
    }
    for (z, y) in [(0.259, 0.273), (-0.223, 0.222)] {
        rod(&mut frame, vec3(-0.396, y, z), vec3(0.396, y, z), 0.026, 20);
    }
    add(s, "Splayed oak frame", frame, oak(), true);
    add(s, "Sculpted armrests", arms, oak(), true);
    add(s, "Brass pegs", pins, brass(), true);
    arrange(&mut s.objects[begin..], vec3(-0.295, RUG, 0.038), 0.605);
}

fn lamp(s: &mut Scene) {
    let begin = s.objects.len();
    let base = lathe(
        Vec3::ZERO,
        &[
            (0., 0.),
            (0.157, 0.),
            (0.162, 0.005),
            (0.162, 0.024),
            (0.159, 0.028),
            (0.126, 0.034),
            (0.046, 0.037),
            (0.034, 0.053),
            (0., 0.053),
        ],
        64,
    );
    add(
        s,
        "Lamp foot",
        base,
        grain(0x252623, 2, 9., 0.45, 0.36),
        true,
    );
    let stem = lathe(
        Vec3::ZERO,
        &[
            (0., 0.032),
            (0.021, 0.032),
            (0.021, 0.075),
            (0.011, 0.08),
            (0.011, 1.149),
            (0.024, 1.151),
            (0.024, 1.184),
            (0., 1.184),
        ],
        28,
    );
    add(s, "Lamp stem", stem, brass(), true);
    let mut shade = Mesh::default();
    let mut rings = Mesh::default();
    let rib = |i: u32, top: bool| {
        let (sin, cos) = (TAU * (i % 128) as f32 / 128.).sin_cos();
        let radius =
            if top { 0.121 } else { 0.239 } + if i.is_multiple_of(2) { 0.007 } else { -0.007 };
        vec3(radius * cos, if top { 1.461 } else { 1.176 }, radius * sin)
    };
    for i in 0..128 {
        quad(
            &mut shade,
            [
                rib(i, false),
                rib(i, true),
                rib(i + 1, true),
                rib(i + 1, false),
            ],
        );
    }
    for (r, y) in [(0.239, 1.176), (0.121, 1.461)] {
        let band = Mesh::revolve(
            &[
                (r - 0.008, y - 0.004),
                (r + 0.008, y - 0.004),
                (r + 0.008, y + 0.004),
                (r - 0.008, y + 0.004),
            ],
            96,
            true,
        );
        join(&mut rings, band, Vec3::ZERO, Quat::IDENTITY, Vec3::ONE);
    }
    for i in 0..3 {
        let (sin, cos) = (TAU * i as f32 / 3.).sin_cos();
        rod(
            &mut rings,
            Vec3::Y * 1.168,
            vec3(cos * 0.239, 1.176, sin * 0.239),
            0.002,
            8,
        );
    }
    let paper = Material {
        emission: 0.31,
        ..matte(0xffdfa6)
    };
    add(s, "Pleated parchment", shade, paper, false).cast_shadow = false;
    add(s, "Shade hoops", rings, brass(), true).cast_shadow = false;
    let p = vec3(-1.064, 0., -0.576);
    arrange(&mut s.objects[begin..], p, 0.);
    let mut light = Light::new(p, false, 1.);
    light.position = p + Vec3::Y * 1.275;
    light.power = 2.15;
    light.radius = 0.081;
    light.color = vec3(1., 0.57, 0.24);
    s.lights.push(light);
}

fn book(s: &mut Scene, name: &str, p: Vec3, size: Vec3, yaw: f32, rgb: u32) {
    let first = s.objects.len();
    let (x, y, z) = (size.x, size.y, size.z);
    let mut cover = Mesh::default();
    for level in [0.002, y - 0.002] {
        block(&mut cover, Vec3::Y * level, vec3(x, 0.004, z));
    }
    block(
        &mut cover,
        vec3(0., 0.5 * y, z * 0.5 - 0.002),
        vec3(x, y - 0.008, 0.004),
    );
    add(
        s,
        &format!("{name} binding"),
        cover,
        grain(rgb, 4, 10., 0.45, 0.72),
        false,
    );
    slab(
        s,
        &format!("{name} pages"),
        vec3(0., y * 0.5, 0.),
        vec3(x - 0.009, y - 0.008, z - 0.009),
        matte(0xe8d6b5),
    );
    let mut foil = Mesh::default();
    for sign in [-1., 1.] {
        for k in [0.035, 0.064] {
            block(
                &mut foil,
                vec3(sign * x * (0.5 - k), 0.5 * y, 0.5 * z),
                vec3(0.0023, y - 0.007, 0.0007),
            );
        }
    }
    add(s, &format!("{name} tooling"), foil, brass(), false);
    arrange(&mut s.objects[first..], p, yaw);
}

fn table(s: &mut Scene) {
    let p = vec3(0.573, RUG, 0.188);
    let drum = lathe(
        p,
        &[
            (0., 0.),
            (0.178, 0.),
            (0.178, 0.012),
            (0.163, 0.019),
            (0.148, 0.031),
            (0.119, 0.081),
            (0.087, 0.181),
            (0.076, 0.27),
            (0.076, 0.343),
            (0.084, 0.389),
            (0.116, 0.413),
            (0., 0.413),
        ],
        72,
    );
    add(
        s,
        "Turned pedestal",
        drum,
        grain(0x593426, 1, 9., 0.47, 0.41),
        true,
    );
    let neck = lathe(
        p,
        &[
            (0., 0.411),
            (0.147, 0.411),
            (0.153, 0.419),
            (0.153, 0.426),
            (0., 0.426),
        ],
        72,
    );
    add(s, "Pedestal collar", neck, brass(), true);
    let disc = lathe(
        p,
        &[
            (0., 0.426),
            (0.27, 0.426),
            (0.293, 0.434),
            (0.30, 0.443),
            (0.30, 0.46),
            (0.298, 0.465),
            (0.293, 0.468),
            (0., 0.468),
        ],
        96,
    );
    add(
        s,
        "Travertine top",
        disc,
        grain(0xf0dbc4, 2, 5.4, 0.53, 0.34),
        true,
    );
    let top = p + Vec3::Y * 0.468;
    book(
        s,
        "Folio",
        top + vec3(-0.091, 0., 0.),
        vec3(0.222, 0.036, 0.287),
        -0.19,
        0x274851,
    );
    book(
        s,
        "Field notes",
        top + vec3(-0.085, 0.036, -0.025),
        vec3(0.161, 0.024, 0.21),
        0.16,
        0xc58949,
    );
    let glaze = Material {
        roughness: 0.18,
        ..matte(0x235456)
    };
    let cup = top + vec3(0.139, 0., 0.075);
    let saucer = lathe(
        cup,
        &[
            (0., 0.),
            (0.05, 0.),
            (0.074, 0.007),
            (0.079, 0.013),
            (0.077, 0.015),
            (0.073, 0.014),
            (0.049, 0.006),
            (0., 0.006),
        ],
        56,
    );
    add(s, "Celadon saucer", saucer, glaze, true);
    let mut mug = lathe(
        cup,
        &[
            (0., 0.006),
            (0.029, 0.006),
            (0.032, 0.01),
            (0.033, 0.015),
            (0.044, 0.029),
            (0.049, 0.05),
            (0.048, 0.085),
            (0.047, 0.088),
            (0.044, 0.088),
            (0.043, 0.086),
            (0.042, 0.044),
            (0.037, 0.031),
            (0., 0.018),
        ],
        52,
    );
    let handle: Vec<_> = (0..=24)
        .map(|i| {
            let (sin, cos) = (-1.89 + 3.76 * i as f32 / 24.).sin_cos();
            cup + vec3(0.048 + 0.029 * cos, 0.052 + 0.021 * sin, 0.)
        })
        .collect();
    sweep(&mut mug, &handle, Vec3::Z, 10, |_| (0.0055, 0.0045));
    add(s, "Celadon cup", mug, glaze, true);
    add(
        s,
        "Coffee",
        lathe(cup, &[(0., 0.076), (0.043, 0.076)], 48),
        Material {
            roughness: 0.13,
            ..matte(0x32150a)
        },
        false,
    );
}

fn picture(s: &mut Scene) {
    let p = vec3(0.47, 1.153, -0.925);
    let mut frame = Mesh::default();
    for side in [-1., 1.] {
        block(
            &mut frame,
            p + vec3(0.307 * side, 0., 0.022),
            vec3(0.017, 0.828, 0.043),
        );
        block(
            &mut frame,
            p + vec3(0., 0.4055 * side, 0.022),
            vec3(0.597, 0.017, 0.043),
        );
    }
    add(
        s,
        "Print frame",
        frame,
        grain(0x78452a, 1, 8., 0.46, 0.45),
        false,
    );
    slab(
        s,
        "Window mat",
        p + Vec3::Z * 0.012,
        vec3(0.6, 0.8, 0.024),
        matte(0xfff3d9),
    );
    slab(
        s,
        "Cotton rag paper",
        p + Vec3::Z * 0.025,
        vec3(0.479, 0.666, 0.0012),
        matte(0xe8cea1),
    );
    let mut disc = Mesh::default();
    join(
        &mut disc,
        Mesh::revolve(&[(0., 0.), (0.102, 0.)], 64, false),
        p + vec3(0.051, 0.132, 0.0263),
        Quat::from_rotation_x(FRAC_PI_2),
        Vec3::ONE,
    );
    add(s, "Print – ochre sun", disc, matte(0xd64b27), false);
    for (i, (name, rgb)) in [
        ("Headland", 0x405c58),
        ("Sound", 0x103041),
        ("Sand", 0xd68346),
    ]
    .into_iter()
    .enumerate()
    {
        let top = |k: u32| {
            let u = k as f32 / 56.;
            let y = match i {
                0 => 0.053 + 0.104 * (3.9 * u + 0.61).cos() - 0.065 * u,
                1 => -0.103 - 0.077 * (4.2 * u - 0.82).cos(),
                _ => -0.254 + 0.049 * (4. * u - 1.35).cos(),
            };
            p + vec3(0.478 * (u - 0.5), y, 0.027 + i as f32 * 0.0006)
        };
        let mut layer = Mesh::default();
        for k in 0..56 {
            let (a, b) = (top(k), top(k + 1));
            quad(
                &mut layer,
                [a.with_y(p.y - 0.332), b.with_y(p.y - 0.332), b, a],
            );
        }
        add(s, &format!("Print – {name}"), layer, matte(rgb), false);
    }
}

fn cabinet(s: &mut Scene) {
    let wood = grain(0xa96a3d, 1, 8.5, 0.52, 0.41);
    let x = 1.35;
    let z = -0.684;
    slab(
        s,
        "Credenza case",
        vec3(x, 0.291, z),
        vec3(1.41, 0.333, 0.397),
        grain(0x653619, 1, 9., 0.4, 0.46),
    );
    slab(
        s,
        "Credenza top",
        vec3(x, 0.473, z),
        vec3(1.434, 0.031, 0.438),
        wood,
    );
    slab(
        s,
        "Credenza base",
        vec3(x, 0.113, z),
        vec3(1.417, 0.025, 0.426),
        wood,
    );
    let mut feet = Mesh::default();
    for x in [0.711, 1.989] {
        for z in [-0.538, -0.831] {
            rod(&mut feet, vec3(x, 0., z), vec3(x, 0.107, z), 0.019, 12);
        }
    }
    add(s, "Credenza feet", feet, brass(), true);
    let mut doors = Mesh::default();
    for i in 0..76 {
        let a = vec3(0.663 + i as f32 * 0.0183, 0.126, z + 0.198);
        rod(&mut doors, a, a + Vec3::Y * 0.33, 0.00885, 10);
    }
    add(s, "Reeded oak doors", doors, wood, true);
    book(
        s,
        "Atlas",
        vec3(0.87, 0.4885, z),
        vec3(0.264, 0.04, 0.248),
        0.072,
        0x9a432d,
    );
    book(
        s,
        "Catalogue",
        vec3(0.88, 0.5285, z),
        vec3(0.229, 0.032, 0.241),
        -0.086,
        0xc4a77c,
    );
}

fn foliage(s: &mut Scene) {
    let p = vec3(1.201, 0.4885, -0.691);
    let pot = lathe(
        p,
        &[
            (0., 0.),
            (0.068, 0.),
            (0.081, 0.006),
            (0.094, 0.025),
            (0.128, 0.081),
            (0.132, 0.137),
            (0.122, 0.175),
            (0.099, 0.204),
            (0.062, 0.223),
            (0.047, 0.237),
            (0.048, 0.281),
            (0.041, 0.283),
            (0.036, 0.279),
            (0.037, 0.22),
            (0., 0.13),
        ],
        64,
    );
    add(
        s,
        "Stoneware bottle",
        pot,
        grain(0xe6c090, 4, 15., 0.62, 0.42),
        true,
    );
    let mut twigs = Mesh::default();
    let mut leaves = [Mesh::default(), Mesh::default(), Mesh::default()];
    for (i, offset) in [
        vec3(-0.247, 0.792, 0.023),
        vec3(-0.105, 0.968, -0.046),
        vec3(0.184, 0.927, -0.039),
        vec3(0.263, 0.793, 0.143),
        vec3(0.145, 0.723, 0.219),
    ]
    .into_iter()
    .enumerate()
    {
        let stem = |t: f32| {
            p + Vec3::Y * (0.218 + (offset.y - 0.218) * t)
                + vec3(offset.x * t * t, 0., offset.z * t)
                + Vec3::X * (0.012 * (t * 8. + i as f32).sin())
        };
        let path: Vec<_> = (0..=13).map(|j| stem(j as f32 / 13.)).collect();
        sweep(&mut twigs, &path, Vec3::Z, 7, |t| {
            let r = 0.004 - 0.0028 * t;
            (r, r)
        });
        for j in 0..9 {
            let t = 0.18 + 0.10 * j as f32;
            let root = stem(t);
            let (si, co) = (i as f32 * 1.35 + j as f32 * 2.4).sin_cos();
            let end = root + vec3(co * 0.095, 0.042 + si * 0.023, si * 0.074);
            rod(&mut twigs, root, end, 0.0014, 6);
            for k in 0..4 {
                let (sin, cos) = (i as f32 * 1.35 + j as f32 * 2.4 + k as f32 * 2.97).sin_cos();
                let a = root.lerp(end, 0.41 + k as f32 * 0.195);
                let v = vec3(cos * 0.081, 0.036 + co * 0.042, sin * 0.069);
                let axis = v.cross(Vec3::Y).normalize() + Vec3::Y * (0.79 * si + 0.38 * cos);
                let leaf = &mut leaves[(i + j + k) % 3];
                let row = leaf.positions.len() as u32;
                for l in 0..=6 {
                    let f = l as f32 / 6.;
                    let width = 0.00045 + 0.022 * (PI * f).sin();
                    let mid = a + v * f + Vec3::Y * (f * (1. - f) * 0.055);
                    leaf.positions.extend([
                        mid - axis * width,
                        mid - Vec3::Y * width * 0.31,
                        mid + axis * width,
                    ]);
                    if l > 0 {
                        for m in 0..2 {
                            let a = row + l * 3 + m;
                            leaf.triangles
                                .extend([[a - 3, a - 2, a], [a, a - 2, a + 1]]);
                        }
                    }
                }
            }
        }
    }
    add(s, "Olive branches", twigs, matte(0x54391b), true);
    for (i, m) in leaves.into_iter().enumerate() {
        add(
            s,
            &format!("Olive leaves {}", i + 1),
            m,
            matte([0x6c813b, 0x475d29, 0x94a55a][i]),
            true,
        );
    }
}

pub fn northlight() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.soft_highlights = true;
    s.camera = Camera {
        target: vec3(0., 0.675, 0.),
        yaw: 0.084,
        pitch: 0.138,
        distance: 3.555,
        fov: 30.1,
    };
    s.sun = vec3(-1., 0.546, 0.765).normalize();
    s.energy = 5.16;
    s.ambient = 0.394;
    s.background = vec3(0.70, 0.863, 1.);
    s.exposure = 0.16;
    architecture(&mut s);
    carpet(&mut s);
    chair(&mut s);
    lamp(&mut s);
    table(&mut s);
    picture(&mut s);
    cabinet(&mut s);
    foliage(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn northlight_is_editable_and_fits_the_gallery_budget() {
        let scene = northlight();
        scene.validate().unwrap();
        let mut names = std::collections::HashSet::new();
        for o in &scene.objects {
            assert!(names.insert(&o.name), "{}", o.name);
        }
        let faces = scene
            .objects
            .iter()
            .map(|o| o.mesh.triangles.len())
            .sum::<usize>();
        assert!(faces < 90_000, "{faces} faces");
        assert!(scene.objects.len() < 150);
    }
}
