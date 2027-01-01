use super::*;

fn bound(rig: Rig) -> Scene {
    let mut scene = Scene::empty();
    scene.end = 3;
    let mut o = Object::new("Fork", Mesh::cube(), false);
    o.base = Some(o.mesh.clone());
    o.rig = Some(rig);
    scene.objects.push(o);
    scene
}

fn fork() -> Scene {
    let centers = vec![
        Vec3::ZERO,
        Vec3::Y,
        Vec3::Y,
        Vec3::Y - Vec3::X,
        Vec3::Y + Vec3::X,
        2. * Vec3::Y + Vec3::X,
    ];
    let parents = vec![None, Some(0), Some(0), Some(1), Some(2), Some(4)];
    let mut rig = Rig::from_skin(
        centers,
        parents,
        vec![[0.5, 0.25, 0.125, 0.125]; 8],
        vec![[5, 0, 3, 2]; 8],
    )
    .unwrap();
    rig.key(1, true);
    let mut pose = vec![Quat::IDENTITY; rig.len()];
    pose[1] = Quat::from_rotation_z(0.23);
    pose[5] = Quat::from_rotation_x(-0.65);
    rig.import_pose(pose, Some(3));
    bound(rig)
}

fn encode(scene: &Scene) -> Vec<u8> {
    let mut bytes = Vec::new();
    write(scene, &mut bytes).unwrap();
    bytes
}

fn edit(bytes: &[u8], change: impl FnOnce(&mut Value, &mut [u8])) -> Vec<u8> {
    let mut glb = Glb::from_slice(bytes).unwrap();
    let mut root: Value = serde_json::from_slice(&glb.json).unwrap();
    change(&mut root, glb.bin.as_mut().unwrap().to_mut());
    glb.json = serde_json::to_vec(&root).unwrap().into();
    glb.to_vec().unwrap()
}

fn offset(root: &Value, accessor: &Value) -> usize {
    let view = &root["accessors"][accessor.as_u64().unwrap() as usize]["bufferView"];
    root["bufferViews"][view.as_u64().unwrap() as usize]["byteOffset"]
        .as_u64()
        .unwrap() as usize
}

fn joints_offset(root: &Value) -> usize {
    offset(
        root,
        &root["meshes"][0]["primitives"][0]["attributes"]["JOINTS_0"],
    )
}

#[test]
fn branched_sparse_skin_round_trips_with_unordered_joint_list() {
    let mut scene = fork();
    let ordered = encode(&scene);
    let swapped = edit(&ordered, |root, bin| {
        let skin = &mut root["skins"][0];
        skin["joints"].as_array_mut().unwrap().swap(0, 1);
        let start = offset(root, &root["skins"][0]["inverseBindMatrices"]);
        bin[start..start + 128].rotate_left(64);
        let start = joints_offset(root);
        for slot in &mut bin[start..start + 8 * 4] {
            if *slot <= 1 {
                *slot = 1 - *slot;
            }
        }
    });
    for bytes in [ordered, swapped] {
        let mut loaded = decode_scene(&bytes, Some(scene.fps)).unwrap();
        let actual = loaded.objects[0].rig.as_ref().unwrap();
        let expected = scene.objects[0].rig.as_ref().unwrap();
        assert_eq!(actual.joints(), expected.joints());
        assert_eq!(actual.indices(0), expected.indices(0));
        assert_eq!(actual.influences(), expected.influences());
        for frame in 1..=3 {
            scene.seek(frame).unwrap();
            loaded.seek(frame).unwrap();
            for (&a, &b) in scene.objects[0]
                .mesh
                .positions
                .iter()
                .zip(&loaded.objects[0].mesh.positions)
            {
                assert!(a.abs_diff_eq(b, 1e-5));
            }
        }
    }
}

#[test]
fn small_and_maximum_skins_support_static_and_armature_only_motion() {
    for count in [1, 2, 3, MAX_BONES] {
        let mut scene = bound(Rig::bind_count(&Mesh::cube(), count).unwrap());
        for moving in [false, true] {
            let o = &mut scene.objects[0];
            if moving {
                o.keys.insert(1, o.transform);
                o.keys.insert(
                    3,
                    Transform {
                        position: Vec3::X,
                        ..o.transform
                    },
                );
            }
            let loaded = decode_scene(&encode(&scene), Some(scene.fps)).unwrap();
            let o = &loaded.objects[0];
            let rig = o.rig.as_ref().unwrap();
            assert_eq!(rig.len(), count);
            assert!(rig.frames().next().is_none());
            assert_eq!(!o.keys.is_empty(), moving);
            for i in 0..o.mesh.positions.len() {
                assert!(rig.indices(i).into_iter().all(|id| usize::from(id) < count));
            }
        }
    }
}

#[test]
fn rejects_invalid_joint_lists_roots_attributes_and_matrix_counts() {
    let scene = fork();
    let data = encode(&scene);
    let reject = |bytes: Vec<u8>| assert!(decode_scene(&bytes, Some(scene.fps)).is_err());
    for joints in [
        json!([]),
        json!([1, 2, 2, 4, 5, 6]),
        json!([1, 2, 3, 4, 5, 99]),
        json!(vec![1; MAX_BONES + 1]),
    ] {
        reject(edit(&data, |root, _| root["skins"][0]["joints"] = joints));
    }
    reject(edit(&data, |root, _| {
        root["skins"][0]["skeleton"] = json!(2)
    }));
    reject(edit(&data, |root, _| {
        root["nodes"][1]["children"] = json!([2]);
        root["nodes"][0]["children"] = json!([1, 3]);
    }));
    reject(edit(&data, |root, _| {
        let id = root["skins"][0]["inverseBindMatrices"].as_u64().unwrap() as usize;
        root["accessors"][id]["count"] = json!(5);
    }));
    reject(edit(&data, |root, _| {
        let attributes = &mut root["meshes"][0]["primitives"][0]["attributes"];
        attributes["JOINTS_2"] = attributes["JOINTS_0"].clone();
    }));
    for index in [6, 255] {
        reject(edit(&data, |root, bin| bin[joints_offset(root)] = index));
    }
    reject(edit(&data, |root, bin| {
        let start = joints_offset(root);
        bin[start] = bin[start + 1];
    }));
}

#[test]
fn animation_budget_charges_every_joint_and_each_shared_skin_instance() {
    let mut scene = bound(Rig::bind_count(&Mesh::cube(), MAX_BONES).unwrap());
    scene.objects[0].rig.as_mut().unwrap().key(1, true);
    scene.end = (MAX_NODE_FRAMES / MAX_BONES) as u32;
    assert!(animation_budget(&scene).is_ok());
    scene.end += 1;
    assert!(animation_budget(&scene).is_err());
    scene.end = 2;
    let bytes = edit(&encode(&scene), |root, bin| {
        let clock = &root["animations"][0]["samplers"][0]["input"];
        let start = offset(root, clock);
        let time = 8000. / scene.fps as f32;
        bin[start + 4..start + 8].copy_from_slice(&time.to_le_bytes());
        let id = clock.as_u64().unwrap() as usize;
        root["accessors"][id]["max"] = json!([time]);
        let nodes = root["nodes"].as_array_mut().unwrap();
        let id = nodes.len();
        nodes.push(nodes.last().unwrap().clone());
        root["scenes"][0]["nodes"]
            .as_array_mut()
            .unwrap()
            .push(json!(id));
    });
    let error = decode_scene(&bytes, Some(scene.fps)).err().unwrap();
    assert!(error.contains("node-frame"), "{error}");
}
