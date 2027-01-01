//! Offline sheet simulation. The solver works in world space, then the
//! immutable object-space bake is shared by undo, playback and export.
use crate::{
    mesh::Mesh,
    scene::{Object, Scene},
};
use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
mod solver;

pub const MAX_POINTS: usize = 2_000_000;
const MAX_FRAMES: u32 = 600;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    pub gravity: f32,
    pub wind: Vec3,
    pub gust: f32,
    pub damping: f32,
    pub stretch: f32,
    pub bend: f32,
    pub floor: f32,
    pub thickness: f32,
    pub substeps: u32,
    pub iterations: u32,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            gravity: 9.81,
            wind: Vec3::new(1.2, 0., 2.2),
            gust: 0.45,
            damping: 0.12,
            stretch: 0.96,
            bend: 0.28,
            floor: 0.,
            thickness: 0.012,
            substeps: 4,
            iterations: 5,
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Sphere {
    pub center: Vec3,
    pub radius: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Bake {
    fps: u32,
    frames: u32,
    #[serde(with = "positions")]
    points: Vec<Vec3>,
}

mod positions {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde::{Deserializer, Serializer, de::Error};
    pub fn serialize<S: Serializer>(v: &[Vec3], s: S) -> Result<S::Ok, S::Error> {
        let mut bytes = Vec::with_capacity(v.len() * 12);
        for p in v {
            for f in p.to_array() {
                bytes.extend(f.to_le_bytes());
            }
        }
        s.serialize_str(&STANDARD.encode(bytes))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Vec3>, D::Error> {
        let encoded = String::deserialize(d)?;
        if encoded.len() > MAX_POINTS * 16 {
            return Err(D::Error::custom("Cloth cache is too large"));
        }
        let bytes = STANDARD.decode(encoded).map_err(D::Error::custom)?;
        let (points, tail) = bytes.as_chunks::<12>();
        if !tail.is_empty() {
            return Err(D::Error::custom("Cloth cache is truncated"));
        }
        points
            .iter()
            .map(|v| {
                let p = Vec3::from_array(std::array::from_fn(|i| {
                    f32::from_le_bytes(v[4 * i..4 * i + 4].try_into().unwrap())
                }));
                if !p.is_finite() {
                    return Err(D::Error::custom("Invalid cloth position"));
                }
                Ok(p)
            })
            .collect()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Cloth {
    pub settings: Settings,
    pub pins: Arc<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bake: Option<Arc<Bake>>,
}

impl Cloth {
    pub fn frames(&self) -> u32 {
        self.bake.as_ref().map_or(0, |b| b.frames)
    }
    pub fn fps(&self) -> Option<u32> {
        self.bake.as_ref().map(|b| b.fps)
    }
    pub fn clear(&mut self) {
        self.bake = None;
    }
    pub fn history_bytes(&self, seen: &mut std::collections::HashSet<*const ()>) -> usize {
        let count = if seen.insert(Arc::as_ptr(&self.pins).cast()) {
            self.pins.capacity() * 4
        } else {
            0
        };
        count
            + self
                .bake
                .as_ref()
                .filter(|b| seen.insert(Arc::as_ptr(b).cast()))
                .map_or(0, |b| b.points.capacity() * size_of::<Vec3>())
    }
    pub fn validate(&self, rest: &Mesh) -> Result<usize, String> {
        let n = rest.positions.len();
        if n > 6000 || rest.triangles.len() > 14000 || n < 3 {
            return Err("Cloth supports up to 6,000 vertices and 14,000 faces per sheet".into());
        }
        if self.pins.len() > n
            || self.pins.windows(2).any(|w| w[0] >= w[1])
            || self.pins.last().is_some_and(|&i| i as usize >= n)
        {
            return Err("Invalid cloth pin selection".into());
        }
        let s = self.settings;
        if !(0.0..=100.).contains(&s.gravity)
            || !s.wind.is_finite()
            || s.wind.abs().max_element() > 50.
            || [s.gust, s.damping, s.stretch, s.bend]
                .iter()
                .any(|x| !(0.0..=1.).contains(x))
            || !(0.0001..=1.).contains(&s.thickness)
            || !(-1e5..=1e5).contains(&s.floor)
            || !(1..=16).contains(&s.substeps)
            || !(1..=16).contains(&s.iterations)
        {
            return Err("Invalid cloth simulation settings".into());
        }
        if let Some(b) = &self.bake {
            if !(1..=MAX_FRAMES).contains(&b.frames)
                || !(1..=240).contains(&b.fps)
                || b.points.len() != n * b.frames as usize
                || b.points[..n] != rest.positions
            {
                return Err("Cached cloth frames do not match the rest mesh".into());
            }
            Ok(b.points.len())
        } else {
            Ok(0)
        }
    }
    // Validate the entire cache at ingestion. Timeline sampling then touches
    // only the two poses needed for a shutter sample.
    pub fn check_cache(&self, rest: &Mesh) -> Result<(), String> {
        self.validate(rest)?;
        let Some(cache) = &self.bake else {
            return Ok(());
        };
        let mut mesh = rest.clone();
        for (i, frame) in cache.points.chunks_exact(rest.positions.len()).enumerate() {
            if self
                .pins
                .iter()
                .any(|&pin| frame[pin as usize] != rest.positions[pin as usize])
            {
                return Err(format!("Pinned cloth vertex moved at frame {}", i + 1));
            }
            mesh.positions.copy_from_slice(frame);
            mesh.validate()
                .map_err(|why| format!("Invalid cloth at frame {} · {why}", i + 1))?;
        }
        Ok(())
    }
    pub fn positions(&self, frame: u32) -> Option<&[Vec3]> {
        let b = self.bake.as_ref()?;
        let n = b.points.len().checked_div(b.frames as usize)?;
        let i = frame.saturating_sub(1).min(b.frames - 1) as usize * n;
        b.points.get(i..i + n)
    }
    pub fn sample(&self, rest: &Mesh, frame: u32, fraction: f32) -> Result<Mesh, String> {
        let Some(a) = self.positions(frame) else {
            return Ok(rest.clone());
        };
        if a.len() != rest.positions.len() || !(0.0..=1.).contains(&fraction) {
            return Err("Invalid cloth sample".into());
        }
        let positions = if fraction == 0. || frame >= self.frames() {
            a.to_vec()
        } else {
            let b = self.positions(frame + 1).ok_or("Missing cloth frame")?;
            a.iter().zip(b).map(|(x, y)| x.lerp(*y, fraction)).collect()
        };
        let mesh = Mesh {
            positions,
            triangles: rest.triangles.clone(),
        };
        mesh.validate()?;
        Ok(mesh)
    }
}

pub fn attach(o: &mut Object, mut pins: Vec<u32>) -> Result<(), String> {
    if !o.body.is_disabled() || o.base.is_some() || !o.keys.is_empty() {
        return Err(
            "Use an unkeyed mesh with rigid physics off. Apply modifiers or bake a pose first."
                .into(),
        );
    }
    pins.sort_unstable();
    pins.dedup();
    let cloth = Cloth {
        pins: Arc::new(pins),
        ..Default::default()
    };
    cloth.validate(&o.mesh)?;
    o.base = Some(o.mesh.clone());
    o.cloth = Some(cloth);
    Ok(())
}

pub fn bake(scene: &mut Scene, mut progress: impl FnMut(u32) -> bool) -> Result<(), String> {
    scene.validate()?;
    if !(2..=MAX_FRAMES).contains(&scene.end) {
        return Err("Choose 2–600 frames for a cloth bake".into());
    }
    let spheres = crate::dynamics::cloth_spheres(scene)?;
    let mut budget = [0u64; 3];
    let mut jobs = Vec::new();
    for (i, o) in scene.objects.iter().enumerate() {
        let Some(c) = &o.cloth else {
            continue;
        };
        if !o.keys.is_empty() {
            return Err(format!(
                "{} has transform keys. Bake cloth before adding object motion.",
                o.name
            ));
        }
        let n = o.mesh.positions.len() as u64 * scene.end as u64;
        let steps = n * u64::from(c.settings.substeps);
        budget[0] += n;
        budget[1] += steps * u64::from(c.settings.iterations);
        budget[2] += steps * spheres.len() as u64;
        jobs.push(i);
    }
    if jobs.is_empty() {
        return Err("Enable cloth on at least one mesh".into());
    }
    if budget[0] > MAX_POINTS as u64 || budget[1] > 60_000_000 || budget[2] > 150_000_000 {
        return Err("Cloth bake exceeds the cache or solve budget. Reduce frames, mesh density or solver steps.".into());
    }
    let mut result = scene.clone();
    for (index, &i) in jobs.iter().enumerate() {
        let obj = &mut result.objects[i];
        let model = obj.matrix();
        let inverse = model.inverse();
        if !inverse.is_finite() {
            return Err("Cannot invert the sheet transform".into());
        }
        let rest = obj.base.as_deref().ok_or("Missing cloth source")?;
        let mut mesh = rest.clone();
        for p in &mut mesh.positions {
            *p = model.transform_point3(*p);
        }
        mesh.validate()?;
        let c = obj.cloth.as_mut().unwrap();
        let mut points = solver::simulate(
            &mesh,
            &c.pins,
            c.settings,
            &spheres,
            scene.fps,
            scene.end,
            |f| progress((index as u32 * scene.end + f) / jobs.len() as u32),
        )
        .map_err(|why| format!("{} · {why}", obj.name))?;
        let n = rest.positions.len();
        if points.len() != n * scene.end as usize {
            return Err("Incomplete cloth bake".into());
        }
        for (f, frame) in points.chunks_exact_mut(n).enumerate() {
            if f == 0 {
                frame.copy_from_slice(&rest.positions);
            } else {
                for p in frame.iter_mut() {
                    *p = inverse.transform_point3(*p);
                }
                for &pin in c.pins.iter() {
                    frame[pin as usize] = rest.positions[pin as usize];
                }
            }
            mesh.positions.copy_from_slice(frame);
            mesh.validate()
                .map_err(|why| format!("{} frame {} · {why}", obj.name, f + 1))?;
        }
        c.bake = Some(Arc::new(Bake {
            fps: scene.fps,
            frames: scene.end,
            points,
        }));
    }
    result.seek(scene.frame)?;
    result.validate()?;
    *scene = result;
    Ok(())
}

/// A regular XY grid with consistent winding and a slight seed ripple.
pub fn sheet() -> Mesh {
    const W: u32 = 32;
    const H: u32 = 24;
    let mut mesh = Mesh::default();
    for j in 0..=H {
        for i in 0..=W {
            let u = i as f32 / W as f32;
            let v = j as f32 / H as f32;
            mesh.positions.push(Vec3::new(
                (u - 0.5) * 2.,
                0.75 - 1.5 * v,
                0.012 * v * (u * 19.).sin(),
            ));
            if i > 0 && j > 0 {
                let d = j * (W + 1) + i;
                let [a, b, c] = [d - W - 2, d - W - 1, d - 1];
                mesh.triangles.extend([[a, c, b], [b, c, d]]);
            }
        }
    }
    mesh
}

pub fn top_edge(mesh: &Mesh) -> Vec<u32> {
    let y = mesh
        .positions
        .iter()
        .map(|p| p.y)
        .fold(f32::NEG_INFINITY, f32::max);
    mesh.positions
        .iter()
        .enumerate()
        .filter(|(_, p)| (p.y - y).abs() <= 1e-5)
        .map(|(i, _)| i as u32)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files;

    fn fixture() -> Scene {
        let mut s = Scene::empty();
        s.end = 16;
        s.fps = 30;
        let mut o = Object::new("Sheet", Mesh::plane(), true);
        o.transform.position.y = 2.;
        attach(&mut o, vec![1, 0, 0]).unwrap();
        s.objects.push(o);
        bake(&mut s, |_| true).unwrap();
        s
    }

    #[test]
    fn cached_mesh_reloads_at_playhead_and_matches_its_own_subframes() {
        let mut s = fixture();
        s.seek(8).unwrap();
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("Cached.noetic");
        files::save(&s, &path, false).unwrap();
        let mut loaded = files::load(&path).unwrap();
        assert_eq!(loaded.version, 8);
        assert_eq!(s.objects[0].mesh, loaded.objects[0].mesh);
        let at = |s: &Scene| s.objects[0].mesh.positions[2];
        let middle = at(&loaded.exposure_at(0.5).unwrap());
        loaded.seek(9).unwrap();
        assert_eq!(middle, at(&s).lerp(at(&loaded), 0.5));
        let report = crate::motion_check::check(&loaded, false).unwrap().text();
        assert!(report.contains("Cloth · Sheet"));
        assert!(report.contains("0 held transitions"));
        loaded.loop_exposure = true;
        loaded.seek(1).unwrap();
        assert_eq!(at(&loaded.exposure_at(-0.25).unwrap()), at(&loaded));
        loaded.seek(16).unwrap();
        assert_eq!(at(&loaded.exposure_at(0.25).unwrap()), at(&loaded));
    }

    #[test]
    fn late_degeneracy_or_drift_rejected_before_playback() {
        for pinned in [false, true] {
            let mut s = fixture();
            let c = s.objects[0].cloth.as_mut().unwrap();
            let b = Arc::make_mut(c.bake.as_mut().unwrap());
            if pinned {
                b.points[8].y += 0.25;
            } else {
                b.points[10] = b.points[11];
            }
            assert!(files::prepare(&mut s).is_err());
        }
    }
    #[test]
    fn bad_or_cancelled_replacement_keeps_the_previous_bake() {
        let mut s = fixture();
        let before = s.objects[0].cloth.as_ref().unwrap().bake.clone().unwrap();
        let original = s.objects[0].mesh.clone();
        assert!(bake(&mut s, |f| f < 5).is_err());
        s.end = 601;
        assert!(bake(&mut s, |_| true).is_err());
        assert!(Arc::ptr_eq(
            &before,
            s.objects[0].cloth.as_ref().unwrap().bake.as_ref().unwrap()
        ));
        assert!(Arc::ptr_eq(&original, &s.objects[0].mesh));
    }
    #[test]
    fn grid_pins_and_multiple_meshes_are_valid() {
        let m = sheet();
        let pins = top_edge(&m);
        assert_eq!(pins.len(), 33);
        let mut s = Scene::empty();
        s.end = 4;
        let mut panel = Object::new("Curtain", m, true);
        panel.transform.position.y = 1.5;
        attach(&mut panel, pins.clone()).unwrap();
        s.objects.extend([panel.clone(), panel]);
        bake(&mut s, |_| true).unwrap();
        s.seek(4).unwrap();
        for o in &s.objects {
            let rest = o.base.as_ref().unwrap();
            for &i in &pins {
                assert_eq!(o.mesh.positions[i as usize], rest.positions[i as usize]);
            }
            assert_ne!(&o.mesh, rest);
        }
    }
}
