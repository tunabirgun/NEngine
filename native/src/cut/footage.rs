//! Keep movie edits independent of external files. Share the compressed data
//! and seek table across undo versions. Release the lock before resampling.
use crate::{files, movie_reader::Movie};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{
    Deserialize, Deserializer, Serialize, Serializer,
    de::{Error, SeqAccess, Visitor},
    ser::SerializeSeq,
};
use std::{
    fmt,
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
};

const MAX: usize = 128 << 20;
const BLOCK: usize = 48 * 1024;
const LIMIT: &str =
    "Embed a NoeticEngine MOV up to 128 MiB. Render a shorter clip or lower the resolution.";

pub(super) struct Footage {
    bytes: Arc<[u8]>,
    size: [u32; 2],
    timing: [u32; 2],
    movie: Mutex<Movie>,
}

impl fmt::Debug for Footage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Footage")
            .field("size", &self.size)
            .field("timing", &self.timing)
            .finish_non_exhaustive()
    }
}

impl Footage {
    pub fn open(path: &Path) -> Result<Self, String> {
        let input = files::input(path)?;
        let len = input.get_ref().metadata().map_err(|e| e.to_string())?.len();
        if len > MAX as u64 {
            return Err(LIMIT.into());
        }
        let mut bytes = Vec::with_capacity(len as usize);
        input
            .take(MAX as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        Self::from_bytes(bytes)
    }

    fn from_bytes(data: Vec<u8>) -> Result<Self, String> {
        if data.len() > MAX {
            return Err(LIMIT.into());
        }
        let bytes: Arc<[u8]> = data.into();
        let movie = Movie::from_bytes(bytes.clone())?;
        Ok(Self {
            bytes,
            size: movie.size(),
            timing: movie.timeline(),
            movie: Mutex::new(movie),
        })
    }
    pub fn timeline(&self) -> [u32; 2] {
        self.timing
    }

    pub fn encoded_len(&self) -> u64 {
        let n = self.bytes.len();
        (2 + 4 * n.div_ceil(3) + 3 * n.div_ceil(BLOCK)) as u64
    }

    pub fn frame(&self, time: f64, size: [u32; 2], draft: bool) -> Result<Vec<u8>, String> {
        if !(1.0..=self.timing[0] as f64).contains(&time) {
            return Err("Movie frame is outside the shot".into());
        }
        let mut movie = self.movie.lock().map_err(|_| "Movie decoder unavailable")?;
        let frame = time.floor() as u32;
        let mut pixels = movie.read(frame)?;
        let t = time.fract() as f32;
        if t > 0. {
            let mut next = movie.read(frame + 1)?;
            super::dissolve(&mut next, &pixels, t);
            pixels = next;
        }
        drop(movie);
        fit(pixels, self.size, size, draft)
    }
}

// Aspect fit. Resample associated channels so colors in transparent pixels
// cannot leak into thin moving edges. A same-size cut never touches the bytes.
fn fit(
    mut pixels: Vec<u8>,
    [w, h]: [u32; 2],
    [width, height]: [u32; 2],
    draft: bool,
) -> Result<Vec<u8>, String> {
    use image::{
        RgbaImage,
        imageops::{FilterType, resize},
    };
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) || width * height > 4096 * 2160
    {
        return Err("Movie output exceeds render limits".into());
    }
    if [w, h] == [width, height] {
        return Ok(pixels);
    }
    let ratio = (width as f64 / w as f64).min(height as f64 / h as f64);
    let x = (w as f64 * ratio).round().clamp(1., width as f64) as u32;
    let y = (h as f64 * ratio).round().clamp(1., height as f64) as u32;
    if [x, y] != [w, h] {
        for p in pixels.as_chunks_mut::<4>().0 {
            let alpha = u32::from(p[3]);
            if alpha < 255 {
                for c in &mut p[..3] {
                    *c = ((u32::from(*c) * alpha + 127) / 255) as u8;
                }
            }
        }
        let source = RgbaImage::from_raw(w, h, pixels).ok_or("Invalid movie frame dimensions")?;
        let filter = if draft {
            FilterType::Triangle
        } else {
            FilterType::CatmullRom
        };
        pixels = resize(&source, x, y, filter).into_raw();
        for p in pixels.as_chunks_mut::<4>().0 {
            let alpha = u32::from(p[3]);
            if alpha == 0 {
                p.fill(0)
            } else if alpha != 255 {
                for c in &mut p[..3] {
                    *c = ((u32::from(*c) * 255 + alpha / 2) / alpha).min(255) as u8;
                }
            }
        }
    }
    if [x, y] == [width, height] {
        return Ok(pixels);
    }
    let mut out = vec![0; (4 * width * height) as usize];
    let left = (width - x) / 2;
    let top = (height - y) / 2;
    for (i, row) in pixels.chunks_exact((4 * x) as usize).enumerate() {
        let start = 4 * ((top + i as u32) * width + left) as usize;
        out[start..start + row.len()].copy_from_slice(row);
    }
    Ok(out)
}

// Chunks bound working memory while serializing a large shot as JSON.
impl Serialize for Footage {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(self.bytes.len().div_ceil(BLOCK)))?;
        for block in self.bytes.chunks(BLOCK) {
            seq.serialize_element(&STANDARD.encode(block))?;
        }
        seq.end()
    }
}

impl<'de> Deserialize<'de> for Footage {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Blocks;
        impl<'de> Visitor<'de> for Blocks {
            type Value = Footage;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("Base64 movie blocks")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Footage, A::Error> {
                let mut bytes = Vec::new();
                while let Some(chunk) = seq.next_element::<String>()? {
                    if chunk.is_empty()
                        || chunk.len() > BLOCK / 3 * 4
                        || !bytes.len().is_multiple_of(BLOCK)
                        || bytes.len() >= MAX
                    {
                        return Err(A::Error::custom("Invalid embedded movie block"));
                    }
                    STANDARD
                        .decode_vec(chunk, &mut bytes)
                        .map_err(A::Error::custom)?;
                }
                Footage::from_bytes(bytes).map_err(A::Error::custom)
            }
        }
        d.deserialize_seq(Blocks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fit_preserves_alpha_and_aspect() {
        let input = vec![255, 0, 0, 255, 0, 0, 255, 0];
        assert_eq!(fit(input.clone(), [2, 1], [2, 1], false).unwrap(), input);
        for draft in [true, false] {
            let out = fit(input.clone(), [2, 1], [6, 5], draft).unwrap();
            assert_eq!(&out[..24], &[0; 24]);
            assert_eq!(&out[96..], &[0; 24]);
            assert!(
                out.as_chunks::<4>()
                    .0
                    .iter()
                    .any(|p| p[3] > 0 && p[3] < 255)
            );
            for p in out.as_chunks::<4>().0.iter().filter(|p| p[3] > 0) {
                assert_eq!(&p[..3], &[255, 0, 0]);
            }
        }
    }
}
