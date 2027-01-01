//! The edit is independent of the open 3D project. Versions share source media.
use super::*;
use crate::cut::{Clip, Cut};
use std::{
    collections::HashSet,
    sync::{Arc, mpsc},
};

mod overlays;
mod panels;
mod preview;
#[cfg(test)]
mod tests;

#[derive(Clone)]
struct Version {
    cut: Cut,
    selected: usize,
    layer: usize,
    frame: u32,
    id: u64,
}

impl Default for Version {
    fn default() -> Self {
        Self {
            cut: Cut::default(),
            selected: 0,
            layer: 0,
            frame: 1,
            id: 0,
        }
    }
}

impl Version {
    fn len(&self) -> u32 {
        if self.cut.clips.is_empty() {
            0
        } else {
            self.cut.frames()
        }
    }

    fn index_at(&self, frame: u32) -> usize {
        (0..self.cut.clips.len())
            .rev()
            .find(|&i| self.cut.start(i) <= frame)
            .unwrap_or(0)
    }

    fn select(&mut self, index: usize) {
        self.selected = index;
        self.frame = self.cut.start(index);
    }

    fn trim_history(&self, history: &mut Vec<Version>) {
        // Keep at most two additional sources on each history stack.
        let mut sources: HashSet<_> = self.cut.sources().map(|c| Arc::as_ptr(&c.scene)).collect();
        let limit = sources.len() + 2;
        let mut keep = 0;
        for version in history.iter().rev().take(32) {
            sources.extend(version.cut.sources().map(|c| Arc::as_ptr(&c.scene)));
            if sources.len() > limit {
                break;
            }
            keep += 1;
        }
        history.drain(..history.len() - keep);
    }
}

enum Replace {
    Open(PathBuf),
    Clear,
    Quit,
}
enum Action {
    Return,
    Open,
    Clear,
    Save(bool),
    Add,
    AddLayer,
    Snapshot,
    SnapshotLayer,
    Export(export::Animation),
}

enum Loaded {
    Sequence(PathBuf, Cut),
    Source(Clip),
    Layer(Clip),
}
enum Read {
    Sequence(PathBuf),
    Scene(PathBuf),
    Snapshot(Clip),
    Layer(PathBuf),
    SnapshotLayer(Clip),
}

#[derive(Default)]
pub(super) struct Cuts {
    current: Version,
    overlays: bool,
    undo: Vec<Version>,
    redo: Vec<Version>,
    serial: u64,
    saved: u64,
    path: Option<PathBuf>,
    pending: Option<Replace>,
    pub(super) readers: documents::Readers,
    wait: Option<documents::Wait>,
    loading: Option<mpsc::Receiver<Result<Loaded, String>>>,
    playing: Option<(Instant, u32)>,
    dragging: bool,
    preview: preview::Preview,
}

impl Cuts {
    pub(super) fn opening(ctx: Context, path: PathBuf) -> Result<Self, String> {
        let mut cuts = Self::default();
        cuts.read(ctx, Read::Sequence(path))?;
        Ok(cuts)
    }
    pub(super) fn blocked(&self) -> bool {
        self.pending.is_some() || self.reading() || self.dragging
    }
    pub(super) fn request_open(&mut self, path: PathBuf) {
        self.playing = None;
        self.dragging = false;
        self.pending = Some(Replace::Open(path));
    }
    pub(super) fn reading(&self) -> bool {
        self.loading.is_some()
    }
    #[cfg(test)]
    pub(super) fn from_cut(cut: Cut, path: PathBuf) -> Self {
        let mut cuts = Self::default();
        cuts.reset(cut, Some(path));
        cuts
    }

    pub(super) fn leave(&mut self) {
        self.playing = None;
        self.preview = Default::default();
        self.dragging = false;
        self.loading = None;
        self.wait = None;
        self.pending = None;
    }

    pub(super) fn dirty(&self) -> bool {
        !self.current.cut.clips.is_empty() && self.current.id != self.saved
    }

    pub(super) fn request_close(&mut self) {
        self.playing = None;
        self.loading = None;
        self.pending = Some(Replace::Quit);
    }

    fn reset(&mut self, cut: Cut, path: Option<PathBuf>) {
        self.serial += 1;
        self.current = Version {
            cut,
            id: self.serial,
            ..Version::default()
        };
        self.saved = self.serial;
        self.overlays = false;
        self.path = path;
        self.undo.clear();
        self.redo.clear();
        self.playing = None;
        self.dragging = false;
        self.preview = Default::default();
    }

    fn commit(&mut self, mut next: Version, drag: bool) -> Result<(), String> {
        next.cut.normalize();
        next.cut.validate_layers()?;
        next.layer = next.layer.min(next.cut.layers.len().saturating_sub(1));
        if next.len() > 100_000 {
            return Err(
                "Sequence exceeds 100,000 frames. Trim a shot or increase its speed.".into(),
            );
        }
        next.frame = next.frame.clamp(1, next.len().max(1));
        self.serial += 1;
        next.id = self.serial;
        let old = std::mem::replace(&mut self.current, next);
        if !drag || !self.dragging {
            self.undo.push(old);
            self.current.trim_history(&mut self.undo);
        }
        self.redo.clear();
        self.playing = None;
        self.dragging = drag;
        Ok(())
    }

    fn history(&mut self, redo: bool) {
        let (from, to) = if redo {
            (&mut self.redo, &mut self.undo)
        } else {
            (&mut self.undo, &mut self.redo)
        };
        if let Some(version) = from.pop() {
            to.push(std::mem::replace(&mut self.current, version));
            self.current.trim_history(to);
            self.current.trim_history(from);
            self.playing = None;
            self.dragging = false;
        }
    }

    fn append_admitted(&mut self, clip: Clip) -> Result<(), String> {
        let mut next = self.current.clone();
        next.cut.clips.push(clip);
        next.cut.normalize();
        next.select(next.cut.clips.len() - 1);
        self.commit(next, false)?;
        self.overlays = false;
        Ok(())
    }

    fn append_layer(&mut self, clip: Clip) -> Result<(), String> {
        if self.current.cut.clips.is_empty() {
            return Err("Add a base shot first".into());
        }
        let mut next = self.current.clone();
        next.layer = next.cut.layers.len();
        next.cut.layers.push(crate::cut::Layer {
            clip,
            settings: crate::cut::LayerSettings {
                start: next.frame,
                ..Default::default()
            },
        });
        self.commit(next, false)?;
        self.overlays = true;
        Ok(())
    }

    fn seek(&mut self, frame: u32) {
        self.playing = None;
        let v = &mut self.current;
        v.frame = frame.clamp(1, v.len().max(1));
        v.selected = v.index_at(v.frame);
    }

    fn toggle(&mut self) {
        if self.playing.take().is_none() && self.current.len() > 1 {
            if self.current.frame == self.current.len() {
                self.seek(1);
            }
            self.playing = Some((Instant::now(), self.current.frame));
        }
    }

    fn tick(&mut self, ctx: &Context) {
        if let Some((start, first)) = self.playing {
            let fps = f64::from(self.current.cut.fps);
            let elapsed = start.elapsed().as_secs_f64() * fps;
            let frame = first.saturating_add(elapsed as u32);
            if frame >= self.current.len() {
                self.seek(self.current.len());
            } else {
                self.current.frame = frame;
                self.current.selected = self.current.index_at(frame);
                ctx.request_repaint_after(Duration::from_secs_f64((1. - elapsed.fract()) / fps));
            }
        }
    }

    fn read(&mut self, ctx: Context, read: Read) -> Result<(), String> {
        let permit = self.readers.acquire()?;
        self.wait = if let Read::Sequence(path) = &read {
            Some(documents::Wait::new(path, documents::Kind::Sequence))
        } else {
            None
        };
        let (tx, rx) = mpsc::sync_channel(1);
        let cut = self.current.cut.clone();
        std::thread::Builder::new()
            .name("Read shots".into())
            .spawn(move || {
                let admit = |clip: Clip| cut.admit_clip(&clip).map(|_| Loaded::Source(clip));
                let overlay = |clip: Clip| cut.admit_layer(&clip).map(|_| Loaded::Layer(clip));
                let result = match read {
                    Read::Layer(path) => Clip::load_source(&path).and_then(overlay),
                    Read::SnapshotLayer(clip) => overlay(clip),
                    Read::Sequence(path) => Cut::load(&path).map(|cut| Loaded::Sequence(path, cut)),
                    Read::Scene(path) => Clip::load_source(&path).and_then(admit),
                    Read::Snapshot(clip) => admit(clip),
                };
                drop(permit);
                let _ = tx.send(result);
                ctx.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        self.loading = Some(rx);
        Ok(())
    }

    fn poll(&mut self, ctx: &Context, status: &mut String) -> bool {
        let Some(rx) = &self.loading else {
            return false;
        };
        match rx.try_recv() {
            Ok(Ok(Loaded::Sequence(path, cut))) => {
                *status = format!("Opened {}", filename(&path));
                self.reset(cut, Some(path));
            }
            Ok(Ok(Loaded::Layer(clip))) => {
                *status = self.append_layer(clip).err().unwrap_or_default();
            }
            Ok(Ok(Loaded::Source(clip))) => {
                *status = self.append_admitted(clip).err().unwrap_or_default()
            }
            Ok(Err(e)) => *status = e,
            Err(mpsc::TryRecvError::Disconnected) => *status = "Unable to open the file".into(),
            Err(mpsc::TryRecvError::Empty) => {
                if let Some(wait) = &mut self.wait {
                    match wait.show(ctx) {
                        documents::Decision::Wait => return true,
                        documents::Decision::Cancel => {
                            self.loading = None;
                            *status = "Opening cancelled".into();
                        }
                        documents::Decision::Choose(path) => {
                            self.loading = None;
                            if let Err(e) = self.read(ctx.clone(), Read::Sequence(path)) {
                                *status = e;
                            }
                        }
                    }
                    ctx.request_repaint();
                    return true;
                }
                let modal = Modal::new(Id::unique("Opening shots")).show(ctx, |ui| {
                    ui.spinner();
                    ui.label("Opening shots…");
                    ui.button("Cancel").clicked()
                });
                if modal.inner || modal.should_close() {
                    self.loading = None;
                    ctx.request_repaint();
                }
                return true;
            }
        }
        self.loading = None;
        self.wait = None;
        false
    }

    fn save(&mut self, save_as: bool, status: &mut String) -> bool {
        let path = if let Some(path) = &self.path
            && !save_as
        {
            path.clone()
        } else {
            let name = self
                .path
                .as_deref()
                .map(filename)
                .unwrap_or_else(|| "Sequence.noeticcut".into());
            let Some(path) = FileDialog::new()
                .add_filter("Shot sequence", &["noeticcut"])
                .set_file_name(name)
                .save_file()
            else {
                return false;
            };
            path
        };
        let (path, replace) = match files::destination(path, &["noeticcut"]) {
            Ok(dest) => dest,
            Err(message) => {
                *status = message;
                return false;
            }
        };
        match self.current.cut.save(&path, replace) {
            Ok(()) => {
                self.saved = self.current.id;
                self.dragging = false;
                *status = format!("Saved {}", filename(&path));
                self.path = Some(path);
                true
            }
            Err(e) => {
                *status = e;
                false
            }
        }
    }

    fn confirm(&mut self, ctx: &Context, status: &mut String) -> Option<Replace> {
        self.pending.as_ref()?;
        if self.dirty() {
            let modal = Modal::new(Id::unique("Confirm cut")).show(ctx, |ui| {
                ui.heading("Save sequence changes?");
                ui.label("Discarding loses unsaved shot edits. The 3D project stays separate.");
                ui.horizontal(|ui| {
                    if ui.button("Save").clicked() && self.save(false, status) {
                        return Some(true);
                    }
                    if ui.button("Discard").clicked() {
                        return Some(true);
                    }
                    if ui.button("Cancel").clicked() {
                        return Some(false);
                    }
                    None
                })
                .inner
            });
            if modal.should_close() || modal.inner == Some(false) {
                self.pending = None;
                ctx.request_repaint();
                return None;
            }
            if modal.inner != Some(true) {
                return None;
            }
        }
        self.pending.take()
    }
}

fn shot_name(path: &Path) -> String {
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

impl App {
    pub(super) fn cuts_ui(&mut self, ui: &mut Ui) {
        let ctx = ui.ctx().clone();
        self.playing = false;
        if self.cuts.loading.is_some() {
            if self.cuts.poll(&ctx, &mut self.ed.status) {
                return;
            }
            // Events in this batch belonged to the previous edit or the loading modal.
            ui.disable();
            ctx.request_repaint();
        }
        let title = format!(
            "{}{} · Shot sequencer — NoeticEngine",
            if self.cuts.dirty() { "* " } else { "" },
            self.cuts
                .path
                .as_deref()
                .map(filename)
                .unwrap_or_else(|| "Untitled".into())
        );
        if self.last_title != title {
            ctx.send_viewport_cmd(ViewportCommand::Title(title.clone()));
            self.last_title = title;
        }
        let action = self.cuts.panels(
            ui,
            &self.gpu,
            self.resolution,
            self.sequence.as_ref(),
            &mut self.ed.status,
        );
        if let Some(action) = action {
            self.cuts.playing = None;
            self.cuts.dragging = false;
            match action {
                Action::Return => {
                    self.cuts_open = false;
                    self.cuts.leave();
                }
                Action::Clear => self.cuts.pending = Some(Replace::Clear),
                Action::Open => {
                    if let Some(path) = FileDialog::new()
                        .add_filter("Shot sequence", &["noeticcut"])
                        .pick_file()
                    {
                        self.cuts.pending = Some(Replace::Open(path));
                    }
                }
                Action::Save(as_new) => {
                    self.cuts.save(as_new, &mut self.ed.status);
                }
                Action::Snapshot | Action::SnapshotLayer => {
                    let name = self.path.as_deref().map(shot_name).unwrap_or_else(|| {
                        format!("Shot {:02}", self.cuts.current.cut.clips.len() + 1)
                    });
                    let clip = Clip::new(name, self.ed.state.scene.clone());
                    let read = if matches!(action, Action::SnapshotLayer) {
                        Read::SnapshotLayer(clip)
                    } else {
                        Read::Snapshot(clip)
                    };
                    if let Err(e) = self.cuts.read(ctx.clone(), read) {
                        self.ed.status = e;
                    }
                }
                Action::Add | Action::AddLayer => {
                    if let Some(path) = FileDialog::new()
                        .set_title("Add a scene or NoeticEngine lossless movie")
                        .add_filter("NoeticEngine scenes and movies", &["noetic", "mov"])
                        .pick_file()
                        && let Err(e) = self.cuts.read(
                            ctx.clone(),
                            if matches!(action, Action::AddLayer) {
                                Read::Layer(path)
                            } else {
                                Read::Scene(path)
                            },
                        )
                    {
                        self.ed.status = e;
                    }
                }
                Action::Export(format) => {
                    if let Some(path) = format.dialog("Sequence") {
                        self.start_cut_export(path, format, self.cuts.current.cut.clone());
                    }
                }
            }
            ctx.request_repaint();
        }
        if let Some(request) = self.cuts.confirm(&ctx, &mut self.ed.status) {
            match request {
                Replace::Open(path) => {
                    if let Err(e) = self.cuts.read(ctx.clone(), Read::Sequence(path)) {
                        self.ed.status = e;
                    }
                }
                Replace::Clear => {
                    self.cuts.reset(Cut::default(), None);
                    self.ed.status.clear();
                }
                Replace::Quit => {
                    self.cuts.leave();
                    self.cuts_open = false;
                    self.request(Pending::Quit);
                }
            }
            ctx.request_repaint();
        }
    }
}
