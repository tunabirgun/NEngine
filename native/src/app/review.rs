use super::*;
use std::sync::mpsc;

pub(super) struct Review {
    generation: u64,
    looped: bool,
    result: Option<String>,
    receiver: mpsc::Receiver<String>,
}

impl App {
    pub(super) fn check_motion(&mut self, looped: bool) {
        if self.review.as_ref().is_some_and(|r| r.result.is_none()) {
            return;
        }
        self.playing = false;
        let (sender, receiver) = mpsc::channel();
        let scene = self.ed.state.scene.clone();
        let ctx = self.ctx.clone();
        match std::thread::Builder::new()
            .name("Motion check".into())
            .spawn(move || {
                let text =
                    crate::motion_check::check(&scene, looped).map_or_else(|e| e, |r| r.text());
                let _ = sender.send(text);
                ctx.request_repaint();
            }) {
            Ok(_) => {
                self.review = Some(Review {
                    generation: self.ed.generation,
                    looped,
                    result: None,
                    receiver,
                })
            }
            Err(e) => self.ed.status = e.to_string(),
        }
    }
    pub(super) fn motion_report(&mut self, ctx: &Context) {
        let Some(review) = &mut self.review else {
            return;
        };
        if review.result.is_none() {
            match review.receiver.try_recv() {
                Ok(result) => review.result = Some(result),
                Err(mpsc::TryRecvError::Disconnected) => {
                    review.result = Some("Motion check interrupted".into())
                }
                Err(mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(100))
                }
            }
        }
        let mut open = true;
        let mut repeat = false;
        Window::new(if review.looped {
            "Loop check"
        } else {
            "Motion check"
        })
        .open(&mut open)
        .default_width(495.)
        .resizable(true)
        .show(ctx, |ui| {
            if review.generation != self.ed.generation {
                ui.colored_label(GOLD, "Scene changed since these checks ran.");
            }
            if let Some(result) = &review.result {
                ScrollArea::vertical().max_height(380.).show(ui, |ui| {
                    for line in result.lines() {
                        if line.starts_with("FAIL")
                            || line.starts_with("REVIEW")
                            || line.starts_with("Motion FAIL")
                        {
                            ui.colored_label(GOLD, line);
                        } else if line.starts_with("Motion PASS") {
                            ui.strong(line);
                        } else {
                            ui.label(line);
                        }
                    }
                });
                ui.separator();
                repeat = ui.button("Check again").clicked();
            } else {
                ui.spinner();
                ui.label("Checking animation tracks…");
            }
        });
        let looped = review.looped;
        if !open {
            self.review = None;
        } else if repeat {
            self.check_motion(looped);
        }
    }
}
