//! Keepsake. A turned maple stacker with a bird finial and a matching top.
use crate::{
    editor::{Editor, MeshOperation},
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene},
};
use glam::{Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, PI};

const AXIS: Vec3 = vec3(-0.84, 0., 0.);
const FOOT: f32 = 0.32;
const PITCH: f32 = 0.406;
const BORE: f32 = 0.188;
const PEG: f32 = 0.15;
const PAINT: [u32; 6] = [0x164363, 0x087c82, 0x79bfac, 0xffc34b, 0xf37942, 0xc03935];

fn enamel(rgb: u32) -> Material {
    let channel = |bit: u32| (((rgb >> bit) & 255) as f32 / 255.).powf(2.2);
    Material {
        color: vec3(channel(16), channel(8), channel(0)),
        roughness: 0.31,
        ..Default::default()
    }
}

fn maple() -> Material {
    Material {
        pattern: 1,
        frequency: 2.2,
        contrast: 0.47,
        roughness: 0.44,
        ..enamel(0xe5b279)
    }
}

fn brass() -> Material {
    Material {
        metallic: 0.84,
        roughness: 0.24,
        ..enamel(0xffc074)
    }
}

fn add(scene: &mut Scene, name: &str, mesh: Mesh, at: Vec3, finish: Material) {
    let mut o = Object::new(name, mesh, true);
    o.transform.position = at;
    o.material = finish;
    scene.objects.push(o);
}

fn turned(points: &[(f32, f32)]) -> Mesh {
    Mesh::revolve(points, 96, false)
}

fn stack() -> Result<Scene, String> {
    let mut scene = Scene::empty();
    for (index, color) in PAINT.into_iter().enumerate() {
        let i = index as f32;
        let r = 1.25 - 0.151 * i;
        // A short bearing face on either side separates the round shoulders.
        // The half-millimetre relief avoids coincident faces at the joint.
        let mut profile = vec![(BORE, 0.04), (0.196, 0.013), (0.214, 0.0005)];
        for j in 0..=20 {
            let (s, c) = (PI * (j as f32 / 20. - 0.5)).sin_cos();
            profile.push((r - 0.18 + 0.18 * c, PITCH * 0.5 + 0.2025 * s));
        }
        profile.extend([
            (0.214, PITCH - 0.0005),
            (0.196, PITCH - 0.013),
            (BORE, PITCH - 0.04),
        ]);
        let mut mesh = Mesh::revolve(&profile, 96, true);
        // Allow a little play between the peg and each independent bore.
        let (z, x) = (i * 2.4).sin_cos();
        for p in &mut mesh.positions {
            *p += vec3(0.022 * x, FOOT + i * PITCH, 0.022 * z);
        }
        add(
            &mut scene,
            if index == 0 { "Rings" } else { "Lacquer" },
            mesh,
            AXIS,
            enamel(color),
        );
    }
    let mut editor = Editor::new(scene);
    editor.state.select_visible(0..PAINT.len());
    editor.assemble_mesh(MeshOperation::Join)?;
    Ok(editor.state.scene)
}

fn pedestal(scene: &mut Scene) {
    add(
        scene,
        "Maple foot",
        turned(&[
            (0., 0.02),
            (1.05, 0.02),
            (1.09, 0.),
            (1.25, 0.),
            (1.28, 0.016),
            (1.31, 0.055),
            (1.315, 0.09),
            (1.315, 0.105),
            (1.3, 0.112),
            (1.3, 0.151),
            (1.315, 0.158),
            (1.315, 0.19),
            (1.304, 0.232),
            (1.28, 0.27),
            (1.24, 0.299),
            (1.183, FOOT),
            (1.1, FOOT),
            (0., FOOT),
        ]),
        AXIS,
        maple(),
    );
    add(
        scene,
        "Brass inlay",
        Mesh::revolve(
            &[
                (1.302, 0.112),
                (1.312, 0.112),
                (1.314, 0.116),
                (1.314, 0.147),
                (1.312, 0.151),
                (1.302, 0.151),
            ],
            96,
            true,
        ),
        AXIS,
        brass(),
    );
    add(
        scene,
        "Spindle",
        turned(&[
            (0., FOOT),
            (PEG, FOOT),
            (PEG, 2.8),
            (0.14, 2.82),
            (0., 2.82),
        ]),
        AXIS,
        maple(),
    );
    add(
        scene,
        "Finial collar",
        turned(&[
            (0., 2.82),
            (0.172, 2.82),
            (0.194, 2.831),
            (0.198, 2.852),
            (0.184, 2.873),
            (0., 2.873),
        ]),
        AXIS,
        brass(),
    );
}

fn bird(scene: &mut Scene) {
    let center = AXIS + Vec3::Y * 3.17;
    let facing = 0.59_f32;
    let front = |angle: f32| vec3(angle.sin(), 0., angle.cos());
    let start = (-0.297_f32 / 0.35).asin();
    let mut head = vec![(0., -0.297)];
    for i in 0..32 {
        let (y, r) = (start + (FRAC_PI_2 - start) * i as f32 / 32.).sin_cos();
        head.push((0.35 * r, 0.35 * y));
    }
    head.push((0., 0.35));
    add(scene, "Bird finial", turned(&head), center, maple());
    for (name, angle) in [("Left eye", facing - 0.61), ("Right eye", facing + 0.61)] {
        let mut eye = Mesh::sphere();
        for p in &mut eye.positions {
            *p *= 0.042;
        }
        add(
            scene,
            name,
            eye,
            center + front(angle) * 0.333 + Vec3::Y * 0.067,
            enamel(0x231519),
        );
    }
    let mut beak = turned(&[
        (0., 0.32),
        (0.093, 0.32),
        (0.096, 0.35),
        (0.086, 0.37),
        (0.018, 0.524),
        (0., 0.532),
    ]);
    for p in &mut beak.positions {
        *p = front(facing) * p.y + front(facing + FRAC_PI_2) * p.x - Vec3::Y * (p.z + 0.025);
    }
    add(scene, "Bill", beak, center, brass());
}

fn spinner(scene: &mut Scene) {
    let at = vec3(1.56, 0., 0.53);
    add(
        scene,
        "Spinning top · point",
        turned(&[
            (0., 0.),
            (0.028, 0.007),
            (0.049, 0.027),
            (0.086, 0.133),
            (0., 0.133),
        ]),
        at,
        brass(),
    );
    add(
        scene,
        "Spinning top · skirt",
        turned(&[
            (0., 0.133),
            (0.087, 0.133),
            (0.165, 0.204),
            (0.526, 0.423),
            (0.661, 0.509),
            (0.728, 0.568),
            (0.758, 0.613),
            (0.768, 0.657),
            (0., 0.657),
        ]),
        at,
        enamel(0x0e696e),
    );
    add(
        scene,
        "Spinning top · band",
        turned(&[
            (0., 0.657),
            (0.768, 0.657),
            (0.77, 0.677),
            (0.762, 0.721),
            (0., 0.721),
        ]),
        at,
        enamel(0xffc34b),
    );
    add(
        scene,
        "Spinning top · crown",
        turned(&[
            (0., 0.721),
            (0.762, 0.721),
            (0.736, 0.756),
            (0.68, 0.790),
            (0.59, 0.817),
            (0.27, 0.861),
            (0.19, 0.867),
            (0., 0.867),
        ]),
        at,
        enamel(0xd9483e),
    );
    add(
        scene,
        "Spinning top · handle",
        turned(&[
            (0., 0.867),
            (0.165, 0.867),
            (0.158, 0.892),
            (0.124, 0.914),
            (0.096, 0.947),
            (0.085, 1.05),
            (0.093, 1.19),
            (0.136, 1.306),
            (0.14, 1.352),
            (0.128, 1.39),
            (0.087, 1.413),
            (0., 1.418),
        ]),
        at,
        maple(),
    );
}

pub(super) fn keepsake() -> Result<Scene, String> {
    let mut scene = stack()?;
    pedestal(&mut scene);
    bird(&mut scene);
    spinner(&mut scene);
    let mut sweep = Mesh::default();
    for i in -1..=33 {
        let (y, z) = match i {
            -1 => (0., 12.),
            33 => (12., -4.),
            _ => {
                let (s, c) = (FRAC_PI_2 * i as f32 / 32.).sin_cos();
                (2. * (1. - c), -2. * (1. + s))
            }
        };
        let v = sweep.positions.len() as u32;
        sweep.positions.extend([vec3(-12., y, z), vec3(12., y, z)]);
        if v > 0 {
            sweep
                .triangles
                .extend([[v - 2, v - 1, v], [v, v - 1, v + 1]]);
        }
    }
    add(
        &mut scene,
        "Studio sweep",
        sweep,
        Vec3::ZERO,
        Material {
            roughness: 0.84,
            ..enamel(0xd9ceba)
        },
    );
    scene.grid = false;
    scene.camera = Camera {
        target: vec3(0., 1.61, 0.02),
        yaw: 0.1,
        pitch: 0.28,
        distance: 10.9,
        fov: 24.,
    };
    scene.soft_highlights = true;
    scene.export_samples = 8;
    scene.vignette = 0.36;
    scene.sun = vec3(-0.94, 1.26, 0.58).normalize();
    scene.energy = 2.97;
    let mut studio = Environment::new(presets::studio());
    studio.strength = 0.95;
    studio.rotation = 37.;
    scene.environment = Some(studio);
    scene.validate()?;
    Ok(scene)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_six_lacquer_colors_and_rejoin_without_moving_the_spindle_origin() {
        let mut editor = Editor::new(keepsake().unwrap());
        let original = editor.state.scene.objects[0].clone();
        let count = editor.state.scene.objects.len();
        assert_eq!(original.name, "Rings");
        assert_eq!(original.transform.position, AXIS);
        editor.assemble_mesh(MeshOperation::LooseParts).unwrap();
        let pieces = editor.state.selection();
        assert_eq!(pieces.len(), PAINT.len());
        assert_eq!(editor.state.scene.objects.len(), count + PAINT.len() - 1);
        for (i, index) in pieces.into_iter().enumerate() {
            let part = &editor.state.scene.objects[index];
            assert_eq!(part.transform, original.transform);
            let color = enamel(PAINT[i]).color.extend(1.);
            assert!(
                part.vertex_colors
                    .as_ref()
                    .unwrap()
                    .iter()
                    .all(|&c| c == color)
            );
            for p in &part.mesh.positions {
                let radius = p.x.hypot(p.z);
                assert!(radius > PEG && radius < 1.3);
                let height = p.y - FOOT - PITCH * i as f32;
                assert!((0.0..PITCH).contains(&height));
            }
        }
        editor.assemble_mesh(MeshOperation::Join).unwrap();
        let joined = &editor.state.scene.objects[0];
        assert_eq!(editor.state.scene.objects.len(), count);
        assert_eq!(joined.name, original.name);
        assert_eq!(joined.transform, original.transform);
        assert_eq!(joined.bounds(), original.bounds());
        assert_eq!(joined.mesh.triangles.len(), original.mesh.triangles.len());
        editor.state.scene.validate().unwrap();
    }

    #[test]
    fn toy_silhouettes_remain_in_the_gallery_frame() {
        let scene = keepsake().unwrap();
        let camera = scene.camera.view_projection(1.6);
        let mut triangles = 0;
        for o in &scene.objects {
            triangles += o.mesh.triangles.len();
            if o.name == "Studio sweep" {
                continue;
            }
            let matrix = camera * o.matrix();
            for &p in &o.mesh.positions {
                let q = matrix.project_point3(p);
                assert!(q.x.abs() < 0.98 && q.y.abs() < 0.98, "{} at {q}", o.name);
            }
        }
        assert!(triangles < 100_000);
        assert!(serde_json::to_vec(&scene).unwrap().len() < 24 * 1024 * 1024);
    }
}
