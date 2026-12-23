/**
 * NEngine Sign Audit
 *
 *   auditBrushLettering  every hand writes every letter; joined writing joins; dots and accents stand free,
 *                        cedillas hang on; capitals do not run into each other
 *   auditSignsSeen       how much of the lettering of every sign the camera sees through a loop, and what covers it
 *
 * Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`; `checked` counts what was looked at,
 * and a run that looked at nothing fails (`withChecked` in `proof.js`).
 */

import * as T from '../core/three.js';
import { withChecked } from './proof.js';
import { HAND_KEYS, missingStrokes, strokeLine, strokeContours } from '../library/streetscape/brush_lettering.js';

/** Letters of the Turkish alphabet with its circumflexed vowels, and those of English. */
export const BRUSH_LETTERS = Object.freeze({ capitals: 'AÂBCÇDEFGĞHIİÎJKLMNOÖPQRSŞTUÜÛVWXYZ', small: 'aâbcçdefgğhıiîjklmnoöpqrsştuüûvwxyz', others: '0123456789.,:·\'!?-+/%&()₺€' });

const report = () => { const r = { ok: true, violations: [] }; r.add = (code, id, message, measured = null, required = null) => { r.ok = false; r.violations.push({ code, id, message, measured, required }); }; return r; };
const close = (r, checked, name) => { delete r.add; return withChecked(r, checked, { name }); };

/** Do two convex pieces overlap by more than `slack`? */
function overlap(p, q, slack = 0) {
  for (const poly of [p, q]) for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length], l = Math.hypot(bx - ax, by - ay);
    if (l < 1e-9) continue;
    const nx = (by - ay) / l, ny = (ax - bx) / l;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, y] of p) { const d = x * nx + y * ny; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
    for (const [x, y] of q) { const d = x * nx + y * ny; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
    if (a1 - slack <= b0 || b1 - slack <= a0) return false;
  }
  return true;
}
const piecesOf = (strokes) => strokeContours({ strokes });
const touch = (a, b, slack) => a.some((p) => b.some((q) => overlap(p, q, slack)));

/**
 * hands: keys to check; letters: `{ capitals, small, others }`; draw: the function that writes a line, `strokeLine` unless a
 * test plants a fault. slack: overlap that counts as contact, as a share of the capital height.
 */
export function auditBrushLettering({ hands = HAND_KEYS, letters = BRUSH_LETTERS, draw = strokeLine, slack = 0.004 } = {}) {
  const r = report(), checked = { letters: 0, pairs: 0 }, cap = 1, { capitals = '', small = '', others = '' } = letters;
  const inkOf = (text, hand) => { const { strokes } = draw(text, { hand, cap, seed: 3 }); return (i, mark, joined) => piecesOf(strokes.filter((s) => s.i === i && (mark === undefined || !!s.mark === mark) && (joined === undefined || !!s.joined === joined))); };
  const name = (hand, text) => `${hand} "${text}"`;
  for (const hand of hands) {
    const joined = hand === 'script', all = [...(joined ? `${capitals}${small}` : capitals), ...others];
    for (const ch of all) {
      checked.letters++;
      if (missingStrokes(hand, ch).length) { r.add('MISSING_LETTER', name(hand, ch), `${hand} has no "${ch}"`); continue; }
      const ink = inkOf(ch, hand), body = ink(0, false), free = ink(0, true, false), tail = ink(0, true, true);
      if (!body.length) { r.add('MISSING_LETTER', name(hand, ch), `${hand} draws nothing for "${ch}"`); continue; }
      if (free.length && touch(body, free, slack)) r.add('MARK_TOUCHES', name(hand, ch), `${hand}: the mark of "${ch}" runs into the letter`);
      if (tail.length && !touch(body, tail, slack)) r.add('LOOSE_TAIL', name(hand, ch), `${hand}: the tail of "${ch}" hangs in the air`);
    }
    const set = [...(joined ? small : capitals)].filter((c) => !missingStrokes(hand, c).length);
    for (const a of set) for (const b of set) {
      const ink = inkOf(a + b, hand), left = ink(0, false), right = ink(1, false);
      checked.pairs++;
      if (joined && !touch(left, right, slack)) r.add('BROKEN_JOIN', name(hand, a + b), `${hand}: "${a}" does not reach "${b}"`);
      if (!joined && touch([...left, ...ink(0, true)], [...right, ...ink(1, true)], slack)) r.add('LETTERS_COLLIDE', name(hand, a + b), `${hand}: "${a}" runs into "${b}"`);
    }
  }
  return close(r, checked, 'auditBrushLettering');
}

const _n = new T.Vector3(), _to = new T.Vector3(), _box = new T.Box3();
/** Depth of raised letters, tubes and frames of a sign, m. */
const OWN = 0.12;
const within = (o, root) => { for (let q = o; q; q = q.parent) if (q === root) return true; return false; };
const nameOf = (o) => { const p = []; for (let q = o; q; q = q.parent) if (q.name) p.unshift(q.name); return p.slice(-2).join('/') || o.type; };

/**
 * Rays from a grid of points on the lettering to the camera, in every frame asked for. Finish the atlas first.
 *
 *   view      { direction: [x, y, z] } towards the camera of a parallel view, or { position: [x, y, z] }
 *   frames    frames to look at; evaluate(frame) moves the scene there
 *   names     signs that must be read; without them every sign that faces the camera is judged
 *   min       least share of the lettering that has to be free (default 0.7)
 *   spare     share of the frames in which a sign may be covered (default 0)
 *   grid      points along and up each field; clear: how far in front of the lettering the rays start, m
 *   ignore    (object) => true for what may stand in front
 *
 * `signs` of the report lists per sign the mean and the lowest share, the frame of the lowest and what covers it.
 */
export function auditSignsSeen(root, { view, frames = [0], evaluate = null, names = null, min = 0.7, spare = 0, grid = [12, 4], clear = 0.02, ignore = () => false } = {}) {
  if (!view?.direction && !view?.position) throw new RangeError('auditSignsSeen: view needs a direction or a position');
  if (frames.length > 1 && !evaluate) throw new RangeError('auditSignsSeen: evaluate is required for more than one frame');
  const r = report(), checked = { signs: 0, rays: 0 }, ray = new T.Raycaster(), rows = new Map(), known = new Set();
  const dir = view.direction && new T.Vector3(...view.direction).normalize(), eye = view.position && new T.Vector3(...view.position);
  for (const f of frames) {
    evaluate?.(f); root.updateMatrixWorld(true);
    const solid = [], signs = [];
    root.traverseVisible((o) => {
      const s = o.userData.nx?.sign;
      if (s?.fields?.length) { known.add(o.name); if (!names || names.includes(o.name)) signs.push([o, s]); }
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!o.isMesh || m?.visible === false || o.userData.nxNoOcclude || (m?.transparent && (m.opacity ?? 1) < 0.5) || ignore(o)) return;
      const p = o.geometry.attributes.position;
      if (p?.version && o.geometry.userData.nxSeenAt !== p.version) { o.geometry.computeBoundingBox(); o.geometry.computeBoundingSphere(); o.geometry.userData.nxSeenAt = p.version; } // cloth moves its own points
      if (p) solid.push({ o, b: new T.Box3().setFromObject(o) });
    });
    for (const [o, s] of signs) {
      let best = -1, by = null;
      for (const field of s.fields) {
        const [a, b, c] = field.map((q) => new T.Vector3(...q).applyMatrix4(o.matrixWorld)), x = b.clone().sub(a), y = c.clone().sub(a), mid = a.clone().addScaledVector(x, 0.5).addScaledVector(y, 0.5);
        _to.copy(dir ?? _to.subVectors(eye, mid).normalize()); _n.crossVectors(y, x).normalize();
        if (_n.dot(_to) < 0.05) continue; // edge on or turned away
        const [nx, ny] = grid, who = {}, far = eye ? eye.distanceTo(mid) : 1e3;
        let seen = 0;
        const points = []; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) points.push(a.clone().addScaledVector(x, (i + 0.5) / nx).addScaledVector(y, (j + 0.5) / ny).addScaledVector(_n, clear));
        _box.setFromPoints([...points, ...points.map((p) => (eye ? eye.clone() : p.clone().addScaledVector(_to, far)))]);
        const near = solid.filter((q) => q.b.intersectsBox(_box)).map((q) => q.o);
        checked.rays += points.length;
        for (const p of points) {
          ray.set(p, eye ? _to.subVectors(eye, p).normalize() : _to); ray.far = eye ? eye.distanceTo(p) : far;
          const hit = ray.intersectObjects(near, false).find((q) => q.distance > OWN || !within(q.object, o)); // letters that stand off their board do not hide themselves
          if (!hit) seen++; else { const k = nameOf(hit.object); who[k] = (who[k] ?? 0) + 1; }
        }
        const share = seen / points.length;
        if (share > best) { best = share; by = who; }
      }
      const row = rows.get(o.name) ?? { id: o.name, frames: 0, sum: 0, lowest: Infinity, at: null, covered: 0, by: {} };
      if (best >= 0) { row.frames++; row.sum += best; if (best < min) row.covered++; if (best < row.lowest) { row.lowest = best; row.at = f; } for (const [k, n] of Object.entries(by)) row.by[k] = (row.by[k] ?? 0) + n; }
      rows.set(o.name, row);
    }
  }
  for (const id of names ?? []) if (!known.has(id)) r.add('UNKNOWN_SIGN', id, `no sign with lettering is called "${id}"`);
  r.signs = [];
  for (const q of rows.values()) {
    if (!q.frames) { if (names) { checked.signs++; r.add('FACES_AWAY', q.id, `${q.id} never faces the camera`, 0, min); } continue; }
    checked.signs++;
    const by = Object.entries(q.by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    r.signs.push({ id: q.id, mean: q.sum / q.frames, lowest: q.lowest, at: q.at, covered: q.covered / q.frames, by });
    if (q.covered / q.frames > spare) r.add('COVERED', q.id, `${q.id}: only ${(100 * q.lowest).toFixed(0)} % of the lettering is seen in frame ${q.at}, behind ${by.join(', ') || 'nothing named'}`, q.lowest, min);
  }
  return close(r, checked, 'auditSignsSeen');
}
