//! Straight sRGB frames in and out. Filtering and blending use associated
//! linear light so transparent texels cannot leak color into moving edges.
use super::{Blend, Chroma, Pose, transfer_tables};
use glam::{DVec2, Vec2, Vec3, Vec4};

#[cfg(test)]
mod tests;

fn cbcr(rgb: Vec3) -> Vec2 {
    // Full-range BT.709 chroma from the display-encoded sample.
    let y = rgb.dot(Vec3::new(0.2126, 0.7152, 0.0722));
    Vec2::new((rgb.z - y) / 1.8556, (rgb.x - y) / 1.5748)
}

struct Key {
    reference: Vec2,
    tolerance: f32,
    inverse_softness: f32,
    spill: f32,
    direction: Vec3,
}

impl Key {
    fn new(key: Chroma) -> Self {
        let color = Vec3::from_array(key.color);
        let chroma = color - Vec3::splat(color.element_sum() / 3.0);
        Self {
            reference: cbcr(color),
            tolerance: key.tolerance,
            inverse_softness: key.softness.recip(),
            spill: key.spill,
            direction: if chroma.length_squared() > 1e-10 {
                chroma.normalize()
            } else {
                Vec3::ZERO
            },
        }
    }
}

struct Source<'a> {
    pixels: &'a [[u8; 4]],
    width: usize,
    height: usize,
    decode: &'a [f32; 256],
    key: Option<Key>,
}

fn linear([r, g, b, _]: [u8; 4], table: &[f32; 256]) -> Vec3 {
    Vec3::new(table[r as usize], table[g as usize], table[b as usize])
}

impl Source<'_> {
    // A translation has identical bilinear weights at every pixel. Keep
    // filtering in the same order as sample(), including the clear border.
    fn translate(&self, dst: &mut [[u8; 4]], pose: Pose, blend: Blend, encode: &[u8]) {
        let shift = |v: f32, n: usize| {
            let offset = -f64::from(v) * n as f64;
            let i = offset.floor() as i64;
            let fraction = offset - i as f64;
            (i, [(1. - fraction) as f32, fraction as f32])
        };
        let (left, wx) = shift(pose.x, self.width);
        let (top, wy) = shift(pose.y, self.height);
        let width = self.width as i64;
        let begin = (-left - 1).max(0);
        let end = (width - left).min(width);
        if begin >= end {
            return;
        }
        for (y, row) in dst.chunks_exact_mut(self.width).enumerate() {
            let sy = top + y as i64;
            let source_row = |i: i64| -> &[[u8; 4]] {
                if !(0..self.height as i64).contains(&i) {
                    return &[];
                }
                &self.pixels[i as usize * self.width..][..self.width]
            };
            let a = source_row(sy);
            let b = if wy[1] == 0. {
                &[][..]
            } else {
                source_row(sy + 1)
            };
            if a.is_empty() && b.is_empty() {
                continue;
            }
            for (x, out) in (begin..end).zip(&mut row[begin as usize..end as usize]) {
                let sx = x + left;
                let pair = |pixels: &[[u8; 4]]| {
                    let p = pixels.get(sx as usize).copied().unwrap_or_default();
                    let q = pixels.get((sx + 1) as usize).copied().unwrap_or_default();
                    if p[3] | q[3] == 0 {
                        return Vec4::ZERO;
                    }
                    self.texel(p) * wx[0] + self.texel(q) * wx[1]
                };
                let sample = pair(a) * wy[0] + pair(b) * wy[1];
                over(out, sample * pose.opacity, blend, self.decode, encode);
            }
        }
    }

    fn texel(&self, pixel: [u8; 4]) -> Vec4 {
        if pixel[3] == 0 {
            return Vec4::ZERO;
        }
        let mut alpha = f32::from(pixel[3]) / 255.0;
        let mut color = linear(pixel, self.decode);
        if let Some(key) = &self.key {
            let [r, g, b, _] = pixel.map(f32::from);
            let distance = cbcr(Vec3::new(r, g, b) / 255.0).distance(key.reference);
            let t = ((distance - key.tolerance) * key.inverse_softness).clamp(0.0, 1.0);
            let keep = t * t * (3.0 - 2.0 * t);
            alpha *= keep;
            // Desaturate only the component pointing toward the key color,
            // leaving neutral and complementary colors alone.
            let excess = color.dot(key.direction).max(0.0);
            color = (color - key.direction * (excess * key.spill * (1.0 - keep))).saturate();
        }
        (color * alpha).extend(alpha)
    }

    // Integrate a square source footprint centered at a continuous texel
    // coordinate. Unit width gives bilinear interpolation. Minification
    // widens the box to cover skipped texels, even at extreme reductions.
    fn sample(&self, center: DVec2, width: f64) -> Vec4 {
        let lo = center - DVec2::splat(0.5 * width);
        let hi = center + DVec2::splat(0.5 * width);
        let x0 = lo.x.floor() as usize;
        let x1 = (hi.x.ceil() as usize).min(self.width);
        let y0 = lo.y.floor() as usize;
        let y1 = (hi.y.ceil() as usize).min(self.height);
        if x0 >= x1 || y0 >= y1 {
            return Vec4::ZERO;
        }
        let mut total = Vec4::ZERO;
        for y in y0..y1 {
            let dy = (hi.y.min(y as f64 + 1.0) - lo.y.max(y as f64)) as f32;
            let row = y * self.width;
            let mut sum = Vec4::ZERO;
            for x in x0..x1 {
                let dx = (hi.x.min(x as f64 + 1.0) - lo.x.max(x as f64)) as f32;
                sum += self.texel(self.pixels[row + x]) * dx;
            }
            total += sum * dy;
        }
        // Retain missing area as transparency outside the frame.
        total / (width * width) as f32
    }
}

fn encoded(color: Vec3, alpha: u8, table: &[u8]) -> [u8; 4] {
    let [r, g, b] = color
        .saturate()
        .to_array()
        .map(|v| table[(v * 65535.0 + 0.5) as usize]);
    [r, g, b, alpha]
}

fn over(dst: &mut [u8; 4], src: Vec4, blend: Blend, decode: &[f32; 256], encode: &[u8]) {
    if src.w <= 0.0 {
        return;
    }
    let a = src.w.min(1.0);
    let foreground = src.truncate();
    let background = linear(*dst, decode);
    // Ordinary fades onto an opaque shot need only the weighted color sum.
    if dst[3] == 255 && blend == Blend::Normal {
        *dst = encoded(foreground + background * (1.0 - a), 255, encode);
        return;
    }
    let b = f32::from(dst[3]) / 255.0;
    let remaining = b * (1.0 - a);
    let alpha = a + remaining;
    let byte_alpha = (alpha * 255.0).round() as u8;
    if byte_alpha == 0 {
        *dst = [0; 4];
        return;
    }

    // W3C source-over. Apply the blend only where both layers are present.
    // Evaluate a * blend(background, foreground / a) without dividing by a.
    let overlap = match blend {
        Blend::Normal => foreground,
        Blend::Multiply => foreground * background,
        Blend::Screen => foreground + background * (Vec3::splat(a) - foreground),
        Blend::Add => (foreground + background * a).min(Vec3::splat(a)),
    };
    let color = (foreground.lerp(overlap, b) + background * remaining) / alpha;
    *dst = encoded(color, byte_alpha, encode);
}

pub(super) fn composite(
    base: &mut [u8],
    foreground: &[u8],
    size: [u32; 2],
    pose: Pose,
    blend: Blend,
    key: Option<Chroma>,
    draft: bool,
) -> Result<(), String> {
    let [width, height] = size.map(|n| n as usize);
    let bytes = width.checked_mul(height).and_then(|n| n.checked_mul(4));
    if base.is_empty() || bytes != Some(base.len()) || base.len() != foreground.len() {
        return Err("Overlay requires two matching, nonempty RGBA frames".into());
    }
    pose.validate()?;
    if let Some(key) = key {
        key.validate()?;
    }
    if pose.opacity == 0.0 {
        return Ok(());
    }
    let (decode, encode) = transfer_tables();
    let source = Source {
        pixels: foreground.as_chunks::<4>().0,
        width,
        height,
        decode,
        key: key.map(Key::new),
    };
    let dst = base.as_chunks_mut::<4>().0;
    let angle = pose.angle.rem_euclid(360.0);
    if pose.x == 0.0 && pose.y == 0.0 && pose.scale == 1.0 && angle == 0.0 {
        let copy = blend == Blend::Normal && pose.opacity == 1.0 && key.is_none();
        for (out, &pixel) in dst.iter_mut().zip(source.pixels) {
            if copy && pixel[3] == 255 {
                *out = pixel;
            } else if pixel[3] != 0 {
                over(
                    out,
                    source.texel(pixel) * pose.opacity,
                    blend,
                    decode,
                    encode,
                );
            }
        }
        return Ok(());
    }

    if pose.scale == 1. && angle == 0. {
        source.translate(dst, pose, blend, encode);
        return Ok(());
    }
    // Screen coordinates increase downward. Invert the clockwise rotation
    // around pixel centers and clip work to the transformed filter support.
    let (sin, cos) = match angle {
        0.0 => (0.0, 1.0),
        90.0 => (1.0, 0.0),
        180.0 => (0.0, -1.0),
        270.0 => (-1.0, 0.0),
        _ => f64::from(angle).to_radians().sin_cos(),
    };
    let scale = f64::from(pose.scale);
    let filter = if draft { 1.0 } else { scale.recip().max(1.0) };
    let dims = DVec2::new(width as f64, height as f64);
    let half = dims * 0.5;
    let center = half + dims * DVec2::new(f64::from(pose.x), f64::from(pose.y));
    let support = half + DVec2::splat(0.5 * filter);
    let extent = (support * cos.abs() + DVec2::new(support.y, support.x) * sin.abs()) * scale;
    let start = (center - extent).floor().clamp(DVec2::ZERO, dims);
    let end = (center + extent).ceil().clamp(DVec2::ZERO, dims);
    let right = DVec2::new(cos, -sin) / scale;
    let down = DVec2::new(sin, cos) / scale;
    for y in start.y as usize..end.y as usize {
        let row = half + down * (y as f64 + 0.5 - center.y);
        for x in start.x as usize..end.x as usize {
            let p = row + right * (x as f64 + 0.5 - center.x);
            let sample = source.sample(p, filter);
            over(
                &mut dst[y * width + x],
                sample * pose.opacity,
                blend,
                decode,
                encode,
            );
        }
    }
    Ok(())
}
