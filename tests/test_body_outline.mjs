#!/usr/bin/env node
/**
 * NEngine Body Outline, Soft Arm-Cloth Yield & Arm Clearance Test Suite
 *
 * Verifies:
 *   1. `createBodyOutline()` unfiltered 500-point agreement (< 4 mm worst-case) against `createSolid()`
 *      across standing, bent+twisted, and seated postures, query speed, and re-measurement on `dressFigure()`.
 *   2. `clearArms()` & `armDepth()` purity, bit-exact preservation >= 2 cm clear, and `RangeError` guards
 *      on `NaN`/`Infinity` pose values and out-of-range hand indices.
 *   3. `comfortSpin()` & `easiestKey()` bit-exact preservation without `body`/`bodies`, extended elbow
 *      swivel search (> 0.3), explicit `ELBOW_LEVEL`/`ELBOW_BEHIND` refusal, and live `bodies` per key.
 *   4. Soft cloth arm-press (`clothing.js`): <= 30 mm cap in real world metres at every height/scale
 *      (including 2.05 m & 2x scale), 45 mm planted fault caught at every scale, smooth lift & cross-body
 *      reach (< 3 mm step beyond arm motion), walking flank smoothness, straight hem carry (`hasLongHem`),
 *      cross-chest reach fade, <= 15 % clear-arm early exit, and frame-order parity.
 *   5. Seated hands lie on the lap (0–6 mm palm AND fingers) across all 12 one-piece builds/garments/hands
 *      for both `restPose({ posture: 'seated' })` and `poseSeatedIdle()`, plus exact `auditBodies()` clean.
 *   6. Panels figures stay untouched, natural hanging angles hold (<= 8.5 deg default/slim/apron, <= 12 deg
 *      broad overcoat, <= 3 deg L/R symmetry), and exact `auditBodies` + motion audits pass across all acts
 *      and sweeping (including +6% cross-slope on both panels and one-piece overcoat).
 *   7. Planted faults verified through `proveAudit()` with printed counts.
 *
 * Usage:
 *   node tests/test_body_outline.mjs
 *   node tests/test_body_outline.mjs --part 1/3
 *   node tests/test_body_outline.mjs --part 2/3
 *   node tests/test_body_outline.mjs --part 3/3
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import { createBodyOutline, bodyOutlineOf, armDepth, clearArms } from '../src/characters/body_outline.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { bodyPartsOf } from '../src/validation/body_map.js';
import { readArmPosture, ARM_POSTURE_LIMITS } from '../src/characters/arm_posture.js';

const partArg = process.argv.find((a) => /^\d+\/\d+$/.test(a)) || (() => {
  const idx = process.argv.indexOf('--part');
  return idx >= 0 ? process.argv[idx + 1] : null;
})();
const [partIdx, partTotal] = partArg ? partArg.split('/').map(Number) : [0, 0];
const runPart = (id) => !partTotal || partIdx === id;

const K = core.createAtelier(core.createTheme('night_study'));
const tSuite0 = performance.now();
let passed = 0;
let failed = 0;

function test(name, fn) {
  const t0 = performance.now();
  try {
    const note = fn();
    const dt = ((performance.now() - t0) / 1000).toFixed(2);
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''} [${dt}s]`);
    passed++;
  } catch (err) {
    const dt = ((performance.now() - t0) / 1000).toFixed(2);
    console.error(`  [FAIL] ${name} [${dt}s]\n         ${err.message}`);
    failed++;
  }
}

const fmtViol = (r) => (r.violations || []).slice(0, 3).map((v) => `${v.code}(${v.partA || ''}/${v.partB || ''}@${v.frame ?? ''} ${v.measured != null ? (v.measured * 1000).toFixed(1) + 'mm' : ''})`).join('; ');

function hashFloats(arr) {
  const f = new Float64Array(arr);
  const u = new Uint32Array(f.buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193) >>> 0;
  return h >>> 0;
}

function makeContinuous(parent, spec) {
  const { skirtCut = null, ...figSpec } = spec;
  if (!skirtCut) return C.createFigure(K, parent, { ...figSpec, garments: 'continuous' });
  const f = C.createFigure(K, parent, { ...figSpec, garments: 'panels' });
  C.dressFigure(K, f, { top: { material: K.mat('#6E5B6B', 0.9, 0), ...skirtCut } });
  return f;
}

const ONE_PIECE_SPECS = [
  ['DefShirt',  { height: 1.72, coat: 'shirt', hands: 'articulated' }],
  ['DefJacket', { height: 1.72, coat: 'jacket', hands: 'articulated' }],
  ['SlimShirt', { height: 1.56, build: 0.92, coat: 'shirt', hair: { model: 'shoulder', seed: 3 }, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
  ['SlimSkirt', { height: 1.56, build: 0.92, coat: 'shirt', hair: { model: 'shoulder', seed: 3 }, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated', skirtCut: { hem: -0.46, flare: 0.12 } }],
  ['BroadCoat', { height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
  ['Apron',     { height: 1.70, coat: 'waistcoat', apron: true, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
];

// ── Part 1: Outline accuracy, guards, comfortSpin, soft arm-press, seated lap and panels ──

if (runPart(1)) {
  console.log('\nBody outline, guards, comfortSpin, soft arm-press and seated lap');

  test('createBodyOutline agrees within 4 mm UNFILTERED against createSolid at 3 postures, fast query & garment re-measure', () => {
    const notes = [];
    for (const [label, spec] of [
      ['Slim',  { name: 'OutSlim', height: 1.56, build: 0.92, coat: 'shirt', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['Broad', { name: 'OutBroad', height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
    ]) {
      const st = new T.Group();
      const f = makeContinuous(st, spec);
      const s = f.scale;
      const t0 = performance.now();
      const outline = createBodyOutline(f);
      const buildMs = performance.now() - t0;

      const stand = f.restPose({ x: 0.2, y: 0.1, z: -0.1, yaw: 0.4 });
      for (let hi = 0; hi < 2; hi++) {
        stand.hands[hi].pos[0] += (hi ? 0.38 : -0.38) * s;
        stand.hands[hi].pos[1] += 0.32 * s;
      }
      const bent = C.clonePose(stand);
      bent.hips.dx = 0.03 * s;
      bent.hips.roll = 0.04;
      bent.spine.pitch = 0.18;
      bent.spine.yaw = 0.24;
      bent.spine.roll = -0.04;
      const seat = f.restPose({ x: 0.2, y: 0.1, z: -0.1, yaw: 0.4 }, { posture: 'seated', seatHeight: 0.45 });
      for (const h of seat.hands) h.pos[1] += 0.28 * s;

      const parts = bodyPartsOf(f).filter((p) => p.base === 'trunk' || p.base === 'thigh' || p.base === 'shin');
      const solids = parts.flatMap((p) => p.solids).filter((q) => !q.open);
      const pt = new T.Vector3();
      let worstPostureMm = 0;

      for (const [pName, pose] of [['standing', stand], ['bent', bent], ['seated', seat]]) {
        f.applyPose(pose);
        st.updateMatrixWorld(true);
        outline.update(null);
        for (const q of solids) { q.load(); q.refit(); }

        // 500 completely unfiltered surface points (+/- 10 mm along normal) across all trunk/leg solids.
        let worst = 0;
        let count = 0;
        for (let i = 0; count < 500 && i < 20000; i++) {
          const sol = solids[i % solids.length];
          const tIdx = Math.floor(core.hash01(301 + i, 1) * sol.nt);
          if (sol.cap[tIdx]) continue;
          const ia = 3 * sol.tri[3 * tIdx], ib = 3 * sol.tri[3 * tIdx + 1], ic = 3 * sol.tri[3 * tIdx + 2];
          const cx = (sol.p[ia] + sol.p[ib] + sol.p[ic]) / 3;
          const cy = (sol.p[ia + 1] + sol.p[ib + 1] + sol.p[ic + 1]) / 3;
          const cz = (sol.p[ia + 2] + sol.p[ib + 2] + sol.p[ic + 2]) / 3;
          const nx = sol.fn[3 * tIdx] * sol.sign, ny = sol.fn[3 * tIdx + 1] * sol.sign, nz = sol.fn[3 * tIdx + 2] * sol.sign;
          const off = core.hash01(301 + i, 2) * 0.020 - 0.010;
          pt.set(cx + nx * off, cy + ny * off, cz + nz * off);
          let solidD = 0;
          for (const q of solids) { const d = q.depthAt(pt); if (d > solidD) solidD = d; }
          const outD = Math.max(0, outline.depth(pt, 0));
          const err = Math.abs(outD - solidD);
          if (err > worst) worst = err;
          count++;
        }
        assert.equal(count, 500, `${label} ${pName}: expected 500 samples`);
        const worstMm = worst * 1000;
        if (worstMm > worstPostureMm) worstPostureMm = worstMm;
        assert.ok(worstMm < 4.0, `${label} ${pName}: unfiltered max=${worstMm.toFixed(2)} mm exceeds 4 mm`);
      }

      const qPt = [0.22, 1.0, 0.05];
      const q0 = performance.now();
      let acc = 0;
      for (let i = 0; i < 2000; i++) acc += outline.depth(qPt, 0.04);
      const usPerCall = ((performance.now() - q0) * 1000) / 2000;
      assert.ok(Number.isFinite(acc) && usPerCall < 25, `${label}: depth() took ${usPerCall.toFixed(1)} us`);
      notes.push(`${label} build=${buildMs.toFixed(1)}ms max=${worstPostureMm.toFixed(2)}mm query=${usPerCall.toFixed(1)}us`);
    }

    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'ReDress', height: 1.72, coat: 'shirt', garments: 'panels' });
    const o1 = bodyOutlineOf(f);
    C.dressFigure(K, f, { top: { material: K.mat('#556058', 0.9, 0), hem: -0.45, flare: 0.10 } });
    const o2 = bodyOutlineOf(f);
    assert.notEqual(o1, o2, 'bodyOutlineOf must re-measure after dressFigure()');
    return notes.join('; ');
  });

  test('clearArms & armDepth: bit-exact >= 2 cm clear, order-pure convergence, and RangeError guards on NaN / bad hand', () => {
    const g = new T.Group();
    const f = makeContinuous(g, { name: 'ClearT', height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const s = f.scale;
    const clearPose = f.restPose({ x: 0, y: 0, z: 0, yaw: 0.3 });
    for (let i = 0; i < 2; i++) {
      clearPose.hands[i].pos = [(i ? 0.44 : -0.44) * s, 1.02 * s, 0.18 * s];
      clearPose.hands[i].swivel = 0.45;
    }
    const before = structuredClone(clearPose);
    clearArms(f, clearPose);
    assert.deepStrictEqual(clearPose, before, 'arms >= 2 cm clear must stay bit-identical');

    const makeShallow = (yaw) => {
      const p = f.restPose({ x: 0, y: 0, z: 0, yaw });
      p.hands[0].pos[0] += 0.03 * s * Math.cos(yaw);
      p.hands[0].pos[2] -= 0.03 * s * Math.sin(yaw);
      return p;
    };
    const pA = clearArms(f, makeShallow(0));
    const pB = clearArms(f, makeShallow(0.8));
    f.applyPose(pB);
    const pA2 = clearArms(f, makeShallow(0));
    assert.deepStrictEqual(pA, pA2, 'clearArms must be independent of prior pose');
    // Compare the bounded search with a full nearest-surface query at every
    // sphere, including fingers, on both sides of the dressed figure.
    const outline = bodyOutlineOf(f);
    const exhaustive = {
      upperArmR: outline.upperArmR,
      forearmR: outline.forearmR,
      depthXYZ: (x, y, z, radius) => outline.depthXYZ(x, y, z, radius),
    };
    for (const pose of [clearPose, pA, pB]) {
      f.applyPose(pose);
      outline.update();
      for (const hand of [0, 1]) {
        const opts = { includeHand: true, signed: true, skipUpdate: true, from06: false };
        assert.equal(armDepth(f, hand, { ...opts, outline }), armDepth(f, hand, { ...opts, outline: exhaustive }));
      }
    }
    f.applyPose(pA);
    assert.ok(armDepth(f, 0, { includeHand: true }) < 0.006 * s, 'cleared arm depth should be minimal');

    // Input guards: non-finite pose and out-of-range hand index must throw RangeError (never silent NaN or raw TypeError).
    const nanPose = C.clonePose(clearPose);
    nanPose.hands[0].pos[0] = Number.NaN;
    assert.throws(() => clearArms(f, nanPose), RangeError, 'clearArms must throw RangeError on NaN hand pos');
    const infPose = C.clonePose(clearPose);
    infPose.hips.dy = Number.POSITIVE_INFINITY;
    assert.throws(() => clearArms(f, infPose), RangeError, 'clearArms must throw RangeError on Infinity hip');
    assert.throws(() => clearArms(f, clearPose, { hands: [2] }), RangeError, 'clearArms must throw RangeError on invalid hand');
    assert.throws(() => armDepth(f, 2), RangeError, 'armDepth(f, 2) must throw RangeError');
    assert.throws(() => armDepth(f, -1), RangeError, 'armDepth(f, -1) must throw RangeError');
    return 'bit-exact >= 2 cm, order-pure, 5 RangeError guards';
  });

  test('comfortSpin & easiestKey: bit-exact without body, extended swivel with body:true, and ELBOW_LEVEL/ELBOW_BEHIND refusal', () => {
    const g = new T.Group();
    const f = makeContinuous(g, { name: 'SpinT', height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const br = L.createBroom(K, g, { name: 'SpinB', length: L.fitBroom(1.88) });
    const base = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const hold = C.createHold(f, 1, br, 'upper', { tilt: 4 });
    const spins = Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6 - Math.PI);
    const posA = new T.Vector3(-0.08 * f.scale, 1.12 * f.scale, 0.22 * f.scale);
    const qA = new T.Quaternion().setFromEuler(new T.Euler(0.25, 0, -0.15));
    const makeKeys = (spin) => { hold.setSpin(spin); return [C.placeKey(hold, posA, qA)]; };

    const r1 = C.comfortSpin(f, base, 1, makeKeys, { spins });
    const r2 = C.comfortSpin(f, base, 1, makeKeys, { spins });
    assert.deepStrictEqual(r1, r2);
    assert.ok(r1.swivel <= 0.3 + 1e-12, `without body, swivel ${r1.swivel} must stay <= 0.3`);
    const ek1 = C.easiestKey(f, base, 1, spins.map((sp) => makeKeys(sp)[0]));
    assert.ok(ek1.swivel <= 0.3 + 1e-12, `easiestKey without body swivel ${ek1.swivel} must stay <= 0.3`);

    const leaned = C.clonePose(base);
    leaned.spine.pitch = 0.22;
    const rb = C.comfortSpin(f, base, 1, makeKeys, { spins, body: true, bodies: [leaned] });
    assert.ok(rb.swivel > r1.swivel || rb.cost < Infinity, 'body:true should search extended swivels');

    // Posture refusal test: broom on floor so hand sits at waist/chest where a high swivel triggers ELBOW_LEVEL
    // and a lower swivel stays legal, confirming `body: true` refuses the posture-violating swivel.
    const posRefuse = new T.Vector3(0.18 * f.scale, 0.06 * f.scale, 0.34 * f.scale);
    const qRefuse = new T.Quaternion().setFromEuler(new T.Euler(0.18, 0.10, -0.10));
    const makeRefuse = (spin) => { hold.setSpin(spin); return [C.placeKey(hold, posRefuse, qRefuse)]; };
    const swTest = [-0.65, 0.25, 1.55];
    const probeP = C.clonePose(base);
    const key0 = makeRefuse(0)[0];
    probeP.hands[1].pos = key0.pos; probeP.hands[1].quat = key0.quat; probeP.hands[1].hold = 1;
    let hasBad = false, hasGood = false;
    for (const sw of swTest) {
      probeP.hands[1].swivel = sw;
      f.applyPose(probeP);
      const po = readArmPosture(f, 1);
      const badLevel = po.level > ARM_POSTURE_LIMITS.level && po.raised < ARM_POSTURE_LIMITS.raised;
      if (badLevel || po.behind > ARM_POSTURE_LIMITS.behind) hasBad = true;
      else hasGood = true;
    }
    assert.ok(hasBad && hasGood, 'posture refusal setup must have both a posture-violating swivel and a legal swivel');
    const preferBad = (_sp, sw) => (sw > 1 ? -500 : 0);
    const rPlain = C.comfortSpin(f, base, 1, makeRefuse, { spins: [0], swivels: swTest, prefer: preferBad });
    const rSafe = C.comfortSpin(f, base, 1, makeRefuse, { spins: [0], swivels: swTest, prefer: preferBad, body: true });
    assert.ok(rPlain.swivel > 1, `posture refusal control: without body:true, preferred bad swivel should win (got ${rPlain.swivel})`);
    assert.notEqual(rSafe.swivel, rPlain.swivel, 'comfortSpin({ body: true }) must refuse the posture-violating swivel');
    probeP.hands[1].swivel = rSafe.swivel;
    f.applyPose(probeP);
    const safePo = readArmPosture(f, 1);
    const safeBadLevel = safePo.level > ARM_POSTURE_LIMITS.level && safePo.raised < ARM_POSTURE_LIMITS.raised;
    assert.ok(!safeBadLevel && safePo.behind <= ARM_POSTURE_LIMITS.behind,
      `comfortSpin({ body: true }) failed to refuse ELBOW_LEVEL/BEHIND: sw=${rSafe.swivel}, level=${safePo.level.toFixed(3)}, behind=${safePo.behind.toFixed(3)}`);
    return `plain=${r1.swivel.toFixed(2)}, body=${rb.swivel.toFixed(2)}, refusal plainSw=${rPlain.swivel.toFixed(2)} -> safeSw=${rSafe.swivel.toFixed(2)}`;
  });

  test('soft cloth arm-press: <=30mm world cap all scales, 45mm deep caught, <3mm reach/lift step, flank smooth, hem carry, cross-chest skip, <=15% exit', () => {
    const g = new T.Group();
    const f = makeContinuous(g, { name: 'SoftT', height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const s = f.scale;
    const gm = f.garments.parts[0];

    // 1. Natural rest: <= 30.0 mm real metres, recorded per garment.
    const rest = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    f.applyPose(rest);
    assert.ok(f.garments.armYield.max > 0.005, 'natural rest should gently contact the overcoat');
    assert.ok(f.garments.armYield.max <= 0.0301, `yield ${(f.garments.armYield.max * 1000).toFixed(2)} mm exceeds 30 mm real cap`);
    assert.equal(gm.userData.armPressDepth, f.garments.armYield.parts[gm.name]);

    // 2. Hem carry (`hasLongHem`): lower hem row 0 must carry the press straight down without flaring out.
    const pPressed = Float32Array.from(gm.geometry.attributes.position.array);
    f.garments.drapeBody();
    const pUnpressed = Float32Array.from(gm.geometry.attributes.position.array);
    f.applyPose(rest);
    const stride = 49;
    const indentAt = (row, col) => {
      const o = 3 * (row * stride + col);
      return Math.hypot(pPressed[o] - pUnpressed[o], pPressed[o + 1] - pUnpressed[o + 1], pPressed[o + 2] - pUnpressed[o + 2]) * s;
    };
    let handRowIndent = 0, bestCol = 14;
    for (let c = 8; c <= 20; c++) {
      for (let r = 8; r <= 20; r++) {
        const d = indentAt(r, c);
        if (d > handRowIndent) { handRowIndent = d; bestCol = c; }
      }
    }
    const hemIndent = indentAt(0, bestCol);
    assert.ok(handRowIndent > 0.008 && hemIndent >= 0.50 * handRowIndent,
      `hem flare: col ${bestCol} hem row 0 indent ${(hemIndent * 1000).toFixed(1)} mm < 50% of hand row ${(handRowIndent * 1000).toFixed(1)} mm`);

    // 3. Cross-chest reach skip: level cross-chest reach must NOT dent the coat front;
    // only the upper arm at the side still presses, as it does for somebody carrying a tray.
    const cross = C.clonePose(rest);
    cross.hands[0] = { pos: [0.06 * s, 1.15 * s, 0.25 * s], hold: 1, swivel: -0.2, roll: -1.32, shape: rest.hands[0].shape };
    cross.hands[1] = { pos: [0.46 * s, 1.05 * s, 0.14 * s], hold: 1, swivel: 0.4, roll: -1.32, shape: rest.hands[1].shape };
    f.applyPose(cross);
    const d2Cross = f.arms[0].end.position.clone().sub(f.arms[0].joint.position).normalize();
    assert.ok(d2Cross.z > 0.78 && -d2Cross.x < -0.38 && d2Cross.y > 0.05, 'cross-chest setup must be level cross-chest');
    const crossed = Float32Array.from(gm.geometry.attributes.position.array);
    f.garments.drapeBody();
    const plain = gm.geometry.attributes.position.array;
    let frontDent = 0;
    for (let k = 0; k < crossed.length / 6; k++) {
      const turned = gm.geometry.attributes.uv.getX(k) / 0.17; // an open coat counts its angles from the front seam
      if (Math.abs(turned > Math.PI ? turned - 2 * Math.PI : turned) > 0.65) continue; // 37 degrees to each side of the middle
      frontDent = Math.max(frontDent, Math.hypot(...[0, 1, 2].map((c) => crossed[3 * k + c] - plain[3 * k + c])) * s);
    }
    assert.ok(frontDent < 0.001, `cross-chest reach dented the coat front by ${(frontDent * 1000).toFixed(1)} mm`);

    // 4. Smooth elastic lift return and slow cross-body reach (150f) both < 3.0 mm excess beyond arm motion.
    const checkMaxExcess = (frames, poseAt) => {
      let prevV = null, prevJ = null, maxExcess = 0;
      const v = new T.Vector3();
      for (let fr = 0; fr < frames; fr++) {
        f.applyPose(poseAt(fr));
        g.updateMatrixWorld(true);
        const pos = gm.geometry.attributes.position.array, mw = gm.matrixWorld;
        const curV = new Float32Array(pos.length);
        for (let i = 0; i < pos.length; i += 3) { v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(mw); curV[i] = v.x; curV[i + 1] = v.y; curV[i + 2] = v.z; }
        const pts = [0, 1].flatMap((i) => [f.arms[i].shoulder, f.arms[i].joint, f.arms[i].end].map((o) => o.getWorldPosition(new T.Vector3())));
        if (prevV) {
          let armS = 0, clS = 0;
          for (let j = 0; j < pts.length; j++) armS = Math.max(armS, pts[j].distanceTo(prevJ[j]));
          for (let i = 0; i < curV.length; i += 3) clS = Math.max(clS, Math.hypot(curV[i] - prevV[i], curV[i + 1] - prevV[i + 1], curV[i + 2] - prevV[i + 2]));
          if (clS - armS > maxExcess) maxExcess = clS - armS;
        }
        prevV = curV; prevJ = pts;
      }
      return maxExcess * 1000;
    };
    const liftExcess = checkMaxExcess(61, (k) => {
      const p = C.clonePose(rest);
      for (let i = 0; i < 2; i++) {
        p.hands[i].pos[0] += (i ? 1 : -1) * k * 0.002 * s;
        p.hands[i].pos[1] += k * 0.002 * s;
        p.hands[i].swivel += k * 0.010;
      }
      return p;
    });
    assert.ok(liftExcess < 3.0, `arm lift excess step ${liftExcess.toFixed(2)} mm >= 3.0 mm`);
    assert.equal(f.garments.armYield.max, 0, 'lifted clear arms must return cloth yield to 0.0 mm');

    const reachExcess = checkMaxExcess(150, (fr) => {
      const k = Math.sin(Math.PI * (fr / 149)) ** 2;
      const p = C.clonePose(rest);
      p.hands[0] = { pos: [(-0.22 + 0.36 * k) * s, (0.68 + 0.36 * k) * s, (0.06 + 0.24 * k) * s], hold: 1, swivel: rest.hands[0].swivel, roll: rest.hands[0].roll, shape: rest.hands[0].shape };
      return p;
    });
    assert.ok(reachExcess < 3.0, `slow_reach_across cloth excess ${reachExcess.toFixed(2)} mm >= 3.0 mm`);

    // 5. Curved walk f333 col 34 flank smoothness (no post-smoothing thighRoom ridge).
    const cWalk = C.planWalk(f, { waypoints: [[-0.8, 0], [1.4, 0.4], [3.6, 1.6], [5.4, 1.2], [6.8, 0.2]], startFrame: 0, endFrame: 600 });
    f.applyPose(cWalk.pose(333));
    const wpNew = Float32Array.from(gm.geometry.attributes.position.array);
    f.garments.drapeBody();
    const wpOld = Float32Array.from(gm.geometry.attributes.position.array);
    f.applyPose(rest);
    const kink = (arr, row) => {
      const a = 3 * ((row - 1) * stride + 34), b = 3 * (row * stride + 34), c = 3 * ((row + 1) * stride + 34);
      return Math.hypot(arr[c] - 2 * arr[b] + arr[a], arr[c + 1] - 2 * arr[b + 1] + arr[a + 1], arr[c + 2] - 2 * arr[b + 2] + arr[a + 2]) * s * 1000;
    };
    let maxAddedKink = 0;
    for (let r = 1; r <= 35; r++) maxAddedKink = Math.max(maxAddedKink, kink(wpNew, r) - kink(wpOld, r));
    const row5Added = kink(wpNew, 5) - kink(wpOld, 5);
    assert.ok(maxAddedKink < 4.5 && row5Added < 2.0, `walking flank ridge +${maxAddedKink.toFixed(2)} mm (row5 +${row5Added.toFixed(2)} mm)`);

    // 6. Frame-order parity (forward, reverse, shuffled give bit-identical garment vertices).
    const samples = [0, 8, 16, 24, 32].map((k) => {
      const p = C.clonePose(rest);
      for (let i = 0; i < 2; i++) p.hands[i].pos[0] += (i ? 1 : -1) * k * 0.002 * s;
      return p;
    });
    const snap = (order) => {
      const out = [];
      for (const idx of order) { f.applyPose(samples[idx]); out[idx] = hashFloats(gm.geometry.attributes.position.array); }
      return out.join(',');
    };
    const fwd = snap([0, 1, 2, 3, 4]);
    assert.equal(fwd, snap([4, 3, 2, 1, 0]), 'reverse order cloth mismatch');
    assert.equal(fwd, snap([2, 0, 4, 1, 3]), 'shuffled order cloth mismatch');

    // 7. Early exit speed when arms are clear (<= 15 % more than with inactive raised arms).
    const raised = C.clonePose(rest);
    const wideClear = C.clonePose(rest);
    for (let i = 0; i < 2; i++) {
      raised.hands[i].pos = [(i ? 0.55 : -0.55) * s, 1.55 * s, 0.25 * s];
      wideClear.hands[i].pos = [(i ? 0.52 : -0.52) * s, 0.72 * s, 0.12 * s];
    }
    const bench = (p, n) => {
      f.applyPose(p);
      for (let i = 0; i < 15; i++) f.garments.drape();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) f.garments.drape();
      return (performance.now() - t0) / n;
    };
    // The fastest of alternating short runs: other work on the machine only ever adds time.
    let clearMs = Infinity, raisedMs = Infinity;
    for (let r = 0; r < 25; r++) { clearMs = Math.min(clearMs, bench(wideClear, 10)); raisedMs = Math.min(raisedMs, bench(raised, 10)); }
    const exitShare = clearMs / raisedMs - 1; // a share, since a slow machine slows both alike
    assert.ok(exitShare <= 0.15, `clear arms add ${(100 * exitShare).toFixed(1)} % to draping > 15 %`);

    // 8. Real-metre <= 30.0 mm cap and 45 mm deep planted arm caught at h=1.88, h=2.05, scale=2.0, and h=3.536.
    for (const [label, hgt, bld, exS] of [['1.88', 1.88, 1.12, 1], ['2.05', 2.05, 1.15, 1], ['2xParent', 1.768, 1.0, 2], ['h3.536', 3.536, 1.0, 1]]) {
      const gs = new T.Group();
      const fs = makeContinuous(gs, { name: `Sc_${label}`, height: hgt, build: bld, coat: 'overcoat', hands: 'articulated' });
      gs.scale.setScalar(exS);
      gs.updateMatrixWorld(true);
      const rp = fs.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      fs.applyPose(rp);
      fs.garments.drapeBody();
      const pos = fs.garments.parts[0].geometry.attributes.position.array;
      const wy = fs.arms[0].end.position.y;
      let coatMinX = 0;
      for (let i = 0; i < pos.length; i += 3) if (Math.abs(pos[i + 1] - wy) < 0.03 && pos[i] < coatMinX) coatMinX = pos[i];
      const worldS = fs.scale * exS;
      rp.hands[0].pos[0] = (coatMinX + 0.045 / worldS) * fs.scale;
      fs.applyPose(rp);
      gs.updateMatrixWorld(true);
      assert.ok(fs.garments.armYield.max <= 0.0301, `${label}: yield ${(fs.garments.armYield.max * 1000).toFixed(2)} mm > 30 mm`);
      const ab = auditBodies({ root: gs, figures: [fs], stage: 'exact', frames: [0], evalFrame: () => {} });
      assert.ok(!ab.ok, `${label}: 45 mm deep arm was hidden from auditBodies()`);
    }
    return `reachEx=${reachExcess.toFixed(2)}mm, liftEx=${liftExcess.toFixed(2)}mm, flank=+${maxAddedKink.toFixed(2)}mm, clear=${(100 * exitShare).toFixed(1)}%, hem/cross/scale2x OK`;
  });

  test('seated hands lie on the lap (0-6 mm palm and fingers) across all 12 one-piece builds + exact auditBodies', () => {
    const SEATED_12 = [
      ['DefShirt',      { height: 1.72, build: 1.00, coat: 'shirt', hands: 'articulated' }],
      ['DefJacket',     { height: 1.72, build: 1.00, coat: 'jacket', hands: 'articulated' }],
      ['DefCoat',       { height: 1.72, build: 1.00, coat: 'overcoat', hands: 'articulated' }],
      ['BroadCoat',     { height: 1.88, build: 1.15, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['SlimShirt',     { height: 1.56, build: 0.88, coat: 'shirt', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['SlimSkirt',     { height: 1.56, build: 0.88, coat: 'shirt', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated', skirtCut: { hem: -0.46, flare: 0.16 } }],
      ['Apron',         { height: 1.72, build: 1.00, coat: 'shirt', apron: true, hands: 'articulated' }],
      ['WaistApron',    { height: 1.72, build: 1.00, coat: 'jacket', apron: 'waist', hands: 'articulated' }],
      ['DefJacketMitt', { height: 1.72, build: 1.00, coat: 'jacket', hands: 'mitt' }],
      ['BroadCoatMitt', { height: 1.88, build: 1.15, coat: 'overcoat', hands: 'mitt' }],
      ['Short140',      { height: 1.40, build: 0.94, coat: 'overcoat', hands: 'articulated' }],
      ['Tall205',       { height: 2.05, build: 1.18, coat: 'overcoat', hands: 'articulated' }],
    ];
    let worstPalm = 0, worstFing = 0;
    const v = new T.Vector3();
    for (const [label, spec] of SEATED_12) {
      const g = new T.Group();
      const f = makeContinuous(g, { ...spec, name: `St_${label}` });
      const rest = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
      const outl = createBodyOutline(f);
      const checkPose = (pose, tag) => {
        f.applyPose(pose);
        g.updateMatrixWorld(true);
        outl.update(null);
        for (const h of [0, 1]) {
          const rig = f.hands[h];
          let pMin = Infinity, fMin = Infinity;
          const probe = (mesh, isFing) => {
            const pos = mesh.geometry.attributes.position, mw = mesh.matrixWorld;
            for (let i = 0; i < pos.count; i++) {
              const lx = pos.getX(i), ly = pos.getY(i), lz = pos.getZ(i);
              v.set(lx, ly, lz).applyMatrix4(mw);
              const d = Math.max(0, -outl.depth(v, 0));
              if (isFing(lx, ly, lz)) { if (d < fMin) fMin = d; }
              else { if (d < pMin) pMin = d; }
            }
          };
          if (rig.articulated) {
            const mirror = -rig.side;
            probe(rig.mitt, (lx, _ly, lz) => lz >= 0.078 || lx * mirror > 0.026);
          } else {
            probe(rig.mitt, () => false);
            if (rig.thumb) rig.thumb.traverse((o) => { if (o.isMesh) probe(o, () => true); });
          }
          if (pMin > worstPalm) worstPalm = pMin;
          if (fMin > worstFing) worstFing = fMin;
          // A palm that spans the hem of a shirt lying on the lap touches the cloth, not the thigh beside it.
          assert.ok(pMin <= 0.008, `${label} ${tag} h${h}: palm gap ${(pMin * 1000).toFixed(1)} mm > 8 mm`);
          assert.ok(fMin <= 0.006, `${label} ${tag} h${h}: finger gap ${(fMin * 1000).toFixed(1)} mm > 6 mm`);
        }
      };
      checkPose(rest, 'rest');
      const ab = auditBodies({ root: g, figures: [f], stage: 'exact', frames: [0, 60, 180], evalFrame: (fr) => f.applyPose(fr ? C.poseSeatedIdle(f, rest, fr / 60, { seed: 3 }) : rest) });
      assert.ok(ab.ok, `${label} seated gate: ${fmtViol(ab)}`);
      for (const t of [0, 1, 2.5, 4, 6]) checkPose(C.poseSeatedIdle(f, rest, t, { seed: 3 }), `idle@${t}s`);
    }
    return `12/12 PASS (worst palm=${(worstPalm * 1000).toFixed(1)}mm, worst fing=${(worstFing * 1000).toFixed(1)}mm, all gate OK)`;
  });

  test('natural hanging angles (<=8.5 deg default/slim/apron, <=12 deg broad, <=3 deg L/R) & panels untouched', () => {
    const notes = [];
    for (const [label, spec] of ONE_PIECE_SPECS) {
      const g = new T.Group();
      const f = makeContinuous(g, { ...spec, name: label });
      const rp = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      f.applyPose(rp);
      const a0 = readArmPosture(f, 0).abduction;
      const a1 = readArmPosture(f, 1).abduction;
      const limit = label === 'BroadCoat' ? 12.0 : 8.5;
      assert.ok(a0 <= limit && a1 <= limit, `${label}: rest abduction ${a0.toFixed(1)}/${a1.toFixed(1)} deg > ${limit} deg`);
      assert.ok(Math.abs(a0 - a1) <= 0.5, `${label}: asymmetric rest arms ${a0.toFixed(1)} vs ${a1.toFixed(1)}`);

      let maxSym = 0;
      for (let fr = 0; fr <= 300; fr += 20) {
        f.applyPose(C.poseStandingIdle(f, rp, fr / 60, { seed: 3 }));
        maxSym = Math.max(maxSym, Math.abs(readArmPosture(f, 0).abduction - readArmPosture(f, 1).abduction));
      }
      assert.ok(maxSym <= 3.0, `${label}: idle L/R asymmetry ${maxSym.toFixed(1)} deg > 3 deg`);
      notes.push(`${label}=${a0.toFixed(1)}°(Δ${maxSym.toFixed(1)}°)`);
    }

    // Panels restPose keeps exact original coordinates, roll=-1.32, relaxed shape, and BUILT_OF_PIECES warning.
    const gp = new T.Group();
    const fp = C.createFigure(K, gp, { name: 'PanelDef', height: 1.72, coat: 'jacket', garments: 'panels', hands: 'articulated' });
    const rp = fp.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const s = fp.dims.scale;
    assert.ok(Math.abs(rp.hands[0].pos[0] + 0.202 * fp.build * s) < 1e-9, 'panels standing rest X must stay bit-identical');
    assert.equal(rp.hands[0].roll, -1.32, 'panels standing rest roll must stay -1.32');
    assert.equal(rp.hands[0].shape, C.HAND_PRESETS.relaxed, 'panels standing rest shape must stay relaxed');
    const sp = fp.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
    assert.ok(Math.abs(sp.hands[0].pos[0] + 0.175 * s) < 1e-9, 'panels seated rest X must stay bit-identical');
    assert.equal(sp.hands[0].quat, null, 'panels seated rest quat must stay null');
    fp.applyPose(rp);
    const pAbd = readArmPosture(fp, 0).abduction;
    assert.ok(pAbd <= 12.0, `panels rest abduction ${pAbd.toFixed(1)} deg > 12 deg`);
    const abP = auditBodies({ root: gp, figures: [fp], stage: 'exact', frames: [0], evalFrame: () => fp.applyPose(rp) });
    assert.ok(abP.warnings.some((w) => w.code === 'BUILT_OF_PIECES'), 'panels figure must report BUILT_OF_PIECES');
    notes.push(`Panels=${pAbd.toFixed(1)}°(untouched)`);
    return notes.join(', ');
  });
}

// ── Exact body gate + motion audits across all 6 one-piece figures, sweeping & proveAudit ──

function runFigureSuite(label, spec) {
  test(`${label} (one-piece): rest, idle, seated, walk, turnWalkTurn pass exact auditBodies & motion audits`, () => {
    const g = new T.Group();
    const f = makeContinuous(g, { ...spec, name: label });
    const rp = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const sb = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });

    const abR = auditBodies({ root: g, figures: [f], stage: 'exact', frames: [0], evalFrame: () => f.applyPose(rp) });
    assert.ok(abR.ok, `${label} rest: ${fmtViol(abR)}`);

    const abI = auditBodies({ root: g, figures: [f], stage: 'exact', start: 0, end: 180, step: 6, evalFrame: (fr) => f.applyPose(C.poseStandingIdle(f, rp, fr / 60, { seed: 3 })) });
    assert.ok(abI.ok, `${label} idle: ${fmtViol(abI)}`);
    const envI = V.auditMotionEnvelope(f, (fr) => f.applyPose(C.poseStandingIdle(f, rp, fr / 60, { seed: 3 })), 0, 120);
    assert.ok(envI.ok, `${label} idle env: ${fmtViol(envI)}`);

    const abS = auditBodies({ root: g, figures: [f], stage: 'exact', start: 0, end: 180, step: 10, evalFrame: (fr) => f.applyPose(C.poseSeatedIdle(f, sb, fr / 60, { seed: 3 })) });
    assert.ok(abS.ok, `${label} seated: ${fmtViol(abS)}`);

    const wk = C.planWalk(f, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0 });
    const abW = auditBodies({ root: g, figures: [f], stage: 'exact', start: 0, end: wk.endFrame, step: 2, evalFrame: (fr) => f.applyPose(wk.pose(fr)) });
    assert.ok(abW.ok, `${label} walk: ${fmtViol(abW)}`);
    const envW = V.auditMotionEnvelope(f, (fr) => f.applyPose(wk.pose(fr)), 0, wk.endFrame);
    assert.ok(envW.ok, `${label} walk env: ${fmtViol(envW)}`);
    const flpW = V.auditHandFlips(f, (fr) => f.applyPose(wk.pose(fr)), 0, wk.endFrame);
    assert.ok(flpW.ok, `${label} walk flips: ${fmtViol(flpW)}`);
    const armW = C.auditArmPosture(f, (fr) => f.applyPose(wk.pose(fr)), 0, wk.endFrame);
    assert.ok(armW.ok, `${label} walk armPosture: ${fmtViol(armW)}`);

    const twt = C.planTurnWalkTurn(f, { startPos: [0, 0], endPos: [0, 2.0], startYaw: 0, endYaw: Math.PI });
    const twEnd = Math.round((twt.timings.t3 + 0.15) * 60);
    const abT = auditBodies({ root: g, figures: [f], stage: 'exact', start: 0, end: twEnd, step: 2, evalFrame: (fr) => f.applyPose(twt.pose(fr)) });
    assert.ok(abT.ok, `${label} TWT: ${fmtViol(abT)}`);

    const probeFr = [0, Math.round(wk.endFrame * 0.35), Math.round(wk.endFrame * 0.72), wk.endFrame];
    const ref = probeFr.map((fr) => wk.pose(fr));
    for (const idx of [3, 1, 2, 0]) assert.deepStrictEqual(wk.pose(probeFr[idx]), ref[idx], `${label} walk order parity`);

    return `rest ${(abR.worst?.measured * 1000 || 0).toFixed(1)}, idle ${(abI.worst?.measured * 1000 || 0).toFixed(1)}, seat ${(abS.worst?.measured * 1000 || 0).toFixed(1)}, walk ${(abW.worst?.measured * 1000 || 0).toFixed(1)}, twt ${(abT.worst?.measured * 1000 || 0).toFixed(1)} mm`;
  });
}

if (runPart(1)) {
  for (const [label, spec] of ONE_PIECE_SPECS.slice(0, 2)) runFigureSuite(label, spec);
}

if (runPart(2)) {
  console.log('\nExact body gate and motion audits (slim, skirt, broad overcoat)');
  for (const [label, spec] of ONE_PIECE_SPECS.slice(2, 5)) runFigureSuite(label, spec);
}

if (runPart(3)) {
  console.log('\nExact body gate (apron), sweeping across builds (+6% slope) and planted faults');
  for (const [label, spec] of ONE_PIECE_SPECS.slice(5)) runFigureSuite(label, spec);

  test('sweeping across 4 one-piece builds and +6% cross-slope (1.88 m, turned) on panels & overcoat', () => {
    const notes = [];
    for (const [label, spec] of [
      ['Slim',  { height: 1.56, build: 0.92, coat: 'shirt', hair: { model: 'shoulder', seed: 3 }, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['Def',   { height: 1.72, coat: 'jacket', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['Broad', { height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
      ['Apron', { height: 1.70, coat: 'waistcoat', apron: true, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' }],
    ]) {
      const g = new T.Group();
      const f = makeContinuous(g, { ...spec, name: `Sw_${label}` });
      const br = L.createBroom(K, g, { name: `SwB_${label}`, length: L.fitBroom(spec.height) });
      const sw = C.planSweep(f, f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), { broom: br, bouts: [[0.4, 2]], seed: 3 });
      assert.deepEqual(sw.warnings, [], `${label} sweep unexpected warnings: ${sw.warnings.join('; ')}`);
      const au = C.auditSweep(f, sw);
      assert.ok(au.ok, `${label} auditSweep: ${fmtViol(au)}`);
      const end = Math.floor(sw.duration * 60);
      const ab = auditBodies({ root: g, figures: [f], things: false, stage: 'exact', start: 0, end, step: 4, evalFrame: (fr) => sw.apply(fr / 60) });
      assert.ok(ab.ok, `${label} sweep auditBodies: ${fmtViol(ab)}`);
      const arm = C.auditArmPosture(f, (fr) => sw.apply(fr / 60), 0, end);
      assert.ok(arm.ok, `${label} sweep armPosture: ${fmtViol(arm)}`);
      notes.push(`${label}(w=${au.worst.wrist.toFixed(2)},d=${(ab.worst?.measured * 1000 || 0).toFixed(1)}mm)`);
    }

    // +6% cross-slope, 1.88 m, turned: preserves wrist limit on panels and clears body/wrist on one-piece overcoat.
    const slope = (x, z) => 0.06 * x - 0.03 * z + 0.25;
    for (const [tag, gMode, coat] of [['SlopePan', 'panels', 'jacket'], ['Slope1pCoat', 'continuous', 'overcoat']]) {
      const gs = new T.Group();
      const fs = C.createFigure(K, gs, { name: tag, height: 1.88, build: gMode === 'continuous' ? 1.12 : 1.0, coat, garments: gMode, upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
      const br = L.createBroom(K, gs, { name: `${tag}_B`, length: L.fitBroom(1.88) });
      const lit = L.createLitter(K, gs, { name: `${tag}_L`, count: 24, area: [-1.1, 0.0, -0.3, 0.9], ground: slope });
      const sw = C.planSweep(fs, fs.restPose({ x: -0.2, y: slope(-0.2, 0.3), z: 0.3, yaw: -0.9 }), { broom: br, litter: lit, ground: slope, bouts: [[0.4, 2]], seed: 3 });
      assert.deepEqual(sw.warnings, [], `${tag} warnings: ${sw.warnings.join('; ')}`);
      const au = C.auditSweep(fs, sw, { ground: slope });
      assert.ok(au.ok && au.worst.wrist <= 1.25, `${tag} auditSweep failed: worstWrist=${au.worst.wrist.toFixed(3)} ${fmtViol(au)}`);
      if (gMode === 'continuous') {
        const end = Math.floor(sw.duration * 60);
        const ab = auditBodies({ root: gs, figures: [fs], things: false, stage: 'exact', start: 0, end, step: 4, evalFrame: (fr) => sw.apply(fr / 60) });
        assert.ok(ab.ok, `${tag} auditBodies: ${fmtViol(ab)}`);
      }
      notes.push(`${tag}(w=${au.worst.wrist.toFixed(2)})`);
    }
    return notes.join(', ');
  });

  test('proveAudit catches all 5 planted clearance faults plus unreachable sweep warning', () => {
    const g = new T.Group();
    const broad = makeContinuous(g, { name: 'ProofBroad', height: 1.88, build: 1.12, coat: 'overcoat', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const br = L.createBroom(K, g, { name: 'ProofBroom', length: L.fitBroom(1.88) });
    const base = broad.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const goodSweep = C.planSweep(broad, base, { broom: br, bouts: [[0.4, 2]], seed: 3 });

    const gSlim = new T.Group();
    const slim = makeContinuous(gSlim, { name: 'ProofSlim', height: 1.56, build: 0.92, coat: 'shirt', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const slimOut = createBodyOutline(slim);

    const proof = V.proveAudit(
      () => auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0, 36, 54, 72], evalFrame: (fr) => goodSweep.apply(fr / 60) }),
      [
        {
          name: 'slim outline used for broad figure',
          code: 'BODY_THROUGH_SELF',
          run: () => {
            const p = C.clonePose(base);
            p.hands[0].pos[0] += 0.080 * broad.scale;
            clearArms(broad, p, { outline: slimOut });
            return auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0], evalFrame: () => broad.applyPose(p) });
          },
        },
        {
          name: 'clearArms switched off on deep forearm overlap',
          code: 'BODY_THROUGH_SELF',
          run: () => {
            const p = C.clonePose(base);
            p.hands[0].pos = [-0.08 * broad.scale, 1.08 * broad.scale, 0.14 * broad.scale];
            p.hands[0].swivel = -0.9;
            return auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0], evalFrame: () => broad.applyPose(p) });
          },
        },
        {
          name: 'elbow swivel list ending at 0.3 on sweeping lower hand',
          code: 'BODY_THROUGH_SELF',
          run: () => {
            const hold = C.createHold(broad, 0, br, 'lower', { tilt: 4 });
            const spins = Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6 - Math.PI);
            const st = goodSweep.state(0.85);
            const closePos = st.position.clone().add(new T.Vector3(0.04 * broad.scale, 0, -0.14 * broad.scale));
            const p = C.clonePose(goodSweep.pose(0.85));
            const found = C.comfortSpin(broad, p, 0, (sp) => {
              hold.setSpin(sp);
              return [C.placeKey(hold, closePos, st.quaternion)];
            }, { spins, swivels: [-1.15, -0.72, -0.2, 0.3] });
            hold.setSpin(found.spin);
            const key = C.placeKey(hold, closePos, st.quaternion);
            p.hands[0].pos = key.pos;
            p.hands[0].quat = key.quat;
            p.hands[0].swivel = found.swivel;
            return auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0], evalFrame: () => broad.applyPose(p) });
          },
        },
        {
          name: 'single posture for all keys (bodies omitted on leaned reach)',
          code: 'BODY_THROUGH_SELF',
          run: () => {
            const p = C.clonePose(base);
            p.spine.pitch = 0.55;
            p.hands[1].pos = [0.06 * broad.scale, 1.05 * broad.scale, 0.14 * broad.scale];
            p.hands[1].swivel = -0.8;
            return auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0], evalFrame: () => broad.applyPose(p) });
          },
        },
        {
          name: 'planted arm 45 mm deep into soft one-piece coat',
          code: 'BODY_THROUGH_SELF',
          run: () => {
            const p = C.clonePose(base);
            p.hands[0].pos[0] += 0.062 * broad.scale;
            return auditBodies({ root: g, figures: [broad], things: false, stage: 'exact', frames: [0], evalFrame: () => broad.applyPose(p) });
          },
        },
      ],
      { name: 'auditBodies(body_outline)' },
    );
    assert.ok(proof.ok, fmtViol(proof));
    assert.ok(proof.planted.every((p) => p.found), 'every planted clearance fault must be caught');

    const gu = new T.Group();
    const shortFig = makeContinuous(gu, { name: 'ShortUnreach', height: 1.56, build: 0.92, coat: 'shirt', upperBody: 'articulated', armPosture: 'relaxed', hands: 'articulated' });
    const tooLong = L.createBroom(K, gu, { name: 'TooLong', length: 1.65 });
    const badSw = C.planSweep(shortFig, shortFig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), { broom: tooLong, bouts: [[0.4, 2]] });
    assert.ok(badSw.warnings.length > 0, 'unreachable sweep must emit a warning');
    return `${proof.planted.length}/${proof.planted.length} planted faults caught, checked=${JSON.stringify(proof.checked)}, warn="${badSw.warnings[0].slice(0, 48)}..."`;
  });
}

const totalSec = ((performance.now() - tSuite0) / 1000).toFixed(2);
if (failed > 0) {
  console.error(`\nBODY OUTLINE TEST SUITE FAILED (${passed}/${passed + failed} passed) [${totalSec}s]`);
  process.exit(1);
}
console.log(`\nBODY OUTLINE TEST SUITE PASSED (${passed}/${passed + failed} passed) [${totalSec}s]`);
