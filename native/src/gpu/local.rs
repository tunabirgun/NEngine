//! One depth layer per spotlight, or six overlapping faces for omnidirectional
//! and very wide lights. The overlap keeps the PCF kernel inside a single view.
use super::*;

const SIZE: u32 = 512;
const NEAR: f32 = 0.01;
const CUBE: [Vec3; 6] = [
    Vec3::X,
    Vec3::NEG_X,
    Vec3::Y,
    Vec3::NEG_Y,
    Vec3::Z,
    Vec3::NEG_Z,
];

pub(super) fn projections(frame: &mut Frame, enabled: bool) -> Vec<Mat4> {
    let mut views = Vec::new();
    if enabled {
        for light in &mut frame.lights[..frame.light_count[0] as usize] {
            let cos = light.intensity_outer.w;
            // A cone wider than 120 degrees spends most of its map at grazing angles.
            let cube = cos < 0.5;
            let slope = if cube {
                1.
            } else {
                (1. - cos * cos).sqrt() / cos
            };
            let slope = slope * (SIZE as f32 / (SIZE - 24) as f32);
            let dir = light.direction_inner.truncate();
            let directions = if cube {
                &CUBE[..]
            } else {
                std::slice::from_ref(&dir)
            };
            light.shadow = Vec4::new(views.len() as f32, directions.len() as f32, slope, NEAR);
            let projection =
                glam::camera::rh::proj::directx::perspective(2. * slope.atan(), 1., NEAR, 10000.);
            for &direction in directions {
                let up = if direction.y.abs() > 0.99 {
                    Vec3::Z
                } else {
                    Vec3::Y
                };
                let view = glam::camera::rh::view::look_to_mat4(
                    light.position_radius2.truncate(),
                    direction,
                    up,
                );
                views.push(projection * view);
            }
        }
    }
    views
}

pub(super) struct Face {
    pub depth: wgpu::TextureView,
    pub bind: wgpu::BindGroup,
    pub dirty: bool,
    matrix: Mat4,
}

pub(super) struct Atlas {
    array: wgpu::TextureView,
    pub faces: Vec<Face>,
    matrices: wgpu::Buffer,
    casters: ShadowCache,
}

impl Atlas {
    pub fn new(device: &wgpu::Device, count: usize, depth_pass: &wgpu::RenderPipeline) -> Self {
        let matrices = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Local light projections"),
            size: (MAX_LIGHTS * CUBE.len() * size_of::<Mat4>()) as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        // The same shade pipeline accepts an inert one-pixel view when disabled.
        let side = if count == 0 { 1 } else { SIZE };
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Local light depth maps"),
            size: wgpu::Extent3d {
                width: side,
                height: side,
                depth_or_array_layers: count.max(1) as u32,
            },
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH,
            mip_level_count: 1,
            sample_count: 1,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let array = texture.create_view(&wgpu::TextureViewDescriptor {
            dimension: Some(wgpu::TextureViewDimension::D2Array),
            ..Default::default()
        });
        let faces = (0..count as u32)
            .map(|index| {
                let depth = texture.create_view(&wgpu::TextureViewDescriptor {
                    dimension: Some(wgpu::TextureViewDimension::D2),
                    base_array_layer: index,
                    array_layer_count: Some(1),
                    ..Default::default()
                });
                let layer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                    label: Some("Local light layer"),
                    contents: bytemuck::bytes_of(&[index, 0, 0, 0]),
                    usage: wgpu::BufferUsages::UNIFORM,
                });
                let bind = bind(
                    device,
                    depth_pass,
                    &[
                        (7, matrices.as_entire_binding()),
                        (8, layer.as_entire_binding()),
                    ],
                );
                Face {
                    depth,
                    bind,
                    dirty: true,
                    matrix: Mat4::ZERO,
                }
            })
            .collect();
        Self {
            array,
            faces,
            matrices,
            casters: Default::default(),
        }
    }

    // Environment changes only affect the shading bindings. Existing depth
    // layers remain valid until update observes new geometry or projections.
    pub fn shading(
        &self,
        device: &wgpu::Device,
        pipeline: &wgpu::RenderPipeline,
        frame: &wgpu::Buffer,
        (sun, pcf): (&wgpu::TextureView, &wgpu::Sampler),
        environment: &crate::environment::Texture,
    ) -> wgpu::BindGroup {
        use wgpu::BindingResource::{Sampler, TextureView};
        bind(
            device,
            pipeline,
            &[
                (0, frame.as_entire_binding()),
                (1, TextureView(sun)),
                (2, Sampler(pcf)),
                (6, TextureView(&self.array)),
                (7, self.matrices.as_entire_binding()),
                (13, TextureView(&environment.view)),
                (14, Sampler(&environment.sampler)),
            ],
        )
    }

    pub fn update(
        &mut self,
        queue: &wgpu::Queue,
        views: &[Mat4],
        casters: impl Iterator<Item = (Weak<Mesh>, Mat4)>,
    ) {
        if views.is_empty() {
            return;
        }
        let changed = self.casters.update(Mat4::IDENTITY, casters);
        let mut upload = false;
        for (face, &projection) in self.faces.iter_mut().zip(views) {
            face.dirty = changed || face.matrix != projection;
            if face.matrix != projection {
                face.matrix = projection;
                upload = true;
            }
        }
        if upload {
            queue.write_buffer(&self.matrices, 0, bytemuck::cast_slice(views));
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::scene::Light;

    #[test]
    fn projections_cover_the_cone_and_all_cube_boundaries() {
        let mut scene = Scene::empty();
        let position = Vec3::new(-1., 2., 4.);
        let spot = Light {
            position,
            direction: Vec3::NEG_Y,
            ..Light::new(Vec3::ZERO, true, 1.)
        };
        let point = Light { angle: 0., ..spot };
        scene.lights = vec![
            Light {
                visible: false,
                ..spot
            },
            spot,
            point,
            Light {
                angle: 179.,
                ..spot
            },
        ];
        let mut frame = Frame::new(&scene, 1.);
        assert!(projections(&mut frame, false).is_empty());
        let views = projections(&mut frame, true);
        assert_eq!(views.len(), 13);
        assert_eq!(frame.lights[0].shadow.x, 0.);
        assert_eq!(frame.lights[1].shadow.x, 1.);
        assert_eq!(frame.lights[2].shadow.x, 7.);
        let edge = views[0].project_point3(
            position + spot.direction + Vec3::X * (spot.angle.to_radians() * 0.5).tan(),
        );
        assert!(edge.x.abs() > 0.9 && edge.x.abs() < 1.);
        for (i, dir) in CUBE.into_iter().enumerate() {
            let projection = views[i + 1];
            let center = projection.project_point3(position + dir);
            assert!(center.truncate().length() < 1e-5);
            assert!((0.0..1.).contains(&center.z));
            for side in CUBE.into_iter().filter(|s| s.dot(dir) == 0.) {
                let edge = projection.project_point3(position + dir + side);
                assert!(edge.truncate().abs().max_element() < 1. - 2. * 9. / SIZE as f32);
            }
        }
        scene.lights = vec![point; MAX_LIGHTS];
        assert_eq!(projections(&mut Frame::new(&scene, 1.), true).len(), 48);
    }

    pub(in crate::gpu) fn check_local_shadows(
        renderer: &mut Renderer,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
    ) {
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.ambient = 0.;
        scene.energy = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.camera.pitch = 0.55;
        scene.camera.distance = 4.;
        scene
            .objects
            .push(Object::new("Receiver", Mesh::plane(), false));
        let mut blocker = Object::new("Blocker", Mesh::cube(), false);
        blocker.transform.position = Vec3::Y;
        blocker.transform.scale = Vec3::splat(0.17);
        scene.objects.push(blocker);
        let point = Light {
            position: 2. * Vec3::Y,
            direction: Vec3::NEG_Y,
            radius: 0.08,
            power: 52.,
            ..Light::new(Vec3::ZERO, false, 1.)
        };
        let render = |renderer: &mut Renderer, s: &Scene| {
            let texture = renderer.render(device, queue, s, 97, 97);
            renderer.readback(device, queue, &texture).unwrap()
        };
        let center = |bytes: &[u8]| bytes.as_chunks::<4>().0[48 * 97 + 48];
        for angle in [0., 55., 179.] {
            scene.lights = vec![Light { angle, ..point }];
            scene.local_shadows = false;
            let reference = render(renderer, &scene);
            assert!(renderer.local_maps.faces.is_empty());
            let lit = center(&reference);
            assert!(lit[0] > 60);
            scene.local_shadows = true;
            let blocked = render(renderer, &scene);
            assert!(
                center(&blocked)[0] < lit[0] / 4,
                "{angle} degrees: {lit:?} vs {:?}",
                center(&blocked)
            );
            assert_eq!(
                renderer.local_maps.faces.len(),
                if angle == 55. { 1 } else { 6 }
            );
            assert!(renderer.local_maps.faces.iter().all(|f| f.dirty));
            assert_eq!(render(renderer, &scene), blocked);
            assert!(renderer.local_maps.faces.iter().all(|f| !f.dirty));
            scene.objects[1].cast_shadow = false;
            assert_eq!(center(&render(renderer, &scene)), lit);
            scene.objects[1].cast_shadow = true;
            scene.objects[1].transform.position.x = 0.7;
            assert_eq!(center(&render(renderer, &scene)), lit);
            scene.objects[1].transform.position.x = 0.;
            assert_eq!(render(renderer, &scene), blocked);
            scene.local_shadows = false;
            assert_eq!(render(renderer, &scene), reference);
        }
        scene.local_shadows = true;
        let spot = Light {
            angle: 55.,
            color: Vec3::Z,
            ..point
        };
        scene.lights = vec![
            Light {
                color: Vec3::X,
                ..point
            },
            spot,
        ];
        render(renderer, &scene);
        scene.camera.yaw += 0.05;
        render(renderer, &scene);
        assert!(renderer.local_maps.faces.iter().all(|f| !f.dirty));
        scene.lights[1].position.x = 1.;
        scene.lights[1].direction = -scene.lights[1].position.normalize();
        let mixed = center(&render(renderer, &scene));
        assert!(mixed[0] < 10 && mixed[2] > 60, "{mixed:?}");
        assert!(renderer.local_maps.faces[..6].iter().all(|f| !f.dirty));
        assert!(renderer.local_maps.faces[6].dirty);
        scene.lights = vec![point; MAX_LIGHTS];
        assert!(center(&render(renderer, &scene))[0] < 10);
        assert_eq!(renderer.local_maps.faces.len(), 48);
    }
}
