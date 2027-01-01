use crate::scene::{Hit, Object, Texture};
use glam::Vec2;
use std::sync::{Arc, Weak};

pub(super) struct Brush {
    pub radius: f32,
    pub strength: f32,
    pub color: [u8; 3],
    last: Option<Stroke>,
}

struct Stroke {
    source: Weak<Texture>,
    uv: Vec2,
    face: Option<(usize, [u32; 3])>,
}

impl Default for Brush {
    fn default() -> Self {
        Self {
            radius: 14.,
            strength: 1.,
            color: [32, 119, 184],
            last: None,
        }
    }
}

// The picker returns mesh-local points. Interpolate before repeating the tile.
pub(super) fn hit_uv(object: &Object, hit: Hit) -> Option<(Vec2, [u32; 3])> {
    let map = object.texture.as_ref()?;
    let face = *object.mesh.triangles.get(hit.face)?;
    let [a, b, c] = face.map(|i| i as usize);
    let p = &object.mesh.positions;
    let origin = *p.get(a)?;
    let u = *p.get(b)? - origin;
    let v = *p.get(c)? - origin;
    let d = hit.point - origin;
    let n = u.cross(v);
    let area = n.length_squared();
    if area <= 0. || !area.is_finite() {
        return None;
    }
    let x = d.cross(v).dot(n) / area;
    let y = u.cross(d).dot(n) / area;
    let z = 1. - x - y;
    if [x, y, z].iter().any(|w| !(-0.001..=1.001).contains(w)) {
        return None;
    }
    let uv = *map.uv.get(a)? * z + *map.uv.get(b)? * x + *map.uv.get(c)? * y;
    uv.is_finite().then_some((uv, face))
}

impl Brush {
    pub fn finish(&mut self) {
        self.last = None;
    }

    pub fn stroke(
        &mut self,
        map: &mut Arc<Texture>,
        uv: Vec2,
        face: Option<(usize, [u32; 3])>,
    ) -> bool {
        let previous = self.last.take().filter(|last| {
            if last.source.as_ptr() != Arc::as_ptr(map) {
                return false;
            }
            match (face, last.face) {
                (None, None) => true,
                // Don't bridge unrelated surfaces or discontinuous UV islands.
                (Some((i, a)), Some((j, b))) => {
                    i == j
                        && a.iter().filter(|p| b.contains(p)).count() >= 2
                        && (last.uv - uv).abs().max_element() <= 0.5
                }
                _ => false,
            }
        });
        let mut changed = false;
        if previous.as_ref().is_none_or(|last| last.uv != uv) {
            let size = Vec2::new(map.width as f32, map.height as f32);
            let from = previous.as_ref().map_or(uv, |last| last.uv);
            let steps = (((uv - from) * size).length() / (self.radius * 0.4).max(0.5))
                .ceil()
                .max(1.) as usize;
            let tex = Arc::make_mut(map);
            for step in 1..=steps {
                let mut at = from + (uv - from) * (step as f32 / steps as f32);
                if face.is_some() {
                    at = at.rem_euclid(Vec2::ONE);
                }
                changed |= self.stamp(tex, at * size, face.is_some());
            }
        }
        self.last = Some(Stroke {
            source: Arc::downgrade(map),
            uv,
            face,
        });
        changed
    }

    fn stamp(&self, map: &mut Texture, at: Vec2, repeat: bool) -> bool {
        let r = self.radius;
        let bounds = |center: f32, size: u32| {
            // A brush larger than a repeating image still blends each texel only once.
            let half = if repeat { r.min(size as f32 * 0.5) } else { r };
            let first = (center - half - 0.5).ceil() as i32;
            let end = (center + half - 0.5).ceil() as i32;
            if repeat {
                first..end
            } else {
                first.max(0)..end.min(size as i32)
            }
        };
        let columns = bounds(at.x, map.width);
        let mut changed = false;
        for y in bounds(at.y, map.height) {
            let row = y.rem_euclid(map.height as i32) as u32 * map.width;
            for x in columns.clone() {
                let d = (Vec2::new(x as f32, y as f32) + 0.5).distance(at);
                if d >= r {
                    continue;
                }
                let amount = self.strength * ((1. - d / r) * 3.).min(1.);
                let index = ((row + x.rem_euclid(map.width as i32) as u32) * 4) as usize;
                for (channel, target) in map.rgba[index..index + 3].iter_mut().zip(self.color) {
                    let value = *channel as f32;
                    let next = (value + (target as f32 - value) * amount).round() as u8;
                    changed |= *channel != next;
                    *channel = next;
                }
            }
        }
        changed
    }
}
