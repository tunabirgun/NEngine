use super::*;
use crate::lettering::{Align, Font, Geometry, Output, Title};
use std::sync::Arc;

pub(super) struct Typesetter {
    edit: Option<(usize, u64)>,
    title: Title,
    output: Output,
    view: preview::Preview,
    built: Option<Title>,
    geometry: Option<Result<Geometry, String>>,
    error: Option<String>,
}

impl Typesetter {
    fn new(device: &wgpu::Device, title: Title, edit: Option<(usize, u64)>) -> Self {
        let mut view = preview::Preview::new(device);
        view.yaw = 0.18;
        view.pitch = 0.12;
        Self {
            title,
            edit,
            view,
            output: Output::Text,
            built: None,
            geometry: None,
            error: None,
        }
    }
    fn show(&mut self, ui: &mut Ui, gpu: &RenderState, ed: &mut Editor) -> bool {
        let width = (ui.ctx().content_rect().width() - 52.).clamp(300., 640.);
        ui.set_width(width);
        ui.heading(if self.edit.is_some() {
            "Edit 3D text"
        } else {
            "Add 3D text"
        });
        ui.add(
            TextEdit::multiline(&mut self.title.text)
                .desired_rows(2)
                .desired_width(width)
                .char_limit(256)
                .hint_text("Type a title"),
        );
        ui.horizontal_wrapped(|ui| {
            ui.selectable_value(&mut self.title.font, Font::Ubuntu, "Ubuntu Light");
            ui.selectable_value(&mut self.title.font, Font::Hack, "Hack Regular");
            ui.separator();
            for (value, label) in [
                (Align::Left, "Left"),
                (Align::Center, "Center"),
                (Align::Right, "Right"),
            ] {
                ui.selectable_value(&mut self.title.align, value, label);
            }
        });
        ui.horizontal_wrapped(|ui| {
            for (value, prefix, range) in [
                (&mut self.title.size, "Size ", 0.05..=100.),
                (&mut self.title.depth, "Depth ", 0.005..=2.),
                (&mut self.title.tracking, "Tracking ", -0.1..=1.),
                (&mut self.title.leading, "Line spacing ", 0.5..=3.),
            ] {
                ui.add(
                    DragValue::new(value)
                        .prefix(prefix)
                        .range(range)
                        .speed(0.005),
                );
            }
        });
        let (area, response) = ui.allocate_exact_size(vec2(width, width * 0.4), Sense::drag());
        let modified = self.built.as_ref() != Some(&self.title);
        if modified {
            self.geometry = Some(self.title.build());
            self.built = Some(self.title.clone());
            self.error = None;
        }
        if response.dragged() {
            self.view.yaw = (self.view.yaw - response.drag_delta().x * 0.012).clamp(-1.48, 1.48);
            self.view.pitch =
                (self.view.pitch + response.drag_delta().y * 0.012).clamp(-1.48, 1.48);
        }
        ui.painter().rect_filled(area, 4., INK);
        let geometry = match &self.geometry {
            Some(Ok(g)) => {
                if modified || response.dragged() {
                    self.error = self
                        .view
                        .update(ui.ctx(), gpu, g.mesh.clone(), false, [800, 320])
                        .err();
                }
                if let Some(t) = &self.view.texture {
                    ui.painter().image(
                        t.id(),
                        area,
                        Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                        Color32::WHITE,
                    );
                }
                ui.weak(format!(
                    "{} letter groups · {} triangles · Drag to orbit",
                    g.count(),
                    g.mesh.triangles.len()
                ));
                Some(g)
            }
            Some(Err(message)) => {
                ui.colored_label(GOLD, message);
                None
            }
            None => None,
        };
        if self.edit.is_none() {
            ui.horizontal_wrapped(|ui| {
                ui.selectable_value(&mut self.output, Output::Text, "Editable title");
                ui.selectable_value(&mut self.output, Output::Letters, "Separate letters");
                ui.selectable_value(&mut self.output, Output::Cascade, "Cascade");
            });
        }
        ui.weak(match self.output{
            Output::Text if self.edit.is_some()=>"Apply replaces the mesh, including manual shape edits. The material and transform keys stay intact.",
            Output::Text=>"One mesh. Change the wording later in Object → Edit 3D text.",
            Output::Letters=>"Create separate meshes with centered pivots. Text settings are baked.",
            Output::Cascade=>"Create letter meshes with staggered rise and rotation keys. Play from frame 1.",
        });
        if let Some(message) = &self.error {
            ui.colored_label(GOLD, message);
        }
        ui.separator();
        ui.horizontal(|ui| {
            let label = if self.edit.is_some() {
                "Apply text"
            } else {
                "Create"
            };
            if ui
                .add_enabled(
                    geometry.is_some(),
                    Button::new(RichText::new(label).color(GOLD)),
                )
                .clicked()
                && let Some(geometry) = geometry
            {
                match commit(ed, self.edit, &self.title, geometry, self.output) {
                    Ok(()) => return true,
                    Err(message) => self.error = Some(message),
                }
            }
            ui.button("Cancel").clicked()
        })
        .inner
    }
}

fn commit(
    ed: &mut Editor,
    edit: Option<(usize, u64)>,
    title: &Title,
    geometry: &Geometry,
    output: Output,
) -> Result<(), String> {
    let previous = ed.generation;
    if let Some((id, stamp)) = edit {
        if ed.state.selected != Some(id) || stamp != previous {
            return Err("Select the title again to update it".into());
        }
        let obj = ed.state.active().ok_or("Select a text object")?;
        if obj.base.is_some()
            || obj.texture.is_some()
            || obj.vertex_colors.is_some()
            || ed.state.mask_count() > 0
        {
            return Err("Apply modifiers, bake deformations and clear masks, vertex colors and image maps first".into());
        }
        ed.change(|s| {
            s.components.clear();
            s.invalidate_mask();
            let o = &mut s.scene.objects[id];
            if let Some(old) = &o.lettering
                && o.name == old.text.split_whitespace().collect::<Vec<_>>().join(" ")
            {
                o.name = title.text.split_whitespace().collect::<Vec<_>>().join(" ");
            }
            o.mesh = Arc::new(geometry.mesh.clone());
            o.lettering = Some(Arc::new(title.clone()));
        });
    } else {
        let origin = ed.state.scene.camera.target;
        let mut objects = geometry.objects(title, output, origin);
        for obj in &mut objects {
            obj.transform = obj.at(ed.state.scene.frame);
        }
        ed.change(|s| {
            let first = s.scene.objects.len();
            if output == Output::Cascade {
                s.scene.end = s.scene.end.max(13 + 2 * (objects.len() - 1) as u32);
            }
            s.scene.objects.extend(objects);
            s.select(Some(first));
        });
    }
    if previous == ed.generation {
        return Err(ed.status.clone());
    }
    ed.mode = Mode::Object;
    ed.status = match output {
        Output::Cascade => "Letter animation added · play from frame 1",
        Output::Letters => "Letters added with independent pivots",
        Output::Text => "Editable text · Object → Edit 3D text",
    }
    .into();
    Ok(())
}

impl App {
    pub(super) fn typeset(&mut self, edit: bool) {
        let (title, source) = if edit {
            let Some(id) = self.ed.state.selected else {
                return;
            };
            let Some(text) = &self.ed.state.scene.objects[id].lettering else {
                return;
            };
            ((**text).clone(), Some((id, self.ed.generation)))
        } else {
            (Title::default(), None)
        };
        self.add_menu = false;
        self.playing = false;
        self.typesetter = Some(Typesetter::new(&self.gpu.device, title, source));
    }
    pub(super) fn text_dialog(&mut self, ctx: &Context) {
        let Some(mut tool) = self.typesetter.take() else {
            return;
        };
        let modal = Modal::new(Id::unique("3D text"))
            .show(ctx, |ui| tool.show(ui, &self.gpu, &mut self.ed));
        if modal.inner {
            self.tab = Tab::Object;
        } else if !modal.should_close() {
            self.typesetter = Some(tool);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn title_conversion_preserves_outlines_pivots_and_transforms() {
        let mut failures = Vec::new();
        for font in [Font::Ubuntu, Font::Hack] {
            for ch in ('!'..='~').chain("ÇçĞğİıÖöŞşÜüÉé".chars()) {
                let t = Title {
                    text: ch.to_string(),
                    font,
                    ..Default::default()
                };
                if let Err(e) = t.build() {
                    failures.push(format!("{font:?} {ch} {e}"))
                }
            }
        }
        assert!(failures.is_empty(), "{failures:#?}");
        let title = Title {
            text: "B8 O\nİzmir".into(),
            ..Default::default()
        };
        let g = title.build().unwrap();
        for output in [Output::Text, Output::Cascade, Output::Letters] {
            let mut ed = Editor::new(Scene::empty());
            ed.state.scene.camera.target = Vec3::ZERO;
            commit(&mut ed, None, &title, &g, output).unwrap();
            let file = tempfile::tempdir().unwrap();
            let path = file.path().join("Title.noetic");
            files::save(&ed.state.scene, &path, false).unwrap();
            let mut reloaded = files::load(&path).unwrap();
            assert_eq!(reloaded.version == 10, output == Output::Text);
            assert_eq!(
                reloaded.objects[0].lettering.is_some(),
                output == Output::Text
            );
            reloaded.seek(reloaded.end).unwrap();
            let assembled: Vec<_> = reloaded
                .objects
                .iter()
                .flat_map(|o| {
                    o.mesh
                        .positions
                        .iter()
                        .map(|v| o.matrix().transform_point3(*v))
                })
                .collect();
            assert_eq!(assembled.len(), g.mesh.positions.len());
            for (expected, actual) in g.mesh.positions.iter().zip(assembled) {
                assert!(expected.abs_diff_eq(actual, 1e-5));
            }
            if output == Output::Cascade {
                assert!(reloaded.objects.iter().all(|o| o.keys.len() == 2));
                assert!(reloaded.objects[0].at(1) != reloaded.objects[0].at(13));
            }
            ed.undo();
            assert!(ed.state.scene.objects.is_empty());
            ed.redo();
            assert!(!ed.state.scene.objects.is_empty());
        }
    }
    #[test]
    fn editing_a_title_replaces_only_its_shape() {
        let mut ed = Editor::new(Scene::empty());
        let t = Title::default();
        commit(&mut ed, None, &t, &t.build().unwrap(), Output::Text).unwrap();
        let o = &mut ed.state.scene.objects[0];
        o.transform.scale = Vec3::splat(1.2);
        o.name = "Opening".into();
        o.keys.insert(2, o.transform);
        let original = o.clone();
        let new = Title {
            text: "2027".into(),
            ..t
        };
        let g = new.build().unwrap();
        let target = Some((0, ed.generation));
        commit(&mut ed, target, &new, &g, Output::Text).unwrap();
        let updated = &ed.state.scene.objects[0];
        assert_eq!(updated.transform, original.transform);
        assert_eq!(updated.name, "Opening");
        assert_eq!(*updated.keys, *original.keys);
        assert_eq!(updated.lettering.as_deref(), Some(&new));
        assert!(commit(&mut ed, target, &new, &g, Output::Text).is_err());
        ed.undo();
        assert_eq!(ed.state.scene.objects[0].mesh, original.mesh);
    }
}
