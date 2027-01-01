//! A camera and lights dedicated to isolated editing previews.
use super::*;
pub(super) fn checker(p: &Painter, r: Rect) {
    let light = Color32::from_gray(106);
    let dark = Color32::from_gray(66);
    let tile = p.ctx().load_texture_cached(
        "Alpha preview",
        Id::unique("Alpha preview"),
        ColorImage::new([2, 2], vec![light, dark, dark, light]),
        TextureOptions::NEAREST_REPEAT,
    );
    p.image(
        tile.id(),
        r,
        Rect::from_min_size(Pos2::ZERO, r.size() / 24.),
        Color32::WHITE,
    );
}
pub(super) struct Preview {
    pub renderer: gpu::Renderer,
    pub texture: Option<TextureHandle>,
    pub yaw: f32,
    pub pitch: f32,
}
impl Preview {
    pub fn new(device: &wgpu::Device) -> Self {
        Self {
            renderer: gpu::Renderer::new(device),
            texture: None,
            yaw: 0.45,
            pitch: 0.29,
        }
    }
    pub fn update(
        &mut self,
        ctx: &Context,
        gpu: &RenderState,
        mesh: Mesh,
        smooth: bool,
        [w, h]: [u32; 2],
    ) -> Result<(), String> {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.export_samples = 1;
        scene.camera.yaw = self.yaw;
        scene.camera.pitch = self.pitch;
        scene.camera.fov = 34.;
        scene.background = Vec3::new(0.018, 0.024, 0.033);
        scene.ambient = 0.42;
        scene.sun = Vec3::new(-0.7, 1., 0.8).normalize();
        scene.energy = 3.;
        let (lo, hi) = mesh.positions.iter().fold(
            (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
            |(lo, hi), p| (lo.min(*p), hi.max(*p)),
        );
        scene.camera.frame((lo, hi), 1.);
        if w > h {
            let size = hi - lo;
            let projected =
                size.x * self.pitch.sin().abs() * self.yaw.sin().abs() + size.y + size.z;
            let width = size.x * h as f32 / w as f32;
            let margin =
                (size.z + size.x * self.yaw.sin().abs() + size.y * self.pitch.sin().abs()) * 0.5;
            scene.camera.distance = (projected.max(width) * 0.59
                / (scene.camera.fov.to_radians() * 0.5).tan()
                + margin)
                .clamp(0.05, 4000.);
        }
        let mut object = crate::scene::Object::new("Preview", mesh, smooth);
        object.material.color = Vec3::new(0.24, 0.61, 0.64);
        object.material.roughness = 0.27;
        scene.objects.push(object);
        self.render(ctx, gpu, &scene, [w, h])
    }

    pub fn render(
        &mut self,
        ctx: &Context,
        gpu: &RenderState,
        scene: &Scene,
        [w, h]: [u32; 2],
    ) -> Result<(), String> {
        let bytes = self
            .renderer
            .export_pixels(&gpu.device, &gpu.queue, scene, w, h)?;
        let pixels = ColorImage::from_rgba_unmultiplied([w as usize, h as usize], &bytes);
        if let Some(t) = &mut self.texture {
            t.set(pixels, TextureOptions::LINEAR);
        } else {
            self.texture = Some(ctx.load_texture("Model preview", pixels, TextureOptions::LINEAR));
        }
        Ok(())
    }
}
