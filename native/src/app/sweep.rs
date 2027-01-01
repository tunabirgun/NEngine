//! Edit local-space sweep geometry without touching the scene until Apply.
use super::*;
use crate::sweep::{Profile, Sweep};
use std::f32::consts::TAU;

mod canvas;
#[cfg(test)]
mod tests;

#[derive(Clone, PartialEq)]
struct Shape {
    sweep: Sweep,
    smooth: bool,
}

impl Shape {
    fn from_motion(path: &crate::flight::Path, origin: Vec3) -> Self {
        let mut sweep = Sweep {
            points: path.points.iter().map(|p| *p - origin).collect(),
            closed: path.closed,
            ..Sweep::default()
        };
        sweep.steps = (sweep.points.len() as u32 * 8).max(sweep.steps);
        Self {
            sweep,
            smooth: true,
        }
    }
}

fn coil() -> Sweep {
    let points = (0..=24)
        .map(|i| {
            let t = i as f32 / 24.;
            let (s, c) = (3. * TAU * t).sin_cos();
            Vec3::new(c, 2.8 * (t - 0.5), s)
        })
        .collect();
    Sweep {
        points,
        steps: 160,
        radius: 0.13,
        ..Sweep::default()
    }
}

fn knot() -> Sweep {
    let points = (0..36)
        .map(|i| {
            let t = TAU * i as f32 / 36.;
            let (s, c) = (2. * t).sin_cos();
            let (z, r) = (3. * t).sin_cos();
            let radius = 1.2 + 0.52 * r;
            Vec3::new(radius * c, radius * s, z * 0.52)
        })
        .collect();
    Sweep {
        points,
        closed: true,
        steps: 192,
        radius: 0.2,
        ..Sweep::default()
    }
}

struct Editable {
    shape: Shape,
    selected: usize,
    canvas: canvas::Canvas,
}

impl Editable {
    fn new(shape: Shape) -> Self {
        Self {
            selected: 0,
            canvas: canvas::Canvas::new(&shape.sweep.points),
            shape,
        }
    }
    fn replace(&mut self, shape: Shape) {
        self.canvas.fit(&shape.sweep.points);
        self.shape = shape;
        self.selected = 0;
    }
    fn reverse(&mut self) {
        let s = &mut self.shape.sweep;
        let start = usize::from(s.closed);
        s.points[start..].reverse();
        if self.selected >= start {
            self.selected = start + s.points.len() - 1 - self.selected;
        }
    }
    fn insert(&mut self) {
        let s = &mut self.shape.sweep;
        let points = &mut s.points;
        let n = points.len();
        if n >= 64 {
            return;
        }
        let i = if !s.closed && self.selected == n - 1 {
            n - 2
        } else {
            self.selected
        };
        let mid = points[i].lerp(points[(i + 1) % n], 0.5);
        points.insert(i + 1, mid);
        self.selected = i + 1;
    }
    fn can_remove(&self) -> bool {
        let s = &self.shape.sweep;
        s.points.len() > if s.closed { 3 } else { 2 }
    }
    fn remove(&mut self) {
        if self.can_remove() {
            let points = &mut self.shape.sweep.points;
            points.remove(self.selected);
            self.selected = self.selected.min(points.len() - 1);
        }
    }
    fn point_row(&mut self, ui: &mut Ui) {
        ui.horizontal_wrapped(|ui| {
            let points = &mut self.shape.sweep.points;
            let n = points.len();
            let mut index = self.selected + 1;
            ui.add(
                DragValue::new(&mut index)
                    .range(1..=n)
                    .prefix("Point ")
                    .suffix(format!(" / {n}")),
            );
            self.selected = index - 1;
            for (axis, name) in ["X ", "Y ", "Z "].into_iter().enumerate() {
                ui.add(
                    DragValue::new(&mut points[self.selected][axis])
                        .range(-1e6..=1e6)
                        .speed(0.01)
                        .prefix(name),
                );
            }
            if ui.add_enabled(n < 64, Button::new("Insert")).clicked() {
                self.insert();
            }
            if ui
                .add_enabled(self.can_remove(), Button::new("Remove"))
                .clicked()
            {
                self.remove();
            }
        });
    }
    fn settings(&mut self, ui: &mut Ui) {
        let s = &mut self.shape.sweep;
        ui.horizontal_wrapped(|ui| {
            ui.strong("Profile");
            let before = s.profile;
            for (kind, name) in [
                (Profile::Round, "Round"),
                (Profile::Rectangle, "Rectangle"),
                (Profile::Ribbon, "Ribbon"),
            ] {
                ui.selectable_value(&mut s.profile, kind, name);
            }
            if before != s.profile {
                self.shape.smooth = s.profile != Profile::Rectangle;
            }
            ui.separator();
            ui.checkbox(&mut self.shape.smooth, "Smooth");
            ui.add_enabled(
                !s.closed && s.profile != Profile::Ribbon,
                Checkbox::new(&mut s.caps, "Caps"),
            );
            if ui
                .add_enabled(s.points.len() >= 3, Checkbox::new(&mut s.closed, "Closed"))
                .on_hover_text("Closing the curve sets taper to 1 and rounds twist to whole turns.")
                .changed()
                && s.closed
            {
                s.taper = 1.;
                s.twist = (s.twist / 360.).round() * 360.;
            }
        });
        ui.horizontal_wrapped(|ui| {
            let radius = if s.profile == Profile::Round {
                "Radius "
            } else {
                "Half width "
            };
            ui.add(
                DragValue::new(&mut s.radius)
                    .range(0.0001..=10000.)
                    .speed(0.003)
                    .max_decimals(5)
                    .prefix(radius),
            );
            ui.add_enabled(
                s.profile != Profile::Ribbon,
                DragValue::new(&mut s.aspect)
                    .range(0.01..=100.)
                    .speed(0.01)
                    .prefix("Aspect "),
            )
            .on_hover_text("Height divided by width");
            ui.add_enabled(
                !s.closed,
                DragValue::new(&mut s.taper)
                    .range(0.01..=100.)
                    .speed(0.01)
                    .prefix("Taper "),
            )
            .on_hover_text("End width divided by start width");
            ui.add(
                DragValue::new(&mut s.roll)
                    .range(-360.0..=360.)
                    .prefix("Roll ")
                    .suffix("°"),
            );
            if s.closed {
                let mut turns = (s.twist / 360.).round() as i32;
                ui.add(
                    DragValue::new(&mut turns)
                        .range(-10..=10)
                        .prefix("Twist ")
                        .suffix(" turns"),
                );
                s.twist = turns as f32 * 360.;
            } else {
                ui.add(
                    DragValue::new(&mut s.twist)
                        .range(-3600.0..=3600.)
                        .prefix("Twist ")
                        .suffix("°"),
                );
            }
        });
        let reverse = ui
            .horizontal_wrapped(|ui| {
                ui.add(
                    DragValue::new(&mut s.steps)
                        .range(3..=1024)
                        .prefix("Steps "),
                );
                if s.profile == Profile::Round {
                    ui.add(DragValue::new(&mut s.sides).range(3..=64).prefix("Sides "));
                }
                ui.separator();
                self.canvas.controls(ui, &s.points);
                ui.button("Reverse").clicked()
            })
            .inner;
        if reverse {
            self.reverse();
        }
    }
}

// Orbiting reuses the generated mesh. Render a normalized copy so very small
// and very large paths stay inside the preview camera's clipping range.
struct Shaded {
    view: preview::Preview,
    last: Option<Sweep>,
    mesh: Option<Mesh>,
    pose: Option<(f32, f32, bool)>,
    error: Option<String>,
}

impl Shaded {
    fn draw(
        &mut self,
        ui: &mut Ui,
        gpu: &RenderState,
        shape: &Shape,
        rect: Rect,
        response: Response,
    ) {
        if response.dragged() {
            self.view.yaw -= response.drag_delta().x * 0.015;
            self.view.pitch =
                (self.view.pitch + response.drag_delta().y * 0.015).clamp(-1.48, 1.48);
        }
        if self.last.as_ref() != Some(&shape.sweep) {
            self.last = Some(shape.sweep.clone());
            self.mesh = None;
            self.pose = None;
            self.error = None;
            match shape.sweep.mesh() {
                Ok(mut mesh) => {
                    let mut lo = mesh.positions[0];
                    let mut hi = lo;
                    for &v in &mesh.positions {
                        lo = lo.min(v);
                        hi = hi.max(v);
                    }
                    let center = (lo + hi) * 0.5;
                    let scale = 3. / (hi - lo).max_element().max(1e-8);
                    for v in &mut mesh.positions {
                        *v = (*v - center) * scale;
                    }
                    self.mesh = Some(mesh);
                }
                Err(e) => self.error = Some(e),
            }
        }
        let pose = (self.view.yaw, self.view.pitch, shape.smooth);
        if self.pose != Some(pose)
            && let Some(mesh) = &self.mesh
        {
            self.pose = Some(pose);
            self.error = self
                .view
                .update(ui.ctx(), gpu, mesh.clone(), shape.smooth, [448, 448])
                .err();
        }
        let p = ui.painter_at(rect);
        p.rect_filled(rect, 4., INK);
        if self.error.is_none()
            && let Some(t) = &self.view.texture
        {
            p.image(
                t.id(),
                rect,
                Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                Color32::WHITE,
            );
        }
        if let Some(mesh) = &self.mesh {
            p.text(
                rect.left_bottom() + vec2(8., -6.),
                Align2::LEFT_BOTTOM,
                format!("{} triangles", mesh.triangles.len()),
                FontId::proportional(12.),
                MUTED,
            );
        }
    }
}

pub(super) struct Draft {
    source: Option<usize>,
    stamp: u64,
    tracks: Vec<(crate::flight::Target, String)>,
    rebake: Option<crate::flight::Target>,
    initial: Shape,
    edit: Editable,
    preview: Shaded,
    undo: Vec<Shape>,
    redo: Vec<Shape>,
    before_drag: Option<Shape>,
    error: Option<String>,
}

impl Draft {
    pub(super) fn changed(&self) -> bool {
        self.initial != self.edit.shape || self.rebake.is_some()
    }
    pub(super) fn warn_before_close(&mut self) {
        self.error =
            Some("Apply the sweep or click Cancel to discard this draft before closing".into());
    }
    fn header(&mut self, ui: &mut Ui, ed: &Editor) {
        ui.horizontal_wrapped(|ui| {
            ui.heading(if self.source.is_some() {
                "Edit sweep"
            } else {
                "Curve sweep"
            });
            for (name, preset) in [
                ("Bend", Sweep::default as fn() -> Sweep),
                ("Coil", coil),
                ("Knot", knot),
            ] {
                if ui.button(name).clicked() {
                    self.edit.replace(Shape {
                        sweep: preset(),
                        smooth: true,
                    });
                }
            }
            if self.source.is_none()
                && let Some(path) = ed.state.active().and_then(|o| o.flight.as_deref())
                && ui
                    .button("From motion")
                    .on_hover_text("Copy the active object's saved path to a new sweep")
                    .clicked()
            {
                self.edit
                    .replace(Shape::from_motion(path, ed.state.scene.camera.target));
            }
            if ui.button("Reset").clicked() {
                self.edit.replace(self.initial.clone());
                self.rebake = None;
                self.error = None;
            }
        });
    }
    fn history(&mut self, ui: &mut Ui, before: Shape) {
        if before != self.edit.shape {
            self.error = None;
            ui.ctx().request_repaint();
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            let previous = self.before_drag.take().unwrap_or(before);
            if previous != self.edit.shape {
                if self.undo.len() >= 64 {
                    self.undo.remove(0);
                }
                self.undo.push(previous);
                self.redo.clear();
            }
        }
    }
    fn body(&mut self, ui: &mut Ui, app: &App) {
        let before = self.edit.shape.clone();
        if ui.input(|i| i.pointer.primary_pressed()) {
            self.before_drag = Some(before.clone());
        }
        self.header(ui, &app.ed);
        if !self.tracks.is_empty() {
            ui.horizontal_wrapped(|ui| {
                let name = self
                    .tracks
                    .iter()
                    .find(|(t, _)| Some(*t) == self.rebake)
                    .map_or("Keep existing keys", |(_, name)| name.as_str());
                ComboBox::from_label("Motion")
                    .selected_text(name)
                    .show_ui(ui, |ui| {
                        ui.selectable_value(&mut self.rebake, None, "Keep existing keys");
                        for (target, title) in &self.tracks {
                            ui.selectable_value(&mut self.rebake, Some(*target), title);
                        }
                    });
                if self.rebake.is_some() {
                    ui.colored_label(GOLD, "Replaces all keys, timing and cuts on this track");
                } else {
                    ui.weak("Choose a matching track to update it with this curve.");
                }
            });
        }
        self.edit.settings(ui);
        self.edit.point_row(ui);
        let side = ((ui.available_width() - ui.spacing().item_spacing.x) * 0.5)
            .min((ui.ctx().content_rect().height() - 355.).clamp(155., 355.));
        ui.horizontal(|ui| {
            let (left, _) = ui.allocate_exact_size(Vec2::splat(side), Sense::click_and_drag());
            let (right, response) = ui.allocate_exact_size(Vec2::splat(side), Sense::drag());
            self.edit.canvas.draw(
                ui,
                left,
                &mut self.edit.shape.sweep,
                &mut self.edit.selected,
            );
            self.preview
                .draw(ui, &app.gpu, &self.edit.shape, right, response);
        });
        ui.weak(
            "Drag points on the left · Shift snaps to the grid · Drag the shaded view to orbit",
        );
        if let Some(msg) = self.preview.error.as_ref().or(self.error.as_ref()) {
            ui.colored_label(GOLD, msg);
        }
        self.history(ui, before);
    }
    fn show(&mut self, ui: &mut Ui, app: &mut App) -> bool {
        let height = (ui.ctx().content_rect().height() - 112.).max(100.);
        ui.set_width((ui.ctx().content_rect().width() - 64.).clamp(270., 730.));
        ui.set_max_height(height + 76.);
        ScrollArea::vertical()
            .max_height(height)
            .show(ui, |ui| self.body(ui, app));
        ui.separator();
        ui.horizontal_wrapped(|ui| {
            let label = if self.source.is_some() {
                "Apply changes"
            } else {
                "Create sweep"
            };
            let valid = self.preview.error.is_none() && self.preview.mesh.is_some();
            if ui
                .add_enabled(valid, Button::new(RichText::new(label).color(GOLD)))
                .clicked()
            {
                match app.ed.update_sweep(
                    self.source,
                    self.stamp,
                    &self.edit.shape.sweep,
                    self.edit.shape.smooth,
                    self.rebake,
                ) {
                    Ok(()) => {
                        app.tab = Tab::Object;
                        app.ed.mode = Mode::Object;
                        app.camera_track = false;
                        return true;
                    }
                    Err(e) => self.error = Some(e),
                }
            }
            if ui.button("Cancel").clicked() {
                return true;
            }
            ui.separator();
            if ui
                .add_enabled(!self.undo.is_empty(), Button::new("Undo"))
                .clicked()
                && let Some(shape) = self.undo.pop()
            {
                self.redo.push(self.edit.shape.clone());
                self.edit.replace(shape);
                self.error = None;
                ui.ctx().request_repaint();
            }
            if ui
                .add_enabled(!self.redo.is_empty(), Button::new("Redo"))
                .clicked()
                && let Some(shape) = self.redo.pop()
            {
                self.undo.push(self.edit.shape.clone());
                self.edit.replace(shape);
                self.error = None;
                ui.ctx().request_repaint();
            }
            false
        })
        .inner
    }
}

impl App {
    pub(super) fn new_sweep(&mut self, edit: bool) {
        self.playing = false;
        self.add_menu = false;
        let (source, initial) = if edit {
            let Some(o) = self.ed.state.active() else {
                return;
            };
            let Some(sweep) = o.sweep.as_deref() else {
                return;
            };
            (
                self.ed.state.selected,
                Shape {
                    sweep: sweep.clone(),
                    smooth: o.smooth,
                },
            )
        } else {
            (
                None,
                Shape {
                    sweep: Sweep::default(),
                    smooth: true,
                },
            )
        };
        self.sweep = Some(Draft {
            source,
            stamp: self.ed.generation,
            tracks: source
                .map(|id| crate::editor::sweep_tracks(&self.ed.state.scene, id))
                .unwrap_or_default(),
            rebake: None,
            edit: Editable::new(initial.clone()),
            initial,
            preview: Shaded {
                view: preview::Preview::new(&self.gpu.device),
                last: None,
                mesh: None,
                pose: None,
                error: None,
            },
            undo: vec![],
            redo: vec![],
            before_drag: None,
            error: None,
        });
    }
    pub(super) fn sweep_ui(&mut self, ctx: &Context) {
        let Some(mut draft) = self.sweep.take() else {
            return;
        };
        let modal = Modal::new(Id::unique("Curve sweep")).show(ctx, |ui| draft.show(ui, self));
        if !modal.inner {
            if modal.should_close() {
                if !draft.changed() {
                    return;
                }
                draft.warn_before_close();
                ctx.request_repaint();
            }
            self.sweep = Some(draft);
        }
    }
}
