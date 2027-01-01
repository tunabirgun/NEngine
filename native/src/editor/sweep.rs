//! Apply a curve edit as a single transaction, including the modifier stack.
use super::*;
use crate::{
    flight::{Path, Target},
    sweep::Sweep,
};

fn next_name(scene: &Scene) -> String {
    let names: HashSet<_> = scene.objects.iter().map(|o| o.name.as_str()).collect();
    if !names.contains("Sweep") {
        return "Sweep".into();
    }
    // At most one occupied name per object.
    (1..=names.len() + 1)
        .map(|n| format!("Sweep.{n:03}"))
        .find(|name| !names.contains(name.as_str()))
        .unwrap()
}

// A snapshot can match several independent tracks. Only replace a track
// explicitly chosen in the current edit, never every object on the route.
pub(crate) fn sweep_tracks(scene: &Scene, id: usize) -> Vec<(Target, String)> {
    let Ok(path) = Path::from_sweep(scene, id) else {
        return vec![];
    };
    let matches = |route: &Path| {
        route.closed == path.closed
            && route.points.len() == path.points.len()
            && route
                .points
                .iter()
                .zip(&path.points)
                .all(|(a, b)| a.distance(*b) < 1e-5)
    };
    let mut tracks = Vec::new();
    for (i, o) in scene.objects.iter().enumerate() {
        if id != i && o.flight.as_deref().is_some_and(matches) {
            tracks.push((
                Target::Object(i),
                format!("{} · {} ({} keys)", i + 1, o.name, o.keys.len()),
            ));
        }
    }
    if scene.camera_flight.as_deref().is_some_and(matches) {
        tracks.push((
            Target::Camera,
            format!("Camera ({} keys)", scene.camera_keys.len()),
        ));
    }
    tracks
}

impl Editor {
    pub fn commit_sweep(
        &mut self,
        source: Option<usize>,
        stamp: u64,
        sweep: &Sweep,
        smooth: bool,
    ) -> Result<(), String> {
        self.update_sweep(source, stamp, sweep, smooth, None)
    }
    pub fn update_sweep(
        &mut self,
        source: Option<usize>,
        stamp: u64,
        sweep: &Sweep,
        smooth: bool,
        rebake: Option<Target>,
    ) -> Result<(), String> {
        if stamp != self.generation || source.is_some_and(|id| self.state.selected != Some(id)) {
            return Err("The project or selection changed. Reopen the sweep editor.".into());
        }
        if let Some(track) = rebake {
            let id = source.ok_or("Select an existing guide")?;
            if !sweep_tracks(&self.state.scene, id)
                .iter()
                .any(|(target, _)| *target == track)
            {
                return Err("This track no longer matches the original curve".into());
            }
        }
        let mut next = self.state.clone();
        if let Some(id) = source {
            let o = next.scene.objects.get_mut(id).ok_or("Select a sweep")?;
            let previous = o.sweep.as_deref().ok_or("Select an editable sweep")?;
            if o.rig.is_some()
                || o.cloth.is_some()
                || o.texture.is_some()
                || o.vertex_colors.is_some()
                || self.state.mask_count() != 0
            {
                return Err("Remove the rig, cloth, sculpt mask, vertex colors and image maps before reshaping a sweep".into());
            }
            if previous == sweep && o.smooth == smooth && rebake.is_none() {
                return Ok(());
            }
            // The saved mesh is authoritative. Check for geometry edits before
            // regenerating it, allowing only small platform rounding differences.
            let base = o.base.as_deref().unwrap_or(&o.mesh);
            let expected = previous.mesh()?;
            if expected.triangles != base.triangles
                || expected.positions.len() != base.positions.len()
                || expected
                    .positions
                    .iter()
                    .zip(&base.positions)
                    .any(|(a, b)| (*a - *b).abs().cmpgt(a.abs().max(Vec3::ONE) * 2e-5).any())
            {
                return Err(
                    "The mesh differs from the saved curve. Convert the sweep to keep the mesh."
                        .into(),
                );
            }
            let mesh = Arc::new(sweep.mesh()?);
            if o.modifiers.is_empty() {
                o.mesh = mesh;
            } else {
                o.base = Some(mesh);
                o.set_modifiers(o.modifiers.clone())?;
            }
            o.sweep = Some(Arc::new(sweep.clone()));
            o.smooth = smooth;
            next.components.clear();
            next.invalidate_mask();
            if let Some(target) = rebake {
                let route = Path::from_sweep(&next.scene, id)?;
                let track = match target {
                    Target::Object(i) => next.scene.objects[i].flight.as_deref(),
                    Target::Camera => next.scene.camera_flight.as_deref(),
                }
                .ok_or("The target has no saved motion path")?;
                // A fitted closed loop plays up to the frame before its
                // duplicate endpoint. Preserve that convention on toggles.
                let fitted =
                    track.start == 1 && track.duration + u32::from(!track.closed) == next.scene.end;
                if fitted
                    && route.closed != track.closed
                    && route.duration + u32::from(!route.closed) != next.scene.end
                {
                    return Err(
                        "A closed route needs 3–4096 frames. Adjust End or keep the original keys."
                            .into(),
                    );
                }
                let path = Path {
                    duration: if fitted && route.closed != track.closed {
                        route.duration
                    } else {
                        track.duration
                    },
                    points: route.points,
                    closed: route.closed,
                    ..track.clone()
                };
                crate::flight::apply(&mut next.scene, target, &path)?;
            }
        } else {
            let mut o = Object::new(&next_name(&next.scene), sweep.mesh()?, smooth);
            o.sweep = Some(Arc::new(sweep.clone()));
            o.transform.position = next.scene.camera.target;
            let id = next.scene.objects.len();
            next.scene.objects.push(o);
            next.select(Some(id));
        }
        next.scene.validate()?;
        crate::files::check_project_size(&next.scene)?;
        let before = std::mem::replace(&mut self.state, next);
        self.record(before, false);
        self.mode = Mode::Object;
        self.status = if rebake.is_some() {
            "Sweep and motion updated · Undo restores both"
        } else {
            "Sweep · Object → Edit sweep to adjust the curve"
        }
        .into();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cut::Clip, files, modifiers::Modifier, sweep::Profile};

    #[test]
    fn removing_cloth_preserves_the_original_sweep_but_freezing_bakes_it() {
        let mut ed = Editor::new(Scene::empty());
        let sweep = Sweep::default();
        ed.commit_sweep(None, 0, &sweep, true).unwrap();
        let object = ed.state.active_mut().unwrap();
        let original = object.mesh.clone();
        crate::cloth::attach(object, vec![]).unwrap();
        object.remove_cloth();
        assert_eq!(object.sweep.as_deref(), Some(&sweep));
        assert!(
            object.base.is_none() && object.cloth.is_none() && Arc::ptr_eq(&object.mesh, &original)
        );
        crate::cloth::attach(object, vec![]).unwrap();
        object.bake();
        assert!(object.sweep.is_none());
    }

    #[test]
    fn changing_curve_closure_keeps_an_exact_timeline_fit() {
        let mut ed = Editor::new(Scene::empty());
        let mut sweep = Sweep {
            points: vec![Vec3::X, Vec3::Y, -Vec3::X, -Vec3::Y],
            ..Sweep::default()
        };
        ed.commit_sweep(None, 0, &sweep, true).unwrap();
        let s = &mut ed.state.scene;
        s.objects.push(Object::new("Traveler", Mesh::cube(), false));
        let path = Path::from_sweep(s, 0).unwrap();
        let target = Target::Object(1);
        crate::flight::apply(s, target, &path).unwrap();
        for closed in [true, false] {
            sweep.closed = closed;
            ed.update_sweep(Some(0), ed.generation, &sweep, true, Some(target))
                .unwrap();
            let scene = &ed.state.scene;
            assert_eq!(scene.end, 120);
            let keys = &scene.objects[1].keys;
            assert_ne!(keys[&1].position, keys[&120].position);
            assert_eq!(keys.contains_key(&121), closed);
            if closed {
                assert_eq!(keys[&1].position, keys[&121].position);
            }
        }
    }

    #[test]
    fn closing_a_track_outside_the_loop_budget_keeps_the_original_keys() {
        for end in [2, 4097] {
            let mut scene = Scene::empty();
            scene.end = end;
            let mut ed = Editor::new(scene);
            let mut sweep = Sweep {
                points: vec![Vec3::X, Vec3::Y, -Vec3::X, -Vec3::Y],
                ..Sweep::default()
            };
            ed.commit_sweep(None, 0, &sweep, true).unwrap();
            let s = &mut ed.state.scene;
            s.objects.push(Object::new("Traveler", Mesh::cube(), false));
            let path = Path::from_sweep(s, 0).unwrap();
            let target = Target::Object(1);
            crate::flight::apply(s, target, &path).unwrap();
            let original = s.objects[1].keys.clone();
            sweep.closed = true;
            let result = ed.update_sweep(Some(0), ed.generation, &sweep, true, Some(target));
            assert!(result.unwrap_err().contains("3–4096"));
            assert_eq!(*ed.state.scene.objects[1].keys, *original);
            assert!(!ed.state.active().unwrap().sweep.as_ref().unwrap().closed);
        }
    }

    #[test]
    fn guide_and_one_chosen_track_rebuild_or_fail_as_a_unit() {
        let mut ed = Editor::new(Scene::empty());
        let mut sweep = Sweep::default();
        ed.commit_sweep(None, 0, &sweep, true).unwrap();
        let s = &mut ed.state.scene;
        let mut path = Path::from_sweep(s, 0).unwrap();
        path.start = 5;
        path.duration = 90;
        path.ease = true;
        path.bank = 23.;
        for i in 1..=2 {
            s.objects.push(Object::new("Traveler", Mesh::cube(), false));
            crate::flight::apply(s, Target::Object(i), &path).unwrap();
        }
        let initial = s.objects[1].keys.clone();
        assert_eq!(sweep_tracks(s, 0).len(), 2);
        sweep.points[0].y += 0.75;
        ed.update_sweep(
            Some(0),
            ed.generation,
            &sweep,
            true,
            Some(Target::Object(1)),
        )
        .unwrap();
        let objects = &ed.state.scene.objects;
        assert_eq!(*objects[2].keys, *initial);
        let rebaked = objects[1].flight.as_ref().unwrap();
        assert_eq!(rebaked.bank, 23.);
        assert!(rebaked.ease);
        assert_eq!(
            objects[1].keys[&5].position,
            sweep.points[0] + ed.state.scene.camera.target
        );
        assert_eq!(sweep_tracks(&ed.state.scene, 0).len(), 1);
        ed.undo();
        assert_eq!(*ed.state.scene.objects[1].keys, *initial);
        let before = ed.state.scene.objects[0].mesh.clone();
        let generation = ed.generation;
        ed.state.scene.objects[1].body = crate::dynamics::Body::fixed_sphere();
        assert!(
            ed.update_sweep(Some(0), generation, &sweep, true, Some(Target::Object(1)))
                .is_err()
        );
        assert_eq!(ed.generation, generation);
        assert!(Arc::ptr_eq(&before, &ed.state.scene.objects[0].mesh));
        assert_eq!(*ed.state.scene.objects[1].keys, *initial);
    }

    #[test]
    fn sweep_update_preserves_motion_material_and_modifier_order_with_undo() {
        let mut ed = Editor::new(Scene::empty());
        let mut draft = Sweep::default();
        ed.commit_sweep(None, 0, &draft, true).unwrap();
        let o = ed.state.active_mut().unwrap();
        o.set_modifiers(vec![Modifier::Mirror { axis: 0 }]).unwrap();
        o.material.roughness = 0.17;
        o.keys.insert(1, o.transform);
        let original = o.mesh.clone();
        draft.radius *= 0.7;
        draft.profile = Profile::Rectangle;
        ed.commit_sweep(Some(0), ed.generation, &draft, false)
            .unwrap();
        let o = ed.state.active().unwrap();
        let source = draft.mesh().unwrap();
        assert_eq!(o.base.as_deref(), Some(&source));
        assert_eq!(o.mesh.triangles.len(), 2 * source.triangles.len());
        assert_eq!(o.material.roughness, 0.17);
        assert_eq!(o.keys[&1], o.transform);
        assert!(!o.smooth);
        ed.undo();
        assert!(Arc::ptr_eq(&original, &ed.state.active().unwrap().mesh));
        ed.redo();
        assert_eq!(ed.state.active().unwrap().sweep.as_deref(), Some(&draft));
        ed.state.active_mut().unwrap().bake();
        assert!(ed.state.active().unwrap().sweep.is_none());
    }

    #[test]
    fn saved_curves_reopen_and_rebuild_without_losing_selection() {
        let mut ed = Editor::new(Scene::empty());
        let mut draft = Sweep::default();
        for _ in 0..2 {
            ed.commit_sweep(None, ed.generation, &draft, true).unwrap();
        }
        assert_eq!(ed.state.selected, Some(1));
        assert_eq!(ed.state.active().unwrap().name, "Sweep.001");
        let scene = ed.state.scene;
        assert_eq!(Clip::new("Curve".into(), scene.clone()).scene.version, 17);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Coil.noetic");
        files::save(&scene, &file, false).unwrap();
        let mut ed = Editor::new(files::load(&file).unwrap());
        assert_eq!(ed.state.scene.version, 17);
        assert_eq!(ed.state.active().unwrap().sweep.as_deref(), Some(&draft));
        draft.taper = 0.5;
        ed.commit_sweep(Some(0), 0, &draft, true).unwrap();
        assert_eq!(ed.state.selected, Some(0));
        assert_eq!(*ed.state.scene.objects[0].mesh, draft.mesh().unwrap());
        assert_ne!(
            ed.state.scene.objects[0].mesh,
            ed.state.scene.objects[1].mesh
        );
    }

    #[test]
    fn large_offset_on_one_axis_cannot_hide_mesh_edits_on_another() {
        let mut ed = Editor::new(Scene::empty());
        let mut sweep = Sweep {
            points: vec![Vec3::X * 100000., Vec3::X * 100004.],
            ..Default::default()
        };
        ed.commit_sweep(None, 0, &sweep, true).unwrap();
        Arc::make_mut(&mut ed.state.active_mut().unwrap().mesh).positions[0].y += 0.25;
        sweep.radius = 0.4;
        assert!(
            ed.commit_sweep(Some(0), ed.generation, &sweep, true)
                .is_err()
        );
    }

    #[test]
    fn stale_or_invalid_updates_leave_geometry_and_history_untouched() {
        let mut ed = Editor::new(Scene::empty());
        let mut draft = Sweep::default();
        ed.commit_sweep(None, 0, &draft, true).unwrap();
        let generation = ed.generation;
        let original = ed.state.active().unwrap().mesh.clone();
        ed.edit(Edit::Subdivide(false));
        assert_eq!(ed.generation, generation);
        assert!(ed.commit_sweep(Some(0), 0, &draft, false).is_err());
        draft.radius = 0.;
        assert!(ed.commit_sweep(Some(0), generation, &draft, false).is_err());
        assert!(Arc::ptr_eq(&original, &ed.state.active().unwrap().mesh));
        draft.radius = 0.2;
        Arc::make_mut(&mut ed.state.active_mut().unwrap().mesh).positions[0].x += 0.1;
        assert!(ed.commit_sweep(Some(0), generation, &draft, true).is_err());
        assert_eq!(ed.generation, generation);
        ed.undo();
        assert!(ed.state.scene.objects.is_empty());
    }
}
