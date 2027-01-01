//! Solid dielectric exchange. A positive thickness marks a volume boundary.
//! The native tracer uses intersections with the actual mesh, so exporters
//! should supply a closed mesh even though glTF does not enforce closure.
use super::{Material, Value, Vec3, json};
use crate::scene::Glass;

const TRANSMISSION: &str = "KHR_materials_transmission";
const IOR: &str = "KHR_materials_ior";
const VOLUME: &str = "KHR_materials_volume";
pub(super) const EXTENSIONS: [&str; 3] = [TRANSMISSION, IOR, VOLUME];

pub(super) fn read(source: &gltf::Material<'_>, color: &mut Vec3) -> Option<Glass> {
    let transmission = source.transmission()?;
    let volume = source.volume()?;
    // Preserve the existing PBR fallback for sheets, mixtures and spatially
    // varying transmission. None can be represented by one solid dielectric.
    if transmission.transmission_factor() != 1.
        || source.pbr_metallic_roughness().metallic_factor() != 0.
        || volume.thickness_factor() <= 0.
        || transmission.transmission_texture().is_some()
        || volume.thickness_texture().is_some()
    {
        return None;
    }
    let mut distance = volume.attenuation_distance();
    if distance == f32::INFINITY {
        // glTF omits the distance for a medium without absorption.
        distance = 1.;
    } else {
        // Native glass has a single tint. For third-party assets with a tinted
        // interface, match the combined color at the stated reference distance.
        *color *= Vec3::from(volume.attenuation_color());
    }
    Some(Glass {
        ior: source.ior().unwrap_or(1.5),
        distance,
    })
}

pub(super) fn write(material: &mut Value, m: Material, glass: Glass, extent: Vec3) {
    // Encode tint only in the volume. Coverage remains in the surface alpha.
    let pbr = &mut material["pbrMetallicRoughness"];
    pbr["baseColorFactor"] = json!(Vec3::ONE.extend(m.opacity));
    pbr["metallicFactor"] = json!(0.);
    let extensions = &mut material["extensions"];
    extensions[TRANSMISSION] = json!({"transmissionFactor":1.});
    extensions[IOR] = json!({"ior":glass.ior});
    // For raster viewers approximate thickness by the shortest local bounding
    // box span. Keep this separate from attenuation distance in world units.
    extensions[VOLUME] = json!({
        "thicknessFactor":extent.min_element().max(0.000001),
        "attenuationColor":m.color,
        "attenuationDistance":glass.distance
    });
}

#[cfg(test)]
mod tests {
    use super::super::{Mesh, Object, STRENGTH, Scene, decode, material, write};
    use super::*;

    #[test]
    fn solid_tint_coverage_and_emission_round_trip_together() {
        let mut scene = Scene::empty();
        let mut cube = Object::new("Glass", Mesh::cube(), false);
        cube.transform.scale = Vec3::splat(3.);
        cube.material = Material {
            glass: Some(Glass {
                ior: 1.63,
                distance: 0.25,
            }),
            color: Vec3::new(0.25, 0.5, 0.75),
            opacity: 0.65,
            emission: 3.5,
            metallic: 0.9,
            ..Default::default()
        };
        let mut masked = cube.clone();
        masked.material.alpha_cutoff = Some(0.3);
        masked.material.color = Vec3::ZERO;
        masked.material.emission = 0.35;
        let mut opaque = Object::new("Opaque", Mesh::cube(), false);
        opaque.material.metallic = 0.7;
        scene.objects = vec![cube, masked, opaque];
        let mut bytes = Vec::new();
        write(&scene, &mut bytes).unwrap();
        let doc = gltf::Gltf::from_slice(&bytes).unwrap();
        assert_eq!(doc.extensions_used().count(), 4);
        for name in [STRENGTH, TRANSMISSION, IOR, VOLUME] {
            assert!(doc.extensions_used().any(|ext| ext == name));
        }
        let first = doc.materials().next().unwrap();
        assert_eq!(
            first.pbr_metallic_roughness().base_color_factor(),
            [1., 1., 1., 0.65]
        );
        assert_eq!(first.transmission().unwrap().transmission_factor(), 1.);
        assert_eq!(first.volume().unwrap().thickness_factor(), 2.);
        assert_eq!(first.emissive_strength(), Some(3.5));
        assert!(doc.materials().last().unwrap().volume().is_none());
        let objects = decode(&bytes).unwrap();
        assert_eq!(objects.len(), 3);
        for (original, imported) in scene.objects.iter().zip(objects) {
            let mut expected = original.material;
            if expected.glass.is_some() {
                expected.metallic = 0.;
            }
            assert_eq!(imported.material, expected);
        }
    }

    #[test]
    fn external_volume_defaults_and_unsupported_mixtures() {
        let import = |factor: f32, thickness: f32, metallic: f32| {
            let root = json!({"asset":{"version":"2.0"},"materials":[{
                "pbrMetallicRoughness":{"metallicFactor":metallic},
                "extensions":{
                    (TRANSMISSION):{"transmissionFactor":factor},
                    (VOLUME):{"thicknessFactor":thickness,"attenuationColor":[0.2,0.3,0.8]}
                }
            }]});
            let doc = gltf::Document::from_json(serde_json::from_value(root).unwrap()).unwrap();
            material(doc.materials().next().unwrap())
        };
        let clear = import(1., 0.5, 0.);
        assert_eq!(clear.glass, Some(Glass::default()));
        assert_eq!(clear.color, Vec3::ONE);
        assert_eq!(clear.opacity, 1.);
        assert!(import(0.5, 0.5, 0.).glass.is_none());
        assert!(import(1., 0., 0.).glass.is_none());
        assert!(import(1., 0.5, 0.5).glass.is_none());
    }
}
