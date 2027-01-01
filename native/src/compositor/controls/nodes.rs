use super::*;
use egui::{ScrollArea, Window, pos2, vec2};

impl Composite {
    pub(super) fn mode_ui(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut changed = false;
        ui.horizontal_wrapped(|ui| {
            if self.has_nodes() {
                ui.toggle_value(&mut panel.canvas.open, "Node editor")
                    .on_hover_text("Open the floating graph while keeping the render visible");
                ui.menu_button("Layers", |ui| {
                    ui.set_max_width(240.);
                    let mut chain = self.clone();
                    match chain.use_layers() {
                        Ok(()) => {
                            if ui.button("Convert to layers").clicked() {
                                *self = chain;
                                *panel = Inspector::default();
                                changed = true;
                                ui.close();
                            }
                        }
                        Err(reason) => {
                            ui.label(reason);
                            ui.weak("Starting over removes all nodes and their settings.");
                            if ui.button("Clear nodes and start empty").clicked() {
                                *self = Composite::default();
                                *panel = Inspector::default();
                                changed = true;
                                ui.close();
                            }
                        }
                    }
                });
            } else {
                panel.canvas = Default::default();
                if ui
                    .button("Use Nodes")
                    .on_hover_text("Connect the current layers in order")
                    .clicked()
                {
                    self.use_nodes();
                    panel.canvas.open = true;
                    panel.error = None;
                    changed = true;
                }
            }
            let replace = if self.layers.is_empty() {
                ui.button("Prism")
                    .on_hover_text("Try a branched grade with glare and tinted edges")
                    .clicked()
            } else {
                ui.menu_button("Prism", |ui| {
                    ui.set_max_width(225.);
                    ui.label(
                        "Replace this composite with a branched grade, glare and tinted edges?",
                    );
                    if ui.button("Apply Prism").clicked() {
                        ui.close();
                        return true;
                    }
                    false
                })
                .inner
                .unwrap_or(false)
            };
            if replace {
                *self = Self::prism();
                *panel = Inspector::default();
                panel.selected = self.graph.as_ref().unwrap().output.saturating_sub(1);
                panel.canvas.open = true;
                changed = true;
            }
        });
        changed
    }

    pub(super) fn node_name(&self, id: usize) -> String {
        if id == 0 {
            "Render".into()
        } else {
            format!("{id}  {}", self.layers[id - 1].effect.name())
        }
    }

    pub(super) fn mix(&self, id: usize) -> bool {
        (1..=self.layers.len()).contains(&id) && matches!(self.layers[id - 1].effect, Effect::Mix)
    }

    // Both socket gestures and compact dropdowns go through the same validator.
    pub(super) fn route(
        &mut self,
        dest: usize,
        port: usize,
        source: usize,
        error: &mut Option<String>,
    ) -> bool {
        let Some(graph) = self.graph.as_ref() else {
            return false;
        };
        let result = if dest == self.layers.len() + 1 {
            if graph.output == source {
                return false;
            }
            self.set_output(source)
        } else {
            if graph.inputs[dest - 1][port] == source {
                return false;
            }
            self.connect(dest, port, source)
        };
        *error = result.err();
        error.is_none()
    }

    fn source(
        &mut self,
        ui: &mut Ui,
        dest: usize,
        port: usize,
        label: &str,
        panel: &mut Inspector,
    ) -> bool {
        let graph = self.graph.as_ref().unwrap();
        let old = if dest > self.layers.len() {
            graph.output
        } else {
            graph.inputs[dest - 1][port]
        };
        let mut source = old;
        ui.horizontal(|ui| {
            ui.label(label);
            ComboBox::from_id_salt(("source", dest, port))
                .width(ui.available_width().clamp(90., 178.))
                .truncate()
                .selected_text(self.node_name(source))
                .show_ui(ui, |ui| {
                    for id in 0..=self.layers.len() {
                        if id != dest {
                            ui.selectable_value(&mut source, id, self.node_name(id));
                        }
                    }
                });
        });
        source != old && self.route(dest, port, source, &mut panel.error)
    }

    fn edit_node(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        if self.layers.is_empty() {
            return false;
        }
        let count = self.layers.len();
        panel.selected = panel.selected.min(count - 1);
        ui.horizontal_wrapped(|ui| {
            ui.label("Edit");
            ComboBox::from_id_salt("edit-node")
                .width(ui.available_width().clamp(90., 178.))
                .truncate()
                .selected_text(self.node_name(panel.selected + 1))
                .show_ui(ui, |ui| {
                    for id in 1..=count {
                        ui.selectable_value(&mut panel.selected, id - 1, self.node_name(id));
                    }
                });
        });
        let id = panel.selected + 1;
        let mut changed = self.source(
            ui,
            id,
            0,
            if self.mix(id) { "Input A" } else { "Input" },
            panel,
        );
        if self.mix(id) {
            changed |= self.source(ui, id, 1, "Input B", panel);
        }
        ui.horizontal_wrapped(|ui| {
            changed |= ui
                .checkbox(&mut self.layers[id - 1].visible, "On")
                .changed();
            if ui
                .add_enabled(
                    self.graph.as_ref().unwrap().output != id,
                    Button::new("Set output"),
                )
                .clicked()
            {
                changed |= self.route(count + 1, 0, id, &mut panel.error);
            }
            changed |= self.delete_button(ui, panel);
        });
        changed | self.parameters(ui, panel)
    }

    fn delete_button(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        if !ui
            .add_enabled(!self.layers.is_empty(), Button::new("Remove"))
            .on_hover_text("Remove this node and reconnect its consumers to its first input")
            .clicked()
        {
            return false;
        }
        panel.error = self.remove_node(panel.selected + 1).err();
        panel.selected = panel.selected.min(self.layers.len().saturating_sub(1));
        panel.error.is_none()
    }

    pub(super) fn nodes_ui(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut changed = false;
        panel.selected = panel.selected.min(self.layers.len().saturating_sub(1));
        if panel.canvas.open {
            let mut open = true;
            let screen = ui.ctx().content_rect();
            let height = (0.36 * screen.height()).clamp(232., 360.);
            let width = (screen.width() - 350.).clamp(360., 860.);
            Window::new("Compositor nodes")
                .open(&mut open)
                .enabled(ui.is_enabled())
                .default_pos(pos2(screen.left()+18.,(screen.bottom()-height-185.).max(screen.top()+64.)))
                .default_size(vec2(width,height))
                .min_size(vec2(340.,190.))
                .show(ui.ctx(),|ui|{
                    ui.horizontal_wrapped(|ui|{
                        changed|=self.add_menu(ui,panel);
                        ui.separator();
                        if !self.layers.is_empty(){
                            ui.menu_button("Adjust", |ui|{
                                ui.set_width(245.);
                                ScrollArea::vertical().max_height(340.).show(ui, |ui|{
                                    changed|=self.edit_node(ui,panel);
                                });
                            });
                        }
                        changed|=self.delete_button(ui,panel);
                        ui.separator();
                        panel.canvas.toolbar(ui);
                    });
                    if let Some(error)=panel.error.clone(){
                        ui.horizontal_wrapped(|ui|{
                            ui.colored_label(ui.visuals().error_fg_color,error);
                            if ui.button("Dismiss").clicked(){panel.error=None;}
                        });
                    }else {
                        ui.small("Drag nodes or the background. Click or drag between sockets to connect.");
                    }
                    changed|=panel.canvas.draw(ui,self,&mut panel.selected,&mut panel.error);
                });
            panel.canvas.open = open;
        }
        changed |= self.source(ui, self.layers.len() + 1, 0, "Output", panel);
        if self.layers.is_empty() {
            ui.weak("Add a node to process the render, or try Prism for a branching example.");
        } else {
            ui.separator();
            changed |= self.edit_node(ui, panel);
        }
        changed
    }
}
