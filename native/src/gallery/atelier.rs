//! Three hand-built studies of ceramic, cloth and lacquer. Dimensions are in
//! scene units. Each moving part has its own track for retiming in the editor.
use crate::{
    mesh::Mesh,
    scene::{Camera, Interpolation, Light, Object, Scene, Transform},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, PI, TAU};

mod biplane;
mod ceremony;
mod sailing;

pub use biplane::airmail;
pub use ceremony::matcha;
pub use sailing::regatta;

fn pigment(c: u32) -> Vec3 {
    let channel = |i: u32| (((c >> i) & 255) as f32 / 255.).powf(2.2);
    vec3(channel(16), channel(8), channel(0))
}

fn piece(name: &str, mesh: Mesh, tint: u32, roughness: f32) -> Object {
    let mut o = Object::new(name, mesh, true);
    o.material.color = pigment(tint);
    o.material.roughness = roughness;
    o
}

// Batch small repeated details by finish to keep draw counts down.
fn stamp(dst: &mut Mesh, src: &Mesh, origin: Vec3, rotation: Quat, scale: Vec3) {
    let offset = dst.positions.len() as u32;
    dst.positions.extend(
        src.positions
            .iter()
            .map(|&p| origin + rotation * (scale * p)),
    );
    dst.triangles
        .extend(src.triangles.iter().map(|t| t.map(|v| v + offset)));
}

fn lathe(profile: &[(f32, f32)]) -> Mesh {
    Mesh::revolve(profile, 80, false)
}

fn oval(steps: u32) -> Mesh {
    let mut profile = vec![(0., -1.)];
    for i in 1..steps {
        let (r, y) = (PI * i as f32 / steps as f32).sin_cos();
        profile.push((r, -y));
    }
    profile.push((0., 1.));
    Mesh::revolve(&profile, steps * 2, false)
}

fn strut(dst: &mut Mesh, a: Vec3, b: Vec3, r: f32) {
    let d = b - a;
    let beam = Mesh::revolve(
        &[(0., 0.), (r, 0.), (r, d.length()), (0., d.length())],
        10,
        false,
    );
    stamp(
        dst,
        &beam,
        a,
        Quat::from_rotation_arc(Vec3::Y, d.normalize()),
        Vec3::ONE,
    );
}

// Append a parametric patch, with separate rows at abrupt changes of material.
fn patch(dst: &mut Mesh, u: u32, v: u32, point: impl Fn(f32, f32) -> Vec3) {
    let first = dst.positions.len() as u32;
    for j in 0..=v {
        for i in 0..=u {
            dst.positions
                .push(point(i as f32 / u as f32, j as f32 / v as f32));
            if i < u && j < v {
                let a = first + j * (u + 1) + i;
                let b = a + u + 1;
                dst.triangles.extend([[a, a + 1, b], [b, a + 1, b + 1]]);
            }
        }
    }
}

const FPS: u32 = 30;
fn movie(seconds: u32, shutter: u32, camera: impl Fn(f32) -> Camera) -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.fps = FPS;
    scene.end = seconds * FPS;
    scene.shutter = shutter;
    scene.loop_exposure = true;
    scene.export_samples = 8;
    scene.soft_highlights = true;
    scene.camera_curve = Interpolation::Linear;
    for frame in 0..=scene.end {
        scene
            .camera_keys
            .insert(frame + 1, camera(phase(frame, scene.end)));
    }
    scene.camera = scene.camera_at(1);
    scene
}

fn phase(frame: u32, end: u32) -> f32 {
    TAU * (frame % end) as f32 / end as f32
}

fn animate(scene: &mut Scene, mut o: Object, pose: impl Fn(f32) -> Transform) {
    for frame in 0..=scene.end {
        o.keys.insert(frame + 1, pose(phase(frame, scene.end)));
    }
    o.transform = o.at(1);
    scene.objects.push(o);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn framing(scene: &Scene, object: &Object) {
        let end = if scene.camera_keys.is_empty() {
            1
        } else {
            scene.end
        };
        for f in 1..=end {
            let projection = scene.camera_at(f).view_projection(1.6) * object.at(f).matrix();
            for &v in &object.mesh.positions {
                let p = projection.project_point3(v);
                assert!(
                    p.x.abs() < 1. && p.y.abs() < 1. && (0. ..1.).contains(&p.z),
                    "{} at frame {f} projects to {p}",
                    object.name
                );
            }
        }
    }

    #[test]
    fn studies_are_editable_and_loops_have_an_endpoint() {
        for scene in [matcha(), airmail(), regatta()] {
            scene.validate().unwrap();
            let mut names = std::collections::HashSet::new();
            for object in &scene.objects {
                assert!(names.insert(&object.name));
                if matches!(
                    object.name.as_str(),
                    "Bamboo handle" | "Shino glaze" | "Vermilion wingtips" | "Albatross pennant"
                ) {
                    framing(&scene, object);
                }
                if !object.keys.is_empty() {
                    assert_eq!(object.keys.len(), scene.end as usize + 1);
                    assert!(
                        object
                            .matrix()
                            .abs_diff_eq(object.at(scene.end + 1).matrix(), 1e-5)
                    );
                }
            }
            if !scene.camera_keys.is_empty() {
                assert!(scene.loop_exposure);
                assert_eq!(scene.camera, scene.camera_at(scene.end + 1));
                assert_ne!(scene.camera, scene.camera_at(scene.end));
                let report = crate::motion_check::check(&scene, true).unwrap();
                assert!(report.passed(), "{}", report.text());
            }
        }
    }
}
