//! One self-contained QuickTime video track. Each sample is a complete RGBA
//! PNG, so every frame is independently seekable and no sync table is needed.
//! Layout follows https://developer.apple.com/documentation/quicktime-file-format
use super::err;
use std::io::{Seek, SeekFrom, Write};

#[cfg(test)]
mod tests;

const FTYP: &[u8; 20] = b"\0\0\0\x14ftypqt  \0\0\0\0qt  ";
const FIRST_SAMPLE: u64 = FTYP.len() as u64 + 16;

fn validate([w, h]: [u32; 2], [frames, fps]: [u32; 2]) -> Result<(), String> {
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) || w * h > 4096 * 2160 {
        return Err("Movie dimensions exceed the 4K pixel budget or are zero".into());
    }
    if !(1..=100_000).contains(&frames) || !(1..=240).contains(&fps) {
        return Err("Use 1 to 100000 frames at 1 to 240 fps".into());
    }
    Ok(())
}

/// Called on the animation encoder thread. The caller owns the temporary
/// output and only publishes it after both rendering and encoding succeed.
pub(super) fn write<W: Write + Seek>(
    out: &mut W,
    size: [u32; 2],
    timeline: [u32; 2],
    mut next: impl FnMut() -> Result<Vec<u8>, String>,
) -> Result<(), String> {
    validate(size, timeline)?;
    let [w, h] = size;
    let frames = timeline[0];
    if out.seek(SeekFrom::End(0)).map_err(err)? != 0 {
        return Err("Expected an empty movie output".into());
    }
    out.write_all(FTYP).map_err(err)?;
    // Extended size is patched after the last frame, even for small files.
    out.write_all(b"\0\0\0\x01mdat").map_err(err)?;
    out.write_all(&0_u64.to_be_bytes()).map_err(err)?;
    let mut lengths = Vec::with_capacity(frames as usize);
    let mut end = FIRST_SAMPLE;
    for frame in 1..=frames {
        let rgba = next()?;
        if rgba.len() != (w * h * 4) as usize {
            return Err(format!("Incomplete RGBA data for movie frame {frame}"));
        }
        let mut encoder = png::Encoder::new(&mut *out, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_filter(png::Filter::Paeth);
        let mut png = encoder.write_header().map_err(err)?;
        png.write_image_data(&rgba).map_err(err)?;
        png.finish().map_err(err)?;
        let here = out.stream_position().map_err(err)?;
        let length = here
            .checked_sub(end)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&n| n > 0)
            .ok_or("Invalid movie sample length")?;
        lengths.push(length);
        end = here;
    }
    let moov = metadata(size, timeline, &lengths)?;
    let mdat_size = end - FTYP.len() as u64;
    out.seek(SeekFrom::Start(FIRST_SAMPLE - 8)).map_err(err)?;
    out.write_all(&mdat_size.to_be_bytes()).map_err(err)?;
    out.seek(SeekFrom::Start(end)).map_err(err)?;
    out.write_all(&moov).map_err(err)?;
    out.flush().map_err(err)
}

// Only the index is assembled in memory. Its largest atom is bounded by
// 584 fixed bytes plus 12 bytes per sample (at most 100,000 samples).
struct Header(Vec<u8>);
impl Header {
    fn atom(&mut self, kind: &[u8; 4], body: impl FnOnce(&mut Self)) {
        let start = self.0.len();
        self.words(&[0]);
        self.0.extend_from_slice(kind);
        body(self);
        let length = (self.0.len() - start) as u32;
        self.0[start..start + 4].copy_from_slice(&length.to_be_bytes());
    }
    fn words(&mut self, fields: &[u32]) {
        for n in fields {
            self.0.extend_from_slice(&n.to_be_bytes());
        }
    }
    fn short(&mut self, n: u16) {
        self.0.extend_from_slice(&n.to_be_bytes());
    }
    fn identity(&mut self) {
        // Scale and rotation are 16.16, the perspective column is 2.30.
        self.words(&[1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30]);
    }
    fn handler(&mut self, component: &[u8; 8]) {
        self.atom(b"hdlr", |a| {
            a.words(&[0]);
            a.0.extend_from_slice(component);
            a.words(&[0; 3]);
            a.0.push(0);
        });
    }
    fn video(&mut self, [w, h]: [u32; 2]) {
        self.atom(b"stsd", |a| {
            a.words(&[0, 1]);
            a.atom(b"png ", |a| {
                // Six reserved bytes and the first self-contained data reference.
                a.words(&[0, 1, 0, 0, 0, 1024]);
                a.short(w as u16);
                a.short(h as u16);
                a.words(&[72 << 16, 72 << 16, 0]);
                a.short(1);
                a.0.extend_from_slice(b"\x03PNG");
                a.0.extend_from_slice(&[0; 28]);
                a.short(32);
                a.short(u16::MAX);
            });
        });
    }
    fn samples(&mut self, size: [u32; 2], lengths: &[u32]) {
        let count = lengths.len() as u32;
        self.video(size);
        self.atom(b"stts", |a| a.words(&[0, 1, count, 1]));
        self.atom(b"stsc", |a| a.words(&[0, 1, 1, 1, 1]));
        self.atom(b"stsz", |a| {
            a.words(&[0, 0, count]);
            a.words(lengths);
        });
        self.atom(b"co64", |a| {
            a.words(&[0, count]);
            let mut offset = FIRST_SAMPLE;
            for &length in lengths {
                a.0.extend_from_slice(&offset.to_be_bytes());
                offset += u64::from(length);
            }
        });
    }
}

/// The native reader can reproduce this bounded index from sample sizes.
pub(crate) fn metadata(
    size: [u32; 2],
    timeline: [u32; 2],
    lengths: &[u32],
) -> Result<Vec<u8>, String> {
    validate(size, timeline)?;
    let [frames, fps] = timeline;
    if lengths.len() != frames as usize || lengths.contains(&0) {
        return Err("Incomplete movie sample table".into());
    }
    let mut out = Header(Vec::with_capacity(584 + 12 * lengths.len()));
    out.atom(b"moov", |a| {
        a.atom(b"mvhd", |a| {
            a.words(&[0, 0, 0, fps, frames, 1 << 16]);
            a.short(1 << 8);
            a.0.extend_from_slice(&[0; 10]);
            a.identity();
            a.words(&[0, 0, 0, 0, 0, 0, 2]);
        });
        a.atom(b"trak", |a| {
            a.atom(b"tkhd", |a| {
                a.words(&[7, 0, 0, 1, 0, frames, 0, 0, 0, 0]);
                a.identity();
                a.words(&[size[0] << 16, size[1] << 16]);
            });
            a.atom(b"mdia", |a| {
                a.atom(b"mdhd", |a| {
                    a.words(&[0, 0, 0, fps, frames]);
                    a.short(0x7fff);
                    a.short(0);
                });
                a.handler(b"mhlrvide");
                a.atom(b"minf", |a| {
                    // QuickTime straightAlpha compositing, no operation color.
                    a.atom(b"vmhd", |a| a.words(&[1, 0x0100_0000, 0]));
                    a.handler(b"dhlralis");
                    a.atom(b"dinf", |a| {
                        a.atom(b"dref", |a| {
                            a.words(&[0, 1]);
                            a.atom(b"alis", |a| a.words(&[1]));
                        });
                    });
                    a.atom(b"stbl", |a| a.samples(size, lengths));
                });
            });
        });
    });
    Ok(out.0)
}
