#!/usr/bin/env node
/**
 * NEngine Seated Postures Verification Suite
 *
 *   1. Exports, catalog metadata, `seatContextOf`, and `motionDuration` rows
 *   2. Settling back & sit-and-settle across deep sofas and lounge chairs (3 conditions)
 *   3. All 7 lounging styles (L/R) across heights, placements, themes & articulated hands
 *   4. Chaise reclining (mount, reclined, dismount) with `setRecline`
 *   5. Floor seating (cross-legged & kneeling) standalone and paired with `table.kang`
 *   6. Bar stool mount, seated, swivel (0 mm rail slip), and dismount at `table.counter_42`
 *   7. Coupled rocking at `rockPeriodSeated` with 0 mm floor slip
 *   8. Two sitters sharing a bench (`FIGURE_FIGURE_COLLISION` clean) & bench shifting
 *   9. Posture idle with long-interval leg recrossing & seamless loop parity
 *  10. 3-order (forward / reverse / shuffled) 64-bit FNV-1a seek parity
 *  11. Synthetic negative controls proving every unexempted contact & motion gate fires
 *
 * Run: node NEngine/tests/test_seat_postures.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier, createDigest } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as S from '../src/library/seating.js';
import * as V from '../src/validation/index.js';

const CONDITIONS = [
  { height: 1.55, theme: 'night_study', x: 0.4, z: -0.3, yaw: 0 },
  { height: 1.72, theme: 'archival_paper', x: -0.6, z: 0.5, yaw: 0.65 },
  { height: 1.89, theme: 'night_study', x: 0.8, z: 0.4, yaw: -1.35 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };

function makeStage(cond) {
  const K = createAtelier(cond.theme);
  const root = new THREE.Group();
  V.tagSurface(root, {
    id: 'Floor',
    type: 'floor',
    topY: 0,
    rect: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    edges: {},
  });
  return { K, root };
}

function makeFigure(K, root, height, name = 'Sitter') {
  return C.createFigure(K, root, {
    name,
    height,
    coat: 'jacket',
    armPosture: 'relaxed',
    hands: 'articulated',
  });
}

function describeContact(res) {
  return res.violations.map((v) => `${v.code}:${v.part || ''}/${v.solid || ''}(${((v.penetration ?? v.measured ?? 0) * 1000).toFixed(1)}mm)`).join(' | ');
}

function describeEnv(env) {
  return env.violations.slice(0, 4).map((v) => `${v.code}@f${v.frame}(${v.measured?.toFixed?.(1)}>${v.limit}${v.unit})`).join(' | ');
}

function assertArticulatedHands(fig, label) {
  for (let hi = 0; hi < 2; hi++) {
    const sh = fig.pose?.hands?.[hi]?.shape;
    if (sh && (sh.joints || sh.grasp)) {
      const hr = V.auditHandRange(sh);
      assert.ok(hr.ok, `${label} hand[${hi}] range failed: ${JSON.stringify(hr.violations.slice(0, 2))}`);
      const ho = V.auditHandSelfOverlap(sh);
      assert.ok(ho.ok, `${label} hand[${hi}] self-overlap failed: ${JSON.stringify(ho.violations.slice(0, 2))}`);
    }
  }
  passed++;
}

function assertContactClean(root, fig, piece, label, opts = {}) {
  const res = C.auditSeatContact(root, fig, piece, opts);
  assert.ok(res.ok, `${label} unexempted contact failed: ${describeContact(res)} (backGap=${res.backGap != null ? (res.backGap * 1000).toFixed(1) + 'mm' : 'n/a'})`);
  passed++;
  return res;
}

function assertMotionClean(label, root, figs, piece, duration, evalAt, { tier = 'everyday', contactOpts = {}, sampleContact = true, checkFigIndex = 0 } = {}) {
  const list = Array.isArray(figs) ? figs : [figs];
  const fps = 60;
  const totalFrames = Math.max(12, Math.round(duration * fps));
  const probe = V.createMotionProbe(list);
  const env = V.auditMotionEnvelope(list, (frame) => {
    const u = Math.min(1, Math.max(0, frame / totalFrames));
    const t = Math.min(duration, Math.max(0, frame / fps));
    return evalAt(u, t);
  }, -3, totalFrames + 3, { fps, tier });
  assert.ok(env.ok, `${label} envelope(${tier}, ${duration.toFixed(2)}s) failed: ${describeEnv(env)}`);

  const step = Math.max(1, Math.floor(totalFrames / 8));
  for (let f = 0; f <= totalFrames; f++) {
    const u = f / totalFrames;
    const t = f / fps;
    const out = evalAt(u, t);
    const poses = Array.isArray(out) ? out : [out];
    for (let k = 0; k < list.length; k++) {
      if (poses[k]?.root) list[k].applyPose(poses[k]);
    }
    root.updateMatrixWorld(true);
    probe.sample(f);
    if (sampleContact && (f === 0 || f === totalFrames || f % step === 0)) {
      const opts = f === totalFrames ? contactOpts : { ...contactOpts, requireBackContact: false };
      const c = C.auditSeatContact(root, list[checkFigIndex], piece, opts);
      assert.ok(c.ok, `${label} contact@u=${u.toFixed(2)} failed: ${describeContact(c)}`);
    }
  }
  const pr = probe.report();
  assert.ok(pr.ok, `${label} motion probe failed: ${pr.violations.map((v) => `${v.code}@f${v.frame}(${v.measured?.toFixed?.(4)}>${v.required})`).join(' | ')}`);
  passed++;
}

function digestState(root, figs) {
  root.updateMatrixWorld(true);
  const d = createDigest();
  const mix = (v) => d.mix(Math.round((Number.isFinite(v) ? v : 0) * 1e5));
  for (const fig of figs) {
    const p = fig.pose;
    for (const v of [p.root.x, p.root.y, p.root.z, p.root.yaw, p.hips.dx, p.hips.dy, p.hips.dz, p.hips.pitch, p.hips.yaw, p.hips.roll, p.spine.pitch, p.spine.yaw, p.spine.roll, p.head.pitch, p.head.yaw, p.head.roll]) {
      mix(v);
    }
    for (let i = 0; i < 2; i++) {
      for (const v of [...p.feet[i].pos, p.feet[i].yaw, p.feet[i].pitch, ...p.hands[i].pos, p.hands[i].swivel]) mix(v);
      if (p.hands[i].quat) for (const v of p.hands[i].quat) mix(v);
    }
  }
  return d.hex();
}

// ── 1. Exports, Catalog & Timing ─────────────────────────────────────────────

function testExportsAndTiming() {
  ok(Array.isArray(C.LOUNGE_STYLES) && C.LOUNGE_STYLES.length === 7, 'LOUNGE_STYLES exposes all 7 styles');
  ok(Array.isArray(C.FLOOR_STYLES) && C.FLOOR_STYLES.length === 2, 'FLOOR_STYLES exposes cross_legged and kneeling');
  ok(Boolean(C.SEAT_POSTURE_CATALOG) && NEngine.SEAT_POSTURE_CATALOG === C.SEAT_POSTURE_CATALOG, 'SEAT_POSTURE_CATALOG re-exported from root');
  const controllers = [
    'poseSettleBack',
    'poseSitAndSettle',
    'poseLounge',
    'poseChaiseRecline',
    'poseFloorSeat',
    'poseBarStool',
    'poseRocking',
    'poseBenchShare',
    'poseBenchShift',
  ];
  for (const name of controllers) {
    ok(typeof C[name] === 'function', `${name} exported from nengine/characters`);
    const dur = C.motionDuration(name);
    ok(dur.seconds > 0 && dur.frames >= 12 && dur.min > 0, `motionDuration('${name}') returns finite positive real time`);
  }
  ok(typeof C.posePostureIdle === 'function' && typeof C.auditSeatContact === 'function', 'posePostureIdle & auditSeatContact exported');
}

// ── 2. Settling Back & Sit-and-Settle ────────────────────────────────────────

function testSettleAndSit() {
  const pieces = ['sofa.chesterfield', 'sofa.ottoman_divan', 'chair.shell_lounge', 'chair.club_tub', 'chair.pavilion_lounge'];
  for (const id of pieces) {
    for (let ci = 0; ci < CONDITIONS.length; ci++) {
      const cond = CONDITIONS[ci];
      const { K, root } = makeStage(cond);
      const piece = S.createSeating(K, root, id, { x: cond.x, z: cond.z, yaw: cond.yaw });
      const fig = makeFigure(K, root, cond.height);
      const places = piece.userData.anchors.places || [];
      const placeIndex = places.length >= 3 ? 1 : 0;
      const reqBack = id !== 'sofa.ottoman_divan';

      C.applySettleBack(fig, { piece, placeIndex, u: 1 });
      assertContactClean(root, fig, piece, `settleBack ${id} h=${cond.height}`, { placeIndex, requireBackContact: reqBack });
      assertArticulatedHands(fig, `settleBack ${id} h=${cond.height}`);

      if (ci === 1) {
        assertMotionClean(`${id} settleBack`, root, fig, piece, C.motionDuration('poseSettleBack').seconds,
          (u) => C.poseSettleBack(fig, { piece, placeIndex, u }),
          { tier: 'calm', contactOpts: { placeIndex, requireBackContact: reqBack } });
        assertMotionClean(`${id} sitAndSettle(sit)`, root, fig, piece, C.motionDuration('poseSitAndSettle').seconds,
          (u) => C.poseSitAndSettle(fig, { piece, placeIndex, u, direction: 'sit' }),
          { tier: 'everyday', contactOpts: { placeIndex, requireBackContact: reqBack } });
        assertMotionClean(`${id} sitAndSettle(stand)`, root, fig, piece, C.motionDuration('poseSitAndSettle').seconds,
          (u) => C.poseSitAndSettle(fig, { piece, placeIndex, u, direction: 'stand' }),
          { tier: 'everyday', contactOpts: { placeIndex } });
      }
    }
  }
}

// ── 3. Lounging Variants (7 styles x L/R x 3 conditions) ─────────────────────

function testLounging() {
  for (const style of C.LOUNGE_STYLES) {
    for (const side of ['right', 'left']) {
      for (let ci = 0; ci < CONDITIONS.length; ci++) {
        const cond = CONDITIONS[ci];
        const { K, root } = makeStage(cond);
        const piece = S.createSeating(K, root, 'sofa.chesterfield', { x: cond.x, z: cond.z, yaw: cond.yaw });
        const fig = makeFigure(K, root, cond.height);
        const placeIndex = style === 'arm_rest' ? (side === 'right' ? 0 : 2) : 1;
        C.applyLounge(fig, { piece, placeIndex, style, side, u: 1 });
        assertContactClean(root, fig, piece, `lounge/${style}/${side} h=${cond.height}`, { placeIndex });
        assertArticulatedHands(fig, `lounge/${style}/${side} h=${cond.height}`);
        if (ci === 1 && side === 'right') {
          assertMotionClean(`lounge/${style}`, root, fig, piece, C.motionDuration('poseLounge').seconds,
            (u) => C.poseLounge(fig, { piece, placeIndex, style, side, u }),
            { tier: 'everyday', contactOpts: { placeIndex } });
        }
      }
    }
  }
}

// ── 4. Chaise Recline ────────────────────────────────────────────────────────

function testChaiseRecline() {
  for (const id of ['sofa.chaise_longue', 'sofa.tube_chaise', 'sofa.steel_daybed']) {
    for (let ci = 0; ci < CONDITIONS.length; ci++) {
      const cond = CONDITIONS[ci];
      const { K, root } = makeStage(cond);
      const piece = S.createSeating(K, root, id, { x: cond.x, z: cond.z, yaw: cond.yaw });
      const fig = makeFigure(K, root, cond.height);
      if (id === 'sofa.tube_chaise') {
        C.applyChaiseRecline(fig, { piece, phase: 'reclined', reclineAngle: 0.65, u: 1 });
        assertContactClean(root, fig, piece, `${id} reclined(0.65) h=${cond.height}`, { recline: true });
        C.applyChaiseRecline(fig, { piece, phase: 'reclined', reclineAngle: 0, u: 1 });
      } else {
        C.applyChaiseRecline(fig, { piece, phase: 'reclined', u: 1 });
      }
      assertContactClean(root, fig, piece, `${id} reclined h=${cond.height}`, { recline: true });
      assertArticulatedHands(fig, `${id} reclined h=${cond.height}`);
      if (ci === 1) {
        assertMotionClean(`${id} mount`, root, fig, piece, C.motionDuration('poseChaiseRecline').seconds,
          (u) => C.poseChaiseRecline(fig, { piece, phase: 'mount', u }),
          { tier: 'everyday', contactOpts: { recline: true } });
        assertMotionClean(`${id} dismount`, root, fig, piece, C.motionDuration('poseChaiseRecline').seconds,
          (u) => C.poseChaiseRecline(fig, { piece, phase: 'dismount', u }),
          { tier: 'everyday', contactOpts: { recline: true } });
      }
    }
  }
}

// ── 5. Floor Seating (Cross-Legged & Kneeling, Solo & Paired) ────────────────

function testFloorSeating() {
  for (const style of C.FLOOR_STYLES) {
    for (const paired of [false, true]) {
      for (let ci = 0; ci < CONDITIONS.length; ci++) {
        const cond = CONDITIONS[ci];
        const { K, root } = makeStage(cond);
        const zaisu = S.createSeating(K, root, 'chair.zaisu', { x: cond.x, z: cond.z, yaw: cond.yaw });
        let table = null;
        if (paired) {
          table = S.createSeating(K, root, 'table.kang');
          S.pairSeating(zaisu, table, { gap: 0.04 });
        }
        const fig = makeFigure(K, root, cond.height);
        C.applyFloorSeat(fig, { piece: zaisu, table, style, u: 1, handsOnTable: paired });
        assertContactClean(root, fig, zaisu, `floor/${style} paired=${paired} h=${cond.height}`);
        assertArticulatedHands(fig, `floor/${style} paired=${paired} h=${cond.height}`);
        if (ci === 1) {
          const dur = C.motionDuration('poseFloorSeat').seconds;
          assertMotionClean(`floor/${style} paired=${paired} sit`, root, fig, zaisu, dur,
            (u) => C.poseFloorSeat(fig, { piece: zaisu, table, style, u, direction: 'sit', handsOnTable: paired }),
            { tier: 'everyday' });
          assertMotionClean(`floor/${style} paired=${paired} stand`, root, fig, zaisu, dur,
            (u) => C.poseFloorSeat(fig, { piece: zaisu, table, style, u, direction: 'stand', handsOnTable: paired }),
            { tier: 'everyday' });
        }
      }
    }
  }
}

// ── 6. Bar Stool (Mount, Seated, Swivel w/ Zero Rail Slip, Dismount) ─────────

function testBarStool() {
  for (let ci = 0; ci < CONDITIONS.length; ci++) {
    const cond = CONDITIONS[ci];
    const { K, root } = makeStage(cond);
    const stool = S.createSeating(K, root, 'chair.loop_bar_stool', { x: cond.x, z: cond.z, yaw: cond.yaw });
    const counter = S.createSeating(K, root, 'table.counter_42');
    S.pairSeating(stool, counter);
    const fig = makeFigure(K, root, cond.height);
    C.applyBarStool(fig, { piece: stool, counter, phase: 'seated', u: 1, handsOnCounter: true });
    assertContactClean(root, fig, stool, `bar seated h=${cond.height}`);
    assertArticulatedHands(fig, `bar seated h=${cond.height}`);

    if (ci === 1) {
      assertMotionClean('bar mount', root, fig, stool, C.motionDuration('poseBarStool', { phase: 'mount' }).seconds,
        (u) => C.poseBarStool(fig, { piece: stool, counter, phase: 'mount', u, handsOnCounter: true }),
        { tier: 'everyday' });
      assertMotionClean('bar dismount', root, fig, stool, C.motionDuration('poseBarStool', { phase: 'dismount' }).seconds,
        (u) => C.poseBarStool(fig, { piece: stool, counter, phase: 'dismount', u }),
        { tier: 'everyday' });

      // Swivel coupled to setSwivel + rail-relative 0 mm foot slip verification
      const swivelDur = C.motionDuration('poseBarStool', { phase: 'swivel', angle: Math.PI / 3 }).seconds;
      assertMotionClean('bar swivel', root, fig, stool, swivelDur,
        (u) => C.poseBarStool(fig, { piece: stool, counter, phase: 'swivel', u, swivelFrom: 0, swivelTo: Math.PI / 3 }),
        { tier: 'everyday' });

      const swivelNode = stool.userData.anchors.swivel;
      let refLocal = null;
      let maxRailSlip = 0;
      for (let i = 0; i <= 20; i++) {
        const u = i / 20;
        const p = C.poseBarStool(fig, { piece: stool, counter, phase: 'swivel', u, swivelFrom: 0, swivelTo: Math.PI / 3 });
        fig.applyPose(p);
        root.updateMatrixWorld(true);
        const cur = [0, 1].map((fi) => swivelNode.worldToLocal(new THREE.Vector3(...p.feet[fi].pos)));
        if (!refLocal) refLocal = cur;
        else {
          for (let fi = 0; fi < 2; fi++) {
            maxRailSlip = Math.max(maxRailSlip, cur[fi].distanceTo(refLocal[fi]));
          }
        }
      }
      ok(maxRailSlip < 1e-4, `bar swivel keeps feet locked to rotating footBar (maxRailSlip=${(maxRailSlip * 1000).toFixed(4)} mm)`);
    }
  }
}

// ── 7. Coupled Rocking (Zero Floor Slip at rockPeriodSeated) ─────────────────

function testRocking() {
  for (let ci = 0; ci < CONDITIONS.length; ci++) {
    const cond = CONDITIONS[ci];
    const { K, root } = makeStage(cond);
    const rocker = S.createSeating(K, root, 'chair.ladder_rocker', { x: cond.x, z: cond.z, yaw: cond.yaw });
    const fig = makeFigure(K, root, cond.height);
    const period = rocker.userData.info.rockPeriodSeated;

    if (ci === 1) {
      assertMotionClean('rocking 2 periods', root, fig, rocker, period * 2,
        (u, t) => C.poseRocking(fig, { piece: rocker, t }),
        { tier: 'calm' });
      // Verify 0.0 mm floor slip across the full rocking cycle
      let refFeet = null;
      let maxSlip = 0;
      for (let i = 0; i <= 24; i++) {
        const p = C.poseRocking(fig, { piece: rocker, t: (i / 24) * period });
        fig.applyPose(p);
        root.updateMatrixWorld(true);
        if (!refFeet) refFeet = p.feet.map((f) => f.pos.slice());
        else {
          for (let fi = 0; fi < 2; fi++) {
            maxSlip = Math.max(maxSlip, Math.hypot(
              p.feet[fi].pos[0] - refFeet[fi][0],
              p.feet[fi].pos[1] - refFeet[fi][1],
              p.feet[fi].pos[2] - refFeet[fi][2],
            ));
          }
        }
      }
      ok(maxSlip < 1e-6, `rocking keeps planted feet locked on floor (maxSlip=${(maxSlip * 1000).toFixed(4)} mm)`);
    } else {
      for (const frac of [0, 0.25, 0.5, 0.75]) {
        C.applyRocking(fig, { piece: rocker, t: frac * period });
        assertContactClean(root, fig, rocker, `rocking h=${cond.height} frac=${frac}`);
      }
      assertArticulatedHands(fig, `rocking h=${cond.height}`);
    }
  }
}

// ── 8. Sharing a Bench & Shifting Sideways ───────────────────────────────────

function testBenchShareAndShift() {
  for (const id of ['sofa.church_pew', 'sofa.backed_bench', 'sofa.chesterfield']) {
    const cond = CONDITIONS[1];
    const { K, root } = makeStage(cond);
    const piece = S.createSeating(K, root, id, { x: cond.x, z: cond.z, yaw: cond.yaw });
    const figA = makeFigure(K, root, 1.78, 'SitterA');
    const figB = makeFigure(K, root, 1.62, 'SitterB');
    const places = piece.userData.anchors.places;
    C.applyBenchShare([figA, figB], { piece });
    assertContactClean(root, figA, piece, `benchShare/${id} A`, { placeIndex: 0 });
    assertContactClean(root, figB, piece, `benchShare/${id} B`, { placeIndex: places.length - 1 });
    assertArticulatedHands(figA, `benchShare/${id} A`);
    assertArticulatedHands(figB, `benchShare/${id} B`);
    const coll = V.auditCollisions(root);
    ok(!coll.violations.some((v) => v.code === 'FIGURE_FIGURE_COLLISION'), `benchShare/${id} has zero FIGURE_FIGURE_COLLISION`);

    assertMotionClean(`benchShare/${id} turn`, root, [figA, figB], piece, C.motionDuration('poseBenchShare').seconds,
      (u) => C.poseBenchShare([figA, figB], { piece, u }),
      { tier: 'calm', sampleContact: false });

    // Solo sideways shift
    const { K: K2, root: root2 } = makeStage(CONDITIONS[2]);
    const piece2 = S.createSeating(K2, root2, id, { x: CONDITIONS[2].x, z: CONDITIONS[2].z, yaw: CONDITIONS[2].yaw });
    const figS = makeFigure(K2, root2, 1.72, 'Shifter');
    assertMotionClean(`benchShift/${id}`, root2, figS, piece2, C.motionDuration('poseBenchShift').seconds,
      (u) => C.poseBenchShift(figS, { piece: piece2, fromPlace: 0, toPlace: piece2.userData.anchors.places.length - 1, u }),
      { tier: 'everyday' });
  }
}

// ── 9. Posture Idle (with Long-Interval Recross & Seamless Loop) ─────────────

function testPostureIdle() {
  const cond = CONDITIONS[1];
  const { K, root } = makeStage(cond);
  const piece = S.createSeating(K, root, 'sofa.chesterfield', { x: cond.x, z: cond.z, yaw: cond.yaw });
  const fig = makeFigure(K, root, 1.72);
  const base = C.poseLounge(fig, { piece, placeIndex: 1, style: 'crossed_knee', side: 'right', u: 1 });
  const opts = {
    seed: 'idle-recross',
    recross: { piece, placeIndex: 1, style: 'crossed_knee', period: 16, swapSeconds: 3.4 },
  };
  assertMotionClean('posePostureIdle recross 20s', root, fig, piece, 20,
    (u, t) => C.posePostureIdle(fig, base, t, opts),
    { tier: 'calm', contactOpts: { placeIndex: 1 } });

  // Seamless loop parity when loopPeriod is given
  const loopOpts = { seed: 'loop-parity', loopPeriod: 8 };
  const p0 = C.posePostureIdle(fig, base, 0, loopOpts);
  const pEnd = C.posePostureIdle(fig, base, 8, loopOpts);
  fig.applyPose(p0);
  const h0 = digestState(root, [fig]);
  fig.applyPose(pEnd);
  const hEnd = digestState(root, [fig]);
  equal(h0, hEnd, 'posePostureIdle loopPeriod produces bit-identical wrap at t=0 and t=loopPeriod');
}

// ── 10. 3-Order Seek Parity (Forward / Reverse / Seeded-Shuffled) ────────────

function testSeekParity() {
  const cond = CONDITIONS[1];
  const { K, root } = makeStage(cond);
  const sofa = S.createSeating(K, root, 'sofa.chesterfield', { x: -1.5, z: 0, yaw: 0.4 });
  const chaise = S.createSeating(K, root, 'sofa.tube_chaise', { x: 1.5, z: 0, yaw: -0.5 });
  const zaisu = S.createSeating(K, root, 'chair.zaisu', { x: 0, z: 1.6, yaw: 0.8 });
  const kang = S.createSeating(K, root, 'table.kang');
  S.pairSeating(zaisu, kang, { gap: 0.04 });
  const stool = S.createSeating(K, root, 'chair.loop_bar_stool', { x: 0, z: -1.6, yaw: -0.3 });
  const counter = S.createSeating(K, root, 'table.counter_42');
  S.pairSeating(stool, counter);
  const rocker = S.createSeating(K, root, 'chair.ladder_rocker', { x: 2.2, z: -1.6, yaw: 0.2 });

  const f1 = makeFigure(K, root, 1.72, 'F1');
  const f2 = makeFigure(K, root, 1.65, 'F2');
  const f3 = makeFigure(K, root, 1.80, 'F3');
  const f4 = makeFigure(K, root, 1.72, 'F4');
  const f5 = makeFigure(K, root, 1.72, 'F5');
  const figs = [f1, f2, f3, f4, f5];

  const evalSample = (idx) => {
    const u = idx / 19;
    f1.applyPose(C.poseSitAndSettle(f1, { piece: sofa, placeIndex: 1, u, direction: 'sit' }));
    f2.applyPose(C.poseChaiseRecline(f2, { piece: chaise, phase: 'mount', u }));
    f3.applyPose(C.poseFloorSeat(f3, { piece: zaisu, table: kang, style: 'cross_legged', u, handsOnTable: true }));
    f4.applyPose(C.poseBarStool(f4, { piece: stool, counter, phase: 'swivel', u, swivelFrom: -0.4, swivelTo: 0.5 }));
    f5.applyPose(C.poseRocking(f5, { piece: rocker, t: u * rocker.userData.info.rockPeriodSeated }));
    return digestState(root, figs);
  };

  const N = 20;
  const fwd = Array.from({ length: N }, (_, i) => evalSample(i));
  const rev = new Array(N);
  for (let i = N - 1; i >= 0; i--) rev[i] = evalSample(i);

  // Deterministic LCG-1729 permutation
  const perm = Array.from({ length: N }, (_, i) => i);
  let seed = 1729;
  for (let i = N - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  const shuf = new Array(N);
  for (const idx of perm) shuf[idx] = evalSample(idx);

  equal(rev, fwd, 'reverse evaluation matches forward 64-bit FNV-1a digest bit-for-bit');
  equal(shuf, fwd, 'shuffled evaluation matches forward 64-bit FNV-1a digest bit-for-bit');
}

// ── 11. Synthetic Negative Controls ──────────────────────────────────────────

function testNegativeControls() {
  const cond = CONDITIONS[0];

  // (a) Bolt-upright front-edge sitting on deep Chesterfield fails requireBackContact
  // (a) Upright front-edge sit on a backrest chair where the solver leans (`back: true`) triggers MISSING_BACK_CONTACT
  {
    const { K, root } = makeStage(cond);
    const chair = S.createSeating(K, root, 'chair.club_tub');
    const fig = makeFigure(K, root, 1.72);
    const seat = C.seatSpecOf(fig, chair.userData.anchors.places[0]);
    fig.applyPose(C.poseSitStand(fig, { seat, u: 0, footForward: S.stanceFor(fig, chair.userData.anchors.places[0]) }));
    const res = C.auditSeatContact(root, fig, chair, { placeIndex: 0, requireBackContact: true });
    ok(!res.ok && res.violations.some((v) => v.code === 'MISSING_BACK_CONTACT'),
      'negative control (a): bolt-upright front-edge sit on club_tub triggers MISSING_BACK_CONTACT');
  }

  // (b) Reclining on chaise without lifting legs (plain manual spec bypassing seat-fit clearance) fails auditSeatContact
  {
    const { K, root } = makeStage(cond);
    const chaise = S.createSeating(K, root, 'sofa.chaise_longue');
    const fig = makeFigure(K, root, 1.72);
    const seat = { ...C.seatSpecOf(fig, chaise.userData.anchors.places[0]) };
    fig.applyPose(C.poseSitStand(fig, { seat, u: 0 }));
    const res = C.auditSeatContact(root, fig, chaise, { recline: true });
    ok(!res.ok && res.violations.some((v) => v.code === 'FIGURE_SOLID_COLLISION' && /shin|thigh|foot/i.test(v.part || '')),
      'negative control (b): sitting straight down into chaise pad triggers leg FIGURE_SOLID_COLLISION');
  }

  // (c) Shins pushed backward into Chesterfield cushion: hidden by standard figureSeats exemption, caught by auditSeatContact!
  {
    const { K, root } = makeStage(cond);
    const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Chesterfield' });
    const fig = makeFigure(K, root, 1.72, 'DeepSitter');
    const pose = C.poseSettleBack(fig, { piece: sofa, placeIndex: 1, u: 1 });
    // Pull both feet 35 cm backward so shins slice straight through the front cushion
    const r = C.seatContextOf(fig, sofa, { placeIndex: 1 }).root;
    const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
    for (let i = 0; i < 2; i++) {
      pose.feet[i].pos = [pose.feet[i].pos[0] - fx * 0.35, 0, pose.feet[i].pos[2] - fz * 0.35];
      pose.feet[i].anklePos = null;
      pose.feet[i].planted = true;
    }
    fig.applyPose(pose);
    root.updateMatrixWorld(true);
    const exempted = V.auditCollisions(root, { figureSeats: { DeepSitter: 'Chesterfield' } });
    const unexempted = C.auditSeatContact(root, fig, sofa, { placeIndex: 1 });
    ok(!exempted.violations.some((v) => /shin/i.test(v.part || '')),
      'negative control (c1): standard figureSeats exemption hides shins slicing through Chesterfield');
    ok(!unexempted.ok && unexempted.violations.some((v) => v.code === 'FIGURE_SOLID_COLLISION' && /shin/i.test(v.part || '')),
      'negative control (c2): unexempted auditSeatContact catches shins slicing through Chesterfield');
  }

  // (d) Hand pushed into Chesterfield backrest/armrest caught by auditSeatContact
  {
    const { K, root } = makeStage(cond);
    const sofa = S.createSeating(K, root, 'sofa.chesterfield');
    const fig = makeFigure(K, root, 1.72);
    const pose = C.poseSettleBack(fig, { piece: sofa, placeIndex: 1, u: 1 });
    const r = C.seatContextOf(fig, sofa, { placeIndex: 1 }).root;
    const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
    pose.hands[0].pos = [r.x - fx * 0.45, r.y + 0.58, r.z - fz * 0.45];
    fig.applyPose(pose);
    const res = C.auditSeatContact(root, fig, sofa, { placeIndex: 1 });
    ok(!res.ok && res.violations.some((v) => v.code === 'FIGURE_SOLID_COLLISION' && /hand|forearm|upperArm/i.test(v.part || '')),
      'negative control (d): hand pushed into Chesterfield backrest caught by auditSeatContact');
  }

  // (e) Fast transition (0.35 s) caught by auditMotionEnvelope
  {
    const { K, root } = makeStage(cond);
    const sofa = S.createSeating(K, root, 'sofa.chesterfield');
    const fig = makeFigure(K, root, 1.72);
    const env = V.auditMotionEnvelope([fig], (f) => C.poseSitAndSettle(fig, {
      piece: sofa, placeIndex: 1, u: Math.min(1, Math.max(0, f / 21)), direction: 'sit',
    }), -2, 23, { fps: 60, tier: 'everyday' });
    ok(!env.ok && env.violations.length > 0, 'negative control (e): 0.35 s sit-and-settle caught by auditMotionEnvelope');
  }

  // (f) Two sitters crowded onto the same place caught by FIGURE_FIGURE_COLLISION
  {
    const { K, root } = makeStage(cond);
    const pew = S.createSeating(K, root, 'sofa.church_pew');
    const figA = makeFigure(K, root, 1.75, 'CrowdA');
    const figB = makeFigure(K, root, 1.75, 'CrowdB');
    C.applyBenchShare([figA, figB], { piece: pew, places: [0, 0] });
    const coll = V.auditCollisions(root);
    ok(!coll.ok && coll.violations.some((v) => v.code === 'FIGURE_FIGURE_COLLISION'),
      'negative control (f): crowded sitters on same bench place caught by FIGURE_FIGURE_COLLISION');
  }

  // (g) Invalid arguments throw RangeError / TypeError
  {
    const { K, root } = makeStage(cond);
    const sofa = S.createSeating(K, root, 'sofa.chesterfield');
    const fig = makeFigure(K, root, 1.72);
    throws(() => C.poseLounge(fig, { piece: sofa, style: 'levitate' }), RangeError, 'invalid lounge style throws RangeError');
    throws(() => C.poseChaiseRecline(fig, { piece: sofa, phase: 'jump' }), RangeError, 'invalid chaise phase throws RangeError');
    throws(() => C.poseFloorSeat(fig, { piece: sofa, style: 'headstand' }), RangeError, 'invalid floor style throws RangeError');
    throws(() => C.poseBarStool(fig, { piece: sofa, phase: 'teleport' }), RangeError, 'invalid bar stool phase throws RangeError');
    throws(() => C.poseRocking(fig, { piece: sofa, t: 0 }), TypeError, 'non-rocking piece in poseRocking throws TypeError');
    throws(() => C.poseBenchShare([fig], { piece: sofa }), RangeError, 'single figure in poseBenchShare throws RangeError');
  }
}

export async function runSeatPostureTests() {
  passed = 0;
  testExportsAndTiming();
  testSettleAndSit();
  testLounging();
  testChaiseRecline();
  testFloorSeating();
  testBarStool();
  testRocking();
  testBenchShareAndShift();
  testPostureIdle();
  testSeekParity();
  testNegativeControls();
  console.log(`Seated postures suite passed (${passed} checks across 8 posture families, 3 conditions, seek parity & 7 negative controls).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runSeatPostureTests();
