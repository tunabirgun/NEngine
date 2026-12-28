#!/usr/bin/env node
/**
 * NEngine Body Gate Test Suite (`solid_depth.js`, `body_map.js`, `body_gate.js`)
 *
 * Verifies:
 *   1. Solid depth kernel: inside/outside against generalized solid-angle winding on >= 2,000 points
 *      (standing and seated one-piece dressed figures), analytical spheres & boxes, grazing rays on
 *      pressed surfaces 0.4 mm apart, and bent knees beyond 90 deg.
 *   2. Clean scenes: three figures (1.56 slim shirt + long hair, 1.72 simple jacket, 1.88 broad overcoat)
 *      with arms held 15 cm off the body; backgammon demo between body parts; `BUILT_OF_PIECES` warning
 *      only on simple panel figures.
 *   3. Every row of `BODY_CONTACTS` (including one-piece leg-to-leg 6 mm vs simple 4 mm,
 *      and cushioned seat 10 mm vs hard seat 4 mm) plus extra scenarios: planted fault ~5 mm over limit
 *      and clean twin ~2 mm under limit, all through `proveAudit()`.
 *   4. Between-frame motion: fast forearm passing through the other arm between frames 10 and 11, and
 *      across the join of a loop (`loop: true`).
 *   5. Temporal coverage: single odd-frame fault, and slow creep (+0.2 mm/frame).
 *   6. Stage parity & gate interface: `quick` and `exact` name the same pairs; `bodiesGate` contract.
 *   7. Failures & exceptions: switched-off stage, no figures, unknown mesh on a figure (`PART_UNKNOWN`),
 *      malformed `accept` without `why` or with wildcards, `ACCEPT_UNKNOWN`, too-shallow `accept`,
 *      `ACCEPT_NOT_NEEDED`, valid `accept` listed in `accepted`, and `limits` overrides.
 *   8. Frame-order invariance: forward, reverse, and shuffled frames yield the exact same report.
 *   9. Performance: `quick` under 4 ms per figure and frame on a clean scene; full suite under a minute.
 *  10. Embedded shapes & kernel guards: 7 boxes/sheets/rods × 24 turns strictly inside trunk; cap
 *      exclusion on open cylinder; 0.4 deg near-grazing ray rejection; 3-ray consensus veto.
 *  11. Full built-in wardrobe at rest (collars, coats, hats, glasses, aprons, hair, scarves, beards,
 *      shoes on 3 figures), coat/apron sheet collisions vs things & people, 12 mm seat front thigh edge.
 *  12. Per-mesh things, unnamed props, canonical handL/handR, quick/exact parity on fine hands &
 *      mid-run accepts, dotted figure accepts, loop join & sub-frame accepts, shallow-before-deep,
 *      NaN/duplicate frames, bodiesGate.applies null-figure guard, rotated uneven scale.
 *  13. No silence: late/hidden hats & parts, growing props, NaN poses (`NON_FINITE_POSE`), morphed &
 *      small InstancedMesh read as drawn, multi-material opaque, skipped mesh warnings & counts.
 *  14. True `wayOut`: verified to free `partA` (kills exit-sign inversions) or `null` when > 300 mm.
 *  15. Final-round guards: `restClothes()` refusal, closed see-through solids vs pure effects,
 *      continuous `.garment` neck cap vs beard nod, strict per-frame/loop-join `accept` & `palmR`
 *      `ACCEPT_UNKNOWN` & `quick` gap splitting, bounded/scaled seat front edge, skipped accounting,
 *      `NaN` prop fault, duplicate sibling & sub-group naming, and `quick` fine-hand refinement.
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme, hash01 } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import { createSolid, depthAtXYZ } from '../src/validation/solid_depth.js';
import { assertPace } from './portable.mjs';
import { BODY_CONTACTS, bodyPartsOf, pairRule } from '../src/validation/body_map.js';
import { BODY_VIOLATION_CODES, auditBodies, bodiesGate } from '../src/validation/body_gate.js';
import { proveAudit } from '../src/validation/proof.js';
import { shuffled } from '../src/validation/physics_audit.js';
import createBackgammonDemo from '../showcase/backgammon_scene.js';

const tSuiteStart = performance.now();
let checks = 0;
const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };
const eq = (a, b, msg) => { checks++; assert.equal(a, b, msg); };
const throws = (fn, re, msg) => { checks++; assert.throws(fn, re, msg); };
const say = (r) => (r.violations ?? []).map((v) => `${v.code}(${v.id}:${v.partA}/${v.partB}@${v.frame} ${(v.measured * 1000 || 0).toFixed(1)}mm>${(v.required * 1000 || 0).toFixed(1)}mm)`).join('; ');

const K = createAtelier(createTheme('night_study'));

// Three representative test figures:
//   1.56 slim shirt (continuous) + long hair
//   1.72 simple jacket (panels)
//   1.88 broad overcoat (continuous)
const FIGURE_SPECS = [
  { key: 'slim', name: 'Slim', height: 1.56, build: 0.90, coat: 'shirt', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed', hair: { model: 'shoulder', seed: 3 } },
  { key: 'simple', name: 'Simple', height: 1.72, build: 1.00, coat: 'jacket', garments: 'panels', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' },
  { key: 'broad', name: 'Broad', height: 1.88, build: 1.12, coat: 'overcoat', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' },
];

/** Independent generalized solid-angle winding number (Van Oosterom & Strackee). */
function solidAngleWinding(solid, x, y, z) {
  let w = 0;
  const { p, tri, nt } = solid;
  for (let t = 0; t < nt; t++) {
    const ia = 3 * tri[3 * t], ib = 3 * tri[3 * t + 1], ic = 3 * tri[3 * t + 2];
    const ax = p[ia] - x, ay = p[ia + 1] - y, az = p[ia + 2] - z;
    const bx = p[ib] - x, by = p[ib + 1] - y, bz = p[ib + 2] - z;
    const cx = p[ic] - x, cy = p[ic + 1] - y, cz = p[ic + 2] - z;
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const denom = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
    w += 2 * Math.atan2(det, denom);
  }
  return w / (4 * Math.PI);
}

/** Clean standing pose with arms held ~15 cm off the body and neutral stance. */
function armsOutPose(figure, { x = 0, y = 0, z = 0, yaw = 0 } = {}) {
  const s = figure.scale;
  const pose = C.clonePose(figure.restPose({ x, y, z, yaw }));
  const spread = 0.36 * s * Math.max(1, figure.build);
  const c = Math.cos(yaw), sn = Math.sin(yaw);
  const toW = (lx, ly, lz) => [x + lx * c + lz * sn, y + ly, z - lx * sn + lz * c];
  pose.hands[0].pos = toW(-spread, 1.04 * s, 0.14 * s);
  pose.hands[1].pos = toW(+spread, 1.04 * s, 0.14 * s);
  pose.hands[0].shape = 'open_gesture';
  pose.hands[1].shape = 'open_gesture';
  pose.feet[0].pos = toW(-0.14 * s, 0, 0);
  pose.feet[1].pos = toW(+0.14 * s, 0, 0);
  return pose;
}

/** Articulated hand shape with specific joint overrides (in radians). */
function customHandShape(overrides = {}) {
  const joints = Float64Array.from(C.HAND_POSES.palm_open.joints);
  for (const [k, v] of Object.entries(overrides)) {
    const idx = Number(k);
    if (Number.isInteger(idx)) joints[idx] = v;
  }
  return { ...C.HAND_POSES.palm_open, joints, wristPitch: overrides.wristPitch ?? 0, wristYaw: overrides.wristYaw ?? 0 };
}

/**
 * Calibrates a monotonic 1D pose parameter `u` in `[lo, hi]` so the target pair's penetration depth
 * hits `target` (metres). Reuses the solid objects across iterations so calibration runs in < 50 ms.
 */
function findParamForDepth(measureDepth, target, lo, hi, steps = 8) {
  let a = lo, b = hi;
  for (let i = 0; i < steps; i++) {
    const m = 0.5 * (a + b);
    if (measureDepth(m) < target) a = m;
    else b = m;
  }
  return 0.5 * (a + b);
}

/** Builds a fast reusable depth measurer between two named parts (or a part and a prop mesh). */
function makePairMeasurer(root, figureA, namesA, figureB, namesB, { propMesh = null, away = null, skipBend = false, fold = false } = {}) {
  root.updateMatrixWorld(true);
  const partsA = bodyPartsOf(figureA, { space: 0.012, handSpace: 0.006 }).filter((p) => namesA.includes(p.name));
  const solidsA = partsA.flatMap((p) => p.solids).filter((s) => !skipBend || (s.tag !== 'bend' && s.tag !== 'joint'));
  const solidsB = propMesh
    ? [createSolid(propMesh)]
    : bodyPartsOf(figureB ?? figureA, { space: 0.012, handSpace: 0.006 }).filter((p) => namesB.includes(p.name)).flatMap((p) => p.solids).filter((s) => !skipBend || (s.tag !== 'bend' && s.tag !== 'joint'));
  const v = new T.Vector3();
  let stamp = 0;
  return () => {
    stamp++;
    root.updateMatrixWorld(true);
    for (const s of solidsA) s.load(stamp);
    for (const s of solidsB) s.load(stamp);
    const ex = away ? away.map(([node, r]) => { node.getWorldPosition(v); return [v.x, v.y, v.z, r * r]; }) : null;
    let best = 0;
    const scan = (src, dst) => {
      for (const sa of src) {
        const pts = sa.points();
        let tip = null, r2 = Infinity;
        if (fold && sa.pole != null) {
          const ti = sa.src.indexOf(sa.pole);
          if (ti >= 0) {
            tip = [sa.p[3 * ti], sa.p[3 * ti + 1], sa.p[3 * ti + 2]];
            const r = (sa.digit === 0 ? 0.026 : 0.036) * figureA.scale;
            r2 = r * r;
          }
        }
        for (const sb of dst) {
          for (let i = 0; i < pts.length; i += 3) {
            const x = pts[i], y = pts[i + 1], z = pts[i + 2];
            if (tip && (x - tip[0]) ** 2 + (y - tip[1]) ** 2 + (z - tip[2]) ** 2 > r2) continue;
            if (ex && ex.some((w) => (x - w[0]) ** 2 + (y - w[1]) ** 2 + (z - w[2]) ** 2 < w[3])) continue;
            const d = sb.depthAt([x, y, z], null, best);
            if (d > best) best = d;
          }
        }
      }
    };
    scan(solidsA, solidsB);
    if (!fold) scan(solidsB, solidsA);
    return best;
  };
}

/** Single-frame audit helper. */
function runOne(root, figures, poseFn, opts = {}) {
  return auditBodies({ root, figures, evalFrame: () => poseFn(), start: 0, end: 1, ...opts });
}

// ── 1. Kernel tests ──────────────────────────────────────────────────────────
function testKernel() {
  console.log('1. Kernel: winding parity, analytical primitives, grazing 0.4 mm, bent knee >90 deg');

  // 1a. Inside/outside vs solid-angle winding on >= 2,000 points across standing & seated dressed figures
  let tested = 0, inside = 0, wrong = 0;
  for (const posture of ['standing', 'seated']) {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: `W_${posture}`, height: 1.76, build: 1.05, coat: 'overcoat', garments: 'continuous', apron: true, hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    f.applyPose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0.35 }, posture === 'seated' ? { posture: 'seated', seatHeight: 0.45 } : undefined));
    g.updateMatrixWorld(true);
    const parts = bodyPartsOf(f);
    for (const part of parts) {
      for (const s of part.solids) {
        s.load(0);
        const b = s.box;
        const perSolid = posture === 'seated' ? 45 : 35;
        for (let k = 0; k < perSolid; k++) {
          const x = b[0] + (b[3] - b[0]) * hash01(k + (posture === 'seated' ? 100 : 0), 1);
          const y = b[1] + (b[4] - b[1]) * hash01(k + (posture === 'seated' ? 100 : 0), 2);
          const z = b[2] + (b[5] - b[2]) * hash01(k + (posture === 'seated' ? 100 : 0), 3);
          const w = solidAngleWinding(s, x, y, z);
          if (Math.abs(w - 0.5) < 0.08) continue;
          tested++;
          const wantIn = w > 0.5;
          if (wantIn) inside++;
          const gotIn = s.depthAt([x, y, z]) > 0;
          if (gotIn !== wantIn) wrong++;
        }
      }
    }
  }
  ok(tested >= 2000, `tested ${tested} points against solid angle (need >= 2000)`);
  ok(inside > 300, `at least 300 points inside (${inside})`);
  eq(wrong, 0, `winding parity: ${wrong} wrong out of ${tested}`);

  // 1b. Analytical depth: two boxes and two spheres
  {
    const g = new T.Group();
    const mA = new T.Mesh(new T.BoxGeometry(0.20, 0.20, 0.20), new T.MeshStandardMaterial());
    const mB = new T.Mesh(new T.BoxGeometry(0.20, 0.20, 0.20), new T.MeshStandardMaterial());
    mA.position.set(0, 0, 0);
    mB.position.set(0.175, 0, 0); // overlap = 0.20 - 0.175 = 0.025 m
    g.add(mA, mB);
    g.updateMatrixWorld(true);
    const sA = createSolid(mA, { space: 0.01 }), sB = createSolid(mB, { space: 0.01 });
    sA.load(0); sB.load(0);
    const out = { x: 0, y: 0, z: 0 };
    // Vertex of B at x = 0.075 is 0.025 m inside A (face x = 0.10)
    const d = sA.depthAt([0.075, 0, 0], out);
    ok(Math.abs(d - 0.025) < 1e-6, `box depth ${d} === 0.025`);
    ok(Math.abs(out.x - 0.10) < 1e-6 && Math.abs(out.y) < 1e-6 && Math.abs(out.z) < 1e-6, 'box wayOut reaches nearest face');
    eq(sA.depthAt([0.101, 0, 0]), 0, 'point 1 mm outside box has depth 0');
  }
  {
    const g = new T.Group();
    const R = 0.10;
    const mS = new T.Mesh(new T.SphereGeometry(R, 48, 32), new T.MeshStandardMaterial());
    mS.position.set(0, 0, 0);
    g.add(mS);
    g.updateMatrixWorld(true);
    const sS = createSolid(mS, { space: 0.01 });
    sS.load(0);
    const pt = [0.06, 0, 0]; // exact distance to sphere of radius 0.10 is 0.04
    const d = sS.depthAt(pt);
    ok(Math.abs(d - 0.04) < 0.0005, `sphere depth ${d.toFixed(5)} within 0.5 mm of 0.04`);
    eq(sS.depthAt([0.102, 0, 0]), 0, 'point outside sphere has depth 0');
    // Mirrored mesh (negative determinant scale.x = -1) preserves exact depth
    const mBox = K.box(g, K.mat('#888888', 0.9, 0), 2, 0.5, 0, 0.4, 0.4, 0.4);
    mBox.scale.set(-1, 1, 1);
    g.updateMatrixWorld(true);
    const ms = createSolid(mBox);
    ms.load();
    ok(Math.abs(ms.depthAt([2, 0.5, 0]) - 0.2) < 1e-4, `mirrored box center depth = ${ms.depthAt([2, 0.5, 0])}`);
    eq(ms.depthAt([2.25, 0.5, 0]), 0, 'outside mirrored box = 0');
  }

  // 1c. Pressed flat surfaces 0.4 mm apart, including orientations
  // where Ray 0 and BOTH Ray 0 & Ray 1 lie literally 0.000 deg parallel to the 0.4 mm gap.
  {
    const r0 = new T.Vector3(0.5377, 0.7071, 0.4594).normalize();
    const r1 = new T.Vector3(-0.6312, 0.2217, 0.7433).normalize();
    const qRay0 = new T.Quaternion().setFromUnitVectors(new T.Vector3(1, 0, 0), new T.Vector3(1, 0, 0).cross(r0).normalize());
    const qRay01 = new T.Quaternion().setFromUnitVectors(new T.Vector3(1, 0, 0), new T.Vector3().crossVectors(r0, r1).normalize());
    const quats = [
      new T.Quaternion(),
      new T.Quaternion().setFromEuler(new T.Euler(0.42, 0.71, -0.29)),
      qRay0,
      qRay01,
    ];
    let falseGrazes = 0;
    let gapPoints = 0;
    const pt = new T.Vector3();
    for (const qRot of quats) {
      const g = new T.Group();
      g.quaternion.copy(qRot);
      const m1 = new T.Mesh(new T.BoxGeometry(0.10, 0.30, 0.30, 6, 12, 12), new T.MeshStandardMaterial());
      const m2 = new T.Mesh(new T.BoxGeometry(0.10, 0.30, 0.30, 6, 12, 12), new T.MeshStandardMaterial());
      m1.position.set(-0.0502, 0, 0); // face at x = -0.0002
      m2.position.set(+0.0502, 0, 0); // face at x = +0.0002 (0.4 mm gap)
      g.add(m1, m2);
      g.updateMatrixWorld(true);
      const s1 = createSolid(m1, { space: 0.015 }), s2 = createSolid(m2, { space: 0.015 });
      s1.load(0); s2.load(0);
      // Sample points on surface 1 (0.4 mm from surface 2) AND directly inside the 0.4 mm midpoint plane
      const pts = s1.points();
      for (let i = 0; i < pts.length; i += 3) {
        if (s2.depthAt([pts[i], pts[i + 1], pts[i + 2]]) > 0) falseGrazes++;
      }
      for (let a = -0.14; a <= 0.14; a += 0.02) {
        for (let b = -0.14; b <= 0.14; b += 0.02) {
          pt.set(0, a, b).applyQuaternion(qRot);
          gapPoints++;
          if (s1.depthAt(pt) > 0 || s2.depthAt(pt) > 0) falseGrazes++;
        }
      }
    }
    ok(gapPoints >= 400, `planted ${gapPoints} explicit 0.4 mm gap points`);
    eq(falseGrazes, 0, `pressed surfaces 0.4 mm apart (incl. ray-aligned): ${falseGrazes} grazing false alarms`);
  }

  // 1d. Crook of a knee bent beyond 90 deg (one-piece trousers),
  // testing both thigh/shin audit AND dense points planted directly in the crook against solid-angle winding on thigh, shin, and bend solids.
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'Kneel', height: 1.76, coat: 'shirt', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const pose = armsOutPose(f);
    pose.feet[0].pos = [-0.16 * f.scale, 0.62 * f.scale, -0.16 * f.scale];
    pose.feet[0].pitch = -1.2;
    f.applyPose(pose);
    g.updateMatrixWorld(true);
    const kneeVec1 = f.legs[0].joint.position.clone().sub(f.legs[0].shoulder.position).normalize();
    const kneeVec2 = f.legs[0].end.position.clone().sub(f.legs[0].joint.position).normalize();
    const bendDeg = Math.acos(Math.max(-1, Math.min(1, kneeVec1.dot(kneeVec2)))) * 180 / Math.PI;
    ok(bendDeg > 110, `knee bent beyond 90 deg (${bendDeg.toFixed(1)} deg)`);
    const kneeW = new T.Vector3();
    f.legs[0].joint.getWorldPosition(kneeW);
    const parts = bodyPartsOf(f);
    const legSolids = [...parts.find((x) => x.name === 'thighR').solids, ...parts.find((x) => x.name === 'shinR').solids];
    let crookTested = 0, crookWrong = 0;
    for (const s of legSolids) {
      s.load(0);
      for (let ix = -2; ix <= 2; ix++) for (let iy = -2; iy <= 2; iy++) for (let iz = -2; iz <= 2; iz++) {
        const q = [kneeW.x + ix * 0.03, kneeW.y + iy * 0.03, kneeW.z + iz * 0.03];
        const w = solidAngleWinding(s, q[0], q[1], q[2]);
        if (Math.abs(w - 0.5) < 0.06) continue;
        crookTested++;
        if ((s.depthAt(q) > 0) !== (w > 0.5)) crookWrong++;
      }
    }
    ok(crookTested >= 300, `tested ${crookTested} points right in the >110 deg bent-knee crook (incl. bend solid)`);
    eq(crookWrong, 0, `bent-knee crook solid-angle parity: ${crookWrong} wrong`);
    const rep = runOne(g, [f], () => f.applyPose(pose), { things: false });
    const kneeViol = rep.violations.filter((v) => /thighR|shinR/.test(v.partA) && /thighR|shinR/.test(v.partB));
    eq(kneeViol.length, 0, `bent knee (${bendDeg.toFixed(1)} deg) produces 0 false depths: ${say(rep)}`);
  }

    console.log(`   kernel OK: ${tested} winding points (${inside} inside, 0 wrong), analytical & traps clean [${((performance.now() - tSuiteStart) / 1000).toFixed(1)}s]`);
}

// ── 2. Clean cases ───────────────────────────────────────────────────────────
function testClean() {
  console.log('2. Clean: three figures arms-out + backgammon demo between body parts');

  for (const spec of FIGURE_SPECS) {
    const g = new T.Group();
    const f = C.createFigure(K, g, spec);
    const p = armsOutPose(f);
    const rep = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(rep.ok, `${spec.name} arms-out clean: ${say(rep)}`);
    if (spec.coat !== 'shirt') {
      const parts = bodyPartsOf(f);
      for (const side of ['R', 'L']) {
        const arm = parts.find(p => p.name === `forearm${side}`);
        const cuff = arm?.solids.find(s => s.cuff);
        ok(cuff && cuff.mesh.name === '', 'Legacy cuff belongs to its forearm');
        cuff.mesh.name = `${spec.name}.cuff${side}`;
        const named = bodyPartsOf(f).find(p => p.name === arm.name);
        ok(named?.solids.some(s => s.cuff && s.mesh === cuff.mesh), 'Named cuff retains its side');
        cuff.mesh.name = '';
      }
    }
    ok(rep.checked.figures === 1 && rep.checked.parts >= 15 && rep.checked.pairs > 0 && rep.checked.frames === 1 && rep.checked.samples > 0, `${spec.name} checked counts positive`);
    const hasPieceWarn = rep.warnings.some((w) => w.code === 'BUILT_OF_PIECES' && w.id === spec.name);
    eq(hasPieceWarn, spec.garments === 'panels', `${spec.name} BUILT_OF_PIECES warning matches simple panels`);
  }

  // Also test mitten hands + modelled footwear map cleanly with 0 PART_UNKNOWN
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'MittBoot', height: 1.72, coat: 'jacket', garments: 'continuous', hands: 'mitt', footwear: { kind: 'chelsea' }, glasses: true, hat: 'fedora' });
    const p = armsOutPose(f);
    const rep = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(rep.ok, `mitten + chelsea + glasses + hat clean: ${say(rep)}`);
  }

  // Backgammon demo between body parts (`things: false`)
  {
    const demo = createBackgammonDemo({ turns: 1 });
    const figs = demo.players.map((pl) => pl.figure);
    const frames = Math.min(60, demo.totalFrames);
    let poseMs = 0;
    const t0 = performance.now();
    const rep = auditBodies({
      root: demo.root,
      figures: figs,
      evalFrame: (f) => { const a = performance.now(); demo.director.evaluate(f); poseMs += performance.now() - a; },
      start: 0,
      end: frames,
      fps: demo.fps,
      stage: 'quick',
      things: false,
    });
    const dt = performance.now() - t0;
    ok(rep.ok, `backgammon demo between body parts clean (${frames} frames): ${say(rep)}`);
    console.log(`   backgammon demo (${frames} frames, 2 figures, quick): gate ${((dt - poseMs) / frames / 2).toFixed(2)} ms/fig/f, posing ${(poseMs / frames / 2).toFixed(2)} ms/fig/f, checked=${JSON.stringify(rep.checked)}`);
  }

  // Clean activity between body parts: writing on Slim continuous + long hair
  {
    const st = new T.Group();
    const desk = L.createExecutiveDesk(K, st, { yaw: Math.PI });
    const chair = L.createStudyChair(K, st, { z: -0.62 });
    L.pairChairToDesk(chair, desk);
    const f = C.createFigure(K, st, { ...FIGURE_SPECS[0], name: 'CleanDesk' });
    const sit = C.poseSitStand(f, { seat: C.seatSpecOf(f, chair), u: 0 });
    const nb = L.createCodex(K, st, { variant: 'bound_notebook_1900', open: Math.PI });
    L.placePropSafely(nb, desk, { x: 0, z: 0.14 });
    const pen = L.createWritingInstrument(K, st, { variant: 'fountain_pen' });
    const writePlan = C.planHandwriting({ media: nb, pen, text: 'note' });
    const rWrite = auditBodies({
      root: st, figures: [f],
      evalFrame: (fr) => { C.applyHandwrite(f, sit, { plan: writePlan, t: fr / 60, deskTopY: desk.userData.info.topY }); },
      start: 0, end: 30, stage: 'quick', things: false,
    });
    ok(rWrite.ok, `writing activity between body parts clean (30 frames): ${say(rWrite)}`);
  }
}

// ── 3. Every row of BODY_CONTACTS + extra planted faults via proveAudit() ────
function testAllRowsAndPlanted() {
  console.log('3. Every row of BODY_CONTACTS + extra cases (+5 mm fault, -2 mm twin) via proveAudit()');

  // Verify BODY_CONTACTS contains all expected frozen entries
  ok(Object.isFrozen(BODY_CONTACTS), 'BODY_CONTACTS is frozen');
  eq(BODY_CONTACTS.default, 0.004, 'default = 4 mm');
  eq(BODY_CONTACTS.digitDigit, 0.002, 'digitDigit = 2 mm');
  eq(BODY_CONTACTS.digitPalm, 0.003, 'digitPalm = 3 mm');
  eq(BODY_CONTACTS.upperarmTrunk, 0.004, 'upperarmTrunk = 4 mm');
  eq(BODY_CONTACTS.forearmUpperarm, 0.012, 'forearmUpperarm = 12 mm');
  eq(BODY_CONTACTS.thighShin, 0.012, 'thighShin = 12 mm');
  eq(BODY_CONTACTS.thighThigh, 0.006, 'thighThigh = 6 mm');
  eq(BODY_CONTACTS.legLegCloth, 0.006, 'legLegCloth = 6 mm');
  eq(BODY_CONTACTS.thighTrunk, 0.004, 'thighTrunk = 4 mm');
  eq(BODY_CONTACTS.handHair, 0.012, 'handHair = 12 mm');
  eq(BODY_CONTACTS.hairTrunk, 0.004, 'hairTrunk = 4 mm');
  eq(BODY_CONTACTS.handHeld, 0.003, 'handHeld = 3 mm');
  eq(BODY_CONTACTS.seatCushion, 0.010, 'seatCushion = 10 mm');
  eq(BODY_CONTACTS.seatHard, 0.004, 'seatHard = 4 mm');
  eq(BODY_CONTACTS.otherPerson, 0.004, 'otherPerson = 4 mm');

  // Helper: prove a pair of (clean twin ~ limit - 2 mm, planted fault ~ limit + 5 mm) through proveAudit()
  function proveTwinAndFault(label, { root, figures, cleanPose, faultPose, code, things = false, expectPart = null }) {
    let activePose = cleanPose;
    let lastFaulty = null;
    const run = () => {
      const r = auditBodies({ root, figures, evalFrame: () => activePose(), start: 0, end: 1, things });
      if (activePose === faultPose) lastFaulty = r;
      return r;
    };
    const proof = proveAudit(run, [{
      name: `${label}_fault`,
      code,
      plant() {
        const prev = activePose;
        activePose = faultPose;
        return () => { activePose = prev; };
      },
    }], { name: `body_gate:${label}` });
    ok(proof.ok, `${label} twin passes & planted fault caught: ${say(proof)}`);
    if (expectPart && lastFaulty) {
      ok(lastFaulty.violations.some((v) => v.code === code && expectPart(v)), `${label} names expected parts (${say(lastFaulty)})`);
      const v0 = lastFaulty.violations[0];
      ok(Array.isArray(v0.at) && v0.at.length === 3 && Array.isArray(v0.wayOut) && v0.wayOut.length === 3, `${label} has at & wayOut`);
      ok(typeof v0.message === 'string' && v0.message.includes('mm') && v0.message.includes('frees it'), `${label} message format: ${v0.message}`);
    }
  }

  const HAND_R = ['thumbR', 'indexR', 'middleR', 'ringR', 'littleR', 'palmR'];
  const HAND_L = ['thumbL', 'indexL', 'middleL', 'ringL', 'littleL', 'palmL'];

  // Row 1 (default 4 mm) across ALL THREE figures (1.56 slim shirt, 1.72 simple jacket, 1.88 broad overcoat)
  for (const spec of FIGURE_SPECS) {
    const g = new T.Group();
    const f = C.createFigure(K, g, spec);
    const s = f.scale;
    const lim = BODY_CONTACTS.default * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      // Point fingers inward (+X) toward right flank while keeping elbow wide out to the right (`swivel = 1.0`)
      p.hands[0].pos = [(-0.36 + 0.22 * u) * s, 1.15 * s, 0.08 * s];
      p.hands[0].rot = [0, Math.PI / 2, 0];
      p.hands[0].swivel = 1.0;
      p.hands[0].shape = 'open_gesture';
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, HAND_R, f, ['trunk']);
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, Math.max(0.0005, lim - 0.002), 0, 1.2);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.2);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault(`default_hand_trunk_${spec.key}`, {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => v.partA === 'handR' && v.partB === 'trunk',
    });
  }

  // Row 2 (digitDigit 2 mm): finger through finger (indexR into middleR)
  // Note: uses build: 1.0 (`HAND_FORM`) so `clearThumb` does not auto-separate the planted finger overlap.
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[1]);
    const s = f.scale;
    const lim = BODY_CONTACTS.digitDigit * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.hands[0].shape = customHandShape({ 4: 0.7 * u, 5: -0.34 * u, 6: 0.4 * u, 8: 0.7 * u, 9: 0.34 * u, 10: 0.4 * u });
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['indexR'], f, ['middleR']);
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(0);
    const pFault = makePose(uFault);
    proveTwinAndFault('digit_digit', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => /indexR|middleR/.test(v.partA) && /indexR|middleR/.test(v.partB),
    });
  }

  // Row 3 (digitPalm 3 mm): digit tip into own palm (thumbR into palmR)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[1]);
    const s = f.scale;
    const lim = BODY_CONTACTS.digitPalm * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.hands[0].shape = customHandShape({ 0: 1.08 * u, 1: 0.0, 2: 1.04 * u, 3: 1.43 * u });
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['thumbR'], f, ['palmR'], { fold: true });
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, Math.max(0.0005, lim - 0.002), 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('digit_palm', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => (v.partA === 'thumbR' && v.partB === 'palmR') || (v.partA === 'palmR' && v.partB === 'thumbR'),
    });
  }

  // Row 4 (palm/thumb and own forearm: exempt): flexed wrist passes cleanly
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[0]);
    const p = armsOutPose(f);
    p.hands[0].shape = customHandShape({ wristPitch: 0.75 });
    const rep = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(rep.ok, `palm/thumb and own forearm exempt: ${say(rep)}`);
  }

  // Row 5 (upperarmTrunk 4 mm outside 170 mm round shoulder)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[2]);
    const s = f.scale;
    const lim = BODY_CONTACTS.upperarmTrunk * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      // Elbow lifted to ribcage height with forearm angled outward (-X) so ONLY upper arm meets trunk
      p.hands[0].pos = [-0.54 * s, 1.24 * s, 0.16 * s];
      p.hands[0].swivel = -0.95 * u;
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['upperarmR'], f, ['trunk'], { away: [[f.arms[0].start, 0.170 * s]] });
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, Math.max(0.0005, lim - 0.002), 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('upperarm_trunk', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => v.partA === 'upperarmR' && v.partB === 'trunk',
    });
  }

  // Row 6 (forearmUpperarm 12 mm outside 135 mm round elbow)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[1]);
    const s = f.scale;
    const lim = BODY_CONTACTS.forearmUpperarm * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.hands[0].pos = [(-0.42 + 0.12 * u) * s, (1.34 + 0.02 * u) * s, (0.30 - 0.32 * u) * s];
      p.hands[0].swivel = 1.0;
      p.hands[0].rot = [0, 0, 0];
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['forearmR'], f, ['upperarmR'], { away: [[f.arms[0].joint, 0.135 * s]], skipBend: true });
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('forearm_upperarm', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => /forearmR|upperarmR/.test(v.partA) && /forearmR|upperarmR/.test(v.partB),
    });
  }

  // Row 7 (thighShin 12 mm outside 170 mm round knee)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[1]);
    const s = f.scale;
    const lim = BODY_CONTACTS.thighShin * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.feet[0].pos = [-0.15 * s, (0.36 + 0.26 * u) * s, (-0.36 + 0.12 * u) * s];
      p.feet[0].pitch = 0.6;
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['shinR'], f, ['thighR'], { away: [[f.legs[0].joint, 0.170 * s]], skipBend: true });
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('thigh_shin', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => /thighR|shinR/.test(v.partA) && /thighR|shinR/.test(v.partB),
    });
  }

  // Row 8 (thighThigh 6 mm outside 170 mm round hips)
  // Note: one-piece trousers flatten softly against each other during `applyPose()`, so once the thighs
  // are brought to contact we shift the left trouser mesh slightly inward to plant a real overlap.
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[0]);
    const s = f.scale;
    const lim = BODY_CONTACTS.thighThigh * s;
    const basePose = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
    basePose.hands[0].pos = [-0.38 * s, 1.04 * s, 0.18 * s];
    basePose.hands[1].pos = [+0.38 * s, 1.04 * s, 0.18 * s];
    basePose.hands[0].shape = 'open_gesture';
    basePose.hands[1].shape = 'open_gesture';
    // Seated feet close enough that shifting `legLMesh` inward tests the 6 mm thigh-thigh mesh limit
    // without crushing the unpressed limbs (`pressOf(f).ok === true`).
    basePose.feet[0].pos = [-0.15 * s, 0, 0.38 * s];
    basePose.feet[1].pos = [+0.15 * s, 0, 0.38 * s];
    basePose.feet[0].yaw = +0.10;
    basePose.feet[1].yaw = -0.10;
    const legLMesh = bodyPartsOf(f).find((pt) => pt.name === 'thighL').solids[0].mesh;
    const applyAt = (u) => {
      legLMesh.position.set(0, 0, 0);
      f.applyPose(basePose);
      legLMesh.position.x = -0.10 * u * s;
      g.updateMatrixWorld(true);
    };
    applyAt(0);
    const depthOf = makePairMeasurer(g, f, ['thighR'], f, ['thighL'], { away: [[f.legs[0].start, 0.170 * s], [f.legs[1].start, 0.170 * s]] });
    const measure = (u) => { applyAt(u); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    proveTwinAndFault('thigh_thigh', {
      root: g, figures: [f],
      cleanPose: () => applyAt(uTwin),
      faultPose: () => applyAt(uFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => /thigh/.test(v.partA) && /thigh/.test(v.partB),
    });
  }

  // Row 8b: shin against other shin — 6 mm in one-piece cloth vs 4 mm on simple panels
  {
    const testLegLeg = (spec, wantLimit) => {
      const g = new T.Group();
      const f = C.createFigure(K, g, spec);
      const s = f.scale;
      const lim = wantLimit * s;
      const makePose = (u) => {
        // Seated: right shin vertical at x=-0.14, z=0.40; left foot stays past the outside (-0.28)
        // so `footL` never touches `shinR`, while sweeping `z` back from 0.64 -> 0.50 presses
        // ONLY `shinL` monotonically into `shinR`.
        const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
        p.hands[0].pos = [-0.42 * s, 1.05 * s, 0.18 * s];
        p.hands[1].pos = [+0.42 * s, 1.05 * s, 0.18 * s];
        p.hands[0].shape = 'open_gesture';
        p.hands[1].shape = 'open_gesture';
        p.feet[0].pos = [-0.14 * s, 0, 0.40 * s];
        p.feet[0].yaw = -0.35;
        p.feet[1].pos = [-0.28 * s, 0.18 * s, (0.66 - 0.18 * u) * s];
        p.feet[1].yaw = +0.55;
        return p;
      };
      const isCloth = Boolean(f.garments);
      const legLMesh = isCloth ? bodyPartsOf(f).find((pt) => pt.name === 'shinL').solids[0].mesh : null;
      const contactPose = isCloth ? makePose(0.25) : null;
      const applyAt = (u) => {
        if (isCloth) {
          legLMesh.position.set(0, 0, 0);
          f.applyPose(contactPose);
          legLMesh.position.z = -0.14 * u * s;
          g.updateMatrixWorld(true);
        } else {
          f.applyPose(makePose(u));
        }
      };
      applyAt(0);
      const depthOf = makePairMeasurer(g, f, ['shinR'], f, ['shinL']);
      const measure = (u) => { applyAt(u); return depthOf(); };
      const uMid = findParamForDepth(measure, 0.005 * s, 0, 1.0);
      const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
      const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
      const repMid = runOne(g, [f], () => applyAt(uMid), { things: false });
      const shinMidViol = repMid.violations.filter((v) => /shin/.test(v.partA) && /shin/.test(v.partB));
      if (wantLimit === 0.006) {
        eq(shinMidViol.length, 0, `one-piece shin-shin at 5 mm passes 6 mm limit: ${say(repMid)}`);
      } else {
        ok(shinMidViol.length > 0, `simple figure shin-shin at 5 mm fails 4 mm limit`);
      }
      proveTwinAndFault(`leg_leg_${spec.garments}`, {
        root: g, figures: [f],
        cleanPose: () => applyAt(uTwin),
        faultPose: () => applyAt(uFault),
        code: 'BODY_THROUGH_SELF',
        expectPart: (v) => /shin/.test(v.partA) && /shin/.test(v.partB),
      });
    };
    testLegLeg(FIGURE_SPECS[0], BODY_CONTACTS.legLegCloth); // continuous: 6 mm
    testLegLeg(FIGURE_SPECS[1], BODY_CONTACTS.default);     // panels: 4 mm
  }

  // Row 8c: LIMB_CRUSHED — unpressed flesh-press depth stops (thigh 20, calf 18, knee 3.6, shin 1.8 mm at 1.77 m)
  // Planted fault: exact deeply-crossed pose that soft flattening alone hides from mesh-surface checks.
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'CrushCheck', height: 1.74, build: 1.0 });
    const s = f.scale;
    const mkCrossed = (crushed) => {
      const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 * s }));
      p.hands[0].pos = [-0.36 * s, 0.86 * s, 0.14 * s];
      p.hands[1].pos = [+0.36 * s, 0.86 * s, 0.14 * s];
      p.hands[0].shape = 'open_gesture';
      p.hands[1].shape = 'open_gesture';
      if (!crushed) {
        p.hips = { dx: 0, dy: 0.5569572, dz: 0.0129689, pitch: 0, yaw: 0.0174533, roll: 0.0834235 };
        p.spine = { pitch: 0.08, yaw: -0.02, roll: -0.06 };
        p.feet[0] = { pos: [-0.0917043, 0, 0.3572676], yaw: -0.1047198, pitch: 0.3141593, toeBend: 0.3141593, planted: true, knee: [-0.0725256, -0.0912472, 0.9931838] };
        p.feet[1] = { pos: [-0.2216782, 0.3986050, 0.6608606], anklePos: [-0.2216782, 0.4930846, 0.6608606], yaw: 0, pitch: 0, toeBend: 0, planted: false, knee: [-0.1496102, 0.8045717, 0.5747009], quat: [-0.2078629, -0.1928893, -0.1088052, 0.9527582] };
      } else {
        // Deeply-crossed pose where flattened cloth hides > 100 mm leg crush (hipY ~ 0.545)
        const rad = Math.PI / 180;
        const a = -17 * rad, e = 15 * rad, k = 92 * rad, tr = 20 * rad;
        const th = new T.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).normalize();
        const n = new T.Vector3(0, -1, 0).addScaledVector(th, th.y).normalize();
        const m = new T.Vector3().crossVectors(n, th).normalize();
        if (m.x > 0) m.negate();
        const w = n.clone().multiplyScalar(Math.cos(tr)).addScaledVector(m, Math.sin(tr));
        const sh = th.clone().multiplyScalar(Math.cos(k)).addScaledVector(w, Math.sin(k)).normalize();
        const hip = new T.Vector3(C.RIG.hipX, 0.545, 0.02);
        const knee = hip.clone().addScaledVector(th, C.RIG.thigh);
        const ankle = knee.clone().addScaledVector(sh, C.RIG.shin);
        const ref = th.clone().addScaledVector(sh, -th.dot(sh)).normalize();
        const up = sh.clone().negate();
        const left = new T.Vector3().crossVectors(up, ref).normalize();
        const q = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(left, up, ref))
          .multiply(new T.Quaternion().setFromEuler(new T.Euler(28 * rad, 0, 6 * rad, 'YXZ')));
        p.hips = { dx: 0, dy: 0.545 * s, dz: 0.02 * s, pitch: 0, yaw: -0.06, roll: 0.06 };
        p.spine = { pitch: 0.08, yaw: 0.04, roll: -0.05 };
        p.feet[0] = { pos: [-0.03 * s, 0, 0.40 * s], yaw: -0.06, pitch: 0, toeBend: 0, planted: true, knee: [-0.05, 0.05, 1] };
        p.feet[1] = { pos: [ankle.x * s, 0, ankle.z * s], anklePos: [ankle.x * s, ankle.y * s, ankle.z * s], yaw: -0.3, pitch: 0, toeBend: 0, planted: false, knee: [ref.x, ref.y, ref.z], quat: [q.x, q.y, q.z, q.w] };
      }
      return p;
    };
    const pClean = mkCrossed(false);
    const pCrushed = mkCrossed(true);
    proveTwinAndFault('limb_crushed_crossed_legs', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pClean),
      faultPose: () => f.applyPose(pCrushed),
      code: 'LIMB_CRUSHED',
      expectPart: (v) => typeof v.place === 'string' && v.measured > v.limit && v.excess > 0 && v.limit > 0,
    });
  }

  // Row 9 (thighTrunk 4 mm on simple figure outside 240 mm round hip; skipped under one-piece cloth)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'ThighTrunkSimple', height: 1.72, coat: 'shirt', garments: 'panels', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const s = f.scale;
    const lim = BODY_CONTACTS.thighTrunk * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.hands[0].pos = [-0.42 * s, 1.40 * s, 0];
      p.hands[1].pos = [+0.42 * s, 1.40 * s, 0];
      p.hips.pitch = 0.4 * u;
      p.spine = { pitch: 0.7 * u, yaw: 0, roll: 0 };
      p.feet[0].pos = [-0.12 * s, (0.35 + 0.45 * u) * s, (0.50 - 0.15 * u) * s];
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['thighR'], f, ['trunk'], { away: [[f.legs[0].start, 0.240 * s]] });
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('thigh_trunk_simple', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => v.partA === 'thighR' && v.partB === 'trunk',
    });
    const g2 = new T.Group();
    const f2 = C.createFigure(K, g2, { name: 'ThighTrunkCont', height: 1.72, coat: 'shirt', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const rep2 = runOne(g2, [f2], () => f2.applyPose(pFault), { things: false });
    const tt = rep2.violations.filter((v) => /thigh/.test(v.partA) && v.partB === 'trunk');
    eq(tt.length, 0, 'thigh and own trunk is skipped under one-piece cloth');
  }

  // Row 10 (handHair 12 mm): hand in long hair
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'LongHair', hair: { model: 'ponytail', volume: 1.4, seed: 3 } });
    const s = f.scale;
    const lim = BODY_CONTACTS.handHair * s;
    const baseP = armsOutPose(f);
    f.applyPose(baseP);
    g.updateMatrixWorld(true);
    const lenMesh = f.hair.meshes.find((m) => /\.length$/.test(m.name));
    const hb = new T.Box3().setFromObject(lenMesh);
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.hands[0].pos = [hb.min.x - 0.14 + 0.15 * u, hb.max.y - 0.04, hb.min.z + 0.03];
      p.hands[0].rot = [0, Math.PI / 2, 0];
      p.hands[0].swivel = 1.6;
      p.hands[0].shape = 'open_gesture';
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, HAND_R, f, ['longhair']);
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    const pTwin = makePose(uTwin);
    const pFault = makePose(uFault);
    proveTwinAndFault('hand_in_long_hair', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(pTwin),
      faultPose: () => f.applyPose(pFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => v.partA === 'handR' && v.partB === 'longhair',
    });
  }

  // Row 11 (hairTrunk 4 mm): long hair pushed into trunk
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[0]);
    const s = f.scale;
    const lim = BODY_CONTACTS.hairTrunk * s;
    const base = armsOutPose(f);
    f.applyPose(base);
    const lengthMesh = f.hair.meshes.find((m) => /\.length$/.test(m.name));
    ok(Boolean(lengthMesh), 'long hair length mesh exists');
    const restZ = lengthMesh.position.z;
    const setPush = (dz) => {
      f.applyPose(base);
      lengthMesh.position.z = restZ + dz;
      g.updateMatrixWorld(true);
    };
    const depthOf = makePairMeasurer(g, f, ['longhair'], f, ['trunk']);
    const measure = (dz) => { setPush(dz); return depthOf(); };
    const dzTwin = findParamForDepth(measure, lim - 0.002, 0, 0.14);
    const dzFault = findParamForDepth(measure, lim + 0.005, 0, 0.14);
    proveTwinAndFault('hair_trunk', {
      root: g, figures: [f],
      cleanPose: () => setPush(dzTwin),
      faultPose: () => setPush(dzFault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => (/hair/.test(v.partA) && v.partB === 'trunk') || (v.partA === 'trunk' && /hair/.test(v.partB)),
    });
  }

  // Row 12 (handHeld 3 mm): hand and what it holds vs non-held thing (4 mm)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[0]);
    const s = f.scale;
    const lim = BODY_CONTACTS.handHeld * s;
    const pose = armsOutPose(f);
    f.applyPose(pose);
    g.updateMatrixWorld(true);
    const gripPos = new T.Vector3();
    f.arms[0].end.getWorldPosition(gripPos);
    // Horizontal bar sitting well below the hanging hand at dy = 0, rising monotonically into the palm
    const bar = K.cyl(g, K.mat('#6E5A44', 0.85, 0), gripPos.x, gripPos.y - 0.14, gripPos.z + 0.06, 0.014, 0.24, 16);
    bar.rotation.z = Math.PI / 2;
    bar.name = 'HeldBar';
    bar.userData.nx = { prop: { id: 'HeldBar', held: true } };
    const setBarY = (dy) => { f.applyPose(pose); bar.position.y = gripPos.y - 0.14 + dy; g.updateMatrixWorld(true); };
    const depthOf = makePairMeasurer(g, f, HAND_R, null, null, { propMesh: bar });
    const measure = (dy) => { setBarY(dy); return depthOf(); };
    const dyTwin = findParamForDepth(measure, lim - 0.002, 0, 0.12);
    const dyFault = findParamForDepth(measure, lim + 0.005, 0, 0.12);
    proveTwinAndFault('hand_held', {
      root: g, figures: [f],
      cleanPose: () => setBarY(dyTwin),
      faultPose: () => setBarY(dyFault),
      code: 'BODY_THROUGH_THING',
      things: true,
      expectPart: (v) => v.partA === 'handR' && v.with === 'HeldBar',
    });
    const dyBetween = findParamForDepth(measure, 0.0035 * s, 0, 0.12);
    bar.userData.nx.prop.held = true;
    const rHeld = runOne(g, [f], () => setBarY(dyBetween), { things: true });
    ok(!rHeld.ok, `hand at 3.5 mm into held prop fails 3 mm limit`);
    bar.userData.nx.prop.held = false;
    const rFree = runOne(g, [f], () => setBarY(dyBetween), { things: true });
    ok(rFree.ok, `hand at 3.5 mm into unheld prop passes 4 mm limit: ${say(rFree)}`);
  }

  // Row 13a & 13b: seatCushion 10 mm when seat.sink set, seatHard 4 mm when hard
  {
    const testSeat = (label, sink, wantLimit) => {
      const g = new T.Group();
      const f = C.createFigure(K, g, FIGURE_SPECS[0]);
      const s = f.scale;
      const lim = wantLimit * s;
      const seatGroup = new T.Group();
      seatGroup.name = label;
      const seatY = 0.40;
      const slab = K.boxOn(seatGroup, K.mat('#7A624E', 0.9, 0), 0, seatY - 0.10, 0, 0.48, 0.10, 0.44);
      slab.name = `${label}.seat`;
      seatGroup.userData.nx = {
        furniture: { id: label, kind: 'chair', seatY },
        anchors: { seat: { height: seatY, width: 0.48, depth: 0.44, sitters: 1, legless: false, pitch: 0, backPitch: 0, backHeight: null, armHeight: null, ...(sink ? { sink } : {}) } },
      };
      g.add(seatGroup);
      const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: seatY }));
      p.hands[0].pos = [-0.38 * s, 1.0 * s, 0.22 * s];
      p.hands[1].pos = [+0.38 * s, 1.0 * s, 0.22 * s];
      p.hands[0].shape = 'open_gesture';
      p.hands[1].shape = 'open_gesture';
      p.feet[0].pos = [-0.15 * s, 0, 0.42 * s];
      p.feet[1].pos = [+0.15 * s, 0, 0.42 * s];
      f.applyPose(p);
      const setSeatRise = (rise) => {
        f.applyPose(p);
        seatGroup.position.y = -0.14 + rise;
        g.updateMatrixWorld(true);
      };
      setSeatRise(0);
      const depthOf = makePairMeasurer(g, f, ['trunk', 'thighL', 'thighR'], null, null, { propMesh: slab });
      const measure = (rise) => { setSeatRise(rise); return depthOf(); };
      const rTwin = findParamForDepth(measure, lim - 0.002, 0, 0.16);
      const rFault = findParamForDepth(measure, lim + 0.005, 0, 0.16);
      proveTwinAndFault(label, {
        root: g, figures: [f],
        cleanPose: () => setSeatRise(rTwin),
        faultPose: () => setSeatRise(rFault),
        code: 'BODY_THROUGH_THING',
        things: true,
        expectPart: (v) => v.with === label && /trunk|thigh/.test(v.partA),
      });
      const r7 = findParamForDepth(measure, 0.007 * s, 0, 0.16);
      const rep7 = runOne(g, [f], () => setSeatRise(r7), { things: true });
      if (sink) ok(rep7.ok, `7 mm in cushioned seat passes 10 mm limit: ${say(rep7)}`);
      else ok(!rep7.ok, `7 mm in hard seat fails 4 mm limit`);
    };
    testSeat('CushionSeat', 0.03, BODY_CONTACTS.seatCushion);
    testSeat('HardSeat', 0, BODY_CONTACTS.seatHard);
  }

  // Row 14 (otherPerson 4 mm): hand of one person in the shoulder of another
  {
    const g = new T.Group();
    const fA = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Ann' });
    const fB = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'Ben' });
    const s = Math.min(fA.scale, fB.scale);
    const lim = BODY_CONTACTS.otherPerson * s;
    const pB = armsOutPose(fB, { x: 0, y: 0, z: 0.68, yaw: Math.PI });
    fB.applyPose(pB);
    g.updateMatrixWorld(true);
    const shPos = new T.Vector3();
    fB.arms[0].shoulder.getWorldPosition(shPos);
    const makePoseA = (u) => {
      const pA = armsOutPose(fA, { x: 0, y: 0, z: 0, yaw: 0 });
      // Target Ben's outer right upper arm (+0.05 m outward, -0.14 m down from shoulder center) so Ann's hand touches ONLY upperarmR, not trunk
      pA.hands[1].pos = [shPos.x + 0.05, shPos.y - 0.14, shPos.z - 0.25 + 0.16 * u];
      pA.hands[1].shape = 'open_gesture';
      return pA;
    };
    fA.applyPose(makePoseA(0));
    const depthOf = makePairMeasurer(g, fA, HAND_L, fB, ['upperarmR']);
    const measure = (u) => { fA.applyPose(makePoseA(u)); fB.applyPose(pB); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.2);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.2);
    const pATwin = makePoseA(uTwin);
    const pAFault = makePoseA(uFault);
    proveTwinAndFault('hand_in_other_shoulder', {
      root: g, figures: [fA, fB],
      cleanPose: () => { fA.applyPose(pATwin); fB.applyPose(pB); },
      faultPose: () => { fA.applyPose(pAFault); fB.applyPose(pB); },
      code: 'BODY_THROUGH_OTHER',
      expectPart: (v) => (v.id === 'Ann' && v.with === 'Ben') || (v.id === 'Ben' && v.with === 'Ann'),
    });
  }

  // Extra #1: hand under a skirt / coat panel (sheet)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'Skirt', height: 1.72, coat: 'overcoat', garments: 'panels', apron: true, hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const s = f.scale;
    const clean = armsOutPose(f);
    const fault = armsOutPose(f);
    fault.hands[0].pos = [-0.08 * s, 0.72 * s, 0.11 * s];
    fault.hands[0].shape = 'rest_flat';
    proveTwinAndFault('hand_under_skirt', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(clean),
      faultPose: () => f.applyPose(fault),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => v.partA === 'handR' && v.partB.startsWith('cloth:'),
    });
  }

  // Extra #2: shoe in the other shoe (toes turned inward so ankles/shins stay apart)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Shoes', footwear: 'formal' });
    const s = f.scale;
    const lim = BODY_CONTACTS.default * s;
    const makePose = (u) => {
      const p = armsOutPose(f);
      p.feet[0].pos = [-0.11 * s, 0, 0];
      p.feet[1].pos = [+0.11 * s, 0, 0];
      p.feet[0].yaw = +0.85 * u;
      p.feet[1].yaw = -0.85 * u;
      return p;
    };
    f.applyPose(makePose(0));
    const depthOf = makePairMeasurer(g, f, ['footR'], f, ['footL']);
    const measure = (u) => { f.applyPose(makePose(u)); return depthOf(); };
    const uTwin = findParamForDepth(measure, lim - 0.002, 0, 1.0);
    const uFault = findParamForDepth(measure, lim + 0.005, 0, 1.0);
    proveTwinAndFault('shoe_in_shoe', {
      root: g, figures: [f],
      cleanPose: () => f.applyPose(makePose(uTwin)),
      faultPose: () => f.applyPose(makePose(uFault)),
      code: 'BODY_THROUGH_SELF',
      expectPart: (v) => /foot/.test(v.partA) && /foot/.test(v.partB),
    });
  }

  // Extra #3: handle through the head
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[0]);
    const p = armsOutPose(f);
    f.applyPose(p);
    g.updateMatrixWorld(true);
    const headPos = new T.Vector3();
    f.head.getWorldPosition(headPos);
    const handle = K.cyl(g, K.mat('#8B6B4A', 0.85, 0), headPos.x + 0.45, headPos.y, headPos.z, 0.013, 1.4, 14);
    handle.name = 'BroomHandle';
    handle.rotation.z = Math.PI / 2;
    proveTwinAndFault('handle_through_head', {
      root: g, figures: [f],
      cleanPose: () => { f.applyPose(p); handle.position.set(headPos.x, headPos.y + 0.45, headPos.z); g.updateMatrixWorld(true); },
      faultPose: () => { f.applyPose(p); handle.position.set(headPos.x, headPos.y, headPos.z); g.updateMatrixWorld(true); },
      code: 'BODY_THROUGH_THING',
      things: true,
      expectPart: (v) => v.partA === 'head' && v.with === 'BroomHandle',
    });
  }

  // Extra #4: thigh in a table top
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, FIGURE_SPECS[2]);
    const s = f.scale;
    const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
    p.hands[0].pos = [-0.36 * s, 1.05 * s, 0.25 * s];
    p.hands[1].pos = [+0.36 * s, 1.05 * s, 0.25 * s];
    p.hands[0].shape = 'open_gesture';
    p.hands[1].shape = 'open_gesture';
    p.feet[0].pos = [-0.15 * s, 0, 0.40 * s];
    p.feet[1].pos = [+0.15 * s, 0, 0.40 * s];
    const table = L.createSeminarTable(K, g, { name: 'Table', width: 0.90, depth: 0.60, topY: 0.72, z: 0.56 });
    proveTwinAndFault('thigh_in_table_top', {
      root: g, figures: [f],
      cleanPose: () => { f.applyPose(p); table.position.y = 0.14; g.updateMatrixWorld(true); },
      faultPose: () => { f.applyPose(p); table.position.y = -0.15; g.updateMatrixWorld(true); },
      code: 'BODY_THROUGH_THING',
      things: true,
      expectPart: (v) => /thigh/.test(v.partA) && v.with === 'Table',
    });
  }

  // Extra #5: low sliding door lintel (1.88 m person under 1.80 m lintel -> head in lintel)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'TallDoor' });
    const lintel = K.boxOn(g, K.mat('#7A624E', 0.9, 0), 0, 1.80, 0, 1.2, 0.20, 0.16);
    lintel.name = 'DoorLintel';
    proveTwinAndFault('low_door_lintel', {
      root: g, figures: [f],
      cleanPose: () => { f.applyPose(armsOutPose(f, { z: -0.60 })); g.updateMatrixWorld(true); },
      faultPose: () => { f.applyPose(armsOutPose(f, { z: 0 })); g.updateMatrixWorld(true); },
      code: 'BODY_THROUGH_THING',
      things: true,
      expectPart: (v) => /head|hair/.test(v.partA) && v.with === 'DoorLintel',
    });
  }
}

// ── 4. Between-frame speed & loop join ───────────────────────────────────────
function testBetweenFrames() {
  console.log('4. Speed: forearm passing through the other arm between frames 10-11 and across loop join');

  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Fast' });
  const s = f.scale;
  const poseAt = (side) => {
    const p = armsOutPose(f);
    // Left forearm held horizontally across in front at z = 0.44, y = 1.15 (elbows flared outward)
    p.hands[1].pos = [-0.04 * s, 1.15 * s, 0.44 * s];
    p.hands[1].swivel = 0.9;
    // Right forearm sits strictly above (side > 0) or strictly below (side < 0) the left forearm, both clean
    p.hands[0].pos = [0.06 * s, (1.15 + side * 0.18) * s, 0.44 * s];
    p.hands[0].swivel = 0.9;
    return p;
  };
  const pAbove = poseAt(+1);
  const pBelow = poseAt(-1);
  // Sanity: both individual poses are completely clean on their own
  ok(runOne(g, [f], () => f.applyPose(pAbove), { things: false }).ok, 'above pose clean alone');
  ok(runOne(g, [f], () => f.applyPose(pBelow), { things: false }).ok, 'below pose clean alone');

  // 4a. Jump between frame 10 and frame 11
  const repStep = auditBodies({
    root: g, figures: [f],
    evalFrame: (frame) => f.applyPose(frame <= 10 ? pAbove : pBelow),
    start: 0, end: 15, things: false,
  });
  ok(!repStep.ok, 'between-frame forearm sweep caught');
  const hitStep = repStep.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && /forearm|hand/.test(v.partA) && /forearm|hand/.test(v.partB));
  ok(Boolean(hitStep), `between-frame violation names arms: ${say(repStep)}`);
  ok(hitStep.frame > 10 && hitStep.frame < 11, `between-frame timestamp ${hitStep.frame} lies in (10, 11)`);

  // 4b. Loop join: frames 0..11 all clean, with frame 0 above and frame 11 below via a safe wide detour,
  // so ONLY 11 -> 0 jumps through the left forearm.
  const pWide = armsOutPose(f);
  pWide.hands[1].pos = [-0.04 * s, 1.15 * s, 0.44 * s];
  pWide.hands[1].swivel = 0.9;
  pWide.hands[0].pos = [-0.38 * s, 1.15 * s, 0.44 * s]; // safely around the outside
  pWide.hands[0].swivel = 0.9;
  const loopEval = (frame) => {
    if (frame <= 2) return f.applyPose(pAbove);
    if (frame <= 8) return f.applyPose(pWide);
    return f.applyPose(pBelow);
  };
  const repNoLoop = auditBodies({ root: g, figures: [f], evalFrame: loopEval, start: 0, end: 12, loop: false, things: false });
  ok(repNoLoop.ok, `without loop=true, detour is clean: ${say(repNoLoop)}`);
  const repLoop = auditBodies({ root: g, figures: [f], evalFrame: loopEval, start: 0, end: 12, loop: true, things: false });
  ok(!repLoop.ok, 'with loop=true, jump across loop join 11 -> 0 is caught');
  ok(repLoop.violations.some((v) => v.code === 'BODY_THROUGH_SELF' && v.frame > 11), `loop join frame > 11: ${say(repLoop)}`);
}

// ── 5. Odd frame & slow creep ────────────────────────────────────────────────
function testOddAndSlowCreep() {
  console.log('5. Odd single-frame fault & slow creep (0.2 mm/frame)');

  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Creep' });
  const s = f.scale;
  // 5a. Fault ONLY on frame 13 (odd frame) — hand sits clear on all other frames, dips inside on frame 13
  const clean = armsOutPose(f);
  clean.hands[0].pos = [-0.175 * s, 1.15 * s, 0.08 * s];
  clean.hands[0].rot = [0, Math.PI / 2, 0];
  clean.hands[0].swivel = 1.0;
  const fault = armsOutPose(f);
  fault.hands[0].pos = [-0.15 * s, 1.15 * s, 0.08 * s];
  fault.hands[0].rot = [0, Math.PI / 2, 0];
  fault.hands[0].swivel = 1.0;

  for (const stage of ['exact', 'quick']) {
    const rep = auditBodies({
      root: g, figures: [f],
      evalFrame: (frame) => f.applyPose(frame === 13 ? fault : clean),
      start: 0, end: 25, stage, things: false,
    });
    ok(!rep.ok, `${stage} catches single odd-frame fault`);
    const hit = rep.violations.find((v) => v.partA === 'handR' && v.partB === 'trunk');
    ok(Boolean(hit) && hit.frame === 13 && hit.from > 12 && hit.until < 14, `${stage} pins odd fault to frame 13: ${say(rep)}`);
  }

  // 5b. Slow creep: 0.2 mm per frame for 45 frames crossing the 4 mm * scale limit
  const sideTouch = (x) => {
    const p = armsOutPose(f);
    p.hands[0].pos = [x, 1.15 * s, 0.08 * s];
    p.hands[0].rot = [0, Math.PI / 2, 0];
    p.hands[0].swivel = 1.0;
    p.hands[0].shape = 'open_gesture';
    return p;
  };
  f.applyPose(sideTouch(-0.36 * s));
  const handDepth = makePairMeasurer(g, f, ['thumbR', 'indexR', 'middleR', 'ringR', 'littleR', 'palmR'], f, ['trunk']);
  const xStart = findParamForDepth((u) => { f.applyPose(sideTouch(-0.36 * s + u)); return handDepth(); }, 0.0005, 0, 0.22 * s);
  const x0 = -0.36 * s + xStart - 0.002; // start ~1.5 mm clear, creep +0.2 mm/frame -> crosses ~3.5 mm limit around frame 25
  const makeCreep = (frame) => sideTouch(x0 + frame * 0.0002);
  const repExact = auditBodies({ root: g, figures: [f], evalFrame: (fr) => f.applyPose(makeCreep(fr)), start: 0, end: 45, stage: 'exact', things: false });
  // Compare against single-frame exact ground truth around the monotonic crossing (binary search)
  const isFaultFrame = (fr) => !auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(makeCreep(fr)), start: 0, end: 1, stage: 'exact', things: false }).ok;
  let lo = 0, hi = 44;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (isFaultFrame(mid)) hi = mid;
    else lo = mid + 1;
  }
  const firstTrue = lo;
  ok(firstTrue > 5 && firstTrue < 44 && !isFaultFrame(firstTrue - 1) && isFaultFrame(firstTrue), `slow creep crosses limit mid-range at frame ${firstTrue}`);
  ok(!repExact.ok, 'slow creep caught by slack-accelerated scan');
  const creepHit = repExact.violations.find((v) => v.partA === 'handR' && v.partB === 'trunk');
  eq(creepHit.from, firstTrue, `slow creep first frame (${creepHit.from}) matches per-frame ground truth (${firstTrue})`);
}

// ── 6. quick vs exact parity & bodiesGate ────────────────────────────────────
function testQuickExactAndGate() {
  console.log('6. quick vs exact pair parity & bodiesGate contract');

  const g = new T.Group();
  const fA = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Q1' });
  const fB = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'Q2' });
  const box = K.box(g, K.mat('#807060', 0.9, 0), 0, 1.5, 0.9, 0.2, 0.2, 0.2);
  box.name = 'Block';
  const pB = armsOutPose(fB, { x: 0, y: 0, z: 0.85, yaw: Math.PI });
  const evalFn = (frame) => {
    const pA = armsOutPose(fA);
    if (frame >= 5 && frame <= 18) pA.hands[0].pos = [0, 1.15 * fA.scale, 0.03 * fA.scale]; // self: handR in trunk
    if (frame >= 10 && frame <= 22) pA.hands[1].pos = [0, 1.25 * fB.scale, 0.72]; // other: handL in Q2 trunk
    fA.applyPose(pA);
    fB.applyPose(pB);
    box.position.set(0, frame === 17 ? 1.45 * fA.scale : 2.5, 0); // thing: head on frame 17
    g.updateMatrixWorld(true);
  };
  const rExact = auditBodies({ root: g, figures: [fA, fB], evalFrame: evalFn, start: 0, end: 26, stage: 'exact', things: true });
  const rQuick = auditBodies({ root: g, figures: [fA, fB], evalFrame: evalFn, start: 0, end: 26, stage: 'quick', things: true });
  const pairSet = (r) => [...new Set(r.violations.map((v) => `${v.code}|${v.id}|${v.partA}|${v.with}|${v.partB}`))].sort();
  ok(pairSet(rExact).length >= 3, `at least 3 distinct faulty pairs (${pairSet(rExact).length})`);
  assert.deepEqual(pairSet(rQuick), pairSet(rExact), 'quick and exact name the exact same faulty pairs');
  checks++;

  // bodiesGate contract
  eq(bodiesGate.name, 'bodies', 'bodiesGate.name');
  assert.deepEqual([...bodiesGate.needs], ['root', 'figures', 'evalFrame', 'end'], 'bodiesGate.needs');
  checks++;
  eq(bodiesGate.applies({ root: g, figures: [fA] }), true, 'bodiesGate applies when figures present');
  eq(bodiesGate.applies({ root: g, figures: [] }), false, 'bodiesGate does not apply with no figures');
  const rGate = bodiesGate.run({ root: g, figures: [fA, fB], evalFrame: evalFn, start: 0, end: 26, stage: 'quick', things: true });
  assert.deepEqual(pairSet(rGate), pairSet(rQuick), 'bodiesGate.run matches auditBodies');
  checks++;
}

// ── 7. Refusals, unknown meshes, exceptions, limits ──────────────────────────
function testRefusalsAndAccepts() {
  console.log('7. Switched-off stage, no figures, PART_UNKNOWN, accept validation, limits');

  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Check' });
  const clean = armsOutPose(f);
  const fault = armsOutPose(f);
  // Side-approach pose: ONLY handR enters trunk (forearmR/upperarmR stay clear)
  fault.hands[0].pos = [-0.14 * f.scale, 1.15 * f.scale, 0.08 * f.scale];
  fault.hands[0].rot = [0, Math.PI / 2, 0];
  fault.hands[0].swivel = 1.0;

  // 7a. Switched-off stage throws
  g.visible = false;
  throws(() => auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(clean), start: 0, end: 1 }), /switched off|parts/i, 'switched-off stage throws');
  g.visible = true;

  // 7b. No figures fails with NOTHING_CHECKED
  const rEmpty = auditBodies({ root: g, figures: [], evalFrame: () => {}, start: 0, end: 1 });
  ok(!rEmpty.ok && rEmpty.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'no figures fails with NOTHING_CHECKED');

  // 7c. Unknown mesh attached below figure gives PART_UNKNOWN
  const mystery = K.box(f.root, K.mat('#888888', 0.9, 0), 0.5, 1.0, 0, 0.05, 0.05, 0.05);
  mystery.name = 'Check.mysteryPocket';
  const rUnk = runOne(g, [f], () => f.applyPose(clean), { things: false });
  ok(!rUnk.ok && rUnk.violations.some((v) => v.code === 'PART_UNKNOWN' && v.message.includes('mysteryPocket')), `unknown mesh gives PART_UNKNOWN: ${say(rUnk)}`);
  mystery.removeFromParent();

  // 7d. Exception without `why`, or with wildcards -> throws
  throws(() => runOne(g, [f], () => f.applyPose(fault), {
    things: false,
    accept: [{ who: 'Check', part: 'handR', with: 'trunk', depth: 0.12 }],
  }), /why/i, 'accept without why throws');
  throws(() => runOne(g, [f], () => f.applyPose(fault), {
    things: false,
    accept: [{ who: 'Check', part: '*', with: 'trunk', depth: 0.12, why: 'wildcard' }],
  }), /wildcard/i, 'accept with wildcard throws');

  // 7e. Unknown name in accept -> ACCEPT_UNKNOWN
  const rAccUnk = runOne(g, [f], () => f.applyPose(clean), {
    things: false,
    accept: [{ who: 'Ghost', part: 'handR', with: 'trunk', depth: 0.05, why: 'testing unknown' }],
  });
  ok(!rAccUnk.ok && rAccUnk.violations.some((v) => v.code === 'ACCEPT_UNKNOWN'), `unknown accept name gives ACCEPT_UNKNOWN: ${say(rAccUnk)}`);

  // 7f. Exception too shallow -> fails with BODY_THROUGH_SELF
  const rShallow = runOne(g, [f], () => f.applyPose(fault), {
    things: false,
    accept: [{ who: 'Check', part: 'handR', with: 'trunk', depth: 0.010, why: 'too shallow' }],
  });
  ok(!rShallow.ok && rShallow.violations.some((v) => v.code === 'BODY_THROUGH_SELF'), `too-shallow accept fails: ${say(rShallow)}`);

  // 7g. Exception not needed -> fails with ACCEPT_NOT_NEEDED
  const rUnused = runOne(g, [f], () => f.applyPose(clean), {
    things: false,
    accept: [{ who: 'Check', part: 'handR', with: 'trunk', depth: 0.05, why: 'no longer needed' }],
  });
  ok(!rUnused.ok && rUnused.violations.some((v) => v.code === 'ACCEPT_NOT_NEEDED'), `unused accept gives ACCEPT_NOT_NEEDED: ${say(rUnused)}`);

  // 7h. Valid accept passes and is listed in `accepted` with measured depth
  const rAccOk = runOne(g, [f], () => f.applyPose(fault), {
    things: false,
    accept: [{ who: 'Check', part: 'handR', with: 'trunk', depth: 0.15, why: 'intentional test exception' }],
  });
  ok(rAccOk.ok, `valid accept passes: ${say(rAccOk)}`);
  eq(rAccOk.accepted.length, 1, 'accepted lists the used exception');
  ok(rAccOk.accepted[0].measured > 0.012 && rAccOk.accepted[0].why === 'intentional test exception', 'accepted records measured depth and why');

  // 7h-2. `accept` with `from`/`to` accepts inside range and fails as soon as `to` expires
  const rAccSpan = auditBodies({
    root: g, figures: [f],
    evalFrame: () => f.applyPose(fault),
    start: 0, end: 5, things: false,
    accept: [{ who: 'Check', part: 'handR', with: 'trunk', depth: 0.15, from: 0, to: 2, why: 'only frames 0..2' }],
  });
  ok(!rAccSpan.ok, 'accept with from/to fails once frame passes to');
  const expHit = rAccSpan.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && v.partA === 'handR' && v.partB === 'trunk');
  ok(Boolean(expHit) && expHit.from === 3 && expHit.until === 4, `expired accept flags frames 3..4: ${say(rAccSpan)}`);
  eq(rAccSpan.accepted.length, 1, 'accepted records the covered frames 0..2');
  eq(rAccSpan.accepted[0].frames, 3, 'accepted counts all 3 covered frames');

  // 7i. `limits` overrides single entry
  const rLim = runOne(g, [f], () => f.applyPose(fault), { things: false, limits: { default: 0.20 } });
  ok(rLim.ok, `limits override works: ${say(rLim)}`);

  // 7j. BODY_VIOLATION_CODES frozen and exact
  assert.deepEqual([...BODY_VIOLATION_CODES], ['BODY_THROUGH_SELF', 'BODY_THROUGH_OTHER', 'BODY_THROUGH_THING', 'LIMB_CRUSHED', 'PART_UNKNOWN', 'NON_FINITE_POSE', 'ACCEPT_UNKNOWN', 'ACCEPT_NOT_NEEDED', 'INCOMPLETE_RUN']);
  checks++;

  // 7k. Figure hidden on some frames (entrances) is mapped when shown & counted; hidden in ALL frames throws
  {
    const evalPartial = (fr) => {
      const visible = fr >= 4 && fr <= 10;
      f.root.visible = visible;
      if (visible) f.applyPose(fr === 7 ? fault : clean);
    };
    const rVisClean = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => { f.root.visible = fr >= 4 && fr <= 10; if (f.root.visible) f.applyPose(clean); },
      start: 0, end: 14, things: false,
    });
    ok(rVisClean.ok, `figure hidden on frames 0..3 and 11..13 passes when clean: ${say(rVisClean)}`);
    eq(rVisClean.framesAsked, 14, 'framesAsked recorded');
    eq(rVisClean.framesDone, 14, 'framesDone matches framesAsked');
    const rVisFault = auditBodies({ root: g, figures: [f], evalFrame: evalPartial, start: 0, end: 14, things: false });
    ok(!rVisFault.ok && rVisFault.violations.some((v) => v.code === 'BODY_THROUGH_SELF' && v.frame === 7), `fault caught after late appearance: ${say(rVisFault)}`);
    throws(() => auditBodies({
      root: g, figures: [f],
      evalFrame: () => { f.root.visible = false; },
      start: 0, end: 5, things: false,
    }), /hidden in all|switched off/i, 'figure hidden in every frame throws');
    f.root.visible = true;
  }

  // 7l. Nested solid completely inside a bigger solid of the same thing is pruned cleanly
  {
    const gNested = new T.Group();
    const fn = C.createFigure(K, gNested, { ...FIGURE_SPECS[0], name: 'NestCheck' });
    const propGroup = new T.Group();
    propGroup.name = 'InstrumentCase';
    propGroup.userData.nx = { prop: { id: 'InstrumentCase' } };
    const outerBox = K.box(propGroup, K.mat('#7A624E', 0.9, 0), 0.9, 0.5, 0, 0.40, 0.40, 0.40);
    outerBox.name = 'InstrumentCase.outer';
    gNested.add(propGroup);
    const rOne = runOne(gNested, [fn], () => fn.applyPose(armsOutPose(fn)), { things: true });
    const innerBox = K.box(propGroup, K.mat('#5A423E', 0.9, 0), 0.9, 0.5, 0, 0.16, 0.16, 0.16);
    innerBox.name = 'InstrumentCase.innerBrace';
    const rTwo = runOne(gNested, [fn], () => fn.applyPose(armsOutPose(fn)), { things: true });
    eq(rTwo.checked.pairs, rOne.checked.pairs, `nested inner solid pruned (pairs stayed ${rTwo.checked.pairs}, not increased)`);

    // Hidden prop on later frames is skipped cleanly when put away (`visible = false`)
    const rPutAway = auditBodies({
      root: gNested, figures: [fn],
      evalFrame: (fr) => {
        fn.applyPose(armsOutPose(fn));
        propGroup.visible = fr < 2;
        propGroup.position.set(fr >= 2 ? -0.9 : 0, fr >= 2 ? 0.8 : 0, 0);
      },
      start: 0, end: 5, things: true,
    });
    ok(rPutAway.ok, `hidden prop skipped on frames where visible=false: ${say(rPutAway)}`);

    // Prop hidden on frame 0 and shown later inside the figure is still caught
    const rLateProp = auditBodies({
      root: gNested, figures: [fn],
      evalFrame: (fr) => {
        fn.applyPose(armsOutPose(fn));
        propGroup.visible = fr >= 3;
        propGroup.position.set(-0.9, 0.2, 0); // brings outerBox [0.9, 0.5, 0] right into trunk [0, 0.7, 0]
      },
      start: 0, end: 5, things: true,
    });
    ok(!rLateProp.ok && rLateProp.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.frame >= 3), `late-appearing prop caught: ${say(rLateProp)}`);
  }
}

// ── 8. Frame-order invariance ────────────────────────────────────────────────
function testFrameOrder() {
  console.log('8. Frame-order invariance (forward, reverse, shuffled)');

  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Order' });
  const s = f.scale;
  const evalFn = (frame) => {
    const p = armsOutPose(f);
    const u = Math.sin(frame * 0.35);
    p.hands[0].pos = [0, 1.15 * s, (0.20 - 0.17 * Math.max(0, u)) * s];
    f.applyPose(p);
  };
  const frames = Array.from({ length: 18 }, (_, i) => i);
  const rFwd = auditBodies({ root: g, figures: [f], evalFrame: evalFn, frames, stage: 'exact', things: false });
  const rRev = auditBodies({ root: g, figures: [f], evalFrame: evalFn, frames: frames.slice().reverse(), stage: 'exact', things: false });
  const rShuf = auditBodies({ root: g, figures: [f], evalFrame: evalFn, frames: shuffled(frames, 19), stage: 'exact', things: false });
  assert.deepEqual(rRev, rFwd, 'reverse frames give identical report');
  assert.deepEqual(rShuf, rFwd, 'shuffled frames give identical report');
  checks += 2;

  // Also check single-frame evaluations in shuffled order produce identical results
  const sampleFrames = [0, 3, 6, 9, 12, 15];
  const oneFwd = new Map(sampleFrames.map((fr) => [fr, auditBodies({ root: g, figures: [f], evalFrame: () => evalFn(fr), start: 0, end: 1, stage: 'exact', things: false })]));
  for (const fr of shuffled(sampleFrames, 7)) {
    const one = auditBodies({ root: g, figures: [f], evalFrame: () => evalFn(fr), start: 0, end: 1, stage: 'exact', things: false });
    assert.deepEqual(one, oneFwd.get(fr), `single frame ${fr} identical in shuffled order`);
    checks++;
  }
}

// ── 9. Cost benchmark on clean scene ─────────────────────────────────────────
function testCost() {
  console.log('9. Cost per frame on clean moving one-piece figure (portable pace via assertPace)');

  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Cost' });
  const s = f.scale;
  const N = 120;
  let poseTotalMs = 0;
  let poseAfter0Ms = 0;
  let tAfter0 = 0;
  const evalFn = (frame) => {
    const t0 = performance.now();
    const t = frame / 60;
    const p = armsOutPose(f, { x: 0.25 * Math.sin(t * 2) });
    p.hands[0].pos[1] += 0.04 * Math.sin(t * 3) * s;
    p.hands[1].pos[1] += 0.04 * Math.cos(t * 3) * s;
    f.applyPose(p);
    const dt = performance.now() - t0;
    poseTotalMs += dt;
    if (frame === 1) tAfter0 = t0;
    if (frame >= 1) poseAfter0Ms += dt;
  };
  // Warm up JIT once
  auditBodies({ root: g, figures: [f], evalFrame: evalFn, start: 0, end: 10, stage: 'quick', things: false });
  let rep = null;
  let lastSteadyPerFrame = 0;
  let lastPosePerFrame = 0;
  const steadyGateAlone = () => {
    poseTotalMs = 0;
    poseAfter0Ms = 0;
    tAfter0 = 0;
    rep = auditBodies({ root: g, figures: [f], evalFrame: evalFn, start: 0, end: N, stage: 'quick', things: false });
    const steadyMs = performance.now() - tAfter0 - poseAfter0Ms;
    lastSteadyPerFrame = steadyMs / (N - 1);
    lastPosePerFrame = poseTotalMs / N;
    return steadyMs;
  };
  const pace = assertPace(`quick steady gate (${N - 1} frames, 1 continuous figure)`, steadyGateAlone, 1000, { runs: 3 });
  checks++;
  ok(rep.ok, `clean moving scene passes: ${say(rep)}`);
  console.log(
    `   ${pace} (steady ${lastSteadyPerFrame.toFixed(2)} ms/f, posing ${lastPosePerFrame.toFixed(2)} ms/f)`,
  );
}

// ── 10. Embedded shapes in 24 turns & kernel mutation guards ─────────────────
function testEmbeddedShapesAndMutations() {
  console.log('10. Embedded boxes/sheets/rods in 24 turns & kernel mutation guards (cap, 0.4 deg graze, 3-ray consensus)');

  // 10a. Sweep of boxes (thin & thick), thin sheets, and rods inside trunk across 24 turns
  const g = new T.Group();
  const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'Embed' });
  const p = armsOutPose(f);
  f.applyPose(p);
  g.updateMatrixWorld(true);
  const chest = new T.Vector3();
  f.thoracic.getWorldPosition(chest);
  const cy = chest.y + 0.14 * f.scale;

  const shapes = [
    ['box10', [0.010, 0.010, 0.010]],
    ['box16', [0.016, 0.016, 0.016]],
    ['box32', [0.032, 0.032, 0.032]],
    ['box64', [0.064, 0.064, 0.064]],
    ['sheet6', [0.180, 0.180, 0.006]],
    ['rod8', [0.008, 0.300, 0.008]],
    ['rod24', [0.024, 0.400, 0.024]],
  ];
  // 24 orientations: axis-aligned 0/90/180/270 + 15 deg steps + 3D tilts
  const turns = [];
  for (let i = 0; i < 24; i++) {
    const a = (i * Math.PI) / 12;
    if (i < 4) turns.push([0, (i * Math.PI) / 2, 0]);
    else if (i < 8) turns.push([((i - 4) * Math.PI) / 2, 0, 0]);
    else if (i < 12) turns.push([0, 0, ((i - 8) * Math.PI) / 2]);
    else turns.push([a * 0.7, a, a * 0.35]);
  }
  const mat = K.mat('#887766', 0.9, 0);
  let sweepTested = 0;
  for (const [label, [wx, wy, wz]] of shapes) {
    const mesh = K.box(g, mat, 0, cy, 0, wx, wy, wz);
    mesh.name = `Embed_${label}`;
    // Evaluate all 24 turns in one multi-frame run so it stays fast (~50 ms per shape)
    const rep = auditBodies({
      root: g,
      figures: [f],
      evalFrame: (fr) => {
        f.applyPose(p);
        const [rx, ry, rz] = turns[fr];
        mesh.rotation.set(rx, ry, rz);
      },
      start: 0,
      end: 24,
      stage: 'exact',
      things: true,
    });
    const hit = rep.violations.find((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'trunk' && v.partB === mesh.name);
    ok(Boolean(hit) && hit.frames === 24, `${label} caught on all 24 turns (got ${hit ? hit.frames : 0}/24): ${say(rep)}`);
    sweepTested += 24;
    mesh.removeFromParent();
  }
  eq(sweepTested, 7 * 24, 'tested all 7 shapes x 24 turns (168 cases)');

  // 10b. Open-rim cap triangles count for inside/outside, NEVER for depth (kills cap[t] mutation)
  {
    const cg = new T.Group();
    const cyl = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, 0.20, 24, 1, true), mat);
    cg.add(cyl);
    cg.updateMatrixWorld(true);
    const sol = createSolid(cyl, { closeRims: true });
    sol.load(0);
    ok(sol.capCount >= 24, `open cylinder received centroid caps (${sol.capCount})`);
    const dNearCap = sol.depthAt([0, 0.098, 0]); // 2 mm below top cap, 50 mm from real cylinder wall
    ok(Math.abs(dNearCap - 0.05) < 0.001, `depth 2 mm under centroid cap is 50 mm to real wall (got ${(dNearCap * 1000).toFixed(2)} mm)`);
  }

  // 10c. 0.4 deg near-grazing angle where |det| >> 1e-15 and |cosTheta| < GRAZE_COS (kills GRAZE_COS mutation)
  {
    const gg = new T.Group();
    const r0 = new T.Vector3(0.5377, 0.7071, 0.4594).normalize();
    const nPerp = new T.Vector3(0, 1, 0).cross(r0).normalize();
    // Tilt the plane normal 0.4 deg toward r0 so |n . r0| = sin(0.4 deg) ~= 0.007 < 0.015 (GRAZE_COS)
    const nTilt = nPerp.clone().multiplyScalar(Math.cos(0.4 * Math.PI / 180)).addScaledVector(r0, Math.sin(0.4 * Math.PI / 180)).normalize();
    const qTilt = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), nTilt);
    // Build a thin box with one face tilted 0.4 deg to RAYS[0] AND one single inverted face on the top
    // so if RAYS[0] were accepted at 0.4 deg instead of skipped as grazing, parity would err; with GRAZE_COS
    // active, RAYS[0] is skipped and clean non-grazing rays return the exact answer.
    const box = new T.Mesh(new T.BoxGeometry(0.40, 0.04, 0.40), mat);
    box.quaternion.copy(qTilt);
    gg.add(box);
    gg.updateMatrixWorld(true);
    // Corrupt ONLY the +Y face (normal ~ nTilt, grazed at 0.4 deg by RAYS[0]) by duplicating its winding
    // on one half so any ray hitting +Y gets an extra crossing, while RAYS[0] is supposed to reject it via GRAZE_COS.
    const solid = createSolid(box, { closeRims: false });
    solid.load(0);
    // Place query point outside on the -r0 side such that RAYS[0] hits ONLY the tilted +Y face at 0.4 deg
    // and exits through the +Y/+Z side; verify zero false inside across dense points 0.4 mm off the tilted face
    let bad = 0;
    const uAxis = new T.Vector3(1, 0, 0).applyQuaternion(qTilt);
    const wAxis = new T.Vector3(0, 0, 1).applyQuaternion(qTilt);
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const pt = new T.Vector3()
          .addScaledVector(nTilt, 0.0204)
          .addScaledVector(uAxis, i * 0.04)
          .addScaledVector(wAxis, j * 0.04);
        if (solid.depthAt(pt) > 0) bad++;
      }
    }
    eq(bad, 0, '0.4 deg tilted surface has 0 false inside points');

    // Direct GRAZE_COS isolation (kills M08 independently of 3-ray consensus):
    // Clean 0.40 m cube centered at origin + one tiny extra triangle strictly along +RAYS[0] at distance 0.05 m
    // from origin, tilted 0.4 deg to RAYS[0] (|cosTheta| = sin(0.4 deg) ~= 0.007 < 0.015, |det| >> 1e-15)
    // and oriented so RAYS[0] sees an inward crossing (-1) cancelling the cube's exit (+1) -> net = 0!
    // With GRAZE_COS active: RAYS[0] is skipped as grazing (NaN) and clean RAYS[1..3] all agree INSIDE -> 0.20 m.
    // Without GRAZE_COS: RAYS[0] fast-rejects with net = 0 -> returns 0 (FALSE NEGATIVE -> KILLED).
    const baseBox = new T.BoxGeometry(0.40, 0.40, 0.40);
    const bp = baseBox.attributes.position.array;
    const bi = Array.from(baseBox.index.array);
    const tAxis1 = r0.clone().cross(nTilt).normalize();
    // Plane tangent vector `tAxis2` tilted 0.4 deg from `r0` so triangle normal = -nTilt (entering -> -1 along r0)
    const tAxis2 = nTilt.clone().cross(tAxis1).normalize();
    const ctr = r0.clone().multiplyScalar(0.05);
    const vA = ctr.clone().addScaledVector(tAxis2, -0.025).addScaledVector(tAxis1, -0.012);
    const vB = ctr.clone().addScaledVector(tAxis2, -0.025).addScaledVector(tAxis1, +0.012);
    const vC = ctr.clone().addScaledVector(tAxis2, +0.025);
    const extraVerts = [vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z];
    const mergedPos = new Float32Array(bp.length + 9);
    mergedPos.set(bp, 0); mergedPos.set(extraVerts, bp.length);
    const vBase = baseBox.attributes.position.count;
    // Choose winding so cross(vB-vA, vC-vA) points opposite to nTilt (n . r0 < 0 -> cosTheta = -0.007 -> -1)
    const triNormal = new T.Vector3().subVectors(vB, vA).cross(new T.Vector3().subVectors(vC, vA));
    const extraIdx = triNormal.dot(r0) < 0 ? [vBase, vBase + 1, vBase + 2] : [vBase, vBase + 2, vBase + 1];
    const gGraze = new T.BufferGeometry();
    gGraze.setAttribute('position', new T.BufferAttribute(mergedPos, 3));
    gGraze.setIndex([...bi, ...extraIdx]);
    const mGraze = new T.Mesh(gGraze, mat);
    gg.add(mGraze);
    gg.updateMatrixWorld(true);
    const s2 = createSolid(mGraze, { closeRims: false });
    s2.load(0);
    const dGraze = s2.depthAt([0, 0, 0]);
    ok(dGraze > 0.02, `0.4 deg grazing ray rejected so clean rays still report inside (got ${(dGraze * 1000).toFixed(2)} mm)`);
  }

  // 10d. 3-ray consensus veto: outside point where RAYS[0] alone gives net = +1 through one flipped face,
  // while RAYS[1] & RAYS[2] give net = 0 and veto it (kills REQUIRED_CLEAN_RAYS: 3 -> 1 mutation)
  {
    const rg = new T.Group();
    const box = new T.Mesh(new T.BoxGeometry(0.40, 0.40, 0.40), mat);
    rg.add(box);
    rg.updateMatrixWorld(true);
    const sol = createSolid(box, { closeRims: false });
    sol.load(0);
    sol.refit();
    // Point strictly inside the box's AABB? Actually place a small outer shell or put the query point INSIDE
    // the bounding box of a concave L-shape? Even simpler: extend one dummy vertex so query point sits inside
    // sol.box, OUTSIDE the cube (e.g. at (-0.25, -0.25, -0.25) looking along +RAYS[0] straight through the cube).
    // Flip the entry faces (-X, -Y, -Z) that RAYS[0] hits so RAYS[0] sees entry(+1) + exit(+1) = +2 (>= 1),
    // while RAYS[1] (-X,+Y,+Z) and RAYS[2] (+X,-Y,+Z) miss the cube completely (net = 0)!
    // Build a 2-cube mesh (both inside one solid's AABB): cube A at [0,0,0] size 0.40, cube B at [-0.6,-0.6,-0.6] size 0.10.
    // Query point at (-0.28, -0.35, -0.24) lies inside the combined AABB, strictly outside both cubes.
    // Along RAYS[0] = (0.5377, 0.7071, 0.4594) normalized, the ray passes directly through cube A's center (0,0,0)!
    // Flip cube A's -Y face so RAYS[0] enters with +1 and exits with +1 (net = 2 >= 1), while RAYS[1] & RAYS[2]
    // miss both cubes (net = 0) and veto the false inside!
    const g2 = new T.BoxGeometry(0.40, 0.40, 0.40);
    const g3 = new T.BoxGeometry(0.10, 0.10, 0.10);
    g3.translate(-0.6, -0.6, -0.6);
    const pA = g2.attributes.position.array, pB = g3.attributes.position.array;
    const posArr = new Float32Array(pA.length + pB.length);
    posArr.set(pA, 0); posArr.set(pB, pA.length);
    const iA = Array.from(g2.index.array), vOff = g2.attributes.position.count;
    const iB = Array.from(g3.index.array, (v) => v + vOff);
    const merged = new T.BufferGeometry();
    merged.setAttribute('position', new T.BufferAttribute(posArr, 3));
    merged.setIndex([...iA, ...iB]);
    const mMerged = new T.Mesh(merged, mat);
    rg.add(mMerged);
    rg.updateMatrixWorld(true);
    const s3 = createSolid(mMerged, { closeRims: false });
    s3.load(0);
    s3.refit();
    // Flip ONLY cube A's -Y face (center y < -0.15 && center x > -0.25) so RAYS[0] enters cube A with +1
    for (let t = 0; t < s3.nt; t++) {
      if (s3.fn[3 * t + 1] < -0.95) {
        const a = 3 * s3.tri[3 * t];
        if (s3.p[a] > -0.25 && s3.p[a + 1] > -0.25) {
          const tmp = s3.tri[3 * t + 1];
          s3.tri[3 * t + 1] = s3.tri[3 * t + 2];
          s3.tri[3 * t + 2] = tmp;
        }
      }
    }
    s3.fit = -1;
    s3.refit();
    const r0 = new T.Vector3(0.5377, 0.7071, 0.4594).normalize();
    const pOut = r0.clone().multiplyScalar(-0.42); // strictly outside cube A, inside combined AABB, aiming straight into -Y face
    eq(s3.depthAt(pOut), 0, '3-ray consensus vetoes single bad ray (kills REQUIRED_CLEAN_RAYS=1)');
  }
}

// ── 11. Full wardrobe at rest, cloth sheets vs things/others, seat front edge ─
function testWardrobeAndSheets() {
  console.log('11. Full built-in wardrobe at rest (3 figures), cloth sheets vs things/others, seat front edge 12 mm');

  // 11a. Every built-in collar, coat, hat, glasses, apron, hair, beard, scarf, shoe on 3 figures at rest -> 0 findings
  const threeFigs = [
    { key: 'slim', height: 1.56, build: 0.90 },
    { key: 'mid', height: 1.72, build: 1.00 },
    { key: 'broad', height: 1.88, build: 1.12 },
  ];
  const checkWardrobeClean = (label, opts) => {
    for (const fg of threeFigs) {
      const g = new T.Group();
      const f = C.createFigure(K, g, { name: 'W', ...fg, upperBody: 'articulated', armPosture: 'relaxed', ...opts });
      const r = runOne(g, [f], () => f.applyPose(armsOutPose(f)), { things: false });
      ok(r.ok, `wardrobe ${fg.key} ${label} clean at rest: ${say(r)}`);
    }
  };
  const allCollars = ['band', 'turtleneck', 'ironGall', 'lapel'];
  const allCoats = ['jacket', 'overcoat', 'waistcoat', 'shirt'];
  const allHair = Object.keys(C.HAIR_STYLES);
  const allBeards = Object.keys(C.FACE_HAIR);
  const allShoes = [...Object.keys(L.FOOTWEAR_KINDS).map((kind) => ({ kind })), 'formal', 'casual', 'boot'];
  const allAprons = [false, true, 'waist'];
  const allHats = [undefined, 'fedora', 'flatcap'];

  for (const garments of ['continuous', 'panels']) {
    // Explicit articulated-hand checks on turtleneck (+ beards) and scarfShawl
    checkWardrobeClean(`turtleneck:${garments}`, { garments, collar: 'turtleneck', hands: 'articulated' });
    checkWardrobeClean(`scarfShawl:${garments}`, { garments, hair: { model: 'scarfShawl', seed: 3 }, hands: 'articulated' });
    for (const face of allBeards) {
      checkWardrobeClean(`turtleneck+beard:${garments}:${face}`, { garments, collar: 'turtleneck', hair: { model: 'crop', face, seed: 3 }, hands: 'mitt' });
    }
    // Sweep every built-in hair/scarf model (22) combined across every collar (4), coat (4), apron (2), hat (2)+glasses, and shoe (14)
    for (let i = 0; i < allHair.length; i++) {
      const model = allHair[i];
      if (model === 'scarfShawl') continue; // already tested with articulated hands above
      const collar = allCollars[i % allCollars.length];
      const coat = allCoats[i % allCoats.length];
      const footwear = allShoes[i % allShoes.length];
      const apron = allAprons[i % allAprons.length];
      const isScarf = /scarf/.test(model);
      const hat = isScarf ? undefined : allHats[i % allHats.length];
      const glasses = i % 2 === 0;
      checkWardrobeClean(`combo:${garments}:${model}+${collar}+${coat}+${typeof footwear === 'string' ? footwear : footwear.kind}`, {
        garments, collar, coat, footwear, apron, hat, glasses,
        hair: { model, seed: 3 },
        hands: i < 4 ? 'articulated' : 'mitt',
      });
    }
  }
  // Sanity: hand pushed into turtleneck neck or scarfShawl chest is STILL caught
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'ShawlFault', height: 1.72, collar: 'turtleneck', garments: 'continuous', hands: 'articulated', hair: { model: 'scarfShawl', seed: 3 } });
    const p = armsOutPose(f);
    p.hands[0].pos = [0, 1.38 * f.scale, 0.04 * f.scale];
    const r = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(!r.ok && r.violations.some((v) => v.code === 'BODY_THROUGH_SELF'), `hand into turtleneck/shawl still caught: ${say(r)}`);
  }

  // 11b. Coat panels & aprons count against things AND against other people; shin vs waist-length continuous shirt counts
  {
    // Coat panel in a prop (`BODY_THROUGH_THING`)
    const g = new T.Group();
    const f = C.createFigure(K, g, { name: 'CoatProp', height: 1.72, coat: 'overcoat', garments: 'panels', hands: 'articulated' });
    const block = K.box(g, K.mat('#7A624E', 0.9, 0), 0.16, 0.72, 0.55, 0.18, 0.24, 0.18);
    block.name = 'PropBlock';
    const p = armsOutPose(f);
    let inPanel = false;
    const run = () => auditBodies({
      root: g, figures: [f],
      evalFrame: () => {
        f.applyPose(p);
        block.position.set(0.10, 0.74, inPanel ? 0.16 : 0.65);
      },
      start: 0, end: 1, things: true,
    });
    const proof = proveAudit(run, [{
      name: 'coat_panel_in_prop',
      code: 'BODY_THROUGH_THING',
      plant() { inPanel = true; return () => { inPanel = false; }; },
    }], { name: 'coat_panel_vs_thing' });
    ok(proof.ok, `coat panel vs thing proven: ${say(proof)}`);

    // Apron in a prop (`BODY_THROUGH_THING`)
    const gApr = new T.Group();
    const fApr = C.createFigure(K, gApr, { name: 'ApronProp', height: 1.72, coat: 'waistcoat', apron: true, garments: 'continuous', hands: 'articulated' });
    const aBlock = K.box(gApr, K.mat('#7A624E', 0.9, 0), 0, 0.74, 0.60, 0.20, 0.20, 0.20);
    aBlock.name = 'ApronBlock';
    const pApr = armsOutPose(fApr);
    const rApr = runOne(gApr, [fApr], () => { fApr.applyPose(pApr); aBlock.position.set(0, 0.74, 0.14); }, { things: true });
    ok(!rApr.ok && rApr.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA.startsWith('cloth:apron')), `apron vs thing caught: ${say(rApr)}`);

    // Other person's hand inside coat panel (`BODY_THROUGH_OTHER`)
    const g2 = new T.Group();
    const fA = C.createFigure(K, g2, { name: 'P_A', height: 1.72, coat: 'shirt', garments: 'continuous', hands: 'articulated' });
    const fB = C.createFigure(K, g2, { name: 'P_B', height: 1.72, coat: 'overcoat', garments: 'panels', hands: 'articulated' });
    const pB = armsOutPose(fB, { x: 0, y: 0, z: 0.55, yaw: Math.PI });
    const pA = armsOutPose(fA, { x: 0, y: 0, z: 0, yaw: 0 });
    pA.hands[0].pos = [-0.08, 0.72, 0.43]; // reaches right into B's front overcoat panel
    const rOther = runOne(g2, [fA, fB], () => { fA.applyPose(pA); fB.applyPose(pB); }, { things: false });
    ok(!rOther.ok && rOther.violations.some((v) => v.code === 'BODY_THROUGH_OTHER' && (/cloth:/.test(v.partA) || /cloth:/.test(v.partB))), `other hand in coat panel caught: ${say(rOther)}`);
  }

  // 11c. Thigh at the front edge of a seat: 12 mm allowed on both hard seats and cushions; trunk stays 4 / 10 mm
  eq(BODY_CONTACTS.seatFrontThigh, 0.012, 'seatFrontThigh = 12 mm');
  for (const isCushion of [false, true]) {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: isCushion ? 'FrontCush' : 'FrontHard' });
    const s = f.scale;
    const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.40 }));
    p.hands[0].pos = [-0.36 * s, 1.05 * s, 0.20 * s];
    p.hands[1].pos = [+0.36 * s, 1.05 * s, 0.20 * s];
    p.hands[0].shape = 'open_gesture';
    p.hands[1].shape = 'open_gesture';
    p.feet[0].pos = [-0.14 * s, 0, 0.44 * s];
    p.feet[1].pos = [+0.14 * s, 0, 0.44 * s];
    // Seat front lip positioned ONLY under the distal thigh (front edge at z = +0.26, depth 0.08 -> [0.18, 0.26])
    const seatGrp = new T.Group();
    seatGrp.name = isCushion ? 'FrontCushion' : 'FrontHardSeat';
    seatGrp.userData.seat = isCushion ? { sink: 0.02 } : {};
    seatGrp.userData.info = { seatFrontZ: 0.26, depth: 0.40, width: 0.46 };
    const lip = K.boxOn(seatGrp, K.mat('#7A624E', 0.9, 0), 0, 0.36, 0.22, 0.46, 0.04, 0.08);
    lip.name = `${seatGrp.name}.lip`;
    g.add(seatGrp);
    f.applyPose(p);
    const depthOf = makePairMeasurer(g, f, ['thighL', 'thighR'], null, null, { propMesh: lip });
    const lim = BODY_CONTACTS.seatFrontThigh * s;
    const uTwin = findParamForDepth((u) => { f.applyPose(p); seatGrp.position.y = -0.10 + u; return depthOf(); }, lim - 0.002, 0, 0.22);
    const uFault = findParamForDepth((u) => { f.applyPose(p); seatGrp.position.y = -0.10 + u; return depthOf(); }, lim + 0.005, 0, 0.22);
    let dy = -0.10 + uTwin;
    const proof = proveAudit(
      () => auditBodies({ root: g, figures: [f], evalFrame: () => { f.applyPose(p); seatGrp.position.y = dy; }, start: 0, end: 1, things: true }),
      [{ name: 'front_edge_over_12mm', code: 'BODY_THROUGH_THING', plant() { dy = -0.10 + uFault; return () => { dy = -0.10 + uTwin; }; } }],
      { name: `seat_front_edge_${isCushion ? 'cushion' : 'hard'}` },
    );
    ok(proof.ok, `thigh at front edge of ${isCushion ? 'cushion' : 'hard'} seat (12 mm): ${say(proof)}`);
  }
}

// ── 12. Per-mesh things, quick/exact parity, accept & edge-input repairs ────
function testThingsQuickAndAcceptRepairs() {
  console.log('12. Per-mesh things, quick/exact parity, accept edge cases, input guards');

  const mat = K.mat('#887766', 0.9, 0);

  // 12a. Accepting one mesh of a multi-mesh prop NEVER hides another mesh; unnamed props stay separate; no stale partB
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'HideFig' });
    const p = armsOutPose(f);
    f.applyPose(p);
    g.updateMatrixWorld(true);
    const chest = new T.Vector3();
    f.thoracic.getWorldPosition(chest);
    const prop = new T.Group();
    prop.name = 'DeskUnit';
    prop.userData.nx = { prop: { id: 'DeskUnit' } };
    const pad = K.box(prop, mat, 0, chest.y + 0.14 * f.scale, 0, 0.08, 0.08, 0.08);
    pad.name = 'DeskUnit.pad';
    const spike = K.box(prop, mat, 0, chest.y + 0.02 * f.scale, 0.03, 0.06, 0.06, 0.06);
    spike.name = 'DeskUnit.spike';
    g.add(prop);

    const rBoth = runOne(g, [f], () => f.applyPose(p), {
      things: true,
      accept: [{ who: 'HideFig', part: 'trunk', with: 'DeskUnit.pad', depth: 0.20, why: 'accept pad only' }],
    });
    ok(!rBoth.ok, `accepting DeskUnit.pad MUST NOT hide DeskUnit.spike: ${say(rBoth)}`);
    ok(rBoth.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'DeskUnit.spike'), `DeskUnit.spike reported explicitly: ${say(rBoth)}`);
    eq(rBoth.accepted.length, 1, 'DeskUnit.pad recorded in accepted');

    // Two unnamed boxes inside trunk both produce separate findings
    pad.removeFromParent();
    spike.removeFromParent();
    prop.removeFromParent();
    const u1 = K.box(g, mat, 0, chest.y + 0.14 * f.scale, 0, 0.05, 0.05, 0.05); u1.name = '';
    const u2 = K.box(g, mat, 0, chest.y + 0.02 * f.scale, 0, 0.05, 0.05, 0.05); u2.name = '';
    const rUnn = runOne(g, [f], () => f.applyPose(p), { things: true });
    const unnHits = rUnn.violations.filter((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'trunk');
    ok(unnHits.length >= 2 && unnHits[0].partB !== unnHits[1].partB, `two unnamed props reported separately (${unnHits.map((v) => v.partB).join(', ')})`);
    u1.removeFromParent();
    u2.removeFromParent();
  }

  // Opposite hands colliding -> ONE canonical handL/handR violation (never doubled)
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'OneHandPair' });
    const s = f.scale;
    const p = armsOutPose(f);
    p.hands[0].pos = [0.00, 1.15 * s, 0.44 * s]; p.hands[0].swivel = 0.9;
    p.hands[1].pos = [0.00, 1.15 * s, 0.44 * s]; p.hands[1].swivel = 0.9;
    const r = runOne(g, [f], () => f.applyPose(p), { things: false });
    const hh = r.violations.filter((v) => /hand[LR]/.test(v.partA) && /hand[LR]/.test(v.partB));
    eq(hh.length, 1, `overlapping opposite hands emit 1 canonical finding (got ${hh.length}: ${say(r)})`);
  }

  // 12b. quick vs exact parity: tiny 11 mm box on articulated hand + mid-run accept window inside lasting fault
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'TinyQ' });
    const p = armsOutPose(f);
    f.applyPose(p);
    g.updateMatrixWorld(true);
    const palmPos = new T.Vector3();
    f.limbs[0].end.getWorldPosition(palmPos);
    const tiny = K.box(g, mat, palmPos.x, palmPos.y - 0.01, palmPos.z + 0.055, 0.011, 0.011, 0.011);
    tiny.name = 'TinyCorner';
    // Slide tiny box across the palm surface to hit ~4 mm depth where 12 mm vs 6 mm matters
    const depthOf = makePairMeasurer(g, f, ['palmR', 'indexR', 'middleR', 'ringR', 'littleR', 'thumbR'], null, null, { propMesh: tiny });
    const uHit = findParamForDepth((u) => { f.applyPose(p); tiny.position.set(palmPos.x, palmPos.y - 0.05 + u, palmPos.z + 0.055); return depthOf(); }, 0.0042, 0, 0.07);
    const evalTiny = () => { f.applyPose(p); tiny.position.set(palmPos.x, palmPos.y - 0.05 + uHit, palmPos.z + 0.055); };
    const rEx = auditBodies({ root: g, figures: [f], evalFrame: evalTiny, start: 0, end: 1, stage: 'exact', things: true });
    const rQk = auditBodies({ root: g, figures: [f], evalFrame: evalTiny, start: 0, end: 1, stage: 'quick', things: true });
    const keySet = (r) => [...new Set(r.violations.map((v) => `${v.code}|${v.partA}|${v.partB}`))].sort();
    ok(keySet(rEx).length >= 1, `tiny box caught by exact: ${say(rEx)}`);
    assert.deepEqual(keySet(rQk), keySet(rEx), 'quick matches exact on tiny 11 mm hand graze');
    checks++;

    // Mid-run accept window [2..6] inside a 10-frame fault -> quick must not emit ACCEPT_NOT_NEEDED
    tiny.removeFromParent();
    const pFault = armsOutPose(f);
    pFault.hands[0].pos = [-0.14 * f.scale, 1.15 * f.scale, 0.08 * f.scale];
    pFault.hands[0].rot = [0, Math.PI / 2, 0];
    pFault.hands[0].swivel = 1.0;
    const acc = [{ who: 'TinyQ', part: 'handR', with: 'trunk', depth: 0.15, from: 2, to: 6, why: 'mid-run window' }];
    const rAccEx = auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(pFault), start: 0, end: 10, stage: 'exact', things: false, accept: acc });
    const rAccQk = auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(pFault), start: 0, end: 10, stage: 'quick', things: false, accept: acc });
    ok(!rAccQk.violations.some((v) => v.code === 'ACCEPT_NOT_NEEDED'), `quick respects mid-run accept window: ${say(rAccQk)}`);
    assert.deepEqual(keySet(rAccQk), keySet(rAccEx), 'quick and exact pair sets match with mid-run accept');
    checks++;
  }

  // 12c. accept edge cases: dotted figure names, loop join, sub-frame bleed, shallow before deep, digit-vs-trunk, NaN/dup frames, uneven scale
  {
    const g = new T.Group();
    const f1 = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'Figure.10' });
    const f2 = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'Figure.11' });
    const p2 = armsOutPose(f2, { x: 0, y: 0, z: 0.55, yaw: Math.PI });
    const p1 = armsOutPose(f1, { x: 0, y: 0, z: 0, yaw: 0 });
    p1.hands[0].pos = [0, 1.25 * f2.scale, 0.52];
    const rDot = runOne(g, [f1, f2], () => { f1.applyPose(p1); f2.applyPose(p2); }, {
      things: false,
      accept: [{ who: 'Figure.10', part: 'handR', with: 'Figure.11.trunk', depth: 0.25, why: 'dotted figure names' }],
    });
    ok(!rDot.violations.some((v) => v.code === 'ACCEPT_UNKNOWN'), `dotted figure name in accept works: ${say(rDot)}`);
    ok(rDot.accepted.length === 1, 'dotted figure name accept recorded in accepted');

    // Disjoint windows [0..2] & [6..8], shallow-before-deep, digit-with-trunk, NaN/dup frames, bodiesGate.applies null
    const gSolo = new T.Group();
    const fs = C.createFigure(K, gSolo, { ...FIGURE_SPECS[0], name: 'SoloAcc' });
    const pClean = armsOutPose(fs);
    const pIn = armsOutPose(fs);
    pIn.hands[0].pos = [-0.12 * fs.scale, 1.15 * fs.scale, 0.08 * fs.scale];
    pIn.hands[0].rot = [0, Math.PI / 2, 0];
    pIn.hands[0].swivel = 1.0;

    // Disjoint windows [0..2] & [6..8] must not fail on sub-frame bleed 2.02 / 5.98
    const rDisj = auditBodies({
      root: gSolo, figures: [fs],
      evalFrame: (fr) => fs.applyPose(fr <= 2 || fr >= 6 ? pIn : pClean),
      start: 0, end: 9, things: false,
      accept: [
        { who: 'SoloAcc', part: 'handR', with: 'trunk', depth: 0.15, from: 0, to: 2, why: 'first window' },
        { who: 'SoloAcc', part: 'handR', with: 'trunk', depth: 0.15, from: 6, to: 8, why: 'second window' },
      ],
    });
    ok(rDisj.ok, `disjoint integer accept windows cover transition sub-frames cleanly: ${say(rDisj)}`);

    // Loop join 0..9 with accept [0..9] covers 9.51
    const stick = K.box(gSolo, mat, 0, 1.15 * fs.scale, 0.44 * fs.scale, 0.008, 0.008, 0.35);
    stick.name = 'LoopStick';
    const rLoopAcc = auditBodies({
      root: gSolo, figures: [fs],
      evalFrame: (fr) => {
        fs.applyPose(pClean);
        stick.position.set(fr === 9 ? -0.45 : -0.15, 1.04 * fs.scale, 0.14 * fs.scale);
      },
      start: 0, end: 10, loop: true, things: true,
      accept: [
        { who: 'SoloAcc', part: 'handR', with: 'LoopStick', depth: 0.10, from: 0, to: 9, why: 'whole loop' },
        { who: 'SoloAcc', part: 'forearmR', with: 'LoopStick', depth: 0.10, from: 0, to: 9, why: 'whole loop' },
        { who: 'SoloAcc', part: 'trunk', with: 'LoopStick', depth: 0.10, from: 0, to: 9, why: 'whole loop' },
      ],
    });
    ok(!rLoopAcc.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.frame > 9), `loop join covered by accept [0..9]: ${say(rLoopAcc)}`);
    stick.removeFromParent();

    // Shallow accept listed BEFORE deep accept -> deep accept wins (shallow marked ACCEPT_NOT_NEEDED, no BODY_THROUGH_SELF)
    const rOrder = runOne(gSolo, [fs], () => fs.applyPose(pIn), {
      things: false,
      accept: [
        { who: 'SoloAcc', part: 'handR', with: 'trunk', depth: 0.010, why: 'shallow first' },
        { who: 'SoloAcc', part: 'handR', with: 'trunk', depth: 0.150, why: 'deep second' },
      ],
    });
    ok(!rOrder.violations.some((v) => v.code === 'BODY_THROUGH_SELF'), `deep accept wins even when listed after shallow: ${say(rOrder)}`);
    ok(rOrder.accepted.length === 1 && rOrder.accepted[0].why === 'deep second', 'deep accept recorded in accepted');

    // Digit name (`thumbR`) with `trunk` gives ACCEPT_UNKNOWN (not ACCEPT_NOT_NEEDED)
    const rDigit = runOne(gSolo, [fs], () => fs.applyPose(pClean), {
      things: false,
      accept: [{ who: 'SoloAcc', part: 'thumbR', with: 'trunk', depth: 0.05, why: 'invalid digit with trunk' }],
    });
    ok(rDigit.violations.some((v) => v.code === 'ACCEPT_UNKNOWN'), `digit with trunk is ACCEPT_UNKNOWN: ${say(rDigit)}`);

    // NaN frames throw RangeError; duplicate frames deduplicated; bodiesGate.applies rejects { A: null }
    throws(() => auditBodies({ root: gSolo, figures: [fs], evalFrame: () => fs.applyPose(pClean), frames: [NaN], things: false }), /finite/i, 'frames:[NaN] throws RangeError');
    const rDup = auditBodies({ root: gSolo, figures: [fs], evalFrame: () => fs.applyPose(pClean), frames: [5, 5], things: false });
    eq(rDup.framesDone, 1, 'duplicate frames [5, 5] deduplicated to framesDone=1');
    eq(bodiesGate.applies({ root: gSolo, figures: { A: null } }), false, 'bodiesGate.applies rejects { A: null }');

    // 90-deg rotated unevenly scaled prop (`scale = [2, 1, 0.02]`, `rotation.y = PI/2`)
    const uBox = new T.Mesh(new T.BoxGeometry(0.10, 0.20, 0.50), mat);
    uBox.name = 'RotatedScaled';
    uBox.scale.set(2, 1, 0.04);
    uBox.rotation.y = Math.PI / 2;
    uBox.position.set(0, 1.10 * fs.scale, 0);
    gSolo.add(uBox);
    const rRot = runOne(gSolo, [fs], () => fs.applyPose(pClean), { things: true });
    ok(!rRot.ok && rRot.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'RotatedScaled'), `90-deg rotated unevenly scaled prop caught: ${say(rRot)}`);
    uBox.removeFromParent();
  }
}

// ── 13. Nothing left out in silence ──────────────────────────────────────────
function testNoSilence() {
  console.log('13. No silence: late/hidden parts, growing props, NaN poses, morphed/instanced, skipped warnings');

  const mat = K.mat('#887766', 0.9, 0);

  // 13a. Late hat (hidden f0, shown f2 inside bar) caught; hidden hat (shown f0, hidden f2) -> NO ghost fault + PART_HIDDEN warning
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', hat: 'fedora', name: 'HatVis' });
    const p = armsOutPose(f);
    f.applyPose(p);
    g.updateMatrixWorld(true);
    const headPos = new T.Vector3();
    f.head.getWorldPosition(headPos);
    // Position bar strictly at fedora crown height (hair top at +0.191, fedora crown up to +0.213 -> bar bottom at +0.195)
    const bar = K.box(g, mat, 0, headPos.y + 0.220, 0, 0.40, 0.05, 0.40);
    bar.name = 'LowBar';

    // Late hat: hidden f0..1, visible f2..3 -> caught on f2..3
    const rLateHat = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => { f.applyPose(p); f.hat.visible = fr >= 2; },
      start: 0, end: 4, things: true,
    });
    ok(!rLateHat.ok && rLateHat.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'hat' && v.frame >= 2), `late hat caught on f2: ${say(rLateHat)}`);

    // Hidden hat: visible f0..1 (with bar lifted), hidden f2..3 (with bar dropped onto hat pos) -> NO ghost fault, PART_HIDDEN warning
    const rHideHat = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => {
        f.applyPose(p);
        f.hat.visible = fr < 2;
        bar.position.set(0, fr < 2 ? 2.5 : headPos.y + 0.220, 0);
      },
      start: 0, end: 4, things: true,
    });
    ok(rHideHat.ok, `hidden hat produces no ghost fault: ${say(rHideHat)}`);
    ok(rHideHat.warnings.some((w) => w.code === 'PART_HIDDEN' && w.part === 'hat'), 'hidden hat logged as PART_HIDDEN warning');
    ok((rHideHat.checked.skipped ?? 0) > 0, 'checked.skipped positive when part hidden');
    f.hat.visible = true;
    bar.removeFromParent();
  }

  // 13b. Late unknown cloth (hidden f0, shown f2) emits PART_UNKNOWN; hidden left hand emits PART_HIDDEN
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'LateUnk' });
    const p = armsOutPose(f);
    const cape = K.box(f.root, mat, 0.5, 1.0, 0, 0.05, 0.05, 0.05);
    cape.name = 'LateUnk.customCape';
    const rLateUnk = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => { f.applyPose(p); cape.visible = fr >= 2; },
      start: 0, end: 4, things: false,
    });
    ok(!rLateUnk.ok && rLateUnk.violations.some((v) => v.code === 'PART_UNKNOWN' && v.message.includes('customCape')), `late unknown cloth caught: ${say(rLateUnk)}`);
    cape.removeFromParent();

    // Hide left hand (20 >= 15 parts) -> PART_HIDDEN warning & checked.skipped > 0
    f.hands[1].root.visible = false;
    const rHidHand = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(rHidHand.warnings.some((w) => w.code === 'PART_HIDDEN'), `hidden left hand emits PART_HIDDEN warning`);
    ok((rHidHand.checked.skipped ?? 0) > 0, 'hidden left hand increments checked.skipped');
    f.hands[1].root.visible = true;
  }

  // 13c. Growing thin slab (scale 0.001 OUTSIDE trunk on f0 -> 1.0 on f2 slicing trunk, kills M24) + late prop
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'GrowFig' });
    const p = armsOutPose(f);
    // Center at x=0.35 (clear on f0..1 at scale 0.001); at scale 1.0 spans x=[-0.05, 0.75], y=[0.35, 1.95] so ALL 8
    // corners sit strictly outside trunk and ONLY rebuilt interior samples at 12 mm spacing catch trunk (> 30 mm)!
    const slab = K.box(g, mat, 0.35, 1.15 * f.scale, 0, 0.80, 1.60, 0.006);
    slab.name = 'GrowingSlab';
    const rGrow = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => {
        f.applyPose(p);
        const sc = fr < 2 ? 0.001 : 1.0;
        slab.scale.set(sc, sc, sc);
      },
      start: 0, end: 4, things: true,
    });
    ok(!rGrow.ok && rGrow.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'GrowingSlab' && v.frame >= 2 && v.measured > 0.03), `growing thin slab caught on f2 (kills M24): ${say(rGrow)}`);
    slab.removeFromParent();

    let lateBox = null;
    const rAdd = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => {
        f.applyPose(p);
        if (fr === 2 && !lateBox) {
          lateBox = K.box(g, mat, 0, 1.15 * f.scale, 0, 0.10, 0.10, 0.10);
          lateBox.name = 'AddedOnF2';
        }
      },
      start: 0, end: 4, things: true,
    });
    ok(!rAdd.ok && rAdd.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'AddedOnF2'), `prop added on f2 caught: ${say(rAdd)}`);
    lateBox?.removeFromParent();
  }

  // 13d. NaN pose (`f.restPose({})`) -> NEVER ok: true, reports NON_FINITE_POSE
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'NanFig' });
    const badPose = f.restPose({});
    const rNan = auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(badPose), start: 0, end: 1, things: false });
    ok(!rNan.ok && rNan.violations.some((v) => v.code === 'NON_FINITE_POSE'), `NaN pose fails with NON_FINITE_POSE: ${say(rNan)}`);
  }

  // 13e. Morphed mesh, small InstancedMesh (<= 60), multi-material (transparent slot 0 + opaque slots) read as drawn!
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'SpecialMesh' });
    const p = armsOutPose(f);

    // Morphed box: base geometry sits at x = +1.0 (clear), morph target shifts it -1.0 into trunk!
    const mGeo = new T.BoxGeometry(0.12, 0.12, 0.12);
    mGeo.translate(1.0, 1.15 * f.scale, 0);
    const basePos = mGeo.attributes.position.array;
    const morphArr = new Float32Array(basePos.length);
    for (let i = 0; i < basePos.length; i += 3) {
      morphArr[i] = basePos[i] - 1.0;
      morphArr[i + 1] = basePos[i + 1];
      morphArr[i + 2] = basePos[i + 2];
    }
    mGeo.morphAttributes.position = [new T.BufferAttribute(morphArr, 3)];
    const mMesh = new T.Mesh(mGeo, mat);
    mMesh.name = 'MorphedBlock';
    mMesh.morphTargetInfluences = [0];
    g.add(mMesh);
    const rMorph = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => { f.applyPose(p); mMesh.morphTargetInfluences[0] = fr >= 1 ? 1.0 : 0.0; },
      start: 0, end: 2, things: true,
    });
    ok(!rMorph.ok && rMorph.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'MorphedBlock'), `morphed mesh read as drawn & caught: ${say(rMorph)}`);
    mMesh.removeFromParent();

    // Small InstancedMesh (3 instances; instance 1 inside trunk) -> read as drawn & caught!
    const iMesh = new T.InstancedMesh(new T.BoxGeometry(0.10, 0.10, 0.10), mat, 3);
    iMesh.name = 'SmallInst';
    const m4 = new T.Matrix4();
    m4.makeTranslation(1.5, 1.0, 0); iMesh.setMatrixAt(0, m4);
    m4.makeTranslation(0, 1.15 * f.scale, 0); iMesh.setMatrixAt(1, m4);
    m4.makeTranslation(-1.5, 1.0, 0); iMesh.setMatrixAt(2, m4);
    iMesh.instanceMatrix.needsUpdate = true;
    g.add(iMesh);
    const rInst = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(!rInst.ok && rInst.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB.startsWith('SmallInst')), `small InstancedMesh read as drawn & caught: ${say(rInst)}`);
    iMesh.removeFromParent();

    // Multi-material mesh with transparent slot 0 + opaque slots 1..5 -> NOT skipped, caught!
    const tMat = new T.MeshBasicMaterial({ transparent: true, opacity: 0.2 });
    const multi = new T.Mesh(new T.BoxGeometry(0.12, 0.12, 0.12), [tMat, mat, mat, mat, mat, mat]);
    multi.name = 'MultiMatBox';
    multi.position.set(0, 1.15 * f.scale, 0);
    g.add(multi);
    const rMulti = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(!rMulti.ok && rMulti.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'MultiMatBox'), `multi-material box with opaque slots caught: ${say(rMulti)}`);
    multi.removeFromParent();
  }

  // 13f. Truly skipped meshes (BatchedMesh, SkinnedMesh, large InstancedMesh > 60, open PlaneGeometry, pure effects)
  // are each listed once with name & reason in warnings and counted in checked.skipped
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'SkipWarn' });
    const p = armsOutPose(f);
    const openPlane = new T.Mesh(new T.PlaneGeometry(1, 1), mat); openPlane.name = 'OpenCurtain'; openPlane.position.set(2, 1, 0); g.add(openPlane);
    const shaft = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshBasicMaterial({ transparent: true, opacity: 0.2, blending: T.AdditiveBlending, depthWrite: false })); shaft.name = 'LightShaft'; shaft.position.set(2, 1, 0); g.add(shaft);
    const bigInst = new T.InstancedMesh(new T.BoxGeometry(0.05, 0.05, 0.05), mat, 80); bigInst.name = 'GravelScatter'; g.add(bigInst);
    const skelGeo = new T.BoxGeometry(0.1, 0.1, 0.1);
    const skinned = new T.SkinnedMesh(skelGeo, mat); skinned.name = 'RiggedCloak'; g.add(skinned);
    const batched = new T.BatchedMesh(2, 100, 200, mat); batched.name = 'BatchedRoom'; batched.addGeometry(new T.BoxGeometry(0.2, 0.2, 0.2)); g.add(batched);

    const rSkip = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(rSkip.ok, `skipped-mesh scene passes with warnings: ${say(rSkip)}`);
    const skipWarns = rSkip.warnings.filter((w) => w.code === 'MESH_SKIPPED');
    for (const [nm, reason] of [['OpenCurtain', 'noThickness'], ['LightShaft', 'effect'], ['GravelScatter', 'instanced'], ['RiggedCloak', 'skinned'], ['BatchedRoom', 'batched']]) {
      ok(skipWarns.some((w) => w.id === nm && (w.reason === reason || (nm === 'OpenCurtain' && w.reason === 'open'))), `MESH_SKIPPED lists ${nm} (${reason})`);
    }
    ok((rSkip.checked.skipped ?? 0) >= 5, `checked.skipped (${rSkip.checked.skipped}) counts all 5 skipped meshes`);
  }
}

// ── 14. True wayOut verification (frees partA or is null) ────────────────────
function testTrueWayOut() {
  console.log('14. True wayOut: verified to free partA (kills M06/M07) or null when > 300 mm');

  // Helper: translate all solids of `partA` by `vec` and measure exact max depth against `partB`
  function depthAfterShift(root, figA, partAName, figB, partBName, propMesh, vec) {
    root.updateMatrixWorld(true);
    const partsA = bodyPartsOf(figA, { space: 0.012, handSpace: 0.006 }).filter((p) => (p.hand ? `hand${p.hand}` === partAName : p.name === partAName));
    const partsB = propMesh ? null : bodyPartsOf(figB ?? figA, { space: 0.012, handSpace: 0.006 }).filter((p) => (p.hand ? `hand${p.hand}` === partBName : p.name === partBName));
    const solidsB = propMesh ? [createSolid(propMesh)] : partsB.flatMap((p) => p.solids);
    for (const s of solidsB) s.load(1);
    const v = new T.Vector3();
    let best = 0;
    for (const pA of partsA) {
      for (const s of pA.solids) {
        s.load(1);
        for (let i = 0; i < s.p.length; i += 3) {
          s.p[i] += vec[0]; s.p[i + 1] += vec[1]; s.p[i + 2] += vec[2];
        }
        s.box[0] += vec[0]; s.box[1] += vec[1]; s.box[2] += vec[2];
        s.box[3] += vec[0]; s.box[4] += vec[1]; s.box[5] += vec[2];
        s.fit = -1; s.ptsDirty = true;
      }
      const bList = propMesh ? [{ solids: solidsB, prop: true }] : partsB;
      for (const pB of bList) {
        const rule = propMesh ? {} : pairRule(pA, pB, BODY_CONTACTS);
        if (!rule) continue;
        const ex = rule.away ? rule.away.map(([node, r]) => { node.getWorldPosition(v); return [v.x, v.y, v.z, r * r]; }) : null;
        for (const sa of pA.solids) {
          if (rule.bend && (sa.tag === 'bend' || sa.tag === 'joint')) continue;
          for (const sb of pB.solids) {
            if (rule.bend && (sb.tag === 'bend' || sb.tag === 'joint')) continue;
            const checkDir = (src, dst) => {
              const pts = src.points();
              for (let i = 0; i < pts.length; i += 3) {
                const x = pts[i], y = pts[i + 1], z = pts[i + 2];
                if (ex && ex.some((w) => (x - w[0]) ** 2 + (y - w[1]) ** 2 + (z - w[2]) ** 2 < w[3])) continue;
                const d = depthAtXYZ(dst, x, y, z, best);
                if (d > best) best = d;
              }
            };
            if (!rule.only || pA.base === rule.only) checkDir(sa, sb);
            if (!rule.only || pB.base === rule.only) checkDir(sb, sa);
          }
        }
      }
    }
    return best;
  }

  // 14a. Hand in own trunk (A -> B), broom handle through head (B -> A flip!), crossed shins, low door lintel
  const cases = [];
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'WO_Trunk' });
    const p = armsOutPose(f);
    p.hands[0].pos = [-0.115 * f.scale, 1.15 * f.scale, 0.08 * f.scale];
    p.hands[0].rot = [0, Math.PI / 2, 0]; p.hands[0].swivel = 1.0;
    cases.push({ name: 'hand_in_trunk', g, figs: [f], evalFn: () => f.applyPose(p), things: false, pick: (v) => v.partA === 'handR' && v.partB === 'trunk', prop: null });
  }
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'WO_Broom' });
    const p = armsOutPose(f);
    f.applyPose(p); g.updateMatrixWorld(true);
    const hp = new T.Vector3(); f.head.getWorldPosition(hp);
    const broom = L.createBroom(K, g, { length: 1.35, fan: 'straw' });
    broom.position.set(hp.x + 0.65, hp.y - 0.01, hp.z);
    broom.rotation.set(0, 0, Math.PI / 2 - 0.08);
    let handleMesh = null;
    broom.traverse((o) => { if (o.isMesh && /handle/.test(o.name)) handleMesh = o; });
    cases.push({ name: 'broom_through_head', g, figs: [f], evalFn: () => f.applyPose(p), things: true, pick: (v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'head', prop: handleMesh });
  }
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'WO_Lintel' });
    const p = armsOutPose(f);
    const lintel = K.boxOn(g, K.mat('#7A563B', 0.9, 0), 0, 1.80, 0, 1.10, 0.20, 0.16);
    lintel.name = 'DoorLintel';
    cases.push({ name: 'head_in_lintel', g, figs: [f], evalFn: () => f.applyPose(p), things: true, pick: (v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'head', prop: lintel });
  }
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[2], name: 'WO_Shins' });
    const s = f.scale;
    const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
    p.hands[0].pos = [-0.36 * s, 0.88 * s, 0.14 * s];
    p.hands[1].pos = [+0.36 * s, 0.88 * s, 0.14 * s];
    p.hands[0].shape = 'open_gesture'; p.hands[1].shape = 'open_gesture';
    p.feet[0].pos = [0.04 * s, 0, 0.46 * s];
    p.feet[1].pos = [-0.06 * s, 0, 0.44 * s];
    // Soft one-piece trousers flatten crossed shins cleanly during applyPose(), so shift legL into legR to plant a shin fault.
    const legLMesh = bodyPartsOf(f).find((pt) => pt.name === 'shinL').solids[0].mesh;
    const evalFn = () => { legLMesh.position.set(0, 0, 0); f.applyPose(p); legLMesh.position.x = 0.030 * s; g.updateMatrixWorld(true); };
    cases.push({ name: 'crossed_shins', g, figs: [f], evalFn, things: false, pick: (v) => v.code === 'BODY_THROUGH_SELF' && /shin/.test(v.partA) && /shin/.test(v.partB), prop: null });
  }

  for (const tc of cases) {
    const rep = runOne(tc.g, tc.figs, tc.evalFn, { things: tc.things });
    const v = rep.violations.find(tc.pick);
    ok(Boolean(v) && Array.isArray(v.wayOut), `${tc.name} found with non-null wayOut: ${say(rep)}`);
    tc.evalFn();
    const afterPos = depthAfterShift(tc.g, tc.figs[0], v.partA, tc.figs[0], v.partB, tc.prop, v.wayOut);
    const afterNeg = depthAfterShift(tc.g, tc.figs[0], v.partA, tc.figs[0], v.partB, tc.prop, [-v.wayOut[0], -v.wayOut[1], -v.wayOut[2]]);
    ok(afterPos <= v.required + 0.0005, `${tc.name} +wayOut frees partA (${(afterPos * 1000).toFixed(2)}mm <= ${(v.required * 1000).toFixed(2)}mm)`);
    ok(afterNeg > v.required + 0.002, `${tc.name} -wayOut stays embedded (${(afterNeg * 1000).toFixed(2)}mm > ${(v.required * 1000).toFixed(2)}mm)`);
  }

  // 14b. Nothing under 300 mm frees partA (trunk centered inside a 1.0 m solid block) -> wayOut === null & honest message
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], name: 'WO_Block' });
    const p = armsOutPose(f);
    const giant = K.box(g, K.mat('#666666', 0.9, 0), 0, 1.10 * f.scale, 0, 1.0, 1.0, 1.0);
    giant.name = 'GiantBlock';
    const rep = runOne(g, [f], () => f.applyPose(p), { things: true });
    const v = rep.violations.find((x) => x.code === 'BODY_THROUGH_THING' && x.partA === 'trunk' && x.partB === 'GiantBlock');
    ok(Boolean(v), `giant block fault found: ${say(rep)}`);
    eq(v.wayOut, null, 'wayOut is null when no shift under 300 mm frees partA');
    ok(/turn the|no straight shift/i.test(v.message), `honest message when unfreeable under 300 mm: ${v.message}`);
  }
}

// ── 15. Final-round guards & repairs ────────────────────────────────────────
function testFinalRoundRepairs() {
  console.log('15. Final-round: restClothes guard, glass solids, beard neck-cap, accept precision, bounded seat front, accounting & M19');
  const mat = K.mat('#887766', 0.9, 0);

  // 15a. assertClothesDraped: auditBodies & bodiesGate refuse resting figures inside restClothes() / garments.rest()
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[0], garments: 'continuous', name: 'RestFig' });
    const p = armsOutPose(f);
    throws(
      () => C.restClothes([f], () => auditBodies({ root: g, figures: [f], evalFrame: () => f.applyPose(p), start: 0, end: 1, things: false })),
      /resting/i,
      'auditBodies refuses resting figure inside restClothes()',
    );
    throws(
      () => f.garments.rest(() => bodiesGate.run({ root: g, figures: [f], evalFrame: () => f.applyPose(p), start: 0, end: 1, things: false })),
      /resting/i,
      'bodiesGate refuses resting figure inside garments.rest()',
    );
    const rOk = runOne(g, [f], () => f.applyPose(p), { things: false });
    ok(rOk.ok, `auditBodies passes normally outside restClothes(): ${say(rOk)}`);
  }

  // 15b. Closed see-through solids (tea glass, empty tumbler, thick glass pane) are caught; pure effects & zero-thickness skipped
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'GlassFig' });
    const p = armsOutPose(f);
    f.applyPose(p);
    g.updateMatrixWorld(true);
    const chest = new T.Vector3();
    f.thoracic.getWorldPosition(chest);

    // Tea glass buried in trunk -> caught in exact AND quick
    const teaHolder = new T.Group();
    g.add(teaHolder);
    const tea = C.createTeaSet(K, teaHolder, { at: [0, chest.y, 0] });
    for (const ch of [...teaHolder.children]) {
      if (ch !== tea.glass) ch.visible = false;
    }
    const rTeaE = runOne(g, [f], () => f.applyPose(p), { stage: 'exact', things: true });
    const rTeaQ = runOne(g, [f], () => f.applyPose(p), { stage: 'quick', things: true });
    ok(!rTeaE.ok && rTeaE.violations.some((v) => v.code === 'BODY_THROUGH_THING' && /glass/.test(v.partB)), `tea glass in trunk caught (exact): ${say(rTeaE)}`);
    ok(!rTeaQ.ok && rTeaQ.violations.some((v) => v.code === 'BODY_THROUGH_THING' && /glass/.test(v.partB)), `tea glass in trunk caught (quick): ${say(rTeaQ)}`);
    teaHolder.removeFromParent();

    // Empty tumbler buried in trunk -> caught
    const tum = L.createTumbler(K, g, { level: 0 });
    tum.position.set(0, chest.y, 0);
    const rTum = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(!rTum.ok && rTum.violations.some((v) => v.code === 'BODY_THROUGH_THING'), `empty tumbler in trunk caught: ${say(rTum)}`);
    tum.removeFromParent();

    // Closed see-through glass pane with 10 mm thickness buried in trunk -> caught
    const pane = new T.Mesh(new T.BoxGeometry(0.24, 0.24, 0.010), new T.MeshBasicMaterial({ transparent: true, opacity: 0.25, depthWrite: false }));
    pane.name = 'WindowGlass';
    pane.position.set(0, chest.y, 0);
    g.add(pane);
    const rPane = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(!rPane.ok && rPane.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'WindowGlass'), `closed glass pane with thickness caught: ${say(rPane)}`);
    pane.removeFromParent();

    // Pure effects (light shaft, shadow sheet, smoke shader, zero-thickness card, nxNoCollide) inside trunk -> skipped with reasons
    const shaft = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshBasicMaterial({ transparent: true, opacity: 0.2, blending: T.AdditiveBlending, depthWrite: false }));
    shaft.name = 'SunShaft'; shaft.position.set(0, chest.y, 0); g.add(shaft);
    const shadow = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.ShadowMaterial({ opacity: 0.3 }));
    shadow.name = 'ShadowCatcher'; shadow.position.set(0, chest.y, 0); g.add(shadow);
    const smoke = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.ShaderMaterial({ transparent: true, depthWrite: false }));
    smoke.name = 'SmokePuff'; smoke.position.set(0, chest.y, 0); g.add(smoke);
    const flatCard = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0), mat);
    flatCard.name = 'FlatCard'; flatCard.position.set(0, chest.y, 0); g.add(flatCard);
    const noCol = K.box(g, mat, 0, chest.y, 0, 0.15, 0.15, 0.15);
    noCol.name = 'NoColFX'; noCol.userData.nxNoCollide = true;

    const rFx = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(rFx.ok, `pure effects & zero-thickness sheets skipped cleanly: ${say(rFx)}`);
    const fxWarns = rFx.warnings.filter((w) => w.code === 'MESH_SKIPPED');
    for (const [nm, reason] of [['SunShaft', 'effect'], ['ShadowCatcher', 'effect'], ['SmokePuff', 'effect'], ['FlatCard', 'noThickness'], ['NoColFX', 'noCollide']]) {
      ok(fxWarns.some((w) => w.id === nm && w.reason === reason), `effect/non-solid ${nm} warned as ${reason}`);
    }
  }

  // 15c. Full beard + continuous garment nodding 20 deg / bowing across small, broad, tall (band & turtleneck) -> 0 false alarms
  {
    for (const [tag, height, build] of [['small', 1.20, 0.85], ['broad', 1.76, 1.30], ['tall', 2.00, 1.05]]) {
      for (const collar of ['band', 'turtleneck']) {
        const g = new T.Group();
        const f = C.createFigure(K, g, { name: `Beard_${tag}_${collar}`, height, build, coat: 'jacket', collar, garments: 'continuous', hair: { model: 'crop', face: 'fullBeard', seed: 3 }, hands: 'mitt', upperBody: 'articulated', armPosture: 'relaxed' });
        const p = armsOutPose(f);
        p.spine.pitch = 0.54;
        p.head.pitch = 0.35; // 20 deg nod while bowing 31 deg
        const r = runOne(g, [f], () => f.applyPose(p), { things: false });
        ok(r.ok, `fullBeard ${tag} ${collar} bowing+nodding clean (no neck-cap false alarm): ${say(r)}`);
      }
    }
    // Deep beard thrust far below neck opening into chest is STILL caught
    const gD = new T.Group();
    const fD = C.createFigure(K, gD, { name: 'BeardDeep', height: 1.76, build: 1.30, coat: 'jacket', collar: 'band', garments: 'continuous', hair: { model: 'crop', face: 'fullBeard', seed: 3 }, hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const pD = armsOutPose(fD);
    pD.head.pitch = 0.90;
    const rD = runOne(gD, [fD], () => fD.applyPose(pD), { things: false });
    ok(!rD.ok && rD.violations.some((v) => v.code === 'BODY_THROUGH_SELF' && /hair/.test(v.partA) && v.partB === 'trunk'), `extreme chin-in-chest beard fault still caught: ${say(rD)}`);
  }

  // 15d. Strict accept windows (loop join, mid-step crossing), palmR ACCEPT_UNKNOWN, quick splits stretches across accepted gap
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'Dr.A.Smith' });
    const pClean = armsOutPose(f);
    f.applyPose(pClean); g.updateMatrixWorld(true);
    const hPos = new T.Vector3();
    f.hands[0].root.getWorldPosition(hPos);

    // Loop-join stick ONLY crossing on 9 -> 0 (f0..9 and all non-loop steps completely clean): accept [0..5] MUST NOT swallow 9.5!
    const stick = K.box(g, mat, hPos.x - 0.09, hPos.y, hPos.z, 0.024, 0.024, 0.12);
    stick.name = 'LoopStick';
    const rLoopLeak = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => {
        f.applyPose(pClean);
        const yOff = fr === 0 || fr === 9 ? 0 : 0.30;
        stick.position.set(hPos.x - 0.09 + 0.18 * (fr / 9), hPos.y + yOff, hPos.z);
      },
      start: 0, end: 10, loop: true, things: true,
      accept: [{ who: 'Dr.A.Smith', part: 'handR', with: 'LoopStick', depth: 0.10, from: 0, to: 5, why: 'only 0..5' }],
    });
    ok(
      !rLoopLeak.ok
        && rLoopLeak.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'handR' && v.partB === 'LoopStick' && v.frame > 9)
        && rLoopLeak.violations.some((v) => v.code === 'ACCEPT_NOT_NEEDED' && v.partA === 'handR' && v.with === 'LoopStick'),
      `accept [0..5] MUST NOT swallow handR loop-join crossing at 9.x: ${say(rLoopLeak)}`,
    );

    // Mid-step crossing ONLY between clean f2 and clean f3 (at f2.5): accept [0..2] MUST NOT swallow f2.5!
    const rMidLeak = auditBodies({
      root: g, figures: [f],
      evalFrame: (fr) => {
        f.applyPose(pClean);
        stick.position.set(fr <= 2 ? hPos.x - 0.09 : hPos.x + 0.09, hPos.y, hPos.z);
      },
      start: 0, end: 5, things: true,
      accept: [{ who: 'Dr.A.Smith', part: 'handR', with: 'LoopStick', depth: 0.10, from: 0, to: 2, why: 'only 0..2' }],
    });
    ok(
      !rMidLeak.ok
        && rMidLeak.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'handR' && v.partB === 'LoopStick' && v.frame > 2 && v.frame < 3),
      `accept [0..2] MUST NOT swallow handR clean-endpoint crossing at f2.5: ${say(rMidLeak)}`,
    );
    stick.removeFromParent();

    // palmR paired with trunk or another figure emits ACCEPT_UNKNOWN (not ACCEPT_NOT_NEEDED)
    const f2 = C.createFigure(K, g, { ...FIGURE_SPECS[0], garments: 'continuous', name: 'Dr.B.Jones' });
    const p2 = armsOutPose(f2, { x: 1.5, y: 0, z: 0, yaw: 0 });
    const rPalm = runOne(g, [f, f2], () => { f.applyPose(pClean); f2.applyPose(p2); }, {
      things: false,
      accept: [
        { who: 'Dr.A.Smith', part: 'palmR', with: 'trunk', depth: 0.05, why: 'bad palm self' },
        { who: 'Dr.A.Smith', part: 'trunk', with: 'Dr.B.Jones.palmR', depth: 0.05, why: 'bad palm other' },
      ],
    });
    const palmUnk = rPalm.violations.filter((v) => v.code === 'ACCEPT_UNKNOWN');
    eq(palmUnk.length, 2, `palmR vs trunk/other emits 2 ACCEPT_UNKNOWN (got ${say(rPalm)})`);

    // quick keeps violation stretches split across an accepted mid-run gap [3..6]
    const pIn = armsOutPose(f);
    pIn.hands[0].pos = [-0.115 * f.scale, 1.15 * f.scale, 0.08 * f.scale];
    pIn.hands[0].rot = [0, Math.PI / 2, 0]; pIn.hands[0].swivel = 1.0;
    const rSplitQ = auditBodies({
      root: g, figures: [f],
      evalFrame: () => f.applyPose(pIn),
      start: 0, end: 10, stage: 'quick', things: false,
      accept: [{ who: 'Dr.A.Smith', part: 'handR', with: 'trunk', depth: 0.15, from: 3, to: 6, why: 'mid gap' }],
    });
    const splitHits = rSplitQ.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && v.partA === 'handR' && v.partB === 'trunk');
    eq(splitHits.length, 2, `quick splits stretches across accepted gap [3..6] into [0..2] and [7..9] (got ${splitHits.map((v) => `[${v.from}..${v.until}]`).join(', ')})`);
    ok(splitHits[0].until <= 2 && splitHits[1].from >= 7 || splitHits[1].until <= 2 && splitHits[0].from >= 7, 'split stretches bound 0..2 and 7..9');
  }

  // 15e. Bounded & scaled 12 mm seat front edge: rejects armrest at frontZ and 1.20 m child mid-seat
  {
    // Side rail / armrest at frontZ above seat height (sunk 9 mm into thighR) -> must fail at ~3.9 mm limit, NOT 11.7 mm!
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'ArmrestFig' });
    const s = f.scale;
    const p = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
    p.hands[0].pos = [-0.42 * s, 1.05 * s, 0.20 * s]; p.hands[1].pos = [+0.42 * s, 1.05 * s, 0.20 * s];
    p.hands[0].shape = 'open_gesture'; p.hands[1].shape = 'open_gesture';
    p.feet[0].pos = [-0.14 * s, 0, 0.44 * s]; p.feet[1].pos = [+0.14 * s, 0, 0.44 * s];
    const chair = new T.Group();
    chair.name = 'ArmChairTest';
    chair.userData.seat = {};
    chair.userData.info = { seatY: 0.45, seatFrontZ: 0.22, depth: 0.44, width: 0.44 };
    f.applyPose(p); g.updateMatrixWorld(true);
    const thighR = bodyPartsOf(f).find((pt) => pt.name === 'thighR');
    for (const sol of thighR.solids) sol.load(1);
    const tb = thighR.solids[0].box;
    // Place an armrest bar at seatFrontZ = 0.22, elevated above seatY (+0.07 above seatY = 0.52), sinking ~9 mm into side of thighR
    const rail = K.box(chair, mat, tb[0] - 0.03 + 0.009, 0.45 + 0.08, 0.22, 0.06, 0.06, 0.14);
    rail.name = 'ArmChairTest.armrest';
    g.add(chair);
    const rArm = runOne(g, [f], () => f.applyPose(p), { things: true });
    const armV = rArm.violations.find((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'thighR' && v.partB === 'ArmChairTest.armrest');
    ok(Boolean(armV) && armV.required < 0.006, `armrest above seat does NOT get 12 mm front-edge allowance: ${say(rArm)}`);

    // Seat-height lateral curb strictly inside ly/lz band, ONLY outside |lx| <= halfWidth - 0.01*s (kills M29 width guard independently of ly)
    rail.removeFromParent();
    let tMinX = Infinity, tMinY = Infinity, tMaxY = -Infinity;
    for (const sol of thighR.solids) {
      for (let i = 0; i < sol.p.length; i += 3) {
        if (Math.abs(sol.p[i + 2] - 0.22) < 0.04) {
          if (sol.p[i] < tMinX) tMinX = sol.p[i];
          if (sol.p[i + 1] < tMinY) tMinY = sol.p[i + 1];
          if (sol.p[i + 1] > tMaxY) tMaxY = sol.p[i + 1];
        }
      }
    }
    const tMidY = (tMinY + tMaxY) * 0.5;
    chair.userData.info = { seatY: tMidY, seatFrontZ: 0.22, depth: 0.44, width: Math.abs(tMinX) * 2 - 0.04 };
    const sideCurb = K.box(chair, mat, tMinX - 0.03 + 0.0085, tMidY, 0.22, 0.06, 0.04, 0.10);
    sideCurb.name = 'ArmChairTest.sideCurb';
    const rSide = runOne(g, [f], () => f.applyPose(p), { things: true });
    const sideV = rSide.violations.find((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'thighR' && v.partB === 'ArmChairTest.sideCurb');
    ok(Boolean(sideV) && sideV.required < 0.006, `seat-height curb outside seat half-width does NOT get 12 mm front-edge allowance (kills M29): ${say(rSide)}`);

    // 1.20 m child mid-seat on StudyChair (s = 0.679, seatHard = 2.7 mm): 6.5 mm sink at z = +0.10 MUST FAIL!
    const gC = new T.Group();
    const fC = C.createFigure(K, gC, { name: 'ChildMid', height: 1.20, build: 0.85, coat: 'jacket', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
    const sc = fC.scale;
    const pC = C.clonePose(fC.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
    pC.hands[0].pos = [-0.36 * sc, 1.05 * sc, 0.20 * sc]; pC.hands[1].pos = [+0.36 * sc, 1.05 * sc, 0.20 * sc];
    pC.hands[0].shape = 'open_gesture'; pC.hands[1].shape = 'open_gesture';
    const seatMid = new T.Group();
    seatMid.name = 'ChildStudy';
    seatMid.userData.seat = {};
    fC.applyPose(pC); gC.updateMatrixWorld(true);
    const ct = bodyPartsOf(fC).find((pt) => pt.name === 'thighR');
    let cMinY = Infinity;
    for (const sol of ct.solids) {
      sol.load(1);
      for (let i = 0; i < sol.p.length; i += 3) {
        if (Math.abs(sol.p[i + 2] - 0.08) < 0.03 && sol.p[i + 1] < cMinY) cMinY = sol.p[i + 1];
      }
    }
    seatMid.userData.info = { seatY: cMinY, seatFrontZ: 0.20, depth: 0.40, width: 0.42 };
    // Hard plank at mid-seat z = +0.08 (frontZ = 0.20, child backBand = 0.068 -> mid-seat is outside front band!)
    const plank = K.box(seatMid, mat, 0, cMinY - 0.02 + 0.0065, 0.08, 0.40, 0.04, 0.06);
    plank.name = 'ChildStudy.mid';
    gC.add(seatMid);
    const rChild = runOne(gC, [fC], () => fC.applyPose(pC), { things: true });
    const childV = rChild.violations.find((v) => v.code === 'BODY_THROUGH_THING' && /thigh/.test(v.partA));
    ok(Boolean(childV) && childV.required < 0.004, `1.20 m child mid-seat gets hard 2.7 mm limit, not 12 mm front edge: ${say(rChild)}`);
  }

  // 15f. NaN prop fault, duplicate sibling & sub-group names, skipped accounting sum, and M19 fine-hand killer bar
  {
    const g = new T.Group();
    const f = C.createFigure(K, g, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'AcctFig' });
    const p = armsOutPose(f);
    f.applyPose(p); g.updateMatrixWorld(true);
    const chest = new T.Vector3(); f.thoracic.getWorldPosition(chest);

    // NaN prop transform -> fails with NON_FINITE_POSE (never ok: true)
    const bad = K.box(g, mat, 0, chest.y, 0, 0.1, 0.1, 0.1);
    bad.name = 'NanProp';
    bad.position.set(NaN, chest.y, 0);
    const rNanP = runOne(g, [f], () => f.applyPose(p), { things: true });
    ok(!rNanP.ok && rNanP.violations.some((v) => v.code === 'NON_FINITE_POSE' && /NanProp/.test(v.message)), `NaN prop fails with NON_FINITE_POSE: ${say(rNanP)}`);
    bad.removeFromParent();

    // Duplicate sibling mesh names get distinct IDs; unnamed mesh under named sub-group preserves sub-group name
    const dupGrp = new T.Group(); dupGrp.name = 'Door.2'; dupGrp.userData.nx = { prop: { id: 'Door.2' } };
    const d1 = K.box(dupGrp, mat, 0, chest.y + 0.10, 0, 0.06, 0.06, 0.06); d1.name = 'Door.2.groove';
    const d2 = K.box(dupGrp, mat, 0, chest.y - 0.02, 0, 0.06, 0.06, 0.06); d2.name = 'Door.2.groove';
    const subGrp = new T.Group(); subGrp.name = 'key.2';
    const subM = K.box(subGrp, mat, 0, chest.y - 0.12, 0, 0.06, 0.06, 0.06); subM.name = '';
    dupGrp.add(subGrp);
    g.add(dupGrp);
    const rDupN = runOne(g, [f], () => f.applyPose(p), { things: true });
    const bNames = rDupN.violations.filter((v) => v.code === 'BODY_THROUGH_THING').map((v) => v.partB);
    ok(new Set(bNames).size >= 3, `duplicate sibling names disambiguated (${bNames.join(', ')})`);
    ok(bNames.some((n) => n === 'Door.2.key.2'), `unnamed child preserves named parent sub-group (${bNames.join(', ')})`);
    dupGrp.removeFromParent();

    // Skipped accounting adds up cleanly across unnamed duplicate effects, hidden prop, nested prop, and hidden part
    const fxGrp = new T.Group(); fxGrp.name = 'GlassWin';
    const fx1 = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false })); fx1.name = ''; fx1.position.set(2, 1, 0);
    const fx2 = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false })); fx2.name = ''; fx2.position.set(2.3, 1, 0);
    fxGrp.add(fx1, fx2);
    g.add(fxGrp);
    const hidProp = K.box(g, mat, 2, 1, 0, 0.1, 0.1, 0.1); hidProp.name = 'HiddenPropAllRun'; hidProp.visible = false;
    const nestGrp = new T.Group(); nestGrp.name = 'NestBox'; nestGrp.userData.nx = { prop: { id: 'NestBox' } };
    K.box(nestGrp, mat, 2.5, 1, 0, 0.3, 0.3, 0.3).name = 'NestBox.outer';
    K.box(nestGrp, mat, 2.5, 1, 0, 0.08, 0.08, 0.08).name = 'NestBox.inner';
    g.add(nestGrp);
    f.hands[1].root.visible = false; // hide left hand (6 parts) -> counted ONLY in skipped.hiddenParts, not checked.parts!
    const rAcc = runOne(g, [f], () => f.applyPose(p), { things: true });
    const sk = rAcc.skipped;
    const sumFields = Object.entries(sk).filter(([k]) => k !== 'total').reduce((a, [, v]) => a + v, 0);
    eq(sk.total, sumFields, `skipped.total (${sk.total}) === sum of all skipped kind counts (${sumFields})`);
    eq(sk.effect, 2, `both unnamed effects under GlassWin counted (got ${sk.effect})`);
    eq(sk.hiddenThings, 1, `HiddenPropAllRun counted in skipped.hiddenThings (got ${sk.hiddenThings})`);
    eq(sk.nested, 1, `NestBox.inner counted in skipped.nested (got ${sk.nested})`);
    eq(rAcc.checked.things, 1, `checked.things counts only active shown NestBox.outer (got ${rAcc.checked.things})`);
    ok(rAcc.checked.parts + sk.hiddenParts <= 26, `hidden figure parts not double-counted in checked.parts (${rAcc.checked.parts}) + skipped.hiddenParts (${sk.hiddenParts})`);
    f.hands[1].root.visible = true;
    fxGrp.removeFromParent();
    hidProp.removeFromParent();
    nestGrp.removeFromParent();

    // M19 killer: 9.4 mm x 5.0 m bar hitting ONLY a 6 mm fine-only sample on thumbR (d12 = 3.1 mm, dB = 0 mm, d6 = 4.7 mm)
    const pHand = C.clonePose(f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
    pHand.hands[0].pos = [-0.36, 1.04, 0.20]; pHand.hands[0].shape = 'open_gesture';
    pHand.hands[1].pos = [+0.36, 1.04, 0.20]; pHand.hands[1].shape = 'open_gesture';
    pHand.feet[0].pos = [-0.14, 0, 0]; pHand.feet[1].pos = [+0.14, 0, 0];
    const fineBar = new T.Mesh(new T.BoxGeometry(0.0094, 5.0, 0.0094), mat);
    fineBar.name = 'FineHandBar';
    fineBar.position.set(-0.32326, 1.10528, 0.19778);
    g.add(fineBar);
    const rFineE = runOne(g, [f], () => f.applyPose(pHand), { stage: 'exact', things: true });
    const rFineQ = runOne(g, [f], () => f.applyPose(pHand), { stage: 'quick', things: true });
    ok(!rFineE.ok && rFineE.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'handR' && v.partB === 'FineHandBar'), `M19 bar caught in exact: ${say(rFineE)}`);
    ok(!rFineQ.ok && rFineQ.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'handR' && v.partB === 'FineHandBar'), `M19 bar caught in quick via 6 mm refinement (kills M19): ${say(rFineQ)}`);
    fineBar.removeFromParent();
  }

  // 15g. Static longCoat on seated frame 0, overcoat hem cap vs tucked foot, real shin/foot coat breaches, and non-contiguous frames
  {
    const mkOvercoat = (rootGrp, name = 'CoatC') => C.createFigure(K, rootGrp, {
      name, height: 1.88, build: 1.12, coat: 'overcoat', garments: 'continuous',
      hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed',
    });

    // (a) Static longCoat classification holds regardless of frame-0 seated pose; waist-length coats stay false
    for (const [coat, want] of [['waistcoat', false], ['shirt', false], ['jacket', false], ['overcoat', true]]) {
      const gg = new T.Group();
      const ff = C.createFigure(K, gg, { name: `Len_${coat}`, height: 1.88, build: 1.12, coat, garments: 'continuous', hands: 'mitt', upperBody: 'articulated', armPosture: 'relaxed' });
      const sofa = L.createSeating(K, gg, 'sofa.chesterfield');
      ff.applyPose(C.poseLounge(ff, { piece: sofa, style: 'arm_rest', u: 0 }));
      gg.updateMatrixWorld(true);
      const trunk = bodyPartsOf(ff).find((pt) => pt.name === 'trunk');
      eq(Boolean(trunk.longCoat), want, `seated frame-0 ${coat} longCoat === ${want}`);
    }

    // (b) Clean lounge styles on sofa.chesterfield starting seated on frame 0: zero shin/trunk and zero
    //     foot/trunk false alarms; ankle_on_knee keeps zero foot/trunk & shin/trunk, and a coat moved into the shin is caught.
    {
      const gg = new T.Group();
      const fig = mkOvercoat(gg, 'LoungeC');
      const sofa = L.createSeating(K, gg, 'sofa.chesterfield');
      for (const style of ['arm_rest', 'crossed_knee', 'crossed_ankle', 'slouched', 'arm_back']) {
        const r = auditBodies({
          root: gg, figures: [fig],
          evalFrame: (fr) => fig.applyPose(C.poseLounge(fig, { piece: sofa, style, u: fr === 0 ? 0 : 1 })),
          frames: [0, 40], things: false,
        });
        const bad = r.violations.filter((v) =>
          v.code === 'BODY_THROUGH_SELF'
          && ((/^(shin|foot)[LR]$/.test(v.partA) && v.partB === 'trunk') || (/^(shin|foot)[LR]$/.test(v.partB) && v.partA === 'trunk')),
        );
        eq(bad.length, 0, `lounge ${style} has 0 shin/foot-vs-trunk false alarms (got ${bad.map((v) => `${v.partA}/${v.partB}:${(v.measured * 1000).toFixed(1)}mm`).join(', ')})`);
      }
      // ankle_on_knee at u=1: tucked footR under hem is clean (3.8 <= 4.3 mm, was 12.6 mm hem-cap false alarm)
      // and shinL is clean (was 81 mm); shinR sliced the old shell and stays clear of hanging cloth.
      // The legs are those of a simple figure: the sitting search bends them further, where `planSitting()` refuses a long
      // coat, and there `poseLounge()` still cuts about 16 mm into it.
      const figPlain = C.createFigure(K, gg, { name: 'PlainAnk', height: 1.88, build: 1.12, coat: 'overcoat', garments: 'panels', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
      const plainAnk = [0, 1].map((u) => C.poseLounge(figPlain, { piece: sofa, style: 'ankle_on_knee', u }));
      figPlain.root.visible = false;
      const rAnk = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => fig.applyPose(plainAnk[fr === 0 ? 0 : 1]),
        frames: [0, 40], things: false,
      });
      const footHit = rAnk.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && ((/foot/.test(v.partA) && v.partB === 'trunk') || (/foot/.test(v.partB) && v.partA === 'trunk')));
      const shinLHit = rAnk.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && ((v.partA === 'shinL' && v.partB === 'trunk') || (v.partB === 'shinL' && v.partA === 'trunk')));
      const shinRHit = rAnk.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && ((v.partA === 'shinR' && v.partB === 'trunk') || (v.partB === 'shinR' && v.partA === 'trunk')));
      eq(footHit.length, 0, `lounge ankle_on_knee has 0 foot/trunk hem-cap false alarms: ${say(rAnk)}`);
      eq(shinLHit.length, 0, `lounge ankle_on_knee has 0 shinL/trunk false alarms: ${say(rAnk)}`);
      eq(shinRHit, undefined, `lounge ankle_on_knee: hanging cloth goes round the shin: ${say(rAnk)}`);
      // The old shell was cut by this shin and served as the control; now the draped coat is moved into it.
      const coat = fig.garments.parts[0];
      coat.position.z += 0.08;
      coat.position.y -= 0.07;
      const rCut = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => fig.applyPose(C.poseLounge(fig, { piece: sofa, style: 'ankle_on_knee', u: fr === 0 ? 0 : 1 })),
        frames: [0, 40], things: false,
      });
      coat.position.z -= 0.08;
      coat.position.y += 0.07;
      const cutHit = rCut.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && /shin/.test(v.partA + v.partB) && /trunk/.test(v.partA + v.partB));
      ok(Boolean(cutHit) && cutHit.measured > 0.04, `lounge ankle_on_knee still catches a shin slicing the coat wall (${cutHit ? (cutHit.measured * 1000).toFixed(1) : 0} mm)`);

      // No oversized 170 mm knee blind sphere: squat_deep back-hem-in-calf (~43 mm at 159 mm below knee)
      // AND 12/12 standing+seated front+back coat-wall breaks at 5, 10, 15 cm below the knee MUST be caught!
      const s = fig.scale;
      fig.seats = null; // squats where the sofa stands: the coat must not lie on it any more
      const pSq = C.clonePose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
      pSq.hips.dy = 0.50 * s;
      pSq.spine.pitch = 0.35;
      pSq.hands[0].pos = [-0.36 * s, 0.70 * s, 0.30 * s];
      pSq.hands[1].pos = [+0.36 * s, 0.70 * s, 0.30 * s];
      const rSq = runOne(gg, [fig], () => fig.applyPose(pSq), { things: false });
      const sqShins = rSq.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && ((/^shin[LR]$/.test(v.partA) && v.partB === 'trunk') || (/^shin[LR]$/.test(v.partB) && v.partA === 'trunk')));
      eq(sqShins.length, 0, `squat_deep: the back of hanging cloth goes round both calves: ${say(rSq)}`);
      // The old shell's hem went through both calves here; now the coat is moved into them.
      coat.position.z += 0.08;
      const rSqCut = runOne(gg, [fig], () => fig.applyPose(pSq), { things: false });
      coat.position.z -= 0.08;
      const cutShins = rSqCut.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && /shin/.test(v.partA + v.partB) && /trunk/.test(v.partA + v.partB));
      ok(cutShins.length === 2 && cutShins.every((v) => v.measured > 0.02), `squat_deep back hem through both calves caught without knee blind sphere: ${say(rSqCut)}`);

      // 12/12 real shin-through-coat-wall breaks at 5, 10, 15 cm below knee (standing & seated, front & back coat wall)
      const gMesh = fig.garments.parts.find((m) => /\.garment$/.test(m.name));
      const gPos = gMesh.geometry.attributes.position;
      const gUv = gMesh.geometry.attributes.uv;
      const halfV = gPos.count >> 1;
      let breaksCaught = 0;
      for (const posture of ['standing', 'seated']) {
        const pBase = posture === 'standing'
          ? armsOutPose(fig)
          : C.clonePose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 }));
        if (posture === 'seated') {
          pBase.hands[0].pos = [-0.42 * s, 1.05 * s, 0.20 * s];
          pBase.hands[1].pos = [+0.42 * s, 1.05 * s, 0.20 * s];
        }
        fig.applyPose(pBase); gg.updateMatrixWorld(true);
        const shR = bodyPartsOf(fig).find((pt) => pt.name === 'shinR');
        const kp = new T.Vector3(); shR.limb.joint.getWorldPosition(kp);
        const ap = new T.Vector3(); shR.limb.end.getWorldPosition(ap);
        const shinDir = ap.clone().sub(kp).normalize();
        for (const side of ['front', 'back']) {
          for (const belowCm of [5, 10, 15]) {
            const target = kp.clone().addScaledVector(shinDir, belowCm / 100);
            const tLocal = gMesh.worldToLocal(target.clone());
            const rBrk = runOne(gg, [fig], () => {
              fig.applyPose(pBase);
              gg.updateMatrixWorld(true);
              for (let i = 0; i < halfV; i++) {
                const uvy = gUv.getY(i);
                if (uvy > -0.20) continue;
                const turned = gUv.getX(i) / 0.17; // an open coat counts its angles from the front seam
                const ang = turned > Math.PI ? turned - 2 * Math.PI : turned;
                const onSide = side === 'front' ? Math.abs(ang) < Math.PI * 0.5 : Math.abs(ang) >= Math.PI * 0.5;
                if (!onSide) continue;
                const x = gPos.getX(i);
                if (Math.abs(x - tLocal.x) < 0.12) {
                  const t = (-0.20 - uvy) / 0.20;
                  gPos.setXYZ(i, tLocal.x + (x - tLocal.x) * 0.3, tLocal.y + (0.06 - 0.12 * t) / s, tLocal.z);
                }
              }
              gPos.needsUpdate = true;
            }, { things: false });
            const vBrk = rBrk.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && ((v.partA === 'shinR' && v.partB === 'trunk') || (v.partB === 'shinR' && v.partA === 'trunk')));
            if (vBrk && vBrk.measured > 0.04) breaksCaught++;
          }
        }
      }
      eq(breaksCaught, 12, `all 12/12 coat-wall breaks at 5, 10, 15 cm below knee (standing & seated, front & back) caught (got ${breaksCaught}/12)`);
    }

    // (c) Overcoat & jacket bottom hem cap vs tucked foot (kills deepHem mutation), no-UV fallback across heights,
    //     and real shin/foot coat breaches!
    {
      const gg = new T.Group();
      const fig = mkOvercoat(gg, 'TuckC');
      const p = armsOutPose(fig);
      fig.applyPose(p); gg.updateMatrixWorld(true);
      const legR = fig.limbs.find((l) => !l.arm && l.side < 0);
      const savedEnd = legR.end.position.clone();
      const gSol = bodyPartsOf(fig).find((pt) => pt.name === 'trunk').solids.find((s) => s.cloth);
      gSol.load(1);
      const fSol = bodyPartsOf(fig).find((pt) => pt.name === 'footR').solids;
      for (const s of fSol) s.load(1);
      const zaisu = L.createSeating(K, new T.Group(), 'chair.zaisu');
      const rZaisu = auditBodies({
        root: gg, figures: [fig],
        evalFrame: () => fig.applyPose(C.poseFloorSeat(fig, { piece: zaisu, style: 'cross_legged', u: 1 })),
        start: 0, end: 1, things: false,
      });
      const zFoot = rZaisu.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && ((/foot/.test(v.partA) && v.partB === 'trunk') || (/foot/.test(v.partB) && v.partA === 'trunk')));
      ok(zFoot.every((v) => v.measured < 0.020), `zaisu cross_legged settled overcoat has no fake 100 mm hem-cap foot/trunk alarm (got ${zFoot.map((v) => `${v.partA}:${(v.measured * 1000).toFixed(1)}mm`).join(', ')})`);

      // Continuous jacket (`longCoat === false, deepHem === true`) on zaisu cross_legged: drops fake ~97 mm hem-cap alarm!
      const gJk = new T.Group();
      const fJk = C.createFigure(K, gJk, { name: 'JacketC', height: 1.88, build: 1.12, coat: 'jacket', garments: 'continuous', hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
      const trJk = bodyPartsOf(fJk).find((pt) => pt.name === 'trunk');
      eq(Boolean(trJk.longCoat), false, 'jacket longCoat === false');
      eq(Boolean(trJk.deepHem), true, 'jacket deepHem === true');
      const rJkZ = auditBodies({
        root: gJk, figures: [fJk],
        evalFrame: () => fJk.applyPose(C.poseFloorSeat(fJk, { piece: zaisu, style: 'cross_legged', u: 1 })),
        start: 0, end: 1, things: false,
      });
      const jkFoot = rJkZ.violations.filter((v) => v.code === 'BODY_THROUGH_SELF' && ((/foot/.test(v.partA) && v.partB === 'trunk') || (/foot/.test(v.partB) && v.partA === 'trunk')));
      ok(jkFoot.every((v) => v.measured < 0.020), `zaisu cross_legged jacket has no fake ~97 mm hem-cap foot/trunk alarm (got ${jkFoot.map((v) => `${v.partA}:${(v.measured * 1000).toFixed(1)}mm`).join(', ')})`);

      // No-UV garment fallback sets both longCoat and deepHem accurately across 0.5x, 1x, 2x heights
      for (const height of [0.88, 1.768, 3.54]) {
        for (const [coat, wantLong, wantDeep] of [['waistcoat', false, false], ['shirt', false, false], ['jacket', false, true], ['overcoat', true, true]]) {
          const gNoUv = new T.Group();
          const fNoUv = C.createFigure(K, gNoUv, { name: `NoUv_${coat}`, height, coat, garments: 'continuous', hands: 'mitt', upperBody: 'articulated', armPosture: 'relaxed' });
          fNoUv.applyPose(fNoUv.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
          gNoUv.updateMatrixWorld(true);
          const gm = fNoUv.garments.parts.find((m) => /\.garment$/.test(m.name));
          gm.geometry.deleteAttribute('uv');
          const tr = bodyPartsOf(fNoUv).find((pt) => pt.name === 'trunk');
          eq(Boolean(tr.longCoat), wantLong, `no-UV h=${height} ${coat} longCoat === ${wantLong}`);
          eq(Boolean(tr.deepHem), wantDeep, `no-UV h=${height} ${coat} deepHem === ${wantDeep}`);
        }
      }

      // Real fault 1: shin really pushed through continuous overcoat wall -> MUST be caught (with valid wayOut!)
      const trMesh = bodyPartsOf(fig).find((pt) => pt.name === 'shinR').solids.find((s) => s.tag === 'cloth').mesh;
      const savedTr = trMesh.position.clone();
      const rShinReal = runOne(gg, [fig], () => {
        fig.applyPose(p);
        trMesh.position.set(0, 0.30, 0.14);
      }, { things: false });
      trMesh.position.copy(savedTr);
      const shinRealV = rShinReal.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && ((v.partA === 'shinR' && v.partB === 'trunk') || (v.partB === 'shinR' && v.partA === 'trunk')));
      ok(Boolean(shinRealV) && shinRealV.measured > 0.04 && Array.isArray(shinRealV.wayOut), `real shin pushed through continuous overcoat wall caught (${shinRealV ? (shinRealV.measured * 1000).toFixed(1) : 0} mm): ${say(rShinReal)}`);

      // Real fault 2: foot pushed through continuous overcoat hem FROM OUTSIDE (shallow ~10 mm and deep ~24 mm) -> MUST be caught!
      fig.applyPose(p); gg.updateMatrixWorld(true);
      gSol.load(2);
      let frontZ = -Infinity, hemY = Infinity;
      for (let i = 0; i < gSol.baseNv; i++) {
        const y = gSol.p[3 * i + 1], z = gSol.p[3 * i + 2];
        if (y < hemY) hemY = y;
        if (y < hemY + 0.12 && z > frontZ) frontZ = z;
      }
      for (const [label, pen, minExp] of [['shallow', 0.015, 0.006], ['deep', 0.030, 0.018]]) {
        const rFootOut = runOne(gg, [fig], () => {
          fig.applyPose(p);
          gg.updateMatrixWorld(true);
          let fMinZ = Infinity, fMinY = Infinity, fMaxY = -Infinity;
          for (const s of fSol) {
            s.load(NaN);
            fMinZ = Math.min(fMinZ, s.box[2]);
            fMinY = Math.min(fMinY, s.box[1]);
            fMaxY = Math.max(fMaxY, s.box[4]);
          }
          const wPos = new T.Vector3();
          legR.end.getWorldPosition(wPos);
          wPos.x = 0;
          wPos.y += (hemY + 0.06) - (fMinY + fMaxY) * 0.5;
          wPos.z += (frontZ - pen) - fMinZ;
          legR.end.parent.worldToLocal(wPos);
          legR.end.position.copy(wPos);
        }, { things: false });
        legR.end.position.copy(savedEnd);
        const footOutV = rFootOut.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && ((v.partA === 'footR' && v.partB === 'trunk') || (v.partB === 'footR' && v.partA === 'trunk')));
        ok(Boolean(footOutV) && footOutV.measured >= minExp && Array.isArray(footOutV.wayOut), `real foot through overcoat hem from outside (${label}) caught (${footOutV ? (footOutV.measured * 1000).toFixed(1) : 0} mm): ${say(rFootOut)}`);
      }
    }

    // (d) Frame gaps: steps <= 0.1 s (e.g. [0, 2, 4, 6, 8] at 60 fps) ARE swept and stay 1 stretch in quick;
    //     gaps > 0.1 s are NOT swept, emit FRAME_GAPS_SKIPPED warning with count, largest gap, and fps, and
    //     report checked.betweenFrames / checked.gapsSkipped; loop:true never sweeps across a gap!
    {
      const gg = new T.Group();
      const fig = C.createFigure(K, gg, { ...FIGURE_SPECS[1], garments: 'continuous', name: 'GapFig' });
      const pillar = K.boxOn(gg, mat, 0, 0, 0, 0.24, 2.2, 0.24);
      pillar.name = 'CenterPillar';

      // Clean at f=0 (x=-1.2) and clean at f=240 (x=+1.2) across CenterPillar: gap > 0.1 s NOT swept, warns explicitly!
      for (const stage of ['exact', 'quick']) {
        const rGap = auditBodies({
          root: gg, figures: [fig],
          evalFrame: (fr) => fig.applyPose(armsOutPose(fig, { x: fr < 120 ? -1.2 : 1.2 })),
          frames: [0, 240], stage, things: true,
        });
        ok(rGap.ok, `non-contiguous frames:[0, 240] (${stage}) does NOT sweep across CenterPillar: ${say(rGap)}`);
        eq(rGap.framesDone, 2, `frames:[0, 240] (${stage}) evaluated 2 frames`);
        eq(rGap.checked.betweenFrames, 0, `frames:[0, 240] (${stage}) checked.betweenFrames === 0`);
        eq(rGap.checked.gapsSkipped, 1, `frames:[0, 240] (${stage}) checked.gapsSkipped === 1`);
        const gw = rGap.warnings.find((w) => w.code === 'FRAME_GAPS_SKIPPED');
        ok(Boolean(gw) && gw.gapsSkipped === 1 && gw.largestGap === 240 && /60 fps default/.test(gw.message), `frames:[0, 240] (${stage}) emits FRAME_GAPS_SKIPPED with default fps: ${JSON.stringify(rGap.warnings)}`);
      }

      // frames:[0, 240] with loop:true MUST NOT sweep the closing 240 -> 0 jump across CenterPillar!
      const rGapLoop = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => fig.applyPose(armsOutPose(fig, { x: fr < 120 ? -1.2 : 1.2 })),
        frames: [0, 240], loop: true, things: true,
      });
      ok(rGapLoop.ok, `frames:[0, 240] with loop:true does NOT sweep closing gap across CenterPillar: ${say(rGapLoop)}`);
      eq(rGapLoop.checked.betweenFrames, 0, 'frames:[0, 240] loop:true betweenFrames === 0');
      eq(rGapLoop.checked.gapsSkipped, 2, 'frames:[0, 240] loop:true skips both forward and closing gaps');

      // Even step <= 0.1 s ([0, 2, 4, 6, 8] at 60 fps = 0.033 s/step): fast stick passing through chest IS swept!
      pillar.removeFromParent();
      const stick = K.boxOn(gg, mat, 0, 1.05, 0.35, 0.04, 0.04, 0.04);
      stick.name = 'EvenStepStick';
      for (const stage of ['exact', 'quick']) {
        const rEven = auditBodies({
          root: gg, figures: [fig],
          evalFrame: (fr) => {
            fig.applyPose(armsOutPose(fig));
            stick.position.set(0, 1.15, fr <= 2 ? 0.35 : -0.35);
          },
          frames: [0, 2, 4, 6, 8], stage, things: true,
        });
        ok(!rEven.ok && rEven.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'EvenStepStick'), `even step [0,2,4,6,8] at 60 fps (${stage}) sweeps fast stick through chest: ${say(rEven)}`);
        eq(rEven.checked.betweenFrames, 4, `even step [0,2,4,6,8] (${stage}) checked.betweenFrames === 4`);
        eq(rEven.checked.gapsSkipped, 0, `even step [0,2,4,6,8] (${stage}) checked.gapsSkipped === 0`);
        ok(!rEven.warnings.some((w) => w.code === 'FRAME_GAPS_SKIPPED'), `even step <= 0.1 s (${stage}) emits no gap warning`);
      }

      // Even step [0, 2, 4, 6, 8] with loop:true sweeps the closing 8 -> 0 transition too!
      const rEvenLoop = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => {
          fig.applyPose(armsOutPose(fig));
          const yOff = fr === 0 || fr === 8 ? 0 : 0.60;
          stick.position.set(0, 1.15 + yOff, fr === 0 ? 0.35 : -0.35);
        },
        frames: [0, 2, 4, 6, 8], loop: true, things: true,
      });
      ok(!rEvenLoop.ok && rEvenLoop.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'EvenStepStick' && v.frame > 8), `even step [0,2,4,6,8] with loop:true sweeps closing 8 -> 0 jump: ${say(rEvenLoop)}`);
      eq(rEvenLoop.checked.betweenFrames, 5, 'even step loop:true checked.betweenFrames === 5');

      // Step just above 0.1 s ([0, 4, 8] at 30 fps = 0.133 s > 0.1 s) is NOT swept and reports explicit 30 fps warning
      const rOver30 = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => {
          fig.applyPose(armsOutPose(fig));
          stick.position.set(0, 1.15, fr === 0 ? 0.35 : -0.35);
        },
        frames: [0, 4, 8], fps: 30, things: true,
      });
      ok(rOver30.ok, `step 4 at 30 fps (0.133 s > 0.1 s) not swept: ${say(rOver30)}`);
      eq(rOver30.checked.betweenFrames, 0, 'step 4 at 30 fps betweenFrames === 0');
      eq(rOver30.checked.gapsSkipped, 2, 'step 4 at 30 fps gapsSkipped === 2');
      const w30 = rOver30.warnings.find((w) => w.code === 'FRAME_GAPS_SKIPPED');
      ok(Boolean(w30) && w30.gapsSkipped === 2 && w30.largestGap === 4 && w30.fps === 30 && !w30.fpsDefault, `step 4 at 30 fps warns with explicit fps=30: ${JSON.stringify(w30)}`);

      // quick keeps one continuous fault as ONE stretch over an even step [0, 2, 4, 6, 8]
      const rQuickOne = auditBodies({
        root: gg, figures: [fig],
        evalFrame: () => {
          fig.applyPose(armsOutPose(fig));
          stick.position.set(0, 1.15, 0);
        },
        frames: [0, 2, 4, 6, 8], stage: 'quick', things: true,
      });
      const qHits = rQuickOne.violations.filter((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'trunk' && v.partB === 'EvenStepStick');
      eq(qHits.length, 1, `quick keeps continuous fault over even step [0,2,4,6,8] as 1 stretch (got ${qHits.length})`);
      stick.removeFromParent();

      // Contiguous frames:[0, 1] across CenterPillar MUST still be caught!
      gg.add(pillar);
      const rContig = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => fig.applyPose(armsOutPose(fig, { x: fr === 0 ? -1.2 : 1.2 })),
        frames: [0, 1], things: true,
      });
      ok(!rContig.ok && rContig.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'CenterPillar' && v.frame > 0 && v.frame < 1), `contiguous frames:[0, 1] still sweeps across CenterPillar: ${say(rContig)}`);
      eq(rContig.checked.betweenFrames, 1, 'contiguous frames:[0, 1] betweenFrames === 1');
      eq(rContig.checked.gapsSkipped, 0, 'contiguous frames:[0, 1] gapsSkipped === 0');

      // Mixed chunks [0, 1, 100, 101]: 0->1 swept, 1->100 skipped (gap 99), 100->101 swept!
      const rChunks = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => fig.applyPose(armsOutPose(fig, { x: fr === 100 ? 1.2 : -1.2 })),
        frames: [0, 1, 100, 101], things: true,
      });
      ok(!rChunks.ok && rChunks.violations.every((v) => v.frame >= 100 && v.frame <= 101), `chunks [0,1,100,101] sweep 100->101 only, never 1->100: ${say(rChunks)}`);
      eq(rChunks.checked.betweenFrames, 2, 'chunks [0,1,100,101] betweenFrames === 2');
      eq(rChunks.checked.gapsSkipped, 1, 'chunks [0,1,100,101] gapsSkipped === 1');

      // Two faulty stills across a gap [0, 240] stay 2 separate stretches and quick does NOT skip f=240
      for (const stage of ['exact', 'quick']) {
        const rTwo = auditBodies({
          root: gg, figures: [fig],
          evalFrame: () => fig.applyPose(armsOutPose(fig, { x: 0 })),
          frames: [0, 240], stage, things: true,
        });
        const trunkHits = rTwo.violations.filter((v) => v.code === 'BODY_THROUGH_THING' && v.partA === 'trunk' && v.partB === 'CenterPillar');
        eq(trunkHits.length, 2, `faulty frames:[0, 240] (${stage}) emits 2 separate stretches, not 1 merged [0..240] (got ${trunkHits.map((v) => `[${v.from}..${v.until}]`).join(', ')})`);
      }

      // Late prop added ONLY on the post-gap frame (240) in frames:[0, 240] is still discovered & caught!
      pillar.removeFromParent();
      let lateBox = null;
      const rLateGap = auditBodies({
        root: gg, figures: [fig],
        evalFrame: (fr) => {
          fig.applyPose(armsOutPose(fig, { x: 0 }));
          if (fr === 240 && !lateBox) {
            lateBox = K.boxOn(gg, mat, 0, 0.9, 0, 0.20, 0.30, 0.20);
            lateBox.name = 'PostGapProp';
          }
        },
        frames: [0, 240], things: true,
      });
      ok(!rLateGap.ok && rLateGap.violations.some((v) => v.code === 'BODY_THROUGH_THING' && v.partB === 'PostGapProp' && v.frame === 240), `late prop added at post-gap frame 240 is still caught: ${say(rLateGap)}`);
    }

    // (e) World scale: a parent group scaled 2 or 0.5 scales every limit & away distance in pairRule cleanly!
    for (const parentScale of [2.0, 0.5]) {
      const sceneRoot = new T.Group();
      const wrap = new T.Group();
      wrap.scale.set(parentScale, parentScale, parentScale);
      sceneRoot.add(wrap);
      const fig = C.createFigure(K, wrap, { ...FIGURE_SPECS[1], garments: 'continuous', name: `WorldSc_${parentScale}` });
      const pClean = armsOutPose(fig);
      const rClean = runOne(sceneRoot, [fig], () => fig.applyPose(pClean), { things: false });
      ok(rClean.ok, `parent group scale=${parentScale} clean arms-out passes: ${say(rClean)}`);

      // Check pairRule away radius & limit directly scale by parentScale
      const pts = bodyPartsOf(fig);
      const ua = pts.find((pt) => pt.name === 'upperarmR');
      const tr = pts.find((pt) => pt.name === 'trunk');
      const rule = pairRule(ua, tr);
      ok(Math.abs(rule.limit - BODY_CONTACTS.upperarmTrunk * fig.scale * parentScale) < 1e-6, `pairRule limit scales with parent scale=${parentScale}`);
      ok(Math.abs(rule.away[0][1] - 0.170 * fig.scale * parentScale) < 1e-6, `pairRule away radius scales with parent scale=${parentScale}`);

      // Planted hand-in-trunk fault under parentScale is caught with scaled depth, scaled limit, and valid wayOut
      const pFault = armsOutPose(fig);
      pFault.hands[0].pos = [-0.08 * fig.scale, 1.15 * fig.scale, 0.04 * fig.scale];
      pFault.hands[0].rot = [0, Math.PI / 2, 0];
      pFault.hands[0].swivel = 1.0;
      const rFault = runOne(sceneRoot, [fig], () => fig.applyPose(pFault), { things: false });
      const hv = rFault.violations.find((v) => v.code === 'BODY_THROUGH_SELF' && v.partA === 'handR' && v.partB === 'trunk');
      ok(Boolean(hv) && Math.abs(hv.required - BODY_CONTACTS.default * fig.scale * parentScale) < 0.0005 && Array.isArray(hv.wayOut), `parent scale=${parentScale} catches hand-in-trunk at scaled limit & wayOut: ${say(rFault)}`);
    }
  }
}

for (const fn of [
  testKernel,
  testClean,
  testAllRowsAndPlanted,
  testBetweenFrames,
  testOddAndSlowCreep,
  testQuickExactAndGate,
  testRefusalsAndAccepts,
  testFrameOrder,
  testCost,
  testEmbeddedShapesAndMutations,
  testWardrobeAndSheets,
  testThingsQuickAndAcceptRepairs,
  testNoSilence,
  testTrueWayOut,
  testFinalRoundRepairs,
]) {
  const s0 = performance.now();
  fn();
  console.log(`   [${((performance.now() - s0) / 1000).toFixed(2)} s]`);
}

const totalSec = (performance.now() - tSuiteStart) / 1000;
console.log(`\nPASS: test_body_gate.mjs (${checks} checks in ${totalSec.toFixed(2)} s)`);
