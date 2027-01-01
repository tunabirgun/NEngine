//! An editable path is a recipe. Baked keys own playback, including manual edits.
use crate::scene::{Camera, Interpolation, Scene, Transform, continuous_angles};
use glam::{EulerRot, Quat, Vec3};
use serde::{Deserialize, Serialize};
use std::{f32::consts::TAU, sync::Arc};

mod curve;
pub use curve::Curve;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Object(usize),
    Camera,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Path {
    pub points: Vec<Vec3>,
    #[serde(default)]
    pub closed: bool,
    #[serde(default = "first_frame")]
    pub start: u32,
    pub duration: u32,
    #[serde(default)]
    pub ease: bool,
    #[serde(default)]
    pub orient: bool,
    #[serde(default)]
    pub bank: f32,
    #[serde(default)]
    pub target: Vec3,
}

fn first_frame() -> u32 {
    1
}

impl Path {
    pub fn load(file: &std::path::Path) -> Result<Self, String> {
        crate::files::load_recipe(file)
    }

    /// Copy the selected object's unmodified centerline at this frame.
    /// Nonuniform scaling changes the knot intervals on a centripetal spline.
    pub fn from_sweep(scene: &Scene, index: usize) -> Result<Self, String> {
        let object = scene.objects.get(index).ok_or("Select a curve")?;
        let sweep = object.sweep.as_deref().ok_or("Choose an editable sweep")?;
        let scale = object.transform.scale;
        if scale.max_element() - scale.min_element() > scale.max_element() * 1e-5 {
            return Err("Use uniform scale on the sweep to copy its path accurately".into());
        }
        let matrix = object.matrix();
        let path = Self {
            points: sweep
                .points
                .iter()
                .map(|&p| matrix.transform_point3(p))
                .collect(),
            closed: sweep.closed,
            start: 1,
            duration: (scene.end - u32::from(!sweep.closed))
                .clamp(if sweep.closed { 3 } else { 1 }, 4096),
            ease: false,
            orient: true,
            bank: 0.,
            target: scene.camera.target,
        };
        path.validate()?;
        Ok(path)
    }

    pub fn validate(&self) -> Result<(), String> {
        let shortest = if self.closed { 3 } else { 1 };
        if !(shortest..=4096).contains(&self.duration)
            || !(1..=100000 - self.duration).contains(&self.start)
        {
            return Err(format!(
                "Use {shortest}–4096 intervals and keep the last key within frames 1–100000"
            ));
        }
        if !(-360.0..=360.0).contains(&self.bank)
            || !self.target.is_finite()
            || self.target.abs().max_element() > 1e6
        {
            return Err("Use a bank within ±360° and a target within ±1,000,000".into());
        }
        let min = if self.closed { 3 } else { 2 };
        if !(min..=64).contains(&self.points.len())
            || self
                .points
                .iter()
                .any(|p| !p.is_finite() || p.abs().max_element() > 1e6)
            || self.points.windows(2).any(|p| p[0] == p[1])
            || self.closed && self.points.first() == self.points.last()
        {
            return Err(format!(
                "Use {min}–64 points within ±1,000,000 with no adjacent duplicates"
            ));
        }
        Ok(())
    }

    pub fn progress(&self, t: f32) -> f32 {
        if self.ease { t * t * (3. - 2. * t) } else { t }
    }

    fn camera_key(&self, eye: Vec3, fov: f32, previous: Option<Camera>) -> Result<Camera, String> {
        let offset = eye - self.target;
        let distance = offset.length();
        let horizontal = offset.x.hypot(offset.z);
        if !(0.05..=4000.).contains(&distance) || horizontal < distance * 1e-5 {
            return Err(
                "Keep the camera 0.05–4000 units from its target and away from the vertical axis"
                    .into(),
            );
        }
        let mut yaw = offset.x.atan2(offset.z);
        if let Some(prev) = previous {
            yaw += ((prev.yaw - yaw) / TAU).round() * TAU;
            if (yaw - prev.yaw).abs() >= 179f32.to_radians() {
                return Err("Camera turns nearly 180° in one frame. Move the path away from the target axis or increase duration".into());
            }
        }
        Ok(Camera {
            target: self.target,
            yaw,
            pitch: offset.y.atan2(horizontal),
            distance,
            fov,
        })
    }
}

impl Scene {
    pub fn has_flight(&self) -> bool {
        self.camera_flight.is_some() || self.objects.iter().any(|o| o.flight.is_some())
    }
}

pub fn apply(scene: &mut Scene, target: Target, path: &Path) -> Result<(), String> {
    path.validate()?;
    let curve = Curve::new(&path.points, path.closed)?;
    let sample = |step: u32| curve.sample(path.progress(step as f32 / path.duration as f32));
    let mut next = scene.clone();
    let last = path.start + path.duration;
    next.end = next.end.max(last - u32::from(path.closed));
    let recipe = Arc::new(path.clone());
    match target {
        Target::Object(i) => {
            let object = next
                .objects
                .get_mut(i)
                .ok_or("Select an object for the path")?;
            if !object.body.accepts_path() {
                return Err(
                    "Disable rigid physics or choose Animated before applying a path".into(),
                );
            }
            let base = object.transform;
            object.keys = Default::default();
            object.timing = Default::default();
            object.shutter_cuts = Default::default();
            object.interpolation = Interpolation::Linear;
            object.flight = Some(recipe);
            let bank = Quat::from_rotation_z(path.bank.to_radians());
            let mut previous = base.rotation;
            for step in 0..=path.duration {
                let (position, frame) = sample(step);
                let rotation = if !path.orient {
                    base.rotation
                } else {
                    let (z, y, x) = (frame * bank).to_euler(EulerRot::ZYX);
                    let angles = Vec3::new(x, y, z) * 1f32.to_degrees();
                    if step == 0 {
                        angles
                    } else {
                        // Even the closing pose can need the alternate Euler branch.
                        continuous_angles(angles, previous)
                    }
                };
                previous = rotation;
                object.keys.insert(
                    path.start + step,
                    Transform {
                        position,
                        rotation,
                        ..base
                    },
                );
            }
            object.transform = object.at(next.frame);
        }
        Target::Camera => {
            next.camera_keys.clear();
            next.camera_timing = Default::default();
            next.camera_shutter_cuts = Default::default();
            next.camera_curve = Interpolation::Linear;
            next.camera_flight = Some(recipe);
            let mut previous = None;
            for step in 0..=path.duration {
                let key = path
                    .camera_key(sample(step).0, scene.camera.fov, previous)
                    .map_err(|e| format!("Frame {}: {e}", path.start + step))?;
                next.camera_keys.insert(path.start + step, key);
                previous = Some(key);
            }
            next.camera = next.camera_at(next.frame);
        }
    }
    next.validate()?;
    *scene = next;
    Ok(())
}
