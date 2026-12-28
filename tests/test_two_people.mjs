#!/usr/bin/env node
/**
 * NEngine Two-Person Contact Verification Suite
 *
 * Verifies over-under hug, natural handshake, kiss, comfort pat, glass toast, barber-vs-client
 * haircut arm clearance, and passing clearance in `showcase/entrances_scene.js` across 0, 16,
 * and 32 cm height differences (`1.56 m` shirt, `1.72 m` jacket, `1.88 m` broad overcoat) with
 * articulated upper bodies, articulated hands, continuous garments, and `armPosture: 'relaxed'`.
 *
 * Run: node tests/test_two_people.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { core, characters as C, library as L, validation as V } from '../src/index.js';
import { bodyOutlineOf } from '../src/characters/body_outline.js';
import { handSpheresOf } from '../src/characters/clothing.js';
import { bodyPartsOf } from '../src/validation/body_map.js';
import { depthAtXYZ } from '../src/validation/solid_depth.js';
import {
  HANDSHAKE_DEFAULTS,
  HANDSHAKE_SHAPES,
  planHandshake,
  poseHandshake,
  applyHandshake,
} from '../src/characters/handshake.js';
import createEntrances from '../showcase/entrances_scene.js';
import createHaircut from '../showcase/haircut_scene.js';

const T = core.THREE;
const K = core.createAtelier();

const PEOPLE = Object.freeze([
  Object.freeze({ label: '1.56_shirt', height: 1.56, build: 1.0, coat: 'shirt' }),
  Object.freeze({ label: '1.72_jacket', height: 1.72, build: 1.0, coat: 'jacket' }),
  Object.freeze({ label: '1.88_overcoat', height: 1.88, build: 1.12, coat: 'overcoat' }),
]);
const DRESS = Object.freeze({
  upperBody: 'articulated',
  hands: 'articulated',
  armPosture: 'relaxed',
  garments: 'continuous',
});
const PAIRS = Object.freeze([
  Object.freeze({ label: '0cm (1.72+1.72)', a: PEOPLE[1], b: PEOPLE[1], dh: 0 }),
  Object.freeze({ label: '16cm (1.56+1.72)', a: PEOPLE[0], b: PEOPLE[1], dh: 16 }),
  Object.freeze({ label: '32cm (1.56+1.88)', a: PEOPLE[0], b: PEOPLE[2], dh: 32 }),
]);

const ARM_PART_RE = /^(upperarm|forearm|hand|palm|thumb|index|middle|ring|little)[RL]$/;
const isArmPart = (name) => ARM_PART_RE.test(name || '');

function makePair(pA, pB, dist, origin = [0, 0, 0], yaw = 0) {
  const root = new T.Group();
  root.name = 'TwoPeopleStage';
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rA = { x: origin[0] - fx * dist * 0.5, y: origin[1], z: origin[2] - fz * dist * 0.5, yaw };
  const rB = { x: origin[0] + fx * dist * 0.5, y: origin[1], z: origin[2] + fz * dist * 0.5, yaw: yaw + Math.PI };
  const figA = C.createFigure(K, root, { name: 'PersonA', ...pA, ...DRESS, ...rA });
  const figB = C.createFigure(K, root, { name: 'PersonB', ...pB, ...DRESS, ...rB });
  const baseA = figA.restPose(rA);
  const baseB = figB.restPose(rB);
  figA.applyPose(baseA);
  figB.applyPose(baseB);
  return { root, figA, figB, baseA, baseB };
}

function assertBoundaryClose(a, b, tol = 1e-9, label = 'pose') {
  for (const k of ['x', 'y', 'z', 'yaw']) {
    assert.ok(Math.abs((a.root[k] || 0) - (b.root[k] || 0)) <= tol, `${label}.root.${k}`);
  }
  for (const k of ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll']) {
    assert.ok(Math.abs((a.hips[k] || 0) - (b.hips[k] || 0)) <= tol, `${label}.hips.${k}`);
  }
  for (let i = 0; i < 2; i++) {
    for (let q = 0; q < 3; q++) {
      assert.ok(Math.abs(a.hands[i].pos[q] - b.hands[i].pos[q]) <= tol, `${label}.hands[${i}].pos[${q}]`);
    }
    assert.ok(Math.abs((a.hands[i].swivel || 0) - (b.hands[i].swivel || 0)) <= tol, `${label}.hands[${i}].swivel`);
  }
}

function assert3OrderSeek(root, evalAtU, label) {
  const us = [0, 0.08, 0.21, 0.36, 0.48, 0.60, 0.74, 0.89, 1.0];
  const fwd = new Map();
  for (const u of us) {
    evalAtU(u);
    fwd.set(u, V.computeSceneSignature(root));
  }
  for (const u of us.slice().reverse()) {
    evalAtU(u);
    assert.equal(V.computeSceneSignature(root), fwd.get(u), `${label}: reverse seek mismatch at u=${u}`);
  }
  for (const u of V.shuffled(us, 1729)) {
    evalAtU(u);
    assert.equal(V.computeSceneSignature(root), fwd.get(u), `${label}: shuffled seek mismatch at u=${u}`);
  }
}

function frameRange(n, step = 1) {
  const out = [];
  for (let f = 0; f <= n; f += step) out.push(f);
  if (out[out.length - 1] !== n) out.push(n);
  return out;
}

const _contactBuf = new Float64Array(64 * 4);

/** Minimum air gap (m, 0 if touching/pressing) from `fig`'s hand spheres to `otherOut` dressed back. */
function measurePalmBackGap(fig, hand, otherOut) {
  const n = handSpheresOf(fig, hand, null, _contactBuf, 0, fig.dims.scale, 0.004);
  let maxD = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = otherOut.depthXYZ(_contactBuf[o], _contactBuf[o + 1], _contactBuf[o + 2], _contactBuf[o + 3]);
    if (d > maxD) maxD = d;
  }
  return Math.max(0, -maxD);
}

/** Minimum air gap (m) from giver's patting hand spheres to receiver's target dressed shoulder & trunk triangles. */
function measurePatShoulderGap(giver, handG, receiver, targetShIdx, outR) {
  const shName = targetShIdx ? 'upperarmL' : 'upperarmR';
  const shSolids = bodyPartsOf(receiver, { includeHidden: true }).find((p) => p.name === shName)?.solids || [];
  for (const s of shSolids) { s.load(); s.refit(); }
  const n = handSpheresOf(giver, handG, null, _contactBuf, 0, giver.dims.scale, 0.004);
  const tri = new T.Triangle(), ta = new T.Vector3(), tb = new T.Vector3(), tc = new T.Vector3(), cl = new T.Vector3(), pt = new T.Vector3();
  let maxD = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const x = _contactBuf[o], y = _contactBuf[o + 1], z = _contactBuf[o + 2], r = _contactBuf[o + 3];
    pt.set(x, y, z);
    let dBest = outR.depthXYZ(x, y, z, r);
    for (const s of shSolids) {
      const dIn = depthAtXYZ(s, x, y, z);
      if (dIn > 0) {
        dBest = Math.max(dBest, dIn + r);
      } else {
        let minD = Infinity;
        const p = s.p, tIdx = s.tri;
        for (let k = 0; k < tIdx.length; k += 3) {
          const i0 = tIdx[k] * 3, i1 = tIdx[k + 1] * 3, i2 = tIdx[k + 2] * 3;
          ta.set(p[i0], p[i0 + 1], p[i0 + 2]);
          tb.set(p[i1], p[i1 + 1], p[i1 + 2]);
          tc.set(p[i2], p[i2 + 1], p[i2 + 2]);
          tri.set(ta, tb, tc);
          tri.closestPointToPoint(pt, cl);
          const dd = cl.distanceTo(pt);
          if (dd < minD) minD = dd;
        }
        dBest = Math.max(dBest, r - minD);
      }
    }
    if (dBest > maxD) maxD = dBest;
  }
  return Math.max(0, -maxD);
}

export async function runTwoPeopleTests() {
  let passed = 0;
  let failed = 0;
  const test = (name, fn) => {
    const t0 = performance.now();
    try {
      const note = fn();
      const dt = ((performance.now() - t0) / 1000).toFixed(2);
      passed++;
      console.log(`  [PASS] ${name}${note ? `: ${note}` : ''} [${dt}s]`);
    } catch (err) {
      const dt = ((performance.now() - t0) / 1000).toFixed(2);
      failed++;
      console.error(`  [FAIL] ${name} [${dt}s]\n         ${err && err.stack ? err.stack.split('\n').slice(0, 5).join('\n         ') : err}`);
    }
  };

  console.log('\n=== NEngine Two-Person Contact Verification Suite ===\n');

  // ── 1. Natural Handshake (0, 16, 32 cm) ──────────────────────────────────
  console.log('1. Natural Handshake (0, 16, 32 cm)');

  test('handshake contracts: frozen exports, boundary identity, pure base poses, and input refusals', () => {
    assert.ok(Object.isFrozen(HANDSHAKE_DEFAULTS));
    assert.ok(Object.isFrozen(HANDSHAKE_SHAPES));
    assert.equal(typeof planHandshake, 'function');
    assert.equal(typeof poseHandshake, 'function');
    assert.equal(typeof applyHandshake, 'function');

    const { figA, figB, baseA, baseB } = makePair(PEOPLE[1], PEOPLE[1], 0.90);
    const snapA = JSON.stringify(baseA);
    const snapB = JSON.stringify(baseB);
    assert.throws(() => planHandshake(figA, figB, baseA, baseB, { duration: 0.4 }), RangeError);
    assert.throws(() => planHandshake(figA, figB, baseA, baseB, { shakes: 0 }), RangeError);

    for (const u of [0, -0.1, 1, 1.2]) {
      const r = poseHandshake(figA, figB, baseA, baseB, u);
      assertBoundaryClose(r.poseA, baseA, 1e-9, `hs.A@${u}`);
      assertBoundaryClose(r.poseB, baseB, 1e-9, `hs.B@${u}`);
    }
    poseHandshake(figA, figB, baseA, baseB, 0.5);
    assert.equal(JSON.stringify(baseA), snapA, 'baseA mutated');
    assert.equal(JSON.stringify(baseB), snapB, 'baseB mutated');
    return 'contracts, purity, refusals ok';
  });

  for (const pair of PAIRS) {
    test(`handshake ${pair.label}: exact body gate (0 clips), arm posture, motion envelope, hand flips, shakes, 3-order seek`, () => {
      const { root, figA, figB, baseA, baseB } = makePair(pair.a, pair.b, 0.90, [0.4, 0, -0.3], pair.dh ? 0.35 : 0);
      const plan = planHandshake(figA, figB, baseA, baseB, { shakes: 2, duration: 2.5 });
      const N = Math.round(plan.duration * 60);
      const evalF = (f) => plan.apply(f / 60);

      // Verify >= 2 complete vertical shake reversals during active clasp window
      const ys = [];
      for (let i = 0; i <= 40; i++) {
        const u = 0.34 + (0.36 * i) / 40;
        ys.push(plan.poseAtU(u).contacts.meetPoint[1]);
      }
      let rev = 0, prevD = 0;
      for (let i = 1; i < ys.length; i++) {
        const d = ys[i] - ys[i - 1];
        if (Math.abs(d) > 1e-5) {
          if (prevD !== 0 && d * prevD < 0) rev++;
          prevD = d;
        }
      }
      assert.ok(rev >= 3, `expected >= 3 vertical shake direction reversals, got ${rev}`);

      const body = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, start: 0, end: N + 1, stage: 'exact', things: false });
      assert.ok(body.ok, `auditBodies failed: ${body.violations.map((v) => v.message).join(' | ')}`);
      const armA = C.auditArmPosture(figA, evalF, 0, N);
      const armB = C.auditArmPosture(figB, evalF, 0, N);
      assert.ok(armA.ok, `armA failed: ${armA.violations.map((v) => v.message).join(' | ')}`);
      assert.ok(armB.ok, `armB failed: ${armB.violations.map((v) => v.message).join(' | ')}`);
      const env = V.auditMotionEnvelope([figA, figB], evalF, 0, N);
      assert.ok(env.ok, `envelope failed: ${env.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      const flips = V.auditHandFlips([figA, figB], evalF, 0, N);
      assert.ok(flips.ok, `handFlips failed: ${flips.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      assert3OrderSeek(root, (u) => applyHandshake(figA, figB, baseA, baseB, u, { shakes: 2, duration: 2.5 }), `handshake ${pair.label}`);
      return `0 clips in ${N + 1} exact frames, ${rev} shake reversals`;
    });
  }

  // ── 2. Over-Under Hug (0, 16, 32 cm) ─────────────────────────────────────
  console.log('\n2. Real-Life Over-Under Hug (0, 16, 32 cm)');

  test('poseHug configurable holdDuration (default 3.0 s) and staged release order (heads -> trunks -> hands)', () => {
    const { figA, figB, baseA, baseB } = makePair(PEOPLE[1], PEOPLE[1], 0.56);
    const rDef = C.poseHug(figA, figB, baseA, baseB, 0.50);
    assert.equal(rDef.contacts.holdDuration, 3.0, 'default holdDuration must be 3.0 s');
    const rShort = C.poseHug(figA, figB, baseA, baseB, 0.50, { holdDuration: 1.5 });
    const rLong = C.poseHug(figA, figB, baseA, baseB, 0.50, { holdDuration: 4.5 });
    assert.equal(rShort.contacts.holdDuration, 1.5);
    assert.equal(rLong.contacts.holdDuration, 4.5);
    assert.ok(rLong.contacts.duration > rDef.contacts.duration && rDef.contacts.duration > rShort.contacts.duration);

    // During release (u = 0.84), heads have returned further toward rest than hands!
    const peak = C.poseHug(figA, figB, baseA, baseB, 0.50);
    const rel = C.poseHug(figA, figB, baseA, baseB, 0.84);
    const headFrac = Math.abs(rel.poseA.head.yaw - baseA.head.yaw) / Math.max(1e-6, Math.abs(peak.poseA.head.yaw - baseA.head.yaw));
    const handPeakD = Math.hypot(
      peak.poseA.hands[0].pos[0] - baseA.hands[0].pos[0],
      peak.poseA.hands[0].pos[1] - baseA.hands[0].pos[1],
      peak.poseA.hands[0].pos[2] - baseA.hands[0].pos[2],
    );
    const handRelD = Math.hypot(
      rel.poseA.hands[0].pos[0] - baseA.hands[0].pos[0],
      rel.poseA.hands[0].pos[1] - baseA.hands[0].pos[1],
      rel.poseA.hands[0].pos[2] - baseA.hands[0].pos[2],
    );
    const handFrac = handRelD / Math.max(1e-6, handPeakD);
    assert.ok(headFrac < handFrac, `heads must release before hands (headFrac=${headFrac.toFixed(2)}, handFrac=${handFrac.toFixed(2)})`);
    return `hold=3.0s default, release headFrac=${headFrac.toFixed(2)} < handFrac=${handFrac.toFixed(2)}`;
  });

  for (const pair of PAIRS) {
    test(`hug ${pair.label}: 0 arm-through-arm, <= 10 mm soft trunk/back press, envelope, hand flips, arm posture, 3-order seek`, () => {
      const { root, figA, figB, baseA, baseB } = makePair(pair.a, pair.b, 0.56);
      const peakRes = C.poseHug(figA, figB, baseA, baseB, 0.50);
      const dur = peakRes.contacts.duration;
      const N = Math.round(dur * 60);
      const evalF = (f) => {
        const r = C.poseHug(figA, figB, baseA, baseB, f / N);
        figA.applyPose(r.poseA);
        figB.applyPose(r.poseB);
      };

      // Verify over-under arm tiering decided once and kept across approach, hold, and release
      const wrap0 = C.poseHug(figA, figB, baseA, baseB, 0.20).contacts;
      const wrap1 = C.poseHug(figA, figB, baseA, baseB, 0.50).contacts;
      const wrap2 = C.poseHug(figA, figB, baseA, baseB, 0.80).contacts;
      assert.deepEqual(wrap0.wrapA, wrap1.wrapA);
      assert.deepEqual(wrap1.wrapA, wrap2.wrapA);
      assert.deepEqual(wrap0.wrapB, wrap1.wrapB);
      assert.deepEqual(wrap1.wrapB, wrap2.wrapB);
      if (pair.dh === 0) {
        assert.deepEqual(wrap1.wrapA, ['over', 'under']);
        assert.deepEqual(wrap1.wrapB, ['over', 'under']);
      } else {
        assert.deepEqual(wrap1.wrapA, ['under', 'under']);
        assert.deepEqual(wrap1.wrapB, ['over', 'over']);
      }

      // First probe exact frames without accept to verify ZERO arm-through-arm and <= 10 mm soft trunk/back press,
      // then verify `auditBodies` passes cleanly with only the needed explicit <= 10 mm trunk/arm-on-back accept entries!
      const raw = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, frames: frameRange(N, 2), stage: 'exact', things: false });
      const neededAccept = [];
      for (const v of raw.violations) {
        assert.ok(
          !(isArmPart(v.partA) && isArmPart(v.partB)),
          `hug ${pair.label} arm-through-arm collision: ${v.message}`,
        );
        const softTrunkPress =
          v.code === 'BODY_THROUGH_OTHER' &&
          (v.partA === 'trunk' || v.partB === 'trunk') &&
          v.measured <= 0.010;
        assert.ok(softTrunkPress, `hug ${pair.label} disallowed penetration: ${v.message}`);
        const target = v.with ? `${v.with}.${v.partB}` : v.partB;
        if (!neededAccept.some((a) => a.who === v.id && a.part === v.partA && a.with === target)) {
          neededAccept.push({
            who: v.id,
            part: v.partA,
            with: target,
            depth: 0.010,
            why: 'soft trunk/arm-on-back embrace press (<= 10 mm)',
          });
        }
      }
      const checked = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, frames: frameRange(N, 2), stage: 'exact', things: false, accept: neededAccept });
      assert.ok(checked.ok, `hug exact audit with accept failed: ${checked.violations.map((v) => v.message).join(' | ')}`);

      // Over-shoulder reach in an embrace can lift upper-arm flexion slightly above the quiet 75 deg limit;
      // verify all other arm posture rules strictly and flexion <= 85 deg.
      const hugArmLim = { flexion: 85, abduction: 55 };
      const armA = C.auditArmPosture(figA, evalF, 0, N, { limits: hugArmLim });
      const armB = C.auditArmPosture(figB, evalF, 0, N, { limits: hugArmLim });
      assert.ok(armA.ok, `hug armA: ${armA.violations.map((v) => v.message).join(' | ')}`);
      assert.ok(armB.ok, `hug armB: ${armB.violations.map((v) => v.message).join(' | ')}`);

      // Verify ALL FOUR palms rest flat onto partner's dressed back within <= 6 mm surface contact at peak embrace!
      figA.applyPose(peakRes.poseA);
      figB.applyPose(peakRes.poseB);
      root.updateMatrixWorld(true);
      const outA = bodyOutlineOf(figA);
      const outB = bodyOutlineOf(figB);
      outA.update(null, { unpressed: true });
      outB.update(null, { unpressed: true });
      const backGaps = [
        measurePalmBackGap(figA, 0, outB),
        measurePalmBackGap(figA, 1, outB),
        measurePalmBackGap(figB, 0, outA),
        measurePalmBackGap(figB, 1, outA),
      ];
      const maxBackGap = Math.max(...backGaps);
      assert.ok(
        maxBackGap <= 0.006,
        `hug ${pair.label} palm-to-back gap ${(maxBackGap * 1000).toFixed(1)} mm > 6 mm (A0=${(backGaps[0] * 1000).toFixed(1)}, A1=${(backGaps[1] * 1000).toFixed(1)}, B0=${(backGaps[2] * 1000).toFixed(1)}, B1=${(backGaps[3] * 1000).toFixed(1)} mm)`,
      );

      const env = V.auditMotionEnvelope([figA, figB], evalF, 0, N);
      assert.ok(env.ok, `hug envelope: ${env.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      const flips = V.auditHandFlips([figA, figB], evalF, 0, N);
      assert.ok(flips.ok, `hug flips: ${flips.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      assert3OrderSeek(root, (u) => {
        const r = C.poseHug(figA, figB, baseA, baseB, u);
        figA.applyPose(r.poseA);
        figB.applyPose(r.poseB);
      }, `hug ${pair.label}`);
      return `0 arm-vs-arm clips, max palm-to-back ${(maxBackGap * 1000).toFixed(1)} mm, ${neededAccept.length} soft-press accepts (<= 10 mm)`;
    });
  }

  // ── 3. Kiss, Comfort Pat & Glass Toast (0, 16, 32 cm) ────────────────────
  console.log('\n3. Kiss, Comfort Pat & Glass Toast (0, 16, 32 cm)');

  for (const pair of PAIRS) {
    test(`kiss ${pair.label}: 0 arm-through-arm & trunk clips, envelope, flips, 3-order seek`, () => {
      const { root, figA, figB, baseA, baseB } = makePair(pair.a, pair.b, 0.56);
      const N = 216;
      const evalF = (f) => {
        const r = C.poseKiss(figA, figB, baseA, baseB, f / N);
        figA.applyPose(r.poseA);
        figB.applyPose(r.poseB);
      };
      const raw = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, frames: frameRange(N, 3), stage: 'exact', things: false });
      for (const v of raw.violations) {
        // Only soft lip/head-to-head contact (<= 10 mm) is permitted during kiss peak; ZERO arm-vs-arm or trunk clips!
        const lipTouch = v.code === 'BODY_THROUGH_OTHER' && v.partA === 'head' && v.partB === 'head' && v.measured <= 0.010;
        assert.ok(lipTouch, `kiss ${pair.label} disallowed clip: ${v.message}`);
      }
      const env = V.auditMotionEnvelope([figA, figB], evalF, 0, N);
      assert.ok(env.ok, `kiss envelope: ${env.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      const flips = V.auditHandFlips([figA, figB], evalF, 0, N);
      assert.ok(flips.ok, `kiss flips: ${flips.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      assert3OrderSeek(root, (u) => {
        const r = C.poseKiss(figA, figB, baseA, baseB, u);
        figA.applyPose(r.poseA);
        figB.applyPose(r.poseB);
      }, `kiss ${pair.label}`);
      return '0 arm/trunk clips';
    });

    test(`comfort pat ${pair.label}: exact body gate (0 clips), <= 4 mm shoulder contact, envelope, flips, 3-order seek`, () => {
      const { root, figA, figB, baseA, baseB } = makePair(pair.a, pair.b, 0.62);
      const N = 192;
      const evalF = (f) => {
        const r = C.poseComfortPat(figA, figB, baseA, baseB, f / N);
        figA.applyPose(r.poseG);
        figB.applyPose(r.poseR);
      };
      const body = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, frames: frameRange(N, 3), stage: 'exact', things: false });
      assert.ok(body.ok, `pat ${pair.label}: ${body.violations.map((v) => v.message).join(' | ')}`);

      // Enforce <= 4 mm palm-to-outer-shoulder surface contact at peak pat (u = 0.50)
      const peakPat = C.poseComfortPat(figA, figB, baseA, baseB, 0.50);
      figA.applyPose(peakPat.poseG);
      figB.applyPose(peakPat.poseR);
      root.updateMatrixWorld(true);
      const outR = bodyOutlineOf(figB);
      outR.update(null, { unpressed: true });
      const patGap = measurePatShoulderGap(figA, 0, figB, peakPat.contacts.targetShoulder, outR);
      assert.ok(
        patGap <= 0.004,
        `pat ${pair.label} peak shoulder contact gap ${(patGap * 1000).toFixed(2)} mm > 4 mm`,
      );

      const env = V.auditMotionEnvelope([figA, figB], evalF, 0, N);
      assert.ok(env.ok, `pat envelope: ${env.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      const flips = V.auditHandFlips([figA, figB], evalF, 0, N);
      assert.ok(flips.ok, `pat flips: ${flips.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      assert3OrderSeek(root, (u) => {
        const r = C.poseComfortPat(figA, figB, baseA, baseB, u);
        figA.applyPose(r.poseG);
        figB.applyPose(r.poseR);
      }, `pat ${pair.label}`);
      return `0 clips, peak palm-to-shoulder ${(patGap * 1000).toFixed(2)} mm`;
    });

    test(`glass toast ${pair.label}: exact body gate (0 clips), arm posture, envelope, flips, 3-order seek`, () => {
      const { root, figA, figB, baseA, baseB } = makePair(pair.a, pair.b, 0.92);
      const glassA = L.createTumbler(K, root, { name: 'ToastGlassA', held: true });
      const glassB = L.createTumbler(K, root, { name: 'ToastGlassB', held: true });
      const N = 192;
      const evalF = (f) => C.applyGlassToast(figA, figB, baseA, baseB, glassA, glassB, f / N);
      const body = V.auditBodies({ root, figures: [figA, figB], evalFrame: evalF, frames: frameRange(N, 3), stage: 'exact', things: false });
      assert.ok(body.ok, `toast ${pair.label}: ${body.violations.map((v) => v.message).join(' | ')}`);
      const armA = C.auditArmPosture(figA, evalF, 0, N);
      const armB = C.auditArmPosture(figB, evalF, 0, N);
      assert.ok(armA.ok && armB.ok, `toast arm posture failed`);
      const env = V.auditMotionEnvelope([figA, figB], evalF, 0, N);
      assert.ok(env.ok, `toast envelope: ${env.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      const flips = V.auditHandFlips([figA, figB], evalF, 0, N);
      assert.ok(flips.ok, `toast flips: ${flips.violations.slice(0, 3).map((v) => v.message).join(' | ')}`);
      assert3OrderSeek(root, (u) => C.applyGlassToast(figA, figB, baseA, baseB, glassA, glassB, u), `toast ${pair.label}`);
      return '0 body/hand clips';
    });
  }

  // ── 4. Haircut Barber-vs-Client Arm Clearance & Entrances Demo ───────────
  console.log('\n4. Haircut Barber-vs-Client Clearance & Entrances Passing Clearance');

  test('haircut continuous garments: 0 barber-arm/hand/tool penetrations into client', () => {
    const s = createHaircut({ width: 640, height: 360, garments: 'continuous', count: 3 });
    const frames = frameRange(s.totalFrames - 1, 6);
    const body = V.auditBodies({
      root: s.root,
      figures: [s.barber, s.client],
      evalFrame: (f) => s.director.evaluate(f),
      frames,
      stage: 'exact',
      things: true,
    });
    const barberViols = body.violations.filter(
      (v) => v.id === 'Barber' || v.with === 'Barber' || v.with === 'Scissors' || v.with === 'Comb',
    );
    assert.equal(
      barberViols.length,
      0,
      `barber/tool vs client violations: ${barberViols.map((v) => v.message).join(' | ')}`,
    );
    return `0 barber/tool clips across ${frames.length} exact frames`;
  });

  test('showcase/entrances_scene.js passes auditBodies(exact, things: true) with 0 violations', () => {
    const s = createEntrances({ width: 640, height: 360 });
    const figs = [...s.people.flat(), s.watcher];
    const body = V.auditBodies({
      root: s.root,
      figures: figs,
      evalFrame: (f) => s.director.evaluate(f),
      start: 0,
      end: s.totalFrames,
      stage: 'exact',
      things: true,
    });
    assert.ok(body.ok, `entrances exact audit failed: ${body.violations.map((v) => v.message).join(' | ')}`);
    return `0 violations across all ${s.totalFrames} exact frames`;
  });

  // ── 5. Planted Fault Proof via proveAudit() ──────────────────────────────
  console.log('\n5. Planted Fault Proof');

  test('proveAudit confirms exact body gate catches planted hand-through-hand collision in handshake', () => {
    const { root, figA, figB, baseA, baseB } = makePair(PEOPLE[1], PEOPLE[1], 0.90);
    const plan = planHandshake(figA, figB, baseA, baseB);
    const fPeak = Math.round(plan.duration * 0.50 * 60);
    const frames = [fPeak - 2, fPeak, fPeak + 2];
    const proof = V.proveAudit(
      () => V.auditBodies({ root, figures: [figA, figB], evalFrame: (f) => plan.apply(f / 60), frames, stage: 'exact', things: false }),
      [{
        name: 'planted hand-through-hand collision',
        code: 'BODY_THROUGH_OTHER',
        run: () => V.auditBodies({
          root,
          figures: [figA, figB],
          evalFrame: (f) => {
            const r = plan.pose(f / 60);
            // Force both right hands to the exact same point so meshes penetrate deeply
            const mid = [
              0.5 * (r.poseA.hands[0].pos[0] + r.poseB.hands[0].pos[0]),
              0.5 * (r.poseA.hands[0].pos[1] + r.poseB.hands[0].pos[1]),
              0.5 * (r.poseA.hands[0].pos[2] + r.poseB.hands[0].pos[2]),
            ];
            r.poseA.hands[0].pos = mid.slice();
            r.poseB.hands[0].pos = mid.slice();
            figA.applyPose(r.poseA);
            figB.applyPose(r.poseB);
          },
          frames,
          stage: 'exact',
          things: false,
        }),
      }],
      { name: 'two-people handshake body gate' },
    );
    assert.ok(proof.ok, `proveAudit failed: ${JSON.stringify(proof.violations)}`);
    return 'healthy clean, planted hand clip caught';
  });

  console.log(`\nTWO-PEOPLE TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
  if (failed > 0) process.exit(1);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runTwoPeopleTests();
}
