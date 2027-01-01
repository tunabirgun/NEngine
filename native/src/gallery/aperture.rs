//! Aperture. A portable receiver with a replaceable punched speaker baffle.
use crate::{
    environment::{Environment, presets},
    lettering::{Font, Title},
    mesh::Mesh,
    modifiers::Modifier,
    scene::{Camera, Material, Object, Scene},
    solid::Operation,
};
use glam::{Quat, Vec3, vec3};
use std::{
    f32::consts::{FRAC_PI_2, PI, TAU},
    sync::Arc,
};

const SPEAKER: Vec3 = vec3(-1.09, 1.68, 0.749);
const WIDTH: f32 = 2.463;
const HEIGHT: f32 = 2.257;
const THICKNESS: f32 = 0.049;
const VENTS: u32 = 16;
const PITCH: f32 = 0.128;

fn finish(rgb: u32, roughness: f32, metallic: f32) -> Material {
    let channel = |i: u32| (((rgb >> i) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(channel(16), channel(8), channel(0)),
        roughness,
        metallic,
        ..Default::default()
    }
}
fn ivory() -> Material {
    finish(0xffecc1, 0.39, 0.04)
}
fn brass() -> Material {
    finish(0xf3bd6c, 0.268, 0.81)
}
fn ink() -> Material {
    finish(0x122932, 0.37, 0.12)
}

fn add(s: &mut Scene, name: &str, mesh: Mesh, position: Vec3, mat: Material, smooth: bool) {
    let mut o = Object::new(name, mesh, smooth);
    o.transform.position = position;
    o.material = mat;
    s.objects.push(o);
}

fn place(mut mesh: Mesh, p: Vec3, q: Quat) -> Mesh {
    for v in &mut mesh.positions {
        *v = p + q * *v;
    }
    mesh
}

fn join(mesh: &mut Mesh, part: Mesh) {
    let base = mesh.positions.len() as u32;
    mesh.positions.extend(part.positions);
    mesh.triangles
        .extend(part.triangles.into_iter().map(|t| t.map(|i| i + base)));
}

fn block(size: Vec3) -> Mesh {
    let mut mesh = Mesh::cube();
    for p in &mut mesh.positions {
        *p *= size * 0.5;
    }
    mesh
}

fn shell(size: Vec3, r: f32) -> Mesh {
    // Stretch the planes between the eight corners of the stock fillet,
    // keeping the same physical radius on all edges.
    let mut mesh = Mesh::rounded_cube();
    for p in &mut mesh.positions {
        let side = p.signum();
        *p = side * size * 0.5 + (*p - side) * (r / 0.18);
    }
    mesh
}

fn facing(profile: &[(f32, f32)], sides: u32, closed: bool) -> Mesh {
    place(
        Mesh::revolve(profile, sides, closed),
        Vec3::ZERO,
        Quat::from_rotation_x(FRAC_PI_2),
    )
}

fn vent_x(i: u32) -> f32 {
    (i as f32 - (VENTS - 1) as f32 * 0.5) * PITCH
}

// Closed, convex cutters. The two rows of semicircular tips describe the
// edge of the speaker cone. Both end caps lie well outside the thin insert.
fn vent(x: f32) -> Mesh {
    const SEGMENTS: u32 = 8;
    const N: u32 = 2 * (SEGMENTS + 1);
    let r = 0.038;
    let half = (1.051_f32.powi(2) - x * x).sqrt() - r;
    let mut m = Mesh::default();
    for z in [-0.172, 0.153] {
        for i in 0..N {
            let (offset, angle) = if i <= SEGMENTS {
                (half, PI * i as f32 / SEGMENTS as f32)
            } else {
                (-half, PI * (i - 1) as f32 / SEGMENTS as f32)
            };
            let (sin, cos) = angle.sin_cos();
            m.positions.push(vec3(x + r * cos, offset + r * sin, z));
        }
    }
    m.positions
        .extend([vec3(x, 0., -0.172), vec3(x, 0., 0.153)]);
    for i in 0..N {
        let j = (i + 1) % N;
        m.triangles.extend([
            [i, j, j + N],
            [i, j + N, i + N],
            [2 * N, j, i],
            [2 * N + 1, i + N, j + N],
        ]);
    }
    m
}

fn speaker(s: &mut Scene) -> Result<(), String> {
    let mut openings = Mesh::default();
    for i in 0..VENTS {
        join(&mut openings, vent(vent_x(i)));
    }
    let mut o = Object::new(
        "Speaker grille",
        block(vec3(WIDTH, HEIGHT, THICKNESS)),
        false,
    );
    o.transform.position = SPEAKER;
    o.material = ivory();
    o.set_modifiers(vec![Modifier::Boolean {
        op: Operation::Difference,
        cutter: Arc::new(openings),
        name: "Sixteen speaker vents".into(),
        offset: Vec3::ZERO,
        rotation: Vec3::ZERO,
        scale: Vec3::ONE,
    }])?;
    s.objects.push(o);
    add(
        s,
        "Baffle trim",
        shell(vec3(2.614, 2.401, 0.11), 0.052),
        SPEAKER - Vec3::Z * 0.093,
        brass(),
        true,
    );
    add(
        s,
        "Speaker cloth",
        block(vec3(WIDTH + 0.023, HEIGHT + 0.023, 0.022)),
        SPEAKER - Vec3::Z * 0.041,
        finish(0x112226, 0.89, 0.),
        false,
    );
    let mut heads = Mesh::default();
    let mut slots = Mesh::default();
    for x in [-1.12, 1.12] {
        for y in [-1.019, 1.019] {
            let p = vec3(x, y, 0.024);
            join(
                &mut heads,
                place(
                    facing(
                        &[
                            (0., 0.),
                            (0.049, 0.),
                            (0.051, 0.009),
                            (0.043, 0.018),
                            (0., 0.018),
                        ],
                        24,
                        false,
                    ),
                    p,
                    Quat::IDENTITY,
                ),
            );
            join(
                &mut slots,
                place(
                    block(vec3(0.062, 0.011, 0.005)),
                    p + Vec3::Z * 0.018,
                    Quat::from_rotation_z(x * y * 0.5),
                ),
            );
        }
    }
    add(s, "Mounting screws", heads, SPEAKER, brass(), true);
    add(s, "Screw slots", slots, SPEAKER, ink(), false);
    Ok(())
}

fn receiver(s: &mut Scene) {
    let red = finish(0xf84b2c, 0.274, 0.064);
    let lower = finish(0xa92e20, 0.331, 0.085);
    let center = Vec3::Y * 1.68;
    add(
        s,
        "Vermilion case",
        shell(vec3(5.46, 2.88, 1.25), 0.285),
        center,
        red,
        true,
    );
    add(
        s,
        "Rear shell",
        shell(vec3(5.431, 2.85, 0.56), 0.213),
        center - Vec3::Z * 0.496,
        lower,
        true,
    );
    // Keep the seam concentric with the housing even at the corners.
    let mut seam = shell(vec3(5.468, 2.888, 0.6), 0.289);
    for v in &mut seam.positions {
        v.z *= 0.15;
    }
    add(
        s,
        "Case seam",
        seam,
        center - Vec3::Z * 0.373,
        brass(),
        true,
    );

    let mut feet = Mesh::default();
    let mut sockets = Mesh::default();
    let mut columns = Mesh::default();
    for sign in [-1., 1.] {
        for z in [-0.39, 0.32] {
            let foot = Mesh::revolve(
                &[
                    (0., 0.),
                    (0.131, 0.),
                    (0.148, 0.025),
                    (0.185, 0.27),
                    (0., 0.27),
                ],
                32,
                false,
            );
            join(
                &mut feet,
                place(foot, vec3(sign * 1.93, 0., z), Quat::IDENTITY),
            );
        }
        let p = vec3(1.722 * sign, 3.11, -0.114);
        let base = Mesh::revolve(
            &[
                (0., 0.),
                (0.183, 0.),
                (0.183, 0.045),
                (0.165, 0.073),
                (0., 0.073),
            ],
            48,
            false,
        );
        join(&mut sockets, place(base, p, Quat::IDENTITY));
        let post = Mesh::revolve(
            &[
                (0., 0.063),
                (0.11, 0.063),
                (0.104, 0.099),
                (0.084, 0.116),
                (0.084, 0.561),
                (0.102, 0.587),
                (0.112, 0.642),
                (0., 0.642),
            ],
            32,
            false,
        );
        join(&mut columns, place(post, p, Quat::IDENTITY));
    }
    add(s, "Rubber feet", feet, Vec3::ZERO, ink(), true);
    add(s, "Handle sockets", sockets, Vec3::ZERO, ink(), true);
    add(s, "Handle uprights", columns, Vec3::ZERO, brass(), true);
    let grip = vec3(0., 3.828, -0.114);
    add(
        s,
        "Carrying grip",
        shell(vec3(3.785, 0.256, 0.357), 0.119),
        grip,
        ivory(),
        true,
    );
    add(
        s,
        "Grip inlay",
        shell(vec3(3.538, 0.031, 0.025), 0.012),
        grip + Vec3::Z * 0.176,
        brass(),
        true,
    );
    let mut keys = Mesh::default();
    for i in 0..5 {
        let mesh = shell(vec3(0.244, 0.15, 0.249), 0.035);
        join(
            &mut keys,
            place(
                mesh,
                vec3(
                    (i - 2) as f32 * 0.276,
                    if i == 3 { 3.114 } else { 3.175 },
                    0.212,
                ),
                Quat::IDENTITY,
            ),
        );
    }
    add(s, "Station keys", keys, Vec3::ZERO, ivory(), true);
    add(
        s,
        "Key bed",
        block(vec3(1.416, 0.056, 0.296)),
        vec3(0., 3.123, 0.212),
        ink(),
        false,
    );
}

fn aerial(s: &mut Scene) {
    let foot = vec3(-2.177, 3.106, -0.29);
    let socket = Mesh::revolve(
        &[
            (0., 0.),
            (0.146, 0.),
            (0.146, 0.072),
            (0.121, 0.096),
            (0.079, 0.15),
            (0., 0.15),
        ],
        40,
        false,
    );
    add(s, "Aerial socket", socket, foot, brass(), true);
    let tilt = Quat::from_rotation_z(0.684);
    let base = foot + Vec3::Y * 0.113;
    let mast = Mesh::revolve(
        &[
            (0., 0.),
            (0.047, 0.),
            (0.047, 0.605),
            (0.052, 0.606),
            (0.052, 0.653),
            (0.032, 0.657),
            (0.032, 1.09),
            (0.036, 1.09),
            (0.036, 1.132),
            (0.019, 1.132),
            (0.019, 1.665),
            (0., 1.665),
        ],
        24,
        false,
    );
    add(
        s,
        "Telescoping aerial",
        place(mast, Vec3::ZERO, tilt),
        base,
        finish(0xc5d3cd, 0.207, 0.79),
        true,
    );
    let tip = Mesh::revolve(
        &[
            (0., 0.),
            (0.05, 0.),
            (0.05, 0.103),
            (0.045, 0.117),
            (0., 0.117),
        ],
        24,
        false,
    );
    add(
        s,
        "Aerial tip",
        place(tip, Vec3::ZERO, tilt),
        base + tilt * Vec3::Y * 1.62,
        ink(),
        true,
    );
}

fn dial(s: &mut Scene) -> Result<(), String> {
    let p = vec3(1.407, 2.043, 0.62);
    let rim = facing(
        &[
            (0., 0.),
            (0.896, 0.),
            (0.917, 0.026),
            (0.917, 0.109),
            (0.904, 0.138),
            (0.886, 0.149),
            (0.857, 0.149),
            (0.836, 0.14),
            (0.827, 0.11),
            (0.827, 0.07),
            (0., 0.07),
        ],
        112,
        false,
    );
    add(s, "Dial bezel", rim, p, brass(), true);
    let face = facing(
        &[(0., 0.061), (0.834, 0.061), (0.834, 0.093), (0., 0.093)],
        112,
        false,
    );
    add(
        s,
        "Deep teal dial",
        face,
        p,
        finish(0x0b3540, 0.42, 0.07),
        false,
    );
    let mut scale = Mesh::default();
    let mut digits = Mesh::default();
    let mut long_ticks = Mesh::default();
    for i in 0..=80 {
        let angle = 2.142 - 4.284 * i as f32 / 80.;
        let q = Quat::from_rotation_z(angle);
        let major = i % 16 == 0;
        let length = if major {
            0.132
        } else if i % 4 == 0 {
            0.089
        } else {
            0.048
        };
        let tick = block(vec3(if major { 0.024 } else { 0.012 }, length, 0.008));
        join(
            if major { &mut long_ticks } else { &mut scale },
            place(tick, q * vec3(0., 0.795 - length * 0.5, 0.099), q),
        );
        if major {
            let title = Title {
                text: (88 + i / 4).to_string(),
                font: Font::Hack,
                tracking: -0.025,
                size: 0.131,
                depth: 0.053,
                ..Default::default()
            };
            join(
                &mut digits,
                place(
                    title.build()?.mesh,
                    q * vec3(0., 0.54, 0.102),
                    Quat::IDENTITY,
                ),
            );
        }
    }
    let unit = Title {
        text: "FM  MHz".into(),
        font: Font::Hack,
        size: 0.13,
        depth: 0.05,
        ..Default::default()
    };
    join(
        &mut digits,
        place(unit.build()?.mesh, vec3(0., -0.499, 0.102), Quat::IDENTITY),
    );
    add(s, "Frequency scale", digits, p, ivory(), false);
    add(s, "Quarter megahertz ticks", scale, p, ivory(), false);
    add(s, "Dial divisions", long_ticks, p, brass(), false);
    let q = Quat::from_rotation_z(-0.813);
    let pointer = place(
        block(vec3(0.034, 1.001, 0.025)),
        q * vec3(0., 0.262, 0.137),
        q,
    );
    add(
        s,
        "Tuning needle",
        pointer,
        p,
        finish(0xff541e, 0.31, 0.05),
        false,
    );
    let pin = facing(
        &[
            (0., 0.116),
            (0.127, 0.116),
            (0.127, 0.172),
            (0.11, 0.194),
            (0., 0.194),
        ],
        48,
        false,
    );
    add(s, "Needle cap", pin, p, brass(), true);
    Ok(())
}

fn controls(s: &mut Scene) {
    for (label, x, angle) in [("Volume", 0.925, 0.45), ("Tuning", 1.889, -0.86)] {
        let center = vec3(x, 0.748, 0.61);
        let surround = facing(
            &[
                (0., 0.),
                (0.311, 0.),
                (0.311, 0.03),
                (0.301, 0.057),
                (0., 0.057),
            ],
            72,
            false,
        );
        add(
            s,
            &format!("{label} collar"),
            surround,
            center,
            brass(),
            true,
        );
        let mut body = facing(
            &[
                (0., 0.05),
                (0.245, 0.05),
                (0.261, 0.072),
                (0.261, 0.254),
                (0.246, 0.269),
                (0., 0.269),
            ],
            80,
            false,
        );
        for i in 0..40 {
            let q = Quat::from_rotation_z(TAU * i as f32 / 40.);
            join(
                &mut body,
                place(
                    block(vec3(0.018, 0.015, 0.164)),
                    q * vec3(0., 0.262, 0.16),
                    q,
                ),
            );
        }
        add(s, label, body, center, ink(), true);
        let cap = facing(
            &[
                (0., 0.265),
                (0.225, 0.265),
                (0.225, 0.278),
                (0.213, 0.288),
                (0., 0.288),
            ],
            64,
            false,
        );
        add(s, &format!("{label} cap"), cap, center, ivory(), true);
        let q = Quat::from_rotation_z(angle);
        add(
            s,
            &format!("{label} index"),
            place(
                block(vec3(0.027, 0.121, 0.011)),
                q * vec3(0., 0.145, 0.29),
                q,
            ),
            center,
            ink(),
            false,
        );
    }
}

pub fn aperture() -> Result<Scene, String> {
    let mut s = Scene::empty();
    s.grid = false;
    s.export_samples = 8;
    s.soft_highlights = true;
    s.vignette = 0.21;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.17;
    env.rotation = 23.;
    s.environment = Some(env);
    s.sun = vec3(-0.61, 1., 0.82).normalize();
    s.energy = 2.42;
    s.camera = Camera {
        target: vec3(-0.252, 2.16, 0.),
        yaw: 0.346,
        pitch: 0.197,
        distance: 13.2,
        fov: 23.,
    };
    speaker(&mut s)?;
    receiver(&mut s);
    aerial(&mut s);
    dial(&mut s)?;
    controls(&mut s);
    // A tangent quarter cylinder joins the floor to the backdrop.
    let mut sweep = Mesh::default();
    for i in -1..=33 {
        let (y, z) = match i {
            -1 => (0., 18.),
            33 => (18., -5.),
            _ => {
                let (sin, cos) = (FRAC_PI_2 * i as f32 / 32.).sin_cos();
                (2.5 * (1. - cos), -2.5 * (1. + sin))
            }
        };
        let a = sweep.positions.len() as u32;
        sweep.positions.extend([vec3(-25., y, z), vec3(25., y, z)]);
        if a > 0 {
            sweep
                .triangles
                .extend([[a - 2, a - 1, a], [a - 1, a + 1, a]]);
        }
    }
    add(
        &mut s,
        "Mint sweep",
        sweep,
        Vec3::ZERO,
        finish(0xb0ded3, 0.835, 0.),
        true,
    );
    s.validate()?;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec2;

    #[test]
    fn each_slot_opens_onto_the_cloth_and_removing_the_cutter_closes_it() {
        let mut s = Scene::empty();
        speaker(&mut s).unwrap();
        let (min, max) = s.objects[0].bounds();
        assert!((max - min).abs_diff_eq(vec3(WIDTH, HEIGHT, THICKNESS), 1e-5));
        assert!(matches!(
            &s.objects[0].modifiers[..],
            [Modifier::Boolean {op:Operation::Difference, cutter,..}] if cutter.triangles.len()<4000
        ));
        s.camera.yaw = 0.;
        s.camera.pitch = 0.;
        s.camera.distance = 2.;
        let hit = |s: &mut Scene, x: f32| {
            s.camera.target = SPEAKER + vec3(x, 0.021, 0.);
            s.pick(Vec2::ZERO, 1.).unwrap().index
        };
        for i in 0..VENTS {
            let through = hit(&mut s, vent_x(i));
            assert_eq!(s.objects[through].name, "Speaker cloth", "vent {i}");
            assert_eq!(hit(&mut s, vent_x(i) + PITCH * 0.5), 0, "rib {i}");
        }
        s.objects[0].set_modifiers(Vec::new()).unwrap();
        for i in 0..VENTS {
            assert_eq!(hit(&mut s, vent_x(i)), 0);
        }
    }

    #[test]
    fn radio_fits_gallery_budget_and_studio_frame() {
        let s = aperture().unwrap();
        let triangles: usize = s.objects.iter().map(|o| o.mesh.triangles.len()).sum();
        assert!(triangles < 100_000, "{triangles} triangles");
        assert!(serde_json::to_vec(&s).unwrap().len() < 24 * 1024 * 1024);
        let camera = s.camera.view_projection(1.6);
        for o in &s.objects {
            if o.name == "Mint sweep" {
                continue;
            }
            let matrix = camera * o.matrix();
            for &p in &o.mesh.positions {
                let q = matrix.project_point3(p);
                assert!(q.x.abs() < 0.98 && q.y.abs() < 0.98, "{} at {q}", o.name);
            }
        }
    }
}
