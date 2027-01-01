use super::*;
use eframe::egui::{ComboBox, DragValue, Slider, Ui};
use std::sync::{Arc, Weak};

// Weak identity invalidates the cached bounds on mesh replacement or
// Arc::make_mut without keeping the geometry alive across project changes.
fn anchor_points(ui: &Ui, o: &Object) -> (Vec3, Vec3) {
    type Entry = (Weak<crate::mesh::Mesh>, Vec3, Vec3);
    let id = ui.make_persistent_id("joint_bounds");
    let key = Arc::downgrade(&o.mesh);
    let (lo, hi) = if let Some((_, lo, hi)) = ui
        .data(|d| d.get_temp::<Entry>(id))
        .filter(|(old, ..)| old.ptr_eq(&key))
    {
        (lo, hi)
    } else {
        let (lo, hi) = o.mesh.positions.iter().copied().fold(
            (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
            |(lo, hi), v| (lo.min(v), hi.max(v)),
        );
        ui.data_mut(|d| d.insert_temp(id, (key, lo, hi)));
        (lo, hi)
    };
    let start = o.at(1);
    let point = |p: V| {
        (start.position.as_dvec3() + rotation(start) * (p * start.scale.as_dvec3())).as_vec3()
    };
    let mid = (lo.as_dvec3() + hi.as_dvec3()) * 0.5;
    (point(mid), point(mid.with_y(f64::from(hi.y))))
}

fn vector(ui: &mut Ui, label: &str, value: &mut Vec3, limit: f32, speed: f32) {
    ui.label(label);
    ui.horizontal_wrapped(|ui| {
        for (i, axis) in ["X", "Y", "Z"].iter().enumerate() {
            ui.add(
                DragValue::new(&mut value[i])
                    .speed(speed)
                    .range(-limit..=limit)
                    .prefix(format!("{axis} ")),
            );
        }
    });
}
impl Body {
    fn joint_ui(&mut self, ui: &mut Ui, o: &Object) {
        let current = self.joint.map(|j| j.kind);
        let default_hinge = match current {
            Some(kind @ (Kind::HingeX | Kind::HingeY | Kind::HingeZ)) => kind,
            _ => Kind::HingeZ,
        };
        let entries = [
            (None, "Free"),
            (Some(Kind::Ball), "Ball socket"),
            (Some(default_hinge), "Hinge"),
            (Some(Kind::Distance), "Distance"),
        ];
        let mut kind = current;
        ui.horizontal_wrapped(|ui| {
            ui.label("World joint");
            ComboBox::from_id_salt("joint_type")
                .selected_text(entries.iter().find(|(k, _)| *k == current).unwrap().1)
                .show_ui(ui, |ui| {
                    for (k, label) in entries {
                        ui.selectable_value(&mut kind, k, label);
                    }
                });
        });
        let Some(kind) = kind else {
            self.joint = None;
            return;
        };
        let (center, top) = anchor_points(ui, o);
        let joint = self.joint.get_or_insert(Joint { kind, anchor: top });
        if kind == Kind::Distance && joint.kind != kind && joint.anchor == center {
            joint.anchor = top;
        }
        joint.kind = kind;
        if kind == default_hinge {
            ui.horizontal_wrapped(|ui| {
                ui.label("World axis");
                for (axis, label) in [
                    (Kind::HingeX, "X"),
                    (Kind::HingeY, "Y"),
                    (Kind::HingeZ, "Z"),
                ] {
                    ui.selectable_value(&mut joint.kind, axis, label);
                }
            });
        }
        vector(ui, "World anchor (m)", &mut joint.anchor, 1e6, 0.01);
        ui.horizontal_wrapped(|ui| {
            if ui
                .button("Local top")
                .on_hover_text("Use the middle of the mesh bounds’ +Y face at frame 1.")
                .clicked()
            {
                joint.anchor = top;
            }
            if kind != Kind::Distance
                && ui
                    .button("Center")
                    .on_hover_text("Use the collider center at frame 1.")
                    .clicked()
            {
                joint.anchor = center;
            }
            if ui
                .button("Origin")
                .on_hover_text("Use the object origin at frame 1.")
                .clicked()
            {
                joint.anchor = o.at(1).position;
            }
        });
        if kind == Kind::Distance {
            let delta = joint.anchor - center;
            let mut length = delta.length();
            if ui
                .add(
                    DragValue::new(&mut length)
                        .speed(0.01)
                        .range(0.0001..=2e6)
                        .clamp_existing_to_range(false)
                        .prefix("Length ")
                        .suffix(" m"),
                )
                .on_hover_text(
                    "Adjust the world anchor along the line through the frame-1 collider center.",
                )
                .changed()
            {
                joint.anchor = center + delta.try_normalize().unwrap_or(Vec3::Y) * length;
            }
            if length < MIN_HALF as f32 {
                ui.colored_label(
                    ui.visuals().warn_fg_color,
                    "Move the anchor away from the collider center.",
                );
            } else {
                ui.small("Keeps the frame-1 center distance. The body spins freely. Length moves the anchor.");
            }
        } else {
            ui.small("Pins the point at frame 1. Launch and spin contribute only the angular momentum the joint allows.");
        }
    }
    pub fn ui(&mut self, ui: &mut Ui, o: &Object) -> bool {
        let old = *self;
        let labels = [
            (Mode::Disabled, "Off"),
            (Mode::Fixed, "Fixed"),
            (Mode::Animated, "Animated collider"),
            (Mode::Dynamic, "Dynamic"),
        ];
        ComboBox::from_id_salt("body_type")
            .selected_text(
                labels
                    .iter()
                    .find(|(mode, _)| self.mode == *mode)
                    .unwrap()
                    .1,
            )
            .show_ui(ui, |ui| {
                for (mode, label) in labels {
                    ui.selectable_value(&mut self.mode, mode, label);
                }
            });
        if !self.is_disabled() {
            ui.horizontal_wrapped(|ui| {
                ui.label("Collider");
                ui.selectable_value(&mut self.shape, Shape::Box, "Box")
                    .on_hover_text("Use local mesh bounds, rotated with the object.");
                ui.selectable_value(&mut self.shape, Shape::Sphere, "Sphere")
                    .on_hover_text("Enclose the mesh around the center of its bounds.");
            });
            if self.mode == Mode::Animated {
                ui.label("Follows keyed poses and pushes dynamic bodies. Use constant scale and continuous motion.");
            }
            ui.add(Slider::new(&mut self.restitution, 0.0..=1.).text("Bounce"));
            ui.add(Slider::new(&mut self.friction, 0.0..=2.).text("Friction"));
            if self.is_dynamic() {
                self.joint_ui(ui, o);
                ui.horizontal_wrapped(|ui| {
                    ui.add(
                        DragValue::new(&mut self.mass)
                            .range(0.01..=1000.)
                            .speed(0.05)
                            .prefix("Mass ")
                            .suffix(" kg"),
                    );
                    ui.add(
                        DragValue::new(&mut self.gravity)
                            .range(-1000.0..=1000.)
                            .speed(0.05)
                            .prefix("Gravity ")
                            .suffix(" m/s²"),
                    )
                    .on_hover_text("Positive values pull toward negative Y.");
                });
                vector(ui, "Launch velocity (m/s)", &mut self.velocity, 1000., 0.02);
                vector(ui, "World spin (°/s)", &mut self.spin, 3600., 1.);
                ui.horizontal_wrapped(|ui| {
                    ui.checkbox(&mut self.floor, "Floor");
                    ui.add_enabled(
                        self.floor,
                        DragValue::new(&mut self.floor_height)
                            .range(-100000.0..=100000.)
                            .speed(0.02)
                            .prefix("Y "),
                    );
                });
                ui.add(Slider::new(&mut self.substeps,1..=32).text("Substeps")).on_hover_text("Minimum per frame. The fastest body and highest setting determine the shared step rate.");
            }
        }
        old != *self
    }
}
