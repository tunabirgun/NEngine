//! Local View belongs to the editor, outside both the document and undo stack.
use super::*;
use crate::scene::Camera;
use std::sync::Weak;

pub(super) struct LocalView {
    previous: Option<Camera>,
    object_count: usize,
    indices: BTreeSet<usize>,
    // Same order as indices. Copies can share geometry, and names can repeat.
    sources: Vec<Source>,
}

struct Source {
    mesh: Weak<Mesh>,
    vertices: usize,
    faces: usize,
}

impl Source {
    fn new(o: &Object) -> Self {
        Self {
            // Animated cloth and rigs replace their posed mesh on every seek.
            mesh: Arc::downgrade(o.base.as_ref().unwrap_or(&o.mesh)),
            vertices: o.mesh.positions.len(),
            faces: o.mesh.triangles.len(),
        }
    }

    fn matches(&mut self, o: &Object, editing: bool) -> bool {
        if self.vertices != o.mesh.positions.len() || self.faces != o.mesh.triangles.len() {
            return false;
        }
        if self.mesh.as_ptr() == Arc::as_ptr(o.base.as_ref().unwrap_or(&o.mesh)) {
            return true;
        }
        // Moving vertices and sculpting copy the active mesh on write.
        if editing && o.base.is_none() {
            self.mesh = Arc::downgrade(&o.mesh);
            return true;
        }
        false
    }
}

impl LocalView {
    fn valid(&mut self, state: &State, mode: Mode) -> bool {
        let objects = &state.scene.objects;
        // Append, duplicate, delete, join and separation all change the length.
        // An undo can also restore a selection outside the isolated set.
        if objects.len() != self.object_count
            || state.selected.is_some_and(|i| !self.indices.contains(&i))
            || !state.others.is_subset(&self.indices)
        {
            return false;
        }
        let mut visible = false;
        for (&i, source) in self.indices.iter().zip(&mut self.sources) {
            let editing = state.selected == Some(i) && matches!(mode, Mode::Edit | Mode::Sculpt);
            if !source.matches(&objects[i], editing) {
                return false;
            }
            visible |= objects[i].visible;
        }
        visible
    }
}

impl Editor {
    pub fn local(&self) -> Option<&BTreeSet<usize>> {
        self.local.as_ref().map(|view| &view.indices)
    }

    pub fn local_visible(&self, index: usize) -> bool {
        self.state
            .scene
            .objects
            .get(index)
            .is_some_and(|o| o.visible)
            && self.local().is_none_or(|ids| ids.contains(&index))
    }

    pub fn enter_local(&mut self) -> Result<(), String> {
        if self.local.is_some() {
            return Err("Already in Local View".into());
        }
        let indices: BTreeSet<_> = self.state.selection().into_iter().collect();
        if indices.is_empty() {
            return Err("Select a visible object for Local View".into());
        }
        self.finish();
        let objects = &self.state.scene.objects;
        self.local = Some(LocalView {
            previous: self.inspection,
            object_count: objects.len(),
            sources: indices.iter().map(|&i| Source::new(&objects[i])).collect(),
            indices,
        });
        self.inspection = Some(self.view());
        self.generation += 1;
        Ok(())
    }

    pub fn exit_local(&mut self) {
        if let Some(view) = self.local.take() {
            self.finish();
            self.inspection = view.previous;
            self.generation += 1;
        }
    }

    /// Also run at the UI boundary for live gestures and direct selections
    /// that do not pass through the history writer.
    pub fn sync_local(&mut self) {
        if self
            .local
            .as_mut()
            .is_some_and(|view| !view.valid(&self.state, self.mode))
        {
            self.exit_local();
        }
    }

    pub fn draft(&mut self, camera: bool) -> (&mut Scene, Option<&BTreeSet<usize>>) {
        let members = if camera {
            None
        } else {
            self.local.as_ref().map(|view| &view.indices)
        };
        (&mut self.state.scene, members)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn studio() -> Editor {
        let mut scene = Scene::empty();
        scene.emitter.enabled = true;
        let mut part = Object::new("Part", Mesh::cube(), false);
        part.collection = "Parts".into();
        scene.objects = vec![part; 4];
        scene.objects[2].visible = false;
        scene.objects[3].collection = "Parts/Handle".into();
        Editor::new(scene)
    }

    #[test]
    fn draft_isolates_by_slot_with_shared_mesh_and_name_without_editing_project() {
        let mut ed = studio();
        ed.state.select_visible([1, 2, 3]);
        let saved = serde_json::to_vec(&ed.state.scene).unwrap();
        let old = Camera {
            distance: 24.,
            ..ed.view()
        };
        ed.inspection = Some(old);
        ed.enter_local().unwrap();
        let stamp = ed.generation;
        assert!(ed.enter_local().is_err());
        ed.inspection = Some(Camera {
            distance: 2.,
            ..old
        });
        ed.state.select(None);
        ed.sync_local();
        assert_eq!(ed.local().unwrap(), &BTreeSet::from([1, 3]));
        assert!(!ed.local_visible(0) && ed.local_visible(1) && !ed.local_visible(2));
        assert!(!ed.local_visible(100));
        assert_eq!(ed.draft(false).1, Some(&BTreeSet::from([1, 3])));
        assert!(ed.draft(true).1.is_none());
        assert_eq!(serde_json::to_vec(&ed.state.scene).unwrap(), saved);
        ed.exit_local();
        assert!(ed.generation > stamp);
        assert!(ed.draft(false).1.is_none());
        assert!(ed.local_visible(0) && !ed.local_visible(2));
        assert_eq!(ed.inspection, Some(old));
        assert!(!ed.dirty() && ed.undo.is_empty());
    }

    #[test]
    fn hidden_or_missing_selection_cannot_isolate_or_replace_an_existing_view() {
        let mut ed = studio();
        for pick in [None, Some(2)] {
            ed.state.select(pick);
            assert!(ed.enter_local().is_err());
            assert!(ed.local().is_none() && ed.inspection.is_none());
            assert_eq!(ed.generation, 0);
        }
        ed.state.select(Some(1));
        ed.enter_local().unwrap();
        ed.state.toggle(0);
        ed.sync_local();
        assert!(ed.local().is_none() && ed.inspection.is_none());
    }

    #[test]
    fn local_framing_never_becomes_a_camera_key_or_undo_entry() {
        let mut ed = studio();
        let scene_camera = ed.view();
        ed.enter_local().unwrap();
        let framed = Camera {
            target: Vec3::X,
            ..scene_camera
        };
        ed.inspection = Some(framed);
        ed.set_camera();
        assert!(!ed.dirty());
        ed.camera_key(true, framed);
        assert_eq!(ed.state.scene.camera_keys[&1], scene_camera);
        assert_eq!(ed.view(), framed);
        ed.undo();
        assert!(!ed.dirty());
        assert!(ed.local().is_some());
        ed.exit_local();
        ed.redo();
        assert_eq!(ed.view(), scene_camera);
        assert!(ed.inspection.is_none() && ed.local().is_none());
    }

    #[test]
    fn local_collection_controls_stay_scoped_and_last_hidden_member_exits() {
        let mut ed = studio();
        ed.state.select_visible([1, 3]);
        ed.enter_local().unwrap();
        assert!(ed.move_collection("Parts", "New").is_err());
        ed.state.select(None);
        assert_eq!(ed.select_collection("").unwrap(), 2);
        assert_eq!(ed.state.selection(), [1, 3]);
        assert_eq!(ed.show_collection("Parts/Handle", false).unwrap(), 1);
        assert!(!ed.local_visible(3) && ed.local_visible(1));
        ed.undo();
        assert!(ed.local_visible(3));
        ed.redo();
        assert_eq!(ed.show_collection("", true).unwrap(), 1);
        assert!(!ed.state.scene.objects[2].visible);
        assert_eq!(ed.show_collection("Parts", false).unwrap(), 2);
        assert!(ed.local().is_none());
        assert!(ed.state.scene.objects[0].visible);
        ed.undo();
        assert!(ed.local().is_none());
        assert!(ed.state.scene.objects[1].visible);
    }

    #[test]
    fn structural_edits_and_history_cannot_redirect_local_membership() {
        let mut ed = studio();
        ed.enter_local().unwrap();
        ed.duplicate();
        assert!(ed.local().is_none() && ed.inspection.is_none());
        ed.enter_local().unwrap();
        ed.undo();
        assert!(ed.local().is_none());
        ed.enter_local().unwrap();
        ed.redo();
        assert!(ed.local().is_none());
        ed.state.select(Some(0));
        ed.enter_local().unwrap();
        ed.remove();
        assert!(ed.local().is_none());
        ed.state.select(Some(0));
        ed.enter_local().unwrap();
        ed.add("Part", Mesh::cube(), false);
        assert!(ed.local().is_none());
        ed.enter_local().unwrap();
        ed.change(|s| s.scene.objects.swap(0, 4));
        assert!(ed.local().is_none());
    }

    #[test]
    fn vertex_edits_keep_local_view_but_subdivision_restores_inspection() {
        let mut ed = studio();
        ed.mode = Mode::Edit;
        ed.state.select_component(0, Vec3::ZERO, false);
        let old = Camera {
            distance: 17.,
            ..ed.view()
        };
        ed.inspection = Some(old);
        ed.enter_local().unwrap();
        ed.inspection = Some(Camera {
            distance: 1.,
            ..old
        });
        ed.component_edit(crate::topology::Action::Translate(Vec3::X * 0.1));
        assert!(ed.dirty() && ed.local().is_some());
        ed.undo();
        assert!(ed.local().is_some());
        ed.redo();
        ed.edit(Edit::Subdivide(false));
        assert!(ed.local().is_none());
        assert_eq!(ed.inspection, Some(old));
    }
}
