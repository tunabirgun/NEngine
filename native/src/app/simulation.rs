//! Bake against a private scene snapshot and commit the complete track set once.
use super::*;
mod sheets;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU32, Ordering},
    mpsc,
};

pub(super) struct Job {
    cloth: bool,
    cancelled: Arc<AtomicBool>,
    done: Arc<AtomicU32>,
    end: u32,
    generation: u64,
    frame: u32,
    received: mpsc::Receiver<Result<Scene, String>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}
impl Job {
    fn start(ed: &Editor, ctx: Context, cloth: bool) -> Result<Self, String> {
        let mut scene = ed.state.scene.clone();
        let end = scene.end;
        let (tx, received) = mpsc::sync_channel(1);
        let done = Arc::new(AtomicU32::new(0));
        let cancelled = Arc::new(AtomicBool::new(false));
        let stop = cancelled.clone();
        let count = done.clone();
        std::thread::Builder::new()
            .name("Physics bake".into())
            .spawn(move || {
                let progress = |n| {
                    count.store(n, Ordering::Relaxed);
                    !stop.load(Ordering::Relaxed)
                };
                let result = if cloth {
                    crate::cloth::bake(&mut scene, progress)
                } else {
                    crate::dynamics::bake_with(&mut scene, progress)
                }
                .and_then(|_| scene.validate())
                .map(|()| scene);
                let _ = tx.send(result);
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            cloth,
            done,
            cancelled,
            end,
            received,
            generation: ed.generation,
            frame: ed.state.scene.frame,
        })
    }
    fn apply(&self, ed: &mut Editor, result: Result<Scene, String>) {
        if self.cancelled.load(Ordering::Relaxed)
            || self.generation != ed.generation
            || self.frame != ed.state.scene.frame
        {
            ed.status = "Physics bake cancelled".into();
            return;
        }
        match result {
            Ok(scene) => {
                let before = ed.state.clone();
                ed.state.scene = scene;
                ed.record(before, false);
                ed.status = format!(
                    "Baked {} frames of {}",
                    self.end,
                    if self.cloth { "cloth" } else { "rigid physics" }
                );
            }
            Err(e) => ed.status = e,
        }
    }
}
impl App {
    pub(super) fn physics(&mut self, ui: &mut Ui) {
        if self.cloth_controls(ui) {
            return;
        }
        let before = self.ed.state.clone();
        if let Some(o) = self.ed.state.active_mut() {
            ui.strong(&o.name);
            let mut body = o.body;
            if body.ui(ui, o) {
                o.body = body;
                if let Err(e) = self.ed.state.scene.validate() {
                    self.ed.state = before;
                    self.ed.status = e;
                } else {
                    self.ed
                        .record(before, ui.input(|i| i.pointer.primary_down()));
                }
            }
        } else {
            ui.label("Select a mesh to choose a collider.");
        }
        ui.separator();
        let scene = &self.ed.state.scene;
        let total = scene.objects.iter().filter(|o| o.body.is_dynamic()).count();
        ui.label(format!(
            "{total} dynamic · {} frames · {} fps",
            scene.end, scene.fps
        ));
        ui.label("Baking starts at frame 1 and replaces transform keys on dynamic bodies. Undo restores the previous tracks.");
        if ui
            .add_enabled(total > 0, Button::new("Bake physics"))
            .clicked()
        {
            self.playing = false;
            self.ed.finish();
            match Job::start(&self.ed, self.ctx.clone(), false) {
                Ok(job) => self.baking = Some(job),
                Err(e) => self.ed.status = e,
            }
            self.ctx.request_repaint();
        }
    }
    pub(super) fn poll_bake(&mut self, ui: &mut Ui) -> bool {
        let Some(job) = self.baking.take() else {
            return false;
        };
        match job.received.try_recv() {
            Ok(result) => job.apply(&mut self.ed, result),
            Err(mpsc::TryRecvError::Disconnected) => {
                self.ed.status = "Physics worker stopped. Original keys kept.".into()
            }
            Err(mpsc::TryRecvError::Empty) => {
                let ctx = ui.ctx();
                let done = job.done.load(Ordering::Relaxed);
                let modal = Modal::new(Id::unique("Physics progress")).show(ctx, |ui| {
                    ui.set_width(310.);
                    ui.heading(if job.cloth {
                        "Baking cloth"
                    } else {
                        "Baking rigid physics"
                    });
                    ui.add(
                        ProgressBar::new(done as f32 / job.end as f32)
                            .text(format!("{done} / {} frames", job.end)),
                    );
                    ui.button("Cancel").clicked()
                });
                if modal.inner || modal.should_close() {
                    self.ed.status = "Physics bake cancelled".into();
                    ctx.request_repaint();
                } else {
                    self.baking = Some(job);
                    ctx.request_repaint_after(Duration::from_millis(70));
                }
                self.progress();
                return true;
            }
        }
        false
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scrubbing_cannot_rewind_a_job_to_a_stale_frame() {
        let mut ed = Editor::new(crate::dynamics::demo());
        let job = Job::start(&ed, Context::default(), false).unwrap();
        let result = job.received.recv_timeout(Duration::from_secs(15)).unwrap();
        ed.state.scene.seek(5).unwrap();
        job.apply(&mut ed, result);
        assert_eq!(ed.state.scene.frame, 5);
        assert!(!ed.dirty());
    }
    #[test]
    fn bake_is_one_undo_and_a_late_result_cannot_change_a_new_edit() {
        let mut ed = Editor::new(crate::dynamics::demo());
        let job = Job::start(&ed, Context::default(), false).unwrap();
        let result = job.received.recv_timeout(Duration::from_secs(15)).unwrap();
        job.apply(&mut ed, result);
        assert!(ed.dirty(), "{}", ed.status);
        ed.undo();
        assert!(!ed.dirty());
        let n = ed.state.scene.objects.len();
        job.apply(&mut ed, Ok(Scene::empty()));
        assert_eq!(ed.state.scene.objects.len(), n);
        assert!(!ed.dirty());
    }
}
