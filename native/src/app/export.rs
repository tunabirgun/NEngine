use super::*;
use std::ops::RangeInclusive;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Format {
    Still,
    Linear,
    LinearSequence,
    Sequence,
    Animated(Animation),
}

/// Keep the requested container with the job. A typed suffix must never
/// silently change the encoding selected in the export controls.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Animation {
    Apng,
    Mov,
}

impl Animation {
    pub(super) const ALL: [Self; 2] = [Self::Apng, Self::Mov];

    fn suffixes(self) -> &'static [&'static str] {
        match self {
            Self::Apng => &["png", "apng"],
            Self::Mov => &["mov"],
        }
    }

    pub(super) fn dialog(self, stem: &str) -> Option<PathBuf> {
        let name = match self {
            Self::Apng => "Animated PNG",
            Self::Mov => "Lossless QuickTime movie",
        };
        let suffixes = self.suffixes();
        FileDialog::new()
            .add_filter(name, suffixes)
            .set_file_name(format!("{stem}.{}", suffixes[0]))
            .save_file()
    }

    pub(super) fn menu_label(self) -> &'static str {
        match self {
            Self::Apng => "Save animated PNG…",
            Self::Mov => "Save lossless MOV…",
        }
    }

    pub(super) fn help(self) -> &'static str {
        match self {
            Self::Apng => {
                "Lossless animated PNG with RGBA. No audio. Some viewers show only the first frame."
            }
            Self::Mov => {
                "Lossless QuickTime movie with RGBA. No audio. Long clips and high resolutions can produce large files."
            }
        }
    }

    pub(super) fn buttons(ui: &mut Ui, enabled: bool, context: &str) -> Option<Self> {
        let mut selected = None;
        for format in Self::ALL {
            let label = match format {
                Self::Apng => "Export APNG…",
                Self::Mov => "Export MOV…",
            };
            if ui
                .add_enabled(enabled, Button::new(label))
                .on_hover_text(format!("{}\n{context}", format.help()))
                .clicked()
            {
                selected = Some(format);
            }
        }
        selected
    }
}

pub(super) struct Job {
    pub(super) done: u32,
    pub(super) total: u32,
    stop: Arc<Mutex<bool>>,
    trace_stop: Option<Arc<AtomicBool>>,
    received: mpsc::Receiver<Result<u32, String>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancel();
    }
}
impl Job {
    pub(super) fn cancel(&self) {
        // The file lock serializes cancellation with the final atomic rename.
        // The tracer checks the atomic flag between tiles of a long exposure.
        *self.stop.lock().unwrap() = true;
        if let Some(cancelled) = &self.trace_stop {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
    pub(super) fn cancelling(&self) -> bool {
        *self.stop.lock().unwrap()
    }
    pub(super) fn traced(
        gpu: &RenderState,
        mut scene: Scene,
        options: crate::trace::Options,
        frames: RangeInclusive<u32>,
        path: PathBuf,
        format: Animation,
        ctx: Context,
    ) -> Result<Self, String> {
        use crate::trace;
        options.validate()?;
        if frames.is_empty() || *frames.start() == 0 || *frames.end() > scene.end {
            return Err("Choose a frame range within the scene".into());
        }
        let total = frames.end() - frames.start() + 1;
        let (dest, replace) = files::destination(path, format.suffixes())?;
        scene.grid = false;
        let (tx, received) = mpsc::channel();
        let stop = Arc::new(Mutex::new(false));
        let file_stop = stop.clone();
        let trace_stop = Arc::new(AtomicBool::new(false));
        let cancelled = trace_stop.clone();
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        std::thread::Builder::new()
            .name("Path traced animation".into())
            .spawn(move || {
                let output = trace::Animation {
                    path: &dest,
                    replace,
                    frames,
                    cancelled: &cancelled,
                    file_stop: &file_stop,
                };
                let result =
                    trace::animation(&device, &queue, &mut scene, options, output, |done| {
                        // The last image can be ready before the encoder and file
                        // commit finish. A total count is the terminal success event.
                        if done < total {
                            let _ = tx.send(Ok(done));
                            ctx.request_repaint();
                        }
                    });
                let _ = tx.send(result.map(|()| total));
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            done: 0,
            total,
            stop,
            trace_stop: Some(trace_stop),
            received,
        })
    }
    fn animation(
        gpu: &RenderState,
        size: [u32; 2],
        timeline: [u32; 2],
        path: PathBuf,
        format: Animation,
        ctx: Context,
        mut pixels: impl FnMut(
            &mut gpu::Renderer,
            &wgpu::Device,
            &wgpu::Queue,
            u32,
        ) -> Result<Vec<u8>, String>
        + Send
        + 'static,
    ) -> Result<Self, String> {
        let (dest, replace) = files::destination(path, format.suffixes())?;
        let (tx, received) = mpsc::channel();
        let stop = Arc::new(Mutex::new(false));
        let cancelled = stop.clone();
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        let total = timeline[0];
        std::thread::Builder::new()
            .name("Animation".into())
            .spawn(move || {
                let mut renderer = gpu::Renderer::new(&device);
                let result =
                    files::animation(&dest, size, timeline, replace, &cancelled, |index| {
                        if index > 1 {
                            let _ = tx.send(Ok(index - 1));
                            ctx.request_repaint();
                        }
                        pixels(&mut renderer, &device, &queue, index)
                    });
                let _ = tx.send(result.map(|()| total));
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            done: 0,
            total,
            stop,
            trace_stop: None,
            received,
        })
    }
    fn start(
        gpu: &RenderState,
        mut scene: Scene,
        [w, h]: [u32; 2],
        dest: PathBuf,
        format: Format,
        ctx: Context,
    ) -> Result<Self, String> {
        scene.grid = false;
        if let Format::Animated(animation) = format {
            return Self::animation(
                gpu,
                [w, h],
                [scene.end, scene.fps],
                dest,
                animation,
                ctx,
                move |renderer, device, queue, index| {
                    scene.seek(index)?;
                    renderer.export_pixels(device, queue, &scene, w, h)
                },
            );
        }
        let (tx, received) = mpsc::channel();
        let stop = Arc::new(Mutex::new(false));
        let cancelled = stop.clone();
        let device = gpu.device.clone();
        let queue = gpu.queue.clone();
        let sequence = matches!(format, Format::Sequence | Format::LinearSequence);
        let linear = matches!(format, Format::Linear | Format::LinearSequence);
        let (dest, replace) = if sequence {
            (dest, false)
        } else if format == Format::Linear {
            files::destination(dest, &["exr"])?
        } else {
            files::destination(dest, &["png"])?
        };
        let total = if !sequence { 1 } else { scene.end };
        std::thread::Builder::new()
            .name("Render".into())
            .spawn(move || {
                let mut renderer = gpu::Renderer::new(&device);
                for index in 1..=total {
                    if *cancelled.lock().unwrap() {
                        let _ = tx.send(Err("Cancelled".into()));
                        ctx.request_repaint();
                        break;
                    }
                    let path = if sequence {
                        if let Err(e) = scene.seek(index) {
                            let _ = tx.send(Err(e));
                            ctx.request_repaint();
                            break;
                        }
                        let ext = if linear { "exr" } else { "png" };
                        dest.join(format!("frame-{index:05}.{ext}"))
                    } else {
                        dest.clone()
                    };
                    if sequence && path.exists() {
                        let _ = tx.send(Err(format!("{} already exists", filename(&path))));
                        ctx.request_repaint();
                        break;
                    }
                    let result = if linear {
                        renderer
                            .export_linear(&device, &queue, &scene, [w, h])
                            .and_then(|bytes| {
                                files::open_exr(
                                    &path,
                                    &bytes,
                                    [w, h],
                                    scene.transparent_background,
                                    replace,
                                    &cancelled,
                                )
                            })
                    } else {
                        renderer
                            .export_pixels(&device, &queue, &scene, w, h)
                            .and_then(|rgba| {
                                if *cancelled.lock().unwrap() {
                                    return Err("Cancelled".to_owned());
                                }
                                files::render_png(&path, &rgba, w, h, replace, &cancelled)
                            })
                    };
                    let failed = result.is_err();
                    if tx.send(result.map(|()| index)).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                    if failed {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            done: 0,
            total,
            stop,
            trace_stop: None,
            received,
        })
    }
}
impl App {
    pub(super) fn start_cut_export(
        &mut self,
        dest: PathBuf,
        format: Animation,
        cut: crate::cut::Cut,
    ) {
        if self.sequence.is_some() || self.tracing.busy() {
            self.ed.status = "A render is already running".into();
            return;
        }
        let size = self.resolution;
        let job = cut.validate().and_then(|()| {
            Job::animation(
                &self.gpu,
                size,
                [cut.frames(), cut.fps],
                dest,
                format,
                self.ctx.clone(),
                move |renderer, device, queue, index| {
                    cut.pixels(renderer, device, queue, size, index, false)
                },
            )
        });
        match job {
            Ok(job) => {
                self.sequence = Some(job);
                self.ed.status.clear();
            }
            Err(e) => self.ed.status = e,
        }
    }
    pub(super) fn start_export(&mut self, dest: PathBuf, format: Format) {
        if self.sequence.is_some() || self.tracing.busy() {
            self.ed.status = "A render is already running".into();
            return;
        }
        let scene = self.ed.state.scene.clone();
        let job = Job::start(
            &self.gpu,
            scene,
            self.resolution,
            dest,
            format,
            self.ctx.clone(),
        );
        match job {
            Ok(job) => {
                self.sequence = Some(job);
                self.ed.status.clear();
            }
            Err(e) => self.ed.status = e,
        }
    }
    pub(super) fn progress(&mut self) {
        let Some(job) = &mut self.sequence else {
            return;
        };
        loop {
            match job.received.try_recv() {
                Ok(Ok(i)) if i == job.total => {
                    self.ed.status = if i == 1 {
                        "Saved 1 frame".into()
                    } else {
                        format!("Rendered {i} frames")
                    };
                    break;
                }
                Ok(Ok(i)) => job.done = i,
                Ok(Err(e)) => {
                    self.ed.status = format!("Render stopped. {e}");
                    break;
                }
                Err(mpsc::TryRecvError::Empty) => {
                    self.ctx.request_repaint_after(Duration::from_millis(250));
                    return;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.ed.status = "Render worker stopped unexpectedly".into();
                    break;
                }
            }
        }
        self.sequence = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn animation_destinations_stay_in_the_selected_container() {
        let dir = tempfile::tempdir().unwrap();
        let name = dir.path().join("Preview");
        let choose = |format: Animation, path: PathBuf| files::destination(path, format.suffixes());
        for (format, extension, mismatch) in [
            (Animation::Apng, "png", "mov"),
            (Animation::Mov, "mov", "png"),
        ] {
            let path = name.with_extension(extension);
            assert_eq!(choose(format, name.clone()).unwrap(), (path.clone(), false));
            assert!(choose(format, name.with_extension(mismatch)).is_err());
            std::fs::write(&path, b"Existing").unwrap();
            assert!(choose(format, name.clone()).is_err());
            assert_eq!(choose(format, path.clone()).unwrap(), (path, true));
        }
        assert!(choose(Animation::Apng, name.with_extension("apng")).is_ok());
        assert!(choose(Animation::Mov, name.with_extension("apng")).is_err());
        assert!(choose(Animation::Mov, name.with_extension("MOV")).is_ok());
    }

    #[test]
    fn cancelling_a_traced_animation_stops_tiles_and_the_atomic_file_commit() {
        let (_, received) = mpsc::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        let job = Job {
            done: 0,
            total: 7,
            stop: Arc::new(Mutex::new(false)),
            trace_stop: Some(cancelled.clone()),
            received,
        };
        assert!(!job.cancelling());
        job.cancel();
        assert!(job.cancelling());
        assert!(cancelled.load(Ordering::Relaxed));
    }
}
