//! World-space cloth. XPBD updates follow Macklin, Müller and Chentanez
//! (2016), https://mmacklin.com/xpbd.pdf, equations 17 and 18. Constraint
//! multipliers accumulate within a substep, never between substeps.
use super::{Settings, Sphere};
use crate::mesh::Mesh;
use glam::{DVec3 as V, Vec3};

const BAD_MESH: &str =
    "Cloth needs nondegenerate triangles and a single connected fan at each vertex";
const UNSTABLE: &str =
    "Cloth left the supported range. Increase substeps or reduce wind and gravity";
const WORK: &str = "Cloth bake is too large. Reduce mesh density, duration or solver steps";

struct Link {
    a: usize,
    b: usize,
    rest: f64,
    alpha: f64,
    response: f64,
    lambda: f64,
}
impl Link {
    fn solve(&mut self, x: &mut [V], w: &[f64]) {
        let (a, b) = (self.a, self.b);
        let delta = x[b] - x[a];
        let len = delta.length();
        if len <= 1e-15 {
            return;
        }
        let dl = (self.rest - len - self.alpha * self.lambda) * self.response;
        self.lambda += dl;
        let p = delta * (dl / len);
        x[a] -= w[a] * p;
        x[b] += w[b] * p;
    }
}

// Each hinge measures how far the chord between opposite vertices departs
// from the shared edge. Rest altitudes provide barycentric weights, so a
// planar affine transform costs zero bend even on irregular triangles.
struct Hinge {
    ids: [usize; 4],
    k: [f64; 4],
    rest: f64,
    alpha: f64,
    response: f64,
    lambda: V,
}
impl Hinge {
    fn residual(&self, x: &[V]) -> V {
        let [a, b, c, d] = self.ids;
        let v = (x[b] - x[a]) * self.k[1] + (x[c] - x[a]) * self.k[2] + (x[d] - x[a]) * self.k[3];
        if self.rest == 0. {
            v
        } else {
            v - v.normalize_or_zero() * self.rest
        }
    }

    fn solve(&mut self, x: &mut [V], w: &[f64]) {
        let dl = (-self.residual(x) - self.alpha * self.lambda) * self.response;
        self.lambda += dl;
        for (&i, k) in self.ids.iter().zip(self.k) {
            x[i] += dl * (w[i] * k);
        }
    }
}

#[derive(Default)]
struct Fabric {
    weights: Vec<f64>,
    links: Vec<Link>,
    hinges: Vec<Hinge>,
    area: Vec<f64>,
}

// Union face corners across shared edges to identify bow-tie vertices,
// including pinches joining two closed components at a single vertex.
fn root(parents: &mut [usize], mut i: usize) -> usize {
    while parents[i] != i {
        parents[i] = parents[parents[i]];
        i = parents[i];
    }
    i
}

impl Fabric {
    fn new(mesh: &Mesh, x: &[V], pins: &[u32], s: Settings, dt: f64) -> Result<Self, String> {
        let mut f = Self {
            weights: vec![0.; x.len()],
            ..Self::default()
        };
        let mut edges = Vec::with_capacity(mesh.triangles.len() * 3);
        for (face, tri) in mesh.triangles.iter().enumerate() {
            let mut ids = tri.map(|v| v as usize);
            ids.sort_unstable();
            let [a, b, c] = ids;
            let (u, v) = (x[b] - x[a], x[c] - x[a]);
            let twice_area = u.cross(v).length();
            let scale = u
                .length_squared()
                .max(v.length_squared())
                .max((u - v).length_squared());
            if twice_area < 1e-12 || twice_area < 1e-7 * scale {
                return Err(BAD_MESH.into());
            }
            let mass = twice_area / 6.;
            f.area.push(mass);
            for i in ids {
                f.weights[i] += mass;
            }
            for (i, j, k) in [(0, 1, 2), (0, 2, 1), (1, 2, 0)] {
                edges.push(([ids[i], ids[j]], ids[k], [3 * face + i, 3 * face + j]));
            }
        }
        for w in &mut f.weights {
            if *w == 0. {
                return Err(BAD_MESH.into());
            }
            *w = w.recip();
        }
        for &pin in pins {
            *f.weights
                .get_mut(pin as usize)
                .ok_or("Cloth pin refers to a missing vertex")? = 0.;
        }

        edges.sort_unstable();
        let mut parents: Vec<_> = (0..edges.len()).collect();
        // Areal density is one in solver units. Convert normalized stiffness
        // to compliance before dividing by dt², then precompute effective mass.
        let compliance = |strength: f32| {
            let r = f64::from(strength);
            (1. - r).powi(2) / (r * dt * dt)
        };
        let alpha = 0.002 * compliance(s.stretch);
        for group in edges.chunk_by(|a, b| a.0 == b.0) {
            let ([a, b], c, left) = group[0];
            let mass = f.weights[a] + f.weights[b];
            if s.stretch > 0. && mass > 0. {
                f.links.push(Link {
                    a,
                    b,
                    rest: x[a].distance(x[b]),
                    alpha,
                    response: 1. / (mass + alpha),
                    lambda: 0.,
                });
            }
            if group.len() == 1 {
                continue;
            }
            if group.len() != 2 || c == group[1].1 {
                return Err(BAD_MESH.into());
            }
            let (_, d, right) = group[1];
            for (i, j) in left.into_iter().zip(right) {
                let r = root(&mut parents, i);
                parents[r] = root(&mut parents, j);
            }
            if s.bend == 0. {
                continue;
            }
            let e = x[b] - x[a];
            let (u, v) = (x[c] - x[a], x[d] - x[a]);
            let (h1, h2) = (e.cross(u).length(), e.cross(v).length());
            let blend = h2 / (h1 + h2);
            let center = v.lerp(u, blend);
            let t = center.dot(e) / e.length_squared();
            let k = [t - 1., -t, blend, 1. - blend];
            let ids = [a, b, c, d];
            let mass = ids
                .iter()
                .zip(k)
                .map(|(&i, k)| k * k * f.weights[i])
                .sum::<f64>();
            if mass == 0. {
                continue;
            }
            let height = 2. * blend * h1 / e.length();
            let rest = (center - e * t).length();
            let alpha = 20. * height.powi(2) * compliance(s.bend) / f64::from(s.bend);
            f.hinges.push(Hinge {
                ids,
                k,
                rest: if rest < height * 1e-10 { 0. } else { rest },
                alpha,
                response: 1. / (mass + alpha),
                lambda: V::ZERO,
            });
        }
        let mut fan = vec![None; x.len()];
        for (face, tri) in mesh.triangles.iter().enumerate() {
            let mut ids = tri.map(|v| v as usize);
            ids.sort_unstable();
            for (corner, id) in ids.into_iter().enumerate() {
                let r = root(&mut parents, 3 * face + corner);
                if fan[id].replace(r).is_some_and(|other| other != r) {
                    return Err(BAD_MESH.into());
                }
            }
        }
        Ok(f)
    }

    fn reset(&mut self) {
        for l in &mut self.links {
            l.lambda = 0.;
        }
        for h in &mut self.hinges {
            h.lambda = V::ZERO;
        }
    }
    fn relax(&mut self, x: &mut [V], reverse: bool) {
        // Alternate ordering to reduce directional bias in regular grids.
        let w = &self.weights;
        if reverse {
            for h in self.hinges.iter_mut().rev() {
                h.solve(x, w);
            }
            for l in self.links.iter_mut().rev() {
                l.solve(x, w);
            }
        } else {
            for l in &mut self.links {
                l.solve(x, w);
            }
            for h in &mut self.hinges {
                h.solve(x, w);
            }
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Contact {
    normal: V,
    push: f64,
    active: u32,
}
impl Contact {
    fn correct(&mut self, p: &mut V, normal: V, d: f64) {
        *p += normal * d;
        self.normal = normal;
        self.push += d;
    }
    fn slide(self, v: V, dt: f64) -> V {
        if self.push == 0. {
            return v;
        }
        let normal = self.normal * v.dot(self.normal);
        let tangent = v - normal;
        let friction = 0.34 * self.push / dt;
        tangent - tangent.clamp_length_max(friction) + self.normal * v.dot(self.normal).max(0.)
    }
}

struct Obstacles {
    floor: f64,
    balls: Vec<(V, f64)>,
}
impl Obstacles {
    // At a crease, projecting onto one sphere can push the particle back
    // inside the other. Find the closest point on their common circle.
    // Geometry follows https://mathworld.wolfram.com/Sphere-SphereIntersection.html
    fn crease(&self, i: usize, j: usize, p: V, old: V) -> Option<V> {
        let (a, r) = self.balls[i];
        let (b, s) = self.balls[j];
        let d = a.distance(b);
        if d <= (r - s).abs() || d > r + s {
            return None;
        }
        let axis = (b - a) / d;
        let offset = (d + (r - s) * (r + s) / d) * 0.5;
        let center = a + axis * offset;
        let radius = ((r - offset) * (r + offset)).max(0.).sqrt();
        let radial = |v: V| v.reject_from_normalized(axis).try_normalize();
        let prior = radial(old - center);
        // A fast prediction may fall through the center line. Keep the
        // particle on the side of the crease from which it approached.
        let dir = radial(p - center)
            .filter(|v| prior.is_none_or(|n| n.dot(*v) > 0.))
            .or(prior)
            .or_else(|| radial(V::Y))
            .unwrap_or_else(|| axis.any_orthonormal_vector());
        let goal = center + dir * radius;
        if goal.y >= self.floor {
            return Some(goal);
        }
        // Clip the circle by the floor. Its horizontal chord has two
        // endpoints, choose the one on the particle's side.
        let up = radial(V::Y)?;
        let h = (self.floor - center.y) / up.y;
        if h.abs() > radius {
            return None;
        }
        let side = axis.cross(up);
        let span = ((radius - h) * (radius + h)).max(0.).sqrt();
        Some((center + h * up + side * span.copysign(side.dot(dir))).with_y(self.floor))
    }

    fn penetration(&self, p: V) -> Option<usize> {
        self.balls
            .iter()
            .position(|&(c, r)| p.distance_squared(c) < (r - 1e-7).max(0.).powi(2))
    }

    fn settle(&self, p: &mut V, old: V, hit: &mut Contact) -> Result<(), String> {
        if hit.active == 0 || self.balls.len() < 2 {
            return Ok(());
        }
        let Some(i) = self.penetration(*p) else {
            return Ok(());
        };
        let mut others = hit.active & !(1 << i);
        while others != 0 {
            let j = others.trailing_zeros();
            others &= others - 1;
            if let Some(goal) = self.crease(i, j as usize, *p, old)
                && self.penetration(goal).is_none()
            {
                let correction = goal - *p;
                hit.correct(p, correction.normalize_or_zero(), correction.length());
                hit.active |= 1 << i;
                return Ok(());
            }
        }
        // A third obstacle can block the crease. Keep the last feasible
        // position and let the next substep retry from rest.
        if old.y >= self.floor && self.penetration(old).is_none() {
            *p = old;
            return Ok(());
        }
        Err("Move the rest mesh out of overlapping fixed spheres before baking cloth.".into())
    }

    fn project(&self, p: &mut V, old: V, hit: &mut Contact, scan: bool) {
        if p.y < self.floor {
            hit.correct(p, V::Y, self.floor - p.y);
        }
        let mut mask = if scan {
            ((1u64 << self.balls.len()) - 1) as u32
        } else {
            hit.active
        };
        while mask != 0 {
            let i = mask.trailing_zeros();
            mask &= mask - 1;
            let (center, r) = self.balls[i as usize];
            let d = *p - center;
            let r2 = r * r;
            let start = old - center;
            let delta = *p - old;
            let speed2 = delta.length_squared();
            // A short grazing chord can enter and leave the sphere with both
            // endpoints outside. Sweep whenever the closest point is on the
            // segment, plus fast impacts that could cross the center.
            if (speed2 > 0.25 * r2 || d.dot(delta) > 0.)
                && start.length_squared() >= r2
                && old.y >= self.floor
            {
                let b = -start.dot(delta);
                let c = start.length_squared() - r2;
                let disc = b * b - speed2 * c;
                if b > 0. && disc > 0. {
                    let t = c / (b + disc.sqrt());
                    if t <= 1. {
                        let n = (start + delta * t).normalize();
                        hit.correct(p, n, (r - d.dot(n)).max(0.));
                        if p.y < self.floor {
                            // Stay on the supporting plane. Raising only Y
                            // can put the corrected endpoint inside the ball.
                            let impact = old + delta * t;
                            let height = (impact.y - self.floor).max(0.);
                            let alpha = height / (height + (self.floor - p.y));
                            *p = impact.lerp(*p, alpha).with_y(self.floor);
                            hit.normal = V::Y;
                        }
                        hit.active |= 1 << i;
                        continue;
                    }
                }
            }
            if d.length_squared() < r2 {
                let n = d
                    .try_normalize()
                    .or_else(|| start.try_normalize())
                    .unwrap_or(V::Y);
                hit.active |= 1 << i;
                if center.y + n.y * r < self.floor {
                    // Project to the intersection circle when the nearest
                    // point on the sphere lies below the floor.
                    let h = self.floor - center.y;
                    let radius = (r2 - h * h).max(0.).sqrt();
                    let horizontal = d.with_y(0.).try_normalize().unwrap_or(V::X);
                    let goal = center + horizontal * radius + V::Y * h;
                    let correction = goal - *p;
                    hit.correct(p, correction.normalize_or_zero(), correction.length());
                } else {
                    hit.correct(p, n, r - d.length());
                }
            }
        }
        if p.y < self.floor {
            hit.correct(p, V::Y, self.floor - p.y);
        }
    }
}

struct State {
    x: Vec<V>,
    old: Vec<V>,
    v: Vec<V>,
    drag: Vec<V>,
    contacts: Vec<Contact>,
    fabric: Fabric,
    obstacles: Obstacles,
    dt: f64,
    settings: Settings,
}

impl State {
    fn air(&mut self, mesh: &Mesh, time: f64) {
        self.drag.fill(V::ZERO);
        let wind = self.settings.wind.as_dvec3();
        if wind == V::ZERO {
            return;
        }
        // Smooth, spatially coherent gusts in world space. Integrate the
        // quadratic normal drag implicitly to keep impulses bounded in
        // strong wind. A small tangential term accounts for skin friction.
        let gust = f64::from(self.settings.gust);
        let pulse = wind * (1. + 0.48 * gust * (3.7 * time).sin());
        for (&face, &mass) in mesh.triangles.iter().zip(&self.fabric.area) {
            let [a, b, c] = face.map(|id| id as usize);
            let [p, q, r] = [self.x[a], self.x[b], self.x[c]];
            let n = (q - p).cross(r - p).normalize_or_zero();
            let phase = (p + q + r).dot(V::new(0.91, 0.61, 0.47)) - 5.1 * time;
            let local = pulse + wind * (0.33 * gust * phase.sin());
            let rel = local - (self.v[a] + self.v[b] + self.v[c]) / 3.;
            let normal = n * rel.dot(n);
            let tangent = rel - normal;
            let drag = |k: f64| k / (1. + k);
            let impulse = mass
                * (normal * drag(1.8 * self.dt * normal.length())
                    + tangent * drag(0.07 * self.dt * tangent.length()));
            for i in [a, b, c] {
                self.drag[i] += impulse;
            }
        }
    }

    fn step(&mut self, mesh: &Mesh, step: u32) -> Result<(), String> {
        let dt = self.dt;
        self.air(mesh, f64::from(step) * dt);
        let damping = (-4. * dt * f64::from(self.settings.damping)).exp();
        let kick = V::NEG_Y * (0.5 * dt * f64::from(self.settings.gravity));
        self.old.copy_from_slice(&self.x);
        self.contacts.fill(Contact::default());
        for (i, &w) in self.fabric.weights.iter().enumerate() {
            if w != 0. {
                self.x[i] += dt * (damping * self.v[i] + kick + w * self.drag[i]);
            }
        }
        self.fabric.reset();
        for pass in 0..self.settings.iterations {
            self.fabric.relax(&mut self.x, (step + pass) % 2 == 1);
            // Only revisit active contacts on intermediate passes. Refresh
            // the full set after the last structural correction.
            let scan = pass == 0 || pass + 1 == self.settings.iterations;
            for (i, &w) in self.fabric.weights.iter().enumerate() {
                if w != 0. {
                    self.obstacles.project(
                        &mut self.x[i],
                        self.old[i],
                        &mut self.contacts[i],
                        scan,
                    );
                }
            }
        }
        for (i, &w) in self.fabric.weights.iter().enumerate() {
            if w == 0. {
                continue;
            }
            self.obstacles
                .settle(&mut self.x[i], self.old[i], &mut self.contacts[i])?;
            let p = self.x[i];
            self.v[i] = self.contacts[i].slide((p - self.old[i]) / dt + kick, dt);
            if !p.is_finite() || p.abs().max_element() > 1e6 || !self.v[i].is_finite() {
                return Err(UNSTABLE.into());
            }
        }
        Ok(())
    }
}

pub(super) fn simulate(
    mesh: &Mesh,
    pins: &[u32],
    settings: Settings,
    spheres: &[Sphere],
    fps: u32,
    frames: u32,
    mut progress: impl FnMut(u32) -> bool,
) -> Result<Vec<Vec3>, String> {
    let n = mesh.positions.len();
    if !(1..=240).contains(&fps)
        || !(1..=super::MAX_FRAMES).contains(&frames)
        || spheres.len() > 32
        || pins.len() > n
    {
        return Err(WORK.into());
    }
    let mut ordered = pins.to_vec();
    ordered.sort_unstable();
    super::Cloth {
        settings,
        pins: ordered.into(),
        ..Default::default()
    }
    .validate(mesh)?;
    mesh.validate()?;
    let count = n * frames as usize;
    let work = count as u64 * u64::from(settings.substeps);
    if count > super::MAX_POINTS
        || work * u64::from(settings.iterations) > 60_000_000
        || work * spheres.len() as u64 > 150_000_000
    {
        return Err(WORK.into());
    }
    if spheres
        .iter()
        .any(|s| !s.center.is_finite() || !s.radius.is_finite() || s.radius <= 0.)
    {
        return Err("Cloth collider needs a finite center and a positive radius".into());
    }
    let dt = 1. / (f64::from(fps) * f64::from(settings.substeps));
    let skin = f64::from(settings.thickness);
    let x: Vec<_> = mesh.positions.iter().map(|p| p.as_dvec3()).collect();
    let fabric = Fabric::new(mesh, &x, pins, settings, dt)?;
    let obstacles = Obstacles {
        floor: f64::from(settings.floor) + skin,
        balls: spheres
            .iter()
            .map(|s| (s.center.as_dvec3(), f64::from(s.radius) + skin))
            .collect(),
    };
    let mut result = Vec::with_capacity(count);
    result.extend_from_slice(&mesh.positions);
    if !progress(1) {
        return Err("Cloth bake cancelled".into());
    }
    // Keep the first cache sample untouched. Correct initial overlap in
    // both positions and the velocity reference to avoid a launch impulse.
    let mut state = State {
        x,
        old: vec![V::ZERO; n],
        v: vec![V::ZERO; n],
        drag: vec![V::ZERO; n],
        contacts: vec![Contact::default(); n],
        fabric,
        obstacles,
        dt,
        settings,
    };
    for (i, p) in state.x.iter_mut().enumerate() {
        if state.fabric.weights[i] != 0. {
            let old = *p;
            let mut hit = Contact::default();
            state.obstacles.project(p, old, &mut hit, true);
            state.obstacles.settle(p, old, &mut hit)?;
        }
    }
    for frame in 2..=frames {
        for sub in 0..settings.substeps {
            state.step(mesh, (frame - 2) * settings.substeps + sub)?;
        }
        result.extend(state.x.iter().map(|p| p.as_vec3()));
        if !progress(frame) {
            return Err("Cloth bake cancelled".into());
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sheet(height: f32, subdiv: u32) -> Mesh {
        let mut m = Mesh::plane();
        for _ in 0..subdiv {
            m.subdivide(false);
        }
        for p in &mut m.positions {
            p.y += height;
        }
        m
    }
    fn still() -> Settings {
        Settings {
            wind: Vec3::ZERO,
            damping: 0.,
            ..Settings::default()
        }
    }

    #[test]
    fn free_fall_matches_scene_time_and_the_floor_stops_it() {
        let m = sheet(6., 0);
        for fps in [24, 30, 60] {
            let s = still();
            let out = simulate(&m, &[], s, &[], fps, 2 * fps + 1, |_| true).unwrap();
            assert_eq!(&out[..4], m.positions.as_slice());
            for (i, frame) in out.as_chunks::<4>().0.iter().enumerate() {
                let y = (6. - 0.5 * s.gravity * (i as f32 / fps as f32).powi(2)).max(s.thickness);
                for (p, rest) in frame.iter().zip(&m.positions) {
                    assert!(p.distance(rest.with_y(y)) < 1e-5, "{i} {fps} {p:?}");
                }
            }
        }
    }

    #[test]
    fn pinned_wind_is_two_sided_repeatable_and_bounded() {
        let mut m = sheet(2., 3);
        let s = Settings {
            wind: Vec3::Y * 3.,
            gravity: 0.,
            ..Settings::default()
        };
        let out = simulate(&m, &[1, 0], s, &[], 30, 31, |_| true).unwrap();
        let n = m.positions.len();
        assert!(out[out.len() - n + 2].y > 2.25);
        for frame in out.chunks_exact(n) {
            assert_eq!(frame[..2], m.positions[..2]);
            for tri in &m.triangles {
                for k in 0..3 {
                    let i = tri[k] as usize;
                    let j = tri[(k + 1) % 3] as usize;
                    let ratio =
                        frame[i].distance(frame[j]) / m.positions[i].distance(m.positions[j]);
                    assert!(ratio < 1.12, "stretch {ratio}");
                }
            }
        }
        assert_eq!(
            out,
            simulate(&m, &[0, 1], s, &[], 30, 31, |_| true).unwrap()
        );
        for tri in &mut m.triangles {
            tri.swap(1, 2);
        }
        let other = simulate(&m, &[0, 1], s, &[], 30, 31, |_| true).unwrap();
        assert!(out.iter().zip(other).all(|(p, q)| p.distance(q) < 1e-5));
    }

    #[test]
    fn hinge_resists_folding_about_pinned_diagonal() {
        let m = sheet(3., 0);
        let height = |bend| {
            let s = Settings { bend, ..still() };
            let out = simulate(&m, &[0, 1, 2], s, &[], 30, 12, |_| true).unwrap();
            out.last().unwrap().y
        };
        assert!(height(0.) < 2.75);
        assert!((height(1.) - 3.).abs() < 1e-5);
    }

    #[test]
    fn drape_clears_sphere_and_fast_particles_cannot_cross_it() {
        let m = sheet(1.6, 3);
        let sphere = Sphere {
            center: Vec3::Y * 0.5,
            radius: 0.45,
        };
        let s = Settings {
            damping: 0.29,
            ..still()
        };
        let out = simulate(&m, &[], s, &[sphere], 30, 61, |_| true).unwrap();
        let mut nearest = f32::INFINITY;
        for p in out {
            assert!(p.y >= s.thickness - 1e-6);
            nearest = nearest.min(p.distance(sphere.center));
        }
        assert!((nearest - sphere.radius - s.thickness).abs() < 1e-5);
        let obstacle = Obstacles {
            floor: -10.,
            balls: vec![(V::ZERO, 1.)],
        };
        let mut p = V::Y * (-5.);
        obstacle.project(&mut p, V::Y * 2., &mut Contact::default(), true);
        assert!(p.distance(V::Y) < 1e-10);
    }

    #[test]
    fn grazing_segments_do_not_pass_through_a_sphere() {
        let obstacles = Obstacles {
            floor: 0.,
            balls: vec![(V::new(0., 2., 0.), 1.001)],
        };
        let old = V::new(0.99, 2.15328125, 0.);
        let mut p = V::new(0.99, 1.84671875, 0.);
        let mut hit = Contact::default();
        obstacles.project(&mut p, old, &mut hit, true);
        assert!(hit.push > 0.);
        for i in 0..=40 {
            assert!(old.lerp(p, i as f64 / 40.).distance(obstacles.balls[0].0) >= 1.001 - 1e-10);
        }
    }
    #[test]
    fn sweep_respects_floor_and_sphere_at_the_same_time() {
        let center = V::Y * 0.8;
        let obstacles = Obstacles {
            floor: 0.,
            balls: vec![(center, 1.)],
        };
        let mut p = V::ZERO;
        obstacles.project(&mut p, V::X, &mut Contact::default(), true);
        assert!(p.y >= 0.);
        assert!(p.distance(center) >= 1. - 1e-10, "{p:?}");
        assert!(p.abs_diff_eq(V::X * 0.6, 1e-10));
    }

    #[test]
    fn shared_contact_reaches_the_floor_on_the_near_side() {
        let obstacles = Obstacles {
            floor: 0.,
            balls: vec![(V::new(-0.75, 0.5, 0.), 1.), (V::new(0.75, 0.5, 0.), 1.)],
        };
        for sign in [-1., 1.] {
            let old = V::Z * sign;
            let mut p = old * 0.1;
            let mut hit = Contact {
                active: 3,
                ..Default::default()
            };
            obstacles.settle(&mut p, old, &mut hit).unwrap();
            assert!(p.z * sign > 0. && p.y == 0.);
            for &(center, r) in &obstacles.balls {
                assert!((p.distance(center) - r).abs() < 1e-10);
            }
        }
    }

    #[test]
    fn cloth_settles_in_the_crease_of_touching_and_overlapping_spheres() {
        let mut m = sheet(1.25, 0);
        for p in &mut m.positions {
            p.x += 1.;
        }
        let settings = Settings {
            substeps: 1,
            iterations: 1,
            stretch: 0.,
            bend: 0.,
            ..still()
        };
        for half in [1., 0.99, 0.8] {
            let mut spheres = [-half, half].map(|x| Sphere {
                center: Vec3::new(x, 1., -1.),
                radius: 1.,
            });
            for _ in 0..2 {
                let result = simulate(&m, &[], settings, &spheres, 5, 9, |_| true).unwrap();
                let height = 1. + ((1. + settings.thickness).powi(2) - half * half).sqrt();
                for frame in result.as_chunks::<4>().0.iter().skip(1) {
                    assert!((frame[0].y - height).abs() < 1e-5, "{half}: {:?}", frame[0]);
                    for p in frame {
                        for s in &spheres {
                            assert!(p.distance(s.center) >= s.radius + settings.thickness - 1e-6);
                        }
                    }
                }
                spheres.reverse();
            }
        }
    }

    #[test]
    fn source_and_pins_are_preserved_during_overlap_recovery() {
        let m = sheet(-0.1, 0);
        let s = Settings {
            gravity: 0.,
            ..still()
        };
        let out = simulate(&m, &[0], s, &[], 30, 8, |_| true).unwrap();
        assert_eq!(&out[..4], m.positions.as_slice());
        for frame in out.as_chunks::<4>().0.iter().skip(1) {
            assert_eq!(frame[0], m.positions[0]);
            assert!(
                frame[1..]
                    .iter()
                    .all(|p| p.y >= s.thickness - 1e-6 && p.y < 0.05)
            );
        }
    }

    #[test]
    fn reject_invalid_fans_inputs_and_cancel_at_the_requested_frame() {
        let bad = Mesh {
            positions: vec![Vec3::ZERO, Vec3::X, Vec3::Y, Vec3::NEG_X, Vec3::NEG_Y],
            triangles: vec![[0, 1, 2], [0, 3, 4]],
        };
        let call = |m: &Mesh, pins: &[u32], settings: Settings| {
            simulate(m, pins, settings, &[], 30, 8, |_| true)
        };
        assert!(call(&bad, &[], still()).is_err());
        let mut m = sheet(2., 1);
        assert!(call(&m, &[999], still()).is_err());
        assert!(
            call(
                &m,
                &[],
                Settings {
                    wind: Vec3::NAN,
                    ..still()
                }
            )
            .is_err()
        );
        let mut last = 0;
        let msg = simulate(&m, &[], still(), &[], 30, 8, |f| {
            assert_eq!(f, last + 1);
            last = f;
            f < 4
        })
        .unwrap_err();
        assert_eq!(last, 4);
        assert!(msg.contains("cancelled"));
        m.triangles.push(m.triangles[0]);
        assert!(call(&m, &[], still()).is_err());
    }
}
