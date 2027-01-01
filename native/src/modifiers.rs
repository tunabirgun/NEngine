use crate::mesh::{MAX_TRIANGLES, MAX_VERTICES, Mesh};
use crate::{
    scene::{Object, Transform},
    solid::{self, Operation},
};
use eframe::egui::{Button, DragValue, Ui};
use glam::Vec3;
use std::sync::Arc;
mod boolean;
pub use boolean::boolean_snapshot;
use serde::{Deserialize, Serialize};

const MAX_STACK: usize = 16;
const MAX_COPIES: u32 = 256;
const MAX_LEVELS: u32 = 5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Modifier {
    Boolean {
        op: Operation,
        cutter: Arc<Mesh>,
        name: String,
        offset: Vec3,
        rotation: Vec3,
        scale: Vec3,
    },
    Array {
        count: u32,
        delta: Vec3,
    },
    Twist {
        degrees: f32,
    },
    Bend {
        degrees: f32,
    },
    Taper {
        factor: f32,
    },
    Mirror {
        axis: usize,
    },
    Solidify {
        thickness: f32,
    },
    Subdivide {
        levels: u32,
    },
}

impl Modifier {
    fn name(&self) -> &'static str {
        match self {
            Self::Boolean { .. } => "Boolean",
            Self::Array { .. } => "Array",
            Self::Twist { .. } => "Twist",
            Self::Bend { .. } => "Bend",
            Self::Taper { .. } => "Taper",
            Self::Mirror { .. } => "Mirror copy",
            Self::Solidify { .. } => "Solidify",
            Self::Subdivide { .. } => "Subdivision",
        }
    }

    fn apply(&self, mesh: &mut Mesh) -> Result<(), String> {
        match *self {
            Self::Boolean {
                op,
                ref cutter,
                ref name,
                offset,
                rotation,
                scale,
            } => {
                let transform = Transform {
                    position: offset,
                    rotation,
                    scale,
                };
                let operand = boolean::positioned(cutter, name, transform)?;
                *mesh = solid::combine(mesh, &operand, op)?;
            }
            Self::Array { count, delta } => {
                if !(1..=MAX_COPIES).contains(&count)
                    || !delta.is_finite()
                    || (count > 1 && delta == Vec3::ZERO)
                {
                    return Err("Choose 1–256 copies and a finite spacing between copies".into());
                }
                copies(mesh, count as usize, false, |p, i| p + delta * i as f32)?;
            }
            Self::Mirror { axis } => {
                if axis >= 3 {
                    return Err("Select the X, Y or Z mirror axis".into());
                }
                let plane = mesh
                    .positions
                    .iter()
                    .map(|p| p[axis])
                    .fold(f32::NEG_INFINITY, f32::max);
                if mesh.positions.iter().all(|p| p[axis] == plane) {
                    return Err("The mesh has no depth on the mirror axis".into());
                }
                copies(mesh, 2, true, |mut p, _| {
                    p[axis] = plane + (plane - p[axis]);
                    p
                })?;
            }
            Self::Twist { .. } | Self::Bend { .. } | Self::Taper { .. } => self.deform(mesh)?,
            Self::Solidify { thickness } => solidify(mesh, thickness)?,
            Self::Subdivide { levels } => {
                if !(1..=MAX_LEVELS).contains(&levels) {
                    return Err("Choose 1–5 subdivision levels".into());
                }
                if mesh.triangles.len() > MAX_TRIANGLES / 4usize.pow(levels) {
                    return Err("Subdivision would exceed the triangle limit".into());
                }
                for _ in 0..levels {
                    let edges = edge_counts(mesh)?.0;
                    let positions = mesh.positions.len() + edges;
                    let faces = mesh.triangles.len() * 4;
                    check_size(positions, faces)?;
                    mesh.subdivide(true);
                    if mesh.positions.len() != positions || mesh.triangles.len() != faces {
                        return Err(
                            "Cannot subdivide this topology without collapsing faces".into()
                        );
                    }
                }
            }
        }
        mesh.validate()
    }

    fn deform(&self, mesh: &mut Mesh) -> Result<(), String> {
        let (base, top) = mesh
            .positions
            .iter()
            .fold((f32::INFINITY, f32::NEG_INFINITY), |(lo, hi), p| {
                (lo.min(p.y), hi.max(p.y))
            });
        let height = top - base;
        if !height.is_finite() || height <= 0. {
            return Err("The mesh needs height along local Y".into());
        }
        match *self {
            Self::Taper { factor } if (-0.99..=10.).contains(&factor) => {
                for p in &mut mesh.positions {
                    let scale = 1. + factor * ((p.y - base) / height);
                    p.x *= scale;
                    p.z *= scale;
                }
            }
            Self::Twist { degrees } if degrees.abs() <= 3600. => {
                let angle = degrees.to_radians();
                for p in &mut mesh.positions {
                    let (s, c) = (angle * ((p.y - base) / height)).sin_cos();
                    (p.x, p.z) = (p.x * c + p.z * s, p.z * c - p.x * s);
                }
            }
            Self::Bend { degrees } if degrees.abs() <= 360. => {
                if degrees == 0. {
                    return Ok(());
                }
                // Map the Y axis to a constant-curvature arc. The half-angle
                // identity avoids subtracting almost-equal cosines at small bends.
                let curvature = f64::from(degrees).to_radians() / f64::from(height);
                for p in &mut mesh.positions {
                    let x = f64::from(p.x);
                    if x * curvature >= 1. {
                        return Err(
                            "Reduce the angle to avoid folding the inside of the bend".into()
                        );
                    }
                    let angle = curvature * f64::from(p.y - base);
                    let (s, c) = angle.sin_cos();
                    p.x = (x * c + 2. * (0.5 * angle).sin().powi(2) / curvature) as f32;
                    p.y = (f64::from(base) + s * (curvature.recip() - x)) as f32;
                }
            }
            _ => return Err("Deformation parameter is outside its supported range".into()),
        }
        Ok(())
    }
}

pub fn evaluate(base: &Mesh, stack: &[Modifier]) -> Result<Mesh, String> {
    if stack.len() > MAX_STACK {
        return Err(format!("Use at most {MAX_STACK} modifiers per mesh"));
    }
    base.validate()?;
    let mut mesh = base.clone();
    for (i, modifier) in stack.iter().enumerate() {
        modifier
            .apply(&mut mesh)
            .map_err(|e| format!("Modifier {} ({}): {e}", i + 1, modifier.name()))?;
    }
    Ok(mesh)
}

fn check_size(vertices: usize, faces: usize) -> Result<(), String> {
    if vertices > MAX_VERTICES || faces > MAX_TRIANGLES {
        return Err("Result would exceed the mesh vertex or triangle limit".into());
    }
    Ok(())
}

fn copies(
    mesh: &mut Mesh,
    count: usize,
    reverse: bool,
    map: impl Fn(Vec3, usize) -> Vec3,
) -> Result<(), String> {
    let n = mesh.positions.len();
    let f = mesh.triangles.len();
    check_size(n * count, f * count)?;
    mesh.positions.reserve_exact(n * (count - 1));
    mesh.triangles.reserve_exact(f * (count - 1));
    for i in 1..count {
        for j in 0..n {
            mesh.positions.push(map(mesh.positions[j], i));
        }
        for j in 0..f {
            let mut face = mesh.triangles[j].map(|k| k + (n * i) as u32);
            if reverse {
                face.swap(1, 2);
            }
            mesh.triangles.push(face);
        }
    }
    Ok(())
}

/// Return the number of distinct edges and the directed boundary in a stable order.
fn edge_counts(mesh: &Mesh) -> Result<(usize, Vec<[u32; 2]>), String> {
    let key = |[a, b]: [u32; 2]| [a.min(b), a.max(b)];
    let mut edges = Vec::with_capacity(mesh.triangles.len() * 3);
    for &[a, b, c] in &mesh.triangles {
        edges.extend([[a, b], [b, c], [c, a]]);
    }
    edges.sort_unstable_by_key(|&e| key(e));
    let mut count = 0;
    let mut rim = Vec::new();
    let mut has_outgoing = vec![false; mesh.positions.len()];
    for group in edges.chunk_by(|&a, &b| key(a) == key(b)) {
        count += 1;
        match group {
            [one] => {
                if std::mem::replace(&mut has_outgoing[one[0] as usize], true) {
                    return Err("A vertex joins multiple open boundaries".into());
                }
                rim.push(*one);
            }
            [a, b] if a[0] != b[0] => {}
            [_, _] => return Err("Adjacent faces must have consistent winding".into()),
            _ => return Err("An edge belongs to more than two faces".into()),
        }
    }
    Ok((count, rim))
}

fn solidify(mesh: &mut Mesh, thickness: f32) -> Result<(), String> {
    if !thickness.is_finite() || thickness == 0. {
        return Err("Thickness must be finite and nonzero".into());
    }
    let n = mesh.positions.len();
    let f = mesh.triangles.len();
    check_size(2 * n, 2 * f)?;
    let (_, rim) = edge_counts(mesh)?;
    check_size(2 * n, 2 * (f + rim.len()))?;
    let normals = mesh.normals();
    mesh.positions.reserve_exact(n);
    mesh.triangles.reserve_exact(f + 2 * rim.len());
    for (i, normal) in normals.into_iter().enumerate() {
        let source = mesh.positions[i];
        let offset = source - normal * thickness;
        if offset == source || !offset.is_finite() {
            return Err("Check thickness and remove vertices without a surface normal".into());
        }
        mesh.positions.push(offset);
    }
    let offset = n as u32;
    for i in 0..f {
        let [a, b, c] = mesh.triangles[i];
        let face_normal = |start: u32| {
            let [p, q, r] = [a, b, c].map(|j| mesh.positions[(j + start) as usize]);
            (q - p).cross(r - p).normalize_or_zero()
        };
        if face_normal(0).dot(face_normal(offset)) <= 0. {
            return Err("Reduce thickness to keep the offset faces from inverting".into());
        }
        mesh.triangles.push([a + offset, c + offset, b + offset]);
    }
    for [a, b] in rim {
        mesh.triangles
            .extend([[b, a, a + offset], [b, a + offset, b + offset]]);
    }
    if thickness < 0. {
        mesh.flip_normals();
    }
    Ok(())
}

pub fn edit_stack(ui: &mut Ui, stack: &mut Vec<Modifier>) -> bool {
    let mut changed = false;
    ui.add_enabled_ui(stack.len() < MAX_STACK, |ui| {
        ui.menu_button("+ Add modifier", |ui| {
            for modifier in [
                Modifier::Array {
                    count: 2,
                    delta: Vec3::X * 2.3,
                },
                Modifier::Mirror { axis: 0 },
                Modifier::Subdivide { levels: 1 },
                Modifier::Solidify { thickness: 0.08 },
                Modifier::Bend { degrees: 35. },
                Modifier::Twist { degrees: 45. },
                Modifier::Taper { factor: -0.4 },
            ] {
                if ui.button(modifier.name()).clicked() {
                    stack.push(modifier);
                    changed = true;
                    ui.close();
                }
            }
        });
    });
    let mut action = None;
    let len = stack.len();
    for (i, m) in stack.iter_mut().enumerate() {
        ui.push_id(("modifier", i), |ui| {
            ui.separator();
            ui.horizontal_wrapped(|ui| {
                ui.strong(m.name());
                if ui.add_enabled(i > 0, Button::new("Up").small()).clicked() {
                    action = Some((i, Some(i - 1)));
                }
                if ui
                    .add_enabled(i + 1 < len, Button::new("Down").small())
                    .clicked()
                {
                    action = Some((i, Some(i + 1)));
                }
                if ui.small_button("Remove").clicked() {
                    action = Some((i, None));
                }
            });
            match m {
                Modifier::Boolean {
                    op,
                    name,
                    offset,
                    rotation,
                    scale,
                    ..
                } => {
                    changed |= boolean::controls(ui, op, name, offset, rotation, scale);
                }
                Modifier::Array { count, delta } => {
                    changed |= ui
                        .add(
                            DragValue::new(count)
                                .prefix("Copies ")
                                .range(1..=MAX_COPIES),
                        )
                        .changed();
                    ui.horizontal(|ui| {
                        let width = ((ui.available_width() - 2. * ui.spacing().item_spacing.x)
                            / 3.)
                            .floor();
                        for (j, axis) in ["X ", "Y ", "Z "].into_iter().enumerate() {
                            changed |= ui
                                .add_sized(
                                    [width, 25.],
                                    DragValue::new(&mut delta[j]).prefix(axis).speed(0.02),
                                )
                                .changed();
                        }
                    });
                }
                Modifier::Twist { degrees } => changed |= angle(ui, degrees, 3600.),
                Modifier::Bend { degrees } => changed |= angle(ui, degrees, 360.),
                Modifier::Taper { factor } => {
                    changed |= ui
                        .add(
                            DragValue::new(factor)
                                .prefix("Taper ")
                                .speed(0.01)
                                .range(-0.99..=10.),
                        )
                        .on_hover_text(
                            "Change at the top along local Y. A value of −0.5 halves the radius.",
                        )
                        .changed()
                }
                Modifier::Mirror { axis } => {
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Across edge");
                        for (idx, name) in ["+X", "+Y", "+Z"].into_iter().enumerate() {
                            changed |= ui.selectable_value(axis, idx, name).changed();
                        }
                    });
                }
                Modifier::Solidify { thickness } => {
                    changed |= ui
                        .add(DragValue::new(thickness).prefix("Thickness ").speed(0.005))
                        .on_hover_text(
                            "Positive values offset inward. Negative values offset outward.",
                        )
                        .changed()
                }
                Modifier::Subdivide { levels } => {
                    changed |= ui
                        .add(
                            DragValue::new(levels)
                                .prefix("Smooth levels ")
                                .range(1..=MAX_LEVELS),
                        )
                        .changed()
                }
            }
        });
    }
    if let Some((i, target)) = action {
        if let Some(j) = target {
            stack.swap(i, j);
        } else {
            stack.remove(i);
        }
        changed = true;
    }
    changed
}

fn angle(ui: &mut Ui, value: &mut f32, limit: f32) -> bool {
    ui.add(
        DragValue::new(value)
            .prefix("Angle ")
            .suffix("°")
            .range(-limit..=limit)
            .speed(0.5),
    )
    .on_hover_text("Measured from the base along local Y. Subdivide first for a smoother result.")
    .changed()
}

#[cfg(test)]
mod tests {
    use super::{Modifier::*, *};

    fn assert_closed(mesh: &Mesh) -> f32 {
        let (_, rim) = edge_counts(mesh).unwrap();
        assert!(rim.is_empty());
        mesh.triangles
            .iter()
            .map(|face| {
                let [a, b, c] = face.map(|i| mesh.positions[i as usize]);
                a.dot(b.cross(c)) / 6.
            })
            .sum()
    }

    #[test]
    fn evaluates_in_stack_order_without_touching_source() {
        let base = Mesh::cube();
        let array = Array {
            count: 3,
            delta: Vec3::new(3., 0., 2.),
        };
        let twist = Twist { degrees: 90. };
        let first = evaluate(&base, &[array.clone(), twist.clone()]).unwrap();
        let second = evaluate(&base, &[twist, array]).unwrap();
        assert_ne!(first, second);
        assert_eq!(second.positions.len(), 24);
        assert_eq!(second.triangles.len(), 36);
        assert_eq!(
            second.positions[16] - second.positions[0],
            Vec3::new(6., 0., 4.)
        );
        assert!(second.positions[4].abs_diff_eq(Vec3::new(-1., 1., 1.), 1e-5));
        assert_eq!(base, Mesh::cube());
        assert_eq!(evaluate(&base, &[]).unwrap(), base);
    }

    #[test]
    fn base_is_fixed_during_taper_and_both_bend_directions() {
        let base = Mesh::cube();
        let taper = evaluate(&base, &[Taper { factor: -0.5 }]).unwrap();
        assert_eq!(&taper.positions[..4], &base.positions[..4]);
        assert_eq!(taper.positions[4], Vec3::new(-0.5, 1., -0.5));
        let radius = 4. / std::f32::consts::PI;
        for sign in [-1., 1.] {
            let bent = evaluate(
                &base,
                &[Bend {
                    degrees: 90. * sign,
                }],
            )
            .unwrap();
            assert_eq!(&bent.positions[..4], &base.positions[..4]);
            assert!(
                bent.positions[4]
                    .abs_diff_eq(Vec3::new(sign * radius, radius - 1. + sign, -1.), 1e-5)
            );
        }
        assert_eq!(evaluate(&base, &[Bend { degrees: 0. }]).unwrap(), base);
    }

    #[test]
    fn reflected_copy_preserves_orientation() {
        for axis in 0..3 {
            let output = evaluate(&Mesh::cube(), &[Mirror { axis }]).unwrap();
            assert_eq!(output.positions.len(), 16);
            assert_eq!(output.positions[8][axis], 3.);
            assert!((assert_closed(&output) - 16.).abs() < 1e-4);
        }
    }

    #[test]
    fn solidify_closes_only_the_boundary_and_orients_both_signs() {
        for thickness in [0.25, -0.25] {
            let stack = [Solidify { thickness }];
            let slab = evaluate(&Mesh::plane(), &stack).unwrap();
            assert_eq!(slab.positions.len(), 8);
            assert_eq!(slab.triangles.len(), 12);
            assert_eq!(slab.positions[4].y, -thickness);
            assert!((assert_closed(&slab) - 1.).abs() < 1e-5);
            assert_eq!(slab, evaluate(&Mesh::plane(), &stack).unwrap());
            let shell = evaluate(&Mesh::cube(), &stack).unwrap();
            assert_eq!(shell.triangles.len(), 24);
            assert!(assert_closed(&shell) > 0.);
        }
    }

    #[test]
    fn subdivided_stack_roundtrips_through_project_data() {
        let stack = [
            Subdivide { levels: 2 },
            Taper { factor: 0.1 },
            Twist { degrees: -20. },
            Bend { degrees: 20. },
            Solidify { thickness: 0.05 },
            Mirror { axis: 2 },
            Array {
                count: 3,
                delta: Vec3::X * 4.,
            },
        ];
        let json = serde_json::to_string(&stack).unwrap();
        let decoded: Vec<Modifier> = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, stack);
        let a = evaluate(&Mesh::cube(), &decoded).unwrap();
        assert_eq!(a.triangles.len(), 12 * 16 * 2 * 2 * 3);
        assert_eq!(a, evaluate(&Mesh::cube(), &stack).unwrap());
    }

    #[test]
    fn invalid_inputs_and_excessive_expansion_fail() {
        let cube = Mesh::cube();
        for m in [
            Twist { degrees: f32::NAN },
            Taper { factor: -1. },
            Bend { degrees: 180. },
            Solidify { thickness: 0. },
            Mirror { axis: 3 },
            Subdivide { levels: u32::MAX },
            Array {
                count: 2,
                delta: Vec3::ZERO,
            },
            Array {
                count: u32::MAX,
                delta: Vec3::X,
            },
        ] {
            assert!(evaluate(&cube, std::slice::from_ref(&m)).is_err(), "{m:?}");
        }
        assert!(evaluate(&cube, &[const { Twist { degrees: 0. } }; MAX_STACK + 1]).is_err());
        assert!(evaluate(&Mesh::plane(), &[Twist { degrees: 45. }]).is_err());
        let dense = Mesh::icosphere();
        assert!(evaluate(&dense, &[Subdivide { levels: 5 }]).is_err());
        let message = evaluate(
            &dense,
            &[
                Array {
                    count: 2,
                    delta: Vec3::Z,
                },
                Array {
                    count: 256,
                    delta: Vec3::X,
                },
            ],
        )
        .unwrap_err();
        assert!(message.starts_with("Modifier 2 (Array)"));
        let mut wrong = Mesh::plane();
        wrong.triangles[1].swap(1, 2);
        assert!(evaluate(&wrong, &[Solidify { thickness: 0.2 }]).is_err());
        let mut nonmanifold = cube.clone();
        nonmanifold.triangles.push(nonmanifold.triangles[0]);
        assert!(evaluate(&nonmanifold, &[Subdivide { levels: 1 }]).is_err());
        let pinched = Mesh {
            positions: vec![Vec3::ZERO, Vec3::Z, Vec3::X, -Vec3::Z, -Vec3::X],
            triangles: vec![[0, 1, 2], [0, 3, 4]],
        };
        assert!(evaluate(&pinched, &[Solidify { thickness: 0.1 }]).is_err());
        assert_eq!(cube, Mesh::cube());
    }
}
