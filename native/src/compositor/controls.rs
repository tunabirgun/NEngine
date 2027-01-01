use super::*;
use crate::mesh::Mesh;
use eframe::egui::{self, Button, ComboBox, DragValue, Slider, Ui};
use std::ops::RangeInclusive;

mod canvas;
mod nodes;
#[cfg(test)]
mod tests;

#[derive(Clone, Default)]
struct Inspector {
    selected: usize,
    error: Option<String>,
    canvas: canvas::Canvas,
}

impl Inspector {
    fn pick_image(&mut self) -> Option<Arc<Texture>> {
        let path = rfd::FileDialog::new()
            .set_title("Embed image overlay")
            .add_filter("PNG or JPEG", &["png", "jpg", "jpeg"])
            .pick_file()?;
        // An overlay has no mesh UVs. Reuse the bounded decoder and base64 storage.
        match Texture::load(&path, &Mesh::default()) {
            Ok(image) => {
                self.error = None;
                Some(Arc::new(image))
            }
            Err(error) => {
                self.error = Some(error);
                None
            }
        }
    }
}

impl Composite {
    pub fn ui(&mut self, ui: &mut Ui) -> bool {
        let id = ui.make_persistent_id("composite-inspector");
        let mut panel = ui
            .ctx()
            .data(|d| d.get_temp::<Inspector>(id))
            .unwrap_or_default();
        let mut changed = false;
        ui.horizontal_wrapped(|ui| {
            ui.strong("Compositor");
            changed |= ui.checkbox(&mut self.bypass, "Bypass").changed();
        });
        changed |= self.mode_ui(ui, &mut panel);
        changed |= self.add_menu(ui, &mut panel);
        if self.has_nodes() {
            changed |= self.nodes_ui(ui, &mut panel);
        } else {
            changed |= self.layers_ui(ui, &mut panel);
        }
        if let Some(error) = &panel.error {
            ui.colored_label(ui.visuals().error_fg_color, error);
            if ui.button("Dismiss").clicked() {
                panel.error = None;
            }
        }
        ui.ctx().data_mut(|d| d.insert_temp(id, panel));
        if changed {
            ui.ctx().request_repaint();
        }
        changed
    }

    fn add_menu(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut next = None;
        let nodes = self.has_nodes();
        ui.horizontal_wrapped(|ui| {
            ui.add_enabled_ui(self.layers.len() < MAX_LAYERS, |ui| {
                ui.menu_button(if nodes { "Add node" } else { "Add layer" }, |ui| {
                    let mut effects = vec![
                        Effect::Grade {
                            lift: [0.; 3],
                            gamma: [1.; 3],
                            gain: [1.; 3],
                            contrast: 1.,
                            saturation: 1.,
                        },
                        Effect::Selective {
                            hue: 30.,
                            width: 40.,
                            shift: 0.,
                            saturation: 1.,
                            exposure: 0.,
                        },
                        Effect::Fill {
                            color: [245, 162, 76],
                        },
                        Effect::Grain {
                            amount: 0.06,
                            size: 1.,
                            chroma: 0.2,
                            seed: 0,
                        },
                        Effect::Aberration {
                            spread: 2.,
                            radial: 1.,
                        },
                    ];
                    if nodes {
                        effects.extend([
                            Effect::Mix,
                            Effect::Blur { radius: 4. },
                            Effect::Glare {
                                radius: 12.,
                                threshold: 0.72,
                                strength: 0.5,
                            },
                            Effect::Edges { strength: 1. },
                        ]);
                    }
                    for effect in effects {
                        if ui.button(effect.name()).clicked() {
                            next = Some(effect);
                            ui.close();
                        }
                    }
                    if ui
                        .add_enabled(self.overlay().is_none(), Button::new("Image overlay…"))
                        .on_disabled_hover_text("Select the image layer to replace its image.")
                        .clicked()
                    {
                        ui.close();
                        if let Some(image) = panel.pick_image() {
                            next = Some(Effect::Image {
                                image,
                                center: [0.5; 2],
                                scale: 1.,
                                angle: 0.,
                            });
                        }
                    }
                });
            });
            ui.label(format!("{} / {MAX_LAYERS}", self.layers.len()));
        });
        let Some(effect) = next else { return false };
        if nodes {
            match self.add_node(effect) {
                Ok(id) => panel.selected = id - 1,
                Err(e) => {
                    panel.error = Some(e);
                    return false;
                }
            }
        } else {
            panel.selected = self.layers.len();
            self.layers.push(Layer::new(effect));
        }
        panel.error = None;
        true
    }

    fn layers_ui(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut changed = false;
        let count = self.layers.len();
        panel.selected = panel.selected.min(count.saturating_sub(1));
        if count > 0 {
            ui.label("Applied from top to bottom");
            for (i, layer) in self.layers.iter_mut().enumerate() {
                ui.horizontal(|ui| {
                    changed |= ui
                        .checkbox(&mut layer.visible, "On")
                        .on_hover_text("Enable layer")
                        .changed();
                    let label = format!(
                        "{}  {}   {:.0}%",
                        i + 1,
                        layer.effect.name(),
                        layer.opacity * 100.
                    );
                    ui.selectable_value(&mut panel.selected, i, label);
                });
            }
            ui.horizontal_wrapped(|ui| {
                let i = panel.selected;
                let earlier = ui.add_enabled(i > 0, Button::new("Earlier")).clicked();
                let later = ui
                    .add_enabled(i + 1 < count, Button::new("Later"))
                    .clicked();
                let remove = ui.button("Remove").clicked();
                if earlier {
                    self.layers.swap(i, i - 1);
                    panel.selected -= 1;
                    changed = true;
                } else if later {
                    self.layers.swap(i, i + 1);
                    panel.selected += 1;
                    changed = true;
                } else if remove {
                    self.layers.remove(i);
                    panel.selected = i.min(self.layers.len().saturating_sub(1));
                    changed = true;
                }
            });
            changed |= self.parameters(ui, panel);
        }
        changed
    }

    fn parameters(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let Some(layer) = self.layers.get_mut(panel.selected) else {
            return false;
        };
        ui.separator();
        ui.push_id(("layer", panel.selected, layer.effect.name()), |ui| {
            ui.spacing_mut().slider_width = (ui.available_width() - 137.).max(68.);
            layer.controls(ui, panel)
        })
        .inner
    }
}

fn slider(ui: &mut Ui, name: &str, value: &mut f32, range: RangeInclusive<f32>) -> bool {
    ui.add(
        Slider::new(value, range)
            .text(name)
            .clamping(egui::SliderClamping::Edits),
    )
    .changed()
}

fn channels(ui: &mut Ui, label: &str, data: &mut [f32; 3], range: RangeInclusive<f32>) -> bool {
    ui.label(label);
    let mut changed = false;
    ui.horizontal(|ui| {
        let width = ((ui.available_width() - 2. * ui.spacing().item_spacing.x) / 3.).floor();
        for (value, prefix) in data.iter_mut().zip(["R ", "G ", "B "]) {
            changed |= ui
                .add_sized(
                    [width, 25.],
                    DragValue::new(value)
                        .prefix(prefix)
                        .range(range.clone())
                        .speed(0.005)
                        .max_decimals(3),
                )
                .changed();
        }
    });
    changed
}

impl Layer {
    fn controls(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut changed = slider(ui, "Opacity", &mut self.opacity, 0.0..=1.);
        ComboBox::from_label("Blend")
            .selected_text(format!("{:?}", self.blend))
            .show_ui(ui, |ui| {
                for mode in [
                    Blend::Normal,
                    Blend::Multiply,
                    Blend::Screen,
                    Blend::Overlay,
                    Blend::Add,
                    Blend::Difference,
                ] {
                    changed |= ui
                        .selectable_value(&mut self.blend, mode, format!("{mode:?}"))
                        .changed();
                }
            });
        ComboBox::from_label("Mask")
            .selected_text(format!("{:?}", self.mask))
            .show_ui(ui, |ui| {
                for mask in [
                    Mask::All,
                    Mask::Luma,
                    Mask::Radial,
                    Mask::Horizontal,
                    Mask::Vertical,
                ] {
                    changed |= ui
                        .selectable_value(&mut self.mask, mask, format!("{mask:?}"))
                        .changed();
                }
            });
        if self.mask != Mask::All {
            changed |= ui.checkbox(&mut self.invert, "Invert mask").changed();
            changed |= slider(ui, "Threshold", &mut self.threshold, 0.0..=1.);
            changed |= slider(ui, "Feather", &mut self.feather, 0.001..=1.);
        }
        ui.strong(self.effect.name());
        changed |= self.effect.controls(ui, panel);
        changed
    }
}

impl Effect {
    fn name(&self) -> &'static str {
        match self {
            Self::Grade { .. } => "Color grade",
            Self::Selective { .. } => "Selective color",
            Self::Fill { .. } => "Color fill",
            Self::Grain { .. } => "Film grain",
            Self::Aberration { .. } => "Chromatic shift",
            Self::Image { .. } => "Image overlay",
            Self::Mix => "Mix",
            Self::Blur { .. } => "Blur",
            Self::Glare { .. } => "Glare",
            Self::Edges { .. } => "Edges",
        }
    }

    fn controls(&mut self, ui: &mut Ui, panel: &mut Inspector) -> bool {
        let mut changed = false;
        match self {
            Self::Mix => {
                ui.small("Opacity blends B into A. Masks follow input A.");
            }
            Self::Blur { radius } => changed |= slider(ui, "Radius (px)", radius, 0.0..=32.),
            Self::Glare {
                radius,
                threshold,
                strength,
            } => {
                changed |= slider(ui, "Radius (px)", radius, 0.0..=32.);
                changed |= slider(ui, "Highlights", threshold, 0.0..=1.);
                changed |= slider(ui, "Strength", strength, 0.0..=4.);
            }
            Self::Edges { strength } => changed |= slider(ui, "Strength", strength, 0.0..=4.),
            Self::Grade {
                lift,
                gamma,
                gain,
                contrast,
                saturation,
            } => {
                changed |= slider(ui, "Contrast", contrast, 0.0..=3.);
                changed |= slider(ui, "Saturation", saturation, 0.0..=3.);
                changed |= channels(ui, "Lift", lift, -1.0..=1.);
                changed |= channels(ui, "Gamma", gamma, 0.1..=4.);
                changed |= channels(ui, "Gain", gain, 0.0..=4.);
            }
            Self::Selective {
                hue,
                width,
                shift,
                saturation,
                exposure,
            } => {
                ui.horizontal(|ui| {
                    let mut rgb = egui::ecolor::rgb_from_hsv((*hue / 360., 1., 1.))
                        .map(|v| (v * 255.).round() as u8);
                    if ui.color_edit_button_srgb(&mut rgb).changed() {
                        *hue =
                            egui::ecolor::hsv_from_rgb(rgb.map(|v| f32::from(v) / 255.)).0 * 360.;
                        changed = true;
                    }
                    ui.label("Target hue");
                });
                changed |= slider(ui, "Hue (°)", hue, 0.0..=360.);
                changed |= slider(ui, "Range (°)", width, 1.0..=180.);
                changed |= slider(ui, "Shift (°)", shift, -180.0..=180.);
                changed |= slider(ui, "Saturation", saturation, 0.0..=3.);
                changed |= slider(ui, "Stops", exposure, -3.0..=3.);
            }
            Self::Fill { color } => changed |= ui.color_edit_button_srgb(color).changed(),
            Self::Grain {
                amount,
                size,
                chroma,
                seed,
            } => {
                changed |= slider(ui, "Amount", amount, 0.0..=0.5);
                changed |= slider(ui, "Size (px)", size, 1.0..=12.);
                changed |= slider(ui, "Chroma", chroma, 0.0..=1.);
                changed |= ui.add(DragValue::new(seed).prefix("Seed ")).changed();
            }
            Self::Aberration { spread, radial } => {
                changed |= slider(ui, "Shift (px)", spread, -32.0..=32.);
                changed |= slider(ui, "Radial", radial, 0.0..=1.);
            }
            Self::Image {
                image,
                scale,
                center,
                angle,
            } => {
                ui.horizontal_wrapped(|ui| {
                    ui.label(format!("{} × {}", image.width, image.height));
                    if ui.button("Replace…").clicked()
                        && let Some(next) = panel.pick_image()
                    {
                        *image = next;
                        changed = true;
                    }
                });
                changed |= slider(ui, "Scale", scale, 0.01..=5.);
                changed |= slider(ui, "Center X", &mut center[0], 0.0..=1.);
                changed |= slider(ui, "Center Y", &mut center[1], 0.0..=1.);
                changed |= slider(ui, "Angle (°)", angle, -180.0..=180.);
            }
        }
        changed
    }
}
