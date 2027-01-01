//! Embedded-buffer glTF 2.0 with sampled transform, camera, skin and cloth animation.
//! External URIs are never resolved.
mod cloth;
mod collections;
mod glass;
mod motion;
mod skin;

use crate::{
    mesh::{MAX_TRIANGLES, MAX_VERTICES, Mesh},
    scene::{
        Camera, Interpolation, Material, Object, Scene, ShutterCuts, Texture, Transform,
        continuous_angles,
    },
    texture::FinishMap,
};
use glam::{EulerRot, Mat3, Mat4, Quat, Vec2, Vec3, Vec4};
use gltf::{
    Glb, Semantic,
    accessor::{DataType, Dimensions},
    mesh::Mode,
};
use image::{ImageDecoder, ImageEncoder, ImageFormat, ImageReader};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs::File,
    io::{Cursor, Read, Write},
    path::Path,
    sync::Arc,
};

const MAX_FILE: usize = 128 << 20;
const MAX_JSON: usize = 16 << 20;
const MAX_TOTAL_VERTICES: usize = 4_000_000;
const MAX_OBJECTS: usize = 10_000;
const MAX_NODES: usize = 50_000;
const MAX_TEXTURE_BYTES: usize = 128 << 20;
const MAX_ENCODED_IMAGE: usize = 68 << 20;
const MAX_DIMENSION: u32 = 4096;
// Each keyed node needs at most 40 bytes per frame (3 + 4 + 3 floats).
// Count both regularly sampled poses and any extra pre-cut poses.
const MAX_NODE_FRAMES: usize = 1_000_000;
const STRENGTH: &str = "KHR_materials_emissive_strength";

pub fn load(path: &Path) -> Result<Vec<Object>, String> {
    decode(&read_file(path)?)
}

#[cfg(test)]
pub fn import_scene(path: &Path, fps: u32) -> Result<Scene, String> {
    import_clip(path, fps, 1).map(|(scene, _)| scene)
}
/// Clip numbers in the editor and CLI start at one.
pub fn import_clip(path: &Path, fps: u32, clip: usize) -> Result<(Scene, usize), String> {
    if !(1..=240).contains(&fps) {
        return Err("GLB import needs a frame rate between 1 and 240".into());
    }
    decode_clip(&read_file(path)?, Some(fps), clip)
}

fn read_file(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_FILE as u64 {
        return Err("Select a regular GLB file up to 128 MiB".into());
    }
    let mut data = Vec::with_capacity(metadata.len() as usize + 1);
    file.take(MAX_FILE as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    Ok(data)
}

fn decode(data: &[u8]) -> Result<Vec<Object>, String> {
    Ok(decode_scene(data, None)?.objects)
}

fn decode_scene(data: &[u8], fps: Option<u32>) -> Result<Scene, String> {
    decode_clip(data, fps, 1).map(|(scene, _)| scene)
}
fn decode_clip(data: &[u8], fps: Option<u32>, clip: usize) -> Result<(Scene, usize), String> {
    if data.len() > MAX_FILE {
        return Err("GLB exceeds the 128 MiB limit".into());
    }
    if data.len() < 28 || data[8..12] != (data.len() as u32).to_le_bytes() {
        return Err("Invalid GLB length".into());
    }
    let glb = Glb::from_slice(data).map_err(|e| e.to_string())?;
    let bin = glb
        .bin
        .as_deref()
        .ok_or("GLB needs an embedded geometry buffer")?;
    if glb.json.len() > MAX_JSON
        || data.len() != 28 + glb.json.len() + bin.len()
        || !glb.json.len().is_multiple_of(4)
        || !bin.len().is_multiple_of(4)
    {
        return Err("Invalid or oversized GLB chunks".into());
    }
    let root: gltf::json::Root = serde_json::from_slice(&glb.json).map_err(|e| e.to_string())?;
    if root.asset.version != "2.0" || root.nodes.len() > MAX_NODES {
        return Err("Expected glTF 2.0 with at most 50,000 nodes".into());
    }
    // The glTF validator reads the position bounds while validating each primitive.
    for mesh in &root.meshes {
        for prim in &mesh.primitives {
            if prim
                .attributes
                .values()
                .any(|i| i.value() >= root.accessors.len())
            {
                return Err("GLB attribute references a missing accessor".into());
            }
        }
    }
    let doc = gltf::Document::from_json(root).map_err(|e| e.to_string())?;
    let buffer = doc.buffers().next().ok_or("Missing GLB buffer")?;
    if doc.buffers().len() != 1
        || !matches!(buffer.source(), gltf::buffer::Source::Bin)
        || buffer.length() > bin.len()
        || bin.len() - buffer.length() > 3
    {
        return Err("Expected one embedded GLB buffer with a valid size".into());
    }
    let bin = &bin[..buffer.length()];
    let mut result = Scene::empty();
    let clips = doc.animations().len();
    if clip == 0 || clip > clips.max(1) {
        return Err(format!(
            "Selected clip {clip} is unavailable. This GLB contains {clips} clips."
        ));
    }
    let mut motion = if let Some(fps) = fps {
        result.fps = fps;
        Some(motion::Motion::read(&doc, bin, clip - 1)?)
    } else {
        None
    };
    let scene = doc
        .default_scene()
        .or_else(|| doc.scenes().next())
        .ok_or("GLB has no scene")?;
    let mut pending = VecDeque::new();
    let mut mesh_order = Vec::new();
    let root_path: Arc<str> = Arc::from("");
    let mut visited = vec![false; doc.nodes().len()];
    for node in scene.nodes() {
        if std::mem::replace(&mut visited[node.index()], true) {
            return Err("Duplicate GLB root".into());
        }
        pending.push_back((node, Mat4::IDENTITY, None, root_path.clone()));
    }
    let mut remaining_vertices = MAX_TOTAL_VERTICES;
    let mut remaining_triangles = MAX_TRIANGLES;
    let mut textures = TexturePool::default();
    while let Some((node, parent, parent_id, path)) = pending.pop_front() {
        if node.skin().is_some() && motion.is_none() {
            return Err(
                "Skinned meshes require opening the GLB scene. Use OBJ for a single pose.".into(),
            );
        }
        let world = parent * Mat4::from_cols_array_2d(&node.transform().matrix());
        if !world.is_finite() || world.row(3) != Vec4::W {
            return Err("Invalid GLB node transform".into());
        }
        let branch = collections::descend(&doc.as_json().nodes[node.index()], &path);
        for child in node.children() {
            if std::mem::replace(&mut visited[child.index()], true) {
                return Err("GLB nodes must form a tree".into());
            }
            pending.push_back((child, world, Some(node.index()), branch.clone()));
        }
        let animated = if let Some(motion) = &mut motion {
            let first = result.objects.len();
            let count = node.mesh().map_or(0, |m| m.primitives().len());
            motion.bind(&doc, &node, parent_id, world, first..first + count)?
        } else {
            false
        };
        let Some(mesh) = node.mesh() else { continue };
        let name = node.name().or_else(|| mesh.name()).unwrap_or("Mesh");
        if name.len() > 4096 {
            return Err("GLB node name is too long".into());
        }
        for prim in mesh.primitives() {
            if result.objects.len() >= MAX_OBJECTS {
                return Err("Too many GLB mesh objects".into());
            }
            let positions = prim
                .get(&Semantic::Positions)
                .ok_or("Missing GLB positions")?;
            check_stream(&positions, Dimensions::Vec3, bin.len())?;
            let count = positions.count();
            let index_count = match prim.indices() {
                Some(a) => {
                    check_stream(&a, Dimensions::Scalar, bin.len())?;
                    a.count()
                }
                None => count,
            };
            let triangle_count = match prim.mode() {
                Mode::Triangles if index_count.is_multiple_of(3) => index_count / 3,
                Mode::TriangleStrip | Mode::TriangleFan if index_count >= 3 => index_count - 2,
                _ => return Err("Expected GLB triangle lists, strips or fans".into()),
            };
            if count > MAX_VERTICES
                || count > remaining_vertices
                || triangle_count > remaining_triangles
            {
                return Err("Invalid triangle count or GLB exceeds geometry limits".into());
            }
            remaining_vertices -= count;
            remaining_triangles -= triangle_count;
            let reader = prim.reader(|_| Some(bin));
            let smooth = if let Some(normals) = prim.get(&Semantic::Normals) {
                check_stream(&normals, Dimensions::Vec3, bin.len())?;
                if normals.count() != count
                    || reader
                        .read_normals()
                        .ok_or("Missing GLB normals")?
                        .any(|v| Vec3::from(v).try_normalize().is_none())
                {
                    return Err("Invalid GLB normals".into());
                }
                true
            } else {
                false
            };
            let positions = reader
                .read_positions()
                .ok_or("Missing GLB vertex data")?
                .map(Vec3::from)
                .collect();
            let indices: Vec<_> = if prim.indices().is_some() {
                reader
                    .read_indices()
                    .ok_or("Missing GLB index data")?
                    .into_u32()
                    .collect()
            } else {
                (0..count as u32).collect()
            };
            if indices.iter().any(|&i| i as usize >= count) {
                return Err("GLB triangle references a missing position".into());
            }
            let triangles = triangulate(prim.mode(), &indices);
            let mut geometry = Mesh {
                positions,
                triangles,
            };
            let transform = if animated || node.skin().is_some() {
                // Keep the original vertices. Sampled world transforms include every ancestor.
                Transform::default()
            } else {
                apply_world(&mut geometry, world)?
            };
            let mut object = Object::new(name, geometry, smooth);
            object.collection = path.to_string();
            mesh_order.push(mesh.index());
            object.transform = transform;
            object.material = material(prim.material());
            object.vertex_colors = vertex_colors(&prim, bin, count)?;
            object.texture = textures.read(&doc, &prim, bin, count)?;
            if let (Some(m), Some(skin)) = (&mut motion, node.skin()) {
                m.add_skin(skin, &prim, bin, count, result.objects.len())?;
            }
            result.objects.push(object);
        }
    }
    if result.objects.is_empty() && !motion.as_ref().is_some_and(motion::Motion::has_camera) {
        return Err("No meshes in this GLB scene".into());
    }
    if let Some(motion) = motion {
        motion.bake(&mut result)?;
    }
    collections::restore_order(&mut result, mesh_order);
    result.validate()?;
    Ok((result, clips))
}

fn triangulate(mode: Mode, indices: &[u32]) -> Vec<[u32; 3]> {
    if mode == Mode::Triangles {
        return indices.as_chunks::<3>().0.to_vec();
    }
    indices
        .windows(3)
        .enumerate()
        .filter_map(|(i, v)| {
            let [a, b, c] = if mode == Mode::TriangleFan {
                [indices[0], v[1], v[2]]
            } else if i % 2 == 0 {
                [v[0], v[1], v[2]]
            } else {
                [v[0], v[2], v[1]]
            };
            // A strip may repeat an index to start a disjoint section.
            (a != b && b != c && c != a).then_some([a, b, c])
        })
        .collect()
}

#[derive(Hash, PartialEq, Eq)]
struct TextureKey {
    base: Option<usize>,
    finish: Option<usize>,
    uv: usize,
}

#[derive(Default)]
struct TexturePool {
    loaded: HashMap<TextureKey, Arc<Texture>>,
    finishes: HashMap<usize, Arc<FinishMap>>,
    decoded: usize,
    encoded: usize,
}

impl TexturePool {
    fn read(
        &mut self,
        doc: &gltf::Document,
        prim: &gltf::Primitive<'_>,
        bin: &[u8],
        count: usize,
    ) -> Result<Option<Arc<Texture>>, String> {
        let pbr = prim.material().pbr_metallic_roughness();
        let base = pbr.base_color_texture();
        let finish = pbr.metallic_roughness_texture();
        if base.is_none() && finish.is_none() {
            return Ok(None);
        }
        if base.iter().chain(&finish).any(|info| info.tex_coord() != 0) {
            return Err("GLB base color and metallic-roughness maps need TEXCOORD_0".into());
        }
        let accessor = prim
            .get(&Semantic::TexCoords(0))
            .ok_or("Missing TEXCOORD_0 on a textured GLB mesh")?;
        check_stream(&accessor, Dimensions::Vec2, bin.len())?;
        if accessor.count() != count {
            return Err("GLB texture coordinates must match the vertex count".into());
        }
        let key = TextureKey {
            base: base.map(|info| info.texture().source().index()),
            finish: finish.map(|info| info.texture().source().index()),
            uv: accessor.index(),
        };
        if let Some(texture) = self.loaded.get(&key) {
            return Ok(Some(texture.clone()));
        }
        let uv: Vec<_> = prim
            .reader(|_| Some(bin))
            .read_tex_coords(0)
            .ok_or("Missing GLB UV data")?
            .into_f32()
            .map(Vec2::from)
            .collect();
        if uv.iter().any(|point| !point.is_finite()) {
            return Err("Invalid GLB texture coordinates".into());
        }
        let (width, height, rgba) = if let Some(index) = key.base {
            self.image(doc, index, bin)?
        } else {
            // White leaves the base color factor unchanged for finish-only materials.
            self.charge(4)?;
            (1, 1, vec![255; 4])
        };
        let finish = if let Some(index) = key.finish {
            if let Some(map) = self.finishes.get(&index) {
                Some(map.clone())
            } else {
                // Keep linear roughness (G) and metallic (B) in their glTF channels.
                let (width, height, rgba) = self.image(doc, index, bin)?;
                let map = Arc::new(FinishMap {
                    width,
                    height,
                    rgba,
                });
                self.finishes.insert(index, map.clone());
                Some(map)
            }
        } else {
            None
        };
        let texture = Arc::new(Texture {
            width,
            height,
            rgba,
            uv,
            finish,
        });
        texture.validate(count)?;
        self.loaded.insert(key, texture.clone());
        Ok(Some(texture))
    }

    fn charge(&mut self, size: usize) -> Result<(), String> {
        if size > MAX_TEXTURE_BYTES - self.decoded {
            return Err("GLB exceeds the 128 MiB texture budget".into());
        }
        self.decoded += size;
        Ok(())
    }

    fn image(
        &mut self,
        doc: &gltf::Document,
        index: usize,
        bin: &[u8],
    ) -> Result<(u32, u32, Vec<u8>), String> {
        // Read the JSON fields individually since URI and MIME type are optional.
        let source = &doc.as_json().images[index];
        if source.uri.is_some() {
            return Err(
                "GLB textures must be embedded in a buffer view. Image URIs are unsupported".into(),
            );
        }
        let format = match source.mime_type.as_ref().map(|m| m.0.as_str()) {
            Some("image/png") => ImageFormat::Png,
            Some("image/jpeg") => ImageFormat::Jpeg,
            _ => {
                return Err("GLB maps need an embedded PNG or JPEG with a MIME type".into());
            }
        };
        let view = source
            .buffer_view
            .as_ref()
            .and_then(|i| doc.views().nth(i.value()))
            .ok_or("Missing GLB image buffer view")?;
        if view.stride().is_some()
            || view.length() == 0
            || view.length() > MAX_ENCODED_IMAGE
            || view.length() > MAX_FILE - self.encoded
        {
            return Err("GLB image is strided, empty or above the encoded image limit".into());
        }
        let bytes = bin
            .get(view.offset()..)
            .and_then(|v| v.get(..view.length()))
            .ok_or("GLB image is outside its buffer")?;
        self.encoded += bytes.len();
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_DIMENSION);
        limits.max_image_height = Some(MAX_DIMENSION);
        limits.max_alloc = Some(MAX_TEXTURE_BYTES as u64);
        let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
        reader.limits(limits);
        let decoder = reader
            .into_decoder()
            .map_err(|e| format!("Invalid GLB image: {e}"))?;
        let (width, height) = decoder.dimensions();
        if width == 0
            || height == 0
            || width > MAX_DIMENSION
            || height > MAX_DIMENSION
            || decoder.total_bytes() > MAX_TEXTURE_BYTES as u64
        {
            return Err("GLB textures must be at most 4096 × 4096 pixels".into());
        }
        self.charge(width as usize * height as usize * 4)?;
        let rgba = image::DynamicImage::from_decoder(decoder)
            .map_err(|e| format!("Cannot decode GLB image: {e}"))?
            .into_rgba8()
            .into_raw();
        Ok((width, height, rgba))
    }
}

// COLOR_0 multiplies the material and map in linear light. An RGB stream has
// implicit alpha 1. OPAQUE deliberately ignores even explicit vertex alpha.
fn vertex_colors(
    prim: &gltf::Primitive<'_>,
    bin: &[u8],
    count: usize,
) -> Result<Option<Arc<Vec<Vec4>>>, String> {
    let Some(a) = prim.get(&Semantic::Colors(0)) else {
        return Ok(None);
    };
    if a.count() != count
        || !matches!(a.dimensions(), Dimensions::Vec3 | Dimensions::Vec4)
        || !matches!(
            (a.data_type(), a.normalized()),
            (DataType::F32, false) | (DataType::U8 | DataType::U16, true)
        )
    {
        return Err(
            "GLB COLOR_0 needs one float or normalized unsigned RGB(A) value per vertex".into(),
        );
    }
    check_bounds(&a, bin.len())?;
    let opaque = prim.material().alpha_mode() == gltf::material::AlphaMode::Opaque;
    let values = prim
        .reader(|_| Some(bin))
        .read_colors(0)
        .ok_or("Missing GLB vertex colors")?;
    let mut colors = Vec::with_capacity(count);
    for rgba in values.into_rgba_f32() {
        let mut c = Vec4::from(rgba);
        if !c.is_finite() {
            return Err("Non-finite GLB vertex color".into());
        }
        if opaque {
            c.w = 1.;
        }
        colors.push(c.clamp(Vec4::ZERO, Vec4::ONE));
    }
    Ok(Some(Arc::new(colors)))
}

fn check_stream(
    a: &gltf::Accessor<'_>,
    expected: Dimensions,
    buffer_len: usize,
) -> Result<(), String> {
    let correct_type = match expected {
        Dimensions::Vec3 => a.data_type() == DataType::F32 && !a.normalized(),
        Dimensions::Vec2 => matches!(
            (a.data_type(), a.normalized()),
            (DataType::F32, false) | (DataType::U8 | DataType::U16, true)
        ),
        Dimensions::Scalar => {
            matches!(a.data_type(), DataType::U8 | DataType::U16 | DataType::U32) && !a.normalized()
        }
        _ => false,
    };
    if !correct_type || a.dimensions() != expected {
        return Err(format!(
            "Unsupported or empty GLB accessor for {expected:?} data"
        ));
    }
    check_bounds(a, buffer_len)
}

fn check_bounds(a: &gltf::Accessor<'_>, buffer_len: usize) -> Result<(), String> {
    if a.count() == 0 || a.sparse().is_some() {
        return Err("Empty or sparse GLB accessor".into());
    }
    let view = a.view().ok_or("GLB accessor has no buffer view")?;
    let stride = view.stride().unwrap_or(a.size());
    if view.offset() > buffer_len
        || view.length() > buffer_len - view.offset()
        || a.offset() >= view.length()
        || stride < a.size()
        || stride > 252
        || a.size() > view.length() - a.offset()
        || a.count() - 1 > (view.length() - a.offset() - a.size()) / stride
    {
        return Err("GLB accessor is outside its buffer".into());
    }
    Ok(())
}

fn decompose(world: Mat4) -> Result<Option<Transform>, String> {
    let linear = Mat3::from_mat4(world);
    let det = linear.determinant();
    if det == 0. || !det.is_finite() {
        return Err("Singular mesh transform in GLB".into());
    }
    let position = world.w_axis.truncate();
    let [x, y, z] = [linear.x_axis, linear.y_axis, linear.z_axis];
    let scale = Vec3::new(x.length(), y.length(), z.length());
    if det > 0. && scale.min_element() >= 0.001 && scale.max_element() <= 1e4 {
        let basis = Mat3::from_cols(x / scale.x, y / scale.y, z / scale.z);
        if (basis.transpose() * basis).abs_diff_eq(Mat3::IDENTITY, 1e-5) {
            // Near a vertical middle axis, independently recovering roll and
            // yaw amplifies f32 rounding. Extract the quaternion at the input
            // precision, then normalize and recover the angles in f64.
            let rotation = Quat::from_mat3(&basis).as_dquat().normalize();
            let (rz, ry, rx) = rotation.to_euler(EulerRot::ZYX);
            return Ok(Some(Transform {
                position,
                rotation: glam::DVec3::new(rx, ry, rz).map(f64::to_degrees).as_vec3(),
                scale,
            }));
        }
    }
    Ok(None)
}

fn apply_world(mesh: &mut Mesh, world: Mat4) -> Result<Transform, String> {
    if let Some(transform) = decompose(world)? {
        return Ok(transform);
    }
    // A parent with nonuniform scale can shear a child. Keep its exact shape.
    let linear = Mat3::from_mat4(world);
    for point in &mut mesh.positions {
        *point = linear * *point;
    }
    if linear.determinant() < 0. {
        mesh.flip_normals();
    }
    Ok(Transform {
        position: world.w_axis.truncate(),
        ..Transform::default()
    })
}

fn material(source: gltf::Material<'_>) -> Material {
    let pbr = source.pbr_metallic_roughness();
    let [r, g, b, alpha] = pbr.base_color_factor();
    let coverage = source.alpha_mode() != gltf::material::AlphaMode::Opaque;
    let mut color = Vec3::new(r, g, b);
    let glass = glass::read(&source, &mut color);
    let emissive = Vec3::from(source.emissive_factor());
    if glass.is_none() && color == Vec3::ZERO && emissive != Vec3::ZERO {
        color = emissive;
    }
    let emission = if glass.is_some() && color == Vec3::ZERO {
        // A black tint carries no recoverable intensity in emissiveFactor.
        source.emissive_strength().unwrap_or(0.)
    } else if color == Vec3::ZERO {
        0.
    } else {
        emissive.max_element() / color.max_element() * source.emissive_strength().unwrap_or(1.)
    };
    Material {
        glass,
        color,
        opacity: if coverage { alpha } else { 1. },
        use_texture_alpha: coverage && pbr.base_color_texture().is_some(),
        alpha_cutoff: (source.alpha_mode() == gltf::material::AlphaMode::Mask)
            .then(|| source.alpha_cutoff().unwrap_or(0.5)),
        roughness: pbr.roughness_factor(),
        metallic: pbr.metallic_factor(),
        emission,
        ..Default::default()
    }
}

#[derive(Default)]
struct GeometryBuffer {
    bytes: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl GeometryBuffer {
    fn animation_data<const N: usize>(
        &mut self,
        kind: &str,
        values: impl Iterator<Item = [f32; N]>,
    ) -> usize {
        let offset = self.bytes.len();
        for value in values {
            for f in value {
                self.bytes.extend(f.to_le_bytes());
            }
        }
        let length = self.bytes.len() - offset;
        let view = self.views.len();
        self.views
            .push(json!({"buffer":0,"byteOffset":offset,"byteLength":length}));
        self.accessors
            .push(json!({"bufferView":view,"componentType":5126,"count":length/(4*N),"type":kind}));
        self.accessors.len() - 1
    }

    fn add_view(&mut self, offset: usize, target: u32) -> usize {
        let id = self.views.len();
        self.views.push(json!({"buffer":0,"byteOffset":offset,"byteLength":self.bytes.len()-offset,"target":target}));
        id
    }

    fn vectors(&mut self, values: &[Vec3], position: bool) -> usize {
        self.vectors_with_extent(values, position).0
    }

    fn vectors_with_extent(&mut self, values: &[Vec3], position: bool) -> (usize, Vec3) {
        let offset = self.bytes.len();
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = Vec3::splat(f32::NEG_INFINITY);
        for &v in values {
            min = min.min(v);
            max = max.max(v);
            for component in v.to_array() {
                self.bytes.extend(component.to_le_bytes());
            }
        }
        let view = self.add_view(offset, 34962);
        let mut accessor =
            json!({"bufferView":view,"componentType":5126,"count":values.len(),"type":"VEC3"});
        if position {
            accessor["min"] = json!(min);
            accessor["max"] = json!(max);
        }
        self.accessors.push(accessor);
        (self.accessors.len() - 1, max - min)
    }

    fn colors(&mut self, values: &[Vec4]) -> usize {
        let offset = self.bytes.len();
        for color in values {
            for component in color.to_array() {
                self.bytes.extend(component.to_le_bytes());
            }
        }
        let view = self.add_view(offset, 34962);
        self.accessors.push(
            json!({"bufferView":view,"componentType":5126,"count":values.len(),"type":"VEC4"}),
        );
        self.accessors.len() - 1
    }

    fn indices(&mut self, triangles: &[[u32; 3]]) -> usize {
        let offset = self.bytes.len();
        for index in triangles.iter().flatten() {
            self.bytes.extend(index.to_le_bytes());
        }
        let view = self.add_view(offset, 34963);
        self.accessors.push(
            json!({"bufferView":view,"componentType":5125,"count":triangles.len()*3,"type":"SCALAR"}),
        );
        self.accessors.len() - 1
    }

    fn uv(&mut self, texture: &Texture) -> Result<usize, String> {
        let offset = self.bytes.len();
        if texture.uv.len() > MAX_FILE.saturating_sub(offset) / size_of::<[f32; 2]>() {
            return Err("GLB texture coordinates exceed the export size limit".into());
        }
        for uv in &texture.uv {
            for component in uv.to_array() {
                self.bytes.extend(component.to_le_bytes());
            }
        }
        let view = self.add_view(offset, 34962);
        let uv = self.accessors.len();
        self.accessors.push(
            json!({"bufferView":view,"componentType":5126,"count":texture.uv.len(),"type":"VEC2"}),
        );
        Ok(uv)
    }

    fn color_png(&mut self, texture: &Texture, flatten_alpha: bool) -> Result<Value, String> {
        // glTF multiplies factor and image alpha for both BLEND and MASK.
        // Ignore unused image alpha without mutating other users of this map.
        let mut rgba = std::borrow::Cow::Borrowed(texture.rgba.as_slice());
        if flatten_alpha {
            for alpha in rgba.to_mut().iter_mut().skip(3).step_by(4) {
                *alpha = 255;
            }
        }
        self.png(texture.width, texture.height, &rgba)
    }

    fn png(&mut self, width: u32, height: u32, rgba: &[u8]) -> Result<Value, String> {
        let offset = self.bytes.len();
        image::codecs::png::PngEncoder::new(&mut self.bytes)
            .write_image(rgba, width, height, image::ExtendedColorType::Rgba8)
            .map_err(|e| format!("Cannot encode GLB texture: {e}"))?;
        let length = self.bytes.len() - offset;
        if length > MAX_ENCODED_IMAGE || self.bytes.len() > MAX_FILE {
            return Err("Encoded GLB image exceeds the size limit".into());
        }
        let image_view = self.views.len();
        self.views
            .push(json!({"buffer":0,"byteOffset":offset,"byteLength":length}));
        self.bytes.resize(self.bytes.len().next_multiple_of(4), 0);
        Ok(json!({"bufferView":image_view,"mimeType":"image/png"}))
    }
}

#[derive(Clone, Copy)]
struct Pose {
    position: Vec3,
    orientation: Quat,
    scale: Vec3,
}

impl Pose {
    fn object(t: Transform) -> Self {
        let r = t.rotation * std::f32::consts::PI / 180.;
        Self {
            position: t.position,
            orientation: Quat::from_euler(EulerRot::ZYX, r.z, r.y, r.x).normalize(),
            scale: t.scale,
        }
    }

    fn camera(c: Camera) -> Self {
        // glTF cameras face local -Z with +Y up.
        Self {
            position: c.eye(),
            orientation: (Quat::from_rotation_y(c.yaw) * Quat::from_rotation_x(-c.pitch))
                .normalize(),
            scale: Vec3::ONE,
        }
    }
}

fn animation_budget(scene: &Scene) -> Result<usize, String> {
    let tracks = scene
        .objects
        .iter()
        .filter(|o| o.visible && !o.keys.is_empty())
        .count()
        + usize::from(!scene.camera_keys.is_empty())
        + scene
            .objects
            .iter()
            .filter(|o| o.visible)
            .filter_map(|o| o.rig.as_ref())
            .filter(|rig| rig.frames().next().is_some())
            .map(|rig| rig.len())
            .sum::<usize>();
    if tracks == 0 {
        return Ok(0);
    }
    let frames = scene.end as usize;
    if tracks > MAX_NODE_FRAMES / frames {
        return Err(format!(
            "GLB animation exceeds {MAX_NODE_FRAMES} node-frame samples. Shorten the timeline or hide keyed objects."
        ));
    }
    let mut samples = frames * tracks;
    let mut clocks = frames;
    let mut charge = |cuts: &ShutterCuts, count: usize| {
        if cuts.is_empty() {
            return;
        }
        let extra: usize = (2..=scene.end)
            .filter(|&f| cuts.contains(f))
            .map(|f| {
                1 + usize::from(cut_times(f - 1, scene.fps).0 != cut_times(f - 1, scene.fps).1)
            })
            .sum();
        if extra > 0 {
            samples += extra * count;
            clocks += frames + extra;
        }
    };
    if scene.camera_curve != Interpolation::Hold {
        charge(&scene.camera_shutter_cuts, 1);
    }
    for o in scene.objects.iter().filter(|o| o.visible) {
        if o.interpolation != Interpolation::Hold {
            charge(&o.shutter_cuts, 1);
        }
        if let Some(rig) = &o.rig {
            charge(&rig.shutter_cuts, rig.len());
        }
    }
    if samples > MAX_NODE_FRAMES {
        return Err("GLB cuts exceed the node-frame budget".into());
    }
    Ok(40 * samples + 4 * clocks)
}

// A reader evaluating the rational frame time in f64 must already see the
// post-cut value, even if the normal glTF f32 clock rounds that instant up.
fn cut_times(index: u32, fps: u32) -> (f32, f32) {
    let regular = index as f32 / fps as f32;
    let jump = if f64::from(regular) * f64::from(fps) > f64::from(index) {
        regular.next_down()
    } else {
        regular
    };
    (jump, regular)
}

// glTF assigns a single interpolation mode to a sampler. In mixed tracks,
// hold the preceding value up to the largest representable time below the
// jump. All timestamps are positive after frame one and strictly increasing.
fn bake_cuts<T: Copy>(
    buffer: &mut GeometryBuffer,
    clock: usize,
    fps: u32,
    cuts: &ShutterCuts,
    samples: &mut Vec<T>,
) -> usize {
    if cuts.is_empty() {
        return clock;
    }
    let mut times = Vec::with_capacity(samples.len());
    let mut poses = Vec::with_capacity(samples.len());
    for (i, &value) in samples.iter().enumerate() {
        let t = i as f32 / fps as f32;
        if i > 0 && cuts.contains(i as u32 + 1) {
            let (jump, _) = cut_times(i as u32, fps);
            times.push([jump.next_down()]);
            poses.push(samples[i - 1]);
            if jump < t {
                times.push([jump]);
                poses.push(value);
            }
        }
        times.push([t]);
        poses.push(value);
    }
    if poses.len() == samples.len() {
        return clock;
    }
    let last = times.last().unwrap()[0];
    let id = buffer.animation_data("SCALAR", times.into_iter());
    buffer.accessors[id]["min"] = json!([0.]);
    buffer.accessors[id]["max"] = json!([last]);
    *samples = poses;
    id
}

fn animation(
    scene: &Scene,
    buffer: &mut GeometryBuffer,
    nodes: &mut Vec<Value>,
) -> Result<(Value, usize), String> {
    let time = |frame: u32| (frame - 1) as f32 / scene.fps as f32;
    let clock = buffer.animation_data("SCALAR", (1..=scene.end).map(|frame| [time(frame)]));
    buffer.accessors[clock]["min"] = json!([0.]);
    buffer.accessors[clock]["max"] = json!([time(scene.end)]);
    let mut samplers = Vec::new();
    let mut channels = Vec::new();
    let mut append = |id: usize,
                      curve: Interpolation,
                      cuts: &ShutterCuts,
                      mut samples: Vec<Pose>,
                      camera: bool|
     -> Result<(), String> {
        let mut previous = Quat::IDENTITY;
        for pose in &mut samples {
            if !pose.position.is_finite()
                || !pose.orientation.is_normalized()
                || !pose.scale.is_finite()
            {
                return Err("GLB animation contains an invalid sampled transform".into());
            }
            if pose.orientation.dot(previous) < 0. {
                pose.orientation = -pose.orientation;
            }
            previous = pose.orientation;
        }
        let interpolation = if curve == Interpolation::Hold {
            "STEP"
        } else {
            "LINEAR"
        };
        let clock = if curve == Interpolation::Hold {
            clock
        } else {
            bake_cuts(buffer, clock, scene.fps, cuts, &mut samples)
        };
        let mut channel = |path: &str, output: usize| {
            channels.push(json!({"sampler":samplers.len(),"target":{"node":id,"path":path}}));
            samplers.push(json!({"input":clock,"output":output,"interpolation":interpolation}));
        };
        channel(
            "translation",
            buffer.animation_data("VEC3", samples.iter().map(|p| p.position.to_array())),
        );
        channel(
            "rotation",
            buffer.animation_data("VEC4", samples.iter().map(|p| p.orientation.to_array())),
        );
        if !camera {
            channel(
                "scale",
                buffer.animation_data("VEC3", samples.iter().map(|p| p.scale.to_array())),
            );
        }
        Ok(())
    };
    for (id, o) in scene.objects.iter().filter(|o| o.visible).enumerate() {
        if o.keys.is_empty() {
            continue;
        }
        append(
            id,
            o.interpolation,
            &o.shutter_cuts,
            (1..=scene.end).map(|f| Pose::object(o.at(f))).collect(),
            false,
        )?;
    }
    if !scene.camera_keys.is_empty() {
        let pose = Pose::camera(scene.camera);
        append(
            nodes.len(),
            scene.camera_curve,
            &scene.camera_shutter_cuts,
            (1..=scene.end)
                .map(|f| Pose::camera(scene.camera_at(f)))
                .collect(),
            true,
        )?;
        nodes.push(json!({"name":"Camera","camera":0,"translation":pose.position,"rotation":pose.orientation.to_array()}));
    }
    Ok((
        json!({"name":"Timeline","channels":channels,"samplers":samplers}),
        clock,
    ))
}

fn export_normals(mesh: &Mesh) -> Vec<Vec3> {
    let mut normals = mesh.normals();
    for n in &mut normals {
        if *n == Vec3::ZERO {
            *n = Vec3::Y;
        }
    }
    normals
}

pub fn write(scene: &Scene, out: &mut impl Write) -> Result<(), String> {
    scene.validate()?;
    let motion_bytes = animation_budget(scene)?;
    let cloth_bytes = cloth::budget(scene)?;
    // Armatures are appended after all geometry. Reserve their nodes and
    // inverse bind matrices up front, including rigs without any pose keys.
    let mut node_count = usize::from(!scene.camera_keys.is_empty());
    let mut bind_bytes = 0;
    for o in scene.objects.iter().filter(|o| o.visible) {
        node_count += 1;
        if let Some(rig) = &o.rig {
            node_count += rig.len() + 1;
            bind_bytes += 64 * rig.len();
        }
    }
    if node_count > MAX_NODES {
        return Err("GLB export exceeds 50,000 nodes".into());
    }
    let reserved_bytes = motion_bytes + cloth_bytes + bind_bytes;
    let mut buffer = GeometryBuffer::default();
    let mut nodes = Vec::new();
    let mut meshes = Vec::new();
    let mut materials = Vec::new();
    let mut images = Vec::new();
    let mut texture_slots = HashMap::new();
    let mut uv_slots = HashMap::new();
    let mut finish_slots = HashMap::new();
    let mut has_strength = false;
    let mut has_glass = false;
    let mut vertices = 0;
    for object in scene.objects.iter().filter(|o| o.visible) {
        let mesh = if object.rig.is_some() {
            object.base.as_ref().ok_or("Missing rest mesh")?
        } else {
            &object.mesh
        };
        vertices += mesh.positions.len();
        if vertices > MAX_TOTAL_VERTICES || object.name.len() > 4096 {
            return Err("GLB export exceeds geometry or name limit".into());
        }
        let geometry_bytes = mesh.positions.len() * (if object.smooth { 24 } else { 12 })
            + mesh.triangles.len() * 12
            + object.vertex_colors.as_ref().map_or(0, |v| v.len() * 16)
            + if object.rig.is_some() {
                20 * mesh.positions.len()
            } else {
                0
            };
        if buffer.bytes.len() + geometry_bytes + reserved_bytes > MAX_FILE {
            return Err("GLB exceeds the export size limit".into());
        }
        let id = nodes.len();
        let (position, extent) = buffer.vectors_with_extent(&mesh.positions, true);
        let mut attributes = json!({"POSITION":position});
        if let Some(colors) = &object.vertex_colors {
            attributes["COLOR_0"] = json!(buffer.colors(colors));
        }
        if let Some(rig) = &object.rig {
            skin::attributes(&mut buffer, &mut attributes, rig);
        }
        if object.smooth {
            attributes["NORMAL"] = json!(buffer.vectors(&export_normals(mesh), false));
        }
        let indices = buffer.indices(&mesh.triangles);
        if object.keys.is_empty() && cloth::frames(object, scene.end) < 2 {
            nodes.push(
                json!({"name":object.name,"mesh":id,"matrix":object.matrix().to_cols_array()}),
            );
        } else {
            // Animated nodes require TRS. Keep the current editor pose as their default.
            let pose = Pose::object(object.transform);
            nodes.push(
                json!({"name":object.name,"mesh":id,"translation":pose.position,
                "rotation":pose.orientation.to_array(),"scale":pose.scale}),
            );
        }
        let m = object.material;
        let mut material = json!({"pbrMetallicRoughness":{
            "baseColorFactor":m.color.extend(m.opacity),"roughnessFactor":m.roughness,"metallicFactor":m.metallic},
            "emissiveFactor":m.color*m.emission.min(1.),"doubleSided":true});
        if let Some(cutoff) = m.alpha_cutoff {
            material["alphaMode"] = json!("MASK");
            material["alphaCutoff"] = json!(cutoff);
        } else if object.blended() {
            material["alphaMode"] = json!("BLEND");
        }
        if let Some(texture) = &object.texture {
            texture.validate(mesh.positions.len())?;
            let key = Arc::as_ptr(texture);
            let uv = if let Some(&uv) = uv_slots.get(&key) {
                uv
            } else {
                let uv = buffer.uv(texture)?;
                uv_slots.insert(key, uv);
                uv
            };
            attributes["TEXCOORD_0"] = json!(uv);
            // A synthetic white pixel supplies UVs only. Emitting it as a color image
            // would turn on texture alpha after importing a blended material.
            if !texture.finish_only() || m.use_texture_alpha {
                let flatten_alpha = object.blended() && !m.use_texture_alpha;
                let slot = (key, flatten_alpha);
                let index = if let Some(&index) = texture_slots.get(&slot) {
                    index
                } else {
                    let index = images.len();
                    images.push(buffer.color_png(texture, flatten_alpha)?);
                    texture_slots.insert(slot, index);
                    index
                };
                material["pbrMetallicRoughness"]["baseColorTexture"] =
                    json!({"index":index,"texCoord":0});
            }
            if let Some(map) = &texture.finish {
                let slot = Arc::as_ptr(map);
                let index = if let Some(&index) = finish_slots.get(&slot) {
                    index
                } else {
                    let index = images.len();
                    images.push(buffer.png(map.width, map.height, &map.rgba)?);
                    finish_slots.insert(slot, index);
                    index
                };
                material["pbrMetallicRoughness"]["metallicRoughnessTexture"] =
                    json!({"index":index,"texCoord":0});
            }
        }
        meshes.push(
            json!({"primitives":[{"attributes":attributes,"indices":indices,"material":id}]}),
        );
        if m.emission > 1. || (m.glass.is_some() && m.color == Vec3::ZERO && m.emission > 0.) {
            has_strength = true;
            material["extensions"][STRENGTH] = json!({"emissiveStrength":m.emission});
        }
        if let Some(optics) = m.glass {
            has_glass = true;
            glass::write(&mut material, m, optics, extent);
        }
        materials.push(material);
    }
    if nodes.is_empty() {
        return Err("No visible meshes to export".into());
    }
    if buffer.bytes.len() + reserved_bytes > MAX_FILE {
        return Err("GLB geometry, images and animation exceed the export limit".into());
    }
    let mut clip = if motion_bytes == 0 {
        None
    } else {
        Some(animation(scene, &mut buffer, &mut nodes)?)
    };
    let mut roots: Vec<_> = (0..nodes.len()).collect();
    let skins = skin::append(scene, &mut buffer, &mut nodes, &mut roots, &mut clip);
    collections::group(scene, &mut nodes, &mut roots)?;
    let mut clip = clip.map(|(animation, _)| animation);
    if cloth_bytes > 0 {
        let animation =
            clip.get_or_insert_with(|| json!({"name":"Timeline","channels":[],"samplers":[]}));
        cloth::append(scene, &mut buffer, &mut meshes, animation)?;
    }
    let mut root = json!({"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":roots}],
        "nodes":nodes,"meshes":meshes,"materials":materials,"buffers":[{"byteLength":buffer.bytes.len()}],
        "bufferViews":buffer.views,"accessors":buffer.accessors});
    if !skins.is_empty() {
        root["skins"] = Value::Array(skins);
    }
    if let Some(clip) = clip {
        root["animations"] = Value::Array(vec![clip]);
    }
    if !scene.camera_keys.is_empty() {
        // glTF 2.0 core animates the camera node, keeping the current lens fixed.
        root["cameras"] = json!([{"type":"perspective","perspective":{
            "yfov":scene.camera.fov.to_radians(),"znear":0.01,"zfar":10000.}}]);
    }
    let mut extensions = Vec::new();
    if has_strength {
        extensions.push(STRENGTH);
    }
    if has_glass {
        extensions.extend(glass::EXTENSIONS);
    }
    if !extensions.is_empty() {
        root["extensionsUsed"] = json!(extensions);
    }
    if !images.is_empty() {
        root["textures"] = Value::Array((0..images.len()).map(|i| json!({"source":i})).collect());
        root["images"] = Value::Array(images);
    }
    let json = serde_json::to_vec(&root).map_err(|e| e.to_string())?;
    let length = 28 + json.len().next_multiple_of(4) + buffer.bytes.len();
    if json.len() > MAX_JSON || length > MAX_FILE {
        return Err("GLB exceeds the export size limit".into());
    }
    Glb {
        header: gltf::binary::Header {
            magic: *b"glTF",
            version: 2,
            length: length as u32,
        },
        json: json.into(),
        bin: Some(buffer.bytes.into()),
    }
    .to_writer(out)
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gltf::animation::{Interpolation as Curve, util::ReadOutputs};

    fn verify_animation(scene: &Scene) -> Vec<u8> {
        let mut bytes = Vec::new();
        write(scene, &mut bytes).unwrap();
        let asset = gltf::Gltf::from_slice(&bytes).unwrap();
        let objects: Vec<_> = scene.objects.iter().filter(|o| o.visible).collect();
        let keyed = objects.iter().filter(|o| !o.keys.is_empty()).count();
        assert_eq!(asset.animations().len(), 1);
        let clip = asset.animations().next().unwrap();
        assert_eq!(
            clip.channels().count(),
            3 * keyed + 2 * usize::from(!scene.camera_keys.is_empty())
        );
        let mut targets = std::collections::BTreeSet::new();
        for channel in clip.channels() {
            let target = channel.target();
            let node = target.node();
            assert!(matches!(
                node.transform(),
                gltf::scene::Transform::Decomposed { .. }
            ));
            let object = objects.get(node.index()).copied();
            assert_eq!(node.camera().is_some(), object.is_none());
            assert!(targets.insert((node.index(), target.property() as u32)));
            let interpolation = if let Some(o) = object {
                assert!(!o.keys.is_empty());
                o.interpolation
            } else {
                scene.camera_curve
            };
            assert_eq!(
                channel.sampler().interpolation(),
                if interpolation == Interpolation::Hold {
                    Curve::Step
                } else {
                    Curve::Linear
                }
            );
            let reader = channel.reader(|_| asset.blob.as_deref());
            let times: Vec<_> = reader.read_inputs().unwrap().collect();
            assert_eq!(times.len(), scene.end as usize);
            for (i, t) in times.into_iter().enumerate() {
                assert_eq!(t, i as f32 / scene.fps as f32);
            }
            let frames = 1..=scene.end;
            match reader.read_outputs().unwrap() {
                ReadOutputs::Translations(values) => {
                    assert_eq!(values.len(), scene.end as usize);
                    for (f, v) in frames.zip(values) {
                        let expected = match object {
                            Some(o) => o.at(f).position,
                            None => scene.camera_at(f).eye(),
                        };
                        assert!(Vec3::from(v).abs_diff_eq(expected, 1e-5));
                    }
                }
                ReadOutputs::Scales(values) => {
                    assert_eq!(values.len(), scene.end as usize);
                    for (f, v) in frames.zip(values) {
                        assert_eq!(Vec3::from(v), object.unwrap().at(f).scale);
                    }
                }
                ReadOutputs::Rotations(values) => {
                    let mut previous = Quat::IDENTITY;
                    let values: Vec<_> = values.into_f32().collect();
                    assert_eq!(values.len(), scene.end as usize);
                    for (f, v) in frames.zip(values) {
                        let q = Quat::from_array(v);
                        assert!(q.is_normalized() && q.dot(previous) >= 0.);
                        previous = q;
                        if let Some(o) = object {
                            let t = o.at(f);
                            let actual =
                                Mat4::from_scale_rotation_translation(t.scale, q, t.position);
                            assert!(actual.abs_diff_eq(t.matrix(), 1e-5));
                        } else {
                            let (right, up) = scene.camera_at(f).axes();
                            assert!((q * Vec3::X).abs_diff_eq(right, 1e-5));
                            assert!((q * Vec3::Y).abs_diff_eq(up, 1e-5));
                        }
                    }
                }
                _ => panic!("Expected transform channels"),
            }
        }
        bytes
    }

    #[test]
    fn imported_rotations_remain_accurate_near_both_vertical_axes() {
        // Exercise the ankle pose from the walking clip and both sides of
        // the singularity with a nonzero roll, yaw and unequal axis scales.
        for sign in [-1., 1.] {
            for offset in [-0.05, -0.01167, -0.001, 0., 0.001, 0.01167, 0.05] {
                for z in [0.004193736, 27., -115.] {
                    let pose = Transform {
                        position: Vec3::new(0.42, 0.2, -1.12),
                        rotation: Vec3::new(18.546286, sign * 90. + offset, z),
                        scale: Vec3::new(1., 2., 0.7),
                    };
                    let matrix = pose.matrix();
                    let decoded = decompose(matrix).unwrap().unwrap();
                    assert!(
                        decoded.matrix().abs_diff_eq(matrix, 1e-5),
                        "input {:?}, decoded {:?}",
                        pose.rotation,
                        decoded.rotation
                    );
                }
            }
        }
    }

    #[test]
    fn near_vertical_glb_keys_preserve_the_original_orientation() {
        let mut scene = Scene::empty();
        let mut part = Object::new("Pivot", Mesh::cube(), false);
        for (index, rotation) in [
            Vec3::new(18.5089, -90.01165, 0.),
            Vec3::new(18.5, -89.9995, 0.),
            Vec3::new(-56.7, 90.00001, 28.72),
            Vec3::new(38., 270., -23.),
        ]
        .into_iter()
        .enumerate()
        {
            part.keys.insert(
                index as u32 + 1,
                Transform {
                    rotation,
                    ..Default::default()
                },
            );
        }
        scene.end = part.keys.len() as u32;
        scene.objects.push(part);
        scene.seek(1).unwrap();
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut bytes = Vec::new();
        write(&scene, &mut bytes).unwrap();
        std::fs::write(file.path(), bytes).unwrap();
        let loaded = import_scene(file.path(), scene.fps).unwrap();
        for frame in 1..=scene.end {
            assert!(
                loaded.objects[0]
                    .at(frame)
                    .matrix()
                    .abs_diff_eq(scene.objects[0].at(frame).matrix(), 1e-5),
                "frame {frame}"
            );
        }
    }

    #[test]
    fn walk_animation_matches_native_frames() {
        let scene = crate::motion::walk();
        assert!(!scene.camera_keys.is_empty());
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), verify_animation(&scene)).unwrap();
        let loaded = import_scene(file.path(), scene.fps).unwrap();
        assert_eq!(
            (loaded.frame, loaded.end, loaded.fps),
            (1, scene.end, scene.fps)
        );
        assert_eq!(loaded.objects.len(), scene.objects.len());
        assert_eq!(loaded.camera_keys.len(), scene.end as usize);
        for (a, b) in loaded.objects.iter().zip(&scene.objects) {
            assert_eq!(a.name, b.name);
            assert_eq!(a.keys.len(), b.keys.len());
            for frame in 1..=scene.end {
                assert!(
                    a.at(frame).matrix().abs_diff_eq(b.at(frame).matrix(), 1e-4),
                    "{} frame {frame}",
                    a.name
                );
            }
        }
        for frame in 1..=scene.end {
            let (a, b) = (loaded.camera_at(frame), scene.camera_at(frame));
            assert!(a.eye().abs_diff_eq(b.eye(), 1e-5));
            assert!(a.axes().0.abs_diff_eq(b.axes().0, 1e-5));
            assert!(a.axes().1.abs_diff_eq(b.axes().1, 1e-5));
            assert!((a.fov - b.fov).abs() < 1e-5);
            assert!((a.yaw - loaded.camera_at(frame + 1).yaw).abs() < 0.1);
        }
        assert!(load(file.path()).unwrap().iter().all(|o| o.keys.is_empty()));
        for fps in [0, 241] {
            assert!(import_scene(file.path(), fps).is_err());
        }
    }

    #[test]
    fn animated_camera_ease_and_hold_preserve_the_static_pose() {
        let mut scene = Scene::empty();
        scene.end = 5;
        scene.fps = 25;
        let mut moving = Object::new("Ease", Mesh::cube(), false);
        moving.interpolation = Interpolation::Ease;
        moving.keys.insert(1, Transform::default());
        moving.keys.insert(
            5,
            Transform {
                position: Vec3::X * 8.,
                rotation: Vec3::Y * 350.,
                scale: Vec3::new(2., 3., 4.),
            },
        );
        let mut hold = moving.clone();
        hold.name = "Hold".into();
        hold.interpolation = Interpolation::Hold;
        let mut hidden = moving.clone();
        hidden.visible = false;
        scene.objects = vec![
            hidden,
            moving,
            Object::new("Static", Mesh::plane(), false),
            hold,
        ];
        scene.camera_keys.insert(1, scene.camera);
        scene.camera_keys.insert(
            5,
            Camera {
                target: Vec3::X,
                yaw: 1.,
                pitch: -0.2,
                fov: 55.,
                ..scene.camera
            },
        );
        scene.seek(2).unwrap();
        let bytes = verify_animation(&scene);
        let asset = gltf::Gltf::from_slice(&bytes).unwrap();
        let camera = asset.cameras().next().unwrap();
        let gltf::camera::Projection::Perspective(projection) = camera.projection() else {
            panic!("Expected a perspective camera")
        };
        assert!((projection.yfov() - scene.camera.fov.to_radians()).abs() < 1e-6);
        let objects = decode(&bytes).unwrap();
        assert_eq!(objects.len(), 3);
        assert_eq!(objects[0].transform.position, Vec3::X * 1.25);
        assert_eq!(objects[2].transform.position, Vec3::ZERO);
        assert!(
            objects[0]
                .matrix()
                .abs_diff_eq(scene.objects[1].matrix(), 1e-5)
        );
        let imported = decode_scene(&bytes, Some(50)).unwrap();
        assert_eq!(imported.end, 9);
        assert_eq!(imported.objects.len(), 3);
        assert_eq!(imported.objects[0].transform.position, Vec3::ZERO);
        assert_eq!(imported.objects[0].at(2).position, Vec3::X * 0.625);
        assert!(imported.objects[1].keys.is_empty());
        assert_eq!(imported.objects[2].interpolation, Interpolation::Hold);
        assert_eq!(imported.objects[2].at(8).position, Vec3::ZERO);
        assert_eq!(imported.objects[2].at(9).position, Vec3::X * 8.);
        assert!(
            imported
                .camera_keys
                .values()
                .all(|c| (c.fov - scene.camera.fov).abs() < 1e-5)
        );
    }

    #[test]
    fn mixed_jump_has_completed_at_exact_frame_time() {
        for fps in [1, 24, 25, 30, 48, 50, 60, 120, 240] {
            for frame in [1, 2, 5, 101, 9999, 99999] {
                let (jump, regular) = cut_times(frame, fps);
                assert!(jump.next_down() > (frame - 1) as f32 / fps as f32);
                assert!(jump <= regular);
                let exact = f64::from(frame) / f64::from(fps);
                assert!(f64::from(jump) <= exact && f64::from(jump.next_up()) > exact);
            }
        }
    }
    #[test]
    fn mixed_cuts_round_trip_without_smearing_animated_channels() {
        let mut s = Scene::empty();
        s.fps = 30;
        s.end = 6;
        let mut o = Object::new("Turn", Mesh::cube(), false);
        for frame in 1..=s.end {
            let mut t = o.transform;
            t.position.x = frame as f32;
            o.keys.insert(frame, t);
            let mut c = s.camera;
            c.target.y += frame as f32;
            s.camera_keys.insert(frame, c);
        }
        o.shutter_cuts.push(3);
        s.objects.push(o);
        s.camera_curve = Interpolation::Linear;
        s.camera_shutter_cuts.push(5);
        s.seek(1).unwrap();
        let mut data = Vec::new();
        write(&s, &mut data).unwrap();
        let mut reopened = decode_scene(&data, Some(s.fps)).unwrap();
        assert_eq!(reopened.end, s.end);
        assert!(reopened.objects[0].shutter_cuts.contains(3));
        assert!(reopened.camera_shutter_cuts.contains(5));
        for f in 1..=s.end {
            s.seek(f).unwrap();
            reopened.seek(f).unwrap();
            for offset in [-0.25, 0.25] {
                let expected = s.exposure_at(offset).unwrap();
                let actual = reopened.exposure_at(offset).unwrap();
                assert!(
                    actual.objects[0]
                        .transform
                        .position
                        .abs_diff_eq(expected.objects[0].transform.position, 1e-5)
                );
                assert!(actual.camera.eye().abs_diff_eq(expected.camera.eye(), 1e-4));
            }
        }
        let decimated = decode_scene(&data, Some(s.fps / 2)).unwrap();
        assert!(decimated.objects[0].shutter_cuts.contains(2));
    }
    #[test]
    fn oversized_animation_is_rejected_before_output() {
        let mut scene = Scene::empty();
        scene.end = 100_000;
        let mut o = Object::new("Keyed", Mesh::plane(), false);
        o.keys.insert(1, Transform::default());
        scene.objects = vec![o; 11];
        let mut out = Vec::new();
        assert!(write(&scene, &mut out).unwrap_err().contains("node-frame"));
        assert!(out.is_empty());
        scene.objects[0].visible = false;
        assert!(animation_budget(&scene).is_ok());
    }

    // A two-second motion with half a second of lead-in, two mesh primitives
    // and a camera below the same animated parent.
    fn hierarchy(edit: impl FnOnce(&mut Value, &mut GeometryBuffer)) -> Vec<u8> {
        let mut buffer = GeometryBuffer::default();
        buffer.vectors(&[Vec3::ZERO, Vec3::X, Vec3::Y], true);
        let clock = buffer.animation_data("SCALAR", [[0.5], [2.5]].into_iter());
        buffer.accessors[clock]["min"] = json!([0.5]);
        buffer.accessors[clock]["max"] = json!([2.5]);
        let zero = [0.; 3];
        let x = [4., 0., 0.];
        let pos = buffer.animation_data("VEC3", [zero, zero, x, zero, x, zero].into_iter());
        let scale = buffer.animation_data("VEC3", [[1.; 3], [2.; 3]].into_iter());
        let mut root = json!({
            "asset":{"version":"2.0"}, "scenes":[{"nodes":[0]}],
            "nodes":[{"children":[1,2]}, {"mesh":0,"translation":[0,1,0]},
                {"camera":0,"translation":[0,0,5]}],
            "cameras":[{"type":"perspective","perspective":{"yfov":1.0,"znear":0.1}}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0}},{"attributes":{"POSITION":0}}]}],
            "animations":[{"samplers":[
                {"input":clock,"output":pos,"interpolation":"CUBICSPLINE"},
                {"input":clock,"output":scale,"interpolation":"STEP"}],
                "channels":[{"sampler":0,"target":{"node":0,"path":"translation"}},
                    {"sampler":1,"target":{"node":1,"path":"scale"}}]}]
        });
        edit(&mut root, &mut buffer);
        root["accessors"] = Value::Array(buffer.accessors);
        root["bufferViews"] = Value::Array(buffer.views);
        root["buffers"] = json!([{"byteLength":buffer.bytes.len()}]);
        Glb {
            header: gltf::binary::Header {
                magic: *b"glTF",
                version: 2,
                length: 0,
            },
            json: serde_json::to_vec(&root).unwrap().into(),
            bin: Some(buffer.bytes.into()),
        }
        .to_vec()
        .unwrap()
    }

    #[test]
    fn clip_choice_does_not_merge_unrelated_channels() {
        let data = hierarchy(|root, _| {
            let mut clip = root["animations"][0].clone();
            clip["channels"].as_array_mut().unwrap().remove(0);
            root["animations"].as_array_mut().unwrap().push(clip);
        });
        let (first, total) = decode_clip(&data, Some(2), 1).unwrap();
        let (second, _) = decode_clip(&data, Some(2), 2).unwrap();
        assert_eq!(total, 2);
        assert_ne!(
            first.objects[0].at(6).position,
            second.objects[0].at(6).position
        );
        assert!(decode_clip(&data, Some(2), 0).is_err());
        assert!(decode_clip(&data, Some(2), 3).is_err());
    }
    #[test]
    fn reject_selected_clip_targeting_a_different_scene() {
        let data = hierarchy(|doc, _| {
            doc["scenes"] = json!([{"nodes":[3]},{"nodes":[0]}]);
            doc["nodes"].as_array_mut().unwrap().push(json!({"mesh":0}));
        });
        assert!(
            decode_scene(&data, Some(2))
                .unwrap_err()
                .contains("outside the default")
        );
    }
    #[test]
    fn motion_blur_respects_step_below_a_moving_parent() {
        let data = hierarchy(|_, _| {});
        let mut scene = decode_scene(&data, Some(2)).unwrap();
        scene.seek(5).unwrap();
        assert_eq!(
            scene.exposure_at(0.1875).unwrap().objects[0]
                .transform
                .scale,
            Vec3::ONE
        );
        scene.seek(6).unwrap();
        assert_eq!(
            scene.exposure_at(-0.1875).unwrap().objects[0]
                .transform
                .scale,
            Vec3::splat(2.)
        );
    }
    #[test]
    fn constant_step_scale_leaves_parent_translation_blurred() {
        let data = hierarchy(|root, buffer| {
            let times = buffer.animation_data("SCALAR", (0..=5).map(|i| [i as f32 / 2.]));
            buffer.accessors[times]["min"] = json!([0.]);
            buffer.accessors[times]["max"] = json!([2.5]);
            let scale = buffer.animation_data("VEC3", [[1.; 3]; 6].into_iter());
            root["animations"][0]["samplers"][1] =
                json!({"input":times,"output":scale,"interpolation":"STEP"});
        });
        let mut scene = decode_scene(&data, Some(2)).unwrap();
        assert!(scene.objects.iter().all(|o| o.shutter_cuts.is_empty()));
        scene.seek(3).unwrap();
        let sub = scene.exposure_at(0.25).unwrap();
        assert!(sub.objects[0].transform.position.x > scene.objects[0].transform.position.x);
        assert_eq!(sub.objects[0].transform.scale, Vec3::ONE);
    }
    #[test]
    fn step_only_affects_its_subtree_and_leaves_the_clock_running() {
        let data = hierarchy(|root, _| {
            root["nodes"][0]["children"] = json!([1, 2, 3]);
            root["nodes"][1]["children"] = json!([4]);
            root["nodes"]
                .as_array_mut()
                .unwrap()
                .extend([json!({"mesh":0}), json!({"mesh":0})]);
        });
        let mut scene = decode_scene(&data, Some(2)).unwrap();
        assert!(scene.shutter_cuts.is_empty());
        for (frame, offset, ticks) in [(5, 0.25, 64), (6, -0.25, 192)] {
            scene.seek(frame).unwrap();
            let sub = scene.exposure_at(offset).unwrap();
            assert_eq!((sub.frame, sub.subframe_ticks), (5, ticks));
            for i in [0, 1, 4, 5] {
                assert_eq!(sub.objects[i].transform, scene.objects[i].transform);
            }
            for i in [2, 3] {
                let x = sub.objects[i].transform.position.x;
                assert!(
                    x > scene.objects[i].at(5).position.x && x < scene.objects[i].at(6).position.x
                );
                assert_eq!(x, sub.camera.target.x);
            }
        }
        let mut off_grid = decode_scene(&data, Some(3)).unwrap();
        off_grid.seek(8).unwrap();
        assert!(off_grid.objects[4].shutter_cuts.contains(9));
        assert_eq!(
            off_grid.exposure_at(0.25).unwrap().objects[4]
                .transform
                .scale,
            Vec3::ONE
        );
    }
    #[test]
    fn camera_inherits_step_from_its_own_parent() {
        let data = hierarchy(|root, _| {
            root["nodes"][0]["children"] = json!([1, 3]);
            root["nodes"]
                .as_array_mut()
                .unwrap()
                .push(json!({"children":[2]}));
            root["animations"][0]["channels"][1]["target"]["node"] = json!(3);
        });
        let mut scene = decode_scene(&data, Some(2)).unwrap();
        for (frame, offset) in [(5, 0.25), (6, -0.25)] {
            scene.seek(frame).unwrap();
            let sub = scene.exposure_at(offset).unwrap();
            assert_eq!(sub.camera, scene.camera);
            assert_ne!(
                sub.objects[0].transform.position,
                scene.objects[0].transform.position
            );
        }
    }
    #[test]
    fn parent_cubic_step_and_nonzero_start_preserve_timing() {
        let data = hierarchy(|_, _| {});
        let scene = decode_scene(&data, Some(2)).unwrap();
        assert_eq!(scene.end, 6);
        assert_eq!(scene.objects.len(), 2);
        for o in &scene.objects {
            assert_eq!(o.transform.position, Vec3::Y);
            assert_eq!(o.at(2).position, Vec3::Y);
            assert_eq!(o.at(4).position, Vec3::new(3., 1., 0.));
            assert_eq!(o.at(5).scale, Vec3::ONE);
            assert_eq!(o.at(6).scale, Vec3::splat(2.));
            assert_eq!(o.at(6).position, Vec3::new(4., 1., 0.));
        }
        assert!(
            scene
                .camera_at(4)
                .eye()
                .abs_diff_eq(Vec3::new(3., 0., 5.), 1e-5)
        );
        let off_grid = decode_scene(&data, Some(3)).unwrap();
        assert_eq!(off_grid.end, 9);
        assert_eq!(off_grid.objects[0].at(9).scale, Vec3::splat(2.));
    }

    #[test]
    fn slerp_preserves_short_arc_and_wrap_continuity_under_parent() {
        let bytes = hierarchy(|root, buffer| {
            let rotation = buffer.animation_data(
                "VEC4",
                [170.0_f32, -170.]
                    .into_iter()
                    .map(|angle| Quat::from_rotation_z(angle.to_radians()).to_array()),
            );
            let clip = &mut root["animations"][0];
            clip["samplers"][0] = json!({"input":1,"output":rotation});
            clip["channels"][0]["target"]["path"] = json!("rotation");
        });
        let scene = decode_scene(&bytes, Some(2)).unwrap();
        let o = &scene.objects[0];
        for (frame, angle) in [(2, 170.), (4, 180.), (6, 190.)] {
            assert!((o.at(frame).rotation.z - angle).abs() < 1e-4);
        }
        assert!(o.at(4).position.abs_diff_eq(-Vec3::Y, 1e-5));
    }

    #[test]
    fn camera_only_clip_normalizes_cubic_quaternions_and_rejects_zero_samples() {
        let make = |end: Quat| {
            hierarchy(|root, buffer| {
                root["nodes"][0]["children"] = json!([2]);
                let z = [0.; 4];
                let rotation = buffer.animation_data(
                    "VEC4",
                    [z, Quat::IDENTITY.to_array(), z, z, end.to_array(), z].into_iter(),
                );
                let clip = &mut root["animations"][0];
                clip["samplers"][0]["output"] = json!(rotation);
                clip["channels"] = json!([{"sampler":0,"target":{"node":0,"path":"rotation"}}]);
            })
        };
        let bytes = make(Quat::from_rotation_y(std::f32::consts::FRAC_PI_2));
        let scene = decode_scene(&bytes, Some(2)).unwrap();
        assert!(scene.objects.is_empty());
        assert_eq!(scene.camera_keys.len(), 6);
        let mid = scene.camera_at(4);
        assert!((mid.yaw - std::f32::consts::FRAC_PI_4).abs() < 1e-5);
        assert!(
            mid.eye()
                .abs_diff_eq(Vec3::new(1., 0., 1.).normalize() * 5., 1e-5)
        );
        assert!(decode(&bytes).is_err());
        assert!(decode_scene(&make(-Quat::IDENTITY), Some(2)).is_err());
    }

    #[test]
    fn static_camera_and_mirrored_ancestor_preserve_world_space() {
        let bytes = hierarchy(|root, _| {
            root["scenes"][0]["nodes"] = json!([0, 2]);
            root["nodes"][0]["children"] = json!([1]);
            root["nodes"][0]["scale"] = json!([-1, 1, 1]);
        });
        let imported = decode_scene(&bytes, Some(2)).unwrap();
        assert!(imported.camera_keys.is_empty());
        assert!(imported.camera.eye().abs_diff_eq(Vec3::Z * 5., 1e-5));
        let o = &imported.objects[0];
        assert_eq!(o.mesh.triangles[0], [0, 2, 1]);
        assert_eq!(
            o.at(6).matrix().transform_point3(o.mesh.positions[1]),
            Vec3::new(2., 1., 0.)
        );
    }

    #[test]
    fn rejects_malformed_animation_channels_and_unbounded_timelines() {
        for (pointer, value) in [
            ("/animations/0/channels/0/target/node", json!(99)),
            ("/animations/0/channels/0/target/path", json!("bad")),
            ("/animations/0/channels/0/target/path", json!("rotation")),
            ("/animations/0/channels/0/target/path", json!("weights")),
            (
                "/animations/0/channels/1/target",
                json!({"node":0,"path":"translation"}),
            ),
            ("/animations/0/samplers/0/output", json!(99)),
            ("/animations/0/samplers/0/interpolation", json!("LINEAR")),
            ("/animations/0/samplers/0/interpolation", json!("BAD")),
            ("/cameras/0/type", json!("orthographic")),
        ] {
            let bytes = hierarchy(|root, _| *root.pointer_mut(pointer).unwrap() = value);
            assert!(decode_scene(&bytes, Some(24)).is_err(), "{pointer}");
        }
        for (accessor, value) in [
            (1, f32::NAN),
            (1, -1.),
            (1, 2.5),
            (2, f32::INFINITY),
            (3, 0.),
        ] {
            let bytes = hierarchy(|_, b| {
                let i = b.views[accessor]["byteOffset"].as_u64().unwrap() as usize;
                b.bytes[i..i + 4].copy_from_slice(&value.to_le_bytes());
            });
            assert!(decode_scene(&bytes, Some(24)).is_err());
        }
        for (field, value) in [
            ("count", json!(u64::MAX)),
            ("byteOffset", json!(u64::MAX)),
            ("componentType", json!(5123)),
            ("type", json!("MAT4")),
        ] {
            let bytes = hierarchy(|_, b| b.accessors[1][field] = value);
            assert!(decode_scene(&bytes, Some(24)).is_err(), "{field}");
        }
        let bytes = hierarchy(|root, _| {
            root["images"] = json!([{"uri":"outside.png"}]);
        });
        assert!(decode_scene(&bytes, Some(24)).is_err());
        let bytes = hierarchy(|root, _| {
            root["skins"] = json!([{"joints":[0]}]);
            root["nodes"][1]["skin"] = json!(0);
        });
        assert!(
            decode_scene(&bytes, Some(24))
                .unwrap_err()
                .contains("skinned mesh requires inverse bind matrices")
        );
        let bytes = hierarchy(|root, _| {
            root["meshes"][0]["primitives"] =
                json!(vec![json!({"attributes":{"POSITION":0}}); 1700]);
        });
        assert!(
            decode_scene(&bytes, Some(240))
                .unwrap_err()
                .contains("node-frame")
        );
        let bytes = hierarchy(|_, b| {
            let i = b.views[1]["byteOffset"].as_u64().unwrap() as usize + 4;
            b.bytes[i..i + 4].copy_from_slice(&f32::MAX.to_le_bytes());
        });
        assert!(
            decode_scene(&bytes, Some(24))
                .unwrap_err()
                .contains("100,000")
        );
    }

    #[test]
    fn shared_png_roundtrips_with_untextured_geometry_after_it() {
        let mut scene = Scene::empty();
        let mut plane = Object::new("Texture plane", Mesh::plane(), false);
        plane.texture = Some(Arc::new(Texture {
            finish: None,
            width: 2,
            height: 2,
            rgba: vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 127, 255, 255, 255, 0,
            ],
            uv: vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y],
        }));
        let mut copy = plane.clone();
        copy.transform.position = Vec3::X * 3.;
        scene.objects = vec![plane, copy, Object::new("Plain", Mesh::cube(), true)];
        let mut output = Vec::new();
        write(&scene, &mut output).unwrap();
        let glb = gltf::Gltf::from_slice(&output).unwrap();
        assert_eq!(glb.animations().len(), 0);
        assert_eq!(glb.cameras().len(), 0);
        assert_eq!(glb.images().len(), 1);
        assert_eq!(glb.textures().len(), 1);
        for view in glb.views() {
            assert_eq!(view.offset() % 4, 0);
        }
        let objects = decode(&output).unwrap();
        assert_eq!(objects[0].texture, scene.objects[0].texture);
        assert!(Arc::ptr_eq(
            objects[0].texture.as_ref().unwrap(),
            objects[1].texture.as_ref().unwrap()
        ));
        assert!(objects[2].texture.is_none());
        assert_eq!(objects[2].mesh, scene.objects[2].mesh);
    }

    #[test]
    fn alpha_modes_and_shared_images_survive_glb_transfer() {
        use gltf::material::AlphaMode;
        let mut scene = Scene::empty();
        let mut plane = Object::new("Window", Mesh::plane(), false);
        plane.texture = Some(Arc::new(Texture {
            finish: None,
            width: 1,
            height: 1,
            rgba: vec![42, 76, 92, 80],
            uv: vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y],
        }));
        scene.objects.push(plane.clone());
        plane.material.opacity = 0.6;
        scene.objects.push(plane.clone());
        plane.material.use_texture_alpha = true;
        scene.objects.push(plane.clone());
        plane.material.alpha_cutoff = Some(0.18);
        scene.objects.push(plane);
        let mut bytes = vec![];
        write(&scene, &mut bytes).unwrap();
        let glb = gltf::Gltf::from_slice(&bytes).unwrap();
        assert_eq!(glb.images().len(), 2);
        assert_eq!(
            glb.materials().map(|m| m.alpha_mode()).collect::<Vec<_>>(),
            [
                AlphaMode::Opaque,
                AlphaMode::Blend,
                AlphaMode::Blend,
                AlphaMode::Mask
            ]
        );
        let objects = decode(&bytes).unwrap();
        for (i, o) in objects.iter().enumerate() {
            assert_eq!(o.material.opacity, scene.objects[i].material.opacity);
            assert_eq!(
                o.material.alpha_cutoff,
                scene.objects[i].material.alpha_cutoff
            );
            assert_eq!(o.material.use_texture_alpha, i > 0);
            assert_eq!(
                o.texture.as_ref().unwrap().rgba[3],
                if i == 1 { 255 } else { 80 }
            );
        }
        assert_eq!(scene.objects[1].texture.as_ref().unwrap().rgba[3], 80);
    }

    // A separate GLB layout uses normalized bytes with padding between UVs.
    fn textured_triangle(image: &[u8], mime: &str, edit: impl FnOnce(&mut Value)) -> Vec<u8> {
        let triangle = triangle(|_| {});
        let mut glb = Glb::from_slice(&triangle).unwrap();
        let mut root: Value = serde_json::from_slice(&glb.json).unwrap();
        let bin = glb.bin.as_mut().unwrap().to_mut();
        bin.extend([0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0]);
        bin.extend_from_slice(image);
        root["buffers"][0]["byteLength"] = json!(bin.len());
        root["bufferViews"].as_array_mut().unwrap().extend([
            json!({"buffer":0,"byteOffset":48,"byteLength":12,"byteStride":4}),
            json!({"buffer":0,"byteOffset":60,"byteLength":image.len()}),
        ]);
        root["accessors"].as_array_mut().unwrap().push(
            json!({"bufferView":1,"type":"VEC2","count":3,"normalized":true,"componentType":5121}),
        );
        root["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_0"] = json!(1);
        root["meshes"][0]["primitives"][0]["material"] = json!(0);
        root["materials"] =
            json!([{"pbrMetallicRoughness":{"baseColorTexture":{"index":0,"texCoord":0}}}]);
        root["textures"] = json!([{"source":0}]);
        root["images"] = json!([{"bufferView":2,"mimeType":mime}]);
        edit(&mut root);
        glb.json = serde_json::to_vec(&root).unwrap().into();
        glb.to_vec().unwrap()
    }

    #[test]
    fn finish_only_keeps_linear_channels_and_real_uvs() {
        let pixels = [7, 192, 16, 0, 38, 5, 255, 99];
        let mut png = vec![];
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&pixels, 2, 1, image::ExtendedColorType::Rgba8)
            .unwrap();
        let bytes = textured_triangle(&png, "image/png", |root| {
            root["materials"][0]["pbrMetallicRoughness"] = json!({
                "metallicRoughnessTexture":{"index":0},
                "roughnessFactor":0.25, "metallicFactor":0.8,
                "baseColorFactor":[0.1, 0.2, 0.3, 1.0]
            });
        });
        let scene = decode_scene(&bytes, None).unwrap();
        let object = &scene.objects[0];
        let texture = object.texture.as_ref().unwrap();
        assert_eq!(texture.uv, [Vec2::ZERO, Vec2::X, Vec2::Y]);
        assert_eq!((texture.width, texture.height), (1, 1));
        assert_eq!(texture.rgba, [255; 4]);
        let map = texture.finish.as_ref().unwrap();
        assert_eq!((map.width, map.height), (2, 1));
        assert_eq!(map.rgba, pixels);
        assert_eq!(object.material.color, Vec3::new(0.1, 0.2, 0.3));
        assert_eq!(object.material.roughness, 0.25);
        assert_eq!(object.material.metallic, 0.8);
        let mut output = vec![];
        write(&scene, &mut output).unwrap();
        let imported = decode(&output).unwrap();
        assert_eq!(imported[0].texture, object.texture);
        assert_eq!(imported[0].material, object.material);

        let mut variants = scene.clone();
        variants.objects = vec![object.clone(); 4];
        variants.objects[1].material.opacity = 0.5;
        variants.objects[2].material.alpha_cutoff = Some(0.3);
        variants.objects[3].material.use_texture_alpha = true;
        let mut output = vec![];
        write(&variants, &mut output).unwrap();
        let reloaded = decode(&output).unwrap();
        assert_eq!(reloaded.len(), 4);
        for (a, b) in variants.objects.iter().zip(&reloaded) {
            assert_eq!(a.material, b.material);
            assert_eq!(a.texture, b.texture);
        }
    }

    #[test]
    fn finish_is_shared_across_alpha_modes_and_independent_of_base_color() {
        let mut scene = Scene::empty();
        let mut plane = Object::new("Coated", Mesh::plane(), false);
        plane.texture = Some(Arc::new(Texture {
            width: 1,
            height: 1,
            rgba: vec![70, 48, 185, 50],
            uv: vec![Vec2::ZERO, Vec2::X, Vec2::ONE, Vec2::Y],
            finish: Some(Arc::new(FinishMap {
                width: 1,
                height: 2,
                rgba: vec![0, 24, 68, 9, 99, 179, 8, 39],
            })),
        }));
        scene.objects.push(plane.clone());
        plane.material.opacity = 0.7;
        scene.objects.push(plane);
        let mut bytes = vec![];
        write(&scene, &mut bytes).unwrap();
        let asset = gltf::Gltf::from_slice(&bytes).unwrap();
        assert_eq!(asset.images().len(), 3);
        for material in asset.materials() {
            let info = material
                .pbr_metallic_roughness()
                .metallic_roughness_texture()
                .unwrap();
            assert_eq!(info.tex_coord(), 0);
            let gltf::image::Source::View { view, .. } = info.texture().source().source() else {
                panic!("Expected an embedded finish map");
            };
            let bin = asset.blob.as_deref().unwrap();
            let png = &bin[view.offset()..][..view.length()];
            let map = scene.objects[0]
                .texture
                .as_ref()
                .unwrap()
                .finish
                .as_ref()
                .unwrap();
            assert_eq!(
                image::load_from_memory(png).unwrap().into_rgba8().as_raw(),
                &map.rgba
            );
        }
        let objects = decode(&bytes).unwrap();
        let first = objects[0].texture.as_ref().unwrap();
        let second = objects[1].texture.as_ref().unwrap();
        assert_eq!(first.rgba[3], 50);
        assert_eq!(second.rgba[3], 255);
        assert!(Arc::ptr_eq(
            first.finish.as_ref().unwrap(),
            second.finish.as_ref().unwrap()
        ));
    }

    #[test]
    fn shared_color_and_uv_do_not_override_primitive_finish() {
        let mut png = vec![];
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&[12, 67, 31, 0], 1, 1, image::ExtendedColorType::Rgba8)
            .unwrap();
        let bytes = textured_triangle(&png, "image/png", |root| {
            let mut coated = root["materials"][0].clone();
            coated["pbrMetallicRoughness"]["metallicRoughnessTexture"] = json!({"index":0});
            root["materials"].as_array_mut().unwrap().push(coated);
            let primitives = root["meshes"][0]["primitives"].as_array_mut().unwrap();
            let mut copy = primitives[0].clone();
            copy["material"] = json!(1);
            primitives.extend([copy.clone(), copy]);
        });
        let objects = decode(&bytes).unwrap();
        assert!(objects[0].texture.as_ref().unwrap().finish.is_none());
        let coated = objects[1].texture.as_ref().unwrap();
        assert_eq!(coated.finish.as_ref().unwrap().rgba, coated.rgba);
        assert!(Arc::ptr_eq(coated, objects[2].texture.as_ref().unwrap()));
    }

    #[test]
    fn malformed_or_over_budget_finish_fails_even_with_valid_color() {
        let mut png = vec![];
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&[70, 225, 25, 200], 1, 1, image::ExtendedColorType::Rgba8)
            .unwrap();
        let fixture = |edit: fn(&mut Value)| {
            textured_triangle(&png, "image/png", |root| {
                root["textures"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"source":1}));
                root["images"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"bufferView":2,"mimeType":"image/png"}));
                root["materials"][0]["pbrMetallicRoughness"]["metallicRoughnessTexture"] =
                    json!({"index":1});
                edit(root);
            })
        };
        assert!(decode(&fixture(|r| r["textures"][1]["source"] = json!(2))).is_err());
        assert!(decode(&fixture(|r| r["images"][1] = json!({"uri":"outside.png"}))).is_err());
        assert!(decode(&fixture(|r| r["images"][1]["bufferView"] = json!(1))).is_err());
        assert!(
            decode(&fixture(|r| {
                r["meshes"][0]["primitives"][0]["attributes"] = json!({"POSITION":0});
                r["materials"][0]["pbrMetallicRoughness"] = json!({
                    "metallicRoughnessTexture":{"index":1}
                });
            }))
            .is_err()
        );
        assert!(
            decode(&fixture(|r| {
                r["materials"][0]["pbrMetallicRoughness"]["metallicRoughnessTexture"]["texCoord"] =
                    json!(1);
            }))
            .is_err()
        );
        let asset = gltf::Gltf::from_slice(&fixture(|_| {})).unwrap();
        let prim = asset.meshes().next().unwrap().primitives().next().unwrap();
        let bin = asset.blob.as_deref().unwrap();
        let mut pool = TexturePool {
            decoded: MAX_TEXTURE_BYTES - 7,
            ..Default::default()
        };
        assert!(
            pool.read(&asset, &prim, bin, 3)
                .unwrap_err()
                .contains("128 MiB")
        );
        let mut pool = TexturePool {
            encoded: MAX_FILE - png.len(),
            ..Default::default()
        };
        assert!(
            pool.read(&asset, &prim, bin, 3)
                .unwrap_err()
                .contains("encoded")
        );
    }

    #[test]
    fn jpeg_with_normalized_uvs_and_texture_budget() {
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100)
            .encode(&[160, 80, 40], 1, 1, image::ExtendedColorType::Rgb8)
            .unwrap();
        let bytes = textured_triangle(&jpeg, "image/jpeg", |_| {});
        let objects = decode(&bytes).unwrap();
        let tex = objects[0].texture.as_ref().unwrap();
        assert_eq!(tex.uv, [Vec2::ZERO, Vec2::X, Vec2::Y]);
        assert_eq!((tex.width, tex.height, tex.rgba[3]), (1, 1, 255));
        assert!(tex.rgba[0].abs_diff(160) < 4);
        let asset = gltf::Gltf::from_slice(&bytes).unwrap();
        let prim = asset.meshes().next().unwrap().primitives().next().unwrap();
        let mut pool = TexturePool {
            decoded: MAX_TEXTURE_BYTES - 3,
            ..Default::default()
        };
        let err = pool
            .read(&asset, &prim, asset.blob.as_deref().unwrap(), 3)
            .unwrap_err();
        assert!(err.contains("128 MiB"));
    }

    #[test]
    fn rejects_unsupported_and_oversized_images() {
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&vec![0; 4097 * 4], 4097, 1, image::ExtendedColorType::Rgba8)
            .unwrap();
        assert!(decode(&textured_triangle(&png, "image/png", |_| {})).is_err());
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&[255; 4], 1, 1, image::ExtendedColorType::Rgba8)
            .unwrap();
        decode(&textured_triangle(&png, "image/png", |_| {})).unwrap();
        for (pointer, value) in [
            ("/images/0", json!({"uri":"outside.png"})),
            ("/images/0", json!({"bufferView":2})),
            ("/images/0/mimeType", json!("image/webp")),
            ("/bufferViews/2/byteOffset", json!(u64::MAX)),
            (
                "/materials/0/pbrMetallicRoughness/baseColorTexture/texCoord",
                json!(1),
            ),
            ("/accessors/1/normalized", json!(false)),
            ("/accessors/1/count", json!(2)),
        ] {
            let data = textured_triangle(&png, "image/png", |root| {
                *root
                    .pointer_mut(pointer)
                    .unwrap_or_else(|| panic!("Missing fixture field {pointer}")) = value
            });
            assert!(decode(&data).is_err(), "{pointer}");
        }
    }

    #[test]
    fn roundtrip_preserves_geometry_transform_material_and_visibility() {
        let mut scene = Scene::default();
        scene.objects[0].name = "Céramique".into();
        scene.objects[0].transform.rotation = Vec3::new(15., 28., -45.);
        scene.objects[0].transform.scale = Vec3::new(1.5, 0.8, 2.5);
        scene.objects[0].material.emission = 3.5;
        scene.objects[1].visible = false;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.glb");
        let mut file = File::create(&path).unwrap();
        write(&scene, &mut file).unwrap();
        drop(file);
        let objects = load(&path).unwrap();
        assert_eq!(objects.len(), scene.objects.len() - 1);
        for (a, b) in objects
            .iter()
            .zip(scene.objects.iter().filter(|o| o.visible))
        {
            assert_eq!(a.name, b.name);
            assert_eq!(a.mesh, b.mesh);
            assert_eq!(a.smooth, b.smooth);
            assert_eq!(a.material, b.material);
            assert!(a.matrix().abs_diff_eq(b.matrix(), 1e-5));
        }
    }

    fn triangle(edit: impl FnOnce(&mut Value)) -> Vec<u8> {
        let mut json = json!({
            "asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],
            "nodes":[{"translation":[0,1,0],"scale":[-1,1,1],"children":[1]},
                     {"mesh":0,"translation":[2,0,0]}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],
            "accessors":[{"type":"VEC3","componentType":5126,"count":3,
                "bufferView":0,"min":[0,0,0],"max":[1,1,0]}],
            "bufferViews":[{"buffer":0,"byteLength":48,"byteStride":16}],
            "buffers":[{"byteLength":48}]
        });
        edit(&mut json);
        let data: Vec<_> = [0.0f32, 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0.]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect();
        Glb {
            header: gltf::binary::Header {
                magic: *b"glTF",
                version: 2,
                length: 0,
            },
            json: serde_json::to_vec(&json).unwrap().into(),
            bin: Some(data.into()),
        }
        .to_vec()
        .unwrap()
    }

    #[test]
    fn unindexed_interleaved_mesh_under_mirrored_parent() {
        let objects = decode(&triangle(|_| {})).unwrap();
        let o = &objects[0];
        assert_eq!(o.transform.position, Vec3::new(-2., 1., 0.));
        assert_eq!(o.mesh.positions[1], -Vec3::X);
        assert_eq!(o.mesh.triangles[0], [0, 2, 1]);
        assert_eq!(o.mesh.normals()[0], Vec3::Z);
        assert!(!o.smooth);
    }

    #[test]
    fn vertex_color_formats_and_bounds() {
        let base = triangle(|_| {});
        let make = |mode: &str, kind: &str, ty: u32, normalized: bool, count: usize, row: &[u8]| {
            let mut glb = Glb::from_slice(&base).unwrap();
            let mut root: Value = serde_json::from_slice(&glb.json).unwrap();
            let bytes = glb.bin.as_mut().unwrap().to_mut();
            let offset = bytes.len();
            bytes.extend(row.repeat(3));
            root["buffers"][0]["byteLength"] = json!(bytes.len());
            root["bufferViews"].as_array_mut().unwrap().push(json!({
                "buffer":0,"byteOffset":offset,"byteLength":row.len()*3,"byteStride":row.len()
            }));
            root["accessors"].as_array_mut().unwrap().push(json!({
                "bufferView":1,"componentType":ty,"type":kind,"normalized":normalized,"count":count
            }));
            let prim = &mut root["meshes"][0]["primitives"][0];
            prim["attributes"]["COLOR_0"] = json!(1);
            prim["material"] = json!(0);
            root["materials"] = json!([{"alphaMode":mode}]);
            glb.json = serde_json::to_vec(&root).unwrap().into();
            glb.to_vec().unwrap()
        };
        let rgba = [255, 128, 0, 64];
        for (mode, kind, alpha) in [
            ("OPAQUE", "VEC4", 1.),
            ("BLEND", "VEC3", 1.),
            ("BLEND", "VEC4", 64. / 255.),
            ("MASK", "VEC4", 64. / 255.),
        ] {
            let objects = decode(&make(mode, kind, 5121, true, 3, &rgba)).unwrap();
            let colors = objects[0].vertex_colors.as_ref().unwrap();
            assert_eq!(colors.len(), 3);
            assert!(
                colors
                    .iter()
                    .all(|v| v.abs_diff_eq(Vec4::new(1., 128. / 255., 0., alpha), 1e-6))
            );
            assert_eq!(objects[0].blended(), alpha < 1.);
        }
        let u16 = [0, 0, 255, 255, 0, 128, 255, 255];
        let objects = decode(&make("BLEND", "VEC4", 5123, true, 3, &u16)).unwrap();
        assert!(
            objects[0].vertex_colors.as_ref().unwrap()[1]
                .abs_diff_eq(Vec4::new(0., 1., 32768. / 65535., 1.), 1e-6)
        );
        for bad in [
            make("MASK", "VEC4", 5121, false, 3, &rgba),
            make("MASK", "VEC4", 5121, true, 2, &rgba),
            make("BLEND", "VEC2", 5121, true, 3, &rgba),
            make("BLEND", "VEC4", 5123, true, 3, &rgba),
            make("BLEND", "VEC4", 5126, false, 3, &[255; 16]),
        ] {
            assert!(decode(&bad).is_err());
        }
    }

    #[test]
    fn distinct_vertex_colors_survive_shared_mesh_transfer() {
        let mut scene = Scene::empty();
        let mut object = Object::new("Cards", Mesh::plane(), false);
        for alpha in [1., 0.32, 0.15] {
            object.vertex_colors = Some(Arc::new(vec![
                Vec4::ONE,
                Vec4::new(0.123456, 0.5, 0.7, alpha),
                Vec3::X.extend(1.),
                Vec3::Y.extend(1.),
            ]));
            scene.objects.push(object.clone());
        }
        scene.objects[2].material.opacity = 0.6;
        scene.objects[2].material.alpha_cutoff = Some(0.2);
        let mut bytes = vec![];
        write(&scene, &mut bytes).unwrap();
        let glb = gltf::Gltf::from_slice(&bytes).unwrap();
        use gltf::material::AlphaMode;
        assert_eq!(
            glb.materials().map(|m| m.alpha_mode()).collect::<Vec<_>>(),
            [AlphaMode::Opaque, AlphaMode::Blend, AlphaMode::Mask]
        );
        let read = decode(&bytes).unwrap();
        assert_eq!(read.len(), scene.objects.len());
        for (a, b) in read.iter().zip(&scene.objects) {
            assert_eq!(a.vertex_colors, b.vertex_colors);
            assert_eq!(a.material, b.material);
        }
    }

    #[test]
    fn strip_and_fan_winding() {
        assert_eq!(
            triangulate(Mode::TriangleStrip, &[0, 1, 2, 3, 3, 4, 4, 5, 6]),
            [[0, 1, 2], [1, 3, 2], [4, 5, 6]]
        );
        assert_eq!(
            triangulate(Mode::TriangleFan, &[0, 1, 2, 3, 4]),
            [[0, 1, 2], [0, 2, 3], [0, 3, 4]]
        );
    }

    #[test]
    fn invalid_buffers_transforms_and_graphs_are_rejected() {
        for (pointer, value) in [
            ("/accessors/0/count", json!(0)),
            ("/accessors/0/count", json!(u64::MAX)),
            ("/bufferViews/0/byteStride", json!(8)),
            ("/bufferViews/0/byteLength", json!(43)),
            ("/nodes/0/scale", json!([1, 0, 1])),
            ("/nodes/0/children", json!([0])),
            ("/meshes/0/primitives/0/attributes/POSITION", json!(7)),
        ] {
            let data = triangle(|json| *json.pointer_mut(pointer).unwrap() = value);
            assert!(decode(&data).is_err(), "{pointer}");
        }
        assert!(
            decode(&triangle(
                |json| json["buffers"][0]["uri"] = json!("external.bin")
            ))
            .is_err()
        );
        let data = triangle(|_| {});
        assert!(decode(&data[..data.len() - 1]).is_err());
        assert!(decode(&[]).is_err());
    }
}
