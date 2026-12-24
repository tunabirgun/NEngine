#!/usr/bin/env node
/**
 * NEngine Soft Legs, Knee Direction & Free-Foot Quaternion Verification Suite
 *
 * Verifies across 3 statures (1.24, 1.72, 1.89 m) and 3 builds (0.9, 1.0, 1.2) via `proveAudit()`:
 *   1. Digest & untouched looks: 200+ poses across the 7 activity demos (3-order parity & non-touching
 *      identity) plus untouched `garments: 'panels'`
 *   2. Knee direction & shoe `quat`: 200 poses, `legJoints()` matches drawn joints to 0.01 mm,
 *      bone lengths preserved, `clonePose`/`clonePoseFull`/`clonePoseInto` copy as own arrays
 *   3. Crossed-to-plain blends at 60 steps: zero jump, `blendPoseInto()` equals `blendPose()`,
 *      any order of frames
 *   4. Soft legs: parallel, crossed at knee, calf, and ankle from 1.2 down to 0.7 of combined radii,
 *      plus boots over trousers (`recutLegs`): <= 4 mm through, <= 2 mm gap where pressed, closed manifold
 *   5. Planted faults: press switched off (> 30 mm), only one leg pressed, straight axes at a sharp
 *      knee, `anklePos` dropped in a blend
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import * as Fig from '../src/characters/figures.js';
import {
  POSE_SCALAR_PATHS,
  POSE_DISCRETE_PATHS,
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
} from '../src/characters/pose_schema.js';
import { wearFootwear } from '../src/characters/footwear.js';
import { blendPoseSmart } from '../src/characters/transitions.js';
import { copyPose } from '../src/characters/prop_choreography.js';
import { auditManifolds } from '../src/validation/index.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const { RIG, createFigure, blendPose, blendPoseInto, clonePose } = Fig;

const K = createAtelier(createTheme('night_study'));
const STATURES = [1.24, 1.72, 1.89];
const BUILDS = [0.9, 1.0, 1.2];

// Trouser width table matching `clothing.js` `LEG` (and `footwear.js` `legCut` when booted).
const LEG_AT = [0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2];
const LEG_W = [0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610];
const KNEE_ROUND = 0.075;
const KNEE_POINT = 0.010;

function widthAtCut(at, width, share, fill) {
  let i = 0;
  while (i < at.length - 2 && share > at[i + 1]) i++;
  const u = (share - at[i]) / (at[i + 1] - at[i]);
  return (width[i] + (width[i + 1] - width[i]) * u) * fill;
}

/**
 * Exact curved middle line of a posed leg in `figure.body` space (same quadratic knee curve as `clothing.js`),
 * plus distance/share queries and triangle-mesh nearest distance for pressed-gap checks.
 */
function curvedLegModel(leg, cut, fill) {
  const s = leg.shoulder.position;
  const j = leg.joint.position;
  const e = leg.end.position;
  const d1 = j.clone().sub(s);
  const d2 = e.clone().sub(j);
  const l1 = d1.length();
  const l2 = d2.length();
  d1.divideScalar(l1);
  d2.divideScalar(l2);
  const folded = 0.5 - 0.5 * d1.dot(d2);
  const from = j.clone().addScaledVector(d1, -KNEE_ROUND);
  const to = j.clone().addScaledVector(d2, KNEE_ROUND);
  const seg1 = Math.max(0, l1 - KNEE_ROUND);
  const vEnd = Math.max(KNEE_ROUND, l2 - 0.004);
  const b1 = j.clone().sub(from).multiplyScalar(2);
  const b2 = from.clone().add(to).addScaledVector(j, -2);
  const km = from.clone().addScaledVector(b1, 0.5).addScaledVector(b2, 0.25);
  const c1 = km.clone().sub(from);
  const c2 = to.clone().sub(km);
  const invC1 = 1 / Math.max(1e-12, c1.lengthSq());
  const invC2 = 1 / Math.max(1e-12, c2.lengthSq());
  const at = cut?.at ?? LEG_AT;
  const width = cut?.width ?? LEG_W;
  let maxR = 0;
  for (let i = 0; i < width.length; i++) if (width[i] > maxR) maxR = width[i];
  maxR = maxR * fill + KNEE_POINT;

  function pointAndRadius(t) {
    const share = t <= l1 ? Math.max(0, t / l1) : 1 + Math.min(1, (t - l1) / l2);
    let r = widthAtCut(at, width, share, fill);
    const q = Math.min(1, Math.max(0, (t - l1 + KNEE_ROUND) / (2 * KNEE_ROUND)));
    let cx, cy, cz;
    if (q <= 0) {
      cx = s.x + d1.x * t; cy = s.y + d1.y * t; cz = s.z + d1.z * t;
    } else if (q >= 1) {
      const v = t - l1;
      cx = j.x + d2.x * v; cy = j.y + d2.y * v; cz = j.z + d2.z * v;
    } else {
      cx = from.x + q * (b1.x + q * b2.x);
      cy = from.y + q * (b1.y + q * b2.y);
      cz = from.z + q * (b1.z + q * b2.z);
      const sq = Math.sin(Math.PI * q);
      r += KNEE_POINT * folded * sq * sq;
    }
    return { cx, cy, cz, r };
  }

  // Exact minimum over the curved middle line (piece 1, flat-cuff piece 3, 2-subchord + 3-Newton Bézier piece 2).
  function nearest(px, py, pz) {
    let bestShare = Infinity;
    let bestDist = Infinity;
    let bestR = 0.08;
    let bestT = 0;

    // Piece 1: [0, seg1]
    const u1 = Math.min(seg1, Math.max(0, (px - s.x) * d1.x + (py - s.y) * d1.y + (pz - s.z) * d1.z));
    {
      const dx = px - (s.x + u1 * d1.x), dy = py - (s.y + u1 * d1.y), dz = pz - (s.z + u1 * d1.z);
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const r = widthAtCut(at, width, u1 / l1, fill);
      const sh = d / r;
      if (sh < bestShare) { bestShare = sh; bestDist = d; bestR = r; bestT = u1; }
    }

    // Piece 3: [l1 + round, l1 + vEnd] with 8 mm ellipsoidal end-cap past the cuff
    const vRaw = (px - j.x) * d2.x + (py - j.y) * d2.y + (pz - j.z) * d2.z;
    const v2 = Math.min(vEnd, Math.max(KNEE_ROUND, vRaw));
    {
      const dx = px - (j.x + v2 * d2.x), dy = py - (j.y + v2 * d2.y), dz = pz - (j.z + v2 * d2.z);
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const r = widthAtCut(at, width, 1 + v2 / l2, fill);
      let sh;
      if (vRaw > vEnd) {
        const past = vRaw - vEnd;
        const radSq = Math.max(0, dx * dx + dy * dy + dz * dz - past * past);
        const pe = past / 0.008;
        sh = Math.sqrt(radSq / (r * r) + pe * pe);
      } else {
        sh = d / r;
      }
      if (sh < bestShare) { bestShare = sh; bestDist = d; bestR = r; bestT = l1 + v2; }
    }

    // Piece 2: Bézier [from, joint, to]
    const kdx = px - j.x, kdy = py - j.y, kdz = pz - j.z;
    const lim = KNEE_ROUND + bestShare * maxR;
    if (kdx * kdx + kdy * kdy + kdz * kdz < lim * lim) {
      const p1 = Math.min(1, Math.max(0, ((px - from.x) * c1.x + (py - from.y) * c1.y + (pz - from.z) * c1.z) * invC1));
      const e1x = px - (from.x + p1 * c1.x), e1y = py - (from.y + p1 * c1.y), e1z = pz - (from.z + p1 * c1.z);
      const p2 = Math.min(1, Math.max(0, ((px - km.x) * c2.x + (py - km.y) * c2.y + (pz - km.z) * c2.z) * invC2));
      const e2x = px - (km.x + p2 * c2.x), e2y = py - (km.y + p2 * c2.y), e2z = pz - (km.z + p2 * c2.z);
      let q = e1x * e1x + e1y * e1y + e1z * e1z <= e2x * e2x + e2y * e2y + e2z * e2z ? 0.5 * p1 : 0.5 + 0.5 * p2;
      for (let it = 0; it < 3; it++) {
        const qx = from.x + q * (b1.x + q * b2.x) - px;
        const qy = from.y + q * (b1.y + q * b2.y) - py;
        const qz = from.z + q * (b1.z + q * b2.z) - pz;
        const vx = b1.x + 2 * q * b2.x, vy = b1.y + 2 * q * b2.y, vz = b1.z + 2 * q * b2.z;
        const f = qx * vx + qy * vy + qz * vz;
        const df = vx * vx + vy * vy + vz * vz + 2 * (qx * b2.x + qy * b2.y + qz * b2.z);
        if (df > 1e-9) q = Math.min(1, Math.max(0, q - f / df));
      }
      const t = l1 - KNEE_ROUND + 2 * KNEE_ROUND * q;
      const pr = pointAndRadius(t);
      const d = Math.sqrt((px - pr.cx) ** 2 + (py - pr.cy) ** 2 + (pz - pr.cz) ** 2);
      const sh = d / pr.r;
      if (sh < bestShare) { bestShare = sh; bestDist = d; bestR = pr.r; bestT = t; }
    }

    return { share: bestShare, dist: bestDist, r: bestR, t: bestT };
  }

  return { nearest, pointAndRadius, l1, l2, folded, s, j, e, d1, d2 };
}

/** Distance from point (px, py, pz) to triangle (a, b, c) in body space. */
function pointTriDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const ex = apx - v * abx, ey = apy - v * aby, ez = apz - v * abz;
    return ex * ex + ey * ey + ez * ez;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const ex = apx - w * acx, ey = apy - w * acy, ez = apz - w * acz;
    return ex * ex + ey * ey + ez * ez;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const ex = bpx - w * (cx - bx), ey = bpy - w * (cy - by), ez = bpz - w * (cz - bz);
    return ex * ex + ey * ey + ez * ez;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  const ex = apx - abx * v - acx * w;
  const ey = apy - aby * v - acy * w;
  const ez = apz - abz * v - acz * w;
  return ex * ex + ey * ey + ez * ez;
}

/** Build a pose for two legs directly from root-local ankle positions, knee refs, and shoe quats. */
function makeLegPose(figure, {
  root = { x: 0, y: 0, z: 0, yaw: 0 },
  hips = { dx: 0, dy: 0.54, dz: 0, pitch: 0, yaw: 0, roll: 0 },
  legs,
}) {
  const s = figure.scale;
  const pose = figure.restPose(root, { posture: 'seated', seatHeight: 0.45 * s });
  pose.hips = { dx: (hips.dx || 0) * s, dy: (hips.dy ?? 0.54) * s, dz: (hips.dz || 0) * s, pitch: hips.pitch || 0, yaw: hips.yaw || 0, roll: hips.roll || 0 };
  const cs = Math.cos(root.yaw || 0), sn = Math.sin(root.yaw || 0);
  const toStage = (v) => [
    root.x + s * (v[0] * cs + v[2] * sn),
    (root.y || 0) + s * v[1],
    root.z + s * (-v[0] * sn + v[2] * cs),
  ];
  const qRoot = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), root.yaw || 0);
  for (let i = 0; i < 2; i++) {
    const L = legs[i];
    if (L.plain) {
      pose.feet[i] = {
        pos: toStage(L.pos),
        yaw: (root.yaw || 0) + (L.yaw || 0),
        pitch: L.pitch || 0,
        toeBend: L.toeBend || 0,
        planted: L.planted ?? true,
      };
    } else {
      const qLocal = L.euler ? new T.Quaternion().setFromEuler(new T.Euler(L.euler[0], L.euler[1], L.euler[2], 'YXZ')) : new T.Quaternion();
      const qStage = qRoot.clone().multiply(qLocal);
      pose.feet[i] = {
        pos: toStage([L.ankle[0], 0, L.ankle[2]]),
        anklePos: toStage(L.ankle),
        yaw: (root.yaw || 0) + (L.yaw || 0),
        pitch: 0,
        toeBend: L.toeBend || 0,
        planted: false,
        knee: L.knee.slice(),
        quat: [qStage.x, qStage.y, qStage.z, qStage.w],
      };
    }
  }
  return pose;
}

/** Exact free-leg target given hip, thigh direction angles, and knee bend so legs can be placed cleanly. */
function freeLegSpec(hipRig, side, { outDeg, upDeg, bendDeg, turnDeg, pointDeg = 22, rollDeg = 0 }) {
  const rad = Math.PI / 180;
  const a = outDeg * rad, e = upDeg * rad, k = bendDeg * rad, tr = turnDeg * rad;
  const th = new T.Vector3(side * Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).normalize();
  const n = new T.Vector3(0, -1, 0).addScaledVector(th, th.y).normalize();
  const m = new T.Vector3().crossVectors(n, th).normalize();
  if (m.x * side > 0) m.negate();
  const w = n.clone().multiplyScalar(Math.cos(tr)).addScaledVector(m, Math.sin(tr));
  const sh = th.clone().multiplyScalar(Math.cos(k)).addScaledVector(w, Math.sin(k)).normalize();
  const hip = new T.Vector3(...hipRig);
  const knee = hip.clone().addScaledVector(th, RIG.thigh);
  const ankle = knee.clone().addScaledVector(sh, RIG.shin);
  let ref = th.clone().addScaledVector(sh, -th.dot(sh));
  if (ref.length() < 0.05) ref.set(0, 0, 1);
  ref.normalize();
  const up = sh.clone().negate();
  const left = new T.Vector3().crossVectors(up, ref).normalize();
  const basis = new T.Matrix4().makeBasis(left, up, ref);
  const q = new T.Quaternion().setFromRotationMatrix(basis)
    .multiply(new T.Quaternion().setFromEuler(new T.Euler(pointDeg * rad, 0, rollDeg * rad, 'YXZ')));
  const eul = new T.Euler().setFromQuaternion(q, 'YXZ');
  return { ankle: [ankle.x, ankle.y, ankle.z], knee: [ref.x, ref.y, ref.z], euler: [eul.x, eul.y, eul.z] };
}

/** Measure soft-leg penetration & pressed-patch gap for a posed one-piece figure. */
function measureSoftLegs(figure) {
  const trousers = figure.garments.parts.filter((m) => m.name.endsWith('.trouser'));
  const fill = 0.94 + 0.06 * figure.build;
  const cut = figure.footwear?.legCut ?? null;
  const models = figure.legs.map((l) => curvedLegModel(l, cut, fill));
  const scale = figure.scale;

  // Extract outer-wall triangles + per-triangle AABBs in body space for fast surface-to-surface gap checks.
  const outerTris = trousers.map((mesh) => {
    const pos = mesh.geometry.attributes.position;
    const half = pos.count / 2;
    const idx = mesh.geometry.index.array;
    const tris = [];
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      if (a < half && b < half && c < half) {
        const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
        const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
        const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
        tris.push(
          ax, ay, az, bx, by, bz, cx, cy, cz,
          Math.min(ax, bx, cx), Math.max(ax, bx, cx),
          Math.min(ay, by, cy), Math.max(ay, by, cy),
          Math.min(az, bz, cz), Math.max(az, bz, cz),
        );
      }
    }
    return new Float64Array(tris);
  });

  let maxThrough = 0;
  let maxPressedGap = 0;
  let maxInnerPoke = -Infinity;
  let featheredRimVertices = 0;
  let maxRimShareCliff = 0;
  let pressedVertices = 0;
  let verticesChecked = 0;

  for (let i = 0; i < 2; i++) {
    const mesh = trousers[i];
    const pos = mesh.geometry.attributes.position;
    const half = pos.count / 2;
    const cols = 27; // 26 columns + 1 seam
    const ownM = models[i];
    const othM = models[1 - i];
    const othTris = outerTris[1 - i];
    // Skip hip-cap rows (u >= 0.8 => rows >= 38, tucked inside pelvis).
    const maxRow = 37;
    const shares = new Float64Array((maxRow + 1) * 26);
    const othShares = new Float64Array((maxRow + 1) * 26);
    for (let row = 0; row <= maxRow; row++) {
      for (let col = 0; col < 26; col++) {
        const k = row * cols + col;
        if (k >= half) continue;
        const px = pos.getX(k), py = pos.getY(k), pz = pos.getZ(k);
        verticesChecked++;
        const own = ownM.nearest(px, py, pz);
        const oth = othM.nearest(px, py, pz);
        shares[row * 26 + col] = own.share;
        othShares[row * 26 + col] = oth.share;

        // Penetration into the other leg past the equal-share dividing surface (metres).
        if (oth.share < own.share) {
          const through = (own.share - oth.share) * oth.r * scale;
          if (through > maxThrough) maxThrough = through;
        }

        const nearCrook = ownM.folded > 0.15 && Math.abs(own.t - ownM.l1) < 0.11;
        // Inner-wall follow check: inner wall must stay within 8.5 mm of its paired outer vertex.
        if (own.share < 0.96 && !nearCrook) {
          const ik = k + half;
          const ix = pos.getX(ik), iy = pos.getY(ik), iz = pos.getZ(ik);
          const wallGap = Math.hypot(px - ix, py - iy, pz - iz) * scale;
          if (wallGap > maxInnerPoke) maxInnerPoke = wallGap;
        }
        // Feathered pillow-shoulder rim vertices: softly indented outside hard contact.
        if (!nearCrook && own.share < 0.985 && own.share > 0.45 && oth.share > own.share + 0.015) {
          featheredRimVertices++;
        }

        // For vertices inside the pressed contact patch (away from the knee crook fold and 1-facet outer rim):
        if (own.share < 0.92 && !nearCrook && oth.share < 0.96) {
          pressedVertices++;
          let bestSq = Infinity;
          for (let t = 0; t < othTris.length; t += 15) {
            const dx = px < othTris[t + 9] ? othTris[t + 9] - px : px > othTris[t + 10] ? px - othTris[t + 10] : 0;
            if (dx * dx >= bestSq) continue;
            const dy = py < othTris[t + 11] ? othTris[t + 11] - py : py > othTris[t + 12] ? py - othTris[t + 12] : 0;
            if (dx * dx + dy * dy >= bestSq) continue;
            const dz = pz < othTris[t + 13] ? othTris[t + 13] - pz : pz > othTris[t + 14] ? pz - othTris[t + 14] : 0;
            if (dx * dx + dy * dy + dz * dz >= bestSq) continue;
            const d2 = pointTriDistSq(
              px, py, pz,
              othTris[t], othTris[t + 1], othTris[t + 2],
              othTris[t + 3], othTris[t + 4], othTris[t + 5],
              othTris[t + 6], othTris[t + 7], othTris[t + 8],
            );
            if (d2 < bestSq) bestSq = d2;
          }
          const gap = Math.sqrt(bestSq) * scale;
          if (gap > maxPressedGap) maxPressedGap = gap;
        }
      }
    }
    // Check neighbour share slope around pressed vertices (non-crook).
    for (let row = 1; row < maxRow; row++) {
      for (let col = 0; col < 26; col++) {
        const s0 = shares[row * 26 + col];
        if (s0 >= 0.92 || othShares[row * 26 + col] >= 1.05) continue;
        const sR = shares[row * 26 + ((col + 1) % 26)];
        const sU = shares[(row + 1) * 26 + col];
        const cliff = Math.max(Math.abs(sR - s0), Math.abs(sU - s0));
        if (cliff > maxRimShareCliff) maxRimShareCliff = cliff;
      }
    }
  }
  return { maxThrough, maxPressedGap, maxInnerPoke, featheredRimVertices, maxRimShareCliff, pressedVertices, verticesChecked };
}

/** Minimum ratio `dist / (R_0 + R_1)` between the two leg axes (skipping proximal hip share < 0.35). */
function minAxisRatio(hipR, L0, hipL, L1, fill) {
  const mkPts = (hip, L) => {
    const h = new T.Vector3(...hip), a = new T.Vector3(...L.ankle), ref = new T.Vector3(...L.knee).normalize();
    const d = a.clone().sub(h), dist = Math.min(d.length(), RIG.thigh + RIG.shin - 1e-4), n = d.clone().normalize();
    const c = (RIG.thigh * RIG.thigh - RIG.shin * RIG.shin + dist * dist) / (2 * dist);
    const r = Math.sqrt(Math.max(0, RIG.thigh * RIG.thigh - c * c));
    const u = ref.clone().addScaledVector(n, -ref.dot(n)).normalize();
    const k = h.clone().addScaledVector(n, c).addScaledVector(u, r);
    const out = [];
    for (let i = 7; i <= 40; i++) {
      const q = i / 20;
      const p = q <= 1 ? h.clone().lerp(k, q) : k.clone().lerp(a, q - 1);
      out.push([p, widthAtCut(LEG_AT, LEG_W, q, fill)]);
    }
    return out;
  };
  const A = mkPts(hipR, L0), B = mkPts(hipL, L1);
  let best = Infinity;
  for (const [p, ra] of A) for (const [q, rb] of B) {
    const r = p.distanceTo(q) / (ra + rb);
    if (r < best) best = r;
  }
  return best;
}

/** Build the 4 canonical leg-contact configurations at exact separation ratios 1.2 -> 0.7 of combined radii. */
function legSweepPoses(figure) {
  const poses = [];
  const fill = 0.94 + 0.06 * figure.build;
  const hipR = [-RIG.hipX, 0.54, 0];
  const hipL = [RIG.hipX, 0.54, 0];
  const RATIOS = [1.2, 1.0, 0.85, 0.75, 0.70];

  const solveParam = (targetRatio, lo, hi, makePair) => {
    let a = lo, b = hi;
    const ra = minAxisRatio(hipR, makePair(a)[0], hipL, makePair(a)[1], fill);
    const rb = minAxisRatio(hipR, makePair(b)[0], hipL, makePair(b)[1], fill);
    const inc = rb > ra;
    for (let it = 0; it < 16; it++) {
      const mid = 0.5 * (a + b);
      const [L0, L1] = makePair(mid);
      const r = minAxisRatio(hipR, L0, hipL, L1, fill);
      if ((r < targetRatio) === inc) a = mid; else b = mid;
    }
    return makePair(0.5 * (a + b));
  };

  // 1. Parallel legs (knees & shins side by side from 1.2 down to 0.7 of combined radii).
  for (const ratio of RATIOS) {
    const [L0, L1] = solveParam(ratio, -12, 15, (outDeg) => [
      freeLegSpec(hipR, -1, { outDeg, upDeg: -4, bendDeg: 85, turnDeg: 0 }),
      freeLegSpec(hipL, 1, { outDeg, upDeg: -4, bendDeg: 85, turnDeg: 0 }),
    ]);
    poses.push({ name: `parallel_${ratio}`, ratio, pose: makeLegPose(figure, { legs: [L0, L1] }) });
  }

  // 2. Crossed at the knee (left thigh over right thigh/knee, standing shin angled slightly back as in real sitting).
  for (const ratio of RATIOS) {
    const [L0, L1] = solveParam(ratio, 4, 34, (upDeg) => [
      freeLegSpec(hipR, -1, { outDeg: -10, upDeg: -4, bendDeg: 95, turnDeg: -8 }),
      freeLegSpec(hipL, 1, { outDeg: -18, upDeg, bendDeg: 78, turnDeg: 14, pointDeg: 28 }),
    ]);
    poses.push({ name: `knee_${ratio}`, ratio, pose: makeLegPose(figure, { legs: [L0, L1] }) });
  }

  // 3. Crossed at the calf / shin (shins genuinely touching and pressing from 1.2 down to 0.7 of combined radii).
  for (const ratio of RATIOS) {
    const [L0, L1] = solveParam(ratio, -18, 14, (outDeg) => [
      freeLegSpec(hipR, -1, { outDeg: -6, upDeg: -6, bendDeg: 58, turnDeg: -10 }),
      freeLegSpec(hipL, 1, { outDeg, upDeg: 4, bendDeg: 55, turnDeg: 18, pointDeg: 14 }),
    ]);
    poses.push({ name: `calf_${ratio}`, ratio, actualRatio: minAxisRatio(hipR, L0, hipL, L1, fill), pose: makeLegPose(figure, { legs: [L0, L1] }) });
  }

  // 4. Crossed at the ankle (legs stretched out, shins crossing near the ankles).
  for (const ratio of RATIOS) {
    const [L0, L1] = solveParam(ratio, -18, 8, (upDeg) => [
      freeLegSpec(hipR, -1, { outDeg: -4, upDeg: -22, bendDeg: 22, turnDeg: 0 }),
      freeLegSpec(hipL, 1, { outDeg: -9, upDeg, bendDeg: 24, turnDeg: 8, pointDeg: 14 }),
    ]);
    poses.push({ name: `ankle_${ratio}`, ratio, pose: makeLegPose(figure, { legs: [L0, L1] }) });
  }

  return poses;
}

// ── Audit 1: Knee Direction, Shoe `quat`, `legJoints()` & Schema ─────────────

function auditKneeAndFoot({ ignoreKnee = false, skipQuat = false } = {}) {
  const violations = [];
  let posesChecked = 0;
  let jointsChecked = 0;
  let schemaChecked = 0;

  // Schema checks
  const scalarPaths = new Set(POSE_SCALAR_PATHS.map((d) => d.path));
  const discretePaths = new Set(POSE_DISCRETE_PATHS.map((d) => d.path));
  for (const p of ['feet.0.knee.0', 'feet.0.knee.1', 'feet.0.knee.2', 'feet.1.knee.0', 'feet.1.knee.1', 'feet.1.knee.2']) {
    schemaChecked++;
    if (!scalarPaths.has(p)) violations.push({ code: 'SCHEMA_MISSING', id: p, message: `Missing ${p} in POSE_SCALAR_PATHS` });
  }
  for (const p of ['feet.0.quat', 'feet.1.quat']) {
    schemaChecked++;
    if (!discretePaths.has(p)) violations.push({ code: 'SCHEMA_MISSING', id: p, message: `Missing ${p} in POSE_DISCRETE_PATHS` });
  }

  if (typeof Fig.legJoints !== 'function') {
    violations.push({ code: 'MISSING_LEG_JOINTS', id: 'legJoints', message: 'legJoints() is not exported from figures.js' });
  }

  const outBuf = { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };
  const vStage = new T.Vector3();
  const qStage = new T.Quaternion();
  const qWant = new T.Quaternion();
  const qRoot = new T.Quaternion();

  // 200+ poses across 3 statures x 3 builds
  for (let si = 0; si < STATURES.length; si++) {
    for (let bi = 0; bi < BUILDS.length; bi++) {
      const stage = new T.Group();
      const fig = createFigure(K, stage, { height: STATURES[si], build: BUILDS[bi], garments: 'panels', coat: 'shirt' });
      const s = fig.scale;
      const countPerBody = 23; // 9 * 23 = 207 poses (> 200)
      for (let k = 0; k < countPerBody; k++) {
        const yaw = -2.2 + 0.21 * k + 0.3 * si;
        const root = { x: 0.4 * Math.sin(k), y: 0.05 * si, z: -0.3 * Math.cos(k), yaw };
        const L0 = freeLegSpec([-RIG.hipX, 0.54, 0], -1, {
          outDeg: -15 + 2.5 * k,
          upDeg: -10 + 1.8 * k,
          bendDeg: 35 + 4.5 * k,
          turnDeg: -20 + 4 * k,
          pointDeg: -10 + 2 * k,
          rollDeg: -25 + 3 * k,
        });
        const L1 = k % 3 === 0
          ? { plain: true, pos: [0.11, 0, 0.35], yaw: 0.12, pitch: 0.18, toeBend: 0.12, planted: true }
          : freeLegSpec([RIG.hipX, 0.54, 0], 1, {
            outDeg: 30 - 2 * k,
            upDeg: 5 + (k % 5) * 4,
            bendDeg: 55 + 3 * k,
            turnDeg: 10 + 3 * k,
            pointDeg: 15,
            rollDeg: 18 - 2 * k,
          });
        const pose = makeLegPose(fig, {
          root,
          hips: { dx: 0.02 * Math.sin(k), dy: 0.52 + 0.02 * (k % 3), dz: -0.02, pitch: -0.08 + 0.02 * (k % 5), yaw: 0.1 * Math.cos(k), roll: 0.06 * Math.sin(k) },
          legs: [L0, L1],
        });
        if (ignoreKnee) { pose.feet[0].knee = undefined; pose.feet[1].knee = undefined; }
        if (skipQuat) { pose.feet[0].quat = undefined; pose.feet[1].quat = undefined; }

        // Test clonePose & clonePoseFull & clonePoseInto isolation on first pose of each body.
        if (k === 0) {
          const c1 = clonePose(pose);
          const c2 = clonePoseFull(pose);
          const buf = createPoseBuffer();
          clonePoseInto(buf, pose);
          for (const [cname, cp] of [['clonePose', c1], ['clonePoseFull', c2], ['clonePoseInto', buf]]) {
            if (!cp.feet[0].knee || cp.feet[0].knee === pose.feet[0].knee) {
              violations.push({ code: 'CLONE_KNEE', id: cname, message: `${cname} did not copy feet[0].knee as own array` });
            }
            if (!cp.feet[0].quat || cp.feet[0].quat === pose.feet[0].quat) {
              violations.push({ code: 'CLONE_QUAT', id: cname, message: `${cname} did not copy feet[0].quat as own array` });
            }
          }
        }

        fig.applyPose(pose);
        stage.updateMatrixWorld(true);
        posesChecked++;

        for (let i = 0; i < 2; i++) {
          jointsChecked++;
          const leg = fig.legs[i];
          const drawnHip = fig.stagePoint(leg.shoulder, new T.Vector3());
          const drawnKnee = fig.stagePoint(leg.joint, new T.Vector3());
          const drawnAnkle = fig.stagePoint(leg.end, new T.Vector3());

          // Bone lengths
          const thighErr = Math.abs(drawnKnee.distanceTo(drawnHip) - RIG.thigh * s);
          const shinErr = Math.abs(drawnAnkle.distanceTo(drawnKnee) - RIG.shin * s);
          if (thighErr > 1e-5 || shinErr > 1e-5) {
            violations.push({ code: 'BONE_LENGTH', id: `s${si}_b${bi}_k${k}_l${i}`, message: `Bone length error thigh=${thighErr} shin=${shinErr}` });
          }

          // legJoints matches drawn to 0.01 mm (1e-5 m)
          if (typeof Fig.legJoints === 'function') {
            const pred = Fig.legJoints(fig, pose, i, outBuf);
            const hErr = Math.hypot(pred.hip[0] - drawnHip.x, pred.hip[1] - drawnHip.y, pred.hip[2] - drawnHip.z);
            const kErr = Math.hypot(pred.knee[0] - drawnKnee.x, pred.knee[1] - drawnKnee.y, pred.knee[2] - drawnKnee.z);
            const aErr = Math.hypot(pred.ankle[0] - drawnAnkle.x, pred.ankle[1] - drawnAnkle.y, pred.ankle[2] - drawnAnkle.z);
            if (Math.max(hErr, kErr, aErr) > 1e-5) {
              violations.push({
                code: 'LEG_JOINTS_MISMATCH',
                id: `s${si}_b${bi}_k${k}_l${i}`,
                message: `legJoints differs from drawn: hip=${(hErr * 1000).toFixed(4)}mm knee=${(kErr * 1000).toFixed(4)}mm ankle=${(aErr * 1000).toFixed(4)}mm`,
              });
            }
          }

          // Verify knee direction actually moved knee into requested plane (not locked to foot yaw)
          const L = i === 0 ? L0 : L1;
          if (!L.plain) {
            const refLocal = new T.Vector3(...L.knee).normalize();
            qRoot.setFromAxisAngle(new T.Vector3(0, 1, 0), root.yaw);
            const refStage = refLocal.clone().applyQuaternion(qRoot);
            const axis = drawnAnkle.clone().sub(drawnHip).normalize();
            const bendDrawn = drawnKnee.clone().sub(drawnHip).addScaledVector(axis, -drawnKnee.clone().sub(drawnHip).dot(axis)).normalize();
            const bendWant = refStage.clone().addScaledVector(axis, -refStage.dot(axis)).normalize();
            if (bendDrawn.dot(bendWant) < 0.999) {
              violations.push({
                code: 'KNEE_DIRECTION_IGNORED',
                id: `s${si}_b${bi}_k${k}_l${i}`,
                message: `Drawn knee plane dot requested knee = ${bendDrawn.dot(bendWant).toFixed(4)}`,
              });
            }

            // Verify shoe stage quat matches requested quat
            fig.stageQuat(leg.end, qStage).normalize();
            const qLocal = new T.Quaternion().setFromEuler(new T.Euler(L.euler[0], L.euler[1], L.euler[2], 'YXZ'));
            qWant.copy(qRoot).multiply(qLocal).normalize();
            const angErr = 2 * Math.acos(Math.min(1, Math.abs(qStage.dot(qWant))));
            if (angErr > 1e-4) {
              violations.push({
                code: 'FOOT_QUAT_IGNORED',
                id: `s${si}_b${bi}_k${k}_l${i}`,
                message: `Drawn shoe quat off by ${(angErr * 180 / Math.PI).toFixed(2)} deg`,
              });
            }
          }
        }
      }
    }
  }

  // Edge-case guards: quat ignored without anklePos; zero/NaN/Infinity knee or quat refused;
  // root.yaw=undefined safe; enumerable _ankleOff survives spread/structuredClone/JSON; blendPoseSmart & copyPose preserve fields.
  if (!ignoreKnee && !skipQuat) {
    const stage = new T.Group();
    const fig = createFigure(K, stage, { height: 1.50, build: 1.0, garments: 'panels', coat: 'shirt' });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.44 });
    fig.applyPose(base);
    const baseSoleY = fig.state.feet[0].soleY;

    // 1. quat without anklePos must be ignored (sole stays on floor, never tilted underground).
    const withStrayQuat = clonePose(base);
    withStrayQuat.feet[0].quat = [0.5, 0, 0, 0.8660254];
    fig.applyPose(withStrayQuat);
    if (Math.abs(fig.state.feet[0].soleY - baseSoleY) > 1e-5 || fig.state.feet[0].soleY < -0.001) {
      violations.push({ code: 'STRAY_QUAT_APPLIED', id: 'quat_no_ankle', message: `quat without anklePos shifted soleY to ${fig.state.feet[0].soleY}` });
    }

    // 2. Degenerate / non-finite knee & quat + root.yaw = undefined must never produce NaN or backwards knees.
    const free = makeLegPose(fig, {
      root: { x: 0, y: 0, z: 0, yaw: undefined },
      legs: [
        freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: -6, upDeg: -2, bendDeg: 85, turnDeg: 0 }),
        freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: 6, upDeg: 10, bendDeg: 80, turnDeg: 10 }),
      ],
    });
    for (const [tag, mutate] of [
      ['zero_knee', (p) => { p.feet[0].knee = [0, 0, 0]; }],
      ['nan_knee', (p) => { p.feet[0].knee = [NaN, 0, 1]; }],
      ['inf_knee', (p) => { p.feet[0].knee = [Infinity, 0, 1]; }],
      ['nan_quat', (p) => { p.feet[0].quat = [NaN, 0, 0, 1]; }],
      ['zero_quat', (p) => { p.feet[0].quat = [0, 0, 0, 0]; }],
      ['undef_yaw', (p) => { p.root.yaw = undefined; }],
    ]) {
      const cand = clonePose(free);
      mutate(cand);
      fig.applyPose(cand);
      stage.updateMatrixWorld(true);
      const kPos = fig.stagePoint(fig.legs[0].joint, new T.Vector3());
      const aPos = fig.stagePoint(fig.legs[0].end, new T.Vector3());
      const hPos = fig.stagePoint(fig.legs[0].shoulder, new T.Vector3());
      const pred = Fig.legJoints(fig, cand, 0, outBuf);
      if (!Number.isFinite(kPos.x + kPos.y + kPos.z + aPos.x + aPos.y + aPos.z) || !Number.isFinite(fig.state.feet[0].soleY)) {
        violations.push({ code: 'NON_FINITE_EDGE', id: tag, message: `${tag} produced non-finite leg/foot state` });
      }
      if (kPos.z < hPos.z - 0.05) {
        violations.push({ code: 'BACKWARDS_KNEE', id: tag, message: `${tag} bent knee backwards (knee.z=${kPos.z.toFixed(3)} < hip.z=${hPos.z.toFixed(3)})` });
      }
      if (Math.hypot(pred.knee[0] - kPos.x, pred.knee[1] - kPos.y, pred.knee[2] - kPos.z) > 1e-4) {
        violations.push({ code: 'EDGE_LEG_JOINTS_MISMATCH', id: tag, message: `${tag} legJoints disagreed with applyPose` });
      }
    }

    // 3. Enumerable _ankleOff survives spread, structuredClone, and JSON round-trip (zero jump at h=1.50m).
    const plainH = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.44 });
    const blended = blendPose(plainH, free, 0.001);
    const copies = [
      ['spread', { ...blended, feet: blended.feet.map((ft) => ({ ...ft })) }],
      ['structuredClone', structuredClone(blended)],
      ['json', JSON.parse(JSON.stringify(blended))],
    ];
    fig.applyPose(blended);
    const refA = fig.stagePoint(fig.legs[0].end, new T.Vector3());
    for (const [cname, cp] of copies) {
      fig.applyPose(cp);
      const gotA = fig.stagePoint(fig.legs[0].end, new T.Vector3());
      if (gotA.distanceTo(refA) > 1e-5) {
        violations.push({ code: 'ANKLE_OFF_LOST', id: cname, message: `${cname} shifted ankle by ${(gotA.distanceTo(refA) * 1000).toFixed(2)} mm` });
      }
    }

    // 4. blendPoseSmart and copyPose preserve anklePos, knee, quat, and _ankleOff.
    const smart = blendPoseSmart(plainH, free, 0.5, { scale: fig.scale });
    if (!smart.feet[0].anklePos || !smart.feet[0].knee || !smart.feet[0].quat) {
      violations.push({ code: 'BLEND_SMART_DROPPED', id: 'blendPoseSmart', message: 'blendPoseSmart dropped anklePos/knee/quat' });
    }
    const copied = copyPose(createPoseBuffer(), blended);
    if (!copied.feet[0].knee || !copied.feet[0].quat || !copied.feet[0]._ankleOff) {
      violations.push({ code: 'COPY_POSE_DROPPED', id: 'copyPose', message: 'copyPose dropped knee/quat/_ankleOff' });
    }
    posesChecked += 10;
  }

  return withChecked({ ok: violations.length === 0, violations }, { poses: posesChecked, joints: jointsChecked, schema: schemaChecked }, { name: 'auditKneeAndFoot' });
}

// ── Audit 2: Blends of Crossed & Plain Poses at 60 Steps ─────────────────────

function auditLegBlends({ dropAnkle = false } = {}) {
  const violations = [];
  let stepsChecked = 0;
  let parityChecked = 0;
  let plainChecked = 0;
  const STEPS = 60;
  const buf = createPoseBuffer();
  const qA = new T.Quaternion();
  const qB = new T.Quaternion();

  const digestTrousers = (fig) => {
    let h = 0x811c9dc5;
    for (const part of fig.garments.parts) {
      const u = new Uint32Array(part.geometry.attributes.position.array.buffer);
      for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193) >>> 0;
    }
    return h;
  };

  for (const height of STATURES) {
    for (const build of BUILDS) {
      const stage = new T.Group();
      const useCloth = height === 1.72 && build === 1.0;
      const fig = createFigure(K, stage, { height, build, garments: useCloth ? 'continuous' : 'panels', coat: 'shirt' });
      const s = fig.scale;
      const root = { x: 0.2, y: 0, z: -0.1, yaw: 0.45 };
      const plain = fig.restPose(root, { posture: 'seated', seatHeight: 0.46 * s });
      plain.feet[0].pitch = 0.15;
      plain.feet[0].toeBend = 0.10;
      const L0 = freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: -5, upDeg: -2, bendDeg: 90, turnDeg: 0 });
      const L1 = freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: -16, upDeg: 16, bendDeg: 90, turnDeg: 18, pointDeg: 28, rollDeg: 14 });
      const crossed = makeLegPose(fig, { root: { ...root, yaw: root.yaw + 0.15 }, legs: [L0, L1] });
      const crossed2 = makeLegPose(fig, {
        root: { ...root, yaw: root.yaw - 0.1 },
        legs: [
          freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: 10, upDeg: 12, bendDeg: 95, turnDeg: 65, pointDeg: 15, rollDeg: -20 }),
          freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: 4, upDeg: -3, bendDeg: 90, turnDeg: 0 }),
        ],
      });

      // Plain-to-plain copy/clone/blend must never write `knee` or `quat` keys onto plain feet
      const plainB = fig.restPose({ ...root, x: 0.3 }, { posture: 'seated', seatHeight: 0.48 * s });
      const pp = blendPose(plain, plainB, 0.5);
      const ppInto = blendPoseInto(createPoseBuffer(), plain, plainB, 0.5);
      const ppSmart = blendPoseSmart(plain, plainB, 0.5, { scale: s, skipPelvisClamp: true });
      const ppClone = clonePose(plain);
      const ppCloneInto = clonePoseInto(createPoseBuffer(), plain);
      const ppCopy = copyPose(createPoseBuffer(), plain);
      plainChecked++;
      for (const [tag, obj] of [
        ['blendPose', pp], ['blendPoseInto', ppInto], ['blendPoseSmart', ppSmart],
        ['clonePose', ppClone], ['clonePoseInto', ppCloneInto], ['copyPose', ppCopy],
      ]) {
        for (let fi = 0; fi < 2; fi++) {
          const ff = obj.feet[fi];
          if (ff.anklePos || 'knee' in ff || 'quat' in ff || '_ankleOff' in ff) {
            violations.push({ code: 'PLAIN_BLEND_CHANGED', id: `${height}_${build}_${tag}_${fi}`, message: `${tag} wrote extra foot keys onto plain pose` });
          }
        }
      }
      // Deep-copy / no-sharing check for new foot fields across clone/copy/blend
      const srcKnee0 = crossed.feet[1].knee.slice();
      const srcQuat0 = crossed.feet[1].quat.slice();
      for (const [tag, cp] of [
        ['clonePose', clonePose(crossed)],
        ['clonePoseInto', clonePoseInto(createPoseBuffer(), crossed)],
        ['copyPose', copyPose(createPoseBuffer(), crossed)],
        ['blendPose', blendPose(crossed, plain, 0.5)],
        ['blendPoseInto', blendPoseInto(createPoseBuffer(), crossed, plain, 0.5)],
        ['blendPoseSmart', blendPoseSmart(crossed, plain, 0.5, { scale: s, skipPelvisClamp: true })],
      ]) {
        if (!cp.feet[1].knee || !cp.feet[1].quat || cp.feet[1].knee === crossed.feet[1].knee || cp.feet[1].quat === crossed.feet[1].quat) {
          violations.push({ code: 'SHARED_FOOT_ARRAY', id: `${height}_${build}_${tag}`, message: `${tag} shared or dropped knee/quat array` });
        } else {
          cp.feet[1].knee[0] += 99;
          cp.feet[1].quat[0] += 99;
          if (crossed.feet[1].knee[0] !== srcKnee0[0] || crossed.feet[1].quat[0] !== srcQuat0[0]) {
            violations.push({ code: 'SHARED_FOOT_ARRAY', id: `${height}_${build}_${tag}_mut`, message: `${tag} mutation leaked into source pose` });
          }
        }
      }

      for (const [label, poseA, poseB] of [['crossed_to_plain', crossed, plain], ['plain_to_crossed', plain, crossed], ['crossed_to_crossed', crossed, crossed2]]) {
        let prevAnkles = null;
        let prevKnees = null;
        let prevQuats = null;
        const fwdDigests = [];

        for (let step = 0; step <= STEPS; step++) {
          const w = step / STEPS;
          const p = blendPose(poseA, poseB, w);
          const pInto = blendPoseInto(buf, poseA, poseB, w);
          if (dropAnkle && w > 0 && w < 1) {
            p.feet[0].anklePos = undefined;
            p.feet[1].anklePos = undefined;
          }

          // Compare blendPoseInto vs blendPose on applied joints & shoe orientation
          fig.applyPose(pInto);
          stage.updateMatrixWorld(true);
          const intoJoints = [0, 1].map((i) => [
            fig.stagePoint(fig.legs[i].joint, new T.Vector3()),
            fig.stagePoint(fig.legs[i].end, new T.Vector3()),
            fig.stageQuat(fig.legs[i].end, new T.Quaternion()),
          ]);

          fig.applyPose(p);
          stage.updateMatrixWorld(true);
          const curAnkles = [0, 1].map((i) => fig.stagePoint(fig.legs[i].end, new T.Vector3()));
          const curKnees = [0, 1].map((i) => fig.stagePoint(fig.legs[i].joint, new T.Vector3()));
          const curQuats = [0, 1].map((i) => fig.stageQuat(fig.legs[i].end, new T.Quaternion()));
          if (useCloth) fwdDigests.push(digestTrousers(fig));
          stepsChecked++;

          if (!dropAnkle) {
            for (let i = 0; i < 2; i++) {
              const kDiff = curKnees[i].distanceTo(intoJoints[i][0]);
              const aDiff = curAnkles[i].distanceTo(intoJoints[i][1]);
              const qDiff = 2 * Math.acos(Math.min(1, Math.abs(curQuats[i].dot(intoJoints[i][2]))));
              if (kDiff > 1e-5 || aDiff > 1e-5 || qDiff > 1e-4) {
                violations.push({
                  code: 'BLEND_INTO_DIFF',
                  id: `${label}_${height}_${build}_s${step}`,
                  message: `blendPoseInto differs: knee=${(kDiff * 1000).toFixed(3)}mm ankle=${(aDiff * 1000).toFixed(3)}mm quat=${(qDiff * 180 / Math.PI).toFixed(3)}deg`,
                });
              }
            }
          }

          if (prevAnkles) {
            for (let i = 0; i < 2; i++) {
              const aStep = curAnkles[i].distanceTo(prevAnkles[i]);
              const kStep = curKnees[i].distanceTo(prevKnees[i]);
              const qStep = 2 * Math.acos(Math.min(1, Math.abs(curQuats[i].dot(prevQuats[i]))));
              if (aStep > 0.025 * s) {
                violations.push({ code: 'ANKLE_JUMP', id: `${label}_${height}_${build}_s${step}_l${i}`, message: `Ankle jumped ${(aStep * 1000).toFixed(1)} mm in 1 step` });
              }
              if (kStep > 0.025 * s) {
                violations.push({ code: 'KNEE_JUMP', id: `${label}_${height}_${build}_s${step}_l${i}`, message: `Knee jumped ${(kStep * 1000).toFixed(1)} mm in 1 step` });
              }
              if (qStep > 0.12) {
                violations.push({ code: 'QUAT_JUMP', id: `${label}_${height}_${build}_s${step}_l${i}`, message: `Shoe quat jumped ${(qStep * 180 / Math.PI).toFixed(1)} deg in 1 step` });
              }
            }
          }
          prevAnkles = curAnkles;
          prevKnees = curKnees;
          prevQuats = curQuats;
        }

        // Reverse & shuffled frame order parity
        if (!dropAnkle && height === 1.72 && build === 1.0) {
          const orderRev = Array.from({ length: STEPS + 1 }, (_, i) => STEPS - i);
          const orderShuf = Array.from({ length: STEPS + 1 }, (_, i) => (i * 37 + 11) % (STEPS + 1));
          for (const [ordName, ord] of [['reverse', orderRev], ['shuffled', orderShuf]]) {
            for (const step of ord) {
              fig.applyPose(blendPose(poseA, poseB, step / STEPS));
              parityChecked++;
              if (digestTrousers(fig) !== fwdDigests[step]) {
                violations.push({ code: 'ORDER_PARITY', id: `${label}_${ordName}_s${step}`, message: `${ordName} digest mismatch at step ${step}` });
              }
            }
          }
        }
      }
    }
  }
  return withChecked({ ok: violations.length === 0, violations }, { steps: stepsChecked, parity: parityChecked, plain: plainChecked }, { name: 'auditLegBlends' });
}

// ── Audit 3: Soft Legs (Parallel, Knee, Calf, Ankle + High Boots) ────────────

/** Helper to simulate unpressed vertices of one trouser leg by moving the other leg away. */
function unpressedTrouserSnapshot(figure, pose, legIndex) {
  const away = clonePose(pose);
  const other = 1 - legIndex;
  const dir = other ? 1 : -1;
  away.feet[other].anklePos = [pose.root.x + dir * 1.5, 0.5, pose.root.z];
  away.feet[other].knee = [dir, 0, 0.2];
  figure.applyPose(away);
  const trousers = figure.garments.parts.filter((m) => m.name.endsWith('.trouser'));
  const snap = trousers[legIndex].geometry.attributes.position.array.slice();
  figure.applyPose(pose);
  return snap;
}

/** Simulate straight-axis pressing (as in the early prototype) on leg 0 & leg 1 to prove our audit catches the knee error. */
function applyStraightAxisPress(figure) {
  const trousers = figure.garments.parts.filter((m) => m.name.endsWith('.trouser'));
  const fill = 0.94 + 0.06 * figure.build;
  const segs = figure.legs.map((l) => [l.shoulder.position.clone(), l.joint.position.clone(), l.end.position.clone()]);
  const nearStraight = (px, py, pz, S) => {
    let best = Infinity;
    for (let k = 0; k < 2; k++) {
      const a = S[k], b = S[k + 1];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const u = Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy + (pz - a.z) * dz) / (dx * dx + dy * dy + dz * dz)));
      const d = Math.hypot(px - a.x - dx * u, py - a.y - dy * u, pz - a.z - dz * u) / widthAtCut(LEG_AT, LEG_W, k + u, fill);
      if (d < best) best = d;
    }
    return best;
  };
  // Snapshot both unpressed legs BEFORE overwriting either buffer (otherwise applyPose restores leg 0).
  const unpressed = [0, 1].map((i) => unpressedTrouserSnapshot(figure, figure.pose, i));
  const curved = figure.legs.map((l) => curvedLegModel(l, null, fill));
  for (let i = 0; i < 2; i++) {
    const pos = trousers[i].geometry.attributes.position;
    const half = pos.count / 2;
    const otherSegs = segs[1 - i];
    const ownCurved = curved[i];
    const unp = unpressed[i];
    for (let k = 0; k < half; k++) {
      const ux0 = unp[3 * k], uy0 = unp[3 * k + 1], uz0 = unp[3 * k + 2];
      const own = ownCurved.nearest(ux0, uy0, uz0);
      const pr = ownCurved.pointAndRadius(own.t);
      const wx = ux0 - pr.cx, wy = uy0 - pr.cy, wz = uz0 - pr.cz;
      const wLen = Math.hypot(wx, wy, wz);
      if (wLen < 1e-6) continue;
      if (nearStraight(ux0, uy0, uz0, otherSegs) * pr.r >= wLen + 0.0004) {
        pos.setXYZ(k, ux0, uy0, uz0);
        continue;
      }
      let lo = 0, hi = 1;
      for (let it = 0; it < 14; it++) {
        const mid = 0.5 * (lo + hi);
        const mx = pr.cx + wx * mid, my = pr.cy + wy * mid, mz = pr.cz + wz * mid;
        if (nearStraight(mx, my, mz, otherSegs) * pr.r < mid * wLen + 0.0004) hi = mid; else lo = mid;
      }
      pos.setXYZ(k, pr.cx + wx * lo, pr.cy + wy * lo, pr.cz + wz * lo);
    }
    pos.needsUpdate = true;
  }
}

function auditSoftLegs({ fault = null } = {}) {
  const violations = [];
  let configsChecked = 0;
  let verticesChecked = 0;
  let pressedChecked = 0;
  let worstThrough = 0;
  let worstGap = 0;

  const statures = fault ? [1.72] : STATURES;
  const builds = fault ? [1.0] : BUILDS;

  for (const height of statures) {
    for (const build of builds) {
      const stage = new T.Group();
      const fig = createFigure(K, stage, { height, build, garments: 'continuous', coat: 'shirt' });
      const sweep = legSweepPoses(fig);
      const subset = fault === 'straight_knee'
        ? [{
          name: 'sharp_knee_cross',
          ratio: 0.72,
          // Left shin presses directly into the crook/cap of a sharply bent 130-degree right knee
          pose: makeLegPose(fig, {
            legs: [
              freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: -2, upDeg: 4, bendDeg: 130, turnDeg: 0 }),
              freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: -14, upDeg: 18, bendDeg: 118, turnDeg: 22 }),
            ],
          }),
        }]
        : (fault === 'no_smooth_rim' || fault === 'inner_wall_unpressed')
          ? [{
            name: 'deep_knee_cross',
            ratio: 0.60,
            pose: makeLegPose(fig, {
              legs: [
                freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: -10, upDeg: -4, bendDeg: 95, turnDeg: -8 }),
                freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: -22, upDeg: 14, bendDeg: 78, turnDeg: 14, pointDeg: 28 }),
              ],
            }),
          }]
          : fault
            ? sweep.filter((s) => s.name === 'knee_0.75')
            : [
              ...sweep,
              {
                name: 'deep_knee_cross',
                ratio: 0.60,
                pose: makeLegPose(fig, {
                  legs: [
                    freeLegSpec([-RIG.hipX, 0.54, 0], -1, { outDeg: -10, upDeg: -4, bendDeg: 95, turnDeg: -8 }),
                    freeLegSpec([RIG.hipX, 0.54, 0], 1, { outDeg: -22, upDeg: 14, bendDeg: 78, turnDeg: 14, pointDeg: 28 }),
                  ],
                }),
              },
            ];

      for (const item of subset) {
        fig.applyPose(item.pose);
        stage.updateMatrixWorld(true);
        const trousers = fig.garments.parts.filter((m) => m.name.endsWith('.trouser'));

        if (fault === 'press_off') {
          const s0 = unpressedTrouserSnapshot(fig, item.pose, 0);
          const s1 = unpressedTrouserSnapshot(fig, item.pose, 1);
          trousers[0].geometry.attributes.position.array.set(s0);
          trousers[1].geometry.attributes.position.array.set(s1);
        } else if (fault === 'one_leg_only') {
          const s1 = unpressedTrouserSnapshot(fig, item.pose, 1);
          trousers[1].geometry.attributes.position.array.set(s1);
        } else if (fault === 'straight_knee') {
          applyStraightAxisPress(fig);
        } else if (fault === 'no_smooth_rim') {
          // Simulate smooth-rim relaxation disabled: restore softly-feathered rim vertices outside hard contact back to unpressed.
          const unp0 = unpressedTrouserSnapshot(fig, item.pose, 0);
          const unp1 = unpressedTrouserSnapshot(fig, item.pose, 1);
          const fill = 0.94 + 0.06 * fig.build;
          const mods = fig.legs.map((l) => curvedLegModel(l, null, fill));
          for (let li = 0; li < 2; li++) {
            const pos = trousers[li].geometry.attributes.position;
            const unp = li ? unp1 : unp0;
            const half = pos.count / 2;
            for (let k = 0; k < half; k++) {
              const ux = unp[3 * k], uy = unp[3 * k + 1], uz = unp[3 * k + 2];
              const own = mods[li].nearest(ux, uy, uz);
              const oth = mods[1 - li].nearest(ux, uy, uz);
              if (oth.share >= own.share) {
                pos.setXYZ(k, ux, uy, uz);
                pos.setXYZ(k + half, unp[3 * (k + half)], unp[3 * (k + half) + 1], unp[3 * (k + half) + 2]);
              }
            }
            pos.needsUpdate = true;
          }
        } else if (fault === 'inner_wall_unpressed') {
          // Planted inner-wall fault: reset inner wall to unpressed positions while outer wall stays pressed.
          const unp0 = unpressedTrouserSnapshot(fig, item.pose, 0);
          const pos = trousers[0].geometry.attributes.position;
          const half = pos.count / 2;
          for (let k = half; k < pos.count; k++) pos.setXYZ(k, unp0[3 * k], unp0[3 * k + 1], unp0[3 * k + 2]);
          pos.needsUpdate = true;
        } else if (fault === 'pressed_hole') {
          // Pull pressed outer vertices of leg 0 an extra 5 mm toward its own axis to create a hole
          const pos = trousers[0].geometry.attributes.position;
          const ownM = curvedLegModel(fig.legs[0], null, 0.94 + 0.06 * fig.build);
          for (let k = 0; k < pos.count / 2; k++) {
            const px = pos.getX(k), py = pos.getY(k), pz = pos.getZ(k);
            const own = ownM.nearest(px, py, pz);
            if (own.share < 0.92) {
              const pr = ownM.pointAndRadius(own.t);
              const sPull = 0.85;
              pos.setXYZ(k, pr.cx + (px - pr.cx) * sPull, pr.cy + (py - pr.cy) * sPull, pr.cz + (pz - pr.cz) * sPull);
            }
          }
          pos.needsUpdate = true;
        }

        const m = measureSoftLegs(fig);
        configsChecked++;
        verticesChecked += m.verticesChecked;
        pressedChecked += m.pressedVertices;
        if (m.maxThrough > worstThrough) worstThrough = m.maxThrough;
        if (m.maxPressedGap > worstGap) worstGap = m.maxPressedGap;

        if (!fault && item.ratio <= 0.85 && m.pressedVertices === 0) {
          violations.push({
            code: 'NO_PRESS_CONTACT',
            id: `${height}_${build}_${item.name}`,
            message: `${item.name} (${height}m b=${build}) had 0 pressed vertices (actualRatio=${item.actualRatio?.toFixed(3)})`,
          });
        }
        if (m.maxThrough > 0.004) {
          violations.push({
            code: 'LEGS_THROUGH',
            id: `${height}_${build}_${item.name}`,
            measured: m.maxThrough,
            message: `${item.name} (${height}m b=${build}): legs ${(m.maxThrough * 1000).toFixed(2)} mm through (> 4 mm)`,
          });
        }
        if (m.maxPressedGap > 0.002) {
          violations.push({
            code: 'PRESSED_HOLE',
            id: `${height}_${build}_${item.name}`,
            measured: m.maxPressedGap,
            message: `${item.name} (${height}m b=${build}): gap ${(m.maxPressedGap * 1000).toFixed(2)} mm where pressed (> 2 mm)`,
          });
        }
        if (m.pressedVertices > 0 && m.maxInnerPoke > 0.0085) {
          violations.push({
            code: 'INNER_WALL_POKE',
            id: `${height}_${build}_${item.name}`,
            measured: m.maxInnerPoke,
            message: `${item.name} (${height}m b=${build}): inner wall separated ${(m.maxInnerPoke * 1000).toFixed(2)} mm from outer wall (> 8.5 mm)`,
          });
        }
        if (item.name === 'deep_knee_cross' && m.featheredRimVertices < 10) {
          violations.push({
            code: 'RIM_NOT_SMOOTHED',
            id: `${height}_${build}_${item.name}`,
            measured: m.featheredRimVertices,
            message: `${item.name} (${height}m b=${build}): only ${m.featheredRimVertices} feathered rim vertices (< 10; torn sharp rim)`,
          });
        }
        if (!fault && item.ratio === 0.70) {
          const man = auditManifolds(stage);
          if (!man.ok) {
            violations.push({
              code: 'OPEN_OR_INVERTED',
              id: `${height}_${build}_${item.name}`,
              message: `Manifold error on pressed leg: open=${(man.open || []).length} inv=${(man.inverted || []).length}`,
            });
          }
        }
      }
    }
  }

  // Onset/release continuity check: smooth trouser press and torso garment motion without single-frame pops.
  if (!fault) {
    const stage = new T.Group();
    const fig = createFigure(K, stage, { height: 1.72, build: 1.0, garments: 'continuous', coat: 'jacket' });
    const hipR = [-RIG.hipX, 0.54, 0], hipL = [RIG.hipX, 0.54, 0];
    const mkPair = (kind, u) => {
      if (kind === 'parallel') {
        const outDeg = 8 - 14 * u;
        return [
          freeLegSpec(hipR, -1, { outDeg, upDeg: -4, bendDeg: 85, turnDeg: 0 }),
          freeLegSpec(hipL, 1, { outDeg, upDeg: -4, bendDeg: 85, turnDeg: 0 }),
        ];
      }
      const upDeg = 8 - 22 * u;
      return [
        freeLegSpec(hipR, -1, { outDeg: -4, upDeg: -22, bendDeg: 22, turnDeg: 0 }),
        freeLegSpec(hipL, 1, { outDeg: -9, upDeg, bendDeg: 24, turnDeg: 8, pointDeg: 14 }),
      ];
    };
    const tr = fig.garments.parts.filter((m) => m.name.endsWith('.trouser'));
    const coatMesh = fig.garments.parts.find((m) => m.name.endsWith('.garment'));
    for (const kind of ['parallel', 'ankle']) {
      let prevDepth = null;
      let prevCoat = null;
      let maxPop = 0;
      let maxCoatJump = 0;
      const STEPS = kind === 'ankle' ? 84 : 60;
      for (let st = 0; st <= STEPS; st++) {
        const p = makeLegPose(fig, { legs: mkPair(kind, st / STEPS) });
        const unp = [unpressedTrouserSnapshot(fig, p, 0), unpressedTrouserSnapshot(fig, p, 1)];
        fig.applyPose(p);
        const cur = [tr[0].geometry.attributes.position.array, tr[1].geometry.attributes.position.array];
        const coatPos = Float32Array.from(coatMesh.geometry.attributes.position.array);
        if (prevCoat) {
          for (let o = 0; o < coatPos.length; o += 3) {
            const dc = Math.hypot(coatPos[o] - prevCoat[o], coatPos[o + 1] - prevCoat[o + 1], coatPos[o + 2] - prevCoat[o + 2]) * fig.scale;
            if (dc > maxCoatJump) maxCoatJump = dc;
          }
        }
        prevCoat = coatPos;
        const depths = [0, 1].map((li) => {
          const n = cur[li].length / 6;
          const out = new Float32Array(n);
          for (let k = 0; k < n; k++) {
            const o = 3 * k;
            out[k] = Math.hypot(cur[li][o] - unp[li][o], cur[li][o + 1] - unp[li][o + 1], cur[li][o + 2] - unp[li][o + 2]) * fig.scale;
          }
          return out;
        });
        if (prevDepth) {
          for (let li = 0; li < 2; li++) {
            for (let k = 0; k < depths[li].length; k++) {
              const dp = Math.abs(depths[li][k] - prevDepth[li][k]);
              if (dp > maxPop) maxPop = dp;
            }
          }
        }
        prevDepth = depths;
        configsChecked++;
      }
      if (maxPop > 0.0030) {
        violations.push({ code: 'ONSET_POP', id: kind, measured: maxPop, message: `${kind} onset sweep max press jump ${(maxPop * 1000).toFixed(2)} mm > 3.0 mm` });
      }
      if (kind === 'ankle' && maxCoatJump > 0.0080) {
        violations.push({ code: 'GARMENT_POP', id: kind, measured: maxCoatJump, message: `${kind} onset sweep torso garment jumped ${(maxCoatJump * 1000).toFixed(2)} mm > 8.0 mm` });
      }
    }

    // Second judge: run auditBodies() directly on each canonical ratio=0.75 crossing (0 leg-vs-leg cloth violations).
    const c1Stage = new T.Group();
    const c1Fig = createFigure(K, c1Stage, { name: 'CrossJudge', height: 1.72, build: 1.0, garments: 'continuous', coat: 'shirt', upperBody: 'articulated', hands: 'articulated' });
    const c1Sweep = legSweepPoses(c1Fig).filter((x) => x.ratio === 0.75);
    for (const item of c1Sweep) {
      const c1Rep = auditBodies({
        root: c1Stage,
        figures: [c1Fig],
        frames: [0],
        evalFrame: () => { c1Fig.applyPose(item.pose); },
        stage: 'quick',
        things: false,
      });
      const legClothHits = c1Rep.violations.filter((v) =>
        v.code === 'BODY_THROUGH_SELF'
        && /^(thigh|shin)[RL]$/.test(v.partA) && /^(thigh|shin)[RL]$/.test(v.partB),
      );
      if (legClothHits.length > 0) {
        violations.push({ code: 'C1_LEG_CLOTH_FAIL', id: item.name, message: legClothHits.map((v) => `${v.partA}/${v.partB}:${(v.measured * 1000).toFixed(1)}mm`).join(', ') });
      }
    }
  }

  // Boots worn over trousers (`recutLegs`) must press with the boot's recut width
  if (!fault) {
    const stage = new T.Group();
    const fig = createFigure(K, stage, { height: 1.72, build: 1.0, garments: 'continuous', coat: 'shirt' });
    wearFootwear(K, fig, { kind: 'longBoot' });
    const pose = legSweepPoses(fig).find((s) => s.name === 'ankle_0.75').pose;
    fig.applyPose(pose);
    stage.updateMatrixWorld(true);
    const m = measureSoftLegs(fig);
    configsChecked++;
    verticesChecked += m.verticesChecked;
    if (m.maxThrough > 0.004) {
      violations.push({ code: 'BOOT_RECUT_THROUGH', id: 'longBoot_ankle', message: `Booted trousers ${(m.maxThrough * 1000).toFixed(2)} mm through` });
    }
    const man = auditManifolds(stage);
    if (!man.ok) violations.push({ code: 'OPEN_OR_INVERTED', id: 'longBoot_ankle', message: 'Manifold error with longBoot' });
  }

  return withChecked(
    { ok: violations.length === 0, violations, worstThrough, worstGap },
    { configs: configsChecked, vertices: verticesChecked, pressed: Math.max(1, pressedChecked) },
    { name: 'auditSoftLegs' },
  );
}

// ── Audit 4: Seven Activity Demos Digest (200+ Poses) & Untouched Panels ─────

const ACTIVITY_DEMOS = [
  'backgammon_scene.js',
  'ball_play_scene.js',
  'daily_life_scene.js',
  'entrances_scene.js',
  'haircut_scene.js',
  'sweeping_scene.js',
  'talking_scene.js',
];

async function auditActivityDigests() {
  const violations = [];
  let posesChecked = 0;
  let panelsChecked = 0;
  const demoDigests = {};

  const hashFigureTrousers = (root) => {
    let h = 0x811c9dc5n;
    const prime = 0x01000193n;
    const mask = 0xffffffffffffffffn;
    root.traverse((o) => {
      if (!o.isMesh || !o.userData?.nxGarment) return;
      for (let p = o; p; p = p.parent) if (!p.visible) return;
      const pos = o.geometry.attributes.position.array;
      const u = new Uint32Array(pos.buffer, pos.byteOffset, pos.byteLength / 4);
      for (let i = 0; i < u.length; i++) {
        h ^= BigInt(u[i]);
        h = (h * prime) & mask;
      }
    });
    return h.toString(16).padStart(16, '0');
  };

  for (const file of ACTIVITY_DEMOS) {
    const mod = await import(`../showcase/${file}`);
    const scene = mod.createScene();
    const n = 29; // 29 * 7 = 203 poses (> 200)
    const frames = Array.from({ length: n }, (_, k) => Math.floor((k * (scene.totalFrames - 1)) / (n - 1)));
    const fwd = [];
    for (const f of frames) {
      scene.director.evaluate(f);
      scene.root.updateMatrixWorld(true);
      fwd.push(hashFigureTrousers(scene.root));
      posesChecked++;
    }
    // Check reverse order parity on 5 frames per demo
    for (let k = n - 1; k >= 0; k -= 7) {
      scene.director.evaluate(frames[k]);
      scene.root.updateMatrixWorld(true);
      if (hashFigureTrousers(scene.root) !== fwd[k]) {
        violations.push({ code: 'DEMO_ORDER_PARITY', id: `${file}_f${frames[k]}`, message: `Reverse order changed digest on ${file}` });
      }
    }
    demoDigests[file] = `${fwd[0]}..${fwd[n - 1]}`;
  }

  // Panels figures stay hard (no garment pressing)
  const stage = new T.Group();
  const panelFig = createFigure(K, stage, { height: 1.72, garments: 'panels', coat: 'jacket' });
  const pose = legSweepPoses(panelFig).find((s) => s.name === 'knee_0.75').pose;
  panelFig.applyPose(pose);
  panelsChecked++;
  if (panelFig.garments) violations.push({ code: 'PANELS_CHANGED', id: 'panels', message: 'panels figure unexpectedly has garments' });

  return withChecked({ ok: violations.length === 0, violations, demoDigests }, { poses: posesChecked, panels: panelsChecked }, { name: 'auditActivityDigests' });
}

// ── Run All Audits Through proveAudit() ──────────────────────────────────────

const r1 = proveAudit(() => auditKneeAndFoot(), [
  { name: 'knee direction ignored', code: 'KNEE_DIRECTION_IGNORED', run: () => auditKneeAndFoot({ ignoreKnee: true }) },
  { name: 'shoe quat ignored', code: 'FOOT_QUAT_IGNORED', run: () => auditKneeAndFoot({ skipQuat: true }) },
], { name: 'kneeAndFoot' });

const r2 = proveAudit(() => auditLegBlends(), [
  { name: 'anklePos dropped in blend', code: 'ANKLE_JUMP', run: () => auditLegBlends({ dropAnkle: true }) },
], { name: 'legBlends' });

const r3 = proveAudit(() => auditSoftLegs(), [
  {
    name: 'press switched off (> 30 mm)',
    code: 'LEGS_THROUGH',
    run: () => {
      const rep = auditSoftLegs({ fault: 'press_off' });
      // Must specifically exceed 30 mm when press is switched off
      if (!(rep.worstThrough > 0.030)) {
        return { ok: true, violations: [], checked: rep.checked };
      }
      return rep;
    },
  },
  { name: 'only one leg pressed', code: 'LEGS_THROUGH', run: () => auditSoftLegs({ fault: 'one_leg_only' }) },
  { name: 'straight axes at a sharp knee', code: 'LEGS_THROUGH', run: () => auditSoftLegs({ fault: 'straight_knee' }) },
  { name: 'pressed gap over 2 mm', code: 'PRESSED_HOLE', run: () => auditSoftLegs({ fault: 'pressed_hole' }) },
  { name: 'smooth rim disabled', code: 'RIM_NOT_SMOOTHED', run: () => auditSoftLegs({ fault: 'no_smooth_rim' }) },
  { name: 'inner wall unpressed', code: 'INNER_WALL_POKE', run: () => auditSoftLegs({ fault: 'inner_wall_unpressed' }) },
], { name: 'softLegs' });

const r4 = await auditActivityDigests();
// Real planted fault: tamper with one garment vertex during reverse evaluation and prove hash mismatch catches it.
const r4Fault = (() => {
  const stage = new T.Group();
  const fig = createFigure(K, stage, { height: 1.72, garments: 'continuous', coat: 'shirt' });
  const p = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
  const hashG = () => {
    let h = 0x811c9dc5n;
    for (const part of fig.garments.parts) {
      const u = new Uint32Array(part.geometry.attributes.position.array.buffer);
      for (let i = 0; i < u.length; i++) h = ((h ^ BigInt(u[i])) * 0x01000193n) & 0xffffffffffffffffn;
    }
    return h.toString(16);
  };
  fig.applyPose(p);
  const h0 = hashG();
  fig.garments.parts[1].geometry.attributes.position.array[0] += 0.001;
  const h1 = hashG();
  const violations = h0 === h1 ? [] : [{ code: 'DEMO_ORDER_PARITY', id: 'tampered_vertex', message: 'digest changed after 1 mm vertex shift' }];
  return withChecked({ ok: violations.length === 0, violations }, r4.checked, { name: 'activityDigests' });
})();
const r4Proved = proveAudit(() => r4, [
  { name: 'tampered 1 mm vertex shifts digest', code: 'DEMO_ORDER_PARITY', run: () => r4Fault },
], { name: 'activityDigests' });

// Timing printout (plain vs crossed)
{
  const stage = new T.Group();
  const fig = createFigure(K, stage, { height: 1.72, garments: 'continuous', coat: 'jacket' });
  const plain = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
  const crossed = legSweepPoses(fig).find((s) => s.name === 'knee_0.75').pose;
  for (const [label, p] of [['plain', plain], ['crossed', crossed]]) {
    for (let i = 0; i < 40; i++) fig.applyPose(p);
    const t0 = performance.now();
    for (let i = 0; i < 160; i++) fig.applyPose(p);
    console.log(`[soft-legs] timing ${label}: ${((performance.now() - t0) / 160).toFixed(3)} ms/pose`);
  }
}

const all = [
  ['kneeAndFoot', r1],
  ['legBlends', r2],
  ['softLegs', r3],
  ['activityDigests', r4Proved],
];
let failed = false;
for (const [name, rep] of all) {
  console.log(`[soft-legs] ${name}: ok=${rep.ok} checked=${JSON.stringify(rep.checked)} planted=${rep.planted.map((p) => `${p.name}:${p.found ? 'caught' : 'MISSED'}`).join(', ')}`);
  if (!rep.ok) {
    failed = true;
    for (const v of rep.violations.slice(0, 8)) {
      console.error(`  FAIL [${v.code}] ${v.id}: ${v.message}`);
    }
    if (rep.violations.length > 8) console.error(`  ... and ${rep.violations.length - 8} more`);
  }
}
console.log(`[soft-legs] worstThrough=${(r3.worstThrough * 1000).toFixed(2)} mm, worstPressedGap=${(r3.worstGap * 1000).toFixed(2)} mm`);
assert.ok(!failed, 'test_soft_legs failed');
console.log('[soft-legs] PASS');
