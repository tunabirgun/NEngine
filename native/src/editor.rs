use crate::{
    mesh::{Brush, Mesh},
    scene::{Hit, Object, Scene},
    sculpt::{Connectivity, MaskFilter, Masks, Session, Stroke},
};
use glam::Vec3;
use std::{
    collections::{BTreeSet, HashSet, VecDeque},
    sync::Arc,
};

mod assembly;
mod collections;
mod local;
pub(crate) mod retime;
mod selection;
mod sweep;
pub use assembly::MeshOperation;
pub(crate) use sweep::sweep_tracks;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    Object,
    Edit,
    Sculpt,
    Paint,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tool {
    Select,
    Move,
    Rotate,
    Scale,
}
#[derive(Clone, Copy)]
pub enum Edit {
    Subdivide(bool),
    Flip,
    Mirror(usize),
}
#[derive(Clone)]
pub struct State {
    pub scene: Scene,
    pub selected: Option<usize>,
    /// The active object stays in selected. Snapshots share the secondary set.
    pub others: Arc<BTreeSet<usize>>,
    pub components: crate::topology::Selection,
    masks: Masks,
    pub revision: u64,
}
impl State {
    pub fn active(&self) -> Option<&Object> {
        self.selected.and_then(|i| self.scene.objects.get(i))
    }
    pub fn active_mut(&mut self) -> Option<&mut Object> {
        self.selected.and_then(|i| self.scene.objects.get_mut(i))
    }
    pub fn invalidate_mask(&mut self) {
        if let Some(i) = self.selected {
            self.masks.clear(i);
        }
    }
    pub fn mask_count(&self) -> usize {
        self.selected
            .map_or(0, |i| self.masks.count(i, &self.scene.objects[i].mesh))
    }
    pub fn mask_points(&self) -> impl Iterator<Item = (Vec3, f32)> + '_ {
        self.selected
            .into_iter()
            .flat_map(|i| self.masks.points(i, &self.scene.objects[i].mesh))
    }
    pub fn select_component(&mut self, face: usize, point: Vec3, shift: bool) {
        if let Some(index) = self.selected {
            self.components
                .pick(&self.scene.objects[index].mesh, face, point, shift);
        }
    }
    pub fn apply_components(&mut self, action: crate::topology::Action) -> Result<(), String> {
        let i = self.selected.ok_or("Select a mesh first")?;
        let o = &mut self.scene.objects[i];
        if o.sweep.is_some() {
            return Err("Choose Object → Convert sweep to mesh before editing components".into());
        }
        if o.base.is_some() {
            return Err(
                "Apply modifiers, freeze cloth or bake the rig before editing the mesh".into(),
            );
        }
        use crate::topology::Action::*;
        let preserves_indices = matches!(
            action,
            Translate(_) | Scale(_) | ScaleAxes(_) | Rotate(_) | Offset(_)
        );
        if (o.texture.is_some() || o.vertex_colors.is_some()) && !preserves_indices {
            return Err("Remove image maps and vertex colors before changing topology".into());
        }
        if self.components.is_empty() {
            return Err("Select vertices, edges or faces first".into());
        }
        let result = self.masks.edit_mesh(i, &mut o.mesh, |mesh, _| {
            self.components.apply(mesh, action)
        });
        if result.is_ok() && !preserves_indices {
            self.invalidate_mask();
        }
        result
    }
}
// Manual insertion and auto-key must split the same outgoing interval before
// replacing the sampled pose, even when just one channel has been edited.
fn key_camera(scene: &mut Scene) -> bool {
    let clipped = scene.camera_timing.split_at(
        &scene.camera_keys,
        &scene.camera_shutter_cuts,
        scene.camera_curve,
        scene.frame,
    );
    scene.camera_keys.insert(scene.frame, scene.camera);
    clipped
}

fn key_object(o: &mut Object, frame: u32) -> bool {
    let clipped = o
        .timing
        .split_at(&o.keys, &o.shutter_cuts, o.interpolation, frame);
    o.keys.insert(frame, o.transform);
    clipped
}

pub struct Editor {
    pub inspection: Option<crate::scene::Camera>,
    local: Option<local::LocalView>,
    pub state: State,
    pub mode: Mode,
    pub tool: Tool,
    pub brush: Brush,
    pub linked: bool,
    pub front_faces: bool,
    pub spacing: f32,
    topology: Connectivity,
    sculpt: Option<Session>,
    pending_dab: Option<State>,
    pub symmetry: [bool; 3],
    pub mask_strength: f32,
    pub radius: f32,
    pub strength: f32,
    pub status: String,
    pub timing_warning: bool,
    undo: VecDeque<State>,
    redo: Vec<State>,
    serial: u64,
    saved: u64,
    saved_camera: crate::scene::Camera,
    saved_grid: bool,
    pub generation: u64,
    coalescing: bool,
    mask_stroke: bool,
}
impl Editor {
    pub fn new(scene: Scene) -> Self {
        let selected = scene.objects.iter().position(|o| o.visible);
        Self {
            inspection: None,
            local: None,
            saved_camera: scene.camera,
            saved_grid: scene.grid,
            generation: 0,
            state: State {
                scene,
                selected,
                others: Default::default(),
                components: Default::default(),
                masks: Default::default(),
                revision: 0,
            },
            mode: Mode::Object,
            tool: Tool::Select,
            brush: Brush::Draw,
            linked: true,
            front_faces: false,
            spacing: 0.3,
            topology: Connectivity::default(),
            sculpt: None,
            pending_dab: None,
            symmetry: [false; 3],
            mask_strength: 1.,
            radius: 0.28,
            strength: 0.045,
            status: String::new(),
            timing_warning: false,
            undo: VecDeque::new(),
            redo: Vec::new(),
            serial: 0,
            saved: 0,
            coalescing: false,
            mask_stroke: false,
        }
    }
    pub fn imported(scene: Scene) -> Self {
        let mut editor = Self::new(scene);
        editor.saved = u64::MAX;
        editor.status = format!(
            "Opened GLB · {} frames at {} fps · Save as a project",
            editor.state.scene.end, editor.state.scene.fps
        );
        editor
    }
    pub fn dirty(&self) -> bool {
        self.state.revision != self.saved
            || (self.state.scene.camera_keys.is_empty()
                && self.state.scene.camera != self.saved_camera)
            || self.state.scene.grid != self.saved_grid
    }
    pub fn view(&self) -> crate::scene::Camera {
        self.inspection.unwrap_or(self.state.scene.camera)
    }
    pub fn set_camera(&mut self) {
        if self.local.is_some() {
            self.status = "Exit Local View before setting the scene camera".into();
            return;
        }
        let Some(view) = self.inspection.take() else {
            return;
        };
        let old = std::mem::replace(&mut self.state.scene.camera, view);
        self.camera_edit(old, false);
    }
    pub fn mark_saved(&mut self) {
        self.saved = self.state.revision;
        self.saved_camera = self.state.scene.camera;
        self.saved_grid = self.state.scene.grid;
        self.coalescing = false;
    }
    pub fn finish(&mut self) {
        if let Some(session) = self.sculpt.take() {
            self.topology.remember(session);
        }
        self.pending_dab = None;
        self.coalescing = false;
    }
    pub fn record_pose(&mut self, before: State, continuous: bool) {
        let frame = self.state.scene.frame;
        let scene = &mut self.state.scene;
        let mut clipped = false;
        if before.scene.camera != scene.camera && !scene.camera_keys.is_empty() {
            clipped = key_camera(scene);
        }
        let active = self.state.selected;
        for i in active.into_iter().chain(self.state.others.iter().copied()) {
            let Some(current) = scene.objects.get_mut(i) else {
                continue;
            };
            if (active == Some(i) || (self.mode == Mode::Object && current.visible))
                && !current.keys.is_empty()
                && let Some(previous) = before.scene.objects.get(i)
                && previous.transform != current.transform
            {
                clipped |= key_object(current, frame);
            }
        }
        self.record(before, continuous);
        self.timing_warning |= clipped;
    }
    pub fn camera_edit(&mut self, previous: crate::scene::Camera, continuous: bool) {
        if previous == self.state.scene.camera {
            return;
        }
        let mut before = self.state.clone();
        before.scene.camera = previous;
        self.record_pose(before, continuous);
    }
    pub fn record(&mut self, before: State, continuous: bool) {
        self.push_history(before, continuous, false)
    }
    fn push_history(&mut self, before: State, continuous: bool, mask_only: bool) {
        self.sync_local();
        // Masks live in the egui overlay. Keep the cached viewport until a
        // geometry, material, light or camera edit needs a new render.
        if !mask_only {
            self.generation += 1;
        }
        if !continuous || !self.coalescing || self.mask_stroke != mask_only {
            self.timing_warning = false;
            self.undo.push_back(before);
            self.redo.clear();
            if !mask_only {
                self.serial += 1;
                self.state.revision = self.serial;
            }
            self.trim();
        }
        self.coalescing = continuous;
        self.mask_stroke = mask_only;
    }
    fn trim(&mut self) {
        let mut meshes = HashSet::new();
        let mut weights = HashSet::new();
        let mut textures = HashSet::new();
        let mut bytes = 0;
        let mut keep = 0;
        for state in self.undo.iter().rev().take(64) {
            bytes += state.components.len() * 8;
            if weights.insert(Arc::as_ptr(&state.others).cast()) {
                bytes += state.others.len() * 2 * size_of::<usize>();
            }
            bytes += state.masks.history_bytes(&mut weights);
            if let Some(e) = &state.scene.environment {
                bytes += e.history_bytes(&mut weights);
            }
            if let Some(map) = state.scene.composite.overlay()
                && textures.insert(Arc::as_ptr(map))
            {
                bytes += map.image_bytes();
            }
            for o in &state.scene.objects {
                if let Some(colors) = &o.vertex_colors
                    && weights.insert(Arc::as_ptr(colors).cast())
                {
                    bytes += colors.len() * size_of::<glam::Vec4>();
                }
                bytes += o.shutter_cuts.history_bytes(&mut weights);
                bytes += o.timing.history_bytes(&mut weights);
                if let Some(c) = &o.cloth {
                    bytes += c.history_bytes(&mut weights);
                }
                if let Some(rig) = &o.rig {
                    bytes += rig.history_bytes(&mut weights);
                }
                if let Some(map) = &o.texture
                    && textures.insert(Arc::as_ptr(map))
                {
                    bytes += map.image_bytes() + map.uv.len() * 8;
                }
                if let Some(base) = &o.base
                    && meshes.insert(Arc::as_ptr(base))
                {
                    bytes += base.positions.len() * 12 + base.triangles.len() * 12;
                }
                if meshes.insert(Arc::as_ptr(&o.mesh)) {
                    bytes += o.mesh.positions.len() * 12 + o.mesh.triangles.len() * 12;
                }
                bytes += o.keys.len() * 64
                    + std::mem::size_of::<Object>()
                    + o.name.len()
                    + o.collection.len();
            }
            bytes += state.scene.camera_keys.len() * 64;
            bytes += state
                .scene
                .markers
                .values()
                .map(|name| name.len() + 64)
                .sum::<usize>();
            bytes += state.scene.camera_shutter_cuts.history_bytes(&mut weights);
            bytes += state.scene.camera_timing.history_bytes(&mut weights);
            if bytes > 192 * 1024 * 1024 && keep > 0 {
                break;
            }
            keep += 1;
        }
        self.undo.drain(..self.undo.len() - keep);
    }
    pub fn undo(&mut self) {
        self.finish();
        if let Some(old) = self.undo.pop_back() {
            self.timing_warning = false;
            self.generation += 1;
            self.redo.push(std::mem::replace(&mut self.state, old));
            self.sync_local();
            self.status = "Undone".into();
        }
    }
    pub fn redo(&mut self) {
        self.finish();
        if let Some(next) = self.redo.pop() {
            self.timing_warning = false;
            self.generation += 1;
            self.undo
                .push_back(std::mem::replace(&mut self.state, next));
            self.sync_local();
            self.status = "Redone".into();
        }
    }
    pub fn change(&mut self, action: impl FnOnce(&mut State)) {
        let before = self.state.clone();
        action(&mut self.state);
        if let Err(e) = self.state.scene.validate() {
            self.state = before;
            self.status = e;
            return;
        }
        self.record(before, false);
    }
    pub fn add(&mut self, name: &str, mesh: Mesh, smooth: bool) {
        let mut o = Object::new(name, mesh, smooth);
        o.transform.position = self.state.scene.camera.target;
        self.append(vec![o]);
    }
    pub fn append(&mut self, objects: Vec<Object>) {
        if objects.is_empty() {
            return;
        }
        self.change(|s| {
            let first = s.scene.objects.len();
            s.scene.objects.extend(objects);
            s.select(Some(first));
        });
        self.mode = Mode::Object;
    }
    pub fn key(&mut self, insert: bool) {
        let selection = self.targets();
        let frame = self.state.scene.frame;
        if selection.is_empty()
            || (!insert
                && !selection
                    .iter()
                    .any(|&i| self.state.scene.objects[i].keys.contains_key(&frame)))
        {
            return;
        }
        let mut clipped = false;
        let previous = self.generation;
        self.change(|s| {
            for i in selection {
                let o = &mut s.scene.objects[i];
                if insert {
                    clipped |= key_object(o, frame);
                } else if o.keys.contains_key(&frame) {
                    o.keys.remove(&frame);
                    o.shutter_cuts.remove(frame);
                    o.timing.remove(frame);
                    o.transform = o.at(frame);
                }
            }
        });
        if self.generation != previous {
            self.timing_warning = clipped;
        }
    }
    pub fn camera_key(&mut self, insert: bool, view: crate::scene::Camera) {
        // Local framing is a viewport aid, never a camera pose.
        let view = if self.local.is_some() {
            self.state.scene.camera
        } else {
            view
        };
        let mut clipped = false;
        let previous = self.generation;
        self.change(|state| {
            let scene = &mut state.scene;
            if insert {
                scene.camera = view;
                clipped = key_camera(scene);
            } else {
                scene.camera_keys.remove(&scene.frame);
                scene.camera_shutter_cuts.remove(scene.frame);
                scene.camera_timing.remove(scene.frame);
                scene.camera = scene.camera_at(scene.frame);
            }
        });
        if self.generation != previous {
            if insert && self.local.is_none() {
                self.inspection = None;
            }
            self.timing_warning = clipped;
        }
    }
    pub fn component_edit(&mut self, action: crate::topology::Action) {
        let before = self.state.clone();
        match self
            .state
            .apply_components(action)
            .and_then(|_| self.state.scene.validate())
        {
            Ok(()) => {
                self.record(before, false);
                self.status.clear();
            }
            Err(e) => {
                self.state = before;
                self.status = e;
            }
        }
    }
    pub fn edit(&mut self, action: Edit) {
        if self.state.active().is_some_and(|o| o.sweep.is_some()) {
            self.status = "Choose Object → Convert sweep to mesh before editing faces".into();
            return;
        }
        if self
            .state
            .active()
            .is_some_and(|o| o.texture.is_some() || o.vertex_colors.is_some())
            && !matches!(action, Edit::Flip | Edit::Mirror(_))
        {
            self.status = "Remove image maps and vertex colors before changing topology".into();
            return;
        }
        if self.state.active().is_some_and(|o| o.base.is_some()) {
            self.status =
                "Apply modifiers, freeze cloth or bake the rig before editing faces".into();
            return;
        }
        let Some(i) = self.state.selected else { return };
        let before = self.state.clone();
        let s = &mut self.state;
        let mesh = &mut s.scene.objects[i].mesh;
        if let Edit::Subdivide(smooth) = action {
            let old_count = mesh.triangles.len();
            Arc::make_mut(mesh).subdivide(smooth);
            if mesh.triangles.len() == old_count {
                self.state = before;
                self.status =
                    "Subdivision refused. Check mesh limits and non-manifold edges.".into();
                return;
            }
            s.components.clear();
            s.invalidate_mask();
        } else {
            s.masks.edit_mesh(i, mesh, |m, _| match action {
                Edit::Mirror(axis) => m.mirror(axis),
                Edit::Flip => m.flip_normals(),
                Edit::Subdivide(_) => unreachable!(),
            });
        }
        if let Err(e) = s.scene.validate() {
            self.state = before;
            self.status = e;
            return;
        }
        self.status.clear();
        self.record(before, false);
    }
    pub fn paint(&mut self, paint: &mut crate::paint::Painter, hit: Hit, continuous: bool) {
        if self.state.selected != Some(hit.index) {
            paint.end_stroke();
            return;
        }
        let checkpoint =
            (!continuous || !self.coalescing || self.mask_stroke).then(|| self.state.clone());
        if let Some(o) = self.state.active_mut()
            && paint.dab(o, hit)
        {
            if let Some(before) = checkpoint {
                self.record(before, continuous)
            } else {
                self.generation += 1;
            }
        }
    }
    pub fn clear_mask(&mut self) {
        if self.state.mask_count() == 0 {
            return;
        }
        let before = self.state.clone();
        self.state.invalidate_mask();
        self.push_history(before, false, true);
        self.status.clear();
    }
    pub fn invert_mask(&mut self) {
        let Some(i) = self.state.selected else { return };
        if self.state.scene.objects[i].base.is_some() {
            self.status = "Apply modifiers, freeze cloth or bake the rig before masking".into();
            return;
        }
        let before = self.state.clone();
        self.state
            .masks
            .invert(i, &self.state.scene.objects[i].mesh);
        self.push_history(before, false, true);
        self.status.clear();
    }
    pub fn filter_mask(&mut self, op: MaskFilter) {
        self.finish();
        let Some(i) = self.state.selected else {
            return;
        };
        let before = self.state.clone();
        let mesh = &self.state.scene.objects[i].mesh;
        if self.state.masks.filter(i, mesh, op, &mut self.topology) {
            self.push_history(before, false, true);
            self.status = format!(
                "{op:?} mask · {} protected vertices",
                self.state.mask_count()
            );
        } else {
            self.status = "Mask unchanged".into();
        }
    }
    pub fn dab(&mut self, hit: Hit, reverse: bool, smooth: bool, motion: Vec3, continuous: bool) {
        if self.state.active().is_some_and(|o| o.base.is_some()) {
            self.status = "Apply modifiers, freeze cloth or bake the rig before sculpting".into();
            return;
        }
        if self.state.selected != Some(hit.index) {
            return;
        }
        let eye = self.view().eye();
        let brush = if smooth { Brush::Smooth } else { self.brush };
        let masking = brush == Brush::Mask;
        if !masking && self.state.active().is_some_and(|o| o.sweep.is_some()) {
            self.status = "Choose Object → Convert sweep to mesh before sculpting".into();
            return;
        }
        let o = &self.state.scene.objects[hit.index];
        let strength = if masking {
            self.mask_strength
        } else {
            self.strength
        };
        let (dir, amount) = if brush == Brush::Grab {
            (o.matrix().inverse().transform_vector3(motion), 1.)
        } else {
            (hit.normal, if reverse { -strength } else { strength })
        };
        if hit.face >= o.mesh.triangles.len() {
            return;
        }
        if !continuous || self.sculpt.as_ref().is_none_or(|s| !s.matches(&o.mesh)) {
            self.pending_dab = None;
            self.sculpt = Some(Session::new(
                &o.mesh,
                hit.face,
                self.linked,
                &mut self.topology,
            ));
        }
        let session = self.sculpt.as_mut().unwrap();
        if !session.accepts(hit.face) {
            return;
        }
        let mut stroke = Stroke::new(hit.point, dir, self.radius, amount, brush, self.symmetry);
        if self.front_faces {
            stroke = stroke.facing(o.matrix().inverse().transform_point3(eye));
        }
        if (!continuous || !self.coalescing || self.mask_stroke != masking)
            && self.pending_dab.is_none()
        {
            self.pending_dab = Some(self.state.clone());
        }
        let o = &mut self.state.scene.objects[hit.index];
        if self
            .state
            .masks
            .dab(hit.index, &mut o.mesh, &stroke, session)
        {
            self.status.clear();
            if let Some(before) = self.pending_dab.take() {
                self.push_history(before, continuous, masking)
            } else if !masking {
                self.generation += 1;
            }
        }
        if !continuous {
            self.finish();
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paint_release_and_undo_preserve_original_pixels() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Card", Mesh::plane(), false);
        let mut tex = crate::texture::Texture {
            finish: None,
            width: 256,
            height: 256,
            rgba: vec![255; 256 * 256 * 4],
            uv: Vec::new(),
        };
        let obj = ed.state.active_mut().unwrap();
        tex.project(&obj.mesh, 0, 2);
        obj.texture = Some(Arc::new(tex));
        ed.mark_saved();
        let mut brush = crate::paint::Painter::default();
        for x in [-0.9, -0.1, 0.8] {
            ed.paint(
                &mut brush,
                Hit {
                    index: 0,
                    face: 0,
                    point: Vec3::new(x, 0., 0.94),
                    normal: Vec3::Y,
                    distance: 2.,
                },
                true,
            );
        }
        ed.finish();
        let map = ed.state.active().unwrap().texture.as_ref().unwrap().clone();
        assert!(map.rgba.iter().any(|&v| v != 255));
        assert!(ed.dirty());
        ed.undo();
        assert!(!ed.dirty());
        assert!(
            ed.state
                .active()
                .unwrap()
                .texture
                .as_ref()
                .unwrap()
                .rgba
                .iter()
                .all(|&v| v == 255)
        );
        ed.redo();
        assert_eq!(
            ed.state.active().unwrap().texture.as_ref().unwrap().rgba,
            map.rgba
        );
    }
    #[test]
    fn sculpt_drag_is_a_single_reversible_mesh_copy() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Clay", Mesh::sphere(), true);
        let original = ed.state.active().unwrap().mesh.clone();
        let hit = Hit {
            index: 0,
            face: 0,
            point: Vec3::Y,
            normal: Vec3::Y,
            distance: 1.,
        };
        ed.dab(hit, false, false, Vec3::ZERO, true);
        let triangles = ed.state.active().unwrap().mesh.triangles.as_ptr();
        assert_ne!(triangles, original.triangles.as_ptr());
        for _ in 0..3 {
            ed.dab(hit, false, false, Vec3::ZERO, true);
            assert_eq!(
                triangles,
                ed.state.active().unwrap().mesh.triangles.as_ptr()
            );
        }
        let edited = ed.state.active().unwrap().mesh.clone();
        assert_ne!(edited, original);
        ed.undo();
        assert_eq!(ed.state.active().unwrap().mesh, original);
        ed.redo();
        assert_eq!(ed.state.active().unwrap().mesh, edited);
    }
    #[test]
    fn history_is_copy_on_write_and_tracks_saved_branch() {
        let mut ed = Editor::new(Scene::default());
        let original = ed.state.active().unwrap().mesh.clone();
        ed.duplicate();
        assert!(Arc::ptr_eq(&original, &ed.state.active().unwrap().mesh));
        ed.mark_saved();
        ed.state.select_component(0, Vec3::ZERO, false);
        ed.component_edit(crate::topology::Action::Inset(0.25));
        assert!(!Arc::ptr_eq(&original, &ed.state.active().unwrap().mesh));
        assert!(ed.dirty());
        ed.undo();
        assert!(!ed.dirty());
        ed.redo();
        assert!(ed.dirty());
        ed.undo();
        ed.undo();
        ed.remove();
        ed.redo();
        assert_eq!(ed.state.scene.objects.len(), 4);
        assert!(ed.dirty());
    }
    #[test]
    fn camera_and_grid_are_project_settings() {
        let mut ed = Editor::new(Scene::empty());
        ed.state.scene.camera.yaw += 0.3;
        assert!(ed.dirty());
        ed.mark_saved();
        assert!(!ed.dirty());
        ed.state.scene.grid = false;
        assert!(ed.dirty());
    }
    #[test]
    fn inspection_is_independent_of_keys_and_history() {
        let mut scene = Scene::empty();
        scene.camera_keys.insert(1, scene.camera);
        let original = scene.camera;
        let mut ed = Editor::new(scene);
        ed.add("Cube", Mesh::cube(), false);
        for _ in 0..120 {
            let mut view = ed.view();
            view.yaw += 0.1;
            ed.inspection = Some(view);
            ed.finish();
        }
        assert_eq!(ed.state.scene.camera_keys[&1], original);
        ed.undo();
        assert!(ed.state.scene.objects.is_empty() && !ed.dirty());
        ed.redo();
        let view = ed.view();
        ed.set_camera();
        assert_eq!(ed.state.scene.camera_keys[&1], view);
        ed.undo();
        assert_eq!(ed.state.scene.camera_keys[&1], original);
    }
    #[test]
    fn camera_playback_stays_clean_and_lens_edits_survive() {
        let mut s = Scene::empty();
        let mut camera = s.camera;
        s.camera_keys.insert(1, camera);
        camera.yaw += 0.5;
        s.camera_keys.insert(10, camera);
        let mut ed = Editor::new(s);
        ed.state.scene.seek(10).unwrap();
        assert!(!ed.dirty());
        ed.state.scene.camera.fov = 40.;
        ed.camera_edit(camera, false);
        ed.state.scene.seek(1).unwrap();
        ed.state.scene.seek(10).unwrap();
        assert!(ed.dirty());
        assert_eq!(ed.state.scene.camera.fov, 40.);
        ed.undo();
        assert_eq!(ed.state.scene.camera, camera);
        assert!(!ed.dirty());
    }
    fn timed_editor() -> Editor {
        let mut s = Scene::empty();
        let mut object = Object::new("Dial", Mesh::cube(), false);
        for (frame, x) in [(1, 0.), (9, 8.)] {
            let mut t = object.transform;
            t.position.x = x;
            object.keys.insert(frame, t);
            let mut c = s.camera;
            c.target.x = x;
            s.camera_keys.insert(frame, c);
        }
        object.timing.set(1, [1. / 3., 0., 2. / 3., 0.]);
        s.camera_curve = crate::scene::Interpolation::GLIDE;
        s.objects.push(object);
        s.seek(5).unwrap();
        Editor::new(s)
    }

    #[test]
    fn timing_split_preserves_both_sides_of_manual_camera_and_object_keys() {
        let mut ed = timed_editor();
        let mut original = ed.state.scene.clone();
        ed.key(true);
        ed.camera_key(true, ed.view());
        assert!(!ed.timing_warning);
        let s = &mut ed.state.scene;
        assert_eq!(
            s.objects[0].interpolation,
            crate::scene::Interpolation::Linear
        );
        assert!((s.objects[0].at(7).position.x - 3.375).abs() < 2e-6);
        for frame in 1..=9 {
            s.seek(frame).unwrap();
            original.seek(frame).unwrap();
            for offset in [-0.25, 0., 0.25] {
                let during = s.exposure_at(offset).unwrap();
                let expected = original.exposure_at(offset).unwrap();
                assert!(
                    (during.objects[0].transform.position.x
                        - expected.objects[0].transform.position.x)
                        .abs()
                        < 3e-6
                );
                assert!((during.camera.target.x - expected.camera.target.x).abs() < 3e-6);
            }
        }
        ed.undo();
        assert!(ed.state.scene.camera_timing.is_empty());
        ed.undo();
        assert!(!ed.dirty());
        assert_eq!(ed.state.active().unwrap().keys.len(), 2);
        ed.redo();
        ed.redo();
        ed.state.scene.validate().unwrap();
        assert!(ed.state.active().unwrap().timing.curve(5).is_some());
        assert!(ed.state.scene.camera_timing.curve(5).is_some());
    }

    #[test]
    fn timing_auto_key_preserves_unedited_axes_even_after_replacing_the_key() {
        let mut ed = timed_editor();
        ed.state.scene.seek(3).unwrap();
        let expected = ed.state.clone();
        for value in [1., 2.] {
            let before = ed.state.clone();
            ed.state.active_mut().unwrap().transform.position.y = value;
            ed.state.scene.camera.target.y = value;
            ed.record_pose(before, true);
        }
        assert_eq!(ed.state.active().unwrap().at(3).position.y, 2.);
        assert_eq!(ed.state.scene.camera_at(3).target.y, 2.);
        for frame in 1..=9 {
            let old = expected.active().unwrap().at(frame).position.x;
            assert!((ed.state.active().unwrap().at(frame).position.x - old).abs() < 3e-6);
            let old = expected.scene.camera_at(frame).target.x;
            assert!((ed.state.scene.camera_at(frame).target.x - old).abs() < 3e-6);
        }
        ed.undo();
        assert!(!ed.dirty());
    }

    #[test]
    fn timing_split_skips_hold_and_incoming_step_and_warns_on_bounded_approximation() {
        let mut ed = timed_editor();
        ed.state.active_mut().unwrap().interpolation = crate::scene::Interpolation::Hold;
        ed.state.scene.camera_shutter_cuts.push(9);
        ed.state.scene.seek(5).unwrap();
        ed.key(true);
        ed.camera_key(true, ed.view());
        assert!(ed.state.active().unwrap().timing.curve(5).is_none());
        assert!(ed.state.scene.camera_timing.is_empty());
        assert!(ed.state.scene.camera_shutter_cuts.contains(9));
        assert_eq!(ed.state.scene.camera_at(8).target.x, 0.);
        assert_eq!(ed.state.active().unwrap().at(8).position.x, 0.);

        let mut ed = timed_editor();
        ed.state
            .active_mut()
            .unwrap()
            .timing
            .set(1, [1., 0., 0., 1.]);
        ed.state.scene.seek(3).unwrap();
        ed.key(true);
        assert!(ed.timing_warning);
        ed.state.scene.validate().unwrap();
        ed.undo();
        assert!(!ed.timing_warning);
    }

    #[test]
    fn animated_edits_survive_scrubbing() {
        let mut ed = Editor::new(Scene::default());
        ed.key(true);
        ed.state.scene.seek(20).unwrap();
        let original = ed.state.clone();
        ed.state.active_mut().unwrap().transform.position.x = 5.;
        ed.record_pose(original, false);
        ed.state.scene.seek(1).unwrap();
        ed.state.scene.seek(20).unwrap();
        assert_eq!(ed.state.active().unwrap().transform.position.x, 5.);
        ed.undo();
        assert_eq!(ed.state.active().unwrap().keys.len(), 1);
    }
    #[test]
    fn drag_is_one_undo() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Cube", Mesh::cube(), false);
        let old = ed.state.active().unwrap().transform;
        for _ in 0..8 {
            let before = ed.state.clone();
            ed.state.active_mut().unwrap().transform.position += Vec3::X;
            ed.record(before, true);
        }
        ed.finish();
        ed.undo();
        assert_eq!(ed.state.active().unwrap().transform, old);
        ed.undo();
        assert!(ed.state.scene.objects.is_empty());
    }
}
