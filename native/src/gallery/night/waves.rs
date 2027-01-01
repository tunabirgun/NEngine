use super::*;

const COUNT: usize = 37;
const HEIGHT: f32 = 2.04;
const SPACING: f32 = 0.166;

fn camera(a: f32) -> Camera {
    Camera {
        target: vec3(0., 1.87, 0.),
        distance: 10.5 + 0.31 * a.cos(),
        yaw: 0.21 + 0.14 * a.sin(),
        pitch: 0.16 + 0.05 * a.cos(),
        fov: 29.,
    }
}

fn pedestal(s: &mut Scene) {
    let mut stage = Mesh::default();
    let mut dark = Mesh::default();
    let mut brass = Mesh::default();
    let mut trim = Mesh::default();
    // A studio sweep gives the shallow camera an unbroken backdrop.
    let mut profile = vec![(0., 12.)];
    for i in 0..=18 {
        let a = PI * 0.5 * i as f32 / 18.;
        profile.push((3. * (1. - a.cos()), -4. - 3. * a.sin()));
    }
    profile.push((12., -7.));
    for (y, z) in profile {
        let i = stage.positions.len() as u32;
        stage.positions.extend([vec3(-19., y, z), vec3(19., y, z)]);
        if i > 0 {
            stage
                .triangles
                .extend([[i - 2, i - 1, i], [i, i - 1, i + 1]]);
        }
    }
    add(s, "Cyclorama", stage, finish(0x28314b, 0.35, 0.29), true);
    block(&mut dark, vec3(0., 0.087, 0.), vec3(7.33, 0.174, 1.59));
    block(&mut trim, vec3(0., 0.18, 0.), vec3(7.29, 0.024, 1.55));
    block(&mut dark, vec3(0., 0.239, 0.), vec3(7.24, 0.096, 1.49));
    rod(
        &mut brass,
        vec3(-3.46, HEIGHT, 0.),
        vec3(3.46, HEIGHT, 0.),
        0.073,
        32,
    );
    for side in [-1., 1.] {
        let x = side * 3.32;
        let center = vec3(x, HEIGHT, 0.);
        for sign in [-1., 1.] {
            let foot = vec3(x, 0.285, sign * 0.51);
            rod(&mut dark, foot, center, 0.076, 20);
            rod(&mut brass, foot, foot + Vec3::Y * 0.094, 0.13, 24);
        }
        let dx = Vec3::X * side;
        rod(&mut dark, center - dx * 0.122, center + dx * 0.12, 0.19, 32);
        rod(
            &mut brass,
            center + dx * 0.121,
            center + dx * 0.175,
            0.14,
            32,
        );
        rod(
            &mut trim,
            center - dx * 0.105,
            center - dx * 0.086,
            0.196,
            32,
        );
        rod(
            &mut trim,
            center + dx * 0.086,
            center + dx * 0.105,
            0.196,
            32,
        );
    }
    add(
        s,
        "Graphite cradle",
        dark,
        finish(0x32384a, 0.3, 0.49),
        false,
    );
    add(
        s,
        "Axle and feet",
        brass,
        finish(0xe7b56e, 0.24, 0.73),
        true,
    );
    add(s, "Plinth edge light", trim, glow(0xffb95f, 1.7), false);
}

fn hue(t: f32) -> Vec3 {
    let palette = [0xfc5326, 0xff8f38, 0xffc362, 0x44e3ba, 0x24b2e6, 0x4261ea];
    let x = t * (palette.len() - 1) as f32;
    let i = (x as usize).min(palette.len() - 2);
    rgb(palette[i]).lerp(rgb(palette[i + 1]), x - i as f32)
}

pub fn ribbon() -> Scene {
    let mut s = animate(camera);
    s.ambient = 0.255;
    s.energy = 2.76;
    s.sun = vec3(-0.46, 0.75, 0.72);
    s.background = rgb(0x141b28);
    s.vignette = 0.41;
    s.focus = 10.6;
    s.aperture = 0.056;
    s.bloom = 0.26;
    s.lights = vec![
        lamp(vec3(-2.77, 4.85, 1.69), 0xffdaaf, 420., 0.79),
        lamp(vec3(3.55, 2.7, -1.2), 0x64baff, 236., 0.57),
        lamp(vec3(0.4, 4.8, -2.89), 0xd9ebff, 361., 0.63),
        lamp(vec3(0.3, 1.3, 3.21), 0xfffff2, 91., 0.72),
    ];
    pedestal(&mut s);
    let mut fin = Mesh::revolve(
        &[
            (0., -1.54),
            (0.37, -1.521),
            (0.75, -1.465),
            (0.97, -1.37),
            (1., -1.26),
            (0.78, -0.56),
            (0.7, 0.),
            (0.78, 0.56),
            (1., 1.26),
            (0.97, 1.37),
            (0.75, 1.465),
            (0.37, 1.521),
            (0., 1.54),
        ],
        20,
        false,
    );
    for p in &mut fin.positions {
        p.x *= 0.067;
        p.z *= 0.31;
    }
    let mut collar = Mesh::default();
    rod(&mut collar, Vec3::NEG_X * 0.081, Vec3::X * 0.081, 0.152, 24);
    for sign in [-1., 1.] {
        pod(
            &mut collar,
            Vec3::Y * sign * 1.491,
            vec3(0.047, 0.077, 0.191),
            Quat::IDENTITY,
            16,
        );
    }
    let proto = Object::new("Fin", fin, true);
    let trim = Object::new("Pivot", collar, true);
    for i in 0..COUNT {
        let t = i as f32 / (COUNT - 1) as f32;
        let position = vec3((i as f32 - 18.) * SPACING, HEIGHT, 0.);
        let mut blade = proto.clone();
        blade.name = format!("Vane {:02}", i + 1);
        blade.material = Material {
            color: hue(t),
            roughness: 0.204,
            metallic: 0.48,
            ..Default::default()
        };
        let mut pin = trim.clone();
        pin.name = format!("Brass pivot {:02}", i + 1);
        pin.material = finish(0xffda8d, 0.21, 0.71);
        for o in [&mut blade, &mut pin] {
            track(o, |a| {
                let wave = TAU * 1.32 * t - a;
                let theta = 88. * wave.sin() + 24. * (2. * wave + a + 0.46).sin();
                Transform {
                    position,
                    rotation: Vec3::X * theta,
                    ..Default::default()
                }
            });
        }
        s.objects.extend([blade, pin]);
    }
    s
}
