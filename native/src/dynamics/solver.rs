//! Projected Gauss–Seidel sequential impulses with Coulomb friction.
//! See Erin Catto, Solver2D, https://box2d.org/posts/2024/02/solver2d/.
//! Position correction is split from velocity so resolving a small overlap
//! at rest does not inject extra kinetic energy.
use super::{Actor, Budget, MAX_CONTACTS, MAX_PAIRS, MAX_STEPS, Mode, Scene, V, contacts};

#[derive(Default)]
pub(super) struct Solver {
    points: Vec<Contact>,
    planes: Vec<Plane>,
}

struct Contact {
    i: usize,
    j: usize,
    normal: V,
    ra: V,
    rb: V,
    inverse_response: f64,
    bounce: f64,
    friction: f64,
    impulse: f64,
    shear: V,
}
struct Plane {
    i: usize,
    j: usize,
    normal: V,
    separation: f64,
    push: f64,
    joint: Option<JointPlane>,
}
#[derive(Clone, Copy, Default)]
struct Shift {
    drift: V,
    turn: V,
}
struct JointPlane {
    a: Shift,
    b: Shift,
    torque_a: V,
    torque_b: V,
    response: f64,
}
impl Shift {
    fn project(self, normal: V, torque: V) -> f64 {
        normal.dot(self.drift) + torque.dot(self.turn)
    }
    fn add(&mut self, shift: Self, factor: f64) {
        self.drift += shift.drift * factor;
        self.turn += shift.turn * factor;
    }
}

impl Actor {
    fn speed_at(&self, r: V) -> V {
        self.velocity + self.omega.cross(r)
    }
    fn response(&self, r: V, n: V) -> f64 {
        if let Some(b) = &self.binding {
            let (linear, angular) = self.joint_delta(b, r, n);
            return n.dot(linear) + r.cross(n).dot(angular);
        }
        let torque = r.cross(n);
        self.inv_mass + torque.dot(self.world_inertia * torque)
    }
    fn impulse(&mut self, r: V, p: V) {
        if let Some(b) = &self.binding {
            let (linear, angular) = self.joint_delta(b, r, p);
            self.velocity += linear;
            self.omega += angular;
            return;
        }
        self.velocity += p * self.inv_mass;
        self.omega += self.world_inertia * r.cross(p);
    }
    fn split_response(&self, r: V, n: V) -> Shift {
        let Some(b) = &self.binding else {
            return Shift {
                drift: n * self.inv_mass,
                turn: V::ZERO,
            };
        };
        let (drift, turn) = self.joint_delta(b, r, n);
        // A distance constraint acts through the center. Its spin does not
        // contribute to the split correction, just as for a free body.
        Shift {
            drift,
            turn: if b.is_distance() { V::ZERO } else { turn },
        }
    }
}

impl Contact {
    fn solve(&mut self, actors: &mut [Actor]) {
        let [a, b] = actors.get_disjoint_mut([self.i, self.j]).unwrap();
        let speed = (a.speed_at(self.ra) - b.speed_at(self.rb)).dot(self.normal);
        let prev = self.impulse;
        self.impulse = (prev + (self.bounce - speed) * self.inverse_response).max(0.);
        let p = self.normal * (self.impulse - prev);
        a.impulse(self.ra, p);
        b.impulse(self.rb, -p);
        if self.friction == 0. {
            return;
        }
        let rel = a.speed_at(self.ra) - b.speed_at(self.rb);
        let slip = rel - self.normal * rel.dot(self.normal);
        let limit = self.friction * self.impulse;
        let mut next = self.shear;
        if slip.length_squared() > 1e-20 {
            let tangent = slip.normalize();
            let response = a.response(self.ra, tangent) + b.response(self.rb, tangent);
            if response > (a.inv_mass + b.inv_mass) * 1e-12 {
                next -= slip / response;
            }
        }
        next = next.clamp_length_max(limit);
        let delta = next - self.shear;
        self.shear = next;
        a.impulse(self.ra, delta);
        b.impulse(self.rb, -delta);
    }
}

impl Solver {
    fn patch(
        &mut self,
        actors: &[Actor],
        i: usize,
        j: usize,
        patch: contacts::Patch,
    ) -> Result<(), String> {
        let (a, b) = (&actors[i], &actors[j]);
        let n = patch.normal;
        let separation = n.dot(a.center - b.center) + patch.depth;
        let joint = if a.binding.is_some() || b.binding.is_some() {
            if patch.points.is_empty() {
                return if patch.depth <= 1e-6 {
                    Ok(())
                } else {
                    Err(super::joints::BLOCKED.into())
                };
            }
            let p = patch.points.iter().copied().sum::<V>() / patch.points.len() as f64;
            let (ra, rb) = (p - a.center, p - b.center);
            let (sa, sb) = (a.split_response(ra, n), b.split_response(rb, n));
            let (ta, tb) = (ra.cross(n), rb.cross(n));
            let response = sa.project(n, ta) + sb.project(n, tb);
            if response <= (a.inv_mass + b.inv_mass) * 1e-12 {
                if patch.depth > 1e-6 {
                    return Err(super::joints::BLOCKED.into());
                }
                return Ok(());
            }
            Some(JointPlane {
                a: sa,
                b: sb,
                torque_a: ta,
                torque_b: tb,
                response,
            })
        } else {
            None
        };
        self.planes.push(Plane {
            i,
            j,
            normal: n,
            separation,
            push: 0.,
            joint,
        });
        let other = if j == 0 { a.body } else { b.body };
        let restitution = f64::from(a.body.restitution.min(other.restitution));
        let friction = f64::from(a.body.friction * other.friction).sqrt();
        for p in patch.points {
            let ra = p - a.center;
            let rb = p - b.center;
            let speed = (a.speed_at(ra) - b.speed_at(rb)).dot(n);
            // Skip tiny restitution kicks on resting contacts.
            let bounce = if speed < -0.35 {
                -speed * restitution
            } else {
                0.
            };
            let response = a.response(ra, n) + b.response(rb, n);
            if response <= (a.inv_mass + b.inv_mass) * 1e-12 {
                continue;
            }
            let inverse_response = 1. / response;
            self.points.push(Contact {
                i,
                j,
                ra,
                rb,
                normal: n,
                inverse_response,
                bounce,
                friction,
                impulse: 0.,
                shear: V::ZERO,
            });
        }
        Ok(())
    }
    fn substep(
        &mut self,
        actors: &mut [Actor],
        dt: f64,
        budget: &mut Budget,
    ) -> Result<(), String> {
        self.points.clear();
        self.planes.clear();
        budget.steps += 1;
        budget.pairs += actors.len() * (actors.len() - 1) / 2;
        if budget.steps > MAX_STEPS || budget.pairs > MAX_PAIRS {
            return Err(
                "Physics work limit exceeded. Shorten the range or reduce collider count or speed"
                    .into(),
            );
        }
        // Finite impulse iterations leave a small residual torque in a loaded
        // stack. Only bodies already at rest can retain static equilibrium.
        // A deliberate slow launch or a moving support must still move.
        let mut resting = [false; super::MAX_ACTORS + 1];
        for (i, a) in actors.iter_mut().enumerate().skip(1) {
            resting[i] = a.body.is_dynamic()
                && a.binding.is_none()
                && a.velocity == V::ZERO
                && a.omega == V::ZERO;
            a.step(dt)?;
        }
        for i in 1..actors.len() {
            if actors[i].body.is_dynamic()
                && let Some(p) = contacts::ground(&actors[i])
            {
                self.patch(actors, i, 0, p)?;
            }
            for j in 1..i {
                let (a, b) = (&actors[i], &actors[j]);
                if (a.body.is_dynamic() || b.body.is_dynamic())
                    && let Some(p) = contacts::pair(a, b)
                {
                    self.patch(actors, i, j, p)?;
                }
            }
        }
        budget.contacts += self.points.len();
        if budget.contacts > MAX_CONTACTS {
            return Err(
                "Physics contact limit exceeded. Reduce overlapping objects or the frame range"
                    .into(),
            );
        }
        for _ in 0..48 {
            for point in &mut self.points {
                point.solve(actors);
            }
        }
        for plane in &self.planes {
            let (i, j) = (plane.i, plane.j);
            if actors[i].body.mode == Mode::Animated {
                resting[j] = false;
            }
            if actors[j].body.mode == Mode::Animated {
                resting[i] = false;
            }
        }
        for (i, a) in actors.iter_mut().enumerate().skip(1) {
            // A free-falling body gains g*dt and can never pass this test.
            let residual = (f64::from(a.body.gravity.abs()) * dt * 0.15).min(0.01);
            if resting[i] && a.velocity.length() + a.radius * a.omega.length() < residual {
                a.velocity = V::ZERO;
                a.omega = V::ZERO;
            }
        }
        // Split impulses can be reduced after another contact lifts this body.
        // Clamping the total avoids opening gaps across a multi-support stack.
        if self.planes.is_empty() {
            return Ok(());
        }
        let mut shifts = [Shift::default(); super::MAX_ACTORS + 1];
        for _ in 0..96 {
            let mut residual = 0_f64;
            for plane in &mut self.planes {
                let [a, b] = actors.get_disjoint_mut([plane.i, plane.j]).unwrap();
                let mut depth = plane.separation - plane.normal.dot(a.center - b.center);
                let mut mass = a.inv_mass + b.inv_mass;
                if let Some(joint) = &plane.joint {
                    depth -= shifts[plane.i].project(plane.normal, joint.torque_a)
                        - shifts[plane.j].project(plane.normal, joint.torque_b);
                    mass = joint.response;
                }
                let previous = plane.push;
                plane.push = (previous + depth / mass).max(0.);
                let delta = plane.push - previous;
                let correction = plane.normal * delta;
                if let Some(joint) = &plane.joint
                    && a.binding.is_some()
                {
                    shifts[plane.i].add(joint.a, delta);
                } else {
                    a.center += correction * a.inv_mass;
                }
                if let Some(joint) = &plane.joint
                    && b.binding.is_some()
                {
                    shifts[plane.j].add(joint.b, -delta);
                } else {
                    b.center -= correction * b.inv_mass;
                }
                residual = residual.max(delta.abs() * mass);
            }
            if residual < 1e-9 {
                break;
            }
        }
        for (actor, shift) in actors.iter_mut().zip(shifts) {
            if let Some(binding) = actor.binding
                && (shift.drift != V::ZERO || shift.turn != V::ZERO)
            {
                actor.correct_joint(binding, shift.drift, shift.turn)?;
            }
        }
        Ok(())
    }

    pub(super) fn advance(
        &mut self,
        actors: &mut [Actor],
        scene: &Scene,
        frame: u32,
        budget: &mut Budget,
    ) -> Result<(), String> {
        let fps = f64::from(scene.fps);
        let mut steps = 1;
        let mut thickness = f64::INFINITY;
        for a in &mut actors[1..] {
            if a.body.mode == Mode::Animated {
                a.set_target(scene.objects[a.index].at(frame), fps);
            }
            if a.body.is_dynamic() {
                steps = steps.max(a.body.substeps);
                thickness = thickness.min(a.half.min_element());
            }
        }
        let fixed = 1. / (fps * f64::from(steps)).max(120.);
        let mut remaining = 1. / fps;
        let mut count = 0;
        while remaining > 1e-12 {
            // Bound the motion of each proxy surface to reduce tunneling,
            // including speed changes immediately after another impact.
            let mut dt = remaining.min(fixed);
            for a in &actors[1..] {
                dt = a.joint_dt(dt);
                let speed = a.velocity.length()
                    + a.omega.length() * a.radius
                    + f64::from(a.body.gravity.abs()) * dt;
                if !speed.is_finite() || !a.center.is_finite() || !a.orientation.is_finite() {
                    return Err(format!("Physics became unstable at frame {frame}"));
                }
                if speed > 0. {
                    dt = dt.min(0.45 * thickness / speed);
                }
            }
            count += 1;
            if count > 2048 {
                return Err(format!(
                    "Collider motion is too fast at frame {frame}. Increase the frame rate or use larger colliders"
                ));
            }
            self.substep(actors, dt, budget)?;
            remaining -= dt;
        }
        Ok(())
    }
}
