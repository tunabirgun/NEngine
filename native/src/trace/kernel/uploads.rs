//! Amortize the staging allocation of each write without copying a sparse
//! edit's entire buffer. Offsets stay in records until the final byte slice.
use super::{bvh, wgpu};
use bytemuck::Pod;
use std::ops::Range;

const GAP_BYTES: usize = 8 * 1024;
const MAX_WRITES: usize = 64;

pub(super) fn nodes(
    data: &[bvh::Node],
    indices: &[u32],
    reordered: bool,
    write: impl FnMut(u64, &[u8]),
) {
    // Repartitioning can give every node a new meaning, even when the live
    // count stays constant. An empty change list requests a complete upload.
    let dirty = if reordered { &[][..] } else { indices };
    let spans = dirty.iter().map(|&i| {
        let i = i as usize;
        i..i.saturating_add(1)
    });
    ranges(data, spans, write);
}

pub(super) fn ranges<T: Pod>(
    data: &[T],
    changes: impl ExactSizeIterator<Item = Range<usize>>,
    mut write: impl FnMut(u64, &[u8]),
) {
    const {
        assert!(size_of::<T>() > 0);
        assert!(size_of::<T>().is_multiple_of(wgpu::COPY_BUFFER_ALIGNMENT as usize));
    }
    if data.is_empty() {
        return;
    }
    let bytes = bytemuck::cast_slice(data);
    let full_at = data.len() - data.len() / 4;
    if changes.len() == 0 || changes.len() >= full_at {
        return write(0, bytes);
    }
    // Stage only the plan. A late fallback must not issue redundant writes.
    let mut spans = [const { 0..0 }; MAX_WRITES];
    let mut used = 0;
    let mut records = 0;
    for span in changes {
        if span.is_empty() || span.end > data.len() {
            return write(0, bytes);
        }
        if let Some(last) = spans[..used].last_mut() {
            if span.start < last.start {
                return write(0, bytes);
            }
            if span.start.saturating_sub(last.end) <= GAP_BYTES / size_of::<T>() {
                records += span.end.saturating_sub(last.end);
                last.end = last.end.max(span.end);
                continue;
            }
        }
        if used == MAX_WRITES {
            return write(0, bytes);
        }
        records += span.len();
        spans[used] = span;
        used += 1;
    }
    if records >= full_at {
        return write(0, bytes);
    }
    for span in &spans[..used] {
        let offset = span.start * size_of::<T>();
        let end = span.end * size_of::<T>();
        write(offset as u64, &bytes[offset..end]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trace::geometry::Vertex;
    use bytemuck::Zeroable;

    fn planned(
        len: usize,
        changes: impl ExactSizeIterator<Item = Range<usize>>,
    ) -> Vec<Range<usize>> {
        let data: Vec<u32> = (0..len as u32).collect();
        let mut writes = Vec::new();
        ranges(&data, changes, |offset, bytes| {
            assert!(offset.is_multiple_of(wgpu::COPY_BUFFER_ALIGNMENT));
            assert!(
                bytes
                    .len()
                    .is_multiple_of(wgpu::COPY_BUFFER_ALIGNMENT as usize)
            );
            let start = offset as usize / size_of::<u32>();
            let end = start + bytes.len() / size_of::<u32>();
            assert_eq!(bytes, bytemuck::cast_slice::<_, u8>(&data[start..end]));
            writes.push(start..end);
        });
        writes
    }

    #[test]
    fn merges_overlaps_and_small_gaps_in_bytes() {
        let gap = GAP_BYTES / 4;
        let b = 17 + gap;
        let c = b + 9 + gap + 1;
        let spans = [1..12, 3..6, 8..17, b..b + 7, b + 7..b + 9, c..c + 4];
        assert_eq!(planned(12_000, spans.into_iter()), [1..b + 9, c..c + 4]);
        let vertices = vec![Vertex::zeroed(); 2048];
        let stride = size_of::<Vertex>();
        let mut writes = Vec::new();
        ranges(
            &vertices,
            [3..5, 7..11, 2047..2048].into_iter(),
            |offset, bytes| {
                writes.push((offset as usize, bytes.len()));
            },
        );
        assert_eq!(writes, [(3 * stride, 8 * stride), (2047 * stride, stride)]);
    }

    #[test]
    fn sparse_node_updates_and_repartitioning() {
        let data = vec![bvh::Node::zeroed(); 2048];
        let plan = |indices: &[u32], reordered| {
            let mut writes = Vec::new();
            nodes(&data, indices, reordered, |offset, bytes| {
                writes.push((offset as usize, bytes.len()));
            });
            writes
        };
        let n = size_of::<bvh::Node>();
        let full = [(0, n * data.len())];
        assert_eq!(
            plan(&[0, 1, 257, 2047], false),
            [(0, 258 * n), (2047 * n, n)]
        );
        assert_eq!(plan(&[0, 1, 257, 2047], true), full);
        assert_eq!(plan(&[], false), full);
        assert_eq!(plan(&[0, u32::MAX], false), full);
        assert_eq!(plan(&(0..2048).collect::<Vec<_>>(), false), full);
    }

    #[test]
    fn fragmented_dense_and_invalid_edits_issue_one_complete_write() {
        let step = GAP_BYTES / 4 + 2;
        let len = (MAX_WRITES + 1) * step;
        let separated = |i: usize| i * step..i * step + 1;
        assert_eq!(
            planned(len, (0..MAX_WRITES).map(separated)).len(),
            MAX_WRITES
        );
        let full = std::iter::once(0..len).collect::<Vec<_>>();
        assert_eq!(planned(len, (0..MAX_WRITES + 1).map(separated)), full);
        assert_eq!(planned(len, std::iter::once(len / 4..len)), full);
        assert_eq!(planned(len, [2..3, 7..usize::MAX].into_iter()), full);
        assert_eq!(planned(len, [7..9, 3..4].into_iter()), full);
        assert_eq!(planned(len, std::iter::once(len..len)), full);
        assert!(planned(0, std::iter::empty()).is_empty());
    }
}
