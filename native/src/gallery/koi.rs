//! Silk Current. One continuous skin carries the fins, eyes and barbels.
//! The lateral wave travels down four weighted joints from gills to tail.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    rig::Rig,
    scene::{Camera, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, Vec4, vec3};
use std::f32::consts::{PI, TAU};

const PERIOD: u32 = 120;
const IVORY: Vec3 = vec3(0.98, 0.89, 0.69);
const INK: Vec3 = vec3(0.009, 0.014, 0.025);
const RED: Vec3 = vec3(0.95, 0.047, 0.006);
const GOLD: Vec3 = vec3(1., 0.36, 0.037);

#[derive(Default)]
struct Skin {
    mesh: Mesh,
    colors: Vec<Vec4>,
}

fn scales(p: Vec3, angle: f32) -> Vec3 {
    let Vec3 { x, y, z } = p;
    let blot = |cx: f32, cy: f32, rx: f32, ry: f32| {
        let noise = 0.084 * (19. * x + 13. * z).sin()
            + 0.065 * (34. * y - 9. * x).cos()
            + 0.03 * (47. * x + 27. * y).cos();
        let d = ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2) + noise;
        (0.5 + (1. - d) * 4.1).clamp(0., 1.)
    };
    let vermilion = blot(1.49, 0.48, 0.40, 0.36)
        .max(blot(0.65, 0.08, 0.42, 0.45))
        .max(blot(0.38, 0.53, 0.58, 0.34))
        .max(blot(-0.53, 0.31, 0.37, 0.47))
        .max(blot(-1.23, -0.04, 0.31, 0.29));
    let black = blot(1.01, 0.28, 0.145, 0.19)
        .max(blot(0.32, -0.18, 0.24, 0.11))
        .max(blot(-0.19, 0.51, 0.24, 0.17))
        .max(blot(-0.92, 0.09, 0.225, 0.155))
        .max(blot(-1.52, 0.13, 0.165, 0.18))
        .max(blot(-0.42, -0.19, 0.11, 0.08));
    let mut color = IVORY
        .lerp(RED.lerp(GOLD, (0.18 - 0.24 * y).max(0.)), vermilion)
        .lerp(INK, black);
    let gill = ((x - 1.069 - 0.95 * (y + 0.105).powi(2)) / 0.048).powi(2) + (y / 0.39).powi(4);
    color *= 1. - 0.56 * (-gill).exp();
    if x < 1.05 && x > -1.6 {
        let row = angle * 22. / TAU;
        let edge = (TAU * (x * 7.8 + 0.26 * (PI * row).cos())).cos();
        color *= 0.91 + 0.09 * edge;
        color = color.lerp(GOLD, 0.11 * (edge.max(0.)).powi(3));
    }
    color
}

impl Skin {
    fn body(&mut self) {
        let mut profile = vec![(0., -1.93)];
        for i in 1..192 {
            let (t, r) = (PI * (i as f32 / 192. - 0.5)).sin_cos();
            profile.push((r * (0.616 + 0.268 * t), 0.065 + 1.995 * t));
        }
        profile.push((0., 2.06));
        self.mesh = Mesh::revolve(&profile, 96, false);
        for p in &mut self.mesh.positions {
            let a = p.z.atan2(-p.x);
            *p = vec3(p.y, -p.x - 0.10 * (p.y * 0.5).powi(2), p.z * 0.77);
            self.colors.push(scales(*p, a).extend(1.));
        }
    }

    // Rows fan out from the root. Each raised ray has a pale crest.
    fn fin(&mut self, rays: u32, shape: impl Fn(f32, f32) -> Vec3) {
        let start = self.mesh.positions.len() as u32;
        let n = rays * 6;
        for i in 0..=20 {
            let u = i as f32 / 20.;
            for j in 0..=n {
                let v = j as f32 / n as f32;
                self.mesh.positions.push(shape(u, v));
                let ray = (TAU * v * rays as f32).cos() * 0.5 + 0.5;
                let base = RED.lerp(GOLD, 0.17 + 0.54 * u);
                let c = base.lerp(IVORY, (0.48 * ray.powi(3) + 0.5 * u.powi(5)).min(1.));
                self.colors.push(c.extend(1.));
                if i > 0 && j > 0 {
                    let b = start + i * (n + 1) + j;
                    let a = b - n - 1;
                    self.mesh
                        .triangles
                        .extend([[a - 1, b - 1, b], [a - 1, b, a]]);
                }
            }
        }
    }

    fn detail(&mut self, center: Vec3, size: Vec3, color: Vec3) {
        let profile: Vec<_> = (0..=12)
            .map(|i| {
                let (s, c) = (PI * i as f32 / 12.).sin_cos();
                (if i == 0 || i == 12 { 0. } else { s }, -c)
            })
            .collect();
        let part = Mesh::revolve(&profile, 24, false);
        let base = self.mesh.positions.len() as u32;
        self.mesh
            .positions
            .extend(part.positions.into_iter().map(|p| p * size + center));
        self.mesh
            .triangles
            .extend(part.triangles.into_iter().map(|t| t.map(|i| i + base)));
        self.colors
            .resize(self.mesh.positions.len(), color.extend(1.));
    }

    fn fish(mut self) -> Object {
        self.body();
        self.fin(20, |u, v| {
            let a = 2. * v - 1.;
            let l = 0.94 + 0.69 * a.abs().powf(1.35) - 0.2 * a.powi(8);
            let rib = (20. * TAU * v).cos();
            vec3(
                -1.55 - u * l,
                -0.08 + a * (0.112 + 0.91 * u) + 0.12 * u * u,
                u * (0.025 * rib + 0.19 * a * a + 0.10 * (TAU * u).sin()),
            )
        });
        self.fin(17, |u, v| {
            vec3(
                0.77 - 1.57 * v - u * (0.42 + 0.11 * v),
                0.39 - 0.34 * v * v + u * (0.37 + 0.38 * (PI * v).sin() - 0.25 * v.powi(5)),
                u * (0.013 * (17. * TAU * v).cos() + 0.12 * v),
            )
        });
        for side in [-1., 1.] {
            for (x, size, width) in [(0.99, 1., 0.35), (-0.54, 0.66, 0.21)] {
                self.fin(12, |u, v| {
                    let tip = (PI * v).sin();
                    let spread = 0.69 - 0.52 * v + 0.35 * tip;
                    vec3(
                        x - size * (0.35 * v + u * (0.016 + 0.88 * v + 0.32 * tip + 0.14 * u)),
                        -0.25
                            - u * size
                                * (0.43 - 0.38 * v
                                    + 0.45 * tip
                                    + 0.05 * u
                                    + 0.018 * (12. * TAU * v).cos()),
                        side * (width + u * size * spread),
                    )
                });
            }
            let eye = vec3(1.676, 0.055, 0.354 * side);
            self.detail(eye, vec3(0.137, 0.128, 0.078), INK);
            self.detail(
                eye + vec3(0.014, 0., 0.032 * side),
                vec3(0.116, 0.104, 0.063),
                GOLD,
            );
            self.detail(
                eye + vec3(0.038, 0.006, 0.057 * side),
                vec3(0.082, 0.085, 0.056),
                INK * 0.25,
            );
            self.detail(
                eye + vec3(0.055, 0.043, 0.104 * side),
                Vec3::splat(0.023),
                Vec3::ONE,
            );
            self.fin(1, |u, v| {
                vec3(
                    2.008 + 0.14 * (PI * u).sin() - 0.12 * u,
                    -0.194 - 0.39 * u + (v - 0.5) * 0.036 * (1. - 0.9 * u),
                    side * (0.129 + u * 0.19),
                )
            });
        }
        self.detail(
            vec3(2.029, -0.162, 0.),
            vec3(0.066, 0.046, 0.169),
            vec3(0.79, 0.19, 0.096),
        );
        self.detail(
            vec3(2.024, -0.221, 0.),
            vec3(0.048, 0.035, 0.132),
            vec3(0.99, 0.47, 0.21),
        );

        let joints = [1.3, 0.18, -0.78, -1.63];
        let weights = self
            .mesh
            .positions
            .iter()
            .map(|p| {
                let mut w = [0.; 4];
                w[0] = 1.;
                for i in 1..4 {
                    let u = ((joints[i] - p.x) * 1.25 + 0.5).clamp(0., 1.);
                    let mix = u * u * (3. - 2. * u);
                    w[i - 1] -= mix;
                    w[i] = mix;
                }
                w
            })
            .collect();
        let mut rig = Rig::from_bind(
            joints.map(|x| Vec3::X * x),
            [None, Some(0), Some(1), Some(2)],
            weights,
        )
        .unwrap();
        let mut fish = Object::new("Koi", self.mesh, true);
        fish.material = Material {
            color: Vec3::ONE,
            roughness: 0.29,
            metallic: 0.086,
            ..Default::default()
        };
        fish.vertex_colors = Some(self.colors.into());
        fish.base = Some(fish.mesh.clone());
        for frame in 1..=PERIOD + 1 {
            let t = TAU * ((frame - 1) % PERIOD) as f32 / PERIOD as f32;
            let wave = 3. * t + 0.14 * (2. * t).sin();
            rig.import_pose(
                std::array::from_fn::<_, 4, _>(|i| {
                    let angle = [-0.058, 0.127, 0.23, 0.40][i] * (wave - i as f32 * 1.32).sin();
                    Quat::from_rotation_y(angle)
                }),
                Some(frame),
            );
            fish.keys.insert(
                frame,
                Transform {
                    position: vec3(0.145 * t.sin(), 0.16 * (t + 0.4).sin(), 0.14 * t.cos()),
                    rotation: vec3(4. * wave.sin(), 3. * t.cos(), 10. + 4. * t.cos()),
                    ..Default::default()
                },
            );
        }
        fish.rig = Some(rig);
        fish
    }
}

pub fn koi() -> Scene {
    let mut s = Scene::empty();
    s.end = PERIOD;
    s.fps = 30;
    s.shutter = 110;
    s.loop_exposure = true;
    s.transparent_background = true;
    s.grid = false;
    s.export_samples = 8;
    s.soft_highlights = true;
    let mut env = Environment::new(presets::studio());
    env.strength = 1.16;
    env.rotation = 35.;
    s.environment = Some(env);
    s.sun = vec3(0.41, 0.85, 0.57).normalize();
    s.energy = 2.27;
    s.camera = Camera {
        target: vec3(-0.35, -0.015, 0.),
        yaw: 0.37,
        pitch: 0.388,
        distance: 8.99,
        fov: 25.5,
    };
    s.objects.push(Skin::default().fish());
    s.seek(1).unwrap();
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skin_and_fins_stay_inside_the_matte() {
        let mut s = koi();
        assert!(s.objects[0].mesh.triangles.len() < 80_000);
        for f in 1..=PERIOD {
            s.seek(f).unwrap();
            let o = &s.objects[0];
            let view = s.camera.view_projection(1.6) * o.matrix();
            for p in &o.mesh.positions {
                let q = view.project_point3(*p);
                assert!(q.x.abs() < 0.97 && q.y.abs() < 0.97, "frame {f}, {q}");
            }
        }
    }
}
