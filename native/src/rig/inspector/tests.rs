use super::*;
use eframe::egui::{Event, Modifiers, PointerButton, Pos2, RawInput, Rect, Shape};

#[test]
fn inspector_fits_without_editing_idle_rigs() {
    let mesh = Mesh::cube();
    let ctx = Context::default();
    for count in [1, 4, MAX_BONES] {
        let mut rig = Rig::bind_count(&mesh, count).unwrap();
        let before = serde_json::to_string(&rig).unwrap();
        for width in [250., 380.] {
            for mode in [Mode::Pose, Mode::Rest, Mode::Weights] {
                ctx.run_ui(Default::default(), |ui| {
                    ui.set_width(width);
                    ui.spacing_mut().button_padding = vec2(8., 5.);
                    ui.spacing_mut().item_spacing = vec2(7., 6.);
                    ui.data_mut(|data| {
                        data.insert_temp(
                            Id::unique("rig-tools"),
                            Tools {
                                mode,
                                bone: MAX_BONES - 1,
                                ..Tools::default()
                            },
                        )
                    });
                    assert!(!rig.ui(ui, &mesh, 1).unwrap());
                    assert_eq!(rig.selected_bone(ui.ctx()), count - 1);
                    assert!(ui.min_rect().width() <= width + 1.);
                })
                .drop_without_applying_deltas();
            }
        }
        assert_eq!(serde_json::to_string(&rig).unwrap(), before);
    }
}

#[test]
fn hierarchy_groups_appended_children_and_excludes_descendants_from_parent_choices() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind_count(&mesh, 4).unwrap();
    rig.add_child(0).unwrap();
    rig.add_child(1).unwrap();
    rig.add_child(4).unwrap();
    assert_eq!(
        rig.hierarchy(7),
        [(0, 0), (1, 1), (2, 2), (3, 3), (5, 2), (4, 1), (6, 2)]
    );
    assert_eq!(rig.hierarchy(3), [(0, 0), (1, 1), (2, 2)]);
}

fn click(ctx: &Context, rig: &mut Rig, mesh: &Mesh, label: &str) -> bool {
    let mut pos = Pos2::ZERO;
    let mut changed = false;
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
        let mut output = ctx.run_ui(
            RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(320., 700.))),
                events,
                ..Default::default()
            },
            |ui| {
                changed |= rig.ui(ui, mesh, 12).unwrap();
            },
        );
        output.textures_delta.clear();
        if pressed.is_none() {
            pos = output
                .shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Text(t) if t.galley.text() == label => {
                        Some(t.visual_bounding_rect().center())
                    }
                    Shape::Circle(c) if label == "Selected vertex" && c.radius == 4. => {
                        Some(c.center)
                    }
                    _ => None,
                })
                .unwrap_or_else(|| panic!("Missing {label}"));
        }
    }
    changed
}

#[test]
fn rest_buttons_follow_selection_and_preserve_keyed_branches() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind_count(&mesh, 5).unwrap();
    let ctx = Context::default();
    rig.select_bone(&ctx, 4);
    assert!(click(&ctx, &mut rig, &mesh, "Key pose"));
    assert!(!click(&ctx, &mut rig, &mesh, "Rest"));
    rig.select_bone(&ctx, 1);
    assert!(!click(&ctx, &mut rig, &mesh, "Remove leaf"));
    assert!(click(&ctx, &mut rig, &mesh, "Add child"));
    assert_eq!(rig.selected_bone(&ctx), 5);
    assert_eq!(rig.bones[5].parent, Some(1));
    assert_eq!(rig.sample(12).len(), 6);
    assert!(!click(&ctx, &mut rig, &mesh, "Prev"));
    assert_eq!(rig.selected_bone(&ctx), 4);
    assert!(!click(&ctx, &mut rig, &mesh, "Next"));
    assert!(click(&ctx, &mut rig, &mesh, "Remove leaf"));
    assert_eq!(rig.selected_bone(&ctx), 1);
    assert_eq!(rig.sample(12).len(), 5);
    rig.validate(mesh.positions.len()).unwrap();
}

#[test]
fn parent_picker_moves_a_branch_to_an_earlier_tip() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind_count(&mesh, 6).unwrap();
    let ctx = Context::default();
    rig.select_bone(&ctx, 4);
    assert!(!click(&ctx, &mut rig, &mesh, "Rest"));
    assert!(!click(&ctx, &mut rig, &mesh, "Bone 4"));
    assert!(click(&ctx, &mut rig, &mesh, "Bone 1 · Root"));
    assert_eq!(rig.bones[4].parent, Some(0));
    let joints = rig.fk(&rig.rest_pose());
    assert_eq!(joints[4].head, joints[0].tail);
    assert_eq!(joints[5].head, joints[4].tail);
    rig.validate(mesh.positions.len()).unwrap();
}

#[test]
fn painting_reaches_the_last_bone_in_a_full_rig() {
    let mesh = Mesh::cube();
    let mut rig = Rig::bind_count(&mesh, MAX_BONES - 1).unwrap();
    let last = rig.add_child(0).unwrap();
    let ctx = Context::default();
    rig.select_bone(&ctx, last);
    assert!(!click(&ctx, &mut rig, &mesh, "Rest"));
    assert!(!click(&ctx, &mut rig, &mesh, "Add child"));
    assert!(!click(&ctx, &mut rig, &mesh, "Weights"));
    assert_eq!(rig.weight(0, last), 0.);
    assert!(click(&ctx, &mut rig, &mesh, "Selected vertex"));
    assert!(rig.weight(0, last) > 0.);
    rig.validate(mesh.positions.len()).unwrap();
}
