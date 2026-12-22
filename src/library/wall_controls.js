/**
 * NEngine Wall Controls — switches, buttons, bells and a thermostat dial
 *
 * `createWallControl(K, parent, { variant })` builds a fitting on a wall: its back lies on z = 0,
 * +Z points into the room and the origin is the middle of the plate, so give it `y` or take
 * `info.mountY`. What the hand does drives the object, never the clock: `setPressed(m)`,
 * `setPulled(m)` and `setHandle(rad)` move the working part, and `stateOf(value)` tells which
 * state that position is in. Thresholds, forces and times are in `info.operation`, whose parts
 * add `travel`, `actuation`, `snap` (over-centre contact) and `force` [least, most] in newtons.
 */

import { tagProp } from '../validation/spatial_tags.js';
import { OPERATION_SOURCES } from '../kinematics/leaf_dynamics.js';
import { tagAnchors } from './anchors.js';
import { bodySpec } from './bodies.js';
import { expose } from './common.js';
import { defineVariants, designRow } from './physical.js';
import { brightSteel, circlePath, fuse, moulding, plate } from './joinery.js';
import { begin, recommendedTimes, restOf } from './openings.js';

const PI = Math.PI;
const DEG = PI / 180;
const { sin, cos } = Math;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const PRESS = recommendedTimes('press', 'pressHold', 'pressRelease');

// Turned part standing out from the wall.
function boss(ctx, parent, material, profile, part, x = 0, y = 0, z = 0, segs = 32) {
  const o = ctx.K.lathe(parent, material, profile, x, y, z, segs);
  o.rotation.x = PI / 2;
  return ctx.n(o, part);
}

function screws(ctx, parent, material, spots, z, r = 0.0032) {
  const { K, name } = ctx;
  return fuse(K, parent, spots.map(([x, y]) => { const o = K.cyl(parent, material, x, y, z, r, 0.0012, 12); o.rotation.x = PI / 2; return o; }), `${name}.screw`);
}

/*
 * Tags the fitting and writes its anchors and operating record. Every part lists its frame, the
 * setter with an optional slot, travel, actuation point and states along the travel.
 */
function finish(ctx, { parts, api, stateOf, info = {}, height }) {
  const { g, name, row, opts } = ctx;
  tagProp(g, { id: name, mounted: true, bottomY: -height / 2, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, row) });
  const { handle: frames } = tagAnchors(g, { handle: parts.map((p) => ({ returnTorque: null, handPose: 'handle_grip', ...p.anchor, name: p.id })) });
  const rests = frames.map((f) => { const r = restOf(g, f); for (const k of Object.keys(r)) Object.freeze(r[k]); return r; });
  const operation = {
    type: 'control',
    parts: parts.map((p, i) => {
      const turnSign = p.turnSign ?? 1;
      return Object.freeze({
        id: p.id, frame: 'handle', index: i, set: p.set, slot: p.slot ?? null, handing: null, latch: null,
        handles: Object.freeze([Object.freeze({ index: i, side: 'both', lead: 'right', trail: 'left', sign: turnSign, stand: Object.freeze([0.12, 0, 0.42]), toward: Object.freeze([0, 0, -1]), ...rests[i] })]),
        joint: Object.freeze(p.anchor.motion === 'turn' ? { kind: 'turn', at: rests[i].pivot, axis: Object.freeze(rests[i].palm.map((v) => v * turnSign)) } : { kind: 'press', along: Object.freeze(rests[i].palm.map((v) => (p.anchor.motion === 'pull' ? v : -v))) }),
        push: null, edge: null, travel: p.travel, actuation: p.actuation, snap: Boolean(p.snap), stays: Boolean(p.stays), force: Object.freeze(p.force),
        states: Object.freeze(p.states.map(Object.freeze)), times: p.times || PRESS,
      });
    }),
    sweep: Object.freeze([]), gaze: Object.freeze([Object.freeze([0, 0, 0.01])]),
  };
  Object.freeze(operation.parts);
  return expose(g, { ...api, stateOf }, {}, { mountY: opts.y ?? row.mountY, variant: row.id, operation: Object.freeze(operation), ...info });
}

const twoStates = (at, travel, off = 'off', on = 'on') => [{ name: off, from: 0, to: at }, { name: on, from: at, to: travel }];

// ── Switches ─────────────────────────────────────────────────────────────────

function toggle(ctx) {
  const { K, m, g, name, n, opts } = ctx;
  boss(ctx, g, m.mahogany, [[0, 0], [0.046, 0], [0.047, 0.005], [0.044, 0.013], [0.036, 0.017], [0, 0.017]], 'pattress');
  boss(ctx, g, m.brass, [[0, 0.017], [0.0305, 0.017], [0.031, 0.021], [0.028, 0.0225], [0.0255, 0.031], [0.018, 0.0385], [0.0085, 0.0405], [0, 0.0405]], 'cover');
  // Reeded skirt round the cover.
  const reeds = [];
  for (let i = 0; i < 36; i++) { const a = (PI * i) / 18; reeds.push(K.egg(g, m.brass, 0.0283 * cos(a), 0.0283 * sin(a), 0.0245, 0.0016, 0.0016, 0.005, 6)); }
  fuse(K, g, reeds, `${name}.reed`);
  const down = opts.on !== 'up';
  const lean = 25 * DEG;
  const node = K.dynamic(g, `${name}.dolly`, 0, 0, 0.034);
  boss(ctx, node, m.brass, [[0, 0], [0.0036, 0], [0.0028, 0.011], [0.0032, 0.015], [0.0052, 0.0195], [0.0054, 0.0225], [0.0036, 0.0262], [0, 0.027]], 'dolly', 0, 0, 0, 20);
  const travel = 2 * lean;
  const setHandle = (q) => { const a = -lean + clamp(q, 0, travel); node.rotation.x = down ? a : -a; };
  setHandle(0);
  return finish(ctx, {
    height: 0.094, api: { setHandle, setPressed: setHandle }, stateOf: (q) => (q >= lean ? 'on' : 'off'),
    parts: [{
      id: 'dolly', set: 'setHandle', travel, actuation: lean, snap: true, stays: true, force: [3, 8], states: twoStates(lean, travel),
      anchor: { node, at: [0, 0, 0.0215], y: [0, 0, 1], z: [down ? 1 : -1, 0, 0], kind: 'lever', motion: 'turn', arm: 0.0215, min: 0, max: travel, radius: 0.0053, length: 0.012 },
    }],
  });
}

function rocker(ctx) {
  const { K, m, g, name, n } = ctx;
  const skin = K.swatch('ivory', { roughness: 0.42 });
  n(K.roundedBox(g, skin, 0, 0, 0.0042, 0.086, 0.086, 0.0084, { radius: 0.0036 }), 'plate');
  n(moulding(K, g, m.recess, [[-0.0265, -0.0345], [-0.0265, 0.0345], [0.0265, 0.0345], [0.0265, -0.0345]], [[-0.0002, 0.007], [0.0012, 0.007], [0.0012, 0.0087], [-0.0002, 0.0087]], { closed: true }), 'seam');
  const tilt = 4.2 * DEG;
  const node = K.dynamic(g, `${name}.rocker`, 0, 0, 0.0084);
  // Two faces meeting in a shallow ridge, so the raised half shows which way it lies.
  // Drawn in section, then turned so that X runs up the wall and Y out of it.
  n(plate(K, node, skin, [[-0.0335, -0.003], [-0.0335, 0.0042], [0, 0.0022], [0.0335, 0.0042], [0.0335, -0.003]], -0.0255, 0.0255, { bevel: 0.0008 }), 'rocker').quaternion.set(0.5, 0.5, 0.5, 0.5);
  n(K.box(node, m.ember, 0, -0.027, 0.0041, 0.006, 0.0015, 0.0007), 'mark');
  const arm = 0.024;
  const travel = 2 * arm * sin(tilt);
  const setPressed = (depth) => { node.rotation.x = -tilt + (2 * tilt * clamp(depth, 0, travel)) / travel; };
  setPressed(0);
  const frame = (y) => ({ node, at: [0, y, 0.0036], y: [0, Math.sign(y), 0], z: [0, 0, 1], kind: 'latch', motion: 'push', arm, min: 0, max: travel, radius: 0.007, length: 0.02 });
  return finish(ctx, {
    height: 0.086, api: { setPressed, setRelease: (d) => setPressed(travel - d) }, stateOf: (d) => (d >= travel / 2 ? 'on' : 'off'),
    parts: [
      { id: 'on', set: 'setPressed', travel, actuation: travel / 2, snap: true, stays: true, force: [2, 5], states: twoStates(travel / 2, travel), anchor: frame(-arm) },
      { id: 'off', set: 'setRelease', travel, actuation: travel / 2, snap: true, stays: true, force: [2, 5], states: twoStates(travel / 2, travel, 'on', 'off'), anchor: frame(arm) },
    ],
  });
}

// ── Buttons ──────────────────────────────────────────────────────────────────

const plunger = (node, z, radius, travel) => ({ node, at: [0, 0, z], y: [0, 1, 0], z: [0, 0, 1], kind: 'knob', motion: 'push', arm: 0, min: 0, max: travel, radius, length: radius });

function pushButton(ctx) {
  const { K, m, g, name, n } = ctx;
  const enamel = K.swatch('charcoal', { roughness: 0.46 });
  n(K.roundedBox(g, enamel, 0, 0, 0.024, 0.08, 0.112, 0.048, { radius: 0.009, segments: 4 }), 'box');
  n(K.cylOn(g, brightSteel(K), 0, 0.055, 0.022, 0.0105, 0.03, 20), 'gland');
  boss(ctx, g, brightSteel(K), [[0, 0.047], [0.027, 0.047], [0.027, 0.05], [0.0235, 0.054], [0, 0.054]], 'collar');
  screws(ctx, g, brightSteel(K), [[-0.029, 0.045], [0.029, 0.045], [-0.029, -0.045], [0.029, -0.045]], 0.0484);
  const travel = 0.006;
  const node = K.dynamic(g, `${name}.button`, 0, 0, 0);
  boss(ctx, node, K.swatch('accent', { roughness: 0.34 }), [[0, 0.05], [0.012, 0.05], [0.012, 0.0605], [0.0205, 0.0625], [0.0212, 0.066], [0.018, 0.0705], [0.01, 0.0735], [0, 0.0742]], 'mushroom');
  const setPressed = (depth) => { node.position.z = -clamp(depth, 0, travel); };
  return finish(ctx, {
    height: 0.112, api: { setPressed }, stateOf: (d) => (d >= 0.0035 ? 'on' : 'off'),
    parts: [{ id: 'button', set: 'setPressed', travel, actuation: 0.0035, force: [5, 12], states: twoStates(0.0035, travel), anchor: plunger(node, 0.0742, 0.014, travel) }],
  });
}

function liftCall(ctx) {
  const { K, m, g, name, n } = ctx;
  n(K.roundedBox(g, brightSteel(K), 0, 0, 0.002, 0.094, 0.236, 0.004, { radius: 0.0018 }), 'plate');
  screws(ctx, g, brightSteel(K), [[-0.037, 0.108], [0.037, 0.108], [-0.037, -0.108], [0.037, -0.108]], 0.0042);
  const travel = 0.002;
  const actuation = 0.0013;
  const lights = [];
  const nodes = [1, -1].map((s) => {
    const y = s * 0.038;
    n(moulding(K, g, brightSteel(K, true), circlePath(0, y, 0.0215, 40), [[-0.0022, 0.0035], [-0.0022, 0.0062], [0.001, 0.0066], [0.0026, 0.0035]], { closed: true }), 'bezel');
    const lit = K.mat('#8C4F23', 0.4, 0, { name: 'lamp', emissive: K.palette.ember, emissiveIntensity: 0.02, unique: true });
    const node = K.dynamic(g, `${name}.button.${s > 0 ? 'up' : 'down'}`, 0, y, 0);
    n(moulding(K, node, lit, circlePath(0, 0, 0.0165, 40), [[-0.0012, 0.003], [-0.0012, 0.0088], [0.0022, 0.0088], [0.0022, 0.003]], { closed: true }), 'halo');
    n(plate(K, node, brightSteel(K, true), circlePath(0, 0, 0.0152, 40), 0.003, 0.0092, { bevel: 0.0008 }), 'cap');
    n(plate(K, node, m.recess, [[-0.0062, -s * 0.0042], [0, s * 0.0062], [0.0062, -s * 0.0042]], 0.0091, 0.0097), 'arrow');
    lights.push(lit);
    return node;
  });
  const setPressed = (i, depth = 0) => { if (nodes[i]) nodes[i].position.z = -clamp(depth, 0, travel); };
  const setLit = (i, v = 1) => { if (lights[i]) lights[i].emissiveIntensity = 0.02 + 0.9 * clamp(v, 0, 1); };
  return finish(ctx, {
    height: 0.236, api: { setPressed, setLit }, stateOf: (d) => (d >= actuation ? 'called' : 'idle'), info: { lights: 2 },
    parts: ['up', 'down'].map((id, i) => ({ id, set: 'setPressed', slot: i, travel, actuation, force: [2.5, 5], states: twoStates(actuation, travel, 'idle', 'called'), anchor: plunger(nodes[i], 0.0094, 0.0152, travel) })),
  });
}

function doorbell(ctx) {
  const { K, m, g, name } = ctx;
  boss(ctx, g, m.brass, [[0, 0], [0.038, 0], [0.0385, 0.003], [0.035, 0.0062], [0.03, 0.0066], [0.0275, 0.0105], [0.0215, 0.0145], [0.0175, 0.0152], [0.0165, 0.0125], [0.0125, 0.0115], [0, 0.0115]], 'rosette', 0, 0, 0, 44);
  const beads = [];
  for (let i = 0; i < 30; i++) { const a = (PI * i) / 15; beads.push(K.egg(g, m.brass, 0.0328 * cos(a), 0.0328 * sin(a), 0.0066, 0.0021, 0.0021, 0.0021, 7)); }
  fuse(K, g, beads, `${name}.bead`);
  const travel = 0.004;
  const node = K.dynamic(g, `${name}.push`, 0, 0, 0);
  boss(ctx, node, m.porcelain, [[0, 0.009], [0.0112, 0.009], [0.0114, 0.0165], [0.0098, 0.0192], [0.005, 0.0205], [0, 0.0208]], 'push', 0, 0, 0, 32);
  const setPressed = (depth) => { node.position.z = -clamp(depth, 0, travel); };
  return finish(ctx, {
    height: 0.077, api: { setPressed }, stateOf: (d) => (d >= 0.0025 ? 'ringing' : 'silent'),
    parts: [{ id: 'push', set: 'setPressed', travel, actuation: 0.0025, force: [2, 6], states: twoStates(0.0025, travel, 'silent', 'ringing'), anchor: plunger(node, 0.0208, 0.0112, travel) }],
  });
}

function bellPull(ctx) {
  const { K, m, g, name } = ctx;
  boss(ctx, g, m.brass, [[0, 0], [0.05, 0], [0.051, 0.004], [0.046, 0.009], [0.038, 0.01], [0.034, 0.017], [0.022, 0.0215], [0.0155, 0.022], [0.0135, 0.0205], [0, 0.0205]], 'rosette', 0, 0, 0, 44);
  const travel = 0.045;
  const node = K.dynamic(g, `${name}.pull`, 0, 0, 0);
  boss(ctx, node, m.brass, [[0, -0.044], [0.0055, -0.044], [0.0055, 0.034], [0.0095, 0.038], [0.0075, 0.043], [0.0165, 0.053], [0.0215, 0.063], [0.0205, 0.0715], [0.013, 0.0785], [0, 0.0805]], 'knob', 0, 0, 0, 32);
  const setPulled = (d) => { node.position.z = clamp(d, 0, travel); };
  return finish(ctx, {
    height: 0.102, api: { setPulled, setPressed: setPulled }, stateOf: (d) => (d >= 0.028 ? 'ringing' : 'silent'),
    parts: [{
      id: 'pull', set: 'setPulled', travel, actuation: 0.028, force: [10, 22], states: twoStates(0.028, travel, 'silent', 'ringing'), times: recommendedTimes('knobTurn', 'pressHold', 'pressRelease'),
      anchor: { node, at: [0, 0, 0.064], y: [0, 1, 0], z: [0, 0, 1], kind: 'pull', motion: 'pull', arm: 0, min: 0, max: travel, radius: 0.0215, length: 0.03 },
    }],
  });
}

function thermostat(ctx) {
  const { K, m, g, name, n } = ctx;
  boss(ctx, g, K.swatch('ivory', { roughness: 0.5 }), [[0, 0], [0.047, 0], [0.047, 0.004], [0.0445, 0.007], [0, 0.007]], 'base', 0, 0, 0, 48);
  boss(ctx, g, m.brass, [[0, 0.007], [0.034, 0.007], [0.034, 0.024], [0.031, 0.0275], [0, 0.0285]], 'face', 0, 0, 0, 48);
  const marks = [];
  const sweep = 130 * DEG;
  for (let i = 0; i <= 16; i++) {
    const a = PI / 2 + sweep - (2 * sweep * i) / 16;
    const long = i % 4 === 0;
    const o = K.box(g, m.recess, (long ? 0.0268 : 0.028) * cos(a), (long ? 0.0268 : 0.028) * sin(a), 0.0282, long ? 0.006 : 0.0036, 0.0009, 0.0012);
    o.rotation.z = a;
    marks.push(o);
  }
  fuse(K, g, marks, `${name}.scale`);
  // Ambient needle stays; the ring carries the set point round.
  n(K.box(g, K.swatch('ember', { roughness: 0.5 }), 0, 0.011, 0.0289, 0.0016, 0.022, 0.0012), 'needle');
  const node = K.dynamic(g, `${name}.dial`, 0, 0, 0);
  boss(ctx, node, K.swatch('ivory', { roughness: 0.38 }), [[0.0345, 0.009], [0.0432, 0.009], [0.044, 0.012], [0.044, 0.026], [0.0415, 0.031], [0.0365, 0.0325], [0.0345, 0.0305], [0.0345, 0.009]], 'ring', 0, 0, 0, 56);
  n(K.box(node, m.recess, 0, 0.0398, 0.0322, 0.0014, 0.0062, 0.0014), 'index');
  const ribs = [];
  for (let i = 0; i < 48; i++) { const a = (PI * i) / 24; ribs.push(K.cyl(node, m.recess, 0.0439 * cos(a), 0.0439 * sin(a), 0.019, 0.00065, 0.011, 6)); }
  for (const o of ribs) o.rotation.x = PI / 2;
  fuse(K, node, ribs, `${name}.grip`);
  const scale = Object.freeze({ low: 12, high: 28, unit: 'celsius' });
  const setHandle = (q) => { node.rotation.z = -clamp(q, -sweep, sweep); };
  // Clockwise raises the set point; the contact closes half a degree above the room at 20.
  const actuation = (0.5 / (scale.high - scale.low)) * 2 * sweep;
  return finish(ctx, {
    height: 0.094, api: { setHandle, temperatureAt: (q) => scale.low + ((clamp(q, -sweep, sweep) + sweep) / (2 * sweep)) * (scale.high - scale.low) },
    stateOf: (q) => (q >= actuation ? 'heating' : 'idle'), info: { scale },
    parts: [{
      id: 'dial', set: 'setHandle', travel: sweep, actuation, stays: true, turnSign: -1, force: [0.5, 2], states: [{ name: 'idle', from: -sweep, to: actuation }, { name: 'heating', from: actuation, to: sweep }], times: recommendedTimes('knobTurn'),
      anchor: { node, at: [0, 0.0395, 0.024], y: [0, 1, 0], z: [0, 0, 1], x: [1, 0, 0], kind: 'knob', motion: 'turn', arm: 0.0395, min: -sweep, max: sweep, radius: 0.006, length: 0.02 },
    }],
  });
}

const BUILDERS = {
  'device.toggle_switch': toggle, 'device.rocker_switch': rocker, 'device.push_button': pushButton, 'device.lift_call': liftCall,
  'device.doorbell': doorbell, 'device.bell_pull': bellPull, 'device.thermostat': thermostat,
};

/**
 * Wall fitting of the catalog, by `variant` id (`'device.toggle_switch'` or `'toggle_switch'`).
 * Options: `name`, `x`, `y`, `z`, `yaw`; `on: 'up'` for a toggle that is on when raised.
 */
export function createWallControl(K, parent, opts = {}) {
  const id = opts.variant ? (opts.variant.includes('.') ? opts.variant : `device.${opts.variant}`) : 'device.toggle_switch';
  const build = Object.prototype.hasOwnProperty.call(BUILDERS, id) ? BUILDERS[id] : null;
  if (!build) throw new RangeError(`createWallControl: unknown variant "${opts.variant}" (expected one of ${Object.keys(BUILDERS).join(', ')})`);
  return build(begin(K, parent, opts, 'WallControl', WALL_CONTROL_VARIANTS[id]));
}

export const WALL_CONTROL_CATALOG = Object.freeze({ createWallControl });

/** Citations for the control rows beyond the shared registry. */
export const WALL_CONTROL_SOURCES = Object.freeze({
  ...OPERATION_SOURCES,
  ADM2024: 'Approved Document M, volume 2, England (2024 amendments), height of switches and lift controls',
  ADA309: 'US Access Board (2010), ADA Standards, section 309.4 (at most 22.2 N to work a control)',
});

/** `mountY` is the usual height of the middle of the fitting above the floor. */
export const WALL_CONTROL_VARIANTS = defineVariants([
  designRow({
    id: 'device.toggle_switch', family: 'device', label: 'Brass dolly switch on a pattress', factory: 'createWallControl', options: { variant: 'device.toggle_switch' },
    eraStart: 1890, eraEnd: 1950, culture: ['british', 'european'], style: 'edwardian', size: [0.094, 0.059, 0.094], kg: 0.186, mountY: 1.2, anchors: ['handle'],
    materials: ['mahogany', 'brass'], src: ['ADM2024', 'DESIGN'], body: { mesh: { cover: { fill: 0.25 } } },
  }),
  designRow({
    id: 'device.rocker_switch', family: 'device', label: 'Moulded rocker switch', factory: 'createWallControl', options: { variant: 'device.rocker_switch' },
    eraStart: 1965, eraEnd: null, culture: ['international'], style: 'modern', size: [0.086, 0.015, 0.086], kg: 0.0867, mountY: 1.1, anchors: ['handle'],
    materials: ['abs'], src: ['ADM2024', 'DESIGN'], body: { material: { 'swatch.ivory': { material: 'abs' } }, fallback: 'abs' },
  }),
  designRow({
    id: 'device.push_button', family: 'device', label: 'Boxed mushroom push button', factory: 'createWallControl', options: { variant: 'device.push_button' },
    eraStart: 1920, eraEnd: null, culture: ['international'], style: 'industrial', size: [0.08, 0.074, 0.141], kg: 0.88, mountY: 1.1, anchors: ['handle'],
    materials: ['castIron', 'steel', 'bakelite'], src: ['ADA309', 'DESIGN'], body: { material: { 'swatch.charcoal': { material: 'castIron', fill: 0.22 }, 'swatch.accent': { material: 'bakelite' } } },
  }),
  designRow({
    id: 'device.lift_call', family: 'device', label: 'Lift call plate with two lit buttons', factory: 'createWallControl', options: { variant: 'device.lift_call' },
    eraStart: 1950, eraEnd: null, culture: ['international'], style: 'modern', size: [0.094, 0.01, 0.236], kg: 0.794, mountY: 1.1, anchors: ['handle'],
    materials: ['stainlessSteel', 'steel', 'polycarbonate'], src: ['APEM', 'ADM2024', 'DESIGN'], body: { material: { lamp: { material: 'polycarbonate' } }, fallback: 'abs' },
  }),
  designRow({
    id: 'device.doorbell', family: 'device', label: 'Brass bell push with a porcelain button', factory: 'createWallControl', options: { variant: 'device.doorbell' },
    eraStart: 1880, eraEnd: 1940, culture: ['british', 'american'], style: 'edwardian', size: [0.077, 0.021, 0.077], kg: 0.187, mountY: 1.25, anchors: ['handle'],
    materials: ['brass', 'porcelain'], src: ['DESIGN'], body: { mesh: { rosette: { fill: 0.45 } } },
  }),
  designRow({
    id: 'device.bell_pull', family: 'device', label: 'Mechanical front-door bell pull', factory: 'createWallControl', options: { variant: 'device.bell_pull' },
    eraStart: 1800, eraEnd: 1910, culture: ['british'], style: 'victorian', size: [0.102, 0.124, 0.102], kg: 0.647, mountY: 1.25, anchors: ['handle'],
    materials: ['brass'], src: ['ADA309', 'DESIGN'], body: { mesh: { rosette: { fill: 0.4 }, knob: { fill: 0.7 } } },
  }),
  designRow({
    id: 'device.thermostat', family: 'device', label: 'Round dial thermostat', factory: 'createWallControl', options: { variant: 'device.thermostat' },
    eraStart: 1953, eraEnd: null, culture: ['american', 'international'], style: 'mid_century', size: [0.094, 0.033, 0.094], kg: 0.263, mountY: 1.4, anchors: ['handle'],
    materials: ['abs', 'brass'], src: ['ADA309', 'DESIGN'], body: { material: { 'swatch.ivory': { material: 'abs' }, 'swatch.ember': { material: 'brass' } }, mesh: { face: { fill: 0.25 } }, fallback: 'abs' },
  }),
], { sources: WALL_CONTROL_SOURCES });
