use super::{Groups, Mesh, Mode, Selection, Triangle};

#[derive(Debug, Default)]
pub struct Part {
    pub mesh: Mesh,
    /// Original vertex index for each output position, for UVs and paint.
    pub source: Vec<usize>,
}

const UNUSED: u32 = u32::MAX;
const ORPHANS: &str = "Remove unused vertices before separating this mesh";
const TOO_MANY: &str = "Separating this mesh would exceed the object limit";

impl Part {
    fn push(&mut self, mesh: &Mesh, triangle: Triangle, remap: &mut [u32]) {
        let local = triangle.map(|index| {
            let i = index as usize;
            if remap[i] == UNUSED {
                remap[i] = self.source.len() as u32;
                self.source.push(i);
                self.mesh.positions.push(mesh.positions[i]);
            }
            remap[i]
        });
        self.mesh.triangles.push(local);
    }
}

/// With a face selection, return the remainder followed by the selected patch.
/// Otherwise separate vertex-connected parts in order of their first triangle.
/// The limit counts all output objects, including the original.
pub fn partition(
    mesh: &Mesh,
    faces: Option<&Selection>,
    limit: usize,
) -> Result<Vec<Part>, String> {
    if limit < 2 {
        return Err(TOO_MANY.into());
    }
    mesh.validate()?;
    let vertices = mesh.positions.len();
    if let Some(faces) = faces {
        if faces.mode() != Mode::Face || faces.is_empty() {
            return Err("Select faces to separate".into());
        }
        let mut selected = vec![false; mesh.triangles.len()];
        for &[a, b] in faces.ids.iter() {
            let Some(flag) = selected.get_mut(a as usize) else {
                return Err("Select faces again on the current mesh".into());
            };
            if a != b || *flag {
                return Err("Invalid face selection".into());
            }
            *flag = true;
        }
        if faces.len() == mesh.triangles.len() {
            return Err("Leave at least one face on the original mesh".into());
        }
        // Shared boundary vertices get one copy on each side of the cut.
        let mut maps = [vec![UNUSED; vertices], vec![UNUSED; vertices]];
        let mut parts = vec![Part::default(), Part::default()];
        for (&triangle, chosen) in mesh.triangles.iter().zip(selected) {
            let side = usize::from(chosen);
            parts[side].push(mesh, triangle, &mut maps[side]);
        }
        if (0..vertices).any(|i| maps[0][i] == UNUSED && maps[1][i] == UNUSED) {
            return Err(ORPHANS.into());
        }
        return Ok(parts);
    }

    let mut groups = Groups::new(vertices);
    for &[a, b, c] in &mesh.triangles {
        groups.join(a, b);
        groups.join(a, c);
    }
    // No vertex belongs to two loose parts. One remap serves every part.
    let mut remap = vec![UNUSED; vertices];
    let mut owner = vec![UNUSED; vertices];
    let mut parts = Vec::new();
    for &triangle in &mesh.triangles {
        let slot = &mut owner[groups.root(triangle[0] as usize)];
        if *slot == UNUSED {
            if parts.len() == limit {
                return Err(TOO_MANY.into());
            }
            *slot = parts.len() as u32;
            parts.push(Part::default());
        }
        parts[*slot as usize].push(mesh, triangle, &mut remap);
    }
    if remap.contains(&UNUSED) {
        return Err(ORPHANS.into());
    }
    if parts.len() < 2 {
        return Err("This mesh is already one connected part".into());
    }
    Ok(parts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec3;

    fn original_faces(part: &Part, input: &Mesh) -> Vec<Triangle> {
        part.mesh.validate().unwrap();
        assert_eq!(part.source.len(), part.mesh.positions.len());
        for (i, &source) in part.source.iter().enumerate() {
            assert_eq!(part.mesh.positions[i], input.positions[source]);
        }
        part.mesh
            .triangles
            .iter()
            .map(|tri| tri.map(|i| part.source[i as usize] as u32))
            .collect()
    }

    #[test]
    fn loose_parts_follow_index_connectivity_and_triangle_order() {
        // Two overlapping surfaces. The first and last triangles share
        // only a vertex, while the middle one has its own indices.
        let mesh = Mesh {
            positions: vec![
                Vec3::ZERO,
                Vec3::X,
                Vec3::Y,
                Vec3::ZERO,
                Vec3::X,
                Vec3::Y,
                Vec3::NEG_X,
                Vec3::NEG_Y,
            ],
            triangles: vec![[3, 4, 5], [0, 1, 2], [3, 6, 7]],
        };
        let parts = partition(&mesh, None, 2).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].source, [3, 4, 5, 6, 7]);
        assert_eq!(original_faces(&parts[0], &mesh), [[3, 4, 5], [3, 6, 7]]);
        assert_eq!(original_faces(&parts[1], &mesh), [[0, 1, 2]]);
    }

    #[test]
    fn face_partition_duplicates_only_the_shared_rim() {
        let mesh = Mesh::cube();
        let mut selection = Selection::default();
        selection.pick(&mesh, 2, Vec3::Y, false);
        selection.planar(&mesh);
        let parts = partition(&mesh, Some(&selection), 2).unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].source.len(), 8);
        assert_eq!(parts[1].source.len(), 4);
        let mut remainder = mesh.triangles.clone();
        let selected = remainder.drain(2..4).collect::<Vec<_>>();
        assert_eq!(original_faces(&parts[0], &mesh), remainder);
        assert_eq!(original_faces(&parts[1], &mesh), selected);
    }

    #[test]
    fn rejects_stale_or_ambiguous_selections_and_unrepresented_vertices() {
        let mut mesh = Mesh::plane();
        let mut selection = Selection::default();
        assert!(partition(&mesh, None, 2).is_err());
        assert!(partition(&mesh, Some(&selection), 2).is_err());
        selection.all(&mesh);
        assert!(partition(&mesh, Some(&selection), 2).is_err());
        selection.pick(&Mesh::cube(), 8, Vec3::ZERO, false);
        assert!(partition(&mesh, Some(&selection), 2).is_err());
        selection.set_mode(Mode::Edge);
        selection.pick(&mesh, 0, mesh.positions[0], false);
        assert!(partition(&mesh, Some(&selection), 2).is_err());
        selection.set_mode(Mode::Face);
        selection.pick(&mesh, 0, Vec3::ZERO, false);
        assert_eq!(partition(&mesh, Some(&selection), 1).unwrap_err(), TOO_MANY);
        mesh.positions.push(Vec3::ZERO);
        assert_eq!(partition(&mesh, None, 2).unwrap_err(), ORPHANS);
        assert_eq!(partition(&mesh, Some(&selection), 2).unwrap_err(), ORPHANS);
        mesh.triangles[0][0] = u32::MAX;
        assert!(partition(&mesh, None, 2).is_err());
        assert!(partition(&mesh, Some(&selection), 2).is_err());
    }

    #[test]
    fn loose_part_limit_includes_the_first_object() {
        let mut mesh = Mesh::default();
        for i in 0..1024 {
            mesh.positions.extend([Vec3::ZERO, Vec3::X, Vec3::Y]);
            mesh.triangles.push([3 * i, 3 * i + 1, 3 * i + 2]);
        }
        assert_eq!(partition(&mesh, None, 1023).unwrap_err(), TOO_MANY);
        let parts = partition(&mesh, None, 1024).unwrap();
        assert_eq!(parts.len(), 1024);
        for (i, part) in parts.iter().enumerate() {
            assert_eq!(original_faces(part, &mesh), [mesh.triangles[i]]);
        }
    }
}
