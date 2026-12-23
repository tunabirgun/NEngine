/**
 * NEngine Footwear Audit (Pure CPU)
 *
 * `auditFootwear()` looks at shoes that stand somewhere, `auditWornFootwear()` at shoes on the feet of a figure that moves:
 *
 *   SOLE_OFF_GROUND    heel or ball of the foot does not touch what the shoe stands on
 *   SOLE_IN_GROUND     part of the sole is below it
 *   WRONG_LENGTH       a shoe is longer or shorter than it says, or a worn one does not cover the foot
 *   WRONG_SIDE         a right shoe is shaped for the left foot, or the other way round
 *   OPEN_SURFACE       a part has a hole or is turned inside out
 *   SHOES_OVERLAP      the shoes of a pair stand in each other
 *   HEM_OPEN           there is a gap between shoe and trousers
 *   THROUGH_TROUSERS   a boot comes through the trousers, or the trousers through a boot they are tucked into
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { withChecked } from './proof.js';
import { auditManifolds } from './physics_audit.js';

export const FOOTWEAR_VIOLATION_CODES = Object.freeze(['SOLE_OFF_GROUND', 'SOLE_IN_GROUND', 'WRONG_LENGTH', 'WRONG_SIDE', 'OPEN_SURFACE', 'SHOES_OVERLAP', 'HEM_OPEN', 'THROUGH_TROUSERS']);
export const FOOTWEAR_LIMITS = Object.freeze({
  touch: 0.0015, // m; how far heel and ball of a standing shoe may be from the ground
  sink: 0.001, // m; how far a standing sole may be in the ground
  length: 0.06, // share of the length that welt and round ends may add or take
  apart: 0, // m; least room between the shoes of a pair
  worn: 0.0035, // m at 1.77 m body height; how far a planted sole may be off the ground or in it while it rolls
  foot: 0.008, // rig units; how far a worn shoe may end before heel or toe of the foot, or behind it
  hem: 0.004, // rig units; how far shoe, sock or boot must reach past the hem
  cloth: 0.001, // rig units; how far one may come through the other
});

const HEEL = [0.02, 0.22];
const BALL = [0.62, 0.80];
// Heel and toe of the foot of a figure, seen from its ankle, and the height of the ankle, in rig units
const FOOT = Object.freeze({ heel: -0.055, toe: 0.192, ankle: 0.096 });

const collector = (violations) => (code, id, message, measured, required, more = {}) => violations.push({ code, id, message, measured, required, ...more });
const heightOf = (ground) => (typeof ground === 'function' ? ground : () => ground);

/** Calls `visit(point, mesh, index)` with every corner of the meshes below `object`, in the frame of `frame` or of the scene. */
function eachPoint(meshes, frame, visit) {
  const p = new T.Vector3();
  const into = new T.Matrix4();
  for (const mesh of meshes) {
    into.copy(mesh.matrixWorld);
    if (frame) into.premultiply(frame);
    const position = mesh.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) visit(p.fromBufferAttribute(position, i).applyMatrix4(into), mesh, i);
  }
}
const meshesOf = (object) => {
  const list = [];
  object.traverse((o) => { if (o.isMesh && o.visible) list.push(o); });
  return list;
};
function surfaces(object, id, add) {
  const report = auditManifolds(object);
  for (const o of [...report.open, ...report.inverted]) add('OPEN_SURFACE', id, `${o.mesh} is open or turned inside out`, o.boundary ?? 0, 0);
  return report.checked;
}

/**
 * Checks every shoe below `root` that was made by `createFootwear()`.
 *
 * @param {object} root
 * @param {object} [o]
 * @param {number | Function} [o.ground] - Height of what the shoes stand on, or `(x, z) => height`
 * @param {object} [o.limits]
 * @returns {{ ok: boolean, checked: object, violations: object[] }}
 */
export function auditFootwear(root, { ground = 0, limits = {} } = {}) {
  const X = { ...FOOTWEAR_LIMITS, ...limits };
  const violations = [];
  const add = collector(violations);
  const height = heightOf(ground);
  const checked = { shoes: 0, points: 0, surfaces: 0 };
  const pairs = new Map();
  root.updateMatrixWorld(true);
  root.traverse((shoe) => {
    const said = shoe.userData.footwear;
    if (!said) return;
    checked.shoes++;
    const id = shoe.name;
    const meshes = meshesOf(shoe);
    checked.surfaces += surfaces(shoe, id, add);
    const frame = shoe.parent.matrixWorld.clone().invert();
    // Place and heading of the shoe without its scale, so that a stretched one is measured as it stands there
    const own = new T.Matrix4().compose(shoe.position, shoe.quaternion, new T.Vector3(1, 1, 1)).invert().multiply(frame);
    const place = new T.Vector3();
    const low = { heel: Infinity, ball: Infinity, all: Infinity };
    let [from, to, swing, count] = [Infinity, -Infinity, 0, 0];
    const slices = Array.from({ length: 24 }, () => [Infinity, -Infinity]);
    eachPoint(meshes, null, (p) => {
      checked.points++;
      const above = p.y - height(p.x, p.z);
      place.copy(p).applyMatrix4(own);
      const share = place.z / said.length;
      low.all = Math.min(low.all, above);
      if (share >= HEEL[0] && share <= HEEL[1]) low.heel = Math.min(low.heel, above);
      if (share >= BALL[0] && share <= BALL[1]) low.ball = Math.min(low.ball, above);
      [from, to] = [Math.min(from, place.z), Math.max(to, place.z)];
      if (share > 0.5 && share < 0.8) { swing += place.x; count++; }
      p.applyMatrix4(frame);
      const slice = slices[Math.min(23, Math.max(0, Math.floor((p.z / said.length + 0.2) * 16)))];
      slice[0] = Math.min(slice[0], p.x);
      slice[1] = Math.max(slice[1], p.x);
    });
    if (low.all < -X.sink) add('SOLE_IN_GROUND', id, `${id} is ${(-low.all * 1000).toFixed(1)} mm in the ground`, low.all, -X.sink);
    for (const part of ['heel', 'ball']) if (low[part] > X.touch) add('SOLE_OFF_GROUND', id, `the ${part} of ${id} is ${(low[part] * 1000).toFixed(1)} mm above the ground`, low[part], X.touch);
    const off = (to - from) / said.length - 1;
    if (Math.abs(off) > X.length) add('WRONG_LENGTH', id, `${id} measures ${((to - from) * 1000).toFixed(0)} mm, not ${(said.length * 1000).toFixed(0)}`, off, X.length);
    // The ball of a foot swings outwards: to -x on the right foot, seen by somebody who looks towards +z
    if (swing / count > 0 !== (said.side === 'left')) add('WRONG_SIDE', id, `${id} is shaped for the other foot`, swing / count, 0);
    if (!pairs.has(shoe.parent)) pairs.set(shoe.parent, []);
    pairs.get(shoe.parent).push({ id, side: said.side, slices });
  });
  for (const shoes of pairs.values()) {
    const [right, left] = ['right', 'left'].map((side) => shoes.filter((s) => s.side === side));
    if (right.length !== 1 || left.length !== 1) continue;
    const room = Math.min(...left[0].slices.map((s, i) => s[0] - right[0].slices[i][1]));
    if (room < X.apart) add('SHOES_OVERLAP', left[0].id, `${left[0].id} stands ${(-room * 1000).toFixed(1)} mm in ${right[0].id}`, room, X.apart);
  }
  return withChecked({ ok: violations.length === 0, violations }, checked, { name: 'auditFootwear' });
}

/**
 * What can be seen of a trouser leg, against the height along the shin: `radius(along)` and the height of its `hem`.
 * The simple leg is a turned solid with few rings, a one-piece leg a cloth with many points; both are read from their mesh.
 */
function trousersOf(figure, i, shin, along) {
  const cloth = figure.garments?.parts.filter((m) => m.name.endsWith('.trouser'))[i];
  const rows = new Map();
  const note = (height, out) => {
    // A bent cloth has a height for every point, a solid the same few for all of them
    const key = Math.round(height * (cloth ? 200 : 1e5)) / (cloth ? 200 : 1e5);
    rows.set(key, Math.max(rows.get(key) ?? 0, out));
  };
  if (cloth) {
    const p = new T.Vector3();
    const position = cloth.geometry.attributes.position;
    for (let n = 0; n < position.count; n++) {
      const [height, out] = along(p.fromBufferAttribute(position, n));
      if (height < 0.8 * shin) note(height, out);
    }
  } else {
    const position = figure.legs[i].b.geometry.attributes.position;
    for (let n = 0; n < position.count; n++) note((0.5 - position.getY(n)) * shin, Math.hypot(position.getX(n), position.getZ(n)));
  }
  const list = [...rows].sort((a, b) => a[0] - b[0]);
  const radius = (height) => {
    if (height <= list[0][0]) return list[0][1];
    for (let n = 1; n < list.length; n++) {
      const [a, b] = [list[n - 1], list[n]];
      if (height <= b[0]) return a[1] + ((b[1] - a[1]) * (height - a[0])) / (b[0] - a[0]);
    }
    return list.at(-1)[1];
  };
  return { radius, hem: list[0][0], points: rows.size };
}

const SECTORS = 12;
const LAYER = 0.02;

/**
 * Checks shoes from `wearFootwear()` while the figure moves.
 *
 * @param {object} figure
 * @param {object} o
 * @param {number} [o.frames] - Number of poses
 * @param {Function} [o.evaluate] - `(frame) => void`, puts the figure into the pose of that frame
 * @param {number | Function} [o.ground] - As for `auditFootwear()`
 * @param {object} [o.limits]
 * @returns {{ ok: boolean, checked: object, violations: object[], worst: object }} `worst`: largest gap below and depth of a planted sole
 */
export function auditWornFootwear(figure, { frames = 1, evaluate = null, ground = 0, limits = {} } = {}) {
  assertClothesDraped(figure, 'auditWornFootwear');
  const shoes = figure.footwear;
  if (!shoes) throw new TypeError(`auditWornFootwear: ${figure.name} wears no footwear from wearFootwear()`);
  const X = { ...FOOTWEAR_LIMITS, ...limits };
  const height = heightOf(ground);
  const found = new Map();
  const checked = { feet: 0, planted: 0, points: 0, surfaces: 0, trousers: 0 };
  const worst = { above: 0, below: 0 };
  // Of the same fault on the same foot only the worst frame is kept
  const add = (code, foot, frame, message, measured, required) => {
    const key = `${code}/${foot}`;
    const by = Math.abs(measured - required);
    if (!found.has(key) || by > found.get(key).by) found.set(key, { by, violation: { code, id: `${figure.name}.${foot}`, frame, message, measured, required } });
  };
  for (const meshes of shoes.meshes) for (const mesh of meshes) {
    const report = auditManifolds(mesh);
    checked.surfaces += report.checked;
    if (!report.ok) add('OPEN_SURFACE', mesh.userData.nxFootwear, 0, `${mesh.name} is open or turned inside out`, 1, 0);
  }
  const toBody = new T.Matrix4();
  const [axis, d] = [new T.Vector3(), new T.Vector3()];
  const [u, w] = [new T.Vector3(), new T.Vector3()];
  for (let f = 0; f < frames; f++) {
    evaluate?.(f);
    assertClothesDraped(figure, 'auditWornFootwear');
    figure.root.updateWorldMatrix(true, true);
    toBody.copy(figure.body.matrixWorld).invert();
    figure.legs.forEach((leg, i) => {
      const meshes = shoes.meshes[i];
      const foot = meshes[0].userData.nxFootwear;
      checked.feet++;

      // Sole against the ground
      let above = Infinity;
      eachPoint(meshes, null, (p) => { above = Math.min(above, p.y - height(p.x, p.z)); checked.points++; });
      const allowed = X.worn * figure.scale;
      if (figure.state.feet[i].planted) {
        checked.planted++;
        worst.above = Math.max(worst.above, above);
        if (above > allowed) add('SOLE_OFF_GROUND', foot, f, `planted shoe is ${(above * 1000).toFixed(1)} mm above the ground`, above, allowed);
      }
      worst.below = Math.min(worst.below, above);
      if (above < -allowed) add('SOLE_IN_GROUND', foot, f, `shoe is ${(-above * 1000).toFixed(1)} mm in the ground`, above, -allowed);

      // Shoe against the foot
      if (Math.abs(leg.toePivot.rotation.x) < 0.02) {
        let [from, to, low] = [Infinity, -Infinity, Infinity];
        eachPoint(meshes, leg.end.matrixWorld.clone().invert(), (p, mesh, n) => {
          if (p.y > -0.03 || mesh.geometry.userData.nxShinShare?.[n] > 0) return;
          [from, to, low] = [Math.min(from, p.z), Math.max(to, p.z), Math.min(low, p.y)];
        });
        const miss = Math.max(Math.abs(from - FOOT.heel), Math.abs(to - FOOT.toe));
        if (miss > X.foot) add('WRONG_LENGTH', foot, f, `shoe and foot end ${(miss * 1000).toFixed(0)} mm apart`, miss, X.foot);
        if (Math.abs(low + FOOT.ankle) > X.foot) add('WRONG_LENGTH', foot, f, 'sole is not at the height of the foot', low, -FOOT.ankle);
      }

      // Shoe against the trousers, along the shin; 0 is the ankle
      axis.subVectors(leg.mid, leg.end.position);
      const shin = axis.length();
      axis.divideScalar(shin);
      u.set(1, 0, 0).addScaledVector(axis, -axis.x).normalize();
      w.crossVectors(axis, u);
      const inShin = (p) => {
        d.subVectors(p, leg.end.position);
        return [d.dot(axis), Math.hypot(d.dot(u), d.dot(w))];
      };
      const { radius: clothAt, hem, points: outline } = trousersOf(figure, i, shin, inShin);
      checked.trousers += outline;
      let top = -Infinity;
      let through = -Infinity;
      const wall = new Map();
      eachPoint(meshes, toBody, (p, mesh, i) => {
        const [along, out] = inShin(p);
        top = Math.max(top, along);
        // Only what goes with the shin belongs into the trousers; on the instep they rest
        if (along < hem + 0.004 || !(mesh.geometry.userData.nxShinShare?.[i] > 0.5)) return;
        if (!shoes.over) through = Math.max(through, out - clothAt(along));
        else {
          const key = Math.floor(along / LAYER) * SECTORS + Math.floor(((Math.atan2(d.dot(w), d.dot(u)) / (2 * Math.PI) + 1) % 1) * SECTORS);
          wall.set(key, Math.max(wall.get(key) ?? 0, out));
        }
      });
      if (shoes.over) for (const [key, out] of wall) if ((Math.floor(key / SECTORS) + 1) * LAYER < top - 0.012) through = Math.max(through, clothAt((Math.floor(key / SECTORS) + 0.5) * LAYER) - out);
      if (top < hem + X.hem) add('HEM_OPEN', foot, f, `shoe ends ${((hem - top) * 1000).toFixed(0)} mm below the hem`, top, hem + X.hem);
      if (through > X.cloth) add('THROUGH_TROUSERS', foot, f, `${!shoes.over ? 'shoe comes through the trousers' : 'trousers come through the boot'} by ${(through * 1000).toFixed(1)} mm`, through, X.cloth);
    });
  }
  const violations = [...found.values()].map((v) => v.violation);
  return withChecked({ ok: violations.length === 0, violations, worst }, checked, { name: 'auditWornFootwear' });
}
