/**
 * NEngine Smoking Articles & Accessories
 *
 * Period dressing for studies, coffee houses and conversations: cigars in eight formats,
 * cigarettes and holders, seven pipes, ashtrays, fire and tools. Sizes follow collection records
 * and trade tables; every row names its basis. Bands and boxes carry no real maker's marks.
 *
 * Rod-like articles lie along X with the mouth end at -X. Pipes stand on their bowl with the
 * stem toward -X. `api.setBurn(state)` takes a state from `evalBurn` and allocates nothing;
 * coals and flames are `tagEmitter` sources whose flux follows the coal temperature.
 */

import { tagProp } from '../validation/spatial_tags.js';
import { createEmitterState, paintGlow, tagEmitter } from '../core/emitter_tags.js';
import { kelvinToLinear } from '../core/lighting_palettes.js';
import { expose, gripAnchor, seat, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { ASH_LIMITS, BURN_MODEL } from './burning.js';
import { arcPoints, sweepTube } from './sweep.js';

const PI = Math.PI;
const UP = [0, 1, 0];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Citations of the rows below that the shared registry does not hold. */
export const SMOKING_SOURCES = Object.freeze({
  VITOLA1: 'EGM Cigars, Classification of vitolas (trade table of factory sizes and smoking times)',
  VITOLA2: 'Simply Cigars, Principal cigar shapes and sizes (trade table)',
  VITOLA3: 'Wikipedia contributors, Factory name (vitola de galera)',
  FILTERPAT: 'US Patent 11,737,491 B2, Filtered smoking article (size definitions)',
  CALABASH: 'pipe.fr, Calabash pipe product record (size and weight)',
  MATCHBOX: 'Wikipedia contributors, Matchbox (common box size)',
  ROSENBERRY2018: 'Rosenberry, Z. R. et al. (2018), Large cigars: smoking topography and toxicant exposure',
});

function prop(K, parent, prefix, opts) {
  return seat(K.anchor(parent, uid(prefix, opts.name)), opts);
}
const pick = (family, variant) => {
  const row = SMOKING_VARIANTS[`smoking.${variant}`];
  if (!row || row.factory !== family) {
    const known = Object.values(SMOKING_VARIANTS).filter((r) => r.factory === family).map((r) => r.id.slice(8));
    throw new RangeError(`${family}: unknown variant "${variant}" (expected ${known.join(', ')})`);
  }
  return row;
};

// ── Coals and flames ─────────────────────────────────────────────────────────

// Luminous exitance of a black body at the draw temperature, lm/m^2 (Planck radiation weighted
// by the photopic curve), times an assumed emissivity of 0.9.
const COAL_EXITANCE = 230;
const WIEN = 23200; // K, second radiation constant over 620 nm
const COAL_LOW = kelvinToLinear(1050);
const COAL_HIGH = kelvinToLinear(1230);

/** Flux of a coal at `kelvin` relative to one at the draw temperature. */
export const coalLevel = (kelvin) => Math.exp(-WIEN * (1 / kelvin - 1 / BURN_MODEL.drawKelvin));

const coalMaterial = (K) => K.mat('#2A120B', 0.9, 0, { emissive: '#FF5A1E', emissiveIntensity: 0, unique: true });

// Shows a coal at `glow` 0..1; hue runs from deep red to orange as it heats.
function paintCoal(material, glow) {
  const w = clamp01(glow);
  material.emissive.setRGB(
    COAL_LOW[0] + (COAL_HIGH[0] - COAL_LOW[0]) * w,
    COAL_LOW[1] + (COAL_HIGH[1] - COAL_LOW[1]) * w,
    COAL_LOW[2] + (COAL_HIGH[2] - COAL_LOW[2]) * w,
  );
  material.emissiveIntensity = glow > 0 ? 0.2 + 1.5 * w : 0;
}

const still = (o) => Object.assign(o.userData, { nxNoCollide: true, nxNoShadow: true }) && o;

function tagCoal(prop, node, { area, size, draught = 0 }) {
  return tagEmitter(prop, {
    source: 'ember', anchor: node, lumens: COAL_EXITANCE * area, size: [size, size],
    flicker: { diameter: Math.max(0.006, size), draught }, state: { on: true, level: 0 },
    look: { color: '#FF7A3A', intensity: 0.05, distance: 0.45 },
  });
}

/**
 * Teardrop flame on `node`, `height` metres tall at level 1. `set(level)` scales it and the light;
 * the emitter's `drive` adds flicker. A small flame is tagged as a candle flame, the closest
 * entry of the source library.
 */
function buildFlame(K, owner, node, name, { height, radius, lumens, years, draught }) {
  const material = K.mat('#F3B667', 0.6, 0, { emissive: '#FFB45A', emissiveIntensity: 1.7, unique: true });
  const core = K.mat('#FFE2A8', 0.6, 0, { emissive: '#FFE3AE', emissiveIntensity: 2.2, unique: true });
  const shape = (r, h) => [[0, -0.12 * h], [0.55 * r, -0.05 * h], [0.95 * r, 0.1 * h], [r, 0.22 * h], [0.86 * r, 0.42 * h], [0.5 * r, 0.7 * h], [0.18 * r, 0.9 * h], [0, h]];
  still(K.lathe(node, material, shape(radius, height), 0, 0, 0, 18)).name = `${name}.flame`;
  still(K.lathe(node, core, shape(radius * 0.52, height * 0.5), 0, 0, 0, 14)).name = `${name}.flameCore`;
  node.userData.nxDynamic = true;
  let amount = 0, height1 = 1, width1 = 1;
  const place = () => {
    const u = Math.max(1e-2, amount);
    node.visible = amount > 0.01;
    node.scale.set(width1 * Math.sqrt(u), height1 * u, width1 * Math.sqrt(u));
  };
  const state = createEmitterState((level) => { amount = level; place(); }, 0);
  const emitter = tagEmitter(owner, {
    id: `${name}.flame`, source: 'beeswax_candle', anchor: node, lumens, years, size: [radius * 2, height], state,
    flicker: { diameter: radius * 2, draught }, look: { color: '#FFB063', intensity: 0.42, distance: 1.5 },
    drive(flick, level, glow) {
      amount = level;
      height1 = flick.height; width1 = flick.width;
      place();
      node.rotation.x = flick.leanX; node.rotation.z = flick.leanZ;
      if (glow) { paintGlow(material, glow, flick.gain * level, 0.2); paintGlow(core, glow, flick.gain * level, 0.7); }
    },
  });
  place();
  return { emitter, set: (level) => { state.level = level > 2 ? 2 : level < 0 ? 0 : level; } };
}

// ── Cigars, cigarettes and holders ───────────────────────────────────────────

/**
 * Burning end shared by all rods, on `axis` whose +Y runs from the mouth to the coal: a barrel
 * that shortens, a charred line, the coal, and an ash column that stands on it.
 */
function buildBurningRod(K, g, axis, name, { material, r, from, length, ashMax, filler }) {
  const barrel = K.anchor(axis, `${name}.barrelNode`, 0, from, 0);
  K.lathe(barrel, material, [[0, 0], [r, 0], [r, length], [0, length]], 0, 0, 0, 32).name = `${name}.barrel`;
  barrel.userData.nxDynamic = true;
  const line = K.dynamic(axis, `${name}.burnLine`, 0, from + length, 0);
  still(K.lathe(line, filler, [[0, -0.0004], [r * 0.9, -0.0004], [r * 0.84, 0.0005], [0, 0.0003]], 0, 0, 0, 28)).name = `${name}.foot`;
  const char = still(K.lathe(line, K.mat('#15100D', 0.95, 0), [[r * 0.8, -0.0022], [r * 1.006, -0.0022], [r * 0.985, 0], [r * 0.8, 0], [r * 0.8, -0.0022]], 0, 0, 0, 28));
  char.name = `${name}.char`;
  const glow = coalMaterial(K);
  const coal = still(K.lathe(line, glow, [[0, -0.3 * r], [0.95 * r, -0.3 * r], [0.96 * r, 0.02 * r], [0.84 * r, 0.24 * r], [0.5 * r, 0.44 * r], [0, 0.52 * r]], 0, 0, 0, 28));
  coal.name = `${name}.coal`;
  const pale = K.mat('#A39D92', 0.98, 0, { emissive: '#FF5A1E', emissiveIntensity: 0, unique: true });
  const ash = K.dynamic(line, `${name}.ash`, 0, 0.0011, 0);
  still(K.lathe(ash, pale, [[0, 0], [0.93 * r, 0], [0.955 * r, 0.09], [0.93 * r, 0.2], [0.95 * r, 0.31], [0.915 * r, 0.44], [0.94 * r, 0.57], [0.9 * r, 0.7], [0.92 * r, 0.82], [0.8 * r, 0.93], [0.5 * r, 0.99], [0, 1]], 0, 0, 0, 26)).name = `${name}.ashColumn`;
  const tip = K.anchor(line, `${name}.ember`, 0, 0.3 * r, 0);
  const emitter = tagCoal(g, tip, { area: PI * r * r * 1.3, size: 2 * r });

  function setBurn(state) {
    const left = Math.max(0.004, length - state.burned) - 0.004 * state.stub;
    barrel.scale.y = left / length;
    line.position.y = from + left;
    const started = state.lit > 0.002 || state.burned > 0;
    line.children[0].visible = !started;
    char.visible = started;
    coal.visible = started;
    ash.visible = state.ash > 0.0003;
    ash.scale.y = Math.max(1e-3, state.ash);
    paintCoal(glow, state.glow);
    pale.emissiveIntensity = 0.12 * state.glow * state.glow;
    emitter.state.level = state.glow > 0 ? coalLevel(state.kelvin) * Math.min(1, state.glow / BURN_MODEL.restGlow) : 0;
    tip.position.y = state.ash > 0.0003 ? 0.0011 + state.ash : 0.3 * r;
    line.updateMatrix();
  }
  setBurn({ lit: 0, burned: 0, ash: 0, glow: 0, kelvin: BURN_MODEL.smoulderKelvin, stub: 0 });
  return { setBurn, line, tip, ashMax, foot: from + length };
}

function rodAxis(K, g, name, half) {
  const axis = K.anchor(g, `${name}.axis`, -half, 0, 0);
  axis.rotation.z = -PI / 2;
  return axis;
}

// `at` is measured from the mouth end along the rod.
function rodFrames(K, g, name, { half, at, r, bite = 0, mouthR = r, pose, rod, rate, burnable, gripR = r, length = 0.05 }) {
  const grip = gripAnchor(K, g, `${name}.grip`, at - half, 0, 0, pose);
  const mouth = K.anchor(g, `${name}.mouth`, bite - half, 0, 0);
  tagAnchors(g, {
    grips: { node: grip, y: [-1, 0, 0], z: [0, -1, 0], radius: gripR, length, hands: 1, role: 'operate', handPose: pose },
    mouthpiece: { node: mouth, y: UP, z: [-1, 0, 0], radius: mouthR },
    ember: { node: rod.line, y: [1, 0, 0], z: [0, 1, 0], radius: r, burnable, rate },
    ash: { node: rod.line, y: [1, 0, 0], z: [0, 1, 0], maxLength: rod.ashMax, radius: 0.95 * r },
  });
  return { grip, mouth, ember: rod.tip };
}

const WRAPPERS = Object.freeze({ claro: '#8A6240', colorado: '#6E4428', maduro: '#452A1C' });

/**
 * Cigar in one of the `smoking.cigar_*` formats. `setCut(true)` takes the cap off; the
 * mouthpiece frame sits on the cut. Wrapper shades: claro, colorado, maduro.
 */
export function createCigar(K, parent, opts = {}) {
  const { variant = 'cigar_corona', wrapper = 'colorado' } = opts;
  const row = pick('createCigar', variant);
  if (!WRAPPERS[wrapper]) throw new RangeError(`createCigar: unknown wrapper "${wrapper}" (expected ${Object.keys(WRAPPERS).join(', ')})`);
  const g = prop(K, parent, 'Cigar', opts), name = g.name;
  const L = row.dims.w, r = row.dims.d / 2, half = L / 2, { taper = 0, pigtail = false } = row.build;
  const leaf = K.mat(WRAPPERS[wrapper], 0.74, 0.01), filler = K.mat('#3A2417', 0.95, 0);
  const axis = rodAxis(K, g, name, half);
  const cut = taper ? 0.006 : 0.0028, bandAt = taper ? taper - 0.012 : 0.02, bandW = Math.min(0.0145, r * 1.5), start = bandAt + bandW + 0.002;
  const at = (y) => (taper && y < taper ? r * (0.36 + 0.64 * Math.sin((PI / 2) * (y / taper)) ** 0.9) : r);
  const cutR = taper ? at(cut) : r * 0.9;
  const cap = K.dynamic(axis, `${name}.cap`);
  K.lathe(cap, leaf, taper
    ? [[0, 0], [cutR * 0.55, 0.0008], [cutR * 0.85, 0.0026], [cutR, cut], [0, cut]]
    : [[0, pigtail ? -0.0045 : 0], [pigtail ? 0.0016 : r * 0.3, pigtail ? -0.004 : 0.0001], [pigtail ? 0.0013 : r * 0.42, pigtail ? 0.0002 : 0.0003], [r * 0.6, 0.0008], [cutR, cut], [0, cut]], 0, 0, 0, 32).name = `${name}.capLeaf`;
  const head = taper
    ? Array.from({ length: 12 }, (_, i) => { const y = cut + ((taper - cut) * i) / 11; return [at(y), y]; })
    : [[cutR, cut], [r * 0.975, cut + 0.0022], [r, cut + 0.005]];
  K.lathe(axis, leaf, [[0, cut], ...head, [r, start], [0, start]], 0, 0, 0, 32).name = `${name}.head`;
  const open = still(K.lathe(axis, filler, [[0, cut - 0.0003], [cutR * 0.88, cut - 0.0003], [cutR * 0.88, cut + 0.001], [0, cut + 0.001]], 0, 0, 0, 24));
  open.name = `${name}.cutFace`;
  const paper = K.m.bookOxblood, gilt = K.m.gold;
  const hoop = (y, w, e, material, part) => {
    K.lathe(axis, material, [[at(y) - 0.0006, y], [at(y) + e, y], [at(y + w) + e, y + w], [at(y + w) - 0.0006, y + w], [at(y) - 0.0006, y]], 0, 0, 0, 32).name = `${name}.${part}`;
  };
  hoop(bandAt, bandW, 0.0004, paper, 'band');
  hoop(bandAt + 0.0006, 0.0014, 0.0007, gilt, 'bandEdge');
  hoop(bandAt + bandW - 0.002, 0.0014, 0.0007, gilt, 'bandEdge');
  const rod = buildBurningRod(K, g, axis, name, { material: leaf, r, from: start, length: L - start, ashMax: ASH_LIMITS.cigar, filler });
  const hold = Math.max(start + 0.012, 0.046);
  const burnable = L - Math.max(hold + 0.02, 0.4 * L);
  const rate = row.build.minutes ? burnable / (row.build.minutes * 60) : 2.4e-3 / 60;
  const frames = rodFrames(K, g, name, { half, at: hold, r, bite: cut, mouthR: cutR, pose: 'cigar_hold', rod, rate, burnable });
  const setCut = (done) => { cap.visible = !done; };
  setCut(Boolean(opts.cut));
  tagProp(g, { id: name, bottomY: -r, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setBurn: rod.setBurn, setCut }, { ...frames, cap }, {
    kind: 'cigar', length: L, radius: r, hold, burnable, rate, ashMax: rod.ashMax,
  });
}

/** Cigarette, filtered king size or plain. */
export function createCigarette(K, parent, opts = {}) {
  const row = pick('createCigarette', opts.variant ?? 'cigarette_filter');
  const g = prop(K, parent, 'Cigarette', opts), name = g.name;
  const L = row.dims.w, r = row.dims.d / 2, half = L / 2, { tip } = row.build;
  const paper = K.mat('#D8D0BF', 0.86, 0), filler = K.mat('#6A4A2C', 0.95, 0);
  const axis = rodAxis(K, g, name, half);
  const from = tip || 0.012;
  K.lathe(axis, tip ? K.mat('#B07F4C', 0.82, 0) : paper, [[0, 0], [r * 0.96, 0], [r, 0.0005], [r, from], [0, from]], 0, 0, 0, 24).name = `${name}.mouthEnd`;
  const rod = buildBurningRod(K, g, axis, name, { material: paper, r, from, length: L - from, ashMax: ASH_LIMITS.cigarette, filler });
  const burnable = L - from - 0.012, rate = burnable / row.build.seconds;
  const frames = rodFrames(K, g, name, { half, at: 0.03, r, pose: 'cigar_hold', rod, rate, burnable, length: 0.03 });
  tagProp(g, { id: name, bottomY: -r, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setBurn: rod.setBurn }, frames, { kind: 'cigarette', length: L, radius: r, hold: 0.03, burnable, rate, ashMax: rod.ashMax });
}

/** Evening cigarette holder with a cigarette in it: turned resin, or slim metal. */
export function createCigaretteHolder(K, parent, opts = {}) {
  const row = pick('createCigaretteHolder', opts.variant ?? 'holder_resin');
  const g = prop(K, parent, 'CigaretteHolder', opts), name = g.name;
  const { holder, metal } = row.build, stick = row.dims.w - holder, L = row.dims.w, half = L / 2, r = 0.0039;
  const body = metal ? K.m.stainless : K.m.ink2, trim = metal ? K.m.steel : K.m.gold;
  const axis = rodAxis(K, g, name, half);
  K.lathe(axis, body, [[0, 0], [0.0036, 0], [0.0046, 0.0014], [0.0042, 0.005], [0.0028, 0.012], [0.0029, holder * 0.6], [0.0036, holder * 0.84], [0.0056, holder - 0.016], [0.0058, holder - 0.001], [0.0052, holder], [0, holder]], 0, 0, 0, 26).name = `${name}.tube`;
  K.lathe(axis, trim, [[0.004, holder - 0.0165], [0.0062, holder - 0.0165], [0.0062, holder - 0.0135], [0.004, holder - 0.0135], [0.004, holder - 0.0165]], 0, 0, 0, 26).name = `${name}.collar`;
  const rod = buildBurningRod(K, g, axis, name, { material: K.mat('#D8D0BF', 0.86, 0), r, from: holder, length: stick, ashMax: ASH_LIMITS.cigarette, filler: K.mat('#6A4A2C', 0.95, 0) });
  const burnable = stick - 0.008, rate = burnable / 252, hold = holder * 0.42;
  const frames = rodFrames(K, g, name, { half, at: hold, r, mouthR: 0.0036, gripR: 0.0032, pose: 'cigar_hold', rod, rate, burnable, length: 0.04 });
  tagProp(g, { id: name, bottomY: -0.0062, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setBurn: rod.setBurn }, frames, { kind: 'cigarette', length: L, radius: 0.0032, hold, burnable, rate, ashMax: rod.ashMax });
}

// ── Pipes ────────────────────────────────────────────────────────────────────

// Hollow bowl of revolution: outer wall from the base up, over the rim and down the chamber.
function bowlProfile(outer, chamber, rim, depth) {
  const top = outer[outer.length - 1][1];
  return [[0, outer[0][1]], ...outer, [rim, top + 0.0004], [chamber, top - 0.0012], [chamber, top - depth * 0.7], [chamber * 0.6, top - depth * 0.95], [0, top - depth]];
}

const PIPE_FORMS = {
  billiard(K, g, name) {
    const wood = K.mat('#5B2E1C', 0.34, 0.02), ebonite = K.m.ink2;
    K.lathe(g, wood, bowlProfile([[0.0115, 0.001], [0.0168, 0.007], [0.0188, 0.017], [0.0192, 0.03], [0.0183, 0.042], [0.0172, 0.047]], 0.0096, 0.0155, 0.036), 0, 0, 0, 36).name = `${name}.bowl`;
    sweepTube(K, g, wood, { points: [[-0.012, 0.0135, 0], [-0.03, 0.0145, 0], [-0.062, 0.0175, 0]], radii: [[0, 0.0098], [0.4, 0.0076], [1, 0.0074]], sides: 22 }).name = `${name}.shank`;
    K.lathe(g, K.m.silver, [[0.004, 0], [0.0079, 0], [0.0079, 0.003], [0.004, 0.003], [0.004, 0]], -0.0605, 0.0175, 0, 24).rotation.z = PI / 2 - 0.09;
    sweepTube(K, g, ebonite, { points: [[-0.0625, 0.0176, 0], [-0.09, 0.0205, 0], [-0.1235, 0.0238, 0]], radii: [[0, 0.0072], [0.55, [0.0044, 0.0062]], [0.93, [0.0026, 0.0076]], [0.97, [0.0033, 0.0079]], [1, [0.0028, 0.0077]]], caps: [0, 0.6], sides: 22, segments: 26 }).name = `${name}.stem`;
    return { top: 0.047, chamber: 0.0096, depth: 0.036, mouth: [-0.1256, 0.024, 0], draw: [-1, 0.1, 0], biteR: 0.0033, bowlR: 0.0192, gripY: 0.026, stemAt: [-0.088, 0.0203, 0], stemR: 0.0052 };
  },
  bent(K, g, name) {
    const wood = K.mat('#4A2417', 0.32, 0.02), ebonite = K.m.ink2;
    K.lathe(g, wood, bowlProfile([[0.013, 0.001], [0.0185, 0.008], [0.0208, 0.02], [0.0205, 0.034], [0.0188, 0.047], [0.0178, 0.052]], 0.0102, 0.0162, 0.039), 0, 0, 0, 36).name = `${name}.bowl`;
    sweepTube(K, g, wood, { points: [[-0.012, 0.014, 0], [-0.03, 0.0145, 0], [-0.045, 0.021, 0], [-0.056, 0.033, 0]], radii: [[0, 0.0112], [0.35, 0.0086], [1, 0.0082]], sides: 22 }).name = `${name}.shank`;
    sweepTube(K, g, ebonite, { points: [[-0.0562, 0.0332, 0], [-0.0665, 0.0485, 0], [-0.081, 0.0605, 0], [-0.1, 0.066, 0], [-0.1155, 0.0668, 0]], radii: [[0, 0.0079], [0.5, [0.005, 0.0062]], [0.93, [0.0027, 0.0076]], [0.97, [0.0034, 0.0079]], [1, [0.0029, 0.0077]]], caps: [0, 0.6], sides: 22, segments: 34 }).name = `${name}.stem`;
    return { top: 0.052, chamber: 0.0102, depth: 0.039, mouth: [-0.1176, 0.0668, 0], draw: [-1, 0.03, 0], biteR: 0.0033, bowlR: 0.0208, gripY: 0.027, stemAt: [-0.078, 0.0585, 0], stemR: 0.0056 };
  },
  calabash(K, g, name) {
    const gourd = K.mat('#A8672F', 0.38, 0.01), white = K.mat('#CFC6B2', 0.42, 0), ebonite = K.m.ink2;
    // The gourd: one swelling curve from the mouth joint to the cup.
    sweepTube(K, g, gourd, {
      points: [[-0.058, 0.047, 0], [-0.043, 0.026, 0], [-0.022, 0.0165, 0], [-0.004, 0.024, 0], [0.004, 0.044, 0], [0.004, 0.066, 0]],
      radii: [[0, 0.0078], [0.3, 0.0112], [0.6, 0.0158], [0.85, 0.022], [1, 0.0252]], caps: [0, 0], sides: 30, segments: 40,
    }).name = `${name}.gourd`;
    K.lathe(g, white, bowlProfile([[0.022, 0.0655], [0.0282, 0.067], [0.0296, 0.0715], [0.0292, 0.0785], [0.0255, 0.0845], [0.0205, 0.0868]], 0.01, 0.0175, 0.03), 0.004, 0, 0, 36).name = `${name}.cup`;
    sweepTube(K, g, ebonite, { points: [[-0.0572, 0.0458, 0], [-0.0655, 0.0615, 0], [-0.0795, 0.0735, 0], [-0.0985, 0.0785, 0], [-0.1165, 0.0788, 0]], radii: [[0, 0.0075], [0.5, [0.005, 0.0062]], [0.93, [0.0027, 0.0076]], [0.97, [0.0034, 0.0079]], [1, [0.0029, 0.0077]]], caps: [0, 0.6], sides: 22, segments: 34 }).name = `${name}.stem`;
    return { top: 0.0868, chamber: 0.01, depth: 0.03, axisX: 0.004, mouth: [-0.1186, 0.0788, 0], draw: [-1, 0.02, 0], biteR: 0.0033, bowlR: 0.021, gripY: 0.045, stemAt: [-0.075, 0.0705, 0], stemR: 0.0056 };
  },
  meerschaum(K, g, name) {
    const white = K.mat('#D3C6A8', 0.4, 0), amber = K.mat('#B4662A', 0.16, 0.02), tan = K.mat('#B98D56', 0.36, 0);
    K.lathe(g, white, bowlProfile([[0.0105, 0.001], [0.0158, 0.008], [0.0188, 0.022], [0.0176, 0.045], [0.02, 0.063], [0.0268, 0.072], [0.0268, 0.0765], [0.0226, 0.0798]], 0.0124, 0.0172, 0.066), 0, 0, 0, 40).name = `${name}.bowl`;
    // Carved calyx: twelve leaves lapping up the bowl.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * 2 * PI + 0.13, leaf = K.anchor(g, `${name}.leafNode`);
      leaf.rotation.y = a;
      sweepTube(K, leaf, i % 2 ? white : tan, { points: [[0.0125, 0.004, 0], [0.0173, 0.014, 0], [0.0187, 0.026, 0], [0.0186, i % 2 ? 0.044 : 0.036, 0]], radii: [[0, [0.0016, 0.0034]], [0.5, [0.0022, 0.005]], [1, [0.0006, 0.0008]]], caps: [0.4, 0.4], sides: 10, segments: 12 }).name = `${name}.leaf`;
    }
    sweepTube(K, g, tan, { points: [[-0.012, 0.015, 0], [-0.034, 0.014, 0], [-0.056, 0.0195, 0], [-0.073, 0.031, 0]], radii: [[0, 0.0118], [0.4, 0.0092], [1, 0.0084]], sides: 22 }).name = `${name}.shank`;
    K.ring(g, K.m.silver, -0.0725, 0.0306, 0, 0.0076, 0.0016, 24, 8).rotation.set(0, PI / 2, 0.6, 'ZYX');
    sweepTube(K, g, amber, { points: [[-0.0735, 0.0314, 0], [-0.0885, 0.044, 0], [-0.109, 0.0535, 0], [-0.13, 0.057, 0], [-0.1505, 0.0572, 0]], radii: [[0, 0.0078], [0.5, [0.0054, 0.0064]], [0.93, [0.003, 0.0074]], [0.97, [0.0036, 0.0077]], [1, [0.003, 0.0075]]], caps: [0, 0.6], sides: 22, segments: 34 }).name = `${name}.stem`;
    return { top: 0.0798, chamber: 0.0124, depth: 0.066, mouth: [-0.1528, 0.0572, 0], draw: [-1, 0.01, 0], biteR: 0.0035, bowlR: 0.0195, gripY: 0.034, stemAt: [-0.098, 0.049, 0], stemR: 0.0058 };
  },
  // White clay: a small forward-leaning bowl on a spur, stem and bowl of one piece.
  clay(K, g, name, row) {
    const clay = K.mat('#CDC5B4', 0.88, 0), L = row.dims.w, long = L > 0.3, tilt = long ? 0.2 : 0.26, H = row.dims.h;
    const bowlR = long ? 0.0118 : 0.0099, lean = K.anchor(g, `${name}.lean`, 0, 0.0085, 0);
    lean.rotation.z = -tilt;
    const h = H - 0.0085 - 0.001;
    K.lathe(lean, clay, bowlProfile([[0.004, -0.004], [0.0082, 0.003], [bowlR, h * 0.45], [bowlR * 0.99, h * 0.7], [bowlR * 0.86, h]], bowlR * 0.72, bowlR * 0.78, h * 0.84), 0, 0, 0, 30).name = `${name}.bowl`;
    K.lathe(g, clay, [[0, 0], [0.0032, 0], [0.0036, 0.0015], [0.003, 0.0085], [0, 0.0085]], 0.001, 0, 0, 16).name = `${name}.spur`;
    const x1 = bowlR + Math.sin(tilt) * h - L, sag = long ? 0.012 : 0.001;
    const y1 = long ? 0.026 : 0.0125;
    sweepTube(K, g, clay, { points: [[0.002, 0.0072, 0], [-0.02, 0.009, 0], [x1 * 0.5, 0.0095 + (y1 - 0.0095) * 0.38 - sag * 0.2, 0], [x1, y1, 0]], radii: [[0, 0.0055], [0.1, 0.0048], [0.5, long ? 0.0042 : 0.0036], [1, long ? 0.0031 : 0.0027]], caps: [0.5, 0.8], sides: 18, segments: long ? 48 : 28 }).name = `${name}.stem`;
    const slope = (y1 - 0.0095) * 1.24 / (x1 * 0.5), n = Math.hypot(1, slope), top = Math.cos(tilt) * h + 0.0085;
    return {
      lean, top: h, frameTop: top, chamber: bowlR * 0.72, depth: h * 0.84, mouth: [x1 - 0.0024, y1, 0], draw: [-1 / n, -slope / n, 0], biteR: long ? 0.0031 : 0.0027, bowlR: 0.0046,
      stemOnly: true, stemAt: [long ? -0.075 : -0.055, 0.0095, 0], stemR: long ? 0.005 : 0.0046,
    };
  },
  kiseru(K, g, name) {
    const metal = K.m.bronzeDark, bamboo = K.m.bamboo;
    K.lathe(g, metal, bowlProfile([[0.0028, 0.006], [0.0062, 0.0105], [0.0072, 0.0165], [0.0074, 0.0185]], 0.005, 0.0062, 0.0085), 0, 0, 0, 26).name = `${name}.bowl`;
    sweepTube(K, g, metal, { points: [[0, 0.008, 0], [-0.006, 0.0032, 0], [-0.02, 0.0036, 0], [-0.052, 0.0045, 0]], radii: [[0, 0.0026], [0.3, 0.0032], [0.9, 0.0045], [1, 0.0046]], caps: [0.5, 0], sides: 18, segments: 26 }).name = `${name}.neck`;
    sweepTube(K, g, bamboo, { points: [[-0.05, 0.0045, 0], [-0.142, 0.0045, 0]], radii: [[0, 0.0041], [1, 0.0041]], sides: 18, segments: 8 }).name = `${name}.stem`;
    sweepTube(K, g, metal, { points: [[-0.14, 0.0045, 0], [-0.1955, 0.0045, 0]], radii: [[0, 0.0046], [0.2, 0.0044], [0.85, 0.0026], [1, 0.0033]], caps: [0, 0.8], sides: 18, segments: 18 }).name = `${name}.mouthEnd`;
    return { top: 0.0185, chamber: 0.005, depth: 0.0085, mouth: [-0.198, 0.0045, 0], draw: [-1, 0, 0], biteR: 0.0033, bowlR: 0.0041, stemOnly: true, stemAt: [-0.082, 0.0045, 0], stemR: 0.0041 };
  },
};

/**
 * Tobacco pipe. `setBurn(state)` lowers the glowing surface in the chamber; `setFill(0..1)` sets
 * how full an unlit bowl is. Frames: a bowl grip, a stem grip, the bit, the coal and the bowl as
 * a vessel. Clay pipes and the kiseru are held by the stem, since their bowls run hot.
 */
export function createPipe(K, parent, opts = {}) {
  const row = pick('createPipe', opts.variant ?? 'pipe_billiard');
  const g = prop(K, parent, 'Pipe', opts), name = g.name;
  const f = PIPE_FORMS[row.build.form](K, g, name, row);
  const bowl = K.anchor(f.lean || g, `${name}.bowlAxis`, f.axisX || 0, 0, 0);
  const plug = K.dynamic(bowl, `${name}.plug`, 0, f.top - f.depth, 0);
  const leaf = K.mat('#3E2616', 0.97, 0), glow = coalMaterial(K), grey = K.mat('#8F8980', 0.98, 0);
  const R = f.chamber * 0.985;
  still(K.lathe(plug, leaf, [[0, -0.0016], [R * 0.9, -0.0016], [R, -0.0004], [R * 0.7, 0.0003], [0, 0.0007]], 0, 0, 0, 24)).name = `${name}.tobacco`;
  const coal = still(K.lathe(plug, glow, [[0, -0.0004], [R * 0.93, -0.0003], [R * 0.86, 0.0006], [R * 0.4, 0.0012], [0, 0.0013]], 0, 0, 0, 24));
  coal.name = `${name}.coal`;
  const ash = still(K.lathe(plug, grey, [[R * 0.55, 0.0003], [R * 0.93, 0.0001], [R * 0.95, 0.0009], [R * 0.7, 0.0014], [R * 0.55, 0.0012], [R * 0.55, 0.0003]], 0, 0, 0, 24));
  ash.name = `${name}.ash`;
  const tip = K.anchor(plug, `${name}.ember`, 0, 0.0014, 0);
  const emitter = tagCoal(g, tip, { area: PI * R * R * 0.6, size: 2 * R });
  const full = f.depth * 0.86, burnable = full * 0.88, rate = burnable / (row.build.minutes * 60);
  let fill = 1;
  function setBurn(state) {
    const level = fill * full - state.burned;
    plug.position.y = f.top - f.depth + Math.max(0.0018, level);
    const started = state.lit > 0.002 || state.burned > 0;
    coal.visible = started;
    ash.visible = state.burned > 0.0006;
    paintCoal(glow, state.glow);
    emitter.state.level = state.glow > 0 ? coalLevel(state.kelvin) * Math.min(1, state.glow / BURN_MODEL.restGlow) : 0;
    plug.updateMatrix();
  }
  const cold = { lit: 0, burned: 0, ash: 0, glow: 0, kelvin: BURN_MODEL.smoulderKelvin, stub: 0 };
  function setFill(v) {
    fill = clamp01(v);
    plug.visible = fill > 0.01;
    setBurn(cold);
  }
  setFill(opts.fill ?? 1);

  const draw = f.draw, up = [draw[1], -draw[0], 0], unit = (v) => { const n = Math.hypot(...v); return v.map((a) => a / n); };
  const mouth = K.anchor(g, `${name}.mouth`, ...f.mouth);
  const stemGrip = gripAnchor(K, g, `${name}.stemGrip`, ...f.stemAt, 'tripod');
  const frames = [{ name: 'stem', node: stemGrip, y: [-1, 0, 0], z: [0, -1, 0], radius: f.stemR, length: 0.04, hands: 1, role: 'steady', handPose: 'tripod' }];
  let bowlGrip = stemGrip;
  if (!f.stemOnly) {
    bowlGrip = gripAnchor(K, g, `${name}.grip`, f.axisX ? f.axisX * 0.4 : 0, f.gripY, 0, 'pipe_hold');
    frames.unshift({ name: 'bowl', node: bowlGrip, y: UP, z: [1, 0, 0], radius: f.bowlR, length: 0.04, hands: 1, role: 'support', handPose: 'pipe_hold' });
  }
  const rim = K.anchor(bowl, `${name}.rim`, 0, f.top, 0);
  tagAnchors(g, {
    grips: frames,
    mouthpiece: { node: mouth, y: unit(up), z: unit(draw), radius: f.biteR },
    ember: { node: plug, y: [0, 0, 1], z: UP, radius: R, burnable, rate },
    vessel: { node: rim, y: UP, z: [1, 0, 0], radius: f.chamber, depth: f.depth, capacity: PI * f.chamber * f.chamber * f.depth * 0.9 },
  });
  tagProp(g, { id: name, held: opts.held ?? true, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setBurn, setFill }, { grip: bowlGrip, stemGrip, mouth, ember: tip, rim }, {
    kind: 'pipe', form: row.build.form, length: row.dims.w, bowlRadius: f.bowlR, stemRadius: f.stemR, stemOnly: Boolean(f.stemOnly),
    burnable, rate, ashMax: 0, mouth: f.mouth.slice(), draw: unit(draw),
  });
}

// ── Ashtrays ─────────────────────────────────────────────────────────────────

const TRAY_FORMS = {
  salver(K, g, name) {
    K.lathe(g, K.m.bronzeDark, [[0, 0], [0.036, 0], [0.039, 0.003], [0.03, 0.006], [0.044, 0.012], [0.066, 0.02], [0.07, 0.0235], [0.0675, 0.0255], [0.06, 0.0235], [0.04, 0.0125], [0, 0.0105]], 0, 0, 0, 44).name = `${name}.dish`;
    return { rim: 0.0645, floor: 0.0105, inner: 0.036, y: 0.0246 };
  },
  ball_and_cone(K, g, name) {
    const metal = K.m.stainless;
    K.lathe(g, metal, [[0, 0], [0.027, 0], [0.029, 0.0035], [0.022, 0.0065], [0.012, 0.009], [0, 0.0095]], 0, 0, 0, 36).name = `${name}.foot`;
    K.lathe(g, metal, [[0, 0.007], [0.012, 0.0095], [0.031, 0.02], [0.0455, 0.038], [0.0495, 0.0545], [0.047, 0.056], [0.0455, 0.0545], [0.042, 0.0395], [0.0285, 0.0235], [0.01, 0.0135], [0, 0.013]], 0, 0, 0, 44).name = `${name}.bowl`;
    K.lathe(g, metal, [[0.0225, 0.0535], [0.047, 0.0535], [0.0485, 0.0565], [0.047, 0.059], [0.0225, 0.059], [0.0225, 0.0535]], 0, 0, 0, 44).name = `${name}.lid`;
    K.rod(g, metal, [-0.0465, 0.0605, -0.012], [0.0465, 0.0605, -0.012], 0.0022, 12).name = `${name}.rest`;
    return { rim: 0.038, floor: 0.0145, inner: 0.02, y: 0.0592 };
  },
  glass(K, g, name) {
    const glass = K.mat('#6D7F78', 0.12, 0.12, { transparent: true, opacity: 0.62, depthWrite: true });
    K.lathe(g, glass, [[0, 0], [0.052, 0], [0.0575, 0.004], [0.0605, 0.03], [0.0595, 0.055], [0.056, 0.06], [0.05, 0.058], [0.0425, 0.03], [0.036, 0.0215], [0, 0.0195]], 0, 0, 0, 48).name = `${name}.block`;
    return { rim: 0.054, floor: 0.0195, inner: 0.032, y: 0.0592 };
  },
  rail(K, g, name) {
    const metal = K.m.chrome;
    K.lathe(g, metal, [[0, 0], [0.037, 0], [0.0425, 0.004], [0.046, 0.016], [0.05, 0.022], [0.0485, 0.0235], [0.044, 0.0185], [0.0405, 0.0062], [0.036, 0.0022], [0, 0.0018]], 0, 0, 0, 40).name = `${name}.dish`;
    // Matchbox clip standing at one side.
    K.box(g, metal, 0.0515, 0.022, 0, 0.0016, 0.044, 0.038).name = `${name}.clip`;
    K.box(g, metal, 0.0745, 0.022, 0, 0.0016, 0.044, 0.038).name = `${name}.clip`;
    K.box(g, metal, 0.063, 0.0008, 0, 0.0246, 0.0016, 0.038).name = `${name}.clip`;
    return { rim: 0.0455, floor: 0.0022, inner: 0.034, y: 0.023 };
  },
};

/**
 * Ashtray with rests for lit articles. Each `rest` frame lies on the rim with +Z outward, the way
 * the mouth end points. `setAsh(0..1)` raises the ash bed.
 */
export function createSmokersAshtray(K, parent, opts = {}) {
  const row = pick('createSmokersAshtray', opts.variant ?? 'ashtray_salver');
  const g = prop(K, parent, 'SmokersAshtray', opts), name = g.name;
  const f = TRAY_FORMS[row.build.form](K, g, name);
  const metal = g.children[0].material;
  const angles = row.build.rests, rests = [];
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i], c = Math.cos(a), s = Math.sin(a), yaw = K.anchor(g, `${name}.notch${i}`);
    yaw.position.set(s * f.rim, 0, c * f.rim);
    yaw.rotation.y = a;
    let y = f.y;
    if (row.build.cradle) {
      // Two studs hold a cigar from rolling along the rim.
      for (const sx of [-1, 1]) K.egg(yaw, metal, sx * 0.0125, f.y + 0.001, 0, 0.0036, 0.0055, 0.006, 14).name = `${name}.stud`;
      y = f.y + 0.0006;
    }
    rests.push({ name: `notch.${i}`, node: yaw, at: [0, y, 0], y: UP, z: [0, 0, 1], kind: 'hand', width: 0.02, depth: 0.012 });
  }
  const bed = K.dynamic(g, `${name}.ashBed`, 0, f.floor - 0.0006, 0);
  still(K.lathe(bed, K.mat('#827C73', 0.98, 0), [[0, 0], [f.inner, 0], [f.inner * 0.9, 0.0016], [f.inner * 0.6, 0.0028], [f.inner * 0.25, 0.0044], [0, 0.0048]], 0, 0, 0, 26)).name = `${name}.ash`;
  function setAsh(v) {
    const u = clamp01(v);
    bed.visible = u > 0.01;
    bed.scale.set(0.45 + 0.55 * u, Math.max(0.05, u), 0.45 + 0.55 * u);
  }
  setAsh(opts.ash ?? 0);
  const tap = K.anchor(g, `${name}.tap`, 0, f.y, f.rim * 0.8);
  const crush = K.anchor(g, `${name}.crush`, 0, f.floor + 0.001, f.inner * 0.2);
  tagAnchors(g, { rest: rests });
  tagProp(g, { id: name, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setAsh }, { tap, crush, notch: rests[0].node }, { rimY: f.y, floorY: f.floor, rimRadius: f.rim, innerRadius: f.inner });
}

// ── Fire ─────────────────────────────────────────────────────────────────────

export const MATCH_LENGTH = 0.043;

/**
 * Wooden safety match along X, head at +X. `setMatch(state)` takes a state from `evalMatch`: the
 * flame walks back along the stick and leaves it charred. The object is lighter than the lightest
 * registered smoking article, so it carries its measured body without a variant row.
 */
export function createMatch(K, parent, opts = {}) {
  const g = prop(K, parent, 'Match', opts), name = g.name, L = MATCH_LENGTH, half = L / 2;
  const wood = K.mat('#C7A574', 0.86, 0), black = K.mat('#17120F', 0.96, 0);
  K.box(g, wood, 0, 0, 0, L, 0.0021, 0.0021).name = `${name}.stick`;
  const glow = K.mat('#6B2A20', 0.7, 0, { emissive: '#FF6A28', emissiveIntensity: 0, unique: true });
  const head = K.egg(g, glow, half, 0, 0, 0.0026, 0.0017, 0.0017, 14);
  head.name = `${name}.head`;
  const char = K.dynamic(g, `${name}.char`, half, 0, 0);
  still(K.box(char, black, -0.5, 0, 0, 1, 0.00225, 0.00225)).name = `${name}.charred`;
  const front = K.dynamic(g, `${name}.front`, half, 0.001, 0);
  const flame = K.dynamic(front, `${name}.flameNode`);
  const fire = buildFlame(K, g, flame, name, { height: 0.026, radius: 0.0046, lumens: 11, years: [1827, null], draught: 0.4 });
  const grip = gripAnchor(K, g, `${name}.grip`, -half + 0.008, 0, 0, 'pinch');
  function setMatch(s) {
    const burnt = Math.min(L * 0.72, s.burned);
    char.visible = burnt > 1e-4;
    char.scale.x = Math.max(1e-3, burnt);
    front.position.x = half - Math.max(0, burnt - 0.004);
    glow.emissiveIntensity = 1.6 * s.ember * (s.flame > 0.02 ? 0.4 : 1);
    if (s.burned > 0.0008) glow.color.setRGB(0.02, 0.014, 0.012); else glow.color.setRGB(0.147, 0.023, 0.014);
    fire.set(s.flame);
    front.updateMatrix();
  }
  setMatch({ flame: 0, burned: 0, ember: 0 });
  // The flame rises whatever way the stick points: hand it the prop's stage orientation.
  function setUpright(q) { front.quaternion.copy(q).invert(); }
  tagAnchors(g, {
    grips: { node: grip, y: [1, 0, 0], z: [0, -1, 0], radius: 0.0012, length: 0.014, hands: 1, role: 'operate', handPose: 'pinch' },
    ember: { node: front, at: [0, 0, 0], y: [0, 0, 1], z: UP, radius: 0.0015, burnable: L * 0.72, rate: 0.0016 },
  });
  const body = bodySpec(g, { body: { fallback: 'pine', material: { '': { material: 'pine' } } } });
  tagProp(g, { id: name, bottomY: -0.0011, held: opts.held ?? true, com: 'measured', mass: body.mass, body: body.body });
  return expose(g, { setMatch, setUpright }, { grip, head, flame }, { kind: 'match', length: L });
}

/** Card matchbox with a sliding tray; `setOpen(0..1)`. The striking strip runs along both sides. */
export function createMatchbox(K, parent, opts = {}) {
  const row = pick('createMatchbox', 'matchbox');
  const g = prop(K, parent, 'Matchbox', opts), name = g.name;
  const [w, h, d] = [0.05, 0.015, 0.035], card = K.m.bookSlate, tray = K.m.pages, t = 0.0007;
  K.boxOn(g, card, 0, 0, 0, w, t, d).name = `${name}.sleeve`;
  K.boxOn(g, card, 0, h - t, 0, w, t, d).name = `${name}.sleeve`;
  const strip = K.mat('#4A2B25', 0.98, 0);
  for (const s of [-1, 1]) K.boxOn(g, strip, 0, t, s * (d / 2 - t / 2), w, h - 2 * t, t).name = `${name}.striker`;
  K.box(g, K.m.pages, 0, h + 0.0001, 0, w * 0.62, 0.0003, d * 0.6).name = `${name}.label`;
  const slide = K.dynamic(g, `${name}.tray`);
  K.boxOn(slide, tray, 0, t + 0.0002, 0, w - 0.0006, t, d - 0.0022).name = `${name}.trayFloor`;
  for (const s of [-1, 1]) {
    K.boxOn(slide, tray, 0, 2 * t, s * (d / 2 - 0.0018), w - 0.0006, h - 4.4 * t, t).name = `${name}.traySide`;
    K.boxOn(slide, tray, s * (w / 2 - 0.0007), 2 * t, 0, t, h - 4.4 * t, d - 0.005).name = `${name}.trayEnd`;
  }
  for (let i = 0; i < 14; i++) {
    const z = ((i % 7) - 3) * 0.0041, y = 0.0032 + Math.floor(i / 7) * 0.0026;
    K.box(slide, K.m.oak, 0, y, z, 0.0425, 0.002, 0.002).name = `${name}.matches`;
    K.egg(slide, K.m.bookOxblood, 0.0205, y, z, 0.0023, 0.0015, 0.0015, 8).name = `${name}.heads`;
  }
  const setOpen = (v) => { slide.position.x = 0.032 * clamp01(v); };
  setOpen(opts.open ?? 0);
  const strike = K.anchor(g, `${name}.strike`, 0, h / 2, d / 2);
  const grip = gripAnchor(K, g, `${name}.grip`, 0, h / 2, 0, 'pinch');
  tagAnchors(g, {
    grips: { node: grip, y: [1, 0, 0], z: UP, radius: h / 2, length: w, hands: 1, role: 'steady', handPose: 'pinch' },
    slider: { at: [0, h / 2, 0], x: [1, 0, 0], y: UP, z: [0, 0, 1], min: 0, max: 0.032, mass: 0.002 },
  });
  tagProp(g, { id: name, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setOpen }, { grip, strike, tray: slide }, { width: w, height: h, depth: d });
}

/** Flint lighter: hinged pocket model with a chimney, or a cubic table model. */
export function createFlintLighter(K, parent, opts = {}) {
  const row = pick('createFlintLighter', opts.variant ?? 'lighter_pocket');
  const g = prop(K, parent, 'FlintLighter', opts), name = g.name, table = row.build.table;
  const { w, d, h } = row.dims, metal = table ? K.m.steel : K.m.brass, dark = K.m.castIron;
  const split = table ? h * 0.62 : h * 0.6;
  K.roundedBox(g, metal, 0, split / 2, 0, w, split, d, { radius: table ? 0.006 : 0.0022 }).name = `${name}.case`;
  const y0 = split, cw = table ? 0.016 : w * 0.46, cd = table ? 0.012 : d * 0.72, cx = table ? -0.004 : -w * 0.12;
  K.boxOn(g, K.m.stainless, cx, y0 - 0.001, 0, cw, h * 0.2, cd).name = `${name}.chimney`;
  for (let i = 0; i < 3; i++) K.cyl(g, dark, cx + (i - 1) * cw * 0.28, y0 + h * 0.1, 0, cw * 0.07, cd + 0.0006, 8).rotation.x = PI / 2;
  const wheel = K.dynamic(g, `${name}.wheel`, cx + cw * 0.5 + 0.0042, y0 + h * 0.105, 0);
  const rim = K.cyl(wheel, dark, 0, 0, 0, 0.0042, cd * 0.7, 18);
  rim.rotation.x = PI / 2;
  rim.name = `${name}.flintWheel`;
  const hinge = K.dynamic(g, `${name}.lid`, -w / 2, split, 0);
  const lidH = h - split;
  K.roundedBox(hinge, metal, w / 2, lidH / 2, 0, w, lidH, d, { radius: table ? 0.006 : 0.0022 }).name = `${name}.lidShell`;
  const spot = K.anchor(g, `${name}.jet`, cx, y0 + h * 0.2, 0), flame = K.dynamic(spot, `${name}.flameNode`);
  const fire = buildFlame(K, g, flame, name, { height: 0.027, radius: 0.0042, lumens: 11, years: [1910, null], draught: 0.35 });
  function setLighter(s) {
    hinge.rotation.z = 2.05 * s.lid;
    wheel.rotation.z = -1.2 * s.wheel;
    fire.set(s.flame);
  }
  setLighter({ lid: 0, wheel: 0, flame: 0 });
  function setUpright(q) { spot.quaternion.copy(q).invert(); }
  const grip = gripAnchor(K, g, `${name}.grip`, 0, split * 0.5, 0, table ? 'power_25' : 'power_10');
  const side = K.anchor(g, `${name}.hinge`, -w / 2, split, 0);
  tagAnchors(g, {
    grips: { node: grip, y: UP, z: [0, 0, 1], radius: d / 2, length: split, hands: 1, role: 'operate', handPose: table ? 'power_25' : 'power_10' },
    ember: { node: spot, y: [0, 0, 1], z: UP, radius: 0.003 },
    hinge: { node: side, x: [1, 0, 0], y: [0, 0, -1], z: UP, min: 0, max: 2.05, width: w, mass: row.mass.value * 0.25, inertia: (row.mass.value * 0.25 * w * w) / 3 },
  });
  tagProp(g, { id: name, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setLighter, setUpright }, { grip, wheel, flame, lid: hinge }, { kind: 'lighter', width: w, height: h, depth: d, split });
}

const BLADE_OPEN = 0.0225, BLADE_TRAVEL = 0.0205;

// ── Tools and containers ─────────────────────────────────────────────────────

/**
 * Guillotine cutter; `setBlade(0..1)` closes the blade across the opening. The palm bears on the
 * fixed loop and the fingers draw the blade loop in, so the grip point travels with the blade.
 */
export function createCigarCutter(K, parent, opts = {}) {
  const row = pick('createCigarCutter', 'cutter_guillotine');
  const g = prop(K, parent, 'CigarCutter', opts), name = g.name;
  const steel = K.m.stainless, t = 0.0012;
  const outline = arcPoints(0, 0, 0.0182, 0, 2 * PI, 36).slice(0, -1).map(([x, y]) => [x * 1.06, y]);
  const hole = arcPoints(0, 0, 0.0118, 0, 2 * PI, 30).slice(0, -1).map(([x, y]) => [x, y]);
  for (const y of [0, 0.004]) K.extrudePlan(g, steel, outline, y, y + t, [hole]).name = `${name}.plate`;
  const blade = K.dynamic(g, `${name}.blade`, BLADE_OPEN, 0, 0);
  K.box(blade, K.m.steel, -0.001, 0.0026, 0, 0.021, 0.0014, 0.026).name = `${name}.bladeSteel`;
  for (const [node, x] of [[g, -0.0255], [blade, 0.005]]) K.ring(node, K.m.brass, x, 0.0026, 0, 0.0065, 0.002, 28, 10).name = `${name}.loop`;
  const grip = gripAnchor(K, g, `${name}.grip`, 0, 0.0026, 0, 'power_36'), eye = K.anchor(g, `${name}.eye`, 0, 0.0026, 0);
  const setBlade = (v) => {
    blade.position.x = BLADE_OPEN - BLADE_TRAVEL * clamp01(v);
    grip.position.x = (blade.position.x + 0.0135 - 0.034) / 2;
  };
  setBlade(opts.blade ?? 0);
  tagAnchors(g, {
    grips: { node: grip, y: UP, z: [-1, 0, 0], radius: 0.035, length: 0.02, hands: 1, role: 'operate', handPose: 'power_36' },
    slider: { at: [BLADE_OPEN, 0.0026, 0], x: [-1, 0, 0], y: UP, z: [0, 0, -1], min: 0, max: BLADE_TRAVEL, mass: 0.008 },
  });
  tagProp(g, { id: name, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setBlade }, { grip, eye, blade }, { kind: 'cutter', openRadius: 0.035, closedRadius: 0.035 - BLADE_TRAVEL / 2, travel: BLADE_TRAVEL });
}

/** Turned brass tamper, standing on its flat foot. */
export function createPipeTamper(K, parent, opts = {}) {
  const row = pick('createPipeTamper', 'tamper_brass');
  const g = prop(K, parent, 'PipeTamper', opts), name = g.name;
  K.lathe(g, K.m.brass, [[0, 0], [0.0062, 0], [0.0066, 0.0012], [0.006, 0.0042], [0.0034, 0.0075], [0.0029, 0.02], [0.0033, 0.036], [0.0052, 0.043], [0.0056, 0.052], [0.0042, 0.06], [0.0064, 0.0655], [0.0048, 0.0705], [0, 0.072]], 0, 0, 0, 26).name = `${name}.shaft`;
  const grip = gripAnchor(K, g, `${name}.grip`, 0, 0.048, 0, 'tripod'), foot = K.anchor(g, `${name}.foot`, 0, 0, 0);
  tagAnchors(g, { grips: { node: grip, y: UP, z: [0, 0, 1], radius: 0.0055, length: 0.03, hands: 1, role: 'operate', handPose: 'tripod' } });
  tagProp(g, { id: name, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, {}, { grip, foot }, { length: 0.072 });
}

/** Leather roll-up pouch; `setOpen(0..1)` turns back the flap over loose tobacco. */
export function createTobaccoPouch(K, parent, opts = {}) {
  const row = pick('createTobaccoPouch', 'pouch_leather');
  const g = prop(K, parent, 'TobaccoPouch', opts), name = g.name;
  K.roundedBox(g, K.m.leather, 0, 0.011, 0.004, 0.148, 0.022, 0.078, { radius: 0.0095, segments: 4 }).name = `${name}.body`;
  still(K.egg(g, K.mat('#4B2E1B', 0.98, 0), 0, 0.0205, 0.012, 0.052, 0.0045, 0.022, 20)).name = `${name}.leaf`;
  const flap = K.dynamic(g, `${name}.flap`, 0, 0.0215, -0.034);
  K.roundedBox(flap, K.m.leather, 0, 0.0026, 0.033, 0.144, 0.0044, 0.066, { radius: 0.002 }).name = `${name}.flapLeather`;
  K.cyl(flap, K.m.brass, 0, 0.0052, 0.054, 0.0055, 0.0022, 18).name = `${name}.stud`;
  const setOpen = (v) => { flap.rotation.x = -2.35 * clamp01(v); };
  setOpen(opts.open ?? 0);
  const leaf = K.anchor(g, `${name}.leafPoint`, 0, 0.025, 0.012);
  tagAnchors(g, { hinge: { node: g, at: [0, 0.0215, -0.034], x: [0, 0, 1], y: [1, 0, 0], z: UP, min: 0, max: 2.35, width: 0.066, mass: 0.02, inertia: 2.9e-5 } });
  tagProp(g, { id: name, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setOpen }, { leaf, flap }, {});
}

/** Hinged cedar box. `setLid(radians)`; `info.slots` are the resting centres for cigars inside. */
export function createCigarBox(K, parent, opts = {}) {
  const row = pick('createCigarBox', 'box_cedar');
  const g = prop(K, parent, 'CigarBox', opts), name = g.name;
  const { w, d } = row.dims, h = row.dims.h, wood = K.mat('#8E5B3A', 0.66, 0.01), t = 0.006, wall = h - 0.012;
  K.boxOn(g, wood, 0, 0, 0, w, t, d).name = `${name}.floor`;
  for (const s of [-1, 1]) {
    K.boxOn(g, wood, 0, t, s * (d / 2 - t / 2), w, wall - t, t).name = `${name}.side`;
    K.boxOn(g, wood, s * (w / 2 - t / 2), t, 0, t, wall - t, d - 2 * t).name = `${name}.end`;
  }
  const lid = K.dynamic(g, `${name}.lid`, 0, wall, -d / 2 + 0.001);
  K.boxOn(lid, wood, 0, 0.0004, d / 2 - 0.001, w, 0.0116, d).name = `${name}.lidPanel`;
  K.box(lid, K.m.bookOxblood, 0, 0.0121, d / 2, w * 0.5, 0.0006, d * 0.42).name = `${name}.label`;
  K.box(lid, K.m.brass, 0, 0.003, d + 0.0002, 0.014, 0.01, 0.0022).name = `${name}.catch`;
  const setLid = (a) => { lid.rotation.x = -Math.min(1.9, Math.max(0, a)); };
  setLid(opts.lid ?? 0);
  const slots = Array.from({ length: 5 }, (_, i) => Object.freeze([0, t + 0.0105, (i - 2) * 0.0235]));
  const inside = K.anchor(g, `${name}.inside`, ...slots[3]);
  tagAnchors(g, {
    hinge: { node: g, at: [0, wall, -d / 2 + 0.001], x: [0, 0, 1], y: [1, 0, 0], z: UP, min: 0, max: 1.9, width: d, mass: 0.12, inertia: (0.12 * d * d) / 3 },
    handle: { node: lid, at: [0, 0.006, d], x: [1, 0, 0], y: UP, z: [0, 0, 1], kind: 'latch', motion: 'pull', arm: d, min: 0, max: 1.9, radius: 0.008, length: 0.02, handPose: 'pinch' },
  });
  tagProp(g, { id: name, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setLid }, { lid, inside }, { slots: Object.freeze(slots), wall });
}

/** Silver pocket case for cigarettes, hinged along its long side; `setOpen(0..1)`. */
export function createCigaretteCase(K, parent, opts = {}) {
  const row = pick('createCigaretteCase', 'case_silver');
  const g = prop(K, parent, 'CigaretteCase', opts), name = g.name;
  const { w, d, h } = row.dims, metal = K.m.silver;
  K.roundedBox(g, metal, 0, h * 0.27, 0, w, h * 0.54, d, { radius: 0.002 }).name = `${name}.back`;
  const lid = K.dynamic(g, `${name}.lid`, 0, h * 0.54, -d / 2);
  K.roundedBox(lid, metal, 0, h * 0.225, d / 2, w, h * 0.45, d, { radius: 0.002 }).name = `${name}.front`;
  K.box(lid, K.m.brass, 0, h * 0.2, d + 0.0006, 0.012, 0.0028, 0.0026).name = `${name}.catch`;
  for (let i = 0; i < 7; i++) still(K.cyl(g, K.m.pages, (i - 3) * 0.0088, h * 0.46, 0.002, 0.0038, 0.07, 12)).rotation.x = PI / 2;
  const setOpen = (v) => { lid.rotation.x = -1.95 * clamp01(v); };
  setOpen(opts.open ?? 0);
  const grip = gripAnchor(K, g, `${name}.grip`, 0, h / 2, 0, 'book_hold'), inside = K.anchor(g, `${name}.inside`, 0.0088, h * 0.6, 0.002);
  tagAnchors(g, {
    grips: { node: grip, y: [1, 0, 0], z: UP, radius: h / 2, length: w, hands: 1, role: 'support', handPose: 'book_hold' },
    hinge: { node: g, at: [0, h * 0.54, -d / 2], x: [0, 0, 1], y: [1, 0, 0], z: UP, min: 0, max: 1.95, width: d, mass: row.mass.value * 0.45, inertia: (row.mass.value * 0.45 * d * d) / 3 },
  });
  tagProp(g, { id: name, held: opts.held, com: 'measured', ...bodySpec(g, row) });
  return expose(g, { setOpen }, { grip, lid, inside }, {});
}

// ── Variant rows ─────────────────────────────────────────────────────────────

const ERA_NOTE = 'Era bounds are working assumptions.';

function cigarRow(id, label, length, diameter, build, src, eraStart, style) {
  // Weight from the density band of cigar tobacco; no opened source lists it by format.
  const volume = PI * (diameter / 2) ** 2 * length * (build.taper ? 1 - (0.3 * build.taper) / length : 1);
  return {
    id: `smoking.${id}`, family: 'smoking', form: 'cigar', label, factory: 'createCigar', options: { variant: id }, build,
    eraStart, eraEnd: null, culture: ['cuban', 'european', 'american'], style, status: 'original',
    dims: { w: length, d: diameter, h: diameter, basis: 'spec', src: src[0], range: { d: [diameter * 0.94, diameter * 1.12], h: [diameter * 0.94, diameter * 1.12] } },
    mass: { value: 280 * volume, lo: 200 * volume, hi: 360 * volume, basis: 'est', src: 'NCI' },
    materials: ['tobacco', 'paper'], src: [...src, 'NCI', 'RICE1976'],
    body: { mesh: { band: { material: 'paper', fill: 0.25 }, bandEdge: { material: 'paper', fill: 0.25 }, coal: { mode: 'skip' }, ashColumn: { mode: 'skip' }, char: { mode: 'skip' }, foot: { mode: 'skip' }, cutFace: { mode: 'skip' } }, fallback: 'tobacco' },
    note: `${build.minutes ? `Smoking time about ${build.minutes} min sets the rate of advance.` : 'Rate of advance assumed.'} ${ERA_NOTE}`,
  };
}

const ROD_SKIP = { coal: { mode: 'skip' }, ashColumn: { mode: 'skip' }, char: { mode: 'skip' }, foot: { mode: 'skip' }, tobacco: { mode: 'skip' }, ash: { mode: 'skip' }, flame: { mode: 'skip' }, flameCore: { mode: 'skip' } };

// `slight` marks a pipe below the size band of its form; it then answers to the family band.
function pipeRow(id, label, form, size, mass, extra) {
  const [w, d, h] = size;
  return {
    id: `smoking.${id}`, family: 'smoking', ...(extra.slight ? { anchors: ['mouthpiece', 'ember', 'grips'] } : { form: 'pipe' }), label, factory: 'createPipe', options: { variant: id }, build: { form, minutes: extra.minutes ?? 45 },
    eraStart: extra.era[0], eraEnd: extra.era[1], culture: extra.culture, style: extra.style, status: extra.status ?? 'original',
    dims: { w, d, h, basis: extra.basis, src: extra.src[0], ...(extra.range ? { range: extra.range } : {}) },
    mass, materials: extra.materials, src: extra.src, body: { mesh: { ...ROD_SKIP, ...extra.mesh }, fallback: extra.fallback }, note: extra.note,
  };
}

/** Variant rows of every smoking article and accessory. */
export const SMOKING_VARIANTS = defineVariants([
  cigarRow('cigar_panatela', 'Slim panatela', 0.115, 0.01032, {}, ['VITOLA3'], 1920, 'panatela'),
  cigarRow('cigar_petit_corona', 'Petit corona', 0.129, 0.01667, { minutes: 30 }, ['VITOLA1', 'VITOLA2'], 1880, 'petit_corona'),
  cigarRow('cigar_corona', 'Corona', 0.142, 0.01667, { minutes: 33 }, ['VITOLA1', 'VITOLA2'], 1850, 'corona'),
  cigarRow('cigar_lancero', 'Lancero with pigtail cap', 0.192, 0.01508, { minutes: 60, pigtail: true }, ['VITOLA2'], 1900, 'lancero'),
  cigarRow('cigar_robusto', 'Robusto', 0.124, 0.01984, { minutes: 35 }, ['VITOLA1'], 1930, 'robusto'),
  cigarRow('cigar_piramide', 'Piramide with tapered head', 0.156, 0.02064, { minutes: 60, taper: 0.05 }, ['VITOLA1'], 1850, 'figurado'),
  cigarRow('cigar_julieta', 'Long corona (julieta)', 0.178, 0.01865, { minutes: 65 }, ['VITOLA1'], 1900, 'julieta'),
  cigarRow('cigar_double_corona', 'Double corona', 0.194, 0.01945, { minutes: 75 }, ['VITOLA1'], 1880, 'double_corona'),

  {
    id: 'smoking.cigarette_filter', family: 'smoking', form: 'cigarette', label: 'King-size filter cigarette', factory: 'createCigarette', options: { variant: 'cigarette_filter' },
    build: { tip: 0.026, seconds: 300 }, eraStart: 1950, eraEnd: null, culture: ['american', 'european'], style: 'filter', status: 'original',
    dims: { w: 0.083, d: 0.0078, h: 0.0078, basis: 'spec', src: 'FILTERPAT', range: { w: [0.075, 0.091] } },
    mass: { value: 0.0009, lo: 0.0006, hi: 0.0013, basis: 'est', src: 'ASSUMED' }, materials: ['paper', 'tobacco'], src: ['FILTERPAT', 'ROSENBERRY2018'],
    body: { mesh: { ...ROD_SKIP, mouthEnd: { density: 180 }, barrel: { density: 250 } }, fallback: 'paper' }, note: `Length and girth lie inside the patent's size class. ${ERA_NOTE}`,
  },
  {
    id: 'smoking.cigarette_plain', family: 'smoking', form: 'cigarette', label: 'Plain rolled cigarette', factory: 'createCigarette', options: { variant: 'cigarette_plain' },
    build: { tip: 0, seconds: 300 }, eraStart: 1845, eraEnd: null, culture: ['european', 'ottoman', 'american'], style: 'plain', status: 'reconstruction',
    dims: { w: 0.07, d: 0.0082, h: 0.0082, basis: 'assumed', src: 'ASSUMED' },
    mass: { value: 0.00095, lo: 0.0006, hi: 0.0014, basis: 'est', src: 'ASSUMED' }, materials: ['paper', 'tobacco'], src: ['ASSUMED'],
    body: { mesh: { ...ROD_SKIP, mouthEnd: { density: 260 }, barrel: { density: 260 } }, fallback: 'paper' }, note: 'No measured record opened.',
  },
  ...[
    ['holder_resin', 'Resin evening holder with cigarette', 0.224, false, 1915, ['bakelite', 'gold'], 'V&A S.44-1993, about 1924.', 0.0085],
    ['holder_metal', 'Aluminium holder with cigarette', 0.27, true, 1920, ['aluminium', 'steel'], 'V&A CIRC.40-1972, about 1925.', 0.0145],
  ].map(([id, label, holder, metal, era, materials, note, kg]) => ({
    id: `smoking.${id}`, family: 'smoking', label, factory: 'createCigaretteHolder', options: { variant: id }, build: { holder, metal }, anchors: ['mouthpiece', 'ember', 'ash', 'grips'],
    eraStart: era, eraEnd: 1970, culture: ['french', 'european', 'american'], style: 'art_deco', status: 'original',
    dims: { w: holder + 0.056, d: 0.0124, h: 0.0124, basis: 'rec', src: 'VAM' }, mass: { value: kg, lo: kg * 0.65, hi: kg * 1.5, basis: 'calc', src: 'DESIGN' },
    materials: [...materials, 'paper', 'tobacco'], src: ['VAM'],
    body: { mesh: { ...ROD_SKIP, tube: { material: metal ? 'aluminium' : 'bakelite', fill: metal ? 0.5 : 0.58 }, collar: { material: metal ? 'aluminium' : 'brass', fill: 0.8 }, barrel: { density: 260 } }, fallback: 'paper' },
    note: `${note} The recorded length is the holder; the cigarette adds 56 mm.`,
  })),

  pipeRow('pipe_billiard', 'Straight briar billiard', 'billiard', [0.1448, 0.0384, 0.0474], { value: 0.044, lo: 0.028, hi: 0.065, basis: 'est', src: 'WOODDB' }, {
    era: [1850, null], culture: ['french', 'british'], style: 'billiard', basis: 'assumed', src: ['ASSUMED', 'WOODDB'], status: 'reconstruction',
    materials: ['briar', 'ebonite', 'silver'], fallback: 'briar', mesh: { stem: { material: 'ebonite', fill: 0.65 }, bowl: { material: 'briar', fill: 0.86 }, shank: { material: 'briar', fill: 0.68 } }, note: 'Maker sizes were not opened; proportions assumed.',
  }),
  pipeRow('pipe_bent', 'Bent briar', 'bent', [0.1386, 0.0416, 0.07], { value: 0.054, lo: 0.032, hi: 0.08, basis: 'est', src: 'WOODDB' }, {
    era: [1860, null], culture: ['french', 'british'], style: 'bent', basis: 'assumed', src: ['ASSUMED', 'WOODDB'], status: 'reconstruction',
    materials: ['briar', 'ebonite'], fallback: 'briar', mesh: { stem: { material: 'ebonite', fill: 0.68 }, shank: { material: 'briar', fill: 0.68 }, bowl: { material: 'briar', fill: 0.89 } }, note: 'Maker sizes were not opened; proportions assumed.',
  }),
  pipeRow('pipe_calabash', 'Calabash with meerschaum cup', 'calabash', [0.154, 0.0592, 0.0872], { value: 0.082, lo: 0.06, hi: 0.105, basis: 'spec', src: 'CALABASH' }, {
    era: [1890, null], culture: ['british', 'french', 'south_african'], style: 'calabash', basis: 'spec', src: ['CALABASH', 'ETBSOLID'],
    materials: ['mahogany', 'meerschaum', 'ebonite'], fallback: 'mahogany', mesh: { gourd: { material: 'mahogany', fill: 0.54 }, cup: { material: 'meerschaum' }, stem: { material: 'ebonite', fill: 0.7 } }, note: 'Chamber 20 mm wide and 30 mm deep as recorded. Hollow under the cup.',
  }),
  pipeRow('pipe_meerschaum', 'Carved meerschaum with amber bit', 'meerschaum', [0.18, 0.055, 0.08], { value: 0.07, lo: 0.055, hi: 0.1, basis: 'rec', src: 'SMG' }, {
    era: [1750, 1920], culture: ['austrian', 'german', 'european'], style: 'carved', basis: 'rec', src: ['SMG', 'ETBSOLID'],
    materials: ['meerschaum', 'amberResin', 'silver'], fallback: 'meerschaum', mesh: { bowl: { material: 'meerschaum', fill: 0.6 }, leaf: { material: 'meerschaum', fill: 0.25 }, shank: { material: 'meerschaum', fill: 0.58 }, stem: { material: 'amberResin', fill: 0.66 } }, note: 'Science Museum Group A54836, 1851 to 1900.',
  }),
  pipeRow('pipe_clay_short', 'Short London clay', 'clay', [0.19, 0.0216, 0.053], { value: 0.02, lo: 0.015, hi: 0.027, basis: 'rec', src: 'SMG' }, {
    era: [1580, 1900], culture: ['english', 'dutch'], style: 'spurred_clay', basis: 'rec', src: ['SMG'], minutes: 18,
    materials: ['clay'], fallback: 'clay', mesh: { stem: { material: 'clay', fill: 0.52 }, bowl: { material: 'clay', fill: 0.85 } }, note: 'Science Museum Group A653282, 1740 to 1790.',
  }),
  pipeRow('pipe_churchwarden', 'Long clay churchwarden', 'clay', [0.552, 0.0244, 0.05], { value: 0.05, lo: 0.034, hi: 0.07, basis: 'calc', src: 'ETBSOLID' }, {
    era: [1700, 1900], culture: ['dutch', 'english'], style: 'churchwarden', basis: 'rec', src: ['VAM', 'ETBSOLID'], minutes: 22,
    materials: ['clay'], fallback: 'clay', mesh: { stem: { material: 'clay', fill: 0.65 }, bowl: { material: 'clay' } }, note: 'V&A 4118J-1901, Gouda, mid-19th century; only the length is recorded.',
  }),
  pipeRow('pipe_kiseru', 'Kiseru with bamboo stem', 'kiseru', [0.2054, 0.0148, 0.0189], { value: 0.022, lo: 0.013, hi: 0.036, basis: 'est', src: 'WOODDB' }, {
    slight: true, era: [1600, 1950], culture: ['japanese'], style: 'edo', basis: 'rec', src: ['CMA', 'WOODDB'], minutes: 2.5,
    materials: ['bamboo', 'bronze'], fallback: 'bamboo', mesh: { bowl: { material: 'bronze', fill: 0.72 }, neck: { material: 'bronze', fill: 0.34 }, mouthEnd: { material: 'bronze', fill: 0.34 }, stem: { material: 'bamboo', fill: 0.7 } }, note: 'Cleveland 1939.308; only the length is recorded.',
  }),

  designRow({
    id: 'smoking.ashtray_salver', family: 'smoking', form: 'ashtray', label: 'Bronze cigar salver', factory: 'createSmokersAshtray', options: { variant: 'ashtray_salver' },
    build: { form: 'salver', rests: [0, 2.094, 4.189], cradle: true }, anchors: ['rest'], eraStart: 1850, eraEnd: 1930, culture: ['european'], style: 'victorian',
    size: [0.14, 0.14, 0.031], kg: 0.81, materials: ['bronze'], body: { mesh: { ash: { mode: 'skip' } }, fallback: 'bronze' }, note: 'Composite period form.',
  }),
  {
    id: 'smoking.ashtray_ball_cone', family: 'smoking', form: 'ashtray', label: 'Ball-and-cone table ashtray', factory: 'createSmokersAshtray', options: { variant: 'ashtray_ball_cone' },
    build: { form: 'ball_and_cone', rests: [2.7], cradle: false }, anchors: ['rest'], eraStart: 1924, eraEnd: 1933, culture: ['german'], style: 'modernist', status: 'original',
    dims: { w: 0.099, d: 0.099, h: 0.0627, basis: 'rec', src: 'VAM', range: { h: [0.058, 0.07] } }, mass: { value: 0.42, lo: 0.24, hi: 0.68, basis: 'est', src: 'ETBMETAL' },
    materials: ['brass'], src: ['VAM', 'ETBMETAL'], body: { mesh: { ash: { mode: 'skip' }, bowl: { fill: 0.5 }, foot: { fill: 0.6 }, lid: { fill: 0.45 } }, fallback: 'brass', material: { stainless: { material: 'brass', fill: 0.5 } } }, note: 'V&A M.73&A-1988.',
  },
  {
    id: 'smoking.ashtray_glass', family: 'smoking', form: 'ashtray', label: 'Thick glass ashtray', factory: 'createSmokersAshtray', options: { variant: 'ashtray_glass' },
    build: { form: 'glass', rests: [0, 1.571, 3.142, 4.712], cradle: false }, anchors: ['rest'], eraStart: 1935, eraEnd: 1980, culture: ['dutch', 'european'], style: 'modern', status: 'original',
    dims: { w: 0.121, d: 0.121, h: 0.06, basis: 'rec', src: 'MOMA' }, mass: { value: 1.02, lo: 0.8, hi: 1.6, basis: 'calc', src: 'ETBSOLID' },
    materials: ['sodaGlass'], src: ['MOMA', 'ETBSOLID'], body: { mesh: { ash: { mode: 'skip' } }, fallback: 'sodaGlass' }, note: 'MoMA 130.1948.',
  },
  {
    id: 'smoking.ashtray_rail', family: 'smoking', form: 'ashtray', label: 'Railway chrome ashtray with match holder', factory: 'createSmokersAshtray', options: { variant: 'ashtray_rail' },
    build: { form: 'rail', rests: [3.665, 5.236], cradle: false }, anchors: ['rest'], eraStart: 1925, eraEnd: 1950, culture: ['british'], style: 'railway', status: 'original',
    dims: { w: 0.128, d: 0.1, h: 0.044, basis: 'rec', src: 'SMG' }, mass: { value: 0.17, lo: 0.12, hi: 0.24, basis: 'rec', src: 'SMG' },
    materials: ['steel'], src: ['SMG'], body: { mesh: { ash: { mode: 'skip' }, dish: { material: 'steel', fill: 0.62 }, clip: { material: 'steel', fill: 0.8 } }, fallback: 'steel' }, note: 'Science Museum Group 1990-7713/2; height assumed.',
  },

  {
    id: 'smoking.matchbox', family: 'smoking', form: 'small', label: 'Card matchbox with sliding tray', factory: 'createMatchbox', anchors: ['grips', 'slider'], eraStart: 1890, eraEnd: null,
    culture: ['swedish', 'british', 'european'], style: 'safety', status: 'original', dims: { w: 0.05, d: 0.035, h: 0.015, basis: 'rec', src: 'MATCHBOX' },
    mass: { value: 0.0058, lo: 0.004, hi: 0.013, basis: 'calc', src: 'ETBSOLID' }, materials: ['cardboard', 'poplar'], src: ['MATCHBOX', 'ETBSOLID'],
    body: { mesh: { matches: { material: 'poplar' }, heads: { material: 'poplar' } }, fallback: 'cardboard' }, note: 'Fourteen matches.',
  },
  {
    id: 'smoking.lighter_pocket', family: 'smoking', form: 'lighter', label: 'Pocket flint lighter with hinged lid', factory: 'createFlintLighter', options: { variant: 'lighter_pocket' }, build: { table: false },
    eraStart: 1933, eraEnd: null, culture: ['american'], style: 'windproof', status: 'original', dims: { w: 0.034, d: 0.01, h: 0.053, basis: 'rec', src: 'VAM' },
    mass: { value: 0.056, lo: 0.04, hi: 0.085, basis: 'est', src: 'ETBMETAL' }, materials: ['brass', 'steel'], src: ['VAM', 'ETBMETAL'],
    body: { mesh: { ...ROD_SKIP, case: { fill: 0.42 }, lidShell: { fill: 0.24 }, chimney: { fill: 0.35 } }, fallback: 'steel' }, note: 'V&A loan 2493. No weight is recorded.',
  },
  {
    id: 'smoking.lighter_table', family: 'smoking', form: 'lighter', label: 'Cubic table lighter', factory: 'createFlintLighter', options: { variant: 'lighter_table' }, build: { table: true },
    eraStart: 1930, eraEnd: 1960, culture: ['british'], style: 'table', status: 'original', dims: { w: 0.055, d: 0.055, h: 0.055, basis: 'rec', src: 'SMG' },
    mass: { value: 0.133, lo: 0.1, hi: 0.17, basis: 'rec', src: 'SMG' }, materials: ['steel', 'bakelite'], src: ['SMG'],
    body: { mesh: { ...ROD_SKIP, case: { material: 'steel', fill: 0.11 }, lidShell: { material: 'steel', fill: 0.086 }, chimney: { fill: 0.42 } }, fallback: 'steel' }, note: 'Science Museum Group 2005-212.',
  },
  designRow({
    id: 'smoking.cutter_guillotine', family: 'smoking', form: 'small', label: 'Guillotine cigar cutter', factory: 'createCigarCutter', anchors: ['grips', 'slider'], eraStart: 1880, eraEnd: null,
    culture: ['european', 'american'], style: 'guillotine', size: [0.07, 0.0364, 0.0052], range: { w: [0.055, 0.085] }, kg: 0.022, materials: ['stainlessSteel', 'brass'],
    body: { mesh: { loop: { material: 'brass', fill: 0.6 } }, fallback: 'stainlessSteel' }, note: 'No measured record opened.',
  }),
  designRow({
    id: 'smoking.tamper_brass', family: 'smoking', label: 'Turned brass pipe tamper', factory: 'createPipeTamper', anchors: ['grips'], eraStart: 1650, eraEnd: null, culture: ['english', 'european'],
    style: 'turned', size: [0.0132, 0.0132, 0.072], kg: 0.038, tipMin: 0.12, materials: ['brass'], body: { fallback: 'brass' }, note: 'No measured record opened.',
  }),
  designRow({
    id: 'smoking.pouch_leather', family: 'smoking', form: 'small', label: 'Leather tobacco pouch', factory: 'createTobaccoPouch', anchors: ['hinge'], eraStart: 1800, eraEnd: null, culture: ['european', 'american'], style: 'roll_up',
    size: [0.148, 0.078, 0.0288], range: { h: [0.024, 0.034] }, kg: 0.098, materials: ['leather', 'tobacco', 'brass'],
    body: { mesh: { body: { density: 260 }, leaf: { mode: 'skip' }, flapLeather: { material: 'leather' }, stud: { material: 'brass' } }, fallback: 'leather' }, note: 'No measured record opened.',
  }),
  designRow({
    id: 'smoking.box_cedar', family: 'smoking', label: 'Hinged cedar cigar box', factory: 'createCigarBox', anchors: ['hinge', 'handle'], eraStart: 1840, eraEnd: null, culture: ['cuban', 'european', 'american'], style: 'boite_nature',
    size: [0.23, 0.15, 0.056], kg: 0.284, materials: ['cedar', 'brass', 'paper'], body: { mesh: { label: { material: 'paper' }, catch: { material: 'brass' } }, fallback: 'cedar' }, note: 'No measured record opened.',
  }),
  {
    id: 'smoking.case_silver', family: 'smoking', form: 'small', label: 'Silver cigarette case', factory: 'createCigaretteCase', anchors: ['grips', 'hinge'], eraStart: 1880, eraEnd: 1960, culture: ['british', 'european'], style: 'edwardian', status: 'original',
    dims: { w: 0.093, d: 0.08, h: 0.01, basis: 'rec', src: 'VAM' }, mass: { value: 0.1595, lo: 0.12, hi: 0.2, basis: 'rec', src: 'VAM' }, materials: ['silver', 'brass'], src: ['VAM'],
    body: { mesh: { back: { material: 'silver', fill: 0.21 }, front: { material: 'silver', fill: 0.21 } }, material: { pages: { mode: 'skip' } }, fallback: 'brass' }, note: 'V&A T.111:1, 2-1998, London 1903.',
  },
], { sources: SMOKING_SOURCES });

export const SMOKING_CATALOG = Object.freeze({
  createCigar,
  createCigarette,
  createCigaretteHolder,
  createPipe,
  createSmokersAshtray,
  createMatch,
  createMatchbox,
  createFlintLighter,
  createCigarCutter,
  createPipeTamper,
  createTobaccoPouch,
  createCigarBox,
  createCigaretteCase,
});

/** Builds the article a variant row describes. */
export function createSmokingArticle(K, parent, id, opts = {}) {
  const key = id.startsWith('smoking.') ? id : `smoking.${id}`, row = SMOKING_VARIANTS[key];
  if (!row) throw new RangeError(`createSmokingArticle: unknown variant "${id}"`);
  return SMOKING_CATALOG[row.factory](K, parent, { ...row.options, ...opts });
}
