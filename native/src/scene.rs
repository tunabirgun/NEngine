use crate::mesh::Mesh;
pub use crate::texture::Texture;
use glam::{EulerRot, Mat4, Quat, Vec2, Vec3};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};

mod timing;
pub use timing::Timing;

/// History snapshots and the render worker share track data until a key changes.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(transparent)]
pub struct Keyframes(Arc<BTreeMap<u32, Transform>>);
impl std::ops::Deref for Keyframes {
    type Target = BTreeMap<u32, Transform>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for Keyframes {
    fn deref_mut(&mut self) -> &mut Self::Target {
        Arc::make_mut(&mut self.0)
    }
}

/// Frames whose incoming interval contains an imported STEP change.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ShutterCuts(Arc<Vec<u32>>);
impl ShutterCuts {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn contains(&self, frame: u32) -> bool {
        self.0.binary_search(&frame).is_ok()
    }
    pub fn exposure_next<T>(
        &self,
        keys: &BTreeMap<u32, T>,
        frame: u32,
        seam: bool,
        closes_loop: impl FnOnce(&T, &T) -> bool,
    ) -> Option<u32> {
        // Shortening the playback range leaves later keys in the track.
        // At frame one the sampler always returns the earliest keyed value.
        if seam
            && !keys
                .first_key_value()
                .zip(keys.get(&(frame + 1)))
                .is_some_and(|((_, first), end)| closes_loop(first, end))
        {
            // A mixed STEP track has no authored transition back to frame one.
            return self.is_empty().then_some(1);
        }
        (!self.contains(frame + 1)).then_some(frame + 1)
    }
    pub fn push(&mut self, frame: u32) {
        debug_assert!(self.0.last().is_none_or(|&last| last < frame));
        Arc::make_mut(&mut self.0).push(frame);
    }
    pub fn remove(&mut self, frame: u32) {
        if let Ok(i) = self.0.binary_search(&frame) {
            Arc::make_mut(&mut self.0).remove(i);
        }
    }
    pub fn move_key(&mut self, from: u32, to: u32) {
        if self.contains(from) {
            self.remove(from);
            if let Err(i) = self.0.binary_search(&to) {
                Arc::make_mut(&mut self.0).insert(i, to);
            }
        }
    }
    pub fn validate<T>(&self, keys: &BTreeMap<u32, T>) -> Result<(), String> {
        if self.0.len() > keys.len()
            || self.0.windows(2).any(|f| f[0] >= f[1])
            || self.0.iter().any(|f| !keys.contains_key(f))
        {
            return Err("Invalid STEP frames for animation keys".into());
        }
        Ok(())
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        if !self.is_empty() && seen.insert(Arc::as_ptr(&self.0).cast()) {
            self.0.capacity() * size_of::<u32>()
        } else {
            0
        }
    }
}

pub(crate) fn same_degrees(first: Vec3, end: Vec3) -> bool {
    first + ((end - first) / 360.).round() * 360. == end
}

/// Choose the closest equivalent ZYX Euler representation in degrees.
pub fn continuous_angles(r: Vec3, previous: Vec3) -> Vec3 {
    let nearest = |a: Vec3| a + ((previous - a) / 360.).round() * 360.;
    let a = nearest(r);
    let b = nearest(Vec3::new(r.x + 180., 180. - r.y, r.z + 180.));
    if a.distance_squared(previous) <= b.distance_squared(previous) {
        a
    } else {
        b
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Transform {
    pub position: Vec3,
    pub rotation: Vec3,
    pub scale: Vec3,
}
impl Default for Transform {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            rotation: Vec3::ZERO,
            scale: Vec3::ONE,
        }
    }
}
impl Transform {
    fn closes_loop(&self, end: &Self) -> bool {
        self.position == end.position
            && self.scale == end.scale
            && same_degrees(self.rotation, end.rotation)
    }
    pub fn matrix(self) -> Mat4 {
        let r = self.rotation * std::f32::consts::PI / 180.;
        Mat4::from_scale_rotation_translation(
            self.scale,
            Quat::from_euler(EulerRot::ZYX, r.z, r.y, r.x),
            self.position,
        )
    }
    pub(crate) fn valid(self) -> bool {
        self.position.is_finite()
            && self.position.abs().max_element() <= 1e6
            && self.rotation.is_finite()
            && self.rotation.abs().max_element() <= 1e7
            && self.scale.is_finite()
            && self.scale.min_element() >= 0.001
            && self.scale.max_element() <= 1e4
    }
    fn lerp(self, other: Self, t: f32) -> Self {
        Self {
            // Rounding the two products can put a convex blend one ULP
            // outside the legal range, even for identical endpoint values.
            position: self
                .position
                .lerp(other.position, t)
                .clamp(Vec3::splat(-1e6), Vec3::splat(1e6)),
            rotation: self
                .rotation
                .lerp(other.rotation, t)
                .clamp(Vec3::splat(-1e7), Vec3::splat(1e7)),
            scale: self
                .scale
                .lerp(other.scale, t)
                .clamp(Vec3::splat(0.001), Vec3::splat(1e4)),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Glass {
    pub ior: f32,
    pub distance: f32,
}
impl Default for Glass {
    fn default() -> Self {
        Self {
            ior: 1.5,
            distance: 1.,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Material {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub glass: Option<Glass>,
    pub opacity: f32,
    pub use_texture_alpha: bool,
    pub alpha_cutoff: Option<f32>,
    pub pattern: u32,
    pub frequency: f32,
    pub contrast: f32,
    pub color: Vec3,
    pub roughness: f32,
    pub metallic: f32,
    pub emission: f32,
}
impl Default for Material {
    fn default() -> Self {
        Self {
            opacity: 1.,
            glass: None,
            use_texture_alpha: false,
            alpha_cutoff: None,
            pattern: 0,
            frequency: 3.,
            contrast: 0.6,
            color: Vec3::splat(0.52),
            roughness: 0.42,
            metallic: 0.,
            emission: 0.,
        }
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub enum Interpolation {
    Hold,
    #[default]
    Linear,
    Ease,
    Bezier([f32; 4]),
}
fn sample<T: Copy>(
    keys: &BTreeMap<u32, T>,
    cuts: &ShutterCuts,
    timing: &Timing,
    frame: u32,
    curve: Interpolation,
    current: T,
    lerp: impl Fn(T, T, f32) -> T,
) -> T {
    match (keys.range(..=frame).next_back(), keys.range(frame..).next()) {
        (Some((&a, &start)), Some((&b, &end))) if a != b => {
            if cuts.contains(b) {
                return start;
            }
            let t = (frame - a) as f32 / (b - a) as f32;
            let active = timing.effective(a, curve);
            if active == Interpolation::Hold {
                start
            } else {
                lerp(start, end, active.progress(t))
            }
        }
        (Some((_, &v)), _) | (_, Some((_, &v))) => v,
        _ => current,
    }
}
fn cast_by_default() -> bool {
    true
}

/// The empty path is the scene root. Ancestors are implicit, so an empty
/// collection disappears when its last member moves elsewhere.
pub fn validate_collection(path: &str) -> Result<(), String> {
    if path.is_empty() {
        return Ok(());
    }
    for (level, name) in path.split('/').enumerate() {
        if level >= 8 {
            return Err("Collections can be nested up to 8 levels".into());
        }
        if name.is_empty()
            || name.trim() != name
            || name.chars().any(char::is_control)
            || name.chars().count() > 64
        {
            return Err("Use 1–64 characters per collection name, without control characters or leading or trailing spaces".into());
        }
    }
    Ok(())
}

/// Match whole names. For example, Arm and Armor are separate branches.
pub fn in_collection(path: &str, branch: &str) -> bool {
    branch.is_empty()
        || path == branch
        || path
            .strip_prefix(branch)
            .is_some_and(|suffix| suffix.starts_with('/'))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Object {
    /// Editable type settings. The stored mesh is authoritative for rendering.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lettering: Option<Arc<crate::lettering::Title>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sweep: Option<Arc<crate::sweep::Sweep>>,
    #[serde(default, skip_serializing_if = "default_body")]
    pub body: crate::dynamics::Body,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloth: Option<crate::cloth::Cloth>,
    #[serde(default = "cast_by_default")]
    pub cast_shadow: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub texture: Option<Arc<Texture>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertex_colors: Option<Arc<Vec<glam::Vec4>>>,
    #[serde(default)]
    pub interpolation: Interpolation,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub collection: String,
    pub mesh: Arc<Mesh>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<Arc<Mesh>>,
    /// For a bound mesh, base is the unposed source and mesh is the displayed pose.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rig: Option<crate::rig::Rig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modifiers: Vec<crate::modifiers::Modifier>,
    pub transform: Transform,
    pub material: Material,
    pub smooth: bool,
    pub visible: bool,
    #[serde(default)]
    pub keys: Keyframes,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flight: Option<Arc<crate::flight::Path>>,
    #[serde(default, skip_serializing_if = "ShutterCuts::is_empty")]
    pub shutter_cuts: ShutterCuts,
    #[serde(default, skip_serializing_if = "Timing::is_empty")]
    pub timing: Timing,
}
fn default_body(body: &crate::dynamics::Body) -> bool {
    *body == crate::dynamics::Body::default()
}
impl Object {
    pub fn blended(&self) -> bool {
        self.blended_with_vertex_alpha(
            self.vertex_colors
                .as_ref()
                .is_some_and(|v| v.iter().any(|p| p.w < 1.)),
        )
    }
    pub fn blended_with_vertex_alpha(&self, vertex_alpha: bool) -> bool {
        self.material.opacity < 1.
            || self.material.alpha_cutoff.is_some()
            || (self.material.use_texture_alpha && self.texture.is_some())
            || vertex_alpha
    }

    pub fn new(name: &str, mesh: Mesh, smooth: bool) -> Self {
        Self {
            name: name.into(),
            collection: String::new(),
            lettering: None,
            sweep: None,
            body: Default::default(),
            texture: None,
            vertex_colors: None,
            cast_shadow: true,
            cloth: None,
            interpolation: Interpolation::Linear,
            base: None,
            rig: None,
            modifiers: Vec::new(),
            mesh: Arc::new(mesh),
            smooth,
            visible: true,
            transform: Transform::default(),
            material: Material::default(),
            keys: Keyframes::default(),
            flight: None,
            shutter_cuts: ShutterCuts::default(),
            timing: Timing::default(),
        }
    }
    pub fn matrix(&self) -> Mat4 {
        self.transform.matrix()
    }
    pub fn has_finish(&self) -> bool {
        self.texture.as_ref().is_some_and(|t| t.finish.is_some())
    }
    pub fn set_finish(&mut self, map: crate::texture::FinishMap) -> Result<(), String> {
        map.validate()?;
        if !self.has_finish() {
            self.material.roughness = 1.;
            if self.material.glass.is_none() {
                self.material.metallic = 1.;
            }
        }
        let tex = self
            .texture
            .get_or_insert_with(|| Arc::new(Texture::white(&self.mesh)));
        Arc::make_mut(tex).finish = Some(Arc::new(map));
        Ok(())
    }
    pub fn has_boolean(&self) -> bool {
        self.modifiers
            .iter()
            .any(|m| matches!(m, crate::modifiers::Modifier::Boolean { .. }))
    }
    pub fn set_modifiers(&mut self, stack: Vec<crate::modifiers::Modifier>) -> Result<(), String> {
        if self.cloth.is_some() {
            return Err("Freeze or remove cloth before editing modifiers".into());
        }
        if self.rig.is_some() {
            return Err("Bake the pose or unbind the rig before adding modifiers".into());
        }
        let changes_solid = self.has_boolean()
            || stack
                .iter()
                .any(|m| matches!(m, crate::modifiers::Modifier::Boolean { .. }));
        if changes_solid
            && (self.texture.is_some() || self.vertex_colors.is_some() || self.lettering.is_some())
        {
            return Err(
                "Apply the Boolean stack before adding text, image maps or vertex colors".into(),
            );
        }
        if stack.is_empty() {
            if let Some(base) = self.base.take() {
                self.mesh = base;
            }
        } else {
            let source = self.base.as_ref().unwrap_or(&self.mesh).clone();
            let next = crate::modifiers::evaluate(&source, &stack)?;
            if (self.texture.is_some() || self.vertex_colors.is_some())
                && next.positions.len() != self.mesh.positions.len()
            {
                return Err("Remove image maps and vertex colors before changing topology".into());
            }
            self.base = Some(source);
            self.mesh = Arc::new(next);
        }
        self.modifiers = stack;
        Ok(())
    }
    pub fn bind_rig(&mut self) -> Result<(), String> {
        self.bind_rig_count(4)
    }
    pub fn bind_rig_count(&mut self, count: usize) -> Result<(), String> {
        if self.base.is_some() {
            return Err("Apply the existing modifiers or rig first".into());
        }
        self.rig = Some(if count == 4 {
            crate::rig::Rig::bind(&self.mesh)?
        } else {
            crate::rig::Rig::bind_count(&self.mesh, count)?
        });
        self.base = Some(self.mesh.clone());
        Ok(())
    }
    pub fn unbind(&mut self) {
        if self.rig.take().is_some()
            && let Some(rest) = self.base.take()
        {
            self.mesh = rest;
        }
    }
    pub fn pose(&self, frame: u32) -> Result<Arc<Mesh>, String> {
        if let Some(c) = &self.cloth {
            let rest = self.base.as_deref().ok_or("Missing cloth rest mesh")?;
            return Ok(Arc::new(c.sample(rest, frame, 0.)?));
        }
        let rig = self.rig.as_ref().ok_or("No rig bound")?;
        let rest = self.base.as_deref().ok_or("Missing rig source")?;
        rig.deform(rest, frame)
            .map(Arc::new)
            .map_err(|e| format!("{} at frame {frame} · {e}", self.name))
    }
    pub fn remove_cloth(&mut self) {
        if self.cloth.take().is_some()
            && let Some(rest) = self.base.take()
        {
            self.mesh = rest;
        }
    }
    pub fn bake(&mut self) {
        self.cloth = None;
        self.rig = None;
        self.base = None;
        self.sweep = None;
        self.modifiers.clear();
    }
    pub fn at(&self, frame: u32) -> Transform {
        sample(
            &self.keys,
            &self.shutter_cuts,
            &self.timing,
            frame,
            self.interpolation,
            self.transform,
            Transform::lerp,
        )
    }
    pub fn bounds(&self) -> (Vec3, Vec3) {
        let matrix = self.matrix();
        self.mesh
            .positions
            .iter()
            .map(|p| matrix.transform_point3(*p))
            .fold(
                (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
                |(lo, hi), v| (lo.min(v), hi.max(v)),
            )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Camera {
    pub target: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    pub distance: f32,
    pub fov: f32,
}
impl Camera {
    fn closes_loop(&self, end: &Self) -> bool {
        let turn = std::f32::consts::TAU;
        let yaw = self.yaw + ((end.yaw - self.yaw) / turn).round() * turn;
        Self { yaw, ..*self } == *end
    }
    fn lerp(self, other: Self, t: f32) -> Self {
        let mix = |a: f32, b: f32| a * (1. - t) + b * t;
        Self {
            target: self.target.lerp(other.target, t),
            yaw: mix(self.yaw, other.yaw),
            pitch: mix(self.pitch, other.pitch).clamp(
                -std::f32::consts::FRAC_PI_2.next_down(),
                std::f32::consts::FRAC_PI_2.next_down(),
            ),
            distance: mix(self.distance, other.distance).clamp(0.05, 4000.),
            fov: mix(self.fov, other.fov).clamp(5., 140.),
        }
    }
    fn valid(self) -> bool {
        (5.0..=140.).contains(&self.fov)
            && (0.05..=4000.).contains(&self.distance)
            && self.pitch.abs() < std::f32::consts::FRAC_PI_2
            && self.yaw.is_finite()
            && self.target.is_finite()
            && self.view_projection(1.).is_finite()
    }
    pub fn eye(&self) -> Vec3 {
        let (sy, cy) = self.yaw.sin_cos();
        let (sp, cp) = self.pitch.sin_cos();
        self.target + Vec3::new(sy * cp, sp, cy * cp) * self.distance
    }
    pub fn view_projection(&self, aspect: f32) -> Mat4 {
        glam::camera::rh::proj::directx::perspective(self.fov.to_radians(), aspect, 0.01, 10000.)
            * glam::camera::rh::view::look_at_mat4(self.eye(), self.target, Vec3::Y)
    }
    pub fn ray(&self, ndc: Vec2, aspect: f32) -> Vec3 {
        let (right, up) = self.axes();
        ((self.target - self.eye()).normalize()
            + (right * (ndc.x * aspect) + up * ndc.y) * (self.fov.to_radians() * 0.5).tan())
        .normalize()
    }
    pub fn axes(&self) -> (Vec3, Vec3) {
        let forward = (self.target - self.eye()).normalize();
        let right = forward.cross(Vec3::Y).normalize();
        (right, right.cross(forward))
    }
    pub fn frame(&mut self, bounds: (Vec3, Vec3), aspect: f32) {
        self.target = (bounds.0 + bounds.1) * 0.5;
        self.distance = ((bounds.1 - bounds.0).length() * 0.59
            / ((self.fov.to_radians() * 0.5).sin() * aspect.clamp(0.1, 1.)))
        .clamp(0.05, 4000.);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Light {
    pub position: Vec3,
    pub color: Vec3,
    pub power: f32,
    pub radius: f32,
    pub direction: Vec3,
    pub angle: f32,
    pub visible: bool,
}
impl Light {
    pub fn new(target: Vec3, spot: bool, scale: f32) -> Self {
        let offset = Vec3::new(1.6, 1.8, 1.2) * scale;
        Self {
            position: target + offset,
            color: Vec3::ONE,
            power: (55. * scale * scale).clamp(0.01, 1e5),
            radius: 0.12 * scale,
            direction: -offset.normalize(),
            angle: if spot { 55. } else { 0. },
            visible: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Scene {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transparent_background: bool,
    /// Versions 1 and 2 recorded STEP frames without a track identity.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shutter_cuts: Vec<u32>,
    #[serde(default, skip_serializing_if = "ShutterCuts::is_empty")]
    pub camera_shutter_cuts: ShutterCuts,
    #[serde(default, skip_serializing_if = "Timing::is_empty")]
    pub camera_timing: Timing,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub loop_exposure: bool,
    #[serde(default = "one_sample")]
    pub export_samples: u32,
    #[serde(default)]
    pub shutter: u32,
    #[serde(skip)]
    pub subframe_ticks: u32,
    #[serde(default)]
    pub sample_light_radius: bool,
    #[serde(default)]
    pub local_shadows: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reflections: bool,
    #[serde(default)]
    pub soft_highlights: bool,
    #[serde(default)]
    pub composite: crate::compositor::Composite,
    #[serde(default)]
    pub aperture: f32,
    #[serde(default = "default_focus")]
    pub focus: f32,
    #[serde(default)]
    pub vignette: f32,
    #[serde(default)]
    pub camera_keys: BTreeMap<u32, Camera>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_flight: Option<Arc<crate::flight::Path>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub markers: BTreeMap<u32, String>,
    #[serde(default)]
    pub camera_curve: Interpolation,
    #[serde(default)]
    pub lights: Vec<Light>,
    #[serde(default)]
    pub emitter: crate::effects::Emitter,
    pub version: u32,
    pub objects: Vec<Object>,
    pub camera: Camera,
    pub sun: Vec3,
    /// Full angular diameter in degrees, shared by studio and path tracing.
    #[serde(default = "default_sun_angle", skip_serializing_if = "standard_sun")]
    pub sun_angle: f32,
    pub energy: f32,
    pub ambient: f32,
    #[serde(default, skip_serializing_if = "Occlusion::is_default")]
    pub occlusion: Occlusion,
    pub exposure: f32,
    pub background: Vec3,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<crate::environment::Environment>,
    pub bloom: f32,
    pub fog: f32,
    pub grid: bool,
    pub frame: u32,
    pub end: u32,
    pub fps: u32,
}
/// Screen-space contact shading. With zero radius the camera sets the scale.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Occlusion {
    pub strength: f32,
    pub radius: f32,
}

impl Default for Occlusion {
    fn default() -> Self {
        Self {
            strength: 0.5,
            radius: 0.,
        }
    }
}

impl Occlusion {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn distance(self, camera_distance: f32) -> f32 {
        if self.radius == 0. {
            camera_distance * 0.036
        } else {
            self.radius
        }
    }
}

fn one_sample() -> u32 {
    1
}
fn default_focus() -> f32 {
    8.6
}
impl Default for Scene {
    fn default() -> Self {
        let mut scene = Self::empty();
        scene.grid = false;
        let mut add = |name: &str,
                       mesh: Mesh,
                       smooth: bool,
                       position: [f32; 3],
                       scale: [f32; 3],
                       color: [f32; 3],
                       roughness,
                       metallic| {
            let mut o = Object::new(name, mesh, smooth);
            o.transform.position = position.into();
            o.transform.scale = scale.into();
            o.material = Material {
                color: color.into(),
                roughness,
                metallic,
                emission: 0.,
                ..Default::default()
            };
            scene.objects.push(o);
        };
        add(
            "Porcelain",
            Mesh::rounded_cube(),
            true,
            [-0.87, 0.88, -0.25],
            [0.88; 3],
            [0.64, 0.72, 0.76],
            0.31,
            0.,
        );
        add(
            "Copper",
            Mesh::torus(),
            true,
            [-0.87, 1.98, -0.25],
            [0.74; 3],
            [0.89, 0.36, 0.16],
            0.26,
            0.78,
        );
        add(
            "Lagoon",
            Mesh::sphere(),
            true,
            [1.04, 0.99, 0.02],
            [0.99; 3],
            [0.028, 0.32, 0.39],
            0.23,
            0.22,
        );
        add(
            "Ochre",
            Mesh::sphere(),
            true,
            [-0.18, 0.39, 1.20],
            [0.39; 3],
            [0.98, 0.46, 0.06],
            0.43,
            0.,
        );
        add(
            "Stage",
            Mesh::plane(),
            false,
            [0., 0., 0.],
            [5.6, 1., 4.3],
            [0.25, 0.29, 0.34],
            0.74,
            0.,
        );
        scene
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub index: usize,
    pub face: usize,
    pub point: Vec3,
    pub normal: Vec3,
    pub distance: f32,
}
fn default_sun_angle() -> f32 {
    4.
}
fn standard_sun(value: &f32) -> bool {
    *value == default_sun_angle()
}
impl Scene {
    pub fn custom_sun(&self) -> bool {
        !standard_sun(&self.sun_angle)
    }
    pub fn sun_radius(&self) -> f32 {
        0.5 * self.sun_angle.to_radians()
    }

    pub fn empty() -> Self {
        Self {
            transparent_background: false,
            shutter_cuts: Vec::new(),
            camera_shutter_cuts: ShutterCuts::default(),
            camera_timing: Timing::default(),
            loop_exposure: false,
            export_samples: 1,
            shutter: 0,
            subframe_ticks: 0,
            sample_light_radius: true,
            local_shadows: false,
            reflections: false,
            soft_highlights: false,
            composite: Default::default(),
            emitter: Default::default(),
            camera_keys: BTreeMap::new(),
            camera_flight: None,
            markers: BTreeMap::new(),
            camera_curve: Interpolation::Ease,
            lights: Vec::new(),
            aperture: 0.,
            focus: default_focus(),
            vignette: 0.,
            version: 1,
            objects: vec![],
            camera: Camera {
                target: Vec3::new(0., 1., 0.),
                yaw: 0.41,
                pitch: 0.34,
                distance: 8.6,
                fov: 30.,
            },
            sun_angle: default_sun_angle(),
            sun: Vec3::new(-0.55, 0.81, 0.44).normalize(),
            energy: 3.8,
            environment: None,
            ambient: 0.30,
            occlusion: Occlusion::default(),
            exposure: 0.,
            background: Vec3::new(0.064, 0.082, 0.106),
            bloom: 0.,
            fog: 0.,
            grid: true,
            frame: 1,
            end: 120,
            fps: 24,
        }
    }
    pub fn seek(&mut self, frame: u32) -> Result<(), String> {
        let frame = frame.clamp(1, self.end);
        // Stage deformations before changing the clock. One invalid pose must
        // leave every object and the camera on the last valid frame.
        let mut poses = Vec::new();
        for (i, o) in self.objects.iter().enumerate() {
            if o.rig.is_some() || o.cloth.as_ref().is_some_and(|c| c.frames() > 0) {
                poses.push((i, o.pose(frame)?));
            }
        }
        for (i, mesh) in poses {
            self.objects[i].mesh = mesh;
        }
        self.frame = frame;
        self.subframe_ticks = 0;
        self.camera = self.camera_at(self.frame);
        for o in &mut self.objects {
            o.transform = o.at(self.frame);
        }
        Ok(())
    }
    pub fn camera_at(&self, frame: u32) -> Camera {
        sample(
            &self.camera_keys,
            &self.camera_shutter_cuts,
            &self.camera_timing,
            frame,
            self.camera_curve,
            self.camera,
            Camera::lerp,
        )
    }
    /// Both sides of a looping shutter use the same final interval. Prefer
    /// the author's closing key since it can carry deliberate full turns.
    pub fn exposure_at(&self, offset: f32) -> Result<Self, String> {
        let mut s = self.clone();
        let time = self.frame as f64 + offset as f64;
        let t = if self.loop_exposure && self.end > 1 {
            1. + (time - 1.).rem_euclid(self.end as f64)
        } else {
            time.clamp(1., self.end as f64)
        };
        if t == self.frame as f64 {
            return Ok(s);
        }
        let lower = t.floor() as u32;
        let seam = lower == self.end;
        if self.shutter_cuts.binary_search(&(lower + 1)).is_ok() {
            return Ok(s);
        }
        let f = (t - lower as f64) as f32;
        // Both renderers use the render copy's clock to generate particles.
        // Emitter lifetimes reseed independently of the playback range. Keep
        // the physical endpoint while authored tracks below use wrapped time.
        if self.emitter.enabled && !(1.0..=self.end as f64).contains(&time) {
            s.frame = time.clamp(1., self.end as f64) as u32;
            s.subframe_ticks = 0;
        } else {
            s.frame = lower;
            s.subframe_ticks = (f * 256.).round() as u32;
        }
        if self.camera_curve != Interpolation::Hold
            && !self.camera_keys.is_empty()
            && let Some(next) = self.camera_shutter_cuts.exposure_next(
                &self.camera_keys,
                lower,
                seam,
                Camera::closes_loop,
            )
        {
            let start = self.camera_at(lower);
            let mut end = self.camera_at(next);
            if next == 1 {
                let turn = std::f32::consts::TAU;
                end.yaw += ((start.yaw - end.yaw) / turn).round() * turn;
            }
            s.camera = if next == 1 {
                None
            } else {
                self.camera_timing.between(
                    &self.camera_keys,
                    &self.camera_shutter_cuts,
                    self.camera_curve,
                    lower,
                    f,
                    Camera::lerp,
                )
            }
            .unwrap_or_else(|| Camera::lerp(start, end, f));
        }
        for o in &mut s.objects {
            if !o.visible {
                continue;
            }
            if o.interpolation != Interpolation::Hold
                && !o.keys.is_empty()
                && let Some(next) =
                    o.shutter_cuts
                        .exposure_next(&o.keys, lower, seam, Transform::closes_loop)
            {
                let start = o.at(lower);
                let mut end = o.at(next);
                if next == 1 {
                    end.rotation = continuous_angles(end.rotation, start.rotation);
                }
                o.transform = if next == 1 {
                    None
                } else {
                    o.timing.between(
                        &o.keys,
                        &o.shutter_cuts,
                        o.interpolation,
                        lower,
                        f,
                        Transform::lerp,
                    )
                }
                .unwrap_or_else(|| start.lerp(end, f));
            }
            if let (Some(c), Some(rest)) = (&o.cloth, &o.base)
                && c.frames() > 0
            {
                // A physical bake is a one-shot motion. Hold its last frame
                // through the seam instead of blending back through colliders.
                let instant = time.clamp(1., self.end as f64);
                o.mesh =
                    Arc::new(c.sample(rest, instant.floor() as u32, instant.fract() as f32)?);
            }
            if let (Some(rig), Some(rest)) = (&o.rig, &o.base)
                && let Some(next) = rig.exposure_next(lower, seam)
            {
                o.mesh = Arc::new(rig.deform_between(rest, lower, next, f)?);
            }
        }
        Ok(s)
    }
    pub fn validate(&self) -> Result<(), String> {
        self.emitter.validate()?;
        if let Some(e) = &self.environment {
            e.validate()?;
        }
        if let Some(path) = &self.camera_flight {
            path.validate()?;
        }
        self.camera_shutter_cuts.validate(&self.camera_keys)?;
        self.camera_timing
            .validate(&self.camera_keys, self.camera_curve)?;
        if self.shutter_cuts.iter().any(|f| !(2..=100000).contains(f))
            || self.shutter_cuts.windows(2).any(|f| f[0] >= f[1])
        {
            return Err("Invalid shutter discontinuities".into());
        }
        if !matches!(self.export_samples, 1 | 4 | 8 | 16) || self.shutter > 360 {
            return Err("Invalid export sample count or shutter angle".into());
        }
        self.composite.validate()?;
        if !(0.0..=1.).contains(&self.aperture)
            || !(0.0..=1.).contains(&self.vignette)
            || !(0.01..=10000.).contains(&self.focus)
        {
            return Err("Invalid lens settings".into());
        }
        let c = self.camera;
        let rgb = |v: Vec3| v.is_finite() && v.min_element() >= 0. && v.max_element() <= 1.;
        if !(1..=19).contains(&self.version) {
            return Err("Unsupported project version".into());
        }
        if self.markers.len() > 512
            || self.markers.iter().any(|(f, name)| {
                !(1..=100000).contains(f)
                    || name.trim().is_empty()
                    || name.chars().count() > 64
                    || name.chars().any(char::is_control)
            })
        {
            return Err("Use up to 512 named markers with 1–64 printable characters each".into());
        }
        if !(1..=240).contains(&self.fps)
            || !(1..=100000).contains(&self.end)
            || !(1..=self.end).contains(&self.frame)
        {
            return Err("Invalid timeline range".into());
        }
        if !c.valid()
            || self
                .camera_keys
                .iter()
                .any(|(k, c)| !(1..=100000).contains(k) || !c.valid())
        {
            return Err("Invalid camera".into());
        }
        if self.lights.len() > 8
            || self.lights.iter().any(|l| {
                !rgb(l.color)
                    || !l.position.is_finite()
                    || !l.direction.is_normalized()
                    || !(0.0..=1e6).contains(&l.power)
                    || !(0.0001..=1000.).contains(&l.radius)
                    || (l.angle != 0. && !(1.0..=179.).contains(&l.angle))
            })
        {
            return Err("Invalid point or spot lights".into());
        }
        if !(0.1..=20.).contains(&self.sun_angle) {
            return Err("Use a sun diameter between 0.1° and 20°".into());
        }
        if !(0.0..=1.).contains(&self.occlusion.strength)
            || (self.occlusion.radius != 0. && !(0.0001..=10000.).contains(&self.occlusion.radius))
        {
            return Err("Invalid ambient occlusion strength or radius".into());
        }
        if !self.sun.is_finite()
            || !(0.0001..=1e4).contains(&self.sun.length())
            || !rgb(self.background)
            || !(-16.0..=16.).contains(&self.exposure)
            || [self.bloom, self.fog, self.energy, self.ambient]
                .iter()
                .any(|x| !(0.0..=1000.).contains(x))
        {
            return Err("Invalid world settings".into());
        }
        if self.objects.len() > 10000
            || self
                .objects
                .iter()
                .map(|o| o.mesh.triangles.len())
                .sum::<usize>()
                > 2_000_000
        {
            return Err("Scene exceeds the interactive geometry limit".into());
        }
        let mut cloth_points = 0usize;
        let mut texture_bytes = self.composite.overlay().map_or(0, |t| t.rgba.len());
        for o in &self.objects {
            validate_collection(&o.collection)?;
            if let Some(title) = &o.lettering {
                title.validate()?;
            }
            if let Some(sweep) = &o.sweep {
                if o.lettering.is_some() {
                    return Err("An object cannot have both sweep and lettering settings".into());
                }
                sweep.validate()?;
            }
            if let Some(path) = &o.flight {
                path.validate()?;
            }
            o.body.validate()?;
            o.shutter_cuts.validate(&o.keys)?;
            o.timing.validate(&o.keys, o.interpolation)?;
            o.mesh.validate()?;
            if let Some(colors) = &o.vertex_colors {
                if colors.len() != o.mesh.positions.len()
                    || colors
                        .iter()
                        .any(|c| !c.is_finite() || c.min_element() < 0. || c.max_element() > 1.)
                {
                    return Err(
                        "Expected one linear RGBA color per vertex in the range 0 to 1".into(),
                    );
                }
                texture_bytes += colors.len() * size_of::<glam::Vec4>();
                if texture_bytes > 128 * 1024 * 1024 {
                    return Err("Vertex colors and image maps exceed 128 MiB".into());
                }
            }
            if let Some(texture) = &o.texture {
                texture.validate(o.mesh.positions.len())?;
                texture_bytes += texture.image_bytes();
                if texture_bytes > 128 * 1024 * 1024 {
                    return Err("Image maps exceed 128 MiB".into());
                }
            }
            if let Some(sheet) = &o.cloth {
                let rest = o.base.as_deref().ok_or("Cloth is missing its rest mesh")?;
                if o.rig.is_some()
                    || !o.modifiers.is_empty()
                    || !o.body.is_disabled()
                    || rest.triangles != o.mesh.triangles
                    || rest.positions.len() != o.mesh.positions.len()
                {
                    return Err("Cloth requires matching rest topology and no active rig, modifier or rigid body".into());
                }
                cloth_points += sheet.validate(rest)?;
                if cloth_points > crate::cloth::MAX_POINTS {
                    return Err("Cloth caches exceed two million vertex positions".into());
                }
            } else if let Some(rig) = &o.rig {
                let base = o.base.as_ref().ok_or("Rig is missing its rest mesh")?;
                if !o.modifiers.is_empty()
                    || base.positions.len() != o.mesh.positions.len()
                    || base.triangles != o.mesh.triangles
                {
                    return Err("Rig and displayed topology disagree".into());
                }
                rig.validate(base.positions.len())?;
            } else if o.modifiers.is_empty() != o.base.is_none() {
                return Err("Modifier source and stack disagree".into());
            }
            if let Some(base) = &o.base {
                base.validate()?;
            }
            let m = o.material;
            if let Some(g) = m.glass
                && (!(1.0..=2.5).contains(&g.ior) || !(0.001..=10000.).contains(&g.distance))
            {
                return Err(format!("Invalid glass settings for {}", o.name));
            }
            if !rgb(m.color)
                || m.pattern > 4
                || !(0.01..=1000.).contains(&m.frequency)
                || !(0.0..=1.).contains(&m.contrast)
                || !(0.0..=1.).contains(&m.metallic)
                || !(0.0..=1.).contains(&m.opacity)
                || m.alpha_cutoff.is_some_and(|v| !v.is_finite() || v < 0.)
                || !(0.0..=1.).contains(&m.roughness)
                || !(0.0..=1000.).contains(&m.emission)
                || !o.transform.valid()
                || o.keys
                    .iter()
                    .any(|(k, v)| !(1..=100000).contains(k) || !v.valid())
            {
                return Err(format!("Invalid object settings for {}", o.name));
            }
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn pick(&self, ndc: Vec2, aspect: f32) -> Option<Hit> {
        let eye = self.camera.eye();
        let ray = self.camera.ray(ndc, aspect);
        let mut best = None;
        let mut nearest = f32::INFINITY;
        for (index, o) in self.objects.iter().enumerate().filter(|(_, o)| o.visible) {
            let inv = o.matrix().inverse();
            let origin = inv.transform_point3(eye);
            let dir = inv.transform_vector3(ray);
            for (face, idx) in o.mesh.triangles.iter().enumerate() {
                let [a, b, c] = idx.map(|i| o.mesh.positions[i as usize]);
                let e1 = b - a;
                let e2 = c - a;
                let p = dir.cross(e2);
                let det = e1.dot(p);
                if det.abs() < 1e-12 {
                    continue;
                }
                let t = origin - a;
                let u = t.dot(p) / det;
                if !(0.0..=1.).contains(&u) {
                    continue;
                }
                let q = t.cross(e1);
                let v = dir.dot(q) / det;
                if v < 0. || u + v > 1. {
                    continue;
                }
                let d = e2.dot(q) / det;
                if d > 0.01 && d < nearest {
                    nearest = d;
                    best = Some(Hit {
                        index,
                        face,
                        point: origin + dir * d,
                        normal: e1.cross(e2).normalize_or_zero(),
                        distance: d,
                    });
                }
            }
        }
        best
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loop_shutter_holds_nonperiodic_particles_without_changing_keyed_poses() {
        let mut scene = Scene::empty();
        scene.loop_exposure = true;
        scene.end = 48;
        scene.emitter = crate::effects::Emitter::fountain();
        let mut wheel = Object::new("Wheel", Mesh::cube(), false);
        let mut pose = wheel.transform;
        wheel.keys.insert(1, pose);
        pose.rotation.z = 360.;
        wheel.keys.insert(scene.end + 1, pose);
        scene.objects.push(wheel);
        let mut camera = scene.camera;
        scene.camera_keys.insert(1, camera);
        camera.yaw += std::f32::consts::TAU;
        scene.camera_keys.insert(scene.end + 1, camera);
        let particles = |s: &Scene| {
            let tick = (s.frame - 1) * 256 + 1 + s.subframe_ticks;
            s.emitter.sample(tick, s.fps * 256).unwrap().mesh
        };
        for (frame, offset) in [(1, -0.25), (48, 0.25)] {
            scene.seek(frame).unwrap();
            let sample = scene.exposure_at(offset).unwrap();
            assert_eq!((sample.frame, sample.subframe_ticks), (frame, 0));
            assert_eq!(particles(&sample), particles(&scene));
            let mut keyed = scene.clone();
            keyed.emitter.enabled = false;
            let wrapped = keyed.exposure_at(offset).unwrap();
            assert_eq!(sample.objects[0].transform, wrapped.objects[0].transform);
            assert_eq!(sample.camera, wrapped.camera);
            assert_ne!(sample.objects[0].transform, scene.objects[0].transform);
            let inward = scene.exposure_at(-offset).unwrap();
            assert_ne!(particles(&inward), particles(&scene));
        }
    }

    #[test]
    fn particle_clock_keeps_interior_subframes_and_resets_on_seek() {
        let mut scene = Scene::empty();
        scene.emitter = crate::effects::Emitter::embers();
        scene.loop_exposure = true;
        scene.seek(10).unwrap();
        let mut pose = scene.exposure_at(-0.25).unwrap();
        assert_eq!((pose.frame, pose.subframe_ticks), (9, 192));
        pose.seek(10).unwrap();
        assert_eq!((pose.frame, pose.subframe_ticks), (10, 0));
    }

    #[test]
    fn loop_shutter_uses_authored_closing_turn_and_preserves_center_and_hold() {
        let mut scene = Scene::empty();
        scene.end = 4;
        let mut o = Object::new("Wheel", Mesh::cube(), false);
        o.keys.insert(1, Transform::default());
        o.keys.insert(
            5,
            Transform {
                rotation: Vec3::Z * 1080.,
                ..Default::default()
            },
        );
        let mut held = o.clone();
        held.interpolation = Interpolation::Hold;
        held.keys.insert(
            4,
            Transform {
                position: Vec3::X,
                ..Default::default()
            },
        );
        scene.objects.extend([o, held]);
        scene.camera_curve = Interpolation::Linear;
        let turn = std::f32::consts::TAU;
        scene.camera_keys.insert(
            1,
            Camera {
                yaw: 0.,
                ..scene.camera
            },
        );
        scene.camera_keys.insert(
            5,
            Camera {
                yaw: turn * 3.,
                ..scene.camera
            },
        );
        for (frame, offset, t) in [(1, -0.25, 0.75), (4, 0.25, 0.25)] {
            scene.seek(frame).unwrap();
            scene.loop_exposure = false;
            let center = scene.objects[0].transform;
            assert_eq!(
                scene.exposure_at(offset).unwrap().objects[0].transform,
                center
            );
            scene.loop_exposure = true;
            let sub = scene.exposure_at(offset).unwrap();
            assert_eq!(sub.frame, 4);
            assert_eq!(sub.subframe_ticks, (t * 256.) as u32);
            assert_eq!(sub.objects[0].transform.rotation.z, (3. + t) * 270.);
            assert!((sub.camera.yaw - (3. + t) * turn * 0.75).abs() < 2e-6);
            assert_eq!(sub.objects[1].transform, scene.objects[1].transform);
            assert_eq!(scene.exposure_at(0.).unwrap().objects[0].transform, center);
            assert_eq!(scene.objects[0].transform, center);
        }
    }

    #[test]
    fn loop_without_closing_key_keeps_euler_and_camera_turns_continuous() {
        let mut scene = Scene::empty();
        scene.end = 10;
        scene.loop_exposure = true;
        let mut o = Object::new("Wheel", Mesh::cube(), false);
        o.keys.insert(1, o.transform);
        o.keys.insert(
            10,
            Transform {
                rotation: Vec3::Z * 1070.,
                ..o.transform
            },
        );
        scene.objects.push(o);
        let turn = std::f32::consts::TAU;
        scene.camera_keys.insert(
            1,
            Camera {
                yaw: 0.,
                ..scene.camera
            },
        );
        scene.camera_keys.insert(
            10,
            Camera {
                yaw: turn - 0.5,
                ..scene.camera
            },
        );
        scene.seek(1).unwrap();
        let sub = scene.exposure_at(-0.25).unwrap();
        assert_eq!(sub.objects[0].transform.rotation.z, 1077.5);
        assert!((sub.camera.yaw - (turn - 0.125)).abs() < 1e-6);
    }

    #[test]
    fn cropped_loop_ignores_unrelated_keys_after_the_new_end() {
        let mut scene = Scene::empty();
        scene.loop_exposure = true;
        let mut o = Object::new("Wheel", Mesh::cube(), false);
        o.keys.insert(1, o.transform);
        o.keys.insert(
            2,
            Transform {
                rotation: Vec3::Z * 350.,
                ..o.transform
            },
        );
        o.keys.insert(
            3,
            Transform {
                rotation: Vec3::Z * 720.,
                position: Vec3::X,
                ..o.transform
            },
        );
        o.bind_rig().unwrap();
        let rig = o.rig.as_mut().unwrap();
        rig.key(1, true);
        rig.import_pose([Quat::from_rotation_x(0.5); 4], Some(2));
        let mut outside = [Quat::IDENTITY; 4];
        outside[3] = Quat::from_rotation_x(0.75);
        rig.import_pose(outside, Some(3));
        scene.objects.push(o);

        let turn = std::f32::consts::TAU;
        let first = Camera {
            yaw: 0.,
            ..scene.camera
        };
        scene.camera_keys.insert(1, first);
        scene.camera_keys.insert(
            2,
            Camera {
                yaw: turn - 0.5,
                ..first
            },
        );
        scene.camera_keys.insert(
            3,
            Camera {
                yaw: 2. * turn,
                fov: first.fov + 10.,
                ..first
            },
        );
        scene.end = 2;

        for (frame, offset, t) in [(1, -0.25, 0.75), (2, 0.25, 0.25)] {
            scene.seek(frame).unwrap();
            let sub = scene.exposure_at(offset).unwrap();
            let wheel = &sub.objects[0];
            assert_eq!(wheel.transform.position, Vec3::ZERO);
            assert_eq!(wheel.transform.rotation.z, 350. + t * 10.);
            assert_eq!(sub.camera.fov, first.fov);
            assert!((sub.camera.yaw - (turn - 0.5 * (1. - t))).abs() < 1e-6);
            // The return pose in this two-frame loop mirrors the forward pose.
            assert_eq!(
                wheel.mesh.positions,
                scene.exposure_at(-offset).unwrap().objects[0]
                    .mesh
                    .positions
            );
        }
        // A change in orientation alone also disqualifies an endpoint.
        let outside = scene.objects[0].keys.get_mut(&3).unwrap();
        outside.position = Vec3::ZERO;
        outside.rotation.z = 721.;
        scene.camera_keys.insert(
            3,
            Camera {
                yaw: 2. * turn + 0.1,
                ..first
            },
        );
        scene.seek(1).unwrap();
        let sub = scene.exposure_at(-0.25).unwrap();
        assert_eq!(sub.objects[0].transform.rotation.z, 357.5);
        assert!((sub.camera.yaw - (turn - 0.125)).abs() < 1e-6);
    }

    #[test]
    fn looping_rig_samples_both_sides_of_the_closing_interval() {
        let mut scene = Scene::empty();
        scene.end = 2;
        scene.loop_exposure = true;
        let mut o = Object::new("Joint", Mesh::cube(), false);
        o.bind_rig().unwrap();
        let rig = o.rig.as_mut().unwrap();
        rig.key(1, true);
        rig.import_pose([Quat::from_rotation_x(0.5); 4], Some(2));
        rig.import_pose([Quat::IDENTITY; 4], Some(3));
        scene.objects.push(o);
        for closing_key in [true, false] {
            if !closing_key {
                scene.objects[0].rig.as_mut().unwrap().key(3, false);
            }
            for frame in [1, 2] {
                scene.seek(frame).unwrap();
                let before = scene.exposure_at(-0.25).unwrap();
                let after = scene.exposure_at(0.25).unwrap();
                assert_ne!(
                    before.objects[0].mesh.positions,
                    scene.objects[0].mesh.positions
                );
                assert_eq!(
                    before.objects[0].mesh.positions,
                    after.objects[0].mesh.positions
                );
            }
        }
    }

    #[test]
    fn moved_cuts_hold_until_the_new_key_and_leave_history_intact() {
        let mut scene = Scene::empty();
        let mut o = Object::new("Step", Mesh::cube(), false);
        o.keys.insert(1, o.transform);
        o.keys.insert(
            2,
            Transform {
                position: Vec3::X,
                ..o.transform
            },
        );
        o.shutter_cuts.push(2);
        let original = o.clone();
        let key = o.keys.remove(&2).unwrap();
        o.keys.insert(4, key);
        o.shutter_cuts.move_key(2, 4);
        assert_eq!(o.at(3), original.at(1));
        assert_eq!(o.at(4), original.at(2));
        assert!(original.shutter_cuts.contains(2));
        scene.objects.push(o);
        scene.validate().unwrap();
        scene.seek(4).unwrap();
        assert_eq!(scene.exposure_at(-0.25).unwrap().objects[0].transform, key);
        scene.objects[0].keys.remove(&4);
        assert!(scene.validate().is_err());
        scene.objects[0].shutter_cuts.remove(4);
        scene.validate().unwrap();
    }
    #[test]
    fn camera_animation_seek_and_hold() {
        let mut s = Scene::empty();
        let a = s.camera;
        let b = Camera {
            yaw: a.yaw + 1.,
            distance: 2.,
            ..a
        };
        s.camera_keys.extend([(1, a), (5, b)]);
        s.seek(2).unwrap();
        assert!((s.camera.yaw - a.yaw - 0.15625).abs() < 1e-6);
        s.camera_curve = Interpolation::Hold;
        s.seek(4).unwrap();
        assert_eq!(s.camera, a);
        s.seek(5).unwrap();
        assert_eq!(s.camera, b);
    }
    #[test]
    fn closest_visible_face() {
        let mut scene = Scene::empty();
        scene.camera.target = Vec3::ZERO;
        scene.objects.push(Object::new("Far", Mesh::cube(), false));
        let mut near = scene.objects[0].clone();
        near.transform.position = scene.camera.eye() * 0.5;
        near.transform.scale = Vec3::new(0.8, 1.2, 1.);
        scene.objects.push(near);
        assert_eq!(scene.pick(Vec2::ZERO, 1.).unwrap().index, 1);
        scene.objects[1].visible = false;
        assert_eq!(scene.pick(Vec2::ZERO, 1.).unwrap().index, 0);
        assert!(scene.pick(Vec2::ONE, 1.).is_none());
    }
    #[test]
    fn seek_is_reversible() {
        let mut scene = Scene::default();
        let o = &mut scene.objects[0];
        o.keys.insert(1, Transform::default());
        o.keys.insert(
            11,
            Transform {
                position: Vec3::X * 10.,
                ..Default::default()
            },
        );
        for (f, x) in [(6, 5.), (12, 10.), (1, 0.), (6, 5.)] {
            scene.seek(f).unwrap();
            assert_eq!(scene.objects[0].transform.position.x, x);
        }
    }
}
