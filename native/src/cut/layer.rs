//! Timed overlays use output frames and normalized screen coordinates.
//! Clip trim, direction and playback speed independently select source time.
use super::{Clip, MAX_FRAMES};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Blend {
    #[default]
    Normal,
    Add,
    Screen,
    Multiply,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Pose {
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub angle: f32,
    pub opacity: f32,
}

impl Default for Pose {
    fn default() -> Self {
        Self {
            x: 0.,
            y: 0.,
            scale: 1.,
            angle: 0.,
            opacity: 1.,
        }
    }
}
impl Pose {
    pub fn validate(&self) -> Result<(), String> {
        if !(-4.0..=4.).contains(&self.x)
            || !(-4.0..=4.).contains(&self.y)
            || !(0.01..=8.).contains(&self.scale)
            || !(-3600.0..=3600.).contains(&self.angle)
            || !(0.0..=1.).contains(&self.opacity)
        {
            return Err("Use overlay offsets within ±4 frames, scale 0.01–8, rotation within ±3600° and opacity 0–1".into());
        }
        Ok(())
    }
    fn interpolate(self, end: Self, t: f32) -> Self {
        // Preserve exact endpoints, including at the legal limits.
        let mix = |a: f32, b: f32| {
            if t >= 1. {
                b
            } else {
                (a + (b - a) * t).clamp(a.min(b), a.max(b))
            }
        };
        Self {
            x: mix(self.x, end.x),
            y: mix(self.y, end.y),
            scale: mix(self.scale, end.scale),
            angle: mix(self.angle, end.angle),
            opacity: mix(self.opacity, end.opacity),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Chroma {
    pub color: [f32; 3],
    pub tolerance: f32,
    pub softness: f32,
    pub spill: f32,
}
impl Default for Chroma {
    fn default() -> Self {
        Self {
            color: [0., 1., 0.],
            tolerance: 0.15,
            softness: 0.12,
            spill: 0.8,
        }
    }
}
impl Chroma {
    pub fn validate(&self) -> Result<(), String> {
        if !self
            .color
            .iter()
            .chain([&self.tolerance, &self.spill])
            .all(|n| (0.0..=1.).contains(n))
            || !(0.001..=1.).contains(&self.softness)
        {
            return Err(
                "Use key color, tolerance and spill from 0 to 1 and softness from 0.001 to 1"
                    .into(),
            );
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct LayerSettings {
    pub enabled: bool,
    pub transparent: bool,
    pub start: u32,
    /// Zero follows the trimmed clip's length.
    pub duration: u32,
    pub blend: Blend,
    pub from: Pose,
    pub to: Option<Pose>,
    pub ease: bool,
    pub fade_in: u32,
    pub fade_out: u32,
    pub key: Option<Chroma>,
}
impl Default for LayerSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            transparent: true,
            start: 1,
            duration: 0,
            blend: Blend::Normal,
            from: Pose::default(),
            to: None,
            ease: false,
            fade_in: 0,
            fade_out: 0,
            key: None,
        }
    }
}
impl LayerSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=MAX_FRAMES).contains(&self.start)
            || self.duration > MAX_FRAMES
            || self.fade_in > MAX_FRAMES
            || self.fade_out > MAX_FRAMES
        {
            return Err("Overlay start, length and fades must fit within 100,000 frames".into());
        }
        self.from.validate()?;
        if let Some(end) = self.to {
            end.validate()?;
        }
        if let Some(key) = self.key {
            key.validate()?;
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Layer {
    pub clip: Clip,
    pub settings: LayerSettings,
}
impl Layer {
    pub fn frames(&self, fps: u32) -> u32 {
        if self.settings.duration == 0 {
            self.clip.frames(fps)
        } else {
            self.settings.duration
        }
    }
    pub(super) fn sample(&self, fps: u32, frame: u32) -> Option<(f64, Pose)> {
        let s = &self.settings;
        let offset = frame.checked_sub(s.start)?;
        let span = self.frames(fps);
        if !s.enabled || offset >= span {
            return None;
        }
        let last = span - 1;
        let mut pose = s.from;
        if let Some(end) = s.to
            && last != 0
        {
            let t = offset as f32 / last as f32;
            pose = pose.interpolate(end, if s.ease { t * t * (3. - 2. * t) } else { t });
        }
        // Fade lengths count intervals. The outside endpoint is transparent,
        // and overlapping fades combine by taking the smaller envelope.
        let fade = |n: u32, length: u32| {
            if length == 0 {
                1.
            } else {
                (n as f32 / length as f32).min(1.)
            }
        };
        pose.opacity *= fade(offset, s.fade_in).min(fade(last - offset, s.fade_out));
        if pose.opacity <= 0. {
            return None;
        }
        let source = self
            .clip
            .source_time(fps, offset.min(self.clip.frames(fps) - 1));
        Some((source, pose))
    }
}
