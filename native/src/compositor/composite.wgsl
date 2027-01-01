// The studio display pass has encoded sRGB into an unorm surface. Artistic
// adjustments and blend modes below operate on these display values.
struct Layer {
    code: vec4u,
    mask: vec4f,
    a: vec4f,
    b: vec4f,
    c: vec4f,
}
struct Settings {
    layers: array<Layer, 12>,
    taps: array<vec4f, 192>,
}
@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var bilinear: sampler;
@group(0) @binding(3) var picture: texture_2d<f32>;

struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) first: u32,
}

@vertex fn screen(@builtin(vertex_index) index: u32, @builtin(instance_index) first: u32) -> Vertex {
    let xy = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Vertex(vec4f(xy * 2. - 1., 0., 1.), first);
}

fn luma(rgb: vec3f) -> f32 {
    return dot(rgb, vec3f(.2126, .7152, .0722));
}

fn coverage(layer: Layer, rgb: vec3f, uv: vec2f) -> f32 {
    var value: f32;
    switch layer.code.z {
        case 1u: { value = luma(rgb); }
        case 2u: { value = length(uv - .5) * 2.; }
        case 3u: { value = uv.x; }
        case 4u: { value = uv.y; }
        default: { return layer.mask.x; }
    }
    let weight = smoothstep(layer.mask.y - layer.mask.z, layer.mask.y + layer.mask.z, value);
    return layer.mask.x * mix(weight, 1. - weight, layer.mask.w);
}

fn blend(mode: u32, base: vec3f, over: vec3f) -> vec3f {
    switch mode {
        case 1u: { return base * over; }
        case 2u: { return 1. - (1. - base) * (1. - over); }
        case 3u: {
            return select(2. * base * over, 1. - 2. * (1. - base) * (1. - over), base > vec3f(.5));
        }
        case 4u: { return saturate(base + over); }
        case 5u: { return abs(base - over); }
        default: { return over; }
    }
}

// Compute circular hue distance before the edit, and fade out the key on
// near-neutral colors where hue is unstable.
fn selective(rgb: vec3f, layer: Layer) -> vec4f {
    let high = max(rgb.r, max(rgb.g, rgb.b));
    let span = high - min(rgb.r, min(rgb.g, rgb.b));
    if span < .0001 { return vec4f(rgb, 0.); }
    var hue: f32;
    if high == rgb.r {
        hue = (rgb.g - rgb.b) / span;
    } else if high == rgb.g {
        hue = 2. + (rgb.b - rgb.r) / span;
    } else {
        hue = 4. + (rgb.r - rgb.g) / span;
    }
    hue /= 6.;
    let distance_h = abs(fract(hue - layer.a.x + .5) - .5);
    let key = (1. - smoothstep(.5 * layer.a.y, layer.a.y, distance_h)) * smoothstep(.0, .05, span);
    let phases = fract(vec3f(hue + layer.a.z) + vec3f(0., 2./3., 1./3.));
    let pure = saturate(abs(phases * 6. - 3.) - 1.);
    let color = mix(vec3f(1.), pure, saturate(span / high * layer.a.w)) * high * layer.b.x;
    return vec4f(color, key);
}

// Same integer mixer as studio.wgsl. Grain is repeatable across redraws.
fn grain(pixel: vec2f, p: vec4f) -> vec3f {
    let cell = vec2u(pixel / p.y);
    let seed = cell.x * 1597334677u + cell.y * 3812015801u + u32(p.w) * 2798796415u;
    var h = vec3u(seed) + vec3u(1114383182u, 1597334677u, 3812015801u);
    h = (h ^ (h >> vec3u(16u))) * 2246822519u;
    h = (h ^ (h >> vec3u(13u))) * 3266489917u;
    let noise = vec3f(h >> vec3u(8u)) / 8388608. - 1.;
    return mix(noise.rrr, noise, p.z) * p.x;
}

fn premultiplied(tex: texture_2d<f32>, pos: vec2i, last: vec2i) -> vec4f {
    let color = textureLoad(tex, clamp(pos, vec2i(0), last), 0);
    return vec4f(color.rgb * color.a, color.a);
}

// Filter before unassociating so colors in transparent texels cannot bleed.
fn filtered(tex: texture_2d<f32>, local: vec2f, dims: vec2f) -> vec4f {
    let pos = vec2i(floor(local - .5));
    let f = fract(local - .5);
    let last = vec2i(dims) - vec2i(1);
    let top = mix(premultiplied(tex, pos, last), premultiplied(tex, pos + vec2i(1, 0), last), f.x);
    let bottom = mix(premultiplied(tex, pos + vec2i(0, 1), last), premultiplied(tex, pos + vec2i(1), last), f.x);
    return mix(top, bottom, f.y);
}

fn shifted(uv: vec2f, size: vec2f, fallback: vec3f) -> vec3f {
    let fast = textureSampleLevel(source, bilinear, uv, 0.);
    if fast.a >= 1. { return fast.rgb; }
    if fast.a <= 0. { return fallback; }
    let color = filtered(source, uv * size, size);
    if color.a <= .00001 { return fallback; }
    return color.rgb / color.a;
}

fn image_at(pixel: vec2f, size: vec2f, layer: Layer) -> vec4f {
    let dims = vec2f(textureDimensions(picture));
    let scale = min(size.x / dims.x, size.y / dims.y) * layer.a.z;
    let delta = (pixel - size * layer.a.xy) / scale;
    let local = vec2f(dot(delta, layer.b.xy), dot(delta, vec2f(-layer.b.y, layer.b.x))) + dims * .5;
    if any(local < vec2f(0.)) || any(local >= dims) { return vec4f(0.); }
    let color = filtered(picture, local, dims);
    return vec4f(color.rgb / max(color.a, .00001), color.a);
}

fn extract(pos: vec2i, last: vec2i, layer: Layer) -> vec4f {
    let rgba = textureLoad(source, clamp(pos, vec2i(0), last), 0);
    var alpha = rgba.a;
    if layer.code.x == 8u {
        let peak = max(rgba.r, max(rgba.g, rgba.b));
        alpha *= saturate((peak - layer.a.y) / max(1. - layer.a.y, .00001));
    }
    return vec4f(rgba.rgb * alpha, alpha);
}

// Accumulate premultiplied color and coverage in half-float scratch.
// Straight source pixels have to be associated before any interpolation.
@fragment fn horizontal(v: Vertex) -> @location(0) vec4f {
    let layer = settings.layers[v.first];
    let pos = vec2i(v.position.xy);
    let last = vec2i(textureDimensions(source)) - vec2i(1);
    var sum = extract(pos, last, layer);
    for (var i = 0u; i < u32(layer.b.y); i++) {
        let tap = settings.taps[v.first * 16u + i];
        let d = vec2i(i32(2u * i + 1u), 0);
        sum += (extract(pos - d, last, layer) + extract(pos + d, last, layer)) * tap.x;
        let e = d + vec2i(1, 0);
        sum += (extract(pos - e, last, layer) + extract(pos + e, last, layer)) * tap.y;
    }
    return sum * layer.b.x;
}

fn vertical(first: u32, pos: vec2i, uv: vec2f, height: f32) -> vec4f {
    let layer = settings.layers[first];
    var sum = textureLoad(picture, pos, 0);
    for (var i = 0u; i < u32(layer.b.y); i++) {
        let tap = settings.taps[first * 16u + i];
        let d = vec2f(0., tap.z / height);
        sum += (textureSampleLevel(picture, bilinear, uv - d, 0.)
              + textureSampleLevel(picture, bilinear, uv + d, 0.)) * tap.w;
    }
    return sum * layer.b.x;
}

fn signal(pos: vec2i, last: vec2i) -> vec2f {
    let p = premultiplied(source, pos, last);
    return vec2f(luma(p.rgb), p.a);
}

fn edges(pos: vec2i, last: vec2i) -> f32 {
    let nw = signal(pos + vec2i(-1, -1), last);
    let ne = signal(pos + vec2i(1, -1), last);
    let sw = signal(pos + vec2i(-1, 1), last);
    let se = signal(pos + vec2i(1, 1), last);
    let dx = signal(pos + vec2i(1, 0), last) - signal(pos - vec2i(1, 0), last);
    let dy = signal(pos + vec2i(0, 1), last) - signal(pos - vec2i(0, 1), last);
    let x = ne + se - nw - sw + 2. * dx;
    let y = sw + se - nw - ne + 2. * dy;
    let mag = sqrt(x * x + y * y);
    return .25 * max(mag.x, mag.y);
}

fn graph_effect(first: u32, pos: vec2i, size: vec2f, uv: vec2f, a: vec4f) -> vec4f {
    let layer = settings.layers[first];
    let amount = coverage(layer, a.rgb, uv);
    var b: vec4f;
    switch layer.code.x {
        case 6u: { b = textureLoad(picture, pos, 0); }
        case 9u: {
            let edge = saturate(edges(pos, vec2i(size) - vec2i(1)) * layer.a.x);
            b = vec4f(vec3f(edge), a.a);
        }
        default: {
            var filtered = vertical(first, pos, uv, size.y);
            if layer.code.x == 8u {
                let glow = filtered * layer.a.z;
                let alpha = a.a + (1. - a.a) * saturate(glow.a);
                filtered = vec4f(a.rgb * a.a + glow.rgb, alpha);
            }
            b = vec4f(saturate(filtered.rgb / max(filtered.a, .00000001)), filtered.a);
        }
    }
    // Crossfade premultiplied coverage. A transparent sample contributes
    // neither its hidden RGB nor a blend operation against opaque color.
    let color = mix(b.rgb, blend(layer.code.y, a.rgb, b.rgb), a.a);
    let alpha = mix(a.a, b.a, amount);
    if alpha <= .5 / 255. { return vec4f(0.); }
    return vec4f(mix(a.rgb * a.a, color * b.a, amount) / alpha, alpha);
}

@fragment fn composite(v: Vertex) -> @location(0) vec4f {
    let pixel = v.position.xy;
    let size = vec2f(textureDimensions(source));
    let uv = pixel / size;
    let original = textureLoad(source, vec2i(pixel), 0);
    var alpha = original.a;
    var rgb = select(vec3f(0.), original.rgb, alpha > 0.);
    let head = settings.layers[v.first];
    if head.code.x >= 6u {
        return graph_effect(v.first, vec2i(pixel), size, uv, vec4f(rgb, alpha));
    }
    let end = head.code.w;
    for (var i = v.first; i < end; i++) {
        let layer = settings.layers[i];
        if alpha == 0. && layer.code.x != 5u { continue; }
        let amount = coverage(layer, rgb, uv);
        if amount <= 0. { continue; }
        var result = vec4f(rgb, 1.);
        switch layer.code.x {
            case 0u: {
                let lifted = rgb * layer.c.rgb + layer.a.rgb * (1. - rgb);
                let graded = pow(max(lifted, vec3f(0.)), 1. / layer.b.rgb);
                let contrasted = (graded - .5) * layer.a.w + .5;
                result = vec4f(mix(vec3f(luma(contrasted)), contrasted, layer.b.w), 1.);
            }
            case 1u: { result = selective(rgb, layer); }
            case 2u: { result = vec4f(layer.a.rgb, 1.); }
            case 3u: { result = vec4f(rgb + grain(pixel, layer.a), 1.); }
            case 4u: {
                let offset = mix(vec2f(1., 0.), uv * 2. - 1., layer.a.y) * layer.a.x / size;
                let red = shifted(uv + offset, size, rgb).r;
                let blue = shifted(uv - offset, size, rgb).b;
                result = vec4f(red, rgb.g, blue, 1.);
            }
            case 5u: { result = image_at(pixel, size, layer); }
            default: {}
        }
        let over = saturate(result.rgb);
        let blended = blend(layer.code.y, rgb, over);
        let weight = amount * result.a;
        if layer.code.x == 5u && alpha < 1. {
            // W3C Compositing and Blending §6. Apply the blend only in
            // overlapping coverage, then composite the image source-over.
            let foreground = mix(over, blended, alpha);
            let remaining = alpha * (1. - weight);
            alpha = remaining + weight;
            rgb = (rgb * remaining + foreground * weight) / max(alpha, .00000001);
        } else {
            rgb = mix(rgb, blended, weight);
        }
    }
    if alpha <= .5 / 255. { return vec4f(0.); }
    return vec4f(rgb, alpha);
}
