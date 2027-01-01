//! Weighted blended transparency after McGuire and Bavoil (JCGT 2013).
//! Summing optical thickness replaces the multiplicative transmittance target,
//! so both outputs can share additive blending. Solid texels write real depth.
use super::*;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Coverage {
    Invisible,
    Opaque,
    Mask,
    Mixed,
    Fractional,
}
impl Coverage {
    pub fn new(object: &Object, vertex_alpha: bool) -> Self {
        let m = object.material;
        // A fully covered glass sample still passes light. The cutoff only
        // decides where glass exists, never where to write opaque depth.
        if m.glass.is_some() {
            if m.opacity == 0. && m.alpha_cutoff != Some(0.) {
                Self::Invisible
            } else {
                Self::Fractional
            }
        } else if !object.blended_with_vertex_alpha(vertex_alpha) {
            Self::Opaque
        } else if m.alpha_cutoff.is_some() {
            Self::Mask
        } else if m.opacity == 0. {
            Self::Invisible
        } else if m.opacity == 1. {
            Self::Mixed
        } else {
            Self::Fractional
        }
    }
    pub fn solid(self) -> bool {
        matches!(self, Self::Mask | Self::Mixed)
    }
    pub fn partial(self) -> bool {
        matches!(self, Self::Fractional | Self::Mixed)
    }
}

pub(super) const MOMENTS: wgpu::TextureFormat = wgpu::TextureFormat::Rg16Float;
const SUM: wgpu::BlendComponent = wgpu::BlendComponent {
    src_factor: wgpu::BlendFactor::One,
    dst_factor: wgpu::BlendFactor::One,
    operation: wgpu::BlendOperation::Add,
};
pub(super) const ADDITIVE: wgpu::BlendState = wgpu::BlendState {
    color: SUM,
    alpha: SUM,
};

pub(super) struct Pipelines {
    // Outer index selects depth-writing or fractional. Inner selects albedo map.
    pub shading: [[wgpu::RenderPipeline; 2]; 2],
    pub resolve: [wgpu::RenderPipeline; 2],
    shader: wgpu::ShaderModule,
    glass: HashMap<(bool, bool), wgpu::RenderPipeline>,
}
impl Pipelines {
    pub fn new(device: &wgpu::Device) -> Self {
        let shader = studio_shader(device);
        let pair = |plain, textured| {
            [
                pipeline(device, &shader, "project", Some((plain, HDR))),
                pipeline(device, &shader, "project_textured", Some((textured, HDR))),
            ]
        };
        Self {
            shading: [
                pair("mask_plain", "mask_textured"),
                pair("blend_plain", "blend_textured"),
            ],
            resolve: ["resolve_layers", "resolve_glass"]
                .map(|entry| pipeline(device, &shader, "screen", Some((entry, HDR)))),
            shader,
            glass: HashMap::new(),
        }
    }

    // RGB optical depth needs two extra channels only on frames with glass.
    // All layers sharing that pass must agree on the attachment format.
    pub fn glass_pipeline(
        &mut self,
        device: &wgpu::Device,
        colored: bool,
        textured: bool,
    ) -> &wgpu::RenderPipeline {
        self.glass.entry((colored, textured)).or_insert_with(|| {
            let (vertex, fragment) = match (colored, textured) {
                (false, false) => ("project", "blend_plain"),
                (false, true) => ("project_textured", "blend_textured"),
                (true, false) => ("project_color", "blend_color"),
                (true, true) => ("project_color_textured", "blend_color_textured"),
            };
            pipeline_with_moments(device, &self.shader, vertex, Some((fragment, HDR)), HDR)
        })
    }
}
pub(super) struct Buffers {
    accumulation: wgpu::TextureView,
    pub(super) moments: wgpu::TextureView,
    pub resolve: wgpu::BindGroup,
    pub glass: bool,
}
impl Buffers {
    pub fn new(
        device: &wgpu::Device,
        extent: [u32; 2],
        opaque: &wgpu::TextureView,
        frame: &wgpu::Buffer,
        pipes: &Pipelines,
        glass: bool,
    ) -> Self {
        use wgpu::BindingResource::TextureView;
        let make = |label, format| {
            attachment(device, label, extent, format, SAMPLES).create_view(&Default::default())
        };
        let accumulation = make("Weighted layer colors", HDR);
        let moments = make(
            "Optical thickness and selection",
            if glass { HDR } else { MOMENTS },
        );
        let resolve = bind(
            device,
            &pipes.resolve[usize::from(glass)],
            &[
                (0, frame.as_entire_binding()),
                (9, TextureView(opaque)),
                (10, TextureView(&accumulation)),
                (11, TextureView(&moments)),
            ],
        );
        Self {
            accumulation,
            moments,
            resolve,
            glass,
        }
    }
    pub fn begin<'a>(
        &self,
        encoder: &'a mut wgpu::CommandEncoder,
        depth: &wgpu::TextureView,
    ) -> wgpu::RenderPass<'a> {
        encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Accumulate transparent surfaces"),
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: depth,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            color_attachments: &[&self.accumulation, &self.moments].map(|view| {
                Some(wgpu::RenderPassColorAttachment {
                    view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })
            }),
            ..Default::default()
        })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use glam::Vec2;

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn glass_coverage_and_tint() {
        use crate::environment::{Environment, Panorama};
        use crate::scene::Glass;
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = Renderer::new(&device);
        let mut s = Scene::empty();
        s.ambient = 0.;
        s.energy = 0.;
        s.grid = false;
        s.background = Vec3::ZERO;
        s.camera.target = Vec3::ZERO;
        s.camera.yaw = 0.;
        s.camera.pitch = 0.;
        s.camera.distance = 4.;
        let image = |r: &mut Renderer, s: &Scene| {
            let texture = r.render(&device, &queue, s, 97, 65);
            r.readback(&device, &queue, &texture).unwrap()
        };
        let center = |r: &mut Renderer, s: &Scene| image(r, s).as_chunks::<4>().0[97 * 32 + 48];
        let mut pane = Object::new("Glass", Mesh::plane(), false);
        pane.transform.rotation.x = 90.;
        pane.material.glass = Some(Glass {
            ior: 1.,
            distance: 0.1,
        });
        pane.material.color = Vec3::new(1., 0.25, 0.0625);
        let mut wall = pane.clone();
        wall.material.glass = None;
        wall.material.emission = 1.;
        wall.material.color = Vec3::ONE;
        wall.transform.position.z = -1.;
        s.objects = vec![wall, pane.clone()];
        assert_eq!(s.pick(Vec2::ZERO, 97. / 65.).unwrap().index, 1);
        let tint = center(&mut renderer, &s);
        assert!(
            tint[0] == 255 && tint[1].abs_diff(137) <= 1 && tint[2].abs_diff(71) <= 1,
            "{tint:?}"
        );
        renderer.selected = Some(1);
        assert!(
            image(&mut renderer, &s)
                .as_chunks::<4>()
                .0
                .iter()
                .any(|p| { p[0] == 255 && p[1].abs_diff(166) <= 1 && p[2].abs_diff(41) <= 1 })
        );
        renderer.selected = None;
        s.objects[0].transform.position.z = 1.;
        assert_eq!(s.pick(Vec2::ZERO, 97. / 65.).unwrap().index, 0);
        assert_eq!(center(&mut renderer, &s), [255; 4]);
        s.objects[0].transform.position.z = -1.;
        s.objects[1].material.glass.as_mut().unwrap().distance = 0.2;
        assert!(center(&mut renderer, &s)[1].abs_diff(188) <= 1);

        // The cutoff controls presence, not transmission. A passing texel
        // with fractional vertex and map coverage remains tinted glass.
        s.objects[1] = pane.clone();
        s.objects[1].vertex_colors = Some(Arc::new(vec![Vec3::ONE.extend(0.5); 4]));
        s.objects[1].texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255, 255, 255, 128],
            uv: vec![Vec2::ZERO; 4],
            finish: None,
        }));
        s.objects[1].material.use_texture_alpha = true;
        s.objects[1].material.alpha_cutoff = Some(0.3);
        assert_eq!(center(&mut renderer, &s), [255; 4]);
        s.objects[1].material.alpha_cutoff = Some(0.25);
        assert_eq!(center(&mut renderer, &s), tint);
        s.objects[1].material.alpha_cutoff = None;
        let partial = center(&mut renderer, &s);
        assert!(partial[1].abs_diff(233) <= 1, "{partial:?}");
        s.objects[1].material.opacity = 0.;
        assert_eq!(center(&mut renderer, &s), [255; 4]);

        // Switch the same renderer from ordinary transparency to a mixed
        // pass and back. Both instances can share a mesh and a draw call.
        let mut veil = pane.clone();
        veil.material.glass = None;
        veil.material.opacity = 0.5;
        veil.transform.position.z = 0.5;
        s.objects[1] = veil;
        let gray = center(&mut renderer, &s);
        assert!(gray[..3].iter().all(|v| v.abs_diff(188) <= 1));
        s.objects.push(pane.clone());
        let mixed = center(&mut renderer, &s);
        assert!(
            mixed[0].abs_diff(188) <= 1 && mixed[1].abs_diff(99) <= 1 && mixed[2].abs_diff(49) <= 1,
            "{mixed:?}"
        );
        s.objects.swap(1, 2);
        assert_eq!(center(&mut renderer, &s), mixed);
        s.objects.remove(1);
        assert_eq!(center(&mut renderer, &s), gray);

        // A hidden red environment is reflected, never drawn as a backdrop.
        pane.material.color = Vec3::ONE;
        pane.material.glass = Some(Glass::default());
        s.objects = vec![pane];
        let mut environment = Environment::new(Panorama::new(8, 4, vec![Vec3::X; 32]).unwrap());
        environment.visible = false;
        s.environment = Some(environment);
        let normal = center(&mut renderer, &s);
        assert!(
            normal[0].abs_diff(56) <= 2 && normal[1..] == [0, 0, 255],
            "{normal:?}"
        );
        s.objects[0].transform.rotation.x = 25.;
        assert!(center(&mut renderer, &s)[0] > normal[0] + 20);
        s.objects[0].transform.rotation.x = 90.;
        s.objects[0].material.glass.as_mut().unwrap().ior = 2.5;
        assert!(center(&mut renderer, &s)[0] > normal[0] + 40);
        s.environment = None;
        s.sun = Vec3::Z;
        s.energy = 0.5;
        assert!(center(&mut renderer, &s)[1] > 30);
    }

    pub fn check_layers(renderer: &mut Renderer, device: &wgpu::Device, queue: &wgpu::Queue) {
        let mut s = Scene::empty();
        s.ambient = 0.;
        s.energy = 0.;
        s.background = Vec3::ZERO;
        s.grid = false;
        s.camera.target = Vec3::ZERO;
        s.camera.yaw = 0.;
        s.camera.pitch = 0.;
        s.camera.distance = 4.;
        let image =
            |r: &mut Renderer, s: &Scene| r.export_pixels(device, queue, s, 97, 65).unwrap();
        let center = |r: &mut Renderer, s: &Scene| image(r, s).as_chunks::<4>().0[97 * 32 + 48];
        let mut front = Object::new("Front", Mesh::plane(), false);
        front.transform.rotation.x = 90.;
        front.transform.position.z = 1.;
        front.material.color = Vec3::X;
        front.material.emission = 1.;
        front.material.opacity = 0.5;
        let mut behind = front.clone();
        behind.transform.position.z = -1.;
        behind.material.color = Vec3::Y;
        let mut wall = front.clone();
        wall.transform.position.z = 0.;
        wall.material.color = Vec3::Z;
        wall.material.opacity = 1.;
        s.objects = vec![wall.clone(), behind.clone()];
        assert_eq!(center(renderer, &s), [0, 0, 255, 255]);
        s.objects.push(front.clone());
        let p = center(renderer, &s);
        assert!(
            p[0].abs_diff(188) <= 1 && p[1] == 0 && p[2].abs_diff(188) <= 1,
            "{p:?}"
        );
        s.objects.reverse();
        assert_eq!(center(renderer, &s), p);
        s.reflections = true;
        s.export_samples = 4;
        assert_eq!(center(renderer, &s), p);
        s.reflections = false;
        s.export_samples = 1;

        // Both translucent cards now lie in front of the opaque wall.
        behind.transform.position.z = 0.;
        wall.transform.position.z = -1.;
        s.objects = vec![wall.clone(), behind.clone(), front.clone()];
        let p = center(renderer, &s);
        assert!(
            p[0] > p[1] && p[1] > 100 && p[2].abs_diff(137) <= 1,
            "{p:?}"
        );
        s.objects.reverse();
        assert_eq!(center(renderer, &s), p);

        // A half-alpha map multiplies the scalar opacity before the cutoff.
        front.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![255, 255, 255, 128],
            uv: vec![Vec2::ZERO; 4],
            finish: None,
        }));
        front.material.use_texture_alpha = true;
        s.objects = vec![wall.clone(), front.clone()];
        let p = center(renderer, &s);
        assert!(p[0].abs_diff(137) <= 1 && p[2].abs_diff(224) <= 1, "{p:?}");
        s.objects[1].material.alpha_cutoff = Some(0.3);
        assert_eq!(center(renderer, &s), [0, 0, 255, 255]);
        assert!(renderer.targets.as_ref().unwrap().transparency.is_none());
        s.objects[1].material.alpha_cutoff = Some(0.25);
        s.objects.push(behind);
        assert_eq!(center(renderer, &s), [255, 0, 0, 255]);
        s.objects[1].material.alpha_cutoff = None;
        s.objects[1].material.opacity = 1.;
        Arc::make_mut(s.objects[1].texture.as_mut().unwrap()).rgba[3] = 255;
        assert_eq!(center(renderer, &s), [255, 0, 0, 255]);
        Arc::make_mut(s.objects[1].texture.as_mut().unwrap()).rgba[3] = 0;
        assert_eq!(center(renderer, &s)[0], 0);
        s.objects[1].material.use_texture_alpha = false;
        assert_eq!(center(renderer, &s), [255, 0, 0, 255]);

        s.objects = vec![wall.clone()];
        let baseline = image(renderer, &s);
        front.material.opacity = 0.;
        s.objects.push(front);
        assert_eq!(image(renderer, &s), baseline);
        assert!(renderer.targets.as_ref().unwrap().transparency.is_none());
    }
}
