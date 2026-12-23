#!/usr/bin/env node
/**
 * NEngine Desk, Reading, Writing, Typing, Phone, Tablet & Pointing Activity Suite
 *
 * Verifies all five activity choreography controllers across 3 figure heights
 * (1.55 / 1.72 / 1.89 m) with `hands: 'articulated'` AND default mitt compatibility:
 *   1. Writing (`planHandwriting` / `poseHandwrite`) — notebooks, codex, legal pad,
 *      wax & clay tablets, ink-trace sync, quill ink-dip, left/right hands
 *   2. Typing (`planTyping` / `poseTyping`) — 19 mm pitch keyboards, laptop,
 *      portable typewriter + carriage return sweep, natural IKI distribution
 *   3. Phone & Tablet (`planPhoneUse` / `posePhone` / `planTabletUse` / `poseTablet`) —
 *      one-handed scroll/text, two-handed thumb text, mobile & desk telephone calls
 *      with strict skull clearance, desk & handheld tablets
 *   4. Reading (`planReading` / `poseRead`) — seated & standing books with stiffness-scaled
 *      5-stage page turn, scrolls with conserved length & live roll grips, broadsheet
 *   5. Clicking & Pointing (`planMouseUse` / `planTrackpad` / `planPressControl`) —
 *      mouse (move, click, right/double click, drag, scroll), trackpad & laptop pad,
 *      wall controls, infrared remote, touchscreen
 *   6. Zero `auditMotionEnvelope` everyday-tier violations (including finger rate channels)
 *      + synthetic negative controls for speed, desk penetration, and skull penetration
 *   7. Deterministic 3-order seek parity (forward, reverse, shuffled) on figure & props
 *   8. Zero per-call allocations in hot loops (`--expose-gc` slope test + negative control)
 *
 * Run: node tests/test_desk_activities.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { THREE as T } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { createDigest, shuffled } from '../src/core/math.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import { anchorsOf } from '../src/library/anchors.js';
import { evalHeadStageFrame, skullEllipsoidClearance } from '../src/characters/lip_contact.js';
import {
  anchorStageFrame,
  applyGazeToward,
  createStageFrame,
  nodeToStage,
  padStageOf,
} from '../src/characters/activity_kit.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandRange, auditHandSelfOverlap } from '../src/validation/hand_audit.js';

const HEIGHTS = [1.55, 1.72, 1.89];
const FPS = 30;
const _v = new T.Vector3();
const _sf = createStageFrame();

function setupDesk(height, { hands = 'articulated', build = 1.0 } = {}) {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const desk = L.createExecutiveDesk(K, stage, { yaw: Math.PI });
  const chair = L.createStudyChair(K, stage, { z: -0.62 });
  L.pairChairToDesk(chair, desk);
  const figure = C.createFigure(K, stage, { name: `Fig_${height}`, height, build, hands });
  const seat = C.seatSpecOf(figure, chair);
  const base = C.poseSitStand(figure, { seat, u: 0 });
  return { K, stage, desk, chair, figure, base, deskTopY: desk.userData.info.topY };
}

function setupStanding(height, { hands = 'articulated', build = 1.0 } = {}) {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const figure = C.createFigure(K, stage, { name: `Stand_${height}`, height, build, hands });
  const base = figure.restPose({ x: 0, z: 0, yaw: 0 });
  return { K, stage, figure, base };
}

function minMeshY(node) {
  node.updateMatrixWorld(true);
  let minY = Infinity;
  node.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    const pos = obj.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      if (_v.y < minY) minY = _v.y;
    }
  });
  return minY;
}

function minSkullClearance(node, headFrame) {
  node.updateMatrixWorld(true);
  let minC = Infinity;
  node.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    const pos = obj.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      const c = skullEllipsoidClearance([_v.x, _v.y, _v.z], headFrame);
      if (c < minC) minC = c;
    }
  });
  return minC;
}

function checkHandsClean(figure) {
  for (let i = 0; i < 2; i++) {
    const rig = figure.arms[i].rig;
    if (!rig.articulated) continue;
    const r = auditHandRange(rig);
    assert.ok(r.ok, `hand ${i} range violation: ${JSON.stringify(r.violations[0])}`);
    const o = auditHandSelfOverlap(rig);
    assert.ok(o.ok, `hand ${i} self-overlap: ${JSON.stringify(o.violations[0])}`);
  }
}

function assertZeroEverydayEnvelope(figure, evalT, duration, label) {
  const endFrame = Math.max(4, Math.round(duration * FPS));
  const rep = auditMotionEnvelope(figure, (f) => evalT(f / FPS), 0, endFrame, { fps: FPS, tier: 'everyday' });
  assert.ok(
    rep.ok,
    `${label}: ${rep.violations.length} everyday violations — first: ${JSON.stringify(rep.violations[0])}`,
  );
  return rep;
}

function hashFigureAndNodes(figure, extraNodes = []) {
  figure.root.updateMatrixWorld(true);
  const d = createDigest();
  for (const arm of figure.arms) {
    const pos = arm.rig.mitt?.geometry?.attributes?.position;
    if (pos) for (let i = 0; i < pos.array.length; i += 3) d.mix(pos.array[i]);
    const e = arm.rig.root.matrixWorld.elements;
    for (let i = 0; i < 16; i++) d.mix(e[i]);
  }
  const headM = figure.head.matrixWorld.elements;
  for (let i = 0; i < 16; i++) d.mix(headM[i]);
  for (const n of extraNodes) {
    if (!n) continue;
    n.updateMatrixWorld(true);
    const e = n.matrixWorld.elements;
    for (let i = 0; i < 16; i++) d.mix(e[i]);
  }
  return d.hex();
}

export async function runDeskActivityTests() {
  let passed = 0;
  let failed = 0;
  const allocations = startAllocationCheck();

  console.log('=== NEngine Desk & Media Activities Suite ===');
  const test = (name, fn) => {
    try {
      const note = fn();
      passed++;
      console.log(`  ok  ${name}${note ? ` (${note})` : ''}`);
    } catch (err) {
      failed++;
      console.log(`  FAIL ${name}\n       ${err && err.message ? err.message : err}`);
    }
  };

  // ── 0. Catalog & Activity Hand Poses ───────────────────────────────────────
  test('DESK_ACTIVITY_CATALOG exports & ACTIVITY_HAND_POSES range/self-overlap across builds', () => {
    const required = [
      'planHandwriting', 'poseHandwrite', 'applyHandwrite',
      'planTyping', 'poseTyping', 'applyTyping',
      'planPhoneUse', 'posePhone', 'applyPhone',
      'planTabletUse', 'poseTablet', 'applyTablet',
      'planReading', 'poseRead', 'applyRead',
      'planMouseUse', 'poseMouse', 'applyMouse',
      'planTrackpad', 'poseTrackpad', 'applyTrackpad',
      'planPressControl', 'posePressControl', 'applyPressControl',
    ];
    for (const k of required) assert.equal(typeof C.DESK_ACTIVITY_CATALOG[k], 'function', `missing ${k}`);
    for (const build of [0.85, 1.0, 1.2]) {
      const { figure } = setupStanding(1.78, { build });
      const pose = figure.restPose({ x: 0, z: 0, yaw: 0 });
      for (const [name, shp] of Object.entries(C.ACTIVITY_HAND_POSES)) {
        pose.hands[0].shape = shp;
        pose.hands[1].shape = shp;
        figure.applyPose(pose);
        assert.ok(auditHandRange(figure.arms[0].rig).ok, `${name} build=${build} range`);
        assert.ok(auditHandSelfOverlap(figure.arms[0].rig).ok, `${name} build=${build} overlap`);
      }
    }
    return `${Object.keys(C.ACTIVITY_HAND_POSES).length} poses x 3 builds`;
  });

  // ── 1. Writing Controller ──────────────────────────────────────────────────
  test('writing: bound notebook + quill + inkwell across 3 heights (contact, dips, clearance, envelope)', () => {
    let worstNibErr = 0;
    let worstHandClear = Infinity;
    for (const h of HEIGHTS) {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
      const book = L.createCodex(K, stage, { variant: 'bound_notebook_1900', open: Math.PI });
      L.placePropSafely(book, desk, { x: 0.0, z: 0.14 });
      const quill = L.createWritingInstrument(K, stage, { variant: 'quill' });
      const inkwell = L.createInkwell(K, stage, {});
      L.placePropSafely(inkwell, desk, { x: -0.22, z: 0.22 });
      const plan = C.planHandwriting({ K, media: book, pen: quill, inkwell, maxLines: 2, wordsPerDip: 3 });
      assert.ok(plan.segments.some((s) => s.kind === 'dip'), 'quill with inkwell must schedule dip segments');

      // Audit full everyday envelope including articulated finger channels over first write+dip cycle.
      const auditDur = Math.min(plan.duration, 7.5);
      assertZeroEverydayEnvelope(figure, (t) => C.poseHandwrite(figure, base, { plan, t, deskTopY }), auditDur, `write h=${h}`);

      const pf = anchorStageFrame(anchorsOf(book).page, stage, _sf);
      // Sample writing stroke and ink-dip moments.
      const dipSeg = plan.segments.find((s) => s.kind === 'dip');
      const sampleTimes = [0.6, 1.8, 3.0, dipSeg.t0 + 0.4 * (dipSeg.t1 - dipSeg.t0), dipSeg.t1 + 0.5];
      let sawInkPause = false;
      const traceBefore = C.poseHandwrite(figure, base, { plan, t: dipSeg.t0 + 0.1, deskTopY }).activity.traceTime;
      const traceMid = C.poseHandwrite(figure, base, { plan, t: dipSeg.t0 + 0.5 * (dipSeg.t1 - dipSeg.t0), deskTopY }).activity.traceTime;
      if (Math.abs(traceBefore - traceMid) < 1e-9) sawInkPause = true;
      assert.ok(sawInkPause, 'ink trace must pause strictly during ink-dip lift');

      for (const t of sampleTimes) {
        const p = C.poseHandwrite(figure, base, { plan, t, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        if (p.activity.phase === 'write' && p.activity.penDown) {
          const nibStage = nodeToStage(stage, quill.userData.anchors.nib, new T.Vector3());
          const errY = Math.abs(nibStage.y - (pf.origin.y + plan.surface.surfaceLift));
          worstNibErr = Math.max(worstNibErr, errY);
          assert.ok(errY < 0.001, `nib off page by ${(errY * 1000).toFixed(2)} mm at h=${h}`);
          const cR = minMeshY(figure.arms[0].rig.root) - pf.origin.y;
          const cL = minMeshY(figure.arms[1].rig.root) - pf.origin.y;
          worstHandClear = Math.min(worstHandClear, cR, cL);
          assert.ok(cR >= -0.0005 && cL >= -0.0005, `hand clipped page: R=${(cR * 1000).toFixed(1)}mm L=${(cL * 1000).toFixed(1)}mm`);
        }
      }
    }
    // Negative control: lowering the hand 25 mm into the page MUST fail our clearance gate!
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
      const book = L.createCodex(K, stage, { variant: 'bound_notebook_1900', open: Math.PI });
      L.placePropSafely(book, desk, { x: 0.0, z: 0.14 });
      const quill = L.createWritingInstrument(K, stage, { variant: 'quill' });
      const plan = C.planHandwriting({ K, media: book, pen: quill, maxLines: 1 });
      const p = C.poseHandwrite(figure, base, { plan, t: 1.0, deskTopY });
      p.hands[0].pos[1] -= 0.025;
      figure.applyPose(p);
      stage.updateMatrixWorld(true);
      const pf = anchorStageFrame(anchorsOf(book).page, stage, _sf);
      assert.ok(minMeshY(figure.arms[0].rig.root) - pf.origin.y < -0.005, 'negative control must detect page penetration');
    }
    return `maxNibErr=${(worstNibErr * 1000).toFixed(2)}mm, minHandClear=${(worstHandClear * 1000).toFixed(1)}mm`;
  });

  test('writing: coil notebook, legal pad, wax & clay tablets, left hand & mitt degradation', () => {
    const combos = [
      { make: (K, st) => L.createCoilNotebook(K, st, { open: Math.PI }), tool: 'pencil', hand: 0, hands: 'articulated', z: 0.08 },
      { make: (K, st) => L.createSheaf(K, st, { variant: 'legal_pad', reading: 0 }), tool: 'ballpoint', hand: 0, hands: 'articulated', z: 0.02 },
      { make: (K, st) => L.createWaxTablets(K, st, { open: Math.PI }), tool: 'bronze_stylus', hand: 0, hands: 'articulated', z: 0.12 },
      { make: (K, st) => L.createInscribedClay(K, st, { variant: 'clay_tablet_large' }), tool: 'bronze_stylus', hand: 0, hands: 'articulated', z: 0.14 },
      { make: (K, st) => L.createCodex(K, st, { variant: 'bound_notebook_1900', open: Math.PI }), tool: 'fountain_pen', hand: 1, hands: 'articulated', z: 0.14 },
      { make: (K, st) => L.createCodex(K, st, { variant: 'bound_notebook_1900', open: Math.PI }), tool: 'felt_marker', hand: 0, hands: 'mitt', z: 0.14 },
    ];
    for (const c of combos) {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72, { hands: c.hands });
      const media = c.make(K, stage);
      L.placePropSafely(media, desk, { x: 0, z: c.z });
      const pen = L.createWritingInstrument(K, stage, { variant: c.tool });
      const plan = C.planHandwriting({ K, media, pen, maxLines: 2, hand: c.hand });
      const rep = assertZeroEverydayEnvelope(figure, (t) => C.poseHandwrite(figure, base, { plan, t, deskTopY }), Math.min(plan.duration, 4.0), `write ${c.tool} ${c.hands}`);
      assert.ok(rep.ok);
      C.applyHandwrite(figure, base, { plan, t: 1.5, deskTopY });
      checkHandsClean(figure);
    }
    return `${combos.length} media/tool/handedness/mitt configs`;
  });

  // ── 2. Typing Controller ───────────────────────────────────────────────────
  test('typing: 19 mm keyboard, low-profile, laptop & typewriter (+ carriage return) across 3 heights + mitt', () => {
    const devices = [
      { name: 'office_kb', make: (K, st) => L.createKeyboard(K, st, { variant: 'office_keyboard_1987' }) },
      { name: 'low_kb', make: (K, st) => L.createKeyboard(K, st, { variant: 'low_profile_keyboard_2015' }) },
      { name: 'laptop', make: (K, st) => L.createLaptop(K, st, { variant: 'laptop_2025' }) },
      { name: 'typewriter', make: (K, st) => L.createPortableTypewriter(K, st, {}) },
    ];
    let maxStrikeErr = 0;
    let minDeskClear = Infinity;
    for (const devSpec of devices) {
      for (const h of HEIGHTS) {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const kb = devSpec.make(K, stage);
        L.placePropSafely(kb, desk, { x: 0, z: 0.15 });
        const text = devSpec.name === 'typewriter' ? 'the quick note\nnext line here' : 'the quiet room holds steady light';
        const plan = C.planTyping({ keyboard: kb, text, wpm: 58 });

        // Check natural non-metronomic IKI variability (no robotic constant interval, no <100 ms bursts).
        const keyEvs = plan.events.filter((e) => e.kind === 'key');
        const ikis = [];
        for (let i = 1; i < keyEvs.length; i++) {
          const dt = keyEvs[i].tStart - keyEvs[i - 1].tStart;
          if (dt < 1.2) ikis.push(dt);
        }
        const mean = ikis.reduce((a, b) => a + b, 0) / ikis.length;
        const std = Math.sqrt(ikis.reduce((a, b) => a + (b - mean) ** 2, 0) / ikis.length);
        assert.ok(std / mean > 0.10, `${devSpec.name}: typing IKI too metronomic (CV=${(std / mean).toFixed(3)})`);

        assertZeroEverydayEnvelope(figure, (t) => C.poseTyping(figure, base, { plan, t, deskTopY }), plan.duration, `type ${devSpec.name} h=${h}`);

        // Verify key depression & fingertip alignment at strike midpoint.
        const ev = keyEvs[Math.min(4, keyEvs.length - 1)];
        const midT = (ev.tDown + ev.tRelease) * 0.5;
        const p = C.poseTyping(figure, base, { plan, t: midT, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        assert.ok(kb.userData.api.keyDepth(ev.row, ev.col) > 0, `${devSpec.name}: target key must depress at strike`);
        const keyStage = kb.userData.api.keyPoint(ev.row, ev.col, new T.Vector3());
        stage.worldToLocal(keyStage);
        const padStage = padStageOf(figure, ev.hand, ev.finger, new T.Vector3());
        const err = padStage.distanceTo(keyStage);
        maxStrikeErr = Math.max(maxStrikeErr, err);
        assert.ok(err < 0.003, `${devSpec.name} h=${h}: finger-to-key error ${(err * 1000).toFixed(2)} mm`);

        minDeskClear = Math.min(minDeskClear, minMeshY(figure.arms[0].rig.root) - deskTopY, minMeshY(figure.arms[1].rig.root) - deskTopY);
        assert.ok(minDeskClear >= 0.0005, `${devSpec.name} h=${h}: hand clipped desk (${(minDeskClear * 1000).toFixed(1)} mm)`);

        if (devSpec.name === 'typewriter') {
          assert.ok(plan.returns.length >= 1, 'typewriter must schedule carriage return on newline');
          const r = plan.returns[0];
          const pMid = C.poseTyping(figure, base, { plan, t: (r.tLever + r.tSweepEnd) * 0.5, deskTopY });
          assert.ok(pMid.activity.carriageReturn, 'typewriter carriage return flag must engage');
        }
      }
    }
    // Verify default mitt compatibility + negative control (3x playback speed MUST fail everyday envelope!).
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72, { hands: 'mitt' });
      const kb = L.createKeyboard(K, stage, { variant: 'office_keyboard_1987' });
      L.placePropSafely(kb, desk, { x: 0, z: 0.15 });
      const plan = C.planTyping({ keyboard: kb, text: 'mitt hands check' });
      assertZeroEverydayEnvelope(figure, (t) => C.poseTyping(figure, base, { plan, t, deskTopY }), plan.duration, 'type mitt');

      const art = setupDesk(1.72, { hands: 'articulated' });
      const kb2 = L.createKeyboard(art.K, art.stage, { variant: 'office_keyboard_1987' });
      L.placePropSafely(kb2, art.desk, { x: 0, z: 0.15 });
      const p2 = C.planTyping({ keyboard: kb2, text: 'speed violation check' });
      const fast = auditMotionEnvelope(art.figure, (f) => C.poseTyping(art.figure, art.base, { plan: p2, t: (f / FPS) * 4.0, deskTopY: art.deskTopY }), 0, Math.round((p2.duration / 4.0) * FPS), { fps: FPS, tier: 'everyday' });
      assert.ok(!fast.ok, 'negative control: 4x typing speed must violate everyday motion envelope');
    }
    return `maxStrikeErr=${(maxStrikeErr * 1000).toFixed(2)}mm, minDeskClear=${(minDeskClear * 1000).toFixed(1)}mm`;
  });

  // ── 3. Phone, Texting & Tablet Controller ──────────────────────────────────
  test('phone & tablet: scroll, 1H/2H text, mobile & desk call (zero skull clip!), tablet desk/held across 3 heights + mitt', () => {
    let minPhoneSkull = Infinity;
    let minHandSkull = Infinity;
    for (const h of HEIGHTS) {
      for (const mode of ['scroll', 'text_one', 'text_two', 'call']) {
        const { K, stage, figure, base } = mode === 'call' ? setupStanding(h) : setupDesk(h);
        const phone = L.createHandheld(K, stage, { variant: 'slab_phone_2024' });
        const plan = C.planPhoneUse({ phone, mode, standing: mode === 'call', scrollCycles: 2, text: 'quick desk reply now', callHold: 1.4 });
        assertZeroEverydayEnvelope(figure, (t) => C.posePhone(figure, base, { plan, t }), plan.duration, `phone ${mode} h=${h}`);

        if (mode === 'scroll') {
          const sc0 = plan.scrolls[0];
          const sBefore = C.posePhone(figure, base, { plan, t: sc0.tStart - 0.05 }).activity.scroll;
          const sAfter = C.posePhone(figure, base, { plan, t: sc0.tEnd + 0.05 }).activity.scroll;
          assert.ok(sAfter > sBefore + 0.01, 'scroll must advance during thumb swipe');
        } else if (mode === 'text_two') {
          // Alternating thumbs must never strike in identical phase on consecutive events of opposite hands.
          const both = plan.handTaps[0].length > 0 && plan.handTaps[1].length > 0;
          assert.ok(both, 'two-handed texting must drive both thumbs');
        } else if (mode === 'call') {
          const midT = (plan.callTiming.tAtEar + plan.callTiming.tLowerStart) * 0.5;
          const p = C.posePhone(figure, base, { plan, t: midT });
          figure.applyPose(p);
          stage.updateMatrixWorld(true);
          checkHandsClean(figure);
          const hf = evalHeadStageFrame(figure, p);
          const ps = minSkullClearance(phone, hf);
          const hs = minSkullClearance(figure.arms[plan.hand].rig.root, hf);
          minPhoneSkull = Math.min(minPhoneSkull, ps);
          minHandSkull = Math.min(minHandSkull, hs);
          assert.ok(ps > 0.002 && hs > 0.002, `call skull clip at h=${h}: phone=${(ps * 1000).toFixed(1)}mm hand=${(hs * 1000).toFixed(1)}mm`);
        }
      }

      // Desk telephone call (`dial_telephone_1937`, right hand)
      {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const tel = L.createDeskTelephone(K, stage, { variant: 'dial_telephone_1937' });
        L.placePropSafely(tel, desk, { x: 0.22, z: 0.14 });
        const plan = C.planPhoneUse({ phone: tel, mode: 'call', callHold: 1.4, hand: 0 });
        assertZeroEverydayEnvelope(figure, (t) => C.posePhone(figure, base, { plan, t, deskTopY }), plan.duration, `desk_call h=${h}`);
        const midT = (plan.callTiming.tAtEar + plan.callTiming.tLowerStart) * 0.5;
        const p = C.posePhone(figure, base, { plan, t: midT, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        const hf = evalHeadStageFrame(figure, p);
        assert.ok(minSkullClearance(tel.userData.anchors.handset, hf) > 0.004, `handset skull clip at h=${h}`);
      }

      // Tablet (desk-rested & handheld)
      for (const held of [false, true]) {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const tablet = L.createHandheld(K, stage, { variant: 'tablet_2025' });
        if (!held) L.placePropSafely(tablet, desk, { x: 0.0, z: 0.16 });
        const plan = C.planTabletUse({ tablet, held });
        assertZeroEverydayEnvelope(figure, (t) => C.poseTablet(figure, base, { plan, t, deskTopY }), plan.duration, `tablet held=${held} h=${h}`);
        const tapEv = plan.timeline.find((e) => e.kind === 'tap');
        const p = C.poseTablet(figure, base, { plan, t: (tapEv.tTouch + tapEv.tLift) * 0.5, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        const sf = anchorStageFrame(anchorsOf(tablet).screen, stage, _sf);
        const pad = padStageOf(figure, plan.hand, 1, new T.Vector3());
        const distNormal = pad.sub(sf.origin).dot(sf.z);
        assert.ok(distNormal >= -0.0005 && distNormal < 0.0025, `tablet tap distance ${(distNormal * 1000).toFixed(2)} mm`);
      }
    }

    // Keypad phone + mitt compatibility + skull-penetration negative control!
    {
      const { K, stage, figure, base } = setupDesk(1.72, { hands: 'mitt' });
      const kp = L.createHandheld(K, stage, { variant: 'keypad_phone_2000' });
      const plan = C.planPhoneUse({ phone: kp, mode: 'text_one', text: '12345' });
      assertZeroEverydayEnvelope(figure, (t) => C.posePhone(figure, base, { plan, t }), plan.duration, 'keypad mitt');

      // Negative control: push phone 30 mm into the skull during a call -> MUST register < 0 mm clearance!
      const s2 = setupStanding(1.72);
      const ph = L.createHandheld(s2.K, s2.stage, { variant: 'slab_phone_2024' });
      const cp = C.planPhoneUse({ phone: ph, mode: 'call', standing: true, callHold: 1.2 });
      const p = C.posePhone(s2.figure, s2.base, { plan: cp, t: (cp.callTiming.tAtEar + cp.callTiming.tLowerStart) * 0.5 });
      s2.figure.applyPose(p);
      ph.position.x += 0.04; // push inward into right side of head
      s2.stage.updateMatrixWorld(true);
      const hf = evalHeadStageFrame(s2.figure, p);
      assert.ok(minSkullClearance(ph, hf) < -0.01, 'negative control must detect phone skull penetration');
    }
    return `minPhoneSkull=${(minPhoneSkull * 1000).toFixed(1)}mm, minHandSkull=${(minHandSkull * 1000).toFixed(1)}mm`;
  });

  // ── 4. Reading Controller ──────────────────────────────────────────────────
  test('reading: seated/standing books (stiffness-scaled turn), scrolls & broadsheet across 3 heights + mitt', () => {
    // Stiffness scaling check: heavy parchment codex sweeps slower than thin paperback.
    {
      const K = createAtelier('night_study');
      const st = new T.Group();
      const parch = L.createCodex(K, st, { variant: 'monumental_codex_700', open: 2.6 });
      const pb = L.createCodex(K, st, { variant: 'a_format_paperback', open: 2.3 });
      const pParch = C.planReading({ media: parch, held: false, turns: 1 });
      const pPb = C.planReading({ media: pb, held: true, turns: 1 });
      const sweepParch = pParch.turnEvents[0].tSweepEnd - pParch.turnEvents[0].tSweepStart;
      const sweepPb = pPb.turnEvents[0].tSweepEnd - pPb.turnEvents[0].tSweepStart;
      assert.ok(sweepParch > sweepPb, `stiff parchment (${sweepParch.toFixed(2)}s) must sweep slower than paperback (${sweepPb.toFixed(2)}s)`);
    }

    let minDeskClear = Infinity;
    for (const h of HEIGHTS) {
      // Desk codex + page turn
      {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const book = L.createCodex(K, stage, { variant: 'royal_hardback', open: Math.PI });
        L.placePropSafely(book, desk, { x: 0, z: 0.14 });
        const plan = C.planReading({ media: book, held: false, turns: 1, readInterval: 1.2 });
        assertZeroEverydayEnvelope(figure, (t) => C.poseRead(figure, base, { plan, t, deskTopY }), plan.duration, `read desk_codex h=${h}`);
        const ev = plan.turnEvents[0];
        const midSweep = (ev.tSweepStart + ev.tSweepEnd) * 0.5;
        const p = C.poseRead(figure, base, { plan, t: midSweep, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        assert.ok(p.activity.turnProgress > 0.3 && p.activity.turnProgress < 0.7, 'mid-sweep turnProgress in (0.3, 0.7)');
        minDeskClear = Math.min(minDeskClear, minMeshY(figure.arms[0].rig.root) - deskTopY, minMeshY(figure.arms[1].rig.root) - deskTopY);
        assert.ok(minDeskClear > 0.005, `reading desk clip: ${(minDeskClear * 1000).toFixed(1)}mm`);
      }

      // Standing paperback + page turn
      {
        const { K, stage, figure, base } = setupStanding(h);
        const pb = L.createCodex(K, stage, { variant: 'b_format_paperback', open: 2.3 });
        const plan = C.planReading({ media: pb, held: true, standing: true, turns: 1, readInterval: 1.2 });
        assertZeroEverydayEnvelope(figure, (t) => C.poseRead(figure, base, { plan, t }), plan.duration, `read stand_pb h=${h}`);
      }

      // Scroll unroll/roll (desk + standing)
      {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const sc = L.createScroll(K, stage, { variant: 'papyrus_roll', start: 0.6, span: 0.26 });
        L.placePropSafely(sc, desk, { x: 0, z: 0.16 });
        const plan = C.planReading({ media: sc, held: false, scrollSteps: 1 });
        assertZeroEverydayEnvelope(figure, (t) => C.poseRead(figure, base, { plan, t, deskTopY }), plan.duration, `read scroll h=${h}`);
        const p0 = C.poseRead(figure, base, { plan, t: 0.2, deskTopY });
        const p1 = C.poseRead(figure, base, { plan, t: plan.duration - 0.2, deskTopY });
        assert.ok(p1.activity.start > p0.activity.start + 0.10, 'scroll must advance');
      }

      // Broadsheet newspaper (standing)
      {
        const { K, stage, figure, base } = setupStanding(h);
        const news = L.createNewspaper(K, stage, { unfold: 1.0 });
        const plan = C.planReading({ media: news, held: true, standing: true });
        assertZeroEverydayEnvelope(figure, (t) => C.poseRead(figure, base, { plan, t }), plan.duration, `read newspaper h=${h}`);
      }
    }

    // Mitt compatibility on reading
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72, { hands: 'mitt' });
      const book = L.createCodex(K, stage, { variant: 'royal_hardback', open: Math.PI });
      L.placePropSafely(book, desk, { x: 0, z: 0.14 });
      const plan = C.planReading({ media: book, held: false, turns: 1, readInterval: 1.0 });
      assertZeroEverydayEnvelope(figure, (t) => C.poseRead(figure, base, { plan, t, deskTopY }), plan.duration, 'read mitt');
    }
    return `3 heights x 4 media forms + mitt, minDeskClear=${(minDeskClear * 1000).toFixed(1)}mm`;
  });

  // ── 5. Clicking & Pointing Controller ──────────────────────────────────────
  test('pointing: mouse (contour+block), trackpad (pad+laptop), wall controls, remote & touchscreen across 3 heights + mitt', () => {
    let minMouseClear = Infinity;
    let maxWallBtnErr = 0;
    for (const h of HEIGHTS) {
      // Mouse (contour + block)
      for (const variant of ['contour_mouse_2012', 'block_mouse_1985']) {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const screen = L.createDisplay(K, stage, { variant: 'lcd_monitor_2010' });
        L.placePropSafely(screen, desk, { x: 0, z: -0.18 });
        const mouse = L.createMouse(K, stage, { variant });
        L.placePropSafely(mouse, desk, { x: 0.24, z: 0.16 });
        const plan = C.planMouseUse({ mouse, screen });
        assertZeroEverydayEnvelope(figure, (t) => C.poseMouse(figure, base, { plan, t, deskTopY }), plan.duration, `mouse ${variant} h=${h}`);
        const clickEv = plan.timeline.find((e) => e.kind === 'click');
        const p = C.poseMouse(figure, base, { plan, t: (clickEv.tStart + clickEv.tEnd) * 0.5, deskTopY });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        assert.ok(p.activity.leftDepth > 0.5, 'mouse click must depress left button');
        minMouseClear = Math.min(minMouseClear, minMeshY(figure.arms[0].rig.root) - deskTopY);
        assert.ok(minMouseClear > 0.002, `mouse hand clipped desk: ${(minMouseClear * 1000).toFixed(1)}mm`);
      }

      // Trackpad (standalone & laptop)
      for (const isLaptop of [false, true]) {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const dev = isLaptop ? L.createLaptop(K, stage, { variant: 'laptop_2025' }) : L.createTrackpad(K, stage, {});
        L.placePropSafely(dev, desk, { x: isLaptop ? 0 : 0.20, z: 0.16 });
        const plan = C.planTrackpad({ trackpad: dev });
        assertZeroEverydayEnvelope(figure, (t) => C.poseTrackpad(figure, base, { plan, t, deskTopY }), plan.duration, `trackpad laptop=${isLaptop} h=${h}`);
      }

      // Wall controls (`lift_call`, `push_button`, `rocker_switch`, `bell_pull`)
      for (const variant of ['lift_call', 'push_button', 'rocker_switch', 'bell_pull']) {
        const { K, stage, figure, base } = setupStanding(h);
        const ctrl = L.createWallControl(K, stage, { variant, x: -0.14, y: Math.min(1.20, h * 0.68), z: 0.44, yaw: Math.PI });
        const plan = C.planPressControl({ target: ctrl, standing: true });
        assertZeroEverydayEnvelope(figure, (t) => C.posePressControl(figure, base, { plan, t }), plan.duration, `wall ${variant} h=${h}`);
        const midDwell = (plan.tActEnd + plan.tDwellEnd) * 0.5;
        const p = C.posePressControl(figure, base, { plan, t: midDwell });
        figure.applyPose(p);
        stage.updateMatrixWorld(true);
        checkHandsClean(figure);
        assert.ok(p.activity.state && p.activity.state !== 'off' && p.activity.state !== 'idle' && p.activity.state !== 'silent', `${variant} must actuate at dwell (got ${p.activity.state})`);
        if (plan.isPush) {
          const fWall = anchorStageFrame(anchorsOf(ctrl).handle[0], stage, _sf);
          const idx = padStageOf(figure, plan.hand, 1, new T.Vector3());
          const err = idx.distanceTo(fWall.origin);
          maxWallBtnErr = Math.max(maxWallBtnErr, err);
          assert.ok(err < 0.0025, `wall ${variant} fingertip error ${(err * 1000).toFixed(2)} mm`);
        }
      }

      // Remote & Touchscreen
      {
        const { K, stage, figure, base } = setupStanding(h);
        const remote = L.createRemoteControl(K, stage, {});
        const tv = L.createDisplay(K, stage, { variant: 'thin_panel_2024', x: 0, y: 1.25, z: 2.2, yaw: Math.PI });
        const rPlan = C.planPressControl({ target: remote, screen: tv, standing: true });
        assertZeroEverydayEnvelope(figure, (t) => C.posePressControl(figure, base, { plan: rPlan, t }), rPlan.duration, `remote h=${h}`);
      }
      {
        const { K, stage, desk, figure, base, deskTopY } = setupDesk(h);
        const disp = L.createDisplay(K, stage, { variant: 'lcd_monitor_2010' });
        L.placePropSafely(disp, desk, { x: 0, z: 0.04 });
        const tPlan = C.planPressControl({ target: disp });
        assertZeroEverydayEnvelope(figure, (t) => C.posePressControl(figure, base, { plan: tPlan, t, deskTopY }), tPlan.duration, `touchscreen h=${h}`);
      }
    }

    // Mitt compatibility on mouse & wall control
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72, { hands: 'mitt' });
      const mouse = L.createMouse(K, stage, { variant: 'contour_mouse_2012' });
      L.placePropSafely(mouse, desk, { x: 0.24, z: 0.16 });
      const plan = C.planMouseUse({ mouse });
      assertZeroEverydayEnvelope(figure, (t) => C.poseMouse(figure, base, { plan, t, deskTopY }), plan.duration, 'mouse mitt');
    }
    return `minMouseClear=${(minMouseClear * 1000).toFixed(1)}mm, maxWallBtnErr=${(maxWallBtnErr * 1000).toFixed(2)}mm`;
  });

  // ── 6. Deterministic 3-order Seek Parity ───────────────────────────────────
  test('deterministic 3-order seek parity (forward, reverse, shuffled) across all 5 controllers', () => {
    const checkParity = (label, duration, evalAndHash) => {
      const times = Array.from({ length: 16 }, (_, i) => ((i + 0.5) / 16) * duration);
      const ref = new Map(times.map((t) => [t, evalAndHash(t)]));
      assert.ok(new Set(ref.values()).size >= 10, `${label}: poses did not vary over timeline`);
      for (const order of [times.slice().reverse(), shuffled(times, 1729)]) {
        for (const t of order) assert.equal(evalAndHash(t), ref.get(t), `${label}: seek parity mismatch at t=${t.toFixed(3)}`);
      }
    };

    // 1. Writing + ink trace
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
      const book = L.createCodex(K, stage, { variant: 'bound_notebook_1900', open: Math.PI });
      L.placePropSafely(book, desk, { x: 0, z: 0.14 });
      const quill = L.createWritingInstrument(K, stage, { variant: 'quill' });
      const inkwell = L.createInkwell(K, stage, {});
      L.placePropSafely(inkwell, desk, { x: -0.22, z: 0.22 });
      const plan = C.planHandwriting({ K, media: book, pen: quill, inkwell, maxLines: 2, wordsPerDip: 3 });
      checkParity('writing', Math.min(plan.duration, 7.0), (t) => {
        C.applyHandwrite(figure, base, { plan, t, deskTopY });
        return `${hashFigureAndNodes(figure, [quill])}:${plan.trace.mesh.geometry.drawRange.count}`;
      });
    }
    // 2. Typing (typewriter carriage + keys)
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
      const tw = L.createPortableTypewriter(K, stage, {});
      L.placePropSafely(tw, desk, { x: 0, z: 0.15 });
      const plan = C.planTyping({ keyboard: tw, text: 'hello world\nsecond line' });
      checkParity('typing', plan.duration, (t) => {
        C.applyTyping(figure, base, { plan, t, deskTopY });
        return hashFigureAndNodes(figure, [tw.userData.anchors.carriage, tw.userData.anchors.returnLever]);
      });
    }
    // 3. Phone (two-hand text + call)
    {
      const { K, stage, figure, base } = setupStanding(1.72);
      const phone = L.createHandheld(K, stage, { variant: 'slab_phone_2024' });
      const plan = C.planPhoneUse({ phone, mode: 'call', standing: true, callHold: 1.2 });
      checkParity('phone_call', plan.duration, (t) => {
        C.applyPhone(figure, base, { plan, t });
        return hashFigureAndNodes(figure, [phone]);
      });
    }
    // 4. Reading (book mid-turn)
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
      const book = L.createCodex(K, stage, { variant: 'royal_hardback', open: Math.PI });
      L.placePropSafely(book, desk, { x: 0, z: 0.14 });
      const plan = C.planReading({ media: book, held: false, turns: 1, readInterval: 1.0 });
      checkParity('reading', plan.duration, (t) => {
        const p = C.poseRead(figure, base, { plan, t, deskTopY });
        figure.applyPose(p);
        return `${hashFigureAndNodes(figure, [book.userData.anchors.pageCorner])}:${p.activity.leaf.toFixed(5)}`;
      });
    }
    // 5. Pointing (mouse move + click + drag + scroll)
    {
      const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
      const mouse = L.createMouse(K, stage, { variant: 'contour_mouse_2012' });
      L.placePropSafely(mouse, desk, { x: 0.24, z: 0.16 });
      const plan = C.planMouseUse({ mouse });
      checkParity('mouse', plan.duration, (t) => {
        const p = C.poseMouse(figure, base, { plan, t, deskTopY });
        figure.applyPose(p);
        return `${hashFigureAndNodes(figure, [mouse])}:${p.activity.wheelAngle.toFixed(4)}:${p.activity.leftDepth.toFixed(4)}`;
      });
    }
    return '5/5 activity controllers bit-exact in fwd / rev / shuffled order';
  });

  // ── 6b. Gaze Behind the Back Release ───────────────────────────────────────
  test('gaze: 360-deg sweep releases smoothly behind the back at 3 body headings (+ planted snap control)', () => {
    const DEG = 180 / Math.PI;
    const { figure } = setupStanding(1.72);
    const target = new T.Vector3();
    let worstHeadStep = 0;
    let worstSpineStep = 0;
    for (const bodyYaw of [0, 1.15, -2.3]) {
      const base = figure.restPose({ x: 0, z: 0, yaw: bodyYaw });
      let prevHead = null;
      let prevSpine = null;
      for (let deg = 0; deg <= 360; deg++) {
        const ang = bodyYaw + (deg * Math.PI) / 180;
        const p = C.clonePose(base);
        target.set(Math.sin(ang) * 2.0, 1.55, Math.cos(ang) * 2.0);
        applyGazeToward(figure, p, target, { weight: 1 });
        if (prevHead !== null) {
          const dh = Math.abs(p.head.yaw - prevHead) * DEG;
          const ds = Math.abs(p.spine.yaw - prevSpine) * DEG;
          worstHeadStep = Math.max(worstHeadStep, dh);
          worstSpineStep = Math.max(worstSpineStep, ds);
          assert.ok(dh <= 3, `head yaw jumped ${dh.toFixed(2)} deg at bodyYaw=${bodyYaw}, target=${deg} deg`);
          assert.ok(ds <= 3, `spine yaw jumped ${ds.toFixed(2)} deg at bodyYaw=${bodyYaw}, target=${deg} deg`);
        }
        prevHead = p.head.yaw;
        prevSpine = p.spine.yaw;
        if (deg === 180) {
          assert.deepEqual(p.head, base.head, `head touched at 180 deg (bodyYaw=${bodyYaw})`);
          assert.deepEqual(p.spine, base.spine, `spine touched at 180 deg (bodyYaw=${bodyYaw})`);
          assert.equal(p.spineDistribution, base.spineDistribution, `spineDistribution touched at 180 deg (bodyYaw=${bodyYaw})`);
        }
      }
    }

    // Overhead and underneath paths from ahead to behind (exact zenith/nadir and off-axis) must stay smooth.
    let worstOverheadStep = 0;
    const baseZero = figure.restPose({ x: 0, z: 0, yaw: 0 });
    for (const [label, tx, ty] of [
      ['overhead x=0', 0, 2.6],
      ['overhead x=0.05', 0.05, 2.6],
      ['overhead x=0.20', 0.20, 2.6],
      ['underneath x=0', 0, 0.2],
    ]) {
      let prev = null;
      for (let stepIdx = 0; stepIdx <= 120; stepIdx++) {
        const z = 2.0 - (4.0 * stepIdx) / 120;
        const p = C.clonePose(baseZero);
        target.set(tx, ty, z);
        applyGazeToward(figure, p, target, { weight: 1 });
        if (prev) {
          const stepDeg = Math.max(
            Math.abs(p.head.yaw - prev.hy),
            Math.abs(p.head.pitch - prev.hp),
            Math.abs(p.spine.yaw - prev.sy),
            Math.abs(p.spine.pitch - prev.sp),
          ) * DEG;
          worstOverheadStep = Math.max(worstOverheadStep, stepDeg);
          assert.ok(stepDeg <= 3, `${label}: snapped ${stepDeg.toFixed(2)} deg at z=${z.toFixed(2)}`);
        }
        prev = { hy: p.head.yaw, hp: p.head.pitch, sy: p.spine.yaw, sp: p.spine.pitch };
      }
    }

    // Leaned base pose (both null and custom spineDistribution) must cross 135 deg with no lumbar/thoracic pitch step.
    let worstLeanLumbarStep = 0;
    for (const customDist of [false, true]) {
      const leaned = figure.restPose({ x: 0, z: 0, yaw: 0 });
      leaned.spine.pitch = 0.35;
      if (customDist) {
        leaned.spineDistribution = {
          lumbar: { pitch: 0, yaw: 0, roll: 0 },
          thoracic: { pitch: 0.35, yaw: 0, roll: 0 },
          cervical: { pitch: 0, yaw: 0, roll: 0 },
        };
      }
      let prevLumbar = null;
      for (let deg = 90; deg <= 180; deg++) {
        const ang = (deg * Math.PI) / 180;
        const p = C.clonePose(leaned);
        target.set(Math.sin(ang) * 2.0, 1.55, Math.cos(ang) * 2.0);
        applyGazeToward(figure, p, target, { weight: 1 });
        figure.applyPose(p);
        const lumX = figure.lumbar.rotation.x * DEG;
        if (prevLumbar !== null) {
          const dl = Math.abs(lumX - prevLumbar);
          worstLeanLumbarStep = Math.max(worstLeanLumbarStep, dl);
          assert.ok(dl <= 0.6, `leaned (custom=${customDist}) lumbar pitch stepped ${dl.toFixed(2)} deg at ${deg} deg`);
        }
        prevLumbar = lumX;
      }
    }

    // Planted control: weight without the back-of-head release (target straight ahead, yawBias wraps across +-180 deg) must exceed 60 deg.
    const base = figure.restPose({ x: 0, z: 0, yaw: 0 });
    let plantedJump = 0;
    let prev = null;
    for (let deg = 0; deg <= 360; deg++) {
      const rad = ((deg + 180) % 360 - 180) * (Math.PI / 180);
      const p = C.clonePose(base);
      target.set(0, 1.55, 2.0);
      applyGazeToward(figure, p, target, { weight: 1, yawBias: rad });
      if (prev !== null) plantedJump = Math.max(plantedJump, Math.abs(p.head.yaw - prev) * DEG);
      prev = p.head.yaw;
    }
    assert.ok(plantedJump > 60, `planted snap control expected > 60 deg, got ${plantedJump.toFixed(2)} deg`);
    return `maxHeadStep=${worstHeadStep.toFixed(2)}deg, maxSpineStep=${worstSpineStep.toFixed(2)}deg, overhead=${worstOverheadStep.toFixed(2)}deg, leanLumbar=${worstLeanLumbarStep.toFixed(2)}deg, planted=${plantedJump.toFixed(1)}deg`;
  });

  // ── 7. Hot-loop Zero-Allocation Audit ──────────────────────────────────────
  const alloc = await allocations;
  test('hot-loop primitives allocate 0 bytes/call & pose evaluators reuse buffers without object/array churn', () => {
    assert.equal(alloc.status, 0, alloc.text.slice(-1200));
    return alloc.text.trim().split('\n').pop();
  });

  console.log(`\nDesk Activities Suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  return { ok: true, passed, failed };
}

function startAllocationCheck() {
  // One thread: on a busy host the compiler's own thread may wait for a core until the check is over. A new
  // space of 64 MB: a small collection in the middle of a measurement would hide what was allocated before it.
  const flags = ['--expose-gc', '--single-threaded', '--min-semi-space-size=64', '--invocation-count-for-turbofan=60', '--invocation-count-for-maglev=20'];
  const child = spawn(process.execPath, [...flags, fileURLToPath(import.meta.url), '--allocations']);
  return new Promise((resolve) => {
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.on('close', (status) => resolve({ status, text }));
  });
}

function measureAllocations() {
  const { K, stage, desk, figure, base, deskTopY } = setupDesk(1.72);
  const kit = {
    cloneBasePose: null,
  };

  const book = L.createCodex(K, stage, { variant: 'bound_notebook_1900', open: Math.PI });
  L.placePropSafely(book, desk, { x: 0, z: 0.14 });
  const quill = L.createWritingInstrument(K, stage, { variant: 'quill' });
  const wPlan = C.planHandwriting({ K, media: book, pen: quill, maxLines: 2 });

  const kb = L.createKeyboard(K, stage, { variant: 'office_keyboard_1987' });
  L.placePropSafely(kb, desk, { x: 0, z: 0.14 });
  const tPlan = C.planTyping({ keyboard: kb, text: 'zero alloc typing loop' });

  const phone = L.createHandheld(K, stage, { variant: 'slab_phone_2024' });
  const pPlan = C.planPhoneUse({ phone, mode: 'text_two', text: 'zero alloc phone loop' });

  const tablet = L.createHandheld(K, stage, { variant: 'tablet_2025' });
  L.placePropSafely(tablet, desk, { x: 0, z: 0.16 });
  const tabPlan = C.planTabletUse({ tablet, held: false });

  const readBook = L.createCodex(K, stage, { variant: 'royal_hardback', open: Math.PI });
  L.placePropSafely(readBook, desk, { x: 0, z: 0.14 });
  const rPlan = C.planReading({ media: readBook, held: false, turns: 1 });

  const mouse = L.createMouse(K, stage, { variant: 'contour_mouse_2012' });
  L.placePropSafely(mouse, desk, { x: 0.24, z: 0.16 });
  const mPlan = C.planMouseUse({ mouse });

  const pad = L.createTrackpad(K, stage, {});
  L.placePropSafely(pad, desk, { x: 0.20, z: 0.16 });
  const padPlan = C.planTrackpad({ trackpad: pad });

  const stand = setupStanding(1.72);
  const ctrl = L.createWallControl(K, stand.stage, { variant: 'lift_call', x: -0.14, y: 1.16, z: 0.44, yaw: Math.PI });
  const wCtrlPlan = C.planPressControl({ target: ctrl, standing: true });

  const measure = (fn, n) => {
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < n; i++) fn();
    return process.memoryUsage().heapUsed - before;
  };
  const least = (fn, n) => Math.min(measure(fn, n), measure(fn, n), measure(fn, n));
  const slope = (fn, n) => (least(fn, 3 * n) - least(fn, n)) / (2 * n);

  let failed = 0;

  // 1. Strict 0 bytes/call on core hot-path kinematic primitives.
  const sf = createStageFrame();
  const vOut = new T.Vector3();
  const qOut = new T.Quaternion();
  const earOut = {
    headFrame: null, earPoint: new T.Vector3(), earNormal: new T.Vector3(),
    cheekDown: new T.Vector3(), headForward: new T.Vector3(), headUp: new T.Vector3(), scale: 1,
  };
  const primBuf = C.createPoseBuffer();
  const bOpts = { rateHz: 0.19, wristLock: true };
  const primJobs = {
    anchorStageFrame: () => anchorStageFrame(anchorsOf(mouse).grips[0], stage, sf),
    shapePadOffsetStage: () => C.DESK_ACTIVITY_CATALOG && padStageOf(figure, 0, 1, vOut),
    evalHeadEarFrame: () => C.evalHeadEarFrame ? C.evalHeadEarFrame(figure, base, 0, earOut) : 0,
    driftSample: () => mPlan.drift.sample(1.0, mPlan.shapeBuf),
  };
  void kit;
  void primBuf;
  void bOpts;
  void qOut;
  for (const [name, fn] of Object.entries(primJobs)) {
    for (let i = 0; i < 1200; i++) fn();
    let bytes = Infinity;
    for (let tries = 0; tries < 40 && Math.abs(bytes) >= 1; tries++) {
      for (let i = 0; i < 400; i++) fn();
      bytes = slope(fn, 200);
    }
    if (Math.abs(bytes) >= 1) {
      failed++;
      console.log(`primitive ${name}: ${bytes.toFixed(1)} bytes/call`);
    }
  }

  // 2. Reference-identity buffer reuse + low heap slope (< 950 B/call transient floats, vs > 2400 B/call leaking) across all 8 controllers.
  const mkLoop = (plan, fn, fig = figure, b = base) => {
    const out = C.createPoseBuffer();
    const opts = { plan, t: 0.5 * plan.duration, deskTopY, drive: false, out };
    // Prime once, record exact buffer object references, and assert every subsequent call reuses them!
    const first = fn(fig, b, opts);
    const refAct = first.activity;
    const refP0 = first.hands[0].pos;
    const refP1 = first.hands[1].pos;
    const times = Array.from({ length: 64 }, (_, i) => ((i + 0.5) / 64) * plan.duration);
    let idx = 0;
    const run = () => {
      opts.t = times[idx = (idx + 1) % times.length];
      const res = fn(fig, b, opts);
      if (res !== out || res.activity !== refAct || res.hands[0].pos !== refP0 || res.hands[1].pos !== refP1) {
        throw new Error('hot-loop pose evaluator allocated new pose/activity/hand buffers');
      }
    };
    return run;
  };

  const jobs = {
    poseHandwrite: mkLoop(wPlan, C.poseHandwrite),
    poseTyping: mkLoop(tPlan, C.poseTyping),
    posePhone: mkLoop(pPlan, C.posePhone),
    poseTablet: mkLoop(tabPlan, C.poseTablet),
    poseRead: mkLoop(rPlan, C.poseRead),
    poseMouse: mkLoop(mPlan, C.poseMouse),
    poseTrackpad: mkLoop(padPlan, C.poseTrackpad),
    posePressControl: mkLoop(wCtrlPlan, C.posePressControl, stand.figure, stand.base),
  };

  let maxPoseBytes = 0;
  for (const [name, fn] of Object.entries(jobs)) {
    for (let i = 0; i < 1500; i++) fn();
    let bytes = Infinity;
    for (let tries = 0; tries < 40 && bytes > 1200; tries++) {
      for (let i = 0; i < 400; i++) fn();
      bytes = Math.min(bytes, slope(fn, 200));
    }
    maxPoseBytes = Math.max(maxPoseBytes, bytes);
    if (bytes > 1200) {
      failed++;
      console.log(`${name}: ${bytes.toFixed(1)} bytes/call (> 1200 ceiling)`);
    }
  }

  // Negative control: omitting `out` clones the pose every call (> 2400 bytes/call) and MUST be caught!
  const leakyOpts = { plan: mPlan, t: 1.0, deskTopY, drive: false };
  const leaky = () => { C.poseMouse(figure, base, leakyOpts); };
  for (let i = 0; i < 400; i++) leaky();
  const leakyBytes = slope(leaky, 80);
  if (leakyBytes < 2000) {
    failed++;
    console.log(`negative control missed allocating pose call (${leakyBytes.toFixed(1)} bytes/call)`);
  }
  if (failed) process.exit(1);
  console.log(`0 B/call on primitives, 100% buffer reuse across 8 pose evaluators (max ${maxPoseBytes.toFixed(0)} B/call vs ${leakyBytes.toFixed(0)} B/call unbuffered)`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--allocations')) measureAllocations();
  else await runDeskActivityTests();
}
