use super::*;
use crate::scene::ShutterCuts;

impl Channel {
    fn units(self) -> &'static str {
        match (self.camera, self.index) {
            (true, 3 | 4 | 6) | (false, 3..=5) => "°/s",
            (false, 6..=8) => "×/s",
            _ => "units/s",
        }
    }

    pub(super) fn segment(self, state: &State, frame: u32) -> Option<&'static str> {
        fn incoming<T>(
            keys: &BTreeMap<u32, T>,
            cuts: &ShutterCuts,
            timing: &crate::scene::Timing,
            curve: Interpolation,
            frame: u32,
        ) -> Option<&'static str> {
            if frame == 1 || keys.is_empty() {
                return None;
            }
            let Some((&next, _)) = keys.range(frame..).next() else {
                return Some("Hold");
            };
            if keys.first_key_value()?.0 >= &frame {
                return Some("Hold");
            }
            if cuts.contains(next) || curve == Interpolation::Hold {
                return Some(if next == frame { "Cut" } else { "Hold" });
            }
            let (&start, _) = keys.range(..frame).next_back()?;
            Some(timing.effective(start, curve).label())
        }
        if self.camera {
            let s = &state.scene;
            incoming(
                &s.camera_keys,
                &s.camera_shutter_cuts,
                &s.camera_timing,
                s.camera_curve,
                frame,
            )
        } else {
            let o = state.active()?;
            incoming(&o.keys, &o.shutter_cuts, &o.timing, o.interpolation, frame)
        }
    }

    pub(super) fn velocity(self, state: &State, point: Point) -> Point {
        let previous = self.sample(state, point.frame.saturating_sub(1).max(1));
        point.rate(previous, state.scene.fps)
    }

    pub(super) fn readout(self, p: Point) -> String {
        let unit = self.units();
        if p.frame == 1 || p.is_cut() {
            format!("— {unit}")
        } else if p.value.abs() >= 1e5 || (p.value != 0. && p.value.abs() < 0.001) {
            format!("{:.3e} {unit}", p.value)
        } else {
            format!("{:.3} {unit}", p.value)
        }
    }
}

impl Point {
    pub(super) fn is_cut(self) -> bool {
        self.frame > 1 && self.hold && self.key
    }

    // Velocity is the finite difference of the displayed integer poses.
    // A jump ends a stationary interval and has no finite velocity of its own.
    fn rate(self, previous: Self, fps: u32) -> Self {
        let value = if self.hold || self.frame == 1 {
            0.
        } else {
            (self.value - previous.value) * fps as f32
        };
        Self { value, ..self }
    }
}

impl Series {
    pub(super) fn velocity(state: &State, track: Track, window: Window) -> Self {
        let Window {
            first,
            last,
            pixels,
        } = window;
        let step = (last - first + 1).div_ceil(pixels);
        let mut previous = track.channel.sample(state, first.saturating_sub(1).max(1));
        let mut points = Vec::new();
        let mut peak = 0_f32;
        // A single-frame reversal can disappear when differencing a reduced
        // curve. Measure first, then retain both extremes and a cut per column.
        for start in (first..=last).step_by(step as usize) {
            let mut group = [None; 5];
            for frame in start..=(start + step - 1).min(last) {
                let point = track.channel.sample(state, frame);
                let rate = point.rate(previous, track.fps);
                previous = point;
                peak = peak.max(rate.value.abs());
                group[0].get_or_insert(rate);
                if group[1].is_none_or(|p| rate.value < p.value) {
                    group[1] = Some(rate);
                }
                if group[2].is_none_or(|p| rate.value > p.value) {
                    group[2] = Some(rate);
                }
                if rate.is_cut() {
                    group[3].get_or_insert(rate);
                }
                group[4] = Some(rate);
            }
            group.sort_unstable_by_key(|p| p.map(|v| v.frame));
            points.extend(group.into_iter().flatten());
        }
        points.dedup_by_key(|p| p.frame);
        let high = if peak == 0. { 1. } else { peak * 1.12 };
        Self {
            track,
            window,
            points,
            velocity: true,
            low: -high,
            high,
        }
    }
}
