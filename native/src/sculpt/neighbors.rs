use crate::mesh::Mesh;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaskFilter {
    Grow,
    Shrink,
    Smooth,
    Sharpen,
}

/// Indexed connectivity only. Moving vertices leaves the rings and island IDs intact.
pub struct Neighbors {
    offsets: Vec<u32>,
    edges: Vec<u32>,
    face_offsets: Vec<u32>,
    incident: Vec<u32>,
    islands: Vec<u32>,
}

impl Neighbors {
    /// The mesh must be valid. Six directed entries per triangle fit in u32
    /// even at the interactive triangle limit.
    pub fn new(mesh: &Mesh) -> Self {
        let count = mesh.positions.len();
        let mut face_offsets = vec![0u32; count + 1];
        for &i in mesh.triangles.as_flattened() {
            face_offsets[i as usize] += 1;
        }
        // Start at each row's end. Filling backwards leaves its start offset.
        let mut end = 0;
        for offset in &mut face_offsets {
            end += *offset;
            *offset = end;
        }
        let mut incident = vec![0; end as usize];
        for (face, triangle) in mesh.triangles.iter().enumerate().rev() {
            for &vertex in triangle {
                let offset = &mut face_offsets[vertex as usize];
                *offset -= 1;
                incident[*offset as usize] = face as u32;
            }
        }

        // Shared and nonmanifold edges get one vote each, just like boundary edges.
        let mut offsets = Vec::with_capacity(count + 1);
        let mut edges = Vec::with_capacity(incident.len());
        let mut row = Vec::new();
        offsets.push(0);
        for (i, range) in face_offsets.windows(2).enumerate() {
            row.clear();
            for &face in &incident[range[0] as usize..range[1] as usize] {
                for vertex in mesh.triangles[face as usize] {
                    if vertex as usize != i {
                        row.push(vertex);
                    }
                }
            }
            row.sort_unstable();
            row.dedup();
            edges.extend_from_slice(&row);
            offsets.push(edges.len() as u32);
        }
        drop(row);
        edges.shrink_to_fit();

        // Visit vertices iteratively so long strips cannot exhaust the call stack.
        let mut islands = vec![u32::MAX; count];
        let mut pending = Vec::new();
        for seed in 0..count {
            if islands[seed] != u32::MAX {
                continue;
            }
            islands[seed] = seed as u32;
            pending.push(seed as u32);
            while let Some(v) = pending.pop() {
                let i = v as usize;
                for &j in &edges[offsets[i] as usize..offsets[i + 1] as usize] {
                    let id = &mut islands[j as usize];
                    if *id == u32::MAX {
                        *id = seed as u32;
                        pending.push(j);
                    }
                }
            }
        }
        Self {
            offsets,
            edges,
            face_offsets,
            incident,
            islands,
        }
    }

    pub fn ring(&self, i: usize) -> &[u32] {
        &self.edges[self.offsets[i] as usize..self.offsets[i + 1] as usize]
    }

    pub fn faces(&self, i: usize) -> &[u32] {
        &self.incident[self.face_offsets[i] as usize..self.face_offsets[i + 1] as usize]
    }

    pub fn island(&self, i: usize) -> u32 {
        self.islands[i]
    }

    /// Read from the original weights for the entire pass, so changes cannot
    /// propagate beyond one edge or depend on the order of the vertices.
    pub fn filter(&self, values: &[u8], op: MaskFilter) -> Vec<u8> {
        if values.len() != self.islands.len() {
            return values.to_vec();
        }
        values
            .iter()
            .enumerate()
            .map(|(i, &center)| {
                let ring = self.ring(i);
                let neighbors = ring.iter().map(|&v| values[v as usize]);
                match op {
                    MaskFilter::Grow => neighbors.fold(center, u8::max),
                    MaskFilter::Shrink => neighbors.fold(center, u8::min),
                    MaskFilter::Smooth | MaskFilter::Sharpen => {
                        let n = ring.len() as u32 + 1;
                        let sum = u32::from(center) + neighbors.map(u32::from).sum::<u32>();
                        let mean = ((sum + n / 2) / n) as u8;
                        if op == MaskFilter::Smooth {
                            mean
                        } else {
                            (2 * i16::from(center) - i16::from(mean)).clamp(0, 255) as u8
                        }
                    }
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::{MaskFilter::*, *};
    use glam::Vec3;

    #[test]
    fn components_follow_indices_even_on_coincident_surfaces() {
        let mut mesh = Mesh::plane();
        mesh.positions.extend_from_within(..);
        mesh.positions.push(Vec3::ZERO);
        mesh.triangles.extend([[4, 7, 6], [4, 6, 5]]);
        mesh.validate().unwrap();
        let graph = Neighbors::new(&mesh);
        assert_eq!(graph.ring(0), [1, 2, 3]);
        assert_eq!(graph.ring(5), [4, 6]);
        assert!(graph.ring(8).is_empty());
        assert_eq!(graph.faces(0), [0, 1]);
        assert_eq!(graph.faces(5), [3]);
        assert!(graph.faces(8).is_empty());
        assert_eq!(graph.island(3), graph.island(1));
        assert_ne!(graph.island(3), graph.island(7));
        assert_ne!(graph.island(8), graph.island(0));
        let mask = [20, 20, 20, 20, 140, 140, 140, 140, 98];
        for op in [Grow, Shrink, Smooth, Sharpen] {
            assert_eq!(graph.filter(&mask, op), mask);
        }
    }

    #[test]
    fn growth_and_erosion_move_exactly_one_edge_per_pass() {
        let graph = Neighbors::new(&Mesh::plane());
        let grown = graph.filter(&[0, 193, 0, 0], Grow);
        assert_eq!(grown, [193, 193, 193, 0]);
        assert_eq!(graph.filter(&grown, Grow), [193; 4]);
        assert_eq!(graph.filter(&grown, Shrink), [0, 193, 0, 0]);
        assert_eq!(graph.filter(&[0, 1], Grow), [0, 1]);
    }

    #[test]
    fn smooth_and_sharpen_weight_shared_edges_once() {
        let graph = Neighbors::new(&Mesh::plane());
        let source = [0, 60, 240, 100];
        assert_eq!(graph.filter(&source, Smooth), [100, 100, 100, 113]);
        assert_eq!(graph.filter(&source, Sharpen), [0, 20, 255, 87]);
    }

    #[test]
    fn nonmanifold_fan_and_vertex_only_contacts_share_one_island() {
        let mut mesh = Mesh::plane();
        mesh.positions.extend([Vec3::Y, Vec3::X, Vec3::Z]);
        mesh.triangles.extend([[0, 2, 4], [4, 5, 6]]);
        mesh.validate().unwrap();
        let graph = Neighbors::new(&mesh);
        assert_eq!(graph.ring(0), [1, 2, 3, 4]);
        assert_eq!(graph.ring(4), [0, 2, 5, 6]);
        assert_eq!(graph.faces(0), [0, 1, 2]);
        assert_eq!(graph.faces(4), [2, 3]);
        assert_eq!(graph.island(6), graph.island(1));
    }
}
