//! Bake a layout into ordinary, independently editable transform tracks.
use crate::scene::{Interpolation, Object, Scene, Transform};
use glam::Vec3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    Line,
    Grid,
    Ring,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    Still,
    Rise,
    Wave,
    Follow,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub layout: Layout,
    pub effect: Effect,
    pub count: u32,
    pub columns: u32,
    pub spacing: Vec3,
    pub radius: f32,
    pub face_out: bool,
    pub height: f32,
    pub turn: f32,
    pub start: u32,
    pub duration: u32,
    pub delay: u32,
    pub reverse: bool,
    pub scale_from: f32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            layout: Layout::Line,
            effect: Effect::Still,
            count: 8,
            columns: 4,
            spacing: Vec3::new(2.5, 0., 2.5),
            radius: 4.,
            face_out: true,
            height: 1.,
            turn: 30.,
            start: 1,
            duration: 24,
            delay: 3,
            reverse: false,
            scale_from: 0.25,
        }
    }
}

impl Settings {
    fn last_frame(self, source: &Object) -> Result<u32, String> {
        if !(2..=256).contains(&self.count) {
            return Err("Use 2–256 objects, including the selection".into());
        }
        if source.rig.is_some() || source.cloth.is_some() || !source.body.is_disabled() {
            return Err("Select a mesh without a rig, cloth or active physics".into());
        }
        if self.layout == Layout::Ring {
            if !self.radius.is_finite() || self.radius <= 0. {
                return Err("Choose a positive ring radius".into());
            }
        } else if !self.spacing.is_finite()
            || (self.layout == Layout::Grid && !(1..=256).contains(&self.columns))
        {
            return Err("Check spacing and grid columns".into());
        }
        if self.effect != Effect::Follow && !source.keys.is_empty() {
            return Err("Choose Follow to preserve the selected object's animation".into());
        }
        if matches!(self.effect, Effect::Rise | Effect::Wave)
            && (self.start == 0 || !self.height.is_finite() || !self.turn.is_finite())
        {
            return Err("Check start frame, height and turn".into());
        }
        let stagger = u64::from(self.count - 1) * u64::from(self.delay);
        let end = u64::from(self.start) + u64::from(self.duration);
        let last = match self.effect {
            Effect::Still => return Ok(1),
            Effect::Rise => {
                if self.duration == 0 || !self.scale_from.is_finite() || self.scale_from <= 0. {
                    return Err("Rise needs a positive duration and starting scale".into());
                }
                end + stagger
            }
            Effect::Wave => {
                if self.duration < 4 {
                    return Err("A wave needs at least four frames per cycle".into());
                }
                end
            }
            Effect::Follow => {
                let (&frame, _) = source
                    .keys
                    .last_key_value()
                    .ok_or("Follow needs transform keys")?;
                if source.keys.len() > 1_000_000 / self.count as usize {
                    return Err("Reduce the count to stay within one million transform keys".into());
                }
                u64::from(frame) + stagger
            }
        };
        if last > 100_000 {
            return Err("Keep all keys, including the closing key, within frame 100000".into());
        }
        // The endpoint closes the shutter interval. Playing it would
        // repeat the first pose for one extra frame at the loop seam.
        Ok(last as u32 - u32::from(self.effect == Effect::Wave))
    }

    fn placement(self, i: u32) -> (Vec3, f32) {
        match self.layout {
            Layout::Line => (self.spacing * i as f32, 0.),
            Layout::Grid => {
                let row = (i / self.columns) as f32;
                let column = (i % self.columns) as f32;
                (Vec3::new(column, row, row) * self.spacing, 0.)
            }
            Layout::Ring => {
                let angle = std::f64::consts::TAU * f64::from(i) / f64::from(self.count);
                let (z, x) = angle.sin_cos();
                let yaw = if self.face_out {
                    90. - angle.to_degrees() as f32
                } else {
                    0.
                };
                (Vec3::new(x as f32, 0., z as f32) * self.radius, yaw)
            }
        }
    }

    fn copy(self, source: &Object, i: u32, frame: u32) -> Object {
        let mut object = source.clone();
        if i > 0 {
            object.name = format!("{} {:03}", source.name, i + 1);
        }
        let (offset, yaw) = self.placement(i);
        let place = |mut t: Transform| {
            t.position += offset;
            t.rotation.y += yaw;
            t
        };
        let rest = place(source.transform);
        let rank = if self.reverse { self.count - 1 - i } else { i };
        let lag = u64::from(rank) * u64::from(self.delay);
        match self.effect {
            Effect::Still => object.transform = rest,
            Effect::Rise => {
                let start = self.start + lag as u32;
                let mut first = rest;
                first.position.y -= self.height;
                first.rotation.y -= self.turn;
                first.scale *= self.scale_from;
                object.interpolation = Interpolation::Ease;
                object.keys.insert(start, first);
                object.keys.insert(start + self.duration, rest);
            }
            Effect::Wave => {
                self.wave(&mut object, rest, (lag % u64::from(self.duration)) as u32);
            }
            Effect::Follow => {
                object.keys = Default::default();
                object.shutter_cuts = Default::default();
                object.timing = Default::default();
                for (&key, &pose) in source.keys.iter() {
                    let shifted = key + lag as u32;
                    object.keys.insert(shifted, place(pose));
                    if source.shutter_cuts.contains(key) {
                        object.shutter_cuts.push(shifted);
                    }
                    if let Some(Interpolation::Bezier(handles)) = source.timing.curve(key) {
                        object.timing.set(shifted, handles);
                    }
                }
            }
        }
        object.transform = object.at(frame);
        object
    }

    fn wave(self, object: &mut Object, rest: Transform, lag: u32) {
        // Use cubic Hermite spans of at most about 1/16 period. Straddle
        // non-integral extrema with adjacent keys so each longer span is monotone.
        let period = self.duration;
        let mut knots = vec![0, period];
        for i in 0..16 {
            let n = i * period;
            knots.push((n / 16 + lag) % period);
            if i % 4 == 0 {
                knots.push((n.div_ceil(16) + lag) % period);
            }
        }
        knots.sort_unstable();
        knots.dedup();
        let rate = std::f64::consts::TAU / f64::from(period);
        let sample = |t| {
            let tick = (t + period - lag) % period;
            (rate * f64::from(tick)).sin_cos()
        };
        object.interpolation = Interpolation::Linear;
        for &t in &knots {
            let mut pose = rest;
            let height = sample(t).0 as f32;
            pose.position.y += self.height * height;
            pose.rotation.y += self.turn * height;
            object.keys.insert(self.start + t, pose);
        }
        for pair in knots.windows(2) {
            let (y0, dy0) = sample(pair[0]);
            let (y1, dy1) = sample(pair[1]);
            if (y1 - y0).abs() < 1e-12 {
                continue;
            }
            // Time is linear. Normalize the endpoint slopes to the key interval.
            let scale = rate * f64::from(pair[1] - pair[0]) / (3. * (y1 - y0));
            let a = (dy0 * scale).clamp(0., 1.) as f32;
            let b = (1. - dy1 * scale).clamp(0., 1.) as f32;
            object
                .timing
                .set(self.start + pair[0], [1. / 3., a, 2. / 3., b]);
        }
    }
}

pub fn apply(scene: &mut Scene, index: usize, settings: Settings) -> Result<(), String> {
    let source = scene.objects.get(index).ok_or("Select a mesh first")?;
    let end = settings.last_frame(source)?;
    let mut next = scene.clone();
    next.end = next.end.max(end);
    next.objects[index] = settings.copy(source, 0, scene.frame);
    next.objects
        .extend((1..settings.count).map(|i| settings.copy(source, i, scene.frame)));
    next.validate()?;
    *scene = next;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::Mesh;
    use std::sync::Arc;

    fn sample() -> Scene {
        let mut scene = Scene::empty();
        scene.end = 10;
        scene.frame = 5;
        scene.objects.push(Object::new("Tile", Mesh::cube(), false));
        scene
    }

    #[test]
    fn grid_preserves_other_objects_and_shares_mesh_until_edit() {
        let mut scene = sample();
        let other = Object::new("Floor", Mesh::plane(), false);
        scene.objects.push(other.clone());
        let settings = Settings {
            layout: Layout::Grid,
            count: 5,
            columns: 3,
            spacing: Vec3::new(2., 0.5, 3.),
            ..Default::default()
        };
        apply(&mut scene, 0, settings).unwrap();
        assert_eq!(scene.objects.len(), 6);
        assert_eq!(scene.objects[0].name, "Tile");
        assert_eq!(scene.objects[1].name, "Floor");
        assert!(Arc::ptr_eq(&scene.objects[1].mesh, &other.mesh));
        assert_eq!(scene.objects[3].transform.position, Vec3::X * 4.);
        assert_eq!(scene.objects[4].transform.position, Vec3::new(0., 0.5, 3.));
        assert_eq!(scene.objects[5].transform.position, settings.spacing);
        assert!(Arc::ptr_eq(&scene.objects[0].mesh, &scene.objects[5].mesh));
        let p = scene.objects[0].mesh.positions[0];
        Arc::make_mut(&mut scene.objects[5].mesh).positions[0] += Vec3::X;
        assert_eq!(scene.objects[0].mesh.positions[0], p);
    }

    #[test]
    fn reverse_rise_extends_the_end_and_samples_the_current_frame() {
        let mut scene = sample();
        let settings = Settings {
            effect: Effect::Rise,
            count: 3,
            reverse: true,
            start: 1,
            duration: 8,
            delay: 4,
            height: 2.,
            spacing: Vec3::X,
            ..Default::default()
        };
        apply(&mut scene, 0, settings).unwrap();
        assert_eq!(scene.end, 17);
        assert_eq!(scene.frame, 5);
        assert!(!scene.loop_exposure);
        assert_eq!(scene.objects[0].at(17), Transform::default());
        assert_eq!(scene.objects[0].transform.scale, Vec3::splat(0.25));
        assert_eq!(scene.objects[1].transform.position, Vec3::new(1., -2., 0.));
        assert_eq!(scene.objects[2].transform.position, Vec3::new(2., -1., 0.));
        assert_eq!(scene.objects[2].transform.rotation.y, -15.);
    }

    #[test]
    fn ring_wave_tracks_phase_and_closes_at_fractional_shutter_times() {
        let mut scene = sample();
        scene.loop_exposure = true;
        let settings = Settings {
            layout: Layout::Ring,
            effect: Effect::Wave,
            count: 4,
            duration: 119,
            delay: 11,
            turn: 0.,
            ..Default::default()
        };
        apply(&mut scene, 0, settings).unwrap();
        assert_eq!(scene.end, 119);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Ring.noetic");
        crate::files::save(&scene, &path, false).unwrap();
        let mut scene = crate::files::load(&path).unwrap();
        for (i, object) in scene.objects.iter().enumerate() {
            assert!(object.keys.len() <= 22);
            assert_eq!(object.at(1), object.at(120));
            let radial = [Vec3::X, Vec3::Z, -Vec3::X, -Vec3::Z][i];
            assert!(
                object
                    .matrix()
                    .transform_vector3(Vec3::Z)
                    .abs_diff_eq(radial, 1e-5)
            );
            for f in 1..=119 {
                let angle = std::f32::consts::TAU * (f as f32 - 1. - i as f32 * 11.) / 119.;
                let expected = radial * 4. + Vec3::Y * angle.sin();
                assert!(object.at(f).position.abs_diff_eq(expected, 0.0003));
            }
        }
        scene.seek(1).unwrap();
        let left = scene.exposure_at(-0.25).unwrap();
        scene.seek(119).unwrap();
        let right = scene.exposure_at(0.75).unwrap();
        for (a, b) in left.objects.iter().zip(&right.objects) {
            assert_eq!(a.transform, b.transform);
        }
        assert!(crate::motion_check::check(&scene, true).unwrap().passed());
    }

    #[test]
    fn follow_moves_step_boundaries_and_outgoing_handles_with_the_keys() {
        let mut scene = sample();
        let mut pose = Transform::default();
        let source = &mut scene.objects[0];
        for key in [2, 6, 12] {
            pose.position.y = key as f32;
            source.keys.insert(key, pose);
        }
        source.shutter_cuts.push(6);
        let curve = [0.1, 0., 0.2, 1.];
        source.timing.set(6, curve);
        let before = source.clone();
        let settings = Settings {
            effect: Effect::Follow,
            count: 2,
            delay: 3,
            spacing: Vec3::X * 2.,
            ..Default::default()
        };
        apply(&mut scene, 0, settings).unwrap();
        assert_eq!(scene.end, 15);
        let copy = &scene.objects[1];
        assert!(copy.shutter_cuts.contains(9));
        assert_eq!(copy.timing.curve(9), Some(Interpolation::Bezier(curve)));
        assert_eq!(copy.at(8).position.y, 2.);
        for frame in 1..=12 {
            assert_eq!(scene.objects[0].at(frame), before.at(frame));
            assert_eq!(
                copy.at(frame + 3).position,
                before.at(frame).position + settings.spacing
            );
        }
    }

    #[test]
    fn invalid_inputs_and_post_build_validation_leave_the_scene_unchanged() {
        let mut scene = sample();
        let saved = serde_json::to_vec(&scene).unwrap();
        for bad in [
            Settings {
                count: 1,
                ..Default::default()
            },
            Settings {
                effect: Effect::Follow,
                ..Default::default()
            },
            Settings {
                effect: Effect::Wave,
                duration: 3,
                ..Default::default()
            },
            Settings {
                layout: Layout::Grid,
                columns: 0,
                ..Default::default()
            },
            Settings {
                effect: Effect::Rise,
                delay: u32::MAX,
                ..Default::default()
            },
            Settings {
                effect: Effect::Rise,
                spacing: Vec3::splat(1e6),
                ..Default::default()
            },
        ] {
            assert!(apply(&mut scene, 0, bad).is_err());
            assert_eq!(serde_json::to_vec(&scene).unwrap(), saved);
        }
        scene.objects[0].keys.insert(1, Transform::default());
        assert!(apply(&mut scene, 0, Settings::default()).is_err());
        scene.objects[0].keys.clear();
        scene.objects[0].body = crate::dynamics::Body::fixed_sphere();
        assert!(apply(&mut scene, 0, Settings::default()).is_err());
    }
}
