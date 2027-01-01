//! Offline accumulation on the GPU. One readback per complete output frame.
use super::*;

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
    pub(super) fn jitter(&self, frame: &mut Frame, size: [u32; 2]) {
        frame.light_count[2] = self.count;
        if self.count < 2 {
            return;
        }
        // Centered Hammersley sequence. Every pixel sees the same stratified
        // footprint each frame. Only the primary rays move, never the light.
        let x = (self.index as f32 + 0.5) / self.count as f32 - 0.5;
        let y = self.index.reverse_bits() as f32 / 4294967296. + 0.5 / self.count as f32 - 0.5;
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
        let count = scene.export_samples;
        for index in 0..count {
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
                Sample {
                    index,
                    count,
                    linear: capture.linear,
                },
                scene.transparent_background,
            );
            if index + 1 == count {
                return self.readback(device, queue, &texture);
            }
        }
        Err("Missing export samples".into())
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
