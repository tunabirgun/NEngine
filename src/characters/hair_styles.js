/**
 * Cuts, headscarves and face hair for `dressHair()`.
 *
 * Every entry of `HAIR_STYLES` and `FACE_HAIR` is a function that adds its parts to a head `h`: `h.head` holds what sits
 * still on the head, `h.loose` what hangs and moves, `h.neck` and `h.chest` the wound and hanging ends of a shawl.
 */

import { clamp, lerp, pi as PI, tau as TAU } from '../core/math.js';
import { HEAD, RAD, V, angleOf, cloth, coil, curls, curve, fromCrown, hash, layout, lock, normalAt, onSkull, onSquare, scalp, smooth, strands, tube, unit } from './hair_geometry.js';

const { sin, cos, min, max, abs, floor, acos, hypot } = Math;

/** Lower edge of the hair round the head as `[degrees from the face, height in metres]`; one side, mirrored. */
export const HAIRLINES = Object.freeze({
  man: [[0, 0.088], [28, 0.087], [48, 0.070], [66, 0.046], [84, 0.030], [90, -0.012], [101, -0.016], [111, 0.004], [120, 0.002], [133, -0.040], [155, -0.066], [180, -0.070]],
  boy: [[0, 0.080], [30, 0.078], [52, 0.058], [72, 0.034], [90, 0.024], [97, -0.012], [104, 0.010], [118, 0.006], [132, -0.044], [180, -0.062]],
  thin: [[0, 0.106], [30, 0.108], [48, 0.092], [64, 0.058], [82, 0.032], [90, -0.012], [101, -0.016], [111, 0.004], [120, 0.002], [133, -0.040], [180, -0.070]],
  highDomed: [[0, 0.105], [26, 0.104], [46, 0.092], [60, 0.068], [70, 0.036], [78, 0.000], [86, -0.048], [98, -0.076], [120, -0.088], [150, -0.096], [180, -0.098]],
  receding: [[0, 0.093], [26, 0.095], [44, 0.110], [55, 0.102], [67, 0.060], [82, 0.032], [90, -0.012], [101, -0.016], [111, 0.004], [120, 0.002], [133, -0.040], [180, -0.070]],
  woman: [[0, 0.086], [30, 0.080], [54, 0.052], [76, 0.026], [92, -0.004], [108, -0.012], [126, -0.040], [155, -0.066], [180, -0.072]],
});

/** A hairline as heights from -1 to 1; `lean` lifts one corner of the forehead. */
export function lineOf(points, lean = 0) {
  const f = curve(points);
  return (phi) => f(abs(phi)) / HEAD[1] + lean * smooth(80, 20, abs(phi)) * (phi > 0 ? 1 : -1);
}

// ── Building blocks ─────────────────────────────────────────────────────────

/** Locks laid over the scalp. Each entry is `[from, to, own]` with `[degrees, height]` pairs; `rise` lifts the middle. */
function sweep(h, list, { width = 0.026, thick = 0.012, lift = 0.012, rise = 0.010, drop = 0.004, wiggle = 0, first = 300, start = 0.35, end = 0.16 } = {}) {
  list.forEach(([from, to, own = {}], n) => {
    const a = unit(from[0], from[1] / HEAD[1]);
    const z = unit(to[0], to[1] / HEAD[1]);
    const id = first + n;
    const path = Array.from({ length: 5 }, (_, i) => {
      const u = i / 4;
      const q = V().lerpVectors(a, z, u).normalize();
      q.x += 0.5 * wiggle * sin(u * 7 + id);
      const height = lerp(own.lift ?? lift, own.drop ?? drop, u ** 1.5) + (own.rise ?? rise) * sin(PI * u) + (own.kick ?? 0) * u ** 3;
      return onSkull(q.normalize(), height);
    });
    lock(h.head, path, {
      width: (own.width ?? width) * (0.88 + 0.24 * hash(id, h.seed)), thick: own.thick ?? thick, steps: 7, taper: [start, own.end ?? end],
      tint: (u, s) => h.tint(id, { along: lerp(0.2, 0.9, u), relief: 0.62 + 0.38 * s }),
    });
  });
}

/**
 * Hanging lengths: broad locks from under the top hair, past the temples and round the nape to `end(phi)`. `flare`
 * moves the ends outward, `curl` bends them in, `wave` ripples them, `blunt` is the width left at the tip.
 */
function curtain(h, { from = 62, count = 13, start = 0.098, end, puff = 0.026, flare = 0, curl = 0.008, wave = 0, width = 0.060, thick = 0.013, blunt = 0.62, first = 400 }) {
  for (let ring = 0; ring < 2; ring++) {
    for (let i = 0; i < count - ring; i++) {
      const phi = lerp(from, 360 - from, (i + 0.5 * ring) / (count - 1));
      const id = first + ring * 40 + i;
      const low = end(phi > 180 ? phi - 360 : phi) + 0.016 * (hash(id, h.seed) - 0.5) + 0.004 * ring;
      const phase = hash(id, h.seed, 8) * 2 + 0.5 * i;
      const lean = 14 * (hash(id, h.seed, 9) - 0.5);
      const path = Array.from({ length: 8 }, (_, k) => {
        const u = k / 7;
        const y = lerp(start - 0.03 * ring, low, u);
        const level = max(y, -0.030);
        const turn = phi + lean * u;
        const p = onSkull(unit(turn, level / HEAD[1]), lerp(puff * 0.25, puff, smooth(0, 0.34, u)) - 0.008 * ring);
        const r = 1 + flare * u * u - (curl * u ** 5) / 0.1;
        const w = wave * sin(u * 9.5 + phase) * smooth(0.1, 0.5, u);
        p.x *= r;
        p.z *= r;
        p.y -= max(0, level - y);
        p.x += w * (cos(turn * RAD) + 0.6 * sin(turn * RAD));
        p.z += w * (0.6 * cos(turn * RAD) - sin(turn * RAD));
        return p;
      });
      lock(h.loose, path, {
        width: width * (0.9 + 0.2 * hash(id, h.seed, 2)), thick: thick * h.body, steps: wave ? 12 : 9, sides: 6, taper: [0.55, blunt], belly: 0.70, bundle: ring * 40 + i,
        out: (p) => V(p.x, max(0, p.y) * 0.5, p.z), tint: (u, s) => h.lengthTint(id, { along: lerp(0.40, 1, u), relief: 0.62 + 0.34 * s }),
      });
    }
  }
}

const whorl = (o) => strands({ pole: unit(170, 0.86), twist: 0.10, ...o });
const combedBack = (o) => strands({ pole: V(0, 0.42, 0.95), length: 0.75, ...o });
/** Distance from a parting at `x`: 0 on the line, growing to both sides. */
export const partAt = (x) => (q) => q.x - x - 0.10 * (0.6 - q.z);

/** Parted top of long hair; `side` 0 parts it in the middle. */
function longTop(h, side, volume, wave = 0, line = 'woman') {
  const p = partAt(0.30 * side);
  const thick = layout({ top: 0.021 * volume, front: 0.018 * volume, side: 0.022 * volume, back: 0.022 * volume, low: 0.8 });
  const groove = (q) => lerp(1, 0.42, smooth(0.13, 0.0, abs(side ? p(q) : q.x)) * smooth(-0.55, -0.1, q.z) * smooth(0.40, 0.60, q.y));
  const comb = side
    ? strands({ pole: V(0.95 * side, 0.62, 0.40), locks: 30, length: 1.1, wave: wave * 1.4, seed: h.seed })
    : strands({ pole: V(0, 0.95, 0.20), locks: 30, length: 1.0, wave, seed: h.seed });
  // The hair grows out from the parting to both sides, so that is where its roots are
  const flow = (q) => ({ ...comb(q), along: min(0.42, 1.3 * hypot(side ? p(q) : q.x, max(0, -0.3 - q.z))) });
  scalp(h.head, { ...h.base(line), crown: unit(170, 0.93), thick: (q) => thick(q) * groove(q), relief: 0.0040, flow, cols: 70, rows: 21 });
}

/** Height of a cloth over the skull: the same on all sides at the crown, so that no peak forms there. */
const fromTop = (t, middle, height) => lerp(middle, height, smooth(0, 0.5, t));

/** Front hair that shows under a scarf. */
function showing(h) {
  const flow = strands({ pole: V(0, 0.9, 0.45), locks: 28, length: 0.9, seed: h.seed });
  scalp(h.under, { ...h.base('woman'), tint: h.lengthTint, thick: layout({ top: 0.006, front: 0.0075, side: 0.0055, back: 0.005 }), relief: 0.0022, flow, cols: 52, rows: 11 });
}

// ── Cuts and scarves ────────────────────────────────────────────────────────

export const HAIR_STYLES = Object.freeze({
  /** Even short cut, close to the head. */
  crop(h, { length = 1 }) {
    const thick = layout({ top: 0.012 * length, front: 0.013 * length, side: 0.0065 * length, back: 0.008 * length });
    scalp(h.head, { ...h.base('man'), thick, relief: 0.0022, soft: 0.014, flow: whorl({ locks: 26, length: 0.34, seed: h.seed }), jag: 0.03 });
  },

  /**
   * Short sides under a full top, combed forward and up. The clipped sides are one calm dark tone with a soft edge, which
   * holds at a distance; `skinSides` cuts them down to the skin instead, for close views.
   */
  fade(h, { length = 1, skinSides = false }) {
    const comb = whorl({ locks: 18, length: 0.42, twist: 0.16, seed: h.seed });
    const calm = (q) => {
      const f = comb(q);
      const k = smooth(0.66, 0.46, q.y);
      return { ...f, relief: lerp(f.relief, 0.55, k), id: k > 0.5 ? 7 : f.id };
    };
    const sides = skinSides ? { side: 0.0030, back: 0.0042, low: 0.35 } : { side: 0.0068, back: 0.0071, low: 1 };
    scalp(h.head, {
      ...h.base('man'), thick: layout({ top: 0.021 * length, front: 0.026 * length, ...sides }), relief: 0.0038,
      soft: skinSides ? 0.010 : 0.044, sheer: skinSides ? 0.55 : 1, flow: skinSides ? comb : calm, rows: 19,
    });
    const front = [-34, -17, 1, 18, 34].map((p, i) => [[p * 0.9 + 6, 0.118], [p, 0.090], { lift: 0.018, drop: 0.020 + 0.004 * hash(i, h.seed), kick: 0.010 }]);
    sweep(h, front, { width: 0.027, thick: 0.013 });
  },

  /** Side parting: the larger side lies across the head, the smaller one falls straight down. */
  sidePart(h, { side = 1, length = 1, volume = 1 }) {
    const p = partAt(0.42 * side);
    const over = strands({ pole: V(0.96 * side, 0.55, 0.35), length: 0.8, locks: 30, seed: h.seed });
    const under = strands({ pole: V(0.60 * side, 0.95, 0.25), length: 0.7, locks: 30, seed: h.seed + 5 });
    const thick = layout({ top: 0.019 * volume, front: 0.026 * volume, side: 0.010 * length, back: 0.012 * length });
    const groove = (q) => lerp(1, 0.10, smooth(0.075, 0.0, abs(p(q))) * smooth(-0.35, 0.1, q.z) * smooth(0.45, 0.62, q.y));
    const flow = (q) => {
      if (p(q) * side < 0) return over(q);
      const f = under(q);
      return { ...f, id: 900 + f.id };
    };
    scalp(h.head, {
      ...h.base('man', 0.02 * side), crown: unit(150 * side, 0.93), cols: 72, rows: 21, relief: 0.0034, flow,
      thick: (q) => thick(q) * groove(q) * (p(q) * side < 0 ? 1.12 : 0.92),
    });
  },

  /** Brushed straight back with some height above the forehead; `length` above 1.2 lets it reach the collar. */
  brushedBack(h, { length = 1, volume = 1, receding = false }) {
    const thick = layout({ top: 0.021 * volume, front: (receding ? 0.024 : 0.032) * volume, side: 0.010, back: 0.015 * length, low: lerp(0.55, 1, clamp(length - 1, 0, 1)) });
    scalp(h.head, { ...h.base(receding ? 'receding' : 'man'), thick, relief: 0.0046, flow: combedBack({ locks: 26, wave: 0.004, seed: h.seed }), cols: 70, rows: 20 });
    if (length <= 1.2) return;
    for (let i = 0; i < 9; i++) {
      const phi = 180 + (i - 4) * 17;
      const id = 330 + i;
      const path = [0, 0.35, 0.7, 1].map((u) => {
        const q = onSkull(unit(phi, lerp(0.10, -0.40, min(1, u * 1.2))), 0.011);
        q.y -= 0.014 * u * (length - 1);
        q.z -= 0.016 * u * u;
        return q;
      });
      lock(h.head, path, { width: 0.038, thick: 0.014 * h.body, steps: 6, taper: [0.5, 0.55], belly: 0.7, tint: (u, s) => h.tint(id, { along: 0.5 + 0.5 * u, relief: 0.62 + 0.38 * s }) });
    }
  },

  /** Close curls all over; `volume` above 1 stands well off the head, `short: false` keeps the sides full. */
  curly(h, { volume = 1, line = 'man', short = true }) {
    const thick = layout({ top: 0.027 * volume, front: 0.028 * volume, side: short ? 0.013 : 0.026 * volume, back: short ? 0.015 : 0.027 * volume, low: 0.75 });
    scalp(h.head, { ...h.base(line), thick, relief: 0.0085 * lerp(0.85, 1, volume), soft: 0.011, flow: curls({ size: 0.27, seed: h.seed }), cols: 84, rows: 24 });
  },

  /** Collar-length waves, loosely pushed back from the forehead. */
  wavy(h, { volume = 1, side = 1 }) {
    const thick = layout({ top: 0.024 * volume, front: 0.024 * volume, side: 0.016 * volume, back: 0.020 * volume, low: 0.9 });
    scalp(h.head, { ...h.base('man'), thick, relief: 0.0060, flow: strands({ pole: V(0.45 * side, 0.72, 0.62), locks: 19, length: 0.55, wave: 0.016, seed: h.seed }), cols: 76, rows: 22 });
    sweep(h, [
      [[30 * side, 0.106], [-42 * side, 0.078], { rise: 0.013, drop: 0.010, end: 0.4 }],
      [[18 * side, 0.119], [-64 * side, 0.062], { rise: 0.013, drop: 0.010, end: 0.4 }],
      [[36 * side, 0.106], [78 * side, 0.046], { rise: 0.015, drop: 0.012, end: 0.4 }],
      [[150, 0.02], [140, -0.074]], [[176, 0.02], [172, -0.082]], [[-156, 0.02], [-146, -0.076]], [[-124, 0.03], [-122, -0.052]], [[124, 0.03], [122, -0.052]],
    ], { width: 0.034, thick: 0.017, lift: 0.014, drop: 0.014, wiggle: 0.10 });
  },

  /**
   * 1840s swept-back hair: broad exposed domed forehead (~36% brow height),
   * off-center parting on the wearer's left / viewer's right (+X when side = 1), sleek dark waves sweeping
   * back behind the temples and framing the sides over the ears to mouth/collar level with zero gaps.
   */
  sweptBack1840s(h, { side = 1, volume = 1 }) {
    const p = partAt(0.32 * side);
    const groove = (q) => lerp(1, 0.45, smooth(0.11, 0.0, abs(p(q))) * smooth(-0.40, 0.15, q.z) * smooth(0.45, 0.65, q.y));
    const baseThick = layout({ top: 0.0165 * volume, front: 0.0160 * volume, side: 0.0245 * volume, back: 0.0225 * volume, low: 0.96 });
    scalp(h.head, {
      ...h.base('highDomed', -0.04 * side),
      thick: (q) => baseThick(q) * groove(q),
      relief: 0.0052,
      flow: strands({ pole: V(0.55 * side, 0.80, 0.35), locks: 24, length: 0.62, wave: 0.013, seed: h.seed }),
      cols: 80,
      rows: 22,
    });
    // Cohesive, overlapping wavy side locks seated closely onto the scalp (zero front-view air gaps,
    // ~10% trimmer overall width than loose puffed locks, blunt rounded ends to avoid hooks).
    sweep(h, [
      // Forehead sweep from the off-center parting (+28 deg) across the upper brow to the temples
      [[26 * side, 0.119], [-36 * side, 0.095], { rise: 0.011, lift: 0.013, drop: 0.009, width: 0.038, thick: 0.016, end: 0.40 }],
      [[20 * side, 0.126], [-62 * side, 0.074], { rise: 0.013, lift: 0.014, drop: 0.012, width: 0.040, thick: 0.017, end: 0.44 }],
      [[34 * side, 0.116], [70 * side, 0.056], { rise: 0.010, lift: 0.012, drop: 0.011, width: 0.038, thick: 0.016, end: 0.44 }],
      // Larger swept side (-X / viewer's left): tight inner foundation + soft wavy outer contour
      [[-64 * side, 0.072], [-79 * side, -0.022], { rise: 0.013, lift: 0.013, drop: 0.015, end: 0.72, width: 0.044, thick: 0.020 }],
      [[-76 * side, 0.056], [-89 * side, -0.058], { rise: 0.016, lift: 0.016, drop: 0.018, end: 0.74, width: 0.046, thick: 0.022 }],
      [[-92 * side, 0.038], [-102 * side, -0.074], { rise: 0.017, lift: 0.017, drop: 0.019, end: 0.74, width: 0.048, thick: 0.022 }],
      [[-108 * side, 0.030], [-118 * side, -0.084], { rise: 0.015, lift: 0.016, drop: 0.017, end: 0.72, width: 0.048, thick: 0.021 }],
      // Parted side (+X / viewer's right): matching gap-free wavy volume covering ear to mouth level
      [[68 * side, 0.066], [81 * side, -0.024], { rise: 0.012, lift: 0.012, drop: 0.014, end: 0.72, width: 0.044, thick: 0.020 }],
      [[80 * side, 0.052], [92 * side, -0.060], { rise: 0.015, lift: 0.015, drop: 0.017, end: 0.74, width: 0.046, thick: 0.021 }],
      [[96 * side, 0.038], [105 * side, -0.076], { rise: 0.016, lift: 0.016, drop: 0.018, end: 0.74, width: 0.048, thick: 0.021 }],
      [[112 * side, 0.030], [120 * side, -0.084], { rise: 0.014, lift: 0.015, drop: 0.016, end: 0.72, width: 0.048, thick: 0.020 }],
      // Nape and back waves curving neatly toward the standing collar
      [[130, 0.028], [130, -0.088], { rise: 0.012, lift: 0.014, drop: 0.015, end: 0.70, width: 0.046, thick: 0.020 }],
      [[154, 0.022], [146, -0.092], { rise: 0.012, lift: 0.014, drop: 0.015, end: 0.70, width: 0.046, thick: 0.020 }],
      [[178, 0.020], [174, -0.095], { rise: 0.012, lift: 0.014, drop: 0.015, end: 0.70, width: 0.046, thick: 0.020 }],
      [[-154, 0.022], [-146, -0.092], { rise: 0.012, lift: 0.014, drop: 0.015, end: 0.70, width: 0.046, thick: 0.020 }],
      [[-130, 0.028], [-130, -0.088], { rise: 0.012, lift: 0.014, drop: 0.015, end: 0.70, width: 0.046, thick: 0.020 }],
    ], { width: 0.042, thick: 0.019, lift: 0.014, drop: 0.015, wiggle: 0.12 });
  },

  /** High corners at the temples, fuller sides. */
  receding(h, { length = 1 }) {
    const thick = layout({ top: 0.011 * length, front: 0.015 * length, side: 0.0085 * length, back: 0.0100 * length, low: 0.6 });
    scalp(h.head, { ...h.base('receding'), thick, relief: 0.0030, soft: 0.013, flow: combedBack({ locks: 28, seed: h.seed }), cols: 76, rows: 20 });
  },

  /** Bare crown with hair round the sides and back; `height` is how far up it reaches. */
  crown(h, { length = 1, height = 0.066 }) {
    const top = curve([[60, 0.020], [78, 0.052], [105, height], [180, height + 0.012]]);
    const line = lineOf([[0, 0.030], [50, 0.030], [66, 0.030], [80, 0.004], [92, -0.012], [112, -0.016], [130, -0.034], [180, -0.068]]);
    scalp(h.head, {
      ...h.base('man'), crown: V(0, 1, 0), line: h.behindGlasses(line),
      inner: (phi) => top(abs(phi)) / HEAD[1] - (abs(phi) < 64 ? 0.6 * smooth(64, 54, abs(phi)) : 0),
      thick: (q) => (0.013 + 0.004 * smooth(110, 170, abs(angleOf(q)))) * length * smooth(62, 82, abs(angleOf(q))) - 0.0012,
      sheer: 1, topJag: 0.02, relief: 0.0020, soft: 0.034, softTop: 0.042, sink: 0.005, flow: strands({ pole: V(0, 0.75, 0.66), locks: 30, length: 0.45, seed: h.seed }), cols: 84, rows: 12,
    });
  },

  /** Thin old hair combed over, skin nearly showing on top. */
  thin(h, { side = 1 }) {
    const thick = layout({ top: 0.0044, front: 0.0040, side: 0.0100, back: 0.0110, low: 0.6 });
    scalp(h.head, { ...h.base('thin'), thick, relief: 0.0020, soft: 0.016, sheer: 0.55, flow: strands({ pole: V(0.95 * side, 0.6, 0.2), locks: 34, length: 0.9, seed: h.seed }), cols: 72, rows: 19 });
    const over = [[[84 * side, 0.098], [-66 * side, 0.108]], [[108 * side, 0.096], [-94 * side, 0.106]]];
    sweep(h, over, { width: 0.034, thick: 0.006, lift: -0.001, rise: 0.0055, drop: 0.002, start: 0.10 });
  },

  /** Straight fringe falling over the forehead to one side. */
  fringe(h, { side = 1, length = 1 }) {
    const thick = layout({ top: 0.021, front: 0.020, side: 0.017 * length, back: 0.018, low: 0.85 });
    scalp(h.head, { ...h.base('boy'), thick, relief: 0.0038, soft: 0.008, flow: whorl({ locks: 22, length: 0.5, twist: 0.05 * side, seed: h.seed }), rows: 19 });
    const locks = [-60, -46, -33, -19, -5, 9, 23, 37, 50].map((p, i) => {
      const y = 0.050 + 0.007 * (hash(i, h.seed, 9) - 0.5) + 0.000009 * (p + 12 * side) ** 2;
      return [[p * 0.66 + 12 * side, 0.116], [p - 8 * side, y], { width: 0.036 + 0.012 * hash(i, h.seed, 10) }];
    });
    sweep(h, locks, { thick: 0.011, lift: 0.015, rise: 0.008, drop: 0.008, end: 0.5 });
  },

  /** Thick uncombed hair, tufts going their own way; `sides` is the depth at the sides. */
  tousled(h, { volume = 1, sides = 0.015 * volume, line = 'boy' }) {
    const thick = layout({ top: 0.021 * volume, side: sides, back: sides - 0.003, low: 0.8 });
    scalp(h.head, { ...h.base(line), thick, relief: 0.0055, soft: 0.009, flow: whorl({ locks: 15, length: 0.34, twist: 0.3, wave: 0.02, seed: h.seed }), rows: 19 });
    const tufts = Array.from({ length: 16 }, (_, i) => {
      const a = i * 137.5 + 40 * (hash(i, h.seed, 31) - 0.5);
      const y = 0.131 - 0.0038 * i;
      return [[a, y], [a + 46 * (hash(i, h.seed, 32) - 0.4), max(0.066, y - 0.026)], { drop: 0.019 + 0.006 * hash(i, h.seed, 33) }];
    });
    sweep(h, tufts, { width: 0.040, thick: 0.018, lift: 0.010, rise: 0.009, end: 0.34 });
    const front = [-40, -20, 2, 22, 40].map((p, i) => [[p * 0.6, 0.108], [p + 16 * (hash(i, h.seed, 34) - 0.5), 0.062 + 0.010 * hash(i, h.seed, 35)], { drop: 0.009 }]);
    sweep(h, front, { width: 0.034, thick: 0.014, lift: 0.014, first: 330, end: 0.35 });
  },

  /** Chin-length bob with a parting, or with a `fringe`. */
  bob(h, { side = 1, length = 1, fringe = false, volume = 1 }) {
    longTop(h, side, volume);
    curtain(h, { from: 66, end: (p) => lerp(-0.104, -0.092, smooth(120, 180, abs(p))) * length, puff: 0.027 * volume, curl: 0.014, blunt: 0.8 });
    if (fringe) sweep(h, [-52, -36, -20, -4, 12, 28, 44].map((p) => [[p * 0.6, 0.118], [p, 0.044]]), { width: 0.040, thick: 0.011, lift: 0.017, rise: 0.008, drop: 0.009, end: 0.62 });
  },

  /** Loose hair to the shoulders, straight or in waves; `from` is where it begins, in degrees from the face. */
  shoulder(h, { side = -1, length = 1, wave = 0.006, volume = 1, from = 68, blunt = 0.42 }) {
    longTop(h, side, volume, wave);
    curtain(h, { from, end: (p) => lerp(-0.122, -0.158, smooth(100, 165, abs(p))) * length, puff: 0.028 * volume, flare: 0.08, curl: 0.004, wave, blunt, thick: 0.026 });
  },

  /** Combed back tightly into a tail that hangs clear of the neck. */
  ponytail(h, { length = 1, height = 0.050 }) {
    const thick = layout({ top: 0.011, front: 0.010, side: 0.0072, back: 0.0085 });
    scalp(h.head, { ...h.base('woman'), thick, relief: 0.0026, drawnBack: true, flow: strands({ pole: V(0, -height / HEAD[1], 0.93), locks: 36, length: 3, seed: h.seed }), cols: 68 });
    const knot = onSkull(unit(180, height / HEAD[1]), 0.012);
    coil(h.head, { at: knot.clone(), size: [0.017, 0.017, 0.013], axis: V(0, 0.35, -1), turns: 0, locks: 5, tint: () => h.band, cols: 14, rows: 6 });
    for (let i = 0; i < 7; i++) {
      const a = (TAU * i) / 6;
      const r = i < 6 ? 0.013 : 0;
      const id = 360 + i;
      const l = 0.17 * length * (0.86 + 0.18 * hash(id, h.seed));
      const path = [[0, 0, 0], [0.4, 0.010, -0.026], [0.9, -0.022, -0.046], [1.3, -0.45 * l, -0.050], [1.1, -0.78 * l, -0.042], [0.5, -l, -0.034]]
        .map(([s, y, z]) => V(knot.x + r * s * cos(a), knot.y + y + r * s * sin(a) * 0.4, knot.z + z + r * s * sin(a) * 0.7));
      lock(h.loose, path, {
        width: 0.034, thick: 0.026 * h.body, out: () => V(cos(a), 0.2, sin(a) || -0.3), taper: [0.5, 0.22], belly: 0.55,
        tint: (u, s) => h.lengthTint(id, { along: lerp(0.45, 1, u), relief: 0.62 + 0.38 * s }),
      });
    }
  },

  /** Centre parting and one thick plait down the back. */
  plait(h, { length = 1 }) {
    longTop(h, 0, 0.72);
    const root = onSkull(unit(180, -0.34), 0.012);
    const L = 0.23 * length;
    const at = (u) => V(0, root.y - L * u, root.z - 0.014 * sin(PI * min(1, u * 1.3)) - 0.012 * u);
    const back = () => V(0, 0, -1);
    for (let s = 0; s < 3; s++) {
      const path = Array.from({ length: 40 }, (_, k) => {
        const u = k / 39;
        const a = TAU * (2.6 * length * u + s / 3);
        const r = 0.0135 * lerp(1, 0.55, u);
        return at(u * 0.86).add(V(r * 1.25 * sin(a), 0, -0.62 * r * sin(2 * a)));
      });
      lock(h.loose, path, {
        width: 0.023, thick: 0.017 * h.body, steps: 34, sides: 6, out: back, taper: [0.9, 0.62], belly: 0.2,
        tint: (u, r) => h.lengthTint(370 + s + 3 * floor(u * 8), { along: lerp(0.35, 0.9, u), relief: 0.60 + 0.4 * r }),
      });
    }
    coil(h.loose, { at: at(0.87), size: [0.0085, 0.0085, 0.008], axis: V(0, 1, 0), turns: 0, locks: 4, tint: () => h.band, cols: 10, rows: 5 });
    lock(h.loose, [at(0.88), at(0.95), at(1.04)], { width: 0.020, thick: 0.014, steps: 4, out: back, taper: [0.6, 0.25], tint: (u, r) => h.lengthTint(395, { along: 1, relief: 0.6 + 0.4 * r }) });
  },

  /** Hair gathered high at the back in a loose knot. No single strands beside the face: at a distance they read as scratches. */
  looseBun(h, { height = 0.092, size = 1 }) {
    const flow = strands({ pole: V(0, -height / HEAD[1], 0.74), locks: 26, length: 0.9, wave: 0.006, seed: h.seed });
    scalp(h.head, { ...h.base('woman'), thick: layout({ top: 0.017, front: 0.018, side: 0.012, back: 0.012 }), relief: 0.0040, drawnBack: true, flow, cols: 68 });
    const at = onSkull(unit(180, height / HEAD[1]), 0.026 * size);
    coil(h.head, { at, size: [0.046 * size, 0.043 * size, 0.034 * size], axis: V(0.15, 0.75, -0.75), turns: 1.2, locks: 6, relief: 0.30, tint: h.tint, seed: h.seed, cols: 26, rows: 13 });
  },

  /** Centre parting, hair laid over the ears and pinned in a flat knot; `height` 0.09 brings it up to the crown. */
  pinned(h, { size = 1, height = -0.027 }) {
    longTop(h, 0, 0.78);
    const back = unit(180, height / HEAD[1]);
    const axis = onSkull(back).multiply(V(0, 1, 1));
    coil(h.head, { at: onSkull(back, 0.021 * size), size: [0.044 * size, 0.034 * size, 0.024 * size], axis, turns: 1.5, locks: 5, relief: 0.36, tint: h.tint, seed: h.seed, cols: 30, rows: 12 });
  },

  /** Short set curls, full at the sides. */
  permed(h, { volume = 1 }) {
    const thick = layout({ top: 0.030 * volume, front: 0.026 * volume, side: 0.027 * volume, back: 0.027 * volume, low: 0.72 });
    scalp(h.head, { ...h.base('woman'), thick, relief: 0.0070, soft: 0.013, flow: curls({ size: 0.31, seed: h.seed }), cols: 84, rows: 24 });
  },

  /** Scarf folded to a triangle, knotted under the chin, the point down the back; `show` is the hair left free in front. */
  scarfChin(h, { show = 0.35 }) {
    if (show > 0) showing(h);
    const face = curve([[0, 0.094 + 0.012 * show], [26, 0.090 + 0.010 * show], [50, 0.060], [66, 0.010], [76, -0.050], [82, -0.090]]);
    const reach = 1.78;
    const split = 0.58;
    // From the crown to the edge round the face in front, from the crown to the hem at the back
    cloth(h.head, 46, 14, (u, v) => {
      const phi = lerp(-180, 180, u);
      const a = abs(phi);
      // Whole numbers of folds round the head, so that the cloth meets itself at the back
      const fold = 0.0026 * sin(12 * phi * RAD + 5 * v) * smooth(0.15, 0.7, v) + 0.0022 * sin(27 * phi * RAD + 2) * v;
      const base = 0.0165 + 0.006 * smooth(110, 175, a) * smooth(1, 0.3, v);
      if (a < 82) {
        const t = lerp(0.0004, acos(clamp(face(a) / HEAD[1], -1, 1)), v);
        const q = fromCrown(t, phi);
        return { p: onSkull(q, fromTop(t, 0.0190, base + fold) + 0.004 * smooth(0.90, 1, v)), uv: onSquare(t, phi), out: normalAt(q) };
      }
      if (v <= split) {
        const t = lerp(0.0004, reach, v / split);
        const q = fromCrown(t, phi);
        return { p: onSkull(q, fromTop(t, 0.0190, base + fold)), uv: onSquare(t, phi), out: normalAt(q) };
      }
      const w = (v - split) / (1 - split);
      const p = onSkull(fromCrown(reach, phi), base + fold);
      const out = V(sin(phi * RAD), 0, cos(phi * RAD));
      p.y = lerp(p.y, lerp(-0.100, -0.142, smooth(96, 176, a)), w);
      p.addScaledVector(out, lerp(-0.004, 0.034, smooth(100, 165, a)) * sin(w * PI * 0.5) + 0.006 * sin(9 * phi * RAD) * w);
      return { p, uv: onSquare(reach + w * 0.55, phi), out };
    }, { tint: h.print });
    const knot = V(0, -0.096, 0.090);
    const near = (x, y, z) => knot.clone().add(V(x, y, z));
    for (const s of [-1, 1]) {
      const strap = [onSkull(unit(74 * s, 0.10), 0.013), onSkull(unit(77 * s, -0.35), 0.014), onSkull(unit(69 * s, -0.55), 0.012), onSkull(unit(37 * s, -0.68), 0.007), near(0.006 * s, 0.002, 0)];
      lock(h.head, strap, { width: 0.030, thick: 0.011, steps: 9, taper: [0.5, 0.45], belly: 0.5, out: (p) => V(p.x, p.y * 0.4, p.z * 0.5), tint: () => h.print(0, 0.5) });
      lock(h.head, [near(0, 0, 0), near(0.017 * s, 0.006, 0.008), near(0.034 * s, 0.002, 0.010)], { width: 0.024, thick: 0.007, steps: 5, taper: [0.4, 0.8], out: () => V(0, 0.3, 1), tint: (u) => h.print(0, u > 0.7 ? 1 : 0.5) });
    }
    coil(h.head, { at: knot, size: [0.013, 0.012, 0.011], axis: V(0, 0.3, 1), turns: 0.4, locks: 4, tint: () => h.print(0, 0.5), cols: 12, rows: 6 });
  },

  /** Scarf laid over the hair and knotted at the nape; ears, neck and the front hair stay free. */
  scarfNape(h) {
    showing(h);
    const edge = curve([[0, 0.100], [34, 0.096], [70, 0.066], [104, 0.018], [140, -0.036], [180, -0.052]]);
    cloth(h.head, 48, 11, (u, v) => {
      const phi = lerp(-180, 180, u);
      const t = lerp(0.0004, acos(edge(abs(phi)) / HEAD[1]), v);
      const q = fromCrown(t, phi);
      const height = 0.017 + 0.006 * smooth(110, 180, abs(phi)) + 0.0024 * sin(7 * phi * RAD + 6 * v) * smooth(0.2, 0.8, v) - 0.004 * smooth(0.88, 1, v);
      return { p: onSkull(q, fromTop(t, 0.0195, height)), uv: onSquare(t, phi), out: normalAt(q) };
    }, { tint: h.print, thick: 0.005 });
    const knot = onSkull(unit(180, -0.40), 0.022);
    const near = (x, y, z) => knot.clone().add(V(x, y, z));
    coil(h.head, { at: knot, size: [0.019, 0.015, 0.013], axis: V(0, 0, -1), turns: 0.5, locks: 4, tint: () => h.print(0, 0.5), cols: 14, rows: 7 });
    for (const s of [-1, 1]) {
      lock(h.loose, [near(0, 0, 0), near(0.020 * s, -0.012, -0.012), near(0.026 * s, -0.052, -0.016), near(0.022 * s, -0.082, -0.014)], {
        width: 0.034, thick: 0.007, steps: 7, taper: [0.4, 0.75], out: () => V(0.2 * s, 0.1, -1), tint: (u) => h.print(0, u > 0.8 ? 1 : 0.5),
      });
    }
  },

  /** Long shawl drawn round the face, wound about the neck, one end lying on the chest. Dress the figure first. */
  scarfShawl(h) {
    const face = curve([[0, 0.092], [26, 0.088], [48, 0.060], [62, 0.016], [70, -0.036], [72, -0.080], [180, -0.104]]);
    cloth(h.head, 50, 13, (u, v) => {
      const phi = lerp(-180, 180, u);
      const a = abs(phi);
      const t = lerp(0.0004, acos(clamp(face(a) / HEAD[1], -1, 1)), v);
      const q = fromCrown(t, phi);
      const run = 13 * q.y - 6 * q.z * smooth(0, 60, a);
      const fold = 0.0046 * sin(1.5 * run + 1.4 * abs(q.x) + 0.8 * sin(2 * run)) * smooth(0.10, 0.5, v) * smooth(10, 50, a);
      const height = 0.013 + 0.009 * smooth(100, 170, a) * smooth(1, 0.4, v) + fold + 0.0045 * smooth(0.90, 1, v) * smooth(90, 60, a);
      return { p: onSkull(q, fromTop(t, 0.0170, height)), uv: onSquare(t, phi), out: normalAt(q) };
    }, { tint: h.print, thick: 0.005 });
    // Two turns round the neck, carried by the neck itself
    for (const [y, r, w, tilt, id] of [[0.052, 0.074, 0.052, 0.20, 1], [0.020, 0.083, 0.050, 0.05, 2]]) {
      tube(h.neck, 26, 9, (i, j) => {
        const a = (TAU * i) / 26;
        const s = (TAU * j) / 9 - PI / 2;
        const R = r * (1 + 0.05 * sin(3 * a + id)) + 0.013 * cos(s);
        const p = V(R * sin(a), y - tilt * r * cos(a) * 0.8 + 0.5 * w * sin(s) + 0.003 * sin(2 * a + 5 * s), 0.004 + R * 1.02 * cos(a));
        return { p, c: h.print(0, 0.5), uv: [((3 * i) / 26) * 0.4 + 0.1, 0.3 + (0.3 * j) / 9] };
      }, { flip: true, round: true });
    }
    cloth(h.chest, 7, 10, (u, v) => {
      const x = lerp(-0.036, 0.036, u) * lerp(0.7, 1.15, v) + 0.034;
      const y = lerp(0.330, 0.130, v);
      return { p: V(x, y, h.chestFront(x, y) + 0.010 + 0.0035 * sin(u * 11 + 2 * v)), out: V(0, 0.1, 1).normalize() };
    }, { tint: (u, v) => h.print(0, v > 0.86 ? 1 : 0.45), thick: 0.006 });
  },

  /** Hair under a hat: sides and nape only, never outside it; `curl` makes it curly. */
  underCap(h, { length = 1, curl = false }) {
    const edge = h.base('man').line;
    const temple = curve([[62, 0.115], [88, 0.018]]);
    const depth = layout({ top: 0.006, side: 0.0105, back: 0.0145, low: 0.7 });
    scalp(h.head, {
      ...h.base('man'), crown: V(0, 1, 0), line: (phi) => (abs(phi) < 90 ? max(edge(phi), temple(abs(phi)) / HEAD[1]) : edge(phi)), inner: () => 0.86,
      thick: (q) => depth(q) * length * smooth(60, 76, abs(angleOf(q))) - 0.0012 * smooth(66, 60, abs(angleOf(q))),
      relief: curl ? 0.0060 : 0.0034, soft: 0.012, flow: curl ? curls({ size: 0.24, seed: h.seed }) : strands({ pole: V(0, 0.8, 0.6), locks: 30, length: 0.4, seed: h.seed }), cols: 80, rows: 14,
    });
  },
});

// ── Face hair ───────────────────────────────────────────────────────────────

/** Hair on the lower face. `top(phi)` and `low(phi)` are heights, `thick(phi, w)` the depth from cheek (0) to jaw (1). */
function beard(h, { top, low, thick, to = 98, relief = 0.002, cols = 34, even = false }) {
  const flow = strands({ pole: V(0, 0.9, 0.45), locks: 34, length: 0.22, seed: h.seed });
  cloth(h.face, cols, 9, (u, v) => {
    const phi = lerp(-to, to, u);
    const q = unit(phi, clamp(lerp(top(phi), low(phi), v) / HEAD[1], -0.995, 1));
    const s = flow(q);
    const rim = min(smooth(0, 0.14, u), smooth(1, 0.86, u), smooth(0, 0.16, v), smooth(1.0, 0.80, v));
    const height = lerp(-0.0015, thick(phi, v) + relief * (s.relief - 0.5) * (even ? smooth(0.95, 0.5, v) : 1), rim);
    return { p: onSkull(q, height), out: normalAt(q), s };
  }, { thick: 0.006, tint: (u, v, r) => h.beardTint(500 + r.s.id, { along: 0.5, relief: r.s.relief, temple: 0.3 }) });
}
const cheek = (y) => curve([[0, y], [18, y + 0.004], [40, y + 0.020], [70, 0.004], [98, 0.012]]);
const jaw = (d = 0) => curve([[0, -0.121 - d], [40, -0.117 - d], [70, -0.098], [98, -0.044]]);

/** Two wings from under the nose. Seen from above a level moustache curves up like a grin, so `droop` brings the ends well down. */
function moustache(h, { length = 0.040, droop = 0.016, depth = 0.013, width = 0.020 } = {}) {
  for (const s of [-1, 1]) {
    const path = [0, 0.33, 0.67, 1].map((u) => {
      const phi = (s * u * length) / 0.105 / RAD + s;
      return onSkull(unit(phi, (-0.0285 - droop * (0.35 * u + 0.65 * u * u)) / HEAD[1]), 0.0025 + 0.0015 * sin(PI * u));
    });
    lock(h.face, path, { width, thick: depth, steps: 6, sides: 8, taper: [0.86, 0.14], belly: 0.40, out: (p) => V(p.x, p.y * 0.4, p.z), tint: (u, r) => h.beardTint(520, { along: u, relief: 0.64 + 0.3 * r }) });
  }
}

/**
 * 1840s drooping moustache: dense, downward-drooping wings (~44% face width,
 * width ~0.0185) resting smoothly on the clean ovoid head with a subtle natural 2.5 mm asymmetry.
 */
function droopingMoustache(h, { length = 0.043, droop = 0.023, depth = 0.011, width = 0.0185, asym = 0.0025 } = {}) {
  for (const s of [-1, 1]) {
    const endDrop = droop + (s > 0 ? asym : 0);
    const path = [0, 0.32, 0.66, 1].map((u) => {
      const phi = (s * u * length) / 0.102 / RAD + s * 0.5;
      const y = -0.036 - endDrop * (0.28 * u + 0.72 * u * u);
      return onSkull(unit(phi, y / HEAD[1]), 0.0020 + 0.0014 * sin(PI * u));
    });
    lock(h.face, path, {
      width,
      thick: depth,
      steps: 7,
      sides: 8,
      taper: [0.84, 0.24],
      belly: 0.42,
      out: (p) => V(p.x, p.y * 0.4, p.z),
      tint: (u, r) => h.beardTint(524, { along: 0.45 * u, relief: 0.62 + 0.32 * r }),
    });
  }
}

export const FACE_HAIR = Object.freeze({
  moustache,
  wideMoustache: (h, o) => moustache(h, { length: 0.046, droop: 0.023, depth: 0.010, width: 0.019, ...o }),
  droopingMoustache,
  stubble(h) {
    const beardTint = (id, o) => h.beardTint(id, { ...o, relief: 0.6 }).map((v, i) => lerp(v, h.skin[i], 0.60));
    beard({ ...h, beardTint }, { top: cheek(-0.026), low: jaw(-0.004), thick: () => 0.0022, relief: 0.0004 });
  },
  shortBeard(h, { top = -0.060, low = -0.020 } = {}) {
    const thick = (p, w) => lerp(0.004, 0.0072, smooth(0, 0.5, w)) * lerp(1, 0.5, smooth(0.65, 1, w)) * lerp(1, 0.7, smooth(55, 95, abs(p)));
    beard(h, { top: cheek(top), low: jaw(low), relief: 0.0012, even: true, thick });
    moustache(h, { length: 0.044, droop: 0.026, depth: 0.009, width: 0.016 });
  },
  fullBeard(h) {
    beard(h, { top: cheek(-0.060), low: jaw(0.0005), thick: (p, w) => lerp(0.006, 0.019, smooth(0.1, 0.8, w)) * lerp(1, 0.6, smooth(45, 95, abs(p))), relief: 0.005 });
    moustache(h, { length: 0.044, droop: 0.026, depth: 0.011, width: 0.017 });
  },
  goatee(h) {
    beard(h, { to: 30, cols: 14, top: curve([[0, -0.071], [30, -0.078]]), low: curve([[0, -0.121], [30, -0.112]]), thick: (p, w) => lerp(0.005, 0.012, w), relief: 0.003 });
    moustache(h, { length: 0.034, droop: 0.022, depth: 0.008, width: 0.013 });
  },
});

/** One example of every cut in natural colours, as a starting point. `figure` holds what `createFigure()` needs with it. */
export const HAIR_EXAMPLES = Object.freeze({
  crop: { model: 'crop', color: '#3A2D25', seed: 3 },
  fade: { model: 'fade', color: '#2B211B', seed: 5, face: 'stubble' },
  sidePart: { model: 'sidePart', color: '#5A4636', seed: 7, grey: 0.12 },
  brushedBack: { model: 'brushedBack', color: '#332822', seed: 4, face: 'shortBeard' },
  curly: { model: 'curly', color: '#2A1F1A', seed: 6 },
  wavy: { model: 'wavy', color: '#4A3728', seed: 8 },
  sweptBack1840s: { model: 'sweptBack1840s', color: '#261F1B', seed: 5, face: 'droopingMoustache' },
  receding: { model: 'receding', color: '#4B3E35', grey: 0.35, seed: 2, face: 'moustache' },
  crown: { model: 'crown', color: '#8F887E', grey: 0.5, seed: 12, face: 'wideMoustache' },
  thin: { model: 'thin', color: '#CCC8C0', seed: 14, figure: { glasses: true } },
  fringe: { model: 'fringe', color: '#5B4636', seed: 15 },
  tousled: { model: 'tousled', color: '#3B2A20', seed: 16 },
  bob: { model: 'bob', color: '#43322A', seed: 17 },
  shoulder: { model: 'shoulder', color: '#3E2C22', wave: 0.007, seed: 19 },
  ponytail: { model: 'ponytail', color: '#4C382D', tips: '#7D6249', seed: 20 },
  plait: { model: 'plait', color: '#45342A', seed: 21 },
  looseBun: { model: 'looseBun', color: '#5F493B', roots: '#B9B2A8', seed: 22 },
  pinned: { model: 'pinned', color: '#C9C5BD', seed: 23, figure: { glasses: true } },
  permed: { model: 'permed', color: '#B5AEA4', grey: 0.4, seed: 24 },
  scarfChin: { model: 'scarfChin', color: '#A9A299', scarf: { ground: '#6B7F5E', print: '#CDBB8E' }, seed: 25 },
  scarfNape: { model: 'scarfNape', color: '#4B3428', scarf: { ground: '#9C4F48', print: '#E4D3B4', motif: 'dot' }, seed: 26 },
  scarfShawl: { model: 'scarfShawl', scarf: { ground: '#4E767C', print: '#6FA0A4', motif: 'plain' }, seed: 27 },
  underCap: { model: 'underCap', color: '#CFCAC0', seed: 28, face: 'fullBeard', figure: { hat: 'flatcap', glasses: true } },
});
