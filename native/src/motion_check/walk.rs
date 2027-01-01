//! The native walk has fixed dimensions and a documented stance schedule.
//! Use the keyed poses, including edits, rather than regenerating the motion.
use super::{Peak, Report};
use crate::motion::{ANKLE, FPS, HEEL, SHIN, THIGH, TOE, TOE_OFF};
use crate::scene::Scene;
use glam::{Vec3, vec3};

pub(super) fn inspect(scene: &Scene, looped: bool, report: &mut Report) -> Result<(), String> {
    let part = |name: &str| scene.objects.iter().find(|o| o.name == name);
    if part("Stride divisions").is_none()
        || part("Slate stage").is_none()
        || part("Pelvis").is_none()
    {
        return Ok(());
    }
    // Match the 2 mm slip and depth limits in src/validation/gait_posture.js.
    let mut heel = Peak::default();
    let mut toe = Peak::default();
    let mut depth = Peak::default();
    let mut lift = Peak::default();
    let mut length = Peak::default();
    let mut intervals = 0;
    let release = (TOE_OFF * FPS as f32).round() as u32;
    for (side, offset) in [("Left", FPS / 2), ("Right", 0)] {
        let leg = |name| {
            part(&format!("{side} {name}"))
                .ok_or_else(|| format!("Missing {side} {name} in the walk study"))
        };
        let sole = leg("sole")?;
        let thigh = leg("thigh")?;
        let shin = leg("shin")?;
        if sole.rig.is_some() || sole.mesh.positions.len() * scene.end as usize > 8_000_000 {
            return Err(format!(
                "{} exceeds the rigid sole check. Use an unrigged sole and a shorter range.",
                sole.name
            ));
        }
        for f in 1..=scene.end {
            let phase = (f - 1 + offset) % FPS;
            let hip = thigh.at(f).position;
            let knee = shin.at(f).position;
            let foot = sole.at(f);
            let matrix = foot.matrix();
            length.record(&thigh.name, f, (hip.distance(knee) - THIGH).abs(), 0.001);
            length.record(
                &shin.name,
                f,
                (knee.distance(foot.position) - SHIN).abs(),
                0.001,
            );
            let low = sole
                .mesh
                .positions
                .iter()
                .map(|&v| matrix.transform_point3(v).y)
                .fold(f32::INFINITY, f32::min);
            depth.record(&sole.name, f, -low, 0.002);
            if phase > release {
                continue;
            }
            // First four heel intervals, then the toe through release, as
            // specified by motion::tests::planted_heel_and_toe_do_not_slide.
            let (pivot, peak) = if phase < 4 {
                (HEEL, &mut heel)
            } else {
                (TOE, &mut toe)
            };
            let local = vec3(0., -ANKLE, pivot);
            let point = matrix.transform_point3(local);
            lift.record(&sole.name, f, point.y.max(low), 0.002);
            if phase < release && (looped || f < scene.end) {
                intervals += 1;
                let next_frame = f % scene.end + 1;
                let next = sole.at(next_frame).matrix().transform_point3(local);
                let slip = ((next - point) * Vec3::new(1., 0., 1.)).length();
                peak.record(&sole.name, next_frame, slip, 0.002);
            }
        }
    }
    if scene.fps != FPS {
        report.reviews.push(format!(
            "Walk cadence changed from {FPS} to {} fps. Check the stride timing.",
            scene.fps
        ));
    }
    report.metrics.push(format!(
        "Walk · {intervals} planted intervals · peak heel slip {:.4} mm/frame · toe slip {:.4} mm/frame · ground penetration {:.4} mm · planted lift {:.4} mm · leg length error {:.4} mm",
        heel.value*1000., toe.value*1000., depth.value*1000., lift.value*1000., length.value*1000.
    ));
    for (label, peak) in [
        ("heel slip", heel),
        ("toe slip", toe),
        ("ground penetration", depth),
        ("planted lift", lift),
        ("leg length error", length),
    ] {
        if peak.value > peak.limit {
            report.failures.push(format!(
                "Walk {label} · {} · {:.3} > {:.1} mm",
                peak.location(scene.fps as f32),
                peak.value * 1000.,
                peak.limit * 1000.
            ));
        }
    }
    Ok(())
}
