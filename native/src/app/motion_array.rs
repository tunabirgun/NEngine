//! Preview only the repeated object. Commit builds the same array in the
//! complete document, preserving unrelated tracks and the project camera.
use super::*;
use crate::motion_array::{self, Effect, Layout, Settings};
use crate::scene::{Camera, Object};

pub(super) struct Draft {
    index: usize,
    stamp: u64,
    settings: Settings,
    initial: Settings,
    rendered: Option<Settings>,
    scene: Option<Scene>,
    view: preview::Preview,
    bounds: (Vec3, Vec3),
    range: [u32; 2],
    frame: u32,
    playing: bool,
    clock: Instant,
    fit: bool,
    error: Option<String>,
}

fn defaults(source: &Object, scene: &Scene) -> Settings {
    let (lo, hi) = source.bounds();
    let span = (hi - lo).max_element().clamp(0.1, 1000.);
    let count = (240_000 / source.mesh.triangles.len().max(1)).clamp(2, 8) as u32;
    Settings {
        layout: Layout::Line,
        count,
        effect: if source.keys.is_empty() {
            Effect::Rise
        } else {
            Effect::Follow
        },
        spacing: Vec3::new(span * 1.2, 0., 0.),
        radius: span * (count as f32 * 0.21).max(1.),
        height: span * 0.8,
        turn: 55.,
        scale_from: 0.4,
        duration: (scene.fps / 2).clamp(6, 120),
        delay: (scene.fps / 8).max(1),
        start: scene.frame,
        ..Default::default()
    }
}

fn draft_scene(source: &Object, settings: Settings, fps: u32) -> Result<Scene, String> {
    if !source.visible {
        return Err("Show the selected object before making a motion array.".into());
    }
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.end = 1;
    scene.fps = fps;
    scene.background = Vec3::new(0.018, 0.024, 0.033);
    scene.ambient = 0.5;
    scene.energy = 3.1;
    scene.soft_highlights = true;
    scene.objects.push(source.clone());
    motion_array::apply(&mut scene, 0, settings)?;
    Ok(scene)
}

// Bound every pose without scrubbing a potentially long timeline. Scale
// and position interpolate between their keys. The sphere covers all turns.
fn envelope(scene: &Scene) -> (Vec3, Vec3) {
    let size = scene.objects[0]
        .mesh
        .positions
        .iter()
        .fold(Vec3::ZERO, |m, p| m.max(p.abs()));
    let (mut low, mut high) = (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY));
    for o in &scene.objects {
        let mut scales = Vec3::ZERO;
        let mut lo = o.transform.position;
        let mut hi = lo;
        for t in std::iter::once(&o.transform).chain(o.keys.values()) {
            lo = lo.min(t.position);
            hi = hi.max(t.position);
            scales = scales.max(t.scale);
        }
        let r = Vec3::splat((size * scales).length());
        low = low.min(lo - r);
        high = high.max(hi + r);
    }
    (low, high)
}

fn fit_camera(cam: &mut Camera, (lo, hi): (Vec3, Vec3), aspect: f32) {
    cam.target = (lo + hi) * 0.5;
    let (x, y) = cam.axes();
    let z = (cam.eye() - cam.target).normalize_or_zero();
    let slope = (cam.fov.to_radians() * 0.5).tan();
    let half = (hi - lo) * 0.5;
    let mut distance = 0.05_f32;
    for i in 0..8 {
        let sign = |bit| if i & bit == 0 { -1. } else { 1. };
        let point = half * Vec3::new(sign(1), sign(2), sign(4));
        let extent = (point.dot(x).abs() / aspect.max(0.1)).max(point.dot(y).abs());
        distance = distance.max(point.dot(z) + extent * 1.08 / slope);
    }
    cam.distance = distance.min(4000.);
}

fn commit(ed: &mut Editor, index: usize, stamp: u64, settings: Settings) -> Result<(), String> {
    if ed.state.selected != Some(index) || ed.generation != stamp {
        return Err("The selection or project changed. Reopen Motion array.".into());
    }
    let mut candidate = ed.state.scene.clone();
    motion_array::apply(&mut candidate, index, settings)?;
    files::check_project_size(&candidate)?;
    let before = ed.state.clone();
    ed.state.scene = candidate;
    ed.state.select(Some(index));
    ed.record(before, false);
    ed.mode = Mode::Object;
    ed.status = format!(
        "Motion array · {} objects · individual tracks are editable",
        settings.count
    );
    Ok(())
}

// Give the scroll viewport its full budget even when the previous layout
// was shorter (e.g. switching from Still to Wave). Keep actions in the modal.
fn body(ui: &mut Ui, draw: impl FnOnce(&mut Ui)) {
    let height = (ui.ctx().content_rect().height() - 112.).max(100.);
    ui.set_width((ui.ctx().content_rect().width() - 64.).clamp(270., 640.));
    ui.set_max_height(height + 76.);
    ScrollArea::vertical().max_height(height).show(ui, draw);
}

impl Draft {
    fn controls(&mut self, ui: &mut Ui, scene: &Scene) {
        let s = &mut self.settings;
        ui.horizontal_wrapped(|ui| {
            ui.strong("Layout");
            ui.selectable_value(&mut s.layout, Layout::Line, "Line");
            if ui
                .selectable_value(&mut s.layout, Layout::Grid, "Grid")
                .changed()
                && s.spacing.z == 0.
                && s.spacing.y == 0.
            {
                s.spacing.z = s.spacing.x.abs().max(0.1);
            }
            ui.selectable_value(&mut s.layout, Layout::Ring, "Ring");
            ui.separator();
            ui.add(DragValue::new(&mut s.count).range(2..=256).prefix("Count "));
            if s.layout == Layout::Grid {
                ui.add(
                    DragValue::new(&mut s.columns)
                        .range(1..=s.count)
                        .prefix("Columns "),
                );
            }
        });
        ui.horizontal_wrapped(|ui| {
            if s.layout == Layout::Ring {
                ui.add(
                    DragValue::new(&mut s.radius)
                        .speed(0.02)
                        .range(0.001..=10000.)
                        .prefix("Radius "),
                );
                ui.checkbox(&mut s.face_out, "Face outward");
                ui.weak("Centered on the source pivot");
            } else {
                ui.weak(if s.layout == Layout::Grid {
                    "Column and row steps"
                } else {
                    "Step per copy"
                });
                for (axis, label) in ["X ", "Y ", "Z "].into_iter().enumerate() {
                    ui.add(
                        DragValue::new(&mut s.spacing[axis])
                            .prefix(label)
                            .range(-10000.0..=10000.)
                            .speed(0.025),
                    );
                }
                if s.layout == Layout::Grid {
                    ui.weak("X across · Y and Z between rows");
                }
            }
        });
        ui.separator();
        let animated = self.initial.effect == Effect::Follow;
        ui.horizontal_wrapped(|ui| {
            ui.strong("Motion");
            if animated {
                ui.strong("Follow source keys");
                ui.weak("Includes timing curves and cuts");
            } else {
                ui.selectable_value(&mut s.effect, Effect::Still, "Still");
                ui.selectable_value(&mut s.effect, Effect::Rise, "Rise");
                if ui
                    .selectable_value(&mut s.effect, Effect::Wave, "Wave")
                    .clicked()
                {
                    s.start = 1;
                    s.duration = scene.end.clamp(4, 600);
                    s.delay = (s.duration / s.count).max(1);
                }
            }
            if s.effect != Effect::Still {
                ui.separator();
                ui.add(
                    DragValue::new(&mut s.delay)
                        .range(0..=100000)
                        .prefix("Delay ")
                        .suffix(" f"),
                );
                ui.checkbox(&mut s.reverse, "Reverse order");
            }
        });
        if matches!(s.effect, Effect::Rise | Effect::Wave) {
            ui.horizontal_wrapped(|ui| {
                let wave = s.effect == Effect::Wave;
                ui.add(
                    DragValue::new(&mut s.start)
                        .range(1..=100000)
                        .prefix("Start "),
                );
                let min = if wave { 4 } else { 1 };
                ui.add(
                    DragValue::new(&mut s.duration)
                        .range(min..=99999)
                        .prefix(if wave { "Period " } else { "Duration " })
                        .suffix(" f"),
                );
                ui.add(
                    DragValue::new(&mut s.height)
                        .speed(0.02)
                        .range(-10000.0..=10000.)
                        .prefix("Height "),
                );
                ui.add(
                    DragValue::new(&mut s.turn)
                        .range(-3600.0..=3600.)
                        .prefix("Turn ")
                        .suffix("°"),
                );
                if !wave {
                    ui.add(
                        DragValue::new(&mut s.scale_from)
                            .speed(0.01)
                            .range(0.001..=10.)
                            .prefix("Start scale "),
                    );
                }
            });
            if s.effect == Effect::Wave {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .add_enabled(
                            (4..100000).contains(&scene.end),
                            Button::new("Fit one cycle"),
                        )
                        .clicked()
                    {
                        s.start = 1;
                        s.duration = scene.end;
                    }
                    ui.weak("One vertical cycle with a delayed turn around Y");
                });
            }
        }
    }

    fn preview(&mut self, ui: &mut Ui, app: &App) {
        let ctx = ui.ctx().clone();
        let width = ui.available_width();
        ui.horizontal_wrapped(|ui| {
            ui.heading("Motion array");
            if ui.button("Reset").clicked() {
                self.settings = self.initial;
                self.error = None;
                self.rendered = None;
            }
            ui.checkbox(&mut self.fit, "Frame array in viewport")
                .on_hover_text(
                    "Adjust the inspection view only. Your project camera stays intact.",
                );
        });
        self.controls(ui, &app.ed.state.scene);
        let changed = self.rendered != Some(self.settings);
        if changed {
            self.rendered = Some(self.settings);
            self.error = None;
            self.scene = None;
            let scene = &app.ed.state.scene;
            if let Some(source) = scene.objects.get(self.index) {
                match draft_scene(source, self.settings, scene.fps) {
                    Ok(sample) => {
                        self.bounds = envelope(&sample);
                        let first = sample
                            .objects
                            .iter()
                            .filter_map(|o| o.keys.first_key_value().map(|(&k, _)| k))
                            .min()
                            .unwrap_or(1);
                        self.range = [first, sample.end.max(first)];
                        self.frame = self.frame.clamp(self.range[0], self.range[1]);
                        self.clock = Instant::now();
                        self.scene = Some(sample);
                    }
                    Err(e) => self.error = Some(e),
                }
            } else {
                self.error = Some("Select the source object again".into());
            }
        }
        let size = vec2(width, width * 0.375);
        let (area, response) = ui.allocate_exact_size(size, Sense::drag());
        let painter = ui.painter();
        painter.rect_filled(area, 5., INK);
        if response.dragged() {
            self.view.yaw -= response.drag_delta().x * 0.01;
            self.view.pitch = (self.view.pitch + response.drag_delta().y * 0.01).clamp(-1.5, 1.5);
        }
        if let Some(scene) = self.scene.as_mut() {
            let [a, b] = self.range;
            if self.playing && b > a {
                let fps = scene.fps as f64;
                let advance = (self.clock.elapsed().as_secs_f64() * fps) as u32;
                if advance > 0 {
                    self.frame = a + (self.frame - a + advance) % (b - a + 1);
                    self.clock += Duration::from_secs_f64(advance as f64 / fps);
                }
                ctx.request_repaint_after(Duration::from_secs_f64(1. / fps.min(30.)));
            }
            if changed || response.dragged() || scene.frame != self.frame {
                scene.camera.yaw = self.view.yaw;
                scene.camera.pitch = self.view.pitch;
                fit_camera(&mut scene.camera, self.bounds, size.x / size.y);
                let result = scene
                    .seek(self.frame)
                    .and_then(|()| self.view.render(&ctx, &app.gpu, scene, [768, 288]));
                if let Err(e) = result {
                    self.playing = false;
                    self.error = Some(e);
                    self.view.texture = None;
                }
            }
            if let Some(t) = &self.view.texture {
                painter.image(
                    t.id(),
                    area,
                    Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                    Color32::WHITE,
                );
            }
            if b > a {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .button(if self.playing { "Pause" } else { "Preview" })
                        .clicked()
                    {
                        self.playing = !self.playing;
                        self.clock = Instant::now();
                        ctx.request_repaint();
                    }
                    ui.spacing_mut().slider_width = (width - 240.).max(85.);
                    if ui
                        .add(Slider::new(&mut self.frame, a..=b).text("Frame"))
                        .changed()
                    {
                        self.playing = false;
                        ctx.request_repaint();
                    }
                    ui.weak(format!("{a}–{b} · {} fps", scene.fps));
                });
            }
            let n = self.settings.count;
            let triangles = scene.objects[0].mesh.triangles.len() * n as usize;
            let end = app.ed.state.scene.end.max(b);
            ui.weak(format!("{n} objects including the source · {triangles} triangles · End {end} · Drag to orbit"));
        }
    }
    fn show(&mut self, ui: &mut Ui, app: &mut App) -> bool {
        body(ui, |ui| self.preview(ui, app));
        ui.separator();
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(
                    self.scene.is_some(),
                    Button::new(RichText::new("Create array").color(GOLD)),
                )
                .clicked()
            {
                match commit(&mut app.ed, self.index, self.stamp, self.settings) {
                    Ok(()) => {
                        if self.fit {
                            let mut cam = app.ed.view();
                            cam.pitch = self.view.pitch;
                            cam.yaw = self.view.yaw;
                            fit_camera(&mut cam, self.bounds, app.aspect);
                            app.ed.inspection = Some(cam);
                            app.camera_preview = false;
                        }
                        app.tab = Tab::Object;
                        app.camera_track = false;
                        return true;
                    }
                    Err(e) => {
                        self.error = Some(e);
                        self.playing = false;
                    }
                }
            }
            let close = ui.button("Cancel").clicked();
            if let Some(e) = &self.error {
                ui.colored_label(GOLD, e);
            } else {
                ui.weak("Creates independent objects. Undo removes the whole array.");
            }
            close
        })
        .inner
    }
}

impl App {
    pub(super) fn new_motion_array(&mut self) {
        self.add_menu = false;
        self.playing = false;
        let Some(index) = self.ed.state.selected else {
            return;
        };
        let scene = &self.ed.state.scene;
        let settings = defaults(&scene.objects[index], scene);
        self.motion_array = Some(Draft {
            index,
            stamp: self.ed.generation,
            settings,
            initial: settings,
            rendered: None,
            scene: None,
            view: preview::Preview::new(&self.gpu.device),
            bounds: (Vec3::ZERO, Vec3::ZERO),
            range: [1, 1],
            frame: scene.frame,
            playing: true,
            clock: Instant::now(),
            fit: true,
            error: None,
        });
    }
    pub(super) fn array_dialog(&mut self, ctx: &Context) {
        let Some(mut draft) = self.motion_array.take() else {
            return;
        };
        let modal = Modal::new(Id::unique("Motion array")).show(ctx, |ui| draft.show(ui, self));
        if !modal.inner && !modal.should_close() {
            self.motion_array = Some(draft);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actions_stay_visible_as_the_preview_grows() {
        for window in [vec2(1320., 840.), vec2(840., 590.), vec2(560., 360.)] {
            let ctx = Context::default();
            let screen = Rect::from_min_size(Pos2::ZERO, window);
            let mut button = Rect::NOTHING;
            let mut clip = Rect::NOTHING;
            for height in [290., 290., 540., 540., 1200., 1200.] {
                let input = RawInput {
                    screen_rect: Some(screen),
                    ..Default::default()
                };
                let mut output = ctx.run_ui(input, |root| {
                    Modal::new(Id::unique("Preview size test")).show(root.ctx(), |ui| {
                        body(ui, |ui| {
                            ui.allocate_space(vec2(ui.available_width(), height));
                        });
                        ui.separator();
                        ui.horizontal(|ui| {
                            button = ui
                                .button("Create array")
                                .rect
                                .union(ui.button("Cancel").rect);
                        });
                        clip = ui.clip_rect();
                    });
                });
                output.textures_delta.clear();
            }
            assert!(
                clip.contains_rect(button) && screen.contains_rect(button),
                "{window:?} {button:?} {clip:?}"
            );
        }
    }
    #[test]
    fn motion_array_preview_apply_undo_and_redo_agree() {
        let mut scene = Scene::empty();
        scene.objects.push(Object::new("Tile", Mesh::cube(), false));
        scene.frame = 42;
        let mut ed = Editor::new(scene);
        let settings = Settings {
            effect: Effect::Wave,
            layout: Layout::Ring,
            count: 12,
            delay: 10,
            duration: 120,
            ..Default::default()
        };
        let mut draft = draft_scene(ed.state.active().unwrap(), settings, 30).unwrap();
        draft.seek(42).unwrap();
        let mut cam = draft.camera;
        fit_camera(&mut cam, envelope(&draft), 1.6);
        assert!(cam.distance > 0. && cam.target.is_finite());
        assert_eq!(ed.state.scene.objects.len(), 1);
        commit(&mut ed, 0, 0, settings).unwrap();
        assert_eq!(ed.state.scene.objects.len(), 12);
        for (a, b) in draft.objects.iter().zip(&ed.state.scene.objects) {
            assert_eq!(a.transform, b.transform);
        }
        assert!(commit(&mut ed, 0, 0, settings).is_err());
        ed.undo();
        assert_eq!(ed.state.scene.objects.len(), 1);
        assert!(!ed.dirty());
        ed.redo();
        assert_eq!(ed.state.scene.objects.len(), 12);
        assert!(ed.dirty());
    }
    #[test]
    fn wrong_source_or_invalid_duration_leaves_document_untouched() {
        let mut ed = Editor::new(Scene::default());
        let bad = Settings {
            effect: Effect::Wave,
            duration: 3,
            ..Default::default()
        };
        for id in [0, 1] {
            assert!(commit(&mut ed, id, 0, bad).is_err());
            assert_eq!(ed.generation, 0);
            assert!(!ed.dirty());
        }
    }
}
