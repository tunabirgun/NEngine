//! Bioluminescent bells, branching radial canals and trailing frills.
use super::*;
use crate::scene::Texture;
use glam::Vec2;
use std::sync::Arc;

fn paint(width: u32, height: u32, brush: impl Fn(f32, f32) -> [u8; 4]) -> Texture {
    let mut rgba = Vec::with_capacity((4 * width * height) as usize);
    for y in 0..height {
        for x in 0..width {
            let uv = |i: u32, n: u32| (2. * i as f32 + 1.) / n as f32 - 1.;
            rgba.extend(brush(uv(x, width), uv(y, height)));
        }
    }
    Texture {
        finish: None,
        width,
        height,
        rgba,
        uv: vec![],
    }
}

// A planar UV field gives the circular canopy a continuous center and no seam.
fn bell() -> (Mesh, Texture) {
    let profile: Vec<_> = (0..=36)
        .map(|i| {
            let t = i as f32 / 36.;
            let a = t * PI * 0.5;
            (
                if i == 36 {
                    0.
                } else {
                    a.cos() * (1. - 0.052 * (-t * 26.).exp())
                },
                0.74 * a.sin(),
            )
        })
        .collect();
    let mut mesh = Mesh::revolve(&profile, 160, false);
    for p in &mut mesh.positions {
        let a = p.z.atan2(p.x);
        let f = (1. - p.y / 0.74).powi(4);
        p.y += 0.05 * f * (12. * a).cos();
        let dr = 1. + 0.027 * f * (12. * a).cos();
        p.x *= dr;
        p.z *= dr;
    }
    let mut texture = paint(512, 512, |x, z| {
        let r = x.hypot(z) * 1.05;
        let a = z.atan2(x);
        let spike = |v: f32| (-v * v).exp();
        let branch = (6. * a + 0.16 * (18. * r).sin()).sin().abs();
        let major = spike(branch * r * 22.);
        let minor = spike((branch - 0.54 * ((r - 0.42) * 4.).clamp(0., 1.)) * r * 36.);
        let rim = spike((r - 0.966) * 40.);
        let disc = spike(r * 3.);
        let k = (0.81 * major + 0.44 * minor + 0.75 * rim + 0.43 * disc).min(1.);
        let glow = 0.5 + 0.5 * (12. * a).cos();
        [
            (124. + 131. * k) as u8,
            (158. + 70. * k + 24. * glow) as u8,
            255,
            (43. + 159. * k + 39. * glow) as u8,
        ]
    });
    texture.uv = mesh
        .positions
        .iter()
        .map(|p| Vec2::new(p.x, p.z) / 2.1 + 0.5)
        .collect();
    (mesh, texture)
}

fn strands(frill: bool) -> Mesh {
    let mut mesh = Mesh::default();
    let n = if frill { 6 } else { 29 };
    let sides = if frill { 10 } else { 5 };
    for i in 0..n {
        let a = i as f32 * TAU / n as f32;
        let length = if frill {
            1.49 + 0.22 * (4. * a).cos()
        } else {
            1.74 + 0.42 * (3. * a).cos() + 0.37 * (9. * a).sin()
        };
        for j in 0..=64 {
            let t = j as f32 / 64.;
            let phase = a + if frill {
                3.7 * t
            } else {
                0.49 * t * (a * 2.).cos()
            };
            let d = if frill {
                0.19 + 0.13 * (5. * t + a).sin()
            } else {
                0.85 - 0.35 * t + 0.094 * (11. * t + a).sin() * t
            };
            let axis = vec3(phase.cos(), 0., phase.sin());
            let p = axis * d
                + vec3(
                    0.27 * t * t + 0.13 * t * (8. * t + a).sin(),
                    -length * t + if frill { 0.19 } else { 0.052 },
                    0.13 * t * (8. * t + a).cos(),
                );
            let r = (1. - 0.91 * t)
                * if frill {
                    0.099 + 0.032 * (t * 92. + a).cos()
                } else {
                    0.0065
                };
            let start = mesh.positions.len() as u32;
            for k in 0..sides {
                let b = TAU * k as f32 / sides as f32;
                let twist = phase + 9. * t;
                let u = vec3(twist.cos(), 0., twist.sin());
                let v = u.cross(Vec3::Y);
                let width = if frill { 0.26 } else { 1. };
                mesh.positions
                    .push(p + r * (b.cos() * u + width * b.sin() * v));
                if j > 0 {
                    let (l, h) = (start + k, start + (k + 1) % sides);
                    mesh.triangles
                        .extend([[l - sides, h - sides, h], [l - sides, h, l]]);
                }
            }
        }
    }
    mesh
}

struct Swimmer {
    position: Vec3,
    size: f32,
    tilt: f32,
    phase: f32,
    tint: u32,
    tip: u32,
}

impl Swimmer {
    fn pose(&self, t: f32, trailing: bool) -> Transform {
        let wave = t + self.phase;
        let pulse = (2. * wave).sin();
        let stretch = if trailing {
            (2. * wave - 0.9).sin()
        } else {
            pulse
        };
        let radius = 1. - 0.094 * pulse;
        Transform {
            position: self.position
                + vec3(
                    0.2 * wave.sin(),
                    0.15 * (2. * wave - 1.3).sin() + 0.095 * wave.cos(),
                    0.13 * wave.cos(),
                ) * self.size,
            rotation: vec3(
                -8. + 4. * wave.sin(),
                18. * wave.sin(),
                self.tilt + 5. * wave.cos(),
            ),
            scale: vec3(radius, 1. + 0.105 * stretch, radius) * self.size,
        }
    }
    fn add(&self, s: &mut Scene, parts: &[(Mesh, Option<Arc<Texture>>)], id: usize) {
        let tint = self.tint;
        let tip = self.tip;
        let materials = [
            (
                "Bell",
                Material {
                    opacity: 0.94,
                    use_texture_alpha: true,
                    roughness: 0.24,
                    ..glow(tint, 1.1)
                },
                false,
            ),
            ("Radial organs", glow(tip, 1.9), false),
            (
                "Oral arms",
                Material {
                    opacity: 0.44,
                    ..glow(tint, 1.3)
                },
                true,
            ),
            (
                "Filaments",
                Material {
                    opacity: 0.56,
                    ..glow(tip, 2.15)
                },
                true,
            ),
            ("Marginal lights", glow(tip, 4.2), false),
        ];
        for ((name, material, tail), (mesh, texture)) in materials.into_iter().zip(parts) {
            let o = add(s, &format!("{name} {id}"), mesh.clone(), material, true);
            o.cast_shadow = false;
            o.texture = texture.clone();
            track(o, |p| self.pose(p, tail));
            if tail {
                self.trail(o, if name == "Filaments" { 0.58 } else { 0.35 });
            }
        }
    }

    // The upper strand follows the bell, then the bend travels down the chain.
    fn trail(&self, object: &mut Object, spacing: f32) {
        let weights = object
            .mesh
            .positions
            .iter()
            .map(|p| {
                let t = (-p.y / spacing - 0.28).clamp(0., 3.);
                std::array::from_fn(|i| (1. - (t - i as f32).abs()).max(0.))
            })
            .collect();
        let mut rig = crate::rig::Rig::from_bind(
            std::array::from_fn(|i| Vec3::NEG_Y * spacing * i as f32),
            [None, Some(0), Some(1), Some(2)],
            weights,
        )
        .expect("four linked strand joints");
        for f in 1..=END + 1 {
            let q: [Quat; 4] = std::array::from_fn(|i| {
                let cycle = 2. * (phase(f) + self.phase) - 1.2 * i as f32;
                let amplitude = [0., 0.104, 0.158, 0.193][i];
                Quat::from_rotation_z(amplitude * cycle.cos())
                    * Quat::from_rotation_x(0.5 * amplitude * (cycle + self.phase).sin())
            });
            rig.import_pose(q, Some(f));
        }
        object.base = Some(object.mesh.clone());
        object.rig = Some(rig);
        object.mesh = object.pose(1).expect("valid rest geometry");
    }
}

pub fn drift() -> Scene {
    let mut s = animate(|a| Camera {
        target: vec3(0., -0.21, 0.),
        distance: 9.85 + 0.23 * a.cos(),
        yaw: 0.093 * a.sin(),
        pitch: -0.085 + 0.032 * a.cos(),
        fov: 30.,
    });
    s.sun = vec3(-0.83, 0.88, -0.16);
    s.energy = 0.37;
    s.ambient = 0.055;
    s.background = rgb(0x02142d);
    s.vignette = 0.52;
    s.bloom = 0.57;
    s.fog = 0.022;
    s.lights = vec![
        lamp(vec3(-1.3, 2.75, 0.48), 0x7eeaff, 46., 0.48),
        lamp(vec3(3., 0., 0.7), 0xa279ff, 27., 0.6),
    ];
    let backdrop = add(
        &mut s,
        "Twilight zone",
        Mesh::plane(),
        glow(0xffffff, 0.74),
        false,
    );
    backdrop.cast_shadow = false;
    backdrop.transform = Transform {
        position: vec3(0., 1., -9.),
        scale: vec3(12., 1., 8.),
        rotation: vec3(90., 0., 0.),
    };
    let mut map = paint(512, 320, |x, y| {
        let shaft = 1.05 - 0.27 * (31. * x + 6. * y).sin() - 0.15 * (89. * x + 17. * y).sin();
        let g = (0.98 * (-(x + 0.28 - 0.16 * y).powi(2) * 6.).exp() * (0.42 - 0.65 * y) * shaft)
            .clamp(0., 1.);
        [3, (14. + 95. * g) as u8, (36. + 103. * g) as u8, 255]
    });
    map.project(&backdrop.mesh, 0, 2);
    backdrop.texture = Some(Arc::new(map));
    let mut plankton = Mesh::default();
    for i in 1..=320 {
        let rand = |k: f32| ((k * i as f32).sin() * 411.18).rem_euclid(1.);
        let p = vec3(
            12. * rand(0.8) - 6.,
            8. * rand(1.5) - 4.,
            6.7 * rand(4.71) - 6.,
        );
        pod(
            &mut plankton,
            p,
            Vec3::splat(0.004 + 0.014 * rand(0.54).powi(4)),
            Quat::IDENTITY,
            6,
        );
    }
    let o = add(
        &mut s,
        "Marine snow",
        plankton,
        Material {
            opacity: 0.43,
            ..glow(0x7cdcff, 1.25)
        },
        true,
    );
    o.cast_shadow = false;
    track(o, |p| Transform {
        position: vec3(0.12 * p.cos(), 0.14 * p.sin(), 0.),
        ..Default::default()
    });
    let mut lights = Mesh::default();
    for i in 0..72 {
        let a = TAU * i as f32 / 72.;
        let y = 0.05 * (12. * a).cos();
        let r = 0.948 * (1. + 0.027 * (12. * a).cos());
        pod(
            &mut lights,
            vec3(r * a.cos(), y, r * a.sin()),
            Vec3::splat(if i % 6 == 0 { 0.027 } else { 0.012 }),
            Quat::IDENTITY,
            8,
        );
    }
    let mut organs = Mesh::default();
    for i in 0..6 {
        let a = TAU * i as f32 / 6.;
        pod(
            &mut organs,
            vec3(0.24 * a.cos(), 0.32, 0.24 * a.sin()),
            vec3(0.092, 0.179, 0.087),
            Quat::from_rotation_y(-a) * Quat::from_rotation_z(-0.76),
            20,
        );
    }
    let (canopy, pattern) = bell();
    let parts = [
        (canopy, Some(Arc::new(pattern))),
        (organs, None),
        (strands(true), None),
        (strands(false), None),
        (lights, None),
    ];
    for (i, swimmer) in [
        Swimmer {
            position: vec3(-0.86, 0.59, 0.),
            size: 1.13,
            tilt: -18.,
            phase: 0.3,
            tint: 0x29daff,
            tip: 0xb1faff,
        },
        Swimmer {
            position: vec3(1.91, 0.01, -1.45),
            size: 0.83,
            tilt: 23.,
            phase: 2.4,
            tint: 0xff637e,
            tip: 0xffcd94,
        },
        Swimmer {
            position: vec3(1.05, 2.27, -4.92),
            size: 0.58,
            tilt: -25.,
            phase: 5.8,
            tint: 0x7a83ff,
            tip: 0x88daff,
        },
        Swimmer {
            position: vec3(-3.61, 0.21, -3.21),
            size: 0.47,
            tilt: -29.,
            phase: 1.3,
            tint: 0x4499ff,
            tip: 0x71d2ff,
        },
    ]
    .iter()
    .enumerate()
    {
        swimmer.add(&mut s, &parts, i + 1);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn framing_includes_the_four_swimmers_and_their_trailing_filaments() {
        let mut scene = drift();
        let mut max = Vec2::ZERO;
        for frame in (1..=END).step_by(5) {
            scene.seek(frame).unwrap();
            let camera = scene.camera.view_projection(1.6);
            for obj in scene.objects.iter().skip(2) {
                let matrix = camera * obj.matrix();
                for &p in &obj.mesh.positions {
                    let xy = matrix.project_point3(p).truncate().abs();
                    max = max.max(xy);
                }
            }
        }
        assert!(max.max_element() < 0.98, "{max}");
    }
}
