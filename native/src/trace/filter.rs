//! Spatial reconstruction of a completed path trace. Two alternating buffers
//! bound scratch space to one RGBA32F image beyond the requested output.
use eframe::wgpu::{self, util::DeviceExt};

const SHADER: &str = concat!(
    include_str!("coverage.wgsl"),
    "\n",
    include_str!("filter.wgsl")
);

// A film owns one fixed-size set of guides and sample sums. Keep the
// four passes and their intermediate storage across animation frames.
pub(super) struct Filter {
    pipeline: wgpu::ComputePipeline,
    stages: Vec<wgpu::BindGroup>,
    output: wgpu::Buffer,
    groups: [u32; 2],
}
impl Filter {
    pub(super) fn new(
        device: &wgpu::Device,
        sums: &wgpu::Buffer,
        guides: &wgpu::Buffer,
        [w, h]: [u32; 2],
        samples: u32,
        transparent: bool,
    ) -> Result<Self, String> {
        use wgpu::BufferUsages as Usage;
        let limits = device.limits();
        let groups = [w.div_ceil(8), h.div_ceil(8)];
        let bytes = (u64::from(w) * u64::from(h))
            .checked_mul(16)
            .ok_or("Filter image too large")?;
        if bytes == 0
            || samples == 0
            || bytes
                > limits
                    .max_storage_buffer_binding_size
                    .min(limits.max_buffer_size)
            || groups
                .iter()
                .any(|&n| n > limits.max_compute_workgroups_per_dimension)
            || limits.max_compute_invocations_per_workgroup < 64
            || limits.max_storage_buffers_per_shader_stage < 3
            || [sums, guides]
                .iter()
                .any(|b| b.size() != bytes || !b.usage().contains(Usage::STORAGE))
        {
            return Err(
                "Invalid trace buffers or filter dimensions for this graphics adapter".into(),
            );
        }
        let allocation = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Guided path reconstruction"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Spatial denoising"),
            layout: None,
            module: &shader,
            entry_point: Some("reconstruct"),
            compilation_options: wgpu::PipelineCompilationOptions {
                constants: &[("transparent_film", f64::from(transparent))],
                ..Default::default()
            },
            cache: None,
        });
        let buffer = |label, usage| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: bytes,
                usage,
                mapped_at_creation: false,
            })
        };
        let scratch = buffer("Filter scratch", Usage::STORAGE);
        let output = buffer("Filtered light sums", Usage::STORAGE | Usage::COPY_SRC);
        let invalid = pollster::block_on(validation.pop());
        let exhausted = pollster::block_on(allocation.pop());
        if let Some(e) = invalid.or(exhausted) {
            return Err(format!("Cannot prepare guided filter. {e}"));
        }
        let layout = pipeline.get_bind_group_layout(0);
        let mut stages = Vec::with_capacity(4);
        // Step zero removes isolated outliers and estimates variance. Each of
        // the next three passes doubles the distance between adjacent taps.
        for (step, input, dest) in [
            (0, sums, &scratch),
            (1, &scratch, &output),
            (2, &output, &scratch),
            (4, &scratch, &output),
        ] {
            let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Filter dimensions, samples, stride"),
                contents: bytemuck::bytes_of(&[w, h, samples, step]),
                usage: Usage::UNIFORM,
            });
            let entries = [&uniform, input, guides, dest]
                .into_iter()
                .enumerate()
                .map(|(i, b)| wgpu::BindGroupEntry {
                    binding: i as u32,
                    resource: b.as_entire_binding(),
                })
                .collect::<Vec<_>>();
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Filter inputs and output"),
                layout: &layout,
                entries: &entries,
            });
            stages.push(group);
        }
        Ok(Self {
            pipeline,
            stages,
            output,
            groups,
        })
    }
    pub(super) fn encode(&self, encoder: &mut wgpu::CommandEncoder) -> &wgpu::Buffer {
        for group in &self.stages {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor::default());
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.dispatch_workgroups(self.groups[0], self.groups[1], 1);
        }
        &self.output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guided_compute_shader_validates() {
        use wgpu::naga::{
            front::wgsl,
            valid::{Capabilities, ValidationFlags, Validator},
        };
        let module =
            wgsl::parse_str(SHADER).unwrap_or_else(|e| panic!("{}", e.emit_to_string(SHADER)));
        Validator::new(ValidationFlags::all(), Capabilities::empty())
            .validate(&module)
            .unwrap_or_else(|e| panic!("{}", e.emit_to_string(SHADER)));
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn attenuates_stochastic_spikes_but_keeps_emitters_and_edges() {
        use wgpu::BufferUsages as Usage;
        const WIDTH: usize = 37;
        const HEIGHT: usize = 19;
        const N: f32 = 16.;
        let adapter =
            pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default()))
                .unwrap();
        let (device, queue) =
            pollster::block_on(adapter.request_device(&Default::default())).unwrap();
        let sum = |gray: f32, err: f32| {
            [
                gray * N,
                gray * N,
                gray * N,
                N * gray * gray + N * (N - 1.) * err * err,
            ]
        };
        let mut colors = vec![sum(0.25, 0.03); WIDTH * HEIGHT];
        let mut features = vec![[0x007f0000, 0xff888888, 1f32.to_bits(), 1]; WIDTH * HEIGHT];
        for i in 0..colors.len() {
            if i < WIDTH {
                features[i] = [0; 4];
                colors[i] = sum(0.01, 0.);
            } else if i % WIDTH >= 19 {
                features[i][3] = 2;
                colors[i] = sum(0.7, 0.);
            } else {
                colors[i] = sum(if i % 2 == 0 { 0.275 } else { 0.225 }, 0.03);
            }
        }
        let stable = WIDTH * 5 + 5;
        let spike = WIDTH * 12 + 12;
        colors[stable] = sum(8., 0.);
        colors[spike] = sum(8., 7.75);
        let storage = |contents| {
            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: None,
                contents,
                usage: Usage::STORAGE | Usage::COPY_SRC,
            })
        };
        let raw = storage(bytemuck::cast_slice(&colors));
        let guides = storage(bytemuck::cast_slice(&features));
        let filter = Filter::new(
            &device,
            &raw,
            &guides,
            [WIDTH as u32, HEIGHT as u32],
            N as u32,
            false,
        )
        .unwrap();
        let mut enc = device.create_command_encoder(&Default::default());
        let output = filter.encode(&mut enc);
        assert_eq!(output.size(), raw.size());
        assert!(output.usage().contains(Usage::STORAGE | Usage::COPY_SRC));
        // Only the test copies back the two buffers to check the estimator.
        let read = device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: 2 * output.size(),
            usage: Usage::COPY_DST | Usage::MAP_READ,
            mapped_at_creation: false,
        });
        enc.copy_buffer_to_buffer(output, 0, &read, 0, output.size());
        enc.copy_buffer_to_buffer(&raw, 0, &read, output.size(), raw.size());
        let index = queue.submit([enc.finish()]);
        let (tx, rx) = std::sync::mpsc::channel();
        read.slice(..)
            .map_async(wgpu::MapMode::Read, move |result| tx.send(result).unwrap());
        device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(index),
                timeout: Some(std::time::Duration::from_secs(15)),
            })
            .unwrap();
        rx.recv().unwrap().unwrap();
        let bytes = read.slice(..).get_mapped_range().unwrap();
        let pixels: &[[f32; 4]] = bytemuck::cast_slice(&bytes);
        let (filtered, original) = pixels.split_at(colors.len());
        assert_eq!(original, colors);
        assert_eq!(&filtered[..WIDTH], &colors[..WIDTH]);
        assert!((filtered[stable][0] / N - 8.).abs() < 1e-4);
        assert!(
            (filtered[spike][0] / N - 0.25).abs() < 0.035,
            "{:?}",
            filtered[spike]
        );
        assert!((filtered[WIDTH * 10 + 8][0] / N - 0.25).abs() < 0.01);
        for (i, c) in filtered.iter().enumerate() {
            assert!(c.iter().all(|x| x.is_finite() && *x >= 0.));
            if i >= WIDTH && i % WIDTH >= 19 {
                assert!((c[0] / N - 0.7).abs() < 1e-5);
            }
        }
    }
}
