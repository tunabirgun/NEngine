use super::*;
use crate::scene::{ShutterCuts, Timing};
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct TimingUi {
    draft: Option<Draft>,
}

struct Draft {
    stamp: markers::Stamp,
    selected: Option<usize>,
    camera: bool,
    interval: Option<(u32, u32)>,
    handles: [f32; 4],
    drag: Option<usize>,
}

impl TimingUi {
    pub(super) fn controls(
        &mut self,
        ui: &mut Ui,
        ed: &mut Editor,
        camera: bool,
        playing: &mut bool,
    ) {
        let button = ui
            .add_enabled(camera || ed.state.active().is_some(), Button::new("Timing"))
            .on_hover_text("Shape the whole track or one keyed interval with Bézier handles");
        let popup = Popup::from_toggle_button_response(&button)
            .align(RectAlign::TOP_START)
            .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
            .width(324.)
            .show(|ui| {
                *playing = false;
                let Some(target) = Target::read(ed, camera) else {
                    ui.close();
                    return;
                };
                let draft = self
                    .draft
                    .get_or_insert_with(|| Draft::new(ed, camera, target));
                if !draft.matches(ed, camera) {
                    ui.close();
                    return;
                }
                if let Some(action) = draft.show(ui, target) {
                    draft.apply(ed, action);
                    ui.close();
                }
            });
        if popup.is_some() {
            ui.input_mut(|i| {
                i.events
                    .retain(|e| !matches!(e, Event::Key { pressed: true, .. } | Event::Text(_)))
            });
        }
        if popup.is_none_or(|r| r.response.should_close()) {
            self.draft = None;
        }
    }
}

#[derive(Clone, Copy)]
struct Target {
    default: Interpolation,
    interval: Option<(u32, u32)>,
    local: Option<Interpolation>,
    customized: bool,
}
impl Target {
    fn read(ed: &Editor, camera: bool) -> Option<Self> {
        let s = &ed.state.scene;
        if camera {
            Some(Self::at(
                &s.camera_keys,
                &s.camera_shutter_cuts,
                &s.camera_timing,
                s.camera_curve,
                s.frame,
            ))
        } else {
            let o = ed.state.active()?;
            Some(Self::at(
                &o.keys,
                &o.shutter_cuts,
                &o.timing,
                o.interpolation,
                s.frame,
            ))
        }
    }
    fn at<T>(
        keys: &BTreeMap<u32, T>,
        cuts: &ShutterCuts,
        timing: &Timing,
        default: Interpolation,
        frame: u32,
    ) -> Self {
        let interval = keys
            .range(..=frame)
            .next_back()
            .zip(keys.range(frame + 1..).next())
            .map(|((&a, _), (&b, _))| (a, b))
            .filter(|&(_, b)| default != Interpolation::Hold && !cuts.contains(b));
        let local = interval.and_then(|(a, _)| timing.curve(a));
        Self {
            default,
            interval,
            local,
            customized: !timing.is_empty(),
        }
    }
}
#[derive(Clone, Copy)]
enum Action {
    Apply,
    Reset,
}
impl Draft {
    fn new(ed: &Editor, camera: bool, target: Target) -> Self {
        Self {
            stamp: markers::Stamp::new(ed),
            selected: ed.state.selected,
            camera,
            interval: target.interval,
            handles: handles(target.local.unwrap_or(target.default)),
            drag: None,
        }
    }
    fn matches(&self, ed: &Editor, camera: bool) -> bool {
        self.stamp == markers::Stamp::new(ed)
            && self.selected == ed.state.selected
            && self.camera == camera
    }
    fn apply(&self, ed: &mut Editor, action: Action) {
        if !self.matches(ed, self.camera) {
            return;
        }
        if let Action::Apply = action {
            let Some(target) = Target::read(ed, self.camera) else {
                return;
            };
            let curve = if self.interval.is_some() {
                target.local.unwrap_or(target.default)
            } else {
                target.default
            };
            // Hold has an explicit Replace Hold command. The other defaults
            // already play as drawn and need no new override or file version.
            if curve != Interpolation::Hold && handles(curve) == self.handles {
                return;
            }
        }
        let edit = |default: &mut Interpolation, timing: &mut Timing| match (self.interval, action)
        {
            (Some((a, _)), Action::Apply) => timing.set(a, self.handles),
            (Some((a, _)), Action::Reset) => timing.remove(a),
            (None, Action::Apply) => *default = Interpolation::Bezier(self.handles),
            (None, Action::Reset) => *timing = Timing::default(),
        };
        ed.change(|state| {
            let frame = state.scene.frame;
            if self.camera {
                let s = &mut state.scene;
                edit(&mut s.camera_curve, &mut s.camera_timing);
                s.camera = s.camera_at(frame);
            } else if let Some(o) = state.active_mut() {
                edit(&mut o.interpolation, &mut o.timing);
                o.transform = o.at(frame);
            }
        });
    }
}
fn handles(curve: Interpolation) -> [f32; 4] {
    match curve {
        Interpolation::Bezier(points) => points,
        Interpolation::Linear => [1. / 3., 1. / 3., 2. / 3., 2. / 3.],
        Interpolation::Ease | Interpolation::Hold => [1. / 3., 0., 2. / 3., 1.],
    }
}

impl Draft {
    fn show(&mut self, ui: &mut Ui, target: Target) -> Option<Action> {
        ui.set_width(324.);
        ui.horizontal(|ui| {
            ui.strong(if self.camera { "Camera" } else { "Object" });
            if ui
                .selectable_label(self.interval.is_none(), "Track")
                .clicked()
                && self.interval.is_some()
            {
                self.interval = None;
                self.handles = handles(target.default);
            }
            if let Some((start, end)) = target.interval
                && ui
                    .selectable_label(self.interval.is_some(), format!("Frames {start}–{end}"))
                    .clicked()
                && self.interval.is_none()
            {
                self.interval = target.interval;
                self.handles = handles(target.local.unwrap_or(target.default));
            }
        });
        ui.weak(if target.default == Interpolation::Hold {
            "Applying replaces Hold on this track. Cuts stay fixed."
        } else if self.interval.is_some() {
            "Applies to the interval starting at this key."
        } else if target.customized {
            "Custom intervals keep their own handles."
        } else {
            "Applies between keys. Imported cuts stay fixed."
        });
        ui.horizontal(|ui| {
            for (name, values) in [
                ("Glide", handles(Interpolation::GLIDE)),
                ("Ease in", [0.42, 0., 1., 1.]),
                ("Ease out", [0., 0., 0.58, 1.]),
                ("Smooth", [0.42, 0., 0.58, 1.]),
            ] {
                if ui.selectable_label(self.handles == values, name).clicked() {
                    self.handles = values;
                }
            }
        });
        self.plot(ui);
        for side in 0..2 {
            ui.horizontal(|ui| {
                ui.colored_label(
                    if side == 0 { GOLD } else { BLUE },
                    if side == 0 { "Start" } else { "End  " },
                );
                for (i, prefix) in ["Time ", "Value "].into_iter().enumerate() {
                    ui.add(
                        DragValue::new(&mut self.handles[side * 2 + i])
                            .speed(0.005)
                            .range(0.0..=1.)
                            .fixed_decimals(3)
                            .prefix(prefix),
                    );
                }
            });
        }
        ui.separator();
        ui.horizontal(|ui| {
            if ui
                .button(if target.default == Interpolation::Hold {
                    "Replace Hold"
                } else {
                    "Apply timing"
                })
                .clicked()
            {
                return Some(Action::Apply);
            }
            let (available, label) = if self.interval.is_some() {
                (target.local.is_some(), "Use track")
            } else {
                (target.customized, "Clear overrides")
            };
            if ui.add_enabled(available, Button::new(label)).clicked() {
                return Some(Action::Reset);
            }
            if ui.button("Cancel").clicked() {
                ui.close();
            }
            None
        })
        .inner
    }

    fn plot(&mut self, ui: &mut Ui) {
        let (outer, res) =
            ui.allocate_exact_size(vec2(ui.available_width(), 168.), Sense::click_and_drag());
        let r = outer.shrink(12.);
        let point = |x: f32, y: f32| pos2(r.left() + x * r.width(), r.bottom() - y * r.height());
        let control = |v: [f32; 4], i: usize| point(v[i], v[i + 1]);
        if res.drag_started_by(PointerButton::Primary)
            && let Some(start) = ui.input(|i| i.pointer.press_origin())
        {
            self.drag = [0, 2].into_iter().min_by(|&a, &b| {
                control(self.handles, a)
                    .distance_sq(start)
                    .total_cmp(&control(self.handles, b).distance_sq(start))
            });
        }
        if let (Some(i), Some(p)) = (self.drag, res.interact_pointer_pos()) {
            self.handles[i] = ((p.x - r.left()) / r.width()).clamp(0., 1.);
            self.handles[i + 1] = ((r.bottom() - p.y) / r.height()).clamp(0., 1.);
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.drag = None;
        }
        res.on_hover_cursor(CursorIcon::Crosshair).on_hover_text(
            "Drag the gold or blue handle. Time runs left to right, progress bottom to top.",
        );
        let p = ui.painter_at(outer);
        p.rect_filled(outer, 4., INK);
        for i in 0..=4 {
            let t = i as f32 * 0.25;
            let line = (1., Color32::from_gray(65));
            p.line_segment([point(0., t), point(1., t)], line);
            p.line_segment([point(t, 0.), point(t, 1.)], line);
        }
        p.line_segment(
            [r.left_bottom(), r.right_top()],
            (1., Color32::from_gray(100)),
        );
        let curve = Interpolation::Bezier(self.handles);
        p.add(Shape::line(
            (0..=128)
                .map(|i| {
                    let x = i as f32 / 128.;
                    point(x, curve.progress(x))
                })
                .collect(),
            (2.2, Color32::WHITE),
        ));
        for (index, anchor, color) in [(0, r.left_bottom(), GOLD), (2, r.right_top(), BLUE)] {
            let handle = control(self.handles, index);
            p.line_segment([anchor, handle], (1.6, color));
            p.circle_filled(anchor, 3., color);
            p.circle_filled(handle, 6., color);
            p.circle_stroke(handle, 6., (1., INK));
        }
    }
}
const BLUE: Color32 = Color32::from_rgb(113, 204, 255);

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interval_follows_key_and_can_be_reset_removed_or_undone() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Box", Mesh::cube(), false);
        let o = ed.state.active_mut().unwrap();
        o.keys.insert(1, Default::default());
        o.keys.insert(
            9,
            Transform {
                position: Vec3::X * 8.,
                ..Default::default()
            },
        );
        ed.state.scene.seek(5).unwrap();
        ed.mark_saved();
        let mut d = Draft::new(&ed, false, Target::read(&ed, false).unwrap());
        assert_eq!(d.interval, Some((1, 9)));
        d.handles = [1. / 3., 0., 2. / 3., 0.];
        d.apply(&mut ed, Action::Apply);
        let o = ed.state.active().unwrap();
        assert!((o.transform.position.x - 1.).abs() < 1e-5);
        assert_eq!(o.interpolation, Interpolation::Linear);
        ed.undo();
        assert!(!ed.dirty());
        assert_eq!(ed.state.active().unwrap().transform.position.x, 4.);
        ed.redo();
        move_key(&mut ed.state, Track::Object, 1, 3).unwrap();
        assert!(ed.state.active().unwrap().timing.curve(3).is_some());
        ed.key(false);
        assert!(ed.state.active().unwrap().timing.is_empty());
        ed.undo();
        let d = Draft::new(&ed, false, Target::read(&ed, false).unwrap());
        d.apply(&mut ed, Action::Reset);
        assert!(ed.state.active().unwrap().timing.is_empty());
        ed.state.scene.validate().unwrap();
    }

    #[test]
    fn unchanged_timing_preserves_legacy_projects_and_history() {
        let mut s = Scene::empty();
        let mut o = crate::scene::Object::new("Box", Mesh::cube(), false);
        o.keys.extend([(1, o.transform), (9, o.transform)]);
        s.camera_keys.extend([(1, s.camera), (9, s.camera)]);
        s.objects.push(o);
        let mut ed = Editor::new(s);
        for camera in [true, false] {
            let mut draft = Draft::new(&ed, camera, Target::read(&ed, camera).unwrap());
            draft.apply(&mut ed, Action::Apply);
            draft.interval = None;
            draft.apply(&mut ed, Action::Apply);
            assert!(!ed.dirty());
            assert!(!ed.state.scene.has_timing());
            assert_eq!(ed.generation, 0);
        }
    }

    #[test]
    fn camera_draft_is_invalidated_by_scrubbing_and_skips_cuts() {
        let mut ed = Editor::new(Scene::empty());
        let c = ed.state.scene.camera;
        ed.state.scene.camera_keys.insert(1, c);
        ed.state.scene.camera_keys.insert(10, c);
        let d = Draft::new(&ed, true, Target::read(&ed, true).unwrap());
        ed.state.scene.seek(3).unwrap();
        d.apply(&mut ed, Action::Apply);
        assert!(ed.state.scene.camera_timing.is_empty());
        ed.state.scene.camera_shutter_cuts.push(10);
        assert_eq!(Target::read(&ed, true).unwrap().interval, None);
    }
}
