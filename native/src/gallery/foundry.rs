//! Foundry. A tabletop turbine on a burgundy photographic sweep.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, TAU};

const AXIS: Vec3 = vec3(-0.62, 1.98, 0.);
const THROAT: f32 = 1.367;
const PANEL: Vec3 = vec3(1.643, 1.038, 0.302);
const TILT: f32 = -0.37;

fn finish(color: Vec3, metal: f32, roughness: f32) -> Material {
    Material {
        color,
        metallic: metal,
        roughness,
        ..Default::default()
    }
}

fn satin() -> Material {
    Material {
        pattern: 4,
        frequency: 2.73,
        contrast: 0.83,
        ..finish(vec3(0.68, 0.731, 0.761), 0.93, 0.296)
    }
}

fn copper() -> Material {
    finish(vec3(0.971, 0.422, 0.175), 0.937, 0.174)
}

fn ceramic() -> Material {
    finish(vec3(0.014, 0.061, 0.076), 0.34, 0.259)
}

fn graphite() -> Material {
    finish(vec3(0.009, 0.013, 0.021), 0.29, 0.39)
}

fn add<'a>(
    scene: &'a mut Scene,
    name: &str,
    mesh: Mesh,
    center: Vec3,
    material: Material,
) -> &'a mut Object {
    let mut obj = Object::new(name, mesh, true);
    obj.transform.position = center;
    obj.material = material;
    scene.objects.push(obj);
    scene.objects.last_mut().unwrap()
}

fn join(mesh: &mut Mesh, part: &Mesh, place: impl Fn(Vec3) -> Vec3) {
    let n = mesh.positions.len() as u32;
    mesh.positions
        .extend(part.positions.iter().map(|&p| place(p)));
    mesh.triangles
        .extend(part.triangles.iter().map(|t| t.map(|v| v + n)));
}

// Profiles are measured along the horizontal spindle, positive towards the camera.
fn turned(profile: &[(f32, f32)], sides: u32) -> Mesh {
    let mut mesh = Mesh::revolve(profile, sides, profile[0].0 > 0.);
    for p in &mut mesh.positions {
        *p = vec3(p.x, -p.z, p.y);
    }
    mesh
}

fn block(size: Vec3, fillet: f32) -> Mesh {
    let mut mesh = Mesh::rounded_cube();
    for p in &mut mesh.positions {
        let sign = p.signum();
        *p = sign * size * 0.5 + (*p - sign) * (fillet / 0.18);
    }
    mesh
}

// A thin closed airfoil swept through progressively steeper pitch.
// The turn of the leading edge carries a strip of reflected light.
fn airfoil() -> Mesh {
    const CHORD: u32 = 28;
    const SPAN: u32 = 18;
    let mut mesh = Mesh::default();
    for i in 0..=SPAN {
        let t = i as f32 / SPAN as f32;
        let radial = 0.386 + (THROAT - 0.415) * t;
        for j in 0..CHORD {
            let (v, u) = (j as f32 * TAU / CHORD as f32).sin_cos();
            let sweep = 0.063 * t + 0.319 * t * t;
            let angle = sweep + u * (0.209 - 0.027 * t);
            let (y, x) = angle.sin_cos();
            let z = 0.652 + v * 0.027 - u * (0.071 + 0.091 * t) - 0.041 * u * u;
            mesh.positions.push(vec3(x * radial, y * radial, z));
            if i > 0 {
                let a = (i - 1) * CHORD + j;
                let b = (i - 1) * CHORD + (j + 1) % CHORD;
                mesh.triangles
                    .extend([[a, b, b + CHORD], [a, b + CHORD, a + CHORD]]);
            }
        }
    }
    let end = SPAN * CHORD;
    for j in 1..CHORD - 1 {
        mesh.triangles
            .extend([[0, j + 1, j], [end, end + j, end + j + 1]]);
    }
    mesh
}

fn rotor(scene: &mut Scene) {
    let blade = airfoil();
    let mut rotor = Mesh::default();
    for i in 0..13 {
        let turn = Quat::from_rotation_z(i as f32 * TAU / 13.);
        join(&mut rotor, &blade, |p| turn * p);
    }
    let end = scene.end + 1;
    let impeller = add(
        scene,
        "Impeller",
        rotor,
        AXIS,
        finish(vec3(0.71, 0.803, 0.89), 0.965, 0.193),
    );
    impeller.keys.insert(1, impeller.transform);
    impeller.keys.insert(
        end,
        Transform {
            rotation: Vec3::Z * -360.,
            ..impeller.transform
        },
    );
    let bearing = turned(
        &[
            (0., 0.264),
            (0.412, 0.264),
            (0.445, 0.324),
            (0.445, 0.771),
            (0.437, 0.802),
            (0.408, 0.829),
            (0.381, 0.84),
            (0., 0.84),
        ],
        144,
    );
    add(scene, "Bearing", bearing, AXIS, graphite());
    let nose = turned(
        &[
            (0., 0.791),
            (0.37, 0.791),
            (0.405, 0.807),
            (0.409, 0.839),
            (0.39, 0.891),
            (0.35, 0.947),
            (0.294, 0.998),
            (0.232, 1.031),
            (0.162, 1.051),
            (0.108, 1.06),
            (0.091, 1.056),
            (0.079, 1.047),
            (0.074, 1.027),
            (0., 1.027),
        ],
        144,
    );
    add(scene, "Copper spinner", nose, AXIS, copper());
    add(
        scene,
        "Socket",
        turned(
            &[(0., 1.025), (0.073, 1.025), (0.073, 1.043), (0., 1.043)],
            6,
        ),
        AXIS,
        graphite(),
    )
    .smooth = false;
}

fn housing(scene: &mut Scene) {
    let case = turned(
        &[
            (0., -1.64),
            (0.852, -1.64),
            (0.973, -1.61),
            (1.012, -1.53),
            (1.031, -1.34),
            (1.216, -1.19),
            (1.292, -0.91),
            (1.331, -0.45),
            (1.472, -0.322),
            (1.498, -0.247),
            (1.498, 0.643),
            (1.461, 0.711),
            (1.411, 0.719),
            (1.377, 0.692),
            (1.377, 0.462),
            (1.332, 0.293),
            (1.312, 0.267),
            (0., 0.267),
        ],
        160,
    );
    add(scene, "Petrol enamel", case, AXIS, ceramic());
    let back = turned(
        &[
            (0., 0.262),
            (1.294, 0.262),
            (1.303, 0.276),
            (1.283, 0.287),
            (0., 0.287),
        ],
        128,
    );
    add(scene, "Inner casing", back, AXIS, graphite());
    let bell = turned(
        &[
            (1.433, 0.47),
            (1.514, 0.47),
            (1.541, 0.488),
            (1.559, 0.523),
            (1.559, 0.837),
            (1.553, 0.886),
            (1.538, 0.918),
            (1.516, 0.939),
            (1.487, 0.953),
            (1.433, 0.953),
            (1.402, 0.942),
            (1.378, 0.918),
            (THROAT, 0.881),
            (THROAT, 0.559),
            (1.38, 0.495),
        ],
        192,
    );
    add(scene, "Brushed intake", bell, AXIS, satin());
    for (name, z, radius, width) in [
        ("Intake collar", 0.389, 1.501, 0.073),
        ("Motor collar", -0.196, 1.501, 0.049),
        ("Rear ferrule", -1.426, 1.039, 0.107),
    ] {
        let rim = turned(
            &[
                (radius - 0.017, z),
                (radius + 0.008, z),
                (radius + 0.017, z + 0.012),
                (radius + 0.017, z + width - 0.012),
                (radius + 0.008, z + width),
                (radius - 0.017, z + width),
            ],
            144,
        );
        add(scene, name, rim, AXIS, copper());
    }
    let mut fins = Mesh::default();
    for i in 0..7 {
        let r = 1.344 - 0.021 * i as f32;
        let fin = turned(
            &[
                (r - 0.184, 0.),
                (r, 0.),
                (r + 0.016, 0.014),
                (r + 0.016, 0.05),
                (r, 0.059),
                (r - 0.184, 0.059),
            ],
            112,
        );
        join(&mut fins, &fin, |p| {
            p - Vec3::Z * (0.495 + 0.117 * i as f32)
        });
    }
    add(
        scene,
        "Cooling fins",
        fins,
        AXIS,
        finish(vec3(0.145, 0.188, 0.201), 0.86, 0.34),
    );
    let mut bolts = Mesh::default();
    let mut sockets = Mesh::default();
    let bolt = turned(
        &[
            (0., 0.),
            (0.044, 0.),
            (0.044, 0.012),
            (0.038, 0.018),
            (0., 0.018),
        ],
        24,
    );
    let recess = turned(
        &[(0., 0.018), (0.018, 0.018), (0.018, 0.021), (0., 0.021)],
        6,
    );
    for i in 0..18 {
        let q = Quat::from_rotation_z(i as f32 * TAU / 18.);
        let place = |p: Vec3| q * (p + vec3(0., 1.463, 0.951));
        join(&mut bolts, &bolt, place);
        join(&mut sockets, &recess, place);
    }
    add(scene, "Rim fasteners", bolts, AXIS, copper());
    add(scene, "Hex insets", sockets, AXIS, graphite()).smooth = false;
}

fn panel(scene: &mut Scene) {
    let tilt = Quat::from_rotation_x(TILT);
    let mut put = |name: &str, mesh: Mesh, location: Vec3, material: Material| {
        let obj = add(scene, name, mesh, PANEL + tilt * location, material);
        obj.transform.rotation.x = TILT.to_degrees();
    };
    put(
        "Control housing",
        block(vec3(1.154, 1.389, 0.847), 0.117),
        Vec3::ZERO,
        ceramic(),
    );
    put(
        "Control fascia",
        block(vec3(1.036, 1.245, 0.07), 0.029),
        Vec3::Z * 0.432,
        satin(),
    );
    let center = vec3(0., 0.107, 0.462);
    put(
        "Scale",
        turned(
            &[
                (0., 0.),
                (0.442, 0.),
                (0.442, 0.019),
                (0.43, 0.031),
                (0., 0.031),
            ],
            120,
        ),
        center,
        graphite(),
    );
    let mut marks = Mesh::default();
    let cube = Mesh::cube();
    for k in -20_i32..=20 {
        let turn = Quat::from_rotation_z(k as f32 * 0.119);
        let major = k % 5 == 0;
        let h = if major { 0.061 } else { 0.029 };
        let w = if major { 0.014 } else { 0.006 };
        join(&mut marks, &cube, |p| {
            turn * (vec3(0., 0.41 - h * 0.5, 0.032) + p * vec3(w * 0.5, h * 0.5, 0.003))
        });
    }
    put(
        "Divisions",
        marks,
        center,
        finish(vec3(0.92, 0.806, 0.644), 0., 0.38),
    );
    let mut knob = turned(
        &[
            (0., 0.021),
            (0.298, 0.021),
            (0.309, 0.038),
            (0.309, 0.198),
            (0.299, 0.217),
            (0.278, 0.229),
            (0., 0.229),
        ],
        288,
    );
    for p in &mut knob.positions {
        let flute = 1. + 0.009 * (p.y.atan2(p.x) * 72.).cos();
        p.x *= flute;
        p.y *= flute;
    }
    put("Knurled control", knob, center, copper());
    put(
        "Knob cap",
        turned(
            &[
                (0., 0.217),
                (0.261, 0.217),
                (0.262, 0.232),
                (0.254, 0.241),
                (0., 0.241),
            ],
            96,
        ),
        center,
        graphite(),
    );
    let mut stripe = Mesh::cube();
    for p in &mut stripe.positions {
        *p = Quat::from_rotation_z(-0.82)
            * (*p * vec3(0.012, 0.079, 0.004) + vec3(0., 0.162, 0.242));
    }
    let vermilion = finish(vec3(1., 0.101, 0.019), 0.05, 0.286);
    put("Index", stripe, center, vermilion);
    let mut slots = Mesh::default();
    for i in 0..7 {
        join(&mut slots, &cube, |p| {
            p * vec3(0.02, 0.066, 0.009) + vec3(i as f32 * 0.069 - 0.357, -0.445, 0.467)
        });
    }
    put("Vent grille", slots, Vec3::ZERO, graphite());
    let lamp = vec3(0.286, -0.45, 0.461);
    put(
        "Lamp holder",
        turned(
            &[
                (0., 0.),
                (0.106, 0.),
                (0.106, 0.037),
                (0.097, 0.047),
                (0., 0.047),
            ],
            72,
        ),
        lamp,
        graphite(),
    );
    put(
        "Power lamp",
        turned(
            &[
                (0., 0.039),
                (0.071, 0.039),
                (0.071, 0.059),
                (0.047, 0.083),
                (0., 0.09),
            ],
            64,
        ),
        lamp,
        Material {
            emission: 1.67,
            ..vermilion
        },
    );
}

fn bench(scene: &mut Scene) {
    add(
        scene,
        "Isolation pad",
        block(vec3(4.613, 0.08, 2.341), 0.034),
        Vec3::Y * 0.04,
        graphite(),
    );
    add(
        scene,
        "Plinth",
        block(vec3(4.8, 0.258, 2.52), 0.092),
        Vec3::Y * 0.201,
        ceramic(),
    );
    add(
        scene,
        "Support",
        block(vec3(1.47, 0.417, 1.212), 0.067),
        vec3(AXIS.x, 0.536, -0.314),
        satin(),
    );
    let mut sweep = Mesh::default();
    for i in -1..=41 {
        let (y, z) = match i {
            -1 => (0., 10.),
            41 => (11., -5.6),
            _ => {
                let (s, c) = (i as f32 * FRAC_PI_2 / 40.).sin_cos();
                (2.4 * (1. - c), -3.2 - 2.4 * s)
            }
        };
        let n = sweep.positions.len() as u32;
        sweep.positions.extend([vec3(-15., y, z), vec3(15., y, z)]);
        if n > 0 {
            sweep
                .triangles
                .extend([[n - 2, n - 1, n], [n, n - 1, n + 1]]);
        }
    }
    add(
        scene,
        "Burgundy cove",
        sweep,
        Vec3::ZERO,
        finish(vec3(0.166, 0.017, 0.044), 0., 0.628),
    );
}

pub(super) fn foundry() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.end = 120;
    scene.fps = 30;
    scene.shutter = 97;
    scene.loop_exposure = true;
    rotor(&mut scene);
    housing(&mut scene);
    panel(&mut scene);
    bench(&mut scene);
    scene.sun = vec3(-0.79, 1.28, 0.67).normalize();
    scene.energy = 2.1;
    scene.soft_highlights = true;
    scene.vignette = 0.38;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.06;
    env.rotation = 11.;
    scene.environment = Some(env);
    for (position, color, power, radius) in [
        (vec3(-3.21, 4.6, 3.97), vec3(1., 0.661, 0.402), 39., 0.83),
        (vec3(3.75, 3.59, -1.16), vec3(0.397, 0.715, 1.), 48., 0.67),
        (vec3(-1.7, 1.53, -3.81), vec3(1., 0.179, 0.112), 18., 0.57),
    ] {
        scene.lights.push(Light {
            position,
            color,
            power,
            radius,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    for k in 0..=scene.end {
        let (s, c) = (TAU * (k % scene.end) as f32 / scene.end as f32).sin_cos();
        scene.camera_keys.insert(
            k + 1,
            Camera {
                target: vec3(-0.05, 1.461, 0.),
                yaw: 0.477 + 0.098 * s,
                pitch: 0.177 + 0.023 * c,
                distance: 13.2,
                fov: 20.95,
            },
        );
    }
    scene.camera = scene.camera_keys[&1];
    scene.camera_curve = crate::scene::Interpolation::Linear;
    scene.markers.extend([
        (1, "Intake".into()),
        (31, "Motor side".into()),
        (91, "Blade pitch".into()),
    ]);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotor_clears_intake_and_camera_keeps_the_bench_in_frame() {
        let scene = foundry();
        let impeller = &scene.objects[0];
        assert_eq!(impeller.name, "Impeller");
        for p in &impeller.mesh.positions {
            assert!(p.truncate().length() < THROAT - 0.025);
        }
        assert_eq!(impeller.at(121).rotation.z, -360.);
        for frame in 1..=scene.end {
            let camera = scene.camera_at(frame).view_projection(1.6);
            for object in scene.objects.iter().filter(|o| o.name != "Burgundy cove") {
                let clip = camera * object.at(frame).matrix();
                for &p in &object.mesh.positions {
                    let q = clip.project_point3(p);
                    assert!(
                        q.x.abs() < 0.95 && q.y.abs() < 0.95,
                        "{} at {frame}",
                        object.name
                    );
                }
            }
        }
    }
}
