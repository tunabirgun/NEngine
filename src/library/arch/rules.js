/**
 * NEngine Architectural Proportion Rules (Pure Data & Geometry, No Rendering Dependency)
 *
 *   1. `ARCH_SOURCES`, `rule`        : citations and the provenance of every proportion
 *   2. `COLUMN_ORDERS`, ...          : height to diameter, diminution, entasis, spacing
 *   3. `archCurve`, `ARCH_PROFILES`  : arches built from true circular arcs, with offsets
 *   4. `STAIR_LIMITS`, `stairPlan`   : rise and going by class, straight and winding flights
 *   5. `TATAMI`, `tatamiLayout`      : mat modules and arrangements without four-corner joints
 *   6. `ARCH_RULE_CODES`, `checkArch`: the checks behind `auditArchitecture`
 *
 * Metres and radians throughout. A quantity is `{ value, lo, hi, basis, src }` as in the physical
 * registry; `unverified: true` marks a working proportion for which no measured source was read.
 */

const PI = Math.PI;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function need(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${fn}: ${label} must be finite and positive (got ${value})`);
  }
  return value;
}

function pick(table, key, fn, what) {
  if (!Object.prototype.hasOwnProperty.call(table, key)) {
    throw new RangeError(`${fn}: unknown ${what} "${key}" (expected one of: ${Object.keys(table).join(', ')})`);
  }
  return table[key];
}

// ── 1. Provenance ────────────────────────────────────────────────────────────

/** Citations used by the kit beyond the shared registry; pass as `sources` to `validateVariant`. */
export const ARCH_SOURCES = Object.freeze({
  GEOMETRY: 'Derived from the stated geometric construction',
  JAANUS_KYOMA: 'JAANUS, Columbia University, "kyoma" (Kyoto bay of 6.5 shaku)',
  JAANUS_KAMOI: 'JAANUS, Columbia University, "kamoi" (lintel over sliding doors)',
  WASHITSU: 'Wikipedia, "Washitsu" (common room sizes in mats)',
  STOA_ATTALOS: 'Wikipedia, "Stoa of Attalos"',
  KARNAK: 'Digital Karnak, University of California, "Hypostyle Hall" (column heights and capitals)',
  PERSIAN_COLUMN: 'Wikipedia, "Persian column"',
  HAGIA_SOPHIA: 'Wikipedia, "Hagia Sophia"',
  PANTHEON: 'Wikipedia, "Pantheon, Rome"',
  LIONS_COURT: 'Wikipedia, "Court of the Lions"',
  FONTENAY: 'Wikipedia, "Abbey of Fontenay"',
  AMIENS: 'Wikipedia, "Amiens Cathedral"',
  IWAN: 'Wikipedia, "Iwan"',
  SULEYMANIYE: 'Wikipedia, "Suleymaniye Mosque"',
  RAISED_FLOOR: 'Wikipedia, "Raised floor"',
  SAWTOOTH: 'Wikipedia, "Saw-tooth roof"',
  ST_PANCRAS: 'Wikipedia, "St Pancras railway station"',
  CRYSTAL_PALACE: 'Wikipedia, "The Crystal Palace"',
  BARCELONA: 'Wikipedia, "Barcelona Pavilion"',
  BARBICAN: 'Wikipedia, "Barbican Estate"',
  EAMES: 'Wikipedia, "Eames House"',
  SIHEYUAN: 'Wikipedia, "Siheyuan"',
  VARENGEVILLE: 'The Metropolitan Museum of Art, 63.228.1, boiserie from the Hotel de Varengeville',
});

/** A proportion with its plausible spread, provenance class and source key. */
export const rule = (value, lo, hi, basis, src, extra = {}) => ({ value, lo, hi, basis, src, ...extra });
const guess = (value, lo, hi) => rule(value, lo, hi, 'assumed', 'ASSUMED', { unverified: true });
const vitruvius = (value, lo = value, hi = value) => rule(value, lo, hi, 'spec', 'VITRUVIUS');

/** Roman foot in metres, for the treatise rules stated in feet. */
export const ROMAN_FOOT = 0.296;

// ── 2. Columns ───────────────────────────────────────────────────────────────

/**
 * Supports by order. Lengths are in lower diameters `D`.
 *   ratio     total height, base and capital included
 *   gap       clear intercolumniation, in D, that the usual lintel or arch can cross
 *   taper     upper over lower diameter; `vitruvius` applies the diminution table
 *   entasis   greatest swelling over the straight taper, in lower radii
 *   base, capital   heights; `abacus` breadth of the topmost block
 */
export const COLUMN_ORDERS = deepFreeze({
  doric: { ratio: vitruvius(7, 5.5, 8), gap: vitruvius(3, 1.25, 3.1), taper: 'vitruvius', entasis: 0.02, flutes: 20, base: 0, capital: 0.5, abacus: 13 / 12, material: 'statuary' },
  ionic: { ratio: vitruvius(9, 8, 10), gap: vitruvius(2.25, 1.5, 3.1), taper: 'vitruvius', entasis: 0.018, flutes: 24, base: 0.5, capital: 0.5, abacus: 19 / 18, material: 'statuary' },
  corinthian: { ratio: rule(29 / 3, 8.6, 10.7, 'calc', 'VITRUVIUS'), gap: vitruvius(2.25, 1.5, 3.1), taper: 'vitruvius', entasis: 0.018, flutes: 24, base: 0.5, capital: 1, abacus: Math.SQRT2, material: 'statuary' },
  tuscan: { ratio: vitruvius(7, 6, 8), gap: vitruvius(3, 1.5, 4.5), taper: 0.75, entasis: 0.03, flutes: 0, base: 0.5, capital: 0.5, abacus: 1, material: 'travertine' },
  papyrus_bud: { ratio: rule(5.4, 4.2, 6.5, 'est', 'KARNAK'), gap: guess(1.1, 0.7, 1.8), taper: 0.86, entasis: 0, flutes: 0, base: 0.16, capital: 1.15, abacus: 0.86, material: 'sandstone' },
  papyrus_bell: { ratio: rule(6.2, 5, 7, 'est', 'KARNAK'), gap: guess(1.4, 0.8, 2.2), taper: 0.9, entasis: 0, flutes: 0, base: 0.16, capital: 1.1, abacus: 0.92, material: 'sandstone' },
  persian: { ratio: guess(11.5, 9.5, 13), gap: guess(3.6, 2.5, 5), taper: 0.88, entasis: 0, flutes: 32, base: 0.85, capital: 3, abacus: 2.5, material: 'limestone' },
  byzantine: { ratio: guess(7.6, 6, 9.5), gap: guess(3, 2, 4.5), taper: 0.86, entasis: 0.02, flutes: 0, base: 0.4, capital: 1.25, abacus: 1.62, material: 'statuary' },
  nasrid: { ratio: guess(12.5, 9.5, 15), gap: guess(4.5, 3, 9), taper: 1, entasis: 0, flutes: 0, base: 0.6, capital: 2.5, abacus: 1.85, material: 'statuary' },
  romanesque: { ratio: guess(4.6, 3, 6.5), gap: guess(1.8, 1.2, 3.5), taper: 1, entasis: 0, flutes: 0, base: 0.42, capital: 0.95, abacus: 1.36, material: 'limestone' },
  colonnette: { ratio: guess(7.8, 5.5, 11), gap: guess(3.5, 2, 6), taper: 1, entasis: 0, flutes: 0, base: 0.42, capital: 0.95, abacus: 1.36, material: 'limestone' },
  gothic: { ratio: guess(6.5, 3.5, 12), gap: guess(3, 1.8, 6), taper: 1, entasis: 0, flutes: 0, base: 0.62, capital: 0.42, abacus: 1.32, material: 'limestone' },
  timber: { ratio: guess(10, 7.5, 14), gap: guess(8, 4, 13), taper: 0.94, entasis: 0.012, flutes: 0, base: 0.34, capital: 1.75, abacus: 3.6, material: 'cypress' },
  cast_iron: { ratio: guess(20, 14, 30), gap: guess(16, 8, 45), taper: 0.86, entasis: 0, flutes: 0, base: 1.8, capital: 1.2, abacus: 1.9, material: 'iron' },
  pilotis: { ratio: guess(9, 5, 16), gap: guess(12, 5, 20), taper: 1, entasis: 0, flutes: 0, base: 0, capital: 0, abacus: 1, material: 'concrete' },
  mushroom: { ratio: guess(7, 4.5, 14), gap: guess(9, 4, 14), taper: 1, entasis: 0, flutes: 0, base: 0, capital: 1.35, abacus: 4.2, material: 'concrete' },
  cruciform: { ratio: guess(18, 14, 24), gap: guess(36, 20, 45), taper: 1, entasis: 0, flutes: 0, base: 0, capital: 0, abacus: 1, material: 'chrome' },
});

/** Vitruvian spacing classes: clear gap and column height, both in lower diameters. */
export const INTERCOLUMNIATION = deepFreeze({
  pycnostyle: { gap: vitruvius(1.5), ratio: vitruvius(10) },
  systyle: { gap: vitruvius(2), ratio: vitruvius(9.5) },
  eustyle: { gap: vitruvius(2.25), centre: vitruvius(3), ratio: vitruvius(9.5) },
  diastyle: { gap: vitruvius(3), ratio: vitruvius(8.5) },
  // The widest class carries timber beams, so its upper bound is a choice rather than a rule.
  araeostyle: { gap: rule(3.5, 3, 4.5, 'assumed', 'VITRUVIUS', { unverified: true }), ratio: vitruvius(8) },
});

/** Clear gap in diameters that a stone lintel may bridge; timber, iron and arches go further. */
export const STONE_LINTEL_GAP = deepFreeze(rule(2.25, 1.25, 3.1, 'spec', 'VITRUVIUS'));

/** Upper over lower shaft diameter for a column of `height` metres (Vitruvius III.3.12). */
export function shaftDiminution(height) {
  const feet = need(height, 'height', 'shaftDiminution') / ROMAN_FOOT;
  if (feet <= 15) return 5 / 6;
  if (feet <= 20) return 5.5 / 6.5;
  if (feet <= 30) return 6 / 7;
  if (feet <= 40) return 6.5 / 7.5;
  return 7 / 8;
}

/** Shaft radius at `t` from foot (0) to neck (1): straight taper plus a shallow entasis. */
export function shaftRadius(t, foot, neck, entasis = 0) {
  return foot + (neck - foot) * t + entasis * foot * 4 * t * (1 - t);
}

export const columnOrder = (order) => pick(COLUMN_ORDERS, order, 'columnOrder', 'order');

/** Resolves `{ diameter, height, ratio }` from whichever of the two dimensions is given. */
export function columnSize(order, { diameter = null, height = null, ratio = null } = {}) {
  const spec = columnOrder(order);
  const k = ratio ?? (diameter && height ? height / diameter : spec.ratio.value);
  if (diameter == null && height == null) throw new RangeError('columnSize: give a diameter or a height');
  const d = diameter ?? need(height, 'height', 'columnSize') / k;
  return { diameter: need(d, 'diameter', 'columnSize'), height: height ?? d * k, ratio: k };
}

/** Axis-to-axis spacing for a spacing class name or a clear gap in diameters. */
export function axialSpacing(diameter, spacing) {
  const gap = typeof spacing === 'number' ? spacing : pick(INTERCOLUMNIATION, spacing, 'axialSpacing', 'spacing class').gap.value;
  return need(diameter, 'diameter', 'axialSpacing') * (1 + gap);
}

// ── 3. Arches ────────────────────────────────────────────────────────────────

/**
 * Arch families. `build(half, opts)` returns the left half as arcs from the springing to the
 * crown: `{ cx, cy, r, a0, a1, side }`, angles about `+X`, `side` +1 where the arc bulges out
 * of the opening and -1 on the reversed upper sweep of an ogee.
 */
export const ARCH_PROFILES = deepFreeze({
  round: { label: 'Round', eraStart: -400, eraEnd: null, rise: rule(0.5, 0.5, 0.5, 'calc', 'GEOMETRY'), build: (h) => [{ cx: 0, cy: 0, r: h, a0: PI, a1: PI / 2, side: 1 }] },
  segmental: {
    label: 'Segmental', eraStart: -400, eraEnd: null, rise: rule(0.18, 0.08, 0.45, 'calc', 'GEOMETRY'),
    build(h, { rise }) {
      const r = (h * h + rise * rise) / (2 * rise);
      return [{ cx: 0, cy: rise - r, r, a0: Math.atan2(r - rise, -h), a1: PI / 2, side: 1 }];
    },
  },
  equilateral: { label: 'Equilateral pointed', eraStart: 1140, eraEnd: null, rise: rule(Math.sqrt(3) / 2, 0.86, 0.87, 'calc', 'GEOMETRY'), build: (h) => pointed(h, 2 * h) },
  lancet: { label: 'Lancet', eraStart: 1180, eraEnd: null, rise: rule(1.19, 0.95, 2.2, 'calc', 'GEOMETRY'), build: (h, { sharpness = 1.66 }) => pointed(h, 2 * h * sharpness) },
  drop: { label: 'Drop pointed', eraStart: 750, eraEnd: null, rise: rule(0.71, 0.52, 0.86, 'calc', 'GEOMETRY'), build: (h, { sharpness = 0.76 }) => pointed(h, 2 * h * sharpness) },
  horseshoe: {
    label: 'Horseshoe', eraStart: 700, eraEnd: 1500, rise: rule(0.87, 0.6, 1.1, 'calc', 'GEOMETRY'),
    // The centre stands above the springing by `lift` of the radius, so the jambs pinch in.
    build(h, { lift = 0.4 }) {
      const r = h / Math.sqrt(1 - lift * lift);
      return [{ cx: 0, cy: lift * r, r, a0: PI + Math.asin(lift), a1: PI / 2, side: 1 }];
    },
  },
  ogee: {
    label: 'Ogee', eraStart: 1300, eraEnd: 1550, rise: rule(0.78, 0.6, 1.05, 'calc', 'GEOMETRY'),
    build(h, { turn = 0.92, sweep = 2.1 }) {
      const r2 = Math.max(h * sweep, (h * Math.cos(turn)) / (1 - Math.cos(turn)) * 1.02);
      const cx = -(h + r2) * Math.cos(turn);
      const cy = (h + r2) * Math.sin(turn);
      return [{ cx: 0, cy: 0, r: h, a0: PI, a1: PI - turn, side: 1 }, { cx, cy, r: r2, a0: -turn, a1: -Math.acos(-cx / r2), side: -1 }];
    },
  },
  tudor: { label: 'Tudor', eraStart: 1450, eraEnd: 1620, rise: rule(0.28, 0.22, 0.36, 'calc', 'GEOMETRY'), build: (h) => fourCentred(h, 0.4, 1.12, 2.2) },
  keel: { label: 'Four-centred keel', eraStart: 830, eraEnd: 1750, rise: rule(0.56, 0.42, 0.72, 'calc', 'GEOMETRY'), build: (h) => fourCentred(h, 0.86, 0.95, 2.1) },
});

// Two arcs of radius `r` struck from the springing line, meeting on the axis.
function pointed(half, r) {
  const cx = r - half;
  return [{ cx, cy: 0, r, a0: PI, a1: PI - Math.acos(cx / r), side: 1 }];
}

// Small haunch arcs from the springing line, then long arcs struck from below it.
function fourCentred(half, haunch, turn, reach) {
  const r1 = half * haunch;
  const c1 = -(half - r1);
  const r2 = half * reach;
  const cx = c1 + (r2 - r1) * Math.cos(turn);
  const cy = -(r2 - r1) * Math.sin(turn);
  if (cx <= 0) throw new RangeError('fourCentred: the upper arcs must cross the axis');
  return [{ cx: c1, cy: 0, r: r1, a0: PI, a1: PI - turn, side: 1 }, { cx, cy, r: r2, a0: PI - turn, a1: PI - Math.acos(cx / r2), side: 1 }];
}

/**
 * Intrados of an arch over `span`: `points` run from the left springing `[-span/2, 0]` over the
 * crown to the right, `normals` point out of the opening. `rise`, `maxHalf` (a horseshoe swells
 * past its jambs), the left-half `arcs` and `offset(d)`, the concentric curve `d` outside it with
 * its own crown mitre and its feet on the springing line.
 */
export function archCurve(profile, span, opts = {}) {
  const spec = pick(ARCH_PROFILES, profile, 'archCurve', 'arch profile');
  const half = need(span, 'span', 'archCurve') / 2;
  const segments = Math.max(4, Math.round(opts.segments ?? 24));
  const rise = opts.rise ?? spec.rise.value * span;
  if (profile === 'segmental' && !(rise > 0 && rise <= half)) throw new RangeError('archCurve: a segmental rise must lie in (0, span/2]');
  const arcs = spec.build(half, { ...opts, rise });
  const total = arcs.reduce((s, a) => s + Math.abs(a.a1 - a.a0) * a.r, 0);
  const left = [];
  arcs.forEach((arc, i) => {
    const n = Math.max(2, Math.round((segments / 2) * ((Math.abs(arc.a1 - arc.a0) * arc.r) / total)));
    for (let k = i ? 1 : 0; k <= n; k++) {
      const a = arc.a0 + ((arc.a1 - arc.a0) * k) / n;
      left.push({ arc: i, a, x: arc.cx + arc.r * Math.cos(a), y: arc.cy + arc.r * Math.sin(a), nx: arc.side * Math.cos(a), ny: arc.side * Math.sin(a) });
    }
  });
  left[0].x = -half;
  left[0].y = 0;
  const crown = left[left.length - 1];
  crown.x = 0;
  const mirror = (list) => [...list, ...list.slice(0, -1).reverse().map(([x, y]) => [-x, y])];

  const offset = (d) => {
    if (d === 0) return mirror(left.map((p) => [p.x, p.y]));
    const last = arcs[arcs.length - 1];
    const reach = last.r + last.side * d;
    // A reversed upper sweep would throw its mitre far up the axis; blunt it to a finial.
    const apex = [0, Math.min(last.cy + last.side * Math.sqrt(Math.max(0, reach * reach - last.cx * last.cx)), crown.y + 1.9 * d)];
    const out = left.map((p, i) => {
      if (i === left.length - 1) return apex;
      if (i === 0) {
        const r = arcs[0].r + d;
        return [arcs[0].cx - Math.sqrt(Math.max(0, r * r - arcs[0].cy * arcs[0].cy)), 0];
      }
      return [p.x + p.nx * d, p.y + p.ny * d];
    });
    // Past the mitre the two sides would cross; hold those points on the crown.
    for (let i = 1; i < out.length - 1; i++) if (out[i][0] > -1e-9 || out[i][1] > apex[1]) out[i] = [Math.min(out[i][0], -1e-9), apex[1]];
    return mirror(out);
  };
  const points = mirror(left.map((p) => [p.x, p.y]));
  const normals = [
    ...left.slice(0, -1).map((p) => [p.nx, p.ny]), [0, 1],
    ...left.slice(0, -1).reverse().map((p) => [-p.nx, p.ny]),
  ];
  return { profile, span, rise: crown.y, half, maxHalf: Math.max(...points.map((p) => Math.abs(p[0]))), arcs, points, normals, offset };
}

/** Largest distance from the sampled curve to the circles it claims to be struck from. */
export function archResidual(curve) {
  let worst = 0;
  for (const [x, y] of curve.points) {
    const lx = -Math.abs(x);
    worst = Math.max(worst, Math.min(...curve.arcs.map((a) => Math.abs(Math.hypot(lx - a.cx, y - a.cy) - a.r))));
  }
  return worst;
}

// ── 4. Stairs ────────────────────────────────────────────────────────────────

/** Rise and going limits by class; `pace` bounds twice the rise plus the going. */
export const STAIR_LIMITS = deepFreeze({
  private: { rise: [0.15, 0.22], going: [0.22, 0.3], pace: [0.55, 0.7], basis: 'spec', src: 'ADK2013' },
  general: { rise: [0.15, 0.17], going: [0.25, 0.4], pace: [0.55, 0.7], basis: 'spec', src: 'ADK2013' },
  // Nine to ten Roman inches by one and a half to two feet.
  temple: { rise: [0.215, 0.25], going: [0.44, 0.6], pace: [0.87, 1.1], basis: 'spec', src: 'VITRUVIUS' },
  monumental: { rise: [0.1, 0.18], going: [0.3, 0.7], pace: [0.55, 0.95], basis: 'assumed', src: 'ASSUMED', unverified: true },
  veranda: { rise: [0.15, 0.42], going: [0.24, 0.8], pace: [0.55, 1.6], basis: 'assumed', src: 'ASSUMED', unverified: true },
});

/** Step count and exact rise for a climb of `height`, aiming at the middle of its class. */
export function stairPlan(height, { cls = 'general', steps = null, going = null } = {}) {
  const lim = pick(STAIR_LIMITS, cls, 'stairPlan', 'stair class');
  need(height, 'height', 'stairPlan');
  const target = (lim.rise[0] + lim.rise[1]) / 2;
  const n = steps ?? Math.max(1, Math.ceil(height / lim.rise[1] - 1e-9), Math.round(height / target));
  const rise = height / n;
  const g = going ?? Math.min(lim.going[1], Math.max(lim.going[0], (lim.pace[0] + lim.pace[1]) / 2 - 2 * rise));
  return { cls, steps: n, rise, going: g };
}

// ── 5. Tatami ────────────────────────────────────────────────────────────────

/** Mat sizes: `long` by `short`, always two to one within the border allowance. */
export const TATAMI = deepFreeze({
  general: { long: 1.82, short: 0.91, thickness: 0.05, basis: 'spec', src: 'JAANUS' },
  kyoto: { long: 1.91, short: 0.955, thickness: 0.05, basis: 'spec', src: 'JAANUS' },
});
/** Clear height under the sliding-door lintel and its thickness. */
export const KAMOI = deepFreeze({ height: rule(1.76, 1.7, 2, 'assumed', 'ASSUMED', { unverified: true }), thickness: rule(0.06, 0.04, 0.6, 'spec', 'JAANUS_KAMOI') });
/** Room sizes in mats as `[columns, rows]` of half mats. */
export const TATAMI_ROOMS = deepFreeze({ 3: [3, 2], 4.5: [3, 3], 6: [4, 3], 8: [4, 4], 10: [5, 4], 12: [6, 4], 15: [6, 5] });

/**
 * Auspicious arrangement for a room of `mats`: rectangles `{ c, r, w, h }` in half mats, with no
 * point where four mats meet. Deterministic search; an odd half mat goes to the centre.
 */
export function tatamiLayout(mats) {
  const [cols, rows] = pick(TATAMI_ROOMS, mats, 'tatamiLayout', 'room size');
  const cell = new Int16Array(cols * rows).fill(-1);
  const out = [];
  if ((cols * rows) % 2) {
    const c = (cols - 1) / 2;
    const r = (rows - 1) / 2;
    cell[r * cols + c] = 0;
    out.push({ c, r, w: 1, h: 1 });
  }
  const at = (c, r) => (c < 0 || r < 0 || c >= cols || r >= rows ? -2 : cell[r * cols + c]);
  // Four different mats around an inner point is the joint the arrangement must avoid.
  const crossed = (c, r) => {
    const q = [at(c - 1, r - 1), at(c, r - 1), at(c - 1, r), at(c, r)];
    return q.every((v) => v >= 0) && new Set(q).size === 4;
  };
  const fill = (w, h, c, r, id) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) cell[(r + j) * cols + c + i] = id; };
  const place = (k) => {
    while (k < cols * rows && cell[k] !== -1) k++;
    if (k === cols * rows) return true;
    const c = k % cols;
    const r = (k - c) / cols;
    const tries = (c + r) % 2 ? [[1, 2], [2, 1]] : [[2, 1], [1, 2]];
    for (const [w, h] of tries) {
      if (at(c + w - 1, r + h - 1) !== -1) continue;
      const id = out.length;
      fill(w, h, c, r, id);
      let good = true;
      for (let j = 0; j <= h && good; j++) for (let i = 0; i <= w && good; i++) if (crossed(c + i, r + j)) good = false;
      if (good) {
        out.push({ c, r, w, h });
        if (place(k)) return true;
        out.pop();
      }
      fill(w, h, c, r, -1);
    }
    return false;
  };
  if (!place(0)) throw new RangeError(`tatamiLayout: no arrangement of ${mats} mats`);
  return { cols, rows, mats: out };
}

/** Points where four mats meet, and mats that leave the grid, overlap, or break the 2:1 module. */
export function tatamiFaults({ cols, rows, mats }) {
  const faults = [];
  const cell = new Int16Array(cols * rows).fill(-1);
  mats.forEach(({ c, r, w, h }, id) => {
    const full = Math.max(w, h) === 2 && Math.min(w, h) === 1;
    if (!full && !(w === 1 && h === 1)) faults.push({ code: 'MODULE', at: [c, r] });
    for (let j = r; j < r + h; j++) for (let i = c; i < c + w; i++) {
      if (i < 0 || j < 0 || i >= cols || j >= rows || cell[j * cols + i] !== -1) faults.push({ code: 'OVERLAP', at: [i, j] });
      else cell[j * cols + i] = id;
    }
  });
  for (const v of cell) if (v === -1) { faults.push({ code: 'GAP' }); break; }
  for (let r = 1; r < rows; r++) for (let c = 1; c < cols; c++) {
    if (new Set([cell[(r - 1) * cols + c - 1], cell[(r - 1) * cols + c], cell[r * cols + c - 1], cell[r * cols + c]]).size === 4) faults.push({ code: 'FOUR_CORNERS', at: [c, r] });
  }
  return faults;
}

// ── 6. Checks ────────────────────────────────────────────────────────────────

export const ARCH_RULE_CODES = Object.freeze([
  'COLUMN_SLENDERNESS', 'COLUMN_SPACING', 'ARCH_GEOMETRY', 'STAIR_RISE_GOING', 'TATAMI_MODULE', 'ERA_MISMATCH',
]);

const outside = (v, lo, hi, slack = 1e-6) => v < lo - slack || v > hi + slack;
const fmt = (v) => Math.round(v * 1000) / 1000;

/**
 * Checks one `userData.arch` record and returns its violations. Records come from the kit:
 * `{ kind: 'column', order, diameter, height }`, `{ kind: 'spacing', gap, limit }`,
 * `{ kind: 'arch', profile, span, rise, points, opts }`, `{ kind: 'stair', cls, rise, going }`,
 * `{ kind: 'tatami', module, long, short, layout }`.
 */
export function checkArch(record, id = record?.kind) {
  const out = [];
  const fail = (code, message, measured, required, suggestedFix) => out.push({ code, id, measured, required, message: `${id}: ${message}`, suggestedFix });
  if (record.kind === 'column') {
    const { ratio } = columnOrder(record.order);
    const k = record.height / record.diameter;
    if (outside(k, ratio.lo, ratio.hi, 1e-4)) {
      fail('COLUMN_SLENDERNESS', `${record.order} column is ${fmt(k)} diameters tall`, fmt(k), [ratio.lo, ratio.hi], { action: 'resize', diameter: fmt(record.height / ratio.value) });
    }
  } else if (record.kind === 'spacing') {
    const [lo, hi] = record.limit;
    if (outside(record.gap, lo, hi, 1e-4)) fail('COLUMN_SPACING', `clear gap is ${fmt(record.gap)} diameters`, fmt(record.gap), [lo, hi], { action: 'respace', gap: fmt(Math.min(hi, Math.max(lo, record.gap))) });
  } else if (record.kind === 'arch') {
    const curve = archCurve(record.profile, record.span, record.opts);
    const residual = record.points ? archResidual({ ...curve, points: record.points }) : 0;
    const { lo, hi } = ARCH_PROFILES[record.profile].rise;
    const k = record.rise / record.span;
    if (residual > 1e-4) fail('ARCH_GEOMETRY', `${record.profile} arch strays ${fmt(residual)} m from its circles`, fmt(residual), 1e-4, { action: 'rebuild', profile: record.profile });
    else if (Math.abs(record.rise - curve.rise) > 1e-4) fail('ARCH_GEOMETRY', `rise ${fmt(record.rise)} m does not follow from the construction`, fmt(record.rise), fmt(curve.rise), { action: 'rebuild', profile: record.profile });
    else if (outside(k, lo, hi, 0.005)) fail('ARCH_GEOMETRY', `rises ${fmt(k)} of its span`, fmt(k), [lo, hi], { action: 'chooseProfile' });
  } else if (record.kind === 'stair') {
    const lim = pick(STAIR_LIMITS, record.cls, 'checkArch', 'stair class');
    const pace = 2 * record.rise + record.going;
    for (const [name, v, [lo, hi]] of [['rise', record.rise, lim.rise], ['going', record.going, lim.going], ['pace', pace, lim.pace]]) {
      if (outside(v, lo, hi, 1e-4)) fail('STAIR_RISE_GOING', `${name} ${fmt(v)} m is outside the ${record.cls} range`, fmt(v), [lo, hi], { action: 'replan', ...stairPlan(record.rise * (record.steps || 1), { cls: record.cls }) });
    }
  } else if (record.kind === 'tatami') {
    const mat = pick(TATAMI, record.module, 'checkArch', 'mat module');
    if (Math.abs(record.long - mat.long) > 0.012 || Math.abs(record.short - mat.short) > 0.012) fail('TATAMI_MODULE', `mat ${fmt(record.long)} x ${fmt(record.short)} m is off the ${record.module} module`, [record.long, record.short], [mat.long, mat.short], { action: 'resize', long: mat.long, short: mat.short });
    for (const f of tatamiFaults(record.layout)) fail('TATAMI_MODULE', `${f.code.toLowerCase().replace('_', ' ')} at ${f.at ?? 'the grid'}`, f.code, 'none', { action: 'relayout' });
  }
  return out;
}

/** Whether two year ranges share a year; `null` ends are open. */
export const erasOverlap = (a, b) => a[0] <= (b[1] ?? Infinity) && b[0] <= (a[1] ?? Infinity);

/** Common years of several ranges, or `null` when they never coexist. */
export function eraIntersection(ranges) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [a, b] of ranges) { lo = Math.max(lo, a); hi = Math.min(hi, b ?? Infinity); }
  return lo <= hi ? [lo, Number.isFinite(hi) ? hi : null] : null;
}
