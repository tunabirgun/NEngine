use super::*;
use egui::{Context, Event, Modifiers, PointerButton, Pos2, RawInput, Rect, Shape, vec2};

#[test]
fn graph_inspector_fits_and_keeps_idle_projects_clean() {
    let ctx = Context::default();
    for mut c in [Composite::default(), Composite::dusk(), Composite::prism()] {
        let before = c.clone();
        ctx.run_ui(Default::default(), |ui| {
            ui.set_width(244.);
            ui.spacing_mut().item_spacing = vec2(7., 6.);
            ui.spacing_mut().button_padding = vec2(8., 5.);
            assert!(!c.ui(ui));
            assert!(ui.min_rect().width() <= 245.);
        })
        .drop_without_applying_deltas();
        assert_eq!(c, before);
    }
}

fn pointer(pos: Pos2, pressed: bool) -> Event {
    Event::PointerButton {
        pos,
        button: PointerButton::Primary,
        pressed,
        modifiers: Modifiers::NONE,
    }
}

#[test]
fn graph_window_and_layer_conversion_use_real_controls() {
    let mut c = Composite::dusk();
    let before = c.clone();
    let ctx = Context::default();
    let click = |c: &mut Composite, label: &str| {
        let mut pos = Pos2::ZERO;
        let mut changed = false;
        for pressed in [None, None, Some(true), Some(false)] {
            let events = pressed.map_or_else(Vec::new, |down| {
                vec![Event::PointerMoved(pos), pointer(pos, down)]
            });
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1280., 900.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    egui::Panel::right("compositor-test")
                        .exact_size(285.)
                        .show(ui, |ui| {
                            changed |= c.ui(ui);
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
                    .unwrap_or_else(|| panic!("Missing {label}"));
            }
        }
        changed
    };
    assert!(click(&mut c, "Use Nodes"));
    assert!(c.has_nodes());
    assert!(!click(&mut c, "Arrange"));
    assert!(!click(&mut c, "Layers"));
    assert!(click(&mut c, "Convert to layers"));
    assert_eq!(c, before);
    assert!(!click(&mut c, "Prism"));
    assert_eq!(c, before);
    assert!(click(&mut c, "Apply Prism"));
    assert_eq!(c, Composite::prism());
}
