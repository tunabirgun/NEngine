use super::*;

fn fixture() -> Editor {
    let mut scene = Scene::empty();
    for (name, path, visible) in [
        ("Plate", "", true),
        ("Blade A", "Jet/Rotor", true),
        ("Blade B", "Jet/Rotor", false),
        ("Housing", "Jet/Case", true),
        ("Blade C", "Jet engine", true),
    ] {
        let mut o = Object::new(name, Mesh::cube(), false);
        o.collection = path.into();
        o.visible = visible;
        scene.objects.push(o);
    }
    Editor::new(scene)
}

#[test]
fn implicit_parents_group_descendants_and_count_hidden_members() {
    let tree = branches(&fixture().state.scene.objects);
    let rows: Vec<_> = tree
        .iter()
        .map(|e| (e.path.as_str(), e.depth, e.counts.visible, e.counts.total))
        .collect();
    assert_eq!(
        rows,
        [
            ("", 0, 4, 5),
            ("Jet", 1, 2, 3),
            ("Jet/Case", 2, 1, 1),
            ("Jet/Rotor", 2, 1, 2),
            ("Jet engine", 1, 1, 1)
        ]
    );
}

#[test]
fn undo_picks_nearest_remaining_parent_and_preserves_other_filters() {
    let mut ed = fixture();
    ed.state.select(Some(1));
    let mut list = List {
        filter: Filter::Visible,
        query: "Blade".into(),
        ..Default::default()
    };
    list.collections.destination = "Jet/Rotor/Front".into();
    list.collections.apply(&mut ed, Action::Assign);
    list.refresh(&ed, true);
    assert_eq!(list.matches, [1]);
    assert_eq!(list.collections.branch, "Jet/Rotor/Front");
    ed.undo();
    list.refresh(&ed, false);
    assert_eq!(list.collections.branch, "Jet/Rotor");
    assert_eq!(list.matches, [1]);
    list.collections.destination = "Fans".into();
    list.collections.apply(&mut ed, Action::Rename);
    list.refresh(&ed, false);
    assert_eq!(list.collections.branch, "Fans");
    ed.undo();
    list.refresh(&ed, false);
    assert_eq!(list.collections.branch, "");
    assert_eq!(list.matches, [1, 4]);
    assert!(!ed.dirty());
}

#[test]
fn browsing_and_branch_visibility_have_separate_history() {
    let ctx = Context::default();
    let mut ed = fixture();
    let mut list = List::default();
    let mut playing = true;
    let mut click = |ed: &mut Editor, label: &str| {
        let mut pos = Pos2::ZERO;
        for pressed in [None, None, Some(true), Some(false)] {
            let events = pressed.map_or_else(Vec::new, |pressed| {
                vec![
                    Event::PointerMoved(pos),
                    Event::PointerButton {
                        pos,
                        button: PointerButton::Primary,
                        pressed,
                        modifiers: Modifiers::NONE,
                    },
                ]
            });
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(850., 760.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    egui::Panel::right("collections-test")
                        .exact_size(300.)
                        .show(ui, |ui| {
                            ui.horizontal(|ui| list.collections(ui, ed, &mut playing));
                            list.rows(ui, ed);
                        });
                },
            );
            out.textures_delta.clear();
            if pressed.is_none() {
                pos = out
                    .shapes
                    .iter()
                    .find_map(|s| match &s.shape {
                        Shape::Text(t) if t.galley.text() == label => {
                            Some(t.visual_bounding_rect().center())
                        }
                        _ => None,
                    })
                    .unwrap_or_else(|| panic!("Missing control {label}"));
            }
        }
    };
    click(&mut ed, "Collections");
    click(&mut ed, "Jet");
    click(&mut ed, "Select visible");
    assert_eq!(ed.state.selection(), [1, 3]);
    assert!(!ed.dirty());
    click(&mut ed, "Hide all");
    assert!(!playing);
    assert_eq!(list.matches, [1, 2, 3]);
    assert!(ed.state.selection().is_empty());
    assert!(ed.state.scene.objects[4].visible);
    assert!(ed.dirty());
    ed.undo();
    assert!(!ed.dirty());
    assert_eq!(ed.state.selection(), [1, 3]);
}
