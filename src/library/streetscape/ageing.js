/**
 * NEngine Sign and Paint Ageing
 *
 * How a finish wears as a function of years, sun, rain and salt. Rates are working assumptions: each
 * finish lists the years after which an exposed face looks clearly bleached, flaked, dirty or rusty.
 * `evalAgeing` returns fractions that rise from 0 towards 1.
 */

const row = (bleach, flake, dirt, rust, note) => Object.freeze({ bleach, flake, dirt, rust, basis: 'assumed', note });

/** Years to a clearly visible effect in full sun and rain; `Infinity` where a finish does not wear that way. */
export const FINISHES = Object.freeze({
  oil_paint_tin: row(14, 11, 12, 13, 'signwriter\'s oil paint on sheet iron: lifts from the edges, rusts under the nails'),
  oil_paint_timber: row(16, 12, 14, Infinity, 'oil paint on boards: checks and flakes along the grain'),
  bare_timber: row(9, Infinity, 12, Infinity, 'silvers in a few summers'),
  enamel: row(140, 60, 18, 45, 'vitreous enamel: colour holds, chips rust'),
  cast_metal: row(Infinity, Infinity, 16, 30, 'letters keep their shape, dirt runs below them'),
  acrylic: row(9, Infinity, 8, 30, 'back-lit acrylic yellows and dulls'),
  vinyl_print: row(4, 14, 6, 18, 'solvent print on vinyl: reds go first'),
  cut_vinyl: row(8, 9, 6, Infinity, 'cut film shrinks and lifts at its ends'),
  gilding: row(80, 40, 20, Infinity, 'gold leaf on glass or timber'),
  limewash: row(10, 5, 8, Infinity, 'distemper or limewash on masonry: rubs away'),
  masonry_paint: row(22, 16, 14, Infinity, 'oil paint on brick or render'),
  glazed_tile: row(Infinity, 90, 15, Infinity, 'glaze holds, edges chip'),
  carved_stone: row(Infinity, 160, 22, Infinity, 'arrises soften, dirt fills the cuts'),
  paper: row(0.5, 0.8, 0.7, Infinity, 'weeks, not years'),
});

const reach = (years, half) => (half === Infinity ? 0 : 1 - Math.exp((-Math.LN2 * years) / half));

/**
 * finish: key of `FINISHES`. years since it was made or last repainted. sun, rain, salt: exposure, 0
 * sheltered, 1 open street, up to 2 on a sea front. Returns `{ age, bleach, flake, dirt, rust, rain }`.
 */
export function evalAgeing(finish, { years = 10, sun = 1, rain = 1, salt = 0 } = {}) {
  const f = Object.hasOwn(FINISHES, finish) ? FINISHES[finish] : null;
  if (!f) throw new RangeError(`evalAgeing: unknown finish "${finish}" (expected ${Object.keys(FINISHES).join(', ')})`);
  for (const [k, v, hi] of [['years', years, 5000], ['sun', sun, 2], ['rain', rain, 2], ['salt', salt, 2]]) if (!(v >= 0 && v <= hi)) throw new RangeError(`evalAgeing: ${k} must lie within 0 and ${hi} (got ${v})`);
  const bleach = reach(years * sun, f.bleach), flake = reach(years * (0.25 + 0.45 * rain + 0.3 * sun), f.flake), dirt = reach(years * (0.3 + 0.7 * rain), f.dirt), rust = reach(years * (0.15 + 0.85 * rain) * (1 + salt), f.rust);
  return { age: Math.max(0.6 * bleach, flake, 0.7 * dirt, 0.8 * rust), bleach, flake, dirt, rust, rain: 0.6 * dirt * Math.min(1, rain) };
}
