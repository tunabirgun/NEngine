//! Offline stills and animation export. A draft is never a save target.
use super::*;
use crate::trace::{self, Options};
use std::ops::RangeInclusive;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, Ordering},
    mpsc::{self, Receiver, TryRecvError},
};

const SIZES: [[u32; 2]; 7] = [
    [400, 250],
    [800, 500],
    [1280, 720],
    [1600, 1000],
    [1920, 1080],
    [1080, 1920],
    [1024, 1024],
];

#[derive(Default)]
struct Progress {
    stop: AtomicBool,
    done: AtomicU32,
    latest: Mutex<Option<Vec<u8>>>,
}

impl Progress {
    fn report(&self, done: u32, image: Option<Vec<u8>>) {
        if let Some(image) = image {
            *self.latest.lock().unwrap() = Some(image);
        }
        self.done.store(done, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy)]
struct Shot {
    transparent: bool,
    frame: u32,
    document: u64,
    generation: u64,
    options: Options,
}
impl Shot {
    fn source(self, ed: &Editor, document: u64) -> &'static str {
        if self.document != document {
            "Previous project"
        } else if self.generation != ed.generation {
            "Earlier scene state"
        } else {
            "Last render"
        }
    }
}

struct Job {
    shot: Shot,
    started: Instant,
    progress: Arc<Progress>,
    result: Receiver<Result<trace::Image, String>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.progress.stop.store(true, Ordering::Relaxed);
    }
}

struct Finished {
    shot: Shot,
    image: Arc<trace::Image>,
    elapsed: Duration,
}

impl Finished {
    fn write(
        &self,
        path: PathBuf,
        linear: bool,
        ctx: Context,
    ) -> Result<Receiver<Result<String, String>>, String> {
        let suffix = if linear { "exr" } else { "png" };
        let (path, replace) = files::destination(path, &[suffix])?;
        let size = self.shot.options.size;
        let alpha = self.shot.transparent;
        let image = self.image.clone();
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("Save traced still".into())
            .spawn(move || {
                let result = if linear {
                    files::open_exr(
                        &path,
                        &image.linear,
                        size,
                        alpha,
                        replace,
                        &Mutex::new(false),
                    )
                } else {
                    files::png(&path, &image.rgba, size[0], size[1], replace)
                };
                let _ = tx.send(result.map(|()| format!("Saved {}", filename(&path))));
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(rx)
    }
}

pub(super) struct Tracing {
    open: bool,
    document: u64,
    options: Options,
    frames: Option<RangeInclusive<u32>>,
    job: Option<Job>,
    saving: Option<Receiver<Result<String, String>>>,
    last: Option<Finished>,
    display: Option<TextureHandle>,
    status: String,
}
impl Default for Tracing {
    fn default() -> Self {
        Self {
            open: false,
            document: 0,
            options: Options {
                size: [800, 500],
                samples: 32,
                bounces: 4,
                motion_steps: 32,
                shutter: 0,
                denoise: true,
            },
            frames: None,
            job: None,
            saving: None,
            last: None,
            display: None,
            status: String::new(),
        }
    }
}

enum Action {
    Render,
    Animate(RangeInclusive<u32>, export::Animation),
    Save(bool),
}

impl Tracing {
    pub(super) fn busy(&self) -> bool {
        self.job.is_some() || self.saving.is_some()
    }

    pub(super) fn document_changed(&mut self) {
        self.document += 1;
        self.frames = None;
    }

    fn start(&mut self, ed: &Editor, gpu: &RenderState, ctx: Context) -> Result<(), String> {
        if self.busy() {
            return Err("Wait for the current render or save".into());
        }
        self.options.validate()?;
        let shot = Shot {
            transparent: ed.state.scene.transparent_background,
            frame: ed.state.scene.frame,
            document: self.document,
            generation: ed.generation,
            options: self.options,
        };
        let mut scene = ed.state.scene.clone();
        scene.grid = false;
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        let (tx, result) = mpsc::sync_channel(1);
        let progress = Arc::new(Progress::default());
        let worker = progress.clone();
        let started = Instant::now();
        std::thread::Builder::new()
            .name("Path tracing".into())
            .spawn(move || {
                let image = trace::render(
                    &device,
                    &queue,
                    &scene,
                    shot.options,
                    &worker.stop,
                    Some(&mut |done, rgba| worker.report(done, rgba)),
                );
                let _ = tx.send(image);
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        self.display = None;
        self.status.clear();
        self.job = Some(Job {
            shot,
            started,
            progress,
            result,
        });
        Ok(())
    }

    pub(super) fn poll(&mut self, ctx: &Context) {
        if let Some(rx) = &self.saving {
            self.status = match rx.try_recv() {
                Ok(Ok(message)) => message,
                Ok(Err(e)) => format!("Save failed. {e}"),
                Err(TryRecvError::Disconnected) => "Save worker stopped".into(),
                Err(TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(200));
                    return;
                }
            };
            self.saving = None;
        }
        let Some(job) = self.job.take() else { return };
        let size = job.shot.options.size;
        let stopped = job.progress.stop.load(Ordering::Relaxed);
        let result = match job.result.try_recv() {
            Ok(result) => result,
            Err(TryRecvError::Disconnected) => Err("Render worker stopped".into()),
            Err(TryRecvError::Empty) => {
                if self.open && !stopped {
                    let draft = job.progress.latest.lock().unwrap().take();
                    if let Some(bytes) = draft {
                        if bytes.len() == pixel_count(size) * 4 {
                            self.upload(ctx, size, &bytes);
                            self.status.clear();
                        } else {
                            self.status = "Incomplete preview. Waiting for the next sample.".into();
                        }
                    }
                }
                self.job = Some(job);
                ctx.request_repaint_after(Duration::from_millis(100));
                return;
            }
        };
        self.display = None;
        if stopped {
            self.status = "Render cancelled".into();
            return;
        }
        match result {
            Ok(image)
                if image.rgba.len() == 4 * pixel_count(size)
                    && image.linear.len() == 8 * pixel_count(size) =>
            {
                self.last = Some(Finished {
                    shot: job.shot,
                    image: Arc::new(image),
                    elapsed: job.started.elapsed(),
                });
                self.status.clear();
            }
            Ok(_) => self.status = "Incomplete render. Try a smaller resolution.".into(),
            Err(message) => self.status = message,
        }
    }

    fn upload(&mut self, ctx: &Context, size: [u32; 2], rgba: &[u8]) {
        let image = ColorImage::from_rgba_unmultiplied(size.map(|n| n as usize), rgba);
        if let Some(tex) = &mut self.display {
            tex.set(image, TextureOptions::LINEAR);
        } else {
            self.display = Some(ctx.load_texture("Path tracing", image, TextureOptions::LINEAR));
        }
    }

    fn set_shutter(&mut self, degrees: u32) {
        self.options.shutter = degrees.min(360);
        if self.options.shutter > 0 {
            self.options.samples = self.options.samples.max(2);
        }
    }

    // None follows the full playback range. A custom selection is clamped
    // for display and export without losing it when End is shortened.
    fn range(&self, end: u32) -> RangeInclusive<u32> {
        self.frames
            .as_ref()
            .map_or(1..=end, |r| (*r.start()).min(end)..=(*r.end()).min(end))
    }

    fn animation_controls(&mut self, ui: &mut Ui, scene: &Scene, enabled: bool) -> Option<Action> {
        let (mut first, mut last) = self.range(scene.end).into_inner();
        ui.horizontal_wrapped(|ui| {
            if !enabled {
                ui.disable();
            }
            let start = ui.add(DragValue::new(&mut first).range(1..=last).prefix("First "));
            let finish = ui.add(
                DragValue::new(&mut last)
                    .range(first..=scene.end)
                    .prefix("Last "),
            );
            if start.changed() || finish.changed() {
                self.frames = (first != 1 || last != scene.end).then_some(first..=last);
            }
            if ui
                .add_enabled(self.frames.is_some(), Button::new("All"))
                .on_hover_text("Use the full scene range")
                .clicked()
            {
                self.frames = None;
                (first, last) = (1, scene.end);
            }
            let count = last - first + 1;
            let unit = if count == 1 { "frame" } else { "frames" };
            ui.weak(format!("{count} {unit} · {} fps", scene.fps));
            export::Animation::buttons(
                ui,
                enabled,
                "Trace this range. Follow progress or cancel on the timeline.",
            )
            .map(|format| Action::Animate(first..=last, format))
        })
        .inner
    }

    fn settings(&mut self, ui: &mut Ui, ed: &Editor, available: bool) -> Option<Action> {
        let mut action = None;
        let busy = self.busy();
        let frame = self
            .job
            .as_ref()
            .map_or(ed.state.scene.frame, |j| j.shot.frame);
        let visible =
            ed.state.scene.emitter.enabled || ed.state.scene.objects.iter().any(|o| o.visible);
        ui.horizontal_wrapped(|ui| {
            ui.strong(format!("Camera · frame {frame}"));
            if self
                .job
                .as_ref()
                .map_or(ed.state.scene.transparent_background, |j| {
                    j.shot.transparent
                })
            {
                ui.label("RGBA")
                    .on_hover_text("Transparent background is enabled in Render.");
            }
            if busy {
                ui.disable();
            }
            let opts = &mut self.options;
            let label = |[w, h]: [u32; 2]| format!("{w} × {h}");
            ComboBox::from_id_salt("trace-size")
                .width(122.)
                .selected_text(label(opts.size))
                .show_ui(ui, |ui| {
                    for size in SIZES {
                        ui.selectable_value(&mut opts.size, size, label(size));
                    }
                });
            ui.add(
                DragValue::new(&mut opts.samples)
                    .range(if opts.shutter > 0 { 2..=1024 } else { 1..=1024 })
                    .prefix("Samples "),
            )
            .on_hover_text("Paths per pixel. Motion blur needs at least two samples.");
            ui.add(
                DragValue::new(&mut opts.bounces)
                    .range(1..=12)
                    .prefix("Bounces "),
            )
            .on_hover_text("Maximum number of light bounces");
            ui.checkbox(&mut opts.denoise, "Denoise")
                .on_hover_text("Filter the final image using surface color, depth and normals.");
        });
        ui.horizontal_wrapped(|ui| {
            let mut angle = self.options.shutter;
            let shutter = DragValue::new(&mut angle)
                .range(0..=360)
                .prefix("Shutter ")
                .suffix("°");
            if ui
                .add_enabled(!busy, shutter)
                .on_hover_text("0° freezes motion. 180° samples half a frame. Blur needs at least two samples.")
                .changed()
            {
                self.set_shutter(angle);
            }
            let opts = &mut self.options;
            if opts.shutter > 0 {
                let mut poses = opts.samples.min(opts.motion_steps);
                let field = DragValue::new(&mut poses).range(2..=opts.samples).prefix("Poses ");
                if ui.add_enabled(!busy, field)
                    .on_hover_text("Increase for fast motion and thin trails. Each pose can require a geometry update.")
                    .changed()
                {
                    opts.motion_steps = poses;
                }
            }
            let source = ed.state.scene.shutter;
            if ui
                .add_enabled(!busy, Button::new("Use scene"))
                .on_hover_text(format!("Copy the scene shutter of {source}° without changing the project."))
                .clicked()
            {
                self.set_shutter(source);
            }
            if ui
                .add_enabled(!busy && self.options.shutter > 0, Button::new("Off"))
                .on_hover_text("Set the path tracing shutter to 0°")
                .clicked()
            {
                self.set_shutter(0);
            }
            if let Some(job) = &self.job {
                let stopped = job.progress.stop.load(Ordering::Relaxed);
                if ui
                    .add_enabled(
                        !stopped,
                        Button::new(if stopped { "Cancelling…" } else { "Cancel" }),
                    )
                    .clicked()
                {
                    job.progress.stop.store(true, Ordering::Relaxed);
                }
            } else if ui
                .add_enabled(
                    available && !busy && visible,
                    Button::new(if self.last.is_some() {
                        "Render again"
                    } else {
                        "Render"
                    }),
                )
                .on_hover_text("Take a new snapshot of the current scene and frame")
                .clicked()
            {
                action = Some(Action::Render);
            }
        });
        let animate = ui
            .push_id(("trace-range", self.document), |ui| {
                self.animation_controls(ui, &ed.state.scene, available && !busy && visible)
            })
            .inner;
        action = action.or(animate);
        if !busy {
            ui.colored_label(
                MUTED,
                if self.options.shutter > 0 {
                    "Motion blur on · compositing off"
                } else {
                    "Motion blur off · compositing off"
                },
            );
        }
        if let Some(job) = &self.job {
            let done = job.progress.done.load(Ordering::Relaxed);
            let total = job.shot.options.samples;
            if self.document != job.shot.document {
                ui.weak("Rendering previous project");
            } else if ed.generation != job.shot.generation {
                ui.weak("Rendering earlier scene state");
            }
            ui.add(ProgressBar::new(done as f32 / total as f32).text(format!(
                "{done} / {total} samples · Shutter {}° · {:.1} s",
                job.shot.options.shutter,
                job.started.elapsed().as_secs_f32()
            )));
        } else if let Some(last) = &self.last {
            let Options {
                size: [w, h],
                samples,
                bounces,
                motion_steps,
                shutter,
                denoise,
            } = last.shot.options;
            if let Some(reason) = &last.image.denoise_error {
                ui.colored_label(
                    GOLD,
                    "Raw image · denoising failed. Both save formats use raw samples.",
                )
                .on_hover_text(reason);
            } else if denoise {
                ui.weak("Denoised");
            }
            ui.horizontal_wrapped(|ui| {
                ui.colored_label(
                    GOLD,
                    format!(
                        "{} · frame {} · {w} × {h}",
                        last.shot.source(ed, self.document),
                        last.shot.frame
                    ),
                );
                ui.colored_label(
                    GOLD,
                    format!(
                        "{samples} samples · {bounces} bounces · Shutter {shutter}°{} · {:.1} s",
                        if shutter == 0 {
                            String::new()
                        } else {
                            format!(" · {} poses", samples.min(motion_steps))
                        },
                        last.elapsed.as_secs_f32()
                    ),
                );
                for (name, linear) in [("Save PNG…", false), ("Save EXR…", true)] {
                    if ui
                        .add_enabled(available && !busy, Button::new(name))
                        .on_hover_text(if linear {
                            "Scene-linear half float. Transparent renders include premultiplied alpha."
                        } else {
                            "Display image"
                        })
                        .clicked()
                    {
                        action = Some(Action::Save(linear));
                    }
                }
            });
        }
        if !available && !busy {
            ui.label("Finish the current operation before rendering or saving.");
        } else if !visible && !busy {
            ui.label("Add or show a mesh to render the current scene.");
        }
        if !self.status.is_empty() {
            ui.colored_label(GOLD, &self.status);
        }
        action
    }

    fn window(&mut self, ctx: &Context, ed: &Editor, available: bool) -> Option<Action> {
        if !self.open {
            return None;
        }
        if self.display.is_none()
            && self.job.is_none()
            && let Some(last) = &self.last
        {
            let size = last.shot.options.size;
            let image = last.image.clone();
            self.upload(ctx, size, &image.rgba);
        }
        let mut open = true;
        let mut action = None;
        let screen = ctx.content_rect();
        Window::new("Path tracing")
            .open(&mut open)
            .collapsible(false)
            .default_width(740_f32.min(screen.width() - 54.))
            .default_height(560_f32.min(screen.height() - 90.))
            .min_width(405.)
            .min_height(295.)
            .show(ctx, |ui| {
                action = self.settings(ui, ed, available);
                let (r, _) = ui.allocate_exact_size(ui.available_size(), Sense::hover());
                let p = ui.painter_at(r);
                p.rect_filled(r, 3., INK);
                if let Some(tex) = &self.display {
                    let size = tex.resolution_vec2();
                    let rect =
                        Rect::from_center_size(r.center(), size * (r.size() / size).min_elem());
                    if self
                        .job
                        .as_ref()
                        .map(|j| j.shot.transparent)
                        .or_else(|| self.last.as_ref().map(|last| last.shot.transparent))
                        .unwrap_or(false)
                    {
                        preview::checker(&p, rect);
                    }
                    p.image(
                        tex.id(),
                        rect,
                        Rect::from_min_max(Pos2::ZERO, pos2(1., 1.)),
                        Color32::WHITE,
                    );
                } else {
                    let text = if self.job.is_some() {
                        "Preparing preview…"
                    } else {
                        "Choose settings and press Render"
                    };
                    p.text(
                        r.center(),
                        Align2::CENTER_CENTER,
                        text,
                        FontId::proportional(15.),
                        MUTED,
                    );
                }
            });
        if !open {
            self.open = false;
            self.display = None;
            return None;
        }
        action
    }
}

fn pixel_count([w, h]: [u32; 2]) -> usize {
    w as usize * h as usize
}

impl App {
    pub(super) fn open_trace(&mut self) {
        self.playing = false;
        self.tracing.open = true;
        self.ctx.request_repaint();
    }

    pub(super) fn trace_ui(&mut self, ctx: &Context) {
        if self.pending.is_some() || self.add_menu || self.library.open || self.help {
            return;
        }
        let available = !self.allow_close
            && !ctx.input(|i| i.viewport().close_requested())
            && self.sequence.is_none()
            && self.controls.gesture.is_none()
            && self.loading.is_none()
            && self.baking.is_none();
        match self.tracing.window(ctx, &self.ed, available) {
            Some(Action::Render) if available => {
                self.playing = false;
                if let Err(e) = self.tracing.start(&self.ed, &self.gpu, ctx.clone()) {
                    self.tracing.status = e;
                }
            }
            Some(Action::Animate(frames, format)) if available && !self.tracing.busy() => {
                self.playing = false;
                let first = *frames.start();
                let last = *frames.end();
                let Some(path) = format.dialog(&format!("Animation-{first:05}-{last:05}")) else {
                    return;
                };
                let scene = &self.ed.state.scene;
                let fps = scene.fps;
                match export::Job::traced(
                    &self.gpu,
                    scene.clone(),
                    self.tracing.options,
                    frames,
                    path,
                    format,
                    ctx.clone(),
                ) {
                    Ok(job) => {
                        self.sequence = Some(job);
                        self.tracing.open = false;
                        self.tracing.display = None;
                        self.tracing.status.clear();
                        self.ed.status = format!(
                            "Path tracing frames {first}–{last} at {fps} fps · Progress and Cancel on the timeline"
                        );
                    }
                    Err(e) => self.tracing.status = e,
                }
            }
            Some(Action::Save(linear)) if available && !self.tracing.busy() => {
                let Some(last) = &self.tracing.last else {
                    return;
                };
                let ext = if linear { "exr" } else { "png" };
                let Some(path) = FileDialog::new()
                    .add_filter(
                        if linear {
                            "Linear OpenEXR"
                        } else {
                            "PNG image"
                        },
                        &[ext],
                    )
                    .set_file_name(format!("Frame-{:05}.{ext}", last.shot.frame))
                    .save_file()
                else {
                    return;
                };
                match last.write(path, linear, ctx.clone()) {
                    Ok(rx) => {
                        self.tracing.saving = Some(rx);
                        self.tracing.status = "Saving…".into();
                    }
                    Err(e) => self.tracing.status = e,
                }
            }
            _ => return,
        }
        ctx.request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attach(t: &mut Tracing) -> mpsc::SyncSender<Result<trace::Image, String>> {
        let (sender, result) = mpsc::sync_channel(1);
        t.job = Some(Job {
            shot: Shot {
                transparent: false,
                frame: 7,
                generation: 0,
                document: t.document,
                options: Options {
                    size: [1, 1],
                    ..t.options
                },
            },
            started: Instant::now(),
            progress: Arc::default(),
            result,
        });
        sender
    }

    fn image() -> trace::Image {
        trace::Image {
            rgba: vec![210, 93, 0, 255],
            denoise_error: None,
            linear: [2., 0.5, 0., 1.]
                .into_iter()
                .flat_map(|x| exr::prelude::f16::from_f32(x).to_le_bytes())
                .collect(),
        }
    }

    #[test]
    fn shutter_is_independent_and_shot_settings_survive_edits() {
        let mut t = Tracing::default();
        assert_eq!(t.options.shutter, 0);
        t.options.samples = 1;
        t.set_shutter(0);
        assert_eq!(t.options.samples, 1);
        t.set_shutter(180);
        assert_eq!(t.options.samples, 2);
        let tx = attach(&mut t);
        assert_eq!(t.job.as_ref().unwrap().shot.options.shutter, 180);
        tx.send(Ok(image())).unwrap();
        t.poll(&Context::default());
        t.set_shutter(0);
        assert_eq!(t.options.shutter, 0);
        assert_eq!(t.last.as_ref().unwrap().shot.options.shutter, 180);
        t.set_shutter(361);
        assert_eq!(t.options.shutter, 360);
    }

    #[test]
    fn drafts_are_latest_only_and_incomplete_previews_recover() {
        let ctx = Context::default();
        let mut t = Tracing {
            open: true,
            ..Default::default()
        };
        let tx = attach(&mut t);
        let progress = t.job.as_ref().unwrap().progress.clone();
        progress.report(1, Some(vec![0]));
        t.poll(&ctx);
        assert!(t.display.is_none() && t.busy());
        progress.report(2, Some(vec![0; 4]));
        progress.report(3, Some(vec![1; 4]));
        progress.report(4, None);
        assert_eq!(
            progress.latest.lock().unwrap().as_deref(),
            Some(&[1; 4][..])
        );
        t.poll(&ctx);
        assert!(t.display.is_some() && t.status.is_empty() && t.last.is_none());
        assert_eq!(progress.done.load(Ordering::Relaxed), 4);
        drop(tx);
        t.poll(&ctx);
        assert!(!t.busy() && t.display.is_none() && t.last.is_none());
        assert!(t.status.contains("worker stopped"));
    }

    #[test]
    fn hidden_completion_and_late_cancellation_preserve_the_previous_still() {
        let ctx = Context::default();
        let mut t = Tracing::default();
        let tx = attach(&mut t);
        t.document_changed();
        tx.send(Ok(image())).unwrap();
        t.poll(&ctx);
        assert!(!t.busy() && t.display.is_none());
        let ed = Editor::new(Scene::empty());
        let old = t.last.as_ref().unwrap().image.clone();
        assert_eq!(
            t.last.as_ref().unwrap().shot.source(&ed, t.document),
            "Previous project"
        );
        let tx = attach(&mut t);
        t.job
            .as_ref()
            .unwrap()
            .progress
            .stop
            .store(true, Ordering::Relaxed);
        tx.send(Ok(image())).unwrap();
        t.poll(&ctx);
        assert!(t.status.contains("cancelled") && !t.busy());
        assert!(Arc::ptr_eq(&old, &t.last.as_ref().unwrap().image));
        let tx = attach(&mut t);
        let mut broken = image();
        broken.linear.clear();
        tx.send(Ok(broken)).unwrap();
        t.poll(&ctx);
        assert!(t.status.contains("Incomplete"));
        assert!(Arc::ptr_eq(&old, &t.last.as_ref().unwrap().image));
    }

    #[test]
    fn still_saves_preserve_display_and_hdr_values_and_never_clobber_inferred_paths() {
        let ctx = Context::default();
        let mut t = Tracing::default();
        attach(&mut t).send(Ok(image())).unwrap();
        t.poll(&ctx);
        let last = t.last.as_ref().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("Frame");
        for (linear, suffix) in [(false, "png"), (true, "exr")] {
            let rx = last.write(base.clone(), linear, ctx.clone()).unwrap();
            rx.recv_timeout(Duration::from_secs(10)).unwrap().unwrap();
            let path = base.with_extension(suffix);
            let bytes = std::fs::read(&path).unwrap();
            assert!(last.write(base.clone(), linear, ctx.clone()).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
        }
        assert_eq!(
            image::open(base.with_extension("png"))
                .unwrap()
                .to_rgba8()
                .into_raw(),
            image().rgba
        );
        let exr = exr::prelude::read_first_rgba_layer_from_file(
            base.with_extension("exr"),
            |_, _| [0.; 4],
            |v, _, (r, g, b, a): (f32, f32, f32, f32)| *v = [r, g, b, a],
        )
        .unwrap();
        assert_eq!(exr.layer_data.channel_data.pixels, [2., 0.5, 0., 1.]);
    }

    #[test]
    fn animation_range_follows_playback_and_resets_for_new_documents() {
        let mut tracing = Tracing::default();
        assert_eq!(tracing.range(1), 1..=1);
        assert_eq!(tracing.range(90), 1..=90);
        tracing.frames = Some(15..=73);
        assert_eq!(tracing.range(40), 15..=40);
        assert_eq!(tracing.range(8), 8..=8);
        assert_eq!(tracing.range(120), 15..=73);
        tracing.document_changed();
        assert_eq!(tracing.range(120), 1..=120);
    }

    #[test]
    fn render_is_explicit_and_blocked_for_empty_scenes_and_active_exports() {
        let mut t = Tracing {
            open: true,
            frames: Some(2..=7),
            ..Default::default()
        };
        assert_eq!(
            (t.options.size, t.options.samples, t.options.bounces),
            ([800, 500], 32, 4)
        );
        let ctx = Context::default();
        let empty = Editor::new(Scene::empty());
        let scene = Editor::new(Scene::default());
        let mut run = |label: &str, ed: &Editor, available, events| {
            let mut action = None;
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(840., 590.))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    action = t.window(ui.ctx(), ed, available);
                },
            );
            output.textures_delta.clear();
            let button = output.shapes.iter().find_map(|s| match &s.shape {
                Shape::Text(text) if text.galley.text() == label => {
                    Some(text.visual_bounding_rect().center())
                }
                _ => None,
            });
            (button, action)
        };
        assert!(run("Render", &empty, true, vec![]).1.is_none());
        for label in ["Render", "Export APNG…", "Export MOV…"] {
            for (ed, available, enabled) in [
                (&empty, true, false),
                (&scene, false, false),
                (&scene, true, true),
            ] {
                let (button, action) = run(label, ed, available, vec![]);
                assert!(action.is_none());
                let pos = button.unwrap();
                let press = |pressed| Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed,
                    modifiers: Modifiers::NONE,
                };
                assert!(
                    run(
                        label,
                        ed,
                        available,
                        vec![Event::PointerMoved(pos), press(true)]
                    )
                    .1
                    .is_none()
                );
                let action = run(label, ed, available, vec![press(false)]).1;
                match (enabled, label, action) {
                    (false, _, None) | (true, "Render", Some(Action::Render)) => {}
                    (
                        true,
                        "Export APNG…",
                        Some(Action::Animate(range, export::Animation::Apng)),
                    )
                    | (true, "Export MOV…", Some(Action::Animate(range, export::Animation::Mov))) =>
                    {
                        assert_eq!(range, 2..=7)
                    }
                    _ => panic!("Unexpected action from {label}, enabled={enabled}"),
                }
            }
        }
    }
}
