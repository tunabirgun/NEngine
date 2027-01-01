//! Cheap rejection before cutting and a second check after rounding to f32.
use super::{CLOSED, COMPLEX, Mesh, THIN, UNSTABLE};
use glam::DVec3 as V;
use std::collections::HashMap;
use std::f64::consts::TAU;

const INTERSECT: &str =
    "Solid surfaces intersect or fold onto themselves. Separate the shells before cutting.";

pub(super) struct Solid {
    pub low: V,
    pub high: V,
    pub volume: f64,
    pub shells: usize,
    faces: Vec<Face>,
}

struct Face {
    ids: [u32; 3],
    p: [V; 3],
    n: V,
    lo: V,
    hi: V,
}
impl Face {
    fn new(mesh: &Mesh, ids: [u32; 3]) -> Result<Self, String> {
        let p = ids.map(|v| mesh.positions[v as usize].as_dvec3());
        let [a, b, c] = p;
        let n = (b - a).cross(c - a);
        let longest = (b - a)
            .length_squared()
            .max((c - b).length_squared())
            .max((a - c).length_squared());
        if n.length() <= longest * 1e-8 {
            return Err(THIN.into());
        }
        Ok(Self {
            ids,
            p,
            n: n.normalize(),
            lo: a.min(b).min(c),
            hi: a.max(b).max(c),
        })
    }
    // Clip a segment against the triangle's plane and three half-spaces.
    // This also detects coplanar overlaps, including collinear edges.
    fn hits(&self, a: V, b: V, epsilon: f64) -> bool {
        let x = self.n.dot(a - self.p[0]);
        let y = self.n.dot(b - self.p[0]);
        if x.min(y) > epsilon || x.max(y) < -epsilon {
            return false;
        }
        let mut lo = 0.0f64;
        let mut hi = 1.0f64;
        if x.abs().max(y.abs()) > epsilon {
            lo = (x / (x - y)).clamp(0., 1.);
            hi = lo;
        }
        for i in 0..3 {
            let p = self.p[i];
            let side = self.n.cross(self.p[(i + 1) % 3] - p);
            let tol = epsilon * side.length();
            let s = (a - p).dot(side) + tol;
            let t = (b - p).dot(side) + tol;
            if s < 0. && t < 0. {
                return false;
            }
            if s < 0. {
                lo = lo.max(s / (s - t));
            }
            if t < 0. {
                hi = hi.min(s / (s - t));
            }
            if hi < lo {
                return false;
            }
        }
        true
    }
    fn intersects(&self, other: &Self, eps: f64) -> bool {
        let shared = self.ids.map(|id| other.ids.contains(&id));
        let count = shared.iter().filter(|&&same| same).count();
        if count == 3 {
            return true;
        }
        if count == 2 {
            // Shared edges are legal unless both faces lie on the same side
            // in the same plane. Paired directed edges are checked separately.
            let third = shared.iter().position(|&v| !v).unwrap();
            return self.n.dot(other.n) < 0.
                && other.n.dot(self.p[third] - other.p[0]).abs() <= eps;
        }
        // With one common vertex, any additional intersection must reach
        // at least one of the two opposite edges.
        for (a, b) in [(self, other), (other, self)] {
            for i in 0..3 {
                if (count == 0 || b.ids.contains(&a.ids[i]))
                    && b.hits(a.p[(i + 1) % 3], a.p[(i + 2) % 3], eps)
                {
                    return true;
                }
            }
        }
        false
    }
}

// The intersection kernel considers 3D edge/face overlaps and also queries
// projected XY boxes for winding. Bound both costs before allocating cuts.
pub(super) fn budget(a: &Solid, b: &Solid) -> Result<(), String> {
    let mut entries: Vec<_> = a
        .faces
        .iter()
        .map(|f| (false, f))
        .chain(b.faces.iter().map(|f| (true, f)))
        .collect();
    let span = a.high.max(b.high) - a.low.min(b.low);
    let axis = usize::from(span.y > span.x);
    entries.sort_by(|a, b| a.1.lo[axis].total_cmp(&b.1.lo[axis]));
    let mut scans = 0;
    let mut projected = 0;
    let mut overlaps = 0;
    for (i, &(side, f)) in entries.iter().enumerate() {
        for &(other, g) in &entries[i + 1..] {
            if g.lo[axis] > f.hi[axis] {
                break;
            }
            scans += 1;
            if scans > 16_000_000 {
                return Err(COMPLEX.into());
            }
            if side == other || g.lo[1 - axis] > f.hi[1 - axis] || g.hi[1 - axis] < f.lo[1 - axis] {
                continue;
            }
            projected += 1;
            if g.lo.z <= f.hi.z && g.hi.z >= f.lo.z {
                overlaps += 1;
            }
            if projected > 400_000 || overlaps > 65_536 {
                return Err(COMPLEX.into());
            }
        }
    }
    Ok(())
}

fn check_intersections(faces: &[Face], span: V) -> Result<(), String> {
    let axis = span.max_position();
    let eps = span[axis] * 1e-11;
    let mut sorted: Vec<_> = faces.iter().collect();
    sorted.sort_by(|a, b| a.lo[axis].total_cmp(&b.lo[axis]));
    let mut scans = 0;
    let mut candidates = 0;
    for (i, f) in sorted.iter().enumerate() {
        for &g in &sorted[i + 1..] {
            if g.lo[axis] > f.hi[axis] {
                break;
            }
            scans += 1;
            if scans > 16_000_000 {
                return Err(COMPLEX.into());
            }
            if f.hi.cmplt(g.lo).any() || g.hi.cmplt(f.lo).any() {
                continue;
            }
            candidates += 1;
            if candidates > 300_000 {
                return Err(COMPLEX.into());
            }
            if f.intersects(g, eps) {
                return Err(INTERSECT.into());
            }
        }
    }
    Ok(())
}

fn shells(faces: &[Face], vertices: usize) -> Result<Vec<Vec<usize>>, String> {
    let mut directed = HashMap::with_capacity(faces.len() * 3);
    for (i, f) in faces.iter().enumerate() {
        for k in 0..3 {
            let edge = (f.ids[k], f.ids[(k + 1) % 3]);
            if directed.insert(edge, 3 * i + k).is_some() {
                return Err(CLOSED.into());
            }
        }
    }
    let mut twins = vec![0; directed.len()];
    for (&(a, b), &i) in &directed {
        twins[i] = *directed.get(&(b, a)).ok_or(CLOSED)?;
    }
    // A pinched vertex can have paired edges and still have two disjoint
    // rings of incident triangles. Require one closed fan per welded vertex.
    let mut walked = vec![false; twins.len()];
    let mut seen = vec![false; vertices];
    for start in 0..twins.len() {
        if walked[start] {
            continue;
        }
        let v = faces[start / 3].ids[start % 3] as usize;
        if std::mem::replace(&mut seen[v], true) {
            return Err(CLOSED.into());
        }
        let mut i = start;
        while !walked[i] {
            walked[i] = true;
            let j = twins[i];
            i = j / 3 * 3 + (j + 1) % 3;
        }
        if i != start {
            return Err(CLOSED.into());
        }
    }
    let mut shells = Vec::new();
    let mut seen = vec![false; faces.len()];
    for start in 0..faces.len() {
        if seen[start] {
            continue;
        }
        if shells.len() >= super::MAX_SHELLS {
            return Err(COMPLEX.into());
        }
        let mut shell = vec![];
        let mut stack = vec![start];
        seen[start] = true;
        while let Some(i) = stack.pop() {
            shell.push(i);
            for &j in &twins[3 * i..3 * i + 3] {
                if !std::mem::replace(&mut seen[j / 3], true) {
                    stack.push(j / 3);
                }
            }
        }
        shells.push(shell);
    }
    Ok(shells)
}

// Van Oosterom and Strackee's signed triangle solid angle. For disjoint
// closed shells a point on one is either wholly inside or outside another.
fn encloses(faces: &[Face], shell: &[usize], point: V) -> Result<bool, String> {
    let mut half = 0.;
    for &i in shell {
        let [a, b, c] = faces[i].p.map(|p| (p - point).normalize());
        half += a.dot(b.cross(c)).atan2(1. + a.dot(b) + b.dot(c) + c.dot(a));
    }
    if half.abs() < 1e-5 {
        Ok(false)
    } else if (half.abs() - TAU).abs() < 1e-5 {
        Ok(true)
    } else {
        Err(UNSTABLE.into())
    }
}

pub(super) fn verify(mesh: &Mesh) -> Result<Solid, String> {
    let faces = mesh
        .triangles
        .iter()
        .map(|&f| Face::new(mesh, f))
        .collect::<Result<Vec<_>, _>>()?;
    let (low, high) = faces.iter().fold(
        (V::splat(f64::INFINITY), V::splat(f64::NEG_INFINITY)),
        |(lo, hi), f| (lo.min(f.lo), hi.max(f.hi)),
    );
    let shells = shells(&faces, mesh.positions.len())?;
    check_intersections(&faces, high - low)?;
    // Most multi-cutter arrays contain disjoint islands. Skip the angular
    // sum for every shell whose box cannot enclose the probe vertex.
    let bounds: Vec<_> = shells
        .iter()
        .map(|shell| {
            let first = &faces[shell[0]];
            shell.iter().fold((first.lo, first.hi), |(lo, hi), &i| {
                (lo.min(faces[i].lo), hi.max(faces[i].hi))
            })
        })
        .collect();
    let mut volume = 0.;
    for (i, shell) in shells.iter().enumerate() {
        let origin = faces[shell[0]].p[0];
        let mut cavity = false;
        for (j, outer) in shells.iter().enumerate() {
            let (lo, hi) = bounds[j];
            if i != j
                && origin.cmpge(lo).all()
                && origin.cmple(hi).all()
                && encloses(&faces, outer, origin)?
            {
                cavity = !cavity;
            }
        }
        let mut signed = 0.;
        for &f in shell {
            let [a, b, c] = faces[f].p.map(|p| p - origin);
            signed += a.dot(b.cross(c)) / 6.;
        }
        if signed == 0. || cavity != (signed < 0.) {
            return Err(
                "Orient the outer surfaces outward and the inner surfaces toward the cavities."
                    .into(),
            );
        }
        volume += signed;
    }
    if !volume.is_finite() || volume <= 0. {
        return Err(UNSTABLE.into());
    }
    Ok(Solid {
        low,
        high,
        volume,
        shells: shells.len(),
        faces,
    })
}
