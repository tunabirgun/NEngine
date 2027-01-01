//! Layout and extrude a short title with the editor's bundled fonts.
use crate::{
    mesh::Mesh,
    scene::{Interpolation, Object, Transform},
};
use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

mod layout;
mod solid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Font {
    Ubuntu,
    Hack,
}
impl Font {
    fn bytes(self) -> &'static [u8] {
        match self {
            Self::Ubuntu => epaint_default_fonts::UBUNTU_LIGHT,
            Self::Hack => epaint_default_fonts::HACK_REGULAR,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Align {
    Left,
    Center,
    Right,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Title {
    pub text: String,
    pub font: Font,
    pub align: Align,
    pub tracking: f32,
    pub leading: f32,
    pub depth: f32,
    pub size: f32,
}
impl Default for Title {
    fn default() -> Self {
        Self {
            text: "Studio".into(),
            font: Font::Ubuntu,
            align: Align::Center,
            tracking: 0.025,
            leading: 1.,
            depth: 0.09,
            size: 1.,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Output {
    Text,
    Letters,
    Cascade,
}
struct Part {
    cluster: usize,
    first: usize,
    vertex: usize,
}
pub struct Geometry {
    pub mesh: Mesh,
    parts: Vec<Part>,
}

impl Title {
    pub fn validate(&self) -> Result<(), String> {
        if self.text.len() > 1024
            || self.text.chars().count() > 256
            || self.text.split('\n').count() > 8
        {
            return Err("Use up to 256 characters on eight lines".into());
        }
        if self.text.trim().is_empty() {
            return Err("Enter a visible title".into());
        }
        if !(-0.1..=1.).contains(&self.tracking)
            || !(0.5..=3.).contains(&self.leading)
            || !(0.005..=2.).contains(&self.depth)
            || !(0.05..=100.).contains(&self.size)
        {
            return Err("Check text size, spacing and depth".into());
        }
        Ok(())
    }
    pub fn build(&self) -> Result<Geometry, String> {
        self.validate()?;
        let glyphs = layout::layout(
            self.font.bytes(),
            &self.text,
            self.tracking,
            self.leading,
            self.align,
        )?;
        let mut mesh = Mesh::default();
        let mut parts = Vec::new();
        let mut low = f32::INFINITY;
        let mut high = f32::NEG_INFINITY;
        for glyph in glyphs {
            if glyph.contours.is_empty() {
                continue;
            }
            let solid = solid::extrude(&glyph.contours, self.depth).map_err(|reason| {
                let at = self
                    .text
                    .get(glyph.index..)
                    .and_then(|s| s.chars().next())
                    .unwrap_or('?');
                format!("Cannot build ‘{at}’. {reason}")
            })?;
            if solid.positions.len() + mesh.positions.len() > 256_000
                || solid.triangles.len() + mesh.triangles.len() > 512_000
            {
                return Err("This title is too complex. Try a shorter line".into());
            }
            if parts.last().is_none_or(|p: &Part| p.cluster != glyph.index) {
                parts.push(Part {
                    cluster: glyph.index,
                    first: mesh.triangles.len(),
                    vertex: mesh.positions.len(),
                });
            }
            let start = mesh.positions.len() as u32;
            for p in solid.positions {
                low = low.min(p.y);
                high = high.max(p.y);
                mesh.positions.push(p);
            }
            mesh.triangles
                .extend(solid.triangles.iter().map(|tri| tri.map(|i| i + start)));
        }
        if parts.is_empty() {
            return Err("No visible letters in this title".into());
        }
        let mid = Vec3::Y * ((low + high) * 0.5);
        for p in &mut mesh.positions {
            *p = (*p - mid) * self.size;
        }
        mesh.validate()?;
        Ok(Geometry { mesh, parts })
    }
}

impl Geometry {
    pub fn count(&self) -> usize {
        self.parts.len()
    }
    pub fn objects(&self, title: &Title, output: Output, origin: Vec3) -> Vec<Object> {
        let name = title.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if output == Output::Text {
            let mut o = Object::new(&name, self.mesh.clone(), false);
            o.transform.position = origin;
            o.lettering = Some(Arc::new(title.clone()));
            return vec![o];
        }
        let mut objects = Vec::with_capacity(self.parts.len());
        for (i, part) in self.parts.iter().enumerate() {
            let next = self.parts.get(i + 1);
            let positions = &self.mesh.positions
                [part.vertex..next.map_or(self.mesh.positions.len(), |p| p.vertex)];
            let triangles = &self.mesh.triangles
                [part.first..next.map_or(self.mesh.triangles.len(), |p| p.first)];
            let (lo, hi) = positions
                .iter()
                .fold((positions[0], positions[0]), |(lo, hi), &v| {
                    (lo.min(v), hi.max(v))
                });
            let pivot = (lo + hi) * 0.5;
            let mesh = Mesh {
                positions: positions.iter().map(|&p| p - pivot).collect(),
                triangles: triangles
                    .iter()
                    .map(|t| t.map(|index| index - part.vertex as u32))
                    .collect(),
            };
            let letter = title
                .text
                .get(part.cluster..)
                .and_then(|s| s.chars().next())
                .unwrap_or(' ');
            let mut item = Object::new(&format!("Letter {:02} · {letter}", i + 1), mesh, false);
            item.transform.position = origin + pivot;
            if output == Output::Cascade {
                let first = 1 + 2 * i as u32;
                let rest = item.transform;
                item.interpolation = Interpolation::Bezier([0.28, 0., 0.25, 1.]);
                item.keys.insert(
                    first,
                    Transform {
                        position: rest.position - Vec3::Y * title.size * 0.85,
                        rotation: Vec3::X * 85.,
                        ..rest
                    },
                );
                item.keys.insert(first + 12, rest);
                item.transform = item.at(1);
            }
            objects.push(item);
        }
        objects
    }
}

/// A small studio for comparing type settings with the same light and camera.
pub fn project(text: &str, output: Output) -> Result<crate::scene::Scene, String> {
    use crate::scene::{Camera, Scene};
    use glam::vec3;
    let mut scene = Scene::empty();
    let title = Title {
        text: text.to_owned(),
        depth: 0.125,
        tracking: 0.055,
        ..Default::default()
    };
    let geometry = title.build()?;
    let (min, max) = geometry.mesh.positions.iter().fold(
        (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
        |(lo, hi), p| (lo.min(*p), hi.max(*p)),
    );
    let size = max - min;
    let span = size.y.max(size.x / 1.6).max(0.6);
    scene.camera = Camera {
        target: (min + max) * 0.5,
        yaw: 0.17,
        pitch: 0.16,
        distance: span * 3.4,
        fov: 26.,
    };
    scene.grid = false;
    scene.soft_highlights = true;
    scene.vignette = 0.34;
    scene.energy = 3.7;
    scene.ambient = 0.44;
    scene.sun = vec3(-0.7, 0.7, 0.98).normalize();
    scene.export_samples = 8;
    scene.objects = geometry.objects(&title, output, Vec3::ZERO);
    for o in &mut scene.objects {
        o.material.color = vec3(1., 0.78, 0.44);
        o.material.metallic = 0.26;
        o.material.roughness = 0.24;
    }
    if output == Output::Cascade {
        scene.fps = 30;
        scene.end = 36 + 2 * geometry.count() as u32;
        scene.shutter = 144;
        let finish = scene.camera;
        scene.camera.target.y -= 0.35;
        scene.camera.distance = (scene.camera.distance * 1.14).max(6.);
        scene.camera.yaw = -0.21;
        scene.camera_keys.insert(1, scene.camera);
        scene.camera_keys.insert(scene.end, finish);
        scene.camera_curve = Interpolation::Bezier([0.35, 0., 0.28, 1.]);
    }
    let mut face = Object::new("Enamel", Mesh::cube(), false);
    face.transform.position.z = if output == Output::Cascade {
        -0.85
    } else {
        -0.16
    };
    face.transform.scale = vec3(4. * span, 4. * span, 0.04);
    face.material.color = vec3(0.018, 0.095, 0.118);
    face.material.roughness = 0.38;
    scene.objects.push(face);
    scene.validate()?;
    Ok(scene)
}
