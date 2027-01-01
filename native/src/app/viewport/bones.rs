//! The broad part of the bone marks its head. Project the same segments
//! for both picking and drawing, including when the skeleton is occluded.
use super::*;

struct Segment {
    index: usize,
    a: Pos2,
    b: Pos2,
}

fn project_bones(
    object: &crate::scene::Object,
    rig: &crate::rig::Rig,
    frame: u32,
    camera: Camera,
    rect: Rect,
) -> Vec<Segment> {
    let model = camera.view_projection(rect.aspect_ratio()) * object.matrix();
    let project = |p: Vec3| {
        let clip = model * p.extend(1.);
        (clip.w > 0.01).then(|| {
            rect.center() + vec2(clip.x * rect.width(), -clip.y * rect.height()) * (0.5 / clip.w)
        })
    };
    rig.segments(frame)
        .into_iter()
        .enumerate()
        .filter_map(|(index, (a, b))| {
            Some(Segment {
                index,
                a: project(a)?,
                b: project(b)?,
            })
        })
        .collect()
}

fn pick(bones: &[Segment], pos: Pos2) -> Option<usize> {
    // At a shared tip prefer the nearer label. A foreshortened bone
    // remains selectable even if its head and tail coincide on screen.
    bones
        .iter()
        .filter_map(|b| {
            let v = b.b - b.a;
            let t = ((pos - b.a).dot(v) / v.length_sq().max(1e-6)).clamp(0., 1.);
            let d = pos.distance_sq(b.a + v * t);
            let mid = pos.distance_sq(b.a.lerp(b.b, 0.5));
            (d <= 49. || mid <= 100.).then_some((b.index, d.min((mid - 51.).max(0.)), mid))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.2.total_cmp(&b.2)))
        .map(|p| p.0)
}

impl App {
    pub(in crate::app) fn pick_bone(&self, ctx: &Context, rect: Rect, pos: Pos2) -> bool {
        if !self.inspector
            || self.tab != Tab::Rig
            || self.ed.mode != Mode::Object
            || self.ed.tool != Tool::Select
        {
            return false;
        }
        let Some(index) = self.ed.state.selected.filter(|&i| self.ed.local_visible(i)) else {
            return false;
        };
        let object = &self.ed.state.scene.objects[index];
        let Some(rig) = &object.rig else {
            return false;
        };
        let list = project_bones(object, rig, self.ed.state.scene.frame, self.ed.view(), rect);
        if let Some(index) = pick(&list, pos) {
            rig.select_bone(ctx, index);
            return true;
        }
        false
    }
    pub(super) fn draw_bones(
        &self,
        painter: &Painter,
        rect: Rect,
        object: &crate::scene::Object,
        rig: &crate::rig::Rig,
    ) {
        let selected = rig.selected_bone(painter.ctx());
        let mut bones = project_bones(object, rig, self.ed.state.scene.frame, self.ed.view(), rect);
        bones.sort_by_key(|b| b.index == selected);
        for Segment { index, a, b } in bones {
            let active = index == selected;
            let color = if active {
                GOLD
            } else {
                Color32::from_rgb(116, 215, 245)
            };
            let v = b - a;
            let length = v.length();
            if length > 8. {
                let lateral = vec2(-v.y, v.x) * ((if active { 5. } else { 3.5 }) / length);
                let neck = a + v * 0.22;
                painter.add(Shape::convex_polygon(
                    vec![a, neck + lateral, b, neck - lateral],
                    color,
                    (1., INK),
                ));
            } else {
                painter.line_segment([a, b], (2., color));
            }
            for p in [a, b] {
                painter.circle(p, 3.2, INK, (1.3, color));
            }
            if active || length >= 27. {
                let mid = a.lerp(b, 0.5);
                painter.circle(
                    mid,
                    if index >= 9 { 10. } else { 8. },
                    if active { GOLD } else { INK },
                    (1., if active { INK } else { color }),
                );
                painter.text(
                    mid,
                    Align2::CENTER_CENTER,
                    index + 1,
                    FontId::proportional(11.),
                    if active { INK } else { color },
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picks_each_visible_label_and_a_foreshortened_joint() {
        let mut object = crate::scene::Object::new("Spine", Mesh::cube(), false);
        object.bind_rig_count(12).unwrap();
        let rig = object.rig.as_ref().unwrap();
        let camera = Camera {
            yaw: 0.,
            pitch: 0.,
            distance: 4.,
            target: Vec3::ZERO,
            fov: 40.,
        };
        let rect = Rect::from_min_size(pos2(11., 37.), vec2(1000., 600.));
        let mut list = project_bones(&object, rig, 1, camera, rect);
        assert_eq!(list.len(), 12);
        for b in &list {
            assert_eq!(pick(&list, b.a.lerp(b.b, 0.5)), Some(b.index));
        }
        assert_eq!(pick(&list, rect.left_top()), None);
        list[1].b = list[1].a;
        assert_eq!(pick(&list, list[1].a), Some(1));
        object.transform.position.z = 6.;
        assert!(project_bones(&object, object.rig.as_ref().unwrap(), 1, camera, rect).is_empty());
    }
}
