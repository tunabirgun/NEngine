//! Value and signed velocity views share a channel and the timeline playhead.
use super::*;
use crate::scene::{Camera, Interpolation};
use std::collections::BTreeMap;

mod velocity;

const OBJECT: [&str; 9] = [
    "Position X",
    "Position Y",
    "Position Z",
    "Rotation X (°)",
    "Rotation Y (°)",
    "Rotation Z (°)",
    "Scale X",
    "Scale Y",
    "Scale Z",
];
const CAMERA: [&str; 7] = [
    "Target X",
    "Target Y",
    "Target Z",
    "Yaw (°)",
    "Pitch (°)",
    "Distance",
    "Field of view (°)",
];
const LINE: Color32 = Color32::from_rgb(123, 202, 241);
const CUT: Color32 = Color32::from_rgb(255, 152, 132);
const SNAP: [f32; 7] = [0., 0.01, 0.1, 1., 5., 15., 45.];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Channel {
    camera: bool,
    index: usize,
}

impl Channel {
    fn name(self) -> &'static str {
        if self.camera {
            CAMERA[self.index]
        } else {
            OBJECT[self.index]
        }
    }

    fn object_value(self, t: Transform) -> f32 {
        [t.position, t.rotation, t.scale][self.index / 3][self.index % 3]
    }
    fn camera_value(self, c: Camera) -> f32 {
        match self.index {
            0..=2 => c.target[self.index],
            3 => c.yaw.to_degrees(),
            4 => c.pitch.to_degrees(),
            5 => c.distance,
            _ => c.fov,
        }
    }

    fn sample(self, state: &State, frame: u32) -> Point {
        if self.camera {
            let s = &state.scene;
            Point {
                frame,
                value: self.camera_value(s.camera_at(frame)),
                key: s.camera_keys.contains_key(&frame),
                hold: (s.camera_curve == Interpolation::Hold
                    || s.camera_shutter_cuts.contains(frame))
                    && s.camera_keys
                        .first_key_value()
                        .is_some_and(|(&f, _)| f < frame),
            }
        } else {
            let o = state.active().unwrap();
            Point {
                frame,
                value: self.object_value(o.at(frame)),
                key: o.keys.contains_key(&frame),
                hold: (o.interpolation == Interpolation::Hold || o.shutter_cuts.contains(frame))
                    && o.keys.first_key_value().is_some_and(|(&f, _)| f < frame),
            }
        }
    }
    fn neighbor(self, state: &State, forward: bool) -> Option<u32> {
        let scene = &state.scene;
        let frame = scene.frame;
        fn adjacent<T>(keys: &BTreeMap<u32, T>, f: u32, end: u32, next: bool) -> Option<u32> {
            if next {
                keys.range(f + 1..)
                    .next()
                    .map(|(&k, _)| k)
                    .filter(|k| *k <= end)
            } else {
                keys.range(..f).next_back().map(|(&k, _)| k)
            }
        }
        if self.camera {
            adjacent(&scene.camera_keys, frame, scene.end, forward)
        } else {
            adjacent(&state.active()?.keys, frame, scene.end, forward)
        }
    }

    fn set(self, state: &mut State, frame: u32, value: f32) {
        if self.camera {
            let scene = &mut state.scene;
            let c = scene.camera_keys.get_mut(&frame).unwrap();
            match self.index {
                0..=2 => c.target[self.index] = value,
                3 => c.yaw = value.to_radians(),
                4 => c.pitch = value.to_radians(),
                5 => c.distance = value,
                _ => c.fov = value,
            }
            scene.camera = *c;
        } else {
            let o = state.active_mut().unwrap();
            let t = o.keys.get_mut(&frame).unwrap();
            match self.index {
                0..=2 => t.position[self.index] = value,
                3..=5 => t.rotation[self.index - 3] = value,
                _ => t.scale[self.index - 6] = value,
            }
            o.transform = *t;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Track {
    channel: Channel,
    selected: Option<usize>,
    generation: u64,
    revision: u64,
    end: u32,
    fps: u32,
}
impl Track {
    fn new(ed: &Editor, channel: Channel) -> Self {
        Self {
            channel,
            selected: ed.state.selected,
            generation: ed.generation,
            revision: ed.state.revision,
            end: ed.state.scene.end,
            fps: ed.state.scene.fps,
        }
    }
    fn commit(self, ed: &mut Editor, channel: Channel, frame: u32, value: f32) {
        if Track::new(ed, channel) != self
            || ed.state.scene.frame != frame
            || (!channel.camera && ed.state.active().is_none())
        {
            ed.status = "Key edit cancelled. The active track changed.".into();
            return;
        }
        let point = channel.sample(&ed.state, frame);
        if !point.key || point.value == value {
            return;
        }
        if !value.is_finite() {
            ed.status = "Enter a finite key value".into();
            return;
        }
        ed.status.clear();
        ed.change(|state| channel.set(state, frame, value));
    }
}

#[derive(Clone, Copy)]
struct Point {
    frame: u32,
    value: f32,
    key: bool,
    hold: bool,
}

#[derive(Clone, Copy, PartialEq)]
struct Window {
    first: u32,
    last: u32,
    pixels: u32,
}
impl Window {
    fn fit(end: u32, center: u32, zoom: u32, width: f32) -> Self {
        let span = (end - 1).div_ceil(zoom);
        let first = center.saturating_sub(span / 2).clamp(1, end - span);
        Self {
            first,
            last: first + span,
            pixels: (width as u32).clamp(1, 4096),
        }
    }
    fn x(self, rect: Rect, frame: u32) -> f32 {
        rect.left()
            + rect.width() * (frame - self.first) as f32 / (self.last - self.first).max(1) as f32
    }
    fn at(self, rect: Rect, x: f32) -> u32 {
        self.first
            + (((x - rect.left()) / rect.width()).clamp(0., 1.) * (self.last - self.first) as f32)
                .round() as u32
    }
}

struct Series {
    track: Track,
    window: Window,
    velocity: bool,
    points: Vec<Point>,
    low: f32,
    high: f32,
}

impl Series {
    fn new(state: &State, track: Track, window: Window) -> Self {
        let Window {
            first,
            last,
            pixels,
        } = window;
        let channel = track.channel;
        let step = (last - first).div_ceil(pixels).max(1);
        let mut frames: Vec<_> = (first..=last).step_by(step as usize).collect();
        frames.push(last);
        // Preserve brief excursions even when many keys land in a single pixel.
        // Only evaluate the two extrema and endpoints of each dense group.
        let keys: Vec<_> = if channel.camera {
            state
                .scene
                .camera_keys
                .range(first..=last)
                .map(|(&f, &c)| (f, channel.camera_value(c)))
                .collect()
        } else {
            state
                .active()
                .unwrap()
                .keys
                .range(first..=last)
                .map(|(&f, &t)| (f, channel.object_value(t)))
                .collect()
        };
        for group in keys.chunk_by(|a, b| (a.0 - first) / step == (b.0 - first) / step) {
            frames.push(group[0].0);
            frames.push(group[group.len() - 1].0);
            if group.len() > 2 {
                frames.push(group.iter().min_by(|a, b| a.1.total_cmp(&b.1)).unwrap().0);
                frames.push(group.iter().max_by(|a, b| a.1.total_cmp(&b.1)).unwrap().0);
            }
        }
        frames.sort_unstable();
        frames.dedup();
        let mut low = f32::INFINITY;
        let mut high = f32::NEG_INFINITY;
        let points = frames
            .into_iter()
            .map(|f| {
                let p = channel.sample(state, f);
                low = low.min(p.value);
                high = high.max(p.value);
                p
            })
            .collect();
        let pad = ((high - low) * 0.12).max(if high == low {
            (low.abs() * 0.1).max(1.)
        } else {
            0.0001
        });
        Self {
            track,
            window,
            velocity: false,
            points,
            low: low - pad,
            high: high + pad,
        }
    }
    fn pos(&self, r: Rect, p: Point) -> Pos2 {
        pos2(
            self.window.x(r, p.frame),
            r.bottom() - r.height() * (p.value - self.low) / (self.high - self.low),
        )
    }
    fn nearest(&self, r: Rect, mouse: Pos2) -> Option<Point> {
        if self.velocity {
            return None;
        }
        self.points
            .iter()
            .copied()
            .filter(|p| p.key)
            .map(|p| (p, self.pos(r, p).distance_sq(mouse)))
            .filter(|(_, d)| *d <= 81.)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(p, _)| p)
    }
}

struct Drag {
    track: Track,
    key: Point,
    origin: f32,
    units_per_pixel: f32,
    snap: f32,
}
impl Drag {
    fn preview(&self, y: f32) -> Point {
        let mut value = self.key.value + (self.origin - y) * self.units_per_pixel;
        if self.snap > 0. && y != self.origin {
            value = (value / self.snap).round() * self.snap;
        }
        Point { value, ..self.key }
    }
}

#[derive(Default)]
pub(super) struct Graph {
    indices: [usize; 2],
    velocity: bool,
    snap: f32,
    zoom_level: u32,
    center: u32,
    series: Option<Series>,
    drag: Option<Drag>,
    editing: Option<(Track, u32)>,
    text: String,
}

fn seek(ed: &mut Editor, playing: &mut bool, frame: u32) -> bool {
    *playing = false;
    if ed.state.scene.frame != frame
        && let Err(e) = ed.state.scene.seek(frame)
    {
        ed.status = e;
        return false;
    }
    true
}

impl Graph {
    pub(super) fn suspend(&mut self) {
        self.drag = None;
        self.editing = None;
    }

    fn toolbar(
        &mut self,
        ui: &mut Ui,
        ed: &mut Editor,
        camera: bool,
        playing: &mut bool,
    ) -> Channel {
        let index = &mut self.indices[camera as usize];
        let labels: &[&str] = if camera { &CAMERA } else { &OBJECT };
        ui.label(if camera { "Camera" } else { "Object" });
        ComboBox::from_id_salt("graph-channel")
            .width(140.)
            .selected_text(labels[*index])
            .show_ui(ui, |ui| {
                for (i, label) in labels.iter().enumerate() {
                    ui.selectable_value(index, i, *label);
                }
            });
        let channel = Channel {
            camera,
            index: *index,
        };
        ui.selectable_value(&mut self.velocity, false, "Value")
            .on_hover_text("Drag a key vertically or type a value");
        ui.selectable_value(&mut self.velocity, true, "Velocity")
            .on_hover_text(
                "Signed change from the preceding frame per second. Click or drag to scrub.",
            );
        if self.velocity {
            self.suspend();
        }
        for (label, forward) in [("Prev key", false), ("Next key", true)] {
            let target = channel.neighbor(&ed.state, forward);
            if ui
                .add_enabled(target.is_some(), Button::new(label))
                .clicked()
                && let Some(f) = target
            {
                seek(ed, playing, f);
            }
        }
        let frame = ed.state.scene.frame;
        let point = channel.sample(&ed.state, frame);
        let track = Track::new(ed, channel);
        if !self.velocity && self.editing != Some((track, frame)) {
            self.editing = Some((track, frame));
            self.text = point.value.to_string();
        }
        if self.velocity {
            let rate = channel.velocity(&ed.state, point);
            ui.colored_label(LINE, channel.readout(rate));
        } else if point.key {
            ui.push_id((track, frame), |ui| {
                let label = ui.label("Key");
                let edit = ui
                    .add(TextEdit::singleline(&mut self.text).desired_width(78.))
                    .labelled_by(label.id);
                if edit.has_focus() {
                    *playing = false;
                }
                let enter = edit.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                if ui
                    .button("Set")
                    .on_hover_text("Change only this channel at the current key")
                    .clicked()
                    || enter
                {
                    *playing = false;
                    track.commit(
                        ed,
                        channel,
                        frame,
                        self.text.trim().parse().unwrap_or(f32::NAN),
                    );
                }
            });
        } else {
            ui.label(format!("Value {:.4}", point.value));
        }
        if !self.velocity {
            let label = |step: f32| {
                if step == 0. {
                    "Snap off".into()
                } else {
                    format!("Snap {step}")
                }
            };
            ComboBox::from_id_salt("graph-snap")
                .width(92.)
                .selected_text(label(self.snap))
                .show_ui(ui, |ui| {
                    for step in SNAP {
                        ui.selectable_value(&mut self.snap, step, label(step));
                    }
                })
                .response
                .on_hover_text("Round dragged values to this increment. Typed values stay exact.");
        }
        if let Some(kind) = channel.segment(&ed.state, frame) {
            ui.colored_label(if kind == "Cut" { CUT } else { MUTED }, kind)
                .on_hover_text("How the channel arrives at this frame");
        }
        ui.separator();
        let max_zoom = ed
            .state
            .scene
            .end
            .saturating_sub(1)
            .checked_ilog2()
            .unwrap_or(0);
        self.zoom_level = self.zoom_level.min(max_zoom);
        if ui
            .add_enabled(self.zoom_level < max_zoom, Button::new("Zoom in"))
            .clicked()
        {
            self.zoom_level += 1;
            self.center = frame;
        }
        if ui
            .add_enabled(self.zoom_level > 0, Button::new("Zoom out"))
            .clicked()
        {
            self.zoom_level -= 1;
            self.center = frame;
        }
        if ui
            .add_enabled(self.zoom_level > 0, Button::new("Fit"))
            .clicked()
        {
            self.zoom_level = 0;
        }
        channel
    }

    pub(super) fn show(&mut self, ui: &mut Ui, ed: &mut Editor, camera: bool, playing: &mut bool) {
        if !camera && ed.state.active().is_none() {
            self.suspend();
            ui.colored_label(
                MUTED,
                "Select an object or turn on Camera keys to view a curve.",
            );
            return;
        }
        let channel = ui
            .horizontal_wrapped(|ui| self.toolbar(ui, ed, camera, playing))
            .inner;
        let track = Track::new(ed, channel);
        let frame = ed.state.scene.frame;
        let (outer, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 127.), Sense::click_and_drag());
        let r = Rect::from_min_max(outer.min + vec2(80., 10.), outer.max - vec2(26., 21.));
        if r.width() < 50. {
            self.drag = None;
            return;
        }
        let zoom = 1 << self.zoom_level;
        let mut window = Window::fit(track.end, self.center, zoom, r.width());
        if !(window.first..=window.last).contains(&frame) {
            self.center = frame;
            window = Window::fit(track.end, self.center, zoom, r.width());
        }
        if self
            .series
            .as_ref()
            .is_none_or(|s| s.track != track || s.window != window || s.velocity != self.velocity)
        {
            self.drag = None;
            self.series = Some(if self.velocity {
                Series::velocity(&ed.state, track, window)
            } else {
                Series::new(&ed.state, track, window)
            });
        }
        let series = self.series.as_ref().unwrap();
        response.widget_info(|| {
            WidgetInfo::slider(
                ui.is_enabled(),
                frame as f64,
                format!("{} playhead", channel.name()),
            )
        });
        let mouse = response.interact_pointer_pos();
        let hover = response.hover_pos().and_then(|pos| {
            if self.velocity && r.contains(pos) {
                let f = window.at(r, pos.x);
                Some(channel.velocity(&ed.state, channel.sample(&ed.state, f)))
            } else {
                series.nearest(r, pos)
            }
        });
        let pressed =
            response.is_pointer_button_down_on() && ui.input(|i| i.pointer.primary_pressed());
        let released = response.drag_stopped_by(PointerButton::Primary);
        if pressed || response.clicked_by(PointerButton::Primary) {
            self.drag = None;
            if let Some(pos) = ui.input(|i| i.pointer.press_origin()).or(mouse) {
                let hit = series.nearest(r, pos);
                let at = hit.map_or_else(|| window.at(r, pos.x), |p| p.frame);
                if seek(ed, playing, at)
                    && pressed
                    && let Some(key) = hit
                {
                    self.drag = Some(Drag {
                        track,
                        key,
                        origin: pos.y,
                        units_per_pixel: (series.high - series.low) / r.height(),
                        snap: self.snap,
                    });
                }
                ui.ctx().request_repaint();
            }
        }
        let mut preview = None;
        if let Some(drag) = &self.drag {
            if track != drag.track
                || drag.key.frame != ed.state.scene.frame
                || !ui.is_enabled()
                || ui.input(|i| !i.focused || i.key_pressed(Key::Escape))
            {
                self.drag = None;
            } else if let Some(pos) = mouse {
                let p = drag.preview(pos.y);
                if released {
                    drag.track.commit(ed, channel, p.frame, p.value);
                    ui.ctx().request_repaint();
                } else if response.dragged() {
                    preview = Some(p);
                }
            }
        } else if (response.dragged_by(PointerButton::Primary) || released)
            && let Some(pos) = mouse
        {
            seek(ed, playing, window.at(r, pos.x));
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.drag = None;
        }
        if hover.is_some() || preview.is_some() {
            response.on_hover_cursor(if self.velocity {
                CursorIcon::Crosshair
            } else {
                CursorIcon::ResizeVertical
            });
        }
        let current = channel.sample(&ed.state, ed.state.scene.frame);
        series.paint(
            &ui.painter_at(outer),
            outer,
            r,
            if self.velocity {
                channel.velocity(&ed.state, current)
            } else {
                current
            },
            preview.or(hover),
        );
    }
}

impl Series {
    fn paint(&self, p: &Painter, outer: Rect, r: Rect, current: Point, highlight: Option<Point>) {
        p.rect_filled(outer, 3., PANEL);
        let grid = Stroke::new(1., Color32::from_gray(68));
        let font = FontId::proportional(12.);
        for i in 0..=4 {
            let t = i as f32 * 0.25;
            let y = r.bottom() - t * r.height();
            if self.velocity && i == 2 {
                p.hline(r.x_range(), y, (1.5, MUTED));
            } else {
                p.hline(r.x_range(), y, grid);
            }
            let v = self.low + (self.high - self.low) * t;
            let label = if v.abs() >= 10000. || (v != 0. && v.abs() < 0.001) {
                format!("{v:.2e}")
            } else {
                format!("{v:.3}")
            };
            p.text(
                pos2(r.left() - 9., y),
                Align2::RIGHT_CENTER,
                label,
                font.clone(),
                MUTED,
            );
        }
        let w = self.window;
        let columns = ((r.width() / 85.) as u32).max(1).min(w.last - w.first);
        for i in 0..=columns {
            let f = w.first + (w.last - w.first) * i / columns.max(1);
            let x = w.x(r, f);
            p.vline(x, r.y_range(), grid);
            p.text(
                pos2(x, r.bottom() + 4.),
                Align2::CENTER_TOP,
                f.to_string(),
                font.clone(),
                MUTED,
            );
        }
        let mut path: Vec<Pos2> = Vec::with_capacity(self.points.len());
        for &point in &self.points {
            let pos = self.pos(r, point);
            if self.velocity && point.frame == 1 {
                continue;
            }
            if self.velocity {
                // Each rate is constant over the frame interval ending here.
                let x = path.last().map_or(r.left(), |p| p.x);
                path.push(pos2(x, pos.y));
            } else if point.hold
                && let Some(prev) = path.last().copied()
            {
                path.push(pos2(pos.x, prev.y));
            }
            path.push(pos);
        }
        if path.len() > 1 {
            p.add(Shape::line(path, Stroke::new(1.75, LINE)));
        }
        let mut previous_x = f32::NEG_INFINITY;
        let mut previous_cut = f32::NEG_INFINITY;
        for &point in self.points.iter().filter(|p| p.key) {
            let center = self.pos(r, point);
            if point.is_cut() && center.x - previous_cut >= 10. {
                previous_cut = center.x;
                p.vline(center.x, r.y_range(), (1., CUT));
                p.add(Shape::convex_polygon(
                    vec![
                        pos2(center.x - 5., r.top()),
                        pos2(center.x + 5., r.top()),
                        pos2(center.x, r.top() + 7.),
                    ],
                    CUT,
                    Stroke::NONE,
                ));
            }
            if self.velocity {
                continue;
            }
            if center.x - previous_x < 7. {
                continue;
            }
            previous_x = center.x;
            p.circle(center, 3.5, INK, (1.5, LINE));
        }
        let active = self.pos(r, current);
        p.vline(active.x, r.y_range(), (1.5, GOLD));
        if !self.velocity || (current.frame > 1 && !current.is_cut()) {
            p.circle(active, 4.5, GOLD, (1., INK));
        }
        if let Some(point) = highlight {
            let anchor = r.clamp(self.pos(r, point));
            p.circle(anchor, 5., Color32::WHITE, (1., INK));
            let side = if anchor.x > r.center().x { -1. } else { 1. };
            let corner = if side < 0. {
                Align2::RIGHT_CENTER
            } else {
                Align2::LEFT_CENTER
            };
            let value = if self.velocity {
                self.track.channel.readout(point)
            } else {
                format!("{:.4}", point.value)
            };
            let suffix = if point.is_cut() { "    Cut" } else { "" };
            let text = format!("Frame {}    {value}{suffix}", point.frame);
            let galley = p.layout_no_wrap(text, font, Color32::WHITE);
            let mut rect = corner.anchor_size(anchor + vec2(side * 12., 0.), galley.size());
            rect = rect.translate(vec2(
                (outer.left() + 3. - rect.left()).max(0.)
                    - (rect.right() + 3. - outer.right()).max(0.),
                0.,
            ));
            p.rect_filled(rect.expand(3.), 3., INK);
            p.galley(rect.min, galley, Color32::WHITE);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const X: Channel = Channel {
        camera: false,
        index: 0,
    };

    fn fixture() -> Editor {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Block", Mesh::cube(), false);
        ed.state.scene.end = 9;
        let o = ed.state.active_mut().unwrap();
        o.interpolation = Interpolation::Ease;
        o.keys.insert(1, Transform::default());
        o.keys.insert(
            9,
            Transform {
                position: Vec3::new(8., 2., 1.),
                ..Default::default()
            },
        );
        ed.state.scene.seek(1).unwrap();
        ed.mark_saved();
        ed
    }

    #[test]
    fn graph_matches_playback_and_preserves_cut_on_edit() {
        let mut ed = fixture();
        assert_eq!(X.sample(&ed.state, 3).value, 1.25);
        ed.state.active_mut().unwrap().shutter_cuts.push(9);
        assert_eq!(X.sample(&ed.state, 8).value, 0.);
        assert!(X.sample(&ed.state, 9).hold);
        ed.state.scene.seek(9).unwrap();
        Track::new(&ed, X).commit(&mut ed, X, 9, 4.);
        let o = ed.state.active().unwrap();
        assert_eq!(o.transform.position, Vec3::new(4., 2., 1.));
        assert_eq!(o.at(8).position, Vec3::ZERO);
        assert!(o.shutter_cuts.contains(9));
        ed.undo();
        assert!(!ed.dirty());
        assert_eq!(X.sample(&ed.state, 9).value, 8.);
        ed.redo();
        assert_eq!(X.sample(&ed.state, 9).value, 4.);
    }

    #[test]
    fn stale_drag_fails_closed_and_invalid_scale_is_atomic() {
        let mut ed = fixture();
        let target = Track::new(&ed, X);
        ed.duplicate();
        let copy = X.sample(&ed.state, 1).value;
        target.commit(&mut ed, X, 1, 7.);
        assert_eq!(X.sample(&ed.state, 1).value, copy);
        ed.undo();
        target.commit(&mut ed, X, 1, 7.);
        assert!(!ed.dirty());
        let scale = Channel { index: 6, ..X };
        Track::new(&ed, scale).commit(&mut ed, scale, 1, 0.);
        assert!(!ed.dirty());
        assert_eq!(scale.sample(&ed.state, 1).value, 1.);
        let track = Track::new(&ed, X);
        ed.state.scene.seek(9).unwrap();
        track.commit(&mut ed, X, 1, 3.);
        assert_eq!(X.sample(&ed.state, 1).value, 0.);
    }

    #[test]
    fn camera_angles_use_degrees_without_affecting_objects() {
        let mut ed = fixture();
        let s = &mut ed.state.scene;
        s.camera_keys.insert(1, s.camera);
        s.camera_keys.insert(10, s.camera);
        let yaw = Channel {
            camera: true,
            index: 3,
        };
        assert_eq!(yaw.neighbor(&ed.state, true), None);
        assert_eq!(X.neighbor(&ed.state, true), Some(9));
        Track::new(&ed, yaw).commit(&mut ed, yaw, 1, 90.);
        assert_eq!(ed.state.scene.camera.yaw, std::f32::consts::FRAC_PI_2);
        assert_eq!(yaw.sample(&ed.state, 1).value, 90.);
        assert_eq!(X.sample(&ed.state, 1).value, 0.);
        ed.undo();
        assert!(!ed.dirty());
    }

    #[test]
    fn dense_curves_retain_peaks_with_bounded_draw_size() {
        let mut ed = fixture();
        ed.state.scene.end = 10000;
        let o = ed.state.active_mut().unwrap();
        for f in 1..=10000 {
            o.keys.insert(
                f,
                Transform {
                    position: Vec3::X * if f == 5207 { 23. } else { 0. },
                    ..Default::default()
                },
            );
        }
        let window = Window::fit(10000, 1, 1, 200.);
        let series = Series::new(&ed.state, Track::new(&ed, X), window);
        assert!(series.points.len() <= 5 * 200 + 2);
        assert!(
            series
                .points
                .iter()
                .any(|p| p.frame == 5207 && p.value == 23.)
        );
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(800., 100.));
        for (end, center, zoom) in [
            (1, 1, 1),
            (10000, 1, 64),
            (10000, 5207, 64),
            (10000, 10000, 64),
        ] {
            let window = Window::fit(end, center, zoom, 800.);
            assert_eq!(window.at(rect, window.x(rect, center)), center);
        }
    }

    #[test]
    fn velocity_uses_incoming_playback_intervals_and_ignores_cuts() {
        let mut ed = fixture();
        for fps in [24, 60, 240] {
            ed.state.scene.fps = fps;
            let window = Window::fit(9, 5, 2, 400.);
            let s = Series::velocity(&ed.state, Track::new(&ed, X), window);
            assert_eq!(s.points[0].frame, 3);
            for p in &s.points {
                let delta =
                    X.sample(&ed.state, p.frame).value - X.sample(&ed.state, p.frame - 1).value;
                assert_eq!(p.value, delta * fps as f32);
            }
            assert_eq!(s.low, -s.high);
            assert!(s.high > s.points[2].value);
            assert_eq!(X.segment(&ed.state, 3), Some("Ease"));
        }
        ed.state.active_mut().unwrap().shutter_cuts.push(9);
        let w = Window::fit(9, 1, 1, 400.);
        let s = Series::velocity(&ed.state, Track::new(&ed, X), w);
        assert!(s.points.iter().all(|p| p.value == 0.));
        assert_eq!(X.segment(&ed.state, 8), Some("Hold"));
        assert_eq!(X.segment(&ed.state, 9), Some("Cut"));
        assert!(s.points.last().unwrap().is_cut());
        assert!(s.high > s.low);
        assert!(!ed.dirty());
    }

    #[test]
    fn velocity_retains_signed_peaks_at_overview_scale() {
        let mut ed = fixture();
        ed.state.scene.end = 10_000;
        let o = ed.state.active_mut().unwrap();
        o.keys.clear();
        for frame in [1, 5104, 5105, 5106, 5120, 10_000] {
            o.keys.insert(
                frame,
                Transform {
                    position: Vec3::X
                        * match frame {
                            5105 => 4.,
                            5120.. => 100.,
                            _ => 0.,
                        },
                    ..Default::default()
                },
            );
        }
        o.shutter_cuts.push(5120);
        let w = Window::fit(10_000, 1, 1, 100.);
        let s = Series::velocity(&ed.state, Track::new(&ed, X), w);
        let peak = 4. * ed.state.scene.fps as f32;
        assert!(s.points.len() <= 500);
        assert!(s.points.windows(2).all(|p| p[0].frame < p[1].frame));
        assert!(s.points.iter().any(|p| p.frame == 5105 && p.value == peak));
        assert!(s.points.iter().any(|p| p.frame == 5106 && p.value == -peak));
        assert!(s.points.iter().any(|p| p.frame == 5120 && p.is_cut()));
        assert!(s.high > peak && s.high < 2. * peak);
    }

    #[test]
    fn camera_velocity_preserves_turns_and_distinguishes_units() {
        let mut ed = fixture();
        let scene = &mut ed.state.scene;
        scene.fps = 30;
        scene.camera_curve = Interpolation::Linear;
        for (f, yaw) in [(1, 0.), (4, -std::f32::consts::TAU), (9, 0.)] {
            scene.camera_keys.insert(
                f,
                Camera {
                    yaw,
                    ..scene.camera
                },
            );
        }
        scene.camera_shutter_cuts.push(9);
        let yaw = Channel {
            camera: true,
            index: 3,
        };
        let rate = yaw.velocity(&ed.state, yaw.sample(&ed.state, 3));
        assert!((rate.value + 3600.).abs() < 0.001);
        assert!(yaw.readout(rate).ends_with("°/s"));
        assert!(X.readout(rate).ends_with("units/s"));
        assert!(Channel { index: 6, ..X }.readout(rate).ends_with("×/s"));
        assert_eq!(yaw.segment(&ed.state, 5), Some("Hold"));
        assert_eq!(yaw.segment(&ed.state, 9), Some("Cut"));
        assert_eq!(X.segment(&ed.state, 9), Some("Ease"));
    }

    #[test]
    fn snap_changes_dragged_values_only_and_can_be_undone() {
        let mut ed = fixture();
        let track = Track::new(&ed, X);
        track.commit(&mut ed, X, 1, 1.25);
        let track = Track::new(&ed, X);
        let drag = Drag {
            track,
            key: X.sample(&ed.state, 1),
            origin: 10.,
            units_per_pixel: 0.1,
            snap: 1.,
        };
        assert_eq!(drag.preview(10.).value, 1.25);
        assert_eq!(drag.preview(40.).value, -2.);
        track.commit(&mut ed, X, 1, drag.preview(40.).value);
        assert_eq!(X.sample(&ed.state, 1).value, -2.);
        ed.undo();
        assert_eq!(X.sample(&ed.state, 1).value, 1.25);
        let mut graph = Graph {
            drag: Some(drag),
            ..Default::default()
        };
        graph.suspend();
        assert!(graph.drag.is_none());
    }

    #[test]
    fn graph_draws_and_scrubs_with_pointer_events() {
        let ctx = Context::default();
        let mut ed = fixture();
        let mut graph = Graph::default();
        let mut running = true;
        let size = vec2(1200., 300.);
        let mut frame = |events: Vec<Event>| {
            let mut plot = Rect::NOTHING;
            let input = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, size)),
                events,
                ..Default::default()
            };
            let mut output = ctx.run_ui(input, |ui| {
                graph.show(ui, &mut ed, false, &mut running);
                plot = ui.min_rect();
            });
            output.textures_delta.clear();
            (plot, ed.state.scene.frame, running)
        };
        let (bounds, _, _) = frame(vec![]);
        let pos = pos2(bounds.center().x + 27., bounds.bottom() - 68.);
        let click = |pos, pressed| Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        frame(vec![Event::PointerMoved(pos), click(pos, true)]);
        let (_, at, play) = frame(vec![click(pos, false)]);
        assert_eq!(at, 5);
        assert!(!play);
        // The vertical fit pads each end by 12% of the key range.
        let start = pos2(
            bounds.left() + 80.,
            bounds.bottom() - 21. - 96. * 0.12 / 1.24,
        );
        let end = start - vec2(0., 25.);
        frame(vec![Event::PointerMoved(start), click(start, true)]);
        frame(vec![Event::PointerMoved(end)]);
        frame(vec![click(end, false)]);
        assert!(X.sample(&ed.state, 1).value > 2.);
        assert_eq!(X.sample(&ed.state, 9).value, 8.);
        ed.undo();
        assert_eq!(X.sample(&ed.state, 1).value, 0.);
        assert!(!ed.dirty());
    }
}
