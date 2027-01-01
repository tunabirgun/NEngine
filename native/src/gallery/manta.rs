//! One welded disk and three moving chains. Each fin bends away from
//! the same shoulder joint. A delayed wave carries through the tail.
use crate::{
    mesh::Mesh,
    rig::Rig,
    scene::{Camera, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, Vec4, vec3};
use std::f32::consts::{PI, TAU};

mod reef;

const PERIOD: u32 = 120;
const SPAN: f32 = 3.1;
const INK: Vec3 = vec3(0.006, 0.013, 0.039);
const TEAL: Vec3 = vec3(0.018, 0.131, 0.206);
const PEARL: Vec3 = vec3(0.67, 0.91, 0.92);
const ICE: Vec3 = vec3(0.225, 0.77, 0.85);

fn ramp(v: f32) -> f32 {
    let t = v.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// Cross-sections taper from the broad, blunt head to thin swept tips.
fn section(u: f32, a: f32) -> (Vec3, Vec3) {
    let x = u * SPAN;
    let r = u.abs();
    let t = x.abs();
    let (h, d) = a.sin_cos();
    let crown = (-3.7 * t * t).exp();
    let edge = (1. - r * r).max(0.).sqrt();
    let front = 1.22 - 1.46 * r.powf(1.7) + 0.11 * (-34. * (t - 0.44).powi(2)).exp();
    let back = -1.34 + 0.82 * r - 0.49 * (PI * r).sin().powi(2) - 0.21 * crown;
    let chord = 0.5 * (front - back) * edge;
    let z = 0.5 * (front + back) + chord * d;
    let y =
        edge * (0.068 * (1. - d * d) + 0.026 * d + (0.092 + 0.246 * crown) * (1. + 0.38 * d) * h);
    let p = vec3(x, y, z);
    let mut color = INK.lerp(
        TEAL,
        0.15 + 0.38 * (0.5 + 0.5 * (z * 4. + x.abs() * 5.).cos()) + 0.34 * r,
    );
    let center = 0.86 - 0.28 * t - 0.22 * (t - 0.64).powi(2);
    let boundary = ((t - 0.76) / 0.58).powi(2) + ((z - center) / (0.27 - 0.065 * t)).powi(2);
    let patch = ramp((1. - boundary + 0.12 * (13.5 * t - 8. * z).cos()) * 2.8);
    color = color.lerp(PEARL, 0.86 * patch);
    // Offset rows of cyan spots follow the camber of each fin.
    let row = (z * 5.4 + t * 1.8).round();
    let spot = ((t * 4.9 + row * 0.5).round() - t * 4.9 - row * 0.5).powi(2)
        + (row - z * 5.4 - t * 1.8).powi(2);
    let size = 0.145 + 0.073 * (12.4 * t + row * 1.76).cos();
    let fleck =
        ramp((size - spot.sqrt()) * 14.) * ramp((t - 0.58) * 4.) * ramp((0.87 - d.abs()) * 4.);
    color = color.lerp(ICE, fleck * (1. - patch));
    color = color.lerp(PEARL, ramp((d.abs() - 0.979) * 58.) * 0.91);
    color = color.lerp(PEARL, ramp(-h * 6.) * 0.94);
    (p, color)
}

#[derive(Default)]
struct Skin {
    mesh: Mesh,
    colors: Vec<Vec4>,
}
impl Skin {
    fn vertex(&mut self, p: Vec3, c: Vec3) {
        self.mesh.positions.push(p);
        self.colors.push(c.extend(1.));
    }
    // Closed loft with a single shared vertex at each end and no seam split.
    fn loft(&mut self, rows: u32, sides: u32, mut ring: impl FnMut(f32, f32) -> (Vec3, Vec3)) {
        let start = self.mesh.positions.len() as u32;
        let (p, c) = ring(0., 0.);
        self.vertex(p, c);
        for row in 1..rows {
            let base = self.mesh.positions.len() as u32;
            for j in 0..sides {
                let (p, c) = ring(row as f32 / rows as f32, TAU * j as f32 / sides as f32);
                self.vertex(p, c);
                let a = base + j;
                let b = base + (j + 1) % sides;
                if row == 1 {
                    self.mesh.triangles.push([start, a, b]);
                } else {
                    self.mesh
                        .triangles
                        .extend([[a - sides, a, b], [a - sides, b, b - sides]]);
                }
            }
        }
        let (p, c) = ring(1., 0.);
        let tip = self.mesh.positions.len() as u32;
        self.vertex(p, c);
        for j in 0..sides {
            self.mesh
                .triangles
                .push([tip - sides + j, tip, tip - sides + (j + 1) % sides]);
        }
    }
    fn bead(&mut self, center: Vec3, size: Vec3, color: Vec3) {
        self.loft(12, 20, |t, a| {
            let (s, c) = (PI * t).sin_cos();
            (center + vec3(-c, s * a.sin(), s * a.cos()) * size, color)
        });
    }
    fn body(&mut self) {
        self.loft(192, 128, |v, a| section(2. * v - 1., a));
        self.loft(60, 12, |t, a| {
            let radius = 0.011 + 0.054 * (1. - t).powi(3);
            (
                vec3(
                    0.05 * (t * 4.).sin() + a.cos() * radius,
                    0.008 + 0.15 * t + a.sin() * radius,
                    -1.13 - 2.35 * t,
                ),
                INK,
            )
        });
        // Dorsal fin.
        self.loft(18, 24, |t, a| {
            let r = (PI * t).sin().max(0.).sqrt();
            (
                vec3(
                    0.052 * r * a.cos(),
                    0.05 + 0.32 * t,
                    -0.97 - 0.30 * t + 0.29 * (1. - t) * r * a.sin(),
                ),
                TEAL.lerp(INK, t),
            )
        });
        for side in [-1., 1.] {
            // Paired cephalic lobes curve around the mouth.
            self.loft(34, 32, |t, a| {
                let r = (1. - t.powi(5)).sqrt();
                let bend = 0.48 + 0.12 * t + 0.095 * (PI * t).sin();
                let x = side * bend - 0.14 * r * a.cos();
                let y = 0.015 + 0.18 * t * t - 0.22 * (PI * t).sin()
                    + 0.077 * r * a.sin()
                    + side * 0.07 * r * a.cos();
                (
                    vec3(x, y, 1.03 + 0.79 * t),
                    INK.lerp(PEARL, ramp(0.31 - a.sin() - side * a.cos())),
                )
            });
            let eye = vec3(side * 0.544, 0.065, 1.193);
            self.bead(eye, vec3(0.122, 0.111, 0.12), INK);
            let look = vec3(side * 0.48, 0.47, 0.75);
            self.bead(
                eye + 0.074 * look,
                Vec3::splat(0.063),
                vec3(0.94, 0.45, 0.047),
            );
            self.bead(eye + 0.096 * look, Vec3::splat(0.05), INK * 0.22);
            self.bead(
                eye + 0.126 * look + vec3(-0.008, 0.024, 0.002),
                Vec3::splat(0.015),
                Vec3::ONE,
            );
        }
        self.bead(
            vec3(0., -0.028, 1.193),
            vec3(0.415, 0.077, 0.039),
            INK * 0.22,
        );
    }
}

fn skeleton(points: &[Vec3]) -> Result<Rig, String> {
    let mut centers = vec![Vec3::Z * 0.94];
    let mut parents = vec![None];
    for stride in [
        -Vec3::X * (SPAN / 5.),
        Vec3::X * (SPAN / 5.),
        -Vec3::Z * 0.71,
    ] {
        for i in 0..5 {
            centers.push(stride * i as f32);
            parents.push(Some(if i == 0 { 0 } else { parents.len() - 1 }));
        }
    }
    let mut weights = Vec::with_capacity(points.len());
    let mut indices = Vec::with_capacity(points.len());
    for p in points {
        let (base, u) = if p.z < -0.83 && p.x.abs() < 0.32 {
            (11, -p.z / 0.71)
        } else {
            (if p.x < 0. { 1 } else { 6 }, p.x.abs() * 5. / SPAN)
        };
        // Interpolate adjacent segments across a joint. The two fin
        // roots have the same neutral pose on either side of the head.
        let x = (u - 0.5).clamp(0., 4.);
        let i = (x as u8).min(3);
        let t = x - f32::from(i);
        indices.push([base + i, base + i + 1, 0, 0]);
        weights.push([1. - t, t, 0., 0.]);
    }
    Rig::from_skin(centers, parents, weights, indices)
}

pub fn manta() -> Result<Scene, String> {
    let mut s = Scene::empty();
    s.end = PERIOD;
    s.fps = 30;
    s.grid = false;
    s.loop_exposure = true;
    s.export_samples = 8;
    s.shutter = 120;
    s.vignette = 0.42;
    s.soft_highlights = true;
    s.sun = vec3(0.5, 0.8, 0.25).normalize();
    s.energy = 2.5;
    s.ambient = 0.35;
    s.background = vec3(0.013, 0.191, 0.282);
    s.fog = 0.020;
    let mut skin = Skin::default();
    skin.body();
    let mut rig = skeleton(&skin.mesh.positions)?;
    let mut manta = Object::new("Manta", skin.mesh, true);
    manta.material = Material {
        color: Vec3::ONE,
        roughness: 0.39,
        metallic: 0.14,
        ..Default::default()
    };
    manta.collection = "Pelagic".into();
    manta.vertex_colors = Some(skin.colors.into());
    manta.base = Some(manta.mesh.clone());
    for frame in 1..=PERIOD + 1 {
        let t = TAU * ((frame - 1) % PERIOD) as f32 / PERIOD as f32;
        let phase = 2. * t + 0.54;
        let mut rotations = [Quat::IDENTITY; 16];
        for j in 1..5 {
            let lag = phase - (j - 1) as f32 * 0.77;
            let flap = (0.225 * lag.sin() + 0.031 * (2. * lag).sin()) * (1. + 0.11 * j as f32);
            for (start, side) in [(1, -1.), (6, 1.)] {
                let twist = 0.046 * lag.cos();
                rotations[start + j] =
                    Quat::from_rotation_z(side * flap) * Quat::from_rotation_x(twist);
            }
            let wave = phase - 1.2 * j as f32;
            rotations[11 + j] = Quat::from_rotation_y(0.118 * wave.cos())
                * Quat::from_rotation_x(0.076 * wave.sin());
        }
        rig.import_pose(rotations, Some(frame));
        manta.keys.insert(
            frame,
            Transform {
                position: vec3(0.18 * t.sin(), 0.135 * (phase + 1.).cos(), 0.12 * t.cos()),
                rotation: vec3(
                    -3. + 3. * phase.sin(),
                    -5. + 5. * t.sin(),
                    5. * (t + 1.).cos(),
                ),
                ..Default::default()
            },
        );
        s.camera_keys.insert(
            frame,
            Camera {
                target: vec3(0., 0., -0.20),
                yaw: -0.5 + 0.145 * t.sin(),
                pitch: 0.65 + 0.095 * t.cos(),
                distance: 9.4 + 0.28 * (t - 0.2).sin(),
                fov: 31.,
            },
        );
    }
    manta.rig = Some(rig);
    s.objects.push(manta);
    reef::add(&mut s);
    s.seek(1)?;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn both_wings_and_tail_are_connected_and_visible_throughout_the_loop() {
        let mut scene = manta().unwrap();
        let rig = scene.objects[0].rig.as_ref().unwrap();
        assert_eq!(rig.len(), 16);
        let joints = rig.joints();
        for i in [1, 6, 11] {
            assert_eq!(joints[i].0, Some(0));
        }
        assert_eq!(rig.orientations(1), rig.orientations(PERIOD + 1));
        let mut peak = Vec3::ZERO;
        for frame in 1..=PERIOD {
            scene.seek(frame).unwrap();
            let ray = &scene.objects[0];
            let mvp = scene.camera.view_projection(1.6) * ray.matrix();
            for p in &ray.mesh.positions {
                let q = mvp.project_point3(*p);
                peak = peak.max(q.abs());
                assert!(q.z > 0. && q.z < 1.);
            }
        }
        assert!(peak.x < 0.985 && peak.y < 0.985, "{peak}");
    }
}
