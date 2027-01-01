use crate::mesh::Mesh;
use earcut::Earcut;
use glam::{DVec2, Vec2};
use std::collections::HashSet;

// Bound the intersection checks even for an adversarial font.
const MAX_POINTS: usize = 4096;
const MAX_CONTOURS: usize = 128;

struct Ring {
    points: Vec<DVec2>,
    area2: f64,
    parent: Option<usize>,
    hole: bool,
}

fn edges(points: &[DVec2]) -> impl Iterator<Item = (DVec2, DVec2)> + '_ {
    points
        .iter()
        .copied()
        .zip(points.iter().copied().cycle().skip(1))
}

fn clean(contour: &[Vec2]) -> Result<Ring, String> {
    if contour.iter().any(|p| !p.is_finite()) {
        return Err("Glyph coordinates must be finite".into());
    }
    let mut closed: Vec<_> = contour.iter().map(|p| p.as_dvec2()).collect();
    closed.dedup();
    if closed.first() == closed.last() {
        closed.pop();
    }
    let n = closed.len();
    let mut points = Vec::with_capacity(n);
    for (i, &p) in closed.iter().enumerate() {
        let incoming = p - closed[(i + n - 1) % n];
        let outgoing = closed[(i + 1) % n] - p;
        if incoming.perp_dot(outgoing) != 0. {
            points.push(p);
        } else if incoming.dot(outgoing) <= 0. {
            return Err("Glyph contour doubles back on itself".into());
        }
    }
    let area2: f64 = edges(&points).map(|(a, b)| a.perp_dot(b)).sum();
    if points.len() < 3 || area2 == 0. {
        return Err("Glyph contour has no enclosed area".into());
    }
    Ok(Ring {
        points,
        area2,
        parent: None,
        hole: false,
    })
}

fn check_intersections(rings: &[Ring]) -> Result<(), String> {
    let mut segments = Vec::new();
    for ring in rings {
        let start = segments.len();
        for (i, (a, b)) in edges(&ring.points).enumerate() {
            segments.push((a, b, start + i, start + (i + 1) % ring.points.len()));
        }
    }
    segments.sort_unstable_by(|(a, b, ..), (c, d, ..)| a.x.min(b.x).total_cmp(&c.x.min(d.x)));
    let straddles = |a: DVec2, b: DVec2, c: DVec2, d: DVec2| {
        let u = (b - a).perp_dot(c - a);
        let v = (b - a).perp_dot(d - a);
        u.min(v) <= 0. && u.max(v) >= 0.
    };
    for (i, &(a, b, u, v)) in segments.iter().enumerate() {
        for &(c, d, x, y) in &segments[i + 1..] {
            if c.x.min(d.x) > a.x.max(b.x) {
                break;
            }
            if v == x || y == u || a.y.max(b.y) < c.y.min(d.y) || c.y.max(d.y) < a.y.min(b.y) {
                continue;
            }
            if straddles(a, b, c, d) && straddles(c, d, a, b) {
                return Err("Glyph contours must not cross or touch".into());
            }
        }
    }
    Ok(())
}

fn contains(ring: &Ring, p: DVec2) -> bool {
    let mut inside = false;
    for (a, b) in edges(&ring.points) {
        if (a.y > p.y) != (b.y > p.y) && ((b - a).perp_dot(p - a) > 0.) == (b.y > a.y) {
            inside = !inside;
        }
    }
    inside
}

pub(super) fn extrude(contours: &[Vec<Vec2>], depth: f32) -> Result<Mesh, String> {
    if !depth.is_finite() || depth * 0.5 <= 0. {
        return Err("Glyph depth must be finite and positive".into());
    }
    if contours.is_empty() {
        return Err("Glyph has no outline".into());
    }
    if contours.len() > MAX_CONTOURS || contours.iter().map(Vec::len).sum::<usize>() > MAX_POINTS {
        return Err(format!(
            "Glyph exceeds {MAX_CONTOURS} contours or {MAX_POINTS} points"
        ));
    }
    let mut rings = contours
        .iter()
        .map(|c| clean(c))
        .collect::<Result<Vec<_>, _>>()?;
    check_intersections(&rings)?;

    // After excluding contacts, one vertex suffices for containment. Descending
    // area puts parents before children, even for islands inside counters.
    rings.sort_by(|a, b| b.area2.abs().total_cmp(&a.area2.abs()));
    for i in 0..rings.len() {
        let (larger, rest) = rings.split_at_mut(i);
        let ring = &mut rest[0];
        ring.parent = larger.iter().rposition(|r| contains(r, ring.points[0]));
        ring.hole = ring.parent.is_some_and(|j| !larger[j].hole);
        // Keep the solid to the left of every directed boundary.
        if (ring.area2 > 0.) == ring.hole {
            ring.points.reverse();
        }
    }

    let mut mesh = Mesh::default();
    let mut earcut = Earcut::new();
    for (i, outer) in rings.iter().enumerate().filter(|(_, r)| !r.hole) {
        let mut points = outer.points.clone();
        let mut holes = Vec::new();
        for child in rings.iter().filter(|r| r.parent == Some(i)) {
            holes.push(points.len() as u32);
            points.extend_from_slice(&child.points);
        }
        let n = points.len() as u32;
        let mut boundary = Vec::with_capacity(points.len());
        let mut start = 0;
        for end in holes.iter().copied().chain([n]) {
            for a in start..end {
                boundary.push((a, if a + 1 == end { start } else { a + 1 }));
            }
            start = end;
        }
        let cap = triangulate(&mut earcut, &points, &holes, &boundary)?;
        let base = mesh.positions.len() as u32;
        for z in [depth * 0.5, -depth * 0.5] {
            mesh.positions
                .extend(points.iter().map(|p| p.as_vec2().extend(z)));
        }
        for [a, b, c] in cap {
            let [a, b, c] = [a, b, c].map(|i| i + base);
            mesh.triangles.extend([[a, b, c], [a + n, c + n, b + n]]);
        }
        for (a, b) in boundary {
            let (a, b) = (a + base, b + base);
            mesh.triangles.extend([[a + n, b + n, b], [a + n, b, a]]);
        }
    }
    mesh.validate()?;
    Ok(mesh)
}

fn triangulate(
    earcut: &mut Earcut<f64>,
    points: &[DVec2],
    holes: &[u32],
    boundary: &[(u32, u32)],
) -> Result<Vec<[u32; 3]>, String> {
    // Allow for rounding at offsets as large as a 256-character line with
    // one em of tracking. Compare the minimum altitude in em units.
    const MIN_ALTITUDE: f64 = 512. * f32::EPSILON as f64;
    let mut indices = Vec::new();
    // Earcut can collapse a collinear boundary vertex on a bridge between
    // holes. Retry with another bridge direction, keeping all mesh positions.
    for axis in [DVec2::X, DVec2::Y, DVec2::new(2., 1.)] {
        earcut.earcut(
            points.iter().map(|&p| [axis.dot(p), axis.perp_dot(p)]),
            holes,
            &mut indices,
        );
        if indices.len() != 3 * (points.len() + 2 * holes.len() - 2) {
            continue;
        }
        // Include the side-wall edges as seen from the front. Every directed
        // edge must have exactly one opposite edge, including across bridges.
        let mut seen: HashSet<_> = boundary.iter().map(|&(a, b)| (b, a)).collect();
        let mut cap = Vec::with_capacity(indices.len() / 3);
        let mut sliver = false;
        for &[a, b, c] in indices.as_chunks::<3>().0 {
            let [p, q, r] = [a, b, c].map(|i| points[i as usize]);
            let area2 = (q - p).perp_dot(r - p);
            if area2 <= 0. || !seen.insert((a, b)) || !seen.insert((b, c)) || !seen.insert((c, a)) {
                break;
            }
            let longest2 = p
                .distance_squared(q)
                .max(q.distance_squared(r))
                .max(r.distance_squared(p));
            sliver |= area2 * area2 <= longest2 * MIN_ALTITUDE * MIN_ALTITUDE;
            cap.push([a, b, c]);
        }
        if cap.len() * 3 == indices.len() && seen.iter().all(|&(a, b)| seen.contains(&(b, a))) {
            // Near-collinear curve samples can form valid f64 ears that collapse
            // when the f32 mesh is centered or scaled. Flip interior diagonals
            // only on affected caps, keeping all boundary vertices and edges.
            if sliver {
                let xy: Vec<_> = points.iter().map(|p| p.to_array()).collect();
                earcut::refine(cap.as_flattened_mut(), &xy);
            }
            if cap.iter().all(|tri| {
                let [a, b, c] = tri.map(|i| points[i as usize].as_vec2());
                (b - a).perp_dot(c - a) > 0.
            }) {
                return Ok(cap);
            }
        }
    }
    Err("Cannot triangulate this glyph with watertight boundaries".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::vec2;
    use std::collections::HashMap;

    #[test]
    fn flips_a_collapsing_diagonal_without_simplifying_the_outline() {
        let e = f32::EPSILON;
        let q = vec2(0.25 + e / 4., 0.25);
        let r = vec2(0.5 + e, 0.5 + e / 2.);
        assert!(q.as_dvec2().perp_dot(r.as_dvec2()) > 0.);
        assert_eq!(q.perp_dot(r), 0.);
        let outline = vec![r, Vec2::Y, Vec2::ZERO, q];
        let mesh = extrude(std::slice::from_ref(&outline), 1.).unwrap();
        assert_eq!(mesh.positions.len(), 8);
        for (p, expected) in mesh.positions.iter().zip(outline) {
            assert_eq!(p.truncate(), expected);
        }
        assert!((checked_volume(&mesh) - 0.25).abs() < 1e-5);
    }

    #[test]
    fn printable_ascii_stays_valid_in_mixed_titles() {
        use crate::lettering::{Align, Font, Title};
        let ascii = ('!'..='~').collect::<String>();
        for font in [Font::Ubuntu, Font::Hack] {
            for (text, align, size) in [
                ("k", Align::Center, 1.),
                ("Kickback K8\nQ.25!", Align::Center, 0.05),
                (&ascii, Align::Left, 100.),
                (&ascii, Align::Right, 0.05),
                (&ascii, Align::Center, 1.),
            ] {
                let title = Title {
                    text: text.into(),
                    font,
                    align,
                    size,
                    ..Default::default()
                };
                let geometry = title
                    .build()
                    .unwrap_or_else(|reason| panic!("{font:?} {align:?} {size} {reason}"));
                assert!(checked_volume(&geometry.mesh) > 0.);
            }
        }
    }

    fn rect(x: f32, y: f32, w: f32, h: f32) -> Vec<Vec2> {
        vec![
            vec2(x, y),
            vec2(x + w, y),
            vec2(x + w, y + h),
            vec2(x, y + h),
        ]
    }

    fn checked_volume(mesh: &Mesh) -> f32 {
        let mut counts = HashMap::new();
        let mut six_volume = 0.;
        for &[a, b, c] in &mesh.triangles {
            for (i, j) in [(a, b), (b, c), (c, a)] {
                let entry = counts.entry((i.min(j), i.max(j))).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += if i < j { 1 } else { -1 };
            }
            let [p, q, r] = [a, b, c].map(|i| mesh.positions[i as usize]);
            let normal = (q - p).cross(r - p);
            if p.z == q.z && q.z == r.z {
                assert!(normal.z * p.z > 0.);
            } else {
                assert_eq!(normal.z, 0.);
            }
            six_volume += p.dot(q.cross(r));
        }
        assert!(counts.values().all(|&count| count == (2, 0)));
        six_volume / 6.
    }

    #[test]
    fn two_counters_are_open_and_welded_in_either_orientation() {
        let mut outlines = [
            rect(1., 1., 2., 1.),
            rect(0., 0., 4., 6.),
            rect(1., 3., 2., 2.),
        ];
        outlines[0].reverse();
        for _ in 0..4 {
            let mesh = extrude(&outlines, 0.5).unwrap();
            assert_eq!(mesh.positions.len(), 24);
            assert_eq!(mesh.triangles.len(), 52);
            assert!((checked_volume(&mesh) - 18. * 0.5).abs() < 1e-5);
            for ring in &mut outlines {
                ring.reverse();
                for p in ring {
                    *p = p.perp();
                }
            }
        }
    }

    #[test]
    fn detached_dot_and_island_inside_a_counter_are_solid() {
        let outlines = [
            rect(0., 7., 1., 1.),
            rect(2., 2., 1., 1.),
            rect(1., 1., 3., 3.),
            rect(0., 0., 5., 5.),
        ];
        let mesh = extrude(&outlines, 0.25).unwrap();
        assert_eq!(mesh.positions.len(), 32);
        assert!((checked_volume(&mesh) - 18. * 0.25).abs() < 1e-5);
    }

    #[test]
    fn removes_closure_duplicates_and_straight_runs_across_the_seam() {
        let outline = vec![
            Vec2::X,
            Vec2::X * 2.,
            vec2(2., 1.),
            Vec2::Y,
            Vec2::Y,
            Vec2::ZERO,
            Vec2::X,
        ];
        let mesh = extrude(&[outline], 1.).unwrap();
        assert_eq!(mesh.positions.len(), 8);
        assert!((checked_volume(&mesh) - 2.).abs() < 1e-5);
    }

    #[test]
    fn rejects_degenerate_overlapping_or_excessive_input() {
        let square = rect(0., 0., 2., 2.);
        for depth in [0., -1., f32::INFINITY, f32::NAN] {
            assert!(extrude(std::slice::from_ref(&square), depth).is_err());
        }
        for contours in [
            vec![],
            vec![vec![]],
            vec![vec![Vec2::ZERO, Vec2::X, Vec2::NAN]],
            vec![vec![Vec2::ZERO, Vec2::X * 2., Vec2::X, Vec2::Y]],
            vec![vec![Vec2::ZERO, vec2(3., 2.), Vec2::Y, Vec2::X]],
            vec![square.clone(), rect(2., 2., 1., 1.)],
            vec![square.clone(), rect(1., 1., 2., 2.)],
            vec![square, rect(0., 0.5, 1., 1.)],
            vec![vec![Vec2::ZERO; MAX_POINTS + 1]],
        ] {
            assert!(extrude(&contours, 1.).is_err());
        }
    }
}
