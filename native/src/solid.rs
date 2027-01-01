//! Closed-solid operations in a common local coordinate system. Keep the
//! double-precision boolean kernel behind a checked single-precision boundary.
use crate::mesh::Mesh;
use boolmesh::prelude::{Manifold, OpType, compute_boolean};
use glam::{DVec3, Vec3};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

mod check;
#[cfg(test)]
mod tests;

const MAX_INPUT: usize = 16_384;
const MAX_OUTPUT: usize = 2 * MAX_INPUT;
const MAX_SHELLS: usize = 128;
const COMPLEX: &str = "Boolean is too complex. Simplify the meshes or cut in smaller groups.";
const EMPTY: &str = "Boolean would leave an empty mesh. Adjust the cutter.";
const UNSTABLE: &str =
    "Could not resolve this cut cleanly. Offset the cutter or simplify the contact.";
const CLOSED: &str =
    "Boolean requires a closed, consistently wound solid without pinched edges or vertices.";
const THIN: &str = "Boolean geometry has sliver faces. Adjust the cut or increase the spacing.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Difference,
    Union,
    Intersection,
}

impl Operation {
    pub fn label(self) -> &'static str {
        match self {
            Self::Difference => "Difference",
            Self::Union => "Union",
            Self::Intersection => "Intersection",
        }
    }
}

// Weld exact positions, including split OBJ seams and either sign of zero.
// Never snap nearby points indiscriminately across a thin wall.
fn welded(source: &Mesh, limit: usize) -> Result<Mesh, String> {
    if source.triangles.len() > limit || source.positions.len() > limit * 3 {
        return Err(COMPLEX.into());
    }
    source.validate()?;
    let mut vertices = HashMap::with_capacity(source.positions.len());
    let mut mesh = Mesh::default();
    for face in &source.triangles {
        let mapped = face.map(|i| {
            let p = source.positions[i as usize]
                .to_array()
                .map(|x| if x == 0. { 0. } else { x });
            *vertices.entry(p.map(f32::to_bits)).or_insert_with(|| {
                let id = mesh.positions.len() as u32;
                mesh.positions.push(Vec3::from_array(p));
                id
            })
        });
        mesh.triangles.push(mapped);
    }
    Ok(mesh)
}

fn manifold(mesh: &Mesh, origin: DVec3) -> Result<Manifold, String> {
    let positions = mesh
        .positions
        .iter()
        .flat_map(|p| (p.as_dvec3() - origin).to_array())
        .collect::<Vec<_>>();
    let indices = mesh
        .triangles
        .as_flattened()
        .iter()
        .map(|&i| i as usize)
        .collect::<Vec<_>>();
    Manifold::new(&positions, &indices).map_err(|_| CLOSED.into())
}

fn evaluate(a: &Mesh, b: &Mesh, op: Operation) -> Result<Mesh, String> {
    // A common translation keeps the kernel's relative tolerance local even
    // when both operands sit far from the world origin.
    let origin = a.positions[0].as_dvec3();
    let left = manifold(a, origin)?;
    let right = manifold(b, origin)?;
    let operation = match op {
        Operation::Difference => OpType::Subtract,
        Operation::Union => OpType::Add,
        Operation::Intersection => OpType::Intersect,
    };
    let result = compute_boolean(&left, &right, operation)
        .map_err(|e| if e.contains("empty") { EMPTY } else { UNSTABLE })?;
    if result.hs.is_empty() {
        return Err(EMPTY.into());
    }
    if result.hs.len() > MAX_OUTPUT * 3 || result.ps.len() > MAX_OUTPUT * 3 {
        return Err(COMPLEX.into());
    }
    if !result.hs.len().is_multiple_of(3) || !result.is_manifold() {
        return Err(UNSTABLE.into());
    }
    let positions = result
        .ps
        .iter()
        .map(|p| (DVec3::from_array(p.to_array()) + origin).as_vec3())
        .collect();
    let mut triangles = Vec::with_capacity(result.hs.len() / 3);
    for face in result.hs.as_chunks::<3>().0 {
        if face.iter().any(|e| e.tail >= result.ps.len()) {
            return Err(UNSTABLE.into());
        }
        triangles.push(std::array::from_fn(|i| face[i].tail as u32));
    }
    welded(
        &Mesh {
            positions,
            triangles,
        },
        MAX_OUTPUT,
    )
}

pub fn combine(base: &Mesh, cutter: &Mesh, op: Operation) -> Result<Mesh, String> {
    let a = welded(base, MAX_INPUT)?;
    let b = welded(cutter, MAX_INPUT)?;
    let left = check::verify(&a)?;
    let right = check::verify(&b)?;
    if a == b {
        return match op {
            Operation::Difference => Err(EMPTY.into()),
            Operation::Union | Operation::Intersection => Ok(a),
        };
    }
    let overlap = left.high.min(right.high) - left.low.max(right.low);
    if overlap.min_element() <= 0. {
        match op {
            Operation::Difference => return Ok(a),
            Operation::Intersection => return Err(EMPTY.into()),
            Operation::Union if overlap.min_element() < 0. => {
                if left.shells + right.shells > MAX_SHELLS {
                    return Err(COMPLEX.into());
                }
                let mut out = a;
                let offset = out.positions.len() as u32;
                out.positions.extend(b.positions);
                out.triangles
                    .extend(b.triangles.into_iter().map(|f| f.map(|i| i + offset)));
                out.validate()?;
                return Ok(out);
            }
            Operation::Union => {}
        }
    }
    check::budget(&left, &right)?;
    // A failed geometric predicate in the dependency must not unwind through
    // the editor or cause a partial update of the modifier stack.
    let result = std::panic::catch_unwind(|| evaluate(&a, &b, op)).map_err(|_| UNSTABLE)??;
    let volume = check::verify(&result)?.volume;
    let (va, vb) = (left.volume, right.volume);
    let (min, max) = match op {
        Operation::Difference => ((va - vb).max(0.), va),
        Operation::Intersection => (0., va.min(vb)),
        Operation::Union => (va.max(vb), va + vb),
    };
    let slack = max * 1e-5;
    if volume < min - slack || volume > max + slack {
        return Err(UNSTABLE.into());
    }
    Ok(result)
}
