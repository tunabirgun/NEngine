#!/usr/bin/env node
/**
 * NEngine Hanging Cloth Test Suite (`hanging_cloth.js` under `dressFigure()`)
 *
 * Looks at coat, skirt, shirt and apron at 3 statures (1.22, 1.72, 1.89 m) and through sitting down, crossing the
 * legs, walking with two turns and bending forward, each audit through `proveAudit()` with planted faults:
 *   1. Length: no link between two rows is longer than it was cut, and a row gathers only by a share
 *   2. Width: no row wider than cut, 20 % ease and 10 %; on a lap, where one row runs over both thighs and round the back, 65 %
 *   3. Plumb: cloth that touches nothing hangs down
 *   4. Calm: no point jerks from frame to frame more than the legs under it
 *   5. Nothing shows through: trousers as drawn stay inside the cloth over them, also where an arm presses it
 *   6. Closed mesh with an open front, finite numbers, same bytes in any order of frames
 *   7. The fabric table decides: bending length sets how many folds a hem has; unknown names are refused
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { dressFigure } from '../src/characters/clothing.js';
import { poseSitStand, poseTurnWalkTurn } from '../src/characters/motions.js';
import { auditManifolds } from '../src/validation/index.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const K = createAtelier(createTheme('night_study'));
const WHO = ['overcoat', 'skirt', 'shirt', 'apron'];
const HEIGHTS = [1.22, 1.72, 1.89];
const M = 49;

function dress(who, height, cloth = null) {
  const stage = new T.Group();
  const material = K.mat('#8C7A60', 0.9, 0);
  if (cloth) material.userData.cloth = cloth;
  let figure;
  if (who === 'skirt') {
    figure = createFigure(K, stage, { name: 'Hung', height, garments: 'panels' });
    dressFigure(K, figure, { top: { material, hem: -0.55, flare: 0.08, spare: 0.22, cloth: 'wool' } });
  } else figure = createFigure(K, stage, { name: 'Hung', height, coat: who === 'apron' ? 'waistcoat' : who, apron: who === 'apron' });
  const mesh = figure.garments.parts.find((p) => p.name.endsWith(who === 'apron' ? '.apron' : '.garment'));
  const p = mesh.geometry.attributes.position;
  const uv = mesh.geometry.attributes.uv;
  const columns = who === 'apron' ? 29 : M;
  const rows = p.count / 2 / columns;
  const top = who === 'apron' ? 0.10 : 0.28; // from here down it hangs
  let hung = 0;
  while (hung < rows && uv.getY(hung * columns) < top) hung++;
  figure.bench = new T.Group();
  stage.add(figure.bench);
  return { who, stage, figure, p, columns, hung, half: p.count / 2 };
}

const ease = (u) => u * u * u * (10 - 15 * u + 6 * u * u);
const at0 = { x: 0, y: 0, z: 0, yaw: 0 };
/** Movements at 60 fps, `[frames, pose of frame i]`; seats are given as `figure.seats`, as the seat postures do. */
const ACTS = {
  sit: [120, (f, i) => { bench(f); return poseSitStand(f, { seat: { x: 0, y: 0.45 * f.scale, z: 0, yaw: 0 }, u: i / 119, direction: 'sit' }); }],
  cross: [90, (f, i) => {
    bench(f);
    const s = f.scale, k = ease(i / 89), p = f.restPose(at0, { posture: 'seated', seatHeight: 0.45 * s }), foot = p.feet[1];
    foot.pos = [-0.12, 0.30, 0.52].map((v, x) => foot.pos[x] + (v * s - foot.pos[x]) * k + (x === 1 ? 0.14 * s * Math.sin(Math.PI * k) : 0));
    foot.pitch = 0.3 * k;
    foot.planted = i === 0;
    return p;
  }],
  walk: [360, (f, i) => { f.seats = undefined; return poseTurnWalkTurn(f, { startPos: [0, 0, 0], startYaw: -0.24, walkYaw: Math.PI / 2, endYaw: -Math.PI / 4, walkDist: 2.2 * f.scale, walkSpeed: 1.25, tStart: 0.2 }, i / 60); }],
  bend: [60, (f, i) => {
    f.seats = undefined;
    const p = f.restPose(at0), u = ease(i / 59);
    p.hips.pitch = 0.42 * u;
    p.hips.dz = -0.06 * f.scale * u;
    p.spine.pitch = 0.75 * u;
    return p;
  }],
};
function bench(f) { f.seats = new Map([[f.bench, { from: new T.Matrix4(), y: 0.45 * f.scale, halfW: 0.6 * f.scale, rear: -0.32 * f.scale, front: 0.20 * f.scale }]]); }

const DRESSED = HEIGHTS.flatMap((height) => WHO.map((who) => dress(who, height)));
const label = (d, act, i) => `${d.figure.dims.height?.toFixed?.(2) ?? d.figure.scale.toFixed(2)} ${d.who} ${act} f${i}`;
const dist = (p, a, b) => Math.hypot(p.getX(a) - p.getX(b), p.getY(a) - p.getY(b), p.getZ(a) - p.getZ(b));

/** Runs `look(d, act, frame)` over all figures and movements, after `spoil(d, act)` has broken the drawn cloth. */
function over(look, { spoil = null, step = 5, dressed = DRESSED, acts = Object.keys(ACTS), arms = false } = {}) {
  for (const d of dressed) for (const act of acts) {
    const [frames, pose] = ACTS[act];
    for (let i = 0; i < frames; i += step) {
      d.figure.applyPose(pose(d.figure, i));
      if (!arms) d.figure.garments.drapeBody(); // as it hangs; arms press dents into it, which is not stretch
      spoil?.(d, act, i);
      look(d, act, i);
    }
  }
}
const quick = { dressed: DRESSED.slice(4, 8), step: 15 };

// Cut lengths and widths, read from the standing figure.
for (const d of DRESSED) {
  d.figure.applyPose(d.figure.restPose(at0));
  d.figure.garments.drapeBody();
  const n = d.hung * d.columns;
  d.long = Float64Array.from({ length: n }, (_, k) => dist(d.p, k, k + d.columns));
  d.wide = Array.from({ length: d.hung }, (_, i) => rowWidth(d, i));
}
function rowWidth(d, i) { let w = 0; for (let j = 1; j < d.columns; j++) w += dist(d.p, i * d.columns + j, i * d.columns + j - 1); return w; }

// 1. Length
function auditLength(opts = {}) {
  const violations = [];
  let links = 0, longest = 0, shortest = 1;
  over((d, act, i) => {
    for (let k = 0; k < (d.hung - 1) * d.columns; k++) {
      links++;
      const share = dist(d.p, k, k + d.columns) / d.long[k];
      longest = Math.max(longest, share);
      shortest = Math.min(shortest, share);
      if (share > 1.12) violations.push({ code: 'CLOTH_STRETCHED', id: label(d, act, i), message: `link ${k} is ${share.toFixed(2)} x its cut length` });
      if (share < 0.40) violations.push({ code: 'CLOTH_CRUSHED', id: label(d, act, i), message: `link ${k} is ${share.toFixed(2)} x its cut length` });
    }
  }, opts);
  if (!opts.spoil) console.log(`[hanging] length: ${links} links, longest ${longest.toFixed(2)}, shortest ${shortest.toFixed(2)} x cut`);
  return withChecked({ ok: violations.length === 0, violations }, { links });
}

// 2. Width
function auditWidth(opts = {}) {
  const violations = [];
  let rows = 0;
  const widest = { sit: 0, cross: 0, walk: 0, bend: 0 };
  over((d, act, i) => {
    for (let r = 0; r < d.hung; r++) {
      rows++;
      const share = rowWidth(d, r) / d.wide[r];
      widest[act] = Math.max(widest[act], share);
      if (share > (act === 'sit' || act === 'cross' ? 1.65 : 1.30)) violations.push({ code: 'CLOTH_TOO_WIDE', id: label(d, act, i), message: `row ${r} is ${share.toFixed(2)} x its cut width` });
    }
  }, opts);
  if (!opts.spoil) console.log(`[hanging] width: ${rows} rows, widest ${Object.entries(widest).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')} x cut`);
  return withChecked({ ok: violations.length === 0, violations }, { rows });
}

// 3. Plumb: the front of someone who bends hangs free of the body.
function auditPlumb(opts = {}) {
  const violations = [];
  let links = 0, worst = 0;
  const v = new T.Vector3();
  over((d, act, i) => {
    if (i < 45 || d.who === 'apron') return;
    d.figure.root.updateMatrixWorld(true);
    const down = new T.Vector3(0, -1, 0).transformDirection(d.figure.body.matrixWorld.clone().invert());
    const mid = d.who === 'overcoat' ? 0 : 24; // the column in front
    for (let r = 2; r < d.hung - 8; r++) {
      if (d.who === 'shirt' && r > 14) break;
      const k = r * d.columns + mid;
      v.set(d.p.getX(k) - d.p.getX(k + d.columns), d.p.getY(k) - d.p.getY(k + d.columns), d.p.getZ(k) - d.p.getZ(k + d.columns));
      links++;
      const lean = (v.angleTo(down) * 180) / Math.PI;
      worst = Math.max(worst, lean);
      if (lean > 26) violations.push({ code: 'NOT_PLUMB', id: label(d, act, i), message: `free cloth in front leans ${lean.toFixed(0)} degrees` });
    }
  }, { ...opts, acts: ['bend'] });
  if (!opts.spoil) console.log(`[hanging] plumb: ${links} free links, worst ${worst.toFixed(1)} degrees`);
  return withChecked({ ok: violations.length === 0, violations }, { links });
}

// 4. Calm: second difference of every point, against that of hips, knees and ankles.
function auditCalm({ spoil = null, dressed = DRESSED.slice(4, 8) } = {}) {
  const violations = [];
  let points = 0;
  const worst = {};
  const joints = (f) => f.legs.flatMap((l) => [l.start, l.joint, l.end].flatMap((o) => f.body.worldToLocal(new T.Vector3().setFromMatrixPosition(o.matrixWorld)).toArray()));
  for (const d of dressed) for (const act of Object.keys(ACTS)) {
    const [frames, pose] = ACTS[act];
    let a, b, ja, jb;
    for (let i = 0; i < frames; i++) {
      d.figure.applyPose(pose(d.figure, i));
      d.figure.root.updateMatrixWorld(true);
      spoil?.(d, act, i);
      const c = d.p.array.slice(0, 3 * d.half), jc = joints(d.figure);
      if (a) {
        const jerk = (x, y, z) => { let w = 0; for (let k = 0; k < z.length; k += 3) w = Math.max(w, Math.hypot(z[k] - 2 * y[k] + x[k], z[k + 1] - 2 * y[k + 1] + x[k + 1], z[k + 2] - 2 * y[k + 2] + x[k + 2])); return w; };
        const cloth = jerk(a, b, c), limit = Math.max(0.035, 1.4 * jerk(ja, jb, jc));
        points += c.length / 3;
        worst[`${d.who} ${act}`] = Math.max(worst[`${d.who} ${act}`] ?? 0, cloth);
        if (cloth > limit) violations.push({ code: 'CLOTH_JUMPS', id: label(d, act, i), message: `a point jerks by ${(cloth * 1000).toFixed(0)} mm (limit ${(limit * 1000).toFixed(0)})` });
      }
      [a, b, ja, jb] = [b, c, jb, jc];
    }
  }
  if (!spoil) console.log(`[hanging] calm: ${points} points, worst mm: ${Object.entries(worst).map(([k, v]) => `${k} ${(v * 1000).toFixed(0)}`).join(', ')}`);
  return withChecked({ ok: violations.length === 0, violations }, { points });
}

// 5. Nothing shows through: faces of the inner wall against the nearest point of the drawn trousers.
function auditThrough({ arms = false, ...opts } = {}) {
  const violations = [];
  let faces = 0;
  over((d, act, i) => {
    const { figure, p, half } = d;
    figure.root.updateMatrixWorld(true);
    const down = new T.Vector3(0, -1, 0).transformDirection(figure.body.matrixWorld.clone().invert());
    const mesh = figure.garments.parts.find((q) => q.geometry.attributes.position === p);
    const ix = mesh.geometry.index.array, P = p.array;
    let worst = 0;
    for (const leg of figure.garments.parts) {
      if (!leg.name.endsWith('.trouser')) continue;
      const V = leg.geometry.attributes.position.array, N = leg.geometry.attributes.normal.array;
      for (let t = 0; t < ix.length; t += 3) {
        // Hanging cloth clears the legs with its inner wall; under a hand both give way, and the outer wall is what is seen.
        if (arms ? Math.max(ix[t], ix[t + 1], ix[t + 2]) >= half : Math.min(ix[t], ix[t + 1], ix[t + 2]) < half) continue;
        const [x, y, z] = [0, 1, 2].map((k) => (P[3 * ix[t] + k] + P[3 * ix[t + 1] + k] + P[3 * ix[t + 2] + k]) / 3);
        let near = 6e-4, b = -1;
        for (let v = 0; v < V.length / 2; v += 3) {
          const dx = x - V[v];
          if (dx > 0.025 || dx < -0.025) continue;
          const e = dx * dx + (y - V[v + 1]) ** 2 + (z - V[v + 2]) ** 2;
          if (e < near) { near = e; b = v; }
        }
        // Between thigh and seat both are pressed; nobody sees it.
        if (b < 0 || N[b] * down.x + N[b + 1] * down.y + N[b + 2] * down.z > 0.2) continue;
        faces++;
        worst = Math.min(worst, (x - V[b]) * N[b] + (y - V[b + 1]) * N[b + 1] + (z - V[b + 2]) * N[b + 2]);
      }
    }
    if (worst < (arms ? -0.0035 : -0.0025)) violations.push({ code: 'LEG_SHOWS_THROUGH', id: label(d, act, i), message: `trousers come ${(-worst * 1000).toFixed(1)} mm through the cloth` });
  }, { ...opts, arms });
  if (!opts.spoil) console.log(`[hanging] through${arms ? ' under arms' : ''}: ${faces} faces near a leg`);
  return withChecked({ ok: violations.length === 0, violations }, { faces });
}

// 6. Closed, finite, any order
function auditWhole({ spoil = null, forget = false } = {}) {
  const violations = [];
  let poses = 0;
  const list = Object.entries(ACTS).flatMap(([act, [frames, pose]]) => [0.2, 0.5, 0.9].map((u) => [act, Math.floor(u * frames), pose]));
  for (const d of spoil || forget ? DRESSED.slice(4, 6) : DRESSED) {
    const first = [];
    for (const order of [list.map((_, i) => i), list.map((_, i) => i).reverse()]) for (const i of order) {
      const [act, frame, pose] = list[i];
      d.figure.applyPose(pose(d.figure, frame));
      if (forget && order[0] !== 0) d.p.array[30] += 1e-6;
      spoil?.(d);
      poses++;
      const now = d.figure.garments.parts.map((q) => q.geometry.attributes.position.array.slice());
      if (!now.every((x) => x.every(Number.isFinite))) violations.push({ code: 'NOT_FINITE', id: label(d, act, frame), message: 'cloth has no finite place' });
      if (first[i] && !first[i].every((x, q) => x.every((v, k) => Object.is(v, now[q][k])))) violations.push({ code: 'ORDER_MATTERS', id: label(d, act, frame), message: 'another order of frames gives another drape' });
      if (first[i]) continue;
      first[i] = now;
      d.stage.updateMatrixWorld(true);
      const whole = auditManifolds(d.stage);
      if (!whole.ok) violations.push({ code: 'CLOTH_NOT_CLOSED', id: label(d, act, frame), message: `${whole.open.length} open, ${whole.inverted.length} inverted` });
    }
  }
  return withChecked({ ok: violations.length === 0, violations }, { poses });
}

const row = (d, r, move) => { for (let j = 0; j < d.columns; j++) move(r * d.columns + j, j); };
const RUNS = {
  length: [auditLength, [
    { name: 'hem pulled down by 40 mm', code: 'CLOTH_STRETCHED', run: () => auditLength({ ...quick, spoil: (d) => row(d, 0, (k) => d.p.setY(k, d.p.getY(k) - 0.04)) }) },
    { name: 'two rows on one line', code: 'CLOTH_CRUSHED', run: () => auditLength({ ...quick, spoil: (d) => row(d, 1, (k) => d.p.setXYZ(k, d.p.getX(k + d.columns), d.p.getY(k + d.columns), d.p.getZ(k + d.columns))) }) },
  ]],
  width: [auditWidth, [
    { name: 'hem blown up by 60 %', code: 'CLOTH_TOO_WIDE', run: () => auditWidth({ ...quick, spoil: (d) => row(d, 0, (k) => d.p.setXYZ(k, 1.6 * d.p.getX(k), d.p.getY(k), 1.6 * d.p.getZ(k))) }) },
  ]],
  plumb: [auditPlumb, [
    { name: 'front drawn back to the thighs, as the old shell was', code: 'NOT_PLUMB', run: () => auditPlumb({ spoil: (d) => { for (let r = 0; r < d.hung; r++) row(d, r, (k) => d.p.setZ(k, d.p.getZ(k) - 0.012 * (d.hung - r))); } }) },
  ]],
  calm: [auditCalm, [
    { name: 'one point out of place in one frame', code: 'CLOTH_JUMPS', run: () => auditCalm({ dressed: DRESSED.slice(4, 5), spoil: (d, act, i) => { if (i === 40) d.p.setZ(5, d.p.getZ(5) + 0.08); } }) },
  ]],
  through: [auditThrough, [
    { name: 'front of the cloth 60 mm further back', code: 'LEG_SHOWS_THROUGH', run: () => auditThrough({ ...quick, dressed: DRESSED.slice(4, 6), spoil: (d) => { for (let k = 0; k < d.p.count; k++) if (d.p.getZ(k) > 0.05) d.p.setZ(k, d.p.getZ(k) - 0.06); } }) },
  ]],
  pressed: [() => auditThrough({ arms: true, step: 10, acts: ['sit', 'walk', 'bend'] }), [ // hands do not follow the leg that crosses here
    { name: 'front of the cloth 60 mm further back', code: 'LEG_SHOWS_THROUGH', run: () => auditThrough({ ...quick, arms: true, dressed: DRESSED.slice(4, 6), spoil: (d) => { for (let k = 0; k < d.p.count; k++) if (d.p.getZ(k) > 0.05) d.p.setZ(k, d.p.getZ(k) - 0.06); } }) },
  ]],
  whole: [auditWhole, [
    { name: 'a point without a place', code: 'NOT_FINITE', run: () => auditWhole({ spoil: (d) => d.p.setX(60, NaN) }) },
    { name: 'one bit remembered from before', code: 'ORDER_MATTERS', run: () => auditWhole({ forget: true }) },
  ]],
};
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
let proven = 0;
for (const [name, [audit, faults]] of Object.entries(RUNS)) {
  if (only && !only.includes(name)) continue;
  const report = proveAudit(audit, faults, { name });
  assert.ok(report.ok, `${name}: ${report.violations.length} faults, first: ${report.violations.slice(0, 4).map((v) => `[${v.code}] ${v.id ?? ''} ${v.message}`).join(' | ')}`);
  console.log(`[hanging] ${name}: ok, ${faults.length} planted faults caught, looked at ${JSON.stringify(report.checked)}`);
  proven += faults.length;
}

// 7. Fabric: a stiffer cloth stands in fewer folds; a name nobody knows is an error, not a guess.
{
  const waves = (cloth) => {
    const d = dress('skirt', 1.72, cloth);
    d.figure.applyPose(d.figure.restPose(at0));
    const r = Array.from({ length: 48 }, (_, j) => Math.hypot(d.p.getX(j), d.p.getZ(j) / 0.735));
    return r.filter((v, j) => v > r[(j + 47) % 48] && v >= r[(j + 1) % 48]).length;
  };
  const [knit, wool, denim] = ['woolSweaterKnit', 'wool', 'denim'].map(waves);
  console.log(`[hanging] folds round the hem: knit ${knit}, wool ${wool}, denim ${denim}`);
  assert.ok(knit > denim && wool >= denim && denim >= 3, `folds follow the bending length (${knit}, ${wool}, ${denim})`);
  assert.throws(() => dress('skirt', 1.72, 'moonlight'), /moonlight/);
  assert.throws(() => dress('skirt', 1.72, 'oak'), /oak/);
}
console.log(`[nengine:hanging-cloth] PASS (${proven} planted faults, ${DRESSED.length} dressed figures)`);
