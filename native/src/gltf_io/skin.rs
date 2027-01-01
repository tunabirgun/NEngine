//! Emit standard glTF skins. Keep mesh roots at identity, with object
//! transforms on the separate parent of the joint tree.
use super::*;
use crate::rig::Rig;

pub(super) fn attributes(buffer: &mut GeometryBuffer, attributes: &mut Value, rig: &Rig) {
    let weights = rig.influences();
    let offset = buffer.bytes.len();
    for _ in weights {
        buffer.bytes.extend([0u8, 1, 2, 3]);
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
            let mut poses: Vec<_> = (1..=scene.end).map(|f| rig.orientations(f)).collect();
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
    joints: [usize; 4],
    centers: [Vec3; 4],
    weights: Vec<[f32; 4]>,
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
        if skin.joints().len() != 4 {
            return Err("Expected a skinned mesh with four connected joints".into());
        }
        let joints: [usize; 4] = skin
            .joints()
            .map(|j| j.index())
            .collect::<Vec<_>>()
            .try_into()
            .unwrap();
        if joints
            .iter()
            .enumerate()
            .any(|(i, j)| joints[..i].contains(j))
        {
            return Err("Duplicate GLB skin joints".into());
        }
        let a = skin
            .inverse_bind_matrices()
            .ok_or("Skin needs inverse bind matrices")?;
        check_bounds(&a, bin.len())?;
        if a.count() != 4
            || a.dimensions() != Dimensions::Mat4
            || a.data_type() != DataType::F32
            || a.normalized()
        {
            return Err("Invalid skin bind matrix layout".into());
        }
        let mut centers = [Vec3::ZERO; 4];
        for (i, matrix) in skin
            .reader(|_| Some(bin))
            .read_inverse_bind_matrices()
            .ok_or("Unreadable bind matrices")?
            .enumerate()
        {
            let m = Mat4::from_cols_array_2d(&matrix);
            centers[i] = -m.w_axis.truncate();
            if !m.is_finite() || !m.abs_diff_eq(Mat4::from_translation(-centers[i]), 1e-5) {
                return Err("Skin needs translation-only inverse bind matrices".into());
            }
        }
        if prim.get(&Semantic::Joints(1)).is_some() || prim.get(&Semantic::Weights(1)).is_some() {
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
        let joint_ids = reader
            .read_joints(0)
            .ok_or("Unreadable joint indices")?
            .into_u16();
        let values = reader
            .read_weights(0)
            .ok_or("Unreadable weights")?
            .into_f32();
        for (ids, ws) in joint_ids.zip(values) {
            let mut row = [0.; 4];
            for (i, w) in ids.into_iter().zip(ws) {
                if i >= 4 || !(0.0..=1.).contains(&w) {
                    return Err("Invalid joint or influence".into());
                }
                row[i as usize] += w;
            }
            let total = row.iter().sum::<f32>();
            if (total - 1.).abs() > 0.01 {
                return Err("Skin weights must sum to one".into());
            }
            weights.push(row.map(|v| v / total));
        }
        if weights.len() != count {
            return Err("Incomplete skin stream".into());
        }
        Ok(Self {
            object,
            joints,
            centers,
            weights,
            root: None,
            moving: false,
            posing: false,
        })
    }

    pub(super) fn bind(
        &mut self,
        scene: &mut Scene,
        parents: &[Option<usize>],
        visited: &[bool],
        curves: &[Option<Interpolation>],
    ) -> Result<(), String> {
        if self
            .joints
            .iter()
            .any(|&i| !visited.get(i).copied().unwrap_or(false))
        {
            return Err("Joint is outside the GLB scene".into());
        }
        self.root = parents[self.joints[0]];
        let obj = &mut scene.objects[self.object];
        if let Some(curve) = self.root.and_then(|i| curves[i]) {
            obj.interpolation = curve;
            self.moving = true;
        }
        self.posing = self.joints.iter().any(|&j| curves[j].is_some());
        let relative = self
            .joints
            .map(|node| parents[node].and_then(|p| self.joints.iter().position(|&j| j == p)));
        obj.rig = Some(Rig::from_bind(
            self.centers,
            relative,
            std::mem::take(&mut self.weights),
        )?);
        obj.base = Some(obj.mesh.clone());
        Ok(())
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
        if self.joints.iter().any(|&i| local[i])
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
            let mut rotations = [Quat::IDENTITY; 4];
            for (i, (_, _, offset)) in rig.joints().into_iter().enumerate() {
                let m = locals[self.joints[i]];
                let orientation = Quat::from_mat3(&Mat3::from_mat4(m)).normalize();
                if !orientation.is_finite()
                    || !m.abs_diff_eq(Mat4::from_rotation_translation(orientation, offset), 1e-5)
                {
                    return Err(
                        "Expected fixed joint offsets and rotation-only bone animation".into(),
                    );
                }
                rotations[i] = orientation;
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
