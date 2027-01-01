use super::{Action, Edge, Mesh, Mode, Selection, Triangle, Vec3, edges, key, normal};
use crate::mesh::{MAX_TRIANGLES, MAX_VERTICES};
use std::sync::Arc;

impl Selection {
    pub(crate) fn vertices(&self, mesh: &Mesh) -> Option<Vec<u32>> {
        let mut ids = Vec::with_capacity(self.len());
        for &[a, b] in self.ids.iter() {
            match self.mode {
                Mode::Face => ids.extend(mesh.triangles.get(a as usize)?),
                Mode::Edge => ids.extend([a, b]),
                Mode::Vertex => ids.push(a),
            }
        }
        ids.sort_unstable();
        ids.dedup();
        (ids.last().copied()? < mesh.positions.len() as u32).then_some(ids)
    }

    pub fn center(&self, mesh: &Mesh) -> Option<Vec3> {
        Some(center(mesh, &self.vertices(mesh)?))
    }

    pub fn apply(&mut self, mesh: &mut Mesh, action: Action) -> Result<(), String> {
        if self.is_empty() {
            return Err("Select mesh components first".into());
        }
        mesh.validate()?;
        if action == Action::Delete && self.mode != Mode::Face {
            // Mesh storage is triangle-only. Removing a vertex or edge removes
            // each incident triangle once. Refuse stale selections atomically.
            let mut matched = vec![false; self.len()];
            let mut remove = Vec::new();
            for (index, &tri) in mesh.triangles.iter().enumerate() {
                let ids = if self.mode == Mode::Edge {
                    edges(tri).map(key)
                } else {
                    tri.map(|i| [i, i])
                };
                let mut hit = false;
                for id in ids {
                    if let Ok(i) = self.ids.binary_search(&id) {
                        matched[i] = true;
                        hit = true;
                    }
                }
                if hit {
                    remove.push([index as u32; 2]);
                }
            }
            if matched.contains(&false) {
                return Err("Select the mesh components again".into());
            }
            let mut faces = Self {
                mode: Mode::Face,
                ids: Arc::new(remove),
            };
            faces.apply(mesh, action)?;
            self.clear();
            return Ok(());
        }
        let mut next = self.clone();
        let mut candidate = mesh.clone();
        match action {
            Action::Extrude(_) | Action::Inset(_) | Action::Delete => {
                if self.mode != Mode::Face {
                    return Err("Select faces for this operation".into());
                }
                let last = self.ids.last().unwrap()[0] as usize;
                if last >= mesh.triangles.len() {
                    return Err("Select the faces again".into());
                }
                match action {
                    Action::Delete => {
                        if self.len() == mesh.triangles.len() {
                            return Err("Keep at least one face in the mesh".into());
                        }
                        if self.len() == 1 {
                            candidate.delete_face(last);
                        } else {
                            self.delete(&mut candidate);
                        }
                        next.clear();
                    }
                    Action::Extrude(d) if d.is_finite() && d != 0. => {
                        self.extend(&mut candidate, d, 0.)?;
                    }
                    Action::Inset(t) if t > 0. && t < 1. => {
                        self.extend(&mut candidate, 0., t)?;
                    }
                    _ => {
                        return Err(
                            "Use a nonzero distance or an inset fraction between zero and one"
                                .into(),
                        );
                    }
                }
            }
            Action::Split => next.split(&mut candidate)?,
            Action::Bridge => next.bridge(&mut candidate)?,
            Action::Flip => next.flip(&mut candidate)?,
            Action::Bevel { width, segments } => next.bevel(&mut candidate, width, segments)?,
            _ => {
                let ids = self
                    .vertices(mesh)
                    .ok_or("Select the mesh components again")?;
                if self.mode == Mode::Edge {
                    let mut seen = vec![false; self.len()];
                    for e in mesh.triangles.iter().copied().flat_map(edges) {
                        if let Ok(i) = self.ids.binary_search(&key(e)) {
                            seen[i] = true;
                        }
                    }
                    if seen.contains(&false) {
                        return Err("Select the edges again".into());
                    }
                }
                let pivot = center(mesh, &ids);
                let normals = if matches!(action, Action::Offset(_)) {
                    if self.mode == Mode::Face {
                        let mut selected = Mesh {
                            positions: mesh.positions.clone(),
                            triangles: Vec::with_capacity(self.len()),
                        };
                        selected
                            .triangles
                            .extend(self.ids.iter().map(|&[f, _]| mesh.triangles[f as usize]));
                        selected.normals()
                    } else {
                        mesh.normals()
                    }
                } else {
                    Vec::new()
                };
                for i in ids {
                    let p = &mut candidate.positions[i as usize];
                    *p = match action {
                        Action::Translate(v) => *p + v,
                        Action::Scale(k) if k.is_finite() && k > 0. => pivot + (*p - pivot) * k,
                        Action::Scale(_) => return Err("Use a positive scale factor".into()),
                        Action::ScaleAxes(k) if k.is_finite() && k.min_element() > 0. => {
                            pivot + (*p - pivot) * k
                        }
                        Action::ScaleAxes(_) => return Err("Use positive scale factors".into()),
                        Action::Rotate(q) if q.is_normalized() => pivot + q * (*p - pivot),
                        Action::Rotate(_) => return Err("Use a valid rotation".into()),
                        Action::Offset(d) => *p + normals[i as usize] * d,
                        _ => unreachable!(),
                    };
                }
            }
        }
        candidate.validate()?;
        if candidate == *mesh {
            return Err("The edit made no change".into());
        }
        *self = next;
        *mesh = candidate;
        Ok(())
    }

    fn delete(&self, mesh: &mut Mesh) {
        let removed = self.flags(mesh.triangles.len());
        let mut i = 0;
        mesh.triangles.retain(|_| {
            i += 1;
            !removed[i - 1]
        });
        let mut remap = vec![u32::MAX; mesh.positions.len()];
        let mut positions = Vec::new();
        for v in mesh.triangles.iter_mut().flatten() {
            let index = &mut remap[*v as usize];
            if *index == u32::MAX {
                *index = positions.len() as u32;
                positions.push(mesh.positions[*v as usize]);
            }
            *v = *index;
        }
        mesh.positions = positions;
    }

    fn split(&mut self, mesh: &mut Mesh) -> Result<(), String> {
        let cuts = match self.mode {
            Mode::Vertex => return Err("Select edges or faces to split".into()),
            Mode::Edge => self.ids.clone(),
            Mode::Face => {
                if self.len() * 3 + mesh.triangles.len() > MAX_TRIANGLES {
                    return Err("Too many faces to split".into());
                }
                let mut cuts = Vec::with_capacity(self.len() * 3);
                for &[i, _] in self.ids.iter() {
                    let tri = mesh
                        .triangles
                        .get(i as usize)
                        .ok_or("Select the faces again")?;
                    cuts.extend(edges(*tri).map(key));
                }
                cuts.sort_unstable();
                cuts.dedup();
                Arc::new(cuts)
            }
        };
        let first = mesh.positions.len();
        if first + cuts.len() > MAX_VERTICES || mesh.triangles.len() + cuts.len() > MAX_TRIANGLES {
            return Err("Split exceeds the mesh limits".into());
        }
        for &[a, b] in cuts.iter() {
            if b as usize >= first {
                return Err("Select the edges again".into());
            }
            mesh.positions
                .push((mesh.positions[a as usize] + mesh.positions[b as usize]) * 0.5);
        }
        let mut seen = vec![false; cuts.len()];
        let mut selected = Vec::new();
        let mut triangles = Vec::with_capacity(mesh.triangles.len() + cuts.len());
        for (i, &tri) in mesh.triangles.iter().enumerate() {
            let mid = edges(tri).map(|e| {
                cuts.binary_search(&key(e)).ok().map(|j| {
                    seen[j] = true;
                    (first + j) as u32
                })
            });
            let start = triangles.len();
            if start + 1 + mid.iter().flatten().count() > MAX_TRIANGLES {
                return Err("Split exceeds the triangle limit".into());
            }
            split_triangle(tri, mid, &mut triangles);
            if self.mode == Mode::Face && self.ids.binary_search(&[i as u32; 2]).is_ok() {
                selected.extend((start..triangles.len()).map(|j| [j as u32; 2]));
            }
        }
        if seen.contains(&false) {
            return Err("Select the edges again".into());
        }
        if self.mode == Mode::Edge {
            for (j, &[a, b]) in cuts.iter().enumerate() {
                let m = (first + j) as u32;
                selected.extend([[a, m], [b, m]]);
            }
            selected.sort_unstable();
        }
        mesh.triangles = triangles;
        self.ids = Arc::new(selected);
        Ok(())
    }

    fn bridge(&mut self, mesh: &mut Mesh) -> Result<(), String> {
        if self.mode != Mode::Edge || self.len() != 2 {
            return Err("Select two separate boundary edges to bridge".into());
        }
        let boundary = |e| {
            let mut sides = incident(mesh, e);
            let (_, [a, b, _]) = sides.next()?;
            sides.next().is_none().then_some([a, b])
        };
        let [a, b] = boundary(self.ids[0]).ok_or("Bridge needs two boundary edges")?;
        let [c, d] = boundary(self.ids[1]).ok_or("Bridge needs two boundary edges")?;
        if [a, b].contains(&c) || [a, b].contains(&d) {
            return Err("Choose edges without a shared endpoint".into());
        }
        for [p, q] in [[a, d], [c, b]] {
            let mut sides = incident(mesh, key([p, q]));
            if let Some((_, [x, _, _])) = sides.next()
                && (x == p || sides.next().is_some())
            {
                return Err("Bridge would overlap an existing edge".into());
            }
        }
        if [[b, d], [a, c]]
            .iter()
            .any(|&e| incident(mesh, key(e)).next().is_some())
        {
            return Err("The selected edges already span a surface".into());
        }
        let i = mesh.triangles.len();
        mesh.triangles.extend([[b, a, d], [d, c, b]]);
        if normal(mesh, i).dot(normal(mesh, i + 1)) <= 0. {
            return Err("Choose aligned edges to avoid a twisted bridge".into());
        }
        self.ids = Arc::new(vec![key([b, d])]);
        Ok(())
    }

    fn flip(&mut self, mesh: &mut Mesh) -> Result<(), String> {
        if self.mode != Mode::Edge || self.len() != 1 {
            return Err("Select one interior edge to flip".into());
        }
        let ((i, [a, b, c]), (j, [u, v, d])) = {
            let mut sides = incident(mesh, self.ids[0]);
            let (Some(x), Some(y), None) = (sides.next(), sides.next(), sides.next()) else {
                return Err("Flip needs an edge shared by exactly two faces".into());
            };
            (x, y)
        };
        let diagonal = key([c, d]);
        if [u, v] != [b, a] || c == d || incident(mesh, diagonal).next().is_some() {
            return Err("The new diagonal is invalid or already exists".into());
        }
        let n = normal(mesh, i) + normal(mesh, j);
        mesh.triangles[i] = [c, a, d];
        mesh.triangles[j] = [d, b, c];
        if [i, j].iter().any(|&f| normal(mesh, f).dot(n) <= 0.) {
            return Err("Flip would fold a face".into());
        }
        self.ids = Arc::new(vec![diagonal]);
        Ok(())
    }
}

fn center(mesh: &Mesh, ids: &[u32]) -> Vec3 {
    (ids.iter()
        .map(|&i| mesh.positions[i as usize].as_dvec3())
        .sum::<glam::DVec3>()
        / ids.len() as f64)
        .as_vec3()
}

fn incident(mesh: &Mesh, edge: Edge) -> impl Iterator<Item = (usize, Triangle)> + '_ {
    mesh.triangles
        .iter()
        .enumerate()
        .filter_map(move |(i, &tri)| {
            let j = edges(tri).iter().position(|&e| key(e) == edge)?;
            Some((i, [tri[j], tri[(j + 1) % 3], tri[(j + 2) % 3]]))
        })
}

// Rotate the triangle so the one or two cuts form a run starting at AB.
fn split_triangle(mut tri: Triangle, mut mid: [Option<u32>; 3], out: &mut Vec<Triangle>) {
    let n = match mid {
        [None, Some(_), _] => 1,
        [_, None, Some(_)] => 2,
        _ => 0,
    };
    tri.rotate_left(n);
    mid.rotate_left(n);
    let [a, b, c] = tri;
    match mid {
        [None, None, None] => out.push([a, b, c]),
        [Some(x), None, None] => out.extend([[a, x, c], [x, b, c]]),
        [Some(x), Some(y), None] => out.extend([[a, x, y], [x, b, y], [a, y, c]]),
        [Some(x), Some(y), Some(z)] => out.extend([[a, x, z], [b, y, x], [c, z, y], [x, y, z]]),
        _ => unreachable!(),
    }
}
