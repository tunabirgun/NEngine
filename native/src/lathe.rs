//! Editable cross-sections in (radius, height), revolved around the Y axis.
use crate::mesh::Mesh;
use glam::{DVec2, Vec2};

#[derive(Clone, Debug, PartialEq)]
pub struct Profile {
    pub points: Vec<Vec2>,
    pub segments: u32,
    pub closed: bool,
}

// Promote before subtracting. Closed intervals include a point touching a
// non-neighboring edge and two collinear segments sharing any part of a line.
fn intersects(a: DVec2, b: DVec2, c: DVec2, d: DVec2) -> bool {
    if a.max(b).cmplt(c.min(d)).any() || c.max(d).cmplt(a.min(b)).any() {
        return false;
    }
    let straddles = |p: DVec2, q: DVec2, x: DVec2, y: DVec2| {
        let u = (q - p).perp_dot(x - p);
        let v = (q - p).perp_dot(y - p);
        u.min(v) <= 0. && u.max(v) >= 0.
    };
    straddles(a, b, c, d) && straddles(c, d, a, b)
}

impl Profile {
    pub fn mesh(&self) -> Result<Mesh, String> {
        let n = self.points.len();
        if !(3..=192).contains(&self.segments) {
            return Err("Choose between 3 and 192 angular segments".into());
        }
        if !(2..=128).contains(&n) {
            return Err("Use between 2 and 128 profile points".into());
        }
        if self.closed && n < 3 {
            return Err("A closed outline needs at least three points".into());
        }
        for (i, p) in self.points.iter().enumerate() {
            if !p.is_finite() || p.x < 0. {
                return Err(format!(
                    "Point {} needs a finite height and nonnegative radius",
                    i + 1
                ));
            }
            if p.x == 0. {
                if self.closed {
                    return Err(
                        "Move the closed outline away from the axis or open the profile".into(),
                    );
                }
                if i != 0 && i + 1 != n {
                    return Err("Only the first and last points can touch the axis".into());
                }
            }
        }
        let sealed = self.points[0].x == 0. && self.points[n - 1].x == 0.;
        if sealed && n == 2 {
            return Err("Move at least one point away from the axis".into());
        }
        let edges = if self.closed { n } else { n - 1 };
        let at = |i: usize| self.points[i % n].as_dvec2();
        for i in 0..edges {
            let (a, b) = (at(i), at(i + 1));
            if a == b {
                return Err(format!("Separate the two points of edge {}", i + 1));
            }
            if self.closed || i + 1 < edges {
                let next = at(i + 2) - b;
                if (a - b).perp_dot(next) == 0. && (a - b).dot(next) > 0. {
                    return Err(format!(
                        "The profile doubles back at point {}",
                        (i + 1) % n + 1
                    ));
                }
            }
            for j in i + 2..edges {
                if self.closed && i == 0 && j + 1 == edges {
                    continue;
                }
                if intersects(a, b, at(j), at(j + 1)) {
                    return Err(format!(
                        "Separate profile edges {} and {} where they meet",
                        i + 1,
                        j + 1
                    ));
                }
            }
        }

        // A solid needs counterclockwise winding for outward normals. At the
        // lowest leftmost point a simple polygon has a convex turn. For caps
        // the implicit edge on the axis contributes no surface triangles.
        let mut outline: Vec<_> = self.points.iter().map(|p| (p.x, p.y)).collect();
        if self.closed || sealed {
            let mut left = 0;
            for i in 1..n {
                if outline[i] < outline[left] {
                    left = i;
                }
            }
            let incoming = at(left) - at(left + n - 1);
            if incoming.perp_dot(at(left + 1) - at(left)) < 0. {
                outline.reverse();
            }
        }
        let mesh = Mesh::revolve(&outline, self.segments, self.closed);
        mesh.validate()?;
        Ok(mesh)
    }

    /// Recognize only the ring layout and triangle order emitted by revolve.
    /// The first vertex on every ring lies on +X and stores its exact radius.
    pub fn from_mesh(mesh: &Mesh) -> Option<Self> {
        let vertices = &mesh.positions;
        if vertices.len() > 128 * 192 || mesh.triangles.len() > 2 * vertices.len() {
            return None;
        }
        let first = mesh.triangles.first()?;
        let segments = if vertices.first()?.x == 0. {
            // A leading pole makes a fan. Otherwise the first triangle's
            // second index points immediately beyond the first ring.
            mesh.triangles.iter().take_while(|t| t[0] == 0).count()
        } else {
            first[1] as usize
        };
        if !(3..=192).contains(&segments) {
            return None;
        }
        let mut points = Vec::new();
        let mut i = 0;
        while let Some(p) = vertices.get(i) {
            if points.len() == 128 {
                return None;
            }
            points.push(Vec2::new(p.x, p.y));
            i += if p.x == 0. { 1 } else { segments };
        }
        if i != vertices.len() {
            return None;
        }
        let profile = Self {
            points,
            segments: segments as u32,
            closed: mesh.triangles.len() == 2 * vertices.len(),
        };
        let expected = profile.mesh().ok()?;
        if mesh.triangles != expected.triangles {
            return None;
        }
        // Allow a few ULPs for platform-specific sin/cos implementations.
        // Keep tiny rings distinct even on very tall profiles.
        for (&p, q) in vertices.iter().zip(expected.positions) {
            let radius = q.x.abs().max(q.z.abs());
            let tolerance =
                glam::Vec3::new(radius, radius.max(q.y.abs()), radius) * (8. * f32::EPSILON);
            if !(p - q).abs().cmple(tolerance).all() {
                return None;
            }
        }
        Some(profile)
    }

    fn preset(points: &[(f32, f32)], closed: bool) -> Self {
        Self {
            points: points.iter().map(|&(r, y)| Vec2::new(r, y)).collect(),
            segments: 96,
            closed,
        }
    }

    pub fn vase() -> Self {
        Self::preset(
            &[
                (0., -1.25),
                (0.44, -1.25),
                (0.49, -1.32),
                (0.60, -1.32),
                (0.64, -1.27),
                (0.67, -1.15),
                (0.86, -0.89),
                (0.99, -0.54),
                (1.01, -0.25),
                (0.96, 0.02),
                (0.82, 0.26),
                (0.49, 0.53),
                (0.33, 0.72),
                (0.28, 0.91),
                (0.28, 1.17),
                (0.35, 1.30),
                (0.33, 1.34),
                (0.26, 1.34),
                (0.20, 1.18),
                (0.20, 0.90),
                (0.25, 0.69),
                (0.43, 0.46),
                (0.76, 0.19),
                (0.87, -0.01),
                (0.92, -0.26),
                (0.89, -0.54),
                (0.76, -0.86),
                (0.55, -1.09),
                (0.41, -1.14),
                (0., -1.14),
            ],
            false,
        )
    }

    pub fn cup() -> Self {
        Self::preset(
            &[
                (0., -0.68),
                (0.42, -0.68),
                (0.46, -0.80),
                (0.57, -0.80),
                (0.61, -0.74),
                (0.60, -0.64),
                (0.78, -0.55),
                (0.92, -0.37),
                (1.00, -0.12),
                (1.07, 0.60),
                (1.12, 0.75),
                (1.10, 0.81),
                (1.04, 0.81),
                (0.99, 0.67),
                (0.90, -0.10),
                (0.84, -0.31),
                (0.70, -0.46),
                (0.48, -0.54),
                (0., -0.55),
            ],
            false,
        )
    }

    pub fn ring() -> Self {
        Self::preset(
            &[
                (0.86, -0.34),
                (1.06, -0.34),
                (1.16, -0.30),
                (1.21, -0.23),
                (1.21, -0.17),
                (1.16, -0.13),
                (1.16, 0.13),
                (1.21, 0.17),
                (1.21, 0.23),
                (1.16, 0.30),
                (1.06, 0.34),
                (0.86, 0.34),
                (0.79, 0.29),
                (0.75, 0.17),
                (0.75, -0.17),
                (0.79, -0.29),
            ],
            true,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(profile: Profile) {
        let mesh = profile.mesh().unwrap();
        let bytes = serde_json::to_vec(&mesh).unwrap();
        let loaded: Mesh = serde_json::from_slice(&bytes).unwrap();
        let reopened = Profile::from_mesh(&loaded).unwrap();
        assert_eq!(reopened, profile);
        assert_eq!(reopened.mesh().unwrap(), mesh);
    }

    #[test]
    fn presets_and_existing_primitives_reopen_without_metadata() {
        for p in [Profile::vase(), Profile::cup(), Profile::ring()] {
            assert!(p.points.iter().all(|p| p.x <= 1.5 && p.y.abs() <= 1.5));
            round_trip(p);
        }
        for mesh in [
            Mesh::cylinder(),
            Mesh::cone(),
            Mesh::sphere(),
            Mesh::torus(),
        ] {
            let decoded = Profile::from_mesh(&mesh).unwrap();
            assert_eq!(decoded.mesh().unwrap(), mesh);
        }
    }

    #[test]
    fn fan_at_either_end_open_rings_and_size_limits() {
        for pair in [
            [(0., 0.), (0.5, 0.)],
            [(0.7, 0.), (0., 0.)],
            [(0.5, -0.5), (0.6, 0.5)],
        ] {
            let mut profile = Profile::preset(&pair, false);
            profile.segments = 3;
            round_trip(profile);
        }
        let mut wall = Profile {
            points: (0..128).map(|i| Vec2::new(1., i as f32 / 128.)).collect(),
            segments: 192,
            closed: false,
        };
        round_trip(wall.clone());
        wall.points.push(Vec2::ONE);
        assert!(wall.mesh().is_err());
        wall.points.pop();
        for n in [0, 2, 193, u32::MAX] {
            wall.segments = n;
            assert!(wall.mesh().is_err());
        }
    }

    #[test]
    fn solid_winding_is_outward_in_either_drawing_direction() {
        for mut profile in [Profile::vase(), Profile::ring()] {
            let expected = profile.mesh().unwrap();
            let volume6: f32 = expected
                .triangles
                .iter()
                .map(|face| {
                    let [a, b, c] = face.map(|i| expected.positions[i as usize]);
                    a.dot(b.cross(c))
                })
                .sum();
            assert!(volume6 > 0.);
            profile.points.reverse();
            assert_eq!(profile.mesh().unwrap(), expected);
        }
    }

    #[test]
    fn rejects_axis_pinches_bad_numbers_and_crossed_or_overlapping_edges() {
        let invalid = |points: &[(f32, f32)], closed| {
            assert!(
                Profile::preset(points, closed).mesh().is_err(),
                "{points:?}"
            );
        };
        invalid(&[], false);
        invalid(&[(1., 0.)], false);
        invalid(&[(1., 0.), (1., 1.)], true);
        invalid(&[(1., 0.), (1., 0.)], false);
        invalid(&[(0., 0.), (0., 1.)], false);
        invalid(&[(1., 0.), (0., 1.), (1., 2.)], false);
        invalid(&[(0., 0.), (1., 0.), (1., 1.)], true);
        for r in [-0.1, f32::INFINITY, f32::NAN] {
            invalid(&[(r, 0.), (1., 1.)], false);
        }
        invalid(&[(1., f32::NAN), (1., 1.)], false);
        invalid(&[(1., 0.), (2., 1.), (1., 1.), (2., 0.)], false);
        invalid(&[(1., 0.), (2., 0.), (1., 1.), (2., 1.)], true);
        invalid(&[(1., 0.), (3., 0.), (2., 0.)], false);
        invalid(&[(1., 0.), (3., 0.), (3., 1.), (2., 0.)], false);
        invalid(&[(1., 0.), (3., 0.), (3., 1.), (1., 1.), (2., 0.)], true);
    }

    #[test]
    fn recognition_checks_all_vertices_and_the_exact_triangle_order() {
        assert!(Profile::from_mesh(&Mesh::default()).is_none());
        assert!(Profile::from_mesh(&Mesh::cube()).is_none());
        let mut mesh = Profile::ring().mesh().unwrap();
        mesh.positions.last_mut().unwrap().x += f32::EPSILON;
        assert!(Profile::from_mesh(&mesh).is_some());
        mesh.positions.last_mut().unwrap().z += 0.001;
        assert!(Profile::from_mesh(&mesh).is_none());
        let mut mesh = Profile::vase().mesh().unwrap();
        mesh.triangles.last_mut().unwrap().swap(1, 2);
        assert!(Profile::from_mesh(&mesh).is_none());
        mesh.triangles[0][1] = u32::MAX;
        assert!(Profile::from_mesh(&mesh).is_none());
    }
}
