//! A rotating orrery and five individually keyed letter forms.
use crate::{
    lettering::{Font, Output, Title},
    mesh::Mesh,
    scene::{Camera, Interpolation, Material, Object, Scene, Transform},
};
use glam::{Quat, Vec3, vec3};
use std::{f32::consts::TAU, sync::Arc};
fn material(rgb: u32, metal: f32, rough: f32) -> Material {
    let c = |v: u32| ((v & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(c(rgb >> 16), c(rgb >> 8), c(rgb)),
        metallic: metal,
        roughness: rough,
        ..Default::default()
    }
}
fn track(radius: f32, wire: f32) -> Mesh {
    let ring = (0..10)
        .map(|i| {
            let (s, c) = (TAU * i as f32 / 10.).sin_cos();
            (radius + wire * c, wire * s)
        })
        .collect::<Vec<_>>();
    Mesh::revolve(&ring, 192, true)
}
fn axis(point: Vec3, tilt: f32) -> Vec3 {
    Quat::from_rotation_z(tilt) * Quat::from_rotation_x(1.0) * point
}
pub fn orbit() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.end = 120;
    s.fps = 30;
    s.shutter = 120;
    s.loop_exposure = true;
    s.soft_highlights = true;
    s.vignette = 0.34;
    s.energy = 3.8;
    s.ambient = 0.23;
    s.lights.push(crate::scene::Light {
        position: vec3(2.55, 1.65, 3.4),
        color: vec3(0.57, 0.79, 1.),
        power: 22.,
        radius: 0.48,
        ..crate::scene::Light::new(Vec3::ZERO, false, 1.)
    });
    s.camera = Camera {
        target: Vec3::ZERO,
        yaw: 0.0,
        pitch: 0.04,
        distance: 11.95,
        fov: 26.,
    };
    s.sun = vec3(-0.64, 0.83, 0.81).normalize();
    let cream = material(0xf7e4b2, 0.12, 0.3);
    let brass = material(0xf9ac36, 0.6, 0.23);
    let red = material(0xff5639, 0.14, 0.25);
    let blue = material(0x64dacf, 0.26, 0.24);
    let title = Title {
        text: "ORBIT".into(),
        font: Font::Hack,
        size: 1.28,
        tracking: 0.085,
        depth: 0.23,
        ..Default::default()
    };
    let type_mesh = title.build().expect("Built-in Orbit lettering");
    for (i, mut o) in type_mesh
        .objects(&title, Output::Letters, Vec3::Z * 1.27)
        .into_iter()
        .enumerate()
    {
        let rest = o.transform;
        o.material = cream;
        let start = 22 + i as u32 * 7;
        o.interpolation = Interpolation::Bezier([0.32, 0., 0.66, 0.52]);
        o.keys.insert(start, rest);
        let middle = Transform {
            rotation: Vec3::X * 180.,
            position: rest.position + Vec3::Y * 0.21,
            ..rest
        };
        o.keys.insert(start + 16, middle);
        o.timing.set(start + 16, [0.34, 0.51, 0.67, 1.]);
        o.keys.insert(
            start + 33,
            Transform {
                rotation: Vec3::X * 360.,
                ..rest
            },
        );
        s.objects.push(o);
    }
    let sphere = Arc::new(Mesh::sphere());
    for (i, (r, tilt, phase, size, speed, m)) in [
        (2.32, 0.43, 0.46, 0.22, 1., red),
        (2.76, -0.42, 4.42, 0.16, -1., blue),
        (1.91, -0.11, 1.14, 0.105, 2., brass),
    ]
    .into_iter()
    .enumerate()
    {
        let origin = vec3(0., 0., -0.91);
        let mut orbit = Object::new(&format!("Rail {}", i + 1), track(r, 0.014), true);
        for p in &mut Arc::make_mut(&mut orbit.mesh).positions {
            *p = axis(*p, tilt);
        }
        orbit.material = brass;
        orbit.transform.position = origin;
        s.objects.push(orbit);
        let mut ball = Object::new(&format!("Satellite {}", i + 1), Mesh::default(), true);
        ball.mesh = sphere.clone();
        ball.material = m;
        for k in 0..=120 {
            let (z, x) = (phase + TAU * speed * (k % 120) as f32 / 120.).sin_cos();
            ball.keys.insert(
                k + 1,
                Transform {
                    position: origin + axis(vec3(r * x, 0., r * z), tilt),
                    scale: Vec3::splat(size),
                    ..Default::default()
                },
            );
        }
        ball.transform = ball.keys[&1];
        s.objects.push(ball);
    }
    let mut disk = Object::new(
        "Enamel dial",
        Mesh::revolve(
            &[
                (0., -0.1),
                (2.45, -0.1),
                (2.48, -0.07),
                (2.48, 0.06),
                (2.45, 0.09),
                (0., 0.09),
            ],
            192,
            false,
        ),
        false,
    );
    disk.transform.position.z = -2.95;
    disk.transform.rotation.x = 90.;
    disk.material = material(0x29446b, 0.08, 0.46);
    s.objects.push(disk);
    let mut ring = Object::new("Dial rim", track(2.425, 0.022), true);
    ring.material = brass;
    ring.transform.position.z = -2.855;
    ring.transform.rotation.x = 90.;
    s.objects.push(ring);
    let mut ticks = Mesh::default();
    for i in 0..96 {
        let q = Quat::from_rotation_z(TAU * i as f32 / 96.);
        let len = if i % 8 == 0 { 0.084 } else { 0.033 };
        let cube = Mesh::cube();
        let offset = ticks.positions.len() as u32;
        ticks.positions.extend(
            cube.positions
                .iter()
                .map(|&p| q * (p * vec3(0.009, len, 0.007) + vec3(0., 2.34 - len, 0.))),
        );
        ticks
            .triangles
            .extend(cube.triangles.iter().map(|t| t.map(|j| j + offset)));
    }
    let mut ticks = Object::new("Divisions", ticks, false);
    ticks.transform.position.z = -2.846;
    ticks.material = cream;
    s.objects.push(ticks);
    let mut back = Object::new("Midnight", Mesh::cube(), false);
    back.transform.position.z = -3.16;
    back.transform.scale = vec3(18., 18., 0.05);
    back.material = material(0x101b30, 0., 0.8);
    s.objects.push(back);
    s.markers.extend([
        (1, "Title".into()),
        (22, "First turn".into()),
        (50, "Last turn".into()),
        (84, "Settle".into()),
    ]);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moving_satellites_stay_inside_the_frame_and_clear_of_each_other() {
        let mut scene = orbit();
        let projection = scene.camera.view_projection(1.6);
        for frame in 1..=scene.end {
            scene.seek(frame).unwrap();
            let balls: Vec<_> = scene
                .objects
                .iter()
                .filter(|o| o.name.starts_with("Satellite "))
                .collect();
            assert_eq!(balls.len(), 3);
            for (i, ball) in balls.iter().enumerate() {
                let (lo, hi) = ball.bounds();
                for x in [lo.x, hi.x] {
                    for y in [lo.y, hi.y] {
                        for z in [lo.z, hi.z] {
                            let p = projection.project_point3(vec3(x, y, z));
                            assert!(
                                p.x.abs() < 0.99 && p.y.abs() < 0.99,
                                "{} frame {frame}: {p}",
                                ball.name
                            );
                        }
                    }
                }
                for b in &balls[..i] {
                    let a = ball.transform;
                    assert!(
                        a.position.distance(b.transform.position) > a.scale.x + b.transform.scale.x
                    );
                }
            }
        }
    }
}
