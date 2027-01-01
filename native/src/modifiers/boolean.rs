//! A cutter snapshot is stored in the target's local coordinates. Its source
//! can be hidden, transformed, deleted or used again without breaking the stack.
use super::*;
use std::borrow::Cow;

pub fn boolean_snapshot(
    target: &Object,
    source: &Object,
    op: Operation,
) -> Result<Modifier, String> {
    if std::ptr::eq(target, source) {
        return Err("Choose a different mesh as the cutter".into());
    }
    if target.texture.is_some() || target.vertex_colors.is_some() {
        return Err("Remove the target's texture and vertex colors before a Boolean cut".into());
    }
    if target.lettering.is_some() || target.cloth.is_some() || target.rig.is_some() {
        return Err("Use a mesh without editable text, a rig or cloth as the target".into());
    }
    if target.modifiers.len() >= MAX_STACK {
        return Err("Apply or remove a modifier to make room for a Boolean".into());
    }
    if !target.transform.valid() || !source.transform.valid() {
        return Err("Check both object transforms".into());
    }
    source.mesh.validate()?;
    let relative = target.matrix().as_dmat4().inverse() * source.matrix().as_dmat4();
    let mut cutter = (*source.mesh).clone();
    for point in &mut cutter.positions {
        *point = relative.transform_point3(point.as_dvec3()).as_vec3();
    }
    cutter.validate()?;
    Ok(Modifier::Boolean {
        op,
        cutter: Arc::new(cutter),
        name: source
            .name
            .chars()
            .filter(|c| !c.is_control())
            .take(128)
            .collect(),
        offset: Vec3::ZERO,
        rotation: Vec3::ZERO,
        scale: Vec3::ONE,
    })
}

pub(super) fn positioned<'a>(
    mesh: &'a Mesh,
    name: &str,
    transform: Transform,
) -> Result<Cow<'a, Mesh>, String> {
    if !transform.valid() || name.len() > 512 || name.chars().any(char::is_control) {
        return Err("Invalid Boolean cutter transform or name".into());
    }
    mesh.validate()?;
    if transform == Transform::default() {
        return Ok(Cow::Borrowed(mesh));
    }
    let (min, max) = mesh.positions.iter().fold(
        (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
        |(lo, hi), &p| (lo.min(p), hi.max(p)),
    );
    let pivot = (min.as_dvec3() + max.as_dvec3()) * 0.5;
    let matrix = transform.matrix().as_dmat4();
    let mut moved = mesh.clone();
    for point in &mut moved.positions {
        *point = (pivot + matrix.transform_point3(point.as_dvec3() - pivot)).as_vec3();
    }
    moved.validate()?;
    Ok(Cow::Owned(moved))
}

pub(super) fn controls(
    ui: &mut Ui,
    op: &mut Operation,
    name: &str,
    offset: &mut Vec3,
    rotation: &mut Vec3,
    scale: &mut Vec3,
) -> bool {
    let mut changed = false;
    ui.label(format!("Cutter · {name}"))
        .on_hover_text("Uses the geometry captured when the modifier was created.");
    ui.horizontal_wrapped(|ui| {
        for kind in [
            Operation::Difference,
            Operation::Union,
            Operation::Intersection,
        ] {
            changed |= ui.selectable_value(op, kind, kind.label()).changed();
        }
    });
    for (label, vector, step, range) in [
        ("Offset", &mut *offset, 0.01, -1e6..=1e6),
        ("Rotation (°)", &mut *rotation, 0.25, -3600.0..=3600.0),
        ("Scale", &mut *scale, 0.01, 0.001..=1e4),
    ] {
        ui.label(label);
        ui.push_id(label, |ui| {
            ui.horizontal(|ui| {
                let width =
                    ((ui.available_width() - 2. * ui.spacing().item_spacing.x) / 3.).floor();
                for (axis, prefix) in ["X ", "Y ", "Z "].into_iter().enumerate() {
                    changed |= ui
                        .add_sized(
                            [width, 25.],
                            DragValue::new(&mut vector[axis])
                                .range(range.clone())
                                .speed(step)
                                .prefix(prefix),
                        )
                        .changed();
                }
            })
        });
    }
    if ui.small_button("Reset cutter transform").clicked() {
        *offset = Vec3::ZERO;
        *rotation = Vec3::ZERO;
        *scale = Vec3::ONE;
        changed = true;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{files, scene::Scene};
    use glam::vec3;
    fn volume(m: &Mesh) -> f64 {
        m.triangles
            .iter()
            .map(|f| {
                let [a, b, c] = f.map(|i| m.positions[i as usize].as_dvec3());
                a.dot(b.cross(c)) / 6.
            })
            .sum()
    }

    #[test]
    fn nonuniform_object_spaces_survive_deleting_the_source_and_baking() {
        let mut base = Object::new("Part", Mesh::cube(), false);
        base.transform = Transform {
            position: vec3(3., 4., 5.),
            rotation: vec3(13., 28., 7.),
            scale: vec3(2., 0.9, 0.78),
        };
        let mut tool = Object::new("Cut", Mesh::cube(), false);
        tool.transform = Transform {
            position: vec3(3.09, 4., 5.),
            rotation: vec3(25., -15., -13.),
            scale: vec3(0.23, 0.31, 0.16),
        };
        let op = boolean_snapshot(&base, &tool, Operation::Difference).unwrap();
        let Modifier::Boolean { cutter, .. } = &op else {
            unreachable!()
        };
        for (p, q) in cutter.positions.iter().zip(&tool.mesh.positions) {
            assert!(
                base.matrix()
                    .transform_point3(*p)
                    .abs_diff_eq(tool.matrix().transform_point3(*q), 2e-6)
            );
        }
        let expected = 8. - 8. * (0.23 * 0.31 * 0.16) / (2. * 0.9 * 0.78);
        let original = base.mesh.clone();
        base.set_modifiers(vec![op]).unwrap();
        assert!((volume(&base.mesh) - expected).abs() < 1e-5);
        let mut scene = Scene::empty();
        scene.objects.push(base);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Part.noetic");
        files::save(&scene, &path, false).unwrap();
        let mut loaded = files::load(&path).unwrap();
        assert_eq!(loaded.version, 13);
        let part = &mut loaded.objects[0];
        assert_eq!(part.mesh, scene.objects[0].mesh);
        let mut stack = part.modifiers.clone();
        let Modifier::Boolean {
            offset,
            rotation,
            scale,
            ..
        } = &mut stack[0]
        else {
            unreachable!()
        };
        *scale = Vec3::splat(0.5);
        *offset = vec3(0.2, 0.03, 0.01);
        *rotation = vec3(0., 5., 10.);
        part.set_modifiers(stack).unwrap();
        assert!((volume(&part.mesh) - (8. - (8. - expected) / 8.)).abs() < 1e-5);
        let mut reverted = part.clone();
        reverted.set_modifiers(vec![]).unwrap();
        assert_eq!(reverted.mesh, original);
        let baked = part.mesh.clone();
        part.bake();
        assert_eq!(part.mesh, baked);
        assert!(part.base.is_none() && part.modifiers.is_empty());
    }

    #[test]
    fn invalid_cutter_or_topology_attributes_preserve_existing_stack() {
        let mut part = Object::new("Part", Mesh::cube(), false);
        let mut tool = part.clone();
        tool.transform.position.x = 0.63;
        let op = boolean_snapshot(&part, &tool, Operation::Difference).unwrap();
        part.set_modifiers(vec![op.clone()]).unwrap();
        let before = part.mesh.clone();
        let mut invalid = op.clone();
        let Modifier::Boolean { scale, .. } = &mut invalid else {
            unreachable!()
        };
        scale.x = 0.;
        assert!(part.set_modifiers(vec![invalid]).is_err());
        assert_eq!(part.modifiers, [op]);
        assert!(Arc::ptr_eq(&part.mesh, &before));
        part.vertex_colors = Some(vec![glam::Vec4::ONE; before.positions.len()].into());
        assert!(part.set_modifiers(vec![]).is_err());
        assert!(boolean_snapshot(&part, &tool, Operation::Intersection).is_err());
        assert!(Arc::ptr_eq(&part.mesh, &before));
    }
}
