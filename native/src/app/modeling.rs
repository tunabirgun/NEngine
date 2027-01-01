use super::*;
use crate::topology::{Action, Mode as Component, Overlay};

pub(super) struct Bevel {
    width: f32,
    segments: u32,
}
impl Default for Bevel {
    fn default() -> Self {
        Self {
            width: 0.12,
            segments: 3,
        }
    }
}

impl App {
    pub(super) fn assemble_mesh(&mut self, operation: MeshOperation) {
        self.playing = false;
        self.separate_menu = false;
        match self.ed.assemble_mesh(operation) {
            Ok(()) => self.tab = Tab::Object,
            Err(message) => self.ed.status = message,
        }
    }

    pub(super) fn separation_dialog(&mut self, ctx: &Context) {
        let modal = Modal::new(Id::unique("separate mesh")).show(ctx, |ui| {
            ui.set_width(320.);
            ui.heading("Separate mesh");
            let Some(o) = self.ed.state.active() else {
                ui.label("Select a mesh first.");
                if ui.button("Close").clicked() {
                    self.separate_menu = false;
                }
                return;
            };
            ui.label(format!("{} · {} triangles", o.name, o.mesh.triangles.len()));
            ui.weak("Each new object keeps the original origin and motion track.");
            ui.separator();
            let faces = &self.ed.state.components;
            let can_split = self.ed.mode == Mode::Edit
                && faces.mode() == Component::Face
                && !faces.is_empty()
                && faces.len() < o.mesh.triangles.len();
            let selected = ui
                .add_enabled(can_split, Button::new("Selected faces"))
                .on_disabled_hover_text(
                    "In Edit mode select some faces and leave at least one on the original.",
                )
                .clicked();
            ui.weak("Move selected triangles to a new object.");
            ui.add_space(5.);
            let loose = ui.button("By loose parts").clicked();
            ui.weak("Create one object for each disconnected piece.");
            ui.separator();
            if ui.button("Cancel").clicked() {
                self.separate_menu = false;
            } else if selected {
                self.assemble_mesh(MeshOperation::SelectedFaces);
            } else if loose {
                self.assemble_mesh(MeshOperation::LooseParts);
            }
        });
        if modal.should_close() {
            self.separate_menu = false;
        }
    }

    pub(super) fn apply_bevel(&mut self) {
        if self.ed.mode != Mode::Edit || self.ed.state.components.mode() != Component::Edge {
            self.ed.status = "Use Edit mode and select edges to bevel".into();
            return;
        }
        self.ed.component_edit(Action::Bevel {
            width: self.bevel.width,
            segments: self.bevel.segments,
        });
    }

    pub(super) fn modeling(&mut self, ui: &mut Ui) {
        let state = &mut self.ed.state;
        let selection = &mut state.components;
        for (mode, label) in [
            (Component::Vertex, "Vertex  1"),
            (Component::Edge, "Edge  2"),
            (Component::Face, "Face  3"),
        ] {
            if ui
                .selectable_label(selection.mode() == mode, label)
                .clicked()
            {
                selection.set_mode(mode);
            }
        }
        let count = selection.len();
        ui.menu_button(format!("Select  ·  {count}"), |ui| {
            let Some(i) = state.selected else {
                ui.label("Pick a mesh");
                return;
            };
            let mesh = &state.scene.objects[i].mesh;
            if action(ui, "All    A") {
                selection.all(mesh);
            }
            if action(ui, "None    Alt A") {
                selection.clear();
            }
            if action(ui, "Linked    L") {
                selection.linked(mesh);
            }
            if selection.mode() == Component::Face && action(ui, "Coplanar faces") {
                selection.planar(mesh);
            }
            if selection.mode() == Component::Edge && action(ui, "Sharp edges  > 30°") {
                selection.sharp(mesh);
            }
            if action(ui, "Grow") {
                selection.grow(mesh);
            }
            if action(ui, "Shrink") {
                selection.shrink(mesh);
            }
        })
        .response
        .on_hover_text("Shift-click to toggle. Selected parts are visible through the mesh.");
        let mode = selection.mode();
        ui.separator();
        ui.add(
            DragValue::new(&mut self.controls.distance)
                .speed(0.01)
                .range(-1000.0..=1000.0)
                .prefix("Distance  "),
        );
        let mut command = None;
        let mut op = |ui: &mut Ui, label: &str, a: Action, enabled: bool| {
            if ui
                .add_enabled(count > 0 && enabled, Button::new(label))
                .clicked()
            {
                command = Some(a);
            }
        };
        if mode == Component::Face {
            op(
                ui,
                "Extrude  E",
                Action::Extrude(self.controls.distance),
                true,
            );
            ui.add(
                DragValue::new(&mut self.inset)
                    .speed(0.01)
                    .range(0.01..=0.99)
                    .prefix("Fraction  "),
            );
            op(ui, "Inset", Action::Inset(self.inset), true);
        }
        let mut bevel = false;
        if mode == Component::Edge {
            ui.add(
                DragValue::new(&mut self.bevel.width)
                    .range(0.00001..=1000.)
                    .speed(0.005)
                    .prefix("Width  "),
            )
            .on_hover_text("Offset from each selected edge along both faces, in local mesh units.");
            ui.add(
                DragValue::new(&mut self.bevel.segments)
                    .range(1..=8)
                    .prefix("Segments  "),
            )
            .on_hover_text("One creates a flat chamfer. More segments round the profile.");
            bevel = ui
                .add_enabled(count > 0, Button::new("Bevel  Ctrl B"))
                .on_hover_text(
                    "Bevel selected creases on a closed convex mesh. Flat diagonals are skipped.",
                )
                .clicked();
            op(ui, "Flip edge", Action::Flip, count == 1);
            op(ui, "Bridge", Action::Bridge, count == 2);
        }
        if mode != Component::Vertex {
            op(ui, "Split", Action::Split, true);
        }
        op(ui, "Delete  X", Action::Delete, true);
        op(
            ui,
            "Offset normals",
            Action::Offset(self.controls.distance),
            true,
        );
        if bevel {
            self.apply_bevel();
        } else if let Some(a) = command {
            self.ed.component_edit(a);
        }
        if count > 8192 {
            ui.colored_label(GOLD, "Showing first 8,192");
        }
    }
    pub(super) fn draw_components(
        &self,
        painter: &Painter,
        project: impl Fn(Vec3) -> Option<Pos2>,
    ) {
        let Some(o) = self.ed.state.active() else {
            return;
        };
        for item in self.ed.state.components.overlay(&o.mesh).take(8192) {
            match item {
                Overlay::Vertex(p) => {
                    if let Some(pt) = project(p) {
                        painter.circle(pt, 4.5, GOLD, (1.5, INK));
                    }
                }
                Overlay::Edge(edge) => {
                    if let [Some(a), Some(b)] = edge.map(&project) {
                        painter.line_segment([a, b], (5., INK));
                        painter.line_segment([a, b], (3., GOLD));
                    }
                }
                Overlay::Face(tri) => {
                    if let [Some(a), Some(b), Some(c)] = tri.map(&project) {
                        painter.add(Shape::convex_polygon(
                            vec![a, b, c],
                            Color32::from_rgba_unmultiplied(255, 149, 40, 92),
                            (1.5, GOLD),
                        ));
                    }
                }
            }
        }
    }
}
