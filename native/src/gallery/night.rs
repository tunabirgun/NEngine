//! A forest floor, a kinetic installation and a high pass at dusk.
use crate::{
    mesh::Mesh,
    scene::{Camera, Interpolation, Light, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

mod forest;
mod gondola;
mod medusa;
mod waves;
pub use forest::hollow;
pub use gondola::alpine;
pub use medusa::drift;
pub use waves::ribbon;

const FPS: u32 = 30;
const END: u32 = 5 * FPS;
fn phase(f: u32) -> f32 {
    TAU * ((f - 1) % END) as f32 / END as f32
}

fn animate(camera: impl Fn(f32) -> Camera) -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.soft_highlights = true;
    s.end = END;
    s.fps = FPS;
    s.shutter = 120;
    s.loop_exposure = true;
    s.camera_curve = Interpolation::Linear;
    s.camera = camera(0.);
    for f in 1..=END + 1 {
        s.camera_keys.insert(f, camera(phase(f)));
    }
    s
}
fn track(o: &mut Object, motion: impl Fn(f32) -> Transform) {
    for f in 1..=END + 1 {
        o.keys.insert(f, motion(phase(f)));
    }
    o.transform = o.keys[&1];
}

fn rgb(hex: u32) -> Vec3 {
    let c = |shift: u32| (((hex >> shift) & 255) as f32 / 255.).powf(2.2);
    vec3(c(16), c(8), c(0))
}
fn finish(hex: u32, roughness: f32, metallic: f32) -> Material {
    Material {
        color: rgb(hex),
        roughness,
        metallic,
        ..Default::default()
    }
}
fn glow(hex: u32, power: f32) -> Material {
    Material {
        emission: power,
        ..finish(hex, 0.42, 0.)
    }
}
fn lamp(position: Vec3, color: u32, power: f32, radius: f32) -> Light {
    Light {
        position,
        color: rgb(color),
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
fn stamp(dst: &mut Mesh, src: Mesh, p: Vec3, q: Quat, scale: Vec3) {
    let base = dst.positions.len() as u32;
    dst.positions
        .extend(src.positions.into_iter().map(|v| p + q * (scale * v)));
    dst.triangles
        .extend(src.triangles.into_iter().map(|t| t.map(|i| base + i)));
}
fn block(m: &mut Mesh, p: Vec3, dimensions: Vec3) {
    stamp(m, Mesh::cube(), p, Quat::IDENTITY, dimensions * 0.5);
}
fn rod(m: &mut Mesh, a: Vec3, b: Vec3, r: f32, n: u32) {
    let d = b - a;
    let l = d.length();
    let src = Mesh::revolve(&[(0., 0.), (r, 0.), (r, l), (0., l)], n, false);
    stamp(
        m,
        src,
        a,
        Quat::from_rotation_arc(Vec3::Y, d / l),
        Vec3::ONE,
    );
}
fn pod(m: &mut Mesh, p: Vec3, dimensions: Vec3, q: Quat, n: u32) {
    let profile: Vec<_> = (0..=n / 2)
        .map(|i| {
            let angle = TAU * i as f32 / n as f32;
            (
                if i == 0 || i == n / 2 {
                    0.
                } else {
                    angle.sin()
                },
                -angle.cos(),
            )
        })
        .collect();
    stamp(m, Mesh::revolve(&profile, n, false), p, q, dimensions);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_studies_fit_within_gallery_budgets() {
        for s in [hollow(), ribbon(), alpine()] {
            s.validate().unwrap();
            let triangles: usize = s.objects.iter().map(|o| o.mesh.triangles.len()).sum();
            assert!(triangles <= 235_000, "{triangles} triangles");
            assert!(s.objects.len() <= 110);
            let mut names = std::collections::HashSet::new();
            for o in &s.objects {
                assert!(names.insert(&o.name), "{}", o.name);
            }
        }
    }

    #[test]
    fn all_caps_fit_the_still() {
        let s = hollow();
        let vp = s.camera.view_projection(1.6);
        let rims = s
            .objects
            .iter()
            .find(|o| o.name == "Luminous cap edges")
            .unwrap();
        for &v in &rims.mesh.positions {
            let p = vp.project_point3(v);
            assert!(
                p.x.abs() < 0.98 && p.y.abs() < 0.98 && p.z > 0. && p.z < 1.,
                "{p:?}"
            );
        }
    }

    #[test]
    fn animated_subjects_stay_in_frame_and_repeat() {
        for s in [ribbon(), alpine()] {
            let report = crate::motion_check::check(&s, true).unwrap();
            assert!(report.passed(), "{}", report.text());
            assert_eq!(s.camera_at(1), s.camera_at(END + 1));
            for o in s.objects.iter().filter(|o| !o.keys.is_empty()) {
                assert_eq!(o.at(1), o.at(END + 1));
                for f in 1..=END {
                    let m = s.camera_at(f).view_projection(1.6) * o.at(f).matrix();
                    for v in &o.mesh.positions {
                        let p = m.project_point3(*v);
                        assert!(
                            p.x.abs() < 0.99 && p.y.abs() < 0.99 && p.z > 0. && p.z < 1.,
                            "{} frame {f} at {p:?}",
                            o.name
                        );
                    }
                }
            }
        }
    }
}
