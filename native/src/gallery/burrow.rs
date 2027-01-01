//! Burrow. A hand-painted clay rabbit holding a carrot on a fluted porcelain stand.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene},
};
use glam::{Quat, Vec3, Vec4, vec3};
use std::f32::consts::FRAC_PI_2;

const CREAM: Vec3 = vec3(0.91, 0.705, 0.49);
const ROSE: Vec3 = vec3(0.84, 0.245, 0.153);
const HEAD: Vec3 = vec3(0., 2.025, 0.202);

fn clay(color: Vec3, roughness: f32) -> Material {
    Material {
        color,
        roughness,
        ..Default::default()
    }
}

fn add(scene: &mut Scene, name: &str, mesh: Mesh, material: Material) {
    let mut o = Object::new(name, mesh, true);
    o.material = material;
    scene.objects.push(o);
}

fn tilt(p: Vec3) -> Vec3 {
    HEAD + Quat::from_rotation_z(0.105) * p
}

fn head(p: Vec3) -> Vec3 {
    let cheek = (1. - p.y * 0.145) * 0.756;
    let muzzle = (-((p.x.abs() - 0.15).powi(2) + (p.y + 0.18).powi(2)) * 21.).exp();
    tilt(vec3(
        p.x * cheek,
        p.y * 0.635,
        p.z * (0.645 + 0.086 * muzzle),
    ))
}

fn bead(scene: &mut Scene, name: &str, center: Vec3, size: Vec3, material: Material) {
    let mut mesh = Mesh::sphere();
    for p in &mut mesh.positions {
        *p = tilt(center + *p * size);
    }
    add(scene, name, mesh, material);
}

// Each lump keeps its own vertices, even where the unfired clay overlaps.
#[derive(Default)]
struct Figure {
    mesh: Mesh,
    paint: Vec<Vec4>,
}
impl Figure {
    fn shape(&mut self, fine: bool, sculpt: impl Fn(Vec3) -> (Vec3, Vec3)) {
        let mut part = Mesh::sphere();
        if fine {
            part.subdivide(false);
        }
        let base = self.mesh.positions.len() as u32;
        for p in part.positions {
            let (point, color) = sculpt(p.normalize());
            self.mesh.positions.push(point);
            self.paint.push(color.extend(1.));
        }
        self.mesh
            .triangles
            .extend(part.triangles.into_iter().map(|t| t.map(|i| i + base)));
    }
}

fn rabbit(scene: &mut Scene) {
    let mut figure = Figure::default();
    figure.shape(true, |p| {
        let taper = 1. - 0.22 * p.y;
        let belly = (p.z * 2.5 - 1.4).clamp(0., 1.);
        (
            vec3(
                0.69 * p.x * taper,
                1.11 + 0.895 * p.y,
                -0.12 + 0.675 * p.z * taper + 0.09 * p.y,
            ),
            CREAM.lerp(Vec3::ONE, 0.34 * belly),
        )
    });
    figure.shape(true, |p| {
        let blush =
            (-((p.x.abs() - 0.69).powi(2) + (p.y + 0.20).powi(2)) * 23.).exp() * p.z.max(0.);
        (head(p), CREAM.lerp(ROSE, 0.58 * blush))
    });
    for side in [-1.0_f32, 1.] {
        // A recessed ear bowl with a rolled lip and a wash of rose slip.
        figure.shape(true, |p| {
            let t = (p.y + 1.) * 0.5;
            let curl = if side < 0. { 0.53 * t * t } else { 0.125 * t };
            let bowl = (p.z - 0.57).max(0.) / 0.43;
            let lip = (1. - (p.z - 0.57).abs() * 12.).max(0.);
            let point = vec3(
                side * (0.25 + curl) + p.x * 0.246 * (0.82 + 0.42 * t),
                0.296 + t * 1.617 - if side < 0. { 0.25 * t * t * t } else { 0. },
                -0.07 - 0.17 * t + 0.19 * p.z - 0.122 * bowl + 0.009 * lip,
            );
            (tilt(point), CREAM.lerp(ROSE, (bowl * 2.1).min(1.) * 0.83))
        });
        figure.shape(false, |p| {
            let point = vec3(side * 0.52, 0.766, -0.107) + vec3(0.342, 0.55, 0.53) * p;
            (point, CREAM * 0.93)
        });
        figure.shape(false, |p| {
            let point = vec3(side * 0.502, 0.406, 0.433)
                + Quat::from_rotation_y(-side * 0.204) * (vec3(0.248, 0.201, 0.444) * p);
            (point, CREAM)
        });
        let shoulder = vec3(side * 0.474, 1.416, 0.162);
        let paw = vec3(side * 0.191 - 0.061, 1.074 + side * 0.053, 0.701);
        let turn = Quat::from_rotation_arc(Vec3::Y, (shoulder - paw).normalize());
        figure.shape(false, |p| {
            let point = (shoulder + paw) * 0.5 + turn * (p * vec3(0.169, 0.505, 0.18));
            (point, CREAM)
        });
    }
    figure.shape(false, |p| {
        (
            vec3(0.212, 0.623, -0.806) + p * 0.26,
            CREAM.lerp(Vec3::ONE, 0.4),
        )
    });
    let mut bunny = Object::new("Rabbit", figure.mesh, true);
    bunny.vertex_colors = Some(figure.paint.into());
    bunny.material = clay(Vec3::ONE, 0.51);
    scene.objects.push(bunny);
}

fn features(scene: &mut Scene) {
    let ink = clay(vec3(0.026, 0.011, 0.008), 0.185);
    for (side, name, glint) in [
        (-1., "Left eye", "Left glint"),
        (1., "Right eye", "Right glint"),
    ] {
        let eye = vec3(0.361 * side, 0.041, 0.552);
        bead(scene, name, eye, vec3(0.085, 0.094, 0.082), ink);
        bead(
            scene,
            glint,
            eye + vec3(-0.014, 0.034, 0.072),
            Vec3::splat(0.018),
            clay(Vec3::ONE, 0.28),
        );
    }
    let mut nose = Mesh::sphere();
    for p in &mut nose.positions {
        *p = tilt(vec3(0., -0.081, 0.694) + *p * vec3(0.076 * (1. + 0.41 * p.y), 0.054, 0.048));
    }
    add(scene, "Nose", nose, clay(vec3(0.382, 0.086, 0.044), 0.29));
    for (name, side) in [("Lip", 0.), ("Left dimple", -1.), ("Right dimple", 1.)] {
        let mut mark = Mesh::sphere();
        for q in &mut mark.positions {
            let t = 0.5 * (q.y + 1.);
            let (x, y) = if side == 0. {
                (q.x * 0.015, -0.16 - 0.12 * t)
            } else {
                (
                    side * 0.134 * t,
                    -0.28 - 0.047 * (4. * t * (1. - t)) - q.x * 0.016 * side,
                )
            };
            *q = head(vec3(x, y, (1. - x * x - y * y).sqrt())) + Vec3::Z * q.z * 0.012;
        }
        if side == 0. {
            mark.flip_normals();
        }
        add(scene, name, mark, clay(vec3(0.184, 0.068, 0.03), 0.5));
    }
}

fn harvest(scene: &mut Scene) {
    let mut carrot = Mesh::revolve(
        &[
            (0., -0.465),
            (0.036, -0.452),
            (0.097, -0.261),
            (0.118, -0.142),
            (0.113, -0.130),
            (0.123, -0.122),
            (0.165, 0.102),
            (0.158, 0.115),
            (0.168, 0.126),
            (0.183, 0.246),
            (0.175, 0.304),
            (0.137, 0.351),
            (0.075, 0.368),
            (0., 0.354),
        ],
        64,
        false,
    );
    let center = vec3(-0.038, 1.028, 0.663);
    let axis = Quat::from_rotation_z(0.48);
    for p in &mut carrot.positions {
        *p = center + axis * *p;
    }
    add(
        scene,
        "Carrot",
        carrot,
        clay(vec3(0.934, 0.196, 0.016), 0.45),
    );
    let stem = center + axis * Vec3::Y * 0.33;
    for (name, angle, length, z) in [
        ("Sprig", 1.15, 0.44, 0.04),
        ("Tip", 0.62, 0.508, 0.092),
        ("Bud", 0.137, 0.32, 0.076),
    ] {
        let mut leaf = Mesh::sphere();
        for p in &mut leaf.positions {
            let t = (p.y + 1.) * 0.5;
            *p = stem
                + Quat::from_rotation_z(angle)
                    * vec3(p.x * 0.096 * (0.36 + t), length * t, z * t + p.z * 0.047);
        }
        add(scene, name, leaf, clay(vec3(0.133, 0.354, 0.133), 0.4));
    }
}

fn stand(scene: &mut Scene) {
    let mut foot = Mesh::revolve(
        &[
            (0., 0.),
            (1.12, 0.),
            (1.162, 0.02),
            (1.183, 0.038),
            (1.188, 0.11),
            (1.174, 0.148),
            (1.15, 0.163),
            (0., 0.163),
        ],
        384,
        false,
    );
    for p in &mut foot.positions {
        let flute = 1. + 0.007 * (p.x.atan2(p.z) * 64.).cos();
        p.x *= flute;
        p.z *= flute;
    }
    add(
        scene,
        "Fluted foot",
        foot,
        clay(vec3(0.013, 0.114, 0.123), 0.27),
    );
    let rim = Mesh::revolve(
        &[
            (0., 0.149),
            (1.182, 0.149),
            (1.195, 0.16),
            (1.194, 0.175),
            (1.182, 0.184),
            (0., 0.184),
        ],
        128,
        false,
    );
    add(
        scene,
        "Gilt edge",
        rim,
        Material {
            metallic: 0.88,
            ..clay(vec3(0.965, 0.532, 0.151), 0.276)
        },
    );
    let top = Mesh::revolve(
        &[
            (0., 0.178),
            (1.165, 0.178),
            (1.185, 0.188),
            (1.191, 0.21),
            (1.18, 0.233),
            (1.149, 0.245),
            (1.123, 0.244),
            (1.071, 0.229),
            (0., 0.229),
        ],
        128,
        false,
    );
    add(
        scene,
        "Celadon dish",
        top,
        clay(vec3(0.187, 0.473, 0.39), 0.284),
    );
}

pub(super) fn burrow() -> Scene {
    let mut scene = Scene::empty();
    rabbit(&mut scene);
    features(&mut scene);
    harvest(&mut scene);
    stand(&mut scene);
    let mut sweep = Mesh::default();
    for i in -1..=33 {
        let (y, z) = match i {
            -1 => (0., 12.),
            33 => (12., -4.),
            _ => {
                let (s, c) = (FRAC_PI_2 * i as f32 / 32.).sin_cos();
                (2. * (1. - c), -2. * (1. + s))
            }
        };
        let v = sweep.positions.len() as u32;
        sweep.positions.extend([vec3(-12., y, z), vec3(12., y, z)]);
        if v > 0 {
            sweep
                .triangles
                .extend([[v - 2, v - 1, v], [v, v - 1, v + 1]]);
        }
    }
    add(
        &mut scene,
        "Studio sweep",
        sweep,
        clay(vec3(0.051, 0.149, 0.164), 0.88),
    );
    scene.grid = false;
    scene.camera = Camera {
        target: vec3(0., 1.928, 0.11),
        yaw: 0.309,
        pitch: 0.171,
        distance: 10.75,
        fov: 25.4,
    };
    scene.sun = vec3(-0.85, 1.15, 0.71).normalize();
    scene.energy = 3.33;
    scene.vignette = 0.474;
    scene.soft_highlights = true;
    let mut studio = Environment::new(presets::studio());
    studio.rotation = 36.;
    studio.strength = 0.88;
    scene.environment = Some(studio);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn burrow_has_separate_sculpt_regions_and_fits_the_frame() {
        let scene = burrow();
        scene.validate().unwrap();
        let rabbit = &scene.objects[0];
        assert_eq!(rabbit.name, "Rabbit");
        assert!(rabbit.base.is_none() && rabbit.rig.is_none());
        let parts = crate::topology::partition(&rabbit.mesh, None, 11).unwrap();
        assert_eq!(parts.len(), 11);
        assert!(parts.iter().all(|p| p.mesh.positions.len() > 1000));
        let view = scene.camera.view_projection(1.6);
        for o in scene.objects.iter().filter(|o| o.name != "Studio sweep") {
            let m = view * o.matrix();
            for &p in &o.mesh.positions {
                let q = m.project_point3(p);
                assert!(q.x.abs() < 0.97 && q.y.abs() < 0.97, "{} at {q}", o.name);
            }
        }
    }
}
