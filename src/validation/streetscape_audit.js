/**
 * NEngine Streetscape Audit
 *
 *   auditSignLegibility   lettering against its worn ground, WCAG contrast on the painted pixels, and its clearance
 *   auditMounting         every screw, bracket and span ends in something solid
 *   auditLineEnds         both ends of every rope, wire and cable sit on a fixing
 *   auditWalkableRepairs  changes in level on walking surfaces
 *   auditStreetEra        signs, lamps and their light sources in the scene's year
 *   auditClearance        solids that pass through each other, before the atlas is finished
 *   auditStreetscape      all of them but the last
 *
 * Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`.
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { LEVEL_CHANGE_MAX } from '../library/streetscape/patches.js';
import { auditEraConsistency } from './lighting_audit.js';
import { collectEmitters } from '../core/emitter_tags.js';

/** Least distance from lettering to the edge of its field or to the next line, m. */
export const SIGN_MARGIN_MIN = 0.004;

/** Contrast below which large lettering is hard to read: WCAG 2.1, 1.4.3, large text. */
export const SIGN_CONTRAST_MIN = 3;

const report = () => {
  const r = { ok: true, checked: 0, violations: [] };
  r.add = (code, id, message, measured = null, required = null) => { r.ok = false; r.violations.push({ code, id, message, measured, required }); };
  return r;
};
const close = (r) => { delete r.add; return r; };
const eachTagged = (root, key, visit) => root.traverse((o) => { const t = o.userData.nx?.[key]; if (t) visit(o, t); });

export function auditSignLegibility(root, { min = SIGN_CONTRAST_MIN, margin = SIGN_MARGIN_MIN } = {}) {
  const r = report();
  eachTagged(root, 'sign', (o, s) => {
    if (!s.text) return;
    r.checked++;
    if (s.contrast === null) r.add('NOT_PAINTED', o.name, `${o.name} has no measured lettering; finish its atlas first`);
    else if (s.contrast < min) r.add('LOW_CONTRAST', o.name, `${o.name}: lettering stands at ${s.contrast.toFixed(2)}:1 on its ground`, s.contrast, min);
    if (s.margin !== null && s.margin < margin) r.add('CUT_OFF', o.name, `${o.name}: lettering ${s.margin < 0 ? 'runs' : 'comes to'} ${(Math.abs(s.margin) * 1000).toFixed(1)} mm ${s.margin < 0 ? 'over' : 'from'} the edge or the next line`, s.margin, margin);
  });
  return close(r);
}

const _e1 = new T.Vector3(), _e2 = new T.Vector3(), _p = new T.Vector3(), _q = new T.Vector3(), _s = new T.Vector3(), _d = new T.Vector3();
/** Position 0..1 along a-b where it meets a triangle, or -1. */
function meet(a, b, t) {
  _d.subVectors(b, a); _e1.subVectors(t[1], t[0]); _e2.subVectors(t[2], t[0]); _p.crossVectors(_d, _e2);
  const det = _e1.dot(_p);
  if (Math.abs(det) < 1e-12) return -1;
  _s.subVectors(a, t[0]);
  const u = _s.dot(_p) / det;
  if (u < 0 || u > 1) return -1;
  _q.crossVectors(_s, _e1);
  const v = _d.dot(_q) / det;
  if (v < 0 || u + v > 1) return -1;
  const w = _e2.dot(_q) / det;
  return w >= 0 && w <= 1 ? w : -1;
}
function trianglesOf(mesh, slack = 0) {
  const g = mesh.geometry, p = g.attributes.position, ix = g.index, n = ix ? ix.count : p.count, out = [], c = new T.Vector3(), k = new T.Vector3(1, 1, 1);
  if (slack) { g.computeBoundingBox(); g.boundingBox.getCenter(c); const z = g.boundingBox.getSize(new T.Vector3()); for (const a of ['x', 'y', 'z']) k[a] = z[a] > 2.5 * slack ? 1 - (2 * slack) / z[a] : 0.4; }
  for (let i = 0; i < n; i += 3) {
    const t = [0, 1, 2].map((j) => { const v = new T.Vector3().fromBufferAttribute(p, ix ? ix.getX(i + j) : i + j); if (slack) v.sub(c).multiply(k).add(c); return v.applyMatrix4(mesh.matrixWorld); });
    out.push({ t, b: new T.Box3().setFromPoints(t) });
  }
  return out;
}
const inside = (o, root) => { for (let q = o; q; q = q.parent) if (q === root) return true; return false; };
const shown = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };

/** `reach`: how far behind the mounting plane a wall may start, m. */
export function auditMounting(root, { reach = 0.012 } = {}) {
  assertClothesDraped(root, 'auditMounting');
  const r = report();
  root.updateMatrixWorld(true);
  const meshes = [];
  root.traverse((o) => { if (o.isMesh && shown(o) && !o.userData.nxOpen && !o.material?.transparent) meshes.push({ o, b: new T.Box3().setFromObject(o), soup: null }); });
  const check = (o, tag) => {
    if (!['screwed', 'bracket', 'hung', 'strung'].includes(tag.mount)) return;
    r.checked++;
    if (!tag.mounts.length) { r.add('NO_FIXING', o.name, `${o.name} is ${tag.mount} but no fixing reaches its mounting plane`, 0, 1); return; }
    for (const m of tag.mounts) {
      const n = new T.Vector3(...m.normal).transformDirection(o.matrixWorld), at = new T.Vector3(...m.at).applyMatrix4(o.matrixWorld), a = at.clone().addScaledVector(n, 0.004), b = at.clone().addScaledVector(n, -reach), ray = new T.Box3().setFromPoints([a, b]);
      const held = meshes.some((e) => { if (inside(e.o, o) || !e.b.intersectsBox(ray)) return false; e.soup ??= trianglesOf(e.o); return e.soup.some((q) => q.b.intersectsBox(ray) && meet(a, b, q.t) >= 0); });
      if (!held) { r.add('FLOATING', o.name, `${o.name}: no wall within ${(reach * 1000).toFixed(0)} mm behind the fixing at ${at.toArray().map((v) => v.toFixed(2)).join(', ')}`, null, reach); return; }
    }
  };
  eachTagged(root, 'sign', check);
  eachTagged(root, 'streetlamp', check);
  return close(r);
}

/** Ends of `line()` against the attachment points of fixings. `tolerance` in metres. */
export function auditLineEnds(root, { tolerance = 0.004 } = {}) {
  const r = report(), held = [], lines = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!shown(o)) return;
    for (const p of o.userData.nxAttach ?? []) held.push(new T.Vector3(...p).applyMatrix4(o.matrixWorld));
    if (o.userData.nxLine) lines.push(o);
  });
  for (const o of lines) for (const end of ['a', 'b']) {
    r.checked++;
    const p = new T.Vector3(...o.userData.nxLine[end]).applyMatrix4(o.matrixWorld), d = held.reduce((m, q) => Math.min(m, q.distanceTo(p)), Infinity);
    if (d > tolerance) r.add('LOOSE_END', o.name, `${o.name}: end ${end} is ${Number.isFinite(d) ? `${(d * 1000).toFixed(0)} mm from` : 'without'} a fixing`, d, tolerance);
  }
  return close(r);
}

/** `paths`: world rectangles `{ minX, maxX, minZ, maxZ }` where people walk; without them every repair counts. */
export function auditWalkableRepairs(root, { max = LEVEL_CHANGE_MAX, paths = null } = {}) {
  const r = report(), p = new T.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    for (const q of o.userData.nxPatches ?? []) {
      o.getWorldPosition(p);
      if (paths && !paths.some((a) => p.x >= a.minX && p.x <= a.maxX && p.z >= a.minZ && p.z <= a.maxZ)) continue;
      r.checked++;
      if (Math.abs(q.heightStep) > max) r.add('TRIP', o.name || q.cause, `${q.cause} in ${q.material} changes the level by ${(q.heightStep * 1000).toFixed(1)} mm`, Math.abs(q.heightStep), max);
    }
  });
  return close(r);
}

/** `allow`: names of objects that stand outside their period on purpose. */
export function auditStreetEra(root, { year, allow = [] } = {}) {
  if (!Number.isFinite(year)) throw new RangeError('auditStreetEra: year is required');
  const r = report(), check = (o, t) => { r.checked++; const [from, to] = t.era; if (!allow.includes(o.name) && (year < from || (to !== null && year > to + 60))) r.add('ANACHRONISM', o.name, `${o.name} (${t.variant}) belongs to ${from} to ${to ?? 'today'}`, year, t.era); };
  eachTagged(root, 'sign', check);
  eachTagged(root, 'streetlamp', check);
  for (const v of auditEraConsistency(collectEmitters(root), { year, allow }).violations) r.add('LIGHT_SOURCE_ERA', v.id ?? null, v.message ?? 'a light source stands outside its years', year);
  return close(r);
}

/**
 * Pieces of an atlas that pass through the scene or through another object of the atlas. Call before
 * `atlas.finish()`. Pieces shrink by `slack` first, so touching is allowed; decals lie on surfaces and
 * fixings enter them, so both are left out. `ignore(mesh)` excuses scene meshes.
 */
export function auditClearance(atlas, scene, { slack = 0.004, ignore = () => false } = {}) {
  assertClothesDraped(scene, 'auditClearance');
  const r = report(), inFixing = (o) => { for (let q = o; q; q = q.parent) if (q.userData.nxFixing || q.name?.startsWith('fixing.')) return true; return false; };
  const owner = (o) => { for (let q = o; q; q = q.parent) if (q.userData.nx?.sign || q.userData.nx?.streetlamp) return q; return o.parent; };
  scene.updateMatrixWorld(true);
  const mine = new Set(atlas.bound.map((b) => b.mesh)), pieces = [...mine].filter((m) => m.material !== atlas.mats.decal && m.userData.nxOpen !== 'sheet' && !inFixing(m)).map((m) => ({ o: m, own: owner(m), b: new T.Box3().setFromObject(m), soup: null }));
  const others = [];
  scene.traverse((o) => { if (o.isMesh && shown(o) && !mine.has(o) && !inFixing(o) && !ignore(o)) others.push({ o, own: owner(o), b: new T.Box3().setFromObject(o), soup: null }); });
  const crosses = (A, B) => A.some((x) => B.some((y) => { if (!x.b.intersectsBox(y.b)) return false; for (let i = 0; i < 3; i++) if (meet(x.t[i], x.t[(i + 1) % 3], y.t) > 0 || meet(y.t[i], y.t[(i + 1) % 3], x.t) > 0) return true; return false; }));
  const seen = new Set();
  pieces.forEach((a, i) => {
    r.checked++;
    for (const b of [...others, ...pieces.slice(i + 1)]) {
      if (a.own === b.own || !a.b.intersectsBox(b.b)) continue;
      a.soup ??= trianglesOf(a.o, slack); b.soup ??= trianglesOf(b.o, mine.has(b.o) ? slack : 0);
      const key = `${a.own.name}|${b.o.name || b.own?.name}`;
      if (!seen.has(key) && crosses(a.soup, b.soup.filter((q) => q.b.intersectsBox(a.b)))) { seen.add(key); r.add('PASSES_THROUGH', a.own.name, `${a.own.name} cuts into ${b.o.name || b.own?.name || 'the scene'}`); }
    }
  });
  return close(r);
}

export function auditStreetscape(root, { year = null, allow = [], paths = null, min, reach } = {}) {
  assertClothesDraped(root, 'auditStreetscape');
  const parts = { legibility: auditSignLegibility(root, { min }), mounting: auditMounting(root, { reach }), lines: auditLineEnds(root), walking: auditWalkableRepairs(root, { paths }), ...(year === null ? {} : { era: auditStreetEra(root, { year, allow }) }) };
  const violations = Object.values(parts).flatMap((p) => p.violations);
  return { ok: violations.length === 0, violations, checked: Object.fromEntries(Object.entries(parts).map(([k, p]) => [k, p.checked])) };
}
