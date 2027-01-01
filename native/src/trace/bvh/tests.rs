use super::*;
use glam::vec3;
use std::mem::{offset_of, size_of};

type Triangle = [Vec3; 3];

fn triangle(p: Vec3) -> Triangle {
    [p, p + Vec3::X, p + Vec3::Y]
}

#[test]
fn wgsl_stride_and_lane_offsets_match() {
    assert_eq!(size_of::<Node>(), 32);
    assert_eq!(offset_of!(Node, lo), 0);
    assert_eq!(offset_of!(Node, first), 12);
    assert_eq!(offset_of!(Node, hi), 16);
    assert_eq!(offset_of!(Node, count), 28);
}

#[test]
fn empty_and_invalid_inputs() {
    let (nodes, order) = build(&[]).unwrap();
    assert!(nodes.is_empty() && order.is_empty());
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        for i in 0..3 {
            let mut t = triangle(Vec3::ZERO);
            t[i].y = bad;
            assert!(build(&[t]).is_err());
        }
    }
}

// Check the uploaded representation, independently of the builder's ranges.
fn check(tris: &[Triangle], nodes: &[Node], order: &[u32]) -> usize {
    let mut pending = vec![(0, 1)];
    let mut visited = vec![false; nodes.len()];
    let mut seen = vec![false; tris.len()];
    let mut positions = vec![false; order.len()];
    let mut depth = 0;
    assert_eq!(order.len(), tris.len());
    while let Some((i, level)) = pending.pop() {
        assert!(!std::mem::replace(&mut visited[i], true));
        depth = depth.max(level);
        let node = nodes[i];
        assert!(node.lo.is_finite() && node.hi.is_finite());
        assert!(node.lo.cmplt(node.hi).all());
        let first = node.first as usize;
        if node.count == 0 {
            assert!(first > i);
            for child in [first, first + 1] {
                assert!(node.lo.cmple(nodes[child].lo).all());
                assert!(node.hi.cmpge(nodes[child].hi).all());
                pending.push((child, level + 1));
            }
        } else {
            assert!(node.count <= 4);
            for slot in first..first + node.count as usize {
                assert!(!std::mem::replace(&mut positions[slot], true));
                let id = order[slot] as usize;
                assert!(!std::mem::replace(&mut seen[id], true));
                for p in tris[id] {
                    assert!(node.lo.cmple(p).all() && node.hi.cmpge(p).all());
                }
            }
        }
    }
    assert!(!visited.contains(&false) && !seen.contains(&false) && !positions.contains(&false));
    assert!(depth <= 40);
    depth
}

#[test]
fn sah_isolates_the_distant_cluster_and_repeats_bit_for_bit() {
    let mut tris: Vec<_> = (0..31)
        .map(|i| triangle(vec3(i as f32 * 0.03, 0., 1.)))
        .collect();
    tris.insert(7, triangle(vec3(300., 0., 1.)));
    let (nodes, order) = build(&tris).unwrap();
    check(&tris, &nodes, &order);
    let root = nodes[0];
    assert_eq!((root.first, root.count), (1, 0));
    assert!(nodes[1].hi.x < 2.);
    assert_eq!(nodes[2].count, 1);
    assert_eq!(order[nodes[2].first as usize], 7);
    let (other, remap) = build(&tris).unwrap();
    assert_eq!(remap, order);
    assert_eq!(
        bytemuck::cast_slice::<_, u8>(&nodes),
        bytemuck::cast_slice::<_, u8>(&other)
    );
}

#[test]
fn skewed_scales_and_degenerate_extremes_fit_the_stack() {
    let mut tris: Vec<_> = (-123..=123)
        .map(|i| {
            let p = Vec3::X * 2_f32.powi(i);
            [p, p + Vec3::Y, p]
        })
        .collect();
    tris.push([Vec3::splat(f32::MAX); 3]);
    tris.push([Vec3::splat(f32::MIN); 3]);
    let (nodes, order) = build(&tris).unwrap();
    assert!(check(&tris, &nodes, &order) > 20);
    let tiny = [Vec3::splat(f32::from_bits(1)); 3];
    let (nodes, order) = build(&[tiny]).unwrap();
    check(&[tiny], &nodes, &order);
    assert!(nodes[0].lo.cmplt(tiny[0]).all() && nodes[0].hi.cmpgt(tiny[0]).all());
}

#[test]
fn coincident_faces_at_the_exact_limit_and_one_over() {
    let tris = vec![[Vec3::ZERO; 3]; 512_001];
    assert!(build(&tris).is_err());
    let valid = &tris[..512_000];
    let (nodes, order) = build(valid).unwrap();
    assert_eq!(check(valid, &nodes, &order), 18);
    assert!(order.iter().copied().eq(0..512_000));
}

#[derive(Clone, Copy)]
struct Ray {
    origin: Vec3,
    dir: Vec3,
}

impl Ray {
    fn triangle(self, [a, b, c]: Triangle) -> Option<f32> {
        let ab = b - a;
        let ac = c - a;
        let p = self.dir.cross(ac);
        let det = ab.dot(p);
        if det.abs() < 1e-10 {
            return None;
        }
        let delta = self.origin - a;
        let u = delta.dot(p) / det;
        let q = delta.cross(ab);
        let v = self.dir.dot(q) / det;
        let t = ac.dot(q) / det;
        (u >= 0. && v >= 0. && u + v <= 1. && t > 1e-5).then_some(t)
    }

    fn intersects(self, node: Node, mut end: f32) -> bool {
        let mut start = 0_f32;
        for axis in 0..3 {
            let a = node.lo[axis] - self.origin[axis];
            let b = node.hi[axis] - self.origin[axis];
            let d = self.dir[axis];
            if d == 0. {
                if a > 0. || b < 0. {
                    return false;
                }
            } else {
                start = start.max((a / d).min(b / d));
                end = end.min((a / d).max(b / d));
            }
        }
        start <= end
    }

    // Traverse exactly the GPU upload representation, including reordered
    // triangle slots, consecutive children and the fixed-size pending stack.
    fn trace(self, nodes: &[Node], packed: &[Triangle], limit: f32) -> (f32, usize) {
        let mut stack = [0; 48];
        let mut size = 1;
        let mut closest = limit;
        let mut tested = 0;
        while size != 0 {
            size -= 1;
            let node = nodes[stack[size]];
            if !self.intersects(node, closest) {
                continue;
            }
            let first = node.first as usize;
            if node.count == 0 {
                stack[size] = first + 1;
                stack[size + 1] = first;
                size += 2;
            } else {
                for &t in &packed[first..first + node.count as usize] {
                    tested += 1;
                    if let Some(hit) = self.triangle(t) {
                        closest = closest.min(hit);
                    }
                }
            }
        }
        (closest, tested)
    }
}

#[test]
fn accelerated_hits_match_full_scan_on_transformed_meshes() {
    use crate::mesh::Mesh;
    let mut tris = vec![[Vec3::ZERO; 3]];
    for (mesh, pos, scale) in [
        (Mesh::cube(), Vec3::ZERO, Vec3::ONE),
        (Mesh::sphere(), vec3(-1.5, 0.2, 1.4), vec3(1., 1.3, 0.7)),
        (Mesh::torus(), vec3(1.4, -0.5, 1.7), vec3(0.8, 1., 1.6)),
    ] {
        tris.extend(
            mesh.triangles
                .iter()
                .map(|t| t.map(|i| mesh.positions[i as usize] * scale + pos)),
        );
    }
    let (nodes, order) = build(&tris).unwrap();
    check(&tris, &nodes, &order);
    let packed: Vec<_> = order.iter().map(|&i| tris[i as usize]).collect();
    let mut rays = Vec::new();
    for x in -9..=9 {
        for y in -5..=5 {
            let p = vec3(x as f32 * 0.33, y as f32 * 0.29, 0.);
            let eye = vec3(0., 0., 6.);
            rays.push(Ray {
                origin: eye,
                dir: (p - eye).normalize(),
            });
        }
    }
    for dir in [Vec3::X, Vec3::NEG_Y, Vec3::Z, Vec3::NEG_Z] {
        for origin in [
            Vec3::ZERO,
            Vec3::ONE,
            Vec3::X + Vec3::Z * 3.,
            Vec3::splat(4.),
        ] {
            rays.push(Ray { origin, dir });
        }
    }
    let mut tested = 0;
    let mut hits = 0;
    for (i, ray) in rays.iter().enumerate() {
        let limit = if i % 7 == 0 { 4. } else { f32::INFINITY };
        let expected = tris
            .iter()
            .filter_map(|&t| ray.triangle(t))
            .fold(limit, f32::min);
        let (actual, n) = ray.trace(&nodes, &packed, limit);
        assert_eq!(actual, expected, "ray {i}");
        tested += n;
        hits += usize::from(expected < limit);
    }
    assert!(hits > 20 && hits < rays.len());
    assert!(tested < tris.len() * rays.len() / 10);
}
