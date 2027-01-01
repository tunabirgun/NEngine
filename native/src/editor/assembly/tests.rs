use super::{MeshOperation::*, *};
use crate::scene::{Interpolation, Transform};
use glam::{Vec2, vec3, vec4};

fn objects() -> Editor {
    let mut scene = Scene::empty();
    for i in 0..4 {
        let mut o = Object::new(&format!("Item {i}"), Mesh::cube(), false);
        o.transform.position = vec3(1., 0., -0.5) * i as f32;
        o.transform.scale = vec3(1., 0.6, 0.7) + Vec3::splat(i as f32 * 0.1);
        o.transform.rotation = vec3(17., -11., 8.) * i as f32;
        o.material.color = vec3(0.25 * i as f32, 0.4, 0.8);
        scene.objects.push(o);
    }
    let mut ed = Editor::new(scene);
    ed.state.toggle(2);
    ed
}

fn world(o: &Object) -> Vec<Vec3> {
    o.mesh
        .positions
        .iter()
        .map(|&p| o.matrix().transform_point3(p))
        .collect()
}

#[test]
fn join_follows_the_active_origin_and_preserves_hidden_neighbors_and_masks() {
    let mut ed = objects();
    ed.state.scene.objects[1].visible = false;
    for (i, o) in ed.state.scene.objects.iter().enumerate() {
        ed.state
            .masks
            .replace_weights(i, &o.mesh, vec![i as u8 + 1; 8]);
    }
    let old = ed.state.clone();
    let expected = [0, 2]
        .into_iter()
        .flat_map(|i| world(&old.scene.objects[i]))
        .collect::<Vec<_>>();
    ed.assemble_mesh(Join).unwrap();
    assert_eq!(ed.state.selection(), [1]);
    assert_eq!(ed.state.scene.objects.len(), 3);
    assert!(!ed.state.scene.objects[0].visible);
    let joined = ed.state.active().unwrap();
    assert_eq!(joined.transform, old.scene.objects[2].transform);
    assert_eq!(joined.name, "Item 2");
    assert_eq!(joined.mesh.triangles.len(), 24);
    assert_eq!(joined.mesh.positions.len(), 16);
    for (p, q) in world(joined).iter().zip(expected) {
        assert!(p.distance(q) < 2e-6);
    }
    for (i, o) in ed.state.scene.objects.iter().enumerate() {
        let weights = ed.state.masks.weights(i, &o.mesh).unwrap();
        assert_eq!(weights[0], [2, 1, 4][i]);
        assert_eq!(weights[weights.len() - 1], [2, 3, 4][i]);
    }
    ed.undo();
    assert_eq!(ed.state.selection(), [0, 2]);
    assert_eq!(ed.state.selected, Some(2));
    assert!(!ed.dirty());
    ed.redo();
    ed.assemble_mesh(LooseParts).unwrap();
    assert_eq!(ed.state.selection(), [1, 3]);
    for (i, source) in [(1, 0), (3, 2)] {
        let obj = &ed.state.scene.objects[i];
        assert_eq!(
            ed.state.masks.weights(i, &obj.mesh).unwrap(),
            &[source as u8 + 1; 8]
        );
        assert!(
            obj.vertex_colors
                .as_ref()
                .unwrap()
                .iter()
                .all(|&c| c == old.scene.objects[source].material.color.extend(1.))
        );
    }
    ed.undo();
    assert_eq!(ed.state.active().unwrap().mesh.positions.len(), 16);
}

#[test]
fn paint_uv_and_shared_animation_survive_join_split_and_disk_round_trip() {
    let mut ed = objects();
    for (i, o) in ed.state.scene.objects.iter_mut().enumerate() {
        o.transform = Transform::default();
        o.keys.insert(1, o.transform);
        o.keys.insert(
            20,
            Transform {
                position: Vec3::Y,
                ..o.transform
            },
        );
        o.timing.set(1, [0.2, 0., 0.7, 1.]);
        o.interpolation = Interpolation::Ease;
        o.texture = Some(Arc::new(Texture {
            finish: Some(Arc::new(crate::texture::FinishMap {
                width: 1,
                height: 1,
                rgba: vec![0, 77, 159, 255],
            })),
            width: 1,
            height: 1,
            rgba: vec![230, 90, 25, 255],
            uv: (0..8).map(|v| Vec2::new(i as f32, v as f32)).collect(),
        }));
        o.vertex_colors = Some(Arc::new(vec![vec4(0.5, 0.5, 0.25, 0.6); 8]));
    }
    ed.assemble_mesh(Join).unwrap();
    let o = ed.state.active().unwrap();
    assert_eq!(o.material.color, Vec3::ONE);
    assert_eq!(
        o.vertex_colors.as_ref().unwrap()[8],
        vec4(0.25, 0.2, 0.2, 0.6)
    );
    assert_eq!(o.texture.as_ref().unwrap().uv[10], Vec2::new(2., 2.));
    ed.assemble_mesh(LooseParts).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("parts.noetic");
    crate::files::save(&ed.state.scene, &path, false).unwrap();
    let loaded = crate::files::load(&path).unwrap();
    for (i, x) in [(1, 0.), (3, 2.)] {
        let o = &loaded.objects[i];
        assert_eq!(
            o.texture.as_ref().unwrap().finish.as_ref().unwrap().rgba,
            [0, 77, 159, 255]
        );
        assert!(o.texture.as_ref().unwrap().uv.iter().all(|p| p.x == x));
        assert!(o.vertex_colors.as_ref().unwrap().iter().all(|p| p.w == 0.6));
        assert_eq!(o.at(10), loaded.objects[0].at(10));
        assert_eq!(o.timing.curve(1), loaded.objects[0].timing.curve(1));
    }
    let mut ed = Editor::new(loaded);
    ed.state.select(Some(1));
    ed.state.toggle(3);
    let original = ed.state.scene.objects[3].texture.clone();
    Arc::make_mut(ed.state.scene.objects[3].texture.as_mut().unwrap()).finish = None;
    assert!(ed.assemble_mesh(Join).unwrap_err().contains("image map"));
    ed.state.scene.objects[3].texture = original;
    ed.assemble_mesh(Join).unwrap();
    assert_eq!(ed.state.active().unwrap().keys.len(), 2);
}

#[test]
fn face_separation_copies_cut_boundary_attributes_and_undo_restores_selection() {
    let mut ed = objects();
    ed.state.select(Some(0));
    ed.mode = Mode::Edit;
    let o = &mut ed.state.scene.objects[0];
    o.mesh = Arc::new(Mesh::plane());
    let uv = vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y];
    o.texture = Some(Arc::new(Texture {
        finish: None,
        width: 1,
        height: 1,
        rgba: vec![255; 4],
        uv: uv.clone(),
    }));
    let original = o.mesh.clone();
    ed.state
        .masks
        .replace_weights(0, &original, vec![0, 60, 120, 180]);
    ed.state.select_component(1, Vec3::ZERO, false);
    ed.assemble_mesh(SelectedFaces).unwrap();
    assert_eq!(ed.mode, Mode::Edit);
    assert_eq!(ed.state.selection(), [4]);
    for id in [0, 4] {
        let o = &ed.state.scene.objects[id];
        assert_eq!(o.mesh.triangles.len(), 1);
        let mask = ed.state.masks.weights(id, &o.mesh).unwrap();
        for (i, p) in o.mesh.positions.iter().enumerate() {
            let src = original.positions.iter().position(|v| v == p).unwrap();
            assert_eq!(o.texture.as_ref().unwrap().uv[i], uv[src]);
            assert_eq!(mask[i], 60 * src as u8);
        }
    }
    ed.undo();
    assert_eq!(ed.mode, Mode::Edit);
    assert_eq!(ed.state.components.len(), 1);
    assert_eq!(ed.state.mask_count(), 3);
    assert!(Arc::ptr_eq(&ed.state.active().unwrap().mesh, &original));
}

#[test]
fn rejected_combinations_leave_the_scene_and_history_untouched() {
    for case in 0..7 {
        let mut ed = objects();
        let o = &mut ed.state.scene.objects[0];
        match case {
            0 => o.material.roughness = 0.8,
            1 => {
                o.keys.insert(1, Transform::default());
            }
            2 => o.vertex_colors = Some(Arc::new(vec![vec4(1., 1., 1., 0.5); 8])),
            3 => {
                o.texture = Some(Arc::new(Texture {
                    finish: None,
                    width: 1,
                    height: 1,
                    rgba: vec![255; 4],
                    uv: vec![Vec2::ZERO; 8],
                }))
            }
            4 => o.body = crate::dynamics::Body::fixed_sphere(),
            5 => o.smooth = true,
            _ => ed.state.scene.objects[2].visible = false,
        }
        let before = serde_json::to_vec(&ed.state.scene).unwrap();
        assert!(ed.assemble_mesh(Join).is_err(), "{case}");
        assert!(ed.undo.is_empty() && !ed.dirty());
        assert_eq!(before, serde_json::to_vec(&ed.state.scene).unwrap());
        assert_eq!(
            ed.assemble_mesh(JoinActiveSurface).is_ok(),
            matches!(case, 0 | 2 | 5)
        );
    }
}
