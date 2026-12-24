#!/usr/bin/env node
/**
 * NEngine Seat-Fit Verification Suite: settled fit, drawn-seat cloth and thighs, sitting down and rising
 *
 *   1. Palm to cloth or furniture straight below <= 35 mm and arm-in-coat <= 30 mm
 *   2. Sitting down, settling and rising: no joint jumps, cloth steps no larger than without the seat
 *   4. Drawn shoe state matches `feet` ('flat'|'heels'|'rung'|'hang'); no hanging > 1.50 m below 54 cm;
 *      56 cm stool reaches the floor; bar stool puts feet on rung when reachable
 *   5. Pelvis over drawn seat, cushion child adds back support, planted low rear rim is NOT a backrest,
 *      and seated thighs flatten AND broaden (area-preserving oval) as watertight manifolds
 *   6. `back: true` within 10 mm of drawn backrest; shell_lounge, club_tub, pavilion_lounge lean at 1.72 & 1.88 m
 *   7. Backgammon, haircut (with barber hand), and paired tables (1.56..1.95 m): hands on table, clear of table
 *   8. 3-order seek parity (forward / reverse / shuffled) with two chairs side by side & hidden-at-measure parity
 *   9. Crouch, walk, stairs and manual seat specs match earlier digests and exact `pose.feet[i]` keys
 *  10. Interleaved paired `applyPose()` coat+thigh on the seat cost <= 15 % of a pose & `proveAudit` planted faults
 *
 * Run: node tests/test_seat_fit.mjs
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { THREE as T, createAtelier, createDigest } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as S from '../src/library/seating.js';
import * as C from '../src/characters/index.js';
import * as V from '../src/validation/index.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { rayTriangle } from '../src/validation/geometry.js';
import { withChecked, proveAudit } from '../src/validation/proof.js';
import { seatProfile, fitSeat, hipHeight, seatSink, seatYield } from '../src/characters/seat_fit.js';

const K = createAtelier('archival_paper');
let passed = 0;
let failed = 0;
const only = process.argv[2] ? new RegExp(process.argv[2]) : null; // e.g. `node tests/test_seat_fit.mjs palm`
async function test(name, fn) {
  if (only && !only.test(name)) return;
  try {
    const note = await fn();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err.message.split('\n').slice(0, 6).join('\n         ')}`);
  }
}

const SHEET_SEATS = [
  'chair.bentwood_cafe', 'chair.klismos', 'chair.horseshoe_folding', 'chair.shell_lounge',
  'chair.club_tub', 'chair.strap_tube', 'chair.milking_stool', 'sofa.chesterfield',
  'sofa.luohan_bed', 'sofa.backed_bench', 'chair.loop_bar_stool', 'lecture56',
];
const STATURES = [1.56, 1.72, 1.88];

function makeSeat(root, id) {
  return id === 'lecture56' ? L.createLectureStool(K, root, { name: 'Seat', seatY: 0.56 })
    : id.startsWith('create') ? L[id](K, root, { name: 'Seat' })
      : S.createSeating(K, root, id, { name: 'Seat' });
}

function worldTris(obj) {
  const out = [];
  const v = new T.Vector3();
  obj.updateWorldMatrix(true, true);
  obj.traverse((o) => {
    if (!o.visible || !o.isMesh || o.isInstancedMesh) return;
    const pos = o.geometry.attributes.position, ix = o.geometry.index;
    const n = ix ? ix.count : pos.count;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(o.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return Float64Array.from(out);
}

function rayDown(tris, x, y, z, maxD = 1.5) {
  let best = Infinity;
  for (let i = 0; i < tris.length; i += 9) {
    if (Math.min(tris[i], tris[i + 3], tris[i + 6]) > x || Math.max(tris[i], tris[i + 3], tris[i + 6]) < x) continue;
    if (Math.min(tris[i + 2], tris[i + 5], tris[i + 8]) > z || Math.max(tris[i + 2], tris[i + 5], tris[i + 8]) < z) continue;
    const d = rayTriangle(x, y, z, 0, -1, 0, tris, i);
    if (d > 0 && d < best && d <= maxD) best = d;
  }
  return best;
}

function digestPoseAndCloth(figure, pose) {
  const d = createDigest();
  d.mix(pose.hips.dx, pose.hips.dy, pose.hips.dz, pose.hips.pitch, pose.spine.pitch);
  for (let i = 0; i < 2; i++) {
    d.mix(...pose.feet[i].pos, pose.feet[i].yaw || 0, pose.feet[i].pitch || 0);
    d.mix(...pose.hands[i].pos, pose.hands[i].swivel || 0);
  }
  if (figure.garments) {
    for (const part of figure.garments.parts) {
      const a = part.geometry.attributes.position.array;
      for (let i = 0; i < a.length; i += 9) d.mix(a[i], a[i + 1], a[i + 2]);
    }
  }
  return d.hex();
}

// ── Test 1: Palm support <= 35 mm & arm-in-coat <= 30 mm ─────────────────────

console.log('\nTest 1: Palm support and arm-in-coat budget');
await test('palm straight down to cloth or furniture <= 35 mm and arm-in-coat <= 30 mm (12 seats x 3 statures)', () => {
  let worstAir = 0, worstArmCoat = 0, armCount = 0, checked = 0;
  for (const [si, id] of SHEET_SEATS.entries()) {
    for (const h of STATURES) {
      const root = new T.Group();
      const piece = makeSeat(root, id);
      const coat = ['shirt', 'jacket', 'overcoat'][si % 3];
      const fig = C.createFigure(K, root, { name: 'P', height: h, coat, garments: 'continuous', hands: 'articulated', armPosture: 'relaxed', upperBody: 'articulated' });
      root.updateMatrixWorld(true);
      const places = piece.userData.anchors?.places?.length ?? 1;
      const at = Math.min(1, places - 1);
      const ctx = C.seatContextOf(fig, piece, { placeIndex: at });
      const fit = fitSeat(fig, ctx, { goal: 'settled' });
      fig.applyPose(fit.pose);
      root.updateMatrixWorld(true);

      const clothT = Float64Array.from(fig.garments.parts.flatMap((m) => [...worldTris(m)]));
      const seatT = worldTris(piece);
      const under = new Float64Array(clothT.length + seatT.length);
      under.set(clothT, 0);
      under.set(seatT, clothT.length);
      for (let i = 0; i < 2; i++) {
        const g = fig.state.hands[i].grasp;
        const d = rayDown(under, g.x, g.y + 0.03, g.z) - 0.03;
        assert.ok(Number.isFinite(d) && d <= 0.035, `${id} ${h} m hand ${i}: ${(d * 1000).toFixed(1)} mm > 35 mm`);
        if (d > worstAir) worstAir = d;
        if (fit.on[i].kind === 'arm') armCount++;
      }
      const b = auditBodies({ root, figures: { P: fig }, evalFrame: () => fig.applyPose(fit.pose), start: 0, end: 1 });
      for (const v of b.violations) {
        if (v.code === 'BODY_THROUGH_SELF' && /arm|palm|index|middle|ring|little|thumb/.test(v.partA + v.partB) && /trunk/.test(v.partA + v.partB)) {
          if (v.measured > worstArmCoat) worstArmCoat = v.measured;
          assert.ok(v.measured <= 0.030, `${id} ${h} m ${v.partA}/${v.partB}: ${(v.measured * 1000).toFixed(1)} mm > 30 mm`);
        }
      }
      checked++;
    }
  }
  assert.ok(armCount > 0, 'armrest rule never used an armrest');
  return `${checked} poses, max palm air ${(worstAir * 1000).toFixed(1)} mm, max arm-in-coat ${(worstArmCoat * 1000).toFixed(1)} mm, ${armCount} armrest hands`;
});

// ── Test 2: Sitting down and rising without a jump ───────────────────────────

console.log('\nTest 2: Sitting down, settling and rising');
await test('transfer has no jump in joints or cloth, ends included (4 seats x 2 statures)', () => {
  const N = 180, v = new T.Vector3();
  let worstJoint = 0, worstCloth = 0, checked = 0;
  const stepOf = (a, b) => {
    let most = 0;
    for (let k = 0; k < a.length; k += 3) most = Math.max(most, Math.hypot(a[k] - b[k], a[k + 1] - b[k + 1], a[k + 2] - b[k + 2]));
    return most;
  };
  for (const id of ['chair.bentwood_cafe', 'chair.club_tub', 'chair.loop_bar_stool', 'chair.shell_lounge']) for (const h of [1.56, 1.88]) {
    const cloth = { on: 0, off: 0 };
    for (const mode of ['on', 'off']) {
      const root = new T.Group();
      const piece = makeSeat(root, id);
      const fig = C.createFigure(K, root, { name: 'P', height: h, coat: 'jacket', garments: 'continuous', hands: 'articulated', armPosture: 'relaxed', upperBody: 'articulated' });
      root.updateMatrixWorld(true);
      const ctx = C.seatContextOf(fig, piece);
      let lastJoints = null, lastCloth = null;
      for (let i = 0; i <= N; i++) {
        const pose = C.poseSitAndSettle(fig, { piece, context: ctx, u: i / N });
        if (mode === 'off') fig.seats = null;
        fig.applyPose(pose);
        root.updateMatrixWorld(true);
        const joints = [...fig.arms, ...fig.legs].flatMap((l) => [l.joint, l.end]).concat(fig.hips, fig.thoracic, fig.head).flatMap((o) => o.getWorldPosition(v).toArray());
        const drawn = fig.garments.parts.map((m) => Float32Array.from(m.geometry.attributes.position.array));
        if (lastJoints) {
          worstJoint = Math.max(worstJoint, stepOf(joints, lastJoints));
          drawn.forEach((a, k) => { cloth[mode] = Math.max(cloth[mode], stepOf(a, lastCloth[k])); });
        }
        lastJoints = joints; lastCloth = drawn; checked++;
      }
    }
    assert.ok(cloth.on <= cloth.off + 0.005, `${id} ${h} m: cloth steps ${(cloth.on * 1000).toFixed(1)} mm on the seat, ${(cloth.off * 1000).toFixed(1)} mm without it`);
    worstCloth = Math.max(worstCloth, cloth.on - cloth.off);
  }
  assert.ok(worstJoint <= 0.035, `a joint steps ${(worstJoint * 1000).toFixed(1)} mm in one of ${N} steps`);
  return `${checked} steps, largest joint step ${(worstJoint * 1000).toFixed(1)} mm, seat adds at most ${(worstCloth * 1000).toFixed(1)} mm to a cloth step`;
});

// ── Test 4: Feet state matches drawn shoes, 56 cm stool & bar stool rung ─────

console.log('\nTest 4: Drawn feet state, 56 cm stool, and bar stool rung');
await test('feet label matches drawn shoe state; no adult > 1.50 m hangs below 54 cm; lecture56 floor; bar stool rung', () => {
  let checked = 0;
  for (const id of [...SHEET_SEATS, 'chair.pavilion_lounge', 'chair.windsor_comb']) {
    for (const h of [1.2, ...STATURES]) {
      const root = new T.Group();
      const piece = makeSeat(root, id);
      const fig = C.createFigure(K, root, { name: 'P', height: h, coat: 'jacket', armPosture: 'relaxed', hands: 'articulated' });
      root.updateMatrixWorld(true);
      const at = Math.min(1, (piece.userData.anchors?.places?.length ?? 1) - 1);
      const ctx = C.seatContextOf(fig, piece, { placeIndex: at });
      const fit = fitSeat(fig, ctx, { goal: 'settled' });
      fig.applyPose(fit.pose);
      root.updateMatrixWorld(true);
      const sole = Math.min(...fig.state.feet.map((x) => x.soleY));
      const pitch = Math.max(...fit.pose.feet.map((x) => Math.abs(x.pitch || 0)));
      if (fit.feet === 'flat') assert.ok(sole <= 0.004 && pitch <= 0.025, `${id} ${h}: flat has sole=${sole}, pitch=${pitch}`);
      else if (fit.feet === 'heels') assert.ok(sole <= 0.004 && pitch > 0.02, `${id} ${h}: heels has sole=${sole}, pitch=${pitch}`);
      else if (fit.feet === 'rung') assert.ok(ctx.footRail && sole > 0.05 && sole <= ctx.footRail.y + 0.03, `${id} ${h}: rung sole=${sole}, rail=${ctx.footRail?.y}`);
      else if (fit.feet === 'hang') assert.ok(sole > 0.015, `${id} ${h}: hang has sole=${sole}`);
      else assert.fail(`unknown feet state ${fit.feet}`);
      if (h > 1.50 && ctx.seatY < 0.54) assert.notEqual(fit.feet, 'hang', `${id} ${h} m (seatY=${ctx.seatY}) must not hang`);
      if (id === 'lecture56' && h >= 1.56) assert.ok((fit.feet === 'flat' || fit.feet === 'heels') && sole <= 0.004, `lecture56 ${h} m must reach floor (got ${fit.feet}, sole=${sole})`);
      if (id === 'chair.loop_bar_stool' && h >= 1.56) assert.equal(fit.feet, 'rung', `loop_bar_stool ${h} m must use rung (got ${fit.feet})`);
      checked++;
    }
  }
  return `${checked} poses verified across flat/heels/rung/hang`;
});

// ── Test 5: Seat under pelvis, low rim planted fault, cushion child, oval thigh ─

console.log('\nTest 5: Seat under pelvis, low rim fault, cushion child, and oval thigh');
await test('pelvis stays over drawn seat; 11 cm rear stool rim is NOT read as a backrest', () => {
  const root = new T.Group();
  const stool = L.createLectureStool(K, root, { name: 'RimStool', seatY: 0.46 });
  // Plant a 11 cm raised rear rim (below the 16 cm real-backrest threshold).
  const rim = K.box(stool, K.mat('#7A5638', 0.9, 0), 0, 0.515, -0.155, 0.30, 0.11, 0.03);
  rim.name = 'rearRim';
  root.updateMatrixWorld(true);
  const fig = C.createFigure(K, root, { name: 'P', height: 1.72, coat: 'jacket', armPosture: 'relaxed', hands: 'articulated' });
  const ctx = C.seatContextOf(fig, stool);
  const prof = seatProfile(ctx);
  assert.equal(prof.hasBack, false, `11 cm stool rim must not set hasBack (backTopY=${prof.backTopY})`);
  const fit = fitSeat(fig, ctx, { goal: 'settled' });
  assert.equal(fit.back, false, '11 cm stool rim must not cause back: true');
  assert.ok(fit.z >= prof.rear && fit.z <= prof.front, `pelvis z=${fit.z} left stool [${prof.rear}, ${prof.front}]`);
  assert.ok(prof.top(fit.pose.hips.dx, fit.z) > ctx.seatY - 0.05, 'no drawn seat under pelvis');
  return `z=${(fit.z * 1000).toFixed(1)} mm inside [${(prof.rear * 1000).toFixed(0)}, ${(prof.front * 1000).toFixed(0)}] mm, hasBack=false`;
});

await test('adding a backrest cushion child lets 1.56 m lean on Chesterfield without extra code', () => {
  const root = new T.Group();
  const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Sofa' });
  const pl = sofa.userData.anchors.places[1];
  const fig = C.createFigure(K, root, { name: 'Short', height: 1.56, coat: 'shirt', armPosture: 'relaxed', hands: 'articulated' });
  root.updateMatrixWorld(true);
  const ctx = C.seatContextOf(fig, sofa, { placeIndex: 1 });
  const bare = fitSeat(fig, ctx, { goal: 'settled' });
  assert.equal(bare.back, false, 'bare Chesterfield should sit free at 1.56 m');
  const cu = K.box(sofa, K.mat('#C9A24A', 0.95, 0), pl.position.x, 0.64, -0.20, 0.44, 0.38, 0.22);
  cu.rotation.x = -0.2;
  cu.name = 'cushion';
  root.updateMatrixWorld(true);
  const withCu = fitSeat(fig, ctx, { goal: 'settled' });
  assert.equal(withCu.back, true, 'Chesterfield with backrest cushion must lean at 1.56 m');
  return `bare back=false -> with cushion back=true (lean ${(withCu.lean * 180 / Math.PI).toFixed(1)} deg)`;
});

await test('seatSink/seatYield come from softness.js; pressed thigh flattens AND broadens (watertight manifold)', () => {
  const root = new T.Group();
  const woodChair = S.createSeating(K, root, 'chair.bentwood_cafe', { name: 'Chair' });
  const softChair = S.createSeating(K, root, 'chair.club_tub', { name: 'Tub' });
  softChair.position.set(2, 0, 0);
  const fig = C.createFigure(K, root, { name: 'Sitter', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed', hands: 'articulated' });
  const tall = C.createFigure(K, root, { name: 'Tall', height: 1.88, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed', hands: 'articulated' });
  root.updateMatrixWorld(true);
  const ctx = C.seatContextOf(fig, woodChair);
  const softCtx = C.seatContextOf(fig, softChair);
  assert.equal(seatSink(fig, ctx, 0), 0, 'hard bentwood chair must have 0 cushion sink');
  const tubSink172 = seatSink(fig, softCtx, 0);
  const tubSink188 = seatSink(tall, softCtx, 0);
  assert.ok(tubSink172 > 0.008 && tubSink172 < 0.060, `club_tub cushion sink out of physical band: ${(tubSink172 * 1000).toFixed(1)} mm`);
  assert.ok(tubSink188 > tubSink172, `heavier sitter must sink deeper (${(tubSink188 * 1000).toFixed(1)} vs ${(tubSink172 * 1000).toFixed(1)} mm)`);
  assert.ok(seatYield(fig, softCtx, 0) > seatYield(fig, ctx, 0), 'cushion total yield must exceed wooden board yield');
  const fit = fitSeat(fig, ctx, { goal: 'settled' });
  // Compare leg mesh with seat registered vs without seat registered (same pose!).
  fig.applyPose(fit.pose);
  root.updateMatrixWorld(true);
  const prof = seatProfile(ctx);
  const legMesh = fig.garments.parts.find((m) => /trouser/i.test(m.name));
  const spanOf = (mesh) => {
    const pos = mesh.geometry.attributes.position, v = new T.Vector3();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(ctx.worldToPlace);
      if (v.z < prof.rear + 0.02 || v.z > prof.front - 0.03) continue;
      if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
    }
    return { w: maxX - minX, h: maxY - minY, minY };
  };
  const onSeat = spanOf(legMesh);
  assert.ok(V.auditManifolds(fig.root).ok, 'pressed thigh garment must remain a closed watertight manifold');
  const savedSeats = fig.seats;
  fig.seats = null;
  fig.applyPose(fit.pose);
  root.updateMatrixWorld(true);
  const offSeat = spanOf(legMesh);
  fig.seats = savedSeats;
  assert.ok(onSeat.minY > offSeat.minY + 0.002, `thigh did not flatten upward (on=${onSeat.minY.toFixed(4)} vs off=${offSeat.minY.toFixed(4)})`);
  assert.ok(onSeat.w > offSeat.w + 0.0015, `thigh did not broaden laterally (on=${(onSeat.w * 1000).toFixed(1)} mm vs off=${(offSeat.w * 1000).toFixed(1)} mm)`);
  return `tubSink=${(tubSink172 * 1000).toFixed(1)}/${(tubSink188 * 1000).toFixed(1)} mm, thigh +${((onSeat.minY - offSeat.minY) * 1000).toFixed(1)} mm flat & +${((onSeat.w - offSeat.w) * 1000).toFixed(1)} mm wide, manifold ok`;
});

// ── Test 6: Back contact <= 10 mm and three lounge chairs lean ───────────────

console.log('\nTest 6: Back contact and three lounge chairs');
await test('shell_lounge, club_tub, pavilion_lounge lean at 1.72 & 1.88 m; back:true stays within 10 mm of drawn back', () => {
  const mustLean = ['chair.shell_lounge', 'chair.club_tub', 'chair.pavilion_lounge'];
  let worstGap = 0, leaned = 0;
  for (const id of [...mustLean, 'chair.bentwood_cafe', 'chair.klismos', 'chair.horseshoe_folding', 'chair.strap_tube', 'sofa.backed_bench']) {
    for (const h of [1.72, 1.88]) {
      const root = new T.Group();
      const piece = makeSeat(root, id);
      const fig = C.createFigure(K, root, { name: 'P', height: h, coat: 'jacket', armPosture: 'relaxed', hands: 'articulated', upperBody: 'articulated' });
      root.updateMatrixWorld(true);
      const at = Math.min(1, (piece.userData.anchors?.places?.length ?? 1) - 1);
      const ctx = C.seatContextOf(fig, piece, { placeIndex: at });
      const fit = fitSeat(fig, ctx, { goal: 'settled' });
      if (mustLean.includes(id)) assert.equal(fit.back, true, `${id} ${h} m MUST lean (got back: false)`);
      if (!fit.back) continue;
      leaned++;
      fig.applyPose(fit.pose);
      root.updateMatrixWorld(true);
      const prof = seatProfile(ctx);
      // Measure gap from clothed back vertices (or rig back points) to drawn backrest.
      const v = new T.Vector3();
      let minGap = Infinity;
      for (const part of fig.garments.parts) {
        if (!/garment/i.test(part.name)) continue;
        const pos = part.geometry.attributes.position;
        for (let i = 0; i < pos.count; i += 3) {
          v.fromBufferAttribute(pos, i).applyMatrix4(part.matrixWorld).applyMatrix4(ctx.worldToPlace);
          if (v.y <= prof.low + 0.02 || Math.abs(v.x) > 0.14) continue;
          const bz = prof.back(v.x, v.y);
          if (bz > -Infinity) minGap = Math.min(minGap, v.z - bz);
        }
      }
      assert.ok(minGap <= 0.010 && minGap >= -0.012, `${id} ${h} m back gap ${(minGap * 1000).toFixed(1)} mm outside [-12, 10] mm`);
      if (minGap > worstGap) worstGap = minGap;
    }
  }
  return `${leaned} leaning cases (all 6 lounge pairs lean), max back gap ${(worstGap * 1000).toFixed(1)} mm`;
});

// ── Test 7: Backgammon, haircut, and paired tables ───────────────────────────

console.log('\nTest 7: Backgammon, haircut, and paired tables');
await test('paired tables (danish_round, art_nouveau_desk, accessible) at 1.56..1.95 m: hands on table, clear of table', () => {
  const pairs = [
    ['table.danish_round', 'chair.bentwood_cafe'],
    ['table.art_nouveau_desk', 'chair.klismos'],
    ['table.accessible', 'chair.windsor_comb'],
  ];
  let checked = 0;
  for (const [tid, cid] of pairs) {
    for (const h of [1.56, 1.72, 1.88, 1.95]) {
      const root = new T.Group();
      const table = S.createSeating(K, root, tid, { name: 'Table' });
      const chair = S.createSeating(K, root, cid, { name: 'Chair' });
      S.pairSeating(chair, table);
      const fig = C.createFigure(K, root, { name: 'Diner', height: h, coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated', upperBody: 'articulated' });
      root.updateMatrixWorld(true);
      const ctx = C.seatContextOf(fig, chair);
      assert.ok(ctx.table, `${cid} + ${tid}: table not detected by seatContextOf`);
      const fit = fitSeat(fig, ctx, { goal: 'settled' });
      assert.ok(fit.feet === 'flat' || fit.feet === 'heels', `${cid} + ${tid} ${h} m: feet ${fit.feet} not on floor`);
      assert.ok(fit.on[0].kind === 'table' && fit.on[1].kind === 'table', `${cid} + ${tid} ${h} m: hands not on table (${fit.on.map((x) => x.kind)})`);
      fig.applyPose(fit.pose);
      root.updateMatrixWorld(true);
      const b = auditBodies({ root, figures: { Diner: fig }, evalFrame: () => fig.applyPose(fit.pose), start: 0, end: 1 });
      const tableHits = b.violations.filter((v) => v.code === 'BODY_THROUGH_THING' && /Table/i.test(v.with || '') && v.measured > 0.010);
      assert.equal(tableHits.length, 0, `${cid} + ${tid} ${h} m table hits: ${tableHits.map((v) => `${v.partA}/${v.with}:${(v.measured * 1000).toFixed(0)}mm`).join(', ')}`);
      checked++;
    }
  }
  return `${checked} paired-table configurations clean, hands on table`;
});

await test('backgammon_scene and haircut_scene pass their contact audits on settled/seated sitters', async () => {
  const { default: createBg } = await import('../showcase/backgammon_scene.js');
  const bg = createBg({ width: 640, height: 360 });
  const bgAud = C.auditBackgammon(bg.plan, { from: 0, to: 3.5 });
  assert.ok(bgAud.ok, `backgammon failed: ${bgAud.violations.map((v) => v.code).join(', ')}`);
  const { default: createHc } = await import('../showcase/haircut_scene.js');
  const hc = createHc({ width: 640, height: 360, garments: 'panels' });
  const hcAud = C.auditHaircut(hc.plan, { from: hc.plan.strokes[0].t, to: hc.plan.strokes[0].t + hc.plan.strokes[0].up });
  assert.ok(hcAud.ok, `haircut failed: ${hcAud.violations.map((v) => v.code).join(', ')}`);
  return `backgammon ok (${bgAud.checked.frames} f) + haircut ok (${hcAud.checked.frames} f)`;
});

// ── Test 8: 3-order seek parity (two chairs side by side) + hidden seat ──────

console.log('\nTest 8: Three-order parity with two chairs and hidden-at-measure parity');
await test('forward/reverse/shuffled seek parity with two chairs side by side (nearest seat, no bleed)', () => {
  const root = new T.Group();
  const cA = S.createSeating(K, root, 'chair.bentwood_cafe', { name: 'ChairA', x: -0.55, z: 0 });
  const cB = S.createSeating(K, root, 'chair.shell_lounge', { name: 'ChairB', x: 0.55, z: 0 });
  const fig = C.createFigure(K, root, { name: 'Mover', height: 1.72, coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' });
  root.updateMatrixWorld(true);
  const ctxA = C.seatContextOf(fig, cA), ctxB = C.seatContextOf(fig, cB);
  const evalAt = (i) => {
    const p = i < 4
      ? C.poseSettleBack(fig, { context: ctxA, u: i / 3 })
      : C.poseSettleBack(fig, { context: ctxB, u: (i - 4) / 3 });
    fig.applyPose(p);
    root.updateMatrixWorld(true);
    return digestPoseAndCloth(fig, p);
  };
  const fwd = Array.from({ length: 8 }, (_, i) => evalAt(i));
  const rev = Array.from({ length: 8 }, (_, i) => evalAt(7 - i)).reverse();
  const order = [5, 1, 7, 0, 3, 6, 2, 4];
  const shuf = new Array(8);
  for (const i of order) shuf[i] = evalAt(i);
  assert.deepEqual(rev, fwd, 'reverse order differed from forward');
  assert.deepEqual(shuf, fwd, 'shuffled order differed from forward');
  // Verify ChairA is NOT affected by ChairB having been registered in `figure.seats`.
  const aloneRoot = new T.Group();
  const aloneA = S.createSeating(K, aloneRoot, 'chair.bentwood_cafe', { name: 'ChairA', x: -0.55, z: 0 });
  const aloneF = C.createFigure(K, aloneRoot, { name: 'Mover', height: 1.72, coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' });
  aloneRoot.updateMatrixWorld(true);
  const pAlone = C.poseSettleBack(aloneF, { piece: aloneA, u: 1 });
  aloneF.applyPose(pAlone);
  aloneRoot.updateMatrixWorld(true);
  assert.equal(fwd[3], digestPoseAndCloth(aloneF, pAlone), 'adjacent ChairB bled into ChairA drape');
  return '8 frames x 3 orders bit-exact + 0 bleed between side-by-side chairs';
});

await test('seat hidden when measured produces bit-identical fit and draped cloth to visible seat', () => {
  const run = (hideAtSetup) => {
    const root = new T.Group();
    const chair = S.createSeating(K, root, 'chair.shell_lounge', { name: 'Lounge' });
    const fig = C.createFigure(K, root, { name: 'P', height: 1.72, coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' });
    if (hideAtSetup) chair.visible = false;
    root.updateMatrixWorld(true);
    const ctx = C.seatContextOf(fig, chair);
    const fit = fitSeat(fig, ctx, { goal: 'settled' });
    chair.visible = true;
    fig.applyPose(fit.pose);
    root.updateMatrixWorld(true);
    return { back: fit.back, feet: fit.feet, hex: digestPoseAndCloth(fig, fit.pose) };
  };
  const vis = run(false);
  const hid = run(true);
  assert.deepEqual(hid, vis, 'hidden-at-measure seat differed from visible seat');
  return `bit-exact (${vis.hex})`;
});

await test('who sat on a wide or narrow seat stands up there in the same cloth as somebody who never sat', () => {
  let checked = 0;
  for (const id of ['sofa.chesterfield', 'sofa.luohan_bed', 'chair.loop_bar_stool', 'chair.klismos']) for (const coat of ['jacket', 'overcoat']) {
    const root = new T.Group(), piece = makeSeat(root, id);
    const make = (name) => C.createFigure(K, root, { name, height: 1.88, build: 1.12, coat, armPosture: 'relaxed', hands: 'articulated', upperBody: 'articulated' });
    const sat = make('P'), never = make('P');
    root.updateMatrixWorld(true);
    const ctx = C.seatContextOf(sat, piece);
    const cloth = (f, pose) => { f.applyPose(pose); return f.garments.parts.flatMap((m) => [...m.geometry.attributes.position.array]); };
    for (const pose of [C.poseSettleBack(sat, { context: ctx, u: 1 }), C.poseLounge(sat, { piece, style: 'crossed_knee', u: 1 })]) {
      assert.ok(cloth(sat, pose).every(Number.isFinite), `${id}, ${coat}: seated cloth is not finite`);
      const p = never.pose, seats = sat.seats;
      const standing = never.restPose({ x: p.root.x, y: 0, z: p.root.z, yaw: 0 });
      assert.ok(cloth(sat, standing).every(Number.isFinite), `${id}, ${coat}: cloth is not finite after standing up at the seat`);
      sat.seats = null;
      assert.deepEqual(cloth(sat, standing), cloth(never, standing), `${id}, ${coat}: cloth remembers the seat`);
      sat.seats = seats;
      checked++;
    }
  }
  return `${checked} times seated and up again, finite and bit-exact`;
});

// ── Test 9: Parity for crouch, walk, stairs, manual seat specs ──

console.log('\nTest 9: Crouch, walk, stairs, and manual seat spec parity');
await test('crouch, walk, stairs and manual seat specs match earlier digests and exact pose.feet keys', () => {
  // Recorded with cloth that hangs and arms beside it; the same with and without the seat fit.
  const BASELINE = {
    crouch: '61f0af5e061c459f',
    walk: 'c460e632c4ebab2c',
    stair: 'af6eb5fb87d6dce3',
    manual0: 'b99aac60f15c3752',
    manual05: '39b6811a16840633',
  };
  const expectedFootKeys = ['pos', 'yaw', 'pitch', 'toeBend', 'planted', 'rocker', 'anklePos'];
  const root = new T.Group();
  const fig = C.createFigure(K, root, { name: 'U', height: 1.72, coat: 'overcoat', hands: 'articulated', armPosture: 'relaxed', upperBody: 'articulated' });
  const digest = (pose) => {
    fig.applyPose(pose);
    root.updateMatrixWorld(true);
    const d = createDigest();
    d.mix(Object.keys(pose.feet[0]).join(','));
    for (const part of fig.garments.parts) {
      const a = part.geometry.attributes.position.array;
      for (let i = 0; i < a.length; i += 3) d.mix(Math.round(a[i] * 1e5), Math.round(a[i + 1] * 1e5), Math.round(a[i + 2] * 1e5));
    }
    return d.hex();
  };
  const pCrouch = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  pCrouch.hips.dy = 0.50 * fig.scale;
  pCrouch.hips.pitch = 0.30;
  const walkPlan = C.planWalk(fig, { waypoints: [[0, 0], [0, 2]], startFrame: 0, fps: 60 });
  C.applyWalk(fig, walkPlan, 30);
  const pWalk = C.clonePose(fig.pose);
  const stairPlan = C.planStairClimb(fig, { base: [0, 0, 0], yaw: 0, rise: 0.17, run: 0.28, steps: 4, startFrame: 0, fps: 60 });
  C.applyStairClimb(fig, stairPlan, 30);
  const pStair = C.clonePose(fig.pose);
  const manual = { x: 0, y: 0.45, z: 0, yaw: 0, floorY: 0 };
  const pMan0 = C.poseSitStand(fig, { seat: manual, u: 0 });
  const pMan05 = C.poseSitStand(fig, { seat: manual, u: 0.5 });

  for (const [label, pose] of [['crouch', pCrouch], ['walk', pWalk], ['stair', pStair], ['manual0', pMan0], ['manual05', pMan05]]) {
    assert.ok(!('knee' in pose.feet[0]) && !('quat' in pose.feet[0]), `${label}: extra key leaked into pose.feet[0]`);
    assert.equal(digest(pose), BASELINE[label], `${label}: digest drifted from the stored digest`);
  }
  // Spread copy of seatSpecOf (`{ ...seat, y: +0.05 }`) must take the manual path (not fitSeat).
  const chair = S.createSeating(K, root, 'chair.bentwood_cafe', { name: 'RefChair' });
  root.updateMatrixWorld(true);
  const realSpec = C.seatSpecOf(fig, chair.userData.anchors.places[0]);
  assert.deepEqual(Object.keys(realSpec), ['x', 'y', 'z', 'yaw', 'floorY'], 'seatSpecOf keys changed');
  const spread = { ...realSpec, y: realSpec.y + 0.05 };
  const pSpread = C.poseSitStand(fig, { seat: spread, u: 0 });
  assert.equal(pSpread.hips.dz, 0, 'edited spread copy of seatSpecOf should take manual path');
  return '5/5 earlier digests bit-exact + exact feet/seatSpec keys';
});

// ── Test 10: Interleaved applyPose() coat+thigh on the seat <= 15 % of a pose & proveAudit ─

console.log('\nTest 10: Interleaved applyPose() timing and proveAudit');
await test('interleaved paired applyPose() seat adds <= 15 % to the cost of a pose', () => {
  const root = new T.Group();
  const chair = S.createSeating(K, root, 'chair.shell_lounge', { name: 'Bench' });
  const opts = { height: 1.72, coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' };
  const figOn = C.createFigure(K, root, { ...opts, name: 'TimedOn' });
  const figOff = C.createFigure(K, root, { ...opts, name: 'TimedOff' });
  root.updateMatrixWorld(true);
  const ctx = C.seatContextOf(figOn, chair);
  const pA = C.poseSettleBack(figOn, { context: ctx, u: 0.25 });
  const pB = C.poseSettleBack(figOn, { context: ctx, u: 0.75 });
  figOff.seats = null;
  // Warm up JIT on both figures identically.
  for (let i = 0; i < 60; i++) {
    const p = i & 1 ? pA : pB;
    figOn.applyPose(p);
    figOff.applyPose(p);
  }
  // The quickest of many single calls: other work on the machine only adds time.
  const least = new Map([[figOn, [Infinity, Infinity]], [figOff, [Infinity, Infinity]]]);
  for (let i = 0; i < 1200; i++) for (const fig of i & 2 ? [figOn, figOff] : [figOff, figOn]) {
    const t0 = performance.now();
    fig.applyPose(i & 1 ? pA : pB);
    least.get(fig)[i & 1] = Math.min(least.get(fig)[i & 1], performance.now() - t0);
  }
  const addedMs = (least.get(figOn)[0] + least.get(figOn)[1] - least.get(figOff)[0] - least.get(figOff)[1]) / 2;
  // Hanging cloth asks the height map at every row it lays down, not once per finished point.
  // A share, since a busy machine slows both figures alike.
  const share = (2 * addedMs) / (least.get(figOff)[0] + least.get(figOff)[1]);
  assert.ok(share <= 0.15, `the seat adds ${(100 * share).toFixed(1)} % to a pose > 15 %`);
  return `${addedMs.toFixed(4)} ms, ${(100 * share).toFixed(1)} % of a pose (limit 15 %)`;
});

await test('proveAudit proves seat-fit and auditSeatContact catch planted faults (withChecked)', () => {
  const root = new T.Group();
  const chair = S.createSeating(K, root, 'chair.club_tub', { name: 'Tub' });
  const fig = C.createFigure(K, root, { name: 'P', height: 1.72, coat: 'jacket', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' });
  root.updateMatrixWorld(true);
  const ctx = C.seatContextOf(fig, chair);
  const fit = fitSeat(fig, ctx, { goal: 'settled' });
  let activePose = fit.pose;

  const audit = () => {
    fig.applyPose(activePose);
    root.updateMatrixWorld(true);
    const contact = C.auditSeatContact(root, fig, chair, { requireBackContact: true });
    const violations = [...contact.violations];
    const clothT = Float64Array.from(fig.garments.parts.flatMap((m) => [...worldTris(m)]));
    const seatT = worldTris(chair);
    const under = new Float64Array(clothT.length + seatT.length);
    under.set(clothT, 0);
    under.set(seatT, clothT.length);
    for (let i = 0; i < 2; i++) {
      const g = fig.state.hands[i].grasp;
      const d = rayDown(under, g.x, g.y + 0.03, g.z) - 0.03;
      if (!(d <= 0.035)) violations.push({ code: 'PALM_IN_AIR', measured: d, required: 0.035, message: `hand ${i} ${(d * 1000).toFixed(1)} mm off support` });
    }
    return withChecked({ ok: violations.length === 0, violations }, { hands: 2, back: fit.back ? 1 : 0 }, { name: 'seatFit' });
  };

  const proof = proveAudit(audit, [
    {
      name: 'palm lifted 80 mm into air',
      code: 'PALM_IN_AIR',
      plant() {
        const saved = activePose;
        activePose = C.clonePose(fit.pose);
        activePose.hands[0].pos[1] += 0.08;
        return () => { activePose = saved; };
      },
    },
    {
      name: 'bolt-upright back pulled off backrest',
      code: 'MISSING_BACK_CONTACT',
      plant() {
        const saved = activePose;
        activePose = C.poseSitStand(fig, { seat: C.seatSpecOf(fig, chair.userData.anchors.places[0]), u: 0 });
        return () => { activePose = saved; };
      },
    },
    {
      name: 'hand pushed into backrest',
      code: 'FIGURE_SOLID_COLLISION',
      plant() {
        const saved = activePose;
        activePose = C.clonePose(fit.pose);
        activePose.hands[0].pos[2] -= 0.45;
        return () => { activePose = saved; };
      },
    },
  ], { name: 'seatFit' });
  assert.ok(proof.ok, `proveAudit failed: ${JSON.stringify(proof.violations)}`);
  return `3/3 planted faults caught, checked=${JSON.stringify(proof.checked)}`;
});

console.log(`\nSEAT-FIT TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
