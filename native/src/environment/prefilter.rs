//! Latitude-longitude lighting in linear radiance. The original map is mip 0.
use super::Panorama;
use exr::prelude::f16;
use glam::{DVec3, Vec3, Vec4};
use std::f64::consts::{PI, TAU};

#[derive(Debug)]
pub struct Lighting {
    pub diffuse: [Vec4; 9],
    pub levels: Vec<Vec<[u16; 4]>>,
}

fn pack(rgb: Vec3) -> [u16; 4] {
    rgb.clamp(Vec3::ZERO, Vec3::splat(65504.))
        .extend(1.)
        .to_array()
        .map(|v| f16::from_f32(v).to_bits())
}

// Project a piecewise constant panorama onto the first three SH bands.
// The measure is d(longitude) dy, with y = sin(latitude). Integrate over
// texel boundaries so even a constant 2 × 1 map has no directional terms.
struct Projection {
    longitude: Vec<[f64; 4]>,
    sums: [DVec3; 9],
}

impl Projection {
    fn new(w: usize) -> Self {
        let half = PI / w as f64;
        let sinc = |x: f64| x.sin() / x;
        let longitude = (0..w)
            .map(|x| {
                let angle = (2 * x + 1) as f64 * half - PI;
                let (s, c) = angle.sin_cos();
                let (s2, c2) = (2. * angle).sin_cos();
                [
                    s * sinc(half),
                    c * sinc(half),
                    s2 * sinc(2. * half),
                    c2 * sinc(2. * half),
                ]
            })
            .collect();
        Self {
            longitude,
            sums: [DVec3::ZERO; 9],
        }
    }

    fn add(&mut self, row: &[Vec3], top: f64, bottom: f64) {
        let mut dc = DVec3::ZERO;
        let mut s = DVec3::ZERO;
        let mut c = DVec3::ZERO;
        let mut s2 = DVec3::ZERO;
        let mut c2 = DVec3::ZERO;
        for (&rgb, &[a, b, d, e]) in row.iter().zip(&self.longitude) {
            let v = rgb.as_dvec3();
            dc += v;
            s += v * a;
            c += v * b;
            s2 += v * d;
            c2 += v * e;
        }
        let (r0, y0) = top.sin_cos();
        let (r1, y1) = bottom.sin_cos();
        let dy = y0 - y1;
        let y = (y0 * y0 - y1 * y1) * 0.5;
        let yy = (y0.powi(3) - y1.powi(3)) / 3.;
        let r = (bottom - top + y0 * r0 - y1 * r1) * 0.5;
        let yr = (r1.powi(3) - r0.powi(3)) / 3.;
        let xx = (dc - c2) * (0.5 * (dy - yy));
        let zz = (dc + c2) * (0.5 * (dy - yy));
        // Direction is (sin(longitude) r, y, -cos(longitude) r).
        let moments = [
            dc * dy,
            s * r,
            dc * y,
            -c * r,
            s * yr,
            -c * yr,
            3. * zz - dc * dy,
            -s2 * (0.5 * (dy - yy)),
            xx - dc * yy,
        ];
        for (sum, value) in self.sums.iter_mut().zip(moments) {
            *sum += value;
        }
    }

    fn finish(self) -> [Vec4; 9] {
        // Ramamoorthi & Hanrahan (2001). Fold the SH normalizations and
        // cosine kernel divided by pi (1, 2/3, 1/4) into the polynomial.
        let factors = [
            1.,
            2.,
            2.,
            2.,
            15. / 4.,
            15. / 4.,
            5. / 16.,
            15. / 4.,
            15. / 16.,
        ];
        let scale = 0.5 / self.longitude.len() as f64;
        std::array::from_fn(|i| (self.sums[i] * (scale * factors[i])).as_vec3().extend(0.))
    }
}

struct Image {
    w: usize,
    h: usize,
    pixels: Vec<Vec3>,
}

impl Image {
    // Solid-angle box reduction. A destination column covers at most three
    // input columns, including fractional neighbors for odd dimensions.
    fn reduce(w: usize, h: usize, mut read: impl FnMut(usize, &mut [Vec3])) -> Self {
        let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
        let mut pixels = vec![Vec3::ZERO; nw * nh];
        let mut row = vec![Vec3::ZERO; w];
        let mut horizontal = vec![Vec3::ZERO; nw];
        for y in 0..h {
            read(y, &mut row);
            for (x, v) in horizontal.iter_mut().enumerate() {
                let a = x * w;
                let b = a + w;
                *v = Vec3::ZERO;
                let start = a / nw;
                for (k, &src) in row[start..b.div_ceil(nw)].iter().enumerate() {
                    let i = start + k;
                    let weight = b.min((i + 1) * nw) - a.max(i * nw);
                    *v += src * (weight as f32 / w as f32);
                }
            }
            let edge = |i: usize, n: usize| (PI * i as f64 / n as f64).cos();
            let top = edge(y, h);
            let bottom = edge(y + 1, h);
            for j in y * nh / h..((y + 1) * nh).div_ceil(h) {
                let a = edge(j, nh);
                let b = edge(j + 1, nh);
                let weight = ((a.min(top) - b.max(bottom)) / (a - b)) as f32;
                for (dst, &src) in pixels[j * nw..(j + 1) * nw].iter_mut().zip(&horizontal) {
                    *dst += src * weight;
                }
            }
        }
        Self {
            w: nw,
            h: nh,
            pixels,
        }
    }

    fn row(&self, i: usize) -> &[Vec3] {
        &self.pixels[i * self.w..(i + 1) * self.w]
    }
}

struct Tap {
    x: f64,
    y: f64,
    cosine: f64,
    area: f64,
}

// Split-sum GGX prefilter with V = N (Karis, 2013). Sample the reflected
// hemisphere directly, using paired points to cancel tangential bias.
fn kernel(roughness: f64, pairs: usize) -> Vec<Tap> {
    let a2 = roughness.powi(4);
    let mut taps = Vec::with_capacity(2 * pairs);
    for i in 0..pairs {
        let u = (i as f64 + 0.5) / (pairs as f64 * (1. + a2));
        let tangent2 = a2 * u / (1. - u);
        let cosine = (1. - tangent2) / (1. + tangent2);
        let radius = (1. - cosine * cosine).sqrt();
        let angle = PI * (i as f64 * 0.6180339887498949);
        let (s, c) = angle.sin_cos();
        // Solid angle represented by one sample, 1 / (count * pdf).
        let area =
            PI * (1. - cosine + a2 * (1. + cosine)).powi(2) / (a2 * (1. + a2) * (2 * pairs) as f64);
        for sign in [1., -1.] {
            taps.push(Tap {
                x: sign * radius * c,
                y: sign * radius * s,
                cosine,
                area,
            });
        }
    }
    taps
}

fn convolve(images: &[Image], level: usize, roughness: f64) -> Vec<[u16; 4]> {
    let Image { w, h, .. } = images[level];
    let taps = kernel(roughness, (16 << level).min(256));
    let scale = 1. / taps.iter().map(|t| t.cosine as f32).sum::<f32>();
    let rows = |start: usize, end: usize| {
        let mut out = Vec::with_capacity((end - start) * w);
        let mut line = vec![Vec3::ZERO; w];
        let mut sample = vec![Vec3::ZERO; images[0].w + 1];
        for row in start..end {
            line.fill(Vec3::ZERO);
            let (r, y) = (PI * (row as f64 + 0.5) / h as f64).sin_cos();
            for t in &taps {
                // Rotating around +Y changes only longitude. Compute the
                // footprint, source rows and latitude blend once per scanline.
                let sy = (y * t.cosine + r * t.y).clamp(-1., 1.);
                let v = sy.acos() / PI;
                let du = t.x.atan2(r * t.cosine - y * t.y) / TAU;
                let area = (1. - sy * sy).sqrt() * TAU * PI / images[0].pixels.len() as f64;
                let lod = (0.5 * (t.area / area.max(1e-15)).log2()).round().max(0.) as usize;
                let src = &images[lod.min(images.len() - 1)];
                let yy = (v * src.h as f64 - 0.5).max(0.);
                let a = src.row(yy as usize);
                let b = src.row((yy as usize + 1).min(src.h - 1));
                let fy = yy.fract() as f32;
                let weight = t.cosine as f32 * scale;
                for ((dst, &lo), &hi) in sample.iter_mut().zip(a).zip(b) {
                    *dst = (lo + (hi - lo) * fy) * weight;
                }
                sample[src.w] = sample[0];
                let step = src.w as f32 / w as f32;
                let offset =
                    ((du + 0.5 / w as f64) * src.w as f64 - 0.5).rem_euclid(src.w as f64) as f32;
                for (x, dst) in line.iter_mut().enumerate() {
                    let u = offset + step * x as f32;
                    let u = if u >= src.w as f32 {
                        u - src.w as f32
                    } else {
                        u
                    };
                    let i = u as usize;
                    *dst += sample[i] + (sample[i + 1] - sample[i]) * (u - i as f32);
                }
            }
            out.extend(line.iter().copied().map(pack));
        }
        out
    };
    if w * h < 65_536 {
        return rows(0, h);
    }
    std::thread::scope(|scope| {
        let Ok(worker) = std::thread::Builder::new().spawn_scoped(scope, || rows(h / 2, h)) else {
            return rows(0, h);
        };
        let mut pixels = rows(0, h / 2);
        pixels.extend(worker.join().unwrap());
        pixels
    })
}

pub fn build(map: &Panorama) -> Lighting {
    let w = map.width() as usize;
    let h = map.height() as usize;
    let mut projection = Projection::new(w);
    let first = Image::reduce(w, h, |y, row| {
        for (dst, p) in row.iter_mut().zip(&map.pixels()[y * w..]) {
            *dst = Vec3::new(
                f16::from_bits(p[0]).to_f32(),
                f16::from_bits(p[1]).to_f32(),
                f16::from_bits(p[2]).to_f32(),
            );
        }
        projection.add(
            row,
            PI * y as f64 / h as f64,
            PI * (y + 1) as f64 / h as f64,
        );
    });
    let diffuse = projection.finish();
    let mut images = vec![first];
    while let Some(prev) = images.last().filter(|im| im.w > 1 || im.h > 1) {
        images.push(Image::reduce(prev.w, prev.h, |y, row| {
            row.copy_from_slice(prev.row(y))
        }));
    }
    let mut levels = Vec::with_capacity(images.len());
    for level in 0..images.len() - 1 {
        let roughness = (level + 1) as f64 / images.len() as f64;
        levels.push(convolve(&images, level, roughness));
    }
    levels.push(vec![pack(diffuse[0].truncate())]);
    Lighting { diffuse, levels }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sky(w: u32, color: impl Fn(Vec3) -> Vec3) -> Panorama {
        let mut pixels = Vec::new();
        for y in 0..w / 2 {
            let (r, h) = ((y as f64 + 0.5) * TAU / w as f64).sin_cos();
            for x in 0..w {
                let (s, c) = ((x as f64 + 0.5) * TAU / w as f64 - PI).sin_cos();
                pixels.push(color(DVec3::new(s * r, h, -c * r).as_vec3()));
            }
        }
        Panorama::new(w, w / 2, pixels).unwrap()
    }

    #[test]
    fn uniform_maps_stay_uniform_through_non_power_of_two_levels() {
        let gray = Vec3::new(0.125, 3.25, 64000.);
        for w in [2, 6, 30, 126] {
            let lighting = build(&sky(w, |_| gray));
            assert!(lighting.diffuse[0].truncate().abs_diff_eq(gray, 1e-5));
            assert!(
                lighting.diffuse[1..]
                    .iter()
                    .all(|v| v.abs().max_element() < 1e-5)
            );
            assert_eq!(lighting.levels.len(), w.ilog2() as usize);
            for (i, level) in lighting.levels.iter().enumerate() {
                let (width, height) = (w >> (i + 1), (w >> (i + 2)).max(1));
                assert_eq!(level.len(), (width * height) as usize);
                assert!(level.iter().all(|&p| p == pack(gray)));
            }
        }
    }

    #[test]
    fn directional_diffuse_and_glossy_lobes_follow_the_panorama_axes() {
        let l = build(&sky(128, |d| Vec3::new(d.x, d.y, -d.z) * 0.5 + 0.5));
        let expected = [Vec3::splat(0.5), Vec3::X / 3., Vec3::Y / 3., -Vec3::Z / 3.];
        for (v, target) in l.diffuse.iter().zip(expected) {
            assert!(v.truncate().abs_diff_eq(target, 0.001));
        }
        let first = &l.levels[0];
        let channel = |x: usize, y: usize, i: usize| f16::from_bits(first[y * 64 + x][i]).to_f32();
        assert!(channel(48, 16, 0) > 0.98 && channel(16, 16, 0) < 0.02);
        assert!(channel(32, 0, 1) > 0.98 && channel(32, 31, 1) < 0.02);
        assert!(channel(32, 16, 2) > 0.98 && channel(0, 16, 2) < 0.02 && channel(63, 16, 2) < 0.02);
        assert_eq!(l.levels.last().unwrap(), &[pack(Vec3::splat(0.5))]);
    }

    #[test]
    fn rough_levels_follow_the_ggx_angular_response() {
        // For a linear sky the directional contrast equals the mean cosine
        // under the prefilter kernel. Integrate that moment independently on
        // the light hemisphere and allow 2% for finite resolution and taps.
        let l = build(&sky(256, |d| d * 0.5 + 0.5));
        for mip in 1..=6 {
            let roughness = mip as f64 / 8.;
            let mut first = 0.;
            let mut total = 0.;
            for i in 0..16384 {
                let mu = (i as f64 + 0.5) / 16384.;
                let nh2 = (1. + mu) * 0.5;
                let weight = mu / (1. + nh2 * (roughness.powi(4) - 1.)).powi(2);
                first += weight * mu;
                total += weight;
            }
            let target = (first / total) as f32;
            let w = 256 >> mip;
            let p = l.levels[mip - 1][w / 2 + w * (w / 4)];
            let v = Vec3::from_array([p[0], p[1], p[2]].map(|x| f16::from_bits(x).to_f32()));
            let contrast = (2. * v - Vec3::ONE).length();
            assert!(
                (contrast - target).abs() < 0.02,
                "mip {mip} measured {contrast}, expected {target}"
            );
        }
    }

    #[test]
    fn quadratic_terms_reconstruct_the_cosine_convolved_sky() {
        let l = build(&sky(128, |d| {
            let Vec3 { x, y, z } = d;
            Vec3::new(x * y + 3. * z * z - 1., y * z + x * x - y * y, x * z) + 2.
        }));
        let expected = [Vec3::X, Vec3::Y, Vec3::X, Vec3::Z, Vec3::Y];
        for (v, target) in l.diffuse[4..].iter().zip(expected) {
            assert!(v.truncate().abs_diff_eq(target * 0.25, 0.001));
        }
    }

    #[test]
    #[ignore = "measure in release mode on a native processor"]
    fn full_resolution_cost() {
        for w in [1024, 4096] {
            let panorama = sky(w, |d| d * 0.5 + 0.5);
            let start = std::time::Instant::now();
            let lighting = std::hint::black_box(build(&panorama));
            eprintln!("{} × {} prefilter in {:?}", w, w / 2, start.elapsed());
            assert_eq!(lighting.levels.len(), w.ilog2() as usize);
            assert!(lighting.levels.iter().flatten().all(|p| {
                p[3] == f16::ONE.to_bits() && p[..3].iter().all(|&x| x <= f16::ONE.to_bits())
            }));
            assert!(lighting.diffuse[1].x > 0.33);
        }
    }
}
