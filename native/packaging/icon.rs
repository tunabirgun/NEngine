/// Folded N mark in the studio's graphite and gold palette, in straight RGBA.
pub fn rgba(size: u32) -> Vec<u8> {
    let mut pixels = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        for x in 0..size {
            let mut sum = [0_u32; 3];
            let mut coverage = 0;
            for j in 0..4 {
                for i in 0..4 {
                    let u = (4 * x + i) as f32 + 0.5;
                    let v = (4 * y + j) as f32 + 0.5;
                    let scale = 25. / size as f32;
                    let (u, v) = (u * scale, v * scale);
                    let dx = ((u - 50.).abs() - 28.).max(0.);
                    let dy = ((v - 50.).abs() - 28.).max(0.);
                    if dx * dx + dy * dy > 22. * 22. {
                        continue;
                    }
                    let slope = 62. / 43.;
                    let top = 19. + (u - 37.) * slope;
                    let color = if (20.0..80.).contains(&u)
                        && (top..top + 17. * slope).contains(&v)
                        && (19.0..81.).contains(&v)
                    {
                        [255, 192, 101]
                    } else if (20.0..37.).contains(&u) && (19.0..81.).contains(&v) {
                        [255, 225, 175]
                    } else if (63.0..80.).contains(&u) && (19.0..81.).contains(&v) {
                        [193, 125, 56]
                    } else {
                        [26, 30, 36]
                    };
                    for (s, c) in sum.iter_mut().zip(color) {
                        *s += c;
                    }
                    coverage += 1;
                }
            }
            pixels.extend(sum.map(|s| (s / coverage.max(1)) as u8));
            pixels.push(((255 * coverage + 8) / 16) as u8);
        }
    }
    pixels
}

#[cfg(test)]
mod tests {
    #[test]
    fn app_icon_has_transparent_corners_and_opaque_center() {
        let mark = super::rgba(32);
        assert_eq!(mark.len(), 32 * 32 * 4);
        assert_eq!(mark[3], 0);
        let center = (16 * 32 + 16) * 4;
        assert_eq!(mark[center..center + 4], [255, 192, 101, 255]);
    }
}
