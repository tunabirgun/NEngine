//! Air Mail. The camera tracks beside the fuselage for five seconds.
//! A right bank gives way to a left bank at mid-shot. The pilot climbs
//! over a bank of clouds and levels out for the next pass.
use super::*;

fn pose(t: f32) -> Transform {
    Transform {
        position: vec3(
            0.257 * (t - 0.36).sin(),
            0.182 * (2. * t + 0.3).sin(),
            0.24 * t.cos(),
        ),
        rotation: vec3(
            13.1 * t.cos() + 2.48 * (2. * t - 0.83).sin(),
            -31. - 6.7 * (t - 0.64).sin(),
            2.12 + 4.71 * (2. * t + 0.42).cos(),
        ),
        ..Default::default()
    }
}

const RED: u32 = 0xe43721;
const WHITE: u32 = 0xffefc6;
const BLUE: u32 = 0x1b304c;
const GOLD: u32 = 0xffb632;

fn along_x(m: &mut Mesh, profile: &[(f32, f32)]) {
    stamp(
        m,
        &lathe(profile),
        Vec3::ZERO,
        Quat::from_rotation_z(-FRAC_PI_2),
        Vec3::ONE,
    );
}

fn fuselage(s: &mut Scene) {
    let mut body = Mesh::default();
    let mut cowl = Mesh::default();
    let mut trim = Mesh::default();
    let mut steel = Mesh::default();
    let mut dark = Mesh::default();
    let mut brass = Mesh::default();
    let mut leather = Mesh::default();
    along_x(
        &mut body,
        &[
            (0., -2.76),
            (0.081, -2.737),
            (0.13, -2.54),
            (0.181, -2.01),
            (0.339, -1.12),
            (0.405, -0.65),
            (0.481, 0.24),
            (0.484, 0.89),
            (0.466, 1.36),
            (0.407, 1.41),
            (0., 1.41),
        ],
    );
    along_x(
        &mut cowl,
        &[
            (0.462, 1.239),
            (0.506, 1.267),
            (0.539, 1.316),
            (0.543, 1.649),
            (0.518, 1.736),
            (0.477, 1.794),
            (0.432, 1.798),
            (0.408, 1.757),
            (0.402, 1.687),
        ],
    );
    along_x(&mut trim, &[(0.544, 1.356), (0.545, 1.469)]);
    along_x(
        &mut steel,
        &[
            (0.507, 1.738),
            (0.51, 1.75),
            (0.481, 1.791),
            (0.437, 1.804),
            (0.409, 1.782),
            (0.397, 1.759),
        ],
    );
    along_x(&mut dark, &[(0.431, 1.528), (0.422, 1.706), (0., 1.706)]);
    along_x(
        &mut brass,
        &[
            (0.149, 1.694),
            (0.148, 1.95),
            (0.114, 2.017),
            (0.07, 2.05),
            (0., 2.063),
        ],
    );
    for i in 0..12 {
        let q = Quat::from_rotation_x(TAU * i as f32 / 12.);
        let p = vec3(1.73, 0., 0.);
        strut(
            &mut steel,
            p + q * Vec3::Y * 0.16,
            p + q * Vec3::Y * 0.397,
            0.048,
        );
        stamp(
            &mut brass,
            &oval(6),
            q * vec3(1.525, 0.542, 0.),
            q,
            Vec3::splat(0.017),
        );
    }
    // The ivory arrow follows the loft instead of hovering over the taper.
    for sign in [-1., 1.] {
        for (lo, hi, a, b) in [
            (-2.54, -2.01, 0.13, 0.181),
            (-2.01, -1.12, 0.181, 0.339),
            (-1.12, -0.65, 0.339, 0.405),
            (-0.65, 0.24, 0.405, 0.481),
            (0.24, 0.89, 0.481, 0.484),
            (0.89, 1.27, 0.484, 0.47),
        ] {
            patch(&mut trim, 10, 3, |u, v| {
                let x = lo + (hi - lo) * u;
                let r = a + u * (b - a) + 0.003;
                let theta = 0.159 * (x - 0.84) + (v - 0.5) * 0.311;
                vec3(x, -theta.sin() * r, sign * theta.cos() * r)
            });
        }
    }
    let cabin = vec3(-0.616, 0.369, 0.);
    stamp(
        &mut leather,
        &oval(15),
        cabin,
        Quat::from_rotation_z(0.129),
        vec3(0.421, 0.131, 0.276),
    );
    stamp(
        &mut dark,
        &oval(15),
        cabin + Vec3::Y * 0.028,
        Quat::from_rotation_z(0.129),
        vec3(0.371, 0.119, 0.238),
    );
    stamp(
        &mut leather,
        &oval(13),
        vec3(-0.914, 0.49, 0.),
        Quat::from_rotation_z(0.18),
        vec3(0.103, 0.185, 0.189),
    );
    let mut shield = Mesh::default();
    patch(&mut shield, 32, 9, |u, v| {
        let phi = (u - 0.5) * PI;
        let a = v * 1.48;
        vec3(
            -0.439 + 0.206 * phi.cos() * a.cos(),
            0.426 + 0.281 * a.sin(),
            0.274 * phi.sin() * a.cos(),
        )
    });
    let mut glass = piece("Windshield", shield, 0x52899a, 0.12);
    glass.material.metallic = 0.46;
    animate(s, glass, pose);
    animate(s, piece("Airframe", body, RED, 0.24), pose);
    animate(s, piece("Radial engine cowl", cowl, BLUE, 0.23), pose);
    animate(s, piece("Ivory flashes", trim, WHITE, 0.36), pose);
    animate(s, piece("Cockpit leather", leather, 0x61291c, 0.57), pose);
    animate(s, piece("Engine recesses", dark, 0x121928, 0.68), pose);
    let mut steel = piece("Nickel plating", steel, 0xabc6c7, 0.29);
    steel.material.metallic = 0.74;
    animate(s, steel, pose);
    let mut hub = piece("Spinner", brass, GOLD, 0.18);
    hub.material.metallic = 0.49;
    animate(s, hub, pose);
}

// Rounded tips and the changing chord are shared by the gussets, wing panels
// and trim so adjacent colours meet without overlapping coplanar geometry.
fn wing(u: f32, t: f32, upper: bool) -> Vec3 {
    let span = if upper { 3.33 } else { 3.04 };
    let tip = ((u.abs() - 0.865).max(0.) / 0.135).min(1.);
    let chord = 0.516 * (1. - 0.835 * (1. - (1. - tip * tip).sqrt()));
    let (sn, cs) = (t * TAU).sin_cos();
    let x = if upper { 0.413 } else { 0.237 };
    let y = if upper { 0.81 } else { -0.342 };
    vec3(
        x + chord * cs,
        y + chord * (0.133 * sn * (1. + 0.32 * cs) + 0.089 * (1. - cs * cs)) + 0.064 * u * u,
        u * span,
    )
}

fn surfaces(s: &mut Scene) {
    let mut ivory = Mesh::default();
    let mut scarlet = Mesh::default();
    let mut amber = Mesh::default();
    let mut struts = Mesh::default();
    let mut wires = Mesh::default();
    for upper in [false, true] {
        for side in [-1., 1.] {
            for (a, b, target) in [
                (0., 0.701, &mut ivory),
                (0.701, 0.756, &mut amber),
                (0.756, 0.822, &mut scarlet),
            ] {
                patch(target, 8, 24, |u, v| {
                    wing(side * (a + (b - a) * u), v, upper)
                });
            }
            patch(&mut ivory, 3, 24, |u, v| {
                wing(side * (0.822 + 0.043 * u), v, upper)
            });
            patch(&mut scarlet, 22, 24, |u, v| {
                wing(side * (0.865 + 0.135 * u), v, upper)
            });
            // Close the small end face with an inset oval.
            let tip = wing(side, 0., upper);
            stamp(
                &mut scarlet,
                &oval(7),
                tip - Vec3::X * 0.087,
                Quat::IDENTITY,
                vec3(0.101, 0.019, 0.015),
            );
        }
    }
    for side in [-1., 1.] {
        for x in [-0.014, 0.604] {
            let top = vec3(x + 0.173, 0.853, 2.215 * side);
            let bottom = vec3(x, -0.312, 2.215 * side);
            strut(&mut struts, bottom, top, 0.036);
            strut(
                &mut struts,
                vec3(x, 0.268, (318. / 1000.) * side),
                vec3(x + 0.173, 0.82, 0.632 * side),
                0.031,
            );
            strut(
                &mut wires,
                bottom,
                vec3(x + 0.173, 0.81, 0.657 * side),
                0.008,
            );
            strut(&mut wires, top, vec3(x, -318. / 1000., 0.613 * side), 0.008);
        }
        strut(
            &mut wires,
            vec3(-0.014, -0.312, 2.215 * side),
            vec3(0.777, 0.852, 2.215 * side),
            0.009,
        );
        strut(
            &mut wires,
            vec3(0.604, -0.312, 2.215 * side),
            vec3(0.159, 0.852, 2.215 * side),
            0.009,
        );
    }
    // Stabilizers and the alternating colours on the rudder.
    stamp(
        &mut scarlet,
        &oval(18),
        vec3(-2.266, 0.075, 0.),
        Quat::IDENTITY,
        vec3(0.453, 0.063, 1.154),
    );
    for (a, b, target) in [
        (-1.56, -0.39, &mut scarlet),
        (-0.39, 0.222, &mut ivory),
        (0.222, 1.56, &mut amber),
    ] {
        patch(target, 13, 30, |u, v| {
            let alpha = a + (b - a) * u;
            let (sn, cs) = (v * TAU).sin_cos();
            vec3(
                -2.31 + 0.409 * alpha.cos() * cs - 0.091 * alpha.sin(),
                0.299 + 0.547 * alpha.sin(),
                0.067 * alpha.cos() * sn,
            )
        });
    }
    animate(s, piece("Wing fabric", ivory, WHITE, 0.46), pose);
    animate(s, piece("Vermilion wingtips", scarlet, RED, 0.32), pose);
    animate(s, piece("Signal bands", amber, GOLD, 0.34), pose);
    animate(s, piece("Cabane struts", struts, BLUE, 0.32), pose);
    animate(s, piece("Flying wires", wires, 0x45443e, 0.44), pose);
}

fn wheels(s: &mut Scene) {
    let mut tires = Mesh::default();
    let mut rims = Mesh::default();
    let mut forks = Mesh::default();
    let mut pins = Mesh::default();
    for sign in [-1., 1.] {
        let center = vec3(0.568, -1.034, sign * 0.675);
        let rotation = Quat::from_rotation_x(FRAC_PI_2);
        stamp(
            &mut tires,
            &Mesh::torus(),
            center,
            rotation,
            vec3(0.279, 0.287, 0.279),
        );
        stamp(
            &mut rims,
            &lathe(&[
                (0., -0.062),
                (0.15, -0.051),
                (0.158, 0.),
                (0.15, 0.051),
                (0., 0.062),
            ]),
            center,
            rotation,
            Vec3::ONE,
        );
        stamp(
            &mut pins,
            &oval(9),
            center,
            Quat::IDENTITY,
            vec3(0.059, 0.059, 0.084),
        );
        for x in [-0.15, 0.96] {
            strut(
                &mut forks,
                vec3(x, -0.28, sign * 0.277),
                center - Vec3::Z * (sign * 0.136),
                0.041,
            );
        }
    }
    strut(
        &mut forks,
        vec3(0.568, -1.034, -0.66),
        vec3(0.568, -1.034, 0.66),
        0.034,
    );
    strut(
        &mut forks,
        vec3(-2.41, 0., 0.),
        vec3(-2.56, -0.34, 0.),
        0.031,
    );
    stamp(
        &mut tires,
        &oval(9),
        vec3(-2.56, -0.34, 0.),
        Quat::IDENTITY,
        vec3(0.094, 0.094, 0.044),
    );
    animate(s, piece("Tires", tires, 0x1e2333, 0.79), pose);
    animate(s, piece("Wheel covers", rims, RED, 0.37), pose);
    animate(s, piece("Hubs", pins, GOLD, 0.22), pose);
    animate(s, piece("Undercarriage", forks, BLUE, 0.33), pose);
}

fn propeller(s: &mut Scene) {
    let blade = |a: f32, b: f32| {
        let mut m = Mesh::default();
        for side in [-1., 1.] {
            patch(&mut m, 20, 16, |u, v| {
                let t = a + (b - a) * u;
                let q = (t * 0.982 + 0.012) * PI;
                let r = 0.114 * q.sin().sqrt();
                let (sn, cs) = (v * TAU).sin_cos();
                vec3(1.864, side * (0.079 + t * 0.98), 0.)
                    + Quat::from_rotation_y(0.74 - 0.64 * t)
                        * vec3(0.33 * r * cs, 0., r * sn + 0.045 * side * t)
            });
        }
        m
    };
    for (name, m, c) in [
        ("Propeller", blade(0., 0.861), BLUE),
        ("Blade tips", blade(0.861, 1.), GOLD),
    ] {
        let mut o = piece(name, m, c, 0.31);
        for f in 0..=s.end {
            let mut p = pose(phase(f, s.end));
            // Keep yaw and pitch with the fuselage. Local X is the prop shaft.
            p.rotation.x += f as f32 / s.end as f32 * 360. * 7.;
            o.keys.insert(f + 1, p);
        }
        o.transform = o.at(1);
        s.objects.push(o);
    }
}

fn clouds(s: &mut Scene) {
    // Each cloud follows a broad ellipse below the flight path. The return
    // arc is out of frame, so every visible cloud drifts in the same direction.
    let ball = oval(11);
    for (layer, z) in [-11.8, -7.9, -4.6].into_iter().enumerate() {
        let l = layer as f32;
        for i in 0..6 {
            let k = i as f32;
            let mut cumulus = Mesh::default();
            let j = k * 2.53 + l;
            for h in 0..7 {
                let w = h as f32;
                let r = 0.69 + 0.366 * (j + w * 2.13).sin() + 0.76 * (w * PI / 6.).sin();
                let origin = vec3(
                    (w - 3.) * 0.91,
                    0.136 * (j + w).sin(),
                    0.493 * (w * 3.73).cos(),
                );
                stamp(
                    &mut cumulus,
                    &ball,
                    origin,
                    Quat::IDENTITY,
                    vec3(r * 1.37, r, r),
                );
            }
            stamp(
                &mut cumulus,
                &ball,
                vec3(0., -0.42, 0.),
                Quat::IDENTITY,
                vec3(3.8, 0.547, 1.12),
            );
            let mut cloud = piece(
                &format!("Cumulus {}.{}", layer + 1, i + 1),
                cumulus,
                0xfff2db,
                0.89,
            );
            cloud.material.emission = 0.168;
            cloud.cast_shadow = false;
            animate(s, cloud, |t| {
                let a = t + TAU * k / 6. + l * 0.67;
                let radius = 13.8 - l * 2.31;
                Transform {
                    position: vec3(
                        -radius * a.sin(),
                        -2.85 + l * 0.074 + radius * (a.cos() - 1.) * 0.56 + 0.746 * j.sin(),
                        z,
                    ),
                    scale: Vec3::splat(1.27 - 0.188 * l),
                    ..Default::default()
                }
            });
        }
    }
    let mut vapor = Mesh::default();
    for i in 0..14 {
        let k = i as f32;
        stamp(
            &mut vapor,
            &ball,
            vec3(11.1 * (k * 8.4).sin(), 2.12 + (k * 1.36).cos() * 2.7, -14.7),
            Quat::IDENTITY,
            vec3(1.57 + 0.91 * k.cos(), 0.161 + 0.118 * k.sin(), 0.307),
        );
    }
    let mut wisps = piece("High cirrus", vapor, 0xfffcef, 0.87);
    wisps.material.emission = 0.246;
    wisps.cast_shadow = false;
    animate(s, wisps, |t| Transform {
        position: Vec3::X * (1.61 * t.cos()),
        ..Default::default()
    });
}

pub fn airmail() -> Scene {
    let mut s = movie(5, 90, |t| Camera {
        target: vec3(-0.151 + 0.062 * (t + 0.77).sin(), -0.012, 0.034),
        yaw: 0.209 + 0.095 * t.sin(),
        pitch: 0.081 + 0.054 * (t - 0.75).cos(),
        distance: 11.37 + 0.49 * (t + 0.48).cos(),
        fov: 28.,
    });
    s.sun = vec3(0.64, 0.95, 0.583).normalize();
    s.energy = 4.7;
    s.ambient = 0.46;
    s.fog = 0.004;
    s.vignette = 0.136;
    s.background = pigment(0x4aabe1);
    s.focus = 11.2;
    s.aperture = 0.092;
    clouds(&mut s);
    fuselage(&mut s);
    surfaces(&mut s);
    wheels(&mut s);
    propeller(&mut s);
    s
}
