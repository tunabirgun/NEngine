//! Chromatic Tide. Three glass spheres and a plano-convex reading stone
//! bend a continuous two-arch pattern printed on warm white paper.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Glass, Material, Object, Scene},
};
use glam::{Vec3, vec3};
use std::f32::consts::PI;

const INK: f32 = 0.003;
const BEND: f32 = 1.29;

fn paper(s: &mut Scene) {
    let mut sheet = Object::new("Cotton paper", Mesh::plane(), false);
    sheet.transform.scale = vec3(9., 1., 9.);
    sheet.material.color = vec3(0.94, 0.895, 0.804);
    sheet.material.roughness = 0.85;
    sheet.cast_shadow = false;
    s.objects.push(sheet);

    // The two opposite bends meet with a shared tangent. Complementary
    // radii keep the width of each ink stroke constant through the join.
    let mut midnight = Mesh::default();
    let mut poppy = Mesh::default();
    for stripe in 0..10 {
        let radius = 0.48 + 0.18 * stripe as f32;
        let (mesh, half) = if stripe == 2 {
            (&mut poppy, 0.063)
        } else {
            (&mut midnight, 0.041)
        };
        let start = mesh.positions.len() as u32;
        let mut edge = |cos: f32, sin: f32, second: bool| {
            let i = mesh.positions.len() as u32;
            for r in [radius - half, radius + half] {
                let (x, z) = if second {
                    let opposite = 2. * BEND - r;
                    (BEND - opposite * cos, opposite * sin)
                } else {
                    (-BEND - r * cos, -r * sin)
                };
                mesh.positions.push(vec3(x, 0., z));
            }
            if i > start {
                mesh.triangles
                    .extend([[i - 2, i, i - 1], [i - 1, i, i + 1]]);
            }
        };
        edge(1., 0., false);
        for i in 1..=256 {
            let (sn, cs) = (PI * (i % 128) as f32 / 128.).sin_cos();
            if i == 128 || i == 256 {
                edge(-1., 0., i == 256);
            } else {
                edge(cs, sn, i > 128);
            }
        }
        let end = mesh.positions.len() as u32;
        for (k, z) in [(start, 7.), (end - 2, -7.)] {
            let i = mesh.positions.len() as u32;
            for j in [k, k + 1] {
                let x = mesh.positions[j as usize].x;
                mesh.positions.push(vec3(x, 0., z));
            }
            let (a, b) = if k == start { (i, k) } else { (k, i) };
            mesh.triangles.extend([[a, b, a + 1], [a + 1, b, b + 1]]);
        }
    }
    let disk = |x: f32, z: f32| {
        let mut circle = Mesh::revolve(&[(0.346, 0.), (0., 0.)], 128, false);
        for p in &mut circle.positions {
            *p += vec3(x, 0., z);
        }
        circle
    };
    for (name, mesh, color) in [
        ("Ink · tide lines", midnight, vec3(0.012, 0.019, 0.047)),
        ("Ink · vermilion", poppy, vec3(0.97, 0.066, 0.016)),
        ("Ink · citron", disk(-BEND, 0.025), vec3(0.994, 0.795, 0.10)),
        (
            "Ink · persimmon",
            disk(BEND, -0.025),
            vec3(1., 0.156, 0.031),
        ),
    ] {
        let mut o = Object::new(name, mesh, false);
        o.material.color = color;
        o.material.roughness = 0.82;
        o.transform.position.y = INK;
        o.transform.rotation.y = -17.;
        o.cast_shadow = false;
        s.objects.push(o);
    }
}

fn globe(radius: f32, steps: u32) -> Mesh {
    let mut profile = vec![(0., -radius)];
    for i in 1..steps {
        let (sn, cs) = (PI * i as f32 / steps as f32).sin_cos();
        profile.push((radius * sn, -radius * cs));
    }
    profile.push((0., radius));
    Mesh::revolve(&profile, 2 * steps, false)
}

fn reading_stone() -> Mesh {
    // A flat sole, finely rounded girdle and spherical upper face.
    let mut profile = vec![
        (0., -0.174),
        (0.529, -0.174),
        (0.563, -0.174),
        (0.586, -0.172),
        (0.602, -0.164),
        (0.613, -0.148),
        (0.616, -0.128),
        (0.616, -0.083),
        (0.612, -0.056),
    ];
    for i in (1..=36).rev() {
        let (sn, cs) = (0.853 * i as f32 / 36.).sin_cos();
        profile.push((0.8 * sn, 0.8 * cs - 0.55));
    }
    profile.push((0., 0.25));
    Mesh::revolve(&profile, 144, false)
}

fn optics(s: &mut Scene) {
    // Transmission distances are in scene units. All bodies sit just above
    // the print, with a gap for the ray origin offset at the flat sole.
    for (name, mesh, base, color, ior, distance) in [
        (
            "Aquamarine · crown glass",
            globe(1.045, 92),
            vec3(-0.90, 1.045, -0.235),
            vec3(0.115, 0.928, 0.971),
            1.515,
            1.72,
        ),
        (
            "Amber · flint glass",
            globe(0.783, 78),
            vec3(1.045, 0.783, 0.73),
            vec3(0.993, 0.547, 0.053),
            1.635,
            1.33,
        ),
        (
            "Rose · borosilicate",
            globe(0.541, 64),
            vec3(1.784, 0.541, -0.835),
            vec3(0.992, 0.114, 0.303),
            1.466,
            0.93,
        ),
        (
            "Iris · reading stone",
            reading_stone(),
            vec3(-2.17, 0.174, 1.015),
            vec3(0.55, 0.395, 0.995),
            1.585,
            0.42,
        ),
    ] {
        let mut o = Object::new(name, mesh, true);
        o.transform.position = base + Vec3::Y * (INK + 0.0004);
        // Let the key illuminate the print through the glass. The studio
        // panorama still provides direction-dependent reflected light.
        o.cast_shadow = false;
        o.material = Material {
            glass: Some(Glass { ior, distance }),
            color,
            roughness: 0.012,
            ..Default::default()
        };
        s.objects.push(o);
    }
    // The polished brass beads give a small, opaque reflection reference.
    for (name, x, z, r) in [
        ("Brass · large", 0.531, -1.202, 0.188),
        ("Brass · small", -0.121, 1.25, 0.124),
    ] {
        let mut o = Object::new(name, Mesh::sphere(), true);
        o.transform.position = vec3(x, r + INK, z);
        o.transform.scale = Vec3::splat(r);
        o.material.color = vec3(0.936, 0.566, 0.205);
        o.material.metallic = 0.97;
        o.material.roughness = 0.148;
        s.objects.push(o);
    }
}

pub fn glasshouse() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.soft_highlights = true;
    scene.export_samples = 8;
    scene.vignette = 0.21;
    scene.camera = Camera {
        target: vec3(0., 0.37, 0.),
        yaw: 0.,
        pitch: 1.185,
        distance: 10.45,
        fov: 22.9,
    };
    scene.sun = vec3(-0.68, 1., -0.42).normalize();
    scene.energy = 2.13;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.32;
    env.rotation = -14.;
    scene.environment = Some(env);
    optics(&mut scene);
    paper(&mut scene);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn optical_bodies_are_closed_convex_and_outward_facing() {
        let mut s = Scene::empty();
        optics(&mut s);
        for o in s.objects.iter().filter(|o| o.material.glass.is_some()) {
            let mut edges = HashSet::new();
            for &[a, b, c] in &o.mesh.triangles {
                let [p, q, r] = [a, b, c].map(|i| o.mesh.positions[i as usize]);
                assert!((q - p).cross(r - p).dot(p) > 0., "{}", o.name);
                for edge in [(a, b), (b, c), (c, a)] {
                    assert!(edges.insert(edge));
                }
            }
            assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
        }
        paper(&mut s);
        s.validate().unwrap();
        assert!(
            s.objects
                .iter()
                .map(|o| o.mesh.triangles.len())
                .sum::<usize>()
                <= 130_000
        );
    }
}
