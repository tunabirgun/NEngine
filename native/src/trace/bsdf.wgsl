// Two-sided reflection. All directions are unit length and point outwards.
// RGB is linear. Direct evaluation includes N.L, scatter includes N.L / pdf.
struct Scatter {
    direction: vec3f,
    weight: vec3f,
    density: f32,
}

const bsdf_inv_pi = 0.3183098861837907;

// Directional integrals for height-correlated Smith GGX. The first channel
// is missing single-scatter energy for F=1. The second is the integrated
// Schlick grazing term. Both are used to budget the broad reflection lobe.
//
// Rational fits to spherical-cap quadrature (128 radial by 100 azimuthal
// midpoints, u=1-s²), over 45 roughnesses in [.045,1] and 65 cosines
// (i/64)². The t coordinate resolves grazing angles on polished surfaces.
fn bsdf_albedo(bsdf_mu: f32, bsdf_r: f32) -> vec2f {
    let bsdf_a = bsdf_r * bsdf_r;
    let bsdf_t = bsdf_mu / (bsdf_mu + bsdf_a);
    let bsdf_y = vec4f(bsdf_a, bsdf_a, bsdf_r, bsdf_r);
    let bsdf_p = vec4f(.15709499, 1., 1.03917622, 1.) + bsdf_t * (
        vec4f(.15860852,-2.31364194,-1.55581347,-1.47952472) +
        bsdf_t * vec4f(.07689135,1.81963808,.51876267,.48353638));
    let bsdf_q = vec4f(.84062659,-1.59550889,-1.35139836,.19421033) + bsdf_t * (
        vec4f(-3.22655349,5.17767561,1.44877488,-1.48511923) +
        bsdf_t * vec4f(2.83781065,-4.75789791,-.17329998,1.15331197));
    let bsdf_s = vec4f(-.65939575,.65787755,.65345748,6.49160572) + bsdf_t * (
        vec4f(4.99279648,-1.57027677,-.50819615,-14.41802182) +
        bsdf_t * vec4f(-1.25491605,1.33641919,-.09772370,9.42721766));
    let bsdf_fit = bsdf_p + bsdf_y * (bsdf_q + bsdf_y * bsdf_s);
    let bsdf_ratio = bsdf_fit.xz / max(bsdf_fit.yw, vec2f(1e-4));
    let bsdf_loss = saturate(bsdf_t * (1.-bsdf_t) * (1.-bsdf_t) * bsdf_ratio.x);
    let bsdf_edge = 1. - bsdf_mu;
    let bsdf_bias = saturate(bsdf_edge * bsdf_edge * bsdf_edge * bsdf_ratio.y);
    return vec2f(bsdf_loss, (1.-bsdf_loss) * bsdf_bias);
}

// Cosine-weighted hemispherical averages of the same two functions.
fn bsdf_average(bsdf_r: f32) -> vec2f {
    let bsdf_a = bsdf_r * bsdf_r;
    let bsdf_loss = bsdf_a * bsdf_a *
        (12.044721 + bsdf_r * (-25.561607 + bsdf_r * (-2.377588 +
            bsdf_r * (38.463955 - 19.820328 * bsdf_r)))) /
        (1. + bsdf_r * (9.383612 + bsdf_r * (-30.221179 + 24.503422 * bsdf_r)));
    let bsdf_bias = (.04586512 + bsdf_r * (-.08426277 +
        bsdf_r * (.07227392 - .02401380 * bsdf_r))) /
        (1. + bsdf_r * (-2.392521 + 4.994657 * bsdf_r));
    return vec2f(bsdf_loss, bsdf_bias);
}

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

// Remaining dielectric transmission after single reflection at F0=.04.
fn bsdf_transmit(bsdf_e: vec2f) -> f32 {
    return saturate(.96 * (1.-bsdf_e.y) + .04 * bsdf_e.x);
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
