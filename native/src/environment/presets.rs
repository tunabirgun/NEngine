//! Original, deterministic, scene-linear panoramas. Evaluate the world
//! direction at each texel center, including across the longitude seam.
use super::Panorama;
use glam::{Vec2, Vec3, vec2, vec3};
use std::f32::consts::{PI, TAU};

const WIDTH: u32 = 1024;
const HEIGHT: u32 = 512;
const LUMA: Vec3 = vec3(0.2126, 0.7152, 0.0722);

fn smooth(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// As in the gallery's Polar Station, interpolate four hashed lattice
// samples. All noise domains are spatial, without an angular wrap.
fn noise(p: Vec2) -> f32 {
    let hash = |x: i32, y: i32| {
        let v = (x as u32).wrapping_mul(747796405) ^ (y as u32).wrapping_mul(2891336453);
        let h = (v ^ (v >> 16)).wrapping_mul(2246822519);
        (h ^ (h >> 13)) as f32 / u32::MAX as f32 - 0.5
    };
    let q = p.floor();
    let (x, y) = (q.x as i32, q.y as i32);
    let d = p - q;
    let t = d * d * (3. - 2. * d);
    let row = |j| hash(x, j) * (1. - t.x) + hash(x + 1, j) * t.x;
    row(y) * (1. - t.y) + row(y + 1) * t.y
}

fn fbm(mut p: Vec2) -> f32 {
    let mut value = 0.;
    let mut weight = 1.;
    for _ in 0..4 {
        value += weight * noise(p);
        p = vec2(1.73 * p.x + 1.18 * p.y, 1.73 * p.y - 1.18 * p.x);
        weight *= 0.49;
    }
    value
}

fn heading(u: f32) -> Vec2 {
    let (sin, cos) = ((u - 0.5) * TAU).sin_cos();
    vec2(sin, -cos)
}

fn raster(radiance: impl Fn(Vec3) -> Vec3) -> Vec<Vec3> {
    let columns: Vec<_> = (0..WIDTH)
        .map(|x| heading((x as f32 + 0.5) / WIDTH as f32))
        .collect();
    let mut pixels = Vec::with_capacity((WIDTH * HEIGHT) as usize);
    let (mut flux, mut area, mut peak) = (0_f64, 0_f64, 0_f32);
    for y in 0..HEIGHT {
        let (height, radius) = ((0.5 - (y as f32 + 0.5) / HEIGHT as f32) * PI).sin_cos();
        let mut sum = 0_f64;
        for &h in &columns {
            let val = radiance(vec3(h.x * radius, height, h.y * radius));
            sum += f64::from(val.dot(LUMA));
            peak = peak.max(val.max_element());
            pixels.push(val);
        }
        // Latitude rows shrink toward the poles. The common angular
        // factor cancels when we divide the integral by total solid angle.
        flux += sum * f64::from(radius);
        area += f64::from(WIDTH) * f64::from(radius);
    }
    // Match exposure across presets without clipping colored highlights.
    let gain = (0.34 * area / flux) as f32;
    let scale = gain.min(12.5 / peak);
    for p in &mut pixels {
        *p *= scale;
    }
    pixels
}

fn panorama(f: impl Fn(Vec3) -> Vec3) -> Panorama {
    Panorama::new(WIDTH, HEIGHT, raster(f)).expect("Valid built-in environment")
}

struct Panel {
    facing: Vec3,
    right: Vec3,
    up: Vec3,
    half: Vec2,
    tint: Vec3,
    divided: bool,
}

impl Panel {
    fn new(facing: Vec3, half: Vec2, tint: Vec3, divided: bool) -> Self {
        let facing = facing.normalize();
        let right = facing.cross(Vec3::Y).normalize();
        let up = right.cross(facing);
        Self {
            facing,
            right,
            up,
            half,
            tint,
            divided,
        }
    }
    fn apply(&self, ray: Vec3, base: Vec3) -> Vec3 {
        // Perspective projection onto a unit-distance diffusion screen.
        // Non-overlapping black panels act as negative fill.
        let depth = ray.dot(self.facing);
        if depth < 0.68 {
            return base;
        }
        let p = vec2(ray.dot(self.right), ray.dot(self.up)).abs() / depth;
        let edge = p - self.half;
        if edge.max_element() > 0.075 {
            return base;
        }
        let r = 0.024;
        let q = edge + Vec2::splat(r);
        let sd = q.max(Vec2::ZERO).length() + q.max_element().min(0.) - r;
        let frame = 1. - smooth(-0.006, 0.006, sd - 0.027);
        let black = vec3(0.006, 0.008, 0.012);
        let mut lit = 1. - smooth(-0.014, 0.006, sd);
        if self.divided {
            lit *= smooth(0.006, 0.017, p.x) * smooth(0.004, 0.016, p.y);
        }
        let edge_falloff = 1. - 0.24 * (p / self.half).length_squared().min(2.);
        let spill = 0.009 * (1. - smooth(0.02, 0.074, sd));
        base.lerp(black, frame) + self.tint * (lit * edge_falloff + spill)
    }
}

fn stage(ray: Vec3) -> Vec3 {
    // Interior of a cylindrical studio with a tangent cove joining the
    // vertical wall to the floor. The eye is 1.4 m above the concrete.
    let horizontal = vec2(ray.x, ray.z);
    let h = horizontal.length();
    let mut ground = 0.;
    let mut floor = Vec3::ZERO;
    if ray.y < 0. {
        let dist = -1.4 / ray.y;
        if dist * h <= 4.2 {
            ground = 1.;
        } else if ray.y * 5.35 < -0.25 * h {
            let along = 4.2 * h - 0.25 * ray.y;
            let t = along
                + (1.15 * 1.15 - 4.2 * 4.2 - 0.25 * 0.25 + along * along)
                    .max(0.)
                    .sqrt();
            ground = ((-0.25 - t * ray.y) / 1.15).clamp(0., 1.);
        }
        if ground > 0. {
            let world = horizontal * dist.min(6.);
            let aggregate = fbm(world * 4.) + 0.43 * noise(world * 42.);
            let warm_pool = (-0.24 * (world - vec2(-1.65, 0.4)).length_squared()).exp();
            floor = vec3(0.098, 0.103, 0.112) * (1. + 0.105 * aggregate)
                + vec3(0.146, 0.091, 0.055) * warm_pool;
        }
    }
    let key = (-4.2 * (ray - vec3(-0.48, -0.04, -0.88)).length_squared()).exp();
    let rim = (-10. * (ray - vec3(0.77, -0.09, -0.64)).length_squared()).exp();
    let wall = vec3(0.018, 0.026, 0.042)
        + key * vec3(0.136, 0.185, 0.233)
        + rim * vec3(0.059, 0.107, 0.126);
    wall.lerp(floor, smooth(0., 1., ground))
}

fn softboxes() -> impl Fn(Vec3) -> Vec3 {
    let lights = [
        Panel::new(
            vec3(-1., 0.58, 0.33),
            vec2(0.40, 0.47),
            vec3(6.15, 5.42, 4.57),
            true,
        ),
        Panel::new(
            vec3(0.96, 0.23, -0.51),
            vec2(0.088, 0.54),
            vec3(2.93, 4.15, 5.64),
            false,
        ),
        Panel::new(
            vec3(0.17, 0.32, 1.),
            vec2(0.083, 0.36),
            vec3(3.47, 1.27, 0.48),
            false,
        ),
        Panel::new(
            vec3(0., 1., -0.24),
            vec2(0.51, 0.133),
            vec3(2.17, 2.45, 2.73),
            false,
        ),
        Panel::new(vec3(-1., 0.19, -0.27), vec2(0.103, 0.57), Vec3::ZERO, false),
        Panel::new(vec3(1., 0.23, -0.20), vec2(0.088, 0.54), Vec3::ZERO, false),
    ];
    move |d| lights.iter().fold(stage(d), |base, l| l.apply(d, base))
}

pub fn studio() -> Panorama {
    panorama(softboxes())
}

const SUN: Vec3 = vec3(-0.56, 0.105, -0.82);

fn sky(d: Vec3, light: Vec3, clouds: bool) -> Vec3 {
    let h = d.y.max(0.);
    let angle = (1. - d.dot(light)).max(0.);
    let warm = (-4.8 * angle).exp();
    let sunset = vec3(0.78, 0.515, 0.425).lerp(vec3(1.46, 0.68, 0.285), warm);
    let blue = vec3(0.075, 0.157, 0.315).lerp(vec3(0.32, 0.438, 0.65), (-2.6 * h).exp());
    let clear = blue.lerp(sunset, (-6.9 * h).exp()) + warm * vec3(0.69, 0.255, 0.064);
    // A broad atmospheric aureole leaves the direct sun and cast shadows
    // under the control of the scene's directional light.
    let halo = vec3(4.96, 2.765, 0.926) * (-144. * angle).exp();
    if !clouds {
        return clear + halo;
    }
    let projected = vec2(d.x, d.z) / (h + 0.21);
    let layer = vec2(
        0.86 * projected.x - 0.5 * projected.y,
        0.5 * projected.x + 0.86 * projected.y,
    );
    let warp = noise(layer * 1.7 + Vec2::splat(2.34));
    let wisp = fbm(layer * vec2(1.26, 4.12) + vec2(0., 0.72 * warp));
    let streaks = smooth(-0.06, 0.55, wisp) * smooth(0.04, 0.36, h);
    let haze = clear + streaks * vec3(0.17, 0.12, 0.094);
    let bank = fbm(layer * vec2(1.78, 1.33) + vec2(18.95, 0.54 * warp)) + 0.27 * wisp;
    let range = smooth(0.012, 0.095, h) * (1. - smooth(0.22, 0.56, h));
    let alpha = smooth(0.023, 0.28, bank) * range;
    let rim = 1. - smooth(0.10, 0.39, bank);
    let shade = vec3(0.257, 0.22, 0.28) + vec3(0.53, 0.222, 0.126) * warm;
    let edge = vec3(0.84, 0.51, 0.374) + vec3(1.25, 0.56, 0.19) * warm;
    haze.lerp(shade.lerp(edge, rim), alpha * 0.84) + halo * (1. - 0.56 * alpha)
}

fn headlands(d: Vec3, light: Vec3, background: Vec3, blur: f32) -> Vec3 {
    if d.y > 0.42 {
        return background;
    }
    let bearing = vec2(d.x, d.z).normalize();
    let coast = |axis: Vec2, spread: f32| (-spread * bearing.distance_squared(axis)).exp();
    let amber = coast(vec2(light.x, light.z), 3.);
    let channel = coast(vec2(light.x, light.z), 16.);
    let left = coast(vec2(-0.946, -0.324), 6.);
    let right = coast(vec2(0.384, -0.923), 4.);
    let behind = coast(vec2(0.25, 0.968), 3.);
    let far = 0.039 + 0.093 * fbm(bearing * 6.) + 0.052 * left + 0.038 * right - 0.064 * channel;
    let mid = 0.079 * left + 0.16 * right + 0.155 * behind + 0.084 * fbm(bearing * 4.34) - 0.025;
    let near = 0.244 * left + 0.215 * right + 0.22 * behind - 0.099 + 0.105 * fbm(bearing * 8.3);
    let mut result = background;
    for (ridge, hue, sunlit) in [
        (far, vec3(0.397, 0.319, 0.34), vec3(0.49, 0.21, 0.057)),
        (mid, vec3(0.142, 0.15, 0.198), vec3(0.29, 0.105, 0.047)),
        (near, vec3(0.031, 0.057, 0.087), vec3(0.092, 0.045, 0.022)),
    ] {
        let coverage = smooth(-blur, blur, ridge - d.y);
        let mist = 0.122 * (-25. * d.y).exp();
        let rock = hue + amber * sunlit;
        result = result.lerp(rock.lerp(background, mist), coverage);
    }
    result
}

fn ocean(d: Vec3, light: Vec3) -> Vec3 {
    let down = -d.y;
    let view = vec2(d.x, d.z);
    // Project onto the water plane, compressing the far field as wavelets
    // approach the footprint of a pixel. Longer fronts run across the bay.
    let along = vec2(light.x, light.z).normalize();
    let across = along.perp();
    let range = 0.35 + down;
    let uv = vec2(view.dot(across), view.dot(along)) / range;
    // Fade unresolved waves using the derivative of the water projection.
    let footprint = (PI / HEIGHT as f32) / (range * range);
    let detail = |frequency: f32| 1. - smooth(0.33, 0.97, frequency * footprint);
    let broad = noise(uv * vec2(2.5, 9.2));
    let wind = noise(uv * vec2(6.5, 19.8) + broad * 0.45) * detail(19.8);
    let capillary = noise(uv * vec2(16.4, 47.1) + wind * 0.53) * detail(47.1);
    let rough = smooth(0., 0.18, down);
    let slope_along = (0.23 * broad + 0.214 * wind + 0.185 * capillary) * rough;
    let slope_cross = (noise(uv * vec2(4.5, 15.6) + 12.7) * 0.158 + wind * 0.09) * rough;
    let tilt = along * slope_along + across * slope_cross;
    let n = vec3(tilt.x, 1., tilt.y).normalize();
    let incidence = (-d.dot(n)).clamp(0., 1.);
    let bounce = d + 2. * incidence * n;
    let mut reflected = sky(bounce, light, false);
    if down < 0.27 {
        let ridge_dir = vec3(bounce.x, bounce.y.abs(), bounce.z).normalize();
        let coast = headlands(ridge_dir, light, reflected, 0.006 + 0.075 * rough);
        reflected = coast.lerp(reflected, smooth(0.005, 0.27, down));
    }
    let deep = vec3(0.012, 0.054, 0.086);
    let shallow = vec3(0.026, 0.117, 0.156);
    let body = deep.lerp(shallow, 1. - down) * (1. + wind * 0.29 + capillary * 0.16);
    let reflection = 0.048 + 0.86 * (1. - incidence).powi(4);
    body.lerp(reflected, reflection)
}

fn shoreline(d: Vec3) -> Vec3 {
    let light = SUN.normalize();
    if d.y < 0. {
        ocean(d, light)
    } else {
        headlands(d, light, sky(d, light, true), 0.0045)
    }
}
pub fn coast() -> Panorama {
    panorama(shoreline)
}

#[cfg(test)]
mod tests {
    use super::*;
    use exr::prelude::f16;

    fn rgb([r, g, b, _]: [u16; 4]) -> Vec3 {
        Vec3::from_array([r, g, b].map(|u| f16::from_bits(u).to_f32()))
    }

    // Check the packed, uploaded samples rather than the unscaled model.
    fn check(map: &Panorama) {
        map.validate().unwrap();
        assert_eq!((map.width(), map.height()), (1024, 512));
        let mut total = 0_f64;
        let mut area = 0_f64;
        let mut peak = 0_f32;
        for (y, row) in map.pixels().as_chunks::<1024>().0.iter().enumerate() {
            let weight = (std::f64::consts::PI * (y as f64 + 0.5) / 512.).sin();
            for &sample in row {
                let value = rgb(sample);
                total += weight * f64::from(value.dot(LUMA));
                peak = peak.max(value.max_element());
                area += weight;
            }
        }
        let mean = total / area;
        assert!((0.2..=0.5).contains(&mean), "Mean {mean}");
        assert!((4.0..=14.).contains(&peak), "Peak {peak}");
        let highlights = map
            .pixels()
            .iter()
            .filter(|&&p| rgb(p).max_element() > peak * 0.7)
            .count();
        assert!(highlights > 100, "Only {highlights} highlight texels");
    }

    #[test]
    fn studio_has_separate_warm_and_cool_cards() {
        let map = studio();
        check(&map);
        let at = |u, v| rgb(map.pixels()[v * 1024 + u]);
        // West-facing divided diffusion and the east strip.
        let key = at(220_usize, 198_usize);
        let strip = at(688, 222);
        assert!(key.x > key.z && key.x > 1., "{key:?}");
        assert!(strip.z > strip.x && strip.z > 1., "{strip:?}");
        assert!(at(512, 256).max_element() < 0.5);
    }

    #[test]
    fn coast_has_blue_zenith_and_a_broad_warm_horizon() {
        let map = coast();
        check(&map);
        let top = rgb(map.pixels()[512]);
        let sea = rgb(map.pixels()[511 * 1024 + 512]);
        assert!(top.z > top.x && top.z > sea.z);
        let glow = rgb(map.pixels()[239 * 1024 + 414]);
        assert!(glow.x > 2. && glow.x > glow.z * 2., "{glow:?}");
    }

    #[test]
    fn longitudes_are_continuous_in_both_presets() {
        assert!(heading(0.5).abs_diff_eq(Vec2::NEG_Y, 1e-6));
        assert!(heading(0.75).abs_diff_eq(Vec2::X, 1e-6));
        let cards = softboxes();
        for i in 0..512 {
            let (h, r) = ((0.5 - (i as f32 + 0.5) / 512.) * PI).sin_cos();
            let direction = |p: Vec2| vec3(p.x * r, h, p.y * r);
            let (a, b) = (direction(heading(0.)), direction(heading(1.)));
            assert!(cards(a).abs_diff_eq(cards(b), 0.001));
            assert!(shoreline(a).abs_diff_eq(shoreline(b), 0.01));
        }
    }
}
