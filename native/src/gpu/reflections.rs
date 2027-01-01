//! Screen-space radiance is resolved before reflection and never fed back.
//! Reusing the depth-tested geometry keeps normals and albedo exact at glossy
//! pixels without permanent material buffers or a second set of per-sample data.
use super::*;

pub(super) const MAX_ROUGHNESS: f32 = 0.58;

pub(super) fn glossy(object: &Object) -> bool {
    object.material.roughness < MAX_ROUGHNESS
        || object.material.pattern != 0
        || object
            .texture
            .as_ref()
            .is_some_and(|tex| tex.finish.is_some())
}

pub(super) struct Pipelines {
    pub plain: wgpu::RenderPipeline,
    pub textured: wgpu::RenderPipeline,
}
impl Pipelines {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = studio_shader(device);
        Self {
            plain: pipeline(device, &shader, "project", Some(("reflect_plain", HDR))),
            textured: pipeline(
                device,
                &shader,
                "project_textured",
                Some(("reflect_textured", HDR)),
            ),
        }
    }
}
pub(super) struct Screen {
    pub radiance: wgpu::TextureView,
    pub plain: wgpu::BindGroup,
    sampler: wgpu::Sampler,
}
impl Screen {
    pub fn new(
        device: &wgpu::Device,
        size: [u32; 2],
        pipelines: &Pipelines,
        frame: &wgpu::Buffer,
        environment: &crate::environment::Texture,
    ) -> Self {
        let radiance =
            attachment(device, "Reflection source", size, HDR, 1).create_view(&Default::default());
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let plain = Self::group(device, pipelines, frame, &radiance, &sampler, environment);
        Self {
            radiance,
            plain,
            sampler,
        }
    }
    pub fn rebind(
        &mut self,
        device: &wgpu::Device,
        pipelines: &Pipelines,
        frame: &wgpu::Buffer,
        environment: &crate::environment::Texture,
    ) {
        self.plain = Self::group(
            device,
            pipelines,
            frame,
            &self.radiance,
            &self.sampler,
            environment,
        );
    }
    fn group(
        device: &wgpu::Device,
        pipelines: &Pipelines,
        frame: &wgpu::Buffer,
        radiance: &wgpu::TextureView,
        sampler: &wgpu::Sampler,
        environment: &crate::environment::Texture,
    ) -> wgpu::BindGroup {
        use wgpu::BindingResource::{Sampler, TextureView};
        bind(
            device,
            &pipelines.plain,
            &[
                (0, frame.as_entire_binding()),
                (3, TextureView(radiance)),
                (4, Sampler(sampler)),
                (13, TextureView(&environment.view)),
                (14, Sampler(&environment.sampler)),
            ],
        )
    }
    pub fn begin<'a>(
        &self,
        encoder: &'a mut wgpu::CommandEncoder,
        targets: &Targets,
        manual: bool,
    ) -> wgpu::RenderPass<'a> {
        let translucent = targets.transparency.is_some();
        let store = if translucent {
            wgpu::StoreOp::Store
        } else {
            wgpu::StoreOp::Discard
        };
        encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Glossy reflections"),
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &targets.depth,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store,
                }),
                stencil_ops: None,
            }),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &targets.samples,
                depth_slice: None,
                resolve_target: (!translucent && !manual).then_some(&targets.hdr),
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: if manual { wgpu::StoreOp::Store } else { store },
                },
            })],
            ..Default::default()
        })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use glam::Vec2;

    #[test]
    fn projected_stride_recovers_distance_for_jittered_views() {
        let scene = Scene::default();
        let mut frame = Frame::new(&scene, 1.6);
        film::Sample {
            index: 3,
            count: 8,
            linear: false,
        }
        .jitter(&mut frame, [960, 600], true);
        let start = scene.camera.target + Vec3::new(0.1, 0.4, 0.3);
        let p = frame.view_proj * start.extend(1.);
        let scale = Vec2::new(480., -300.);
        for direction in [Vec3::X, Vec3::NEG_Y, Vec3::Z, Vec3::NEG_Z] {
            let d = frame.view_proj * direction.extend(0.);
            let speed =
                ((d.truncate().truncate() - p.truncate().truncate() / p.w * d.w) * scale).length();
            let end = p + d * 2.;
            let s = ((end.truncate().truncate() / end.w - p.truncate().truncate() / p.w) * scale)
                .length();
            assert!((s * p.w / (speed - s * d.w) - 2.).abs() < 1e-4);
        }
    }
    pub fn check_reflections(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.energy = 0.;
        scene.ambient = 0.;
        scene.background = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.4;
        scene.camera.target = Vec3::Y * 0.5;
        scene.camera.distance = 6.;
        scene.camera.fov = 44.;
        let mut floor = Object::new("Mirror", Mesh::plane(), false);
        floor.material.color = Vec3::ONE;
        floor.material.metallic = 1.;
        floor.material.roughness = 0.08;
        floor.transform.scale = Vec3::splat(3.);
        let mut card = Object::new("Light", Mesh::plane(), false);
        card.material.color = Vec3::new(1., 0.25, 0.);
        card.material.emission = 1.;
        card.material.roughness = 0.8;
        card.transform.rotation.x = 90.;
        card.transform.scale = Vec3::splat(0.48);
        card.transform.position = Vec3::Y;
        scene.objects = vec![floor, card];
        let render = |renderer: &mut Renderer, scene: &Scene| {
            renderer
                .export_pixels(device, queue, scene, 161, 161)
                .unwrap()
        };
        let pixel = |bytes: &[u8], world: Vec3| {
            let projected = scene.camera.view_projection(1.).project_point3(world);
            let x = ((1. + projected.x) * 80.5) as usize;
            let y = ((1. - projected.y) * 80.5) as usize;
            bytes.as_chunks::<4>().0[y * 161 + x]
        };
        let baseline = render(renderer, &scene);
        assert_eq!(pixel(&baseline, -Vec3::Y), [0, 0, 0, 255]);
        scene.reflections = true;
        let reflected = render(renderer, &scene);
        let mirror = pixel(&reflected, -Vec3::Y);
        assert!(
            mirror[0] > 235 && mirror[1] > 100 && mirror[2] == 0,
            "{mirror:?}"
        );
        assert_eq!(pixel(&baseline, Vec3::Y), pixel(&reflected, Vec3::Y));
        scene.export_samples = 4;
        assert!(pixel(&render(renderer, &scene), -Vec3::Y)[0] > 235);
        scene.export_samples = 1;
        scene.objects[1].visible = false;
        let missing = render(renderer, &scene);
        assert!(
            missing
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| *p == [0, 0, 0, 255])
        );
        scene.objects[1].visible = true;
        scene.objects[0].material.roughness = 0.44;
        let satin = pixel(&render(renderer, &scene), -Vec3::Y);
        assert!((100..210).contains(&satin[0]), "{satin:?}");
        scene.objects[0].material.roughness = 0.08;
        scene.objects[0].material.metallic = 0.;
        let dielectric = pixel(&render(renderer, &scene), -Vec3::Y);
        assert!((10..135).contains(&dielectric[0]), "{dielectric:?}");
        scene.objects[0].material.metallic = 1.;
        scene.objects[0].texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![0, 255, 0, 255],
            uv: vec![Vec2::ZERO; 4],
            finish: None,
        }));
        let mapped = pixel(&render(renderer, &scene), -Vec3::Y);
        assert!(mapped[0] < 85 && mapped[1] > 100, "{mapped:?}");
        // An odd-width map minifies to G=140 and B=128. Compare against
        // scalar controls. The unscaled roughness would skip reflections.
        scene.objects[0].texture = None;
        scene.objects[0].material.roughness = 0.8 * (140. / 255.);
        scene.objects[0].material.metallic = 128. / 255.;
        let scalar = pixel(&render(renderer, &scene), -Vec3::Y);
        assert!(scalar[0] > 30);
        scene.objects[0].material.roughness = 0.8;
        scene.objects[0].material.metallic = 1.;
        scene.objects[0].texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255; 4],
            uv: vec![Vec2::ZERO, Vec2::X * 512., Vec2::ONE * 512., Vec2::Y * 512.],
            finish: Some(Arc::new(crate::texture::FinishMap {
                width: 3,
                height: 1,
                rgba: vec![0, 0, 0, 0, 0, 165, 129, 0, 255, 255, 255, 255],
            })),
        }));
        for colored in [true, false] {
            scene.objects[0].vertex_colors = colored.then(|| Arc::new(vec![Vec4::ONE; 4]));
            let sampled = pixel(&render(renderer, &scene), -Vec3::Y);
            assert!(
                sampled[0].abs_diff(scalar[0]) <= 2,
                "{sampled:?} {scalar:?}"
            );
        }
        scene.objects[0].texture = None;
        assert_eq!(render(renderer, &scene), baseline);
        assert!(renderer.targets.as_ref().unwrap().reflections.is_none());
        scene.objects[0].material.roughness = 0.08;
        assert_eq!(render(renderer, &scene), reflected);
        scene.reflections = false;
        assert_eq!(render(renderer, &scene), baseline);
        assert!(renderer.targets.as_ref().unwrap().reflections.is_none());
    }
}
