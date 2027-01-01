// Four XY corners per slice of a 3D value-noise cell. Integer arithmetic
// keeps the same grain on either side of the object's local origin.
fn corners(cell: vec3u) -> vec4f {
    let base = cell.x * 1597334677u + cell.y * 3812015801u + cell.z * 2798796415u;
    var h = vec4u(base) + vec4u(0u,1597334677u,3812015801u,1114383182u);
    h = (h ^ (h >> vec4u(16u))) * 2246822519u;
    h = (h ^ (h >> vec4u(13u))) * 3266489917u;
    return vec4f(h >> vec4u(8u)) / 16777216.;
}
fn value_noise(p: vec3f) -> f32 {
    let cell = bitcast<vec3u>(vec3i(floor(p)));
    let t = fract(p);
    let w = t*t*(3.-2.*t);
    let slice = mix(corners(cell), corners(cell + vec3u(0u,0u,1u)), w.z);
    let rows = mix(slice.xz,slice.yw,w.x);
    return mix(rows.x,rows.y,w.y) - .5;
}

// Box-filter a square wave by differencing its triangular antiderivative.
fn checker_axis(p: vec3f, width: vec3f) -> vec3f {
    let lo = abs(fract((p - width*.5)*.5)*2. - 1.);
    let hi = abs(fract((p + width*.5)*.5)*2. - 1.);
    let sign_at_point = 1. - 4.*fract(floor(p)*.5);
    return select((lo-hi)/max(width,vec3f(.0001)),sign_at_point,width<vec3f(.0001));
}

// Return a multiplier for the base tint and an offset for roughness.
// Like the atelier's wood and stone, these combine broad figure with finer
// grain. Sample the volume itself so cuts expose the same interior pattern.
fn finish(kind: u32, p: vec3f, footprint: vec3f) -> vec2f {
    let span = max(footprint.x,max(footprint.y,footprint.z));
    if kind == 1u {
        let axis = p * vec3f(.18,1.,1.);
        let warp = value_noise(axis * 1.6);
        let radius = length(p.yz + vec2f(.31,.53)) + .12 * warp;
        let phase = fract(4. * radius);
        let rings = (1. - smoothstep(.01,.24,abs(phase-.55))) - .24;
        let fibre = value_noise(axis * vec3f(2.,21.,21.));
        let detail = 1. - smoothstep(.015,.06,span);
        let grain = .48 * fibre * detail - .48 * rings * (1.-smoothstep(.06,.18,span));
        let variation = grain + .42 * warp * (1.-smoothstep(.18,.6,span));
        return vec2f(.86 + variation, -.12 * variation);
    }
    if kind == 2u {
        let cloud = value_noise(p * 1.4);
        let fold = 3.2 * cloud + 1.25 * value_noise(p * 4.7)
            + .46 * value_noise(p * 12.) * (1.-smoothstep(.025,.08,span));
        let vein = abs(sin(dot(p,vec3f(2.1,-1.8,1.2)) + fold));
        let thread = abs(sin(dot(p,vec3f(-3.6,1.1,2.8)) - fold * 1.3));
        let main = 1. - smoothstep(.016,.26 + span,vein);
        let fine = 1. - smoothstep(.0,.092 + span,thread);
        let strength = (.68 * main + .24 * fine) * (1. - smoothstep(.035,.19,span));
        return vec2f(.98 + .19 * cloud - strength, .09 * strength);
    }
    if kind == 3u {
        let wave = checker_axis(p,footprint);
        let checker = saturate(.5 + .5 * wave.x * wave.y * wave.z);
        return vec2f(mix(.045,1.,checker),0.);
    }
    if kind == 4u {
        let axis = p * vec3f(.23,1.,1.);
        let broad = value_noise(axis * vec3f(1.,5.,5.));
        let fine = value_noise(axis * vec3f(3.,42.,42.));
        let scratches = broad * (1. - smoothstep(.08,.25,span))
            + fine * (1. - smoothstep(.009,.035,span));
        return vec2f(.93 + .44 * scratches, .31 * scratches);
    }
    return vec2f(1.,0.);
}
