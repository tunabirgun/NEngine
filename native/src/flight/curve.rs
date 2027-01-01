//! Distance sampling and rotation-minimizing frames for the Follow Path editor.
use glam::{DMat3, DQuat, DVec3, Quat, Vec3};

#[derive(Debug)]
pub struct Curve {
    segments: Vec<Segment>,
    knots: Vec<Knot>,
    closed: bool,
    seam_roll: f64,
}

#[derive(Debug)]
struct Knot {
    distance: f64,
    segment: usize,
    t: f64,
    frame: DQuat,
}

// Centripetal Catmull-Rom in cubic Hermite form. Derivatives use segment-local time.
#[derive(Debug)]
struct Segment {
    start: DVec3,
    end: DVec3,
    outgoing: DVec3,
    incoming: DVec3,
}

impl Segment {
    fn position(&self, t: f64) -> DVec3 {
        let u = 1.0 - t;
        self.start
            + (self.end - self.start) * (t * t * (3.0 - 2.0 * t))
            + (self.outgoing * u - self.incoming * t) * (t * u)
    }

    fn velocity(&self, t: f64) -> DVec3 {
        (self.end - self.start) * (6.0 * t * (1.0 - t))
            + self.outgoing * ((1.0 - t) * (1.0 - 3.0 * t))
            + self.incoming * (t * (3.0 * t - 2.0))
    }

    // Three-point Gauss-Legendre quadrature on a short, smooth interval.
    fn arc_length(&self, a: f64, b: f64) -> f64 {
        let h = 0.5 * (b - a);
        let mid = a + h;
        let offset = h * (3.0_f64 / 5.0).sqrt();
        let speed = |t| self.velocity(t).length();
        h * (5.0 * (speed(mid - offset) + speed(mid + offset)) + 8.0 * speed(mid)) / 9.0
    }

    fn subdivide(
        &self,
        index: usize,
        knots: &mut Vec<Knot>,
        a: f64,
        b: f64,
        depth: u8,
    ) -> Result<(), String> {
        let mid = (a + b) * 0.5;
        let v0 = self.velocity(a);
        let v1 = self.velocity(b);
        // The quadratic velocity lies inside the hull of these three Bézier
        // controls. Limit heading changes and speed variation even on a line.
        let control = 2.0 * self.velocity(mid) - 0.5 * (v0 + v1);
        let speed = v0.length();
        let axis = v0 / speed;
        if [control, v1].iter().any(|v| {
            let s = v.length();
            s < 0.5 * speed || s > 2.0 * speed || axis.dot(*v) < 0.999 * s
        }) {
            if depth == 0 {
                return Err("Path turns too sharply or has very uneven point spacing".into());
            }
            self.subdivide(index, knots, a, mid, depth - 1)?;
            return self.subdivide(index, knots, mid, b, depth - 1);
        }

        let prev = knots.last().unwrap();
        let distance = prev.distance + self.arc_length(a, b);
        if distance <= prev.distance || knots.len() >= 65536 {
            return Err("Path exceeds sampling precision or complexity limits".into());
        }
        knots.push(Knot {
            distance,
            segment: index,
            t: b,
            frame: transport(prev.frame, v1.normalize()),
        });
        Ok(())
    }

    // Bracketed Newton inversion also handles straight segments whose polynomial
    // parameter advances at uneven speed between neighboring control points.
    fn parameter(&self, start: f64, end: f64, distance: f64, length: f64) -> f64 {
        let (mut lo, mut hi) = (start, end);
        let mut t = lo + (hi - lo) * (distance / length);
        for _ in 0..10 {
            let error = self.arc_length(start, t) - distance;
            if error.abs() <= length * 1e-10 {
                break;
            }
            if error > 0.0 {
                hi = t;
            } else {
                lo = t;
            }
            let next = t - error / self.velocity(t).length();
            t = if next > lo && next < hi {
                next
            } else {
                0.5 * (lo + hi)
            };
        }
        t
    }
}

fn transport(frame: DQuat, forward: DVec3) -> DQuat {
    (DQuat::from_rotation_arc(frame * DVec3::Z, forward) * frame).normalize()
}

impl Curve {
    pub fn new(points: &[Vec3], closed: bool) -> Result<Self, String> {
        let n = points.len();
        let min = if closed { 3 } else { 2 };
        if !(min..=64).contains(&n) {
            return Err(format!("Path requires {min} to 64 points"));
        }
        if points
            .iter()
            .any(|p| !p.is_finite() || p.abs().max_element() > 1e6)
        {
            return Err("Path coordinates must be finite and within ±1,000,000".into());
        }

        let point = |i: usize| points[i % n].as_dvec3();
        let count = if closed { n } else { n - 1 };
        let mut edges = Vec::with_capacity(count);
        for i in 0..count {
            let delta = point(i + 1) - point(i);
            let length = delta.length();
            if length == 0.0 {
                return Err(
                    "Adjacent path points must be distinct, including the closing edge".into(),
                );
            }
            edges.push((delta / length, length.sqrt()));
        }
        let mut tangents = Vec::with_capacity(n);
        for i in 0..n {
            // Repeat the nearest chord at open ends (reflected phantom point).
            let (before, dt0) = edges[if i == 0 && !closed {
                0
            } else {
                (i + count - 1) % count
            }];
            let (after, dt1) = edges[if i == count { count - 1 } else { i }];
            if (before + after).length_squared() < 1e-12 {
                return Err(
                    "Path reverses direction at a point. Round the turn with another point.".into(),
                );
            }
            tangents.push((before + after) * (dt0 * dt1 / (dt0 + dt1)));
        }

        let forward = tangents[0].normalize();
        let up = if forward.y.abs() > 1.0 - 1e-10 {
            DVec3::Z
        } else {
            DVec3::Y
        };
        let right = up.cross(forward).normalize();
        let first =
            DQuat::from_mat3(&DMat3::from_cols(right, forward.cross(right), forward)).normalize();
        let mut knots = vec![Knot {
            distance: 0.0,
            segment: 0,
            t: 0.0,
            frame: first,
        }];
        let mut segments = Vec::with_capacity(count);
        for (i, &(_, dt)) in edges.iter().enumerate() {
            let segment = Segment {
                start: point(i),
                end: point(i + 1),
                outgoing: tangents[i] * dt,
                incoming: tangents[(i + 1) % n] * dt,
            };
            segment.subdivide(i, &mut knots, 0.0, 1.0, 22)?;
            segments.push(segment);
        }
        // Parallel transport around a spatial loop can return with residual
        // roll. Distribute the shortest correction uniformly over distance.
        let seam_roll = if closed {
            let from = knots.last().unwrap().frame * DVec3::Y;
            let to = first * DVec3::Y;
            forward.dot(from.cross(to)).atan2(from.dot(to))
        } else {
            0.0
        };
        Ok(Self {
            segments,
            knots,
            closed,
            seam_roll,
        })
    }

    pub fn length(&self) -> f32 {
        self.knots.last().unwrap().distance as f32
    }

    /// Sample a fraction of total arc length. Local +Z follows the tangent.
    pub fn sample(&self, progress: f32) -> (Vec3, Quat) {
        let last = self.knots.last().unwrap();
        if !progress.is_finite() || progress <= 0.0 || (self.closed && progress >= 1.0) {
            return (
                self.segments[0].start.as_vec3(),
                self.knots[0].frame.as_quat().normalize(),
            );
        }
        if progress >= 1.0 {
            return (
                self.segments.last().unwrap().end.as_vec3(),
                last.frame.as_quat().normalize(),
            );
        }
        let distance = f64::from(progress) * last.distance;
        let i = self.knots.partition_point(|k| k.distance < distance);
        let (lo, hi) = (&self.knots[i - 1], &self.knots[i]);
        let segment = &self.segments[hi.segment];
        let start = if lo.segment == hi.segment { lo.t } else { 0.0 };
        let t = segment.parameter(
            start,
            hi.t,
            distance - lo.distance,
            hi.distance - lo.distance,
        );
        let frame = transport(lo.frame, segment.velocity(t).normalize())
            * DQuat::from_rotation_z(self.seam_roll * f64::from(progress));
        (segment.position(t).as_vec3(), frame.as_quat().normalize())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uneven_straight_spans_have_constant_speed_and_exact_ends() {
        let points = [0.0, 0.001, 4.0, 4.02, 65.0].map(|x| Vec3::new(x, 2.0, -1.0));
        let curve = Curve::new(&points, false).unwrap();
        assert_eq!(curve.sample(0.0).0, points[0]);
        assert_eq!(curve.sample(1.0).0, points[4]);
        assert!((curve.length() - 65.0).abs() < 1e-5);
        for i in 0..=500 {
            let f = i as f32 / 500.0;
            let (p, q) = curve.sample(f);
            assert!((p.x - 65.0 * f).abs() < 1e-5);
            assert!((q * Vec3::Z).distance(Vec3::X) < 1e-6);
            assert!((q * Vec3::Y).distance(Vec3::Y) < 1e-6);
        }
    }

    #[test]
    fn vertical_departure_transports_up_through_the_turn() {
        let points = [
            Vec3::ZERO,
            Vec3::Y,
            Vec3::new(1.0, 2.0, 0.0),
            Vec3::new(2.0, 2.0, 0.0),
        ];
        let curve = Curve::new(&points, false).unwrap();
        assert!((curve.sample(0.0).1 * Vec3::Z).distance(Vec3::Y) < 1e-6);
        for i in 0..=128 {
            let (_, q) = curve.sample(i as f32 / 128.0);
            assert!(q.is_normalized());
            assert!((q * Vec3::Y).distance(Vec3::Z) < 1e-5);
        }
        assert!((curve.sample(1.0).1 * Vec3::Z).distance(Vec3::X) < 1e-6);
    }

    #[test]
    fn spatial_loop_has_continuous_roll_and_forward_even_at_seam() {
        let points = [
            Vec3::ZERO,
            Vec3::new(2.0, 1.0, 0.0),
            Vec3::new(2.0, 3.0, 1.0),
            Vec3::new(-1.0, 2.0, 2.0),
            Vec3::new(-2.0, -1.0, 0.0),
        ];
        let curve = Curve::new(&points, true).unwrap();
        assert_eq!(curve.sample(0.0), curve.sample(1.0));
        let steps = 2048;
        let samples: Vec<_> = (0..steps)
            .map(|i| curve.sample(i as f32 / steps as f32))
            .collect();
        let expected = curve.length() / steps as f32;
        for i in 0..steps {
            let (p, q) = samples[i];
            let (next, next_q) = samples[(i + 1) % steps];
            let prev = samples[(i + steps - 1) % steps].0;
            assert!((p.distance(next) / expected - 1.0).abs() < 0.001);
            assert!(q.dot(next_q).abs() > 0.999);
            assert!((q * Vec3::Z).dot((next - prev).normalize()) > 0.9999);
        }
    }

    #[test]
    fn rejects_invalid_geometry_before_sampling() {
        let (o, x, y) = (Vec3::ZERO, Vec3::X, Vec3::Y);
        assert!(Curve::new(&[o], false).is_err());
        assert!(Curve::new(&[o, x], true).is_err());
        assert!(Curve::new(&[o, x, x], false).is_err());
        assert!(Curve::new(&[o, x, y, o], true).is_err());
        assert!(Curve::new(&[o, x, o], false).is_err());
        assert!(Curve::new(&[o, Vec3::NAN], false).is_err());
        assert!(Curve::new(&[o, x * 1_000_001.0], false).is_err());
        let many: Vec<_> = (0..65).map(|i| x * i as f32).collect();
        assert!(Curve::new(&many[..64], false).is_ok());
        assert!(Curve::new(&many, false).is_err());
    }
}
