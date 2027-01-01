use super::*;
use crate::{environment::Panorama, scene::Glass};

fn mapped() -> Object {
    let mut o = Object::new("Panel", Mesh::cube(), false);
    o.texture = Some(Arc::new(Texture::white(&o.mesh)));
    o.vertex_colors = Some(Arc::new(vec![glam::Vec4::ONE; o.mesh.positions.len()]));
    o
}

#[test]
fn restore_only_changes_material_and_cannot_target_a_replaced_mesh() {
    let mut o = mapped();
    let pin = Pin::new(&o);
    assert!(!pin.restore(&mut o));
    let expected = o.material;
    o.material.roughness = 0.75;
    o.smooth = true;
    o.texture = None;
    o.transform.position = Vec3::Y;
    assert!(pin.restore(&mut o));
    assert_eq!(o.material, expected);
    assert!(o.smooth && o.texture.is_none());
    assert_eq!(o.transform.position, Vec3::Y);
    o.mesh = Arc::new(Mesh::plane());
    o.material.metallic = 1.;
    assert!(!pin.restore(&mut o));
    assert_eq!(o.material.metallic, 1.);
}

#[test]
fn weak_inputs_invalidate_on_map_or_geometry_edits() {
    let mut o = mapped();
    let inputs = |o: &Object| Inputs::new(o, false, 0., 0.);
    let initial = inputs(&o);
    let model = Model::new(&o);
    assert!(initial.matches(&inputs(&o)));
    assert!(!initial.matches(&Inputs::new(&o, true, 0., 0.)));
    assert!(!initial.matches(&Inputs::new(&o, false, 1., 0.)));
    assert_eq!(Arc::strong_count(&o.mesh), 1);
    assert_eq!(Arc::strong_count(o.texture.as_ref().unwrap()), 1);
    assert_eq!(Arc::strong_count(o.vertex_colors.as_ref().unwrap()), 1);
    Arc::make_mut(o.texture.as_mut().unwrap()).rgba[0] = 0;
    assert!(!initial.matches(&inputs(&o)));
    let saved = inputs(&o);
    Arc::make_mut(o.vertex_colors.as_mut().unwrap())[0].x = 0.25;
    assert!(!saved.matches(&inputs(&o)));
    o.transform.position = Vec3::splat(9.);
    assert!(model.matches(&o));
    Arc::make_mut(&mut o.mesh).positions[1].x += 0.01;
    assert!(!model.matches(&o));
}

#[test]
fn isolated_scene_preserves_maps_normals_and_glass_density() {
    let mut o = mapped();
    o.material.glass = Some(Glass::default());
    o.visible = false;
    o.transform.scale = Vec3::new(3., 2., 9.);
    o.transform.rotation = Vec3::new(100., 23., 0.);
    o.transform.position = Vec3::splat(150.);
    let env = Environment::new(Panorama::new(4, 2, vec![Vec3::ONE; 8]).unwrap());
    let scene = Model::new(&o).scene(&o, o.material, env, 1.1, 0.73);
    let preview = &scene.objects[0];
    assert!(preview.visible && !o.visible);
    assert_eq!(preview.smooth, o.smooth);
    assert!(Arc::ptr_eq(&preview.mesh, &o.mesh));
    assert!(Arc::ptr_eq(
        preview.texture.as_ref().unwrap(),
        o.texture.as_ref().unwrap()
    ));
    assert!(Arc::ptr_eq(
        preview.vertex_colors.as_ref().unwrap(),
        o.vertex_colors.as_ref().unwrap()
    ));
    let scale = preview.transform.scale / preview.material.glass.unwrap().distance;
    assert!(scale.distance(o.transform.scale) < 1e-5);
    let vp = scene.camera.view_projection(1.6) * preview.matrix();
    for &p in &preview.mesh.positions {
        let q = vp.project_point3(p);
        assert!(q.x.abs() < 1. && q.y.abs() < 1.);
    }
}

#[test]
fn selection_change_drops_pin_and_closed_preview_allocates_nothing() {
    let mut look = Look::default();
    let o = mapped();
    look.selection(Some(0));
    look.pin = Some(Pin::new(&o));
    look.compare = true;
    look.selection(Some(0));
    assert!(look.pin.is_some());
    look.selection(Some(1));
    assert!(!look.compare && look.pin.is_none());
    assert!(!look.expanded && look.studio.is_none());
    assert!(look.lighting.pending.is_none() && look.lighting.worlds.iter().all(Option::is_none));
}
