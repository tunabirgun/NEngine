use super::*;
use eframe::egui::{Color32, DragValue, Sense, Ui, vec2};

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
    pub fn ui(&mut self, ui: &mut Ui, rest: &Mesh, frame: u32) -> bool {
        if !self.valid_skeleton()
            || self.weights.len() != rest.positions.len()
            || self.weights.is_empty()
        {
            ui.label("Rebind the rig to this mesh to edit bones.");
            return false;
        }
        let id = ui.make_persistent_id("rig-tools");
        let mut tools = ui
            .data(|data| data.get_temp::<Tools>(id))
            .unwrap_or_default();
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
            ui.label("Bone");
            for i in 0..BONES {
                ui.selectable_value(&mut tools.bone, i, (i + 1).to_string());
            }
        });
        let i = tools.bone;
        let speed = self.bones[i].offset.length() * 0.01;
        let changed = match tools.mode {
            Mode::Pose => self.pose_ui(ui, &mut tools, frame, speed),
            Mode::Rest => self.rest_ui(ui, i, speed),
            Mode::Weights => self.weights_ui(ui, rest, &mut tools),
        };
        ui.data_mut(|data| data.insert_temp(id, tools));
        changed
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
                pose = REST;
                edited = true;
            }
        });
        if let Some(parent) = self.bones[i].parent {
            ui.collapsing(format!("IK for bones {} and {}", parent + 1, i + 1), |ui| {
                ui.label("Tip in object space");
                let mut target = self.fk(pose)[i].tail;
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

    fn rest_ui(&mut self, ui: &mut Ui, i: usize, speed: f32) -> bool {
        let mut changed = false;
        if i == 0 {
            ui.label("Root position");
            changed |= xyz(ui, &mut self.root, false, speed);
        } else {
            ui.horizontal_wrapped(|ui| {
                ui.label("Parent");
                for p in 0..i {
                    changed |= ui
                        .selectable_value(&mut self.bones[i].parent, Some(p), (p + 1).to_string())
                        .changed();
                }
            });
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
        ui.small("Rest edits preserve weights. Recalculate in Weights to fit the new joints.");
        changed
    }

    fn weights_ui(&mut self, ui: &mut Ui, rest: &Mesh, tools: &mut Tools) -> bool {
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
                    let weight = (self.weights[v][i] + tools.strength * falloff).clamp(0., 1.);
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
                cold.lerp_to_gamma(hot, self.weights[v][i]),
            );
        }
        for (index, joint) in self.fk(REST).iter().enumerate() {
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
            let mut weight = self.weights[tools.vertex][i];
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

    pub(super) fn set_weight(&mut self, vertex: usize, bone: usize, value: f32) -> bool {
        let mut row = self.weights[vertex];
        if value == row[bone] {
            return false;
        }
        row[bone] = 0.;
        let other = row.iter().sum::<f32>();
        // Redistribute proportionally, or evenly if the bone had full control.
        row = if other > 0. {
            row.map(|w| (w / other) * (1. - value))
        } else {
            [(1. - value) / (BONES - 1) as f32; BONES]
        };
        row[bone] = value;
        Arc::make_mut(&mut self.weights)[vertex] = row;
        true
    }
}

#[cfg(test)]
#[test]
fn inspector_fits_without_editing_idle_rigs() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind(&mesh).unwrap();
    let before = serde_json::to_string(&rig).unwrap();
    let ctx = eframe::egui::Context::default();
    for width in [250., 380.] {
        for mode in [Mode::Pose, Mode::Rest, Mode::Weights] {
            ctx.run_ui(Default::default(), |ui| {
                ui.set_width(width);
                ui.spacing_mut().button_padding = vec2(8., 5.);
                ui.spacing_mut().item_spacing = vec2(7., 6.);
                let id = ui.make_persistent_id("rig-tools");
                ui.data_mut(|data| {
                    data.insert_temp(
                        id,
                        Tools {
                            mode,
                            ..Tools::default()
                        },
                    )
                });
                assert!(!rig.ui(ui, &mesh, 1));
                assert!(ui.min_rect().width() <= width + 1.);
            })
            .drop_without_applying_deltas();
        }
    }
    assert_eq!(serde_json::to_string(&rig).unwrap(), before);
}
