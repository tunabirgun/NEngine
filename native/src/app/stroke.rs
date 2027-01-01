//! Sample the surface as it was at press time. Reuse the pick tree until release.
use super::*;
#[cfg(test)]
mod tests;
use crate::{
    scene::{Camera, Hit},
    sculpt::MaskFilter,
};

pub(super) fn toolbar(ui: &mut Ui, ed: &mut Editor) {
    for (brush, hint) in [
        (
            Brush::Draw,
            "Move along the contact normal. Ctrl pushes inward.",
        ),
        (
            Brush::Clay,
            "Build up to a shallow plane. Ctrl carves the opposite side.",
        ),
        (
            Brush::Crease,
            "Pinch a groove. Ctrl pinches a raised ridge.",
        ),
        (
            Brush::Inflate,
            "Expand along individual vertex normals. Ctrl deflates.",
        ),
        (
            Brush::Smooth,
            "Relax the surface toward neighboring vertices. Hold Shift with any brush.",
        ),
        (Brush::Flatten, "Move both sides toward the contact plane."),
        (
            Brush::Scrape,
            "Trim peaks above the plane. Ctrl fills depressions below it.",
        ),
        (
            Brush::Grab,
            "Pull from a fixed point at the original depth.",
        ),
        (Brush::Pinch, "Pull the surface inward. Ctrl spreads it."),
        (Brush::Mask, "Paint protection. Ctrl erases."),
    ] {
        ui.selectable_value(&mut ed.brush, brush, format!("{brush:?}"))
            .on_hover_text(hint);
    }
    ui.add(
        DragValue::new(&mut ed.radius)
            .prefix("Radius ")
            .speed(0.005)
            .range(0.01..=5.),
    );
    if ed.brush != Brush::Grab {
        let (strength, min) = if ed.brush == Brush::Mask {
            (&mut ed.mask_strength, 1. / 255.)
        } else {
            (&mut ed.strength, 0.001)
        };
        ui.add(
            DragValue::new(strength)
                .prefix("Strength ")
                .speed(0.001)
                .range(min..=1.),
        );
    }
    ui.menu_button("Stroke",|ui|{
        ui.checkbox(&mut ed.linked,"Connected only").on_hover_text("Stay on the part where the stroke began, including mirrored dabs.");
        ui.checkbox(&mut ed.front_faces,"Front faces").on_hover_text("Exclude vertices facing away from the view. Uses the reflected view for mirrored tips.");
        let mut percent=ed.spacing*100.;
        if ui.add(Slider::new(&mut percent,5.0..=100.).suffix("%").text("Spacing")).on_hover_text("Distance between dabs as a percentage of the projected starting radius. Grab follows the pointer directly.").changed(){
            ed.spacing=percent/100.;
        }
    });
    ui.label("Symmetry");
    for (axis, label) in ed.symmetry.iter_mut().zip(["X", "Y", "Z"]) {
        ui.toggle_value(axis, label)
            .on_hover_text("Mirror strokes across the local origin");
    }
    let count = ed.state.mask_count();
    ui.menu_button(format!("Protected  ·  {count}"), |ui| {
        if action(ui, "Invert mask") {
            ed.invert_mask();
        }
        ui.add_enabled_ui(count != 0, |ui| {
            for filter in [
                MaskFilter::Grow,
                MaskFilter::Shrink,
                MaskFilter::Smooth,
                MaskFilter::Sharpen,
            ] {
                if action(ui, &format!("{filter:?} mask")) {
                    ed.filter_mask(filter);
                }
            }
            if action(ui, "Clear mask") {
                ed.clear_mask();
            }
        });
        ui.weak("Session only · Ctrl erases");
    });
}

#[derive(Clone, Copy, PartialEq)]
pub(super) struct View {
    pub cam: Camera,
    pub rect: Rect,
    pub aspect: f32,
}
pub(super) struct Drag {
    view: View,
    surface: Scene,
    start: Hit,
    previous: Pos2,
    remaining: f32,
    spacing: f32,
    depth: f32,
    generation: u64,
}

impl input::Controls {
    pub(super) fn end_sculpt(&mut self, ed: &mut Editor) {
        if self.sculpt_drag.take().is_some() {
            ed.finish();
            self.sculpt_cursor.drag(None);
        }
    }

    pub(super) fn sculpt_event(
        &mut self,
        ed: &mut Editor,
        view: View,
        event: &Event,
        inside: bool,
        modifiers: Modifiers,
    ) -> bool {
        let (point, pressed, released, m) = match *event {
            Event::PointerButton {
                button: PointerButton::Primary,
                pressed,
                pos,
                modifiers,
            } => (pos, pressed, !pressed, modifiers),
            Event::PointerMoved(pos) => (pos, false, false, modifiers),
            Event::PointerGone
            | Event::WindowFocused(false)
            | Event::PointerButton { pressed: true, .. }
            | Event::MouseWheel { .. }
            | Event::Zoom(_)
            | Event::Key { pressed: true, .. } => {
                self.end_sculpt(ed);
                return false;
            }
            _ => return false,
        };
        if !inside || m.alt {
            self.end_sculpt(ed);
            return false;
        }
        if !pressed && self.sculpt_drag.is_none() {
            return false;
        }
        let contact = self.sculpt_pointer(ed, view, point, pressed, m);
        self.sculpt_cursor.drag(contact);
        if released {
            self.end_sculpt(ed);
        }
        true
    }

    fn sculpt_pointer(
        &mut self,
        ed: &mut Editor,
        view: View,
        point: Pos2,
        pressed: bool,
        m: Modifiers,
    ) -> Option<Hit> {
        let View { cam, rect, aspect } = view;
        let ray = |p| viewport::mouse_ray(rect, p);
        if pressed {
            ed.finish();
            self.sculpt_drag = None;
            let contact = self
                .picker
                .pick(&ed.state.scene, ray(point), aspect, cam, ed.local());
            ed.state.select(contact.map(|h| h.index));
            let start = contact?;
            let object = &ed.state.scene.objects[start.index];
            if object.base.is_some() {
                ed.status = "Apply modifiers, freeze cloth or bake the rig before sculpting".into();
                return None;
            }
            let center = object.matrix().transform_point3(start.point);
            let depth = (center - cam.eye())
                .dot((cam.target - cam.eye()).normalize())
                .max(0.01);
            let scale = rect.height() / (2. * depth * (cam.fov.to_radians() * 0.5).tan());
            // The largest local stretch of a screen-space unit vector is the
            // square root of the larger eigenvalue of the two-axis Gram matrix.
            let (right, up) = cam.axes();
            let inv = object.matrix().inverse();
            let a = inv.transform_vector3(right);
            let b = inv.transform_vector3(up);
            let (x, y, z) = (a.length_squared(), b.length_squared(), a.dot(b));
            let stretch = ((x + y + (x - y).hypot(2. * z)) * 0.5).sqrt();
            let spacing = (ed.radius * ed.spacing * scale / stretch).max(1.);
            self.sculpt_drag = Some(Drag {
                view,
                surface: ed.state.scene.clone(),
                start,
                previous: point,
                remaining: spacing,
                spacing,
                depth,
                generation: ed.generation,
            });
            ed.dab(start, m.ctrl, m.shift, Vec3::ZERO, true);
            self.sculpt_drag.as_mut().unwrap().generation = ed.generation;
            return contact;
        }
        let drag = self.sculpt_drag.as_mut()?;
        if ed.generation != drag.generation
            || ed.state.selected != Some(drag.start.index)
            || drag.view != view
            || ed.state.scene.frame != drag.surface.frame
        {
            self.sculpt_drag = None;
            ed.finish();
            return None;
        }
        let delta = point - drag.previous;
        let distance = delta.length();
        if ed.brush == Brush::Grab && !m.shift {
            if distance > 0. {
                let movement = viewport::motion(&cam, delta, rect.height(), drag.depth);
                ed.dab(drag.start, m.ctrl, false, movement, true);
                drag.previous = point;
            }
            drag.generation = ed.generation;
            let mut cursor = drag.start;
            let eye = cam.eye();
            let direction = cam.ray(ray(point), aspect);
            let t = drag.depth / direction.dot((cam.target - eye).normalize());
            cursor.point = drag.surface.objects[cursor.index]
                .matrix()
                .inverse()
                .transform_point3(eye + direction * t);
            return Some(cursor);
        }
        let mut at = drag.remaining;
        // Bound catch-up work when an input device teleports across the viewport.
        let step = drag.spacing.max(distance / 128.);
        let mut last = None;
        while at <= distance && distance > 0. {
            let position = drag.previous + delta * (at / distance);
            last = self
                .picker
                .pick(&drag.surface, ray(position), aspect, cam, ed.local());
            if let Some(hit) = last.filter(|h| h.index == drag.start.index) {
                ed.dab(hit, m.ctrl, m.shift, Vec3::ZERO, true);
            }
            at += step;
        }
        drag.generation = ed.generation;
        drag.remaining = (at - distance).min(drag.spacing);
        drag.previous = point;
        if (at - step - distance).abs() < 0.001 && distance > 0. {
            last
        } else {
            self.picker
                .pick(&drag.surface, ray(point), aspect, cam, ed.local())
        }
    }
}
