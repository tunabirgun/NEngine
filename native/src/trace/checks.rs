use super::*;
use crate::{
    mesh::Mesh,
    scene::{Object, Transform},
};
use exr::prelude::f16;

fn finish_texture(object: &Object, rgba: Vec<u8>) -> std::sync::Arc<crate::scene::Texture> {
    use std::sync::Arc;
    Arc::new(crate::scene::Texture {
        width: 1,
        height: 1,
        rgba: vec![255; 4],
        uv: vec![glam::Vec2::ZERO; object.mesh.positions.len()],
        finish: Some(Arc::new(crate::texture::FinishMap {
            width: (rgba.len() / 4) as u32,
            height: 1,
            rgba,
        })),
    })
}

#[test]
#[ignore = "requires a native compute adapter"]
fn packed_finish_filters_linear_channels_before_shading_and_denoising() {
    let (device, queue) = crate::offscreen().unwrap();
    let options = Options {
        size: [31, 21],
        samples: 8,
        bounces: 1,
        motion_steps: 2,
        shutter: 0,
        denoise: true,
    };
    let frame = |scene: &Scene| {
        let image = render(
            &device,
            &queue,
            scene,
            options,
            &AtomicBool::new(false),
            None,
        )
        .unwrap();
        assert!(image.denoise_error.is_none());
        image.rgba
    };
    let mut scene = floor();
    scene.energy = 1.;
    scene.sun = Vec3::Y;
    let tile = &mut scene.objects[0];
    tile.material.color = Vec3::new(0.72, 0.28, 0.13);
    tile.material.roughness = 0.75;
    tile.material.metallic = 0.75;
    tile.material.use_texture_alpha = true;
    // At u=0 the repeat seam averages G to 85 and B to 170. The finish
    // image's zero alpha must not mask the opaque base.
    tile.texture = Some(finish_texture(tile, vec![255, 0, 85, 0, 0, 170, 255, 0]));
    let mapped = frame(&scene);
    scene.objects[0].texture = None;
    assert_ne!(mapped, frame(&scene));
    scene.objects[0].material.roughness = 0.25;
    scene.objects[0].material.metallic = 0.5;
    let expected = frame(&scene);
    assert!(mapped.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 1));
}

#[test]
#[ignore = "requires a native compute adapter"]
fn glass_absorption_fresnel_snell_and_direct_visibility() {
    use crate::scene::{Glass, Light};
    let (device, queue) = crate::offscreen().unwrap();
    let frame = |s: &Scene, bounces, samples| {
        let o = Options {
            size: [9, 9],
            samples,
            bounces,
            motion_steps: 32,
            shutter: 0,
            denoise: false,
        };
        render(&device, &queue, s, o, &AtomicBool::new(false), None).unwrap()
    };
    let mut s = Scene::empty();
    s.camera.pitch = 0.;
    s.camera.yaw = 0.;
    s.camera.distance = 4.;
    s.camera.target = Vec3::ZERO;
    s.camera.fov = 5.;
    s.grid = false;
    s.background = Vec3::ONE;
    s.energy = 0.;
    s.ambient = 0.;
    let mut slab = Object::new("Slab", Mesh::cube(), false);
    slab.transform.scale = Vec3::new(6., 6., 0.5);
    slab.material.color = Vec3::splat(0.25);
    slab.material.roughness = 0.;
    slab.material.glass = Some(Glass {
        ior: 1.,
        distance: 1.,
    });
    s.objects.push(slab);
    for (thickness, distance, expected) in [(1., 1., 0.25), (0.5, 1., 0.5), (1., 2., 0.5)] {
        s.objects[0].transform.scale.z = thickness * 0.5;
        s.objects[0].material.glass.as_mut().unwrap().distance = distance;
        let actual = mean(&frame(&s, 8, 16));
        assert!(
            (actual - expected).abs() < 0.002,
            "expected {expected}, measured {actual}"
        );
    }
    s.objects[0].material.opacity = 0.5;
    s.objects[0].material.glass.as_mut().unwrap().distance = 1.;
    let covered = mean(&frame(&s, 4, 256));
    assert!((covered - 0.625).abs() < 0.015, "half-covered {covered}");
    s.objects[0].material.opacity = 1.;
    s.objects[0].material.color = Vec3::ONE;
    s.objects[0].material.glass = Some(Glass {
        ior: 1.5,
        distance: 1.,
    });
    let opaque = frame(&s, 8, 256);
    let normal = mean(&opaque);
    s.transparent_background = true;
    let glass = frame(&s, 8, 256);
    assert_eq!(glass.linear, opaque.linear);
    assert!(glass.rgba.as_chunks::<4>().0.iter().all(|p| p[3] == 255));
    s.transparent_background = false;
    assert!((normal - 0.96 * 0.96).abs() < 0.015, "normal {normal}");

    // The narrow emitter sits on the predicted refracted central ray.
    let angle = 35_f32.to_radians();
    s.camera.yaw = angle;
    s.background = Vec3::ZERO;
    let mut target = Object::new("Strip", Mesh::cube(), false);
    target.transform.scale = Vec3::new(0.08, 1., 0.002);
    target.transform.position = Vec3::new(-angle.tan() - (angle.sin() / 1.5).asin().tan(), 0., -2.);
    target.material.color = Vec3::ONE;
    target.material.emission = 1.;
    s.objects.push(target);
    let center = |s: &Scene, n| {
        let i = frame(s, n, 512);
        f16::from_le_bytes([i.linear[320], i.linear[321]]).to_f32()
    };
    let bent = center(&s, 3);
    assert!((0.84..0.99).contains(&bent), "bent {bent}");
    assert_eq!(center(&s, 2), 0.);
    s.objects[0].material.roughness = 0.6;
    assert!(center(&s, 3) < 0.5 * bent);
    s.objects[0].texture = Some(finish_texture(&s.objects[0], vec![0, 0, 255, 0]));
    s.objects[0].material.metallic = 1.;
    assert_eq!(center(&s, 3), bent);
    s.objects[0].texture = None;
    s.objects[0].material.metallic = 0.;
    s.objects[0].material.roughness = 0.;
    s.objects[0].material.glass.as_mut().unwrap().ior = 1.;
    assert_eq!(center(&s, 3), 0.);

    // Camera below a clear ceiling, lamp above. Each direct contribution
    // must be counted once even when continuation rays can reach the disk.
    let mut receiver = floor();
    receiver.ambient = 0.;
    receiver.camera.distance = 1.;
    receiver.camera.fov = 5.;
    let mut light = Light::new(Vec3::ZERO, false, 1.);
    light.position = Vec3::Y * 4.;
    light.radius = 1.5;
    receiver.lights.push(light);
    let mut pane = s.objects.remove(0);
    pane.transform.scale = Vec3::new(12., 0.5, 12.);
    pane.transform.position = Vec3::Y * 2.;
    receiver.objects.push(pane);
    let direct = mean(&frame(&receiver, 1, 128));
    let through = mean(&frame(&receiver, 5, 128));
    assert!(
        direct > 0. && (through - direct).abs() < 0.002,
        "{direct} vs {through}"
    );
    receiver.objects[1].vertex_colors =
        Some(std::sync::Arc::new(vec![
            glam::Vec4::new(0.25, 1., 1., 1.);
            8
        ]));
    let tinted = mean(&frame(&receiver, 1, 128));
    assert!(
        (0.20..0.26).contains(&(tinted / direct)),
        "tint ratio {}",
        tinted / direct
    );
}

fn floor() -> Scene {
    let mut s = Scene::empty();
    s.energy = 0.;
    s.ambient = 1.;
    s.camera.pitch = 1.25;
    s.camera.distance = 3.;
    s.camera.target = Vec3::ZERO;
    s.background = Vec3::ZERO;
    let mut floor = Object::new("Furnace", Mesh::plane(), false);
    floor.material.color = Vec3::ONE;
    floor.transform = Transform {
        scale: Vec3::splat(10.),
        ..Default::default()
    };
    s.objects.push(floor);
    s
}
fn mean(image: &Image) -> f32 {
    let bytes = image.linear.as_chunks::<8>().0;
    let total: f64 = bytes
        .iter()
        .map(|p| f16::from_le_bytes([p[0], p[1]]).to_f64())
        .sum();
    (total / bytes.len() as f64) as f32
}

#[test]
#[ignore = "requires a native compute adapter"]
fn sun_diameter_broadens_the_reflection_on_a_polished_tile() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = floor();
    scene.ambient = 0.;
    scene.energy = 1.;
    scene.camera.pitch = 0.;
    scene.camera.yaw = 0.;
    scene.camera.fov = 5.;
    scene.sun = Vec3::Z;
    let tile = &mut scene.objects[0];
    tile.transform.rotation.x = 90.;
    tile.material.roughness = 0.06;
    tile.material.metallic = 1.;
    let options = Options {
        size: [25, 25],
        samples: 256,
        bounces: 1,
        motion_steps: 2,
        shutter: 0,
        denoise: false,
    };
    let mut sample = |angle| {
        scene.sun_angle = angle;
        let image = render(
            &device,
            &queue,
            &scene,
            options,
            &AtomicBool::new(false),
            None,
        )
        .unwrap();
        let radiance = |x: usize| {
            let pixel = image.linear.as_chunks::<8>().0[12 * 25 + x];
            f16::from_le_bytes([pixel[0], pixel[1]]).to_f32()
        };
        (radiance(12), radiance(22))
    };
    let small = sample(0.53);
    let large = sample(6.);
    assert!(
        small.0 > 5. * large.0 && small.1 < large.1,
        "{small:?} vs {large:?}"
    );
}

#[test]
fn transparent_output_unassociates_before_exposure_and_rolloff() {
    let mut scene = Scene::empty();
    scene.transparent_background = true;
    scene.soft_highlights = true;
    scene.exposure = 1.;
    let image = develop(
        &scene,
        &[[4., 2., 1., 8.], [2., 1., 0.5, 4.], [0., 0., 0., 0.]],
        8,
        true,
    )
    .unwrap();
    assert_eq!(&image.rgba[0..3], &image.rgba[4..7]);
    assert_eq!(image.rgba[3], 255);
    assert_eq!(image.rgba[7], 128);
    assert_eq!(&image.rgba[8..], &[0; 4]);
    let channels: Vec<_> = image
        .linear
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&p| f16::from_le_bytes(p).to_f32())
        .collect();
    assert_eq!(&channels[4..8], &[0.25, 0.125, 0.0625, 0.5]);
    assert_eq!(&channels[8..], &[0.; 4]);
    let sparse = develop(&scene, &[[1., 0., 0., 1.]], 1024, true).unwrap();
    assert_eq!(sparse.rgba, [0; 4]);
    assert!(mean(&sparse) > 0.);
}

#[test]
#[ignore = "requires a native compute adapter"]
fn transparent_film_counts_hits_without_denoising_the_matte() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = floor();
    scene.transparent_background = true;
    scene.background = Vec3::Z;
    scene.objects[0].material.color = Vec3::X * 0.25;
    scene.objects[0].material.emission = 1.;
    scene.objects[0].material.opacity = 0.5;
    let opts = Options {
        size: [47, 29],
        samples: 64,
        bounces: 1,
        shutter: 0,
        motion_steps: 32,
        denoise: false,
    };
    let stop = AtomicBool::new(false);
    let raw = render(&device, &queue, &scene, opts, &stop, None).unwrap();
    let filtered = render(
        &device,
        &queue,
        &scene,
        Options {
            denoise: true,
            ..opts
        },
        &stop,
        Some(&mut |n, preview| {
            if n == 1 {
                let bytes = preview.unwrap();
                let pixels = bytes.as_chunks::<4>().0;
                assert!(pixels.contains(&[0; 4]));
                assert!(pixels.contains(&[137, 0, 0, 255]));
                assert!(pixels.iter().all(|&p| p == [0; 4] || p == [137, 0, 0, 255]));
            }
        }),
    )
    .unwrap();
    assert!(filtered.denoise_error.is_none());
    assert_eq!(raw.rgba, filtered.rgba);
    assert_eq!(raw.linear, filtered.linear);
    assert!((mean(&raw) - 0.125).abs() < 0.005);
    for (pixel, linear) in raw
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(raw.linear.as_chunks::<8>().0)
    {
        let r = f16::from_le_bytes([linear[0], linear[1]]).to_f32();
        let a = f16::from_le_bytes([linear[6], linear[7]]).to_f32();
        assert_eq!(r, a * 0.25);
        assert_eq!(*pixel, [137, 0, 0, (255. * a).round() as u8]);
    }
    // Background removal affects primary misses only. The same furnace
    // still illuminates an opaque receiver through its indirect bounce.
    scene.objects[0].material.opacity = 1.;
    scene.objects[0].material.color = Vec3::ONE;
    scene.objects[0].material.emission = 0.;
    let lit = Options { bounces: 2, ..opts };
    let receiver = render(&device, &queue, &scene, lit, &stop, None).unwrap();
    scene.transparent_background = false;
    let reference = render(&device, &queue, &scene, lit, &stop, None).unwrap();
    assert_eq!(receiver.linear, reference.linear);
    assert!((mean(&receiver) - 1.).abs() < 0.04);
}

#[test]
#[ignore = "requires a native compute adapter"]
fn transparent_apng_keeps_motion_coverage_and_resets_between_frames() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut s = floor();
    s.camera.yaw = 0.;
    s.camera.pitch = 0.;
    s.transparent_background = true;
    s.background = Vec3::Z;
    s.end = 3;
    let tile = &mut s.objects[0];
    tile.transform.scale = Vec3::splat(0.285);
    tile.transform.rotation.x = 90.;
    tile.material.color = Vec3::X;
    tile.material.emission = 1.;
    for (frame, x) in [(1, -0.57), (3, 0.57)] {
        tile.keys.insert(
            frame,
            Transform {
                position: Vec3::X * x,
                ..tile.transform
            },
        );
    }
    let options = Options {
        size: [53, 31],
        samples: 17,
        bounces: 1,
        shutter: 180,
        motion_steps: 8,
        denoise: true,
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Cutout.png");
    let stop = AtomicBool::new(false);
    animation(
        &device,
        &queue,
        &mut s,
        options,
        Animation {
            path: &path,
            replace: false,
            frames: 1..=3,
            cancelled: &stop,
            file_stop: &std::sync::Mutex::new(false),
        },
        |_| {},
    )
    .unwrap();
    let mut reader = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(path).unwrap()))
        .read_info()
        .unwrap();
    let mut bytes = vec![0; 53 * 31 * 4];
    let mut previous = Vec::new();
    for frame in 1..=3 {
        reader.next_frame(&mut bytes).unwrap();
        s.seek(frame).unwrap();
        let raw = render(
            &device,
            &queue,
            &s,
            Options {
                denoise: false,
                ..options
            },
            &stop,
            None,
        )
        .unwrap();
        assert_eq!(raw.rgba, bytes);
        assert_ne!(bytes, previous);
        let pixels = bytes.as_chunks::<4>().0;
        assert!(pixels.contains(&[0; 4]));
        assert!(pixels.contains(&[255, 0, 0, 255]));
        assert!(pixels.iter().any(|p| (1..255).contains(&p[3])));
        assert!(
            pixels
                .iter()
                .all(|p| *p == [0; 4] || (p[3] > 0 && p[..3] == [255, 0, 0]))
        );
        previous.clone_from(&bytes);
    }
}

#[test]
#[ignore = "requires a native compute adapter"]
fn furnace_transparency_sampling_and_cancellation() {
    let (device, queue) = crate::offscreen().unwrap();
    let opts = Options {
        size: [47, 29],
        samples: 64,
        bounces: 2,
        motion_steps: 32,
        shutter: 0,
        denoise: false,
    };
    let render_frame =
        |s: &Scene, o| render(&device, &queue, s, o, &AtomicBool::new(false), None).unwrap();
    let mut s = floor();
    for metal in [0., 1.] {
        for rough in [0.07, 0.52, 1.] {
            s.objects[0].material.metallic = metal;
            s.objects[0].material.roughness = rough;
            let image = render_frame(&s, opts);
            let actual = mean(&image);
            assert!(
                (actual - 1.).abs() < 0.04,
                "metal={metal}, rough={rough}, mean={actual}"
            );
        }
    }
    let mut o = opts;
    o.bounces = 1;
    let light = render_frame(&s, o);
    assert_eq!(mean(&light), 0.);
    s.objects[0].material.emission = 2.;
    s.objects[0].material.opacity = 0.5;
    let half = render_frame(&s, o);
    assert!((mean(&half) - 1.).abs() < 0.025);
    assert_eq!(half.rgba, render_frame(&s, o).rgba);
    s.objects[0].material.alpha_cutoff = Some(0.6);
    assert_eq!(mean(&render_frame(&s, o)), 0.);
    s.objects[0].material.alpha_cutoff = Some(0.5);
    o.denoise = true;
    let filtered = render_frame(&s, o);
    assert_eq!(filtered.denoise_error, None);
    assert_eq!(mean(&filtered), 2.);
    let stop = AtomicBool::new(false);
    let result = render(
        &device,
        &queue,
        &s,
        opts,
        &stop,
        Some(&mut |n, draft| {
            assert_eq!(n, 1);
            assert_eq!(draft.unwrap().len(), 47 * 29 * 4);
            stop.store(true, Ordering::Relaxed);
        }),
    );
    assert_eq!(result.err().as_deref(), Some("Cancelled"));
}

#[test]
#[ignore = "requires a native compute adapter"]
fn focus_plane_preserves_a_sharp_edge_and_aperture_defocuses_it() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut s = floor();
    s.camera.pitch = 0.;
    s.camera.yaw = 0.;
    s.ambient = 0.;
    s.objects[0].transform.rotation.x = 90.;
    s.objects[0].transform.position.x = 10.;
    s.objects[0].material.emission = 1.;
    let opts = Options {
        size: [81, 55],
        samples: 96,
        bounces: 2,
        motion_steps: 32,
        shutter: 0,
        denoise: false,
    };
    let edge = |scene: &Scene| {
        let image = render(&device, &queue, scene, opts, &AtomicBool::new(false), None).unwrap();
        image
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| (12..=249).contains(&p[0]))
            .count()
    };
    s.focus = s.camera.distance;
    let sharp = edge(&s);
    s.aperture = 1.;
    assert_eq!(edge(&s), sharp);
    s.focus = 1.;
    assert!(edge(&s) > sharp + 200);
}

#[test]
#[ignore = "requires a native compute adapter"]
fn narrow_dispatch_limit_keeps_the_raw_image_when_filter_cannot_fit() {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default())).unwrap();
    // A 17 × 41 image fits in two row tiles, but the full-frame filter
    // requires six workgroups vertically. Exercise its recovery path without
    // trying to exhaust actual GPU memory.
    let descriptor = wgpu::DeviceDescriptor {
        required_limits: wgpu::Limits {
            max_compute_workgroups_per_dimension: 4,
            ..Default::default()
        },
        ..Default::default()
    };
    let (device, queue) = pollster::block_on(adapter.request_device(&descriptor)).unwrap();
    let mut scene = floor();
    scene.objects[0].material.emission = 2.;
    scene.objects[0].material.opacity = 0.5;
    let opts = Options {
        size: [17, 41],
        samples: 6,
        bounces: 1,
        motion_steps: 32,
        shutter: 0,
        denoise: true,
    };
    let stop = AtomicBool::new(false);
    let mut reports = Vec::new();
    let fallback = render(
        &device,
        &queue,
        &scene,
        opts,
        &stop,
        Some(&mut |n, preview| {
            reports.push((n, preview.is_some()));
        }),
    )
    .unwrap();
    assert_eq!(reports.first(), Some(&(1, true)));
    assert_eq!(reports.last(), Some(&(6, false)));
    assert!(fallback.denoise_error.is_some());
    let raw = render(
        &device,
        &queue,
        &scene,
        Options {
            denoise: false,
            ..opts
        },
        &stop,
        None,
    )
    .unwrap();
    assert_eq!(raw.denoise_error, None);
    assert_eq!(fallback.rgba, raw.rgba);
    assert_eq!(fallback.linear, raw.linear);
    scene.transparent_background = true;
    let fallback = render(&device, &queue, &scene, opts, &stop, None).unwrap();
    let raw = render(
        &device,
        &queue,
        &scene,
        Options {
            denoise: false,
            ..opts
        },
        &stop,
        None,
    )
    .unwrap();
    assert!(fallback.denoise_error.is_some());
    assert_eq!(fallback.rgba, raw.rgba);
    assert_eq!(fallback.linear, raw.linear);
    assert!(
        raw.rgba
            .as_chunks::<4>()
            .0
            .iter()
            .any(|p| (1..255).contains(&p[3]))
    );
}

#[test]
fn linear_film_and_display_have_independent_transfer_functions() {
    let mut scene = Scene::empty();
    let rgb = [[8., 1., 0., 1.]];
    let a = develop(&scene, &rgb, 2, true).unwrap();
    assert_eq!(a.rgba, [255, 188, 0, 255]);
    assert_eq!(mean(&a), 4.);
    scene.exposure = -3.;
    let b = develop(&scene, &rgb, 2, true).unwrap();
    assert_ne!(a.rgba, b.rgba);
    assert_eq!(a.linear, b.linear);
    assert!(develop(&scene, &[[f32::INFINITY, 0., 0., 0.]], 1, true).is_err());
}

#[test]
#[ignore = "requires a native compute adapter"]
fn camera_clips_axially_and_lens_coverage_is_symmetric() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut s = floor();
    s.camera.pitch = 0.;
    s.camera.yaw = 0.;
    s.camera.fov = 60.;
    s.ambient = 0.;
    s.objects[0].transform.rotation.x = 90.;
    s.objects[0].material.emission = 1.;
    let opts = Options {
        size: [29, 29],
        samples: 96,
        bounces: 1,
        motion_steps: 32,
        shutter: 0,
        denoise: false,
    };
    let luminance = |scene: &Scene| {
        mean(&render(&device, &queue, scene, opts, &AtomicBool::new(false), None).unwrap())
    };
    for (distance, expected) in [(0.009, 0.), (0.011, 1.), (9900., 1.), (10001., 0.)] {
        s.objects[0].transform.scale = Vec3::splat(10000.);
        s.objects[0].transform.position.z = s.camera.distance - distance;
        assert_eq!(luminance(&s), expected, "axial depth {distance}");
    }
    // Near the lens, the sign of the sampled aperture height determines
    // which mirrored half-plane is visible, independent of alpha coverage.
    s.focus = s.camera.distance;
    s.aperture = 1.;
    s.objects[0].transform.scale = Vec3::splat(1.);
    s.objects[0].transform.position.z = s.camera.distance - 0.012;
    s.objects[0].material.opacity = 0.5;
    for side in [-1., 1.] {
        s.objects[0].transform.position.y = side;
        let actual = luminance(&s);
        assert!((actual - 0.25).abs() < 0.015, "side {side} gave {actual}");
    }
}

#[test]
#[ignore = "requires a native compute adapter"]
fn complementary_sky_proposals_conserve_energy_and_respect_depth() {
    use crate::environment::{Environment, Panorama};
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = floor();
    let lit = |inverse: bool| {
        let pixels = (0..64 * 32)
            .map(|i| {
                let patch = i / 64 < 14 && i % 64 < 26;
                Vec3::splat(if patch ^ inverse { 1. } else { 0. })
            })
            .collect();
        let mut env = Environment::new(Panorama::new(64, 32, pixels).unwrap());
        env.rotation = 73.;
        env.visible = false;
        env
    };
    let project = |scene: &Scene, bounces| {
        let opts = Options {
            size: [47, 29],
            samples: 96,
            bounces,
            motion_steps: 32,
            shutter: 0,
            denoise: false,
        };
        mean(&render(&device, &queue, scene, opts, &AtomicBool::new(false), None).unwrap())
    };
    for (rough, metal) in [(0.8, 0.), (0.12, 1.)] {
        scene.objects[0].material.roughness = rough;
        scene.objects[0].material.metallic = metal;
        scene.environment = Some(lit(false));
        assert_eq!(project(&scene, 1), 0.);
        let a = project(&scene, 2);
        scene.environment = Some(lit(true));
        let b = project(&scene, 2);
        assert!((a + b - 1.).abs() < 0.035, "rough={rough}, a={a}, b={b}");
        if metal == 0. {
            assert!((0.33..0.46).contains(&a), "a={a}");
        }
    }
}

#[test]
fn shutter_strata_cover_the_sample_budget_and_preserve_center() {
    let mut options = Options {
        size: [10, 10],
        samples: 1,
        bounces: 2,
        motion_steps: 32,
        shutter: 180,
        denoise: false,
    };
    assert!(options.validate().is_err());
    for samples in 2..=1024 {
        options.samples = samples;
        assert!(options.validate().is_ok());
        let mut schedule = strata(options);
        assert_eq!(schedule.len(), samples.min(32) as usize);
        schedule.sort_by(|a, b| a.1.total_cmp(&b.1));
        let mut start = 0;
        let mut moment = 0.;
        for (n, t) in schedule {
            assert!(n > 0 && t.abs() < 0.25);
            let expected = ((start as f32 + n as f32 * 0.5) / samples as f32 - 0.5) * 0.5;
            assert!((expected - t).abs() < 1e-6);
            start += n;
            moment += n as f32 * t;
        }
        assert_eq!(start, samples);
        assert!((moment / samples as f32).abs() < 1e-6);
    }
    options.shutter = 361;
    assert!(options.validate().is_err());
}

#[test]
#[ignore = "requires a native compute adapter"]
fn shutter_integrates_relative_motion_and_honors_cuts() {
    use crate::scene::Interpolation;
    let (device, queue) = crate::offscreen().unwrap();
    let mut s = Scene::empty();
    s.camera.pitch = 0.;
    s.camera.yaw = 0.;
    s.camera.target = Vec3::ZERO;
    s.camera.distance = 4.;
    s.camera.fov = 42.;
    s.energy = 0.;
    s.ambient = 0.;
    s.background = Vec3::ZERO;
    s.vignette = 0.;
    s.fog = 0.;
    s.end = 3;
    let mut o = Object::new("Moving light", Mesh::cube(), false);
    o.material.color = Vec3::ONE;
    o.material.emission = 1.;
    o.transform.scale = Vec3::new(0.12, 0.33, 0.05);
    o.interpolation = Interpolation::Linear;
    for (frame, x) in [(1, -1.2), (2, 0.), (3, 1.2)] {
        o.keys.insert(
            frame,
            Transform {
                position: Vec3::X * x,
                ..o.transform
            },
        );
    }
    s.objects.push(o);
    s.seek(2).unwrap();
    let capture = |scene: &Scene, shutter: u32| {
        let opts = Options {
            size: [121, 61],
            samples: 64,
            bounces: 1,
            motion_steps: 32,
            shutter,
            denoise: false,
        };
        render(&device, &queue, scene, opts, &AtomicBool::new(false), None).unwrap()
    };
    let frozen = capture(&s, 0);
    let moving = capture(&s, 360);
    let center = |im: &Image| {
        f16::from_le_bytes(im.linear[(30 * 121 + 60) * 8..][..2].try_into().unwrap()).to_f32()
    };
    assert!(center(&frozen) > 0.99);
    assert!((0.05..0.35).contains(&center(&moving)));
    assert!((mean(&moving) / mean(&frozen) - 1.).abs() < 0.03);
    s.shutter_cuts = vec![2, 3];
    assert_eq!(frozen.linear, capture(&s, 360).linear);
    s.shutter_cuts.clear();
    s.camera_curve = Interpolation::Linear;
    for (&frame, t) in s.objects[0].keys.iter() {
        let mut camera = s.camera;
        camera.target = t.position;
        s.camera_keys.insert(frame, camera);
    }
    assert_eq!(frozen.linear, capture(&s, 360).linear);
    s.objects[0].keys.clear();
    let panning = capture(&s, 360);
    assert!((center(&panning) - center(&moving)).abs() < 0.05);
    assert!((mean(&panning) / mean(&frozen) - 1.).abs() < 0.03);
}

#[test]
#[ignore = "requires a native compute adapter"]
fn sparse_motion_matches_fresh_frames_between_static_meshes() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = floor();
    scene.objects.clear();
    let mut anchor = Object::new("Backdrop", Mesh::rounded_cube(), true);
    anchor.transform.position = Vec3::Y * -3.;
    anchor.material.color = Vec3::splat(0.06);
    anchor.material.emission = 1.;
    scene.objects.push(anchor.clone());
    for i in [0, 1] {
        let mut tile = Object::new("Marker", Mesh::cube(), false);
        tile.material.emission = 1.;
        tile.material.color = if i == 0 { Vec3::X } else { Vec3::Y };
        tile.transform.scale = Vec3::splat(0.12);
        for (frame, x) in [(1, -0.42), (4, 0.42), (7, -0.42)] {
            tile.keys.insert(
                frame,
                Transform {
                    position: Vec3::new(x, 0., if i == 0 { -0.25 } else { 0.25 }),
                    ..tile.transform
                },
            );
        }
        scene.objects.push(tile);
        anchor.transform.position.x += 5.;
        scene.objects.push(anchor.clone());
    }
    let options = Options {
        size: [71, 47],
        samples: 8,
        bounces: 1,
        denoise: false,
        motion_steps: 8,
        shutter: 150,
    };
    let stop = AtomicBool::new(false);
    scene.seek(1).unwrap();
    let mut film = Film::new(&device, &queue, &scene, options, &stop, true).unwrap();
    for f in [1, 3, 7, 4, 2] {
        scene.seek(f).unwrap();
        let reused = film.frame(&device, &queue, &scene, &stop, None).unwrap();
        let geometry = film.geometry.as_ref().unwrap();
        assert!(!geometry.node_updates().is_empty());
        let fresh = render(&device, &queue, &scene, options, &stop, None).unwrap();
        assert_eq!(reused.linear, fresh.linear, "frame {f}");
    }
}

#[test]
#[ignore = "requires a native compute adapter"]
fn animated_film_resets_guides_and_cancellation_keeps_existing_output() {
    use std::sync::Mutex;
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = floor();
    let track = &mut scene.objects[0];
    track.transform.scale = Vec3::splat(0.4);
    track.material.emission = 1.;
    for (frame, x) in [(1, -0.8), (2, 0.8), (3, 0.)] {
        track.keys.insert(
            frame,
            Transform {
                position: Vec3::X * x,
                ..track.transform
            },
        );
    }
    let opts = Options {
        size: [63, 41],
        samples: 8,
        bounces: 1,
        motion_steps: 32,
        shutter: 120,
        denoise: true,
    };
    let cancel = AtomicBool::new(false);
    let file_stop = Mutex::new(false);
    scene.seek(1).unwrap();
    let mut film = Film::new(&device, &queue, &scene, opts, &cancel, true).unwrap();
    let mut previous = Vec::new();
    for frame in [1, 2, 3, 1] {
        scene.seek(frame).unwrap();
        let output = film.frame(&device, &queue, &scene, &cancel, None).unwrap();
        let still = render(&device, &queue, &scene, opts, &cancel, None).unwrap();
        assert_eq!(output.linear, still.linear);
        assert_ne!(output.rgba, previous);
        previous = output.rgba;
    }
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("Motion.png");
    let out = |frames| Animation {
        path: &dest,
        replace: true,
        frames,
        cancelled: &cancel,
        file_stop: &file_stop,
    };
    assert!(animation(&device, &queue, &mut scene, opts, out(0..=2), |_| {}).is_err());
    assert!(!dest.exists());
    animation(&device, &queue, &mut scene, opts, out(2..=3), |_| {}).unwrap();
    let first = std::fs::read(&dest).unwrap();
    let error = animation(&device, &queue, &mut scene, opts, out(1..=3), |i| {
        if i == 2 {
            cancel.store(true, Ordering::Relaxed);
        }
    })
    .unwrap_err();
    assert!(error.contains("Cancelled"));
    assert_eq!(first, std::fs::read(&dest).unwrap());
}

#[test]
#[ignore = "requires a native compute adapter"]
fn higher_pose_limit_fills_gaps_in_a_fast_light_trail() {
    use crate::scene::Interpolation;
    let (device, queue) = crate::offscreen().unwrap();
    let mut scene = Scene::empty();
    scene.camera.pitch = 0.;
    scene.camera.yaw = 0.;
    scene.camera.distance = 3.;
    scene.camera.target = Vec3::ZERO;
    scene.camera.fov = 30.;
    scene.background = Vec3::ZERO;
    scene.energy = 0.;
    scene.ambient = 0.;
    scene.end = 3;
    let mut bar = Object::new("Fast bar", Mesh::cube(), false);
    bar.transform.scale = Vec3::new(0.015, 0.23, 0.01);
    bar.material.color = Vec3::ONE;
    bar.material.emission = 1.;
    bar.interpolation = Interpolation::Linear;
    for (f, x) in [(1, -3.6), (3, 3.6)] {
        bar.keys.insert(
            f,
            Transform {
                position: Vec3::X * x,
                ..bar.transform
            },
        );
    }
    scene.objects.push(bar);
    scene.seek(2).unwrap();
    let gaps = |motion_steps| {
        let options = Options {
            size: [192, 64],
            samples: 256,
            bounces: 1,
            shutter: 360,
            motion_steps,
            denoise: false,
        };
        let film = render(
            &device,
            &queue,
            &scene,
            options,
            &AtomicBool::new(false),
            None,
        )
        .unwrap();
        (36..156)
            .filter(|x| (29..35).all(|y| film.rgba[(y * 192 + x) * 4] == 0))
            .count()
    };
    let coarse = gaps(32);
    let fine = gaps(256);
    assert!(
        coarse > 10 && fine == 0,
        "empty columns in streak: {coarse} and {fine}"
    );
}
