//! Frame-rate motion checks. Sample the same tracks as playback without seeking
//! the editor or skinning vertices. Only the walk study has known contact points.
use crate::scene::{Interpolation, Scene};
use glam::{EulerRot, Quat, Vec3};

mod cloth;
#[cfg(test)]
mod tests;
mod walk;

#[derive(Debug, Default)]
pub struct Report {
    failures: Vec<String>,
    reviews: Vec<String>,
    metrics: Vec<String>,
}

impl Report {
    pub fn passed(&self) -> bool {
        self.failures.is_empty()
    }

    pub fn text(&self) -> String {
        let result = if self.passed() { "PASS" } else { "FAIL" };
        let mut lines = vec![format!(
            "Motion {result} · {} failures · {} for review",
            self.failures.len(),
            self.reviews.len()
        )];
        lines.extend(self.failures.iter().map(|s| format!("FAIL · {s}")));
        lines.extend(self.reviews.iter().map(|s| format!("REVIEW · {s}")));
        lines.extend(self.metrics.iter().cloned());
        lines.join("\n")
    }
}

#[derive(Default)]
struct Peak {
    value: f32,
    name: String,
    frame: u32,
    limit: f32,
}

impl Peak {
    fn record(&mut self, name: &str, frame: u32, value: f32, limit: f32) {
        if value > self.value {
            self.value = value;
            self.frame = frame;
            self.limit = limit;
            self.name.clear();
            self.name
                .extend(name.chars().filter(|c| !c.is_control()).take(80));
        }
    }

    fn location(&self, fps: f32) -> String {
        format!(
            "{} · frame {} ({:.3} s)",
            self.name,
            self.frame,
            (self.frame - 1) as f32 / fps
        )
    }
}

struct Timeline {
    fps: f32,
    looped: bool,
    // One transition per displayed frame after the first, plus the requested wrap.
    changed: Vec<bool>,
    view_heights: Vec<f32>,
}

impl Timeline {
    fn report(&self, report: &mut Report) -> Result<(), String> {
        let held = self.changed.iter().filter(|&&v| !v).count();
        if held == self.changed.len() {
            return Err("No motion to evaluate. Key a visible object, bone or camera across at least two different poses. Particles are outside this check.".into());
        }
        let mut run = 0;
        let mut longest = 0;
        let mut start = 0;
        // A hold spanning the seam is a single run during playback.
        let prefix = if self.looped {
            self.changed.iter().take_while(|v| !**v).count()
        } else {
            0
        };
        for (i, changed) in self
            .changed
            .iter()
            .chain(&self.changed[..prefix])
            .enumerate()
        {
            run = if *changed { 0 } else { run + 1 };
            if run > longest {
                start = (i + 2 - run) % self.view_heights.len() + 1;
                longest = run;
            }
        }
        report.metrics.push(format!(
            "{} frames at {} fps · {:.3} s playback · {held} held transitions of {} · {}",
            self.view_heights.len(),
            self.fps,
            self.view_heights.len() as f32 / self.fps,
            self.changed.len(),
            if self.looped { "loop" } else { "one shot" }
        ));
        if held > 0 {
            report.reviews.push(format!(
                "All tracked poses repeat for up to {longest} frames ({:.3} s) from frame {start}. Check the hold timing.",
                longest as f32 / self.fps
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Default)]
enum Unit {
    #[default]
    Distance,
    Angle,
    Scale,
}

impl Unit {
    fn magnitude(self, delta: Vec3) -> f32 {
        match self {
            Self::Scale => delta.abs().max_element(),
            _ => delta.length(),
        }
    }

    fn reference(self, time: &Timeline, a: usize, b: usize) -> f32 {
        match self {
            Self::Distance => time.view_heights[a].min(time.view_heights[b]),
            _ => 1.,
        }
    }
}

#[derive(Default)]
struct Channel {
    label: &'static str,
    unit: Unit,
    max_step: f32,
    noise: f32,
    step: Peak,
    acceleration: Peak,
    cut: Peak,
    spike: Peak,
    wrap: Peak,
    velocity_change: Peak,
    bad_wrap: Peak,
    bad_velocity: Peak,
}

impl Channel {
    fn new(label: &'static str, unit: Unit, max_step: f32, noise: f32) -> Self {
        Self {
            label,
            unit,
            max_step,
            noise,
            ..Self::default()
        }
    }

    // Work on vectors so reversing direction at constant speed still registers.
    fn inspect<T>(
        &mut self,
        time: &mut Timeline,
        name: &str,
        curve: Interpolation,
        poses: &[T],
        delta: impl Fn(&T, &T) -> Vec3,
    ) -> Result<(), String> {
        let steps: Vec<_> = poses.windows(2).map(|p| delta(&p[0], &p[1])).collect();
        let mut fastest = 0.0_f32;
        let mut largest_change = 0.0_f32;
        for (i, step) in steps.iter().enumerate() {
            let f = i as u32 + 2;
            let size = self.unit.magnitude(*step);
            if !size.is_finite() {
                return Err(format!("Invalid {} on {name} at frame {f}", self.label));
            }
            time.changed[i] |= size > 1e-6;
            fastest = fastest.max(size);
            self.step.record(name, f, size, 0.);
            if i > 0 {
                let change = self.unit.magnitude(*step - steps[i - 1]);
                largest_change = largest_change.max(change);
                self.acceleration
                    .record(name, f - 1, change * time.fps.powi(2), 0.);
            }
            // Translation uses a scene-relative limit at the orbit target.
            let scale = self.unit.reference(time, i, i + 1);
            let limit = self.max_step * scale;
            if size > limit && curve != Interpolation::Hold {
                self.cut.record(name, f, size, limit);
            } else if size > limit {
                self.spike.record(name, f, size, limit);
            } else if i >= 2 && i + 2 < steps.len() {
                // As in validation/motion_envelope.js, skip the adjacent
                // transitions so the return from a one-frame pop can't mask it.
                let local = self
                    .unit
                    .magnitude(steps[i - 2])
                    .max(self.unit.magnitude(steps[i + 2]));
                let threshold = 3. * local + self.noise * scale;
                if size > threshold {
                    self.spike.record(name, f, size, threshold);
                }
            }
        }
        if time.looped {
            let seam = delta(poses.last().unwrap(), &poses[0]);
            let size = self.unit.magnitude(seam);
            if !size.is_finite() {
                return Err(format!("Invalid {} on {name} at the loop seam", self.label));
            }
            time.changed[steps.len()] |= size > 1e-6;
            let scale = self.unit.reference(time, 0, steps.len());
            let tolerance = self.noise * scale;
            // The final displayed sample precedes frame 1 by one frame interval.
            // Both velocity differences across this interval must fit the track.
            let limit = (1.5 * fastest + tolerance).min(self.max_step * scale);
            self.wrap.record(name, 1, size, limit);
            if size > limit {
                self.bad_wrap.record(name, 1, size, limit);
            }
            let limit = (1.5 * largest_change + tolerance) * time.fps;
            for (f, step) in [(poses.len() as u32, *steps.last().unwrap()), (1, steps[0])] {
                let difference = self.unit.magnitude(step - seam) * time.fps;
                self.velocity_change.record(name, f, difference, limit);
                if difference > limit {
                    self.bad_velocity.record(name, f, difference, limit);
                }
            }
        }
        Ok(())
    }

    fn report(&self, report: &mut Report, time: &Timeline) {
        if self.step.value == 0. {
            return;
        }
        let label = self.label;
        let unit = match self.unit {
            Unit::Distance => "units",
            Unit::Angle => "deg",
            Unit::Scale => "doublings",
        };
        let fps = time.fps;
        let mut line = format!(
            "{label} · peak {:.4} {unit}/frame ({:.3} {unit}/s) at {} · peak acceleration {:.3} {unit}/s²",
            self.step.value,
            self.step.value * fps,
            self.step.location(fps),
            self.acceleration.value
        );
        if self.acceleration.frame != 0 {
            line.push_str(&format!(" at {}", self.acceleration.location(fps)));
        }
        if time.looped {
            line.push_str(&format!(
                " · seam {:.4} {unit} · velocity change {:.3} {unit}/s",
                self.wrap.value, self.velocity_change.value
            ));
        }
        report.metrics.push(line);
        for (peak, issue, suffix) in [
            (&self.cut, "jump", "/frame"),
            (&self.bad_wrap, "loop seam", "/frame"),
            (&self.bad_velocity, "loop velocity change", "/s"),
        ] {
            if peak.frame > 0 {
                report.failures.push(format!(
                    "{label} {issue} · {} · {:.4} > {:.4} {unit}{suffix}. Check adjacent keys.",
                    peak.location(fps),
                    peak.value,
                    peak.limit
                ));
            }
        }
        if self.spike.frame > 0 {
            report.reviews.push(format!(
                "{label} spacing · {} · {:.4} > {:.4} {unit}/frame. Check for an unintended cut or uneven spacing.",
                self.spike.location(fps), self.spike.value, self.spike.limit
            ));
        }
    }
}

fn turn(a: &Quat, b: &Quat) -> Vec3 {
    let q = *b * a.conjugate();
    let shortest = if q.w < 0. { -q } else { q };
    shortest.to_scaled_axis().map(f32::to_degrees)
}

pub fn check(scene: &Scene, looped: bool) -> Result<Report, String> {
    scene.validate()?;
    if scene.end < 2 || (looped && scene.end < 3) {
        return Err("Use at least two frames for motion or three for a loop.".into());
    }
    let visible = || scene.objects.iter().filter(|o| o.visible);
    let objects = visible().filter(|o| o.keys.len() > 1);
    let rigs = visible()
        .filter_map(|o| Some((&o.name, o.rig.as_ref()?)))
        .filter(|(_, r)| r.frames().nth(1).is_some());
    let object_count = objects.clone().count();
    let bones = rigs.clone().map(|(_, rig)| rig.len()).sum::<usize>();
    let camera = usize::from(scene.camera_keys.len() > 1);
    // Always check every frame. Decimation can hide the very pop being tested.
    if (object_count + bones + 1) * scene.end as usize > 2_000_000 {
        return Err("Motion check exceeds two million track samples. Shorten the range or hide inactive subjects.".into());
    }
    let frames = 1..=scene.end;
    let cameras: Vec<_> = frames.clone().map(|f| scene.camera_at(f)).collect();
    let mut time = Timeline {
        fps: scene.fps as f32,
        looped,
        changed: vec![false; scene.end as usize - 1 + usize::from(looped)],
        view_heights: cameras
            .iter()
            .map(|c| 2. * c.distance * (0.5 * c.fov.to_radians()).tan())
            .collect(),
    };
    let mut position = Channel::new("Object position", Unit::Distance, 1., 0.01);
    let mut rotation = Channel::new("Object rotation", Unit::Angle, 90., 3.);
    let mut scale = Channel::new("Object scale", Unit::Scale, 1., 0.05);
    let mut bone = Channel::new("Local bone rotation", Unit::Angle, 90., 3.);
    let mut eye = Channel::new("Camera position", Unit::Distance, 1., 0.01);
    let mut orbit = Channel::new("Camera rotation", Unit::Angle, 45., 1.);
    let mut fov = Channel::new("Camera FOV", Unit::Angle, 20., 1.);
    for object in objects {
        let poses: Vec<_> = frames.clone().map(|f| object.at(f)).collect();
        let curve = object.interpolation;
        let name = object.name.as_str();
        position.inspect(&mut time, name, curve, &poses, |a, b| {
            b.position - a.position
        })?;
        let angles: Vec<_> = poses
            .iter()
            .map(|p| {
                let r = p.rotation * std::f32::consts::PI / 180.;
                Quat::from_euler(EulerRot::ZYX, r.z, r.y, r.x)
            })
            .collect();
        rotation.inspect(&mut time, name, curve, &angles, turn)?;
        scale.inspect(&mut time, name, curve, &poses, |a, b| {
            (b.scale / a.scale).map(f32::log2)
        })?;
    }
    for (name, rig) in rigs {
        let poses: Vec<_> = frames.clone().map(|f| rig.orientations(f)).collect();
        for i in 0..rig.len() {
            let label = format!("{name} bone {}", i + 1);
            bone.inspect(&mut time, &label, Interpolation::Linear, &poses, |a, b| {
                turn(&a[i], &b[i])
            })?;
        }
    }
    if camera > 0 {
        let curve = scene.camera_curve;
        let angles: Vec<_> = cameras
            .iter()
            .map(|c| Quat::from_rotation_y(c.yaw) * Quat::from_rotation_x(-c.pitch))
            .collect();
        eye.inspect(&mut time, "Camera", curve, &cameras, |a, b| {
            b.eye() - a.eye()
        })?;
        orbit.inspect(&mut time, "Camera", curve, &angles, turn)?;
        fov.inspect(&mut time, "Camera", curve, &cameras, |a, b| {
            Vec3::X * (b.fov - a.fov)
        })?;
    }
    let mut report = Report::default();
    cloth::inspect(scene, &mut time, &mut report)?;
    time.report(&mut report)?;
    report.metrics.push(format!(
        "{object_count} visible object tracks · {bones} bone tracks · {camera} camera tracks"
    ));
    for channel in [position, rotation, scale, bone, eye, orbit, fov] {
        channel.report(&mut report, &time);
    }
    walk::inspect(scene, looped, &mut report)?;
    Ok(report)
}
