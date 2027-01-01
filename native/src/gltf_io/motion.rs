//! Bake glTF local TRS channels into the editor's world-space timeline.
use super::*;
use gltf::{
    animation::{Channel, Interpolation as Curve, Property, util::ReadOutputs},
    json::validation::Checked,
};
use std::{
    f32::consts::{FRAC_PI_2, TAU},
    ops::Range,
};

struct Track {
    property: Property,
    curve: Curve,
    times: Vec<f32>,
    values: Vec<Vec4>,
}

fn check_channel(a: &gltf::Accessor<'_>, shape: Dimensions, len: usize) -> Result<(), String> {
    check_bounds(a, len)?;
    let view = a.view().ok_or("Missing GLB animation view")?;
    let component = a.data_type().size();
    let valid_type = match (a.data_type(), a.normalized()) {
        (DataType::F32, false) => true,
        (DataType::I8 | DataType::U8 | DataType::I16 | DataType::U16, true) => {
            shape == Dimensions::Vec4
        }
        _ => false,
    };
    if !valid_type
        || a.dimensions() != shape
        || view.stride().is_some()
        || view.target().is_some()
        || !a.offset().is_multiple_of(component)
        || !view.offset().is_multiple_of(component)
    {
        return Err("Invalid GLB animation accessor type or layout".into());
    }
    Ok(())
}

impl Track {
    fn read(channel: Channel<'_>, bin: &[u8], budget: &mut usize) -> Result<Self, String> {
        let property = channel.target().property();
        let sampler = channel.sampler();
        let curve = sampler.interpolation();
        let input = sampler.input();
        let output = sampler.output();
        let shape = match property {
            Property::Translation | Property::Scale => Dimensions::Vec3,
            Property::Rotation => Dimensions::Vec4,
            Property::MorphTargetWeights => return Err("GLB morph animation is unsupported".into()),
        };
        check_channel(&input, Dimensions::Scalar, bin.len())?;
        check_channel(&output, shape, bin.len())?;
        let cubic = curve == Curve::CubicSpline;
        let width = if cubic { 3 } else { 1 };
        if (cubic && input.count() < 2) || output.count() != input.count() * width {
            return Err("GLB animation input and output counts disagree".into());
        }
        // Shared accessors can occur in arbitrarily many channels. Charge every decode.
        *budget = budget
            .checked_sub(output.count())
            .ok_or("Too many GLB animation samples")?;
        let reader = channel.reader(|_| Some(bin));
        let times: Vec<_> = reader
            .read_inputs()
            .ok_or("Missing GLB animation times")?
            .collect();
        if times.len() != input.count()
            || times.iter().any(|t| !t.is_finite() || *t < 0.)
            || times.windows(2).any(|t| t[0] >= t[1])
        {
            return Err(
                "GLB animation times must be finite, nonnegative and strictly increasing".into(),
            );
        }
        let values: Vec<Vec4> = match reader
            .read_outputs()
            .ok_or("Missing GLB animation samples")?
        {
            ReadOutputs::Scales(it) | ReadOutputs::Translations(it) => {
                it.map(|v| Vec3::from(v).extend(0.)).collect()
            }
            ReadOutputs::Rotations(it) => it.into_f32().map(Vec4::from).collect(),
            _ => return Err("Expected GLB transform animation".into()),
        };
        if values.len() != output.count() || values.iter().any(|v| !v.is_finite()) {
            return Err("Invalid GLB animation values".into());
        }
        if property == Property::Rotation {
            // Tangents are derivatives, not orientations. Allow quantization of integer keys.
            let tolerance = if output.data_type().size() == 1 {
                0.01
            } else {
                0.001
            };
            if values
                .chunks_exact(width)
                .any(|v| (v[width / 2].length() - 1.).abs() > tolerance)
            {
                return Err("GLB animation needs unit quaternions".into());
            }
        }
        Ok(Self {
            property,
            curve,
            times,
            values,
        })
    }

    fn sample(&self, time: f32, previous: f32, cut: &mut bool) -> Vec4 {
        let next = self.times.partition_point(|&t| t <= time);
        let i = next.saturating_sub(1);
        // Inspect every key crossed at the requested sample rate. A constant
        // STEP channel must not stop a moving parent or another channel.
        if self.curve != Curve::CubicSpline && !*cut && i > 0 && self.times[i] > previous {
            let mut j = i;
            while j > 0 && self.times[j] > previous {
                // A held value followed by a one-ULP ramp has no intermediate
                // representable time. Preserve it across a GLB round trip.
                let step = self.curve == Curve::Step
                    || (j >= 2
                        && self.times[j].next_down() == self.times[j - 1]
                        && self.values[j - 1] == self.values[j - 2]);
                let (a, b) = (self.values[j - 1], self.values[j]);
                if step && a != b && !(self.property == Property::Rotation && a == -b) {
                    *cut = true;
                    break;
                }
                j -= 1;
            }
        }
        let cubic = self.curve == Curve::CubicSpline;
        let index = if cubic { 3 * i + 1 } else { i };
        let a = self.values[index];
        if next == self.times.len() || time <= self.times[i] || self.curve == Curve::Step {
            return a;
        }
        let duration = self.times[next] - self.times[i];
        let t = (time - self.times[i]) / duration;
        if cubic {
            // glTF 2.0 Appendix C. Hermite tangents are derivatives per second.
            let b = self.values[index + 3];
            let out_a = self.values[index + 1];
            let in_b = self.values[index + 2];
            let u = 1. - t;
            return a * (u * u * (1. + 2. * t))
                + b * (t * t * (1. + 2. * u))
                + (out_a * u - in_b * t) * (duration * t * u);
        }
        let b = self.values[index + 1];
        if self.property == Property::Rotation {
            let quat = |v: Vec4| Quat::from_array(v.to_array()).normalize();
            Vec4::from(quat(a).slerp(quat(b), t).to_array())
        } else {
            a.lerp(b, t)
        }
    }
}

struct MovingNode {
    id: usize,
    parent: Option<usize>,
    objects: Range<usize>,
    local: Mat4,
    pose: Option<Pose>,
    tracks: Vec<Track>,
    mirrored: bool,
}

impl MovingNode {
    fn sample(&self, time: f32, previous: f32, cut: &mut bool) -> Result<Mat4, String> {
        let Some(base) = &self.pose else {
            return Ok(self.local);
        };
        let (mut position, mut rotation, mut scale) = (base.position, base.orientation, base.scale);
        for track in &self.tracks {
            let v = track.sample(time, previous, cut);
            match track.property {
                Property::Translation => position = v.truncate(),
                Property::Scale => scale = v.truncate(),
                Property::Rotation => {
                    let q = v.try_normalize().ok_or("Degenerate GLB rotation sample")?;
                    rotation = Quat::from_array(q.to_array());
                }
                Property::MorphTargetWeights => {
                    return Err("Unsupported GLB morph animation".into());
                }
            }
        }
        Ok(Mat4::from_scale_rotation_translation(
            scale, rotation, position,
        ))
    }
}

pub(super) struct Motion {
    bound: Vec<skin::Binding>,
    parents: Vec<Option<usize>>,
    locals: Vec<Mat4>,
    visited: Vec<bool>,
    tracks: HashMap<usize, Vec<Track>>,
    nodes: Vec<MovingNode>,
    worlds: Vec<Mat4>,
    curves: Vec<Option<Interpolation>>,
    camera: Option<(usize, f32)>,
    duration: f32,
}

impl Motion {
    pub(super) fn add_skin(
        &mut self,
        skin: gltf::Skin<'_>,
        prim: &gltf::Primitive<'_>,
        bin: &[u8],
        count: usize,
        index: usize,
    ) -> Result<(), String> {
        self.bound
            .push(skin::Binding::read(skin, prim, bin, count, index)?);
        Ok(())
    }
    pub(super) fn has_camera(&self) -> bool {
        self.camera.is_some()
    }

    pub(super) fn read(doc: &gltf::Document, bin: &[u8], index: usize) -> Result<Self, String> {
        let root = doc.as_json();
        if root.images.iter().any(|image| image.uri.is_some()) {
            return Err("GLB images must be embedded in buffer views".into());
        }
        let mut motion = Self {
            bound: Vec::new(),
            parents: vec![None; root.nodes.len()],
            visited: vec![false; root.nodes.len()],
            locals: vec![Mat4::IDENTITY; root.nodes.len()],
            tracks: HashMap::new(),
            nodes: Vec::new(),
            worlds: vec![Mat4::IDENTITY; root.nodes.len()],
            curves: vec![None; root.nodes.len()],
            camera: None,
            duration: 0.,
        };
        let Some(clip) = doc.animations().nth(index) else {
            return Ok(motion);
        };
        // gltf-json 1.4 validates samplers but not channel targets. Accessing an
        // invalid target via the high-level reader would panic.
        let channels = &root.animations[index].channels;
        if channels.is_empty()
            || channels.iter().any(|c| {
                c.target.node.value() >= root.nodes.len()
                    || matches!(c.target.path, Checked::Invalid)
            })
        {
            return Err("Missing or invalid GLB animation target".into());
        }
        let mut budget = 3 * MAX_NODE_FRAMES;
        for channel in clip.channels() {
            let id = channel.target().node().index();
            let tracks = motion.tracks.entry(id).or_default();
            if root.nodes[id].matrix.is_some()
                || tracks
                    .iter()
                    .any(|t| t.property == channel.target().property())
            {
                return Err("GLB animation requires distinct TRS targets without matrices".into());
            }
            tracks.push(Track::read(channel, bin, &mut budget)?);
        }
        Ok(motion)
    }

    // Called in breadth-first order, so a parent always precedes its children.
    pub(super) fn bind(
        &mut self,
        doc: &gltf::Document,
        node: &gltf::Node<'_>,
        parent: Option<usize>,
        world: Mat4,
        objects: Range<usize>,
    ) -> Result<bool, String> {
        let id = node.index();
        let source = &doc.as_json().nodes[id];
        self.parents[id] = parent;
        self.visited[id] = true;
        self.locals[id] = Mat4::from_cols_array_2d(&node.transform().matrix());
        let objects = if source.skin.is_some() { 0..0 } else { objects };
        if source
            .rotation
            .is_some_and(|r| (Quat::from_array(r.0).length() - 1.).abs() > 0.001)
            || (source.matrix.is_some()
                && (source.translation.is_some()
                    || source.rotation.is_some()
                    || source.scale.is_some()))
        {
            return Err("Invalid GLB node TRS".into());
        }
        self.worlds[id] = world;
        let tracks = self.tracks.remove(&id).unwrap_or_default();
        let mut curve = parent.and_then(|p| self.curves[p]);
        for track in &tracks {
            self.duration = self.duration.max(track.times[track.times.len() - 1]);
            curve = Some(
                if track.curve == Curve::Step && curve != Some(Interpolation::Linear) {
                    Interpolation::Hold
                } else {
                    Interpolation::Linear
                },
            );
        }
        self.curves[id] = curve;
        if let Some(camera) = node.camera() {
            let camera = &doc.as_json().cameras[camera.index()];
            let perspective = matches!(
                camera.type_,
                Checked::Valid(gltf::json::camera::Type::Perspective)
            );
            if perspective != camera.perspective.is_some()
                || perspective == camera.orthographic.is_some()
            {
                return Err("GLB camera type and lens disagree".into());
            }
            if let Some(lens) = &camera.perspective {
                if !(0. < lens.yfov && lens.yfov < std::f32::consts::PI)
                    || lens.znear <= 0.
                    || lens.zfar.is_some_and(|far| far <= lens.znear)
                    || lens.aspect_ratio.is_some_and(|aspect| aspect <= 0.)
                {
                    return Err("Invalid GLB camera projection".into());
                }
                if self
                    .camera
                    .is_none_or(|(other, _)| curve.is_some() && self.curves[other].is_none())
                {
                    self.camera = Some((id, lens.yfov.to_degrees()));
                }
            }
        }
        if curve.is_none() {
            return Ok(false);
        }
        let pose = (!tracks.is_empty()).then(|| {
            let (p, q, s) = node.transform().decomposed();
            Pose {
                position: p.into(),
                orientation: Quat::from_array(q).normalize(),
                scale: s.into(),
            }
        });
        self.nodes.push(MovingNode {
            id,
            parent,
            objects,
            local: Mat4::from_cols_array_2d(&node.transform().matrix()),
            pose,
            tracks,
            mirrored: false,
        });
        Ok(true)
    }

    pub(super) fn bake(mut self, scene: &mut Scene) -> Result<(), String> {
        if !self.tracks.is_empty() {
            return Err(
                "The selected animation targets nodes outside the default GLB scene".into(),
            );
        }
        let mut animated = vec![false; self.locals.len()];
        for node in &self.nodes {
            animated[node.id] = !node.tracks.is_empty();
        }
        for skin in &mut self.bound {
            skin.bind(scene, &self.parents, &self.visited, &self.curves, &animated)?;
            if skin.track_count() == 0 {
                skin.apply(scene, &self.worlds, &self.locals, 1)?;
            }
        }
        if let Some((id, fov)) = self.camera {
            scene.camera.fov = fov;
            if let Some(curve) = self.curves[id] {
                scene.camera_curve = curve;
            } else {
                scene.camera = camera_at(self.worlds[id], scene.camera, None)?;
                self.camera = None;
            }
        }
        if self.nodes.is_empty() {
            if !self.bound.is_empty() {
                scene.seek(1)?;
            }
            return Ok(());
        }
        self.bound.retain(|skin| skin.track_count() != 0);

        // A moving armature can have many stationary local joints. The skin
        // reads their rest matrices directly. Only propagate inherited motion
        // when a mesh, camera, armature parent or keyed descendant needs it.
        // Start with all explicit channels so they are always validated.
        let mut needed = animated;
        if let Some((id, _)) = self.camera {
            needed[id] = true;
        }
        for skin in &self.bound {
            if let Some(id) = skin.armature_parent() {
                needed[id] = true;
            }
        }
        // bind() visited parents first, so a single reverse pass reaches
        // every ancestor without walking the same chains for each leaf.
        for node in self.nodes.iter().rev() {
            needed[node.id] |= !node.objects.is_empty();
            if needed[node.id]
                && let Some(parent) = node.parent
            {
                needed[parent] = true;
            }
        }
        self.nodes.retain(|node| needed[node.id]);
        // Include the terminal key. Compare in the original f32 time domain to
        // avoid adding a spurious frame for clocks exported as frame / fps.
        let fps = scene.fps as f32;
        let last = (self.duration * fps).round();
        if last >= 100_000. {
            return Err("GLB animation exceeds 100,000 frames".into());
        }
        let frames = 1 + last as usize + usize::from(last / fps < self.duration);
        let outputs = self.nodes.iter().map(|n| n.objects.len()).sum::<usize>()
            + self
                .bound
                .iter()
                .map(skin::Binding::track_count)
                .sum::<usize>()
            + usize::from(self.camera.is_some());
        if frames > 100_000 || self.nodes.len().max(outputs) > MAX_NODE_FRAMES / frames {
            return Err("GLB animation exceeds the frame or node-frame limit".into());
        }
        scene.end = frames as u32;
        // Propagate two flags in the existing parent-first pass. Copying lists
        // of ancestor key times would multiply dense tracks by every descendant.
        let mut local_cuts = vec![false; self.locals.len()];
        let mut world_cuts = vec![false; self.worlds.len()];
        let mut previous = 0.;
        for frame in 1..=scene.end {
            let time = (frame - 1) as f32 / fps;
            for node in &mut self.nodes {
                let parent = node.parent.map_or(Mat4::IDENTITY, |i| self.worlds[i]);
                let mut cut = false;
                self.locals[node.id] = node.sample(time, previous, &mut cut)?;
                local_cuts[node.id] = cut;
                world_cuts[node.id] = cut || node.parent.is_some_and(|i| world_cuts[i]);
                let mut world = parent * self.locals[node.id];
                if !world.is_finite() {
                    return Err("Non-finite GLB animation transform".into());
                }
                self.worlds[node.id] = world;
                if node.objects.is_empty() {
                    continue;
                }
                let objects = &mut scene.objects[node.objects.clone()];
                // The editor requires positive scale. Reflect local geometry once,
                // leaving the unmodified world matrix available to child nodes.
                if frame == 1 && Mat3::from_mat4(world).determinant() < 0. {
                    node.mirrored = true;
                    for object in &mut *objects {
                        let mesh = Arc::make_mut(&mut object.mesh);
                        for point in &mut mesh.positions {
                            point.x = -point.x;
                        }
                        mesh.flip_normals();
                    }
                }
                if node.mirrored {
                    world.x_axis = -world.x_axis;
                }
                let mut transform = decompose(world)?.ok_or(
                    "Animated GLB shear, reflection changes or scale outside the editor range",
                )?;
                if let Some((_, prev)) = objects[0].keys.last_key_value() {
                    transform.rotation = continuous_angles(transform.rotation, prev.rotation);
                }
                for object in objects {
                    object.interpolation = self.curves[node.id].unwrap_or_default();
                    object.keys.insert(frame, transform);
                    if world_cuts[node.id] {
                        object.shutter_cuts.push(frame);
                    }
                }
            }
            for skin in &self.bound {
                skin.apply(scene, &self.worlds, &self.locals, frame)?;
                skin.record_cuts(scene, &world_cuts, &local_cuts, frame);
            }
            if let Some((id, _)) = self.camera {
                let previous = scene.camera_keys.last_key_value().map(|(_, c)| c.yaw);
                let key = camera_at(self.worlds[id], scene.camera, previous)?;
                scene.camera_keys.insert(frame, key);
                if world_cuts[id] {
                    scene.camera_shutter_cuts.push(frame);
                }
            }
            previous = time;
        }
        scene.seek(1)?;
        Ok(())
    }
}

fn camera_at(world: Mat4, mut camera: Camera, previous: Option<f32>) -> Result<Camera, String> {
    // glTF looks along local -Z. The editor uses a world-up orbit camera.
    let back = world
        .z_axis
        .truncate()
        .try_normalize()
        .ok_or("Invalid GLB camera direction")?;
    let mut yaw = back.x.atan2(back.z);
    if let Some(prev) = previous {
        yaw += ((prev - yaw) / TAU).round() * TAU;
    }
    camera.yaw = yaw;
    let limit = FRAC_PI_2 - 1e-5;
    camera.pitch = back.y.atan2(back.x.hypot(back.z)).clamp(-limit, limit);
    camera.target = Vec3::ZERO;
    camera.target = world.w_axis.truncate() - camera.eye();
    Ok(camera)
}
