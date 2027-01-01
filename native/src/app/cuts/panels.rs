use super::*;

fn strip(fill: Color32) -> Frame {
    Frame::new()
        .fill(fill)
        .inner_margin(Margin::symmetric(12, 8))
}

// True seeks the source's first output frame, false seeks the last.
pub(super) fn source_controls(ui: &mut Ui, clip: &mut Clip) -> Option<bool> {
    let (kind, sampling, hint) = if clip.is_movie() {
        (
            "MOV",
            "Blend frames",
            "Blend neighboring movie frames at fractional source times. Turn off to hold whole frames.",
        )
    } else {
        (
            "Scene",
            "Sample between frames",
            "Evaluate poses, the camera and particles at fractional source times. Turn off to hold whole frames.",
        )
    };
    let unit = if clip.scene.end == 1 {
        "frame"
    } else {
        "frames"
    };
    ui.colored_label(
        MUTED,
        format!(
            "{kind} · {} {unit} at {} fps",
            clip.scene.end, clip.scene.fps
        ),
    );
    let mut edit = None;

    ui.horizontal(|ui| {
        if ui
            .add(
                DragValue::new(&mut clip.first)
                    .range(1..=clip.last)
                    .prefix("In "),
            )
            .changed()
        {
            edit = Some(!clip.reverse);
        }
        if ui
            .add(
                DragValue::new(&mut clip.last)
                    .range(clip.first..=clip.scene.end)
                    .prefix("Out "),
            )
            .changed()
        {
            edit = Some(clip.reverse);
        }
    });
    ui.horizontal(|ui| {
        if ui
            .add(
                DragValue::new(&mut clip.speed)
                    .range(25..=400)
                    .prefix("Speed ")
                    .suffix("%"),
            )
            .changed()
        {
            edit = Some(true);
        }
        if ui.checkbox(&mut clip.reverse, "Reverse").changed() {
            edit = Some(true);
        }
    });
    if ui
        .checkbox(&mut clip.subframes, sampling)
        .on_hover_text(hint)
        .changed()
    {
        edit = Some(true);
    }

    edit
}

impl Cuts {
    pub(super) fn panels(
        &mut self,
        ui: &mut Ui,
        gpu: &RenderState,
        size: [u32; 2],
        job: Option<&export::Job>,
        status: &mut String,
    ) -> Option<Action> {
        let mut action = None;
        if self.pending.is_some() {
            ui.disable();
        }
        if ui.input(|i| {
            i.pointer.primary_pressed()
                || (!i.pointer.primary_down() && !i.pointer.primary_released())
        }) {
            self.dragging = false;
        }
        if ui.ctx().text_edit_focused() {
            self.playing = None;
        } else if ui.is_enabled()
            && !Popup::is_any_open(ui.ctx())
            && !ui.input(|i| i.pointer.any_down() || i.pointer.primary_released())
        {
            ui.input(|i| {
                for event in &i.events {
                    let Event::Key {
                        key,
                        pressed: true,
                        repeat,
                        modifiers,
                        ..
                    } = event
                    else {
                        continue;
                    };
                    match (modifiers.command, *key) {
                        (true, Key::Z) if !repeat => self.history(modifiers.shift),
                        (true, Key::S) if !repeat && self.current.len() > 0 => {
                            action = Some(Action::Save(modifiers.shift));
                            break;
                        }
                        (false, Key::Space) if !repeat => self.toggle(),
                        (false, Key::ArrowLeft) => self.seek(self.current.frame.saturating_sub(1)),
                        (false, Key::ArrowRight) => self.seek(self.current.frame + 1),
                        _ => {}
                    }
                }
            });
        }
        // Keep the selected shot stable from pointer press through release.
        if !ui.input(|i| i.pointer.any_down() || i.pointer.primary_released()) {
            self.tick(ui.ctx());
        } else if self.playing.is_some() {
            ui.ctx().request_repaint_after(Duration::from_millis(40));
        }
        egui::Panel::top("cuts-header")
            .frame(strip(PANEL))
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .button("Back to scene")
                        .on_hover_text("Keep this sequence open in the session")
                        .clicked()
                    {
                        action = Some(Action::Return);
                    }
                    ui.separator();
                    ui.strong("Shot sequencer");
                    if ui.button("New").clicked() {
                        action = Some(Action::Clear);
                    }
                    if ui.button("Open…").clicked() {
                        action = Some(Action::Open);
                    }
                    let ready = self.current.len() > 0;
                    if ui.add_enabled(ready, Button::new("Save")).clicked() {
                        action = Some(Action::Save(false));
                    }
                    if ui.add_enabled(ready, Button::new("Save as…")).clicked() {
                        action = Some(Action::Save(true));
                    }
                    ui.separator();
                    if ui
                        .add_enabled(!self.undo.is_empty(), Button::new("Undo"))
                        .clicked()
                    {
                        self.history(false);
                    }
                    if ui
                        .add_enabled(!self.redo.is_empty(), Button::new("Redo"))
                        .clicked()
                    {
                        self.history(true);
                    }
                    ui.separator();
                    if let Some(job) = job {
                        ui.label(format!("{} / {} frames", job.done, job.total));
                        if ui
                            .add_enabled(!job.cancelling(), Button::new("Cancel render"))
                            .clicked()
                        {
                            job.cancel();
                        }
                    } else if let Some(format) = export::Animation::buttons(
                        ui,
                        ready,
                        &format!(
                            "{} × {}. Set dimensions in the scene Render menu.",
                            size[0], size[1]
                        ),
                    ) {
                        action = Some(Action::Export(format));
                    }
                });
            });
        egui::Panel::bottom("cuts-transport")
            .frame(strip(INK))
            .show(ui, |ui| {
                self.transport(ui, status);
                self.timeline(ui);
                ui.horizontal(|ui| {
                    let count = self.current.cut.clips.len();
                    let unit = if count == 1 { "shot" } else { "shots" };
                    ui.colored_label(
                        MUTED,
                        format!("{} × {}  ·  {count} {unit}", size[0], size[1]),
                    );
                    if self.dirty() {
                        ui.colored_label(GOLD, "Unsaved");
                    }
                    let message = if status.is_empty() {
                        "Space to play or pause    ·    Arrows step one frame"
                    } else {
                        status.as_str()
                    };
                    ui.add(Label::new(message).truncate())
                        .on_hover_text(message);
                });
            });
        egui::Panel::right("cuts-inspector")
            .resizable(false)
            .exact_size(301.)
            .frame(strip(PANEL))
            .show(ui, |ui| {
                self.inspector(ui, status, &mut action);
            });
        CentralPanel::default().frame(strip(INK)).show(ui, |ui| {
            if self.current.cut.clips.is_empty() {
                self.preview = Default::default();
                ui.centered_and_justified(|ui| {
                    ui.heading("Add a scene or movie to preview the first shot")
                });
                return;
            }
            ui.horizontal(|ui| {
                let v = &self.current;
                let i = v.index_at(v.frame);
                let clip = &v.cut.clips[i];
                let offset = v.frame - v.cut.start(i);
                ui.colored_label(GOLD, format!("Shot {:02}", i + 1));
                ui.label(format!(
                    "Source {:.2} / {}",
                    clip.source_time(v.cut.fps, offset),
                    clip.scene.end
                ));
                if offset < clip.dissolve {
                    ui.colored_label(GOLD, format!("Dissolve {} / {}", offset + 1, clip.dissolve));
                }
                ui.add(Label::new(&clip.name).truncate());
            });
            self.preview
                .show(ui, gpu, &self.current, size, self.playing.is_some());
        });
        action
    }

    fn transport(&mut self, ui: &mut Ui, status: &mut String) {
        ui.horizontal_wrapped(|ui| {
            let total = self.current.len();
            let fps = self.current.cut.fps;
            ui.add_enabled_ui(total > 0, |ui| {
                if ui.button("First").clicked() {
                    self.seek(1);
                }
                if ui
                    .add_enabled(
                        total > 1,
                        Button::new(if self.playing.is_some() {
                            "Pause"
                        } else {
                            "Play"
                        }),
                    )
                    .clicked()
                {
                    self.toggle();
                }
                if ui.button("Last").clicked() {
                    self.seek(total);
                }
                let mut frame = self.current.frame;
                if ui
                    .add(
                        DragValue::new(&mut frame)
                            .range(1..=total.max(1))
                            .prefix("Frame "),
                    )
                    .changed()
                {
                    self.seek(frame);
                }
            });
            ui.label(format!(
                " / {total}    ·    {:.2} s",
                total as f32 / fps as f32
            ));
            ui.separator();
            let mut rate = fps;
            if ui
                .add(DragValue::new(&mut rate).range(1..=120).suffix(" fps"))
                .on_hover_text("Sequence frame rate")
                .changed()
            {
                let mut next = self.current.clone();
                next.cut.fps = rate;
                next.cut.normalize();
                next.frame = 1 + ((next.frame - 1) * rate + fps / 2) / fps;
                next.selected = next.index_at(next.frame);
                *status = self
                    .commit(
                        next,
                        ui.input(|i| i.pointer.primary_down() || i.pointer.primary_released()),
                    )
                    .err()
                    .unwrap_or_default();
            }
        });
    }

    pub(super) fn inspector(
        &mut self,
        ui: &mut Ui,
        status: &mut String,
        action: &mut Option<Action>,
    ) {
        ui.horizontal(|ui| {
            ui.selectable_value(
                &mut self.overlays,
                false,
                format!("Shots  {}", self.current.cut.clips.len()),
            );
            ui.selectable_value(
                &mut self.overlays,
                true,
                format!("Overlays  {}", self.current.cut.layers.len()),
            );
        });
        ui.separator();
        if self.overlays {
            self.layer_inspector(ui, status, action);
            return;
        }
        ui.horizontal(|ui| {
            if ui
                .button("Add current scene")
                .on_hover_text("Embed an independent copy of the open 3D scene")
                .clicked()
            {
                *action = Some(Action::Snapshot);
            }
            if ui
                .button("Add file…")
                .on_hover_text("Embed a .noetic scene or a NoeticEngine lossless .mov file. Movies can be up to 128 MiB each. The complete edit must fit within 192 MiB.")
                .clicked()
            {
                *action = Some(Action::Add);
            }
        });
        if self.current.cut.clips.is_empty() {
            ui.separator();
            ui.label("Add a 3D scene or a lossless MOV exported by NoeticEngine. Save the embedded shots together in a .noeticcut file.");
            return;
        }
        let h = (ui.available_height() - 245.).clamp(60., 440.);
        let mut selected = self.current.selected;
        ScrollArea::vertical()
            .id_salt("shot-list")
            .auto_shrink([false, false])
            .max_height(h)
            .min_scrolled_height(h)
            .show(ui, |ui| {
                for (i, clip) in self.current.cut.clips.iter().enumerate() {
                    let title = format!(
                        "{:02}    {} f    {}{}",
                        i + 1,
                        clip.frames(self.current.cut.fps),
                        if clip.is_movie() { "MOV · " } else { "" },
                        clip.name
                    );
                    let row = ui.add_sized(
                        [ui.available_width(), 25.],
                        Button::selectable(selected == i, title).truncate(),
                    );
                    if row.clicked() {
                        selected = i;
                        self.playing = None;
                        self.current.frame = self.current.cut.start(i);
                    }
                    if selected == i && self.playing.is_some() {
                        row.scroll_to_me(None);
                    }
                }
            });
        self.current.selected = selected;
        ui.horizontal(|ui| {
            let count = self.current.cut.clips.len();
            for (label, to) in [
                ("Earlier", selected.saturating_sub(1)),
                ("Later", (selected + 1).min(count - 1)),
            ] {
                if ui.add_enabled(to != selected, Button::new(label)).clicked() {
                    let mut next = self.current.clone();
                    next.cut.clips.swap(selected, to);
                    next.cut.normalize();
                    next.select(to);
                    *status = self.commit(next, false).err().unwrap_or_default();
                }
            }
            if ui.button("Remove").clicked() {
                if count == 1 {
                    *action = Some(Action::Clear);
                } else {
                    let mut next = self.current.clone();
                    next.cut.clips.remove(selected);
                    next.cut.normalize();
                    next.select(selected.min(count - 2));
                    *status = self.commit(next, false).err().unwrap_or_default();
                }
            }
        });
        ui.separator();
        ScrollArea::vertical()
            .id_salt("shot-settings")
            .show(ui, |ui| self.settings(ui, status));
    }

    fn settings(&mut self, ui: &mut Ui, status: &mut String) {
        let mut next = self.current.clone();
        let i = next.selected;
        let fps = next.cut.fps;
        let start = next.cut.start(i);
        let available = i.checked_sub(1).map_or(0, |p| {
            let prior = &next.cut.clips[p];
            prior.frames(fps) - prior.dissolve - 1
        });
        let clip = &mut next.cut.clips[i];
        let span = clip.frames(fps);
        ui.strong(format!(
            "Shot {:02}    ·    Output {}–{}",
            i + 1,
            start,
            start + span - 1
        ));
        let mut edit = None;
        ui.push_id((i, Arc::as_ptr(&clip.scene)), |ui| {
            edit = source_controls(ui, clip);
            let max = available.min(span - 1);
            if ui.add_enabled(max > 0,
                DragValue::new(&mut clip.dissolve).range(0..=max).prefix("Dissolve ").suffix(" frames")
            ).on_hover_text("Overlap with the preceding shot, measured in output frames. Zero makes a hard cut.").changed() {
                edit = Some(true);
            }
            ui.colored_label(MUTED, if i==0 { "First shot has no incoming dissolve.".to_owned() } else { format!("Incoming overlap up to {max} frames") });
        });
        if let Some(at_start) = edit {
            next.cut.normalize();
            next.select(i);
            if !at_start {
                next.frame += next.cut.clips[i].frames(fps) - 1;
            }
            *status = self
                .commit(
                    next,
                    ui.input(|i| i.pointer.primary_down() || i.pointer.primary_released()),
                )
                .err()
                .unwrap_or_default();
        }
    }

    pub(super) fn timeline(&mut self, ui: &mut Ui) {
        let lane = if ui.ctx().content_rect().height() < 620. {
            10.
        } else {
            19.
        };
        let count = self.current.cut.layers.len();
        let height = count as f32 * lane;
        let (outer, response) = ui.allocate_exact_size(
            vec2(ui.available_width(), 89. + height),
            Sense::click_and_drag(),
        );
        let total = self.current.len();
        let p = ui.painter_at(outer);
        p.rect_filled(outer, 3., PANEL);
        if total == 0 {
            return;
        }
        let r = outer.shrink2(vec2(20., 4.));
        if r.width() < 2. {
            return;
        }
        if (response.clicked_by(PointerButton::Primary)
            || response.dragged_by(PointerButton::Primary)
            || response.drag_stopped_by(PointerButton::Primary))
            && let Some(pos) = response.interact_pointer_pos()
        {
            let t = ((pos.x - r.left()) / r.width()).clamp(0., 1.);
            self.seek(1 + (t * total as f32) as u32);
            let offset = pos.y - r.top() - 19.;
            if response.clicked_by(PointerButton::Primary) && (0. ..height).contains(&offset) {
                self.current.layer = (count - 1).saturating_sub((offset / lane) as usize);
                self.overlays = true;
            } else if response.clicked_by(PointerButton::Primary) && offset >= height {
                self.overlays = false;
            }
            ui.ctx().request_repaint();
        }
        let x = |frame: u32| r.left() + (frame - 1) as f32 * r.width() / total as f32;
        let font = FontId::proportional(12.);
        let step = total.div_ceil(((r.width() / 86.) as u32).max(1));
        for f in (1..=total).step_by(step as usize) {
            p.text(
                pos2(x(f), r.top()),
                Align2::LEFT_TOP,
                f.to_string(),
                font.clone(),
                MUTED,
            );
            p.vline(
                x(f),
                r.top() + 16. ..=r.bottom(),
                (1., Color32::from_gray(72)),
            );
        }
        self.draw_layers(&p, r, lane, x);
        for (i, c) in self.current.cut.clips.iter().enumerate() {
            let begin = self.current.cut.start(i);
            let y = r.top() + 19. + height + 31. * (i % 2) as f32;
            let rect = Rect::from_min_max(
                pos2(x(begin), y),
                pos2(x(begin + c.frames(self.current.cut.fps)), y + 28.),
            );
            let chosen = i == self.current.selected;
            p.rect_filled(
                rect,
                2.,
                if chosen {
                    Color32::from_rgb(51, 102, 135)
                } else {
                    Color32::from_rgb(59, 75, 90)
                },
            );
            if c.dissolve > 0 {
                let end = x(begin + c.dissolve);
                p.line_segment([rect.left_bottom(), pos2(end, y)], (1.8, GOLD));
            }
            if chosen {
                p.rect_stroke(rect, 2., (1.2, GOLD), StrokeKind::Inside);
            }
            if rect.width() > 26. {
                p.with_clip_rect(rect.shrink(3.)).text(
                    rect.left_center() + vec2(6., 0.),
                    Align2::LEFT_CENTER,
                    format!("{:02}   {}", i + 1, c.name),
                    font.clone(),
                    Color32::WHITE,
                );
            }
        }
        let playhead = x(self.current.frame) + 0.5 * r.width() / total as f32;
        p.vline(playhead, r.y_range(), (2., GOLD));
        response.widget_info(|| {
            WidgetInfo::slider(
                ui.is_enabled(),
                self.current.frame as f64,
                "Sequence playhead",
            )
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn movie_shot_has_undoable_frame_blending_in_the_inspector() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Test movie.mov");
        files::animation(
            &path,
            [16, 8],
            [3, 30],
            false,
            &std::sync::Mutex::new(false),
            |frame| Ok([frame as u8, 20, 50, 128].repeat(16 * 8)),
        )
        .unwrap();
        let mut cuts = Cuts::default();
        let ctx = Context::default();
        cuts.read(ctx.clone(), Read::Scene(path)).unwrap();
        let result = cuts
            .loading
            .take()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        let Loaded::Source(clip) = result else {
            panic!("Expected a single movie shot")
        };
        assert!(clip.is_movie());
        assert_eq!(clip.name, "Test movie");
        assert_eq!((clip.scene.end, clip.scene.fps), (3, 30));
        let initial = clip.subframes;
        cuts.append_admitted(clip).unwrap();
        let run = |cuts: &mut Cuts, events| {
            let mut status = String::new();
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(301., 340.))),
                    events,
                    ..Default::default()
                },
                |ui| cuts.settings(ui, &mut status),
            );
            assert!(status.is_empty(), "{status}");
            output.textures_delta.clear();
            output
                .shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Text(text) if text.galley.text() == "Blend frames" => {
                        Some(text.visual_bounding_rect().center())
                    }
                    _ => None,
                })
                .unwrap()
        };
        let pos = run(&mut cuts, vec![]);
        let press = |pressed| Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        run(&mut cuts, vec![Event::PointerMoved(pos), press(true)]);
        run(&mut cuts, vec![press(false)]);
        assert_ne!(cuts.current.cut.clips[0].subframes, initial);
        cuts.history(false);
        assert_eq!(cuts.current.cut.clips[0].subframes, initial);
    }
}
