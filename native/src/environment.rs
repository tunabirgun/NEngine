//! Scene-owned equirectangular radiance and derived, shareable lighting.
use eframe::wgpu;
use glam::Vec4;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock, Weak};
mod map;
mod prefilter;
pub mod presets;
pub use map::Panorama;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Environment {
    map: Arc<Panorama>,
    pub strength: f32,
    pub rotation: f32,
    pub visible: bool,
    #[serde(skip)]
    lighting: Arc<OnceLock<prefilter::Lighting>>,
}
impl Environment {
    pub fn new(map: Panorama) -> Self {
        Self {
            map: Arc::new(map),
            strength: 1.,
            rotation: 0.,
            visible: true,
            lighting: Default::default(),
        }
    }
    pub fn map(&self) -> &Panorama {
        &self.map
    }
    pub fn validate(&self) -> Result<(), String> {
        if !(0.0..=64.).contains(&self.strength) || !(-360.0..=360.).contains(&self.rotation) {
            return Err("Invalid panorama strength or rotation".into());
        }
        self.map.validate()
    }
    fn lighting(&self) -> &prefilter::Lighting {
        self.lighting.get_or_init(|| prefilter::build(&self.map))
    }
    pub fn prepare(&self) {
        self.lighting();
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        if seen.insert(Arc::as_ptr(&self.map).cast()) {
            self.map.pixels().len() * 8
                + self
                    .lighting
                    .get()
                    .map_or(0, |l| l.levels.iter().map(|v| v.len() * 8).sum())
        } else {
            0
        }
    }
}
pub fn settings(env: Option<&Environment>) -> Vec4 {
    let Some(e) = env else {
        return Vec4::new(0., 1., -1., 0.);
    };
    let (s, c) = e.rotation.to_radians().sin_cos();
    Vec4::new(s, c, e.strength, f32::from(e.visible))
}

pub struct Texture {
    source: Option<Weak<Panorama>>,
    pub view: wgpu::TextureView,
    pub sampler: wgpu::Sampler,
    pub diffuse: [Vec4; 9],
}
impl Texture {
    pub fn expired(&self) -> bool {
        self.source.as_ref().is_some_and(|w| w.strong_count() == 0)
    }

    pub fn matches(&self, env: Option<&Environment>) -> bool {
        match (&self.source, env) {
            (Some(old), Some(e)) => old.as_ptr() == Arc::as_ptr(&e.map),
            (None, None) => true,
            _ => false,
        }
    }
    /// Only the rasterizer needs the filtered mip chain. The path tracer
    /// integrates the original radiance with the sampled BSDF.
    pub fn upload(
        device: &wgpu::Device,
        input: Option<(&wgpu::Queue, &Environment)>,
        filtered: bool,
    ) -> Self {
        let mut diffuse = [Vec4::ZERO; 9];
        let levels = input.filter(|_| filtered).map_or(&[][..], |(_, e)| {
            let lighting = e.lighting();
            diffuse = lighting.diffuse;
            lighting.levels.as_slice()
        });
        let (width, height) = input.map_or((1, 1), |(_, e)| (e.map.width(), e.map.height()));
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("World illumination"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1 + levels.len() as u32,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba16Float,
            usage: wgpu::TextureUsages::COPY_DST | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        if let Some((queue, e)) = input {
            for (i, data) in std::iter::once(e.map.pixels())
                .chain(levels.iter().map(Vec::as_slice))
                .enumerate()
            {
                let w = (width >> i).max(1);
                let h = (height >> i).max(1);
                debug_assert_eq!(data.len(), (w * h) as usize);
                queue.write_texture(
                    wgpu::TexelCopyTextureInfo {
                        texture: &texture,
                        mip_level: i as u32,
                        origin: wgpu::Origin3d::ZERO,
                        aspect: wgpu::TextureAspect::All,
                    },
                    bytemuck::cast_slice(data),
                    wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(w * 8),
                        rows_per_image: None,
                    },
                    wgpu::Extent3d {
                        width: w,
                        height: h,
                        depth_or_array_layers: 1,
                    },
                );
            }
        }
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Linear,
            ..Default::default()
        });
        Self {
            source: input.map(|(_, e)| Arc::downgrade(&e.map)),
            view: texture.create_view(&Default::default()),
            sampler,
            diffuse,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        mesh::Mesh,
        scene::{Object, Scene},
        trace,
    };
    use glam::Vec3;
    use std::sync::atomic::AtomicBool;

    fn stripes() -> Environment {
        let points = (0..32 * 16)
            .map(|i| match i % 32 {
                0..=3 | 28..=31 => Vec3::Z,
                4..=11 => Vec3::Y,
                12..=19 => Vec3::X,
                _ => Vec3::ONE,
            })
            .collect();
        Environment::new(Panorama::new(32, 16, points).unwrap())
    }
    #[test]
    fn source_and_preparation_are_shared_without_duplicating_the_file() {
        let mut scene = Scene::empty();
        scene.environment = Some(stripes());
        let env = scene.environment.as_ref().unwrap();
        let copy = scene.clone();
        env.prepare();
        assert!(Arc::ptr_eq(
            &env.lighting,
            &copy.environment.unwrap().lighting
        ));
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("World.noetic");
        crate::files::save(&scene, &file, false).unwrap();
        let loaded = crate::files::load(&file).unwrap();
        assert_eq!(loaded.version, 9);
        let data = loaded.environment.unwrap();
        assert_eq!(data.map().pixels(), env.map().pixels());
        assert!(data.lighting.get().is_none());
        scene.environment.as_mut().unwrap().rotation = f32::INFINITY;
        assert!(scene.validate().is_err());
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn rough_metal_preserves_sky_and_ground_along_the_reflected_ray() {
        use exr::prelude::f16;
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = crate::gpu::Renderer::new(&device);
        let mut scene = Scene::empty();
        scene.energy = 0.;
        scene.grid = false;
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        // Linear sky L(d) = (1 + d.y) / 2. Its normalized cosine convolution
        // is 1/2 + d.y/3. The two tilted mirrors reflect ±Y at the center.
        let pixels = (0..128 * 64)
            .map(|i| {
                let theta = (i / 128) as f32 + 0.5;
                Vec3::splat(0.5 + 0.5 * (theta * std::f32::consts::PI / 64.).cos())
            })
            .collect();
        scene.environment = Some(Environment::new(Panorama::new(128, 64, pixels).unwrap()));
        let mut panel = Object::new("Mirror", Mesh::plane(), false);
        panel.material.color = Vec3::ONE;
        panel.material.metallic = 1.;
        scene.objects.push(panel);
        for (roughness, tolerance) in [(0.95, 0.02), (1., 0.004)] {
            scene.objects[0].material.roughness = roughness;
            for (angle, sign) in [(45., 1.), (135., -1.)] {
                scene.objects[0].transform.rotation.x = angle;
                let image = renderer
                    .export_linear(&device, &queue, &scene, [65, 65])
                    .unwrap();
                let i = (32 * 65 + 32) * 8;
                let center = f16::from_le_bytes([image[i], image[i + 1]]).to_f32();
                let expected = 0.5 + sign / 3.;
                assert!(
                    (center - expected).abs() < tolerance,
                    "{roughness} at {angle}° measured {center}, expected {expected}"
                );
            }
        }
    }

    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn raster_and_traced_background_match_on_rotation_and_map_replacement() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut renderer = crate::gpu::Renderer::new(&device);
        let mut scene = Scene::empty();
        scene.grid = false;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.background = Vec3::new(0., 0.25, 0.25);
        let mut o = Object::new("Out of frame", Mesh::cube(), false);
        o.transform.position = Vec3::X * 100.;
        scene.objects.push(o);
        scene.environment = Some(stripes());
        let mut check = |s: &Scene, expected: [u8; 3]| {
            let raster = renderer.export_pixels(&device, &queue, s, 17, 17).unwrap();
            let traced = trace::render(
                &device,
                &queue,
                s,
                trace::Options {
                    size: [17, 17],
                    samples: 2,
                    bounces: 2,
                    motion_steps: 32,
                    shutter: 0,
                    denoise: false,
                },
                &AtomicBool::new(false),
                None,
            )
            .unwrap();
            for img in [&raster, &traced.rgba] {
                let center = &img[(8 * 17 + 8) * 4..][..3];
                assert!(
                    center.iter().zip(expected).all(|(a, b)| a.abs_diff(b) < 3),
                    "{center:?} expected {expected:?}"
                );
            }
        };
        check(&scene, [255, 0, 0]);
        scene.environment.as_mut().unwrap().rotation = -90.;
        check(&scene, [0, 255, 0]);
        scene.environment.as_mut().unwrap().rotation = 180.;
        check(&scene, [0, 0, 255]);
        scene.environment.as_mut().unwrap().strength = 0.25;
        check(&scene, [0, 0, 137]);
        scene.environment.as_mut().unwrap().visible = false;
        check(&scene, [0, 137, 137]);
        scene.environment = Some(Environment::new(
            Panorama::new(2, 1, vec![Vec3::splat(0.5); 2]).unwrap(),
        ));
        check(&scene, [188, 188, 188]);
        scene.environment = None;
        check(&scene, [0, 137, 137]);
    }
}

#[cfg(test)]
mod world_checks {
    use super::*;
    use crate::{gpu::Renderer, scene::Scene};
    use glam::Vec3;
    #[test]
    #[ignore = "requires a working native graphics adapter"]
    fn panorama_replaces_ambient_for_lighting_and_contact_shadows() {
        let (device, queue) = crate::offscreen().unwrap();
        let mut r = Renderer::new(&device);
        let mut s = Scene::default();
        let mut frame = |s: &Scene| r.export_pixels(&device, &queue, s, 256, 160).unwrap();
        s.ambient = 0.;
        let dark = frame(&s);
        let mut env = Environment::new(Panorama::new(32, 16, vec![Vec3::splat(0.3); 512]).unwrap());
        env.visible = false;
        s.environment = Some(env);
        let map = frame(&s);
        assert_ne!(map, dark);
        s.ambient = 1.;
        assert_eq!(map, frame(&s));
        s.environment = None;
        s.ambient = 0.3;
        let constant = frame(&s);
        let peak = map
            .iter()
            .zip(constant)
            .map(|(a, b)| a.abs_diff(b))
            .max()
            .unwrap();
        assert!(
            peak <= 2,
            "constant panorama must match constant ambient, largest error {peak}"
        );
    }
}
