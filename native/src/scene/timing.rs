//! Bounded cubic easing. Time is the horizontal coordinate, not the curve parameter.
//! Uses the same control order and glide preset as src/core/math.js in the parent project.
use super::*;

impl Interpolation {
    pub const GLIDE: Self = Self::Bezier([0.45, 0., 0.15, 1.]);

    pub fn label(self) -> &'static str {
        match self {
            Self::Hold => "Hold",
            Self::Linear => "Linear",
            Self::Ease => "Ease",
            Self::Bezier(_) => "Bézier",
        }
    }

    fn valid(self) -> bool {
        match self {
            Self::Bezier(points) => points.iter().all(|v| (0.0..=1.).contains(v)),
            _ => true,
        }
    }

    pub fn progress(self, time: f32) -> f32 {
        let t = time.clamp(0., 1.);
        match self {
            Self::Hold => f32::from(t >= 1.),
            Self::Linear => t,
            Self::Ease => t * t * (3. - 2. * t),
            Self::Bezier([x1, y1, x2, y2]) => {
                if t == 0. || t == 1. || (x1 == y1 && x2 == y2) {
                    return t;
                }
                let u = parameter(x1 as f64, x2 as f64, t as f64);
                cubic(y1 as f64, y2 as f64, u).clamp(0., 1.) as f32
            }
        }
    }
}

fn cubic(p: f64, q: f64, u: f64) -> f64 {
    let v = 1. - u;
    u * (3. * v * (v * p + u * q) + u * u)
}

fn parameter(a: f64, b: f64, target: f64) -> f64 {
    // Invert x with a bracketed Newton iteration. Coordinates can
    // cross or touch the ends, including a flat tangent at t=0.5.
    let (mut lo, mut hi, mut u) = (0., 1., target);
    for i in 0..32 {
        let dx = cubic(a, b, u) - target;
        if dx == 0. {
            break;
        }
        if dx < 0. {
            lo = u;
        } else {
            hi = u;
        }
        let v = 1. - u;
        let slope = 3. * (v * v * a + 2. * v * u * (b - a) + u * u * (1. - b));
        if i < 8 && slope > 1e-12 {
            let next = u - dx / slope;
            if next > lo && next < hi {
                if (next - u).abs() < 1e-10 {
                    u = next;
                    break;
                }
                u = next;
                continue;
            }
        }
        u = (lo + hi) * 0.5;
    }
    u
}

// De Casteljau subdivision. Compute each half from its own endpoint so a
// late split does not lose small residual values by subtracting from one.
fn split_handles(handles: [f32; 4], time: f64) -> ([[f32; 4]; 2], bool) {
    use glam::DVec2;
    let [x1, y1, x2, y2] = handles.map(f64::from);
    if x1 == y1 && x2 == y2 {
        return ([handles; 2], false);
    }
    let u = parameter(x1, x2, time);
    let p = DVec2::new(x1, y1);
    let q = DVec2::new(x2, y2);
    let mut clipped = false;
    let mut half = |first: DVec2, second: DVec2, t: f64, reverse: bool| {
        let a = first * t;
        let b = first.lerp(second, t);
        let c = second.lerp(DVec2::ONE, t);
        let d = a.lerp(b, t);
        let end = d.lerp(b.lerp(c, t), t);
        let mut controls = [a / end, d / end];
        if reverse {
            controls = [DVec2::ONE - controls[1], DVec2::ONE - controls[0]];
        }
        let [h, k] = controls;
        [h.x, h.y, k.x, k.y].map(|v| {
            clipped |= !(-1e-12..=1. + 1e-12).contains(&v);
            v.clamp(0., 1.) as f32
        })
    };
    let left = half(p, q, u, false);
    let right = half(DVec2::ONE - q, DVec2::ONE - p, 1. - u, true);
    ([left, right], clipped)
}

/// Each override travels with its outgoing key. A final key retains its
/// handles if it is later moved into the middle of the track.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(transparent)]
pub struct Timing(Arc<BTreeMap<u32, [f32; 4]>>);
impl Timing {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn curve(&self, start: u32) -> Option<Interpolation> {
        self.0.get(&start).copied().map(Interpolation::Bezier)
    }
    pub fn set(&mut self, start: u32, handles: [f32; 4]) {
        Arc::make_mut(&mut self.0).insert(start, handles);
    }
    /// Called before inserting a key. Returns true if the new control points
    /// exceed the normalized range supported by the timing editor.
    #[must_use]
    pub fn split_at<T>(
        &mut self,
        keys: &BTreeMap<u32, T>,
        cuts: &ShutterCuts,
        default: Interpolation,
        frame: u32,
    ) -> bool {
        let Some((&start, _)) = keys.range(..frame).next_back() else {
            return false;
        };
        let Some((&end, _)) = keys.range(frame..).next() else {
            return false;
        };
        if end == frame || cuts.contains(end) {
            return false;
        }
        let Interpolation::Bezier(handles) = self.effective(start, default) else {
            return false;
        };
        let time = f64::from(frame - start) / f64::from(end - start);
        let ([left, right], clipped) = split_handles(handles, time);
        self.set(start, left);
        self.set(frame, right);
        clipped
    }
    pub fn remove(&mut self, start: u32) {
        if self.0.contains_key(&start) {
            Arc::make_mut(&mut self.0).remove(&start);
        }
    }
    pub fn move_key(&mut self, from: u32, to: u32) {
        if let Some(&handles) = self.0.get(&from) {
            self.remove(from);
            self.set(to, handles);
        }
    }
    pub(super) fn validate<T>(
        &self,
        keys: &BTreeMap<u32, T>,
        curve: Interpolation,
    ) -> Result<(), String> {
        if !curve.valid()
            || self
                .0
                .iter()
                .any(|(f, p)| !keys.contains_key(f) || !Interpolation::Bezier(*p).valid())
        {
            return Err(
                "Timing curves need an existing key and coordinates between 0 and 1".into(),
            );
        }
        Ok(())
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        if !self.is_empty() && seen.insert(Arc::as_ptr(&self.0).cast()) {
            self.0.len() * 48
        } else {
            0
        }
    }
    pub fn effective(&self, start: u32, curve: Interpolation) -> Interpolation {
        if curve == Interpolation::Hold {
            curve
        } else {
            self.curve(start).unwrap_or(curve)
        }
    }
    // Original files sample between integer poses during the shutter. Only
    // new cubic segments integrate their actual subframe curve.
    pub(super) fn between<T: Copy>(
        &self,
        keys: &BTreeMap<u32, T>,
        cuts: &ShutterCuts,
        curve: Interpolation,
        lower: u32,
        fraction: f32,
        lerp: impl Fn(T, T, f32) -> T,
    ) -> Option<T> {
        if self.is_empty() && !matches!(curve, Interpolation::Bezier(_)) {
            return None;
        }
        let (&a, &first) = keys.range(..=lower).next_back()?;
        let (&b, &last) = keys.range(lower + 1..).next()?;
        let active = self.effective(a, curve);
        if cuts.contains(b) || !matches!(active, Interpolation::Bezier(_)) {
            return None;
        }
        let t = ((lower - a) as f64 + fraction as f64) / (b - a) as f64;
        Some(lerp(first, last, active.progress(t as f32)))
    }
}
impl Scene {
    pub fn has_timing(&self) -> bool {
        matches!(self.camera_curve, Interpolation::Bezier(_))
            || !self.camera_timing.is_empty()
            || self.objects.iter().any(|o| {
                matches!(o.interpolation, Interpolation::Bezier(_)) || !o.timing.is_empty()
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inverted_time_matches_independent_bisection_even_at_vertical_tangents() {
        for handles in [
            [0., 0.85, 0., 0.04],
            [1., 0.04, 1., 0.2],
            [1., 0., 0., 1.],
            [0.45, 0., 0.15, 1.],
            [0.95, 0.99, 0.13, 0.01],
        ] {
            let curve = Interpolation::Bezier(handles);
            let [x, y, z, w] = handles.map(f64::from);
            let bez = |a: f64, b: f64, t: f64| {
                3. * (1. - t).powi(2) * t * a + 3. * (1. - t) * t * t * b + t.powi(3)
            };
            assert_eq!(curve.progress(0.), 0.);
            assert_eq!(curve.progress(1.), 1.);
            for t in (1..1024).map(|i| i as f32 / 1024.).chain([
                f32::EPSILON,
                1. - f32::EPSILON,
                0.5 - f32::EPSILON,
                0.5 + f32::EPSILON,
            ]) {
                let (mut lo, mut hi) = (0., 1.);
                for _ in 0..54 {
                    let u = (lo + hi) / 2.;
                    if bez(x, z, u) < f64::from(t) {
                        lo = u;
                    } else {
                        hi = u;
                    }
                }
                let result = curve.progress(t);
                assert!(
                    (result as f64 - bez(y, w, lo)).abs() < 1e-5,
                    "{curve:?}, {t}: {result}"
                );
            }
        }
    }

    fn scene() -> Scene {
        let mut s = Scene::empty();
        s.end = 4;
        let mut o = Object::new("Box", Mesh::cube(), false);
        let h = [1. / 3., 0., 2. / 3., 0.];
        o.timing.set(1, h);
        s.camera_curve = Interpolation::Bezier(h);
        for (frame, x) in [(1, 0.), (3, 8.), (5, 16.)] {
            o.keys.insert(
                frame,
                Transform {
                    position: Vec3::X * x,
                    ..Default::default()
                },
            );
            s.camera_keys.insert(
                frame,
                Camera {
                    target: Vec3::X * x,
                    ..s.camera
                },
            );
        }
        s.objects.push(o);
        s.seek(2).unwrap();
        s
    }
    #[test]
    fn cubic_subframes_respect_local_overrides_hold_and_step() {
        let mut s = scene();
        for (offset, x) in [(-0.5, 0.125), (0., 1.), (0.5, 3.375)] {
            let p = s.exposure_at(offset).unwrap();
            assert!((p.objects[0].transform.position.x - x).abs() < 2e-6);
            assert!((p.camera.target.x - x).abs() < 2e-6);
        }
        s.seek(4).unwrap();
        assert_eq!(s.objects[0].transform.position.x, 12.);
        assert_eq!(s.camera.target.x, 9.);
        s.objects[0].interpolation = Interpolation::Hold;
        s.camera_shutter_cuts.push(3);
        s.seek(2).unwrap();
        for offset in [-0.5, 0., 0.5] {
            let p = s.exposure_at(offset).unwrap();
            assert_eq!(p.camera.target.x, 0.);
            assert_eq!(p.objects[0].transform.position.x, 0.);
        }
    }
    #[test]
    fn bounded_tracks_stay_saveable_after_seeking() {
        let mut s = Scene::empty();
        s.camera_curve = Interpolation::GLIDE;
        let c = Camera {
            fov: 140.,
            distance: 4000.,
            ..s.camera
        };
        s.camera_keys.extend([(1, c), (10, c)]);
        let mut o = Object::new("Large box", Mesh::cube(), false);
        o.interpolation = Interpolation::GLIDE;
        let t = Transform {
            scale: Vec3::splat(10000.),
            ..Default::default()
        };
        o.keys.extend([(1, t), (13, t)]);
        s.objects.push(o);
        for f in 1..=13 {
            s.seek(f).unwrap();
            s.validate().unwrap();
            s.exposure_at(0.25).unwrap().validate().unwrap();
        }
    }

    #[test]
    fn cubic_file_round_trip_validation_and_version() {
        let mut s = scene();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Track.noetic");
        crate::files::save(&s, &path, false).unwrap();
        let read = crate::files::load(&path).unwrap();
        assert_eq!(read.version, 7);
        assert_eq!(read.objects[0].at(2), s.objects[0].at(2));
        assert_eq!(read.camera_at(2), s.camera_at(2));
        s.camera_timing.set(2, [0.; 4]);
        assert!(s.validate().is_err());
        s.camera_timing.remove(2);
        s.objects[0].timing.set(1, [-0.01; 4]);
        assert!(s.validate().is_err());
        s.objects[0].timing.remove(1);
        s.camera_curve = Interpolation::Bezier([f32::NAN; 4]);
        assert!(s.validate().is_err());
    }
}
