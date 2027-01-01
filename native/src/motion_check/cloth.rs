//! Inspect baked vertex motion independently of the transform channels.
use super::*;

pub(super) fn inspect(
    scene: &Scene,
    time: &mut Timeline,
    report: &mut Report,
) -> Result<(), String> {
    let sheets = scene.objects.iter().filter_map(|o| {
        let sheet = o.cloth.as_ref()?;
        (o.visible && sheet.frames() > 1).then_some((o, sheet))
    });
    if sheets.clone().next().is_none() {
        return Ok(());
    }
    let spheres = crate::dynamics::cloth_spheres(scene)?;
    let mut work = 0u64;
    for (o, c) in sheets {
        let rest = o.base.as_ref().ok_or("Missing cloth rest mesh")?;
        let n = rest.positions.len();
        let last = if o.keys.is_empty() {
            c.frames().min(scene.end)
        } else {
            scene.end
        };
        work += u64::from(last)
            * (n as u64 * (1 + spheres.len() as u64) + 3 * rest.triangles.len() as u64);
        if work > 100_000_000 {
            return Err("Cloth contact check exceeds its work budget. Reduce the timeline or hide inactive sheets.".into());
        }
        let mut fastest = Peak::default();
        let mut stretch = Peak::default();
        let mut pin_error = 0.0_f32;
        let mut min_gap = f32::INFINITY;
        let mut previous: Option<Vec<Vec3>> = None;
        let first = o.at(1).matrix();
        let mut initial = Vec::new();
        for frame in 1..=last {
            let model = o.at(frame).matrix();
            let points = c.positions(frame).ok_or("Missing cloth positions")?;
            for &i in c.pins.iter() {
                let i = i as usize;
                pin_error = pin_error.max(points[i].distance(rest.positions[i]));
            }
            let world: Vec<Vec3> = points.iter().map(|p| model.transform_point3(*p)).collect();
            if frame == 1 {
                initial = world.clone();
            }
            for p in &world {
                min_gap = min_gap.min(p.y - c.settings.floor);
                for sphere in &spheres {
                    min_gap = min_gap.min(p.distance(sphere.center) - sphere.radius);
                }
            }
            if let Some(prior) = previous {
                let step = world
                    .iter()
                    .zip(prior)
                    .map(|(a, b)| a.distance(b))
                    .fold(0., f32::max);
                if !step.is_finite() {
                    return Err("Nonfinite cloth movement".into());
                }
                time.changed[frame as usize - 2] |= step > 1e-6;
                fastest.record(&o.name, frame, step, 0.);
            }
            previous = Some(world);
            for &[a, b, d] in &rest.triangles {
                for (i, j) in [(a, b), (b, d), (d, a)] {
                    let (i, j) = (i as usize, j as usize);
                    let len = first
                        .transform_vector3(rest.positions[i] - rest.positions[j])
                        .length();
                    let current = first.transform_vector3(points[i] - points[j]).length();
                    if !current.is_finite() || len <= 0. {
                        return Err("Invalid cloth edge in motion check".into());
                    }
                    if current > len {
                        stretch.record(&o.name, frame, current / len - 1., 0.);
                    }
                }
            }
        }
        if time.looped {
            let end = o.at(scene.end).matrix();
            let last = c.positions(scene.end).ok_or("Missing final cloth pose")?;
            let gap = initial
                .iter()
                .zip(last)
                .map(|(a, b)| a.distance(end.transform_point3(*b)))
                .fold(0., f32::max);
            *time.changed.last_mut().unwrap() |= gap > 1e-6;
            if gap > 1.5 * fastest.value + 0.001 {
                report.failures.push(format!(
                    "{} · cloth jumps {gap:.4} units at the loop seam",
                    o.name
                ));
            }
        }
        if pin_error > 1e-5 {
            report.failures.push(format!(
                "{} · pinned vertices moved by {pin_error:.6} local units",
                o.name
            ));
        }
        if min_gap < -0.0001 {
            report.reviews.push(format!(
                "{} · cloth vertex penetrates a collider by {:.5} units",
                o.name, -min_gap
            ));
        }
        if stretch.value > 0.15 {
            report.reviews.push(format!(
                "{} · edge extension exceeded 15% at frame {}",
                o.name, stretch.frame
            ));
        }
        if c.fps() != Some(scene.fps) || c.frames() != scene.end {
            report.reviews.push(format!(
                "{} · cached timing differs from the timeline",
                o.name
            ));
        }
        report.metrics.push(format!("Cloth · {} · {last} poses × {n} vertices · peak step {:.4} · maximum edge extension {:.2}% · minimum vertex clearance {min_gap:.5} · pin error {pin_error:.6}",o.name,fastest.value,stretch.value*100.));
    }
    Ok(())
}
