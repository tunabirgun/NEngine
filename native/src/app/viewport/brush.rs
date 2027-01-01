//! Perspective silhouette of the brush volume in local mesh coordinates.
use super::*;
use crate::{picking::Picker, scene::Hit};
use glam::{Mat4, Vec4};

#[derive(PartialEq)]
struct RayKey {
    camera: Camera,
    aspect: f32,
    ndc: glam::Vec2,
    generation: u64,
    frame: u32,
}

#[derive(Default)]
pub(in crate::app) struct SculptCursor {
    hover: Option<(RayKey, Option<Hit>)>,
    contact: Option<Hit>,
}

impl SculptCursor {
    // Dragging can change the mesh on every frame. Use the actual stroke contact
    // rather than picking the newly displaced mesh a second time.
    pub(in crate::app) fn drag(&mut self, hit: Option<Hit>) {
        self.hover = None;
        self.contact = hit;
    }

    fn hover(&mut self, picker: &mut Picker, ed: &Editor, key: RayKey) -> Option<Hit> {
        if let Some((old, hit)) = &self.hover
            && *old == key
        {
            return *hit;
        }
        let hit = picker.pick(&ed.state.scene, key.ndc, key.aspect, key.camera, ed.local());
        self.hover = Some((key, hit));
        hit
    }

    pub(super) fn draw(
        &mut self,
        picker: &mut Picker,
        ed: &Editor,
        camera: Camera,
        rect: Rect,
        response: &Response,
        painter: &Painter,
    ) {
        if ed.mode != Mode::Sculpt {
            *self = Self::default();
            return;
        }
        let hit = if response.dragged_by(Primary) {
            self.contact.filter(|h| ed.state.selected == Some(h.index))
        } else {
            self.contact = None;
            let Some(pos) = response.hover_pos().filter(|&p| rect.contains(p)) else {
                return;
            };
            self.hover(
                picker,
                ed,
                RayKey {
                    camera,
                    aspect: rect.aspect_ratio(),
                    ndc: mouse_ray(rect, pos),
                    generation: ed.generation,
                    frame: ed.state.scene.frame,
                },
            )
        };
        let Some(hit) = hit else { return };
        let Some(object) = ed
            .state
            .scene
            .objects
            .get(hit.index)
            .filter(|o| ed.local_visible(hit.index) && o.base.is_none())
        else {
            return;
        };
        let model = object.matrix();
        let eye = model.inverse().transform_point3(camera.eye());
        let clip = camera.view_projection(rect.aspect_ratio()) * model;
        let (centers, count) = mirrored(hit.point, ed.symmetry);
        for (i, &center) in centers[..count].iter().enumerate().rev() {
            let color = if i == 0 { GOLD } else { MUTED };
            let ring = silhouette(eye, center, ed.radius, clip, rect);
            for arc in ring.split(Option::is_none).filter(|arc| arc.len() >= 2) {
                let points: Vec<_> = arc.iter().flatten().copied().collect();
                painter.add(Shape::line(
                    points.clone(),
                    Stroke::new(2.5, Color32::BLACK),
                ));
                painter.add(Shape::line(points, Stroke::new(1.2, color)));
            }
            if let Some(point) = project(clip * center.extend(1.), rect)
                && rect.contains(point)
            {
                painter.circle(point, 2., color, (1., Color32::BLACK));
            }
        }
    }
}

fn mirrored(point: Vec3, symmetry: [bool; 3]) -> ([Vec3; 8], usize) {
    let mut tips = [point; 8];
    let mut count = 1;
    for (axis, enabled) in symmetry.into_iter().enumerate() {
        if enabled && point[axis] != 0. {
            for i in 0..count {
                let mut other = tips[i];
                other[axis] *= -1.;
                tips[count + i] = other;
            }
            count *= 2;
        }
    }
    (tips, count)
}

fn project(p: Vec4, rect: Rect) -> Option<Pos2> {
    if p.w < 0.01 || p.z < 0. || p.z > p.w {
        return None;
    }
    let screen = rect.center() + vec2(p.x * rect.width(), -p.y * rect.height()) * (0.5 / p.w);
    screen.is_finite().then_some(screen)
}

// The eye, sphere center and every point of tangency form a right triangle.
// Construct its circle of contact before applying the object's nonuniform scale.
// Hidden samples split the line at the camera plane rather than spanning the view.
const SIDES: usize = 64;
fn silhouette(
    eye: Vec3,
    center: Vec3,
    radius: f32,
    clip: Mat4,
    rect: Rect,
) -> [Option<Pos2>; SIDES + 1] {
    let to_eye = eye - center;
    let distance = to_eye.length();
    if !distance.is_finite() || distance <= radius || radius <= 0. {
        return [None; SIDES + 1];
    }
    let normal = to_eye / distance;
    let ratio = radius / distance;
    let origin = clip * (center + normal * (radius * ratio)).extend(1.);
    let half = radius * (1. - ratio * ratio).sqrt();
    let (u, v) = normal.any_orthonormal_pair();
    let u = clip * (u * half).extend(0.);
    let v = clip * (v * half).extend(0.);
    std::array::from_fn(|index| {
        let angle = (index % SIDES) as f32 * std::f32::consts::TAU / SIDES as f32;
        let (sin, cos) = angle.sin_cos();
        project(origin + cos * u + sin * v, rect)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view() -> (Camera, Rect) {
        (
            Camera {
                target: Vec3::ZERO,
                yaw: 0.,
                pitch: 0.,
                distance: 5.,
                fov: 60.,
            },
            Rect::from_min_size(pos2(16., 52.), vec2(800., 500.)),
        )
    }

    #[test]
    fn hover_uses_the_first_surface_and_invalidates_after_a_dab() {
        let (camera, rect) = view();
        let key = |generation| RayKey {
            camera,
            generation,
            aspect: rect.aspect_ratio(),
            ndc: glam::Vec2::ZERO,
            frame: 1,
        };
        let mut scene = Scene::empty();
        let cube = crate::scene::Object::new("Cube", Mesh::cube(), false);
        scene.objects = vec![cube.clone(), cube];
        scene.objects[1].transform.position.z = 2.;
        let mut ed = Editor::new(scene);
        let mut picker = Picker::default();
        let mut cursor = SculptCursor::default();
        let hit = cursor.hover(&mut picker, &ed, key(0)).unwrap();
        assert_eq!(hit.index, 1);
        ed.enter_local().unwrap();
        assert_eq!(
            cursor
                .hover(&mut picker, &ed, key(ed.generation))
                .unwrap()
                .index,
            0
        );
        ed.exit_local();
        assert_eq!(
            cursor
                .hover(&mut picker, &ed, key(ed.generation))
                .unwrap()
                .index,
            1
        );
        cursor.drag(Some(hit));
        assert!(cursor.hover.is_none());
        assert_eq!(cursor.contact.unwrap().index, 1);
        ed.state.scene.objects[1].visible = false;
        assert_eq!(cursor.hover(&mut picker, &ed, key(1)).unwrap().index, 0);
        ed.state.scene.objects[0].visible = false;
        assert!(cursor.hover(&mut picker, &ed, key(2)).is_none());
    }

    #[test]
    fn projected_boundary_rays_touch_the_local_sphere_after_scale_and_rotation() {
        let (cam, rect) = view();
        let aspect = rect.aspect_ratio();
        let model = Mat4::from_scale_rotation_translation(
            Vec3::new(2., 0.5, 1.25),
            glam::Quat::from_rotation_y(0.65),
            Vec3::new(0.3, -0.4, 0.7),
        );
        let inv = model.inverse();
        let eye = inv.transform_point3(cam.eye());
        let center = Vec3::new(0.4, 0.2, -0.5);
        let ring = silhouette(eye, center, 0.44, cam.view_projection(aspect) * model, rect);
        assert_eq!(ring[0], ring[SIDES]);
        for point in ring {
            let ray = cam.ray(mouse_ray(rect, point.unwrap()), aspect);
            let local = inv.transform_vector3(ray).normalize();
            let distance = (eye - center).cross(local).length();
            assert!((distance - 0.44).abs() < 2e-5, "{distance}");
        }
    }

    #[test]
    fn near_plane_clips_arcs_and_eye_inside_has_no_outline() {
        let (cam, rect) = view();
        let clip = cam.view_projection(rect.aspect_ratio());
        let eye = cam.eye();
        for center in [eye, eye - Vec3::Z * 0.25, eye + Vec3::Z] {
            assert!(
                silhouette(eye, center, 0.5, clip, rect)
                    .iter()
                    .all(Option::is_none)
            );
        }
        let ring = silhouette(eye, eye + Vec3::X - Vec3::Z * 0.2, 0.5, clip, rect);
        assert!(ring.iter().any(Option::is_none));
        assert!(ring.iter().any(Option::is_some));
        assert!(ring.iter().flatten().all(|p| p.is_finite()));
    }

    #[test]
    fn symmetry_reflects_local_centers_once_on_the_seam() {
        let (tips, n) = mirrored(Vec3::new(0., 2., 3.), [true; 3]);
        assert_eq!(n, 4);
        for y in [-2., 2.] {
            for z in [-3., 3.] {
                assert!(tips[..n].contains(&Vec3::new(0., y, z)));
            }
        }
        assert_eq!(mirrored(Vec3::ONE, [true; 3]).1, 8);
    }
}
