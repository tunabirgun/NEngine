//! One in-flight frame. New seeks supersede queued work without retaining old cuts.
use super::*;

#[derive(Clone, Copy, PartialEq)]
struct Key {
    version: u64,
    frame: u32,
    size: [u32; 2],
}

struct Worker {
    send: mpsc::SyncSender<(Key, Cut)>,
    receive: mpsc::Receiver<Result<ColorImage, String>>,
}
impl Worker {
    fn start(gpu: &RenderState, ctx: Context) -> Result<Self, String> {
        let (send, requests) = mpsc::sync_channel::<(Key, Cut)>(1);
        let (results, receive) = mpsc::sync_channel(1);
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        std::thread::Builder::new()
            .name("Shot preview".into())
            .spawn(move || {
                let mut renderer = gpu::Renderer::new(&device);
                while let Ok((key, cut)) = requests.recv() {
                    let image = cut
                        .pixels(&mut renderer, &device, &queue, key.size, key.frame, true)
                        .map(|bytes| {
                            ColorImage::from_rgba_unmultiplied(key.size.map(|n| n as usize), &bytes)
                        });
                    if results.send(image).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { send, receive })
    }
}

#[derive(Default)]
pub(super) struct Preview {
    worker: Option<Worker>,
    busy: Option<Key>,
    displayed: Option<(Key, TextureHandle)>,
    error: Option<(Key, String)>,
}

impl Preview {
    fn update(
        &mut self,
        ctx: &Context,
        gpu: &RenderState,
        v: &Version,
        key: Key,
        playing: bool,
    ) -> Result<(), String> {
        if self.worker.is_none() {
            self.worker = Some(Worker::start(gpu, ctx.clone())?);
        }
        let worker = self.worker.as_ref().unwrap();
        if let Some(old) = self.busy {
            let image = match worker.receive.try_recv() {
                Ok(result) => result,
                Err(mpsc::TryRecvError::Empty) => return Ok(()),
                Err(mpsc::TryRecvError::Disconnected) => {
                    return Err("Preview worker stopped".into());
                }
            };
            self.busy = None;
            if old == key
                || (playing
                    && old.version == key.version
                    && old.frame <= key.frame
                    && old.size == key.size)
            {
                let image = image?;
                if let Some((shown, texture)) = &mut self.displayed {
                    texture.set(image, TextureOptions::LINEAR);
                    *shown = old;
                } else {
                    self.displayed = Some((
                        old,
                        ctx.load_texture("Shot preview", image, TextureOptions::LINEAR),
                    ));
                }
            }
        }
        if self
            .displayed
            .as_ref()
            .is_none_or(|(shown, _)| *shown != key)
        {
            worker
                .send
                .try_send((key, v.cut.clone()))
                .map_err(|_| "Preview worker unavailable")?;
            self.busy = Some(key);
        }
        Ok(())
    }

    pub(super) fn show(
        &mut self,
        ui: &mut Ui,
        gpu: &RenderState,
        v: &Version,
        size: [u32; 2],
        playing: bool,
    ) {
        let scale = (900. / size[0].max(size[1]) as f32).min(1.);
        let key = Key {
            version: v.id,
            frame: v.frame,
            size: size.map(|n| ((n as f32 * scale).round() as u32).max(1)),
        };
        if self.worker.is_none() && !ui.is_enabled() {
            return;
        }
        if self
            .error
            .as_ref()
            .is_some_and(|(failed, _)| *failed != key)
        {
            *self = Self::default();
        }
        if self.error.is_none() {
            self.error = self
                .update(ui.ctx(), gpu, v, key, playing)
                .err()
                .map(|e| (key, e));
        }
        if let Some((_, e)) = &self.error {
            ui.label(e);
            if ui.button("Retry preview").clicked() {
                *self = Self::default();
                ui.ctx().request_repaint();
            }
            return;
        }
        let (r, _) = ui.allocate_exact_size(ui.available_size(), Sense::hover());
        let current = self.displayed.as_ref().filter(|(shown, _)| {
            shown.version == key.version
                && shown.size == key.size
                && (!playing || shown.frame <= key.frame)
        });
        if let Some((shown, tex)) = current {
            let ratio = (r.size() / tex.resolution_vec2()).min_elem();
            let rect = Rect::from_center_size(r.center(), tex.resolution_vec2() * ratio);
            super::super::preview::checker(ui.painter(), rect);
            ui.painter().image(
                tex.id(),
                rect,
                Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                Color32::WHITE,
            );
            if *shown == key {
                return;
            }
        }
        let label = if playing && let Some((shown, _)) = current {
            format!("Preview · frame {}", shown.frame)
        } else {
            format!("Rendering frame {}…", key.frame)
        };
        let p = ui.painter_at(r);
        let text = p.layout_no_wrap(label, FontId::proportional(13.), Color32::WHITE);
        let origin = r.left_bottom() + vec2(10., -26.);
        p.rect_filled(Rect::from_min_size(origin, text.size()).expand(4.), 3., INK);
        p.galley(origin, text, Color32::WHITE);
    }
}
