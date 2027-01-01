use super::*;

#[test]
fn presets_and_reversed_paths_generate_all_three_sections() {
    for sweep in [Sweep::default(), coil(), knot()] {
        let mut edit = Editable::new(Shape {
            sweep: sweep.clone(),
            smooth: true,
        });
        edit.selected = sweep.points.len() - 1;
        let anchor = sweep.points[edit.selected];
        edit.reverse();
        assert_eq!(edit.shape.sweep.points[edit.selected], anchor);
        if sweep.closed {
            assert_eq!(edit.shape.sweep.points[0], sweep.points[0]);
        }
        edit.reverse();
        assert_eq!(edit.shape.sweep, sweep);
        edit.insert();
        assert_eq!(edit.shape.sweep.points.len(), sweep.points.len() + 1);
        edit.remove();
        assert_eq!(edit.shape.sweep, sweep);
        for profile in [Profile::Round, Profile::Rectangle, Profile::Ribbon] {
            edit.shape.sweep.profile = profile;
            edit.shape.sweep.mesh().unwrap();
            edit.reverse();
            edit.shape.sweep.mesh().unwrap();
        }
        while edit.can_remove() {
            edit.remove();
        }
        edit.remove();
        assert_eq!(
            edit.shape.sweep.points.len(),
            if sweep.closed { 3 } else { 2 }
        );
    }
}

#[test]
fn imported_motion_keeps_its_world_path_with_an_offset_camera_target() {
    let mut scene = Scene::empty();
    scene.camera.target = Vec3::new(2., -3., 4.);
    let path = crate::flight::Path {
        points: knot().points,
        closed: true,
        start: 1,
        duration: 120,
        ease: false,
        orient: false,
        bank: 0.,
        target: Vec3::ZERO,
    };
    let shape = Shape::from_motion(&path, scene.camera.target);
    let mut ed = Editor::new(scene);
    ed.commit_sweep(None, 0, &shape.sweep, shape.smooth)
        .unwrap();
    let object = ed.state.active().unwrap();
    let saved = object.sweep.as_deref().unwrap();
    assert!(saved.closed);
    for (&point, expected) in saved.points.iter().zip(path.points) {
        assert!(object.matrix().transform_point3(point).distance(expected) < 1e-5);
    }
}

#[test]
fn a_shift_drag_snaps_the_visible_plane_in_one_repaint() {
    let ctx = Context::default();
    let mut sweep = Sweep::default();
    sweep.points[2].z = 0.125;
    let mut canvas = canvas::Canvas::new(&sweep.points);
    let mut selected = 0;
    let rect = Rect::from_min_size(Pos2::ZERO, Vec2::splat(320.));
    let start = rect.center();
    let end = start + vec2(26., -13.);
    let click = |pos, pressed| Event::PointerButton {
        pos,
        button: PointerButton::Primary,
        pressed,
        modifiers: Modifiers::SHIFT,
    };
    let input = RawInput {
        screen_rect: Some(rect),
        events: vec![
            Event::ModifiersChanged(Modifiers::SHIFT),
            click(start, true),
            Event::PointerMoved(end),
            click(end, false),
        ],
        ..Default::default()
    };
    let mut output = ctx.run_ui(input, |ui| canvas.draw(ui, rect, &mut sweep, &mut selected));
    output.textures_delta.clear();
    assert_eq!(selected, 2);
    assert!(sweep.points[2].distance(Vec3::new(0.4, 0.2, 0.125)) < 1e-5);
}
