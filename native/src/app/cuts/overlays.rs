//! Output-frame overlays. Selection and scrubbing do not create document edits.
use super::*;
use crate::cut::{Blend, Chroma, Layer, MAX_LAYERS, Pose};

fn end(layer: &Layer, fps: u32) -> u32 {
    layer
        .settings
        .start
        .saturating_add(layer.frames(fps).saturating_sub(1))
}

fn percent(ui: &mut Ui, name: &str, value: &mut f32, lo: f32, hi: f32) {
    let mut pct = *value * 100.;
    if ui
        .add(
            DragValue::new(&mut pct)
                .prefix(name)
                .suffix("%")
                .range(lo..=hi)
                .speed(0.25),
        )
        .changed()
    {
        *value = pct / 100.;
    }
}

fn pose(ui: &mut Ui, label: &str, pose: &mut Pose, frame: u32, jump: &mut Option<u32>) {
    ui.horizontal(|ui| {
        ui.strong(label);
        if ui
            .button("Show")
            .on_hover_text(format!("Go to frame {frame}"))
            .clicked()
        {
            *jump = Some(frame);
        }
        if ui.button("Reset").clicked() {
            *pose = Pose::default();
        }
    });
    ui.horizontal_wrapped(|ui| {
        percent(ui, "X ", &mut pose.x, -400., 400.);
        percent(ui, "Y ", &mut pose.y, -400., 400.);
    });
    ui.horizontal_wrapped(|ui| {
        percent(ui, "Scale ", &mut pose.scale, 1., 800.);
        ui.add(
            DragValue::new(&mut pose.angle)
                .range(-3600.0..=3600.)
                .prefix("Turn ")
                .suffix("°"),
        )
        .on_hover_text("Positive angles rotate clockwise");
    });
    percent(ui, "Opacity ", &mut pose.opacity, 0., 100.);
}

fn chroma(ui: &mut Ui, key: &mut Option<Chroma>) {
    let mut enabled = key.is_some();
    if ui.checkbox(&mut enabled, "Chroma key").changed() {
        *key = enabled.then(Chroma::default);
    }
    if let Some(c) = key {
        ui.horizontal_wrapped(|ui| {
            if ui.button("Green").clicked() {
                c.color = [0., 1., 0.];
            }
            if ui.button("Blue").clicked() {
                c.color = [0., 0., 1.];
            }
            let mut rgb = c.color.map(|f| (255. * f).round() as u8);
            if ui
                .color_edit_button_srgb(&mut rgb)
                .on_hover_text("Pick the screen color")
                .changed()
            {
                c.color = rgb.map(|v| v as f32 / 255.);
            }
        });
        ui.spacing_mut().slider_width = 103.;
        ui.add(Slider::new(&mut c.tolerance, 0.0..=1.).text("Tolerance"));
        ui.add(Slider::new(&mut c.softness, 0.001..=1.).text("Softness"));
        ui.add(Slider::new(&mut c.spill, 0.0..=1.).text("Spill removal"));
    }
}

fn controls(
    ui: &mut Ui,
    layer: &mut Layer,
    fps: u32,
    total: u32,
    frame: u32,
    jump: &mut Option<u32>,
) -> bool {
    let s = &mut layer.settings;
    ui.strong("Output timing");
    ui.horizontal_wrapped(|ui| {
        ui.add(
            DragValue::new(&mut s.start)
                .range(1..=100_000)
                .prefix("Start "),
        );
        if ui
            .button("Start here")
            .on_hover_text("Place at the playhead")
            .clicked()
        {
            s.start = frame;
        }
    });
    ui.horizontal_wrapped(|ui| {
        ui.add(
            DragValue::new(&mut s.duration)
                .range(0..=100_000)
                .prefix("Duration ")
                .suffix(" f"),
        )
        .on_hover_text("Zero follows source timing. Longer durations hold the final pose.");
        if ui
            .button("Auto")
            .on_hover_text("Match source duration")
            .clicked()
        {
            s.duration = 0;
        }
        if ui
            .add_enabled(s.start <= total, Button::new("To end"))
            .clicked()
        {
            s.duration = total + 1 - s.start;
        }
    });
    let finish = end(layer, fps);
    let s = &mut layer.settings;
    if s.start > total {
        ui.colored_label(GOLD, "Outside the sequence. Move the start into a shot.");
    } else {
        let label = format!("Frames {}–{}", s.start, finish);
        if finish > total {
            ui.colored_label(GOLD, format!("{label} · Clipped at {total}"));
        } else {
            let suffix = if s.duration == 0 { " · Auto" } else { "" };
            ui.weak(format!("{label}{suffix}"));
        }
    }
    ui.horizontal_wrapped(|ui| {
        ui.add(
            DragValue::new(&mut s.fade_in)
                .range(0..=100_000)
                .prefix("Fade in ")
                .suffix(" f"),
        );
        ui.add(
            DragValue::new(&mut s.fade_out)
                .range(0..=100_000)
                .prefix("Out ")
                .suffix(" f"),
        );
    });
    ui.separator();
    ui.strong("Source");
    let trim = panels::source_controls(ui, &mut layer.clip);
    if !layer.clip.is_movie() {
        ui.checkbox(&mut s.transparent, "Transparent world")
            .on_hover_text("Hide the native scene background for this overlay");
    }
    ui.separator();
    ui.strong("Blend");
    ui.horizontal_wrapped(|ui| {
        for (blend, name) in [
            (Blend::Normal, "Normal"),
            (Blend::Add, "Add"),
            (Blend::Screen, "Screen"),
            (Blend::Multiply, "Multiply"),
        ] {
            ui.selectable_value(&mut s.blend, blend, name);
        }
    });
    ui.separator();
    pose(ui, "Transform", &mut s.from, s.start, jump);
    ui.weak("Center offset · +X right, +Y down");
    let mut animated = s.to.is_some();
    if ui.checkbox(&mut animated, "Animate to end").changed() {
        s.to = animated.then_some(s.from);
    }
    if let Some(to) = &mut s.to {
        ui.checkbox(&mut s.ease, "Ease in and out");
        ui.push_id("end-pose", |ui| pose(ui, "End transform", to, finish, jump));
    }
    ui.separator();
    chroma(ui, &mut s.key);
    if let Some(first) = trim {
        *jump = Some(if first {
            layer.settings.start
        } else {
            end(layer, fps)
        });
    }
    trim.is_some()
}

impl Cuts {
    pub(super) fn layer_inspector(
        &mut self,
        ui: &mut Ui,
        status: &mut String,
        action: &mut Option<Action>,
    ) {
        if self.current.cut.clips.is_empty() {
            ui.label("Add a shot first. Shots set the length of the sequence.");
            return;
        }
        let count = self.current.cut.layers.len();
        ui.horizontal(|ui| {
            if ui
                .add_enabled(count < MAX_LAYERS, Button::new("Add current scene"))
                .on_hover_text("Embed the open 3D scene as an overlay at the playhead")
                .clicked()
            {
                *action = Some(Action::SnapshotLayer);
            }
            if ui
                .add_enabled(count < MAX_LAYERS, Button::new("Add file…"))
                .on_hover_text(
                    "Overlay a .noetic scene or a NoeticEngine lossless MOV at the playhead",
                )
                .clicked()
            {
                *action = Some(Action::AddLayer);
            }
        });
        if count == 0 {
            ui.label("Place a scene or movie above your shots. The top layer appears in front.");
            return;
        }
        let mut next = self.current.clone();
        let total = next.len();
        let fps = next.cut.fps;
        let mut selected = next.layer.min(count - 1);
        let mut changed = false;
        let mut jump = None;
        let h = (ui.available_height() * 0.27).clamp(34., 140.);
        ScrollArea::vertical()
            .id_salt("overlay-list")
            .max_height(h)
            .min_scrolled_height(30.)
            .show(ui, |ui| {
                for (i, layer) in next.cut.layers.iter_mut().enumerate().rev() {
                    ui.horizontal(|ui| {
                        changed |= ui.checkbox(&mut layer.settings.enabled, "Show").changed();
                        let first = layer.settings.start;
                        let last = end(layer, fps);
                        let text = format!("{}   {first}–{last}   {}", i + 1, layer.clip.name);
                        let color = if !layer.settings.enabled {
                            MUTED
                        } else if last > total {
                            GOLD
                        } else {
                            Color32::WHITE
                        };
                        let row = ui
                            .add_sized(
                                [ui.available_width(), 25.],
                                Button::selectable(
                                    selected == i,
                                    RichText::new(&text).color(color),
                                )
                                .truncate(),
                            )
                            .on_hover_text(text);
                        if row.clicked() {
                            selected = i;
                            if !(first..=last).contains(&next.frame) {
                                jump = Some(first);
                            }
                        }
                    });
                }
            });
        next.layer = selected;
        let mut reorder = false;
        ui.horizontal_wrapped(|ui| {
            for (name, to) in [
                ("Raise", (selected + 1).min(count - 1)),
                ("Lower", selected.saturating_sub(1)),
            ] {
                if ui.add_enabled(to != selected, Button::new(name)).clicked() {
                    next.cut.layers.swap(selected, to);
                    next.layer = to;
                    reorder = true;
                }
            }
            if ui.button("Remove").clicked() {
                next.cut.layers.remove(selected);
                next.layer = selected.min(count.saturating_sub(2));
                reorder = true;
            }
        });
        if reorder {
            *status = self.commit(next, false).err().unwrap_or_default();
            ui.ctx().request_repaint();
            return;
        }
        ui.separator();
        let layer = &mut next.cut.layers[selected];
        let original = layer.settings.clone();
        ScrollArea::vertical()
            .id_salt(("overlay-settings", selected, Arc::as_ptr(&layer.clip.scene)))
            .show(ui, |ui| {
                changed |= controls(ui, layer, fps, total, next.frame, &mut jump);
            });
        changed |= original != layer.settings;
        if original.start != layer.settings.start {
            jump = Some(layer.settings.start);
        }
        if changed {
            if let Some(frame) = jump {
                next.frame = frame.min(total);
                next.selected = next.index_at(next.frame);
            }
            let drag = ui.input(|i| i.pointer.primary_down() || i.pointer.primary_released());
            *status = self.commit(next, drag).err().unwrap_or_default();
            ui.ctx().request_repaint();
        } else {
            self.current.layer = selected;
            if let Some(frame) = jump {
                self.seek(frame);
            }
        }
    }

    pub(super) fn draw_layers(
        &self,
        painter: &Painter,
        rect: Rect,
        lane: f32,
        x: impl Fn(u32) -> f32,
    ) {
        let total = self.current.len();
        let cut = &self.current.cut;
        let row_font = FontId::proportional((lane - 4.).clamp(9., 12.));
        for (row, (index, layer)) in cut.layers.iter().enumerate().rev().enumerate() {
            let y = rect.top() + 19. + row as f32 * lane;
            let first = layer.settings.start;
            let last = end(layer, cut.fps);
            let left = x(first.min(total + 1)).min(rect.right() - 2.);
            let right = x(last.min(total) + 1).max(left + 2.).min(rect.right());
            let bar = Rect::from_min_max(pos2(left, y), pos2(right, y + lane - 2.));
            let selected = self.overlays && self.current.layer == index;
            let shown = layer.settings.enabled;
            let color = if !shown {
                Color32::from_gray(63)
            } else if selected {
                Color32::from_rgb(34, 123, 109)
            } else {
                Color32::from_rgb(41, 85, 86)
            };
            painter.rect_filled(bar, 2., color);
            if selected {
                painter.rect_stroke(bar, 2., (1., GOLD), StrokeKind::Inside);
            }
            if last > total {
                painter.vline(
                    rect.right() - 1.,
                    bar.y_range(),
                    (2., Color32::from_rgb(248, 137, 94)),
                );
            }
            let label = (index + 1).to_string();
            painter.text(
                pos2(rect.left() - 8., bar.center().y),
                Align2::CENTER_CENTER,
                label,
                row_font.clone(),
                if selected { GOLD } else { MUTED },
            );
            if bar.width() > 28. && lane >= 16. {
                let prefix = if shown { "" } else { "Hidden · " };
                let caption = format!("{prefix}{}", layer.clip.name);
                painter.with_clip_rect(bar).text(
                    bar.left_center() + vec2(5., 0.),
                    Align2::LEFT_CENTER,
                    caption,
                    row_font.clone(),
                    if shown { Color32::WHITE } else { MUTED },
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Cuts {
        let mut cuts = Cuts::default();
        let clip = |name: &str| {
            let mut scene = Scene::empty();
            scene.fps = 30;
            scene.end = 60;
            Clip::new(name.into(), scene)
        };
        cuts.current.cut.clips.push(clip("Base"));
        for name in ["Lower layer", "Upper layer"] {
            cuts.current.cut.layers.push(Layer {
                clip: clip(name),
                settings: Default::default(),
            });
        }
        cuts.current.cut.normalize();
        cuts
    }

    fn event(pos: Pos2, pressed: bool) -> Vec<Event> {
        vec![
            Event::PointerMoved(pos),
            Event::PointerButton {
                pos,
                button: PointerButton::Primary,
                pressed,
                modifiers: Modifiers::NONE,
            },
        ]
    }

    #[test]
    fn upper_lane_opens_overlay_controls_without_editing() {
        let mut cuts = fixture();
        cuts.current.cut.layers[1].settings.enabled = false;
        cuts.current.cut.layers[1].settings.start = 10;
        let ctx = Context::default();
        let click = |cuts: &mut Cuts, y: f32| {
            let mut pos = Pos2::ZERO;
            for pressed in [None, Some(true), Some(false)] {
                let mut output = ctx.run_ui(
                    RawInput {
                        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(840., 680.))),
                        events: pressed.map_or_else(Vec::new, |down| event(pos, down)),
                        ..Default::default()
                    },
                    |ui| {
                        let rect = ui.available_rect_before_wrap();
                        pos = pos2(rect.center().x, rect.top() + y);
                        cuts.timeline(ui);
                    },
                );
                output.textures_delta.clear();
            }
        };
        click(&mut cuts, 31.);
        assert!(cuts.overlays);
        assert_eq!(cuts.current.layer, 1);
        assert!((30..=31).contains(&cuts.current.frame));
        assert_eq!(end(&cuts.current.cut.layers[1], 30), 69);
        click(&mut cuts, 72.);
        assert!(!cuts.overlays);
        assert!(!cuts.dirty());
    }

    #[test]
    fn inspector_edits_are_undoable_and_do_not_retime_shots() {
        let mut cuts = fixture();
        cuts.overlays = true;
        cuts.current.layer = 1;
        let ctx = Context::default();
        let click = |cuts: &mut Cuts, label: &str| {
            let mut pos = Pos2::ZERO;
            for pressed in [None, Some(true), Some(false)] {
                let mut output = ctx.run_ui(
                    RawInput {
                        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(301., 1550.))),
                        events: pressed.map_or_else(Vec::new, |down| event(pos, down)),
                        ..Default::default()
                    },
                    |ui| {
                        let mut action = None;
                        let mut status = String::new();
                        cuts.inspector(ui, &mut status, &mut action);
                        assert!(status.is_empty(), "{status}");
                        assert!(action.is_none());
                    },
                );
                output.textures_delta.clear();
                if pressed.is_none() {
                    pos = output
                        .shapes
                        .iter()
                        .find_map(|shape| match &shape.shape {
                            Shape::Text(t) if t.galley.text() == label => {
                                Some(t.visual_bounding_rect().center())
                            }
                            _ => None,
                        })
                        .unwrap_or_else(|| panic!("Missing {label}"));
                }
            }
            cuts.dragging = false;
        };
        click(&mut cuts, "Chroma key");
        click(&mut cuts, "Blue");
        assert_eq!(
            cuts.current.cut.layers[1].settings.key.unwrap().color,
            [0., 0., 1.]
        );
        click(&mut cuts, "Animate to end");
        assert!(cuts.current.cut.layers[1].settings.to.is_some());
        click(&mut cuts, "Lower");
        assert_eq!(cuts.current.layer, 0);
        assert_eq!(cuts.current.cut.layers[0].clip.name, "Upper layer");
        click(&mut cuts, "Remove");
        assert_eq!(cuts.current.cut.layers.len(), 1);
        assert_eq!(cuts.current.len(), 60);
        assert_eq!(cuts.undo.len(), 5);
        for _ in 0..5 {
            cuts.history(false);
        }
        assert!(!cuts.dirty());
        assert_eq!(cuts.current.cut.layers.len(), 2);
        assert!(cuts.current.cut.layers[1].settings.key.is_none());
    }
}
