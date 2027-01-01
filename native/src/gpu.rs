//! Shared GPU renderer for the editor and offscreen exports.
use crate::{
    effects::Emitter,
    mesh::Mesh,
    scene::{Object, Scene, Texture},
};
mod bloom;
mod colors;
#[cfg(test)]
mod dfg;
#[cfg(test)]
mod edges;
mod film;
#[cfg(test)]
mod furnace;
pub use film::Capture;
mod local;
mod reflections;
#[cfg(test)]
mod sun_tests;
mod transparency;
use bytemuck::{Pod, Zeroable};
use eframe::wgpu::{self, util::DeviceExt};
use glam::{Mat4, Vec3, Vec4};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{Arc, Weak},
    time::Duration,
};
use transparency::Coverage;

const SHADOW_SIZE: u32 = 2048;
const SAMPLES: u32 = 4;
const _: () = assert!(SAMPLES == 4); // resolve_samples in studio.wgsl
const DEPTH: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
const HDR: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const DISPLAY: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
const ACTIVE_MASK: wgpu::TextureFormat = wgpu::TextureFormat::R8Unorm;
const ALBEDO: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8UnormSrgb;
const FINISH: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
// Bit 0 in surface.z controls smoothing. Bit 1 enables the extra texture fetch.
const MAPPED_FINISH: f32 = 2.;
const MAX_LIGHTS: usize = 8;

const STUDIO: &str = concat!(
    include_str!("materials.wgsl"),
    "\n",
    include_str!("environment.wgsl"),
    "\n",
    include_str!("ggx.wgsl"),
    "\n",
    include_str!("studio.wgsl")
);

fn studio_shader(device: &wgpu::Device) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Studio shader"),
        source: wgpu::ShaderSource::Wgsl(STUDIO.into()),
    })
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(crate) struct LocalLight {
    position_radius2: Vec4,
    intensity_outer: Vec4,
    direction_inner: Vec4,
    shadow: Vec4,
}

impl LocalLight {
    pub(crate) fn new(light: &crate::scene::Light) -> Self {
        use std::f32::consts::TAU;

        // Integrate the smoothstep cone in cosine space. The transition
        // contributes half its solid angle, so changing the beam keeps flux.
        let (outer, inner, solid_angle) = if light.angle > 0. {
            let half = light.angle.to_radians() * 0.5;
            let outer = half.cos();
            let inner = (half * 0.8).cos();
            (outer, inner, TAU * (1. - (inner + outer) * 0.5))
        } else {
            (-1., -1., 2. * TAU)
        };
        let intensity = light.color * (light.power / solid_angle);
        Self {
            position_radius2: light.position.extend(light.radius * light.radius),
            shadow: Vec4::ZERO,
            intensity_outer: intensity.extend(outer),
            direction_inner: light
                .direction
                .try_normalize()
                .unwrap_or(Vec3::NEG_Y)
                .extend(inner),
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Frame {
    view_proj: Mat4,
    ray_basis: Mat4,
    light_proj: Mat4,
    eye: Vec4,
    sun: Vec4,
    world: Vec4,
    effects: Vec4,
    lens: Vec4,
    shadow: Vec4,
    light_count: [u32; 4],
    lights: [LocalLight; MAX_LIGHTS],
    environment: Vec4,
    diffuse: [Vec4; 9],
    shadow_filter: Vec4,
    contact: Vec4,
}

impl Frame {
    fn new(scene: &Scene, aspect: f32) -> Self {
        let cam = scene.camera;
        let eye = cam.eye();
        let (right, up) = cam.axes();
        let slope = (cam.fov.to_radians() * 0.5).tan();
        // A basis avoids subtracting a large camera translation after unprojection.
        let ray_basis = Mat4::from_cols(
            (right * slope * aspect).extend(0.),
            (up * slope).extend(0.),
            Vec4::ZERO,
            (cam.target - eye).normalize().extend(0.),
        );
        let light = scene.sun.try_normalize().unwrap_or(Vec3::Y);
        let vertical = if light.y.abs() > 0.99 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        let radius = cam.distance * (slope * aspect.max(1.) * 1.5).max(0.65);
        let texel = 2. * radius / SHADOW_SIZE as f32;
        // Snap the shadow camera to texels to reduce shimmer during panning.
        let light_view = glam::camera::rh::view::look_to_mat4(Vec3::ZERO, -light, vertical);
        let center = (light_view.transform_point3(cam.target) / texel).round() * texel;
        let span = radius * 8.;
        let light_proj = glam::camera::rh::proj::directx::orthographic(
            -radius,
            radius,
            -radius,
            radius,
            -span * 0.5,
            span * 0.5,
        ) * Mat4::from_translation(-center)
            * light_view;
        let mut lights = [LocalLight::zeroed(); MAX_LIGHTS];
        let mut count = 0;
        for (index, (slot, source)) in lights
            .iter_mut()
            .zip(
                scene
                    .lights
                    .iter()
                    .filter(|light| light.visible && light.power > 0.),
            )
            .enumerate()
        {
            *slot = LocalLight::new(source);
            count = (index + 1) as u32;
        }
        Self {
            view_proj: cam.view_projection(aspect),
            ray_basis,
            light_proj,
            eye: eye.extend(cam.distance),
            sun: light.extend(scene.energy),
            world: scene.background.extend(
                scene
                    .environment
                    .as_ref()
                    .map_or(scene.ambient, |e| e.strength),
            ),
            effects: Vec4::new(
                scene.exposure.exp2(),
                scene.bloom,
                scene.fog,
                u8::from(scene.grid) as f32,
            ),
            lens: Vec4::new(
                scene.aperture,
                scene.focus,
                scene.vignette,
                u8::from(scene.soft_highlights) as f32,
            ),
            shadow: Vec4::new(
                texel,
                span,
                scene.sun_radius().tan(),
                scene.occlusion.distance(cam.distance),
            ),
            contact: Vec4::X * scene.occlusion.strength,
            light_count: [count, u32::from(scene.sample_light_radius), 0, 0],
            lights,
            environment: crate::environment::settings(scene.environment.as_ref()),
            diffuse: [Vec4::ZERO; 9],
            shadow_filter: Vec4::new(1., 0., 0., 10.),
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Instance {
    model: Mat4,
    normal: [Vec4; 3],
    albedo: Vec4,
    surface: Vec4,
    pattern: Vec4,
}

#[derive(Clone, Copy)]
struct Draw {
    coverage: Coverage,
    mesh: usize,
    colors: Option<usize>,
    map: Option<usize>,
    wire: bool,
    cast_shadow: bool,
    local_faces: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Pass {
    Surface,
    Mask,
    Blended,
    Reflection,
    Shadow,
    Local(u64),
    Wire,
}

// Adjacent instances already occupy consecutive slots in the vertex buffer.
// Group only the state read by this pass, keeping coplanar draw order intact.
fn batches(draws: &[Draw], pass: Pass) -> impl Iterator<Item = (&Draw, std::ops::Range<u32>)> {
    let mut next = 0;
    draws
        .chunk_by(move |a, b| {
            a.mesh == b.mesh
                && match pass {
                    Pass::Surface | Pass::Mask | Pass::Blended | Pass::Reflection => {
                        a.map == b.map && a.colors == b.colors && a.coverage == b.coverage
                    }
                    Pass::Shadow => a.cast_shadow == b.cast_shadow,
                    Pass::Local(bit) => (a.local_faces ^ b.local_faces) & bit == 0,
                    Pass::Wire => a.wire == b.wire,
                }
        })
        .map(move |run| {
            let start = next;
            next += run.len() as u32;
            (&run[0], start..next)
        })
}

// Keep UVs with the map. Multiple instances can share an indexed mesh while
// pointing at independent images or different unwraps of the same artwork.
struct AlbedoMap {
    source: Weak<Texture>,
    used: bool,
    uv: wgpu::Buffer,
    bind: wgpu::BindGroup,
}

fn bind_albedo(
    device: &wgpu::Device,
    pipeline: &wgpu::RenderPipeline,
    albedo: &wgpu::TextureView,
    finish: &wgpu::TextureView,
    sampler: &wgpu::Sampler,
) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Albedo, surface finish and repeating sampler"),
        layout: &pipeline.get_bind_group_layout(1),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(albedo),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::Sampler(sampler),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: wgpu::BindingResource::TextureView(finish),
            },
        ],
    })
}

struct TexturePipelines {
    textured: wgpu::RenderPipeline,
    downsample: wgpu::RenderPipeline,
    downsample_linear: wgpu::RenderPipeline,
    sampler: wgpu::Sampler,
}

impl TexturePipelines {
    fn upload_image(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        [width, height]: [u32; 2],
        rgba: &[u8],
        format: wgpu::TextureFormat,
    ) -> wgpu::TextureView {
        use wgpu::{BindingResource, TextureUsages as Usage};
        let (label, downsample) = if format == FINISH {
            ("Roughness and metallic", &self.downsample_linear)
        } else {
            ("Albedo", &self.downsample)
        };
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let image = device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label),
            size,
            dimension: wgpu::TextureDimension::D2,
            format,
            mip_level_count: 1 + width.max(height).ilog2(),
            sample_count: 1,
            usage: Usage::TEXTURE_BINDING | Usage::COPY_DST | Usage::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        queue.write_texture(
            image.as_image_copy(),
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * 4),
                rows_per_image: None,
            },
            size,
        );
        // Only albedo views convert sRGB. Surface data stays linear at every mip.
        let view = |level| {
            image.create_view(&wgpu::TextureViewDescriptor {
                base_mip_level: level,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let mut previous = view(0);
        for level in 1..image.mip_level_count() {
            let next = view(level);
            let group = bind(
                device,
                downsample,
                &[
                    (3, BindingResource::TextureView(&previous)),
                    (4, BindingResource::Sampler(&self.sampler)),
                ],
            );
            fullscreen(encoder, &next, downsample, &group);
            previous = next;
        }
        image.create_view(&Default::default())
    }

    fn upload(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        source: &Arc<Texture>,
    ) -> AlbedoMap {
        let albedo = self.upload_image(
            device,
            queue,
            encoder,
            [source.width, source.height],
            &source.rgba,
            ALBEDO,
        );
        let finish = source.finish.as_ref().map(|map| {
            self.upload_image(
                device,
                queue,
                encoder,
                [map.width, map.height],
                &map.rgba,
                FINISH,
            )
        });
        // Layouts require every binding even when the shader skips the lookup.
        let bind = bind_albedo(
            device,
            &self.textured,
            &albedo,
            finish.as_ref().unwrap_or(&albedo),
            &self.sampler,
        );
        AlbedoMap {
            source: Arc::downgrade(source),
            used: true,
            bind,
            uv: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Texture coordinates"),
                contents: bytemuck::cast_slice(&source.uv),
                usage: wgpu::BufferUsages::VERTEX,
            }),
        }
    }
}

struct Geometry {
    // Weak keeps the identity unique without pinning old geometry in memory.
    source: Weak<Mesh>,
    used: bool,
    vertices: wgpu::Buffer,
    indices: wgpu::Buffer,
    edges: Option<wgpu::Buffer>,
    bounds: (Vec3, Vec3),
    count: u32,
}

impl Geometry {
    fn new(device: &wgpu::Device, mesh: &Arc<Mesh>) -> Self {
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = Vec3::splat(f32::NEG_INFINITY);
        let vertices: Vec<_> = mesh
            .positions
            .iter()
            .copied()
            .zip(mesh.normals())
            .map(|(p, n)| {
                lo = lo.min(p);
                hi = hi.max(p);
                [p, n]
            })
            .collect();
        Self {
            source: Arc::downgrade(mesh),
            used: false,
            vertices: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Mesh positions and normals"),
                contents: bytemuck::cast_slice(&vertices),
                usage: wgpu::BufferUsages::VERTEX,
            }),
            indices: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Triangle indices"),
                contents: bytemuck::cast_slice(&mesh.triangles),
                usage: wgpu::BufferUsages::INDEX,
            }),
            count: mesh.triangles.len() as u32 * 3,
            edges: None,
            bounds: (lo, hi),
        }
    }

    // Preview only. Split the shortest box dimension over entry and exit.
    // A single sheet has no volume, so give it a thin nominal coating.
    fn glass_distance(&self, object: &Object) -> f32 {
        let (lo, hi) = self.bounds;
        let size = (hi - lo) * object.transform.scale.abs();
        if size.min_element() > 0. {
            size.min_element() * 0.5
        } else {
            size.max_element() * 0.05
        }
    }

    fn prepare_edges(&mut self, device: &wgpu::Device, mesh: &Mesh) {
        self.edges.get_or_insert_with(|| {
            let edges: Vec<_> = mesh
                .triangles
                .iter()
                .map(|&[a, b, c]| [a, b, b, c, c, a])
                .collect();
            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Edit mesh edges"),
                contents: bytemuck::cast_slice(&edges),
                usage: wgpu::BufferUsages::INDEX,
            })
        });
    }
}

fn attachment(
    device: &wgpu::Device,
    label: &str,
    extent: [u32; 2],
    format: wgpu::TextureFormat,
    samples: u32,
) -> wgpu::Texture {
    use wgpu::TextureUsages as Usage;
    let mut usage = Usage::RENDER_ATTACHMENT;
    if samples == 1 || format == HDR || format == transparency::MOMENTS {
        usage |= Usage::TEXTURE_BINDING;
    }
    if format == DISPLAY || (format == HDR && samples == 1) {
        usage |= Usage::COPY_SRC;
    }
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: extent[0],
            height: extent[1],
            depth_or_array_layers: 1,
        },
        dimension: wgpu::TextureDimension::D2,
        format,
        mip_level_count: 1,
        sample_count: samples,
        usage,
        view_formats: &[],
    })
}

fn pipeline(
    device: &wgpu::Device,
    shader: &wgpu::ShaderModule,
    vertex: &str,
    fragment: Option<(&str, wgpu::TextureFormat)>,
) -> wgpu::RenderPipeline {
    pipeline_with_moments(device, shader, vertex, fragment, transparency::MOMENTS)
}

fn pipeline_with_moments(
    device: &wgpu::Device,
    shader: &wgpu::ShaderModule,
    vertex: &str,
    fragment: Option<(&str, wgpu::TextureFormat)>,
    moments: wgpu::TextureFormat,
) -> wgpu::RenderPipeline {
    let colored = matches!(vertex, "project_color" | "project_color_textured");
    let textured = matches!(vertex, "project_textured" | "project_color_textured");
    let mut buffers = [
        Some(wgpu::VertexBufferLayout {
            array_stride: size_of::<[Vec3; 2]>() as u64,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &wgpu::vertex_attr_array![0=>Float32x3,1=>Float32x3],
        }),
        Some(wgpu::VertexBufferLayout {
            array_stride: size_of::<Instance>() as u64,
            step_mode: wgpu::VertexStepMode::Instance,
            attributes: &wgpu::vertex_attr_array![2=>Float32x4,3=>Float32x4,4=>Float32x4,5=>Float32x4,
                6=>Float32x4,7=>Float32x4,8=>Float32x4,9=>Float32x4,10=>Float32x4,11=>Float32x4],
        }),
        Some(wgpu::VertexBufferLayout {
            array_stride: size_of::<glam::Vec2>() as u64,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &wgpu::vertex_attr_array![12=>Float32x2],
        }),
        Some(wgpu::VertexBufferLayout {
            array_stride: size_of::<Vec4>() as u64,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &wgpu::vertex_attr_array![13=>Float32x4],
        }),
    ];
    if colored && !textured {
        buffers.swap(2, 3);
    }
    let sky = vertex == "panorama_vertex";
    let geometry = vertex != "screen" && !sky;
    let shadow = fragment.is_none();
    let lines = vertex == "project_edge";
    let glossy = fragment.is_some_and(|(name, _)| name.starts_with("reflect_"));
    let active_mask = fragment.is_some_and(|(_, format)| format == ACTIVE_MASK);
    let translucent = fragment.is_some_and(|(name, _)| name.starts_with("blend_"));
    let layout = (geometry && !lines && !shadow).then(|| colors::layout(device, glossy, textured));
    let blend_targets = [HDR, moments].map(|format| {
        Some(wgpu::ColorTargetState {
            format,
            blend: Some(transparency::ADDITIVE),
            write_mask: wgpu::ColorWrites::ALL,
        })
    });
    let targets = [fragment.map(|(entry, format)| wgpu::ColorTargetState {
        format,
        blend: if entry == "expose_alpha" {
            Some(transparency::ADDITIVE)
        } else {
            (entry == "expose" || glossy).then_some(wgpu::BlendState {
                color: transparency::ADDITIVE.color,
                alpha: wgpu::BlendComponent::REPLACE,
            })
        },
        // Preserve geometry distance and the signed selection mask.
        write_mask: if lines || glossy {
            wgpu::ColorWrites::COLOR
        } else {
            wgpu::ColorWrites::ALL
        },
    })];
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(fragment.map_or(vertex, |(name, _)| name)),
        layout: layout.as_ref(),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some(vertex),
            buffers: match vertex {
                "screen" | "panorama_vertex" => &[],
                _ => &buffers[..2 + usize::from(textured) + usize::from(colored)],
            },
            compilation_options: Default::default(),
        },
        primitive: wgpu::PrimitiveState {
            topology: if lines {
                wgpu::PrimitiveTopology::LineList
            } else {
                wgpu::PrimitiveTopology::TriangleList
            },
            ..Default::default()
        },
        depth_stencil: (geometry || sky).then(|| wgpu::DepthStencilState {
            format: DEPTH,
            depth_write_enabled: Some(!lines && !glossy && !translucent && !sky && !active_mask),
            depth_compare: Some(if sky {
                wgpu::CompareFunction::Always
            } else if active_mask {
                wgpu::CompareFunction::LessEqual
            } else if glossy {
                wgpu::CompareFunction::Equal
            } else {
                wgpu::CompareFunction::Less
            }),
            stencil: Default::default(),
            bias: if shadow {
                wgpu::DepthBiasState {
                    constant: 2,
                    slope_scale: 1.5,
                    clamp: 0.,
                }
            } else {
                Default::default()
            },
        }),
        multisample: wgpu::MultisampleState {
            count: if (geometry || sky) && !shadow {
                SAMPLES
            } else {
                1
            },
            ..Default::default()
        },
        fragment: fragment.map(|(name, _)| wgpu::FragmentState {
            module: shader,
            entry_point: Some(name),
            targets: if translucent {
                &blend_targets
            } else {
                &targets
            },
            compilation_options: Default::default(),
        }),
        multiview_mask: None,
        cache: None,
    })
}

fn bind(
    device: &wgpu::Device,
    pipeline: &wgpu::RenderPipeline,
    resources: &[(u32, wgpu::BindingResource<'_>)],
) -> wgpu::BindGroup {
    let entries: Vec<_> = resources
        .iter()
        .map(|(binding, resource)| wgpu::BindGroupEntry {
            binding: *binding,
            resource: resource.clone(),
        })
        .collect();
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &pipeline.get_bind_group_layout(0),
        entries: &entries,
    })
}

// The regular signed distance already identifies the entire selection. A
// second mask distinguishes the active object with at most one extra draw.
struct SelectionPipelines {
    shader: wgpu::ShaderModule,
    display: wgpu::RenderPipeline,
    masks: HashMap<(bool, bool), wgpu::RenderPipeline>,
}
impl SelectionPipelines {
    fn new(device: &wgpu::Device) -> Self {
        let shader = studio_shader(device);
        let display = pipeline(device, &shader, "screen", Some(("display_group", DISPLAY)));
        Self {
            shader,
            display,
            masks: HashMap::new(),
        }
    }
    fn mask(&mut self, device: &wgpu::Device, draw: &Draw) -> &wgpu::RenderPipeline {
        let key = (draw.colors.is_some(), draw.map.is_some());
        self.masks.entry(key).or_insert_with(|| {
            let (vertex, fragment) = match key {
                (false, false) => ("project", "active_plain"),
                (false, true) => ("project_textured", "active_textured"),
                (true, false) => ("project_color", "active_color"),
                (true, true) => ("project_color_textured", "active_color_textured"),
            };
            pipeline(device, &self.shader, vertex, Some((fragment, ACTIVE_MASK)))
        })
    }
}
struct SelectionMask {
    samples: wgpu::TextureView,
    resolved: wgpu::TextureView,
    display_bind: wgpu::BindGroup,
}
impl SelectionMask {
    fn new(
        device: &wgpu::Device,
        size: [u32; 2],
        targets: &Targets,
        frame: &wgpu::Buffer,
        pipes: &SelectionPipelines,
    ) -> Self {
        use wgpu::BindingResource::{Sampler, TextureView};
        let mask = |count| {
            attachment(device, "Active selection", size, ACTIVE_MASK, count)
                .create_view(&Default::default())
        };
        let samples = mask(SAMPLES);
        let resolved = mask(1);
        let display_bind = bind(
            device,
            &pipes.display,
            &[
                (0, frame.as_entire_binding()),
                (3, TextureView(&targets.hdr)),
                (4, Sampler(&targets.sampler)),
                (5, TextureView(&targets.bloom)),
                (15, TextureView(&resolved)),
            ],
        );
        Self {
            samples,
            resolved,
            display_bind,
        }
    }
}

struct Targets {
    resolve: Option<wgpu::BindGroup>,
    selection: Option<SelectionMask>,
    sampler: wgpu::Sampler,
    transparency: Option<transparency::Buffers>,
    reflections: Option<reflections::Screen>,
    film: Option<film::Film>,
    depth: wgpu::TextureView,
    samples: wgpu::TextureView,
    hdr: wgpu::TextureView,
    bloom: wgpu::TextureView,
    output: wgpu::Texture,
    bloom_filter: Option<bloom::Filter>,
    display_bind: wgpu::BindGroup,
}

impl Targets {
    fn new(device: &wgpu::Device, extent: [u32; 2], renderer: &Renderer) -> Self {
        use wgpu::BindingResource::{Sampler, TextureView};
        let view = |label: &str, size, format, samples| {
            attachment(device, label, size, format, samples).create_view(&Default::default())
        };
        let depth = view("Depth", extent, DEPTH, SAMPLES);
        let samples = view("Multisample radiance", extent, HDR, SAMPLES);
        let hdr = view("Resolved radiance", extent, HDR, 1);
        let bloom = view("Bloom", extent.map(|v| v.div_ceil(4)), HDR, 1);
        let output = attachment(device, "Display", extent, DISPLAY, 1);
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let display_bind = bind(
            device,
            &renderer.display,
            &[
                (0, renderer.frame.as_entire_binding()),
                (3, TextureView(&hdr)),
                (4, Sampler(&sampler)),
                (5, TextureView(&bloom)),
            ],
        );
        Self {
            resolve: None,
            selection: None,
            sampler,
            transparency: None,
            reflections: None,
            film: None,
            depth,
            samples,
            hdr,
            bloom,
            output,
            bloom_filter: None,
            display_bind,
        }
    }
}

struct ParticleFrame {
    emitter: Emitter,
    frame: u32,
    fps: u32,
    batch: Object,
}

impl ParticleFrame {
    fn sample<'a>(slot: &'a mut Option<Self>, scene: &Scene) -> Option<&'a Object> {
        if !scene.emitter.enabled {
            *slot = None;
            return None;
        }
        let frame = (scene.frame - 1) * 256 + 1 + scene.subframe_ticks;
        let fps = scene.fps * 256;
        if slot.as_ref().is_none_or(|cached| {
            cached.frame != frame || cached.fps != fps || cached.emitter != scene.emitter
        }) {
            *slot = scene.emitter.sample(frame, fps).map(|batch| Self {
                emitter: scene.emitter.clone(),
                frame,
                fps,
                batch,
            });
        }
        slot.as_ref().map(|cached| &cached.batch)
    }
}

#[derive(Default)]
struct ShadowCache {
    projection: Option<Mat4>,
    casters: Vec<(Weak<Mesh>, Mat4)>,
    #[cfg(test)]
    rebuilds: usize,
}

impl ShadowCache {
    fn update(
        &mut self,
        projection: Mat4,
        casters: impl Iterator<Item = (Weak<Mesh>, Mat4)>,
    ) -> bool {
        let mut dirty = self.projection != Some(projection);
        let mut count = 0;
        for (source, model) in casters {
            if let Some((previous, transform)) = self.casters.get_mut(count) {
                if !previous.ptr_eq(&source) || *transform != model {
                    *previous = source;
                    *transform = model;
                    dirty = true;
                }
            } else {
                self.casters.push((source, model));
                dirty = true;
            }
            count += 1;
        }
        dirty |= self.casters.len() != count;
        self.casters.truncate(count);
        self.projection = Some(projection);
        #[cfg(test)]
        if dirty {
            self.rebuilds += 1;
        }
        dirty
    }
}

// A dissolve alternates between two scenes on the same renderer. Keep only
// their uploaded radiance and sky bindings. The texture holds a weak map ID.
struct WorldSlot {
    texture: crate::environment::Texture,
    sky_bind: Option<wgpu::BindGroup>,
}
impl WorldSlot {
    fn upload(
        device: &wgpu::Device,
        sky: &wgpu::RenderPipeline,
        frame: &wgpu::Buffer,
        input: Option<(&wgpu::Queue, &crate::environment::Environment)>,
    ) -> Self {
        let texture = crate::environment::Texture::upload(device, input, true);
        let sky_bind = input.map(|_| {
            bind(
                device,
                sky,
                &[
                    (0, frame.as_entire_binding()),
                    (13, wgpu::BindingResource::TextureView(&texture.view)),
                    (14, wgpu::BindingResource::Sampler(&texture.sampler)),
                ],
            )
        });
        Self { texture, sky_bind }
    }
}
enum RenderMode<'a> {
    Draft(Option<&'a BTreeSet<usize>>),
    Film {
        sample: film::Sample,
        transparent: bool,
    },
}
pub struct Renderer {
    pub(crate) still_frames: crate::cut::FrameCache,
    panorama: WorldSlot,
    spare_world: Option<WorldSlot>,
    sky: wgpu::RenderPipeline,
    shaded: wgpu::BindGroup,
    transparency: Option<transparency::Pipelines>,
    glossy: Option<reflections::Pipelines>,
    shadow_cache: ShadowCache,
    local_maps: local::Atlas,
    response: local::Response,
    cast_local: wgpu::RenderPipeline,
    pcf: wgpu::Sampler,
    compositor: Option<crate::compositor::Compositor>,
    /// Visibility and selection overlays belong to the editor, never the scene file.
    pub selected: Option<usize>,
    pub others: Arc<BTreeSet<usize>>,
    selection: Option<SelectionPipelines>,
    pub wireframe: bool,
    cast: wgpu::RenderPipeline,
    shade: wgpu::RenderPipeline,
    resolve: Option<wgpu::RenderPipeline>,
    lines: wgpu::RenderPipeline,
    bloom: Option<bloom::Pipelines>,
    display: wgpu::RenderPipeline,
    frame: wgpu::Buffer,
    shadow: wgpu::TextureView,
    cast_bind: wgpu::BindGroup,
    lines_bind: wgpu::BindGroup,
    targets: Option<Targets>,
    geometry: HashMap<usize, Geometry>,
    colors: HashMap<usize, colors::Stream>,
    color_pipelines: colors::Pipelines,
    texture_pipelines: TexturePipelines,
    textures: HashMap<usize, AlbedoMap>,
    instances: wgpu::Buffer,
    particles: Option<ParticleFrame>,
    readback_buffer: Option<wgpu::Buffer>,
}

fn instance_buffer(device: &wgpu::Device, count: usize) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Object transforms and materials"),
        size: (size_of::<Instance>() * count.next_power_of_two()) as u64,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

impl Renderer {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = studio_shader(device);
        let cast = pipeline(device, &shader, "cast_shadow", None);
        let cast_local = pipeline(device, &shader, "cast_local", None);
        let shade = pipeline(device, &shader, "project", Some(("shade", HDR)));
        let textured = pipeline(
            device,
            &shader,
            "project_textured",
            Some(("shade_textured", HDR)),
        );
        let lines = pipeline(device, &shader, "project_edge", Some(("edge", HDR)));
        let display = pipeline(device, &shader, "screen", Some(("display", DISPLAY)));
        let frame = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Camera and light"),
            size: size_of::<Frame>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let shadow = attachment(device, "Sun shadow", [SHADOW_SIZE; 2], DEPTH, 1)
            .create_view(&Default::default());
        let pcf = device.create_sampler(&wgpu::SamplerDescriptor {
            compare: Some(wgpu::CompareFunction::LessEqual),
            min_filter: wgpu::FilterMode::Linear,
            mag_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let cast_bind = bind(device, &cast, &[(0, frame.as_entire_binding())]);
        let lines_bind = bind(device, &lines, &[(0, frame.as_entire_binding())]);
        let sky = pipeline(
            device,
            &shader,
            "panorama_vertex",
            Some(("panorama_background", HDR)),
        );
        let panorama = WorldSlot::upload(device, &sky, &frame, None);
        let local_maps = local::Atlas::new(device, 0, &cast_local);
        let response = local::Response::new(device, &shader);
        let shaded = local_maps.shading(
            device,
            &shade,
            &frame,
            (&shadow, &pcf),
            &panorama.texture,
            &response.view,
        );
        let texture_pipelines = TexturePipelines {
            textured,
            downsample: pipeline(device, &shader, "screen", Some(("downsample", ALBEDO))),
            downsample_linear: pipeline(device, &shader, "screen", Some(("downsample", FINISH))),
            sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                address_mode_u: wgpu::AddressMode::Repeat,
                address_mode_v: wgpu::AddressMode::Repeat,
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: wgpu::MipmapFilterMode::Linear,
                ..Default::default()
            }),
        };
        Self {
            still_frames: Default::default(),
            resolve: None,
            panorama,
            sky,
            spare_world: None,
            shaded,
            response,
            transparency: None,
            glossy: None,
            compositor: None,
            selected: None,
            others: Arc::default(),
            selection: None,
            wireframe: false,
            cast,
            lines,
            lines_bind,
            shade,
            bloom: None,
            display,
            frame,
            shadow,
            shadow_cache: Default::default(),
            cast_bind,
            local_maps,
            cast_local,
            pcf,
            targets: None,
            geometry: HashMap::new(),
            colors: HashMap::new(),
            color_pipelines: Default::default(),
            texture_pipelines,
            textures: HashMap::new(),
            instances: instance_buffer(device, 1),
            particles: None,
            readback_buffer: None,
        }
    }

    /// The output is reused on subsequent frames of the same dimensions.
    #[cfg(test)]
    pub fn render(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        width: u32,
        height: u32,
    ) -> wgpu::Texture {
        self.draft(device, queue, scene, [width, height], None)
    }

    pub fn draft(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        size: [u32; 2],
        members: Option<&BTreeSet<usize>>,
    ) -> wgpu::Texture {
        self.render_sample(
            device,
            queue,
            scene,
            size.map(|n| n.max(1)),
            RenderMode::Draft(members),
        )
    }
    fn render_sample(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        extent: [u32; 2],
        mode: RenderMode<'_>,
    ) -> wgpu::Texture {
        if self
            .targets
            .as_ref()
            .is_none_or(|t| [t.output.width(), t.output.height()] != extent)
        {
            self.targets = None;
            self.targets = Some(Targets::new(device, extent, self));
        }
        let targets = self.targets.as_mut().unwrap();
        let capturing = matches!(mode, RenderMode::Film { .. });
        let (sample, transparent, members) = match mode {
            RenderMode::Film {
                sample,
                transparent,
            } => (sample, transparent, None),
            RenderMode::Draft(members) => (film::Sample::default(), false, members),
        };
        let accumulate = transparent || sample.count > 1 || sample.linear;
        let mut mask = false;
        let mut translucent = false;
        let mut glass = false;
        let mut glossy = false;
        // Empty depth maps cannot occlude anything. Include generated particles
        // in this decision so an emitter can be the only shadow caster.
        let particles = if members.is_some() {
            None
        } else {
            ParticleFrame::sample(&mut self.particles, scene)
        };
        // Both the material scan and draw list must see the same slots.
        // Preserve original indices without duplicating animation or meshes.
        let visible = scene.objects.iter().enumerate().filter(|(i, o)| {
            o.visible && !o.mesh.triangles.is_empty() && members.is_none_or(|set| set.contains(i))
        });
        let mut has_casters = particles.is_some_and(|o| o.cast_shadow);
        for (_, object) in visible.clone() {
            let vertex_alpha = object.vertex_colors.as_ref().is_some_and(|values| {
                let id = Arc::as_ptr(values) as usize;
                let stream = self
                    .colors
                    .entry(id)
                    .or_insert_with(|| colors::Stream::new(device, values));
                stream.used = true;
                stream.transparent
            });
            let coverage = Coverage::new(object, vertex_alpha);
            has_casters |= coverage == Coverage::Opaque && object.cast_shadow;
            mask |= coverage.solid();
            translucent |= coverage.partial();
            glass |= coverage.partial() && object.material.glass.is_some();
            glossy |= coverage == Coverage::Opaque && reflections::glossy(object);
        }
        self.colors.retain(|_, stream| stream.retain());
        let world = scene.environment.as_ref();
        if self
            .spare_world
            .as_ref()
            .is_some_and(|slot| slot.texture.expired())
        {
            self.spare_world = None;
        }
        let changed = !self.panorama.texture.matches(world);
        if changed {
            let keep_current = !self.panorama.texture.expired();
            let cached = self.spare_world.take_if(|slot| slot.texture.matches(world));
            if keep_current {
                // Drop any third world before allocating a new mip chain.
                self.spare_world = None;
            }
            let next = cached.unwrap_or_else(|| {
                WorldSlot::upload(device, &self.sky, &self.frame, world.map(|e| (queue, e)))
            });
            let old = std::mem::replace(&mut self.panorama, next);
            if keep_current {
                self.spare_world = Some(old);
            }
        }
        if scene.reflections && !self.wireframe && glossy {
            let pipelines = self
                .glossy
                .get_or_insert_with(|| reflections::Pipelines::new(device));
            match &mut targets.reflections {
                Some(screen) if changed => {
                    screen.rebind(device, pipelines, &self.frame, &self.panorama.texture)
                }
                None => {
                    targets.reflections = Some(reflections::Screen::new(
                        device,
                        extent,
                        pipelines,
                        &self.frame,
                        &self.panorama.texture,
                    ))
                }
                _ => {}
            }
        } else {
            targets.reflections = None;
        }
        let reflections = self.glossy.as_ref().zip(targets.reflections.as_ref());
        // Fixed-order averaging in f32 avoids backend-dependent rounding at
        // film edges. Keep the fast attachment resolve for live interaction.
        // Transparency already averages its four samples during compositing.
        let manual = capturing && (!translucent || reflections.is_some());
        if manual {
            let pipe = self.resolve.get_or_insert_with(|| {
                pipeline(
                    device,
                    &studio_shader(device),
                    "screen",
                    Some(("resolve_samples", HDR)),
                )
            });
            targets.resolve.get_or_insert_with(|| {
                bind(
                    device,
                    pipe,
                    &[(9, wgpu::BindingResource::TextureView(&targets.samples))],
                )
            });
        }
        let resolve = self
            .resolve
            .as_ref()
            .zip(targets.resolve.as_ref())
            .filter(|_| manual);
        let mut frame = Frame::new(scene, extent[0] as f32 / extent[1] as f32);
        frame.diffuse = self.panorama.texture.diffuse;
        frame.light_count[3] = u32::from(has_casters);
        let views = local::projections(&mut frame, has_casters && scene.local_shadows);
        let resize = self.local_maps.faces.len() != views.len();
        if resize {
            self.local_maps = local::Atlas::new(device, views.len(), &self.cast_local);
        }
        if resize || changed {
            self.shaded = self.local_maps.shading(
                device,
                &self.shade,
                &self.frame,
                (&self.shadow, &self.pcf),
                &self.panorama.texture,
                &self.response.view,
            );
        }
        if !translucent
            || targets
                .transparency
                .as_ref()
                .is_some_and(|t| t.glass != glass)
        {
            targets.transparency = None;
        }
        if mask || translucent {
            let pipes = self
                .transparency
                .get_or_insert_with(|| transparency::Pipelines::new(device));
            if translucent {
                targets.transparency.get_or_insert_with(|| {
                    transparency::Buffers::new(
                        device,
                        extent,
                        &targets.samples,
                        &self.frame,
                        pipes,
                        glass,
                    )
                });
            }
        }
        // A film may retain a binding to an old transparency attachment.
        // Release it before allocating a replacement, even for a one-shot
        // opaque draw which does not need the accumulation buffer.
        if targets
            .film
            .as_ref()
            .is_some_and(|film| !film.matches(targets, transparent))
        {
            targets.film = None;
        }
        if accumulate && targets.film.is_none() {
            targets.film = Some(film::Film::new(
                device,
                extent,
                targets,
                &self.frame,
                transparent,
            ));
        }
        if transparent {
            frame.effects.w = 0.;
        }
        sample.jitter(&mut frame, extent, scene.shutter > 0);
        if self.wireframe {
            // Keep edit edges legible at any camera setting.
            frame.lens.x = 0.;
            frame.lens.z = 0.;
        }
        queue.write_buffer(&self.frame, 0, bytemuck::bytes_of(&frame));

        // Mesh buffers survive orbit, material changes and timeline playback.
        let capacity = members.map_or(scene.objects.len(), BTreeSet::len);
        let mut draws = Vec::with_capacity(capacity);
        let mut instances = Vec::with_capacity(capacity);
        let mut active_slot = None;
        let mut multiple = false;
        let mut encoder = device.create_command_encoder(&Default::default());
        if frame.light_count[0] != 0 {
            self.response.prepare(device, &mut encoder);
        }
        // Preserve the Arc identity so a viewport redraw also reuses the mesh buffers.
        for (index, object) in visible.chain(
            particles
                .filter(|o| o.visible && !o.mesh.triangles.is_empty())
                .map(|o| (scene.objects.len(), o)),
        ) {
            let colors = object
                .vertex_colors
                .as_ref()
                .map(|v| Arc::as_ptr(v) as usize);
            let coverage = Coverage::new(
                object,
                colors.is_some_and(|id| self.colors[&id].transparent),
            );
            if coverage == Coverage::Invisible {
                continue;
            }
            let key = Arc::as_ptr(&object.mesh) as usize;
            let active = self.selected == Some(index);
            let other = !active && index < scene.objects.len() && self.others.contains(&index);
            multiple |= other;
            if active {
                active_slot = Some(draws.len());
            }
            let selected = active || other;
            let wire =
                self.wireframe && (selected || (self.selected.is_none() && self.others.is_empty()));
            let geometry = self
                .geometry
                .entry(key)
                .or_insert_with(|| Geometry::new(device, &object.mesh));
            geometry.used = true;
            if wire {
                geometry.prepare_edges(device, &object.mesh);
            }
            let (map, mapped_finish) = object
                .texture
                .as_ref()
                .filter(|source| {
                    let limit = device.limits().max_texture_dimension_2d;
                    let valid = |w: u32, h: u32, data: &[u8]| {
                        (1..=limit).contains(&w)
                            && (1..=limit).contains(&h)
                            && data.len() == w as usize * h as usize * 4
                    };
                    source.uv.len() == object.mesh.positions.len()
                        && valid(source.width, source.height, &source.rgba)
                        && source
                            .finish
                            .as_ref()
                            .is_none_or(|f| valid(f.width, f.height, &f.rgba))
                })
                .map_or((None, false), |source| {
                    let id = Arc::as_ptr(source) as usize;
                    let map = self.textures.entry(id).or_insert_with(|| {
                        self.texture_pipelines
                            .upload(device, queue, &mut encoder, source)
                    });
                    map.used = true;
                    (Some(id), source.finish.is_some())
                });
            draws.push(Draw {
                coverage,
                colors,
                mesh: key,
                wire,
                map,
                cast_shadow: object.cast_shadow && coverage == Coverage::Opaque,
                local_faces: 0,
            });
            let model = object.matrix();
            let mut normal = model.inverse().transpose();
            let mat = object.material;
            normal.x_axis.w = mat.alpha_cutoff.unwrap_or(-1.);
            normal.y_axis.w = f32::from(mat.use_texture_alpha);
            // Metallic is unused on glass. Its negative range carries IOR.
            normal.z_axis.w = mat
                .glass
                .map_or(0., |g| geometry.glass_distance(object) / g.distance);
            instances.push(Instance {
                model,
                normal: [normal.x_axis, normal.y_axis, normal.z_axis],
                albedo: mat.color.extend(mat.emission),
                surface: Vec4::new(
                    mat.roughness,
                    mat.glass.map_or(mat.metallic, |g| -g.ior),
                    f32::from(object.smooth) + MAPPED_FINISH * f32::from(mapped_finish),
                    u8::from(selected) as f32,
                ),
                pattern: Vec4::new(mat.pattern as f32, mat.frequency, mat.contrast, mat.opacity),
            });
        }
        // Undo may keep hundreds of old meshes alive. Keep only the visible
        // revision on the GPU, regardless of the size of that history.
        self.geometry
            .retain(|_, g| std::mem::take(&mut g.used) && g.source.strong_count() > 0);
        self.textures
            .retain(|_, t| std::mem::take(&mut t.used) && t.source.strong_count() > 0);
        let bytes = bytemuck::cast_slice(&instances);
        if bytes.len() as u64 > self.instances.size() {
            self.instances = instance_buffer(device, instances.len());
        }
        if !bytes.is_empty() {
            queue.write_buffer(&self.instances, 0, bytes);
        }
        // Camera and material changes leave the local light frusta untouched.
        self.local_maps
            .update(queue, &views, &mut draws, &instances, &self.geometry);
        let casters = draws
            .iter()
            .zip(&instances)
            .filter(|(item, _)| item.cast_shadow)
            .map(|(item, instance)| (self.geometry[&item.mesh].source.clone(), instance.model));
        let mut draw = |pass: &mut wgpu::RenderPass<'_>, mode: Pass| {
            pass.set_vertex_buffer(1, self.instances.slice(..));
            let mut active = None;
            for (item, range) in batches(&draws, mode) {
                if !match mode {
                    Pass::Surface | Pass::Reflection => item.coverage == Coverage::Opaque,
                    Pass::Shadow => item.cast_shadow,
                    Pass::Local(bit) => item.local_faces & bit != 0,
                    Pass::Mask => item.coverage.solid(),
                    Pass::Blended => item.coverage.partial(),
                    Pass::Wire => unreachable!(),
                } {
                    continue;
                }
                if mode == Pass::Reflection
                    && !instances[range.start as usize..range.end as usize]
                        .iter()
                        .any(|i| {
                            i.pattern.x > 0.
                                || i.surface.x < reflections::MAX_ROUGHNESS
                                || i.surface.z >= MAPPED_FINISH
                        })
                {
                    continue;
                }
                if !matches!(mode, Pass::Shadow | Pass::Local(_)) {
                    let textured = item.map.is_some();
                    let colored = item.colors.is_some();
                    if active != Some((textured, colored)) {
                        active = Some((textured, colored));
                        let pipeline = if glass && mode == Pass::Blended {
                            self.transparency
                                .as_mut()
                                .unwrap()
                                .glass_pipeline(device, colored, textured)
                        } else if colored {
                            self.color_pipelines.get(device, mode, textured)
                        } else if matches!(mode, Pass::Mask | Pass::Blended) {
                            &self.transparency.as_ref().unwrap().shading
                                [usize::from(mode == Pass::Blended)][usize::from(textured)]
                        } else if mode == Pass::Reflection {
                            let (pipes, _) = reflections.unwrap();
                            if textured {
                                &pipes.textured
                            } else {
                                &pipes.plain
                            }
                        } else if textured {
                            &self.texture_pipelines.textured
                        } else {
                            &self.shade
                        };
                        let globals = if mode == Pass::Reflection {
                            &reflections.unwrap().1.plain
                        } else {
                            &self.shaded
                        };
                        pass.set_pipeline(pipeline);
                        pass.set_bind_group(0, globals, &[]);
                    }
                    if let Some(id) = item.map {
                        let map = &self.textures[&id];
                        pass.set_bind_group(1, &map.bind, &[]);
                        pass.set_vertex_buffer(2, map.uv.slice(..));
                    }
                    if let Some(id) = item.colors {
                        pass.set_vertex_buffer(
                            2 + u32::from(textured),
                            self.colors[&id].buffer.slice(..),
                        );
                    }
                }
                let geo = &self.geometry[&item.mesh];
                pass.set_vertex_buffer(0, geo.vertices.slice(..));
                pass.set_index_buffer(geo.indices.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..geo.count, 0, range);
            }
        };
        for (index, face) in self
            .local_maps
            .faces
            .iter()
            .enumerate()
            .filter(|(_, face)| face.dirty)
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Local light shadow"),
                depth_stencil_attachment: Some(depth_target(&face.depth, wgpu::StoreOp::Store)),
                ..Default::default()
            });
            pass.set_pipeline(&self.cast_local);
            pass.set_bind_group(0, &face.bind, &[]);
            draw(&mut pass, Pass::Local(1 << index));
        }
        if has_casters && scene.energy > 0. && self.shadow_cache.update(frame.light_proj, casters) {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Sun shadows"),
                depth_stencil_attachment: Some(depth_target(&self.shadow, wgpu::StoreOp::Store)),
                ..Default::default()
            });
            pass.set_pipeline(&self.cast);
            pass.set_bind_group(0, &self.cast_bind, &[]);
            draw(&mut pass, Pass::Shadow);
        }
        {
            let bg = if transparent {
                Vec3::ZERO
            } else {
                scene.background
            }
            .as_dvec3();
            // Secondary geometry needs color and depth. A film matte also
            // needs the multisampled color until its coverage pass finishes.
            let store = if reflections.is_some() || translucent {
                wgpu::StoreOp::Store
            } else {
                wgpu::StoreOp::Discard
            };
            let clear = wgpu::Color {
                r: bg.x,
                g: bg.y,
                b: bg.z,
                a: 0.,
            };
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Studio shading"),
                depth_stencil_attachment: Some(depth_target(
                    &targets.depth,
                    if multiple {
                        wgpu::StoreOp::Store
                    } else {
                        store
                    },
                )),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &targets.samples,
                    resolve_target: if manual {
                        None
                    } else {
                        reflections
                            .map(|(_, s)| &s.radiance)
                            .or_else(|| (!translucent).then_some(&targets.hdr))
                    },
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear),
                        store: if transparent || manual {
                            wgpu::StoreOp::Store
                        } else {
                            store
                        },
                    },
                })],
                ..Default::default()
            });
            if !transparent
                && world.is_some_and(|e| e.visible)
                && let Some(group) = &self.panorama.sky_bind
            {
                pass.set_pipeline(&self.sky);
                pass.set_bind_group(0, group, &[]);
                pass.draw(0..3, 0..1);
            }
            draw(&mut pass, Pass::Surface);
            if mask {
                draw(&mut pass, Pass::Mask);
            }
            if self.wireframe {
                pass.set_pipeline(&self.lines);
                pass.set_bind_group(0, &self.lines_bind, &[]);
                for (item, range) in batches(&draws, Pass::Wire) {
                    if !item.wire {
                        continue;
                    }
                    let geo = &self.geometry[&item.mesh];
                    pass.set_vertex_buffer(0, geo.vertices.slice(..));
                    pass.set_index_buffer(
                        geo.edges.as_ref().unwrap().slice(..),
                        wgpu::IndexFormat::Uint32,
                    );
                    pass.draw_indexed(0..geo.count * 2, 0, range);
                }
            }
        }
        if multiple {
            let pipes = self
                .selection
                .get_or_insert_with(|| SelectionPipelines::new(device));
            if targets.selection.is_none() {
                targets.selection = Some(SelectionMask::new(
                    device,
                    extent,
                    targets,
                    &self.frame,
                    pipes,
                ));
            }
            let mask = targets.selection.as_ref().unwrap();
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Active selection"),
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &targets.depth,
                    depth_ops: None,
                    stencil_ops: None,
                }),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &mask.samples,
                    resolve_target: Some(&mask.resolved),
                    depth_slice: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Discard,
                    },
                })],
                ..Default::default()
            });
            if let Some(slot) = active_slot {
                let item = &draws[slot];
                pass.set_pipeline(pipes.mask(device, item));
                pass.set_bind_group(0, &self.shaded, &[]);
                let geo = &self.geometry[&item.mesh];
                pass.set_vertex_buffer(0, geo.vertices.slice(..));
                pass.set_vertex_buffer(1, self.instances.slice(..));
                if let Some(id) = item.map {
                    let map = &self.textures[&id];
                    pass.set_bind_group(1, &map.bind, &[]);
                    pass.set_vertex_buffer(2, map.uv.slice(..));
                }
                if let Some(id) = item.colors {
                    pass.set_vertex_buffer(
                        2 + u32::from(item.map.is_some()),
                        self.colors[&id].buffer.slice(..),
                    );
                }
                pass.set_index_buffer(geo.indices.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..geo.count, 0, slot as u32..slot as u32 + 1);
            }
        } else {
            targets.selection = None;
        }
        // The reflection pass can discard the multisample target after
        // resolve. Capture opaque coverage before that pass. Layered scenes
        // retain their samples for transparency and resolve coverage later.
        if transparent && !translucent {
            targets.film.as_ref().unwrap().coverage(&mut encoder);
        }
        if let Some((_, screen)) = reflections {
            if let Some((pipe, inputs)) = resolve {
                fullscreen(&mut encoder, &screen.radiance, pipe, inputs);
            }
            let mut pass = screen.begin(&mut encoder, targets, manual);
            draw(&mut pass, Pass::Reflection);
        }
        if !translucent && let Some((pipe, inputs)) = resolve {
            fullscreen(&mut encoder, &targets.hdr, pipe, inputs);
        }
        if let Some(layers) = &targets.transparency {
            let mut pass = layers.begin(&mut encoder, &targets.depth);
            draw(&mut pass, Pass::Blended);
            drop(pass);
            fullscreen(
                &mut encoder,
                &targets.hdr,
                &self.transparency.as_ref().unwrap().resolve[usize::from(glass)],
                &layers.resolve,
            );
            if transparent {
                targets.film.as_ref().unwrap().coverage(&mut encoder);
            }
        }
        if scene.bloom > 0. {
            let pipes = self
                .bloom
                .get_or_insert_with(|| bloom::Pipelines::new(device));
            let filter = targets.bloom_filter.get_or_insert_with(|| {
                bloom::Filter::new(device, pipes, extent, &targets.hdr, &targets.bloom)
            });
            filter.encode(&mut encoder, pipes, &targets.bloom);
        } else {
            targets.bloom_filter = None;
        }
        let output = targets.output.create_view(&Default::default());
        if accumulate {
            let film = targets.film.as_ref().unwrap();
            film.add(&mut encoder, sample.index);
            if sample.index + 1 != sample.count {
                queue.submit([encoder.finish()]);
                return targets.output.clone();
            }
            if sample.linear {
                queue.submit([encoder.finish()]);
                return film.surface.texture().clone();
            }
            film.resolve(&mut encoder, &output);
        } else if let Some(mask) = &targets.selection {
            fullscreen(
                &mut encoder,
                &output,
                &self.selection.as_ref().unwrap().display,
                &mask.display_bind,
            );
        } else {
            fullscreen(&mut encoder, &output, &self.display, &targets.display_bind);
        }
        queue.submit([encoder.finish()]);
        if scene.composite.enabled() {
            self.compositor
                .get_or_insert_with(|| crate::compositor::Compositor::new(device))
                .apply(device, queue, &targets.output, &scene.composite)
        } else {
            self.compositor = None;
            targets.output.clone()
        }
    }
}

fn depth_target(
    view: &wgpu::TextureView,
    store: wgpu::StoreOp,
) -> wgpu::RenderPassDepthStencilAttachment<'_> {
    wgpu::RenderPassDepthStencilAttachment {
        view,
        depth_ops: Some(wgpu::Operations {
            load: wgpu::LoadOp::Clear(1.),
            store,
        }),
        stencil_ops: None,
    }
}

fn fullscreen(
    encoder: &mut wgpu::CommandEncoder,
    view: &wgpu::TextureView,
    pipeline: &wgpu::RenderPipeline,
    group: &wgpu::BindGroup,
) {
    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
            view,
            resolve_target: None,
            depth_slice: None,
            ops: wgpu::Operations {
                load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                store: wgpu::StoreOp::Store,
            },
        })],
        ..Default::default()
    });
    pass.set_pipeline(pipeline);
    pass.set_bind_group(0, group, &[]);
    pass.draw(0..3, 0..1);
}

impl Renderer {
    /// Synchronous export only. The interactive viewport consumes the GPU texture directly.
    pub fn readback(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        texture: &wgpu::Texture,
    ) -> Result<Vec<u8>, String> {
        read_texture(&mut self.readback_buffer, device,queue,texture)
    }
}

pub(crate) fn read_texture(
    cached:&mut Option<wgpu::Buffer>,
    device:&wgpu::Device,
    queue:&wgpu::Queue,
    texture:&wgpu::Texture,
)->Result<Vec<u8>,String>{
        if !matches!(texture.format(), DISPLAY | HDR)
            || !texture.usage().contains(wgpu::TextureUsages::COPY_SRC)
            || texture.sample_count() != 1
            || texture.size().depth_or_array_layers != 1
        {
            return Err("Expected a copyable RGBA8 or RGBA16F render".into());
        }
        let row = texture.width() * if texture.format() == HDR { 8 } else { 4 };
        let stride = row.next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let size = u64::from(stride) * u64::from(texture.height());
        if size > device.limits().max_buffer_size {
            return Err("Image exceeds the GPU readback buffer limit".into());
        }
        // Take ownership while mapping. A failed or timed-out map cannot put
        // a pending buffer back into circulation on the next frame.
        let buffer = cached.take()
            .filter(|b| b.size() == size)
            .unwrap_or_else(|| {
                device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("Export pixels"),
                    size,
                    usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                    mapped_at_creation: false,
                })
            });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: None,
                },
            },
            texture.size(),
        );
        let index = queue.submit([encoder.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        buffer
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |result| {
                let _ = tx.send(result);
            });
        device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(index),
                timeout: Some(Duration::from_secs(30)),
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let result = buffer
            .slice(..)
            .get_mapped_range()
            .map_err(|e| e.to_string())
            .map(|pixels| {
                if row == stride {
                    return pixels.to_vec();
                }
                let mut out = Vec::with_capacity(row as usize * texture.height() as usize);
                for line in pixels.chunks_exact(stride as usize) {
                    out.extend_from_slice(&line[..row as usize]);
                }
                out
            });
        // The buffer view must be dropped before unmap, including on errors.
        buffer.unmap();
        *cached = Some(buffer);
        result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Light;

    #[test]
    fn batches_preserve_order_and_split_only_at_pass_boundaries() {
        let a = Draw {
            coverage: Coverage::Opaque,
            mesh: 1,
            colors: None,
            wire: false,
            cast_shadow: true,
            local_faces: 1,
            map: None,
        };
        let b = Draw { wire: true, ..a };
        let c = Draw {
            map: Some(9),
            local_faces: 3,
            ..b
        };
        let d = Draw {
            cast_shadow: false,
            local_faces: 0,
            ..c
        };
        let draws = [a, b, c, d, Draw { mesh: 2, ..d }, c, a];
        let ranges = |pass| {
            batches(&draws, pass)
                .map(|(_, indices)| indices)
                .collect::<Vec<_>>()
        };
        assert_eq!(ranges(Pass::Surface), [0..2, 2..4, 4..5, 5..6, 6..7]);
        assert_eq!(ranges(Pass::Shadow), [0..3, 3..4, 4..5, 5..7]);
        assert_eq!(ranges(Pass::Local(1)), ranges(Pass::Shadow));
        assert_eq!(ranges(Pass::Local(2)), [0..2, 2..3, 3..4, 4..5, 5..6, 6..7]);
        assert_eq!(ranges(Pass::Wire), [0..1, 1..4, 4..5, 5..6, 6..7]);
        assert_eq!(batches(&[], Pass::Surface).count(), 0);
    }

    #[test]
    fn particles_are_cached_for_one_sample() {
        let mut cache = None;
        let mut scene = Scene::empty();
        assert!(ParticleFrame::sample(&mut cache, &scene).is_none());
        scene.emitter = Emitter::embers();
        let mesh = |slot: &mut Option<ParticleFrame>, scene: &Scene| {
            ParticleFrame::sample(slot, scene).unwrap().mesh.clone()
        };
        let first = mesh(&mut cache, &scene);
        scene.camera.yaw += 0.1;
        scene.exposure = 1.;
        assert!(Arc::ptr_eq(&first, &mesh(&mut cache, &scene)));
        scene.frame += 1;
        let next = mesh(&mut cache, &scene);
        assert_ne!(first, next);
        scene.fps *= 2;
        let faster = mesh(&mut cache, &scene);
        assert_ne!(next, faster);
        scene.emitter.seed += 1;
        assert_ne!(faster, mesh(&mut cache, &scene));
        scene.emitter.enabled = false;
        assert!(ParticleFrame::sample(&mut cache, &scene).is_none());
        assert!(cache.is_none());
    }

    #[test]
    fn local_light_packing_and_flux() {
        let mut scene = Scene::empty();
        let mut light = Light::new(Vec3::ZERO, false, 1.);
        light.power = 4. * std::f32::consts::PI;
        light.color = Vec3::new(1., 0.5, 0.);
        scene.lights.push(Light {
            visible: false,
            ..light
        });
        scene.lights.push(Light { power: 0., ..light });
        assert_eq!(Frame::new(&scene, 1.).light_count[0], 0);
        scene.lights.push(light);
        let frame = Frame::new(&scene, 1.);
        assert_eq!(frame.light_count[0], 1);
        let point = frame.lights[0];
        assert_eq!(point.intensity_outer, light.color.extend(-1.));
        assert_eq!(point.position_radius2.w, light.radius * light.radius);
        for angle in [1., 55., 179.] {
            light.angle = angle;
            let spot = LocalLight::new(&light);
            let outer = spot.intensity_outer.w;
            let inner = spot.direction_inner.w;
            assert!(outer >= 0. && inner > outer && inner < 1.);
            // Integrate the smooth cone using midpoint quadrature.
            let width = (1. - f64::from(outer)) / 512.;
            let sum: f64 = (0..512)
                .map(|i| {
                    let t = ((f64::from(i) + 0.5) * width / f64::from(inner - outer)).min(1.);
                    t * t * (3. - 2. * t)
                })
                .sum();
            let flux = sum * width * std::f64::consts::TAU * f64::from(spot.intensity_outer.x);
            assert!((flux / f64::from(light.power) - 1.).abs() < 0.002);
        }
    }

    #[test]
    fn film_rays_and_shadow_projection() {
        let mut scene = Scene::empty();
        for (aspect, light) in [(1.6, Vec3::Y), (0.6, Vec3::NEG_Y), (1., Vec3::X)] {
            scene.sun = light;
            let frame = Frame::new(&scene, aspect);
            let center = frame.light_proj.project_point3(scene.camera.target);
            assert!(center.truncate().abs().max_element() < 2. / SHADOW_SIZE as f32);
            assert!((center.z - 0.5).abs() < 0.001);
            assert!(
                frame
                    .light_proj
                    .project_point3(scene.camera.target + light)
                    .z
                    < center.z
            );
            for ndc in [glam::Vec2::ZERO, glam::Vec2::new(0.7, -0.8)] {
                let ray = (frame.ray_basis * ndc.extend(0.5).extend(1.))
                    .truncate()
                    .normalize();
                let pixel = frame
                    .view_proj
                    .project_point3(scene.camera.eye() + ray * 3.);
                assert!(pixel.truncate().distance(ndc) < 1e-4);
                assert!(ray.distance(scene.camera.ray(ndc, aspect)) < 1e-5);
            }
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn alternating_worlds_reuse_textures_and_update_shadows() {
        use crate::environment::{Environment, Panorama};
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = Renderer::new(&device);
        let map = |color| Environment::new(Panorama::new(8, 4, vec![color; 32]).unwrap());
        let mut a = Scene::empty();
        a.camera.target = Vec3::ZERO;
        a.camera.yaw = 0.;
        a.camera.pitch = 0.;
        a.grid = false;
        a.energy = 0.;
        a.reflections = true;
        a.local_shadows = true;
        a.lights.push(Light {
            power: 0.01,
            ..Light::new(Vec3::ZERO, true, 1.)
        });
        let mut block = Object::new("Reflector", Mesh::cube(), false);
        block.material.color = Vec3::ONE;
        block.material.metallic = 1.;
        block.material.roughness = 0.12;
        a.objects.push(block);
        a.environment = Some(map(Vec3::X));
        let mut b = a.clone();
        b.environment = Some(map(Vec3::Z));
        b.export_samples = 4;

        let render =
            |r: &mut Renderer, s: &Scene| r.export_pixels(&device, &queue, s, 65, 65).unwrap();
        let views = |r: &Renderer| {
            (
                r.local_maps.faces[0].depth.clone(),
                r.targets
                    .as_ref()
                    .unwrap()
                    .reflections
                    .as_ref()
                    .unwrap()
                    .radiance
                    .clone(),
            )
        };
        let red = render(&mut renderer, &a);
        let first = renderer.panorama.texture.view.clone();
        let shared = views(&renderer);
        assert!(renderer.local_maps.faces[0].dirty);
        let blue = render(&mut renderer, &b);
        let second = renderer.panorama.texture.view.clone();
        assert_ne!(first, second);
        assert_eq!(views(&renderer), shared);
        for pixel in [0, 32 * 65 + 32] {
            let index = pixel * 4;
            assert!(red[index] > red[index + 2]);
            assert!(blue[index] < blue[index + 2]);
        }
        assert_eq!(render(&mut renderer, &a), red);
        assert_eq!(renderer.panorama.texture.view, first);
        assert_eq!(views(&renderer), shared);
        assert!(!renderer.local_maps.faces[0].dirty);

        b.export_samples = 1;
        b.lights[0].position.x += 0.5;
        render(&mut renderer, &b);
        assert_eq!(renderer.panorama.texture.view, second);
        assert!(renderer.local_maps.faces[0].dirty);
        a.lights = b.lights.clone();
        a.objects[0].transform.position.y += 0.2;
        render(&mut renderer, &a);
        assert!(renderer.local_maps.faces[0].dirty);
        assert_eq!(views(&renderer), shared);
        assert!(renderer.spare_world.is_some());
        drop(b);
        render(&mut renderer, &a);
        assert!(renderer.spare_world.is_none());
        assert!(!renderer.local_maps.faces[0].dirty);
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn multi_selection_rims_follow_visibility_and_restore_the_single_view() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = Renderer::new(&device);
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.background = Vec3::splat(0.05);
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.distance = 6.;
        let mut block = Object::new("Left", Mesh::cube(), false);
        block.transform.scale = Vec3::splat(0.7);
        block.transform.position.x = -1.1;
        block.material.color = Vec3::splat(0.3);
        scene.objects.push(block.clone());
        block.name = "Right".into();
        block.transform.position.x = 1.1;
        scene.objects.push(block);
        let image = |r: &mut Renderer, s: &Scene| {
            let t = r.render(&device, &queue, s, 192, 96);
            r.readback(&device, &queue, &t).unwrap()
        };
        let rims = |bytes: &[u8]| {
            let mut counts = [[0usize; 2]; 2];
            for (i, p) in bytes.as_chunks::<4>().0.iter().enumerate() {
                let side = usize::from(i % 192 >= 96);
                for (color, target) in [[255, 166, 41], [56, 214, 255]].iter().enumerate() {
                    if p.iter().zip(target).all(|(a, b)| a.abs_diff(*b) <= 1) {
                        counts[side][color] += 1;
                    }
                }
            }
            counts
        };
        let baseline = image(&mut renderer, &scene);
        let shadows = renderer.shadow_cache.rebuilds;
        renderer.selected = Some(0);
        let warm = image(&mut renderer, &scene);
        assert!(rims(&warm)[0][0] > 20);
        renderer.others = Arc::new(BTreeSet::from([1]));
        let both = image(&mut renderer, &scene);
        let [[left, no_blue], [no_gold, right]] = rims(&both);
        assert!(left > 20 && right > 20 && no_blue == 0 && no_gold == 0);
        for (a, b) in warm
            .as_chunks::<768>()
            .0
            .iter()
            .zip(both.as_chunks::<768>().0)
        {
            assert_eq!(&a[..384], &b[..384]);
        }
        renderer.wireframe = true;
        let wire = image(&mut renderer, &scene);
        assert!(
            wire.as_chunks::<768>()
                .0
                .iter()
                .zip(both.as_chunks::<768>().0)
                .any(|(a, b)| a[384..] != b[384..])
        );
        renderer.wireframe = false;
        renderer.others = Arc::default();
        assert_eq!(image(&mut renderer, &scene), warm);
        assert!(renderer.targets.as_ref().unwrap().selection.is_none());
        renderer.selected = None;
        assert_eq!(image(&mut renderer, &scene), baseline);
        assert_eq!(renderer.shadow_cache.rebuilds, shadows);

        renderer.selected = Some(1);
        renderer.others = Arc::new(BTreeSet::from([0]));
        scene.reflections = true;
        let n = scene.objects[1].mesh.positions.len();
        let colors = Arc::new(vec![Vec4::ONE; n]);
        let texture = Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255; 4],
            uv: vec![glam::Vec2::ZERO; n],
            finish: None,
        });
        for (colored, textured) in [(true, false), (false, true), (true, true)] {
            scene.objects[1].texture = textured.then(|| texture.clone());
            scene.objects[1].vertex_colors = colored.then(|| colors.clone());
            let counts = rims(&image(&mut renderer, &scene));
            assert!(counts[0][1] > 20 && counts[1][0] > 20);
        }
        scene.objects[1].material.opacity = 0.4;
        let counts = rims(&image(&mut renderer, &scene));
        assert!(counts[0][1] > 20 && counts[1][0] > 20);
        scene.objects[1].material.opacity = 1.;
        // The rear cube peeks out to the right of the nearer cyan cube.
        scene.objects[1].transform.position = Vec3::new(-0.7, 0., -2.);
        let counts = rims(&image(&mut renderer, &scene));
        assert!(counts[0][1] > 20 && counts[0][0] > 20);
        // Place the active cube wholly inside the other's projected silhouette.
        scene.objects[1].transform.position = Vec3::new(-1.4, 0., -2.);
        scene.objects[1].transform.scale = Vec3::splat(0.3);
        let counts = rims(&image(&mut renderer, &scene));
        assert!(counts[0][1] > 20 && counts[0][0] == 0);
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn offscreen_studio() {
        let adapter =
            pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))
                .unwrap();
        let (device, queue) =
            pollster::block_on(adapter.request_device(&Default::default())).unwrap();
        let mut renderer = Renderer::new(&device);
        check_readback_reuse(&mut renderer, &device, &queue);
        let mut render = |scene: &Scene, w, h| {
            let texture = renderer.render(&device, &queue, scene, w, h);
            let bytes = renderer.readback(&device, &queue, &texture).unwrap();
            assert_eq!(bytes.len(), w as usize * h as usize * 4);
            assert!(bytes.as_chunks::<4>().0.iter().all(|p| p[3] == 255));
            bytes
        };
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.background = Vec3::new(1., 0., 0.);
        assert!(
            render(&scene, 97, 53)
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| *p == [255, 0, 0, 255])
        );
        let mut studio = Scene::default();
        let image = render(&studio, 181, 121);
        assert!(
            image
                .as_chunks::<4>()
                .0
                .iter()
                .any(|p| p[0] > 150 && p[0] > p[2])
        );
        assert_eq!(image, render(&studio, 181, 121));
        studio.energy = 0.;
        assert_ne!(image, render(&studio, 181, 121));
        studio.ambient = 0.;
        let dark = render(&studio, 181, 121);
        studio.objects[0].material.emission = 4.;
        let bright = render(&studio, 181, 121);
        assert_ne!(dark, bright);
        studio.bloom = 0.6;
        assert_ne!(bright, render(&studio, 181, 121));

        let mut studio = Scene::default();
        let snapshot = |renderer: &mut Renderer, scene: &Scene| {
            let texture = renderer.render(&device, &queue, scene, 181, 121);
            renderer.readback(&device, &queue, &texture).unwrap()
        };
        renderer.selected = Some(0);
        let outline = snapshot(&mut renderer, &studio);
        let amber = outline
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| p[0] == 255 && p[1].abs_diff(166) <= 1 && p[2].abs_diff(41) <= 1)
            .count();
        assert!(amber > 20 && amber < 600);
        renderer.wireframe = true;
        let wire = snapshot(&mut renderer, &studio);
        assert_ne!(wire, outline);
        renderer.selected = None;
        assert_ne!(wire, snapshot(&mut renderer, &studio));
        renderer.wireframe = false;
        assert_eq!(image, snapshot(&mut renderer, &studio));
        let baseline = renderer.shadow_cache.rebuilds;
        let mut unshadowed = studio.clone();
        for o in &mut unshadowed.objects {
            o.cast_shadow = false;
        }
        let clear = snapshot(&mut renderer, &unshadowed);
        assert_ne!(image, clear);
        assert_eq!(image, snapshot(&mut renderer, &studio));
        assert_eq!(renderer.shadow_cache.rebuilds, baseline);
        let mut changed = studio.clone();
        changed.objects[0].material.roughness = 0.8;
        snapshot(&mut renderer, &changed);
        assert_eq!(renderer.shadow_cache.rebuilds, baseline);
        changed.objects[0].transform.position.x += 0.3;
        snapshot(&mut renderer, &changed);
        changed.objects[0].cast_shadow = false;
        snapshot(&mut renderer, &changed);
        changed.sun.x += 0.15;
        snapshot(&mut renderer, &changed);
        assert_eq!(renderer.shadow_cache.rebuilds, baseline + 3);
        assert_eq!(image, snapshot(&mut renderer, &studio));
        let undo = studio.clone();
        for vertex in &mut Arc::make_mut(&mut studio.objects[0].mesh).positions {
            vertex.y *= 0.6;
        }
        assert_ne!(image, snapshot(&mut renderer, &studio));
        assert_eq!(renderer.geometry.len(), studio.objects.len());
        assert_eq!(image, snapshot(&mut renderer, &undo));
        studio.emitter = crate::effects::Emitter::embers();
        let sparks = snapshot(&mut renderer, &studio);
        let particle_key = Arc::as_ptr(&renderer.particles.as_ref().unwrap().batch.mesh) as usize;
        let vertices = renderer.geometry[&particle_key].vertices.clone();
        assert_eq!(sparks, snapshot(&mut renderer, &studio));
        assert_eq!(vertices, renderer.geometry[&particle_key].vertices);
        studio.frame += 8;
        assert_ne!(sparks, snapshot(&mut renderer, &studio));
        assert!(!renderer.geometry.contains_key(&particle_key));
        studio.frame -= 8;
        assert_eq!(sparks, snapshot(&mut renderer, &studio));
        check_local_lights(&mut renderer, &device, &queue);
        local::tests::check_local_shadows(&mut renderer, &device, &queue);
        check_surface_patterns(&mut renderer, &device, &queue);
        check_lens(&mut renderer, &device, &queue);
        check_albedo_maps(&mut renderer, &device, &queue);
        check_finish_maps(&mut renderer, &device, &queue);
        check_instancing(&mut renderer, &device, &queue);
        reflections::tests::check_reflections(&mut renderer, &device, &queue);
        transparency::tests::check_layers(&mut renderer, &device, &queue);
        colors::tests::check_colors(&mut renderer, &device, &queue);
        bloom::tests::check_glow(&mut renderer, &device, &queue);
    }

    fn check_instancing(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.camera.yaw = 0.;
        let cube = Object::new("Block", Mesh::cube(), false);
        for i in 0..5 {
            let mut block = cube.clone();
            block.transform.position = Vec3::new(i as f32 - 2., 0.5, 0.);
            block.transform.scale = Vec3::splat(0.42);
            block.material.color = Vec3::AXES[i % 3];
            block.cast_shadow = i != 2;
            scene.objects.push(block);
        }
        let mut floor = Object::new("Floor", Mesh::plane(), false);
        floor.transform.scale = Vec3::splat(4.);
        scene.objects.push(floor);
        let mut separate = scene.clone();
        for object in &mut separate.objects {
            object.mesh = Arc::new((*object.mesh).clone());
        }
        let snapshot = |renderer: &mut Renderer, scene: &Scene| {
            let texture = renderer.render(device, queue, scene, 181, 121);
            renderer.readback(device, queue, &texture).unwrap()
        };
        for (selected, wire) in [
            (None, false),
            (Some(1), false),
            (Some(1), true),
            (None, true),
        ] {
            renderer.selected = selected;
            renderer.wireframe = wire;
            let expected = snapshot(renderer, &separate);
            assert_eq!(renderer.geometry.len(), 6);
            assert_eq!(snapshot(renderer, &scene), expected);
            assert_eq!(renderer.geometry.len(), 2);
        }
        renderer.wireframe = false;
        let rebuilds = renderer.shadow_cache.rebuilds;
        scene.objects[2].transform.position.y += 0.5;
        snapshot(renderer, &scene);
        assert_eq!(renderer.shadow_cache.rebuilds, rebuilds);
        scene.objects[4].transform.position.y += 0.5;
        snapshot(renderer, &scene);
        assert_eq!(renderer.shadow_cache.rebuilds, rebuilds + 1);
    }

    fn check_readback_reuse(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.background = Vec3::X;
        let red = renderer.render(device, queue, &scene, 64, 17);
        assert!(renderer.readback_buffer.is_none());
        let first = renderer.readback(device, queue, &red).unwrap();
        assert_eq!(first, [255, 0, 0, 255].repeat(64 * 17));
        let buffer = renderer.readback_buffer.as_ref().unwrap().clone();
        scene.background = Vec3::Y;
        let green = renderer.render(device, queue, &scene, 64, 17);
        assert_eq!(
            renderer.readback(device, queue, &green).unwrap(),
            [0, 255, 0, 255].repeat(64 * 17)
        );
        assert_eq!(renderer.readback_buffer.as_ref(), Some(&buffer));
        // Width 63 uses the same padded stride; stale padding must not escape.
        let narrow = renderer.render(device, queue, &scene, 63, 17);
        assert_eq!(
            renderer.readback(device, queue, &narrow).unwrap(),
            [0, 255, 0, 255].repeat(63 * 17)
        );
        assert_eq!(renderer.readback_buffer.as_ref(), Some(&buffer));
        let wider = renderer.render(device, queue, &scene, 65, 17);
        assert_eq!(
            renderer.readback(device, queue, &wider).unwrap(),
            [0, 255, 0, 255].repeat(65 * 17)
        );
        assert_ne!(renderer.readback_buffer.as_ref(), Some(&buffer));
        assert_eq!(renderer.readback_buffer.as_ref().unwrap().size(), 512 * 17);
    }

    fn check_albedo_maps(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        use glam::Vec2;
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.energy = 0.;
        scene.ambient = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.distance = 4.;
        let mut left = Object::new("Mapped plane", Mesh::plane(), false);
        left.transform.rotation.x = 90.;
        left.transform.position.x = -0.52;
        left.transform.scale = Vec3::splat(0.46);
        left.material.color = Vec3::ONE;
        left.material.emission = 1.;
        left.texture = Some(Arc::new(Texture {
            width: 2,
            height: 2,
            rgba: vec![128, 0, 0, 0, 0, 128, 0, 255, 0, 128, 0, 255, 128, 0, 0, 0],
            uv: vec![Vec2::splat(0.25); 4],
            finish: None,
        }));
        let mut right = left.clone();
        right.transform.position.x = 0.52;
        Arc::make_mut(right.texture.as_mut().unwrap())
            .uv
            .fill(Vec2::new(1.75, -0.75));
        scene.objects.extend([left, right]);
        let render = |renderer: &mut Renderer, scene: &Scene| {
            let image = renderer.render(device, queue, scene, 129, 129);
            let rgba = renderer.readback(device, queue, &image).unwrap();
            let pixels = rgba.as_chunks::<4>().0;
            [pixels[64 * 129 + 33], pixels[64 * 129 + 95]]
        };
        let [red, green] = render(renderer, &scene);
        assert!(red[0].abs_diff(128) <= 1 && red[1] == 0 && red[3] == 255);
        assert!(green[1].abs_diff(128) <= 1 && green[0] == 0);
        assert_eq!(renderer.geometry.len(), 1);
        assert_eq!(renderer.textures.len(), 2);
        assert_eq!([red, green], render(renderer, &scene));

        // Minification of an odd-sized map must include the edge texels.
        // Equal red, green and blue energy averages to 1/3 linear, sRGB 156.
        let undo = scene.clone();
        scene.objects[0].texture = Some(Arc::new(Texture {
            width: 3,
            height: 1,
            rgba: vec![255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255],
            uv: vec![Vec2::ZERO, Vec2::X * 512., Vec2::ONE * 512., Vec2::Y * 512.],
            finish: None,
        }));
        scene.objects[1].texture = None;
        let [gray, white] = render(renderer, &scene);
        assert!(gray[..3].iter().all(|v| v.abs_diff(156) <= 2));
        assert_eq!(white, [255; 4]);
        assert_eq!(renderer.textures.len(), 1);
        assert_eq!([red, green], render(renderer, &undo));
    }

    fn check_finish_maps(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        use crate::texture::FinishMap;
        use glam::Vec2;

        let mut scene = Scene::empty();
        scene.grid = false;
        scene.energy = 1.;
        scene.ambient = 0.1;
        scene.sun = Vec3::new(0.2, 0.1, 1.);
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.distance = 4.;
        let mut card = Object::new("Surface chart", Mesh::plane(), false);
        card.transform.rotation.x = 90.;
        card.cast_shadow = false;
        card.material.color = Vec3::new(0.5, 0.25, 0.06);
        card.material.roughness = 0.8;
        card.material.metallic = 0.75;
        // Repeat to the first texel. Its red and alpha must have no effect.
        card.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255; 4],
            uv: vec![Vec2::new(1.25, 0.5); 4],
            finish: Some(Arc::new(FinishMap {
                width: 2,
                height: 1,
                rgba: vec![0, 128, 64, 0, 255, 255, 255, 255],
            })),
        }));
        let mut center = |object: Object| {
            scene.objects = vec![object];
            let image = renderer.render(device, queue, &scene, 65, 65);
            renderer
                .readback(device, queue, &image)
                .unwrap()
                .as_chunks::<4>()
                .0[32 * 65 + 32]
        };
        let mut reference = card.clone();
        Arc::make_mut(reference.texture.as_mut().unwrap()).finish = None;
        let unmapped = center(reference.clone());
        reference.material.roughness *= 128. / 255.;
        reference.material.metallic *= 64. / 255.;
        assert!(center(reference.clone())[0].abs_diff(unmapped[0]) > 10);
        for colored in [false, true] {
            for (opacity, cutoff, glass) in [
                (1., None, false),
                (1., Some(0.5), false),
                (0.5, None, false),
                (1., None, true),
            ] {
                for object in [&mut card, &mut reference] {
                    object.vertex_colors = colored.then(|| Arc::new(vec![Vec4::ONE; 4]));
                    object.material.opacity = opacity;
                    object.material.alpha_cutoff = cutoff;
                    object.material.use_texture_alpha = cutoff.is_some();
                    object.material.glass = glass.then(Default::default);
                }
                let actual = center(card.clone());
                let expected = center(reference.clone());
                assert!(
                    actual
                        .into_iter()
                        .zip(expected)
                        .all(|(a, b)| a.abs_diff(b) <= 2),
                    "mapped {actual:?}, scalar {expected:?}, colored {colored}, opacity {opacity}, cutoff {cutoff:?}, glass {glass}"
                );
            }
        }
    }

    fn check_lens(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        // A front-facing emissive checkerboard has no shading variation.
        // The whole plane, corners included, is at one axial distance.
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.energy = 0.;
        scene.ambient = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.distance = 4.;
        let mut board = Object::new("Focus chart", Mesh::plane(), false);
        board.transform.rotation.x = 90.;
        board.transform.scale = Vec3::splat(2.);
        board.material.emission = 1.;
        board.material.pattern = 3;
        board.material.frequency = 16.;
        board.material.contrast = 1.;
        scene.objects.push(board);
        const SIZE: usize = 153;
        let render = |renderer: &mut Renderer, scene: &Scene| {
            let image = renderer.render(device, queue, scene, SIZE as u32, SIZE as u32);
            let bytes = renderer.readback(device, queue, &image).unwrap();
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| p[0])
                .collect::<Vec<_>>()
        };
        let detail = |samples: &[u8]| {
            samples
                .as_chunks::<SIZE>()
                .0
                .iter()
                .flat_map(|row| row.windows(2))
                .map(|pair| u64::from(pair[0].abs_diff(pair[1])).pow(2))
                .sum::<u64>()
        };
        let original = render(renderer, &scene);
        assert!(detail(&original) > 0);
        scene.focus = scene.camera.distance;
        assert_eq!(original, render(renderer, &scene));
        scene.aperture = 1.;
        assert_eq!(original, render(renderer, &scene));
        for focus in [2., 8.] {
            scene.focus = focus;
            let blurred = render(renderer, &scene);
            assert!(detail(&blurred) < detail(&original) * 9 / 10);
        }
        scene.aperture = 0.;
        scene.objects.clear();
        scene.background = Vec3::splat(0.5);
        let flat = render(renderer, &scene);
        scene.vignette = 1.;
        let vignette = render(renderer, &scene);
        let middle = SIZE * SIZE / 2;
        assert_eq!(flat[middle], vignette[middle]);
        assert!(vignette[0] < vignette[SIZE / 2] && vignette[SIZE / 2] < vignette[middle]);
        renderer.wireframe = true;
        assert_eq!(flat, render(renderer, &scene));
        renderer.wireframe = false;
    }

    fn check_surface_patterns(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.camera.target = Vec3::ZERO;
        scene.camera.distance = 4.;
        scene.camera.pitch = 1.2;
        scene
            .objects
            .push(Object::new("Sample", Mesh::plane(), false));
        let render = |renderer: &mut Renderer, scene: &Scene| {
            let texture = renderer.render(device, queue, scene, 137, 137);
            renderer.readback(device, queue, &texture).unwrap()
        };
        let plain = render(renderer, &scene);
        scene.objects[0].material.frequency = 1.5;
        scene.objects[0].material.contrast = 1.;
        assert_eq!(plain, render(renderer, &scene));
        let mut finishes = Vec::new();
        for kind in 1..=4 {
            scene.objects[0].material.pattern = kind;
            scene.objects[0].material.contrast = 0.;
            assert_eq!(plain, render(renderer, &scene));
            scene.objects[0].material.contrast = 1.;
            scene.objects[0].material.frequency = 1.5;
            let sample = render(renderer, &scene);
            assert_ne!(plain, sample);
            assert!(!finishes.contains(&sample));
            scene.objects[0].material.frequency = 3.;
            assert_ne!(sample, render(renderer, &scene));
            finishes.push(sample);
        }
        scene.objects[0].material.pattern = 0;
        assert_eq!(plain, render(renderer, &scene));
    }

    fn check_local_lights(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.background = Vec3::ZERO;
        scene.energy = 0.;
        scene.ambient = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.camera.distance = 4.;
        scene.camera.pitch = 0.8;
        scene
            .objects
            .push(Object::new("Receiver", Mesh::plane(), false));
        let render = |renderer: &mut Renderer, scene: &Scene| {
            let texture = renderer.render(device, queue, scene, 97, 97);
            renderer.readback(device, queue, &texture).unwrap()
        };
        let center = |bytes: &[u8]| bytes.as_chunks::<4>().0[48 * 97 + 48];
        let dark = render(renderer, &scene);
        assert_eq!(center(&dark), [0, 0, 0, 255]);
        let red = Light {
            position: Vec3::Y,
            color: Vec3::X,
            power: 12.,
            radius: 0.05,
            direction: Vec3::NEG_Y,
            angle: 0.,
            visible: true,
        };
        scene.lights.push(Light {
            visible: false,
            ..red
        });
        assert_eq!(render(renderer, &scene), dark);
        scene.lights[0] = red;
        let near = center(&render(renderer, &scene));
        assert!(near[0] > 60 && near[1] == 0 && near[2] == 0);
        scene.lights[0].position.y = 2.;
        let far = center(&render(renderer, &scene));
        assert!(far[0] > 0 && far[0] < near[0]);
        scene.lights[0].radius = 3.;
        assert!(center(&render(renderer, &scene))[0] < far[0]);
        scene.lights[0] = Light {
            angle: 45.,
            direction: Vec3::Y,
            ..red
        };
        assert_eq!(render(renderer, &scene), dark);
        scene.lights[0].direction = Vec3::NEG_Y;
        assert!(center(&render(renderer, &scene))[0] > near[0]);
        scene.lights.push(Light {
            color: Vec3::Z,
            ..red
        });
        let mixed = center(&render(renderer, &scene));
        assert!(mixed[0] > near[0] && mixed[1] == 0 && mixed[2] > 60);
    }
}
