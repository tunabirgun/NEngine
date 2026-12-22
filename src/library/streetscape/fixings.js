/**
 * NEngine Rope, Wire and Cable Fixings
 *
 * How a line is really held: no rope or cable has to end in the air.
 *
 *   const a = screwEye(K, parent, { at: [x, y, z], normal: [1, 0, 0], pull: [0, 0, 1], r: 0.005 });
 *
 * First argument: the atelier, or a sheet atlas to share its texture. Positions and directions are in the parent's frame, metres.
 *   at      point on the wall, rail, hook or line where the fixing sits
 *   normal  outward direction of the wall (wall fixings)
 *   pull    direction in which the line leaves, from the fixing towards its other end; include the sag
 *   r       radius of the line
 * Every fixing returns { group, attach, leave }: start the line's centre at `attach`, first heading `leave` (unit vector).
 * Shanks run into the wall and knots close round their hook or rail, so nothing hovers. All parts are closed solids.
 * For a swaying line keep the fixing still and move only the line: `attach` is the fixed end.
 */
import * as T from '../../core/three.js';

const TONES = { iron: ['#2B2A28', 0.55, 0.45], zinc: ['#9DA0A0', 0.48, 0.5], hemp: ['#A08A62', 0.92, 0], ceramic: ['#DAD6CA', 0.42, 0.02], rubber: ['#1E1D1C', 0.85, 0], wood: ['#B08E5E', 0.84, 0], webbing: ['#4F5A4A', 0.9, 0], brass: ['#A8894B', 0.42, 0.5] };
const V = (a) => (a.isVector3 ? a.clone() : new T.Vector3(...a));
const arr = (v) => [v.x, v.y, v.z];
const unit = (a) => V(a).normalize();
/** Two unit vectors square to d and to each other; the first keeps as close to `near` as it can. */
function across(d, near = [0, 1, 0]) {
  const u = V(near).addScaledVector(d, -V(near).dot(d));
  if (u.lengthSq() < 1e-6) u.set(1, 0, 0).addScaledVector(d, -d.x);
  if (u.lengthSq() < 1e-6) u.set(0, 0, 1).addScaledVector(d, -d.z);
  u.normalize();
  return [u, new T.Vector3().crossVectors(d, u)];
}

/** One drawing interface over the atelier (own materials) or a sheet atlas (shared texture). */
function maker(host, parent, name) {
  const kit = host.K ? host : null, K = kit ? kit.K : host, group = K.anchor(parent, name, 0, 0, 0);
  group.userData.nxFixing = true;
  const mat = (t) => { const [c, a, b] = TONES[t] ?? [t, 0.9, 0]; return K.mat(c, a, b, { name: `fixing.${t}` }); }, tone = (t) => TONES[t]?.[0] ?? t, metal = (t) => (TONES[t]?.[2] ?? 0) > 0.1;
  const solid = (geo, t) => { K.ensureOutward(geo); return kit ? kit.flat(group, geo, tone(t), { metal: metal(t) }) : K.solid(K.mesh(group, geo, mat(t))); };
  const tube = (points, r, t, { segs = 7, steps = Math.max(8, points.length * 4), closed = false } = {}) => {
    if (closed) return solid(new T.TubeGeometry(new T.CatmullRomCurve3(points.map(V), true), steps, r, segs, true), t);
    const m = K.pipe(new T.Group(), K.m.castIron, points.map((p) => arr(V(p))), r, segs, false, steps);
    return solid(m.geometry, t);
  };
  const rod = (a, b, r, t, { segs = 10, top = r } = {}) => {
    const A = V(a), d = V(b).sub(A), geo = new T.CylinderGeometry(top, r, d.length(), segs);
    geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), d.clone().normalize())); geo.translate(...arr(A.addScaledVector(d, 0.5)));
    return solid(geo, t);
  };
  /** Box with axes x (w), y (h), z (d) given as unit vectors. */
  const block = (c, x, y, w, h, d, t) => { const geo = new T.BoxGeometry(w, h, d); geo.applyMatrix4(new T.Matrix4().makeBasis(x, y, new T.Vector3().crossVectors(x, y))); geo.translate(...arr(V(c))); return solid(geo, t); };
  const ring = (c, axis, R, r, t, segs = 18) => { const geo = new T.TorusGeometry(R, r, 7, segs); geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), axis)); geo.translate(...arr(V(c))); return solid(geo, t); };
  return { group, tube, rod, block, ring, solid };
}
const result = (m, attach, leave, extra = {}) => { m.group.userData.nxAttach = [attach, extra.attach2, extra.near].filter(Boolean).map((p) => arr(V(p))); return { group: m.group, attach: arr(V(attach)), leave: arr(unit(leave)), ...extra }; };
/** Points of a coil round an axis. */
function coil(c, axis, R, turns, pitch, from, n = 12) {
  const [u, w] = across(axis, from), out = [];
  for (let i = 0; i <= Math.round(turns * n); i++) { const a = (i / n) * Math.PI * 2; out.push(V(c).addScaledVector(axis, (i / n) * pitch).addScaledVector(u, R * Math.cos(a)).addScaledVector(w, R * Math.sin(a))); }
  return out;
}

/** Eye screwed into a plug: washer, shank 25 mm into the wall, ring turned to the pull. */
export function screwEye(host, parent, { at, normal, pull = normal, r = 0.004, size = Math.max(0.013, r * 3.2), tone = 'zinc', name = 'fixing.screwEye' }) {
  const m = maker(host, parent, name), n = unit(normal), p = unit(pull), wire = Math.max(0.0028, size * 0.22), c = V(at).addScaledVector(n, 0.012 + size);
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  let axis = new T.Vector3().crossVectors(n, p); if (axis.lengthSq() < 1e-4) axis = across(n)[0]; axis.normalize();
  m.rod(V(at).addScaledVector(n, -0.025), V(at).addScaledVector(n, 0.012 + wire * 0.6), wire, tone);
  m.rod(V(at).addScaledVector(n, -0.002), V(at).addScaledVector(n, 0.004), size * 0.8, tone);
  m.ring(c, axis, size, wire, tone);
  return result(m, c.clone().addScaledVector(p, size), p, { centre: arr(c), axis: arr(axis), ringRadius: size, wire });
}

/** Rope tied on a wall hook: two turns round the shank, a crossing turn and a loose tail. */
export function hookKnot(host, parent, { at, normal, pull, r = 0.006, hook = true, tail = 0.09, rope = 'hemp', name = 'fixing.hookKnot' }) {
  const m = maker(host, parent, name), n = unit(normal), p = unit(pull), R = Math.max(0.006, r * 0.9), up = across(n)[0], A = V(at), reach = 0.02 + r * 5;
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  if (hook) {
    m.rod(A.clone().addScaledVector(n, -0.002), A.clone().addScaledVector(n, 0.005), R * 2.6, 'iron');
    m.tube([A.clone().addScaledVector(n, -0.025), A.clone().addScaledVector(n, reach), A.clone().addScaledVector(n, reach + 0.018).addScaledVector(up, 0.006), A.clone().addScaledVector(n, reach + 0.024).addScaledVector(up, 0.034)], R, 'iron', { steps: 18 });
  }
  const q = R + r * 0.92, base = A.clone().addScaledVector(n, reach - r * 4.4), turns = coil(base, n, q, 2.25, r * 2.02, p.toArray());
  m.tube(turns, r, rope, { steps: turns.length * 2 });
  const mid = base.clone().addScaledVector(n, r * 2.1), side = new T.Vector3().crossVectors(n, p).normalize(), exit = mid.clone().addScaledVector(p, q + r * 2.6);
  m.tube(coil(exit.clone().addScaledVector(p, -r * 1.6), p, r * 1.75, 1.3, r * 1.9, side.toArray()), r * 0.95, rope, { steps: 26 }); // half hitch round the standing part
  const t0 = exit.clone().addScaledVector(side, r * 1.7);
  m.tube([t0, t0.clone().addScaledVector(side, r * 2).add(new T.Vector3(0, -tail * 0.3, 0)), t0.clone().addScaledVector(side, r * 1.2).add(new T.Vector3(0, -tail, 0))], r * 0.92, rope);
  m.tube([mid.clone().addScaledVector(p, q * 0.6), exit, exit.clone().addScaledVector(p, r * 3)], r, rope);
  return result(m, exit.clone().addScaledVector(p, r * 2), p);
}

/** Two half hitches round a rail, branch or pole. axis: direction of the rail; radius: its radius; at: on its centre line. */
export function railKnot(host, parent, { at, axis, radius, pull, r = 0.006, turns = 2, tail = 0.1, rope = 'hemp', name = 'fixing.railKnot' }) {
  const m = maker(host, parent, name), a = unit(axis), p = unit(pull), flat = p.clone().addScaledVector(a, -p.dot(a));
  if (flat.lengthSq() < 0.02) flat.copy(across(a)[0]); flat.normalize();
  const R = radius + r * 0.92, c = V(at), start = c.clone().addScaledVector(a, -r * turns);
  const wraps = coil(start, a, R, turns + 0.02, r * 2.02, flat.toArray(), 16); m.tube(wraps, r, rope, { steps: wraps.length * 2 });
  const exit = c.clone().addScaledVector(flat, R + r * 2.2), side = new T.Vector3().crossVectors(a, p).normalize();
  m.tube([c.clone().addScaledVector(flat, R), exit, exit.clone().addScaledVector(p, r * 4)], r, rope);
  for (const k of [0, 1]) m.tube(coil(exit.clone().addScaledVector(p, r * (k * 2.3 - 0.8)), p, r * 1.78, 1.1, r * 1.5, side.toArray()), r * 0.95, rope, { steps: 24 });
  const t = exit.clone().addScaledVector(p, r * 2.6).addScaledVector(side, r * 1.8);
  m.tube([t, t.clone().addScaledVector(side, r * 3).add(new T.Vector3(0, -tail * 0.35, 0)), t.clone().addScaledVector(side, r * 2).add(new T.Vector3(0, -tail, 0))], r * 0.9, rope);
  return result(m, exit.clone().addScaledVector(p, r * 3), p);
}

/** Wire rope: thimble loop through an eye, closed with a crimped sleeve and a cut tail. eye: result of screwEye, or give at (centre of the bar it passes round). */
export function crimpLoop(host, parent, { eye, at = eye.attach, pull, r = 0.003, loop = Math.max(0.03, r * 9), wire = 'zinc', name = 'fixing.crimpLoop' }) {
  const m = maker(host, parent, name), p = unit(pull), near = eye ? eye.axis : [0, 1, 0], [u] = across(p, near), bar = (eye?.wire ?? 0.004) + r, A = V(at), w = loop * 0.26;
  const P = (x, y) => A.clone().addScaledVector(p, x).addScaledVector(u, y), end = P(loop, 0);
  m.tube([P(loop, r), P(loop * 0.55, w), P(0.1 * loop, w * 0.95), P(-bar, 0), P(0.1 * loop, -w * 0.95), P(loop * 0.55, -w), P(loop, -r)], r, wire, { steps: 34 });
  m.block(P(loop + r * 4, 0), p, u, r * 9, r * 5.4, r * 3.6, 'zinc');
  for (const k of [2, 4, 6]) m.block(P(loop + r * k, 0), p, u, r * 0.8, r * 5.8, r * 4, 'iron');
  m.rod(P(loop + r * 7, -r * 1.4), P(loop + r * 14, -r * 1.7), r, wire, { segs: 6 });
  return result(m, P(loop + r * 8, r * 0.6), p, { end: arr(end) });
}

/** Turnbuckle in a tensioned wire. Returns attach (far end) and near (the end facing the eye). */
export function turnbuckle(host, parent, { at, pull, size = 0.11, name = 'fixing.turnbuckle' }) {
  const m = maker(host, parent, name), p = unit(pull), [u, w] = across(p), A = V(at), P = (x, y = 0) => A.clone().addScaledVector(p, x).addScaledVector(u, y), k = size;
  for (const s of [-1, 1]) m.rod(P(k * 0.24, s * k * 0.09), P(k * 0.76, s * k * 0.09), k * 0.028, 'zinc', { segs: 7 });
  for (const x of [0.22, 0.78]) m.block(P(k * x), p, u, k * 0.07, k * 0.25, k * 0.09, 'zinc');
  m.rod(P(k * 0.1), P(k * 0.36), k * 0.036, 'zinc', { segs: 7 }); m.rod(P(k * 0.64), P(k * 0.9), k * 0.036, 'zinc', { segs: 7 });
  m.ring(P(k * 0.05), w, k * 0.055, k * 0.022, 'zinc', 12); m.ring(P(k * 0.95), w, k * 0.055, k * 0.022, 'zinc', 12);
  return result(m, P(k), p, { near: arr(A), axis: arr(w), wire: k * 0.022 });
}

/** Grooved wheel on a wall bracket. Two lines run off it: give both directions. Returns attach/leave for pull and attach2/leave2 for pull2. */
export function pulley(host, parent, { at, normal, pull, pull2 = [0, -1, 0], r = 0.005, wheel = 0.045, reach = 0.09, name = 'fixing.pulley' }) {
  const m = maker(host, parent, name), n = unit(normal), p = unit(pull), q = unit(pull2);
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  let ax = new T.Vector3().crossVectors(p, q); if (ax.lengthSq() < 1e-4) ax = new T.Vector3().crossVectors(n, across(n)[0]); ax.normalize();
  const c = V(at).addScaledVector(n, reach), up = across(n)[0], R = wheel, geo = new T.LatheGeometry([[0, -0.009], [R * 0.95, -0.009], [R, -0.007], [R - r * 0.9, 0], [R, 0.007], [R * 0.95, 0.009], [0, 0.009]].map(([a, b]) => new T.Vector2(a, b)), 26);
  geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), ax)); geo.translate(...arr(c)); m.solid(geo, 'zinc');
  m.rod(c.clone().addScaledVector(ax, -0.02), c.clone().addScaledVector(ax, 0.02), 0.0055, 'iron');
  for (const s of [-1, 1]) m.rod(V(at).addScaledVector(ax, s * 0.0145).addScaledVector(n, 0.004), c.clone().addScaledVector(ax, s * 0.0145).addScaledVector(n, 0.012), 0.005, 'iron', { segs: 6 });
  m.block(V(at).addScaledVector(n, 0.003), up, n, 0.1, 0.008, 0.05, 'iron');
  for (const s of [-1, 1]) m.rod(V(at).addScaledVector(up, s * 0.036).addScaledVector(n, -0.025), V(at).addScaledVector(up, s * 0.036).addScaledVector(n, 0.011), 0.005, 'zinc', { segs: 6 });
  const g = R - r * 0.9 + r, off = (d, s) => c.clone().addScaledVector(new T.Vector3().crossVectors(ax, d).normalize(), s * g); // tangent points in the groove
  const s = Math.sign(new T.Vector3().crossVectors(ax, p).dot(q)) > 0 ? -1 : 1, a1 = off(p, s), a2 = off(q, -s);
  const v1 = a1.clone().sub(c), v2 = a2.clone().sub(c), arc = []; // line lying in the groove between the two runs
  let ang = Math.atan2(new T.Vector3().crossVectors(v1, v2).dot(ax), v1.dot(v2)); const mid = v1.clone().applyAxisAngle(ax, ang / 2); if (mid.dot(p) + mid.dot(q) > 0) ang += ang > 0 ? -Math.PI * 2 : Math.PI * 2;
  for (let i = 0; i <= 14; i++) arc.push(c.clone().add(v1.clone().applyAxisAngle(ax, (ang * i) / 14)));
  m.tube(arc, r, 'hemp', { steps: 28 });
  return result(m, a1, p, { attach2: arr(a2), leave2: arr(q), centre: arr(c), axis: arr(ax), radius: g });
}

/** Cable saddle with its nail, over a cable lying on the wall. at: point on the wall under the cable; along: cable direction. attach is the cable's centre. */
export function cableClip(host, parent, { at, normal, along, r = 0.006, tone = 'ceramic', name = 'fixing.cableClip' }) {
  const m = maker(host, parent, name), n = unit(normal), a = unit(along), s = new T.Vector3().crossVectors(n, a).normalize(), A = V(at), P = (x, y) => A.clone().addScaledVector(s, x).addScaledVector(n, y);
  m.tube([P(-r * 1.4, 0), P(-r * 1.35, r), P(0, r * 2.35), P(r * 1.35, r), P(r * 1.4, 0.001), P(r * 3.6, 0.0015)], Math.max(0.0016, r * 0.34), tone, { steps: 18, segs: 5 });
  m.rod(P(r * 2.7, -0.018), P(r * 2.7, 0.0045), 0.0015, 'zinc', { segs: 6 }); m.rod(P(r * 2.7, 0.003), P(r * 2.7, 0.0055), 0.0035, 'zinc', { segs: 8 });
  return result(m, P(0, r), a);
}

/** Ceramic bobbin on an iron spike; the line passes in its groove and is bound with thin wire. */
export function insulator(host, parent, { at, normal, pull, r = 0.005, size = 0.03, name = 'fixing.insulator' }) {
  const m = maker(host, parent, name), n = unit(normal), p = unit(pull), up = across(n, Math.abs(n.y) > 0.9 ? [1, 0, 0] : [0, 1, 0])[0], c = V(at).addScaledVector(n, 0.05).addScaledVector(up, 0.045);
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  m.tube([V(at).addScaledVector(n, -0.03), V(at).addScaledVector(n, 0.042), V(at).addScaledVector(n, 0.05).addScaledVector(up, 0.012), c], 0.006, 'iron', { steps: 14 });
  const s = size, geo = new T.LatheGeometry([[0, -s * 0.8], [s * 0.62, -s * 0.8], [s * 0.72, -s * 0.35], [s * 0.42, -s * 0.05], [s * 0.42, s * 0.08], [s * 0.66, s * 0.36], [s * 0.6, s * 0.7], [0, s * 0.86]].map(([a, b]) => new T.Vector2(a, b)), 16);
  geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), up)); geo.translate(...arr(c)); m.solid(geo, 'ceramic');
  const flat = p.clone().addScaledVector(up, -p.dot(up)); if (flat.lengthSq() < 0.01) flat.copy(n); flat.normalize();
  const R = s * 0.42 + r * 0.9; m.ring(c, up, R, r, 'rubber', 18);
  const e = c.clone().addScaledVector(flat, R); m.tube(coil(e.clone().addScaledVector(p, 0.006), p, r * 1.3, 4, r * 0.9, up.toArray(), 8), r * 0.32, 'zinc', { segs: 5, steps: 48 });
  return result(m, e, p);
}

/** Strap with a buckle round a post or pipe, with a ring for the line. at: centre of the post at that height; axis: its direction. */
export function strapBuckle(host, parent, { at, axis = [0, 1, 0], radius, pull, r = 0.005, width = 0.03, name = 'fixing.strapBuckle' }) {
  const m = maker(host, parent, name), a = unit(axis), p = unit(pull), c = V(at), flat = p.clone().addScaledVector(a, -p.dot(a)); if (flat.lengthSq() < 0.01) flat.copy(across(a)[0]); flat.normalize();
  const geo = new T.LatheGeometry([[radius - 0.001, -width / 2], [radius + 0.004, -width / 2], [radius + 0.004, width / 2], [radius - 0.001, width / 2], [radius - 0.001, -width / 2]].map(([x, y]) => new T.Vector2(x, y)), 24);
  geo.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), a)); geo.translate(...arr(c)); m.solid(geo, 'webbing');
  const side = new T.Vector3().crossVectors(a, flat).normalize(), b = c.clone().addScaledVector(side, radius + 0.006);
  for (const s of [-1, 1]) m.block(b.clone().addScaledVector(a, s * width * 0.6), a, side, 0.004, 0.006, width * 1.2, 'zinc');
  for (const s of [-1, 0, 1]) m.block(b.clone().addScaledVector(flat, s * width * 0.55), flat, side, 0.004, 0.007, width * 1.3, 'zinc');
  m.block(b.clone().addScaledVector(flat, -width * 1.3).addScaledVector(side, -0.002 - (width * 1.3) ** 2 / (2 * radius)), flat, side, width * 1.2, 0.003, width * 0.85, 'webbing');
  const R = Math.max(0.012, r * 3), e = c.clone().addScaledVector(flat, radius + 0.003 + R); m.block(c.clone().addScaledVector(flat, radius + 0.004), a, flat, width * 0.7, 0.008, 0.012, 'zinc');
  const face = new T.Vector3().crossVectors(flat, p); if (face.lengthSq() < 1e-3) face.copy(a); face.normalize(); // the ring swings into the line of pull
  m.ring(e, face, R, 0.003, 'zinc', 16);
  return result(m, e.clone().addScaledVector(p, R), p, { axis: arr(face), wire: 0.003 });
}

/** Wooden peg on a line. at: point on the line; along: line direction; hang: way the cloth falls. attach is where the cloth's top edge is held, in the jaws. */
export function clothesPeg(host, parent, { at, along, hang = [0, -1, 0], r = 0.004, size = 0.072, tone = 'wood', name = 'fixing.clothesPeg' }) {
  const m = maker(host, parent, name), a = unit(along), h = unit(hang), d = h.clone().addScaledVector(a, -h.dot(a)).normalize(), s = new T.Vector3().crossVectors(a, d).normalize(), A = V(at), k = size;
  const grip = r + k * 0.16, slope = (r * 0.96 - 0.0012) / grip, half = k * 0.0425; // jaws ride on the line and close 1.2 mm either side of the cloth
  for (const q of [-1, 1]) { const x = d.clone().addScaledVector(s, -q * slope).normalize(), y = new T.Vector3().crossVectors(x, a).normalize(), up = k * 0.24; m.block(A.clone().addScaledVector(d, -up).addScaledVector(s, q * (r * 0.96 + half * Math.hypot(1, slope) + slope * up)), x, y, k, half * 2, k * 0.14, tone); }
  m.rod(A.clone().addScaledVector(d, -k * 0.2).addScaledVector(a, -k * 0.09), A.clone().addScaledVector(d, -k * 0.2).addScaledVector(a, k * 0.09), k * 0.055, 'zinc', { segs: 8 });
  return result(m, A.clone().addScaledVector(d, grip), d);
}

/** Cable gland into a box, lamp or wall: hex nut, rubber cone. The cable ends inside. */
export function gland(host, parent, { at, normal, pull = normal, r = 0.006, tone = 'rubber', name = 'fixing.gland' }) {
  const m = maker(host, parent, name), n = unit(normal), A = V(at), P = (x) => A.clone().addScaledVector(n, x);
  m.rod(P(-0.004), P(r * 1.6), r * 2.4, tone, { segs: 6 }); m.rod(P(r * 1.4), P(r * 3.2), r * 1.9, tone, { segs: 10, top: r * 1.25 }); m.rod(P(-0.012), P(r * 3.6), r, 'rubber', { segs: 8 });
  return result(m, P(r * 3.2), pull);
}

/** Wire twisted round a nail: the quick repair. */
export function wireNail(host, parent, { at, normal, pull, r = 0.0018, name = 'fixing.wireNail' }) {
  const m = maker(host, parent, name), n = unit(normal), p = unit(pull), A = V(at), k = 0.003, reach = 0.026;
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  m.rod(A.clone().addScaledVector(n, -0.03), A.clone().addScaledVector(n, reach), k, 'iron', { segs: 7 }); m.rod(A.clone().addScaledVector(n, reach - 0.001), A.clone().addScaledVector(n, reach + 0.0015), k * 2.2, 'iron', { segs: 8 });
  const c = A.clone().addScaledVector(n, 0.01), w = coil(c, n, k + r, 3, r * 2.1, p.toArray(), 10), e = c.clone().addScaledVector(n, r * 3).addScaledVector(p, k + r);
  m.tube(w, r, 'zinc', { segs: 5, steps: 56 });
  m.tube(coil(e, p, r * 1.05, 4, r * 3.6, n.toArray(), 8), r * 0.95, 'zinc', { segs: 5, steps: 50 });
  m.tube([e, e.clone().addScaledVector(p, r * 15)], r, 'zinc', { segs: 5 });
  return result(m, e.clone().addScaledVector(p, r * 14), p);
}

/** Plastic tie round a pole or pipe and the cable beside it. at: pole centre; side: direction from the pole to the cable. attach is the cable's centre. */
export function cableTie(host, parent, { at, axis = [0, 1, 0], radius, side, r = 0.006, tone = 'rubber', name = 'fixing.cableTie' }) {
  const m = maker(host, parent, name), a = unit(axis), s = V(side).addScaledVector(a, -V(side).dot(a)).normalize(), c = V(at), w = new T.Vector3().crossVectors(a, s), d = radius + r, pts = [];
  const t = Math.asin(Math.min(1, (radius - r) / d)) ; // tight band over two circles
  for (let i = 0; i <= 14; i++) { const q = Math.PI / 2 - t + ((Math.PI + 2 * t) * i) / 14; pts.push(c.clone().addScaledVector(s, (radius + 0.001) * Math.cos(q)).addScaledVector(w, (radius + 0.001) * Math.sin(q))); }
  for (let i = 0; i <= 8; i++) { const q = -(Math.PI / 2 - t) + ((Math.PI - 2 * t) * i) / 8; pts.push(c.clone().addScaledVector(s, d + (r + 0.001) * Math.cos(q)).addScaledVector(w, (r + 0.001) * Math.sin(q))); }
  m.tube(pts, 0.0016, tone, { segs: 5, steps: 50, closed: true });
  const h = c.clone().addScaledVector(w, radius + 0.004); m.block(h, a, s, 0.007, 0.006, 0.006, tone); m.rod(h, h.clone().addScaledVector(w, 0.03).addScaledVector(s, 0.012), 0.0013, tone, { segs: 5 });
  return result(m, c.clone().addScaledVector(s, d), a);
}

/** Wall plug and round-head screw; for plates, brackets and boards. depth: length below the head; it has to pass the board and enter the wall. */
export function screw(host, parent, { at, normal, r = 0.006, depth = 0.03, tone = 'zinc', name = 'fixing.screw' }) {
  const m = maker(host, parent, name), n = unit(normal), A = V(at), P = (x) => A.clone().addScaledVector(n, x);
  m.group.userData.nxFixing = { at: arr(V(at)), normal: arr(unit(normal)) };
  m.rod(P(-depth), P(0.001), r * 0.5, tone, { segs: 6 }); m.rod(P(-0.001), P(r * 0.5), r, tone, { segs: 9, top: r * 0.72 });
  return result(m, P(r * 0.5), n);
}

/** Short chain between two points; links alternate. */
export function chain(host, parent, { from, to, r = 0.0022, link = 0.022, tone = 'zinc', name = 'fixing.chain' }) {
  const m = maker(host, parent, name), A = V(from), d = V(to).sub(A), l = d.length(), n = Math.max(1, Math.round(l / (link * 0.74))), p = d.clone().normalize(), [u, w] = across(p), step = l / n;
  for (let i = 0; i < n; i++) { const c = A.clone().addScaledVector(p, step * (i + 0.5)), y = i % 2 ? u : w, h = step * 0.5 + r, q = link * 0.3; m.tube([[-h, 0], [-h * 0.6, q], [h * 0.6, q], [h, 0], [h * 0.6, -q], [-h * 0.6, -q]].map(([a, b]) => c.clone().addScaledVector(p, a).addScaledVector(y, b)), r, tone, { segs: 5, steps: 14, closed: true }); }
  return result(m, to, p);
}

/** Hanging line between two fixings (or two points). Ends exactly on their attach points. Returns point(t). */
export function line(host, parent, a, b, { sag = 0.05, r = 0.005, tone = 'rubber', steps = 28, segs = 6, name = 'line' } = {}) {
  const m = maker(host, parent, name), A = V(a.attach ?? a), B = V(b.attach ?? b), point = (t) => [A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t - 4 * sag * t * (1 - t), A.z + (B.z - A.z) * t];
  m.tube(Array.from({ length: 13 }, (_, i) => point(i / 12)), r, tone, { segs, steps });
  m.group.userData.nxLine = { a: arr(A), b: arr(B) };
  return { group: m.group, point };
}
/** Direction in which a sagging line leaves `a` towards `b`: use it as `pull`. */
export const pullOf = (a, b, sag = 0.05) => arr(new T.Vector3(b[0] - a[0], b[1] - a[1] - 4 * sag, b[2] - a[2]).normalize());

/** Points on the mounting plane where a fixing enters the wall, in the object's frame. */
export function mountPoints(root) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert(), out = [];
  root.traverse((o) => {
    const f = o.userData.nxFixing;
    if (!f?.at) return;
    const m = inverse.clone().multiply(o.matrixWorld), p = new T.Vector3(...f.at).applyMatrix4(m), n = new T.Vector3(...f.normal).transformDirection(m);
    out.push({ at: arr(p), normal: arr(n) });
  });
  return out;
}

export const FIXING_CATALOG = Object.freeze({ screwEye, hookKnot, railKnot, crimpLoop, turnbuckle, pulley, cableClip, insulator, strapBuckle, clothesPeg, gland, wireNail, cableTie, screw, chain });
