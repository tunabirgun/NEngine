//! Independent reference integral for height-correlated Smith GGX.
//! Integrate deterministic half-vector slopes, without the shader's fit.
use std::{f64::consts::PI, sync::OnceLock};

/// Returns the Schlick coefficients [A, B] for F0 * A + B.
/// A + B is the single-scatter white furnace response at F0 = 1.
pub(super) fn integrate(nv: f64, roughness: f64) -> [f64; 2] {
    assert!((0.0..=1.0).contains(&nv) && (0.0..=1.0).contains(&roughness));
    if roughness == 0.0 {
        let grazing = (1.0 - nv).powi(5);
        return [1.0 - grazing, grazing];
    }
    static RADIAL: OnceLock<Vec<(f64, f64)>> = OnceLock::new();
    static AZIMUTH: OnceLock<Vec<(f64, f64)>> = OnceLock::new();
    let radial = RADIAL.get_or_init(|| gauss(40));
    let azimuth = AZIMUTH.get_or_init(|| angles(24));
    let mu = nv;
    let alpha = roughness * roughness;
    let a2 = alpha * alpha;
    let sin_v = (1. - mu * mu).sqrt();
    let smith_v = (a2 + (1. - a2) * mu * mu).sqrt();
    let mut energy = 0.;
    let mut bias = 0.;
    for &(cos_phi, wa) in azimuth {
        let x = sin_v * cos_phi;
        // For slope t=tan(theta_h), N.L=(mu*(1-t²)+2*x*t)/(1+t²).
        // Integrate only to the positive root, where L hits the horizon.
        if mu == 0. && x < 0. {
            continue;
        }
        let root = (x * x + mu * mu).sqrt();
        let limit = if x < 0. {
            mu / (mu + alpha * (root - x))
        } else {
            (root + x) / (root + x + mu * alpha)
        };
        for &(u, wr) in radial {
            // q=t/(alpha+t) maps GGX D(H) N.H dH to
            // 2 q(1-q) / ((1-q)² + q²)² dq dphi/(2pi).
            // Cluster at the horizon to resolve masking on polished surfaces.
            let q = (1. - u * u * u) * limit;
            let wr = wr * 3. * u * u;
            let p = 1. - q;
            let slope = alpha * q;
            let h2 = p * p + slope * slope;
            let projected = mu * p + x * slope;
            let nl = 2. * projected * p / h2 - mu;
            if nl <= 0. {
                continue;
            }
            let smith_l = (a2 + (1. - a2) * nl * nl).sqrt();
            let visibility = nl / (nl * smith_v + mu * smith_l);
            // Reflection's Jacobian 4 V.H divided by N.H cancels (1-q).
            let d = p * p + q * q;
            let weight = 4. * q * projected * visibility * limit * wa * wr / (d * d);
            let grazing = 1. - projected / h2.sqrt();
            energy += weight;
            bias += weight * grazing.powi(5);
        }
    }
    [energy - bias, bias]
}

// Gauss–Legendre abscissas and weights on [0, 1].
fn gauss(n: usize) -> Vec<(f64, f64)> {
    let mut nodes = Vec::with_capacity(n);
    for i in 0..n {
        let mut z = (PI * (i as f64 + 0.75) / (n as f64 + 0.5)).cos();
        let mut derivative = 0.;
        for _ in 0..8 {
            let (mut p, mut prev) = (1., 0.);
            for k in 1..=n {
                let k = k as f64;
                (p, prev) = (((2. * k - 1.) * z * p - (k - 1.) * prev) / k, p);
            }
            derivative = n as f64 * (prev - z * p) / (1. - z * z);
            z -= p / derivative;
            if p.abs() < 1e-14 {
                break;
            }
        }
        nodes.push((
            0.5 * (1. + z),
            1. / ((1. - z * z) * derivative * derivative),
        ));
    }
    nodes
}

// The view lies in the XZ plane. Split at cos(phi)=0, where the visible
// slope range changes rapidly at grazing incidence.
fn angles(n: usize) -> Vec<(f64, f64)> {
    gauss(n)
        .into_iter()
        .flat_map(|(u, w)| {
            let x = (0.5 * PI * u * u).sin();
            let w = 2. * u * w;
            [(x, 0.5 * w), (-x, 0.5 * w)]
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Independent integration over incident directions. Uniform midpoints in
    // N.L and azimuth cover solid angle. The 2π measure cancels the factors
    // of 1/π in D and 1/2 in the correlated Smith visibility.
    fn direct(mu: f64, rough: f64, n: usize) -> [f64; 2] {
        let a2 = rough.powi(4);
        let smith = |c: f64| (c * c + a2 * (1. - c * c)).sqrt();
        let mut energy = 0.;
        let mut bias = 0.;
        let cosines: Vec<_> = (0..n)
            .map(|j| (PI * (j as f64 + 0.5) / n as f64).cos())
            .collect();
        for i in 0..n {
            let z = (i as f64 + 0.5) / n as f64;
            let visible = z / (z * smith(mu) + mu * smith(z));
            let radius = ((1. - mu * mu) * (1. - z * z)).sqrt();
            for &cos_phi in &cosines {
                let vl = mu * z + radius * cos_phi;
                let norm = (2. + 2. * vl).sqrt();
                let nh = (mu + z) / norm;
                let vh = norm * 0.5;
                let d = 1. + (a2 - 1.) * nh * nh;
                let weight = a2 * visible / (d * d);
                energy += weight;
                bias += weight * (1. - vh).powi(5);
            }
        }
        let scale = 1. / (n * n) as f64;
        [(energy - bias) * scale, bias * scale]
    }

    #[test]
    fn broad_lobes_agree_with_incident_hemisphere_quadrature() {
        for (mu, r) in [(0.05, 0.5), (0.5, 0.5), (0.75, 0.75), (1.0, 0.95)] {
            let expected = direct(mu, r, 384);
            let actual = integrate(mu, r);
            for i in 0..2 {
                assert!(
                    (actual[i] - expected[i]).abs() < 5e-6,
                    "nv={mu} r={r}: {actual:?} vs {expected:?}"
                );
            }
        }
    }

    #[test]
    fn analytic_mirror_and_rough_white_furnace_limits() {
        for mu in [0.0_f64, 0.001, 0.01, 0.25, 0.75, 1.0] {
            let grazing = (1.0 - mu).powi(5);
            assert_eq!(integrate(mu, 0.0), [1.0 - grazing, grazing]);

            // At alpha=1, the remaining integral is ∫ z/(z+mu) dz on [0,1].
            let expected = if mu == 0. {
                1.
            } else {
                1. - mu * mu.recip().ln_1p()
            };
            let [a, b] = integrate(mu, 1.0);
            assert!((a + b - expected).abs() < 1e-8, "nv={mu}");
        }
    }

    #[test]
    fn single_scattering_never_creates_energy() {
        for i in 0..=24 {
            for j in 0..=24 {
                let mu = i as f64 / 24.;
                let r = j as f64 / 24.;
                let [a, b] = integrate(mu, r);
                assert!(
                    a >= 0. && b >= 0. && a + b <= 1. + 1e-10,
                    "nv={mu} r={r}: {a} + {b}"
                );
            }
        }
    }
}
