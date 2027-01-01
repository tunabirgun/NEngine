//! Branches are derived from mesh paths, including implicit parents.
//! Browsing never edits the scene. Bulk actions deliberately include children.
use super::*;
use crate::scene::{in_collection, validate_collection};
use std::collections::BTreeMap;
#[cfg(test)]
mod tests;

#[derive(Default, Clone, Copy)]
struct Counts {
    total: usize,
    visible: usize,
}

struct Branch {
    path: String,
    depth: usize,
    counts: Counts,
}

fn branches<'a>(objects: impl IntoIterator<Item = &'a Object>) -> Vec<Branch> {
    // Order by path components so "Jet engine" cannot split Jet from Jet/Fan.
    let mut tree: BTreeMap<Vec<&str>, Counts> = BTreeMap::new();
    tree.insert(Vec::new(), Counts::default());
    for o in objects {
        let path: Vec<_> = o.collection.split('/').filter(|p| !p.is_empty()).collect();
        for depth in 0..=path.len() {
            let counts = tree.entry(path[..depth].to_vec()).or_default();
            counts.total += 1;
            counts.visible += usize::from(o.visible);
        }
    }
    tree.into_iter()
        .map(|(parts, counts)| Branch {
            path: parts.join("/"),
            depth: parts.len(),
            counts,
        })
        .collect()
}

#[derive(Default)]
pub(super) struct Browser {
    branch: String,
    destination: String,
    tree: Vec<Branch>,
    generation: Option<u64>,
    error: Option<String>,
}

enum Action {
    Select,
    Show(bool),
    Assign,
    Rename,
}

fn title(path: &str) -> &str {
    if path.is_empty() { "Scene root" } else { path }
}
fn members(ed: &Editor) -> impl Iterator<Item = &Object> {
    let scope = ed.local();
    ed.state
        .scene
        .objects
        .iter()
        .enumerate()
        .filter(move |(i, _)| scope.is_none_or(|local| local.contains(i)))
        .map(|(_, object)| object)
}
impl Browser {
    pub(super) fn includes(&self, o: &Object) -> bool {
        in_collection(&o.collection, &self.branch)
    }
    pub(super) fn filtered(&self) -> bool {
        !self.branch.is_empty()
    }
    fn navigate(&mut self, path: String) {
        self.branch = path;
        self.destination.clone_from(&self.branch);
        self.error = None;
    }
    pub(super) fn root(&mut self) {
        self.navigate(String::new());
    }
    fn parent(&mut self) {
        self.navigate(
            self.branch
                .rsplit_once('/')
                .map_or("", |(p, _)| p)
                .to_owned(),
        );
    }
    pub(super) fn reconcile(&mut self, ed: &Editor) {
        // Undo, deletion or a move can remove an implicit parent. Stay as
        // close to the browsed collection as the new scene permits.
        while self.filtered() && !members(ed).any(|o| self.includes(o)) {
            self.parent();
        }
    }

    pub(super) fn breadcrumb(&mut self, ui: &mut Ui) -> bool {
        if !self.filtered() {
            return false;
        }
        let mut changed = false;
        ui.horizontal(|ui| {
            if ui
                .button("Parent")
                .on_hover_text("Browse one level up")
                .clicked()
            {
                self.parent();
                changed = true;
            }
            if ui
                .button("Root")
                .on_hover_text("Browse all objects")
                .clicked()
            {
                self.root();
                changed = true;
            }
            ui.add(Label::new(RichText::new(title(&self.branch)).color(GOLD)).truncate())
                .on_hover_text(title(&self.branch));
        });
        changed
    }

    fn apply(&mut self, ed: &mut Editor, action: Action) {
        let (result, verb) = match action {
            Action::Select => (ed.select_collection(&self.branch), "Selected"),
            Action::Show(visible) => (
                ed.show_collection(&self.branch, visible),
                if visible { "Revealed" } else { "Hid" },
            ),
            Action::Assign => (ed.assign_collection(&self.destination), "Assigned"),
            Action::Rename => (ed.move_collection(&self.branch, &self.destination), "Moved"),
        };
        match result {
            Ok(n) => {
                self.error = None;
                if matches!(action, Action::Assign | Action::Rename) {
                    self.navigate(self.destination.clone());
                }
                let unit = if n == 1 { "object" } else { "objects" };
                let leaf = title(&self.branch).rsplit('/').next().unwrap_or_default();
                ed.status = format!("{verb} {n} {unit} · {leaf}");
            }
            Err(e) => {
                self.error = Some(e.clone());
                ed.status = e;
            }
        }
    }

    fn hierarchy(&mut self, ui: &mut Ui, ed: &Editor) -> Counts {
        if self.generation != Some(ed.generation) {
            self.tree = branches(members(ed));
            self.generation = Some(ed.generation);
        }
        let mut choose = None;
        let height = (ui.ctx().content_rect().height() * 0.25).clamp(65., 195.);
        ScrollArea::vertical()
            .id_salt("collection-branches")
            .max_height(height)
            .min_scrolled_height(25.)
            .show_rows(ui, 25., self.tree.len(), |ui, range| {
                for i in range {
                    let item = &self.tree[i];
                    ui.push_id(i, |ui| {
                        ui.horizontal(|ui| {
                            if item.depth > 0 {
                                ui.add_space(11. * item.depth as f32);
                            }
                            let name = title(&item.path).rsplit('/').next().unwrap_or_default();
                            let label = RichText::new(name).color(if item.path == self.branch {
                                GOLD
                            } else if item.counts.visible == 0 {
                                MUTED
                            } else {
                                Color32::WHITE
                            });
                            let row = ui
                                .add_sized(
                                    [(ui.available_width() - 80.).max(60.), 25.],
                                    Button::selectable(item.path == self.branch, label).truncate(),
                                )
                                .on_hover_text(title(&item.path));
                            if row.clicked() {
                                choose = Some(item.path.clone());
                            }
                            ui.weak(format!("{} / {}", item.counts.visible, item.counts.total))
                                .on_hover_text(
                                    "Visible / total objects, including child collections",
                                );
                        })
                    });
                }
            });
        if let Some(path) = choose {
            self.navigate(path);
        }
        self.tree
            .iter()
            .find(|item| item.path == self.branch)
            .map_or_else(Counts::default, |item| item.counts)
    }

    fn popup(&mut self, ui: &mut Ui, ed: &mut Editor) {
        ui.horizontal(|ui| {
            ui.strong("Collections");
            if ui
                .add_enabled(self.filtered(), Button::new("Parent"))
                .clicked()
            {
                self.parent();
            }
            if ui.button("Root").clicked() {
                self.root();
            }
        });
        let counts = self.hierarchy(ui, ed);
        ui.separator();
        ui.add(Label::new(RichText::new(title(&self.branch)).color(GOLD)).truncate())
            .on_hover_text(title(&self.branch));
        if ed.local().is_some() {
            ui.weak("Only local members · Visibility changes affect renders");
        } else {
            ui.weak("Includes children · Ignores search and type filters");
        }
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(counts.visible > 0, Button::new("Select visible"))
                .clicked()
            {
                self.apply(ed, Action::Select);
            }
            if ui
                .add_enabled(counts.visible < counts.total, Button::new("Show all"))
                .clicked()
            {
                self.apply(ed, Action::Show(true));
            }
            if ui
                .add_enabled(counts.visible > 0, Button::new("Hide all"))
                .clicked()
            {
                self.apply(ed, Action::Show(false));
            }
        });
        ui.separator();
        let n = ed.state.selection().len();
        ui.strong("Destination");
        ui.weak("Choose above or type a path. Leave empty for root.");
        if ui
            .add(
                TextEdit::singleline(&mut self.destination)
                    .hint_text("Engine/Rotor")
                    .desired_width(f32::INFINITY)
                    .char_limit(8 * 64 + 7),
            )
            .changed()
        {
            self.error = None;
        }
        let problem = validate_collection(&self.destination).err();
        ui.horizontal_wrapped(|ui| {
            let label = if self.destination.is_empty() {
                format!("Move {n} to root")
            } else {
                format!("Assign selected ({n})")
            };
            if ui
                .add_enabled(n > 0 && problem.is_none(), Button::new(label))
                .on_hover_text("Move the visible selection, including objects outside this filter.")
                .on_disabled_hover_text("Select visible objects and enter a valid destination.")
                .clicked()
            {
                self.apply(ed, Action::Assign);
            }
            let can_rename = ed.local().is_none()
                && self.filtered()
                && !self.destination.is_empty()
                && self.destination != self.branch
                && problem.is_none();
            if ui
                .add_enabled(can_rename, Button::new("Rename branch"))
                .on_hover_text("Move this entire collection and its children to a new path.")
                .on_disabled_hover_text(if ed.local().is_some() {
                    "Exit Local View before renaming a branch that may contain other objects."
                } else {
                    "Browse a collection, then type a new destination path."
                })
                .clicked()
            {
                self.apply(ed, Action::Rename);
            }
        });
        if let Some(message) = self.error.as_ref().or(problem.as_ref()) {
            ui.colored_label(GOLD, message);
        }
    }

    pub(super) fn button(&mut self, ui: &mut Ui, ed: &mut Editor, playing: &mut bool) -> bool {
        let previous = self.branch.clone();
        let enabled = ui.is_enabled();
        let button = ui
            .selectable_label(self.filtered(), "Collections")
            .on_hover_text("Browse nested collections or organize the selection");
        let width = (ui.ctx().content_rect().width() - 52.).clamp(235., 350.);
        let popup = Popup::from_toggle_button_response(&button)
            .align(RectAlign::BOTTOM_END)
            .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
            .width(width)
            .show(|ui| {
                if !enabled {
                    ui.close();
                    return;
                }
                *playing = false;
                ui.set_width(width);
                let h = (ui.ctx().content_rect().height() - 108.).max(125.);
                ScrollArea::vertical()
                    .id_salt("collections-panel")
                    .max_height(h)
                    .show(ui, |ui| self.popup(ui, ed));
            });
        if popup.is_some() {
            ui.input_mut(|i| {
                i.events
                    .retain(|e| !matches!(e, Event::Key { pressed: true, .. } | Event::Text(_)))
            });
        }
        if popup.is_none_or(|r| r.response.should_close()) {
            self.destination.clone_from(&self.branch);
            self.error = None;
        }
        previous != self.branch
    }
}
