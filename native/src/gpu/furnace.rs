//! A constant environment isolates the directional response independently
//! of the panorama prefilter, sun, local lights and display transform.
use super::{Mesh, Object, Renderer, Scene, Vec3, dfg};
use exr::prelude::f16;

#[test]
#[ignore = "requires a working native graphics adapter"]
fn local_response_matches_direct_evaluation_between_texels() {
    use super::{HDR, STUDIO, attachment, bind, fullscreen, pipeline};
    use eframe::wgpu::{self, BindingResource};
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    // Probe both endpoints, the interior and grazing angles independently
    // of the table grid. Include metallic return and dielectric transmission.
    let probe = r#"
@fragment fn difference(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    let uv = (pixel.xy-.5)/vec2f(1024.,256.);
    let mu = uv.x*uv.x*uv.x;
    let r = .06+.94*uv.y;
    let e = bsdf_albedo(mu,r);
    let reference = vec2f(return_weight(mu,r),bsdf_transmit(e)-coat_return(r)*e.x);
    return vec4f(abs(directional(mu,r)-reference),mu,r);
}
"#;
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Check local response"),
        source: wgpu::ShaderSource::Wgsl(format!("{STUDIO}\n{probe}").into()),
    });
    let check = pipeline(&device, &shader, "screen", Some(("difference", HDR)));
    let inputs = bind(
        &device,
        &check,
        &[
            (
                14,
                BindingResource::Sampler(&renderer.panorama.texture.sampler),
            ),
            (17, BindingResource::TextureView(&renderer.response.view)),
        ],
    );
    let texture = attachment(&device, "Difference", [1025, 257], HDR, 1);
    let mut encoder = device.create_command_encoder(&Default::default());
    renderer.response.prepare(&device, &mut encoder);
    fullscreen(
        &mut encoder,
        &texture.create_view(&Default::default()),
        &check,
        &inputs,
    );
    queue.submit([encoder.finish()]);
    let pixels = renderer.readback(&device, &queue, &texture).unwrap();
    let mut peak = [0_f32; 2];
    for pixel in pixels.as_chunks::<8>().0 {
        let [metal, coat, mu, r] =
            std::array::from_fn(|i| f16::from_le_bytes([pixel[2 * i], pixel[2 * i + 1]]).to_f32());
        assert!(
            metal < 0.003 && coat < 0.003,
            "mu {mu}, roughness {r}, metal {metal}, coating {coat}"
        );
        peak[0] = peak[0].max(metal);
        peak[1] = peak[1].max(coat);
    }
    eprintln!("Peak coefficient errors {peak:?}");
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn studio_furnace_matches_quadrature_and_preserves_white() {
    const SIDE: u32 = 97;
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut scene = Scene::empty();
    scene.energy = 0.;
    scene.ambient = 1.;
    scene.grid = false;
    scene.camera.target = Vec3::ZERO;
    scene.camera.distance = 4.;
    scene.camera.pitch = 0.;
    scene.camera.yaw = 0.;
    scene.export_samples = 1;
    let mut tile = Object::new("White furnace", Mesh::plane(), false);
    tile.cast_shadow = false;
    tile.material.color = Vec3::new(0., 0.43, 1.);
    tile.material.emission = 0.;
    tile.transform.position.x = 0.15;
    scene.objects.push(tile);
    for roughness in [0.06, 0.23, 0.5, 0.74, 1.] {
        let mut mean_loss = 0.;
        for i in 0..64 {
            let mu = (i as f64 + 0.5) / 64.;
            let [a, b] = dfg::integrate(mu, roughness);
            mean_loss += 2. * mu * (1. - a - b) / 64.;
        }
        for mu in [1.0_f64, 0.68, 0.3, 0.1] {
            let [a, b] = dfg::integrate(mu, roughness);
            let conductor = |base: f64| {
                let f = base + (1. - base) / 21.;
                let additional = f * f * (1. - mean_loss) / (1. - f * mean_loss);
                a * base + b + (1. - a - b) * additional
            };
            for metallic in [0., 0.5, 1.] {
                let tile = &mut scene.objects[0];
                tile.transform.rotation.x = 90. - mu.acos().to_degrees() as f32;
                tile.material.metallic = metallic as f32;
                tile.material.roughness = roughness as f32;
                let image = renderer
                    .export_linear(&device, &queue, &scene, [SIDE, SIDE])
                    .unwrap();
                let center = image.as_chunks::<8>().0[(SIDE * SIDE / 2) as usize];
                for (i, channel) in center[..6].as_chunks::<2>().0.iter().enumerate() {
                    let color = [0., 0.43, 1.][i];
                    let r4 = roughness.powi(4);
                    let coat = a * 0.04 + b + (1. - a - b) * 0.032 * r4 / (1. + r4);
                    let expected = (coat + color * (1. - coat)) * (1. - metallic)
                        + metallic * conductor(color);
                    let measured = f16::from_le_bytes(*channel).to_f64();
                    // The rational directional fit and FP16 path each contribute
                    // to the error. A white surface should remain exactly neutral.
                    let budget = if i == 2 { 0.002 } else { 0.012 };
                    assert!(
                        (measured - expected).abs() < budget,
                        "mu={mu}, roughness={roughness}, metallic={metallic}, color={color}, measured={measured}, expected={expected}"
                    );
                }
            }
        }
    }
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn exchanging_eye_and_sun_preserves_direct_reflectance() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.energy = 1.;
    scene.ambient = 0.;
    scene.sun_angle = 0.53;
    scene.camera.target = Vec3::ZERO;
    scene.camera.distance = 4.;
    scene.camera.pitch = 0.;
    scene.export_samples = 1;
    let mut tile = Object::new("Facing camera", Mesh::plane(), false);
    tile.cast_shadow = false;
    tile.material.color = Vec3::new(0., 0.43, 1.);
    tile.material.emission = 0.;
    tile.transform.rotation.x = 90.;
    tile.transform.position.x = 0.2;
    scene.objects.push(tile);
    let mut brdf = |view: f32, sun: f32, roughness, metallic| {
        scene.camera.yaw = view.to_radians();
        scene.sun = Vec3::new(sun.to_radians().sin(), 0., sun.to_radians().cos());
        scene.objects[0].material.metallic = metallic;
        scene.objects[0].material.roughness = roughness;
        let image = renderer
            .export_linear(&device, &queue, &scene, [65, 65])
            .unwrap();
        let center = image.as_chunks::<8>().0[65 * 65 / 2];
        std::array::from_fn::<_, 3, _>(|i| {
            f16::from_le_bytes([center[2 * i], center[2 * i + 1]]).to_f32() / scene.sun.z
        })
    };
    for (view, light) in [(84., 0.), (62., -20.), (5., -8.)] {
        for (rough, metal) in [(0.53, 0.), (0.37, 0.5), (0.83, 1.)] {
            let first = brdf(view, light, rough, metal);
            let second = brdf(light, view, rough, metal);
            assert!(first[2] > 0.01);
            for (a, b) in first.into_iter().zip(second) {
                assert!(
                    (a - b).abs() < 0.001 + 0.01 * a.max(b),
                    "angles={view},{light} roughness={rough} metal={metal} direct={a} swapped={b}"
                );
            }
        }
    }
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn rough_mirror_preserves_energy_under_integrated_direct_light() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.energy = 1.;
    scene.ambient = 0.;
    scene.sun_angle = 0.53;
    scene.camera.target = Vec3::ZERO;
    scene.camera.distance = 4.;
    scene.camera.pitch = 0.;
    scene.export_samples = 1;
    let mut tile = Object::new("Rough white mirror", Mesh::plane(), false);
    tile.cast_shadow = false;
    tile.material.color = Vec3::ONE;
    tile.material.metallic = 1.;
    tile.material.roughness = 1.;
    tile.material.emission = 0.;
    tile.transform.rotation.x = 90.;
    tile.transform.position.x = 0.2;
    scene.objects.push(tile);
    // At unit roughness and unit Fresnel, GGX is independent of the
    // azimuth. Integrate the actual GPU response in solid angle.
    for mu in [1.0_f32, 0.5, 0.1] {
        scene.camera.yaw = mu.acos();
        let mut total = 0.;
        for i in 0..24 {
            let z = (i as f32 + 0.5) / 24.;
            scene.sun = Vec3::new(0., (1. - z * z).sqrt(), z);
            let image = renderer
                .export_linear(&device, &queue, &scene, [33, 33])
                .unwrap();
            let center = image.as_chunks::<8>().0[33 * 33 / 2];
            total += f16::from_le_bytes([center[0], center[1]]).to_f32();
        }
        let reflected = total * std::f32::consts::TAU / 24.;
        assert!(
            (reflected - 1.).abs() < 0.015,
            "cosine {mu}, integrated response {reflected}"
        );
    }

    // At fixed elevations the white conductor's gain is independent of
    // azimuth. Render the perpendicular tangent directions, then integrate
    // the GGX distribution analytically around each ring. For r^4 = b,
    // pi*D/b = (1 + h/(c + s*cos(phi)))^2 and j^2 = c^2 - s^2.
    // This resolves even the narrow mirror peak without sampling it.
    for (rough, mu) in [
        (0.59_f64, 0.35_f64),
        (0.75, 0.15),
        (0.45, 0.46),
        (0.85, 0.93),
    ] {
        scene.camera.yaw = mu.acos() as f32;
        scene.objects[0].material.roughness = rough as f32;
        let b = rough.powi(4);
        let smith = |x: f64| (b + (1. - b) * x * x).sqrt();
        let mut total = 0.;
        for i in 0..48 {
            let z = (i as f64 + 0.5) / 48.;
            scene.sun = Vec3::new(0., (1. - z * z).sqrt() as f32, z as f32);
            let image = renderer
                .export_linear(&device, &queue, &scene, [33, 33])
                .unwrap();
            let center = image.as_chunks::<8>().0[33 * 33 / 2];
            let measured = f16::from_le_bytes([center[0], center[1]]).to_f64();
            let h = 0.5 * (1. - b) * (mu + z).powi(2);
            let c = 1. + mu * z - h;
            let j = (c * c - (1. - mu * mu) * (1. - z * z)).sqrt();
            let azimuth = 1. + 2. * h / j + h * h * c / j.powi(3);
            let single = b * z * (1. + h / c).powi(2)
                / (2. * std::f64::consts::PI * (z * smith(mu) + mu * smith(z)));
            let gain = measured / single;
            total += gain * b * z * azimuth / (z * smith(mu) + mu * smith(z));
            // A uniform broad lobe overwhelms the weak off-axis tail.
            if rough < 0.5 && z > 0.45 && z < 0.55 {
                assert!((0.99..1.25).contains(&gain), "off-axis gain {gain}");
            }
        }
        let reflected = total / 48.;
        assert!(
            (reflected - 1.).abs() < 0.018,
            "roughness {rough}, cosine {mu}, integrated response {reflected}"
        );
    }
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn rotating_mirror_keeps_the_same_exposure_on_both_axes() {
    use crate::scene::{Interpolation, Light, Transform};
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut s = Scene::empty();
    s.energy = 0.;
    s.ambient = 0.;
    s.grid = false;
    s.camera.target = Vec3::ZERO;
    s.camera.yaw = 0.;
    s.camera.pitch = 0.;
    s.camera.distance = 4.;
    s.camera.fov = 8.;
    s.shutter = 360;
    s.sample_light_radius = true;
    s.lights.push(Light {
        position: Vec3::Z * 4.,
        radius: 0.4,
        color: Vec3::ONE,
        power: 64. * std::f32::consts::PI,
        ..Light::new(Vec3::ZERO, false, 1.)
    });
    let mut tile = Object::new("Polished steel", Mesh::plane(), false);
    tile.material.metallic = 1.;
    tile.material.color = Vec3::ONE;
    tile.material.roughness = 0.12;
    tile.cast_shadow = false;
    tile.interpolation = Interpolation::Linear;
    s.objects.push(tile);
    // Center the camera and the round light on the same normal. Turning
    // about either tangent axis then traverses an equivalent highlight.
    let mut measure = |axis: Vec3, turn: f32, count| {
        s.export_samples = count;
        for (frame, sign) in [(1, -1.), (3, 1.)] {
            s.objects[0].keys.insert(
                frame,
                Transform {
                    rotation: Vec3::X * 90. + axis * turn.to_degrees() * sign,
                    ..Default::default()
                },
            );
        }
        s.seek(2).unwrap();
        let image = renderer
            .export_linear(&device, &queue, &s, [129, 129])
            .unwrap();
        let center = image.as_chunks::<8>().0[129 * 129 / 2];
        f16::from_le_bytes([center[0], center[1]]).to_f32()
    };
    for count in [8, 16] {
        for turn in [0.03, 0.06] {
            let x = measure(Vec3::X, turn, count);
            let y = measure(Vec3::Y, turn, count);
            assert!(
                x > 1. && (x - y).abs() < 0.05 * x.max(y),
                "{count} samples, angle {turn}, X={x}, Y={y}"
            );
        }
    }
}
