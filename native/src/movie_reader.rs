//! Random access to the single-track, constant-rate PNG movies written by
//! this editor. Opening reads only the header and bounded sample index.
//! Each independent PNG is verified on demand, including its checksums.
use std::{
    borrow::Cow,
    fs::File,
    io::{Cursor, Read, Seek, SeekFrom},
    path::Path,
    sync::Arc,
};

const MAX_FRAMES: u32 = 100_000;
const HEADER: &[u8; 28] = b"\0\0\0\x14ftypqt  \0\0\0\0qt  \0\0\0\x01mdat";
const FIRST: u64 = HEADER.len() as u64 + 8;
const INVALID: &str = "Invalid movie index. Use a NoeticEngine PNG movie.";

enum Source {
    File(File),
    Embedded(Arc<[u8]>),
}

fn buffer(len: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    out.try_reserve_exact(len)
        .map_err(|_| "Cannot allocate movie buffer")?;
    out.resize(len, 0);
    Ok(out)
}

impl Source {
    fn region(&mut self, start: u64, len: usize) -> Result<Cow<'_, [u8]>, String> {
        match self {
            Self::File(file) => {
                let mut bytes = buffer(len)?;
                file.seek(SeekFrom::Start(start))
                    .and_then(|_| file.read_exact(&mut bytes))
                    .map_err(|e| format!("Cannot read movie · {e}"))?;
                Ok(Cow::Owned(bytes))
            }
            Self::Embedded(bytes) => {
                let start = usize::try_from(start).map_err(|_| INVALID)?;
                let view = bytes
                    .get(start..)
                    .and_then(|tail| tail.get(..len))
                    .ok_or(INVALID)?;
                Ok(Cow::Borrowed(view))
            }
        }
    }
}

pub struct Movie {
    source: Source,
    size: [u32; 2],
    timeline: [u32; 2],
    // Absolute sample offsets plus a sentinel at the end of the last PNG.
    offsets: Vec<u64>,
}

impl Movie {
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err("Choose a regular movie file".into());
        }
        Self::parse(Source::File(file), meta.len())
    }

    pub fn from_bytes(bytes: Arc<[u8]>) -> Result<Self, String> {
        let len = bytes.len() as u64;
        Self::parse(Source::Embedded(bytes), len)
    }

    fn parse(mut source: Source, len: u64) -> Result<Self, String> {
        let header = source.region(0, FIRST as usize)?;
        if !header.starts_with(HEADER) {
            return Err("Expected a NoeticEngine QuickTime PNG movie".into());
        }
        let mdat = u64::from_be_bytes(field(&header, HEADER.len())?);
        // The extended mdat size includes its 16-byte header. Its position
        // is fixed by the QuickTime file-type atom, even for files over 4 GiB.
        let end = 20u64
            .checked_add(mdat)
            .filter(|&n| n > FIRST)
            .ok_or(INVALID)?;
        let index_len = len.checked_sub(end).ok_or(INVALID)?;
        if index_len > 4096 + 12 * u64::from(MAX_FRAMES) {
            return Err("Movie index exceeds the 100000-frame limit".into());
        }
        let index = source.region(end, index_len as usize)?;
        let mut top = index.as_ref();
        let mut moov = atom(&mut top, b"moov")?;
        let header = atom(&mut moov, b"mvhd")?;
        let fps = number(header, 12)?;
        let count = number(header, 16)?;
        if !(1..=MAX_FRAMES).contains(&count) || !(1..=240).contains(&fps) {
            return Err("Use 1–100000 frames at 1–240 fps".into());
        }
        let mut track = atom(&mut moov, b"trak")?;
        let tkhd = atom(&mut track, b"tkhd")?;
        let size = [number(tkhd, 76)? >> 16, number(tkhd, 80)? >> 16];
        let [w, h] = size;
        if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) || w * h > 4096 * 2160 {
            return Err("Movie dimensions exceed the 4K render limits".into());
        }
        let mut media = atom(&mut track, b"mdia")?;
        let mdhd = atom(&mut media, b"mdhd")?;
        if number(mdhd, 12)? != fps || number(mdhd, 16)? != count {
            return Err("Movie and video timing disagree".into());
        }
        atom(&mut media, b"hdlr")?;
        let mut info = atom(&mut media, b"minf")?;
        atom(&mut info, b"vmhd")?;
        atom(&mut info, b"hdlr")?;
        atom(&mut info, b"dinf")?;
        let mut table = atom(&mut info, b"stbl")?;
        let description = atom(&mut table, b"stsd")?;
        let entry = atom(&mut description.get(8..).ok_or(INVALID)?, b"png ")?;
        if u16::from_be_bytes(field(entry, 24)?) != w as u16
            || u16::from_be_bytes(field(entry, 26)?) != h as u16
            || u16::from_be_bytes(field(entry, 74)?) != 32
        {
            return Err("Expected a matching RGBA8 PNG video track".into());
        }
        let timing = atom(&mut table, b"stts")?;
        if number(timing, 4)? != 1 || number(timing, 8)? != count || number(timing, 12)? != 1 {
            return Err("Expected one constant-rate video sample per frame".into());
        }
        atom(&mut table, b"stsc")?;
        let lengths = atom(&mut table, b"stsz")?;
        let positions = atom(&mut table, b"co64")?;
        let n = count as usize;
        if number(lengths, 4)? != 0
            || number(lengths, 8)? != count
            || number(positions, 4)? != count
            || lengths.len() != 12 + 4 * n
            || positions.len() != 8 + 8 * n
        {
            return Err(INVALID.into());
        }
        let mut offsets = Vec::with_capacity(n + 1);
        let mut sizes = Vec::with_capacity(n);
        let mut next = FIRST;
        // Allow a filter byte per row, expansion of incompressible input,
        // and PNG framing. Never allocate an arbitrary sample from the file.
        let limit = (w * 4 + 1) * h;
        let limit = limit + limit / 8 + 65536;
        for i in 0..n {
            let length = number(lengths, 12 + 4 * i)?;
            let at = u64::from_be_bytes(field(positions, 8 + 8 * i)?);
            if at != next || !(57..=limit).contains(&length) {
                return Err(format!("Invalid movie sample {}", i + 1));
            }
            offsets.push(at);
            sizes.push(length);
            next = next.checked_add(u64::from(length)).ok_or(INVALID)?;
        }
        if next != end {
            return Err("Movie samples do not fill the media data".into());
        }
        offsets.push(end);
        // Check every remaining flag, matrix, child atom and reserved byte.
        // Files with edits, metadata, alternate codecs or audio are out of scope.
        let timeline = [count, fps];
        if crate::files::movie::metadata(size, timeline, &sizes)?.as_slice() != index.as_ref() {
            return Err(INVALID.into());
        }
        Ok(Self {
            source,
            size,
            timeline,
            offsets,
        })
    }

    pub fn size(&self) -> [u32; 2] {
        self.size
    }

    pub fn timeline(&self) -> [u32; 2] {
        self.timeline
    }

    pub fn read(&mut self, frame: u32) -> Result<Vec<u8>, String> {
        if !(1..=self.timeline[0]).contains(&frame) {
            return Err(format!("Choose a frame between 1 and {}", self.timeline[0]));
        }
        let i = frame as usize;
        let start = self.offsets[i - 1];
        let len = (self.offsets[i] - start) as usize;
        let bytes = self.source.region(start, len)?;
        decode(&bytes, self.size).map_err(|e| format!("Movie frame {frame} · {e}"))
    }
}

fn field<const N: usize>(data: &[u8], offset: usize) -> Result<[u8; N], String> {
    data.get(offset..)
        .and_then(|v| v.first_chunk())
        .copied()
        .ok_or_else(|| INVALID.into())
}

fn number(data: &[u8], offset: usize) -> Result<u32, String> {
    Ok(u32::from_be_bytes(field(data, offset)?))
}

// Each descent receives just the parent's payload, never the remainder
// of the file. The writer uses ordinary 32-bit sizes for all index atoms.
fn atom<'a>(data: &mut &'a [u8], tag: &[u8; 4]) -> Result<&'a [u8], String> {
    let length = number(data, 0)? as usize;
    if length < 8 || field::<4>(data, 4)? != *tag {
        return Err(INVALID.into());
    }
    let (head, tail) = data.split_at_checked(length).ok_or(INVALID)?;
    *data = tail;
    Ok(&head[8..])
}

fn decode(bytes: &[u8], [w, h]: [u32; 2]) -> Result<Vec<u8>, String> {
    // No ancillary chunks, palette, interlacing or additional frames. Check
    // dimensions before the PNG library allocates any image-sized buffers.
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || number(bytes, 16)? != w
        || number(bytes, 20)? != h
        || field::<5>(bytes, 24)? != [8, 6, 0, 0, 0]
    {
        return Err("Invalid RGBA8 PNG header".into());
    }
    let mut rest = bytes.get(33..).ok_or("Truncated PNG")?;
    let mut chunks = 0;
    while rest.get(4..8) == Some(b"IDAT") {
        let length = number(rest, 0)? as usize;
        let span = length.checked_add(12).ok_or("Invalid PNG chunk size")?;
        rest = rest.get(span..).ok_or("Truncated PNG image data")?;
        chunks += 1;
    }
    if chunks == 0 || rest != b"\0\0\0\0IEND\xaeB\x60\x82" {
        return Err("Expected a single complete PNG frame".into());
    }
    let mut options = png::DecodeOptions::default();
    options.set_ignore_checksums(false);
    let decoder = png::Decoder::new_with_options(Cursor::new(bytes), options);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let mut pixels = buffer((w * h * 4) as usize)?;
    let info = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
    if info.buffer_size() != pixels.len() {
        return Err("Incomplete movie frame".into());
    }
    reader.finish().map_err(|e| e.to_string())?;
    Ok(pixels)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn pixels(frame: u32) -> Vec<u8> {
        let n = frame as u8;
        [
            [n, 200, 0, 0],
            [10, n, 20, 127],
            [255, 0, n, 255],
            [12, 10, 11, n],
            [30, n, 30, 212],
            [n, n, n, 255],
        ]
        .as_flattened()
        .to_vec()
    }

    fn write(path: &Path, frames: u32, fps: u32) -> Vec<u8> {
        crate::files::animation(
            path,
            [3, 2],
            [frames, fps],
            false,
            &Mutex::new(false),
            |f| Ok(pixels(f)),
        )
        .unwrap();
        std::fs::read(path).unwrap()
    }

    #[test]
    fn file_and_embedded_movies_preserve_straight_rgba_in_any_order() {
        fn send<T: Send>() {}
        send::<Movie>();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Layer.mov");
        let bytes = write(&path, 5, 240);
        for mut movie in [
            Movie::open(&path).unwrap(),
            Movie::from_bytes(bytes.into()).unwrap(),
        ] {
            assert_eq!(movie.size(), [3, 2]);
            assert_eq!(movie.timeline(), [5, 240]);
            for i in [0, 6, u32::MAX] {
                assert!(movie.read(i).is_err());
            }
            for i in [5, 1, 2, 2, 4, 3, 1] {
                assert_eq!(movie.read(i).unwrap(), pixels(i));
            }
        }
    }

    #[test]
    fn truncated_or_modified_indices_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = write(&dir.path().join("Single.mov"), 1, 1);
        let mut movie = Movie::from_bytes(bytes.clone().into()).unwrap();
        assert_eq!(movie.timeline(), [1, 1]);
        assert_eq!(movie.read(1).unwrap(), pixels(1));
        for len in 0..bytes.len() {
            assert!(
                Movie::from_bytes(Arc::from(&bytes[..len])).is_err(),
                "cut at {len}"
            );
        }
        let index = movie.offsets[1] as usize;
        // Exercise all box lengths, flags, codec and timing fields including
        // offsets and durations that might otherwise be silently ignored.
        for i in (0..FIRST as usize).chain(index..bytes.len()) {
            let mut bad = bytes.clone();
            bad[i] ^= 0xff;
            assert!(Movie::from_bytes(bad.into()).is_err(), "index byte {i}");
        }
        let mut extra = bytes.clone();
        extra.push(0);
        assert!(Movie::from_bytes(extra.into()).is_err());
        let mut overflow = bytes;
        overflow[28..36].fill(0xff);
        assert!(Movie::from_bytes(overflow.into()).is_err());
    }

    #[test]
    fn damaged_sample_is_local_and_cannot_borrow_bytes_from_the_next_frame() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = write(&dir.path().join("Sequence.mov"), 3, 30);
        let index = Movie::from_bytes(bytes.clone().into()).unwrap();
        let start = index.offsets[1] as usize;
        let end = index.offsets[2] as usize;
        // Signature, canvas, color type, CRC, oversized chunk, compressed
        // data, IDAT checksum and end marker respectively.
        for i in [
            start,
            start + 16,
            start + 25,
            start + 30,
            start + 33,
            start + 41,
            end - 13,
            end - 1,
        ] {
            let mut bad = bytes.clone();
            bad[i] ^= 0xff;
            let mut movie = Movie::from_bytes(bad.into()).unwrap();
            assert!(movie.read(2).is_err(), "corrupt byte {i}");
            assert_eq!(movie.read(3).unwrap(), pixels(3));
            assert_eq!(movie.read(1).unwrap(), pixels(1));
        }
    }
}
