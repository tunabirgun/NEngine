use super::*;
use eframe::egui::{Button, Color32, ComboBox, Context, DragValue, Id, Sense, Ui, vec2};

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Pose,
    Rest,
    Weights,
}

// Keep selection and tools out of the serialized scene and its undo history.
#[derive(Clone, Copy)]
struct Tools {
    bone: usize,
    mode: Mode,
    pole: usize,
    flip: bool,
    plane: [usize; 2],
    radius: f32,
    strength: f32,
    vertex: usize,
}

impl Default for Tools {
    fn default() -> Self {
        Self {
            bone: 1,
            mode: Mode::Pose,
            pole: 0,
            flip: false,
            plane: [0, 1],
            radius: 24.,
            strength: 0.2,
            vertex: 0,
        }
    }
}

fn xyz(ui: &mut Ui, value: &mut Vec3, angle: bool, speed: f32) -> bool {
    let limit = if angle { 1e7 } else { 1e6 };
    ui.horizontal(|ui| {
        let width = ((ui.available_width() - 2. * ui.spacing().item_spacing.x) / 3.).floor();
        let mut changed = false;
        for (i, label) in ["X ", "Y ", "Z "].into_iter().enumerate() {
            changed |= ui
                .add_sized(
                    [width, 25.],
                    DragValue::new(&mut value[i])
                        .prefix(label)
                        .suffix(if angle { "°" } else { "" })
                        .speed(speed)
                        .max_decimals(4)
                        .range(-limit..=limit)
                        .clamp_existing_to_range(false),
                )
                .changed();
        }
        changed
    })
    .inner
}

impl Rig {
    fn tools(&self, ctx: &Context) -> Tools {
        let mut tools = ctx
            .data(|data| data.get_temp::<Tools>(Id::unique("rig-tools")))
            .unwrap_or_default();
        // Undo, rebind and object selection can all change the joint count.
        tools.bone = tools.bone.min(self.len().saturating_sub(1));
        tools
    }

    pub fn selected_bone(&self, ctx: &Context) -> usize {
        self.tools(ctx).bone
    }

    pub fn select_bone(&self, ctx: &Context, index: usize) {
        if index < self.len() {
            let mut tools = self.tools(ctx);
            tools.bone = index;
            ctx.data_mut(|data| data.insert_temp(Id::unique("rig-tools"), tools));
            ctx.request_repaint();
        }
    }

    // Depth-first order keeps siblings and their subtrees together, even
    // when a branch is appended after the original chain was keyed.
    fn hierarchy(&self, count: usize) -> Vec<(usize, usize)> {
        let mut children = vec![Vec::new(); count];
        for (i, bone) in self.bones.iter().take(count).enumerate() {
            if let Some(parent) = bone.parent {
                children[parent].push(i);
            }
        }
        let mut rows = Vec::with_capacity(count);
        let mut stack = vec![(0, 0)];
        while let Some((i, depth)) = stack.pop() {
            rows.push((i, depth));
            stack.extend(children[i].iter().rev().map(|&child| (child, depth + 1)));
        }
        rows
    }

    fn picker(&self, ui: &mut Ui, index: &mut usize, count: usize, parent: bool) -> bool {
        let old = *index;
        let title = if parent {
            format!("Bone {}", old + 1)
        } else {
            format!("Bone {} of {count}", old + 1)
        };
        ComboBox::from_id_salt(("bone-picker", parent))
            .width(ui.available_width().min(150.))
            .height(235.)
            .selected_text(title)
            .show_ui(ui, |ui| {
                ui.set_min_width(185.);
                for (i, depth) in self.hierarchy(count) {
                    let tag = self.bones[i]
                        .parent
                        .map_or_else(|| "Root".to_owned(), |p| format!("parent {}", p + 1));
                    ui.horizontal(|ui| {
                        ui.add_space(6. * depth.min(5) as f32);
                        ui.selectable_value(index, i, format!("Bone {} · {tag}", i + 1));
                    });
                }
            });
        old != *index
    }

    pub fn ui(&mut self, ui: &mut Ui, rest: &Mesh, frame: u32) -> Result<bool, String> {
        if !self.valid_skeleton()
            || self.weights.len() != rest.positions.len()
            || self.weights.is_empty()
        {
            ui.label("Rebind the rig to this mesh to edit bones.");
            return Ok(false);
        }
        let mut tools = self.tools(ui.ctx());
        ui.horizontal_wrapped(|ui| {
            for (mode, label) in [
                (Mode::Pose, "Pose"),
                (Mode::Rest, "Rest"),
                (Mode::Weights, "Weights"),
            ] {
                ui.selectable_value(&mut tools.mode, mode, label);
            }
        });
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().button_padding.x = 4.;
            if ui
                .add_enabled(tools.bone > 0, Button::new("Prev"))
                .clicked()
            {
                tools.bone -= 1;
            }
            self.picker(ui, &mut tools.bone, self.len(), false);
            if ui
                .add_enabled(tools.bone + 1 < self.len(), Button::new("Next"))
                .clicked()
            {
                tools.bone += 1;
            }
        });
        let speed = self.bones[tools.bone].offset.length() * 0.01;
        let changed = match tools.mode {
            Mode::Pose => self.pose_ui(ui, &mut tools, frame, speed),
            Mode::Rest => self.rest_ui(ui, &mut tools, speed)?,
            Mode::Weights => self.weights_ui(ui, rest, &mut tools),
        };
        ui.data_mut(|data| data.insert_temp(Id::unique("rig-tools"), tools));
        Ok(changed)
    }

    fn pose_ui(&mut self, ui: &mut Ui, tools: &mut Tools, frame: u32, speed: f32) -> bool {
        let i = tools.bone;
        let mut pose = self.sample(frame);
        ui.label("Local rotation");
        let mut edited = xyz(ui, &mut pose[i], true, 0.5);
        ui.horizontal_wrapped(|ui| {
            if ui.button("Reset bone").clicked() {
                pose[i] = Vec3::ZERO;
                edited = true;
            }
            if ui.button("Reset pose").clicked() {
                pose = self.rest_pose();
                edited = true;
            }
        });
        if let Some(parent) = self.bones[i].parent {
            ui.collapsing(format!("IK for bones {} and {}", parent + 1, i + 1), |ui| {
                ui.label("Tip in object space");
                let mut target = self.fk(&pose)[i].tail;
                let mut solve = xyz(ui, &mut target, false, speed);
                ui.horizontal_wrapped(|ui| {
                    ui.label("Bend");
                    for (axis, name) in ["X", "Y", "Z"].into_iter().enumerate() {
                        solve |= ui.selectable_value(&mut tools.pole, axis, name).changed();
                    }
                    solve |= ui.checkbox(&mut tools.flip, "Flip").changed();
                });
                if solve && target.is_finite() {
                    let pole = Vec3::AXES[tools.pole] * if tools.flip { -1. } else { 1. };
                    self.solve_ik(&mut pose, i, target, pole);
                    edited = true;
                }
            });
        }
        let keyed = self.keys.contains_key(&frame);
        let mut insert = false;
        let mut remove = false;
        ui.horizontal_wrapped(|ui| {
            ui.label(format!("Frame {frame}"));
            if keyed {
                remove = ui.button("Remove pose key").clicked();
            } else {
                insert = ui.button("Key pose").clicked();
            }
        });
        if !self.keys.is_empty() {
            let count = self.keys.len();
            let noun = if count == 1 { "key" } else { "keys" };
            ui.small(format!("{count} pose {noun}. Edits key this frame."));
        }
        if remove {
            self.key(frame, false);
        } else if insert || edited {
            if insert || !self.keys.is_empty() {
                Arc::make_mut(&mut self.keys).insert(frame, pose);
            } else {
                self.pose = pose;
            }
        }
        edited || insert || remove
    }

    fn rest_ui(&mut self, ui: &mut Ui, tools: &mut Tools, speed: f32) -> Result<bool, String> {
        let i = tools.bone;
        let parent = self.bones[i].parent;
        let leaf = parent.is_some() && !self.bones.iter().any(|b| b.parent == Some(i));
        let (add,remove) = ui.horizontal_wrapped(|ui| {
            let add = ui.add_enabled(self.len() < MAX_BONES, Button::new("Add child"))
                .on_hover_text("Extend this tip. Paint weights or recalculate them to move vertices with the new bone.")
                .on_disabled_hover_text(format!("A rig can have up to {MAX_BONES} bones."))
                .clicked();
            let remove = ui.add_enabled(leaf,Button::new("Remove leaf"))
                .on_hover_text("Transfer weights to the parent and remove this bone from all pose keys.")
                .on_disabled_hover_text("Choose a non-root bone with no children.")
                .clicked();
            (add,remove)
        }).inner;
        if add {
            tools.bone = self.add_child(i)?;
            return Ok(true);
        }
        if remove && let Some(parent) = parent {
            self.remove_leaf(i)?;
            tools.bone = parent;
            return Ok(true);
        }
        let mut changed = false;
        if let Some(mut parent) = parent {
            ui.horizontal_wrapped(|ui| {
                ui.label("Parent")
                    .on_hover_text("Choose an earlier bone. The branch moves to its tip.");
                if self.picker(ui, &mut parent, i, true) {
                    self.bones[i].parent = Some(parent);
                    changed = true;
                }
            });
        } else {
            ui.label("Root position");
            changed |= xyz(ui, &mut self.root, false, speed);
        }
        let mut offset = self.bones[i].offset;
        ui.label("Tip offset from joint");
        if xyz(ui, &mut offset, false, speed) {
            if offset.length() >= 1e-6 {
                self.bones[i].offset = offset;
                changed = true;
            } else {
                ui.label("A bone needs a nonzero length.");
            }
        }
        ui.small("New bones start with no influence. Paint or recalculate in Weights.");
        Ok(changed)
    }

    fn weights_ui(&mut self, ui: &mut Ui, rest: &Mesh, tools: &mut Tools) -> bool {
        if self.len() == 1 {
            ui.label("The root controls every vertex. Add a child in Rest to paint weights.");
            return false;
        }
        ui.horizontal_wrapped(|ui| {
            ui.label("View");
            for (axes, name) in [([0, 1], "XY"), ([0, 2], "XZ"), ([1, 2], "YZ")] {
                ui.selectable_value(&mut tools.plane, axes, name);
            }
        });
        let [x, y] = tools.plane;
        let (rect, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 146.), Sense::click_and_drag());
        let (lo, hi) = bounds(rest);
        let center = (hi + lo) * 0.5;
        let size = hi - lo;
        let scale = ((rect.width() - 16.) / size[x].max(1e-6))
            .min((rect.height() - 16.) / size[y].max(1e-6));
        let project = |p: Vec3| rect.center() + vec2(p[x] - center[x], center[y] - p[y]) * scale;
        let i = tools.bone;
        let mut changed = false;
        if (response.clicked() || response.dragged())
            && let Some(pos) = response
                .interact_pointer_pos()
                .filter(|p| rect.contains(*p))
        {
            for (v, &p) in rest.positions.iter().enumerate() {
                let falloff = 1. - project(p).distance(pos) / tools.radius;
                if falloff > 0. {
                    let weight = (self.weight(v, i) + tools.strength * falloff).clamp(0., 1.);
                    changed |= self.set_weight(v, i, weight);
                }
            }
        }
        tools.vertex = tools.vertex.min(self.weights.len() - 1);
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 3., ui.visuals().extreme_bg_color);
        let cold = Color32::from_rgb(98, 160, 205);
        let hot = Color32::from_rgb(255, 192, 101);
        // Thin the preview only. Brush strokes still visit every vertex.
        for v in (0..self.weights.len()).step_by(self.weights.len().div_ceil(4096)) {
            painter.circle_filled(
                project(rest.positions[v]),
                2.,
                cold.lerp_to_gamma(hot, self.weight(v, i)),
            );
        }
        for (index, joint) in self.fk(&self.rest_pose()).iter().enumerate() {
            painter.line_segment(
                [project(joint.head), project(joint.tail)],
                if index == i {
                    (3., hot)
                } else {
                    (1., Color32::WHITE)
                },
            );
        }
        painter.circle_stroke(
            project(rest.positions[tools.vertex]),
            4.,
            (1., Color32::WHITE),
        );
        if let Some(pos) = response.hover_pos() {
            painter.circle_stroke(pos, tools.radius, (1., Color32::WHITE));
        }
        ui.small("Paint through the mesh. Blue is 0, gold is 1. Use a negative amount to erase.");
        if self.len() > 4 {
            ui.small("Each vertex blends up to four bones.");
        }
        ui.horizontal_wrapped(|ui| {
            ui.add(
                DragValue::new(&mut tools.radius)
                    .range(3.0..=100.)
                    .prefix("Radius ")
                    .suffix(" pt"),
            );
            ui.add(
                DragValue::new(&mut tools.strength)
                    .speed(0.01)
                    .range(-1.0..=1.)
                    .prefix("Amount "),
            );
        });
        ui.horizontal_wrapped(|ui| {
            ui.add(
                DragValue::new(&mut tools.vertex)
                    .range(0..=self.weights.len() - 1)
                    .prefix("Vertex "),
            );
            let mut weight = self.weight(tools.vertex, i);
            if ui
                .add(
                    DragValue::new(&mut weight)
                        .range(0.0..=1.)
                        .speed(0.01)
                        .prefix("Weight "),
                )
                .changed()
            {
                changed |= self.set_weight(tools.vertex, i, weight);
            }
        });
        if ui
            .button("Recalculate all weights")
            .on_hover_text("Replace painted weights using distance to each rest bone")
            .clicked()
        {
            self.reweight(rest);
            changed = true;
        }
        changed
    }
}
