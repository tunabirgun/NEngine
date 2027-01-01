use super::*;
use crate::topology::Action;

fn selected(edges: &[Edge]) -> Selection {
    let mut ids = edges.to_vec();
    ids.sort_unstable();
    Selection {
        mode: Mode::Edge,
        ids: Arc::new(ids),
    }
}

fn verify(mesh: &Mesh, s: &Selection) -> f64 {
    mesh.validate().unwrap();
    assert_eq!(s.mode(), Mode::Edge);
    assert!(!s.is_empty());
    let mut list = Vec::new();
    let mut volume = 0.;
    let mut used = vec![false; mesh.positions.len()];
    for &tri in &mesh.triangles {
        let [a, b, c] = tri.map(|i| {
            used[i as usize] = true;
            mesh.positions[i as usize].as_dvec3()
        });
        volume += a.dot(b.cross(c)) / 6.;
        list.extend(edges(tri));
    }
    assert!(used.into_iter().all(|v| v));
    list.sort_unstable_by_key(|e| key(*e));
    for pair in list.chunk_by(|a, b| key(*a) == key(*b)) {
        assert_eq!(pair.len(), 2);
        assert_eq!(pair[0], [pair[1][1], pair[1][0]]);
    }
    for &edge in s.ids.iter() {
        assert!(list.binary_search_by_key(&edge, |e| key(*e)).is_ok());
    }
    volume
}

fn action(segments: u32) -> Action {
    Action::Bevel {
        width: 0.2,
        segments,
    }
}

#[test]
fn single_edge_cuts_exact_prism_volume() {
    let mut cube = Mesh::cube();
    let mut s = selected(&[[0, 1]]);
    s.apply(&mut cube, action(1)).unwrap();
    let volume = verify(&cube, &s);
    assert!((volume - 7.96).abs() < 1e-6, "{volume}");
    for x in [-1., 1.] {
        for p in [V::new(x, -1., -0.8), V::new(x, -0.8, -1.)] {
            assert!(
                cube.positions
                    .iter()
                    .any(|v| v.as_dvec3().distance(p) < 1e-6)
            );
        }
    }
}

#[test]
fn rounded_setback_lands_on_the_tangent_arc() {
    let mut cube = Mesh::cube();
    let mut s = selected(&[[0, 1]]);
    s.apply(&mut cube, action(6)).unwrap();
    // A 90-degree edge with a 0.2 setback has radius 0.2.
    for x in [-1., 1.] {
        for step in 0..=6 {
            let (sin, cos) = (std::f64::consts::FRAC_PI_2 * step as f64 / 6.).sin_cos();
            let point = V::new(x, -0.8 - 0.2 * sin, -0.8 - 0.2 * cos);
            assert!(
                cube.positions
                    .iter()
                    .any(|p| p.as_dvec3().distance(point) < 1e-6)
            );
        }
    }
    assert!((7.98..7.99).contains(&verify(&cube, &s)));
}

#[test]
fn rounded_cube_edges_share_corner_vertices() {
    for segments in 1..=8 {
        let mut cube = Mesh::cube();
        let mut s = selected(&[]);
        s.all(&cube);
        s.apply(&mut cube, action(segments))
            .unwrap_or_else(|e| panic!("{segments}: {e}"));
        let volume = verify(&cube, &s);
        assert!((7.0..8.).contains(&volume), "{volume}");
    }
}

#[test]
fn sharp_edges_skip_side_seams_and_flat_diagonals() {
    let mut s = selected(&[]);
    s.sharp(&Mesh::cube());
    assert_eq!(s.len(), 12);
    let mut mesh = Mesh::cylinder();
    s.sharp(&mesh);
    assert_eq!(s.len(), 128);
    s.apply(&mut mesh, action(3)).unwrap();
    assert!((5.8..6.27).contains(&verify(&mesh, &s)));
}

#[test]
fn second_edit_after_index_remap() {
    let mut mesh = Mesh::cube();
    let mut s = selected(&[[0, 1]]);
    s.apply(&mut mesh, action(1)).unwrap();
    let opposite = [-1., 1.].map(|x| {
        mesh.positions
            .iter()
            .position(|p| p.as_dvec3() == V::new(x, 1., 1.))
            .unwrap() as u32
    });
    let mut s = selected(&[key(opposite)]);
    s.apply(&mut mesh, action(1)).unwrap();
    assert!((verify(&mesh, &s) - 7.92).abs() < 1e-6);
}

#[test]
fn complexity_limit_stops_before_building_incident_list() {
    let mut mesh = Mesh::cube();
    mesh.triangles.resize(MAX_FACES + 1, mesh.triangles[0]);
    let mut s = selected(&[[0, 1]]);
    let before = (mesh.clone(), s.clone());
    assert_eq!(s.apply(&mut mesh, action(1)).unwrap_err(), LIMIT);
    assert_eq!((mesh, s), before);
}

#[test]
fn adjacent_and_parallel_creases_stay_closed() {
    for list in [
        &[[0, 1], [0, 3]][..],
        &[[0, 1], [2, 3]],
        &[[0, 1], [0, 3], [0, 4]],
    ] {
        let mut cube = Mesh::cube();
        let mut s = selected(list);
        s.apply(&mut cube, action(3)).unwrap();
        let volume = verify(&cube, &s);
        assert!((7.6..8.).contains(&volume), "{volume}");
    }
}

#[test]
fn invalid_bevel_preserves_mesh_and_selection() {
    let expect = |mut mesh: Mesh, mut s: Selection, action: Action| {
        let before = (mesh.clone(), s.clone());
        assert!(s.apply(&mut mesh, action).is_err());
        assert_eq!((mesh, s), before);
    };
    let s = selected(&[[0, 1]]);
    expect(Mesh::plane(), s.clone(), action(1));
    expect(Mesh::cube(), selected(&[[0, 2]]), action(2));
    expect(Mesh::cube(), selected(&[[0, 99]]), action(2));
    expect(Mesh::cube(), s.clone(), action(9));
    let mut all = selected(&[]);
    all.all(&Mesh::cube());
    for segments in [1, 3] {
        expect(
            Mesh::cube(),
            all.clone(),
            Action::Bevel {
                width: 1.,
                segments,
            },
        );
    }
    for width in [0., -1., f32::NAN, 3.] {
        expect(
            Mesh::cube(),
            s.clone(),
            Action::Bevel { width, segments: 2 },
        );
    }
    let mut bad = Mesh::cube();
    bad.triangles[0].swap(0, 1);
    expect(bad, s.clone(), action(2));
    let mut bad = Mesh::cube();
    bad.positions[0] = crate::topology::Vec3::splat(0.2);
    expect(bad, s, action(2));
}

#[test]
fn complete_split_crease_bevels_as_one() {
    let mut cube = Mesh::cube();
    cube.subdivide(false);
    let mut s = selected(&[]);
    s.all(&cube);
    s.apply(&mut cube, action(3)).unwrap();
    assert!((7.5..8.).contains(&verify(&cube, &s)));
}

#[test]
fn cylinder_rim_preserves_the_opposite_end() {
    let mut cylinder = Mesh::cylinder();
    let mut s = selected(
        &(0..64)
            .map(|i| key([65 + i, 65 + (i + 1) % 64]))
            .collect::<Vec<_>>(),
    );
    s.apply(&mut cylinder, action(3)).unwrap();
    let volume = verify(&cylinder, &s);
    assert!((5.9..6.29).contains(&volume));
    assert_eq!(cylinder.positions.iter().filter(|p| p.y == -1.).count(), 65);
}

#[test]
fn untouched_open_island_keeps_triangles_and_coordinates() {
    let mut mesh = Mesh::cube();
    let other = Mesh::plane();
    mesh.positions.extend_from_slice(&other.positions);
    mesh.triangles
        .extend(other.triangles.iter().map(|tri| tri.map(|v| v + 8)));
    let mut s = selected(&[[0, 1]]);
    s.apply(&mut mesh, action(1)).unwrap();
    assert_eq!(&mesh.positions[..4], &other.positions);
    assert_eq!(&mesh.triangles[..2], &other.triangles);
    assert!(s.ids.iter().flatten().all(|i| *i >= 4));
}

#[test]
fn editor_undo_restores_mesh_and_selection_as_one_edit() {
    let mut ed = crate::editor::Editor::new(crate::scene::Scene::empty());
    ed.add("Cube", Mesh::cube(), false);
    ed.state.components = selected(&[[0, 1], [0, 4]]);
    let old = ed.state.clone();
    ed.component_edit(action(4));
    let beveled = ed.state.active().unwrap().mesh.clone();
    assert_ne!(&beveled, &old.active().unwrap().mesh);
    ed.undo();
    assert_eq!(ed.state.components, old.components);
    assert_eq!(ed.state.active().unwrap().mesh, old.active().unwrap().mesh);
    ed.redo();
    assert_eq!(ed.state.active().unwrap().mesh, beveled);
}
