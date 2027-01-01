//! Generate previews on demand using the same scene constructors and renderer as File > Open.
use super::*;
use crate::gallery::{STUDIES, build};
use std::{collections::HashMap, sync::mpsc};

const SIZE: [usize; 2] = [384, 240];

struct Preview {
    texture: TextureHandle,
    detail: String,
    animated: bool,
}
type Thumbnail = (&'static str, Result<(ColorImage, Option<f32>), String>);
#[derive(Default)]
pub(super) struct Library {
    pub(super) open: bool,
    previews: HashMap<&'static str, Preview>,
    pending: Option<mpsc::Receiver<Thumbnail>>,
    failures: HashMap<&'static str, String>,
    filter: Option<bool>,
    query: String,
}
impl Library {
    pub(super) fn start(&mut self, gpu: &RenderState, ctx: &Context) -> Result<(), String> {
        self.open = true;
        let missing: Vec<_> = STUDIES
            .iter()
            .map(|v| v.0)
            .filter(|id| !self.previews.contains_key(id))
            .collect();
        if missing.is_empty() || self.pending.is_some() {
            return Ok(());
        }
        let (tx, rx) = mpsc::sync_channel(2);
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        let ctx = ctx.clone();
        std::thread::Builder::new()
            .name("Scene previews".into())
            .spawn(move || {
                let mut renderer = gpu::Renderer::new(&device);
                for id in missing {
                    let image = build(id).and_then(|mut s| {
                        s.grid = false;
                        s.export_samples = 1;
                        let duration = s.loop_exposure.then_some(s.end as f32 / s.fps as f32);
                        let bytes = renderer.export_pixels(
                            &device,
                            &queue,
                            &s,
                            SIZE[0] as u32,
                            SIZE[1] as u32,
                        )?;
                        Ok((ColorImage::from_rgba_unmultiplied(SIZE, &bytes), duration))
                    });
                    if tx.send((id, image)).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            })
            .map_err(|e| e.to_string())?;
        self.pending = Some(rx);
        self.failures.clear();
        Ok(())
    }
    fn poll(&mut self, ctx: &Context) {
        while let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok((id, Ok((image, duration)))) => {
                    let detail =
                        duration.map_or_else(|| "Still".into(), |s| format!("{s:.0} s loop"));
                    let texture = ctx.load_texture(id, image, TextureOptions::LINEAR);
                    self.previews.insert(
                        id,
                        Preview {
                            texture,
                            detail,
                            animated: duration.is_some(),
                        },
                    );
                }
                Ok((id, Err(e))) => {
                    self.failures.insert(id, e);
                }
                Err(mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(100));
                    break;
                }
                Err(mpsc::TryRecvError::Disconnected) => self.pending = None,
            }
        }
    }
    fn tile(&self, ui: &mut Ui, id: &str, title: &str, w: f32) -> bool {
        let (rect, response) = ui.allocate_exact_size(vec2(w, w / 1.6 + 34.), Sense::click());
        response.widget_info(|| WidgetInfo::labeled(Role::Button, ui.is_enabled(), title));
        if ui.is_rect_visible(rect) {
            let p = ui.painter();
            let active = response.hovered() || response.has_focus();
            p.rect_filled(
                rect,
                4.,
                if active {
                    Color32::from_rgb(51, 76, 97)
                } else {
                    INK
                },
            );
            let image = Rect::from_min_size(rect.min, vec2(w, w / 1.6));
            if let Some(preview) = self.previews.get(id) {
                p.image(
                    preview.texture.id(),
                    image,
                    Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                    Color32::WHITE,
                );
                p.text(
                    rect.right_bottom() - vec2(10., 17.),
                    Align2::RIGHT_CENTER,
                    &preview.detail,
                    FontId::proportional(12.),
                    MUTED,
                );
            } else {
                let msg = if self.pending.is_some() && !self.failures.contains_key(id) {
                    "Rendering…"
                } else {
                    "Preview unavailable"
                };
                p.text(
                    image.center(),
                    Align2::CENTER_CENTER,
                    msg,
                    FontId::proportional(13.),
                    MUTED,
                );
            }
            p.text(
                rect.left_bottom() + vec2(10., -17.),
                Align2::LEFT_CENTER,
                title,
                FontId::proportional(14.),
                if active { GOLD } else { Color32::WHITE },
            );
            if active {
                p.rect_stroke(rect, 4., (1.5, GOLD), StrokeKind::Inside);
            }
        }
        response.clicked()
    }
    fn show(&mut self, ctx: &Context) -> Option<&'static str> {
        self.poll(ctx);
        let mut selected = None;
        let modal = Modal::new(Id::unique("Scene gallery")).show(ctx, |ui| {
            let size = ctx.content_rect().size();
            let width = (size.x - 76.).clamp(300., 948.);
            ui.set_width(width);
            ui.horizontal_wrapped(|ui| {
                ui.heading("Scene gallery");
                ui.separator();
                ui.selectable_value(&mut self.filter, None, "All");
                ui.selectable_value(&mut self.filter, Some(false), "Stills");
                ui.selectable_value(&mut self.filter, Some(true), "Animation");
                ui.add(
                    TextEdit::singleline(&mut self.query)
                        .hint_text("Search scenes")
                        .desired_width(140.),
                );
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if ui.button("Close").clicked() {
                        self.open = false;
                    }
                });
            });
            ui.separator();
            let query = self.query.trim().to_lowercase();
            let items: Vec<_> = STUDIES
                .iter()
                .filter(|(id, name, _)| {
                    name.to_lowercase().contains(&query)
                        && self.filter.is_none_or(|kind| {
                            self.previews.get(id).is_some_and(|v| v.animated == kind)
                        })
                })
                .collect();
            let columns = if width > 750. {
                3
            } else if width > 484. {
                2
            } else {
                1
            };
            let h = (size.y - 164.).clamp(190., 644.);
            ScrollArea::vertical()
                .id_salt(("studies", self.filter, &query))
                .max_height(h)
                .min_scrolled_height(h)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.spacing_mut().item_spacing = vec2(12., 12.);
                    let w = ((ui.available_width() - 18. + 12.) / columns as f32).floor() - 12.;
                    for row in items.chunks(columns) {
                        ui.horizontal(|ui| {
                            for &&(id, name, _) in row {
                                if ui.push_id(id, |ui| self.tile(ui, id, name, w)).inner {
                                    selected = Some(id);
                                }
                            }
                        });
                    }
                    if items.is_empty() {
                        ui.colored_label(
                            MUTED,
                            if self.pending.is_some() {
                                "Rendering previews…"
                            } else {
                                "No matching scenes"
                            },
                        );
                    }
                });
        });
        if modal.should_close() || selected.is_some() {
            self.open = false;
        }
        if !self.open {
            self.pending = None;
        }
        selected
    }
}
impl App {
    pub(super) fn browse(&mut self) {
        self.playing = false;
        if let Err(e) = self.library.start(&self.gpu, &self.ctx) {
            self.ed.status = e;
        }
    }
    pub(super) fn gallery_dialog(&mut self, ctx: &Context) {
        if self.library.open
            && let Some(id) = self.library.show(ctx)
        {
            self.request(Pending::Gallery(id));
        }
    }
}
