//! Object assembly keeps the active local coordinate system. Loose parts
//! share no vertices. A face separation duplicates the cut boundary.
use super::*;
use crate::{
    mesh::{MAX_TRIANGLES, MAX_VERTICES},
    scene::Texture,
    topology::{self, Part},
};
use glam::Vec4;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeshOperation {
    Join,
    JoinActiveSurface,
    SelectedFaces,
    LooseParts,
}

fn editable(o: &Object) -> Result<(), String> {
    if !o.visible {
        return Err("Choose a visible mesh".into());
    }
    if o.sweep.is_some() {
        return Err("Choose Object → Convert sweep to mesh before joining or separating".into());
    }
    if o.base.is_some() || o.lettering.is_some() || !o.body.is_disabled() {
        return Err(format!(
            "{} needs an editable mesh. Apply modifiers, bake deformation, convert text or disable physics first.",
            o.name
        ));
    }
    Ok(())
}

fn same_track(a: &Object, b: &Object) -> bool {
    if a.keys.is_empty() && b.keys.is_empty() {
        return true;
    }
    a.transform == b.transform
        && a.interpolation == b.interpolation
        && *a.keys == *b.keys
        && a.keys.keys().all(|&k| {
            a.timing.curve(k) == b.timing.curve(k)
                && a.shutter_cuts.contains(k) == b.shutter_cuts.contains(k)
        })
}

fn same_image(a: &Object, b: &Object) -> bool {
    match (&a.texture, &b.texture) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            Arc::ptr_eq(a, b)
                || (a.width == b.width
                    && a.height == b.height
                    && a.rgba == b.rgba
                    && a.finish == b.finish)
        }
        _ => false,
    }
}

fn join(s: &State, active: usize, use_active: bool) -> Result<(State, String), String> {
    let indices = s.selection();
    if indices.len() < 2 {
        return Err("Shift-select at least two visible meshes to join".into());
    }
    let objects = &s.scene.objects;
    let target = &objects[active];
    let mut colors = false;
    let mut tint = false;
    let mut masks = false;
    let mut vertices = 0;
    let mut triangles = 0;
    let blended = target.blended();
    for &id in &indices {
        let o = &objects[id];
        editable(o)?;
        if !same_track(o, target) {
            return Err("Meshes with different motion tracks cannot share one transform".into());
        }
        if !same_image(o, target) {
            return Err("Join needs the same image map on every mesh or no maps".into());
        }
        vertices += o.mesh.positions.len();
        triangles += o.mesh.triangles.len();
        if vertices > MAX_VERTICES || triangles > MAX_TRIANGLES {
            return Err("Joined mesh would exceed the geometry limit".into());
        }
        colors |= o.vertex_colors.is_some();
        masks |= s.masks.weights(id, &o.mesh).is_some();
        if !use_active {
            let mut surface = o.material;
            let different_color = surface.color != target.material.color;
            tint |= different_color;
            surface.color = target.material.color;
            if surface != target.material
                || o.smooth != target.smooth
                || o.cast_shadow != target.cast_shadow
                || o.blended() != blended
                || surface.glass.is_some()
                || (different_color && surface.emission > 0.)
                || (surface.pattern != 0 && o.transform != target.transform)
            {
                return Err("Surfaces differ. To use one material and shading mode, choose Edit → Join using active surface.".into());
            }
        }
    }
    let mut mesh = Mesh {
        positions: Vec::with_capacity(vertices),
        triangles: Vec::with_capacity(triangles),
    };
    let mut rgba = (colors || tint).then(|| Vec::with_capacity(vertices));
    let mut uv = Vec::new();
    let mut weights = Vec::new();
    let inverse = target.matrix().as_dmat4().inverse();
    for &i in &indices {
        let o = &objects[i];
        let base = mesh.positions.len() as u32;
        let positions = &o.mesh.positions;
        if o.transform == target.transform {
            mesh.positions.extend_from_slice(positions);
        } else {
            // Unequal scales and rotations can produce shear in this basis.
            // Apply the matrix directly, keeping translation in f64.
            let relative = inverse * o.matrix().as_dmat4();
            mesh.positions.extend(
                positions
                    .iter()
                    .map(|p| relative.transform_point3(p.as_dvec3()).as_vec3()),
            );
        }
        mesh.triangles
            .extend(o.mesh.triangles.iter().map(|tri| tri.map(|j| j + base)));
        if let Some(out) = &mut rgba {
            let color = if tint {
                o.material.color.extend(1.)
            } else {
                Vec4::ONE
            };
            if let Some(values) = &o.vertex_colors {
                out.extend(values.iter().map(|v| *v * color));
            } else {
                out.resize(mesh.positions.len(), color);
            }
        }
        if let Some(map) = &o.texture {
            uv.extend_from_slice(&map.uv);
        }
        if masks {
            if let Some(values) = s.masks.weights(i, &o.mesh) {
                weights.extend_from_slice(values);
            } else {
                weights.resize(mesh.positions.len(), 0);
            }
        }
    }
    mesh.validate()?;
    let mut joined = target.clone();
    joined.mesh = Arc::new(mesh);
    if tint {
        joined.material.color = Vec3::ONE;
    }
    joined.vertex_colors = rgba.map(Arc::new);
    joined.texture = target.texture.as_ref().map(|map| {
        Arc::new(Texture {
            finish: map.finish.clone(),
            width: map.width,
            height: map.height,
            rgba: map.rgba.clone(),
            uv,
        })
    });
    let removed: Vec<_> = indices.iter().copied().filter(|&i| i != active).collect();
    let new_id = active - removed.partition_point(|&i| i < active);
    let mut next = s.clone();
    let mut i = 0;
    let mut remove = removed.iter().copied().peekable();
    next.scene.objects.retain(|_| {
        let keep = remove.next_if_eq(&i).is_none();
        i += 1;
        keep
    });
    next.masks.remove_many(&removed);
    if masks {
        next.masks.replace_weights(new_id, &joined.mesh, weights);
    }
    next.scene.objects[new_id] = joined;
    next.select(Some(new_id));
    let note = if tint {
        " · base colors stored as vertex paint"
    } else {
        ""
    };
    Ok((
        next,
        format!(
            "Joined {} meshes · {vertices} vertices{note}",
            indices.len()
        ),
    ))
}

fn separate(s: &State, active: usize, selected: bool) -> Result<(State, String), String> {
    let original = &s.scene.objects[active];
    let first = s.scene.objects.len();
    let parts = topology::partition(
        &original.mesh,
        selected.then_some(&s.components),
        10_001usize.saturating_sub(first),
    )?;
    let count = parts.len();
    if let Some(tex) = &original.texture
        && tex.image_bytes().saturating_mul(count) > 128 * 1024 * 1024
    {
        return Err(
            "Copies of the image map would exceed 128 MiB. Reduce its resolution first.".into(),
        );
    }
    let prefix: String = original.name.chars().take(80).collect();
    let names: HashSet<_> = s.scene.objects.iter().map(|o| o.name.as_str()).collect();
    let mut serial = 1;
    let mut next = s.clone();
    let weights = s.masks.weights(active, &original.mesh);
    let mut template = original.clone();
    template.name.clear();
    for (index, Part { mesh, source }) in parts.into_iter().enumerate() {
        let mut o = template.clone();
        o.mesh = Arc::new(mesh);
        o.vertex_colors = original
            .vertex_colors
            .as_ref()
            .map(|colors| Arc::new(source.iter().map(|&i| colors[i]).collect()));
        o.texture = original.texture.as_ref().map(|map| {
            Arc::new(Texture {
                finish: map.finish.clone(),
                width: map.width,
                height: map.height,
                rgba: map.rgba.clone(),
                uv: source.iter().map(|&i| map.uv[i]).collect(),
            })
        });
        let id = if index == 0 {
            active
        } else {
            next.scene.objects.len()
        };
        if let Some(mask) = weights {
            next.masks
                .replace_weights(id, &o.mesh, source.iter().map(|&i| mask[i]).collect());
        }
        if index == 0 {
            o.name.clone_from(&original.name);
            next.scene.objects[active] = o;
        } else {
            loop {
                o.name = format!("{prefix}.{serial:03}");
                serial += 1;
                if !names.contains(o.name.as_str()) {
                    break;
                }
            }
            next.scene.objects.push(o);
        }
    }
    if selected {
        next.select(Some(first));
    } else {
        next.select(Some(active));
        next.select_visible(std::iter::once(active).chain(first..next.scene.objects.len()));
    }
    Ok((
        next,
        format!("Separated into {count} objects · original origin retained"),
    ))
}

impl Editor {
    pub fn assemble_mesh(&mut self, operation: MeshOperation) -> Result<(), String> {
        use MeshOperation::*;
        let s = &self.state;
        let active = s.selected.ok_or("Select a mesh first")?;
        editable(s.active().ok_or("Select a mesh first")?)?;
        let (mut next, status) = match (operation, self.mode) {
            (Join | JoinActiveSurface, Mode::Object) => {
                join(s, active, operation == JoinActiveSurface)?
            }
            (SelectedFaces, Mode::Edit) => separate(s, active, true)?,
            (LooseParts, Mode::Edit | Mode::Object) => separate(s, active, false)?,
            _ => return Err("Join in Object mode or separate faces in Edit mode".into()),
        };
        // Edit mode has a single target. Stay in it so undo restores
        // component shortcuts along with the original face selection.
        if self.mode == Mode::Edit {
            next.select(next.selected);
        }
        // Shared animation tracks are cheap to clone but repeat in a saved project.
        crate::files::check_project_size(&next.scene)?;
        next.scene.validate()?;
        let before = std::mem::replace(&mut self.state, next);
        self.record(before, false);
        self.status = status;
        Ok(())
    }
}
