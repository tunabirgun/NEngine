//! A center ray can miss a primitive that covers an MSAA sample. Probe
//! lighting in linear space, independently of display and edge reconstruction.
use super::{Mesh, Object, Renderer, Scene, Vec3, Vec4};
use crate::scene::Light;
use exr::prelude::f16;
use std::sync::Arc;

const SIZE: [u32; 2] = [97, 65];

#[test]
#[ignore = "requires a working native graphics adapter"]
fn contact_shading_only_darkens_surfaces_and_preserves_coverage() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    let mut scene = Scene {
        bloom: 0.,
        grid: false,
        ..Default::default()
    };
    let image =
        |r: &mut Renderer, s: &Scene| r.export_pixels(&device, &queue, s, 256, 160).unwrap();
    for (transparent, count) in [(false, 1), (false, 4), (false, 8), (true, 8), (true, 16)] {
        scene.transparent_background = transparent;
        scene.export_samples = count;
        scene.occlusion.strength = 0.;
        let base = image(&mut renderer, &scene);
        scene.occlusion.strength = 1.;
        scene.occlusion.radius = 0.0001;
        let short = image(&mut renderer, &scene);
        assert!(
            short == base,
            "a radius below the depth bias must have no effect"
        );
        scene.occlusion.radius = 0.65;
        let strong = image(&mut renderer, &scene);
        scene.occlusion.strength = 0.5;
        let medium = image(&mut renderer, &scene);
        let mut pixels = 0;
        for ((a, b), c) in base
            .as_chunks::<4>()
            .0
            .iter()
            .zip(medium.as_chunks::<4>().0)
            .zip(strong.as_chunks::<4>().0)
        {
            assert!(a[3] == b[3] && b[3] == c[3]);
            assert!(
                (0..3).all(|i| a[i] >= b[i] && b[i] >= c[i]),
                "{a:?} {b:?} {c:?}"
            );
            pixels += usize::from(a != b && b != c);
        }
        assert!(
            pixels > 25,
            "{pixels} shaded pixels at {count} passes, transparent={transparent}"
        );
        scene.occlusion.strength = 0.;
        assert!(base == image(&mut renderer, &scene));
    }
}

fn setup() -> (Scene, f32) {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.transparent_background = true;
    scene.ambient = 0.;
    scene.energy = 0.;
    scene.camera.target = Vec3::ZERO;
    scene.camera.distance = 4.;
    scene.camera.yaw = 0.;
    scene.camera.pitch = 0.;
    // Vertical field of view, square pixels, camera facing -Z.
    let pitch =
        2. * scene.camera.distance * (0.5 * scene.camera.fov.to_radians()).tan() / SIZE[1] as f32;
    (scene, pitch)
}

fn strip(scene: &Scene, pitch: f32, columns: &[(f32, f32)]) -> Mesh {
    let mut mesh = Mesh::default();
    for &(x, z) in columns {
        let i = mesh.positions.len() as u32;
        mesh.positions
            .extend([-8., 8.].map(|y| Vec3::new(x, y * pitch, z)));
        if i > 0 {
            mesh.triangles
                .extend([[i - 2, i, i + 1], [i - 2, i + 1, i - 1]]);
        }
    }
    // The first quad spans one eighth of the center pixel and contains
    // the rotated 4x grid's leftmost sample at offset -3/8.
    let vp = scene
        .camera
        .view_projection(SIZE[0] as f32 / SIZE[1] as f32);
    for (i, offset) in [(0, -0.4375), (2, -0.3125)] {
        let x = vp.project_point3(mesh.positions[i]).x * (SIZE[0] as f32 * 0.5);
        assert!((x - offset).abs() < 1e-5, "projected column {i} at {x}");
    }
    mesh.validate().unwrap();
    mesh
}

// Both vertex layouts must return the same lighting with unit tint.
fn check_center(mut scene: Scene, limit: f32) {
    let (device, queue) = crate::offscreen().unwrap();
    let mut renderer = Renderer::new(&device);
    for colored in [false, true] {
        let object = &mut scene.objects[0];
        object.vertex_colors =
            colored.then(|| Arc::new(vec![Vec4::ONE; object.mesh.positions.len()]));
        let image = renderer
            .export_linear(&device, &queue, &scene, SIZE)
            .unwrap();
        let center = image.as_chunks::<8>().0[(SIZE[0] * SIZE[1] / 2) as usize];
        let read = |i: usize| f16::from_le_bytes([center[i], center[i + 1]]).to_f32();
        let alpha = read(6);
        assert_eq!(
            alpha, 0.25,
            "expected one covered sample, colored={colored}"
        );
        let radiance = read(0) / alpha;
        assert!(
            radiance > 0. && radiance < limit,
            "thin edge radiance {radiance}, expected (0, {limit}), colored={colored}"
        );
    }
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn smooth_edge_cannot_reflect_a_sun_outside_its_normal_range() {
    let (mut scene, u) = setup();
    // The second quad tilts 20 degrees. Angle-weighted normals on the
    // covered quad span 0–10 degrees, but extrapolate to ~33 at the center.
    let mesh = strip(
        &scene,
        u,
        &[
            (-0.4375 * u, 0.),
            (-0.3125 * u, 0.),
            (-0.25 * u, -0.0625 * u * 20_f32.to_radians().tan()),
        ],
    );
    let normals = mesh.normals();
    let extrapolated = (normals[0] + 3.5 * (normals[2] - normals[0])).normalize();
    assert!(extrapolated.x > 0.5 && normals[2].x < 0.18);
    // Only the extrapolated normal aligns with the mirror highlight.
    scene.sun = 2. * extrapolated.z * extrapolated - Vec3::Z;
    scene.sun_angle = 0.53;
    scene.energy = 1.;
    let mut tile = Object::new("Narrow bevel", mesh, true);
    tile.cast_shadow = false;
    tile.material.color = Vec3::ONE;
    tile.material.metallic = 1.;
    tile.material.roughness = 0.12;
    scene.objects.push(tile);
    check_center(scene, 0.1);
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn flat_edge_cannot_pick_up_a_light_beyond_the_triangle() {
    let (mut scene, u) = setup();
    // Depth varies from 4 to 3. Extrapolating reciprocal depth to the
    // center gives 1/4 + 3.5*(1/3 - 1/4) = 13/24, hence world Z = 28/13.
    let mesh = strip(&scene, u, &[(-0.4375 * u, 0.), (-0.3125 * u * 0.75, 1.)]);
    let mut tile = Object::new("Grazing sheet", mesh, false);
    tile.cast_shadow = false;
    tile.material.color = Vec3::ONE;
    tile.material.roughness = 1.;
    scene.objects.push(tile);
    // Unit intensity. Every real surface point is over one unit away,
    // whereas the fictitious center hit would be just 0.1 units away.
    scene.sample_light_radius = false;
    scene.lights.push(Light {
        position: Vec3::new(-0.1, 0., 28. / 13.),
        radius: 0.01,
        power: 4. * std::f32::consts::PI,
        ..Light::new(Vec3::ZERO, false, 1.)
    });
    check_center(scene, 1.);
}
