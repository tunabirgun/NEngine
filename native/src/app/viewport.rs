use super::*;
use crate::scene::Camera;
use egui::PointerButton::{Middle, Primary, Secondary};

mod brush;
mod refine;
pub(super) use brush::SculptCursor;
pub(super) use refine::Refinement;

#[derive(PartialEq)]
pub(super) struct Draw {
    generation: u64,
    frame: u32,
    camera: Camera,
    size: [u32; 2],
    selected: Option<usize>,
    others: std::sync::Arc<std::collections::BTreeSet<usize>>,
    preview: Option<Transform>,
    grid: bool,
    wire: bool,
    camera_preview: bool,
    samples: u32,
}
fn film_rect(available: Rect, resolution: [u32; 2]) -> Rect {
    let film = vec2(resolution[0] as f32, resolution[1] as f32);
    let scale = (available.width() / film.x).min(available.height() / film.y);
    Rect::from_center_size(available.center(), film * scale)
}
pub(super) fn mouse_ray(r: Rect, p: Pos2) -> glam::Vec2 {
    glam::Vec2::new(
        (p.x - r.center().x) * 2. / r.width(),
        (r.center().y - p.y) * 2. / r.height(),
    )
}
pub(super) fn motion(cam: &Camera, delta: egui::Vec2, height: f32, depth: f32) -> Vec3 {
    let (right, up) = cam.axes();
    (right * delta.x - up * delta.y) * (2. * depth * (cam.fov.to_radians() * 0.5).tan() / height)
}
fn transformed(
    start: Transform,
    cam: &Camera,
    tool: Tool,
    axis: Option<usize>,
    delta: egui::Vec2,
    height: f32,
    snap: bool,
) -> Transform {
    let mut next = start;
    let constrain = |value: f32, step: f32| {
        if snap {
            (value / step).round() * step
        } else {
            value
        }
    };
    let amount = delta.x - delta.y;
    match tool {
        Tool::Move => {
            let depth = (start.position - cam.eye())
                .dot((cam.target - cam.eye()).normalize())
                .max(0.05);
            let mut movement = motion(cam, delta, height, depth);
            if let Some(i) = axis {
                let mut unit = Vec3::ZERO;
                unit[i] = 1.;
                let (right, up) = cam.axes();
                let projected = vec2(unit.dot(right), -unit.dot(up));
                let pixels = if projected.length_sq() < 0.01 {
                    amount
                } else {
                    delta.dot(projected) / projected.length_sq()
                };
                movement = unit * motion(cam, vec2(pixels, 0.), height, depth).dot(right);
            }
            next.position = (start.position + movement.map(|v| constrain(v, 0.1)))
                .clamp(Vec3::splat(-1e6), Vec3::splat(1e6));
        }
        Tool::Rotate => {
            let i = axis.unwrap_or(1);
            next.rotation[i] = (start.rotation[i] + constrain(amount * 0.6, 15.)).clamp(-1e7, 1e7);
        }
        Tool::Scale => {
            let s = constrain((amount * 0.008).exp(), 0.1).max(0.001);
            for i in 0..3 {
                if axis.is_none_or(|a| a == i) {
                    next.scale[i] = (start.scale[i] * s).clamp(0.001, 10000.);
                }
            }
        }
        Tool::Select => (),
    }
    next
}
fn component_transform(
    state: &mut State,
    tool: Tool,
    start: Transform,
    end: Transform,
) -> Result<(), String> {
    use crate::topology::Action;
    let action = match tool {
        Tool::Move => {
            let inverse = state
                .active()
                .ok_or("Select a mesh first")?
                .matrix()
                .inverse();
            Action::Translate(inverse.transform_vector3(end.position - start.position))
        }
        Tool::Scale if end.scale.min_element() == end.scale.max_element() => {
            Action::Scale(end.scale.x)
        }
        Tool::Scale => Action::ScaleAxes(end.scale),
        Tool::Rotate => {
            let r = end.rotation * (std::f32::consts::PI / 180.);
            Action::Rotate(glam::Quat::from_euler(glam::EulerRot::ZYX, r.z, r.y, r.x))
        }
        Tool::Select => return Ok(()),
    };
    state.apply_components(action)
}
impl App {
    fn active_view(&self) -> Camera {
        if self.camera_preview {
            self.ed.state.scene.camera
        } else {
            self.ed.view()
        }
    }
}
impl input::Controls {
    pub(super) fn transform(
        &mut self,
        ed: &mut Editor,
        r: Rect,
        pos: Pos2,
        modifiers: Modifiers,
        cancel: bool,
        confirm: bool,
    ) {
        let Some(g) = self.gesture.take() else { return };
        let (slow, snap) = (modifiers.shift, modifiers.ctrl);
        if cancel
            || ed.state.selected != g.original.selected
            || ed.state.others != g.original.others
        {
            ed.state = g.original;
            ed.generation += 1;
            return;
        }
        let Some(original) = g.original.active() else {
            return;
        };
        let delta = (pos - g.start) * if slow { 0.15 } else { 1. };
        let edit = ed.mode == Mode::Edit;
        let grouped = ed.mode == Mode::Object && !g.original.others.is_empty();
        let start = if edit {
            let Some(center) = g.original.components.center(&original.mesh) else {
                ed.state = g.original;
                ed.generation += 1;
                return;
            };
            Transform {
                position: original.matrix().transform_point3(center),
                ..Default::default()
            }
        } else if grouped {
            Transform {
                position: group::pivot(&g.original),
                ..Default::default()
            }
        } else {
            original.transform
        };
        let t = if g.amount.is_empty() {
            transformed(
                start,
                &ed.view(),
                g.tool,
                g.axis,
                delta,
                r.height(),
                self.snap || snap,
            )
        } else {
            let mut next = start;
            let parsed = g.amount.parse::<f32>().ok().filter(|x| x.is_finite());
            if let Some(value) = parsed {
                match g.tool {
                    Tool::Move => next.position[g.axis.unwrap_or(0)] += value,
                    Tool::Rotate => next.rotation[g.axis.unwrap_or(1)] += value,
                    Tool::Scale => {
                        for i in 0..3 {
                            if g.axis.is_none_or(|a| a == i) {
                                next.scale[i] *= value;
                            }
                        }
                    }
                    Tool::Select => {}
                }
            }
            if parsed.is_none() || !next.valid() {
                ed.state = g.original.clone();
                ed.generation += 1;
                if confirm {
                    ed.status =
                        "Invalid transform. Enter a valid distance, angle or positive scale."
                            .into();
                } else {
                    self.gesture = Some(g);
                }
                return;
            }
            next
        };
        if edit {
            ed.state = g.original.clone();
            ed.generation += 1;
            if t != start {
                let result = component_transform(&mut ed.state, g.tool, start, t).and_then(|_| {
                    if confirm {
                        ed.state.scene.validate()
                    } else {
                        Ok(())
                    }
                });
                match result {
                    Ok(()) if confirm => {
                        ed.status.clear();
                        ed.record(g.original, false);
                        return;
                    }
                    Ok(()) => ed.status.clear(),
                    Err(msg) => {
                        ed.state = g.original.clone();
                        ed.status = msg;
                    }
                }
            }
            if !confirm {
                self.gesture = Some(g);
            }
            return;
        }
        if grouped {
            // The active object's pose can be unchanged even while other
            // objects move (e.g. scaling about an axis through its pivot).
            ed.generation += 1;
            if let Err(e) = group::transform(&mut ed.state, &g.original, g.tool, start, t) {
                ed.state = g.original.clone();
                ed.status = e;
                if !confirm {
                    self.gesture = Some(g);
                }
                return;
            }
            ed.status.clear();
        } else if let Some(o) = ed.state.active_mut() {
            o.transform = t;
        }
        if confirm {
            if t != start {
                ed.record_pose(g.original, false);
                ed.status.clear();
            }
        } else {
            self.gesture = Some(g);
        }
    }
}
impl App {
    fn control_view(&mut self, ui: &Ui, r: Rect, resp: &Response) {
        let (mouse, delta, modifiers, scroll, zoom) = ui.input(|i| {
            (
                i.pointer.interact_pos(),
                i.pointer.delta(),
                i.modifiers,
                i.smooth_scroll_delta().y,
                i.zoom_delta(),
            )
        });
        let pos = mouse.unwrap_or(r.center());
        if self.ordered_input(ui, r) {
            return;
        }
        if (!resp.hovered() || !r.contains(pos)) && !resp.dragged() {
            return;
        }
        let mut cam = self.active_view();
        if scroll != 0. || zoom != 1. {
            self.controls.end_sculpt(&mut self.ed);
            cam.distance = (cam.distance * (-scroll * 0.003).exp() / zoom).clamp(0.05, 4000.);
            self.ed.inspection = Some(cam);
            self.camera_preview = false;
        }
        if resp.dragged_by(Middle)
            || resp.dragged_by(Secondary)
            || (modifiers.alt && resp.dragged_by(Primary))
        {
            self.controls.end_sculpt(&mut self.ed);
            if modifiers.shift {
                cam.target -= motion(&cam, delta, r.height(), cam.distance);
            } else {
                cam.yaw -= delta.x * 0.008;
                cam.pitch = (cam.pitch + delta.y * 0.008).clamp(-1.5706, 1.5706);
            }
            self.ed.inspection = Some(cam);
            self.camera_preview = false;
            return;
        }
        if self.camera_preview {
            return;
        }
        if self.ed.mode == Mode::Paint {
            let events = ui
                .input(|i| crate::paint::stroke_events(&i.events, r, self.paint_target.is_some()));
            for (pos, pressed) in events {
                self.playing = false;
                let hit = self.controls.picker.pick(
                    &self.ed.state.scene,
                    mouse_ray(r, pos),
                    self.aspect,
                    cam,
                    self.ed.local(),
                );
                paint_pointer(
                    &mut self.ed,
                    &mut self.paint,
                    &mut self.paint_target,
                    hit,
                    pressed,
                );
            }
        }
    }
    fn overlay(&mut self, ui: &Ui, r: Rect, resp: &Response) {
        let painter = ui.painter_at(r);
        let cam = self.active_view();
        let vp = cam.view_projection(self.aspect);
        let project = |v: Vec3| {
            let clip = vp * v.extend(1.);
            if clip.w < 0.01 {
                return None;
            }
            Some(r.center() + vec2(clip.x * r.width(), -clip.y * r.height()) * (0.5 / clip.w))
        };
        self.paths
            .draw(&self.ed, self.camera_track, &painter, project);
        if let Some(i) = self.ed.state.selected
            && self.ed.local_visible(i)
        {
            let o = &self.ed.state.scene.objects[i];
            if self.inspector
                && self.tab == Tab::Rig
                && let Some(rig) = &o.rig
            {
                let matrix = o.matrix();
                for (index, (head, tail)) in rig
                    .segments(self.ed.state.scene.frame)
                    .into_iter()
                    .enumerate()
                {
                    if let (Some(a), Some(b)) = (
                        project(matrix.transform_point3(head)),
                        project(matrix.transform_point3(tail)),
                    ) {
                        painter.line_segment([a, b], (5., INK));
                        painter.line_segment([a, b], (2., GOLD));
                        for p in [a, b] {
                            painter.circle(p, 4., INK, (1.5, GOLD));
                        }
                        let mid = a.lerp(b, 0.5);
                        painter.circle_filled(mid, 9., INK);
                        painter.text(
                            mid,
                            Align2::CENTER_CENTER,
                            index + 1,
                            FontId::proportional(12.),
                            GOLD,
                        );
                    }
                }
            }
            if self.ed.mode == Mode::Edit {
                let model = o.matrix();
                self.draw_components(&painter, |p| project(model.transform_point3(p)));
            }
            if self.inspector
                && self.tab == Tab::Physics
                && let Some(cloth) = &o.cloth
            {
                let model = o.matrix();
                for &index in cloth.pins.iter() {
                    if let Some(&vertex) = o.mesh.positions.get(index as usize)
                        && let Some(at) = project(model.transform_point3(vertex))
                        && r.contains(at)
                    {
                        painter.circle(at, 3.5, Color32::from_rgb(100, 224, 198), (1.3, INK));
                    }
                }
            }
            if self.ed.mode == Mode::Sculpt {
                let model = o.matrix();
                for (p, amount) in self.ed.state.mask_points() {
                    if let Some(at) = project(model.transform_point3(p))
                        && r.contains(at)
                    {
                        painter.circle_filled(
                            at,
                            3.,
                            Color32::from_rgba_unmultiplied(82, 36, 138, (195. * amount) as u8),
                        );
                    }
                }
            }
            let label = if let Some(g) = &self.controls.gesture {
                format!(
                    "{:?}  {}  {}    {}",
                    g.tool,
                    g.axis.map_or(
                        match g.tool {
                            Tool::Move if !g.amount.is_empty() => "X",
                            Tool::Rotate => "Y",
                            Tool::Scale => "Uniform",
                            _ => "Free",
                        },
                        |a| ["X", "Y", "Z"][a]
                    ),
                    g.amount,
                    o.name
                )
            } else {
                format!("Perspective    /    {}", o.name)
            };
            let label = if self.ed.mode == Mode::Object && !self.ed.state.others.is_empty() {
                format!(
                    "{} selected    /    {}",
                    self.ed.state.others.len() + 1,
                    label
                )
            } else {
                label
            };
            let text = label
                .chars()
                .take(((r.width() - 110.).max(10.) / 8.) as usize)
                .collect::<String>();
            let anchor = r.min + vec2(14., 16.);
            painter.text(
                anchor + vec2(1., 1.),
                Align2::LEFT_TOP,
                &text,
                FontId::proportional(14.),
                Color32::BLACK,
            );
            painter.text(
                anchor,
                Align2::LEFT_TOP,
                text,
                FontId::proportional(14.),
                Color32::WHITE,
            );
        }
        self.controls.sculpt_cursor.draw(
            &mut self.controls.picker,
            &self.ed,
            cam,
            r,
            resp,
            &painter,
        );
        if let Some(gizmo) = self.gizmo(r) {
            let axis = self
                .controls
                .gesture
                .as_ref()
                .and_then(|g| g.axis)
                .or_else(|| resp.hover_pos().and_then(|p| gizmo.pick(p)));
            gizmo.draw(&painter, axis);
        }
        self.controls.draw_box(&painter, r);
        let center = pos2(r.right() - 52., r.top() + 52.);
        let (right, up) = cam.axes();
        for (a, name, c) in [
            (Vec3::X, "X", Color32::from_rgb(248, 122, 113)),
            (Vec3::Y, "Y", Color32::from_rgb(150, 222, 129)),
            (Vec3::Z, "Z", Color32::from_rgb(117, 186, 255)),
        ] {
            let d = vec2(a.dot(right), -a.dot(up)) * 31.;
            let end = center + d;
            painter.line_segment([center, end], Stroke::new(2., c));
            painter.circle_filled(end, 9., c);
            painter.text(
                end,
                Align2::CENTER_CENTER,
                name,
                FontId::proportional(12.),
                INK,
            );
        }
    }
    fn view_available(&self) -> bool {
        self.pending.is_none()
            && self.baking.is_none()
            && self.loading.is_none()
            && !self.help
            && !self.add_menu
            && !self.separate_menu
            && self.sweep.is_none()
            && self.profile.is_none()
            && self.flight.is_none()
            && self.motion_array.is_none()
            && self.boolean.is_none()
            && self.typesetter.is_none()
            && !self.library.open
    }
    pub(super) fn viewport(&mut self, ui: &mut Ui) {
        let (full, resp) = ui.allocate_exact_size(ui.available_size(), Sense::click_and_drag());
        let framing = |camera| {
            if camera {
                film_rect(full, self.resolution)
            } else {
                full
            }
        };
        let rect = framing(self.camera_preview);
        if rect.width() < 2. || rect.height() < 2. {
            self.last_draw = None;
            self.refinement.reset();
            return;
        }
        self.aspect = rect.aspect_ratio();
        self.sync_local_view();
        if self.view_available() {
            self.control_view(ui, rect, &resp);
            self.sync_local_view();
        }
        // A shortcut or orbit can switch views during input processing.
        let rect = if self.camera_preview {
            ui.painter().rect_filled(full, 0., INK);
            film_rect(full, self.resolution)
        } else {
            full
        };
        self.aspect = rect.aspect_ratio();
        let ctx = ui.ctx();
        let blocked = self.camera_preview
            && (!self.view_available()
                || self.playing
                || self.cuts_open
                || self.player.is_some()
                || self.panorama.is_some()
                || self.sequence.is_some()
                || self.tracing.busy()
                || self.review.is_some()
                || self.controls.gesture.is_some()
                || self.controls.marquee.is_some()
                || self.controls.sculpt_drag.is_some()
                || self.drag_key.is_some()
                || self.paint_target.is_some()
                || ctx.dragged_id().is_some()
                || ctx.text_edit_focused()
                || Popup::is_any_open(ctx)
                || !ui.is_enabled()
                || ctx.input(|i| i.pointer.any_down()));
        let activity = self.camera_preview
            && ctx.input(|i| {
                i.pointer.any_released()
                    || i.smooth_scroll_delta() != Vec2::ZERO
                    || i.zoom_delta() != 1.
                    || i.events.iter().any(|e| matches!(e, Event::Key { .. }))
            });
        if blocked && activity {
            // Modal dismissal and final drag cleanup happen after the viewport.
            ctx.request_repaint();
        }
        let factor = ui
            .ctx()
            .pixels_per_point()
            .min(1.5)
            .min(2560. / rect.width())
            .min(1600. / rect.height());
        let width = (rect.width() * factor).round().max(1.) as u32;
        let height = (rect.height() * factor).round().max(1.) as u32;
        let gpu = &self.gpu;
        self.renderer.selected = if self.camera_preview || self.ed.mode == Mode::Paint {
            None
        } else {
            self.ed.state.selected
        };
        if !self.camera_preview && self.ed.mode == Mode::Object {
            self.renderer.others.clone_from(&self.ed.state.others);
        } else if !self.renderer.others.is_empty() {
            self.renderer.others = Default::default();
        }
        self.renderer.wireframe =
            !self.camera_preview && (self.controls.wire || self.ed.mode == Mode::Edit);
        let scene = &self.ed.state.scene;
        let draw = Draw {
            generation: self.ed.generation,
            frame: scene.frame,
            camera: self.active_view(),
            size: [width, height],
            selected: self.renderer.selected,
            others: self.renderer.others.clone(),
            preview: self.ed.state.active().map(|o| o.transform),
            grid: !self.camera_preview && scene.grid,
            wire: self.renderer.wireframe,
            camera_preview: self.camera_preview,
            samples: self
                .refinement
                .target(self.camera_preview, scene.export_samples),
        };
        let cached = self.texture.is_some() && self.last_draw.as_ref() == Some(&draw);
        let plan = self.refinement.plan(
            Instant::now(),
            ctx.cumulative_frame_nr(),
            draw.samples,
            cached,
            blocked,
            activity,
        );
        if let Some(delay) = plan.wake {
            ctx.request_repaint_after(delay);
        }
        let tex = if plan.draft {
            let (scene, members) = self.ed.draft(self.camera_preview);
            let grid = std::mem::replace(&mut scene.grid, draw.grid);
            let original_camera = std::mem::replace(&mut scene.camera, draw.camera);
            let output =
                self.renderer
                    .draft(&gpu.device, &gpu.queue, scene, [width, height], members);
            scene.grid = grid;
            scene.camera = original_camera;
            self.last_draw = Some(draw);
            output
        } else {
            let previous = &self.texture.as_ref().unwrap().0;
            if let Some(index) = plan.sample {
                let scene = &mut self.ed.state.scene;
                let grid = std::mem::replace(&mut scene.grid, false);
                let transparent = std::mem::replace(&mut scene.transparent_background, false);
                let output =
                    self.renderer
                        .preview_sample(&gpu.device, &gpu.queue, scene, draw.size, index);
                scene.transparent_background = transparent;
                scene.grid = grid;
                // The header is laid out first. Refresh it once on completion
                // or failure without submitting another GPU draw.
                ctx.request_repaint();
                self.refinement
                    .finish(index, draw.samples, output)
                    .unwrap_or_else(|| previous.clone())
            } else {
                previous.clone()
            }
        };
        let id = if let Some((old, id)) = &self.texture {
            if *old != tex {
                gpu.renderer.write().update_egui_texture_from_wgpu_texture(
                    &gpu.device,
                    &tex.create_view(&Default::default()),
                    wgpu::FilterMode::Linear,
                    *id,
                );
            }
            *id
        } else {
            gpu.renderer.write().register_native_texture(
                &gpu.device,
                &tex.create_view(&Default::default()),
                wgpu::FilterMode::Linear,
            )
        };
        self.texture = Some((tex, id));
        ui.painter().image(
            id,
            rect,
            Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
            Color32::WHITE,
        );
        if !self.camera_preview {
            self.overlay(ui, rect, &resp);
        }
    }
}
fn paint_pointer(
    ed: &mut Editor,
    paint: &mut crate::paint::Painter,
    target: &mut Option<usize>,
    hit: Option<crate::scene::Hit>,
    press: bool,
) {
    if press {
        paint.end_stroke();
        let picked = hit.as_ref().map(|h| h.index);
        *target = picked.filter(|_| picked == ed.state.selected);
        if picked.is_some() && picked != ed.state.selected {
            ed.state.select(picked);
        }
    }
    if let Some(hit) = hit
        && *target == Some(hit.index)
        && *target == ed.state.selected
    {
        ed.paint(paint, hit, true);
    } else {
        paint.end_stroke();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn click_on_another_mesh_only_selects_and_release_does_not_repaint() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Plane", Mesh::plane(), false);
        let mut map = crate::texture::Texture {
            finish: None,
            width: 128,
            height: 128,
            uv: vec![],
            rgba: vec![255; 128 * 128 * 4],
        };
        map.project(&ed.state.active().unwrap().mesh, 0, 2);
        ed.state.active_mut().unwrap().texture = Some(std::sync::Arc::new(map));
        ed.state.select(None);
        ed.mark_saved();
        let mut target = None;
        let mut paint = crate::paint::Painter::default();
        let hit = || {
            Some(crate::scene::Hit {
                index: 0,
                face: 0,
                point: Vec3::ZERO,
                normal: Vec3::Y,
                distance: 1.,
            })
        };
        for press in [true, false] {
            paint_pointer(&mut ed, &mut paint, &mut target, hit(), press);
        }
        assert_eq!(ed.state.selected, Some(0));
        assert!(!ed.dirty());
        paint_pointer(&mut ed, &mut paint, &mut target, hit(), true);
        assert!(ed.dirty());
        let generation = ed.generation;
        paint_pointer(&mut ed, &mut paint, &mut target, hit(), false);
        assert_eq!(ed.generation, generation);
        ed.undo();
        assert!(!ed.dirty());
    }
    #[test]
    fn camera_preserves_export_aspect() {
        let full = Rect::from_min_size(pos2(10., 8.), vec2(1100., 610.));
        for size in [[640, 400], [1080, 1920], [2048, 2048]] {
            let r = film_rect(full, size);
            assert!((r.aspect_ratio() - size[0] as f32 / size[1] as f32).abs() < 1e-5);
            assert!(r.center().distance(full.center()) < 0.001);
            assert!(full.expand(0.001).contains_rect(r));
        }
    }
    #[test]
    fn constrained_component_move_respects_world_space_and_undo() {
        let mut ed = Editor::new(Scene::empty());
        ed.add("Plate", Mesh::plane(), false);
        let o = ed.state.active_mut().unwrap();
        o.transform.rotation = Vec3::Z * 90.;
        o.transform.scale = Vec3::new(2., 3., 1.);
        let model = o.matrix();
        let v = o.mesh.triangles[0][0] as usize;
        let p = o.mesh.positions[v];
        ed.state.components.set_mode(crate::topology::Mode::Vertex);
        ed.state.select_component(0, p, false);
        let before = ed.state.clone();
        let start = Transform {
            position: model.transform_point3(p),
            ..Default::default()
        };
        let end = Transform {
            position: start.position + Vec3::Y,
            ..start
        };
        component_transform(&mut ed.state, Tool::Move, start, end).unwrap();
        let moved = ed.state.active().unwrap();
        assert_eq!(moved.matrix(), model);
        assert!(
            model
                .transform_point3(moved.mesh.positions[v])
                .distance(end.position)
                < 1e-5
        );
        ed.record(before, false);
        ed.undo();
        assert_eq!(ed.state.active().unwrap().mesh.positions[v], p);
        assert_eq!(ed.state.components.len(), 1);
        ed.redo();
        assert_ne!(ed.state.active().unwrap().mesh.positions[v], p);
    }
    #[test]
    fn transform_constraints() {
        let cam = Scene::default().camera;
        let initial = Transform::default();
        let change =
            |tool, axis| transformed(initial, &cam, tool, axis, vec2(50., -20.), 600., true);
        let p = change(Tool::Move, Some(0)).position;
        assert!(p.x > 0. && p.y == 0. && p.z == 0.);
        assert_eq!(change(Tool::Rotate, Some(2)).rotation, Vec3::Z * 45.);
        assert!(change(Tool::Scale, None).scale.min_element() > 1.);
    }
}
