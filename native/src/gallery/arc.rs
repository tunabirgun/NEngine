//! Arc. A split spring-steel headband suspended over a leather sling.
//! The product stays fixed while the camera describes a small closed orbit.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Interpolation, Material, Object, Scene, Texture},
};
use glam::{Quat, Vec3, vec2, vec3};
use std::f32::consts::{PI, TAU};

fn finish(tint: u32, roughness: f32, metallic: f32) -> Material {
    let channel = |shift: u32| (((tint >> shift) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(channel(16), channel(8), channel(0)),
        roughness,
        metallic,
        ..Default::default()
    }
}

fn alloy() -> Material {
    Material {
        pattern: 4,
        frequency: 4.2,
        contrast: 0.16,
        ..finish(0xd8d8d3, 0.267, 0.9)
    }
}
fn edge() -> Material {
    finish(0xe5e1d8, 0.144, 0.96)
}
fn graphite() -> Material {
    finish(0x3d4249, 0.285, 0.71)
}
fn leather() -> Material {
    finish(0x29282a, 0.57, 0.)
}
fn copper() -> Material {
    finish(0xf35a12, 0.29, 0.39)
}

fn add(s: &mut Scene, name: &str, mesh: Mesh, material: Material) {
    let mut o = Object::new(name, mesh, true);
    o.material = material;
    s.objects.push(o);
}

// Sweep a periodic section along an open curve and close the two ends.
fn sweep(steps: u32, sides: u32, point: impl Fn(f32, f32) -> Vec3) -> Mesh {
    let mut m = Mesh::default();
    for i in 0..=steps {
        for j in 0..sides {
            m.positions.push(point(
                i as f32 / steps as f32,
                TAU * j as f32 / sides as f32,
            ));
            if i < steps {
                let a = i * sides + j;
                let b = i * sides + (j + 1) % sides;
                m.triangles
                    .extend([[a, b, a + sides], [a + sides, b, b + sides]]);
            }
        }
    }
    for start in [0, steps * sides] {
        let ring = &m.positions[start as usize..(start + sides) as usize];
        let center = ring.iter().copied().sum::<Vec3>() / sides as f32;
        let n = m.positions.len() as u32;
        m.positions.push(center);
        for i in 0..sides {
            let a = start + i;
            let b = start + (i + 1) % sides;
            m.triangles
                .push(if start == 0 { [n, b, a] } else { [n, a, b] });
        }
    }
    m
}

fn rounded(f: f32) -> f32 {
    f.signum() * f.abs().sqrt()
}

// Turn a radius/depth section about the ear axis, then elongate it
// vertically. Positive X points out of each driver before mirroring.
fn oval(profile: &[(f32, f32)], segments: u32, closed: bool) -> Mesh {
    let mut m = Mesh::revolve(profile, segments, closed);
    for p in &mut m.positions {
        *p = vec3(p.y, p.x * 0.715, -p.z * 0.565);
    }
    m
}

fn piping(radius: f32, x: f32, r: f32) -> Mesh {
    let profile: Vec<_> = (0..8)
        .map(|j| {
            let (sn, cs) = (TAU * j as f32 / 8.).sin_cos();
            (radius + r * cs / 0.64, x + r * sn)
        })
        .collect();
    oval(&profile, 112, true)
}

// Four staggered rows of recessed perforations per repeat. Encode the
// bevel in the tile so individual holes fade into the weave under minification.
fn grille(m: &Mesh, pitch: f32) -> Texture {
    const N: u32 = 96;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    for j in 0..N {
        for i in 0..N {
            let mut p = vec2(i as f32 + 0.5, j as f32 + 0.5) / 24.;
            p.x += 0.5 * (p.y.round() as i32 % 2) as f32;
            let q = p - p.round();
            let dist = q.length();
            let value = if dist < 0.304 {
                14.
            } else if dist < 0.396 {
                92. + 137. * q.y
            } else {
                88. + 3. * ((i + j) % 2) as f32
            };
            rgba.extend([
                value as u8,
                (value * 1.026) as u8,
                (value * 1.065) as u8,
                255,
            ]);
        }
    }
    let uv = m
        .positions
        .iter()
        .map(|p| vec2(p.z, p.y) / (4. * pitch))
        .collect();
    Texture {
        finish: None,
        width: N,
        height: N,
        rgba,
        uv,
    }
}

fn cushion(s: &mut Scene) {
    // A broad, compressed face and an inward roll around the ear opening.
    let profile = [
        (0.578, -0.056),
        (0.528, -0.083),
        (0.508, -0.139),
        (0.504, -0.224),
        (0.515, -0.289),
        (0.545, -0.343),
        (0.591, -0.377),
        (0.68, -0.396),
        (0.774, -0.398),
        (0.859, -0.388),
        (0.931, -0.361),
        (0.978, -0.313),
        (0.997, -0.251),
        (1.002, -0.196),
        (0.991, -0.128),
        (0.969, -0.092),
        (0.925, -0.058),
        (0.87, -0.045),
    ];
    let mut pad = oval(&profile, 192, true);
    for p in &mut pad.positions {
        let angle = (p.y / 0.715).atan2(p.z / 0.565);
        let t = angle * 48. + 1.8 * (angle * 7.).sin() + 5. * p.x;
        let roll = (-((p.x + 0.127) * 11.).powi(2)).exp();
        let crease = 0.007 * (t.sin() + 0.36 * (2. * t + 0.65).cos()) * roll;
        p.y *= 1. + crease;
        p.z *= 1. + crease;
        p.x -= 0.007 * (angle * 3.).cos();
    }
    add(s, "Memory foam", pad, leather());
    add(
        s,
        "Rolled leather hem",
        piping(0.953, -0.079, 0.010),
        finish(0x484247, 0.58, 0.),
    );
    let liner = oval(
        &[(0., -0.063), (0.32, -0.075), (0.5, -0.10), (0.64, -0.115)],
        96,
        false,
    );
    let texture = grille(&liner, 0.015);
    add(s, "Acoustic lining", liner, finish(0x827d77, 0.84, 0.));
    s.objects.last_mut().unwrap().texture = Some(texture.into());
    add(
        s,
        "Inner binding",
        piping(0.514, -0.149, 0.012),
        finish(0xa5411d, 0.58, 0.),
    );
}

fn housing(s: &mut Scene) {
    let seal = oval(
        &[
            (0.52, -0.04),
            (0.675, -0.058),
            (0.901, -0.06),
            (0.946, -0.043),
            (0.962, -0.027),
            (0.964, 0.041),
            (0.933, 0.056),
            (0.73, 0.06),
        ],
        112,
        true,
    );
    add(s, "Driver gasket", seal, graphite());
    let shell = oval(
        &[
            (0., 0.046),
            (0.78, 0.046),
            (0.917, 0.043),
            (0.957, 0.057),
            (0.981, 0.079),
            (0.989, 0.11),
            (0.983, 0.156),
            (0.958, 0.21),
            (0.918, 0.263),
            (0.863, 0.308),
            (0.798, 0.343),
            (0.754, 0.353),
            (0.731, 0.348),
            (0.715, 0.336),
            (0.707, 0.29),
            (0., 0.29),
        ],
        128,
        false,
    );
    add(s, "Turned aluminium shell", shell, alloy());
    add(s, "Isolation strip", piping(0.963, 0.036, 0.012), copper());
    add(
        s,
        "Satin shoulder",
        piping(0.976, 0.176, 0.0065),
        graphite(),
    );
    add(s, "Recess trim", piping(0.722, 0.337, 0.009), edge());
    let bezel = oval(
        &[
            (0.72, 0.301),
            (0.718, 0.334),
            (0.704, 0.341),
            (0.672, 0.337),
            (0.658, 0.329),
            (0.65, 0.298),
        ],
        112,
        true,
    );
    add(s, "Grille bezel", bezel, graphite());
    let cover = oval(
        &[
            (0., 0.365),
            (0.18, 0.362),
            (0.37, 0.352),
            (0.56, 0.338),
            (0.665, 0.321),
            (0.689, 0.303),
        ],
        112,
        false,
    );
    let texture = grille(&cover, 0.031);
    add(s, "Perforated screen", cover, finish(0xffffff, 0.41, 0.53));
    s.objects.last_mut().unwrap().texture = Some(texture.into());
    add(s, "Anodised reveal", piping(0.659, 0.328, 0.007), copper());
}

fn yoke(s: &mut Scene) {
    let arm = sweep(64, 16, |t, u| {
        let (sn, cs) = (PI * t).sin_cos();
        let width = 0.029 + 0.018 * cs.powi(16);
        let r = width * rounded(u.cos());
        vec3(
            0.083 + 0.046 * rounded(u.sin()),
            (0.801 + r) * sn,
            (0.646 + r) * cs,
        )
    });
    add(s, "Gimbal", arm, graphite());
    for (name, side) in [("Front", 1.), ("Back", -1.)] {
        for (part, profile, mat) in [
            (
                "axle",
                &[
                    (0., 0.519),
                    (0.062, 0.519),
                    (0.068, 0.552),
                    (0.068, 0.64),
                    (0., 0.64),
                ][..],
                graphite(),
            ),
            (
                "pivot",
                &[
                    (0., 0.61),
                    (0.083, 0.61),
                    (0.099, 0.62),
                    (0.1, 0.66),
                    (0.094, 0.679),
                    (0.084, 0.687),
                    (0., 0.687),
                ][..],
                alloy(),
            ),
            (
                "collar",
                &[(0.058, 0.682), (0.073, 0.682), (0.073, 0.69), (0.058, 0.69)][..],
                copper(),
            ),
            (
                "cap",
                &[
                    (0., 0.686),
                    (0.056, 0.686),
                    (0.056, 0.695),
                    (0.045, 0.7),
                    (0., 0.7),
                ][..],
                graphite(),
            ),
        ] {
            let mut m = Mesh::revolve(profile, 48, part == "collar");
            for p in &mut m.positions {
                *p = vec3(0.083 + p.x, p.z, side * p.y);
            }
            add(s, &format!("{name} {part}"), m, mat);
        }
    }
}

// A knurled wheel on the upper rear edge of the right enclosure.
fn control(s: &mut Scene) {
    let angle = 0.94_f32;
    let axis = vec3(0., angle.cos(), -angle.sin());
    let rotation = Quat::from_rotation_arc(Vec3::Y, axis);
    for (name, profile, material) in [
        (
            "Wheel seat",
            &[
                (0., 0.526),
                (0.104, 0.531),
                (0.104, 0.596),
                (0.095, 0.611),
                (0., 0.611),
            ][..],
            graphite(),
        ),
        (
            "Encoder",
            &[
                (0., 0.6),
                (0.071, 0.6),
                (0.078, 0.611),
                (0.078, 0.665),
                (0.065, 0.674),
                (0., 0.674),
            ][..],
            copper(),
        ),
    ] {
        let mut wheel = Mesh::revolve(profile, 80, false);
        for (i, p) in wheel.positions.iter_mut().enumerate() {
            if name == "Encoder" && i % 2 == 0 && (0.61..0.67).contains(&p.y) {
                p.x *= 0.92;
                p.z *= 0.92;
            }
            *p = Vec3::X * 0.182 + rotation * *p;
        }
        add(s, name, wheel, material);
    }
}

const HINGE: f32 = 1.16;

fn earpiece(s: &mut Scene, side: f32, label: &str) {
    let first = s.objects.len();
    cushion(s);
    housing(s);
    yoke(s);
    if side > 0. {
        control(s);
    }
    let q = Quat::from_rotation_y(-0.099 * side) * Quat::from_rotation_z(-0.15 * side);
    for o in &mut s.objects[first..] {
        let mesh = std::sync::Arc::make_mut(&mut o.mesh);
        for p in &mut mesh.positions {
            *p = q * vec3(side * p.x, p.y, p.z) + vec3(0.96 * side, 0.72, 0.);
        }
        if side < 0. {
            mesh.flip_normals();
        }
    }

    // Rounded rectangular cross sections on the sliding stays. The outer
    // ferrule captures both ends of the split band and the suspension.
    for (name, y, span, x, z, mat) in [
        ("Bridge", 1.516, 0.138, 0.078, 0.119, graphite()),
        ("Slide", 1.686, 0.304, 0.046, 0.092, alloy()),
        ("Lower ferrule", 1.588, 0.027, 0.065, 0.115, copper()),
        ("Upper ferrule", 1.842, 0.203, 0.082, 0.165, graphite()),
        ("Trim", 1.758, 0.018, 0.085, 0.167, edge()),
        ("Rail catch", 1.923, 0.042, 0.085, 0.17, alloy()),
    ] {
        let m = sweep(7, 24, |t, u| {
            let f = if t == 0. || t == 1. { 0.85 } else { 1. };
            vec3(
                HINGE * side + f * x * rounded(u.cos()),
                y + (t - 0.5) * span,
                0.016 + f * z * rounded(u.sin()),
            )
        });
        add(s, name, m, mat);
    }
    let mut marks = Mesh::default();
    for i in 0..5 {
        let base = marks.positions.len() as u32;
        let m = Mesh::cube();
        let scale = vec3(0.002, 0.003, if i == 2 { 0.053 } else { 0.026 });
        let pos = vec3((HINGE + 0.045) * side, 1.617 + 0.024 * i as f32, 0.016);
        marks
            .positions
            .extend(m.positions.iter().map(|p| pos + *p * scale));
        marks
            .triangles
            .extend(m.triangles.iter().map(|t| t.map(|x| base + x)));
    }
    add(s, "Detents", marks, graphite());
    for o in &mut s.objects[first..] {
        o.name = format!("{label} · {}", o.name);
    }
}

fn arch(t: f32, height: f32) -> (Vec3, Vec3) {
    let (sn, cs) = ((t - 0.5) * PI).sin_cos();
    let p = vec3(HINGE * sn, 1.935 + height * cs, 0.016);
    (p, vec3(height * sn, HINGE * cs, 0.).normalize())
}

fn headband(s: &mut Scene) {
    for (label, side) in [("Front spring", 1.), ("Rear spring", -1.)] {
        let spring = sweep(112, 16, |t, u| {
            let (p, n) = arch(t, 1.215);
            let gap = 0.073 + 0.088 * (PI * t).sin().powi(2);
            p + n * 0.032 * rounded(u.cos()) + Vec3::Z * (side * gap + 0.065 * rounded(u.sin()))
        });
        add(s, label, spring, alloy());
    }
    let pad = sweep(100, 32, |t, u| {
        let (p, n) = arch(t, 1.025);
        let swell = (PI * t).sin();
        let depth = 0.025 + 0.061 * swell;
        let width = 0.114 + 0.113 * swell;
        p + n * depth * rounded(u.cos()) + Vec3::Z * width * rounded(u.sin())
    });
    add(s, "Suspension sling", pad, leather());
    for (label, side) in [("Front welt", 1.), ("Rear welt", -1.)] {
        let welt = sweep(96, 10, |t, u| {
            let (p, n) = arch(t, 1.025);
            let width = 0.114 + 0.113 * (PI * t).sin();
            p + n * (0.013 * u.cos()) + Vec3::Z * (side * width + 0.011 * u.sin())
        });
        add(s, label, welt, copper());
    }
    // Saddle stitching just inside the two rolled edges of the sling.
    let mut stitches = Mesh::default();
    for side in [-1., 1.] {
        for j in 0..94 {
            let t = 0.055 + 0.89 * (j as f32 + 0.5) / 94.;
            let (p, n) = arch(t, 1.025);
            let swell = (PI * t).sin();
            let center = p - n * ((0.025 + 0.061 * swell) * 0.85)
                + Vec3::Z * side * (0.114 + 0.113 * swell) * 0.83;
            let tangent = n.cross(Vec3::Z);
            let base = stitches.positions.len() as u32;
            let m = Mesh::cube();
            stitches.positions.extend(
                m.positions.iter().map(|v| {
                    center + tangent * v.x * 0.012 + n * v.y * 0.003 + Vec3::Z * v.z * 0.004
                }),
            );
            stitches
                .triangles
                .extend(m.triangles.iter().map(|tri| tri.map(|j| j + base)));
        }
    }
    add(s, "Sling stitching", stitches, finish(0xcd693b, 0.7, 0.));
}

fn stage(s: &mut Scene) {
    let top = Mesh::revolve(
        &[
            (0., -0.128),
            (1.81, -0.128),
            (1.85, -0.121),
            (1.855, -0.111),
            (1.855, -0.026),
            (1.851, -0.011),
            (1.839, -0.003),
            (1.82, 0.),
            (1.68, 0.),
            (0., 0.),
        ],
        128,
        false,
    );
    add(s, "Basalt platform", top, finish(0x34383e, 0.53, 0.22));
    let base = Mesh::revolve(
        &[
            (0., -1.2),
            (1.813, -1.2),
            (1.813, -0.153),
            (1.806, -0.127),
            (0., -0.127),
        ],
        128,
        false,
    );
    add(s, "Plinth", base, finish(0x191c21, 0.38, 0.33));
    let reveal = Mesh::revolve(
        &[
            (1.801, -0.15),
            (1.825, -0.15),
            (1.825, -0.128),
            (1.801, -0.128),
        ],
        128,
        true,
    );
    add(s, "Plinth reveal", reveal, graphite());
}

pub fn arc() -> Scene {
    let mut s = Scene::empty();
    s.fps = 30;
    s.end = 120;
    s.camera_curve = Interpolation::Linear;
    s.loop_exposure = true;
    s.shutter = 120;
    s.grid = false;
    s.soft_highlights = true;
    s.export_samples = 4;
    s.reflections = false;
    s.vignette = 0.32;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.24;
    env.rotation = 9.;
    s.environment = Some(env);
    s.sun = vec3(-0.54, 1., 0.19).normalize();
    s.energy = 1.06;
    for f in 1..=s.end + 1 {
        let t = TAU * ((f - 1) % s.end) as f32 / s.end as f32;
        s.camera_keys.insert(
            f,
            Camera {
                target: vec3(0., 1.495, 0.),
                yaw: 0.72 + 0.135 * t.sin(),
                pitch: 0.126 + 0.043 * t.cos(),
                distance: 8.94 - 0.116 * t.cos(),
                fov: 25.6,
            },
        );
    }
    s.camera = s.camera_keys[&1];
    earpiece(&mut s, -1., "Left");
    earpiece(&mut s, 1., "Right");
    headband(&mut s);
    // Rest both earcups on the same surface. Give each piece its own local
    // origin so it can be selected, rotated or replaced independently.
    let bottom = s
        .objects
        .iter()
        .flat_map(|o| &o.mesh.positions)
        .map(|v| v.y)
        .fold(f32::INFINITY, f32::min);
    for o in &mut s.objects {
        let m = std::sync::Arc::make_mut(&mut o.mesh);
        let center = m.positions.iter().copied().sum::<Vec3>() / m.positions.len() as f32;
        for p in &mut m.positions {
            *p -= center;
        }
        o.transform.position = center - Vec3::Y * bottom;
    }
    stage(&mut s);
    s
}
