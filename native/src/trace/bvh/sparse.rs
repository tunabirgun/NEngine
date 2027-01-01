//! Reuse an unchanged BVH partition across successive poses. Only leaves
//! containing moving triangles and their ancestors need new bounds.
use super::{AtomicBool, Bounds, Node, Ordering, Vec3, refit_all};

#[derive(Debug)]
pub(in crate::trace) struct Sparse {
    // Ascending for merging adjacent GPU upload ranges.
    changed: Vec<u32>,
    // In parent visit order. A static child on the boundary of the moving
    // subtree must contribute its exact bounds, never its padded GPU slab.
    fixed: Vec<(u32, Bounds)>,
}

impl Sparse {
    pub(in crate::trace) fn build(
        nodes: &mut [Node],
        cancel: &AtomicBool,
        triangle: impl Fn(usize) -> [Vec3; 3],
        moving: impl Fn(usize) -> bool,
    ) -> Result<Self, String> {
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let mut affected = vec![false; nodes.len()];
        let mut changed = Vec::new();
        let mut fixed = Vec::new();
        refit_all(nodes, cancel, triangle, |i, nodes| {
            let node = nodes[i];
            let first = node.first as usize;
            let active = if node.count == 0 {
                let left = affected[first];
                let right = affected[first + 1];
                if left != right {
                    let sibling = first + usize::from(left);
                    fixed.push((sibling as u32, nodes[sibling].bounds()));
                }
                left || right
            } else {
                (first..first + node.count as usize).any(&moving)
            };
            if active {
                affected[i] = true;
                changed.push(i as u32);
            }
        })?;
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        changed.reverse();
        Ok(Self { changed, fixed })
    }

    pub(in crate::trace) fn changed(&self) -> &[u32] {
        &self.changed
    }

    /// Discard this plan after a repartition or a change in the moving set.
    /// A cancelled pass may have left nodes unpadded and must not be uploaded.
    pub(in crate::trace) fn update(
        &self,
        nodes: &mut [Node],
        cancel: &AtomicBool,
        triangle: impl Fn(usize) -> [Vec3; 3],
    ) -> Result<(), String> {
        let mut fixed = self.fixed.as_slice();
        for (step, &id) in self.changed.iter().rev().enumerate() {
            if step.is_multiple_of(4096) && cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let i = id as usize;
            // Each child has exactly one parent, so a cursor suffices.
            // Read left before right even when only the right side moved.
            let bounds = nodes[i].fit(&triangle, |child| {
                if let Some((&(sibling, exact), tail)) = fixed.split_first()
                    && child == sibling
                {
                    fixed = tail;
                    return exact;
                }
                nodes[child as usize].bounds()
            });
            nodes[i].lo = bounds.lo;
            nodes[i].hi = bounds.hi;
        }
        debug_assert!(fixed.is_empty());
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        for &id in &self.changed {
            nodes[id as usize].pad();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trace::bvh::{build, refit};
    use glam::vec3;
    use std::cell::Cell;

    fn same_nodes(a: &[Node], b: &[Node]) {
        assert_eq!(
            bytemuck::cast_slice::<_, u8>(a),
            bytemuck::cast_slice::<_, u8>(b)
        );
    }

    #[test]
    fn mixed_leaf_and_both_static_sibling_directions_match_dense() {
        let stop = AtomicBool::new(false);
        // The moving slots 1 and 6 are respectively in the left leaf of
        // one pair and right leaf of the other. Slot 0 shares a moving leaf.
        let mut nodes: Vec<_> = [(1, 0), (3, 0), (5, 0), (0, 2), (2, 1), (3, 3), (6, 1)]
            .into_iter()
            .map(|(first, count)| Bounds::EMPTY.node(first, count))
            .collect();
        let mut dense = nodes.clone();
        let mut tris = std::array::from_fn::<_, 7, _>(|i| {
            let x = i as f32;
            [
                vec3(x, -0., 0.),
                vec3(x + 0.5, 0., -0.),
                vec3(x - 0.25, 0., 0.),
            ]
        });
        tris[2][0].y = 1024.;
        tris[5][2].z = -4096.;
        let plan = Sparse::build(&mut nodes, &stop, |i| tris[i], |i| i == 1 || i == 6).unwrap();
        refit(&mut dense, &stop, |i| tris[i]).unwrap();
        same_nodes(&nodes, &dense);
        assert_eq!(plan.changed(), &[0, 1, 2, 3, 6]);
        assert_eq!(plan.fixed.len(), 2);
        for x in [0., -1., 0.25, 2e5, -0., f32::MAX, 2.] {
            tris[1] = [vec3(x, -0., 0.); 3];
            tris[6] = [vec3(-x, 0., -0.); 3];
            let read = Cell::new([0; 7]);
            plan.update(&mut nodes, &stop, |i| {
                let mut counts = read.get();
                counts[i] += 1;
                read.set(counts);
                tris[i]
            })
            .unwrap();
            assert_eq!(read.get(), [1, 1, 0, 0, 0, 0, 1]);
            refit(&mut dense, &stop, |i| tris[i]).unwrap();
            same_nodes(&nodes, &dense);
        }
    }

    #[test]
    fn reordered_tree_matches_across_static_sparse_and_dense_plans() {
        let stop = AtomicBool::new(false);
        let triangles: Vec<_> = (0..997)
            .map(|i| {
                let a = vec3((i * 11 % 29) as f32, (i % 31) as f32, (i % 7) as f32);
                [a, a + Vec3::X, a + Vec3::Y]
            })
            .collect();
        let (mut nodes, order) = build(&triangles).unwrap();
        let mut dense = nodes.clone();
        for count in [0, 1, 23, 400, 997] {
            let moving = |i: usize| order[i] < count;
            let pose = |i: usize, t: f32| {
                let d = if moving(i) { t } else { 0. };
                triangles[order[i] as usize].map(|p| p + vec3(d, -d, d * 0.75))
            };
            let plan = Sparse::build(&mut nodes, &stop, |i| pose(i, 1.), moving).unwrap();
            refit(&mut dense, &stop, |i| pose(i, 1.)).unwrap();
            same_nodes(&nodes, &dense);
            assert!(plan.changed().windows(2).all(|p| p[0] < p[1]));
            if count == 0 {
                assert!(plan.changed().is_empty());
            } else {
                assert_eq!(plan.changed()[0], 0);
            }
            if count == 997 {
                assert_eq!(plan.changed().len(), nodes.len());
                assert!(plan.fixed.is_empty());
            }
            for t in [-72., 0.125, 0.] {
                plan.update(&mut nodes, &stop, |i| pose(i, t)).unwrap();
                refit(&mut dense, &stop, |i| pose(i, t)).unwrap();
                same_nodes(&nodes, &dense);
            }
        }
    }

    #[test]
    fn empty_and_cancelled_refits() {
        let stop = AtomicBool::new(false);
        let empty = Sparse::build(&mut [], &stop, |_| unreachable!(), |_| false).unwrap();
        empty.update(&mut [], &stop, |_| unreachable!()).unwrap();
        let triangle = |_| [Vec3::ZERO; 3];
        let (mut nodes, _) = build(&[triangle(0)]).unwrap();
        let plan = Sparse::build(&mut nodes, &stop, triangle, |_| true).unwrap();
        stop.store(true, Ordering::Relaxed);
        assert_eq!(
            Sparse::build(&mut nodes, &stop, |_| unreachable!(), |_| true).unwrap_err(),
            "Cancelled"
        );
        assert_eq!(
            plan.update(&mut nodes, &stop, |_| unreachable!())
                .unwrap_err(),
            "Cancelled"
        );
        stop.store(false, Ordering::Relaxed);
        let cancel_during = |i| {
            stop.store(true, Ordering::Relaxed);
            triangle(i)
        };
        assert_eq!(
            plan.update(&mut nodes, &stop, cancel_during).unwrap_err(),
            "Cancelled"
        );
        stop.store(false, Ordering::Relaxed);
        assert_eq!(
            Sparse::build(&mut nodes, &stop, cancel_during, |_| true).unwrap_err(),
            "Cancelled"
        );
    }
}
