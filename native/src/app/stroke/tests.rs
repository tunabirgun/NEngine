use super::*;
use egui::PointerButton::Primary;

fn setup() -> (Editor, View, input::Controls) {
    let mut board = Mesh::plane();
    for _ in 0..5 {
        board.subdivide(false);
    }
    for v in &mut board.positions {
        *v = Vec3::new(v.x, -v.z, v.y);
    }
    let mut ed = Editor::new(Scene::empty());
    ed.add("Board", board, true);
    ed.state.active_mut().unwrap().transform = Transform::default();
    ed.state.scene.camera = Camera {
        target: Vec3::ZERO,
        distance: 4.,
        fov: 45.,
        yaw: 0.,
        pitch: 0.,
    };
    ed.radius = 0.19;
    ed.spacing = 0.32;
    ed.mode = Mode::Sculpt;
    ed.mark_saved();
    let view = View {
        cam: ed.view(),
        rect: Rect::from_min_size(Pos2::ZERO, Vec2::splat(600.)),
        aspect: 1.,
    };
    (ed, view, input::Controls::default())
}

fn button(x: f32, pressed: bool, modifiers: Modifiers) -> Event {
    Event::PointerButton {
        pos: pos2(x, 300.),
        pressed,
        modifiers,
        button: Primary,
    }
}

#[test]
fn local_stroke_ignores_a_closer_instance_for_both_press_and_drag() {
    let (mut ed, mut view, mut input) = setup();
    let mut cover = ed.state.scene.objects[0].clone();
    cover.transform.position.z = 0.35;
    let original = cover.mesh.clone();
    ed.state.scene.objects.push(cover);
    ed.mode = Mode::Object;
    ed.enter_local().unwrap();
    ed.mode = Mode::Sculpt;
    view.cam = ed.view();
    for event in [
        button(230., true, Modifiers::NONE),
        button(370., false, Modifiers::NONE),
    ] {
        input.sculpt_event(&mut ed, view, &event, true, Modifiers::NONE);
    }
    assert_eq!(ed.state.selected, Some(0));
    let moved = &ed.state.scene.objects[0].mesh.positions;
    for side in [-1., 1.] {
        assert!(moved.iter().any(|p| p.x * side > 0. && p.z > 0.));
    }
    assert_eq!(ed.state.scene.objects[1].mesh, original);
}

#[test]
fn sparse_and_dense_pointer_reports_draw_the_same_stroke_and_undo_once() {
    let draw = |step: usize| {
        let (mut ed, view, mut input) = setup();
        let before = ed.state.active().unwrap().mesh.clone();
        let mut sample = |event| {
            input.sculpt_event(&mut ed, view, &event, true, Modifiers::NONE);
        };
        sample(button(180., true, Modifiers::NONE));
        for x in (180..420).step_by(step) {
            sample(Event::PointerMoved(pos2(x as f32, 300.)));
        }
        sample(button(420., false, Modifiers::NONE));
        let after = ed.state.active().unwrap().mesh.clone();
        assert!(after.positions.iter().any(|v| v.z > 0.05));
        ed.undo();
        assert_eq!(ed.state.active().unwrap().mesh, before);
        assert!(!ed.dirty());
        after
    };
    let sparse = draw(240);
    let dense = draw(2);
    for (a, b) in sparse.positions.iter().zip(&dense.positions) {
        assert!(a.abs_diff_eq(*b, 1e-5), "{a} {b}");
    }
}

#[test]
fn interruption_cannot_bridge_a_gap_or_resume_after_focus_loss() {
    for event in [
        Event::PointerGone,
        Event::WindowFocused(false),
        Event::PointerMoved(pos2(-8., 400.)),
        button(250., false, Modifiers::ALT),
    ] {
        let (mut ed, view, mut input) = setup();
        input.sculpt_event(
            &mut ed,
            view,
            &button(180., true, Modifiers::CTRL),
            true,
            Modifiers::NONE,
        );
        let before = ed.state.active().unwrap().mesh.clone();
        assert!(before.positions.iter().any(|p| p.z < 0.));
        input.sculpt_event(
            &mut ed,
            view,
            &event,
            !matches!(event, Event::PointerMoved(_)),
            Modifiers::NONE,
        );
        assert!(input.sculpt_drag.is_none());
        input.sculpt_event(
            &mut ed,
            view,
            &Event::PointerMoved(pos2(390., 300.)),
            true,
            Modifiers::NONE,
        );
        assert_eq!(ed.state.active().unwrap().mesh, before);
    }
}

#[test]
fn depth_squash_does_not_multiply_dabs_and_frame_changes_abort() {
    let (mut ed, view, mut input) = setup();
    ed.state.active_mut().unwrap().transform.scale.z = 0.001;
    input.sculpt_event(
        &mut ed,
        view,
        &button(300., true, Modifiers::NONE),
        true,
        Modifiers::NONE,
    );
    let drag = input.sculpt_drag.as_ref().unwrap();
    assert!((drag.spacing - 11.0088).abs() < 0.01, "{}", drag.spacing);
    let before = ed.state.active().unwrap().mesh.clone();
    ed.state.scene.frame += 1;
    input.sculpt_event(
        &mut ed,
        view,
        &Event::PointerMoved(pos2(240., 300.)),
        true,
        Modifiers::NONE,
    );
    assert!(input.sculpt_drag.is_none());
    assert_eq!(ed.state.active().unwrap().mesh, before);
}

#[test]
fn grab_locks_to_the_original_vertices_and_depth() {
    let (mut ed, view, mut input) = setup();
    ed.brush = Brush::Grab;
    for (x, down) in [(300., true), (396., false)] {
        input.sculpt_event(
            &mut ed,
            view,
            &button(x, down, Modifiers::NONE),
            true,
            Modifiers::NONE,
        );
    }
    let mesh = &ed.state.active().unwrap().mesh;
    let expected = viewport::motion(&view.cam, vec2(96., 0.), view.rect.height(), 4.);
    assert!(mesh.positions.iter().any(|p| p.abs_diff_eq(expected, 1e-5)));
    ed.undo();
    assert!(!ed.dirty());
}
