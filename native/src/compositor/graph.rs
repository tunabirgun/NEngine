//! The renderer is source 0. Other IDs are one-based indices in the layer
//! array. Wires may run in either direction through that array.
use super::{Blend, Composite, Effect, Layer, MAX_LAYERS};
use serde::{Deserialize, Serialize};

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Graph {
    pub(super) inputs: Vec<[usize; 2]>,
    pub(super) output: usize,
}

impl Graph {
    fn chain(count: usize) -> Self {
        Self {
            inputs: (0..count).map(|i| [i, 0]).collect(),
            output: count,
        }
    }

    pub(super) fn validate(&self, layers: &[Layer]) -> Result<(), String> {
        if self.inputs.len() != layers.len() {
            return Err("Every composite node needs one pair of inputs".into());
        }
        for (layer, &[_, b]) in layers.iter().zip(&self.inputs) {
            if b != 0 && !matches!(layer.effect, Effect::Mix) {
                return Err("Only a Mix node accepts a second input".into());
            }
        }
        self.order()?;
        Ok(())
    }

    /// A bypassed node passes A through regardless of its B input.
    pub(super) fn enabled(&self, layers: &[Layer]) -> bool {
        let mut id = self.output;
        if layers.len() != self.inputs.len() || layers.len() > MAX_LAYERS {
            return false;
        }
        for _ in 0..layers.len() {
            if id == 0 || id > layers.len() {
                return false;
            }
            if layers[id - 1].active() {
                return true;
            }
            id = self.inputs[id - 1][0];
        }
        false
    }

    /// Validate all components. Only emit the output's dependencies, once
    /// each, with both inputs visited before their consumer.
    pub(super) fn order(&self) -> Result<Vec<usize>, String> {
        if self.inputs.len() > MAX_LAYERS {
            return Err(format!("Use at most {MAX_LAYERS} composite nodes"));
        }
        let mut state = [0; MAX_LAYERS + 1];
        let mut order = Vec::with_capacity(self.inputs.len());
        self.visit(self.output, &mut state, &mut order)?;
        let reachable = order.len();
        for id in 1..=self.inputs.len() {
            self.visit(id, &mut state, &mut order)?;
        }
        order.truncate(reachable);
        Ok(order)
    }

    fn visit(&self, id: usize, state: &mut [u8], order: &mut Vec<usize>) -> Result<(), String> {
        if id == 0 {
            return Ok(());
        }
        if id > self.inputs.len() {
            return Err("Composite connection references a missing node".into());
        }
        match state[id] {
            1 => return Err("That connection would create a cycle".into()),
            2 => return Ok(()),
            _ => {}
        }
        state[id] = 1;
        for source in self.inputs[id - 1] {
            self.visit(source, state, order)?;
        }
        state[id] = 2;
        order.push(id);
        Ok(())
    }
}

impl Composite {
    pub fn has_nodes(&self) -> bool {
        self.graph.is_some()
    }

    pub(super) fn use_nodes(&mut self) {
        self.graph
            .get_or_insert_with(|| Graph::chain(self.layers.len()));
    }

    pub(super) fn use_layers(&mut self) -> Result<(), String> {
        let Some(graph) = &self.graph else {
            return Ok(());
        };
        self.validate()?;
        if self.layers.iter().any(|layer| layer.effect.node_only()) {
            return Err("Remove Mix, Blur, Glare and Edges before converting to layers".into());
        }
        let order = graph.order()?;
        if order.len() != self.layers.len() {
            return Err("Connect every node in a single chain before converting to layers".into());
        }
        self.layers = order
            .into_iter()
            .map(|id| self.layers[id - 1].clone())
            .collect();
        self.graph = None;
        Ok(())
    }

    // A failed wire edit must not change the preview or enter undo history.
    // At most twelve layers are copied, and embedded pixels are shared.
    fn edit_graph<T>(
        &mut self,
        edit: impl FnOnce(&mut Graph, &mut Vec<Layer>) -> Result<T, String>,
    ) -> Result<T, String> {
        self.validate()?;
        let mut next = self.clone();
        let graph = next
            .graph
            .get_or_insert_with(|| Graph::chain(next.layers.len()));
        let result = edit(graph, &mut next.layers)?;
        next.validate()?;
        *self = next;
        Ok(result)
    }

    pub(super) fn add_node(&mut self, effect: Effect) -> Result<usize, String> {
        self.edit_graph(|graph, layers| {
            if layers.len() == MAX_LAYERS {
                return Err(format!("Use at most {MAX_LAYERS} composite nodes"));
            }
            graph.inputs.push([graph.output, 0]);
            layers.push(Layer::new(effect));
            graph.output = layers.len();
            Ok(graph.output)
        })
    }

    pub(super) fn remove_node(&mut self, id: usize) -> Result<(), String> {
        self.edit_graph(|graph, layers| {
            if !(1..=layers.len()).contains(&id) {
                return Err("Choose a composite node to remove".into());
            }
            let [primary, _] = graph.inputs.remove(id - 1);
            layers.remove(id - 1);
            // Bypass the removed node before compacting all higher IDs.
            for wire in graph
                .inputs
                .iter_mut()
                .flatten()
                .chain(std::iter::once(&mut graph.output))
            {
                if *wire == id {
                    *wire = primary;
                }
                if *wire > id {
                    *wire -= 1;
                }
            }
            Ok(())
        })
    }

    pub(super) fn connect(&mut self, id: usize, port: usize, source: usize) -> Result<(), String> {
        self.edit_graph(|graph, layers| {
            if !(1..=layers.len()).contains(&id) || source > layers.len() {
                return Err("Choose an existing node and input source".into());
            }
            if port > 1 || (port == 1 && !matches!(layers[id - 1].effect, Effect::Mix)) {
                return Err("Choose input A, or input B on a Mix node".into());
            }
            graph.inputs[id - 1][port] = source;
            Ok(())
        })
    }

    pub(super) fn set_output(&mut self, id: usize) -> Result<(), String> {
        self.edit_graph(|graph, _| {
            graph.output = id;
            Ok(())
        })
    }

    /// Cool the water tones, soften highlights, then screen a separate
    /// cyan contour pass over the graded image.
    pub fn prism() -> Self {
        let selective = Layer::new(Effect::Selective {
            hue: 185.,
            width: 48.,
            shift: 9.,
            saturation: 1.12,
            exposure: 0.06,
        });
        let glow = Layer::new(Effect::Glare {
            radius: 12.,
            threshold: 0.72,
            strength: 0.68,
        });
        let edges = Layer::new(Effect::Edges { strength: 1.35 });
        let mut tint = Layer::new(Effect::Fill {
            color: [88, 212, 242],
        });
        tint.opacity = 1.;
        tint.blend = Blend::Multiply;
        let mut mix = Layer::new(Effect::Mix);
        mix.opacity = 0.2;
        mix.blend = Blend::Screen;
        Self {
            bypass: false,
            layers: vec![selective, glow, edges, tint, mix],
            graph: Some(Graph {
                inputs: vec![[0, 0], [1, 0], [0, 0], [3, 0], [2, 4]],
                output: 5,
            }),
        }
    }
}
