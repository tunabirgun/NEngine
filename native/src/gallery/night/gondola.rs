use super::*;

const RUN: f32 = 2.22;
const SLOPE: f32 = 0.115;
const TRACK: f32 = 3.66;
fn pivot(x: f32) -> Vec3 {
    vec3(x, TRACK + SLOPE * x, 0.)
}
fn camera(a: f32) -> Camera {
    let x = RUN * a.sin();
    Camera {
        target: vec3(x * 0.52, 1.98 + x * 0.082, 0.),
        distance: 10.6 + 0.32 * a.cos(),
        yaw: 0.39 + 0.085 * a.cos(),
        pitch: 0.035 + 0.048 * (a - 0.6).sin(),
        fov: 28.,
    }
}

fn cabin(s: &mut Scene) {
    let mut red = Mesh::default();
    let mut ivory = Mesh::default();
    let mut steel = Mesh::default();
    let mut glass = Mesh::default();
    let mut glint = Mesh::default();
    let mut bulbs = Mesh::default();
    let mut hinge = Mesh::default();
    let mut wheel = Mesh::default();
    let mut rims = Mesh::default();
    let mut cables = Mesh::default();
    let pitch = SLOPE.atan();
    let carriage = Quat::from_rotation_z(pitch);
    for z in [-0.39, 0.39] {
        rod(
            &mut cables,
            pivot(-14.) + Vec3::Z * z,
            pivot(14.) + Vec3::Z * z,
            0.019,
            12,
        );
        stamp(
            &mut hinge,
            Mesh::cube(),
            Vec3::Z * z,
            carriage,
            vec3(0.72, 0.046, 0.05),
        );
        for side in [-1., 1.] {
            let center = carriage * vec3(0.49 * side, 0.14, z);
            rod(
                &mut hinge,
                center,
                center - carriage * Vec3::Y * 0.14,
                0.042,
                10,
            );
            rod(
                &mut wheel,
                center - Vec3::Z * 0.052,
                center + Vec3::Z * 0.052,
                0.12,
                24,
            );
            rod(
                &mut rims,
                center - Vec3::Z * 0.063,
                center + Vec3::Z * 0.063,
                0.082,
                24,
            );
        }
    }
    rod(&mut hinge, Vec3::Z * 0.46, Vec3::NEG_Z * 0.46, 0.084, 16);
    for side in [-1., 1.] {
        for sign in [-1., 1.] {
            rod(
                &mut steel,
                vec3(0., 0., 0.28 * side),
                vec3(0.69 * sign, -1.03, 0.48 * side),
                0.054,
                12,
            );
        }
    }
    // Body coordinates are measured down from the suspension pin.
    block(&mut steel, vec3(0., -1.086, 0.), vec3(2.92, 0.092, 1.54));
    for x in [-1.08, 1.08] {
        block(&mut steel, vec3(x, -1.002, 0.), vec3(0.389, 0.091, 0.77));
        for j in -2..=2 {
            block(
                &mut ivory,
                vec3(x + j as f32 * 0.076, -0.953, 0.),
                vec3(0.028, 0.043, 0.72),
            );
        }
    }
    block(&mut red, vec3(0., -1.18, 0.), vec3(3.39, 0.17, 1.93));
    block(&mut ivory, vec3(0., -1.29, 0.), vec3(3.44, 0.074, 1.98));
    block(&mut glass, vec3(0., -1.8, 0.), vec3(3.18, 1.08, 1.75));
    block(&mut red, vec3(0., -2.69, 0.), vec3(3.22, 0.84, 1.8));
    block(
        &mut steel,
        vec3(0., -314. / 100., 0.),
        vec3(3.18, 0.11, 1.75),
    );
    block(&mut ivory, vec3(0., -2.4, 0.), vec3(3.24, 0.094, 1.82));
    block(&mut ivory, vec3(0., -2.525, 0.), vec3(3.24, 0.039, 1.82));
    for sign in [-1., 1.] {
        for i in -3..=3 {
            let x = i as f32 * 0.529;
            block(
                &mut red,
                vec3(x, -1.803, 0.875 * sign),
                vec3(0.055, 0.98, 0.06),
            );
            if i < 3 {
                let c = vec3(x + 0.26, -1.71, 0.878 * sign);
                stamp(
                    &mut glint,
                    Mesh::cube(),
                    c,
                    Quat::from_rotation_z(-0.41),
                    vec3(0.044, 0.34, 0.003),
                );
            }
        }
        for z in [-0.835, 0., 0.835] {
            block(
                &mut red,
                vec3(sign * 1.588, -1.803, z),
                vec3(0.06, 0.98, 0.075),
            );
        }
        for x in [-0.529, 0., 0.529] {
            block(
                &mut steel,
                vec3(x, -2.22, sign * 0.915),
                vec3(0.022, 1.79, 0.009),
            );
        }
        for z in [-0.579, 0.579] {
            rod(
                &mut steel,
                vec3(sign * 1.592, -2.77, z),
                vec3(sign * 1.654, -2.77, z),
                0.154,
                24,
            );
            rod(
                &mut bulbs,
                vec3(sign * 1.618, -2.77, z),
                vec3(sign * 1.672, -2.77, z),
                0.104,
                24,
            );
        }
        for i in 0..4 {
            block(
                &mut steel,
                vec3(1.615 * sign, -2.69 - 0.069 * i as f32, 0.),
                vec3(0.03, 0.036, 0.57),
            );
        }
        for x in [-1.465, -0.67, 0.67, 1.465] {
            rod(
                &mut steel,
                vec3(x, -2.65, 0.896 * sign),
                vec3(x, -2.95, 0.896 * sign),
                0.019,
                8,
            );
        }
        for side in [-1., 1.] {
            rod(
                &mut steel,
                vec3(0.67 * side, -2.76, 0.93 * sign),
                vec3(1.465 * side, -2.76, 0.93 * sign),
                0.023,
                10,
            );
        }
    }
    add(
        s,
        "Twin haul ropes",
        cables,
        finish(0x28384d, 0.4, 0.6),
        true,
    );
    for (name, m, mat) in [
        ("Rocker", hinge, finish(0x536276, 0.35, 0.4)),
        ("Sheaves", wheel, finish(0x14243a, 0.35, 0.4)),
        ("Wheel rims", rims, finish(0xe7b381, 0.31, 0.48)),
    ] {
        track(add(s, name, m, mat, false), |a| Transform {
            position: pivot(RUN * a.sin()),
            ..Default::default()
        });
    }
    for (name, m, mat) in [
        ("Vermilion cabin", red, finish(0xe52920, 0.26, 0.19)),
        ("Enamel stripes", ivory, finish(0xffe9b7, 0.39, 0.06)),
        ("Stays and rails", steel, finish(0x243449, 0.33, 0.39)),
        ("Tinted panes", glass, finish(0x316481, 0.18, 0.42)),
        ("Sky reflections", glint, finish(0x92b9cf, 0.29, 0.26)),
        ("Twin headlamps", bulbs, glow(0xffc06b, 3.7)),
    ] {
        track(add(s, name, m, mat, false), |a| {
            // Damped swing with a small lag behind the horizontal acceleration.
            let acceleration = RUN * (TAU * FPS as f32 / END as f32).powi(2);
            let angle = (0.5 * acceleration * (a - 0.11).sin() / 9.8).atan();
            Transform {
                position: pivot(RUN * a.sin()),
                rotation: Vec3::Z * angle.to_degrees(),
                ..Default::default()
            }
        });
    }
}

fn peaks(s: &mut Scene) {
    let mut stone = Mesh::default();
    let mut snow = Mesh::default();
    for i in 0..16 {
        let f = i as f32;
        let z = -17. - 3.2 * (f * 4.78).sin() - 8. * (i % 2) as f32;
        let top = vec3(
            -40. + 4.38 * f,
            6. + 3.3 * (f * 4.14).cos() + 1.4 * (f * 1.96).sin(),
            z,
        );
        let mut snowline = [Vec3::ZERO; 18];
        let mut base = snowline;
        for j in 0..18 {
            let w = j as f32;
            let (sn, cs) = (TAU * w / 18. + f).sin_cos();
            let ridge = vec3(cs, 0., sn) * (1.02 + 0.24 * (f * 4.8 + w * 2.73).cos());
            let depth = 3.7 + 1.08 * (f + w * 5.89).sin() + 1.31 * (w * 1.55).sin();
            snowline[j] = top + (ridge * 0.84 - Vec3::Y) * depth;
            base[j] = top + (ridge * 0.91 - Vec3::Y) * (top.y + 8.4);
        }
        for j in 0..18 {
            let k = (j + 1) % 18;
            let i = snow.positions.len() as u32;
            snow.positions.extend([snowline[j], top, snowline[k]]);
            snow.triangles.push([i, i + 1, i + 2]);
            let i = stone.positions.len() as u32;
            stone
                .positions
                .extend([base[j], snowline[j], snowline[k], base[k]]);
            stone
                .triangles
                .extend([[i, i + 1, i + 2], [i, i + 2, i + 3]]);
        }
    }
    add(s, "Alpine rock", stone, finish(0x4c6885, 0.97, 0.), false);
    add(s, "Snowfields", snow, finish(0xfff2e4, 0.84, 0.), false);
    let mut pine = Mesh::default();
    let mut frost = Mesh::default();
    let mut bank = Mesh::default();
    for i in 0..109 {
        let a = i as f32;
        let x = (a * 4.71) % 31. - 17.;
        let p = vec3(
            x,
            -4.25 + 0.035 * x * x + 0.52 * (x * 1.7).sin(),
            -9.6 + (a * 1.21) % 7.,
        );
        let h = 2.6 + 1.3 * (1. + (a * 0.83).cos());
        for j in 0..4 {
            let f = j as f32;
            let origin = p + Vec3::Y * h * f * 0.179;
            let r = h * (0.18 - 0.024 * f);
            let l = h * (0.429 - 0.021 * f);
            stamp(
                &mut pine,
                Mesh::revolve(&[(0., 0.), (r, 0.), (0., l)], 10, false),
                origin,
                Quat::IDENTITY,
                Vec3::ONE,
            );
            stamp(
                &mut frost,
                Mesh::revolve(&[(0., 0.), (r * 0.93, 0.), (0., l * 0.89)], 10, false),
                origin + Vec3::Y * l * 0.16,
                Quat::IDENTITY,
                Vec3::ONE,
            );
        }
        pod(&mut bank, p, vec3(2., 1., 1.72), Quat::IDENTITY, 12);
    }
    add(s, "Fir valley", pine, finish(0x103f52, 0.79, 0.), false);
    add(
        s,
        "Snow on the firs",
        frost,
        finish(0xb7d6f3, 0.84, 0.),
        false,
    );
    add(s, "Snow banks", bank, finish(0xa4c5da, 0.97, 0.), true);
}

pub fn alpine() -> Scene {
    let mut s = animate(camera);
    s.ambient = 0.275;
    s.energy = 4.38;
    s.sun = vec3(-0.58, 0.61, 0.77);
    s.focus = 10.15;
    s.aperture = 0.082;
    s.fog = 0.007;
    s.background = rgb(0x6cb7e8);
    s.vignette = 0.32;
    s.bloom = 0.13;
    s.lights.push(lamp(vec3(2., 4., 3.6), 0xffedc9, 122., 0.77));
    peaks(&mut s);
    cabin(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suspended_body_and_carriage_share_a_pivot_on_the_cable_line() {
        let s = alpine();
        let object = |name: &str| s.objects.iter().find(|o| o.name == name).unwrap();
        let carriage = object("Rocker");
        let hanger = object("Stays and rails");
        let body = object("Vermilion cabin");
        for f in 1..=END {
            let attachment = carriage.at(f).position;
            assert!(attachment.abs_diff_eq(pivot(attachment.x), 1e-5));
            assert_eq!(attachment, hanger.at(f).position);
            assert_eq!(hanger.at(f), body.at(f));
        }
    }
}
