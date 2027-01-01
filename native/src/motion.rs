//! A baked walking study. As in src/kinematics/gait_cycle.js, stance uses
//! a fixed world-space pivot and the pelvis drives a two-link leg solver.
use crate::mesh::Mesh;
use crate::scene::{Camera, Light, Material, Object, Scene, Transform};
use glam::{EulerRot, Quat, Vec3, vec3};
use std::f32::consts::{PI, TAU};

pub(crate) const FPS: u32 = 30;
const STRIDES: u32 = 8;
const FRAMES: u32 = STRIDES * FPS;
const ANGLE: f32 = TAU / STRIDES as f32;
const RADIUS: f32 = 1.2 / ANGLE;
pub(crate) const THIGH: f32 = 0.433;
pub(crate) const SHIN: f32 = 0.424;
pub(crate) const HEEL: f32 = -0.061;
pub(crate) const TOE: f32 = 0.177;
pub(crate) const ANKLE: f32 = 0.075;
pub(crate) const TOE_OFF: f32 = 0.60;

#[derive(Clone, Copy)]
struct Pivot {
    p: Vec3,
    q: Quat,
}

impl Pivot {
    fn offset(self, p: Vec3, q: Quat) -> Self {
        Self {
            p: self.p + self.q * p,
            q: self.q * q,
        }
    }

    fn towards(start: Vec3, end: Vec3, heading: Quat) -> Self {
        let q = Quat::from_rotation_arc(Vec3::NEG_Y, (end - start).normalize()) * heading;
        Self { p: start, q }
    }

    fn transform(self, previous: Option<&Transform>) -> Transform {
        let (z, y, x) = self.q.normalize().to_euler(EulerRot::ZYX);
        let mut rotation = vec3(x, y, z);
        if let Some(prev) = previous {
            // Pick the nearest equivalent Euler angles as the walker turns through 360°.
            let old = prev.rotation * (PI / 180.);
            let nearest = |r: Vec3| r + ((old - r) / TAU).round() * TAU;
            let a = nearest(rotation);
            let b = nearest(vec3(x + PI, PI - y, z + PI));
            rotation = if old.distance_squared(a) < old.distance_squared(b) {
                a
            } else {
                b
            };
        }
        Transform {
            position: self.p,
            rotation: rotation * (180. / PI),
            ..Default::default()
        }
    }
}

fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

fn foot(time: f32, side: f32) -> Pivot {
    let shift = if side < 0. { 0.5 } else { 0. };
    let step = (time + shift).floor() - shift;
    let t = time - step;
    let swing = ((t - TOE_OFF) / (1. - TOE_OFF)).clamp(0., 1.);
    let pitch = if t <= TOE_OFF {
        // Roll through four complete heel-contact intervals at the authored frame rate.
        -0.235 * (1. - smooth(t / (4. / FPS as f32)))
            + 0.575 * smooth((t - 0.345) / (TOE_OFF - 0.345))
    } else {
        0.575 - 0.81 * smooth(swing / 0.9)
    };
    let heading = Quat::from_rotation_y(-ANGLE * (step + 0.241 + smooth(swing)));
    let contact = if pitch < 0. { HEEL } else { TOE };
    let lift = 0.076 * (PI * swing).sin() * (1. + 0.2 * (PI * swing).cos());
    let anchor = heading * vec3(RADIUS + 0.082 * side, lift, contact);
    let q = heading * Quat::from_rotation_x(pitch);
    Pivot {
        p: anchor - q * vec3(0., -ANKLE, contact),
        q,
    }
}

fn knee(hip: Vec3, ankle: Vec3, forward: Vec3) -> Vec3 {
    let axis = (ankle - hip).normalize();
    let pole = (forward - axis * axis.dot(forward)).normalize();
    let d = hip.distance(ankle);
    let reach = (d * d + THIGH * THIGH - SHIN * SHIN) / (2. * d);
    let bend = (THIGH * THIGH - reach * reach).max(0.).sqrt();
    hip + axis * reach + pole * bend
}

// Millimetre sections: height, half-width, half-depth, forward offset.
// A single shared vertex closes each pole.
fn carve(sections: &[[f32; 4]], sides: u32) -> Mesh {
    let mut mesh = Mesh::default();
    let mut last = None;
    for &[y, rx, rz, z] in sections {
        let base = mesh.positions.len() as u32;
        let count = if rx == 0. { 1 } else { sides };
        for i in 0..count {
            let (s, c) = (TAU * i as f32 / sides as f32).sin_cos();
            mesh.positions.push(vec3(rx * c, y, z + rz * s) * 0.001);
        }
        if let Some((old, n)) = last {
            for i in 0..sides {
                let a = old + i % n;
                let b = base + i % count;
                let c = base + (i + 1) % count;
                let d = old + (i + 1) % n;
                if b != c {
                    mesh.triangles.push([a, b, c]);
                }
                if d != a {
                    mesh.triangles.push([a, c, d]);
                }
            }
        }
        last = Some((base, count));
    }
    mesh
}

fn ball(r: f32) -> Mesh {
    let mut sections = vec![[-r, 0., 0., 0.]];
    for i in 1..14 {
        let (s, c) = (i as f32 * PI / 14.).sin_cos();
        sections.push([-r * c, r * s, r * s, 0.]);
    }
    sections.push([r, 0., 0., 0.]);
    carve(&sections, 24)
}

fn pin(r: f32, side: f32) -> Mesh {
    let mut mesh = carve(
        &[
            [0.86 * r, 0., 0., 0.],
            [0.86 * r, 0.42 * r, 0.42 * r, 0.],
            [1.01 * r, 0.42 * r, 0.42 * r, 0.],
            [1.05 * r, 0.36 * r, 0.36 * r, 0.],
            [1.05 * r, 0., 0., 0.],
        ],
        24,
    );
    for p in &mut mesh.positions {
        *p = vec3(side * p.y, -side * p.x, p.z);
    }
    mesh
}

fn mat(color: Vec3, roughness: f32, metallic: f32) -> Material {
    Material {
        color,
        roughness,
        metallic,
        ..Default::default()
    }
}

fn maple() -> Material {
    Material {
        pattern: 1,
        frequency: 8.,
        contrast: 0.38,
        ..mat(vec3(0.86, 0.53, 0.265), 0.38, 0.)
    }
}

fn walnut() -> Material {
    Material {
        pattern: 1,
        frequency: 7.,
        contrast: 0.32,
        ..mat(vec3(0.21, 0.072, 0.031), 0.43, 0.)
    }
}

fn brass() -> Material {
    mat(vec3(0.95, 0.54, 0.16), 0.27, 0.74)
}
fn enamel() -> Material {
    mat(vec3(0.016, 0.255, 0.245), 0.28, 0.13)
}

struct Figure<'a> {
    scene: &'a mut Scene,
    index: usize,
    frame: u32,
}

impl Figure<'_> {
    fn part(
        &mut self,
        side: f32,
        name: &str,
        pivot: Pivot,
        material: Material,
        shape: impl FnOnce() -> Mesh,
    ) {
        if self.frame == 1 {
            let prefix = if side < 0. {
                "Left "
            } else if side > 0. {
                "Right "
            } else {
                ""
            };
            let mut object = Object::new(&format!("{prefix}{name}"), shape(), true);
            object.material = material;
            self.scene.objects.push(object);
        }
        let object = &mut self.scene.objects[self.index];
        let key = pivot.transform(object.keys.last_key_value().map(|(_, key)| key));
        object.keys.insert(self.frame, key);
        self.index += 1;
    }

    fn hinge(&mut self, side: f32, names: (&str, &str), pivot: Pivot, radius: f32) {
        self.part(side, names.0, pivot, walnut(), || ball(radius));
        self.part(side, names.1, pivot, brass(), || pin(radius, side));
    }

    fn torso(&mut self, pelvis: Pivot, chest: Pivot, head: Pivot) {
        self.part(0., "Pelvis", pelvis, maple(), || {
            carve(
                &[
                    [-49., 0., 0., -3.],
                    [-45., 64., 56., -4.],
                    [-23., 101., 78., -6.],
                    [10., 127., 96., -10.],
                    [45., 142., 102., -10.],
                    [73., 142., 98., -9.],
                    [102., 128., 86., -6.],
                    [113., 109., 75., -2.],
                    [115., 0., 0., 0.],
                ],
                40,
            )
        });
        self.part(0., "Waist joint", chest, walnut(), || ball(83.));
        self.part(0., "Waist band", pelvis, enamel(), || {
            carve(
                &[
                    [98., 0., 0., 0.],
                    [98., 132., 90., -6.],
                    [101., 134., 91., -6.],
                    [123., 120., 84., -3.],
                    [126., 114., 80., -2.],
                    [126., 0., 0., 0.],
                ],
                40,
            )
        });
        self.part(0., "Rib cage", chest, maple(), || {
            carve(
                &[
                    [26., 0., 0., 0.],
                    [27., 92., 67., 0.],
                    [33., 111., 79., 0.],
                    [55., 116., 83., 0.],
                    [103., 130., 94., 2.],
                    [152., 153., 110., 5.],
                    [195., 168., 119., 8.],
                    [232., 173., 119., 9.],
                    [265., 167., 109., 5.],
                    [286., 149., 94., 0.],
                    [303., 123., 85., -3.],
                    [323., 82., 67., -4.],
                    [328., 49., 49., -2.],
                    [328., 0., 0., 0.],
                ],
                48,
            )
        });
        self.part(0., "Collar", chest, enamel(), || {
            carve(
                &[
                    [322., 0., 0., 0.],
                    [322., 85., 70., -4.],
                    [325., 85., 70., -4.],
                    [336., 64., 57., 0.],
                    [336., 0., 0., 0.],
                ],
                36,
            )
        });
        self.part(0., "Neck", chest, walnut(), || {
            carve(
                &[
                    [323., 0., 0., 0.],
                    [323., 49., 49., 0.],
                    [383., 46., 46., 0.],
                    [403., 34., 34., 0.],
                    [409., 0., 0., 0.],
                ],
                32,
            )
        });
        self.part(0., "Head", head, maple(), || {
            carve(
                &[
                    [-8., 0., 0., 28.],
                    [-4., 35., 52., 30.],
                    [12., 56., 73., 25.],
                    [40., 74., 93., 17.],
                    [78., 87., 108., 10.],
                    [118., 93., 114., 5.],
                    [150., 91., 111., 2.],
                    [175., 81., 99., 0.],
                    [198., 63., 74., -1.],
                    [212., 37., 43., -2.],
                    [218., 0., 0., -2.],
                ],
                48,
            )
        });
    }

    fn leg(&mut self, side: f32, heading: Quat, hip: Vec3, ankle: Pivot) {
        let joint = knee(hip, ankle.p, heading * vec3(side * 0.08, 0., 1.));
        let thigh = Pivot::towards(hip, joint, heading);
        let shin = Pivot::towards(joint, ankle.p, heading);
        self.part(side, "hip", thigh, walnut(), || ball(65.));
        self.part(side, "thigh", thigh, maple(), || {
            carve(
                &[
                    [-404., 0., 0., 0.],
                    [-400., 42., 43., 1.],
                    [-386., 54., 55., 2.],
                    [-328., 58., 67., 7.],
                    [-224., 71., 78., 8.],
                    [-142., 77., 85., 9.],
                    [-89., 76., 81., 6.],
                    [-52., 65., 68., 1.],
                    [-45., 48., 52., 0.],
                    [-45., 0., 0., 0.],
                ],
                32,
            )
        });
        self.hinge(side, ("knee", "knee pin"), shin, 54.);
        self.part(side, "shin", shin, maple(), || {
            carve(
                &[
                    [-397., 0., 0., 0.],
                    [-396., 30., 33., 0.],
                    [-367., 34., 39., 0.],
                    [-289., 41., 47., -3.],
                    [-207., 53., 62., -9.],
                    [-140., 59., 68., -11.],
                    [-94., 57., 62., -7.],
                    [-49., 47., 51., -3.],
                    [-36., 45., 47., 0.],
                    [-36., 0., 0., 0.],
                ],
                32,
            )
        });
        self.part(side, "ankle", ankle, walnut(), || ball(41.));
        self.part(side, "foot", ankle, maple(), || {
            carve(
                &[
                    [-62., 0., 0., 58.],
                    [-62., 47., 119., 58.],
                    [-49., 48., 118., 58.],
                    [-34., 47., 110., 52.],
                    [-24., 45., 80., 27.],
                    [-9., 41., 59., 10.],
                    [0., 31., 40., 0.],
                    [2., 0., 0., 0.],
                ],
                36,
            )
        });
        self.part(side, "sole", ankle, enamel(), || {
            carve(
                &[
                    [-75., 0., 0., 58.],
                    [-75., 46., 119., 58.],
                    [-73., 48., 119., 58.],
                    [-62., 48., 119., 58.],
                    [-60., 46., 118., 58.],
                    [-60., 0., 0., 58.],
                ],
                36,
            )
        });
    }

    fn arm(&mut self, side: f32, chest: Pivot, phase: f32) {
        let swing = side * (phase - 0.16).cos();
        let upper = chest.offset(
            vec3(side * 0.192, 0.261, 0.),
            Quat::from_rotation_z(side * 0.127) * Quat::from_rotation_x(0.09 + 0.39 * swing),
        );
        let lower = upper.offset(
            Vec3::NEG_Y * 0.302,
            Quat::from_rotation_x(-0.38 + 0.09 * swing),
        );
        let hand = lower.offset(Vec3::NEG_Y * 0.25, Quat::from_rotation_x(0.09));
        self.hinge(side, ("shoulder", "shoulder pin"), upper, 58.);
        self.part(side, "upper arm", upper, maple(), || {
            carve(
                &[
                    [-272., 0., 0., 0.],
                    [-272., 34., 35., 0.],
                    [-243., 39., 40., 1.],
                    [-169., 48., 54., 2.],
                    [-111., 54., 57., 3.],
                    [-75., 53., 55., 1.],
                    [-42., 44., 45., 0.],
                    [-41., 0., 0., 0.],
                ],
                28,
            )
        });
        self.hinge(side, ("elbow", "elbow pin"), lower, 41.);
        self.part(side, "forearm", lower, maple(), || {
            carve(
                &[
                    [-229., 0., 0., 0.],
                    [-228., 27., 30., 0.],
                    [-181., 31., 34., 0.],
                    [-121., 42., 43., 0.],
                    [-78., 46., 49., -1.],
                    [-52., 43., 46., 0.],
                    [-29., 32., 35., 0.],
                    [-29., 0., 0., 0.],
                ],
                28,
            )
        });
        self.part(side, "cuff", lower, enamel(), || {
            carve(
                &[
                    [-232., 0., 0., 0.],
                    [-232., 30., 33., 0.],
                    [-209., 32., 36., 0.],
                    [-206., 30., 34., 0.],
                    [-206., 0., 0., 0.],
                ],
                28,
            )
        });
        self.part(side, "wrist", hand, walnut(), || ball(30.));
        self.part(side, "hand", hand, maple(), || {
            carve(
                &[
                    [-147., 0., 0., -6.],
                    [-142., 14., 24., -5.],
                    [-125., 21., 35., -3.],
                    [-83., 25., 43., 0.],
                    [-54., 26., 43., 0.],
                    [-21., 22., 30., 0.],
                    [-20., 0., 0., 0.],
                ],
                24,
            )
        });
        let thumb = hand.offset(
            vec3(-side * 0.014, -0.053, 0.032),
            Quat::from_rotation_x(-0.46),
        );
        self.part(side, "thumb", thumb, maple(), || {
            carve(
                &[
                    [-59., 0., 0., 0.],
                    [-50., 12., 12., 0.],
                    [-18., 14., 15., 0.],
                    [0., 13., 14., 0.],
                    [7., 0., 0., 0.],
                ],
                16,
            )
        });
    }
}

fn pose(scene: &mut Scene, frame: u32) {
    let time = (frame - 1) as f32 / FPS as f32;
    let phase = TAU * time;
    let theta = ANGLE * time;
    let heading = Quat::from_rotation_y(-theta);
    let (s, c) = phase.sin_cos();
    let height = 0.906 - 0.015 * (2. * phase - 0.38).cos();
    let pelvis = Pivot {
        p: heading * vec3(RADIUS + 0.026 * s, height, 0.),
        q: heading * Quat::from_rotation_y(-0.10 * c) * Quat::from_rotation_z(0.044 * s),
    };
    let chest = Pivot {
        p: pelvis.p + pelvis.q * Vec3::Y * 0.15,
        q: heading
            * Quat::from_rotation_y(0.135 * (phase - 0.1).cos())
            * Quat::from_rotation_z(-0.036 * s)
            * Quat::from_rotation_x(0.064),
    };
    let head = Pivot {
        p: chest.p + chest.q * Vec3::Y * 0.39,
        q: heading
            * Quat::from_rotation_y(-0.12 + 0.025 * c)
            * Quat::from_rotation_x(0.022 * (2. * phase).cos()),
    };
    let camera = Camera {
        target: heading * vec3(RADIUS, 0.84, 0.085),
        yaw: -theta - 1.06,
        pitch: 0.16,
        distance: 4.12,
        fov: 28.,
    };
    scene.camera_keys.insert(frame, camera);
    let mut figure = Figure {
        scene,
        index: 0,
        frame,
    };
    figure.torso(pelvis, chest, head);
    for side in [-1., 1.] {
        let hip = pelvis.p + pelvis.q * Vec3::X * (side * 0.091);
        figure.leg(side, heading, hip, foot(time, side));
        figure.arm(side, chest, phase);
    }
}

fn stage(scene: &mut Scene) {
    let mut add = |name: &str, mesh: Mesh, material: Material| {
        let mut part = Object::new(name, mesh, true);
        part.cast_shadow = name != "Cyclorama";
        part.material = material;
        scene.objects.push(part);
    };
    let r = RADIUS * 1000.;
    add(
        "Cyclorama",
        carve(
            &[
                [-86., 0., 0., 0.],
                [-86., 3750., 3750., 0.],
                [-73., 3950., 3950., 0.],
                [-28., 4110., 4110., 0.],
                [72., 4300., 4300., 0.],
                [230., 4460., 4460., 0.],
                [432., 4560., 4560., 0.],
                [730., 4610., 4610., 0.],
                [2550., 4610., 4610., 0.],
            ],
            144,
        ),
        mat(vec3(0.078, 0.118, 0.157), 0.82, 0.),
    );
    add(
        "Plinth",
        carve(
            &[
                [-86., 0., 0., 0.],
                [-86., 2470., 2470., 0.],
                [-76., 2490., 2490., 0.],
                [-50., 2490., 2490., 0.],
                [-35., 2470., 2470., 0.],
                [-35., 0., 0., 0.],
            ],
            160,
        ),
        mat(vec3(0.028, 0.049, 0.06), 0.57, 0.16),
    );
    add(
        "Slate stage",
        carve(
            &[
                [-35., 0., 0., 0.],
                [-35., 2465., 2465., 0.],
                [-16., 2465., 2465., 0.],
                [-3., 2457., 2457., 0.],
                [0., 2440., 2440., 0.],
                [0., 0., 0., 0.],
            ],
            160,
        ),
        mat(vec3(0.182, 0.237, 0.277), 0.76, 0.),
    );
    for (label, radius) in [("Inner inlay", r - 352.), ("Outer inlay", r + 352.)] {
        add(
            label,
            carve(
                &[
                    [0.6, radius + 4., radius + 4., 0.],
                    [0.6, radius - 4., radius - 4., 0.],
                ],
                160,
            ),
            brass(),
        );
    }
    let mut marks = Mesh::default();
    for i in 0..64 {
        let a = TAU * i as f32 / 64.;
        let start = RADIUS - 0.372;
        let end = start - if i % 4 == 0 { 0.075 } else { 0.031 };
        let offset = marks.positions.len() as u32;
        for (x, z) in [(start, -0.005), (end, -0.005), (end, 0.005), (start, 0.005)] {
            marks
                .positions
                .push(Quat::from_rotation_y(a) * vec3(x, 0.0007, z));
        }
        marks.triangles.extend([
            [offset, offset + 1, offset + 2],
            [offset, offset + 2, offset + 3],
        ]);
    }
    add(
        "Stride divisions",
        marks,
        mat(vec3(0.58, 0.68, 0.66), 0.6, 0.),
    );
}

pub fn walk() -> Scene {
    let mut scene = Scene::empty();
    scene.grid = false;
    scene.end = FRAMES;
    scene.fps = FPS;
    scene.sun = vec3(-0.70, 0.93, 0.54).normalize();
    scene.energy = 3.18;
    scene.ambient = 0.31;
    scene.background = vec3(0.06, 0.105, 0.147);
    let mut light = Light::new(Vec3::ZERO, false, 1.);
    light.position = vec3(0., 2.41, 0.);
    light.power = 51.;
    light.radius = 0.42;
    light.color = vec3(1., 0.90, 0.78);
    scene.lights.push(light);
    for frame in 1..=FRAMES {
        pose(&mut scene, frame);
    }
    stage(&mut scene);
    scene.seek(1).unwrap();
    scene
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part<'a>(scene: &'a Scene, name: &str) -> &'a Object {
        scene.objects.iter().find(|o| o.name == name).unwrap()
    }

    #[test]
    fn finite_editable_walk_wraps_on_the_next_sample() {
        let mut scene = walk();
        scene.validate().unwrap();
        assert!(scene.objects.len() < 80);
        assert!(
            scene
                .objects
                .iter()
                .map(|o| o.mesh.triangles.len())
                .sum::<usize>()
                < 120_000
        );
        for item in scene.objects.iter().filter(|o| !o.keys.is_empty()) {
            assert_eq!(item.keys.len(), FRAMES as usize);
            assert!(item.keys.values().all(|t| t.matrix().is_finite()));
        }
        let start = part(&scene, "Pelvis").transform.position;
        scene.seek(1 + FRAMES / 2).unwrap();
        assert!(start.distance(part(&scene, "Pelvis").transform.position) > 2.9);
        scene.seek(1).unwrap();
        pose(&mut scene, FRAMES + 1);
        for item in &scene.objects {
            assert!(
                item.matrix()
                    .abs_diff_eq(item.at(FRAMES + 1).matrix(), 0.0001),
                "{}",
                item.name
            );
        }
        assert!(
            scene
                .camera
                .eye()
                .distance(scene.camera_keys[&(FRAMES + 1)].eye())
                < 1e-5
        );
    }

    #[test]
    fn planted_heel_and_toe_do_not_slide() {
        let scene = walk();
        for (side, offset) in [("Left", 15), ("Right", 0)] {
            let sole = part(&scene, &format!("{side} sole"));
            let shin = part(&scene, &format!("{side} shin"));
            let thigh = part(&scene, &format!("{side} thigh"));
            for frame in 1..=FRAMES {
                let phase = (frame - 1 + offset) % FPS;
                let foot = sole.at(frame).matrix();
                let knee = shin.at(frame).position;
                let hip = thigh.at(frame).position;
                assert!((hip.distance(knee) - THIGH).abs() < 1e-5);
                assert!((knee.distance(sole.at(frame).position) - SHIN).abs() < 1e-5);
                let lowest = sole
                    .mesh
                    .positions
                    .iter()
                    .map(|v| foot.transform_point3(*v).y)
                    .fold(f32::INFINITY, f32::min);
                assert!(lowest >= -1e-5);
                if phase <= 18 {
                    assert!(lowest.abs() < 1e-5);
                } else {
                    assert!(lowest > 0.001);
                }
                if phase < 18 {
                    let z = if phase < 4 { HEEL } else { TOE };
                    let pivot = vec3(0., -ANKLE, z);
                    let point = foot.transform_point3(pivot);
                    let next = sole.at(frame % FRAMES + 1).matrix().transform_point3(pivot);
                    assert!(
                        point.y.abs() < 1e-5 && point.distance(next) < 1e-5,
                        "{side} contact at frame {frame}: {point} then {next}"
                    );
                }
            }
        }
    }
}
