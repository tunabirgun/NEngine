//! Group gestures always read the snapshot taken at pointer-down.
use super::{State, Tool, Transform, Vec3};
use crate::scene::continuous_angles;
use glam::{DQuat, DVec3, EulerRot};

pub(super) fn pivot(state: &State) -> Vec3 {
    let Some(active) = state.active() else {
        return Vec3::ZERO;
    };
    if state.others.is_empty() {
        return active.transform.position;
    }
    // Accumulate in double precision so distant origins can cancel without
    // losing a small offset contributed by another member of the group.
    let selected = state.selection();
    if selected.is_empty() {
        return active.transform.position;
    }
    let sum: DVec3 = selected
        .iter()
        .map(|&i| state.scene.objects[i].transform.position.as_dvec3())
        .sum();
    (sum / selected.len() as f64).as_vec3()
}

fn orientation(degrees: Vec3) -> DQuat {
    let r = (degrees.as_dvec3() % 360.) * (std::f64::consts::PI / 180.);
    DQuat::from_euler(EulerRot::ZYX, r.z, r.y, r.x)
}

fn rotated_angles(base: Vec3, turn: Vec3, rotation: DQuat) -> Vec3 {
    // Adjacent rotations on the same axis add directly. Preserve the
    // original X/Z channel split when a Y turn crosses a pole at ±90°.
    let target = base + turn;
    if (turn.x == 0. && turn.y == 0.)
        || (base.z % 360. == 0. && (turn.x == 0. || base.y % 360. == 0.))
    {
        return target;
    }
    let (z, y, x) = (rotation * orientation(base))
        .normalize()
        .to_euler(EulerRot::ZYX);
    let angles = DVec3::new(x, y, z) * (180. / std::f64::consts::PI);
    continuous_angles(angles.as_vec3(), target)
}

pub(super) fn transform(
    state: &mut State,
    original: &State,
    tool: Tool,
    start: Transform,
    end: Transform,
) -> Result<(), String> {
    if !start.valid() || !end.valid() {
        return Err("Enter a valid distance, angle or positive scale".into());
    }
    let indices = original.selection();
    if indices.len() < 2
        || state.selected != original.selected
        || state.others != original.others
        || state.scene.objects.len() != original.scene.objects.len()
    {
        return Err("Select the group again before transforming it".into());
    }
    let center = start.position.as_dvec3();
    let shift = end.position.as_dvec3() - center;
    let factor = end.scale / start.scale;
    let turn = end.rotation - start.rotation;
    let rotation = orientation(turn);
    let mut poses = Vec::with_capacity(indices.len());
    for &index in &indices {
        let object = &original.scene.objects[index];
        if !state.scene.objects[index].visible {
            return Err("Group visibility changed during the transform".into());
        }
        let mut t = object.transform;
        let position = t.position.as_dvec3();
        match tool {
            Tool::Move => t.position = (position + shift).as_vec3(),
            Tool::Rotate if turn % 360. == Vec3::ZERO => t.rotation += turn,
            Tool::Rotate => {
                t.position = (center + rotation * (position - center)).as_vec3();
                t.rotation = rotated_angles(t.rotation, turn, rotation);
            }
            Tool::Scale => {
                // Stretch offsets in world space and matching local scale
                // channels on each object. A rotated mesh stays free of shear.
                let change = factor.as_dvec3() - DVec3::ONE;
                t.position = (position + (position - center) * change).as_vec3();
                t.scale *= factor;
            }
            Tool::Select => return Ok(()),
        }
        if !t.valid() {
            return Err(format!("{} would exceed the transform limits", object.name));
        }
        poses.push(t);
    }
    // Never partially move a group if a later member exceeds its limits.
    for (index, pose) in indices.into_iter().zip(poses) {
        state.scene.objects[index].transform = pose;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        editor::Editor,
        mesh::Mesh,
        scene::{Object, Scene},
    };
    use glam::vec3;

    fn group() -> State {
        let mut s = Scene::empty();
        for x in [-2., 2., 0., 28.] {
            let mut o = Object::new("Block", Mesh::cube(), false);
            o.transform.position = vec3(x, 1., 3.);
            s.objects.push(o);
        }
        let mut state = Editor::new(s).state;
        state.toggle(1);
        state
    }

    fn start(state: &State) -> Transform {
        Transform {
            position: pivot(state),
            ..Default::default()
        }
    }

    fn poses(state: &State) -> Vec<Transform> {
        state.scene.objects.iter().map(|o| o.transform).collect()
    }

    #[test]
    fn hidden_origins_do_not_move_the_pivot() {
        let mut original = group();
        original.toggle(3);
        original.scene.objects[1].visible = false;
        let a = start(&original);
        assert_eq!(a.position, vec3(13., 1., 3.));
        let mut state = original.clone();
        let mut b = a;
        b.position.x += 1.;
        transform(&mut state, &original, Tool::Move, a, b).unwrap();
        assert_eq!(
            state.scene.objects[1].transform,
            original.scene.objects[1].transform
        );
        assert_eq!(pivot(&state), b.position);
        state.scene.objects[3].visible = false;
        let before = poses(&state);
        assert!(transform(&mut state, &original, Tool::Move, a, a).is_err());
        assert_eq!(poses(&state), before);
    }

    #[test]
    fn translation_previews_always_use_the_snapshot() {
        let original = group();
        let a = start(&original);
        assert_eq!(a.position, vec3(0., 1., 3.));
        let mut b = a;
        let mut state = original.clone();
        for distance in [1., 1., 7., -5., 0.] {
            b.position.x = distance;
            transform(&mut state, &original, Tool::Move, a, b).unwrap();
            for (i, o) in state.scene.objects.iter().enumerate() {
                let shift = if i < 2 { distance } else { 0. };
                assert_eq!(
                    o.transform.position,
                    original.scene.objects[i].transform.position + Vec3::X * shift
                );
            }
        }
        assert_eq!(poses(&state), poses(&original));
    }

    #[test]
    fn global_rotation_preserves_local_shape_and_authored_turns() {
        let mut original = group();
        let first = &mut original.scene.objects[0].transform;
        first.rotation = vec3(23., -12., 346.);
        first.scale = vec3(0.7, 1., 4.);
        let a = start(&original);
        let mut state = original.clone();
        for axis in Vec3::AXES {
            let mut b = a;
            b.rotation = axis * 90.;
            transform(&mut state, &original, Tool::Rotate, a, b).unwrap();
            let q = glam::Quat::from_axis_angle(axis, std::f32::consts::FRAC_PI_2);
            for i in [0, 1] {
                let before = original.scene.objects[i].transform;
                let after = state.scene.objects[i].transform;
                assert_eq!(before.scale, after.scale);
                for p in [Vec3::ZERO, Vec3::X, Vec3::Y, Vec3::Z] {
                    let expected =
                        a.position + q * (before.matrix().transform_point3(p) - a.position);
                    assert!(after.matrix().transform_point3(p).distance(expected) < 1e-5);
                }
            }
            for degrees in [360., -720.] {
                b.rotation = axis * degrees;
                transform(&mut state, &original, Tool::Rotate, a, b).unwrap();
                for i in [0, 1] {
                    let before = original.scene.objects[i].transform;
                    let after = state.scene.objects[i].transform;
                    assert_eq!(after.rotation, before.rotation + axis * degrees);
                    assert_eq!(after.position, before.position);
                }
            }
        }
    }

    #[test]
    fn aligned_y_turn_keeps_authored_channels_through_the_pole() {
        let original = vec3(43., 80., 360.);
        for dy in [9., 10., 11., 370.] {
            let turn = Vec3::Y * dy;
            assert_eq!(
                rotated_angles(original, turn, orientation(turn)),
                original + turn
            );
        }
    }

    #[test]
    fn nonuniform_scale_leaves_the_primary_at_the_pivot() {
        let mut original = group();
        original.toggle(2);
        assert_eq!(original.selected, Some(2));
        let t = &mut original.scene.objects[0].transform;
        t.rotation.z = 45.;
        t.scale = vec3(1., 2., 3.);
        let a = start(&original);
        let b = Transform {
            scale: vec3(3., 0.25, 1.),
            ..a
        };
        let mut state = original.clone();
        transform(&mut state, &original, Tool::Scale, a, b).unwrap();
        let objects = &state.scene.objects;
        assert_eq!(objects[0].transform.position, vec3(-6., 1., 3.));
        assert_eq!(objects[0].transform.rotation, Vec3::Z * 45.);
        assert_eq!(objects[0].transform.scale, vec3(3., 0.5, 3.));
        assert_eq!(objects[1].transform.position, vec3(6., 1., 3.));
        assert_eq!(objects[2].transform.position, a.position);
        assert_eq!(objects[2].transform.scale, b.scale);
        assert_eq!(objects[3].transform, original.scene.objects[3].transform);
    }

    #[test]
    fn rejected_preview_never_changes_a_subset() {
        let mut original = group();
        original.scene.objects[1].transform.scale.y = 9000.;
        let mut state = original.clone();
        let a = start(&original);
        let mut b = a;
        b.position.z += 4.;
        transform(&mut state, &original, Tool::Move, a, b).unwrap();
        let before = poses(&state);
        for y in [2., 0., -1., f32::NAN] {
            b.scale.y = y;
            assert!(transform(&mut state, &original, Tool::Scale, a, b).is_err());
            assert_eq!(poses(&state), before);
        }
        state.select(Some(2));
        assert!(transform(&mut state, &original, Tool::Move, a, a).is_err());
        assert_eq!(poses(&state), before);
        assert_eq!(pivot(&state), state.active().unwrap().transform.position);
    }
}
