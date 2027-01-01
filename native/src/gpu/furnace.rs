//! A constant environment isolates the directional response independently
//! of the panorama prefilter, sun, local lights and display transform.
use super::{Mesh, Object, Renderer, Scene, Vec3, dfg};
use exr::prelude::f16;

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
                    let coat = a * 0.04 + b;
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
}
