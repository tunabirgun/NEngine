//! A shallow sand channel bordered by colonies on a pair of reef shelves.
use crate::{
    mesh::Mesh,
    scene::{Material, Object, Scene, Transform},
};
use glam::{Quat, Vec2, Vec3, Vec4, vec2, vec3};
use std::f32::consts::TAU;

// Cross-channel and downstream axes. Distances are in object units.
const ACROSS: Vec3 = vec3(0.87758255, 0., 0.47942555);
const AWAY: Vec3 = vec3(0.47942555, 0., -0.87758255);
const DEEP: Vec3 = vec3(0.007, 0.12, 0.22);

fn channel(x: f32, y: f32, z: f32) -> Vec3 {
    x * ACROSS + y * Vec3::Y + z * AWAY - Vec3::Z * 0.2
}

fn radial(a: f32) -> Vec3 {
    let (s, c) = a.sin_cos();
    c * ACROSS + s * AWAY
}

#[derive(Default)]
struct Colony {
    mesh: Mesh,
    colors: Vec<Vec4>,
}

impl Colony {
    fn point(&mut self, p: Vec3, color: Vec3) {
        self.mesh.positions.push(p);
        self.colors
            .push(color.clamp(Vec3::ZERO, Vec3::ONE).extend(1.));
    }

    fn lathe(&mut self, profile: &[(f32, f32)], sides: u32, shape: impl Fn(Vec3) -> (Vec3, Vec3)) {
        let m = Mesh::revolve(profile, sides, false);
        let base = self.mesh.positions.len() as u32;
        for p in m.positions {
            let (point, paint) = shape(p);
            self.point(point, paint);
        }
        self.mesh
            .triangles
            .extend(m.triangles.into_iter().map(|tri| tri.map(|i| i + base)));
    }

    fn object(self, name: &str, collection: &str) -> Object {
        let mut o = Object::new(name, self.mesh, true);
        o.vertex_colors = Some(self.colors.into());
        o.collection = format!("Reef/{collection}");
        o.material = Material {
            color: Vec3::ONE,
            roughness: 0.84,
            ..Default::default()
        };
        o
    }
}

// Warp the distances to two nearby wave foci. The narrow bright filaments
// break up where they meet, with a broader halo around the crossing.
fn caustic(p: Vec2) -> f32 {
    let p = p
        + 0.14 * vec2((p.y * 4. + p.x).sin(), (p.x * 3. - p.y).cos())
        + 0.055 * vec2((p.y * 6. - p.x * 5.).cos(), (p.x * 7. + p.y * 4.).sin());
    let mut nearest = [f32::INFINITY; 2];
    for i in -1..=1 {
        for j in -1..=1 {
            let q = p.floor() + vec2(i as f32, j as f32);
            let phase = q.dot(vec2(17.9, 8.66));
            let jitter = vec2(phase.sin(), (phase * 1.61 + 1.).cos());
            let d = (p - q - Vec2::splat(0.5) - 0.34 * jitter).length_squared();
            if d < nearest[0] {
                nearest = [d, nearest[0]];
            } else {
                nearest[1] = nearest[1].min(d);
            }
        }
    }
    let edge = (nearest[1] - nearest[0]) * 9.;
    (-edge * edge).exp() * (0.6 + 0.4 * (7. * p.x + 4. * p.y).cos())
}

fn level(x: f32, z: f32) -> f32 {
    -2.7 + 0.09 * (1.42 * x + 0.3 * z).sin()
        + 0.064 * (1.8 * z - 0.2 * x).cos()
        + 0.016 * (11. * z + 2.4 * x + (1.7 * x + z).sin()).sin()
}

fn sand() -> Object {
    let mut ground = Colony::default();
    const COLS: u32 = 154;
    const ROWS: u32 = 108;
    for j in 0..=ROWS {
        // Spend most vertices in the shallows, where individual ripples read.
        let t = j as f32 / ROWS as f32;
        let z = -2.85 + 9. * t + 16. * t * t;
        for i in 0..=COLS {
            let x = (2. * i as f32 / COLS as f32 - 1.) * (7.1 + 0.57 * z);
            let depth = ((z + 0.09 * x * x + 1.2 * (0.7 * x + z * 0.45).sin()) / 12.).clamp(0., 1.);
            let dapple = caustic(vec2(0.87 * x, 1.09 * z));
            let ripple = (11. * z + 2.4 * x + (1.7 * x + z).sin()).cos();
            let light = 0.92 + 0.05 * ripple + 0.09 * (1.3 * x - 0.6 * z).cos();
            let warm = ((1.9 - z - 0.14 * x * x) / 4.).clamp(0., 1.);
            let sand = vec3(0.105, 0.57, 0.55).lerp(vec3(0.56, 0.81, 0.62), warm);
            let color = sand * light + dapple * vec3(0.24, 0.32, 0.25);
            ground.point(channel(x, level(x, z), z), color.lerp(DEEP, depth));
            if i > 0 && j > 0 {
                let a = j * (COLS + 1) + i - 1;
                let b = a - COLS - 1;
                ground
                    .mesh
                    .triangles
                    .extend([[b, b + 1, a], [a, b + 1, a + 1]]);
            }
        }
    }
    let mut bed = ground.object("Rippled channel", "Sand");
    bed.cast_shadow = false;
    bed
}

fn outcrop(c: &mut Colony, center: Vec3, scale: f32, seed: f32) {
    for n in 0..13 {
        let f = n as f32;
        let a = seed + f * 2.4;
        let ring = (f / 12.).sqrt();
        let offset = radial(a) * ring * 1.12;
        let size = (1.1 - ring) * (0.85 + 0.14 * a.cos()) + 0.075;
        let shade = vec3(0.032, 0.18, 0.20).lerp(vec3(0.26, 0.48, 0.38), 0.5 + 0.46 * a.sin());
        c.lathe(
            &[(0., -0.7), (1., -0.14), (0.94, 0.2), (0.6, 0.49), (0., 0.6)],
            10,
            |p| {
                let grain = 0.085 * (p.x * 6. + p.z * 4. + a).sin() + 0.088 * (p.y * 8. - a).cos();
                let rock = p * vec3(1., 0.87, 0.87) * (1. + grain);
                (
                    center + scale * (offset + size * rock),
                    shade * (0.72 + p.y * 0.39 + grain),
                )
            },
        );
    }
}

fn plates(c: &mut Colony, center: Vec3, scale: f32, phase: f32, color: Vec3) {
    for i in 0..7 {
        let t = i as f32 / 7.;
        let a = phase + i as f32 * 2.4;
        let base = center + scale * (radial(a) * (0.46 - 0.29 * t) + Vec3::Y * (0.12 + 0.54 * t));
        let r = scale * (0.59 - 0.23 * t + 0.08 * (3. * a).cos());
        // The underside curls outwards, ending in a narrow pale growing edge.
        c.lathe(
            &[
                (0., -0.31),
                (0.67, -0.14),
                (1., 0.),
                (0.97, 0.068),
                (0.71, 0.01),
                (0., -0.1),
            ],
            24,
            |p| {
                let angle = p.z.atan2(p.x);
                let d = p.x.hypot(p.z);
                let rim = (5. * angle + a).sin() + 0.5 * (9. * angle - 2. * a).cos();
                let point = vec3(p.x, 0., p.z) * (1. + 0.105 * rim)
                    + Vec3::Y * (p.y + 0.091 * rim * d + 0.2 * p.z * a.cos());
                let paint = color.lerp(vec3(0.92, 0.81, 0.58), 0.66 * d.powi(14));
                (base + r * point, paint * (0.75 + 0.21 * t + 0.09 * rim))
            },
        );
    }
}

fn sponges(c: &mut Colony, base: Vec3, scale: f32, phase: f32) {
    for i in 0..7 {
        let a = phase + 2.4 * i as f32;
        let dir = radial(a);
        let spread = (i as f32).sqrt() * 0.122;
        let height = 0.74 + 0.21 * (a * 4.).sin();
        c.lathe(
            &[
                (0., 0.),
                (0.08, 0.),
                (0.118, 0.46),
                (0.124, 0.97),
                (0.102, 1.),
                (0.082, 0.97),
                (0.064, 0.68),
                (0., 0.62),
            ],
            10,
            |p| {
                let bend = dir * spread * (1. + 0.69 * p.y * p.y);
                let edge = p.y > 0.98;
                let color = if edge {
                    vec3(1., 0.75, 0.28)
                } else if p.y > 0.55 && p.x.hypot(p.z) < 0.09 {
                    vec3(0.117, 0.04, 0.042)
                } else {
                    vec3(0.78, 0.24, 0.072) * (0.49 + 0.52 * p.y)
                };
                (base + scale * (p * vec3(1., height, 1.) + bend), color)
            },
        );
    }
}

fn twig(c: &mut Colony, a: Vec3, b: Vec3, r: f32, color: Vec3) {
    let axis = b - a;
    let q = Quat::from_rotation_arc(Vec3::Y, axis.normalize());
    c.lathe(
        &[
            (0., -0.09),
            (1., 0.),
            (0.82, 0.64),
            (0.53, 0.95),
            (0., 1.04),
        ],
        5,
        |p| {
            let tint = color.lerp(vec3(0.96, 0.76, 0.56), p.y.max(0.).powi(6) * 0.69);
            (a + q * (p * vec3(r, axis.length(), r)), tint)
        },
    );
}

fn staghorn(c: &mut Colony, root: Vec3, scale: f32, phase: f32) {
    let rose = vec3(0.85, 0.174, 0.163);
    for i in 0..5 {
        let f = phase + i as f32 * 2.4;
        let dir = radial(f);
        let trunk = scale * (Vec3::Y * (0.68 + 0.23 * f.sin()) + dir * 0.39);
        twig(c, root, root + trunk, 0.051 * scale, rose * 0.58);
        for k in 0..5 {
            let a = f + 2.4 * k as f32;
            let p = root + trunk * (0.32 + 0.14 * k as f32);
            let delta = scale * (Vec3::Y * 0.28 + radial(a) * 0.21 + dir * 0.082);
            twig(c, p, p + delta, scale * 0.034, rose);
            for sign in [-1., 1.] {
                let fork = p + delta * (0.52 + 0.14 * sign);
                let tip = fork
                    + scale
                        * (Vec3::Y * (0.124 + 0.051 * a.cos()) + radial(a + sign * 1.26) * 0.108);
                twig(c, fork, tip, scale * 0.021, rose);
            }
        }
    }
}

fn grass(c: &mut Colony, root: Vec3, scale: f32, phase: f32) {
    // The same gentle current bends the tips, while each leaf opens at
    // a different angle. A narrow ridge catches the light on the front.
    for i in 0..18 {
        let a = phase + 2.4 * i as f32;
        let dir = radial(a);
        let h = 0.64 + 0.18 * (4.4 * a).cos();
        let spread = 0.28 + 0.12 * (1.3 * a).sin();
        c.lathe(
            &[(0., 0.), (0.86, 0.24), (1., 0.54), (0.71, 0.82), (0., 1.)],
            5,
            |p| {
                let t = p.y;
                let edge = dir * (0.039 * p.x) + dir.cross(Vec3::Y) * (p.z * 0.010);
                let blade = dir * (0.082 + spread * t * t)
                    + Vec3::Y * (t * h)
                    + ACROSS * (0.22 * t * t * t + 0.043 * (a + 5. * t).sin())
                    + edge;
                let shade = vec3(0.01, 0.15, 0.135).lerp(vec3(0.40, 0.81, 0.32), t * t);
                (root + blade * scale, shade * (0.81 + 0.18 * a.sin()))
            },
        );
    }
}

enum Habitat {
    Crest,
    Meadow,
    Bommie,
    Channel,
    Garden,
}

fn shelf(scene: &mut Scene, name: &str, site: [f32; 4], accent: Vec3, habitat: Habitat) {
    let [x, z, scale, phase] = site;
    let origin = channel(x, level(x, z) - 0.04, z);
    let mut c = Colony::default();
    outcrop(&mut c, origin, scale, phase);
    let at = |x: f32, y: f32, z: f32| origin + scale * (x * ACROSS + y * Vec3::Y + z * AWAY);
    match habitat {
        Habitat::Crest => {
            plates(&mut c, at(0.04, 0.13, -0.14), scale * 0.91, phase, accent);
            staghorn(&mut c, at(0.29, 0.19, -0.36), scale * 0.73, phase);
            sponges(&mut c, at(-0.21, 0.08, 0.52), scale * 0.85, phase);
            grass(&mut c, at(0.68, 0.03, -0.54), scale * 0.59, phase);
        }
        Habitat::Meadow => {
            plates(&mut c, at(-0.07, 0.13, -0.28), scale * 0.74, phase, accent);
            grass(&mut c, at(0.41, 0.17, 0.31), scale * 1.27, phase);
            grass(&mut c, at(-0.31, 0.16, 0.43), scale * 0.96, phase + 2.);
        }
        Habitat::Bommie => {
            plates(&mut c, at(0.12, 0.16, -0.27), scale * 0.87, phase, accent);
            staghorn(&mut c, at(-0.44, 0.18, 0.31), scale * 0.81, phase);
            sponges(&mut c, at(0.47, 0.04, 0.5), scale * 0.91, phase);
        }
        Habitat::Channel => {
            plates(&mut c, at(0.29, 0.15, -0.19), scale * 0.97, phase, accent);
            sponges(&mut c, at(-0.44, 0.16, 0.07), scale * 1.02, phase);
            grass(&mut c, at(0.04, 0.19, 0.51), scale * 1.26, phase);
        }
        Habitat::Garden => {
            plates(&mut c, at(-0.13, 0.22, 0.08), scale * 0.97, phase, accent);
            staghorn(&mut c, at(0.41, 0.17, 0.34), scale, phase);
            grass(&mut c, at(-0.4, 0.09, -0.46), scale * 0.74, phase);
        }
    }
    scene.objects.push(c.object(name, "Corals"));
}

// A tapered fusilier with a pale belly, a gold lateral stripe and a forked tail.
fn fusilier(name: &str, blue: bool) -> Object {
    let mut c = Colony::default();
    let gold = vec3(1., 0.57, 0.025);
    let back = if blue {
        vec3(0.027, 0.44, 0.69)
    } else {
        vec3(1., 0.30, 0.022)
    };
    let belly = vec3(0.95, 0.84, 0.55);
    c.lathe(
        &[
            (0., -0.106),
            (0.013, -0.096),
            (0.015, -0.079),
            (0.038, -0.032),
            (0.049, 0.015),
            (0.045, 0.047),
            (0.031, 0.079),
            (0.013, 0.101),
            (0., 0.111),
        ],
        12,
        |p| {
            let color = if p.x.abs() < 0.006 || p.y < -0.08 {
                gold
            } else if p.x < 0. {
                back
            } else {
                belly
            };
            (vec3(p.y, -p.x, 0.60 * p.z), color)
        },
    );
    for side in [-1., 1.] {
        c.lathe(&[(0., -0.8), (1., 0.), (0., 0.8)], 8, |p| {
            (
                vec3(0.064, 0.011, side * 0.021) + p * 0.009,
                vec3(0.012, 0.023, 0.031),
            )
        });
        for (start, tip, width) in [(-0.087, 0.057, 0.02), (0.037, 0.032, 0.016)] {
            let tail = start < 0.;
            c.lathe(&[(0., 0.), (1., 0.36), (0., 1.)], 6, |p| {
                let y = if tail { 0. } else { 0.026 };
                (
                    vec3(
                        start - 0.076 * p.y,
                        side * (y + tip * p.y + width * p.x),
                        side * p.z * 0.004,
                    ),
                    if tail { gold } else { back },
                )
            });
        }
    }
    let mut fish = c.object(name, "Shoals");
    fish.material.roughness = 0.4;
    fish.material.emission = 0.22;
    fish.cast_shadow = false;
    fish
}

fn shoal(scene: &mut Scene, center: Vec3, blue: bool) {
    let name = if blue { "Blueback" } else { "Sunfin" };
    for i in 0..6 {
        let mut fish = fusilier(&format!("{name} {}", i + 1), blue);
        let f = i as f32;
        let radius = (if blue { 1.04 } else { 0.73 }) + 0.22 * (2.4 * f).cos();
        let lag = f * 0.35 + if blue { -0.81 } else { 2.24 };
        // The body follows the circle tangent, with individual lateral beats.
        // Carry the last yaw through the turn for continuous subframe sampling.
        for frame in 1..=super::PERIOD + 1 {
            let t = TAU * ((frame - 1) % super::PERIOD) as f32 / super::PERIOD as f32;
            let a = t + lag;
            let wave = 6. * t + 2.5 * f;
            let height = 0.09 * (2. * a).sin() + 0.15 * (f * 4.2).sin();
            let yaw = (a - 0.5).to_degrees() + 4.7 * wave.sin();
            fish.keys.insert(
                frame,
                Transform {
                    position: center
                        + radius * (ACROSS * a.sin() - AWAY * a.cos())
                        + Vec3::Y * height,
                    rotation: vec3(
                        -8. + 3. * a.sin(),
                        if frame == super::PERIOD + 1 {
                            yaw + 360.
                        } else {
                            yaw
                        },
                        9. * (2. * a).cos(),
                    ),
                    scale: Vec3::splat((if blue { 1.33 } else { 1.08 }) + 0.13 * (2.3 * f).cos()),
                },
            );
        }
        fish.transform = fish.keys[&1];
        scene.objects.push(fish);
    }
}

pub(super) fn add(scene: &mut Scene) {
    scene.objects.push(sand());
    let mint = vec3(0.072, 0.59, 0.44);
    let lilac = vec3(0.49, 0.25, 0.53);
    let amber = vec3(0.86, 0.38, 0.096);
    shelf(
        scene,
        "Rose bank",
        [-4.43, 0.02, 1.45, 0.72],
        mint,
        Habitat::Crest,
    );
    shelf(
        scene,
        "Outer ledge",
        [-5.64, 3.37, 1.02, 3.11],
        amber,
        Habitat::Meadow,
    );
    shelf(
        scene,
        "Violet shoal",
        [3.94, -1.09, 1.29, 4.5],
        lilac,
        Habitat::Bommie,
    );
    shelf(
        scene,
        "Copper shelf",
        [4.83, 1.96, 1.12, 1.78],
        amber,
        Habitat::Channel,
    );
    shelf(
        scene,
        "Jade garden",
        [6.32, 5.42, 1.57, 6.25],
        mint,
        Habitat::Garden,
    );
    let mut rocks = Colony::default();
    for (x, z, size) in [
        (-6.7, 5.43, 1.65),
        (-6.1, 7.38, 1.26),
        (7.5, 8.48, 1.65),
        (-2.95, -1.32, 0.75),
        (5.16, 3.74, 0.84),
    ] {
        outcrop(&mut rocks, channel(x, level(x, z) - 0.11, z), size, z);
        if z > 4. {
            grass(
                &mut rocks,
                channel(x, level(x, z) + 0.3 * size, z),
                size * 0.81,
                z,
            );
        }
    }
    scene
        .objects
        .push(rocks.object("Limestone spurs", "Corals"));
    shoal(scene, channel(-3.38, -0.97, 4.58), true);
    shoal(scene, channel(2.14, -1.58, -0.12), false);
}
