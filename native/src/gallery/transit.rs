//! A single editable survey satellite on a tilted, constant-speed orbit.
use crate::{
    flight::{Path, Target, apply},
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, Vec4, vec3};
use std::f32::consts::{FRAC_PI_2, TAU};

const IVORY: Vec3 = vec3(0.96, 0.87, 0.68);
const GOLD: Vec3 = vec3(0.96, 0.42, 0.048);
const INK: Vec3 = vec3(0.012, 0.028, 0.069);
const ICE: Vec3 = vec3(0.12, 0.77, 0.98);

#[derive(Default)]
struct Painted {
    mesh: Mesh,
    colors: Vec<Vec4>,
}

impl Painted {
    fn add(&mut self, part: Mesh, color: Vec3, place: impl Fn(Vec3) -> Vec3) {
        let offset = self.mesh.positions.len() as u32;
        self.mesh
            .positions
            .extend(part.positions.into_iter().map(place));
        self.colors
            .resize(self.mesh.positions.len(), color.extend(1.));
        self.mesh
            .triangles
            .extend(part.triangles.into_iter().map(|t| t.map(|v| v + offset)));
    }

    fn object(self, name: &str, material: Material) -> Object {
        let mut object = Object::new(name, self.mesh, true);
        object.vertex_colors = Some(self.colors.into());
        object.material = Material {
            color: Vec3::ONE,
            ..material
        };
        object
    }
}

fn satellite() -> Object {
    let mut probe = Painted::default();
    probe.add(Mesh::rounded_cube(), IVORY, |p| {
        p * vec3(0.197, 0.182, 0.229)
    });
    let forward = Quat::from_rotation_x(FRAC_PI_2);
    // Lens barrel, blue optics, insulation blanket and engine bell.
    for (z, radius, depth, paint) in [
        (0.238, 0.147, 0.022, GOLD),
        (0.278, 0.118, 0.032, INK),
        (0.309, 0.097, 0.008, ICE),
        (-0.187, 0.253, 0.039, GOLD),
        (-0.244, 0.136, 0.036, INK),
        (-0.286, 0.089, 0.009, ICE),
    ] {
        probe.add(Mesh::cylinder(), paint, |p| {
            forward * (p * vec3(radius, depth, radius)) + Vec3::Z * z
        });
    }
    probe.add(Mesh::cylinder(), INK, |p| {
        vec3(p.y * 0.4, p.x * 0.036, -p.z * 0.036)
    });
    for side in [-1., 1.] {
        let center = Vec3::X * (side * 0.613);
        probe.add(Mesh::cube(), IVORY, |p| {
            center + p * vec3(0.31, 0.019, 0.179)
        });
        for i in 0..5 {
            for j in -1..=1 {
                let tile = vec3((i as f32 - 2.) * 0.118, 0., j as f32 * 0.111);
                let blue = vec3(0.013, 0.075 + i as f32 * 0.018, 0.41);
                probe.add(Mesh::cube(), blue, |p| {
                    center + tile + p * vec3(0.055, 0.025, 0.051)
                });
            }
        }
    }
    let mast = Quat::from_rotation_x(0.43);
    let dish = Mesh::revolve(
        &[
            (0., -0.06),
            (0.083, -0.041),
            (0.163, 0.016),
            (0.165, 0.032),
            (0.077, -0.018),
            (0., -0.035),
        ],
        48,
        false,
    );
    let mount = vec3(0., 0.287, 0.044);
    probe.add(dish, IVORY, |p| mount + mast * p);
    probe.add(Mesh::cylinder(), GOLD, |p| {
        mount + mast * (p * vec3(0.014, 0.15, 0.014) - Vec3::Y * 0.034)
    });
    probe.add(Mesh::sphere(), INK, |p| {
        mount + mast * Vec3::Y * 0.116 + p * 0.032
    });
    probe.object(
        "Surveyor",
        Material {
            metallic: 0.25,
            roughness: 0.32,
            emission: 0.18,
            ..Default::default()
        },
    )
}

fn planet(scene: &mut Scene) {
    let pole = Quat::from_rotation_z(0.304) * Quat::from_rotation_x(0.314);
    let mut globe = Mesh::sphere();
    globe.subdivide(false);
    globe.subdivide(false);
    let mut colors = Vec::with_capacity(globe.positions.len());
    for p in &mut globe.positions {
        let n = p.normalize();
        let latitude = n.y + 0.022 * (n.x * 7. + n.z * 4. + n.y * 10.).sin();
        let ochre = vec3(0.92, 0.29, 0.08);
        let red = vec3(0.45, 0.047, 0.03);
        let cloud = (latitude * 19.).sin() * 0.32 + (latitude * 47.).sin() * 0.18;
        let band = (1. - (latitude + 0.25).abs() * 8.).max(0.);
        let color = red.lerp(ochre, 0.5 + cloud).lerp(IVORY, band * 0.79);
        colors.push(color.extend(1.));
        *p = pole * (n * vec3(1.43, 1.35, 1.43));
    }
    let mut world = Object::new("Saffron", globe, true);
    world.material = Material {
        color: Vec3::ONE,
        roughness: 0.72,
        ..Default::default()
    };
    world.vertex_colors = Some(colors.into());
    scene.objects.push(world);

    let mut rings = Painted::default();
    for (inner, outer, paint) in [
        (1.68, 1.73, GOLD),
        (1.79, 1.98, IVORY),
        (2.00, 2.06, GOLD),
        (2.17, 2.21, IVORY),
    ] {
        let profile = [
            (inner, -0.007),
            (outer, -0.007),
            (outer, 0.007),
            (inner, 0.007),
        ];
        rings.add(Mesh::revolve(&profile, 192, true), paint, |p| pole * p);
    }
    let mut belt = rings.object(
        "Ice rings",
        Material {
            emission: 0.16,
            ..Default::default()
        },
    );
    belt.smooth = false;
    scene.objects.push(belt);
}

fn stars() -> Object {
    let mut field = Painted::default();
    let mut seed = 1977_u32;
    let mut unit = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed as f32 / u32::MAX as f32
    };
    for _ in 0..143 {
        let position = vec3(18. * (unit() - 0.5), 11. * (unit() - 0.5), -7.);
        let radius = 0.008 + 0.018 * unit().powi(4);
        let color = IVORY.lerp(ICE, unit());
        let star = Mesh::revolve(&[(0., -1.), (1., 0.), (0., 1.)], 6, false);
        field.add(star, color, |p| position + radius * p);
    }
    field.object(
        "Starfield",
        Material {
            emission: 1.8,
            ..Default::default()
        },
    )
}

pub(super) fn transit() -> Result<Scene, String> {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.end = 120;
    scene.fps = 30;
    scene.loop_exposure = true;
    scene.shutter = 72;
    scene.background = vec3(0.003, 0.009, 0.031);
    scene.soft_highlights = true;
    scene.vignette = 0.46;
    scene.sun = vec3(-0.78, 0.87, 0.45).normalize();
    scene.ambient = 0.19;
    scene.lights.push(Light {
        position: vec3(3.2, 1., -2.),
        color: vec3(0.23, 0.63, 1.),
        power: 26.,
        radius: 0.6,
        ..Light::new(Vec3::ZERO, false, 1.)
    });
    scene.camera = Camera {
        target: vec3(0., -0.19, 0.),
        yaw: 0.,
        pitch: 0.,
        distance: 8.95,
        fov: 39.,
    };
    scene.objects.push(satellite());
    planet(&mut scene);
    scene.objects.push(stars());
    let path = Path {
        points: (0..16)
            .map(|i| {
                let (x, z) = ((i as f32 - 2.) * TAU / 16.).sin_cos();
                Vec3::Y * 0.49 + Quat::from_rotation_x(0.55) * vec3(x, 0., z) * 3.33
            })
            .collect(),
        closed: true,
        start: 1,
        duration: scene.end,
        ease: false,
        orient: true,
        bank: 58.,
        target: Vec3::ZERO,
    };
    apply(&mut scene, Target::Object(0), &path)?;
    scene.markers.extend([
        (1, "Approach".into()),
        (16, "Near pass".into()),
        (76, "Far pass".into()),
    ]);
    Ok(scene)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn surveyor_clears_the_rings_and_stays_in_shot() {
        let mut scene = transit().unwrap();
        let camera = scene.camera.view_projection(1.6);
        for frame in 1..=scene.end {
            scene.seek(frame).unwrap();
            let probe = &scene.objects[0];
            let transform = probe.matrix();
            for p in &probe.mesh.positions {
                let world = transform.transform_point3(*p);
                assert!(world.length() > 2.22, "Ring clearance at {frame}");
                let clip = camera.project_point3(world);
                assert!(
                    clip.x.abs() < 0.99 && clip.y.abs() < 0.99,
                    "Frame {frame} at {clip}"
                );
            }
        }
    }
}
