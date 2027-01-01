// Spatial variant of the edge-avoiding à trous filter (Dammertz et al.,
// 2010) with variance propagation inspired by Schied et al., SVGF (2017).
// The guide represents the nearest accepted primary hit across all samples.
@group(0) @binding(0) var<uniform> params: vec4u; // width, height, samples, stride
@group(0) @binding(1) var<storage,read> source: array<vec4f>;
@group(0) @binding(2) var<storage,read> guides: array<vec4u>;
@group(0) @binding(3) var<storage,read_write> destination: array<vec4f>;

const LUMA = vec3f(.2126,.7152,.0722);

fn slot(p:vec2i) -> u32 {
    return u32(p.y)*params.x + u32(p.x);
}
fn outside(p:vec2i) -> bool {
    return any(p < vec2i(0)) || any(p >= vec2i(params.xy));
}

fn moment(raw:vec4f, guide:vec4u)->f32 {
    return select(raw.w,bitcast<f32>(guide.w),transparent_film);
}

// Work in means and variance of the mean until the final write. The sign
// bit on variance flags a possible mixed-coverage silhouette sample.
fn prepare(p:vec2i, raw:vec4f, guide:vec4u) -> vec4f {
    // Estimate the color conditional on a hit. Coverage itself is never
    // denoised, even at an antialiased edge or a moving silhouette.
    let count = hit_count(guide,params.z);
    let center = raw.rgb/count;
    let y = dot(center,LUMA);
    let depth = guide_depth(guide);
    let normal = guide_normal(guide);
    let albedo = unpack4x8unorm(guide.y);
    var variance = max(moment(raw,guide)/count - y*y,0.) / max(1.,count-1.);
    if count == 1. {
        let estimate = .28*y + .012;
        variance = estimate*estimate;
    }
    var edge = false;
    var total = vec4f(0.);
    var peak = vec4f(0.);
    var runner = vec4f(0.);
    var peak_error = 0.;
    var runner_error = 0.;
    var second = 0.;
    var sum_error = 0.;
    var neighbors = 0.;
    // Leave the center out of the estimate. Trim the two brightest
    // compatible neighbors so nearby spikes cannot protect each other.
    for (var j = -2; j <= 2; j++) {
        for (var i = -2; i <= 2; i++) {
            let q = p + vec2i(i,j);
            if (i == 0 && j == 0) || outside(q) { continue; }
            let id = slot(q);
            let g = guides[id];
            let dn = guide_normal(g) - normal;
            let dz = abs(guide_depth(g) - depth);
            if surface_id(g) != surface_id(guide) || dz > .06*depth || dot(dn,dn) > .22 {
                edge = edge || (abs(i) <= 1 && abs(j) <= 1);
                continue;
            }
            let da = unpack4x8unorm(g.y) - albedo;
            if dot(da,da) > .035 { continue; }
            let sample = source[id];
            let neighbor_count = hit_count(g,params.z);
            let c = sample.rgb/neighbor_count;
            let value = vec4f(c,dot(c,LUMA));
            // Keep spikes out of both running sums. Subtracting a large
            // squared peak afterwards can erase the variance of dark taps.
            let error = max(0.,moment(sample,g)/neighbor_count - value.w*value.w)/max(1.,neighbor_count-1.);
            var kept = value;
            var kept_error = error;
            if value.w > peak.w {
                kept = runner;
                kept_error = runner_error;
                runner_error = peak_error;
                peak_error = error;
                runner = peak;
                peak = value;
            } else if value.w > runner.w {
                kept = runner;
                kept_error = runner_error;
                runner_error = error;
                runner = value;
            }
            total += kept;
            second += kept.w*kept.w;
            sum_error += kept_error;
            neighbors += 1.;
        }
    }
    var color = center;
    if neighbors >= 7. {
        let n = neighbors - 2.;
        let mean = total/n;
        let local_error = sum_error/n;
        // Remove part of the sampling noise from the estimate of scene
        // contrast. Leave room for ordinary variation in fractional opacity.
        let spread = max(second/n - mean.w*mean.w - .4*local_error,0.);
        let delta = y - mean.w;
        let limit = max(3.5*sqrt(spread),2.35*sqrt(local_error)) + .04*mean.w + .001;
        if delta > limit {
            // Repeated, low-variance emitters keep their original radiance.
            // A lone very bright path has standard error close to delta.
            let noise = sqrt(variance) / delta;
            let suspect = select(smoothstep(.35,.82,noise),1.,count == 1.);
            let retain = mix(1.,limit/delta,suspect);
            color = mix(mean.rgb,center,retain);
            variance = variance*retain*retain + (1.-retain)*(1.-retain)*local_error/n;
        }
        // Sparse paths also occur in pixels which happened to miss every
        // bright bounce. Bound the neighborhood noise floor by local light.
        variance = max(variance,min(.50*local_error,.0225*mean.w*mean.w));
    }
    return vec4f(color,select(variance,-max(variance,1e-15),edge));
}

fn smooth_pass(p:vec2i, center:vec4f, guide:vec4u) -> vec4f {
    let normal = guide_normal(guide);
    let albedo = unpack4x8unorm(guide.y);
    let depth = guide_depth(guide);
    let step_size = f32(params.w);
    let edge = center.w < 0.;
    let variance = abs(center.w);
    let rough = smoothstep(.08,.65,albedo.w);
    let normal_scale = mix(135.,45.,rough);
    let depth_scale = 1./max(1e-8,depth * step_size * max(.004,6./f32(params.y)));
    let count = hit_count(guide,params.z);
    let noise_floor = (.002 + .04*dot(center.rgb,LUMA)) * inverseSqrt(count);
    let color_scale = mix(.47,.22,rough) * (1. + (step_size-1.)*.35);
    // Separable [1,4,6,4,1] spline stencil, evaluated jointly because the
    // guide and radiance terms depend on both coordinates.
    let kernel = array<f32,3>(1.,.66666667,.16666667);
    var total = center.rgb;
    var weight_sum = 1.;
    var var_sum = variance;
    for (var j = -2; j <= 2; j++) {
        for (var i = -2; i <= 2; i++) {
            let q = p + vec2i(i,j)*i32(params.w);
            if (i == 0 && j == 0) || outside(q) { continue; }
            let id = slot(q);
            let g = guides[id];
            if surface_id(g) != surface_id(guide) { continue; }
            let tap = source[id];
            if !edge && tap.w < 0. { continue; }
            let dn = guide_normal(g) - normal;
            let material = unpack4x8unorm(g.y);
            let da = material - albedo;
            let dz = (guide_depth(g) - depth)*depth_scale;
            let geometry = dot(dn,dn)*normal_scale + dot(da,da)*120. + dz*dz;
            if geometry > 12. { continue; }
            // Transfer nearby diffuse illumination to the center tint while
            // leaving the view-dependent color of glossy reflections alone.
            let rgb = tap.rgb * mix(vec3f(1.),(albedo.rgb+.07)/(material.rgb+.07),rough);
            let delta = center.rgb - rgb;
            let luminance = dot(delta,LUMA);
            let signal = mix(luminance*luminance,dot(delta*delta,LUMA),.30);
            let uncertainty = variance + abs(tap.w) + noise_floor*noise_floor;
            let w = kernel[abs(i)] * kernel[abs(j)] *
                exp2(-geometry - color_scale*signal/uncertainty);
            total += w*rgb;
            weight_sum += w;
            var_sum += w*w*abs(tap.w);
        }
    }
    let estimate = total/weight_sum;
    // At a silhouette, allow extra smoothing only where the filtered
    // estimate agrees with this pixel within its measured standard error.
    let shift = estimate-center.rgb;
    let agreement = 1.-smoothstep(.2,1.,dot(shift*shift,LUMA)/(variance+1e-15));
    let strength = select(1.,(.24+.34*agreement)/step_size,edge);
    let color = mix(center.rgb,estimate,strength);
    // Coarser passes reuse partially overlapping support.
    let filtered = max(var_sum/(weight_sum*weight_sum),select(.31,.19,params.w==1u)*variance);
    let error = mix(variance,filtered,strength);
    if params.w == 4u {
        let n = count;
        if transparent_film {return vec4f(color*n,n);}
        let y = dot(color,LUMA);
        return vec4f(color*n,n*y*y + (n-1.)*error);
    }
    return vec4f(color,select(error,-max(error,1e-15),edge));
}

@compute @workgroup_size(8,8)
fn reconstruct(@builtin(global_invocation_id) id:vec3u) {
    if any(id.xy >= params.xy) { return; }
    let p = vec2i(id.xy);
    let index = slot(p);
    let guide = guides[index];
    let pixel = source[index];
    if surface_id(guide) == 0u {
        destination[index] = pixel;
    } else if params.w == 0u {
        destination[index] = prepare(p,pixel,guide);
    } else {
        destination[index] = smooth_pass(p,pixel,guide);
    }
}
