//! A bevel is the intersection of a convex shell with a family of planes
//! through the desired profile. Shared edge intersections keep the caps welded.
use super::{DVec3 as V, Edge, Groups, Mesh, Mode, Selection, edges, incident_faces, key, normal};
use crate::mesh::{MAX_TRIANGLES, MAX_VERTICES};
use std::{collections::BTreeMap, sync::Arc};

mod clip;
mod profile;
#[cfg(test)]
mod tests;

const CLOSED: &str = "Bevel needs a closed, consistently wound manifold";
const CONVEX: &str = "Bevel needs a convex shell with outward normals";
const LIMIT: &str = "Bevel is too complex. Select fewer edges or a simpler mesh";
const WIDE: &str = "Bevel would remove a face or cross another corner. Reduce Width";
const PRECISION: &str =
    "Bevel produces slivers at this precision. Adjust Width or use fewer segments";
const STALE: &str = "Select the edges again";
const MAX_FACES: usize = 8192;
const MAX_CUTS: usize = 2048;

struct Budget(usize);
impl Budget {
    fn charge(&mut self, n: usize) -> Result<(), String> {
        self.0 = self.0.checked_sub(n).ok_or(LIMIT)?;
        Ok(())
    }
}

#[derive(Default)]
struct Island {
    mesh: Mesh,
    selected: Vec<Edge>,
}

impl Selection {
    pub(super) fn bevel(
        &mut self,
        mesh: &mut Mesh,
        width: f32,
        segments: u32,
    ) -> Result<(), String> {
        if self.mode != Mode::Edge {
            return Err("Select edges to bevel".into());
        }
        if !width.is_finite() || width <= 0. || !(1..=8).contains(&segments) {
            return Err("Choose a positive width and 1 to 8 segments".into());
        }
        let mut sets = Groups::new(mesh.positions.len());
        for &[a, b, c] in &mesh.triangles {
            sets.join(a, b);
            sets.join(a, c);
        }
        let mut islands = BTreeMap::<usize, Island>::new();
        for &[a, b] in self.ids.iter() {
            if a >= b
                || b as usize >= mesh.positions.len()
                || sets.root(a as usize) != sets.root(b as usize)
            {
                return Err(STALE.into());
            }
            islands.entry(sets.root(a as usize)).or_default();
            if islands.len() > 1024 {
                return Err(LIMIT.into());
            }
        }
        let mut out = Mesh::default();
        let mut map = Vec::with_capacity(mesh.positions.len());
        for (i, &p) in mesh.positions.iter().enumerate() {
            let dest = if let Some(island) = islands.get_mut(&sets.root(i)) {
                &mut island.mesh
            } else {
                &mut out
            };
            map.push(dest.positions.len() as u32);
            dest.positions.push(p);
        }
        for &tri in &mesh.triangles {
            let dest = if let Some(island) = islands.get_mut(&sets.root(tri[0] as usize)) {
                if island.mesh.triangles.len() >= MAX_FACES {
                    return Err(LIMIT.into());
                }
                &mut island.mesh
            } else {
                &mut out
            };
            dest.triangles.push(tri.map(|v| map[v as usize]));
        }
        for &edge in self.ids.iter() {
            islands
                .get_mut(&sets.root(edge[0] as usize))
                .unwrap()
                .selected
                .push(edge.map(|v| map[v as usize]));
        }
        let mut selected = Vec::new();
        let mut budget = Budget(24_000_000);
        for island in islands.into_values() {
            let (mut part, new_edges) = island.cut(width as f64, segments, &mut budget)?;
            if part.positions.len() + out.positions.len() > MAX_VERTICES
                || part.triangles.len() + out.triangles.len() > MAX_TRIANGLES
            {
                return Err(LIMIT.into());
            }
            let base = out.positions.len() as u32;
            out.positions.append(&mut part.positions);
            out.triangles
                .extend(part.triangles.into_iter().map(|tri| tri.map(|i| i + base)));
            selected.extend(new_edges.into_iter().map(|edge| edge.map(|i| i + base)));
        }
        if selected.is_empty() {
            return Err("Select a crease where two faces meet. Flat diagonals are skipped".into());
        }
        selected.sort_unstable();
        selected.dedup();
        self.ids = Arc::new(selected);
        *mesh = out;
        Ok(())
    }
}

fn closed(mesh: &Mesh) -> Result<Vec<(Edge, [usize; 2])>, String> {
    let list = incident_faces(mesh);
    let mut pairs = Vec::with_capacity(list.len() / 2);
    for group in list.chunk_by(|a, b| a.0 == b.0) {
        let &[(edge, a), (_, b)] = group else {
            return Err(CLOSED.into());
        };
        let faces = [a as usize, b as usize];
        let [one, two] = faces.map(|i| edges(mesh.triangles[i]).contains(&edge));
        if one == two {
            return Err(CLOSED.into());
        }
        pairs.push((edge, faces));
    }
    // One connected genus-zero shell, including a check for pinched vertices.
    if mesh.positions.len() + mesh.triangles.len() != pairs.len() + 2 {
        return Err(CLOSED.into());
    }
    let mut groups = Groups::new(mesh.triangles.len());
    for &(_, [a, b]) in &pairs {
        groups.join(a as u32, b as u32);
    }
    if (0..mesh.triangles.len()).any(|i| groups.root(i) != groups.root(0)) {
        return Err(CLOSED.into());
    }
    Ok(pairs)
}

impl Island {
    fn cut(
        self,
        width: f64,
        segments: u32,
        budget: &mut Budget,
    ) -> Result<(Mesh, Vec<Edge>), String> {
        let mesh = &self.mesh;
        let pairs = closed(mesh)?;
        let mut points: Vec<_> = mesh.positions.iter().map(|p| p.as_dvec3()).collect();
        let origin = points.iter().copied().sum::<V>() / points.len() as f64;
        let mut radius = 0_f64;
        for p in &mut points {
            *p -= origin;
            radius = radius.max(p.length());
        }
        let eps = radius * 2e-8;
        if width <= eps {
            return Err(PRECISION.into());
        }
        budget.charge(mesh.triangles.len() * points.len())?;
        let mut normals = Vec::with_capacity(mesh.triangles.len());
        for (i, tri) in mesh.triangles.iter().enumerate() {
            let n = normal(mesh, i).normalize();
            let d = n.dot(points[tri[0] as usize]);
            if d <= eps || points.iter().any(|&p| n.dot(p) > d + eps * 8.) {
                return Err(CONVEX.into());
            }
            normals.push(n);
        }
        let mut groups = Groups::new(mesh.triangles.len());
        let mut profile = profile::Plan::new(points.len());
        let mut matched = 0;
        for (edge, [a, b]) in pairs {
            let active = self.selected.binary_search(&edge).is_ok();
            matched += usize::from(active);
            let dot = normals[a].dot(normals[b]);
            if dot >= 1. - 1e-9 {
                groups.join(a as u32, b as u32);
            } else if active {
                profile.edge(
                    &points,
                    edge,
                    [normals[a], normals[b]],
                    width,
                    segments,
                    eps,
                )?;
            }
        }
        if matched != self.selected.len() {
            return Err(STALE.into());
        }
        if profile.empty() {
            return Ok((self.mesh, Vec::new()));
        }
        let planes = profile.finish(&points, width, segments)?;
        let mut solid = clip::Solid::new(mesh, points, &mut groups);
        for plane in planes {
            solid.cut(plane, eps, budget)?;
        }
        let (result, selected) = solid.finish(origin)?;
        result.validate()?;
        closed(&result)?;
        Ok((result, selected))
    }
}
