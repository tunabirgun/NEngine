//! Decode and prefilter away from the editor thread. Dropping a pending
//! import preserves the previous world, even if another project is opened.
use super::*;
use crate::environment::{Environment, Panorama, presets};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, TryRecvError},
};

pub(super) struct Job {
    rx: Receiver<Result<Option<Environment>, String>>,
    saving: bool,
    stop: Arc<AtomicBool>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
impl Job {
    fn start(
        ctx: Context,
        saving: bool,
        task: impl FnOnce(&AtomicBool) -> Result<Option<Environment>, String> + Send + 'static,
    ) -> Result<Self, String> {
        let (tx, rx) = mpsc::sync_channel(1);
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        std::thread::Builder::new()
            .name("Panorama".into())
            .spawn(move || {
                let _ = tx.send(task(&cancelled));
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { rx, saving, stop })
    }
}
enum Source {
    Studio,
    Coast,
    File(PathBuf),
}
pub(super) fn controls(
    ui: &mut Ui,
    scene: &mut Scene,
    job: &mut Option<Job>,
    status: &mut String,
) -> bool {
    ui.separator();
    ui.strong("Environment");
    let mut changed = false;
    let mut source = None;
    ui.horizontal_wrapped(|ui| {
        if ui.button("Softboxes").clicked() {
            source = Some(Source::Studio);
        }
        if ui.button("Coast").clicked() {
            source = Some(Source::Coast);
        }
        if ui
            .button("Load…")
            .on_hover_text("Use a 2 × 1 latitude-longitude panorama")
            .clicked()
            && let Some(path) = FileDialog::new()
                .add_filter("Panorama", &["exr", "jpg", "jpeg", "png"])
                .pick_file()
        {
            source = Some(Source::File(path));
        }
    });
    if let Some(source) = source {
        let result = Job::start(ui.ctx().clone(), false, move |stop| {
            let map = match source {
                Source::Studio => presets::studio(),
                Source::Coast => presets::coast(),
                Source::File(path) => Panorama::load(&path)?,
            };
            let world = Environment::new(map);
            world.validate()?;
            if stop.load(Ordering::Relaxed) {
                return Err("Environment load cancelled".into());
            }
            world.prepare();
            Ok(Some(world))
        });
        match result {
            Ok(j) => *job = Some(j),
            Err(e) => *status = e,
        }
    }
    let Some(env) = &mut scene.environment else {
        ui.weak("Light the scene with a panorama or use Ambient below.");
        return false;
    };
    ui.weak(format!(
        "{} × {}  ·  replaces ambient light",
        env.map().width(),
        env.map().height()
    ));
    changed |= ui
        .add(
            Slider::new(&mut env.strength, 0.0..=64.)
                .logarithmic(true)
                .smallest_positive(0.01)
                .text("Strength"),
        )
        .changed();
    changed |= ui
        .add(
            Slider::new(&mut env.rotation, -360.0..=360.)
                .suffix("°")
                .text("Rotation"),
        )
        .changed();
    changed |= ui
        .checkbox(&mut env.visible, "Show background")
        .on_hover_text(
            "Hide the panorama from the camera while keeping its lighting and reflections",
        )
        .changed();
    let remove = ui
        .horizontal_wrapped(|ui| {
            if ui
                .button("Save map…")
                .on_hover_text("Save the original linear panorama without rotation or strength")
                .clicked()
                && let Some(path) = FileDialog::new()
                    .add_filter("OpenEXR", &["exr"])
                    .set_file_name("Environment.exr")
                    .save_file()
            {
                let result = files::destination(path, &["exr"]).and_then(|(path, overwrite)| {
                    let snapshot = env.clone();
                    Job::start(ui.ctx().clone(), true, move |_| {
                        snapshot.map().save_exr(&path, overwrite)?;
                        Ok(None)
                    })
                });
                match result {
                    Ok(j) => *job = Some(j),
                    Err(e) => *status = e,
                }
            }
            ui.button("Remove map").clicked()
        })
        .inner;
    if remove {
        scene.environment = None;
        changed = true;
    }
    changed
}

impl App {
    pub(super) fn poll_panorama(&mut self, ui: &mut Ui) -> bool {
        let Some(job) = self.panorama.take() else {
            return false;
        };
        match job.rx.try_recv() {
            Ok(_) if job.stop.load(Ordering::Relaxed) => {
                self.ed.status = "Environment load cancelled".into()
            }
            Ok(Ok(Some(env))) => {
                self.ed.status = "Panorama loaded".into();
                self.ed.change(|s| s.scene.environment = Some(env));
            }
            Ok(Ok(None)) => self.ed.status = "Saved linear panorama".into(),
            Ok(Err(e)) => self.ed.status = e,
            Err(TryRecvError::Disconnected) => self.ed.status = "Panorama worker stopped".into(),
            Err(TryRecvError::Empty) => {
                let ctx = ui.ctx();
                let modal = Modal::new(Id::unique("Environment processing")).show(ctx, |ui| {
                    ui.heading(if job.saving {
                        "Saving environment"
                    } else {
                        "Preparing environment"
                    });
                    ui.spinner();
                    if job.stop.load(Ordering::Relaxed) {
                        ui.label("Cancelling…");
                        false
                    } else {
                        !job.saving && ui.button("Cancel").clicked()
                    }
                });
                if !job.saving && (modal.inner || modal.should_close()) {
                    job.stop.store(true, Ordering::Relaxed);
                }
                // Wait for the worker to release its buffers before accepting
                // another full-size map. Do not stack cancelled prefilters.
                self.panorama = Some(job);
                ctx.request_repaint_after(Duration::from_millis(80));
                return true;
            }
        }
        false
    }
}
