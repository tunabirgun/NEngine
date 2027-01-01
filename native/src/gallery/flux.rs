//! A brass bead travels along the light guide in a night gallery.
use crate::{
    environment::{Environment, presets},
    flight::{Path, Target, apply},
    lettering::Title,
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
    sweep::{Profile, Sweep},
};
use glam::{Quat, Vec3, vec3};
use std::{f32::consts::TAU, sync::Arc};

const GOLD: Vec3 = vec3(1., 0.482, 0.096);
const JADE: Vec3 = vec3(0.026, 0.813, 0.699);
const INK: Vec3 = vec3(0.009, 0.018, 0.035);
const BORE: f32 = 0.137;

fn finish(color: Vec3, metallic: f32, roughness: f32) -> Material {
    Material {
        color,
        metallic,
        roughness,
        ..Default::default()
    }
}

fn glow(color: Vec3, emission: f32) -> Material {
    Material {
        emission,
        ..finish(color, 0.18, 0.27)
    }
}

fn add(scene: &mut Scene, name: &str, mesh: Mesh, material: Material, smooth: bool) {
    let mut object = Object::new(name, mesh, smooth);
    object.material = material;
    scene.objects.push(object);
}

// The inner wall leaves room for the rail even at the tightest bend.
// Revolve around the heading (+Z), with a recessed dark equator.
fn bead() -> Object {
    let half = [
        (0.304, 0., INK),
        (0.304, 0.014, INK),
        (0.317, 0.016, Vec3::ONE),
        (0.319, 0.026, Vec3::ONE),
        (0.317, 0.029, GOLD),
        (0.313, 0.061, GOLD),
        (0.304, 0.098, GOLD),
        (0.288, 0.139, GOLD),
        (0.268, 0.174, GOLD),
        (0.245, 0.205, GOLD),
        (0.217, 0.235, GOLD),
        (0.195, 0.253, GOLD),
        (0.184, 0.259, GOLD),
        (0.163, 0.259, Vec3::ONE),
        (0.152, 0.251, Vec3::ONE),
        (BORE, 0.231, INK),
    ];
    let rings = half
        .iter()
        .skip(1)
        .rev()
        .map(|&(r, z, color)| (r, -z, color))
        .chain(half)
        .collect::<Vec<_>>();
    let profile = rings.iter().map(|&(r, z, _)| (r, z)).collect::<Vec<_>>();
    let mut mesh = Mesh::revolve(&profile, 80, true);
    let mut colors = Vec::with_capacity(mesh.positions.len());
    for (i, p) in mesh.positions.iter_mut().enumerate() {
        *p = vec3(p.x, -p.z, p.y);
        colors.push(rings[i / 80].2.extend(1.));
    }
    let mut object = Object::new("Shuttle", mesh, true);
    object.material = finish(Vec3::ONE, 0.84, 0.212);
    object.vertex_colors = Some(colors.into());
    object
}

fn guide(scene: &mut Scene) -> Result<(), String> {
    // The two crossings separate in depth, so the bead can pass between them.
    let sweep = Sweep {
        points: (0..24)
            .map(|i| {
                let t = TAU * i as f32 / 24.;
                vec3(
                    2.46 * t.sin(),
                    1.89 + 0.91 * (2. * t).sin() + 0.21 * t.sin(),
                    0.89 * t.cos(),
                )
            })
            .collect(),
        closed: true,
        profile: Profile::Round,
        radius: 0.039,
        steps: 360,
        sides: 20,
        ..Default::default()
    };
    let path = Path {
        points: sweep.points.clone(),
        closed: true,
        start: 1,
        duration: scene.end,
        ease: false,
        orient: true,
        bank: 0.,
        target: Vec3::ZERO,
    };
    let mut rail = Object::new("Rail", sweep.mesh()?, true);
    rail.material = glow(JADE, 2.18);
    rail.sweep = Some(Arc::new(sweep));
    scene.objects.push(rail);
    scene.objects.push(bead());
    apply(scene, Target::Object(1), &path)?;
    scene.markers.extend([
        (1, "Near crossing".into()),
        (31, "East turn".into()),
        (61, "Far crossing".into()),
        (91, "West turn".into()),
    ]);
    Ok(())
}

fn block(mesh: &mut Mesh, center: Vec3, size: Vec3, turn: Quat) {
    let part = Mesh::cube();
    let offset = mesh.positions.len() as u32;
    mesh.positions.extend(
        part.positions
            .iter()
            .map(|&p| center + turn * (p * size * 0.5)),
    );
    mesh.triangles
        .extend(part.triangles.iter().map(|t| t.map(|v| v + offset)));
}

fn stand(scene: &mut Scene) -> Result<(), String> {
    let brass = finish(GOLD, 0.74, 0.266);
    let enamel = finish(INK, 0.43, 0.28);
    let mut turn = |name: &str, profile: &[(f32, f32)], material| {
        let mut mesh = Mesh::revolve(profile, 192, profile[0].0 > 0.);
        for p in &mut mesh.positions {
            p.z *= 0.49;
        }
        add(scene, name, mesh, material, true);
    };
    turn(
        "Plinth",
        &[
            (0., 0.),
            (2.46, 0.),
            (2.49, 0.03),
            (2.49, 0.061),
            (2.64, 0.081),
            (2.683, 0.111),
            (2.69, 0.143),
            (2.69, 0.251),
            (2.673, 0.269),
            (2.585, 0.321),
            (2.55, 0.329),
            (2.52, 0.33),
            (0., 0.33),
        ],
        enamel,
    );
    turn(
        "Light well",
        &[(2.48, 0.027), (2.53, 0.031), (2.53, 0.061), (2.48, 0.062)],
        glow(JADE, 1.34),
    );
    turn(
        "Gold piping",
        &[(2.68, 0.223), (2.699, 0.227), (2.699, 0.244), (2.68, 0.249)],
        brass,
    );
    turn(
        "Inlaid rim",
        &[
            (2.436, 0.322),
            (2.477, 0.322),
            (2.477, 0.334),
            (2.436, 0.334),
        ],
        brass,
    );

    let mut divisions = Mesh::default();
    for i in 0..96 {
        let angle = TAU * i as f32 / 96.;
        let q = Quat::from_rotation_y(angle);
        let length = if i % 4 == 0 { 0.171 } else { 0.078 };
        block(
            &mut divisions,
            q * Vec3::Z * (2.398 - length * 0.5) + Vec3::Y * 0.33,
            vec3(0.023, 0.01, length),
            q,
        );
    }
    for p in &mut divisions.positions {
        p.z *= 0.49;
    }
    add(scene, "Calibration", divisions, brass, false);

    for (label, x, height) in [("West", -1.73, 0.405), ("East", 1.73, 0.531)] {
        let position = vec3(x, 0., -0.33 * x);
        let mut pad = Mesh::revolve(
            &[
                (0., 0.327),
                (0.275, 0.327),
                (0.289, 0.351),
                (0.281, 0.366),
                (0.251, 0.372),
                (0.232, height - 0.013),
                (0.217, height),
                (0., height),
            ],
            80,
            false,
        );
        for p in &mut pad.positions {
            *p += position;
        }
        add(scene, &format!("{label} coil"), pad, brass, true);
        let mut emitter = Mesh::revolve(
            &[(0., -0.004), (0.168, -0.004), (0.158, 0.006), (0., 0.006)],
            80,
            false,
        );
        for p in &mut emitter.positions {
            *p += position + Vec3::Y * height;
        }
        add(
            scene,
            &format!("{label} lens"),
            emitter,
            glow(JADE, 1.38),
            true,
        );
    }
    let mut plate = Mesh::default();
    block(
        &mut plate,
        vec3(0., 0.195, 1.324),
        vec3(0.904, 0.227, 0.068),
        Quat::IDENTITY,
    );
    add(
        scene,
        "Nameplate",
        plate,
        finish(vec3(0.016, 0.047, 0.055), 0.28, 0.35),
        false,
    );
    let mut letters = Title {
        text: "FLUX".into(),
        size: 0.182,
        tracking: 0.395,
        depth: 0.071,
        ..Default::default()
    }
    .build()?
    .mesh;
    for p in &mut letters.positions {
        *p += vec3(0., 0.195, 1.363);
    }
    add(
        scene,
        "Flux",
        letters,
        glow(vec3(1., 0.684, 0.32), 0.4),
        false,
    );
    Ok(())
}

fn gallery(scene: &mut Scene) {
    let mut floor = Mesh::plane();
    for p in &mut floor.positions {
        *p *= 8.;
    }
    add(
        scene,
        "Basalt",
        floor,
        Material {
            pattern: 2,
            frequency: 2.4,
            contrast: 0.53,
            ..finish(vec3(0.029, 0.041, 0.056), 0.25, 0.21)
        },
        false,
    );
    let mut wall = Mesh::default();
    block(
        &mut wall,
        vec3(0., 3., -2.77),
        vec3(16., 6., 0.16),
        Quat::IDENTITY,
    );
    add(
        scene,
        "Gallery wall",
        wall,
        finish(vec3(0.017, 0.034, 0.069), 0.08, 0.72),
        false,
    );
    let mut slats = Mesh::default();
    let mut lights = Mesh::default();
    let mut trim = Mesh::default();
    let edge = 3.52;
    for side in [-1., 1.] {
        for i in 0..6 {
            let p = vec3(side * (edge + 0.13 + i as f32 * 0.132), 2.5, -2.581);
            block(
                &mut slats,
                p,
                vec3(0.086, 5., 0.277),
                Quat::from_rotation_y(side * 0.42),
            );
        }
        for x in [edge - 0.034, edge + 0.034] {
            block(
                &mut trim,
                vec3(side * x, 2.5, -2.596),
                vec3(0.024, 5., 0.18),
                Quat::IDENTITY,
            );
        }
        block(
            &mut lights,
            vec3(side * edge, 2.5, -2.553),
            vec3(0.036, 5., 0.043),
            Quat::IDENTITY,
        );
    }
    block(
        &mut trim,
        vec3(0., 0.083, -2.607),
        vec3(2. * edge, 0.166, 0.171),
        Quat::IDENTITY,
    );
    block(
        &mut lights,
        vec3(0., 0.168, -2.635),
        vec3(2. * edge, 0.019, 0.034),
        Quat::IDENTITY,
    );
    add(
        scene,
        "Fluted panels",
        slats,
        finish(vec3(0.053, 0.084, 0.114), 0.54, 0.38),
        false,
    );
    add(
        scene,
        "Bronze channels",
        trim,
        finish(vec3(0.527, 0.223, 0.057), 0.78, 0.29),
        false,
    );
    add(
        scene,
        "Sconces",
        lights,
        glow(vec3(1., 0.488, 0.145), 1.9),
        false,
    );
}

pub(super) fn flux() -> Result<Scene, String> {
    let mut scene = Scene::empty();
    scene.end = 120;
    scene.fps = 30;
    scene.grid = false;
    scene.shutter = 84;
    scene.loop_exposure = true;
    scene.soft_highlights = true;
    scene.bloom = 0.35;
    scene.vignette = 0.49;
    scene.camera = Camera {
        target: vec3(0., 1.585, 0.),
        yaw: 0.,
        pitch: 0.15,
        distance: 11.7,
        fov: 19.4,
    };
    scene.sun = vec3(-0.65, 0.96, 0.51).normalize();
    scene.energy = 1.85;
    let mut environment = Environment::new(presets::studio());
    environment.strength = 0.86;
    environment.rotation = 22.;
    scene.environment = Some(environment);
    for (position, color, power, radius) in [
        (vec3(-3., 3.91, 1.69), vec3(1., 0.68, 0.35), 34., 0.58),
        (vec3(3.06, 2.94, 0.82), vec3(0.19, 0.68, 1.), 28., 0.46),
        (vec3(0., 1.44, -1.67), vec3(0.069, 0.73, 0.851), 8., 0.55),
    ] {
        scene.lights.push(Light {
            position,
            color,
            power,
            radius,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    guide(&mut scene)?;
    stand(&mut scene)?;
    gallery(&mut scene);
    Ok(scene)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shuttle_tracks_the_sweep_and_clears_the_rail() {
        let scene = flux().unwrap();
        scene.validate().unwrap();
        let rail = &scene.objects[0];
        let sweep = rail.sweep.as_ref().unwrap();
        let shuttle = &scene.objects[1];
        assert_eq!(sweep.points, shuttle.flight.as_ref().unwrap().points);
        let camera = scene.camera.view_projection(1.6);
        let sides = sweep.sides as usize;
        for frame in 1..=scene.end {
            let matrix = shuttle.at(frame).matrix();
            let offset = ((frame - 1) * sweep.steps / scene.end) as usize * sides;
            let section = &rail.mesh.positions[offset..offset + sides];
            let center = section.iter().copied().sum::<Vec3>() / sides as f32;
            assert!(matrix.transform_point3(Vec3::ZERO).distance(center) < 1e-4);
            let local = matrix.inverse();
            for &v in &rail.mesh.positions {
                let p = local.transform_point3(v);
                if p.z.abs() <= 0.26 && p.length() < 0.33 {
                    assert!(
                        p.truncate().length() < BORE - 0.002,
                        "Rail contact at {frame}"
                    );
                }
            }
            let clip = camera * matrix;
            for &v in &shuttle.mesh.positions {
                let p = clip.project_point3(v);
                assert!(
                    p.x.abs() < 0.96 && p.y.abs() < 0.96,
                    "Shuttle cropped at {frame}"
                );
            }
        }
    }
}
