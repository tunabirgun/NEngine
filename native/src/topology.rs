//! Component selections are local to one indexed mesh. Snapshots share the sorted
//! indices until selection changes. Topology edits commit only after validation.
use crate::mesh::Mesh;
use glam::{DVec3, Vec3};
use std::sync::Arc;

mod bevel;
mod edit;
mod partition;
mod region;
#[cfg(test)]
mod tests;

pub use partition::{Part, partition};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Vertex,
    Edge,
    #[default]
    Face,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Overlay {
    Vertex(Vec3),
    Edge([Vec3; 2]),
    Face([Vec3; 3]),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Action {
    Translate(Vec3),
    Rotate(glam::Quat),
    Scale(f32),
    ScaleAxes(Vec3),
    Offset(f32),
    Extrude(f32),
    Inset(f32),
    Delete,
    Split,
    Bridge,
    Flip,
    /// Local offset on the two incident surfaces, with a circular profile.
    Bevel {
        width: f32,
        segments: u32,
    },
}

type Edge = [u32; 2];
type Triangle = [u32; 3];

fn key([a, b]: Edge) -> Edge {
    [a.min(b), a.max(b)]
}

fn edges([a, b, c]: Triangle) -> [Edge; 3] {
    [[a, b], [b, c], [c, a]]
}

fn normal(mesh: &Mesh, face: usize) -> DVec3 {
    let [p, q, r] = mesh.triangles[face].map(|v| mesh.positions[v as usize].as_dvec3());
    (q - p).cross(r - p)
}

/// Single indices repeat in both slots, while edges use sorted endpoints.
#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Selection {
    mode: Mode,
    ids: Arc<Vec<Edge>>,
}

impl Selection {
    pub fn mode(&self) -> Mode {
        self.mode
    }

    pub fn set_mode(&mut self, mode: Mode) {
        if self.mode != mode {
            self.clear();
            self.mode = mode;
        }
    }

    pub fn len(&self) -> usize {
        self.ids.len()
    }
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }
    pub fn clear(&mut self) {
        self.ids = Arc::default();
    }

    /// Use the triangle hit from the local-space ray cast. Barycentric coordinates
    /// weight vertices, and height-scaled weights give distance to each edge.
    pub fn pick(&mut self, mesh: &Mesh, face: usize, point: Vec3, shift: bool) {
        let Some(&tri) = mesh.triangles.get(face) else {
            return;
        };
        if !point.is_finite() || tri.iter().any(|&v| v as usize >= mesh.positions.len()) {
            return;
        }
        let id = if self.mode == Mode::Face {
            [face as u32; 2]
        } else {
            let [a, b, c] = tri.map(|v| mesh.positions[v as usize].as_dvec3());
            let p = point.as_dvec3();
            let n = (b - a).cross(c - a);
            if n.length_squared() == 0. {
                return;
            }
            let areas = [
                (b - p).cross(c - p),
                (c - p).cross(a - p),
                (a - p).cross(b - p),
            ]
            .map(|v| v.dot(n));
            if self.mode == Mode::Vertex {
                let i = (0..3)
                    .max_by(|&i, &j| areas[i].total_cmp(&areas[j]))
                    .unwrap();
                [tri[i]; 2]
            } else {
                let lengths = [b.distance(c), c.distance(a), a.distance(b)];
                let distance = |i: usize| areas[i].abs() / lengths[i];
                let i = (0..3)
                    .min_by(|&i, &j| distance(i).total_cmp(&distance(j)))
                    .unwrap();
                key([tri[(i + 1) % 3], tri[(i + 2) % 3]])
            }
        };
        if shift {
            let ids = Arc::make_mut(&mut self.ids);
            match ids.binary_search(&id) {
                Ok(i) => {
                    ids.remove(i);
                }
                Err(i) => ids.insert(i, id),
            }
        } else {
            self.ids = Arc::new(vec![id]);
        }
    }

    pub fn overlay<'a>(&'a self, mesh: &'a Mesh) -> impl Iterator<Item = Overlay> + 'a {
        let pos = |i: u32| mesh.positions.get(i as usize).copied();
        self.ids.iter().filter_map(move |&[a, b]| {
            Some(match self.mode {
                Mode::Vertex => Overlay::Vertex(pos(a)?),
                Mode::Edge => Overlay::Edge([pos(a)?, pos(b)?]),
                Mode::Face => {
                    let &[i, j, k] = mesh.triangles.get(a as usize)?;
                    Overlay::Face([pos(i)?, pos(j)?, pos(k)?])
                }
            })
        })
    }

    pub fn all(&mut self, mesh: &Mesh) {
        self.ids = Arc::new(match self.mode {
            Mode::Face => (0..mesh.triangles.len() as u32).map(|i| [i; 2]).collect(),
            Mode::Vertex => (0..mesh.positions.len() as u32).map(|i| [i; 2]).collect(),
            Mode::Edge => all_edges(mesh),
        });
    }

    fn flags(&self, count: usize) -> Vec<bool> {
        let mut result = vec![false; count];
        for &i in self.ids.iter().flatten() {
            if let Some(item) = result.get_mut(i as usize) {
                *item = true;
            }
        }
        result
    }

    fn set_flags(&mut self, flags: Vec<bool>) {
        self.ids = Arc::new(
            flags
                .into_iter()
                .enumerate()
                .filter_map(|(i, flag)| flag.then_some([i as u32; 2]))
                .collect(),
        );
    }

    pub fn grow(&mut self, mesh: &Mesh) {
        self.ring(mesh, true);
    }
    pub fn shrink(&mut self, mesh: &Mesh) {
        self.ring(mesh, false);
    }

    fn ring(&mut self, mesh: &Mesh, grow: bool) {
        if self.is_empty() || mesh.validate().is_err() {
            return;
        }
        match self.mode {
            Mode::Face => {
                let current = self.flags(mesh.triangles.len());
                let mut next = current.clone();
                for group in incident_faces(mesh).chunk_by(|a, b| a.0 == b.0) {
                    if group.iter().any(|&(_, i)| current[i as usize] == grow) {
                        for &(_, i) in group {
                            next[i as usize] = grow;
                        }
                    }
                }
                self.set_flags(next);
            }
            Mode::Vertex => {
                let current = self.flags(mesh.positions.len());
                let mut next = current.clone();
                for &[a, b, c] in &mesh.triangles {
                    if [a, b, c].iter().any(|&v| current[v as usize] == grow) {
                        for v in [a, b, c] {
                            next[v as usize] = grow;
                        }
                    }
                }
                self.set_flags(next);
            }
            Mode::Edge => {
                let mut mask = self.flags(mesh.positions.len());
                if grow {
                    let mut list = all_edges(mesh);
                    list.retain(|&[a, b]| mask[a as usize] || mask[b as usize]);
                    self.ids = Arc::new(list);
                } else {
                    for e in all_edges(mesh) {
                        if self.ids.binary_search(&e).is_err() {
                            for v in e {
                                mask[v as usize] = false;
                            }
                        }
                    }
                    Arc::make_mut(&mut self.ids).retain(|&[a, b]| {
                        mask.get(a as usize) == Some(&true) && mask.get(b as usize) == Some(&true)
                    });
                }
            }
        }
    }

    pub fn linked(&mut self, mesh: &Mesh) {
        if self.is_empty() || mesh.validate().is_err() {
            return;
        }
        if self.mode == Mode::Face {
            self.link_faces(mesh, false);
        } else {
            let mut groups = Groups::new(mesh.positions.len());
            for &[a, b, c] in &mesh.triangles {
                groups.join(a, b);
                groups.join(a, c);
            }
            let mask = groups.expand(self.flags(mesh.positions.len()));
            if self.mode == Mode::Vertex {
                self.set_flags(mask);
            } else {
                let mut list = all_edges(mesh);
                list.retain(|&[a, _]| mask[a as usize]);
                self.ids = Arc::new(list);
            }
        }
    }

    pub fn planar(&mut self, mesh: &Mesh) {
        if self.mode == Mode::Face && !self.is_empty() && mesh.validate().is_ok() {
            self.link_faces(mesh, true);
        }
    }

    pub fn sharp(&mut self, mesh: &Mesh) {
        if self.mode != Mode::Edge || mesh.validate().is_err() {
            return;
        }
        let threshold = 30_f64.to_radians().cos();
        let mut ids = Vec::new();
        for group in incident_faces(mesh).chunk_by(|a, b| a.0 == b.0) {
            if let &[(edge, a), (_, b)] = group {
                let [a, b] = [a, b].map(|i| normal(mesh, i as usize).normalize());
                if a.dot(b) < threshold {
                    ids.push(edge);
                }
            }
        }
        self.ids = Arc::new(ids);
    }

    fn link_faces(&mut self, mesh: &Mesh, planar: bool) {
        let mut groups = Groups::new(mesh.triangles.len());
        for group in incident_faces(mesh).chunk_by(|a, b| a.0 == b.0) {
            let first = group[0].1;
            for &(_, i) in &group[1..] {
                if !planar
                    || normal(mesh, first as usize)
                        .normalize()
                        .dot(normal(mesh, i as usize).normalize())
                        >= 1. - 1e-8
                {
                    groups.join(first, i);
                }
            }
        }
        self.set_flags(groups.expand(self.flags(mesh.triangles.len())));
    }
}

fn all_edges(mesh: &Mesh) -> Vec<Edge> {
    let mut list: Vec<_> = mesh
        .triangles
        .iter()
        .copied()
        .flat_map(edges)
        .map(key)
        .collect();
    list.sort_unstable();
    list.dedup();
    list
}

fn incident_faces(mesh: &Mesh) -> Vec<(Edge, u32)> {
    let mut list = Vec::with_capacity(mesh.triangles.len() * 3);
    for (i, &tri) in mesh.triangles.iter().enumerate() {
        list.extend(edges(tri).map(|e| (key(e), i as u32)));
    }
    list.sort_unstable_by_key(|e| e.0);
    list
}

// Negative roots store component sizes. No traversal stack for long strips.
struct Groups(Vec<i32>);

impl Groups {
    fn new(count: usize) -> Self {
        Self(vec![-1; count])
    }

    fn root(&mut self, mut i: usize) -> usize {
        while self.0[i] >= 0 {
            let parent = self.0[i] as usize;
            if self.0[parent] >= 0 {
                self.0[i] = self.0[parent];
            }
            i = parent;
        }
        i
    }

    fn join(&mut self, a: u32, b: u32) {
        let mut i = self.root(a as usize);
        let mut j = self.root(b as usize);
        if i == j {
            return;
        }
        if self.0[i] > self.0[j] {
            std::mem::swap(&mut i, &mut j);
        }
        self.0[i] += self.0[j];
        self.0[j] = i as i32;
    }

    fn expand(mut self, mut mask: Vec<bool>) -> Vec<bool> {
        for i in 0..mask.len() {
            if mask[i] {
                mask[self.root(i)] = true;
            }
        }
        for i in 0..mask.len() {
            mask[i] = mask[self.root(i)];
        }
        mask
    }
}
