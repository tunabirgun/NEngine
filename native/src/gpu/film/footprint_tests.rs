use super::Sample;
use glam::DVec2;

fn offsets(count: u32, moving: bool) -> Vec<DVec2> {
    (0..count)
        .map(|index| {
            let (x, y) = Sample {
                index,
                count,
                linear: false,
            }
            .footprint(moving);
            DVec2::new(f64::from(x), f64::from(y))
        })
        .collect()
}

#[test]
fn shutter_samples_are_balanced_in_space_and_time() {
    for moving in [false, true] {
        for count in [4, 8, 16] {
            let points = offsets(count, moving);
            let mut mean = DVec2::ZERO;
            let mut xy = 0.0;
            let mut time_moment = DVec2::ZERO;
            for (i, &p) in points.iter().enumerate() {
                assert!(p.is_finite() && p.abs().max_element() < 0.5);
                let t = if moving {
                    (i as f64 + 0.5) / f64::from(count) - 0.5
                } else {
                    0.0
                };
                mean += p;
                xy += p.x * p.y;
                time_moment += p * t;
            }
            // The centered strata and exposure times are binary fractions.
            assert_eq!(mean, DVec2::ZERO, "{count} passes, moving={moving}");
            assert_eq!(xy, 0.0, "{count} passes, moving={moving}");
            assert_eq!(time_moment, DVec2::ZERO, "{count} passes, moving={moving}");

            // A pattern can cover every row and column while repeatedly
            // sampling the same phase of a diagonal silhouette.
            if count >= 8 {
                for sign in [-1.0, 1.0] {
                    let mut phases: Vec<_> = points.iter().map(|p| p.x + sign * p.y).collect();
                    phases.sort_by(f64::total_cmp);
                    phases.dedup();
                    assert!(
                        phases.len() * 4 >= points.len() * 3,
                        "{count} passes, moving={moving}, diagonal {sign}: {phases:?}"
                    );
                }
            }
        }
    }
}

// Fraction of the unit square satisfying dot(normal, p) < distance.
// Its projected density has triangular tails and a flat central section.
fn box_coverage(normal: DVec2, distance: f64) -> f64 {
    let wide = normal.abs().max_element();
    let narrow = normal.abs().min_element();
    let tail = ((wide + narrow) * 0.5 - distance.abs()).max(0.0);
    let area = if tail < narrow {
        tail * tail / (2.0 * wide * narrow)
    } else {
        (tail - narrow * 0.5) / wide
    };
    if distance < 0.0 { area } else { 1.0 - area }
}

fn edge_rms(points: &[DVec2]) -> f64 {
    // Model the rotated 4x coverage grid in framebuffer coordinates. Compare
    // to a continuous jitter box convolved with those same four point samples.
    // A static silhouette isolates spatial quality at either shutter setting.
    let msaa = [(-1., -3.), (3., -1.), (-3., 1.), (1., 3.)].map(|(x, y)| DVec2::new(x, y) / 8.0);
    let mut squared = 0.0;
    for angle in 0..32 {
        let normal = DVec2::from_angle(std::f64::consts::PI * f64::from(angle) / 32.0);
        let hardware = msaa.map(|p| p.dot(normal));
        // Translating the projection right and up samples left and down.
        let shifts: Vec<_> = points
            .iter()
            .map(|p| DVec2::new(-p.x, p.y).dot(normal))
            .collect();
        for phase in 0..256 {
            let distance = (f64::from(phase) + 0.5) * 3.0 / 256.0 - 1.5;
            let mut expected = 0.0;
            let mut hits = 0;
            for sample in hardware {
                expected += box_coverage(normal, distance - sample);
                hits += shifts
                    .iter()
                    .filter(|&&shift| sample + shift < distance)
                    .count();
            }
            let actual = hits as f64 / (points.len() * hardware.len()) as f64;
            squared += (actual - expected / hardware.len() as f64).powi(2);
        }
    }
    (squared / (32.0 * 256.0)).sqrt()
}

#[test]
fn projected_edge_coverage_converges_with_more_passes() {
    for moving in [false, true] {
        let mut previous = f64::INFINITY;
        for count in [4, 8, 16] {
            let rms = edge_rms(&offsets(count, moving));
            // Allow 5% RMS at four passes, halving the budget at each doubling.
            assert!(
                rms < previous && rms < 0.2 / f64::from(count),
                "{count} passes, moving={moving}, coverage RMS {rms}, previous {previous}"
            );
            previous = rms;
        }
    }
}
