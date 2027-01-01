//! Session-local, copy-on-write vertex protection and mesh-space sculpt strokes.
use crate::mesh::{Brush, Mesh};
use glam::Vec3;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Weak},
};

#[derive(Clone)]
struct Mask {
    source: Weak<Mesh>,
    values: Arc<Vec<u8>>,
    count: usize,
}

impl Mask {
    fn matches(&self, mesh: &Arc<Mesh>) -> bool {
        self.source.as_ptr() == Arc::as_ptr(mesh) && self.values.len() == mesh.positions.len()
    }
    fn new(mesh: &Arc<Mesh>) -> Self {
        Self {
            source: Arc::downgrade(mesh),
            values: Arc::new(vec![0; mesh.positions.len()]),
            count: 0,
        }
    }
    fn paint(&mut self, mesh: &Mesh, stroke: &Stroke) -> bool {
        let mut changed = false;
        let values = Arc::make_mut(&mut self.values);
        for (&p, value) in mesh.positions.iter().zip(values) {
            let weight = stroke.influence(p);
            let amount = (stroke.strength.clamp(-1., 1.) * weight * 255.).round() as i16;
            let next = (i16::from(*value) + amount).clamp(0, 255) as u8;
            if next != *value {
                self.count += usize::from(*value == 0);
                self.count -= usize::from(next == 0);
                *value = next;
                changed = true;
            }
        }
        changed
    }
}

/// Index and mesh identity both matter. A duplicate may share its source mesh,
/// while a modifier can replace a mesh without changing the vertex count.
#[derive(Clone, Default)]
pub struct Masks(Arc<HashMap<usize, Mask>>);
impl Masks {
    pub fn weights(&self, id: usize, mesh: &Arc<Mesh>) -> Option<&[u8]> {
        self.0
            .get(&id)
            .filter(|m| m.count > 0 && m.matches(mesh))
            .map(|m| m.values.as_slice())
    }

    pub fn replace_weights(&mut self, id: usize, mesh: &Arc<Mesh>, values: Vec<u8>) {
        debug_assert_eq!(values.len(), mesh.positions.len());
        let count = values.iter().filter(|&&v| v != 0).count();
        if count == 0 {
            self.clear(id);
        } else {
            Arc::make_mut(&mut self.0).insert(
                id,
                Mask {
                    source: Arc::downgrade(mesh),
                    values: Arc::new(values),
                    count,
                },
            );
        }
    }

    /// Compact the remaining masks once after removing a sorted set of objects.
    pub fn remove_many(&mut self, removed: &[usize]) {
        let shifted = Arc::make_mut(&mut self.0)
            .drain()
            .filter_map(|(i, m)| removed.binary_search(&i).err().map(|n| (i - n, m)))
            .collect();
        self.0 = Arc::new(shifted);
    }

    pub fn history_bytes(&self, seen: &mut HashSet<*const ()>) -> usize {
        if !seen.insert(Arc::as_ptr(&self.0).cast()) {
            return 0;
        }
        self.0.capacity() * size_of::<(usize, Mask)>()
            + self
                .0
                .values()
                .filter(|mask| seen.insert(Arc::as_ptr(&mask.values).cast()))
                .map(|mask| mask.values.capacity())
                .sum::<usize>()
    }

    fn get(&self, id: usize, mesh: &Arc<Mesh>) -> Option<&Mask> {
        self.0.get(&id).filter(|m| m.matches(mesh))
    }

    pub fn count(&self, id: usize, mesh: &Arc<Mesh>) -> usize {
        self.get(id, mesh).map_or(0, |m| m.count)
    }

    pub fn points<'a>(
        &'a self,
        id: usize,
        mesh: &'a Arc<Mesh>,
    ) -> impl Iterator<Item = (Vec3, f32)> + 'a {
        self.get(id, mesh).into_iter().flat_map(|mask| {
            mesh.positions
                .iter()
                .zip(mask.values.iter())
                .filter(|&(_, value)| *value > 0)
                .step_by(mask.count.div_ceil(8192).max(1))
                .map(|(&p, &v)| (p, f32::from(v) / 255.))
        })
    }

    pub fn clear(&mut self, id: usize) -> bool {
        self.0.contains_key(&id) && Arc::make_mut(&mut self.0).remove(&id).is_some()
    }

    fn editing(&mut self, id: usize, mesh: &Arc<Mesh>) -> &mut Mask {
        let map = Arc::make_mut(&mut self.0);
        let mask = map.entry(id).or_insert_with(|| Mask::new(mesh));
        if !mask.matches(mesh) {
            *mask = Mask::new(mesh);
        }
        mask
    }
    pub fn invert(&mut self, id: usize, mesh: &Arc<Mesh>) {
        let mask = self.editing(id, mesh);
        mask.count = 0;
        for v in Arc::make_mut(&mut mask.values) {
            *v = 255 - *v;
            mask.count += usize::from(*v != 0);
        }
        if mask.count == 0 {
            self.clear(id);
        }
    }

    // Arc::make_mut invalidates weak pointers even if a rejected edit restores
    // the old coordinates. Only index-preserving edits keep the rebound mask.
    pub fn edit_mesh<T>(
        &mut self,
        id: usize,
        mesh: &mut Arc<Mesh>,
        edit: impl FnOnce(&mut Mesh, &[u8]) -> T,
    ) -> T {
        let mask = self.get(id, mesh);
        let result = edit(
            Arc::make_mut(mesh),
            mask.map_or(&[][..], |m| m.values.as_slice()),
        );
        if mask.is_some() {
            Arc::make_mut(&mut self.0).get_mut(&id).unwrap().source = Arc::downgrade(mesh);
        }
        result
    }
    pub fn dab(&mut self, id: usize, mesh: &mut Arc<Mesh>, stroke: &Stroke) -> bool {
        if !stroke.valid() {
            return false;
        }
        if stroke.brush == Brush::Mask {
            if stroke.strength < 0. && self.get(id, mesh).is_none() {
                return false;
            }
            let mask = self.editing(id, mesh);
            let changed = mask.paint(mesh, stroke);
            if mask.count == 0 {
                self.clear(id);
            }
            changed
        } else {
            self.edit_mesh(id, mesh, |m, weights| stroke.deform(m, weights))
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Tip {
    center: Vec3,
    direction: Vec3,
}

pub struct Stroke {
    tips: [Tip; 8],
    symmetry: [bool; 3],
    count: usize,
    radius: f32,
    strength: f32,
    brush: Brush,
}

impl Stroke {
    pub fn new(
        center: Vec3,
        vector: Vec3,
        radius: f32,
        strength: f32,
        brush: Brush,
        symmetry: [bool; 3],
    ) -> Self {
        let mut tips = [Tip::default(); 8];
        tips[0] = Tip {
            center,
            direction: if brush == Brush::Grab || !vector.is_finite() {
                vector
            } else {
                vector.normalize_or_zero()
            },
        };
        let mut count = 1;
        for (axis, mirror) in symmetry.into_iter().enumerate() {
            if mirror {
                for i in 0..count {
                    let mut tip = tips[i];
                    tip.center[axis] *= -1.;
                    tip.direction[axis] *= -1.;
                    tips[count + i] = tip;
                }
                count *= 2;
            }
        }
        Self {
            tips,
            symmetry,
            count,
            radius,
            strength,
            brush,
        }
    }
    fn valid(&self) -> bool {
        self.radius.is_finite()
            && self.radius > 0.
            && self.strength.is_finite()
            && self.strength != 0.
            && self.tips[0].center.is_finite()
            && self.tips[0].direction.is_finite()
    }
    fn weight(&self, delta: Vec3) -> f32 {
        let t = delta.length() / self.radius;
        if t >= 1. {
            return 0.;
        }
        (1. - t).powi(2) * (1. + 2. * t)
    }
    fn influence(&self, p: Vec3) -> f32 {
        self.tips[..self.count]
            .iter()
            .map(|tip| self.weight(tip.center - p))
            .fold(0., f32::max)
    }

    pub fn deform(&self, mesh: &mut Mesh, mask: &[u8]) -> bool {
        if !self.valid()
            || self.brush == Brush::Mask
            || mesh.validate().is_err()
            || (!mask.is_empty() && mask.len() != mesh.positions.len())
        {
            return false;
        }
        let normals = (self.brush == Brush::Inflate).then(|| mesh.normals());
        let mut adjacent = Vec::new();
        if self.brush == Brush::Smooth {
            adjacent.resize(mesh.positions.len(), (Vec3::ZERO, 0u32));
            for &[a, b, c] in &mesh.triangles {
                for (i, j, k) in [(a, b, c), (b, c, a), (c, a, b)] {
                    let (sum, count) = &mut adjacent[i as usize];
                    *sum += mesh.positions[j as usize] + mesh.positions[k as usize];
                    *count += 2;
                }
            }
        }
        let mut next = mesh.positions.clone();
        for (i, p) in next.iter_mut().enumerate() {
            let freedom = 1. - f32::from(mask.get(i).copied().unwrap_or(0)) / 255.;
            if freedom == 0. {
                continue;
            }
            // Mirror every tip against the original geometry, then take a
            // weighted mean capped at the strongest influence on this vertex.
            let mut offset = Vec3::ZERO;
            let mut sum = 0.;
            let mut peak = 0_f32;
            for tip in &self.tips[..self.count] {
                let delta = tip.center - *p;
                let weight = self.weight(delta);
                if weight == 0. {
                    continue;
                }
                let dir = tip.direction;
                let displacement = match self.brush {
                    Brush::Draw | Brush::Grab => dir * self.strength,
                    Brush::Inflate => normals.as_ref().unwrap()[i] * self.strength,
                    Brush::Flatten => dir * dir.dot(delta) * self.strength.abs().min(1.),
                    Brush::Smooth => {
                        let (sum, count) = adjacent[i];
                        if count == 0 {
                            continue;
                        }
                        (sum / count as f32 - *p) * self.strength.abs().min(1.)
                    }
                    Brush::Pinch => (delta - dir * delta.dot(dir)) * self.strength.clamp(-1., 1.),
                    Brush::Mask => unreachable!(),
                };
                sum += weight;
                peak = peak.max(weight);
                offset += weight * displacement;
            }
            if sum > 0. {
                let mut move_by = offset * (peak / sum * freedom);
                for (axis, mirror) in self.symmetry.into_iter().enumerate() {
                    if mirror && p[axis] == 0. {
                        move_by[axis] = 0.;
                    }
                }
                *p += move_by;
            }
        }
        if next == mesh.positions {
            return false;
        }
        let old = std::mem::replace(&mut mesh.positions, next);
        if mesh.validate().is_err() {
            mesh.positions = old;
            return false;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        editor::{Edit, Editor},
        scene::{Hit, Scene},
        topology::Action,
    };

    fn editor() -> Editor {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Board", Mesh::plane(), false);
        ed.brush = Brush::Mask;
        ed.radius = 0.2;
        ed.mark_saved();
        ed
    }

    fn hit(ed: &Editor, vertex: usize) -> Hit {
        Hit {
            index: ed.state.selected.unwrap(),
            point: ed.state.active().unwrap().mesh.positions[vertex],
            normal: Vec3::Y,
            face: 0,
            distance: 1.,
        }
    }

    #[test]
    fn reflected_grab_uses_local_vectors_on_all_eight_corners() {
        let mut mesh = Mesh::cube();
        let original = mesh.clone();
        let stroke = Stroke::new(
            Vec3::ONE,
            Vec3::new(0.1, 0.2, 0.3),
            0.3,
            1.,
            Brush::Grab,
            [true; 3],
        );
        assert!(stroke.deform(&mut mesh, &[]));
        for (&p, &q) in mesh.positions.iter().zip(&original.positions) {
            assert!(p.abs_diff_eq(q * Vec3::new(1.1, 1.2, 1.3), 1e-6));
        }
        let mut board = editor();
        board.state.active_mut().unwrap().transform.scale.x = 2.;
        board.brush = Brush::Grab;
        board.symmetry[0] = true;
        board.dab(hit(&board, 0), false, false, Vec3::X * 0.2, false);
        let p = &board.state.active().unwrap().mesh.positions;
        assert!((p[0].x + 0.9).abs() < 1e-6 && (p[1].x - 0.9).abs() < 1e-6);
    }

    #[test]
    fn mirrored_seam_is_pinned_and_never_receives_double_strength() {
        let mut mesh = Mesh::sphere();
        let stroke = Stroke::new(
            Vec3::Y,
            Vec3::new(1., 0.2, 0.7),
            0.3,
            1.,
            Brush::Grab,
            [true, false, true],
        );
        assert!(stroke.deform(&mut mesh, &[]));
        assert!(
            mesh.positions
                .last()
                .unwrap()
                .abs_diff_eq(Vec3::Y * 1.2, 1e-6)
        );
        let mut ed = editor();
        ed.symmetry = [true, false, true];
        ed.mask_strength = 0.5;
        ed.dab(hit(&ed, 0), false, false, Vec3::ZERO, false);
        assert_eq!(ed.state.mask_count(), 4);
        assert!(
            ed.state
                .mask_points()
                .all(|(_, v)| (v - 128. / 255.).abs() < 1e-6)
        );
    }

    #[test]
    fn pinch_and_expand_move_tangentially() {
        for strength in [0.35, -0.35] {
            let mut mesh = Mesh::plane();
            let stroke = Stroke::new(Vec3::Y, Vec3::Y, 3., strength, Brush::Pinch, [false; 3]);
            assert!(stroke.deform(&mut mesh, &[]));
            for v in &mesh.positions {
                assert_eq!(v.y, 0.);
                assert_eq!(v.x.abs() < 1., strength > 0.);
                assert_eq!(v.z.abs() < 1., strength > 0.);
            }
        }
    }

    #[test]
    fn mask_resists_all_brushes_and_partial_strength_attenuates() {
        for brush in [
            Brush::Grab,
            Brush::Draw,
            Brush::Inflate,
            Brush::Flatten,
            Brush::Smooth,
            Brush::Pinch,
        ] {
            let mut mesh = Mesh::plane();
            let original = mesh.clone();
            let mut unmasked = mesh.clone();
            let stroke = Stroke::new(Vec3::Y, Vec3::Y, 3., 0.1, brush, [false; 3]);
            assert!(stroke.deform(&mut mesh, &[255, 128, 0, 0]));
            assert!(stroke.deform(&mut unmasked, &[]));
            assert_eq!(mesh.positions[0], original.positions[0]);
            assert!(mesh.positions[1].abs_diff_eq(
                original.positions[1].lerp(unmasked.positions[1], 127. / 255.),
                1e-6
            ));
            assert_eq!(mesh.positions[2], unmasked.positions[2]);
        }
    }

    #[test]
    fn protect_erase_invert_and_clear_are_reversible_session_edits() {
        let mut ed = editor();
        let generation = ed.generation;
        let mesh = ed.state.active().unwrap().mesh.clone();
        for v in 0..2 {
            ed.dab(hit(&ed, v), false, false, Vec3::ZERO, true);
        }
        assert_eq!(ed.state.mask_count(), 2);
        assert_eq!(ed.generation, generation);
        ed.undo();
        assert_eq!(ed.state.mask_count(), 0);
        ed.redo();
        ed.dab(hit(&ed, 0), true, false, Vec3::ZERO, false);
        assert_eq!(ed.state.mask_count(), 1);
        ed.invert_mask();
        assert_eq!(ed.state.mask_count(), 3);
        ed.clear_mask();
        assert_eq!(ed.state.mask_count(), 0);
        ed.undo();
        assert_eq!(ed.state.mask_count(), 3);
        assert!(Arc::ptr_eq(&ed.state.active().unwrap().mesh, &mesh));
        assert!(!ed.dirty());
    }

    #[test]
    fn refused_subdivision_keeps_live_mask_selection_and_undo_stack() {
        let mut ed = editor();
        let mesh = Arc::make_mut(&mut ed.state.active_mut().unwrap().mesh);
        // Three triangles incident to the diagonal cannot be Loop subdivided.
        mesh.positions.push(Vec3::Y);
        mesh.triangles.push([0, 2, 4]);
        ed.state.scene.validate().unwrap();
        ed.state.select_component(0, Vec3::ZERO, false);
        ed.dab(hit(&ed, 0), false, false, Vec3::ZERO, false);
        let before = ed.state.active().unwrap().mesh.clone();
        ed.edit(crate::editor::Edit::Subdivide(true));
        assert_eq!(ed.state.mask_count(), 1);
        assert_eq!(ed.state.components.len(), 1);
        assert!(Arc::ptr_eq(&before, &ed.state.active().unwrap().mesh));
        assert!(!ed.dirty());
        ed.undo();
        assert_eq!(ed.state.mask_count(), 0);
    }
    #[test]
    fn switching_from_mask_to_smooth_midstroke_records_geometry_separately() {
        let mut ed = editor();
        let original = ed.state.active().unwrap().mesh.clone();
        ed.dab(hit(&ed, 0), false, false, Vec3::ZERO, true);
        assert!(!ed.dirty());
        ed.dab(hit(&ed, 2), false, true, Vec3::ZERO, true);
        assert!(ed.dirty());
        assert_eq!(ed.state.mask_count(), 1);
        ed.undo();
        assert_eq!(ed.state.active().unwrap().mesh, original);
        assert_eq!(ed.state.mask_count(), 1);
        assert!(!ed.dirty());
        ed.undo();
        assert_eq!(ed.state.mask_count(), 0);
    }

    #[test]
    fn masks_follow_index_preserving_edits_but_never_replacement_meshes() {
        let mut ed = editor();
        ed.dab(hit(&ed, 0), false, false, Vec3::ZERO, false);
        let point = hit(&ed, 0).point;
        ed.state.select_component(0, point, false);
        ed.component_edit(Action::Translate(Vec3::Y));
        assert_eq!(ed.state.mask_points().next(), Some((point + Vec3::Y, 1.)));
        ed.edit(Edit::Mirror(0));
        assert_eq!(ed.state.mask_count(), 1);
        ed.edit(Edit::Subdivide(false));
        assert_eq!(ed.state.mask_count(), 0);
        ed.undo();
        assert_eq!(ed.state.mask_count(), 1);
        ed.component_edit(Action::Split);
        assert_eq!(ed.state.mask_count(), 0);
        ed.undo();
        ed.state.active_mut().unwrap().mesh = Arc::new(Mesh::plane());
        assert_eq!(ed.state.mask_count(), 0);
    }

    #[test]
    fn rejected_or_fully_masked_strokes_leave_the_mesh_and_mask_intact() {
        let mut ed = editor();
        ed.invert_mask();
        let original = ed.state.active().unwrap().mesh.clone();
        ed.brush = Brush::Draw;
        ed.dab(hit(&ed, 0), false, false, Vec3::ZERO, false);
        assert_eq!(ed.state.mask_count(), 4);
        assert!(!ed.dirty());
        assert_eq!(ed.state.active().unwrap().mesh, original);
        ed.brush = Brush::Mask;
        ed.dab(hit(&ed, 0), true, false, Vec3::ZERO, false);
        ed.brush = Brush::Grab;
        ed.dab(hit(&ed, 0), false, false, 2. * Vec3::X, false);
        assert_eq!(ed.state.mask_count(), 3);
        assert_eq!(ed.state.active().unwrap().mesh, original);
        assert!(!ed.dirty());
        ed.undo();
        assert_eq!(ed.state.mask_count(), 4);
    }

    #[test]
    fn masks_are_local_even_when_duplicates_share_the_same_mesh() {
        let mut ed = editor();
        ed.invert_mask();
        ed.duplicate();
        assert!(Arc::ptr_eq(
            &ed.state.scene.objects[0].mesh,
            &ed.state.scene.objects[1].mesh
        ));
        assert_eq!(ed.state.mask_count(), 0);
        ed.dab(hit(&ed, 1), false, false, Vec3::ZERO, false);
        assert_eq!(ed.state.mask_count(), 1);
        ed.state.select(Some(0));
        assert_eq!(ed.state.mask_count(), 4);
        ed.remove();
        ed.state.select(Some(0));
        assert_eq!(ed.state.mask_count(), 1);
        ed.undo();
        assert_eq!(ed.state.mask_count(), 4);
    }
}
