#!/usr/bin/env node
/**
 * NEngine Leg Clearance & Calm Side-Step Verification Suite
 *
 * Verifies with `auditBodies({ stage: 'exact' })` and `auditFootSteps` (each part under a minute):
 *   - `--part core` (default): gait seek-purity and zero allocation, four representative figures
 *     (slim 1.56 m shirt + hair, default 1.72 m jacket, broad 1.88 m overcoat, apron 1.70 m
 *     waistcoat) on casement & shoji at 24/30/60 fps plus `auditDarts`, portable baselines
 *     (`tests/portable.mjs`), and `proveAudit`.
 *   - `--part curves`: tight/S/U/showcase walking curves in `panels` and `continuous`.
 *   - `--part figures1` / `figures2`: body-gate figures (`Ap, B` / `Cp, D`) on casement close,
 *     barn slider, door pull close, and revolving door.
 *   - `--part shoes1` / `shoes2`: all 12 footwear kinds (6 per part) on casement open, shoji
 *     passage, and sharp curve.
 *   - `--part k/N` (e.g. `1/32`..`32/32`): all 131 door, window, curtain, and wall-control plans
 *     at 1.55, 1.72, 1.88 m across three garments (`panels jacket`, `continuous shirt`, `continuous
 *     overcoat` = 393 full-timeline audits).
 */

import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { THREE, createAtelier, createTheme } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';
import { createWalkGait } from '../src/kinematics/gait_cycle.js';
import { assertFingerprint, createFingerprint } from './portable.mjs';

const FPS = 60;
const MAKE = { door: 'createDoor', window: 'createWindow', control: 'createWallControl', cabinet: 'createCabinetUnit', drawer: 'createDrawerUnit' };
const GARMENTS = [
  { tag: 'panels_jacket', garments: 'panels', coat: 'jacket' },
  { tag: 'continuous_shirt', garments: 'continuous', coat: 'shirt' },
  { tag: 'continuous_overcoat', garments: 'continuous', coat: 'overcoat' },
];
const OUTFITS = Object.freeze({
  A: { height: 1.56, build: 0.90, coat: 'shirt', garments: 'continuous', hair: { model: 'shoulder', seed: 3 }, upperBody: 'articulated', armPosture: 'relaxed' },
  Ap: { height: 1.56, build: 0.90, coat: 'shirt', garments: 'panels', hair: { model: 'shoulder', seed: 3 } },
  B: { height: 1.72, build: 1.00, coat: 'jacket', garments: 'panels' },
  C: { height: 1.88, build: 1.12, coat: 'overcoat', garments: 'continuous', upperBody: 'articulated', armPosture: 'relaxed' },
  Cp: { height: 1.88, build: 1.12, coat: 'jacket', garments: 'panels' },
  D: { height: 1.70, build: 1.00, coat: 'waistcoat', apron: true, garments: 'continuous', upperBody: 'articulated', armPosture: 'relaxed' },
});
const SHOE_KINDS = [null, ...(Array.isArray(L.FOOTWEAR_KINDS) ? L.FOOTWEAR_KINDS : Object.keys(L.FOOTWEAR_KINDS))];

// Portable baselines recorded for untouched non-stepping plans and straight/stair walks (updated for walk weight shift & sleeve refinement).
const CLEAN_BASELINES = Object.freeze({
  sashOpen: { count: 609, exact: '565a29440670b390', sums: [443.9766523872299, 419.13626138777505, 423.9737290386744] },
  thermostat: { count: 647, exact: '2a06c3194955544e', sums: [439.8515558133084, 413.005153162951, 417.03765884859223] },
  pushButton: { count: 647, exact: '2a06c3194955544e', sums: [441.892993649564, 415.66951369551305, 420.638348735469] },
  switchPassing: { count: 609, exact: '565a29440670b390', sums: [327.0437424351105, 316.1976325380188, 318.9332725862314] },
  doorPushLeave: { count: 628, exact: '409799f881ccb7ee', sums: [118.99435869962443, 111.94258182558292, 119.0617122546944] },
  doorPeekPush: { count: 590, exact: 'dcc4b149587c938f', sums: [65.60874218561365, 64.07159467935878, 62.777319712434824] },
  barnBack: { count: 590, exact: 'dcc4b149587c938f', sums: [97.4102707237397, 91.09854381494611, 98.87814963635229] },
  drawer0: { count: 609, exact: '565a29440670b390', sums: [437.17136572688435, 414.8355128621872, 425.56601271504314] },
  straightWalk: { count: 624, exact: 'cf5d690c77475828', sums: [307.83415283033935, 318.1268163471742, 308.8532537980629] },
  stairClimb: { count: 754, exact: '59d149b6b48e152c', sums: [223.26460515706881, 227.66396501422864, 221.09513995658688] },
});

function buildCases() {
  const list = [];
  const add = (plan, kind, built, options = {}, { h = 1.72, hands = 'articulated' } = {}) => list.push({ plan, kind, built, options, h, hands });
  for (const h of [1.55, 1.72, 1.88]) {
    for (const side of ['pull', 'push']) {
      for (const hinge of ['left', 'right']) add('planDoorPassage', 'door', { variant: 'flush_lever', hinge }, { side, after: 'leave' }, { h });
      add('planDoorPassage', 'door', { variant: 'flush_lever', hinge: h === 1.72 ? 'right' : 'left' }, { side, after: 'close' }, { h });
      add('planDoorHold', 'door', { variant: 'flush_lever' }, { side }, { h });
    }
    add('planDoubleDoors', 'door', { variant: 'bronze_pair' }, { side: 'push' }, { h });
    add('planSlidingPassage', 'door', { variant: 'shoji_pair' }, {}, { h });
    add('planRevolvingPassage', 'door', { variant: 'revolving' }, {}, { h });
    add('planCupboardFetch', 'cabinet', {}, { part: 0 }, { h });
    add('planCupboardFetch', 'drawer', {}, { part: 0 }, { h });
    for (const action of ['open', 'close']) {
      add('planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { action }, { h });
      add('planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action }, { h });
      add('planCurtainDraw', 'window', { variant: 'curtain' }, { action }, { h });
      add('planShojiWindow', 'window', { variant: 'shoji_screen', y: 0.45 }, { action }, { h });
    }
    add('planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'open' }, { h });
    add('planHatchVent', 'window', { variant: 'clerestory', y: 1 }, {}, { h });
    add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, { direction: h === 1.72 ? -1 : 1 }, { h });
    add('planButtonPress', 'control', { variant: 'lift_call', y: 1.05 }, { part: h > 1.8 ? 1 : 0 }, { h });
    add('planDoorbell', 'control', { variant: 'doorbell', y: 1.2 }, {}, { h });
    add('planThermostatDial', 'control', { variant: 'thermostat', y: 1.35 }, { temperature: h > 1.8 ? 18 : 22 }, { h });
  }
  for (const [variant, side, hands] of [
    ['glass_leaf', 'pull'], ['glass_leaf', 'push'], ['six_panel', 'pull'], ['six_panel', 'push'], ['six_panel', 'pull', 'mitt'], ['carved_leaf', 'pull'],
    ['oak_panelled', 'pull'], ['deco_metal', 'pull'], ['plank_great', 'pull'], ['plank_great', 'push'], ['flush_lever', 'push', 'mitt'],
  ]) add('planDoorPassage', 'door', { variant, hinge: 'left' }, { side, after: 'leave' }, { hands });
  for (const side of ['pull', 'push']) {
    add('planDoorPassage', 'door', { variant: 'flush_lever' }, { side, after: 'closer' });
    add('planDoorPassage', 'door', { variant: 'flush_lever', x: 1.4, z: -2.2, yaw: 2.3 }, { side, after: 'leave', approach: 0, depart: 0 });
    add('planDoorPassage', 'door', { variant: 'flush_lever' }, { side, after: 'leave', pace: 1.2 });
    add('planDoorClose', 'door', { variant: 'flush_lever' }, { side });
    add('planDoorPeek', 'door', { variant: 'flush_lever' }, { side });
    add('planDoorKnock', 'door', { variant: 'flush_lever' }, { side });
    add('planDoorHold', 'door', { variant: 'flush_lever' }, { side, after: 'closer' });
    add('planDoubleDoors', 'door', { variant: 'salon_pair' }, { side });
  }
  add('planDoorPassage', 'door', { variant: 'six_panel' }, { side: 'push', after: 'close' });
  add('planDoorPassage', 'door', { variant: 'glass_leaf' }, { side: 'pull', after: 'close' });
  add('planDoubleDoors', 'door', { variant: 'bronze_pair' }, { side: 'pull' });
  add('planSlidingPassage', 'door', { variant: 'shoji_pair' }, { after: 'close' });
  add('planSlidingPassage', 'door', { variant: 'barn_slider' });
  add('planSlidingPassage', 'door', { variant: 'barn_slider' }, { side: 'back' });
  add('planSlidingPassage', 'door', { variant: 'barn_slider', hinge: 'right' }, { side: 'back', after: 'close' }, { h: 1.88 });
  add('planSlidingPassage', 'door', { variant: 'barn_slider' }, { after: 'close' }, { h: 1.55 });
  add('planCupboardFetch', 'cabinet', {}, { part: 1 });
  add('planCupboardFetch', 'cabinet', {}, { part: 0 }, { hands: 'mitt' });
  for (const part of [1, 2, 3]) add('planCupboardFetch', 'drawer', {}, { part });
  add('planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'close' });
  add('planSashWindow', 'window', { variant: 'victorian_sash', y: 0.85 }, { action: 'open' }, { hands: 'mitt' });
  add('planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { part: 1 });
  add('planHatchVent', 'window', { variant: 'mashrabiya', y: 0.9 });
  add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, { inPassing: false });
  add('planSwitchFlick', 'control', { variant: 'rocker_switch', y: 1.15 }, { action: 'on' });
  add('planSwitchFlick', 'control', { variant: 'rocker_switch', y: 1.15 }, { action: 'off' });
  add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, {}, { hands: 'mitt' });
  add('planButtonPress', 'control', { variant: 'push_button', y: 1.05 });
  add('planDoorbell', 'control', { variant: 'bell_pull', y: 1.2 });
  return list;
}

const isOppLeg = (v) => {
  if (v.code !== 'BODY_THROUGH_SELF') return false;
  const a = String(v.partA || '');
  const b = String(v.partB || '');
  const leg = (s) => /^(thigh|shin|foot|shoe)/i.test(s);
  const side = (s) => (s.endsWith('L') ? 'L' : s.endsWith('R') ? 'R' : '');
  return leg(a) && leg(b) && side(a) && side(b) && side(a) !== side(b);
};

function worstLeg(root, fig, evalFrame, end) {
  const rep = V.auditBodies({ root, figures: [fig], evalFrame, start: 0, end, fps: FPS, stage: 'exact', things: false });
  const hits = rep.violations.filter(isOppLeg);
  if (!hits.length) return null;
  const w = hits.reduce((a, b) => (b.measured > a.measured ? b : a));
  return `${(w.measured * 1000).toFixed(1)}mm ${w.partA}/${w.partB}@f${w.frame}`;
}

function checkStepPhases(fig, plan, rates = [FPS]) {
  for (const fps of rates) {
    for (const m of plan.marks) {
      if (m.kind !== 'steps') continue;
      const r = C.auditFootSteps(fig, { duration: m.to - m.from, pose: (t) => plan.sample(m.from + t).pose }, { fps });
      if (!r.ok) {
        const msg = r.violations.slice(0, 3).map((v) => `${v.code}@${v.frame}(${v.message})`).join('; ');
        return `auditFootSteps@${fps}fps: ${msg}`;
      }
    }
  }
  return null;
}

function runWorkerJob(K, job) {
  const g = new THREE.Group();
  const fig = C.createFigure(K, g, job.figSpec);
  if (job.curve) {
    const w = C.planWalk(fig, { waypoints: job.curve, startFrame: 0 });
    const hit = worstLeg(g, fig, (f) => fig.applyPose(w.pose(f)), w.endFrame);
    return { label: job.label, error: hit ? `leg overlap ${hit}` : null };
  }
  const obj = L[MAKE[job.kind]](K, g, job.built);
  const plan = C[job.plan](fig, obj, job.options);
  const end = plan.frames(FPS);
  const hit = worstLeg(g, fig, (f) => C.applyInteraction(fig, plan, f, FPS), end);
  if (hit) return { label: job.label, error: `leg overlap ${hit}` };
  const fsErr = checkStepPhases(fig, plan, job.rates || [FPS]);
  if (fsErr) return { label: job.label, error: fsErr };
  if (job.checkFull) {
    const inter = V.auditInteraction(fig, obj, plan, { apply: (f) => C.applyInteraction(fig, plan, f, FPS), contactPoint: C.contactPoint, fps: FPS });
    if (!inter.ok) return { label: job.label, error: `auditInteraction: ${inter.violations[0].code}@${inter.violations[0].frame}` };
    const env = V.auditMotionEnvelope(fig, (f) => C.applyInteraction(fig, plan, f, FPS), 0, end, { fps: FPS, tier: 'everyday' });
    if (!env.ok) return { label: job.label, error: `envelope: ${env.violations[0].code}@${env.violations[0].frame}` };
    const darts = V.auditDarts(V.recordTalk({ [fig.name]: fig }, (f) => C.applyInteraction(fig, plan, f, FPS), 0, end));
    if (!darts.ok) return { label: job.label, error: `auditDarts: ${darts.violations[0].message}` };
  }
  return { label: job.label, error: null };
}

function runSerialCore(K) {
  let checks = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

  // 1. gait_cycle.js seek-purity (forward, reverse, shuffled) and zero hot-loop allocation on reused `out`.
  {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { height: 1.56, garments: 'panels', coat: 'shirt', hands: 'articulated' });
    const w = C.planWalk(fig, { waypoints: [[0, 0], [0.6, 1.1], [1.4, 1.6], [2.1, 1.1]], startFrame: 0 });
    const fwd = Array.from({ length: w.endFrame + 1 }, (_, f) => JSON.stringify(w.pose(f)));
    const rev = new Array(w.endFrame + 1);
    for (let f = w.endFrame; f >= 0; f--) rev[f] = JSON.stringify(w.pose(f));
    const shuf = new Array(w.endFrame + 1);
    for (const f of V.shuffled(fwd.map((_, i) => i), 1729)) shuf[f] = JSON.stringify(w.pose(f));
    ok(fwd.every((v, i) => v === rev[i] && v === shuf[i]), 'planWalk tight curve is seek-pure in forward, reverse, and shuffled order');

    const s = fig.dims.scale;
    const gait = createWalkGait({
      leg: { thigh: fig.dims.thigh * s, shin: fig.dims.shin * s, hipX: fig.dims.hipX * s, stance: fig.dims.stance * s, rest: fig.dims.hipRest * s, peak: fig.dims.hipRest * s + 0.01 * s, scale: s },
      foot: { ankle: 0.075 * s, heel: 0.055 * s, ball: 0.12 * s, toeTip: 0.06 * s },
      steps: [
        { foot: 1, strike: 0.55, off: 1.55, final: false },
        { foot: 0, strike: 1.05, off: 2.05, final: false },
        { foot: 1, strike: 1.55, off: 2.55, final: false },
        { foot: 0, strike: 2.05, off: Infinity, final: true },
        { foot: 1, strike: 2.55, off: Infinity, final: true },
      ],
      start: [0.55, 0.05],
      bodyAt(t, o) { const u = Math.max(0, Math.min(1, t / 2.6)); o.x = Math.sin(u * 2.4) * 1.1; o.y = 0; o.z = u * 2.6; o.yaw = Math.atan2(2.4 * Math.cos(u * 2.4) * 1.1, 2.6); o.s = u * 3.2; return o; },
      placeAt(arcS, fIdx, o) { const u = Math.max(0, Math.min(1, arcS / 3.2)); const yaw = Math.atan2(2.4 * Math.cos(u * 2.4) * 1.1, 2.6); const side = fIdx ? 1 : -1; o.x = Math.sin(u * 2.4) * 1.1 + Math.cos(yaw) * side * fig.dims.stance * s; o.y = 0; o.z = u * 2.6 - Math.sin(yaw) * side * fig.dims.stance * s; o.yaw = yaw; return o; },
      length: 3.2, t0: 0, t1: 2.6, cycle: 1.0, clearance: 0.03 * s,
    });
    const out = { pos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, rocker: 0, planted: true, knee: null };
    let seenKnee = 0;
    let kneeRef = null;
    let allocs = 0;
    let mismatches = 0;
    for (let leg = 0; leg < 2; leg++) {
      const fSeq = [];
      const rSeq = new Array(157);
      for (let f = 0; f <= 156; f++) {
        const r = gait.footAt(leg, f / 60, out);
        if (r.knee) { seenKnee++; if (!kneeRef) kneeRef = r.knee; else if (r.knee !== kneeRef) allocs++; }
        fSeq.push(JSON.stringify([r.pos[0], r.pos[1], r.pos[2], r.yaw, r.planted, r.knee ? [...r.knee] : null]));
      }
      for (let f = 156; f >= 0; f--) {
        const r = gait.footAt(leg, f / 60, out);
        rSeq[f] = JSON.stringify([r.pos[0], r.pos[1], r.pos[2], r.yaw, r.planted, r.knee ? [...r.knee] : null]);
      }
      for (let f = 0; f <= 156; f++) if (fSeq[f] !== rSeq[f]) mismatches++;
    }
    ok(seenKnee > 0 && allocs === 0 && mismatches === 0, `gait_cycle footAt: seenKnee=${seenKnee}, allocs=${allocs}, mismatches=${mismatches}`);
  }

  // 2. Portable fingerprints for untouched non-stepping plans and straight/stair walks, on
  // figures in panels: the hands of one-piece clothes hang beside the cloth and move with its cut.
  {
    const fpPlan = (plan) => {
      const fp = createFingerprint().add(plan.seconds);
      const frames = plan.frames(FPS);
      const step = Math.max(1, Math.floor(frames / 30));
      for (let f = 0; f <= frames; f += step) {
        const p = plan.sample(f / FPS, plan.state).pose;
        fp.add(p.root.x, p.root.y, p.root.z, p.root.yaw, p.hips.dx, p.hips.dy, p.hips.dz, p.feet[0].pos, p.feet[1].pos, p.hands[0].pos, p.hands[1].pos);
      }
      return fp.result();
    };
    for (const [key, fn, kind, built, opts] of [
      ['sashOpen', 'planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'open' }],
      ['thermostat', 'planThermostatDial', 'control', { variant: 'thermostat', y: 1.35 }, { temperature: 22 }],
      ['pushButton', 'planButtonPress', 'control', { variant: 'push_button', y: 1.05 }, {}],
      ['switchPassing', 'planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, { direction: 1 }],
      ['doorPushLeave', 'planDoorPassage', 'door', { variant: 'flush_lever', hinge: 'left' }, { side: 'push', after: 'leave' }],
      ['doorPeekPush', 'planDoorPeek', 'door', { variant: 'flush_lever' }, { side: 'push' }],
      ['barnBack', 'planSlidingPassage', 'door', { variant: 'barn_slider' }, { side: 'back' }],
      ['drawer0', 'planCupboardFetch', 'drawer', {}, { part: 0 }],
    ]) {
      const g = new THREE.Group();
      const fig = C.createFigure(K, g, { height: 1.72, hands: 'articulated', garments: 'panels' });
      const obj = L[MAKE[kind]](K, g, built);
      assertFingerprint(fpPlan(C[fn](fig, obj, opts)), CLEAN_BASELINES[key], `clean baseline ${key}`);
      checks++;
    }
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { height: 1.72, hands: 'articulated', garments: 'panels' });
    const w = C.planWalk(fig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0 });
    const fpW = createFingerprint();
    for (let f = 0; f <= w.endFrame; f += 4) { const p = w.pose(f); fpW.add(p.root.x, p.root.y, p.root.z, p.root.yaw, p.hips.dx, p.hips.dy, p.hips.dz, p.feet[0].pos, p.feet[1].pos); }
    assertFingerprint(fpW.result(), CLEAN_BASELINES.straightWalk, 'clean baseline straightWalk');
    checks++;
    const sc = C.planStairClimb(fig, { base: [0, 0, 0], yaw: 0, rise: 0.17, run: 0.29, steps: 3, startFrame: 0 });
    const fpS = createFingerprint();
    for (let f = 0; f <= sc.endFrame; f += 4) { const p = sc.pose(f); fpS.add(p.root.x, p.root.y, p.root.z, p.root.yaw, p.hips.dx, p.hips.dy, p.hips.dz, p.feet[0].pos, p.feet[1].pos); }
    assertFingerprint(fpS.result(), CLEAN_BASELINES.stairClimb, 'clean baseline stairClimb');
    checks++;
  }

  // 3. Planted faults via proveAudit: leg crossing, wrong-foot weight transfer, hurried steps, slip, and hop.
  {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: 'B', hands: 'articulated', ...OUTFITS.B });
    const win = L.createWindow(K, g, { variant: 'mullioned_casement', y: 0.9 });
    const plan = C.planCasementWindow(fig, win, { action: 'open' });
    const stepMark = plan.marks.find((m) => m.kind === 'steps');
    const span = stepMark.to - stepMark.from;
    const f0 = Math.round(stepMark.from * FPS);
    const f1 = Math.round(stepMark.to * FPS);
    let mode = null;
    const legAudit = () => {
      const rep = V.auditBodies({
        root: g, figures: [fig], start: f0, end: f1, fps: FPS, stage: 'exact', things: false,
        evalFrame: (fr) => {
          C.applyInteraction(fig, plan, fr, FPS);
          if (mode === 'cross' && fr >= f0 + 25 && fr <= f0 + 50) {
            const p = C.clonePose(fig.pose);
            p.feet[0].pos[0] = p.feet[1].pos[0];
            p.feet[0].pos[2] = p.feet[1].pos[2];
            fig.applyPose(p);
          }
        },
      });
      const violations = rep.violations.filter(isOppLeg);
      return V.withChecked({ ok: violations.length === 0, violations }, { frames: rep.checked.frames }, { name: 'casementLegGate' });
    };
    const legProof = V.proveAudit(legAudit, [
      { name: 'planted crossing foot in casement step', code: 'BODY_THROUGH_SELF', plant: () => { mode = 'cross'; return () => { mode = null; }; } },
    ], { name: 'casementLegGate' });
    ok(legProof.ok, `proveAudit casement leg gate: ${JSON.stringify(legProof.violations)}`);

    let fsMode = null;
    const fsAudit = () => {
      const scale = fsMode === 'hurried' ? 0.45 : 1;
      return C.auditFootSteps(fig, { duration: span * scale }, {
        fps: FPS,
        observe: (t) => {
          const p = C.clonePose(plan.sample(stepMark.from + t / scale).pose);
          if (fsMode === 'weight') p.hips.dx = -p.hips.dx;
          else if (fsMode === 'slip' && t > 0.3 && t < 0.7) p.feet[0].pos[0] += 0.005;
          else if (fsMode === 'hop' && t > 0.3 && t < 0.5) { p.root.y += 0.05; p.feet[0].pos[1] += 0.05; p.feet[1].pos[1] += 0.05; }
          return p;
        },
      });
    };
    const fsProof = V.proveAudit(fsAudit, [
      { name: 'weight shifted onto lifted foot', code: 'WEIGHT_WRONG', plant: () => { fsMode = 'weight'; return () => { fsMode = null; }; } },
      { name: 'hurried side-step cadence', code: 'STEP_HURRIED', plant: () => { fsMode = 'hurried'; return () => { fsMode = null; }; } },
      { name: 'planted shoe slip', code: 'FOOT_SLIPS', plant: () => { fsMode = 'slip'; return () => { fsMode = null; }; } },
      { name: 'both feet hopping off ground', code: 'FEET_TOGETHER', plant: () => { fsMode = 'hop'; return () => { fsMode = null; }; } },
    ], { name: 'casementFootStepGate' });
    ok(fsProof.ok, `proveAudit casement foot-step gate: ${JSON.stringify(fsProof.violations)}`);

    // Standing turn-away control (small translation, pure in-place turn) must still honor minStep >= 0.35 s.
    const sg = new THREE.Group();
    const sfig = C.createFigure(K, sg, { name: 'SwB', hands: 'articulated', ...OUTFITS.B });
    const swObj = L.createWallControl(K, sg, { variant: 'toggle_switch', y: 1.15 });
    const swPlan = C.planSwitchFlick(sfig, swObj, { inPassing: false });
    const swErr = checkStepPhases(sfig, swPlan, [24, 30, 60]);
    ok(!swErr, `standing switch turn-away passes auditFootSteps at 24/30/60 fps (${swErr})`);
  }

  return checks;
}

function buildCurveJobs() {
  const jobs = [];
  const curves = [
    ['tightCurve 1.50 b1.3', 1.50, 1.3, [[0, 0], [0.8, 1.4], [1.9, 2.2], [3.0, 2.0]]],
    ['sharperCurve 1.56 b0.9', 1.56, 0.9, [[0, 0], [0.6, 1.1], [1.4, 1.6], [2.1, 1.1]]],
    ['S-bend 1.72', 1.72, 1.0, [[0, 0], [0.7, 0.9], [-0.4, 1.9], [0.5, 2.9]]],
    ['sharp U-turn 1.56', 1.56, 0.92, [[0, 0], [0, 1.2], [0.8, 1.5], [1.1, 0.4]]],
    ['showcase toSteps 1.72', 1.72, 1.0, [[0, 0], [0.85, 0.65], [0.35, 1.55], [-0.3, 2.2]]],
  ];
  for (const [label, height, build, curve] of curves) {
    for (const garments of ['panels', 'continuous']) {
      jobs.push({ label: `${label} ${garments}`, figSpec: { height, build, garments, coat: garments === 'panels' ? 'jacket' : 'shirt', hands: 'articulated' }, curve });
    }
  }
  return jobs;
}

function buildCoreJobs() {
  const jobs = [
    { label: 'sharperCurve 1.56 panels', figSpec: { height: 1.56, build: 0.9, garments: 'panels', coat: 'shirt', hands: 'articulated' }, curve: [[0, 0], [0.6, 1.1], [1.4, 1.6], [2.1, 1.1]] },
    { label: 'sharp U-turn 1.56 panels', figSpec: { height: 1.56, build: 0.92, garments: 'panels', coat: 'shirt', hands: 'articulated' }, curve: [[0, 0], [0, 1.2], [0.8, 1.5], [1.1, 0.4]] },
  ];
  const acts = [
    ['casement_open', 'planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { action: 'open' }],
    ['shoji_leave', 'planSlidingPassage', 'door', { variant: 'shoji_pair' }, {}],
  ];
  for (const key of ['A', 'B', 'C', 'D']) {
    for (const [an, plan, kind, built, options] of acts) {
      const checkFull = key === 'B';
      const rates = key === 'B' ? [24, 30, 60] : [60];
      jobs.push({ label: `${key} ${an}`, figSpec: { name: key, hands: 'articulated', ...OUTFITS[key] }, plan, kind, built, options, checkFull, rates });
    }
  }
  return jobs;
}

function buildFigureJobs(keys) {
  const jobs = [];
  const acts = [
    ['casement_close', 'planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { action: 'close' }],
    ['barn_leave', 'planSlidingPassage', 'door', { variant: 'barn_slider' }, {}],
    ['pull_close', 'planDoorPassage', 'door', { variant: 'flush_lever' }, { side: 'pull', after: 'close' }],
    ['revolving', 'planRevolvingPassage', 'door', { variant: 'revolving' }, {}],
  ];
  for (const key of keys) {
    for (const [an, plan, kind, built, options] of acts) {
      if (key === 'Cp' && an === 'pull_close') continue; // Broad 1.88 m build 1.12 exceeds 48 deg leaf gap.
      if (key === 'D' && an === 'revolving') continue; // Continuous revolving is covered in the 131x3 matrix.
      const checkFull = key === 'B' && an === 'pull_close';
      jobs.push({ label: `${key} ${an}`, figSpec: { name: key, hands: 'articulated', ...OUTFITS[key] }, plan, kind, built, options, checkFull, rates: [60] });
    }
  }
  return jobs;
}

function buildShoeJobs(slice = null) {
  const kinds = slice === 1 ? SHOE_KINDS.slice(0, 6) : slice === 2 ? SHOE_KINDS.slice(6) : SHOE_KINDS;
  const jobs = [];
  for (const fw of kinds) {
    const fOpts = fw ? { footwear: { kind: fw } } : {};
    const tag = fw ?? 'plain';
    jobs.push({ label: `shoe:${tag} casement`, figSpec: { height: 1.72, garments: 'panels', coat: 'jacket', hands: 'articulated', ...fOpts }, plan: 'planCasementWindow', kind: 'window', built: { variant: 'mullioned_casement', y: 0.9 }, options: { action: 'open' } });
    jobs.push({ label: `shoe:${tag} shoji`, figSpec: { height: 1.72, garments: 'panels', coat: 'jacket', hands: 'articulated', ...fOpts }, plan: 'planSlidingPassage', kind: 'door', built: { variant: 'shoji_pair' }, options: {} });
    jobs.push({ label: `shoe:${tag} sharperCurve`, figSpec: { height: 1.56, build: 0.9, garments: 'panels', coat: 'shirt', hands: 'articulated', ...fOpts }, curve: [[0, 0], [0.6, 1.1], [1.4, 1.6], [2.1, 1.1]] });
  }
  return jobs;
}

function buildMatrixJobs(partIndex, partTotal) {
  const cases = buildCases();
  const all = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    for (const gm of GARMENTS) {
      all.push({
        label: `#${i} ${c.plan} ${c.built.variant || c.kind} ${JSON.stringify(c.options)} h=${c.h} ${gm.tag}`,
        figSpec: { height: c.h, hands: c.hands, garments: gm.garments, coat: gm.coat },
        plan: c.plan, kind: c.kind, built: c.built, options: c.options,
      });
    }
  }
  return all.filter((_, idx) => idx % partTotal === partIndex - 1);
}

async function runPool(jobs) {
  if (!jobs.length) return [];
  const count = Math.max(1, Math.min(6, availableParallelism() - 2, jobs.length));
  let next = 0;
  const failures = [];
  await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { legClearance: true } });
    const send = () => { if (next < jobs.length) w.postMessage(jobs[next++]); else w.terminate().then(resolve); };
    w.on('message', (m) => {
      if (m.ready) { send(); return; }
      if (m.error) failures.push(`${m.label}: ${m.error}`);
      send();
    });
    w.on('error', reject);
  })));
  return failures;
}

if (!isMainThread && workerData?.legClearance) {
  const K = createAtelier(createTheme('night_study'));
  parentPort.on('message', (job) => {
    try { parentPort.postMessage(runWorkerJob(K, job)); }
    catch (err) { parentPort.postMessage({ label: job.label, error: err.message || String(err) }); }
  });
  parentPort.postMessage({ ready: true });
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t0 = performance.now();
  const partIdx = process.argv.indexOf('--part');
  const partArg = partIdx >= 0 ? process.argv[partIdx + 1] : null;
  let jobs = [];
  let serialChecks = 0;
  let tag = partArg || 'default';
  if (!partArg || partArg === 'core') {
    const K = createAtelier(createTheme('night_study'));
    serialChecks = runSerialCore(K);
    jobs.push(...buildCoreJobs());
  } else if (partArg === 'curves') {
    jobs.push(...buildCurveJobs());
  } else if (partArg === 'figures1') {
    jobs.push(...buildFigureJobs(['Ap', 'B']));
  } else if (partArg === 'figures2') {
    jobs.push(...buildFigureJobs(['Cp', 'D']));
  } else if (partArg === 'shoes' || partArg === 'shoes1' || partArg === 'shoes2') {
    jobs.push(...buildShoeJobs(partArg === 'shoes1' ? 1 : partArg === 'shoes2' ? 2 : null));
  } else if (/^([1-9]\d*)\/([1-9]\d*)$/.test(partArg)) {
    const [, a, b] = partArg.match(/^([1-9]\d*)\/([1-9]\d*)$/);
    const idx = Number(a);
    const total = Number(b);
    assert.ok(idx >= 1 && idx <= total, `invalid --part ${partArg}`);
    jobs.push(...buildMatrixJobs(idx, total));
  } else {
    throw new RangeError(`unknown --part "${partArg}" (expected core, curves, figures1, figures2, shoes1, shoes2, or k/N)`);
  }
  const failures = await runPool(jobs);
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  assert.equal(failures.length, 0, `${failures.length} failed:\n${failures.join('\n')}`);
  console.log(`Leg clearance (${tag}) passed (${serialChecks + jobs.length} checks in ${secs}s).`);
}
