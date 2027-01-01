//! Separating-axis box tests followed by clipping of the incident face.
//! Normals point from B toward A throughout, including inside-box contacts.
use super::{Actor, Shape, V};

pub(super) struct Patch {
    pub normal: V,
    pub depth: f64,
    pub points: Vec<V>,
}
impl Patch {
    fn point(normal: V, depth: f64, p: V) -> Self {
        Self {
            normal,
            depth,
            points: vec![p],
        }
    }
}

fn sign(x: f64) -> f64 {
    if x < 0. { -1. } else { 1. }
}

// Retain the other corners of a nearly coplanar patch despite small solver
// residuals. True separating axes still reject an entirely detached pair.
fn margin(a: &Actor) -> f64 {
    (a.half.min_element() * 0.008).min(0.004)
}

impl Actor {
    fn project(&self, dir: V) -> f64 {
        (self.axes.transpose() * dir).abs().dot(self.half)
    }
    fn face(&self, axis: usize, dir: V) -> [V; 4] {
        let i = (axis + 1) % 3;
        let j = (axis + 2) % 3;
        let n = self.axes.col(axis);
        let c = self.center + n * self.half[axis] * sign(n.dot(dir));
        let u = self.axes.col(i) * self.half[i];
        let v = self.axes.col(j) * self.half[j];
        [c - u - v, c + u - v, c + u + v, c - u + v]
    }
    fn edge(&self, axis: usize, dir: V) -> (V, V) {
        let mut p = self.center;
        for i in 0..3 {
            if i != axis {
                let n = self.axes.col(i);
                p += n * self.half[i] * sign(n.dot(dir));
            }
        }
        let extent = self.axes.col(axis) * self.half[axis];
        (p - extent, extent * 2.)
    }
    fn extreme_face(&self, dir: V) -> [V; 4] {
        let local = (self.axes.transpose() * dir).abs();
        let i = if local.x >= local.y && local.x >= local.z {
            0
        } else if local.y >= local.z {
            1
        } else {
            2
        };
        self.face(i, dir)
    }
}

pub(super) fn ground(a: &Actor) -> Option<Patch> {
    if !a.body.floor {
        return None;
    }
    let h = f64::from(a.body.floor_height);
    let depth = h - a.center.y + a.extent.y;
    if depth < 0. {
        return None;
    }
    let points = if a.body.shape == Shape::Sphere {
        vec![a.center - V::Y * a.radius]
    } else {
        a.extreme_face(V::NEG_Y)
            .into_iter()
            .filter(|p| p.y <= h + margin(a))
            .collect()
    };
    Some(Patch {
        normal: V::Y,
        depth,
        points,
    })
}

pub(super) fn pair(a: &Actor, b: &Actor) -> Option<Patch> {
    let delta = a.center - b.center;
    if delta
        .abs()
        .cmpgt((a.extent + b.extent) * (1. + f64::from(f32::EPSILON) * 2.))
        .any()
    {
        return None;
    }
    match (a.body.shape, b.body.shape) {
        (Shape::Sphere, Shape::Sphere) => {
            let distance = delta.length();
            let depth = a.radius + b.radius - distance;
            if depth < 0. {
                return None;
            }
            let n = delta.try_normalize().unwrap_or(V::Y);
            Some(Patch::point(
                n,
                depth,
                a.center - n * (a.radius - 0.5 * depth),
            ))
        }
        (Shape::Sphere, Shape::Box) => sphere_box(a, b),
        (Shape::Box, Shape::Sphere) => sphere_box(b, a).map(|mut hit| {
            hit.normal = -hit.normal;
            hit
        }),
        (Shape::Box, Shape::Box) => boxes(a, b),
    }
}

fn sphere_box(a: &Actor, b: &Actor) -> Option<Patch> {
    let local = b.axes.transpose() * (a.center - b.center);
    let closest = local.clamp(-b.half, b.half);
    let delta = local - closest;
    let distance = delta.length();
    if distance > a.radius {
        return None;
    }
    if distance > 1e-12 {
        let n = b.axes * (delta / distance);
        let depth = a.radius - distance;
        return Some(Patch::point(
            n,
            depth,
            b.center + b.axes * closest - n * depth * 0.5,
        ));
    }
    // Sphere center inside the solid. Push toward the nearest exit.
    let gap = b.half - local.abs();
    let i = if gap.x <= gap.y && gap.x <= gap.z {
        0
    } else if gap.y <= gap.z {
        1
    } else {
        2
    };
    let n = b.axes.col(i) * sign(local[i]);
    Some(Patch::point(n, a.radius + gap[i], a.center + gap[i] * n))
}

#[derive(Clone, Copy)]
enum Axis {
    FaceA(usize),
    FaceB(usize),
    Edges(usize, usize),
}

fn boxes(a: &Actor, b: &Actor) -> Option<Patch> {
    let delta = a.center - b.center;
    let mut kind = Axis::FaceA(0);
    let mut normal = V::X;
    let mut depth = f64::INFINITY;
    let mut test = |axis: V, source: Axis| -> Option<()> {
        let d = axis.dot(delta);
        let overlap = a.project(axis) + b.project(axis) - d.abs();
        if overlap < -f64::from(f32::EPSILON) * 2. * d.abs() {
            return None;
        }
        // A single edge normal near an equally good face is unstable in stacks.
        let bias = if matches!(source, Axis::Edges(..)) {
            margin(a).min(margin(b))
        } else {
            1e-9
        };
        if overlap + bias < depth {
            depth = overlap;
            normal = axis * sign(d);
            kind = source;
        }
        Some(())
    };
    for i in 0..3 {
        test(a.axes.col(i), Axis::FaceA(i))?;
        test(b.axes.col(i), Axis::FaceB(i))?;
    }
    for i in 0..3 {
        for j in 0..3 {
            let cross = a.axes.col(i).cross(b.axes.col(j));
            if cross.length_squared() > 1e-14 {
                test(cross.normalize(), Axis::Edges(i, j))?;
            }
        }
    }
    let points = match kind {
        Axis::FaceA(axis) => face_patch(a, b, axis, -normal),
        Axis::FaceB(axis) => face_patch(b, a, axis, normal),
        Axis::Edges(i, j) => vec![edge_midpoint(a.edge(i, -normal), b.edge(j, normal))],
    };
    Some(Patch {
        normal,
        depth,
        points,
    })
}

// Sutherland–Hodgman clipping in the four side planes of the reference face.
fn face_patch(fixed: &Actor, other: &Actor, axis: usize, dir: V) -> Vec<V> {
    let mut polygon = other.extreme_face(-dir).to_vec();
    let mut next = Vec::with_capacity(8);
    for i in [(axis + 1) % 3, (axis + 2) % 3] {
        for side in [-1., 1.] {
            let n = fixed.axes.col(i) * side;
            let distance = |v: V| (v - fixed.center).dot(n) - fixed.half[i];
            let Some(mut prev) = polygon.last().copied() else {
                break;
            };
            let mut before = distance(prev);
            next.clear();
            for &p in &polygon {
                let now = distance(p);
                if (before > 0.) != (now > 0.) {
                    next.push(prev.lerp(p, before / (before - now)));
                }
                if now <= 0. {
                    next.push(p);
                }
                prev = p;
                before = now;
            }
            std::mem::swap(&mut polygon, &mut next);
        }
    }
    polygon.retain_mut(|p| {
        let depth = fixed.half[axis] - (*p - fixed.center).dot(dir);
        if depth < -margin(fixed).min(margin(other)) {
            return false;
        }
        *p += dir * depth * 0.5;
        true
    });
    polygon.dedup_by(|a, b| a.distance_squared(*b) < 1e-18);
    polygon
}

fn edge_midpoint((a, u): (V, V), (b, v): (V, V)) -> V {
    let d = a - b;
    let (uu, uv, vv) = (u.dot(u), u.dot(v), v.dot(v));
    let (ud, vd) = (u.dot(d), v.dot(d));
    let determinant = u.cross(v).length_squared();
    let s = ((uv * vd - vv * ud) / determinant).clamp(0., 1.);
    let t = ((vd + uv * s) / vv).clamp(0., 1.);
    let s = ((uv * t - ud) / uu).clamp(0., 1.);
    (a + u * s + b + v * t) * 0.5
}
