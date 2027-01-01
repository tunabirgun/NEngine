//! Compile the reachable graph to passes, then recycle dead render targets.
use super::*;

impl<'a> Stack<'a> {
    pub(super) fn pack(settings: &'a Composite) -> Option<Self> {
        let mut stack = Self {
            data: Settings::zeroed(),
            passes: Vec::new(),
            image: None,
            slots: 0,
        };
        if let Some(graph) = &settings.graph {
            stack.graph(graph, &settings.layers)?;
        } else {
            for (i, layer) in settings.layers.iter().filter(|l| l.active()).enumerate() {
                let fuse = i > 0 && !matches!(layer.effect, Effect::Aberration { .. });
                stack.push(i, layer, stack.passes.len(), None, fuse);
            }
        }
        if stack.passes.is_empty() {
            return None;
        }
        stack.allocate();
        Some(stack)
    }

    fn graph(&mut self, graph: &Graph, layers: &'a [Layer]) -> Option<()> {
        let order = graph.order().ok()?;
        // Resolve disabled nodes before counting uses: a disabled Mix does
        // not evaluate its B branch or upload an image reachable only there.
        let mut alias = [0; MAX_LAYERS + 1];
        for &id in &order {
            alias[id] = if layers[id - 1].active() {
                id
            } else {
                alias[graph.inputs[id - 1][0]]
            };
        }
        let mut uses = [0; MAX_LAYERS + 1];
        uses[alias[graph.output]] = 1;
        for &id in order.iter().rev() {
            if uses[id] != 0 {
                let [a, b] = graph.inputs[id - 1];
                uses[alias[a]] += 1;
                if matches!(layers[id - 1].effect, Effect::Mix) {
                    uses[alias[b]] += 1;
                }
            }
        }
        let mut pass = [0; MAX_LAYERS + 1];
        let mut previous = 0;
        for (i, id) in order.into_iter().filter(|&id| uses[id] != 0).enumerate() {
            let layer = &layers[id - 1];
            let [a, b] = graph.inputs[id - 1].map(|source| alias[source]);
            let second = matches!(layer.effect, Effect::Mix).then_some(pass[b]);
            // Keep a converted linear stack bit-identical. Fuse only when
            // nobody else reads the value before the new adjustment.
            let fuse = a != 0
                && a == previous
                && uses[a] == 1
                && !layers[a - 1].effect.node_only()
                && !layer.effect.node_only()
                && !matches!(layer.effect, Effect::Aberration { .. });
            self.push(i, layer, pass[a], second, fuse);
            pass[id] = self.passes.len();
            previous = id;
        }
        Some(())
    }

    fn push(&mut self, i: usize, layer: &'a Layer, a: usize, b: Option<usize>, fuse: bool) {
        if let Effect::Image { image, .. } = &layer.effect {
            self.image = Some(image);
        }
        let mut p = Packed::from(layer);
        let filter = matches!(layer.effect, Effect::Blur { .. } | Effect::Glare { .. });
        if filter {
            kernel(&mut p, &mut self.data.taps[i]);
        }
        if !fuse {
            self.passes.push(Pass {
                first: i,
                a,
                b,
                dst: self.passes.len() + 1,
                filter,
            });
        }
        self.data.layers[i] = p;
        let first = self.passes.last().unwrap().first;
        self.data.layers[first].code[3] = i as u32 + 1;
    }

    fn allocate(&mut self) {
        // Pass numbers start at one. Zero always refers to the input render.
        let mut last = [0; MAX_LAYERS + 1];
        for p in &self.passes {
            last[p.a] = p.dst;
            if let Some(b) = p.b {
                last[b] = p.dst;
            }
        }
        let mut occupied = [0; MAX_LAYERS + 1];
        let mut slot = [0; MAX_LAYERS + 1];
        for p in &self.passes {
            // Reading and rendering to the same texture is invalid, even
            // in the pass that consumes a value for the final time.
            let free = (1..=MAX_LAYERS).find(|&s| occupied[s] < p.dst).unwrap();
            slot[p.dst] = free;
            occupied[free] = last[p.dst];
            self.slots = self.slots.max(free);
        }
        // Always finish in targets[0] so the GUI can keep its registered view.
        let final_slot = slot[self.passes.len()];
        let physical = |id: usize| match slot[id] {
            1 => final_slot,
            s if s == final_slot => 1,
            s => s,
        };
        for p in &mut self.passes {
            p.a = physical(p.a);
            p.b = p.b.map(physical);
            p.dst = physical(p.dst);
        }
    }
}

// Horizontal taps must premultiply and threshold each straight RGBA texel.
// The vertical pass can sample pairs at their weighted centroid, as in bloom.
fn kernel(layer: &mut Packed, taps: &mut [[f32; 4]; PAIRS]) {
    let radius = layer.a[0];
    let sigma = (0.4 * radius).max(0.5);
    let weight = |x: f32| (-0.5 * (x / sigma).powi(2)).exp() * (radius + 1. - x).clamp(0., 1.);
    let pairs = (radius.ceil() as usize).div_ceil(2);
    let mut total = 1.;
    for (i, tap) in taps.iter_mut().take(pairs).enumerate() {
        let d = (i * 2 + 1) as f32;
        let a = weight(d);
        let b = weight(d + 1.);
        let sum = a + b;
        *tap = [a, b, d + b / sum.max(f32::MIN_POSITIVE), sum];
        total += 2. * sum;
    }
    layer.b = [1. / total, pairs as f32, 0., 0.];
}
