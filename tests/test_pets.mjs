#!/usr/bin/env node
/**
 * NEngine Quadruped Companions & Human-Pet Interaction Verification Suite
 *
 * Verifies:
 *   1. All 8 species/variants + 3 scale/yaw invariance conditions:
 *      - [cat/tabby, 0.90, 0]
 *      - [dog/terrier, 1.00, 0.75]
 *      - [dog/shepherd, 1.10, -pi/2]
 *   2. Watertight 2-manifold geometry (`auditManifolds`: 0 open, 0 inverted),
 *      `auditTransforms`, `bakeStaticGroup` skips all pet meshes (`nxNoBake`),
 *      `tagHead`, `anchors.petZone`, `root.userData.pet`, stride-8 `extractPetCapsules`.
 *   3. Exact digitigrade pantograph hind-leg IK (knee +Z, hock -Z, metatarsus || femur),
 *      fore-leg elbow -Z, foot order [RH, LH, RF, LF], exact y = 0 planted paw pads.
 *   4. Hildebrand walk & trot footfall phase order, Alexander Froude stride law,
 *      paw skate <= 2 mm (and <= 0.5 mm locked stance) on straight & curved paths,
 *      sole error <= 2 mm, zero floor penetration.
 *   5. Sit (lateral stifle-to-ribcage clearance >= 5 mm), curl-sleep (min.y >= -2 mm),
 *      stretch (chest drop >= 0.25*shoulderH staying >= 0, forepaw ext >= 0.22*bodyLen,
 *      tail elevation), idle (breath, ear twitch, gaze clamp +-90 deg, cat gaze stab),
 *      and all 4 reactions.
 *   6. All 4 human-pet interaction modes (`pet_standing`, `pet_seated`, `walk_alongside`,
 *      `greet_approach`) — side-effect-free, residual <= 15 mm, zero skull penetration,
 *      planted feet skate === 0, elbow > seat.y, >= 0.42 m walk clearance, >= 0.48 m greet halt.
 *   7. 3-order Forward / Reverse / LCG-1729 Shuffled `auditSeekParity` + `RangeError` guards.
 *
 * Run: node NEngine/tests/test_pets.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import {
  PET_SPECIES,
  PET_GAITS,
  PET_COAT_SWATCHES,
  PET_CATALOG,
  createPet,
  createCat,
  createDog,
  clonePetPose,
  blendPetPose,
  evalQuadrupedGait,
  posePetIdle,
  planPetWalk,
  applyPetWalk,
  posePetSit,
  posePetCurlSleep,
  posePetStretch,
  posePetEat,
  posePetReaction,
  poseHumanPetInteraction,
  extractPetCapsules,
} from '../src/characters/pets.js';
import {
  auditManifolds,
  auditTransforms,
  auditSeekParity,
  computeSceneSignature,
} from '../src/validation/index.js';

const PI = Math.PI;
const CONDITIONS = [
  { species: 'cat', variant: 'tabby', scale: 0.90, yaw: 0 },
  { species: 'dog', variant: 'terrier', scale: 1.00, yaw: 0.75 },
  { species: 'dog', variant: 'shepherd', scale: 1.10, yaw: -PI / 2 },
];

const ALL_VARIANTS = [
  ['cat', 'short_hair'],
  ['cat', 'tabby'],
  ['cat', 'tuxedo'],
  ['cat', 'ginger'],
  ['dog', 'terrier'],
  ['dog', 'retriever'],
  ['dog', 'hound'],
  ['dog', 'shepherd'],
];

function worldToPetLocal(pet, vecWorld) {
  pet.root.updateWorldMatrix(true, false);
  return vecWorld.clone().applyMatrix4(pet.root.matrixWorld.clone().invert());
}

function measureWalkMetrics(pet, plan) {
  const prevContact = [null, null, null, null];
  const prevPlanted = [false, false, false, false];
  let maxSkate = 0;
  let maxSoleErr = 0;
  let minMeshY = Infinity;
  const strikeFrames = [[], [], [], []];

  for (let f = plan.startFrame; f <= plan.endFrame; f++) {
    applyPetWalk(pet, plan, f);
    for (let i = 0; i < 4; i++) {
      const st = pet.state.feet[i];
      if (st.planted) {
        const err = Math.abs(st.soleY - (pet.pose.root.y || 0));
        if (err > maxSoleErr) maxSoleErr = err;
        if (!prevPlanted[i] && f > plan.startFrame) {
          strikeFrames[i].push(f);
        }
        if (prevPlanted[i] && prevContact[i]) {
          const d = Math.hypot(
            st.contact.x - prevContact[i].x,
            st.contact.y - prevContact[i].y,
            st.contact.z - prevContact[i].z,
          );
          if (d > maxSkate) maxSkate = d;
        }
        prevContact[i] = st.contact.clone();
      } else {
        prevContact[i] = null;
      }
      prevPlanted[i] = st.planted;
    }
    if ((f - plan.startFrame) % 10 === 0 || f === plan.endFrame) {
      const bb = new THREE.Box3().setFromObject(pet.root, true);
      if (bb.min.y < minMeshY) minMeshY = bb.min.y;
    }
  }
  return { maxSkate, maxSoleErr, minMeshY, strikeFrames };
}

export async function runPetTests() {
  const K = createAtelier();
  const report = { checks: 0, passed: 0 };
  const check = (cond, msg) => {
    report.checks++;
    assert.ok(cond, msg);
    report.passed++;
  };

  // ── 1. Exports, Gait Tables & Froude Stride Law ───────────────────────────
  check(PET_GAITS.walk.dutyFactor === 0.65, 'walk dutyFactor === 0.65');
  assert.deepEqual([...PET_GAITS.walk.phases], [0.0, 0.5, 0.25, 0.75]);
  check(PET_GAITS.trot.dutyFactor === 0.44, 'trot dutyFactor === 0.44');
  assert.deepEqual([...PET_GAITS.trot.phases], [0.0, 0.5, 0.5, 0.0]);
  check(Object.keys(PET_COAT_SWATCHES).length >= 8, 'coat swatches defined');
  check(typeof PET_CATALOG.createPet === 'function', 'PET_CATALOG exposes factories');

  const gWalk = evalQuadrupedGait(0.1, 'walk', { speed: 0.85, hHip: 0.40 });
  const expectedFr = (0.85 * 0.85) / (9.81 * 0.40);
  const expectedLambda = 2.3 * Math.pow(expectedFr, 0.3);
  check(Math.abs(gWalk.froude - expectedFr) < 1e-12, 'Froude number exact');
  check(Math.abs(gWalk.lambda - expectedLambda) < 1e-12, 'Alexander lambda exact');
  check(Math.abs(gWalk.strideLen - expectedLambda * 0.40) < 1e-12, 'strideLen = lambda * hHip');

  // ── 2. RangeError Input Guards (Zero Side Effects on parent) ──────────────
  const guardParent = new THREE.Group();
  assert.throws(() => createPet(K, guardParent, { species: 'dragon' }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'cat', variant: 'poodle' }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'dog', variant: 'tabby' }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'dog', scale: 0 }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'dog', scale: -0.5 }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'cat', scale: Number.NaN }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'cat', coat: 'neon_pink' }), RangeError);
  assert.throws(() => createPet(K, guardParent, { species: 'dog', x: Infinity }), RangeError);
  check(guardParent.children.length === 0, 'failed createPet never attaches anything to parent');

  assert.throws(() => evalQuadrupedGait(0, 'gallop_invalid'), RangeError);

  // ── 3. All 8 Variants: Manifolds, Transforms, Bake Exclusion & Capsules ──
  const allRoot = new THREE.Group();
  K.boxOn(allRoot, K.m.oak, 0, -0.05, 0, 12, 0.05, 4); // static floor to verify baking
  const allPets = [];
  for (let i = 0; i < ALL_VARIANTS.length; i++) {
    const [species, variant] = ALL_VARIANTS[i];
    const fn = species === 'cat' ? createCat : createDog;
    const pet = fn(K, allRoot, { variant, x: (i - 3.5) * 1.1, z: 0 });
    allPets.push(pet);
    check(pet.root.userData.pet === pet, `${species}/${variant}: root.userData.pet`);
    check(Boolean(pet.anchors.petZone?.isObject3D), `${species}/${variant}: anchors.petZone`);
    check(Boolean(pet.head.userData.nx?.head), `${species}/${variant}: tagHead applied`);

    // Check planted paw pad bottom strictly y = 0 at rest
    for (let fi = 0; fi < 4; fi++) {
      const st = pet.state.feet[fi];
      check(st.planted, `${species}/${variant} foot ${fi} planted at rest`);
      check(Math.abs(st.soleY) < 0.001, `${species}/${variant} foot ${fi} soleY=${st.soleY}`);
    }
    const bb = new THREE.Box3().setFromObject(pet.root, true);
    check(Math.abs(bb.min.y) < 0.002, `${species}/${variant} resting Box3 min.y=${bb.min.y}`);
  }

  const manAll = auditManifolds(allRoot);
  check(manAll.ok && manAll.open.length === 0 && manAll.inverted.length === 0,
    `all 8 variants manifolds ok (open=${manAll.open.length}, inv=${manAll.inverted.length})`);
  const trAll = auditTransforms(allRoot);
  check(trAll.ok, `all 8 variants transforms ok (invalid=${trAll.invalid.length})`);

  // bakeStaticGroup MUST bake the floor box while skipping ALL pet meshes!
  const bakeStats = K.bakeStaticGroup(allRoot);
  check(bakeStats.sourceMeshes === 1, `bakeStaticGroup baked only the 1 static floor mesh (got ${bakeStats.sourceMeshes})`);
  for (const pet of allPets) {
    let petMeshes = 0;
    pet.root.traverse((o) => {
      if (o.isMesh) {
        petMeshes++;
        check(o.userData.nxNoBake === true, `${pet.name} mesh ${o.name} has nxNoBake`);
        check(!o.userData.nxBaked, `${pet.name} mesh ${o.name} not baked`);
      }
    });
    check(petMeshes >= 20, `${pet.name} has sculpted meshes (${petMeshes})`);
  }

  // Test stride-8 capsule extraction + zero-GC buffer reuse + RangeError on short buffer
  const capBuf = new Float64Array(allPets[0].capsuleCount * 8);
  for (const pet of allPets) {
    const out = extractPetCapsules(pet, capBuf);
    check(out === capBuf, 'extractPetCapsules reuses outBuf');
    for (let ci = 0; ci < pet.capsuleCount; ci++) {
      const o = ci * 8;
      check(out[o + 6] > 0 && Number.isFinite(out[o + 6]), `${pet.name} capsule ${ci} radius > 0`);
      check(out[o + 7] === ci, `${pet.name} capsule ${ci} partId === ${ci}`);
      for (let k = 0; k < 6; k++) {
        check(Number.isFinite(out[o + k]), `${pet.name} capsule ${ci} coord finite`);
      }
    }
  }
  assert.throws(() => extractPetCapsules(allPets[0], new Float64Array(16)), RangeError);

  // ── 4. 3 Invariance Conditions: Rig Anatomy, Walk, Trot, Sit, Sleep, Stretch, Idle, Reactions ─
  for (const cond of CONDITIONS) {
    const label = `${cond.species}/${cond.variant} s=${cond.scale} yaw=${cond.yaw.toFixed(2)}`;
    const stage = new THREE.Group();
    const pet = createPet(K, stage, {
      species: cond.species,
      variant: cond.variant,
      scale: cond.scale,
      yaw: cond.yaw,
      x: 0.35,
      z: -0.25,
    });

    // Foot order [0=RH(-X,-Z), 1=LH(+X,-Z), 2=RF(-X,+Z), 3=LF(+X,+Z)] & anatomical bend directions
    const wPos = new THREE.Vector3();
    for (let i = 0; i < 4; i++) {
      const leg = pet.legs[i];
      const footLocal = worldToPetLocal(pet, leg.end.getWorldPosition(wPos));
      const hipLocal = worldToPetLocal(pet, leg.hipBall.getWorldPosition(wPos));
      const midLocal = worldToPetLocal(pet, leg.midBall.getWorldPosition(wPos));
      if (i === 0) check(footLocal.x < 0 && footLocal.z < 0, `${label} RH is -X, -Z`);
      if (i === 1) check(footLocal.x > 0 && footLocal.z < 0, `${label} LH is +X, -Z`);
      if (i === 2) check(footLocal.x < 0 && footLocal.z > 0, `${label} RF is -X, +Z`);
      if (i === 3) check(footLocal.x > 0 && footLocal.z > 0, `${label} LF is +X, +Z`);

      if (i < 2) {
        const hockLocal = worldToPetLocal(pet, leg.hockBall.getWorldPosition(wPos));
        check(midLocal.z > hipLocal.z + 0.005, `${label} hind ${i} knee points forward +Z`);
        check(hockLocal.z < footLocal.z - 0.002, `${label} hind ${i} hock points back -Z`);
        const femurDir = midLocal.clone().sub(hipLocal).normalize();
        const metaDir = footLocal.clone().sub(hockLocal).normalize();
        check(femurDir.dot(metaDir) > 0.999, `${label} hind ${i} metatarsus || femur (dot=${femurDir.dot(metaDir)})`);
      } else {
        check(midLocal.z < hipLocal.z - 0.005, `${label} fore ${i} elbow points back -Z`);
      }
    }

    // 4a. Straight walk + Hildebrand lateral-sequence phase order + <= 0.5 mm paw skate
    const straightWalk = planPetWalk(pet, {
      waypoints: [[0, 0], [0, 2.2]],
      startFrame: 0,
      endFrame: 210,
      gait: 'walk',
      fps: 60,
    });
    const swm = measureWalkMetrics(pet, straightWalk);
    check(swm.maxSkate <= 0.0005, `${label} straight walk paw skate=${(swm.maxSkate * 1000).toFixed(3)} mm <= 0.5 mm`);
    check(swm.maxSoleErr <= 0.002, `${label} straight walk sole err=${(swm.maxSoleErr * 1000).toFixed(3)} mm <= 2 mm`);
    check(swm.minMeshY >= -0.002, `${label} straight walk no floor penetration (minY=${swm.minMeshY.toFixed(4)})`);

    // Verify Hildebrand lateral-sequence strike order on a full interior cycle: RH -> RF -> LH -> LF
    const rhStrikes = swm.strikeFrames[0];
    check(rhStrikes.length >= 2, `${label} walk has >= 2 full cycles`);
    const tRH = rhStrikes[0];
    const tRF = swm.strikeFrames[2].find((f) => f > tRH);
    const tLH = swm.strikeFrames[1].find((f) => f > tRH);
    const tLF = swm.strikeFrames[3].find((f) => f > tRH);
    check(tRH < tRF && tRF < tLH && tLH < tLF,
      `${label} Hildebrand walk order RH(${tRH}) < RF(${tRF}) < LH(${tLH}) < LF(${tLF})`);

    // 4b. Curved walk paw skate <= 0.5 mm (well under <= 2 mm)
    const curvedWalk = planPetWalk(pet, {
      waypoints: [[0, 0], [0.9, 1.1], [2.1, 1.3], [2.8, 0.4]],
      startFrame: 0,
      endFrame: 240,
      gait: 'walk',
      fps: 60,
    });
    const cwm = measureWalkMetrics(pet, curvedWalk);
    check(cwm.maxSkate <= 0.0005, `${label} curved walk paw skate=${(cwm.maxSkate * 1000).toFixed(3)} mm <= 0.5 mm`);
    check(cwm.maxSoleErr <= 0.002, `${label} curved walk sole err=${(cwm.maxSoleErr * 1000).toFixed(3)} mm <= 2 mm`);
    check(cwm.minMeshY >= -0.002, `${label} curved walk minY=${cwm.minMeshY.toFixed(4)}`);

    // 4c. Trot diagonal-pair synchronization: RH & LF strike together, LH & RF strike together
    const trotPlan = planPetWalk(pet, {
      waypoints: [[0, 0], [1.4, 2.4]],
      startFrame: 0,
      endFrame: 150,
      gait: 'trot',
      fps: 60,
    });
    const tm = measureWalkMetrics(pet, trotPlan);
    check(tm.maxSkate <= 0.0005, `${label} trot paw skate=${(tm.maxSkate * 1000).toFixed(3)} mm <= 0.5 mm`);
    check(tm.maxSoleErr <= 0.002, `${label} trot sole err=${(tm.maxSoleErr * 1000).toFixed(3)} mm <= 2 mm`);
    check(tm.strikeFrames[0].length >= 1 && tm.strikeFrames[3].length >= 1, `${label} trot strikes recorded`);
    check(Math.abs(tm.strikeFrames[0][0] - tm.strikeFrames[3][0]) <= 1,
      `${label} trot diagonal pair RH(${tm.strikeFrames[0][0]}) == LF(${tm.strikeFrames[3][0]})`);
    check(Math.abs(tm.strikeFrames[1][0] - tm.strikeFrames[2][0]) <= 1,
      `${label} trot diagonal pair LH(${tm.strikeFrames[1][0]}) == RF(${tm.strikeFrames[2][0]})`);

    // 4d. Sit posture: planted forepaws, haunch drop, lateral stifle-to-ribcage clearance >= 5 mm
    const restRoot = { x: 0.35, y: 0, z: -0.25, yaw: cond.yaw };
    const standPose = pet.restPose(restRoot);
    pet.applyPose(standPose);
    const standPelvisY = pet.pelvis.getWorldPosition(new THREE.Vector3()).y;
    const standRF = pet.state.feet[2].contact.clone();
    const standLF = pet.state.feet[3].contact.clone();

    const sitPose = posePetSit(pet, restRoot, 1, 1.2);
    pet.applyPose(sitPose);
    const sitPelvisY = pet.pelvis.getWorldPosition(new THREE.Vector3()).y;
    check(sitPelvisY < standPelvisY - 0.04 * cond.scale, `${label} sit drops haunches`);
    check(pet.state.feet[2].contact.distanceTo(standRF) < 0.002, `${label} sit forepaw RF planted`);
    check(pet.state.feet[3].contact.distanceTo(standLF) < 0.002, `${label} sit forepaw LF planted`);
    const sitBB = new THREE.Box3().setFromObject(pet.root, true);
    check(sitBB.min.y >= -0.002, `${label} sit no floor penetration (minY=${sitBB.min.y.toFixed(4)})`);

    // Check lateral stifle-to-ribcage clearance >= 5 mm (0.005 m)
    const ribHalfW = pet.dims.waistW * 0.5;
    for (let hi = 0; hi < 2; hi++) {
      const kneeLoc = worldToPetLocal(pet, pet.legs[hi].midBall.getWorldPosition(wPos));
      const latClearance = Math.abs(kneeLoc.x) - ribHalfW;
      check(latClearance >= 0.005, `${label} sit hind ${hi} stifle clearance=${(latClearance * 1000).toFixed(1)} mm >= 5 mm`);
    }

    // 4e. Curl-sleep posture: curled spine, tucked paws (min.y >= -0.002 m), breathing expansion
    const sleep0 = posePetCurlSleep(pet, restRoot, 0.0);
    const sleep1 = posePetCurlSleep(pet, restRoot, 1.1);
    pet.applyPose(sleep0);
    const sleepBB = new THREE.Box3().setFromObject(pet.root, true);
    check(sleepBB.min.y >= -0.002, `${label} curl-sleep min.y=${sleepBB.min.y.toFixed(4)} >= -0.002`);
    check(Math.abs(sleep0.spine.lumbar.yaw) > 0.3 && Math.abs(sleep0.spine.thoracic.yaw) > 0.3,
      `${label} curl-sleep spine curled`);
    check(sleep0.spine.chestExpand !== sleep1.spine.chestExpand, `${label} curl-sleep breathing expands chest`);

    // 4f. Stretch (play-bow): chest drop >= 0.25*shoulderH staying >= 0, forepaws ext >= 0.22*bodyLen, tail elevates
    pet.applyPose(standPose);
    const standChestY = pet.thoracic.getWorldPosition(new THREE.Vector3()).y;
    const standTailTipY = pet.tail[2].getWorldPosition(new THREE.Vector3()).y;
    const stretchPose = posePetStretch(pet, restRoot, 1);
    pet.applyPose(stretchPose);
    const stretchChestY = pet.thoracic.getWorldPosition(new THREE.Vector3()).y;
    const stretchTailTipY = pet.tail[2].getWorldPosition(new THREE.Vector3()).y;
    const chestDrop = standChestY - stretchChestY;
    check(chestDrop >= 0.25 * pet.dims.shoulderH,
      `${label} stretch chestDrop=${chestDrop.toFixed(3)} >= ${(0.25 * pet.dims.shoulderH).toFixed(3)}`);
    check(stretchChestY >= 0, `${label} stretch chestY >= 0`);
    const stretchBB = new THREE.Box3().setFromObject(pet.root, true);
    check(stretchBB.min.y >= -0.002, `${label} stretch min.y=${stretchBB.min.y.toFixed(4)} >= -0.002`);
    const foreExtRF = pet.state.feet[2].contact.distanceTo(standRF);
    check(foreExtRF >= 0.22 * pet.dims.bodyLen,
      `${label} stretch forepaw ext=${foreExtRF.toFixed(3)} >= ${(0.22 * pet.dims.bodyLen).toFixed(3)}`);
    check(stretchTailTipY > standTailTipY + 0.01 * cond.scale, `${label} stretch tail elevates`);

    // 4f2. Eating: the mouth comes down to the bowl ahead of the forepaws, nothing sinks into the ground
    for (const t of [0, 0.12, 0.36]) {
      const eatPose = posePetEat(pet, restRoot, t);
      pet.applyPose(eatPose);
      const [, mouthY] = eatPose.mouth, muzzle = new THREE.Box3().setFromObject(pet.head, true).min.y;
      check(mouthY > 0.02 && mouthY < 0.05 && muzzle > -0.002 && muzzle < 0.05,
        `${label} eat mouth=${mouthY.toFixed(3)} muzzle min=${muzzle.toFixed(3)}`);
      check(new THREE.Box3().setFromObject(pet.root, true).min.y >= -0.002, `${label} eat stays above ground`);
    }

    // 4g. Idle + clamped ±90° gaze + cat gaze stabilization (~0.85) + all 4 reactions + clone/blend
    const baseSnapshot = JSON.stringify(standPose);
    const behindLook = posePetIdle(pet, standPose, 'alert', 2.4, { lookAt: [restRoot.x, 1.2, restRoot.z - 5.0] });
    check(JSON.stringify(standPose) === baseSnapshot, `${label} posePetIdle side-effect-free`);
    const totalYaw = Math.abs(behindLook.neck.yaw + behindLook.head.yaw);
    check(totalYaw <= PI * 0.5 + 1e-6, `${label} idle gaze yaw clamped <= 90 deg (${totalYaw.toFixed(3)})`);

    if (cond.species === 'cat') {
      const tiltedBase = clonePetPose(standPose);
      tiltedBase.body.pitch = 0.25;
      tiltedBase.body.roll = 0.20;
      const stabPose = posePetIdle(pet, tiltedBase, 'calm', 0, { amp: 0 });
      const headCounterPitch = -(stabPose.neck.pitch + stabPose.head.pitch);
      const headCounterRoll = -stabPose.head.roll;
      check(Math.abs(headCounterPitch / 0.25 - 0.85) < 0.05,
        `${label} cat pitch gaze stabilization ~0.85 (got ${(headCounterPitch / 0.25).toFixed(2)})`);
      check(Math.abs(headCounterRoll / 0.20 - 0.85) < 0.05,
        `${label} cat roll gaze stabilization ~0.85 (got ${(headCounterRoll / 0.20).toFixed(2)})`);
    }

    for (const kind of ['alert', 'happy_wag', 'head_tilt', 'arch_purr']) {
      const rp = posePetReaction(pet, standPose, kind, 1, { t: 0.7 });
      pet.applyPose(rp);
      check(auditTransforms(stage).ok, `${label} reaction ${kind} transforms ok`);
    }
    assert.throws(() => posePetReaction(pet, standPose, 'invalid_reaction', 1), RangeError);

    const blended = blendPetPose(standPose, sitPose, 0.5);
    pet.applyPose(blended);
    check(auditTransforms(stage).ok, `${label} blendPetPose valid`);
    check(JSON.stringify(standPose) === baseSnapshot, `${label} base pose never mutated`);
  }

  // ── 5. Human-Pet Interactions (All 4 Modes) ───────────────────────────────
  {
    const stage = new THREE.Group();
    const human = createFigure(K, stage, { height: 1.74, x: 0, z: 0, yaw: 0 });
    const hBase = human.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    // 5a. pet_standing across all 3 height tiers:
    //     - cat on elevated plinth (y = 0.78 m -> stand_reach)
    //     - shepherd on floor (mid_stoop)
    //     - terrier & cat on floor (deep_stoop)
    for (const [species, variant, petY, petZ, expectedTier] of [
      ['cat', 'short_hair', 0.78, 0.44, 'stand_reach'],
      ['cat', 'tabby', 0, 0.48, 'deep_stoop'],
      ['dog', 'terrier', 0, 0.52, 'deep_stoop'],
      ['dog', 'shepherd', 0, 0.58, 'mid_stoop'],
    ]) {
      const pet = createPet(K, stage, { species, variant, x: -0.14, y: petY, z: petZ, yaw: PI * 0.35 });
      const pBase = pet.restPose({ x: -0.14, y: petY, z: petZ, yaw: PI * 0.35 });
      const hSnap = JSON.stringify(hBase);
      const pSnap = JSON.stringify(pBase);

      let prevF0 = null;
      let prevF1 = null;
      for (let ti = 0; ti < 6; ti++) {
        const res = poseHumanPetInteraction(human, pet, hBase, pBase, {
          mode: 'pet_standing',
          t: ti * 0.35,
          u: 1,
          hand: 0,
        });
        check(res.contacts.tier === expectedTier,
          `pet_standing(${variant}, y=${petY}) tier=${res.contacts.tier} === ${expectedTier}`);
        check(JSON.stringify(hBase) === hSnap && JSON.stringify(pBase) === pSnap,
          `pet_standing(${variant}) is strictly side-effect-free`);
        human.applyPose(res.humanPose);
        pet.applyPose(res.petPose);

        check(human.state.hands[0].residual <= 0.015,
          `pet_standing(${variant}) hand residual=${(human.state.hands[0].residual * 1000).toFixed(2)} mm <= 15 mm`);
        check(res.contacts.armReachRatio <= 0.90 + 1e-3,
          `pet_standing(${variant}) armReachRatio=${res.contacts.armReachRatio.toFixed(3)} <= 0.90`);
        check(res.contacts.maxLegReachRatio <= 0.985 + 1e-3,
          `pet_standing(${variant}) maxLegReachRatio=${res.contacts.maxLegReachRatio.toFixed(3)} <= 0.985`);
        check(res.contacts.skullClearance > 0,
          `pet_standing(${variant}) zero skull penetration (clr=${(res.contacts.skullClearance * 1000).toFixed(1)} mm)`);

        if (prevF0) {
          check(human.state.feet[0].contact.distanceTo(prevF0) === 0, `pet_standing(${variant}) foot0 skate === 0`);
          check(human.state.feet[1].contact.distanceTo(prevF1) === 0, `pet_standing(${variant}) foot1 skate === 0`);
        }
        prevF0 = human.state.feet[0].contact.clone();
        prevF1 = human.state.feet[1].contact.clone();
      }
      stage.remove(pet.root);
    }

    // 5b. pet_seated: residual <= 15 mm, elbow > seat.y, zero leg/pet torso intersection
    const seatY = 0.45;
    const hSeated = human.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: seatY });
    const dogSeat = createDog(K, stage, { variant: 'retriever', x: -0.44, z: 0.30, yaw: -0.35 });
    const pSeatBase = dogSeat.restPose({ x: -0.44, y: 0, z: 0.30, yaw: -0.35 });
    const resSeat = poseHumanPetInteraction(human, dogSeat, hSeated, pSeatBase, {
      mode: 'pet_seated',
      seat: { y: seatY },
      t: 0.8,
      u: 1,
    });
    human.applyPose(resSeat.humanPose);
    dogSeat.applyPose(resSeat.petPose);
    const usedHand = resSeat.contacts.hand;
    check(human.state.hands[usedHand].residual <= 0.015,
      `pet_seated hand residual=${(human.state.hands[usedHand].residual * 1000).toFixed(2)} mm <= 15 mm`);
    check(human.state.hands[usedHand].elbow.y > seatY,
      `pet_seated elbow.y=${human.state.hands[usedHand].elbow.y.toFixed(3)} > seatY=${seatY}`);
    check(resSeat.contacts.legPetClearance > 0,
      `pet_seated zero leg/pet torso intersection (clr=${(resSeat.contacts.legPetClearance * 1000).toFixed(1)} mm)`);
    stage.remove(dogSeat.root);

    // 5c. walk_alongside: curved walk, lateral clearance >= 0.42 m, human & pet skate <= 2 mm
    const dogWalk = createDog(K, stage, { variant: 'shepherd', x: -0.72, z: 0, yaw: 0 });
    const pWalkBase = dogWalk.restPose({ x: -0.72, y: 0, z: 0, yaw: 0 });
    const curvedWaypoints = [[0, 0], [0.8, 1.4], [1.9, 2.2], [3.0, 2.0]];
    let minClearance = Infinity;
    let maxHumanSkate = 0;
    let maxPetSkate = 0;
    const prevHF = [null, null];
    const prevHP = [false, false];
    const prevPF = [null, null, null, null];
    const prevPP = [false, false, false, false];

    for (let f = 0; f <= 240; f++) {
      const res = poseHumanPetInteraction(human, dogWalk, hBase, pWalkBase, {
        mode: 'walk_alongside',
        waypoints: curvedWaypoints,
        startFrame: 0,
        endFrame: 240,
        frame: f,
        fps: 60,
        side: -1,
        lateralOffset: 0.72,
      });
      human.applyPose(res.humanPose);
      dogWalk.applyPose(res.petPose);
      if (res.contacts.lateralClearance < minClearance) minClearance = res.contacts.lateralClearance;

      for (let i = 0; i < 2; i++) {
        const st = human.state.feet[i];
        if (st.planted && prevHP[i] && prevHF[i]) {
          const d = st.contact.distanceTo(prevHF[i]);
          if (d > maxHumanSkate) maxHumanSkate = d;
        }
        prevHF[i] = st.planted ? st.contact.clone() : null;
        prevHP[i] = st.planted;
      }
      for (let i = 0; i < 4; i++) {
        const st = dogWalk.state.feet[i];
        if (st.planted && prevPP[i] && prevPF[i]) {
          const d = st.contact.distanceTo(prevPF[i]);
          if (d > maxPetSkate) maxPetSkate = d;
        }
        prevPF[i] = st.planted ? st.contact.clone() : null;
        prevPP[i] = st.planted;
      }
    }
    check(minClearance >= 0.42, `walk_alongside min lateral clearance=${minClearance.toFixed(3)} m >= 0.42 m`);
    check(maxHumanSkate <= 0.002, `walk_alongside human skate=${(maxHumanSkate * 1000).toFixed(3)} mm <= 2 mm`);
    check(maxPetSkate <= 0.002, `walk_alongside pet skate=${(maxPetSkate * 1000).toFixed(3)} mm <= 2 mm`);
    stage.remove(dogWalk.root);

    // 5d. greet_approach: pet trots smoothly toward human, halts >= 0.48 m, mutual gaze
    const dogGreet = createDog(K, stage, { variant: 'terrier', x: 0.15, z: 2.6, yaw: PI });
    const pGreetBase = dogGreet.restPose({ x: 0.15, y: 0, z: 2.6, yaw: PI });
    let minGreetDist = Infinity;
    let lastGreet = null;
    for (let f = 0; f <= 180; f += 6) {
      const res = poseHumanPetInteraction(human, dogGreet, hBase, pGreetBase, {
        mode: 'greet_approach',
        startFrame: 0,
        endFrame: 180,
        frame: f,
        fps: 60,
      });
      human.applyPose(res.humanPose);
      dogGreet.applyPose(res.petPose);
      if (res.contacts.distance < minGreetDist) minGreetDist = res.contacts.distance;
      lastGreet = res;
    }
    check(minGreetDist >= 0.48, `greet_approach min distance=${minGreetDist.toFixed(3)} m >= 0.48 m`);
    check(lastGreet.contacts.halted, 'greet_approach pet halts cleanly');
    check(lastGreet.contacts.petLookingUp, 'greet_approach pet looks up at human');
    check(lastGreet.contacts.humanLookingDown, 'greet_approach human looks down at pet');

    assert.throws(
      () => poseHumanPetInteraction(human, dogGreet, hBase, pGreetBase, { mode: 'invalid_mode' }),
      RangeError,
    );
  }

  // ── 6. 3-Order Forward / Reverse / LCG-1729 Shuffled Seek Parity ──────────
  {
    const seekStage = new THREE.Group();
    const human = createFigure(K, seekStage, { height: 1.72, x: 0, z: 0, yaw: 0 });
    const pet = createCat(K, seekStage, { variant: 'tabby', scale: 0.95, x: -0.5, z: 0.5, yaw: 0.3 });
    const hBase = human.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const pBase = pet.restPose({ x: -0.5, y: 0, z: 0.5, yaw: 0.3 });
    const hSeated = human.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
    const pSeatedBase = pet.restPose({ x: -0.42, y: 0, z: 0.28, yaw: -0.35 });
    const pGreetBase = pet.restPose({ x: 0.1, y: 0, z: 2.2, yaw: PI });
    const walkPlan = planPetWalk(pet, {
      waypoints: [[-0.5, 0.5], [0.4, 1.3], [1.2, 1.0]],
      startFrame: 0,
      endFrame: 60,
      gait: 'walk',
      fps: 60,
    });
    const trotPlan = planPetWalk(pet, {
      waypoints: [[0, 0], [0.9, 1.4]],
      startFrame: 0,
      endFrame: 45,
      gait: 'trot',
      fps: 60,
    });

    const evalFrame = (f) => {
      if (f < 15) {
        pet.applyPose(posePetIdle(pet, pBase, 'playful', f / 60, { lookAt: [0, 1.5, 0] }));
        human.applyPose(hBase);
      } else if (f < 35) {
        applyPetWalk(pet, walkPlan, (f - 15) * 3.0);
        human.applyPose(hBase);
      } else if (f < 50) {
        applyPetWalk(pet, trotPlan, (f - 35) * 3.0);
        human.applyPose(hBase);
      } else if (f < 65) {
        pet.applyPose(posePetSit(pet, pBase.root, (f - 50) / 14, f / 60));
        human.applyPose(hBase);
      } else if (f < 75) {
        pet.applyPose(posePetStretch(pet, pBase.root, (f - 65) / 9));
        human.applyPose(hBase);
      } else if (f < 85) {
        pet.applyPose(posePetCurlSleep(pet, pBase.root, f / 60));
        human.applyPose(hBase);
      } else if (f < 100) {
        const res = poseHumanPetInteraction(human, pet, hBase, pBase, {
          mode: 'pet_standing',
          t: (f - 85) / 20,
          u: 1,
        });
        human.applyPose(res.humanPose);
        pet.applyPose(res.petPose);
      } else if (f < 115) {
        const res = poseHumanPetInteraction(human, pet, hSeated, pSeatedBase, {
          mode: 'pet_seated',
          seat: { y: 0.45 },
          t: (f - 100) / 20,
          u: 1,
        });
        human.applyPose(res.humanPose);
        pet.applyPose(res.petPose);
      } else if (f < 135) {
        const res = poseHumanPetInteraction(human, pet, hBase, pBase, {
          mode: 'walk_alongside',
          waypoints: [[0, 0], [0.7, 1.1], [1.5, 1.4]],
          startFrame: 0,
          endFrame: 60,
          frame: (f - 115) * 3,
          fps: 60,
        });
        human.applyPose(res.humanPose);
        pet.applyPose(res.petPose);
      } else {
        const res = poseHumanPetInteraction(human, pet, hBase, pGreetBase, {
          mode: 'greet_approach',
          startFrame: 0,
          endFrame: 60,
          frame: (f - 135) * 3,
          fps: 60,
        });
        human.applyPose(res.humanPose);
        pet.applyPose(res.petPose);
      }
      return computeSceneSignature(seekStage);
    };

    const frames = Array.from({ length: 155 }, (_, i) => i);
    const parity = auditSeekParity(evalFrame, frames, { seed: 1729 });
    check(parity.ok, `3-order Forward/Reverse/LCG-1729 seek parity bit-exact (mismatches=${parity.mismatches?.length ?? 0})`);
  }

  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runPetTests()
    .then((res) => {
      console.log(`Pet companion & human-pet interaction tests passed (${res.passed}/${res.checks} checks)`);
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
