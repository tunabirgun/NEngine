#!/usr/bin/env node
/**
 * NEngine Smoking Articles, Burning, Smoke, Sticks & Choreography Suite
 *
 *   1. Variant rows: 31 smoking + 18 stick/stand rows, schema, sources, eras & factories
 *   2. 3-condition build sweep: manifolds, transforms, physical plausibility, anchors, lighting
 *   3. Safe placement & wrist-crease stick sizing across three statures (articulated & mitt)
 *   4. Burning state: cigar burn rate (1-3 mm/min), ash growth/drop, ember kelvin/glow,
 *      matches, lighters, and 3-order seek parity
 *   5. Smoke: tip plume rise & advection, exhaled cloud speed & persistence, bounded cost,
 *      and 3-order seek parity
 *   6. Smoking choreography: all 13 controllers, articulated & mitt grasps, lip contact,
 *      real-pace session + effects, envelope audits across 1.55 / 1.72 / 1.89 m & both hands
 *   7. Stick handling & walk overlay: all 9 handling controllers, 5 cane handles, support/dress/
 *      pole/staff/dual-pole walks (straight & curved, 3 heights, both hands), gait & envelope
 *      audits, and 3-order seek parity
 *   8. Synthetic negative controls for cadence, stick-walk, burning, and hook guards
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier, composeLighting } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as C from '../src/characters/index.js';
import * as V from '../src/validation/index.js';
import { evalHeadStageFrame } from '../src/characters/lip_contact.js';

const CONDITIONS = [
  { theme: 'night_study', yaw: 0 },
  { theme: 'archival_paper', yaw: Math.PI / 2 },
  { theme: 'night_study', yaw: -0.57 },
];

const SMOKING_ROWS = Object.values(L.SMOKING_VARIANTS);
const STICK_ROWS = Object.values(L.STICK_VARIANTS);
const ALL_ROWS = [...SMOKING_ROWS, ...STICK_ROWS];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => {
  assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };

function buildRow(K, row, parent, over = {}) {
  const fn = L[row.factory];
  assert.equal(typeof fn, 'function', `${row.id}: factory ${row.factory} exists`);
  return fn(K, parent, { ...(row.options || {}), name: 'Item', ...over });
}

function signature(root) {
  const digest = V.createDigest();
  digest.mixBytes(V.computeSceneSignature(root));
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.material?.emissive) {
      for (const c of [o.material.emissive.r, o.material.emissive.g, o.material.emissive.b, o.material.emissiveIntensity]) {
        digest.mix(c);
      }
    }
    if (o.userData.nxDynamicGeometry && o.geometry.attributes.position) {
      const arr = o.geometry.attributes.position.array;
      for (let i = 0; i < arr.length; i += 7) digest.mix(arr[i]);
    }
    if (o.userData.nxDynamicGeometry && o.geometry.attributes.aAlpha) {
      const arr = o.geometry.attributes.aAlpha.array;
      for (let i = 0; i < arr.length; i += 7) digest.mix(arr[i]);
    }
    digest.mix(o.visible ? 1 : 0);
  });
  return digest.hex();
}

function seekSafe(root, drive, steps, label) {
  const frames = Array.from({ length: steps + 1 }, (_, i) => i);
  const run = (order) => {
    const out = [];
    for (const i of order) { drive(i); out[i] = signature(root); }
    return out;
  };
  const forward = run(frames);
  equal(run(frames.slice().reverse()), forward, `${label}: reverse matches forward`);
  equal(run(V.shuffled(frames, 1729)), forward, `${label}: shuffled matches forward`);
  return new Set(forward).size;
}

// ── 1. Variant rows ──────────────────────────────────────────────────────────
function testRows() {
  equal(SMOKING_ROWS.length, 31, '31 registered smoking variants');
  equal(STICK_ROWS.length, 18, '18 registered stick and stand variants');
  for (const row of SMOKING_ROWS) {
    const res = L.validateVariant(row, { sources: L.SMOKING_SOURCES });
    ok(res.ok, `${row.id}: valid variant row (${res.errors.join('; ')})`);
  }
  for (const row of STICK_ROWS) {
    const res = L.validateVariant(row, { sources: L.STICK_SOURCES });
    ok(res.ok, `${row.id}: valid variant row (${res.errors.join('; ')})`);
  }
  const eras = new Set(ALL_ROWS.map((r) => r.eraStart).filter((y) => Number.isFinite(y)));
  ok(eras.size >= 8, `variants span wide historical range (${eras.size} distinct start dates)`);
}

// ── 2. 3-condition build, manifold, plausibility, anchor & lighting sweep ────
function testBuildsAndLighting() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const root = new THREE.Group();
    const spot = new THREE.Group();
    spot.rotation.y = cond.yaw;
    root.add(spot);

    for (const row of ALL_ROWS) {
      const o = buildRow(K, row, spot);
      const a = L.anchorsOf(o);
      if ((row.anchors || []).length) {
        ok(Boolean(a), `${row.id} (${cond.theme}): exposes anchors`);
        for (const req of row.anchors) {
          const val = a[req];
          ok(Array.isArray(val) ? val.length >= 1 : Boolean(val), `${row.id}: required anchor "${req}" present`);
        }
      }
      o.position.x = 40; // isolate during sweep
    }
    const match = L.createMatch(K, spot, { name: 'Match' });
    ok(Boolean(L.anchorsOf(match)?.grips?.length), 'createMatch exposes grip anchor');

    const man = V.auditManifolds(root);
    ok(man.ok, `manifolds closed (${cond.theme}, yaw=${cond.yaw.toFixed(2)}): ${man.checked} solids`);
    const tr = V.auditTransforms(root);
    ok(tr.ok, `transforms finite (${cond.theme}, yaw=${cond.yaw.toFixed(2)})`);
    const phys = V.auditPhysicalPlausibility(root);
    ok(phys.ok, `physical plausibility clean (${cond.theme}): ${(phys.violations || phys.findings || []).map((f) => `${f.object}:${f.code}`).join(', ')}`);
  }

  // Lighting emitter audit on every active flame/ember source
  const K = createAtelier('night_study');
  const litRoot = new THREE.Group();
  const cigar = L.createCigar(K, litRoot, { variant: 'cigar_robusto' });
  cigar.userData.api.setBurn({ lit: 1, burned: 0.015, ash: 0.012, glow: 0.9, kelvin: 1160, stub: 0 });
  const cig = L.createCigarette(K, litRoot, { variant: 'cigarette_filter' });
  cig.userData.api.setBurn({ lit: 1, burned: 0.01, ash: 0.008, glow: 0.85, kelvin: 1150, stub: 0 });
  const pipe = L.createPipe(K, litRoot, { variant: 'pipe_billiard' });
  pipe.userData.api.setBurn({ lit: 1, burned: 0.005, ash: 0, glow: 0.9, kelvin: 1160, stub: 0 });
  const match = L.createMatch(K, litRoot, {});
  match.userData.api.setMatch({ flame: 1, flare: 0.5, burned: 0.006, ember: 1, smoke: 0.2 });
  const lighter = L.createFlintLighter(K, litRoot, { variant: 'lighter_pocket' });
  lighter.userData.api.setLighter({ lid: 1, wheel: 1, flame: 1, spark: 0 });
  const lightAudit = V.auditLighting({ root: litRoot, state: composeLighting('nightStudyWarmHearth') });
  ok(lightAudit.ok, `lit embers and flames pass auditLighting (${(lightAudit.violations || lightAudit.findings || []).map((f) => f.code).join(', ') || 'clean'})`);
}

// ── 3. Placement & wrist-crease sizing ───────────────────────────────────────
function testPlacementAndSizing() {
  const K = createAtelier('night_study');
  const stage = new THREE.Group();
  const desk = L.createExecutiveDesk(K, stage, { name: 'Desk', x: 0, z: 0 });
  const props = [
    L.createSmokersAshtray(K, null, { variant: 'ashtray_glass', name: 'Tray' }),
    L.createMatchbox(K, null, { name: 'Box' }),
    L.createFlintLighter(K, null, { variant: 'lighter_table', name: 'Lighter' }),
    L.createCigarCutter(K, null, { name: 'Cutter' }),
    L.createPipeTamper(K, null, { name: 'Tamper' }),
    L.createTobaccoPouch(K, null, { name: 'Pouch' }),
    L.createCigarBox(K, null, { name: 'CigarBox' }),
    L.createCigaretteCase(K, null, { name: 'Case' }),
  ];
  const slots = [[0.18, 0.28], [0.36, 0.26], [0.54, 0.26], [0.72, 0.26], [0.86, 0.28], [0.22, 0.74], [0.50, 0.74], [0.78, 0.74]];
  props.forEach((p, i) => L.placePropSafely(p, desk, { u: slots[i][0], v: slots[i][1] }));
  L.createCaneStand(K, stage, { name: 'Stand', x: 1.35, z: 0 });
  const sp = V.auditSceneSpatial(stage);
  ok(sp.ok, `placed smoking articles & cane stand pass auditSceneSpatial (${sp.violations.map((v) => v.code).join(', ') || 'clean'})`);

  // Wrist-crease sizing across 3 heights (articulated & mitt)
  for (const h of [1.55, 1.72, 1.89]) {
    const fArt = C.createFigure(K, new THREE.Group(), { height: h, hands: 'articulated' });
    const fMit = C.createFigure(K, new THREE.Group(), { height: h, hands: 'mitt' });
    const lSup = L.fitStickLength(fArt, 'support');
    const lMit = L.fitStickLength(fMit, 'support');
    const lDress = L.fitStickLength(fArt, 'dress');
    const lPole = L.fitStickLength(fArt, 'pole');
    const lStaff = L.fitStickLength(fArt, 'staff');
    ok(lSup > 0.38 * h && lSup < 0.45 * h, `h=${h}: support cane sized near wrist crease (${lSup.toFixed(3)} m)`);
    ok(lMit > lSup && lMit - lSup < 0.02, `h=${h}: mitt cane compensates slightly above articulated (${(lMit - lSup).toFixed(4)} m)`);
    ok(lDress > lSup + 0.15 && lPole > lSup + 0.25 && Math.abs(lStaff - h) < 1e-9, `h=${h}: dress/pole/staff lengths ordered`);
  }
}

// ── 4. Burning state & seek parity ───────────────────────────────────────────
function testBurning() {
  const cigarRate = 0.0018 / 60; // 1.8 mm/min at reference cadence
  const schedules = [
    { name: 'free-burn', events: [{ type: 'light', t: 0, duration: 5 }] },
    { name: 'slow-1ppm', events: [{ type: 'light', t: 0, duration: 5 }, ...Array.from({ length: 10 }, (_, i) => ({ type: 'draw', t: 30 + i * 60, duration: 2.5 }))] },
    { name: 'steady-2ppm', events: [{ type: 'light', t: 0, duration: 5 }, ...Array.from({ length: 20 }, (_, i) => ({ type: 'draw', t: 20 + i * 30, duration: 2.5 }))] },
  ];
  const ratesMmMin = schedules.map(({ name, events }) => {
    const plan = L.planBurn({ burnable: 0.10, rate: cigarRate, ashMax: L.ASH_LIMITS.cigar, events });
    const early = L.burnRate(plan, 10, 70) * 60000;
    const rate = L.burnRate(plan, 10, 580) * 60000;
    ok(early > 0.5 && early < 3.0 && rate > 0.1 && rate < 3.0, `${name}: early ${early.toFixed(2)}, 9.5m ${rate.toFixed(2)} mm/min`);
    return rate;
  });
  ok(ratesMmMin[2] >= 1.0 && ratesMmMin[2] <= 3.0, `steady cigar burn rate within 1-3 mm/min (${ratesMmMin[2].toFixed(2)})`);
  ok(ratesMmMin[0] < ratesMmMin[1] && ratesMmMin[1] < ratesMmMin[2], 'burn rate increases with puff frequency (and unattended cigar fades)');

  // Ember brightening, decay, ash growth, tap drop, over-length break & stub
  const plan = L.planBurn({
    burnable: 0.09, rate: cigarRate, ashMax: 0.02,
    events: [
      { type: 'light', t: 2, duration: 4 },
      ...Array.from({ length: 10 }, (_, i) => ({ type: 'draw', t: 30 + i * 42, duration: 2.6 })),
      { type: 'tap', t: 450 },
      { type: 'draw', t: 620, duration: 2.6 },
      { type: 'stub', t: 700, duration: 2 },
    ],
  });
  const sBefore = L.evalBurn(plan, 28);
  const sPeak = L.evalBurn(plan, 32.4);
  const sAfter = L.evalBurn(plan, 40);
  const sPreTap = L.evalBurn(plan, 449);
  const sPostTap = L.evalBurn(plan, 451);
  const sStub = L.evalBurn(plan, 705);
  ok(sPeak.glow > sBefore.glow + 0.5 && sPeak.kelvin > 1130, `draw brightens coal (${sBefore.glow.toFixed(2)} -> ${sPeak.glow.toFixed(2)}, ${sPeak.kelvin.toFixed(0)} K)`);
  ok(sAfter.glow < sPeak.glow * 0.4, 'coal cools back toward smoulder after draw');
  ok(sPreTap.ash > 0.005 && sPostTap.ash < sPreTap.ash * 0.25 && sPostTap.fallen > sPreTap.fallen, 'ash tap drops column and increments fallen');
  ok(sStub.stub === 1 && sStub.glow === 0, 'stubbing out extinguishes coal');

  // Match & lighter state models
  const mPre = L.evalMatch({ struck: 1, out: 10 }, 0.5);
  const mFlare = L.evalMatch({ struck: 1, out: 10 }, 1.38);
  const mSteady = L.evalMatch({ struck: 1, out: 10 }, 5);
  const mOut = L.evalMatch({ struck: 1, out: 10 }, 11);
  ok(mPre.flame === 0 && mFlare.flame > 1.1 && mSteady.flame > 0.8 && mSteady.burned > 0.004 && mOut.flame < 1e-3 && mOut.smoke > 0.1, 'match strike, flare, burn and shake-out wisp');

  const lClosed = L.evalLighter({ open: 1, flick: 1.5, close: 6 }, 0.5);
  const lSpark = L.evalLighter({ open: 1, flick: 1.5, close: 6 }, 1.65);
  const lLit = L.evalLighter({ open: 1, flick: 1.5, close: 6 }, 3.0);
  const lShut = L.evalLighter({ open: 1, flick: 1.5, close: 6 }, 6.5);
  ok(lClosed.lid === 0 && lSpark.spark > 0.4 && lLit.lid === 1 && lLit.flame === 1 && lShut.lid === 0 && lShut.flame === 0, 'lighter open, spark, flame and close snuff');

  // 3-order seek parity on article + match + lighter visuals
  const K = createAtelier('night_study');
  const root = new THREE.Group();
  const cigar = L.createCigar(K, root, { variant: 'cigar_julieta' });
  const match = L.createMatch(K, root, {});
  const lighter = L.createFlintLighter(K, root, { variant: 'lighter_pocket' });
  const stB = L.createBurnState(), stM = L.createMatchState(), stL = L.createLighterState();
  const uniq = seekSafe(root, (i) => {
    const t = i * 25;
    cigar.userData.api.setBurn(L.evalBurn(plan, t, stB));
    match.userData.api.setMatch(L.evalMatch({ struck: 1, out: 120 }, t, stM));
    lighter.userData.api.setLighter(L.evalLighter({ open: 5, flick: 10, close: 200 }, t, stL));
  }, 28, 'burning visuals');
  ok(uniq >= 20, `burning visuals vary smoothly across timeline (${uniq} distinct states)`);
}

// ── 5. Smoke: rise speed, advection, cloud speed & seek parity ───────────────
function testSmoke() {
  // Tip rise speed over first 10 cm
  let age10 = 0;
  for (let a = 0.001; a < 2; a += 0.001) { if (L.plumeRise(a) >= 0.1) { age10 = a; break; } }
  const riseSpeed = 0.1 / age10;
  ok(riseSpeed >= L.SMOKE_LIMITS.tipRise[0] && riseSpeed <= L.SMOKE_LIMITS.tipRise[1], `tip plume rise ${riseSpeed.toFixed(3)} m/s in [${L.SMOKE_LIMITS.tipRise.join(', ')}]`);

  // Exhaled cloud front speed & persistence
  const v0 = (L.cloudFront(0.05) - L.cloudFront(0)) / 0.05;
  ok(v0 > 0.15 && v0 <= L.SMOKE_LIMITS.exhaleFront, `exhale jet front ${v0.toFixed(3)} m/s <= ${L.SMOKE_LIMITS.exhaleFront}`);
  ok(L.cloudFade(4.2) > 0.05, `exhaled cloud stays visible past ${L.SMOKE_LIMITS.cloudVisible} s (fade=${L.cloudFade(4.2).toFixed(3)})`);

  // Moving-hand advection + bounded geometry + 3-order seek parity
  const K = createAtelier('night_study');
  const root = new THREE.Group();
  const plume = L.createTipPlume(K, root, { name: 'Plume' });
  const cloud = L.createExhaledCloud(K, root, { name: 'Cloud' });
  const pMesh = plume.children[0], cMesh = cloud.children[0];
  ok(pMesh.userData.nxOpen === 'smoke' && pMesh.userData.nxNoCollide && pMesh.userData.nxNoShadow, 'tip plume carries smoke non-colliding metadata');
  ok(cMesh.userData.nxOpen === 'smoke' && cMesh.userData.nxNoCollide && cMesh.userData.nxNoShadow, 'exhaled cloud carries smoke non-colliding metadata');
  ok(pMesh.geometry.attributes.position.count <= 4096 && cMesh.geometry.attributes.position.count <= 4096, 'smoke vertex counts bounded');

  // Translating tip: older upper rows must stay behind current tip X
  const movingSource = (t, out) => { out.x = 0.18 * t; out.y = 1.0; out.z = 0; out.strength = 1; return out; };
  plume.userData.api.setPlume(5.0, movingSource);
  const pos = pMesh.geometry.attributes.position.array;
  const tipX = pos[0], upperX = pos[(40 * 9) * 3];
  ok(Math.abs(tipX - 0.9) < 0.02 && upperX < tipX - 0.12, `smoke lags behind moving tip (tip=${tipX.toFixed(3)}, upper=${upperX.toFixed(3)})`);

  const breaths = [{ t: 1.0, duration: 1.6 }, { t: 8.0, duration: 1.6 }];
  const mouth = (t, out) => { out.x = 0; out.y = 1.4; out.z = 0.1; out.dx = 0; out.dy = 0.08; out.dz = 1; out.strength = 1; return out; };
  const uniq = seekSafe(root, (i) => {
    const t = i * 0.5;
    plume.userData.api.setPlume(t, movingSource);
    cloud.userData.api.setCloud(t, breaths, mouth);
  }, 24, 'tip plume & exhaled cloud');
  ok(uniq >= 20, `smoke buffers evolve deterministically (${uniq} distinct frames)`);
}

// ── 6. Smoking choreography ──────────────────────────────────────────────────
function testSmokingChoreography() {
  const K = createAtelier('night_study');
  const tmpP = new THREE.Vector3(), tmpQ = new THREE.Quaternion();

  // 6a. All 13 controllers pass motion envelope on articulated 1.72m seated figure
  {
    const st = new THREE.Group();
    const desk = L.createExecutiveDesk(K, st, { x: 0, z: 0.62, yaw: Math.PI });
    const chair = L.createStudyChair(K, st, { x: 0, z: 0, yaw: 0 });
    L.pairChairToDesk(chair, desk);
    const fig = C.createFigure(K, st, { height: 1.72, hands: 'articulated', garments: 'panels' }); // kinematics-only sweep
    const seat = C.seatSpecOf(fig, chair);
    const seated = C.poseSitStand(fig, { seat, u: 0 });

    const cigar = L.createCigar(K, st, { variant: 'cigar_robusto' });
    const pipe = L.createPipe(K, st, { variant: 'pipe_billiard' });
    const kiseru = L.createPipe(K, st, { variant: 'pipe_kiseru' });
    const tray = L.createSmokersAshtray(K, st, { variant: 'ashtray_glass' });
    L.placePropSafely(tray, desk, { u: 0.42, v: 0.78 });
    const box = L.createMatchbox(K, st, {});
    L.placePropSafely(box, desk, { u: 0.62, v: 0.80 });
    const match = L.createMatch(K, st, {});
    const lighter = L.createFlintLighter(K, st, { variant: 'lighter_pocket' });
    L.placePropSafely(lighter, desk, { u: 0.54, v: 0.80 });
    const cutter = L.createCigarCutter(K, st, {});
    L.placePropSafely(cutter, desk, { u: 0.48, v: 0.78 });
    const tamper = L.createPipeTamper(K, st, {});
    L.placePropSafely(tamper, desk, { u: 0.34, v: 0.80 });
    const pouch = L.createTobaccoPouch(K, st, {});
    L.placePropSafely(pouch, desk, { u: 0.25, v: 0.78 });

    const plans = [
      ['takeArticle', C.planTakeArticle(fig, seated, { article: cigar, from: tray, hand: 0 })],
      ['cutCigar', C.planCutCigar(fig, seated, { article: cigar, cutter, hand: 0 })],
      ['lightMatch', C.planLightMatch(fig, seated, { article: cigar, match, box, tray, hand: 0 })],
      ['lightLighter', C.planLightLighter(fig, seated, { article: cigar, lighter, hand: 0 })],
      ['puff_cigar', C.planPuff(fig, seated, { article: cigar, hand: 0 })],
      ['smokeRest', C.planSmokeRest(fig, seated, { article: cigar, hand: 0, duration: 8 })],
      ['ashTap', C.planAshTap(fig, seated, { article: cigar, tray, hand: 0 })],
      ['restArticle', C.planRestArticle(fig, seated, { article: cigar, tray, hand: 0 })],
      ['stubOut', C.planStubOut(fig, seated, { article: cigar, tray, hand: 0 })],
      ['pipeFill', C.planPipeFill(fig, seated, { article: pipe, pouch, tamper, hand: 0 })],
      ['pipeInMouth', C.planPipeInMouth(fig, seated, { article: pipe, hand: 0 })],
      ['pipeGesture', C.planPipeGesture(fig, seated, { article: pipe, hand: 0 })],
      ['pipeKnock', C.planPipeKnock(fig, seated, { article: pipe, tray, hand: 0 })],
      ['puff_kiseru', C.planPuff(fig, seated, { article: kiseru, hand: 0 })],
    ];
    for (const [label, plan] of plans) {
      const frames = Math.round(plan.duration * 60);
      const env = V.auditMotionEnvelope(fig, (f) => plan.at(f / 60), 0, frames, { fps: 60 });
      ok(env.ok, `smoking ${label} (${plan.duration.toFixed(1)}s) passes motion envelope (${env.violations.map((v) => v.code).slice(0, 3).join(',')})`);
    }

    // Lip contact accuracy during draw + skull clearance
    const puffPlan = plans.find(([n]) => n === 'puff_cigar')[1];
    const drawEv = puffPlan.events.find((e) => e.type === 'draw');
    ok(Boolean(drawEv), 'planPuff emits a draw event');
    const tDraw = drawEv.t + drawEv.duration * 0.5;
    const poseDraw = puffPlan.apply(tDraw);
    const lip = evalHeadStageFrame(fig, poseDraw).lipStage;
    const mp = L.anchorPoint(L.anchorsOf(cigar).mouthpiece, new THREE.Vector3());
    const lipErr = mp.distanceTo(lip);
    ok(lipErr < 0.008, `cigar mouthpiece meets lower lip during draw (err ${(lipErr * 1000).toFixed(2)} mm)`);

    // Full session + effects: cadence audit & 3-order seek parity
    const session = C.planSmokingSession(fig, seated, { article: cigar, tray, hand: 0, duration: 95, seed: 7 });
    const cadence = C.auditSmokingCadence(session.events);
    ok(cadence.ok && cadence.draws >= 2, `smoking session passes cadence audit (${cadence.draws} draws)`);
    const plume = L.createTipPlume(K, st, { name: 'SessPlume' });
    const cloud = L.createExhaledCloud(K, st, { name: 'SessCloud' });
    const fx = C.createSmokingEffects(session, cigar, { plume, cloud, tray, lit: true });
    seekSafe(st, (i) => {
      const t = (i / 20) * session.duration;
      session.apply(t);
      fx.update(t);
    }, 20, 'smoking session + effects');

    // Articulated grasp self-overlap & joint range on smoking articles
    for (const [label, item] of [['cigar', cigar], ['pipe', pipe], ['kiseru', kiseru], ['lighter', lighter], ['tamper', tamper]]) {
      const hold = C.createHold(fig, 0, item, 0);
      ok(V.auditHandRange(hold.shape).ok, `${label} grasp inside hand joint limits`);
      ok(V.auditHandSelfOverlap(hold.shape).ok, `${label} grasp free of digit self-overlap`);
    }
  }

  // 6b. 3 heights x both hands x seated & standing (articulated + mitt)
  for (const h of [1.55, 1.72, 1.89]) {
    for (const hand of [0, 1]) {
      for (const hands of ['articulated', 'mitt']) {
        const st = new THREE.Group();
        const fig = C.createFigure(K, st, { height: h, hands, garments: 'panels' }); // kinematics-only sweep
        const standing = fig.restPose({ x: 0, z: 0, yaw: 0 });
        const cig = L.createCigarette(K, st, { variant: 'cigarette_filter' });
        const p = C.planPuff(fig, standing, { article: cig, hand });
        const env = V.auditMotionEnvelope(fig, (f) => p.at(f / 60), 0, Math.round(p.duration * 60), { fps: 60 });
        ok(env.ok, `standing puff h=${h} hand=${hand} ${hands}: motion envelope`);
      }
    }
  }
}

// ── 7. Stick handling & walk overlay ─────────────────────────────────────────
function testSticksAndWalk() {
  const K = createAtelier('night_study');

  // 7a. All 9 stick handling controllers + articulated 5-handle grasp checks
  {
    const st = new THREE.Group();
    const fig = C.createFigure(K, st, { height: 1.72, hands: 'articulated', garments: 'panels' }); // kinematics-only sweep
    const standing = fig.restPose({ x: 0, z: -0.6, yaw: 0 });
    const chair = L.createStudyChair(K, st, { x: 0, z: 0, yaw: 0 });
    const seat = C.seatSpecOf(fig, chair);
    const seated = C.poseSitStand(fig, { seat, u: 0 });
    const cane = L.createStick(K, st, { variant: 'cane_crook', length: L.fitStickLength(fig, 'support') });
    const staff = L.createStick(K, st, { variant: 'staff_pilgrim', length: L.fitStickLength(fig, 'staff') });
    const stand = L.createCaneStand(K, st, { x: -0.42, z: -0.32 });

    const plans = [
      ['caneStand', C.planCaneStand(fig, standing, { stick: cane, hand: 0 })],
      ['staffLean1H', C.planStaffLean(fig, standing, { stick: staff, hand: 0, hands: 1 })],
      ['staffLean2H', C.planStaffLean(fig, standing, { stick: staff, hand: 0, hands: 2 })],
      ['stickFetch', C.planStickFetch(fig, standing, { stick: cane, from: C.restingPlace(fig, cane, { stand }), hand: 0 })],
      ['hookForearm', C.planHookCane(fig, standing, { stick: cane, hand: 0, over: 'forearm' })],
      ['hookChair', C.planHookCane(fig, standing, { stick: cane, hand: 0, over: [-0.45, 0.85, -0.3] })],
      ['tuckStick', C.planTuckStick(fig, standing, { stick: cane, hand: 0, stay: 2 })],
      ['stickTap', C.planStickTap(fig, standing, { stick: cane, hand: 0 })],
      ['stickPoint', C.planStickPoint(fig, standing, { stick: cane, hand: 0, target: [0.3, 1.3, 1.2] })],
      ['shiftGrip', C.planShiftGrip(fig, standing, { stick: staff, hand: 0, from: 'mid', to: 'high' })],
      ['caneSitStand', C.planCaneSitStand(fig, seated, { seat, stick: cane, hand: 0 })],
    ];
    for (const [label, plan] of plans) {
      const env = V.auditMotionEnvelope(fig, (f) => plan.at(f / 60), 0, Math.round(plan.duration * 60), { fps: 60 });
      ok(env.ok, `stick ${label} passes motion envelope (${env.violations.map((v) => v.code).slice(0, 3).join(',')})`);
    }
    const hookPlan = plans.find(([n]) => n === 'hookChair')[1];
    seekSafe(st, (i) => hookPlan.apply((i / 18) * hookPlan.duration), 18, 'hookCane chair');

    // All 5 cane handle types: range & self-overlap clean
    for (const variant of ['cane_crook', 'cane_derby', 'cane_fritz', 'cane_tee', 'cane_gold_head']) {
      const c = L.createStick(K, st, { variant, length: L.fitStickLength(fig, 'support') });
      const hold = C.holdStick(fig, 0, c, 'handle');
      ok(V.auditHandRange(hold.shape).ok, `${variant} handle grasp inside hand limits`);
      ok(V.auditHandSelfOverlap(hold.shape).ok, `${variant} handle grasp free of self-overlap`);
    }
  }

  // 7b. Stick walk overlay across 3 heights x both hands x 5 styles + mitt + curved + dual poles
  const walkMatrix = [
    ['articulated', 'cane_crook', 'support'],
    ['articulated', 'cane_derby', 'support'],
    ['articulated', 'cane_fritz', 'support'],
    ['articulated', 'cane_tee', 'support'],
    ['articulated', 'stick_slim', 'dress'],
    ['articulated', 'pole_trekking', 'pole'],
    ['articulated', 'staff_pilgrim', 'staff'],
    ['mitt', 'cane_crook', 'support'],
  ];
  for (const h of [1.55, 1.72, 1.89]) {
    for (const [hands, variant, style] of walkMatrix) {
      const curved = variant === 'cane_crook' || variant === 'staff_pilgrim';
      for (const side of [0, 1]) {
        const st = new THREE.Group();
        const fig = C.createFigure(K, st, { height: h, hands, garments: 'panels' }); // kinematics-only sweep
        const stick = L.createStick(K, st, { variant, length: L.fitStickLength(fig, style) });
        const wp = curved && side === 1 ? [[0, 0], [0.7, 1.4], [1.8, 2.5]] : [[0, 0], [0, 3.0]];
        const walk = C.planWalk(fig, { waypoints: wp, startFrame: 0, endFrame: 240 });
        const sw = C.planStickWalk(fig, { walk, stick, hand: side, style });
        const a = C.auditStickWalk(fig, sw, { fps: 60 });
        const e = V.auditMotionEnvelope(fig, (f) => sw.pose(f), 0, 240, { fps: 60 });
        const g = V.auditGaitPosture(fig, (f) => sw.pose(f), 0, 240, { fps: 60 });
        ok(a.ok && e.ok && g.ok, `walk ${h}m ${hands} ${variant} h${side}: audit=${a.ok} env=${e.ok} gp=${g.ok}`);
      }
    }
  }

  // Dual trekking poles stacked overlay + 3-order seek parity
  {
    const st = new THREE.Group();
    const fig = C.createFigure(K, st, { height: 1.72, hands: 'articulated', garments: 'panels' }); // kinematics-only sweep
    const pR = L.createStick(K, st, { variant: 'pole_trekking', length: L.fitStickLength(fig, 'pole') });
    const pL = L.createStick(K, st, { variant: 'pole_trekking', length: L.fitStickLength(fig, 'pole') });
    const walk = C.planWalk(fig, { waypoints: [[0, 0], [0, 3.0]], startFrame: 0, endFrame: 240 });
    const wR = C.planStickWalk(fig, { walk, stick: pR, hand: 0, style: 'pole' });
    const wBoth = C.planStickWalk(fig, { walk: wR, stick: pL, hand: 1, style: 'pole' });
    const env = V.auditMotionEnvelope(fig, (f) => wBoth.pose(f), 0, 240, { fps: 60 });
    const gp = V.auditGaitPosture(fig, (f) => wBoth.pose(f), 0, 240, { fps: 60 });
    ok(env.ok && gp.ok, 'stacked dual trekking poles pass envelope and gait posture audits');
    seekSafe(st, (i) => {
      const f = i * 12;
      fig.applyPose(wBoth.pose(f));
      wR.pose(f); wR.attach();
      wBoth.pose(f); wBoth.attach();
    }, 20, 'dual trekking poles walk');
  }
}

// ── 8. Synthetic negative controls ───────────────────────────────────────────
// The drawing arm keeps its elbow on its own side of the chest, hanging rather than winged.
function testPuffArm() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const height of [1.55, 1.72, 1.89]) for (const hand of [0, 1]) {
      const st = new THREE.Group(), fig = C.createFigure(K, st, { height, hands: 'articulated', garments: 'panels' }), base = fig.restPose({ x: 0, z: 0, yaw: cond.yaw });
      const article = L.createCigarette(K, st, { variant: 'cigarette_filter' }), plan = C.planPuff(fig, base, { article, kind: 'cigarette', hand });
      const arm = C.auditArmPosture(fig, (f) => plan.at(f / 60), 0, Math.round(plan.duration * 60), { hands: [hand], step: 6 });
      ok(arm.ok, `puff arm posture (${height}, hand ${hand}): ${arm.violations.map((v) => `${v.code} ${v.measured.toFixed(2)}`).join(', ')}`);
      const crossed = C.clonePose(plan.at(plan.duration / 2));
      crossed.hands[hand].swivel += 1.4;
      ok(!C.auditArmPosture(fig, () => crossed, 0, 0, { hands: [hand] }).ok, 'control: an elbow turned over the chest is caught');
    }
  }
}

function testNegativeControls() {
  // Smoking cadence negative controls
  const tooClose = C.auditSmokingCadence([{ type: 'draw', t: 10, duration: 2 }, { type: 'draw', t: 14, duration: 2 }]);
  ok(!tooClose.ok && tooClose.violations.some((v) => v.code === 'PUFFS_TOO_CLOSE'), 'cadence flags puffs 2 s apart');
  const tooFar = C.auditSmokingCadence([{ type: 'draw', t: 10, duration: 2 }, { type: 'draw', t: 280, duration: 2 }]);
  ok(!tooFar.ok && tooFar.violations.some((v) => v.code === 'PUFFS_TOO_FAR'), 'cadence flags overly wide puff gap');
  const shortDraw = C.auditSmokingCadence([{ type: 'draw', t: 10, duration: 0.25 }]);
  ok(!shortDraw.ok && shortDraw.violations.some((v) => v.code === 'DRAW_DURATION'), 'cadence flags unnaturally brief draw');
  const manyTaps = C.auditSmokingCadence([
    { type: 'draw', t: 10, duration: 2 },
    { type: 'draw', t: 80, duration: 2 },
    ...Array.from({ length: 8 }, (_, i) => ({ type: 'tap', t: 15 + i * 7, duration: 0 })),
  ]);
  ok(!manyTaps.ok && manyTaps.violations.some((v) => v.code === 'ASH_TAPPED_TOO_OFTEN'), 'cadence flags frantic ash tapping');

  // Burning & controller guard rejections
  throws(() => L.planBurn({ burnable: 0.1, rate: 1e-4, events: [{ type: 'draw', t: 10, duration: 3 }, { type: 'draw', t: 12, duration: 2 }] }), /overlap/, 'planBurn rejects overlapping draws');
  throws(() => L.planBurn({ burnable: 0.1, rate: 1e-4, events: [{ type: 'ignite', t: 0 }] }), /unknown event/, 'planBurn rejects unknown event type');

  const K = createAtelier('night_study');
  const st = new THREE.Group();
  const fig = C.createFigure(K, st, { height: 1.72, hands: 'articulated', garments: 'panels' }); // kinematics-only sweep
  const standing = fig.restPose({ x: 0, z: 0, yaw: 0 });
  const derby = L.createStick(K, st, { variant: 'cane_derby', length: L.fitStickLength(fig, 'support') });
  throws(() => C.planHookCane(fig, standing, { stick: derby, hand: 0 }), /only a crook/, 'planHookCane rejects non-crook cane');

  // Stick walk audit negative controls
  const crook = L.createStick(K, st, { variant: 'cane_crook', length: L.fitStickLength(fig, 'support') });
  const walk = C.planWalk(fig, { waypoints: [[0, 0], [0, 3.0]], startFrame: 0, endFrame: 240 });

  // 1) Cane held on same side as weak leg
  const wrongSide = C.planStickWalk(fig, { walk, stick: crook, hand: 0, style: 'support', weakSide: 0 });
  const rWrong = C.auditStickWalk(fig, wrongSide, { fps: 60, weakSide: 0 });
  ok(!rWrong.ok && rWrong.violations.some((v) => v.code === 'CANE_ON_WEAK_SIDE'), 'auditStickWalk flags cane on weak side');

  // 2) Slipping ferrule during stance
  const good = C.planStickWalk(fig, { walk, stick: crook, hand: 0, style: 'support' });
  const rSlip = C.auditStickWalk(fig, good, {
    observe(f) { good.apply(f); crook.position.x += 0.02 * Math.sin(f * 0.25); },
  });
  ok(!rSlip.ok && rSlip.violations.some((v) => v.code === 'FERRULE_SLIP'), 'auditStickWalk flags sliding ferrule');

  // 3) Floor-penetrating ferrule
  const rSink = C.auditStickWalk(fig, good, {
    observe(f) { good.apply(f); crook.position.y -= 0.015; },
  });
  ok(!rSink.ok && rSink.violations.some((v) => v.code === 'FERRULE_BELOW_FLOOR'), 'auditStickWalk flags floor-penetrating ferrule');

  // 4) Stick intersecting the leg
  const rHit = C.auditStickWalk(fig, good, {
    observe(f) { good.apply(f); crook.position.x = 0.06; },
  });
  ok(!rHit.ok && rHit.violations.some((v) => v.code === 'STICK_HITS_LEG'), 'auditStickWalk flags stick intersecting leg');

  // 5) Floating ferrule during stance
  const rFloat = C.auditStickWalk(fig, good, {
    observe(f) { good.apply(f); crook.position.y += 0.02; },
  });
  ok(!rFloat.ok && rFloat.violations.some((v) => v.code === 'FERRULE_OFF_FLOOR'), 'auditStickWalk flags hovering ferrule');

  // 6) Desynchronized plant timing & wrong plant count
  const shiftedPlants = good.plants.map((p, i) => (i === 1 ? Object.freeze({ ...p, from: p.from + 6 }) : p));
  const rOff = C.auditStickWalk(fig, { ...good, plants: Object.freeze(shiftedPlants) }, {});
  ok(!rOff.ok && rOff.violations.some((v) => v.code === 'PLANT_OUT_OF_STEP'), 'auditStickWalk flags plant off weak-leg footfall');
  const rDrop = C.auditStickWalk(fig, { ...good, plants: Object.freeze(good.plants.slice(0, -1)) }, {});
  ok(!rDrop.ok && rDrop.violations.some((v) => v.code === 'PLANTS_PER_STRIDE'), 'auditStickWalk flags wrong plant count');
}

export async function runSmokingSticksTests() {
  passed = 0;
  testRows();
  testBuildsAndLighting();
  testPlacementAndSizing();
  testBurning();
  testSmoke();
  testSmokingChoreography();
  testSticksAndWalk();
  testPuffArm();
  testNegativeControls();
  console.log(`Smoking articles, burning, smoke, sticks & choreography passed (${passed} checks, ${ALL_ROWS.length} variants, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runSmokingSticksTests();
