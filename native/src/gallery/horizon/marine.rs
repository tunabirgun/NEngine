//! A silent five-second dolly around a three-throw marine engine. The wheel
//! completes one turn as the camera reaches its nearest point at 2.5 s,
//! then a second turn on the way back to the opening view.
use super::*;
use crate::scene::{Interpolation, Transform};

const FPS: u32 = 30;
const FRAMES: u32 = 5 * FPS;
const CRANK: f32 = 0.59;
const LINK: f32 = 1.86;
const SHAFT: f32 = 1.66;

fn green() -> Material {
    finish(vec3(0.025, 0.223, 0.158), 0.32, 0.16)
}
fn brass() -> Material {
    finish(vec3(0.91, 0.486, 0.127), 0.28, 0.73)
}
fn iron() -> Material {
    finish(vec3(0.034, 0.042, 0.047), 0.38, 0.4)
}
fn steel() -> Material {
    Material {
        pattern: 4,
        frequency: 1.3,
        contrast: 0.42,
        ..finish(vec3(0.6, 0.66, 0.7), 0.26, 0.74)
    }
}

fn motion(o: &mut Object, pose: impl Fn(f32) -> Transform) {
    o.transform = pose(0.);
    for f in 0..FRAMES {
        o.keys.insert(f + 1, pose(f as f32 / FRAMES as f32));
    }
}

fn turned(p: Vec3, x: f32) -> Transform {
    Transform {
        position: p,
        rotation: Vec3::X * x.to_degrees(),
        ..Default::default()
    }
}

fn axle(m: &mut Mesh, p: Vec3, width: f32, r: f32) {
    let d = Vec3::X * (width * 0.5);
    rod(m, p - d, p + d, r, 36);
}

fn flywheel(s: &mut Scene) {
    let mut cast = Mesh::default();
    let mut rim = Mesh::default();
    let mut trim = Mesh::default();
    let profile = [
        (1.20, -0.18),
        (1.43, -0.18),
        (1.47, -0.14),
        (1.47, 0.14),
        (1.43, 0.18),
        (1.20, 0.18),
    ];
    place(
        &mut cast,
        Mesh::revolve(&profile, 96, true),
        Vec3::ZERO,
        Quat::from_rotation_z(-PI * 0.5),
        Vec3::ONE,
    );
    axle(&mut cast, Vec3::ZERO, 0.49, 0.32);
    axle(&mut trim, Vec3::ZERO, 0.54, 0.215);
    axle(&mut rim, Vec3::ZERO, 0.57, 0.156);
    for side in [-1., 1.] {
        let p = Vec3::X * side * 0.179;
        hoop(&mut trim, p, Vec3::X, 1.29, 0.017, 96);
        hoop(&mut rim, p, Vec3::X, 1.423, 0.027, 96);
    }
    for j in 0..8 {
        let q = Quat::from_rotation_x(TAU * j as f32 / 8.);
        let d = q * Vec3::Y;
        place(
            &mut cast,
            Mesh::cube(),
            d * 0.76,
            q,
            vec3(0.108, 0.49, 0.083),
        );
        place(
            &mut trim,
            Mesh::cube(),
            d * 0.75 + Vec3::X * 0.106,
            q,
            vec3(0.009, 0.405, 0.015),
        );
        axle(&mut rim, vec3(0.186, 0., 0.) + d * 1.354, 0.043, 0.034);
    }
    for (name, m, mat) in [
        ("Flywheel", cast, green()),
        ("Machined rim", rim, steel()),
        ("Wheel inlay", trim, brass()),
    ] {
        motion(add(s, name, m, mat, false), |t| {
            turned(vec3(3.65, SHAFT, 0.), 2. * TAU * t)
        });
    }
}

#[derive(Clone, Copy)]
struct Throw {
    x: f32,
    phase: f32,
}

impl Throw {
    fn shaft(self, t: f32) -> Transform {
        turned(vec3(self.x, SHAFT, 0.), self.phase + 2. * TAU * t)
    }
    // Solve the slider triangle for the upper branch so the guide stays
    // vertical and the wrist pin always lies one rod length from the crank.
    fn link(self, t: f32) -> Transform {
        let angle = self.phase + 2. * TAU * t;
        let (sin, cos) = angle.sin_cos();
        let p = vec3(self.x, SHAFT + CRANK * cos, CRANK * sin);
        turned(p, (-p.z / LINK).asin())
    }
    fn slider(self, t: f32) -> Transform {
        let p = self.link(t).position;
        turned(vec3(p.x, p.y + (LINK * LINK - p.z * p.z).sqrt(), 0.), 0.)
    }
    fn build(self, s: &mut Scene, label: &str) {
        let mut webs = Mesh::default();
        let mut journals = Mesh::default();
        let mut rod_body = Mesh::default();
        let mut bearing = Mesh::default();
        let mut slide = Mesh::default();
        for side in [-1., 1.] {
            let p = Vec3::X * 0.334 * side;
            block(&mut webs, p + Vec3::Y * 0.102, vec3(0.208, 0.98, 0.322));
            axle(&mut webs, p + Vec3::Y * CRANK, 0.208, 0.161);
            axle(&mut webs, p - Vec3::Y * 0.33, 0.208, 0.283);
            axle(&mut journals, Vec3::X * side * 0.774, 0.702, 0.146);
            let y = if side < 0. { 0. } else { LINK };
            axle(
                &mut bearing,
                Vec3::Y * y,
                0.385,
                if y == 0. { 0.245 } else { 0.19 },
            );
            axle(&mut rod_body, Vec3::Y * y, 0.404, 0.124);
        }
        axle(&mut journals, Vec3::Y * CRANK, 0.49, 0.102);
        let profile = [
            (0.158, 0.16),
            (0.158, 0.26),
            (0.12, 0.31),
            (0.078, LINK - 0.21),
            (0.123, LINK - 0.145),
            (0.123, LINK - 0.12),
        ];
        place(
            &mut rod_body,
            Mesh::revolve(&profile, 28, false),
            Vec3::ZERO,
            Quat::IDENTITY,
            Vec3::ONE,
        );
        rod(&mut slide, Vec3::Y * 0.17, Vec3::Y * 1.59, 0.092, 28);
        axle(&mut slide, Vec3::ZERO, 0.718, 0.098);
        for sign in [-1., 1.] {
            block(&mut slide, Vec3::X * sign * 0.33, vec3(0.16, 0.29, 0.34));
        }
        for (name, m, mat) in [
            ("crank webs", webs, green()),
            ("journals", journals, steel()),
        ] {
            motion(add(s, &format!("{label} {name}"), m, mat, false), |t| {
                self.shaft(t)
            });
        }
        for (name, m, mat) in [
            ("connecting rod", rod_body, steel()),
            ("rod bearings", bearing, brass()),
        ] {
            motion(add(s, &format!("{label} {name}"), m, mat, false), |t| {
                self.link(t)
            });
        }
        motion(
            add(s, &format!("{label} crosshead"), slide, steel(), false),
            |t| self.slider(t),
        );
    }
}

fn engine(s: &mut Scene) {
    let mut blockwork = Mesh::default();
    let mut fittings = Mesh::default();
    let mut pipes = Mesh::default();
    let mut guides = Mesh::default();
    let mut base = Mesh::default();
    let mut paint = Mesh::default();
    block(&mut base, vec3(-0.33, 0.18, 0.), vec3(7.44, 0.36, 2.76));
    block(
        &mut blockwork,
        vec3(-0.33, 0.474, 0.),
        vec3(7.22, 0.23, 2.58),
    );
    block(
        &mut fittings,
        vec3(-0.33, 0.396, 0.),
        vec3(7.29, 0.045, 2.62),
    );
    for x in [-3.3, -1.1, 1.1, 3.13] {
        let c = vec3(x, SHAFT, 0.);
        block(&mut blockwork, c - Vec3::Y * 0.62, vec3(0.32, 0.94, 1.68));
        axle(&mut base, c, 0.484, 0.331);
        axle(&mut fittings, c, 0.526, 0.211);
        for side in [-1., 1.] {
            let foot = vec3(x, 0.61, side * 0.92);
            let head = vec3(x, 4.574, side * 0.56);
            beam(&mut blockwork, foot, head, 0.165);
            block(&mut blockwork, foot, vec3(0.336, 0.28, 0.408));
            for p in [foot + Vec3::Y * 0.14, head - Vec3::Y * 0.16] {
                block(&mut fittings, p, vec3(0.22, 0.09, 0.29));
            }
        }
    }
    block(
        &mut blockwork,
        vec3(-0.21, 4.58, 0.),
        vec3(7.05, 0.21, 1.69),
    );
    block(
        &mut fittings,
        vec3(-0.21, 4.534, 0.),
        vec3(7.12, 0.055, 1.72),
    );
    for (i, label) in ["Low", "Intermediate", "High"].iter().enumerate() {
        let x = (i as f32 - 1.) * 2.2;
        let c = vec3(x, 0., 0.);
        let r = 0.872 - i as f32 * 0.159;
        let cylinder = |m: &mut Mesh, y: f32, h: f32, r: f32| {
            rod(m, c + Vec3::Y * y, c + Vec3::Y * (y + h), r, 56)
        };
        cylinder(&mut fittings, 4.30, 0.19, 0.204);
        cylinder(&mut base, 4.67, 1.075, r);
        for y in [4.68, 5.67] {
            cylinder(&mut blockwork, y, 0.119, r + 0.102);
            cylinder(&mut fittings, y + 0.023, 0.045, r + 0.121);
        }
        for j in 0..28 {
            let (sin, cos) = (TAU * j as f32 / 28.).sin_cos();
            let v = vec3(sin, 0., cos);
            let p = c + v * r;
            rod(
                &mut blockwork,
                p + Vec3::Y * 4.771,
                p + Vec3::Y * 5.70,
                0.047,
                8,
            );
            let pin = p + v * 0.047 + Vec3::Y * 5.788;
            rod(&mut guides, pin, pin + Vec3::Y * 0.06, 0.029, 6);
        }
        cylinder(&mut fittings, 5.763, 0.128, 0.29);
        cylinder(&mut pipes, 5.86, 0.412, 0.155);
        for side in [-1., 1.] {
            let p = c + Vec3::X * (side * 0.455);
            block(&mut guides, p + Vec3::Y * 3.55, vec3(0.085, 1.743, 0.35));
            block(&mut blockwork, p + Vec3::Y * 4.31, vec3(0.164, 0.31, 0.42));
        }
        let valve = c + vec3(0., 5.212, r + 0.28);
        rod(&mut pipes, valve - Vec3::Z * 0.33, valve, 0.118, 24);
        hoop(&mut paint, valve, Vec3::Z, 0.244, 0.031, 32);
        for j in 0..5 {
            let d = Quat::from_rotation_z(TAU * j as f32 / 5.) * Vec3::X;
            rod(&mut paint, valve, valve + d * 0.248, 0.019, 8);
        }
        rod(&mut fittings, valve, valve + Vec3::Z * 0.026, 0.06, 6);
        Throw {
            x,
            phase: i as f32 * TAU / 3.,
        }
        .build(s, label);
    }
    axle(&mut pipes, vec3(-0.63, 6.24, 0.), 6.39, 0.193);
    for x in [-3.72, -2.51, -1.89, -0.31, 0.31, 1.89, 2.51] {
        axle(&mut fittings, vec3(x, 6.24, 0.), 0.078, 0.256);
    }
    let pipe = vec3(-3.81, 6.24, 0.);
    rod(&mut pipes, pipe, pipe - Vec3::Y * 5.59, 0.193, 28);
    oval(&mut pipes, pipe, Vec3::splat(0.203), 20);
    for y in [1.1, 3.16, 5.892] {
        let c = vec3(-3.81, y, 0.);
        rod(&mut fittings, c, c + Vec3::Y * 0.113, 0.241, 24);
    }
    axle(&mut guides, vec3(3.46, SHAFT, 0.), 0.43, 0.14);
    for (name, m, mat) in [
        ("Bed and cylinder jackets", base, iron()),
        ("Mint enamel", blockwork, green()),
        ("Slide rails and fittings", guides, steel()),
        (
            "Steam supply",
            pipes,
            finish(vec3(0.776, 0.237, 0.069), 0.29, 0.63),
        ),
        ("Brass flanges", fittings, brass()),
        (
            "Valve handwheels",
            paint,
            finish(vec3(0.74, 0.024, 0.009), 0.3, 0.16),
        ),
    ] {
        add(s, name, m, mat, false);
    }
    flywheel(s);
}

fn room(s: &mut Scene) {
    let mut walls = Mesh::default();
    let mut beams = Mesh::default();
    let mut glass = Mesh::default();
    let mut lamps = Mesh::default();
    block(&mut walls, vec3(0., -0.132, 0.), vec3(45., 0.26, 40.));
    block(&mut walls, vec3(0., 5., -6.3), vec3(41., 12., 0.25));
    block(&mut walls, vec3(-10., 5., 1.), vec3(0.26, 12., 18.));
    for j in -5..=3 {
        let c = vec3(j as f32 * 3., 4.5, -6.09);
        block(&mut glass, c, vec3(2.54, 5., 0.06));
        for k in -3..=3 {
            block(
                &mut beams,
                c + vec3(0., k as f32 * 0.79, 0.07),
                vec3(2.6, 0.06, 0.09),
            );
        }
        for k in -2..=2 {
            block(
                &mut beams,
                c + vec3(k as f32 * 0.625, 0., 0.07),
                vec3(0.052, 5., 0.09),
            );
        }
        let p = c + vec3(1.5, -4.5, 0.);
        block(&mut beams, p + Vec3::Y * 5., vec3(0.23, 10., 0.34));
        block(&mut beams, p + vec3(0., 0.012, 5.), vec3(0.046, 0.025, 25.));
    }
    for j in -2..=2 {
        let p = vec3(j as f32 * 3.4, 6.427, -3.2);
        rod(&mut beams, p, p + Vec3::Y * 4., 0.023, 8);
        rod(&mut beams, p, p + Vec3::Y * 0.23, 0.403, 24);
        rod(&mut lamps, p - Vec3::Y * 0.057, p, 0.336, 24);
    }
    for (name, m, mat) in [
        (
            "Engine room",
            walls,
            Material {
                pattern: 2,
                frequency: 0.65,
                contrast: 0.36,
                ..finish(vec3(0.075, 0.094, 0.108), 0.67, 0.)
            },
        ),
        ("Steelwork", beams, iron()),
        ("Clerestory", glass, lit(vec3(0.18, 0.36, 0.48), 0.76)),
        ("Pendant shades", lamps, lit(vec3(1., 0.633, 0.25), 3.)),
    ] {
        add(s, name, m, mat, false).cast_shadow = false;
    }
}

fn camera(t: f32) -> Camera {
    let (sin, cos) = (TAU * t).sin_cos();
    Camera {
        target: vec3(0.15, 2.9, 0.),
        yaw: 0.506 + 0.234 * sin,
        pitch: 0.174 - 0.084 * cos,
        distance: 15.68 + 0.44 * cos,
        fov: 31.8,
    }
}

pub fn tide() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.end = FRAMES;
    s.fps = FPS;
    s.shutter = 144;
    s.loop_exposure = true;
    s.camera_curve = Interpolation::Linear;
    s.camera = camera(0.);
    for f in 0..FRAMES {
        s.camera_keys
            .insert(f + 1, camera(f as f32 / FRAMES as f32));
    }
    s.sun = vec3(-0.81, 0.66, 0.41).normalize();
    s.energy = 3.2;
    s.ambient = 0.21;
    s.soft_highlights = true;
    s.vignette = 0.31;
    s.aperture = 0.074;
    s.focus = 15.68;
    s.bloom = 0.08;
    s.lights = vec![
        light(vec3(2.2, 5.8, 4.), vec3(1., 0.782, 0.52), 516., 0.77),
        light(vec3(-2., 4.3, -2.7), vec3(0.47, 0.78, 1.), 411., 0.54),
        light(vec3(-3.6, 2.2, 2.73), vec3(1., 0.557, 0.214), 152., 0.36),
    ];
    room(&mut s);
    engine(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rods_stay_pinned_and_camera_loops() {
        let s = tide();
        let report = crate::motion_check::check(&s, true).unwrap();
        assert!(report.passed(), "{}", report.text());
        assert!(camera(1.).eye().distance(camera(0.).eye()) < 1e-5);
        let bed = s
            .objects
            .iter()
            .find(|o| o.name == "Bed and cylinder jackets")
            .unwrap();
        for frame in 1..=FRAMES {
            let vp = s.camera_at(frame).view_projection(1.6);
            for p in &bed.mesh.positions {
                let point = vp.project_point3(*p);
                assert!(
                    point.x.abs() < 0.99 && point.y.abs() < 0.99,
                    "frame {frame}: {point}"
                );
            }
        }
        let find = |name: &str| s.objects.iter().find(|o| o.name == name).unwrap();
        for label in ["Low", "Intermediate", "High"] {
            let web = find(&format!("{label} crank webs"));
            let slider = find(&format!("{label} crosshead"));
            let rod = find(&format!("{label} connecting rod"));
            for frame in 1..=FRAMES {
                let bottom = web.at(frame).matrix().transform_point3(Vec3::Y * CRANK);
                let top = rod.at(frame).matrix().transform_point3(Vec3::Y * LINK);
                assert!(bottom.distance(rod.at(frame).position) < 1e-5);
                assert!(top.distance(slider.at(frame).position) < 1e-5);
            }
        }
    }
}
