//! Ripple. Three crowns of lacquered paddles move on vertical guides.
//! The outer wave has two crests. The middle one runs against the others.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    motion_array::{self, Effect, Layout, Settings},
    scene::{Camera, Interpolation, Material, Object, Scene},
};
use glam::{Vec3, vec3};
use std::f32::consts::TAU;

const PERIOD: u32 = 120;
const TURN: f32 = 3.;

fn pigment(rgb: u32) -> Vec3 {
    let c = |shift: u32| (((rgb >> shift) & 255) as f32 / 255.).powf(2.2);
    vec3(c(16), c(8), c(0))
}

fn finish(rgb: u32, roughness: f32, metallic: f32) -> Material {
    Material {
        color: pigment(rgb),
        roughness,
        metallic,
        ..Default::default()
    }
}

fn place(s: &mut Scene, name: &str, mesh: Mesh, material: Material) {
    let mut o = Object::new(name, mesh, true);
    o.material = material;
    s.objects.push(o);
}

fn stamp(mesh: &mut Mesh, part: &Mesh, offset: Vec3) {
    let first = mesh.positions.len() as u32;
    mesh.positions
        .extend(part.positions.iter().map(|v| *v + offset));
    mesh.triangles
        .extend(part.triangles.iter().map(|face| face.map(|i| first + i)));
}

struct Crown {
    name: &'static str,
    count: u32,
    delay: u32,
    radius: f32,
    level: f32,
    stroke: f32,
    half_width: f32,
    half_length: f32,
    glaze: u32,
}

const CROWNS: [Crown; 3] = [
    Crown {
        name: "Lagoon",
        count: 60,
        delay: 4,
        radius: 3.23,
        level: 1.31,
        stroke: 0.40,
        half_width: 0.104,
        half_length: 0.537,
        glaze: 0x056888,
    },
    Crown {
        name: "Jade",
        count: 40,
        delay: 3,
        radius: 2.14,
        level: 1.57,
        stroke: 0.56,
        half_width: 0.098,
        half_length: 0.471,
        glaze: 0x11c3b2,
    },
    Crown {
        name: "Foam",
        count: 24,
        delay: 5,
        radius: 1.24,
        level: 1.85,
        stroke: 0.58,
        half_width: 0.084,
        half_length: 0.358,
        glaze: 0xffedbd,
    },
];

fn crown(s: &mut Scene, ring: &Crown, reverse: bool, guides: &mut Mesh) {
    // A superellipse fits a broad highlight on top. Narrow the inner tip
    // to leave room for the yaw motion in the denser part of each ring.
    let mut blade = Mesh::revolve(
        &[
            (0., -0.51),
            (0.85, -0.51),
            (1., -0.48),
            (1., 0.075),
            (0.985, 0.101),
            (0.90, 0.119),
            (0.76, 0.127),
            (0., 0.13),
        ],
        24,
        false,
    );
    let mut colors = Vec::with_capacity(blade.positions.len());
    let glaze = pigment(ring.glaze);
    let edge = pigment(0xfff8e3);
    for p in &mut blade.positions {
        let r = p.x.hypot(p.z);
        if r > 0. {
            let rounded = |x: f32| x.signum() * r * (x.abs() / r).sqrt();
            let z = rounded(p.z);
            p.x = rounded(p.x) * ring.half_width * (0.92 + 0.08 * z);
            p.z = z * ring.half_length;
        }
        let shoulder = ((p.y - 0.075) / 0.055).clamp(0., 1.);
        colors.push(glaze.lerp(edge, 0.21 * shoulder).extend(1.));
        p.y -= 0.13 * p.z;
    }
    let shaft = Mesh::revolve(
        &[(0., -2.6), (0.041, -2.6), (0.041, -0.49), (0., -0.49)],
        12,
        false,
    );
    stamp(&mut blade, &shaft, Vec3::ZERO);
    colors.resize(blade.positions.len(), pigment(0xe4ad58).extend(1.));
    let mut source = Object::new(ring.name, blade, true);
    source.vertex_colors = Some(colors.into());
    source.transform.position.y = ring.level;
    source.material = finish(0xffffff, 0.265, 0.135);
    let index = s.objects.len();
    s.objects.push(source);
    let settings = Settings {
        layout: Layout::Ring,
        effect: Effect::Wave,
        count: ring.count,
        radius: ring.radius,
        face_out: true,
        height: ring.stroke,
        turn: TURN,
        start: 1,
        duration: PERIOD,
        delay: ring.delay,
        reverse,
        ..Default::default()
    };
    motion_array::apply(s, index, settings).expect("Ripple crown fits motion array limits");
    let socket = Mesh::revolve(
        &[
            (0.047, 0.17),
            (0.087, 0.17),
            (0.087, 0.24),
            (0.079, 0.26),
            (0.047, 0.26),
        ],
        16,
        true,
    );
    for blade in &s.objects[index..] {
        let center = blade.transform.position.with_y(0.);
        stamp(guides, &socket, center);
    }
}

fn stage(s: &mut Scene) {
    let ink = finish(0x101f2a, 0.39, 0.19);
    let gold = finish(0xf1b859, 0.22, 0.84);
    let lathe = |profile: &[(f32, f32)]| Mesh::revolve(profile, 160, false);
    place(
        s,
        "Plinth",
        lathe(&[
            (0., 0.),
            (3.77, 0.),
            (3.77, 0.036),
            (3.955, 0.036),
            (3.99, 0.065),
            (4., 0.105),
            (3.99, 0.14),
            (3.95, 0.18),
            (3.89, 0.185),
            (0., 0.185),
        ]),
        ink,
    );
    place(
        s,
        "Rolled brass lip",
        Mesh::revolve(
            &[
                (3.852, 0.181),
                (3.91, 0.181),
                (3.91, 0.191),
                (3.904, 0.2),
                (3.862, 0.2),
                (3.852, 0.191),
            ],
            192,
            true,
        ),
        gold,
    );
    place(
        s,
        "Spindle",
        lathe(&[
            (0., 0.18),
            (0.756, 0.18),
            (0.756, 1.23),
            (0.741, 1.29),
            (0.704, 1.324),
            (0.65, 1.34),
            (0., 1.34),
        ]),
        ink,
    );
    place(
        s,
        "Cup",
        lathe(&[
            (0., 1.33),
            (0.62, 1.33),
            (0.657, 1.35),
            (0.678, 1.4),
            (0.678, 1.48),
            (0.669, 1.5),
            (0.646, 1.51),
            (0.604, 1.51),
            (0., 1.435),
        ]),
        gold,
    );
    let mut core = Object::new("Vermilion pearl", Mesh::sphere(), true);
    core.transform.position.y = 1.868;
    core.transform.scale = Vec3::splat(0.645);
    core.material = finish(0xff491d, 0.205, 0.195);
    s.objects.push(core);
    let mut ground = Object::new("Linen", Mesh::plane(), false);
    ground.transform.position.y = -0.002;
    ground.transform.scale = Vec3::splat(32.);
    ground.material = finish(0xebe1c5, 0.87, 0.);
    s.objects.push(ground);
}

pub fn ripple() -> Scene {
    let mut s = Scene::empty();
    s.end = PERIOD;
    s.fps = 30;
    s.shutter = 120;
    s.loop_exposure = true;
    s.grid = false;
    s.export_samples = 8;
    s.soft_highlights = true;
    s.vignette = 0.225;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.09;
    env.rotation = -24.;
    s.environment = Some(env);
    s.sun = vec3(-0.72, 1., 0.39).normalize();
    s.energy = 2.32;
    s.camera_curve = Interpolation::Linear;
    for frame in 1..=PERIOD + 1 {
        let (sin, cos) = (TAU * ((frame - 1) % PERIOD) as f32 / PERIOD as f32).sin_cos();
        s.camera_keys.insert(
            frame,
            Camera {
                yaw: 0.41 + 0.09 * sin,
                pitch: 0.714 + 0.073 * cos,
                target: Vec3::Y * (0.145 - 0.115 * cos),
                distance: 16.35 + 0.22 * cos,
                fov: 25.2,
            },
        );
    }
    s.camera = s.camera_keys[&1];
    let mut guides = Mesh::default();
    for (i, ring) in CROWNS.iter().enumerate() {
        crown(&mut s, ring, i == 1, &mut guides);
    }
    place(
        &mut s,
        "Guide collars",
        guides,
        finish(0xdf9948, 0.27, 0.76),
    );
    stage(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crowns_fit_their_sectors_throughout_the_wave() {
        let s = ripple();
        let triangles: usize = s.objects.iter().map(|o| o.mesh.triangles.len()).sum();
        assert!(triangles < 160_000);
        assert!(serde_json::to_vec(&s).unwrap().len() < 25 * 1024 * 1024);

        let mut index = 0;
        let mut limit = 3.85;
        for ring in CROWNS {
            // Bound the entire continuous sweep, including shutter poses
            // between sampled frames, by a sector inside the brass lip.
            let sine = TURN.to_radians().sin();
            let across = ring.half_width + ring.half_length * sine;
            let along = ring.half_length + ring.half_width * sine;
            let inner = ring.radius - along;
            assert!(across < inner * (0.5 * TAU / ring.count as f32).tan());
            assert!((ring.radius + along).hypot(across) < limit);
            limit = inner;

            for o in &s.objects[index..index + ring.count as usize] {
                assert_eq!(o.keys[&1], o.keys[&(PERIOD + 1)]);
                assert!(
                    o.mesh
                        .positions
                        .iter()
                        .all(|p| { p.x.abs() <= ring.half_width && p.z.abs() <= ring.half_length })
                );
            }
            index += ring.count as usize;
        }
        assert!(limit > 0.756);
    }

    #[test]
    fn base_and_crests_remain_in_frame() {
        let s = ripple();
        for frame in 1..=PERIOD {
            let camera = s.camera_at(frame).view_projection(1.6);
            for o in &s.objects {
                if o.name == "Linen" {
                    continue;
                }
                let pose = o.at(frame).matrix();
                let projection = camera * pose;
                // The captive ends of the guides move beneath the stage.
                for &p in o.mesh.positions.iter().filter(|p| p.y > -2.) {
                    let q = projection.project_point3(p);
                    assert!(
                        q.x.abs() < 0.96 && q.y.abs() < 0.96,
                        "{} frame {frame}: {q}",
                        o.name
                    );
                }
            }
        }
    }
}
