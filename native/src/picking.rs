//! Local-space picking. A mesh keeps its tree across instancing, orbit and animation.
use crate::{
    mesh::Mesh,
    scene::{Camera, Hit, Scene},
};
use glam::{Vec2, Vec3};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{Arc, Weak},
};

const INDEX_THRESHOLD: usize = 128;
const BUILD_ON_QUERY: u8 = 4;
const LEAF_SIZE: usize = 8;

#[derive(Default)]
pub struct Picker {
    entries: HashMap<usize, Entry>,
}

struct Entry {
    source: Weak<Mesh>,
    bounds: Bounds,
    used: bool,
    contacts: u8,
    tree: Option<Tree>,
}

impl Picker {
    pub fn pick(
        &mut self,
        scene: &Scene,
        ndc: Vec2,
        aspect: f32,
        camera: Camera,
        local: Option<&BTreeSet<usize>>,
    ) -> Option<Hit> {
        let eye = camera.eye();
        let direction = camera.ray(ndc, aspect);
        let mut closest = None;
        let mut test = |index: usize| {
            let Some(object) = scene.objects.get(index).filter(|o| o.visible) else {
                return;
            };
            let inverse = object.matrix().inverse();
            let origin = inverse.transform_point3(eye);
            // Keep the inverse scale in the direction so t is comparable across instances.
            let dir = inverse.transform_vector3(direction);
            let ray = Ray { origin, dir };
            let mesh = &object.mesh;
            let mut query = Query {
                mesh,
                index,
                ray,
                closest: &mut closest,
            };
            if mesh.triangles.len() < INDEX_THRESHOLD {
                query.scan();
                return;
            }
            // Weak keeps pointer keys unique without keeping deleted vertex data alive.
            // Arc::make_mut detaches this identity even if only weak references remain.
            let key = Arc::as_ptr(mesh) as usize;
            let entry = self.entries.entry(key).or_insert_with(|| Entry {
                source: Arc::downgrade(mesh),
                bounds: mesh
                    .positions
                    .iter()
                    .copied()
                    .fold(Bounds::EMPTY, Bounds::extend),
                used: false,
                contacts: 0,
                tree: None,
            });
            entry.used = true;
            if entry.bounds.near(ray, query.limit()).is_none() {
                return;
            }
            if entry.tree.is_none() {
                entry.contacts += 1;
                if entry.contacts >= BUILD_ON_QUERY {
                    entry.tree = Some(Tree::build(mesh));
                }
            }
            if let Some(tree) = &entry.tree {
                tree.visit(0, &mut query);
            } else {
                query.scan();
            }
        };
        // Preserve scene indices and tie order, including during a stroke
        // against a frozen copy of the meshes.
        if let Some(members) = local {
            for &index in members {
                test(index);
            }
        } else {
            for index in 0..scene.objects.len() {
                test(index);
            }
        }
        // Undo history can still own a removed object. Keep only currently visible meshes.
        self.entries
            .retain(|_, e| std::mem::take(&mut e.used) && e.source.strong_count() > 0);
        closest
    }
}

#[derive(Clone, Copy)]
struct Ray {
    origin: Vec3,
    dir: Vec3,
}

struct Query<'a> {
    mesh: &'a Mesh,
    index: usize,
    ray: Ray,
    closest: &'a mut Option<Hit>,
}

impl Query<'_> {
    fn limit(&self) -> f32 {
        self.closest.as_ref().map_or(f32::INFINITY, |h| h.distance)
    }

    fn scan(&mut self) {
        for face in 0..self.mesh.triangles.len() {
            self.triangle(face);
        }
    }

    // Keep identical Möller–Trumbore arithmetic and near clip to Scene::pick.
    fn triangle(&mut self, face: usize) {
        let [a, b, c] = self.mesh.triangles[face].map(|i| self.mesh.positions[i as usize]);
        let e1 = b - a;
        let e2 = c - a;
        let Ray { origin, dir } = self.ray;
        let p = dir.cross(e2);
        let det = e1.dot(p);
        if det.abs() < 1e-12 {
            return;
        }
        let t = origin - a;
        let u = t.dot(p) / det;
        if !(0.0..=1.).contains(&u) {
            return;
        }
        let q = t.cross(e1);
        let v = dir.dot(q) / det;
        if v < 0. || u + v > 1. {
            return;
        }
        let distance = e2.dot(q) / det;
        // Traversal order can differ on a shared edge. Prefer original mesh order.
        if distance > 0.01
            && distance.is_finite()
            && self.closest.as_ref().is_none_or(|old| {
                distance < old.distance
                    || (distance == old.distance && (self.index, face) < (old.index, old.face))
            })
        {
            *self.closest = Some(Hit {
                index: self.index,
                face,
                point: origin + dir * distance,
                normal: e1.cross(e2).normalize_or_zero(),
                distance,
            });
        }
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    lo: Vec3,
    hi: Vec3,
}
impl Bounds {
    const EMPTY: Self = Self {
        lo: Vec3::splat(f32::INFINITY),
        hi: Vec3::splat(f32::NEG_INFINITY),
    };

    fn extend(self, p: Vec3) -> Self {
        Self {
            lo: self.lo.min(p),
            hi: self.hi.max(p),
        }
    }

    fn near(self, ray: Ray, limit: f32) -> Option<f32> {
        // Pad slabs for roundoff in the world-to-mesh transform and shared-edge hits.
        let pad = self
            .lo
            .abs()
            .max(self.hi.abs())
            .max(ray.origin.abs())
            .max(Vec3::ONE)
            * (8. * f32::EPSILON);
        let lower = self.lo - pad - ray.origin;
        let upper = self.hi + pad - ray.origin;
        let mut enter = 0.0_f32;
        let mut leave = limit;
        for axis in 0..3 {
            let d = ray.dir[axis];
            if d == 0. {
                if lower[axis] > 0. || upper[axis] < 0. {
                    return None;
                }
            } else {
                let a = lower[axis] / d;
                let b = upper[axis] / d;
                enter = enter.max(a.min(b));
                leave = leave.min(a.max(b));
                if enter > leave {
                    return None;
                }
            }
        }
        Some(enter)
    }
}

struct Tree {
    nodes: Vec<Node>,
    faces: Vec<u32>,
}

struct Node {
    bounds: Bounds,
    // A zero count marks a branch. Its left child follows it, and start points right.
    start: u32,
    count: u32,
}

impl Tree {
    fn build(mesh: &Mesh) -> Self {
        let mut centers: Vec<_> = mesh
            .triangles
            .iter()
            .enumerate()
            .map(|(i, face)| {
                let [a, b, c] = face.map(|j| mesh.positions[j as usize]);
                ((a + b + c) / 3., i as u32)
            })
            .collect();
        let leaves = centers.len().div_ceil(LEAF_SIZE).next_power_of_two();
        let mut tree = Self {
            nodes: Vec::with_capacity(2 * leaves - 1),
            faces: Vec::with_capacity(centers.len()),
        };
        tree.partition(mesh, &mut centers);
        tree
    }

    // Equal counts on the widest centroid axis cap recursion even for coincident faces.
    fn partition(&mut self, mesh: &Mesh, centers: &mut [(Vec3, u32)]) -> usize {
        let node = self.nodes.len();
        self.nodes.push(Node {
            bounds: Bounds::EMPTY,
            start: 0,
            count: 0,
        });
        if centers.len() <= LEAF_SIZE {
            let start = self.faces.len();
            let mut bounds = Bounds::EMPTY;
            for &(_, face) in centers.iter() {
                self.faces.push(face);
                for i in mesh.triangles[face as usize] {
                    bounds = bounds.extend(mesh.positions[i as usize]);
                }
            }
            self.nodes[node] = Node {
                bounds,
                start: start as u32,
                count: centers.len() as u32,
            };
        } else {
            let b = centers.iter().fold(Bounds::EMPTY, |b, &(p, _)| b.extend(p));
            let extent = b.hi - b.lo;
            let axis = if extent.x >= extent.y && extent.x >= extent.z {
                0
            } else if extent.y >= extent.z {
                1
            } else {
                2
            };
            let mid = centers.len() / 2;
            centers.select_nth_unstable_by(mid, |a, b| {
                a.0[axis].total_cmp(&b.0[axis]).then(a.1.cmp(&b.1))
            });
            let (a, b) = centers.split_at_mut(mid);
            let left = self.partition(mesh, a);
            let right = self.partition(mesh, b);
            let rhs = self.nodes[right].bounds;
            self.nodes[node].bounds = self.nodes[left].bounds.extend(rhs.lo).extend(rhs.hi);
            self.nodes[node].start = right as u32;
        }
        node
    }

    fn visit(&self, id: usize, query: &mut Query<'_>) {
        let node = &self.nodes[id];
        let start = node.start as usize;
        if node.count > 0 {
            for &face in &self.faces[start..start + node.count as usize] {
                query.triangle(face as usize);
            }
            return;
        }
        let (left, right) = (id + 1, start);
        let distance = |i: usize| self.nodes[i].bounds.near(query.ray, query.limit());
        match (distance(left), distance(right)) {
            (Some(a), Some(b)) => {
                let (first, second) = if a <= b { (left, right) } else { (right, left) };
                self.visit(first, query);
                if a.max(b) <= query.limit() {
                    self.visit(second, query);
                }
            }
            (Some(_), None) => self.visit(left, query),
            (None, Some(_)) => self.visit(right, query),
            (None, None) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::Object;
    use std::{hint::black_box, time::Instant};

    fn centered(mesh: Mesh) -> Scene {
        let mut scene = Scene::empty();
        scene.camera.target = Vec3::ZERO;
        scene.camera.yaw = 0.;
        scene.camera.pitch = 0.;
        scene.camera.distance = 5.;
        scene.objects.push(Object::new("Target", mesh, false));
        scene
    }

    fn sample(i: usize) -> Vec2 {
        let u = (i * 103 % 257) as f32 / 128. - 1.;
        let v = (i * 43 % 251) as f32 / 125. - 1.;
        Vec2::new(u, v)
    }

    fn compare(picker: &mut Picker, scene: &Scene, p: Vec2, aspect: f32) {
        let expected = scene.pick(p, aspect);
        let actual = picker.pick(scene, p, aspect, scene.camera, None);
        match (expected, actual) {
            (Some(a), Some(b)) => {
                assert_eq!((a.index, a.face), (b.index, b.face), "at {p:?}");
                assert_eq!(a.distance, b.distance);
                assert_eq!(a.point, b.point);
                assert_eq!(a.normal, b.normal);
            }
            (None, None) => {}
            pair => panic!("Disagreement at {p:?}: {pair:?}"),
        }
    }

    fn verify(scene: &Scene) -> Picker {
        let mut picker = Picker::default();
        for _ in 0..=BUILD_ON_QUERY {
            compare(&mut picker, scene, Vec2::ZERO, 1.);
        }
        for i in 0..96 {
            compare(&mut picker, scene, sample(i), [1., 16. / 9., 0.75][i % 3]);
        }
        assert!(picker.entries.values().any(|entry| entry.tree.is_some()));
        picker
    }

    #[test]
    fn studio_and_loggia_match_exhaustive_picking() {
        verify(&Scene::default());
        verify(&crate::loggia::loggia());
    }

    #[test]
    fn local_view_picks_through_excluded_instances_but_skips_hidden_members() {
        for mesh in [Mesh::cube(), Mesh::sphere()] {
            let mut scene = centered(mesh);
            scene.objects.push(scene.objects[0].clone());
            scene.objects[0].transform.position.z = 2.;
            let local = BTreeSet::from([1]);
            let mut picker = Picker::default();
            let mut hit = |s: &Scene, scope: Option<&BTreeSet<usize>>| {
                picker
                    .pick(s, Vec2::ZERO, 1., s.camera, scope)
                    .map(|h| h.index)
            };
            assert_eq!(hit(&scene, None), Some(0));
            for _ in 0..=BUILD_ON_QUERY {
                assert_eq!(hit(&scene, Some(&local)), Some(1));
            }
            scene.objects[1].visible = false;
            assert_eq!(hit(&scene, Some(&local)), None);
            assert_eq!(hit(&scene, None), Some(0));
        }
    }

    #[test]
    fn instancing_with_rotated_nonuniform_scales_reuses_one_tree() {
        let mut scene = centered(Mesh::icosphere());
        scene.objects[0].transform.scale = Vec3::new(0.65, 1.24, 0.85);
        scene.objects[0].transform.rotation = Vec3::new(50., 23., -11.);
        let mut near = scene.objects[0].clone();
        near.transform.position = Vec3::new(0.35, -0.12, 1.);
        near.transform.rotation = Vec3::new(2., 178., 51.);
        near.transform.scale = Vec3::new(0.34, 0.57, 0.27);
        scene.objects.push(near);
        let mut picker = verify(&scene);
        assert_eq!(picker.entries.len(), 1);
        scene.objects[1].visible = false;
        scene.objects[0].transform.position = Vec3::new(0.1, 0.2, -1.);
        for i in 0..15 {
            compare(&mut picker, &scene, sample(i), 1.2);
        }
        assert_eq!(picker.entries.len(), 1);
    }

    #[test]
    fn aligned_rays_and_shared_edge_ties_follow_original_face_order() {
        let mut mesh = Mesh::cube();
        for _ in 0..3 {
            mesh.subdivide(false);
        }
        let mut scene = centered(mesh);
        scene.objects.push(scene.objects[0].clone());
        let mut picker = verify(&scene);
        let center = picker
            .pick(&scene, Vec2::ZERO, 1., scene.camera, None)
            .unwrap();
        assert_eq!(center.index, 0);
        scene.camera.distance = 0.5;
        compare(&mut picker, &scene, Vec2::ZERO, 1.);
        let camera = scene.camera;
        scene.camera.target = Vec3::X * 20.;
        assert!(scene.pick(Vec2::ZERO, 1.).is_none());
        assert!(picker.pick(&scene, Vec2::ZERO, 1., camera, None).is_some());
    }

    #[test]
    fn edits_retire_stale_geometry_without_rebuilding_on_every_stroke() {
        let mut scene = centered(Mesh::sphere());
        let mut picker = verify(&scene);
        let old = scene.objects[0].mesh.clone();
        let old_id = Arc::as_ptr(&old) as usize;
        for p in &mut Arc::make_mut(&mut scene.objects[0].mesh).positions {
            p.x += 20.;
        }
        compare(&mut picker, &scene, Vec2::ZERO, 1.);
        assert_eq!(picker.entries.len(), 1);
        assert!(!picker.entries.contains_key(&old_id));
        scene.objects[0].mesh = old;
        for _ in 0..12 {
            for p in &mut Arc::make_mut(&mut scene.objects[0].mesh).positions {
                p.z += 0.01;
            }
            compare(&mut picker, &scene, Vec2::ZERO, 1.);
            assert_eq!(picker.entries.len(), 1);
            assert!(picker.entries.values().all(|e| e.tree.is_none()));
        }
        scene.objects.clear();
        compare(&mut picker, &scene, Vec2::ZERO, 1.);
        assert!(picker.entries.is_empty());
        let scene = centered(Mesh::cube());
        for _ in 0..=BUILD_ON_QUERY {
            compare(&mut picker, &scene, Vec2::ZERO, 1.);
        }
        assert!(picker.entries.is_empty());
    }

    #[test]
    #[ignore = "Run optimized, single-threaded with --nocapture for picking timings"]
    fn benchmark() {
        fn measure(name: &str, scene: &Scene, scale: f32) {
            let mut picker = Picker::default();
            let count = if cfg!(debug_assertions) { 32 } else { 256 };
            let points: Vec<_> = (0..count).map(|i| sample(i) * scale).collect();
            let start = Instant::now();
            for &p in &points {
                black_box(scene.pick(black_box(p), 1.));
            }
            let brute = start.elapsed().as_secs_f64() * 1e6 / count as f64;
            let start = Instant::now();
            for &p in &points {
                black_box(picker.pick(scene, black_box(p), 1., scene.camera, None));
            }
            let cold = start.elapsed().as_secs_f64() * 1e6 / count as f64;
            let start = Instant::now();
            for &p in &points {
                black_box(picker.pick(scene, black_box(p), 1., scene.camera, None));
            }
            let warm = start.elapsed().as_secs_f64() * 1e6 / count as f64;
            let indexed = picker.entries.values().filter(|e| e.tree.is_some()).count();
            let faces: usize = scene.objects.iter().map(|o| o.mesh.triangles.len()).sum();
            let payback = if brute > warm {
                ((cold - warm) * count as f64 / (brute - warm))
                    .max(0.)
                    .ceil()
            } else {
                f64::INFINITY
            };
            println!(
                "{name} {faces} triangles, {indexed} trees, {count} rays: direct {brute:.2} µs/ray, with build {cold:.2}, warm {warm:.2}, amortized after ~{payback} queries"
            );
        }
        let mut mesh = Mesh::cube();
        for level in 0..=6 {
            if level > 0 {
                mesh.subdivide(false);
            }
            measure("Dense cube", &centered(mesh.clone()), 0.65);
        }
        measure("Studio", &Scene::default(), 1.);
        measure("Loggia", &crate::loggia::loggia(), 1.);
    }
}
