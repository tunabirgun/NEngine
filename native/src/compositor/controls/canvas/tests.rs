use super::*;
use egui::{Context, Event, Modifiers, RawInput};

#[derive(Default)]
struct Board {
    ctx: Context,
    ui: Canvas,
    selected: usize,
    error: Option<String>,
}

impl Board {
    fn run(&mut self, c: &mut Composite, events: Vec<Event>) -> (Rect, bool) {
        let mut rect = Rect::NOTHING;
        let mut changed = false;
        self.ctx
            .run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(920., 310.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    rect = ui.available_rect_before_wrap();
                    changed |= self.ui.draw(ui, c, &mut self.selected, &mut self.error);
                },
            )
            .drop_without_applying_deltas();
        (rect, changed)
    }

    fn gesture(&mut self, c: &mut Composite, a: Pos2, b: Pos2) -> bool {
        let button = |pos, pressed| Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            modifiers: Modifiers::NONE,
            pressed,
        };
        assert!(!self.run(c, vec![Event::PointerMoved(a), button(a, true)]).1);
        if a != b {
            assert!(!self.run(c, vec![Event::PointerMoved(b)]).1);
        }
        self.run(c, vec![button(b, false)]).1
    }
}

#[test]
fn sockets_rewire_mix_and_output_without_committing_a_cycle() {
    let mut c = Composite::prism();
    let mut board = Board::default();
    let rect = board.run(&mut c, vec![]).0;
    let render = board.ui.pin(rect, &c, Socket::Out(0));
    let b = board.ui.pin(rect, &c, Socket::In(5, 1));
    let input = board.ui.pin(rect, &c, Socket::In(1, 0));
    let mix = board.ui.pin(rect, &c, Socket::Out(5));
    let output = board.ui.pin(rect, &c, Socket::In(6, 0));
    assert!(board.gesture(&mut c, render, b));
    assert_eq!(c.graph.as_ref().unwrap().inputs[4], [2, 0]);
    let before = c.clone();
    assert!(!board.gesture(&mut c, mix, input));
    assert!(board.error.as_ref().unwrap().contains("cycle"));
    assert_eq!(c, before);
    assert!(!board.gesture(&mut c, output, output));
    assert!(board.gesture(&mut c, render, render));
    assert!(board.error.is_none());
    assert_eq!(c.graph.as_ref().unwrap().output, 0);
    assert!(!board.gesture(&mut c, render, output));
}

#[test]
fn moving_a_node_and_panning_leave_the_project_unchanged() {
    let mut board = Board::default();
    let mut c = Composite::prism();
    let before = c.clone();
    let rect = board.run(&mut c, vec![]).0;
    let old = board.ui.card(rect, 2).center();
    let to = old + vec2(-20., -24.);
    assert!(!board.gesture(&mut c, old, to));
    assert!(board.ui.card(rect, 2).center().distance(to) < 0.5);
    assert_eq!(board.selected, 1);
    let start = rect.left_top() + vec2(10., 10.);
    let offset = vec2(28., 12.);
    assert!(!board.gesture(&mut c, start, start + offset));
    assert!(board.ui.card(rect, 2).center().distance(to + offset) < 0.5);
    board.ui.zoom_by(1.25);
    board.ui.fit = true;
    board.run(&mut c, vec![]);
    for id in 0..board.ui.positions.len() {
        assert!(rect.contains_rect(board.ui.card(rect, id)));
    }
    assert_eq!(c, before);
}
