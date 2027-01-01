//! A baked pose becomes a glTF morph target in the mesh's local space.
//! Linear weights blend the two adjacent poses without moving the node.
use super::*;

const MAX_FRAMES: u32 = 256;
const MAX_TARGETS: u32 = 2_048;
const MAX_BYTES: u64 = 64 << 20;

pub(super) fn frames(object: &Object, end: u32) -> u32 {
    object.cloth.as_ref().map_or(0, |c| c.frames().min(end))
}

#[derive(Default)]
struct Budget {
    targets: u32,
    bytes: u64,
}

impl Budget {
    fn charge(&mut self, object: &Object, count: u32, end: u32) -> Result<(), String> {
        if count < 2 {
            return Ok(());
        }
        if count > MAX_FRAMES {
            return Err(format!(
                "GLB supports up to {MAX_FRAMES} baked frames per cloth mesh. Shorten the timeline."
            ));
        }
        self.targets += count;
        if self.targets > MAX_TARGETS {
            return Err(format!(
                "GLB exceeds {MAX_TARGETS} cloth morph targets. Hide cloth meshes or shorten the timeline."
            ));
        }
        // Each key stores a time and one scalar per target. A held tail
        // needs one more key regardless of the length of the timeline.
        let keys = u64::from(count) + u64::from(count < end);
        let targets = u64::from(count);
        let stride = if object.smooth { 24 } else { 12 };
        self.bytes +=
            targets * object.mesh.positions.len() as u64 * stride + 4 * keys * (targets + 1);
        if self.bytes > MAX_BYTES {
            return Err("Cloth animation exceeds the 64 MiB GLB morph budget. Reduce mesh detail or shorten the timeline.".into());
        }
        Ok(())
    }
}

pub(super) fn budget(scene: &Scene) -> Result<usize, String> {
    let mut budget = Budget::default();
    for object in scene.objects.iter().filter(|o| o.visible) {
        budget.charge(object, frames(object, scene.end), scene.end)?;
    }
    Ok(budget.bytes as usize)
}

pub(super) fn append(
    scene: &Scene,
    buffer: &mut GeometryBuffer,
    meshes: &mut [Value],
    clip: &mut Value,
) -> Result<(), String> {
    for (id, object) in scene.objects.iter().filter(|o| o.visible).enumerate() {
        let count = frames(object, scene.end);
        if count < 2 {
            continue;
        }
        let cloth = object.cloth.as_ref().unwrap();
        let rest = object.base.as_deref().ok_or("Missing cloth rest mesh")?;
        // The base attributes already contain the evaluated playhead pose.
        // All-zero default weights preserve it even in a static mesh viewer.
        let basis = &object.mesh;
        let normals = object.smooth.then(|| export_normals(basis));
        let mut targets = Vec::with_capacity(count as usize);
        for frame in 1..=count {
            let mut pose = cloth.sample(rest, frame, 0.)?;
            if pose.positions.len() != basis.positions.len() || pose.triangles != basis.triangles {
                return Err("Cloth topology changed during GLB export".into());
            }
            let mut target = json!({});
            if let Some(base) = &normals {
                let mut delta = export_normals(&pose);
                for (n, original) in delta.iter_mut().zip(base) {
                    *n -= *original;
                }
                target["NORMAL"] = json!(buffer.vectors(&delta, false));
            }
            for (p, original) in pose.positions.iter_mut().zip(&basis.positions) {
                *p -= *original;
                if !p.is_finite() {
                    return Err(format!("Invalid cloth displacement at frame {frame}"));
                }
            }
            target["POSITION"] = json!(buffer.vectors(&pose.positions, true));
            targets.push(target);
        }
        meshes[id]["primitives"][0]["targets"] = Value::Array(targets);
        meshes[id]["weights"] = json!(vec![0_f32; count as usize]);

        let time = |frame: u32| (frame - 1) as f32 / scene.fps as f32;
        let keys = (1..=count).chain((count < scene.end).then_some(scene.end));
        let input = buffer.animation_data("SCALAR", keys.clone().map(|f| [time(f)]));
        buffer.accessors[input]["min"] = json!([0.]);
        buffer.accessors[input]["max"] = json!([time(scene.end)]);
        let output = buffer.animation_data(
            "SCALAR",
            keys.flat_map(|f| (1..=count).map(move |i| [f32::from(i == f.min(count))])),
        );
        let samplers = clip["samplers"].as_array_mut().unwrap();
        let sampler = samplers.len();
        samplers.push(json!({"input":input,"output":output,"interpolation":"LINEAR"}));
        clip["channels"]
            .as_array_mut()
            .unwrap()
            .push(json!({"sampler":sampler,"target":{"node":id,"path":"weights"}}));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gltf::animation::{Interpolation as Curve, Property, util::ReadOutputs};

    fn sheet(end: u32) -> Scene {
        let mut scene = Scene::empty();
        scene.end = end;
        scene.fps = 30;
        let mut object = Object::new("Sheet", Mesh::plane(), true);
        object.transform.position.y = 2.;
        crate::cloth::attach(&mut object, vec![0, 1]).unwrap();
        scene.objects.push(object);
        scene
    }

    fn export(scene: &Scene) -> gltf::Gltf {
        let mut data = Vec::new();
        write(scene, &mut data).unwrap();
        gltf::Gltf::from_slice(&data).unwrap()
    }

    #[test]
    fn defaults_and_morph_targets_match_local_positions_and_normals() {
        let mut scene = sheet(5);
        let static_asset = export(&scene);
        assert_eq!(static_asset.animations().len(), 0);
        crate::cloth::bake(&mut scene, |_| true).unwrap();
        scene.seek(3).unwrap();
        let object = &scene.objects[0];
        let rest = object.base.as_deref().unwrap();
        assert_ne!(rest.positions, object.mesh.positions);
        let asset = export(&scene);
        let mesh = asset.meshes().next().unwrap();
        assert_eq!(mesh.weights().unwrap(), &[0.; 5]);
        let primitive = mesh.primitives().next().unwrap();
        let reader = primitive.reader(|_| asset.blob.as_deref());
        let positions: Vec<_> = reader.read_positions().unwrap().map(Vec3::from).collect();
        let normals: Vec<_> = reader.read_normals().unwrap().map(Vec3::from).collect();
        assert_eq!(positions, object.mesh.positions);
        assert_eq!(normals, export_normals(&object.mesh));
        assert_eq!(reader.read_morph_targets().len(), 5);
        for (i, (p, n, _)) in reader.read_morph_targets().enumerate() {
            let pose = object
                .cloth
                .as_ref()
                .unwrap()
                .sample(rest, i as u32 + 1, 0.)
                .unwrap();
            let p = p.unwrap();
            let n = n.unwrap();
            assert_eq!(p.len(), positions.len());
            assert_eq!(n.len(), normals.len());
            for ((base, delta), expected) in positions.iter().zip(p).zip(&pose.positions) {
                assert!((*base + Vec3::from(delta)).abs_diff_eq(*expected, 1e-6));
            }
            for ((base, delta), expected) in normals.iter().zip(n).zip(export_normals(&pose)) {
                assert!((*base + Vec3::from(delta)).abs_diff_eq(expected, 1e-6));
            }
        }
        let clip = asset.animations().next().unwrap();
        assert_eq!(clip.channels().count(), 1);
        assert_eq!(
            clip.channels().next().unwrap().target().property(),
            Property::MorphTargetWeights
        );
    }

    #[test]
    fn visible_sheets_share_the_camera_clip_and_hold_the_last_pose() {
        let mut scene = sheet(5);
        crate::cloth::bake(&mut scene, |_| true).unwrap();
        let mut flat = scene.objects[0].clone();
        flat.smooth = false;
        flat.transform.position.x = 4.;
        flat.keys.insert(1, flat.transform);
        let mut moved = flat.transform;
        moved.position.x = 7.;
        flat.keys.insert(5, moved);
        scene.objects.push(flat);
        let mut hidden = scene.objects[0].clone();
        hidden.visible = false;
        scene.objects.insert(0, hidden);
        scene.camera_keys.insert(1, scene.camera);
        scene.end = 9;
        let asset = export(&scene);
        assert_eq!(asset.animations().len(), 1);
        let clip = asset.animations().next().unwrap();
        assert_eq!(clip.channels().count(), 7);
        let mut ids = Vec::new();
        for channel in clip.channels() {
            let node = channel.target().node();
            let reader = channel.reader(|_| asset.blob.as_deref());
            if channel.target().property() != Property::MorphTargetWeights {
                if node.camera().is_none() {
                    assert_eq!(node.index(), 1);
                    if let ReadOutputs::Translations(mut positions) = reader.read_outputs().unwrap()
                    {
                        assert_eq!(positions.next().unwrap()[0], 4.);
                        assert_eq!(positions.last().unwrap()[0], 7.);
                    }
                }
                continue;
            }
            assert!(matches!(
                node.transform(),
                gltf::scene::Transform::Decomposed { .. }
            ));
            ids.push(node.index());
            let mesh = node.mesh().unwrap();
            let primitive = mesh.primitives().next().unwrap();
            for target in primitive.morph_targets() {
                let positions = target.positions().unwrap();
                assert!(positions.min().is_some() && positions.max().is_some());
                assert_eq!(target.normals().is_some(), node.index() == 0);
            }
            assert_eq!(channel.sampler().interpolation(), Curve::Linear);
            let times: Vec<_> = reader.read_inputs().unwrap().collect();
            assert_eq!(times, [0., 1., 2., 3., 4., 8.].map(|i| i / 30.));
            let ReadOutputs::MorphTargetWeights(weights) = reader.read_outputs().unwrap() else {
                panic!()
            };
            let values: Vec<_> = weights.into_f32().collect();
            assert_eq!(values.len(), 6 * 5);
            for (i, row) in values.as_chunks::<5>().0.iter().enumerate() {
                let mut expected = [0.; 5];
                expected[i.min(4)] = 1.;
                assert_eq!(*row, expected);
            }
        }
        assert_eq!(ids, [0, 1]);
    }

    #[test]
    fn limits_include_all_visible_sheets_and_respect_shortened_ranges() {
        let mut scene = sheet(MAX_FRAMES + 1);
        crate::cloth::bake(&mut scene, |_| true).unwrap();
        let mut out = Vec::new();
        assert!(write(&scene, &mut out).unwrap_err().contains("256"));
        assert!(out.is_empty());
        scene.end = MAX_FRAMES;
        scene.objects = vec![scene.objects[0].clone(); (MAX_TARGETS / MAX_FRAMES + 1) as usize];
        assert!(write(&scene, &mut out).unwrap_err().contains("2048"));
        assert!(out.is_empty());
        scene.objects[0].visible = false;
        assert!(budget(&scene).is_ok());
        scene.end = 1;
        assert_eq!(export(&scene).animations().len(), 0);
        let mut budget = Budget::default();
        let mut dense = scene.objects[1].clone();
        Arc::make_mut(&mut dense.mesh)
            .positions
            .resize(6000, Vec3::ZERO);
        budget.charge(&dense, MAX_FRAMES, MAX_FRAMES).unwrap();
        assert!(
            budget
                .charge(&dense, MAX_FRAMES, MAX_FRAMES)
                .unwrap_err()
                .contains("64 MiB")
        );
    }
}
