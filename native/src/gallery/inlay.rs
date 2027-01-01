//! Inlay. A pocket compass with a champlevé dial and a floating magnetic needle.
use crate::{
    environment::{Environment, presets},
    mesh::Mesh,
    scene::{Camera, Material, Object, Scene, Texture},
    texture::FinishMap,
};
use glam::{Vec2, Vec3, vec2, vec3};
use std::f32::consts::TAU;

// One of eight kite-shaped points, folded about its polished ridge.
fn rose(angle: f32, r: f32, length: f32, waist: f32) -> Option<bool> {
    let sector = angle / (TAU / 8.);
    let (s, c) = ((sector - sector.round()) * (TAU / 8.)).sin_cos();
    let width = waist * (length - c * r);
    (r * s.abs() < width).then_some(s > 0.)
}

// Color, roughness and metallic. The cut and satin facets share the same
// gold pigment, so their contrast comes from the finish map alone.
fn dial(p: Vec2) -> ([u8; 3], u8, u8) {
    let r = p.length();
    let a = p.x.atan2(-p.y);
    let gold = [255, 202, 112];
    let enamel = [14, 42, 60];
    let bright = (gold, 46, 249);
    let satin = (gold, 156, 249);
    if [0.171, 0.210, 0.686, 0.721, 0.870, 0.970]
        .iter()
        .any(|v| (r - v).abs() < 0.006)
    {
        return bright;
    }
    if r > 0.87 {
        let tick = a * 72. / TAU;
        let major = tick.round() as i32 % 3 == 0;
        if r < 0.964
            && (tick - tick.round()).abs() < if major { 0.132 } else { 0.065 }
            && (major || r > 0.918)
        {
            return satin;
        }
        return (enamel, 90, 0);
    }
    if r > 0.721 {
        let index = a * 16. / TAU;
        let axis = index.round() as i32 % 4 == 0;
        let d = (index - index.round()).abs() * 0.31 + (r - 0.796).abs() * 0.64;
        if d < if axis { 0.04 } else { 0.015 } {
            if index.round() == 0. {
                return ([236, 69, 38], 64, 0);
            }
            return bright;
        }
        return ([22, 87, 94], 68, 0);
    }
    if let Some(side) = rose(a, r, 0.679, 0.21) {
        return if side { bright } else { satin };
    }
    if let Some(side) = rose(a + TAU / 16., r, 0.611, 0.149) {
        return ([186, 211, 208], if side { 48 } else { 167 }, 238);
    }
    let wave = (a * 24. + r * 15.).cos() + (a * 24. - r * 15.).cos();
    if wave.abs() < 0.12 && r < 0.68 {
        return ([54, 125, 130], 46, 220);
    }
    (enamel, (115. + wave * 32.) as u8, 0)
}

fn face(mesh: &Mesh) -> Texture {
    const N: u32 = 1024;
    let mut rgba = Vec::with_capacity((N * N * 4) as usize);
    let mut finish = Vec::with_capacity(rgba.capacity());
    for y in 0..N {
        for x in 0..N {
            let p = (vec2(x as f32, y as f32) + 0.5) * (2. / N as f32) - 1.;
            let ([r, g, b], roughness, metallic) = dial(p);
            rgba.extend([r, g, b, 255]);
            finish.extend([255, roughness, metallic, 255]);
        }
    }
    Texture {
        width: N,
        height: N,
        rgba,
        uv: mesh
            .positions
            .iter()
            .map(|p| vec2(p.x, p.z) / 2.16 + 0.5)
            .collect(),
        finish: Some(
            FinishMap {
                width: N,
                height: N,
                rgba: finish,
            }
            .into(),
        ),
    }
}

fn material(color: Vec3, roughness: f32, metallic: f32) -> Material {
    Material {
        color,
        roughness,
        metallic,
        ..Default::default()
    }
}

fn turned(scene: &mut Scene, name: &str, profile: &[(f32, f32)], finish: Material) {
    let closed = profile[0].0 > 0.;
    let mut part = Object::new(name, Mesh::revolve(profile, 160, closed), true);
    part.material = finish;
    scene.objects.push(part);
}

pub(super) fn inlay() -> Scene {
    let mut scene = Scene::empty();
    let gilt = material(vec3(1., 0.607, 0.225), 0.21, 0.93);
    let bronze = material(vec3(0.61, 0.294, 0.098), 0.36, 0.89);
    let ink = material(vec3(0.009, 0.022, 0.033), 0.31, 0.23);
    let ruby = material(vec3(0.86, 0.041, 0.013), 0.235, 0.22);
    let mesh = Mesh::revolve(&[(0., 0.255), (1.08, 0.255)], 192, false);
    let map = face(&mesh);
    let mut plate = Object::new("Compass rose", mesh, true);
    plate.texture = Some(map.into());
    plate.material = material(Vec3::ONE, 1., 1.);
    scene.objects.push(plate);

    turned(
        &mut scene,
        "Case",
        &[
            (0., 0.),
            (1.14, 0.),
            (1.197, 0.016),
            (1.226, 0.044),
            (1.236, 0.077),
            (1.232, 0.092),
            (1.224, 0.101),
            (1.224, 0.23),
            (1.23, 0.252),
            (1.207, 0.268),
            (1.09, 0.268),
            (1.08, 0.243),
            (0., 0.243),
        ],
        bronze,
    );
    turned(
        &mut scene,
        "Side band",
        &[
            (1.223, 0.111),
            (1.232, 0.116),
            (1.232, 0.218),
            (1.223, 0.222),
        ],
        ink,
    );
    turned(
        &mut scene,
        "Equator",
        &[(1.23, 0.152), (1.236, 0.156), (1.236, 0.179), (1.23, 0.183)],
        gilt,
    );
    turned(
        &mut scene,
        "Bezel",
        &[
            (1.063, 0.244),
            (1.226, 0.244),
            (1.24, 0.255),
            (1.242, 0.273),
            (1.233, 0.292),
            (1.193, 0.33),
            (1.176, 0.336),
            (1.166, 0.336),
            (1.16, 0.323),
            (1.117, 0.323),
            (1.107, 0.338),
            (1.09, 0.338),
            (1.067, 0.317),
            (1.063, 0.298),
        ],
        gilt,
    );
    turned(
        &mut scene,
        "Enamel rim",
        &[
            (1.114, 0.321),
            (1.163, 0.321),
            (1.159, 0.329),
            (1.116, 0.329),
        ],
        ink,
    );

    let mut neck = Mesh::revolve(
        &[
            (0., 0.),
            (0.093, 0.),
            (0.093, 0.08),
            (0.126, 0.096),
            (0.126, 0.179),
            (0.101, 0.203),
            (0., 0.203),
        ],
        64,
        false,
    );
    for p in &mut neck.positions {
        *p = vec3(p.x, p.z, -p.y);
    }
    let mut crown = Object::new("Crown", neck, true);
    crown.transform.position = vec3(0., 0.161, -1.204);
    crown.material = bronze;
    scene.objects.push(crown);
    let section: Vec<_> = (0..24)
        .map(|i| {
            let (s, c) = (TAU * i as f32 / 24.).sin_cos();
            (0.265 + 0.039 * c, 0.039 * s)
        })
        .collect();
    let mut bow = Object::new("Suspension ring", Mesh::revolve(&section, 96, true), true);
    bow.transform.position = vec3(0., 0.161, -1.633);
    bow.material = gilt;
    scene.objects.push(bow);

    for (name, sign, finish) in [
        ("North", 1., ruby),
        ("South", -1., material(vec3(0.89, 0.91, 0.85), 0.24, 0.54)),
    ] {
        let direction = vec3(-0.38, 0., -0.925) * sign;
        let side = direction.cross(Vec3::Y) * 0.079;
        let mesh = Mesh {
            positions: vec![-side, side, Vec3::Y * 0.054, direction * 0.939],
            triangles: vec![[0, 2, 3], [1, 3, 2], [0, 3, 1], [0, 1, 2]],
        };
        let mut needle = Object::new(name, mesh, false);
        needle.transform.position = Vec3::Y * 0.303;
        needle.material = finish;
        scene.objects.push(needle);
    }
    turned(
        &mut scene,
        "Pivot",
        &[
            (0., 0.255),
            (0.061, 0.255),
            (0.061, 0.35),
            (0.109, 0.35),
            (0.115, 0.364),
            (0.105, 0.384),
            (0.061, 0.39),
            (0., 0.39),
        ],
        gilt,
    );
    turned(
        &mut scene,
        "Bearing",
        &[
            (0., 0.389),
            (0.057, 0.389),
            (0.052, 0.403),
            (0.032, 0.414),
            (0., 0.417),
        ],
        ink,
    );
    let mut ground = Object::new("Slate", Mesh::plane(), false);
    ground.transform.position.y = -0.0005;
    ground.transform.scale = Vec3::splat(8.);
    ground.material = material(vec3(0.025, 0.056, 0.065), 0.81, 0.);
    scene.objects.push(ground);
    scene.grid = false;
    scene.camera = Camera {
        target: vec3(0., 0.204, -0.136),
        yaw: 0.70,
        pitch: 0.94,
        distance: 7.81,
        fov: 23.,
    };
    scene.sun = vec3(-1.15, 1.42, 0.34).normalize();
    scene.energy = 3.65;
    scene.soft_highlights = true;
    scene.vignette = 0.48;
    let mut studio = Environment::new(presets::studio());
    studio.rotation = -27.;
    studio.strength = 1.24;
    scene.environment = Some(studio);
    scene
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dial_facets_differ_in_finish_and_fit_the_camera() {
        let (left, a, metal) = dial(vec2(-0.025, -0.5));
        let (right, b, other) = dial(vec2(0.025, -0.5));
        assert_eq!(left, right);
        assert_eq!(metal, other);
        assert!(a.abs_diff(b) > 100);
        let scene = inlay();
        scene.validate().unwrap();
        let view = scene.camera.view_projection(1.6);
        for o in &scene.objects {
            if o.name == "Slate" {
                continue;
            }
            let m = view * o.matrix();
            for &p in &o.mesh.positions {
                let q = m.project_point3(p);
                assert!(q.x.abs() < 0.98 && q.y.abs() < 0.98, "{} at {q}", o.name);
            }
        }
    }
}
