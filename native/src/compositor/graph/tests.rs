use super::*;
use crate::texture::Texture;
use std::sync::Arc;

fn fill(r: u8) -> Effect {
    Effect::Fill { color: [r, 0, 0] }
}

fn image() -> Effect {
    Effect::Image {
        image: Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![12, 23, 34, 255],
            finish: None,
            uv: vec![],
        }),
        center: [0.5; 2],
        scale: 1.,
        angle: 0.,
    }
}

#[test]
fn legacy_layers_keep_the_same_json_and_round_trip_as_a_chain() {
    let mut empty = Composite::default();
    assert_eq!(
        serde_json::to_string(&empty).unwrap(),
        r#"{"bypass":false,"layers":[]}"#
    );
    empty.use_nodes();
    assert!(empty.has_nodes() && !empty.enabled());
    assert_eq!(
        empty.graph.as_ref().unwrap().order().unwrap(),
        Vec::<usize>::new()
    );
    empty.use_layers().unwrap();
    assert_eq!(empty, Composite::default());

    let mut c = Composite::dusk();
    c.layers.push(Layer::new(image()));
    c.layers[0].visible = false;
    c.bypass = true;
    let original = serde_json::to_vec(&c).unwrap();
    let pixels = c.overlay().unwrap().clone();
    c.use_nodes();
    assert_eq!(c.graph.as_ref().unwrap().inputs, [[0, 0], [1, 0], [2, 0]]);
    assert_eq!(c.graph.as_ref().unwrap().output, 3);
    c.use_nodes();
    assert!(!c.enabled());
    c.use_layers().unwrap();
    assert!(Arc::ptr_eq(c.overlay().unwrap(), &pixels));
    assert_eq!(serde_json::to_vec(&c).unwrap(), original);
}

#[test]
fn flatten_uses_connection_order_and_never_loses_a_detached_node() {
    let mut c = Composite::default();
    c.add_node(fill(1)).unwrap();
    c.add_node(fill(2)).unwrap();
    c.connect(2, 0, 0).unwrap();
    let detached = c.clone();
    assert!(c.use_layers().is_err());
    assert_eq!(c, detached);
    c.connect(1, 0, 2).unwrap();
    c.set_output(1).unwrap();
    c.use_layers().unwrap();
    assert!(!c.has_nodes());
    assert_eq!(c.layers[0].effect, fill(2));
    assert_eq!(c.layers[1].effect, fill(1));
}

#[test]
fn visit_shared_inputs_once_and_ignore_detached_branches() {
    let mut c = Composite::prism();
    c.validate().unwrap();
    assert!(c.enabled());
    assert_eq!(c.graph.as_ref().unwrap().order().unwrap(), [1, 2, 3, 4, 5]);
    c.connect(3, 0, 1).unwrap();
    c.add_node(fill(6)).unwrap();
    c.set_output(5).unwrap();
    assert_eq!(c.graph.as_ref().unwrap().order().unwrap(), [1, 2, 3, 4, 5]);
    let json = serde_json::to_string(&c).unwrap();
    let mut loaded: Composite = serde_json::from_str(&json).unwrap();
    assert_eq!(loaded, c);
    assert!(loaded.use_layers().is_err());
    assert_eq!(loaded, c);
    loaded.set_output(3).unwrap();
    assert_eq!(loaded.graph.as_ref().unwrap().order().unwrap(), [1, 3]);
    loaded.set_output(0).unwrap();
    assert!(!loaded.enabled());
    assert!(loaded.graph.as_ref().unwrap().order().unwrap().is_empty());
}

#[test]
fn hidden_mix_uses_only_its_primary_input_for_enablement() {
    let mut c = Composite::prism();
    c.layers[4].visible = false;
    assert!(c.enabled());
    c.layers[1].visible = false;
    c.layers[0].opacity = 0.;
    assert!(!c.enabled());
    c.layers[4].visible = true;
    c.layers[4].opacity = 0.;
    assert!(!c.enabled());
    c.layers[4].opacity = 0.1;
    assert!(c.enabled());
    c.bypass = true;
    assert!(!c.enabled());
}

#[test]
fn invalid_wiring_is_atomic_even_if_the_cycle_is_disconnected() {
    let mut c = Composite::prism();
    c.set_output(0).unwrap();
    let saved = c.clone();
    for (id, port, source) in [
        (1, 0, 1),
        (1, 0, 5),
        (3, 0, 5),
        (0, 0, 1),
        (6, 0, 0),
        (1, 1, 0),
        (5, 2, 1),
        (5, 0, usize::MAX),
        (usize::MAX, 0, 1),
    ] {
        assert!(c.connect(id, port, source).is_err());
        assert_eq!(c, saved);
    }
    assert!(c.remove_node(0).is_err());
    assert!(c.remove_node(usize::MAX).is_err());
    assert!(c.set_output(usize::MAX).is_err());
    assert_eq!(c, saved);
}

#[test]
fn deletion_routes_fanout_and_output_through_a_before_renumbering() {
    let mut c = Composite::prism();
    c.connect(2, 0, 0).unwrap();
    c.connect(1, 0, 2).unwrap();
    c.connect(3, 0, 1).unwrap();
    c.connect(5, 0, 1).unwrap();
    c.remove_node(1).unwrap();
    let g = c.graph.as_ref().unwrap();
    assert_eq!(g.inputs, [[0, 0], [1, 0], [2, 0], [1, 3]]);
    assert_eq!(g.output, 4);
    c.remove_node(3).unwrap();
    assert_eq!(c.graph.as_ref().unwrap().inputs[2], [1, 2]);
    c.remove_node(3).unwrap();
    assert_eq!(c.graph.as_ref().unwrap().output, 1);
    c.remove_node(1).unwrap();
    assert!(!c.enabled());
    c.remove_node(1).unwrap();
    assert!(c.has_nodes());
    c.validate().unwrap();
}

#[test]
fn malformed_files_are_rejected_even_when_bypassed_and_disconnected() {
    let mut c = Composite::prism();
    c.set_output(0).unwrap();
    c.bypass = true;
    let original = serde_json::to_value(c).unwrap();
    for (path, value) in [
        ("/graph/inputs", serde_json::json!([])),
        ("/graph/inputs/0/0", serde_json::json!(5)),
        ("/graph/inputs/0/1", serde_json::json!(2)),
        ("/graph/inputs/4/1", serde_json::json!(6)),
        ("/graph/inputs/4/1", serde_json::json!(5)),
        ("/graph/output", serde_json::json!(9)),
        ("/layers/1/effect/Glare/threshold", serde_json::json!(-0.1)),
        ("/layers/2/effect/Edges/strength", serde_json::json!(4.1)),
    ] {
        let mut invalid = original.clone();
        *invalid.pointer_mut(path).unwrap() = value;
        let loaded: Composite = serde_json::from_value(invalid).unwrap();
        assert!(loaded.validate().is_err(), "{path}");
    }
    for invalid in [
        r#"{"graph":{"output":0}}"#,
        r#"{"graph":{"inputs":[[0]],"output":1}}"#,
        r#"{"graph":{"inputs":[[0,0,0]],"output":1}}"#,
        r#"{"graph":{"inputs":[],"output":-1}}"#,
        r#"{"graph":{"inputs":[],"output":0,"extra":true}}"#,
    ] {
        assert!(serde_json::from_str::<Composite>(invalid).is_err());
    }
    let long = Graph::chain(MAX_LAYERS + 1);
    assert!(long.order().is_err());
}

#[test]
fn enforce_effect_ranges_node_only_settings_and_single_overlay() {
    for effect in [
        Effect::Mix,
        Effect::Blur { radius: 0. },
        Effect::Blur { radius: 32. },
        Effect::Glare {
            radius: 32.,
            threshold: 1.,
            strength: 4.,
        },
        Effect::Edges { strength: 0. },
    ] {
        let mut c = Composite::default();
        assert_eq!(c.add_node(effect).unwrap(), 1);
        assert!(c.use_layers().is_err());
        c.graph = None;
        assert!(c.validate().is_err());
    }
    for effect in [
        Effect::Blur { radius: f32::NAN },
        Effect::Blur { radius: 32.01 },
        Effect::Glare {
            radius: -1.,
            threshold: 0.,
            strength: 0.,
        },
        Effect::Glare {
            radius: 1.,
            threshold: 1.01,
            strength: 0.,
        },
        Effect::Glare {
            radius: 1.,
            threshold: 0.5,
            strength: f32::INFINITY,
        },
        Effect::Edges { strength: -0.001 },
    ] {
        let mut c = Composite::default();
        assert!(c.add_node(effect).is_err());
        assert_eq!(c, Composite::default());
    }
    let mut c = Composite::default();
    c.add_node(image()).unwrap();
    c.set_output(0).unwrap();
    assert!(c.add_node(image()).is_err());
    for id in 2..=MAX_LAYERS {
        assert_eq!(c.add_node(fill(id as u8)).unwrap(), id);
    }
    let before = c.clone();
    assert!(c.add_node(Effect::Mix).is_err());
    assert_eq!(c, before);
    c.validate().unwrap();
}
