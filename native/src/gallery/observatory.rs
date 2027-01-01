//! Polar Station is a single 28 degree view across the summit. Low west light
//! skims the two shutters and the service bridge above the ice cliff.
//! Clockwork is one silent 4 s macro shot at 30 fps. Thirty-six teeth pass each
//! front mesh at constant speed as a 32 degree camera traces one shallow
//! ellipse. At 2 s the camera is opposite its start. At 4 s each wheel has
//! completed one, two or three full turns and the camera returns.
use crate::{
    mesh::Mesh,
    scene::{Camera, Interpolation, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

fn finish(color: Vec3, roughness: f32, metallic: f32) -> Material {
    Material {
        color,
        roughness,
        metallic,
        ..Default::default()
    }
}

fn lamp(position: Vec3, color: Vec3, power: f32, radius: f32) -> Light {
    Light {
        position,
        color,
        power,
        radius,
        ..Light::new(Vec3::ZERO, false, 1.)
    }
}

fn add<'a>(
    scene: &'a mut Scene,
    name: &str,
    mesh: Mesh,
    mat: Material,
    smooth: bool,
) -> &'a mut Object {
    let mut obj = Object::new(name, mesh, smooth);
    obj.material = mat;
    scene.objects.push(obj);
    scene.objects.last_mut().unwrap()
}

fn place(dst: &mut Mesh, mesh: Mesh, center: Vec3, rotation: Quat, scale: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions.extend(
        mesh.positions
            .into_iter()
            .map(|v| center + rotation * (scale * v)),
    );
    dst.triangles.extend(
        mesh.triangles
            .into_iter()
            .map(|face| face.map(|i| base + i)),
    );
}

fn block(dst: &mut Mesh, center: Vec3, size: Vec3, rotation: Quat) {
    place(dst, Mesh::cube(), center, rotation, size * 0.5);
}

fn beam(dst: &mut Mesh, a: Vec3, b: Vec3, width: f32) {
    let d = b - a;
    block(
        dst,
        (a + b) * 0.5,
        vec3(width, width, d.length()),
        Quat::from_rotation_arc(Vec3::Z, d.normalize()),
    );
}

// Ring sections are in the XY plane. A single shared pole closes a cap.
fn section(dst: &mut Mesh, n: usize, profile: &[(f32, f32)], at: impl Fn(f32, f32, f32) -> Vec3) {
    let mut prev: Option<(u32, u32)> = None;
    for &(radius, z) in profile {
        let first = dst.positions.len() as u32;
        let count = if radius == 0. { 1 } else { n as u32 };
        for i in 0..count {
            dst.positions.push(at(radius, z, TAU * i as f32 / n as f32));
        }
        if let Some((start, len)) = prev {
            for i in 0..n as u32 {
                let (a, b) = (start + i % len, start + (i + 1) % len);
                let (c, d) = (first + (i + 1) % count, first + i % count);
                if a != b {
                    dst.triangles.push([a, b, c]);
                }
                if c != d {
                    dst.triangles.push([a, c, d]);
                }
            }
        }
        prev = Some((first, count));
    }
}

fn drum(dst: &mut Mesh, c: Vec3, r: f32, y: f32, h: f32) {
    section(
        dst,
        64,
        &[(0., y), (r, y), (r, y + h), (0., y + h)],
        |r, y, a| c + vec3(r * a.sin(), y, r * a.cos()),
    );
}

fn noise(x: f32, z: f32) -> f32 {
    let hash = |i: i32, j: i32| {
        let v = (i as u32).wrapping_mul(747796405) ^ (j as u32).wrapping_mul(2891336453);
        let h = (v ^ (v >> 16)).wrapping_mul(2246822519);
        (h ^ (h >> 13)) as f32 / u32::MAX as f32 - 0.5
    };
    let smooth = |v: f32| v * v * (3. - 2. * v);
    let (i, j) = (x.floor() as i32, z.floor() as i32);
    let (s, t) = (smooth(x - x.floor()), smooth(z - z.floor()));
    let row = |j| hash(i, j) * (1. - s) + hash(i + 1, j) * s;
    row(j) * (1. - t) + row(j + 1) * t
}

fn relief(x: f32, z: f32) -> f32 {
    noise(x, z)
        + 0.53 * noise(2.1 * x + z, 2.1 * z - x)
        + 0.25 * noise(5. * x, 5. * z)
        + 0.11 * noise(11. * x, 11. * z)
}

fn cliff(x: f32) -> f32 {
    6.36 + 1.18 * (0.58 * x + 1.9).cos()
        + 2.1 * (-0.35 * (x - 2.5).powi(2)).exp()
        + 1.3 * relief(x * 0.29, 1.12)
}

fn summit(x: f32, z: f32) -> f32 {
    let edge = (z - cliff(x)).max((-z - 4.).max(x.abs() * 0.7 - 6.2));
    let rough = relief(0.62 * x, 0.45 * z);
    let drift = 0.18 * rough + 0.47 * noise(x * 0.47, z * 0.38);
    let ledge = edge.max(0.);
    drift
        - 0.055 * (z - 2.).max(0.)
        - ledge * (1.49 + 0.85 * rough)
        - ledge.min(1.) * 0.49 * relief(x * 2., z * 1.61)
}

fn landscape(scene: &mut Scene) {
    for layer in 0..3 {
        let mut ice = Mesh::default();
        let mut stone = Mesh::default();
        let (nx, nz) = if layer == 0 { (190, 100) } else { (212, 64) };
        let point = |i: usize, j: usize| {
            let u = i as f32 / nx as f32 - 0.5;
            let v = j as f32 / nz as f32;
            if layer == 0 {
                let (x, z) = (u * 30., v * 21. - 9.);
                return vec3(x, summit(x, z), z);
            }
            let k = layer as f32;
            let x = u * (40. + 50. * k);
            let z = -40. * k + 32. * (v - 0.5);
            let fold = relief(x * 0.074, z * 0.104);
            let crest = (v - 0.45 + 0.07 * fold).abs();
            let peak = if layer == 1 {
                (7.4 - 0.48 * (x - 18.).abs())
                    .max(5.5 - 0.53 * (x + 24.).abs())
                    .max(0.)
            } else {
                (10. - 0.42 * (x + 33.).abs())
                    .max(7. - 0.41 * (x - 4.).abs())
                    .max(3.)
            };
            vec3(
                x,
                peak + 4.6 * fold - 39. * crest + 1.82 * relief(x * 0.29, z * 0.16)
                    - if layer == 1 { 3.7 } else { 0. },
                z,
            )
        };
        let points: Vec<_> = (0..=nz)
            .flat_map(|j| (0..=nx).map(move |i| point(i, j)))
            .collect();
        let mut ids = vec![[None; 2]; points.len()];
        for j in 0..nz {
            for i in 0..nx {
                let p = j * (nx + 1) + i;
                let q = p + nx + 1;
                for face in [[p, q, p + 1], [p + 1, q, q + 1]] {
                    let [a, b, c] = face.map(|v| points[v]);
                    let slope = (b - a).cross(c - a).normalize().y;
                    let rocky = slope < if layer == 0 { 0.68 } else { 0.56 };
                    let dst = if rocky { &mut stone } else { &mut ice };
                    let tri = face.map(|v| {
                        *ids[v][rocky as usize].get_or_insert_with(|| {
                            dst.positions.push(points[v]);
                            dst.positions.len() as u32 - 1
                        })
                    });
                    dst.triangles.push(tri);
                }
            }
        }
        let name = ["Summit", "Glacier", "Divide"][layer];
        let snow = [
            vec3(0.79, 0.90, 1.),
            vec3(0.58, 0.71, 0.87),
            vec3(0.68, 0.76, 0.88),
        ][layer];
        let rock = [
            vec3(0.055, 0.080, 0.118),
            vec3(0.23, 0.30, 0.42),
            vec3(0.35, 0.44, 0.57),
        ][layer];
        add(
            scene,
            &format!("{name} snow"),
            ice,
            finish(snow, 0.83, 0.),
            true,
        )
        .cast_shadow = layer == 0;
        add(
            scene,
            &format!("{name} rock"),
            stone,
            Material {
                pattern: 2,
                frequency: 0.58,
                contrast: 0.47,
                ..finish(rock, 0.8, 0.)
            },
            false,
        )
        .cast_shadow = layer == 0;
    }
}

fn steel() -> Material {
    finish(vec3(0.074, 0.118, 0.175), 0.34, 0.56)
}
fn enamel() -> Material {
    finish(vec3(0.81, 0.102, 0.025), 0.40, 0.11)
}
fn frost() -> Material {
    finish(vec3(0.74, 0.83, 0.93), 0.54, 0.12)
}
fn lit() -> Material {
    Material {
        emission: 1.65,
        ..finish(vec3(1., 0.51, 0.13), 0.23, 0.)
    }
}

fn dome(scene: &mut Scene, name: &str, c: Vec3, r: f32, yaw: f32) {
    let mut shell = Mesh::default();
    let mut base = Mesh::default();
    let mut trim = Mesh::default();
    let mut stripe = Mesh::default();
    let mut windows = Mesh::default();
    let mut ribs = Mesh::default();
    let mut glass = Mesh::default();
    let h = 1.42 * r;
    let o = c + Vec3::Y * h;
    let axis = Quat::from_rotation_y(yaw);
    drum(&mut base, c, 0.88 * r, -0.9, h + 0.76);
    drum(&mut trim, c, 0.93 * r, -0.88, 1.09);
    drum(&mut trim, o, 1.076 * r, -0.26 * r, 0.08 * r);
    drum(&mut stripe, o, 1.015 * r, -0.18 * r, 0.11 * r);
    drum(&mut trim, o, 1.03 * r, -0.07 * r, 0.078 * r);
    drum(&mut trim, o, 0.899 * r, -0.55 * r, 0.23 * r);
    for i in 0..24 {
        let a = Quat::from_rotation_y(TAU * i as f32 / 24.);
        let outward = a * Vec3::Z * r;
        block(
            &mut ribs,
            c + outward * 0.879 + Vec3::Y * (0.50 * r),
            vec3(0.022, 0.74 * r, 0.034),
            a,
        );
        let dst = if matches!(i, 1 | 2 | 3 | 20 | 21) {
            &mut windows
        } else {
            &mut glass
        };
        block(
            dst,
            o + outward * 0.901 - Vec3::Y * (0.438 * r),
            vec3(0.198 * r, 0.149 * r, 0.022),
            a,
        );
        let foot = o + outward * 1.055 - Vec3::Y * (0.18 * r);
        let next = o + Quat::from_rotation_y(TAU / 24.) * outward * 1.055 - Vec3::Y * (0.18 * r);
        beam(&mut ribs, foot, foot + Vec3::Y * 0.40, 0.026);
        for dy in [0.21, 0.40] {
            beam(&mut ribs, foot + Vec3::Y * dy, next + Vec3::Y * dy, 0.025);
        }
    }
    // Two spherical cheeks flank a parallel-sided opening. The rails
    // follow the great arch from the sill over the crown to the rear.
    let arc = |x: f32, t: f32, k: f32| {
        let d = (1. - x * x).sqrt() * k;
        o + axis * vec3(x, d * t.sin(), d * t.cos()) * r
    };
    for side in [-1., 1.] {
        let first = shell.positions.len() as u32;
        let pole = first + 33 * 57;
        for i in 0..=32 {
            let angle = 0.255 + (1.554 - 0.255) * i as f32 / 32.;
            let x = side * angle.sin();
            for j in 0..=56 {
                let t = PI * j as f32 / 56.;
                let p = arc(x, t, 1.);
                shell.positions.push(p);
                if i == 32 && j < 56 {
                    let a = first + i * 57 + j;
                    if side < 0. {
                        shell.triangles.push([a, a + 1, pole]);
                    } else {
                        shell.triangles.push([a, pole, a + 1]);
                    }
                }
                if i < 32 && j < 56 {
                    let a = first + i * 57 + j;
                    for mut f in [[a, a + 57, a + 1], [a + 1, a + 57, a + 58]] {
                        if side < 0. {
                            f.swap(1, 2);
                        }
                        shell.triangles.push(f);
                    }
                }
                if i % 6 == 0 && j < 56 {
                    beam(&mut ribs, p, arc(x, t + PI / 56., 1.), 0.014 * r);
                }
                if i == 0 && j < 56 {
                    beam(&mut trim, p, arc(x, t + PI / 56., 1.), 0.057 * r);
                }
            }
        }
        shell.positions.push(arc(side, 0., 1.));
    }
    let mut cavity = Mesh::default();
    for j in 0..56 {
        let t = (j as f32 + 0.5) * PI / 56.;
        let a = axis * Quat::from_rotation_x(-t);
        let (dst, d) = if j < 19 {
            (&mut cavity, 0.79)
        } else {
            (&mut base, 0.982)
        };
        block(
            dst,
            o + a * Vec3::Z * (r * d),
            vec3(0.515 * r, 0.057 * r, 0.036 * r),
            a,
        );
    }
    let bore = axis * Quat::from_rotation_x(-0.56);
    let tube = o + bore * Vec3::Z * (0.75 * r);
    let mut lens = Mesh::default();
    section(
        &mut trim,
        48,
        &[
            (0., 0.),
            (0.188 * r, 0.),
            (0.188 * r, 0.31 * r),
            (0.15 * r, 0.31 * r),
            (0.15 * r, 0.22 * r),
        ],
        |s, z, t| tube + bore * vec3(s * t.cos(), s * t.sin(), z),
    );
    section(
        &mut lens,
        48,
        &[(0.151 * r, 0.253 * r), (0., 0.28 * r)],
        |s, z, t| tube + bore * vec3(s * t.cos(), s * t.sin(), z),
    );
    for (part, m, mat, smooth) in [
        ("shell", shell, frost(), true),
        ("drum", base, frost(), false),
        ("track", trim, steel(), false),
        ("flashing", stripe, enamel(), false),
        (
            "ribs",
            ribs,
            finish(vec3(0.30, 0.38, 0.45), 0.43, 0.4),
            false,
        ),
        ("lamps", windows, lit(), false),
        (
            "windows",
            glass,
            finish(vec3(0.023, 0.087, 0.128), 0.16, 0.43),
            false,
        ),
        ("slit", cavity, finish(Vec3::splat(0.009), 0.88, 0.), false),
        (
            "objective",
            lens,
            finish(vec3(0.018, 0.145, 0.205), 0.11, 0.66),
            true,
        ),
    ] {
        add(scene, &format!("{name} {part}"), m, mat, smooth);
    }
}

fn station(scene: &mut Scene) {
    let mut frame = Mesh::default();
    let mut panels = Mesh::default();
    let mut snow = Mesh::default();
    let mut windows = Mesh::default();
    let mut glow = Mesh::default();
    let q = Quat::from_rotation_y(-0.32);
    let site = |x, y, z| vec3(1.36, 0., 2.15) + q * vec3(x, y, z);
    block(&mut panels, site(0., 1.12, 0.), vec3(5.16, 1.48, 1.88), q);
    for (y, w, h, d, dst) in [
        (0.35, 5.27, 0.18, 1.97, &mut frame),
        (1.94, 5.48, 0.16, 2.14, &mut snow),
    ] {
        block(dst, site(0., y, 0.), vec3(w, h, d), q);
    }
    block(&mut frame, site(0., 1.835, 0.), vec3(5.41, 0.074, 2.07), q);
    for i in 0..=30 {
        let x = 0.166 * i as f32 - 2.49;
        block(
            &mut panels,
            site(x, 1.12, 0.941),
            vec3(0.022, 1.44, 0.034),
            q,
        );
        if i % 5 == 0 {
            for z in [-0.78, 0.78] {
                block(&mut frame, site(x, -0.17, z), vec3(0.13, 1.10, 0.13), q);
            }
        }
    }
    for i in 0..8 {
        let x = 0.486 * i as f32 - 2.18;
        block(
            &mut frame,
            site(x, 1.21, 0.982),
            vec3(0.478, 0.61, 0.099),
            q,
        );
        let pane = if i == 2 || i == 6 {
            &mut windows
        } else {
            &mut glow
        };
        block(pane, site(x, 1.21, 1.044), vec3(0.394, 0.477, 0.035), q);
    }
    block(
        &mut frame,
        site(1.92, 1.055, 0.982),
        vec3(0.735, 1.23, 0.09),
        q,
    );
    block(
        &mut windows,
        site(1.92, 1.31, 1.03),
        vec3(0.49, 0.49, 0.038),
        q,
    );
    for i in 0..8 {
        let t = i as f32;
        block(
            &mut frame,
            site(1.92, 0.43 - 0.102 * t, 1.15 + 0.23 * t),
            vec3(1.16, 0.08, 0.24),
            q,
        );
    }
    for x in [1.38, 2.46] {
        for z in [1.12, 2.73] {
            let top = 1.33 - (z - 1.12) * 0.44;
            beam(&mut frame, site(x, top - 0.9, z), site(x, top, z), 0.036);
        }
        beam(&mut frame, site(x, 1.33, 1.12), site(x, 0.622, 2.73), 0.044);
        beam(&mut frame, site(x, 0.36, 1.12), site(x, -0.35, 2.73), 0.094);
    }
    let mut prev = None;
    for i in 0..=16 {
        let x = -7.6 + i as f32 * 0.96;
        let z = cliff(x) - 0.65;
        let foot = vec3(x, summit(x, z), z);
        let top = foot + Vec3::Y * 0.57;
        beam(&mut frame, foot - Vec3::Y * 0.24, top, 0.046);
        block(&mut panels, top, vec3(0.068, 0.15, 0.068), Quat::IDENTITY);
        if let Some(last) = prev {
            for y in [-0.24, -0.04] {
                let mid = (last + top) * 0.5 - Vec3::Y * 0.043;
                beam(&mut frame, last + Vec3::Y * y, mid + Vec3::Y * y, 0.022);
                beam(&mut frame, mid + Vec3::Y * y, top + Vec3::Y * y, 0.022);
            }
        }
        prev = Some(top);
    }
    for x in [-1.48, -1.04] {
        block(
            &mut frame,
            site(x, 2.28, -0.48),
            vec3(0.167, 0.55, 0.167),
            q,
        );
        block(
            &mut snow,
            site(x, 2.56, -0.48),
            vec3(0.257, 0.075, 0.257),
            q,
        );
    }
    block(
        &mut frame,
        vec3(2., 1.368, -0.7),
        vec3(7.68, 0.18, 1.05),
        Quat::IDENTITY,
    );
    block(
        &mut snow,
        vec3(2., 1.47, -0.7),
        vec3(7.61, 0.05, 1.02),
        Quat::IDENTITY,
    );
    for z in [-1.19, -0.21] {
        for y in [0.85, 1.73, 1.97] {
            beam(&mut frame, vec3(-1.84, y, z), vec3(5.84, y, z), 0.049);
        }
        for i in 0..12 {
            let x = -1.84 + i as f32 * 0.64;
            beam(&mut frame, vec3(x, 0.85, z), vec3(x, 1.97, z), 0.041);
            beam(&mut frame, vec3(x, 0.85, z), vec3(x + 0.64, 1.30, z), 0.068);
            if i % 4 == 0 {
                beam(&mut frame, vec3(x, -0.56, z), vec3(x, 1.28, z), 0.13);
            }
        }
    }
    let mast = vec3(3.32, 0., -1.87);
    for i in 0..3 {
        let post = |n: usize, y: f32| {
            mast + Vec3::Y * y
                + Quat::from_rotation_y(TAU * n as f32 / 3.) * Vec3::Z * (0.31 - 0.032 * y)
        };
        for j in 0..14 {
            let y = j as f32 * 0.47 - 0.45;
            let body = if (j / 3) % 2 == 0 {
                &mut panels
            } else {
                &mut snow
            };
            beam(body, post(i, y), post(i, y + 0.47), 0.045);
            beam(body, post(i, y), post(i + 1, y), 0.034);
            beam(body, post(i, y), post(i + 1, y + 0.47), 0.026);
        }
        let anchor = mast + Quat::from_rotation_y(2.1 * i as f32 + 1.) * Vec3::Z * 2.0;
        beam(&mut frame, post(i, 4.8), anchor - Vec3::Y * 0.82, 0.014);
    }
    beam(
        &mut frame,
        mast + Vec3::Y * 5.3,
        mast + Vec3::Y * 7.13,
        0.046,
    );
    for y in [5.49, 6.22] {
        beam(
            &mut frame,
            mast + vec3(-0.64, y, 0.),
            mast + vec3(0.64, y, 0.),
            0.045,
        );
    }
    drum(&mut glow, mast, 0.071, 6.76, 0.135);
    for (name, m, mat) in [
        ("Service bridge and pilings", frame, steel()),
        ("Polar cladding", panels, enamel()),
        ("Cornice and mast", snow, frost()),
        (
            "Day room glazing",
            windows,
            finish(vec3(0.03, 0.11, 0.18), 0.29, 0.32),
        ),
        ("Day room lamps", glow, lit()),
    ] {
        add(scene, name, m, mat, false);
    }
}

pub fn still() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.camera = Camera {
        target: vec3(0., 1.54, 0.),
        yaw: 0.,
        pitch: 0.125,
        distance: 29.4,
        fov: 28.,
    };
    scene.background = vec3(0.44, 0.663, 0.94);
    scene.fog = 0.0031;
    scene.ambient = 0.15;
    scene.energy = 3.68;
    scene.sun = vec3(-1., 0.40, 0.36).normalize();
    scene.lights.push(lamp(
        vec3(-30., 12., 10.),
        vec3(1., 0.485, 0.12),
        65500.,
        0.7,
    ));
    scene.soft_highlights = true;
    scene.vignette = 0.27;
    landscape(&mut scene);
    dome(&mut scene, "West", vec3(-3.66, 0., -0.69), 2.66, -0.41);
    dome(&mut scene, "East", vec3(6.48, 0., -0.68), 1.64, 0.32);
    station(&mut scene);
    scene
}

fn radial(radius: f32, z: f32, angle: f32) -> Vec3 {
    vec3(radius * angle.cos(), radius * angle.sin(), z)
}

fn turned(dst: &mut Mesh, center: Vec3, n: usize, profile: &[(f32, f32)]) {
    section(dst, n, profile, |r, z, a| center + radial(r, z, a));
}

fn ring(dst: &mut Mesh, c: Vec3, n: usize, inner: f32, outer: f32, h: f32, b: f32) {
    turned(
        dst,
        c,
        n,
        &[
            (inner, 0.),
            (outer, 0.),
            (outer, h - b),
            (outer - b, h),
            (inner + b, h),
            (inner, h - b),
            (inner, 0.),
        ],
    );
}

fn satin(color: Vec3, roughness: f32) -> Material {
    Material {
        pattern: 4,
        frequency: 1.46,
        contrast: 0.46,
        ..finish(color, roughness, 0.80)
    }
}

fn gold() -> Material {
    satin(vec3(0.92, 0.524, 0.153), 0.32)
}
fn silver() -> Material {
    satin(vec3(0.56, 0.653, 0.76), 0.285)
}
fn blue() -> Material {
    satin(vec3(0.031, 0.085, 0.146), 0.30)
}

const WHEEL: usize = 36;
const PINION: usize = WHEEL / 2;
const TRANSFER: usize = WHEEL * 3 / 4;
const MODULE: f32 = 3.84 / WHEEL as f32;
const FRAMES: u32 = 120;
#[derive(Clone, Copy)]
struct Wheel {
    center: Vec3,
    teeth: usize,
    phase: f32,
    turns: f32,
}

impl Wheel {
    fn r(self) -> f32 {
        self.teeth as f32 * MODULE * 0.5
    }

    fn engage(self, teeth: usize, angle: f32) -> Self {
        let ratio = self.teeth as f32 / teeth as f32;
        let phase = angle + PI + ratio * (angle - self.phase) - PI / teeth as f32;
        Self {
            center: self.center + radial(self.r() + teeth as f32 * MODULE * 0.5, 0., angle),
            teeth,
            phase,
            turns: -ratio * self.turns,
        }
    }

    fn angle(self, t: f32) -> f32 {
        self.phase + TAU * t * self.turns
    }

    fn moving(self, scene: &mut Scene, name: &str, m: Mesh, mat: Material) {
        let object = add(scene, name, m, mat, false);
        object.transform.position = self.center;
        object.transform.rotation.z = self.angle(0.).to_degrees();
        object.keys.insert(1, object.transform);
        let mut end = object.transform;
        end.rotation.z = self.angle((FRAMES - 1) as f32 / FRAMES as f32).to_degrees();
        object.keys.insert(FRAMES, end);
    }

    // Involute flanks at 20 degrees. At the pitch circle each flank is
    // just inside a quarter pitch, leaving clearance for the mating pair.
    fn rim(self, inner: f32, h: f32) -> Mesh {
        let pitch = self.r();
        let pressure = 20_f32.to_radians();
        let base = pitch * pressure.cos();
        let root = pitch - 1.25 * MODULE;
        let tip = pitch + MODULE;
        let step = TAU / self.teeth as f32;
        let involute = |t: f32| t.tan() - t;
        let half = |r: f32| step * 0.245 + involute(pressure) - involute((base / r).min(1.).acos());
        let mut edge = Vec::new();
        for k in 0..self.teeth {
            let a = k as f32 * step;
            edge.push((a - 0.5 * step, root));
            for j in 0..=5 {
                let r = root + (tip - root) * j as f32 / 5.;
                edge.push((a - half(r), r));
            }
            for j in (0..=5).rev() {
                let r = root + (tip - root) * j as f32 / 5.;
                edge.push((a + half(r), r));
            }
        }
        let mut m = Mesh::default();
        let n = edge.len() as u32;
        for (i, &(a, r)) in edge.iter().enumerate() {
            // Parameterize the inner lip uniformly, including radial roots.
            let b = TAU * (i as f32 - 5.5) / n as f32;
            let z = h * 0.5;
            let inset = radial(r - 0.012, z, a);
            m.positions.extend([
                radial(inner, -z, b),
                radial(r, -z, a),
                radial(r, z - 0.012, a),
                inset,
                radial(inner + 0.018, z, b),
                radial(inner, z - 0.018, b),
            ]);
        }
        for i in 0..n {
            for j in 0..6 {
                let a = i * 6;
                let b = (i + 1) % n * 6;
                let k = (j + 1) % 6;
                m.triangles
                    .extend([[a + j, b + j, b + k], [a + j, b + k, a + k]]);
            }
        }
        m
    }

    fn build(self, scene: &mut Scene, name: &str, metal: Material, h: f32) {
        let r = self.r();
        let lip = 0.75 * r;
        let top = h * 0.5;
        let mut rim = self.rim(lip, h);
        let mut inlay = Mesh::default();
        let mut bosses = Mesh::default();
        let spokes = if self.teeth == WHEEL {
            8
        } else if self.teeth == TRANSFER {
            6
        } else {
            4
        };
        let hub = r * 0.20 + 0.093;
        ring(&mut rim, Vec3::Z * (-top), 64, 0.106, hub, h + 0.04, 0.022);
        for i in 0..spokes {
            let a = TAU * i as f32 / spokes as f32;
            let q = Quat::from_rotation_z(a);
            let mid = q * Vec3::X * (0.51 * r);
            block(
                &mut rim,
                mid - Vec3::Z * 0.002,
                vec3(0.53 * r, 0.118 * r, h * 0.71),
                q,
            );
            block(
                &mut inlay,
                mid + Vec3::Z * (top * 0.71),
                vec3(0.46 * r, 0.034 * r, 0.011),
                q,
            );
            let pin = radial(lip + 0.051, top - 0.003, a);
            turned(
                &mut bosses,
                pin,
                16,
                &[(0.023, 0.), (0.023, 0.011), (0.017, 0.019), (0., 0.019)],
            );
        }
        let line = Vec3::Z * (top - 0.002);
        for rr in [r - 0.157, hub - 0.065] {
            let p = if rr < hub {
                line + Vec3::Z * 0.04
            } else {
                line
            };
            ring(&mut inlay, p, 112, rr - 0.008, rr + 0.008, 0.007, 0.003);
        }
        if self.teeth >= TRANSFER {
            ring(
                &mut bosses,
                line,
                128,
                lip + 0.115,
                lip + 0.142,
                0.016,
                0.007,
            );
            for i in 0..self.teeth {
                let a = TAU * i as f32 / self.teeth as f32;
                block(
                    &mut inlay,
                    radial(r - 0.189, top, a),
                    vec3(0.041, 0.014, 0.008),
                    Quat::from_rotation_z(a),
                );
            }
        }
        self.moving(scene, name, rim, metal);
        self.moving(scene, &format!("{name} engraving"), inlay, blue());
        self.moving(
            scene,
            &format!("{name} rivets"),
            bosses,
            if metal == gold() { silver() } else { gold() },
        );
    }
}

fn train() -> [Wheel; 8] {
    let center = Wheel {
        center: vec3(-1.18, 0.05, 0.),
        teeth: WHEEL,
        phase: -0.21,
        turns: 1.,
    };
    let pinion = center.engage(PINION, 0.40);
    let lower = pinion.engage(WHEEL, -1.10);
    let back = Wheel {
        center: pinion.center - Vec3::Z * 0.49,
        teeth: TRANSFER,
        ..pinion
    };
    [
        center,
        pinion,
        lower,
        center.engage(PINION, 2.56),
        center.engage(PINION, -2.28),
        lower.engage(PINION, 1.12),
        back,
        back.engage(PINION, -2.16),
    ]
}

fn bearings(scene: &mut Scene, wheels: &[Wheel]) {
    let mut shafts = Mesh::default();
    let mut collets = Mesh::default();
    let mut ruby = Mesh::default();
    let mut screws = Mesh::default();
    let mut slots = Mesh::default();
    for (i, wheel) in wheels.iter().enumerate() {
        if i == 6 {
            continue;
        }
        let c = wheel.center;
        let p = c + Vec3::Z * 0.212;
        turned(
            &mut shafts,
            c,
            48,
            &[(0.103, -1.35), (0.103, 0.26), (0., 0.26)],
        );
        ring(
            &mut collets,
            p - Vec3::Z * 0.045,
            48,
            0.098,
            0.206,
            0.079,
            0.019,
        );
        ring(
            &mut shafts,
            p + Vec3::Z * 0.023,
            48,
            0.075,
            0.151,
            0.057,
            0.019,
        );
        turned(
            &mut ruby,
            p,
            48,
            &[
                (0.112, 0.061),
                (0.11, 0.09),
                (0.084, 0.112),
                (0.055, 0.12),
                (0., 0.12),
            ],
        );
        turned(
            &mut shafts,
            p,
            32,
            &[(0.046, 0.119), (0.042, 0.128), (0., 0.131)],
        );
    }
    for (i, (x, y)) in [
        (-3.78, -0.31),
        (-1.35, 2.44),
        (0.13, 2.12),
        (1.02, -2.89),
        (3.51, 1.15),
        (4.23, 2.12),
        (-0.43, -2.31),
    ]
    .into_iter()
    .enumerate()
    {
        let c = vec3(x, y, -0.85);
        turned(
            &mut collets,
            c,
            40,
            &[(0.26, -0.44), (0.26, 0.04), (0.24, 0.061), (0., 0.061)],
        );
        turned(
            &mut screws,
            c,
            48,
            &[(0.188, 0.048), (0.188, 0.116), (0.164, 0.14), (0., 0.14)],
        );
        block(
            &mut slots,
            c + Vec3::Z * 0.141,
            vec3(0.323, 0.039, 0.01),
            Quat::from_rotation_z(i as f32 * 1.23),
        );
    }
    add(scene, "Polished pivots", shafts, silver(), false);
    add(scene, "Bearing cups", collets, gold(), false);
    add(
        scene,
        "Jewel bearings",
        ruby,
        finish(vec3(0.59, 0.012, 0.044), 0.17, 0.34),
        true,
    );
    add(scene, "Tempered screws", screws, blue(), false);
    add(
        scene,
        "Screw slots",
        slots,
        finish(Vec3::splat(0.005), 0.82, 0.),
        false,
    );
}

fn case(scene: &mut Scene) {
    let mut case = Mesh::default();
    let mut gilt = Mesh::default();
    let mut plate = Mesh::default();
    let rear = vec3(0., 0., -1.4);
    turned(
        &mut case,
        rear,
        128,
        &[(0., -0.13), (10., -0.13), (10., 0.12), (0., 0.12)],
    );
    for r in [1.12, 1.25, 2.49, 2.54, 2.74, 3.7, 4.12] {
        ring(
            &mut plate,
            rear + Vec3::Z * 0.11,
            128,
            r,
            r + 0.03,
            0.044,
            0.011,
        );
    }
    ring(
        &mut plate,
        rear + Vec3::Z * 0.10,
        160,
        4.46,
        5.25,
        1.02,
        0.073,
    );
    ring(
        &mut gilt,
        rear + Vec3::Z * 1.11,
        160,
        4.62,
        4.68,
        0.046,
        0.017,
    );
    for i in 0..180 {
        let t = TAU * i as f32 / 180.;
        let length = if i % 5 == 0 { 0.37 } else { 0.16 };
        block(
            &mut gilt,
            radial(4.76 + length * 0.5, -0.271, t),
            vec3(length, 0.025, 0.025),
            Quat::from_rotation_z(t),
        );
    }
    add(
        scene,
        "Main plate",
        case,
        satin(vec3(0.023, 0.038, 0.056), 0.48),
        false,
    );
    add(scene, "Recessed bezel", plate, blue(), false);
    add(scene, "Minute divisions", gilt, gold(), false);
}

fn camera(t: f32) -> Camera {
    let (s, c) = (TAU * t).sin_cos();
    Camera {
        target: vec3(0.10 * c, 0.055 * s, 0.),
        yaw: 0.19 + 0.078 * c,
        pitch: 0.365 + 0.054 * s,
        distance: 9.32,
        fov: 32.,
    }
}

pub fn animation() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.fps = 30;
    scene.end = FRAMES;
    scene.camera_curve = Interpolation::Linear;
    scene.camera = camera(0.);
    for i in 0..FRAMES {
        scene
            .camera_keys
            .insert(i + 1, camera(i as f32 / FRAMES as f32));
    }
    scene.sun = vec3(-0.8, 0.45, 0.68).normalize();
    scene.energy = 3.45;
    scene.ambient = 0.27;
    scene.background = vec3(0.013, 0.018, 0.024);
    scene.soft_highlights = true;
    scene.lights = vec![
        lamp(vec3(-3.5, -1.9, 4.6), vec3(1., 0.82, 0.62), 490., 1.25),
        lamp(vec3(3.1, 2.4, 2.8), vec3(0.53, 0.78, 1.), 395., 0.75),
        lamp(vec3(2.8, -3.1, 0.95), vec3(1., 0.50, 0.27), 152., 0.34),
    ];
    scene.vignette = 0.47;
    scene.focus = 9.32;
    scene.aperture = 0.15;
    case(&mut scene);
    let wheels = train();
    for (w, (name, mat, h)) in wheels.iter().zip([
        ("Centre wheel", gold(), 0.226),
        ("Transfer pinion", silver(), 0.286),
        ("Barrel", satin(vec3(0.80, 0.32, 0.113), 0.34), 0.252),
        ("Upper return", silver(), 0.218),
        ("Lower return", gold(), 0.23),
        ("Idler", silver(), 0.253),
        ("Rear transfer", gold(), 0.186),
        ("Rear pinion", silver(), 0.182),
    ]) {
        w.build(&mut scene, name, mat, h);
    }
    bearings(&mut scene, &wheels);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn station_and_movement_fit_the_gallery() {
        for scene in [still(), animation()] {
            scene.validate().unwrap();
            let count: usize = scene.objects.iter().map(|o| o.mesh.triangles.len()).sum();
            assert!((50_000..=175_000).contains(&count), "{count} triangles");
            assert!(scene.objects.len() <= 170);
            let mut names = std::collections::HashSet::new();
            let projection = scene.camera.view_projection(1.6);
            for object in &scene.objects {
                assert!(names.insert(&object.name));
                if matches!(
                    object.name.as_str(),
                    "West shell" | "East shell" | "Centre wheel"
                ) {
                    let model = object.matrix();
                    for p in &object.mesh.positions {
                        let ndc = projection.project_point3(model.transform_point3(*p));
                        assert!(ndc.x.abs() < 1. && ndc.y.abs() < 1. && (0.0..1.).contains(&ndc.z));
                    }
                }
            }
        }
    }

    #[test]
    fn pitch_circles_and_loop() {
        let scene = animation();
        let wheels = train();
        assert_eq!(scene.end, 4 * scene.fps);
        assert!(camera(1.).eye().distance(camera(0.).eye()) < 0.00001);
        for (i, j) in [(0, 1), (1, 2), (0, 3), (0, 4), (2, 5), (6, 7)] {
            let (a, b) = (wheels[i], wheels[j]);
            let d = b.center - a.center;
            assert!((d.length() - a.r() - b.r()).abs() < 0.00001);
            let theta = d.y.atan2(d.x);
            for frame in 0..=FRAMES {
                let t = frame as f32 / FRAMES as f32;
                let phase = (theta - a.angle(t)) * a.teeth as f32
                    + (theta + PI - b.angle(t)) * b.teeth as f32;
                assert!((phase.rem_euclid(TAU) - PI).abs() < 0.0001);
            }
        }
        for w in wheels {
            assert_eq!(w.turns.fract(), 0.);
            assert!(w.turns.abs() * (w.teeth as f32) < FRAMES as f32 * 0.5);
            let o = scene
                .objects
                .iter()
                .find(|o| o.transform.position == w.center && !o.keys.is_empty())
                .unwrap();
            for frame in 1..=FRAMES {
                let expected = w.angle((frame - 1) as f32 / FRAMES as f32);
                assert!((o.at(frame).rotation.z.to_radians() - expected).abs() < 0.00001);
            }
        }
    }
}
