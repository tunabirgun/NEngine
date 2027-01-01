use super::{metadata, write};
use std::io::Cursor;

fn word(bytes: &[u8], at: usize) -> u32 {
    u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap())
}
fn wide(bytes: &[u8], at: usize) -> u64 {
    u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap())
}
fn take<'a>(stream: &mut &'a [u8], kind: &[u8; 4]) -> &'a [u8] {
    assert_eq!(&stream[4..8], kind);
    let length = word(stream, 0) as usize;
    assert!(length >= 8);
    let (atom, rest) = stream.split_at(length);
    *stream = rest;
    atom
}

// Inspect the encoded bytes directly, independently of the native reader.
fn table(mut index: &[u8], size: [u32; 2], frames: u32, fps: u32) -> &[u8] {
    assert_eq!(index.len(), 584 + 12 * frames as usize);
    let mut movie = &take(&mut index, b"moov")[8..];
    assert!(index.is_empty());
    let header = take(&mut movie, b"mvhd");
    assert_eq!(header.len(), 108);
    assert_eq!(wide(header, 12), 0);
    assert_eq!((word(header, 20), word(header, 24)), (fps, frames));
    assert_eq!(word(header, 104), 2);
    let mut track = &take(&mut movie, b"trak")[8..];
    assert!(movie.is_empty());
    let tk = take(&mut track, b"tkhd");
    assert_eq!(tk.len(), 92);
    assert_eq!((word(tk, 8), word(tk, 20), word(tk, 28)), (7, 1, frames));
    assert_eq!([word(tk, 84), word(tk, 88)], size.map(|n| n << 16));
    let mut media = &take(&mut track, b"mdia")[8..];
    assert!(track.is_empty());
    let md = take(&mut media, b"mdhd");
    assert_eq!((word(md, 20), word(md, 24)), (fps, frames));
    assert_eq!(&take(&mut media, b"hdlr")[12..20], b"mhlrvide");
    let mut info = &take(&mut media, b"minf")[8..];
    assert!(media.is_empty());
    assert_eq!(word(take(&mut info, b"vmhd"), 12), 0x0100_0000);
    assert_eq!(&take(&mut info, b"hdlr")[12..20], b"dhlralis");
    let mut data = &take(&mut info, b"dinf")[8..];
    let refs = take(&mut data, b"dref");
    assert_eq!(word(refs, 12), 1);
    let mut reference = &refs[16..];
    assert_eq!(word(take(&mut reference, b"alis"), 8), 1);
    assert!(data.is_empty() && reference.is_empty());
    let samples = &take(&mut info, b"stbl")[8..];
    assert!(info.is_empty());
    samples
}

#[test]
fn exact_timing_and_independent_png_samples_preserve_straight_rgba() {
    let mut out = Cursor::new(Vec::new());
    let images = [
        [
            24, 79, 225, 0, 255, 0, 32, 1, 255, 72, 24, 255, 4, 14, 90, 128,
        ],
        [255; 16],
        [0; 16],
    ];
    let mut input = images.iter();
    write(&mut out, [2, 2], [3, 59], || {
        Ok(input.next().unwrap().to_vec())
    })
    .unwrap();
    assert!(input.next().is_none());
    assert_eq!(out.position(), out.get_ref().len() as u64);
    let bytes = out.into_inner();
    let mut stream = &bytes[..];
    let brand = take(&mut stream, b"ftyp");
    assert_eq!(&brand[8..], b"qt  \0\0\0\0qt  ");
    assert_eq!(word(stream, 0), 1);
    assert_eq!(&stream[4..8], b"mdat");
    let media_end = 20 + wide(stream, 8) as usize;
    let mut stbl = table(&bytes[media_end..], [2, 2], 3, 59);
    let descriptions = take(&mut stbl, b"stsd");
    assert_eq!(word(descriptions, 12), 1);
    let mut entries = &descriptions[16..];
    let png = take(&mut entries, b"png ");
    assert!(entries.is_empty());
    assert_eq!(png.len(), 86);
    assert_eq!(word(png, 32), 0x0002_0002);
    assert_eq!(word(png, 82), 0x0020_ffff);
    let times = take(&mut stbl, b"stts");
    assert_eq!(
        (word(times, 12), word(times, 16), word(times, 20)),
        (1, 3, 1)
    );
    let chunks = take(&mut stbl, b"stsc");
    assert_eq!([12, 16, 20, 24].map(|p| word(chunks, p)), [1; 4]);
    let sizes = take(&mut stbl, b"stsz");
    assert_eq!((word(sizes, 12), word(sizes, 16)), (0, 3));
    let offsets = take(&mut stbl, b"co64");
    assert_eq!(word(offsets, 12), 3);
    assert!(stbl.is_empty());
    let mut start = 36;
    for (i, expected) in images.iter().enumerate() {
        assert_eq!(wide(offsets, 16 + 8 * i), start as u64);
        let end = start + word(sizes, 20 + 4 * i) as usize;
        let sample = &bytes[start..end];
        assert_eq!(&sample[..8], b"\x89PNG\r\n\x1a\n");
        let mut chunks = &sample[8..];
        while !chunks.is_empty() {
            assert!(matches!(&chunks[4..8], b"IHDR" | b"IDAT" | b"IEND"));
            chunks = &chunks[12 + word(chunks, 0) as usize..];
        }
        let mut reader = png::Decoder::new(Cursor::new(sample)).read_info().unwrap();
        let mut decoded = [0; 16];
        let output = reader.next_frame(&mut decoded).unwrap();
        assert_eq!((output.width, output.height), (2, 2));
        assert_eq!(output.color_type, png::ColorType::Rgba);
        assert_eq!(output.bit_depth, png::BitDepth::Eight);
        assert_eq!(&decoded, expected);
        start = end;
    }
    assert_eq!(start, media_end);
}

#[test]
fn offsets_remain_absolute_past_four_gibibytes() {
    let lengths = vec![24 * 1024 * 1024; 100_000];
    let bytes = metadata([4096, 2160], [100_000, 240], &lengths).unwrap();
    let mut samples = table(&bytes, [4096, 2160], 100_000, 240);
    for kind in [b"stsd", b"stts", b"stsc", b"stsz"] {
        take(&mut samples, kind);
    }
    let offsets = take(&mut samples, b"co64");
    for i in [0, 170, 171, 99_999] {
        assert_eq!(wide(offsets, 16 + 8 * i), 36 + i as u64 * 24 * 1024 * 1024);
    }
}

#[test]
fn invalid_movie_settings_and_incomplete_frames_are_rejected() {
    for (size, time) in [
        ([0, 1], [1, 30]),
        ([1, u32::MAX], [1, 30]),
        ([4096, 2161], [1, 30]),
        ([1, 1], [0, 30]),
        ([1, 1], [100_001, 30]),
        ([1, 1], [1, 0]),
        ([1, 1], [1, 241]),
    ] {
        let mut out = Cursor::new(Vec::new());
        assert!(write(&mut out, size, time, || panic!("unexpected frame request")).is_err());
        assert!(out.get_ref().is_empty());
    }
    for lengths in [&[7][..], &[7, 0], &[7, 7, 7]] {
        assert!(metadata([1, 1], [2, 30], lengths).is_err());
    }
    let mut existing = Cursor::new(vec![99]);
    assert!(write(&mut existing, [1, 1], [1, 30], || Ok(vec![0; 4])).is_err());
    assert_eq!(existing.into_inner(), [99]);
    for n in [3, 5] {
        let mut out = Cursor::new(Vec::new());
        let e = write(&mut out, [1, 1], [1, 1], || Ok(vec![0; n])).unwrap_err();
        assert!(e.contains("frame 1"));
    }
    let mut out = Cursor::new(Vec::new());
    let mut calls = 0;
    let failed = write(&mut out, [1, 1], [4, 30], || {
        calls += 1;
        if calls == 2 {
            Err("Cancelled".to_owned())
        } else {
            Ok(vec![0; 4])
        }
    });
    assert_eq!(calls, 2);
    assert_eq!(failed.unwrap_err(), "Cancelled");
}
