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

// Remaining dielectric transmission after single reflection at F0=.04.
fn bsdf_transmit(bsdf_e: vec2f) -> f32 {
    return saturate(.96 * (1.-bsdf_e.y) + .04 * bsdf_e.x);
}
