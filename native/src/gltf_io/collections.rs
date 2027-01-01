//! Use named, transform-free GLB nodes for collection branches. Parenting
//! happens after assigning indices for animation channels and skeletons.
use super::*;
use crate::scene::validate_collection;

pub(super) fn group(
    scene: &Scene,
    nodes: &mut Vec<Value>,
    roots: &mut Vec<usize>,
) -> Result<(), String> {
    let visible: Vec<_> = scene.objects.iter().filter(|o| o.visible).collect();
    let mut parents = HashMap::<&str, usize>::new();
    for id in std::mem::take(roots) {
        // The first nodes are objects (armature parents for rigged objects).
        // A skinned mesh also has a separate root. Put both under the same
        // branch without changing the joint tree or skin transforms.
        let path = if let Some(o) = visible.get(id) {
            o.collection.as_str()
        } else if let Some(mesh) = nodes[id]["mesh"].as_u64() {
            visible[mesh as usize].collection.as_str()
        } else {
            ""
        };
        let mut parent: Option<usize> = None;
        let mut link = |nodes: &mut Vec<Value>, parent: Option<usize>, child: usize| {
            if let Some(owner) = parent {
                nodes[owner]["children"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!(child));
            } else {
                roots.push(child);
            }
        };
        let mut length = 0;
        for part in path.split_terminator('/') {
            length += usize::from(length > 0) + part.len();
            let branch = &path[..length];
            parent = Some(*parents.entry(branch).or_insert_with(|| {
                let group = nodes.len();
                nodes.push(json!({"name":part,"children":[]}));
                link(nodes, parent, group);
                group
            }));
        }
        link(nodes, parent, id);
        if nodes.len() > 50_000 {
            return Err("Collection hierarchy exceeds 50,000 GLB nodes".into());
        }
    }
    Ok(())
}

pub(super) fn descend(node: &gltf::json::Node, path: &Arc<str>) -> Arc<str> {
    // Transform nodes are already handled by the world-space evaluator.
    // A third-party name outside the native limits must not block import.
    if let Some(name) = &node.name
        && node.mesh.is_none()
        && node.skin.is_none()
        && node.camera.is_none()
        && node.matrix.is_none()
        && node.rotation.is_none()
        && node.scale.is_none()
        && node.translation.is_none()
        && node.children.is_some()
        && !name.is_empty()
        && name.len() <= 256
        && !name.contains('/')
    {
        let candidate = if path.is_empty() {
            name.clone()
        } else {
            format!("{path}/{name}")
        };
        if validate_collection(&candidate).is_ok() {
            return Arc::from(candidate);
        }
    }
    path.clone()
}

pub(super) fn restore_order(scene: &mut Scene, mesh_order: Vec<usize>) {
    // A breadth-first traversal visits shallow objects first. For one mesh
    // per object the mesh array preserves scene order, including the order
    // used for staggered animations. Reorder only after baking node tracks.
    if scene.objects.iter().all(|o| o.collection.is_empty()) {
        return;
    }
    let mut order = mesh_order.clone();
    order.sort_unstable();
    if order.into_iter().eq(0..scene.objects.len()) {
        let mut entries: Vec<_> = mesh_order
            .into_iter()
            .zip(std::mem::take(&mut scene.objects))
            .collect();
        entries.sort_unstable_by_key(|(i, _)| *i);
        scene.objects = entries.into_iter().map(|(_, o)| o).collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grouped_glb_preserves_animation_order_roots_and_skin() {
        let mut scene = Scene::empty();
        scene.end = 3;
        for (i, path) in ["Parts/Inner", "", "Parts", "Parts/Inner", "Gövde/Çark"]
            .iter()
            .enumerate()
        {
            let mut o = Object::new(&format!("Tile {i}"), Mesh::cube(), false);
            o.collection = path.to_string();
            o.transform.position = Vec3::X * i as f32;
            if i == 0 {
                o.bind_rig().unwrap();
            }
            if i == 0 || i == 3 {
                o.keys.insert(1, o.transform);
                o.keys.insert(
                    3,
                    Transform {
                        position: o.transform.position + Vec3::Y,
                        ..o.transform
                    },
                );
            }
            scene.objects.push(o);
        }
        let mut hidden = Object::new("Hidden", Mesh::cube(), false);
        hidden.visible = false;
        hidden.collection = "Hidden branch".into();
        scene.objects.push(hidden);
        let mut bytes = Vec::new();
        write(&scene, &mut bytes).unwrap();
        let doc = gltf::Gltf::from_slice(&bytes).unwrap();
        let roots: Vec<_> = doc
            .default_scene()
            .unwrap()
            .nodes()
            .map(|n| n.name().unwrap())
            .collect();
        assert_eq!(roots, ["Parts", "Tile 1", "Gövde"]);
        let inner = doc.nodes().find(|n| n.name() == Some("Inner")).unwrap();
        assert_eq!(inner.children().count(), 3);
        let mut loaded = decode_scene(&bytes, Some(scene.fps)).unwrap();
        assert_eq!(loaded.objects.len(), 5);
        assert!(loaded.objects[0].rig.is_some());
        for frame in 1..=3 {
            scene.seek(frame).unwrap();
            loaded.seek(frame).unwrap();
            for (o, other) in loaded.objects.iter().zip(&scene.objects) {
                assert_eq!(o.name, other.name);
                assert_eq!(o.collection, other.collection);
                assert!(o.matrix().abs_diff_eq(other.matrix(), 1e-5));
            }
        }
    }
}
