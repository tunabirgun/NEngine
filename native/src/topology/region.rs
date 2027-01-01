use super::{DVec3, Edge, Groups, Mesh, Selection, edges, incident_faces, key, normal};
use crate::mesh::{MAX_TRIANGLES, MAX_VERTICES};
use std::collections::HashMap;

#[derive(Default)]
struct Region {
    center: DVec3,
    normal: DVec3,
    count: usize,
    boundary: bool,
}

fn directed(mesh: &Mesh, face: u32, edge: Edge) -> Edge {
    edges(mesh.triangles[face as usize])
        .into_iter()
        .find(|&e| key(e) == edge)
        .unwrap()
}

impl Selection {
    pub(super) fn extend(&self, mesh: &mut Mesh, distance: f32, inset: f32) -> Result<(), String> {
        let selected = self.flags(mesh.triangles.len());
        let mut groups = Groups::new(mesh.triangles.len());
        let mut boundary = vec![false; mesh.positions.len()];
        let mut rim = Vec::new();
        for group in incident_faces(mesh).chunk_by(|a, b| a.0 == b.0) {
            let Some(&(edge, f)) = group.iter().find(|&&(_, i)| selected[i as usize]) else {
                continue;
            };
            let [a, b] = directed(mesh, f, edge);
            if group.len() > 2 {
                return Err("The selected surface has a non-manifold edge".into());
            }
            if group.len() == 2 {
                let other = if group[0].1 == f {
                    group[1].1
                } else {
                    group[0].1
                };
                if directed(mesh, other, edge) != [b, a] {
                    return Err("Adjacent faces have inconsistent winding".into());
                }
                if selected[other as usize] {
                    groups.join(f, other);
                    continue;
                }
            }
            if std::mem::replace(&mut boundary[a as usize], true) {
                return Err("The boundary crosses itself at a vertex".into());
            }
            rim.push(([a, b], f));
        }
        if mesh.positions.len() + rim.len() > MAX_VERTICES
            || mesh.triangles.len() + rim.len() * 2 > MAX_TRIANGLES
        {
            return Err("The region exceeds the mesh limits".into());
        }
        if self.len() == 1 {
            let face = self.ids[0][0] as usize;
            if inset > 0. {
                mesh.inset(face, inset);
            } else {
                mesh.extrude(face, distance);
            }
            return Ok(());
        }

        let mut regions = HashMap::<usize, Region>::new();
        let mut owner = vec![usize::MAX; mesh.positions.len()];
        for &[i, _] in self.ids.iter() {
            let root = groups.root(i as usize);
            let region = regions.entry(root).or_default();
            region.normal += normal(mesh, i as usize);
            for v in mesh.triangles[i as usize] {
                let j = v as usize;
                if owner[j] == root {
                    continue;
                }
                if owner[j] != usize::MAX {
                    return Err("Selected regions touch at a single vertex".into());
                }
                owner[j] = root;
                region.center += mesh.positions[j].as_dvec3();
                region.count += 1;
                region.boundary |= boundary[j];
            }
        }
        for region in regions.values_mut() {
            if !region.boundary {
                return Err("Select a patch with an open boundary".into());
            }
            region.center /= region.count as f64;
            region.normal = region
                .normal
                .try_normalize()
                .ok_or("The region has no average normal")?;
        }

        // Interior vertices move in place. Exactly one duplicate per rim vertex
        // keeps all neighboring cap triangles welded without unused vertices.
        let mut cap = vec![u32::MAX; owner.len()];
        for (i, &id) in owner.iter().enumerate() {
            if id == usize::MAX {
                continue;
            }
            let region = &regions[&id];
            let p = mesh.positions[i].as_dvec3();
            let q =
                (p.lerp(region.center, inset as f64) + region.normal * distance as f64).as_vec3();
            if boundary[i] {
                cap[i] = mesh.positions.len() as u32;
                mesh.positions.push(q);
            } else {
                cap[i] = i as u32;
                mesh.positions[i] = q;
            }
        }
        for &[i, _] in self.ids.iter() {
            let tri = &mut mesh.triangles[i as usize];
            *tri = tri.map(|v| cap[v as usize]);
        }
        for ([a, b], f) in rim {
            let [c, d] = [cap[b as usize], cap[a as usize]];
            let i = mesh.triangles.len();
            mesh.triangles.extend([[a, b, c], [a, c, d]]);
            if inset > 0. && normal(mesh, i).dot(normal(mesh, f as usize)) <= 0. {
                return Err("Inset would fold the rim. Select a smaller patch".into());
            }
        }
        Ok(())
    }
}
