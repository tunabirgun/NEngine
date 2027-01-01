use crate::mesh::Mesh;
use glam::{Vec2, Vec3};
use serde::{Deserialize, Serialize};
use std::{fs::File, io::BufReader, path::Path, sync::Arc};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Texture {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish: Option<Arc<FinishMap>>,
    pub width: u32,
    pub height: u32,
    #[serde(with = "pixels")]
    pub rgba: Vec<u8>,
    pub uv: Vec<Vec2>,
}
/// Linear glTF metallic-roughness data. The color map owns the shared UVs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinishMap {
    pub width: u32,
    pub height: u32,
    #[serde(with = "pixels")]
    pub rgba: Vec<u8>,
}

mod pixels {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde::{Deserialize, Deserializer, Serializer, de::Error};
    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(bytes))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let data = String::deserialize(d)?;
        if data.len() > (4096usize * 4096 * 4).div_ceil(3) * 4 {
            return Err(D::Error::custom("Image map too large"));
        }
        STANDARD.decode(data).map_err(D::Error::custom)
    }
}

fn validate_pixels(width: u32, height: u32, len: usize) -> Result<(), String> {
    if !(1..=4096).contains(&width)
        || !(1..=4096).contains(&height)
        || len != (width * height * 4) as usize
    {
        return Err("Expected RGBA image data up to 4096 × 4096".into());
    }
    Ok(())
}

impl FinishMap {
    pub fn validate(&self) -> Result<(), String> {
        validate_pixels(self.width, self.height, self.rgba.len())
    }
    pub fn load(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| e.to_string())?;
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > 64 * 1024 * 1024 {
            return Err("Choose an image up to 64 MiB".into());
        }
        let mut reader = image::ImageReader::new(BufReader::new(file))
            .with_guessed_format()
            .map_err(|e| e.to_string())?;
        if !matches!(
            reader.format(),
            Some(image::ImageFormat::Png | image::ImageFormat::Jpeg)
        ) {
            return Err("Choose a PNG or JPEG image".into());
        }
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(4096);
        limits.max_image_height = Some(4096);
        limits.max_alloc = Some(160 * 1024 * 1024);
        reader.limits(limits);
        let image = reader.decode().map_err(|e| e.to_string())?.into_rgba8();
        Ok(Self {
            width: image.width(),
            height: image.height(),
            rgba: image.into_raw(),
        })
    }
}

impl Texture {
    pub fn validate(&self, vertex_count: usize) -> Result<(), String> {
        validate_pixels(self.width, self.height, self.rgba.len())?;
        if let Some(map) = &self.finish {
            map.validate()?;
        }
        if self.uv.len() != vertex_count || self.uv.iter().any(|uv| !uv.is_finite()) {
            return Err("Expected a valid UV coordinate per vertex".into());
        }
        Ok(())
    }
    pub fn image_bytes(&self) -> usize {
        self.rgba.len() + self.finish.as_ref().map_or(0, |m| m.rgba.len())
    }
    pub fn load(path: &Path, mesh: &Mesh) -> Result<Self, String> {
        let FinishMap {
            width,
            height,
            rgba,
        } = FinishMap::load(path)?;
        let mut tex = Self {
            width,
            height,
            rgba,
            uv: Vec::new(),
            finish: None,
        };
        tex.project_default(mesh);
        tex.validate(mesh.positions.len())?;
        Ok(tex)
    }
    pub fn white(mesh: &Mesh) -> Self {
        let mut tex = Self {
            width: 1,
            height: 1,
            rgba: vec![255; 4],
            uv: Vec::new(),
            finish: None,
        };
        tex.project_default(mesh);
        tex
    }
    pub fn finish_only(&self) -> bool {
        self.finish.is_some() && self.width == 1 && self.height == 1 && self.rgba == [255; 4]
    }
    pub fn inherit_mapping(&mut self, source: &Self) {
        self.uv.clone_from(&source.uv);
        self.finish.clone_from(&source.finish);
    }
    pub fn project_default(&mut self, mesh: &Mesh) {
        let (lo, hi) = mesh.positions.iter().fold(
            (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
            |(lo, hi), &v| (lo.min(v), hi.max(v)),
        );
        let span = hi - lo;
        // Prefer the front view on isotropic meshes. Scale-biased ties in a
        // rounded cube should not collapse its front face to a UV line.
        let (u, v) = if span.z <= span.x.min(span.y) * 1.0001 {
            (0, 1)
        } else if span.x >= span.y {
            (0, 2)
        } else {
            (2, 1)
        };
        self.project(mesh, u, v);
    }
    pub fn project(&mut self, mesh: &Mesh, u: usize, v: usize) {
        let (min, max) = mesh.positions.iter().fold(
            (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY)),
            |(min, max), &p| (min.min(p), max.max(p)),
        );
        let span = (max - min).max(Vec3::splat(1e-9));
        self.uv = mesh
            .positions
            .iter()
            .map(|p| {
                let unit = (*p - min) / span;
                Vec2::new(unit[u], 1. - unit[v])
            })
            .collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_and_serialization_are_lossless() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("test.png");
        crate::files::png(&p, &[20, 30, 40, 255, 60, 70, 80, 255], 2, 1, false).unwrap();
        let mesh = Mesh::plane();
        let mut tex = Texture::load(&p, &mesh).unwrap();
        tex.project(&mesh, 0, 2);
        assert_eq!(tex.uv[0], Vec2::Y);
        assert_eq!(tex.uv[2], Vec2::X);
        let encoded = serde_json::to_vec(&tex).unwrap();
        assert_eq!(tex, serde_json::from_slice(&encoded).unwrap());
        assert!(tex.validate(3).is_err());
        tex.rgba.pop();
        assert!(tex.validate(4).is_err());
    }
}
