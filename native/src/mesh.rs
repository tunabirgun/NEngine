use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, hash_map::Entry};
use std::f32::consts::{FRAC_PI_4, PI, TAU};

pub const MAX_VERTICES: usize = 1_000_000;
pub const MAX_TRIANGLES: usize = 2_000_000;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Mesh {
    pub positions: Vec<Vec3>,
    pub triangles: Vec<[u32; 3]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Brush {
    Draw,
    Clay,
    Crease,
    Scrape,
    Smooth,
    Inflate,
    Flatten,
    Grab,
    Pinch,
    Mask,
}

impl Mesh {
    fn quad(&mut self, a: u32, b: u32, c: u32, d: u32) {
        self.triangles.extend([[a, b, c], [a, c, d]]);
    }

    pub fn plane() -> Self {
        let mut mesh = Self {
            positions: vec![
                Vec3::new(-1., 0., -1.),
                Vec3::new(1., 0., -1.),
                Vec3::new(1., 0., 1.),
                Vec3::new(-1., 0., 1.),
            ],
            ..Self::default()
        };
        mesh.quad(0, 3, 2, 1);
        mesh
    }

    pub fn cube() -> Self {
        let mut mesh = Self::default();
        for y in [-1., 1.] {
            mesh.positions
                .extend(Self::plane().positions.into_iter().map(|p| p + Vec3::Y * y));
        }
        mesh.quad(0, 1, 2, 3);
        mesh.quad(4, 7, 6, 5);
        for i in 0..4 {
            let j = (i + 1) % 4;
            mesh.quad(i, i + 4, j + 4, j);
        }
        mesh
    }

    pub fn rounded_cube() -> Self {
        // Weld the six grids before projecting onto the fillet, including the corners.
        const RADIUS: f32 = 0.18;
        const STEPS: usize = 8;
        const END: usize = 2 * STEPS + 3;
        let inner = Vec3::splat(1.0 - RADIUS);
        let coordinate = |i: usize| {
            let n = i.min(END - i);
            let angle = FRAC_PI_4 * (STEPS as f32 - n as f32) / STEPS as f32;
            let x = 1.0 - RADIUS + RADIUS * angle.tan();
            if i <= STEPS + 1 { -x } else { x }
        };
        let mut mesh = Self::default();
        let mut vertices = HashMap::new();
        for axis in 0..3 {
            for side in [0, END] {
                for u in 0..END {
                    for v in 0..END {
                        let [a, b, c, d] =
                            [(u, v), (u + 1, v), (u + 1, v + 1), (u, v + 1)].map(|(x, y)| {
                                let mut key = [side, x, y];
                                key.rotate_right(axis);
                                *vertices.entry(key).or_insert_with(|| {
                                    let p = Vec3::from_array(key.map(coordinate));
                                    let q = p.clamp(-inner, inner);
                                    mesh.positions.push(q + (p - q).normalize() * RADIUS);
                                    (mesh.positions.len() - 1) as u32
                                })
                            });
                        if side == 0 {
                            mesh.quad(a, d, c, b);
                        } else {
                            mesh.quad(a, b, c, d);
                        }
                    }
                }
            }
        }
        mesh
    }

    // Revolve a bottom-to-top profile around Y. Collapse poles and weld the seam.
    pub(crate) fn revolve(profile: &[(f32, f32)], segments: u32, closed: bool) -> Self {
        let mut mesh = Self::default();
        let mut rings = Vec::new();
        for &(radius, y) in profile {
            let count = if radius == 0. { 1 } else { segments };
            rings.push((mesh.positions.len() as u32, count));
            for i in 0..count {
                let (s, c) = (TAU * i as f32 / segments as f32).sin_cos();
                mesh.positions.push(Vec3::new(radius * c, y, radius * s));
            }
        }
        if closed {
            rings.push(rings[0]);
        }
        for pair in rings.windows(2) {
            let [(base, n), (top, m)] = [pair[0], pair[1]];
            for i in 0..segments {
                let a = base + i % n;
                let b = top + i % m;
                let c = top + (i + 1) % m;
                let d = base + (i + 1) % n;
                if b != c {
                    mesh.triangles.push([a, b, c]);
                }
                if a != d {
                    mesh.triangles.push([a, c, d]);
                }
            }
        }
        mesh
    }

    pub fn sphere() -> Self {
        let mut profile = vec![(0., -1.)];
        for i in 1..32 {
            let (radius, y) = (PI * i as f32 / 32.).sin_cos();
            profile.push((radius, -y));
        }
        profile.push((0., 1.));
        Self::revolve(&profile, 64, false)
    }

    pub fn cylinder() -> Self {
        Self::revolve(&[(0., -1.), (1., -1.), (1., 1.), (0., 1.)], 64, false)
    }

    pub fn cone() -> Self {
        Self::revolve(&[(0., -1.), (1., -1.), (0., 1.)], 64, false)
    }

    pub fn torus() -> Self {
        let profile: Vec<_> = (0..32)
            .map(|i| {
                let (s, c) = (TAU * i as f32 / 32.).sin_cos();
                (0.72 + 0.28 * c, 0.28 * s)
            })
            .collect();
        Self::revolve(&profile, 80, true)
    }

    pub fn icosphere() -> Self {
        let mut mesh = Self::revolve(&[(0., -1.), (2., -1.), (2., 1.), (0., 1.)], 5, false);
        let rotation = glam::Quat::from_rotation_y(-PI / 5.);
        for point in &mut mesh.positions[1..6] {
            *point = rotation * *point;
        }
        for level in 0..=4 {
            if level > 0 {
                mesh.subdivide(false);
            }
            for p in &mut mesh.positions {
                *p = p.normalize();
            }
        }
        mesh
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.positions.len() > MAX_VERTICES || self.triangles.len() > MAX_TRIANGLES {
            return Err("Mesh exceeds the vertex or triangle limit".into());
        }
        if self.triangles.is_empty() {
            return Err("Mesh has no triangles".into());
        }
        if self.positions.iter().any(|p| !p.is_finite()) {
            return Err("Vertex coordinates must be finite".into());
        }
        for &[a, b, c] in &self.triangles {
            if a.max(b).max(c) as usize >= self.positions.len() {
                return Err("Triangle references a missing vertex".into());
            }
            let [p, q, r] = [a, b, c].map(|i| self.positions[i as usize]);
            if !valid_triangle(p, q, r) {
                return Err("Triangle has zero area or exceeds the coordinate range".into());
            }
        }
        Ok(())
    }

    /// Angle weights keep normals independent of the diagonal chosen on a flat quad.
    pub fn normals(&self) -> Vec<Vec3> {
        let mut sums = vec![Vec3::ZERO; self.positions.len()];
        for &indices in &self.triangles {
            let [a, b, c] = indices.map(|i| i as usize);
            if a.max(b).max(c) >= sums.len() {
                continue;
            }
            let [p, q, r] = [a, b, c].map(|i| self.positions[i]);
            let cross = (q - p).cross(r - p);
            let length = cross.length();
            if length == 0. || !length.is_finite() {
                continue;
            }
            let n = cross / length;
            let alpha = length.atan2((q - p).dot(r - p));
            let beta = length.atan2((p - q).dot(r - q));
            sums[a] += n * alpha;
            sums[b] += n * beta;
            sums[c] += n * (PI - alpha - beta).max(0.);
        }
        for n in &mut sums {
            *n = n.normalize_or_zero();
        }
        sums
    }

    /// Subdivide once, sharing each midpoint. Smooth mode applies Loop subdivision
    /// with Warren weights and a cubic boundary rule.
    pub fn subdivide(&mut self, smooth: bool) {
        if self.triangles.len() > MAX_TRIANGLES / 4 || self.validate().is_err() {
            return;
        }
        let mut positions = self.positions.clone();
        let mut triangles = Vec::with_capacity(4 * self.triangles.len());
        let mut edges = HashMap::new();
        let mut rings = if smooth {
            vec![Ring::default(); positions.len()]
        } else {
            Vec::new()
        };
        for &[a, b, c] in &self.triangles {
            let mut mid = [0; 3];
            for (slot, (i, j, k)) in mid.iter_mut().zip([(a, b, c), (b, c, a), (c, a, b)]) {
                let key = [i.min(j), i.max(j)];
                let [p, q] = [i, j].map(|v| self.positions[v as usize]);
                *slot = match edges.entry(key) {
                    Entry::Vacant(entry) => {
                        if positions.len() >= MAX_VERTICES {
                            return;
                        }
                        let index = positions.len() as u32;
                        positions.push((p + q) * 0.5);
                        entry.insert((index, Some(k)));
                        if smooth {
                            rings[i as usize].add(q);
                            rings[j as usize].add(p);
                        }
                        index
                    }
                    Entry::Occupied(mut entry) => {
                        let (index, opposite) = entry.get_mut();
                        if smooth {
                            let Some(other) = opposite.take() else {
                                return;
                            };
                            positions[*index as usize] = (p + q) * 0.375
                                + (self.positions[k as usize] + self.positions[other as usize])
                                    * 0.125;
                        }
                        *index
                    }
                };
            }
            let [ab, bc, ca] = mid;
            triangles.extend([[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]);
        }
        if smooth {
            for ([a, b], (_, other)) in edges {
                if other.is_some() {
                    rings[a as usize].add_boundary(self.positions[b as usize]);
                    rings[b as usize].add_boundary(self.positions[a as usize]);
                }
            }
            for (vertex, ring) in positions.iter_mut().zip(rings) {
                *vertex = ring.smooth(*vertex);
            }
        }
        let refined = Self {
            positions,
            triangles,
        };
        if refined.validate().is_ok() {
            *self = refined;
        }
    }

    pub fn extrude(&mut self, face: usize, distance: f32) {
        if distance.is_finite() && distance != 0. {
            self.extend_face(face, distance, 0.);
        }
    }

    /// Move each corner a fraction of its distance to the triangle centroid.
    pub fn inset(&mut self, face: usize, amount: f32) {
        if amount > 0. && amount < 1. {
            self.extend_face(face, 0., amount);
        }
    }

    fn extend_face(&mut self, face: usize, distance: f32, inset: f32) {
        let Some(&base) = self.triangles.get(face) else {
            return;
        };
        if self.positions.len() > MAX_VERTICES - 3
            || self.triangles.len() > MAX_TRIANGLES - 6
            || self.validate().is_err()
        {
            return;
        }
        let points = base.map(|i| self.positions[i as usize]);
        let [p, q, r] = points;
        let offset = (q - p).cross(r - p).normalize() * distance;
        let center = (p + q + r) / 3.;
        let cap = points.map(|p| p.lerp(center, inset) + offset);
        if !valid_triangle(cap[0], cap[1], cap[2]) {
            return;
        }
        for i in 0..3 {
            let j = (i + 1) % 3;
            if !valid_triangle(points[i], points[j], cap[j])
                || !valid_triangle(points[i], cap[j], cap[i])
            {
                return;
            }
        }
        let index = self.positions.len() as u32;
        let top = [index, index + 1, index + 2];
        self.positions.extend(cap);
        self.triangles[face] = top;
        for i in 0..3 {
            let j = (i + 1) % 3;
            self.quad(base[i], base[j], top[j], top[i]);
        }
    }

    pub fn delete_face(&mut self, face: usize) {
        if face >= self.triangles.len() || self.triangles.len() < 2 || self.validate().is_err() {
            return;
        }
        self.triangles.remove(face);
        let mut remap = vec![u32::MAX; self.positions.len()];
        for i in self.triangles.iter().flatten() {
            remap[*i as usize] = 0;
        }
        let mut next = 0;
        let mut entries = remap.iter_mut();
        self.positions.retain(|_| {
            let index = entries.next().unwrap();
            if *index == u32::MAX {
                return false;
            }
            *index = next;
            next += 1;
            true
        });
        for i in self.triangles.iter_mut().flatten() {
            *i = remap[*i as usize];
        }
    }

    pub fn flip_normals(&mut self) {
        for face in &mut self.triangles {
            face.swap(1, 2);
        }
    }

    pub fn mirror(&mut self, axis: usize) {
        if axis >= 3 {
            return;
        }
        for p in &mut self.positions {
            p[axis] = -p[axis];
        }
        self.flip_normals();
    }

    #[cfg(test)]
    fn sculpt(
        &mut self,
        center: Vec3,
        vector: Vec3,
        radius: f32,
        strength: f32,
        brush: Brush,
    ) -> bool {
        crate::sculpt::Stroke::new(center, vector, radius, strength, brush, [false; 3])
            .deform(self, &[])
    }
}

pub(crate) fn valid_triangle(a: Vec3, b: Vec3, c: Vec3) -> bool {
    let area_squared = (b - a).cross(c - a).length_squared();
    area_squared.is_finite() && area_squared > 0.
}

#[derive(Clone, Copy, Default)]
struct Ring {
    sum: Vec3,
    count: usize,
    boundary: Vec3,
    boundary_count: usize,
}

impl Ring {
    fn add(&mut self, p: Vec3) {
        self.sum += p;
        self.count += 1;
    }
    fn add_boundary(&mut self, p: Vec3) {
        self.boundary += p;
        self.boundary_count += 1;
    }
    fn smooth(&self, p: Vec3) -> Vec3 {
        if self.boundary_count == 2 {
            return p * 0.75 + self.boundary * 0.125;
        }
        if self.boundary_count != 0 || self.count < 3 {
            return p;
        }
        let n = self.count as f32;
        let beta = if self.count == 3 {
            3. / 16.
        } else {
            3. / (8. * n)
        };
        p * (1. - n * beta) + self.sum * beta
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn closed_volume(mesh: &Mesh) -> f32 {
        mesh.validate().unwrap();
        let mut edges = HashMap::new();
        let mut volume = 0.;
        for &[a, b, c] in &mesh.triangles {
            for (i, j) in [(a, b), (b, c), (c, a)] {
                let (count, orientation) = edges.entry((i.min(j), i.max(j))).or_insert((0, 0));
                *count += 1;
                *orientation += if i < j { 1 } else { -1 };
            }
            let [p, q, r] = [a, b, c].map(|i| mesh.positions[i as usize]);
            volume += p.dot(q.cross(r)) / 6.;
        }
        assert!(edges.values().all(|&v| v == (2, 0)));
        volume
    }

    #[test]
    fn primitives_are_welded_and_face_outward() {
        for mesh in [
            Mesh::cube(),
            Mesh::cylinder(),
            Mesh::cone(),
            Mesh::rounded_cube(),
            Mesh::sphere(),
            Mesh::icosphere(),
            Mesh::torus(),
        ] {
            assert!(closed_volume(&mesh) > 0.);
            assert!(mesh.normals().iter().all(|n| n.is_normalized()));
            assert!(
                mesh.positions
                    .iter()
                    .all(|p| p.abs().max_element() <= 1.00001)
            );
        }
        assert_eq!(Mesh::plane().normals(), vec![Vec3::Y; 4]);
    }

    #[test]
    fn smooth_primitive_normals_track_surface() {
        let rounded = Mesh::rounded_cube();
        for (&p, n) in rounded.positions.iter().zip(rounded.normals()) {
            let inner = Vec3::splat(0.82);
            let radial = p - p.clamp(-inner, inner);
            assert!((radial.length() - 0.18).abs() < 1e-5);
            assert!(n.dot(radial.normalize()) > 0.998);
        }
        for mesh in [Mesh::sphere(), Mesh::icosphere()] {
            for (&p, n) in mesh.positions.iter().zip(mesh.normals()) {
                assert!(p.is_normalized() && p.dot(n) > 0.999);
            }
        }
    }

    #[test]
    fn subdivision_shares_edges_and_preserves_open_boundaries() {
        let mut mesh = Mesh::cube();
        mesh.subdivide(false);
        assert_eq!((mesh.positions.len(), mesh.triangles.len()), (26, 48));
        assert!((closed_volume(&mesh) - 8.).abs() < 0.0001);
        mesh.subdivide(true);
        assert_eq!(mesh.triangles.len(), 192);
        let volume = closed_volume(&mesh);
        assert!(volume > 0. && volume < 8.);
        let mut plane = Mesh::plane();
        plane.subdivide(true);
        assert_eq!(plane.positions.len(), 9);
        assert_eq!(plane.positions[0], Vec3::new(-0.75, 0., -0.75));
        assert_eq!(plane.positions[4], Vec3::new(-1., 0., 0.));
    }

    #[test]
    fn cap_remains_selected_and_closed_through_multiple_edits() {
        let mut mesh = Mesh::cube();
        mesh.inset(0, 0.5);
        assert_eq!(mesh.triangles[0], [8, 9, 10]);
        assert!((closed_volume(&mesh) - 8.).abs() < 0.0001);
        mesh.extrude(0, 0.4);
        assert_eq!(mesh.triangles[0], [11, 12, 13]);
        assert!((closed_volume(&mesh) - 8.2).abs() < 0.0001);
        mesh.mirror(1);
        assert!((closed_volume(&mesh) - 8.2).abs() < 0.0001);
        mesh.flip_normals();
        assert!((closed_volume(&mesh) + 8.2).abs() < 0.0001);
        let mut open = Mesh::plane();
        open.delete_face(0);
        assert_eq!(open.positions.len(), 3);
        assert_eq!(open.triangles, vec![[0, 2, 1]]);
        open.delete_face(0);
        open.validate().unwrap();
    }

    #[test]
    fn brushes_have_bounded_support() {
        let original = Mesh::sphere();
        let at = original.positions.len() - 1;
        for brush in [
            Brush::Draw,
            Brush::Inflate,
            Brush::Grab,
            Brush::Smooth,
            Brush::Flatten,
        ] {
            let mut mesh = original.clone();
            let normal = if brush == Brush::Grab {
                Vec3::X * 0.3
            } else {
                Vec3::Y
            };
            let center = if brush == Brush::Flatten {
                Vec3::Y * 0.95
            } else {
                Vec3::Y
            };
            mesh.sculpt(center, normal, 0.35, 0.1, brush);
            let tip = mesh.positions[at];
            match brush {
                Brush::Draw | Brush::Inflate => assert!((tip.y - 1.1).abs() < 1e-5),
                Brush::Grab => assert!((tip.x - 0.03).abs() < 1e-5),
                Brush::Smooth | Brush::Flatten => assert!(tip.y < 1.),
                _ => unreachable!(),
            }
            assert_eq!(mesh.triangles, original.triangles);
            for (&before, &after) in original.positions.iter().zip(&mesh.positions) {
                if before.distance(center) >= 0.35 {
                    assert_eq!(before, after);
                }
            }
            mesh.validate().unwrap();
        }
    }

    #[test]
    fn invalid_edits_do_not_damage_mesh() {
        let mut mesh = Mesh::plane();
        mesh.inset(0, 1.);
        mesh.extrude(0, 0.);
        mesh.extrude(0, f32::MAX);
        mesh.extrude(usize::MAX, 0.5);
        mesh.sculpt(Vec3::ZERO, Vec3::Y, 1., f32::NAN, Brush::Draw);
        mesh.sculpt(mesh.positions[0], Vec3::X * 2., 0.1, 1., Brush::Grab);
        assert_eq!(mesh, Mesh::plane());
        mesh.triangles[0][0] = 100;
        assert!(mesh.validate().is_err());
        let invalid = mesh.clone();
        mesh.subdivide(true);
        mesh.extrude(0, 1.);
        assert_eq!(mesh, invalid);
        mesh.positions[0].x = f32::INFINITY;
        assert!(mesh.validate().is_err());
    }
}
