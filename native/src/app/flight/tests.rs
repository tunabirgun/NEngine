use super::*;
use crate::scene::Object;

fn editor() -> Editor {
    let mut scene = Scene::empty();
    scene.objects.push(Object::new("Tile", Mesh::cube(), false));
    Editor::new(scene)
}

#[test]
fn each_preset_starts_at_the_existing_pose_and_bakes() {
    for target in [Target::Camera, Target::Object(0)] {
        for kind in [Preset::Orbit, Preset::Arc, Preset::Rise] {
            let mut ed = editor();
            let mut draft = Draft::new(&ed, target);
            let scene = &ed.state.scene;
            (draft.path.points, draft.path.closed) = preset(scene, target, kind);
            draft.path.orient = target != Target::Camera;
            draft.path.ease = true;
            let pt = match target {
                Target::Camera => scene.camera.eye(),
                Target::Object(i) => scene.objects[i].transform.position,
            };
            assert!(draft.path.points[0].distance(pt) < 1e-5);
            draft.commit(&mut ed, false).unwrap();
            assert_eq!(draft.track(&ed.state.scene), (121, true));
            assert_eq!(Draft::new(&ed, target).path, draft.path);
            assert_eq!(
                ed.state.scene.end,
                if draft.path.closed { 120 } else { 121 }
            );
        }
    }
}

#[test]
fn replacement_and_detachment_are_independent_undo_steps() {
    let mut ed = editor();
    let target = Target::Object(0);
    let draft = Draft::new(&ed, target);
    draft.commit(&mut ed, false).unwrap();
    assert!(draft.commit(&mut ed, true).is_err());
    let mut edit = Draft::new(&ed, target);
    edit.path.points[0].y += 0.5;
    assert!(edit.commit(&mut ed, false).is_err());
    assert_eq!(ed.generation, 1);
    edit.replace = true;
    edit.commit(&mut ed, false).unwrap();
    let keys = ed.state.active().unwrap().keys.clone();
    assert_eq!(keys[&1].position, edit.path.points[0]);
    Draft::new(&ed, target).commit(&mut ed, true).unwrap();
    assert!(ed.state.active().unwrap().flight.is_none());
    assert!(ed.state.active().unwrap().keys.iter().eq(keys.iter()));
    ed.undo();
    assert_eq!(Draft::new(&ed, target).path, edit.path);
    ed.undo();
    assert_eq!(Draft::new(&ed, target).path, draft.path);
    ed.undo();
    assert!(!ed.dirty());
    assert!(ed.state.active().unwrap().keys.is_empty());
}

#[test]
fn invalid_path_or_stale_selection_cannot_change_the_scene() {
    let mut ed = editor();
    let mut draft = Draft::new(&ed, Target::Object(0));
    draft.path.points[1] = draft.path.points[0];
    assert!(draft.commit(&mut ed, false).is_err());
    draft.path = draft.initial.clone();
    ed.state.select(None);
    assert!(draft.commit(&mut ed, false).is_err());
    assert_eq!(ed.generation, 0);
    assert!(!ed.dirty());
}
