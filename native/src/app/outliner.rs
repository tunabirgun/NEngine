//! Filtering changes only the visible object list. Rows retain scene indices.
use super::*;
use crate::scene::Object;

mod collections;

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Filter {
    #[default]
    All,
    Visible,
    Hidden,
    Animated,
    Rigged,
    Physics,
    Textured,
    Transparent,
}
impl Filter {
    fn matches(self, obj: &Object) -> bool {
        match self {
            Self::All => true,
            Self::Visible => obj.visible,
            Self::Hidden => !obj.visible,
            Self::Animated => {
                !obj.keys.is_empty()
                    || obj.cloth.as_ref().is_some_and(|c| c.frames() > 1)
                    || obj
                        .rig
                        .as_ref()
                        .is_some_and(|rig| rig.frames().next().is_some())
            }
            Self::Rigged => obj.rig.is_some(),
            Self::Physics => !obj.body.is_disabled() || obj.cloth.is_some(),
            Self::Textured => obj.texture.is_some(),
            Self::Transparent => obj.blended(),
        }
    }
}
#[derive(Default)]
pub(super) struct List {
    press_shift: Option<bool>,
    collections: collections::Browser,
    query: String,
    filter: Filter,
    matches: Vec<usize>,
    generation: Option<u64>,
}
impl List {
    // A press and release can straddle repaints, or the Shift key can be
    // released before egui evaluates the row. Keep the press-time choice
    // while letting Button decide whether a click actually occurred.
    pub(super) fn click_shift(&mut self, events: &[Event], fallback: bool) -> bool {
        let mut shift = fallback;
        for event in events {
            match event {
                Event::PointerButton {
                    button: PointerButton::Primary,
                    pressed,
                    modifiers,
                    ..
                } => {
                    if *pressed {
                        self.press_shift = Some(modifiers.shift);
                    } else {
                        shift = self.press_shift.take().unwrap_or(modifiers.shift);
                    }
                }
                Event::PointerGone | Event::WindowFocused(false) => self.press_shift = None,
                _ => {}
            }
        }
        shift
    }
    fn refresh(&mut self, ed: &Editor, changed: bool) {
        if !changed && self.generation == Some(ed.generation) {
            return;
        }
        self.generation = Some(ed.generation);
        self.collections.reconcile(ed);
        let term = self.query.trim().to_lowercase();
        let words: Vec<_> = term.split_whitespace().collect();
        self.matches.clear();
        for (index, obj) in ed.state.scene.objects.iter().enumerate() {
            if ed.local().is_some_and(|members| !members.contains(&index))
                || !self.collections.includes(obj)
                || !self.filter.matches(obj)
            {
                continue;
            }
            if !words.is_empty() {
                let label = if obj.name.is_empty() {
                    "untitled".into()
                } else {
                    obj.name.to_lowercase()
                };
                if !words.iter().all(|s| label.contains(s)) {
                    continue;
                }
            }
            self.matches.push(index);
        }
    }
    pub(super) fn collections(&mut self, ui: &mut Ui, ed: &mut Editor, playing: &mut bool) {
        if self.generation != Some(ed.generation) {
            self.collections.reconcile(ed);
        }
        if self.collections.button(ui, ed, playing) {
            self.generation = None;
        }
    }

    pub(super) fn rows(&mut self, ui: &mut Ui, ed: &mut Editor) -> &[usize] {
        let old = self.filter;
        let mut changed = self.collections.breadcrumb(ui);
        ui.horizontal(|ui| {
            let w = (ui.available_width() - 135.).max(80.);
            let edit = ui.add(
                TextEdit::singleline(&mut self.query)
                    .desired_width(w)
                    .hint_text("Find objects")
                    .char_limit(128),
            );
            changed |= edit.changed();
            ComboBox::from_id_salt("Object type")
                .width(88.)
                .selected_text(format!("{:?}", self.filter))
                .show_ui(ui, |ui| {
                    for f in [
                        Filter::All,
                        Filter::Animated,
                        Filter::Rigged,
                        Filter::Physics,
                        Filter::Textured,
                        Filter::Transparent,
                        Filter::Hidden,
                        Filter::Visible,
                    ] {
                        ui.selectable_value(&mut self.filter, f, format!("{f:?}"));
                    }
                });
            if ui
                .button("×")
                .on_hover_text("Clear object filters")
                .clicked()
            {
                self.query.clear();
                self.filter = Filter::All;
                self.collections.root();
                changed = true;
            }
        });
        self.refresh(ed, changed || self.filter != old);
        if !self.query.is_empty() || self.filter != Filter::All || self.collections.filtered() {
            ui.horizontal_wrapped(|ui| {
                let any = self
                    .matches
                    .iter()
                    .any(|&i| ed.state.scene.objects[i].visible);
                if ed.mode == Mode::Object
                    && ui
                        .add_enabled(any, Button::new("Select visible matches"))
                        .on_hover_text(
                            "Select visible objects matching this collection, search and type",
                        )
                        .clicked()
                {
                    ed.state.select_visible(self.matches.iter().copied());
                }
                ui.colored_label(MUTED, format!("{} shown", self.matches.len()));
            });
        }
        &self.matches
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selection_uses_the_press_modifier_even_after_shift_is_released() {
        let pointer = |pressed, modifiers| Event::PointerButton {
            pos: pos2(10., 10.),
            button: PointerButton::Primary,
            pressed,
            modifiers,
        };
        let mut list = List::default();
        for shift in [true, false] {
            let m = if shift {
                Modifiers::SHIFT
            } else {
                Modifiers::NONE
            };
            let events = [
                pointer(true, m),
                pointer(false, Modifiers::NONE),
                Event::ModifiersChanged(Modifiers::NONE),
            ];
            assert_eq!(list.click_shift(&events, false), shift);
            list.click_shift(&events[..1], false);
            assert_eq!(list.click_shift(&events[1..], false), shift);
        }
        list.click_shift(
            &[pointer(true, Modifiers::SHIFT), Event::WindowFocused(false)],
            false,
        );
        assert!(!list.click_shift(&[pointer(false, Modifiers::NONE)], false));
        assert!(list.click_shift(&[], true));
    }
    #[test]
    fn local_view_preserves_indices_for_hidden_rows_and_rebuilds_on_exit() {
        let mut ed = Editor::new(Scene::empty());
        for name in ["Panel A", "Panel B", "Panel C", "Switch"] {
            ed.add(name, Mesh::cube(), false);
        }
        let mut list = List {
            query: "Panel".into(),
            ..Default::default()
        };
        list.refresh(&ed, false);
        assert_eq!(list.matches, [0, 1, 2]);
        ed.state.select_visible([1, 2, 3]);
        ed.enter_local().unwrap();
        list.refresh(&ed, false);
        assert_eq!(list.matches, [1, 2]);
        ed.change(|s| s.scene.objects[1].visible = false);
        list.filter = Filter::Hidden;
        list.refresh(&ed, true);
        assert_eq!(list.matches, [1]);
        list.filter = Filter::Visible;
        list.refresh(&ed, true);
        assert_eq!(list.matches, [2]);
        ed.exit_local();
        list.refresh(&ed, false);
        assert_eq!(list.matches, [0, 2]);
    }
    #[test]
    fn filtering_keeps_scene_indices_across_visibility_changes_and_undo() {
        let mut ed = Editor::new(Scene::empty());
        for name in ["Tile A", "Steel handle", "Tile B"] {
            ed.add(name, Mesh::cube(), false);
        }
        let mut list = List {
            query: "b   tIlE".into(),
            filter: Filter::Visible,
            ..Default::default()
        };
        list.refresh(&ed, false);
        assert_eq!(list.matches, [2]);
        ed.change(|s| s.scene.objects[2].visible = false);
        list.refresh(&ed, false);
        assert!(list.matches.is_empty());
        ed.undo();
        list.refresh(&ed, false);
        assert_eq!(list.matches, [2]);
        list.filter = Filter::Animated;
        list.refresh(&ed, true);
        assert!(list.matches.is_empty());
        ed.key(true);
        list.refresh(&ed, false);
        assert_eq!(list.matches, [2]);
    }
}
