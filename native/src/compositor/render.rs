use super::*;
use bytemuck::{Pod, Zeroable};
use eframe::wgpu::{self, TextureUsages as Usage};
use std::sync::Weak;

const DISPLAY: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Packed {
    // Effect, blend, mask and exclusive end of the pass (on its first layer).
    code: [u32; 4],
    mask: [f32; 4],
    a: [f32; 4],
    b: [f32; 4],
    c: [f32; 4],
}

impl From<&Layer> for Packed {
    fn from(layer: &Layer) -> Self {
        let mut p = Self::zeroed();
        p.code[1] = layer.blend as u32;
        p.code[2] = layer.mask as u32;
        p.mask = [
            layer.opacity,
            layer.threshold,
            layer.feather,
            f32::from(layer.invert),
        ];
        p.code[0] = match &layer.effect {
            Effect::Grade {
                lift,
                gamma,
                gain,
                contrast,
                saturation,
            } => {
                p.a[..3].copy_from_slice(lift);
                p.a[3] = *contrast;
                p.b[..3].copy_from_slice(gamma);
                p.b[3] = *saturation;
                p.c[..3].copy_from_slice(gain);
                0
            }
            Effect::Selective {
                hue,
                width,
                shift,
                saturation,
                exposure,
            } => {
                p.a = [hue / 360., width / 360., shift / 360., *saturation];
                p.b[0] = exposure.exp2();
                1
            }
            Effect::Fill { color } => {
                p.a[..3].copy_from_slice(&color.map(|v| f32::from(v) / 255.));
                2
            }
            Effect::Grain {
                amount,
                size,
                chroma,
                seed,
            } => {
                p.a = [*amount, *size, *chroma, f32::from(*seed)];
                3
            }
            Effect::Aberration { spread, radial } => {
                p.a = [*spread, *radial, 0., 0.];
                4
            }
            Effect::Image {
                center,
                scale,
                angle,
                ..
            } => {
                let (sin, cos) = angle.to_radians().sin_cos();
                p.a = [center[0], center[1], *scale, 0.];
                p.b = [cos, sin, 0., 0.];
                5
            }
        };
        p
    }
}

struct Stack<'a> {
    data: [Packed; MAX_LAYERS],
    passes: Vec<u32>,
    image: Option<&'a Arc<Texture>>,
}

impl<'a> Stack<'a> {
    // Fuse per-pixel operations. A shift needs neighboring pixels from the
    // previous result, so it must start a fresh pass.
    fn pack(settings: &'a Composite) -> Self {
        let mut data = [Packed::zeroed(); MAX_LAYERS];
        let mut passes = Vec::new();
        let mut image = None;
        let mut first = 0;
        for (i, layer) in settings.layers.iter().filter(|l| l.active()).enumerate() {
            if i == 0 || matches!(layer.effect, Effect::Aberration { .. }) {
                first = i;
                passes.push(i as u32);
            }
            if let Effect::Image { image: source, .. } = &layer.effect {
                image = Some(source);
            }
            data[i] = Packed::from(layer);
            data[first].code[3] = i as u32 + 1;
        }
        Self {
            data,
            passes,
            image,
        }
    }
}

pub struct Compositor {
    pipeline: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
    uniform: wgpu::Buffer,
    targets: [Option<wgpu::Texture>; 2],
    overlay: Option<(Weak<Texture>, wgpu::TextureView)>,
}

fn texture(device: &wgpu::Device, size: wgpu::Extent3d, usage: Usage) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("Composite"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: DISPLAY,
        usage: usage | Usage::TEXTURE_BINDING,
        view_formats: &[],
    })
}

impl Compositor {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = device.create_shader_module(wgpu::include_wgsl!("composite.wgsl"));
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Composite layers"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("screen"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("composite"),
                targets: &[Some(DISPLAY.into())],
                compilation_options: Default::default(),
            }),
            multiview_mask: None,
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let uniform = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Composite settings"),
            size: size_of::<[Packed; MAX_LAYERS]>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self {
            pipeline,
            sampler,
            uniform,
            targets: [None, None],
            overlay: None,
        }
    }

    fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, source: &Arc<Texture>) {
        let key = Arc::downgrade(source);
        if self
            .overlay
            .as_ref()
            .is_some_and(|(cached, _)| Weak::ptr_eq(cached, &key))
        {
            return;
        }
        let size = wgpu::Extent3d {
            width: source.width,
            height: source.height,
            depth_or_array_layers: 1,
        };
        let image = texture(device, size, Usage::COPY_DST);
        queue.write_texture(
            image.as_image_copy(),
            &source.rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(source.width * 4),
                rows_per_image: None,
            },
            size,
        );
        self.overlay = Some((key, image.create_view(&Default::default())));
    }

    pub fn apply(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        input: &wgpu::Texture,
        settings: &Composite,
    ) -> wgpu::Texture {
        if !settings.enabled() || settings.validate().is_err() {
            return input.clone();
        }
        let stack = Stack::pack(settings);
        if let Some(source) = stack.image {
            self.upload(device, queue, source);
        } else {
            self.overlay = None;
        }
        queue.write_buffer(&self.uniform, 0, bytemuck::bytes_of(&stack.data));
        let mut encoder = device.create_command_encoder(&Default::default());
        let mut current = input.clone();
        for (index, &first) in stack.passes.iter().enumerate() {
            // Always finish in slot zero so the GUI can keep its registered view.
            let slot = &mut self.targets[(stack.passes.len() - 1 - index) % 2];
            if slot
                .as_ref()
                .is_none_or(|t| t.size() != input.size() || *t == current)
            {
                *slot = Some(texture(
                    device,
                    input.size(),
                    Usage::RENDER_ATTACHMENT | Usage::COPY_SRC,
                ));
            }
            let output = slot.as_ref().unwrap();
            let src = current.create_view(&Default::default());
            let dst = output.create_view(&Default::default());
            let overlay = self.overlay.as_ref().map_or(&src, |(_, view)| view);
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Composite inputs"),
                layout: &self.pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.uniform.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(&src),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::Sampler(&self.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: wgpu::BindingResource::TextureView(overlay),
                    },
                ],
            });
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Composite"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &dst,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, first..first + 1);
            current = output.clone();
        }
        queue.submit([encoder.finish()]);
        current
    }
}
