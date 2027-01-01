struct LocalLight {
    position_radius2: vec4f,
    intensity_outer: vec4f,
    direction_inner: vec4f,
    shadow: vec4f, // first layer, layer count, frustum slope, near distance
}
struct Frame {
    view_proj: mat4x4f,
    ray_basis: mat4x4f,
    light_proj: mat4x4f,
    eye: vec4f,        // camera origin and orbit distance
    sun: vec4f,        // direction to light, irradiance
    world: vec4f,      // clear RGB, ambient radiance
    effects: vec4f,    // exposure multiplier, bloom, fog, grid
    lens: vec4f,       // aperture amount, axial focus distance, vignette
    shadow: vec4f,     // world units per texel, depth span, tan(sun radius), AO radius
    light_count: vec4u,
    lights: array<LocalLight,8>,
    environment: vec4f,
    diffuse: array<vec4f,9>,
    shadow_filter: vec4f, // rotation, shadow index + half the light phase, sun filter limit
    contact: vec4f, // ambient occlusion strength, spare
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var shadows: texture_depth_2d;
@group(0) @binding(2) var pcf: sampler_comparison;
@group(0) @binding(3) var hdr: texture_2d<f32>;
@group(0) @binding(4) var linear_filter: sampler;
@group(0) @binding(5) var glow: texture_2d<f32>;
@group(0) @binding(6) var local_depth: texture_depth_2d_array;
@group(0) @binding(7) var<uniform> local_views: array<mat4x4f,48>;
@group(0) @binding(8) var<uniform> local_layer: vec4u;
@group(0) @binding(9) var opaque_samples: texture_multisampled_2d<f32>;
@group(0) @binding(10) var color_weight: texture_multisampled_2d<f32>;
@group(0) @binding(11) var optical_weight: texture_multisampled_2d<f32>;
@group(0) @binding(12) var<uniform> bloom_taps: array<vec4f,17>;
@group(0) @binding(13) var panorama: texture_2d<f32>;
@group(0) @binding(14) var panorama_filter: sampler;
@group(0) @binding(15) var active_mask: texture_2d<f32>;
@group(0) @binding(16) var film_coverage: texture_2d<f32>;
@group(1) @binding(0) var albedo_image: texture_2d<f32>;
@group(1) @binding(1) var tile_sampler: sampler;
@group(1) @binding(2) var finish_image: texture_2d<f32>;

struct Vertex {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(2) x: vec4f,
    @location(3) y: vec4f,
    @location(4) z: vec4f,
    @location(5) origin: vec4f,
    @location(6) nx: vec4f,
    @location(7) ny: vec4f,
    @location(8) nz: vec4f,
    @location(9) albedo: vec4f,   // linear RGB, emission
    @location(10) surface: vec4f, // roughness, metallic or -IOR, smoothing + 2 * mapped finish, selection
    @location(11) pattern: vec4f, // kind, frequency, contrast, opacity
}
// The center may lie outside a thin triangle that covers one MSAA
// sample. Shade at a covered position but differentiate the center
// interpolant for flat normals, keeping the pixel grid regular.
struct Pixel {
    @builtin(position) clip: vec4f,
    @location(0) @interpolate(perspective,centroid) world: vec3f,
    @location(1) @interpolate(perspective,centroid) normal: vec3f,
    @location(2) @interpolate(flat) albedo: vec4f,
    @location(3) @interpolate(flat) surface: vec4f,
    @location(4) object_position: vec3f,
    @location(5) @interpolate(flat) pattern: vec3f,
    @location(6) uv: vec2f,
    @location(9) center: vec3f,
    @location(7) @interpolate(flat) alpha: vec4f, // coverage, cutoff, texture alpha, glass thickness / distance
}
fn world_position(v: Vertex) -> vec4f {
    return mat4x4f(v.x, v.y, v.z, v.origin) * vec4f(v.position, 1.);
}
@vertex fn cast_shadow(v: Vertex) -> @builtin(position) vec4f {
    return frame.light_proj * world_position(v);
}
@vertex fn cast_local(v: Vertex) -> @builtin(position) vec4f {
    return local_views[local_layer.x] * world_position(v);
}
fn project_mesh(v: Vertex, uv: vec2f) -> Pixel {
    let world = world_position(v);
    let n = mat3x3f(v.nx.xyz, v.ny.xyz, v.nz.xyz) * v.normal;
    return Pixel(frame.view_proj * world, world.xyz, n, v.albedo, v.surface, v.position, v.pattern.xyz, uv, world.xyz,
        vec4f(v.pattern.w,v.nx.w,v.ny.w,v.nz.w));
}
@vertex fn project(v: Vertex) -> Pixel {
    return project_mesh(v,vec2f(0.));
}
@vertex fn project_textured(v: Vertex, @location(12) uv: vec2f) -> Pixel {
    return project_mesh(v,uv);
}

// Only colored meshes interpolate this extra stream. Centroid sampling keeps
// the linear multiplier inside the triangle at partially covered MSAA pixels.
struct ColoredPixel {
    @builtin(position) clip: vec4f,
    @location(0) @interpolate(perspective,centroid) world: vec3f,
    @location(1) @interpolate(perspective,centroid) normal: vec3f,
    @location(2) @interpolate(flat) albedo: vec4f,
    @location(3) @interpolate(flat) surface: vec4f,
    @location(4) object_position: vec3f,
    @location(5) @interpolate(flat) pattern: vec3f,
    @location(6) uv: vec2f,
    @location(9) center: vec3f,
    @location(7) @interpolate(flat) alpha: vec4f,
    @location(8) @interpolate(perspective,centroid) tint: vec4f,
}
fn with_tint(p: Pixel, color: vec4f) -> ColoredPixel {
    return ColoredPixel(p.clip,p.world,p.normal,p.albedo,p.surface,p.object_position,
        p.pattern,p.uv,p.center,p.alpha,color);
}
fn tinted(p: ColoredPixel) -> Pixel {
    let color = saturate(p.tint);
    return Pixel(p.clip,p.world,p.normal,vec4f(p.albedo.rgb*color.rgb,p.albedo.w),
        p.surface,p.object_position,p.pattern,p.uv,p.center,vec4f(p.alpha.x*color.a,p.alpha.yzw));
}
@vertex fn project_color(v: Vertex, @location(13) color: vec4f) -> ColoredPixel {
    return with_tint(project_mesh(v,vec2f(0.)),color);
}
@vertex fn project_color_textured(v: Vertex, @location(12) uv: vec2f,
                                  @location(13) color: vec4f) -> ColoredPixel {
    return with_tint(project_mesh(v,uv),color);
}

@vertex fn project_edge(v: Vertex) -> @builtin(position) vec4f {
    var p = frame.view_proj * world_position(v);
    // Tiny offset in clip space to avoid fighting the filled triangles.
    p.z -= 1.5e-6 * p.w;
    return p;
}
@fragment fn edge() -> @location(0) vec4f {
    return vec4f(.012, .018, .026, 1.);
}

// Evenly spaced samples on a golden-angle spiral, ordered from centre out.
const DISK = array<vec2f, 16>(
    vec2f(.177, 0), vec2f(-.226,.207), vec2f(.035,-.394), vec2f(.285,.371),
    vec2f(-.522,-.092), vec2f(.495,-.315), vec2f(-.166,.616), vec2f(-.316,-.608),
    vec2f(.685,.250), vec2f(-.712,.294), vec2f(.343,-.734), vec2f(.254,.809),
    vec2f(-.765,-.444), vec2f(.897,-.197), vec2f(-.548,.780), vec2f(-.126,-.976)
);

// Match the face order used to render point lights. The selected face has
// extra room beyond its 90 degree field for taps near cube boundaries.
fn cube_face(direction: vec3f) -> u32 {
    let a = abs(direction);
    if a.x >= a.y && a.x >= a.z { return select(0u,1u,direction.x < 0.); }
    if a.y >= a.z { return select(2u,3u,direction.y < 0.); }
    return select(4u,5u,direction.z < 0.);
}

fn shadow_tap(i: u32) -> vec2f {
    let r = frame.shadow_filter.xy;
    return mat2x2f(r, vec2f(-r.y,r.x)) * DISK[i];
}

// At eight or more accumulated samples, each pass takes half the disk.
// Four-sample exports and the interactive viewport retain every tap.
fn shadow_stride() -> u32 {
    return select(1u, 2u, frame.light_count.z >= 8u);
}

fn local_visibility(source: LocalLight, point: vec3f, n: vec3f) -> f32 {
    let ray_from_light = point - source.position_radius2.xyz;
    var layer = i32(source.shadow.x);
    if source.shadow.y > 1. {
        layer += i32(cube_face(ray_from_light));
    }
    let projection = local_views[layer];
    let q = projection * vec4f(point,1.);
    if q.w <= 0. || q.z <= 0. || q.z >= q.w { return 1.; }
    let uv = (q.xy / q.w) * vec2f(.5,-.5) + .5;
    let dim = vec2f(textureDimensions(local_depth));
    let slope = source.shadow.z;
    let near_plane = source.shadow.w;
    let texel = 2. * slope * q.w / dim.x;
    let depth = q.z / q.w - .3 * texel * near_plane / (q.w*q.w);
    // Inverse depth is affine over the receiver plane. Correct the comparison
    // at each tap so the plane itself does not become a wide blocker.
    let projected_n = (projection * vec4f(n,0.)).xy * slope;
    let distance_to_plane = max(-dot(n,ray_from_light), .12*q.w);
    let gradient = projected_n * vec2f(1.,-1.) *
        (2. * slope * near_plane / (dim.x * distance_to_plane));
    let radius = sqrt(source.position_radius2.w) / texel;
    let search = min(9.,radius);
    var separation = 0.;
    var count = 0.;
    let first = u32(frame.shadow_filter.z);
    let stride = shadow_stride();
    for (var i=first; i<16u; i+=2u*stride) {
        let pos = clamp(uv*dim + shadow_tap(i)*search, vec2f(0.),dim-1.);
        let reference = depth + dot(gradient,floor(pos)+.5-uv*dim);
        let dz = reference - textureLoad(local_depth,vec2i(pos),layer,0);
        if dz > 0. {
            separation += dz * q.w / near_plane;
            count += 1.;
        }
    }
    let width = clamp(radius * separation / max(count,1.),.85,8.);
    var sum = 0.;
    for (var i=first; i<16u; i+=stride) {
        let tap = shadow_tap(i)*width;
        sum += textureSampleCompareLevel(local_depth,pcf,uv+tap/dim,layer,depth+dot(gradient,tap));
    }
    return sum * (f32(stride)/16.);
}

// Percentage-closer soft shadows. Estimate blocker separation in light space
// before filtering so shadow edges tighten where objects meet the ground.
fn visibility(point: vec3f, n: vec3f, nl: f32) -> f32 {
    if frame.light_count.w == 0u { return 1.; }
    let world_step = frame.shadow.x;
    let offset = world_step * (1. - nl) * 1.3;
    let q = frame.light_proj * vec4f(point + n * offset, 1.);
    let uv = q.xy * vec2f(.5, -.5) + .5;
    if any(uv < vec2f(0.)) || any(uv > vec2f(1.)) || q.z < 0. || q.z > 1. {
        return 1.;
    }
    let dim = vec2f(textureDimensions(shadows));
    let depth = q.z - 0.16 * world_step / frame.shadow.y;
    let projected_n = frame.light_proj * vec4f(n,0.);
    let gradient = projected_n.xy * vec2f(1.,-1.) * (.5 * dim.x * world_step * world_step)
        / (frame.shadow.y * max(nl, .15));
    var count = 0.;
    var gap = 0.;
    let first = u32(frame.shadow_filter.z);
    let stride = shadow_stride();
    let search = 1.2 * frame.shadow_filter.w;
    for (var i = first; i < 16u; i+=stride) {
        let pos = clamp(uv * dim + shadow_tap(i) * search, vec2f(0.), dim - 1.);
        let reference = depth + dot(gradient, floor(pos) + .5 - uv * dim);
        let dz = (reference - textureLoad(shadows, vec2i(pos), 0)) * frame.shadow.y;
        if dz > 2. * world_step {
            count += 1.;
            gap += dz;
        }
    }
    let radius = clamp(gap * frame.shadow.z / (max(count, 1.) * world_step), 1., frame.shadow_filter.w);
    // The comparison filter shares a depth across four neighbors.
    // Offset by a fraction of the receiver slope across one texel.
    let receiver = depth - .85 * (abs(gradient.x) + abs(gradient.y));
    var sum = 0.;
    for (var i = first; i < 16u; i+=stride) {
        let tap = shadow_tap(i) * radius;
        sum += textureSampleCompareLevel(shadows, pcf, uv + tap / dim, receiver + dot(gradient,tap));
    }
    return sum * (f32(stride)/16.);
}

// Kulla–Conty multiple scattering with the first bounce excluded.
// Schlick's grazing term has a cosine-weighted average of 1/21.
fn ggx_return(f0:vec3f, mean_loss:f32) -> vec3f {
    let f = f0 + (1. - f0) / 21.;
    return f*f*(1.-mean_loss)/(1.-f*mean_loss);
}

// Redistribute the missing energy along the reflection lobe. Both
// incident and outgoing directions use the same weight for reciprocity.
// For unit Fresnel the target is w(v) integral[K(v,l) w(l)] = loss(v),
// with K the Smith GGX response times N.L. Fit to numerical solutions at
// 25 roughnesses and 129 cosines. See reference/README.md for the grid.
fn return_weight(mu:f32, rough:f32) -> f32 {
    let a = rough * rough;
    let t = mu / (mu + a);
    let x = 2.*t - 1.;
    let y = 2.*a - 1.;
    let p = vec4f(2.659812779,1.687459178,.589305092,1.273568153) + y*(
        vec4f(2.229250117,.983593702,-.519691883,.268888044) +
        y*vec4f(1.124680188,.673427944,-1.055711846,-.881881916));
    let q = vec4f(1.,.014247594,.290469762,1.186176781) + y*(
        vec4f(-.009304092,-.858109598,-1.026058087,-.219110024) +
        y*vec4f(-.175513920,-.186849278,-.071342233,-.115050997));
    let row = vec4f(1.,x,x*x,x*x*x);
    return t*(1.-t)*dot(p,row)/dot(q,row);
}

// Empirical dielectric return for a rough interface. It vanishes in
// the mirror limit and is bounded by .016 for roughness in [0,1].
// Subtract the same energy from the diffuse substrate on both paths.
fn coat_return(rough: f32) -> f32 {
    let a = rough * rough;
    return .032 * (a*a) / (1. + a*a);
}

// Local lights may query these terms dozens of times per pixel.
// Warp both axes to resolve near-grazing rays on polished materials.
// Center sampling at the two endpoints avoids wrapping the linear sampler.
@group(0) @binding(17) var response: texture_2d<f32>;
@fragment fn coefficients(@builtin(position) pixel: vec4f)->@location(0) vec2f {
    let p=(pixel.xy-.5)/255.;
    let r=.06+.94*p.y*p.y;
    let mu=p.x*r/(1.+r-p.x);
    let e=bsdf_albedo(mu,r);
    return vec2f(return_weight(mu,r),bsdf_transmit(e)-coat_return(r)*e.x);
}
fn directional(mu:f32,r:f32)->vec2f {
    let cosine=saturate(mu);
    let x=cosine*(1.+r)/(cosine+r);
    let uv=(vec2f(x,sqrt(max(0.,(r-.06)/.94)))*255.+.5)/256.;
    return textureSampleLevel(response,panorama_filter,uv,0.).xy;
}
struct SurfaceLight {
    diffuse: vec3f,
    environment: vec3f,
    f0: vec3f,
    secondary: vec3f,
    roughness: f32,
    transmission: f32,
    mean_transmission: f32,
}
fn surface_light(nv: f32, rough: f32, color: vec3f, metal: f32, glass: bool) -> SurfaceLight {
    if glass {
        let r = (-metal-1.) / (1.-metal);
        return SurfaceLight(vec3f(0.),vec3f(0.),vec3f(r*r),vec3f(0.),rough,0.,1.);
    }
    let e = bsdf_albedo(min(nv,1.),rough);
    let avg = bsdf_average(rough);
    let tint = saturate(color);
    let f0 = mix(vec3f(.04),tint,metal);
    let extra = coat_return(rough);
    let tv = bsdf_transmit(e) - extra * e.x;
    let return_f = mix(vec3f(extra),ggx_return(tint,avg.x),metal);
    let secondary = return_f * return_weight(min(nv,1.),rough);
    let specular = f0*(1.-e.x) + (1.-f0)*e.y + return_f*e.x;
    return SurfaceLight(color*(1.-metal),specular,f0,secondary,rough,tv,bsdf_transmit(avg)-extra*avg.x);
}

fn reflectance(n: vec3f, v: vec3f, l: vec3f, nl: f32, nv: f32,
               lobes: SurfaceLight, rough: f32, sun: bool) -> vec3f {
    let h = normalize(l + v + vec3f(1e-8));
    let nh = saturate(dot(n,h));
    let vh = saturate(dot(v,h));
    let a = rough * rough;
    let a2 = a * a;

    // GGX distribution, height-correlated Smith masking and Schlick Fresnel.
    let pi = 3.14159265;
    let d = nh * nh * (a2 - 1.) + 1.;
    var distribution = a2 / (pi * d * d);
    if sun {
        // Approximate the sun in half-vector space by an equal-area disk.
        // Reflection halves the angular radius at normal incidence. The
        // Jacobian 1/(4 V.H) stretches that area toward grazing angles.
        // Integrate GGX over the disk with N.H fixed in the width term.
        // Use the conjugate outside the rim to avoid subtracting near equals.
        let radius2 = frame.shadow.z * frame.shadow.z * .25 / max(vh,.2);
        let b = d - radius2;
        let k = max(nh * nh, 1e-5);
        let distance = sqrt(b*b + 4. * a2 * k * radius2);
        if b >= 0. {
            distribution = 2. * a2 / (pi * distance * (distance + b));
        } else {
            distribution = (1. - b / distance) / (2. * pi * radius2 * k);
        }
    }
    // The minimum N.V and roughness already keep the denominator
    // above 3.6e-7. A larger floor dims grazing reflections.
    let masking = .5 / max(nl * sqrt(nv * nv * (1. - a2) + a2)
                         + nv * sqrt(nl * nl * (1. - a2) + a2), 1e-8);
    // Direct Fresnel depends on the half vector of this particular
    // light. Keep the compensation symmetric under a view/light swap.
    let grazing = pow(1.-vh,5.);
    let fresnel = lobes.f0 + (1.-lobes.f0)*grazing;
    let lobe = distribution*masking;
    // Account for the original surface roughness even when the light
    // disk broadens the highlight. Sunlight uses the analytic fit.
    var specular = fresnel;
    var tl: f32;
    if sun {
        if any(lobes.secondary > vec3f(0.)) {
            specular += lobes.secondary * return_weight(min(nl,1.),lobes.roughness);
        }
        if all(lobes.diffuse==vec3f(0.)) {return lobe*specular;}
        let incoming_e=bsdf_albedo(min(nl,1.),lobes.roughness);
        tl = bsdf_transmit(incoming_e)-coat_return(lobes.roughness)*incoming_e.x;
    } else {
        let incoming = directional(nl,lobes.roughness);
        specular += lobes.secondary*incoming.x;
        tl = incoming.y;
    }
    let tv = lobes.transmission;
    // Normalize the product of the two transmission terms by its
    // cosine-weighted mean. Bound the result by the geometric mean.
    let base = min(sqrt(tv*tl),tv*tl/lobes.mean_transmission);
    return lobes.diffuse*(base/pi)+specular*lobe;
}


// Take UV derivatives before branching. The sampler derives its mip from
// the finish image's own dimensions, independent of the albedo resolution.
fn mapped_finish(p: Pixel) -> Pixel {
    let dx = dpdx(p.uv);
    let dy = dpdy(p.uv);
    if p.surface.z < 2. { return p; }
    let factors = textureSampleGrad(finish_image,tile_sampler,p.uv,dx,dy).gb;
    var result = p;
    result.surface.x *= factors.x;
    if p.surface.y >= 0. { result.surface.y *= factors.y; }
    result.surface.z -= 2.;
    return result;
}
@fragment fn shade(p: Pixel) -> @location(0) vec4f {
    return shade_surface(p,p.albedo.rgb);
}
@fragment fn shade_textured(p: Pixel) -> @location(0) vec4f {
    let texel = textureSample(albedo_image,tile_sampler,p.uv);
    return shade_surface(mapped_finish(p),p.albedo.rgb * texel.rgb);
}
@fragment fn shade_color(input: ColoredPixel) -> @location(0) vec4f {
    let p = tinted(input);
    return shade_surface(p,p.albedo.rgb);
}
@fragment fn shade_color_textured(input: ColoredPixel) -> @location(0) vec4f {
    let p = tinted(input);
    return shade_surface(mapped_finish(p),p.albedo.rgb * textureSample(albedo_image,tile_sampler,p.uv).rgb);
}
fn facing_normal(p: Pixel, v: vec3f) -> vec3f {
    let face = cross(dpdy(p.center), dpdx(p.center));
    let use_normals = p.surface.z > .5 && dot(p.normal, p.normal) > 1e-12;
    let n = normalize(select(face, p.normal, use_normals));
    return select(-n, n, dot(v,n) >= 0.);
}
fn surface_finish(p: Pixel, base_color: vec3f) -> vec4f {
    var color = base_color;
    var roughness = p.surface.x;
    let coords = p.object_position * p.pattern.y;
    let footprint = fwidth(coords);
    if p.pattern.x > 0. && p.pattern.z > 0. {
        let detail = finish(u32(p.pattern.x),coords,footprint);
        color = saturate(color * mix(1.,detail.x,p.pattern.z));
        roughness += detail.y * p.pattern.z;
    }
    return vec4f(color,clamp(roughness, .06, 1.));
}
fn panorama_level(d:vec3f,level:f32)->vec3f{
    let uv=panorama_uv(panorama_axis(d,frame.environment));
    return textureSampleLevel(panorama,panorama_filter,uv,level).rgb*frame.environment.z;
}
fn irradiance(normal:vec3f)->vec3f{
    let n=panorama_axis(normal,frame.environment);
    let terms=array<f32,9>(1.,n.x,n.y,n.z,n.x*n.y,n.y*n.z,3.*n.z*n.z-1.,n.x*n.z,n.x*n.x-n.y*n.y);
    var total=vec3f(0.);
    for(var i=0u;i<9u;i++){total+=frame.diffuse[i].rgb*terms[i];}
    return max(total,vec3f(0.))*frame.environment.z;
}
fn environment_color(d:vec3f,roughness:f32)->vec3f{
    // On a 2:1 map the last three mips have fewer than four rows. The
    // roughness-one prefilter is cosine weighted, so use the diffuse SH
    // along the reflected ray instead of losing sky/ground separation.
    let last=f32(textureNumLevels(panorama)-1u);
    let limit=max(last-3.,0.);
    let level=roughness*last;
    if level<=limit {return panorama_level(d,level);}
    let broad=irradiance(d);
    if roughness>=1. {return broad;}
    return mix(panorama_level(d,limit),broad,(level-limit)/(last-limit));
}
struct Backdrop {
    @builtin(position) position:vec4f,
    @location(0) axis:vec3f,
}
@vertex fn panorama_vertex(@builtin(vertex_index) i:u32)->Backdrop{
    let xy=vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.;
    return Backdrop(vec4f(xy,0.,1.),(frame.ray_basis*vec4f(xy,0.,1.)).xyz);
}
@fragment fn panorama_background(p:Backdrop)->@location(0) vec4f{
    return vec4f(min(vec3f(65000.),panorama_level(normalize(p.axis),0.)),0.);
}
struct Shading {
    light: vec4f,
    transmission: vec3f,
}
fn shade_surface(p: Pixel, base_color: vec3f) -> vec4f {
    return shade_material(p,base_color,false).light;
}
fn shade_material(p: Pixel, base_color: vec3f, glass: bool) -> Shading {
    let to_eye = frame.eye.xyz - p.world;
    let v = normalize(to_eye);
    let n = facing_normal(p,v);
    let l = frame.sun.xyz;
    let nl = saturate(dot(n,l));
    let nv = max(dot(n,v), 1e-4);
    let metal = p.surface.y;
    let material = surface_finish(p,base_color);
    let color = material.rgb;
    let rough = material.a;
    let lobes = surface_light(nv,rough,color,metal,glass);
    var direct = vec3f(0.);
    if nl > 0. && frame.sun.w > 0. {
        let brdf = reflectance(n,v,l,nl,nv,lobes,rough,true);
        direct = brdf * (nl * frame.sun.w * visibility(p.world, n, nl));
    }
    // Keep the full disk on polished silhouettes and across rapid
    // normal changes. At grazing angles or above about 0.1 radians
    // per pixel a moving glint can miss an entire group of taps.
    let dx_n=dpdx(p.normal);
    let dy_n=dpdy(p.normal);
    let variation=select(0.,dot(dx_n,dx_n)+dot(dy_n,dy_n),p.surface.z>.5);
    let split=frame.light_count.z>=8u && (rough>=.36 || (nv>.2 && variation<.01));
    for (var i = 0u; i < frame.light_count.x; i++) {
        let source = frame.lights[i];
        let offset = source.position_radius2.xyz - p.world;
        let d2 = max(dot(offset,offset), 1e-8);
        let incoming = offset * inverseSqrt(d2);
        let cosine = dot(n,incoming);
        let radius2 = source.position_radius2.w;
        let spread = select(0.,sqrt(min(radius2/d2, 1.)),frame.light_count.y!=0u);
        if cosine <= -spread { continue; }
        var beam = 1.;
        if source.intensity_outer.w >= 0. {
            let alignment = dot(-incoming,source.direction_inner.xyz);
            beam = smoothstep(source.intensity_outer.w,source.direction_inner.w,alignment);
            if beam <= 0. { continue; }
        }
        if source.shadow.y > 0. {
            beam *= local_visibility(source,p.world,n);
            if beam <= 0. { continue; }
        }
        // Integrate the projected disk when a source subtends a visible solid
        // angle. Distant lights use a single sample. For the disk, divide by
        // the axial cosine to convert projected area to solid angle.
        let distance_term = select(d2+radius2,max(d2,radius2),frame.light_count.y!=0u);
        let flux = source.intensity_outer.rgb * (beam / distance_term);
        if spread < .035 {
            if cosine > 0. {
                direct += reflectance(n,v,incoming,cosine,nv,lobes,rough,false) * flux * cosine;
            }
            continue;
        }
        let ref_axis = select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(incoming.y)>.9999);
        let tangent = normalize(cross(incoming,ref_axis));
        let bitangent = cross(incoming,tangent);
        // Integrate opposite directions together. Each pair shares a
        // radius and projects to the same distance along the light axis.
        let sampled_rough = max(rough,sqrt(spread*.18));
        var energy = vec3f(0.);
        // Split passes alternate axes on the inner ring and diagonals on the outer.
        let alt=fract(frame.shadow_filter.z) > 0.;
        let pairs=select(4u,2u,split);
        for (var j=0u; j<pairs; j++) {
            let second=select(j%2u!=0u,alt,split);
            let outer=select(j>=2u,j!=0u,split);
            let dy=select(bitangent,-bitangent,second);
            let basis=select(.5*select(tangent,bitangent,second),.612*(tangent+dy),outer);
            let side=spread*basis;
            let radius=spread*select(.5,.612,outer);
            let axial=sqrt(1.-radius*radius*select(1.,2.,outer));
            let along=incoming*axial;
            let a=along+side;
            let b=along-side;
            let na=saturate(dot(n,a));
            let nb=saturate(dot(n,b));
            energy += reflectance(n,v,a,na,nv,lobes,sampled_rough,false)*(na/axial);
            energy += reflectance(n,v,b,nb,nv,lobes,sampled_rough,false)*(nb/axial);
        }
        direct += energy * flux / f32(pairs*2u);
    }
    var env_f = lobes.environment;
    var transmission = vec3f(0.);
    if glass {
        // Viewport approximation: straight-through background, unpolarized
        // Fresnel reflections and absorption over a nominal slab. Only the
        // path tracer follows refracted rays and measures actual travel.
        let ior = -metal;
        let ci = min(nv,1.);
        let ct = sqrt(max(0.,1.-(1.-ci*ci)/(ior*ior)));
        let rs = (ci-ior*ct)/(ci+ior*ct);
        let rp = (ior*ci-ct)/(ior*ci+ct);
        let fresnel = select(.5*(rs*rs+rp*rp),0.,ior==1.);
        if ior==1. { direct=vec3f(0.); }
        env_f = vec3f(fresnel);
        let path = max(p.alpha.w,1e-6)/max(ct,.1);
        transmission = (1.-fresnel)*pow(saturate(color),vec3f(path));
    }
    let matte=lobes.diffuse*lobes.transmission;
    var indirect=(matte+env_f)*frame.world.w;
    if frame.environment.z>=0.{
        indirect=matte*irradiance(n)+env_f*environment_color(reflect(-v,n),rough);
    }
    let radiance = direct + indirect + color * p.albedo.w;
    // Negative distance tags visible samples of the selected object.
    let light = vec4f(min(radiance, vec3f(65000.)), length(to_eye) * (1. - 2. * p.surface.w));
    return Shading(light,transmission);
}

fn coverage(p:Pixel,texel:vec4f)->f32{
    let alpha=p.alpha.x*select(1.,texel.a,p.alpha.z>.5);
    return select(alpha,select(0.,1.,alpha>=p.alpha.y),p.alpha.y>=0.);
}

// This mask runs only for multi-selection, with the scene depth read-only.
// Follow the same alpha test as shaded geometry, including vertex colors.
fn active_sample(p:Pixel,texel:vec4f)->f32{
    if coverage(p,texel)<=0. {discard;}
    return 1.;
}
@fragment fn active_plain(p:Pixel)->@location(0) f32{
    return active_sample(p,vec4f(1.));
}
@fragment fn active_textured(p:Pixel)->@location(0) f32{
    return active_sample(p,textureSample(albedo_image,tile_sampler,p.uv));
}
@fragment fn active_color(p:ColoredPixel)->@location(0) f32{
    return active_sample(tinted(p),vec4f(1.));
}
@fragment fn active_color_textured(p:ColoredPixel)->@location(0) f32{
    return active_sample(tinted(p),textureSample(albedo_image,tile_sampler,p.uv));
}
fn cutout(p:Pixel,texel:vec4f)->vec4f{
    let light=shade_surface(p,p.albedo.rgb*texel.rgb);
    if coverage(p,texel)<1. {discard;}
    return light;
}
@fragment fn mask_plain(p:Pixel)->@location(0) vec4f{
    return cutout(p,vec4f(1.));
}
@fragment fn mask_textured(p:Pixel)->@location(0) vec4f{
    return cutout(mapped_finish(p),textureSample(albedo_image,tile_sampler,p.uv));
}
@fragment fn mask_color(p:ColoredPixel)->@location(0) vec4f {
    return cutout(tinted(p),vec4f(1.));
}
@fragment fn mask_color_textured(p:ColoredPixel)->@location(0) vec4f {
    return cutout(mapped_finish(tinted(p)),textureSample(albedo_image,tile_sampler,p.uv));
}

struct Layer {
    @location(0) accumulation:vec4f,
    @location(1) moments:vec4f, // red depth, selected weight, green and blue depths
}
fn layer(p:Pixel,texel:vec4f)->Layer{
    let glass=p.surface.y<0.;
    let shading=shade_material(p,p.albedo.rgb*texel.rgb,glass);
    let alpha=coverage(p,texel);
    if alpha<=0. || (!glass && alpha>=1.) {discard;}
    var rgb=shading.light.rgb;
    var depths:vec3f;
    var thickness:f32;
    if glass {
        // Coverage masks the whole interface, independent of its transmission.
        // Additive log depths give the product of RGB transmission over layers.
        let t=mix(vec3f(1.),shading.transmission,alpha);
        depths=-log2(max(t,vec3f(1e-6)));
        thickness=(depths.r+depths.g+depths.b)/3.;
        if thickness==0. && all(rgb==vec3f(0.)) && p.surface.w==0. {discard;}
        // Undo the scalar weighting of reflected light for a single interface.
        // Keep a finite weight even for selected, index-matched clear glass.
        thickness=max(thickness,.001);
        rgb*=alpha/(1.-exp2(-thickness));
    } else {
        thickness=-log2(1.-alpha);
        depths=vec3f(thickness);
    }
    // Optical depth times an inverse cubic distance falloff. Normalize by
    // camera scale to preserve ordering under changes of scene units.
    let k=1.+min(2.*abs(shading.light.a)/frame.eye.w,20.);
    let weight=thickness/(k*k*k);
    return Layer(vec4f(min(vec3f(65000.),rgb*weight),weight),vec4f(depths.r,weight*p.surface.w,depths.gb));
}
@fragment fn blend_plain(p:Pixel)->Layer{
    return layer(p,vec4f(1.));
}
@fragment fn blend_textured(p:Pixel)->Layer{
    return layer(mapped_finish(p),textureSample(albedo_image,tile_sampler,p.uv));
}
@fragment fn blend_color(p:ColoredPixel)->Layer {
    return layer(tinted(p),vec4f(1.));
}
@fragment fn blend_color_textured(p:ColoredPixel)->Layer {
    return layer(mapped_finish(tinted(p)),textureSample(albedo_image,tile_sampler,p.uv));
}

@fragment fn resolve_samples(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    let at=vec2i(pixel.xy);
    let a=textureLoad(opaque_samples,at,0)+textureLoad(opaque_samples,at,1);
    let b=textureLoad(opaque_samples,at,2)+textureLoad(opaque_samples,at,3);
    return (a+b)*.25;
}
@fragment fn resolve_layers(@builtin(position) pixel:vec4f)->@location(0) vec4f{
    return composite_layers(pixel,false);
}
@fragment fn resolve_glass(@builtin(position) pixel:vec4f)->@location(0) vec4f{
    return composite_layers(pixel,true);
}

// An opaque depth tag means this sample is covered regardless of any
// transparent material in front. An empty camera ray has a zero tag.
@fragment fn coverage_opaque(@builtin(position) pixel:vec4f)->@location(0) vec2f{
    let count=i32(textureNumSamples(opaque_samples));
    var covered=0.;
    for(var i=0;i<count;i++){
        covered+=select(0.,1.,textureLoad(opaque_samples,vec2i(pixel.xy),i).a!=0.);
    }
    return vec2f(covered/f32(count));
}
fn layer_coverage(at:vec2i,glass:bool)->vec2f{
    let count=i32(textureNumSamples(opaque_samples));
    var total=vec2f(0.);
    for(var i=0;i<count;i++){
        if textureLoad(opaque_samples,at,i).a!=0. {
            total+=vec2f(1.);
        } else {
            let d=textureLoad(optical_weight,at,i);
            var a=1.-exp2(-d.x);
            if glass {
                // A scalar matte cannot encode wavelength-dependent tint.
                a=dot(vec3f(1.)-exp2(-d.xzw),vec3f(.2126,.7152,.0722));
            }
            total+=vec2f(saturate(a),select(0.,1.,a>0.));
        }
    }
    return total/f32(count);
}
@fragment fn coverage_layers(@builtin(position) pixel:vec4f)->@location(0) vec2f{
    return layer_coverage(vec2i(pixel.xy),false);
}
@fragment fn coverage_glass(@builtin(position) pixel:vec4f)->@location(0) vec2f{
    return layer_coverage(vec2i(pixel.xy),true);
}

fn composite_layers(pixel:vec4f,glass:bool)->vec4f{
    let at=vec2i(pixel.xy);
    let count=i32(textureNumSamples(opaque_samples));
    var sum=vec4f(0.);
    for(var i=0;i<count;i++){
        let base=textureLoad(opaque_samples,at,i);
        let acc=textureLoad(color_weight,at,i);
        if acc.a<=0.{sum+=base; continue;}
        let m=textureLoad(optical_weight,at,i);
        var thickness=m.x;
        var visibility=exp2(-thickness);
        var rgb=mix(min(acc.rgb/acc.a,vec3f(65000.)),base.rgb,visibility);
        if glass {
            let transmission=exp2(-m.xzw);
            thickness=max((m.x+m.z+m.w)/3.,.001);
            let ratio=(1.-exp2(-thickness))/acc.a;
            rgb=min(acc.rgb*ratio+base.rgb*transmission,vec3f(65000.));
            visibility=dot(transmission,vec3f(.2126,.7152,.0722));
        }
        // Invert the weighting curve to obtain one depth for fog and focus.
        let k=pow(clamp(thickness/acc.a,1.,9261.),1./3.);
        let distance=(k-1.)*.5*frame.eye.w;
        let z=select(mix(distance,abs(base.a),visibility),distance,base.a==0.);
        let selected=m.y>0. || (base.a<0. && visibility>.02);
        sum+=vec4f(rgb,select(z,-z,selected));
    }
    return sum/f32(count);
}

// Parameterize a projected ray by pixel distance (McGuire and Mara, JCGT
// 2014). Preserve perspective by solving for world distance at each step.
// Positive signed gaps are behind the visible depth layer. Zero alpha is sky.
struct ProjectedRay {
    start:vec3f,
    direction:vec3f,
    pixel:vec2f,
    step:vec2f,
    speed:f32,
    dw:f32,
    w:f32,
}
fn distance_along(r:ProjectedRay,s:f32)->f32 {
    return r.w*s / max(r.speed-r.dw*s,1e-6);
}
fn depth_gap(r:ProjectedRay,s:f32)->f32 {
    let pos=r.pixel+r.step*s;
    let depth=abs(textureSampleLevel(hdr,linear_filter,pos/vec2f(textureDimensions(hdr)),0.).a);
    if depth<=0. {return -1e10;}
    return length(r.start+r.direction*distance_along(r,s))-depth;
}
// A resolved silhouette can average two unrelated depths. Test the local
// shape only after finding a candidate. A tilted plane has a small second
// difference even when its first depth derivative is large.
fn hit_support(pixel:vec2f, size:vec2f, direction:vec3f, width:f32)->f32 {
    let at=floor(pixel)+.5;
    let center=surface_position(at,size);
    let unit=max(width,length(center)/1024.);
    let radius=clamp(round(unit/max(width,1e-7)),1.,3.);
    let x=vec2f(radius,0.);
    let y=vec2f(0.,radius);
    let left=surface_position(at-x,size)-center;
    let right=surface_position(at+x,size)-center;
    let up=surface_position(at-y,size)-center;
    let down=surface_position(at+y,size)-center;
    let bend=max(length(left+right),length(up+down));
    let continuity=1.-smoothstep(2.5,7.,bend/unit);
    let n=cross(down-up,right-left);
    let facing=-dot(direction,n)*inverseSqrt(max(dot(n,n),1e-24));
    return continuity*smoothstep(.04,.40,facing);
}
fn reflected_radiance(uv:vec2f,size:vec2f,cone:f32)->vec3f {
    let center=textureSampleLevel(hdr,linear_filter,uv,0.).rgb;
    if cone<0.65 {return center;}
    let spread=min(14.,cone)/size;
    var sum=center*2.;
    for(var i=0u;i<8u;i++){
        let tap=DISK[2u*i];
        sum+=textureSampleLevel(hdr,linear_filter,uv+spread*tap,0.).rgb;
        sum+=textureSampleLevel(hdr,linear_filter,uv-spread*tap,0.).rgb;
    }
    return sum/18.;
}
fn reflection(p:Pixel,base_color:vec3f)->vec4f {
    let material=surface_finish(p,base_color);
    let rough=material.a;
    let incident=p.world-frame.eye.xyz;
    let view=normalize(-incident);
    let normal=facing_normal(p,view);
    let nv=saturate(dot(view,normal));
    // Ray direction changes by twice the change in the receiver normal.
    // On a curved receiver a single pixel can span many source texels.
    let vertex_n=p.normal*inverseSqrt(max(dot(p.normal,p.normal),1e-16));
    let curvature=select(0.,max(length(dpdx(vertex_n)),length(dpdy(vertex_n))),p.surface.z>.5);
    if rough>=.58 || nv<.001 {return vec4f(0.);}
    let outgoing=reflect(-view,normal);
    let size=vec2f(textureDimensions(hdr));
    let ndc=p.clip.xy/size*vec2f(2.,-2.)+vec2f(-1.,1.);
    let projected=frame.view_proj*vec4f(outgoing,0.);
    let velocity=(projected.xy-ndc*projected.w)*size*vec2f(.5,-.5);
    let speed=length(velocity);
    if speed<1e-4 || p.clip.w<=0. {return vec4f(0.);}
    let r=ProjectedRay(incident,outgoing,p.clip.xy,velocity/speed,speed,projected.w,1./p.clip.w);
    let length_limit=length(incident)*4.;
    let bias=length(incident)*.001;
    let slope=2.*length(frame.ray_basis[1].xyz)/size.y;
    var lo=0.;
    // Start densely near the receiver and increase the stride with distance.
    // A hit must have a preceding interval of free space, avoiding self-hits.
    for(var i=1u;i<=56u;i++){
        let f=f32(i)/56.;
        let s=f32(i)*1.25+f*f*f*max(size.x,size.y);
        let xy=r.pixel+s*r.step;
        if any(xy<vec2f(.5)) || any(xy>=size-.5) {break;}
        let travel=distance_along(r,s);
        if travel>=length_limit || r.w+travel*r.dw<.01 {break;}
        let gap=depth_gap(r,s);
        if gap < -bias {lo=s; continue;}
        if lo==0. || gap<0. {continue;}
        var hi=s;
        var separation=gap;
        // Bilinear depth stabilizes the search on sloping surfaces. Reject
        // discontinuities with the unfiltered neighbours in hit_support.
        for(var j=0u;j<6u;j++){
            let mid=(lo+hi)*.5;
            let delta=depth_gap(r,mid);
            if delta<0. {lo=mid;}else{hi=mid; separation=delta;}
        }
        let t=distance_along(r,hi);
        let pixel_width=slope*(r.w+t*r.dw);
        let thickness=max(5.*pixel_width,3.*bias);
        if separation>thickness {break;}
        let uv=(r.pixel+hi*r.step)/size;
        let border=min(uv,1.-uv);
        let support=hit_support(uv*size,size,outgoing,pixel_width);
        let footprint=2.*t*curvature/max(pixel_width,1e-7);
        // A curved receiver magnifies view-dependent errors in reflected
        // pixels. Prefer the filtered directional light where available.
        let divergence=select(0.,curvature/max(slope,1e-7),frame.environment.z>=0.);
        let confidence=support
            * smoothstep(1.5,7.,hi)
            * smoothstep(1.,5.,t*nv/max(bias,pixel_width))
            * (1.-smoothstep(.05,.86,dot(view,outgoing)))
            * smoothstep(.0,.055,min(border.x,border.y))
            * (1.-smoothstep(.25,.58,rough))
            * (1.-smoothstep(.5,1.,t/length_limit))
            * (1.-smoothstep(.5,1.,separation/thickness))
            / (1.+.18*footprint+1.6*divergence);
        if confidence<=0. {break;}
        let incoming=reflected_radiance(uv,size,max(rough*rough*t/max(pixel_width,1e-7),.5*footprint));
        let fresnel=surface_light(nv,rough,material.rgb,p.surface.y,false).environment;
        // Replace the matched fraction of the existing indirect specular.
        // A miss keeps that term, and color-only blending preserves depth.
        var baseline=vec3f(frame.world.w);
        if frame.environment.z>=0.{baseline=environment_color(outgoing,rough);}
        return vec4f((incoming-baseline)*fresnel*confidence,0.);
    }
    return vec4f(0.);
}
@fragment fn reflect_plain(p:Pixel)->@location(0) vec4f {
    return reflection(p,p.albedo.rgb);
}
@fragment fn reflect_textured(p:Pixel)->@location(0) vec4f {
    return reflection(mapped_finish(p),p.albedo.rgb*textureSample(albedo_image,tile_sampler,p.uv).rgb);
}
@fragment fn reflect_color(input:ColoredPixel)->@location(0) vec4f {
    let p = tinted(input);
    return reflection(p,p.albedo.rgb);
}
@fragment fn reflect_color_textured(input:ColoredPixel)->@location(0) vec4f {
    let p = tinted(input);
    return reflection(mapped_finish(p),p.albedo.rgb*textureSample(albedo_image,tile_sampler,p.uv).rgb);
}

@vertex fn screen(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let xy = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4f(xy * 2. - 1., 0., 1.);
}

// Filter one level at a time. Even dimensions reduce to a single bilinear
// lookup. Odd dimensions need fractional coverage of up to three texels.
@fragment fn downsample(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let src = textureDimensions(hdr);
    let dst = max(src / vec2u(2u), vec2u(1u));
    let uv = pixel.xy / vec2f(dst);
    if (src.x == 1u || src.x % 2u == 0u) && (src.y == 1u || src.y % 2u == 0u) {
        return textureSampleLevel(hdr,linear_filter,uv,0.);
    }
    let width = vec2f(src) / vec2f(dst);
    let lo = floor(pixel.xy) * width;
    let hi = lo + width;
    // Coverage needs the same area weights as RGB, even if the input
    // becomes odd only partway through the mip chain.
    var color = vec4f(0.);
    for (var y = u32(lo.y); y < min(u32(ceil(hi.y)),src.y); y++) {
        for (var x = u32(lo.x); x < min(u32(ceil(hi.x)),src.x); x++) {
            let at = vec2f(f32(x),f32(y));
            let weight = min(hi,at+1.) - max(lo,at);
            color += textureLoad(hdr,vec2i(i32(x),i32(y)),0) * (weight.x*weight.y);
        }
    }
    return color / (width.x*width.y);
}

// Quarter-size low-pass filter with a soft threshold in scene-linear space.
@fragment fn extract(@builtin(position) point: vec4f) -> @location(0) vec4f {
    let size = vec2f(textureDimensions(hdr));
    let uv = point.xy / ceil(size * .25);
    var bright = vec3f(0.);
    for (var i = 0u; i < 4u; i++) {
        let offset = vec2f(f32(i & 1u), f32(i >> 1u)) * 2. - 1.;
        let c = textureSampleLevel(hdr, linear_filter, uv + offset / size, 0.).rgb;
        let peak = max(max(c.r,c.g),c.b);
        bright += min(c, vec3f(25.)) * smoothstep(.7, 1.7, peak);
    }
    return vec4f(bright * .25, 1.);
}

// The first entry stores center weight and pair count. Each following
// entry combines two adjacent Gaussian taps on either side of the center.
@fragment fn blur_bloom(@builtin(position) point: vec4f) -> @location(0) vec4f {
    let uv = point.xy / vec2f(textureDimensions(hdr));
    let center = bloom_taps[0];
    var color = textureSampleLevel(hdr,linear_filter,uv,0.).rgb * center.z;
    for (var i = 1u; i <= u32(center.w); i++) {
        let tap = bloom_taps[i];
        let a = textureSampleLevel(hdr,linear_filter,uv-tap.xy,0.).rgb;
        let b = textureSampleLevel(hdr,linear_filter,uv+tap.xy,0.).rgb;
        color += (a+b)*tap.z;
    }
    return vec4f(color,1.);
}

fn ray(uv: vec2f) -> vec3f {
    let clip = vec4f(uv * vec2f(2., -2.) + vec2f(-1.,1.), .5, 1.);
    let p = frame.ray_basis * clip;
    return normalize(p.xyz);
}

fn surface_position(pixel: vec2f, size: vec2f) -> vec3f {
    let p = clamp(pixel, vec2f(.5), size - .5);
    return ray(p / size) * abs(textureLoad(hdr, vec2i(p), 0).a);
}

// Apply a narrow reconstruction filter only at high-contrast edges. Limit
// neighbour radiance so isolated specular peaks do not bleed into the sky.
fn reconstruct(pixel: vec2i, size: vec2i, center: vec3f) -> vec3f {
    let lo = max(pixel - 1, vec2i(0));
    let hi = min(pixel + 1, size - 1);
    let left = textureLoad(hdr,vec2i(lo.x,pixel.y),0).rgb;
    let right = textureLoad(hdr,vec2i(hi.x,pixel.y),0).rgb;
    let top = textureLoad(hdr,vec2i(pixel.x,lo.y),0).rgb;
    let bottom = textureLoad(hdr,vec2i(pixel.x,hi.y),0).rgb;
    let avg = (min(left,vec3f(1.))+min(right,vec3f(1.))+min(top,vec3f(1.))+min(bottom,vec3f(1.))) * .25;
    let delta = avg - min(center,vec3f(1.));
    // Accumulated subpixel views already smooth silhouettes. Preserve more
    // edge contrast when a second reconstruction pass would over-blur them.
    // A fixed linear kernel for accumulated views avoids toggling the
    // contrast threshold as an edge moves across the pixel.
    let strength = select(.42 * smoothstep(.008, .08, length(delta)), 0.1, frame.light_count.z > 1u);
    return center + delta * strength;
}

fn axial_distance(distance: f32, direction: vec3f) -> f32 {
    // Clear pixels represent the background at infinity. The HDR alpha stores
    // radial distance; the focus plane is perpendicular to the camera axis.
    let z = distance * dot(direction,frame.ray_basis[3].xyz);
    return select(1e8,max(z,.001),distance > 0.);
}

fn blur_radius(z: f32, limit: f32) -> f32 {
    let defocus = abs(1. - frame.lens.y / z);
    return limit * min(1., 2.5 * defocus);
}

// Gather opposite pairs from the centre of the aperture outward. A closer
// surface can only scatter as far as its own circle of confusion. A farther
// surface can only enter the current pixel through the centre's blur disk.
fn defocus_color(pixel: vec2f, size: vec2f, z: f32, sharp: vec4f,
                 matte:texture_2d<f32>, masked:bool) -> vec4f {
    let limit = frame.lens.x * min(24., size.y * .024);
    if limit < .5 { return sharp; }
    let radius = blur_radius(z,limit);
    let step_size = limit / 16.;
    var result = sharp;
    for (var i = 0u; i < 16u; i++) {
        let distance = (f32(i) + .5) * step_size;
        let offset = normalize(DISK[i]) * distance;
        var change = vec4f(0.);
        for (var side = 0u; side < 2u; side++) {
            let xy = clamp(pixel + select(offset,-offset,side==0u), vec2f(.5),size-.5);
            let uv = xy / size;
            var sample_depth = abs(textureLoad(hdr,vec2i(xy),0).a);
            if masked {sample_depth/=max(textureLoad(matte,vec2i(xy),0).g,.25);}
            let other_z = axial_distance(sample_depth,ray(uv));
            let reach = select(radius,blur_radius(other_z,limit),other_z<z);
            let weight = smoothstep(distance-.65,distance+.65,reach) * smoothstep(.4,1.4,reach);
            if weight > 0. {
                let color = textureSampleLevel(hdr,linear_filter,uv,0.).rgb;
                var alpha=1.;
                if masked {alpha=textureSampleLevel(matte,linear_filter,uv,0.).r;}
                change += (vec4f(color,alpha) - result) * weight;
            }
        }
        // Each successive annulus has area proportional to its radius. Missing
        // samples retain the accumulated colour, avoiding dark silhouette rims.
        let fraction = (2. * f32(i) + 1.) / (f32(i+1u) * f32(i+1u) + .5);
        result += change * (.5 * fraction);
    }
    return result;
}

// Reconstruct neighbouring surface positions from linear camera distance.
// Reject empty pixels and weight only blockers inside a local hemisphere.
fn occlusion(pixel: vec2f, size: vec2f, position: vec3f, n: vec3f, pixel_width: f32) -> f32 {
    let radius = frame.shadow.w;
    let scale = clamp(radius / pixel_width, 2., 55.);
    // Distance is stored as FP16. Do not count a one-ULP step as a blocker.
    let bias = length(position) / 1024.;
    var sum = 0.;
    // Rotate the spiral with the exposure. Complementary subsets
    // visit each radius equally and include the opposite direction.
    let stride = shadow_stride();
    let first = u32(frame.shadow_filter.z);
    for (var i = first; i < 16u; i+=stride) {
        let sample_xy = floor(pixel + shadow_tap(i) * scale * length(DISK[i])) + .5;
        let neighbor = surface_position(sample_xy,size);
        let delta = neighbor - position;
        let distance = max(length(delta), 1e-5);
        let cosine = max(0., (dot(n,delta) - bias) / distance - .12);
        let falloff = 1. - smoothstep(radius * .2, radius, distance);
        sum += select(0., cosine * falloff, dot(neighbor,neighbor) > 0.);
    }
    return 1. - min(.45, sum * f32(stride) * .06 * frame.contact.x);
}

// A y=0 construction plane with a one-unit grid, major divisions and axes.
fn plane(rgb: vec3f, direction: vec3f, depth: f32) -> vec3f {
    let t = -frame.eye.y / select(direction.y, 1e-6, abs(direction.y) < 1e-6);
    let xz = frame.eye.xz + direction.xz * t;
    let width = max(fwidth(xz), vec2f(.00001));
    let axis = 1. - smoothstep(vec2f(.25), vec2f(1.25), abs(xz) / width);
    let cell = abs(fract(xz + .5) - .5) / width;
    let major = abs(fract(xz * .1 + .5) - .5) * 10. / width;
    let line = 1. - smoothstep(.0,.95,min(cell.x,cell.y));
    let heavy = 1. - smoothstep(.15,1.,min(major.x,major.y));
    let fade = 1. - smoothstep(.04, .42, max(width.x,width.y));
    let opacity = max((.32 * line + .20 * heavy) * fade, .78 * max(axis.x,axis.y));
    let ink = mix(mix(vec3f(.30), vec3f(.6,.09,.06), axis.y), vec3f(.06,.18,.62), axis.x);
    let visible = t > 0. && (depth == 0. || t < depth + .001);
    return mix(rgb, ink, select(0., opacity, visible));
}

fn develop_image(pixel: vec4f, matte:texture_2d<f32>, masked:bool) -> vec4f {
    let dim = vec2f(textureDimensions(hdr));
    let uv = pixel.xy / dim;
    let raw = textureLoad(hdr, vec2i(pixel.xy), 0);
    var sample = vec4f(raw.rgb, abs(raw.a));
    var alpha=1.;
    if masked {
        let mask=textureLoad(matte,vec2i(pixel.xy),0).rg;
        alpha=mask.r;
        sample.a/=max(mask.g,.25);
    }
    let dir = ray(uv);
    let pos = dir * sample.a;
    let width = max(length(dpdx(dir)) * sample.a, 1e-6);
    // A transparent resolve is already premultiplied and antialiased.
    // Filtering RGB alone would darken the silhouettes on a new backdrop.
    var rgb=sample.rgb;
    if !masked {rgb=reconstruct(vec2i(pixel.xy),vec2i(dim),sample.rgb);}
    if frame.lens.x > 0. {
        let blurred = defocus_color(pixel.xy,dim,axial_distance(sample.a,dir),vec4f(rgb,alpha),matte,masked);
        rgb=blurred.rgb;
        alpha=saturate(blurred.a);
    }
    if frame.contact.x > 0. && sample.a > 0. && frame.world.a > 0. {
        // Symmetric differences over several pixels suppress depth quantization
        // on flat faces. Skip the sample if the stencil spans a silhouette.
        let span = clamp(round(sample.a / (256. * width)), 2., 12.);
        let x = vec2f(span,0.);
        let y = vec2f(0.,span);
        let dx = surface_position(pixel.xy+x,dim) - surface_position(pixel.xy-x,dim);
        let dy = surface_position(pixel.xy+y,dim) - surface_position(pixel.xy-y,dim);
        let normal = cross(dy,dx);
        if dot(normal,normal)>0. && max(length(dx),length(dy)) < width * span * 18. {
            rgb *= occlusion(pixel.xy, dim, pos, normalize(normal), width);
        }
    }
    if frame.effects.y > 0. {
        rgb += textureSampleLevel(glow, linear_filter, uv, 0.).rgb * frame.effects.y * alpha;
    }
    rgb = mix(frame.world.rgb * alpha, rgb, exp(-frame.effects.z * sample.a));
    if frame.lens.z > 0. {
        let film = uv * 2. - 1.;
        let falloff = smoothstep(.08,2.,dot(film,film));
        rgb *= 1. - .85 * frame.lens.z * falloff;
    }
    if frame.effects.w > 0. {
        rgb = plane(rgb, dir, sample.a);
    }
    return vec4f(rgb,select(raw.a,alpha,masked));
}
fn develop(pixel:vec4f)->vec4f{
    return develop_image(pixel,hdr,false);
}
fn encode_display(rgb:vec3f) -> vec3f {
    var exposed = max(rgb * frame.effects.x, vec3f(0.));
    if frame.lens.w > 0. {
        // A smooth shoulder above 40% linear, with a common multiplier for
        // every channel. Keep the original chromaticity of bright surfaces.
        let peak = max(exposed.x,max(exposed.y,exposed.z));
        let excess = max(0.,peak-.4);
        exposed *= min(1.,(.4 + .6*excess/(.6+excess))/max(peak,1e-6));
    }
    let color = min(exposed, vec3f(1.));
    let high = 1.055 * pow(color, vec3f(1./2.4)) - .055;
    return select(high, color * 12.92, color <= vec3f(.0031308));
}
@fragment fn expose(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    return vec4f(clamp(develop(pixel).rgb,vec3f(0.),vec3f(64000.))/f32(frame.light_count.z),1.);
}
@fragment fn resolve_film(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    return vec4f(encode_display(textureLoad(hdr,vec2i(pixel.xy),0).rgb),1.);
}
@fragment fn expose_alpha(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    let rgba=develop_image(pixel,film_coverage,true);
    if rgba.a<=0. {return vec4f(0.);}
    return vec4f(clamp(rgba.rgb,vec3f(0.),vec3f(64000.)),rgba.a)/f32(frame.light_count.z);
}
@fragment fn resolve_alpha(@builtin(position) pixel:vec4f)->@location(0) vec4f {
    let rgba=textureLoad(hdr,vec2i(pixel.xy),0);
    let alpha=round(saturate(rgba.a)*255.)/255.;
    if alpha==0. {return vec4f(0.);}
    return vec4f(encode_display(rgba.rgb/rgba.a),alpha);
}
@fragment fn display(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let dim = vec2f(textureDimensions(hdr));
    let raw=develop(pixel);
    var srgb=encode_display(raw.rgb);
    if raw.a < 0. {
        let at = vec2i(pixel.xy);
        let limit = vec2i(dim) - 1;
        let horizontal = vec2i(1,0);
        let vertical = vec2i(0,1);
        let x0 = textureLoad(hdr, max(at - horizontal,vec2i(0)), 0).a;
        let x1 = textureLoad(hdr, min(at + horizontal,limit), 0).a;
        let y0 = textureLoad(hdr, max(at - vertical,vec2i(0)), 0).a;
        let y1 = textureLoad(hdr, min(at + vertical,limit), 0).a;
        if max(max(x0,x1),max(y0,y1)) >= 0. {
            srgb = vec3f(1., .65, .16);
        }
    }
    return vec4f(srgb,1.);
}

fn selection_at(at:vec2i, depth:f32)->u32{
    if depth>=0. {return 0u;}
    return select(1u,2u,textureLoad(active_mask,at,0).r>0.);
}
@fragment fn display_group(@builtin(position) pixel:vec4f)->@location(0) vec4f{
    let raw=develop(pixel);
    var srgb=encode_display(raw.rgb);
    if raw.a<0. {
        let at=vec2i(pixel.xy);
        let center=selection_at(at,raw.a);
        let limit=vec2i(textureDimensions(hdr))-1;
        let offsets=array<vec2i,4>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1));
        for(var i=0u;i<4u;i++){
            let p=clamp(at+offsets[i],vec2i(0),limit);
            if selection_at(p,textureLoad(hdr,p,0).a)!=center {
                srgb=select(vec3f(.22,.84,1.),vec3f(1.,.65,.16),center==2u);
                break;
            }
        }
    }
    return vec4f(srgb,1.);
}
