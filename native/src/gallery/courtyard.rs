//! Citrus Court is a low three-quarter view through the sunlit inner garden.
//! Resonance is a silent 4 s study at 30 fps. Two waves travel along sprung
//! keys, each with a ballistic flight, a short compression and a rebound.
//! The camera slides on a shallow arc and returns to its start at frame 121.
use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

fn put(dst: &mut Mesh, m: &Mesh, center: Vec3, rotation: Quat, size: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions
        .extend(m.positions.iter().map(|v| center + rotation * (*v * size)));
    dst.triangles
        .extend(m.triangles.iter().map(|f| f.map(|i| base + i)));
}
fn block(dst: &mut Mesh, c: Vec3, size: Vec3) {
    put(dst, &Mesh::cube(), c, Quat::IDENTITY, size * 0.5)
}
fn object(name: &str, m: Mesh, c: u32, metal: f32, rough: f32, smooth: bool) -> Object {
    let mut obj = Object::new(name, m, smooth);
    let rgb = |s: u32| (((c >> s) & 255) as f32 / 255.).powf(2.2);
    obj.material = Material {
        color: vec3(rgb(16), rgb(8), rgb(0)),
        metallic: metal,
        roughness: rough,
        ..Default::default()
    };
    obj
}
fn lathe(profile: &[(f32, f32)]) -> Mesh {
    Mesh::revolve(profile, 72, false)
}
fn spun(dst: &mut Mesh, profile: &[(f32, f32)], c: Vec3) {
    put(dst, &lathe(profile), c, Quat::IDENTITY, Vec3::ONE)
}

fn arcade(s: &mut Scene) {
    let mut plaster = Mesh::default();
    let mut trim = Mesh::default();
    let mut stone = Mesh::default();
    let mut doors = Mesh::default();
    let mut louvres = Mesh::default();
    let mut panels = Mesh::default();
    let mut bands = Mesh::default();
    block(&mut plaster, vec3(0., 2.6, -4.02), vec3(18., 5.2, 0.24));
    block(&mut plaster, vec3(0., 4.25, -2.5), vec3(18., 1.9, 0.32));
    block(&mut panels, vec3(0., 3.36, -3.23), vec3(18., 0.1, 1.48));
    for i in -3..=3 {
        let x = i as f32 * 2.56;
        block(&mut panels, vec3(x, 1.19, -3.84), vec3(1.56, 2.38, 0.12));
        block(&mut doors, vec3(x, 1.17, -3.747), vec3(1.44, 2.34, 0.09));
        for j in 0..22 {
            block(
                &mut louvres,
                vec3(x, 0.19 + 0.094 * j as f32, -3.69),
                vec3(1.31, 0.067, 0.047),
            );
        }
        block(&mut doors, vec3(x, 1.14, -3.65), vec3(0.082, 2.28, 0.066));
        for k in [-1., 1.] {
            block(
                &mut trim,
                vec3(x + k * 0.84, 1.23, -3.81),
                vec3(0.108, 2.46, 0.14),
            );
        }
        block(&mut trim, vec3(x, 2.45, -3.81), vec3(1.81, 0.12, 0.15));
        let col = vec3(x - 1.28, 0., -2.5);
        spun(
            &mut stone,
            &[
                (0.18, 0.09),
                (0.18, 0.17),
                (0.136, 0.215),
                (0.115, 1.80),
                (0.145, 1.86),
                (0.15, 1.92),
                (0.212, 2.),
            ],
            col,
        );
        for (h, r, w) in [
            (0.06, 0.23, 0.12),
            (1.98, 0.225, 0.11),
            (2.08, 0.247, 0.105),
        ] {
            block(&mut trim, col + Vec3::Y * h, vec3(r * 2., w, r * 2.));
        }
        // Masonry above a semicircular arch, extruded through the gallery wall.
        for j in 0..56 {
            let arc = |j: usize| {
                let a = j as f32 / 56. * PI;
                vec3(x + a.cos() * 1.07, 2.1 + a.sin() * 1.07, -2.5)
            };
            let a = arc(j);
            let b = arc(j + 1);
            let mut m = Mesh::cube();
            for p in &mut m.positions {
                let q = if p.x > 0. { a } else { b };
                *p = vec3(q.x, if p.y > 0. { 3.301 } else { q.y }, q.z + p.z * 0.16);
            }
            put(&mut plaster, &m, Vec3::ZERO, Quat::IDENTITY, Vec3::ONE);
            let mid = (j as f32 + 0.5) * PI / 56.;
            let at = vec3(x + 1.115 * mid.cos(), 2.1 + 1.115 * mid.sin(), -2.326);
            put(
                &mut trim,
                &Mesh::cube(),
                at,
                Quat::from_rotation_z(mid),
                vec3(0.047, 0.033, 0.022),
            );
        }
        block(&mut plaster, col + Vec3::Y * 2.697, vec3(0.42, 1.206, 0.32));
        for j in 0..16 {
            let center = vec3(x - 1.2 + j as f32 * 0.16, 3.51, -2.3);
            put(
                &mut bands,
                &Mesh::cube(),
                center,
                Quat::from_rotation_z(PI / 4.),
                vec3(0.05, 0.05, 0.026),
            );
        }
    }
    for h in [3.38, 3.64] {
        block(&mut trim, vec3(0., h, -2.293), vec3(18., 0.072, 0.13));
    }
    for (name, m, color, smooth) in [
        ("Apricot stucco", plaster, 0xd88865, false),
        ("Limestone trim", trim, 0xffe9bd, false),
        ("Turned columns", stone, 0xf4ddbb, true),
        ("Door recesses", panels, 0x462f26, false),
        ("Deep green shutters", doors, 0x114847, false),
        ("Louvers", louvres, 0x276658, false),
        ("Inlaid diamonds", bands, 0xd8f1cf, false),
    ] {
        s.objects.push(object(name, m, color, 0., 0.65, smooth));
    }
}

fn garden(s: &mut Scene, origin: Vec3, seed: f32, scale: f32) {
    let mut pot = Mesh::default();
    spun(
        &mut pot,
        &[
            (0., 0.),
            (0.24, 0.),
            (0.25, 0.04),
            (0.4, 0.49),
            (0.415, 0.51),
            (0.421, 0.59),
            (0.355, 0.59),
            (0.355, 0.54),
            (0., 0.53),
        ],
        Vec3::ZERO,
    );
    let mut fruit = Mesh::default();
    let mut trunk = Mesh::default();
    let mut leaves: [Mesh; 3] = Default::default();
    let twig = Mesh::revolve(&[(1., 0.), (0.55, 1.)], 8, false);
    let stem = |m: &mut Mesh, a: Vec3, b: Vec3, r: f32| {
        let d = b - a;
        put(
            m,
            &twig,
            a,
            Quat::from_rotation_arc(Vec3::Y, d.normalize()),
            vec3(r, d.length(), r),
        );
    };
    let leaf = Mesh {
        positions: vec![
            vec3(0., 0., 0.),
            vec3(-0.4, 0.5, 0.),
            vec3(0., 0.51, 0.16),
            vec3(0.4, 0.5, 0.),
            vec3(0., 1., 0.),
        ],
        triangles: vec![[0, 2, 1], [0, 3, 2], [1, 2, 4], [2, 3, 4]],
    };
    let orange = Mesh::revolve(
        &(0..=12)
            .map(|i| {
                let a = PI * i as f32 / 12.;
                (if i == 0 || i == 12 { 0. } else { a.sin() }, -a.cos())
            })
            .collect::<Vec<_>>(),
        16,
        false,
    );
    stem(&mut trunk, Vec3::Y * 0.5, Vec3::Y * 1.72, 0.054);
    let mut random = seed.to_bits().wrapping_add(103);
    let mut unit = || {
        random = random.wrapping_mul(1664525).wrapping_add(1013904223);
        (random >> 8) as f32 / 16777216.
    };
    for j in 0..24 {
        let a = seed + j as f32 * 2.4;
        let radial = vec3(a.cos(), 0., a.sin());
        let t = j as f32 / 24.;
        let start = Vec3::Y * (0.99 + 0.7 * t);
        let p = start + radial * (0.36 + 0.32 * (PI * t).sin()) + Vec3::Y * (0.48 + t * 0.38);
        stem(&mut trunk, start, p, 0.022);
        for k in 0..6 {
            let v = vec3(unit() - 0.5, unit() - 0.4, unit() - 0.5) * 0.63;
            let end = p + v;
            stem(&mut trunk, p, end, 0.009);
            if k == 2 && j % 3 != 0 {
                put(
                    &mut fruit,
                    &orange,
                    end - Vec3::Y * 0.078,
                    Quat::IDENTITY,
                    Vec3::splat(0.079 + 0.024 * unit()),
                );
            }
            for _ in 0..11 {
                let q = Quat::from_rotation_y(TAU * unit())
                    * Quat::from_rotation_x(0.64 + unit() * 1.79)
                    * Quat::from_rotation_y(unit() * PI);
                put(
                    &mut leaves[(unit() * 3.) as usize],
                    &leaf,
                    end - v * unit() * 0.3,
                    q,
                    vec3(0.116, 0.138 + 0.095 * unit(), 0.137),
                );
            }
        }
    }
    let [a, b, c] = leaves;
    for (name, m, color, smooth) in [
        ("Terracotta", pot, 0xb04c2d, true),
        ("Citrus trunk", trunk, 0x684129, true),
        ("Mandarins", fruit, 0xfe8615, true),
        ("New growth", a, 0x7fae39, false),
        ("Foliage", b, 0x3a742d, false),
        ("Shade leaves", c, 0x20502b, false),
    ] {
        let mut o = object(&format!("{name} {seed}"), m, color, 0., 0.47, smooth);
        o.transform.position = origin;
        o.transform.scale = Vec3::splat(scale);
        s.objects.push(o);
    }
}

pub fn still() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 1.245, -0.15),
        yaw: 0.204,
        pitch: 0.238,
        distance: 6.48,
        fov: 37.,
    };
    s.sun = vec3(-0.58, 0.86, 0.52).normalize();
    s.energy = 4.2;
    s.ambient = 0.255;
    s.vignette = 0.19;
    s.soft_highlights = true;
    s.background = vec3(0.44, 0.71, 0.95);
    arcade(&mut s);
    let mut pavement = Mesh::default();
    let mut accents = Mesh::default();
    for x in -11..12 {
        for z in -5..10 {
            let c = vec3(x as f32 * 0.76, -0.043, z as f32 * 0.76);
            block(&mut pavement, c, vec3(0.75, 0.08, 0.75));
            put(
                &mut accents,
                &Mesh::cube(),
                c + vec3(0.38, 0.031, 0.38),
                Quat::from_rotation_y(PI / 4.),
                vec3(0.078, 0.012, 0.078),
            );
        }
    }
    let mut tile = object("Travertine", pavement, 0xf2cca4, 0., 0.67, false);
    tile.material.pattern = 2;
    tile.material.frequency = 3.;
    tile.material.contrast = 0.24;
    s.objects.push(tile);
    s.objects
        .push(object("Zellige stars", accents, 0x156874, 0., 0.22, false));
    let mut mortar = Mesh::plane();
    for p in &mut mortar.positions {
        *p = *p * 10. - Vec3::Y * 0.01;
    }
    s.objects
        .push(object("Grout", mortar, 0x987f65, 0., 0.92, false));
    let mut basin = Mesh::default();
    spun(
        &mut basin,
        &[
            (0., 0.),
            (1.34, 0.),
            (1.34, 0.105),
            (1.26, 0.125),
            (1.18, 0.32),
            (1.24, 0.34),
            (1.24, 0.38),
            (1.11, 0.38),
            (1.11, 0.13),
            (0., 0.13),
        ],
        Vec3::ZERO,
    );
    spun(
        &mut basin,
        &[
            (0.24, 0.14),
            (0.24, 0.52),
            (0.18, 0.6),
            (0.26, 0.81),
            (0.58, 0.91),
            (0.74, 1.05),
            (0.75, 1.11),
            (0.67, 1.11),
            (0.52, 0.99),
            (0.17, 0.94),
        ],
        Vec3::ZERO,
    );
    spun(
        &mut basin,
        &[
            (0.1, 0.91),
            (0.16, 1.16),
            (0.13, 1.23),
            (0.08, 1.26),
            (0.07, 1.34),
            (0., 1.38),
        ],
        Vec3::ZERO,
    );
    s.objects
        .push(object("Carved alabaster", basin, 0xffe3b8, 0., 0.38, true));
    let mut mosaic = Mesh::default();
    let mut gold = Mesh::default();
    for i in 0..112 {
        let a = i as f32 * TAU / 112.;
        let q = Quat::from_rotation_y(a);
        let to = if i % 4 == 0 { &mut gold } else { &mut mosaic };
        put(
            to,
            &Mesh::cube(),
            q * vec3(0., 0.23, 1.225),
            q * Quat::from_rotation_x(-0.36),
            vec3(0.033, 0.083, 0.011),
        );
    }
    s.objects
        .push(object("Peacock mosaic", mosaic, 0x057785, 0.1, 0.22, false));
    s.objects
        .push(object("Gold leaf", gold, 0xfaba47, 0.68, 0.23, false));
    let mut water = Mesh::default();
    for (r, h) in [(1.116, 0.307), (0.647, 1.068)] {
        let profile: Vec<_> = (0..=70)
            .map(|i| {
                let t = i as f32 / 70.;
                (r * t, h + 0.004 * (t * 58.).sin())
            })
            .collect();
        spun(&mut water, &profile, Vec3::ZERO);
    }
    water.flip_normals();
    let mut glaze = object("Ripples", water, 0x219497, 0.16, 0.135, true);
    glaze.material.pattern = 2;
    glaze.material.frequency = 9.;
    glaze.material.contrast = 0.44;
    s.objects.push(glaze);
    fountain(&mut s);
    for (i, (x, z, scale)) in [
        (-2.09, -0.56, 1.09),
        (2.38, -0.86, 0.89),
        (-3.59, 1.46, 1.15),
        (3.9, 1.89, 1.23),
    ]
    .into_iter()
    .enumerate()
    {
        garden(&mut s, vec3(x, 0., z), i as f32 + 1., scale);
    }
    s
}

fn fountain(s: &mut Scene) {
    let mut spouts = Mesh::default();
    let mut jets = Mesh::default();
    let mut glints = Mesh::default();
    let bead = Mesh::revolve(
        &[(0., -1.), (0.84, -0.45), (1., 0.), (0.84, 0.45), (0., 1.)],
        8,
        false,
    );
    let tube = Mesh::revolve(&[(1., 0.), (1., 1.)], 10, false);
    let mut pipe = |from: Vec3, to: Vec3, r: f32| {
        put(
            &mut jets,
            &tube,
            from,
            Quat::from_rotation_arc(Vec3::Y, (to - from).normalize()),
            vec3(r, to.distance(from), r),
        )
    };
    for j in 0..10 {
        let a = (j as f32 + 0.5) * TAU / 10.;
        let radial = vec3(a.sin(), 0., a.cos());
        let start = radial * 0.733 + Vec3::Y * 1.064;
        put(
            &mut spouts,
            &bead,
            start,
            Quat::IDENTITY,
            Vec3::splat(0.044),
        );
        let at = |t: f32| start + radial * 0.218 * t + Vec3::Y * (0.041 * t - 0.8 * t * t);
        for i in 0..24 {
            let t = i as f32 / 24.;
            pipe(at(t), at(t + 1. / 24.), 0.019 - 0.008 * t);
        }
        for i in 0..10 {
            let theta = (i + 3 * j) as f32 * 2.4;
            let p = at(1.)
                + vec3(
                    theta.sin() * 0.044,
                    (i % 4) as f32 * 0.015,
                    theta.cos() * 0.042,
                );
            put(
                &mut glints,
                &bead,
                p,
                Quat::IDENTITY,
                vec3(0.018, 0.033, 0.018),
            );
        }
    }
    for j in 0..6 {
        let a = j as f32 * TAU / 6.;
        let v = vec3(a.cos(), 0., a.sin());
        let at = |t: f32| v * (0.033 + 0.389 * t) + Vec3::Y * (1.353 + 1.34 * t - 1.65 * t * t);
        for i in 0..32 {
            let t = i as f32 / 32.;
            pipe(at(t), at(t + 1. / 32.), 0.012 + 0.006 * (PI * t).sin());
        }
        for i in 0..7 {
            let t = 0.46 + i as f32 * 0.055;
            put(
                &mut glints,
                &bead,
                at(t) + v * 0.022,
                Quat::IDENTITY,
                Vec3::splat(0.009),
            );
        }
    }
    s.objects
        .push(object("Bronze nozzles", spouts, 0xc58832, 0.7, 0.26, true));
    let mut stream = object("Water arcs", jets, 0x90d7df, 0.12, 0.11, true);
    stream.cast_shadow = false;
    s.objects.push(stream);
    let mut froth = object("Spray", glints, 0xc0f5fa, 0.08, 0.15, true);
    froth.cast_shadow = false;
    s.objects.push(froth);
}

const RATE: u32 = 30;
const END: u32 = 120;
const BALL: f32 = 0.206;
const TOP: f32 = 1.1;

fn impact(tick: u32) -> (f32, f32) {
    // Gravity brings the sphere back to the undeformed key. Follow with a
    // half sine of spring compression, matching the incoming vertical speed.
    let seconds = (tick % 40) as f32 / RATE as f32;
    let air = 36. / RATE as f32;
    let contact = 4. / RATE as f32;
    let half_g = 4.905;
    if seconds < air {
        (half_g * seconds * (air - seconds), 0.)
    } else {
        let amount = (PI * (seconds - air) / contact).sin().max(0.);
        (-amount * half_g * air * contact / PI, amount)
    }
}
pub fn animation() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.end = END;
    s.fps = RATE;
    s.sun = vec3(-0.5, 0.74, 0.42).normalize();
    s.energy = 2.45;
    s.ambient = 0.245;
    s.background = vec3(0.029, 0.083, 0.102);
    s.soft_highlights = true;
    s.vignette = 0.33;
    let mut pipes = Mesh::default();
    let mut trim = Mesh::default();
    let mut frame = Mesh::default();
    let mut pins = Mesh::default();
    let mut feet = Mesh::default();
    let mut ground = object("Cyclorama", Mesh::plane(), 0x204650, 0., 0.62, false);
    ground.transform.scale = Vec3::splat(90.);
    s.objects.push(ground);
    let palette = [
        0xc44125, 0xe06628, 0xffab2c, 0xf5cb58, 0x84bf84, 0x1aada1, 0x209bad, 0x5d83ba, 0x4166a5,
    ];
    let key = Mesh::rounded_cube();
    let orb = Mesh::sphere();
    for (i, c) in palette.into_iter().enumerate() {
        let x = (i as f32 - 4.) * 0.575;
        let depth = 1.11 - i as f32 * 0.057;
        let mut cap = object(
            &format!("Key {:02}", i + 1),
            key.clone(),
            c,
            0.08,
            0.31,
            true,
        );
        let mut ball = object(
            &format!("Striker {:02}", i + 1),
            orb.clone(),
            0xffebc8,
            0.1,
            0.24,
            true,
        );
        for f in 1..=END + 1 {
            let (dy, squish) = impact(f - 1 + 46 - 4 * i as u32);
            let sy = 1. - squish * 0.38;
            let lateral = sy.sqrt().recip();
            let mut bar = cap.transform;
            bar.position = vec3(x, TOP - 0.076 + (dy + BALL * (1. - sy)).min(0.), 0.);
            bar.scale = vec3(0.267, 0.076, depth);
            cap.keys.insert(f, bar);
            let mut tr = ball.transform;
            tr.position = vec3(x, TOP + BALL + dy, 0.);
            tr.scale = vec3(lateral, sy, lateral) * BALL;
            ball.keys.insert(f, tr);
        }
        s.objects.extend([cap, ball]);
        let height = 0.56 + 0.029 * i as f32;
        spun(
            &mut pipes,
            &[
                (0.126, 0.13),
                (0.177, height),
                (0.177, height + 0.05),
                (0.135, height + 0.05),
                (0.135, 0.13),
            ],
            Vec3::X * x,
        );
        for side in [-1., 1.] {
            let pos = vec3(x, 0., side * (depth - 0.144));
            spun(
                &mut pins,
                &[
                    (0.048, 0.52),
                    (0.048, 0.73),
                    (0.029, 0.78),
                    (0.029, 1.12),
                    (0., 1.12),
                ],
                pos,
            );
            spun(
                &mut trim,
                &[(0.062, 1.112), (0.063, 1.134), (0.05, 1.15), (0., 1.15)],
                pos,
            );
        }
    }
    for side in [-1., 1.] {
        let q = Quat::from_rotation_y((0.057f32 / 0.575).atan() * side);
        put(
            &mut frame,
            &key,
            vec3(0., 0.451, side * 0.741),
            q,
            vec3(2.742, 0.192, 0.114),
        );
        put(
            &mut trim,
            &Mesh::cube(),
            vec3(0., 0.485, side * 0.855),
            q,
            vec3(2.56, 0.012, 0.009),
        );
        for sign in [-1., 1.] {
            let pos = vec3(2.49 * sign, 0., side * (0.741 - sign * 0.249));
            spun(
                &mut feet,
                &[
                    (0.153, 0.),
                    (0.16, 0.039),
                    (0.15, 0.074),
                    (0.114, 0.12),
                    (0.096, 0.38),
                ],
                pos,
            );
            spun(
                &mut trim,
                &[(0.142, 0.105), (0.14, 0.125), (0.132, 0.133)],
                pos,
            );
        }
    }
    s.objects.push(object(
        "Brass resonators",
        pipes,
        0xdb9f48,
        0.77,
        0.32,
        true,
    ));
    s.objects
        .push(object("Guide rods", pins, 0x55666b, 0.6, 0.27, true));
    s.objects
        .push(object("Gold inlay", trim, 0xffcc73, 0.68, 0.22, true));
    s.objects
        .push(object("Feet", feet, 0x0d1e27, 0.08, 0.57, true));
    let mut rails = object("Walnut rails", frame, 0x74331f, 0., 0.34, true);
    rails.material.pattern = 1;
    rails.material.frequency = 5.;
    s.objects.push(rails);
    for (p, color, power) in [
        (vec3(2.6, 5., -3.), vec3(0.55, 0.88, 1.), 360.),
        (vec3(-4., 2.5, 2.2), vec3(1., 0.67, 0.4), 98.),
    ] {
        s.lights.push(Light {
            position: p,
            color,
            power,
            radius: 0.78,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    for f in 1..=END + 1 {
        let angle = TAU * (f - 1) as f32 / END as f32;
        s.camera_keys.insert(
            f,
            Camera {
                target: vec3(0., 1.5, 0.),
                distance: 9.9 + 0.18 * angle.cos(),
                fov: 24.,
                pitch: 0.365 + 0.044 * angle.cos(),
                yaw: 0.19 + 0.16 * angle.sin(),
            },
        );
    }
    s.seek(1).unwrap();
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_follow_the_compressed_strikers() {
        let mut s = animation();
        s.validate().unwrap();
        for frame in 1..=END {
            s.seek(frame).unwrap();
            for pair in s.objects[1..19].as_chunks::<2>().0 {
                let key = pair[0].transform;
                let ball = pair[1].transform;
                let gap = ball.position.y - ball.scale.y - key.position.y - key.scale.y;
                assert!(gap >= -1e-5);
                if ball.scale.y < BALL {
                    assert!(gap.abs() < 1e-5);
                }
                assert!((ball.scale.element_product() - BALL.powi(3)).abs() < 1e-6);
            }
        }
    }
}
