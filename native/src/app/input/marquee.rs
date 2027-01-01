//! Select projected pivots, including pivots occluded by another mesh.
use super::*;

#[derive(Default)]
pub(in crate::app) struct Marquee {
    start: Option<(Pos2, Modifiers)>,
}

fn select_rect(ed: &mut Editor, viewport: Rect, rect: Rect, m: Modifiers) {
    let matrix = ed.view().view_projection(viewport.aspect_ratio());
    let mut hits = std::collections::BTreeSet::new();
    for (i, object) in ed.state.scene.objects.iter().enumerate() {
        if !ed.local_visible(i) {
            continue;
        }
        let clip = matrix * object.transform.position.extend(1.);
        if !(clip.w > 0. && clip.z >= 0. && clip.z <= clip.w) {
            continue;
        }
        let pos = viewport.center()
            + vec2(clip.x * viewport.width(), -clip.y * viewport.height()) * (0.5 / clip.w);
        if rect.contains(pos) && viewport.contains(pos) {
            hits.insert(i);
        }
    }
    if m.ctrl || m.command {
        let mut remain = ed.state.selection();
        remain.retain(|i| ed.local_visible(*i) && !hits.contains(i));
        ed.state.select_visible(remain);
    } else {
        if m.shift {
            hits.extend(
                ed.state
                    .selection()
                    .into_iter()
                    .filter(|&i| ed.local_visible(i)),
            );
        }
        ed.state.select_visible(hits);
    }
}

impl Controls {
    pub(in crate::app) fn begin_box(&mut self, ed: &mut Editor) {
        if self.marquee.is_some() {
            self.marquee = None;
        } else if self.gesture.is_none() && ed.mode == Mode::Object {
            self.marquee = Some(Default::default());
            self.rejected_transform = false;
        }
    }
    pub(super) fn box_event(
        &mut self,
        ed: &mut Editor,
        r: Rect,
        event: &Event,
        inside: bool,
    ) -> bool {
        if ed.mode != Mode::Object {
            self.marquee = None;
            return false;
        }
        match event {
            Event::WindowFocused(false)
            | Event::PointerGone
            | Event::PointerButton {
                button: Secondary,
                pressed: true,
                ..
            }
            | Event::Key {
                key: Key::Escape | Key::B,
                pressed: true,
                ..
            } => self.marquee = None,
            Event::PointerButton {
                button: Primary,
                pos,
                pressed: true,
                modifiers,
            } => {
                if inside {
                    self.marquee = Some(Marquee {
                        start: Some((*pos, *modifiers)),
                    });
                } else {
                    self.marquee = None;
                }
            }
            Event::PointerButton {
                button: Primary,
                pos,
                pressed: false,
                ..
            } => {
                if let Some((start, m)) = self.marquee.as_ref().and_then(|b| b.start) {
                    let end = r.clamp(*pos);
                    select_rect(ed, r, Rect::from_two_pos(start, end), m);
                    self.marquee = None;
                }
            }
            Event::Key {
                pressed: true,
                modifiers,
                ..
            } if modifiers.command => {
                self.marquee = None;
                return false;
            }
            _ => {}
        }
        true
    }
    pub(in crate::app) fn draw_box(&self, p: &Painter, r: Rect) {
        let Some(b) = &self.marquee else { return };
        let Some(pos) = self.cursor else { return };
        let color = Color32::from_rgb(120, 218, 255);
        if let Some((start, m)) = b.start {
            let rect = Rect::from_two_pos(start, r.clamp(pos));
            let color = if m.ctrl || m.command {
                Color32::from_rgb(255, 155, 99)
            } else {
                color
            };
            p.rect_filled(rect, 0., color.linear_multiply(0.14));
            p.rect_stroke(rect, 0., Stroke::new(1.5, color), StrokeKind::Inside);
        } else if r.contains(pos) {
            p.line_segment([pos2(pos.x, r.top()), pos2(pos.x, r.bottom())], (1., color));
            p.line_segment([pos2(r.left(), pos.y), pos2(r.right(), pos.y)], (1., color));
        }
        let label = "Box select   ·   Shift adds   ·   Ctrl subtracts   ·   Esc cancels";
        let at = r.center_bottom() - vec2(0., 22.);
        let galley = p.layout_no_wrap(label.into(), FontId::proportional(13.), Color32::WHITE);
        let background = Rect::from_center_size(at, galley.size());
        p.rect_filled(background.expand2(vec2(9., 5.)), 4., INK);
        p.galley(background.min, galley, Color32::WHITE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn box_selection_stays_in_local_view_for_replace_add_and_subtract() {
        let mut scene = Scene::empty();
        let cube = crate::scene::Object::new("Block", Mesh::cube(), false);
        scene.objects = vec![cube; 3];
        let mut ed = Editor::new(scene);
        ed.state.select_visible([0, 2]);
        ed.enter_local().unwrap();
        let r = Rect::from_min_size(Pos2::ZERO, vec2(800., 500.));
        ed.state.select(None);
        select_rect(&mut ed, r, r, Modifiers::NONE);
        assert_eq!(ed.state.selection(), [0, 2]);
        select_rect(&mut ed, r, r, Modifiers::CTRL);
        assert!(ed.state.selection().is_empty());
        select_rect(&mut ed, r, r, Modifiers::SHIFT);
        assert_eq!(ed.state.selection(), [0, 2]);
        assert!(ed.state.scene.objects.iter().all(|o| o.visible));
        assert!(!ed.dirty());
    }
    #[test]
    fn projects_visible_origins_and_excludes_behind_camera() {
        let mut scene = Scene::empty();
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.target = Vec3::ZERO;
        scene.camera.distance = 5.;
        for (i, p) in [-Vec3::X, Vec3::X, Vec3::ZERO, Vec3::Z * 8., Vec3::X]
            .into_iter()
            .enumerate()
        {
            let mut o = crate::scene::Object::new("Block", Mesh::cube(), false);
            o.visible = i != 4;
            o.transform.position = p;
            scene.objects.push(o);
        }
        let mut ed = Editor::new(scene);
        let r = Rect::from_min_size(pos2(50., 50.), vec2(800., 500.));
        let left = Rect::from_min_max(r.min, r.center_bottom() - vec2(5., 0.));
        let right = Rect::from_min_max(r.center_top() + vec2(5., 0.), r.max);
        select_rect(&mut ed, r, left, Modifiers::NONE);
        assert_eq!(ed.state.selection(), [0]);
        select_rect(&mut ed, r, right, Modifiers::SHIFT);
        assert_eq!(ed.state.selection(), [0, 1]);
        select_rect(&mut ed, r, left, Modifiers::CTRL);
        assert_eq!(ed.state.selection(), [1]);
        select_rect(&mut ed, r, r, Modifiers::NONE);
        assert_eq!(ed.state.selection(), [0, 1, 2]);
        assert!(!ed.dirty());
    }
}
