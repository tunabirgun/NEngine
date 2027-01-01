//! World-space triangle hierarchy for the offline renderer. Binned surface
//! area heuristic with prefix/suffix scans, following PBRT 4e §7.3.2.
//! Siblings are contiguous for fetching both bounds in a traversal step.
use glam::Vec3;
use std::sync::atomic::{AtomicBool, Ordering};

mod sparse;
pub(super) use sparse::Sparse;

#[cfg(test)]
mod tests;

const MAX_TRIANGLES: usize = 512_000;
const LEVELS: u32 = 40;
const LEAF: usize = 4;
const BINS: usize = 12;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable, Debug)]
pub(super) struct Node {
    pub lo: Vec3,
    /// First triangle of a leaf, or the left child of a branch.
    pub first: u32,
    pub hi: Vec3,
    /// A zero count indicates a branch. The right child is first + 1.
    pub count: u32,
}

#[derive(Clone, Copy, Debug)]
struct Bounds {
    lo: Vec3,
    hi: Vec3,
}

impl Bounds {
    const EMPTY: Self = Self {
        lo: Vec3::splat(f32::INFINITY),
        hi: Vec3::splat(f32::NEG_INFINITY),
    };

    fn include(&mut self, b: Self) {
        self.lo = self.lo.min(b.lo);
        self.hi = self.hi.max(b.hi);
    }

    fn half_area(self) -> f64 {
        // Even the span of two finite f32 coordinates can overflow in f32.
        let d = self.hi.as_dvec3() - self.lo.as_dvec3();
        d.x * d.y + d.y * d.z + d.z * d.x
    }

    fn node(self, first: usize, count: usize) -> Node {
        // Expand the final slabs once. Flat or point-sized bounds get a
        // finite thickness too. Saturate at the largest finite coordinates.
        let pad = self.lo.abs().max(self.hi.abs()).max(Vec3::ONE) * (8. * f32::EPSILON);
        Node {
            lo: (self.lo - pad).max(Vec3::splat(f32::MIN)),
            hi: (self.hi + pad).min(Vec3::splat(f32::MAX)),
            first: first as u32,
            count: count as u32,
        }
    }
}

struct Primitive {
    bounds: Bounds,
    center: Vec3,
    id: u32,
}

#[derive(Clone, Copy)]
struct Bin {
    bounds: Bounds,
    count: usize,
}

impl Bin {
    const EMPTY: Self = Self {
        bounds: Bounds::EMPTY,
        count: 0,
    };

    fn extend(&mut self, bin: Self) {
        self.bounds.include(bin.bounds);
        self.count += bin.count;
    }

    fn cost(self) -> f64 {
        self.bounds.half_area() * self.count as f64
    }
}

#[derive(Clone, Copy)]
struct Mapping {
    axis: usize,
    low: f64,
    scale: f64,
}

impl Mapping {
    fn bin(self, p: &Primitive) -> usize {
        let t = (f64::from(p.center[self.axis]) - self.low) * self.scale;
        (t as usize).min(BINS - 1)
    }
}

fn best_split(items: &[Primitive], centers: Bounds) -> Option<(Mapping, usize)> {
    let mut best = None;
    let mut score = (f64::INFINITY, usize::MAX);
    for axis in 0..3 {
        let low = f64::from(centers.lo[axis]);
        let span = f64::from(centers.hi[axis]) - low;
        if span == 0. {
            continue;
        }
        let mapping = Mapping {
            axis,
            low,
            scale: BINS as f64 / span,
        };
        let mut bins = [Bin::EMPTY; BINS];
        for p in items {
            let bin = &mut bins[mapping.bin(p)];
            bin.count += 1;
            bin.bounds.include(p.bounds);
        }
        let mut suffix = bins;
        for i in (1..BINS - 1).rev() {
            let next = suffix[i + 1];
            suffix[i].extend(next);
        }
        let mut left = Bin::EMPTY;
        for split in 1..BINS {
            left.extend(bins[split - 1]);
            let right = suffix[split];
            if left.count == 0 || right.count == 0 {
                continue;
            }
            // Traversal cost and parent area are common to all candidates.
            // Prefer a balanced partition on equal costs, then first in order.
            let candidate = (left.cost() + right.cost(), left.count.abs_diff(right.count));
            if candidate < score {
                score = candidate;
                best = Some((mapping, split));
            }
        }
    }
    best
}

fn partition(items: &mut [Primitive], centers: Bounds, levels: u32) -> usize {
    let span = centers.hi.as_dvec3() - centers.lo.as_dvec3();
    let mid = items.len() / 2;
    if span.max_element() == 0. {
        // Coincident centroids have no separating plane.
        return mid;
    }
    // Retain enough levels for a balanced completion after even a 1:(n-1)
    // split. This also bounds the work on exponentially spaced geometry.
    let needed = items.len().div_ceil(LEAF).next_power_of_two().ilog2();
    if levels > needed + 1
        && let Some((mapping, split)) = best_split(items, centers)
    {
        let mut left = 0;
        for i in 0..items.len() {
            if mapping.bin(&items[i]) < split {
                items.swap(i, left);
                left += 1;
            }
        }
        debug_assert!(left > 0 && left < items.len());
        return left;
    }
    let axis = span.max_position();
    items.select_nth_unstable_by(mid, |a, b| {
        a.center[axis]
            .total_cmp(&b.center[axis])
            .then(a.id.cmp(&b.id))
    });
    mid
}

fn fill(nodes: &mut Vec<Node>, slot: usize, items: &mut [Primitive], first: usize, levels: u32) {
    let mut bounds = Bounds::EMPTY;
    let mut centers = Bounds::EMPTY;
    for p in items.iter() {
        bounds.include(p.bounds);
        centers.lo = centers.lo.min(p.center);
        centers.hi = centers.hi.max(p.center);
    }
    if items.len() <= LEAF {
        nodes[slot] = bounds.node(first, items.len());
        return;
    }
    debug_assert!(levels > 1);
    let mid = partition(items, centers, levels);
    let (left, right) = items.split_at_mut(mid);
    let child = nodes.len();
    nodes[slot] = bounds.node(child, 0);
    nodes.extend([nodes[slot]; 2]);
    fill(nodes, child, left, first, levels - 1);
    fill(nodes, child + 1, right, first + mid, levels - 1);
}

/// Root at zero. Reorder triangles by the returned original source indices
/// before uploading. Empty scenes have no root and must skip traversal.
pub(super) fn build(bounds: &[[Vec3; 3]]) -> Result<(Vec<Node>, Vec<u32>), String> {
    if bounds.len() > MAX_TRIANGLES {
        return Err("Path tracing supports up to 512,000 triangles".into());
    }
    if bounds.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let mut items = Vec::with_capacity(bounds.len());
    for (id, &[a, b, c]) in bounds.iter().enumerate() {
        if !(a.is_finite() && b.is_finite() && c.is_finite()) {
            return Err(format!("Non-finite vertex in path tracing triangle {id}"));
        }
        let bounds = Bounds {
            lo: a.min(b).min(c),
            hi: a.max(b).max(c),
        };
        let center = bounds.lo * 0.5 + bounds.hi * 0.5;
        items.push(Primitive {
            bounds,
            center,
            id: id as u32,
        });
    }
    let mut nodes = Vec::with_capacity(items.len());
    nodes.push(items[0].bounds.node(0, 1));
    fill(&mut nodes, 0, &mut items, 0, LEVELS);
    let order = items.into_iter().map(|p| p.id).collect();
    Ok((nodes, order))
}

impl Node {
    fn bounds(self) -> Bounds {
        Bounds {
            lo: self.lo,
            hi: self.hi,
        }
    }

    fn pad(&mut self) {
        *self = self.bounds().node(self.first as usize, self.count as usize);
    }

    fn fit(
        self,
        triangle: &impl Fn(usize) -> [Vec3; 3],
        mut child: impl FnMut(u32) -> Bounds,
    ) -> Bounds {
        if self.count == 0 {
            let mut bounds = child(self.first);
            bounds.include(child(self.first + 1));
            return bounds;
        }
        let mut bounds = Bounds::EMPTY;
        for slot in self.first..self.first + self.count {
            for p in triangle(slot as usize) {
                bounds.lo = bounds.lo.min(p);
                bounds.hi = bounds.hi.max(p);
            }
        }
        bounds
    }
}

/// Children always have higher indices. The observer sees exact child
/// bounds before the final padding pass expands any slab.
fn refit_all(
    nodes: &mut [Node],
    cancel: &AtomicBool,
    triangle: impl Fn(usize) -> [Vec3; 3],
    mut observe: impl FnMut(usize, &[Node]),
) -> Result<(), String> {
    for i in (0..nodes.len()).rev() {
        if i.is_multiple_of(4096) && cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let bounds = nodes[i].fit(&triangle, |id| nodes[id as usize].bounds());
        nodes[i].lo = bounds.lo;
        nodes[i].hi = bounds.hi;
        observe(i, nodes);
    }
    // Pad only after all parent bounds are exact, just as in build().
    for n in nodes {
        n.pad();
    }
    Ok(())
}

pub(super) fn refit(
    nodes: &mut [Node],
    cancel: &AtomicBool,
    triangle: impl Fn(usize) -> [Vec3; 3],
) -> Result<(), String> {
    refit_all(nodes, cancel, triangle, |_, _| {})
}
