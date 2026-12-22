/**
 * Stems and branches in a vessel, cut from the plants of the botanical catalogs.
 *
 * Each stem is a straight cut end standing on the vessel floor, leaning until it touches the
 * wall at the tightest point below or at the lip, and carrying the catalog's own branch above.
 * Mass and centre of mass come from the meshes, so a tall arrangement can really overturn its
 * vase: the combined body is tagged on the arrangement and read by the tipping audit.
 */

import * as T from '../../core/three.js';
import { hash01 } from '../../core/math.js';
import { tagProp } from '../../validation/spatial_tags.js';
import { createFloweringShrub } from '../botanical_extended.js';
import { createPottedBotanical, createReedCluster } from '../organics.js';
import { expose, uid } from '../common.js';
import { measureBody } from '../bodies.js';
import { composeBody, liquidPart, tipAngle } from '../physical.js';
import { localAir } from '../hanging_lights/air.js';

const GOLDEN = 2.399963;

const shrub = (variant, height, spread, node) => ({ node, build: (K, seed) => createFloweringShrub(K, null, { variant, height, spread, seed, name: 'Cut' }) });
const potted = (kind, node) => ({ node, build: (K, seed) => createPottedBotanical(K, null, { kind, seed, scale: 1.4, name: 'Cut' }) });

/** Cut material by name: which plant it comes from and which of its nodes are single stems. */
export const STEM_KINDS = Object.freeze({
  hydrangea: shrub('hydrangea', 0.62, 0.46, 'branch'),
  rose: shrub('rose', 0.62, 0.4, 'branch'),
  camellia: shrub('camellia', 0.6, 0.44, 'branch'),
  lavender: shrub('lavender', 0.5, 0.4, 'spike'),
  olive: potted('olive', 'shoot'),
  ficus: potted('ficus', 'shoot'),
  fern: potted('fern', 'frond'),
  reed: { node: 'reed', build: (K, seed) => createReedCluster(K, null, { count: 9, height: 0.7, radius: 0.1, base: false, seed, name: 'Cut' }) },
});

// Fresh plant matter, kg/m^3 of modelled volume. Blooms are modelled as solid ovals that stand
// for loose petals, hence their low values. Working assumptions, not measurements.
const STEM_RULES = {
  mesh: {
    cut: { density: 900 }, cane: { density: 900 }, twig: { density: 900 }, spikeStem: { density: 900 }, rachis: { density: 900 }, blade: { density: 600 },
    corymb: { density: 90 }, floret: { density: 90 }, roseBud: { density: 260 }, rosePetal: { density: 260 }, camelliaPetal: { density: 260 },
    stamen: { density: 200 }, plume: { density: 150 }, drupe: { density: 1000 },
  },
  fallback: 'cork',
  material: {},
};

/**
 * Steepest lean from the vertical at which a stem of radius `rho`, standing on the floor `base`
 * metres behind the axis, still clears the inner wall `[radius, y]`. Returns `{ lean, y }`, the
 * angle and the height where it touches.
 */
export function restingLean(inner, base, rho) {
  const y0 = inner[0][1] + rho;
  let lean = 1.2;
  let y = inner[inner.length - 1][1];
  for (const [r, h] of inner) {
    if (h - y0 < 0.02) continue;
    const a = Math.atan2(r - rho * 1.15 + base, h - y0);
    if (a < lean) { lean = a; y = h; }
  }
  return { lean, y };
}

const _box = new T.Box3();

/**
 * Fills a vessel with cut stems.
 *
 *   stems    list of `{ kind, count, length?, lean? }`; `kind` is a key of `STEM_KINDS`,
 *            `length` the visible length in vessel heights (default 1.25), `lean` 0 (upright,
 *            held by its neighbours) to 1 (fallen as far as the lip allows)
 *   seed     fixes the arrangement
 *   turn     azimuth of the first stem in radians
 *   wind     wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
 *            vessel, in the axes of the scene
 *
 * Returns the arrangement group; `userData.info` holds `mass`, `tip` (radians, vessel, liquid
 * and stems together) and the contact of every stem. `api.setAir(t)` bends stems with `wind`.
 */
export function arrangeStems(K, vessel, { stems = [{ kind: 'olive', count: 3 }], seed = 1, turn = 0.4, wind = null, name: given } = {}) {
  const { info, anchors } = vessel.userData;
  if (!info?.inner || !anchors?.body) throw new RangeError('arrangeStems: vessel must come from createVessel');
  if (vessel.userData.arrangement) throw new RangeError(`arrangeStems: ${vessel.name} already holds an arrangement`);
  const name = given || uid('Stems', `${vessel.name}.stems`);
  const g = K.dynamic(anchors.body, name);
  const inner = info.inner;
  const contacts = [];
  const sway = [];
  let index = 0;
  for (const spec of stems) {
    const kind = STEM_KINDS[spec.kind];
    if (!kind) throw new RangeError(`arrangeStems: unknown stem "${spec.kind}" (expected ${Object.keys(STEM_KINDS).join(', ')})`);
    const pool = [];
    let round = 0;
    for (let n = 0; n < spec.count; n++, index++) {
      if (!pool.length) {
        const plant = kind.build(K, seed * 7 + index + round++);
        const found = [];
        plant.traverse((o) => { if (new RegExp(`\\.${kind.node}\\.\\d+(\\.s0)?$`).test(o.name) && !o.isMesh) found.push(o); });
        // Outer branches first: they carry the fuller heads.
        pool.push(...found);
      }
      const stem = pool.shift();
      stem.updateMatrixWorld(true);
      const spine = stem.children.find((o) => o.isMesh);
      spine.geometry.computeBoundingBox();
      _box.copy(spine.geometry.boundingBox);
      if (spine.scale.y !== 1) _box.max.y *= spine.scale.y;
      const natural = kind.node === 'reed' ? 0.7 : Math.hypot(_box.max.y, _box.max.z);
      const bow = kind.node === 'reed' ? 0 : Math.atan2(_box.max.z, _box.max.y);
      const wild = hash01(seed, 100 + index);
      const visible = info.height * (spec.length ?? 1.25) * (0.86 + 0.28 * wild);
      const scale = Math.min(1.7, Math.max(0.35, visible / natural));
      const rho = Math.max(0.0012, Math.min(0.006, Math.abs(_box.max.x) * scale * (kind.node === 'reed' ? 0.3 : 1)));
      const floorR = Math.max(0.001, inner[1][0] - rho * 1.4);
      const fallen = Math.min(1, Math.max(0, spec.lean ?? 0.35 + 0.65 * ((index % 3) / 2)));
      const base = floorR * (1.5 * fallen - 0.5);
      const azimuth = turn + index * GOLDEN + 0.35 * (hash01(seed, 200 + index) - 0.5);
      const touch = restingLean(inner, base, rho);
      const lean = Math.max(-0.35, touch.lean);
      const y0 = inner[0][1] + rho;
      const exit = Math.max(touch.y, inner[inner.length - 1][1]) + 0.004;
      const x0 = -base;
      const x1 = x0 + Math.tan(lean) * (exit - y0);
      const [sn, cs] = [Math.sin(azimuth), Math.cos(azimuth)];
      const over = 0.006;
      const cut = K.rod(g, spine.material, [x0 * sn, y0, x0 * cs], [(x1 + Math.tan(lean) * over) * sn, exit + over, (x1 + Math.tan(lean) * over) * cs], rho, 8);
      cut.name = `${name}.cut`;
      g.add(stem);
      stem.position.set(x1 * sn, exit, x1 * cs);
      stem.scale.setScalar(scale);
      stem.rotation.order = 'YXZ';
      stem.rotation.set(lean - bow, azimuth, 0);
      stem.name = `${name}.stem.${index}`;
      stem.traverse((o) => {
        if (!o.isMesh) return;
        const parts = o.name.split('.');
        o.name = `${name}.${parts[1] || 'leaf'}`;
      });
      sway.push({ stem, rest: lean - bow, azimuth, give: 0.012 * Math.min(2, visible / 0.3), seed: 300 + index });
      contacts.push({ kind: spec.kind, azimuth, lean, touchY: touch.y, base: [x0 * sn, y0, x0 * cs], exit: [x1 * sn, exit, x1 * cs], radius: rho, visible: natural * scale });
    }
  }

  const own = measureBody(g, STEM_RULES);
  const parts = [vessel.userData.nx.physics, own];
  const liquid = vessel.userData.api.liquidState?.();
  if (liquid?.volume > 0) {
    const { body } = liquidPart(inner, liquid.fill);
    if (body) parts.push(body);
  }
  const all = composeBody(parts);
  const hull = info.baseHull;
  const tip = tipAngle(all, hull, 0);
  const base = vessel.userData.nx.prop;
  base.stackTop = { y: 0, hull, kind: 'flush' };
  const tag = tagProp(g, {
    id: name, stackParentId: base.id, footprint: hull, held: base.held, mounted: base.mounted, com: all.com, mass: all.mass,
    body: { ...all, support: hull, bounds: { min: [Math.min(own.bounds.min[0], base.localMinX), 0, Math.min(own.bounds.min[2], base.localMinZ)], max: own.bounds.max.map((v, k) => Math.max(v, [base.localMaxX, base.localMaxY, base.localMaxZ][k])) } },
  });
  // The tag speaks for vessel, liquid and stems as one body standing on the vessel's foot.
  tag.localMinY = 0;
  vessel.userData.arrangement = { group: g, body: own };

  const around = localAir(g, g, wind);
  function setAir(t) {
    if (!wind) return;
    const air = around.at(t);
    const speed = Math.hypot(air[0], air[2]);
    const from = Math.atan2(air[0], air[2]);
    for (let i = 0; i < sway.length; i++) {
      const s = sway[i];
      const press = Math.min(0.22, s.give * speed * speed);
      const along = Math.cos(from - s.azimuth);
      const flutter = 0.25 * press * Math.sin(t * (5.1 + (s.seed % 7) * 0.31) + s.seed);
      s.stem.rotation.x = s.rest + press * along + flutter;
      s.stem.rotation.z = -press * Math.sin(from - s.azimuth);
    }
  }
  return expose(g, { setAir }, {}, { mass: own.mass, total: all.mass, com: all.com, tip: tip.angle, contacts, count: index });
}
