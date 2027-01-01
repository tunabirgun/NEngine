//! Local playback of completed NoeticEngine movies without loading a whole
//! clip into memory. A single decoder worker services the newest playhead.
use super::*;
use crate::movie_reader::Movie;
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError};

mod inspection;
use inspection::{Inspection, Request};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Backdrop {
    Checker,
    Black,
    White,
    Alpha,
}

struct Picture {
    index: u32,
    rgba: Vec<u8>,
    texture: TextureHandle,
    matte: bool,
}

pub(super) struct Player {
    path: PathBuf,
    size: [u32; 2],
    end: u32,
    fps: u32,
    frame: u32,
    playing: Option<(Instant, u32)>,
    looped: bool,
    backdrop: Backdrop,
    picture: Option<Picture>,
    requested: Option<u32>,
    send: SyncSender<Request>,
    replies: Receiver<Result<Vec<u8>, String>>,
    inspection: Option<Inspection>,
    error: Option<String>,
    status: String,
}

fn at_frame(start: u32, elapsed: Duration, end: u32, fps: u32, looped: bool) -> (u32, bool) {
    // Integer time avoids accumulating a rounded duration on every frame.
    let index = (start - 1) as u128 + elapsed.as_nanos() * fps as u128 / 1_000_000_000;
    if !looped && index >= end as u128 {
        (end, true)
    } else {
        ((index % end as u128) as u32 + 1, false)
    }
}

fn show_pixels(size: [u32; 2], rgba: &[u8], matte: bool) -> ColorImage {
    let size = size.map(|v| v as usize);
    if matte {
        ColorImage::new(
            size,
            rgba.as_chunks::<4>()
                .0
                .iter()
                .map(|p| Color32::from_gray(p[3]))
                .collect(),
        )
    } else {
        ColorImage::from_rgba_unmultiplied(size, rgba)
    }
}

impl Player {
    pub(super) fn open(ctx: Context, path: PathBuf) -> Result<Self, String> {
        let mut movie = Movie::open(&path)?;
        let size = movie.size();
        let [end, fps] = movie.timeline();
        let (send, requests) = mpsc::sync_channel(1);
        let (results, replies) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("Movie preview".into())
            .spawn(move || {
                while let Ok(request) = requests.recv() {
                    match request {
                        Request::Frame(frame) => {
                            if results.send(movie.read(frame)).is_err() {
                                break;
                            }
                        }
                        Request::Check(job) => job.run(&mut movie),
                    }
                    ctx.request_repaint();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            path,
            size,
            end,
            fps,
            frame: 1,
            playing: None,
            looped: true,
            backdrop: Backdrop::Checker,
            picture: None,
            requested: None,
            send,
            replies,
            inspection: None,
            error: None,
            status: String::new(),
        })
    }

    fn seek(&mut self, frame: u32) {
        self.frame = frame.clamp(1, self.end);
        self.playing = None;
        self.error = None;
    }
    fn toggle(&mut self) {
        if self.playing.take().is_none() {
            if self.frame == self.end {
                self.seek(1)
            }
            self.playing = Some((Instant::now(), self.frame));
        } else if let Some(picture) = &self.picture {
            self.frame = picture.index;
        }
    }

    fn poll(&mut self, ctx: &Context) -> Result<(), String> {
        let matte = self.backdrop == Backdrop::Alpha;
        if let Some(index) = self.requested {
            match self.replies.try_recv() {
                Ok(result) => {
                    self.requested = None;
                    // A seek may have superseded this decode. During playback
                    // show the last decoded frame even if the clock ran ahead.
                    if self.playing.is_some() || index == self.frame {
                        let rgba = result?;
                        let image = show_pixels(self.size, &rgba, matte);
                        let texture = if let Some(old) = self.picture.take() {
                            let mut tex = old.texture;
                            tex.set(image, TextureOptions::LINEAR);
                            tex
                        } else {
                            ctx.load_texture("Movie frame", image, TextureOptions::LINEAR)
                        };
                        self.picture = Some(Picture {
                            index,
                            rgba,
                            texture,
                            matte,
                        });
                    }
                }
                Err(TryRecvError::Disconnected) => return Err("Movie decoder stopped".into()),
                Err(TryRecvError::Empty) => {}
            }
        }
        if let Some(pic) = &mut self.picture
            && pic.matte != matte
        {
            pic.texture.set(
                show_pixels(self.size, &pic.rgba, matte),
                TextureOptions::LINEAR,
            );
            pic.matte = matte;
        }
        if self.requested.is_none() && self.picture.as_ref().is_none_or(|p| p.index != self.frame) {
            match self.send.try_send(Request::Frame(self.frame)) {
                Ok(()) => self.requested = Some(self.frame),
                // A cancelled check can still be waiting for the decoder.
                Err(mpsc::TrySendError::Full(_)) => {
                    ctx.request_repaint_after(Duration::from_millis(20))
                }
                Err(mpsc::TrySendError::Disconnected(_)) => {
                    return Err("Movie decoder unavailable".into());
                }
            }
        }
        Ok(())
    }

    fn save(&mut self) -> Result<(), String> {
        let picture = self.picture.as_ref().ok_or("Wait for the current frame")?;
        let Some(path) = FileDialog::new()
            .add_filter("PNG image", &["png"])
            .set_file_name(format!("Frame-{:05}.png", picture.index))
            .save_file()
        else {
            return Ok(());
        };
        let (path, replace) = files::destination(path, &["png"])?;
        files::png(&path, &picture.rgba, self.size[0], self.size[1], replace)?;
        self.status = format!("Saved {}", filename(&path));
        Ok(())
    }
    pub(super) fn ui(&mut self, ui: &mut Ui) -> bool {
        let ctx = ui.ctx().clone();
        let mut close = ctx.input(|i| i.key_pressed(Key::Escape));
        if let Some(scan) = &mut self.inspection {
            scan.poll(&ctx);
        }
        let busy = self.inspection.as_ref().is_some_and(Inspection::busy);
        if !busy && !ctx.egui_wants_keyboard_input() {
            if ctx.input(|i| i.key_pressed(Key::Space)) {
                self.toggle();
            }
            if ctx.input(|i| i.key_pressed(Key::ArrowLeft)) {
                self.seek(self.frame - 1)
            }
            if ctx.input(|i| i.key_pressed(Key::ArrowRight)) {
                self.seek(self.frame + 1)
            }
        }
        if let Some((clock, start)) = self.playing {
            let elapsed = clock.elapsed();
            let (index, stop) = at_frame(start, elapsed, self.end, self.fps, self.looped);
            self.frame = index;
            if stop {
                self.playing = None
            } else {
                let ticks = elapsed.as_secs_f64() * self.fps as f64;
                ctx.request_repaint_after(Duration::from_secs_f64(
                    (1. - ticks.fract()) / self.fps as f64,
                ));
            }
        }
        let panel = || {
            Frame::new()
                .fill(PANEL)
                .inner_margin(Margin::symmetric(10, 7))
        };
        egui::Panel::top("Movie header")
            .frame(panel())
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    close |= ui.button("Back to scene").clicked();
                    ui.separator();
                    ui.strong(filename(&self.path));
                    ui.weak(format!(
                        "{} × {}  ·  {} fps  ·  {:.3} s",
                        self.size[0],
                        self.size[1],
                        self.fps,
                        self.end as f64 / self.fps as f64
                    ));
                    ui.separator();
                    for (mode, label) in [
                        (Backdrop::Checker, "Checker"),
                        (Backdrop::Black, "Black"),
                        (Backdrop::White, "White"),
                        (Backdrop::Alpha, "Alpha"),
                    ] {
                        ui.selectable_value(&mut self.backdrop, mode, label);
                    }
                    let ready = self.playing.is_none()
                        && self.picture.as_ref().is_some_and(|p| p.index == self.frame);
                    if ui
                        .add_enabled(ready, Button::new("Save frame…"))
                        .on_hover_text(
                            "Save the original RGBA pixels, independent of the preview backdrop",
                        )
                        .clicked()
                        && let Err(e) = self.save()
                    {
                        self.status = e;
                    }
                    if ui.add_enabled(ready && !busy && self.end > 1, Button::new("Check frames"))
                        .on_hover_text("Pause to check for cuts, flashes, holds and local changes. Enable Loop to include the seam.")
                        .clicked()
                    {
                        match Inspection::start(&self.send, self.looped) {
                            Ok(scan) => self.inspection = Some(scan),
                            Err(e) => self.status = e,
                        }
                    }
                });
                if let Some(scan) = &self.inspection {
                    let (dismiss, jump) = scan.panel(ui, self.end);
                    if dismiss {
                        self.inspection = None;
                    }
                    if let Some(frame) = jump {
                        self.seek(frame);
                    }
                }
            });
        let busy = self.inspection.as_ref().is_some_and(Inspection::busy);
        egui::Panel::bottom("Movie transport")
            .frame(panel())
            .show(ui, |ui| {
                if busy {
                    ui.disable();
                }
                ui.horizontal_wrapped(|ui| {
                    if ui.button("First").clicked() {
                        self.seek(1)
                    }
                    if ui.button("Previous").clicked() {
                        self.seek(self.frame - 1)
                    }
                    if ui
                        .button(if self.playing.is_some() {
                            "Pause"
                        } else {
                            "Play"
                        })
                        .on_hover_text("Space")
                        .clicked()
                    {
                        self.toggle()
                    }
                    if ui.button("Next").clicked() {
                        self.seek(self.frame + 1)
                    }
                    if ui.button("Last").clicked() {
                        self.seek(self.end)
                    }
                    ui.checkbox(&mut self.looped, "Loop");
                    if let Some(pic) = &self.picture {
                        ui.colored_label(GOLD, format!("Showing {} / {}", pic.index, self.end));
                    }
                    if !self.status.is_empty() {
                        ui.label(&self.status);
                    }
                });
                let mut n = self.frame;
                ui.spacing_mut().slider_width = (ui.available_width() - 114.).max(100.);
                if ui
                    .add(Slider::new(&mut n, 1..=self.end).text("Frame"))
                    .changed()
                {
                    self.seek(n)
                }
            });
        if self.error.is_none()
            && let Err(e) = self.poll(&ctx)
        {
            self.playing = None;
            self.error = Some(e);
        }
        CentralPanel::default()
            .frame(Frame::new().fill(INK))
            .show(ui, |ui| {
                if let Some(e) = &self.error {
                    ui.label(e);
                    if ui.button("Retry frame").clicked() {
                        self.error = None;
                        ctx.request_repaint();
                    }
                } else if let Some(pic) = &self.picture {
                    let area = ui.available_rect_before_wrap();
                    let size = pic.texture.resolution_vec2();
                    let rect = Rect::from_center_size(
                        area.center(),
                        size * (area.size() / size).min_elem(),
                    );
                    let p = ui.painter_at(area);
                    match self.backdrop {
                        Backdrop::Checker => super::preview::checker(&p, rect),
                        Backdrop::Black | Backdrop::White => {
                            p.rect_filled(
                                rect,
                                0.,
                                if self.backdrop == Backdrop::White {
                                    Color32::WHITE
                                } else {
                                    Color32::BLACK
                                },
                            );
                        }
                        Backdrop::Alpha => {}
                    }
                    p.image(
                        pic.texture.id(),
                        rect,
                        Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                        Color32::WHITE,
                    );
                    if let Some(scan) = &self.inspection {
                        scan.highlight(&p, rect, self.size, pic.index);
                    }
                } else {
                    ui.centered_and_justified(|ui| ui.spinner());
                }
            });
        close
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transport_wraps_at_the_end_of_the_last_exposure() {
        let at = |ms, looped| at_frame(119, Duration::from_millis(ms), 120, 30, looped);
        assert_eq!(at(33, true), (119, false));
        assert_eq!(at(34, true), (120, false));
        assert_eq!(at(66, false), (120, false));
        assert_eq!(at(67, false), (120, true));
        assert_eq!(at(67, true), (1, false));
        assert_eq!(at(4067, true), (1, false));
        assert_eq!(
            at_frame(1, Duration::from_secs(1000), 100000, 240, true),
            (40001, false)
        );
    }

    #[test]
    fn matte_view_reports_coverage_without_hidden_color() {
        let image = show_pixels(
            [3, 1],
            &[1, 2, 3, 0, 240, 0, 255, 19, 12, 30, 60, 255],
            true,
        );
        assert_eq!(
            image.pixels(),
            [Color32::BLACK, Color32::from_gray(19), Color32::WHITE]
        );
    }
}
