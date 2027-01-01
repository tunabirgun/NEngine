use super::*;

fn graph(layers: Vec<Layer>, inputs: Vec<[usize; 2]>, output: usize) -> Composite {
    Composite {
        layers,
        graph: Some(Graph { inputs, output }),
        bypass: false,
    }
}

fn solid(color: [u8; 3]) -> Layer {
    let mut layer = Layer::new(Effect::Fill { color });
    layer.opacity = 1.;
    layer
}

fn fork() -> Composite {
    graph(
        vec![
            Layer::new(Effect::Mix),
            solid([0, 0, 255]),
            solid([255, 0, 0]),
            Layer::new(Effect::Mix),
            Layer::new(Effect::Blur { radius: 32. }),
        ],
        vec![[3, 2], [0, 0], [0, 0], [1, 3], [4, 0]],
        4,
    )
}

#[test]
fn planning_prunes_inactive_inputs_and_preserves_shared_sources() {
    let mut c = fork();
    let stack = Stack::pack(&c).unwrap();
    let p = &stack.passes;
    assert_eq!(p.len(), 4);
    assert_eq!(stack.slots, 3);
    assert!(
        p.iter()
            .all(|s| !s.filter && s.dst != s.a && s.b != Some(s.dst))
    );
    assert_eq!(p[3].b, Some(p[0].dst));
    assert_eq!(p[3].dst, 1);
    c.layers[0].opacity = 0.;
    let stack = Stack::pack(&c).unwrap();
    assert_eq!(stack.passes.len(), 2);
    assert_eq!(Some(stack.passes[1].a), stack.passes[1].b);
    c.layers[3].visible = false;
    assert_eq!(Stack::pack(&c).unwrap().passes.len(), 1);
    c.layers[2].visible = false;
    assert!(Stack::pack(&c).is_none());
}

#[test]
fn converted_stack_stays_fused_and_deep_filters_recycle_targets() {
    let mut c = Composite::dusk();
    c.layers.insert(
        1,
        Layer::new(Effect::Aberration {
            spread: 1.,
            radial: 0.,
        }),
    );
    let a = Stack::pack(&c).unwrap();
    let mut converted = c.clone();
    converted.use_nodes();
    let b = Stack::pack(&converted).unwrap();
    assert_eq!(a.passes.len(), 2);
    assert_eq!(b.passes.len(), 2);
    assert_eq!(bytemuck::bytes_of(&a.data), bytemuck::bytes_of(&b.data));
    let mut c = Composite::default();
    for _ in 0..MAX_LAYERS {
        c.add_node(Effect::Blur { radius: 3.5 }).unwrap();
    }
    let stack = Stack::pack(&c).unwrap();
    assert_eq!(stack.slots, 2);
    assert_eq!(stack.passes.len(), MAX_LAYERS);
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn graph_gpu_branches_feedback_masks_and_alpha() {
    let (device, queue) = crate::offscreen().unwrap();
    let mut reader = crate::gpu::Renderer::new(&device);
    let mut gpu = Compositor::new(&device);
    let source = |width, height, pixels: &[u8]| {
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let src = texture(&device, size, DISPLAY, Usage::COPY_DST | Usage::COPY_SRC);
        queue.write_texture(
            src.as_image_copy(),
            pixels,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * 4),
                rows_per_image: None,
            },
            size,
        );
        src
    };
    let mut read = |output: &wgpu::Texture| reader.readback(&device, &queue, output).unwrap();
    let src = source(1, 1, &[0, 0, 0, 255]);
    let mut c = fork();
    let first = gpu.apply(&device, &queue, &src, &c);
    let pixels = read(&first);
    assert!(pixels[0].abs_diff(192) <= 1 && pixels[2].abs_diff(64) <= 1);
    assert!(gpu.scratch.is_none());
    c.layers[0].visible = false;
    let second = gpu.apply(&device, &queue, &src, &c);
    assert_eq!(second, first);
    assert_eq!(read(&second), [255, 0, 0, 255]);
    c.graph.as_mut().unwrap().inputs[3] = [2, 0];
    let feedback = gpu.apply(&device, &queue, &second, &c);
    assert_ne!(feedback, second);
    let pixels = read(&feedback);
    assert!(pixels[0].abs_diff(128) <= 1 && pixels[2].abs_diff(128) <= 1);
    assert_eq!(read(&second), [255, 0, 0, 255]);

    let src = source(3, 1, &[255, 0, 255, 0].repeat(3));
    let mut mix = Layer::new(Effect::Mix);
    mix.mask = Mask::Horizontal;
    let image = Layer::new(Effect::Image {
        image: Arc::new(Texture {
            width: 3,
            height: 1,
            rgba: [0, 255, 0, 255].repeat(3),
            uv: vec![],
            finish: None,
        }),
        center: [0.5; 2],
        scale: 1.,
        angle: 0.,
    });
    let c = graph(vec![mix, image], vec![[0, 2], [0, 0]], 1);
    let pixels = read(&gpu.apply(&device, &queue, &src, &c));
    assert_eq!(pixels, [0, 0, 0, 0, 0, 255, 0, 64, 0, 255, 0, 128]);

    let single = |fx| graph(vec![Layer::new(fx)], vec![[0, 0]], 1);
    for n in [7, 13, 5] {
        let center = n * n / 2;
        let mut pixels = [0, 255, 0, 0].repeat(n * n);
        pixels[4 * center..4 * center + 4].copy_from_slice(&[255, 0, 0, 255]);
        let src = source(n as u32, n as u32, &pixels);
        for effect in [
            Effect::Blur { radius: 2. },
            Effect::Glare {
                radius: 2.,
                threshold: 0.5,
                strength: 1.,
            },
        ] {
            let c = single(effect);
            let p = read(&gpu.apply(&device, &queue, &src, &c));
            let alpha = |i: usize| p[4 * i + 3];
            assert!(alpha(center + 1) > 0 && alpha(center + 1) < alpha(center));
            assert!(alpha(center - n).abs_diff(alpha(center + 1)) <= 1);
            assert_eq!(alpha(0), 0);
            assert!(
                p.chunks_exact(4)
                    .all(|px| px[1] == 0 && (px[3] == 0 || px[0] == 255))
            );
        }
    }
    let src = source(
        4,
        1,
        &[
            0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255,
        ],
    );
    let edges = single(Effect::Edges { strength: 1. });
    let p = read(&gpu.apply(&device, &queue, &src, &edges));
    assert_eq!([p[0], p[4], p[8], p[12]], [0, 255, 255, 0]);
    assert!(gpu.scratch.is_none());
}
