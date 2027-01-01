use super::*;
use Operation::{Difference, Intersection, Union};

fn block(at: Vec3, half: f32) -> Mesh {
    let mut m = Mesh::cube();
    for p in &mut m.positions {
        *p = *p * half + at;
    }
    m
}

fn append(a: &mut Mesh, b: Mesh) {
    let offset = a.positions.len() as u32;
    a.positions.extend(b.positions);
    a.triangles
        .extend(b.triangles.into_iter().map(|f| f.map(|v| v + offset)));
}

// Test the returned f32 mesh directly without invoking the production checks.
fn expect(m: &Mesh, volume: f64) {
    m.validate().unwrap();
    let mut edges = HashMap::new();
    let mut total = 0.;
    let origin = m.positions[0].as_dvec3();
    let mut positions = std::collections::HashSet::new();
    for p in &m.positions {
        assert!(positions.insert(p.to_array().map(|v| if v == 0. { 0 } else { v.to_bits() })));
    }
    for &[a, b, c] in &m.triangles {
        let [p, q, r] = [a, b, c].map(|i| m.positions[i as usize].as_dvec3() - origin);
        total += p.dot(q.cross(r)) / 6.;
        for (x, y) in [(a, b), (b, c), (c, a)] {
            let e = edges.entry((x.min(y), x.max(y))).or_insert((0, 0));
            e.0 += 1;
            e.1 += if x < y { 1 } else { -1 };
        }
    }
    assert!(edges.values().all(|&e| e == (2, 0)));
    assert!(
        (total - volume).abs() < 1e-5 * volume,
        "{total} vs {volume}"
    );
}

#[test]
fn offset_solids_keep_exact_welded_topology_across_repeated_evaluations() {
    let a = Mesh::cube();
    for offset in [Vec3::X, Vec3::new(0.5, -0.75, 1.25)] {
        let b = block(offset, 1.);
        let d = Vec3::splat(2.) - offset.abs();
        let intersection = f64::from(d.x * d.y * d.z);
        for (op, volume) in [
            (Intersection, intersection),
            (Union, 16. - intersection),
            (Difference, 8. - intersection),
        ] {
            let first = combine(&a, &b, op).unwrap();
            expect(&first, volume);
            for _ in 0..3 {
                assert_eq!(combine(&a, &b, op).unwrap(), first);
            }
        }
    }
}

#[test]
fn identical_and_separated_solids_never_leave_empty_meshes() {
    let a = Mesh::cube();
    expect(&combine(&a, &a, Union).unwrap(), 8.);
    expect(&combine(&a, &a, Intersection).unwrap(), 8.);
    assert!(combine(&a, &a, Difference).is_err());
    let b = block(Vec3::X * 3., 1.);
    expect(&combine(&a, &b, Union).unwrap(), 16.);
    expect(&combine(&a, &b, Difference).unwrap(), 8.);
    assert!(combine(&a, &b, Intersection).is_err());
    let mut split = Mesh::default();
    for t in &a.triangles {
        let index = split.positions.len() as u32;
        split.positions.extend(t.map(|i| a.positions[i as usize]));
        split.triangles.push([index, index + 1, index + 2]);
    }
    let result = combine(&split, &b, Difference).unwrap();
    expect(&result, 8.);
    assert_eq!(result.positions.len(), 8);
}

#[test]
fn face_contact_unions_close_but_pinched_contacts_fail() {
    let a = Mesh::cube();
    let face = block(Vec3::X * 2., 1.);
    expect(&combine(&a, &face, Union).unwrap(), 16.);
    for b in [
        face,
        block(Vec3::new(2., 2., 0.), 1.),
        block(Vec3::splat(2.), 1.),
    ] {
        assert!(combine(&a, &b, Intersection).is_err());
        expect(&combine(&a, &b, Difference).unwrap(), 8.);
    }
    for center in [Vec3::new(2., 2., 0.), Vec3::splat(2.)] {
        assert!(combine(&a, &block(center, 1.), Union).is_err());
    }
}

#[test]
fn enclosed_cavity_reverses_only_the_inner_shell_and_can_be_cut_again() {
    let a = Mesh::cube();
    let b = block(Vec3::ZERO, 0.5);
    let hollow = combine(&a, &b, Difference).unwrap();
    expect(&hollow, 7.);
    for t in &hollow.triangles {
        let [p, q, r] = t.map(|i| hollow.positions[i as usize]);
        let outer = p.abs().max_element() > 0.75;
        assert_eq!(p.dot((q - p).cross(r - p)) > 0., outer);
    }
    expect(&combine(&a, &b, Union).unwrap(), 8.);
    expect(&combine(&a, &b, Intersection).unwrap(), 1.);
    assert!(combine(&b, &a, Difference).is_err());
    let half = combine(&hollow, &block(Vec3::X, 1.), Intersection).unwrap();
    expect(&half, 3.5);
}

#[test]
fn cylinder_bore_removes_the_inscribed_polygon_prism() {
    let mut cylinder = Mesh::cylinder();
    for p in &mut cylinder.positions {
        *p *= Vec3::new(0.5, 2., 0.5);
    }
    let prism = 2. * 32. * 0.25 * (std::f64::consts::TAU / 64.).sin();
    let cube = Mesh::cube();
    let bore = combine(&cube, &cylinder, Difference).unwrap();
    expect(&bore, 8. - prism);
    assert_eq!(bore.positions.len() * 2, bore.triangles.len());
    expect(&combine(&cube, &cylinder, Intersection).unwrap(), prism);
    expect(&combine(&cube, &cylinder, Union).unwrap(), 8. + prism);
}

#[test]
fn dense_crossing_arrays_hit_the_contact_budget_before_cutting() {
    let bars = |axis| {
        let mut result = Mesh::default();
        for i in 0..96 {
            let mut bar = Mesh::cube();
            for p in &mut bar.positions {
                p[axis] = p[axis] * 0.25 + i as f32 - 47.5;
                p[1 - axis] *= 48.;
            }
            append(&mut result, bar);
        }
        check::verify(&result).unwrap()
    };
    let x = bars(0usize);
    let y = bars(1usize);
    assert_eq!(check::budget(&x, &y).unwrap_err(), COMPLEX);
}

#[test]
fn validate_standard_curved_operands_and_reject_invalid_geometry() {
    let a = Mesh::cube();
    for m in [
        Mesh::sphere(),
        Mesh::torus(),
        Mesh::rounded_cube(),
        Mesh::icosphere(),
    ] {
        check::verify(&m).unwrap();
    }
    let fail = |m: &Mesh| assert!(combine(&a, m, Difference).is_err());
    fail(&Mesh::plane());
    fail(&Mesh::default());
    let mut b = a.clone();
    b.flip_normals();
    fail(&b);
    b = a.clone();
    b.triangles[0].reverse();
    fail(&b);
    b.triangles[0][0] = u32::MAX;
    fail(&b);
    b = a.clone();
    b.positions[0].x = f32::INFINITY;
    fail(&b);
    b = a.clone();
    b.triangles.push(b.triangles[0]);
    fail(&b);
    b = a.clone();
    append(&mut b, block(Vec3::splat(2.), 1.));
    fail(&b);
    b = a.clone();
    append(&mut b, block(Vec3::new(0.2, 0.3, 0.4), 1.));
    fail(&b);
    b = a.clone();
    append(&mut b, block(Vec3::ZERO, 0.5));
    fail(&b);
    b = a.clone();
    for p in &mut b.positions {
        p.y *= 1e-10;
    }
    fail(&b);
    b = a.clone();
    b.triangles.resize(MAX_INPUT + 1, [0, 1, 2]);
    assert_eq!(combine(&a, &b, Union).unwrap_err(), COMPLEX);
}
