//! Listening Room uses a fixed 24-degree lens above the tabletop, focused on the
//! weave and brass. Side light rakes the walnut against a shaded green wall.
//! Crossing is a silent eight-second shot. The camera orbits above the river
//! as a local crosses the stone arches in late sunlight. It returns east to
//! west at mid-shot. Frame 241 closes the paths after the 240 visible frames.

use crate::{
    mesh::Mesh,
    scene::{Camera, Light, Material, Object, Scene},
};
use glam::{Quat, Vec3, vec3};
use std::f32::consts::{FRAC_PI_2, PI, TAU};

fn paint(rgb: u32) -> Material {
    let linear = |shift: u32| {
        let n = ((rgb >> shift) & 255) as f32 / 255.;
        if n < 0.04045 {
            n / 12.92
        } else {
            ((n + 0.055) / 1.055).powf(2.4)
        }
    };
    Material {
        color: vec3(linear(16), linear(8), linear(0)),
        roughness: 0.68,
        ..Material::default()
    }
}

fn add(scene: &mut Scene, name: &str, mesh: Mesh, mat: Material, smooth: bool) {
    let mut o = Object::new(name, mesh, smooth);
    o.material = mat;
    scene.objects.push(o);
}

fn place(mut mesh: Mesh, p: Vec3, rot: Quat, scale: Vec3) -> Mesh {
    for v in &mut mesh.positions {
        *v = p + rot * (*v * scale);
    }
    mesh
}

fn join(dst: &mut Mesh, m: Mesh) {
    let base = dst.positions.len() as u32;
    dst.positions.extend(m.positions);
    dst.triangles
        .extend(m.triangles.into_iter().map(|t| t.map(|i| i + base)));
}

fn block(p: Vec3, size: Vec3) -> Mesh {
    place(Mesh::cube(), p, Quat::IDENTITY, size * 0.5)
}

fn rod(a: Vec3, b: Vec3, r: f32) -> Mesh {
    let mesh = Mesh::revolve(&[(0., -1.), (1., -1.), (1., 1.), (0., 1.)], 8, false);
    place(
        mesh,
        (a + b) * 0.5,
        Quat::from_rotation_arc(Vec3::Y, (b - a).normalize()),
        vec3(r, a.distance(b) * 0.5, r),
    )
}

// Stitch equal closed sections along an open path.
fn section(mesh: &mut Mesh, row: impl Iterator<Item = Vec3>, first: bool) {
    let base = mesh.positions.len() as u32;
    mesh.positions.extend(row);
    if first {
        return;
    }
    let n = mesh.positions.len() as u32 - base;
    for i in 0..n {
        let a = base + i;
        let b = base + (i + 1) % n;
        mesh.triangles.extend([[a - n, b - n, b], [a - n, b, a]]);
    }
}

// Rounded face in XY. Each profile point is a parallel inset and a depth.
fn frame(p: Vec3, w: f32, h: f32, r: f32, profile: &[(f32, f32)], solid: bool) -> Mesh {
    let mut mesh = Mesh::default();
    const N: u32 = 9;
    for (i, &(inset, z)) in profile.iter().enumerate() {
        section(
            &mut mesh,
            (0..4 * N).map(|j| {
                let corner = j / N;
                let (s, c) =
                    ((corner as f32 + (j % N) as f32 / (N - 1) as f32) * FRAC_PI_2).sin_cos();
                let x = if corner == 0 || corner == 3 {
                    w * 0.5 - r
                } else {
                    r - w * 0.5
                };
                let y = if corner < 2 { h * 0.5 - r } else { r - h * 0.5 };
                p + vec3(x + (r - inset) * c, y + (r - inset) * s, z)
            }),
            i == 0,
        );
    }
    if solid {
        let end = mesh.positions.len() as u32;
        mesh.positions.extend([
            p + Vec3::Z * profile[0].1,
            p + Vec3::Z * profile.last().unwrap().1,
        ]);
        let last = end - 4 * N;
        for a in 0..4 * N {
            let b = (a + 1) % (4 * N);
            mesh.triangles
                .extend([[end, b, a], [end + 1, last + a, last + b]]);
        }
    }
    mesh
}

fn panel(p: Vec3, w: f32, h: f32, r: f32, d: f32) -> Mesh {
    let b = (r * 0.35).min(d * 0.34);
    frame(
        p,
        w,
        h,
        r,
        &[
            (b, 0.),
            (0.25 * b, 0.25 * b),
            (0., b),
            (0., d - b),
            (0.25 * b, d - 0.25 * b),
            (b, d),
        ],
        true,
    )
}

fn trim(p: Vec3, w: f32, h: f32, r: f32, t: f32) -> Mesh {
    frame(
        p,
        w,
        h,
        r,
        &[
            (0., 0.),
            (t * 0.15, t * 0.45),
            (t * 0.35, t * 0.6),
            (t * 0.7, t * 0.6),
            (t, t * 0.38),
            (t, 0.),
        ],
        false,
    )
}

fn brass() -> Material {
    Material {
        metallic: 0.68,
        roughness: 0.27,
        pattern: 4,
        frequency: 7.,
        ..paint(0xe6b666)
    }
}

fn grille(scene: &mut Scene) {
    let p = vec3(-0.89, 1.8, 1.);
    add(
        scene,
        "Speaker shadow",
        panel(p, 2.89, 2.5, 0.14, 0.035),
        paint(0x251d18),
        true,
    );
    // The hoops reverse their crimp at each intersection. Ends tuck under
    // the deep inner lip, which conceals the cut edges of the fabric.
    let pitch = 0.052;
    for warp in [true, false] {
        let mut yarn = Mesh::default();
        let (across, along) = if warp { (26, 23) } else { (22, 27) };
        for line in -across..=across {
            for i in -along..=along {
                let sign = if (line + i) % 2 == 0 { 1. } else { -1. };
                let x = line as f32 * pitch;
                let y = i as f32 * pitch;
                let z = 0.082 + sign * if warp { 0.016 } else { -0.016 };
                section(
                    &mut yarn,
                    (0..7).map(|j| {
                        let (s, c) = (TAU * j as f32 / 7.).sin_cos();
                        p + if warp {
                            vec3(x + 0.019 * c, y, z - 0.014 * s)
                        } else {
                            vec3(y, x + 0.018 * c, z + 0.014 * s)
                        }
                    }),
                    i == -along,
                );
            }
        }
        let (name, rgb) = if warp {
            ("Linen warp", 0xe6c89c)
        } else {
            ("Flax weft", 0xb38654)
        };
        add(scene, name, yarn, paint(rgb), true);
    }
    add(
        scene,
        "Speaker surround",
        frame(
            p,
            2.91,
            2.53,
            0.165,
            &[
                (0., 0.021),
                (0., 0.111),
                (0.016, 0.139),
                (0.055, 0.139),
                (0.078, 0.12),
                (0.078, 0.018),
            ],
            false,
        ),
        paint(0x39291f),
        true,
    );
    add(
        scene,
        "Grille piping",
        trim(p + Vec3::Z * 0.134, 2.87, 2.49, 0.145, 0.032),
        brass(),
        true,
    );
}

fn tuner(scene: &mut Scene) {
    let p = vec3(1.47, 2.72, 1.01);
    add(
        scene,
        "Waveband recess",
        panel(p, 1.61, 0.67, 0.08, 0.055),
        paint(0x101a18),
        true,
    );
    add(
        scene,
        "Escutcheon",
        trim(p + Vec3::Z * 0.05, 1.61, 0.67, 0.08, 0.048),
        brass(),
        true,
    );
    let mut lines = Mesh::default();
    for side in [-1., 1.] {
        join(
            &mut lines,
            block(p + vec3(0., 0.066 * side, 0.06), vec3(1.35, 0.009, 0.007)),
        );
        for j in -30..=30 {
            let h = if j % 5 == 0 {
                0.134
            } else if j % 2 == 0 {
                0.077
            } else {
                0.041
            };
            join(
                &mut lines,
                block(
                    p + vec3(j as f32 * 0.022, (0.08 + h * 0.5) * side, 0.062),
                    vec3(0.008, h, 0.009),
                ),
            );
        }
    }
    for j in -6..=6 {
        join(
            &mut lines,
            block(
                p + vec3(j as f32 * 0.11, 0., 0.062),
                vec3(0.035, 0.026, 0.007),
            ),
        );
    }
    add(
        scene,
        "Illuminated scale",
        lines,
        Material {
            emission: 0.58,
            ..paint(0xffcf80)
        },
        false,
    );
    add(
        scene,
        "Vernier",
        block(p + vec3(0.233, 0., 0.087), vec3(0.023, 0.54, 0.023)),
        Material {
            emission: 0.63,
            ..paint(0xff4118)
        },
        false,
    );
    let mut teeth = Mesh::default();
    let mut rings = Mesh::default();
    let mut enamel = Mesh::default();
    let mut indices = Mesh::default();
    for (x, y, r, a) in [
        (1.47, 1.735, 0.423, 0.72),
        (1.04, 0.844, 0.216, -0.38),
        (1.89, 0.844, 0.216, 1.18),
    ] {
        let center = vec3(x, y, 1.03);
        let turn = |profile: &[(f32, f32)]| {
            place(
                Mesh::revolve(profile, 80, false),
                center,
                Quat::from_rotation_x(FRAC_PI_2),
                Vec3::splat(r),
            )
        };
        join(
            &mut rings,
            turn(&[
                (0., 0.),
                (1.12, 0.),
                (1.15, 0.07),
                (1.14, 0.11),
                (1.07, 0.151),
                (0., 0.151),
            ]),
        );
        join(
            &mut enamel,
            turn(&[(0., 0.13), (1., 0.13), (1., 0.74), (0.93, 0.78), (0., 0.78)]),
        );
        join(
            &mut rings,
            turn(&[
                (0., 0.735),
                (0.975, 0.735),
                (0.978, 0.8),
                (0.935, 0.865),
                (0.8, 0.865),
                (0.75, 0.81),
                (0., 0.81),
            ]),
        );
        join(
            &mut enamel,
            turn(&[
                (0., 0.785),
                (0.744, 0.785),
                (0.724, 0.882),
                (0.61, 0.91),
                (0., 0.925),
            ]),
        );
        for i in 0..56 {
            let rot = Quat::from_rotation_z(i as f32 * TAU / 56.);
            join(
                &mut teeth,
                place(
                    block(vec3(0., 1.003, 0.45), vec3(0.048, 0.05, 0.51)),
                    center,
                    rot,
                    Vec3::splat(r),
                ),
            );
        }
        join(
            &mut indices,
            place(
                block(vec3(0., 0.49, 0.918), vec3(0.066, 0.39, 0.054)),
                center,
                Quat::from_rotation_z(a),
                Vec3::splat(r),
            ),
        );
        for j in -15..=15 {
            let h = if j % 3 == 0 { 0.133 } else { 0.064 };
            join(
                &mut indices,
                place(
                    block(vec3(0., 1.24 + h * 0.5, 0.), vec3(0.027, h, 0.033)),
                    center,
                    Quat::from_rotation_z(j as f32 * 0.14),
                    Vec3::splat(r),
                ),
            );
        }
    }
    add(scene, "Turned collars", rings, brass(), true);
    add(
        scene,
        "Bakelite",
        enamel,
        Material {
            roughness: 0.29,
            ..paint(0x211914)
        },
        true,
    );
    add(scene, "Knurl", teeth, paint(0x614733), false);
    add(scene, "Dial inlay", indices, paint(0xffdb97), false);
}

fn coffee(scene: &mut Scene) {
    let p = vec3(-3.39, 0., 0.88);
    let mut porcelain = Mesh::default();
    for profile in [
        &[
            (0., 0.),
            (0.47, 0.),
            (0.69, 0.057),
            (0.757, 0.091),
            (0.76, 0.121),
            (0.72, 0.129),
            (0.48, 0.068),
            (0., 0.058),
        ][..],
        &[
            (0., 0.058),
            (0.24, 0.058),
            (0.25, 0.099),
            (0.34, 0.145),
            (0.402, 0.243),
            (0.43, 0.44),
            (0.436, 0.675),
            (0.421, 0.69),
            (0.405, 0.67),
            (0.39, 0.321),
            (0., 0.147),
        ][..],
    ] {
        join(
            &mut porcelain,
            place(
                Mesh::revolve(profile, 72, false),
                p,
                Quat::IDENTITY,
                Vec3::ONE,
            ),
        );
    }
    let loop_profile: Vec<_> = (0..12)
        .map(|i| {
            let (s, c) = (i as f32 * TAU / 12.).sin_cos();
            (0.192 + c * 0.042, s * 0.052)
        })
        .collect();
    join(
        &mut porcelain,
        place(
            Mesh::revolve(&loop_profile, 42, true),
            p + vec3(-0.426, 0.427, 0.),
            Quat::from_rotation_x(FRAC_PI_2),
            vec3(1., 1., 0.91),
        ),
    );
    add(
        scene,
        "Celadon",
        porcelain,
        Material {
            roughness: 0.21,
            ..paint(0x83a79b)
        },
        true,
    );
    add(
        scene,
        "Coffee",
        place(
            Mesh::revolve(
                &[
                    (0., 0.523),
                    (0.404, 0.523),
                    (0.402, 0.537),
                    (0.389, 0.529),
                    (0., 0.529),
                ],
                64,
                false,
            ),
            p,
            Quat::IDENTITY,
            Vec3::ONE,
        ),
        Material {
            roughness: 0.14,
            ..paint(0x431e0e)
        },
        true,
    );
}

pub fn still() -> Scene {
    let mut s = Scene::empty();
    s.grid = false;
    s.camera = Camera {
        target: vec3(-0.385, 1.583, 0.18),
        yaw: 0.344,
        pitch: 0.247,
        distance: 11.62,
        fov: 24.,
    };
    s.focus = 10.78;
    s.aperture = 0.32;
    s.vignette = 0.44;
    s.sun = vec3(-0.91, 1.07, 0.79).normalize();
    s.energy = 3.91;
    s.ambient = 0.245;
    s.soft_highlights = true;
    for (position, color, power, radius) in [
        (vec3(3.72, 4.1, 2.12), 0xffdfaf, 15., 1.6),
        (vec3(-2.5, 4.6, 4.), 0xffecce, 17., 1.4),
        (vec3(-4.6, 3.46, -2.12), 0xffe9b7, 48., 1.17),
    ] {
        s.lights.push(Light {
            position,
            color: paint(color).color,
            power,
            radius,
            ..Light::new(Vec3::ZERO, false, 1.)
        });
    }
    let wood = Material {
        pattern: 1,
        frequency: 4.8,
        contrast: 0.74,
        roughness: 0.32,
        ..paint(0xa2562e)
    };
    add(
        &mut s,
        "Oiled oak",
        block(vec3(0., -0.08, 0.), vec3(17., 0.16, 11.)),
        Material {
            frequency: 1.85,
            contrast: 0.49,
            roughness: 0.54,
            ..wood
        },
        false,
    );
    add(
        &mut s,
        "Mineral plaster",
        block(vec3(0., 3., -3.37), vec3(22., 7., 0.11)),
        paint(0x667970),
        false,
    );
    let mut feet = Mesh::default();
    for x in [-2.05, 2.05] {
        for z in [-0.64, 0.64] {
            join(
                &mut feet,
                place(
                    Mesh::revolve(
                        &[
                            (0., 0.),
                            (0.135, 0.),
                            (0.17, 0.202),
                            (0.188, 0.32),
                            (0., 0.32),
                        ],
                        36,
                        false,
                    ),
                    vec3(x, 0., z),
                    Quat::IDENTITY,
                    Vec3::ONE,
                ),
            );
        }
    }
    add(&mut s, "Rubber feet", feet, paint(0x231a13), true);
    let p = vec3(0., 1.8, 0.);
    add(
        &mut s,
        "Bent walnut",
        panel(p - Vec3::Z, 5.23, 3.12, 0.399, 1.97),
        wood,
        true,
    );
    add(
        &mut s,
        "Front baffle",
        panel(p + Vec3::Z * 0.921, 4.88, 2.789, 0.252, 0.108),
        Material {
            roughness: 0.41,
            ..paint(0x1f3631)
        },
        true,
    );
    add(
        &mut s,
        "Perimeter inlay",
        trim(p + Vec3::Z * 0.994, 4.91, 2.816, 0.266, 0.067),
        brass(),
        true,
    );
    let mut vents = Mesh::default();
    for i in -6..=6 {
        join(
            &mut vents,
            place(
                panel(Vec3::ZERO, 0.049, 1.07, 0.023, 0.018),
                vec3(2.604, 1.95, i as f32 * 0.102),
                Quat::from_rotation_y(FRAC_PI_2),
                Vec3::ONE,
            ),
        );
    }
    add(&mut s, "Vent slots", vents, paint(0x2e1a10), true);
    grille(&mut s);
    tuner(&mut s);
    coffee(&mut s);
    s
}

const RAIL: f32 = 3.28;
const WHEEL: f32 = 0.215;
const FRAMES: u32 = 240;

fn bridge(s: &mut Scene) {
    let mut masonry = Mesh::default();
    let mut courses = Mesh::default();
    let mut dressed = Mesh::default();
    let mut shadow = Mesh::default();
    for i in -1..=1 {
        let x = i as f32 * 4.4;
        let mut span = Mesh::default();
        for j in 0..=48 {
            let (sn, cs) = (PI * j as f32 / 48.).sin_cos();
            let xc = x + cs * 1.91;
            let y = 0.48 + sn * 1.91;
            section(
                &mut span,
                [
                    vec3(xc, y, 0.785),
                    vec3(xc, 2.86, 0.785),
                    vec3(xc, 2.86, -0.785),
                    vec3(xc, y, -0.785),
                ]
                .into_iter(),
                j == 0,
            );
        }
        join(&mut masonry, span);
        for j in 0..23 {
            let mut voussoir = Mesh::default();
            for edge in [0.014, 0.986] {
                let (sn, cs) = (PI * (j as f32 + edge) / 23.).sin_cos();
                let point = |r: f32, z: f32| vec3(x + cs * r, 0.48 + sn * r, z);
                let outside = if j == 11 { 2.32 } else { 2.17 };
                section(
                    &mut voussoir,
                    [
                        point(1.90, 0.77),
                        point(1.90, 0.849),
                        point(outside, 0.849),
                        point(outside, 0.77),
                    ]
                    .into_iter(),
                    edge < 0.5,
                );
            }
            if j % 4 == 0 {
                join(&mut courses, voussoir)
            } else {
                join(&mut dressed, voussoir)
            }
        }
    }
    for i in 0..4 {
        let x = (i as f32 - 1.5) * 4.4;
        join(
            &mut masonry,
            block(vec3(x, 1.26, 0.), vec3(0.58, 3.2, 1.57)),
        );
        join(
            &mut courses,
            block(vec3(x, 0.07, 0.), vec3(0.93, 0.55, 1.98)),
        );
        join(
            &mut dressed,
            block(vec3(x, 0.419, 0.), vec3(0.82, 0.15, 1.93)),
        );
        join(
            &mut courses,
            block(vec3(x, 1.66, 0.789), vec3(0.37, 2.35, 0.18)),
        );
        join(
            &mut dressed,
            block(vec3(x, 2.656, 0.806), vec3(0.53, 0.22, 0.32)),
        );
    }
    join(
        &mut courses,
        block(vec3(0., 2.953, 0.), vec3(14., 0.192, 1.96)),
    );
    join(
        &mut dressed,
        block(vec3(0., 2.91, 0.), vec3(13.99, 0.062, 2.034)),
    );
    join(
        &mut shadow,
        block(vec3(0., 3.098, 0.), vec3(44., 0.10, 1.63)),
    );
    for i in -57..=57 {
        join(
            &mut shadow,
            block(vec3(i as f32 * 0.25, 3.163, 0.), vec3(0.134, 0.055, 1.15)),
        );
    }
    let mut rails = Mesh::default();
    for side in [-1., 1.] {
        join(
            &mut rails,
            block(vec3(0., RAIL - 0.045, 0.378 * side), vec3(44., 0.09, 0.064)),
        );
        for i in -12..=12 {
            join(
                &mut rails,
                block(
                    vec3(i as f32 * 0.55, 3.258, 0.929 * side),
                    vec3(0.032, 0.42, 0.032),
                ),
            );
        }
        for y in [3.246, 3.467] {
            join(
                &mut rails,
                block(vec3(0., y, 0.929 * side), vec3(13.25, 0.032, 0.041)),
            );
        }
    }
    add(s, "Viaduct", masonry, paint(0x95725e), false);
    add(s, "Rusticated stone", courses, paint(0xb9906d), false);
    add(s, "Arch stones", dressed, paint(0xd7ba94), false);
    add(s, "Track bed", shadow, paint(0x443939), false);
    add(s, "Rails", rails, paint(0x394340), false);
}

fn train(s: &mut Scene) {
    let first = s.objects.len();
    let mut red = Mesh::default();
    let mut ivory = Mesh::default();
    let mut steel = Mesh::default();
    let mut dark = Mesh::default();
    let mut glass = Mesh::default();
    let mut lights = Mesh::default();
    for side in [-1., 1.] {
        let p = vec3(side * 2.26, RAIL, 0.);
        join(
            &mut red,
            panel(p + vec3(0., 0.978, -0.594), 4.39, 1.261, 0.143, 1.188),
        );
        join(
            &mut dark,
            block(p + vec3(0., 0.354, 0.), vec3(4.25, 0.16, 1.05)),
        );
        join(
            &mut dark,
            block(p + vec3(0., 0.206, 0.), vec3(1.95, 0.258, 0.868)),
        );
        join(
            &mut steel,
            panel(p + vec3(0., 1.617, -0.561), 4.28, 0.15, 0.072, 1.122),
        );
        for x in [-1.27, 0., 1.27] {
            join(
                &mut steel,
                block(p + vec3(x, 1.735, 0.), vec3(0.713, 0.146, 0.637)),
            );
            for i in -3..=3 {
                join(
                    &mut dark,
                    block(
                        p + vec3(x + 0.082 * i as f32, 1.813, 0.),
                        vec3(0.034, 0.017, 0.544),
                    ),
                );
            }
        }
        for end in [-1., 1.] {
            let q = p + vec3(0., 0., end * 0.593);
            for y in [0.742, 1.419] {
                join(
                    &mut ivory,
                    block(q + Vec3::Y * y, vec3(4.352, 0.107, 0.021)),
                );
            }
            for j in -2..=2 {
                let x = 0.508 * j as f32;
                join(
                    &mut dark,
                    panel(q + vec3(x, 1.078, -0.02), 0.469, 0.521, 0.054, 0.04),
                );
                join(
                    &mut glass,
                    panel(q + vec3(x, 1.08, -0.041), 0.409, 0.443, 0.038, 0.082),
                );
                join(
                    &mut steel,
                    block(q + vec3(x, 1.198, 0.), vec3(0.409, 0.019, 0.114)),
                );
            }
            for sign in [-1., 1.] {
                let door = q + vec3(1.66 * sign, 0.912, 0.);
                join(&mut dark, block(door, vec3(0.584, 1.046, 0.038)));
                join(
                    &mut red,
                    panel(door - 0.035 * Vec3::Z, 0.544, 0.993, 0.029, 0.07),
                );
                join(
                    &mut glass,
                    panel(door + vec3(0., 0.168, -0.055), 0.392, 0.468, 0.058, 0.11),
                );
                join(
                    &mut ivory,
                    block(door + vec3(0., -0.174, 0.), vec3(0.54, 0.109, 0.11)),
                );
                join(&mut dark, block(door, vec3(0.021, 0.991, 0.139)));
            }
            let nose = p + vec3(end * 2.196, 0., 0.);
            join(
                &mut ivory,
                block(nose + Vec3::Y * 0.724, vec3(0.024, 0.14, 1.119)),
            );
            for sign in [-1., 1.] {
                join(
                    &mut glass,
                    block(
                        nose + vec3(0., 1.09, sign * 0.253),
                        vec3(0.038, 0.514, 0.438),
                    ),
                );
                join(
                    &mut lights,
                    rod(
                        nose + vec3(0., 0.606, sign * 0.424),
                        nose + vec3(end * 0.045, 0.606, sign * 0.424),
                        0.067,
                    ),
                );
            }
        }
    }
    join(
        &mut dark,
        block(vec3(0., RAIL + 0.9, 0.), vec3(0.37, 1.096, 0.959)),
    );
    add(
        s,
        "Vermilion lacquer",
        red,
        Material {
            roughness: 0.38,
            ..paint(0xe93417)
        },
        true,
    );
    add(s, "Ivory bands", ivory, paint(0xffedbf), false);
    add(s, "Roof vents", steel, paint(0x9eabaa), false);
    add(s, "Carriage frames", dark, paint(0x212533), false);
    add(
        s,
        "Carriage windows",
        glass,
        Material {
            roughness: 0.24,
            metallic: 0.2,
            ..paint(0x244858)
        },
        false,
    );
    add(
        s,
        "Running lights",
        lights,
        Material {
            emission: 1.7,
            ..paint(0xffdb7a)
        },
        false,
    );
    let wheels = s.objects.len();
    for x in [-3.99, -3.45, -1.07, -0.53, 0.53, 1.07, 3.45, 3.99] {
        let mut axle = Mesh::default();
        for sign in [-1., 1.] {
            join(
                &mut axle,
                place(
                    Mesh::revolve(
                        &[(0., -0.063), (WHEEL, -0.063), (WHEEL, 0.063), (0., 0.063)],
                        20,
                        false,
                    ),
                    vec3(0., 0., 0.378 * sign),
                    Quat::from_rotation_x(FRAC_PI_2),
                    Vec3::ONE,
                ),
            );
        }
        let name = format!("Wheel set {}", s.objects.len() - wheels + 1);
        add(s, &name, axle, paint(0x312d2b), false);
        s.objects.last_mut().unwrap().transform.position = vec3(x, RAIL + WHEEL, 0.);
    }
    for (i, o) in s.objects.iter_mut().enumerate().skip(first) {
        for frame in 1..=FRAMES + 1 {
            let d = travel(phase(frame));
            let mut pose = o.transform;
            pose.position.x += d;
            if i >= wheels {
                pose.rotation.z = (-d / WHEEL).to_degrees();
            }
            o.keys.insert(frame, pose);
        }
        o.transform = o.at(1);
    }
}

fn phase(frame: u32) -> f32 {
    TAU * ((frame - 1) % FRAMES) as f32 / FRAMES as f32
}

// A two-ended local reverses outside the composition. The softened triangle
// wave keeps transit near constant speed without a cusp at either terminus.
fn travel(t: f32) -> f32 {
    11.7 * (0.995 * (t - 0.164).sin()).asin()
}

fn noise(n: i32) -> f32 {
    // A fixed sequence of phases keeps the banks stable on random seeks.
    (n as f32 * 1.7953 + (n as f32 * 0.371).sin() * 8.1).sin() * 0.5 + 0.5
}

fn cobble(p: Vec3, size: Vec3, seed: i32) -> Mesh {
    let mut shape = Mesh::revolve(
        &[(0., -1.), (0.74, -0.6), (1., 0.03), (0.73, 0.68), (0., 1.)],
        7,
        false,
    );
    for (i, v) in shape.positions.iter_mut().enumerate() {
        *v *= 0.84 + 0.3 * noise(seed + i as i32);
    }
    place(shape, p, Quat::from_rotation_y(seed as f32), size)
}

fn hillside(x: f32, z: f32) -> f32 {
    let bank = 6.82 - 0.265 * (z.abs() - 1.).clamp(0., 9.) + 0.28 * (z * 1.11 + x * 0.63).sin();
    let channel = (x - 0.73 * (z * 0.53).sin()).abs() - bank;
    let factor = (channel.max(-z - 10.) * 0.41 + 1.).clamp(0., 1.);
    let terrace = 3.047 + (-z - 5.).max(0.) * 0.061 - (z - 5.).max(0.) * 0.174
        + ((x.abs() - 9.) * 0.36).max(0.) * (-z - 1.).clamp(0., 1.);
    -0.94 + factor * (terrace + 0.94)
}

fn surface(nx: i32, nz: i32, point: impl Fn(i32, i32) -> Vec3) -> Mesh {
    let mut mesh = Mesh::default();
    for i in 0..=nx {
        for j in 0..=nz {
            let a = mesh.positions.len() as u32;
            mesh.positions.push(point(i, j));
            if i > 0 && j > 0 {
                let b = a - nz as u32 - 1;
                mesh.triangles.extend([[b - 1, b, a], [b - 1, a, a - 1]]);
            }
        }
    }
    mesh
}

fn valley(s: &mut Scene) {
    for (index, (z, h, rgb)) in [
        (-39., 6.6, 0x93b2bf),
        (-26., 5.8, 0x6c959b),
        (-16., 4.6, 0x537d71),
    ]
    .into_iter()
    .enumerate()
    {
        let ridge = surface(97, 12, |i, j| {
            let k = index as f32;
            let x = (i - 48) as f32 * 0.64;
            let v = j as f32 / 12.;
            let extra = (x * 0.32 + k * 4.).sin() * 1.34
                + (x * 0.68 + k).cos() * 0.46
                + 0.44 * noise(i + index as i32);
            vec3(
                x,
                (h + extra + 0.3 * noise(i + j * 83)) * (1. - v * v),
                z + v * 8.,
            )
        });
        add(
            s,
            ["Distant peaks", "Blue ridge", "Lower slopes"][index],
            ridge,
            Material {
                emission: 0.18,
                ..paint(rgb)
            },
            false,
        );
    }
    let land = surface(124, 128, |i, j| {
        let x = (i - 62) as f32 * 0.27;
        let z = (j - 56) as f32 * 0.25;
        let h = hillside(x, z);
        let rough = if h < 2.99 { 0.24 } else { 0.024 };
        vec3(x, h - noise(i + j * 59) * rough, z)
    });
    add(s, "Summer grass", land, paint(0x8da74a), false);
    let water = surface(72, 118, |i, j| {
        let x = 0.18 * (i - 36) as f32;
        let z = 0.25 * (j - 46) as f32;
        vec3(
            x,
            0.009 * (x * 3. + z * 8.).sin() + 0.014 * noise(i + 31 * j),
            z,
        )
    });
    add(
        s,
        "Jade river",
        water,
        Material {
            roughness: 0.27,
            metallic: 0.11,
            emission: 0.13,
            ..paint(0x298d93)
        },
        false,
    );
    let mut ripple = Mesh::default();
    let mut riverbed = Mesh::default();
    let mut granite = Mesh::default();
    for i in 0..185 {
        let x = 8.72 * noise(i * 5) - 4.36;
        let z = 13. * noise(i * 7) - 6.1;
        let r = 0.10 + 0.33 * noise(i * 11);
        if hillside(x, z) < 0. {
            join(
                &mut ripple,
                place(
                    cobble(Vec3::ZERO, Vec3::ONE, i),
                    vec3(x, 0.032, z),
                    Quat::from_rotation_y(-0.19),
                    vec3(r, 0.007, 0.039),
                ),
            );
        }
    }
    for side in [-1., 1.] {
        for i in 1..=89 {
            let z = i as f32 * 0.17 - 7.;
            let x = side * (4.4 - 0.25 * z.abs() + noise(i * 7) * 1.23) + 0.73 * (0.53 * z).sin();
            let r = 0.13 + 0.58 * noise(i * 29);
            let y = hillside(x, z).max(-0.12);
            let m = if i % 3 == 0 {
                &mut granite
            } else {
                &mut riverbed
            };
            join(m, cobble(vec3(x, y, z), vec3(r, r * 0.76, r * 1.21), i));
        }
    }
    add(s, "River stones", riverbed, paint(0x6b7565), false);
    add(s, "Granite", granite, paint(0xa29e84), false);
    add(s, "Ripples", ripple, paint(0x99d4be), false);
}

fn cottages(s: &mut Scene) {
    let mut plaster = Mesh::default();
    let mut eaves = Mesh::default();
    let mut posts = Mesh::default();
    let mut panes = Mesh::default();
    let mut ridge = Mesh::default();
    for (x, z, k, yaw) in [
        (-7.47, -2.87, 1., 0.39),
        (7.64, -3.54, 0.89, -0.62),
        (-5.76, -7.94, 0.91, 0.48),
        (-2.74, -10.74, 0.76, 0.17),
        (0.48, -11.19, 0.92, -0.12),
        (4.08, -9.33, 1.03, -0.63),
        (7.76, -8.14, 1.08, 0.44),
        (-10.68, -6.49, 0.87, 0.81),
    ] {
        let p = vec3(x, hillside(x, z) - 0.059, z);
        let q = Quat::from_rotation_y(yaw);
        let house = |m: Mesh| place(m, p, q, Vec3::splat(k));
        join(
            &mut plaster,
            house(block(vec3(0., 0.418, 0.), vec3(2.35, 1.976, 1.695))),
        );
        let mut gable = Mesh::default();
        for x in [-1.174, 1.174] {
            section(
                &mut gable,
                [
                    vec3(x, 1.38, -0.844),
                    vec3(x, 2.041, 0.),
                    vec3(x, 1.38, 0.844),
                ]
                .into_iter(),
                x < 0.,
            );
        }
        gable.triangles.extend([[0, 2, 1], [3, 4, 5]]);
        join(&mut plaster, house(gable));
        join(
            &mut ridge,
            house(rod(vec3(-1.44, 2.132, 0.), vec3(1.44, 2.132, 0.), 0.085)),
        );
        for side in [-1., 1.] {
            let roof = Quat::from_rotation_x(0.619 * side);
            join(
                &mut eaves,
                house(place(
                    Mesh::cube(),
                    vec3(0., 1.714, side * 0.552),
                    roof,
                    vec3(1.41, 0.082, 0.711),
                )),
            );
            for i in -11..=11 {
                let x = i as f32 * 0.122;
                join(
                    &mut ridge,
                    house(rod(vec3(x, 2.179, 0.), vec3(x, 1.37, side * 1.134), 0.026)),
                );
            }
            for x in [-1.14, 0., 1.14] {
                join(
                    &mut posts,
                    house(block(vec3(x, 0.66, side * 0.832), vec3(0.081, 1.39, 0.088))),
                );
            }
            join(
                &mut posts,
                house(block(
                    vec3(0., 0.259, side * 0.847),
                    vec3(2.445, 0.12, 0.093),
                )),
            );
            for x in [-0.584, 0.584] {
                join(
                    &mut panes,
                    house(block(
                        vec3(x, 0.773, side * 0.859),
                        vec3(0.856, 0.732, 0.049),
                    )),
                );
                for i in -1..=1 {
                    join(
                        &mut posts,
                        house(block(
                            vec3(x + 0.217 * i as f32, 0.768, side * 0.893),
                            vec3(0.035, 0.761, 0.037),
                        )),
                    );
                }
            }
            for j in -1..=1 {
                join(
                    &mut posts,
                    house(block(
                        vec3(side * 1.167, 0.725, 0.786 * j as f32),
                        vec3(0.084, 1.46, 0.073),
                    )),
                );
            }
            join(
                &mut posts,
                house(block(
                    vec3(side * 1.179, 1.264, 0.),
                    vec3(0.078, 0.072, 1.861),
                )),
            );
        }
    }
    add(s, "Village walls", plaster, paint(0xffe8bf), false);
    add(s, "Deep eaves", eaves, paint(0x2e3c4d), false);
    add(s, "Roof tile", ridge, paint(0x526475), false);
    add(s, "Timber lattice", posts, paint(0x612f1d), false);
    add(s, "Shaded windows", panes, paint(0x33454c), false);
}
fn grove(s: &mut Scene) {
    let mut bark = Mesh::default();
    let mut foliage: [Mesh; 6] = Default::default();
    for i in 1..=95 {
        let x = noise(i * 17) * 30. - 15.;
        let z = -13.1 + noise(i * 13) * 7.;
        if z > -12.35 && x.abs() < 8.9 {
            continue;
        }
        let p = vec3(x, hillside(x, z) - 0.15, z);
        let h = 1.6 + noise(i * 7) * 3.4;
        join(&mut bark, rod(p, p + Vec3::Y * h * 0.43, h * 0.043));
        for tier in 0..3 {
            let y = 0.185 + tier as f32 * 0.201;
            let r = 0.219 - tier as f32 * 0.032;
            let crown = Mesh::revolve(
                &[
                    (0., 0.),
                    (0.81 * r, 0.04),
                    (r, 0.018),
                    (0.49 * r, 0.19),
                    (0., 0.44),
                ],
                9,
                false,
            );
            join(
                &mut foliage[((i + tier) % 2) as usize],
                place(
                    crown,
                    p + Vec3::Y * h * y,
                    Quat::from_rotation_y(i as f32),
                    Vec3::splat(h),
                ),
            );
        }
    }
    for side in [-1., 1.] {
        for i in 1..=132 {
            let z = 16.95 * noise(i * 19) - 6.33;
            if z.abs() < 1.14 {
                continue;
            }
            let x = side * (4.99 - 0.22 * z.abs() + noise(i * 7) * 1.754) + 0.63 * (0.53 * z).sin();
            let y = hillside(x, z);
            let r = 0.218 + noise(i * 9) * 0.461;
            let p = vec3(x, y - 0.07, z);
            join(
                &mut foliage[1 + (i % 3) as usize],
                cobble(p, vec3(r, r * 0.88, r * 1.15), i),
            );
        }
    }
    for (x, z, h, pink) in [
        (-8.79, 2.14, 2.91, true),
        (-6.79, 3.019, 1.77, false),
        (-6.19, -4.9, 2.36, true),
        (-9.58, -3.44, 3.48, false),
        (-3.57, -8.55, 1.73, false),
        (2.95, -7.69, 2.42, true),
        (5.26, -5.05, 2.64, false),
        (7.67, 2.15, 2.7, false),
        (6.96, 5.69, 1.88, true),
        (8.83, -6.06, 3.51, true),
        (-4.57, 5.86, 2.38, false),
        (5.08, 6.4, 1.75, false),
        (6.47, 8.78, 1.94, false),
        (8.84, 8.75, 2.28, true),
        (5.13, 11.04, 1.24, false),
        (-4.18, 8.41, 1.52, true),
    ] {
        let p = vec3(x, hillside(x, z) - 0.28, z);
        let fork = p + Vec3::Y * h * 0.45;
        join(&mut bark, rod(p, fork, h * 0.047));
        for i in 0..6 {
            let (sn, cs) = (i as f32 * 2.4 + x).sin_cos();
            let target = p + vec3(cs * 0.31, 0.755 + 0.193 * noise(i), sn * 0.28) * h;
            join(&mut bark, rod(fork, target, h * 0.025));
            for j in 0..4 {
                let n = i * 4 + j;
                let base = if pink { 4 } else { 2 };
                let center = target
                    + vec3(noise(n * 9) - 0.5, noise(n * 5) - 0.51, noise(n * 31) - 0.5)
                        * (0.315 * h);
                let size = vec3(1.2, 0.88, 1.) * h * (0.19 + 0.116 * noise(n * 17));
                join(
                    &mut foliage[base + (n % 2) as usize],
                    cobble(center, size, n),
                );
            }
        }
    }
    add(s, "Branches", bark, paint(0x513722), false);
    for (m, (name, rgb)) in foliage.into_iter().zip([
        ("Cedar shade", 0x1e5149),
        ("Cedar needles", 0x336748),
        ("Maple", 0x537e36),
        ("New leaves", 0x8ca641),
        ("Cherry shade", 0xe88178),
        ("Cherry blossom", 0xffc1af),
    ]) {
        add(s, name, m, paint(rgb), false);
    }
}

pub fn animation() -> Scene {
    let mut s = Scene::empty();
    s.end = FRAMES;
    s.fps = 30;
    s.grid = false;
    s.sun = vec3(-0.72, 1., 0.56).normalize();
    s.energy = 4.06;
    s.ambient = 0.41;
    s.background = paint(0xaddbe8).color;
    s.fog = 0.0022;
    s.soft_highlights = true;
    s.focus = 29.;
    s.aperture = 0.14;
    s.vignette = 0.138;
    for frame in 1..=FRAMES + 1 {
        let (sn, cs) = phase(frame).sin_cos();
        s.camera_keys.insert(
            frame,
            Camera {
                target: vec3(0.28 * sn, 2.927, 0.),
                yaw: 0.293 + 0.039 * sn,
                pitch: 0.247 + 0.014 * cs,
                distance: 29. + 0.39 * cs,
                fov: 25.,
            },
        );
    }
    s.camera = s.camera_at(1);
    valley(&mut s);
    grove(&mut s);
    cottages(&mut s);
    bridge(&mut s);
    train(&mut s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scenes_fit_the_gallery() {
        for s in [still(), animation()] {
            s.validate().unwrap();
            let faces = s
                .objects
                .iter()
                .map(|o| o.mesh.triangles.len())
                .sum::<usize>();
            assert!((50_000..=175_000).contains(&faces), "{faces} triangles");
            assert!(s.objects.len() <= 200);
            let mut names = std::collections::HashSet::new();
            let view = s.camera.view_projection(1.6);
            for o in &s.objects {
                assert!(names.insert(&o.name));
                if matches!(
                    o.name.as_str(),
                    "Bent walnut" | "Celadon" | "Vermilion lacquer" | "Viaduct"
                ) {
                    let clip = view * o.matrix();
                    for &v in &o.mesh.positions {
                        let p = clip.project_point3(v);
                        assert!(
                            p.x.abs() < 1. && p.y.abs() < 1. && (0.0..1.).contains(&p.z),
                            "{} at {p}",
                            o.name
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn rolling_stock_and_camera_wrap_without_a_hold() {
        let s = animation();
        assert_eq!((s.frame, s.end, s.fps), (1, 240, 30));
        assert_eq!(s.camera_at(1), s.camera_at(s.end + 1));
        for o in s.objects.iter().filter(|o| !o.keys.is_empty()) {
            assert_eq!(o.at(1), o.at(s.end + 1));
            for i in 1..=s.end {
                let a = o.at(i);
                let b = o.at(i + 1);
                let delta = b.position.x - a.position.x;
                assert!(delta.abs() < 0.31);
                if o.name.starts_with("Wheel set ") {
                    let angle = (b.rotation.z - a.rotation.z).to_radians();
                    assert!(angle.abs() < FRAC_PI_2);
                    assert!((delta + angle * WHEEL).abs() < 0.00001);
                }
            }
        }
        assert_ne!(s.camera_at(1), s.camera_at(s.end));
    }
}
