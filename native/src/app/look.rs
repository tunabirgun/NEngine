//! Isolated live material comparison. Project geometry and maps stay shared.
//! Only Restore changes the selected object.
use super::*;
use crate::{
    environment::{Environment, presets},
    scene::{Material, Object, Texture},
};
use std::sync::{Arc, Weak, mpsc};

#[cfg(test)]
mod tests;

const SIZE: [u32; 2] = [320, 200];

#[derive(Default)]
struct Lighting {
    worlds: [Option<Environment>; 2],
    pending: Option<(usize, mpsc::Receiver<Environment>)>,
}

impl Lighting {
    // One background prefilter at a time. Changing the choice while loading
    // never shows the old lighting under the new name.
    fn get(&mut self, ctx: &Context, coast: bool) -> Result<Option<Environment>, String> {
        let index = usize::from(coast);
        if let Some((i, rx)) = self.pending.take() {
            match rx.try_recv() {
                Ok(env) => self.worlds[i] = Some(env),
                Err(mpsc::TryRecvError::Empty) => self.pending = Some((i, rx)),
                Err(mpsc::TryRecvError::Disconnected) => {
                    return Err("Preview lighting stopped".into());
                }
            }
        }
        if let Some(env) = &self.worlds[index] {
            return Ok(Some(env.clone()));
        }
        if self.pending.is_none() {
            let ctx = ctx.clone();
            let (tx, rx) = mpsc::sync_channel(1);
            std::thread::Builder::new()
                .name("Preview lighting".into())
                .spawn(move || {
                    let mut env = Environment::new(if coast {
                        presets::coast()
                    } else {
                        presets::studio()
                    });
                    env.visible = coast;
                    env.prepare();
                    let _ = tx.send(env);
                    ctx.request_repaint();
                })
                .map_err(|e| e.to_string())?;
            self.pending = Some((index, rx));
        }
        ctx.request_repaint_after(Duration::from_millis(90));
        Ok(None)
    }
}

struct Pin {
    material: Material,
    mesh: Weak<Mesh>,
}

impl Pin {
    fn new(o: &Object) -> Self {
        Self {
            material: o.material,
            mesh: Arc::downgrade(&o.mesh),
        }
    }
    fn matches(&self, o: &Object) -> bool {
        self.mesh.as_ptr() == Arc::as_ptr(&o.mesh)
    }
    fn restore(&self, o: &mut Object) -> bool {
        if !self.matches(o) || self.material == o.material {
            return false;
        }
        o.material = self.material;
        true
    }
}

// Object-space texture coordinates are unchanged. Normalize only the
// preview transform and glass absorption length, keeping their ratio.
struct Model {
    mesh: Weak<Mesh>,
    rotation: Vec3,
    scale: Vec3,
    transform: Transform,
    factor: f32,
}

impl Model {
    fn new(o: &Object) -> Self {
        let mut transform = Transform {
            position: Vec3::ZERO,
            ..o.transform
        };
        let matrix = transform.matrix();
        let point = |&p: &Vec3| matrix.transform_point3(p);
        let (lo, hi) = o.mesh.positions.iter().map(point).fold(
            (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
            |(lo, hi), p| (lo.min(p), hi.max(p)),
        );
        let center = (lo + hi) * 0.5;
        let radius = o
            .mesh
            .positions
            .iter()
            .map(point)
            .map(|p| p.distance_squared(center))
            .fold(0., f32::max)
            .sqrt();
        let factor = 1. / radius.max(1e-9);
        transform.scale *= factor;
        transform.position = -center * factor;
        Self {
            mesh: Arc::downgrade(&o.mesh),
            rotation: o.transform.rotation,
            scale: o.transform.scale,
            transform,
            factor,
        }
    }
    fn matches(&self, o: &Object) -> bool {
        self.mesh.as_ptr() == Arc::as_ptr(&o.mesh)
            && self.rotation == o.transform.rotation
            && self.scale == o.transform.scale
    }
    fn scene(
        &self,
        o: &Object,
        mut material: Material,
        env: Environment,
        yaw: f32,
        pitch: f32,
    ) -> Scene {
        let mut sample = Object::new("Surface", Mesh::default(), o.smooth);
        sample.mesh = o.mesh.clone();
        sample.texture = o.texture.clone();
        sample.vertex_colors = o.vertex_colors.clone();
        sample.transform = self.transform;
        if let Some(glass) = &mut material.glass {
            glass.distance *= self.factor;
        }
        sample.material = material;
        sample.cast_shadow = false;
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.camera.target = Vec3::ZERO;
        scene.camera.fov = 32.;
        scene.camera.pitch = pitch;
        scene.camera.yaw = yaw;
        scene.camera.distance = 1.12 / (scene.camera.fov.to_radians() * 0.5).sin();
        scene.background = Vec3::new(0.029, 0.036, 0.048);
        scene.soft_highlights = true;
        scene.energy = 0.;
        scene.environment = Some(env);
        scene.objects.push(sample);
        scene
    }
}

struct Inputs {
    texture: Option<Weak<Texture>>,
    colors: Option<Weak<Vec<glam::Vec4>>>,
    smooth: bool,
    coast: bool,
    yaw: f32,
    pitch: f32,
}

impl Inputs {
    fn new(o: &Object, coast: bool, yaw: f32, pitch: f32) -> Self {
        Self {
            texture: o.texture.as_ref().map(Arc::downgrade),
            colors: o.vertex_colors.as_ref().map(Arc::downgrade),
            smooth: o.smooth,
            coast,
            yaw,
            pitch,
        }
    }
    fn matches(&self, next: &Self) -> bool {
        self.texture.as_ref().map(Weak::as_ptr) == next.texture.as_ref().map(Weak::as_ptr)
            && self.colors.as_ref().map(Weak::as_ptr) == next.colors.as_ref().map(Weak::as_ptr)
            && self.smooth == next.smooth
            && self.coast == next.coast
            && self.yaw == next.yaw
            && self.pitch == next.pitch
    }
}

struct Studio {
    view: preview::Preview,
    sphere: Object,
    model: Option<Model>,
    inputs: Option<Inputs>,
    live: Option<Material>,
    original: Option<Material>,
    before: Option<TextureHandle>,
}

impl Studio {
    fn new(gpu: &RenderState) -> Self {
        Self {
            view: preview::Preview::new(&gpu.device),
            sphere: Object::new("Sphere", Mesh::sphere(), true),
            model: None,
            inputs: None,
            live: None,
            original: None,
            before: None,
        }
    }
    fn refresh(
        &mut self,
        ctx: &Context,
        gpu: &RenderState,
        o: &Object,
        look: &Look,
        env: Environment,
    ) -> Result<(), String> {
        let source = if look.sphere { &self.sphere } else { o };
        let inputs = Inputs::new(source, look.coast, self.view.yaw, self.view.pitch);
        if self.model.as_ref().is_none_or(|m| !m.matches(source)) {
            self.model = Some(Model::new(source));
            self.inputs = None;
        }
        if self.inputs.as_ref().is_none_or(|i| !i.matches(&inputs)) {
            self.inputs = Some(inputs);
            self.live = None;
            self.original = None;
        }
        let model = self.model.as_ref().unwrap();
        if self.live != Some(o.material) {
            let scene = model.scene(
                source,
                o.material,
                env.clone(),
                self.view.yaw,
                self.view.pitch,
            );
            self.view.render(ctx, gpu, &scene, SIZE)?;
            self.live = Some(o.material);
        }
        if look.compare
            && let Some(pin) = &look.pin
            && pin.material != o.material
            && self.original != Some(pin.material)
        {
            let scene = model.scene(source, pin.material, env, self.view.yaw, self.view.pitch);
            // One renderer, two independent small egui textures. Swapping
            // avoids mutating the live texture while updating the pin.
            std::mem::swap(&mut self.view.texture, &mut self.before);
            let result = self.view.render(ctx, gpu, &scene, SIZE);
            std::mem::swap(&mut self.view.texture, &mut self.before);
            result?;
            self.original = Some(pin.material);
        }
        Ok(())
    }

    fn draw(&self, p: &Painter, rect: Rect, look: &Look, material: Material) {
        let uv = Rect::from_min_max(Pos2::ZERO, pos2(1., 1.));
        let Some(live) = &self.view.texture else {
            return;
        };
        p.image(live.id(), rect, uv, Color32::WHITE);
        if look.compare
            && let Some(pin) = &look.pin
        {
            let x = rect.left() + rect.width() * look.wipe;
            let left = Rect::from_min_max(rect.min, pos2(x, rect.bottom()));
            if pin.material != material
                && let Some(before) = &self.before
            {
                p.with_clip_rect(left)
                    .image(before.id(), rect, uv, Color32::WHITE);
            }
            p.vline(x, rect.y_range(), (1.5, GOLD));
            for (caption, pos, align, visible) in [
                (
                    "Pinned",
                    rect.left_top() + vec2(6., 5.),
                    Align2::LEFT_TOP,
                    left.width() > 55.,
                ),
                (
                    "Live",
                    rect.right_top() + vec2(-6., 5.),
                    Align2::RIGHT_TOP,
                    rect.right() - x > 39.,
                ),
            ] {
                if visible {
                    let text =
                        p.layout_no_wrap(caption.into(), FontId::proportional(12.), Color32::WHITE);
                    let r = align.anchor_size(pos, text.size());
                    p.rect_filled(r.expand(3.), 3., Color32::from_black_alpha(180));
                    p.galley(r.min, text, Color32::WHITE);
                }
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Look {
    active: Option<usize>,
    expanded: bool,
    sphere: bool,
    coast: bool,
    pin: Option<Pin>,
    compare: bool,
    wipe: f32,
    lighting: Lighting,
    studio: Option<Box<Studio>>,
}

impl Look {
    fn clear_pin(&mut self) {
        self.pin = None;
        self.compare = false;
        if let Some(studio) = &mut self.studio {
            studio.before = None;
            studio.original = None;
        }
    }
    pub(super) fn selection(&mut self, selected: Option<usize>) {
        if self.active != selected {
            self.active = selected;
            self.clear_pin();
            if selected.is_none() {
                self.studio = None;
            } else if let Some(studio) = &mut self.studio {
                studio.inputs = None;
                studio.view.texture = None;
            }
        }
    }

    fn comparison(&mut self, ui: &mut Ui, o: &mut Object) -> bool {
        let mut changed = false;
        if let Some(pin) = &self.pin {
            let clear = ui
                .horizontal_wrapped(|ui| {
                    ui.toggle_value(&mut self.compare, "Compare");
                    if ui
                        .add_enabled(pin.material != o.material, Button::new("Restore"))
                        .on_hover_text("Restore material only. Keep maps, vertex colors and smoothing.")
                        .clicked()
                    {
                        changed = pin.restore(o);
                    }
                    ui.button("Unpin").clicked()
                })
                .inner;
            if clear {
                self.clear_pin();
            }
            if self.compare {
                ui.add(Slider::new(&mut self.wipe, 0.0..=1.).show_value(false).text("Wipe"));
            }
        } else if ui
            .button("Pin original")
            .on_hover_text("Both sides use current maps, vertex colors and smoothing. Changing the mesh or selection clears the pin.")
            .clicked()
        {
            self.pin = Some(Pin::new(o));
            self.compare = true;
            self.wipe = 0.5;
            ui.ctx().request_repaint();
        }
        changed
    }

    pub(super) fn ui(&mut self, ui: &mut Ui, gpu: &RenderState, o: &mut Object) -> bool {
        if self.pin.as_ref().is_some_and(|p| !p.matches(o)) {
            self.clear_pin();
        }
        ui.toggle_value(&mut self.expanded, "Material preview")
            .on_hover_text("Inspect the active material under independent lighting");
        if !self.expanded {
            self.studio = None;
            return false;
        }
        ui.horizontal_wrapped(|ui| {
            ui.selectable_value(&mut self.sphere, false, "Object");
            ui.selectable_value(&mut self.sphere, true, "Sphere")
                .on_hover_text("Smooth material sample without image maps or vertex colors");
            ui.separator();
            ui.selectable_value(&mut self.coast, false, "Studio");
            ui.selectable_value(&mut self.coast, true, "Coast");
        });
        // Reserve room for pin, comparison and wipe on short inspectors.
        // Letterbox the sample instead of distorting the selected mesh.
        let w = ui.available_width();
        let h = (ui.clip_rect().height() - 138.).max(110.).min(w / 1.6);
        let (rect, response) = ui.allocate_exact_size(vec2(w, h), Sense::click_and_drag());
        let p = ui.painter_at(rect);
        p.rect_filled(rect, 4., INK);
        let changed = self.comparison(ui, o);
        if self.sphere {
            ui.weak("Material only · Maps and vertex colors omitted");
        }
        if ui.is_rect_visible(rect) {
            let result = self.preview(ui, gpu, o, &response, &p);
            if let Err(e) = result {
                ui.colored_label(GOLD, e);
            }
        }
        response.on_hover_text("Drag to orbit · Double-click to reset view");
        ui.separator();
        changed
    }
    fn preview(
        &mut self,
        ui: &mut Ui,
        gpu: &RenderState,
        o: &Object,
        response: &Response,
        p: &Painter,
    ) -> Result<(), String> {
        let Some(env) = self.lighting.get(ui.ctx(), self.coast)? else {
            p.text(
                response.rect.center(),
                Align2::CENTER_CENTER,
                "Preparing light…",
                FontId::proportional(13.),
                MUTED,
            );
            return Ok(());
        };
        let mut studio = self
            .studio
            .take()
            .unwrap_or_else(|| Box::new(Studio::new(gpu)));
        if response.double_clicked() {
            studio.view.yaw = 0.45;
            studio.view.pitch = 0.29;
        } else if response.dragged() {
            studio.view.yaw -= response.drag_delta().x * 0.015;
            studio.view.pitch =
                (studio.view.pitch + response.drag_delta().y * 0.015).clamp(-1.52, 1.52);
        }
        let result = studio.refresh(ui.ctx(), gpu, o, self, env);
        if result.is_ok() {
            let rect = response.rect;
            let size = vec2(rect.height() * 1.6, rect.height());
            studio.draw(
                p,
                Rect::from_center_size(rect.center(), size),
                self,
                o.material,
            );
        }
        self.studio = Some(studio);
        result
    }
}
