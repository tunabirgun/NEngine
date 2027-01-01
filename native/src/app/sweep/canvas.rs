//! Orthographic control points. Keep the projection fixed during each edit.
use super::*;
use crate::flight::Curve;

pub(super) struct Canvas {
    axes: [usize; 2],
    center: Vec3,
    radius: f32,
    drag: Option<(usize, Pos2, Vec3)>,
    last: Vec<Vec3>,
    closed: bool,
    line: Vec<Vec3>,
}

impl Canvas {
    pub(super) fn new(points: &[Vec3]) -> Self {
        let mut canvas = Self {
            axes: [0, 1],
            center: Vec3::ZERO,
            radius: 1.,
            drag: None,
            last: vec![],
            closed: false,
            line: vec![],
        };
        canvas.fit(points);
        canvas
    }

    pub(super) fn fit(&mut self, points: &[Vec3]) {
        let mut lo = points[0];
        let mut hi = points[0];
        for &point in points {
            lo = lo.min(point);
            hi = hi.max(point);
        }
        self.center = (lo + hi) * 0.5;
        self.radius = (hi - lo).max_element().max(0.001) * 0.69;
        self.drag = None;
    }

    pub(super) fn controls(&mut self, ui: &mut Ui, points: &[Vec3]) {
        for (axes, name) in [([0, 1], "XY"), ([0, 2], "XZ"), ([1, 2], "YZ")] {
            ui.selectable_value(&mut self.axes, axes, name);
        }
        if ui.button("Fit points").clicked() {
            self.fit(points);
        }
    }

    fn project(&self, rect: Rect, point: Vec3) -> Pos2 {
        let [x, y] = self.axes;
        let delta = point - self.center;
        rect.center() + vec2(delta[x], -delta[y]) * (rect.width() * 0.5 / self.radius)
    }

    fn input(
        &mut self,
        rect: Rect,
        clip: Rect,
        points: &mut [Vec3],
        selected: &mut usize,
        grid: f32,
        input: &InputState,
    ) {
        for event in &input.events {
            match *event {
                Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: true,
                    ..
                } => {
                    self.drag = None;
                    if !clip.contains(pos) {
                        continue;
                    }
                    let nearest = points
                        .iter()
                        .enumerate()
                        .map(|(i, &point)| (i, self.project(rect, point).distance(pos)))
                        .filter(|(_, distance)| *distance <= 11.)
                        .min_by(|a, b| a.1.total_cmp(&b.1));
                    if let Some((index, _)) = nearest {
                        *selected = index;
                        self.drag = Some((index, pos, points[index]));
                    }
                }
                Event::PointerMoved(pos)
                | Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: false,
                    ..
                } => {
                    if let Some((i, origin, base)) = self.drag
                        && let Some(p) = points.get_mut(i)
                    {
                        let delta = (rect.shrink(6.).clamp(pos) - origin)
                            * (2. * self.radius / rect.width());
                        let [x, y] = self.axes;
                        for (axis, d) in [(x, delta.x), (y, -delta.y)] {
                            let mut value = base[axis] + d;
                            if input.modifiers.shift && pos != origin {
                                value = (value / grid).round() * grid;
                            }
                            p[axis] = value.clamp(-1e6, 1e6);
                        }
                    }
                    if matches!(event, Event::PointerButton { .. }) {
                        self.drag = None;
                    }
                }
                Event::PointerGone | Event::WindowFocused(false) => self.drag = None,
                _ => {}
            }
        }
    }

    pub(super) fn draw(
        &mut self,
        ui: &mut Ui,
        rect: Rect,
        sweep: &mut Sweep,
        selected: &mut usize,
    ) {
        let p = ui.painter_at(rect);
        p.rect_filled(rect, 5., INK);
        let decade = 10f32.powf((self.radius / 5.).log10().floor());
        let ratio = self.radius / decade;
        let grid = decade
            * if ratio < 10. {
                1.
            } else if ratio < 25. {
                2.
            } else {
                5.
            };
        let offset = (self.center / grid).round() * grid;
        for i in -14..=14 {
            let pos = self.project(rect, offset + Vec3::splat(i as f32 * grid));
            let stroke = Stroke::new(1., Color32::from_rgb(46, 52, 61));
            p.vline(pos.x, rect.y_range(), stroke);
            p.hline(rect.x_range(), pos.y, stroke);
        }
        let points = &mut sweep.points;
        let clip = rect.intersect(ui.clip_rect());
        ui.input(|i| self.input(rect, clip, points, selected, grid, i));
        if self.last != *points || self.closed != sweep.closed {
            self.last.clone_from(points);
            self.closed = sweep.closed;
            self.line.clear();
            if let Ok(curve) = Curve::new(points, self.closed) {
                let count = (points.len() * 12).max(96);
                self.line
                    .extend((0..=count).map(|i| curve.sample(i as f32 / count as f32).0));
            }
        }
        if !self.line.is_empty() {
            p.line(
                self.line.iter().map(|&pt| self.project(rect, pt)).collect(),
                (2., Color32::from_rgb(99, 208, 230)),
            );
        }
        let hover = ui.input(|i| i.pointer.hover_pos());
        for (i, &point) in points.iter().enumerate() {
            let pos = self.project(rect, point);
            if hover.is_some_and(|cursor| clip.contains(cursor) && pos.distance(cursor) <= 11.) {
                ui.ctx().set_cursor_icon(CursorIcon::Grab);
            }
            let color = if *selected == i { GOLD } else { Color32::WHITE };
            p.circle(pos, 4., color, (1., INK));
            if *selected == i {
                p.circle_stroke(pos, 8., (1.5, GOLD));
            }
            if *selected == i || points.len() <= 10 {
                p.text(
                    pos + vec2(7., -5.),
                    Align2::LEFT_BOTTOM,
                    i + 1,
                    FontId::monospace(12.),
                    color,
                );
            }
        }
        p.text(
            rect.left_bottom() + vec2(8., -6.),
            Align2::LEFT_BOTTOM,
            format!("Grid {grid}"),
            FontId::monospace(11.),
            MUTED,
        );
    }
}
