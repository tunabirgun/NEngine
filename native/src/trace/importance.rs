//! Compensated environment sampling for MIS with a full-support BSDF.
use crate::environment::Panorama;
use exr::prelude::f16;
use std::f64::consts::{PI, TAU};

pub(super) struct Distribution {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) depths: u32,
    // Row-major. After the alias choice, read the PDF from the chosen cell.
    pub(super) entries: Vec<[u32; 3]>,
}

#[derive(Clone, Copy)]
enum Axis {
    Longitude,
    Latitude,
}

// Integrate the two linear basis functions between successive texel centers.
// Splitting each destination cell at every center also handles fractional
// reductions. The GPU wraps longitude and clamps latitude at the poles.
fn spans(source: usize, cells: usize, axis: Axis) -> Vec<Vec<(usize, f64)>> {
    let step = PI / source as f64;
    let edge = |i: usize| (i * source) as f64 / cells as f64 - 0.5;
    let address = |i: isize| match axis {
        Axis::Longitude => i.rem_euclid(source as isize) as usize,
        Axis::Latitude => i.clamp(0, source as isize - 1) as usize,
    };
    let mut weights = vec![Vec::<(usize, f64)>::new(); cells];
    for (cell, taps) in weights.iter_mut().enumerate() {
        let start = edge(cell);
        let end = edge(cell + 1);
        for j in start.floor() as isize..end.ceil() as isize {
            let a = start.max(j as f64);
            let b = end.min(j as f64 + 1.);
            let mid = 0.5 * (a + b);
            let (area, moment) = match axis {
                Axis::Longitude => ((b - a) * TAU / source as f64, 0.),
                Axis::Latitude => {
                    // Integrate sin(theta) and its first moment around the
                    // segment midpoint, expressed in source texel units.
                    let (s, c) = ((mid + 0.5) * step).sin_cos();
                    let half = 0.5 * (b - a) * step;
                    let (sh, ch) = half.sin_cos();
                    (2. * s * sh, 2. * c * (sh - half * ch) / step)
                }
            };
            let right = ((mid - j as f64) * area + moment).clamp(0., area);
            for (index, weight) in [(address(j), area - right), (address(j + 1), right)] {
                if let Some((previous, w)) = taps.last_mut()
                    && *previous == index
                {
                    *w += weight;
                } else {
                    taps.push((index, weight));
                }
            }
        }
    }
    weights
}

pub(super) fn distribution(map: &Panorama) -> Option<Distribution> {
    let (sw, sh) = (map.width() as usize, map.height() as usize);
    let (w, h) = (sw.min(512), sh.min(256));
    let columns = spans(sw, w, Axis::Longitude);
    let rows = spans(sh, h, Axis::Latitude);
    let mut mass = vec![0.; w * h];
    let mut areas = Vec::with_capacity(h);
    // Scatter each horizontally integrated line to its overlapping rows.
    // This decodes each half-float pixel once, even at full table resolution.
    let mut destinations = vec![Vec::new(); sh];
    for (row, ys) in rows.into_iter().enumerate() {
        let mut height = 0.;
        for (y, dy) in ys {
            height += dy;
            destinations[y].push((row, dy));
        }
        areas.push(height * TAU / w as f64);
    }
    let mut luminance = vec![0.; sw];
    let mut line = vec![0.; w];
    for (pixels, targets) in map.pixels().chunks_exact(sw).zip(destinations) {
        for (value, &[r, g, b, _]) in luminance.iter_mut().zip(pixels) {
            let [r, g, b] = [r, g, b].map(|v| f16::from_bits(v).to_f32() as f64);
            *value = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        for (dst, xs) in line.iter_mut().zip(&columns) {
            *dst = xs.iter().map(|&(x, dx)| luminance[x] * dx).sum::<f64>();
        }
        for (row, dy) in targets {
            for (cell, &value) in mass[row * w..(row + 1) * w].iter_mut().zip(&line) {
                *cell += value * dy;
            }
        }
    }

    // Subtract the spherical mean, so uniform fill is left to BSDF sampling.
    // Skip an extra shadow ray for black maps or peaks within 1% of the mean.
    let mean = mass.iter().sum::<f64>() / (2. * TAU);
    let mut peak = 0_f64;
    let mut second = 0_f64;
    for (row, &area) in mass.chunks_exact_mut(w).zip(&areas) {
        for m in row {
            peak = peak.max(*m / area);
            second += *m * *m / area;
            *m = (*m - mean * area).max(0.);
        }
    }
    if peak <= mean * 1.01 {
        return None;
    }

    // Walker–Vose alias method. Scale each mass by the number of bins so a
    // full bin has unit mass. Round only the final GPU thresholds and PDFs.
    let total = mass.iter().sum::<f64>();
    let n = mass.len();
    let mut entries = Vec::with_capacity(n);
    let (mut small, mut large) = (Vec::new(), Vec::new());
    for (i, m) in mass.iter_mut().enumerate() {
        let p = *m / total;
        let pdf = (p / areas[i / w]) as f32;
        // Residual bins after roundoff retain their initial self-selection.
        entries.push([1_f32.to_bits(), i as u32, pdf.to_bits()]);
        *m = p * n as f64;
        if *m < 1. {
            small.push(i);
        } else {
            large.push(i);
        }
    }
    while !small.is_empty() && !large.is_empty() {
        let a = small.pop().unwrap();
        let b = large.pop().unwrap();
        let threshold = mass[a].clamp(0., 1.);
        entries[a][0] = (threshold as f32).to_bits();
        entries[a][1] = b as u32;
        mass[b] -= 1. - threshold;
        if mass[b] < 1. {
            small.push(b);
        } else {
            large.push(b);
        }
    }
    Some(Distribution {
        width: w as u32,
        height: h as u32,
        // The second direct sample only pays for itself when a small
        // region dominates the light (relative standard deviation > 1).
        depths: if second / (2. * TAU) > 2. * mean * mean {
            2
        } else {
            1
        },
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec3;

    // Recover exact probabilities from the packed GPU data without Monte Carlo noise.
    fn probabilities(d: &Distribution) -> Vec<f64> {
        let n = d.entries.len();
        assert_eq!(n, (d.width * d.height) as usize);
        let mut p = vec![0.; n];
        for (i, &[threshold, alias, _]) in d.entries.iter().enumerate() {
            let t = f32::from_bits(threshold) as f64;
            assert!((0.0..=1.0).contains(&t));
            p[i] += t / n as f64;
            p[alias as usize] += (1. - t) / n as f64;
        }
        let mut integral = 0.;
        for (i, &probability) in p.iter().enumerate() {
            let y = (i / d.width as usize) as f64;
            let step = PI / d.height as f64;
            let area = TAU / d.width as f64 * ((step * y).cos() - (step * (y + 1.)).cos());
            let pdf = f32::from_bits(d.entries[i][2]) as f64;
            assert!(pdf >= 0. && pdf.is_finite());
            assert!((pdf * area - probability).abs() < 1e-7, "cell {i}");
            integral += pdf * area;
        }
        assert!((integral - 1.).abs() < 1e-7);
        p
    }

    #[test]
    fn skips_black_constant_and_low_contrast_maps() {
        for (a, b) in [(0., 0.), (64000., 64000.), (1., 1.005)] {
            let map = Panorama::new(2, 1, vec![Vec3::splat(a), Vec3::splat(b)]).unwrap();
            assert!(distribution(&map).is_none());
        }
    }

    #[test]
    fn compensation_and_alias_probabilities_follow_solid_angle() {
        // A longitude profile repeated across all three rows. Each full-size
        // cell integrates 1/8 of each neighbor and 3/4 of its center. Row
        // areas differ by 1:2:1, independently of the filtering.
        let profile = [4., 2., 0., 0., 0., 1.];
        let pixels = profile.repeat(3).into_iter().map(Vec3::splat).collect();
        let map = Panorama::new(6, 3, pixels).unwrap();
        let p = probabilities(&distribution(&map).unwrap());
        let mean = 7. / 6.;
        let filtered: [f64; 6] = [3.375, 2., 0.25, 0., 0.125, 1.25];
        let weights = filtered.map(|v| (v - mean).max(0.));
        let total = 4. * weights.iter().sum::<f64>();
        for (i, &v) in p.iter().enumerate() {
            let area = if (6..12).contains(&i) { 2. } else { 1. };
            let expected = area * weights[i % 6] / total;
            assert!((v - expected).abs() < 1e-7, "cell {i}");
        }
    }

    #[test]
    fn tent_mass_wraps_longitude_and_clamps_at_both_poles() {
        for y in [0, 15] {
            let mut pixels = vec![Vec3::ZERO; 32 * 16];
            pixels[y * 32] = Vec3::splat(64000.);
            let map = Panorama::new(32, 16, pixels).unwrap();
            let d = distribution(&map).unwrap();
            assert_eq!(d.depths, 2);
            let p = probabilities(&d);
            for (i, &v) in p.iter().enumerate() {
                let lit = (i / 32).abs_diff(y) <= 1 && matches!(i % 32, 0 | 1 | 31);
                assert_eq!(v > 1e-9, lit, "pole {y} cell {i}");
            }
            assert!((p[y * 32 + 1] - p[y * 32 + 31]).abs() < 1e-7);
        }
    }

    #[test]
    fn constant_radiance_integrates_to_each_destination_solid_angle() {
        for source in [1, 3, 256, 257, 509, 2048] {
            let cells = source.min(256);
            for (i, weights) in spans(source, cells, Axis::Latitude).iter().enumerate() {
                let angle = PI / cells as f64;
                let area = (i as f64 * angle).cos() - ((i + 1) as f64 * angle).cos();
                let total = weights.iter().map(|&(_, w)| w).sum::<f64>();
                assert!((total - area).abs() < 1e-12);
            }
            for weights in spans(2 * source, 2 * cells, Axis::Longitude) {
                let total = weights.iter().map(|&(_, w)| w).sum::<f64>();
                assert!((total - PI / cells as f64).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn non_integral_reduction_splits_a_single_bright_texel_at_both_boundaries() {
        let mut pixels = vec![Vec3::ZERO; 514 * 257];
        pixels[514 + 1] = Vec3::splat(64000.);
        let map = Panorama::new(514, 257, pixels).unwrap();
        let d = distribution(&map).unwrap();
        assert_eq!([d.width, d.height], [512, 256]);
        let p = probabilities(&d);
        // Independent midpoint quadrature of one tent on each axis. Its
        // support covers three destination cells per axis, including the
        // small piece beyond the far edge of the old box footprint.
        let step = PI / 256.;
        let integrate = |cell: usize, latitude: bool| {
            let n = 4096;
            (0..n)
                .map(|i| {
                    let angle = (cell as f64 + (i as f64 + 0.5) / n as f64) * step;
                    let tent = (1. - (angle * 257. / PI - 1.5).abs()).max(0.);
                    tent * if latitude { angle.sin() } else { 1. }
                })
                .sum::<f64>()
                * step
                / n as f64
        };
        let xs = [0, 1, 2].map(|i| integrate(i, false));
        let ys = [0, 1, 2].map(|i| integrate(i, true));
        let mean = xs.iter().sum::<f64>() * ys.iter().sum::<f64>() / (2. * TAU);
        let mut expected = [0.; 9];
        for (y, dy) in ys.into_iter().enumerate() {
            let area = step * ((step * y as f64).cos() - (step * (y + 1) as f64).cos());
            for (x, dx) in xs.into_iter().enumerate() {
                expected[y * 3 + x] = dx * dy - mean * area;
            }
        }
        let total = expected.iter().sum::<f64>();
        assert_eq!(p.iter().filter(|&&x| x > 1e-9).count(), 9);
        for (i, &value) in expected.iter().enumerate() {
            assert!(
                (p[i / 3 * 512 + i % 3] - value / total).abs() < 1e-7,
                "tap {i}"
            );
        }
    }
}
