//! The planar editor and orbit view share one distance table and one playhead.
use super::*;
use glam::{Mat4, Quat};

const CYAN: Color32 = Color32::from_rgb(99, 208, 230);

#[derive(Clone, Copy)]
struct View {
    center: Vec3,
    radius: f32,
}
impl View {
    fn fit(points: &[Vec3]) -> Self {
        let lo = points
            .iter()
            .copied()
            .fold(Vec3::splat(f32::INFINITY), Vec3::min);
        let hi = points
            .iter()
            .copied()
            .fold(Vec3::splat(f32::NEG_INFINITY), Vec3::max);
        Self {
            center: (hi + lo) * 0.5,
            radius: (hi - lo).max_element().max(0.001) * 0.69,
        }
    }
    fn plane(self, rect: Rect, axes: [usize; 2]) -> Projection {
        let base = [Vec3::X, Vec3::Y, Vec3::Z];
        Projection {
            origin: rect.center(),
            center: self.center,
            x: base[axes[0]],
            y: base[axes[1]],
            scale: 0.5 * rect.width().min(rect.height()) / self.radius,
        }
    }
}
#[derive(Clone, Copy)]
struct Projection {
    origin: Pos2,
    center: Vec3,
    x: Vec3,
    y: Vec3,
    scale: f32,
}
impl Projection {
    fn plot(self, point: Vec3) -> Pos2 {
        let v = point - self.center;
        self.origin + vec2(v.dot(self.x), -v.dot(self.y)) * self.scale
    }
    fn unproject(self, delta: Vec2) -> Vec3 {
        (self.x * delta.x - self.y * delta.y) / self.scale
    }
}

struct Samples {
    curve: Curve,
    points: Vec<Vec3>,
}
impl Samples {
    fn new(path: &Path) -> Result<Self, String> {
        let curve = Curve::new(&path.points, path.closed)?;
        let n = (path.points.len() * 16).max(128);
        let points = (0..=n)
            .map(|i| curve.sample(i as f32 / n as f32).0)
            .collect();
        Ok(Self { curve, points })
    }
}
pub(super) struct Canvas {
    axes: [usize; 2],
    view: View,
    yaw: f32,
    pitch: f32,
    saved: Path,
    samples: Result<Samples, String>,
    drag: Option<(Pos2, Vec3)>,
}
impl Canvas {
    pub(super) fn new(path: &Path) -> Self {
        Self {
            axes: [0, 2],
            view: View::fit(&path.points),
            yaw: 0.55,
            pitch: -0.55,
            saved: path.clone(),
            samples: Samples::new(path),
            drag: None,
        }
    }
    pub(super) fn fit(&mut self, path: &Path) {
        self.view = View::fit(&path.points);
        self.drag = None;
    }
    pub(super) fn error(&self) -> Option<&str> {
        self.samples.as_ref().err().map(String::as_str)
    }
    fn edit(
        &mut self,
        ui: &mut Ui,
        rect: Rect,
        path: &mut Path,
        selected: &mut usize,
        view: Projection,
    ) {
        let p = ui.painter_at(rect);
        p.rect_filled(rect, 4., INK);
        let step = 10f32.powf((self.view.radius / 5.).log10().floor());
        let unit = step
            * if step * view.scale >= 16. {
                1.
            } else if step * view.scale >= 8. {
                2.
            } else {
                5.
            };
        let grid = Stroke::new(1., Color32::from_rgb(44, 51, 61));
        let offset = (view.center / unit).round() * unit;
        for i in -32..=32 {
            let pos = view.plot(offset + (view.x + view.y) * (i as f32 * unit));
            p.vline(pos.x, rect.y_range(), grid);
            p.hline(rect.x_range(), pos.y, grid);
        }
        let clip = rect.intersect(ui.clip_rect());
        let pick = |pos: Pos2, points: &[Vec3]| {
            points
                .iter()
                .enumerate()
                .map(|(i, &point)| (i, view.plot(point).distance(pos)))
                .filter(|(_, dist)| *dist <= 11.)
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(i, _)| i)
        };
        if ui
            .input(|i| i.pointer.hover_pos())
            .is_some_and(|pos| clip.contains(pos) && pick(pos, &path.points).is_some())
        {
            ui.ctx().set_cursor_icon(CursorIcon::Grab);
        }
        // A whole drag can be batched into a single repaint.
        ui.input(|i| {
            for event in &i.events {
                match *event {
                    Event::PointerButton {
                        pos,
                        button: PointerButton::Primary,
                        pressed: true,
                        ..
                    } => {
                        self.drag = None;
                        if clip.contains(pos)
                            && let Some(index) = pick(pos, &path.points)
                        {
                            *selected = index;
                            self.drag = Some((pos, path.points[index]));
                        }
                    }
                    Event::PointerMoved(pos)
                    | Event::PointerButton {
                        pos,
                        button: PointerButton::Primary,
                        pressed: false,
                        ..
                    } => {
                        if let Some((origin, base)) = self.drag {
                            let mut point =
                                base + view.unproject(rect.shrink(6.).clamp(pos) - origin);
                            if i.modifiers.shift && pos != origin {
                                for axis in self.axes {
                                    point[axis] = (point[axis] / unit).round() * unit;
                                }
                            }
                            path.points[*selected] =
                                point.clamp(Vec3::splat(-1e6), Vec3::splat(1e6));
                        }
                        if matches!(event, Event::PointerButton { .. }) {
                            self.drag = None;
                        }
                    }
                    Event::PointerGone | Event::WindowFocused(false) => self.drag = None,
                    _ => {}
                }
            }
        });
        p.text(
            rect.left_bottom() + vec2(9., -7.),
            Align2::LEFT_BOTTOM,
            format!("Grid {unit} · Shift to snap"),
            FontId::proportional(12.),
            MUTED,
        );
    }
    pub(super) fn draw(
        &mut self,
        ui: &mut Ui,
        path: &mut Path,
        selected: &mut usize,
        frame: u32,
        scene: &Scene,
        target: Target,
    ) {
        ui.horizontal_wrapped(|ui| {
            for (axes, name) in [([0, 2], "XZ"), ([0, 1], "XY"), ([1, 2], "YZ")] {
                ui.selectable_value(&mut self.axes, axes, name);
            }
            if ui.button("Fit points").clicked() {
                self.fit(path);
            }
            if ui.button("Reverse").clicked() {
                let start = usize::from(path.closed);
                path.points[start..].reverse();
                if *selected >= start {
                    *selected = start + path.points.len() - 1 - *selected;
                }
            }
            ui.weak("Drag points on the left · Orbit on the right");
        });
        let width = ui.available_width();
        let height = (ui.ctx().content_rect().height() - 420.)
            .clamp(150., 310.)
            .min(width * 0.52);
        ui.horizontal(|ui| {
            let size = vec2((width - ui.spacing().item_spacing.x) * 0.5, height);
            let (left, _) = ui.allocate_exact_size(size, Sense::click_and_drag());
            let (right, resp) = ui.allocate_exact_size(size, Sense::drag());
            if resp.dragged() {
                self.yaw -= resp.drag_delta().x * 0.01;
                self.pitch = (self.pitch - resp.drag_delta().y * 0.01).clamp(-1.55, 1.55);
            }
            let plane = self.view.plane(left, self.axes);
            self.edit(ui, left, path, selected, plane);
            if self.saved.closed != path.closed || self.saved.points != path.points {
                self.samples = Samples::new(path);
                self.saved = path.clone();
            }
            let rotation = Quat::from_rotation_y(self.yaw) * Quat::from_rotation_x(self.pitch);
            let orbit = Projection {
                origin: right.center(),
                x: rotation * Vec3::X,
                y: rotation * Vec3::Y,
                scale: plane.scale * 0.84,
                ..plane
            };
            let l = ui.painter_at(left);
            let r = ui.painter_at(right);
            r.rect_filled(right, 4., INK);
            if let Ok(s) = &self.samples {
                let t = (frame.saturating_sub(path.start) as f32 / path.duration as f32).min(1.);
                let (point, orientation) = s.curve.sample(path.progress(t));
                for (p, projection) in [(&l, plane), (&r, orbit)] {
                    p.line(
                        s.points.iter().map(|&pt| projection.plot(pt)).collect(),
                        (1.8, CYAN),
                    );
                    p.circle(projection.plot(point), 6., GOLD, (1., INK));
                    if target == Target::Camera {
                        let aim = projection.plot(path.target);
                        p.line_segment([projection.plot(point), aim], (1., GOLD));
                        p.circle_stroke(aim, 4., (1., GOLD));
                    }
                }
                if let Target::Object(i) = target {
                    let o = &scene.objects[i];
                    let transform = if path.orient {
                        let q = orientation * Quat::from_rotation_z(path.bank.to_radians());
                        Mat4::from_scale_rotation_translation(o.transform.scale, q, point)
                    } else {
                        Transform {
                            position: point,
                            ..o.transform
                        }
                        .matrix()
                    };
                    let step = o.mesh.triangles.len().div_ceil(160).max(1);
                    for face in o.mesh.triangles.iter().step_by(step) {
                        let [a, b, c] = face.map(|j| {
                            orbit.plot(transform.transform_point3(o.mesh.positions[j as usize]))
                        });
                        r.line(vec![a, b, c, a], (0.8, GOLD.gamma_multiply(0.48)));
                    }
                }
                r.text(
                    right.left_bottom() + vec2(9., -7.),
                    Align2::LEFT_BOTTOM,
                    format!("{:.3} units", s.curve.length()),
                    FontId::proportional(12.),
                    MUTED,
                );
            }
            for (i, &pt) in path.points.iter().enumerate() {
                let pos = plane.plot(pt);
                let color = if i == *selected { GOLD } else { Color32::WHITE };
                l.circle(pos, 4.5, color, (1., INK));
                if i == *selected {
                    l.circle_stroke(pos, 8., (1.4, GOLD));
                }
                if path.points.len() <= 12 || i == *selected {
                    l.text(
                        pos + vec2(7., -5.),
                        Align2::LEFT_BOTTOM,
                        i + 1,
                        FontId::monospace(12.),
                        color,
                    );
                }
            }
        });
    }
}

#[cfg(test)]
#[test]
fn batched_drags_change_only_the_visible_axes() {
    let screen = Rect::from_min_size(Pos2::ZERO, Vec2::splat(360.));
    let rect = screen.shrink(24.);
    let ed = Editor::new(Scene::empty());
    let mut draft = Draft::new(&ed, Target::Camera);
    draft.path.points = vec![Vec3::ZERO, Vec3::ONE, Vec3::splat(2.)];
    let mut canvas = Canvas::new(&draft.path);
    let ctx = Context::default();
    for axes in [[0, 1], [0, 2], [1, 2]] {
        canvas.axes = axes;
        let view = canvas.view.plane(rect, axes);
        let mut path = draft.path.clone();
        let mut index = 0;
        let start = view.plot(path.points[1]);
        let delta = vec2(30., -14.);
        let click = |pos, pressed| Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        let input = RawInput {
            screen_rect: Some(screen),
            events: vec![
                click(start, true),
                Event::PointerMoved(start + delta * 0.5),
                click(start + delta, false),
            ],
            ..Default::default()
        };
        let mut output = ctx.run_ui(input, |ui| {
            canvas.edit(ui, rect, &mut path, &mut index, view)
        });
        output.textures_delta.clear();
        assert!(canvas.drag.is_none());
        assert_eq!(index, 1);
        let mut expected = Vec3::ONE;
        expected[axes[0]] += delta.x / view.scale;
        expected[axes[1]] -= delta.y / view.scale;
        assert!(path.points[1].distance(expected) < 1e-5);
        let input = RawInput {
            screen_rect: Some(screen),
            events: vec![
                click(start + delta, true),
                Event::PointerGone,
                Event::PointerMoved(start),
            ],
            ..Default::default()
        };
        let mut output = ctx.run_ui(input, |ui| {
            canvas.edit(ui, rect, &mut path, &mut index, view)
        });
        output.textures_delta.clear();
        assert!(canvas.drag.is_none());
        assert!(path.points[1].distance(expected) < 1e-5);
    }
}
