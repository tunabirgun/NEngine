//! Separable glow in scene-linear light. See NVIDIA GPU Gems, chapter 21,
//! “Real-Time Glow”, sections 21.2.2–3. Bilinear filtering combines adjacent
//! kernel taps at their weighted centroid in each pass.
use super::*;

const PAIRS: usize = 16;

// The old disk filter sampled radius uniformly from 0 to R. Its per-axis
// variance was R²/6. Match that spread and normalize after truncation so
// resolution and kernel width do not change the brightness of a flat field.
fn kernel(height: u32, step: glam::Vec2) -> [Vec4; PAIRS + 1] {
    let radius = (height as f32 * 0.019).max(6.);
    let sigma = radius * 0.25 / 6_f32.sqrt();
    let pairs = ((1.5 * sigma).ceil() as usize).min(PAIRS);
    let gaussian = |x: f32| (-0.5 * (x / sigma).powi(2)).exp();
    let mut taps = [Vec4::ZERO; PAIRS + 1];
    let mut sum = 1.;
    for (i, tap) in taps.iter_mut().enumerate().skip(1).take(pairs) {
        let x = (2 * i - 1) as f32;
        let companion = gaussian(x + 1.);
        let weight = gaussian(x) + companion;
        let offset = step * (x + companion / weight);
        *tap = Vec4::new(offset.x, offset.y, weight, 0.);
        sum += 2. * weight;
    }
    taps[0] = Vec4::new(0., 0., 1., pairs as f32);
    for tap in &mut taps[..=pairs] {
        tap.z /= sum;
    }
    taps
}

pub(super) struct Pipelines {
    extract: wgpu::RenderPipeline,
    blur: wgpu::RenderPipeline,
}

impl Pipelines {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = studio_shader(device);
        Self {
            extract: pipeline(device, &shader, "screen", Some(("extract", HDR))),
            blur: pipeline(device, &shader, "screen", Some(("blur_bloom", HDR))),
        }
    }
}

pub(super) struct Filter {
    scratch: wgpu::TextureView,
    extract: wgpu::BindGroup,
    horizontal: wgpu::BindGroup,
    vertical: wgpu::BindGroup,
}

impl Filter {
    pub fn new(
        device: &wgpu::Device,
        pipes: &Pipelines,
        extent: [u32; 2],
        hdr: &wgpu::TextureView,
        bloom: &wgpu::TextureView,
    ) -> Self {
        use wgpu::BindingResource::{Sampler, TextureView};
        let size = extent.map(|v| v.div_ceil(4));
        let scratch =
            attachment(device, "Horizontal bloom", size, HDR, 1).create_view(&Default::default());
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let extract = bind(
            device,
            &pipes.extract,
            &[(3, TextureView(hdr)), (4, Sampler(&sampler))],
        );
        let pass = |source, step| {
            let taps = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Bloom offsets and weights"),
                contents: bytemuck::cast_slice(&kernel(extent[1], step)),
                usage: wgpu::BufferUsages::UNIFORM,
            });
            bind(
                device,
                &pipes.blur,
                &[
                    (3, TextureView(source)),
                    (4, Sampler(&sampler)),
                    (12, taps.as_entire_binding()),
                ],
            )
        };
        let horizontal = pass(bloom, glam::Vec2::X / size[0] as f32);
        let vertical = pass(&scratch, glam::Vec2::Y / size[1] as f32);
        Self {
            scratch,
            extract,
            horizontal,
            vertical,
        }
    }

    pub fn encode(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        pipes: &Pipelines,
        bloom: &wgpu::TextureView,
    ) {
        fullscreen(encoder, bloom, &pipes.extract, &self.extract);
        fullscreen(encoder, &self.scratch, &pipes.blur, &self.horizontal);
        fullscreen(encoder, bloom, &pipes.blur, &self.vertical);
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use glam::Vec2;

    #[test]
    fn paired_taps_preserve_energy_and_spread() {
        for height in [1, 315, 400, 601, 996, 1080, 2160, 4096] {
            let taps = kernel(height, Vec2::X);
            let mut total = taps[0].z;
            let mut variance = 0.;
            let mut previous = taps[0].z;
            for tap in &taps[1..=taps[0].w as usize] {
                let x = tap.x.floor();
                let b = tap.z * tap.x.fract();
                let a = tap.z - b;
                assert!(previous >= a && a >= b && b >= 0.);
                previous = b;
                total += 2. * tap.z;
                variance += 2. * (a * x * x + b * (x + 1.).powi(2));
            }
            let expected = (height as f32 * 0.019).max(6.).powi(2) / (6. * 16.);
            assert!((total - 1.).abs() < 1e-6);
            assert!(
                (variance / expected - 1.).abs() < 0.04,
                "{height}: {variance} vs {expected}"
            );
        }
    }

    pub fn check_glow(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        const W: usize = 132;
        const H: usize = 996;
        let mut scene = Scene::empty();
        scene.ambient = 0.;
        scene.energy = 0.;
        scene.grid = false;
        scene.background = Vec3::ZERO;
        scene.camera.target = Vec3::ZERO;
        scene.camera.pitch = 0.;
        scene.camera.yaw = 0.;
        scene.camera.distance = 4.;
        let mut card = Object::new("Point emitter", Mesh::plane(), false);
        card.material.color = Vec3::X;
        card.material.emission = 8.;
        card.transform.rotation.x = 90.;
        // Exactly one quarter-resolution texel, centered in both axes.
        let half_height = scene.camera.distance * (0.5 * scene.camera.fov.to_radians()).tan();
        card.transform.scale = Vec3::splat(4. * half_height / H as f32);
        scene.objects.push(card);
        let render = |r: &mut Renderer, s: &Scene| {
            r.export_pixels(device, queue, s, W as u32, H as u32)
                .unwrap()
        };
        let off = render(renderer, &scene);
        scene.bloom = 0.5;
        let on = render(renderer, &scene);
        let at = |x: usize, y: usize| on[4 * (y * W + x)];
        let (x, y) = (W / 2, H / 2);
        assert_eq!(off[4 * (y * W + x + 10)], 0);
        assert!(at(x + 10, y) > 45 && at(x + 30, y) == 0);
        // No repeated bright rings, angular spokes or offset centers.
        for d in 3..30 {
            let p = at(x + d, y);
            assert!(p + 1 >= at(x + d + 1, y), "ring at {d}");
            for q in [at(x - 1 - d, y), at(x, y + d), at(x, y - 1 - d)] {
                assert!(p.abs_diff(q) <= 2, "asymmetric at {d}: {p} vs {q}");
            }
        }
        scene.bloom = 0.;
        assert_eq!(render(renderer, &scene), off);
        assert!(renderer.targets.as_ref().unwrap().bloom_filter.is_none());

        // Every pixel, including the corners of an odd-sized sampled film,
        // should see (2 direct + 1 bloom) × 0.25 exposure in linear red.
        scene.objects[0].transform.scale = Vec3::splat(8.);
        scene.objects[0].material.emission = 2.;
        scene.export_samples = 4;
        scene.exposure = -2.;
        scene.bloom = 0.5;
        let flat = renderer
            .export_pixels(device, queue, &scene, 101, 57)
            .unwrap();
        for &[r, g, b, a] in flat.as_chunks::<4>().0 {
            assert!(
                r.abs_diff(225) <= 1 && [g, b, a] == [0, 0, 255],
                "{r} {g} {b} {a}"
            );
        }
    }
}
