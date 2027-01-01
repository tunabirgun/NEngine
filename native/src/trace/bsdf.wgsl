// Two-sided reflection. All directions are unit length and point outwards.
// RGB is linear. Direct evaluation includes N.L, scatter includes N.L / pdf.
struct Scatter {
    direction: vec3f,
    weight: vec3f,
    density: f32,
}

const bsdf_inv_pi = 0.3183098861837907;

struct bsdf_material {
    bsdf_rough: f32,
    bsdf_projected_v: f32,
    bsdf_f0: vec3f,
    bsdf_multi: vec3f,
    bsdf_base: vec3f,
    bsdf_probability: f32,
}

fn bsdf_projected(bsdf_cos: f32, bsdf_a: f32) -> f32 {
    return sqrt(bsdf_a * bsdf_a + (1.-bsdf_a * bsdf_a) * bsdf_cos * bsdf_cos);
}

fn bsdf_prepare(bsdf_nv: f32, bsdf_color: vec3f, bsdf_rough: f32, bsdf_metal: f32) -> bsdf_material {
    let bsdf_r = clamp(bsdf_rough, .045, 1.);
    let bsdf_a = bsdf_r * bsdf_r;
    let bsdf_m = saturate(bsdf_metal);
    let bsdf_c = saturate(bsdf_color);
    let bsdf_f0 = mix(vec3f(.04), bsdf_c, bsdf_m);
    let bsdf_view = bsdf_albedo(bsdf_nv, bsdf_r);
    let bsdf_avg = bsdf_average(bsdf_r);

    // Kulla–Conty compensation for conductors, with Hill's 2018 correction
    // excluding the first bounce. The cosine mean of Schlick's fifth power
    // is 1/21. The dielectric substrate receives the remaining energy.
    let bsdf_f = bsdf_c + (1.-bsdf_c) / 21.;
    let bsdf_return = bsdf_f * bsdf_f * (1.-bsdf_avg.x) / (1.-bsdf_f * bsdf_avg.x);
    let bsdf_multi = bsdf_return * (bsdf_m * bsdf_view.x);
    let bsdf_base = bsdf_c * ((1.-bsdf_m) * bsdf_transmit(bsdf_view));
    let bsdf_single = bsdf_f0 * (1.-bsdf_view.x) + (1.-bsdf_f0) * bsdf_view.y;
    let bsdf_rgb = vec3f(.2126,.7152,.0722);
    let bsdf_spec = dot(bsdf_single,bsdf_rgb);
    let bsdf_broad = dot(bsdf_multi + bsdf_base,bsdf_rgb);
    let bsdf_p = clamp(bsdf_spec / max(bsdf_spec + bsdf_broad,1e-8), .08, .98);
    return bsdf_material(bsdf_r, bsdf_projected(bsdf_nv,bsdf_a), bsdf_f0,
        bsdf_multi / bsdf_avg.x, bsdf_base / bsdf_transmit(bsdf_avg), bsdf_p);
}

// xyz = BRDF times cosine, w = mixture density with respect to solid angle.
fn bsdf_response(bsdf_n: vec3f, bsdf_v: vec3f, bsdf_l: vec3f,
                 bsdf_nv: f32, bsdf_mat: bsdf_material) -> vec4f {
    let bsdf_nl = saturate(dot(bsdf_n,bsdf_l));
    if bsdf_nl <= 0. { return vec4f(0.); }
    let bsdf_sum = bsdf_v + bsdf_l;
    let bsdf_h = bsdf_sum * inverseSqrt(max(dot(bsdf_sum,bsdf_sum),1e-24));
    let bsdf_a = bsdf_mat.bsdf_rough * bsdf_mat.bsdf_rough;
    // |N cross H|² avoids cancellation in 1-(N.H)² at the specular peak.
    let bsdf_t = cross(bsdf_n,bsdf_h);
    let bsdf_an = bsdf_a * dot(bsdf_n,bsdf_h);
    let bsdf_denom = max(dot(bsdf_t,bsdf_t) + bsdf_an * bsdf_an,1e-12);
    let bsdf_d = bsdf_inv_pi * bsdf_a * bsdf_a / (bsdf_denom * bsdf_denom);
    let bsdf_x = 1.-saturate(dot(bsdf_v,bsdf_h));
    let bsdf_f = bsdf_mat.bsdf_f0 + (1.-bsdf_mat.bsdf_f0) * (bsdf_x*bsdf_x*bsdf_x*bsdf_x*bsdf_x);
    let bsdf_gv = bsdf_mat.bsdf_projected_v;
    let bsdf_gl = bsdf_projected(bsdf_nl,bsdf_a);
    let bsdf_spec = bsdf_f * (.5 * bsdf_d * bsdf_nl / (bsdf_gv * bsdf_nl + bsdf_gl * bsdf_nv));
    let bsdf_e = bsdf_albedo(bsdf_nl,bsdf_mat.bsdf_rough);
    let bsdf_diffuse = bsdf_mat.bsdf_base * bsdf_transmit(bsdf_e) + bsdf_mat.bsdf_multi * bsdf_e.x;

    // VNDF density divided by the reflection Jacobian: D G1(V) / (4 N.V).
    let bsdf_cos_pdf = bsdf_nl * bsdf_inv_pi;
    let bsdf_spec_pdf = .5 * bsdf_d / (bsdf_nv + bsdf_gv);
    let bsdf_pdf = mix(bsdf_cos_pdf, bsdf_spec_pdf, bsdf_mat.bsdf_probability);
    return vec4f(bsdf_spec + bsdf_diffuse * bsdf_cos_pdf, bsdf_pdf);
}

fn evaluate_bsdf(n: vec3f, v: vec3f, l: vec3f, color: vec3f,
                 roughness: f32, metallic: f32) -> vec3f {
    let bsdf_side = dot(n,v);
    let bsdf_n = select(-n,n,bsdf_side >= 0.);
    let bsdf_nv = saturate(abs(bsdf_side));
    if bsdf_nv <= 1e-7 || dot(bsdf_n,l) <= 0. { return vec3f(0.); }
    let bsdf_mat = bsdf_prepare(bsdf_nv,color,roughness,metallic);
    return bsdf_response(bsdf_n,v,l,bsdf_nv,bsdf_mat).rgb;
}

fn sample_bsdf(n: vec3f, v: vec3f, color: vec3f, roughness: f32, metallic: f32,
               u: vec3f) -> Scatter {
    let bsdf_side = dot(n,v);
    let bsdf_n = select(-n,n,bsdf_side >= 0.);
    let bsdf_nv = saturate(abs(bsdf_side));
    if bsdf_nv <= 1e-7 { return Scatter(bsdf_n,vec3f(0.),0.); }
    let bsdf_mat = bsdf_prepare(bsdf_nv,color,roughness,metallic);
    let bsdf_axis = select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(bsdf_n.y) > .99);
    let bsdf_t = normalize(cross(bsdf_axis,bsdf_n));
    let bsdf_phi = 6.28318530718 * u.z;
    let bsdf_radial = cos(bsdf_phi)*bsdf_t + sin(bsdf_phi)*cross(bsdf_n,bsdf_t);
    let bsdf_u = clamp(u.y,0.,.99999994);
    var bsdf_l: vec3f;
    if u.x < bsdf_mat.bsdf_probability {
        // Dupuy & Benyoub (2023), Sampling Visible GGX Normals with Spherical
        // Caps. Stretch the view, draw on its cap, then unstretch the normal.
        let bsdf_a = bsdf_mat.bsdf_rough * bsdf_mat.bsdf_rough;
        let bsdf_inv = 1. / bsdf_mat.bsdf_projected_v;
        let bsdf_extent = 1. + bsdf_nv * bsdf_inv;
        let bsdf_dz = bsdf_u * bsdf_extent;
        let bsdf_xy = bsdf_radial * sqrt(max(0.,bsdf_dz*(2.-bsdf_dz))) +
            (v - bsdf_nv*bsdf_n) * (bsdf_a*bsdf_inv);
        let bsdf_h = normalize(bsdf_xy*bsdf_a + bsdf_n*((1.-bsdf_u)*bsdf_extent));
        bsdf_l = reflect(-v,bsdf_h);
    } else {
        bsdf_l = bsdf_radial*sqrt(bsdf_u) + bsdf_n*sqrt(1.-bsdf_u);
    }
    // A visible facet can reflect below the macrosurface. Count that null
    // event once. Retrying it would require a different normalized density.
    if dot(bsdf_n,bsdf_l) <= 0. { return Scatter(bsdf_n,vec3f(0.),0.); }
    let bsdf_eval = bsdf_response(bsdf_n,v,bsdf_l,bsdf_nv,bsdf_mat);
    return Scatter(bsdf_l,bsdf_eval.rgb / max(bsdf_eval.w,1e-20),bsdf_eval.w);
}
