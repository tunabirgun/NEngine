//! Author a local radius–height profile without mutating the project until Apply.
use super::*;
use crate::lathe::Profile;
use glam::Vec2 as Point;
use std::sync::Arc;

const ACCENT: Color32 = Color32::from_rgb(97, 197, 221);
const WARNING: Color32 = Color32::from_rgb(255, 153, 132);
#[derive(Clone, PartialEq)]
struct Shape {
    profile: Profile,
    index: usize,
    smooth: bool,
}
// Keep the picked handle until release. A complete gesture can arrive
// between repaints, when the current pointer state has lost its origin.
#[derive(Default)]
struct Handle {
    picked: Option<(usize, Pos2)>,
}
impl Handle {
    fn update(
        &mut self,
        shape: &mut Shape,
        chart: Chart,
        area: Rect,
        snap: bool,
        events: &[Event],
    ) {
        for event in events {
            match *event {
                Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: true,
                    ..
                } => {
                    self.picked = None;
                    if !area.expand(8.).contains(pos) {
                        continue;
                    }
                    let nearest = shape
                        .profile
                        .points
                        .iter()
                        .enumerate()
                        .map(|(i, &p)| (i, chart.to_screen(area, p).distance(pos)))
                        .filter(|(_, d)| *d <= 11.)
                        .min_by(|a, b| a.1.total_cmp(&b.1));
                    if let Some((index, _)) = nearest {
                        shape.index = index;
                        self.picked = Some((index, pos));
                    }
                }
                Event::PointerMoved(pos) => self.move_to(shape, chart, area, snap, pos),
                Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: false,
                    ..
                } => {
                    self.move_to(shape, chart, area, snap, pos);
                    self.picked = None;
                }
                Event::WindowFocused(false) => self.picked = None,
                _ => {}
            }
        }
    }
    fn move_to(&self, shape: &mut Shape, chart: Chart, area: Rect, snap: bool, pos: Pos2) {
        if let Some((index, origin)) = self.picked
            && pos.distance(origin) > 1.5
            && let Some(point) = shape.profile.points.get_mut(index)
        {
            *point = chart.to_local(area, pos, snap);
        }
    }
}

struct Preview {
    view: preview::Preview,
    last: Option<(Profile, bool, f32, f32)>,
    count: usize,
}
pub(super) struct Studio {
    edit: Option<(usize, u64)>,
    draft: Shape,
    initial: Shape,
    undo: Vec<Shape>,
    redo: Vec<Shape>,
    before_drag: Option<Shape>,
    chart: Chart,
    handle: Handle,
    snap: bool,
    preview: Preview,
    error: Option<String>,
}
#[derive(Clone, Copy)]
struct Chart {
    y: f32,
    radius: f32,
}
impl Chart {
    fn fit(p: &Profile) -> Self {
        let mut lo = f32::INFINITY;
        let mut hi = f32::NEG_INFINITY;
        let mut widest = 0f32;
        for pt in &p.points {
            widest = widest.max(pt.x);
            lo = lo.min(pt.y);
            hi = hi.max(pt.y);
        }
        Self {
            y: (lo + hi) * 0.5,
            radius: widest.max((hi - lo) * 0.5).max(0.01) * 1.18,
        }
    }
    fn to_screen(self, area: Rect, p: Point) -> Pos2 {
        area.center() + vec2(p.x, self.y - p.y) * area.width() / (2. * self.radius)
    }
    fn to_local(self, area: Rect, pos: Pos2, snap: bool) -> Point {
        let v = (area.clamp(pos) - area.center()) * (2. * self.radius / area.width());
        let mut point = Point::new(v.x.max(0.), self.y - v.y);
        if snap {
            point = (point / self.step()).round() * self.step();
        }
        if point.x < self.radius * 6. / area.width() {
            point.x = 0.;
        }
        point
    }
    fn step(self) -> f32 {
        let decade = 10f32.powf((self.radius / 5.).log10().floor());
        let ratio = self.radius / decade;
        if ratio < 10. {
            decade
        } else if ratio < 25. {
            2. * decade
        } else {
            5. * decade
        }
    }
}

impl Shape {
    fn insert(&mut self) {
        let points = &mut self.profile.points;
        if points.len() >= 128 {
            return;
        }
        let i = if !self.profile.closed && self.index + 1 == points.len() {
            self.index - 1
        } else {
            self.index
        };
        let mid = (points[i] + points[(i + 1) % points.len()]) * 0.5;
        points.insert(i + 1, mid);
        self.index = i + 1;
    }
    fn remove(&mut self) {
        if self.profile.points.len() <= if self.profile.closed { 3 } else { 2 } {
            return;
        }
        self.profile.points.remove(self.index);
        self.index = self.index.min(self.profile.points.len() - 1);
    }
}

impl Preview {
    fn refresh(
        &mut self,
        ctx: &Context,
        gpu: &RenderState,
        shape: &Shape,
    ) -> Result<usize, String> {
        let key = (
            shape.profile.clone(),
            shape.smooth,
            self.view.yaw,
            self.view.pitch,
        );
        if self.last.as_ref() == Some(&key) {
            return Ok(self.count);
        }
        let mesh = shape.profile.mesh()?;
        self.count = mesh.triangles.len();
        self.view.update(ctx, gpu, mesh, shape.smooth, [448, 448])?;
        self.last = Some(key);
        Ok(self.count)
    }
}

impl Studio {
    fn new(
        profile: Profile,
        smooth: bool,
        edit: Option<(usize, u64)>,
        device: &wgpu::Device,
    ) -> Self {
        let chart = Chart::fit(&profile);
        let draft = Shape {
            profile,
            index: 1,
            smooth,
        };
        Self {
            edit,
            initial: draft.clone(),
            draft,
            chart,
            handle: Default::default(),
            undo: vec![],
            redo: vec![],
            before_drag: None,
            snap: false,
            preview: Preview {
                view: preview::Preview::new(device),
                last: None,
                count: 0,
            },
            error: None,
        }
    }
    fn replace(&mut self, shape: Shape) {
        self.chart = Chart::fit(&shape.profile);
        self.draft = shape;
        self.error = None;
    }
    fn graph(&mut self, ui: &mut Ui, size: f32) {
        let (rect, resp) = ui.allocate_exact_size(Vec2::splat(size), Sense::click_and_drag());
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 4., INK);
        let area = rect.shrink(11.);
        let plot = |p| self.chart.to_screen(area, p);
        let step = self.chart.step();
        let grid = Stroke::new(1., Color32::from_rgb(44, 51, 61));
        for i in -17..=17 {
            let x = plot(Point::new(i as f32 * step, 0.)).x;
            painter.vline(
                x,
                rect.y_range(),
                if i == 0 {
                    Stroke::new(1.5, ACCENT)
                } else {
                    grid
                },
            );
            let y = plot(Point::new(
                0.,
                ((self.chart.y / step).round() + i as f32) * step,
            ))
            .y;
            painter.hline(rect.x_range(), y, grid);
        }
        let shape = &mut self.draft;
        ui.input(|i| {
            self.handle.update(
                shape,
                self.chart,
                area,
                self.snap || i.modifiers.shift,
                &i.events,
            )
        });
        let points = &shape.profile.points;
        if let Some(pos) = resp.hover_pos()
            && points.iter().any(|&p| plot(p).distance(pos) <= 11.)
        {
            ui.ctx().set_cursor_icon(CursorIcon::Grab);
        }
        for i in 0..points.len() {
            if !shape.profile.closed && i + 1 == points.len() {
                break;
            }
            let edge = [points[i], points[(i + 1) % points.len()]];
            painter.line_segment(
                edge.map(|p| plot(Point::new(-p.x, p.y))),
                Stroke::new(1.4, Color32::from_gray(109)),
            );
            painter.line_segment(edge.map(plot), Stroke::new(2., ACCENT));
        }
        for (i, &p) in points.iter().enumerate() {
            painter.circle_filled(plot(p), 4., Color32::from_gray(228));
            if i == shape.index {
                painter.circle_filled(plot(p), 5., GOLD);
                painter.circle_stroke(plot(p), 8., Stroke::new(1., GOLD));
            }
        }
        painter.text(
            rect.left_bottom() + vec2(10., -8.),
            Align2::LEFT_BOTTOM,
            format!("Grid {step:.4}"),
            FontId::monospace(11.),
            MUTED,
        );
    }

    fn update(&mut self, ui: &mut Ui, gpu: &RenderState) -> bool {
        let editing = self.edit.is_some();
        ui.heading(if editing {
            "Edit revolved mesh"
        } else {
            "Revolve profile"
        });
        ui.horizontal_wrapped(|ui| {
            for (name, preset) in [
                ("Vase", Profile::vase as fn() -> Profile),
                ("Cup", Profile::cup),
                ("Ring", Profile::ring),
            ] {
                if ui.button(name).clicked() {
                    self.replace(Shape {
                        profile: preset(),
                        index: 1,
                        smooth: true,
                    });
                }
            }
            ui.separator();
            if ui.button("Reset").clicked() {
                self.replace(self.initial.clone());
            }
            if ui.button("Fit").clicked() {
                self.chart = Chart::fit(&self.draft.profile);
            }
            ui.checkbox(&mut self.snap, "Snap");
        });
        let side = ((ui.ctx().content_rect().height() - 310.)
            .min((ui.ctx().content_rect().width() - 96.) / 2.))
        .clamp(165., 360.);
        let mut generated = None;
        ui.horizontal(|ui| {
            self.graph(ui, side);
            let (area, response) = ui.allocate_exact_size(Vec2::splat(side), Sense::drag());
            if response.dragged() {
                let delta = response.drag_delta();
                self.preview.view.yaw -= delta.x * 0.015;
                self.preview.view.pitch =
                    (self.preview.view.pitch + delta.y * 0.015).clamp(-1.48, 1.48);
            }
            generated = Some(self.preview.refresh(ui.ctx(), gpu, &self.draft));
            ui.painter().rect_filled(area, 4., INK);
            if let Some(t) = &self.preview.view.texture {
                ui.painter().image(
                    t.id(),
                    area,
                    Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                    Color32::WHITE,
                );
            }
            if let Some(Err(_)) = generated {
                ui.painter()
                    .rect_filled(area, 4., Color32::from_black_alpha(148));
                ui.painter().text(
                    area.center(),
                    Align2::CENTER_CENTER,
                    "Check the profile",
                    FontId::proportional(14.),
                    WARNING,
                );
            }
        });
        ui.weak(
            "Drag points on the right of the axis. Hold Shift to snap. Drag the preview to orbit.",
        );
        ui.horizontal_wrapped(|ui| {
            let s = &mut self.draft;
            let count = s.profile.points.len();
            let mut n = s.index + 1;
            ui.add(DragValue::new(&mut n).range(1..=count).prefix("Point "));
            s.index = n - 1;
            let p = &mut s.profile.points[s.index];
            let speed = self.chart.step() / 40.;
            ui.add(
                DragValue::new(&mut p.x)
                    .speed(speed)
                    .range(0.0..=1000.)
                    .prefix("Radius "),
            );
            ui.add(
                DragValue::new(&mut p.y)
                    .speed(speed)
                    .range(-1000.0..=1000.)
                    .prefix("Height "),
            );
            if ui
                .add_enabled(count < 128, Button::new("Split segment"))
                .clicked()
            {
                s.insert();
            }
            if ui
                .add_enabled(
                    count > if s.profile.closed { 3 } else { 2 },
                    Button::new("Remove"),
                )
                .clicked()
            {
                s.remove();
            }
        });
        ui.horizontal_wrapped(|ui| {
            ui.add(
                DragValue::new(&mut self.draft.profile.segments)
                    .range(3..=192)
                    .prefix("Sides "),
            );
            ui.checkbox(&mut self.draft.profile.closed, "Close outline")
                .on_hover_text("Connect both ends. A closed outline must stay away from the axis.");
            ui.checkbox(&mut self.draft.smooth, "Smooth");
            if let Some(Ok(count)) = &generated {
                ui.weak(format!("{count} triangles"));
            }
        });
        if let Some(Err(e)) = &generated {
            ui.colored_label(WARNING, e);
        }
        if let Some(e) = &self.error {
            ui.colored_label(WARNING, e);
        }
        generated.is_some_and(|m| m.is_ok())
    }

    fn commit(&self, ed: &mut Editor) -> Result<(), String> {
        let mesh = self.draft.profile.mesh()?;
        let previous = ed.generation;
        if let Some((index, generation)) = self.edit {
            if ed.state.selected != Some(index) || generation != previous {
                return Err("The selection changed. Reopen the profile.".into());
            }
            if self.draft.profile == self.initial.profile
                && self.draft.smooth == self.initial.smooth
            {
                return Ok(());
            }
            ed.change(|s| {
                s.components.clear();
                s.invalidate_mask();
                let obj = &mut s.scene.objects[index];
                obj.mesh = Arc::new(mesh);
                obj.smooth = self.draft.smooth;
            });
        } else {
            ed.add("Revolved mesh", mesh, self.draft.smooth);
        }
        if previous == ed.generation {
            return Err(ed.status.clone());
        }
        ed.mode = Mode::Object;
        ed.status = "Revolved mesh · edit the profile in Object".into();
        Ok(())
    }

    fn record(&mut self, before: Shape) {
        if before.profile == self.draft.profile && before.smooth == self.draft.smooth {
            return;
        }
        self.error = None;
        if self.undo.len() == 64 {
            self.undo.remove(0);
        }
        self.undo.push(before);
        self.redo.clear();
    }
}
impl App {
    pub(super) fn new_profile(&mut self) {
        self.playing = false;
        self.add_menu = false;
        self.profile = Some(Studio::new(Profile::vase(), true, None, &self.gpu.device));
    }
    pub(super) fn edit_profile(&mut self) {
        let Some(index) = self.ed.state.selected else {
            return;
        };
        let object = &self.ed.state.scene.objects[index];
        if object.base.is_some()
            || object.vertex_colors.is_some()
            || object.texture.is_some()
            || self.ed.state.mask_count() > 0
        {
            self.ed.status =
                "Apply modifiers, clear sculpt masks and remove image maps and vertex colors first"
                    .into();
            return;
        }
        let Some(profile) = Profile::from_mesh(&object.mesh) else {
            self.ed.status =
                "Select an unmodified revolved mesh or use Add → Revolve profile".into();
            return;
        };
        self.playing = false;
        self.profile = Some(Studio::new(
            profile,
            object.smooth,
            Some((index, self.ed.generation)),
            &self.gpu.device,
        ));
    }

    pub(super) fn profile_dialog(&mut self, ctx: &Context) {
        let Some(mut editor) = self.profile.take() else {
            return;
        };
        let mut close = false;
        let modal = Modal::new(Id::unique("Revolve profile")).show(ctx, |ui| {
            ui.set_max_width((ctx.content_rect().width() - 48.).min(740.));
            let before = editor.draft.clone();
            if ui.input(|i| i.pointer.primary_pressed()) {
                editor.before_drag = Some(before.clone());
            }
            let valid = editor.update(ui, &self.gpu);
            if !ui.input(|i| i.pointer.primary_down()) {
                let prior = editor.before_drag.take().unwrap_or(before);
                editor.record(prior);
            }
            ui.separator();
            ui.horizontal_wrapped(|ui| {
                if ui
                    .add_enabled(!editor.undo.is_empty(), Button::new("Undo"))
                    .clicked()
                    && let Some(item) = editor.undo.pop()
                {
                    editor.redo.push(editor.draft.clone());
                    editor.replace(item);
                }
                if ui
                    .add_enabled(!editor.redo.is_empty(), Button::new("Redo"))
                    .clicked()
                    && let Some(item) = editor.redo.pop()
                {
                    editor.undo.push(editor.draft.clone());
                    editor.replace(item);
                }
                ui.separator();
                let label = if editor.edit.is_some() {
                    "Apply profile"
                } else {
                    "Create mesh"
                };
                if ui
                    .add_enabled(valid, Button::new(RichText::new(label).color(GOLD)))
                    .clicked()
                {
                    match editor.commit(&mut self.ed) {
                        Ok(()) => {
                            self.tab = Tab::Object;
                            close = true;
                        }
                        Err(e) => editor.error = Some(e),
                    }
                }
                close |= ui.button("Cancel").clicked();
            });
        });
        if !(close || modal.should_close()) {
            self.profile = Some(editor);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fast_drag_and_incremental_drag_end_at_release_position() {
        let mut s = Shape {
            profile: Profile::vase(),
            index: 1,
            smooth: true,
        };
        let chart = Chart::fit(&s.profile);
        let area = Rect::from_min_size(Pos2::ZERO, Vec2::splat(340.));
        let start = chart.to_screen(area, s.profile.points[8]);
        let end = start + vec2(19., -2.);
        let click = |pos, pressed| Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        let events = [
            click(start, true),
            Event::PointerMoved(start + vec2(7., 0.)),
            click(end, false),
        ];
        for split in 0..=events.len() {
            let mut draft = s.clone();
            let mut handle = Handle::default();
            for batch in [&events[..split], &events[split..]] {
                handle.update(&mut draft, chart, area, false, batch);
            }
            assert_eq!(draft.index, 8);
            assert_eq!(draft.profile.points[8], chart.to_local(area, end, false));
            assert!(handle.picked.is_none());
            draft.profile.mesh().unwrap();
        }
        let original = s.profile.clone();
        Handle::default().update(
            &mut s,
            chart,
            area,
            false,
            &[click(start, true), click(start, false)],
        );
        assert_eq!(s.index, 8);
        assert_eq!(s.profile, original);
    }
    #[test]
    fn splitting_edge_preserves_closed_and_open_profiles() {
        for profile in [Profile::vase(), Profile::ring()] {
            let index = profile.points.len() - 1;
            let mut s = Shape {
                profile: profile.clone(),
                index,
                smooth: true,
            };
            s.insert();
            assert_eq!(s.profile.points.len(), profile.points.len() + 1);
            s.profile.mesh().unwrap();
            s.remove();
            assert_eq!(s.profile, profile);
        }
    }
}
