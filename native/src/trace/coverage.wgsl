// Transparent films keep an exact primary-hit count in sums.w for every
// draft and raw fallback. The denoiser also needs the count after its
// ping-pong buffers replace the original sums. Reuse the guide buffer:
// octahedral normal + surface ID, albedo, depth + 11-bit count, second moment.
override transparent_film:bool=false;

fn fold_oct(p:vec2f)->vec2f {
    return (1.-abs(p.yx))*select(vec2f(-1.),vec2f(1.),p>=vec2f(0.));
}
fn encode_normal(n:vec3f)->u32 {
    if !transparent_film {return pack4x8snorm(vec4f(n,0.));}
    let p=n.xy/dot(abs(n),vec3f(1.));
    return pack4x8snorm(vec4f(select(p,fold_oct(p),n.z<0.),0.,0.));
}
fn guide_normal(guide:vec4u)->vec3f {
    let packed=unpack4x8snorm(guide.x);
    if !transparent_film {return packed.xyz;}
    let z=1.-abs(packed.x)-abs(packed.y);
    return normalize(vec3f(select(packed.xy,fold_oct(packed.xy),z<0.),z));
}
fn surface_id(guide:vec4u)->u32 {
    return select(guide.w,guide.x>>16u,transparent_film);
}
fn guide_depth(guide:vec4u)->f32 {
    return bitcast<f32>(select(guide.z,guide.z&0xfffff800u,transparent_film));
}
fn hit_count(guide:vec4u, samples:u32)->f32 {
    return f32(select(samples,guide.z&2047u,transparent_film));
}
