//! A self-contained edit of native scenes and rendered shots. No external paths or nested cuts.
mod composite;
mod express;
mod footage;
mod layer;
mod render;
use crate::{
    files, gpu,
    scene::{Object, Scene},
};
use eframe::wgpu;
pub use express::express;
use footage::Footage;
pub use layer::{Blend, Chroma, Layer, LayerSettings, Pose};
pub use render::FrameCache;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, OnceLock},
};

const MAX_BYTES: u64 = 192 << 20;
const MAX_SHOTS: usize = 32;
pub const MAX_LAYERS: usize = 8;
const MAX_FRAMES: u32 = 100_000;
const LIMIT: &str = "The edit exceeds 192 MiB. Use smaller scenes or fewer shots.";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Clip {
    pub name: String,
    // For rendered shots the scene holds only timing and serves as the
    // identity shared by all trims in the undo stack.
    pub scene: Arc<Scene>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    footage: Option<Arc<Footage>>,
    pub first: u32,
    pub last: u32,
    pub speed: u32,
    pub reverse: bool,
    #[serde(default)]
    pub subframes: bool,
    /// Incoming overlap, in output frames.
    pub dissolve: u32,
}

impl Clip {
    pub fn load_source(path: &Path) -> Result<Self, String> {
        let name = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if files::extension(path) != "mov" {
            return Ok(Self::new(name, files::load(path)?));
        }
        let footage = Footage::open(path)?;
        let mut scene = Scene::empty();
        [scene.end, scene.fps] = footage.timeline();
        let mut clip = Self::new(name, scene);
        clip.footage = Some(Arc::new(footage));
        // Preserve each recorded pose unless a frame blend is requested.
        clip.subframes = false;
        Ok(clip)
    }
    pub fn is_movie(&self) -> bool {
        self.footage.is_some()
    }
    pub fn new(name: String, mut scene: Scene) -> Self {
        scene.version = if scene.version == 17 || scene.objects.iter().any(|o| o.sweep.is_some()) {
            17
        } else if scene.version == 16 || scene.custom_sun() {
            16
        } else if scene.version == 15 || scene.has_flight() {
            15
        } else if scene.version == 14 || scene.objects.iter().any(Object::has_finish) {
            14
        } else if scene.version == 13 || scene.objects.iter().any(Object::has_boolean) {
            13
        } else if scene.version == 12 || scene.transparent_background {
            12
        } else if scene.version == 11 || scene.objects.iter().any(|o| o.material.glass.is_some()) {
            11
        } else if scene.version == 10 || scene.objects.iter().any(|o| o.lettering.is_some()) {
            10
        } else if scene.version == 9 || scene.environment.is_some() {
            9
        } else if scene.version == 8 || scene.objects.iter().any(|o| o.cloth.is_some()) {
            8
        } else if scene.version == 7 || scene.has_timing() {
            7
        } else {
            6
        };
        Self {
            name,
            first: 1,
            last: scene.end,
            scene: Arc::new(scene),
            footage: None,
            speed: 100,
            reverse: false,
            subframes: true,
            dissolve: 0,
        }
    }
    fn ratio(&self, fps: u32) -> (u64, u64) {
        (
            self.scene.fps.clamp(1, 240) as u64 * self.speed.clamp(25, 400) as u64,
            fps.clamp(1, 120) as u64 * 100,
        )
    }
    pub fn frames(&self, fps: u32) -> u32 {
        let (n, d) = self.ratio(fps);
        let span = self.last.saturating_sub(self.first) as u64 + 1;
        ((span * d + n / 2) / n).clamp(1, u32::MAX as u64) as u32
    }
    pub fn source_frame(&self, fps: u32, offset: u32) -> u32 {
        let (n, d) = self.ratio(fps);
        // Measure holds from their leading edge. Rounding half a frame up
        // shortens the opening pose and extends the final pose at slow speeds.
        let step =
            ((u64::from(offset) * n) / d).min(self.last.saturating_sub(self.first) as u64) as u32;
        if self.reverse {
            self.last - step
        } else {
            self.first + step
        }
    }
    pub fn source_time(&self, fps: u32, offset: u32) -> f64 {
        if !self.subframes {
            return self.source_frame(fps, offset) as f64;
        }
        let (n, d) = self.ratio(fps);
        let elapsed = (u64::from(offset) * n) as f64 / d as f64;
        let time = if self.reverse {
            self.last as f64 - elapsed
        } else {
            self.first as f64 + elapsed
        };
        if self.loops() {
            1. + (time - 1.).rem_euclid(self.scene.end as f64)
        } else {
            time.clamp(self.first as f64, self.last as f64)
        }
    }
    fn loops(&self) -> bool {
        self.first == 1
            && self.last == self.scene.end
            && self.scene.end > 1
            && self.scene.loop_exposure
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cut {
    version: u32,
    pub fps: u32,
    pub clips: Vec<Clip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<Layer>,
}
impl Default for Cut {
    fn default() -> Self {
        Self {
            version: 2,
            fps: 30,
            clips: vec![],
            layers: vec![],
        }
    }
}

struct Exposure {
    shot: usize,
    source: f64,
    // Source frame of the previous shot, and the weight of the incoming shot.
    blend: Option<(f64, f32)>,
}

impl Cut {
    fn file_version(&self) -> u32 {
        if !self.layers.is_empty() {
            4
        } else if self.clips.iter().any(Clip::is_movie) {
            3
        } else {
            2
        }
    }
    pub fn normalize(&mut self) {
        self.version = self.file_version();
        self.fps = self.fps.clamp(1, 120);
        for layer in &mut self.layers {
            let clip = &mut layer.clip;
            let end = clip.scene.end.max(1);
            clip.first = clip.first.clamp(1, end);
            clip.last = clip.last.clamp(clip.first, end);
            clip.speed = clip.speed.clamp(25, 400);
            clip.dissolve = 0;
        }
        let mut available = 0;
        for clip in &mut self.clips {
            let end = clip.scene.end.max(1);
            clip.first = clip.first.clamp(1, end);
            clip.last = clip.last.clamp(clip.first, end);
            clip.speed = clip.speed.clamp(25, 400);
            let span = clip.frames(self.fps);
            // Leave one uncontested frame and forbid three-way overlaps.
            clip.dissolve = clip.dissolve.min(available).min(span - 1);
            available = span - 1 - clip.dissolve;
        }
    }
    pub fn frames(&self) -> u32 {
        self.clips.iter().fold(0u32, |n, c| {
            n.saturating_add(c.frames(self.fps).saturating_sub(c.dissolve))
        })
    }
    pub fn start(&self, index: usize) -> u32 {
        let mut start = 1u32;
        for (i, c) in self.clips.iter().enumerate() {
            start = start.saturating_sub(c.dissolve);
            if i == index {
                break;
            }
            start = start.saturating_add(c.frames(self.fps));
        }
        start
    }
    pub fn sources(&self) -> impl Iterator<Item = &Clip> {
        self.clips.iter().chain(self.layers.iter().map(|l| &l.clip))
    }
    pub fn admit_layer(&self, clip: &Clip) -> Result<(), String> {
        if self.clips.is_empty() {
            return Err("Add a base shot before adding an overlay".into());
        }
        if self.layers.len() >= MAX_LAYERS {
            return Err("Use at most eight overlays".into());
        }
        self.check_source_budget(clip)
    }
    pub fn admit_clip(&self, clip: &Clip) -> Result<(), String> {
        if self.clips.len() >= MAX_SHOTS {
            return Err("Use at most 32 shots".into());
        }
        self.check_source_budget(clip)
    }
    fn check_source_budget(&self, clip: &Clip) -> Result<(), String> {
        clip.scene.validate()?;
        // Count encoded bytes without allocating a second copy of the project.
        // Allow headroom for clip names, controls and the document wrapper.
        struct Counter(u64);
        impl std::io::Write for Counter {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.0 += buf.len() as u64;
                if self.0 > MAX_BYTES {
                    return Err(std::io::Error::other(LIMIT));
                }
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut size = Counter(32 * 1024);
        for source in self.sources().chain([clip]) {
            if let Some(movie) = &source.footage {
                size.0 += movie.encoded_len();
            }
            serde_json::to_writer(&mut size, &source.scene).map_err(|e| e.to_string())?;
            serde_json::to_writer(&mut size, &source.name).map_err(|e| e.to_string())?;
            if size.0 > MAX_BYTES {
                return Err(LIMIT.into());
            }
        }
        Ok(())
    }
    pub fn validate_layers(&self) -> Result<(), String> {
        if self.layers.len() > MAX_LAYERS {
            return Err("Use at most eight overlays".into());
        }
        for layer in &self.layers {
            if layer.clip.dissolve != 0 {
                return Err("Use overlay fades instead of shot dissolves".into());
            }
            layer.settings.validate()?;
        }
        Ok(())
    }
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=4).contains(&self.version)
            || !(1..=120).contains(&self.fps)
            || !(1..=MAX_SHOTS).contains(&self.clips.len())
        {
            return Err("Choose 1 to 32 shots at 1 to 120 fps in a supported edit".into());
        }
        self.validate_layers()?;
        let mut available = 0;
        for c in self.sources() {
            if c.name.len() > 4096
                || !(1..=c.scene.end).contains(&c.first)
                || !(c.first..=c.scene.end).contains(&c.last)
                || !(25..=400).contains(&c.speed)
            {
                return Err("Invalid shot range, name or speed".into());
            }
            let span = c.frames(self.fps);
            if c.dissolve > available || c.dissolve >= span {
                return Err("Dissolves need at least one clear frame in each shot".into());
            }
            available = span - c.dissolve - 1;
            c.scene.validate()?;
            if let Some(movie) = &c.footage
                && (movie.timeline() != [c.scene.end, c.scene.fps]
                    || !c.scene.objects.is_empty()
                    || c.scene.loop_exposure)
            {
                return Err("Inconsistent movie shot timing or source".into());
            }
        }
        if self.frames() > MAX_FRAMES {
            return Err("Shorten the edit to 100,000 frames or fewer".into());
        }
        Ok(())
    }
    pub fn load(path: &Path) -> Result<Self, String> {
        let mut cut: Self =
            serde_json::from_reader(files::input(path)?).map_err(|e| e.to_string())?;
        if cut.version < 4 && !cut.layers.is_empty() {
            return Err("Overlays require edit version 4".into());
        }
        if cut.version < 3 && cut.clips.iter().any(Clip::is_movie) {
            return Err("Embedded movies require edit version 3".into());
        }
        cut.validate()?;
        for c in cut
            .clips
            .iter_mut()
            .chain(cut.layers.iter_mut().map(|l| &mut l.clip))
        {
            files::prepare(Arc::make_mut(&mut c.scene))?;
        }
        Ok(cut)
    }
    pub fn save(&self, path: &Path, overwrite: bool) -> Result<(), String> {
        self.validate()?;
        if files::extension(path) != "noeticcut" {
            return Err("Choose a .noeticcut filename".into());
        }
        let mut document = self.clone();
        document.version = self.file_version();
        files::save_json(&document, path, overwrite, MAX_BYTES)
    }
    fn exposure(&self, frame: u32) -> Result<Exposure, String> {
        if frame == 0 || frame > self.frames() {
            return Err("Frame is outside the edit".into());
        }
        let mut end = self.frames();
        for (i, c) in self.clips.iter().enumerate().rev() {
            let span = c.frames(self.fps);
            let start = end + 1 - span;
            if frame >= start {
                let offset = frame - start;
                let blend = if offset < c.dissolve {
                    let prior = &self.clips[i - 1];
                    let f =
                        prior.source_time(self.fps, prior.frames(self.fps) - c.dissolve + offset);
                    Some((f, (offset + 1) as f32 / (c.dissolve + 1) as f32))
                } else {
                    None
                };
                return Ok(Exposure {
                    shot: i,
                    source: c.source_time(self.fps, offset),
                    blend,
                });
            }
            end = start - 1 + c.dissolve;
        }
        Err("No shot at this frame".into())
    }
}

// Decode display values before mixing. A 16-bit lookup avoids powf per pixel.
fn transfer_tables() -> &'static ([f32; 256], Vec<u8>) {
    static TABLES: OnceLock<([f32; 256], Vec<u8>)> = OnceLock::new();
    TABLES.get_or_init(|| {
        let decode = std::array::from_fn(|i| {
            let c = i as f32 / 255.;
            if c <= 0.04045 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        });
        let encode = (0..=65535)
            .map(|i| {
                let l = i as f32 / 65535.;
                let c = if l <= 0.0031308 {
                    l * 12.92
                } else {
                    1.055 * l.powf(1. / 2.4) - 0.055
                };
                (c * 255.).round() as u8
            })
            .collect();
        (decode, encode)
    })
}
fn dissolve(incoming: &mut [u8], outgoing: &[u8], t: f32) {
    let (decode, encode) = transfer_tables();
    for (a, b) in incoming
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(outgoing.as_chunks::<4>().0)
    {
        // Normalize premultiplied weights before mixing the three channels.
        // Equal coverage, including opaque shots, keeps the original sRGB lookup.
        let weight = if a[3] == b[3] {
            t
        } else {
            let incoming_alpha = f32::from(a[3]) * t;
            let alpha = incoming_alpha + f32::from(b[3]) * (1. - t);
            a[3] = alpha.round() as u8;
            if a[3] == 0 {
                0.
            } else {
                incoming_alpha / alpha
            }
        };
        if a[3] == 0 {
            *a = [0; 4];
            continue;
        }
        for (dst, &src) in a[..3].iter_mut().zip(&b[..3]) {
            if *dst != src {
                let linear = decode[*dst as usize] * weight + decode[src as usize] * (1. - weight);
                *dst = encode[(linear * 65535.).round() as usize];
            }
        }
    }
}

#[cfg(test)]
mod tests;
