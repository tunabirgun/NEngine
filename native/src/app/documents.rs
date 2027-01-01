//! Native open requests, deferred while another operation owns the workspace.
use super::*;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
    mpsc::{self, TryRecvError},
};

pub(super) enum Opened {
    Project(Box<Document>),
    Movie(Box<player::Player>),
}

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Project,
    Sequence,
    Movie,
}

impl Kind {
    fn accepts(self, path: &Path) -> bool {
        let ext = files::extension(path);
        match self {
            Self::Movie => ext == "mov",
            Self::Sequence => ext == "noeticcut",
            Self::Project => matches!(ext.as_str(), "noetic" | "json" | "glb"),
        }
    }
    fn picker(self) -> FileDialog {
        let dialog = FileDialog::new();
        match self {
            Self::Project => dialog.add_filter(
                "NoeticEngine project or GLB scene",
                &["noetic", "json", "glb"],
            ),
            Self::Sequence => dialog.add_filter("Shot sequence", &["noeticcut"]),
            Self::Movie => dialog.add_filter("NoeticEngine lossless movie", &["mov"]),
        }
    }
}

pub(super) struct Wait {
    kind: Kind,
    name: String,
    started: Instant,
    wrong_type: bool,
}

pub(super) enum Decision {
    Wait,
    Cancel,
    Choose(PathBuf),
}

impl Wait {
    pub(super) fn new(path: &Path, kind: Kind) -> Self {
        Self {
            kind,
            name: filename(path),
            started: Instant::now(),
            wrong_type: false,
        }
    }
    pub(super) fn show(&mut self, ctx: &Context) -> Decision {
        let modal = Modal::new(Id::unique("Open document")).show(ctx, |ui| {
            ui.set_max_width(390.);
            ui.horizontal(|ui| {
                ui.spinner();
                ui.label(format!("Opening {}", self.name));
            });
            if self.started.elapsed() >= Duration::from_millis(1500) {
                ui.label("Still waiting. Select the file in the system picker to retry.");
                if ui.button("Choose file…").clicked()
                    && let Some(path) = self.kind.picker().pick_file()
                {
                    if self.kind.accepts(&path) {
                        return Decision::Choose(path);
                    }
                    self.wrong_type = true;
                }
                if self.wrong_type {
                    ui.label("Choose the same type of file to retry.");
                }
            }
            if ui.button("Cancel").clicked() {
                Decision::Cancel
            } else {
                Decision::Wait
            }
        });
        if modal.should_close() {
            Decision::Cancel
        } else {
            modal.inner
        }
    }
}

// Closing a dialog drops its receiver, but a blocked OS read can outlive it.
// Bound outstanding attempts, including abandoned ones.
#[derive(Default)]
pub(super) struct Readers(Arc<AtomicUsize>);
pub(super) struct Permit(Arc<AtomicUsize>);
impl Readers {
    pub(super) fn acquire(&self) -> Result<Permit, String> {
        let ticket = Permit(self.0.clone());
        if self.0.fetch_add(1, Ordering::Relaxed) >= 4 {
            return Err(
                "Previous file requests are still waiting. Try again after they finish.".into(),
            );
        }
        Ok(ticket)
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

pub(super) struct OpenJob {
    wait: Wait,
    pub(super) received: mpsc::Receiver<Result<Opened, String>>,
}
impl OpenJob {
    pub(super) fn start(
        path: PathBuf,
        ctx: Context,
        fps: u32,
        clip: usize,
        readers: &Readers,
    ) -> Result<Self, String> {
        let kind = if files::extension(&path) == "mov" {
            Kind::Movie
        } else {
            Kind::Project
        };
        let wait = Wait::new(&path, kind);
        let permit = readers.acquire()?;
        let (tx, received) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("Open document".into())
            .spawn(move || {
                let result = match kind {
                    Kind::Movie => {
                        player::Player::open(ctx.clone(), path).map(|v| Opened::Movie(Box::new(v)))
                    }
                    _ => App::document(path, fps, clip).map(|v| Opened::Project(Box::new(v))),
                };
                drop(permit);
                if tx.send(result).is_ok() {
                    ctx.request_repaint();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { wait, received })
    }
}

fn offer(files: &mut Vec<PathBuf>, paths: impl IntoIterator<Item = PathBuf>) {
    for path in paths {
        if files.len() >= crate::DOCUMENT_LIMIT {
            break;
        }
        if !files.contains(&path) {
            files.push(path);
        }
    }
}

impl App {
    pub(super) fn begin_read(&mut self, path: PathBuf) {
        self.playing = false;
        match OpenJob::start(
            path,
            self.ctx.clone(),
            self.import_fps,
            self.import_clip,
            &self.cuts.readers,
        ) {
            Ok(job) => self.loading = Some(job),
            Err(e) => self.ed.status = e,
        }
        self.ctx.request_repaint();
    }

    pub(super) fn poll_read(&mut self, ui: &mut Ui) -> bool {
        let Some(mut job) = self.loading.take() else {
            return false;
        };
        let ctx = ui.ctx().clone();
        match job.received.try_recv() {
            Ok(Ok(Opened::Project(document))) => self.replace_document(*document),
            Ok(Ok(Opened::Movie(player))) => self.player = Some(*player),
            Ok(Err(e)) => self.ed.status = e,
            Err(TryRecvError::Disconnected) => self.ed.status = "Unable to open the file".into(),
            Err(TryRecvError::Empty) => {
                CentralPanel::default().show(ui, |ui| {
                    ui.centered_and_justified(|ui| ui.heading("NoeticEngine"));
                });
                match job.wait.show(&ctx) {
                    Decision::Wait => {
                        self.loading = Some(job);
                        return true;
                    }
                    Decision::Cancel => self.ed.status = "Opening cancelled".into(),
                    Decision::Choose(path) => {
                        // Only a fresh receiver can replace the current document.
                        drop(job);
                        self.begin_read(path);
                    }
                }
            }
        }
        // A key or click submitted while loading belongs to the modal.
        ctx.request_repaint();
        true
    }

    pub(super) fn open_path(&mut self, path: PathBuf) {
        self.playing = false;
        match files::extension(&path).as_str() {
            "noeticcut" => {
                self.cuts_open = true;
                self.cuts.request_open(path);
            }
            "mov" => self.begin_read(path),
            "obj" if self.cuts_open => {
                self.ed.status = "Return to the 3D workspace before appending OBJ geometry".into()
            }
            "obj" => self.import(&path),
            "noetic" | "json" | "glb" => {
                if self.cuts_open {
                    self.cuts.leave();
                    self.cuts_open = false;
                }
                self.request(Pending::Open(path));
            }
            _ => self.ed.status = "Choose a project, shot sequence, MOV, GLB or OBJ file".into(),
        }
        self.ctx.request_repaint();
    }

    pub(super) fn collect_files(&mut self, ctx: &Context) {
        offer(&mut self.offered, self.incoming.try_iter());
        ctx.input(|i| {
            offer(
                &mut self.offered,
                i.raw.dropped_files.iter().map(|f| f.path().to_path_buf()),
            )
        });
    }

    pub(super) fn dispatch_files(&mut self, ctx: &Context) -> bool {
        if self.offered.is_empty() || self.allow_close {
            return false;
        }
        if self.pending.is_some()
            || self.cuts.blocked()
            || self.loading.is_some()
            || self.sequence.is_some()
            || self.tracing.busy()
            || self.player.is_some()
            || self.library.open
            || self.add_menu
            || self.separate_menu
            || self.help
            || self.review.is_some()
            || self.sweep.is_some()
            || self.profile.is_some()
            || self.flight.is_some()
            || self.motion_array.is_some()
            || self.boolean.is_some()
            || self.typesetter.is_some()
            || self.controls.gesture.is_some()
            || self.controls.marquee.is_some()
            || self.controls.sculpt_drag.is_some()
            || self.drag_key.is_some()
            || Popup::is_any_open(ctx)
        {
            ctx.request_repaint_after(Duration::from_millis(250));
            return false;
        }
        if !self.choosing && ctx.input(|i| i.pointer.any_down() || i.pointer.any_released()) {
            ctx.request_repaint_after(Duration::from_millis(100));
            return false;
        }
        if self.offered.len() == 1 {
            let path = self.offered.remove(0);
            self.open_path(path);
            return true;
        }
        self.choosing = true;
        let selection = Modal::new(Id::unique("Choose a document")).show(ctx, |ui| {
            ui.heading("Choose one document to open");
            if self.offered.len() == crate::DOCUMENT_LIMIT {
                ui.weak(format!(
                    "Showing the first {} files.",
                    crate::DOCUMENT_LIMIT
                ));
            }
            ui.set_max_width(530.);
            let chosen = ScrollArea::vertical()
                .max_height(320.)
                .show(ui, |ui| {
                    self.offered.iter().position(|path| {
                        ui.button(filename(path))
                            .on_hover_text(path.display().to_string())
                            .clicked()
                    })
                })
                .inner;
            (chosen, ui.button("Cancel").clicked())
        });
        if let Some(index) = selection.inner.0 {
            let path = self.offered.remove(index);
            self.choosing = false;
            self.offered.clear();
            self.open_path(path);
        } else if selection.inner.1 || selection.should_close() {
            self.choosing = false;
            self.offered.clear();
            ctx.request_repaint();
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooser_preserves_distinct_names_and_order_without_flooding_the_ui() {
        let mut files = Vec::new();
        let first = PathBuf::from("one/A.noetic");
        let second = PathBuf::from("two/A.noetic");
        offer(&mut files, [first.clone(), second.clone(), first.clone()]);
        assert_eq!(files, [first, second]);
        offer(
            &mut files,
            (0..100).map(|i| PathBuf::from(format!("{i}.noeticcut"))),
        );
        assert_eq!(files.len(), crate::DOCUMENT_LIMIT);
    }

    #[test]
    fn recovery_cannot_change_the_pending_document_kind() {
        for (name, project, sequence, movie) in [
            ("Still.Noetic", true, false, false),
            ("Model.glb", true, false, false),
            ("Clip.noeticcut", false, true, false),
            ("Preview.MOV", false, false, true),
            ("Mesh.obj", false, false, false),
            ("Movie.mov.noetic", true, false, false),
        ] {
            let path = Path::new(name);
            assert_eq!(Kind::Project.accepts(path), project);
            assert_eq!(Kind::Sequence.accepts(path), sequence);
            assert_eq!(Kind::Movie.accepts(path), movie);
        }
    }

    #[test]
    fn abandoned_requests_stay_bounded_and_slots_reopen() {
        let readers = Readers::default();
        let mut slots = (0..4)
            .map(|_| readers.acquire().unwrap())
            .collect::<Vec<_>>();
        assert!(readers.acquire().is_err());
        assert!(readers.acquire().is_err());
        slots.pop();
        let _next = readers.acquire().unwrap();
        assert!(readers.acquire().is_err());
    }

    #[test]
    fn late_result_after_cancel_cannot_become_the_next_document() {
        let (old, received) = mpsc::sync_channel(1);
        let stale = OpenJob {
            wait: Wait::new(Path::new("Old.noetic"), Kind::Project),
            received,
        };
        drop(stale);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Next.noetic");
        files::save(&Scene::default(), &path, false).unwrap();
        let current =
            OpenJob::start(path.clone(), Context::default(), 24, 1, &Readers::default()).unwrap();
        assert!(old.send(Err("Late error".into())).is_err());
        let Opened::Project(doc) = current
            .received
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
        else {
            panic!("Expected a project")
        };
        assert_eq!(doc.1, Some(path));
        assert!(!doc.0.dirty());
    }
}
