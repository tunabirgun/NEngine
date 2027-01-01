//! Native interpretation of the tabletop in showcase/lighting_study.js.
//! Profiles and workshop dimensions below are in millimetres, the scene is in metres.
use crate::{
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene},
};
use glam::{Vec3, vec3};
use std::f32::consts::{PI, TAU};

fn finish(rgb: u32, roughness: f32, metallic: f32) -> Material {
    let linear = |shift: u32| {
        let c = ((rgb >> shift) & 255) as f32 / 255.;
        if c < 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    Material {
        color: vec3(linear(16), linear(8), linear(0)),
        roughness,
        metallic,
        emission: 0.,
        ..Default::default()
    }
}

fn brass() -> Material {
    finish(0xe5b461, 0.28, 0.68)
}
fn glaze() -> Material {
    finish(0x267b72, 0.21, 0.04)
}
fn china() -> Material {
    finish(0xf0e5ce, 0.28, 0.)
}

fn add(scene: &mut Scene, name: &str, mut mesh: Mesh, origin: Vec3, mat: Material) {
    for point in &mut mesh.positions {
        *point *= 0.001;
    }
    let mut object = Object::new(name, mesh, true);
    object.transform.position = origin * 0.001;
    object.material = mat;
    scene.objects.push(object);
}

fn append(dst: &mut Mesh, mesh: Mesh, offset: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions
        .extend(mesh.positions.iter().map(|p| *p + offset));
    dst.triangles
        .extend(mesh.triangles.iter().map(|face| face.map(|i| i + base)));
}

// Open-ended profiles may collapse either end to a single pole. Closed ones
// wrap the last row back to the first, keeping seam normals continuous.
fn loft(rows: Vec<Vec<Vec3>>, closed: bool) -> Mesh {
    let mut mesh = Mesh::default();
    let mut starts = Vec::new();
    for row in rows {
        starts.push((mesh.positions.len() as u32, row.len() as u32));
        mesh.positions.extend(row);
    }
    if closed {
        starts.push(starts[0]);
    }
    for pair in starts.windows(2) {
        let (i, n) = pair[0];
        let (j, m) = pair[1];
        for s in 0..n.max(m) {
            let (a, b) = (i + s % n, j + s % m);
            let (c, d) = (j + (s + 1) % m, i + (s + 1) % n);
            if b != c {
                mesh.triangles.push([a, b, c]);
            }
            if d != a {
                mesh.triangles.push([a, c, d]);
            }
        }
    }
    mesh
}

fn turned(profile: &[(f32, f32)], sides: usize, closed: bool) -> Mesh {
    let rows = profile
        .iter()
        .map(|&(radius, y)| {
            if radius == 0. {
                return vec![Vec3::Y * y];
            }
            (0..sides)
                .map(|i| {
                    let (s, c) = (TAU * i as f32 / sides as f32).sin_cos();
                    vec3(radius * c, y, radius * s)
                })
                .collect()
        })
        .collect();
    loft(rows, closed)
}

fn ring(radius: f32, thickness: f32) -> Mesh {
    let profile: Vec<_> = (0..10)
        .map(|i| {
            let (s, c) = (i as f32 * TAU / 10.).sin_cos();
            (radius + thickness * c, thickness * s)
        })
        .collect();
    turned(&profile, 72, true)
}

fn bead(radius: f32, height: f32, sides: usize) -> Mesh {
    let profile: Vec<_> = (0..=12)
        .map(|i| {
            let (s, c) = (PI * i as f32 / 12.).sin_cos();
            (radius * s.max(0.), -height * c)
        })
        .collect();
    turned(&profile, sides, false)
}

fn sweep(path: &[Vec3], start: f32, end: f32, sides: usize) -> Mesh {
    let mut rows = vec![vec![path[0]]];
    for (i, &p) in path.iter().enumerate() {
        let axis = (path[(i + 1).min(path.len() - 1)] - path[i.saturating_sub(1)]).normalize();
        let u = axis.cross(Vec3::Z).normalize();
        let v = u.cross(axis);
        let radius = start + (end - start) * i as f32 / (path.len() - 1) as f32;
        rows.push(
            (0..sides)
                .map(|j| {
                    let (s, c) = (j as f32 * TAU / sides as f32).sin_cos();
                    p + (u * c + v * s) * radius
                })
                .collect(),
        );
    }
    rows.push(vec![*path.last().unwrap()]);
    loft(rows, false)
}

fn block(width: f32, height: f32, depth: f32) -> Mesh {
    let scale = vec3(width, height, depth) * 0.5;
    let mut m = Mesh::cube();
    for p in &mut m.positions {
        *p *= scale;
    }
    m
}

// A constant-radius fillet even on the thin boards of a book.
fn board(width: f32, height: f32, depth: f32, radius: f32) -> Mesh {
    let half = vec3(width, height, depth) * 0.5;
    let core = half - Vec3::splat(radius);
    let mut mesh = Mesh::default();
    let mut indices = std::collections::HashMap::new();
    const LAST: u32 = 7;
    for axis in 0..3 {
        for side in [0, LAST] {
            for u in 0..LAST {
                for v in 0..LAST {
                    let [a, b, c, d] =
                        [(u, v), (u + 1, v), (u + 1, v + 1), (u, v + 1)].map(|(x, y)| {
                            let mut key = [side, x, y];
                            key.rotate_right(axis);
                            *indices.entry(key).or_insert_with(|| {
                                let local = Vec3::from_array(key.map(|i| {
                                    if i < 4 {
                                        (i as f32 - 3.) / 3.
                                    } else {
                                        (i as f32 - 4.) / 3.
                                    }
                                }));
                                let sign =
                                    Vec3::from_array(key.map(|i| if i < 4 { -1. } else { 1. }));
                                mesh.positions
                                    .push(sign * core + local.normalize() * radius);
                                mesh.positions.len() as u32 - 1
                            })
                        });
                    if side == 0 {
                        mesh.triangles.extend([[a, c, b], [a, d, c]]);
                    } else {
                        mesh.triangles.extend([[a, b, c], [a, c, d]]);
                    }
                }
            }
        }
    }
    mesh
}

fn vase(scene: &mut Scene, origin: Vec3) {
    let mut body = turned(
        &[
            (0., 0.),
            (72., 0.),
            (76., 0.5),
            (78., 2.),
            (79., 5.),
            (78., 8.),
            (74., 12.),
            (74., 15.),
            (83., 26.),
            (96., 45.),
            (105., 62.),
            (113., 81.),
            (119., 102.),
            (123., 124.),
            (125., 145.),
            (124.5, 162.),
            (122., 182.),
            (118., 198.),
            (113., 214.),
            (105., 229.),
            (93., 243.),
            (80., 254.),
            (64., 266.),
            (55., 274.),
            (50., 282.),
            (47., 291.),
            (45.5, 302.),
            (45., 328.),
            (45.5, 345.),
            (47., 352.),
            (52., 358.),
            (53., 361.),
            (53., 364.),
            (51., 366.),
            (47., 366.),
            (44., 364.),
            (41., 356.),
            (39., 346.),
            (39., 302.),
            (42., 283.),
            (48., 272.),
            (74., 249.),
            (98., 226.),
            (111., 197.),
            (117., 151.),
            (112., 107.),
            (96., 63.),
            (69., 22.),
            (56., 19.),
            (0., 19.),
        ],
        144,
        false,
    );
    for point in &mut body.positions {
        let t = ((point.y - 15.) / 255.).clamp(0., 1.);
        let flute = (point.z.atan2(point.x) * 24.).cos() * (t * PI).sin().powi(2);
        let scale = 1. + 0.006 * flute;
        point.x *= scale;
        point.z *= scale;
    }
    add(scene, "Celadon vase", body, origin, glaze());
    let mut gilt = Mesh::default();
    for (y, r, t) in [
        (362., 54., 1.8),
        (338., 46., 0.8),
        (333., 46., 0.8),
        (6., 79.5, 0.9),
    ] {
        append(&mut gilt, ring(r, t), Vec3::Y * y);
    }
    add(scene, "Vase goldwork", gilt, origin, brass());
}

fn leaf(start: Vec3, tip: Vec3, width: f32, twist: f32) -> Mesh {
    let axis = (tip - start).normalize();
    let side = glam::Quat::from_axis_angle(axis, twist) * Vec3::Z.cross(axis).normalize();
    let normal = axis.cross(side);
    let mut rows = vec![vec![start]];
    for i in 1..10 {
        let t = i as f32 / 10.;
        let w = (PI * t).sin().powf(0.84) * width;
        let center = start.lerp(tip, t) + normal * (t * t * width * 0.64);
        rows.push(
            (0..10)
                .map(|j| {
                    let (s, c) = (TAU * j as f32 / 10.).sin_cos();
                    center + side * (w * c) + normal * (w * (0.30 * c.abs() - 0.115 * s))
                })
                .collect(),
        );
    }
    rows.push(vec![tip + normal * (width * 0.64)]);
    loft(rows, false)
}

fn branches(scene: &mut Scene, origin: Vec3) {
    let mut stems = Mesh::default();
    let mut leaves = [Mesh::default(), Mesh::default(), Mesh::default()];
    let mut fruit = Mesh::default();
    for (b, (x, y, z, dx, dz)) in [
        (-224., 554., 15., -14., 4.),
        (-70., 654., -65., -5., -9.),
        (144., 638., 13., 6., 1.),
        (241., 511., 61., 16., 7.),
    ]
    .into_iter()
    .enumerate()
    {
        let point = |t: f32| vec3(dx + x * t * t, 348. + (y - 348.) * t, dz + z * t);
        let mut path = vec![vec3(dx, 256., dz)];
        path.extend((0..=16).map(|i| point(i as f32 / 16.)));
        append(&mut stems, sweep(&path, 2.3, 1.25, 8), Vec3::ZERO);
        for j in 0..10 {
            let t = 0.16 + 0.083 * j as f32;
            let p = point(t);
            let side = if j % 2 == 0 { -1. } else { 1. };
            let phase = (b * 7 + j) as f32;
            let angle = x * 0.0022 + side * (0.89 + 0.23 * phase.sin());
            let direction = vec3(angle.sin(), angle.cos(), 0.52 * (phase * 2.2).cos()).normalize();
            let len = 72. - 20. * t + 4. * phase.cos();
            let tip = p + direction * len;
            append(
                &mut leaves[(j + 2 * b) % 3],
                leaf(p, tip, 11. - 2.5 * t, phase.cos() * 0.97),
                Vec3::ZERO,
            );
            if (b + j) % 4 == 1 {
                let berry = p + vec3(-side * 6., -3., 10.);
                append(&mut stems, sweep(&[p, berry], 1.15, 0.85, 6), Vec3::ZERO);
                append(&mut fruit, bead(8.5, 10.5, 16), berry);
            }
        }
        let tip = point(1.);
        let extension = (tip - point(0.95)).normalize() * 47.;
        append(
            &mut leaves[b % 3],
            leaf(tip, tip + extension, 8., 0.55),
            Vec3::ZERO,
        );
    }
    add(
        scene,
        "Olive stems",
        stems,
        origin,
        finish(0x66522e, 0.78, 0.),
    );
    for (mesh, (name, color)) in leaves.into_iter().zip([
        ("Olive leaves", 0x596d2e),
        ("New leaves", 0x95a859),
        ("Silver leaves", 0x73864e),
    ]) {
        add(scene, name, mesh, origin, finish(color, 0.67, 0.));
    }
    add(
        scene,
        "Sea buckthorn berries",
        fruit,
        origin,
        finish(0xeb5e13, 0.42, 0.),
    );
}

fn book(scene: &mut Scene, title: &str, dims: Vec3, bottom: f32, angle: f32, color: u32) {
    let (w, h, d) = (dims.x, dims.y, dims.z);
    let position = vec3(162., bottom, -89.);
    let add_part = |scene: &mut Scene, part: &str, m: Mesh, material: Material| {
        add(scene, &format!("{title} {part}"), m, position, material);
        scene.objects.last_mut().unwrap().transform.rotation.y = angle;
    };
    let mut cover = Mesh::default();
    for y in [2.5, h - 2.5] {
        append(&mut cover, board(w, 5., d - 12., 1.8), vec3(0., y, -6.));
    }
    append(
        &mut cover,
        board(w, h, 14., 5.),
        vec3(0., h * 0.5, d * 0.5 - 5.),
    );
    add_part(scene, "binding", cover, finish(color, 0.48, 0.));
    let mut paper = Mesh::default();
    append(
        &mut paper,
        board(w - 12., h - 10., d - 19., 1.),
        vec3(0., h * 0.5, -2.5),
    );
    add_part(scene, "pages", paper, finish(0xe4cda0, 0.86, 0.));
    let mut gilding = Mesh::default();
    for side in [-1., 1.] {
        for inset in [25., 32., 62.] {
            let x = side * (w * 0.5 - inset);
            append(
                &mut gilding,
                board(2.3, h - 8., 1.4, 0.6),
                vec3(x, h * 0.5, d * 0.5 + 2.5),
            );
        }
        for y in [8., h - 8.] {
            append(
                &mut gilding,
                block(w * 0.5 - 84., 1., 0.65),
                vec3(side * (w * 0.25 - 24.), y, d * 0.5 + 2.28),
            );
        }
    }
    let center = vec3(0., h * 0.5, d * 0.5 + 2.48);
    let mut medallion = ring(h * 0.205, 0.85);
    for p in &mut medallion.positions {
        *p = vec3(p.x * 1.38, p.z, -p.y);
    }
    append(&mut gilding, medallion, center);
    let mut diamond = block(7., 7., 0.75);
    for p in &mut diamond.positions {
        *p = glam::Quat::from_rotation_z(PI * 0.25) * *p;
        p.x *= 1.4;
    }
    append(&mut gilding, diamond, center);
    add_part(scene, "tooling", gilding, brass());
}

fn caddy(scene: &mut Scene, origin: Vec3) {
    let mut shell = turned(
        &[
            (0., 0.),
            (67., 0.),
            (72., 1.),
            (76., 4.),
            (78.5, 9.),
            (79., 14.),
            (79., 23.),
            (79., 29.),
            (79., 119.),
            (79., 126.),
            (79., 145.),
            (78., 149.),
            (75., 154.),
            (69., 158.),
            (61., 161.),
            (60., 164.),
            (60., 171.),
            (58., 172.),
            (0., 172.),
        ],
        192,
        false,
    );
    for p in &mut shell.positions {
        if p.y >= 29. && p.y <= 119. {
            let scale = 1. - 0.012 * (1. + (48. * p.x.atan2(p.z)).cos());
            p.x *= scale;
            p.z *= scale;
        }
    }
    add(
        scene,
        "Fluted tea caddy",
        shell,
        origin,
        finish(0xc98b45, 0.32, 0.66),
    );
    let mut detail = Mesh::default();
    for y in [14., 22., 128., 136., 143.] {
        append(&mut detail, ring(79.6, 1.25), Vec3::Y * y);
    }
    add(scene, "Caddy mouldings", detail, origin, brass());
    add(
        scene,
        "Brass lid",
        turned(
            &[
                (0., 172.),
                (64., 172.),
                (67., 173.),
                (67., 176.),
                (66., 177.),
                (66., 181.),
                (64., 184.),
                (57., 185.),
                (53., 185.),
                (52., 184.),
                (26., 184.),
                (23., 186.),
                (20., 187.),
                (0., 187.),
            ],
            80,
            false,
        ),
        origin,
        brass(),
    );
    add(
        scene,
        "Ebony finial",
        turned(
            &[
                (0., 187.),
                (10., 187.),
                (11., 189.),
                (9., 192.),
                (10., 195.),
                (15., 198.),
                (16., 203.),
                (14., 208.),
                (10., 211.),
                (5., 213.),
                (0., 213.5),
            ],
            36,
            false,
        ),
        origin,
        finish(0x291b18, 0.24, 0.),
    );
}

fn tea(scene: &mut Scene, origin: Vec3) {
    let saucer = turned(
        &[
            (0., 0.),
            (47., 0.),
            (51., 0.5),
            (54., 2.),
            (57., 3.),
            (72., 5.),
            (96., 11.),
            (108., 15.),
            (112., 17.),
            (113., 19.),
            (112., 20.5),
            (109., 21.),
            (105., 20.),
            (94., 16.),
            (74., 10.),
            (57., 7.),
            (0., 7.),
        ],
        80,
        false,
    );
    add(scene, "Porcelain saucer", saucer, origin, china());
    add(
        scene,
        "Saucer pinstripe",
        ring(111., 0.95),
        origin + Vec3::Y * 21.,
        brass(),
    );
    let mut cup = turned(
        &[
            (0., 7.),
            (31., 7.),
            (34., 7.5),
            (35., 9.),
            (35., 13.),
            (36., 15.),
            (44., 20.),
            (49., 25.),
            (54., 32.),
            (57., 40.),
            (59., 48.),
            (61., 60.),
            (62., 77.),
            (63., 99.),
            (62.5, 101.),
            (61., 102.),
            (59., 101.),
            (58., 99.),
            (57., 78.),
            (56., 61.),
            (54., 49.),
            (50., 38.),
            (44., 29.),
            (36., 24.),
            (26., 21.),
            (0., 21.),
        ],
        80,
        false,
    );
    let p0 = vec3(61., 83., 0.);
    let p1 = vec3(116., 98., 0.);
    let p2 = vec3(101., 47., 0.);
    let p3 = vec3(56., 39., 0.);
    let path: Vec<_> = (0..=28)
        .map(|i| {
            let t = i as f32 / 28.;
            let u = 1. - t;
            p0 * u.powi(3) + p1 * (3. * u * u * t) + p2 * (3. * u * t * t) + p3 * t.powi(3)
        })
        .collect();
    append(&mut cup, sweep(&path, 5., 4., 14), Vec3::ZERO);
    add(scene, "Porcelain teacup", cup, origin, china());
    add(
        scene,
        "Gilt rim",
        ring(61., 1.15),
        origin + Vec3::Y * 102.,
        brass(),
    );
    let mut stripes = Mesh::default();
    for (y, r) in [(88., 62.85), (93., 63.05)] {
        append(&mut stripes, ring(r, 0.95), Vec3::Y * y);
    }
    add(scene, "Celadon stripes", stripes, origin, glaze());
    let tea = turned(
        &[
            (0., 84.),
            (56.9, 84.),
            (57.3, 86.5),
            (56., 86.),
            (53., 85.7),
            (0., 85.7),
        ],
        80,
        false,
    );
    add(scene, "Black tea", tea, origin, finish(0x6c2c10, 0.17, 0.));
}

fn citrus(scene: &mut Scene, origin: Vec3, second: bool) {
    let mut orange = turned(
        &[
            (0., 2.),
            (8., 0.5),
            (14., 0.),
            (22., 1.5),
            (35., 7.),
            (47., 16.),
            (58., 29.),
            (63., 42.),
            (65., 56.),
            (64., 68.),
            (60., 81.),
            (53., 93.),
            (43., 103.),
            (30., 111.),
            (19., 114.),
            (12., 115.),
            (8., 114.),
            (5., 112.),
            (0., 111.),
        ],
        72,
        false,
    );
    for p in &mut orange.positions {
        let theta = p.x.atan2(p.z);
        let scale = 1. + 0.014 * (9. * theta).cos() + 0.006 * (17. * theta + p.y * 0.19).sin();
        p.x *= scale;
        p.z *= scale * 0.985;
    }
    let (label, skin, tip) = if second {
        ("Tangerine", 0xf18618, vec3(42., 144., -12.))
    } else {
        ("Clementine", 0xeb6815, vec3(-53., 137., -12.))
    };
    add(scene, label, orange, origin, finish(skin, 0.56, 0.));
    let mut green = leaf(
        vec3(0., 119., 0.),
        tip,
        14.,
        if second { 0.68 } else { -0.68 },
    );
    append(&mut green, bead(8.5, 2.8, 16), vec3(0., 114., 0.));
    append(
        &mut green,
        sweep(&[Vec3::Y * 114., Vec3::Y * 121.], 2.55, 1.8, 8),
        Vec3::ZERO,
    );
    add(
        scene,
        &format!("{label} leaf"),
        green,
        origin,
        finish(0x536927, 0.69, 0.),
    );
}

fn table(scene: &mut Scene) {
    add(
        scene,
        "Oak tabletop",
        board(1980., 68., 890., 8.),
        vec3(0., -34.2, 0.),
        finish(0x865837, 0.58, 0.),
    );
    add(
        scene,
        "Walnut apron",
        board(1850., 146., 822., 6.),
        vec3(0., -141.2, 0.),
        finish(0x502e20, 0.51, 0.),
    );
    add(
        scene,
        "Table inlay",
        board(1840., 4., 2., 0.8),
        vec3(0., -87., 411.8),
        brass(),
    );

    // Continuous strips share boundary coordinates across colour changes.
    let mut veneers = [
        Mesh::default(),
        Mesh::default(),
        Mesh::default(),
        Mesh::default(),
    ];
    const BANDS: usize = 86;
    const STEPS: usize = 42;
    let point = |i: usize, j: usize| {
        let x = i as f32 / STEPS as f32;
        let z = j as f32 / BANDS as f32;
        let wave = (12. * x + z * 8.).sin() * 3.5 + (23. * x - 14. * z).sin() * 1.9;
        let variation = (j as f32 * 9.41).sin() * 2.6;
        let offset = (wave + variation) * (z * PI).sin();
        vec3(1964. * x - 982., 0., 874. * z - 437. + offset)
    };
    for j in 0..BANDS {
        let mesh = &mut veneers[(j * 73 + j * j * 19 + j / 3) % 4];
        let base = mesh.positions.len() as u32;
        for i in 0..=STEPS {
            mesh.positions.extend([point(i, j), point(i, j + 1)]);
            if i < STEPS {
                let a = base + 2 * i as u32;
                mesh.triangles
                    .extend([[a, a + 1, a + 2], [a + 1, a + 3, a + 2]]);
            }
        }
    }
    for (i, (mesh, color)) in veneers
        .into_iter()
        .zip([0x936544, 0x946747, 0x996a48, 0x906343])
        .enumerate()
    {
        add(
            scene,
            &format!("Oak grain {}", i + 1),
            mesh,
            Vec3::ZERO,
            finish(color, 0.57, 0.),
        );
    }
}

fn arcade(scene: &mut Scene) {
    let sandstone = finish(0xd1bd99, 0.85, 0.);
    let stone = finish(0xad9d89, 0.88, 0.);
    add(
        scene,
        "Plaster reveal",
        board(900., 1620., 235., 9.),
        vec3(-1140., 345., -742.),
        sandstone,
    );
    add(
        scene,
        "Sill",
        board(3040., 44., 246., 5.),
        vec3(0., 56., -791.),
        finish(0xe4d6ba, 0.55, 0.),
    );
    add(
        scene,
        "Parapet",
        board(3040., 540., 182., 5.),
        vec3(0., -236., -791.),
        stone,
    );
    let mut pillars = Mesh::default();
    for x in [-830., 790.] {
        let shape = turned(
            &[
                (0., -180.),
                (124., -180.),
                (124., -130.),
                (111., -119.),
                (109., -100.),
                (119., -89.),
                (119., -74.),
                (108., -64.),
                (101., -50.),
                (99., -20.),
                (92., 840.),
                (100., 854.),
                (100., 880.),
                (0., 880.),
            ],
            48,
            false,
        );
        append(&mut pillars, shape, Vec3::X * x);
    }
    add(
        scene,
        "Near columns",
        pillars,
        vec3(0., 180., -1060.),
        sandstone,
    );
    let mut colonnade = Mesh::default();
    for i in -3..=2 {
        let x = i as f32 * 890. + 240.;
        let shaft = turned(
            &[
                (0., -720.),
                (80., -720.),
                (68., 91.),
                (74., 101.),
                (74., 115.),
                (91., 126.),
                (91., 141.),
                (0., 141.),
            ],
            36,
            false,
        );
        append(&mut colonnade, shaft, Vec3::X * x);
    }
    add(
        scene,
        "Garden colonnade",
        colonnade,
        vec3(0., 0., -2120.),
        finish(0xa3a396, 0.85, 0.),
    );
    let mut arches = Mesh::default();
    for i in -3..=1 {
        let mut arch = Mesh::default();
        for step in 0..=36 {
            let a = step as f32 * PI / 36.;
            let x = 354. * a.cos();
            let y = 141. + 354. * a.sin();
            let base = arch.positions.len() as u32;
            arch.positions.extend([
                vec3(x, y, 72.),
                vec3(x, 740., 72.),
                vec3(x, 740., -72.),
                vec3(x, y, -72.),
            ]);
            if step > 0 {
                for j in 0..4 {
                    let a = base + j;
                    let b = base + (j + 1) % 4;
                    arch.triangles.extend([[a - 4, b - 4, b], [a - 4, b, a]]);
                }
            }
        }
        append(&mut arches, arch, Vec3::X * (i as f32 * 890. + 685.));
    }
    for i in -3..=2 {
        append(
            &mut arches,
            block(182., 599., 144.),
            vec3(i as f32 * 890. + 240., 440.5, 0.),
        );
    }
    add(
        scene,
        "Arcade",
        arches,
        vec3(0., 0., -2120.),
        finish(0xc6c5b6, 0.9, 0.),
    );
    scene.objects.last_mut().unwrap().smooth = false;
    // Low, distant bands keep the window recess distinct from the foreground.
    add(
        scene,
        "Garden wall",
        board(5200., 820., 270., 8.),
        vec3(0., -690., -2820.),
        finish(0x78948a, 0.85, 0.),
    );
}

pub fn loggia() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.camera = Camera {
        target: vec3(0., 0.28, 0.),
        yaw: 10_f32.to_radians(),
        pitch: 16_f32.to_radians(),
        distance: 2.58,
        fov: 21.4,
    };
    scene.sun = vec3(-0.82, 0.91, 0.4).normalize();
    scene.energy = 3.6;
    scene.ambient = 0.34;
    scene.background = vec3(0.49, 0.64, 0.68);
    let vase_origin = vec3(-285., 0., -112.);
    vase(&mut scene, vase_origin);
    branches(&mut scene, vase_origin);
    book(
        &mut scene,
        "Atlas",
        vec3(398., 59., 248.),
        0.,
        -5.,
        0x823c2d,
    );
    book(
        &mut scene,
        "Journal",
        vec3(360., 42., 227.),
        59.,
        4.,
        0x493229,
    );
    caddy(&mut scene, vec3(197., 101., -101.));
    tea(&mut scene, vec3(-43., 0., 210.));
    citrus(&mut scene, vec3(367., 0., 191.), false);
    citrus(&mut scene, vec3(488., 0., 118.), true);
    table(&mut scene);
    arcade(&mut scene);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scene_budget_and_framing() {
        let scene = loggia();
        scene.validate().unwrap();
        let mut names = std::collections::HashSet::new();
        let mut triangles = 0;
        let mut tabletop_objects = true;
        let camera = scene.camera.view_projection(1.6);
        for obj in &scene.objects {
            assert!(names.insert(obj.name.as_str()));
            triangles += obj.mesh.triangles.len();
            if obj.name == "Oak tabletop" {
                tabletop_objects = false;
            }
            if !tabletop_objects {
                continue;
            }
            let model = obj.matrix();
            for p in &obj.mesh.positions {
                let ndc = camera.project_point3(model.transform_point3(*p));
                assert!(
                    ndc.x.abs() < 0.97 && ndc.y.abs() < 0.97 && (0.0..1.0).contains(&ndc.z),
                    "{} lies outside the camera margin: {ndc}",
                    obj.name
                );
            }
        }
        assert!(triangles < 180_000, "{triangles} triangles");
    }

    #[test]
    fn tabletop_contacts_and_clearances() {
        let scene = loggia();
        let bounds = |name: &str| {
            scene
                .objects
                .iter()
                .find(|o| o.name == name)
                .unwrap()
                .bounds()
        };
        for name in [
            "Celadon vase",
            "Atlas binding",
            "Porcelain saucer",
            "Clementine",
            "Tangerine",
        ] {
            assert!(bounds(name).0.y.abs() < 1e-5, "{name}");
        }
        for (lower, upper) in [
            ("Atlas binding", "Journal binding"),
            ("Journal binding", "Fluted tea caddy"),
            ("Fluted tea caddy", "Brass lid"),
            ("Brass lid", "Ebony finial"),
        ] {
            assert!(
                (bounds(lower).1.y - bounds(upper).0.y).abs() < 1e-5,
                "{upper}"
            );
        }
        assert!(bounds("Celadon vase").1.x < bounds("Atlas binding").0.x);
        assert!(bounds("Porcelain saucer").0.z > bounds("Atlas binding").1.z);
        assert!(bounds("Clementine").0.z > bounds("Atlas binding").1.z);
        assert!(bounds("Tangerine").0.x > bounds("Atlas binding").1.x);
        assert!(bounds("Black tea").1.y < bounds("Gilt rim").0.y);
    }
}
