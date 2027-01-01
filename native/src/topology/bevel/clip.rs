use super::{
    Budget, Edge, Groups, LIMIT, MAX_TRIANGLES, MAX_VERTICES, Mesh, PRECISION, V, WIDE, key,
    normal, profile::Plane,
};
use std::collections::HashMap;

struct Face {
    vertices: Vec<u32>,
    normal: V,
    group: Option<usize>,
}

pub(super) struct Solid {
    verts: Vec<V>,
    faces: Vec<Face>,
    required: Vec<bool>,
}

impl Solid {
    pub fn new(mesh: &Mesh, verts: Vec<V>, groups: &mut Groups) -> Self {
        let mut required = vec![false; mesh.triangles.len()];
        let faces = mesh
            .triangles
            .iter()
            .enumerate()
            .map(|(i, tri)| {
                let group = groups.root(i);
                required[group] = true;
                Face {
                    vertices: tri.to_vec(),
                    normal: normal(mesh, i).normalize(),
                    group: Some(group),
                }
            })
            .collect();
        Self {
            verts,
            faces,
            required,
        }
    }

    // Sutherland–Hodgman clipping, sharing the intersection index of every
    // edge across both faces. Defer triangulation until all cuts are complete.
    pub fn cut(&mut self, plane: Plane, eps: f64, budget: &mut Budget) -> Result<(), String> {
        let touched = self.faces.iter().map(|p| p.vertices.len()).sum::<usize>();
        budget.charge(self.verts.len() + touched)?;
        let mut distances: Vec<_> = self
            .verts
            .iter()
            .map(|&p| {
                let d = plane.n.dot(p) - plane.d;
                if d.abs() <= eps { 0. } else { d }
            })
            .collect();
        let mut boundary = Vec::new();
        let mut intersections = HashMap::new();
        let mut changed = false;
        self.faces.retain_mut(|face| {
            let ring = &mut face.vertices;
            if ring.iter().any(|&i| distances[i as usize] > 0.) {
                changed = true;
                let mut new = Vec::with_capacity(ring.len() + 1);
                let mut a = *ring.last().unwrap();
                for &b in ring.iter() {
                    let (da, db) = (distances[a as usize], distances[b as usize]);
                    if da * db < 0. {
                        let v = intersections.entry(key([a, b])).or_insert_with(|| {
                            let p =
                                self.verts[a as usize].lerp(self.verts[b as usize], da / (da - db));
                            let index = self.verts.len() as u32;
                            self.verts.push(p);
                            distances.push(0.);
                            index
                        });
                        new.push(*v);
                    }
                    if db <= 0. {
                        new.push(b);
                    }
                    a = b;
                }
                if new.len() < 3 {
                    return false;
                }
                *ring = new;
            }
            boundary.extend(
                ring.iter()
                    .copied()
                    .filter(|&i| distances[i as usize] == 0.),
            );
            true
        });
        if !changed {
            return Ok(());
        }
        if self.verts.len() > MAX_VERTICES {
            return Err(LIMIT.into());
        }
        boundary.sort_unstable();
        boundary.dedup();
        if boundary.len() < 3 {
            return Err(PRECISION.into());
        }
        let center = average(&self.verts, &boundary);
        let u = plane.n.any_orthonormal_vector();
        let v = plane.n.cross(u);
        let angle = |i: u32| {
            let p = self.verts[i as usize] - center;
            p.dot(v).atan2(p.dot(u))
        };
        boundary.sort_by(|&a, &b| angle(a).total_cmp(&angle(b)));
        self.faces.push(Face {
            vertices: boundary,
            normal: plane.n,
            group: None,
        });
        Ok(())
    }

    pub fn finish(mut self, origin: V) -> Result<(Mesh, Vec<Edge>), String> {
        let mut mesh = Mesh::default();
        let mut selected = Vec::new();
        let mut remap = vec![u32::MAX; self.verts.len()];
        let mut remaining = vec![false; self.required.len()];
        for face in &mut self.faces {
            let ring = &mut face.vertices;
            let n = ring.len();
            if mesh.triangles.len() + n > MAX_TRIANGLES {
                return Err(LIMIT.into());
            }
            let center = average(&self.verts, ring);
            for id in ring.iter_mut() {
                let i = &mut remap[*id as usize];
                if *i == u32::MAX {
                    *i = mesh.positions.len() as u32;
                    mesh.positions
                        .push((origin + self.verts[*id as usize]).as_vec3());
                }
                *id = *i;
            }
            if let Some(group) = face.group {
                remaining[group] = true;
            } else {
                selected.extend((0..n).map(|i| key([ring[i], ring[(i + 1) % n]])));
            }
            let first = mesh.triangles.len();
            if n == 3 {
                mesh.triangles.push([ring[0], ring[1], ring[2]]);
            } else {
                // Cut planes may run across multiple triangles of a planar
                // patch. A center fan retains every collinear boundary vertex.
                let id = mesh.positions.len() as u32;
                mesh.positions.push((center + origin).as_vec3());
                for i in 0..n {
                    mesh.triangles.push([id, ring[i], ring[(i + 1) % n]]);
                }
            }
            if mesh.positions.len() > MAX_VERTICES {
                return Err(LIMIT.into());
            }
            if (first..mesh.triangles.len()).any(|i| normal(&mesh, i).dot(face.normal) <= 0.) {
                return Err(PRECISION.into());
            }
        }
        if remaining != self.required {
            return Err(WIDE.into());
        }
        Ok((mesh, selected))
    }
}

fn average(points: &[V], ring: &[u32]) -> V {
    ring.iter().map(|&id| points[id as usize]).sum::<V>() / ring.len() as f64
}
