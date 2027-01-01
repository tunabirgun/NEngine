//! Compare an opaque studio frame against a reference, using separate emission masks.

use image::{ColorType, ImageFormat, ImageReader, Rgb, RgbImage};
use std::{
    env,
    path::{Path, PathBuf},
    process::ExitCode,
};

const SIZE: (u32, u32) = (640, 400);

#[derive(Debug)]
struct Scores {
    iou: f64,
    foreground: usize,
    color_mae: f64,
    luminance_mae: f64,
    p95_channel: usize,
    background_mae: f64,
}

impl Scores {
    fn check(&self) -> Result<(), String> {
        let mut failures = Vec::new();
        if !(0.99..=1.0).contains(&self.iou) {
            failures.push("silhouette IoU < 0.99");
        }
        if !(0.0..=12.0).contains(&self.color_mae) {
            failures.push("foreground RGB MAE > 12");
        }
        if !(0.0..=0.04).contains(&self.luminance_mae) {
            failures.push("linear luminance MAE > 0.04");
        }
        if self.p95_channel > 40 {
            failures.push("95th percentile max channel error > 40");
        }
        if !(0.0..=2.0).contains(&self.background_mae) {
            failures.push("background RGB MAE > 2");
        }
        if failures.is_empty() {
            Ok(())
        } else {
            Err(failures.join(", "))
        }
    }
}

fn linear(code: u8) -> f64 {
    let v = f64::from(code) / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn load(path: &Path) -> Result<RgbImage, String> {
    let frame = read_png(path, SIZE)?;
    if frame.dimensions() != SIZE {
        return Err("Expected a 640 by 400 frame".into());
    }
    Ok(frame)
}

fn read_png(path: &Path, max: (u32, u32)) -> Result<RgbImage, String> {
    let mut reader = ImageReader::with_format(
        std::io::BufReader::new(std::fs::File::open(path).map_err(|e| e.to_string())?),
        ImageFormat::Png,
    );
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(max.0);
    limits.max_image_height = Some(max.1);
    reader.limits(limits);
    let image = reader.decode().map_err(|e| e.to_string())?;
    if !matches!(image.color(), ColorType::Rgb8 | ColorType::Rgba8)
        || image
            .as_rgba8()
            .is_some_and(|img| img.pixels().any(|p| p[3] != 255))
    {
        return Err("Expected opaque 8-bit RGB or RGBA".into());
    }
    Ok(image.into_rgb8())
}

fn mask(pixel: &Rgb<u8>) -> Result<bool, String> {
    if pixel[0] != pixel[1] || pixel[1] != pixel[2] {
        return Err("Mask contains colored pixels".into());
    }
    Ok(pixel[0] >= 128)
}

fn compare(
    a: &RgbImage,
    b: &RgbImage,
    a_mask: &RgbImage,
    b_mask: &RgbImage,
) -> Result<Scores, String> {
    if [b, a_mask, b_mask]
        .iter()
        .any(|im| im.dimensions() != a.dimensions())
    {
        return Err("Input dimensions differ".into());
    }
    let lut: [f64; 256] = std::array::from_fn(|i| linear(i as u8));
    let luminance = |p: &Rgb<u8>| {
        0.2126 * lut[p[0] as usize] + 0.7152 * lut[p[1] as usize] + 0.0722 * lut[p[2] as usize]
    };
    let (mut intersection, mut foreground, mut background) = (0usize, 0usize, 0usize);
    let (mut color_error, mut light_error, mut bg_error) = (0u64, 0.0, 0u64);
    let mut histogram = [0usize; 256];
    let mut first = [None; 2];
    let mut varies = [false; 2];
    for ((p, q), (m, n)) in a
        .pixels()
        .zip(b.pixels())
        .zip(a_mask.pixels().zip(b_mask.pixels()))
    {
        let (in_ref, in_native) = (mask(m)?, mask(n)?);
        let errors = [0, 1, 2].map(|i| p[i].abs_diff(q[i]));
        let sum = errors.iter().copied().map(u64::from).sum::<u64>();
        if in_ref || in_native {
            foreground += 1;
            intersection += usize::from(in_ref && in_native);
            color_error += sum;
            light_error += (luminance(p) - luminance(q)).abs();
            histogram[usize::from(*errors.iter().max().unwrap())] += 1;
            if in_ref && in_native {
                for (i, pixel) in [p, q].into_iter().enumerate() {
                    varies[i] |= *first[i].get_or_insert(*pixel) != *pixel;
                }
            }
        } else {
            background += 1;
            bg_error += sum;
        }
    }
    if intersection == 0 || background == 0 {
        return Err("Masks must share foreground and background".into());
    }
    if varies.contains(&false) {
        return Err("Flat foreground cannot verify studio shading".into());
    }
    let rank = (foreground * 95).div_ceil(100);
    let mut seen = 0;
    let p95_channel = histogram
        .iter()
        .position(|count| {
            seen += count;
            seen >= rank
        })
        .unwrap();
    Ok(Scores {
        iou: intersection as f64 / foreground as f64,
        foreground,
        color_mae: color_error as f64 / (3 * foreground) as f64,
        luminance_mae: light_error / foreground as f64,
        p95_channel,
        background_mae: bg_error as f64 / (3 * background) as f64,
    })
}

fn full_frame(reference: &RgbImage, sample: &RgbImage) -> Result<[f64; 3], String> {
    if reference.dimensions() != sample.dimensions() || reference.is_empty() {
        return Err("Expected two frames of equal, nonzero size".into());
    }
    let (mut total, mut squares, mut signed) = (0i64, 0i64, 0i64);
    for (&a, &b) in reference.as_raw().iter().zip(sample.as_raw()) {
        let d = i64::from(b) - i64::from(a);
        total += d.abs();
        squares += d * d;
        signed += d;
    }
    let n = reference.len() as f64;
    Ok([
        total as f64 / n,
        (squares as f64 / n).sqrt(),
        signed as f64 / n,
    ])
}

fn run() -> Result<(), String> {
    let paths: Vec<_> = env::args_os().skip(1).map(PathBuf::from).collect();
    if let [flag, reference, sample] = paths.as_slice()
        && flag == Path::new("--frame")
    {
        let dimensions = (4096, 4096);
        let [mae, rms, bias] = full_frame(
            &read_png(reference, dimensions)?,
            &read_png(sample, dimensions)?,
        )?;
        println!("Full-frame RGB MAE {mae:.3}/255, RMS {rms:.3}/255, signed mean {bias:.3}/255");
        return Ok(());
    }
    let [reference, native, ref_mask, native_mask] = paths.as_slice() else {
        return Err("Usage: compare eevee.png native.png eevee-mask.png native-mask.png or compare --frame reference.png sample.png".into());
    };
    let mut inputs = std::collections::HashSet::new();
    for path in &paths {
        if !inputs.insert(path.canonicalize().map_err(|e| e.to_string())?) {
            return Err("Use distinct inputs for all four renders".into());
        }
    }
    let scores = compare(
        &load(reference)?,
        &load(native)?,
        &load(ref_mask)?,
        &load(native_mask)?,
    )?;
    println!(
        "Foreground union {} pixels, silhouette IoU {:.5}",
        scores.foreground, scores.iou
    );
    println!(
        "Foreground RGB MAE {:.3}/255, max-channel p95 {}/255",
        scores.color_mae, scores.p95_channel
    );
    println!(
        "Linear luminance MAE {:.5}, background RGB MAE {:.3}/255",
        scores.luminance_mae, scores.background_mae
    );
    scores.check()
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_frame_reports_signed_bias_and_per_channel_error() {
        let a = RgbImage::from_pixel(1, 1, Rgb([3, 4, 5]));
        let b = RgbImage::from_pixel(1, 1, Rgb([0, 8, 5]));
        let [mae, rms, bias] = full_frame(&a, &b).unwrap();
        assert_eq!(mae, 7. / 3.);
        assert_eq!(bias, 1. / 3.);
        assert_eq!(rms, (25f64 / 3.).sqrt());
        assert!(full_frame(&a, &RgbImage::new(1, 2)).is_err());
        assert!(full_frame(&RgbImage::new(0, 1), &RgbImage::new(0, 1)).is_err());
    }

    fn fixture() -> (RgbImage, RgbImage) {
        let image = RgbImage::from_fn(10, 10, |x, _| match x {
            0 => Rgb([0; 3]),
            1 => Rgb([255; 3]),
            _ => Rgb([64; 3]),
        });
        let mask = RgbImage::from_fn(10, 10, |x, _| Rgb([if x < 2 { 255 } else { 0 }; 3]));
        (image, mask)
    }

    #[test]
    fn known_values_and_symmetry() {
        let (frame, mask) = fixture();
        let equal = compare(&frame, &frame, &mask, &mask).unwrap();
        assert_eq!(equal.iou, 1.0);
        assert_eq!(equal.color_mae, 0.0);
        equal.check().unwrap();
        let mut other = frame.clone();
        other.put_pixel(0, 0, Rgb([255, 0, 0]));
        let result = compare(&frame, &other, &mask, &mask).unwrap();
        assert_eq!(result.foreground, 20);
        assert_eq!(result.color_mae, 255.0 / 60.0);
        assert!((result.luminance_mae - 0.2126 / 20.0).abs() < 1e-12);
        assert_eq!(result.p95_channel, 0);
        other.put_pixel(0, 1, Rgb([255, 0, 0]));
        let reversed = compare(&other, &frame, &mask, &mask).unwrap();
        assert_eq!(reversed.color_mae, 2.0 * result.color_mae);
        assert_eq!(reversed.p95_channel, 255);
        assert!(reversed.check().unwrap_err().contains("percentile"));
    }

    #[test]
    fn detects_moved_silhouette_and_exposure() {
        let (frame, mask) = fixture();
        let mut shifted = mask.clone();
        shifted.put_pixel(2, 3, Rgb([255; 3]));
        let changed = compare(&frame, &frame, &mask, &shifted).unwrap();
        assert_eq!(changed.iou, 20.0 / 21.0);
        assert!(changed.check().unwrap_err().contains("IoU"));
        let mut dimmed = frame.clone();
        dimmed.pixels_mut().for_each(|p| p.0 = p.0.map(|v| v / 2));
        let failures = compare(&frame, &dimmed, &mask, &mask)
            .unwrap()
            .check()
            .unwrap_err();
        for part in ["foreground RGB", "luminance", "background RGB"] {
            assert!(failures.contains(part));
        }
    }

    #[test]
    fn rejects_missing_or_invalid_signal() {
        let (frame, mask) = fixture();
        let blank = RgbImage::new(10, 10);
        let solid = RgbImage::from_pixel(10, 10, Rgb([240, 100, 10]));
        assert!(compare(&frame, &frame, &mask, &blank).is_err());
        assert!(compare(&frame, &blank, &mask, &mask).is_err());
        assert!(compare(&frame, &solid, &mask, &mask).is_err());
        assert!(compare(&frame, &frame, &mask, &RgbImage::new(10, 9)).is_err());
        let mut tinted = mask.clone();
        tinted.put_pixel(5, 2, Rgb([0, 255, 0]));
        assert!(compare(&frame, &frame, &mask, &tinted).is_err());
        let mut scores = compare(&frame, &frame, &mask, &mask).unwrap();
        scores.luminance_mae = f64::NAN;
        assert!(scores.check().is_err());
    }
}
