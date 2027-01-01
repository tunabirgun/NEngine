//! Timeline motion guides. All marks are viewport-only and sampled without seeking.
use super::*;
use crate::scene::{Interpolation, Object};

const PAST: Color32 = Color32::from_rgb(105, 217, 252);
const FUTURE: Color32 = Color32::from_rgb(255, 144, 95);
#[derive(Clone, Copy, PartialEq)]
enum Anchor {
    Origin,
    Tip,
    Joint(usize),
}
pub(super) struct Paths {
    pub(super) visible: bool,
    span: u32,
    stride: u32,
    anchor: Anchor,
    ghosts: bool,
}
impl Default for Paths {
    fn default() -> Self {
        Self {
            visible: false,
            span: 24,
            stride: 4,
            anchor: Anchor::Origin,
            ghosts: true,
        }
    }
}
#[derive(Clone, Copy)]
struct Sample {
    frame: u32,
    point: Vec3,
    cut: bool,
}
impl Paths {
    pub(super) fn menu(&mut self, ui: &mut Ui, rig: Option<&crate::rig::Rig>) {
        ui.checkbox(&mut self.visible, "Motion path");
        ui.checkbox(&mut self.ghosts, "Show surrounding poses");
        ui.add(Slider::new(&mut self.span, 2..=120).text("Frames on each side"));
        ui.add(Slider::new(&mut self.stride, 1..=20).text("Marker interval"));
        ui.separator();
        ui.label("Track point on the active object");
        ui.selectable_value(&mut self.anchor, Anchor::Origin, "Origin");
        ui.selectable_value(&mut self.anchor, Anchor::Tip, "Local Y tip");
        if let Some(rig) = rig {
            let selected = rig.selected_bone(ui.ctx());
            if ui
                .button(format!("Track bone {} tip", selected + 1))
                .clicked()
            {
                self.visible = true;
                self.anchor = Anchor::Joint(selected);
            }
            let label = match self.anchor {
                Anchor::Joint(i) if i < rig.len() => format!("Bone {} tip", i + 1),
                _ => "Choose a bone…".into(),
            };
            ComboBox::from_id_salt("motion-bone")
                .selected_text(label)
                .show_ui(ui, |ui| {
                    for n in 0..rig.len() {
                        if ui
                            .selectable_value(
                                &mut self.anchor,
                                Anchor::Joint(n),
                                format!("Bone {}", n + 1),
                            )
                            .clicked()
                        {
                            self.visible = true;
                        }
                    }
                });
        }
        ui.label("Camera keys switches the path to the lens.");
    }
    fn samples(&self, scene: &Scene, object: Option<&Object>) -> Vec<Sample> {
        let start = scene.frame.saturating_sub(self.span).max(1);
        let end = (scene.frame + self.span).min(scene.end);
        (start..=end)
            .map(|frame| {
                let (point, cut) = match object {
                    None => (
                        scene.camera_at(frame).eye(),
                        scene.camera_curve == Interpolation::Hold
                            || scene.camera_shutter_cuts.contains(frame),
                    ),
                    Some(o) => {
                        let transform = o.at(frame);
                        let mut cut = o.interpolation == Interpolation::Hold
                            || o.shutter_cuts.contains(frame);
                        let p = match self.anchor {
                            Anchor::Origin => Vec3::ZERO,
                            Anchor::Tip => Vec3::Y,
                            Anchor::Joint(i) => o
                                .rig
                                .as_ref()
                                .and_then(|r| {
                                    cut |= r.shutter_cuts.contains(frame);
                                    r.segments(frame).get(i).map(|(_, tail)| *tail)
                                })
                                .unwrap_or(Vec3::ZERO),
                        };
                        (transform.matrix().transform_point3(p), cut)
                    }
                };
                Sample { frame, point, cut }
            })
            .collect()
    }
    pub(super) fn draw(
        &self,
        ed: &Editor,
        camera: bool,
        p: &Painter,
        project: impl Fn(Vec3) -> Option<Pos2>,
    ) {
        if !self.visible || (camera && ed.local().is_some()) {
            return;
        }
        let scene = &ed.state.scene;
        let object = if camera {
            None
        } else if let Some(index) = ed.state.selected.filter(|&i| ed.local_visible(i)) {
            Some(&scene.objects[index])
        } else {
            return;
        };
        let samples = self.samples(scene, object);
        let color = |frame| {
            if frame < scene.frame {
                PAST
            } else if frame == scene.frame {
                GOLD
            } else {
                FUTURE
            }
        };
        for segment in samples.windows(2) {
            let [a, b] = [segment[0], segment[1]];
            if !b.cut
                && let (Some(from), Some(to)) = (project(a.point), project(b.point))
            {
                p.line_segment([from, to], (3.5, INK));
                p.line_segment([from, to], (1.7, color(a.frame)));
            }
        }
        for sample in samples {
            let f = sample.frame;
            let gap = scene.frame.abs_diff(f);
            if !gap.is_multiple_of(self.stride) {
                continue;
            }
            let c = color(f);
            if self.ghosts && gap == self.stride {
                let line = |a, b| {
                    if let (Some(a), Some(b)) = (project(a), project(b)) {
                        p.line_segment([a, b], (1.2, c.gamma_multiply(0.78)));
                    }
                };
                if let Some(o) = object {
                    let m = o.at(f).matrix();
                    if let Some(rig) = &o.rig {
                        for (head, tail) in rig.segments(f) {
                            line(m.transform_point3(head), m.transform_point3(tail));
                        }
                    } else {
                        // Draw a sparse preview instead of projecting an unbounded triangle soup.
                        let step = o.mesh.triangles.len().div_ceil(384).max(1);
                        for face in o.mesh.triangles.iter().step_by(step) {
                            let [a, b, c] =
                                face.map(|v| m.transform_point3(o.mesh.positions[v as usize]));
                            line(a, b);
                            line(b, c);
                            line(c, a);
                        }
                    }
                } else {
                    let cam = scene.camera_at(f);
                    let eye = cam.eye();
                    let (right, up) = cam.axes();
                    let size = cam.distance * 0.045;
                    let center = eye + (cam.target - eye) * 0.13;
                    let corners = [right + up, right - up, -right - up, up - right]
                        .map(|v| center + v * size);
                    for i in 0..4 {
                        line(eye, corners[i]);
                        line(corners[i], corners[(i + 1) % 4]);
                    }
                }
            }
            if let Some(pos) = project(sample.point) {
                p.circle(pos, if gap == 0 { 5. } else { 3. }, c, (1., INK));
                if gap == 0 || gap == self.stride {
                    p.text(
                        pos + vec2(6., -6.),
                        Align2::LEFT_BOTTOM,
                        f,
                        FontId::proportional(13.),
                        c,
                    );
                }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_view_only_projects_the_isolated_object_guide() {
        let mut scene = Scene::empty();
        scene.objects = vec![Object::new("Block", Mesh::cube(), false); 2];
        let mut ed = Editor::new(scene);
        ed.enter_local().unwrap();
        let paths = Paths {
            visible: true,
            ..Default::default()
        };
        let ctx = Context::default();
        let mut output = ctx.run_ui(RawInput::default(), |ui| {
            ed.state.select(Some(0));
            let projects = |ed: &Editor, camera| {
                let projected = std::cell::Cell::new(false);
                paths.draw(ed, camera, ui.painter(), |_| {
                    projected.set(true);
                    None
                });
                projected.get()
            };
            assert!(projects(&ed, false));
            assert!(!projects(&ed, true));
            ed.state.select(Some(1));
            assert!(!projects(&ed, false));
        });
        output.textures_delta.clear();
    }

    #[test]
    fn guide_follows_the_last_joint_of_a_large_chain() {
        let mut scene = Scene::empty();
        let mut o = Object::new("Branch", Mesh::cube(), false);
        o.bind_rig_count(64).unwrap();
        let rig = o.rig.as_mut().unwrap();
        rig.key(1, true);
        let mut poses = [glam::Quat::IDENTITY; 64];
        poses[63] = glam::Quat::from_rotation_z(1.);
        rig.import_pose(poses, Some(2));
        let tip = rig.segments(2)[63].1;
        scene.objects.push(o);
        let path = Paths {
            anchor: Anchor::Joint(63),
            ..Default::default()
        };
        let samples = path.samples(&scene, scene.objects.first());
        assert_eq!(samples[1].point, tip);
        assert_ne!(samples[0].point, tip);
        assert_eq!(scene.frame, 1);
    }

    #[test]
    fn guide_is_bounded_and_follows_tracks_without_seeking() {
        let mut scene = Scene::empty();
        scene.end = 100000;
        let mut o = Object::new("Tracked", Mesh::cube(), false);
        o.keys.insert(1, Transform::default());
        o.keys.insert(
            5,
            Transform {
                position: Vec3::X,
                ..Default::default()
            },
        );
        o.shutter_cuts.push(5);
        scene.objects.push(o);
        let path = Paths::default();
        let samples = path.samples(&scene, Some(&scene.objects[0]));
        assert_eq!(samples.len(), 25);
        assert_eq!(samples[3].point, Vec3::ZERO);
        assert!(samples[4].cut);
        assert_eq!(samples[4].point, Vec3::X);
        assert_eq!(scene.frame, 1);
        scene.frame = 50000;
        assert_eq!(path.samples(&scene, None).len(), 49);
        scene.frame = scene.end;
        assert_eq!(path.samples(&scene, None).last().unwrap().frame, scene.end);
    }
}
