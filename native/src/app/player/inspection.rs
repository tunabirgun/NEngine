//! Scan on the existing decoder thread. The preview and review share the
//! same open file and never seek concurrently. Dropping the panel cancels.
use super::*;
use crate::frame_check::{Review, review_movie};
use std::sync::{
    Arc, Weak,
    atomic::{AtomicU32, Ordering},
};

pub(super) enum Request {
    Frame(u32),
    Check(Job),
}

pub(super) struct Job {
    looped: bool,
    progress: Weak<AtomicU32>,
    response: SyncSender<Review>,
}

impl Job {
    pub(super) fn run(self, movie: &mut Movie) {
        if self.progress.strong_count() == 0 {
            return;
        }
        let review = review_movie(movie, self.looped, true, |frame| {
            let Some(progress) = self.progress.upgrade() else {
                return false;
            };
            progress.store(frame, Ordering::Relaxed);
            true
        });
        let _ = self.response.send(review);
    }
}

pub(super) struct Inspection {
    looped: bool,
    progress: Arc<AtomicU32>,
    receiver: Receiver<Review>,
    review: Option<Review>,
}

impl Inspection {
    pub(super) fn start(send: &SyncSender<Request>, looped: bool) -> Result<Self, String> {
        let (response, receiver) = mpsc::sync_channel(1);
        let progress = Arc::new(AtomicU32::new(0));
        send.try_send(Request::Check(Job {
            looped,
            response,
            progress: Arc::downgrade(&progress),
        }))
        .map_err(|_| "Movie decoder busy or unavailable".to_owned())?;
        Ok(Self {
            looped,
            progress,
            receiver,
            review: None,
        })
    }

    pub(super) fn busy(&self) -> bool {
        self.review.is_none()
    }

    pub(super) fn poll(&mut self, ctx: &Context) {
        if self.busy() {
            match self.receiver.try_recv() {
                Ok(review) => self.review = Some(review),
                Err(TryRecvError::Empty) => ctx.request_repaint_after(Duration::from_millis(100)),
                Err(TryRecvError::Disconnected) => {
                    self.review = Some(Review {
                        text: Err("Movie decoder stopped".into()),
                        markers: vec![],
                    })
                }
            }
        }
    }

    pub(super) fn panel(&self, ui: &mut Ui, end: u32) -> (bool, Option<u32>) {
        let mut dismiss = false;
        let mut jump = None;
        ui.separator();
        let mode = if self.looped {
            "Loop check"
        } else {
            "Frame check"
        };
        if let Some(report) = &self.review {
            ui.horizontal_wrapped(|ui| {
                ui.strong(mode);
                for marker in &report.markers {
                    if ui
                        .button(format!("{} · frame {}", marker.label, marker.frame))
                        .clicked()
                    {
                        jump = Some(marker.frame);
                    }
                }
                dismiss = ui.button("Dismiss").clicked();
            });
            ScrollArea::vertical()
                .max_height(115.)
                .show(ui, |ui| match &report.text {
                    Ok(text) => {
                        for line in text.lines() {
                            if line.starts_with("REVIEW") {
                                ui.colored_label(GOLD, line);
                            } else {
                                ui.label(line);
                            }
                        }
                    }
                    Err(error) => {
                        ui.colored_label(GOLD, error);
                    }
                });
        } else {
            let frame = self.progress.load(Ordering::Relaxed);
            ui.horizontal_wrapped(|ui| {
                dismiss = ui.button("Cancel check").clicked();
                ui.add(
                    ProgressBar::new(frame as f32 / end as f32)
                        .desired_width(230.)
                        .text(format!("{mode} · {frame} / {end}")),
                );
            });
        }
        (dismiss, jump)
    }

    pub(super) fn highlight(&self, painter: &Painter, rect: Rect, size: [u32; 2], frame: u32) {
        let Some(report) = &self.review else { return };
        let point = |x, y| {
            rect.min + rect.size() * vec2(x as f32 / size[0] as f32, y as f32 / size[1] as f32)
        };
        for marker in &report.markers {
            if marker.frame == frame
                && let Some([x, y, right, bottom]) = marker.tile
            {
                let tile = Rect::from_min_max(point(x, y), point(right, bottom));
                painter.rect_stroke(
                    tile.expand(2.),
                    1.,
                    (3., Color32::BLACK),
                    StrokeKind::Middle,
                );
                painter.rect_stroke(tile.expand(2.), 1., (1.5, GOLD), StrokeKind::Middle);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelling_a_pending_scan_does_not_replace_the_next_report() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("study.mov");
        crate::files::animation(
            &path,
            [32, 32],
            [4, 30],
            false,
            &std::sync::Mutex::new(false),
            |i| Ok([40 + i as u8 * 20, 60, 60, 255].repeat(32 * 32)),
        )
        .unwrap();
        let mut movie = Movie::open(&path).unwrap();
        let (send, receive) = mpsc::sync_channel(1);
        let cancelled = Inspection::start(&send, true).unwrap();
        let Request::Check(old) = receive.recv().unwrap() else {
            panic!()
        };
        drop(cancelled);
        assert!(old.progress.upgrade().is_none());
        let mut new = Inspection::start(&send, false).unwrap();
        old.run(&mut movie);
        let ctx = Context::default();
        new.poll(&ctx);
        assert!(new.busy());
        let Request::Check(current) = receive.recv().unwrap() else {
            panic!()
        };
        current.run(&mut movie);
        new.poll(&ctx);
        assert!(!new.busy());
        assert_eq!(new.progress.load(Ordering::Relaxed), 4);
        assert!(
            new.review
                .unwrap()
                .text
                .unwrap()
                .contains("loop seam excluded")
        );
        assert_eq!(movie.read(2).unwrap()[0], 80);
    }
}
