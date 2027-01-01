//! Rigid collision proxies baked to ordinary transform keys. Only the bake
//! advances a simulation. Timeline seeks and shutter samples read the keys.
use crate::scene::{Interpolation, Keyframes, Object, Scene, Transform, continuous_angles};
use glam::{DMat3, DQuat, DVec3 as V, EulerRot, Vec3};
use serde::{Deserialize, Serialize};

mod contacts;
mod controls;
#[cfg(test)]
mod joint_tests;
mod joints;
mod pendulum;
mod solver;
mod studio;
#[cfg(test)]
mod tests;

use joints::{Binding, Joint, Kind};
pub use pendulum::pendulum;
pub use studio::demo;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
enum Mode {
    #[default]
    Disabled,
    Fixed,
    Animated,
    Dynamic,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
enum Shape {
    #[default]
    Box,
    Sphere,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Body {
    mode: Mode,
    shape: Shape,
    mass: f32,
    velocity: Vec3,
    spin: Vec3,
    gravity: f32,
    floor: bool,
    floor_height: f32,
    restitution: f32,
    friction: f32,
    substeps: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    joint: Option<Joint>,
}
impl Default for Body {
    fn default() -> Self {
        Self {
            mode: Mode::Disabled,
            shape: Shape::Box,
            mass: 1.,
            velocity: Vec3::ZERO,
            spin: Vec3::ZERO,
            gravity: 9.81,
            floor: true,
            floor_height: 0.,
            restitution: 0.25,
            friction: 0.55,
            substeps: 4,
            joint: None,
        }
    }
}

impl Body {
    pub fn fixed_sphere() -> Self {
        Self {
            mode: Mode::Fixed,
            shape: Shape::Sphere,
            ..Self::default()
        }
    }
    pub fn has_joint(&self) -> bool {
        self.joint.is_some()
    }
    pub fn is_disabled(&self) -> bool {
        self.mode == Mode::Disabled
    }
    pub fn accepts_path(&self) -> bool {
        matches!(self.mode, Mode::Disabled | Mode::Animated)
    }
    pub fn is_dynamic(&self) -> bool {
        self.mode == Mode::Dynamic
    }
    pub fn validate(&self) -> Result<(), String> {
        if let Some(joint) = self.joint
            && (!joint.anchor.is_finite() || joint.anchor.abs().max_element() > 1e6)
        {
            return Err("World joint anchor is outside the supported workspace".into());
        }
        if !(0.01..=1000.).contains(&self.mass)
            || !self.velocity.is_finite()
            || self.velocity.abs().max_element() > 1000.
            || !self.spin.is_finite()
            || self.spin.abs().max_element() > 3600.
            || !(-1000.0..=1000.).contains(&self.gravity)
            || !(-100000.0..=100000.).contains(&self.floor_height)
            || !(0.0..=1.).contains(&self.restitution)
            || !(0.0..=2.).contains(&self.friction)
            || !(1..=32).contains(&self.substeps)
        {
            return Err("Invalid rigid body settings".into());
        }
        Ok(())
    }
}

// Cap output allocation separately from simulation work. Fast bodies may
// require many more substeps than an ordinary settling contact.
const MAX_ACTORS: usize = 128;
const MAX_KEYS: usize = 200_000;
const MAX_STEPS: usize = 500_000;
const MAX_PAIRS: usize = 12_000_000;
const MAX_CONTACTS: usize = 2_000_000;
const MIN_HALF: f64 = 0.0001;

#[derive(Default)]
struct Budget {
    steps: usize,
    pairs: usize,
    contacts: usize,
}

fn rotation(t: Transform) -> DQuat {
    let r = t.rotation.as_dvec3() * (std::f64::consts::PI / 180.);
    DQuat::from_euler(EulerRot::ZYX, r.z, r.y, r.x)
}

struct Actor {
    index: usize,
    body: Body,
    start: Transform,
    offset: V,
    half: V,
    radius: f64,
    center: V,
    orientation: DQuat,
    axes: DMat3,
    extent: V,
    inv_mass: f64,
    inv_inertia: V,
    world_inertia: DMat3,
    binding: Option<Binding>,
    velocity: V,
    omega: V,
    keys: Keyframes,
}
impl Actor {
    fn from_mesh(index: usize, o: &Object) -> Result<Self, String> {
        let body = o.body;
        body.validate()?;
        if o.rig.is_some() {
            return Err(format!(
                "Bake the pose on {} before using a rigid collider",
                o.name
            ));
        }
        if body.mode == Mode::Fixed && !o.keys.is_empty() {
            return Err(format!(
                "{} has transform keys. Use an animated collider",
                o.name
            ));
        }
        let start = o.at(1);
        if o.keys.values().any(|k| k.scale != start.scale) {
            return Err(format!(
                "{} has animated scale. Rigid colliders require constant scale",
                o.name
            ));
        }
        let scale = start.scale.as_dvec3();
        let points = o.mesh.positions.iter().map(|p| p.as_dvec3() * scale);
        let (low, high) = points.clone().fold(
            (V::splat(f64::INFINITY), V::splat(f64::NEG_INFINITY)),
            |(lo, hi), v| (lo.min(v), hi.max(v)),
        );
        let offset = (low + high) * 0.5;
        let half = match body.shape {
            Shape::Sphere => V::splat(points.map(|p| p.distance(offset)).fold(0., f64::max)),
            Shape::Box => (high - low) * 0.5,
        };
        if half.min_element() < MIN_HALF
            || half.max_element() > 100000.
            || offset.abs().max_element() > 1e6
        {
            return Err(format!(
                "{} needs a bounded collider with thickness. Use a solid mesh or the floor option",
                o.name
            ));
        }
        let mut actor = Self::new(index, body, start, offset, half);
        if body.is_dynamic()
            && let Some(joint) = body.joint
        {
            actor.bind(joint).map_err(|e| format!("{} · {e}", o.name))?;
        }
        Ok(actor)
    }
    fn new(index: usize, body: Body, start: Transform, offset: V, half: V) -> Self {
        let orientation = rotation(start);
        let inv_mass = if body.is_dynamic() {
            1. / body.mass as f64
        } else {
            0.
        };
        let h2 = half * half;
        let inv_inertia = match body.shape {
            Shape::Sphere => V::splat(2.5 * inv_mass / h2.x),
            Shape::Box => V::new(h2.y + h2.z, h2.z + h2.x, h2.x + h2.y).recip() * (3. * inv_mass),
        };
        let mut a = Self {
            index,
            body,
            start,
            offset,
            half,
            orientation,
            inv_mass,
            inv_inertia,
            center: start.position.as_dvec3() + orientation * offset,
            radius: if body.shape == Shape::Sphere {
                half.x
            } else {
                half.length()
            },
            axes: DMat3::IDENTITY,
            world_inertia: DMat3::ZERO,
            binding: None,
            extent: half,
            velocity: if body.is_dynamic() {
                body.velocity.as_dvec3()
            } else {
                V::ZERO
            },
            omega: if body.is_dynamic() {
                body.spin.as_dvec3() * (std::f64::consts::PI / 180.)
            } else {
                V::ZERO
            },
            keys: Keyframes::default(),
        };
        a.update_basis();
        a
    }
    fn update_basis(&mut self) {
        self.axes = DMat3::from_quat(self.orientation);
        self.world_inertia =
            self.axes * DMat3::from_diagonal(self.inv_inertia) * self.axes.transpose();
        if self.body.shape == Shape::Box {
            self.extent = self.axes.x_axis.abs() * self.half.x
                + self.axes.y_axis.abs() * self.half.y
                + self.axes.z_axis.abs() * self.half.z;
        }
    }
    fn set_target(&mut self, t: Transform, fps: f64) {
        let q = rotation(t);
        self.velocity = (t.position.as_dvec3() + q * self.offset - self.center) * fps;
        let delta = q * self.orientation.conjugate();
        self.omega = if delta.w < 0. { -delta } else { delta }.to_scaled_axis() * fps;
    }
    fn step(&mut self, dt: f64) -> Result<(), String> {
        if self.body.mode == Mode::Fixed {
            return Ok(());
        }
        if let Some(binding) = self.binding {
            return self.step_joint(binding, dt);
        }
        let gravity = if self.body.is_dynamic() {
            self.body.gravity as f64
        } else {
            0.
        };
        self.center += self.velocity * dt;
        self.center.y -= gravity * dt * dt * 0.5;
        self.velocity.y -= gravity * dt;
        self.orientation =
            (DQuat::from_scaled_axis(self.omega * dt) * self.orientation).normalize();
        self.update_basis();
        Ok(())
    }
    fn key(&mut self, frame: u32) -> Result<(), String> {
        let mut pose = self.start;
        if frame > 1 {
            let (z, y, x) = self.orientation.to_euler(EulerRot::ZYX);
            let angles = V::new(x, y, z).as_vec3() * (180. / std::f32::consts::PI);
            pose.rotation = continuous_angles(angles, self.keys[&(frame - 1)].rotation);
            pose.position = (self.center - self.orientation * self.offset).as_vec3();
        }
        if !pose.valid() {
            return Err(format!(
                "Rigid body left the supported workspace at frame {frame}"
            ));
        }
        self.keys.insert(frame, pose);
        Ok(())
    }
}

pub fn bake(scene: &mut Scene) -> Result<(), String> {
    bake_with(scene, |_| true)
}

/// The progress callback receives each completed frame number including one.
/// Staged keys are discarded if the callback cancels or any check fails.
pub fn bake_with(scene: &mut Scene, progress: impl Fn(u32) -> bool) -> Result<(), String> {
    scene.validate()?;
    if scene.end < 2 {
        return Err("Set a range of at least two frames".into());
    }
    let active = scene
        .objects
        .iter()
        .enumerate()
        .filter(|(_, o)| !o.body.is_disabled());
    let dynamic = active.clone().filter(|(_, o)| o.body.is_dynamic()).count();
    if dynamic == 0 {
        return Err("Choose a dynamic body first".into());
    }
    if active.clone().count() > MAX_ACTORS || dynamic * scene.end as usize > MAX_KEYS {
        return Err(format!(
            "Limit the bake to {MAX_ACTORS} colliders and {MAX_KEYS} dynamic keys"
        ));
    }
    // Slot zero is the stationary plane used for per-body floor contacts.
    let mut actors = vec![Actor::new(
        usize::MAX,
        Body::default(),
        Transform::default(),
        V::ZERO,
        V::ONE,
    )];
    for (index, o) in active {
        actors.push(Actor::from_mesh(index, o)?);
    }
    let mut budget = Budget::default();
    let mut solver = solver::Solver::default();
    for frame in 1..=scene.end {
        if frame > 1 {
            solver.advance(&mut actors, scene, frame, &mut budget)?;
        }
        for actor in &mut actors[1..] {
            if actor.body.is_dynamic() {
                actor.key(frame)?;
            }
        }
        if !progress(frame) {
            return Err("Physics bake cancelled".into());
        }
    }
    // Only dynamic tracks change. Do not seek, deform, or touch the camera.
    for actor in actors.into_iter().skip(1).filter(|a| a.body.is_dynamic()) {
        let o = &mut scene.objects[actor.index];
        o.transform = actor.keys[&scene.frame];
        o.keys = actor.keys;
        o.shutter_cuts = Default::default();
        o.timing = Default::default();
        o.interpolation = Interpolation::Linear;
    }
    Ok(())
}

pub fn cloth_spheres(scene: &Scene) -> Result<Vec<crate::cloth::Sphere>, String> {
    let mut spheres = Vec::new();
    for (i, o) in scene.objects.iter().enumerate() {
        if o.body.mode == Mode::Fixed && o.body.shape == Shape::Sphere {
            if !o.keys.is_empty() {
                return Err(format!(
                    "Remove the transform keys on {} to use it as a fixed cloth collider. Animated colliders do not affect cloth.",
                    o.name
                ));
            }
            if spheres.len() >= 32 {
                return Err("Use at most 32 fixed spheres for cloth".into());
            }
            let actor = Actor::from_mesh(i, o)?;
            spheres.push(crate::cloth::Sphere {
                center: actor.center.as_vec3(),
                radius: actor.radius as f32,
            });
        }
    }
    Ok(spheres)
}

#[test]
fn keyed_fixed_cloth_collider_explains_how_to_keep_collisions() {
    let mut scene = Scene::empty();
    let mut o = Object::new("Sample ball", crate::mesh::Mesh::sphere(), true);
    o.body = Body::fixed_sphere();
    o.keys.insert(1, o.transform);
    scene.objects.push(o);
    let message = cloth_spheres(&scene).unwrap_err();
    assert!(
        message.contains("Sample ball") && message.contains("Remove") && message.contains("keys"),
        "{message}"
    );
    scene.objects[0].keys.clear();
    assert_eq!(cloth_spheres(&scene).unwrap().len(), 1);
}
