use super::*;

impl State {
    fn visible(&self, i: usize) -> bool {
        self.scene.objects.get(i).is_some_and(|o| o.visible)
    }

    // A direct outliner selection can inspect a hidden object. It cannot
    // enter a group, including when the next click extends the selection.
    pub fn select(&mut self, index: Option<usize>) {
        self.selected = index.filter(|i| *i < self.scene.objects.len());
        self.others = Default::default();
        self.components.clear();
    }

    pub fn chosen(&self, i: usize) -> bool {
        self.selected == Some(i) || (self.others.contains(&i) && self.visible(i))
    }

    /// Stable scene order for duplicate, delete and transforms. Hidden rows
    /// are never editing targets, even between a visibility change and redraw.
    pub fn selection(&self) -> Vec<usize> {
        let mut result: Vec<_> = self
            .others
            .iter()
            .copied()
            .filter(|&i| self.visible(i))
            .collect();
        if let Some(i) = self.selected.filter(|&i| self.visible(i))
            && let Err(at) = result.binary_search(&i)
        {
            result.insert(at, i);
        }
        result
    }

    pub fn deselect(&mut self, i: usize) {
        if self.selected == Some(i) {
            self.components.clear();
            self.selected = None;
            let others = Arc::make_mut(&mut self.others);
            while let Some(id) = others.pop_last() {
                if self.scene.objects.get(id).is_some_and(|o| o.visible) {
                    self.selected = Some(id);
                    break;
                }
            }
        } else if self.others.contains(&i) {
            Arc::make_mut(&mut self.others).remove(&i);
        }
    }

    pub fn toggle(&mut self, i: usize) {
        if self.chosen(i) || !self.visible(i) {
            self.deselect(i);
            return;
        }
        if let Some(active) = self.selected.filter(|&id| self.visible(id)) {
            Arc::make_mut(&mut self.others).insert(active);
        }
        self.selected = Some(i);
        self.components.clear();
    }

    pub fn select_visible(&mut self, indices: impl IntoIterator<Item = usize>) {
        let mut visible = indices.into_iter().filter(|&i| self.visible(i));
        let first = visible.next();
        let mut group: BTreeSet<_> = first.into_iter().chain(visible).collect();
        self.selected = self.selected.filter(|i| group.contains(i)).or(first);
        if let Some(active) = self.selected {
            group.remove(&active);
        }
        self.others = Arc::new(group);
        self.components.clear();
    }

    pub fn choose_all(&mut self) {
        self.select_visible(0..self.scene.objects.len());
    }
}

impl Editor {
    pub(super) fn targets(&self) -> Vec<usize> {
        if self.mode == Mode::Object {
            self.state.selection()
        } else {
            self.state.selected.into_iter().collect()
        }
    }

    pub fn duplicate(&mut self) {
        let indices = self.targets();
        if indices.is_empty() {
            return;
        }
        let first = self.state.scene.objects.len();
        let active = self
            .state
            .selected
            .and_then(|i| indices.binary_search(&i).ok())
            .unwrap_or(0);
        let mut candidate = self.state.clone();
        for &i in &indices {
            let mut copy = self.state.scene.objects[i].clone();
            copy.name.push_str(" copy");
            copy.transform.position.x += 0.35;
            for key in copy.keys.values_mut() {
                key.position.x += 0.35;
            }
            candidate.scene.objects.push(copy);
        }
        if let Err(e) = candidate
            .scene
            .validate()
            .and_then(|()| crate::files::check_project_size(&candidate.scene))
        {
            self.status = e;
            return;
        }
        candidate.select(Some(first + active));
        if indices.len() > 1 {
            candidate.select_visible(first..first + indices.len());
        }
        let before = std::mem::replace(&mut self.state, candidate);
        self.record(before, false);
        self.mode = Mode::Object;
    }

    pub fn remove(&mut self) {
        let indices = self.targets();
        if indices.is_empty() {
            return;
        }
        self.change(|s| {
            // Compact objects in one pass. Remap masks from high to low so
            // later removals still use the original object indices.
            let mut remove = indices.iter().copied().peekable();
            let mut index = 0;
            s.scene.objects.retain(|_| {
                let keep = remove.next_if_eq(&index).is_none();
                index += 1;
                keep
            });
            for &i in indices.iter().rev() {
                s.masks.remove_object(i);
            }
            s.select(None);
        });
        self.mode = Mode::Object;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiles() -> Editor {
        let mut scene = Scene::empty();
        let tile = Object::new("Tile", Mesh::cube(), false);
        for index in 0..5 {
            let mut piece = tile.clone();
            piece.transform.position.x = index as f32;
            piece.name = format!("Tile {index}");
            scene.objects.push(piece);
        }
        Editor::new(scene)
    }

    #[test]
    fn toggles_and_visible_queries_preserve_active_and_selection_snapshots() {
        let mut ed = tiles();
        let s = &mut ed.state;
        s.scene.objects[1].visible = false;
        s.select(Some(1));
        assert!(s.chosen(1));
        assert!(s.selection().is_empty());
        s.select_visible([99, 1, 3, 0, 3, 2]);
        assert_eq!(s.selected, Some(3));
        assert_eq!(s.selection(), [0, 2, 3]);
        let saved = s.clone();
        s.choose_all();
        assert_eq!(s.selected, Some(3));
        assert_eq!(s.selection(), [0, 2, 3, 4]);
        s.toggle(0);
        s.toggle(3);
        assert_eq!(s.selected, Some(4));
        s.toggle(0);
        assert_eq!(s.selected, Some(0));
        s.deselect(2);
        s.toggle(1);
        assert_eq!(s.selection(), [0, 4]);
        assert_eq!(saved.selection(), [0, 2, 3]);
        s.select_visible([1, 99]);
        assert_eq!(s.selected, None);
        assert!(s.others.is_empty());
        assert!(!ed.dirty());
    }

    #[test]
    fn group_duplicate_offsets_keys_and_restores_active_with_one_undo() {
        let mut ed = tiles();
        ed.state.select(Some(2));
        ed.state.select_visible([4, 0, 2]);
        ed.key(true);
        ed.mark_saved();
        ed.duplicate();
        assert_eq!(ed.state.selected, Some(6));
        assert_eq!(ed.state.selection(), [5, 6, 7]);
        for (i, j) in [(0, 5), (2, 6), (4, 7)] {
            let original = &ed.state.scene.objects[i];
            let copy = &ed.state.scene.objects[j];
            assert_eq!(original.keys[&1].position.x, i as f32);
            assert_eq!(copy.keys[&1].position.x, i as f32 + 0.35);
            assert_eq!(copy.transform, copy.keys[&1]);
            assert!(Arc::ptr_eq(&original.mesh, &copy.mesh));
        }
        ed.undo();
        assert!(!ed.dirty());
        assert_eq!(ed.state.selected, Some(2));
        assert_eq!(ed.state.selection(), [0, 2, 4]);
        ed.redo();
        assert_eq!(ed.state.selected, Some(6));
        assert_eq!(ed.state.selection(), [5, 6, 7]);
    }

    #[test]
    fn remove_nonadjacent_group_keeps_hidden_objects_and_remaps_masks() {
        let mut ed = tiles();
        ed.state.select(Some(3));
        ed.invert_mask();
        ed.state.select_visible([0, 1, 2, 4]);
        // Simulate a visibility change before the UI clears secondary selection.
        ed.state.scene.objects[1].visible = false;
        ed.remove();
        assert!(ed.state.selection().is_empty());
        assert_eq!(ed.state.scene.objects.len(), 2);
        assert_eq!(ed.state.scene.objects[0].name, "Tile 1");
        ed.state.select(Some(1));
        assert_eq!(ed.state.active().unwrap().name, "Tile 3");
        assert_eq!(ed.state.mask_count(), 8);
        ed.undo();
        assert_eq!(ed.state.selection(), [0, 2, 4]);
        ed.state.select(Some(3));
        assert_eq!(ed.state.mask_count(), 8);
        ed.redo();
        assert_eq!(ed.state.mask_count(), 8);
    }

    #[test]
    fn group_auto_key_splits_only_changed_tracks_and_aggregates_clipping() {
        let mut ed = tiles();
        ed.state.select_visible([0, 1, 2]);
        ed.key(true);
        ed.state.scene.seek(9).unwrap();
        ed.key(true);
        ed.state.scene.objects[0].timing.set(1, [1., 0., 0., 1.]);
        ed.state.scene.seek(3).unwrap();
        ed.state.choose_all();
        ed.mark_saved();
        for value in [1., 2.] {
            let before = ed.state.clone();
            for i in [0, 1, 3] {
                ed.state.scene.objects[i].transform.position.z = value;
            }
            ed.record_pose(before, true);
            assert!(ed.timing_warning);
        }
        let objects = &ed.state.scene.objects;
        assert_eq!(objects[0].keys[&3].position.z, 2.);
        assert_eq!(objects[1].keys[&3].position.z, 2.);
        assert!(!objects[2].keys.contains_key(&3));
        assert!(objects[3].keys.is_empty());
        ed.undo();
        assert!(!ed.dirty());
        ed.key(true);
        assert!(ed.timing_warning);
        assert!(
            ed.state
                .scene
                .objects
                .iter()
                .all(|o| o.keys.contains_key(&3))
        );
        ed.key(false);
        assert!(
            ed.state
                .scene
                .objects
                .iter()
                .all(|o| !o.keys.contains_key(&3))
        );
        ed.state.scene.validate().unwrap();
        ed.undo();
        assert!(
            ed.state
                .scene
                .objects
                .iter()
                .all(|o| o.keys.contains_key(&3))
        );
    }

    #[test]
    fn invalid_offset_fails_atomically_and_edit_mode_targets_only_active() {
        let mut ed = tiles();
        ed.state.choose_all();
        ed.state.scene.objects[4].transform.position.x = 1e6;
        ed.duplicate();
        assert_eq!(ed.generation, 0);
        assert!(!ed.dirty());
        assert_eq!(ed.state.selection(), [0, 1, 2, 3, 4]);
        assert_eq!(ed.state.scene.objects.len(), 5);
        ed.mode = Mode::Edit;
        ed.key(true);
        assert_eq!(
            ed.state
                .scene
                .objects
                .iter()
                .filter(|o| !o.keys.is_empty())
                .count(),
            1
        );
        ed.remove();
        assert_eq!(ed.state.scene.objects.len(), 4);
        assert_eq!(ed.state.scene.objects[0].name, "Tile 1");
    }
}
