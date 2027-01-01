//! Offline accumulation on the GPU. One readback per complete output frame.
use super::*;
#[cfg(test)]
mod footprint_tests;

pub(super) struct Sample {
    pub index: u32,
    pub count: u32,
    pub linear: bool,
}
#[derive(Default)]
pub struct Capture {
    pub fraction: f32,
    pub bounds: Option<std::ops::RangeInclusive<u32>>,
    pub linear: bool,
}
impl Default for Sample {
    fn default() -> Self {
        Self {
            index: 0,
            count: 1,
            linear: false,
        }
    }
}
impl Sample {
    fn footprint(&self, moving: bool) -> (f32, f32) {
        // Match x and y moments and distribute diagonal phases. Each
        // coordinate also has zero covariance with the shutter time. At
        // 8 and 16 passes the same order works for static and moving views.
        let i = self.index as usize;
        let (x, y): (usize, usize) = match self.count {
            4 if moving => {
                return [
                    (-0.25, 0.125),
                    (0.25, -0.375),
                    (0.25, 0.375),
                    (-0.25, -0.125),
                ][i];
            }
            4 => (i, [2, 0, 3, 1][i]),
            8 => ([0, 6, 3, 5, 7, 1, 4, 2][i], [3, 5, 1, 7, 2, 4, 0, 6][i]),
            16 => {
                let x = [0, 5, 14, 11, 3, 6, 13, 8, 12, 9, 2, 7, 15, 10, 1, 4][i];
                (x, [3, 7, 14, 10, 2, 6, 15, 11, 4, 0, 9, 13, 5, 1, 8, 12][x])
            }
            _ => return (0., 0.),
        };
        let center = |rank: usize| (rank as f32 + 0.5) / self.count as f32 - 0.5;
        (center(x), center(y))
    }

    pub(super) fn jitter(&self, frame: &mut Frame, size: [u32; 2], moving: bool) {
        frame.light_count[2] = self.count;
        if self.count < 2 {
            return;
        }
        let (x, y) = self.footprint(moving);
        // Rotating the filter keeps the light projection fixed. All passes
        // of a still share the depth map while covering a larger penumbra.
        let angle = std::f32::consts::TAU * self.index as f32 / self.count as f32;
        // Select alternating radii in pairs of passes. Each subset also
        // appears half a turn later, keeping its centroid on the light.
        let first = if self.count >= 8 {
            (self.index / 2) % 2
        } else {
            0
        };
        // The integer part selects the shadow taps. The half step chooses
        // a complementary group on the local light disk. Each group spans
        // the same mean time and variance and visits both shadow patterns.
        let group = if self.count >= 8 {
            let pair = self.index / (self.count / 8);
            (pair ^ (pair >> 1) ^ (pair >> 2)) & 1
        } else {
            0
        };
        let phase = first as f32 + 0.5 * group as f32;
        frame.shadow_filter = Vec4::new(angle.cos(), angle.sin(), phase, 20.);
        let offset = Vec3::new(2. * x / size[0] as f32, 2. * y / size[1] as f32, 0.);
        frame.view_proj = Mat4::from_translation(offset) * frame.view_proj;
        frame.ray_basis.w_axis -=
            frame.ray_basis.x_axis * offset.x + frame.ray_basis.y_axis * offset.y;
    }
}

pub(super) struct Film {
    pub(super) surface: wgpu::TextureView,
    expose: wgpu::RenderPipeline,
    resolve: wgpu::RenderPipeline,
    expose_inputs: wgpu::BindGroup,
    resolve_inputs: wgpu::BindGroup,
    matte: Option<Matte>,
}

// Separate coverage from the signed distances in the HDR target. The first
// channel holds opacity and the second counts occupied MSAA samples so that
// an edge at quarter coverage does not appear four times nearer to the lens.
struct Matte {
    view: wgpu::TextureView,
    moments: Option<wgpu::TextureView>,
    pipeline: wgpu::RenderPipeline,
    inputs: wgpu::BindGroup,
}
impl Matte {
    fn new(
        device: &wgpu::Device,
        size: [u32; 2],
        t: &Targets,
        shader: &wgpu::ShaderModule,
    ) -> Self {
        use wgpu::BindingResource::TextureView;
        let format = wgpu::TextureFormat::Rg16Float;
        let view =
            attachment(device, "Film coverage", size, format, 1).create_view(&Default::default());
        let mut resources = vec![(9, TextureView(&t.samples))];
        let entry = if let Some(layers) = &t.transparency {
            resources.push((11, TextureView(&layers.moments)));
            if layers.glass {
                "coverage_glass"
            } else {
                "coverage_layers"
            }
        } else {
            "coverage_opaque"
        };
        let pipeline = pipeline(device, shader, "screen", Some((entry, format)));
        let inputs = bind(device, &pipeline, &resources);
        Self {
            view,
            moments: t.transparency.as_ref().map(|l| l.moments.clone()),
            pipeline,
            inputs,
        }
    }
}

impl Film {
    pub(super) fn matches(&self, t: &Targets, transparent: bool) -> bool {
        match &self.matte {
            Some(m) => {
                transparent && m.moments.as_ref() == t.transparency.as_ref().map(|l| &l.moments)
            }
            None => !transparent,
        }
    }
    pub(super) fn coverage(&self, encoder: &mut wgpu::CommandEncoder) {
        if let Some(matte) = &self.matte {
            fullscreen(encoder, &matte.view, &matte.pipeline, &matte.inputs);
        }
    }
    pub(super) fn new(
        device: &wgpu::Device,
        size: [u32; 2],
        t: &Targets,
        frame: &wgpu::Buffer,
        transparent: bool,
    ) -> Self {
        use wgpu::BindingResource::{Sampler, TextureView};
        let surface =
            attachment(device, "Film radiance", size, HDR, 1).create_view(&Default::default());
        let shader = studio_shader(device);
        let matte = transparent.then(|| Matte::new(device, size, t, &shader));
        let (add, finish) = if transparent {
            ("expose_alpha", "resolve_alpha")
        } else {
            ("expose", "resolve_film")
        };
        let expose = pipeline(device, &shader, "screen", Some((add, HDR)));
        let resolve = pipeline(device, &shader, "screen", Some((finish, DISPLAY)));
        let mut resources = vec![
            (0, frame.as_entire_binding()),
            (3, TextureView(&t.hdr)),
            (4, Sampler(&t.sampler)),
            (5, TextureView(&t.bloom)),
        ];
        if let Some(m) = &matte {
            resources.push((16, TextureView(&m.view)));
        }
        let expose_inputs = bind(device, &expose, &resources);
        let resolve_inputs = bind(
            device,
            &resolve,
            &[(0, frame.as_entire_binding()), (3, TextureView(&surface))],
        );
        Self {
            matte,
            surface,
            expose,
            resolve,
            expose_inputs,
            resolve_inputs,
        }
    }
    pub(super) fn add(&self, encoder: &mut wgpu::CommandEncoder, index: u32) {
        let load = if index == 0 {
            wgpu::LoadOp::Clear(if self.matte.is_some() {
                wgpu::Color::TRANSPARENT
            } else {
                wgpu::Color::BLACK
            })
        } else {
            wgpu::LoadOp::Load
        };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Integrate exposure"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &self.surface,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load,
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&self.expose);
        pass.set_bind_group(0, &self.expose_inputs, &[]);
        pass.draw(0..3, 0..1);
    }
    pub(super) fn resolve(&self, encoder: &mut wgpu::CommandEncoder, output: &wgpu::TextureView) {
        fullscreen(encoder, output, &self.resolve, &self.resolve_inputs);
    }
}

impl Renderer {
    pub fn export_pixels(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        w: u32,
        h: u32,
    ) -> Result<Vec<u8>, String> {
        self.export_timed(device, queue, scene, [w, h], Capture::default())
    }
    pub fn export_linear(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        size: [u32; 2],
    ) -> Result<Vec<u8>, String> {
        self.export_timed(
            device,
            queue,
            scene,
            size,
            Capture {
                linear: true,
                ..Default::default()
            },
        )
    }
    pub fn export_timed(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        size: [u32; 2],
        capture: Capture,
    ) -> Result<Vec<u8>, String> {
        for index in 0..scene.export_samples {
            if let Some(texture) =
                self.capture_sample(device, queue, scene, size, index, &capture)?
            {
                return self.readback(device, queue, &texture);
            }
        }
        Err("Missing export samples".into())
    }

    /// Submit one pass of the camera preview. The caller keeps its draft
    /// until the last pass resolves, with no intermediate CPU readback.
    /// Restart at zero after an edit, resize or intervening viewport draw.
    pub fn preview_sample(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        size: [u32; 2],
        index: u32,
    ) -> Result<Option<wgpu::Texture>, String> {
        self.capture_sample(device, queue, scene, size, index, &Capture::default())
    }

    fn capture_sample(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        scene: &Scene,
        size: [u32; 2],
        index: u32,
        capture: &Capture,
    ) -> Result<Option<wgpu::Texture>, String> {
        let count = scene.export_samples;
        if index >= count || !matches!(count, 1 | 4 | 8 | 16) {
            return Err("Invalid film sample index or count".into());
        }
        let mut offset = capture.fraction
            + ((index as f32 + 0.5) / count as f32 - 0.5) * scene.shutter as f32 / 360.;
        if let Some(range) = &capture.bounds {
            offset = offset.clamp(
                *range.start() as f32 - scene.frame as f32,
                *range.end() as f32 - scene.frame as f32,
            );
        }
        let pose = if offset != 0. {
            Some(scene.exposure_at(offset)?)
        } else {
            None
        };
        let texture = self.render_sample(
            device,
            queue,
            pose.as_ref().unwrap_or(scene),
            size,
            RenderMode::Film {
                sample: Sample {
                    index,
                    count,
                    linear: capture.linear,
                },
                transparent: scene.transparent_background,
            },
        );
        Ok((index + 1 == count).then_some(texture))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Glass, Transform};
    use exr::prelude::f16;

    const W: u32 = 97;
    const H: u32 = 65;
    const CENTER: usize = (W * H / 2) as usize;

    fn card() -> Scene {
        let mut s = Scene::empty();
        s.grid = false;
        s.background = Vec3::Z;
        s.ambient = 0.;
        s.energy = 0.;
        s.camera.yaw = 0.;
        s.camera.pitch = 0.;
        s.camera.target = Vec3::ZERO;
        s.camera.distance = 4.;
        let mut o = Object::new("Card", Mesh::plane(), false);
        o.transform.rotation.x = 90.;
        o.transform.scale = Vec3::splat(0.55);
        o.material.color = Vec3::new(1., 0.25, 0.);
        o.material.emission = 1.;
        s.objects.push(o);
        s
    }
    fn center(bytes: &[u8]) -> [u8; 4] {
        bytes.as_chunks::<4>().0[CENTER]
    }
    fn linear(bytes: &[u8]) -> [f32; 4] {
        let p = bytes.as_chunks::<8>().0[CENTER];
        std::array::from_fn(|i| f16::from_le_bytes([p[2 * i], p[2 * i + 1]]).to_f32())
    }
    fn check_half(p: [u8; 4]) {
        for (a, b) in p.into_iter().zip([255, 137, 0, 128]) {
            assert!(a.abs_diff(b) <= 1, "{p:?}");
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn film_edges_match_per_sample_compositing_after_resize_and_draft() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut r = Renderer::new(&device);
        let mut s = card();
        s.objects[0].transform.rotation.z = 23.;
        s.objects[0].material.roughness = 0.2;
        s.objects[0].material.emission = 8.;
        let mut layer = s.objects[0].clone();
        layer.transform.position.x = 1000.;
        layer.material.opacity = 0.5;
        layer.cast_shadow = false;
        let render =
            |r: &mut Renderer, s: &Scene| r.export_linear(&device, &queue, s, [W, H]).unwrap();
        for glossy in [false, true] {
            s.reflections = glossy;
            s.export_samples = 1;
            r.render(&device, &queue, &s, W + 1, H);
            assert!(r.targets.as_ref().unwrap().resolve.is_none());
            let baseline = render(&mut r, &s);
            assert!(r.targets.as_ref().unwrap().resolve.is_some());
            assert_eq!(r.targets.as_ref().unwrap().reflections.is_some(), glossy);
            // An offscreen layer forces the per-sample transparency path.
            // The card and background have exactly representable colors.
            s.objects.push(layer.clone());
            let layered = render(&mut r, &s);
            assert!(r.targets.as_ref().unwrap().transparency.is_some());
            assert!(baseline == layered);
            s.objects.pop();
            r.render(&device, &queue, &s, W, H);
            assert!(baseline == render(&mut r, &s));
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn progressive_camera_discards_partial_frames_and_matches_export() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = Renderer::new(&device);
        let mut scene = card();
        scene.export_samples = 8;
        scene.shutter = 180;
        for (frame, x) in [(1, -0.5), (3, 0.5)] {
            let mut camera = scene.camera;
            camera.target.x = x;
            scene.camera_keys.insert(frame, camera);
        }
        scene.seek(2).unwrap();
        let draft = renderer.render(&device, &queue, &scene, W, H);
        let original = renderer.readback(&device, &queue, &draft).unwrap();
        for index in 0..5 {
            assert!(
                renderer
                    .preview_sample(&device, &queue, &scene, [W, H], index)
                    .unwrap()
                    .is_none()
            );
        }
        assert!(renderer.readback(&device, &queue, &draft).unwrap() == original);
        // Restart on the same targets, then change dimensions and sample count.
        scene.objects[0].material.color = Vec3::Y;
        for (count, w, h) in [(8, W, H), (4, 64, 40), (16, 64, 40), (1, W, H)] {
            scene.export_samples = count;
            for i in 0..count {
                let tex = renderer
                    .preview_sample(&device, &queue, &scene, [w, h], i)
                    .unwrap();
                if i + 1 < count {
                    assert!(tex.is_none());
                    continue;
                }
                let pixels = renderer.readback(&device, &queue, &tex.unwrap()).unwrap();
                let export = renderer
                    .export_pixels(&device, &queue, &scene, w, h)
                    .unwrap();
                assert!(pixels == export, "{count} passes");
                assert_eq!(
                    pixels.as_chunks::<4>().0[((h / 2) * w + w / 2) as usize][1],
                    255
                );
            }
            assert!(
                renderer
                    .preview_sample(&device, &queue, &scene, [w, h], count)
                    .is_err()
            );
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn odd_mips_preserve_alpha_and_moving_cutouts() {
        use glam::Vec2;
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = Renderer::new(&device);
        let mut image = |s: &Scene| renderer.export_pixels(&device, &queue, s, W, H).unwrap();
        let mut s = card();
        s.transparent_background = true;
        s.objects[0].material.use_texture_alpha = true;
        // Repeating hundreds of times across one card forces sampling of the
        // terminal 1×1 mip. The last row and column must keep their full area.
        // 4×4 is an even control. 6×2 becomes odd only at the second reduction.
        for (width, height) in [(4, 4), (6, 2), (1, 3), (3, 1), (3, 5), (5, 3)] {
            let mut rgba = Vec::new();
            for y in 0..height {
                for x in 0..width {
                    let edge = (width > 1 && x + 1 == width) || (height > 1 && y + 1 == height);
                    rgba.extend([255, 255, 255, if edge { 255 } else { 30 }]);
                }
            }
            let total: u32 = rgba
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| u32::from(p[3]))
                .sum();
            let expected = ((total + width * height / 2) / (width * height)) as u8;
            s.objects[0].texture = Some(Arc::new(Texture {
                width,
                height,
                rgba,
                uv: vec![Vec2::ZERO, Vec2::X * 512., Vec2::ONE * 512., Vec2::Y * 512.],
                finish: None,
            }));
            let p = center(&image(&s));
            assert!(
                p[3].abs_diff(expected) <= 2,
                "{width}×{height} minified to {p:?}, expected alpha {expected}"
            );
        }

        // The 5×3 map averages (7×255 + 8×30) / 15 = 135. Its silhouette
        // should travel with the camera below that threshold and vanish above.
        s.export_samples = 4;
        s.shutter = 360;
        for (key, x) in [(1, -0.2), (5, 0.2)] {
            let mut camera = s.camera;
            camera.target.x = x;
            s.camera_keys.insert(key, camera);
        }
        let mut previous_left = W as usize;
        for frame in 2..=4 {
            s.seek(frame).unwrap();
            s.objects[0].material.alpha_cutoff = Some(0.5);
            let visible = image(&s);
            assert_eq!(center(&visible)[3], 255);
            let left = visible
                .as_chunks::<4>()
                .0
                .iter()
                .skip(CENTER - W as usize / 2)
                .position(|p| p[3] == 255)
                .unwrap();
            assert!(left < previous_left, "Card stopped at frame {frame}");
            previous_left = left;
            s.objects[0].material.alpha_cutoff = Some(0.56);
            assert!(image(&s).as_chunks::<4>().0.iter().all(|p| p[3] == 0));
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn transparent_film_resolves_surfaces_glass_and_restores_opaque_output() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut r = Renderer::new(&device);
        let mut s = card();
        let image =
            |r: &mut Renderer, s: &Scene| r.export_pixels(&device, &queue, s, W, H).unwrap();
        let viewport = |r: &mut Renderer, s: &Scene| {
            let t = r.render(&device, &queue, s, W, H);
            r.readback(&device, &queue, &t).unwrap()
        };
        let baseline = image(&mut r, &s);
        assert_eq!(baseline, viewport(&mut r, &s));
        s.transparent_background = true;
        assert_eq!(baseline, viewport(&mut r, &s));
        let raw = image(&mut r, &s);
        assert_eq!(&raw[..4], &[0; 4]);
        assert_eq!(center(&raw), center(&baseline));
        let mut edges = 0;
        for p in raw.as_chunks::<4>().0 {
            if p[3] == 0 {
                assert_eq!(*p, [0; 4]);
            } else if p[3] != 255 {
                assert!(p[0] == 255 && p[1].abs_diff(137) <= 1 && p[2] == 0, "{p:?}");
                edges += 1;
            }
        }
        assert!(edges > 20);
        s.grid = true;
        assert_eq!(raw, image(&mut r, &s));
        s.grid = false;
        s.objects[0].material.opacity = 0.5;
        check_half(center(&image(&mut r, &s)));
        let exr = r.export_linear(&device, &queue, &s, [W, H]).unwrap();
        assert_eq!(&exr[..8], &[0; 8]);
        for (a, b) in linear(&exr).into_iter().zip([0.5, 0.125, 0., 0.5]) {
            assert!((a - b).abs() < 0.001);
        }
        let mut back = s.objects[0].clone();
        back.transform.position.z = -0.5;
        s.objects.push(back);
        assert!(center(&image(&mut r, &s))[3].abs_diff(191) <= 1);
        s.objects[1].material.opacity = 1.;
        assert_eq!(center(&image(&mut r, &s))[3], 255);
        s.objects.pop();
        s.objects[0].material.alpha_cutoff = Some(0.6);
        assert_eq!(center(&image(&mut r, &s)), [0; 4]);
        s.objects[0].material.alpha_cutoff = Some(0.5);
        assert_eq!(center(&image(&mut r, &s))[3], 255);
        s.objects[0].material.alpha_cutoff = None;
        s.objects[0].material.opacity = 0.001;
        assert_eq!(center(&image(&mut r, &s)), [0; 4]);
        s.objects[0].material.opacity = 1.;
        s.objects[0].transform.scale = Vec3::ONE;
        s.objects[0].material.glass = Some(Glass {
            ior: 1.,
            distance: 0.1,
        });
        s.objects[0].material.emission = 0.;
        s.objects[0].material.color = Vec3::new(1., 0.25, 0.0625);
        let a = 1.0_f32 - (0.2126 + 0.7152 * 0.25 + 0.0722 * 0.0625);
        assert!(center(&image(&mut r, &s))[3].abs_diff((255. * a).round() as u8) <= 1);
        assert_eq!(image(&mut r, &card()), baseline);
        let mut opaque = card();
        opaque.export_samples = 4;
        let saved = image(&mut r, &opaque);
        assert!(saved.as_chunks::<4>().0.iter().all(|p| p[3] == 255));
        image(&mut r, &s);
        assert_eq!(image(&mut r, &opaque), saved);
    }

    #[test]
    fn local_disk_groups_cover_time_and_shadow_taps_equally() {
        let base = Frame::new(&Scene::default(), 1.6);
        for count in [1, 4, 8, 16] {
            let mut visits = [[0; 2]; 2];
            let mut time = [0; 2];
            let mut squared = [0; 2];
            for index in 0..count {
                let mut frame = base;
                Sample {
                    index,
                    count,
                    linear: false,
                }
                .jitter(&mut frame, [640, 400], true);
                let phase = frame.shadow_filter.z;
                let group = (phase.fract() * 2.) as usize;
                visits[group][phase as usize] += 1;
                time[group] += index;
                squared[group] += index * index;
            }
            if count >= 8 {
                assert_eq!(visits, [[count / 4; 2]; 2]);
                assert_eq!(time[0], time[1]);
                assert_eq!(squared[0], squared[1]);
            } else {
                assert_eq!(visits, [[count, 0], [0, 0]]);
            }
        }
    }

    #[test]
    fn sample_rotations_preserve_a_single_sun_projection() {
        let scene = Scene::default();
        let base = Frame::new(&scene, 1.6);
        for count in [1, 4, 8, 16] {
            let mut sum = [glam::Vec2::ZERO; 2];
            let mut visits = [0; 2];
            for index in 0..count {
                let mut frame = base;
                Sample {
                    index,
                    count,
                    linear: false,
                }
                .jitter(&mut frame, [640, 400], false);
                let rotation = frame.shadow_filter.truncate().truncate();
                assert!((rotation.length() - 1.).abs() < 1e-6);
                assert_eq!(frame.light_proj, base.light_proj);
                assert_eq!(frame.sun, base.sun);
                if count == 1 {
                    assert_eq!(frame.shadow_filter, base.shadow_filter);
                    assert_eq!(frame.view_proj, base.view_proj);
                }
                let first = frame.shadow_filter.z as usize;
                sum[first] += rotation;
                visits[first] += 1;
            }
            if count > 1 {
                assert!(sum.iter().all(|s| s.length() < 2e-6));
            }
            assert_eq!(
                visits,
                if count >= 8 {
                    [count / 2; 2]
                } else {
                    [count, 0]
                }
            );
        }
    }

    #[test]
    fn moving_pixel_offsets_are_centered_and_uncorrelated_with_time() {
        for count in [4, 8, 16] {
            let mut mean = glam::Vec2::ZERO;
            let mut covariance = glam::Vec2::ZERO;
            let mut points = BTreeSet::new();
            for index in 0..count {
                let sample = Sample {
                    index,
                    count,
                    linear: false,
                };
                let (x, y) = sample.footprint(true);
                let point = glam::Vec2::new(x, y);
                assert!(point.abs().max_element() < 0.5);
                assert!(points.insert((x.to_bits(), y.to_bits())));
                mean += point;
                covariance += point * ((index as f32 + 0.5) / count as f32 - 0.5);
            }
            assert_eq!(mean, glam::Vec2::ZERO);
            assert_eq!(covariance, glam::Vec2::ZERO);
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn reversing_one_pixel_motion_preserves_edge_spread() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut r = Renderer::new(&device);
        let mut s = card();
        s.transparent_background = true;
        s.shutter = 360;
        let unit = 2. * s.camera.distance * (0.5 * s.camera.fov.to_radians()).tan() / H as f32;
        // Move a card by one pixel over the shutter. Sample the alpha across
        // the moving edge at four subpixel phases to estimate its variance.
        for count in [4, 8, 16] {
            s.export_samples = count;
            for axis in [Vec3::X, Vec3::Y] {
                let stride = if axis == Vec3::X { 1 } else { -(W as i32) };
                let mut spread = |sign: f32| {
                    let mut moment = 0.;
                    for phase in [-0.375, -0.125, 0.125, 0.375] {
                        let o = &mut s.objects[0];
                        for k in 1..=3 {
                            let edge = phase + sign * (k as f32 - 2.);
                            o.keys.insert(
                                k,
                                Transform {
                                    position: axis * (0.55 + unit * edge),
                                    ..o.transform
                                },
                            );
                        }
                        s.seek(2).unwrap();
                        let pixels = r.export_pixels(&device, &queue, &s, W, H).unwrap();
                        let mut prev = 0.;
                        for i in -2..=2 {
                            let p = (CENTER as i32 + stride * i) as usize;
                            let alpha = pixels[p * 4 + 3] as f32 / 255.;
                            moment += (alpha - prev) * (i as f32 - 0.5 - phase).powi(2);
                            prev = alpha;
                        }
                        assert_eq!(prev, 1.);
                    }
                    moment / 4.
                };
                let forward = spread(1.);
                let reverse = spread(-1.);
                assert!(
                    (forward - reverse).abs() < 0.06,
                    "{axis} at {count} samples: {forward} vs {reverse}"
                );
            }
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn transparent_film_tracks_shutter_aperture_and_environment() {
        use crate::environment::{Environment, Panorama};
        let (device, queue) = crate::offscreen().unwrap();
        let mut r = Renderer::new(&device);
        let mut s = card();
        s.transparent_background = true;
        s.export_samples = 4;
        s.shutter = 360;
        let card0 = &mut s.objects[0];
        for (key, x) in [(1, -0.45), (3, 1.55)] {
            card0.keys.insert(
                key,
                Transform {
                    position: Vec3::X * x,
                    ..card0.transform
                },
            );
        }
        s.seek(2).unwrap();
        let image =
            |r: &mut Renderer, s: &Scene| r.export_pixels(&device, &queue, s, W, H).unwrap();
        check_half(center(&image(&mut r, &s)));
        let rgba = linear(&r.export_linear(&device, &queue, &s, [W, H]).unwrap());
        assert_eq!(rgba, [0.5, 0.125, 0., 0.5]);
        s.shutter = 0;
        let timed = |r: &mut Renderer, fraction| {
            r.export_timed(
                &device,
                &queue,
                &s,
                [W, H],
                Capture {
                    fraction,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        assert_eq!(center(&timed(&mut r, 0.25)), [0; 4]);
        assert_eq!(center(&timed(&mut r, -0.25))[3], 255);
        let mut s = card();
        s.transparent_background = true;
        s.aperture = 1.;
        s.focus = 1.;
        let blurred = image(&mut r, &s);
        assert!(
            blurred
                .as_chunks::<4>()
                .0
                .iter()
                .any(|p| (2..62).contains(&p[3]))
        );
        for p in blurred.as_chunks::<4>().0.iter().filter(|p| p[3] > 4) {
            assert!(p[0] >= 254 && p[1].abs_diff(137) <= 2 && p[2] == 0, "{p:?}");
        }
        s.aperture = 0.;
        s.reflections = true;
        s.environment = Some(Environment::new(
            Panorama::new(8, 4, vec![Vec3::Y; 32]).unwrap(),
        ));
        s.objects[0].material.emission = 0.;
        s.objects[0].material.metallic = 1.;
        s.objects[0].material.color = Vec3::ONE;
        let mirror = image(&mut r, &s);
        assert_eq!(&mirror[..4], &[0; 4]);
        let p = center(&mirror);
        assert!(p[1] > 220 && p[0] == 0 && p[2] == 0 && p[3] == 255, "{p:?}");
        s.bloom = 0.4;
        s.fog = 0.1;
        let effects = image(&mut r, &s);
        assert_eq!(&effects[..4], &[0; 4]);
        assert_eq!(center(&effects)[3], 255);
        assert!(center(&effects)[2] > 10);
    }
}
