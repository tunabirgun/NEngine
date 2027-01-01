use super::*;
use eframe::wgpu;

fn fill(color: [u8; 3]) -> Layer {
    Layer::new(Effect::Fill { color })
}

fn image(overlay: Texture) -> Layer {
    Layer::new(Effect::Image {
        image: Arc::new(overlay),
        center: [0.5; 2],
        scale: 1.,
        angle: 0.,
    })
}

#[test]
fn bypass_and_validation_apply_to_the_whole_stack() {
    let mut settings: Composite = serde_json::from_str("{}").unwrap();
    assert!(!settings.enabled());
    settings.layers.push(fill([0, 40, 255]));
    assert!(settings.enabled());
    settings.bypass = true;
    assert!(!settings.enabled());
    settings.bypass = false;
    settings.layers[0].opacity = 0.;
    assert!(!settings.enabled());
    settings.layers[0].visible = false;
    settings.layers[0].opacity = 0.5;
    assert!(!settings.enabled());
    settings.layers[0].feather = f32::NAN;
    assert!(settings.validate().is_err());
    settings.layers = vec![fill([0; 3]); MAX_LAYERS];
    settings.validate().unwrap();
    settings.layers.push(fill([0; 3]));
    assert!(settings.validate().is_err());
}

#[test]
fn embeds_pixels_once_without_the_import_path() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("overlay-fixture.png");
    crate::files::png(&path, &[200, 80, 30, 150], 1, 1, false).unwrap();
    let texture = Texture::load(&path, &crate::mesh::Mesh::default()).unwrap();
    let mut settings = Composite {
        layers: vec![image(texture.clone()), fill([25, 50, 75])],
        bypass: false,
        graph: None,
    };
    settings.validate().unwrap();
    let json = serde_json::to_string(&settings).unwrap();
    assert!(!json.contains("overlay-fixture"));
    assert_eq!(settings, serde_json::from_str::<Composite>(&json).unwrap());
    settings.layers.push(image(texture.clone()));
    assert!(settings.validate().is_err());
    settings.layers = vec![image(Texture {
        finish: None,
        width: u32::MAX,
        ..texture
    })];
    assert!(settings.validate().is_err());
}

#[test]
fn shader_is_valid_without_an_adapter() {
    use wgpu::naga::{
        front::wgsl,
        valid::{Capabilities, ValidationFlags, Validator},
    };
    let module = wgsl::parse_str(include_str!("composite.wgsl")).unwrap();
    Validator::new(ValidationFlags::all(), Capabilities::empty())
        .validate(&module)
        .unwrap();
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn transparent_compositor_preserves_edges_and_blends_only_shared_coverage() {
    use wgpu::util::DeviceExt;
    let (device, queue) = crate::offscreen().unwrap();
    let mut reader = crate::gpu::Renderer::new(&device);
    let mut gpu = Compositor::new(&device);
    let mut composite = |pixels: [[u8; 4]; 3], layers| {
        let src = device.create_texture_with_data(
            &queue,
            &wgpu::TextureDescriptor {
                label: Some("Straight RGBA"),
                size: wgpu::Extent3d {
                    width: 3,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            },
            wgpu::util::TextureDataOrder::LayerMajor,
            pixels.as_flattened(),
        );
        let out = gpu.apply(
            &device,
            &queue,
            &src,
            &Composite {
                layers,
                bypass: false,
                graph: None,
            },
        );
        reader.readback(&device, &queue, &out).unwrap()
    };

    let edge = [[255, 0, 0, 0], [35, 77, 201, 128], [0, 0, 255, 0]];
    for spread in [-0.5, -1.] {
        let shift = Layer::new(Effect::Aberration { spread, radial: 0. });
        let result = composite(edge, vec![shift]);
        assert_eq!(result, [0, 0, 0, 0, 35, 77, 201, 128, 0, 0, 0, 0]);
    }
    let mut grade = Composite::dusk().layers;
    grade.push(fill([255; 3]));
    grade.push(Layer::new(Effect::Grain {
        amount: 0.3,
        size: 1.,
        chroma: 1.,
        seed: 3,
    }));
    let result = composite(edge, grade);
    assert_eq!(&result[..4], &[0; 4]);
    assert_eq!(result[7], 128);
    assert_eq!(&result[8..], &[0; 4]);

    let red = [[255, 0, 0, 0], [255, 0, 0, 128], [255, 0, 0, 255]];
    let mut layer = image(Texture {
        finish: None,
        width: 3,
        height: 1,
        rgba: [0, 255, 0, 128].repeat(3),
        uv: vec![],
    });
    layer.opacity = 0.5;
    let over = composite(red, vec![layer.clone()]);
    assert_eq!(over, [0, 255, 0, 64, 153, 102, 0, 160, 191, 64, 0, 255]);
    layer.blend = Blend::Multiply;
    let multiplied = composite(red, vec![layer.clone()]);
    assert_eq!(multiplied, [0, 255, 0, 64, 153, 51, 0, 160, 191, 0, 0, 255]);
    layer.mask = Mask::Horizontal;
    let masked = composite([[0; 4]; 3], vec![layer]);
    assert_eq!(masked, [0, 0, 0, 0, 0, 255, 0, 32, 0, 255, 0, 64]);
}

#[test]
#[ignore = "requires a working native graphics adapter"]
fn offscreen_compositor() {
    let adapter =
        pollster::block_on(wgpu::Instance::default().request_adapter(&Default::default())).unwrap();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).unwrap();
    let mut renderer = crate::gpu::Renderer::new(&device);
    let mut gpu = Compositor::new(&device);
    let mut scene = crate::scene::Scene::empty();
    scene.grid = false;
    scene.background = glam::Vec3::ZERO;
    let input = renderer.render(&device, &queue, &scene, 3, 1);
    let mut settings = Composite::default();
    assert_eq!(gpu.apply(&device, &queue, &input, &settings), input);

    let overlay = image(Texture {
        finish: None,
        width: 3,
        height: 1,
        rgba: vec![255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0],
        uv: vec![],
    });
    settings.layers = vec![
        overlay,
        Layer::new(Effect::Aberration {
            spread: -1.,
            radial: 0.,
        }),
    ];
    let result = gpu.apply(&device, &queue, &input, &settings);
    let pixels = renderer.readback(&device, &queue, &result).unwrap();
    assert_eq!(&pixels[4..8], &[255, 128, 0, 255]);
    settings.layers.reverse();
    let reordered = gpu.apply(&device, &queue, &input, &settings);
    assert_eq!(result, reordered);
    let pixels = renderer.readback(&device, &queue, &reordered).unwrap();
    assert_eq!(&pixels[4..8], &[0, 128, 0, 255]);
    assert_eq!(&pixels[8..], &[0, 0, 0, 255]);

    settings.layers.remove(0);
    settings.layers.push(Layer::new(Effect::Selective {
        hue: 359.,
        width: 20.,
        shift: -120.,
        saturation: 1.,
        exposure: 0.,
    }));
    settings.layers.push(Layer::new(Effect::Grade {
        lift: [0.; 3],
        gamma: [1.; 3],
        gain: [1., 1., 0.5],
        contrast: 1.,
        saturation: 1.,
    }));
    let graded = gpu.apply(&device, &queue, &input, &settings);
    let pixels = renderer.readback(&device, &queue, &graded).unwrap();
    assert!((127..=128).contains(&pixels[2]));
    assert_eq!(&pixels[4..8], &[0, 128, 0, 255]);
    settings.layers.push(Layer::new(Effect::Grain {
        amount: 0.2,
        size: 1.,
        chroma: 1.,
        seed: 51,
    }));
    let mut render = || {
        let output = gpu.apply(&device, &queue, &input, &settings);
        renderer.readback(&device, &queue, &output).unwrap()
    };
    let grain = render();
    assert_ne!(grain, pixels);
    assert_eq!(grain, render());

    let mut tint = fill([255; 3]);
    tint.mask = Mask::Horizontal;
    tint.blend = Blend::Screen;
    tint.opacity = 0.5;
    settings.layers = vec![tint];
    let result = gpu.apply(&device, &queue, &input, &settings);
    let pixels = renderer.readback(&device, &queue, &result).unwrap();
    assert_eq!(pixels[0], 0);
    assert!((127..=128).contains(&pixels[8]));
    assert_eq!(
        renderer.readback(&device, &queue, &input).unwrap(),
        [0, 0, 0, 255].repeat(3)
    );
}
