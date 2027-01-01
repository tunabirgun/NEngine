use super::*;
use std::{fs, sync::Mutex};

fn clip(levels: &[u8], looped: bool) -> Result<String, String> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("clip.png");
    let count = levels.len() as u32;
    crate::files::animation(
        &path,
        [19, 17],
        [count, 10],
        false,
        &Mutex::new(false),
        |frame| {
            let v = levels[frame as usize - 1];
            Ok([v, v, v, 255].repeat(19 * 17))
        },
    )
    .unwrap();
    check(&path, count, 10, looped)
}

#[test]
fn alpha_checks_ignore_hidden_color_but_detect_opacity_changes() {
    let dir = tempfile::tempdir().unwrap();
    for moving in [true, false] {
        let path = dir.path().join(format!("{moving}.png"));
        crate::files::animation(
            &path,
            [32, 32],
            [5, 10],
            false,
            &Mutex::new(false),
            |frame| {
                let mut v = [frame as u8 * 30, 20, 219, 0].repeat(32 * 32);
                if moving {
                    v[0..4].copy_from_slice(&[243, 32, 37, (frame * 35) as u8]);
                }
                Ok(v)
            },
        )
        .unwrap();
        let result = check_alpha(&path, 5, 10, false);
        if moving {
            assert!(result.unwrap().contains("5 partially covered"));
        } else {
            assert!(result.unwrap_err().contains("Frozen clip"));
        }
    }
}

#[test]
fn smooth_loop_and_timing() {
    let report = clip(&[60, 62, 63, 62], true).unwrap();
    assert!(report.contains("4 opaque RGBA8 frames at 10 fps"));
    assert!(report.contains("0.400 s"));
    assert!(report.contains("mean luma 2.00"));
    assert!(!report.contains("REVIEW"));
}

#[test]
fn black_frozen_and_flash_failures_are_located() {
    assert!(
        clip(&[30, 0, 31], false)
            .unwrap_err()
            .contains("Black frame 2")
    );
    assert!(clip(&[40, 40], true).unwrap_err().contains("Frozen clip"));
    assert!(
        clip(&[50, 51, 51, 51, 51, 51, 51, 53], false)
            .unwrap_err()
            .contains("5 exact repeats from frame 2")
    );
    assert!(
        clip(&[30, 160, 30], false)
            .unwrap_err()
            .contains("frames 1 to 2")
    );
}

#[test]
fn seam_includes_wrapped_holds_cuts_and_brightness_reversals() {
    let hold = &[72, 72, 72, 73, 72, 72, 72];
    assert!(clip(hold, false).unwrap().contains("Check the hold"));
    assert!(
        clip(hold, true)
            .unwrap_err()
            .contains("5 exact repeats from frame 5")
    );
    let fade = &[60, 80, 100, 120];
    assert!(!clip(fade, false).unwrap().contains("REVIEW"));
    assert!(clip(fade, true).unwrap_err().contains("loop seam"));
    let pulse = &[56, 48, 49, 50];
    assert!(!clip(pulse, false).unwrap().contains("REVIEW"));
    assert!(
        clip(pulse, true)
            .unwrap()
            .contains("alternation at frame 1")
    );
}

#[test]
fn distinguish_a_local_spike_from_a_translated_corner() {
    let mut a = vec![[80, 80, 80, 255]; 64 * 64];
    let mut b = a.clone();
    for row in b.as_chunks_mut::<64>().0.iter_mut().skip(16).take(16) {
        row[32..48].fill([220, 220, 220, 255]);
    }
    let steps = [compare(&a, &b, 64), compare(&b, &a, 64)];
    let mut markers = Vec::new();
    let text = report(&[80., 88.75, 80.], &steps, 24, false, 64, 64, &mut markers).unwrap();
    assert!(
        markers
            .iter()
            .any(|m| m.frame == 2 && m.tile == Some([32, 16, 48, 32]))
    );
    assert!(text.contains("local pop at frame 2"));
    assert!(text.contains("(32, 16)"));
    // Translate a high-contrast corner three pixels diagonally.
    for y in 0..64 {
        for x in 0..64 {
            a[y * 64 + x] = if x >= 16 && y >= 16 {
                [255; 4]
            } else {
                [0, 0, 0, 255]
            };
            b[y * 64 + x] = if x >= 19 && y >= 19 {
                [255; 4]
            } else {
                [0, 0, 0, 255]
            };
        }
    }
    assert_eq!(compare(&a, &b, 64).pop, 0.);
}

#[test]
fn malformed_frames_and_truncation_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("clip.png");
    for (fault, message) in [
        ("alpha", "alpha 254"),
        ("delay", "Frame 2 has a delay"),
        ("partial", "replacement"),
        ("valid", ""),
    ] {
        let mut encoder = png::Encoder::new(File::create(&path).unwrap(), 2, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_animated(2, 0).unwrap();
        encoder.set_frame_delay(1, 24).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[90, 90, 90, 255].repeat(2))
            .unwrap();
        let mut pixels = [92, 92, 92, 255].repeat(2);
        match fault {
            "alpha" => pixels[7] = 254,
            "delay" => writer.set_frame_delay(1, 25).unwrap(),
            "partial" => {
                writer.set_frame_dimension(1, 1).unwrap();
                pixels.truncate(4);
            }
            _ => {}
        }
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        let result = check(&path, 2, 24, false);
        if fault == "valid" {
            result.unwrap();
        } else {
            assert!(result.unwrap_err().contains(message));
        }
    }
    assert!(
        check(&path, 3, 24, false)
            .unwrap_err()
            .contains("declares 2")
    );
    let bytes = fs::read(&path).unwrap();
    fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
    assert!(check(&path, 2, 24, false).is_err());
    let mut corrupt = bytes;
    let offset = corrupt.windows(4).position(|w| w == b"fdAT").unwrap();
    corrupt[offset + 8] ^= 1;
    fs::write(&path, corrupt).unwrap();
    assert!(check(&path, 2, 24, false).is_err());
}

#[test]
fn movie_markers_link_to_the_image_to_inspect() {
    let dir = tempfile::tempdir().unwrap();
    for (index, (levels, looped, expected, failure)) in [
        (&[60, 62, 63, 62][..], true, None, false),
        (&[60, 80, 100, 120], false, None, false),
        (&[60, 80, 100, 120], true, Some((1, "Cut or flash")), true),
        (&[40, 0, 40], false, Some((2, "Check image")), true),
        (&[40, 40], true, Some((1, "Frozen clip")), true),
        (&[35, 165, 40], false, Some((2, "Cut or flash")), true),
        (&[72, 72, 72, 73, 72, 72, 72], true, Some((5, "Hold")), true),
        (&[60, 61, 61, 62], false, Some((2, "Hold")), false),
        (&[56, 48, 49, 50], true, Some((1, "Brightness")), false),
    ]
    .into_iter()
    .enumerate()
    {
        let path = dir.path().join(format!("{index}.mov"));
        let count = levels.len() as u32;
        crate::files::animation(
            &path,
            [18, 16],
            [count, 10],
            false,
            &Mutex::new(false),
            |i| {
                let v = levels[i as usize - 1];
                Ok([v, v, v, 255].repeat(18 * 16))
            },
        )
        .unwrap();
        let mut movie = crate::movie_reader::Movie::open(&path).unwrap();
        let report = review_movie(&mut movie, looped, true, |_| true);
        assert_eq!(report.text.is_err(), failure, "{index}");
        assert_eq!(report.text, check_movie(&path, count, 10, looped, true));
        assert_eq!(
            report.markers,
            expected
                .map(|(frame, label)| Marker::new(frame, label))
                .into_iter()
                .collect::<Vec<_>>(),
            "{index}"
        );
    }
}

#[test]
fn cancelled_check_leaves_the_movie_seekable_and_retryable() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("moving.mov");
    crate::files::animation(&path, [32, 32], [6, 30], false, &Mutex::new(false), |i| {
        Ok([i as u8 + 50, 40, 40, 255].repeat(32 * 32))
    })
    .unwrap();
    let mut movie = crate::movie_reader::Movie::open(&path).unwrap();
    let mut seen = Vec::new();
    let result = review_movie(&mut movie, true, true, |i| {
        seen.push(i);
        i < 3
    });
    assert_eq!(seen, [1, 2, 3]);
    assert!(result.text.unwrap_err().contains("cancelled"));
    assert!(result.markers.is_empty());
    assert_eq!(movie.read(5).unwrap()[0], 55);
    assert!(review_movie(&mut movie, true, true, |_| true).text.is_ok());
}

#[test]
fn video_and_apng_checks_agree_including_the_loop_boundary() {
    let dir = tempfile::tempdir().unwrap();
    let mut reports = Vec::new();
    for ext in ["mov", "png"] {
        let path = dir.path().join(format!("reel.{ext}"));
        crate::files::animation(&path, [19, 17], [4, 59], false, &Mutex::new(false), |i| {
            Ok([i as u8 * 4, 22, 99, 192].repeat(19 * 17))
        })
        .unwrap();
        if ext == "mov" {
            reports.push(check_movie(&path, 4, 59, true, true).unwrap());
            assert!(check_movie(&path, 4, 60, true, true).is_err());
            assert!(check_movie(&path, 3, 59, true, true).is_err());
            assert!(check_movie(&path, 4, 59, true, false).is_err());
        } else {
            reports.push(check_alpha(&path, 4, 59, true).unwrap());
        }
    }
    assert_eq!(reports[0], reports[1]);
    assert!(reports[0].contains("loop seam checked"));
}
