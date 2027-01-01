//! Collection edits never reorder objects. All references to object indices,
//! geometry, animation tracks and sculpt masks survive a branch move.
use super::*;
use crate::scene::{in_collection, validate_collection};

impl Editor {
    fn collection_members(&self, branch: &str) -> Result<Vec<usize>, String> {
        validate_collection(branch)?;
        let ids: Vec<_> = self
            .state
            .scene
            .objects
            .iter()
            .enumerate()
            .filter(|(i, _)| self.local().is_none_or(|ids| ids.contains(i)))
            .filter_map(|(i, o)| in_collection(&o.collection, branch).then_some(i))
            .collect();
        if ids.is_empty() {
            return Err("This collection has no objects".into());
        }
        Ok(ids)
    }

    fn commit_collection(&mut self, next: State) -> Result<(), String> {
        next.scene.validate()?;
        crate::files::check_project_size(&next.scene)?;
        self.finish();
        let before = std::mem::replace(&mut self.state, next);
        self.record(before, false);
        Ok(())
    }

    pub fn assign_collection(&mut self, path: &str) -> Result<usize, String> {
        validate_collection(path)?;
        let mut ids = self.state.selection();
        if ids.is_empty() {
            return Err("Select visible objects to move".into());
        }
        ids.retain(|&i| self.state.scene.objects[i].collection != path);
        if ids.is_empty() {
            return Ok(0);
        }
        let mut next = self.state.clone();
        for &i in &ids {
            path.clone_into(&mut next.scene.objects[i].collection);
        }
        self.commit_collection(next)?;
        Ok(ids.len())
    }

    pub fn move_collection(&mut self, from: &str, to: &str) -> Result<usize, String> {
        if self.local().is_some() {
            return Err("Exit Local View to rename an entire collection".into());
        }
        validate_collection(to)?;
        if from.is_empty() || to.is_empty() {
            return Err("Use a named collection for both source and destination".into());
        }
        let ids = self.collection_members(from)?;
        if from == to {
            return Ok(0);
        }
        if in_collection(to, from) {
            return Err("A collection cannot move inside itself".into());
        }
        // A path can already exist even if its only objects live in children.
        if self
            .state
            .scene
            .objects
            .iter()
            .any(|o| in_collection(&o.collection, to))
        {
            return Err("That collection already exists".into());
        }
        let mut next = self.state.clone();
        for &i in &ids {
            let path = &mut next.scene.objects[i].collection;
            path.replace_range(..from.len(), to);
            validate_collection(path)?;
        }
        self.commit_collection(next)?;
        Ok(ids.len())
    }

    /// Set each member's visible flag explicitly, including nested members.
    pub fn show_collection(&mut self, branch: &str, visible: bool) -> Result<usize, String> {
        let mut ids = self.collection_members(branch)?;
        ids.retain(|&i| self.state.scene.objects[i].visible != visible);
        if ids.is_empty() {
            return Ok(0);
        }
        let mut next = self.state.clone();
        for &i in &ids {
            next.scene.objects[i].visible = visible;
        }
        if !visible {
            // All flags have changed before choosing a new active object.
            for &i in &ids {
                next.deselect(i);
            }
        }
        let switched = self.state.selected != next.selected;
        self.commit_collection(next)?;
        if switched {
            self.mode = Mode::Object;
        }
        Ok(ids.len())
    }

    /// Selection alone does not change the document or its undo history.
    pub fn select_collection(&mut self, branch: &str) -> Result<usize, String> {
        let mut ids = self.collection_members(branch)?;
        ids.retain(|&i| self.state.scene.objects[i].visible);
        if ids.is_empty() {
            return Err("Show at least one object in the collection first".into());
        }
        self.finish();
        self.mode = Mode::Object;
        self.state.select_visible(ids.iter().copied());
        Ok(ids.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        cut::{Clip, Cut, Layer},
        files,
    };

    fn fixture(paths: &[&str]) -> Editor {
        let mut scene = Scene::empty();
        for path in paths {
            let mut o = Object::new("Part", Mesh::cube(), false);
            o.collection = (*path).to_owned();
            scene.objects.push(o);
        }
        Editor::new(scene)
    }

    fn paths(ed: &Editor) -> Vec<&str> {
        ed.state
            .scene
            .objects
            .iter()
            .map(|o| o.collection.as_str())
            .collect()
    }

    #[test]
    fn collection_validation_uses_unicode_names_and_whole_components() {
        for path in ["", "Çark/Ön yüz", "駆動/羽根", "1/2/3/4/5/6/7/8"] {
            validate_collection(path).unwrap();
        }
        validate_collection(&"💡".repeat(64)).unwrap();
        assert!(validate_collection(&"💡".repeat(65)).is_err());
        for path in [
            "/Arm",
            "Arm/",
            "A//B",
            "A/ B",
            "A /B",
            "A/\u{2003}",
            "A\0B",
            "A\nB",
            "1/2/3/4/5/6/7/8/9",
        ] {
            assert!(validate_collection(path).is_err(), "{path:?}");
            assert!(fixture(&[path]).state.scene.validate().is_err());
        }
        assert!(in_collection("Motor/Rotor", "Motor"));
        assert!(in_collection("Motor", "Motor"));
        assert!(in_collection("Motor", ""));
        assert!(!in_collection("Motorized/Body", "Motor"));
    }

    #[test]
    fn assignment_uses_visible_selection_and_can_return_to_root() {
        let mut ed = fixture(&["", "Cabin", "Cabin/Lights", "Cabin"]);
        ed.state.select_visible([0, 1, 2]);
        ed.state.scene.objects[1].visible = false;
        let mesh = ed.state.scene.objects[2].mesh.clone();
        assert!(ed.assign_collection("Outside//Lights").is_err());
        assert_eq!(ed.assign_collection("Cabin/Lights").unwrap(), 1);
        assert_eq!(
            paths(&ed),
            ["Cabin/Lights", "Cabin", "Cabin/Lights", "Cabin"]
        );
        assert_eq!(ed.assign_collection("Cabin/Lights").unwrap(), 0);
        assert_eq!(ed.generation, 1);
        assert_eq!(ed.assign_collection("").unwrap(), 2);
        assert_eq!(paths(&ed), ["", "Cabin", "", "Cabin"]);
        assert!(Arc::ptr_eq(&mesh, &ed.state.scene.objects[2].mesh));
        ed.undo();
        ed.undo();
        assert_eq!(paths(&ed), ["", "Cabin", "Cabin/Lights", "Cabin"]);
        assert!(!ed.dirty());
    }

    #[test]
    fn implicit_branch_rename_is_atomic_and_includes_hidden_descendants() {
        let mut ed = fixture(&["A/Leaf", "A/Child/Deep", "AB", "Shelf/Other"]);
        ed.state.scene.objects[1].visible = false;
        let snapshot = paths(&ed).into_iter().map(String::from).collect::<Vec<_>>();
        for (from, to) in [
            ("", "Root"),
            ("A", ""),
            ("Missing", "Next"),
            ("A", "A/Inside"),
            ("A", "Shelf"),
            ("A", "AB"),
            ("A", "Ö//Leaf"),
            ("A", "1/2/3/4/5/6/7"),
        ] {
            assert!(ed.move_collection(from, to).is_err(), "{from} -> {to}");
            assert_eq!(paths(&ed), snapshot);
        }
        assert_eq!(ed.move_collection("A", "A").unwrap(), 0);
        assert_eq!(ed.generation, 0);
        assert_eq!(ed.move_collection("A", "Shelf/Şaft").unwrap(), 2);
        assert_eq!(
            paths(&ed),
            [
                "Shelf/Şaft/Leaf",
                "Shelf/Şaft/Child/Deep",
                "AB",
                "Shelf/Other"
            ]
        );
        assert!(!ed.state.scene.objects[1].visible);
        ed.undo();
        assert_eq!(paths(&ed), snapshot);
        ed.redo();
        assert_eq!(ed.move_collection("Shelf/Şaft", "Shaft").unwrap(), 2);
        assert_eq!(
            paths(&ed),
            ["Shaft/Leaf", "Shaft/Child/Deep", "AB", "Shelf/Other"]
        );
    }

    #[test]
    fn visibility_and_selection_follow_the_subtree_and_restore_in_one_undo() {
        let mut ed = fixture(&["Engine", "Engine/Rotor", "Engine/Case", "Engines", ""]);
        ed.state.scene.objects[2].visible = false;
        assert_eq!(ed.select_collection("Engine").unwrap(), 2);
        assert_eq!(ed.state.selection(), [0, 1]);
        assert!(!ed.dirty());
        ed.state.select_visible([0, 1, 3]);
        assert_eq!(ed.show_collection("Engine", false).unwrap(), 2);
        assert_eq!(ed.state.selected, Some(3));
        assert_eq!(ed.state.selection(), [3]);
        assert!(ed.select_collection("Engine").is_err());
        assert_eq!(ed.state.selected, Some(3));
        assert_eq!(ed.show_collection("Engine", false).unwrap(), 0);
        ed.undo();
        assert_eq!(ed.state.selection(), [0, 1, 3]);
        assert_eq!(ed.state.selected, Some(0));
        assert!(!ed.state.scene.objects[2].visible);
        assert!(!ed.dirty());
        ed.redo();
        assert_eq!(ed.show_collection("Engine", true).unwrap(), 3);
        assert_eq!(ed.state.selection(), [3]);
        assert_eq!(ed.select_collection("").unwrap(), 5);
        assert_eq!(ed.show_collection("", false).unwrap(), 5);
        assert!(ed.state.selected.is_none() && ed.state.others.is_empty());
    }

    #[test]
    fn duplicate_and_face_separation_inherit_membership() {
        let mut ed = fixture(&["Rig/Arm"]);
        ed.duplicate();
        assert_eq!(paths(&ed), ["Rig/Arm", "Rig/Arm"]);
        ed.mode = Mode::Edit;
        ed.state.select_component(0, Vec3::ZERO, false);
        ed.assemble_mesh(MeshOperation::SelectedFaces).unwrap();
        assert_eq!(paths(&ed), ["Rig/Arm", "Rig/Arm", "Rig/Arm"]);
        ed.undo();
        assert_eq!(paths(&ed), ["Rig/Arm", "Rig/Arm"]);
    }

    #[test]
    fn project_and_embedded_sources_upgrade_only_when_collections_are_used() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Engine.noetic");
        let mut ed = fixture(&["", ""]);
        files::save(&ed.state.scene, &path, false).unwrap();
        let original = files::load(&path).unwrap();
        assert_eq!(original.version, 1);
        assert!(
            !std::fs::read_to_string(&path)
                .unwrap()
                .contains("\"collection\"")
        );
        assert!(original.objects[0].collection.is_empty());
        ed.assign_collection("Motor/Çark").unwrap();
        files::save(&ed.state.scene, &path, true).unwrap();
        let loaded = files::load(&path).unwrap();
        assert_eq!(loaded.version, 18);
        assert_eq!(loaded.objects[0].collection, "Motor/Çark");
        assert!(loaded.objects[1].collection.is_empty());

        let mut cut = Cut::default();
        cut.clips.push(Clip::new("Root".into(), original));
        cut.clips
            .push(Clip::new("Motor".into(), ed.state.scene.clone()));
        assert_eq!(cut.clips[1].scene.version, 18);
        cut.layers.push(Layer {
            clip: cut.clips[0].clone(),
            settings: Default::default(),
        });
        Arc::make_mut(&mut cut.layers[0].clip.scene).objects[0].collection =
            loaded.objects[0].collection.clone();
        let edit = dir.path().join("Assembly.noeticcut");
        cut.save(&edit, false).unwrap();
        let restored = Cut::load(&edit).unwrap();
        assert_eq!(restored.clips[0].scene.version, 6);
        for clip in [&restored.clips[1], &restored.layers[0].clip] {
            assert_eq!(clip.scene.version, 18);
            assert_eq!(clip.scene.objects[0].collection, "Motor/Çark");
        }
        let mut malformed = serde_json::to_value(&ed.state.scene).unwrap();
        malformed["objects"][0]["collection"] = "Bad//Path".into();
        std::fs::write(&path, serde_json::to_vec(&malformed).unwrap()).unwrap();
        assert!(files::load(&path).is_err());
    }
}
