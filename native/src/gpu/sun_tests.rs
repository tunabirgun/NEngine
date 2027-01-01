use super::{Mesh, Object, Renderer, Scene, Vec3};
use exr::prelude::f16;
use glam::DVec3;
use std::f64::consts::{PI, TAU};

const ROUGHNESS: f64 = 0.06;

// Weighted midpoint quadrature over a uniform solar disk.
// White metal has unit Fresnel and no diffuse term. The incident cosine
// cancels the same factor in the GGX denominator.
fn sun_radiance(tilt: f64, diameter: f64) -> f64 {
    const RINGS: u32 = 256;
    const SECTORS: u32 = 128;
    let cap = 1. - (0.5 * diameter).to_radians().cos();
    let (s, c) = tilt.to_radians().sin_cos();
    let n = DVec3::new(0., -s, c);
    let v = DVec3::Z;
    let nv = n.dot(v);
    let a2 = ROUGHNESS.powi(4);
    let lambda = |cos: f64| ((1. + a2 * (cos.recip().powi(2) - 1.)).sqrt() - 1.) * 0.5;
    let mut sum = 0.;
    for ring in 0..RINGS {
        // Concentrate rings near the sharp central reflection on large
        // disks. The Jacobian 2u keeps the integral uniform in solid angle.
        let u = (f64::from(ring) + 0.5) / f64::from(RINGS);
        let z = 1. - cap * u * u;
        let r = (1. - z * z).sqrt();
        for sector in 0..SECTORS {
            let phi = TAU * (f64::from(sector) + 0.5) / f64::from(SECTORS);
            let l = DVec3::new(r * phi.cos(), r * phi.sin(), z);
            let nh = n.dot((v + l).normalize());
            let distribution = a2 / (PI * (1. - (1. - a2) * nh * nh).powi(2));
            let masking = 1. / (1. + lambda(nv) + lambda(n.dot(l)));
            sum += 2. * u * distribution * masking / (4. * nv);
        }
    }
    sum / f64::from(RINGS * SECTORS)
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn polished_sun_highlight_matches_disk_quadrature() {
    const SIDE: u32 = 65;
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.background = Vec3::ZERO;
    scene.ambient = 0.;
    scene.energy = 1.;
    scene.sun = Vec3::Z;
    scene.export_samples = 1;
    scene.camera.yaw = 0.;
    scene.camera.pitch = 0.;
    scene.camera.target = Vec3::ZERO;
    scene.camera.distance = 4.;

    let mut card = Object::new("Mirror", Mesh::plane(), false);
    card.cast_shadow = false;
    card.material.color = Vec3::ONE;
    card.material.metallic = 1.;
    card.material.roughness = ROUGHNESS as f32;
    card.material.emission = 0.;
    // Keep the central ray off the shared diagonal of the two triangles.
    card.transform.position.x = 0.1;
    scene.objects.push(card);

    // Reflection turns twice as fast as the normal. Probe the peak, both
    // shoulders inside the disk and the falling tail beyond its rim.
    for (diameter, tilt) in [
        (4., 0.),
        (4., -0.8),
        (4., 0.8),
        (4., 1.3),
        (0.53, 0.),
        (1., 0.25),
        (8., 1.4),
        (20., 0.),
    ] {
        scene.sun_angle = diameter as f32;
        scene.objects[0].transform.rotation.x = 90. + tilt as f32;
        let image = renderer
            .export_linear(&device, &queue, &scene, [SIDE, SIDE])
            .unwrap();
        let pixel = image.as_chunks::<8>().0[(SIDE * SIDE / 2) as usize];
        let expected = sun_radiance(tilt, diameter);
        for channel in pixel[..6].as_chunks::<2>().0 {
            let measured = f16::from_le_bytes([channel[0], channel[1]]).to_f64();
            assert!(
                (measured / expected - 1.).abs() < 0.12,
                "diameter {diameter}, normal tilt {tilt} degrees, measured {measured}, expected {expected}"
            );
        }
    }
}
