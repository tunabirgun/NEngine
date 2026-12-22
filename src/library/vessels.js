/**
 * NEngine Vases & Vessels Catalog (1:1 Metres)
 *
 * Twenty-one documented forms from Attic pottery to studio ceramics, built from silhouettes
 * digitised off dated museum objects. Each has a real wall, a hollow foot and an inside, so its
 * empty mass, capacity, centre of mass and tipping angle follow from the geometry.
 *
 *   createVessel(K, parent, { variant, height, rest, content, lid })
 *   arrangeStems(K, vessel, { stems, ... })     stems from the botanical catalogs, on the rim
 *   vesselStability(vessel, { fill })           tip angle with liquid and stems
 *   placeVesselSafely(vessel, surface, opts)    furniture, niches and pedestals
 *
 * The root stays at the resting place; every anchor frame hangs on the `body` node, which a
 * carrying hand moves with `api.setCarry`. Setters are pure and allocate nothing.
 */

import * as T from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { uid, seat, expose } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, liquidPart } from './physical.js';
import { finish, glass, glassSkin, scaleProfile, smoothProfile, sweepGeometry, vesselGeometry } from './vessels/forms.js';
import { GLASS_BODIES, VESSEL_SHAPES } from './vessels/shapes.js';
import { VESSEL_ROWS, VESSEL_SOURCES } from './vessels/rows.js';
import { createLiquidBody, pourAngle, sloshOf } from './vessels/liquid.js';

export { VESSEL_SOURCES } from './vessels/rows.js';
export { arrangeStems, STEM_KINDS } from './vessels/arrangement.js';
export { placeVesselSafely, vesselStability } from './vessels/placing.js';
export { createLiquidBody, levelLiquid, pourAngle, sliceVessel, volumeUnder } from './vessels/liquid.js';

const DEG = Math.PI / 180;

export const VESSEL_VARIANTS = defineVariants(VESSEL_ROWS, { sources: VESSEL_SOURCES });

const KEYS = Object.keys(VESSEL_SHAPES);

function bodyMaterial(K, key) {
  if (!key.startsWith('glass:')) return finish(K, key);
  const name = key.slice(6);
  return glass(K, { name, ...GLASS_BODIES[name] });
}

function boxGeometry(w, h, d) {
  const e = 0.03 * Math.min(w, h, d);
  return T.RoundedBoxGeometry ? new T.RoundedBoxGeometry(w, h, d, 2, e) : new T.BoxGeometry(w, h, d);
}

// Hand frames from the short descriptions in the shape table.
function gripFrames(shape, node, s, profile, mass) {
  const grips = [];
  const handle = [];
  const heavy = mass > 2.5;
  for (const g of shape.grips) {
    if (g.at) {
      const [x, y] = [g.at[0] * s, g.at[1] * s];
      const common = { node, radius: g.radius * s, length: g.length * s, handPose: 'handle_grip' };
      if (g.kind === 'back') {
        const frame = { ...common, at: [0, y, -x], y: [0, 1, 0], z: [0, 0, -1] };
        grips.push({ ...frame, hands: 1, role: 'operate', name: 'backHandle' });
        handle.push({ ...frame, name: 'backHandle', kind: 'bar', motion: 'fixed', arm: 0, min: null, max: null });
        continue;
      }
      for (const sx of [1, -1]) {
        const name = sx > 0 ? 'rightHandle' : 'leftHandle';
        const frame = { ...common, at: [sx * x, y, 0], y: g.kind === 'loop' ? [0, 0, 1] : [0, 1, 0], z: [sx, 0, 0] };
        grips.push({ ...frame, hands: heavy ? 2 : 1, role: 'support', name });
        handle.push({ ...frame, name, kind: 'bar', motion: 'fixed', arm: 0, min: null, max: null });
      }
      continue;
    }
    const y = g.y * s;
    let r = 0;
    for (const p of profile) if (Math.abs(p[1] - y) < 0.006) r = Math.max(r, p[0]);
    const small = r <= 0.048;
    const frame = { node, at: [0, y, 0], y: [0, 1, 0], radius: r, length: Math.min(0.09, 0.5 * r + 0.03), handPose: r < 0.014 ? 'writing_pinch' : small ? 'handle_grip' : 'cup_cradle' };
    if (small) grips.push({ ...frame, z: [0, 0, 1], hands: 1, role: heavy ? 'steady' : 'support', name: g.kind });
    else for (const sx of [1, -1]) grips.push({ ...frame, z: [sx, 0, 0], hands: 2, role: 'support', name: `${g.kind}${sx > 0 ? 'Right' : 'Left'}` });
  }
  return { grips, ...(handle.length ? { handle } : {}) };
}

/** Lean of a pointed vessel against a wall behind it: toe on the floor, shoulder on the wall. */
function leanAgainstWall(outer, com, angle) {
  // Tilted back by `angle` about the toe, the wall touches whatever reaches furthest to -Z.
  let reach = 0;
  let touch = 0;
  for (const [r, y] of outer) {
    const z = y * Math.sin(angle) + r * Math.cos(angle);
    if (z > reach) { reach = z; touch = y * Math.cos(angle) - r * Math.sin(angle); }
  }
  const lever = com[1] * Math.sin(angle);
  return { angle, wallZ: -reach, touchY: touch, friction: lever / touch };
}

/**
 * Free-standing iron ring on three splayed legs that carries a pointed amphora upright.
 * `ring` is the inside radius and `ringY` the height of the hoop.
 */
export function createAmphoraStand(K, parent, opts = {}) {
  const { ring = 0.1395, ringY = 0.43, spread = 0.31, iron = finish(K, 'black_iron') } = opts;
  const name = uid('AmphoraStand', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const bar = 0.0075;
  K.ring(g, iron, 0, ringY, 0, ring + bar, bar, 48, 10).name = `${name}.hoop`;
  K.ring(g, iron, 0, 0.14, 0, 0.145, bar * 0.8, 40, 8).name = `${name}.brace`;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
    const [sn, cs] = [Math.sin(a), Math.cos(a)];
    const points = [[ring + bar, ringY + 0.004], [ring + 0.016, ringY - 0.09], [ring + 0.036, 0.2], [spread - 0.075, 0.072], [spread - 0.028, 0.015], [spread, bar]];
    const geo = sweepGeometry(K, points.map(([r, y]) => [r * sn, y, r * cs]), { width: bar * 2, side: [cs, 0, -sn], tubular: 32 });
    geo.computeBoundingBox();
    if (geo.boundingBox && Math.abs(geo.boundingBox.min.y) > 1e-5) geo.translate(0, -geo.boundingBox.min.y, 0);
    K.solid(K.mesh(g, geo, iron)).name = `${name}.leg`;
    K.rod(g, iron, [0.144 * sn, 0.14, 0.144 * cs], [(ring + 0.052) * sn, 0.152, (ring + 0.052) * cs], bar * 0.7, 8).name = `${name}.stay`;
  }
  const feet = [0, 1, 2].map((i) => (i / 3) * Math.PI * 2 + Math.PI / 6).map((a) => [spread * Math.sin(a), spread * Math.cos(a)]);
  tagProp(g, { id: name, held: Boolean(opts.held), stackTop: { y: 0, hull: feet, kind: 'flush' }, com: 'measured', ...bodySpec(g, VESSEL_VARIANTS['stand.amphora_ring']) });
  return expose(g, {}, {}, { ring, ringY, spread });
}

/**
 * Builds one vessel standing on local `y = 0`.
 *
 *   variant  key of `VESSEL_VARIANTS` without its family, such as `'meiping_yuan'`
 *   height   overall height in metres; the whole form scales with it
 *   rest     pointed forms only: `'stand'` (default), `'lean'` against a wall behind, `'none'`
 *   content  `{ fill, fluid }` with `fluid` `'water'`, `'wine'` or `'oil'`; adds a liquid body
 *   lid      closes a Panathenaic amphora
 *
 * API: `setCarry(x, y, z, tiltX, tiltZ, yaw)` moves the vessel off its resting place,
 * `setLiquid(fill, extraX, extraZ)` levels the surface for the current pose, and `slosh(t,
 * motion, out)` gives the extra tilt carrying causes.
 */
export function createVessel(K, parent, opts = {}) {
  const key = opts.variant ?? 'meiping_yuan';
  const shape = VESSEL_SHAPES[key];
  if (!shape) throw new RangeError(`createVessel: unknown variant "${key}" (expected ${KEYS.join(', ')})`);
  const row = VESSEL_VARIANTS[`vessel.${key}`];
  const tall = shape.topY ?? shape.H;
  if (opts.height !== undefined && !(opts.height > 0 && Number.isFinite(opts.height))) throw new RangeError('createVessel: height must be a positive number of metres');
  const s = (opts.height ?? tall) / tall;
  const rest = shape.pointed ? opts.rest ?? 'stand' : 'none';
  if (!['stand', 'lean', 'none'].includes(rest)) throw new RangeError(`createVessel: unknown rest "${rest}" (expected stand, lean, none)`);

  const name = uid('Vessel', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const body = K.dynamic(g, `${name}.body`);
  const own = bodyMaterial(K, shape.body);
  const outer = smoothProfile(scaleProfile(shape.outer, s), 0.0075 * s);
  const wall = typeof shape.wall === 'function' ? (y) => shape.wall(y / s) * s : shape.wall * s;
  const built = vesselGeometry(K, outer, {
    wall, floorY: shape.floorY * s, recess: shape.recess && shape.recess.map((v) => v * s),
    segs: opts.segments ?? (shape.warp ? 96 : 64), warp: shape.warp ? (p, inside, th) => shape.warp(p, inside, th, s) : null,
  });
  const put = (part, geo, material, matrix) => {
    if (matrix) geo.applyMatrix4(matrix);
    const mesh = K.solid(K.mesh(body, geo, material));
    mesh.name = `${name}.${part}`;
    if (material.transparent) {
      mesh.renderOrder = 4;
      mesh.userData.nxNoOcclude = true;
      glassSkin(K, mesh);
    }
    return mesh;
  };
  put('wall', built.geometry, own);
  shape.pots?.({
    K, s, opts, profile: outer, inner: built.inner, warp: shape.warp ? (p, inside, th) => shape.warp(p, inside, th, s) : null, block: (w, h, d) => boxGeometry(w * s, h * s, d * s),
    add: (part, key2, geo, matrix = null) => put(part, geo, key2 ? finish(K, key2) : own, matrix),
  });

  // Mouth at the lowest point of the lip, with the inner wall as equal-area radii below it.
  const mouthY = (shape.lipLow ?? shape.H) * s;
  const inner = [];
  for (const p of built.inner) {
    const r = Math.sqrt(p[0] * p[2]);
    if (p[1] >= mouthY - 1e-6) { inner.push([r, 0]); break; }
    inner.push([r, p[1] - mouthY]);
  }
  const depth = -inner[0][1];
  const mouth = inner[inner.length - 1][0];

  const spec = bodySpec(g, { ...row, body: { ...row.body, fallback: shape.stuff } });
  let lean = null;
  let stand = null;
  const tag = { id: name, key: opts.key ?? true, com: 'measured', ...spec, variant: row };
  if (rest === 'stand') {
    const ringY = 0.43 * s;
    let ring = 0;
    for (const p of outer) if (Math.abs(p[1] - ringY) < 0.02 * s) ring = Math.max(ring, p[0]);
    stand = createAmphoraStand(K, g, { name: `${name}.stand`, ring: ring + 0.0008, ringY, spread: 0.31 * s, held: Boolean(opts.held) });
    // The stand carries the amphora, so its feet are what has to be overturned.
    tag.footprint = stand.userData.nx.prop.localBaseHull;
    tag.stackParentId = stand.userData.nx.prop.id;
  } else if (rest === 'lean') {
    lean = leanAgainstWall(outer, spec.body.com, 11 * DEG);
    tag.mounted = true;
  }
  if (opts.held) tag.held = true;
  const sway = new T.Euler(lean ? -lean.angle : 0, 0, 0);
  body.rotation.copy(sway);
  tagProp(g, tag);
  tagAnchors(g, {
    vessel: { node: body, at: [0, mouthY, 0], y: [0, 1, 0], z: [0, 0, 1], radius: mouth, depth, profile: inner },
    ...gripFrames(shape, body, s, outer, spec.body.mass),
  });

  const absolute = inner.map(([r, y]) => [r, y + mouthY]);
  const content = opts.content ?? null;
  const liquid = content ? createLiquidBody(K, body, absolute, { name: `${name}.liquid`, fluid: content.fluid ?? 'water', fill: content.fill ?? 0.6 }) : null;
  const up = new T.Vector3();
  const turn = new T.Quaternion();
  const extra = new T.Quaternion();
  const euler = new T.Euler();
  const carry = { x: 0, y: 0, z: 0 };

  function setCarry(x = 0, y = 0, z = 0, tiltX = 0, tiltZ = 0, yaw = 0) {
    carry.x = x; carry.y = y; carry.z = z;
    body.position.set(x, y, z);
    body.rotation.set(sway.x + tiltX, yaw, tiltZ);
    if (liquid) setLiquid(liquid.state.fill);
  }
  /** Levels the liquid for the vessel's present pose; `extraX`, `extraZ` add a slosh tilt. */
  function setLiquid(fill, extraX = 0, extraZ = 0) {
    if (!liquid) throw new RangeError(`${name}: build the vessel with a content option to fill it`);
    g.updateWorldMatrix(true, false);
    body.updateMatrix();
    g.getWorldQuaternion(turn).multiply(body.quaternion);
    if (extraX || extraZ) turn.multiply(extra.setFromEuler(euler.set(extraX, 0, extraZ)));
    up.set(0, 1, 0).applyQuaternion(turn.invert());
    return liquid.setUp(fill, up.x, up.y, up.z);
  }

  const api = {
    setCarry,
    ...(liquid ? { setLiquid, slosh: (t, motion, out) => sloshOf(liquid.slices, liquid.state.fill, motion, t, out), liquidState: () => liquid.state } : {}),
  };
  const capacity = liquidPart(inner, 0).capacity;
  return expose(g, api, { body, ...(stand ? { stand } : {}), ...(liquid ? { liquid: liquid.mesh } : {}) }, {
    variant: key, height: tall * s, mouthY, mouthRadius: mouth, floorY: mouthY - depth, capacity, wall: typeof wall === 'function' ? wall(0) : wall,
    rest, lean, baseHull: g.userData.nx.prop.localBaseHull, inner: absolute, outer,
    pourAngle: (fill) => (liquid ? pourAngle(liquid.slices, fill) : null),
  });
}

/** Factories of this module, for the catalog registry. */
export const VESSEL_CATALOG = Object.freeze({ createVessel, createAmphoraStand });

/** Vessel keys in catalog order, for sheets and pickers. */
export const VESSEL_KEYS = Object.freeze(KEYS.slice());

