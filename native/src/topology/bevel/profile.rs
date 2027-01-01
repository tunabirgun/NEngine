use super::{Edge, LIMIT, MAX_CUTS, PRECISION, V, WIDE};
use std::f64::consts::FRAC_PI_2;

#[derive(Clone, Copy)]
pub(super) struct Plane {
    pub n: V,
    pub d: f64,
}

pub(super) struct Plan {
    cuts: Vec<Plane>,
    corners: Vec<Vec<[V; 2]>>,
}
impl Plan {
    pub fn new(len: usize) -> Self {
        Self {
            cuts: Vec::new(),
            corners: vec![Vec::new(); len],
        }
    }
    pub fn empty(&self) -> bool {
        self.cuts.is_empty()
    }

    // The circle tangent to both faces touches each at the specified setback.
    // Segment planes pass through consecutive samples of its circular arc.
    pub fn edge(
        &mut self,
        points: &[V],
        edge: Edge,
        normals: [V; 2],
        width: f64,
        segments: u32,
        eps: f64,
    ) -> Result<(), String> {
        if self.cuts.len() + segments as usize > MAX_CUTS {
            return Err(LIMIT.into());
        }
        let [a, b] = normals;
        let bisector = (a + b).try_normalize().ok_or(PRECISION)?;
        let half = 0.5 * a.dot(b).clamp(-1., 1.).acos();
        let step = 2. * half / segments as f64;
        let radius = width / half.tan();
        let tangent = (b - a * a.dot(b)).normalize();
        let at = points[edge[0] as usize];
        for i in 0..segments {
            let (sin, cos) = ((i as f64 + 0.5) * step).sin_cos();
            let n = a * cos + tangent * sin;
            let inward = radius * (n.dot(bisector) / half.cos() - (0.5 * step).cos());
            if !inward.is_finite() || inward <= eps {
                return Err(PRECISION.into());
            }
            let d = n.dot(at) - inward;
            self.cuts.push(Plane { n, d });
        }
        for v in edge {
            self.corners[v as usize].push(normals);
        }
        Ok(())
    }

    pub fn finish(mut self, points: &[V], width: f64, segments: u32) -> Result<Vec<Plane>, String> {
        // Three perpendicular creases share a spherical octant. The samples on
        // its boundary coincide with those of the adjacent cylindrical strips.
        for (i, incident) in self.corners.iter().enumerate() {
            if incident.len() != 3 {
                continue;
            }
            let mut axes = Vec::<V>::new();
            for &dir in incident.iter().flatten() {
                if axes.iter().all(|&n| n.dot(dir) < 1. - 1e-10) {
                    axes.push(dir);
                }
            }
            let &[a, b, c] = axes.as_slice() else {
                continue;
            };
            if a.dot(b).abs().max(a.dot(c).abs()).max(b.dot(c).abs()) > 1e-9 {
                continue;
            }
            if self.cuts.len() + (segments * segments) as usize > MAX_CUTS {
                return Err(LIMIT.into());
            }
            let center = points[i] - (a + b + c) * width;
            let coord = |k: u32| (FRAC_PI_2 * k as f64 / segments as f64).sin();
            let sample = |x: u32, y: u32| {
                (a * coord(x) + b * coord(y) + c * coord(segments - x - y)).normalize()
            };
            let mut facet = |p: V, q: V, r: V| {
                let mut n = (q - p).cross(r - p).normalize();
                if n.dot(p) < 0. {
                    n = -n;
                }
                let d = n.dot(center + p * width);
                self.cuts.push(Plane { n, d });
            };
            for x in 0..segments {
                for y in 0..segments - x {
                    let q = sample(x + 1, y);
                    let r = sample(x, y + 1);
                    facet(sample(x, y), q, r);
                    if x + y + 1 < segments {
                        facet(sample(x + 1, y + 1), r, q);
                    }
                }
            }
        }
        // A continuous rim may span several edges. Never trim a vertex
        // outside the selected creases, including endpoints on other rims.
        for (p, incident) in points.iter().zip(&self.corners) {
            if incident.is_empty() && self.cuts.iter().any(|plane| plane.n.dot(*p) > plane.d) {
                return Err(WIDE.into());
            }
        }
        Ok(self.cuts)
    }
}
