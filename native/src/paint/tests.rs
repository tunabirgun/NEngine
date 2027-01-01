use super::*;

fn plane() -> Object {
    let mut object = Object::new("Plane", Mesh::plane(), false);
    object.texture = Some(Arc::new(blank(&object.mesh, 256, 0).unwrap()));
    object
}

fn pixel(map: &Texture, x: usize, y: usize) -> &[u8] {
    let i = (x + y * map.width as usize) * 4;
    &map.rgba[i..i + 4]
}

#[test]
fn quick_drag_in_one_input_batch_keeps_both_endpoints() {
    let a = egui::pos2(10., 10.);
    let b = egui::pos2(95., 88.);
    let rect = Rect::from_min_max(Pos2::ZERO, egui::pos2(100., 100.));
    let button = |pos, pressed| egui::Event::PointerButton {
        pos,
        button: PointerButton::Primary,
        pressed,
        modifiers: egui::Modifiers::NONE,
    };
    let drag = [
        button(a, true),
        egui::Event::PointerMoved(b),
        button(b, false),
    ];
    assert_eq!(
        stroke_events(&drag, rect, false),
        vec![(a, true), (b, false), (b, false)]
    );
    assert_eq!(
        stroke_events(&drag[1..], rect, true),
        vec![(b, false), (b, false)]
    );
    let outside = [
        button(egui::pos2(-1., -1.), true),
        egui::Event::PointerMoved(b),
        button(b, false),
    ];
    assert!(stroke_events(&outside, rect, false).is_empty());
}
#[test]
fn rounded_cube_defaults_to_front_projection() {
    let cube = Mesh::rounded_cube();
    let mut reference = blank(&cube, 256, 0).unwrap();
    let uv = reference.uv.clone();
    reference.project(&cube, 0, 1);
    assert_eq!(uv, reference.uv);
}

#[test]
fn plane_uses_noncollapsed_axes_and_respects_memory_budget() {
    let mesh = Mesh::plane();
    let map = blank(&mesh, 256, MAP_BUDGET - 256 * 256 * 4).unwrap();
    assert_eq!(map.uv, [Vec2::Y, Vec2::ONE, Vec2::X, Vec2::ZERO]);
    assert!(blank(&mesh, 256, MAP_BUDGET - 256 * 256 * 4 + 1).is_err());
    assert!(blank(&mesh, u32::MAX, 0).is_err());
    assert!(blank(&Mesh::default(), 512, 0).is_err());
}

#[test]
fn interpolated_strokes_preserve_snapshot_and_alpha() {
    let mut o = plane();
    let map = o.texture.as_mut().unwrap();
    for p in Arc::make_mut(map).rgba.as_chunks_mut::<4>().0 {
        p[3] = 83;
    }
    let before = map.clone();
    let mut brush = brush::Brush::default();
    brush.radius = 2.;
    brush.color = [110, 0, 40];
    let start = Vec2::new(3.5, 22.5) / 256.;
    let end = Vec2::new(244.5, 22.5) / 256.;
    assert!(brush.stroke(map, start, None));
    assert!(brush.stroke(map, end, None));
    assert!(!brush.stroke(map, end, None));
    for x in 4..244 {
        assert_eq!(pixel(map, x, 22), [110, 0, 40, 83]);
        assert_eq!(pixel(&before, x, 22), [255, 255, 255, 83]);
    }
    assert_eq!(pixel(map, 40, 28), [255, 255, 255, 83]);
    assert_eq!(map.uv, before.uv);
    brush.finish();
    assert!(brush.stroke(map, Vec2::splat(0.5), None));
    assert_eq!(pixel(map, 186, 75), [255, 255, 255, 83]);
}

#[test]
fn hit_interpolates_local_uv_and_repeats_before_painting() {
    let mut o = plane();
    let mut painter = Painter::default();
    painter.brush.radius = 3.;
    painter.brush.strength = 0.5;
    painter.brush.color = [0; 3];
    let hit = Hit {
        index: 0,
        face: 0,
        point: Vec3::new(-0.5, 0., 0.),
        normal: Vec3::Y,
        distance: 2.,
    };
    let mut bare = Object::new("Bare", Mesh::plane(), false);
    bare.set_finish(crate::texture::FinishMap {
        width: 1,
        height: 1,
        rgba: vec![0, 33, 98, 0],
    })
    .unwrap();
    assert!(!painter.dab(&mut bare, hit));
    assert!(bare.texture.as_ref().unwrap().finish_only());
    let (uv, _) = brush::hit_uv(&o, hit).unwrap();
    assert_eq!(uv, Vec2::new(0.25, 0.5));
    for p in &mut Arc::make_mut(o.texture.as_mut().unwrap()).uv {
        *p += Vec2::new(-1., 2.);
    }
    assert!(painter.dab(&mut o, hit));
    assert_eq!(
        pixel(o.texture.as_ref().unwrap(), 64, 128),
        [128, 128, 128, 255]
    );
    let snapshot = o.texture.clone().unwrap();
    assert!(!painter.dab(&mut o, Hit { face: 99, ..hit }));
    assert!(!painter.dab(
        &mut o,
        Hit {
            point: Vec3::NAN,
            ..hit
        }
    ));
    assert!(Arc::ptr_eq(o.texture.as_ref().unwrap(), &snapshot));
    o.mesh = Arc::new(Mesh::cube());
    assert!(!painter.dab(&mut o, hit));
    o.texture = None;
    assert!(!painter.dab(&mut o, hit));
}

#[test]
fn canvas_strokes_do_not_connect_distinct_maps() {
    let mut first = plane();
    let mut second = plane();
    let mut brush = brush::Brush::default();
    assert!(brush.stroke(first.texture.as_mut().unwrap(), Vec2::splat(0.1), None));
    let next = second.texture.as_mut().unwrap();
    assert!(brush.stroke(next, Vec2::splat(0.9), None));
    assert_eq!(pixel(next, 128, 128), [255; 4]);
}

#[test]
fn inspector_viewing_and_uv_drafts_leave_the_document_unmodified() {
    let mut painter = Painter::default();
    let ctx = egui::Context::default();
    let mut status = String::new();
    let mut o = plane();
    let snapshot = o.texture.clone().unwrap();
    for width in [245., 450.] {
        ctx.run_ui(Default::default(), |ui| {
            ui.set_width(width);
            assert!(!painter.ui(ui, &mut o, &mut status));
        })
        .drop_without_applying_deltas();
        assert!(Arc::ptr_eq(&snapshot, o.texture.as_ref().unwrap()));
        painter.edit_uv = true;
        painter.draft = Some(vec![Vec2::ZERO; 4]);
    }
    assert!(painter.draft.is_some());
    let mut other = plane();
    ctx.run_ui(Default::default(), |ui| {
        assert!(!painter.ui(ui, &mut other, &mut status));
    })
    .drop_without_applying_deltas();
    assert!(painter.draft.is_none());
}

#[test]
fn applying_uvs_preserves_pixels_and_rejects_invalid_drafts() {
    let mut o = plane();
    let map = o.texture.as_mut().unwrap();
    let before = map.clone();
    let mut status = String::new();
    let mut painter = Painter {
        draft: Some(vec![Vec2::NAN; 4]),
        ..Default::default()
    };
    assert!(!painter.apply_uv(map, &mut status));
    assert!(Arc::ptr_eq(&before, map));
    let shifted: Vec<_> = before.uv.iter().map(|&p| p + Vec2::X).collect();
    painter.draft = Some(shifted.clone());
    assert!(painter.apply_uv(map, &mut status));
    assert_eq!(map.uv, shifted);
    assert_eq!(map.rgba, before.rgba);
    assert_eq!(before.uv[0], Vec2::Y);
}

#[test]
fn viewport_brush_wraps_tiny_images_once_per_texel() {
    let mut o = plane();
    let mut painter = Painter::default();
    painter.brush.strength = 0.5;
    painter.brush.color = [0; 3];
    let map = Arc::make_mut(o.texture.as_mut().unwrap());
    map.width = 2;
    map.height = 1;
    map.rgba.truncate(8);
    let hit = Hit {
        index: 0,
        face: 0,
        point: o.mesh.positions[0],
        normal: Vec3::Y,
        distance: 1.,
    };
    assert!(painter.dab(&mut o, hit));
    assert_eq!(
        o.texture.as_ref().unwrap().rgba,
        [128, 128, 128, 255, 128, 128, 128, 255]
    );
}
