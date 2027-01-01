//! Offline path integration. Refit geometry across shutter poses and clip frames.
mod bvh;
mod composite;
#[cfg(test)]
mod checks;
mod filter;
mod geometry;
mod importance;
mod kernel;
use crate::scene::Scene;
use eframe::wgpu;
use glam::Vec3;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug)]
pub struct Options {
    pub size: [u32; 2],
    pub samples: u32,
    pub bounces: u32,
    pub denoise: bool,
    pub shutter: u32,
    pub motion_steps: u32,
}

impl Options {
    pub fn validate(&self) -> Result<(), String> {
        let [w, h] = self.size;
        if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
            return Err("Path trace width and height must each be between 1 and 4096".into());
        }
        if w * h > 8_388_608 {
            return Err(format!(
                "A {w} × {h} path trace exceeds 8,388,608 pixels. Reduce the resolution."
            ));
        }
        if !(1..=1024).contains(&self.samples) {
            return Err("Choose between 1 and 1024 path samples".into());
        }
        if !(1..=12).contains(&self.bounces) {
            return Err("Choose between 1 and 12 light bounces".into());
        }
        if !(2..=1024).contains(&self.motion_steps) {
            return Err("Choose a temporal sample limit between 2 and 1024".into());
        }
        if self.shutter > 360 || (self.shutter > 0 && self.samples < 2) {
            return Err(
                "Use a shutter angle of 0–360° and at least two samples for motion blur".into(),
            );
        }
        Ok(())
    }
}

pub struct Image {
    /// Straight display color and linear coverage for PNG and the editor.
    pub rgba: Vec<u8>,
    /// Associated scene-linear half floats for OpenEXR.
    pub linear: Vec<u8>,
    pub denoise_error: Option<String>,
}

fn develop(
    scene: &Scene,
    sums: &[[f32; 4]],
    done: u32,
    final_image: bool,
) -> Result<Image, String> {
    use exr::prelude::f16;
    let mut rgba = Vec::with_capacity(sums.len() * 4);
    let mut linear = Vec::with_capacity(if final_image { sums.len() * 8 } else { 0 });
    let exposure = scene.exposure.exp2();
    let encode = |x: f32| {
        let x = x.clamp(0., 1.);
        let value = if x <= 0.0031308 {
            x * 12.92
        } else {
            1.055 * x.powf(1. / 2.4) - 0.055
        };
        (value * 255.).round() as u8
    };
    for pixel in sums {
        let alpha = if scene.transparent_background {
            pixel[3] / done as f32
        } else {
            1.
        };
        let c = Vec3::from_slice(pixel) / (done as f32);
        if !c.is_finite() || !(0.0..=1.).contains(&alpha) {
            return Err("Invalid light path encountered".into());
        }
        if final_image {
            for channel in c.extend(alpha).to_array() {
                linear.extend(f16::from_f32(channel.clamp(0., 64000.)).to_le_bytes());
            }
        }
        let byte = (255. * alpha).round() as u8;
        if byte == 0 {
            rgba.extend([0u8; 4]);
            continue;
        }
        let mut rgb = if alpha == 1. { c } else { c / alpha } * exposure;
        let excess = rgb.max_element() - 0.4;
        if scene.soft_highlights && excess > 0. {
            rgb *= (0.4 + 0.6 * excess / (0.6 + excess)) / rgb.max_element();
        }
        rgba.extend([encode(rgb.x), encode(rgb.y), encode(rgb.z), byte]);
    }
    Ok(Image {
        rgba,
        linear,
        denoise_error: None,
    })
}

type Progress<'a> = &'a mut dyn FnMut(u32, Option<Vec<u8>>);

// A temporal stratum receives one or more complete camera samples. Weight
// uneven groups by their path counts so the exposure stays centered for
// every sample count. Visit center-out in bit-reversed order for drafts.
fn strata(options: Options) -> Vec<(u32, f32)> {
    if options.shutter == 0 {
        return vec![(options.samples, 0.)];
    }
    let slices = options.samples.min(options.motion_steps);
    let mut order: Vec<_> = (0..slices).collect();
    order.sort_by_key(|&i| ((i + slices - slices / 2) % slices).reverse_bits());
    order
        .into_iter()
        .map(|i| {
            let start = i * options.samples / slices;
            let end = (i + 1) * options.samples / slices;
            let center = (start + end) as f32 * 0.5 / options.samples as f32;
            (end - start, (center - 0.5) * options.shutter as f32 / 360.)
        })
        .collect()
}

pub fn render(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    scene: &Scene,
    options: Options,
    cancelled: &AtomicBool,
    progress: Option<Progress<'_>>,
) -> Result<Image, String> {
    Film::new(device, queue, scene, options, cancelled, false)?
        .frame(device, queue, scene, cancelled, progress)
}

pub struct Animation<'a> {
    pub path: &'a std::path::Path,
    pub replace: bool,
    pub frames: std::ops::RangeInclusive<u32>,
    pub cancelled: &'a AtomicBool,
    pub file_stop: &'a std::sync::Mutex<bool>,
}

pub fn animation(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    scene: &mut Scene,
    options: Options,
    output: Animation<'_>,
    mut progress: impl FnMut(u32),
) -> Result<(), String> {
    let (first, last) = output.frames.into_inner();
    if first == 0 || last < first || last > scene.end {
        return Err(format!(
            "Choose an inclusive frame range within 1–{}",
            scene.end
        ));
    }
    if output.cancelled.load(Ordering::Relaxed)
        || *output.file_stop.lock().map_err(|e| e.to_string())?
    {
        return Err("Cancelled".into());
    }
    scene.seek(first)?;
    let mut film = Film::new(device, queue, scene, options, output.cancelled, true)?;
    let count = last - first + 1;
    crate::files::animation(
        output.path,
        options.size,
        [count, scene.fps],
        output.replace,
        output.file_stop,
        |i| {
            let frame = first + i - 1;
            if i > 1 {
                scene.seek(frame)?;
            }
            let image = film.frame(device, queue, scene, output.cancelled, None)?;
            if let Some(error) = image.denoise_error {
                return Err(format!(
                    "Denoising failed at frame {frame}. Retry without denoising. {error}"
                ));
            }
            progress(i);
            if output.cancelled.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            Ok(image.rgba)
        },
    )
}

// A single compute pipeline and set of buffers serve the complete clip.
// The first sample of each output frame clears both sums and filter guides.
struct Film {
    options: Options,
    geometry: Option<geometry::Geometry>,
    gpu: kernel::Kernel,
    post:Option<composite::Post>,
    cost: Option<f64>,
}
impl Film {
    fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        options: Options,
        cancelled: &AtomicBool,
        sequence: bool,
    ) -> Result<Self, String> {
        options.validate()?;
        if cancelled.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        scene.validate()?;
        let mut world = geometry::Geometry::new(scene, cancelled)?;
        if world.nodes.is_empty() {
            return Err("Path tracing needs a visible mesh".into());
        }
        if cancelled.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let gpu = kernel::Kernel::new(device, queue, scene, options, &mut world, sequence)?;
        let cost = sequence.then(|| world.cost());
        // Static shots release the CPU copy immediately. A shutter keeps only
        // one pose and updates the original GPU buffers between strata.
        let geometry = (sequence || options.shutter > 0).then_some(world);
        Ok(Self {
            options,
            geometry,
            post:None,
            cost,
            gpu,
        })
    }
    fn frame(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        cancelled: &AtomicBool,
        mut progress: Option<Progress<'_>>,
    ) -> Result<Image, String> {
        let options = self.options;
        let gpu = &mut self.gpu;
        let mut display=|image:&mut Image|->Result<(),String>{
            if scene.composite.enabled() {
                self.post.get_or_insert_with(|| composite::Post::new(device,options.size)).apply(device,queue,&scene.composite,image)?;
            }
            Ok(())
        };
        let mut poses = strata(options).into_iter();
        let mut done = 0;
        let mut until = 0;
        let mut last = Instant::now();
        while done < options.samples {
            if done == until {
                let (paths, offset) = poses.next().ok_or("Missing exposure stratum")?;
                until += paths;
                if let Some(geometry) = self.geometry.as_mut() {
                    if cancelled.load(Ordering::Relaxed) {
                        return Err("Cancelled".into());
                    }
                    let sample = (offset != 0.)
                        .then(|| scene.exposure_at(offset))
                        .transpose()?;
                    let pose = sample.as_ref().unwrap_or(scene);
                    let changed = geometry.refit(pose, cancelled)?;
                    let reordered = if done == 0
                        && changed
                        && let Some(cost) = &mut self.cost
                    {
                        geometry.repartition(cost, gpu.node_capacity())?
                    } else {
                        false
                    };
                    gpu.pose(
                        queue,
                        pose,
                        options,
                        changed.then_some(&*geometry),
                        reordered,
                    )?;
                }
            }
            let draft = done == 0 && progress.is_some();
            let count = (until - done).min(if draft { 1 } else { 4 });
            gpu.batch(device, queue, done, count, cancelled)?;
            done += count;
            if cancelled.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            if done == options.samples {
                let mut image = gpu.read(device, queue, scene, done, true)?;
                display(&mut image)?;
                if cancelled.load(Ordering::Relaxed) {
                    return Err("Cancelled".into());
                }
                if let Some(report) = progress {
                    report(done, None);
                }
                return Ok(image);
            }
            let Some(report) = progress.as_mut() else {
                continue;
            };
            let preview = if draft || last.elapsed() >= Duration::from_millis(350) {
                let mut image = gpu.read(device, queue, scene, done, false)?;
                display(&mut image)?;
                let bytes=image.rgba;
                last = Instant::now();
                Some(bytes)
            } else {
                None
            };
            report(done, preview);
        }
        Err("No path samples".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compute_shader_validates_and_layout_matches() {
        use wgpu::naga::{
            front::wgsl,
            valid::{Capabilities, ValidationFlags, Validator},
        };
        let shader = wgsl::parse_str(kernel::SHADER)
            .unwrap_or_else(|e| panic!("{}", e.emit_to_string(kernel::SHADER)));
        Validator::new(ValidationFlags::all(), Capabilities::empty())
            .validate(&shader)
            .unwrap_or_else(|e| panic!("{}", e.emit_to_string(kernel::SHADER)));
        assert_eq!(size_of::<geometry::Vertex>(), 48);
        assert_eq!(size_of::<geometry::Surface>(), 160);
        assert_eq!(size_of::<crate::gpu::LocalLight>(), 64);
    }
}
