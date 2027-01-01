use super::*;
use crate::cloth;

fn controls(ui: &mut Ui, s: &mut cloth::Settings) {
    ui.horizontal_wrapped(|ui| {
        ui.add(
            DragValue::new(&mut s.gravity)
                .range(0.0..=100.)
                .speed(0.05)
                .prefix("Gravity "),
        );
        ui.add(
            DragValue::new(&mut s.floor)
                .range(-1e5..=1e5)
                .speed(0.01)
                .prefix("Floor Y "),
        );
    });
    ui.label("Wind (m/s)");
    ui.horizontal_wrapped(|ui| {
        for (i, axis) in ["X ", "Y ", "Z "].iter().enumerate() {
            ui.add(
                DragValue::new(&mut s.wind[i])
                    .range(-50.0..=50.)
                    .speed(0.05)
                    .prefix(*axis),
            );
        }
    });
    for (value, name) in [
        (&mut s.gust, "Gust"),
        (&mut s.damping, "Damping"),
        (&mut s.stretch, "Stretch stiffness"),
        (&mut s.bend, "Bend stiffness"),
    ] {
        ui.add(Slider::new(value, 0.0..=1.).text(name));
    }
    ui.add(
        DragValue::new(&mut s.thickness)
            .range(0.0001..=1.)
            .speed(0.001)
            .prefix("Contact distance ")
            .suffix(" m"),
    );
    ui.horizontal_wrapped(|ui| {
        ui.add(
            DragValue::new(&mut s.substeps)
                .range(1..=16)
                .prefix("Steps "),
        );
        ui.add(
            DragValue::new(&mut s.iterations)
                .range(1..=16)
                .prefix("Iterations "),
        );
    });
}

impl App {
    pub(super) fn cloth_controls(&mut self, ui: &mut Ui) -> bool {
        let Some(o) = self.ed.state.active() else {
            return false;
        };
        let Some(c) = &o.cloth else {
            if o.body.is_disabled() && o.base.is_none() && o.keys.is_empty() {
                let enable=ui.button("Enable cloth").on_hover_text(
                    "Use a subdivided sheet. Selected components become pins. A fabric grid starts pinned along its top edge."
                );
                if enable.clicked() {
                    let mut pins = self
                        .ed
                        .state
                        .components
                        .vertices(&o.mesh)
                        .unwrap_or_default();
                    if pins.is_empty()
                        && o.name.starts_with("Fabric grid")
                        && *o.mesh == cloth::sheet()
                    {
                        pins = cloth::top_edge(&o.mesh);
                    }
                    let before = self.ed.state.clone();
                    if let Err(e) = cloth::attach(self.ed.state.active_mut().unwrap(), pins)
                        .and_then(|_| self.ed.state.scene.validate())
                    {
                        self.ed.state = before;
                        self.ed.status = e;
                    } else {
                        self.ed.record(before, false);
                        self.playing = false;
                    }
                    return true;
                }
                ui.separator();
            }
            return false;
        };
        let mut settings = c.settings;
        let mut pins = c.pins.clone();
        ui.strong(format!("Cloth · {}", o.name));
        let s = &self.ed.state.scene;
        if let Some(fps) = c.fps() {
            ui.label(format!("{} cached frames · {fps} fps", c.frames()));
            if s.fps != fps || s.end != c.frames() {
                ui.colored_label(GOLD, "Timing changed. Bake again to match the timeline.");
            }
        } else {
            ui.label("Rest mesh · ready to bake");
        }
        ui.horizontal_wrapped(|ui| {
            ui.label(format!("{} pins", pins.len()));
            if ui
                .button("Top edge")
                .on_hover_text("Pin the highest row in local Y")
                .clicked()
            {
                pins = Arc::new(cloth::top_edge(o.base.as_ref().unwrap()));
            }
            if ui
                .add_enabled(!pins.is_empty(), Button::new("Free all"))
                .clicked()
            {
                pins = Arc::default();
            }
            if ui
                .add_enabled(
                    !self.ed.state.components.is_empty(),
                    Button::new("Pin selection"),
                )
                .on_hover_text(
                    "Replace pins with the selected vertices, edges or faces in Edit mode",
                )
                .clicked()
                && let Some(ids) = self.ed.state.components.vertices(&o.mesh)
            {
                pins = Arc::new(ids);
            }
        });
        let sheets = s.objects.iter().filter(|o| o.cloth.is_some()).count();
        ui.label(format!(
            "{} · {} frames · {} fps",
            if sheets == 1 {
                "1 sheet".into()
            } else {
                format!("{sheets} sheets")
            },
            s.end,
            s.fps
        ));
        let bake = ui
            .button("Bake cloth")
            .on_hover_text(
                "Simulate all cloth from the rest meshes. Undo restores the previous caches.",
            )
            .clicked();
        let mut reset = false;
        let mut remove = false;
        let mut freeze = false;
        ui.horizontal_wrapped(|ui| {
            reset = ui
                .add_enabled(c.frames() > 0, Button::new("Clear bake"))
                .clicked();
            freeze = ui
                .add_enabled(c.frames() > 0, Button::new("Freeze pose"))
                .clicked();
            remove = ui.button("Remove cloth").clicked();
        });
        ui.weak("Settings and pins clear this bake. Re-bake after moving the mesh or a fixed sphere. Boxes and self-collision are excluded.");
        ui.separator();
        controls(ui, &mut settings);
        if settings != c.settings || pins != c.pins || reset || remove || freeze {
            self.playing = false;
            let before = self.ed.state.clone();
            let o = self.ed.state.active_mut().unwrap();
            if freeze {
                o.bake();
            } else {
                o.mesh = o.base.clone().unwrap();
                if remove {
                    o.bake();
                } else {
                    let c = o.cloth.as_mut().unwrap();
                    c.settings = settings;
                    c.pins = pins;
                    c.clear();
                }
            }
            if let Err(e) = self.ed.state.scene.validate() {
                self.ed.state = before;
                self.ed.status = e;
                return true;
            }
            self.ed
                .record(before, ui.input(|i| i.pointer.primary_down()));
        }
        if bake {
            self.playing = false;
            self.ed.finish();
            match Job::start(&self.ed, self.ctx.clone(), true) {
                Ok(job) => self.baking = Some(job),
                Err(e) => self.ed.status = e,
            }
            self.ctx.request_repaint();
        }
        true
    }
}
