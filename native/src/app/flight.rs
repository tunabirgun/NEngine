//! Author world-space motion in a private draft. Only a successful bake edits keys.
use super::*;
use crate::flight::{Curve, Path, Target, apply};
mod canvas;
#[cfg(test)]
mod tests;

pub(super) struct Draft {
    target: Target,
    stamp: u64,
    initial: Path,
    path: Path,
    selected: usize,
    canvas: canvas::Canvas,
    frame: u32,
    playing: bool,
    clock: Instant,
    replace: bool,
    error: Option<String>,
}

#[derive(Clone, Copy)]
enum Preset {
    Orbit,
    Arc,
    Rise,
}

fn preset(scene: &Scene, target: Target, kind: Preset) -> (Vec<Vec3>, bool) {
    let (origin, axis) = match target {
        Target::Camera => {
            let eye = scene.camera.eye();
            (eye, (eye - scene.camera.target) * Vec3::new(1., 0., 1.))
        }
        Target::Object(i) => {
            let o = &scene.objects[i];
            let (lo, hi) = o.bounds();
            (
                o.transform.position,
                Vec3::Z * (hi - lo).max_element().clamp(0.1, 1000.),
            )
        }
    };
    let axis = if axis.length() < 0.01 { Vec3::Z } else { axis };
    let height = Vec3::Y * axis.length();
    let (turn, lift, n, closed) = match kind {
        Preset::Orbit => (1., 0., 8, true),
        Preset::Arc => (0.35, 0., 5, false),
        Preset::Rise => (0.75, 1., 8, false),
    };
    let points = (0..n)
        .map(|i| {
            let t = i as f32 / if closed { n } else { n - 1 } as f32;
            let angle = t * turn * std::f32::consts::TAU;
            let offset = if matches!(kind, Preset::Arc) {
                (std::f32::consts::PI * t).sin() * 0.55
            } else {
                lift * t
            };
            origin + (glam::Quat::from_rotation_y(angle) * axis - axis) + offset * height
        })
        .collect();
    (points, closed)
}

fn coordinates(ui: &mut Ui, p: &mut Vec3) {
    for (i, name) in ["X ", "Y ", "Z "].into_iter().enumerate() {
        ui.add(
            DragValue::new(&mut p[i])
                .range(-1e6..=1e6)
                .speed(0.02)
                .prefix(name),
        );
    }
}

impl Draft {
    fn new(ed: &Editor, target: Target) -> Self {
        let scene = &ed.state.scene;
        let initial = match target {
            Target::Camera => scene.camera_flight.as_deref(),
            Target::Object(i) => scene.objects[i].flight.as_deref(),
        }
        .cloned()
        .unwrap_or_else(|| Path {
            points: preset(scene, target, Preset::Orbit).0,
            closed: true,
            start: 1,
            duration: scene.end.clamp(4, 4096),
            ease: false,
            orient: false,
            bank: 0.,
            target: scene.camera.target,
        });
        Self {
            target,
            stamp: ed.generation,
            canvas: canvas::Canvas::new(&initial),
            frame: scene
                .frame
                .clamp(initial.start, initial.start + initial.duration),
            path: initial.clone(),
            initial,
            selected: 0,
            playing: true,
            clock: Instant::now(),
            replace: false,
            error: None,
        }
    }
    fn track(&self, scene: &Scene) -> (usize, bool) {
        match self.target {
            Target::Camera => (scene.camera_keys.len(), scene.camera_flight.is_some()),
            Target::Object(i) => {
                let o = &scene.objects[i];
                (o.keys.len(), o.flight.is_some())
            }
        }
    }
    fn valid(&self, ed: &Editor) -> bool {
        ed.generation == self.stamp
            && match self.target {
                Target::Camera => true,
                Target::Object(i) => ed.state.selected == Some(i) && ed.state.active().is_some(),
            }
    }
    fn commit(&self, ed: &mut Editor, detach: bool) -> Result<(), String> {
        if !self.valid(ed) {
            return Err("The project changed. Reopen the path editor.".into());
        }
        let mut candidate = ed.state.scene.clone();
        if detach {
            match self.target {
                Target::Camera => candidate.camera_flight = None,
                Target::Object(i) => candidate.objects[i].flight = None,
            }
        } else {
            if self.track(&candidate).0 > 0 && !self.replace {
                return Err("Confirm replacement of the current keys.".into());
            }
            apply(&mut candidate, self.target, &self.path)?;
        }
        files::check_project_size(&candidate)?;
        let before = ed.state.clone();
        ed.state.scene = candidate;
        ed.record(before, false);
        ed.status = if detach {
            "Detached the path and kept the existing keys".into()
        } else {
            format!(
                "Baked {} keys · Reopen the path editor to adjust the route",
                self.path.duration + 1
            )
        };
        Ok(())
    }
    fn reset(&mut self) {
        self.canvas.fit(&self.path);
        self.selected = 0;
        self.frame = self.path.start;
        self.error = None;
    }
    fn presets(&mut self, ui: &mut Ui, scene: &Scene) {
        ui.horizontal_wrapped(|ui| {
            ui.heading(if self.target == Target::Camera {
                "Camera path"
            } else {
                "Follow path"
            });
            for (name, kind) in [
                ("Orbit", Preset::Orbit),
                ("Arc", Preset::Arc),
                ("Rise", Preset::Rise),
            ] {
                if ui.button(name).clicked() {
                    (self.path.points, self.path.closed) = preset(scene, self.target, kind);
                    self.path.target = scene.camera.target;
                    self.reset();
                }
            }
            if scene
                .objects
                .iter()
                .enumerate()
                .any(|(i, o)| o.sweep.is_some() && self.target != Target::Object(i))
            {
                ui.menu_button("From sweep", |ui| {
                    ui.weak("Copy the original curve at this frame");
                    ScrollArea::vertical().max_height(200.).show(ui, |ui| {
                        for (i, object) in scene.objects.iter().enumerate() {
                            if object.sweep.is_none() || self.target == Target::Object(i) {
                                continue;
                            }
                            if ui
                                .button(format!("{}  ·  {}", i + 1, object.name))
                                .clicked()
                            {
                                match Path::from_sweep(scene, i) {
                                    Ok(route) => {
                                        self.path.points = route.points;
                                        self.path.closed = route.closed;
                                        self.path.start = route.start;
                                        self.path.duration = route.duration;
                                        self.path.orient = route.orient;
                                        self.reset();
                                    }
                                    Err(e) => self.error = Some(e),
                                }
                                ui.close();
                            }
                        }
                    });
                });
            }
            if ui.button("Reset").clicked() {
                self.path = self.initial.clone();
                self.reset();
            }
            if let Target::Object(i) = self.target {
                ui.add(Label::new(&scene.objects[i].name).truncate());
            }
        });
    }
    fn points(&mut self, ui: &mut Ui, scene: &Scene) {
        self.canvas.draw(
            ui,
            &mut self.path,
            &mut self.selected,
            self.frame,
            scene,
            self.target,
        );
        ui.horizontal_wrapped(|ui| {
            let points = &mut self.path.points;
            let n = points.len();
            let mut index = self.selected + 1;
            ui.add(
                DragValue::new(&mut index)
                    .range(1..=n)
                    .prefix("Point ")
                    .suffix(format!(" / {n}")),
            );
            self.selected = index - 1;
            coordinates(ui, &mut points[self.selected]);
            if ui.add_enabled(n < 64, Button::new("Insert")).clicked() {
                let i = if !self.path.closed && self.selected == n - 1 {
                    n - 2
                } else {
                    self.selected
                };
                points.insert(i + 1, points[i].lerp(points[(i + 1) % n], 0.5));
                self.selected = i + 1;
            }
            let min = if self.path.closed { 3 } else { 2 };
            if ui.add_enabled(n > min, Button::new("Remove")).clicked() {
                points.remove(self.selected);
                self.selected = self.selected.min(points.len() - 1);
            }
        });
        ui.horizontal_wrapped(|ui| {
            if self.target == Target::Camera {
                ui.strong("Look at");
                coordinates(ui, &mut self.path.target);
                ui.weak("Fixed target · current lens");
            } else {
                ui.checkbox(&mut self.path.orient, "Align +Z to path");
                ui.add_enabled(
                    self.path.orient,
                    DragValue::new(&mut self.path.bank)
                        .range(-360.0..=360.)
                        .prefix("Bank ")
                        .suffix("°"),
                );
                ui.weak(if self.path.orient {
                    "Keeps current scale"
                } else {
                    "Keeps current rotation and scale"
                });
            }
        });
    }
    fn timing(&mut self, ui: &mut Ui, scene: &Scene) {
        let path = &mut self.path;
        ui.horizontal_wrapped(|ui| {
            ui.add_enabled(
                path.points.len() > 2,
                Checkbox::new(&mut path.closed, "Closed"),
            );
            ui.checkbox(&mut path.ease, "Ease in/out");
            let minimum = if path.closed { 3 } else { 1 };
            ui.add(
                DragValue::new(&mut path.start)
                    .range(1..=100000 - minimum)
                    .prefix("Start "),
            );
            ui.add(
                DragValue::new(&mut path.duration)
                    .range(minimum..=4096.min(100000 - path.start))
                    .prefix("Duration ")
                    .suffix(" f"),
            );
            let fit = scene.end - u32::from(!path.closed);
            if ui
                .add_enabled((minimum..=4096).contains(&fit), Button::new("Fit timeline"))
                .clicked()
            {
                path.start = 1;
                path.duration = fit;
            }
        });
        let a = path.start;
        let b = a + path.duration - u32::from(path.closed);
        self.frame = self.frame.clamp(a, b);
        let fps = scene.fps as f64;
        if self.playing {
            let advance = (self.clock.elapsed().as_secs_f64() * fps) as u32;
            if advance > 0 {
                self.frame = a + (self.frame - a + advance) % (b - a + 1);
                self.clock += Duration::from_secs_f64(advance as f64 / fps);
            }
            ui.ctx()
                .request_repaint_after(Duration::from_secs_f64(1. / fps.min(30.)));
        }
        ui.horizontal_wrapped(|ui| {
            if ui
                .button(if self.playing { "Pause" } else { "Preview" })
                .clicked()
            {
                self.playing = !self.playing;
                self.clock = Instant::now();
                ui.ctx().request_repaint();
            }
            ui.spacing_mut().slider_width = (ui.available_width() - 350.).max(92.);
            if ui
                .add(Slider::new(&mut self.frame, a..=b).text("Frame"))
                .changed()
            {
                self.playing = false;
                ui.ctx().request_repaint();
            }
            ui.weak(format!(
                "{a}–{b} · {} fps · End {}",
                scene.fps,
                scene.end.max(b)
            ));
        });
        if path.closed {
            ui.weak(format!(
                "Closing key at {} · For a continuous loop, start at 1 and match duration to End.",
                b + 1
            ));
        } else {
            ui.weak(format!(
                "Last key at {b} · An open path holds the final pose."
            ));
        }
    }
    fn show(&mut self, ui: &mut Ui, app: &mut App) -> bool {
        let scene = &app.ed.state.scene;
        let (keys, saved) = self.track(scene);
        let height = (ui.ctx().content_rect().height() - 130.).max(100.);
        ui.set_width((ui.ctx().content_rect().width() - 64.).clamp(270., 720.));
        ui.set_max_height(height + 104.);
        ScrollArea::vertical().max_height(height).show(ui, |ui| {
            let before = self.path.clone();
            self.presets(ui, scene);
            self.timing(ui, scene);
            self.points(ui, scene);
            if self.path != before {
                self.error = None;
                ui.ctx().request_repaint();
            }
            if keys > 0 {
                ui.checkbox(
                    &mut self.replace,
                    format!("Replace all {keys} keys, timing and cuts on this track"),
                );
            }
        });
        ui.separator();
        let curve_error = self.canvas.error();
        let enabled = curve_error.is_none() && (keys == 0 || self.replace);
        if let Some(e) = curve_error.or(self.error.as_deref()) {
            ui.colored_label(GOLD, e);
        }
        ui.horizontal_wrapped(|ui| {
            let bake = ui
                .add_enabled(enabled, Button::new(RichText::new("Bake path").color(GOLD)))
                .clicked();
            let detach = saved
                && ui
                    .button("Detach path")
                    .on_hover_text("Forget the saved route. Keep all existing keys.")
                    .clicked();
            if bake || detach {
                match self.commit(&mut app.ed, detach) {
                    Ok(()) => {
                        if !detach {
                            app.camera_track = self.target == Target::Camera;
                            if app.camera_track {
                                app.camera_preview = true;
                            }
                        }
                        return true;
                    }
                    Err(e) => {
                        self.error = Some(e);
                        self.playing = false;
                    }
                }
            }
            let close = ui.button("Cancel").clicked();
            ui.weak("Keys stay editable. Key edits leave the saved route unchanged.");
            close
        })
        .inner
    }
}

impl App {
    pub(super) fn new_flight(&mut self, camera: bool) {
        self.add_menu = false;
        self.playing = false;
        let target = if camera {
            Target::Camera
        } else if let Some(i) = self.ed.state.selected {
            Target::Object(i)
        } else {
            self.ed.status = "Select an object first".into();
            return;
        };
        self.flight = Some(Draft::new(&self.ed, target));
    }
    pub(super) fn flight_ui(&mut self, ctx: &Context) {
        let Some(mut draft) = self.flight.take() else {
            return;
        };
        if !draft.valid(&self.ed) {
            self.ed.status = "The project changed. Reopen the path editor.".into();
            return;
        }
        let modal = Modal::new(Id::unique("Follow path")).show(ctx, |ui| draft.show(ui, self));
        if !modal.inner && !modal.should_close() {
            self.flight = Some(draft);
        }
    }
}
