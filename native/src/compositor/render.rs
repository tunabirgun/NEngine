use super::*;
use bytemuck::{Pod, Zeroable};
use eframe::wgpu::{self, TextureUsages as Usage};
use std::sync::Weak;

mod plan;
#[cfg(test)]
mod tests;

const DISPLAY: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
const FILTER: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const PAIRS: usize = 16;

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
            Effect::Mix => 6,
            Effect::Blur { radius } => {
                p.a[0] = *radius;
                7
            }
            Effect::Glare {
                radius,
                threshold,
                strength,
            } => {
                p.a = [*radius, *threshold, *strength, 0.];
                8
            }
            Effect::Edges { strength } => {
                p.a[0] = *strength;
                9
            }
        };
        p
    }
}

#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Settings {
    layers: [Packed; MAX_LAYERS],
    taps: [[[f32; 4]; PAIRS]; MAX_LAYERS],
}

struct Pass {
    first: usize,
    a: usize,
    b: Option<usize>,
    dst: usize,
    filter: bool,
}

struct Stack<'a> {
    data: Settings,
    passes: Vec<Pass>,
    image: Option<&'a Arc<Texture>>,
    slots: usize,
}

pub struct Compositor {
    pipeline: wgpu::RenderPipeline,
    horizontal: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
    uniform: wgpu::Buffer,
    targets: Vec<wgpu::Texture>,
    scratch: Option<wgpu::Texture>,
    overlay: Option<(Weak<Texture>, wgpu::TextureView)>,
}

fn texture(
    device: &wgpu::Device,
    size: wgpu::Extent3d,
    format: wgpu::TextureFormat,
    usage: Usage,
) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("Composite"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: usage | Usage::TEXTURE_BINDING,
        view_formats: &[],
    })
}

impl Compositor {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = device.create_shader_module(wgpu::include_wgsl!("composite.wgsl"));
        let make = |entry, format: wgpu::TextureFormat| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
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
                    entry_point: Some(entry),
                    targets: &[Some(format.into())],
                    compilation_options: Default::default(),
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let uniform = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Composite settings"),
            size: size_of::<Settings>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self {
            pipeline: make("composite", DISPLAY),
            horizontal: make("horizontal", FILTER),
            sampler,
            uniform,
            targets: Vec::new(),
            scratch: None,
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
        let image = texture(device, size, DISPLAY, Usage::COPY_DST);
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
        if settings.validate().is_err() || !settings.enabled() {
            return input.clone();
        }
        let Some(stack) = Stack::pack(settings) else {
            return input.clone();
        };
        if let Some(source) = stack.image {
            self.upload(device, queue, source);
        } else {
            self.overlay = None;
        }
        let size = input.size();
        let output = || {
            texture(
                device,
                size,
                DISPLAY,
                Usage::RENDER_ATTACHMENT | Usage::COPY_SRC,
            )
        };
        self.targets.resize_with(stack.slots, output);
        // A caller can feed the previous frame back as the next render.
        // No pass can write to that input, even if it is read much later.
        for target in &mut self.targets {
            if target.size() != size || target == input {
                *target = output();
            }
        }
        let views: Vec<_> = std::iter::once(input)
            .chain(&self.targets)
            .map(|t| t.create_view(&Default::default()))
            .collect();
        let bytes = if stack.passes.iter().any(|p| p.filter) {
            if self.scratch.as_ref().is_none_or(|t| t.size() != size) {
                self.scratch = Some(texture(device, size, FILTER, Usage::RENDER_ATTACHMENT));
            }
            bytemuck::bytes_of(&stack.data)
        } else {
            self.scratch = None;
            bytemuck::bytes_of(&stack.data.layers)
        };
        let scratch = self
            .scratch
            .as_ref()
            .map(|t| t.create_view(&Default::default()));
        queue.write_buffer(&self.uniform, 0, bytes);
        let mut encoder = device.create_command_encoder(&Default::default());
        for step in stack.passes {
            let src = &views[step.a];
            let mut draw = |pipeline: &wgpu::RenderPipeline,
                            dst: &wgpu::TextureView,
                            picture: Option<&wgpu::TextureView>| {
                let entries = [
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.uniform.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(src),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: wgpu::BindingResource::Sampler(&self.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 3,
                        resource: wgpu::BindingResource::TextureView(picture.unwrap_or(src)),
                    },
                ];
                let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("Composite inputs"),
                    layout: &pipeline.get_bind_group_layout(0),
                    entries: if picture.is_some() {
                        &entries
                    } else {
                        &entries[..2]
                    },
                });
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("Composite"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: dst,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    ..Default::default()
                });
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, &group, &[]);
                let first = step.first as u32;
                pass.draw(0..3, first..first + 1);
            };
            let picture = if step.filter {
                let intermediate = scratch.as_ref().unwrap();
                draw(&self.horizontal, intermediate, None);
                intermediate
            } else if let Some(b) = step.b {
                &views[b]
            } else {
                self.overlay.as_ref().map_or(src, |(_, view)| view)
            };
            draw(&self.pipeline, &views[step.dst], Some(picture));
        }
        queue.submit([encoder.finish()]);
        self.targets[0].clone()
    }
}
