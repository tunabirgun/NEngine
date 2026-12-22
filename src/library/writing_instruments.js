/**
 * NEngine Writing Instruments & Ink Traces (1:1 Metres)
 *
 *   createWritingInstrument   quill, dip pen, fountain pen, pencil, ballpoint, felt marker, chalk,
 *                             bronze stylus and touch stylus
 *   createInkwell             glass well with a dip target and a rim to shed the drop on
 *   createBoardEraser         felt block for chalk and marker boards
 *   poseInstrument            sets the tip on a point and the shaft along a direction
 *   cursiveStrokes            abstract handwriting as nib contact points along ruled lines
 *   createInkTrace            ink, graphite, chalk or scratched wax that accumulates along strokes
 *
 * Instruments rest along local X, tip toward -X, like the existing fountain pen. `anchors.nib` is the
 * contact point with +Y up the shaft, `anchors.grip` the tripod hold `info.gripAlong` metres from
 * it, and `info.tip` gives contact width, shape and the usual lean above the page.
 *
 * Strokes are lists of `[x, z]` or `[x, z, seconds]` points on a page frame: +X along the line, +Z
 * toward the foot, +Y out of the surface. A wall board is the same frame stood upright.
 */

import * as T from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { expose, gripAnchor, seat, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants } from './physical.js';
import { loft, markLive } from './media_forms.js';
import { createFountainPen } from './props.js';

const PI = Math.PI;
const HALF = PI / 2;

function stock(K) {
  const { m, palette: P } = K;
  const named = (name, color, rough, metal = 0) => K.mat(color, rough, metal, { name });
  return {
    ...m,
    horn: named('quillHorn', '#C9B48A', 0.4),
    vane: named('quillVane', '#CFC9BC', 0.85),
    lacquer: named('pencilLacquer', K.blend(P.brass, '#8A5A1E', 0.45), 0.42),
    cedar: named('pencilCedar', '#B28A5E', 0.8),
    graphite: named('pencilLead', '#2B2B2D', 0.5, 0.2),
    holder: named('penHolder', '#4A2219', 0.38),
    clearBarrel: named('ballBarrel', K.blend(P.blueShade, '#CFCBC1', 0.35), 0.35),
    blue: named('ballCap', K.blend(P.blueShade, '#1D2E45', 0.6), 0.4),
    chalk: named('chalkStick', '#D8D4CA', 0.98),
    marker: named('markerBody', '#C7C2B6', 0.45),
    markerCap: named('markerCap', '#1D1C1B', 0.4),
    white: named('stylusWhite', '#D9D6CF', 0.35),
    feltGrey: named('eraserFelt', '#4B4743', 0.98),
  };
}

/**
 * Contact shape of each instrument: `kind` broad (edge held at `angle`), pointed (swells on pulls
 * toward the writer) or round; `width` and `hair` in metres; `lean` above the page in radians as
 * `[low, usual, high]`; `ink` colour name; `gap` lift between words (m).
 */
const tip = (kind, width, hair, lean, ink, extra = {}) => Object.freeze({ kind, width, hair, lean: Object.freeze(lean), ink, angle: 0.7, wordsPerDip: null, ...extra });

const TOOLS = {
  'book.quill': { length: 0.232, radius: 0.0031, grip: 0.034, tip: tip('broad', 0.0009, 0.00022, [0.8, 0.95, 1.15], 'ironGall', { wordsPerDip: [1, 3, 6] }) },
  'device.dip_pen': { length: 0.168, radius: 0.0046, grip: 0.036, tip: tip('pointed', 0.0007, 0.00018, [0.8, 0.95, 1.1], 'ink', { wordsPerDip: [2, 4, 8] }) },
  'device.fountain_pen': { length: 0.138, radius: 0.0058, grip: 0.034, tip: tip('pointed', 0.00065, 0.00035, [0.7, 0.85, 1], 'ink') },
  'book.pencil': { length: 0.175, radius: 0.0036, grip: 0.034, tip: tip('round', 0.0006, 0.0006, [0.8, 0.98, 1.2], 'graphite') },
  'device.ballpoint': { length: 0.146, radius: 0.0043, grip: 0.032, tip: tip('round', 0.0004, 0.0004, [0.9, 1.05, 1.3], 'blue') },
  'device.felt_marker': { length: 0.137, radius: 0.0088, rest: 0.0091, grip: 0.036, tip: tip('round', 0.0032, 0.0028, [0.7, 0.9, 1.2], 'ink') },
  'device.chalk': { length: 0.0826, radius: 0.00475, rest: 0.00505, grip: 0.024, tip: tip('round', 0.0058, 0.005, [0.5, 0.75, 1], 'chalk') },
  'device.bronze_stylus': { length: 0.128, radius: 0.0032, grip: 0.036, tip: tip('round', 0.0009, 0.0007, [0.7, 0.9, 1.1], 'wax') },
  'device.touch_stylus': { length: 0.166, radius: 0.00445, grip: 0.034, tip: tip('round', 0.0008, 0.0008, [0.8, 0.98, 1.2], 'screen') },
};

const BUILD = {
  'book.quill'(K, axis, name, m, { length: L, radius: r }) {
    // Bare barrel cut to a point; the trimmed vane starts well above the hand.
    K.lathe(axis, m.horn, [[0, 0], [0.0004, 0.0005], [0.0012, 0.009], [r * 0.9, 0.019], [r, 0.03], [r, 0.082], [r * 0.72, 0.13], [0.0011, L - 0.012], [0, L - 0.006]], 0, 0, 0, 14).name = `${name}.barrel`;
    const vane = (side) => {
      const s = new T.Shape();
      const wide = side > 0 ? 0.019 : 0.0095;
      const y0 = side > 0 ? 0.098 : 0.106;
      const edge = [];
      for (let i = 0; i <= 14; i++) {
        const u = i / 14;
        // Quick swell at the foot, long taper to the tip, one split where the barbs parted.
        const w = wide * Math.min(1, u * 5) ** 0.8 * (1 - 0.62 * u ** 3) * (Math.abs(u - (side > 0 ? 0.62 : 0.38)) < 0.02 ? 0.72 : 1);
        edge.push([side * (0.0009 + w), lerp(y0, L - 0.003, u) + 0.012 * u]);
      }
      s.moveTo(side * 0.0006, y0 - 0.002);
      for (const [x, y] of edge) s.lineTo(x, Math.min(y + 0.004, L));
      s.lineTo(side * 0.0006, L - 0.004);
      s.closePath();
      const o = K.carve(axis, m.vane, s, 0.0005, 0);
      o.position.z = -0.00025;
      o.name = `${name}.vane`;
      return o;
    };
    // Vanes lie flat on the desk when the quill does.
    for (const side of [-1, 1]) { const o = vane(side); o.rotation.y = HALF; o.position.set(-0.00025, 0, 0); }
  },
  'device.dip_pen'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.steel, [[0, 0], [0.0004, 0.0006], [0.0017, 0.013], [0.0026, 0.021], [0.0027, 0.031], [0, 0.031]], 0, 0, 0, 12).name = `${name}.nib`;
    K.lathe(axis, m.brass, [[0, 0.0305], [0.0033, 0.0305], [0.0036, 0.043], [0, 0.043]], 0, 0, 0, 14).name = `${name}.ferrule`;
    K.lathe(axis, m.holder, [[0, 0.0425], [r * 0.84, 0.0425], [r, 0.056], [r * 0.9, 0.09], [r * 0.5, 0.14], [r * 0.34, L - 0.002], [0, L]], 0, 0, 0, 16).name = `${name}.holder`;
  },
  'book.pencil'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.graphite, [[0, 0], [0.00025, 0.0003], [0.001, 0.0052], [0, 0.0052]], 0, 0, 0, 10).name = `${name}.lead`;
    const cone = K.cyl(axis, m.cedar, 0, 0.005 + 0.0085, 0, 0.00098, 0.017, 6, r * 0.985);
    cone.name = `${name}.cone`;
    K.cylOn(axis, m.lacquer, 0, 0.022, 0, r, L - 0.022 - 0.02, 6).name = `${name}.barrel`;
    K.cylOn(axis, m.brass, 0, L - 0.0205, 0, r * 1.02, 0.0125, 16).name = `${name}.ferrule`;
    K.lathe(axis, m.bookOxblood, [[0, L - 0.0085], [r * 0.92, L - 0.0085], [r * 0.92, L - 0.002], [r * 0.6, L], [0, L]], 0, 0, 0, 14).name = `${name}.rubber`;
  },
  'device.ballpoint'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.brass, [[0, 0], [0.00035, 0.0002], [0.0011, 0.004], [0.0012, 0.0095], [0, 0.0095]], 0, 0, 0, 12).name = `${name}.point`;
    K.lathe(axis, m.blue, [[0, 0.009], [0.0018, 0.009], [r * 0.95, 0.0215], [0, 0.0215]], 0, 0, 0, 14).name = `${name}.cone`;
    K.cylOn(axis, m.clearBarrel, 0, 0.021, 0, r, L - 0.021 - 0.0075, 6).name = `${name}.barrel`;
    K.lathe(axis, m.blue, [[0, L - 0.008], [r * 0.98, L - 0.008], [r * 0.9, L - 0.001], [0, L]], 0, 0, 0, 14).name = `${name}.plug`;
  },
  'device.felt_marker'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.markerCap, [[0, 0], [0.0012, 0.0003], [0.0019, 0.0024], [0.0019, 0.009], [0, 0.009]], 0, 0, 0, 14).name = `${name}.felt`;
    K.lathe(axis, m.markerCap, [[0, 0.0085], [0.0032, 0.0085], [0.0046, 0.0135], [0.0062, 0.0205], [r * 0.94, 0.0265], [0, 0.0265]], 0, 0, 0, 18).name = `${name}.collar`;
    K.lathe(axis, m.marker, [[0, 0.026], [r, 0.026], [r, L - 0.03], [0, L - 0.03]], 0, 0, 0, 20).name = `${name}.barrel`;
    // The cap is posted on the tail while the pen is in use.
    K.lathe(axis, m.markerCap, [[0, L - 0.034], [r * 1.03, L - 0.034], [r * 1.03, L - 0.004], [r * 0.86, L], [0, L]], 0, 0, 0, 20).name = `${name}.cap`;
  },
  'device.chalk'(K, axis, name, m, { length: L, radius: r }) {
    // Worn to a slant on the writing end.
    K.lathe(axis, m.chalk, [[0, 0], [r * 0.5, 0.0004], [r * 0.84, 0.003], [r, 0.007], [r * 1.06, L - 0.001], [r, L], [0, L]], 0, 0, 0, 18).name = `${name}.stick`;
  },
  'device.bronze_stylus'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.bronzeDark, [[0, 0], [0.0004, 0.0005], [r * 0.7, 0.02], [r, 0.04], [r * 0.85, L - 0.034], [r * 0.6, L - 0.018], [0, L - 0.018]], 0, 0, 0, 14).name = `${name}.shaft`;
    const blade = K.group(axis, 0, L - 0.021, 0);
    blade.rotation.x = -HALF;
    loft(K, blade, m.bronzeDark, [{ z: 0, w: 0.003, h: 0.0034, r: 0.001 }, { z: 0.01, w: 0.0016, h: 0.0088, r: 0.0006 }, { z: 0.021, w: 0.0009, h: 0.0102, r: 0.0004 }]).name = `${name}.eraser`;
  },
  'device.touch_stylus'(K, axis, name, m, { length: L, radius: r }) {
    K.lathe(axis, m.white, [[0, 0], [0.0008, 0.0002], [r * 0.93, 0.016], [0, 0.016]], 0, 0, 0, 20).name = `${name}.point`;
    K.lathe(axis, m.white, [[0, 0.0162], [r * 0.95, 0.0162], [r, 0.0172], [r, L - 0.0012], [r * 0.86, L], [0, L]], 0, 0, 0, 24).name = `${name}.barrel`;
  },
};

/** Writing tool lying on the desk; the hand holds it by the `grips` frame, tripod style. */
export function createWritingInstrument(K, parent, opts = {}) {
  const wanted = opts.variant || 'pencil';
  const id = Object.keys(TOOLS).find((k) => k === wanted || k.split('.')[1] === wanted);
  if (!id) throw new RangeError(`createWritingInstrument: unknown variant "${wanted}" (expected one of: ${Object.keys(TOOLS).map((k) => k.split('.')[1]).join(', ')})`);
  const spec = TOOLS[id];
  const use = { viewingDistance: [0.3, 0.38, 0.45], hands: 1, traceSpeed: 0.0297, grip: [4, 7], posture: 'thumb and index pinch the barrel, middle finger under it, the shaft in the web of the thumb' };
  if (id === 'device.fountain_pen') {
    // The existing pen keeps its geometry and row; it only gains the shared tip data.
    const pen = createFountainPen(K, parent, opts);
    return expose(pen, {}, {}, { radius: spec.radius, tip: spec.tip, axisHeight: 0.0061, use });
  }
  const name = uid('WritingInstrument', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const axisHeight = spec.rest ?? spec.radius + 0.0002;
  const axis = K.anchor(g, `${name}.axis`, -spec.length / 2, axisHeight, 0);
  axis.rotation.z = -HALF;
  BUILD[id](K, axis, name, m, spec);
  const nib = K.anchor(axis, `${name}.nibTip`, 0, 0, 0);
  const grip = gripAnchor(K, axis, `${name}.grip`, 0, spec.grip, 0, 'writing_pinch');
  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITING_VARIANTS[id]) });
  tagAnchors(g, {
    grips: { node: grip, y: [0, 1, 0], z: [0, 0, 1], radius: Math.max(0.0035, spec.radius), length: 0.036, hands: 1, role: 'operate', handPose: 'writing_pinch', name: 'tripod' },
  });
  return expose(g, {}, { nib, grip, axis }, { length: spec.length, radius: spec.radius, gripAlong: spec.grip, axisHeight, tip: spec.tip, use });
}

const _x = new T.Vector3(), _y = new T.Vector3(), _z = new T.Vector3(), _offset = new T.Vector3();
const _basis = new T.Matrix4();

/**
 * Moves an instrument so its tip stands on `point` with the shaft along `shaft`, both in the space of
 * its parent; `roll` turns it about the shaft. Allocates nothing.
 */
export function poseInstrument(instrument, point, shaft, roll = 0) {
  const { length, axisHeight } = instrument.userData.info;
  _x.copy(shaft).normalize();
  _z.set(-_x.z, 0, _x.x);
  if (_z.lengthSq() < 1e-9) _z.set(0, 0, 1);
  _z.normalize();
  _y.crossVectors(_z, _x);
  if (roll) { _offset.copy(_y); _y.multiplyScalar(Math.cos(roll)).addScaledVector(_z, Math.sin(roll)); _z.multiplyScalar(Math.cos(roll)).addScaledVector(_offset, -Math.sin(roll)); }
  _basis.makeBasis(_x, _y, _z);
  instrument.quaternion.setFromRotationMatrix(_basis);
  _offset.set(-length / 2, axisHeight, 0).applyQuaternion(instrument.quaternion);
  instrument.position.copy(point).sub(_offset);
  return instrument;
}

/** Shaft direction for a writer at `toward` (page-plane angle from +Z to +X) and a lean above the page. */
export function shaftDirection(lean, toward = 0.6, out = new T.Vector3()) {
  return out.set(Math.sin(toward) * Math.cos(lean), Math.sin(lean), Math.cos(toward) * Math.cos(lean));
}

// ── Desk companions ──────────────────────────────────────────────────────────

/**
 * Pressed-glass inkwell. `anchors.dip` is the ink surface the nib enters (3 to 6 mm deep), `rimTouch`
 * the lip that takes the drop. `setInk(fill)` sets the level.
 */
export function createInkwell(K, parent, opts = {}) {
  const name = uid('Inkwell', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const side = 0.062, h = 0.038, neck = 0.0145, depth = 0.034, mouthY = 0.049;
  const turn = K.group(g);
  turn.rotation.x = -HALF;
  const glass = K.mat('#33403F', 0.12, 0.05, { name: 'inkwellGlass' });
  loft(K, turn, glass, [{ z: 0, w: side - 0.004, h: side - 0.004, r: 0.007 }, { z: 0.003, w: side, h: side, r: 0.009 }, { z: h - 0.009, w: side, h: side, r: 0.009 }, { z: h - 0.002, w: side * 0.72, h: side * 0.72, r: 0.02 }, { z: h, w: side * 0.62, h: side * 0.62, r: 0.019 }]).name = `${name}.block`;
  K.turnHollow(g, m.brass, [[neck, h - 0.001], [neck + 0.0036, h - 0.001], [neck + 0.0036, mouthY - 0.002], [neck + 0.0024, mouthY]], [[neck, mouthY], [neck, h - 0.001]], 0, 0, 0, 28).name = `${name}.collar`;
  const pool = K.dynamic(g, `${name}.pool`, 0, h + 0.002, 0);
  K.cylOn(pool, m.ink2, 0, -0.0006, 0, neck - 0.0002, 0.0006, 24).name = `${name}.ink`;
  const dip = K.anchor(pool, `${name}.dip`, 0, 0, 0);
  const rimTouch = K.anchor(g, `${name}.rimTouch`, 0, mouthY, neck + 0.0018);
  let level = NaN;
  function setInk(fill = 0.7) {
    const f = clamp(fill, 0, 1);
    if (f === level) return;
    level = f;
    // The solid block hides the lower ink, so only the part inside the collar moves.
    pool.position.y = lerp(h + 0.0009, mouthY - 0.003, f);
  }
  setInk(opts.fill ?? 0.7);
  tagProp(g, { id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, WRITING_VARIANTS['vessel.inkwell']) });
  tagAnchors(g, {
    vessel: { at: [0, mouthY, 0], y: [0, 1, 0], z: [0, 0, 1], radius: neck, depth, profile: [[neck * 1.5, -depth], [neck * 1.5, -0.014], [neck, -0.011], [neck, 0]] },
    grips: { at: [side / 2, h * 0.5, 0], y: [0, 1, 0], z: [1, 0, 0], radius: 0.03, length: 0.03, hands: 1, role: 'steady', handPose: 'cup_cradle', name: 'steady' },
  });
  return expose(g, { setInk }, { dip, rimTouch }, { mouthY, mouthRadius: neck, dipDepth: [0.003, 0.006], transfer: { transport: 1.2, firstInk: 2.5 } });
}

/** Felt eraser held by its wooden back, felt down. */
export function createBoardEraser(K, parent, opts = {}) {
  const name = uid('BoardEraser', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const [w, d, h] = [0.127, 0.05, 0.034];
  for (let i = 0; i < 6; i++) K.boxOn(g, m.feltGrey, -w / 2 + (i + 0.5) * (w / 6), 0, 0, w / 6 - 0.0014, 0.021, d - 0.002).name = `${name}.felt`;
  K.roundedBox(g, m.pine, 0, 0.021 + (h - 0.021) / 2, 0, w, h - 0.021, d, { radius: 0.004 }).name = `${name}.back`;
  const face = K.anchor(g, `${name}.face`, 0, 0, 0);
  face.rotation.x = PI;
  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITING_VARIANTS['device.board_eraser']) });
  tagAnchors(g, { grips: { at: [0, h, 0], y: [1, 0, 0], z: [0, 1, 0], radius: d / 2, length: 0.09, hands: 1, role: 'operate', handPose: 'handle_grip', name: 'back' } });
  return expose(g, {}, { face }, { width: w, depth: d, height: h });
}

// ── Strokes and traces ───────────────────────────────────────────────────────

/** Timing of ordinary handwriting (seconds, metres per second). */
export const WRITING_PACE = Object.freeze({ trace: 0.0297, liftInWord: 0.176, liftBetweenWords: 0.494, lineReturn: 0.7, wordGap: 0.0035, wordLetters: 4.7 });

/**
 * Abstract cursive along ruled `lines` `{ x0, z, length }`: loops, ascenders and descenders in words, no
 * letterforms. Every word is one or two strokes of contact points, timed so that the whole runs at
 * `rate` letters a minute with its pauses; copying adults manage 60 to 115. Deterministic in `seed`.
 */
export function cursiveStrokes(lines, { xHeight = 0.0023, advance = 0.0031, slant = 0.28, seed = 'hand', points = Math.round(clamp(advance / 0.0009, 7, 20)), indent = 0.012, rate = 100 } = {}) {
  const strokes = [];
  // Seconds of pen movement per letter once the gap after an average word is taken off.
  const letter = Math.max(0.12, 60 / rate - WRITING_PACE.liftBetweenWords / WRITING_PACE.wordLetters);
  let clock = 0;
  lines.forEach((line, row) => {
    if (row) clock += WRITING_PACE.lineReturn - WRITING_PACE.liftBetweenWords;
    let x = line.x0 + (row % 9 === 0 ? indent : 0);
    const end = line.x0 + line.length * (row % 9 === 8 ? 0.55 : 0.96 + 0.04 * hash01(`${seed}.end`, row));
    for (let word = 0; ; word++) {
      const key = row * 101 + word;
      const letters = 2 + Math.floor(7 * hash01(`${seed}.len`, key) ** 1.4);
      if (x + letters * advance > end) break;
      let stroke = [];
      for (let i = 0; i < letters; i++) {
        const r = hash01(`${seed}.kind`, key * 13 + i);
        const tall = r > 0.86 ? 2.3 : r > 0.76 ? 1.6 : 1;
        const deep = r < 0.1 ? 1.25 : 0;
        const swing = 0.32 + 0.3 * hash01(`${seed}.loop`, key * 29 + i);
        for (let k = i ? 1 : 0; k <= points; k++) {
          const u = k / points;
          const rise = (0.5 - 0.5 * Math.cos(2 * PI * u)) * tall - deep * Math.max(0, Math.sin(2 * PI * (u - 0.5))) * (u > 0.5 ? 1 : 0);
          const back = -Math.sin(2 * PI * u) * swing * advance;
          const up = rise * xHeight * (0.92 + 0.16 * hash01(`${seed}.size`, key * 7 + i));
          stroke.push([x + (i + u) * advance + back + slant * up, line.z - 0.0006 - up, clock + u * letter]);
        }
        clock += letter;
        // Long words are written with one lift, as the hand moves up.
        if (i === 4 && letters > 6) { strokes.push(stroke); stroke = []; clock += WRITING_PACE.liftInWord; }
      }
      if (stroke.length > 1) strokes.push(stroke);
      clock += WRITING_PACE.liftBetweenWords;
      x += letters * advance + WRITING_PACE.wordGap * (0.8 + 0.5 * hash01(`${seed}.gap`, key));
    }
  });
  return strokes;
}

const INKS = {
  ironGall: (K) => new T.Color('#2A1F18'),
  ink: (K) => new T.Color(K.m.ink2.color),
  graphite: () => new T.Color('#4A4947'),
  blue: (K) => new T.Color(K.blend(K.palette.blueShade, '#1A2740', 0.65)),
  chalk: () => new T.Color('#CFCBC0'),
  wax: () => new T.Color('#8D7A55'),
  screen: (K) => new T.Color(K.m.ink2.color),
};

export const TRACE_LIMIT = 24000;

/**
 * Draws `strokes` on the XZ plane of `node`. The ribbon is built once; showing part of it moves four
 * vertices and a draw range, so its cost per frame does not depend on how much is written.
 *
 *   setProgress(u)     share of the ink laid down, by length
 *   setTime(t)         seconds since the first contact, with the pauses and lifts of the strokes
 *   nibPoint(t, out)   world position of the tip at that time, raised between strokes
 *   duration, length   seconds and metres of the whole trace
 *
 * Points may carry their own times; otherwise they get an ordinary writing pace.
 */
export function createInkTrace(K, node, strokes, opts = {}) {
  const contact = opts.tip || TOOLS['device.fountain_pen'].tip;
  const { kind, width, hair, angle } = { ...contact, ...opts };
  const above = opts.above ?? 0.00024;
  const raise = opts.raise ?? (kind === 'round' && width > 0.003 ? 0.02 : 0.0025);
  const name = opts.name || `${node.name || 'page'}.ink`;
  const list = strokes.filter((s) => s.length > 1);
  const total = list.reduce((a, s) => a + s.length, 0);
  if (!list.length) throw new RangeError('createInkTrace: at least one stroke of two points is needed');
  if (total > TRACE_LIMIT) throw new RangeError(`createInkTrace: ${total} contact points exceed the limit of ${TRACE_LIMIT}`);

  // Flat arrays per contact point: place, length of ink so far, time, half width along the page.
  const px = new Float64Array(total), pz = new Float64Array(total), run = new Float64Array(total), at = new Float64Array(total);
  const first = new Uint8Array(total);
  let i = 0, ink = 0, clock = 0;
  for (const stroke of list) {
    stroke.forEach((p, k) => {
      px[i] = p[0]; pz[i] = p[1];
      first[i] = k === 0 ? 1 : 0;
      const step = i ? Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]) : 0;
      if (k) { ink += step; clock += step / WRITING_PACE.trace; } else if (i) {
        const down = pz[i] - pz[i - 1];
        clock += px[i] < px[i - 1] - 0.02 && down > 0 ? WRITING_PACE.lineReturn : step > WRITING_PACE.wordGap * 0.7 ? WRITING_PACE.liftBetweenWords : WRITING_PACE.liftInWord;
      }
      if (p.length > 2) {
        if (i && p[2] < at[i - 1]) throw new RangeError('createInkTrace: contact times must not decrease');
        clock = p[2];
      }
      run[i] = ink; at[i] = clock;
      i++;
    });
  }
  const segments = total - list.length;

  const halfWidth = (dx, dz) => {
    if (kind === 'broad') return (hair + (width - hair) * Math.abs(Math.sin(Math.atan2(-dz, dx) - angle))) / 2;
    if (kind === 'pointed') return (hair + (width - hair) * clamp(dz, 0, 1) ** 1.5) / 2;
    return (width + hair) / 4;
  };
  const pos = new Float32Array((total * 2 + 4) * 3);
  const index = new Uint32Array((segments + 1) * 6);
  const ends = new Uint32Array(segments);
  const sideX = new Float64Array(total), sideZ = new Float64Array(total);
  for (let k = 0; k < total; k++) {
    const a = first[k] ? k : k - 1;
    const b = k + 1 < total && !first[k + 1] ? k + 1 : k;
    let dx = px[b] - px[a], dz = pz[b] - pz[a];
    const n = Math.hypot(dx, dz) || 1;
    dx /= n; dz /= n;
    const w = halfWidth(dx, dz);
    sideX[k] = -dz * w; sideZ[k] = dx * w;
    for (const [v, q] of [[k * 2, 1], [k * 2 + 1, -1]]) { pos[v * 3] = px[k] + q * sideX[k]; pos[v * 3 + 1] = above; pos[v * 3 + 2] = pz[k] + q * sideZ[k]; }
  }
  const quad = (o, a, b, c, d) => { index[o] = a; index[o + 1] = b; index[o + 2] = c; index[o + 3] = a; index[o + 4] = c; index[o + 5] = d; };
  const tipAt = total * 2;
  // The growing end comes first in the index, finished segments follow in writing order.
  quad(0, tipAt, tipAt + 1, tipAt + 2, tipAt + 3);
  for (let k = 1, s = 0; k < total; k++) {
    if (first[k]) continue;
    quad((s + 1) * 6, (k - 1) * 2, k * 2, k * 2 + 1, (k - 1) * 2 + 1);
    ends[s++] = k;
  }
  const geo = new T.BufferGeometry();
  const attr = new T.BufferAttribute(pos, 3);
  geo.setAttribute('position', attr);
  const normals = new Float32Array(pos.length);
  for (let k = 1; k < normals.length; k += 3) normals[k] = 1;
  geo.setAttribute('normal', new T.BufferAttribute(normals, 3));
  geo.setIndex(new T.BufferAttribute(index, 1));
  const colour = opts.color ? new T.Color(opts.color) : INKS[contact.ink](K);
  const mesh = markLive(K.mesh(node, geo, new T.MeshStandardMaterial({ color: colour, roughness: contact.ink === 'ink' ? 0.45 : 0.9, metalness: 0, side: T.DoubleSide, name: 'inkTrace' })), { open: 'ink' });
  mesh.name = name;
  mesh.userData.nxNoShadow = true;

  // Last contact point at or before `value` in a non-decreasing array.
  const locate = (array, value) => {
    let lo = 0, hi = total - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (array[mid] <= value) lo = mid; else hi = mid - 1; }
    return lo;
  };
  let shown = -1;
  function show(k, u) {
    // `k` contact points are down and the nib is a share `u` of the way to the next.
    const key = k + u;
    if (key === shown) return;
    shown = key;
    const live = u > 0 && k + 1 < total && !first[k + 1];
    for (let v = 0; v < 4; v++) {
      const far = v === 1 || v === 2;
      const q = v < 2 ? 1 : -1;
      const x = live ? (far ? lerp(px[k], px[k + 1], u) : px[k]) : 0;
      const z = live ? (far ? lerp(pz[k], pz[k + 1], u) : pz[k]) : 0;
      const o = (tipAt + v) * 3;
      const j = far ? k + 1 : k;
      pos[o] = live ? x + q * sideX[j] : 0;
      pos[o + 1] = above;
      pos[o + 2] = live ? z + q * sideZ[j] : 0;
    }
    attr.needsUpdate = true;
    // Finished segments are those that end at or before point `k`.
    let lo = 0, hi = segments;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] <= k) lo = mid + 1; else hi = mid; }
    geo.setDrawRange(0, 6 + lo * 6);
    mesh.visible = lo > 0 || live;
  }
  const duration = at[total - 1];
  const api = {
    mesh, duration, length: ink, points: total,
    setProgress(u = 1) {
      const want = clamp(u, 0, 1) * ink;
      if (u >= 1) { show(total - 1, 0); return; }
      const k = locate(run, want);
      const next = k + 1 < total ? run[k + 1] - run[k] : 0;
      show(k, next > 0 ? (want - run[k]) / next : 0);
    },
    setTime(t = 0) {
      if (t < at[0]) { show(0, 0); mesh.visible = false; return; }
      if (t >= duration) { show(total - 1, 0); return; }
      const k = locate(at, t);
      show(k, first[k + 1] ? 0 : (t - at[k]) / Math.max(1e-9, at[k + 1] - at[k]));
    },
    nibPoint(t, out = new T.Vector3()) {
      const c = clamp(t, at[0], duration);
      const k = Math.min(total - 2, locate(at, c));
      const u = clamp((c - at[k]) / Math.max(1e-9, at[k + 1] - at[k]), 0, 1);
      const hop = first[k + 1] ? Math.sin(PI * u) * raise * (Math.hypot(px[k + 1] - px[k], pz[k + 1] - pz[k]) > 0.03 ? 3 : 1) : 0;
      const e = first[k + 1] ? u * u * (3 - 2 * u) : u;
      node.updateWorldMatrix(true, false);
      return out.set(lerp(px[k], px[k + 1], e), above + hop, lerp(pz[k], pz[k + 1], e)).applyMatrix4(node.matrixWorld);
    },
    isDown(t) { const k = Math.min(total - 2, locate(at, clamp(t, at[0], duration))); return t >= at[0] && t <= duration && !first[k + 1]; },
  };
  api.setProgress(opts.progress ?? 0);
  return api;
}

export const WRITING_CATALOG = Object.freeze({ createWritingInstrument, createInkwell, createBoardEraser });

/** Citations used by the instrument rows on top of the shared registry. */
export const WRITING_SOURCES = Object.freeze({
  PENCILS: 'Pencil collectors\' measurements: hexagonal cedar pencils, 175 mm long, 7.45 mm across, 3.6-6 g',
  BALLSTICK: 'Retail listing for a stick ballpoint pen (9.07 g)',
  CHALKSTICK: 'Retail listing for calcium carbonate blackboard chalk (3 1/4 in long, 3/8 in wide)',
});

const toolRow = ({ id, kg, lo = kg * 0.7, hi = kg * 1.5, size, basis = 'assumed', massBasis = basis, src, family = 'device', form = 'pen', range, ...row }) => ({
  status: 'reconstruction', culture: ['european', 'international'], ...row, id, family, ...(form ? { form } : {}),
  factory: row.factory ?? 'createWritingInstrument', options: row.factory ? undefined : { variant: id.split('.')[1] }, anchors: row.anchors ?? ['grips'],
  dims: { w: size[0], d: size[1], h: size[2], basis, src: src[0], ...(range ? { range } : {}) },
  mass: { value: kg, lo, hi, basis: massBasis, src: src[0] },
  src,
});

/**
 * Variant rows. Quills and pencils weigh less than the lightest object the `device` family admits, so
 * they are filed under written media, whose loose form reaches down to three grams.
 */
export const WRITING_VARIANTS = defineVariants([
  toolRow({
    id: 'book.quill', family: 'book', form: 'loose', label: 'Goose quill with a trimmed vane', eraStart: 600, eraEnd: 1850, culture: ['european'], style: 'goose_quill',
    size: [0.232, 0.0295, 0.0065], kg: 0.0034, lo: 0.003, hi: 0.012, src: ['ASSUMED'], materials: ['ivory', 'silk'],
    body: { mesh: { barrel: { density: 780 }, vane: { density: 350 } } },
  }),
  toolRow({
    id: 'device.dip_pen', label: 'Steel-nibbed dip pen', eraStart: 1822, eraEnd: 1960, style: 'steel_nib',
    size: [0.168, 0.0092, 0.0092], kg: 0.0085, lo: 0.008, src: ['ASSUMED'], materials: ['steel', 'brass', 'ebony'],
    body: { mesh: { nib: { material: 'steel', fill: 0.35 }, ferrule: { material: 'brass', fill: 0.7 }, holder: { material: 'ebony' } } },
  }),
  toolRow({
    id: 'book.pencil', family: 'book', form: 'loose', label: 'Hexagonal cedar pencil', eraStart: 1860, eraEnd: null, style: 'hexagonal',
    size: [0.175, 0.0073, 0.0073], kg: 0.004, lo: 0.0036, hi: 0.0065, basis: 'rec', src: ['PENCILS'], materials: ['cedar', 'brass', 'rubber'],
    body: { mesh: { lead: { density: 2000 }, cone: { material: 'cedar' }, barrel: { density: 600 }, ferrule: { material: 'brass', fill: 0.22 }, rubber: { material: 'rubber' } } },
  }),
  toolRow({
    id: 'device.ballpoint', label: 'Stick ballpoint', eraStart: 1945, eraEnd: null, style: 'hexagonal_stick',
    size: [0.146, 0.0086, 0.0086], kg: 0.009, lo: 0.008, basis: 'assumed', massBasis: 'spec', src: ['BALLSTICK'], materials: ['polystyrene', 'brass', 'polypropylene'],
    body: { mesh: { point: { material: 'brass' }, cone: { material: 'polypropylene' }, barrel: { density: 1430 }, plug: { material: 'polypropylene' } } },
  }),
  toolRow({
    id: 'device.felt_marker', label: 'Felt-tipped board marker', eraStart: 1960, eraEnd: null, style: 'broad_felt',
    size: [0.137, 0.0181, 0.0181], kg: 0.018, src: ['ASSUMED'], materials: ['polypropylene', 'felt'],
    body: { mesh: { felt: { material: 'felt' }, collar: { material: 'polypropylene' }, barrel: { density: 555 }, cap: { density: 655 } } },
  }),
  toolRow({
    id: 'device.chalk', form: null, label: 'Stick of blackboard chalk', eraStart: 1800, eraEnd: null, style: 'round_stick',
    size: [0.0826, 0.01, 0.01], kg: 0.0094, lo: 0.008, basis: 'spec', massBasis: 'est', src: ['CHALKSTICK'], materials: ['limestone'],
    body: { mesh: { stick: { density: 1550 } } },
  }),
  toolRow({
    id: 'device.bronze_stylus', label: 'Bronze stylus with a flat eraser', eraStart: -500, eraEnd: 1200, culture: ['greek', 'roman', 'european'], style: 'spatula_stylus',
    size: [0.128, 0.0102, 0.0064], kg: 0.022, src: ['ASSUMED'], materials: ['bronze'], body: { mesh: { shaft: { material: 'bronze' }, eraser: { material: 'bronze' } } },
  }),
  toolRow({
    id: 'device.touch_stylus', label: 'Tablet stylus', eraStart: 2015, eraEnd: null, culture: ['international'], style: 'plain_cylinder',
    size: [0.166, 0.0089, 0.0089], kg: 0.02, src: ['ASSUMED'], materials: ['abs', 'aluminium'], body: { mesh: { point: { material: 'abs' }, barrel: { density: 2080 } } },
  }),
  toolRow({
    id: 'vessel.inkwell', family: 'vessel', form: 'glass', label: 'Pressed-glass inkwell with a brass collar', factory: 'createInkwell', anchors: ['vessel', 'grips'], eraStart: 1780, eraEnd: 1950, style: 'square_block',
    size: [0.062, 0.062, 0.049], kg: 0.2, src: ['ASSUMED'], materials: ['sodaGlass', 'brass'],
    body: { mesh: { block: { density: 1300 }, collar: { material: 'brass' }, ink: { mode: 'skip' } } },
  }),
  toolRow({
    id: 'device.board_eraser', form: null, label: 'Felt board eraser', factory: 'createBoardEraser', eraStart: 1863, eraEnd: null, style: 'felt_block',
    size: [0.127, 0.05, 0.034], kg: 0.063, src: ['ASSUMED'], materials: ['felt', 'pine'], body: { mesh: { felt: { material: 'felt' }, back: { material: 'pine' } } },
  }),
], { sources: WRITING_SOURCES });
