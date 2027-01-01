//! Equirectangular scene-linear radiance. The project stores tightly packed
//! little-endian RGBA16F rows, with opaque alpha for direct GPU uploads.
use crate::files;
use base64::{Engine, display::Base64Display, engine::general_purpose::STANDARD};
use exr::prelude::{Encoding, Image, SpecificChannels, Vec2, WritableImage, f16};
use glam::Vec3;
use image::{ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error};
use std::{
    borrow::Cow,
    cell::Cell,
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
    sync::OnceLock,
};

const MAX_WIDTH: u32 = 4096;
const MAX_HEIGHT: u32 = MAX_WIDTH / 2;
const MAX_FILE: u64 = 160 << 20;
const WHITE: u16 = f16::ONE.to_bits();
const LIMIT: f32 = 64000.;
type Pixel = [u16; 4];

#[derive(Clone, Debug, Serialize)]
pub struct Panorama {
    width: u32,
    height: u32,
    #[serde(serialize_with = "serialize_pixels")]
    pixels: Vec<Pixel>,
    // Pixels are immutable. Avoid rescanning a 64 MiB sky on every edit.
    #[serde(skip)]
    validated: OnceLock<()>,
}

fn count(width: u32, height: u32) -> Result<usize, String> {
    if !(1..=MAX_HEIGHT).contains(&height) || width != 2 * height {
        return Err("Choose a 2:1 panorama up to 4096 × 2048".into());
    }
    Ok((width * height) as usize)
}

fn serialize_pixels<S: Serializer>(pixels: &[Pixel], s: S) -> Result<S::Ok, S::Error> {
    #[cfg(target_endian = "big")]
    let bytes: Vec<u8> = pixels
        .iter()
        .flatten()
        .flat_map(|v| v.to_le_bytes())
        .collect();
    #[cfg(target_endian = "big")]
    let raw = bytes.as_slice();
    #[cfg(target_endian = "little")]
    let raw = bytemuck::cast_slice(pixels);
    s.collect_str(&Base64Display::new(raw, &STANDARD))
}

impl<'de> Deserialize<'de> for Panorama {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Encoded<'a> {
            width: u32,
            height: u32,
            #[serde(borrow)]
            pixels: Cow<'a, str>,
        }
        let encoded = Encoded::deserialize(d)?;
        let n = count(encoded.width, encoded.height).map_err(D::Error::custom)?;
        let bytes = n * size_of::<Pixel>();
        if encoded.pixels.len() != bytes.div_ceil(3) * 4 {
            return Err(D::Error::custom("Incorrect panorama payload length"));
        }
        let mut pixels = vec![[0; 4]; n];
        let written = STANDARD
            .decode_slice(
                encoded.pixels.as_bytes(),
                bytemuck::cast_slice_mut(&mut pixels),
            )
            .map_err(D::Error::custom)?;
        if written != bytes {
            return Err(D::Error::custom("Incomplete panorama"));
        }
        #[cfg(target_endian = "big")]
        for component in pixels.iter_mut().flatten() {
            *component = u16::from_le(*component);
        }
        Self::checked(encoded.width, encoded.height, pixels).map_err(D::Error::custom)
    }
}

fn half(v: f32) -> u16 {
    if v <= 0. {
        0
    } else {
        f16::from_f32(v.min(LIMIT)).to_bits()
    }
}

impl Panorama {
    pub fn width(&self) -> u32 {
        self.width
    }
    pub fn height(&self) -> u32 {
        self.height
    }
    pub fn pixels(&self) -> &[[u16; 4]] {
        &self.pixels
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.validated.get().is_some() {
            return Ok(());
        }
        if count(self.width, self.height)? != self.pixels.len() {
            return Err("Panorama dimensions and pixel count disagree".into());
        }
        // Nonnegative finite half floats have the same ordering as their
        // unsigned bits. This also rejects infinities, NaNs and missing rows.
        let max = half(LIMIT);
        if self
            .pixels
            .iter()
            .any(|&[r, g, b, a]| a != WHITE || r > max || g > max || b > max)
        {
            return Err("Expected finite, nonnegative panorama radiance and opaque alpha".into());
        }
        let _ = self.validated.set(());
        Ok(())
    }

    fn checked(width: u32, height: u32, pixels: Vec<Pixel>) -> Result<Self, String> {
        let map = Self {
            width,
            height,
            pixels,
            validated: OnceLock::new(),
        };
        map.validate()?;
        Ok(map)
    }

    pub fn new(width: u32, height: u32, pixels: Vec<Vec3>) -> Result<Self, String> {
        if count(width, height)? != pixels.len() {
            return Err("Panorama dimensions and pixel count disagree".into());
        }
        let mut packed = Vec::with_capacity(pixels.len());
        for p in pixels {
            if !p.is_finite() {
                return Err("Non-finite panorama radiance".into());
            }
            packed.push([half(p.x), half(p.y), half(p.z), WHITE]);
        }
        Self::checked(width, height, packed)
    }

    pub fn load(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() || metadata.len() > MAX_FILE {
            return Err("Choose a panorama file up to 160 MiB".into());
        }
        let mut reader = ImageReader::new(BufReader::new(file))
            .with_guessed_format()
            .map_err(|e| e.to_string())?;
        match reader.format() {
            Some(ImageFormat::OpenExr) => return Self::exr(reader.into_inner()),
            Some(ImageFormat::Png | ImageFormat::Jpeg) => {}
            _ => return Err("Choose an OpenEXR, PNG or JPEG panorama".into()),
        }
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_WIDTH);
        limits.max_image_height = Some(MAX_HEIGHT);
        limits.max_alloc = Some(128 << 20);
        reader.limits(limits);
        let decoder = reader.into_decoder().map_err(|e| e.to_string())?;
        let (width, height) = decoder.dimensions();
        let n = count(width, height)?;
        if decoder.total_bytes() > 8 * n as u64 {
            return Err("Unsupported image depth".into());
        }
        let rgb = image::DynamicImage::from_decoder(decoder)
            .map_err(|e| e.to_string())?
            .into_rgb16();
        // Decode sRGB before filtering. Keep all 16 bits of precision on PNG
        // input, and avoid evaluating a power function for every channel.
        let lut: Vec<_> = (0..=u16::MAX)
            .map(|v| {
                let x = v as f32 / 65535.;
                half(if x <= 0.04045 {
                    x / 12.92
                } else {
                    ((x + 0.055) / 1.055).powf(2.4)
                })
            })
            .collect();
        let pixels = rgb
            .pixels()
            .map(|p| {
                let [r, g, b] = p.0.map(|v| lut[v as usize]);
                [r, g, b, WHITE]
            })
            .collect();
        Self::checked(width, height, pixels)
    }

    fn exr(reader: BufReader<File>) -> Result<Self, String> {
        use exr::prelude::traits::*;
        // Parse exactly once, limiting header bytes before the decoder sees
        // any arbitrary-length EXR metadata or creates its offset tables.
        let remaining = Cell::new(4 << 20);
        let chunks = exr::block::read(
            Bounded {
                reader,
                remaining: &remaining,
            },
            true,
        )
        .map_err(|e| format!("Invalid panorama header. {e}"))?;
        let [header] = chunks.headers() else {
            return Err("Choose a single-part EXR panorama".into());
        };
        let Vec2(w, h) = header.layer_size;
        let (width, height) = (w as u32, h as u32);
        let n = count(width, height)?;
        let Vec2(bw, bh) = header.max_block_pixel_size();
        if header.deep
            || header.channels.bytes_per_pixel > 16
            || header.chunk_count > 262144
            || bw > MAX_WIDTH as usize
            || bh > MAX_HEIGHT as usize
        {
            return Err("Choose a flat RGB or RGBA EXR with standard tile sizes".into());
        }
        remaining.set(MAX_FILE);
        let image = read()
            .no_deep_data()
            .largest_resolution_level()
            .rgba_channels(
                move |_, _| vec![[0u16; 4]; n],
                move |pixels, Vec2(x, y), (r, g, b, a): (f32, f32, f32, f32)| {
                    // Zero alpha is a sentinel for missing or invalid pixels.
                    if x < w && y < h && [r, g, b, a].into_iter().all(f32::is_finite) {
                        pixels[y * w + x] = [half(r), half(g), half(b), WHITE];
                    }
                },
            )
            .first_valid_layer()
            .all_attributes()
            .pedantic()
            .non_parallel()
            .from_chunks(chunks)
            .map_err(|e| format!("Cannot read the panorama. {e}"))?;
        Self::checked(width, height, image.layer_data.channel_data.pixels)
    }

    pub fn save_exr(&self, path: &Path, overwrite: bool) -> Result<(), String> {
        self.validate()?;
        let width = self.width as usize;
        let channels = SpecificChannels::rgb(|Vec2(x, y): Vec2<usize>| {
            let [r, g, b, _] = self.pixels[y * width + x].map(f16::from_bits);
            (r, g, b)
        });
        let image = Image::from_encoded_channels(
            (width, self.height as usize),
            Encoding::SMALL_LOSSLESS,
            channels,
        );
        files::atomic(path, overwrite, |writer| {
            image
                .write()
                .non_parallel()
                .to_buffered(writer)
                .map_err(|e| e.to_string())
        })
    }
}

// Seeking to a block does not replenish the byte budget.
struct Bounded<'a> {
    reader: BufReader<File>,
    remaining: &'a Cell<u64>,
}
impl Read for Bounded<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let limit = self.remaining.get().min(buf.len() as u64) as usize;
        let n = self.reader.read(&mut buf[..limit])?;
        self.remaining.set(self.remaining.get() - n as u64);
        Ok(n)
    }
}
impl Seek for Bounded<'_> {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.reader.seek(pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn project_round_trip_is_little_endian_and_opaque() {
        let sky = Panorama::new(
            2,
            1,
            vec![Vec3::new(1., 0.5, 2.), Vec3::new(-1., -0., 70000.)],
        )
        .unwrap();
        let encoded = serde_json::to_value(&sky).unwrap();
        let bytes = STANDARD
            .decode(encoded["pixels"].as_str().unwrap())
            .unwrap();
        assert_eq!(&bytes[..8], &[0, 60, 0, 56, 0, 64, 0, 60]);
        assert_eq!(sky.pixels()[1], [0, 0, half(64000.), WHITE]);
        let decoded: Panorama =
            serde_json::from_reader(serde_json::to_vec(&sky).unwrap().as_slice()).unwrap();
        assert_eq!(decoded.pixels(), sky.pixels());
        assert_eq!([decoded.width(), decoded.height()], [2, 1]);
        decoded.validate().unwrap();
    }

    #[test]
    fn invalid_sizes_half_values_and_coverage_are_rejected() {
        assert_eq!(count(4096, 2048).unwrap(), 8388608);
        for (w, h) in [(0, 0), (2, 2), (4098, 2049), (u32::MAX, u32::MAX)] {
            assert!(count(w, h).is_err());
        }
        assert!(Panorama::new(2, 1, vec![Vec3::ONE]).is_err());
        for v in [f32::INFINITY, f32::NEG_INFINITY, f32::NAN] {
            assert!(Panorama::new(2, 1, vec![Vec3::splat(v); 2]).is_err());
        }
        let invalid = |v: Value| assert!(serde_json::from_value::<Panorama>(v).is_err());
        for payload in [
            STANDARD.encode([0; 15]),
            STANDARD.encode([0; 17]),
            "!".repeat(24),
        ] {
            invalid(json!({"width":2,"height":1,"pixels":payload}));
        }
        for (component, value) in [
            (0, 0x7c00u16),
            (1, 0x7e01),
            (2, 0xbc00),
            (2, 0x7bff),
            (3, 0x3800),
        ] {
            let mut bytes = [0u8; 16];
            bytes[7] = 60;
            bytes[15] = 60;
            bytes[2 * component..2 * component + 2].copy_from_slice(&value.to_le_bytes());
            invalid(json!({"width":2,"height":1,"pixels":STANDARD.encode(bytes)}));
        }
    }

    #[test]
    fn exr_keeps_hdr_orientation_and_preserves_an_existing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Sky.exr");
        let sky = Panorama::new(
            6,
            3,
            (0..18)
                .map(|i| Vec3::new(i as f32 / 16., 2., 500. + i as f32))
                .collect(),
        )
        .unwrap();
        sky.save_exr(&path, false).unwrap();
        let other = Panorama::new(2, 1, vec![Vec3::ZERO; 2]).unwrap();
        assert!(other.save_exr(&path, false).is_err());
        let decoded = Panorama::load(&path).unwrap();
        assert_eq!([decoded.width(), decoded.height()], [6, 3]);
        assert_eq!(decoded.pixels(), sky.pixels());
        other.save_exr(&path, true).unwrap();
        assert_eq!(Panorama::load(&path).unwrap().pixels(), other.pixels());
    }

    #[test]
    fn float_exr_clips_finite_hdr_and_rejects_invalid_pixels_and_truncation() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Radiance.exr");
        exr::prelude::write_rgba_file(&path, 4, 2, |_, _| (2f32, -1f32, 90000f32, 0.5f32)).unwrap();
        let decoded = Panorama::load(&path).unwrap();
        assert_eq!(decoded.pixels()[0], [half(2.), 0, half(LIMIT), WHITE]);
        let data = std::fs::read(&path).unwrap();
        std::fs::write(&path, &data[..data.len() - 3]).unwrap();
        assert!(Panorama::load(&path).is_err());
        exr::prelude::write_rgb_file(&path, 4, 2, |_, _| (0f32, f32::NAN, 1f32)).unwrap();
        assert!(Panorama::load(&path).is_err());
        exr::prelude::write_rgb_file(&path, 4, 3, |_, _| (0f32, 0f32, 0f32)).unwrap();
        assert!(Panorama::load(&path).is_err());
    }

    #[test]
    fn oversized_header_is_rejected_before_exr_pixel_decode() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("Large.exr");
        exr::prelude::write_rgb_file(&path, 2, 1, |_, _| (1f32, 2f32, 3f32)).unwrap();
        let mut data = std::fs::read(&path).unwrap();
        // Keep a tiny body and a valid 2:1 shape. Only the size gate should
        // reject the file before allocating an image or reading its tiles.
        for attr in [b"dataWindow\0box2i\0".as_slice(), b"displayWindow\0box2i\0"] {
            let offset = data.windows(attr.len()).position(|s| s == attr).unwrap() + attr.len();
            let max = offset + 4 + 8;
            data[max..max + 4].copy_from_slice(&8191i32.to_le_bytes());
            data[max + 4..max + 8].copy_from_slice(&4095i32.to_le_bytes());
        }
        std::fs::write(&path, data).unwrap();
        let error = Panorama::load(&path).unwrap_err();
        assert!(error.contains("4096"), "{error}");
    }

    #[test]
    fn standard_images_decode_srgb_without_alpha_or_eight_bit_rounding() {
        let tmp = tempfile::tempdir().unwrap();
        let png = tmp.path().join("Backdrop.png");
        let rgba = image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(
            2,
            1,
            vec![65535u16, 32768, 12, 0, 0, 0, 0, 65535],
        )
        .unwrap();
        rgba.save(&png).unwrap();
        let sky = Panorama::load(&png).unwrap();
        let [r, g, b, a] = sky.pixels()[0].map(|c| f16::from_bits(c).to_f32());
        assert_eq!((r, a), (1., 1.));
        assert!((g - 0.21404).abs() < 0.0002);
        assert!((b - 12. / 65535. / 12.92).abs() < 1e-7);
        let jpeg = tmp.path().join("Backdrop.jpg");
        image::RgbImage::from_pixel(8, 4, image::Rgb([128; 3]))
            .save(&jpeg)
            .unwrap();
        let gray = Panorama::load(&jpeg).unwrap();
        assert!((f16::from_bits(gray.pixels()[0][0]).to_f32() - 0.216).abs() < 0.01);
        image::RgbImage::new(4, 4).save(&png).unwrap();
        assert!(Panorama::load(&png).is_err());
    }
}
