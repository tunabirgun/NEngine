//! Preview and offline export share timing, transforms and layer compositing.
use super::{Clip, Cut, Scene, composite, dissolve, gpu, wgpu};
use std::{
    collections::VecDeque,
    sync::{Arc, Weak},
};

#[derive(Default)]
pub struct FrameCache(VecDeque<Still>);
struct Still {
    scene: Weak<Scene>,
    size: [u32; 2],
    draft: bool,
    transparent: bool,
    pixels: Arc<Vec<u8>>,
}
impl FrameCache {
    fn get(
        &mut self,
        scene: &Arc<Scene>,
        size: [u32; 2],
        draft: bool,
        transparent: bool,
    ) -> Option<Arc<Vec<u8>>> {
        self.0
            .retain(|s| s.scene.strong_count() > 0 && s.size == size);
        let index = self.0.iter().position(|s| {
            s.scene.as_ptr() == Arc::as_ptr(scene)
                && s.draft == draft
                && s.transparent == transparent
        })?;
        let hit = self.0.remove(index)?;
        let pixels = hit.pixels.clone();
        self.0.push_back(hit);
        Some(pixels)
    }
    fn insert(&mut self, frame: Still) {
        // Bound resident memory even for 4K stills, many sources and resizes.
        const LIMIT: usize = 64 << 20;
        let mut bytes = self.0.iter().map(|s| s.pixels.len()).sum::<usize>() + frame.pixels.len();
        while bytes > LIMIT || self.0.len() >= 12 {
            let Some(evicted) = self.0.pop_front() else {
                return;
            };
            bytes -= evicted.pixels.len();
        }
        self.0.push_back(frame);
    }
}

struct Pass<'a> {
    renderer: &'a mut gpu::Renderer,
    device: &'a wgpu::Device,
    queue: &'a wgpu::Queue,
    size: [u32; 2],
    draft: bool,
    cache_stills: bool,
}
impl Pass<'_> {
    fn render(
        &mut self,
        clip: &Clip,
        time: f64,
        transparent: bool,
    ) -> Result<Arc<Vec<u8>>, String> {
        let size = self.size;
        if let Some(movie) = &clip.footage {
            return movie.frame(time, size, self.draft).map(Arc::new);
        }
        // A moving layer can reuse its source frame when only the transform
        // changes. Cloning or editing the underlying scene changes its Arc ID.
        let source = &clip.scene;
        let cache = self.cache_stills
            && !source.emitter.enabled
            && source.camera_keys.is_empty()
            && source
                .objects
                .iter()
                .all(|o| o.keys.is_empty() && o.rig.is_none() && o.cloth.is_none());
        if cache
            && let Some(frame) =
                self.renderer
                    .still_frames
                    .get(source, size, self.draft, transparent)
        {
            return Ok(frame);
        }
        let mut scene = source.as_ref().clone();
        scene.grid = false;
        scene.transparent_background = transparent;
        if self.draft {
            scene.export_samples = 1;
        }
        scene.seek(time.floor() as u32)?;
        // Whole-frame sampling already gives integer time. Both modes
        // must constrain every shutter tap to the actual source trim.
        let capture = gpu::Capture {
            fraction: time.fract() as f32,
            bounds: (!clip.loops()).then_some(clip.first..=clip.last),
            linear: false,
        };
        let pixels =
            Arc::new(
                self.renderer
                    .export_timed(self.device, self.queue, &scene, size, capture)?,
            );
        if cache {
            self.renderer.still_frames.insert(Still {
                scene: Arc::downgrade(source),
                size,
                draft: self.draft,
                transparent,
                pixels: pixels.clone(),
            });
        }
        Ok(pixels)
    }
}
impl Cut {
    pub fn pixels(
        &self,
        renderer: &mut gpu::Renderer,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        size: [u32; 2],
        frame: u32,
        draft: bool,
    ) -> Result<Vec<u8>, String> {
        let exposure = self.exposure(frame)?;
        let mut pass = Pass {
            renderer,
            device,
            queue,
            size,
            draft,
            cache_stills: !self.layers.is_empty(),
        };
        let shot = &self.clips[exposure.shot];
        let mut bytes = Arc::unwrap_or_clone(pass.render(
            shot,
            exposure.source,
            shot.scene.transparent_background,
        )?);
        if let Some((prior, t)) = exposure.blend {
            let shot = &self.clips[exposure.shot - 1];
            let outgoing = pass.render(shot, prior, shot.scene.transparent_background)?;
            dissolve(&mut bytes, &outgoing, t);
        }
        // A layer spans shot boundaries and stays above the dissolve.
        for layer in &self.layers {
            let Some((source, pose)) = layer.sample(self.fps, frame) else {
                continue;
            };
            let s = &layer.settings;
            let foreground = pass.render(&layer.clip, source, s.transparent)?;
            composite::composite(&mut bytes, &foreground, size, pose, s.blend, s.key, draft)?;
        }
        Ok(bytes)
    }
}
