//! Check full-canvas APNGs and MOVs written by files::animation. Pixel thresholds
//! operate on displayed 8-bit samples. They cannot identify an intended edit
//! or establish that an animation depicts the right scene.
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};

#[cfg(test)]
mod tests;

const TILE: usize = 16;
const CUT: f64 = 48.;
const FLASH: f64 = 40.;
const REVERSAL: f64 = 4.;
const POP: f64 = 64.;

#[derive(Debug, PartialEq)]
pub struct Marker {
    pub frame: u32,
    pub label: &'static str,
    /// Pixel bounds in the source movie, with an exclusive upper corner.
    pub tile: Option<[u32; 4]>,
}

impl Marker {
    fn new(frame: usize, label: &'static str) -> Self {
        Self {
            frame: frame as u32,
            label,
            tile: None,
        }
    }
}

pub struct Review {
    pub text: Result<String, String>,
    pub markers: Vec<Marker>,
}

pub fn check(path: &Path, expected_frames: u32, fps: u32, looped: bool) -> Result<String, String> {
    inspect(path, expected_frames, fps, looped, false)
}
pub fn check_alpha(
    path: &Path,
    expected_frames: u32,
    fps: u32,
    looped: bool,
) -> Result<String, String> {
    inspect(path, expected_frames, fps, looped, true)
}
fn inspect(
    path: &Path,
    expected_frames: u32,
    fps: u32,
    looped: bool,
    alpha: bool,
) -> Result<String, String> {
    check_timing(expected_frames, fps)?;
    let file = File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 80 << 30 {
        return Err("Select a regular APNG file up to 80 GiB".into());
    }
    let mut input = BufReader::new(file);
    let mut options = png::DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    let mut decoder = png::Decoder::new_with_options(&mut input, options);
    let info = decoder
        .read_header_info()
        .map_err(|e| format!("PNG header · {e}"))?;
    let (w, h) = (info.width, info.height);
    check_budget(w, h, expected_frames)?;
    if info.color_type != png::ColorType::Rgba
        || info.bit_depth != png::BitDepth::Eight
        || info.interlaced
    {
        return Err("Expected non-interlaced RGBA8 frames".into());
    }
    let mut reader = decoder
        .read_info()
        .map_err(|e| format!("APNG header · {e}"))?;
    let animation = reader
        .info()
        .animation_control
        .ok_or("Expected an animated PNG")?;
    if animation.num_frames != expected_frames || animation.num_plays != 0 {
        return Err(format!(
            "APNG declares {} frames and {} plays. Expected {expected_frames} frames and unlimited playback.",
            animation.num_frames, animation.num_plays
        ));
    }
    let result = scan(
        [w, h],
        [expected_frames, fps],
        looped,
        alpha,
        &mut Vec::new(),
        |frame, pixels| {
            let out = reader
                .next_frame(pixels.as_flattened_mut())
                .map_err(|e| format!("Frame {frame} · {e}"))?;
            let fc = reader
                .info()
                .frame_control
                .ok_or_else(|| format!("Missing animation control at frame {frame}"))?;
            if (out.width, out.height) != (w, h)
                || (fc.x_offset, fc.y_offset) != (0, 0)
                || fc.blend_op != png::BlendOp::Source
                || fc.dispose_op != png::DisposeOp::None
            {
                return Err(format!(
                    "Expected a complete {w} × {h} replacement at frame {frame}"
                ));
            }
            if (fc.delay_num, fc.delay_den) != (1, fps as u16) {
                return Err(format!(
                    "Frame {frame} has a delay of {}/{} s. Expected 1/{fps} s.",
                    fc.delay_num, fc.delay_den
                ));
            }
            Ok(())
        },
    )?;
    // finish() consumes any remaining frames as well as IEND.
    let last = reader.info().frame_control.map(|f| f.sequence_number);
    reader
        .finish()
        .map_err(|e| format!("After frame {expected_frames} · {e}"))?;
    if last != reader.info().frame_control.map(|f| f.sequence_number)
        || !input.fill_buf().map_err(|e| e.to_string())?.is_empty()
    {
        return Err(format!("Unexpected data after frame {expected_frames}"));
    }
    Ok(result)
}

pub fn check_movie(
    path: &Path,
    frames: u32,
    fps: u32,
    looped: bool,
    alpha: bool,
) -> Result<String, String> {
    check_timing(frames, fps)?;
    let mut movie = crate::movie_reader::Movie::open(path)?;
    let [n, rate] = movie.timeline();
    if [frames, fps] != [n, rate] {
        return Err(format!(
            "MOV declares {n} frames at {rate} fps. Expected {frames} frames at {fps} fps."
        ));
    }
    review_movie(&mut movie, looped, alpha, |_| true).text
}

// Use the same open movie for inspection and playback, even if another
// export replaces its path. The callback can cancel before each decode.
pub fn review_movie(
    movie: &mut crate::movie_reader::Movie,
    looped: bool,
    alpha: bool,
    mut proceed: impl FnMut(u32) -> bool,
) -> Review {
    let [frames, fps] = movie.timeline();
    let [w, h] = movie.size();
    let mut markers = Vec::new();
    let text = check_timing(frames, fps)
        .and_then(|_| check_budget(w, h, frames))
        .and_then(|_| {
            scan(
                [w, h],
                [frames, fps],
                looped,
                alpha,
                &mut markers,
                |frame, pixels| {
                    if !proceed(frame) {
                        return Err("Frame check cancelled".into());
                    }
                    pixels
                        .as_flattened_mut()
                        .copy_from_slice(&movie.read(frame)?);
                    Ok(())
                },
            )
        });
    Review { text, markers }
}

fn check_timing(expected_frames: u32, fps: u32) -> Result<(), String> {
    if !(2..=100_000).contains(&expected_frames) || !(1..=240).contains(&fps) {
        return Err("Check an animation with 2 to 100000 frames at 1 to 240 fps".into());
    }
    Ok(())
}
fn check_budget(w: u32, h: u32, expected_frames: u32) -> Result<(), String> {
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) || w * h > 4096 * 2160 {
        return Err(format!(
            "Invalid {w} × {h} canvas. Use the 4K render limits."
        ));
    }
    if u64::from(w * h) * u64::from(expected_frames) > 1 << 34 {
        return Err("Clip exceeds the 2^34 pixel budget. Check shorter sections.".into());
    }
    Ok(())
}
fn scan(
    [w, h]: [u32; 2],
    [expected_frames, fps]: [u32; 2],
    looped: bool,
    alpha: bool,
    markers: &mut Vec<Marker>,
    mut next: impl FnMut(u32, &mut [[u8; 4]]) -> Result<(), String>,
) -> Result<String, String> {
    let mut pixels = vec![[0u8; 4]; (w * h) as usize];
    let mut prev = pixels.clone();
    let mut first = Vec::new();
    let mut steps = Vec::with_capacity(expected_frames as usize);
    let mut luma = Vec::with_capacity(expected_frames as usize);
    let mut transparent = 0u64;
    let mut partial = 0u64;
    for frame in 1..=expected_frames {
        next(frame, &mut pixels)?;
        if alpha {
            // Compare the displayed image over a fixed neutral checker.
            // Hidden colors must never create apparent motion.
            for (i, p) in pixels.iter_mut().enumerate() {
                let a = u32::from(p[3]);
                if a == 255 {
                    continue;
                }
                transparent += u64::from(a == 0);
                partial += u64::from(a != 0);
                let x = i % w as usize;
                let y = i / w as usize;
                let matte = if (x / 16 + y / 16).is_multiple_of(2) {
                    72
                } else {
                    176
                };
                for v in &mut p[..3] {
                    *v = ((u32::from(*v) * a + matte * (255 - a) + 127) / 255) as u8;
                }
                p[3] = 255;
            }
        }
        luma.push(brightness(&pixels, frame).inspect_err(|_| {
            markers.push(Marker::new(frame as usize, "Check image"));
        })?);
        if frame > 1 {
            steps.push(compare(&prev, &pixels, w as usize));
        } else if looped {
            first.clone_from(&pixels);
        }
        std::mem::swap(&mut prev, &mut pixels);
    }
    if looped {
        steps.push(compare(&prev, &first, w as usize));
    }
    let mut result = report(&luma, &steps, fps, looped, w, h, markers)?;
    if alpha {
        result = result.replace("opaque RGBA8", "RGBA8");
        result.push_str(&format!("\nChecked over a gray checkerboard · {transparent} transparent and {partial} partially covered pixels across all frames"));
    }
    Ok(result)
}

fn brightness(pixels: &[[u8; 4]], frame: u32) -> Result<f64, String> {
    let mut sum = 0u64;
    let mut dark = 0;
    for &[r, g, b, a] in pixels {
        if a != 255 {
            return Err(format!(
                "Frame {frame} has alpha {a}. Expected opaque pixels."
            ));
        }
        dark += usize::from(r.max(g).max(b) <= 4);
        sum += 54 * u64::from(r) + 183 * u64::from(g) + 19 * u64::from(b);
    }
    if dark as u64 * 1000 >= pixels.len() as u64 * 999 {
        return Err(format!(
            "Black frame {frame} · {dark} of {} pixels have all channels at or below 4",
            pixels.len()
        ));
    }
    Ok(sum as f64 / (256. * pixels.len() as f64))
}

#[derive(Default)]
struct Step {
    identical: bool,
    change: f64,
    pop: f64,
    position: (usize, usize),
}

fn compare(prev: &[[u8; 4]], next: &[[u8; 4]], width: usize) -> Step {
    let mut step = Step {
        identical: prev == next,
        ..Default::default()
    };
    if step.identical {
        return step;
    }
    let height = next.len() / width;
    for y in (0..height).step_by(TILE) {
        for x in (0..width).step_by(TILE) {
            let tw = TILE.min(width - x);
            let th = TILE.min(height - y);
            let mut delta = [0i32; 3];
            for row in y..y + th {
                let start = row * width + x;
                for (a, b) in prev[start..start + tw].iter().zip(&next[start..start + tw]) {
                    for c in 0..3 {
                        delta[c] += i32::from(b[c]) - i32::from(a[c]);
                    }
                }
            }
            // Average within each tile before taking absolute differences so
            // fine texture moving across the screen does not imply a cut.
            let total = delta.iter().map(|v| v.abs()).sum::<i32>() as f64;
            step.change += total;
            let local = total / (3 * tw * th) as f64;
            if tw >= 8 && th >= 8 && local >= POP && local > step.pop {
                let change = local.min(residual(prev, next, width, x, y, tw, th));
                if change >= POP && change > step.pop {
                    step.pop = change;
                    step.position = (x, y);
                }
            }
        }
    }
    step.change /= (next.len() * 3) as f64;
    step
}

// Check a 4 × 4 sample grid for a matching patch up to three pixels away.
fn residual(
    prev: &[[u8; 4]],
    next: &[[u8; 4]],
    width: usize,
    x: usize,
    y: usize,
    tw: usize,
    th: usize,
) -> f64 {
    let mut best = f64::INFINITY;
    for py in y.saturating_sub(3)..=(y + 3).min(next.len() / width - th) {
        for px in x.saturating_sub(3)..=(x + 3).min(width - tw) {
            let mut distance = 0;
            for j in 0..4 {
                for i in 0..4 {
                    let offset = ((2 * j + 1) * th / 8) * width + (2 * i + 1) * tw / 8;
                    let a = prev[py * width + px + offset];
                    let b = next[y * width + x + offset];
                    for c in 0..3 {
                        distance += u32::from(a[c].abs_diff(b[c]));
                    }
                }
            }
            best = best.min(distance as f64 / 48.);
            if best < POP {
                return best;
            }
        }
    }
    best
}

fn report(
    luma: &[f64],
    steps: &[Step],
    fps: u32,
    looped: bool,
    w: u32,
    h: u32,
    markers: &mut Vec<Marker>,
) -> Result<String, String> {
    let frames = luma.len();
    let time = |count: usize| count as f64 / fps as f64;
    let mut reviews = Vec::new();
    let mut peak_rgb = 0f64;
    let mut peak_luma = 0f64;
    let mut pop = (0., 0, (0, 0));
    let mut alternation = (0., 0);
    for (i, step) in steps.iter().enumerate() {
        let j = (i + 1) % frames;
        let delta = luma[j] - luma[i];
        peak_rgb = peak_rgb.max(step.change);
        peak_luma = peak_luma.max(delta.abs());
        if step.change >= CUT || delta.abs() >= FLASH {
            markers.push(Marker::new(j + 1, "Cut or flash"));
            let seam = if j == 0 { " at the loop seam" } else { "" };
            return Err(format!(
                "Possible cut or flash{seam} · frames {} to {} · mean RGB change {:.2} (limit {CUT}), luma step {delta:+.2} (limit ±{FLASH})",
                i + 1,
                j + 1,
                step.change
            ));
        }
        if step.pop > pop.0 {
            pop = (step.pop, j + 1, step.position);
        }
        if i > 0 || looped {
            let before = luma[i] - luma[(i + frames - 1) % frames];
            let reversal = delta.abs().min(before.abs());
            if before * delta < 0. && reversal > alternation.0 {
                alternation = (reversal, i + 1);
            }
        }
    }
    if alternation.0 >= REVERSAL {
        markers.push(Marker::new(alternation.1, "Brightness"));
        reviews.push(format!("Brightness alternation at frame {} · luma changes by at least {:.2} in both directions (threshold {REVERSAL})", alternation.1, alternation.0));
    }
    if pop.0 >= POP {
        let (change, frame, (x, y)) = pop;
        markers.push(Marker {
            tile: Some([
                x as u32,
                y as u32,
                w.min((x + TILE) as u32),
                h.min((y + TILE) as u32),
            ]),
            ..Marker::new(frame, "Local change")
        });
        reviews.push(format!("Possible local pop at frame {frame} · tile at pixel ({x}, {y}) changed by {change:.2} after a ±3 px search (threshold {POP})"));
    }
    let held = steps.iter().filter(|s| s.identical).count();
    if held == steps.len() {
        markers.push(Marker::new(1, "Frozen clip"));
        return Err(format!("Frozen clip · frames 1 to {frames} are identical"));
    }
    let prefix = if looped {
        steps.iter().take_while(|s| s.identical).count()
    } else {
        0
    };
    let mut run = 0;
    let mut longest = 0;
    let mut start = 0;
    for (i, step) in steps.iter().chain(&steps[..prefix]).enumerate() {
        run = if step.identical { run + 1 } else { 0 };
        if run > longest {
            longest = run;
            start = i + 2 - run;
        }
    }
    if longest > 0 {
        markers.push(Marker::new(start, "Hold"));
        let hold = format!(
            "{longest} exact repeats from frame {start} ({:.3} s, limit 0.5 s)",
            time(longest)
        );
        if time(longest) >= 0.5 {
            return Err(format!("Frozen stretch · {hold}"));
        }
        reviews.push(format!("Check the hold · {hold}"));
    }

    let seam = if looped {
        "loop seam checked"
    } else {
        "loop seam excluded"
    };
    let mut text = format!(
        "Frames PASS · {frames} opaque RGBA8 frames at {fps} fps · {:.3} s · {w} × {h} · {seam}\nPeak change on a 0–255 scale · tile-averaged RGB {peak_rgb:.2} · mean luma {peak_luma:.2} · {held} exact repeats",
        time(frames)
    );
    for warning in reviews {
        text.push_str("\nREVIEW · ");
        text.push_str(&warning);
    }
    Ok(text)
}
