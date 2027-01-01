use crate::{
    files,
    mesh::Mesh,
    scene::{Hit, Object, Texture},
};
use eframe::egui::{
    self, Color32, ColorImage, PointerButton, Pos2, Rect, Sense, Slider, Stroke, TextureHandle,
    TextureOptions, Ui,
};
use glam::Vec2;
#[cfg(test)]
use glam::Vec3;
use std::sync::{Arc, Weak};

mod brush;
#[cfg(test)]
mod tests;

const MAP_BUDGET: usize = 128 * 1024 * 1024;
const WIRE_LIMIT: usize = 2048;

// Follow event order even when the entire drag arrived before the next draw.
pub fn stroke_events(events: &[egui::Event], rect: Rect, mut active: bool) -> Vec<(Pos2, bool)> {
    let mut points = Vec::new();
    for event in events {
        match *event {
            egui::Event::PointerButton {
                button: PointerButton::Primary,
                pos,
                pressed,
                modifiers,
            } => {
                if pressed {
                    active = rect.contains(pos) && !modifiers.alt;
                }
                if active && rect.contains(pos) {
                    points.push((pos, pressed));
                }
                if !pressed {
                    active = false;
                }
            }
            egui::Event::PointerMoved(pos) if active && rect.contains(pos) => {
                points.push((pos, false))
            }
            egui::Event::PointerGone => active = false,
            _ => {}
        }
    }
    points
}

pub struct Painter {
    brush: brush::Brush,
    source: Weak<Texture>,
    preview: Option<TextureHandle>,
    scene_bytes: usize,
    resolution: u32,
    wire: bool,
    edit_uv: bool,
    draft: Option<Vec<Vec2>>,
    vertex: Option<usize>,
    canvas_drag: bool,
}

impl Default for Painter {
    fn default() -> Self {
        Self {
            brush: Default::default(),
            source: Weak::new(),
            preview: None,
            scene_bytes: 0,
            resolution: 512,
            wire: true,
            edit_uv: false,
            draft: None,
            vertex: None,
            canvas_drag: false,
        }
    }
}

fn blank(mesh: &Mesh, side: u32, used: usize) -> Result<Texture, String> {
    if !matches!(side, 256 | 512 | 1024 | 2048)
        || used.saturating_add((side * side * 4) as usize) > MAP_BUDGET
    {
        return Err(
            "Image maps can use up to 128 MiB. Choose a smaller canvas or remove another map."
                .into(),
        );
    }
    mesh.validate()?;
    let mut map = Texture {
        finish: None,
        width: side,
        height: side,
        rgba: vec![255; (side * side * 4) as usize],
        uv: Vec::new(),
    };
    map.project_default(mesh);
    map.validate(mesh.positions.len())?;
    Ok(map)
}

// The viewport uses RGB only. Leave the source alpha channel untouched for export.
fn preview(map: &Texture) -> ColorImage {
    let step = map.width.max(map.height).div_ceil(768);
    let w = map.width.div_ceil(step);
    let h = map.height.div_ceil(step);
    let mut pixels = Vec::with_capacity((w * h) as usize);
    for y in 0..h {
        for x in 0..w {
            let i = ((y * step * map.width + x * step) * 4) as usize;
            pixels.push(Color32::from_rgb(
                map.rgba[i],
                map.rgba[i + 1],
                map.rgba[i + 2],
            ));
        }
    }
    ColorImage::new([w as usize, h as usize], pixels)
}

fn export(map: &Texture, status: &mut String) {
    let Some(mut path) = rfd::FileDialog::new()
        .add_filter("PNG image", &["png"])
        .set_file_name("Texture.png")
        .save_file()
    else {
        return;
    };
    if path.extension().is_none() {
        path.set_extension("png");
    }
    if files::extension(&path) != "png" {
        *status = "Choose a .png filename".into();
        return;
    }
    *status = match files::png(&path, &map.rgba, map.width, map.height, false) {
        Ok(()) => "Exported texture PNG".into(),
        Err(_) if path.exists() => "That file already exists. Choose a new PNG filename.".into(),
        Err(e) => e,
    };
}

impl Painter {
    pub fn set_scene_bytes(&mut self, bytes: usize) {
        self.scene_bytes = bytes;
    }

    pub fn end_stroke(&mut self) {
        self.brush.finish();
        self.canvas_drag = false;
    }

    pub fn dab(&mut self, object: &mut Object, hit: Hit) -> bool {
        if self.edit_uv {
            return false;
        }
        let Some((uv, face)) = brush::hit_uv(object, hit) else {
            self.end_stroke();
            return false;
        };
        let Some(map) = object.texture.as_mut() else {
            return false;
        };
        if map.finish_only() || map.validate(object.mesh.positions.len()).is_err() {
            self.end_stroke();
            return false;
        }
        self.brush.stroke(map, uv, Some((hit.index, face)))
    }

    pub fn ui(&mut self, ui: &mut Ui, object: &mut Object, status: &mut String) -> bool {
        if object.texture.as_ref().is_none_or(|t| t.finish_only()) {
            if object.texture.is_none() {
                self.draft = None;
                self.preview = None;
                self.edit_uv = false;
                self.end_stroke();
            }
            ui.strong("New texture");
            ui.horizontal_wrapped(|ui| {
                for n in [256, 512, 1024, 2048] {
                    ui.selectable_value(&mut self.resolution, n, n.to_string());
                }
            });
            if ui.button("Create white canvas").clicked() {
                let used = self
                    .scene_bytes
                    .saturating_sub(object.texture.as_ref().map_or(0, |m| m.rgba.len()));
                match blank(&object.mesh, self.resolution, used) {
                    Ok(mut map) => {
                        if let Some(source) = &object.texture {
                            map.inherit_mapping(source);
                        }
                        object.texture = Some(Arc::new(map));
                        self.edit_uv = false;
                        *status = "Created white canvas".into();
                        return true;
                    }
                    Err(e) => *status = e,
                }
            }
            ui.label("The material’s base color tints the texture. Overlapping UVs share paint.");
        }
        let Some(map) = object.texture.as_mut() else {
            return false;
        };
        if self.source.as_ptr() != Arc::as_ptr(map) {
            self.draft = None;
            self.vertex = None;
            if let Err(e) = map.validate(object.mesh.positions.len()) {
                ui.label(e);
                self.end_stroke();
                return false;
            }
        } else if map.uv.len() != object.mesh.positions.len() {
            ui.label("The texture needs one UV per mesh vertex.");
            self.end_stroke();
            return false;
        }
        if map.finish_only() {
            self.edit_uv = true;
        }
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(
                    self.draft.is_none() && !map.finish_only(),
                    egui::Button::selectable(!self.edit_uv, "Paint"),
                )
                .clicked()
            {
                self.edit_uv = false;
            }
            ui.selectable_value(&mut self.edit_uv, true, "Edit UVs");
            if !self.edit_uv {
                ui.checkbox(&mut self.wire, "Wire");
            }
        });
        let mut changed = false;
        if self.edit_uv {
            self.end_stroke();
            ui.label("Drag a vertex or drag empty space to move all UVs.");
        } else {
            ui.horizontal_wrapped(|ui| {
                ui.color_edit_button_srgb(&mut self.brush.color)
                    .on_hover_text("Brush color");
                ui.label("Right-click to sample");
            });
            ui.scope(|ui| {
                ui.spacing_mut().slider_width = (ui.available_width() - 124.).clamp(65., 165.);
                ui.add(
                    Slider::new(&mut self.brush.radius, 1.0..=128.)
                        .integer()
                        .suffix(" px")
                        .text("Radius"),
                );
                ui.add(Slider::new(&mut self.brush.strength, 0.01..=1.).text("Strength"));
            });
        }
        changed |= self.canvas(ui, map, &object.mesh);
        if self.edit_uv {
            changed |= self.uv_tools(ui, map, &object.mesh, status);
        }
        ui.horizontal_wrapped(|ui| {
            ui.label(format!("{} × {}", map.width, map.height));
            if ui.button("Export PNG…").clicked() {
                export(map, status);
            }
        });
        changed
    }

    fn canvas(&mut self, ui: &mut Ui, map: &mut Arc<Texture>, mesh: &Mesh) -> bool {
        let size = egui::vec2(map.width as f32, map.height as f32);
        let scale = ui.available_width().clamp(1., 440.) / size.x.max(size.y);
        let (bounds, response) = ui.allocate_exact_size(
            (size * scale).max(egui::vec2(24., 24.)),
            Sense::click_and_drag(),
        );
        let rect = Rect::from_center_size(bounds.center(), size * scale);
        let to_uv = |pos: Pos2| {
            let p = (pos - rect.min) / rect.size();
            Vec2::new(p.x, p.y)
        };
        let to_pos = |uv: Vec2| rect.min + rect.size() * egui::vec2(uv.x, uv.y);
        let pointer = response
            .interact_pointer_pos()
            .or_else(|| response.hover_pos())
            .filter(|&p| rect.contains(p) && ui.clip_rect().contains(p));
        let mut changed = false;
        if self.edit_uv {
            if response.drag_started_by(PointerButton::Primary)
                && let Some(start) = ui.input(|i| i.pointer.press_origin())
            {
                self.vertex = self
                    .draft
                    .as_ref()
                    .unwrap_or(&map.uv)
                    .iter()
                    .enumerate()
                    .filter_map(|(i, &uv)| {
                        let d = to_pos(uv).distance_sq(start);
                        (d <= 100.).then_some((i, d))
                    })
                    .min_by(|a, b| a.1.total_cmp(&b.1))
                    .map(|p| p.0);
            }
            if response.dragged_by(PointerButton::Primary)
                && let Some(pos) = pointer
            {
                let uv = self.draft.get_or_insert_with(|| map.uv.clone());
                if let Some(p) = self.vertex.and_then(|i| uv.get_mut(i)) {
                    *p = to_uv(pos);
                } else {
                    let d = response.drag_delta() / rect.size();
                    for p in uv {
                        *p += Vec2::new(d.x, d.y);
                    }
                }
            }
        } else if let Some(pos) = pointer
            && response.secondary_clicked()
        {
            let uv = to_uv(pos);
            let x = ((uv.x * size.x) as u32).min(map.width - 1);
            let y = ((uv.y * size.y) as u32).min(map.height - 1);
            let i = ((y * map.width + x) * 4) as usize;
            self.brush.color.copy_from_slice(&map.rgba[i..i + 3]);
        } else if response.hovered() || response.is_pointer_button_down_on() || self.canvas_drag {
            let clipped = rect.intersect(ui.clip_rect());
            for (pos, pressed) in ui.input(|i| stroke_events(&i.events, clipped, self.canvas_drag))
            {
                if pressed {
                    self.brush.finish();
                }
                self.canvas_drag = true;
                changed |= self.brush.stroke(map, to_uv(pos), None);
            }
            if self.canvas_drag && !ui.input(|i| i.pointer.primary_down()) {
                self.end_stroke();
            }
        }
        if !ui.is_rect_visible(bounds) {
            if self.source.as_ptr() != Arc::as_ptr(map) {
                self.source = Arc::downgrade(map);
                self.preview = None;
            }
            return changed;
        }
        if self.preview.is_none() || self.source.as_ptr() != Arc::as_ptr(map) {
            let image = preview(map);
            if let Some(handle) = &mut self.preview {
                handle.set(image, TextureOptions::LINEAR);
            } else {
                self.preview = Some(ui.ctx().load_texture(
                    "Color map",
                    image,
                    TextureOptions::LINEAR,
                ));
            }
            self.source = Arc::downgrade(map);
        }
        let painter = ui.painter_at(bounds);
        if let Some(handle) = &self.preview {
            painter.image(
                handle.id(),
                rect,
                Rect::from_min_max(Pos2::ZERO, egui::pos2(1., 1.)),
                Color32::WHITE,
            );
        }
        if self.edit_uv || self.wire {
            let uv = self.draft.as_ref().unwrap_or(&map.uv);
            let stride = mesh.triangles.len().div_ceil(WIRE_LIMIT).max(1);
            for tri in mesh.triangles.iter().step_by(stride) {
                let [Some(a), Some(b), Some(c)] = tri.map(|i| uv.get(i as usize).copied()) else {
                    continue;
                };
                if [a, b, c]
                    .iter()
                    .any(|p| !p.is_finite() || p.abs().max_element() > 1000.)
                {
                    continue;
                }
                let [a, b, c] = [a, b, c].map(to_pos);
                for edge in [[a, b], [b, c], [c, a]] {
                    painter.line_segment(edge, Stroke::new(1.7, Color32::from_black_alpha(128)));
                    painter
                        .line_segment(edge, Stroke::new(0.85, ui.visuals().selection.stroke.color));
                }
            }
            if self.edit_uv {
                for &p in uv.iter().step_by(uv.len().div_ceil(WIRE_LIMIT).max(1)) {
                    let pos = to_pos(p);
                    if rect.contains(pos) {
                        painter.circle(
                            pos,
                            3.,
                            ui.visuals().selection.stroke.color,
                            Stroke::new(1., Color32::BLACK),
                        );
                    }
                }
            }
            if stride > 1 {
                ui.small("Wire preview shows a sample of faces.");
            }
        }
        if !self.edit_uv
            && let Some(pos) = response.hover_pos().filter(|&p| rect.contains(p))
        {
            let r = (self.brush.radius * scale).max(1.);
            painter.circle_stroke(pos, r, Stroke::new(2.5, Color32::BLACK));
            painter.circle_stroke(pos, r, Stroke::new(1., Color32::WHITE));
        }
        changed
    }

    fn uv_tools(
        &mut self,
        ui: &mut Ui,
        map: &mut Arc<Texture>,
        mesh: &Mesh,
        status: &mut String,
    ) -> bool {
        ui.horizontal_wrapped(|ui| {
            ui.label("Project");
            for (label, u, v) in [("XY", 0, 1), ("XZ", 0, 2), ("ZY", 2, 1)] {
                if ui.button(label).clicked() {
                    let mut projected = Texture {
                        finish: None,
                        width: 0,
                        height: 0,
                        rgba: vec![],
                        uv: vec![],
                    };
                    projected.project(mesh, u, v);
                    self.draft = Some(projected.uv);
                }
            }
        });
        ui.horizontal_wrapped(|ui| {
            for (label, factor) in [
                ("Flip U", Vec2::new(-1., 1.)),
                ("Flip V", Vec2::new(1., -1.)),
                ("Rotate 90°", Vec2::ZERO),
                ("Scale ½", Vec2::splat(0.5)),
                ("Scale 2×", Vec2::splat(2.)),
            ] {
                if ui.button(label).clicked() {
                    let uv = self.draft.get_or_insert_with(|| map.uv.clone());
                    for p in uv {
                        let d = *p - 0.5;
                        *p = if factor == Vec2::ZERO {
                            Vec2::new(-d.y, d.x)
                        } else {
                            d * factor
                        } + 0.5;
                    }
                }
            }
        });
        ui.add_enabled_ui(self.draft.is_some(), |ui| {
            ui.horizontal_wrapped(|ui| {
                if ui.button("Apply UVs").clicked() {
                    return self.apply_uv(map, status);
                } else if ui.button("Discard").clicked() {
                    self.draft = None;
                }
                false
            })
            .inner
        })
        .inner
    }

    fn apply_uv(&mut self, map: &mut Arc<Texture>, status: &mut String) -> bool {
        let Some(uv) = self.draft.take() else {
            return false;
        };
        if uv == map.uv {
            return false;
        }
        if uv.len() != map.uv.len() || uv.iter().any(|p| !p.is_finite()) {
            *status = "Invalid UV coordinates. Changes discarded.".into();
            return false;
        }
        Arc::make_mut(map).uv = uv;
        *status = "Applied UV changes".into();
        true
    }
}
