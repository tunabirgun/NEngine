//! Scene-wide cues share the timeline's frame mapping, independent of key tracks.
use super::*;
use egui::PointerButton::Primary;

const FLAG: Color32 = Color32::from_rgb(114, 211, 192);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Stamp {
    generation: u64,
    revision: u64,
    frame: u32,
    end: u32,
}
impl Stamp {
    pub(super) fn new(ed: &Editor) -> Self {
        Self {
            generation: ed.generation,
            revision: ed.state.revision,
            frame: ed.state.scene.frame,
            end: ed.state.scene.end,
        }
    }
}

struct Draft {
    stamp: Stamp,
    from: Option<u32>,
    frame: u32,
    name: String,
}

impl Draft {
    fn new(ed: &Editor, frame: u32) -> Self {
        let name = ed.state.scene.markers.get(&frame);
        Self {
            stamp: Stamp::new(ed),
            from: name.map(|_| frame),
            frame,
            name: name.cloned().unwrap_or_default(),
        }
    }

    fn apply(&self, ed: &mut Editor, remove: bool) -> Result<(), String> {
        if self.stamp != Stamp::new(ed) {
            return Err("The timeline changed. Select the marker again.".into());
        }
        let scene = &ed.state.scene;
        let name = self.name.trim();
        if remove {
            if self.from.is_none() {
                return Err("Select a marker first".into());
            }
        } else {
            if !(1..=scene.end).contains(&self.frame) {
                return Err("Choose a frame inside the playback range".into());
            }
            if name.is_empty()
                || name.chars().count() > 64
                || self.name.chars().any(char::is_control)
            {
                return Err("Use 1–64 printable characters".into());
            }
            if self.from.is_none() && scene.markers.len() >= 512 {
                return Err("The scene already has 512 markers".into());
            }
            if let Some(current) = scene.markers.get(&self.frame) {
                if self.from != Some(self.frame) {
                    return Err(format!("Frame {} already has a marker", self.frame));
                }
                if name == current {
                    return Ok(());
                }
            }
        }
        let before = ed.state.clone();
        let scene = &mut ed.state.scene;
        // Seek stages all deformations before changing any visible pose.
        if !remove && self.frame != scene.frame {
            scene.seek(self.frame)?;
        }
        if let Some(from) = self.from {
            scene.markers.remove(&from);
        }
        if !remove {
            scene.markers.insert(self.frame, name.to_owned());
        }
        ed.record(before, false);
        Ok(())
    }
}

pub(super) fn cancelled(ui: &Ui) -> bool {
    !ui.is_enabled()
        || ui.input(|i| !i.focused || i.key_pressed(Key::Escape) || i.pointer.secondary_pressed())
}

fn neighbor(scene: &Scene, forward: bool) -> Option<u32> {
    let entry = if forward {
        scene
            .markers
            .range(scene.frame + 1..)
            .next()
            .filter(|&(&f, _)| f <= scene.end)
    } else {
        scene.markers.range(..scene.frame).next_back()
    };
    entry.map(|(&f, _)| f)
}

fn nearest(scene: &Scene, scale: Scale, x: f32) -> Option<u32> {
    scene
        .markers
        .range(..=scene.end)
        .map(|(&f, _)| (f, (scale.x(f) - x).abs()))
        .filter(|(_, distance)| *distance <= 7.)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(f, _)| f)
}

#[derive(Default)]
pub(crate) struct MarkerUi {
    draft: Option<Draft>,
    drag: Option<(Draft, f32)>,
    snap: bool,
    error: Option<String>,
}

impl MarkerUi {
    pub(super) fn key_target(&self, scene: &Scene, scale: Scale, x: f32) -> u32 {
        if self.snap
            && let Some(f) = nearest(scene, scale, x)
        {
            return f;
        }
        scale.at(x)
    }

    pub(super) fn controls(&mut self, ui: &mut Ui, ed: &mut Editor, playing: &mut bool) {
        // The popup itself is temporarily disabled during its sizing pass.
        let enabled = ui.is_enabled();
        let button = ui
            .button("Markers")
            .on_hover_text("Name a frame, jump between markers or snap dragged keys");
        let open = Popup::from_toggle_button_response(&button)
            .align(RectAlign::TOP_START)
            .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
            .width(272.)
            .show(|ui| {
                *playing = false;
                self.drag = None;
                if !enabled
                    || self
                        .draft
                        .as_ref()
                        .is_some_and(|d| d.stamp != Stamp::new(ed))
                {
                    ui.close();
                    return;
                }
                self.menu(ui, ed);
            });
        if open.is_some() {
            // Enter can dismiss the popup in the same batch as text or Space.
            // Keep these presses out of the viewport's ordered shortcut handler.
            ui.input_mut(|i| {
                i.events.retain(|event| {
                    !matches!(event, Event::Key { pressed: true, .. } | Event::Text(_))
                })
            });
        }
        if open.is_none_or(|r| r.response.should_close()) {
            self.draft = None;
            self.error = None;
        }
    }

    fn menu(&mut self, ui: &mut Ui, ed: &mut Editor) {
        let s = &ed.state.scene;
        let frame = s.frame;
        let mut jump = None;
        ui.set_width(272.);
        ui.horizontal(|ui| {
            for (label, forward) in [("Previous", false), ("Next", true)] {
                let target = neighbor(s, forward);
                if ui
                    .add_enabled(target.is_some(), Button::new(label))
                    .clicked()
                {
                    jump = target;
                }
            }
            ui.checkbox(&mut self.snap, "Snap keys")
                .on_hover_text("Snap a dragged timeline key to a nearby marker");
        });
        ui.separator();
        let fresh = self.draft.is_none();
        let draft = self.draft.get_or_insert_with(|| Draft::new(ed, frame));
        let existing = draft.from.is_some();
        let submit = ui
            .push_id(draft.stamp, |ui| {
                let edit = ui.add(
                    TextEdit::singleline(&mut draft.name)
                        .desired_width(f32::INFINITY)
                        .hint_text("Marker name")
                        .char_limit(64),
                );
                if fresh && !existing {
                    edit.request_focus();
                }
                let enter = edit.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                ui.horizontal(|ui| {
                    ui.add(
                        DragValue::new(&mut draft.frame)
                            .range(1..=s.end)
                            .prefix("Frame "),
                    );
                    if ui.button(if existing { "Apply" } else { "Add" }).clicked() || enter {
                        return Some(false);
                    }
                    if existing && ui.button("Remove").clicked() {
                        return Some(true);
                    }
                    None
                })
                .inner
            })
            .inner;
        if let Some(remove) = submit {
            match draft.apply(ed, remove) {
                Ok(()) => {
                    ed.status.clear();
                    ui.close();
                }
                Err(e) => self.error = Some(e),
            }
            return;
        }
        if let Some(message) = &self.error {
            ui.colored_label(GOLD, message);
        }
        if !s.markers.is_empty() {
            ui.separator();
            let mut visible = 0;
            ScrollArea::vertical().max_height(138.).show(ui, |ui| {
                for (&f, name) in s.markers.range(..=s.end) {
                    visible += 1;
                    if ui
                        .add(Button::selectable(f == frame, format!("{f}    {name}")).truncate())
                        .clicked()
                    {
                        jump = Some(f);
                    }
                }
            });
            let hidden = s.markers.len() - visible;
            if hidden > 0 {
                ui.colored_label(
                    MUTED,
                    format!("{hidden} beyond End · extend the range to edit"),
                );
            }
        }
        if let Some(f) = jump {
            match ed.state.scene.seek(f) {
                Ok(()) => {
                    self.draft = None;
                    self.error = None;
                    ui.ctx().request_repaint();
                }
                Err(e) => self.error = Some(e),
            }
        }
    }

    pub(super) fn strip(&mut self, ui: &mut Ui, ed: &mut Editor, playing: &mut bool) {
        let scene = &ed.state.scene;
        if scene
            .markers
            .first_key_value()
            .is_none_or(|(&f, _)| f > scene.end)
        {
            self.drag = None;
            return;
        }
        let (rect, resp) =
            ui.allocate_exact_size(vec2(ui.available_width(), 20.), Sense::click_and_drag());
        let scale = Scale {
            rect,
            end: scene.end,
        };
        let painter = ui.painter_at(rect);
        let mut marks = scene.markers.range(..=scene.end).peekable();
        let mut hover = None;
        let mut pressed = None;
        let origin = ui
            .input(|i| i.pointer.press_origin())
            .or(resp.interact_pointer_pos());
        while let Some((&frame, name)) = marks.next() {
            let x = scale.x(frame);
            let y = rect.bottom();
            let color = if scene.frame == frame { GOLD } else { FLAG };
            let right = marks
                .peek()
                .map_or(rect.right(), |&(&f, _)| scale.x(f) - 6.);
            painter.add(Shape::convex_polygon(
                vec![pos2(x - 5., y - 10.), pos2(x + 5., y - 10.), pos2(x, y)],
                color,
                Stroke::NONE,
            ));
            let mut label = Rect::NOTHING;
            if right - x > 23. {
                let clip = Rect::from_min_max(pos2(x + 7., rect.top()), pos2(right, y));
                label = painter
                    .with_clip_rect(clip)
                    .text(
                        clip.left_center(),
                        Align2::LEFT_CENTER,
                        name,
                        FontId::proportional(12.),
                        color,
                    )
                    .intersect(clip);
            }
            if origin.is_some_and(|p| label.contains(p)) {
                pressed = Some(frame);
            }
            if resp.hover_pos().is_some_and(|p| label.contains(p)) {
                hover = Some(frame);
            }
        }
        if let Some(pos) = resp.hover_pos()
            && let Some(f) = nearest(scene, scale, pos.x).or(hover)
        {
            resp.clone()
                .on_hover_cursor(CursorIcon::Grab)
                .on_hover_text(format!(
                    "Frame {f}    {}\nClick to jump · drag to move",
                    scene.markers[&f]
                ));
        }
        if cancelled(ui)
            || self
                .drag
                .as_ref()
                .is_some_and(|(d, _)| d.stamp != Stamp::new(ed) || *playing)
        {
            if self.drag.take().is_some() {
                ed.status = "Marker move cancelled".into();
            }
            return;
        }
        if resp.is_pointer_button_down_on() && ui.input(|i| i.pointer.primary_pressed()) {
            *playing = false;
            self.drag = origin.and_then(|p| {
                nearest(scene, scale, p.x)
                    .or(pressed)
                    .map(|f| (Draft::new(ed, f), p.x))
            });
        }
        if resp.clicked_by(Primary) {
            *playing = false;
            if let Some(pos) = resp.interact_pointer_pos() {
                let at = nearest(scene, scale, pos.x)
                    .or(pressed)
                    .unwrap_or_else(|| scale.at(pos.x));
                if let Err(e) = ed.state.scene.seek(at) {
                    ed.status = e;
                }
            }
        } else if let Some((draft, start)) = &mut self.drag
            && let Some(pos) = resp.interact_pointer_pos()
        {
            let from = draft.from.unwrap();
            draft.frame = scale.at(scale.x(from) + (pos.x - *start));
            if resp.drag_stopped_by(Primary) {
                ed.status = draft.apply(ed, false).err().unwrap_or_default();
            } else if resp.dragged_by(Primary) {
                painter.vline(scale.x(draft.frame), rect.y_range(), (2., Color32::WHITE));
                resp.on_hover_cursor(CursorIcon::Grabbing);
                ed.status = format!("Move {} to frame {}", draft.name, draft.frame);
            }
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.drag = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn editor() -> Editor {
        let mut scene = Scene::empty();
        scene.end = 101;
        scene.markers.insert(21, "Lift".into());
        scene.markers.insert(71, "Land".into());
        scene.markers.insert(110, "Beyond".into());
        Editor::new(scene)
    }

    #[test]
    fn marker_edits_restore_playhead_and_saved_state() {
        let mut ed = editor();
        let mut add = Draft::new(&ed, 1);
        add.name = " Opening cue ".into();
        add.apply(&mut ed, false).unwrap();
        assert_eq!(ed.state.scene.markers[&1], "Opening cue");
        let mut edit = Draft::new(&ed, 1);
        edit.name = "Opening move".into();
        edit.frame = 11;
        edit.apply(&mut ed, false).unwrap();
        assert_eq!(ed.state.scene.frame, 11);
        assert_eq!(ed.state.scene.markers[&11], "Opening move");
        Draft::new(&ed, 11).apply(&mut ed, true).unwrap();
        assert!(!ed.state.scene.markers.contains_key(&11));
        ed.undo();
        assert_eq!(ed.state.scene.markers[&11], "Opening move");
        ed.undo();
        assert_eq!(ed.state.scene.frame, 1);
        assert_eq!(ed.state.scene.markers[&1], "Opening cue");
        ed.undo();
        assert!(!ed.dirty());
        ed.redo();
        assert!(ed.dirty());
        assert_eq!(ed.state.scene.markers[&110], "Beyond");
        ed.state.scene.validate().unwrap();
    }

    #[test]
    fn occupied_invalid_and_stale_requests_are_atomic() {
        let mut ed = editor();
        let old = ed.state.scene.markers.clone();
        let mut edit = Draft::new(&ed, 21);
        edit.frame = 71;
        assert!(edit.apply(&mut ed, false).is_err());
        edit.frame = 20;
        for name in [" ".into(), "a\nb".into(), "a".repeat(65)] {
            edit.name = name;
            assert!(edit.apply(&mut ed, false).is_err());
        }
        edit.name = "New".into();
        ed.state.scene.seek(2).unwrap();
        assert!(edit.apply(&mut ed, false).is_err());
        ed.state.scene.seek(1).unwrap();
        ed.change(|s| s.scene.grid ^= true);
        ed.undo();
        assert!(edit.apply(&mut ed, true).is_err());
        assert_eq!(ed.state.scene.markers, old);
        assert!(!ed.dirty());
    }

    #[test]
    fn jumps_and_key_snap_ignore_out_of_range_markers() {
        let mut ed = editor();
        let s = &mut ed.state.scene;
        let scale = Scale {
            rect: Rect::from_min_size(Pos2::ZERO, vec2(510., 20.)),
            end: s.end,
        };
        assert_eq!(neighbor(s, true), Some(21));
        s.seek(71).unwrap();
        assert_eq!(neighbor(s, true), None);
        assert_eq!(neighbor(s, false), Some(21));
        let mut markers = MarkerUi::default();
        assert_eq!(markers.key_target(s, scale, scale.x(22)), 22);
        markers.snap = true;
        assert_eq!(markers.key_target(s, scale, scale.x(22)), 21);
        assert_eq!(markers.key_target(s, scale, scale.x(23)), 23);
        assert_eq!(markers.key_target(s, scale, scale.x(110)), 101);
        let single = Scale { end: 1, ..scale };
        assert_eq!(single.at(460.), 1);
    }

    fn button(pos: Pos2, pressed: bool) -> Event {
        Event::PointerButton {
            pos,
            button: Primary,
            pressed,
            modifiers: Modifiers::NONE,
        }
    }
    fn key(key: Key) -> Event {
        Event::Key {
            key,
            physical_key: None,
            pressed: true,
            modifiers: Modifiers::NONE,
            repeat: false,
        }
    }

    #[test]
    fn dragging_label_uses_pointer_delta_and_pauses_playback() {
        let mut ed = editor();
        let ctx = Context::default();
        let mut markers = MarkerUi::default();
        let mut playing = true;
        let mut draw = |events| {
            let mut rect = Rect::NOTHING;
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(800., 320.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    rect = ui.available_rect_before_wrap();
                    markers.strip(ui, &mut ed, &mut playing);
                },
            );
            out.textures_delta.clear();
            rect
        };
        let rect = draw(vec![]);
        let scale = Scale { rect, end: 101 };
        let start = pos2(scale.x(21) + 12., rect.top() + 10.);
        let end = pos2(scale.x(41) + 12., start.y);
        draw(vec![Event::PointerMoved(start), button(start, true)]);
        draw(vec![Event::PointerMoved(end)]);
        draw(vec![button(end, false)]);
        assert!(!playing);
        assert_eq!(ed.state.scene.markers[&41], "Lift");
        assert_eq!(ed.state.scene.frame, 41);
        ed.undo();
        assert!(!ed.dirty());
    }

    #[test]
    fn popup_captures_spaces_and_the_enter_batch() {
        let mut ed = editor();
        let ctx = Context::default();
        let mut markers = MarkerUi::default();
        let mut playing = true;
        let mut draw = |events| {
            let mut pos = Pos2::ZERO;
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(840., 590.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    ui.add_space(420.);
                    pos = ui.available_rect_before_wrap().min + vec2(20., 8.);
                    ui.horizontal(|ui| markers.controls(ui, &mut ed, &mut playing));
                },
            );
            out.textures_delta.clear();
            pos
        };
        let pos = draw(vec![]);
        draw(vec![Event::PointerMoved(pos), button(pos, true)]);
        draw(vec![button(pos, false)]);
        draw(vec![]);
        draw(vec![
            Event::Text("Lift".into()),
            key(Key::Space),
            Event::Text(" off".into()),
            key(Key::Enter),
        ]);
        assert!(!playing);
        assert_eq!(
            ed.state.scene.markers.get(&1).map(String::as_str),
            Some("Lift off")
        );
        assert!(!ctx.input(|i| {
            i.events
                .iter()
                .any(|e| matches!(e, Event::Key { pressed: true, .. }))
        }));
    }
}
