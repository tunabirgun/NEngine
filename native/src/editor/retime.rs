//! Undoable timeline remapping. A key owns its incoming STEP cut
//! and its outgoing normalized Bézier handles, including on the last key.
use crate::{
    editor::Editor,
    scene::{Interpolation, ShutterCuts, Timing},
};
use std::collections::BTreeMap;

const LIMIT: u32 = 100_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Scope {
    Active,
    Selection,
    Camera,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Settings {
    pub scope: Scope,
    pub first: u32,
    pub last: u32,
    pub start: u32,
    pub end: u32,
    pub stagger: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Summary {
    pub tracks: usize,
    pub keys: usize,
    pub moved: usize,
    pub first: u32,
    pub last: u32,
}

#[derive(Clone, Copy)]
enum Track {
    Object(usize),
    Camera,
}

fn targets(ed: &Editor, scope: Scope) -> Result<Vec<Track>, String> {
    match scope {
        Scope::Camera => Ok(vec![Track::Camera]),
        Scope::Active => match ed.state.selected {
            Some(i) if ed.state.scene.objects.get(i).is_some_and(|o| o.visible) => {
                Ok(vec![Track::Object(i)])
            }
            _ => Err("Choose a visible active object".into()),
        },
        Scope::Selection => {
            let selected = ed.state.selection();
            if selected.is_empty() {
                return Err("Select one or more visible objects".into());
            }
            Ok(selected.into_iter().map(Track::Object).collect())
        }
    }
}

pub(crate) fn range(ed: &Editor, scope: Scope) -> Result<(u32, u32), String> {
    fn span<T>(keys: &BTreeMap<u32, T>) -> Option<(u32, u32)> {
        Some((*keys.first_key_value()?.0, *keys.last_key_value()?.0))
    }
    let scene = &ed.state.scene;
    let (mut first, mut last) = (u32::MAX, 0);
    for track in targets(ed, scope)? {
        let bounds = match track {
            Track::Camera => span(&scene.camera_keys),
            Track::Object(i) => span(&scene.objects[i].keys),
        };
        if let Some((a, b)) = bounds {
            first = first.min(a);
            last = last.max(b);
        }
    }
    if last < first {
        return Err("No keys on these tracks".into());
    }
    if first == 0 || last > LIMIT {
        return Err("Track contains a key outside frames 1–100,000".into());
    }
    Ok((first, last))
}

impl Settings {
    fn validate(self) -> Result<(), String> {
        if self.first == 0
            || self.first > self.last
            || self.last > LIMIT
            || self.start == 0
            || self.start > self.end
            || self.end > LIMIT
        {
            return Err("Choose ascending frame ranges within 1–100,000".into());
        }
        Ok(())
    }

    fn map(self, frame: u32, rank: usize) -> Result<u32, String> {
        if !(self.first..=self.last).contains(&frame) {
            return Ok(frame);
        }
        // Integer arithmetic keeps both endpoints exact. Ties go to the
        // later frame. A single source frame maps to the start.
        let span = i64::from(self.last - self.first).max(1);
        let scaled = i64::from(frame - self.first) * i64::from(self.end - self.start);
        let result = i64::from(self.start)
            + (scaled + span / 2) / span
            + rank as i64 * i64::from(self.stagger);
        if !(1..=i64::from(LIMIT)).contains(&result) {
            return Err(format!(
                "Key at frame {frame} would fall outside frames 1–100,000"
            ));
        }
        Ok(result as u32)
    }
}

struct Plan {
    summary: Summary,
    changes: Vec<(Track, usize)>,
    end: u32,
}

impl Plan {
    fn scan<T>(
        &mut self,
        settings: Settings,
        track: Track,
        keys: &BTreeMap<u32, T>,
    ) -> Result<(), String> {
        let rank = self.summary.tracks;
        let mut prev = keys
            .range(..settings.first)
            .next_back()
            .map_or(0, |(&f, _)| f);
        let next = keys
            .range(settings.last + 1..)
            .next()
            .map_or(LIMIT + 1, |(&f, _)| f);
        let mut touched = false;
        let mut moved = false;
        for (&frame, _) in keys.range(settings.first..=settings.last) {
            let to = settings.map(frame, rank)?;
            // Keeping the order also preserves the two boundary intervals.
            if to <= prev || to >= next {
                let conflict = if to <= prev { prev } else { next };
                return Err(format!(
                    "Moving key {frame} to {to} would collide with or cross frame {conflict}"
                ));
            }
            prev = to;
            touched = true;
            self.summary.first = self.summary.first.min(to);
            self.summary.last = self.summary.last.max(to);
            self.summary.keys += 1;
            if to != frame {
                self.summary.moved += 1;
                self.end = self.end.max(to);
                moved = true;
            }
        }
        if touched {
            self.summary.tracks += 1;
        }
        if moved {
            self.changes.push((track, rank));
        }
        Ok(())
    }
}

fn plan(ed: &Editor, settings: Settings) -> Result<Plan, String> {
    settings.validate()?;
    let scene = &ed.state.scene;
    let mut plan = Plan {
        summary: Summary {
            tracks: 0,
            keys: 0,
            moved: 0,
            first: u32::MAX,
            last: 0,
        },
        changes: vec![],
        end: scene.end,
    };
    for track in targets(ed, settings.scope)? {
        match track {
            Track::Camera => plan.scan(settings, track, &scene.camera_keys)?,
            Track::Object(i) => plan
                .scan(settings, track, &scene.objects[i].keys)
                .map_err(|e| format!("Object {} · {e}", i + 1))?,
        }
    }
    if plan.summary.keys == 0 {
        return Err("No keys in the source range".into());
    }
    Ok(plan)
}

pub(crate) fn preview(ed: &Editor, settings: Settings) -> Result<Summary, String> {
    Ok(plan(ed, settings)?.summary)
}

// Build a fresh ordered track. Repeated move_key calls could overwrite
// a key that is about to move, or drop its STEP and timing metadata.
fn rebuild<T: Copy>(
    keys: &BTreeMap<u32, T>,
    cuts: &ShutterCuts,
    timing: &Timing,
    settings: Settings,
    rank: usize,
) -> Result<(BTreeMap<u32, T>, ShutterCuts, Timing), String> {
    let mut new = BTreeMap::new();
    let mut steps = ShutterCuts::default();
    let mut curves = Timing::default();
    for (&from, &value) in keys {
        let to = settings.map(from, rank)?;
        new.insert(to, value);
        if cuts.contains(from) {
            steps.push(to);
        }
        if let Some(Interpolation::Bezier(handles)) = timing.curve(from) {
            curves.set(to, handles);
        }
    }
    Ok((new, steps, curves))
}

pub(crate) fn apply(ed: &mut Editor, settings: Settings) -> Result<(), String> {
    let plan = plan(ed, settings)?;
    let summary = plan.summary;
    if summary.moved == 0 {
        return Err("Choose a different start, length or stagger".into());
    }

    // Reject orphaned metadata before rebuilding. Stage changes off the
    // live editor, validating only on commit, never during slider previews.
    ed.state.scene.validate()?;
    let mut next = ed.state.clone();
    let scene = &mut next.scene;
    scene.end = plan.end;
    for (track, rank) in plan.changes {
        match track {
            Track::Camera => {
                (
                    scene.camera_keys,
                    scene.camera_shutter_cuts,
                    scene.camera_timing,
                ) = rebuild(
                    &scene.camera_keys,
                    &scene.camera_shutter_cuts,
                    &scene.camera_timing,
                    settings,
                    rank,
                )?;
                scene.camera = scene.camera_at(scene.frame);
            }
            Track::Object(i) => {
                let o = &mut scene.objects[i];
                let (keys, cuts, timing) =
                    rebuild(&o.keys, &o.shutter_cuts, &o.timing, settings, rank)?;
                o.keys = Default::default();
                *o.keys = keys;
                o.shutter_cuts = cuts;
                o.timing = timing;
                o.transform = o.at(scene.frame);
            }
        }
    }
    scene.validate()?;
    crate::files::check_project_size(scene)?;
    ed.finish();
    let before = std::mem::replace(&mut ed.state, next);
    ed.record(before, false);
    ed.status = format!(
        "Retimed {} of {} keys · Frames {}–{}",
        summary.moved, summary.keys, summary.first, summary.last
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        mesh::Mesh,
        scene::{Camera, Object, Scene, Transform},
    };
    use glam::Vec3;

    fn object(frames: &[u32]) -> Object {
        let mut o = Object::new("Track", Mesh::cube(), false);
        for &frame in frames {
            o.keys.insert(
                frame,
                Transform {
                    position: Vec3::X * frame as f32,
                    ..Default::default()
                },
            );
        }
        o
    }

    fn fixture(tracks: &[&[u32]]) -> Editor {
        let mut scene = Scene::empty();
        scene.end = 12;
        scene.objects = tracks.iter().map(|frames| object(frames)).collect();
        scene.seek(7).unwrap();
        let mut ed = Editor::new(scene);
        ed.state.choose_all();
        ed
    }

    fn settings(scope: Scope) -> Settings {
        Settings {
            scope,
            first: 2,
            last: 10,
            start: 6,
            end: 14,
            stagger: 0,
        }
    }

    fn keys(ed: &Editor, index: usize) -> Vec<u32> {
        ed.state.scene.objects[index].keys.keys().copied().collect()
    }

    #[test]
    fn overlapping_destinations_keep_values_cuts_and_outgoing_handles() {
        let mut ed = fixture(&[&[1, 2, 6, 10, 16], &[2, 6, 10]]);
        let o = ed.state.active_mut().unwrap();
        o.shutter_cuts.push(10);
        o.shutter_cuts.push(16);
        let handles = [0.24, 0., 0.35, 1.];
        o.timing.set(2, handles);
        o.timing.set(6, [0., 1., 0., 1.]);
        o.timing.set(16, handles);
        let expected = o.at(3);
        let before = serde_json::to_vec(&ed.state.scene).unwrap();
        let s = settings(Scope::Active);
        assert_eq!(
            preview(&ed, s).unwrap(),
            Summary {
                tracks: 1,
                keys: 3,
                moved: 3,
                first: 6,
                last: 14
            }
        );
        assert_eq!(ed.generation, 0);
        apply(&mut ed, s).unwrap();
        assert_eq!(keys(&ed, 0), [1, 6, 10, 14, 16]);
        assert_eq!(keys(&ed, 1), [2, 6, 10]);
        let o = ed.state.active().unwrap();
        assert_eq!(o.transform, expected);
        assert_eq!(o.at(13), o.keys[&10]);
        assert_eq!(o.keys[&10].position.x, 6.);
        assert!(!o.shutter_cuts.contains(10));
        assert!(o.shutter_cuts.contains(14) && o.shutter_cuts.contains(16));
        assert_eq!(o.timing.curve(6), Some(Interpolation::Bezier(handles)));
        assert_eq!(
            o.timing.curve(10),
            Some(Interpolation::Bezier([0., 1., 0., 1.]))
        );
        assert_eq!(o.timing.curve(16), Some(Interpolation::Bezier(handles)));
        assert_eq!((ed.state.scene.frame, ed.state.scene.end), (7, 14));
        assert!(ed.dirty());
        assert_eq!(ed.generation, 1);
        ed.undo();
        assert_eq!(serde_json::to_vec(&ed.state.scene).unwrap(), before);
        assert!(!ed.dirty());
        ed.redo();
        assert_eq!(keys(&ed, 0), [1, 6, 10, 14, 16]);
        assert_eq!(ed.state.scene.end, 14);
    }

    #[test]
    fn selection_staggers_participants_in_scene_order_and_undoes_together() {
        let mut ed = fixture(&[&[2, 10], &[1, 20], &[6], &[], &[2, 10]]);
        ed.state.select(Some(4));
        ed.state.choose_all();
        ed.state.scene.objects[2].visible = false;
        assert_eq!(range(&ed, Scope::Selection).unwrap(), (1, 20));
        let s = Settings {
            stagger: -3,
            ..settings(Scope::Selection)
        };
        assert_eq!(
            preview(&ed, s).unwrap(),
            Summary {
                tracks: 2,
                keys: 4,
                moved: 4,
                first: 3,
                last: 14
            }
        );
        apply(&mut ed, s).unwrap();
        assert_eq!(keys(&ed, 0), [6, 14]);
        assert_eq!(keys(&ed, 4), [3, 11]);
        assert_eq!(keys(&ed, 1), [1, 20]);
        assert_eq!(keys(&ed, 2), [6]);
        assert!(keys(&ed, 3).is_empty());
        assert_eq!(ed.state.selected, Some(4));
        assert_eq!(ed.state.scene.end, 14);
        ed.undo();
        assert_eq!(keys(&ed, 0), [2, 10]);
        assert_eq!(keys(&ed, 4), [2, 10]);
        assert_eq!(ed.state.scene.end, 12);
        assert_eq!(ed.generation, 2);
    }

    #[test]
    fn camera_stretch_rounds_ties_later_and_does_not_edit_scene_cues() {
        let mut ed = fixture(&[&[2, 6, 10]]);
        let scene = &mut ed.state.scene;
        for frame in [2, 6, 10] {
            scene.camera_keys.insert(
                frame,
                Camera {
                    distance: frame as f32,
                    ..scene.camera
                },
            );
        }
        scene.camera_shutter_cuts.push(10);
        scene.shutter_cuts.push(10);
        scene.markers.insert(6, "Beat".into());
        let handles = [0.1, 0., 0.8, 1.];
        scene.camera_timing.set(2, handles);
        let s = Settings {
            start: 2,
            end: 11,
            ..settings(Scope::Camera)
        };
        assert_eq!(range(&ed, s.scope).unwrap(), (2, 10));
        assert_eq!(preview(&ed, s).unwrap().moved, 2);
        apply(&mut ed, s).unwrap();
        let scene = &ed.state.scene;
        assert_eq!(
            scene.camera_keys.keys().copied().collect::<Vec<_>>(),
            [2, 7, 11]
        );
        assert_eq!(scene.camera.distance, 6.);
        assert_eq!(scene.camera_at(10).distance, 6.);
        assert_eq!(
            scene.camera_timing.curve(2),
            Some(Interpolation::Bezier(handles))
        );
        assert!(scene.camera_shutter_cuts.contains(11));
        assert_eq!(scene.shutter_cuts, [10]);
        assert_eq!(scene.markers[&6], "Beat");
        assert_eq!(keys(&ed, 0), [2, 6, 10]);
        assert_eq!(scene.end, 12);
    }

    #[test]
    fn single_frame_stagger_counts_stationary_tracks_and_preserves_future_keys() {
        let mut ed = fixture(&[&[6], &[6, 50]]);
        let s = Settings {
            first: 6,
            last: 6,
            start: 6,
            end: 6,
            stagger: 2,
            ..settings(Scope::Selection)
        };
        assert_eq!(
            preview(&ed, s).unwrap(),
            Summary {
                tracks: 2,
                keys: 2,
                moved: 1,
                first: 6,
                last: 8
            }
        );
        apply(&mut ed, s).unwrap();
        assert_eq!(keys(&ed, 0), [6]);
        assert_eq!(keys(&ed, 1), [8, 50]);
        assert_eq!(ed.state.scene.end, 12);
    }

    #[test]
    fn failed_retime_is_atomic_even_on_the_last_track() {
        let mut ed = fixture(&[&[2, 10], &[2, 6, 10, 17]]);
        let before = serde_json::to_vec(&ed.state.scene).unwrap();
        let base = settings(Scope::Selection);
        for s in [
            Settings { stagger: 3, ..base }, // second track hits its fixed neighbor
            Settings { stagger: 4, ..base }, // moving past a fixed neighbor
            Settings {
                stagger: i32::MIN,
                ..base
            },
            Settings {
                stagger: i32::MAX,
                ..base
            },
            Settings { end: 7, ..base }, // rounded keys coincide
            Settings { start: 0, ..base },
            Settings { first: 11, ..base },
            Settings {
                end: LIMIT + 1,
                ..base
            },
            Settings {
                first: 7,
                last: 8,
                ..base
            },
        ] {
            assert!(preview(&ed, s).is_err(), "{s:?}");
            assert!(apply(&mut ed, s).is_err(), "{s:?}");
        }
        let same = Settings {
            start: 2,
            end: 10,
            ..base
        };
        assert_eq!(preview(&ed, same).unwrap().moved, 0);
        assert!(apply(&mut ed, same).is_err());
        assert_eq!(ed.generation, 0);
        assert!(!ed.dirty());
        assert_eq!(serde_json::to_vec(&ed.state.scene).unwrap(), before);
        ed.undo();
        assert_eq!(ed.generation, 0);
    }

    #[test]
    fn missing_tracks_and_orphaned_metadata_do_not_get_silently_repaired() {
        let mut ed = fixture(&[]);
        for scope in [Scope::Active, Scope::Selection, Scope::Camera] {
            assert!(range(&ed, scope).is_err());
            assert!(apply(&mut ed, settings(scope)).is_err());
        }
        let mut ed = fixture(&[&[2, 10]]);
        ed.state
            .active_mut()
            .unwrap()
            .timing
            .set(7, [0., 0., 1., 1.]);
        assert!(apply(&mut ed, settings(Scope::Active)).is_err());
        assert_eq!(ed.generation, 0);
        assert!(ed.state.active().unwrap().timing.curve(7).is_some());
        assert_eq!(keys(&ed, 0), [2, 10]);
    }

    #[test]
    fn full_frame_domain_uses_wide_integer_arithmetic() {
        let mut ed = fixture(&[&[1, 50000, LIMIT]]);
        let s = Settings {
            first: 1,
            last: LIMIT,
            start: 2,
            end: LIMIT,
            ..settings(Scope::Active)
        };
        apply(&mut ed, s).unwrap();
        assert_eq!(keys(&ed, 0), [2, 50001, LIMIT]);
        // The existing key past playback did not move.
        assert_eq!(ed.state.scene.end, 50001);
    }
}
