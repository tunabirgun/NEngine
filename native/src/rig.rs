//! Connected, object-local bones. Each rest offset runs from the parent's tip
//! to this bone's tip. Local rotations are in the same ZYX convention as objects.
use crate::mesh::{MAX_VERTICES, Mesh};
use crate::scene::{ShutterCuts, continuous_angles, same_degrees};
use glam::{EulerRot, Quat, Vec3};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};

mod inspector;
mod lamp;
mod skin;
pub use lamp::lotus;
#[cfg(test)]
mod tests;

pub const MAX_BONES: usize = 64;
type Pose = Vec<Vec3>;
type Weights = [f32; 4];
type Indices = [u8; 4];

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct Bone {
    parent: Option<usize>,
    offset: Vec3,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Rig {
    root: Vec3,
    bones: Vec<Bone>,
    pose: Pose,
    // History snapshots share tracks and skin buffers until an edit.
    keys: Arc<BTreeMap<u32, Pose>>,
    #[serde(default, skip_serializing_if = "ShutterCuts::is_empty")]
    pub shutter_cuts: ShutterCuts,
    weights: Arc<Vec<Weights>>,
    // Up to four bones use the original dense layout, with zero padding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    indices: Option<Arc<Vec<Indices>>>,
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

fn valid_pose(pose: &[Vec3]) -> bool {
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
    pub fn len(&self) -> usize {
        self.bones.len()
    }

    pub fn extended(&self) -> bool {
        self.len() != 4 || self.indices.is_some()
    }

    fn rest_pose(&self) -> Pose {
        vec![Vec3::ZERO; self.len()]
    }

    pub fn from_bind(
        centers: [Vec3; 4],
        parents: [Option<usize>; 4],
        weights: Vec<Weights>,
    ) -> Result<Self, String> {
        let rig = Self {
            weights: Arc::new(weights),
            ..Self::skeleton(centers.to_vec(), parents.to_vec())?
        };
        rig.validate(rig.weights.len())?;
        Ok(rig)
    }

    pub fn from_skin(
        centers: Vec<Vec3>,
        parents: Vec<Option<usize>>,
        weights: Vec<Weights>,
        indices: Vec<Indices>,
    ) -> Result<Self, String> {
        let mut rig = Self::skeleton(centers, parents)?;
        rig.import_weights(weights, indices)?;
        rig.validate(rig.weights.len())?;
        Ok(rig)
    }

    /// glTF describes joint centers, but leaves have no explicit tail.
    /// Extend the incoming segment for the editor handle. This length
    /// does not enter skinning unless the user adds a child or reweights.
    fn skeleton(centers: Vec<Vec3>, parents: Vec<Option<usize>>) -> Result<Self, String> {
        let count = centers.len();
        if !(1..=MAX_BONES).contains(&count) || parents.len() != count {
            return Err(format!(
                "Expected 1–{MAX_BONES} joint centers and matching parents"
            ));
        }
        let mut bones = vec![Bone::default(); count];
        for (i, &parent) in parents.iter().enumerate() {
            if parent.map_or(i != 0, |p| p >= i) {
                return Err("Expected a single root and joints in parent-first order".into());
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
        if count == 1 {
            bones[0].offset = Vec3::Y;
        }
        for i in 1..count {
            if bones[i].offset == Vec3::ZERO {
                bones[i].offset = bones[bones[i].parent.unwrap()].offset;
            }
        }
        Ok(Self {
            root: centers[0],
            bones,
            pose: vec![Vec3::ZERO; count],
            ..Default::default()
        })
    }
    pub fn import_pose(&mut self, rotations: impl AsRef<[Quat]>, frame: Option<u32>) {
        let rotations = rotations.as_ref();
        let prior = self.keys.last_key_value().map_or(&self.pose, |(_, v)| v);
        if rotations.len() != self.len()
            || prior.len() != self.len()
            || rotations
                .iter()
                .any(|q| !q.is_finite() || q.length_squared() < 1e-12)
        {
            return;
        }
        let pose = rotations
            .iter()
            .zip(prior)
            .map(|(&q, &r)| nearest_degrees(q, r))
            .collect();
        if let Some(frame) = frame {
            Arc::make_mut(&mut self.keys).insert(frame, pose);
        } else {
            self.pose = pose;
        }
    }
    pub fn influences(&self) -> &[[f32; 4]] {
        &self.weights
    }
    pub fn joints(&self) -> Vec<(Option<usize>, Vec3, Vec3)> {
        let rest = self.fk(&self.rest_pose());
        (0..self.len())
            .map(|i| {
                let parent = self.bones[i].parent;
                (
                    parent,
                    rest[i].head,
                    parent.map_or(self.root, |p| self.bones[p].offset),
                )
            })
            .collect()
    }
    pub fn orientations(&self, frame: u32) -> Vec<Quat> {
        self.sample(frame).into_iter().map(rotation).collect()
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        let mut total = self.shutter_cuts.history_bytes(seen)
            + self.bones.capacity() * size_of::<Bone>()
            + self.pose.capacity() * size_of::<Vec3>();
        if seen.insert(Arc::as_ptr(&self.weights).cast()) {
            total += self.weights.len() * size_of::<Weights>();
        }
        if let Some(ids) = &self.indices
            && seen.insert(Arc::as_ptr(ids).cast())
        {
            total += ids.len() * size_of::<Indices>();
        }
        if seen.insert(Arc::as_ptr(&self.keys).cast()) {
            total += self.keys.len() * (size_of::<Pose>() + 16 + self.len() * size_of::<Vec3>());
        }
        total
    }
    pub fn frames(&self) -> impl ExactSizeIterator<Item = u32> + '_ {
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
        Self::bind_count(mesh, 4)
    }

    pub fn bind_count(mesh: &Mesh, count: usize) -> Result<Self, String> {
        if !(1..=MAX_BONES).contains(&count) {
            return Err(format!("Use 1–{MAX_BONES} bones"));
        }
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
            bones: (0..count)
                .map(|i| Bone {
                    parent: i.checked_sub(1),
                    offset: span / count as f32,
                })
                .collect(),
            pose: vec![Vec3::ZERO; count],
            ..Self::default()
        };
        if !rig.valid_skeleton() {
            return Err("Mesh dimensions are outside the range for this bone count".into());
        }
        rig.reweight(mesh);
        rig.validate(mesh.positions.len())?;
        Ok(rig)
    }

    fn valid_skeleton(&self) -> bool {
        (1..=MAX_BONES).contains(&self.len())
            && valid_position(self.root)
            && self.bones.iter().enumerate().all(|(i, b)| {
                // Topological order keeps FK iterative and excludes cycles.
                b.parent.map_or(i == 0, |p| p < i)
                    && valid_position(b.offset)
                    && b.offset.length() >= 1e-6
            })
    }

    pub fn validate(&self, vertex_count: usize) -> Result<(), String> {
        self.shutter_cuts.validate(&self.keys)?;
        if !self.valid_skeleton() || self.pose.len() != self.len() || !valid_pose(&self.pose) {
            return Err("Invalid bone parent, rest geometry or pose".into());
        }
        if self.keys.iter().any(|(f, pose)| {
            !(1..=100_000).contains(f) || pose.len() != self.len() || !valid_pose(pose)
        }) {
            return Err("Invalid rig keyframe or rotation".into());
        }
        if !(3..=MAX_VERTICES).contains(&vertex_count) || self.weights.len() != vertex_count {
            return Err("Rig weights do not match the mesh vertices".into());
        }
        self.validate_skin()
    }

    fn sample(&self, frame: u32) -> Pose {
        match (
            self.keys.range(..=frame).next_back(),
            self.keys.range(frame..).next(),
        ) {
            (Some((&a, start)), Some((&b, end))) if a != b => {
                if self.shutter_cuts.contains(b) {
                    return start.clone();
                }
                // Linear degree tracks retain deliberate full turns, like object keys.
                let t = (frame - a) as f32 / (b - a) as f32;
                start.iter().zip(end).map(|(&a, &b)| a.lerp(b, t)).collect()
            }
            (Some((_, pose)), _) | (_, Some((_, pose))) => pose.clone(),
            _ => self.pose.clone(),
        }
    }

    fn fk(&self, pose: &[Vec3]) -> Vec<Joint> {
        let mut joints = vec![Joint::default(); self.len()];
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
        if !self.valid_skeleton() || pose.len() != self.len() || !valid_pose(&pose) {
            return Vec::new();
        }
        self.fk(&pose)
            .into_iter()
            .map(|j| (j.head, j.tail))
            .collect()
    }

    // Generalize the two-link knee construction in motion.rs to any connected
    // pair. Clamp the target to the reachable shell, keeping both lengths fixed.
    fn solve_ik(&self, pose: &mut Pose, tip: usize, target: Vec3, pole: Vec3) {
        let Some(upper) = self.bones.get(tip).and_then(|b| b.parent) else {
            return;
        };
        let joints = self.fk(pose);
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

    /// Add a connected handle without changing deformation at any frame.
    pub fn add_child(&mut self, parent: usize) -> Result<usize, String> {
        let index = self.len();
        if index >= MAX_BONES || parent >= index {
            return Err(format!(
                "Choose an existing parent and use at most {MAX_BONES} bones"
            ));
        }
        let mut offset = self.bones[parent].offset;
        let siblings = self
            .bones
            .iter()
            .filter(|b| b.parent == Some(parent))
            .count();
        if siblings != 0 {
            // Open a new branch away from the existing continuation.
            let axis = offset.normalize().any_orthonormal_vector();
            offset = Quat::from_axis_angle(axis, siblings as f32 * 1.2) * offset;
            if !valid_position(offset) {
                return Err("New branch exceeds the rig coordinate range".into());
            }
        }
        if index == 4 {
            self.indices = Some(Arc::new(vec![[0, 1, 2, 3]; self.weights.len()]));
        }
        self.bones.push(Bone {
            parent: Some(parent),
            offset,
        });
        self.pose.push(Vec3::ZERO);
        for pose in Arc::make_mut(&mut self.keys).values_mut() {
            pose.push(Vec3::ZERO);
        }
        Ok(index)
    }

    pub fn remove_leaf(&mut self, index: usize) -> Result<(), String> {
        let parent = self
            .bones
            .get(index)
            .and_then(|b| b.parent)
            .ok_or("Choose a non-root bone to remove")?;
        if self.bones.iter().any(|b| b.parent == Some(index)) {
            return Err("Remove the children of this bone first".into());
        }
        self.transfer_weights(index, parent);
        self.bones.remove(index);
        for bone in &mut self.bones[index..] {
            if let Some(p) = &mut bone.parent
                && *p > index
            {
                *p -= 1;
            }
        }
        self.pose.remove(index);
        for pose in Arc::make_mut(&mut self.keys).values_mut() {
            pose.remove(index);
        }
        Ok(())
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
            for i in 0..self.len() {
                if next == 1 {
                    end[i] = continuous_angles(end[i], pose[i]);
                }
                pose[i] = pose[i].lerp(end[i], fraction);
            }
        }
        if pose.iter().all(|&v| v == Vec3::ZERO) {
            return Ok(rest.clone());
        }
        let bind = self.fk(&self.rest_pose());
        let posed = self.fk(&pose);
        let mut mesh = rest.clone();
        for (v, (p, row)) in mesh
            .positions
            .iter_mut()
            .zip(self.weights.iter())
            .enumerate()
        {
            // Inverse bind is translation by -head because rest axes are object axes.
            let mut result = Vec3::ZERO;
            for (id, &w) in self.indices(v).into_iter().zip(row) {
                if w == 0. {
                    continue;
                }
                let i = id as usize;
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
        keys.insert(1, vec![Vec3::ZERO; 4]);
        keys.insert(2, vec![Vec3::Z * 90.; 4]);
        let mut end = vec![Vec3::ZERO; 4];
        end[0].x = 720.;
        end[2].z = -360.;
        keys.insert(3, end.clone());
        assert_eq!(rig.exposure_next(2, true), Some(3));
        end[3].y = 1.;
        Arc::make_mut(&mut rig.keys).insert(3, end);
        assert_eq!(rig.exposure_next(2, true), Some(1));
        assert_eq!(rig.exposure_next(2, false), Some(3));
    }
}
