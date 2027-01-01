//! Night Express. A fixed lens registers the valley, passing train and viaduct.
//! The edit moves the train. Its native tracks drive the wheels and exhaust.
mod bridge;
mod train;
mod valley;

use super::{Clip, Cut, Layer, LayerSettings, Pose};
use crate::{
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, Vec4, vec3};
use std::f32::consts::{FRAC_PI_2, TAU};

const FRAMES: u32 = 120;
const OFFSET: f32 = 0.9;
const RAIL: f32 = -1.55;
const DISTANCE: f32 = 32.;
const WIDTH: f32 = 20.;

fn source(transparent: bool) -> Scene {
    let mut scene = Scene::empty();
    scene.transparent_background = transparent;
    scene.camera = Camera {
        target: Vec3::ZERO,
        yaw: 0.,
        pitch: 0.,
        distance: DISTANCE,
        fov: 2. * (WIDTH / (3.2 * DISTANCE)).atan().to_degrees(),
    };
    scene.grid = false;
    scene.end = FRAMES;
    scene.fps = 30;
    scene.loop_exposure = true;
    scene.export_samples = 4;
    scene.energy = 0.;
    scene.ambient = 0.;
    scene
}

fn color(rgb: u32) -> Vec3 {
    let channel = |byte: u32| ((byte & 255) as f32 / 255.).powf(2.2);
    vec3(channel(rgb >> 16), channel(rgb >> 8), channel(rgb))
}

fn sample(i: u32) -> f32 {
    let v = i.wrapping_mul(747796405).wrapping_add(2891336453);
    let h = ((v >> ((v >> 28) + 4)) ^ v).wrapping_mul(277803737);
    ((h >> 22) ^ h) as f32 / u32::MAX as f32
}

// Projected coordinates in the bridge plane, lifted to the requested depth.
fn at(x: f32, y: f32, z: f32) -> Vec3 {
    let k = 1. - z / DISTANCE;
    vec3(x * k, y * k, z)
}

#[derive(Default)]
struct Paint {
    mesh: Mesh,
    colors: Vec<Vec4>,
}
impl Paint {
    fn tri(&mut self, xyz: [Vec3; 3], rgb: u32) {
        let n = self.mesh.positions.len() as u32;
        self.mesh.positions.extend(xyz);
        self.mesh.triangles.push([n, n + 1, n + 2]);
        self.colors.extend([color(rgb).extend(1.); 3]);
    }
    fn quad(&mut self, xyz: [Vec3; 4], bottom: u32, top: u32) {
        let n = self.mesh.positions.len() as u32;
        self.mesh.positions.extend(xyz);
        self.mesh
            .triangles
            .extend([[n, n + 1, n + 2], [n, n + 2, n + 3]]);
        self.colors
            .extend([bottom, bottom, top, top].map(|c| color(c).extend(1.)));
    }
    fn shape(&mut self, part: Mesh, rgb: u32, place: impl Fn(Vec3) -> Vec3) {
        let n = self.mesh.positions.len() as u32;
        self.mesh
            .positions
            .extend(part.positions.into_iter().map(place));
        self.mesh
            .triangles
            .extend(part.triangles.into_iter().map(|t| t.map(|i| n + i)));
        self.colors
            .resize(self.mesh.positions.len(), color(rgb).extend(1.));
    }
    fn block(&mut self, center: Vec3, size: Vec3, rgb: u32) {
        self.shape(Mesh::cube(), rgb, |p| center + p * size * 0.5);
    }
    fn bar(&mut self, a: Vec3, b: Vec3, width: f32, rgb: u32) {
        let q = Quat::from_rotation_arc(Vec3::X, (b - a).normalize());
        let size = vec3(a.distance(b), width, width);
        self.shape(Mesh::cube(), rgb, |p| (a + b) * 0.5 + q * (p * size * 0.5));
    }
    fn disc(&mut self, c: Vec3, r: f32, rgb: u32, segments: u32) {
        let disk = Mesh::revolve(&[(0., 0.), (r, 0.)], segments, false);
        self.shape(disk, rgb, |p| c + vec3(p.x, -p.z, 0.));
    }
    fn finish(self, scene: &mut Scene, name: &str, emission: f32) {
        let mut obj = Object::new(name, self.mesh, false);
        obj.vertex_colors = Some(self.colors.into());
        obj.material = Material {
            color: Vec3::ONE,
            emission,
            roughness: 0.83,
            ..Default::default()
        };
        obj.cast_shadow = false;
        scene.objects.push(obj);
    }
}

fn animate(scene: &mut Scene, pose: impl Fn(f32) -> Transform) {
    let obj = scene.objects.last_mut().unwrap();
    for k in 0..=FRAMES {
        obj.keys
            .insert(k + 1, pose((k % FRAMES) as f32 / FRAMES as f32));
    }
    obj.transform = obj.keys[&1];
}

pub fn express() -> Result<Cut, String> {
    let mut cut = Cut::default();
    cut.clips
        .push(Clip::new("Copper lake".into(), valley::valley()));
    let position = |x| Pose {
        x,
        ..Default::default()
    };
    cut.layers.push(Layer {
        clip: Clip::new("Night Express".into(), train::train()),
        settings: LayerSettings {
            from: position(-OFFSET),
            to: Some(position(OFFSET)),
            ..Default::default()
        },
    });
    cut.layers.push(Layer {
        clip: Clip::new("Lantern viaduct".into(), bridge::bridge()),
        settings: LayerSettings::default(),
    });
    cut.normalize();
    cut.validate()?;
    Ok(cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn express_has_registered_layers_and_a_clear_loop_seam() {
        let cut = express().unwrap();
        assert_eq!((cut.frames(), cut.fps, cut.layers.len()), (FRAMES, 30, 2));
        let view = cut.clips[0].scene.camera.view_projection(1.6);
        for (i, clip) in cut.sources().enumerate() {
            let scene = &clip.scene;
            assert_eq!(scene.transparent_background, i > 0);
            assert_eq!(scene.camera.view_projection(1.6), view);
            assert!(
                scene
                    .objects
                    .iter()
                    .map(|o| o.mesh.triangles.len())
                    .sum::<usize>()
                    < 45_000
            );
            for frame in 1..=FRAMES {
                let next = frame % FRAMES + 1;
                assert!(scene.objects.iter().any(|o| o.at(frame) != o.at(next)));
            }
        }
        let train = &cut.layers[0];
        for frame in [1, FRAMES] {
            let (_, pose) = train.sample(cut.fps, frame).unwrap();
            for object in &train.clip.scene.objects {
                let project = view * object.at(frame).matrix();
                for &p in &object.mesh.positions {
                    let x = project.project_point3(p).x + 2. * pose.x;
                    assert!(
                        if frame == 1 { x < -1. } else { x > 1. },
                        "{} at {frame}",
                        object.name
                    );
                }
            }
        }
    }
}
