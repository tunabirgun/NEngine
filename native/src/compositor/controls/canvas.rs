//! Only connections belong to the document. View transforms, box positions
//! and the unfinished end of a wire live in the inspector's temporary state.
use super::*;
use egui::epaint::CubicBezierShape;
use egui::{
    Align2, Color32, FontId, Painter, PointerButton, Pos2, Rect, Sense, StrokeKind, Vec2, vec2,
};

#[cfg(test)]
mod tests;

const BOX: Vec2 = vec2(155., 68.);
const INK: Color32 = Color32::from_rgb(22, 26, 32);
const SKY: Color32 = Color32::from_rgb(106, 207, 239);
const GOLD: Color32 = Color32::from_rgb(255, 192, 101);
const MINT: Color32 = Color32::from_rgb(109, 220, 175);
const MUTED: Color32 = Color32::from_rgb(148, 166, 184);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Socket {
    Out(usize),
    In(usize, usize),
}
#[derive(Clone, Copy)]
enum Drag {
    Wire(Socket),
    Move(usize, Vec2),
    Pan(Vec2),
}

#[derive(Clone, Default)]
pub(super) struct Canvas {
    pub(super) open: bool,
    names: Vec<&'static str>,
    positions: Vec<Vec2>,
    zoom: f32,
    pan: Vec2,
    fit: bool,
    pending: Option<Socket>,
    drag: Option<Drag>,
}

impl Canvas {
    pub(super) fn toolbar(&mut self, ui: &mut Ui) {
        if ui
            .button("Arrange")
            .on_hover_text("Lay out all nodes by input depth")
            .clicked()
        {
            self.positions.clear();
        }
        if ui.button("Fit").clicked() {
            self.fit = true;
        }
        if ui.button("−").on_hover_text("Zoom out").clicked() {
            self.zoom_by(0.8);
        }
        if ui.button("+").on_hover_text("Zoom in").clicked() {
            self.zoom_by(1.25);
        }
    }

    fn zoom_by(&mut self, factor: f32) {
        let old = self.zoom.max(0.01);
        self.zoom = (old * factor).clamp(0.09, 2.);
        self.pan *= self.zoom / old;
    }

    fn arrange(&mut self, c: &Composite) {
        let g = c.graph.as_ref().unwrap();
        let n = g.inputs.len();
        let mut columns = vec![0; n + 2];
        // The serialized order may differ from the execution order, including
        // disconnected nodes that are still editable.
        for _ in 0..n {
            for (i, &[a, b]) in g.inputs.iter().enumerate() {
                columns[i + 1] = 1 + columns[a].max(columns[b]);
            }
        }
        columns[n + 1] = 1 + columns.iter().max().unwrap();
        self.positions = columns
            .iter()
            .enumerate()
            .map(|(i, &col)| {
                let row = columns[..i].iter().filter(|&&x| x == col).count();
                let count = columns.iter().filter(|&&x| x == col).count();
                vec2(
                    207. * col as f32,
                    103. * (row as f32 - 0.5 * (count - 1) as f32),
                )
            })
            .collect();
        self.fit = true;
        self.pending = None;
        self.drag = None;
    }

    fn prepare(&mut self, c: &Composite, rect: Rect) {
        let names: Vec<_> = c.layers.iter().map(|l| l.effect.name()).collect();
        if self.positions.is_empty() || self.names != names {
            self.names = names;
            self.arrange(c);
        }
        if self.fit {
            let mut bounds = Rect::NOTHING;
            for &p in &self.positions {
                bounds = bounds.union(Rect::from_min_size(p.to_pos2(), BOX));
            }
            self.zoom = ((rect.size() - Vec2::splat(36.)) / bounds.size())
                .min_elem()
                .clamp(0.09, 1.16);
            self.pan = -bounds.center().to_vec2() * self.zoom;
            self.fit = false;
        }
    }

    fn card(&self, rect: Rect, id: usize) -> Rect {
        Rect::from_min_size(
            rect.center() + self.pan + self.positions[id] * self.zoom,
            BOX * self.zoom,
        )
    }

    fn pin(&self, rect: Rect, c: &Composite, s: Socket) -> Pos2 {
        match s {
            Socket::Out(id) => self.card(rect, id).right_center(),
            Socket::In(id, port) => {
                let r = self.card(rect, id);
                if c.mix(id) {
                    r.left_top() + vec2(0., if port == 0 { 27. } else { 54. }) * self.zoom
                } else {
                    r.left_center()
                }
            }
        }
    }

    fn sockets(&self, c: &Composite, id: usize) -> impl Iterator<Item = Socket> + use<> {
        [
            (id > 0).then_some(Socket::In(id, 0)),
            c.mix(id).then_some(Socket::In(id, 1)),
            (id <= c.layers.len()).then_some(Socket::Out(id)),
        ]
        .into_iter()
        .flatten()
    }

    fn hit(&self, c: &Composite, rect: Rect, pos: Pos2) -> Option<Socket> {
        let radius = (13. * self.zoom).clamp(6., 16.);
        (0..self.positions.len())
            .rev()
            .flat_map(|id| self.sockets(c, id))
            .map(|s| (s, self.pin(rect, c, s).distance(pos)))
            .filter(|(_, d)| *d <= radius)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(s, _)| s)
    }

    fn connect(&mut self, c: &mut Composite, socket: Socket, error: &mut Option<String>) -> bool {
        match (self.pending.take(), socket) {
            (Some(Socket::Out(source)), Socket::In(dest, port))
            | (Some(Socket::In(dest, port)), Socket::Out(source)) => {
                c.route(dest, port, source, error)
            }
            (previous, _) => {
                self.pending = (previous != Some(socket)).then_some(socket);
                false
            }
        }
    }

    pub(super) fn draw(
        &mut self,
        ui: &mut Ui,
        c: &mut Composite,
        selected: &mut usize,
        error: &mut Option<String>,
    ) -> bool {
        let (rect, response) = ui.allocate_exact_size(ui.available_size(), Sense::click_and_drag());
        self.prepare(c, rect);
        let mut changed = false;
        let card_at = |at: Pos2, board: &Self| {
            (0..board.positions.len())
                .rev()
                .find(|&i| board.card(rect, i).contains(at))
        };
        if response.secondary_clicked() {
            self.pending = None;
        }
        if response.clicked()
            && let Some(pos) = response.interact_pointer_pos()
        {
            if let Some(socket) = self.hit(c, rect, pos) {
                changed |= self.connect(c, socket, error);
            } else {
                self.pending = None;
                if let Some(id) = card_at(pos, self)
                    && (1..=c.layers.len()).contains(&id)
                {
                    *selected = id - 1;
                }
            }
        }
        if response.drag_started_by(PointerButton::Primary)
            && let Some(origin) = ui.input(|i| i.pointer.press_origin())
        {
            self.pending = None;
            self.drag = Some(if let Some(pin) = self.hit(c, rect, origin) {
                Drag::Wire(pin)
            } else if let Some(id) = card_at(origin, self) {
                if (1..=c.layers.len()).contains(&id) {
                    *selected = id - 1;
                }
                Drag::Move(id, self.positions[id])
            } else {
                Drag::Pan(self.pan)
            });
        }
        if response.dragged()
            && let Some(drag) = self.drag
        {
            let delta = ui.input(|i| {
                i.pointer
                    .interact_pos()
                    .zip(i.pointer.press_origin())
                    .map_or(Vec2::ZERO, |(p, o)| p - o)
            });
            match drag {
                Drag::Pan(start) => self.pan = start + delta,
                Drag::Move(id, start) => self.positions[id] = start + delta / self.zoom,
                Drag::Wire(_) => {}
            }
        }
        if response.drag_stopped()
            && let Some(Drag::Wire(start)) = self.drag.take()
            && let Some(pos) = response
                .interact_pointer_pos()
                .filter(|p| rect.contains(*p))
            && let Some(end) = self.hit(c, rect, pos)
        {
            self.pending = Some(start);
            changed |= self.connect(c, end, error);
        }
        if !response.dragged() {
            self.drag = None;
        }
        let hover = response.hover_pos();
        if hover.is_some_and(|pos| self.hit(c, rect, pos).is_some()) {
            ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
        }
        self.paint(&ui.painter_at(rect), rect, c, *selected, hover);
        changed
    }

    fn paint(&self, p: &Painter, rect: Rect, c: &Composite, selected: usize, hover: Option<Pos2>) {
        p.rect_filled(rect, 4., INK);
        let step = (30. * self.zoom).max(16.);
        let origin = rect.center() + self.pan - rect.min;
        let mut x = origin.x.rem_euclid(step);
        while x < rect.width() {
            let mut y = origin.y.rem_euclid(step);
            while y < rect.height() {
                p.circle_filled(rect.min + vec2(x, y), 1., Color32::from_gray(53));
                y += step;
            }
            x += step;
        }
        let g = c.graph.as_ref().unwrap();
        let route = g.order().unwrap_or_default();
        let pin = |s| self.pin(rect, c, s);
        let last = c.layers.len() + 1;
        for (i, &[a, b]) in g.inputs.iter().enumerate() {
            let id = i + 1;
            for (port, source) in [a, b].into_iter().enumerate() {
                if port == 1 && !c.mix(id) {
                    continue;
                }
                let color = if !route.contains(&id) {
                    Color32::from_gray(85)
                } else if port == 0 {
                    SKY
                } else {
                    MINT
                };
                wire(
                    p,
                    pin(Socket::Out(source)),
                    pin(Socket::In(id, port)),
                    color,
                );
            }
        }
        wire(
            p,
            pin(Socket::Out(g.output)),
            pin(Socket::In(last, 0)),
            GOLD,
        );
        let current = if let Some(Drag::Wire(s)) = self.drag {
            Some(s)
        } else {
            self.pending
        };
        let hovered = hover.and_then(|pos| self.hit(c, rect, pos));
        for id in 0..=last {
            let r = self.card(rect, id);
            if !rect.intersects(r.expand(10.)) {
                continue;
            }
            let active = id == selected + 1 && id < last;
            let linked = id == 0 || id == last || route.contains(&id);
            let color = if active {
                GOLD
            } else if linked {
                SKY
            } else {
                MUTED
            };
            let fill = if active {
                Color32::from_rgb(69, 53, 38)
            } else {
                Color32::from_rgb(42, 51, 63)
            };
            p.rect(
                r,
                6.,
                fill,
                (if active { 2. } else { 1. }, color),
                StrokeKind::Inside,
            );
            let title = if id == last {
                "Output".into()
            } else {
                c.node_name(id)
            };
            let subtitle = if id == 0 {
                "Original".into()
            } else if id == last {
                "Final image".into()
            } else {
                let l = &c.layers[id - 1];
                if !linked {
                    "Unconnected".into()
                } else if !l.active() {
                    "Bypassed".into()
                } else {
                    format!("{:?}  {:.0}%", l.blend, l.opacity * 100.)
                }
            };
            if self.zoom < 0.45 {
                let short = if id == 0 {
                    "In".into()
                } else if id == last {
                    "Out".into()
                } else {
                    id.to_string()
                };
                p.text(
                    r.center(),
                    Align2::CENTER_CENTER,
                    short,
                    FontId::proportional((36. * self.zoom).clamp(6., 12.)),
                    color,
                );
            } else {
                let label = |text: String, y: f32, size: f32, tint: Color32| {
                    p.text(
                        r.center() + vec2(0., y * self.zoom),
                        Align2::CENTER_CENTER,
                        text,
                        FontId::proportional(size * self.zoom),
                        tint,
                    );
                };
                label(
                    title,
                    -12.,
                    13.,
                    if linked { Color32::WHITE } else { MUTED },
                );
                label(subtitle, 12., 11.5, color);
            }
            for s in self.sockets(c, id) {
                let tint = if current == Some(s) || hovered == Some(s) {
                    Color32::WHITE
                } else if matches!(s, Socket::In(_, 1)) {
                    MINT
                } else if id == last {
                    GOLD
                } else {
                    SKY
                };
                p.circle(pin(s), (5.5 * self.zoom).max(2.), tint, (1.5, INK));
                if let Socket::In(_, port) = s
                    && c.mix(id)
                    && self.zoom > 0.55
                {
                    p.text(
                        pin(s) + vec2(14. * self.zoom, 0.),
                        Align2::CENTER_CENTER,
                        if port == 0 { "A" } else { "B" },
                        FontId::proportional(11. * self.zoom),
                        tint,
                    );
                }
            }
        }
        if let (Some(s), Some(pos)) = (current, hover) {
            match s {
                Socket::Out(_) => wire(p, pin(s), pos, GOLD),
                Socket::In(_, _) => wire(p, pos, pin(s), GOLD),
            }
        }
    }
}

fn wire(p: &Painter, a: Pos2, b: Pos2, color: Color32) {
    let bend = vec2(((a.x - b.x).abs() * 0.48).clamp(16., 125.), 0.);
    p.add(CubicBezierShape::from_points_stroke(
        [a, a + bend, b - bend, b],
        false,
        Color32::TRANSPARENT,
        (2., color),
    ));
}
