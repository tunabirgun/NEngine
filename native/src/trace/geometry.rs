use super::*;
use crate::{
    mesh::Mesh,
    scene::{Object, Transform},
};
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec3, Vec4};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

#[repr(C)]
#[derive(Pod, Zeroable, Clone, Copy)]
pub(super) struct Vertex {
    pub position_u: Vec4,
    pub normal_v: Vec4,
    pub color: Vec4,
}

#[repr(C)]
#[derive(Pod, Zeroable, Clone, Copy)]
pub(super) struct Surface {
    base: Vec4,
    finish: Vec4,
    pattern: Vec4,
    image: [u32; 4],
    finish_image: [u32; 4],
    inverse: Mat4,
    optics: Vec4,
}

pub(super) struct Geometry {
    pub nodes: Vec<bvh::Node>,
    pub indices: Vec<[u32; 4]>,
    pub vertices: Vec<Vertex>,
    pub surfaces: Vec<Surface>,
    pub texels: Vec<u32>,
    poses: Vec<Pose>,
    needs_refit: bool,
    vertex_updates: Vec<Range<usize>>,
    moving: Vec<bool>,
    moving_triangles: usize,
    sparse: Option<bvh::Sparse>,
}

struct Pose {
    mesh: Arc<Mesh>,
    transform: Transform,
    // Keep angle-weighted local normals only for rigid animated meshes.
    normals: Option<Arc<Vec<Vec3>>>,
}

fn particles(scene: &Scene) -> Option<Object> {
    if !scene.emitter.enabled {
        return None;
    }
    let tick = (scene.frame - 1) * 256 + 1 + scene.subframe_ticks;
    scene.emitter.sample(tick, scene.fps * 256)
}

fn transform_vertices(
    obj: &Object,
    normals: Option<&[Vec3]>,
    cancel: &AtomicBool,
    mut write: impl FnMut(usize, Vec3, Vec3),
) -> Result<Mat4, String> {
    let world = obj.matrix();
    let inv = world.inverse();
    if !inv.is_finite() {
        return Err("A mesh has a singular transform".into());
    }
    let normal = inv.transpose();
    for (i, &v) in obj.mesh.positions.iter().enumerate() {
        if i.is_multiple_of(4096) && cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let p = world.transform_point3(v);
        let n = normals.map_or(Vec3::ZERO, |values| {
            normal.transform_vector3(values[i]).normalize_or_zero()
        });
        if !p.is_finite() || !n.is_finite() {
            return Err("Non-finite vertex in path tracing mesh".into());
        }
        write(i, p, n);
    }
    Ok(inv)
}

impl Geometry {
    pub fn new(scene: &Scene, cancel: &AtomicBool) -> Result<Self, String> {
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        let mut vertices = Vec::new();
        let mut surfaces = Vec::new();
        let mut offsets = HashMap::new();
        let mut shared_normals = HashMap::new();
        let mut texels = Vec::new();
        // The scene keeps each nonempty pixel allocation alive throughout packing.
        // Different colors and UV layouts can share one finish image.
        let mut pack = |rgba: &[u8]| {
            *offsets.entry(rgba.as_ptr()).or_insert_with(|| {
                let offset = texels.len() as u32;
                texels.extend(
                    rgba.as_chunks::<4>()
                        .0
                        .iter()
                        .copied()
                        .map(u32::from_le_bytes),
                );
                offset
            })
        };
        let mut poses = Vec::new();
        let particles = particles(scene);
        for obj in scene
            .objects
            .iter()
            .chain(particles.iter())
            .filter(|o| o.visible)
        {
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let mesh = &obj.mesh;
            if positions.len() + mesh.triangles.len() > 512_000
                || vertices.len() + mesh.positions.len() > 1_536_000
            {
                return Err("Path tracing supports up to 512,000 visible triangles and 1,536,000 vertices. Hide objects or simplify meshes.".into());
            }
            let base = vertices.len() as u32;
            let surface = surfaces.len() as u32;
            // Share local normals across copies. Each instance still applies
            // its own inverse transpose, including nonuniform scale.
            let normals = obj.smooth.then(|| {
                if Arc::strong_count(mesh) == 1 {
                    return Arc::new(mesh.normals());
                }
                shared_normals
                    .entry(Arc::as_ptr(mesh))
                    .or_insert_with(|| Arc::new(mesh.normals()))
                    .clone()
            });
            let local = normals.as_deref().map(Vec::as_slice);
            let inv = transform_vertices(obj, local, cancel, |i, p, n| {
                let uv = obj.texture.as_ref().map_or(glam::Vec2::ZERO, |t| t.uv[i]);
                let color = obj
                    .vertex_colors
                    .as_ref()
                    .map_or(Vec4::ONE, |layer| layer[i]);
                vertices.push(Vertex {
                    position_u: p.extend(uv.x),
                    normal_v: n.extend(uv.y),
                    color,
                });
            })?;
            poses.push(Pose {
                mesh: mesh.clone(),
                transform: obj.transform,
                normals: normals
                    .filter(|_| !obj.keys.is_empty() && obj.rig.is_none() && obj.cloth.is_none()),
            });
            for &tri in &mesh.triangles {
                let ids = tri.map(|i| i + base);
                positions.push(ids.map(|i| vertices[i as usize].position_u.truncate()));
                indices.push([ids[0], ids[1], ids[2], surface]);
            }
            let mut image = [0, 0, 0, u32::from(obj.cast_shadow)];
            let mut finish_image = [0; 4];
            if let Some(t) = &obj.texture {
                image[..3].copy_from_slice(&[pack(&t.rgba), t.width, t.height]);
                if let Some(map) = &t.finish {
                    finish_image = [pack(&map.rgba), map.width, map.height, 0];
                }
            }
            let m = obj.material;
            surfaces.push(Surface {
                base: m.color.extend(m.emission),
                finish: Vec4::new(
                    m.roughness,
                    m.metallic,
                    m.opacity,
                    m.alpha_cutoff.unwrap_or(-1.),
                ),
                pattern: Vec4::new(
                    m.pattern as f32,
                    m.frequency,
                    m.contrast,
                    f32::from(m.use_texture_alpha),
                ),
                image,
                finish_image,
                inverse: inv,
                optics: m.glass.map_or(Vec4::ZERO, |g| {
                    Vec4::new(g.ior, g.distance.recip(), f32::from(obj.blended()), 0.)
                }),
            });
        }
        drop(shared_normals);
        let (nodes, order) = bvh::build(&positions)?;
        let indices = order.iter().map(|&i| indices[i as usize]).collect();
        if texels.is_empty() {
            texels.push(u32::MAX);
        }
        Ok(Self {
            nodes,
            indices,
            vertices,
            surfaces,
            texels,
            moving: vec![false; poses.len()],
            moving_triangles: 0,
            vertex_updates: Vec::new(),
            sparse: None,
            poses,
            needs_refit: false,
        })
    }

    /// Area-weighted traversal proxy, normalized for changes of scene scale.
    pub(super) fn cost(&self) -> f64 {
        fn area(n: &bvh::Node) -> f64 {
            let d = n.hi.as_dvec3() - n.lo.as_dvec3();
            d.x * d.y + d.y * d.z + d.z * d.x
        }
        self.nodes
            .iter()
            .map(|n| area(n) * f64::from(n.count.max(1)))
            .sum::<f64>()
            / area(&self.nodes[0])
    }

    /// Keep a correct refit if a new partition would cost almost as much
    /// or no longer fits the adapter's reserved node storage.
    pub(super) fn repartition(
        &mut self,
        baseline: &mut f64,
        capacity: usize,
    ) -> Result<bool, String> {
        let cost = self.cost();
        if cost <= 2. * *baseline {
            return Ok(false);
        }
        let positions: Vec<_> = self
            .indices
            .iter()
            .map(|&[a, b, c, _]| [a, b, c].map(|i| self.vertices[i as usize].position_u.truncate()))
            .collect();
        let (nodes, order) = bvh::build(&positions)?;
        *baseline = cost;
        if nodes.len() > capacity {
            return Ok(false);
        }
        let old = std::mem::replace(&mut self.nodes, nodes);
        let revised = self.cost();
        if revised >= cost * 0.85 {
            self.nodes = old;
            return Ok(false);
        }
        self.indices = order
            .into_iter()
            .map(|i| self.indices[i as usize])
            .collect();
        // The plan refers to slots in the previous partition.
        self.sparse = None;
        *baseline = revised;
        Ok(true)
    }

    pub(super) fn vertex_updates(&self) -> &[Range<usize>] {
        &self.vertex_updates
    }

    pub(super) fn node_updates(&self) -> &[u32] {
        self.sparse.as_ref().map_or(&[], |plan| plan.changed())
    }

    /// Reuse the shutter's original triangle order and material data. Exposure
    /// samples can change transforms and positions but never the topology.
    pub(super) fn refit(&mut self, scene: &Scene, cancel: &AtomicBool) -> Result<bool, String> {
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        let particles = particles(scene);
        let mut objects = scene
            .objects
            .iter()
            .filter(|o| o.visible)
            .chain(particles.iter());
        let topology = "Visible mesh topology changed during the exposure";
        // If an earlier update was interrupted, rewrite every vertex and slab.
        let retry = self.needs_refit;
        self.vertex_updates.clear();
        if retry {
            self.sparse = None;
        }
        let mut base = 0;
        for (id, (pose, surface)) in self.poses.iter_mut().zip(&mut self.surfaces).enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let obj = objects.next().ok_or(topology)?;
            let mesh = &obj.mesh;
            let end = base + mesh.positions.len();
            let deformed = if Arc::ptr_eq(&pose.mesh, mesh) {
                false
            } else {
                if mesh.positions.len() != pose.mesh.positions.len()
                    || mesh.triangles != pose.mesh.triangles
                {
                    return Err(topology.into());
                }
                mesh.positions != pose.mesh.positions
            };
            if retry || deformed || obj.transform != pose.transform {
                self.needs_refit = true;
                if !retry && !self.moving[id] {
                    // Grow the set only when a previously static object moves.
                    // Holding a pose never invalidates a prepared traversal.
                    self.moving[id] = true;
                    self.moving_triangles += mesh.triangles.len();
                    self.sparse = None;
                }
                if let Some(r) = self.vertex_updates.last_mut()
                    && r.end == base
                {
                    r.end = end;
                } else {
                    self.vertex_updates.push(base..end);
                }
                if deformed {
                    pose.normals = None;
                }
                let normals = if obj.smooth && pose.normals.is_none() {
                    Some(mesh.normals())
                } else {
                    None
                };
                let local = pose
                    .normals
                    .as_deref()
                    .or(normals.as_ref())
                    .map(Vec::as_slice);
                let vertices = &mut self.vertices[base..end];
                surface.inverse = transform_vertices(obj, local, cancel, |i, p, n| {
                    let vertex = &mut vertices[i];
                    vertex.position_u = p.extend(vertex.position_u.w);
                    vertex.normal_v = n.extend(vertex.normal_v.w);
                })?;
                pose.transform = obj.transform;
                pose.mesh = mesh.clone();
            }
            base = end;
        }
        if objects.next().is_some() {
            return Err(topology.into());
        }
        if !self.needs_refit {
            return Ok(false);
        }
        let triangle = |slot: usize| {
            let [a, b, c, _] = self.indices[slot];
            [a, b, c].map(|i| self.vertices[i as usize].position_u.truncate())
        };
        if let Some(plan) = &self.sparse {
            plan.update(&mut self.nodes, cancel, triangle)?;
        } else if !retry
            && self.indices.len() >= 4096
            && self.moving_triangles * 4 <= self.indices.len()
        {
            self.sparse = Some(bvh::Sparse::build(
                &mut self.nodes,
                cancel,
                triangle,
                |slot| self.moving[self.indices[slot][3] as usize],
            )?);
        } else {
            bvh::refit(&mut self.nodes, cancel, triangle)?;
        }
        self.needs_refit = false;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{effects::Emitter, scene::Texture};
    use glam::{Quat, Vec2};

    fn bytes<T: Pod>(data: &[T]) -> &[u8] {
        bytemuck::cast_slice(data)
    }

    #[test]
    #[ignore = "CPU diagnostic comparing the original hierarchy with fresh partitions"]
    fn measure_bvh_refit_quality() {
        // Dimensionless proxies, independent of CPU/GPU speed. The area metric
        // charges one unit per branch and one per candidate triangle. Camera
        // rays count box tests without pruning distant nodes after a hit.
        fn measure(world: &Geometry, scene: &Scene) -> (f64, f64) {
            let area = |n: &bvh::Node| {
                let d = n.hi.as_dvec3() - n.lo.as_dvec3();
                d.x * d.y + d.y * d.z + d.z * d.x
            };
            let cost = world
                .nodes
                .iter()
                .map(|n| area(n) * f64::from(n.count.max(1)))
                .sum::<f64>()
                / area(&world.nodes[0]);
            let eye = scene.camera.eye();
            let mut stack = Vec::with_capacity(48);
            let mut tests = 0_u64;
            for y in 0..20 {
                for x in 0..32 {
                    let uv = Vec2::new((x as f32 + 0.5) / 16., (y as f32 + 0.5) / 10.);
                    let inv = scene.camera.ray(uv - Vec2::ONE, 1.6).recip();
                    stack.push(0_usize);
                    while let Some(i) = stack.pop() {
                        let node = world.nodes[i];
                        tests += 1;
                        let a = (node.lo - eye) * inv;
                        let b = (node.hi - eye) * inv;
                        if node.count == 0
                            && a.min(b).max_element().max(0.) <= a.max(b).min_element()
                        {
                            let child = node.first as usize;
                            stack.extend([child, child + 1]);
                        }
                    }
                }
            }
            (cost, tests as f64 / 640.)
        }
        let compare = |name: &str, mut scene: Scene, frames: &[u32]| {
            let stop = AtomicBool::new(false);
            scene.seek(1).unwrap();
            let mut world = Geometry::new(&scene, &stop).unwrap();
            for &frame in frames {
                scene.seek(frame).unwrap();
                world.refit(&scene, &stop).unwrap();
                let fresh = Geometry::new(&scene, &stop).unwrap();
                assert_eq!(world.nodes[0].lo, fresh.nodes[0].lo);
                assert_eq!(world.nodes[0].hi, fresh.nodes[0].hi);
                assert_eq!(bytes(&world.vertices), bytes(&fresh.vertices));
                let (cost, tests) = measure(&world, &scene);
                let (base, boxes) = measure(&fresh, &scene);
                eprintln!(
                    "{name} frame {frame} · {} triangles · area cost {cost:.2}/{base:.2} ({:.2}×) · boxes/ray {tests:.2}/{boxes:.2} ({:.2}×)",
                    world.indices.len(),
                    cost / base,
                    tests / boxes
                );
            }
        };
        for (name, emitter) in [
            ("Embers", Emitter::embers()),
            ("Fountain", Emitter::fountain()),
            ("Snow", Emitter::snow()),
        ] {
            let mut scene = Scene::empty();
            let lifetime = (emitter.lifetime * scene.fps as f32).ceil() as u32;
            scene.emitter = emitter;
            compare(name, scene, &[1, 2, 13, 1 + lifetime, 120]);
        }
        compare("Collision", crate::dynamics::demo(), &[1, 60, 120]);
        compare("Pendulum", crate::dynamics::pendulum(), &[1, 70, 150]);
    }

    #[test]
    fn partition_only_changes_when_budget_and_area_allow() {
        let mut scene = Scene::empty();
        scene.emitter = Emitter::snow();
        let cancel = AtomicBool::new(false);
        let mut g = Geometry::new(&scene, &cancel).unwrap();
        let start = g.cost();
        let mut baseline = start;
        let capacity = g.nodes.len() * 5 / 4;
        assert!(!g.repartition(&mut baseline, capacity).unwrap());
        scene.seek(120).unwrap();
        assert!(g.refit(&scene, &cancel).unwrap());
        let inflated = g.cost();
        assert!(inflated > start * 2.);
        let original = g.indices.clone();
        assert!(!g.repartition(&mut baseline, 1).unwrap());
        assert_eq!(g.indices, original);
        baseline = start;
        assert!(g.repartition(&mut baseline, capacity).unwrap());
        assert!(g.cost() < inflated * 0.5);
        check_pose(&g, &scene);
        assert_eq!(baseline, g.cost());
        assert!(!g.repartition(&mut baseline, capacity).unwrap());
    }
    fn check_pose(world: &Geometry, scene: &Scene) {
        let rebuilt = Geometry::new(scene, &AtomicBool::new(false)).unwrap();
        assert_eq!(bytes(&world.vertices), bytes(&rebuilt.vertices));
        assert_eq!(bytes(&world.surfaces), bytes(&rebuilt.surfaces));
        assert_eq!(world.texels, rebuilt.texels);
        // A fresh SAH partition need not agree below the root. Every leaf
        // still has to cover its original slots and every branch its children.
        assert_eq!(world.nodes[0].lo, rebuilt.nodes[0].lo);
        assert_eq!(world.nodes[0].hi, rebuilt.nodes[0].hi);
        for n in &world.nodes {
            let start = n.first as usize;
            let inside = |p: Vec3| n.lo.cmple(p).all() && n.hi.cmpge(p).all();
            if n.count == 0 {
                for child in &world.nodes[start..start + 2] {
                    assert!(inside(child.lo) && inside(child.hi));
                }
            } else {
                for tri in &world.indices[start..start + n.count as usize] {
                    for &i in &tri[..3] {
                        assert!(inside(world.vertices[i as usize].position_u.truncate()));
                    }
                }
            }
        }
    }

    #[test]
    fn rigid_instances_share_local_normals_across_distinct_world_transforms() {
        let mut scene = Scene::empty();
        let tile = Object::new("Tile", Mesh::cube(), true);
        scene.objects = vec![tile; 128];
        for (i, object) in scene.objects.iter_mut().enumerate() {
            object.transform.position.x = i as f32 * 4.;
            object.keys.insert(1, object.transform);
            object.keys.insert(
                2,
                Transform {
                    rotation: Vec3::Y * i as f32,
                    scale: Vec3::new(0.5, 2., 1.),
                    ..object.transform
                },
            );
        }
        scene.objects[0].smooth = false;
        scene.objects[1].keys.clear();
        let cancel = AtomicBool::new(false);
        let mut world = Geometry::new(&scene, &cancel).unwrap();
        assert!(world.poses[0].normals.is_none() && world.poses[1].normals.is_none());
        let shared = world.poses[2].normals.clone().unwrap();
        assert_eq!(shared.as_slice(), scene.objects[2].mesh.normals());
        scene.seek(2).unwrap();
        assert!(world.refit(&scene, &cancel).unwrap());
        check_pose(&world, &scene);
        for pose in &world.poses[2..] {
            assert!(Arc::ptr_eq(&shared, pose.normals.as_ref().unwrap()));
        }
        let count = scene.objects[0].mesh.positions.len();
        assert_eq!(world.vertices[0].normal_v.truncate(), Vec3::ZERO);
        assert_ne!(
            world.vertices[2 * count].normal_v,
            world.vertices[127 * count].normal_v
        );
        Arc::make_mut(&mut scene.objects[2].mesh).positions[0].x -= 0.125;
        assert!(world.refit(&scene, &cancel).unwrap());
        assert!(world.poses[2].normals.is_none());
        assert!(Arc::ptr_eq(
            &shared,
            world.poses[3].normals.as_ref().unwrap()
        ));
        check_pose(&world, &scene);
    }

    #[test]
    fn finish_maps_share_storage_independently_of_color_and_survive_refit() {
        let mut scene = Scene::empty();
        let mut tile = Object::new("Tile", Mesh::cube(), false);
        tile.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![19, 53, 94, 255],
            uv: vec![Vec2::ZERO; tile.mesh.positions.len()],
            finish: Some(Arc::new(crate::texture::FinishMap {
                width: 2,
                height: 1,
                rgba: vec![0, 85, 170, 255, 0, 255, 0, 0],
            })),
        }));
        scene.objects = vec![tile; 3];
        let other = Arc::make_mut(scene.objects[2].texture.as_mut().unwrap());
        other.rgba[0] = 124;
        other.uv.fill(Vec2::ONE);
        let cancel = AtomicBool::new(false);
        let mut world = Geometry::new(&scene, &cancel).unwrap();
        assert_eq!(world.texels.len(), 4);
        assert_eq!(world.surfaces[0].image, world.surfaces[1].image);
        assert_eq!(world.surfaces[2].image[..3], [3, 1, 1]);
        for surface in &world.surfaces {
            assert_eq!(surface.finish_image, [1, 2, 1, 0]);
        }
        assert_eq!(world.texels[1].to_le_bytes(), [0, 85, 170, 255]);
        scene.objects[1].transform.position.x = 2.;
        assert!(world.refit(&scene, &cancel).unwrap());
        check_pose(&world, &scene);
    }

    #[test]
    fn transformed_and_deformed_meshes_keep_sorted_slots_and_exact_padding() {
        let mut scene = Scene::empty();
        let mut rigid = Object::new("Moving", Mesh::cube(), true);
        rigid.keys.insert(1, rigid.transform);
        rigid.keys.insert(
            2,
            Transform {
                position: Vec3::new(7., 5., -3.),
                rotation: Vec3::new(15., 50., 7.),
                scale: Vec3::new(1.2, 0.5, 2.3),
            },
        );
        let count = rigid.mesh.positions.len();
        rigid.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![17, 31, 81, 255],
            finish: None,
            uv: vec![Vec2::new(0.8, 0.2); count],
        }));
        rigid.vertex_colors = Some(Arc::new(vec![Vec4::splat(0.25); count]));
        let mut bound = Object::new("Deforming", Mesh::cube(), true);
        bound.bind_rig().unwrap();
        let rig = bound.rig.as_mut().unwrap();
        rig.key(1, true);
        rig.import_pose([Quat::from_rotation_z(0.3); 4], Some(2));
        scene.objects.extend([rigid, bound]);
        let cancel = AtomicBool::new(false);
        let mut world = Geometry::new(&scene, &cancel).unwrap();
        let nodes = world.nodes.clone();
        let order = world.indices.clone();
        for offset in [0.25, 0.75, 0.5, 0.] {
            let sample = scene.exposure_at(offset).unwrap();
            assert!(world.refit(&sample, &cancel).unwrap());
            assert_eq!(world.indices, order);
            check_pose(&world, &sample);
            assert!(!world.refit(&sample, &cancel).unwrap());
        }
        assert_eq!(bytes(&world.nodes), bytes(&nodes));
    }

    #[test]
    fn particle_build_and_refit_use_the_subframe_clock() {
        let mut scene = Scene::empty();
        scene.emitter = Emitter {
            count: 7,
            ..Emitter::fountain()
        };
        let cancel = AtomicBool::new(false);
        let first = scene.exposure_at(0.25).unwrap();
        let mut world = Geometry::new(&first, &cancel).unwrap();
        let expected = scene.emitter.sample(65, scene.fps * 256).unwrap();
        let p = expected
            .matrix()
            .transform_point3(expected.mesh.positions[0]);
        assert_eq!(world.vertices[0].position_u.truncate(), p);
        let next = scene.exposure_at(0.75).unwrap();
        assert!(world.refit(&next, &cancel).unwrap());
        assert_ne!(world.vertices[0].position_u.truncate(), p);
        check_pose(&world, &next);
        assert!(!world.refit(&next, &cancel).unwrap());
    }

    #[test]
    fn sparse_updates_rebuild_on_new_movers_and_recover_after_interruption() {
        let stop = AtomicBool::new(false);
        let mut scene = Scene::empty();
        let base = Object::new("Anchor", Mesh::rounded_cube(), true);
        let stride = base.mesh.positions.len();
        for i in 0..2 {
            let mut anchor = base.clone();
            anchor.transform.position.x = i as f32 * 6.;
            scene.objects.push(anchor);
            let mut tile = Object::new("Tile", Mesh::cube(), false);
            tile.transform.position = Vec3::new(i as f32 * 6., 3., 0.);
            scene.objects.push(tile);
        }
        let mut g = Geometry::new(&scene, &stop).unwrap();
        for (id, y) in [(1, 3.1), (1, 3.2), (3, 4.), (1, 3.3), (3, 4.5)] {
            let old_nodes = g.nodes.clone();
            scene.objects[id].transform.position.y = y;
            assert!(g.refit(&scene, &stop).unwrap());
            let start = if id == 1 { stride } else { 2 * stride + 8 };
            assert_eq!(g.vertex_updates().len(), 1);
            assert_eq!(g.vertex_updates()[0], start..start + 8);
            let dirty = g.node_updates();
            assert_eq!(dirty.first(), Some(&0));
            assert!(dirty.len() < g.nodes.len() / 4);
            for (i, (old, new)) in old_nodes.iter().zip(&g.nodes).enumerate() {
                if !dirty.contains(&(i as u32)) {
                    assert_eq!(bytemuck::bytes_of(old), bytemuck::bytes_of(new));
                }
            }
            let mut reference = old_nodes;
            bvh::refit(&mut reference, &stop, |slot| {
                let [a, b, c, _] = g.indices[slot];
                [a, b, c].map(|i| g.vertices[i as usize].position_u.truncate())
            })
            .unwrap();
            assert_eq!(bytes(&g.nodes), bytes(&reference));
        }
        let mut bad = scene.clone();
        bad.objects[1].transform.position.y = 0.;
        bad.objects[3].transform.scale = Vec3::ZERO;
        assert!(g.refit(&bad, &stop).is_err());
        assert!(g.refit(&scene, &stop).unwrap());
        assert!(g.node_updates().is_empty());
        assert_eq!(g.vertex_updates()[0], 0..g.vertices.len());
        check_pose(&g, &scene);
        scene.objects[0].transform.position.x += 0.25;
        g.refit(&scene, &stop).unwrap();
        assert!(g.node_updates().is_empty());
        check_pose(&g, &scene);
    }

    #[test]
    fn camera_motion_skips_geometry_and_invalid_updates_can_be_retried() {
        let mut scene = Scene::empty();
        scene
            .objects
            .push(Object::new("Still", Mesh::cube(), false));
        let cancel = AtomicBool::new(false);
        let mut world = Geometry::new(&scene, &cancel).unwrap();
        scene.camera.yaw += 0.5;
        assert!(!world.refit(&scene, &cancel).unwrap());
        check_pose(&world, &scene);
        assert!(world.refit(&scene, &AtomicBool::new(true)).is_err());
        let mut bad = scene.clone();
        Arc::make_mut(&mut bad.objects[0].mesh).triangles.swap(0, 1);
        assert!(world.refit(&bad, &cancel).is_err());
        let mut bad = scene.clone();
        let mesh = Arc::make_mut(&mut bad.objects[0].mesh);
        mesh.positions[0].y = 10.;
        mesh.positions[2].x = f32::NAN;
        assert!(world.refit(&bad, &cancel).is_err());
        assert!(world.refit(&scene, &cancel).unwrap());
        check_pose(&world, &scene);
    }
}
