use super::*;

#[test]
fn planar_region_has_one_rim() {
    let mut mesh = Mesh::cube();
    let mut selection = Selection::default();
    selection.pick(&mesh, 2, Vec3::Y, false);
    selection.planar(&mesh);
    assert_eq!(selection.len(), 2);
    selection.apply(&mut mesh, Action::Extrude(0.5)).unwrap();
    assert_eq!(mesh.positions.len(), 12);
    assert_eq!(mesh.triangles.len(), 20);
    assert_eq!(selection.center(&mesh), Some(Vec3::Y * 1.5));
}

fn two_planes() -> Mesh {
    let mut mesh = Mesh::plane();
    let other = Mesh::plane();
    mesh.positions
        .extend(other.positions.into_iter().map(|p| p + Vec3::X * 4.));
    mesh.triangles
        .extend(other.triangles.into_iter().map(|tri| tri.map(|v| v + 4)));
    mesh
}

fn closed(mesh: &Mesh) {
    mesh.validate().unwrap();
    let mut used = vec![false; mesh.positions.len()];
    let mut directed: Vec<_> = mesh.triangles.iter().copied().flat_map(edges).collect();
    directed.sort_unstable_by_key(|&e| key(e));
    for group in directed.chunk_by(|&a, &b| key(a) == key(b)) {
        assert_eq!(group.len(), 2);
        let [a, b] = group[0];
        assert_eq!(group[1], [b, a]);
        used[a as usize] = true;
        used[b as usize] = true;
    }
    assert!(used.into_iter().all(|u| u));
}

#[test]
fn pick_toggle_and_overlay_use_welded_indices() {
    let mesh = Mesh::plane();
    let mut s = Selection::default();
    s.set_mode(Mode::Vertex);
    s.pick(&mesh, 0, mesh.positions[0], false);
    assert_eq!(
        s.overlay(&mesh).next(),
        Some(Overlay::Vertex(mesh.positions[0]))
    );
    let snapshot = s.clone();
    s.pick(&mesh, 1, mesh.positions[0], true);
    assert!(s.is_empty());
    assert_eq!(snapshot.len(), 1);
    s.set_mode(Mode::Edge);
    s.pick(&mesh, 0, Vec3::ZERO, false);
    assert_eq!(
        s.overlay(&mesh).next(),
        Some(Overlay::Edge([mesh.positions[0], mesh.positions[2]]))
    );
    s.pick(&mesh, 1, Vec3::ZERO, true);
    assert!(s.is_empty());
    s.set_mode(Mode::Face);
    s.pick(&mesh, 1, Vec3::ZERO, false);
    assert_eq!(
        s.overlay(&mesh).next(),
        Some(Overlay::Face(
            mesh.triangles[1].map(|v| mesh.positions[v as usize])
        ))
    );
}

#[test]
fn ring_and_linked_respect_mode_and_islands() {
    let mesh = two_planes();
    for (mode, first_ring, island) in [(Mode::Vertex, 3, 4), (Mode::Edge, 4, 5), (Mode::Face, 2, 2)]
    {
        let mut s = Selection::default();
        s.set_mode(mode);
        let p = if mode == Mode::Edge {
            -Vec3::X
        } else {
            mesh.positions[3]
        };
        s.pick(&mesh, 0, p, false);
        s.grow(&mesh);
        assert_eq!(s.len(), first_ring);
        s.linked(&mesh);
        assert_eq!(s.len(), island);
        s.all(&mesh);
        assert_eq!(s.len(), island * 2);
        s.clear();
        assert!(s.is_empty());
    }
    let mesh = Mesh::cube();
    let mut s = Selection::default();
    s.pick(&mesh, 0, Vec3::ZERO, false);
    s.grow(&mesh);
    assert_eq!(s.len(), 4);
    s.shrink(&mesh);
    assert_eq!(s.len(), 1);
}

#[test]
fn transforms_keep_pivot_and_unselected_vertices() {
    let mut mesh = Mesh::plane();
    let mut s = Selection::default();
    s.set_mode(Mode::Edge);
    s.pick(&mesh, 0, -Vec3::X, false);
    s.apply(&mut mesh, Action::Scale(0.5)).unwrap();
    s.apply(&mut mesh, Action::ScaleAxes(Vec3::new(1., 1., 0.5)))
        .unwrap();
    assert_eq!(mesh.positions[0], Vec3::new(-1., 0., -0.25));
    s.apply(
        &mut mesh,
        Action::Rotate(glam::Quat::from_rotation_x(std::f32::consts::FRAC_PI_2)),
    )
    .unwrap();
    assert_eq!(s.center(&mesh), Some(-Vec3::X));
    s.apply(&mut mesh, Action::Translate(Vec3::Y)).unwrap();
    assert_eq!(s.center(&mesh), Some(Vec3::Y - Vec3::X));
    assert_eq!(mesh.positions[1], Mesh::plane().positions[1]);
    let mut mesh = Mesh::cube();
    s.set_mode(Mode::Face);
    s.pick(&mesh, 2, Vec3::Y, false);
    s.planar(&mesh);
    s.apply(&mut mesh, Action::Offset(0.5)).unwrap();
    assert_eq!(s.center(&mesh), Some(Vec3::Y * 1.5));
    closed(&mesh);
}

#[test]
fn inset_then_extrude_keeps_interior_and_disconnected_caps() {
    let mut mesh = Mesh::cube();
    mesh.subdivide(false);
    let mut s = Selection::default();
    s.pick(&mesh, 0, -Vec3::Y, false);
    s.pick(&mesh, 8, Vec3::Y, true);
    s.planar(&mesh);
    assert_eq!(s.len(), 16);
    s.apply(&mut mesh, Action::Inset(0.25)).unwrap();
    s.apply(&mut mesh, Action::Extrude(0.5)).unwrap();
    assert_eq!(s.len(), 16);
    for item in s.overlay(&mesh) {
        let Overlay::Face(points) = item else {
            panic!()
        };
        for p in points {
            assert_eq!(p.y.abs(), 1.5);
            assert!(p.x.abs() <= 0.75 && p.z.abs() <= 0.75);
        }
    }
    closed(&mesh);
}

#[test]
fn split_faces_repairs_unselected_neighbors() {
    let mut mesh = Mesh::cube();
    let mut s = Selection::default();
    s.pick(&mesh, 0, -Vec3::Y, false);
    s.apply(&mut mesh, Action::Split).unwrap();
    assert_eq!(mesh.positions.len(), 11);
    assert_eq!(mesh.triangles.len(), 18);
    assert_eq!(s.len(), 4);
    closed(&mesh);
}

#[test]
fn split_every_combination_of_triangle_edges() {
    for mask in 1..8u32 {
        let mut mesh = Mesh::cube();
        let mut s = Selection::default();
        s.set_mode(Mode::Edge);
        for (i, [a, b]) in edges(mesh.triangles[0]).into_iter().enumerate() {
            if mask & (1 << i) != 0 {
                let p = (mesh.positions[a as usize] + mesh.positions[b as usize]) * 0.5;
                s.pick(&mesh, 0, p, true);
            }
        }
        let cuts = mask.count_ones() as usize;
        s.apply(&mut mesh, Action::Split).unwrap();
        assert_eq!(mesh.positions.len(), 8 + cuts);
        assert_eq!(mesh.triangles.len(), 12 + 2 * cuts);
        assert_eq!(s.len(), 2 * cuts);
        closed(&mesh);
    }
}

#[test]
fn bridge_then_flip_preserves_winding() {
    let mut mesh = two_planes();
    let mut s = Selection::default();
    s.set_mode(Mode::Edge);
    s.pick(&mesh, 1, Vec3::X, false);
    s.pick(&mesh, 2, Vec3::X * 3., true);
    s.apply(&mut mesh, Action::Bridge).unwrap();
    assert_eq!(mesh.triangles.len(), 6);
    let diagonal = s.clone();
    s.apply(&mut mesh, Action::Flip).unwrap();
    assert_ne!(diagonal, s);
    assert!(mesh.normals().iter().all(|n| n.dot(Vec3::Y) > 0.99));
    s.linked(&mesh);
    assert_eq!(s.len(), 13);
}

#[test]
fn bridge_requires_a_gap() {
    let mut mesh = Mesh::plane();
    let mut s = Selection::default();
    s.set_mode(Mode::Edge);
    s.pick(&mesh, 0, -Vec3::X, false);
    s.pick(&mesh, 1, Vec3::X, true);
    assert!(s.apply(&mut mesh, Action::Bridge).is_err());
    assert_eq!(mesh, Mesh::plane());
}

#[test]
fn deleting_an_island_compacts_vertices_and_clears_selection() {
    let mut mesh = two_planes();
    let mut s = Selection::default();
    s.pick(&mesh, 0, Vec3::ZERO, false);
    s.linked(&mesh);
    s.apply(&mut mesh, Action::Delete).unwrap();
    assert_eq!(mesh.positions.len(), 4);
    assert_eq!(mesh.triangles.len(), 2);
    assert!(mesh.positions.iter().all(|p| p.x >= 3.));
    assert!(s.is_empty());
}

#[test]
fn deletion_removes_incident_faces_and_preserves_the_other_island() {
    for mode in [Mode::Vertex, Mode::Edge] {
        let mut mesh = two_planes();
        let mut selection = Selection::default();
        selection.set_mode(mode);
        let target = if mode == Mode::Vertex {
            mesh.positions[0]
        } else {
            Vec3::ZERO
        };
        selection.pick(&mesh, 0, target, false);
        selection.apply(&mut mesh, Action::Delete).unwrap();
        assert_eq!(mesh.triangles.len(), 2);
        assert_eq!(mesh.positions.len(), 4);
        assert!(mesh.positions.iter().all(|p| p.x >= 3.));
        assert_eq!(selection.mode(), mode);
        assert!(selection.is_empty());
        selection.all(&mesh);
        let saved = mesh.clone();
        assert!(selection.apply(&mut mesh, Action::Delete).is_err());
        assert_eq!(mesh, saved);
    }
}
#[test]
fn invalid_edits_are_atomic() {
    let mut mesh = Mesh::cube();
    let mut s = Selection::default();
    s.all(&mesh);
    let original = mesh.clone();
    let selected = s.clone();
    for action in [
        Action::Delete,
        Action::Inset(0.1),
        Action::Extrude(1.),
        Action::Scale(0.),
        Action::Translate(Vec3::NAN),
        Action::Flip,
        Action::Bridge,
    ] {
        assert!(s.apply(&mut mesh, action).is_err());
        assert_eq!(mesh, original);
        assert_eq!(s, selected);
    }
    let mut mesh = Mesh::plane();
    let saved = mesh.clone();
    assert!(s.apply(&mut mesh, Action::Split).is_err());
    s.set_mode(Mode::Vertex);
    s.pick(&mesh, 0, mesh.positions[0], false);
    assert!(s.apply(&mut mesh, Action::Translate(2. * Vec3::X)).is_err());
    assert_eq!(mesh, saved);
}
