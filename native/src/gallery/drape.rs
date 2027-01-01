//! A square of patterned silk above a porcelain form, in metres.
//! The cloth solver receives world-space vertices and an identity transform.
use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene, Texture},
};
use glam::{Quat, Vec2, Vec3, vec2, vec3};
use std::f32::consts::{PI, TAU};

const CELLS: u32 = 35;
const SIDE: f32 = 3.55;
const RADIUS: f32 = 0.86;

const INK: u32 = 0x112640;
const PETROL: u32 = 0x075269;
const JADE: u32 = 0x108987;
const MINT: u32 = 0x7ed4bf;
const GOLD: u32 = 0xe4aa51;
const CREAM: u32 = 0xffebbb;
const CORAL: u32 = 0xe36442;

fn paint(rgb: u32, roughness: f32, metallic: f32) -> Material {
    let linear = |shift: u32| (((rgb >> shift) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(linear(16), linear(8), linear(0)),
        roughness,
        metallic,
        ..Material::default()
    }
}

// Fold each sector onto a single petal. Two offset whorls share a fine
// gold outline and a contrasting vein, framed by a scalloped outer edge.
fn rosette(p: Vec2, corner: bool) -> u32 {
    let r = p.length();
    let petals = if corner { 16. } else { 12. };
    let angle = p.y.atan2(p.x) * petals / TAU;
    let sector = (angle - angle.round()).abs();
    let rim = 0.92 + 0.066 * (TAU * sector).cos() - r;
    if rim < 0. {
        return PETROL;
    }
    if rim < 0.018 {
        return GOLD;
    }
    if rim < 0.044 {
        return INK;
    }
    if rim < 0.055 {
        return CREAM;
    }
    if r < 0.095 {
        return if r < 0.065 { GOLD } else { INK };
    }
    if r < 0.155 {
        return if (sector - 0.25).abs() < 0.075 {
            INK
        } else {
            CREAM
        };
    }
    if r < 0.186 {
        return GOLD;
    }
    if r < 0.31 + 0.06 * (TAU * sector).cos() {
        return if r < 0.221 {
            CORAL
        } else if sector < 0.044 {
            GOLD
        } else {
            JADE
        };
    }
    for (t, length, width, fill) in [
        (sector, 0.851, 0.12, if corner { CORAL } else { MINT }),
        (
            0.5 - sector,
            0.743,
            0.092,
            if corner { CREAM } else { GOLD },
        ),
    ] {
        let (s, c) = (TAU * t / petals).sin_cos();
        let u = (r * c - 0.245) / (length - 0.245);
        let v = r * s;
        let margin = width * 4. * u * (1. - u) - v;
        if margin <= 0. {
            continue;
        }
        if margin < 0.013 {
            return GOLD;
        }
        if margin < 0.026 {
            return INK;
        }
        if v < 0.008 && u < 0.68 {
            return INK;
        }
        if ((u - 0.67) * 0.63).hypot(v) < 0.025 {
            return CORAL;
        }
        if margin > 0.062 {
            return if corner { CREAM } else { JADE };
        }
        return fill;
    }
    INK
}

fn motif(p: Vec2) -> u32 {
    let q = p.abs();
    let edge = 1. - q.max_element();
    if edge < 0.163 {
        // A mitered selvedge with a chain of nested lozenges.
        if edge < 0.016 {
            return CORAL;
        }
        if edge < 0.029 || (0.132..0.146).contains(&edge) {
            return GOLD;
        }
        if (0.037..0.043).contains(&edge) || (0.154..0.16).contains(&edge) {
            return CREAM;
        }
        let along = q.min_element() * 7.;
        let d = (along - along.round()).abs() * 2. + (edge - 0.087).abs() / 0.042;
        return if d < 0.28 {
            CREAM
        } else if d < 0.55 {
            CORAL
        } else if d < 0.80 {
            INK
        } else if d < 1.03 {
            GOLD
        } else if d < 1.30 {
            JADE
        } else {
            INK
        };
    }
    let corner = (q - 0.837) / 0.55;
    if corner.length_squared() < 1. {
        return rosette(corner, true);
    }
    if q.length_squared() < 0.58 * 0.58 {
        return rosette(q / 0.58, false);
    }
    // Diagonal jacquard field and staggered little four-point flowers.
    let cell = vec2(q.x + q.y, q.x - q.y) * 5.;
    let d = (cell - cell.round()).abs();
    if d.x * d.y < 0.004 && d.max_element() < 0.21 {
        return GOLD;
    }
    if d.length() < 0.103 {
        return MINT;
    }
    if d.min_element() < 0.022 {
        return 0x196977;
    }
    PETROL
}

fn weave(uv: Vec<Vec2>) -> Texture {
    const N: u32 = 1024;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            let p = (vec2(x as f32, y as f32) + 0.5) * (2. / N as f32) - 1.;
            let color = motif(p);
            // A three-over-one twill catches alternating warp and weft.
            let yarn = if (x / 3 + y / 3) % 4 == 0 { y } else { x };
            let light = [0.925, 1.058, 0.997][(yarn % 3) as usize]
                + ((x * 37 + y * 71 + x * y) % 23) as f32 * 0.002
                - 0.022;
            for shift in [16, 8, 0] {
                rgba.push((((color >> shift) & 255) as f32 * light) as u8);
            }
            rgba.push(255);
        }
    }
    Texture {
        finish: None,
        width: N,
        height: N,
        rgba,
        uv,
    }
}

fn silk() -> Object {
    let mut mesh = Mesh::default();
    let mut uv = Vec::new();
    let yaw = Quat::from_rotation_y(-0.41);
    for j in 0..=CELLS {
        for i in 0..=CELLS {
            let st = vec2(i as f32, j as f32) / CELLS as f32;
            let p = (st - 0.5) * SIDE;
            let wave = 0.032 * (5.1 * p.x + 2.2 * p.y).sin()
                + 0.022 * (4.7 * p.y - 1.6 * p.x + 0.8).cos()
                + 0.013 * (p.x * p.y * 3.6).sin();
            mesh.positions
                .push(vec3(-0.29, 2.48, -0.12) + yaw * vec3(p.x, wave, p.y));
            uv.push(st);
            if i < CELLS && j < CELLS {
                let a = j * (CELLS + 1) + i;
                let b = a + CELLS + 1;
                mesh.triangles.extend(if (i + j) % 2 == 0 {
                    [[a, b, b + 1], [a, b + 1, a + 1]]
                } else {
                    [[a, b, a + 1], [a + 1, b, b + 1]]
                });
            }
        }
    }
    let mut cloth = Object::new("Silk", mesh, true);
    cloth.material = paint(0xffffff, 0.48, 0.105);
    cloth.texture = Some(weave(uv).into());
    cloth
}

fn place(s: &mut Scene, name: &str, mesh: Mesh, position: Vec3, material: Material) {
    let mut o = Object::new(name, mesh, true);
    o.transform.position = position;
    o.material = material;
    s.objects.push(o);
}

// A continuous casting with three lobes. Its section follows the curve
// tangent and the frame closes exactly at the seam.
fn knot() -> Mesh {
    const N: u32 = 192;
    const M: u32 = 18;
    let mut band = Mesh::default();
    let path = |t: f32| {
        vec3(
            0.164 * (t.sin() + 2. * (2. * t).sin()),
            0.187 * (t.cos() - 2. * (2. * t).cos()),
            0.155 * (3. * t).sin(),
        )
    };
    for i in 0..N {
        let t = TAU * i as f32 / N as f32;
        let axis = (path(t + 0.001) - path(t - 0.001)).normalize();
        let right = axis.cross(Vec3::Z).normalize();
        let up = axis.cross(right);
        for j in 0..M {
            let (sn, cs) = (TAU * j as f32 / M as f32).sin_cos();
            band.positions
                .push(path(t) + right * (0.056 * cs) + up * (0.074 * sn));
            let a = i * M;
            let b = (i + 1) % N * M;
            let k = (j + 1) % M;
            band.triangles
                .extend([[a + j, a + k, b + j], [b + j, a + k, b + k]]);
        }
    }
    band
}

fn set(s: &mut Scene) {
    // The front is coplanar with the simulation floor. The cyclorama
    // only begins curving behind the props, well clear of the falling silk.
    let mut cove = Mesh::default();
    let mut profile: Vec<_> = (0..=59).map(|i| (8. - i as f32 * 0.2, 0.)).collect();
    for i in 1..=24 {
        let a = PI * 0.5 * i as f32 / 24.;
        profile.push((-3.8 - 1.45 * a.sin(), 1.45 * (1. - a.cos())));
    }
    profile.push((-5.25, 9.));
    for (z, y) in profile {
        let n = cove.positions.len() as u32;
        cove.positions.extend([vec3(-10., y, z), vec3(10., y, z)]);
        if n > 0 {
            cove.triangles
                .extend([[n - 2, n - 1, n], [n, n - 1, n + 1]]);
        }
    }
    let mut sweep = Object::new("Ombre sweep", cove, true);
    sweep.material = paint(0xffffff, 0.83, 0.);
    let peach = paint(0xdaa285, 0., 0.).color;
    let umber = paint(0x632937, 0., 0.).color;
    let pigment: Vec<_> = sweep
        .mesh
        .positions
        .iter()
        .map(|p| {
            let t = ((0.36 - p.z) / 5.45).clamp(0., 1.);
            peach.lerp(umber, t * t * (3. - 2. * t)).extend(1.)
        })
        .collect();
    sweep.vertex_colors = Some(pigment.into());
    s.objects.push(sweep);

    let brass = paint(0xe7b16a, 0.26, 0.82);
    let stone = Material {
        pattern: 2,
        frequency: 3.6,
        contrast: 0.32,
        ..paint(0xf1d3ad, 0.58, 0.)
    };
    let left = vec3(-2.69, 0., -2.51);
    let stand = Mesh::revolve(
        &[
            (0., 0.),
            (0.59, 0.),
            (0.625, 0.022),
            (0.625, 0.181),
            (0.606, 0.201),
            (0.571, 0.208),
            (0., 0.208),
        ],
        80,
        false,
    );
    place(s, "Travertine disc", stand, left, stone);
    let foot = Mesh::revolve(
        &[
            (0., 0.),
            (0.31, 0.),
            (0.31, 0.025),
            (0.23, 0.047),
            (0.21, 0.115),
            (0., 0.115),
        ],
        64,
        false,
    );
    place(s, "Loop foot", foot, left + Vec3::Y * 0.208, brass);
    place(s, "Cast brass knot", knot(), left + Vec3::Y * 0.929, brass);
    vase(s, brass);
}

fn vase(s: &mut Scene, brass: Material) {
    let center = vec3(2.16, 0., -2.63);
    let mut vase = Mesh::revolve(
        &[
            (0., 0.),
            (0.25, 0.),
            (0.27, 0.022),
            (0.29, 0.108),
            (0.36, 0.325),
            (0.375, 0.49),
            (0.34, 0.64),
            (0.25, 0.766),
            (0.147, 0.846),
            (0.124, 0.89),
            (0.124, 1.08),
            (0.102, 1.08),
            (0.101, 0.88),
            (0., 0.77),
        ],
        160,
        false,
    );
    for p in &mut vase.positions {
        let flute = (40. * p.z.atan2(p.x)).cos() * 0.009 * (PI * p.y / 0.9).sin().max(0.);
        *p += vec3(p.x, 0., p.z).normalize_or_zero() * flute;
    }
    place(
        s,
        "Fluted oxblood vase",
        vase,
        center,
        paint(0x651f26, 0.31, 0.12),
    );
    let lip = Mesh::revolve(
        &[(0.1, 1.061), (0.13, 1.061), (0.13, 1.09), (0.1, 1.09)],
        64,
        true,
    );
    place(s, "Gilt lip", lip, center, brass);
    let mut twigs = Mesh::default();
    let mut leaves = Mesh::default();
    for (i, end) in [
        vec3(-0.56, 1.72, 0.07),
        vec3(0.08, 1.99, -0.17),
        vec3(0.56, 1.58, 0.13),
    ]
    .into_iter()
    .enumerate()
    {
        let stem = |t: f32| {
            let bend = vec3(end.x, 0., end.z) * (t * t * 0.44 + t * 0.56);
            vec3(0., 0.946 + t * (end.y - 0.946), 0.) + bend
        };
        for j in 0..12 {
            let a = stem(j as f32 / 12.);
            let b = stem((j + 1) as f32 / 12.);
            let rot = Quat::from_rotation_arc(Vec3::Y, (b - a).normalize());
            let base = twigs.positions.len() as u32;
            let mut rod =
                Mesh::revolve(&[(0.009, 0.), (0.009, (b - a).length() + 0.002)], 6, false);
            twigs
                .positions
                .extend(rod.positions.drain(..).map(|p| a + rot * p));
            twigs
                .triangles
                .extend(rod.triangles.into_iter().map(|face| face.map(|k| k + base)));
            if j < 3 {
                continue;
            }
            let t = (j as f32 + 0.6) / 12.;
            let root = stem(t);
            let sign = if (i + j) % 2 == 0 { 1. } else { -1. };
            let tilt = 1.7 * i as f32 + 0.64 * j as f32;
            let tip = vec3(
                sign * (0.20 + 0.042 * tilt.cos()),
                0.07 + 0.14 * t,
                0.131 * tilt.sin(),
            );
            let axis = tip.cross(vec3(0., 0.58, 1.)).normalize();
            for k in 0..=8 {
                let u = k as f32 / 8.;
                let width = 0.001 + 0.044 * (PI * u).sin();
                let mid = root + tip * u + Vec3::Y * (0.21 * u * (1. - u));
                let row = leaves.positions.len() as u32;
                leaves.positions.extend([
                    mid - axis * width,
                    mid + Vec3::Z * width * 0.4,
                    mid + axis * width,
                ]);
                if k > 0 {
                    for n in [row, row + 1] {
                        leaves
                            .triangles
                            .extend([[n - 3, n - 2, n], [n, n - 2, n + 1]]);
                    }
                }
            }
        }
    }
    place(s, "Olive stems", twigs, center, paint(0x493124, 0.75, 0.));
    place(s, "Olive leaves", leaves, center, paint(0x415137, 0.52, 0.));
}

pub fn drape() -> Scene {
    let mut s = Scene::empty();
    s.fps = 30;
    s.end = 96;
    s.grid = false;
    s.soft_highlights = true;
    s.export_samples = 8;
    s.shutter = 144;
    s.local_shadows = true;
    s.vignette = 0.28;
    s.camera = Camera {
        target: vec3(0., 1.44, 0.),
        yaw: -0.086,
        pitch: 0.487,
        distance: 8.97,
        fov: 28.,
    };
    s.camera_keys.insert(1, s.camera);
    s.camera_keys.insert(
        35,
        Camera {
            target: vec3(-0.13, 0.89, 0.),
            yaw: 0.016,
            pitch: 0.31,
            distance: 7.37,
            fov: 28.,
        },
    );
    s.camera_keys.insert(
        96,
        Camera {
            target: vec3(-0.14, 0.83, 0.),
            yaw: 0.104,
            pitch: 0.226,
            distance: 6.48,
            fov: 28.,
        },
    );
    s.objects.push(silk());
    let mut form = Object::new("Form", Mesh::sphere(), true);
    form.transform.position = Vec3::Y * RADIUS;
    form.transform.scale = Vec3::splat(RADIUS);
    form.material = paint(0xffedcb, 0.29, 0.065);
    s.objects.push(form);
    set(&mut s);
    s.sun = vec3(-0.87, 0.91, 0.41).normalize();
    s.energy = 2.03;
    s.ambient = 0.145;
    for (position, target, color, power, radius, angle) in [
        (
            vec3(-3.65, 4.3, 2.9),
            Vec3::Y,
            vec3(1., 0.91, 0.82),
            144.,
            0.94,
            106.,
        ),
        (
            vec3(2.6, 3.6, -2.6),
            Vec3::Y,
            vec3(1., 0.78, 0.54),
            107.,
            0.64,
            95.,
        ),
        (
            vec3(1.8, 1.4, 3.7),
            Vec3::Y,
            vec3(0.58, 0.79, 1.),
            34.,
            0.88,
            106.,
        ),
    ] {
        s.lights.push(Light {
            position,
            color,
            power,
            radius,
            angle,
            direction: (target - position).normalize(),
            visible: true,
        });
    }
    s
}
