//! Editable local-space profiles swept along a distance-sampled spatial curve.
use crate::{flight::Curve, mesh::Mesh};
use glam::{Quat, Vec3};
use serde::{Deserialize, Serialize};
use std::f32::consts::TAU;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum Profile {
    Round,
    Rectangle,
    Ribbon,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Sweep {
    pub points: Vec<Vec3>,
    pub closed: bool,
    pub profile: Profile,
    pub radius: f32,
    pub aspect: f32,
    pub taper: f32,
    pub roll: f32,
    pub twist: f32,
    pub steps: u32,
    pub sides: u32,
    pub caps: bool,
}

impl Default for Sweep {
    fn default() -> Self {
        Self {
            points: vec![
                Vec3::new(-1.5, -0.55, 0.15),
                Vec3::new(-0.8, -0.8, 0.35),
                Vec3::ZERO,
                Vec3::new(0.8, 0.8, -0.35),
                Vec3::new(1.5, 0.55, -0.15),
            ],
            closed: false,
            profile: Profile::Round,
            radius: 0.16,
            aspect: 1.0,
            taper: 1.0,
            roll: 0.0,
            twist: 0.0,
            steps: 64,
            sides: 24,
            caps: true,
        }
    }
}

impl Sweep {
    /// Check the recipe without constructing an arc length table or mesh.
    pub fn validate(&self) -> Result<(), String> {
        let n = self.points.len();
        let min = if self.closed { 3 } else { 2 };
        if !(min..=64).contains(&n) {
            return Err(format!("Sweep requires {min}–64 path points"));
        }
        if self
            .points
            .iter()
            .any(|p| !p.is_finite() || p.abs().max_element() > 1e6)
        {
            return Err("Sweep coordinates must be finite and within ±1,000,000".into());
        }
        if self.points.windows(2).any(|p| p[0] == p[1])
            || self.closed && self.points[0] == self.points[n - 1]
        {
            return Err("Separate adjacent sweep points, including the closing edge".into());
        }
        if !(0.0001..=10_000.0).contains(&self.radius) {
            return Err("Set sweep radius between 0.0001 and 10,000".into());
        }
        if !(0.01..=100.0).contains(&self.aspect) || !(0.01..=100.0).contains(&self.taper) {
            return Err("Set sweep aspect and taper between 0.01 and 100".into());
        }
        if !(-360.0..=360.0).contains(&self.roll) || !(-3600.0..=3600.0).contains(&self.twist) {
            return Err("Keep sweep roll within ±360° and twist within ±3600°".into());
        }
        if self.closed && (self.taper != 1.0 || self.twist % 360.0 != 0.0) {
            return Err("Closed sweeps need taper 1 and twist in whole turns of 360°".into());
        }
        if !(3..=1024).contains(&self.steps) {
            return Err("Choose 3–1024 sweep steps".into());
        }
        if self.twist.abs() >= 180. * self.steps as f32 {
            return Err("Increase Steps to keep the twist below 180° per segment".into());
        }
        if self.profile == Profile::Round && !(3..=64).contains(&self.sides) {
            return Err("Choose 3–64 sides for a round sweep".into());
        }
        Ok(())
    }

    // Counterclockwise in local XY. A ribbon has a single edge ordered
    // from right to left so its front normal follows the transported +Y.
    fn section(&self) -> Vec<Vec3> {
        match self.profile {
            Profile::Round => (0..self.sides)
                .map(|i| {
                    let (y, x) = (TAU * i as f32 / self.sides as f32).sin_cos();
                    Vec3::new(x, y * self.aspect, 0.0)
                })
                .collect(),
            Profile::Rectangle => vec![
                Vec3::new(1.0, -self.aspect, 0.0),
                Vec3::new(1.0, self.aspect, 0.0),
                Vec3::new(-1.0, self.aspect, 0.0),
                Vec3::new(-1.0, -self.aspect, 0.0),
            ],
            Profile::Ribbon => vec![Vec3::X, -Vec3::X],
        }
    }

    pub fn mesh(&self) -> Result<Mesh, String> {
        self.validate()?;
        let curve = Curve::new(&self.points, self.closed)?;
        let section = self.section();
        let width = section.len() as u32;
        let rings = self.steps + u32::from(!self.closed);
        let edges = if self.profile == Profile::Ribbon {
            1
        } else {
            width
        };
        let capped = self.caps && !self.closed && self.profile != Profile::Ribbon;
        let ends = if capped { 2 } else { 0 };
        let mut mesh = Mesh {
            positions: Vec::with_capacity((rings * width + ends) as usize),
            triangles: Vec::with_capacity(((2 * self.steps + ends) * edges) as usize),
        };
        for ring in 0..rings {
            let t = ring as f32 / self.steps as f32;
            let (center, frame) = curve.sample(t);
            let angle = (self.roll + self.twist * t).to_radians();
            let rotation = frame * Quat::from_rotation_z(angle);
            let radius = self.radius * ((1.0 - t) + self.taper * t);
            mesh.positions
                .extend(section.iter().map(|&p| center + rotation * (p * radius)));
        }
        for ring in 0..self.steps {
            let base = ring * width;
            // Wrap to the original vertices so no duplicate seam can open.
            let next = (ring + 1) % rings * width;
            for i in 0..edges {
                let j = (i + 1) % width;
                let [a, b, c, d] = [base + i, base + j, next + j, next + i];
                // Preserve triangle indices when path points move.
                mesh.triangles.extend([[a, b, c], [a, c, d]]);
            }
        }
        if capped {
            let first = rings * width;
            let last_ring = (rings - 1) * width;
            mesh.positions
                .extend([self.points[0], self.points[self.points.len() - 1]]);
            for i in 0..width {
                let j = (i + 1) % width;
                mesh.triangles
                    .extend([[first, j, i], [first + 1, last_ring + i, last_ring + j]]);
            }
        }
        mesh.validate()
            .map_err(|e| format!("Invalid sweep geometry. {e}"))?;
        Ok(mesh)
    }
}
