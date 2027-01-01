//! Wide-format studies of natural strata, theatre light and mechanical motion.
use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

mod canyon;
mod hall;
mod marine;
pub use canyon::bend;
pub use hall::opera;
pub use marine::tide;

fn finish(color: Vec3, roughness: f32, metallic: f32) -> Material {
    Material {
        color,
        roughness,
        metallic,
        ..Material::default()
    }
}

fn lit(color: Vec3, emission: f32) -> Material {
    Material {
        color,
        emission,
        ..Material::default()
    }
}

fn light(position: Vec3, color: Vec3, power: f32, radius: f32) -> Light {
    Light {
        position,
        color,
        power,
        radius,
        ..Light::new(Vec3::ZERO, false, 1.)
    }
}

fn add<'a>(
    s: &'a mut Scene,
    name: &str,
    m: Mesh,
    material: Material,
    smooth: bool,
) -> &'a mut Object {
    let mut o = Object::new(name, m, smooth);
    o.material = material;
    s.objects.push(o);
    s.objects.last_mut().unwrap()
}

fn place(dst: &mut Mesh, src: Mesh, p: Vec3, q: Quat, scale: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions
        .extend(src.positions.into_iter().map(|v| p + q * (scale * v)));
    dst.triangles
        .extend(src.triangles.into_iter().map(|f| f.map(|i| base + i)));
}

fn block(m: &mut Mesh, p: Vec3, size: Vec3) {
    place(m, Mesh::cube(), p, Quat::IDENTITY, size * 0.5);
}

fn beam(m: &mut Mesh, a: Vec3, b: Vec3, width: f32) {
    let d = b - a;
    place(
        m,
        Mesh::cube(),
        (a + b) * 0.5,
        Quat::from_rotation_arc(Vec3::Y, d.normalize()),
        vec3(width, d.length(), width) * 0.5,
    );
}

fn rod(m: &mut Mesh, a: Vec3, b: Vec3, r: f32, n: u32) {
    let d = b - a;
    let shape = Mesh::revolve(
        &[(0., 0.), (r, 0.), (r, d.length()), (0., d.length())],
        n,
        false,
    );
    place(
        m,
        shape,
        a,
        Quat::from_rotation_arc(Vec3::Y, d.normalize()),
        Vec3::ONE,
    );
}

fn hoop(m: &mut Mesh, c: Vec3, axis: Vec3, r: f32, wire: f32, n: u32) {
    let profile: Vec<_> = (0..10)
        .map(|i| {
            let (s, t) = (TAU * i as f32 / 10.).sin_cos();
            (r + wire * t, wire * s)
        })
        .collect();
    place(
        m,
        Mesh::revolve(&profile, n, true),
        c,
        Quat::from_rotation_arc(Vec3::Y, axis),
        Vec3::ONE,
    );
}

fn oval(m: &mut Mesh, c: Vec3, size: Vec3, n: u32) {
    let mut profile = vec![(0., -1.)];
    for j in 1..n / 2 {
        let (r, y) = (TAU * j as f32 / n as f32).sin_cos();
        profile.push((r, -y));
    }
    profile.push((0., 1.));
    place(
        m,
        Mesh::revolve(&profile, n, false),
        c,
        Quat::IDENTITY,
        size,
    );
}

fn quad(m: &mut Mesh, corners: [Vec3; 4]) {
    let i = m.positions.len() as u32;
    m.positions.extend(corners);
    m.triangles.extend([[i, i + 1, i + 2], [i, i + 2, i + 3]]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gallery_budgets_and_object_names() {
        for scene in [bend(), opera(), tide()] {
            scene.validate().unwrap();
            let mut names = std::collections::HashSet::new();
            for o in &scene.objects {
                assert!(names.insert(o.name.as_str()), "{}", o.name);
            }
            let triangles = scene
                .objects
                .iter()
                .map(|o| o.mesh.triangles.len())
                .sum::<usize>();
            assert!(triangles <= 200_000, "{triangles} triangles");
            assert!(scene.objects.len() <= 80);
        }
    }
}
