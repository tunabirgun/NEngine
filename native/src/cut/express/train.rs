use super::*;

const INK: u32 = 0x11182c;
const RUBY: u32 = 0xbe3940;
const COPPER: u32 = 0xe88b43;
const CREAM: u32 = 0xffcf86;
const WHEEL_Z: f32 = 0.54;

fn carriage(body: &mut Paint, lights: &mut Paint, x: f32) {
    body.block(vec3(x, -0.29, 0.), vec3(3.68, 1.45, 0.8), RUBY);
    body.block(vec3(x, -0.09, 0.4), vec3(3.64, 0.79, 0.046), 0x832936);
    body.block(vec3(x, -1.03, 0.), vec3(3.94, 0.165, 0.89), INK);
    body.block(vec3(x, 0.44, 0.), vec3(3.79, 0.15, 0.95), INK);
    body.block(vec3(x, 0.561, 0.), vec3(3.28, 0.104, 0.67), 0x223550);
    for y in [-0.85, -0.55, 0.341] {
        body.block(vec3(x, y, 0.429), vec3(3.68, 0.037, 0.029), CREAM);
    }
    for i in -4_i32..=4 {
        let cx = x + i as f32 * 0.389;
        let edge = i.abs() == 4;
        let width = if edge { 0.217 } else { 0.294 };
        body.block(
            vec3(cx, -0.088, 0.441),
            vec3(width + 0.048, 0.624, 0.025),
            INK,
        );
        lights.block(
            vec3(cx, -0.088, 0.46),
            vec3(width, 0.568, 0.018),
            if i % 3 == 0 { 0xff8a32 } else { 0xffb442 },
        );
        body.block(vec3(cx, 0.089, 0.478), vec3(width, 0.019, 0.018), 0x772b2f);
        if edge {
            for side in [-1., 1.] {
                body.block(
                    vec3(cx + side * 0.173, -0.255, 0.458),
                    vec3(0.016, 1.16, 0.023),
                    CREAM,
                );
            }
        } else if i % 3 != 0 {
            let h = if i % 2 == 0 { 0.053 } else { -0.034 };
            body.disc(vec3(cx + 0.027, -0.156 + h, 0.495), 0.058, 0x4e2838, 12);
            body.block(
                vec3(cx, -0.337 + h * 0.5, 0.48),
                vec3(0.174, 0.154 + h, 0.045),
                0x4e2838,
            );
        }
    }
}

fn engine(body: &mut Paint, lights: &mut Paint) {
    body.block(vec3(3.62, -0.918, 0.), vec3(6.99, 0.216, 0.84), INK);
    body.block(vec3(1.34, -0.414, 0.), vec3(1.99, 0.881, 0.78), 0x164459);
    body.block(vec3(1.34, 0.069, 0.), vec3(2.07, 0.124, 0.85), INK);
    body.block(vec3(1.34, -0.371, 0.41), vec3(1.74, 0.425, 0.076), COPPER);
    body.block(
        vec3(1.34, -0.371, 0.455),
        vec3(1.662, 0.364, 0.04),
        0x12243c,
    );
    for i in 0..9 {
        body.disc(
            vec3(0.54 + i as f32 * 0.194, 0.12, 0.005 * i as f32),
            0.14 + sample(i) * 0.105,
            0x131b31,
            9,
        );
    }
    body.disc(vec3(1.34, -0.371, 0.503), 0.121, CREAM, 16);
    for side in [-1., 1.] {
        body.block(
            vec3(1.34 + 0.309 * side, -0.371, 0.489),
            vec3(0.305, 0.042, 0.016),
            CREAM,
        );
    }
    body.block(vec3(3.18, -0.112, 0.), vec3(1.26, 1.54, 0.91), RUBY);
    body.block(vec3(3.18, 0.725, 0.), vec3(1.54, 0.156, 1.), INK);
    for x in [2.92, 3.429] {
        body.block(vec3(x, 0.178, 0.453), vec3(0.44, 0.704, 0.049), INK);
        lights.block(vec3(x, 0.178, 0.489), vec3(0.357, 0.623, 0.044), 0xffac35);
    }
    body.disc(vec3(3.399, 0.126, 0.537), 0.091, INK, 14);
    body.block(vec3(3.407, -0.013, 0.55), vec3(0.239, 0.129, 0.044), INK);
    let boiler = |r: f32, axle: f32, length: f32| {
        Mesh::revolve(
            &[
                (0., axle),
                (r, axle),
                (r, axle + length),
                (0., axle + length),
            ],
            32,
            false,
        )
    };
    let axis = Quat::from_rotation_z(-FRAC_PI_2);
    let place = |p: Vec3| vec3(0., -0.213, 0.) + axis * p;
    body.shape(boiler(0.545, 3.78, 3.07), 0x225065, place);
    body.shape(boiler(0.554, 6.48, 0.423), INK, place);
    for x in [3.89, 4.66, 5.45, 6.41, 6.815] {
        body.shape(boiler(0.563, x, 0.066), COPPER, place);
    }
    for x in [4.361, 5.141] {
        body.shape(
            Mesh::revolve(
                &[
                    (0., 0.291),
                    (0.199, 0.291),
                    (0.186, 0.49),
                    (0.129, 0.565),
                    (0., 0.59),
                ],
                20,
                false,
            ),
            COPPER,
            |p| p + Vec3::X * x,
        );
    }
    body.shape(
        Mesh::revolve(
            &[
                (0., 0.265),
                (0.256, 0.265),
                (0.153, 0.41),
                (0.171, 0.707),
                (0.282, 0.922),
                (0.274, 1.019),
                (0., 1.019),
            ],
            20,
            false,
        ),
        INK,
        |p| p + Vec3::X * 6.211,
    );
    body.block(vec3(6.21, 0.97, 0.), vec3(0.576, 0.076, 0.477), COPPER);
    body.block(vec3(4.848, -0.788, 0.481), vec3(4.62, 0.093, 0.088), RUBY);
    body.block(vec3(5.437, -0.052, 0.56), vec3(2.822, 0.028, 0.039), CREAM);
    lights.disc(vec3(6.964, 0.149, 0.141), 0.137, 0xffcb67, 24);
    body.block(vec3(6.965, -0.774, 0.), vec3(0.471, 0.24, 0.79), RUBY);
    body.bar(
        vec3(7.13, -0.823, 0.377),
        vec3(7.58, -1.407, 0.377),
        0.098,
        RUBY,
    );
    for i in 0..4 {
        let x = 6.983 + i as f32 * 0.147;
        body.bar(
            vec3(x, -0.877 - 0.16 * i as f32, 0.368),
            vec3(x, -1.422, 0.368),
            0.057,
            COPPER,
        );
    }
    body.block(vec3(7.251, -1.43, 0.365), vec3(0.691, 0.071, 0.09), RUBY);
}

// Derive the rolling radius from the compositor's travel over 119 intervals.
// Each driving wheel completes an integer number of turns over the loop.
fn radius(turns: f32) -> f32 {
    let travel = 2. * OFFSET * WIDTH * (1. - WHEEL_Z / DISTANCE);
    travel * FRAMES as f32 / ((FRAMES - 1) as f32 * turns * TAU)
}
fn wheels(scene: &mut Scene) {
    let mut rims = Paint::default();
    let driver = 15.;
    let small = 26.;
    for (index, x) in [3.028, 3.911, 4.794, 5.677].into_iter().enumerate() {
        let mut drive = Paint::default();
        let r = radius(driver);
        let center = vec3(x, RAIL * (1. - WHEEL_Z / DISTANCE) + r, WHEEL_Z);
        rims.disc(center, r, INK, 32);
        rims.disc(center + Vec3::Z * 0.01, 0.91 * r, COPPER, 32);
        rims.disc(center + Vec3::Z * 0.02, 0.82 * r, 0x51202e, 32);
        for i in 0..5 {
            let end = Quat::from_rotation_z(TAU * i as f32 / 10.) * Vec3::Y * r * 0.87;
            drive.bar(end, -end, 0.043, RUBY);
        }
        drive.disc(Vec3::Z * 0.026, r * 0.24, CREAM, 18);
        drive.finish(scene, &format!("Drive {}", index + 1), 0.91);
        let wheel = scene.objects.last_mut().unwrap();
        wheel.transform.position = center + Vec3::Z * 0.053;
        for k in [0, FRAMES] {
            wheel.keys.insert(
                k + 1,
                Transform {
                    rotation: Vec3::Z * (-360. * driver * k as f32 / FRAMES as f32),
                    ..wheel.transform
                },
            );
        }
    }
    for x in [
        -6.91, -6.39, -4.61, -4.09, -3.05, -2.53, -0.75, -0.23, 0.71, 1.951, 6.534,
    ] {
        let r = radius(small);
        let center = vec3(x, RAIL * (1. - WHEEL_Z / DISTANCE) + r, WHEEL_Z);
        rims.disc(center, r, INK, 24);
        rims.disc(center + Vec3::Z * 0.014, 0.699 * r, 0x4b4a58, 20);
        rims.disc(center + Vec3::Z * 0.024, 0.294 * r, COPPER, 14);
    }
    rims.finish(scene, "Running gear", 1.);
    let mut rod = Paint::default();
    rod.block(vec3(4.35, 0., 0.646), vec3(2.696, 0.074, 0.063), 0xe7ab87);
    for x in [3.028, 3.911, 4.794, 5.677] {
        rod.disc(vec3(x, 0., 0.701), 0.081, 0x263041, 16);
    }
    rod.finish(scene, "Coupling rod", 1.);
    animate(scene, |t| {
        let (y, x) = (-TAU * driver * t).sin_cos();
        Transform {
            position: vec3(
                0.21 * x,
                RAIL * (1. - WHEEL_Z / DISTANCE) + radius(driver) + 0.21 * y,
                0.,
            ),
            ..Default::default()
        }
    });
}

fn steam(scene: &mut Scene) {
    for i in 0..12 {
        let u = i as f32 / 11.;
        let mut cloud = Paint::default();
        let profile = (0..=10)
            .map(|i| {
                let a = std::f32::consts::PI * i as f32 / 10.;
                (if i == 10 { 0. } else { a.sin() }, -a.cos())
            })
            .collect::<Vec<_>>();
        cloud.shape(Mesh::revolve(&profile, 16, false), 0xffd2bb, |p| p);
        cloud.finish(scene, &format!("Steam {}", i + 1), 1.);
        scene.objects.last_mut().unwrap().material.opacity = 0.38 * (1. - u) + 0.056;
        animate(scene, |t| {
            let (s, c) = (TAU * (3. * t - u * 1.86)).sin_cos();
            let r = 0.164 + u * 0.44;
            Transform {
                position: vec3(
                    6.214 - 5.53 * u.powf(1.53) + 0.104 * u * s,
                    1.09 + 1.74 * u.powf(0.69) + 0.169 * u * c,
                    -0.12 - i as f32 * 0.03,
                ),
                scale: vec3(r * 1.31, r, r) * (1. + s * 0.14),
                ..Default::default()
            }
        });
    }
}
pub(super) fn train() -> Scene {
    let mut scene = source(true);
    scene.energy = 1.39;
    scene.shutter = 84;
    scene.sun = vec3(-0.41, 1., 0.22).normalize();
    let mut body = Paint::default();
    let mut lights = Paint::default();
    for x in [-5.51, -1.65] {
        carriage(&mut body, &mut lights, x);
    }
    engine(&mut body, &mut lights);
    body.finish(&mut scene, "Engine and coaches", 0.81);
    lights.finish(&mut scene, "Dining car lights", 1.72);
    wheels(&mut scene);
    steam(&mut scene);
    scene
}
