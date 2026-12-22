/**
 * NEngine Mended Stairs
 *
 * Mended steps. A frame sits at the foot of one riser: local x along the step, y up, z towards the walker; the tread
 * runs back along -z. A replaced step takes the old one's place: give `nose`, the distance by which the old tread
 * stands forward of its riser, and the new face lies in line with its neighbours. The few millimetres added to the
 * tread are returned as heightStep, so the climb keeps its rhythm.
 */
import { rgb, mix, step, noise, fbm, hex, shade } from './raster.js';
import { surfaceMaterial as material } from './surfaces.js';
import { LEVEL_CHANGE_MAX } from './patches.js';

const KINDS = {
  // tread material, riser material, height added (m), how much of the width it covers
  concrete: { top: 'concrete', front: 'concrete', proud: 0.0025, why: 'the stone split and was cast again in place' },
  brick: { top: 'brickOnEdge', front: 'brickOnEdge', proud: 0.0025, why: 'the step collapsed and was rebuilt with bricks on edge' },
  marble: { top: 'marble', front: 'marble', proud: 0.003, why: 'an offcut from a doorstep or a kitchen top was bedded in' },
  slab: { top: 'slabs', front: 'concrete', proud: 0.003, why: 'pavement slabs were cut down to fit' },
  block: { top: 'interlock', front: 'concrete', proud: 0.0025, why: 'left-over road blocks were used' },
};
const options = (kind, seed, age, tone) => ({ seed, years: age, ...(tone ? { tone } : {}), ...(kind === 'brickOnEdge' ? { unit: [0.068, 0.24] } : {}) });

export function createStepRepair(kit, stair, { kind = 'concrete', w = 0.8, rise = 0.1, run = 0.4, from = 0, to = 1, age = 15, seed = 1, tone, nose = 0.004, tilt = 0 } = {}) {
  const K = KINDS[kind], a = -w / 2 + w * from, L = w * (to - from), g = kit.anchor(stair, `step.${kind}`, a + L / 2, 0, 0), top = material(K.top, options(K.top, seed, age, tone)), front = material(K.front, options(K.front, seed + 1, age, tone));
  const d = run + nose - 0.004, edge = (m, W, H) => (s) => s.each((u, v) => {
    const c = m(u, v), e = Math.min(u, W - u), k = -34 * Math.exp(-e / 0.01) - 24 * Math.exp(-v / 0.016) * (H > 0.2 ? 1 : 0) + 12 * Math.exp(-(H - v) / 0.03) * (H > 0.2 ? 1 : 0) - 22 * fbm(u * 5, v * 5, seed) * (age / 40), crack = kind === 'concrete' && Math.abs(u - W * 0.63 - 0.05 * noise(v * 9, 2, seed)) < 0.003 ? -50 : 0;
    return [c[0] + k + crack, c[1] + k + crack, c[2] + k + crack];
  });
  const faceTop = kit.face(L, d, edge(top, L, d), { ppm: 230 }), faceFront = kit.face(L, rise + K.proud, edge(front, L, rise), { ppm: 230 });
  const b = kit.box(g, shade(hex(front(0.05, 0.04)), -8), 0, (rise + K.proud) / 2, nose - d / 2, L, rise + K.proud, d, { faces: { py: faceTop, pz: faceFront, px: faceFront, nx: faceFront } });
  b.rotation.z = tilt;
  for (const x of [from > 0.01 ? -L / 2 : null, to < 0.99 ? L / 2 : null]) if (x !== null) // the end butts against old stone in a mortar joint, struck level with both
    kit.box(g, '#6E695E', x + Math.sign(x) * 0.007, (rise + 0.0015) / 2, nose - 0.001 - d / 2, 0.014, rise + 0.0015, d - 0.002);
  g.userData.nxPatches = [{ cause: 'step', material: kind, heightStep: K.proud, walkable: K.proud <= LEVEL_CHANGE_MAX }];
  return { kind, why: K.why, heightStep: K.proud, width: L };
}

/** Cement rounded over a worn front edge. */
export function createNosing(kit, stair, { w = 0.8, rise = 0.1, depth = 0.075, from = 0, to = 1, seed = 1, tone = '#A8A396', paint = null } = {}) {
  const L = w * (to - from), x = -w / 2 + w * from + L / 2, m = material('concrete', { seed, tone, years: 12 }), p = paint && rgb(paint);
  const skin = kit.face(L, depth, (s) => s.each((u, v) => { const c = m(u, v), k = p ? 0.9 * step(0.36, 0.46, fbm(u * 9, v * 14, seed)) : 0, e = -30 * Math.exp(-v / 0.008); return p ? [mix(c[0], p[0], k) + e, mix(c[1], p[1], k) + e, mix(c[2], p[2], k) + e] : [c[0] + e, c[1] + e, c[2] + e]; }), { ppm: 230 });
  kit.box(stair, tone, x, rise - 0.016, 0.026 - depth / 2, L, 0.04, depth, { faces: { py: skin, pz: skin } });
  return { kind: 'nosing', why: 'the worn edge was made up in cement', heightStep: 0.004 };
}

/** Old colours on a riser, worn at the foot and where shoes touch. */
export function createPaintedRiser(kit, stair, { w = 0.8, rise = 0.1, colour = '#3E7F9B', wear = 0.45, seed = 1 } = {}) {
  const c = rgb(colour);
  kit.decal(stair, w, rise - 0.024, (s) => s.each((u, v) => {
    const n = 0.7 * fbm(u * 8, v * 14, seed) + 0.3 * noise(u * 60, v * 60, seed + 1) + 0.2 * step(0.02, 0.0, Math.abs(v - (rise - 0.024))) * 1, k = (noise(u * 40, v * 40, seed + 2) - 0.5) * 12 - 16 * fbm(u * 4, v * 4, seed + 3);
    return [c[0] + k, c[1] + k, c[2] + k, 0.95 * (1 - step(1 - wear - 0.06, 1 - wear + 0.04, n))];
  }), { y: (rise - 0.024) / 2, z: 0.0, lift: 0.0025, ppm: 230 });
}

/** Narrow strip of cement cast over the noses of n steps for a cart or pushchair. Frame at the foot of the first riser; it needs one tread of level ground in front. */
export function createCartRamp(kit, stair, { n = 4, w = 0.24, x = 0, rise = 0.1, run = 0.4, thick = 0.03, seed = 1, patch = true } = {}) {
  const T = kit.T, g = rise / run, end = -run * (n - 1), foot = run + thick / g, over = (p) => rise - p * g + thick, m = material('concrete', { seed, years: 22 }), later = material('concrete', { seed: seed + 5, years: 3 });
  // p runs down the flight: noses at p = -run * i. The underside follows the inner corners, so no hollow is left below.
  const s = new T.Shape([[foot, 0], [end, over(end)], [end - 0.05, rise * n], [end, rise * n - 0.01], [end, rise * (n - 1)], [0, 0]].map(([p, q]) => new T.Vector2(p, q)));
  const geo = new T.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  geo.rotateY(-Math.PI / 2); geo.translate(w / 2, 0, 0); kit.K.ensureOutward(geo);
  kit.flat(stair, geo, '#8F8B80', { x });
  const l = Math.hypot(foot - end, over(end)), skin = kit.face(w, l, (q) => q.each((u, v) => {
    const f = patch && v > l * 0.36 && v < l * 0.52, c = (f ? later : m)(u, v), groove = Math.abs(((v / 0.07) % 1) - 0.5) < 0.09 && !f ? -20 : 0, e = -26 * Math.exp(-Math.min(u, w - u) / 0.012) + (f && Math.min(v - l * 0.36, l * 0.52 - v) < 0.008 ? -40 : 0);
    return [c[0] + groove + e, c[1] + groove + e, c[2] + groove + e];
  }), { ppm: 200 });
  const f = kit.anchor(stair, 'cartRamp.skin', x, over(end) / 2, (foot + end) / 2);
  f.rotation.x = -Math.PI / 2 + Math.atan(g);
  kit.piece(f, new T.PlaneGeometry(w, l), [[0, 4, skin, false]], 'matte', 0, 0, 0.0025, false);
  f.userData.nxPatches = [{ cause: 'cartRamp', material: 'concrete', heightStep: thick, walkable: false }];
  return { kind: 'cartRamp', why: 'a strip for a barrow, a cart or a pushchair', heightStep: thick, note: 'smooth and sloping: keep walkers off this strip', needs: [w, run + thick / g] };
}

/** Handrail on posts; one length and one post replaced with another pipe. points: post feet [x, y, z] in the frame. */
export function createHandrail(kit, stair, posts, { height = 0.86, r = 0.02, colour = '#4A6A5A', later = '#A9ADAE', swap = 1 } = {}) {
  const top = posts.map(([x, y, z]) => [x, y + height, z]);
  posts.forEach((p, i) => { const odd = i === swap + 1; kit.rod(stair, odd ? later : colour, p, top[i], odd ? r * 0.75 : r, { segs: odd ? 6 : 9 }); kit.cyl(stair, '#8F8B80', p[0], p[1] + 0.008, p[2], 0.07, 0.022, { segs: 9 }); });
  for (let i = 0; i < top.length - 1; i++) {
    const odd = i === swap, drop = odd ? 0.012 : 0;
    kit.rod(stair, odd ? later : colour, [top[i][0], top[i][1] - drop, top[i][2]], [top[i + 1][0], top[i + 1][1] - drop, top[i + 1][2]], odd ? r * 0.72 : r, { segs: 9 });
    if (odd) for (const k of [i, i + 1]) kit.box(stair, '#6A5B4C', top[k][0], top[k][1], top[k][2], r * 3.4, r * 3.4, r * 3.6, { metal: true });
  }
  return { kind: 'handrail', why: 'a length was torn off and welded back in water pipe', heightStep: 0 };
}
