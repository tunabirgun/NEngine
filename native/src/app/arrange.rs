//! Layout commands use current world-space bounds, including rotation and deformation.
use super::*;

#[derive(Clone, Copy, PartialEq)]
enum AlignBy {
    Low,
    Middle,
    High,
    Centers,
    Gaps,
}

struct Span {
    index: usize,
    lo: f64,
    hi: f64,
}
impl Span {
    fn center(&self) -> f64 {
        (self.lo + self.hi) * 0.5
    }
    fn anchor(&self, by: AlignBy) -> f64 {
        match by {
            AlignBy::Low => self.lo,
            AlignBy::High => self.hi,
            _ => self.center(),
        }
    }
}

fn arrange(ed: &mut Editor, axis: usize, by: AlignBy) -> Result<(), String> {
    let s = &ed.state;
    let group = s.selection();
    let distribute = matches!(by, AlignBy::Centers | AlignBy::Gaps);
    if group.len() < 2 || (distribute && group.len() < 3) {
        return Err("Select two objects to align or three to distribute.".into());
    }
    let mut spans = group
        .into_iter()
        .map(|index| {
            let (lo, hi) = s.scene.objects[index].bounds();
            Span {
                index,
                lo: f64::from(lo[axis]),
                hi: f64::from(hi[axis]),
            }
        })
        .collect::<Vec<_>>();
    spans.sort_by(|a, b| a.center().total_cmp(&b.center()));
    let active = spans
        .iter()
        .find(|item| Some(item.index) == s.selected)
        .ok_or("Choose a visible active object.")?;
    let target = active.anchor(by);
    let first = &spans[0];
    let last = spans.last().unwrap();
    let n = (spans.len() - 1) as f64;
    let step = (last.center() - first.center()) / n;
    let gap = (last.hi - first.lo - spans.iter().map(|b| b.hi - b.lo).sum::<f64>()) / n;
    if by == AlignBy::Gaps && gap < -1e-6 {
        return Err("Move the outer objects farther apart to leave room for equal gaps.".into());
    }
    let mut changes = Vec::new();
    let mut left = first.lo;
    for (i, b) in spans.iter().enumerate() {
        let shift = match by {
            AlignBy::Gaps => {
                let shift = left - b.lo;
                left += b.hi - b.lo + gap;
                shift
            }
            AlignBy::Centers => first.center() + step * i as f64 - b.center(),
            _ => target - b.anchor(by),
        };
        if distribute && (i == 0 || i + 1 == spans.len()) {
            continue;
        }
        let input = s.scene.objects[b.index].transform;
        let mut next = input;
        next.position[axis] = (f64::from(input.position[axis]) + shift) as f32;
        if !next.valid() {
            return Err("Arrangement would move an object past the scene limit.".into());
        }
        if next != input {
            changes.push((b.index, next));
        }
    }
    if changes.is_empty() {
        return Ok(());
    }
    let before = ed.state.clone();
    for (index, t) in changes {
        ed.state.scene.objects[index].transform = t;
    }
    ed.record_pose(before, false);
    Ok(())
}

fn copy_material(ed: &mut Editor) {
    let Some(source) = ed.state.active() else {
        return;
    };
    let material = source.material;
    if !ed
        .state
        .others
        .iter()
        .any(|&i| ed.state.scene.objects[i].material != material)
    {
        return;
    }
    ed.change(|s| {
        for &i in s.others.iter() {
            if s.scene.objects[i].visible {
                s.scene.objects[i].material = material;
            }
        }
    });
}

pub(super) fn controls(ui: &mut Ui, ed: &mut Editor) {
    if ed.mode != Mode::Object || ed.state.others.is_empty() {
        return;
    }
    ui.menu_button("Arrange", |ui| {
        ui.weak("Align bounds with the active object");
        for (label, op) in [
            ("Minimum", AlignBy::Low),
            ("Center", AlignBy::Middle),
            ("Maximum", AlignBy::High),
            ("Even centers", AlignBy::Centers),
            ("Equal gaps", AlignBy::Gaps),
        ] {
            if op == AlignBy::Centers {
                ui.separator();
                ui.weak("Distribute between outer objects");
            }
            ui.horizontal(|ui| {
                ui.add_sized([98., 22.], Label::new(label));
                for (axis, l) in ["X", "Y", "Z"].iter().enumerate() {
                    let enabled = !matches!(op, AlignBy::Centers | AlignBy::Gaps)
                        || ed.state.others.len() > 1;
                    if ui
                        .add_enabled(enabled, Button::new(*l).min_size(vec2(32., 22.)))
                        .clicked()
                    {
                        ed.status = arrange(ed, axis, op).err().unwrap_or_default();
                        ui.close();
                    }
                }
            });
        }
        ui.separator();
        if ui
            .button("Copy active material to selection")
            .on_hover_text("Keep each mesh’s image map, vertex colors and shading mode.")
            .clicked()
        {
            copy_material(ed);
            ui.close();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn blocks() -> Editor {
        let mut ed = Editor::new(Scene::empty());
        for (x, w) in [(0., 1.), (2., 2.), (12., 3.)] {
            let mut o = crate::scene::Object::new("Block", Mesh::cube(), false);
            o.transform.position.x = x;
            o.transform.scale.x = w;
            ed.append(vec![o]);
        }
        ed.state.choose_all();
        ed.mark_saved();
        ed
    }
    #[test]
    fn spacing_by_edge_or_center_preserves_outer_objects() {
        let mut ed = blocks();
        arrange(&mut ed, 0, AlignBy::Gaps).unwrap();
        assert_eq!(ed.state.scene.objects[1].transform.position.x, 5.);
        ed.undo();
        assert!(!ed.dirty());
        arrange(&mut ed, 0, AlignBy::Centers).unwrap();
        assert_eq!(ed.state.scene.objects[1].transform.position.x, 6.);
        assert_eq!(ed.state.scene.objects[0].transform.position.x, 0.);
        assert_eq!(ed.state.scene.objects[2].transform.position.x, 12.);
        ed.undo();
        ed.state.scene.objects[2].transform.position.x = 5.;
        assert!(arrange(&mut ed, 0, AlignBy::Gaps).is_err());
        assert!(!ed.dirty());
    }
    #[test]
    fn evaluated_bounds_align_to_active_and_key_only_moved_tracks() {
        let mut ed = blocks();
        ed.state.scene.objects[1].transform.rotation.z = 90.;
        ed.key(true);
        ed.state.scene.seek(15).unwrap();
        arrange(&mut ed, 0, AlignBy::Low).unwrap();
        for (i, o) in ed.state.scene.objects.iter().enumerate() {
            assert!((o.bounds().0.x - 9.).abs() < 1e-5);
            assert_eq!(o.keys.contains_key(&15), i != 2);
        }
        ed.undo();
        assert_eq!(ed.state.scene.objects[1].transform.position.x, 2.);
    }
    #[test]
    fn material_changes_leave_geometry_and_maps_alone() {
        let mut ed = blocks();
        ed.state.active_mut().unwrap().material.roughness = 0.85;
        ed.state.scene.objects[0].vertex_colors =
            Some(std::sync::Arc::new(vec![glam::Vec4::ONE; 8]));
        let original = ed.state.scene.objects[0].material;
        copy_material(&mut ed);
        assert!(
            ed.state
                .scene
                .objects
                .iter()
                .all(|o| o.material.roughness == 0.85)
        );
        assert!(ed.state.scene.objects[0].vertex_colors.is_some());
        ed.undo();
        assert_eq!(ed.state.scene.objects[0].material, original);
    }
}
