//! Botanical, optical and kinetic studies built with the native mesh tools.
use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

mod crab;
mod glasshouse;
mod optical;
pub use crab::scuttle;
pub use glasshouse::canopy;
pub use optical::reflex;

fn finish(rgb: u32, roughness: f32, metallic: f32) -> Material {
    let channel = |n: u32| (((rgb >> n) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(channel(16), channel(8), channel(0)),
        roughness,
        metallic,
        ..Default::default()
    }
}

fn light(p: Vec3, c: Vec3, power: f32, radius: f32) -> Light {
    Light {
        position: p,
        color: c,
        power,
        radius,
        ..Light::new(Vec3::ZERO, false, 1.)
    }
}

fn add<'a>(
    s: &'a mut Scene,
    name: &str,
    mesh: Mesh,
    material: Material,
    smooth: bool,
) -> &'a mut Object {
    let mut o = Object::new(name, mesh, smooth);
    o.material = material;
    s.objects.push(o);
    s.objects.last_mut().unwrap()
}

fn place(m: &mut Mesh, src: Mesh, p: Vec3, r: Quat, scale: Vec3) {
    let i = m.positions.len() as u32;
    m.positions
        .extend(src.positions.into_iter().map(|v| p + r * (v * scale)));
    m.triangles
        .extend(src.triangles.into_iter().map(|f| f.map(|k| k + i)));
}

fn block(m: &mut Mesh, p: Vec3, dimensions: Vec3) {
    place(m, Mesh::cube(), p, Quat::IDENTITY, dimensions * 0.5);
}

fn spindle(m: &mut Mesh, p: Vec3, axis: Vec3, profile: &[(f32, f32)], resolution: u32) {
    place(
        m,
        Mesh::revolve(profile, resolution, false),
        p,
        Quat::from_rotation_arc(Vec3::Y, axis),
        Vec3::ONE,
    );
}

fn tube(m: &mut Mesh, a: Vec3, b: Vec3, r: f32, n: u32) {
    let d = b - a;
    let l = d.length();
    spindle(m, a, d / l, &[(0., 0.), (r, 0.), (r, l), (0., l)], n);
}

fn ring(m: &mut Mesh, p: Vec3, axis: Vec3, r: f32, w: f32, n: u32) {
    let profile: Vec<_> = (0..8)
        .map(|i| {
            let (s, c) = (TAU * i as f32 / 8.).sin_cos();
            (r + w * c, w * s)
        })
        .collect();
    place(
        m,
        Mesh::revolve(&profile, n, true),
        p,
        Quat::from_rotation_arc(Vec3::Y, axis),
        Vec3::ONE,
    );
}

fn oval(m: &mut Mesh, p: Vec3, r: Vec3, rotation: Quat, n: u32) {
    let mut profile = vec![(0., -1.)];
    for i in 1..n / 2 {
        let (s, c) = (TAU * i as f32 / n as f32).sin_cos();
        profile.push((s, -c));
    }
    profile.push((0., 1.));
    place(m, Mesh::revolve(&profile, n, false), p, rotation, r);
}

fn face(m: &mut Mesh, a: u32, b: u32, c: u32, d: u32) {
    m.triangles.extend([[a, b, c], [a, c, d]]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_studies_fit_the_interactive_mesh_budget() {
        for scene in [canopy(), reflex(), scuttle()] {
            scene.validate().unwrap();
            let triangles: usize = scene.objects.iter().map(|o| o.mesh.triangles.len()).sum();
            assert!(triangles < 275_000, "{triangles}");
            let mut names = std::collections::HashSet::new();
            for o in &scene.objects {
                assert!(names.insert(&o.name), "{}", o.name);
            }
        }
    }
}
