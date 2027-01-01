use super::*;

const IDENTITY: Pose = Pose {
    x: 0.,
    y: 0.,
    scale: 1.,
    angle: 0.,
    opacity: 1.,
};
const GREEN: Chroma = Chroma {
    color: [0., 1., 0.],
    tolerance: 0.1,
    softness: 0.3,
    spill: 0.,
};

fn pixel(mut base: [u8; 4], src: [u8; 4], opacity: f32, blend: Blend) -> [u8; 4] {
    composite(
        &mut base,
        &src,
        [1, 1],
        Pose {
            opacity,
            ..IDENTITY
        },
        blend,
        None,
        false,
    )
    .unwrap();
    base
}

#[test]
fn fades_are_linear_and_preserve_transparency() {
    let white = [255; 4];
    let black = [0, 0, 0, 255];
    assert_eq!(
        pixel(black, white, 0.5, Blend::Normal),
        [188, 188, 188, 255]
    );
    assert_eq!(
        pixel([0; 4], white, 0.5, Blend::Normal),
        [255, 255, 255, 128]
    );
    assert_eq!(pixel(white, black, 1., Blend::Normal), black);
    let base = [30, 150, 250, 64];
    for mode in [Blend::Normal, Blend::Add, Blend::Screen, Blend::Multiply] {
        assert_eq!(pixel(base, white, 0., mode), base);
        assert_eq!(pixel(base, [255, 0, 255, 0], 1., mode), base);
        assert_eq!(pixel([255, 0, 0, 0], base, 1., mode), base);
        assert_eq!(pixel([0; 4], [255, 255, 255, 1], 0.1, mode), [0; 4]);
    }
}

#[test]
fn partial_blends_match_straight_alpha_reference() {
    // Independent scalar check with the transfer functions, including
    // bright additive overlap that saturates before applying opacity.
    let decode = |v: u8| {
        let c = f64::from(v) / 255.;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    let encode = |v: f64| {
        let c = if v <= 0.0031308 {
            12.92 * v
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        };
        (255. * c).round() as u8
    };
    let bottom = [254, 102, 2, 153];
    let top = [237, 162, 8, 102];
    let b = 153. / 255.;
    let a = 102. / 255. * 0.75;
    let total: f64 = a + b * (1. - a);
    for mode in [Blend::Normal, Blend::Add, Blend::Screen, Blend::Multiply] {
        let out = pixel(bottom, top, 0.75, mode);
        assert_eq!(out[3], (total * 255.).round() as u8);
        for i in 0..3 {
            let (x, y) = (decode(bottom[i]), decode(top[i]));
            let mixed = match mode {
                Blend::Normal => y,
                Blend::Multiply => x * y,
                Blend::Screen => 1. - (1. - x) * (1. - y),
                Blend::Add => (x + y).min(1.),
            };
            let fg = (1. - b) * y + b * mixed;
            let expected = encode((a * fg + (1. - a) * b * x) / total);
            assert!(out[i].abs_diff(expected) <= 1);
        }
    }
}

#[test]
fn hidden_colors_and_keyed_texels_do_not_bleed() {
    let pose = Pose {
        x: 0.25,
        ..IDENTITY
    };
    for (neighbor, key) in [([0, 0, 255, 0], None), ([0, 255, 0, 255], Some(GREEN))] {
        let src = [[255, 0, 0, 255], neighbor];
        let mut dst = [0; 8];
        composite(
            &mut dst,
            src.as_flattened(),
            [2, 1],
            pose,
            Blend::Normal,
            key,
            false,
        )
        .unwrap();
        assert_eq!(dst, [255, 0, 0, 128, 255, 0, 0, 128]);
    }
}

#[test]
fn key_softness_and_spill_preserve_original_alpha_limit() {
    let keyed = |spill| {
        let mut dst = [0; 12];
        composite(
            &mut dst,
            &[0, 255, 0, 255, 0, 180, 0, 128, 255, 0, 0, 128],
            [3, 1],
            IDENTITY,
            Blend::Normal,
            Some(Chroma { spill, ..GREEN }),
            false,
        )
        .unwrap();
        dst
    };
    let normal = keyed(0.);
    let reduced = keyed(1.);
    assert_eq!(&normal[..4], &[0; 4]);
    assert!((1..128).contains(&normal[7]));
    assert_eq!(normal[7], reduced[7]);
    assert!(reduced[5] < normal[5]);
    assert_eq!(&reduced[8..], &[255, 0, 0, 128]);
}

#[test]
fn clockwise_rotation_and_offset_use_pixel_centers() {
    let mut src = [[0; 4]; 9];
    src[1] = [245, 132, 55, 255];
    for (pose, index) in [
        (
            Pose {
                angle: 90.,
                ..IDENTITY
            },
            5,
        ),
        (
            Pose {
                angle: -90.,
                ..IDENTITY
            },
            3,
        ),
        (
            Pose {
                x: 1. / 3.,
                y: 1. / 3.,
                ..IDENTITY
            },
            5,
        ),
    ] {
        let mut dst = [[0; 4]; 9];
        composite(
            dst.as_flattened_mut(),
            src.as_flattened(),
            [3, 3],
            pose,
            Blend::Normal,
            None,
            false,
        )
        .unwrap();
        let mut expected = [[0; 4]; 9];
        expected[index] = src[1];
        assert_eq!(dst, expected);
    }
    let mut dst = [43; 36];
    composite(
        &mut dst,
        &[255; 36],
        [3, 3],
        Pose { x: 2., ..IDENTITY },
        Blend::Normal,
        None,
        false,
    )
    .unwrap();
    assert_eq!(dst, [43; 36]);
}

#[test]
fn minification_integrates_the_whole_linear_footprint() {
    let mut src = [[0, 0, 0, 255]; 16];
    for row in src.as_chunks_mut::<4>().0 {
        row[0] = [255; 4];
        row[3] = [255; 4];
    }
    // Place the 4x4 source over one pixel. Only its outer columns are white.
    let pose = Pose {
        x: 0.125,
        y: 0.125,
        scale: 0.25,
        ..IDENTITY
    };
    let mut dst = [[0; 4]; 16];
    composite(
        dst.as_flattened_mut(),
        src.as_flattened(),
        [4, 4],
        pose,
        Blend::Normal,
        None,
        false,
    )
    .unwrap();
    assert_eq!(dst[10], [188, 188, 188, 255]);
    dst[10] = [0; 4];
    assert_eq!(dst, [[0; 4]; 16]);
}

#[test]
fn invalid_input_leaves_the_destination_unchanged() {
    let mut dst = [99; 4];
    for size in [[0, 0], [2, 1], [u32::MAX, u32::MAX]] {
        assert!(
            composite(
                &mut dst,
                &[0; 4],
                size,
                IDENTITY,
                Blend::Normal,
                None,
                false
            )
            .is_err()
        );
    }
    assert!(
        composite(
            &mut dst,
            &[0; 3],
            [1, 1],
            IDENTITY,
            Blend::Normal,
            None,
            false
        )
        .is_err()
    );
    for pose in [
        Pose {
            scale: 0.,
            ..IDENTITY
        },
        Pose {
            x: f32::NAN,
            ..IDENTITY
        },
        Pose {
            opacity: 1.1,
            ..IDENTITY
        },
    ] {
        assert!(composite(&mut dst, &[0; 4], [1, 1], pose, Blend::Normal, None, false).is_err());
    }
    let key = Chroma {
        softness: 0.,
        ..GREEN
    };
    assert!(
        composite(
            &mut dst,
            &[0; 4],
            [1, 1],
            IDENTITY,
            Blend::Normal,
            Some(key),
            false
        )
        .is_err()
    );
    assert_eq!(dst, [99; 4]);
}

#[test]
fn translated_rows_match_area_sampling_including_keyed_frame_edges() {
    let (decode, encode) = transfer_tables();
    let colors: Vec<_> = (0..35u8)
        .map(|i| [i * 5, 255 - i * 6, i * 3, i * 7])
        .collect();
    let src = Source {
        pixels: &colors,
        width: 7,
        height: 5,
        decode,
        key: Some(Key::new(GREEN)),
    };
    for x in [-4., -0.9, -0.5, 0., 0.27, 0.8, 4.] {
        for y in [-1.2, -0.25, 0., 0.1, 0.93] {
            let pose = Pose {
                x,
                y,
                opacity: 0.71,
                ..IDENTITY
            };
            let mut actual = colors.clone();
            composite(
                actual.as_flattened_mut(),
                colors.as_flattened(),
                [7, 5],
                pose,
                Blend::Screen,
                Some(GREEN),
                false,
            )
            .unwrap();
            let mut expected = colors.clone();
            for (idx, dst) in expected.iter_mut().enumerate() {
                let point = DVec2::new(
                    (idx % 7) as f64 + 0.5 - 7. * f64::from(x),
                    (idx / 7) as f64 + 0.5 - 5. * f64::from(y),
                );
                over(
                    dst,
                    src.sample(point, 1.) * pose.opacity,
                    Blend::Screen,
                    decode,
                    encode,
                );
            }
            assert_eq!(actual, expected, "offset {x}, {y}");
        }
    }
}
