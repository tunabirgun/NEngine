use super::*;

fn fungi(s: &mut Scene) {
    let mut stems = Mesh::default();
    let mut gills = Mesh::default();
    let mut ridges = Mesh::default();
    let mut amber = Mesh::default();
    let mut jade = Mesh::default();
    let mut flecks = Mesh::default();
    let mut rim = Mesh::default();
    // A curved skirt joins the gills under each fluted cap.
    let upper = [
        (0., 0.),
        (0.991, -0.015),
        (1., 0.017),
        (0.983, 0.073),
        (0.911, 0.134),
        (785. / 1000., 0.218),
        (0.66, 0.323),
        (0.551, 0.419),
        (0.408, 0.514),
        (0.24, 0.579),
        (0.098, 0.605),
        (0., 0.611),
    ];
    let underside = [
        (0., 0.17),
        (0.22, 0.141),
        (0.51, 0.062),
        (0.77, 0.004),
        (0.97, -0.035),
        (0.99, 0.),
    ];
    for (i, (p, h, r, tilt)) in [
        (vec3(-0.85, 0., 0.11), 2.51, 1.503, 0.17),
        (vec3(1.37, 0., -0.3), 1.836, 1.038, -0.203),
        (vec3(0.62, 0., 0.93), 0.877, 0.543, -0.124),
        (vec3(-2.13, 0., 0.45), 1.05, 0.59, 0.242),
        (vec3(-1.76, 0., 0.85), 0.61, 0.323, -0.143),
        (vec3(2.12, 0., 0.53), 0.821, 0.439, -0.126),
        (vec3(2.58, 0., 0.92), 0.647, 0.277, -0.262),
        (vec3(0.25, 0., 1.12), 0.45, 0.241, 0.058),
    ]
    .into_iter()
    .enumerate()
    {
        let q = Quat::from_rotation_z(tilt) * Quat::from_rotation_x(-0.154);
        let center = p + Vec3::Y * h;
        let id = i as f32;
        let green = matches!(i, 1 | 3 | 6);
        let mut stem = Mesh::revolve(
            &[
                (0., -0.12),
                (0.229, -0.1),
                (0.21, 0.1),
                (0.154, 0.26),
                (0.108, 0.55),
                (0.103, 0.79),
                (0.121, 0.92),
                (0.16, 1.04),
                (0., 1.109),
            ],
            24,
            false,
        );
        for v in &mut stem.positions {
            v.x += 0.149 * (PI * v.y).sin() * (if green { 1. } else { -1. });
            v.z += 0.057 * (TAU * v.y).sin();
        }
        stamp(&mut stems, stem, p, Quat::IDENTITY, vec3(r, h, r));
        let wave = |d: f32, t: f32| {
            d * (0.035 * (t * 3. + id).sin()
                + 0.023 * (t * 7. + id).cos()
                + 0.009 * (t * 11.).sin())
        };
        let sculpt = |m: &mut Mesh, profile: &[(f32, f32)], close: bool| {
            let mut patch = Mesh::revolve(profile, 72, close);
            for v in &mut patch.positions {
                let t = v.z.atan2(v.x);
                let d = v.x.hypot(v.z);
                v.y += wave(d, t);
            }
            stamp(m, patch, center, q, Vec3::splat(r));
        };
        // The cap shell has an open base so the underside is visible.
        sculpt(
            if green { &mut jade } else { &mut amber },
            &upper[1..],
            false,
        );
        sculpt(&mut gills, &underside, false);
        sculpt(
            &mut rim,
            &[
                (0.974, -0.037),
                (0.992, -0.027),
                (0.998, -0.018),
                (0.992, 0.013),
                (0.966, 0.015),
            ],
            true,
        );
        let point = |t: f32, d: f32, y: f32| {
            center + q * vec3(t.cos() * d, y + wave(d, t), t.sin() * d) * r
        };
        for k in 0..42 {
            let t = TAU * k as f32 / 42.;
            for pair in underside[1..5].windows(2) {
                let [a, b] = [pair[0], pair[1]].map(|(d, y)| point(t, d, y - 0.005));
                rod(&mut ridges, a, b, r * 0.011, 5);
            }
        }
        for k in 0..34 {
            let t = k as f32 * 2.39996 + id;
            let d = 0.16 + 0.735 * ((k as f32 + 0.5) / 34.).sqrt();
            let pair = upper[4..]
                .windows(2)
                .find(|w| w[0].0 >= d && w[1].0 <= d)
                .unwrap();
            let [(d1, y1), (d2, y2)] = [pair[0], pair[1]];
            let y = y1 + (y2 - y1) * (d - d1) / (d2 - d1);
            let slope = ((y2 - y1) / (d1 - d2)).atan();
            let rot = q * Quat::from_rotation_y(-t) * Quat::from_rotation_z(-slope);
            let size = r * (0.027 + 0.019 * (1. + (t * 2.15).cos()));
            pod(
                &mut flecks,
                point(t, d, y),
                vec3(1., 0.22, 0.86) * size,
                rot,
                10,
            );
        }
        if i < 4 {
            let color = if green { 0x55ffe2 } else { 0xff993a };
            s.lights.push(lamp(
                center + q * vec3(0.113, -0.32, 0.22) * r,
                color,
                r * r * 19.,
                0.27 * r,
            ));
        }
    }
    let mut stem_mat = finish(0xffd6a9, 0.628, 0.);
    stem_mat.pattern = 1;
    stem_mat.frequency = 1.7;
    stem_mat.contrast = 0.42;
    add(s, "Ivory stems", stems, stem_mat, true);
    add(
        s,
        "Honey bell caps",
        amber,
        finish(0xcb3514, 0.322, 0.09),
        true,
    );
    add(
        s,
        "Kingfisher caps",
        jade,
        finish(0x129c9b, 0.255, 0.17),
        true,
    );
    add(s, "Spore freckles", flecks, glow(0xffe5ae, 0.39), true);
    add(s, "Bioluminescent gills", gills, glow(0xffcb76, 0.95), true);
    add(s, "Radial ribs", ridges, finish(0xdf8341, 0.559, 0.), false);
    add(s, "Luminous cap edges", rim, glow(0xffde8f, 2.84), true);
}

fn ground(s: &mut Scene) {
    let mut moss = Mesh::default();
    let mut rock = Mesh::default();
    let mut herbs = Mesh::default();
    block(&mut moss, vec3(0., -0.59, -2.), vec3(25., 1., 15.));
    for i in 0..316 {
        let f = i as f32;
        let x = -6. + (f * 7.493) % 12.;
        let z = -5. + (f * 2.811) % 8.8;
        let size = 0.154 + 0.147 * (1. + (f * 13.73).cos());
        let p = vec3(x, -0.089, z);
        let stone = i % 6 == 1;
        pod(
            if stone { &mut rock } else { &mut moss },
            p,
            vec3(1.46, 0.64, 1.08) * size,
            Quat::from_rotation_y(f * 1.09),
            12,
        );
        if i % 3 == 0 {
            for j in 0..9 {
                let k = j as f32;
                let q = Quat::from_rotation_y(k * 2.4)
                    * Quat::from_rotation_z(0.42 + 0.36 * (k + f).sin());
                let h = size * 0.58;
                let c = p + Vec3::Y * size * 0.34 + q * Vec3::Y * h;
                pod(&mut herbs, c, vec3(h * 0.22, h, 0.021), q, 8);
            }
        }
    }
    add(s, "River stones", rock, finish(0x47586c, 0.46, 0.), false);
    add(s, "Cushion moss", moss, finish(0x365b35, 0.93, 0.), true);
    add(s, "Wood sorrel", herbs, finish(0x6ca448, 0.64, 0.), true);
    let mut fronds = Mesh::default();
    for (p, scale) in [
        (vec3(-2.67, 0., 1.34), 1.1),
        (vec3(2.92, 0., 0.09), 1.26),
        (vec3(0.32, 0., -0.78), 0.805),
        (vec3(1.66, 0., 1.47), 0.565),
        (vec3(-1.2, 0., 1.73), 0.52),
    ] {
        for j in 0..6 {
            let angle = TAU * j as f32 / 6.;
            let forward = vec3(angle.cos(), 0., angle.sin());
            let side = Vec3::Y.cross(forward);
            let center = |u: f32| {
                p + scale
                    * (forward * (0.25 * u + 0.91 * u * u) + Vec3::Y * (1.94 * u - 1.17 * u * u))
            };
            for k in 1..=12 {
                let u = k as f32 / 12.;
                let a = center(u - 1. / 12.);
                let b = center(u);
                rod(&mut fronds, a, b, 0.012 * scale, 5);
                for sign in [-1., 1.] {
                    let delta = side * sign * (0.22 - 0.169 * u) + (b - a).normalize() * 0.129;
                    let q = Quat::from_rotation_arc(Vec3::Y, delta.normalize());
                    pod(
                        &mut fronds,
                        b + delta * scale * 0.5,
                        vec3(0.037, delta.length() * 0.53, 0.019) * scale,
                        q,
                        8,
                    );
                }
            }
        }
    }
    add(
        s,
        "Arching fern leaves",
        fronds,
        finish(0x4c9166, 0.33, 0.07),
        true,
    );
}

fn grove(s: &mut Scene) {
    let mut bark = Mesh::default();
    let mut lichen = Mesh::default();
    for i in 0..34 {
        let f = i as f32;
        let z = -2.97 - 1.07 * (i % 10) as f32;
        let mut x = -9. + (f * 7.27) % 18.;
        if x.abs() < 1.7 {
            x += x.signum() * 1.85;
        }
        let p = vec3(x, -0.17, z);
        let radius = 0.29 + 0.186 * (1. + (f * 1.29).sin());
        let mut tree = Mesh::revolve(
            &[
                (1.9, 0.),
                (1.4, 0.45),
                (1., 1.75),
                (0.83, 4.38),
                (0.87, 7.4),
                (0.76, 11.),
            ],
            10,
            false,
        );
        for v in &mut tree.positions {
            v.x += 0.77 * (v.y * 0.725 + f).sin();
        }
        stamp(&mut bark, tree, p, Quat::IDENTITY, vec3(radius, 1., radius));
        for k in 0..4 {
            let t = k as f32 * 1.607 + f;
            let end = p + vec3(t.cos() * 2.8, 4.2 + t.cos() * 1.63, t.sin() * 2.8);
            rod(
                &mut bark,
                p + Vec3::Y * (3.09 + 0.48 * t.cos()),
                end,
                radius * 0.265,
                8,
            );
            pod(
                &mut lichen,
                end,
                vec3(1.59, 0.57, 1.34),
                Quat::from_rotation_z(0.17 * t.sin()),
                10,
            );
        }
    }
    add(s, "Alder trunks", bark, finish(0x161d30, 0.86, 0.), false);
    add(
        s,
        "High branches",
        lichen,
        finish(0x0c4949, 0.86, 0.),
        false,
    );
}

pub fn hollow() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(0., 1.73, 0.),
        distance: 8.69,
        pitch: 0.026,
        yaw: 0.076,
        fov: 29.,
    };
    s.local_shadows = true;
    s.soft_highlights = true;
    s.ambient = 0.126;
    s.sun = vec3(-0.71, 0.76, 0.47);
    s.energy = 2.22;
    s.background = rgb(0x184561);
    s.fog = 0.025;
    s.focus = 8.34;
    s.aperture = 0.19;
    s.bloom = 0.47;
    s.vignette = 0.52;
    fungi(&mut s);
    ground(&mut s);
    grove(&mut s);
    s.lights.extend([
        lamp(vec3(-2.84, 4.34, -1.67), 0x4ee6ff, 364., 0.69),
        lamp(vec3(3.72, 3.19, 1.68), 0x91abff, 204., 0.58),
        lamp(vec3(0.54, 1.17, -2.34), 0x50c5fa, 104., 1.04),
    ]);
    s
}
