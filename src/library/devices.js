/**
 * NEngine Hand-Held & Desk Devices Catalog (1:1 Metres)
 *
 *   createKeyboard            terminal, home-computer, office and low-profile keyboards
 *   createPortableTypewriter  four-bank manual machine with carriage, return lever and typed sheet
 *   createLaptop              hinged clamshells with key deck, pointing surface and display
 *   createHandheld            keypad phone, touchscreen phones and tablets, lying on their backs
 *   createDeskTelephone       dial and push-button telephones with a handset that lifts off
 *   createMouse, createTrackpad, createRemoteControl
 *
 * Keys are addressed by `(row, column)`: row 0 is the far bank, columns count from the left.
 * `pressKey(row, col, depth)` sinks one key by `depth` metres, held within its real travel;
 * `releaseKeys()` lifts them all. A controller starts each frame with `releaseKeys()`, so the
 * keyboard depends on that frame alone. `keyOf(character)` gives `[row, col]` and
 * `keyPoint(row, col, out)` the world point on the cap, moving with the key.
 *
 * `info.use` holds the usual viewing distance (m) and posture for controllers.
 */

import * as T from '../core/three.js';
import { refreshPropGeometry, tagProp } from '../validation/spatial_tags.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { expose, gripAnchor, seat, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants } from './physical.js';
import { createQuadLayer, faceplate, loft, markLive, ringLoft, setTone } from './media_forms.js';
import { sweepTube } from './sweep.js';
import { WHITE_POINTS, createDisplayFace, displayInfo, tagScreenEmitter } from './screens.js';

const PI = Math.PI;
const HALF = PI / 2;
/** Centre distance of neighbouring keys on a full-size keyboard (m). */
export const KEY_UNIT = 0.01905;

function stock(K) {
  const { m, palette: P } = K;
  const named = (name, color, rough, metal = 0) => K.mat(color, rough, metal, { name });
  return {
    ...m,
    beige: named('setBeige', '#A79C86', 0.52),
    grey: named('setGrey', '#67635C', 0.5),
    charcoal: named('setCharcoal', '#2A2927', 0.46),
    black: named('setBlack', '#141413', 0.34),
    alloy: named('setAlloy', '#A6A49F', 0.34, 0.72),
    shell: named('phoneShell', K.blend(P.blueShade, '#2B2D30', 0.62), 0.42),
    enamel: named('setEnamel', K.blend(P.coal, P.blueShade, 0.4), 0.55, 0.1),
    bakeliteBlack: named('phoneBakelite', '#171514', 0.2, 0.02),
    ivory: named('phoneIvory', '#C2B79F', 0.4),
    well: named('keyWell', '#1A1917', 0.7),
    accent: named('keyAccent', K.blend('#8C4F23', P.coal, 0.25), 0.55),
  };
}

function pick(table, prefix, variant, fn) {
  const id = variant.includes('.') ? variant : `${prefix}.${variant}`;
  if (!Object.prototype.hasOwnProperty.call(table, id)) throw new RangeError(`${fn}: unknown variant "${variant}" (expected one of: ${Object.keys(table).join(', ')})`);
  return id;
}

// ── Key fields ───────────────────────────────────────────────────────────────

const ones = (n) => Array(n).fill(1);
const BLOCK = [
  [...ones(13), 2], [1.5, ...ones(12), 1.5], [1.75, ...ones(11), 2.25], [2.25, ...ones(10), 2.75], [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25],
];
const LETTERS = [['`1234567890-=\b', 0], ['\tqwertyuiop[]\\', 0], ['\0asdfghjkl;\'\n', 0], ['\0zxcvbnm,./\0', 0], ['\0\0\0 ', 0]];
const PAD = [[-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 1, 1, 1, 1], [-0.5, 2, 1, 1]];

/** Key widths in units per row, gaps negative; `stagger` shifts a row; `letters` name the caps. */
const LAYOUTS = Object.freeze({
  block: { rows: BLOCK, letters: LETTERS, home: 2 },
  extended: { rows: BLOCK.map((r, i) => [...r, ...PAD[i]]), letters: LETTERS, home: 2 },
  laptop: { rows: [Array(14).fill(15 / 14), ...BLOCK], letters: [['', 0], ...LETTERS], home: 3, short: 0 },
  typewriter: {
    rows: [ones(11), ones(11), ones(11), ones(11), [7]], stagger: [0, 0.5, 0.75, 1.25, 2.6], home: 2,
    letters: [['1234567890-', 0], ['qwertyuiop\0', 0], ['asdfghjkl;\n', 0], ['zxcvbnm,./\0', 0], [' ', 0]],
  },
  remote: { rows: Array.from({ length: 9 }, () => ones(3)), letters: Array.from({ length: 9 }, (_, i) => [['p', '', '123', '456', '789', '', '', '', ''][i], 0]), home: 4 },
  dialpad: { rows: [ones(3), ones(3), ones(3), ones(3)], letters: [['123', 0], ['456', 0], ['789', 0], ['*0#', 0]], home: 1 },
});

/** Touch-typing hand (0 right, 1 left) and finger (0 thumb, 1 index, ... 4 little) per character. */
const FINGERS = Object.freeze({
  1: [['`1qaz\t\0', 4], ['2wsx', 3], ['3edc', 2], ['45rtfgvb', 1]],
  0: [['67yuhjnm', 1], ['8ik,', 2], ['9ol.', 3], ['0-=p[];\'/\\\n\b', 4], [' ', 0]],
});
export function touchTypingFinger(character) {
  const c = String(character).toLowerCase();
  for (const hand of [0, 1]) for (const [set, finger] of FINGERS[hand]) if (set.includes(c)) return { hand, finger };
  return { hand: 0, finger: 1 };
}

// One cap as positions, normals and indices about its own base centre.
function capShape(shape, w, d, h) {
  const pos = [], nor = [], idx = [];
  const face = (a, b, c, e) => {
    const o = pos.length / 3;
    const u = [0, 1, 2].map((i) => b[i] - a[i]), v = [0, 1, 2].map((i) => c[i] - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    for (const p of [a, b, c, e]) { pos.push(...p); nor.push(n[0] / l, n[1] / l, n[2] / l); }
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const ring = (rx, rz, y, segs, x0 = 0) => Array.from({ length: segs }, (_, i) => [x0 + rx * Math.cos((2 * PI * i) / segs), y, -rz * Math.sin((2 * PI * i) / segs)]);
  const drum = (lower, upper) => {
    const n = lower.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      face(lower[i], lower[j], upper[j], upper[i]);
    }
    for (let i = 1; i + 1 < n; i += 2) {
      const last = i + 2 < n ? i + 2 : i + 1;
      face(upper[0], upper[i], upper[i + 1], upper[last]);
      face(lower[0], lower[last], lower[i + 1], lower[i]);
    }
  };
  if (shape === 'round') {
    const r = Math.min(w, d) / 2;
    const wide = Math.max(0, w - d) / 2;
    if (wide > 0) drum(oblong(r, wide, h - 0.0045), oblong(r * 0.94, wide, h));
    else drum(ring(r, r, h - 0.0035, 16), ring(r * 0.92, r * 0.92, h, 16));
    drum(ring(0.0022, 0.0022, 0, 6), ring(0.0022, 0.0022, h - 0.0036, 6));
  } else {
    const inset = shape === 'sculpted' ? 0.0026 : 0.0004;
    const lift = shape === 'sculpted' ? -0.0006 : 0;
    const box = (hw, hd, y, dz = 0) => [[-hw, y, hd + dz], [hw, y, hd + dz], [hw, y, -hd + dz], [-hw, y, -hd + dz]];
    drum(box(w / 2, d / 2, 0), box(w / 2 - inset, d / 2 - inset, h, lift));
  }
  return { pos, nor, idx };
}
function oblong(r, wide, y) {
  const out = [];
  for (let i = 0; i <= 8; i++) { const a = -HALF + (PI * i) / 8; out.push([wide + r * Math.cos(a), y, -r * Math.sin(a)]); }
  for (let i = 0; i <= 8; i++) { const a = HALF + (PI * i) / 8; out.push([-wide + r * Math.cos(a), y, -r * Math.sin(a)]); }
  return out;
}

/**
 * Keys on the XZ plane of `node` with +Y against the press, drawn as one mesh. Spec: `layout`,
 * `unit` (or `pitch: [x, z]`), `travel`, `cap` height, `gap`, `shape`, colours for letters,
 * modifiers and `accents` (`[[row, col], ...]`).
 */
export function createKeyField(K, node, name, spec) {
  const { layout, travel, cap, gap = 0.0011, shape = 'flat', colour = '#B9B09D', dark = '#7B7467', accents = [], roughness = 0.6 } = spec;
  const plan = LAYOUTS[layout];
  const [px, pz] = spec.pitch || [spec.unit ?? KEY_UNIT, spec.unit ?? KEY_UNIT];
  const rows = plan.rows.length;
  const span = Math.max(...plan.rows.map((r, i) => (plan.stagger?.[i] ?? 0) + r.reduce((a, b) => a + Math.abs(b), 0)));
  const keys = [];
  const position = [], normal = [], index = [], tint = [];
  const paint = [new T.Color(colour), new T.Color(dark), new T.Color(K.m.ember.color).lerp(new T.Color(dark), 0.35)];
  for (let row = 0; row < rows; row++) {
    keys.push([]);
    let x = -span / 2 + (plan.stagger?.[row] ?? 0);
    let col = 0;
    const deep = row === plan.short ? 0.62 : 1;
    // A half-height function row sits against the number row.
    const z = (row - plan.home) * pz + (row === plan.short ? ((1 - deep) / 2) * pz : 0);
    for (const u of plan.rows[row]) {
      if (u < 0) { x -= u; continue; }
      const w = u * px - gap, d = deep * pz - gap;
      const form = capShape(shape, w, d, cap);
      const at = position.length / 3;
      const cx = (x + u / 2) * px;
      const mark = accents.some(([r, c]) => r === row && c === col) ? 2 : (plan.letters[row]?.[0][col] ?? '\0') === '\0' || u > 1.3 ? 1 : 0;
      const c = paint[u > 5 ? 0 : mark];
      for (let i = 0; i < form.pos.length; i += 3) { position.push(form.pos[i] + cx, form.pos[i + 1], form.pos[i + 2] + z); tint.push(c.r, c.g, c.b); }
      normal.push(...form.nor);
      for (const i of form.idx) index.push(i + at);
      keys[row].push({ row, col, x: cx, z, width: w, start: at, count: form.pos.length / 3, depth: 0 });
      x += u;
      col++;
    }
  }
  const geo = new T.BufferGeometry();
  const attr = new T.Float32BufferAttribute(position, 3);
  geo.setAttribute('position', attr);
  geo.setAttribute('normal', new T.Float32BufferAttribute(normal, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array((position.length / 3) * 2), 2));
  geo.setAttribute('color', new T.Float32BufferAttribute(tint, 3));
  geo.setIndex(index);
  const material = new T.MeshStandardMaterial({ color: '#FFFFFF', vertexColors: true, roughness, metalness: 0, name: 'keyCaps' });
  const mesh = markLive(K.solid(K.mesh(node, geo, material)), { collide: true });
  mesh.name = `${name}.keys`;
  const rest = Float32Array.from(attr.array);
  const at = (row, col) => {
    const key = keys[row]?.[col];
    if (!key) throw new RangeError(`key (${row}, ${col}) does not exist on this keyboard`);
    return key;
  };
  function sink(key, depth) {
    if (key.depth === depth) return;
    key.depth = depth;
    for (let i = key.start; i < key.start + key.count; i++) attr.array[i * 3 + 1] = rest[i * 3 + 1] - depth;
    attr.needsUpdate = true;
  }
  const lookup = {};
  plan.letters.forEach(([set], row) => { for (let i = 0; i < set.length; i++) if (set[i] !== '\0') lookup[set[i]] = Object.freeze([row, i]); });
  Object.freeze(lookup);
  return {
    mesh, keys, rows, travel, cap,
    columns: Math.max(...keys.map((r) => r.length)),
    api: {
      pressKey(row, col, depth = travel) { sink(at(row, col), clamp(depth, 0, travel)); },
      releaseKeys() { for (let r = 0; r < keys.length; r++) for (let c = 0; c < keys[r].length; c++) sink(keys[r][c], 0); },
      keyDepth: (row, col) => at(row, col).depth,
      keyPoint(row, col, out = new T.Vector3()) {
        const key = at(row, col);
        node.updateWorldMatrix(true, false);
        return out.set(key.x, cap - key.depth, key.z).applyMatrix4(node.matrixWorld);
      },
      keyOf(character) {
        const found = lookup[String(character).toLowerCase()];
        if (!found) throw new RangeError(`keyOf: no key for "${character}"`);
        return found;
      },
    },
    frame: {
      node, at: [0, cap, (Math.floor(rows / 2) - plan.home) * pz], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1],
      rowPitch: pz, keyPitch: px, rows, columns: Math.max(...keys.map((r) => r.length)), travel,
    },
    info: { rows: keys.map((r) => r.length), travel, unit: px, rowPitch: pz, home: plan.home, actuation: travel * 0.55 },
  };
}

// Height at `z` of the edge from point `a` to `b` of a profile, once the bevel has grown it back.
function edgeHeight(points, a, b, z, bevel) {
  const span = (k) => { const v = points.map((p) => p[k]); return [Math.min(...v), Math.max(...v)]; };
  const [[z0, z1], [y0, y1]] = [span(0), span(1)];
  const inset = (v, lo, hi) => lo + bevel + ((v - lo) * (hi - lo - 2 * bevel)) / (hi - lo);
  const [az, ay, bz, by] = [inset(points[a][0], z0, z1), inset(points[a][1], y0, y1), inset(points[b][0], z0, z1), inset(points[b][1], y0, y1)];
  const slope = (by - ay) / (bz - az);
  return ay + slope * (z - az) + bevel * Math.hypot(1, slope);
}

// Solid of constant width whose side profile lists `[z, y]` points, front bottom first. The bevel
// grows the profile, so it is drawn that much smaller and the points stay the outer size.
function profileCase(K, g, material, name, width, points, bevel = 0.003) {
  const span = (k) => { const v = points.map((p) => p[k]); return [Math.min(...v), Math.max(...v)]; };
  const [[z0, z1], [y0, y1]] = [span(0), span(1)];
  const inset = (v, a, b) => a + bevel + ((v - a) * (b - a - 2 * bevel)) / (b - a);
  const shape = new T.Shape();
  points.forEach(([z, y], i) => shape[i ? 'lineTo' : 'moveTo'](inset(z, z0, z1), inset(y, y0, y1)));
  shape.closePath();
  const turn = K.group(g, width / 2 - bevel, 0, 0);
  turn.rotation.y = -HALF;
  const o = K.carve(turn, material, shape, width - 2 * bevel, bevel);
  o.name = name;
  return o;
}

// Lofted solid standing on XZ: sections `{ y, w, d, r, x, z }` from the bottom up.
function standing(K, g, material, name, sections, opts) {
  const turn = K.group(g);
  turn.rotation.x = -HALF;
  const o = loft(K, turn, material, sections.map((s) => ({ z: s.y, w: s.w, h: s.d, r: s.r, cx: s.x ?? 0, cy: -(s.z ?? 0) })), opts);
  o.name = name;
  return o;
}

const DESK_TYPING = Object.freeze({ viewingDistance: [0.5, 0.65, 0.75], elbow: [1.57, 1.75], hands: 2, posture: 'seated, forearms level, wrists hovering or lightly resting' });

// ── Keyboards ────────────────────────────────────────────────────────────────

const KEYBOARDS = {
  'device.terminal_keyboard_1978': {
    size: { w: 0.457, d: 0.203, h: 0.089 }, layout: 'extended', travel: 0.0038, cap: 0.0095, shape: 'sculpted', skin: 'beige', colour: '#4A463F', dark: '#2E2C28',
    front: 0.034, rear: 0.083, shelf: 0.052, keysZ: 0.018,
  },
  'device.home_computer_1982': {
    size: { w: 0.404, d: 0.216, h: 0.075 }, layout: 'block', travel: 0.0035, cap: 0.0092, shape: 'sculpted', skin: 'beige', colour: '#4E3D30', dark: '#6E6557',
    front: 0.026, rear: 0.071, shelf: 0.06, keysZ: 0.026, hump: true,
  },
  'device.office_keyboard_1987': {
    size: { w: 0.455, d: 0.18, h: 0.05 }, layout: 'extended', travel: 0.0038, cap: 0.009, shape: 'sculpted', skin: 'beige', colour: '#C3BAA6', dark: '#8D8676',
    front: 0.02, rear: 0.0445, shelf: 0.036, keysZ: 0.014,
  },
  'device.low_profile_keyboard_2015': {
    size: { w: 0.2789, d: 0.1149, h: 0.0109 }, layout: 'laptop', unit: 0.0181, pitch: [0.0181, 0.0181], travel: 0.0012, cap: 0.0022, gap: 0.0028, shape: 'flat', skin: 'alloy', colour: '#D6D2C9', dark: '#D6D2C9',
    front: 0.0043, rear: 0.0098, shelf: 0.004, keysZ: 0.0095,
  },
};

/** Stand-alone keyboard, or the 1980s computer built into one. */
export function createKeyboard(K, parent, opts = {}) {
  const id = pick(KEYBOARDS, 'device', opts.variant || 'office_keyboard_1987', 'createKeyboard');
  const spec = KEYBOARDS[id];
  const { w, d } = spec.size;
  const name = uid('Keyboard', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const thin = spec.size.h < 0.02;
  const foot = thin ? 0 : 0.003;
  // The deck runs from the front lip to a shelf behind the keys.
  const zf = d / 2, zs = -d / 2 + spec.shelf;
  const slope = Math.atan2(spec.rear - spec.front, zf - zs);
  const bevel = thin ? 0.0006 : 0.0025;
  const profile = spec.hump
    ? [[zf, 0.004 + foot], [zf, spec.front * 0.7], [zf - 0.012, spec.front], [zs, spec.rear], [-d / 2 + 0.02, spec.rear], [-d / 2, spec.rear * 0.74], [-d / 2, foot + 0.004], [-d / 2 + 0.006, foot]]
    : [[zf, foot + 0.001], [zf, spec.front], [zs, spec.rear], [-d / 2, thin ? spec.rear : spec.rear * 0.97], [-d / 2, foot + 0.001]];
  profileCase(K, g, m[spec.skin], `${name}.case`, w, profile, bevel);
  const top = spec.hump ? 2 : 1;
  for (const x of [-1, 1]) for (const z of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, z * (d / 2 - 0.03), 0.03, thin ? 0.0015 : 0.006, 0.012).name = `${name}.foot`;
  const deck = K.anchor(g, `${name}.deck`, 0, edgeHeight(profile, top, top + 1, spec.keysZ, bevel), spec.keysZ);
  deck.rotation.x = slope;
  const field = createKeyField(K, K.anchor(deck, `${name}.keyNode`, 0, thin ? 0.0002 : 0.0004, 0), name, spec);
  const wide = field.keys.reduce((a, r) => Math.max(a, r[r.length - 1].x + r[r.length - 1].width / 2), 0);
  if (!thin) {
    // Dark well under the caps, split where the number pad stands apart.
    const first = -wide - 0.004;
    const gapAt = spec.layout === 'extended' ? first + 0.004 + 15 * KEY_UNIT + 0.0045 : null;
    const plate = (x0, x1) => { K.box(deck, m.well, (x0 + x1) / 2, 0.0001, 0, x1 - x0, 0.0007, 5 * KEY_UNIT + 0.007).name = `${name}.well`; };
    if (gapAt) { plate(first, gapAt - 0.0045 + 0.0035); plate(gapAt + 0.0015, wide + 0.004); } else plate(first, wide + 0.004);
  }
  tagProp(g, { id: name, key: Boolean(opts.key), instrument: true, com: 'measured', ...bodySpec(g, DEVICE_VARIANTS[id]) });
  tagAnchors(g, { keyPlane: field.frame });
  const homeL = K.anchor(field.frame.node, `${name}.homeL`, field.keys[LAYOUTS[spec.layout].home][4]?.x - 0.02 || -0.05, spec.cap, 0);
  const homeR = K.anchor(field.frame.node, `${name}.homeR`, field.keys[LAYOUTS[spec.layout].home][7]?.x + 0.02 || 0.05, spec.cap, 0);
  return expose(g, field.api, { deck, keys: field.mesh, homeL, homeR }, { keyboard: field.info, use: DESK_TYPING, ...spec.size });
}

// ── Typewriter ───────────────────────────────────────────────────────────────

const TYPE = Object.freeze({ pitch: 0.00254, line: 0.00847, columns: 60, travel: 0.013 });
const TYPED_LINES = 24;

/**
 * Portable manual typewriter. `setTyped(n)` fixes line, carriage and ink from one count of
 * characters: the carriage steps left one pitch per character and stands at the right margin
 * after a return. `setCarriage(columns)` moves it alone, for the return sweep, and
 * `setReturnLever(u)` swings the lever at its left end from rest (0) to the line-feed stop (1).
 */
export function createPortableTypewriter(K, parent, opts = {}) {
  const name = uid('PortableTypewriter', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const { enamel } = m;
  for (const x of [-1, 1]) for (const z of [-0.115, 0.125]) K.cylOn(g, m.rubber, x * 0.12, 0, z, 0.012, 0.012, 14).name = `${name}.foot`;
  standing(K, g, enamel, `${name}.tray`, [
    { y: 0.009, w: 0.286, d: 0.3, r: 0.03 }, { y: 0.016, w: 0.3, d: 0.314, r: 0.034 }, { y: 0.03, w: 0.3, d: 0.314, r: 0.034 }, { y: 0.034, w: 0.292, d: 0.306, r: 0.03 },
  ]);
  // Cheeks either side of the keys and a hood over the type basket.
  for (const x of [-1, 1]) profileCase(K, K.group(g, x * 0.141, 0, 0), enamel, `${name}.cheek`, 0.016, [[0.145, 0.033], [0.143, 0.046], [0.02, 0.088], [-0.07, 0.098], [-0.14, 0.096], [-0.142, 0.033]], 0.002);
  const hood = [
    { y: 0.034, w: 0.268, d: 0.17, r: 0.03, z: -0.062 }, { y: 0.08, w: 0.268, d: 0.16, r: 0.03, z: -0.062 }, { y: 0.098, w: 0.252, d: 0.13, r: 0.03, z: -0.066 }, { y: 0.101, w: 0.236, d: 0.115, r: 0.026, z: -0.066 },
  ];
  standing(K, g, enamel, `${name}.hood`, hood);
  // Type basket: a dark crescent with the bars lying in it.
  const basket = K.anchor(g, `${name}.basket`, 0, 0.0995, -0.022);
  standing(K, basket, m.well, `${name}.bed`, [{ y: 0, w: 0.13, d: 0.052, r: 0.026 }, { y: 0.0035, w: 0.126, d: 0.048, r: 0.024 }]);
  const bars = 13;
  for (let i = 0; i < bars; i++) {
    const a = lerp(-1.15, 1.15, i / (bars - 1));
    K.rod(basket, m.steel, [Math.sin(a) * 0.012, 0.0052, -0.012 + Math.cos(a) * 0.01], [Math.sin(a) * 0.05, 0.0052, -0.012 + Math.cos(a) * 0.03], 0.0012, 5).name = `${name}.typebar`;
  }
  const striker = K.dynamic(basket, `${name}.striker`, 0, 0.0052, 0.02);
  K.box(striker, m.steel, 0, 0, -0.017, 0.0026, 0.0024, 0.036).name = `${name}.typebar`;
  K.box(striker, m.steel, 0, 0.003, -0.034, 0.0042, 0.0065, 0.004).name = `${name}.slug`;

  const spec = { layout: 'typewriter', travel: TYPE.travel, cap: 0.024, gap: 0.0045, shape: 'round', colour: '#16150F', dark: '#16150F', roughness: 0.3 };
  const slope = 0.27;
  const deck = K.anchor(g, `${name}.deck`, 0, 0.0445, 0.086);
  deck.rotation.x = slope;
  const field = createKeyField(K, deck, name, spec);

  const printY = 0.128, printZ = -0.075, radius = 0.0155;
  const carriage = K.dynamic(g, `${name}.carriage`, 0, printY, printZ);
  const roller = K.cyl(carriage, m.rubber, 0, 0, 0, radius, 0.236, 24);
  roller.rotation.z = HALF;
  roller.name = `${name}.platen`;
  for (const x of [-1, 1]) {
    const end = K.cyl(carriage, m.black, x * 0.137, 0, 0, 0.0145, 0.018, 20);
    end.rotation.z = HALF;
    end.name = `${name}.twirler`;
    const arm = K.box(carriage, m.steel, x * 0.1225, -0.004, -0.004, 0.005, 0.034, 0.04);
    arm.name = `${name}.plate`;
  }
  K.box(carriage, m.steel, 0, -0.0215, -0.006, 0.25, 0.006, 0.03).name = `${name}.rail`;
  K.rod(carriage, m.steel, [-0.115, 0.0195, 0.0035], [0.115, 0.0195, 0.0035], 0.0016, 8).name = `${name}.bail`;

  // The sheet rises from behind the platen; only what has been fed is modelled.
  const lean = -0.24;
  const paper = K.dynamic(carriage, `${name}.paper`, 0, 0.004, -radius - 0.0012);
  paper.rotation.x = lean;
  const sheet = K.boxOn(paper, m.paper, 0, 0, 0, 0.21, 1, 0.0009);
  sheet.name = `${name}.sheet`;
  const ink = createQuadLayer(K, paper, `${name}.typedInk`, new T.MeshStandardMaterial({ color: '#FFFFFF', vertexColors: true, roughness: 0.8, name: 'typedInk' }), 320);
  const lever = K.dynamic(carriage, `${name}.returnLever`, -0.127, 0.02, 0.004);
  K.rod(lever, m.steel, [0, 0, 0], [-0.03, 0.012, 0.03], 0.0022, 8).name = `${name}.leverArm`;
  K.rod(lever, m.steel, [-0.03, 0.012, 0.03], [-0.036, 0.014, 0.062], 0.003, 10).name = `${name}.leverTip`;

  const words = Array.from({ length: TYPED_LINES }, (_, i) => {
    const out = [];
    for (let at = i % 6 === 0 ? 4 : 0, k = 0; at < TYPE.columns - 6; k++) {
      const n = 2 + Math.floor(8 * hash01('typed', i * 31 + k));
      out.push([at, Math.min(TYPE.columns, at + n)]);
      at += n + 1;
    }
    return out;
  });
  const s = { typed: -1, column: 0, lever: 0 };
  setTone(ink, K.m.ink2.color);
  const v = ink.corners;
  v[2] = v[5] = v[8] = v[11] = 0.0007;
  const setCarriage = (columns = 0) => {
    s.column = clamp(columns, 0, TYPE.columns);
    carriage.position.x = (TYPE.columns / 2 - s.column) * TYPE.pitch;
  };
  function setTyped(count = 0) {
    const n = clamp(count, 0, TYPE.columns * TYPED_LINES - 1e-6);
    const line = Math.floor(n / TYPE.columns);
    const column = n - line * TYPE.columns;
    setCarriage(column);
    if (s.typed === n) return;
    s.typed = n;
    const height = 0.05 + (line + 2) * TYPE.line;
    sheet.scale.y = height;
    sheet.position.y = height / 2;
    ink.begin();
    for (let i = 0; i <= line; i++) {
      const y = 0.022 + (line - i) * TYPE.line;
      const row = words[i];
      for (let k = 0; k < row.length; k++) {
        const a = row[k][0], b = row[k][1];
        const end = i === line ? Math.min(b, column) : b;
        if (end <= a) break;
        const x0 = (a - TYPE.columns / 2) * TYPE.pitch, x1 = (end - TYPE.columns / 2) * TYPE.pitch;
        v[0] = v[9] = x0; v[3] = v[6] = x1;
        v[1] = v[4] = y; v[7] = v[10] = y + 0.0021;
        ink.push();
      }
    }
    ink.end();
  }
  const { pressKey, releaseKeys } = field.api;
  const api = {
    ...field.api,
    pressKey(row, col, depth = TYPE.travel) {
      pressKey(row, col, depth);
      if (row > 3) return;
      const u = field.keys[row][col].depth / TYPE.travel;
      // The bar flies over the last part of the stroke and lands on the printing point.
      striker.rotation.x = -1.42 * u * u;
      striker.rotation.y = (field.keys[row][col].x / 0.11) * 0.7 * (1 - u);
    },
    releaseKeys() { releaseKeys(); striker.rotation.set(0, 0, 0); },
    setTyped,
    setCarriage,
    setReturnLever(u = 0) { lever.rotation.y = 0.62 * clamp(u, 0, 1); },
  };
  setTyped(opts.typed ?? 0);
  tagProp(g, { id: name, key: Boolean(opts.key), instrument: true, com: 'measured', ...bodySpec(g, DEVICE_VARIANTS['device.portable_typewriter_1935']) });
  const swing = [-0.033, 0.013, 0.046];
  const arm = Math.hypot(swing[0], swing[2]);
  tagAnchors(g, {
    keyPlane: field.frame,
    handle: {
      node: lever, at: swing, y: [swing[0] / arm, 0, swing[2] / arm], z: [0, 1, 0], kind: 'lever', motion: 'turn', arm, min: 0, max: 0.62, radius: 0.003, length: 0.03, handPose: 'type_hover', name: 'return',
    },
  });
  const homeL = K.anchor(deck, `${name}.homeL`, field.keys[2][2].x, spec.cap, 0);
  const homeR = K.anchor(deck, `${name}.homeR`, field.keys[2][7].x, spec.cap, 0);
  const typeLine = K.anchor(g, `${name}.typeLine`, 0, printY + 0.022, printZ - radius);
  return expose(g, api, { deck, homeL, homeR, carriage, returnLever: lever, typeLine, keys: field.mesh }, {
    keyboard: field.info, characterPitch: TYPE.pitch, linePitch: TYPE.line, columns: TYPE.columns,
    use: { ...DESK_TYPING, posture: 'seated, wrists raised clear of the frame, left hand to the return lever at each line end' },
  });
}

// ── Laptops ──────────────────────────────────────────────────────────────────

const LAPTOPS = {
  'screen.laptop_1991': {
    size: { w: 0.279, d: 0.216, h: 0.046 }, base: 0.03, lid: 0.0145, r: 0.008, skin: 'charcoal', deckSkin: 'charcoal', layout: 'block', unit: 0.0178, travel: 0.0028, cap: 0.0038, gap: 0.0016,
    colour: '#403D38', dark: '#34312D', keysZ: -0.046, pointer: 'ball', pointerZ: 0.066, maxOpen: 2.35,
    lit: { w: 0.185, h: 0.115, corner: 0, luminance: 60, power: 'lamp_panel', polarity: 'positive', content: 'text', grid: [64, 12], reference: 110, adapt: 0.3 },
  },
  'screen.laptop_2025': {
    size: { w: 0.304, d: 0.215, h: 0.0113 }, base: 0.0072, lid: 0.0038, r: 0.011, skin: 'alloy', deckSkin: 'alloy', layout: 'laptop', unit: 0.0181, travel: 0.001, cap: 0.0011, gap: 0.0026,
    colour: '#1B1B1A', dark: '#1B1B1A', keysZ: -0.036, pointer: 'pad', pointerZ: 0.066, pad: [0.13, 0.079], maxOpen: 2.27,
    lit: { w: 0.2905, h: 0.1885, corner: 0.006, luminance: 500, power: 'led_panel', polarity: 'positive', content: 'text', grid: [96, 18] },
  },
};

/**
 * Clamshell computer. `setLid(angle)` opens the lid by `angle` radians from shut; the hinge lies
 * at the rear edge and the free edge comes up and back, as its `hinge` frame states. It is
 * measured shut and handed over at `open` (default 1.95).
 */
export function createLaptop(K, parent, opts = {}) {
  const id = pick(LAPTOPS, 'screen', opts.variant || 'laptop_2025', 'createLaptop');
  const spec = LAPTOPS[id];
  const { w, d, h } = spec.size;
  const name = uid('Laptop', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const e = Math.min(0.0016, spec.base * 0.25);
  standing(K, g, m[spec.skin], `${name}.base`, [
    { y: 0.0004, w: w - 4 * e, d: d - 4 * e, r: spec.r }, { y: 2 * e, w, d, r: spec.r }, { y: spec.base - e * 0.5, w, d, r: spec.r }, { y: spec.base, w: w - e, d: d - e, r: spec.r },
  ]);
  for (const x of [-1, 1]) for (const z of [-1, 1]) K.cylOn(g, m.rubber, x * (w / 2 - 0.03), 0, z * (d / 2 - 0.03), 0.006, 0.001, 10).name = `${name}.foot`;
  const deck = K.anchor(g, `${name}.deck`, 0, spec.base, spec.keysZ);
  const rows = LAYOUTS[spec.layout].rows.length;
  K.box(deck, m.well, 0, 0.00005, (rows === 6 ? -0.5 : 0) * spec.unit, 15 * spec.unit + 0.003, 0.0003, rows * spec.unit + 0.003).name = `${name}.well`;
  const field = createKeyField(K, K.anchor(deck, `${name}.keyNode`, 0, 0.0003, 0), name, { ...spec, pitch: [spec.unit, spec.unit] });
  const pointer = K.dynamic(g, `${name}.pointer`, 0, spec.base, spec.pointerZ);
  const pressTravel = 0.0003;
  let padSize = null;
  if (spec.pointer === 'pad') {
    padSize = spec.pad;
    K.box(g, m.well, 0, spec.base + 0.00005, spec.pointerZ, padSize[0] + 0.0012, 0.0002, padSize[1] + 0.0012).name = `${name}.well`;
    const turn = K.group(pointer);
    turn.rotation.x = -HALF;
    loft(K, turn, K.mat('#918F8A', 0.42, 0.45, { name: 'padGlass' }), [{ z: 0.0001, w: padSize[0], h: padSize[1], r: 0.006 }, { z: 0.0005, w: padSize[0], h: padSize[1], r: 0.006 }]).name = `${name}.pad`;
  } else {
    K.egg(pointer, m.black, 0, -0.004, 0, 0.0125, 0.0125, 0.0125, 20).name = `${name}.ball`;
    for (const z of [-1, 1]) K.roundedBox(g, m.grey, 0, spec.base + 0.0008, spec.pointerZ + z * 0.021, 0.046, 0.0022, 0.011, { radius: 0.0008 }).name = `${name}.pointerKey`;
  }

  // Lid space: hinge line along X at the rear edge, the shut lid lying toward +Z.
  const lid = K.dynamic(g, `${name}.lid`, 0, spec.base + 0.0006, -d / 2 + spec.lid * 0.5);
  const shell = K.group(lid, 0, 0, (d - spec.lid * 0.5) / 2);
  const lidD = d - spec.lid * 0.5;
  standing(K, shell, m[spec.skin], `${name}.lidShell`, [
    { y: 0, w, d: lidD, r: spec.r }, { y: spec.lid - e * 0.5, w, d: lidD, r: spec.r }, { y: spec.lid, w: w - 2 * e, d: lidD - 2 * e, r: spec.r },
  ]);
  if (spec.pointer === 'ball') {
    K.rod(g, m.charcoal, [-w / 2 + 0.03, spec.base - 0.001, -d / 2 + 0.008], [w / 2 - 0.03, spec.base - 0.001, -d / 2 + 0.008], 0.0052, 14).name = `${name}.barrel`;
  } else {
    K.rod(g, m.charcoal, [-w / 2 + 0.03, spec.base - 0.0012, -d / 2 + 0.0024], [w / 2 - 0.03, spec.base - 0.0012, -d / 2 + 0.0024], 0.0022, 12).name = `${name}.barrel`;
  }
  const face0 = K.anchor(lid, `${name}.screen`, 0, -0.0004, lidD / 2 + (spec.pointer === 'ball' ? 0.006 : 0.0045));
  face0.rotation.x = HALF;
  const side = (w - spec.lit.w) / 2 - 0.003;
  const face = createDisplayFace(K, face0, name, { ...spec.lit, glass: { margin: Math.min(side, (lidD - spec.lit.h) / 2 - 0.007), back: 0.0003, r: spec.r * 0.7, tint: spec.pointer === 'ball' ? '#23221F' : '#0E0F10' } });

  let lidOpen = 0;
  let emit = null;
  const setLid = (angle = 0) => {
    lidOpen = clamp(angle, 0, spec.maxOpen);
    lid.rotation.x = -lidOpen;
    if (emit) emit.sync();
  };
  setLid(0);
  const row = DEVICE_VARIANTS[id];
  tagProp(g, { id: name, key: Boolean(opts.key), instrument: true, com: 'measured', ...bodySpec(g, row) });
  const lidMass = g.userData.nx.physics.mass * 0.32;
  tagAnchors(g, {
    screen: face.anchor,
    keyPlane: field.frame,
    hinge: {
      at: [0, spec.base + 0.0006, -d / 2 + spec.lid * 0.5], x: [0, 0, 1], y: [1, 0, 0], min: 0, max: spec.maxOpen, width: lidD, mass: lidMass, inertia: (lidMass * lidD * lidD) / 3, friction: 0.35, name: 'lid',
    },
    grips: {
      node: lid, at: [0, spec.lid / 2, lidD], y: [1, 0, 0], z: [0, 0, 1], radius: Math.max(0.004, spec.lid / 2), length: 0.08, hands: 1, role: 'operate', handPose: 'book_hold', name: 'lidEdge',
    },
  });
  emit = tagScreenEmitter(g, face, {
    source: 'flat_panel',
    years: [row.eraStart, row.eraEnd],
    gate: () => clamp((lidOpen - 0.02) / 0.12, 0, 1),
  });
  setLid(opts.open ?? 1.95);
  refreshPropGeometry(g);
  if (opts.content) face.api.setContent(opts.content);
  const homeL = K.anchor(field.frame.node, `${name}.homeL`, field.keys[LAYOUTS[spec.layout].home][3].x, spec.cap, 0);
  const homeR = K.anchor(field.frame.node, `${name}.homeR`, field.keys[LAYOUTS[spec.layout].home][8].x, spec.cap, 0);
  const api = {
    ...face.api, ...field.api, setLid,
    pressPad(depth = pressTravel) { pointer.position.y = spec.base - clamp(depth, 0, pressTravel); },
    padPoint(u, v, out = new T.Vector3()) {
      const [pw, pd] = padSize || [0.02, 0.02];
      pointer.updateWorldMatrix(true, false);
      return out.set((u - 0.5) * pw, padSize ? 0.0005 : 0.0085, (0.5 - v) * pd).applyMatrix4(pointer.matrixWorld);
    },
  };
  return expose(g, api, { lid, deck, pointer, homeL, homeR, screen: face.node, screenFace: face.face, screenLight: emit.anchor, keys: field.mesh }, displayInfo(face, {
    ...spec.size, keyboard: field.info, pad: { width: padSize?.[0] ?? null, depth: padSize?.[1] ?? null, travel: pressTravel },
    use: { ...DESK_TYPING, viewingDistance: [0.4, 0.55, 0.7], posture: 'seated, hands close together, wrists on the deck, neck flexed further than at a monitor' },
  }));
}

// ── Phones and tablets ───────────────────────────────────────────────────────

const HANDHELDS = {
  'device.keypad_phone_2000': {
    size: { w: 0.048, d: 0.113, h: 0.022 }, form: 'pebble', skin: 'shell',
    lit: { w: 0.0304, h: 0.0212, corner: 0.0015, luminance: 25, white: [0.36, 0.44], power: 'led_panel', polarity: 'positive', content: 'text', grid: [14, 5], reference: 60, adapt: 0.25, inset: 0.09, rowPitch: 0.0042, base: '#59604A' },
    screenY: 0.0225,
  },
  'device.touch_phone_2007': {
    size: { w: 0.061, d: 0.115, h: 0.0116 }, form: 'slab', skin: 'alloy', r: 0.0125, bezel: 0.003,
    lit: { w: 0.0493, h: 0.074, corner: 0, luminance: 400, polarity: 'positive', content: 'list', rowPitch: 0.0092 }, home: true,
  },
  'device.slab_phone_2024': {
    size: { w: 0.0715, d: 0.1496, h: 0.0095 }, form: 'slab', skin: 'charcoal', r: 0.0125, bezel: 0.0009, island: true, body: 0.00825,
    lit: { w: 0.0687, h: 0.1468, corner: 0.0112, luminance: 1000, refreshHz: 120, power: 'emissive_panel', polarity: 'negative', black: 0.012, content: 'list', rowPitch: 0.0112 },
  },
  'device.tablet_2010': {
    size: { w: 0.19, d: 0.243, h: 0.013 }, form: 'slab', skin: 'alloy', r: 0.013, bezel: 0.0022,
    lit: { w: 0.1478, h: 0.1971, corner: 0, luminance: 350, polarity: 'positive', content: 'text', grid: [64, 26] }, home: true, tablet: true,
  },
  'device.tablet_2025': {
    size: { w: 0.1795, d: 0.2486, h: 0.007 }, form: 'slab', skin: 'alloy', r: 0.0165, bezel: 0.0016,
    lit: { w: 0.1578, h: 0.2269, corner: 0.008, luminance: 500, polarity: 'positive', content: 'text', grid: [70, 28] }, tablet: true,
  },
};

/**
 * Phone or tablet lying on its back with the top of the screen toward -Z. Grips: `cradle` for one
 * hand under the back, `left` and `right` for both hands on the long edges. Phones add `ear` and
 * `mic` frames whose +Z leaves the glass toward the head.
 */
export function createHandheld(K, parent, opts = {}) {
  const id = pick(HANDHELDS, 'device', opts.variant || 'slab_phone_2024', 'createHandheld');
  const spec = HANDHELDS[id];
  const { w, d, h } = spec.size;
  const t = spec.body ?? h;
  const name = uid('Handheld', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  // Device space: X right, Y toward the top of the screen, Z out of the glass, origin mid-body.
  const slab = K.anchor(g, `${name}.slab`, 0, h - t / 2, 0);
  slab.rotation.x = -HALF;
  let field = null;
  let keyNode = null;
  if (spec.form === 'pebble') {
    // A waisted bar, thicker and broader at the ear end.
    const line = (k, z) => ({ z, outline: pebble(w * k, d * (0.985 + (k - 0.93) * 0.2)) });
    loft(K, slab, m[spec.skin], [line(0.8, -t / 2), line(0.93, -t / 2 + 0.003), line(1, -0.0015), line(1, 0.002), line(0.93, t / 2 - 0.0035), line(0.84, t / 2 - 0.0008)], { crease: 0.9 }).name = `${name}.body`;
    const window = K.group(slab, 0, spec.screenY, t / 2 - 0.0008);
    ringLoft(K, window, m.black, [
      { z: -0.001, w: 0.0372, h: 0.0302, r: 0.006 }, { z: 0.0009, w: 0.0372, h: 0.0302, r: 0.006 }, { z: 0.0009, w: 0.0308, h: 0.0216, r: 0.0018 }, { z: -0.001, w: 0.0308, h: 0.0216, r: 0.0018 },
    ]).name = `${name}.window`;
    keyNode = K.anchor(slab, `${name}.keyNode`, 0, -0.0208, t / 2 - 0.0012);
    keyNode.rotation.x = HALF;
    field = createKeyField(K, keyNode, name, { layout: 'dialpad', pitch: [0.0128, 0.0086], travel: 0.0006, cap: 0.0024, gap: 0.0022, shape: 'round', colour: '#A9A69D', dark: '#A9A69D' });
    K.roundedBox(slab, m.alloy, 0, 0.0008, t / 2 - 0.0002, 0.0165, 0.0052, 0.0024, { radius: 0.001 }).name = `${name}.softKey`;
    K.box(slab, m.black, 0, d / 2 - 0.0095, t / 2 - 0.0008, 0.0085, 0.0014, 0.0014).name = `${name}.slot`;
  } else {
    const e = Math.min(t * 0.36, 0.0032);
    loft(K, slab, m[spec.skin], [
      { z: -t / 2, w: w - 2 * e, h: d - 2 * e, r: Math.max(0.002, spec.r - e) }, { z: -t / 2 + e * 0.3, w: w - 0.7 * e, h: d - 0.7 * e, r: spec.r - 0.3 * e }, { z: -t / 2 + e, w, h: d, r: spec.r },
      { z: t / 2 - 0.0007, w, h: d, r: spec.r }, { z: t / 2, w: w - 0.0008, h: d - 0.0008, r: spec.r - 0.0004 },
    ], { steps: 8 }).name = `${name}.body`;
    const front = K.group(slab, 0, 0, t / 2);
    loft(K, front, K.mat('#0D0E0F', 0.1, 0, { name: 'screenGlass' }), [
      { z: -0.0002, w: w - 2 * spec.bezel * 0.8, h: d - 2 * spec.bezel * 0.8, r: spec.r - spec.bezel * 0.8 }, { z: 0.0002, w: w - 2 * spec.bezel * 0.8, h: d - 2 * spec.bezel * 0.8, r: spec.r - spec.bezel * 0.8 },
    ], { steps: 8 }).name = `${name}.faceplate`;
    if (spec.home) {
      const ring = K.group(slab, 0, -d / 2 + (d - spec.lit.h) / 4, t / 2 + 0.0002);
      const r = spec.tablet ? 0.0056 : 0.0051;
      ringLoft(K, ring, m.grey, [{ z: -0.0001, w: 2 * r, h: 2 * r, r }, { z: 0.0002, w: 2 * r, h: 2 * r, r }, { z: 0.0002, w: 1.76 * r, h: 1.76 * r, r: 0.88 * r }, { z: -0.0001, w: 1.76 * r, h: 1.76 * r, r: 0.88 * r }]).name = `${name}.homeKey`;
    }
    if (spec.island) {
      const back = K.group(slab, -w * 0.18, d * 0.36, -t / 2);
      loft(K, back, m.black, [{ z: -(h - t), w: 0.034, h: 0.0145, r: 0.0072 }, { z: 0.0002, w: 0.035, h: 0.0155, r: 0.0077 }]).name = `${name}.island`;
    }
  }
  const node = K.anchor(slab, `${name}.screen`, 0, spec.screenY ?? 0, t / 2 + (spec.form === 'pebble' ? -0.0002 : 0.00025));
  const face = createDisplayFace(K, node, name, { ...spec.lit, glass: null });
  const row = DEVICE_VARIANTS[id];
  tagProp(g, { id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, row) });
  const edge = (side, label) => ({
    node: slab, at: [side * (w / 2 - 0.001), -d * 0.2, 0], y: [0, 1, 0], z: [side, 0, 0], radius: Math.max(0.004, t / 2), length: Math.min(0.09, d * 0.5), hands: 2, role: 'support', handPose: 'book_hold', name: label,
  });
  tagAnchors(g, {
    screen: face.anchor,
    ...(field ? { keyPlane: field.frame } : {}),
    grips: [
      { node: slab, at: [0, -d * 0.12, -t / 2], y: [0, 1, 0], z: [0, 0, -1], radius: w / 2, length: Math.min(0.09, d * 0.6), hands: 1, role: 'support', handPose: 'cup_cradle', name: 'cradle' },
      edge(-1, 'left'), edge(1, 'right'),
    ],
  });
  const emit = tagScreenEmitter(g, face, { source: 'handheld_screen', years: [row.eraStart, row.eraEnd] });
  const anchors = { slab, screen: face.node, screenFace: face.face, screenLight: emit.anchor };
  if (!spec.tablet) {
    anchors.ear = K.anchor(slab, `${name}.ear`, 0, d / 2 - 0.0085, t / 2);
    anchors.mic = K.anchor(slab, `${name}.mic`, 0, -d / 2 + 0.005, t / 2);
  }
  if (opts.content) face.api.setContent(opts.content);
  return expose(g, { ...face.api, ...(field ? field.api : {}) }, anchors, displayInfo(face, {
    ...spec.size,
    thickness: t,
    ...(field ? { keyboard: field.info } : {}),
    tap: { contact: [0.05, 0.085, 0.2], stroke: [0.045, 0.05], strokeTime: [0.36, 0.5] },
    use: spec.tablet
      ? { viewingDistance: [0.3, 0.4, 0.5], hands: 2, posture: 'on lap, table or forearm, index finger on the glass' }
      : { viewingDistance: [0.25, 0.36, 0.45], neckFlexion: [0.55, 0.66], hands: 1, posture: 'elbow at 80-110 degrees, neck flexed 32-38 degrees, thumb or both thumbs on the screen' },
  }));
}

function pebble(w, d) {
  const out = [];
  for (let i = 0; i < 40; i++) {
    const a = (2 * PI * i) / 40;
    const c = Math.cos(a), s = Math.sin(a);
    const p = 2 / 3.4;
    const y = Math.sign(s) * Math.abs(s) ** p * (d / 2);
    const waist = 1 - 0.07 * Math.exp(-(((y / d) + 0.12) ** 2) / 0.03) - 0.05 * clamp(-y / d - 0.2, 0, 1);
    out.push([Math.sign(c) * Math.abs(c) ** p * (w / 2) * waist, y]);
  }
  return out;
}

// ── Desk telephones ──────────────────────────────────────────────────────────

const PHONES = {
  'device.dial_telephone_1937': { size: { w: 0.235, d: 0.191, h: 0.14 }, skin: 'bakeliteBlack', dial: true },
  'device.push_button_telephone_1975': { size: { w: 0.222, d: 0.215, h: 0.115 }, skin: 'ivory', dial: false },
};
const CORD_POINTS = 26;
const COIL_POINTS = 156;
const CORD_SIDES = 6;
const smoothstep = (u) => { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };

/**
 * Desk telephone whose handset (`anchors.handset`) is a prop of its own resting in the cradle:
 * reparent or move it, then call `followHandset()` to redraw the cord. Its anchors `ear` and `mic`
 * carry +Z out of each cap toward the head. `setDial(angle)` turns the finger wheel clockwise and
 * `dialTravel(digit)` tells how far a digit has to go before the finger meets the stop.
 */
export function createDeskTelephone(K, parent, opts = {}) {
  const id = pick(PHONES, 'device', opts.variant || 'dial_telephone_1937', 'createDeskTelephone');
  const spec = PHONES[id];
  const { w, d, h } = spec.size;
  const name = uid('DeskTelephone', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const skin = m[spec.skin];
  const cordMat = spec.dial ? m.rubber : K.mat('#B4A990', 0.48, 0, { name: 'phoneCord' });
  const bezelMat = K.mat('#2A2927', 0.36, 0.28, { name: 'phoneFascia' });
  for (const x of [-1, 1]) for (const z of [-1, 1]) K.cylOn(g, m.rubber, x * w * 0.36, 0, z * d * 0.34, 0.008, 0.006, 12).name = `${name}.foot`;
  const wide = spec.dial ? w * 0.86 : w;
  const seatY = spec.dial ? 0.099 : 0.077;
  const back = spec.dial ? -0.028 : -0.056;
  if (spec.dial) {
    standing(K, g, skin, `${name}.body`, [
      { y: 0.004, w: wide * 0.97, d: d * 0.97, r: 0.03 }, { y: 0.012, w: wide, d, r: 0.034 }, { y: 0.03, w: wide * 0.95, d: d * 0.93, r: 0.034, z: -0.004 },
      { y: 0.062, w: wide * 0.77, d: d * 0.66, r: 0.034, z: -0.018 }, { y: 0.09, w: wide * 0.7, d: d * 0.4, r: 0.028, z: back }, { y: 0.094, w: wide * 0.66, d: d * 0.35, r: 0.026, z: back },
    ], { crease: 1 });
  } else {
    // 1975 push-button housing: recessed dark steel chassis rim, tapered moulded shell, crisp sloped fascia.
    standing(K, g, m.charcoal, `${name}.skirt`, [
      { y: 0.0035, w: 0.200, d: 0.202, r: 0.014 }, { y: 0.0095, w: 0.204, d: 0.206, r: 0.014 },
    ], { crease: 0.6 });
    standing(K, g, skin, `${name}.body`, [
      { y: 0.0075, w: 0.212, d: 0.214, r: 0.016, z: 0.0 },
      { y: 0.022, w: 0.212, d: 0.213, r: 0.016, z: -0.0005 },
      { y: 0.0255, w: 0.209, d: 0.209, r: 0.016, z: -0.0025 },
      { y: 0.064, w: 0.194, d: 0.120, r: 0.015, z: -0.044 },
      { y: 0.071, w: 0.188, d: 0.102, r: 0.014, z: -0.050 },
      { y: 0.0735, w: 0.184, d: 0.090, r: 0.013, z: -0.052 },
    ], { crease: 0.65 });
    // Sculpted recessed cradle trough & side strain-relief grommet for the coiled cord.
    K.roundedBox(g, m.well, 0, 0.0736, back, 0.108, 0.0024, 0.028, { radius: 0.0008 }).name = `${name}.cradleWell`;
    const grom = K.cyl(g, m.charcoal, 0.099, 0.020, -0.062, 0.0052, 0.010, 12, 0.0038);
    grom.rotation.z = HALF;
    grom.name = `${name}.grommet`;
  }
  // Cradle horns / prongs with twin hookswitch plungers between them.
  if (spec.dial) {
    for (const x of [-1, 1]) {
      for (const z of [-1, 1]) K.roundedBox(g, skin, x * 0.066, seatY + 0.002, back + z * 0.026, 0.03, 0.034, 0.011, { radius: 0.004 }).name = `${name}.prong`;
    }
  } else {
    // Contoured flared cradle horns cradling the handset neck, paired with recessed plunger wells.
    for (const x of [-1, 1]) {
      K.roundedBox(g, skin, x * 0.066, 0.0738, back, 0.034, 0.005, 0.056, { radius: 0.002 }).name = `${name}.prong`;
      for (const z of [-1, 1]) {
        standing(K, K.group(g, x * 0.066, 0, back + z * 0.024), skin, `${name}.prong`, [
          { y: 0.071, w: 0.031, d: 0.013, r: 0.0045, z: 0 },
          { y: 0.080, w: 0.027, d: 0.011, r: 0.0042, z: z * 0.0018 },
          { y: 0.089, w: 0.022, d: 0.0085, r: 0.0038, z: z * 0.0042 },
          { y: 0.092, w: 0.018, d: 0.0065, r: 0.003, z: z * 0.0048 },
        ], { crease: 0.75 });
      }
      K.box(g, m.well, x * 0.066, 0.0764, back, 0.012, 0.0014, 0.012).name = `${name}.plungerSlot`;
    }
  }
  const hook = K.dynamic(g, `${name}.hook`, 0, 0, 0);
  if (spec.dial) {
    for (const x of [-1, 1]) K.cylOn(hook, m.black, x * 0.066, seatY - 0.012, back, 0.0045, 0.012, 12).name = `${name}.hookButton`;
  } else {
    for (const x of [-1, 1]) K.roundedBox(hook, m.grey, x * 0.066, seatY + 0.004, back, 0.0088, 0.012, 0.0088, { radius: 0.0016 }).name = `${name}.hookButton`;
  }

  const api = {};
  const anchors = { hook };
  let field = null;
  let dialFrame = null;
  if (spec.dial) {
    const mount = K.anchor(g, `${name}.dialMount`, 0, 0.0535, 0.0665);
    mount.rotation.x = 0.68;
    const plate = K.cylOn(mount, skin, 0, -0.016, 0, 0.044, 0.018, 36, 0.041);
    plate.name = `${name}.dialPlate`;
    K.cylOn(mount, m.porcelain, 0, 0.002, 0, 0.0385, 0.0008, 36).name = `${name}.numberPlate`;
    const wheel = K.dynamic(mount, `${name}.dial`, 0, 0.0028, 0);
    const turn = K.group(wheel);
    turn.rotation.x = -HALF;
    // Ten finger holes: a slotted wheel built from spokes between the holes.
    ringLoft(K, turn, m.black, [{ z: 0, w: 0.074, h: 0.074, r: 0.037 }, { z: 0.0016, w: 0.074, h: 0.074, r: 0.037 }, { z: 0.0016, w: 0.069, h: 0.069, r: 0.0345 }, { z: 0, w: 0.069, h: 0.069, r: 0.0345 }], { steps: 9 }).name = `${name}.wheel`;
    K.cylOn(wheel, m.black, 0, 0, 0, 0.0195, 0.0016, 28).name = `${name}.wheel`;
    K.cylOn(wheel, m.ivory, 0, 0.0016, 0, 0.0135, 0.0006, 24).name = `${name}.card`;
    const holeAngle = (i) => 1.1 + (i * PI) / 6;
    for (let i = 0; i <= 10; i++) {
      const a = holeAngle(i - 0.5);
      const wide2 = i === 0 || i === 10;
      const spoke = K.box(wheel, m.black, Math.cos(a) * 0.0272, 0.0008, -Math.sin(a) * 0.0272, 0.0165, 0.0016, wide2 ? 0.0062 : 0.0036);
      spoke.rotation.y = a;
      spoke.name = `${name}.wheel`;
    }
    const stopAngle = -0.72;
    K.box(mount, m.steel, Math.cos(stopAngle) * 0.034, 0.0072, -Math.sin(stopAngle) * 0.034, 0.017, 0.0014, 0.003).rotation.y = stopAngle;
    const travel = (digit) => holeAngle(digit === 0 ? 9 : digit - 1) - stopAngle - 0.26;
    const max = travel(0);
    api.setDial = (angle = 0) => { wheel.rotation.y = -clamp(angle, 0, max); };
    api.dialTravel = (digit) => {
      if (!Number.isInteger(digit) || digit < 0 || digit > 9) throw new RangeError('dialTravel: digit must be 0 to 9');
      return travel(digit);
    };
    api.dialPoint = (digit, out = new T.Vector3()) => {
      const a = holeAngle(digit === 0 ? 9 : digit - 1);
      wheel.updateWorldMatrix(true, false);
      return out.set(Math.cos(a) * 0.0272, 0.0008, -Math.sin(a) * 0.0272).applyMatrix4(wheel.matrixWorld);
    };
    const a1 = holeAngle(0);
    dialFrame = { node: wheel, at: [Math.cos(a1) * 0.0272, 0.0008, -Math.sin(a1) * 0.0272], y: [Math.cos(a1), 0, -Math.sin(a1)], z: [0, -1, 0], kind: 'crank', motion: 'turn', arm: 0.0272, min: 0, max, radius: 0.0065, length: 0.013, handPose: 'type_hover', name: 'dial' };
    anchors.dial = wheel;
  } else {
    // Distinct sloped brushed-metal & charcoal keypad fascia recessed into the front slope.
    const slope = Math.atan2(0.064 - 0.0255, 0.102 - 0.016);
    const fascia = K.anchor(g, `${name}.fascia`, 0, 0.0445, 0.0595);
    fascia.rotation.x = slope;
    const plate = K.group(fascia, 0, 0.0014, 0.005);
    plate.rotation.x = -HALF;
    // Outer chamfered alloy bezel framing the recessed dark keypad plate and number-card window.
    ringLoft(K, plate, m.alloy, [
      { z: -0.0022, w: 0.088, h: 0.098, r: 0.006 },
      { z: 0.0024, w: 0.086, h: 0.096, r: 0.0055 },
      { z: 0.0032, w: 0.081, h: 0.091, r: 0.004 },
      { z: 0.0006, w: 0.078, h: 0.088, r: 0.003 },
      { z: -0.0022, w: 0.078, h: 0.088, r: 0.003 },
    ], { steps: 6 }).name = `${name}.fasciaBezel`;
    K.box(fascia, bezelMat, 0, 0.001, 0.005, 0.079, 0.0026, 0.089).name = `${name}.keyBed`;
    // Subtle recessed number-card strip tucked cleanly below the push-button array.
    K.box(fascia, m.alloy, 0, 0.0025, 0.0415, 0.056, 0.001, 0.0105).name = `${name}.cardTrim`;
    K.box(fascia, m.ivory, 0, 0.003, 0.0415, 0.051, 0.0008, 0.0074).name = `${name}.card`;
    const node = K.anchor(fascia, `${name}.keyNode`, 0, 0.0022, -0.0085);
    field = createKeyField(K, node, name, { layout: 'dialpad', pitch: [0.0188, 0.0165], travel: 0.0032, cap: 0.0072, gap: 0.0046, shape: 'sculpted', colour: '#D8D0BE', dark: '#B9B09C', roughness: 0.36 });
    Object.assign(api, field.api);
  }

  // Handset along X, both caps facing down into the cradle.
  const handset = K.dynamic(g, `${name}.handset`, 0, seatY, back);
  const long = spec.dial ? 0.205 : 0.212;
  const barY = 0.033;
  if (spec.dial) {
    K.pipe(handset, skin, [[-long / 2 + 0.012, 0.018, 0], [-0.062, 0.031, 0], [0, 0.0345, 0], [0.062, 0.031, 0], [long / 2 - 0.012, 0.018, 0]], 0.0108, 12, false, 30).name = `${name}.handle`;
  } else {
    // Sculpted 1970s arched ergonomic grip spine flowing cleanly into the ear & mouth housings.
    sweepTube(K, handset, skin, {
      points: [[-0.083, 0.016, 0], [-0.052, 0.0295, 0], [0, 0.0345, 0], [0.052, 0.0295, 0], [0.083, 0.016, 0]],
      radii: [[0, [0.0135, 0.0145]], [0.22, [0.0102, 0.014]], [0.5, [0.0088, 0.0132]], [0.78, [0.0102, 0.014]], [1, [0.0135, 0.0145]]],
      across: [0, 0, 1],
      caps: [0.4, 0.4],
      sides: 16,
      segments: 28,
    }).name = `${name}.handle`;
  }
  for (const x of [-1, 1]) {
    const r = spec.dial ? 0.0255 : 0.0262;
    const cx = x * (long / 2 - r + 0.004);
    if (spec.dial) {
      K.lathe(handset, skin, [[0, -0.013], [r * 0.93, -0.013], [r, -0.0095], [r, 0.003], [r * 0.62, 0.018], [r * 0.3, 0.026], [0, 0.026]], cx, 0, 0, 28).name = `${name}.cap`;
    } else {
      // Classic beveled G-type receiver & transmitter bells with dark recessed acoustic face.
      K.lathe(handset, skin, [
        [0, -0.013], [r * 0.90, -0.013], [r * 0.98, -0.0105], [r, -0.005], [r * 0.98, 0.0035],
        [r * 0.86, 0.0105], [r * 0.60, 0.0205], [r * 0.34, 0.025], [0, 0.025],
      ], cx, 0, 0, 28).name = `${name}.cap`;
      K.cylOn(handset, m.well, cx, -0.0133, 0, r * 0.64, 0.0007, 20).name = `${name}.grille`;
    }
  }
  const hx = long / 2 - 0.0255 + 0.004;
  const ear = K.anchor(handset, `${name}.ear`, -hx, -0.013, 0);
  const mic = K.anchor(handset, `${name}.mic`, hx, -0.013, 0);
  for (const a of [ear, mic]) a.rotation.x = HALF;
  const grip = gripAnchor(K, handset, `${name}.grip`, 0, spec.dial ? barY : 0.032, 0, 'handle_grip');
  const cordEnd = K.anchor(handset, `${name}.cordEnd`, long / 2 - 0.012, 0.002, 0.012);

  // Cord of fixed length: braided arc on 1937 dial phone, true helical coiled spring cord on 1975 set.
  const coiled = !spec.dial;
  const segCount = coiled ? COIL_POINTS : CORD_POINTS;
  const geo = new T.BufferGeometry();
  const count = segCount * CORD_SIDES;
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('normal', new T.BufferAttribute(new Float32Array(count * 3), 3));
  const index = [];
  for (let i = 0; i + 1 < segCount; i++) for (let j = 0; j < CORD_SIDES; j++) {
    const a = i * CORD_SIDES + j, b = i * CORD_SIDES + ((j + 1) % CORD_SIDES);
    index.push(a, b, b + CORD_SIDES, a, b + CORD_SIDES, a + CORD_SIDES);
  }
  geo.setIndex(index);
  const cord = markLive(K.mesh(g, geo, cordMat), { open: 'cord' });
  cord.name = `${name}.cord`;
  const from = new T.Vector3(coiled ? 0.104 : w * 0.36, 0.02, coiled ? -0.062 : -d * 0.3);
  const to = new T.Vector3();
  const prev = new T.Vector3(), here = new T.Vector3(), next = new T.Vector3();
  const cPrev = new T.Vector3(), cHere = new T.Vector3(), cNext = new T.Vector3();
  const tangent = new T.Vector3(), nx = new T.Vector3(), ny = new T.Vector3();
  const bTan = new T.Vector3(), bNx = new T.Vector3(), bNy = new T.Vector3();
  const inverse = new T.Matrix4();
  const CORD = 0.62;
  const c1 = new T.Vector3(), c2 = new T.Vector3(), rest1 = new T.Vector3(), rest2 = new T.Vector3();
  const floor = coiled ? 0.0085 : 0.0034;
  const wireR = coiled ? 0.0018 : 0.0028;
  const coilTurns = 16;
  let coilRadius = 0.0052;
  // The cable leaves both ends smoothly and lies out on the desk while there is slack to spare.
  const along = (u, out) => {
    const v = 1 - u;
    out.set(0, 0, 0).addScaledVector(from, v * v * v).addScaledVector(c1, 3 * v * v * u).addScaledVector(c2, 3 * v * u * u).addScaledVector(to, u * u * u);
    // A coiled cord is heavy for its stiffness: it sinks until the desk carries it.
    if (coiled) { const over = out.y - floor; out.y = floor + 0.5 * (over + Math.sqrt(over * over + 1.6e-5 * u * v)); }
    return out;
  };
  const coiledAt = (u, out) => {
    along(u, out);
    if (!coiled) return out;
    const env = smoothstep(u / 0.07) * smoothstep((1 - u) / 0.07);
    if (env <= 1e-6) return out;
    along(Math.max(0, u - 0.015), cPrev);
    along(Math.min(1, u + 0.015), cNext);
    bTan.subVectors(cNext, cPrev).normalize();
    bNx.set(0, 1, 0).addScaledVector(bTan, -bTan.y);
    if (bNx.lengthSq() < 1e-6) bNx.set(1, 0, 0).addScaledVector(bTan, -bTan.x);
    bNx.normalize();
    bNy.crossVectors(bTan, bNx);
    const phi = 2 * PI * coilTurns * u;
    const r = coilRadius * env;
    return out.addScaledVector(bNx, r * Math.cos(phi)).addScaledVector(bNy, r * Math.sin(phi));
  };
  function aim() {
    const slack = clamp((CORD - from.distanceTo(to)) / 0.3, 0, 1);
    coilRadius = lerp(0.0022, 0.0056, slack);
    const sunk = coiled ? floor - 0.06 : floor;
    rest1.set(from.x + (coiled ? 0.075 : 0.1), sunk, from.z + (coiled ? 0.035 : -0.03));
    rest2.set(to.x + (coiled ? 0.068 : 0.075), sunk, to.z + (coiled ? 0.075 : 0.075));
    c1.lerpVectors(from, to, 1 / 3).lerp(rest1, slack);
    c2.lerpVectors(from, to, 2 / 3).lerp(rest2, slack);
  }
  function followHandset() {
    g.updateWorldMatrix(true, false);
    cordEnd.updateWorldMatrix(true, false);
    to.setFromMatrixPosition(cordEnd.matrixWorld).applyMatrix4(inverse.copy(g.matrixWorld).invert());
    aim();
    const p = geo.attributes.position.array, n = geo.attributes.normal.array;
    const step = coiled ? 0.003 : 0.02;
    for (let i = 0; i < segCount; i++) {
      const u = i / (segCount - 1);
      coiledAt(Math.max(0, u - step), prev);
      coiledAt(u, here);
      coiledAt(Math.min(1, u + step), next);
      tangent.subVectors(next, prev).normalize();
      nx.set(0, 1, 0).addScaledVector(tangent, -tangent.y);
      if (nx.lengthSq() < 1e-6) nx.set(1, 0, 0).addScaledVector(tangent, -tangent.x);
      nx.normalize();
      ny.crossVectors(tangent, nx);
      for (let j = 0; j < CORD_SIDES; j++) {
        const a = (2 * PI * j) / CORD_SIDES, c = Math.cos(a), q = Math.sin(a);
        const k = (i * CORD_SIDES + j) * 3;
        n[k] = nx.x * c + ny.x * q; n[k + 1] = nx.y * c + ny.y * q; n[k + 2] = nx.z * c + ny.z * q;
        p[k] = here.x + n[k] * wireR; p[k + 1] = Math.max(0, here.y + n[k + 1] * wireR); p[k + 2] = here.z + n[k + 2] * wireR;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
  }
  api.followHandset = followHandset;
  api.setHook = (depth = 0) => { hook.position.y = -clamp(depth, 0, 0.006); };

  tagProp(handset, { id: `${name}.handset`, stackParentId: name, stackKind: 'nested', com: 'measured', bottomY: -0.013, ...bodySpec(handset, DEVICE_VARIANTS['device.telephone_handset']) });
  tagAnchors(handset, {
    grips: { node: grip, y: [1, 0, 0], z: [0, 1, 0], radius: spec.dial ? 0.0108 : 0.014, length: 0.1, hands: 1, role: 'support', handPose: 'handle_grip' },
  });
  expose(handset, {}, { ear, mic, grip, cordEnd }, { length: long });
  tagProp(g, {
    id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, DEVICE_VARIANTS[id]),
    stackTop: { y: seatY - 0.013, rect: { minX: -0.12, maxX: 0.12, minZ: back - 0.036, maxZ: back + 0.036 }, kind: 'nested' },
  });
  tagAnchors(g, { ...(dialFrame ? { handle: dialFrame } : {}), ...(field ? { keyPlane: field.frame } : {}) });
  followHandset();
  return expose(g, api, { ...anchors, handset, ear, mic, grip }, {
    ...spec.size, ...(field ? { keyboard: field.info } : { dial: { returnRate: (PI / 6) * 10, holeRadius: 0.0065 } }),
    lift: { reach: 0.3, grip: 0.4, raise: 1 },
    use: { viewingDistance: [0.4, 0.5, 0.65], hands: 1, posture: 'handset to the ear with the head tilted 5-10 degrees to meet it, trunk upright' },
  });
}

// ── Pointing devices and remote ──────────────────────────────────────────────

// Three.js `toCreasedNormals` hashes vertices on a 10 mm grid (`1e2`), which merges fine vertices on
// small props (mice, scroll wheels, buttons). Scaling to mm before hashing gives 10 µm precision.
function creasedNormals(geo, crease) {
  geo.scale(1000, 1000, 1000);
  const out = T.toCreasedNormals(geo, crease);
  out.scale(0.001, 0.001, 0.001);
  return out;
}

// Closed patch of a height surface, thick enough to press; optional `xRange(y)` conforms button outer
// edges cleanly to a curved ergonomic mouse nose without protruding corners.
function capPatch(K, parent, material, name, depth, { x0, x1, xRange = null, y0, y1, lift, thick, nx = 10, ny = 12, crease = 0.85 }) {
  const pos = [], idx = [];
  const at = (i, j, s) => s * (nx + 1) * (ny + 1) + j * (nx + 1) + i;
  for (const s of [0, 1]) for (let j = 0; j <= ny; j++) {
    const y = lerp(y0, y1, j / ny);
    const [xa, xb] = xRange ? xRange(y) : [x0, x1];
    for (let i = 0; i <= nx; i++) {
      const x = lerp(xa, xb, i / nx);
      pos.push(x, y, depth(x, y) + lift - s * thick);
    }
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    idx.push(at(i, j, 0), at(i + 1, j, 0), at(i + 1, j + 1, 0), at(i, j, 0), at(i + 1, j + 1, 0), at(i, j + 1, 0));
    idx.push(at(i, j, 1), at(i + 1, j + 1, 1), at(i + 1, j, 1), at(i, j, 1), at(i, j + 1, 1), at(i + 1, j + 1, 1));
  }
  const rim = [];
  for (let i = 0; i < nx; i++) rim.push([i, 0]);
  for (let j = 0; j < ny; j++) rim.push([nx, j]);
  for (let i = nx; i > 0; i--) rim.push([i, ny]);
  for (let j = ny; j > 0; j--) rim.push([0, j]);
  rim.forEach(([i, j], k) => {
    const [a, b] = rim[(k + 1) % rim.length];
    idx.push(at(i, j, 1), at(a, b, 1), at(a, b, 0), at(i, j, 1), at(a, b, 0), at(i, j, 0));
  });
  let geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo = creasedNormals(geo, crease);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  const mesh = K.solid(K.mesh(parent, geo, material));
  mesh.name = name;
  return mesh;
}

// Smooth watertight ergonomic shell over a custom closed planform `outline(a)` with smoothly
// rounded waist bevel and undercut belly. Runs in solid space (+X right, +Y nose -Z, +Z up).
function sculptedMouseShell(K, parent, material, name, { outline, dome, topY, baseY, rings = 20, segs = 64, crease = 1.55, bevel = 0.004, underScale = 0.88 }) {
  const rim = Array.from({ length: segs }, (_, i) => outline((2 * PI * i) / segs));
  const pos = [0, 0, dome(0, 0)];
  const idx = [];
  const at = (k, i) => (k === 0 ? 0 : 1 + (k - 1) * segs + (i % segs));
  const zFloor = baseY - topY;
  // Smooth dome rings from crown (0) out to waist rim (rings).
  for (let k = 1; k <= rings; k++) {
    const f = k / rings;
    for (const [rx, ry] of rim) {
      const x = rx * f, y = ry * f;
      pos.push(x, y, dome(x, y));
    }
  }
  // Smooth 5-station curved wrap from dome rim over rounded waist down to undercut base plate.
  const belly = [
    [1.005, 0.14],
    [1.002, 0.34],
    [lerp(1, underScale, 0.28), 0.58],
    [lerp(1, underScale, 0.70), 0.82],
    [underScale, 1.0],
  ];
  for (const [scale, t] of belly) {
    for (const [rx, ry] of rim) {
      const x = rx * scale, y = ry * scale;
      const zRim = dome(rx, ry);
      const z = lerp(zRim, zFloor, t * t * (3 - 2 * t)) - bevel * Math.sin(PI * t) * 0.18;
      pos.push(x, y, Math.max(zFloor, z));
    }
  }
  const totalRings = rings + belly.length;
  for (let k = 0; k < totalRings; k++) {
    for (let i = 0; i < segs; i++) {
      if (k === 0) idx.push(0, at(1, i), at(1, i + 1));
      else idx.push(at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1));
    }
  }
  const bottomCenter = pos.length / 3;
  pos.push(0, 0, zFloor);
  for (let i = 0; i < segs; i++) idx.push(bottomCenter, at(totalRings, i + 1), at(totalRings, i));
  let geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo = creasedNormals(geo, crease);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  K.applyBoxProjectedUVs(geo, 1);
  K.ensureOutward(geo);
  const mesh = K.solid(K.mesh(parent, geo, material));
  mesh.name = name;
  return mesh;
}

// Closed watertight grooved scroll wheel tyre around the X axis, catching light on every notch.
function groovedWheel(K, parent, material, name, r, width, teeth = 18) {
  const segs = teeth * 2;
  const hw = width / 2;
  const ring = (x, scale, depth = 0.00055) => Array.from({ length: segs }, (_, i) => {
    const a = (2 * PI * i) / segs;
    const rad = (r - (i % 2 ? depth : 0)) * scale;
    return [x, Math.cos(a) * rad, Math.sin(a) * rad];
  });
  const rings = [ring(-hw, 0.86, 0), ring(-hw * 0.82, 1, 0.00055), ring(hw * 0.82, 1, 0.00055), ring(hw, 0.86, 0)];
  const pos = [], idx = [];
  for (const rg of rings) for (const p of rg) pos.push(...p);
  for (let k = 0; k + 1 < rings.length; k++) {
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a = k * segs + i, b = k * segs + j, c = a + segs, d = b + segs;
      idx.push(a, c, d, a, d, b);
    }
  }
  const c0 = pos.length / 3; pos.push(-hw, 0, 0);
  const c1 = pos.length / 3; pos.push(hw, 0, 0);
  const last = (rings.length - 1) * segs;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    idx.push(c0, i, j, c1, last + j, last + i);
  }
  let geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo = creasedNormals(geo, 0.65);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  K.ensureOutward(geo);
  const mesh = K.solid(K.mesh(parent, geo, material));
  mesh.name = name;
  return mesh;
}

const MICE = {
  'device.block_mouse_1985': {
    size: { w: 0.062, d: 0.1, h: 0.034 }, r: 0.007, skin: 'beige', cap: 'grey', travel: 0.0012, top: 0.0312, wheel: false,
    // 1985 wedge: clean flat rear palm slope dipping gently toward dual chamfered front switches.
    dome: (x, y) => -0.0028 * Math.abs(x / 0.031) ** 4.8 - 0.0072 * clamp((y + 0.014) / 0.064, 0, 1) ** 1.55 - 0.0028 * clamp((-y - 0.025) / 0.025, 0, 1) ** 2.0,
  },
  'device.contour_mouse_2012': {
    size: { w: 0.0633, d: 0.115, h: 0.0362 }, r: 0.028, skin: 'charcoal', cap: 'charcoal', travel: 0.0007, top: 0.0354, wheel: true,
    // Modern sculpted ergonomic dome peaking smoothly under the palm and sloping gracefully to the nose.
    dome: (x, y) => -0.0115 * Math.abs(x / 0.03165) ** 2.3 - 0.0165 * clamp((y + 0.014) / 0.0715, 0, 1) ** 1.8 - 0.0175 * clamp((-y - 0.014) / 0.0435, 0, 1) ** 2.0,
  },
};

/**
 * Two-button mouse, cable or nose toward -Z. `pressButton(i, depth)` tips the left (0) or right (1)
 * button about its rear edge, `setWheel(angle)` turns the wheel. The palm grip sits on the hump;
 * the controller moves the whole prop over the desk.
 */
export function createMouse(K, parent, opts = {}) {
  const id = pick(MICE, 'device', opts.variant || 'contour_mouse_2012', 'createMouse');
  const spec = MICE[id];
  const { w, d } = spec.size;
  const name = uid('Mouse', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const solid = K.anchor(g, `${name}.shell`, 0, spec.top, 0);
  solid.rotation.x = -HALF;

  // Planform half-width of the contoured mouse at any longitudinal coordinate y in [-d/2, d/2].
  const contourHalfW = (y, side = 1) => {
    const s = clamp(y / (d / 2), -1, 1);
    const p = 2 / 2.35;
    const ny = Math.sign(s) * Math.abs(s) ** (1 / p);
    const ca = Math.sqrt(Math.max(0, 1 - ny * ny));
    const palmFlare = 1 + 0.03 * Math.exp(-((ny + 0.42) ** 2) / 0.14);
    const waistPinch = 1 - 0.095 * Math.exp(-((ny - 0.06) ** 2) / 0.09);
    const noseTaper = 1 - 0.10 * clamp((ny - 0.35) / 0.65, 0, 1) ** 1.6;
    const thumbHollow = side < 0 ? 1 - 0.035 * Math.exp(-((ny + 0.02) ** 2) / 0.12) : 1;
    return Math.abs(ca) ** p * (w / 2) * palmFlare * waistPinch * noseTaper * thumbHollow;
  };

  if (spec.wheel) {
    const contourOutline = (a) => {
      const ca = Math.cos(a), sa = Math.sin(a);
      const p = 2 / 2.35;
      const y = Math.sign(sa) * Math.abs(sa) ** p * (d / 2);
      const palmFlare = 1 + 0.03 * Math.exp(-((sa + 0.42) ** 2) / 0.14);
      const waistPinch = 1 - 0.095 * Math.exp(-((sa - 0.06) ** 2) / 0.09);
      const noseTaper = 1 - 0.10 * clamp((sa - 0.35) / 0.65, 0, 1) ** 1.6;
      const thumbHollow = ca < 0 ? 1 - 0.035 * Math.exp(-((sa + 0.02) ** 2) / 0.12) : 1;
      const x = Math.sign(ca) * Math.abs(ca) ** p * (w / 2) * palmFlare * waistPinch * noseTaper * thumbHollow;
      return [x, y];
    };
    const shellMat = K.mat('#2F2E2C', 0.44, 0.04, { name: 'mouseShell' });
    const trimMat = K.mat('#181716', 0.56, 0, { name: 'mouseSkirt' });
    sculptedMouseShell(K, solid, shellMat, `${name}.body`, {
      outline: contourOutline, dome: spec.dome, topY: spec.top, baseY: 0.0012, rings: 22, segs: 64, crease: 1.35, bevel: 0.004, underScale: 0.87,
    });
    // Recessed wheel well and crisp parting seam strictly inside the tapered nose envelope.
    const wellY = 0.025;
    const wellZ = spec.dome(0, wellY);
    K.roundedBox(solid, trimMat, 0, wellY, wellZ - 0.0016, 0.0108, 0.023, 0.0032, { radius: 0.0024 }).name = `${name}.wheelWell`;
    K.roundedBox(solid, trimMat, 0, 0.024, spec.dome(0, 0.024) - 0.0012, 0.0022, 0.036, 0.0024, { radius: 0.0005 }).name = `${name}.buttonSeam`;
    // Brushed alloy surround collar framing the scroll wheel well.
    const collar = K.group(solid, 0, wellY, wellZ - 0.0002);
    ringLoft(K, collar, m.alloy, [
      { z: -0.001, w: 0.0112, h: 0.0245, r: 0.0044 },
      { z: 0.0012, w: 0.0108, h: 0.0240, r: 0.0042 },
      { z: 0.0012, w: 0.0086, h: 0.0216, r: 0.0034 },
      { z: -0.001, w: 0.0086, h: 0.0216, r: 0.0034 },
    ], { steps: 6 }).name = `${name}.wheelTrim`;
  } else {
    // 1985 mechanical wedge mouse: proud chamfered beige upper shell over recessed darker lower chassis.
    const wedgeOutline = (a) => {
      const ca = Math.cos(a), sa = Math.sin(a);
      const p = 2 / 7.5;
      const y = Math.sign(sa) * Math.abs(sa) ** p * (d / 2);
      const taper = 1 - 0.03 * clamp((sa + 0.1) / 1.1, 0, 1);
      const x = Math.sign(ca) * Math.abs(ca) ** p * (w / 2) * taper;
      return [x, y];
    };
    sculptedMouseShell(K, solid, m[spec.skin], `${name}.body`, {
      outline: wedgeOutline, dome: spec.dome, topY: spec.top, baseY: 0.0078, rings: 14, segs: 48, crease: 0.6, bevel: 0.0025, underScale: 0.96,
    });
    // Slightly narrower darker taupe lower chassis pan tucked cleanly beneath the upper shell overhang.
    standing(K, g, m.grey, `${name}.base`, [
      { y: 0.0010, w: w * 0.87, d: d * 0.89, r: 0.0055 },
      { y: 0.0080, w: w * 0.92, d: d * 0.94, r: 0.006 },
    ], { crease: 0.6 });
    // Recessed button-parting shadow slot strictly beneath the buttons (never protruding through the nose).
    K.box(solid, m.well, 0, 0.028, spec.dome(0, 0.028) - 0.0024, w - 0.012, 0.028, 0.0026).name = `${name}.buttonWell`;
    const boot = K.cyl(g, m.rubber, 0, 0.0105, -d / 2 - 0.0005, 0.0034, 0.007, 12, 0.0024);
    boot.rotation.x = HALF;
    boot.name = `${name}.strainBoot`;
  }

  // Glides stay under the sole; a contoured body draws in toward both ends.
  for (const z of [-1, 1]) K.boxOn(g, m.rubber, 0, 0, z * d * (spec.wheel ? 0.3 : 0.36), w * (spec.wheel ? 0.4 : 0.5), 0.0012, 0.008).name = `${name}.glide`;
  const y0 = spec.wheel ? 0.004 : 0.0145, y1 = d / 2 - (spec.wheel ? 0.0075 : 0.005);
  const buttonMat = spec.wheel ? K.mat('#3A3936', 0.32, 0.06, { name: 'mouseButton' }) : K.mat('#8E8677', 0.44, 0, { name: 'mouseButton85' });
  const buttons = [-1, 1].map((side) => {
    const x0 = spec.wheel ? 0.0058 : 0.0018;
    const x1 = w / 2 - (spec.wheel ? 0.004 : 0.0062);
    const pivot = K.dynamic(solid, `${name}.button.${side < 0 ? 0 : 1}`, 0, y0, spec.dome(0, y0));
    const midX = side * ((x0 + x1) / 2);
    const halfSpan = (x1 - x0) / 2;
    const local = (x, y) => {
      // Subtle ergonomic concave finger dish along each button paddle.
      const dx = (x - midX) / Math.max(1e-4, halfSpan);
      const fy = clamp(y / (y1 - y0), 0, 1);
      const scoop = -(spec.wheel ? 0.00085 : 0.0005) * Math.max(0, 1 - dx * dx) * Math.sin(PI * fy);
      return spec.dome(x, y + y0) - spec.dome(0, y0) + scoop;
    };
    const xRange = spec.wheel
      ? (ly) => {
          const gy = ly + y0;
          // Inner edge clears the scroll wheel well smoothly; outer edge tracks the exact curved nose planform.
          const inClear = gy > 0.011 && gy < 0.039 ? 0.0062 : 0.0018;
          const outer = Math.max(inClear + 0.004, contourHalfW(gy, side) - 0.0022);
          return side < 0 ? [-outer, -inClear] : [inClear, outer];
        }
      : null;
    capPatch(K, pivot, buttonMat, `${name}.buttonCap`, local, {
      x0: side < 0 ? -x1 : x0, x1: side < 0 ? -x0 : x1, xRange, y0: 0, y1: y1 - y0,
      lift: spec.wheel ? 0.0011 : 0.0017, thick: 0.0025,
      nx: 10, ny: 14, crease: spec.wheel ? 1.2 : 0.65,
    });
    return pivot;
  });
  const reach = y1 - y0;
  let wheel = null;
  if (spec.wheel) {
    const wy = 0.025;
    wheel = K.dynamic(solid, `${name}.wheel`, 0, wy, spec.dome(0, wy) - 0.0042);
    groovedWheel(K, wheel, m.rubber, `${name}.tyre`, 0.0086, 0.0058, 18);
    // Metallic brushed-alloy wheel side hubs so the scroll wheel reads crisply in any lighting.
    for (const sx of [-1, 1]) {
      const hub = K.cyl(wheel, m.alloy, sx * 0.0031, 0, 0, 0.0074, 0.0008, 20);
      hub.rotation.z = HALF;
      hub.name = `${name}.wheelHub`;
    }
  }
  tagProp(g, { id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, DEVICE_VARIANTS[id]) });
  const top = spec.top + spec.dome(0, -d * 0.12);
  tagAnchors(g, {
    grips: { at: [0, top, d * 0.12], y: [0, 0, -1], z: [0, 1, 0], radius: w / 2, length: d * 0.8, hands: 1, role: 'operate', handPose: 'rest_flat', name: 'palm' },
  });
  const press = [0, 1].map((i) => K.anchor(buttons[i], `${name}.press.${i}`, (i ? 1 : -1) * w * 0.2, reach * 0.72, spec.dome(w * 0.2, y0 + reach * 0.72) - spec.dome(0, y0) + 0.0009));
  const api = {
    pressButton(i = 0, depth = spec.travel) { buttons[i ? 1 : 0].rotation.x = -clamp(depth, 0, spec.travel) / reach; },
    setWheel(angle = 0) { if (wheel) wheel.rotation.x = angle; },
  };
  return expose(g, api, { palm: K.anchor(g, `${name}.palm`, 0, top, d * 0.12), pressLeft: press[0], pressRight: press[1] }, {
    ...spec.size, button: { travel: spec.travel, force: 0.43, hold: [0.08, 0.116, 0.13] },
    use: { viewingDistance: [0.5, 0.65, 0.75], hands: 1, posture: 'palm on the hump, index and middle finger on the buttons, gaze on the screen' },
  });
}

/** Flat glass trackpad. `padPoint(u, v)` maps pad coordinates to the world, `pressPad` clicks it. */
export function createTrackpad(K, parent, opts = {}) {
  const name = uid('Trackpad', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const size = { w: 0.16, d: 0.1149, h: 0.0109 };
  profileCase(K, g, m.alloy, `${name}.case`, size.w, [[size.d / 2, 0.0008], [size.d / 2, 0.0036], [-size.d / 2, 0.0095], [-size.d / 2, 0.0008]], 0.0006);
  const slope = Math.atan2(0.0095 - 0.0036, size.d);
  const plate = K.dynamic(g, `${name}.plate`, 0, (0.0036 + 0.0095) / 2, 0);
  plate.rotation.x = slope;
  const glass = K.group(plate);
  glass.rotation.x = -HALF;
  loft(K, glass, K.mat('#B9B6AF', 0.32, 0, { name: 'padGlass' }), [{ z: -0.0004, w: size.w - 0.004, h: size.d - 0.004, r: 0.007 }, { z: 0.0006, w: size.w - 0.004, h: size.d - 0.004, r: 0.007 }]).name = `${name}.pad`;
  for (const x of [-1, 1]) for (const z of [-1, 1]) K.cylOn(g, m.rubber, x * 0.066, 0, z * 0.045, 0.005, 0.0015, 10).name = `${name}.foot`;
  const travel = 0.0003;
  const y = plate.position.y;
  tagProp(g, { id: name, com: 'measured', ...bodySpec(g, DEVICE_VARIANTS['device.trackpad_2015']) });
  tagAnchors(g, { keyPlane: { node: plate, at: [0, 0.0006, 0], y: [0, 1, 0], z: [0, 0, 1], rowPitch: size.d - 0.004, keyPitch: size.w - 0.004, rows: 1, columns: 1, travel } });
  return expose(g, {
    pressPad(depth = travel) { plate.position.y = y - clamp(depth, 0, travel); },
    padPoint(u, v, out = new T.Vector3()) {
      plate.updateWorldMatrix(true, false);
      return out.set((u - 0.5) * (size.w - 0.004), 0.0006, (0.5 - v) * (size.d - 0.004)).applyMatrix4(plate.matrixWorld);
    },
  }, { plate }, { ...size, pad: { width: size.w - 0.004, depth: size.d - 0.004, travel }, use: { viewingDistance: [0.5, 0.65, 0.75], hands: 1, posture: 'index finger glides 20-60 mm, then taps or presses' } });
}

/** Infrared remote lying on its back, sender toward -Z, thumb reaching the middle keys. */
export function createRemoteControl(K, parent, opts = {}) {
  const name = uid('RemoteControl', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const size = { w: 0.048, d: 0.19, h: 0.0236 };
  standing(K, g, m.charcoal, `${name}.body`, [
    { y: 0, w: 0.036, d: 0.176, r: 0.012 }, { y: 0.004, w: 0.045, d: 0.187, r: 0.014 }, { y: 0.012, w: size.w, d: size.d, r: 0.015 }, { y: 0.0185, w: 0.0465, d: 0.1885, r: 0.014 }, { y: 0.0205, w: 0.043, d: 0.185, r: 0.012 },
  ], { crease: 0.8 });
  K.box(g, m.black, 0, 0.0125, -size.d / 2 + 0.0004, 0.026, 0.0075, 0.0022).name = `${name}.sender`;
  const node = K.anchor(g, `${name}.keyNode`, 0, 0.0204, -0.0125);
  const field = createKeyField(K, node, name, { layout: 'remote', pitch: [0.0125, 0.0128], travel: 0.0012, cap: 0.0031, gap: 0.0046, shape: 'round', colour: '#8E897E', dark: '#5F5B53', accents: [[0, 0]], roughness: 0.75 });
  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...bodySpec(g, DEVICE_VARIANTS['device.remote_control_1995']) });
  tagAnchors(g, {
    keyPlane: field.frame,
    grips: { at: [0, 0, 0.03], y: [0, 0, -1], z: [0, -1, 0], radius: size.w / 2, length: 0.09, hands: 1, role: 'operate', handPose: 'cup_cradle', name: 'cradle' },
  });
  const beam = K.anchor(g, `${name}.beam`, 0, 0.0125, -size.d / 2);
  beam.rotation.y = PI;
  return expose(g, field.api, { beam, keys: field.mesh }, {
    ...size, keyboard: field.info, use: { viewingDistance: [2, 2.8, 4], hands: 1, posture: 'arm raised 20-40 degrees, thumb on the keys, gaze on the screen rather than the remote' },
  });
}

export const DEVICES_CATALOG = Object.freeze({
  createKeyboard, createPortableTypewriter, createLaptop, createHandheld, createDeskTelephone, createMouse, createTrackpad, createRemoteControl,
});

/** Citations used by the device rows on top of the shared registry. */
export const DEVICE_SOURCES = Object.freeze({
  TERMINAL1978: 'Maker\'s technical manual for a 24 by 80 character video terminal (1978), chapter 1',
  DIN2111: 'DIN 2111 (1927), Office machines: keyboard units of 19 mm plus or minus 1 mm, horizontal and vertical',
  LEE2009: 'Lee, D. L. et al. (2009), Finger force during typing on keyswitches of 2.5 to 3.5 mm travel',
  MUSEUM1982: 'University computing-museum data sheet for a 1982 home computer (404 x 216 x 75 mm, 1.82 kg)',
  SPRINGBOARD: 'Maker\'s product page for a buckling-spring keyboard (455 x 180 x 50 mm, 1.6 kg)',
  LOWPROFILE: 'Retailer specification for a compact aluminium keyboard (278.9 x 114.9 mm, 0.239 kg)',
  NOTEBOOK1991: 'Maker\'s specification for a 1991 notebook computer (279 x 216 x 46 mm, 2.3 kg)',
  NOTEBOOK2025: 'Maker\'s specification for a 13.6-inch notebook computer (2025: 304 x 215 x 11.3 mm, 1.24 kg, 500 cd/m^2)',
  VAM1227137: 'Victoria and Albert Museum, item O1227137: tablet computer, 2010 (dimensions, 0.68 kg)',
  TABLET2025: 'Maker\'s specification for an 11-inch tablet (2025: 179.5 x 248.6 x 7 mm, 0.477 kg, 500 cd/m^2)',
  PHONE2000: 'Phone specification databases, keypad bar phone announced in 2000 (113 x 48 x 22 mm, 133 g, 84 x 48 pixels)',
  PHONE2007: 'Encyclopaedia entry for a 3.5-inch touchscreen phone of 2007 (115 x 61 x 11.6 mm, 135 g)',
  PHONE2024: 'Maker\'s specification for a 6.3-inch slab phone (2024: 149.6 x 71.5 x 8.25 mm, 199 g, 1000 cd/m^2 typical)',
  MOMA1937: 'The Museum of Modern Art, New York, object 292711: desk telephone, 1937 (14 x 23.5 x 19.1 cm)',
  MOUSE2012: 'Maker\'s product page for a slim wireless mouse (115 x 63.3 x 36.2 mm, 0.06 kg)',
});

const deviceRow = ({ id, size, kg, lo = kg * 0.8, hi = kg * 1.25, dimBasis, massBasis, dimSrc, massSrc, src, family = 'device', body, range, ...row }) => ({
  status: 'reconstruction', culture: ['international'], ...row, id, family,
  dims: { w: size.w, d: size.d, h: size.h, basis: dimBasis, src: dimSrc ?? src[0], ...(range ? { range } : {}) },
  mass: { value: kg, lo, hi, basis: massBasis, src: massSrc ?? src[0] },
  src,
  body: { fallback: 'abs', ...body },
});

/**
 * Variant rows. Phones and tablets lie on their backs, as the desk convention asks, so they sit in
 * the `device` family instead of `screen.handheld`, whose band describes them standing up.
 */
export const DEVICE_VARIANTS = defineVariants([
  deviceRow({
    id: 'device.terminal_keyboard_1978', label: 'Detached terminal keyboard', factory: 'createKeyboard', options: { variant: 'terminal_keyboard_1978' }, anchors: ['keyPlane'],
    eraStart: 1975, eraEnd: 1986, culture: ['american'], style: 'wedge_terminal', size: KEYBOARDS['device.terminal_keyboard_1978'].size, range: { h: [0.072, 0.092] },
    kg: 2, dimBasis: 'spec', massBasis: 'spec', src: ['TERMINAL1978', 'DIN2111'], materials: ['abs', 'steel'],
    body: { mesh: { case: { density: 302 }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.home_computer_1982', label: 'Home computer built into its keyboard', factory: 'createKeyboard', options: { variant: 'home_computer_1982' }, anchors: ['keyPlane'],
    eraStart: 1980, eraEnd: 1994, culture: ['american', 'european'], style: 'wedge_case', size: KEYBOARDS['device.home_computer_1982'].size,
    kg: 1.82, dimBasis: 'rec', massBasis: 'rec', src: ['MUSEUM1982', 'DIN2111'], materials: ['abs', 'steel'],
    body: { mesh: { case: { density: 378 }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.office_keyboard_1987', label: 'Full-size mechanical office keyboard', factory: 'createKeyboard', options: { variant: 'office_keyboard_1987' }, anchors: ['keyPlane'],
    eraStart: 1985, eraEnd: null, culture: ['american'], style: 'two_tone', size: KEYBOARDS['device.office_keyboard_1987'].size,
    kg: 1.6, dimBasis: 'spec', massBasis: 'spec', src: ['SPRINGBOARD', 'DIN2111'], materials: ['abs', 'steel'],
    body: { mesh: { case: { density: 515 }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.low_profile_keyboard_2015', label: 'Compact low-profile keyboard', factory: 'createKeyboard', options: { variant: 'low_profile_keyboard_2015' }, anchors: ['keyPlane'],
    eraStart: 2007, eraEnd: null, style: 'thin_deck', size: KEYBOARDS['device.low_profile_keyboard_2015'].size,
    kg: 0.239, dimBasis: 'spec', massBasis: 'spec', src: ['LOWPROFILE'], materials: ['aluminium', 'abs'],
    body: { mesh: { case: { density: 932 }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.portable_typewriter_1935', form: 'desktop', label: 'Portable four-bank typewriter', factory: 'createPortableTypewriter', anchors: ['keyPlane', 'handle'],
    eraStart: 1925, eraEnd: 1975, culture: ['american', 'european'], style: 'enamel_portable', size: { w: 0.36, d: 0.314, h: 0.21 }, range: { w: [0.3, 0.42], d: [0.28, 0.36], h: [0.13, 0.42] },
    kg: 5.2, lo: 4, hi: 7, dimBasis: 'est', massBasis: 'est', src: ['ASSUMED', 'DIN2111'], materials: ['steel', 'aluminium', 'rubber', 'paper', 'bakelite'],
    body: { mesh: { tray: { density: 900 }, hood: { density: 700 }, cheek: { density: 900 }, keys: { material: 'bakelite' }, foot: { material: 'rubber' }, platen: { material: 'rubber' }, twirler: { material: 'bakelite' }, sheet: { material: 'paper', fill: 0.12 } } },
  }),
  deviceRow({
    id: 'screen.laptop_1991', family: 'screen', form: 'laptop', label: 'Early notebook with a trackball', factory: 'createLaptop', options: { variant: 'laptop_1991' },
    eraStart: 1990, eraEnd: 1996, culture: ['american', 'japanese'], style: 'grey_clamshell', size: LAPTOPS['screen.laptop_1991'].size,
    kg: 2.3, dimBasis: 'spec', massBasis: 'spec', src: ['NOTEBOOK1991', 'LEE2009'], materials: ['abs', 'sodaGlass', 'steel'],
    body: { mesh: { base: { density: 910 }, lidShell: { density: 600 }, foot: { material: 'rubber' }, ball: { material: 'polystyrene' }, faceplate: { material: 'sodaGlass' }, barrel: { material: 'steel', fill: 0.3 } } },
  }),
  deviceRow({
    id: 'screen.laptop_2025', family: 'screen', form: 'laptop', label: 'Thin aluminium notebook', factory: 'createLaptop', options: { variant: 'laptop_2025' },
    eraStart: 2012, eraEnd: null, style: 'thin_clamshell', size: LAPTOPS['screen.laptop_2025'].size,
    kg: 1.24, dimBasis: 'spec', massBasis: 'spec', src: ['NOTEBOOK2025'], materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { base: { density: 1877 }, lidShell: { density: 1300 }, foot: { material: 'rubber' }, faceplate: { material: 'sodaGlass' }, pad: { material: 'sodaGlass' }, barrel: { material: 'steel', fill: 0.3 } } },
  }),
  deviceRow({
    id: 'device.keypad_phone_2000', form: 'pocket', label: 'Bar phone with a rubber keypad', factory: 'createHandheld', options: { variant: 'keypad_phone_2000' }, anchors: ['screen', 'keyPlane', 'grips'],
    eraStart: 1998, eraEnd: 2008, culture: ['european', 'international'], style: 'pebble_bar', size: HANDHELDS['device.keypad_phone_2000'].size,
    kg: 0.133, dimBasis: 'spec', massBasis: 'spec', src: ['PHONE2000'], materials: ['abs', 'polycarbonate'],
    body: { mesh: { body: { density: 1363 } } },
  }),
  deviceRow({
    id: 'device.touch_phone_2007', form: 'pocket', label: 'Early touchscreen phone', factory: 'createHandheld', options: { variant: 'touch_phone_2007' }, anchors: ['screen', 'grips'],
    eraStart: 2007, eraEnd: 2011, style: 'round_slab', size: HANDHELDS['device.touch_phone_2007'].size,
    kg: 0.135, dimBasis: 'spec', massBasis: 'spec', src: ['PHONE2007'], materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { body: { density: 1639 }, faceplate: { material: 'sodaGlass' } } },
  }),
  deviceRow({
    id: 'device.slab_phone_2024', form: 'pocket', label: 'Edge-to-edge slab phone', factory: 'createHandheld', options: { variant: 'slab_phone_2024' }, anchors: ['screen', 'grips'],
    eraStart: 2017, eraEnd: null, style: 'thin_bezel', size: HANDHELDS['device.slab_phone_2024'].size,
    kg: 0.199, dimBasis: 'spec', massBasis: 'spec', src: ['PHONE2024'], materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { body: { density: 2178 }, faceplate: { material: 'sodaGlass' }, island: { material: 'sodaGlass' } } }, note: 'Height includes 1.25 mm of lens housing',
  }),
  deviceRow({
    id: 'device.tablet_2010', label: 'First-generation tablet', factory: 'createHandheld', options: { variant: 'tablet_2010' }, anchors: ['screen', 'grips'],
    eraStart: 2010, eraEnd: 2014, style: 'wide_bezel', size: HANDHELDS['device.tablet_2010'].size,
    kg: 0.68, dimBasis: 'rec', massBasis: 'rec', src: ['VAM1227137'], materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { body: { density: 1067 }, faceplate: { material: 'sodaGlass' } } },
  }),
  deviceRow({
    id: 'device.tablet_2025', label: 'Eleven-inch tablet', factory: 'createHandheld', options: { variant: 'tablet_2025' }, anchors: ['screen', 'grips'],
    eraStart: 2018, eraEnd: null, style: 'narrow_bezel', size: HANDHELDS['device.tablet_2025'].size,
    kg: 0.477, dimBasis: 'spec', massBasis: 'spec', src: ['TABLET2025'], materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { body: { density: 1404 }, faceplate: { material: 'sodaGlass' } } },
  }),
  deviceRow({
    id: 'device.dial_telephone_1937', form: 'desktop', label: 'Desk telephone with a finger dial', factory: 'createDeskTelephone', options: { variant: 'dial_telephone_1937' }, anchors: ['handle'],
    eraStart: 1930, eraEnd: 1970, culture: ['american', 'european'], style: 'moulded_pyramid', size: { w: 0.203, d: 0.191, h: 0.118 },
    kg: 2.3, lo: 1.6, hi: 3.2, dimBasis: 'rec', massBasis: 'est', massSrc: 'ASSUMED', src: ['MOMA1937', 'ASSUMED'], materials: ['bakelite', 'steel', 'porcelain'],
    body: { mesh: { body: { density: 944 }, prong: { material: 'bakelite' }, dialPlate: { material: 'bakelite' }, foot: { material: 'rubber' } }, fallback: 'bakelite' },
    note: 'The recorded 23.5 cm width and 14 cm height include the handset, which is a prop of its own',
  }),
  deviceRow({
    id: 'device.push_button_telephone_1975', form: 'desktop', label: 'Desk telephone with push buttons', factory: 'createDeskTelephone', options: { variant: 'push_button_telephone_1975' }, anchors: ['keyPlane'],
    eraStart: 1963, eraEnd: 1995, culture: ['american', 'european'], style: 'ivory_wedge', size: { w: 0.213, d: 0.215, h: 0.092 },
    kg: 1.3, lo: 0.9, hi: 1.9, dimBasis: 'assumed', massBasis: 'assumed', src: ['ASSUMED'], materials: ['abs', 'steel'],
    body: { mesh: { body: { density: 418 }, skirt: { material: 'steel', fill: 0.14 }, fasciaBezel: { material: 'aluminium' }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.telephone_handset', label: 'Telephone handset', factory: 'createDeskTelephone', options: { variant: 'dial_telephone_1937' }, anchors: ['grips'],
    eraStart: 1930, eraEnd: 1995, culture: ['american', 'european'], style: 'cradle_handset', size: { w: 0.213, d: 0.051, h: 0.0585 }, range: { w: [0.19, 0.24], d: [0.044, 0.06], h: [0.045, 0.07] },
    kg: 0.24, lo: 0.16, hi: 0.5, dimBasis: 'assumed', massBasis: 'assumed', src: ['ASSUMED'], materials: ['bakelite'],
    body: { fallback: 'bakelite' },
  }),
  deviceRow({
    id: 'device.block_mouse_1985', form: 'pocket', label: 'Two-button block mouse', factory: 'createMouse', options: { variant: 'block_mouse_1985' }, anchors: ['grips'],
    eraStart: 1983, eraEnd: 1995, culture: ['american'], style: 'beige_block', size: MICE['device.block_mouse_1985'].size,
    kg: 0.11, lo: 0.07, hi: 0.16, dimBasis: 'assumed', massBasis: 'assumed', src: ['ASSUMED'], materials: ['abs', 'steel', 'rubber'],
    body: { mesh: { body: { density: 645 }, base: { density: 645 }, glide: { material: 'rubber' }, strainBoot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.contour_mouse_2012', label: 'Contoured wheel mouse', factory: 'createMouse', options: { variant: 'contour_mouse_2012' }, anchors: ['grips'],
    eraStart: 2002, eraEnd: null, style: 'contoured', size: MICE['device.contour_mouse_2012'].size,
    kg: 0.06, dimBasis: 'spec', massBasis: 'spec', src: ['MOUSE2012'], materials: ['abs', 'rubber'],
    body: { mesh: { body: { density: 358 }, wheelHub: { material: 'aluminium' }, wheelTrim: { material: 'aluminium' }, glide: { material: 'rubber' }, tyre: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.trackpad_2015', label: 'Glass desktop trackpad', factory: 'createTrackpad', anchors: ['keyPlane'],
    eraStart: 2010, eraEnd: null, style: 'glass_wedge', size: { w: 0.16, d: 0.1149, h: 0.0109 },
    kg: 0.23, lo: 0.16, hi: 0.3, dimBasis: 'est', massBasis: 'est', src: ['LOWPROFILE', 'ASSUMED'], massSrc: 'ASSUMED', materials: ['aluminium', 'sodaGlass'],
    body: { mesh: { case: { density: 1649 }, pad: { material: 'sodaGlass' }, foot: { material: 'rubber' } } },
  }),
  deviceRow({
    id: 'device.remote_control_1995', form: 'pocket', label: 'Infrared remote control', factory: 'createRemoteControl', anchors: ['keyPlane', 'grips'],
    eraStart: 1985, eraEnd: null, style: 'button_grid', size: { w: 0.048, d: 0.19, h: 0.0236 },
    kg: 0.13, lo: 0.08, hi: 0.18, dimBasis: 'assumed', massBasis: 'assumed', src: ['ASSUMED'], materials: ['abs', 'rubber'],
    body: { mesh: { body: { density: 733 }, keys: { material: 'rubber' } } },
  }),
], { sources: DEVICE_SOURCES });
