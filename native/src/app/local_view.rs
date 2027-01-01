//! Inspection-only isolation. The camera, exports and saved project always
//! use the original document, including its object visibility and emitter.
use super::*;

pub(super) fn select_visible(ed: &mut Editor) {
    if let Some(members) = ed.local() {
        let indices = members.iter().copied().collect::<Vec<_>>();
        ed.state.select_visible(indices);
    } else {
        ed.state.choose_all();
    }
}

pub(super) fn badge(ui: &mut Ui, count: usize, camera: bool) -> bool {
    let label = if camera {
        "Full camera · Exit Local View".to_owned()
    } else {
        format!("Local View · {count} · Exit")
    };
    let button =
        Button::new(RichText::new(label).color(GOLD).strong()).fill(Color32::from_rgb(70, 54, 34));
    ui.add(button)
        .on_hover_text(
            "Return to the previous view (/). Camera preview and exports always include the full scene.",
        )
        .clicked()
}

fn toggle(ed: &mut Editor, aspect: f32) -> Result<(), String> {
    if ed.local().is_some() {
        ed.exit_local();
        ed.status = "Returned to the full scene".into();
        return Ok(());
    }
    ed.enter_local()?;
    let mut bounds = (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY));
    for &index in ed.local().unwrap() {
        let (lo, hi) = ed.state.scene.objects[index].bounds();
        bounds = (bounds.0.min(lo), bounds.1.max(hi));
    }
    let mut view = ed.view();
    view.frame(bounds, aspect);
    ed.inspection = Some(view);
    ed.status.clear();
    Ok(())
}

impl App {
    // Retain the original collection path and search while working with
    // an independent list of isolated objects.
    fn sync_outliner(&mut self) {
        if self.ed.local().is_some() {
            if self.global_outliner.is_none() {
                self.global_outliner = Some(std::mem::take(&mut self.outliner));
            }
        } else if let Some(list) = self.global_outliner.take() {
            self.outliner = list;
        }
    }

    pub(super) fn sync_local_view(&mut self) {
        self.ed.sync_local();
        self.sync_outliner();
    }

    pub(super) fn toggle_local_view(&mut self) {
        self.controls.end_sculpt(&mut self.ed);
        self.controls.marquee = None;
        self.paint_target = None;
        self.paint.end_stroke();
        self.playing = false;
        if let Err(message) = toggle(&mut self.ed, self.aspect) {
            self.ed.status = message;
            return;
        }
        self.sync_outliner();
        self.camera_preview = false;
        self.last_draw = None;
        self.refinement.reset();
        self.ctx.request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Object;

    #[test]
    fn local_view_frames_the_whole_group_and_restores_the_previous_orbit() {
        let mut scene = Scene::empty();
        for x in [-1., 5., 100.] {
            let mut part = Object::new("Part", Mesh::cube(), false);
            part.transform.position.x = x;
            scene.objects.push(part);
        }
        let mut ed = Editor::new(scene);
        ed.state.select_visible([0, 1]);
        let mut previous = ed.view();
        previous.target = Vec3::Y;
        previous.distance = 28.;
        ed.inspection = Some(previous);
        toggle(&mut ed, 1.5).unwrap();
        assert_eq!(ed.view().target, Vec3::X * 2.);
        assert_eq!(ed.view().yaw, previous.yaw);
        assert!(ed.view().distance < previous.distance);
        ed.inspection.as_mut().unwrap().pitch = 0.2;
        ed.state.select(None);
        toggle(&mut ed, 1.5).unwrap();
        assert_eq!(ed.inspection, Some(previous));
        assert!(!ed.dirty());
        assert!(toggle(&mut ed, 1.5).is_err());
        assert_eq!(ed.inspection, Some(previous));
    }

    #[test]
    fn local_view_exit_badge_is_clickable_in_both_views() {
        for (camera, label) in [
            (false, "Local View · 2 · Exit"),
            (true, "Full camera · Exit Local View"),
        ] {
            let ctx = Context::default();
            let run = |events| {
                let mut clicked = false;
                let mut output = ctx.run_ui(
                    RawInput {
                        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(360., 90.))),
                        events,
                        ..Default::default()
                    },
                    |ui| {
                        clicked |= badge(ui, 2, camera);
                    },
                );
                output.textures_delta.clear();
                let pos = output
                    .shapes
                    .iter()
                    .find_map(|s| match &s.shape {
                        Shape::Text(t) if t.galley.text() == label => {
                            Some(t.visual_bounding_rect().center())
                        }
                        _ => None,
                    })
                    .unwrap();
                (pos, clicked)
            };
            let (pos, clicked) = run(vec![]);
            assert!(!clicked);
            for pressed in [true, false] {
                let (_, clicked) = run(vec![
                    Event::PointerMoved(pos),
                    Event::PointerButton {
                        pos,
                        pressed,
                        button: PointerButton::Primary,
                        modifiers: Modifiers::NONE,
                    },
                ]);
                assert_eq!(clicked, !pressed);
            }
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn local_view_removes_the_occluder_only_in_the_draft() {
        let mut scene = Scene::empty();
        scene.energy = 0.;
        scene.ambient = 0.;
        scene.grid = false;
        scene.camera.target = Vec3::ZERO;
        scene.camera.distance = 7.;
        scene.camera.pitch = 0.;
        scene.camera.yaw = 0.;
        scene.export_samples = 1;
        for (z, color) in [(0., Vec3::Y), (2.5, Vec3::X)] {
            let mut part = Object::new("Part", Mesh::cube(), false);
            part.transform.position.z = z;
            part.material.color = color;
            part.material.emission = 1.;
            scene.objects.push(part);
        }
        let mut ed = Editor::new(scene);
        ed.state.select(Some(0));
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = gpu::Renderer::new(&device);
        let export = |r: &mut gpu::Renderer, ed: &Editor| {
            r.export_pixels(&device, &queue, &ed.state.scene, 96, 64)
                .unwrap()
        };
        let before = export(&mut renderer, &ed);
        let center = (32 * 96 + 48) * 4;
        assert!(before[center] > before[center + 1]);
        toggle(&mut ed, 1.5).unwrap();
        let mut preview = |camera| {
            let (scene, members) = ed.draft(camera);
            let tex = renderer.draft(&device, &queue, scene, [96, 64], members);
            renderer.readback(&device, &queue, &tex).unwrap()
        };
        let isolated = preview(false);
        assert!(isolated[center] < isolated[center + 1]);
        assert_eq!(before, preview(true));
        assert_eq!(before, export(&mut renderer, &ed));
    }
}
