//! The popup edits a temporary range. The model owns validation and the
//! single undoable change, including cuts and outgoing timing handles.
use super::*;
use crate::editor::retime as model;
use model::{Scope, Settings, Summary};
use std::{
    collections::BTreeSet,
    sync::{Arc, Weak},
};

const MAX_FRAME: u32 = 100_000;
const DEST: Color32 = Color32::from_rgb(112, 210, 202);
const WARNING: Color32 = Color32::from_rgb(255, 160, 135);

#[derive(Clone)]
struct Draft {
    stamp: markers::Stamp,
    active: Option<usize>,
    selection: Weak<BTreeSet<usize>>,
    camera: bool,
    settings: Settings,
    cached: Option<(Settings, Result<Summary, String>)>,
    error: Option<String>,
}

fn defaults(ed: &Editor, scope: Scope) -> Settings {
    let (first, last) = model::range(ed, scope).unwrap_or((1, ed.state.scene.end));
    Settings {
        scope,
        first,
        last,
        start: first,
        end: last,
        stagger: 0,
    }
}

fn shift(s: &mut Settings, frame: u32) {
    let duration = s.end.saturating_sub(s.start);
    s.start = frame;
    s.end = frame.saturating_add(duration).min(MAX_FRAME);
}

impl Draft {
    fn new(ed: &Editor, camera: bool) -> Self {
        let scope = if camera || ed.state.selected.is_none() {
            Scope::Camera
        } else if !ed.state.others.is_empty() {
            Scope::Selection
        } else {
            Scope::Active
        };
        Self {
            stamp: markers::Stamp::new(ed),
            active: ed.state.selected,
            selection: Arc::downgrade(&ed.state.others),
            camera,
            settings: defaults(ed, scope),
            cached: None,
            error: None,
        }
    }

    fn current(&self, ed: &Editor, camera: bool) -> bool {
        self.camera == camera
            && self.stamp == markers::Stamp::new(ed)
            && self.active == ed.state.selected
            && self.selection.as_ptr() == Arc::as_ptr(&ed.state.others)
    }

    fn preview(&mut self, ed: &Editor) -> Result<Summary, String> {
        if let Some((key, summary)) = &self.cached
            && *key == self.settings
        {
            return summary.clone();
        }
        let summary = model::preview(ed, self.settings);
        self.cached = Some((self.settings, summary.clone()));
        summary
    }

    fn ranges(&mut self, ui: &mut Ui, ed: &Editor) {
        let s = &mut self.settings;
        let scene = &ed.state.scene;
        ui.horizontal_wrapped(|ui| {
            let old = s.scope;
            ui.selectable_value(&mut s.scope, Scope::Active, "Active object");
            ui.selectable_value(
                &mut s.scope,
                Scope::Selection,
                format!("Selected ({})", ed.state.selection().len()),
            )
            .on_hover_text(
                "Only visible objects with transform keys in the source range participate.",
            );
            ui.selectable_value(&mut s.scope, Scope::Camera, "Camera");
            if old != s.scope {
                *s = defaults(ed, s.scope);
            }
        });
        let old = *s;
        ui.horizontal_wrapped(|ui| {
            ui.colored_label(GOLD, "Source");
            ui.add(
                DragValue::new(&mut s.first)
                    .range(1..=MAX_FRAME)
                    .prefix("First "),
            );
            ui.add(
                DragValue::new(&mut s.last)
                    .range(1..=MAX_FRAME)
                    .prefix("Last "),
            );
            if ui.button("All keys").clicked()
                && let Ok((first, last)) = model::range(ed, s.scope)
            {
                s.first = first;
                s.last = last;
            }
        });
        if (old.first, old.last) == (old.start, old.end) {
            (s.start, s.end) = (s.first, s.last);
        }
        ui.horizontal_wrapped(|ui| {
            ui.colored_label(DEST, "Target");
            let mut start = s.start;
            let latest = MAX_FRAME - s.end.saturating_sub(s.start);
            if ui
                .add(
                    DragValue::new(&mut start)
                        .range(1..=latest)
                        .prefix("Start "),
                )
                .on_hover_text("Moves both endpoints. Shorten the range to start later.")
                .changed()
            {
                shift(s, start);
            }
            ui.add(
                DragValue::new(&mut s.end)
                    .range(1..=MAX_FRAME)
                    .prefix("End "),
            );
            let fits = s.end >= s.start && scene.frame + s.end.saturating_sub(s.start) <= MAX_FRAME;
            if ui
                .add_enabled(fits, Button::new("To playhead"))
                .on_hover_text(
                    "Move the target start to the playhead, preserving the current duration.",
                )
                .on_disabled_hover_text("Choose a duration that fits after the playhead.")
                .clicked()
            {
                shift(s, scene.frame);
            }
        });
        let span = s.last.saturating_sub(s.first);
        ui.horizontal_wrapped(|ui| {
            ui.label("Duration");
            for (name, intervals) in [
                ("Half", span.div_ceil(2)),
                ("Original", span),
                ("Double", 2 * span),
            ] {
                let fits = s.first <= s.last && s.start + intervals <= MAX_FRAME;
                if ui
                    .add_enabled(fits, Button::new(name))
                    .on_hover_text(format!("{intervals} frame intervals at {} fps", scene.fps))
                    .on_disabled_hover_text("The target must end by frame 100000.")
                    .clicked()
                {
                    s.end = s.start + intervals;
                }
            }
            ui.weak(format!(
                "{:.2} s",
                s.end.saturating_sub(s.start) as f32 / scene.fps as f32
            ));
        });
        ui.horizontal_wrapped(|ui| {
            let grouped = s.scope == Scope::Selection;
            ui.add_enabled(
                grouped,
                DragValue::new(&mut s.stagger)
                    .range(-99999..=99999)
                    .prefix("Stagger ")
                    .suffix(" f"),
            )
            .on_hover_text("A negative offset moves later objects earlier.");
            ui.weak(if grouped {
                "Per object in scene order"
            } else {
                "Available for Selected"
            });
        });
    }

    fn show(&mut self, ui: &mut Ui, ed: &mut Editor, camera: &mut bool) -> bool {
        let before = self.settings;
        ui.horizontal(|ui| {
            ui.strong("Retime keys");
            if ui.button("Reset").clicked() {
                self.settings = defaults(ed, self.settings.scope);
            }
        });
        self.ranges(ui, ed);
        if before != self.settings {
            self.error = None;
        }
        let preview = self.preview(ed);
        diagram(
            ui,
            self.settings,
            preview.as_ref().ok(),
            ed.state.scene.frame,
        );
        let valid = preview.as_ref().is_ok_and(|summary| summary.moved > 0);
        ui.vertical(|ui| {
            ui.set_min_height(38.);
            if let Some(e) = self.error.as_ref().or_else(|| preview.as_ref().err()) {
                ui.colored_label(WARNING, e);
            } else if let Ok(summary) = preview {
                let keys = if summary.keys == 1 { "key" } else { "keys" };
                let tracks = if summary.tracks == 1 {
                    "track"
                } else {
                    "tracks"
                };
                ui.label(format!(
                    "{} {keys} on {} {tracks} · Frames {}–{}",
                    summary.keys, summary.tracks, summary.first, summary.last
                ));
                if valid {
                    let action = if summary.moved == 1 {
                        "key moves"
                    } else {
                        "keys move"
                    };
                    ui.weak(format!("{} {action} · One undo step", summary.moved));
                } else {
                    ui.weak("Change the target range or stagger to move keys.");
                }
            }
        });
        ui.separator();
        ui.horizontal(|ui| {
            if ui
                .add_enabled(
                    valid,
                    Button::new(RichText::new("Apply retime").color(GOLD)),
                )
                .on_hover_text("Keep the playhead in place. Extend playback to include moved keys.")
                .clicked()
            {
                match model::apply(ed, self.settings) {
                    Ok(()) => {
                        *camera = self.settings.scope == Scope::Camera;
                        return true;
                    }
                    Err(error) => {
                        ed.status = error.clone();
                        self.error = Some(error);
                    }
                }
            }
            ui.button("Cancel").clicked()
        })
        .inner
    }
}

// Show the selected source interval and the full destination envelope,
// including stagger. Both rows use the same local frame scale.
fn diagram(ui: &mut Ui, s: Settings, summary: Option<&Summary>, playhead: u32) {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 55.), Sense::hover());
    let p = ui.painter_at(rect);
    p.rect_filled(rect, 4., INK);
    let (a, b) = summary.map_or((s.start, s.end), |r| (r.first, r.last));
    let lo = s.first.min(a);
    let hi = s.last.max(b);
    let x = |f: u32| {
        rect.left()
            + 63.
            + (f.saturating_sub(lo) as f32 / hi.saturating_sub(lo).max(1) as f32)
                * (rect.width() - 76.)
    };
    for (label, start, end, y, color) in [
        ("Source", s.first, s.last, rect.top() + 15., GOLD),
        (
            "Target",
            a,
            b,
            rect.bottom() - 15.,
            if summary.is_some() { DEST } else { WARNING },
        ),
    ] {
        p.text(
            pos2(rect.left() + 8., y),
            Align2::LEFT_CENTER,
            label,
            FontId::proportional(12.),
            color,
        );
        if start > end {
            continue;
        }
        p.line_segment([pos2(x(start), y), pos2(x(end), y)], (3., color));
        for frame in [start, end] {
            p.circle_filled(pos2(x(frame), y), 4., color);
        }
    }
    if (lo..=hi).contains(&playhead) {
        p.vline(x(playhead), rect.shrink(3.).y_range(), (1., Color32::WHITE));
    }
}

pub(super) fn controls(ui: &mut Ui, ed: &mut Editor, camera: &mut bool, playing: &mut bool) {
    let enabled = ui.is_enabled();
    let button = ui.button("Retime").on_hover_text(
        "Move or stretch camera and transform keys. Pose keys and path recipes stay unchanged.",
    );
    let key = button.id.with("range");
    let width = (ui.ctx().content_rect().width() - 48.).clamp(252., 372.);
    let open = Popup::from_toggle_button_response(&button)
        .align(RectAlign::TOP_END)
        .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
        .width(width)
        .show(|ui| {
            *playing = false;
            let mut draft = ui
                .ctx()
                .data(|d| d.get_temp::<Draft>(key))
                .unwrap_or_else(|| Draft::new(ed, *camera));
            if !enabled || !draft.current(ed, *camera) {
                ui.close();
                return;
            }
            ui.set_width(width);
            let height = (ui.ctx().content_rect().height() - 95.).max(105.);
            let close = ScrollArea::vertical()
                .max_height(height)
                .show(ui, |ui| draft.show(ui, ed, camera))
                .inner;
            if close {
                ui.close();
            } else {
                ui.ctx().data_mut(|d| d.insert_temp(key, draft));
            }
        });
    if open.is_some() {
        ui.input_mut(|i| {
            i.events
                .retain(|e| !matches!(e, Event::Key { pressed: true, .. } | Event::Text(_)))
        });
    }
    if open.is_none_or(|popup| popup.response.should_close()) {
        ui.ctx().data_mut(|d| d.remove::<Draft>(key));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn editor() -> Editor {
        let mut scene = Scene::empty();
        for name in ["Disc", "Ring"] {
            let mut o = crate::scene::Object::new(name, Mesh::cube(), false);
            o.keys.extend([(1, o.transform), (9, o.transform)]);
            scene.objects.push(o);
        }
        scene
            .camera_keys
            .extend([(1, scene.camera), (5, scene.camera)]);
        scene.seek(5).unwrap();
        let mut ed = Editor::new(scene);
        ed.state.toggle(1);
        ed
    }

    #[test]
    fn live_summary_updates_on_stagger_and_rejects_rounded_collisions() {
        let ed = editor();
        let mut d = Draft::new(&ed, false);
        assert_eq!(d.settings.scope, Scope::Selection);
        assert_eq!(d.preview(&ed).unwrap().moved, 0);
        d.settings.stagger = 3;
        let summary = d.preview(&ed).unwrap();
        assert_eq!((summary.keys, summary.tracks, summary.moved), (4, 2, 2));
        assert_eq!((summary.first, summary.last), (1, 12));
        d.settings.end = 1;
        assert!(d.preview(&ed).is_err());
        assert!(!ed.dirty());
    }

    #[test]
    fn popup_draft_is_bound_to_document_selection_frame_and_track() {
        let mut ed = editor();
        let d = Draft::new(&ed, false);
        assert!(d.current(&ed, false));
        assert!(!d.current(&ed, true));
        assert!(!d.current(&editor(), false));
        ed.state.deselect(0);
        assert!(!d.current(&ed, false));
        let d = Draft::new(&ed, true);
        assert_eq!(d.settings.scope, Scope::Camera);
        ed.state.scene.seek(6).unwrap();
        assert!(!d.current(&ed, true));
    }

    #[test]
    fn popup_moves_the_selection_with_one_undo() {
        let mut ed = editor();
        let ctx = Context::default();
        let mut camera = false;
        let mut playing = true;
        let mut click = |ed: &mut Editor, label: &str| {
            let mut pos = Pos2::ZERO;
            for pressed in [None, None, Some(true), Some(false)] {
                let events = pressed.map_or_else(Vec::new, |pressed| {
                    vec![
                        Event::PointerMoved(pos),
                        Event::PointerButton {
                            pos,
                            button: PointerButton::Primary,
                            pressed,
                            modifiers: Modifiers::NONE,
                        },
                    ]
                });
                let mut out = ctx.run_ui(
                    RawInput {
                        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(800., 600.))),
                        events,
                        ..Default::default()
                    },
                    |ui| {
                        ui.add_space(500.);
                        ui.horizontal(|ui| {
                            ui.add_space(390.);
                            controls(ui, ed, &mut camera, &mut playing);
                        });
                    },
                );
                out.textures_delta.clear();
                if pressed.is_none() {
                    pos = out
                        .shapes
                        .iter()
                        .find_map(|s| match &s.shape {
                            Shape::Text(t) if t.galley.text() == label => {
                                Some(t.visual_bounding_rect().center())
                            }
                            _ => None,
                        })
                        .unwrap_or_else(|| panic!("Missing control {label}"));
                }
            }
        };
        for label in ["Retime", "Double", "To playhead", "Apply retime"] {
            click(&mut ed, label);
        }
        assert!(!playing && !camera);
        assert_eq!(ed.state.scene.frame, 5);
        for o in &ed.state.scene.objects {
            assert_eq!(o.keys.keys().copied().collect::<Vec<_>>(), [5, 21]);
        }
        assert_eq!(
            ed.state
                .scene
                .camera_keys
                .keys()
                .copied()
                .collect::<Vec<_>>(),
            [1, 5]
        );
        ed.undo();
        assert!(!ed.dirty());
        assert!(
            ed.state
                .scene
                .objects
                .iter()
                .all(|o| o.keys.contains_key(&9))
        );
    }
}
