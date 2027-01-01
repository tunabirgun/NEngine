//! Afternoon in a fern garden. The sloping style and the fan of hour lines
//! share the same latitude. All marks and shadows are geometry and sunlight.
use crate::{
    environment::{Environment, presets},
    lettering::Title,
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

const FACE: f32 = 1.06;
const YAW: f32 = -0.39;
const LATITUDE: f32 = 42.0_f32.to_radians();

fn finish(color: Vec3, metallic: f32, roughness: f32) -> Material {
    Material {
        color,
        metallic,
        roughness,
        ..Default::default()
    }
}

fn add(scene: &mut Scene, name: &str, mesh: Mesh, material: Material, smooth: bool) {
    let mut object = Object::new(name, mesh, smooth);
    object.material = material;
    scene.objects.push(object);
}

fn turn(scene: &mut Scene, name: &str, profile: &[(f32, f32)], material: Material) {
    let mesh = Mesh::revolve(profile, 192, profile[0].0 > 0.);
    add(scene, name, mesh, material, true);
}

fn join(mesh: &mut Mesh, part: Mesh, place: impl Fn(Vec3) -> Vec3) {
    let start = mesh.positions.len() as u32;
    mesh.positions.extend(part.positions.into_iter().map(place));
    mesh.triangles
        .extend(part.triangles.into_iter().map(|t| t.map(|v| start + v)));
}

fn beam(mesh: &mut Mesh, a: Vec3, b: Vec3, width: f32, depth: f32) {
    let q = Quat::from_rotation_arc(Vec3::Z, (b - a).normalize());
    let half = vec3(width, depth, a.distance(b)) * 0.5;
    join(mesh, Mesh::cube(), |p| (a + b) * 0.5 + q * (p * half));
}

fn dial(scene: &mut Scene, gold: Material, bronze: Material) -> Result<(), String> {
    let profile = (0..=76)
        .map(|i| (1.765 * i as f32 / 76., FACE))
        .collect::<Vec<_>>();
    let face = Mesh::revolve(&profile, 224, false);
    let mut dial = Object::new("Verdigris", face, true);
    dial.material = finish(Vec3::ONE, 0.18, 0.47);
    let colors = dial
        .mesh
        .positions
        .iter()
        .map(|p| {
            let cloud = (p.x * 11. + (p.z * 17.).sin()).cos() * (p.z * 8. - p.x * 3.).sin();
            let fleck = (p.x * 87.).sin() * (p.z * 69.).cos();
            let worn = (cloud * 0.25 + fleck * 0.21 + 0.5).powi(2);
            vec3(0.008, 0.096, 0.101)
                .lerp(vec3(0.061, 0.39, 0.285), worn)
                .extend(1.)
        })
        .collect::<Vec<_>>();
    dial.vertex_colors = Some(colors.into());
    scene.objects.push(dial);

    let ivory = finish(vec3(1., 0.79, 0.405), 0.19, 0.37);
    let mut fan = Mesh::default();
    let mut numerals = Mesh::default();
    let center = Vec3::Y * (FACE + 0.006);
    let hours = [
        "VI", "VII", "VIII", "IX", "X", "XI", "XII", "I", "II", "III", "IV", "V", "VI",
    ];
    for quarter in -24_i32..=24 {
        let (s, c) = (quarter as f32 * PI / 48.).sin_cos();
        let angle = (s * LATITUDE.sin()).atan2(c);
        let rotation = Quat::from_rotation_y(-angle);
        let at = |radius: f32| center + rotation * Vec3::NEG_Z * radius;
        let full = quarter % 4 == 0;
        let start = if full {
            0.265
        } else if quarter % 2 == 0 {
            1.09
        } else {
            1.23
        };
        beam(
            &mut fan,
            at(start),
            at(1.315),
            if full { 0.014 } else { 0.009 },
            0.01,
        );
        if full {
            let title = Title {
                text: hours[(quarter / 4 + 6) as usize].into(),
                size: 0.183,
                tracking: 0.016,
                depth: 0.07,
                ..Default::default()
            };
            join(&mut numerals, title.build()?.mesh, |p| {
                at(1.47) + rotation * vec3(p.x, p.z, -p.y)
            });
        }
    }
    for i in 0..120 {
        let direction = Quat::from_rotation_y(i as f32 * TAU / 120.) * Vec3::Z;
        let r = if i % 5 == 0 { 1.616 } else { 1.655 };
        beam(
            &mut fan,
            center + r * direction,
            center + 1.71 * direction,
            0.014,
            0.012,
        );
    }
    add(scene, "Hour lines", fan, gold, false);
    add(scene, "Roman hours", numerals, ivory, false);
    for (r, name) in [
        (1.335, "Chapter ring"),
        (1.594, "Outer fillet"),
        (1.728, "Inner lip"),
        (0.244, "Hub ring"),
    ] {
        turn(
            scene,
            name,
            &[
                (r - 0.011, FACE - 0.004),
                (r + 0.011, FACE - 0.004),
                (r + 0.011, FACE + 0.009),
                (r, FACE + 0.016),
                (r - 0.011, FACE + 0.009),
            ],
            gold,
        );
    }
    let title = Title {
        text: "MERIDIAN".into(),
        size: 0.183,
        tracking: 0.165,
        depth: 0.07,
        ..Default::default()
    };
    let mut inscription = title.build()?.mesh;
    for p in &mut inscription.positions {
        *p = center + vec3(p.x, p.z, 0.972 - p.y);
    }
    add(scene, "Inscription", inscription, ivory, false);
    let mut rays = Mesh::default();
    for i in -10_i32..=10 {
        let spoke = Quat::from_rotation_y(i as f32 * PI / 22.) * Vec3::Z;
        let end = if i % 2 == 0 { 0.79 } else { 0.68 };
        beam(
            &mut rays,
            center + spoke * 0.29,
            center + spoke * end,
            0.024,
            0.012,
        );
    }
    for i in 0..3 {
        let x = Vec3::X * (0.58 - 0.13 * i as f32);
        let line = center + Vec3::Z * (1.12 + 0.062 * i as f32);
        beam(&mut rays, line - x, line + x, 0.021, 0.014);
    }
    add(scene, "Sunburst", rays, gold, false);
    turn(
        scene,
        "Pivot",
        &[
            (0., 1.057),
            (0.184, 1.057),
            (0.184, 1.086),
            (0.16, 1.107),
            (0., 1.107),
        ],
        bronze,
    );
    Ok(())
}

fn style(scene: &mut Scene, gold: Material, bronze: Material) {
    let foot = Vec3::Y * FACE;
    let heel = foot - Vec3::Z * 0.85;
    let tip = heel + Vec3::Y * (0.85 * LATITUDE.tan());
    let mut frame = Mesh::default();
    for (a, b, width) in [(foot, heel, 0.14), (heel, tip, 0.085), (foot, tip, 0.098)] {
        let rotation = Quat::from_rotation_arc(Vec3::Y, (b - a).normalize());
        join(&mut frame, Mesh::rounded_cube(), |p| {
            (a + b) * 0.5 + rotation * (p * vec3(width, a.distance(b) + 0.045, width) * 0.5)
        });
    }
    add(scene, "Gnomon", frame, gold, true);
    let mut ribs = Mesh::default();
    for i in 0..3 {
        let z = 0.226 + i as f32 * 0.078;
        let point = foot - Vec3::Z * z;
        beam(
            &mut ribs,
            point,
            point + Vec3::Y * z * LATITUDE.tan(),
            0.047,
            0.039,
        );
    }
    add(scene, "Stepped ribs", ribs, bronze, false);
    let mut loop_mesh = Mesh::revolve(
        &[
            (0.132, -0.035),
            (0.165, -0.035),
            (0.179, -0.021),
            (0.179, 0.021),
            (0.165, 0.035),
            (0.132, 0.035),
            (0.124, 0.021),
            (0.124, -0.021),
        ],
        72,
        true,
    );
    for p in &mut loop_mesh.positions {
        *p = foot + vec3(-p.y, p.x + 0.235, p.z - 0.641);
    }
    add(scene, "Pierced roundel", loop_mesh, bronze, true);
    let mut finial = Mesh::sphere();
    for p in &mut finial.positions {
        *p = tip + *p * 0.073;
    }
    add(scene, "Finial", finial, gold, true);
}

fn garden(scene: &mut Scene) {
    let mut ground = Mesh::plane();
    for p in &mut ground.positions {
        *p *= 8.;
    }
    add(
        scene,
        "Moss",
        ground,
        finish(vec3(0.019, 0.047, 0.022), 0., 0.83),
        false,
    );
    for patch in 0..16 {
        let turn = Quat::from_rotation_y(YAW + TAU * patch as f32 / 16.);
        let mut leaves = Mesh::default();
        for i in 0..8 {
            let angle = (i as f32 * 2.4 + patch as f32).sin();
            let height = 0.87 + 0.56 * (i as f32 * 7.1 + patch as f32 * 0.64).cos();
            let width = 0.119 + 0.042 * angle;
            let offset = leaves.positions.len() as u32;
            for step in 0..=14 {
                let t = step as f32 / 14.;
                let w = width * (PI * t).sin().max(0.).sqrt() + 0.002;
                let axis = vec3(
                    angle * (0.21 + t),
                    height * (2.3 * t - 1.36 * t * t),
                    2.51 + (i as f32 * 4.9).cos() * t * 0.535,
                );
                for side in [-1.0_f32, 0., 1.] {
                    let fold = vec3(side, side.abs() * 0.43, -side * angle * 0.71);
                    leaves.positions.push(turn * (axis + w * fold));
                }
                if step > 0 {
                    let base = offset + (step - 1) * 3;
                    for j in [base, base + 1] {
                        leaves
                            .triangles
                            .extend([[j, j + 3, j + 1], [j + 1, j + 3, j + 4]]);
                    }
                }
            }
        }
        let green = vec3(0.021, 0.116, 0.047)
            .lerp(vec3(0.128, 0.238, 0.041), (patch as f32 * 1.82).sin().abs());
        add(
            scene,
            &format!("Garden clump {}", patch + 1),
            leaves,
            finish(green, 0., 0.46),
            true,
        );
    }
}

pub(super) fn meridian() -> Result<Scene, String> {
    let mut scene = Scene::empty();
    let gold = finish(vec3(1., 0.577, 0.167), 0.62, 0.247);
    let bronze = finish(vec3(0.51, 0.209, 0.064), 0.74, 0.31);
    let marble = Material {
        pattern: 2,
        contrast: 0.73,
        frequency: 1.9,
        ..finish(vec3(0.83, 0.721, 0.553), 0., 0.39)
    };
    dial(&mut scene, gold, bronze)?;
    style(&mut scene, gold, bronze);
    turn(
        &mut scene,
        "Marble plinth",
        &[
            (0., 0.),
            (1.12, 0.),
            (1.12, 0.455),
            (1.35, 0.56),
            (1.86, 0.63),
            (1.911, 0.67),
            (1.922, 0.71),
            (1.922, 0.834),
            (1.894, 0.869),
            (1.83, 0.89),
            (0., 0.89),
        ],
        marble,
    );
    turn(
        &mut scene,
        "Case",
        &[
            (0., 0.89),
            (1.81, 0.89),
            (1.846, 0.914),
            (1.846, 0.953),
            (1.81, 0.972),
            (1.81, 1.052),
            (0., 1.052),
        ],
        bronze,
    );
    turn(
        &mut scene,
        "Bezel",
        &[
            (1.753, 1.037),
            (1.823, 1.037),
            (1.853, 1.052),
            (1.853, 1.072),
            (1.821, 1.09),
            (1.796, 1.09),
            (1.766, 1.08),
            (1.753, 1.068),
        ],
        gold,
    );
    turn(
        &mut scene,
        "Equator",
        &[
            (1.808, 0.985),
            (1.822, 0.988),
            (1.822, 1.004),
            (1.808, 1.007),
        ],
        gold,
    );
    garden(&mut scene);
    scene.camera = Camera {
        target: vec3(0., 0.912, 0.),
        yaw: YAW,
        pitch: 0.742,
        distance: 8.9,
        fov: 23.8,
    };
    scene.grid = false;
    scene.sun = vec3(-1., 0.614, 0.231).normalize();
    scene.sun_angle = 1.;
    scene.energy = 5.68;
    scene.soft_highlights = true;
    scene.vignette = 0.38;
    let mut sky = Environment::new(presets::coast());
    sky.strength = 0.56;
    sky.rotation = 58.;
    scene.environment = Some(sky);
    Ok(scene)
}
