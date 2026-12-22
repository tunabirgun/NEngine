/**
 * NEngine Chandeliers & Hanging Lights Catalog (1:1 Metres)
 *
 * Sixteen hung fixtures from a Byzantine polycandelon to an LED ring, each with its period's light
 * source, its real weight and its real, nearly undamped swing.
 *
 *   createHangingLight(K, parent, { variant, drop, ... })   origin at the ceiling hook
 *   planHang({ variant, ceilingY, ... })                    drop height with head clearance
 *   hangFixture(K, parent, { variant, ceilingY, ... })      both together
 *   fixture.userData.api.planSwing({ disturbances, wind })  seek-safe pendulum motion
 *
 * Suspension hardware (hook, chain, rod, cord) carries no mass in the measured body, as the
 * museum weights exclude it. Every setter is a pure function of its arguments and allocates
 * nothing; planning allocates once.
 */

import * as T from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { uid, seat, expose } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { airDampingRatio, compoundPendulum, defineVariants } from './physical.js';
import { createCollector, finish, glassSkin, placed, sweepGeometry, turnedGeometry } from './vessels/forms.js';
import { FIXTURES } from './hanging_lights/fixtures.js';
import { LIGHT_ROWS, LIGHT_FIXTURE_SOURCES } from './hanging_lights/rows.js';
import { CANDLE_HOLDER_ROWS, CANDLE_HOLDER_SOURCES, HOLDERS } from './hanging_lights/holders.js';
import { LIGHTING_TIMES, createSourceBank, filamentStart, tubeStart } from './hanging_lights/sources.js';
import { REFERENCE_SWING, applyLean, planSwing } from './hanging_lights/suspension.js';
import { tagLine } from '../validation/connection_audit.js';
import { limitNearLight } from './hanging_lights/near_light.js';
import { localAir } from './hanging_lights/air.js';

export { LIGHT_FIXTURE_SOURCES } from './hanging_lights/rows.js';
export { CANDLE_HOLDER_SOURCES } from './hanging_lights/holders.js';
export { CANDLE_BURN, LIGHTING_TIMES, candleBurnRate, filamentStart, tubeStart } from './hanging_lights/sources.js';
export { REFERENCE_SWING, applyLean, planSwing } from './hanging_lights/suspension.js';
export { lightSpread, limitNearLight, nearLightGlsl } from './hanging_lights/near_light.js';

const HOOK = 0.035; // ceiling to pivot
const KEYS = Object.keys(FIXTURES);
const HOLDER_KEYS = Object.keys(HOLDERS);

export const HANGING_LIGHT_VARIANTS = defineVariants(LIGHT_ROWS, { sources: LIGHT_FIXTURE_SOURCES });
export const HANGING_LIGHT_KEYS = Object.freeze(KEYS.slice());
export const CANDLE_HOLDER_VARIANTS = defineVariants(CANDLE_HOLDER_ROWS, { sources: CANDLE_HOLDER_SOURCES });
export const CANDLE_HOLDER_KEYS = Object.freeze(HOLDER_KEYS.slice());

/** Clear height kept under a fixture where people walk, m: 80 inches, ADA Standards (2010) 307.4. */
export const HEAD_CLEARANCE = 2.03;
/** Height of the lowest point above a table that people sit at, m; common practice, assumed. */
export const TABLE_CLEARANCE = 0.75;

function specOf(variant, fn) {
  const spec = FIXTURES[variant];
  if (!spec) throw new RangeError(`${fn}: unknown variant "${variant}" (expected ${KEYS.join(', ')})`);
  return spec;
}

const boxGeometry = (w, h, d) => {
  const e = 0.12 * Math.min(w, h, d);
  return T.RoundedBoxGeometry ? new T.RoundedBoxGeometry(w, h, d, 2, Math.min(e, 0.006)) : new T.BoxGeometry(w, h, d);
};

/*
 * Links laid from the fixture upward, so a draw range can stop at the pivot. Each link bears on
 * the next: the lowest runs under the wire of the fixture's eye, the highest over that of the hook
 * `length` metres above, and the size of the links gives a little so that both fit exactly.
 * `spare` metres of further links wait above the hook.
 */
function chainGeometry(K, length, { link, bar, eye, hook, spare = 0 }) {
  const y0 = eye.y - eye.wire - bar;
  const span = length + hook.wire + bar - y0;
  const n = Math.max(1, Math.round((span - 2 * bar) / (link - 4 * bar)));
  const half = (span + 2 * bar * (n - 1)) / (2 * n);
  const pitch = 2 * half - 2 * bar;
  const total = n + Math.ceil(spare / pitch - 1e-9);
  const wide = link * 0.3;
  const loop = sweepGeometry(K, [[0, half, 0], [wide * 0.8, half * 0.72, 0], [wide, 0, 0], [wide * 0.8, -half * 0.72, 0], [0, -half, 0], [-wide * 0.8, -half * 0.72, 0], [-wide, 0, 0], [-wide * 0.8, half * 0.72, 0]], { width: bar * 2, closed: true, tubular: 16, radial: 6, side: [0, 0, 1] });
  const list = Array.from({ length: total }, (_, i) => loop.clone().applyMatrix4(placed(0, y0 + half + i * pitch, 0, 0, ((i + 1) % 2) * (Math.PI / 2), 0)));
  const geo = list.length > 1 ? T.mergeGeometries(list, false) : list[0];
  return { geo, pitch, perLink: loop.index.count, count: total, usual: n };
}

/**
 * Builds a fixture whose local origin is the ceiling point it hangs from; everything is below.
 *
 *   variant    key of `HANGING_LIGHT_VARIANTS` without its family, such as `'brass_ball'`
 *   drop       ceiling to lowest point in metres (default: usual for the type)
 *   lowering   metres of chain that `setLowered(1)` pays out, for fixtures let down to be lit
 *   clusters   sectors pooled as separate lights (default 1); raise it for a wide fixture in a
 *              close shot, at one light slot each
 *   priority   claim on the scene's light slots
 *
 *   wind       wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
 *              fixture, in the axes of the scene
 *
 * API: `setSwing(x, z)`, `planSwing(opts)`, `poseSwing(plan, t)`, `setLowered(u)`, `setTime(t,
 * vx, vz)`, `setLevel(u)`, `setLit(u)`, `setSource(i, u)`, `setBurn(seconds)`, `sourcePoint(i,
 * out)`. Light goes through the emitter contract; the object owns no lights.
 */
export function createHangingLight(K, parent, opts = {}) {
  const variant = opts.variant ?? 'brass_ball';
  const spec = specOf(variant, 'createHangingLight');
  const row = HANGING_LIGHT_VARIANTS[`chandelier.${variant}`];
  const travel = opts.lowering ?? 0;
  if (travel < 0 || !Number.isFinite(travel)) throw new RangeError('createHangingLight: lowering must be 0 or a length in metres');
  if (travel > 0 && !spec.travel) throw new RangeError(`createHangingLight: ${variant} was not let down to be lit; it has no lowering chain`);
  const least = spec.H + HOOK + 0.02;
  const drop = opts.drop ?? Math.max(spec.drop, least);
  if (!(drop >= least)) throw new RangeError(`createHangingLight: ${variant} needs a drop of at least ${least.toFixed(2)} m (got ${drop})`);

  const name = uid('HangingLight', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const swing = K.dynamic(g, `${name}.swing`, 0, -HOOK, 0);
  const length = drop - spec.H - HOOK; // chain between pivot and fixture
  const frame = K.dynamic(swing, `${name}.frame`, 0, -length, 0);

  const collector = createCollector(K, frame, name);
  const panels = [];
  const dropTiers = [];
  const c = {
    K, name, panels, frames: {}, hooks: null, block: boxGeometry,
    add: (part, material, geo, matrix = null) => collector.add(part, material, geo, matrix),
    around: (part, material, geo, n, matrix = null, phase = 0) => collector.around(part, material, geo, n, matrix, phase),
    drops: (d) => dropTiers.push(d),
  };
  const points = spec.build(c);
  const made = collector.flush();
  for (const d of dropTiers) {
    const node = K.dynamic(frame, `${name}.drops`, 0, d.y, 0);
    const own = createCollector(K, node, name);
    for (const at of d.at) own.add('drop', d.material, d.geometry, placed(...at));
    own.flush({ nxNoBake: true });
    d.node = node;
    node.matrixAutoUpdate = false;
    node.updateMatrix();
  }

  // Hook plate and suspension, outside the measured body and its size.
  const hardware = { nxNoCollide: true };
  const dark = spec.hang === 'cord' || spec.hang === 'wires' ? finish(K, variant === 'paper_lantern' ? 'black_iron' : 'white_metal') : finish(K, ['iron_ring', 'cross_beam', 'enamel_pendant'].includes(variant) ? 'black_iron' : variant === 'polycandelon' ? 'copper_dark' : variant === 'cut_crystal' ? 'silver_plate' : 'latten');
  const plate = spec.hang === 'wires' ? 0.062 : 0.046;
  const chained = spec.hang === 'chain';
  // A pair of parallel wires has a plate for each; every other suspension comes from one point.
  const pair = variant === 'batten' ? c.hooks : null;
  const canopy = K.anchor(g, `${name}.canopy`);
  const fasten = (geo) => {
    const mesh = K.solid(K.mesh(canopy, geo, dark));
    mesh.name = `${name}.canopy`;
    Object.assign(mesh.userData, hardware);
    return mesh;
  };
  const foot = chained ? [[0.009, -0.022], [0, -0.0225]] : [[0.009, -0.026], [0.007, -HOOK - 0.004], [0, -HOOK - 0.005]];
  for (const [x, , z] of pair || [[0, 0, 0]]) fasten(turnedGeometry(K, [[0, 0], [plate, 0, null, 1], [plate * 0.96, -0.008], [plate * 0.42, -0.019], ...foot], 28)).position.set(x, 0, z);
  let links = null;
  let line = null;
  let wires = null;
  if (chained) {
    // The top link rides on a ring under the plate, whose wire is the axis of the swing.
    const ring = { r: Math.min(0.3 * spec.link, 0.0125), wire: spec.bar };
    links = chainGeometry(K, length, { link: spec.link, bar: spec.bar, eye: c.hang, hook: ring, spare: travel });
    const hook = fasten(sweepGeometry(K, Array.from({ length: 16 }, (_, i) => [ring.r * Math.sin((i / 16) * 2 * Math.PI), ring.r * Math.cos((i / 16) * 2 * Math.PI), 0]), { width: 2 * ring.wire, closed: true, tubular: 32, radial: 8, side: [0, 0, 1] }));
    hook.position.set(0, -HOOK + ring.r, 0);
    // Across the top link, whichever way that one lies.
    hook.rotation.y = links.usual % 2 ? 0 : Math.PI / 2;
    line = K.solid(K.mesh(frame, links.geo, dark));
  } else if (pair) {
    wires = pair.map(([x, y, z]) => {
      const node = K.dynamic(g, `${name}.wire`, x, -HOOK, z);
      const mesh = K.solid(K.mesh(node, sweepGeometry(K, [[0, 0, 0], [0, (y - length) / 2, 0], [0, y - length, 0]], { width: spec.bar * 2, radial: 8, tubular: 4 }), dark));
      mesh.name = `${name}.line`;
      Object.assign(mesh.userData, hardware, { nxNoBake: true });
      return node;
    });
  } else {
    const list = (c.hooks || [[0, 0, 0]]).map(([x, y, z]) => sweepGeometry(K, [[x, y, z], [x / 2, (y + length) / 2, z / 2], [0, length, 0]], { width: spec.bar * 2, radial: 8, tubular: 4 }));
    line = K.solid(K.mesh(frame, list.length > 1 ? T.mergeGeometries(list, false) : list[0], dark));
  }
  if (line) {
    line.name = `${name}.line`;
    Object.assign(line.userData, hardware, { nxNoBake: true });
  }
  tagLine(g, { id: `${name}.suspension`, line: line ?? wires, ends: [{ fixing: canopy }], hung: Object.values(made).flat() });

  const flux = spec.bank.lumens ?? null;
  const n = points.length;
  const total = (flux ?? 13) * n;
  const bank = createSourceBank(K, g, frame, {
    name, points, panels, bulb: spec.bulbShape ? spec.bulbShape(K) : null, clusters: opts.clusters ?? 1, priority: opts.priority ?? 0, years: opts.years ?? null, ...spec.bank,
    look: { color: spec.bank.kind === 'candle' || spec.bank.kind === 'oil' ? '#E8A860' : spec.bank.source === 'fluorescent' ? '#E6EDE2' : '#EDC48C', intensity: Math.min(7, 0.7 + 0.62 * Math.log2(1 + total / 8)), distance: Math.min(9, 2.4 + 0.62 * Math.log2(1 + total / 8)), decay: 1.7 },
  });
  limitNearLight(K, g, points, bank.materials);
  // Light inside the metalwork must not be boxed in by it when a slot casts shadows.
  g.traverse((o) => {
    if (!o.isMesh) return;
    o.userData.nxNoShadow = true;
    if (o.material.transparent) {
      o.renderOrder = Math.max(o.renderOrder, 4);
      o.userData.nxNoOcclude = true;
    }
  });
  for (const list of Object.values(made)) for (const mesh of list) if (mesh.material.transparent && mesh.material.isMeshPhysicalMaterial) glassSkin(K, mesh);

  const body = bodySpec(g, row);
  tagProp(g, { id: name, key: Boolean(opts.key), mounted: true, dynamic: true, com: 'measured', ...body });
  const across = compoundPendulum(body.body, [0, -HOOK, 0], [1, 0, 0]);
  const zeta = airDampingRatio({ mass: body.mass, length: across.length, dragArea: spec.drag, amplitude: REFERENCE_SWING });
  const maxAngle = opts.maxAngle ?? 0.35;
  tagAnchors(g, {
    suspension: { node: swing, at: [0, 0, 0], y: [0, 1, 0], z: [0, 0, 1], length: across.length, equivalentLength: across.equivalentLength, rigid: spec.hang === 'rod', zeta, maxAngle },
    ...(c.frames.handle ? { handle: c.frames.handle.map((h) => ({ node: frame, ...h })) } : {}),
  });

  const lean = [0, 0];
  const dangle = [0, 0];
  let lowered = 0;
  function showLinks() {
    if (!links) return;
    line.geometry.setDrawRange(0, Math.min(links.count, links.usual + Math.ceil(lowered / links.pitch - 1e-9)) * links.perLink);
  }
  showLinks();

  // Two parallel wires keep what they carry level: lengthwise it travels without tilting, and
  // crosswise it turns about the line through both plates.
  function hangAt() {
    if (!wires) { applyLean(swing, lean); return; }
    swing.rotation.set(-lean[1], 0, 0);
    const reach = length - pair[0][1]; // to the eye on the fixture
    frame.position.set(reach * Math.sin(lean[0]), reach - length - reach * Math.cos(lean[0]), 0);
    for (let i = 0; i < wires.length; i++) wires[i].rotation.set(-lean[1], 0, lean[0], 'XZY');
  }
  /** Leans the fixture `x` toward +X and `z` toward +Z, radians from the vertical. */
  function setSwing(x = 0, z = 0) {
    lean[0] = x;
    lean[1] = z;
    hangAt();
  }
  /** Pays out chain: 0 hangs at its usual height, 1 is let down by `lowering` metres. */
  function setLowered(u) {
    lowered = Math.min(1, Math.max(0, u)) * travel;
    frame.position.y = -length - lowered;
    showLinks();
    return lowered;
  }
  // Small rotation of each drop about its own ring, as a shear of the whole tier.
  function setDrops(tier, x, z) {
    const e = tier.node.matrix.elements;
    e[4] = -Math.tan(x);
    e[6] = -Math.tan(z);
    tier.node.matrixWorldNeedsUpdate = true;
  }
  /** Poses the fixture and its pendants from a plan of `planSwing` at time `t`. */
  function poseSwing(plan, t) {
    plan.sample(t, lean);
    hangAt();
    for (let i = 0; i < dropTiers.length; i++) {
      const d = dropTiers[i];
      plan.sampleDrops(t, length + d.depth, d.length, dangle);
      setDrops(d, dangle[0], dangle[1]);
    }
    return lean;
  }
  const air = localAir(g, frame, opts.wind, bank.emitters[0].anchor);
  const setTime = (t, vx, vz) => { const v = air.at(t, vx, vz); bank.setTime(t, v[0], v[2]); };
  // Winds, gusts and pushes come from the room, whichever way the fixture itself is turned.
  const plan = ({ wind = opts.wind, disturbances = [], ...options } = {}) => planSwing({
    mass: body.mass, length: across.length, equivalentLength: across.equivalentLength, dragArea: spec.drag, maxAngle, ...options,
    wind: air.turned(wind), disturbances: disturbances.map((d) => ({ ...d, toward: air.toward(d.toward) })),
  });
  const sourcePoint = (i, out) => (bank.flames[i] ? bank.flames[i].getWorldPosition(out) : out.set(points[i].x, points[i].y, points[i].z).applyMatrix4(frame.matrixWorld));

  const how = { candle: 'taper', oil: 'oil', gas: 'gas', bulb: spec.bank.source === 'fluorescent' ? 'tube' : 'switch', panel: 'switch' }[spec.bank.kind];
  /** Level of a switched lamp `t` seconds after it is turned on. */
  const startLevel = (t) => (how === 'tube' ? tubeStart(t) : spec.bank.kind === 'panel' ? (t > 0 ? 1 : 0) : filamentStart(t));
  const api = {
    setSwing, planSwing: plan, poseSwing, setTime, setLevel: bank.setLevel, setLit: bank.setLit, setSource: bank.setSource, sourcePoint,
    ...(travel > 0 ? { setLowered } : {}), ...(bank.wax ? { setBurn: bank.setBurn } : {}), ...(how === 'switch' || how === 'tube' ? { startLevel } : {}),
  };
  const size = body.body.bounds;
  return expose(g, api, { swing, frame, lights: bank.emitters.map((e) => e.anchor) }, {
    variant, drop, height: spec.H, length: across.length, period: across.period, radius: Math.max(size.max[0], -size.min[0], size.max[2], -size.min[2]), mass: body.mass,
    dragArea: spec.drag, sources: n, lumens: bank.emitters.reduce((s, e) => s + e.lumens, 0), lighting: how, times: LIGHTING_TIMES[how],
    lightAll: LIGHTING_TIMES[how].light * n, extinguishAll: LIGHTING_TIMES[how].extinguish * n,
    burnRate: bank.rate, burnable: bank.burnable, lowering: travel, bank,
  });
}

/**
 * Drop of a fixture for a ceiling point, keeping people clear of it.
 *
 *   ceilingY   height of the hook in metres, or `(x, z) => height` for a vault
 *   floorY     walking level below (default 0)
 *   over       `'walkway'` (default) keeps `HEAD_CLEARANCE` under it, `'table'` hangs it
 *              `TABLE_CLEARANCE` above `tableY`, `'void'` keeps nothing clear (over a stair, altar)
 *   clearance  overrides that height
 *   walls      `{ minX, maxX, minZ, maxZ }`; limits the lean so a swing never meets a wall
 *
 * Returns `{ ok, y, drop, bottomY, clearance, maxAngle, reason }`. The drop is the usual one for
 * the type, shortened when people need the room; `ok` is false when even that does not fit.
 */
export function planHang({ variant = 'brass_ball', ceilingY, floorY = 0, x = 0, z = 0, over = 'walkway', tableY = 0.74, clearance = null, drop = null, walls = null }) {
  const spec = specOf(variant, 'planHang');
  const y = typeof ceilingY === 'function' ? ceilingY(x, z) : ceilingY;
  if (!Number.isFinite(y)) throw new RangeError('planHang: ceilingY must give a finite height');
  if (!['walkway', 'table', 'void'].includes(over)) throw new RangeError(`planHang: unknown setting "${over}" (expected walkway, table, void)`);
  const lowest = over === 'void' ? floorY + (clearance ?? 0) : over === 'table' ? tableY + (clearance ?? TABLE_CLEARANCE) : floorY + (clearance ?? HEAD_CLEARANCE);
  const least = spec.H + HOOK + 0.02;
  const most = y - lowest;
  const wish = drop ?? (over === 'table' ? most : Math.max(least, Math.min(spec.drop, (y - floorY) * 0.42)));
  const chosen = Math.min(wish, most);
  const ok = chosen >= least - 1e-9;
  const row = HANGING_LIGHT_VARIANTS[`chandelier.${variant}`];
  const radius = Math.max(row.dims.w, row.dims.d) / 2;
  let maxAngle = 0.35;
  let tight = null;
  if (walls) {
    const gap = Math.min(x - walls.minX, walls.maxX - x, z - walls.minZ, walls.maxZ - z) - radius;
    if (gap <= 0) tight = `needs ${radius.toFixed(2)} m to the nearest wall`;
    else maxAngle = Math.min(maxAngle, Math.asin(Math.min(1, gap / Math.max(0.2, chosen))));
  }
  return {
    ok: ok && !tight, y, drop: ok ? chosen : least, bottomY: y - (ok ? chosen : least), clearance: y - (ok ? chosen : least) - (over === 'table' ? tableY : floorY), maxAngle,
    reason: !ok ? `${variant} needs ${(lowest + least - floorY).toFixed(2)} m of height here and has ${(y - floorY).toFixed(2)} m` : tight,
  };
}

/** Plans the drop and builds the fixture at `(x, ceilingY, z)`. Throws when it cannot hang there. */
export function hangFixture(K, parent, { variant, ceilingY, floorY, over, tableY, clearance, walls, drop, ...opts } = {}) {
  const plan = planHang({ variant, ceilingY, floorY, over, tableY, clearance, walls, drop, x: opts.x, z: opts.z });
  if (!plan.ok) throw new RangeError(`hangFixture: ${plan.reason}`);
  const fixture = createHangingLight(K, parent, { ...opts, variant, y: plan.y, drop: plan.drop, maxAngle: opts.maxAngle ?? plan.maxAngle });
  fixture.userData.info.hang = plan;
  return fixture;
}

/**
 * Builds one standing or wall-mounted candle holder (`chamberstick_brass`,
 * `candlestick_baluster`, `candlestick_pair`, `candelabrum_three`, `candelabrum_five`,
 * `wall_sconce`, `torchere`). Free-standing forms rest on local `y = 0`; the wall sconce mounts
 * flush with `z = 0` projecting toward `+Z`.
 *
 *   variant    key of `CANDLE_HOLDER_VARIANTS` without its family
 *   spacing    pair separation in metres (`candlestick_pair` only, default 0.26)
 *   clusters   sectors pooled as separate lights (default 1)
 *   priority   claim on the scene's light slots
 *   wind       wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
 *              holder, in the axes of the scene
 *   held       marks a portable holder as carried by a figure
 *
 * API: `setCarry(x, y, z, tiltX, tiltZ, yaw)`, `setTime(t, vx, vz)`, `setLevel(u)`, `setLit(u)`,
 * `setSource(i, u)`, `setBurn(seconds)`, `sourcePoint(i, out)`.
 */
export function createCandleHolder(K, parent, opts = {}) {
  const variant = opts.variant ?? 'candlestick_baluster';
  const spec = HOLDERS[variant];
  if (!spec) throw new RangeError(`createCandleHolder: unknown variant "${variant}" (expected ${HOLDER_KEYS.join(', ')})`);
  const row = CANDLE_HOLDER_VARIANTS[`lamp.${variant}`];
  const name = uid('CandleHolder', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const frame = K.dynamic(g, `${name}.body`);

  const collector = createCollector(K, frame, name);
  const c = {
    K, name, grips: [], block: boxGeometry,
    add: (part, material, geo, matrix = null) => collector.add(part, material, geo, matrix),
    around: (part, material, geo, n, matrix = null, phase = 0) => collector.around(part, material, geo, n, matrix, phase),
  };
  const points = spec.build(c, opts);
  collector.flush();

  const n = points.length;
  const total = 13 * n;
  const bank = createSourceBank(K, g, frame, {
    name, points, clusters: opts.clusters ?? 1, priority: opts.priority ?? 0, years: opts.years ?? null, ...spec.bank,
    look: { color: '#E8A860', intensity: Math.min(4.2, 0.7 + 0.55 * Math.log2(1 + total / 8)), distance: Math.min(6.5, 2.0 + 0.55 * Math.log2(1 + total / 8)), decay: 1.7 },
  });
  limitNearLight(K, g, points, bank.materials);
  g.traverse((o) => {
    if (o.isMesh && o.name.endsWith('.flame')) o.userData.nxNoShadow = true;
  });

  const body = bodySpec(g, row);
  tagProp(g, {
    id: name, key: opts.key ?? !spec.mounted, mounted: Boolean(spec.mounted), held: Boolean(opts.held), dynamic: true, com: 'measured', ...body,
  });
  const firstPoint = points[0];
  const emberHost = bank.tiers[0].tops;
  tagAnchors(g, {
    ember: {
      node: emberHost,
      at: [firstPoint.x, 0.0035, firstPoint.z],
      y: [0, 0, 1],
      z: [0, 1, 0],
      radius: 0.0035,
      burnable: bank.burnable,
      rate: bank.rate,
    },
    ...(c.grips.length ? { grips: c.grips.map((gr) => ({ node: frame, ...gr })) } : {}),
  });

  const air = localAir(g, frame, opts.wind, bank.emitters[0].anchor);
  const setTime = (t, vx, vz) => { const v = air.at(t, vx, vz); bank.setTime(t, v[0], v[2]); };
  function setCarry(x = 0, y = 0, z = 0, tiltX = 0, tiltZ = 0, yaw = 0) {
    frame.position.set(x, y, z);
    frame.rotation.set(tiltX, yaw, tiltZ);
  }
  const sourcePoint = (i, out) => (bank.flames[i] ? bank.flames[i].getWorldPosition(out) : out.set(points[i].x, points[i].y, points[i].z).applyMatrix4(frame.matrixWorld));

  const api = {
    setCarry,
    setTime,
    setLevel: bank.setLevel,
    setLit: bank.setLit,
    setSource: bank.setSource,
    setBurn: bank.setBurn,
    sourcePoint,
  };
  return expose(g, api, { body: frame, lights: bank.emitters.map((e) => e.anchor) }, {
    variant,
    form: spec.form,
    mounted: Boolean(spec.mounted),
    mass: body.mass,
    sources: n,
    lumens: bank.emitters.reduce((s, e) => s + e.lumens, 0),
    lighting: 'taper',
    times: LIGHTING_TIMES.taper,
    lightAll: LIGHTING_TIMES.taper.light * n,
    extinguishAll: LIGHTING_TIMES.taper.extinguish * n,
    burnRate: bank.rate,
    burnable: bank.burnable,
    bank,
  });
}

export const HANGING_LIGHT_CATALOG = Object.freeze({ createHangingLight });
export const CANDLE_HOLDER_CATALOG = Object.freeze({ createCandleHolder });
