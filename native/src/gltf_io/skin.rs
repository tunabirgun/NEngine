//! Emit standard glTF skins. Keep mesh roots at identity, with object
//! transforms on the separate parent of the joint tree.
use super::*;
use crate::rig::{MAX_BONES, Rig};

#[cfg(test)]
mod variable;

pub(super) fn attributes(buffer: &mut GeometryBuffer, attributes: &mut Value, rig: &Rig) {
    let weights = rig.influences();
    let offset = buffer.bytes.len();
    for vertex in 0..weights.len() {
        buffer.bytes.extend(rig.indices(vertex));
    }
    let view = buffer.add_view(offset, 34962);
    attributes["JOINTS_0"] = json!(buffer.accessors.len());
    buffer
        .accessors
        .push(json!({"bufferView":view,"componentType":5121,"count":weights.len(),"type":"VEC4"}));
    let id = buffer.animation_data("VEC4", weights.iter().copied());
    attributes["WEIGHTS_0"] = json!(id);
    buffer.views.last_mut().unwrap()["target"] = json!(34962);
}

pub(super) fn append(
    scene: &Scene,
    buffer: &mut GeometryBuffer,
    nodes: &mut Vec<Value>,
    roots: &mut Vec<usize>,
    clip: &mut Option<(Value, usize)>,
) -> Vec<Value> {
    let mut skins = Vec::new();
    for (id, o) in scene.objects.iter().filter(|o| o.visible).enumerate() {
        let Some(rig) = &o.rig else { continue };
        let joints = rig.joints();
        let inverse = buffer.animation_data(
            "MAT4",
            joints
                .iter()
                .map(|(_, p, _)| Mat4::from_translation(-*p).to_cols_array()),
        );
        let first = nodes.len();
        nodes[id].as_object_mut().unwrap().remove("mesh");
        nodes[id]["children"] = json!([first]);
        nodes[id]["name"] = json!(format!("{} · Armature", o.name));
        let orientation = rig.orientations(scene.frame);
        let mut indices = Vec::new();
        for (i, (_, _, translation)) in joints.iter().enumerate() {
            let mut joint = json!({"name":format!("Bone {}",i+1),"translation":translation,"rotation":orientation[i].to_array()});
            let children: Vec<_> = joints
                .iter()
                .enumerate()
                .filter(|(_, j)| j.0 == Some(i))
                .map(|(index, _)| first + index)
                .collect();
            if !children.is_empty() {
                joint["children"] = json!(children);
            }
            indices.push(nodes.len());
            nodes.push(joint);
        }
        if rig.frames().next().is_some() {
            let (clip, clock) = clip
                .as_mut()
                .expect("The animation budget includes rig tracks");
            let samples: Vec<_> = (1..=scene.end).map(|f| rig.orientations(f)).collect();
            // Pre-cut holds reuse an entire pose without copying every joint.
            let mut poses: Vec<_> = samples.iter().collect();
            let clock = bake_cuts(buffer, *clock, scene.fps, &rig.shutter_cuts, &mut poses);
            for (i, &index) in indices.iter().enumerate() {
                let mut last = Quat::IDENTITY;
                let output = buffer.animation_data(
                    "VEC4",
                    poses.iter().map(|rot| {
                        let q = rot[i].normalize();
                        last = if last.dot(q) < 0. { -q } else { q };
                        last.to_array()
                    }),
                );
                let samplers = clip["samplers"].as_array_mut().unwrap();
                let sampler = samplers.len();
                samplers.push(json!({"input":clock,"output":output,"interpolation":"LINEAR"}));
                clip["channels"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"sampler":sampler,"target":{"node":index,"path":"rotation"}}));
            }
        }
        roots.push(nodes.len());
        nodes.push(json!({"name":o.name,"mesh":id,"skin":skins.len()}));
        skins.push(json!({"joints":indices,"skeleton":first,"inverseBindMatrices":inverse}));
    }
    skins
}

pub(super) struct Binding {
    object: usize,
    joints: Vec<usize>,
    centers: Vec<Vec3>,
    offsets: Vec<Vec3>,
    indices: Vec<[u8; 4]>,
    weights: Vec<[f32; 4]>,
    skeleton: Option<usize>,
    root: Option<usize>,
    moving: bool,
    posing: bool,
}

impl Binding {
    pub(super) fn read(
        skin: gltf::Skin<'_>,
        prim: &gltf::Primitive<'_>,
        bin: &[u8],
        count: usize,
        object: usize,
    ) -> Result<Self, String> {
        if !(1..=MAX_BONES).contains(&skin.joints().len()) {
            return Err(format!("Expected 1 to {MAX_BONES} connected skin joints"));
        }
        let joints: Vec<_> = skin.joints().map(|j| j.index()).collect();
        if joints
            .iter()
            .enumerate()
            .any(|(i, j)| joints[..i].contains(j))
        {
            return Err("Duplicate GLB skin joints".into());
        }
        let a = skin
            .inverse_bind_matrices()
            .ok_or("Importing a skinned mesh requires inverse bind matrices")?;
        check_bounds(&a, bin.len())?;
        if a.count() != joints.len()
            || a.dimensions() != Dimensions::Mat4
            || a.data_type() != DataType::F32
            || a.normalized()
        {
            return Err("Invalid skin bind matrix layout".into());
        }
        let mut centers = Vec::with_capacity(joints.len());
        for matrix in skin
            .reader(|_| Some(bin))
            .read_inverse_bind_matrices()
            .ok_or("Unreadable bind matrices")?
        {
            let m = Mat4::from_cols_array_2d(&matrix);
            let center = -m.w_axis.truncate();
            if !m.is_finite() || !m.abs_diff_eq(Mat4::from_translation(-center), 1e-5) {
                return Err("Skin needs translation-only inverse bind matrices".into());
            }
            centers.push(center);
        }
        if centers.len() != joints.len() {
            return Err("Incomplete skin bind matrices".into());
        }
        if prim.attributes().any(|(semantic, _)| {
            matches!(semantic, Semantic::Joints(i) | Semantic::Weights(i) if i != 0)
        }) {
            return Err("Only four joint influences per vertex are supported".into());
        }
        let ids = prim
            .get(&Semantic::Joints(0))
            .ok_or("Missing joint indices")?;
        let ws = prim
            .get(&Semantic::Weights(0))
            .ok_or("Missing joint weights")?;
        for a in [&ids, &ws] {
            check_bounds(a, bin.len())?;
            if a.dimensions() != Dimensions::Vec4 || a.count() != count {
                return Err("Skin attribute count mismatch".into());
            }
        }
        if !matches!(ids.data_type(), DataType::U8 | DataType::U16)
            || ids.normalized()
            || !matches!(
                (ws.data_type(), ws.normalized()),
                (DataType::F32, false) | (DataType::U8 | DataType::U16, true)
            )
        {
            return Err("Invalid skin vertex attribute types".into());
        }
        let reader = prim.reader(|_| Some(bin));
        let mut weights = Vec::with_capacity(count);
        let mut indices = Vec::with_capacity(count);
        let joint_ids = reader
            .read_joints(0)
            .ok_or("Unreadable joint indices")?
            .into_u16();
        let values = reader
            .read_weights(0)
            .ok_or("Unreadable weights")?
            .into_f32();
        for (ids, ws) in joint_ids.zip(values) {
            if ids.iter().any(|&i| usize::from(i) >= joints.len())
                || ws.iter().any(|w| !(0.0..=1.).contains(w))
            {
                return Err("Invalid joint or influence".into());
            }
            let total = ws.iter().sum::<f32>();
            if (total - 1.).abs() > 0.01 {
                return Err("Skin weights must sum to one".into());
            }
            indices.push(ids.map(|i| i as u8));
            weights.push(ws.map(|v| v / total));
        }
        if weights.len() != count {
            return Err("Incomplete skin stream".into());
        }
        Ok(Self {
            object,
            joints,
            centers,
            offsets: Vec::new(),
            indices,
            weights,
            skeleton: skin.skeleton().map(|node| node.index()),
            root: None,
            moving: false,
            posing: false,
        })
    }

    // glTF permits any joint list order. Preserve existing parent-first lists,
    // otherwise remap the bind centers and JOINTS_0 slots along with the nodes.
    fn order_joints(&mut self, parents: &[Option<usize>]) -> Result<Vec<Option<usize>>, String> {
        let relative: Vec<_> = self
            .joints
            .iter()
            .map(|&node| parents[node].and_then(|p| self.joints.iter().position(|&j| j == p)))
            .collect();
        if relative.iter().filter(|p| p.is_none()).count() != 1 {
            return Err("Skin joints must form one connected tree".into());
        }
        let n = self.joints.len();
        let mut order = Vec::with_capacity(n);
        let mut remap = vec![None; n];
        for i in 0..n {
            let next = (0..n)
                .find(|&j| remap[j].is_none() && relative[j].is_none_or(|p| remap[p].is_some()))
                .ok_or("Cyclic skin joint hierarchy")?;
            remap[next] = Some(i);
            order.push(next);
        }
        if order.iter().copied().eq(0..n) {
            return Ok(relative);
        }
        self.joints = order.iter().map(|&i| self.joints[i]).collect();
        self.centers = order.iter().map(|&i| self.centers[i]).collect();
        for row in &mut self.indices {
            for slot in row {
                *slot = remap[usize::from(*slot)].unwrap() as u8;
            }
        }
        Ok(order
            .iter()
            .map(|&i| relative[i].and_then(|p| remap[p]))
            .collect())
    }

    pub(super) fn bind(
        &mut self,
        scene: &mut Scene,
        parents: &[Option<usize>],
        visited: &[bool],
        curves: &[Option<Interpolation>],
        animated: &[bool],
    ) -> Result<(), String> {
        if self
            .joints
            .iter()
            .any(|&i| !visited.get(i).copied().unwrap_or(false))
        {
            return Err("Joint is outside the GLB scene".into());
        }
        let relative = self.order_joints(parents)?;
        let base = self.joints[0];
        if let Some(skeleton) = self.skeleton
            && !std::iter::successors(Some(base), |&i| parents[i]).any(|i| i == skeleton)
        {
            return Err("GLB skeleton must be the root joint or its ancestor".into());
        }
        self.root = parents[base];
        let obj = &mut scene.objects[self.object];
        if let Some(curve) = self.root.and_then(|i| curves[i]) {
            obj.interpolation = curve;
            self.moving = true;
        }
        // Inherited armature motion needs object keys, not redundant pose keys.
        self.posing = self.joints.iter().any(|&j| animated[j]);
        let rig = Rig::from_skin(
            std::mem::take(&mut self.centers),
            relative,
            std::mem::take(&mut self.weights),
            std::mem::take(&mut self.indices),
        )?;
        self.offsets = rig
            .joints()
            .into_iter()
            .map(|(_, _, offset)| offset)
            .collect();
        obj.rig = Some(rig);
        obj.base = Some(obj.mesh.clone());
        Ok(())
    }

    pub(super) fn armature_parent(&self) -> Option<usize> {
        self.root
    }

    pub(super) fn track_count(&self) -> usize {
        usize::from(self.moving) + usize::from(self.posing) * self.joints.len()
    }

    pub(super) fn record_cuts(
        &self,
        scene: &mut Scene,
        world: &[bool],
        local: &[bool],
        frame: u32,
    ) {
        let o = &mut scene.objects[self.object];
        if self.root.is_some_and(|i| world[i]) {
            o.shutter_cuts.push(frame);
        }
        // Pose keys store local rotations. The object already carries the
        // armature's parent transform and any cuts inherited from above it.
        if self.posing
            && self.joints.iter().any(|&i| local[i])
            && let Some(rig) = &mut o.rig
        {
            rig.shutter_cuts.push(frame);
        }
    }

    pub(super) fn apply(
        &self,
        scene: &mut Scene,
        worlds: &[Mat4],
        locals: &[Mat4],
        frame: u32,
    ) -> Result<(), String> {
        let o = &mut scene.objects[self.object];
        if self.moving || frame == 1 {
            let world = self.root.map_or(Mat4::IDENTITY, |i| worlds[i]);
            let mut t = decompose(world)?.ok_or("Unsupported armature reflection or shear")?;
            if self.moving {
                if let Some((_, prev)) = o.keys.last_key_value() {
                    t.rotation = continuous_angles(t.rotation, prev.rotation);
                }
                o.keys.insert(frame, t);
            } else {
                o.transform = t;
            }
        }
        if self.posing || frame == 1 {
            let rig = o.rig.as_mut().ok_or("Missing bound rig")?;
            let mut rotations = Vec::with_capacity(self.joints.len());
            for (&id, &offset) in self.joints.iter().zip(&self.offsets) {
                let m = locals[id];
                let orientation = Quat::from_mat3(&Mat3::from_mat4(m)).normalize();
                if !orientation.is_finite()
                    || !m.abs_diff_eq(Mat4::from_rotation_translation(orientation, offset), 1e-5)
                {
                    return Err(
                        "Expected fixed joint offsets and rotation-only bone animation".into(),
                    );
                }
                rotations.push(orientation);
            }
            rig.import_pose(rotations, self.posing.then_some(frame));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn armature_step_and_joint_step_hold_independent_tracks() {
        let mut original = Scene::empty();
        original.end = 2;
        let mut o = Object::new("Bound", Mesh::cube(), false);
        o.bind_rig().unwrap();
        let rig = o.rig.as_mut().unwrap();
        rig.key(1, true);
        rig.import_pose([Quat::from_rotation_z(0.2); 4], Some(2));
        o.keys.insert(1, o.transform);
        o.keys.insert(
            2,
            Transform {
                position: Vec3::X,
                ..o.transform
            },
        );
        original.objects.push(o);
        let mut data = Vec::new();
        write(&original, &mut data).unwrap();
        for on_joint in [false, true] {
            let mut glb = Glb::from_slice(&data).unwrap();
            let mut root: Value = serde_json::from_slice(&glb.json).unwrap();
            // Object translation is the first sampler, followed by rotation,
            // scale, and one rotation per joint.
            let sampler = if on_joint { 3usize } else { 0 };
            root["animations"][0]["samplers"][sampler]["interpolation"] = json!("STEP");
            glb.json = serde_json::to_vec(&root).unwrap().into();
            let mut scene = decode_scene(&glb.to_vec().unwrap(), Some(original.fps)).unwrap();
            for (frame, offset) in [(1, 0.25), (2, -0.25)] {
                scene.seek(frame).unwrap();
                let sub = scene.exposure_at(offset).unwrap();
                let center = &scene.objects[0];
                let sample = &sub.objects[0];
                assert_eq!(sample.transform == center.transform, !on_joint);
                assert_eq!(sample.mesh.positions == center.mesh.positions, on_joint);
            }
            if on_joint {
                let mut baked = Vec::new();
                write(&scene, &mut baked).unwrap();
                let reloaded = decode_scene(&baked, Some(original.fps)).unwrap();
                assert!(
                    reloaded.objects[0]
                        .rig
                        .as_ref()
                        .unwrap()
                        .shutter_cuts
                        .contains(2)
                );
                let rig = scene.objects[0].rig.as_mut().unwrap();
                rig.move_key(2, 4).unwrap();
                assert_eq!(rig.orientations(3), rig.orientations(1));
                assert!(rig.shutter_cuts.contains(4));
                rig.key(4, false);
                assert!(rig.shutter_cuts.is_empty());
                scene.validate().unwrap();
            }
        }
    }
    #[test]
    fn rig_and_transform_round_trip_in_world_space() {
        let mut original = crate::rig::lotus();
        original.objects.truncate(1);
        let o = &mut original.objects[0];
        o.keys.insert(1, o.transform);
        let mut moved = o.transform;
        moved.position.x += 1.;
        o.keys.insert(100, moved);
        let mut data = Vec::new();
        write(&original, &mut data).unwrap();
        assert!(decode(&data).is_err());
        let mut loaded = decode_scene(&data, Some(original.fps)).unwrap();
        assert_eq!(original.end, loaded.end);
        for f in [1, 9, 37, 72, 95, 120, 144] {
            original.seek(f).unwrap();
            loaded.seek(f).unwrap();
            let a = &original.objects[0];
            let b = &loaded.objects[0];
            assert_eq!(a.mesh.triangles, b.mesh.triangles);
            for (&p, &q) in a.mesh.positions.iter().zip(&b.mesh.positions) {
                assert!(
                    a.matrix()
                        .transform_point3(p)
                        .abs_diff_eq(b.matrix().transform_point3(q), 1e-5)
                );
            }
        }
    }
}
