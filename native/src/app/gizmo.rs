use super::*;
use crate::scene::Camera;

const COLORS: [Color32; 3] = [
    Color32::from_rgb(247, 103, 91),
    Color32::from_rgb(133, 215, 109),
    Color32::from_rgb(98, 170, 252),
];
const LENGTH: f32 = 74.;

pub(super) struct Gizmo {
    center: Pos2,
    axes: [egui::Vec2; 3],
    tool: Tool,
}
impl Gizmo {
    pub(super) fn new(cam: Camera, r: Rect, position: Vec3, tool: Tool) -> Option<Self> {
        let clip = cam.view_projection(r.aspect_ratio()) * position.extend(1.);
        if clip.w <= 0.01 || clip.z < 0. {
            return None;
        }
        let center = r.center() + vec2(clip.x * r.width(), -clip.y * r.height()) * (0.5 / clip.w);
        if !r.contains(center) {
            return None;
        }
        let (right, up) = cam.axes();
        let axes = Vec3::AXES.map(|a| vec2(a.dot(right), -a.dot(up)));
        Some(Self { center, axes, tool })
    }
    fn points(&self, i: usize) -> Vec<Pos2> {
        let c = self.center;
        let axis = self.axes[i];
        if self.tool == Tool::Rotate {
            (0..=64)
                .map(|k| {
                    let t = std::f32::consts::TAU * (k as f32 / 64.);
                    c + (self.axes[(i + 1) % 3] * t.cos() + self.axes[(i + 2) % 3] * t.sin())
                        * (LENGTH * 0.9)
                })
                .collect()
        } else if axis.length_sq() > 0.025 {
            vec![
                c + axis.normalized() * 10.,
                c + axis.normalized() * (LENGTH * (0.5 + 0.5 * axis.length())),
            ]
        } else {
            vec![]
        }
    }
    pub(super) fn pick(&self, pos: Pos2) -> Option<usize> {
        if self.center.distance(pos) > LENGTH + 10. {
            return None;
        }
        let mut best = 9.;
        let mut selected = None;
        for i in 0..3 {
            for pair in self.points(i).windows(2) {
                let d = pair[1] - pair[0];
                let t = ((pos - pair[0]).dot(d) / d.length_sq().max(1e-8)).clamp(0., 1.);
                let distance = (pair[0] + t * d).distance(pos);
                if distance < best {
                    selected = Some(i);
                    best = distance;
                }
            }
        }
        selected
    }
    pub(super) fn draw(&self, p: &Painter, highlight: Option<usize>) {
        for (i, &color) in COLORS.iter().enumerate() {
            let color = if highlight == Some(i) { GOLD } else { color };
            let points = self.points(i);
            let Some(&tip) = points.last() else { continue };
            p.add(Shape::line(
                points.clone(),
                Stroke::new(4.5, Color32::from_black_alpha(175)),
            ));
            p.add(Shape::line(points, Stroke::new(2.5, color)));
            if self.tool == Tool::Rotate {
                continue;
            }
            if self.tool == Tool::Scale {
                p.rect_filled(Rect::from_center_size(tip, Vec2::splat(11.)), 1., color);
            } else {
                let d = self.axes[i].normalized();
                p.add(Shape::convex_polygon(
                    vec![
                        tip + d * 6.,
                        tip - d * 7. + d.rot90() * 6.,
                        tip - d * 7. - d.rot90() * 6.,
                    ],
                    color,
                    Stroke::new(0.8, INK),
                ));
            }
        }
        p.circle_stroke(self.center, 7., Stroke::new(3., INK));
        p.circle_stroke(self.center, 7., Stroke::new(1.5, Color32::WHITE));
    }
}
impl App {
    pub(super) fn gizmo(&self, r: Rect) -> Option<Gizmo> {
        if self.camera_preview || self.ed.mode != Mode::Object {
            return None;
        }
        if !self.ed.local_visible(self.ed.state.selected?) {
            return None;
        }
        let tool = self
            .controls
            .gesture
            .as_ref()
            .map_or(self.ed.tool, |g| g.tool);
        if tool == Tool::Select {
            return None;
        }
        Gizmo::new(self.ed.view(), r, group::pivot(&self.ed.state), tool)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn axis_handles_match_drawn_segments() {
        let cam = Scene::empty().camera;
        let r = Rect::from_min_size(Pos2::ZERO, vec2(900., 550.));
        for tool in [Tool::Move, Tool::Scale, Tool::Rotate] {
            let gizmo = Gizmo::new(cam, r, cam.target, tool).unwrap();
            for i in 0..3 {
                let pts = gizmo.points(i);
                let p = if tool == Tool::Rotate { pts[7] } else { pts[1] };
                assert_eq!(gizmo.pick(p), Some(i));
            }
            assert_eq!(gizmo.pick(r.min), None);
        }
    }
}
