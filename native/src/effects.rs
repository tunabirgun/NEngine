use crate::{mesh::Mesh, scene::Object};
use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Emitter {
    pub enabled: bool,
    pub origin: Vec3,
    pub count: u32,
    pub speed: f32,
    pub gravity: f32,
    pub spread: f32,
    pub size: f32,
    pub lifetime: f32,
    pub color: Vec3,
    pub emission: f32,
    pub seed: u32,
}

impl Default for Emitter {
    fn default() -> Self {
        let mut preset = Self::embers();
        preset.enabled = false;
        preset
    }
}

impl Emitter {
    pub fn embers() -> Self {
        Self {
            enabled: true,
            origin: Vec3::new(0.8, 0.06, 1.65),
            count: 160,
            speed: 1.55,
            gravity: 0.42,
            spread: 1.1,
            size: 0.018,
            lifetime: 2.1,
            color: Vec3::new(1.0, 0.17, 0.018),
            emission: 3.0,
            seed: 1729,
        }
    }

    pub fn fountain() -> Self {
        Self {
            count: 320,
            speed: 5.35,
            gravity: 9.81,
            spread: 1.45,
            size: 0.023,
            lifetime: 1.05,
            color: Vec3::new(0.09, 0.55, 0.94),
            emission: 0.4,
            ..Self::embers()
        }
    }

    pub fn snow() -> Self {
        Self {
            origin: Vec3::new(0., 3.8, 0.),
            count: 720,
            speed: -0.85,
            gravity: 0.,
            spread: 4.5,
            size: 0.022,
            lifetime: 4.5,
            color: Vec3::new(0.86, 0.94, 1.),
            emission: 0.3,
            ..Self::embers()
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if !(1..=4096).contains(&self.count)
            || !self.origin.is_finite()
            || self.origin.abs().max_element() > 10_000.
            || !(-20.0..=20.0).contains(&self.speed)
            || !(-20.0..=20.0).contains(&self.gravity)
            || !(0.0..=20.0).contains(&self.spread)
            || !(0.003..=1.0).contains(&self.size)
            || !(0.1..=10.0).contains(&self.lifetime)
            || !self.color.is_finite()
            || self.color.min_element() < 0.
            || self.color.max_element() > 1.
            || !(0.0..=1000.).contains(&self.emission)
        {
            return Err("Invalid particle settings".into());
        }
        Ok(())
    }

    /// Evaluate directly at a frame, including particles already in flight at frame one.
    pub fn sample(&self, frame: u32, fps: u32) -> Option<Object> {
        if !self.enabled || fps == 0 || frame == 0 || self.validate().is_err() {
            return None;
        }
        let mut mesh = Mesh {
            positions: Vec::with_capacity(self.count as usize * 6),
            triangles: Vec::with_capacity(self.count as usize * 8),
        };
        let elapsed = f64::from(frame - 1) / f64::from(fps);
        for index in 0..self.count {
            let stream = self.seed.wrapping_add(index.wrapping_mul(374_761_393));
            let cycles = elapsed / f64::from(self.lifetime) + f64::from(random(stream));
            let phase = cycles.fract() as f32;
            let age = phase * self.lifetime;
            let key = stream.wrapping_add((cycles as u32).wrapping_mul(668_265_263));
            let draw = |channel: u32| random(key.wrapping_add(channel.wrapping_mul(1_442_695_041)));
            let (sin, cos) = (TAU * draw(1)).sin_cos();
            let disk = Vec3::new(cos, 0., sin) * (draw(2).sqrt() * self.spread);
            let launch = self.speed * (0.9 + 0.2 * draw(3));
            let height = age * (launch - 0.5 * self.gravity * age);
            let vertical = launch - self.gravity * age;
            // Falling particles drift across a disk. Rising particles fan out from its center.
            let (offset, lateral) = if self.speed < 0. {
                let (s, c) = (TAU * (phase + draw(4))).sin_cos();
                let sway = 0.035 * self.spread;
                (
                    disk + Vec3::X * (sway * s),
                    Vec3::X * (sway * c * TAU / self.lifetime),
                )
            } else {
                (disk * phase, disk / self.lifetime)
            };
            let center = offset + Vec3::Y * height;
            let velocity = lateral + Vec3::Y * vertical;
            let fade = (phase.min(1. - phase) * 8.).min(1.);
            let radius = self.size * (0.7 + 0.3 * draw(5)) * (0.35 + 0.65 * fade);
            particle(&mut mesh, center, velocity, radius);
        }
        let mut batch = Object::new("Particles", mesh, true);
        batch.transform.position = self.origin;
        batch.material.color = self.color;
        batch.material.emission = self.emission;
        Some(batch)
    }
}

// Stateless variant of hash2 in src/kinematics/fire_plume.js, using 24 bits for f32.
fn random(input: u32) -> f32 {
    let h = (input ^ (input >> 13)).wrapping_mul(1_274_126_177);
    ((h ^ (h >> 16)) >> 8) as f32 / 16_777_216.
}

fn particle(mesh: &mut Mesh, center: Vec3, velocity: Vec3, radius: f32) {
    let axis = velocity.try_normalize().unwrap_or(Vec3::Y);
    let (u, v) = axis.any_orthonormal_pair();
    let half_length = radius + (velocity.length() / 120.).min(4. * radius);
    let base = mesh.positions.len() as u32;
    mesh.positions.extend([
        center + axis * half_length,
        center - axis * half_length,
        center + u * radius,
        center + v * radius,
        center - u * radius,
        center - v * radius,
    ]);
    for i in 0..4 {
        let a = base + 2 + i;
        let b = base + 2 + (i + 1) % 4;
        mesh.triangles.extend([[base, a, b], [base + 1, b, a]]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_are_seekable_and_batched() {
        for emitter in [Emitter::embers(), Emitter::fountain(), Emitter::snow()] {
            let first = emitter.sample(25, 24).unwrap();
            first.mesh.validate().unwrap();
            assert_eq!(first.mesh.triangles.len(), emitter.count as usize * 8);
            assert_eq!(first.mesh.positions.len(), emitter.count as usize * 6);
            assert_eq!(first.transform.position, emitter.origin);
            assert_ne!(first.mesh, emitter.sample(26, 24).unwrap().mesh);
            assert_eq!(first.mesh, emitter.sample(25, 24).unwrap().mesh);
            assert_eq!(first.mesh, emitter.sample(49, 48).unwrap().mesh);
            let mut other = emitter.clone();
            other.seed += 1;
            assert_ne!(first.mesh, other.sample(25, 24).unwrap().mesh);
            let json = serde_json::to_string(&emitter).unwrap();
            assert_eq!(emitter, serde_json::from_str::<Emitter>(&json).unwrap());
        }
    }

    #[test]
    fn ballistic_arc_and_winding() {
        let emitter = Emitter {
            count: 1,
            seed: 0,
            spread: 0.,
            speed: 0.,
            gravity: 8.,
            lifetime: 2.,
            ..Emitter::fountain()
        };
        let batch = emitter.sample(13, 24).unwrap();
        let mesh = &batch.mesh;
        let center = (mesh.positions[0] + mesh.positions[1]) * 0.5;
        assert!((center + Vec3::Y).length() < 1e-6);
        for triangle in &mesh.triangles {
            let [a, b, c] = triangle.map(|i| mesh.positions[i as usize]);
            assert!((b - a).cross(c - a).dot(a - center) > 0.);
        }
    }

    #[test]
    fn minimum_size_and_stationary_particles_stay_valid() {
        let mut emitter = Emitter {
            size: 0.003,
            count: 4096,
            spread: 0.,
            speed: 0.,
            gravity: 0.,
            ..Emitter::embers()
        };
        emitter.sample(1, 24).unwrap().mesh.validate().unwrap();
        emitter.lifetime = 10.;
        emitter.gravity = 20.;
        emitter.speed = -20.;
        emitter.spread = 20.;
        emitter.seed = u32::MAX;
        emitter.sample(100_000, 1).unwrap().mesh.validate().unwrap();
    }

    #[test]
    fn reject_invalid_input_before_allocating() {
        assert!(Emitter::default().sample(1, 24).is_none());
        let mut emitter = Emitter::snow();
        assert!(emitter.sample(1, 0).is_none());
        assert!(emitter.sample(0, 24).is_none());
        emitter.count = u32::MAX;
        assert!(emitter.sample(1, 24).is_none());
        emitter.count = 1;
        emitter.lifetime = f32::NAN;
        assert!(emitter.validate().is_err());
        emitter.lifetime = 1.;
        emitter.color.x = f32::INFINITY;
        assert!(emitter.validate().is_err());
    }
}
