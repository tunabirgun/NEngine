use super::*;
use bytemuck::{Pod, Zeroable};
use glam::Vec4;
use std::{mem::size_of_val, sync::mpsc, time::Duration};
use wgpu::util::DeviceExt;

mod uploads;

pub(super) const SHADER: &str = concat!(
    include_str!("../materials.wgsl"),
    "\n",
    include_str!("../ggx.wgsl"),
    "\n",
    include_str!("bsdf.wgsl"),
    "\n",
    include_str!("glass.wgsl"),
    "\n",
    include_str!("../environment.wgsl"),
    "\n",
    include_str!("coverage.wgsl"),
    "\n",
    include_str!("integrate.wgsl")
);

const GROUP: u32 = 8; // Both compute shaders use 8 × 8 workgroups.

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Parameters {
    eye: Vec4,
    right: Vec4,
    up: Vec4,
    forward: Vec4,
    sky: Vec4,
    sun: Vec4,
    lens: Vec4,
    extent: [u32; 4],
    tile: [u32; 4],
    lights: [crate::gpu::LocalLight; 8],
    environment: Vec4,
    distribution: [u32; 4],
}
impl Parameters {
    fn camera(scene: &Scene, options: Options) -> Self {
        let [w, h] = options.size;
        let camera = scene.camera;
        let (right, up) = camera.axes();
        let slope = (camera.fov.to_radians() * 0.5).tan();
        let eye = camera.eye();
        let (sin_radius, cos_radius) = scene.sun_radius().sin_cos();
        let mut lights = [crate::gpu::LocalLight::zeroed(); 8];
        let mut count = 0;
        for light in scene.lights.iter().filter(|l| l.visible && l.power > 0.) {
            lights[count] = crate::gpu::LocalLight::new(light);
            count += 1;
        }
        Self {
            eye: eye.extend(f32::from(options.denoise)),
            right: (right * slope * (w as f32 / h as f32)).extend(sin_radius),
            up: (up * slope).extend(cos_radius),
            forward: (camera.target - eye)
                .normalize()
                .extend(options.samples as f32),
            sky: scene.background.extend(scene.ambient),
            sun: scene.sun.normalize().extend(scene.energy),
            lens: Vec4::new(
                scene.aperture * 0.12 * slope * camera.distance,
                scene.focus,
                scene.vignette,
                scene.fog,
            ),
            extent: [w, h, options.bounces, count as u32],
            tile: [0; 4],
            lights,
            distribution: [0; 4],
            environment: crate::environment::settings(scene.environment.as_ref()),
        }
    }

    fn rows(&self, samples: u32, row_limit: u32) -> u32 {
        let [width, height, bounces, lights] = self.extent;
        // Each bounce can cast a ray plus one shadow ray per active light.
        // Keep the existing 128K-path tiles for a four-bounce shot with
        // a sun and one local light. Shorten heavier tiles down to one row.
        const PATHS: u32 = 128 * 1024;
        let rays_per_path = bounces * (1 + lights + u32::from(self.sun.w > 0.))
            + bounces.saturating_sub(1).min(self.distribution[3]);
        let paths = PATHS.min(PATHS * 12 / rays_per_path);
        (paths / (width * samples)).clamp(1, height.min(row_limit))
    }
}

/// Tiles span the frame width. Only the row count can shrink to fit the device.
fn check_limits(limits: &wgpu::Limits, size: [u32; 2], inputs: &[&[u8]]) -> Result<u32, String> {
    if limits.max_compute_invocations_per_workgroup < GROUP * GROUP
        || limits.max_compute_workgroup_size_x < GROUP
        || limits.max_compute_workgroup_size_y < GROUP
        || limits.max_compute_workgroup_size_z == 0
    {
        return Err("Path tracing requires compute support for 8 × 8 workgroups".into());
    }
    if limits.max_bind_groups == 0
        || limits.max_bindings_per_bind_group < 10
        || limits.max_sampled_textures_per_shader_stage == 0
        || limits.max_samplers_per_shader_stage == 0
        || limits.max_non_sampler_bindings < 9
        || limits.max_buffers_and_acceleration_structures_per_shader_stage < 8
        || limits.max_storage_buffers_per_shader_stage < 7
        || limits.max_uniform_buffers_per_shader_stage == 0
        || limits
            .max_uniform_buffer_binding_size
            .min(limits.max_buffer_size)
            < size_of::<Parameters>() as u64
    {
        return Err("Path tracing requires seven storage buffers and one camera uniform buffer in a single compute bind group".into());
    }
    let [w, h] = size;
    let span = limits
        .max_compute_workgroups_per_dimension
        .saturating_mul(GROUP);
    if w > span {
        return Err(format!(
            "This adapter supports trace tiles up to {span} pixels wide. Reduce the image width."
        ));
    }
    let max_size = limits
        .max_storage_buffer_binding_size
        .min(limits.max_buffer_size);
    if u64::from(w) * u64::from(h) * 16 > max_size {
        return Err(format!(
            "The image exceeds the adapter's {} pixel trace buffer. Reduce the resolution.",
            max_size / 16
        ));
    }
    if inputs.iter().any(|v| v.len() as u64 > max_size) {
        return Err("Trace geometry or textures exceed the adapter's buffer limit. Hide objects or simplify the scene.".into());
    }
    Ok(span)
}

pub(super) struct Kernel {
    filter: std::sync::OnceLock<Result<filter::Filter, String>>,
    pose_buffers: [wgpu::Buffer; 3],
    indices: wgpu::Buffer,
    pipeline: wgpu::ComputePipeline,
    bindings: wgpu::BindGroup,
    params: Parameters,
    row_limit: u32,
    uniform: wgpu::Buffer,
    sums: wgpu::Buffer,
    guides: wgpu::Buffer,
    transfer: wgpu::Buffer,
}
fn wait(device: &wgpu::Device, submission: wgpu::SubmissionIndex) -> Result<(), String> {
    device
        .poll(wgpu::PollType::Wait {
            submission_index: Some(submission),
            timeout: Some(Duration::from_secs(30)),
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}
impl Kernel {
    pub(super) fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        options: Options,
        geometry: &mut geometry::Geometry,
        sequence: bool,
    ) -> Result<Self, String> {
        use wgpu::BufferUsages as Usage;
        let mut params = Parameters::camera(scene, options);
        // Append the optional sampling table without requiring another
        // storage binding or displacing texture offsets. If the combined
        // buffer would exceed the device limit, keep BSDF-only sampling.
        if options.bounces > 1
            && let Some(env) = scene.environment.as_ref()
            && env.strength > 0.
            && let Some(table) = importance::distribution(env.map())
        {
            let len = geometry.texels.len();
            let bytes = (len + table.entries.len() * 3) as u64 * 4;
            let limits = device.limits();
            if bytes
                <= limits
                    .max_buffer_size
                    .min(limits.max_storage_buffer_binding_size)
            {
                params.distribution = [table.width, table.height, len as u32, table.depths];
                geometry
                    .texels
                    .extend_from_slice(table.entries.as_flattened());
            }
        }
        let [w, h] = options.size;
        let bytes = u64::from(w) * u64::from(h) * 16;
        let inputs: [&[u8]; 5] = [
            bytemuck::cast_slice(&geometry.nodes),
            bytemuck::cast_slice(&geometry.indices),
            bytemuck::cast_slice(&geometry.vertices),
            bytemuck::cast_slice(&geometry.surfaces),
            bytemuck::cast_slice(&geometry.texels),
        ];
        let row_limit = check_limits(&device.limits(), options.size, &inputs)?;
        let errors = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Light transport"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        // Material assignments stay fixed for the entire clip. Specializing
        // keeps ordinary films on the short any-hit shadow path.
        let glass = scene
            .objects
            .iter()
            .any(|o| o.visible && o.material.glass.is_some());
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Path tracing"),
            layout: None,
            module: &shader,
            entry_point: Some("trace"),
            compilation_options: wgpu::PipelineCompilationOptions {
                constants: &[
                    ("glass_enabled", f64::from(glass)),
                    ("transparent_film", f64::from(scene.transparent_background)),
                ],
                ..Default::default()
            },
            cache: None,
        });
        if let Some(e) = pollster::block_on(errors.pop()) {
            return Err(e.to_string());
        }
        let memory = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("Camera and lights"),
            contents: bytemuck::bytes_of(&params),
            usage: Usage::UNIFORM | Usage::COPY_DST,
        });
        let mut buffers = inputs.into_iter().enumerate().map(|(i, contents)| {
            if sequence && i == 0 {
                // A new partition can have more leaves. Bound slack to
                // 25 percent and stay within the existing device budget.
                let capacity = (geometry.nodes.len() * 5 / 4).min(geometry.indices.len() * 2 - 1);
                let limits = device.limits();
                let limit = limits
                    .max_buffer_size
                    .min(limits.max_storage_buffer_binding_size);
                let bytes = (capacity * size_of::<bvh::Node>()) as u64;
                if bytes <= limit && bytes > contents.len() as u64 {
                    return device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("Animated hierarchy"),
                        size: bytes,
                        usage: Usage::STORAGE | Usage::COPY_DST,
                        mapped_at_creation: false,
                    });
                }
            }
            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Trace scene"),
                contents,
                usage: Usage::STORAGE | Usage::COPY_DST,
            })
        });
        let storage: [wgpu::Buffer; 5] = std::array::from_fn(|_| buffers.next().unwrap());
        let buffer = |label, usage| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: bytes,
                usage,
                mapped_at_creation: false,
            })
        };
        let sums = buffer("Accumulated paths", Usage::STORAGE | Usage::COPY_SRC);
        let guides = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("First-hit guides"),
            size: if options.denoise { bytes } else { 16 },
            usage: Usage::STORAGE,
            mapped_at_creation: false,
        });
        let transfer = buffer("Path trace readback", Usage::COPY_DST | Usage::MAP_READ);
        let world = crate::environment::Texture::upload(
            device,
            scene.environment.as_ref().map(|e| (queue, e)),
            false,
        );
        let mut entries: Vec<_> = std::iter::once(&uniform)
            .chain(&storage)
            .chain([&sums, &guides])
            .enumerate()
            .map(|(i, b)| wgpu::BindGroupEntry {
                binding: i as u32,
                resource: b.as_entire_binding(),
            })
            .collect();
        entries.push(wgpu::BindGroupEntry {
            binding: 8,
            resource: wgpu::BindingResource::TextureView(&world.view),
        });
        entries.push(wgpu::BindGroupEntry {
            binding: 9,
            resource: wgpu::BindingResource::Sampler(&world.sampler),
        });
        let bindings = device.create_bind_group(&wgpu::BindGroupDescriptor {
            layout: &pipeline.get_bind_group_layout(0),
            label: Some("Path trace scene"),
            entries: &entries,
        });
        let rejected = pollster::block_on(validation.pop());
        let exhausted = pollster::block_on(memory.pop());
        if let Some(e) = rejected.or(exhausted) {
            return Err(format!(
                "Unable to prepare the trace scene. Try fewer objects or a smaller resolution. {e}"
            ));
        }
        if storage[0].size() > inputs[0].len() as u64 {
            queue.write_buffer(&storage[0], 0, inputs[0]);
        }
        Ok(Self {
            filter: Default::default(),
            indices: storage[1].clone(),
            pose_buffers: [storage[0].clone(), storage[2].clone(), storage[3].clone()],
            pipeline,
            bindings,
            params,
            row_limit,
            uniform,
            sums,
            guides,
            transfer,
        })
    }
    pub(super) fn node_capacity(&self) -> usize {
        self.pose_buffers[0].size() as usize / size_of::<bvh::Node>()
    }
    pub(super) fn pose(
        &mut self,
        queue: &wgpu::Queue,
        pose: &Scene,
        options: Options,
        changed: Option<&geometry::Geometry>,
        reordered: bool,
    ) -> Result<(), String> {
        let mut params = Parameters::camera(pose, options);
        params.distribution = self.params.distribution;
        self.params = params;
        if let Some(geometry) = changed {
            let [nodes, vertices, surfaces] = &self.pose_buffers;
            // Check the whole live prefix before queuing any partial writes.
            // An animated hierarchy may have unused capacity after the last node.
            if nodes.size() < size_of_val(&geometry.nodes[..]) as u64
                || vertices.size() < size_of_val(&geometry.vertices[..]) as u64
                || surfaces.size() < size_of_val(&geometry.surfaces[..]) as u64
                || self.indices.size() < size_of_val(&geometry.indices[..]) as u64
            {
                return Err("Geometry size changed during exposure".into());
            }
            if reordered {
                queue.write_buffer(&self.indices, 0, bytemuck::cast_slice(&geometry.indices));
            }
            uploads::nodes(
                &geometry.nodes,
                geometry.node_updates(),
                reordered,
                |at, bytes| {
                    queue.write_buffer(nodes, at, bytes);
                },
            );
            uploads::ranges(
                &geometry.vertices,
                geometry.vertex_updates().iter().cloned(),
                |at, bytes| {
                    queue.write_buffer(vertices, at, bytes);
                },
            );
            queue.write_buffer(surfaces, 0, bytemuck::cast_slice(&geometry.surfaces));
        }
        Ok(())
    }
    pub(super) fn batch(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        first: u32,
        count: u32,
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        let [width, height, _, _] = self.params.extent;
        // Keep each submission bounded even for interactive cancellation.
        let rows = self.params.rows(count, self.row_limit);
        let mut in_flight = 0;
        for y in (0..height).step_by(rows as usize) {
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let n = rows.min(height - y);
            self.params.tile = [y, n, first, count];
            queue.write_buffer(&self.uniform, 0, bytemuck::bytes_of(&self.params));
            let mut enc = device.create_command_encoder(&Default::default());
            {
                let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
                pass.set_pipeline(&self.pipeline);
                pass.set_bind_group(0, &self.bindings, &[]);
                pass.dispatch_workgroups(width.div_ceil(GROUP), n.div_ceil(GROUP), 1);
            }
            let index = queue.submit([enc.finish()]);
            in_flight += 1;
            if in_flight == 4 || y + n == height {
                wait(device, index)?;
                in_flight = 0;
            }
        }
        Ok(())
    }
    pub(super) fn read(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        done: u32,
        final_image: bool,
    ) -> Result<Image, String> {
        let mut enc = device.create_command_encoder(&Default::default());
        let mut denoise_error = None;
        let filtered = if final_image && self.params.eye.w > 0. {
            let [w, h, _, _] = self.params.extent;
            // The filter only reads the accumulated paths. They remain
            // usable if its additional full-frame buffers cannot be prepared.
            match self.filter.get_or_init(|| {
                filter::Filter::new(
                    device,
                    &self.sums,
                    &self.guides,
                    [w, h],
                    done,
                    scene.transparent_background,
                )
            }) {
                Ok(filter) => Some(filter.encode(&mut enc)),
                Err(error) => {
                    denoise_error = Some(error.clone());
                    None
                }
            }
        } else {
            None
        };
        enc.copy_buffer_to_buffer(
            filtered.unwrap_or(&self.sums),
            0,
            &self.transfer,
            0,
            self.sums.size(),
        );
        let index = queue.submit([enc.finish()]);
        let (tx, rx) = mpsc::sync_channel(1);
        self.transfer
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |r| {
                let _ = tx.send(r);
            });
        wait(device, index)?;
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let result = {
            let bytes = self
                .transfer
                .slice(..)
                .get_mapped_range()
                .map_err(|e| e.to_string())?;
            develop(scene, bytemuck::cast_slice(&bytes), done, final_image)
        };
        self.transfer.unmap();
        let mut image = result?;
        image.denoise_error = denoise_error;
        Ok(image)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_checks_compute_shape_bindings_and_frame_buffers() {
        let defaults = wgpu::Limits::default();
        assert!(check_limits(&defaults, [4096, 2048], &[]).is_ok());
        let invalid: &[fn(&mut wgpu::Limits)] = &[
            |l| l.max_compute_workgroup_size_x = 7,
            |l| l.max_compute_workgroup_size_y = 7,
            |l| l.max_compute_workgroup_size_z = 0,
            |l| l.max_compute_invocations_per_workgroup = 63,
            |l| l.max_bind_groups = 0,
            |l| l.max_bindings_per_bind_group = 7,
            |l| l.max_non_sampler_bindings = 7,
            |l| l.max_buffers_and_acceleration_structures_per_shader_stage = 7,
            |l| l.max_storage_buffers_per_shader_stage = 6,
            |l| l.max_uniform_buffers_per_shader_stage = 0,
            |l| l.max_uniform_buffer_binding_size = 64,
            |l| l.max_storage_buffer_binding_size = 4095,
            |l| l.max_buffer_size = 4095,
        ];
        for constrain in invalid {
            let mut limits = defaults.clone();
            constrain(&mut limits);
            assert!(check_limits(&limits, [16, 16], &[]).is_err());
        }
        let tiny = wgpu::Limits {
            max_compute_workgroups_per_dimension: 2,
            max_storage_buffer_binding_size: 8192,
            ..defaults
        };
        assert_eq!(check_limits(&tiny, [16, 32], &[]), Ok(16));
        assert!(check_limits(&tiny, [17, 1], &[]).is_err());
        assert!(check_limits(&tiny, [1, 1], &[&[0; 8196]]).is_err());
    }

    #[test]
    fn trace_tiles_shrink_for_more_bounces_and_lights() {
        let mut camera = Parameters::zeroed();
        camera.sun.w = 1.;
        camera.extent = [1024, 512, 4, 1];
        assert_eq!(camera.rows(1, 512), 128);
        assert_eq!(camera.rows(4, 512), 32);
        assert_eq!(camera.rows(4, 16), 16);
        camera.extent[2] = 12;
        let deep = camera.rows(4, 512);
        assert!(deep < 32);
        camera.extent[3] = 8;
        assert!(camera.rows(4, 512) < deep);
        camera.extent[0] = 4096;
        assert_eq!(camera.rows(4, 512), 1);
    }
}
