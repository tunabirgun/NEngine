//! Evaluate one snapshot at a time. Only the exact object shown in the
//! preview can become the next entry in the target's modifier stack.
use super::*;
use crate::{
    modifiers::{Modifier, boolean_snapshot},
    scene::{Material, Object},
    solid::Operation,
};
use std::sync::mpsc;

#[derive(Clone, Copy, PartialEq)]
struct Options {
    cutter: usize,
    op: Operation,
    offset: Vec3,
}

#[derive(Clone, Copy)]
struct Target {
    index: usize,
    generation: u64,
    frame: u32,
}

type Evaluation = Result<Object, String>;

pub(super) struct Draft {
    target: Target,
    options: Options,
    hide: bool,
    query: String,
    view: preview::Preview,
    job: Option<(Options, mpsc::Receiver<Evaluation>)>,
    result: Option<Evaluation>,
    error: Option<String>,
}

impl Target {
    fn start(ed: &Editor) -> Result<(Self, Options), String> {
        let index = ed
            .state
            .selected
            .ok_or("Select the object to modify first")?;
        let target = Self {
            index,
            generation: ed.generation,
            frame: ed.state.scene.frame,
        };
        target.check(ed)?;
        let objects = &ed.state.scene.objects;
        let cutter = ed
            .state
            .others
            .iter()
            .copied()
            .chain(0..objects.len())
            .find(|&i| target.can_cut(ed, i))
            .ok_or(if ed.local().is_some() {
                "Exit Local View or isolate both meshes to use a Boolean cutter"
            } else {
                "Add or show a second closed mesh to use as the cutter"
            })?;
        Ok((
            target,
            Options {
                cutter,
                op: Operation::Difference,
                offset: Vec3::ZERO,
            },
        ))
    }

    fn check(self, ed: &Editor) -> Result<(), String> {
        if ed.mode != Mode::Object {
            return Err("Switch to Object mode to add a Boolean modifier".into());
        }
        if ed.state.selected != Some(self.index)
            || ed.generation != self.generation
            || ed.state.scene.frame != self.frame
        {
            return Err("The selection, scene or playhead changed. Reopen Boolean.".into());
        }
        if !ed.local_visible(self.index) {
            return Err("Show the target mesh in the scene list first".into());
        }
        if ed.state.mask_count() != 0 {
            return Err("Clear the target's sculpt mask before changing its topology".into());
        }
        Ok(())
    }

    fn can_cut(self, ed: &Editor, cutter: usize) -> bool {
        cutter != self.index && ed.local_visible(cutter)
    }

    fn operands(self, ed: &Editor, cutter: usize) -> Result<(&Object, &Object), String> {
        self.check(ed)?;
        if !self.can_cut(ed, cutter) {
            return Err("Choose a different visible mesh for the cutter".into());
        }
        let objects = &ed.state.scene.objects;
        Ok((&objects[self.index], &objects[cutter]))
    }

    fn commit(
        self,
        ed: &mut Editor,
        options: Options,
        result: &Object,
        hide: bool,
    ) -> Result<(), String> {
        self.operands(ed, options.cutter)?;
        let mut next = ed.state.scene.clone();
        next.objects[self.index] = result.clone();
        if hide {
            next.objects[options.cutter].visible = false;
        }
        next.validate()?;
        files::check_project_size(&next)?;
        let before = ed.state.clone();
        ed.state.scene = next;
        ed.state.select(Some(self.index));
        ed.state.invalidate_mask();
        ed.record(before, false);
        ed.status = format!(
            "{} · Edit the cutter snapshot in Object → Modifiers",
            options.op.label()
        );
        Ok(())
    }
}

fn evaluate(mut target: Object, cutter: &Object, options: Options) -> Evaluation {
    if !options.offset.is_finite() {
        return Err("Choose a finite offset on each axis".into());
    }
    let mut modifier = boolean_snapshot(&target, cutter, options.op)?;
    let Modifier::Boolean { offset, .. } = &mut modifier else {
        return Err("Could not create a Boolean modifier".into());
    };
    *offset = options.offset;
    let mut stack = target.modifiers.clone();
    stack.push(modifier);
    target.set_modifiers(stack)?;
    target.smooth = false;
    Ok(target)
}

impl Draft {
    fn start_job(&mut self, ed: &Editor, ctx: &Context) -> Result<(), String> {
        let options = self.options;
        let (target, cutter) = self.target.operands(ed, options.cutter)?;
        let (target, cutter) = (target.clone(), cutter.clone());
        let (tx, rx) = mpsc::sync_channel(1);
        let ctx = ctx.clone();
        std::thread::Builder::new()
            .name("Boolean preview".into())
            .spawn(move || {
                let _ = tx.send(evaluate(target, &cutter, options));
                ctx.request_repaint();
            })
            .map_err(|e| format!("Cannot start Boolean preview. {e}"))?;
        self.job = Some((options, rx));
        Ok(())
    }

    fn update(&mut self, ed: &Editor, ctx: &Context) {
        if let Some((options, rx)) = &self.job {
            let result = match rx.try_recv() {
                Ok(result) => result,
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => {
                    Err("Boolean preview stopped. Try a simpler cutter.".into())
                }
            };
            if *options == self.options {
                self.result = Some(result);
            }
            self.job = None;
        }
        // Rapid drags replace the pending request instead of queueing meshes.
        if self.result.is_none()
            && let Err(e) = self.start_job(ed, ctx)
        {
            self.result = Some(Err(e));
        }
    }

    fn controls(&mut self, ui: &mut Ui, ed: &Editor) {
        let scene = &ed.state.scene;
        let old = self.options;
        let target = self.target;
        let name = |i: usize| {
            scene.objects.get(i).map_or_else(
                || "Choose a mesh".to_owned(),
                |o| {
                    let label = if o.name.is_empty() {
                        "Untitled"
                    } else {
                        &o.name
                    };
                    format!("{} · {label}", i + 1)
                },
            )
        };
        ui.heading("Boolean modifier");
        ui.add(Label::new(format!("Target    {}", name(target.index))).truncate());
        ui.horizontal_wrapped(|ui| {
            for (op, help) in [
                (Operation::Difference, "Carve the cutter out of the target"),
                (Operation::Union, "Combine the two solids"),
                (
                    Operation::Intersection,
                    "Keep only the volume shared by the two solids",
                ),
            ] {
                ui.selectable_value(&mut self.options.op, op, op.label())
                    .on_hover_text(help);
            }
        });
        ui.horizontal(|ui| {
            ui.strong("Cutter");
            let width = ui.available_width();
            ComboBox::from_id_salt("Boolean cutter")
                .selected_text(name(self.options.cutter))
                .width(width)
                .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
                .truncate()
                .show_ui(ui, |ui| {
                    ui.add(
                        TextEdit::singleline(&mut self.query)
                            .hint_text("Find a visible mesh")
                            .desired_width(width - 24.),
                    );
                    let filter = self.query.trim().to_lowercase();
                    let mut found = false;
                    for (i, o) in scene
                        .objects
                        .iter()
                        .enumerate()
                        .filter(|(i, _)| target.can_cut(ed, *i))
                    {
                        let label = name(i);
                        if !filter.is_empty() && !label.to_lowercase().contains(&filter) {
                            continue;
                        }
                        found = true;
                        ui.push_id(i, |ui| {
                            if ui
                                .add(Button::selectable(i == self.options.cutter, label).truncate())
                                .on_hover_text(o.name.as_str())
                                .clicked()
                            {
                                self.options.cutter = i;
                                self.query.clear();
                                ui.close();
                            }
                        });
                    }
                    if !found {
                        ui.weak("No visible cutters match this name.");
                    }
                });
        });
        ui.horizontal_wrapped(|ui| {
            ui.label("Local offset");
            for (axis, value) in ["X", "Y", "Z"]
                .into_iter()
                .zip(self.options.offset.as_mut())
            {
                ui.add(
                    DragValue::new(value)
                        .prefix(format!("{axis} "))
                        .speed(0.01)
                        .range(-10000.0..=10000.),
                );
            }
            if ui.button("Reset offset").clicked() {
                self.options.offset = Vec3::ZERO;
            }
        });
        if old != self.options {
            self.result = None;
            self.view.texture = None;
            self.error = None;
        }
    }

    fn preview(&mut self, ui: &mut Ui, gpu: &RenderState) {
        let width = ui.available_width();
        let (area, response) = ui.allocate_exact_size(vec2(width, width * 0.5), Sense::drag());
        let p = ui.painter_at(area);
        p.rect_filled(area, 5., INK);
        let object = match self.result.as_ref() {
            Some(Ok(object)) => object,
            other => {
                let message = if other.is_none() {
                    "Evaluating solids…"
                } else {
                    "No solid to preview"
                };
                p.text(
                    area.center(),
                    Align2::CENTER_CENTER,
                    message,
                    FontId::proportional(15.),
                    MUTED,
                );
                if other.is_none() {
                    ui.ctx().request_repaint_after(Duration::from_millis(120));
                }
                return;
            }
        };
        if response.dragged() {
            self.view.yaw -= response.drag_delta().x * 0.01;
            self.view.pitch = (self.view.pitch + response.drag_delta().y * 0.01).clamp(-1.5, 1.5);
        }
        if response.dragged() || (self.view.texture.is_none() && self.error.is_none()) {
            let mut shot = Scene::empty();
            shot.grid = false;
            shot.background = Vec3::new(0.018, 0.024, 0.033);
            shot.ambient = 0.46;
            shot.camera.yaw = self.view.yaw;
            shot.camera.pitch = self.view.pitch;
            shot.camera.frame(object.bounds(), 2.);
            let mut model = object.clone();
            model.material = Material {
                color: Vec3::new(0.22, 0.57, 0.64),
                roughness: 0.38,
                ..Default::default()
            };
            shot.objects.push(model);
            if let Err(e) = self.view.render(ui.ctx(), gpu, &shot, [768, 384]) {
                self.view.texture = None;
                self.error = Some(e);
            }
        }
        if let Some(t) = &self.view.texture {
            p.image(
                t.id(),
                area,
                Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                Color32::WHITE,
            );
        }
        ui.weak(format!(
            "{} vertices · {} triangles · Drag to orbit",
            object.mesh.positions.len(),
            object.mesh.triangles.len()
        ));
    }

    fn show(&mut self, ui: &mut Ui, app: &mut App) -> bool {
        if let Err(e) = self.target.check(&app.ed) {
            ui.colored_label(GOLD, e);
            return ui.button("Close").clicked();
        }
        let screen = ui.ctx().content_rect();
        let height = (screen.height() - 112.).max(100.);
        ui.set_width((screen.width() - 64.).clamp(270., 620.));
        ui.set_max_height(height + 76.);
        ScrollArea::vertical().max_height(height).show(ui, |ui| {
            self.controls(ui, &app.ed);
            self.update(&app.ed, ui.ctx());
            self.preview(ui, &app.gpu);
            ui.checkbox(&mut self.hide, "Hide original cutter after applying");
            ui.weak(format!(
                "Copies the cutter at frame {}. Later changes to the source stay separate.",
                self.target.frame
            ));
            if let Some(Err(e)) = &self.result {
                ui.colored_label(GOLD, e);
            }
            if let Some(e) = &self.error {
                ui.colored_label(GOLD, e);
            }
        });
        ui.separator();
        ui.horizontal(|ui| {
            if ui
                .add_enabled(
                    self.view.texture.is_some() && matches!(self.result, Some(Ok(_))),
                    Button::new(RichText::new("Add modifier").color(GOLD)),
                )
                .clicked()
                && let Some(Ok(object)) = &self.result
            {
                match self
                    .target
                    .commit(&mut app.ed, self.options, object, self.hide)
                {
                    Ok(()) => {
                        app.tab = Tab::Object;
                        return true;
                    }
                    Err(e) => self.error = Some(e),
                }
            }
            ui.button("Cancel").clicked()
        })
        .inner
    }
}

impl App {
    pub(super) fn new_boolean(&mut self) {
        self.add_menu = false;
        self.playing = false;
        match Target::start(&self.ed) {
            Ok((target, options)) => {
                self.boolean = Some(Draft {
                    target,
                    options,
                    hide: true,
                    query: String::new(),
                    view: preview::Preview::new(&self.gpu.device),
                    job: None,
                    result: None,
                    error: None,
                })
            }
            Err(e) => self.ed.status = e,
        }
    }

    pub(super) fn boolean_ui(&mut self, ctx: &Context) {
        let Some(mut draft) = self.boolean.take() else {
            return;
        };
        let modal = Modal::new(Id::unique("Boolean modifier")).show(ctx, |ui| draft.show(ui, self));
        if !modal.inner && !modal.should_close() {
            self.boolean = Some(draft);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn pair() -> Editor {
        let mut scene = Scene::empty();
        scene
            .objects
            .push(Object::new("Floor", Mesh::plane(), false));
        scene.objects.push(Object::new("Block", Mesh::cube(), true));
        let mut tool = Object::new("Die", Mesh::cube(), false);
        tool.transform.position = Vec3::new(0.6, 0.1, 0.2);
        tool.transform.scale = Vec3::new(0.6, 0.5, 0.45);
        scene.objects.push(tool);
        let mut ed = Editor::new(scene);
        ed.state.select(Some(2));
        ed.state.toggle(1);
        ed
    }

    #[test]
    fn preview_and_apply_use_the_same_mesh_and_undo_restores_both_objects() {
        for (op, hide) in [
            (Operation::Difference, true),
            (Operation::Union, false),
            (Operation::Intersection, true),
        ] {
            let mut ed = pair();
            let (target, mut options) = Target::start(&ed).unwrap();
            assert_eq!((target.index, options.cutter), (1, 2));
            options.op = op;
            options.offset = Vec3::X * 0.25;
            let (source, tool) = target.operands(&ed, options.cutter).unwrap();
            let original = source.mesh.clone();
            let result = evaluate(source.clone(), tool, options).unwrap();
            assert!(Arc::ptr_eq(&source.mesh, &original));
            assert!(tool.visible && source.smooth);
            assert!(!result.smooth);
            assert_ne!(result.mesh, original);
            assert!(
                matches!(&result.modifiers[..],[Modifier::Boolean {op: actual,offset,..}] if *actual==op && *offset==options.offset)
            );
            let (min, max) = result.bounds();
            match op {
                Operation::Difference => assert!(min.x == -1. && max.x == 1.),
                Operation::Union => assert!((max.x - 1.45).abs() < 1e-5),
                Operation::Intersection => assert!((min.x - 0.25).abs() < 1e-5),
            }
            assert!(!ed.dirty());
            target.commit(&mut ed, options, &result, hide).unwrap();
            assert!(ed.dirty());
            assert_eq!(ed.state.selection(), [1]);
            assert!(Arc::ptr_eq(&ed.state.scene.objects[1].mesh, &result.mesh));
            assert_eq!(ed.state.scene.objects[2].visible, !hide);
            ed.undo();
            assert!(!ed.dirty());
            assert!(ed.state.scene.objects[2].visible);
            assert!(ed.state.scene.objects[1].smooth);
            assert!(Arc::ptr_eq(&ed.state.scene.objects[1].mesh, &original));
            assert_eq!(ed.state.selection(), [1, 2]);
            ed.redo();
            assert!(Arc::ptr_eq(&ed.state.scene.objects[1].mesh, &result.mesh));
        }
    }

    #[test]
    fn local_view_limits_cutter_discovery_preview_and_commit() {
        let mut ed = pair();
        ed.state.scene.objects[0] = ed.state.scene.objects[2].clone();
        ed.enter_local().unwrap();
        ed.state.select(Some(1));
        let (target, mut options) = Target::start(&ed).unwrap();
        assert_eq!(options.cutter, 2);
        assert!(target.operands(&ed, 0).is_err());
        let (source, tool) = target.operands(&ed, options.cutter).unwrap();
        let preview = evaluate(source.clone(), tool, options).unwrap();
        options.cutter = 0;
        assert!(target.commit(&mut ed, options, &preview, true).is_err());
        assert!(ed.state.scene.objects[0].visible);
        assert!(!ed.dirty());

        ed.exit_local();
        ed.enter_local().unwrap();
        assert!(Target::start(&ed).is_err());
        ed.exit_local();
        assert_eq!(Target::start(&ed).unwrap().1.cutter, 0);
    }

    #[test]
    fn invalid_cutter_and_stale_preview_leave_the_scene_intact() {
        let mut ed = pair();
        let (target, options) = Target::start(&ed).unwrap();
        let scene = &ed.state.scene;
        assert!(target.operands(&ed, target.index).is_err());
        assert!(target.operands(&ed, usize::MAX).is_err());
        let (source, tool) = target.operands(&ed, options.cutter).unwrap();
        assert!(
            evaluate(
                source.clone(),
                &scene.objects[0],
                Options {
                    cutter: 0,
                    ..options
                }
            )
            .is_err()
        );
        assert!(
            evaluate(
                source.clone(),
                tool,
                Options {
                    offset: Vec3::splat(f32::NAN),
                    ..options
                }
            )
            .is_err()
        );
        let preview = evaluate(source.clone(), tool, options).unwrap();
        ed.state.scene.seek(2).unwrap();
        assert!(target.commit(&mut ed, options, &preview, true).is_err());
        ed.state.scene.seek(1).unwrap();
        ed.state.select(Some(0));
        assert!(target.commit(&mut ed, options, &preview, true).is_err());
        ed.state.select(Some(1));
        ed.state.scene.objects[2].visible = false;
        assert!(target.commit(&mut ed, options, &preview, true).is_err());
        assert!(ed.state.scene.objects[1].modifiers.is_empty());
        assert_eq!(ed.generation, 0);
        assert!(!ed.dirty());
    }
}
