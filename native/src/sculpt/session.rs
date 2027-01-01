//! Reuse connectivity, stable brush coordinates and conservative block bounds for one stroke.
use super::{Arc, Brush, Mesh, Neighbors, Stroke, Vec3, Weak};

const BLOCK: usize = 96;

/// Hold only the last mesh's index between strokes. A weak reference prevents
/// reused addresses from looking like the same mesh after undo or subdivision.
#[derive(Default)]
pub struct Connectivity(Option<(Weak<Mesh>, Arc<Neighbors>)>);
impl Connectivity {
    pub(super) fn index(&mut self, mesh: &Arc<Mesh>) -> Arc<Neighbors> {
        if let Some((key, topology)) = &self.0
            && key.as_ptr() == Arc::as_ptr(mesh)
        {
            return topology.clone();
        }
        self.0 = None;
        let topology = Arc::new(Neighbors::new(mesh));
        self.0 = Some((Arc::downgrade(mesh), topology.clone()));
        topology
    }

    pub fn remember(&mut self, session: Session) {
        self.0 = Some((session.live, session.topology));
    }
}
pub struct Session {
    original: Arc<Mesh>,
    live: Weak<Mesh>,
    topology: Arc<Neighbors>,
    island: Option<u32>,
    bounds: Vec<(Vec3, Vec3)>,
    changes: Vec<(usize, Vec3)>,
}

impl Session {
    /// The editor only starts a session on a validated mesh and a hit on that mesh.
    pub fn new(mesh: &Arc<Mesh>, face: usize, linked: bool, cache: &mut Connectivity) -> Self {
        let topology = cache.index(mesh);
        let island = linked.then(|| topology.island(mesh.triangles[face][0] as usize));
        let bounds = mesh
            .positions
            .chunks(BLOCK)
            .map(|chunk| {
                chunk
                    .iter()
                    .fold((chunk[0], chunk[0]), |(lo, hi), &v| (lo.min(v), hi.max(v)))
            })
            .collect();
        Self {
            original: mesh.clone(),
            live: Arc::downgrade(mesh),
            topology,
            island,
            bounds,
            changes: Vec::new(),
        }
    }

    pub fn matches(&self, mesh: &Arc<Mesh>) -> bool {
        self.live.as_ptr() == Arc::as_ptr(mesh)
    }

    pub fn accepts(&self, face: usize) -> bool {
        self.original.triangles.get(face).is_some_and(|tri| {
            self.island
                .is_none_or(|id| self.topology.island(tri[0] as usize) == id)
        })
    }

    pub(super) fn rebind(&mut self, mesh: &Arc<Mesh>) {
        self.live = Arc::downgrade(mesh);
    }

    fn normal(&self, i: usize) -> Vec3 {
        let mut total = Vec3::ZERO;
        for &face in self.topology.faces(i) {
            let [a, b, c] =
                self.original.triangles[face as usize].map(|j| self.original.positions[j as usize]);
            total += (b - a).cross(c - a);
        }
        total.normalize_or_zero()
    }

    pub(super) fn visit(&self, stroke: &Stroke, mut visit: impl FnMut(usize, Vec3, Vec3)) {
        let tips = &stroke.tips[..stroke.count];
        let radius2 = stroke.radius * stroke.radius;
        let normals = stroke.brush == Brush::Inflate || tips[0].front.is_some();
        for (block, &(lo, hi)) in self.bounds.iter().enumerate() {
            if !tips
                .iter()
                .any(|t| t.center.distance_squared(t.center.clamp(lo, hi)) < radius2)
            {
                continue;
            }
            let start = block * BLOCK;
            let end = (start + BLOCK).min(self.original.positions.len());
            for i in start..end {
                let p = self.original.positions[i];
                if self.island.is_some_and(|id| self.topology.island(i) != id)
                    || !tips.iter().any(|t| t.center.distance_squared(p) < radius2)
                {
                    continue;
                }
                visit(i, p, if normals { self.normal(i) } else { Vec3::ZERO });
            }
        }
    }

    pub(super) fn prepare(&mut self, mesh: &Mesh, stroke: &Stroke, mask: &[u8]) -> bool {
        let mut changes = std::mem::take(&mut self.changes);
        changes.clear();
        self.visit(stroke, |i, origin, normal| {
            let freedom = 1. - f32::from(mask.get(i).copied().unwrap_or(0)) / 255.;
            if freedom == 0. {
                return;
            }
            let pos = mesh.positions[i];
            let strength = stroke.strength;
            let blend = strength.abs().min(1.);
            let mut sum = 0.;
            let mut peak = 0_f32;
            let mut offset = Vec3::ZERO;
            for tip in &stroke.tips[..stroke.count] {
                if !tip.faces(origin, normal) {
                    continue;
                }
                let weight = stroke.weight(tip.center - origin);
                if weight == 0. {
                    continue;
                }
                let dir = tip.direction;
                let delta = tip.center - pos;
                let depth = dir.dot(delta);
                let tangent = delta - dir * depth;
                let displacement = match stroke.brush {
                    Brush::Draw | Brush::Grab => dir * strength,
                    Brush::Inflate => normal * strength,
                    Brush::Flatten => dir * depth * blend,
                    Brush::Pinch => tangent * strength.clamp(-1., 1.),
                    Brush::Smooth => {
                        let ring = self.topology.ring(i);
                        if ring.is_empty() {
                            continue;
                        }
                        let center = ring
                            .iter()
                            .map(|&v| mesh.positions[v as usize])
                            .sum::<Vec3>()
                            / ring.len() as f32;
                        (center - pos) * blend
                    }
                    // Deposit toward a raised plane. Successive overlapping stamps converge
                    // instead of growing an unbounded spike. Inversion removes material.
                    Brush::Clay => {
                        let sign = strength.signum();
                        let height = (depth * sign + 0.18 * stroke.radius).clamp(0., stroke.radius);
                        dir * (sign * height * (blend * 5.).min(1.))
                    }
                    // Pull the flanks inward on both an incised line and its raised inverse.
                    Brush::Crease => {
                        let pinch = (blend * 4.).min(0.45);
                        (tangent * pinch - dir * strength) * weight
                    }
                    Brush::Scrape => {
                        let side = if strength > 0. {
                            depth.min(0.)
                        } else {
                            depth.max(0.)
                        };
                        dir * side * (blend * 6.).min(1.)
                    }
                    Brush::Mask => unreachable!(),
                };
                sum += weight;
                peak = peak.max(weight);
                offset += weight * displacement;
            }
            if sum > 0. {
                let mut movement = offset * (peak / sum * freedom);
                for (axis, mirror) in stroke.symmetry.iter().enumerate() {
                    if *mirror && origin[axis] == 0. {
                        movement[axis] = 0.;
                    }
                }
                if pos + movement != pos {
                    changes.push((i, pos + movement));
                }
            }
        });
        self.changes = changes;
        !self.changes.is_empty()
    }

    /// Only incident triangles can change. Keep the original points in the
    /// scratch list until the entire dab passes the mesh validity test.
    pub(super) fn commit(&mut self, mesh: &mut Mesh) -> bool {
        for (i, value) in &mut self.changes {
            std::mem::swap(&mut mesh.positions[*i], value);
        }
        let valid = self.changes.iter().all(|&(i, _)| {
            mesh.positions[i].is_finite()
                && self.topology.faces(i).iter().all(|&f| {
                    let [a, b, c] = mesh.triangles[f as usize].map(|v| mesh.positions[v as usize]);
                    crate::mesh::valid_triangle(a, b, c)
                })
        });
        if !valid {
            for &(i, previous) in &self.changes {
                mesh.positions[i] = previous;
            }
        }
        valid
    }
}
