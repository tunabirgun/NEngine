use super::*;

const IRON: u32 = 0x11172d;
const EDGE: u32 = 0x3d3451;
const TRIM: u32 = 0xaf5c4c;

fn lattice(scene: &mut Scene) {
    let mut truss = Paint::default();
    let deck = at(0., RAIL - 0.216, 0.93);
    truss.block(deck, vec3(22., 0.421, 0.186), IRON);
    for (y, c) in [(RAIL, TRIM), (RAIL - 0.056, EDGE), (RAIL - 0.382, EDGE)] {
        truss.block(at(0., y, 1.068), vec3(22., 0.039, 0.054), c);
    }
    for i in -34..=34 {
        let x = i as f32 * 0.346;
        truss.block(at(x, RAIL - 0.218, 1.072), vec3(0.047, 0.295, 0.04), EDGE);
        truss.disc(at(x, RAIL - 0.132, 1.112), 0.019, TRIM, 7);
    }
    for i in [-3, -1, 1, 3] {
        let x = i as f32 * 2.65;
        let top = RAIL - 0.391;
        truss.block(at(x, top - 0.089, 1.09), vec3(1.393, 0.184, 0.192), IRON);
        for side in [-1., 1.] {
            let start = at(x + side * 0.393, top, 0.847);
            let end = at(x + side * 0.768, -6.81, 0.847);
            truss.bar(start, end, 0.178, IRON);
            truss.bar(
                start + vec3(0.078, 0., 0.096),
                end + vec3(0.078, 0., 0.096),
                0.027,
                EDGE,
            );
            truss.bar(
                at(x + side * 0.42, top - 1.62, 0.641),
                at(x + side * 2.55, top - 0.021, 0.641),
                0.119,
                IRON,
            );
            truss.bar(
                at(x + side * 1.307, top - 0.951, 0.629),
                at(x + side * 1.307, top, 0.629),
                0.083,
                IRON,
            );
            for j in 0..3 {
                let a = j as f32 / 3.;
                let b = a + 1. / 3.;
                let cross = start.lerp(end, b);
                truss.bar(
                    start.lerp(end, a),
                    vec3(2. * at(x, 0., 0.847).x - cross.x, cross.y, 0.847),
                    0.087,
                    IRON,
                );
            }
        }
        for j in 1..3 {
            truss.block(
                at(x, top - 1.62 * j as f32, 0.961),
                vec3(1.01 + 0.193 * j as f32, 0.131, 0.126),
                IRON,
            );
        }
    }
    truss.finish(scene, "Ironwork", 1.);
}

fn lamps(scene: &mut Scene) {
    let mut posts = Paint::default();
    let mut bulbs = Paint::default();
    let mut halo = Paint::default();
    for x in [-7.95, 0., 7.95] {
        let c = at(x, 0.887, 1.31);
        let pole = at(x, RAIL - 0.092, 1.31);
        posts.bar(pole, c, 0.072, IRON);
        posts.block(pole + Vec3::Y * 0.22, vec3(0.186, 0.55, 0.156), IRON);
        posts.block(pole + Vec3::Y * 0.502, vec3(0.233, 0.071, 0.192), TRIM);
        posts.block(c, vec3(0.319, 0.469, 0.212), IRON);
        posts.tri(
            [
                c + vec3(-0.229, 0.217, 0.121),
                c + vec3(0.229, 0.217, 0.121),
                c + vec3(0., 0.434, 0.121),
            ],
            IRON,
        );
        posts.block(c + Vec3::Y * 0.21, vec3(0.413, 0.065, 0.372), TRIM);
        posts.disc(c + Vec3::Y * 0.417, 0.048, IRON, 9);
        for s in [-1., 1.] {
            bulbs.block(
                c + vec3(s * 0.067, -0.012, 0.126),
                vec3(0.109, 0.331, 0.037),
                0xffbd5a,
            );
        }
        let start = halo.colors.len();
        halo.disc(c + Vec3::Z * 0.226, 0.673, 0xff821a, 48);
        for tint in &mut halo.colors[start + 1..] {
            tint.w = 0.;
        }
    }
    posts.finish(scene, "Lantern posts", 1.);
    bulbs.finish(scene, "Lanterns", 1.68);
    halo.finish(scene, "Amber haze", 1.);
    scene.objects.last_mut().unwrap().material.opacity = 0.321;
}

fn pine(mesh: &mut Paint, p: Vec3, h: f32, seed: u32, c: u32) {
    mesh.block(
        p + Vec3::Y * h * 0.45,
        vec3(h * 0.029, h * 0.91, h * 0.022),
        c,
    );
    for i in 0..14 {
        let t = i as f32 / 14.;
        let base = p + Vec3::Y * h * (0.07 + 0.78 * t);
        let tip = base + Vec3::Y * h * (0.26 - 0.153 * t);
        for side in [-1., 1.] {
            let reach = h * (0.166 - 0.146 * t) * (0.76 + 0.33 * sample(seed + i));
            let branch = base + vec3(side * reach, -0.032 * h, 0.);
            mesh.tri([base, branch, tip], c);
            mesh.tri(
                [
                    base,
                    branch + vec3(-0.21 * reach * side, -0.017 * h, 0.),
                    tip,
                ],
                c,
            );
        }
    }
}

fn forest(scene: &mut Scene) {
    for (i, (x, h)) in [
        (-9.95, 8.61),
        (-8.89, 5.92),
        (-8.13, 3.72),
        (-7.12, 2.36),
        (-5.64, 1.17),
        (9.77, 7.17),
        (8.65, 4.58),
        (7.57, 3.12),
        (6.34, 1.71),
    ]
    .into_iter()
    .enumerate()
    {
        let mut needles = Paint::default();
        let z = 2.1 + i as f32 * 0.14;
        pine(
            &mut needles,
            at(x, -6.68, z),
            h,
            i as u32 * 37,
            if i % 2 == 0 { 0x09142b } else { 0x0b1b31 },
        );
        needles.finish(scene, &format!("Fir {}", i + 1), 1.);
    }
    for i in 0..5 {
        let mut motes = Paint::default();
        for j in 0..9 {
            let seed = i * 107 + j * 3;
            let side = if j % 2 == 0 { 1. } else { -1. };
            let p = at(
                side * (5.48 + sample(seed) * 4.64),
                -6.38 + 3.73 * sample(seed + 1),
                3.75,
            );
            motes.disc(p, 0.012 + 0.021 * sample(seed + 2), 0xffba4f, 8);
        }
        motes.finish(scene, &format!("Fireflies {}", i + 1), 1.76);
        animate(scene, |t| {
            let (s, c) = (TAU * t + 2.61 * i as f32).sin_cos();
            Transform {
                position: vec3(0.27 * s, 0.193 * c + 0.067 * (TAU * t * 2.).cos(), 0.),
                ..Default::default()
            }
        });
    }
}
pub(super) fn bridge() -> Scene {
    let mut scene = source(true);
    lattice(&mut scene);
    lamps(&mut scene);
    forest(&mut scene);
    scene
}
