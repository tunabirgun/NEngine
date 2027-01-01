//! Horizontal, single-script lines. Y points up and the first baseline is
//! zero. Glyph origins and outline points share the same em coordinate space.
use super::Align;
use glam::Vec2;
use harfrust::{Buffer, BufferFlags, ShapeOptions, ShaperFont};
use skrifa::{DrawMemory, Font, GlyphId, PathSink, ScalerFont};

const TOLERANCE: f32 = 1. / 2048.;
const POINT_BUDGET: usize = 120_000;
const TOO_COMPLEX: &str = "The outlines are too complex. Shorten the text or change fonts";

#[derive(Debug)]
pub(super) struct Glyph {
    pub(super) contours: Vec<Vec<Vec2>>,
    /// UTF-8 byte offset of the source cluster, including preceding lines.
    pub(super) index: usize,
}

#[derive(Default)]
struct Pen {
    em: f32,
    remaining: usize,
    failed: bool,
    path: Vec<Vec2>,
    contours: Vec<Vec<Vec2>>,
}

// Test in font units. Unevenly spaced controls can make a straight stroke
// accelerate along its chord. Sampling it would create slivers after layout
// rounds to f32. Keep reversals and loops, even when all controls are collinear.
fn straight(start: Vec2, controls: &[Vec2], end: Vec2) -> bool {
    let a = start.as_dvec2();
    let chord = end.as_dvec2() - a;
    let length2 = chord.length_squared();
    if length2 == 0. {
        return controls.iter().all(|&p| p == start);
    }
    let mut previous = 0.;
    for p in controls {
        let offset = p.as_dvec2() - a;
        let along = chord.dot(offset);
        if chord.perp_dot(offset) != 0. || along < previous || along > length2 {
            return false;
        }
        previous = along;
    }
    true
}

impl Pen {
    fn push(&mut self, p: Vec2) {
        if self.path.last() == Some(&p) {
            return;
        }
        if self.remaining == 0 || !p.is_finite() {
            self.failed = true;
            return;
        }
        self.remaining -= 1;
        self.path.push(p);
    }

    // The linear interpolation error on a parameter interval h is bounded
    // by max |B''| * h² / 8. Measure curvature before positioning the glyph.
    fn curve(&mut self, error: f32, sample: impl Fn(f32) -> Vec2) {
        let steps = (error * self.em / TOLERANCE).sqrt().ceil().max(1.) as usize;
        if self.failed || !error.is_finite() || steps > self.remaining {
            self.failed = true;
            return;
        }
        for i in 1..=steps {
            self.push(sample(i as f32 / steps as f32));
        }
    }
}

impl PathSink for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.close();
        self.push(Vec2::new(x, y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.push(Vec2::new(x, y));
    }

    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        let Some(&a) = self.path.last() else {
            self.failed = true;
            return;
        };
        let b = Vec2::new(cx, cy);
        let c = Vec2::new(x, y);
        if straight(a, &[b], c) {
            self.push(c);
            return;
        }
        self.curve(0.25 * (a - 2. * b + c).length(), |t| {
            a.lerp(b, t).lerp(b.lerp(c, t), t)
        });
    }

    fn curve_to(&mut self, cx: f32, cy: f32, dx: f32, dy: f32, x: f32, y: f32) {
        let Some(&a) = self.path.last() else {
            self.failed = true;
            return;
        };
        let b = Vec2::new(cx, cy);
        let c = Vec2::new(dx, dy);
        let d = Vec2::new(x, y);
        if straight(a, &[b, c], d) {
            self.push(d);
            return;
        }
        let bound = (a - 2. * b + c).length().max((b - 2. * c + d).length());
        self.curve(0.75 * bound, |t| {
            let mid = b.lerp(c, t);
            a.lerp(b, t).lerp(mid, t).lerp(mid.lerp(c.lerp(d, t), t), t)
        });
    }

    fn close(&mut self) {
        if self.path.first() == self.path.last() {
            self.path.pop();
        }
        if self.path.len() >= 3 {
            self.contours.push(std::mem::take(&mut self.path));
        } else {
            self.path.clear();
        }
    }
}

impl Pen {
    fn draw(
        &mut self,
        scaler: &ScalerFont,
        id: u32,
        origin: Vec2,
        index: usize,
    ) -> Result<Glyph, String> {
        let outline = scaler
            .outline(GlyphId::new(id))
            .ok_or("No vector outline")?;
        outline
            .draw(DrawMemory::Scratch, self)
            .map_err(|_| "Invalid vector outline")?;
        self.close();
        if self.failed {
            return Err(TOO_COMPLEX.into());
        }
        if self.contours.is_empty() {
            return Err("No visible outline".into());
        }
        let mut contours = std::mem::take(&mut self.contours);
        for p in contours.iter_mut().flatten() {
            *p = origin + *p * self.em;
        }
        Ok(Glyph { contours, index })
    }
}

fn open_font(bytes: &[u8]) -> Result<Font, String> {
    // The font model owns its source. Borrow the embedded faces directly.
    use epaint_default_fonts::{HACK_REGULAR, UBUNTU_LIGHT};
    let font = [UBUNTU_LIGHT, HACK_REGULAR]
        .into_iter()
        .find(|&face| std::ptr::eq(face, bytes) || face == bytes)
        .and_then(|face| Font::new(face, 0));
    font.ok_or_else(|| "Choose the bundled Ubuntu Light or Hack Regular font".into())
}

pub(super) fn layout(
    font: &[u8],
    text: &str,
    tracking: f32,
    leading: f32,
    align: Align,
) -> Result<Vec<Glyph>, String> {
    if text.chars().take(257).count() > 256 || text.split('\n').count() > 8 {
        return Err("Use at most 256 characters and 8 lines".into());
    }
    if !(-0.1..=1.).contains(&tracking) || !(0.5..=3.).contains(&leading) {
        return Err("Choose tracking from −0.1 to 1 em and line spacing from 0.5 to 3".into());
    }
    let font = open_font(font)?;
    let scaler = ScalerFont::unhinted(font, None);
    let shaper = ShaperFont::new(scaler.font());
    let em = 1. / f32::from(scaler.font().units_per_em());
    let metrics = scaler
        .metrics()
        .h_line()
        .ok_or("Font has no line metrics")?;
    let line_step = (metrics.ascender - metrics.descender + metrics.line_gap) * em * leading;
    if !line_step.is_finite() || line_step <= 0. {
        return Err("Font has invalid line metrics".into());
    }
    let mut pen = Pen {
        em,
        remaining: POINT_BUDGET,
        ..Default::default()
    };
    let mut buffer = Buffer::new();
    buffer.set_flags(
        BufferFlags::BEGINNING_OF_TEXT
            | BufferFlags::END_OF_TEXT
            | BufferFlags::REMOVE_DEFAULT_IGNORABLES,
    );
    let mut glyphs = Vec::new();
    let mut base = 0;
    for (row, raw) in text.split('\n').enumerate() {
        buffer.clear();
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        for (offset, c) in line.char_indices() {
            let c = if c == '\t'
                || (c.is_whitespace() && scaler.font().charmap().map_unicode(c).is_none())
            {
                ' '
            } else {
                c
            };
            buffer.push(c as u32, (base + offset) as u32);
        }
        base += raw.len() + 1;
        if line.is_empty() {
            continue;
        }
        buffer.guess_segment_properties();
        harfrust::shape(&shaper, &mut buffer, ShapeOptions::new())
            .map_err(|e| format!("Cannot shape line {}. {e}", row + 1))?;
        if !buffer.allocation_successful() || buffer.len() > 1024 {
            return Err(TOO_COMPLEX.into());
        }
        let first = glyphs.len();
        let mut prior = None;
        let mut cursor = Vec2::new(0., -(row as f32) * line_step);
        for (info, position) in buffer.glyph_infos().iter().zip(buffer.glyph_positions()) {
            let index = info.cluster as usize;
            let ch = text
                .get(index..)
                .and_then(|s| s.chars().next())
                .ok_or("Invalid text cluster")?;
            if prior.is_some() && prior != Some(index) {
                cursor.x += tracking;
            }
            prior = Some(index);
            let origin =
                cursor + Vec2::new(position.x_offset as f32, position.y_offset as f32) * em;
            let advance = Vec2::new(position.x_advance as f32, position.y_advance as f32) * em;
            if ch == '\t' && advance.x > 0. {
                let stop = 4. * advance.x;
                cursor.x = ((cursor.x / stop).floor() + 1.) * stop;
            } else {
                cursor += advance;
            }
            if ch.is_whitespace() {
                continue;
            }
            if info.glyph_id == 0 {
                return Err(format!(
                    "The font cannot draw ‘{ch}’ (U+{:04X}) on line {}. Change the character or font",
                    ch as u32,
                    row + 1
                ));
            }
            glyphs.push(
                pen.draw(&scaler, info.glyph_id, origin, index)
                    .map_err(|why| format!("Cannot draw ‘{ch}’ on line {}. {why}", row + 1))?,
            );
        }
        let shift = match align {
            Align::Left => 0.,
            Align::Center => cursor.x * 0.5,
            Align::Right => cursor.x,
        };
        for glyph in &mut glyphs[first..] {
            for contour in &mut glyph.contours {
                for p in contour.iter_mut() {
                    p.x -= shift;
                    if !p.is_finite() {
                        return Err("Invalid text outline coordinates".into());
                    }
                }
                contour.dedup();
                if contour.first() == contour.last() {
                    contour.pop();
                }
                if contour.len() < 3 {
                    return Err("The text contains a collapsed outline. Change the font".into());
                }
            }
        }
    }
    if glyphs.is_empty() {
        return Err("Enter at least one visible character".into());
    }
    Ok(glyphs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use epaint_default_fonts::{HACK_REGULAR, UBUNTU_LIGHT};

    fn first(g: &Glyph) -> Vec2 {
        g.contours[0][0]
    }

    #[test]
    fn both_fonts_keep_holes_and_disconnected_components() {
        for face in [UBUNTU_LIGHT, HACK_REGULAR] {
            let letters = layout(face, "O B i", 0., 1., Align::Left).unwrap();
            assert_eq!(
                letters.iter().map(|g| g.index).collect::<Vec<_>>(),
                [0, 2, 4]
            );
            assert_eq!(
                letters.iter().map(|g| g.contours.len()).collect::<Vec<_>>(),
                [2, 3, 2]
            );
            for path in letters.iter().flat_map(|g| &g.contours) {
                assert!(path.iter().all(|p| p.is_finite()));
                assert!(path.len() >= 3 && path.first() != path.last());
                assert!(path.windows(2).all(|pair| pair[0] != pair[1]));
            }
            let area = |path: &[Vec2]| {
                path.iter()
                    .zip(path.iter().cycle().skip(1))
                    .map(|(&a, &b)| a.perp_dot(b))
                    .sum::<f32>()
            };
            assert!(area(&letters[0].contours[0]) * area(&letters[0].contours[1]) < 0.);
        }
    }

    #[test]
    fn offsets_use_original_utf8_and_clusters_keep_their_marks() {
        let letters = layout(UBUNTU_LIGHT, "é\r\nΩ Ж", 0., 1., Align::Left).unwrap();
        assert_eq!(
            letters.iter().map(|g| g.index).collect::<Vec<_>>(),
            [0, 4, 7]
        );
        let plain = layout(HACK_REGULAR, "e\u{301}B", 0., 1., Align::Left).unwrap();
        let spaced = layout(HACK_REGULAR, "e\u{301}B", 0.125, 1., Align::Left).unwrap();
        assert_eq!(plain.last().unwrap().index, 3);
        for (a, b) in plain.iter().zip(spaced) {
            let delta = if a.index == 3 { 0.125 } else { 0. };
            assert!((first(&b).x - first(a).x - delta).abs() < 1e-5);
        }
    }

    #[test]
    fn each_line_aligns_by_advance_and_blank_lines_use_font_metrics() {
        let sample = |align| layout(HACK_REGULAR, "HH\n\nH", 0., 1.25, align).unwrap();
        let left = sample(Align::Left);
        let middle = sample(Align::Center);
        let right = sample(Align::Right);
        let advance = first(&left[1]).x - first(&left[0]).x;
        assert!((0.5..0.8).contains(&advance));
        for (i, count) in [(0, 2.), (2, 1.)] {
            assert!((first(&left[i]).x - first(&middle[i]).x - advance * count * 0.5).abs() < 1e-5);
            assert!((first(&left[i]).x - first(&right[i]).x - advance * count).abs() < 1e-5);
        }
        let metrics = ScalerFont::unhinted(open_font(HACK_REGULAR).unwrap(), Some(1.))
            .metrics()
            .h_line()
            .unwrap();
        let height = metrics.ascender - metrics.descender + metrics.line_gap;
        assert!((first(&left[0]).y - first(&left[2]).y - 2.5 * height).abs() < 1e-5);
        let tab = layout(HACK_REGULAR, "H\tH", 0., 1., Align::Left).unwrap();
        assert!((first(&tab[1]).x - first(&tab[0]).x - 4. * advance).abs() < 1e-5);
    }

    #[test]
    fn straight_beziers_collapse_only_when_controls_advance_in_order() {
        let mut pen = Pen {
            em: 0.001,
            remaining: 512,
            ..Default::default()
        };
        // Ubuntu Light k, final diagonal before the contour closes.
        pen.move_to(280., 337.);
        pen.quad_to(249., 306., 224., 281.);
        pen.curve_to(223., 280., 220., 277., 124., 181.);
        assert_eq!(
            pen.path,
            [
                Vec2::new(280., 337.),
                Vec2::new(224., 281.),
                Vec2::new(124., 181.)
            ]
        );
        pen.move_to(0., 0.);
        pen.quad_to(200., 0., 100., 0.);
        assert!(pen.path.iter().any(|v| v.x > 100.));
        pen.move_to(0., 0.);
        pen.curve_to(200., 0., -100., 0., 100., 0.);
        assert!(pen.path.windows(2).any(|p| p[0].x > p[1].x));
        assert!(!straight(Vec2::ZERO, &[Vec2::X], Vec2::ZERO));
        assert!(!straight(Vec2::ZERO, &[Vec2::Y], Vec2::X));
        assert!(!pen.failed);
    }

    #[test]
    fn ubuntu_k_keeps_its_diagonal_after_alignment_scaling_and_pivoting() {
        use crate::lettering::{Output, Title};
        let spaces = " ".repeat(255);
        for (text, align, size) in [
            ("k".to_owned(), Align::Center, 1.),
            (format!("{spaces}k"), Align::Left, 0.05),
            (format!("k{spaces}"), Align::Right, 100.),
        ] {
            let glyphs = layout(UBUNTU_LIGHT, &text, 1., 1., align).unwrap();
            let path = &glyphs[0].contours[0];
            let diagonal = Vec2::splat(0.056);
            assert!(
                path.iter()
                    .zip(path.iter().cycle().skip(1))
                    .any(|(&a, &b)| { (a - b).abs_diff_eq(diagonal, 0.00005) })
            );
            let title = Title {
                text,
                align,
                size,
                depth: 0.005,
                tracking: 1.,
                ..Default::default()
            };
            let geometry = title.build().unwrap();
            let letters = geometry.objects(&title, Output::Letters, glam::Vec3::ZERO);
            assert_eq!(letters.len(), 1);
            letters[0].mesh.validate().unwrap();
        }
    }

    #[test]
    fn subdivision_follows_the_error_bound_and_stops_at_budget() {
        let mut pen = Pen {
            em: 1.,
            remaining: 512,
            ..Default::default()
        };
        pen.move_to(0., 0.);
        pen.curve_to(0., 1., 1., 1., 1., 0.);
        let n = pen.path.len() - 1;
        for (i, segment) in pen.path.windows(2).enumerate() {
            let t = (i as f32 + 0.5) / n as f32;
            let actual = Vec2::new(t * t * (3. - 2. * t), 3. * t * (1. - t));
            assert!(actual.distance(segment[0].lerp(segment[1], 0.5)) <= TOLERANCE);
        }
        pen.remaining = 2;
        pen.quad_to(0., -1., 0., 0.);
        assert!(pen.failed);
        assert_eq!(pen.path.len(), n + 1);
    }

    #[test]
    fn malformed_input_and_missing_glyphs_do_not_produce_replacement_boxes() {
        let draw = |text: &str| layout(UBUNTU_LIGHT, text, 0., 1., Align::Left);
        let message = draw("OK\n🦊").unwrap_err();
        assert!(message.contains("U+1F98A") && message.contains("line 2"));
        assert!(draw("\t \n").is_err());
        assert!(draw(&"A".repeat(256)).is_ok());
        assert!(draw(&"A".repeat(257)).is_err());
        assert!(draw(&"A\n".repeat(8)).is_err());
        assert!(layout(&[], "A", 0., 1., Align::Left).is_err());
        assert!(layout(HACK_REGULAR, "A", f32::NAN, 1., Align::Left).is_err());
        assert!(layout(HACK_REGULAR, "A", 0., f32::INFINITY, Align::Left).is_err());
    }
}
