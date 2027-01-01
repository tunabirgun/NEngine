use super::*;
use crate::scene::Interpolation;

mod markers;
mod retime;
mod timing;
pub(super) use markers::MarkerUi;
pub(super) use timing::TimingUi;

#[derive(Clone, Copy)]
struct Scale {
    rect: Rect,
    end: u32,
}
impl Scale {
    fn x(self, frame: u32) -> f32 {
        let span = (self.end - 1).max(1) as f32;
        self.rect.left() + 5. + (frame - 1) as f32 / span * (self.rect.width() - 10.).max(1.)
    }
    fn at(self, x: f32) -> u32 {
        let t = ((x - self.rect.left() - 5.) / (self.rect.width() - 10.).max(1.)).clamp(0., 1.);
        1 + (t * (self.end - 1) as f32).round() as u32
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Track {
    Camera,
    Object,
    Pose,
}

#[derive(Clone, Copy)]
pub(super) struct KeyDrag {
    from: u32,
    track: Track,
    selected: Option<usize>,
    stamp: markers::Stamp,
}
impl KeyDrag {
    fn start(ed: &Editor, track: Track, from: u32) -> Self {
        Self {
            from,
            track,
            selected: ed.state.selected,
            stamp: markers::Stamp::new(ed),
        }
    }
    fn current(self, ed: &Editor, track: Track) -> bool {
        self.track == track
            && self.selected == ed.state.selected
            && self.stamp == markers::Stamp::new(ed)
    }
}

fn move_key(state: &mut State, track: Track, from: u32, to: u32) -> Result<(), String> {
    fn move_in<T>(
        keys: &mut std::collections::BTreeMap<u32, T>,
        from: u32,
        to: u32,
    ) -> Result<(), String> {
        if keys.contains_key(&to) {
            return Err(format!("Frame {to} already has a key"));
        }
        let v = keys.remove(&from).ok_or("The original key is missing")?;
        keys.insert(to, v);
        Ok(())
    }
    if !(1..=state.scene.end).contains(&to) {
        return Err("Frame is outside the playback range".into());
    }
    if track == Track::Camera {
        move_in(&mut state.scene.camera_keys, from, to)?;
        state.scene.camera_shutter_cuts.move_key(from, to);
        state.scene.camera_timing.move_key(from, to);
    } else if track == Track::Pose {
        state
            .active_mut()
            .and_then(|o| o.rig.as_mut())
            .ok_or("Select a rig first")?
            .move_key(from, to)?;
    } else {
        let o = state.active_mut().ok_or("Select a mesh first")?;
        move_in(&mut o.keys, from, to)?;
        o.shutter_cuts.move_key(from, to);
        o.timing.move_key(from, to);
    }
    state.scene.seek(to)
}

impl App {
    fn current_track(&self) -> Track {
        if self.camera_track {
            Track::Camera
        } else if self.inspector
            && self.tab == Tab::Rig
            && self.ed.state.active().is_some_and(|o| o.rig.is_some())
        {
            Track::Pose
        } else {
            Track::Object
        }
    }
    pub(super) fn scrub(&mut self, frame: u32) {
        self.playing = false;
        if let Err(e) = self.ed.state.scene.seek(frame) {
            self.ed.status = e;
        }
    }
    pub(super) fn timeline(&mut self, ui: &mut Ui) {
        let frame = Frame::new()
            .fill(INK)
            .inner_margin(Margin::symmetric(12, 7));
        egui::Panel::bottom("timeline").frame(frame).show(ui, |ui| {
            if self.controls.gesture.is_some() {
                ui.disable();
            }
            ui.horizontal_wrapped(|ui| self.transport(ui));
            if self.show_graph && self.current_track() != Track::Pose {
                self.graph
                    .show(ui, &mut self.ed, self.camera_track, &mut self.playing);
            } else {
                self.graph.suspend();
            }
            self.marker_ui.strip(ui, &mut self.ed, &mut self.playing);
            self.ruler(ui);
            self.status(ui);
        });
    }
    fn transport(&mut self, ui: &mut Ui) {
        if ui.button("First").clicked() {
            self.scrub(1)
        }
        if ui
            .button(if self.playing { "Pause" } else { "Play" })
            .on_hover_text("Space")
            .clicked()
        {
            self.toggle_play()
        }
        if ui.button("Last").clicked() {
            self.scrub(self.ed.state.scene.end)
        }
        let s = &self.ed.state.scene;
        let (mut frame, mut end, mut fps) = (s.frame, s.end, s.fps);
        if ui
            .add(DragValue::new(&mut frame).range(1..=end).prefix("Frame "))
            .changed()
        {
            self.scrub(frame);
        }
        let end_changed = ui
            .add(DragValue::new(&mut end).range(1..=100000).prefix("End "))
            .changed();
        let rate_changed = ui
            .add(DragValue::new(&mut fps).range(1..=240).suffix(" fps"))
            .changed();
        if end_changed || rate_changed {
            let before = self.ed.state.clone();
            self.ed.state.scene.end = end;
            self.ed.state.scene.fps = fps;
            if self.ed.state.scene.frame > end
                && let Err(e) = self.ed.state.scene.seek(end)
            {
                self.ed.state = before;
                self.ed.status = e;
                return;
            }
            self.ed
                .record(before, ui.input(|i| i.pointer.primary_down()));
        }
        ui.separator();
        ui.toggle_value(&mut self.camera_track, "Camera keys")
            .on_hover_text("Edit the camera track instead of the selected object");
        let pose = self.current_track() == Track::Pose;
        let grouped = !pose
            && !self.camera_track
            && self.ed.mode == Mode::Object
            && !self.ed.state.others.is_empty();
        let frame = self.ed.state.scene.frame;
        let keyed = if pose {
            ui.colored_label(GOLD, "Pose keys");
            self.ed
                .state
                .active()
                .unwrap()
                .rig
                .as_ref()
                .unwrap()
                .frames()
                .any(|f| f == frame)
        } else if self.camera_track {
            self.ed.state.scene.camera_keys.contains_key(&frame)
        } else if grouped {
            self.ed
                .state
                .selection()
                .iter()
                .any(|&i| self.ed.state.scene.objects[i].keys.contains_key(&frame))
        } else {
            self.ed
                .state
                .active()
                .is_some_and(|o| o.keys.contains_key(&frame))
        };
        let insert = Button::new(if grouped {
            "Key selection  I"
        } else if keyed {
            "Replace key"
        } else {
            "Insert key  I"
        });
        if ui
            .add_enabled(
                self.camera_track || self.ed.state.selected.is_some(),
                insert,
            )
            .clicked()
        {
            self.key(true)
        }
        if ui
            .add_enabled(
                keyed,
                Button::new(if grouped { "Remove keys" } else { "Remove key" }),
            )
            .clicked()
        {
            self.key(false)
        }
        if !pose {
            self.curve(ui);
            self.timing_ui
                .controls(ui, &mut self.ed, self.camera_track, &mut self.playing);
            retime::controls(ui, &mut self.ed, &mut self.camera_track, &mut self.playing);
            ui.toggle_value(&mut self.show_graph, "Graph")
                .on_hover_text("Edit channel values or inspect velocity and cuts");
        }
        ui.toggle_value(&mut self.paths.visible, "Path")
            .on_hover_text("Past and future poses. Adjust in View → Motion guides.");
        self.marker_ui.controls(ui, &mut self.ed, &mut self.playing);
        if let Some(job) = &self.sequence {
            ui.label(format!("Rendering {} / {}", job.done, job.total));
            if job.cancelling() {
                ui.label("Cancelling…");
            } else if ui.button("Cancel").clicked() {
                job.cancel();
            }
        }
    }
    fn ruler(&mut self, ui: &mut Ui) {
        let (r, resp) =
            ui.allocate_exact_size(vec2(ui.available_width(), 38.), Sense::click_and_drag());
        let scene = &self.ed.state.scene;
        let scale = Scale {
            rect: r,
            end: scene.end,
        };
        let x = |f| scale.x(f);
        let p = ui.painter();
        p.rect_filled(r, 3., PANEL);
        let count = (r.width() / 72.).max(1.) as u32;
        let intervals = [
            1, 2, 5, 10, 15, 20, 25, 30, 50, 100, 250, 500, 1000, 5000, 10000, 50000,
        ];
        let step = intervals
            .into_iter()
            .find(|&s| scene.end / s <= count)
            .unwrap_or(100000);
        for f in (step..=scene.end).step_by(step as usize) {
            let xx = x(f);
            p.vline(xx, r.y_range(), Stroke::new(1., Color32::from_gray(70)));
            if xx < r.right() - 35. {
                p.text(
                    pos2(xx + 4., r.top() + 2.),
                    Align2::LEFT_TOP,
                    f.to_string(),
                    FontId::proportional(12.),
                    MUTED,
                );
            }
        }
        let diamond = |frame: u32, color| {
            let c = pos2(x(frame), r.bottom() - 9.);
            let points = [vec2(0., -5.), vec2(5., 0.), vec2(0., 5.), vec2(-5., 0.)].map(|d| c + d);
            p.add(Shape::convex_polygon(points.to_vec(), color, Stroke::NONE));
        };
        let mut last = -10.;
        let origin = ui.input(|i| i.pointer.press_origin());
        let mut nearest = None;
        for frame in self.track().into_iter().filter(|&f| f <= scene.end) {
            if let Some(start) = origin
                && (start.y - r.bottom() + 9.).abs() < 8.
                && (start.x - x(frame)).abs() <= 6.
            {
                let d = (start.x - x(frame)).abs();
                if nearest.is_none_or(|(_, old)| d < old) {
                    nearest = Some((frame, d));
                }
            }
            if x(frame) - last > 2. {
                diamond(frame, GOLD);
                last = x(frame);
            }
        }
        p.vline(x(scene.frame), r.y_range(), Stroke::new(2., GOLD));
        if resp.is_pointer_button_down_on() && ui.input(|i| i.pointer.primary_pressed()) {
            self.drag_key = nearest.map(|(f, _)| KeyDrag::start(&self.ed, self.current_track(), f));
            self.playing = false;
        }
        if let Some(drag) = self.drag_key {
            if !drag.current(&self.ed, self.current_track())
                || self.playing
                || markers::cancelled(ui)
            {
                self.drag_key = None;
                self.ed.status = "Key move cancelled".into();
                return;
            }
            let from = drag.from;
            if let Some(pos) = resp.interact_pointer_pos() {
                let to = self.marker_ui.key_target(scene, scale, pos.x);
                diamond(to, Color32::WHITE);
                if resp.clicked() {
                    self.scrub(from);
                } else if resp.drag_stopped() && from != to {
                    let before = self.ed.state.clone();
                    match move_key(&mut self.ed.state, drag.track, from, to) {
                        Ok(()) => self.ed.record(before, false),
                        Err(e) => {
                            self.ed.state = before;
                            self.ed.status = e;
                        }
                    }
                }
            }
            if resp.drag_stopped() || !ui.input(|i| i.pointer.primary_down()) {
                self.drag_key = None;
            }
        } else if (resp.clicked() || resp.dragged())
            && let Some(pos) = resp.interact_pointer_pos()
        {
            self.scrub(scale.at(pos.x));
        }
    }
    fn status(&self, ui: &mut Ui) {
        let tip = if self.controls.gesture.is_some() {
            "X/Y/Z constrain    Enter confirm    Esc cancel"
        } else {
            match self.ed.mode {
                Mode::Paint => {
                    "Paint on the mesh or edit UVs in the inspector    Tab returns to objects"
                }
                Mode::Object => {
                    "Drag with middle or right mouse to orbit    Shift pans    Scroll zooms"
                }
                Mode::Edit => {
                    "1/2/3 vertex, edge, face    Shift adds    A all    L linked    G/R/S transform    Tab exits"
                }
                Mode::Sculpt if self.ed.brush == Brush::Mask => {
                    "Mask protects vertices    Ctrl erases    Masks last for this session"
                }
                Mode::Sculpt => {
                    "Drag on the mesh to sculpt    Shift smooths    Ctrl reverses    [ ] resize"
                }
            }
        };
        ui.horizontal_wrapped(|ui| {
            if self.ed.timing_warning {
                ui.colored_label(
                    GOLD,
                    "Timing approximated. The split Bézier handles exceeded the 0–1 range.",
                );
            } else {
                ui.colored_label(MUTED, tip);
            }
            if !self.ed.status.is_empty() {
                ui.separator();
                ui.colored_label(GOLD, &self.ed.status);
            }
        });
    }
}
impl App {
    fn track(&self) -> Vec<u32> {
        if self.current_track() == Track::Pose {
            self.ed
                .state
                .active()
                .unwrap()
                .rig
                .as_ref()
                .unwrap()
                .frames()
                .collect()
        } else if self.camera_track {
            self.ed.state.scene.camera_keys.keys().copied().collect()
        } else {
            self.ed
                .state
                .active()
                .map(|o| o.keys.keys().copied().collect())
                .unwrap_or_default()
        }
    }
    pub(super) fn key(&mut self, insert: bool) {
        if self.current_track() == Track::Pose {
            let before = self.ed.state.clone();
            let frame = self.ed.state.scene.frame;
            let o = self.ed.state.active_mut().unwrap();
            let rig = o.rig.as_mut().unwrap();
            if !insert && !rig.frames().any(|k| k == frame) {
                return;
            }
            rig.key(frame, insert);
            match o.pose(frame) {
                Ok(mesh) => {
                    o.mesh = mesh;
                    self.ed.record(before, false);
                }
                Err(e) => {
                    self.ed.state = before;
                    self.ed.status = e;
                }
            }
            return;
        }
        if !self.camera_track {
            self.ed.key(insert);
            return;
        }
        let view = if self.camera_preview {
            self.ed.state.scene.camera
        } else {
            self.ed.view()
        };
        self.ed.camera_key(insert, view);
    }
    fn curve(&mut self, ui: &mut Ui) {
        let Some(value) = (if self.camera_track {
            Some(self.ed.state.scene.camera_curve)
        } else {
            self.ed.state.active().map(|o| o.interpolation)
        }) else {
            return;
        };
        let mut curve = value;
        ComboBox::from_id_salt("interpolation")
            .width(78.)
            .selected_text(curve.label())
            .show_ui(ui, |ui| {
                for mode in [
                    Interpolation::Hold,
                    Interpolation::Linear,
                    Interpolation::Ease,
                    Interpolation::GLIDE,
                ] {
                    let selected = mode.label() == value.label();
                    if ui.selectable_label(selected, mode.label()).clicked() && !selected {
                        curve = mode;
                    }
                }
            });
        if curve != value {
            self.ed.change(|state| {
                if self.camera_track {
                    state.scene.camera_curve = curve;
                    state.scene.camera = state.scene.camera_at(state.scene.frame);
                } else {
                    let frame = state.scene.frame;
                    let object = state.active_mut().unwrap();
                    object.interpolation = curve;
                    object.transform = object.at(frame);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn key_drag_is_bound_to_its_track_selection_and_revision() {
        let mut ed = Editor::new(Scene::default());
        let drag = KeyDrag::start(&ed, Track::Pose, 1);
        assert!(drag.current(&ed, Track::Pose));
        assert!(!drag.current(&ed, Track::Object));
        ed.state.select(Some(1));
        assert!(!drag.current(&ed, Track::Pose));
        ed.state.select(drag.selected);
        ed.key(true);
        assert!(!drag.current(&ed, Track::Pose));
        ed.undo();
        assert!(!drag.current(&ed, Track::Pose));
    }
    #[test]
    fn shifting_a_camera_cut_and_undoing_restores_its_interval() {
        let mut ed = Editor::new(Scene::default());
        let scene = &mut ed.state.scene;
        let mut camera = scene.camera;
        scene.camera_keys.insert(1, camera);
        camera.distance += 2.;
        scene.camera_keys.insert(10, camera);
        scene.camera_shutter_cuts.push(10);
        let before = ed.state.clone();
        move_key(&mut ed.state, Track::Camera, 10, 16).unwrap();
        ed.record(before, false);
        assert!(ed.state.scene.camera_shutter_cuts.contains(16));
        assert_ne!(ed.state.scene.camera_at(15), camera);
        assert_eq!(ed.state.scene.camera_at(16), camera);
        ed.undo();
        assert!(ed.state.scene.camera_shutter_cuts.contains(10));
        assert_eq!(ed.state.scene.camera_at(10), camera);
        ed.state.scene.validate().unwrap();
    }
    #[test]
    fn retiming_never_destroys_another_key() {
        let mut ed = Editor::new(Scene::default());
        ed.key(true);
        ed.state.scene.seek(10).unwrap();
        ed.key(true);
        ed.state.active_mut().unwrap().shutter_cuts.push(10);
        assert!(move_key(&mut ed.state, Track::Object, 10, 1).is_err());
        assert_eq!(ed.state.active().unwrap().keys.len(), 2);
        move_key(&mut ed.state, Track::Object, 10, 16).unwrap();
        assert_eq!(ed.state.scene.frame, 16);
        assert!(!ed.state.active().unwrap().keys.contains_key(&10));
        assert!(ed.state.active().unwrap().keys.contains_key(&16));
        assert!(ed.state.active().unwrap().shutter_cuts.contains(16));
        assert!(!ed.state.active().unwrap().shutter_cuts.contains(10));
        ed.key(false);
        assert!(ed.state.active().unwrap().shutter_cuts.is_empty());
        ed.undo();
        assert!(ed.state.active().unwrap().shutter_cuts.contains(16));
        ed.state.scene.validate().unwrap();
    }
}
