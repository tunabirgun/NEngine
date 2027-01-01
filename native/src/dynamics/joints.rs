//! One fixed world attachment per dynamic body. Integrate in the remaining
//! degrees of freedom, including collision impulses, so no iterative spring
//! or post-bake key snapping is needed to keep an attachment in place.
use super::*;
use glam::DMat3 as M;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(super) enum Kind {
    Ball,
    HingeX,
    HingeY,
    HingeZ,
    Distance,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct Joint {
    pub kind: Kind,
    pub anchor: Vec3,
}

#[derive(Clone, Copy)]
enum Motion {
    Distance,
    Hinge { axis: V, inverse: f64 },
    Ball { inertia: M, inverse: M },
}

#[derive(Clone, Copy)]
pub(super) struct Binding {
    anchor: V,
    arm: V, // Anchor to frame-one collider center, in the body frame.
    length: f64,
    motion: Motion,
}
impl Binding {
    pub(super) fn is_distance(&self) -> bool {
        matches!(self.motion, Motion::Distance)
    }
}

fn outer(n: V) -> M {
    M::from_cols(n * n.x, n * n.y, n * n.z)
}

fn tangent(v: V, radial: V) -> V {
    v - radial * radial.dot(v)
}

const UNSTABLE: &str = "Joint is unstable. Reduce spin, shorten the lever or increase substeps";
pub(super) const BLOCKED: &str =
    "A world joint conflicts with a collider. Check the anchor, floor and initial pose";

// Symmetric half-kicks for gravity. Between kicks, body-space angular
// momentum l evolves by dl/dt = l × (I^-1 l). Implicit midpoint conserves
// its norm and kinetic energy. The corresponding orientation step is Cayley.
fn free_rotation(l: V, inverse: M, dt: f64) -> Result<DQuat, String> {
    let h = dt * 0.5;
    let mut mid = l;
    let tolerance = 1e-24 * l.length_squared().max(1e-28);
    for _ in 0..8 {
        let w = inverse * mid;
        let residual = mid - l - h * mid.cross(w);
        if residual.length_squared() <= tolerance {
            let v = w * h;
            return Ok(DQuat::from_xyzw(v.x, v.y, v.z, 1.).normalize());
        }
        let column = |d: V| d - h * (d.cross(w) + mid.cross(inverse * d));
        let jacobian = M::from_cols(column(V::X), column(V::Y), column(V::Z));
        mid -= jacobian.try_inverse().ok_or(UNSTABLE)? * residual;
    }
    Err(UNSTABLE.into())
}

impl Actor {
    pub(super) fn bind(&mut self, joint: Joint) -> Result<(), String> {
        let anchor = joint.anchor.as_dvec3();
        let delta = self.center - anchor;
        let arm = self.axes.transpose() * delta;
        let length = delta.length();
        let mass = self.inv_mass.recip();
        let inertia = M::from_diagonal(self.inv_inertia.recip());
        // Shift the inertia tensor to the fixed pivot (parallel axis theorem).
        let shifted = inertia + (M::IDENTITY * arm.length_squared() - outer(arm)) * mass;
        let motion = match joint.kind {
            Kind::Distance => {
                if length < MIN_HALF {
                    return Err("Move the distance anchor away from the collider center".into());
                }
                Motion::Distance
            }
            Kind::Ball => {
                let inverse = shifted.try_inverse().ok_or(UNSTABLE)?;
                if !(shifted * inverse).abs_diff_eq(M::IDENTITY, 1e-6) {
                    return Err(UNSTABLE.into());
                }
                Motion::Ball {
                    inertia: shifted,
                    inverse,
                }
            }
            kind => {
                let axis = match kind {
                    Kind::HingeX => V::X,
                    Kind::HingeY => V::Y,
                    _ => V::Z,
                };
                let local = self.axes.transpose() * axis;
                let response =
                    local.dot(inertia * local) + mass * arm.cross(local).length_squared();
                Motion::Hinge {
                    axis,
                    inverse: response.recip(),
                }
            }
        };
        let binding = Binding {
            anchor,
            arm,
            length,
            motion,
        };
        self.binding = Some(binding);
        if matches!(motion, Motion::Distance) {
            self.velocity = tangent(self.velocity, delta / length);
        } else {
            // Project the two launch controls together, preserving the allowed
            // components of angular momentum about the pivot.
            let momentum = self.axes * (inertia * (self.axes.transpose() * self.omega))
                + mass * delta.cross(self.velocity);
            self.set_pivot(binding);
            self.omega = self.world_inertia * momentum;
            self.velocity = self.omega.cross(delta);
        }
        Ok(())
    }

    fn set_pivot(&mut self, binding: Binding) {
        self.center = binding.anchor + self.axes * binding.arm;
        self.world_inertia = match binding.motion {
            Motion::Ball { inverse, .. } => self.axes * inverse * self.axes.transpose(),
            Motion::Hinge { axis, inverse } => outer(axis) * inverse,
            Motion::Distance => unreachable!(),
        };
    }

    pub(super) fn step_joint(&mut self, binding: Binding, dt: f64) -> Result<(), String> {
        let kick = V::NEG_Y * (0.5 * dt * f64::from(self.body.gravity));
        let delta = self.center - binding.anchor;
        match binding.motion {
            Motion::Distance => {
                // Great-circle drift with parallel transport of tangent speed.
                let radial = delta / binding.length;
                let velocity = tangent(self.velocity + kick, radial);
                let turn = DQuat::from_scaled_axis(radial.cross(velocity) * (dt / binding.length));
                let next = (turn * radial).normalize();
                self.center = binding.anchor + next * binding.length;
                self.velocity = tangent(turn * velocity + kick, next);
                self.orientation =
                    (DQuat::from_scaled_axis(self.omega * dt) * self.orientation).normalize();
                self.update_basis();
            }
            Motion::Hinge { .. } => {
                let force = kick / self.inv_mass;
                self.omega += self.world_inertia * delta.cross(force);
                self.orientation =
                    (DQuat::from_scaled_axis(self.omega * dt) * self.orientation).normalize();
                self.update_basis();
                self.set_pivot(binding);
                let arm = self.center - binding.anchor;
                self.omega += self.world_inertia * arm.cross(force);
                self.velocity = self.omega.cross(arm);
            }
            Motion::Ball { inertia, inverse } => {
                let force = kick / self.inv_mass;
                let local = inertia * (self.axes.transpose() * self.omega)
                    + self.axes.transpose() * delta.cross(force);
                let momentum = self.axes * local;
                self.orientation =
                    (self.orientation * free_rotation(local, inverse, dt)?).normalize();
                self.update_basis();
                self.set_pivot(binding);
                let arm = self.center - binding.anchor;
                self.omega = self.world_inertia * (momentum + arm.cross(force));
                self.velocity = self.omega.cross(arm);
            }
        }
        if !(self.omega.is_finite() && self.velocity.is_finite() && self.center.is_finite()) {
            return Err(UNSTABLE.into());
        }
        Ok(())
    }

    pub(super) fn joint_dt(&self, dt: f64) -> f64 {
        let Some(b) = &self.binding else {
            return dt;
        };
        let radius = if matches!(b.motion, Motion::Distance) {
            b.length
        } else {
            b.length.max(self.half.min_element())
        };
        let rate = self.omega.length()
            + self.velocity.length() / radius
            + (f64::from(self.body.gravity.abs()) / radius).sqrt();
        dt.min(0.16 / rate)
    }

    // Return the permitted change in center velocity and spin for a point
    // impulse. This same response is used in the effective mass calculation.
    pub(super) fn joint_delta(&self, b: &Binding, r: V, p: V) -> (V, V) {
        let arm = self.center - b.anchor;
        if matches!(b.motion, Motion::Distance) {
            (
                tangent(p, arm / b.length) * self.inv_mass,
                self.world_inertia * r.cross(p),
            )
        } else {
            let spin = self.world_inertia * (arm + r).cross(p);
            (spin.cross(arm), spin)
        }
    }

    pub(super) fn correct_joint(&mut self, b: Binding, drift: V, turn: V) -> Result<(), String> {
        if matches!(b.motion, Motion::Distance) {
            let radial = (self.center + drift - b.anchor)
                .try_normalize()
                .ok_or(BLOCKED)?;
            self.center = b.anchor + radial * b.length;
            self.velocity = tangent(self.velocity, radial);
        } else {
            if turn.length() > 0.5 {
                return Err(BLOCKED.into());
            }
            self.orientation = (DQuat::from_scaled_axis(turn) * self.orientation).normalize();
            self.update_basis();
            self.set_pivot(b);
            self.velocity = self.omega.cross(self.center - b.anchor);
        }
        Ok(())
    }
}
