//! Optional per-object linear RGBA streams let instances share geometry
//! while carrying different colors.
use super::*;

pub(super) struct Stream {
    source: Weak<Vec<Vec4>>,
    pub buffer: wgpu::Buffer,
    pub used: bool,
    pub transparent: bool,
}

impl Stream {
    pub fn new(device: &wgpu::Device, colors: &Arc<Vec<Vec4>>) -> Self {
        Self {
            source: Arc::downgrade(colors),
            buffer: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Linear vertex colors"),
                contents: bytemuck::cast_slice(colors),
                usage: wgpu::BufferUsages::VERTEX,
            }),
            used: false,
            transparent: colors.iter().any(|c| c.w < 1.),
        }
    }
    pub fn retain(&mut self) -> bool {
        std::mem::take(&mut self.used) && self.source.strong_count() > 0
    }
}

// Auto layouts are private to a pipeline. Explicit, identical layouts let all
// variants share the same frame, lights and image bindings across pass changes.
pub(super) fn layout(device: &wgpu::Device, glossy: bool, textured: bool) -> wgpu::PipelineLayout {
    use wgpu::{BindingType as Ty, ShaderStages as Stage, TextureViewDimension as Dim};
    let group = |entries: &[wgpu::BindGroupLayoutEntry]| {
        device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Surface inputs"),
            entries,
        })
    };
    let binding = |binding, ty| wgpu::BindGroupLayoutEntry {
        binding,
        visibility: Stage::FRAGMENT,
        ty,
        count: None,
    };
    let uniform = Ty::Buffer {
        ty: wgpu::BufferBindingType::Uniform,
        has_dynamic_offset: false,
        min_binding_size: None,
    };
    let frame = wgpu::BindGroupLayoutEntry {
        visibility: Stage::VERTEX_FRAGMENT,
        ..binding(0, uniform)
    };
    let depth = |dimension| Ty::Texture {
        sample_type: wgpu::TextureSampleType::Depth,
        view_dimension: dimension,
        multisampled: false,
    };
    let image = Ty::Texture {
        sample_type: wgpu::TextureSampleType::Float { filterable: true },
        view_dimension: Dim::D2,
        multisampled: false,
    };
    let sampler = Ty::Sampler(wgpu::SamplerBindingType::Filtering);
    let globals = if glossy {
        group(&[
            frame,
            binding(3, image),
            binding(4, sampler),
            binding(13, image),
            binding(14, sampler),
        ])
    } else {
        group(&[
            frame,
            binding(1, depth(Dim::D2)),
            binding(2, Ty::Sampler(wgpu::SamplerBindingType::Comparison)),
            binding(6, depth(Dim::D2Array)),
            binding(7, uniform),
            binding(17, image),
            binding(13, image),
            binding(14, sampler),
        ])
    };
    let map = textured.then(|| group(&[binding(0, image), binding(1, sampler), binding(2, image)]));
    let groups = [Some(&globals), map.as_ref()];
    device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("Surface pipeline"),
        bind_group_layouts: &groups[..1 + usize::from(textured)],
        immediate_size: 0,
    })
}

#[derive(Default)]
pub(super) struct Pipelines {
    shader: Option<wgpu::ShaderModule>,
    variants: HashMap<(Pass, bool), wgpu::RenderPipeline>,
}

impl Pipelines {
    pub fn get(
        &mut self,
        device: &wgpu::Device,
        pass: Pass,
        textured: bool,
    ) -> &wgpu::RenderPipeline {
        self.variants.entry((pass, textured)).or_insert_with(|| {
            let shader = self.shader.get_or_insert_with(|| studio_shader(device));
            let i = usize::from(textured);
            let vertex = ["project_color", "project_color_textured"][i];
            let fragment = match pass {
                Pass::Surface => ["shade_color", "shade_color_textured"],
                Pass::Mask => ["mask_color", "mask_color_textured"],
                Pass::Blended => ["blend_color", "blend_color_textured"],
                Pass::Reflection => ["reflect_color", "reflect_color_textured"],
                Pass::Wire | Pass::Shadow | Pass::Local(_) => unreachable!(),
            }[i];
            pipeline(device, shader, vertex, Some((fragment, HDR)))
        })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use glam::Vec2;

    pub fn check_colors(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut s = Scene::empty();
        s.ambient = 0.;
        s.energy = 0.;
        s.background = Vec3::ZERO;
        s.grid = false;
        s.camera.target = Vec3::ZERO;
        s.camera.yaw = 0.;
        s.camera.pitch = 0.;
        s.camera.distance = 4.;
        let render =
            |r: &mut Renderer, s: &Scene| r.export_pixels(device, queue, s, 97, 65).unwrap();
        let center = |r: &mut Renderer, s: &Scene| render(r, s).as_chunks::<4>().0[97 * 32 + 48];
        let mut front = Object::new("Gradient", Mesh::plane(), false);
        front.transform.rotation.x = 90.;
        front.material.color = Vec3::ONE;
        front.material.emission = 1.;
        front.material.roughness = 0.2;
        let mut wall = front.clone();
        wall.transform.position.z = -1.;
        wall.vertex_colors = Some(Arc::new(vec![Vec3::Z.extend(1.); 4]));
        let red = Vec3::X.extend(1.);
        let green = Vec3::Y.extend(1.);
        front.vertex_colors = Some(Arc::new(vec![red, green, green, red]));
        s.objects = vec![wall, front];
        let pixels = render(renderer, &s);
        let line = &pixels.as_chunks::<4>().0[97 * 32..];
        assert!(line[24][0] > 220 && line[24][1] < 110);
        assert!(line[72][1] > 220 && line[72][0] < 110);
        assert!(
            line[48][0].abs_diff(188) <= 2 && line[48][1].abs_diff(188) <= 2 && line[48][2] == 0
        );
        assert_eq!(renderer.geometry.len(), 1);
        assert_eq!(renderer.colors.len(), 2);
        s.objects.reverse();
        assert_eq!(render(renderer, &s), pixels);

        // Change the stream on an already rendered object. The color cache
        // must also invalidate its coverage classification and depth policy.
        let c = Arc::make_mut(s.objects[0].vertex_colors.as_mut().unwrap());
        *c = vec![red, Vec3::X.extend(0.), Vec3::X.extend(0.), red];
        let p = center(renderer, &s);
        assert!(
            p[0].abs_diff(188) <= 2 && p[1] == 0 && p[2].abs_diff(188) <= 2,
            "{p:?}"
        );
        s.objects[0].transform.position.z = -2.;
        assert_eq!(center(renderer, &s), [0, 0, 255, 255]);
        s.objects[0].transform.position.z = 0.;
        s.objects[0].material.alpha_cutoff = Some(0.5);
        let pixels = render(renderer, &s);
        let line = &pixels.as_chunks::<4>().0[97 * 32..];
        // Probe away from the silhouette of the more distant plane.
        assert_eq!(line[32], [255, 0, 0, 255]);
        assert_eq!(line[64], [0, 0, 255, 255]);

        // Factor × vertex × texture alpha is 0.5 × 0.5 × 128/255.
        let card = &mut s.objects[0];
        card.vertex_colors = Some(Arc::new(vec![Vec3::X.extend(0.5); 4]));
        card.material.opacity = 0.5;
        card.material.use_texture_alpha = true;
        card.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255, 255, 255, 128],
            uv: vec![Vec2::ZERO; 4],
            finish: None,
        }));
        card.material.alpha_cutoff = Some(0.126);
        assert_eq!(center(renderer, &s), [0, 0, 255, 255]);
        s.objects[0].material.alpha_cutoff = Some(0.125);
        assert_eq!(center(renderer, &s), [255, 0, 0, 255]);
        s.objects[0].material.alpha_cutoff = None;
        let p = center(renderer, &s);
        assert!(
            p[0].abs_diff(99) <= 1 && p[1] == 0 && p[2].abs_diff(240) <= 1,
            "{p:?}"
        );
        s.objects[0].material.use_texture_alpha = false;
        s.objects[0].material.opacity = 1.;
        s.objects[0].vertex_colors = Some(Arc::new(vec![green; 4]));
        s.reflections = true;
        s.export_samples = 4;
        assert_eq!(center(renderer, &s), [0, 255, 0, 255]);
        assert!(renderer.targets.as_ref().unwrap().transparency.is_none());
        s.objects.clear();
        assert_eq!(center(renderer, &s), [0, 0, 0, 255]);
        assert!(renderer.colors.is_empty());
    }
}
