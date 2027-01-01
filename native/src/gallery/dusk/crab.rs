use super::*;

const FPS: u32 = 30;
const FRAMES: u32 = FPS * 5;
const STRIDES: f32 = 6.;
const CONTACT: f32 = 0.56;
const UPPER: f32 = 0.76;
const LOWER: f32 = 0.98;
const SOLE: f32 = 0.085;

fn body(t: f32) -> Vec3 {
    vec3(
        0.87 * (TAU * t).sin(),
        0.68 + 0.033 * (2. * STRIDES * TAU * t).cos(),
        0.,
    )
}
fn pose(position: Vec3, radians: f32) -> Transform {
    Transform {
        position,
        rotation: Vec3::Z * radians.to_degrees(),
        ..Default::default()
    }
}
fn animate(o: &mut Object, sample: impl Fn(f32) -> Transform) {
    for i in 0..=FRAMES {
        o.keys.insert(i + 1, sample(i as f32 / FRAMES as f32));
    }
    o.transform = o.keys[&1];
}

#[derive(Clone, Copy)]
struct Leg {
    side: f32,
    row: u32,
}
impl Leg {
    fn label(self) -> String {
        let bank = if self.side < 0. { "Port" } else { "Starboard" };
        format!("{bank} {}", self.row + 1)
    }
    fn base(self) -> Vec3 {
        vec3(0.505 * self.side, 0., (self.row as f32 - 1.5) * 0.294)
    }
    fn stride(self, t: f32) -> Vec3 {
        // Alternate the four supporting legs. Plant at the world position of
        // each stance midpoint, then lift and ease between successive prints.
        let shift = if self.row.is_multiple_of(2) == (self.side > 0.) {
            0.5
        } else {
            0.
        };
        let clock = t * STRIDES + shift;
        let center = (clock.floor() - shift + 0.5 * CONTACT) / STRIDES;
        let phase = clock.fract();
        let u = ((phase - CONTACT) / (1. - CONTACT)).clamp(0., 1.);
        let ease = u.powi(3) * (10. - 15. * u + 6. * u * u);
        let x = body(center).lerp(body(center + STRIDES.recip()), ease).x;
        let reach = 1.59 - 0.16 * self.base().z.abs();
        vec3(
            x + self.side * reach,
            SOLE + 0.184 * (4. * u * (1. - u)).powi(3),
            self.base().z,
        )
    }
    fn chain(self, t: f32) -> [Transform; 3] {
        let a = body(t) + self.base();
        let c = self.stride(t);
        let d = c - a;
        let length = d.length();
        // The outward-bending solution of two intersecting circles.
        let along = (UPPER * UPPER - LOWER * LOWER + length * length) / (2. * length);
        let normal = vec3(-d.y, d.x, 0.) * self.side / length;
        let b = a + d * (along / length) + normal * (UPPER * UPPER - along * along).sqrt();
        let angle = |v: Vec3| self.side * v.y.atan2(self.side * v.x);
        [pose(a, angle(b - a)), pose(b, angle(c - b)), pose(c, 0.)]
    }

    fn build(self, s: &mut Scene) {
        let name = self.label();
        let dir = Vec3::X * self.side;
        for (joint, length) in [UPPER, LOWER].into_iter().enumerate() {
            let mut shaft = Mesh::default();
            let mut trim = Mesh::default();
            let to = length * dir;
            let outer = joint == 0;
            let w = if outer { 0.077 } else { 0.053 };
            tube(&mut shaft, Vec3::ZERO, to, w, 18);
            tube(&mut trim, to * 0.18, to * 0.35, 1.17 * w, 18);
            tube(&mut trim, to * 0.71, to * 0.76, 1.17 * w, 18);
            tube(&mut shaft, -Vec3::Z * 0.087, Vec3::Z * 0.087, 0.11, 22);
            for z in [-1., 1.] {
                tube(
                    &mut trim,
                    Vec3::Z * 0.086 * z,
                    Vec3::Z * 0.098 * z,
                    0.069,
                    18,
                );
                ring(&mut trim, Vec3::Z * 0.086 * z, Vec3::Z, 0.096, 0.009, 20);
            }
            let tag = if outer { "arm" } else { "piston" };
            let enamel = if outer {
                finish(0xd74324, 0.3, 0.24)
            } else {
                finish(0x3d5059, 0.34, 0.72)
            };
            let o = add(s, &format!("{name} {tag}"), shaft, enamel, true);
            animate(o, |t| self.chain(t)[joint]);
            let o = add(
                s,
                &format!("{name} {tag} fittings"),
                trim,
                finish(0xebb46d, 0.28, 0.69),
                true,
            );
            animate(o, |t| self.chain(t)[joint]);
        }
        let mut foot = Mesh::default();
        spindle(
            &mut foot,
            Vec3::ZERO,
            Vec3::Y,
            &[
                (0., -SOLE),
                (0.112, -SOLE),
                (0.119, -0.063),
                (0.116, -0.04),
                (0.091, 0.006),
                (0.058, 0.05),
                (0., 0.068),
            ],
            18,
        );
        let o = add(
            s,
            &format!("{name} shoe"),
            foot,
            finish(0x182932, 0.58, 0.21),
            true,
        );
        animate(o, |t| self.chain(t)[2]);
    }
}

fn shell(s: &mut Scene) {
    let mut red = Mesh::default();
    let mut brass = Mesh::default();
    let mut dark = Mesh::default();
    let mut eyes = Mesh::default();
    let mut enamel = Mesh::default();
    oval(
        &mut red,
        vec3(0., 0.19, 0.),
        vec3(0.79, 0.396, 0.72),
        Quat::IDENTITY,
        52,
    );
    oval(
        &mut dark,
        Vec3::ZERO,
        vec3(0.643, 0.23, 0.63),
        Quat::IDENTITY,
        40,
    );
    for i in 0..32 {
        let (sa, ca) = (i as f32 * TAU / 32.).sin_cos();
        oval(
            &mut brass,
            vec3(0.777 * ca, 0.145, 0.714 * sa),
            Vec3::splat(0.024),
            Quat::IDENTITY,
            10,
        );
    }
    for side in [-1., 1.] {
        let a = vec3(0.30 * side, 0.43, 0.23);
        let b = vec3(0.38 * side, 0.78, 0.28);
        tube(&mut dark, a, b, 0.052, 18);
        tube(&mut brass, a, a.lerp(b, 0.51), 0.074, 18);
        oval(&mut red, b, Vec3::splat(0.188), Quat::IDENTITY, 28);
        ring(&mut brass, b + Vec3::Z * 0.139, Vec3::Z, 0.132, 0.024, 32);
        oval(
            &mut dark,
            b + Vec3::Z * 0.131,
            vec3(0.131, 0.131, 0.088),
            Quat::IDENTITY,
            24,
        );
        oval(
            &mut eyes,
            b + vec3(-0.012, 0.011, 0.208),
            vec3(0.048, 0.048, 0.021),
            Quat::IDENTITY,
            16,
        );
        let base = vec3(side * 0.40, 0.093, 0.445);
        let pivot = vec3(side * 0.91, 0.19, 0.86);
        tube(&mut dark, base, pivot, 0.088, 20);
        tube(
            &mut brass,
            base.lerp(pivot, 0.35),
            base.lerp(pivot, 0.7),
            0.115,
            22,
        );
        oval(&mut red, pivot, vec3(0.17, 0.17, 0.138), Quat::IDENTITY, 24);
        tube(&mut brass, pivot, pivot + Vec3::Z * 0.156, 0.073, 18);
        for jaw in [-1., 1.] {
            let mut pincer = Mesh::default();
            // Flared crescent claws with a narrowing, upturned tip.
            for i in 0..=16 {
                let u = i as f32 / 16.;
                let center = vec3(side * u * 0.464, jaw * (0.036 + 0.099 * (PI * u).sin()), 0.);
                let radius = 0.014 + 0.113 * (1. - u) * (0.65 + 0.73 * (PI * u).sin());
                for j in 0..12 {
                    let (sn, cs) = (TAU * j as f32 / 12.).sin_cos();
                    pincer
                        .positions
                        .push(center + vec3(0., sn * radius, cs * radius));
                }
                if i > 0 {
                    for j in 0..12 {
                        let a = (i - 1) * 12 + j;
                        let b = (i - 1) * 12 + (j + 1) % 12;
                        face(&mut pincer, a, b, b + 12, a + 12);
                    }
                }
            }
            let bank = if side < 0. { "Port" } else { "Starboard" };
            let tip = if jaw < 0. { "lower" } else { "upper" };
            let o = add(
                s,
                &format!("{bank} {tip} claw"),
                pincer,
                finish(0xf4572a, 0.31, 0.16),
                true,
            );
            animate(o, |t| {
                let open = (0.5 + 0.5 * (TAU * 2. * t + 1.27 * side).cos()).powi(3);
                pose(body(t) + pivot, side * (0.23 + jaw * (0.015 + 0.44 * open)))
            });
        }
    }
    for i in -3..=3 {
        let x = i as f32 * 0.07;
        let z = 0.722 - 0.63 * x * x;
        tube(
            &mut dark,
            vec3(x, 0.156, z),
            vec3(x, 0.282 - x * x, z),
            0.016,
            10,
        );
    }
    spindle(
        &mut brass,
        vec3(0., 0.524, -0.152),
        Vec3::Y,
        &[
            (0., 0.),
            (0.188, 0.),
            (0.188, 0.071),
            (0.176, 0.084),
            (0., 0.084),
        ],
        36,
    );
    tube(
        &mut enamel,
        vec3(0., 0.607, -0.152),
        vec3(0., 0.615, -0.152),
        0.148,
        32,
    );
    for (name, m, mat) in [
        ("Vermilion shell", red, finish(0xe23c22, 0.27, 0.18)),
        ("Brass sockets", brass, finish(0xffca77, 0.27, 0.71)),
        ("Undercarriage", dark, finish(0x1b3038, 0.38, 0.48)),
        ("Service cap", enamel, finish(0x7cc5c0, 0.3, 0.25)),
        (
            "Optics",
            eyes,
            Material {
                emission: 1.1,
                ..finish(0x9af6ed, 0.2, 0.02)
            },
        ),
    ] {
        animate(add(s, name, m, mat, true), |t| pose(body(t), 0.));
    }
}

fn bench(s: &mut Scene) {
    let mut slats = Mesh::default();
    let mut screws = Mesh::default();
    let mut wall = Mesh::default();
    let mut stripe = Mesh::default();
    for j in -9..10 {
        let z = j as f32 * 0.56;
        block(&mut slats, vec3(0., -0.091, z), vec3(18., 0.182, 0.554));
        if j % 3 == 0 {
            for i in -10..11 {
                let a = vec3(i as f32 * 0.64, -0.01, z + 0.238);
                tube(&mut screws, a, a + Vec3::Y * 0.012, 0.021, 10);
            }
        }
    }
    for z in [-1.38, 1.32] {
        for i in -37..38 {
            let x = i as f32 * 0.18;
            let h = if i % 5 == 0 { 0.109 } else { 0.05 };
            block(&mut stripe, vec3(x, 0.001, z), vec3(0.017, 0.002, h));
        }
    }
    block(&mut wall, vec3(0., 1.53, -3.7), vec3(24., 4.1, 0.29));
    for i in -6..=6 {
        let x = i as f32 * 1.06;
        block(&mut wall, vec3(x, 1.4, -3.44), vec3(0.928, 2.59, 0.12));
        for j in 0..5 {
            block(
                &mut screws,
                vec3(x, 0.253 + j as f32 * 0.126, -3.361),
                vec3(0.52, 0.024, 0.03),
            );
        }
    }
    add(
        s,
        "Deck",
        slats,
        Material {
            pattern: 4,
            frequency: 1.8,
            contrast: 0.24,
            ..finish(0x47646f, 0.61, 0.2)
        },
        false,
    );
    add(
        s,
        "Recessed brass",
        screws,
        finish(0xb79363, 0.45, 0.46),
        false,
    );
    add(s, "Gauge", stripe, finish(0xe9ce95, 0.52, 0.08), false);
    add(s, "Bulkhead", wall, finish(0x23404b, 0.68, 0.29), false);
}

pub fn scuttle() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.loop_exposure = true;
    s.shutter = 120;
    s.end = FRAMES;
    s.fps = FPS;
    s.soft_highlights = true;
    s.camera_curve = crate::scene::Interpolation::Linear;
    for i in 0..=FRAMES {
        let phase = TAU * i as f32 / FRAMES as f32;
        s.camera_keys.insert(
            i + 1,
            Camera {
                target: vec3(0.54 * phase.sin(), 0.826, 0.12),
                yaw: 0.072 + 0.183 * (phase + 0.4).sin(),
                pitch: 0.336 + 0.068 * phase.cos(),
                distance: 7.74 + 0.26 * (phase + 0.43).cos(),
                fov: 24.5,
            },
        );
    }
    s.camera = s.camera_keys[&1];
    s.sun = vec3(-0.46, 0.78, 0.58).normalize();
    s.energy = 3.42;
    s.ambient = 0.32;
    s.focus = 7.5;
    s.aperture = 0.064;
    s.vignette = 0.20;
    s.lights = vec![
        light(vec3(-2.1, 3.1, 2.1), vec3(1., 0.75, 0.52), 156., 0.61),
        light(vec3(2., 2.6, -2.3), vec3(0.36, 0.80, 1.), 246., 0.49),
        light(vec3(1., 1.6, 3.1), vec3(0.88, 0.93, 1.), 64., 0.5),
    ];
    bench(&mut s);
    shell(&mut s);
    for side in [-1., 1.] {
        for row in 0..4 {
            Leg { side, row }.build(&mut s);
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_stance_feet_hold_without_sliding_and_links_stay_pinned() {
        let s = scuttle();
        let report = crate::motion_check::check(&s, true).unwrap();
        assert!(report.passed(), "{}", report.text());
        let mut support = [0; FRAMES as usize];
        for side in [-1., 1.] {
            for row in 0..4 {
                let leg = Leg { side, row };
                let find = |name: &str| {
                    s.objects
                        .iter()
                        .find(|o| o.name == format!("{} {name}", leg.label()))
                        .unwrap()
                };
                let arm = find("arm");
                let piston = find("piston");
                let shoe = find("shoe");
                let mut held = 0;
                for i in 1..=FRAMES {
                    let a = arm.at(i).matrix().transform_point3(Vec3::X * side * UPPER);
                    let b = piston
                        .at(i)
                        .matrix()
                        .transform_point3(Vec3::X * side * LOWER);
                    let toe = shoe.at(i).position;
                    assert!(a.distance(piston.at(i).position) < 1e-5);
                    assert!(b.distance(toe) < 1e-5);
                    assert!(toe.y >= SOLE - 1e-6);
                    if (toe.y - SOLE).abs() < 1e-6 {
                        support[i as usize - 1] += 1;
                        let next = shoe.at(i % FRAMES + 1).position;
                        if (next.y - SOLE).abs() < 1e-6 {
                            assert!(next.distance(toe) < 1e-5);
                            held += 1;
                        }
                    }
                }
                assert!(held >= FRAMES / 2 - 6);
            }
        }
        assert!(support.into_iter().all(|n| n >= 4));
    }
}
