//! Editable native sample projects. No benchmark assets are used here.
mod aperture;
mod arc;
mod atelier;
mod burrow;
mod courtyard;
mod drape;
mod dusk;
mod flux;
mod foundry;
mod glasshouse;
mod horizon;
mod inlay;
mod keepsake;
mod kiln;
mod koi;
mod manta;
mod meridian;
mod night;
mod northlight;
mod observatory;
mod orbit;
mod relay;
mod ripple;
mod riverside;
mod transit;
use crate::scene::Scene;

type Study = (&'static str, &'static str, fn() -> Result<Scene, String>);
pub const STUDIES: &[Study] = &[
    ("polar", "Polar Station", || Ok(observatory::still())),
    ("clockwork", "Clockwork", || Ok(observatory::animation())),
    ("radio", "Listening Room", || Ok(riverside::still())),
    ("crossing", "Crossing", || Ok(riverside::animation())),
    ("court", "Citrus Court", || Ok(courtyard::still())),
    ("resonance", "Resonance", || Ok(courtyard::animation())),
    ("matcha", "Matcha", || Ok(atelier::matcha())),
    ("regatta", "Regatta", || Ok(atelier::regatta())),
    ("airmail", "Air Mail", || Ok(atelier::airmail())),
    ("bend", "Painted Bend", || Ok(horizon::bend())),
    ("opera", "The Last Recital", || Ok(horizon::opera())),
    ("tide", "Tidal Engine", || Ok(horizon::tide())),
    ("canopy", "Under Canopy", || Ok(dusk::canopy())),
    ("reflex", "Twin Reflex", || Ok(dusk::reflex())),
    ("scuttle", "Shore Patrol", || Ok(dusk::scuttle())),
    ("hollow", "Foxfire Hollow", || Ok(night::hollow())),
    ("ribbon", "Chromatic Ribbon", || Ok(night::ribbon())),
    ("alpine", "High Passage", || Ok(night::alpine())),
    ("northlight", "Northlight", || Ok(northlight::northlight())),
    ("relay", "Relay", || Ok(relay::relay())),
    ("aperture", "Aperture", aperture::aperture),
    ("keepsake", "Keepsake", keepsake::keepsake),
    ("inlay", "Inlay", || Ok(inlay::inlay())),
    ("burrow", "Burrow", || Ok(burrow::burrow())),
    ("transit", "Transit", transit::transit),
    ("meridian", "Meridian", meridian::meridian),
    ("flux", "Flux", flux::flux),
    ("foundry", "Foundry", || Ok(foundry::foundry())),
    ("manta", "Manta", manta::manta),
    ("koi", "Silk Current", || Ok(koi::koi())),
    ("ripple", "Ripple", || Ok(ripple::ripple())),
    ("glasshouse", "Chromatic Tide", || {
        Ok(glasshouse::glasshouse())
    }),
    ("kiln", "Kiln", || Ok(kiln::kiln())),
    ("orbit", "Orbit", || Ok(orbit::orbit())),
    ("arc", "Arc", || Ok(arc::arc())),
    ("drift", "Midnight Drift", || Ok(night::drift())),
];
pub fn build(id: &str) -> Result<Scene, String> {
    let (_, _, generate) = STUDIES
        .iter()
        .find(|(key, _, _)| *key == id)
        .ok_or("Unknown scene. Use --gallery to list the available studies.")?;
    let mut scene = generate()?;
    scene.export_samples = 8;
    scene.local_shadows = matches!(
        id,
        "matcha" | "opera" | "tide" | "hollow" | "northlight" | "relay" | "aperture"
    );
    if matches!(id, "clockwork" | "crossing" | "resonance") {
        scene.loop_exposure = true;
        scene.shutter = if id == "clockwork" { 90 } else { 144 };
    }
    scene.validate()?;
    Ok(scene)
}

pub fn drape() -> Result<Scene, String> {
    let mut scene = drape::drape();
    let silk = scene
        .objects
        .iter_mut()
        .find(|o| o.name == "Silk")
        .ok_or("Missing silk sheet")?;
    crate::cloth::attach(silk, vec![])?;
    silk.cloth.as_mut().unwrap().settings = crate::cloth::Settings {
        wind: glam::Vec3::ZERO,
        gust: 0.,
        damping: 0.16,
        stretch: 1.,
        bend: 0.32,
        thickness: 0.014,
        substeps: 14,
        iterations: 10,
        ..Default::default()
    };
    let form = scene
        .objects
        .iter_mut()
        .find(|o| o.name == "Form")
        .ok_or("Missing sphere")?;
    form.body = crate::dynamics::Body::fixed_sphere();
    scene.validate()?;
    Ok(scene)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gallery_names_are_unique_and_loops_have_motion() {
        let mut names = std::collections::HashSet::new();
        let mut ids = std::collections::HashSet::new();
        let mut count = [0usize; 2];
        for &(key, title, _) in STUDIES {
            assert!(names.insert(title) && ids.insert(key));
            let mut scene = build(key).unwrap_or_else(|e| panic!("{title}: {e}"));
            count[scene.loop_exposure as usize] += 1;
            if scene.loop_exposure {
                let report = crate::motion_check::check(&scene, true).unwrap();
                assert!(report.passed(), "{title}: {}", report.text());
                scene.seek(scene.end).unwrap();
                scene.exposure_at(0.25).unwrap().validate().unwrap();
                scene.seek(1).unwrap();
                scene.exposure_at(-0.25).unwrap().validate().unwrap();
            }
        }
        assert!(count.iter().all(|&n| n >= 10));
    }
}
