//! Connected, object-local bones. Each rest offset runs from the parent's tip
//! to this bone's tip. Local rotations are in the same ZYX convention as objects.
use crate::mesh::{MAX_VERTICES, Mesh};
use crate::scene::{ShutterCuts, continuous_angles, same_degrees};
use glam::{EulerRot, Quat, Vec3};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};

mod inspector;
mod lamp;
pub use lamp::lotus;
#[cfg(test)]
mod tests;

const BONES: usize = 4;
const REST: Pose = [Vec3::ZERO; BONES];
type Pose = [Vec3; BONES];
type Weights = [f32; BONES];

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct Bone {
    parent: Option<usize>,
    offset: Vec3,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Rig {
    root: Vec3,
    bones: [Bone; BONES],
    pose: Pose,
    // History snapshots share the two large buffers until an edit.
    keys: Arc<BTreeMap<u32, Pose>>,
    #[serde(default, skip_serializing_if = "ShutterCuts::is_empty")]
    pub shutter_cuts: ShutterCuts,
    weights: Arc<Vec<Weights>>,
}

#[derive(Clone, Copy, Default)]
struct Joint {
    head: Vec3,
    tail: Vec3,
    rotation: Quat,
}

fn bounds(mesh: &Mesh) -> (Vec3, Vec3) {
    mesh.positions.iter().fold(
        (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
        |(lo, hi), &p| (lo.min(p), hi.max(p)),
    )
}

fn valid_position(v: Vec3) -> bool {
    v.is_finite() && v.abs().max_element() <= 1e6
}

fn valid_pose(pose: &Pose) -> bool {
    pose.iter()
        .all(|r| r.is_finite() && r.abs().max_element() <= 1e7)
}

fn rotation(degrees: Vec3) -> Quat {
    let r = degrees.map(f32::to_radians);
    Quat::from_euler(EulerRot::ZYX, r.z, r.y, r.x)
}

fn nearest_degrees(q: Quat, previous: Vec3) -> Vec3 {
    let (z, y, x) = q.normalize().to_euler(EulerRot::ZYX);
    let r = Vec3::new(x, y, z).map(f32::to_degrees);
    continuous_angles(r, previous)
}

impl Rig {
    /// glTF describes joint centers, but leaves have no explicit tail.
    /// Extend the incoming segment for the editor handle. This length
    /// does not enter skinning unless the user adds a child or reweights.
    pub fn from_bind(
        centers: [Vec3; 4],
        parents: [Option<usize>; 4],
        weights: Vec<[f32; 4]>,
    ) -> Result<Self, String> {
        let mut bones = [Bone::default(); 4];
        for (i, &parent) in parents.iter().enumerate() {
            if parent.map_or(i != 0, |p| p >= i) {
                return Err("Expected four joints in parent-first order".into());
            }
            bones[i].parent = parent;
            if let Some(p) = parent {
                let offset = centers[i] - centers[p];
                if offset.length() < 1e-6
                    || (bones[p].offset != Vec3::ZERO && !bones[p].offset.abs_diff_eq(offset, 1e-5))
                {
                    return Err("Expected connected bones with shared parent tips".into());
                }
                bones[p].offset = offset;
            }
        }
        for i in 1..4 {
            if bones[i].offset == Vec3::ZERO {
                bones[i].offset = bones[bones[i].parent.unwrap()].offset;
            }
        }
        let n = weights.len();
        let rig = Self {
            root: centers[0],
            bones,
            weights: Arc::new(weights),
            ..Default::default()
        };
        rig.validate(n)?;
        Ok(rig)
    }
    pub fn import_pose(&mut self, rotations: [Quat; 4], frame: Option<u32>) {
        let prior = self.keys.last_key_value().map_or(self.pose, |(_, v)| *v);
        let pose = std::array::from_fn(|i| nearest_degrees(rotations[i], prior[i]));
        if let Some(frame) = frame {
            Arc::make_mut(&mut self.keys).insert(frame, pose);
        } else {
            self.pose = pose;
        }
    }
    pub fn influences(&self) -> &[[f32; 4]] {
        &self.weights
    }
    pub fn joints(&self) -> [(Option<usize>, Vec3, Vec3); 4] {
        let rest = self.fk(REST);
        std::array::from_fn(|i| {
            let parent = self.bones[i].parent;
            (
                parent,
                rest[i].head,
                parent.map_or(self.root, |p| self.bones[p].offset),
            )
        })
    }
    pub fn orientations(&self, frame: u32) -> [Quat; 4] {
        self.sample(frame).map(rotation)
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        let mut total = self.shutter_cuts.history_bytes(seen);
        if seen.insert(Arc::as_ptr(&self.weights).cast()) {
            total += self.weights.len() * size_of::<Weights>();
        }
        if seen.insert(Arc::as_ptr(&self.keys).cast()) {
            total += self.keys.len() * (size_of::<Pose>() + 16);
        }
        total
    }
    pub fn frames(&self) -> impl Iterator<Item = u32> + '_ {
        self.keys.keys().copied()
    }
    pub fn key(&mut self, frame: u32, insert: bool) {
        let pose = self.sample(frame);
        if insert {
            Arc::make_mut(&mut self.keys).insert(frame, pose);
        } else if Arc::make_mut(&mut self.keys).remove(&frame).is_some() {
            self.shutter_cuts.remove(frame);
            if self.keys.is_empty() {
                self.pose = pose;
            }
        }
    }
    pub fn move_key(&mut self, from: u32, to: u32) -> Result<(), String> {
        if self.keys.contains_key(&to) {
            return Err(format!("Frame {to} already has a pose"));
        }
        let keys = Arc::make_mut(&mut self.keys);
        let value = keys.remove(&from).ok_or("The original pose is missing")?;
        keys.insert(to, value);
        self.shutter_cuts.move_key(from, to);
        Ok(())
    }
    pub fn bind(mesh: &Mesh) -> Result<Self, String> {
        mesh.validate()?;
        let (lo, hi) = bounds(mesh);
        if !valid_position(lo) || !valid_position(hi) {
            return Err("Mesh is outside the rig coordinate range".into());
        }
        let size = hi - lo;
        let axis = if size.y == size.max_element() {
            Vec3::Y
        } else if size.x >= size.z {
            Vec3::X
        } else {
            Vec3::Z
        };
        let span = axis * size;
        let mut rig = Self {
            root: lo + (size - span) * 0.5,
            bones: std::array::from_fn(|i| Bone {
                parent: i.checked_sub(1),
                offset: span / BONES as f32,
            }),
            ..Self::default()
        };
        if !rig.valid_skeleton() {
            return Err("Mesh is too small for a four-bone rig".into());
        }
        rig.reweight(mesh);
        rig.validate(mesh.positions.len())?;
        Ok(rig)
    }

    fn valid_skeleton(&self) -> bool {
        valid_position(self.root)
            && self.bones.iter().enumerate().all(|(i, b)| {
                // Topological order keeps FK iterative and excludes cycles.
                b.parent.map_or(i == 0, |p| p < i)
                    && valid_position(b.offset)
                    && b.offset.length() >= 1e-6
            })
    }

    pub fn validate(&self, vertex_count: usize) -> Result<(), String> {
        self.shutter_cuts.validate(&self.keys)?;
        if !self.valid_skeleton() || !valid_pose(&self.pose) {
            return Err("Invalid bone parent, rest geometry or pose".into());
        }
        if self
            .keys
            .iter()
            .any(|(f, pose)| !(1..=100_000).contains(f) || !valid_pose(pose))
        {
            return Err("Invalid rig keyframe or rotation".into());
        }
        if !(3..=MAX_VERTICES).contains(&vertex_count) || self.weights.len() != vertex_count {
            return Err("Rig weights do not match the mesh vertices".into());
        }
        if self.weights.iter().any(|row| {
            row.iter().any(|w| !(0.0..=1.0).contains(w))
                || (row.iter().sum::<f32>() - 1.).abs() > 1e-5
        }) {
            return Err("Bone weights must be nonnegative and sum to one".into());
        }
        Ok(())
    }

    fn sample(&self, frame: u32) -> Pose {
        match (
            self.keys.range(..=frame).next_back(),
            self.keys.range(frame..).next(),
        ) {
            (Some((&a, start)), Some((&b, end))) if a != b => {
                if self.shutter_cuts.contains(b) {
                    return *start;
                }
                // Linear degree tracks retain deliberate full turns, like object keys.
                let t = (frame - a) as f32 / (b - a) as f32;
                std::array::from_fn(|i| start[i].lerp(end[i], t))
            }
            (Some((_, pose)), _) | (_, Some((_, pose))) => *pose,
            _ => self.pose,
        }
    }

    fn fk(&self, pose: Pose) -> [Joint; BONES] {
        let mut joints = [Joint::default(); BONES];
        for (i, bone) in self.bones.iter().enumerate() {
            let (head, parent) = match bone.parent {
                Some(p) => (joints[p].tail, joints[p].rotation),
                None => (self.root, Quat::IDENTITY),
            };
            let rotation = (parent * rotation(pose[i])).normalize();
            joints[i] = Joint {
                head,
                tail: head + rotation * bone.offset,
                rotation,
            };
        }
        joints
    }

    pub fn segments(&self, frame: u32) -> Vec<(Vec3, Vec3)> {
        let pose = self.sample(frame);
        if !self.valid_skeleton() || !valid_pose(&pose) {
            return Vec::new();
        }
        self.fk(pose)
            .into_iter()
            .map(|j| (j.head, j.tail))
            .collect()
    }

    // Generalize the two-link knee construction in motion.rs to any connected
    // pair. Clamp the target to the reachable shell, keeping both lengths fixed.
    fn solve_ik(&self, pose: &mut Pose, tip: usize, target: Vec3, pole: Vec3) {
        let Some(upper) = self.bones[tip].parent else {
            return;
        };
        let joints = self.fk(*pose);
        let start = joints[upper].head;
        let delta = target - start;
        let axis =
            delta.normalize_or(joints[upper].rotation * self.bones[upper].offset.normalize());
        let bend = pole
            .reject_from_normalized(axis)
            .normalize_or(axis.any_orthonormal_vector());
        let a = self.bones[upper].offset.length();
        let b = self.bones[tip].offset.length();
        let d = delta.length().clamp((a - b).abs(), a + b);
        let along = if d == 0. {
            0.
        } else {
            (0.5 * (d + (a - b) * (a + b) / d)).clamp(-a, a)
        };
        let elbow = axis * along + bend * ((a - along) * (a + along)).sqrt();
        let mut parent = self.bones[upper]
            .parent
            .map_or(Quat::IDENTITY, |p| joints[p].rotation);
        for (i, direction) in [(upper, elbow), (tip, axis * d - elbow)] {
            let old = joints[i].rotation;
            let from = old * self.bones[i].offset.normalize();
            let new = Quat::from_rotation_arc(from, direction.normalize_or(from)) * old;
            pose[i] = nearest_degrees(parent.inverse() * new, pose[i]);
            parent = new;
        }
    }

    fn reweight(&mut self, mesh: &Mesh) {
        let rest = self.fk(REST);
        let radius = self.bones.iter().map(|b| b.offset.length()).sum::<f32>() / (4 * BONES) as f32;
        let weights = mesh
            .positions
            .iter()
            .map(|&p| {
                let distances = std::array::from_fn::<_, BONES, _>(|i| {
                    let v = self.bones[i].offset;
                    let t = ((p - rest[i].head).dot(v) / v.length_squared()).clamp(0., 1.);
                    p.distance_squared(rest[i].head + t * v) + radius * radius
                });
                // Scale by the nearest distance before squaring to avoid overflow.
                let nearest = distances.into_iter().fold(f32::INFINITY, f32::min);
                let row = distances.map(|d| (nearest / d).powi(2));
                let sum = row.iter().sum::<f32>();
                row.map(|w| w / sum)
            })
            .collect();
        self.weights = Arc::new(weights);
    }

    pub fn deform(&self, rest: &Mesh, frame: u32) -> Result<Mesh, String> {
        self.deform_between(rest, frame, frame, 0.)
    }
    pub fn exposure_next(&self, frame: u32, seam: bool) -> Option<u32> {
        if self.keys.len() < 2 {
            return None;
        }
        self.shutter_cuts
            .exposure_next(&self.keys, frame, seam, |first, end| {
                first.iter().zip(end).all(|(&a, &b)| same_degrees(a, b))
            })
    }
    pub fn deform_between(
        &self,
        rest: &Mesh,
        frame: u32,
        next: u32,
        fraction: f32,
    ) -> Result<Mesh, String> {
        self.validate(rest.positions.len())?;
        rest.validate()?;
        let mut pose = self.sample(frame);
        if fraction > 0. {
            let mut end = self.sample(next);
            for i in 0..BONES {
                if next == 1 {
                    end[i] = continuous_angles(end[i], pose[i]);
                }
                pose[i] = pose[i].lerp(end[i], fraction);
            }
        }
        if pose == REST {
            return Ok(rest.clone());
        }
        let bind = self.fk(REST);
        let posed = self.fk(pose);
        let mut mesh = rest.clone();
        for (p, row) in mesh.positions.iter_mut().zip(self.weights.iter()) {
            // Inverse bind is translation by -head because rest axes are object axes.
            let mut result = Vec3::ZERO;
            for (i, &w) in row.iter().enumerate() {
                let joint = posed[i];
                result += w * (joint.head + joint.rotation * (*p - bind[i].head));
            }
            *p = result;
        }
        mesh.validate()?;
        Ok(mesh)
    }
}

#[cfg(test)]
mod exposure_tests {
    use super::*;

    #[test]
    fn preserve_closing_turns_only_when_every_bone_returns() {
        let mut rig = Rig::bind(&Mesh::cube()).unwrap();
        let keys = Arc::make_mut(&mut rig.keys);
        keys.insert(1, REST);
        keys.insert(2, [Vec3::Z * 90.; BONES]);
        let mut end = REST;
        end[0].x = 720.;
        end[2].z = -360.;
        keys.insert(3, end);
        assert_eq!(rig.exposure_next(2, true), Some(3));
        end[3].y = 1.;
        Arc::make_mut(&mut rig.keys).insert(3, end);
        assert_eq!(rig.exposure_next(2, true), Some(1));
        assert_eq!(rig.exposure_next(2, false), Some(3));
    }
}
