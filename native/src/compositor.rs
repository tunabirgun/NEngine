//! Display-referred layers and node graphs shared by preview and export.
use crate::texture::Texture;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

mod controls;
mod graph;
mod render;
use graph::Graph;
pub use render::Compositor;

const MAX_LAYERS: usize = 12;

#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Composite {
    bypass: bool,
    layers: Vec<Layer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    graph: Option<Graph>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Layer {
    effect: Effect,
    visible: bool,
    opacity: f32,
    blend: Blend,
    mask: Mask,
    invert: bool,
    threshold: f32,
    feather: f32,
}

// Discriminants match the blend and mask switches in composite.wgsl.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
enum Blend {
    Normal,
    Multiply,
    Screen,
    Overlay,
    Add,
    Difference,
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
enum Mask {
    All,
    Luma,
    Radial,
    Horizontal,
    Vertical,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
enum Effect {
    Grade {
        lift: [f32; 3],
        gamma: [f32; 3],
        gain: [f32; 3],
        contrast: f32,
        saturation: f32,
    },
    Selective {
        hue: f32,
        width: f32,
        shift: f32,
        saturation: f32,
        exposure: f32,
    },
    Fill {
        color: [u8; 3],
    },
    Grain {
        amount: f32,
        size: f32,
        chroma: f32,
        seed: u16,
    },
    Aberration {
        spread: f32,
        radial: f32,
    },
    Image {
        image: Arc<Texture>,
        center: [f32; 2],
        scale: f32,
        angle: f32,
    },
    Mix,
    Blur {
        radius: f32,
    },
    Glare {
        radius: f32,
        threshold: f32,
        strength: f32,
    },
    Edges {
        strength: f32,
    },
}

impl Effect {
    fn node_only(&self) -> bool {
        matches!(
            self,
            Self::Mix | Self::Blur { .. } | Self::Glare { .. } | Self::Edges { .. }
        )
    }
}

impl Layer {
    fn new(effect: Effect) -> Self {
        Self {
            opacity: match &effect {
                Effect::Fill { .. } => 0.25,
                Effect::Mix => 0.5,
                _ => 1.,
            },
            effect,
            visible: true,
            blend: Blend::Normal,
            mask: Mask::All,
            invert: false,
            threshold: 0.5,
            feather: 0.25,
        }
    }

    fn active(&self) -> bool {
        self.visible && self.opacity > 0.
    }
}

impl Composite {
    pub fn overlay(&self) -> Option<&Arc<Texture>> {
        self.layers.iter().find_map(|l| match &l.effect {
            Effect::Image { image, .. } => Some(image),
            _ => None,
        })
    }

    pub fn dusk() -> Self {
        let mut tint = Layer::new(Effect::Fill {
            color: [24, 47, 95],
        });
        tint.opacity = 0.28;
        tint.blend = Blend::Overlay;
        tint.mask = Mask::Radial;
        tint.threshold = 0.75;
        tint.feather = 0.49;
        let mut highlights = Layer::new(Effect::Grade {
            lift: [0., 0., 0.],
            gamma: [1.02, 1., 0.97],
            gain: [1.06, 1., 0.98],
            contrast: 1.04,
            saturation: 1.03,
        });
        highlights.mask = Mask::Luma;
        Self {
            bypass: false,
            layers: vec![tint, highlights],
            graph: None,
        }
    }

    pub fn enabled(&self) -> bool {
        !self.bypass
            && match &self.graph {
                Some(graph) => graph.enabled(&self.layers),
                None => self.layers.iter().any(Layer::active),
            }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.layers.len() > MAX_LAYERS {
            return Err(format!(
                "At most {MAX_LAYERS} composite layers are supported"
            ));
        }
        if let Some(graph) = &self.graph {
            graph.validate(&self.layers)?;
        } else if self.layers.iter().any(|l| l.effect.node_only()) {
            return Err("Mix, Blur, Glare and Edges require a node graph".into());
        }
        let mut has_image = false;
        for layer in &self.layers {
            let valid = match &layer.effect {
                Effect::Grade {
                    lift,
                    gamma,
                    gain,
                    contrast,
                    saturation,
                } => {
                    lift.iter().all(|v| (-1.0..=1.).contains(v))
                        && gamma.iter().all(|v| (0.1..=4.).contains(v))
                        && gain.iter().all(|v| (0.0..=4.).contains(v))
                        && (0.0..=3.).contains(contrast)
                        && (0.0..=3.).contains(saturation)
                }
                Effect::Selective {
                    hue,
                    width,
                    shift,
                    saturation,
                    exposure,
                } => {
                    (0.0..=360.).contains(hue)
                        && (1.0..=180.).contains(width)
                        && (-180.0..=180.).contains(shift)
                        && (0.0..=3.).contains(saturation)
                        && (-3.0..=3.).contains(exposure)
                }
                Effect::Fill { .. } => true,
                Effect::Grain {
                    amount,
                    size,
                    chroma,
                    ..
                } => {
                    (0.0..=0.5).contains(amount)
                        && (1.0..=12.).contains(size)
                        && (0.0..=1.).contains(chroma)
                }
                Effect::Aberration { spread, radial } => {
                    (-32.0..=32.).contains(spread) && (0.0..=1.).contains(radial)
                }
                Effect::Mix => true,
                Effect::Blur { radius } => (0.0..=32.).contains(radius),
                Effect::Glare {
                    radius,
                    threshold,
                    strength,
                } => {
                    (0.0..=32.).contains(radius)
                        && (0.0..=1.).contains(threshold)
                        && (0.0..=4.).contains(strength)
                }
                Effect::Edges { strength } => (0.0..=4.).contains(strength),
                Effect::Image {
                    image,
                    scale,
                    center,
                    angle,
                } => {
                    if has_image {
                        return Err("Only one embedded overlay is supported".into());
                    }
                    has_image = true;
                    if image.finish.is_some() {
                        return Err("Composite overlays only accept color images".into());
                    }
                    image.validate(0)?;
                    (0.01..=5.).contains(scale)
                        && center.iter().all(|v| (0.0..=1.).contains(v))
                        && (-180.0..=180.).contains(angle)
                }
            };
            if !valid
                || !(0.0..=1.).contains(&layer.opacity)
                || !(0.0..=1.).contains(&layer.threshold)
                || !(0.001..=1.).contains(&layer.feather)
            {
                return Err("Composite layer settings are out of range".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
