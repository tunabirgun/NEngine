#!/usr/bin/env node
/**
 * NEngine Studio Document Layer, Loop Clock & Chiaroscuro Room Lighting Tests
 *
 * Verifies:
 *   1. `src/studio/document.js`:
 *      - Empty / null document yields 100% bit-identical digests on `showcase/handover_scene.js`
 *      - Non-empty document (object offset, light mood, material tint, camera/shot, eased pose offset)
 *        applies deterministically, survives atomic save/load round-trip, produces 100% bit-identical
 *        digests in Forward, Reverse, and Seeded-Shuffled seek order, and restores cleanly on `restore()`
 *      - Re-applying a Tier-1 edit replaces prior overrides without compounding
 *   2. `src/core/loop_clock.js`:
 *      - Integer harmonics guarantee bit-exact `Frame 0 === Frame N`
 *      - `pulseEnvelope` and `smoothWindow` are C2-smooth and strictly zero outside support
 *      - `heartbeatEnvelope` is strictly `0.0` at the seam and produces a physiological lub-dub inside
 *      - `auditLoopClosure` passes closed loops and catches broken seams
 *   3. `src/core/room_lighting.js`:
 *      - All 5 presets satisfy `maxSrgbChannel <= 243`
 *      - `createRoomLighting` performs zero per-frame state allocations and produces bit-exact
 *        Forward / Reverse / Shuffled seek parity on a real `createLightingRig`
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  STUDIO_DOCUMENT_VERSION,
  createEmptyDocument,
  isEmptyDocument,
  validateStudioDocument,
  loadStudioDocument,
  saveStudioDocument,
  applyDocument,
} from '../src/studio/document.js';
import {
  createLoopClock,
  pulseEnvelope,
  smoothWindow,
  heartbeatEnvelope,
} from '../src/core/loop_clock.js';
import {
  ROOM_LIGHTING_PRESETS,
  createRoomLighting,
} from '../src/core/room_lighting.js';
import { createLightingRig, createDigest, linearToSrgb8, shuffled } from '../src/core/index.js';
import { createScene as createHandoverScene } from '../showcase/handover_scene.js';

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

// ── 1. Studio Document Schema Validation ─────────────────────────────────────

{
  const empty = createEmptyDocument('showcase/handover_scene.js');
  ok(empty.version === STUDIO_DOCUMENT_VERSION, 'empty document has version 1');
  ok(isEmptyDocument(null) && isEmptyDocument(undefined) && isEmptyDocument(empty), 'empty documents detected');
  const valid = validateStudioDocument(empty);
  ok(valid.ok === true && valid.errors.length === 0, 'empty document validates cleanly');

  const badVersion = validateStudioDocument({ ...empty, version: 99 });
  ok(!badVersion.ok && badVersion.errors.length > 0, 'rejects unknown version');

  const badMood = validateStudioDocument({ ...empty, light: { mood: 'nonexistent_mood' } });
  ok(!badMood.ok, 'rejects unknown light mood');

  const badMat = validateStudioDocument({ ...empty, materials: { Top: { roughness: 1.5, color: 'not-a-color' } } });
  ok(!badMat.ok && badMat.errors.length >= 2, 'rejects out-of-range roughness and bad color');

  const badPose = validateStudioDocument({ ...empty, poseOffsets: { Giver: { startFrame: 60, endFrame: 20 } } });
  ok(!badPose.ok, 'rejects pose offset with endFrame < startFrame');
}

// ── 2. Empty Document Bit-Identical Digests on showcase/handover_scene.js ────

const built = createHandoverScene({ width: 1280, height: 720 });
const testFrames = [0, 24, 90, 150, 240, 360, built.totalFrames - 1];

const baselineDigests = testFrames.map((f) => built.director.signature(f));

{
  const hNull = applyDocument(built, null);
  ok(hNull.applied === false, 'null document reports applied=false');
  const nullDigests = testFrames.map((f) => built.director.signature(f));
  for (let i = 0; i < testFrames.length; i++) {
    ok(nullDigests[i] === baselineDigests[i], `null doc frame ${testFrames[i]} bit-identical`);
  }
  hNull.restore();

  const emptyDoc = createEmptyDocument('showcase/handover_scene.js');
  const hEmpty = applyDocument(built, emptyDoc);
  ok(hEmpty.applied === false, 'empty document reports applied=false');
  const emptyDigests = testFrames.map((f) => built.director.signature(f));
  for (let i = 0; i < testFrames.length; i++) {
    ok(emptyDigests[i] === baselineDigests[i], `empty doc frame ${testFrames[i]} bit-identical`);
  }
  hEmpty.restore();
}

// ── 3. Non-Empty Document: Apply, Save/Load Round-Trip, Seek Parity & Restore

{
  const doc = createEmptyDocument('showcase/handover_scene.js');
  doc.objects = {
    SideTable: { pos: [0.12, 0.0, -0.08], yaw: 0.18, scale: 1.04, visible: true },
  };
  doc.light = {
    mood: 'gothic_twilight',
    sunElevation: 34,
    sunAzimuth: -42,
    keyIntensity: 1.45,
    hemiIntensity: 0.32,
    exposure: 1.05,
  };
  doc.materials = {
    'SideTable.top': { color: '#5A3A24', roughness: 0.42, metalness: 0.12 },
  };
  doc.camera = {
    azimuth: 14,
    elevation: 16,
    halfHeight: 1.08,
  };
  doc.shots = [
    { startFrame: 120, endFrame: 200, azimuth: -8, elevation: 18, halfHeight: 0.92 },
  ];
  doc.poseOffsets = {
    Giver: {
      startFrame: 60,
      endFrame: 260,
      easeIn: 24,
      easeOut: 24,
      pelvisYaw: 0.08,
      torsoPitch: 0.06,
      headYaw: -0.14,
      headPitch: 0.05,
    },
  };

  ok(!isEmptyDocument(doc), 'populated doc is not empty');
  const vCheck = validateStudioDocument(doc);
  ok(vCheck.ok, `populated doc validates cleanly (${vCheck.errors.join('; ')})`);

  const tableTopMesh = built.director.scene.getObjectByName('SideTable.top');
  ok(Boolean(tableTopMesh), 'found SideTable.top mesh');
  const origTopColorHex = tableTopMesh.material.color.getHexString();
  const origTopRoughness = tableTopMesh.material.roughness;
  const origTopMetalness = tableTopMesh.material.metalness;

  // Apply directly
  const t0 = performance.now();
  const applied = applyDocument(built, doc);
  const applyMs = performance.now() - t0;
  ok(applied.applied === true, 'non-empty doc applied');
  ok(applied.summary.objects === 1, 'applied 1 object override');
  ok(applied.summary.light === true, 'applied light override');
  ok(applied.summary.materials >= 1, 'applied material override');
  ok(applied.summary.camera === true && applied.summary.shots === 1, 'applied camera & shot overrides');
  ok(applied.summary.poseOffsets === 1, 'applied 1 pose offset');
  ok(applyMs < 100, `Tier-1 applyDocument is fast (${applyMs.toFixed(2)} ms)`);

  // Verify material override took effect
  ok(tableTopMesh.material.color.getHexString() === '5a3a24', 'material color override applied');
  ok(Math.abs(tableTopMesh.material.roughness - 0.42) < 1e-6, 'material roughness override applied');
  ok(Math.abs(tableTopMesh.material.metalness - 0.12) < 1e-6, 'material metalness override applied');

  // Verify digests actually changed relative to baseline
  const forwardDigests = testFrames.map((f) => built.director.signature(f));
  let diffCount = 0;
  for (let i = 0; i < testFrames.length; i++) {
    if (forwardDigests[i] !== baselineDigests[i]) diffCount++;
  }
  ok(diffCount === testFrames.length, 'non-empty doc changes scene digests across all frames');

  // Verify Reverse seek order is 100% bit-identical to Forward
  const revIndices = testFrames.map((_, i) => i).reverse();
  for (const idx of revIndices) {
    const sig = built.director.signature(testFrames[idx]);
    ok(sig === forwardDigests[idx], `reverse seek frame ${testFrames[idx]} bit-identical to forward`);
  }

  // Verify Seeded-Shuffled seek order is 100% bit-identical to Forward
  const shufIndices = shuffled(testFrames.map((_, i) => i), 42);
  for (const idx of shufIndices) {
    const sig = built.director.signature(testFrames[idx]);
    ok(sig === forwardDigests[idx], `shuffled seek frame ${testFrames[idx]} bit-identical to forward`);
  }

  // Verify atomic save/load round-trip produces bit-identical digests
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nengine-doc-test-'));
  try {
    const docPath = path.join(tmpDir, 'handover.studio.json');
    await saveStudioDocument(docPath, doc);
    const reloaded = await loadStudioDocument(docPath);
    const reapplied = applyDocument(built, reloaded);
    ok(reapplied.applied === true, 'reloaded doc applied cleanly');
    const reloadedDigests = testFrames.map((f) => built.director.signature(f));
    for (let i = 0; i < testFrames.length; i++) {
      ok(reloadedDigests[i] === forwardDigests[i], `save/load round-trip frame ${testFrames[i]} bit-identical`);
    }

    // Verify restore() brings scene back to 100% bit-identical original state
    reapplied.restore();
    ok(tableTopMesh.material.color.getHexString() === origTopColorHex, 'material color restored');
    ok(tableTopMesh.material.roughness === origTopRoughness, 'material roughness restored');
    ok(tableTopMesh.material.metalness === origTopMetalness, 'material metalness restored');

    const restoredDigests = testFrames.map((f) => built.director.signature(f));
    for (let i = 0; i < testFrames.length; i++) {
      ok(restoredDigests[i] === baselineDigests[i], `restored frame ${testFrames[i]} bit-identical to baseline`);
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

// ── 4. Seamless Loop Clock (`src/core/loop_clock.js`) ────────────────────────

{
  const clock59 = createLoopClock({ durationSec: 59, fps: 60 });
  ok(clock59.totalFrames === 3540, '59s @ 60fps = 3540 frames');
  ok(Math.abs(clock59.loopSpan - 3539 / 60) < 1e-12, 'loopSpan equals (N-1)/fps');

  const clock89 = createLoopClock({ durationSec: 89, fps: 60, seamQuietStart: 1.2, seamQuietEnd: 1.5 });
  ok(clock89.totalFrames === 5340, '89s @ 60fps = 5340 frames');

  // Exact bit-identical harmonic closure at Frame 0 === Frame N
  for (const k of [1, 2, 3, 7, 15]) {
    for (const ph of [0, 0.7, Math.PI / 3]) {
      ok(
        Object.is(clock89.harmonic(k, 0, ph), clock89.harmonic(k, clock89.totalFrames, ph)),
        `harmonic(k=${k}, phase=${ph}) bit-exact Frame 0 === Frame N`,
      );
      ok(
        Object.is(clock89.harmonicCos(k, 0, ph), clock89.harmonicCos(k, clock89.totalFrames, ph)),
        `harmonicCos(k=${k}, phase=${ph}) bit-exact Frame 0 === Frame N`,
      );
    }
  }

  assert.throws(() => clock89.harmonic(1.5, 0), RangeError, 'rejects non-integer cycle count');

  // pulseEnvelope & smoothWindow strict support & smoothness
  ok(pulseEnvelope(0, 5, 1) === 0 && pulseEnvelope(4, 5, 1) === 0 && pulseEnvelope(6, 5, 1) === 0, 'pulseEnvelope zero at/outside edges');
  ok(Math.abs(pulseEnvelope(5, 5, 1) - 1) < 1e-12, 'pulseEnvelope peaks at 1 at center');

  ok(smoothWindow(1.0, 2.0, 6.0) === 0 && smoothWindow(2.0, 2.0, 6.0) === 0 && smoothWindow(6.0, 2.0, 6.0) === 0, 'smoothWindow strictly 0 outside');
  ok(Math.abs(smoothWindow(4.0, 2.0, 6.0, 0.5, 0.5) - 1) < 1e-12, 'smoothWindow plateaus at 1');

  // heartbeatEnvelope strictly 0.0 at seam, active physiological lub-dub inside
  const hbCfg = { start: 2.0, peak: 8.0, end: 14.0, bpmStart: 62, bpmPeak: 112, doublePeakDelay: 0.23 };
  ok(heartbeatEnvelope(0, hbCfg) === 0, 'heartbeat strictly 0 at t=0');
  ok(heartbeatEnvelope(1.2, hbCfg) === 0, 'heartbeat strictly 0 in seamQuietStart');
  ok(heartbeatEnvelope(58.5, hbCfg) === 0, 'heartbeat strictly 0 in seamQuietEnd');
  ok(clock59.isSeamQuiet(0.5) && clock59.isSeamQuiet(58.0) && !clock59.isSeamQuiet(20.0), 'isSeamQuiet boundaries accurate');

  let maxHb = 0;
  for (let s = 2.0; s <= 14.0; s += 0.01) {
    const v = heartbeatEnvelope(s, hbCfg);
    if (v > maxHb) maxHb = v;
  }
  ok(maxHb > 0.7 && maxHb <= 1.000001, `heartbeat reaches realistic peak (${maxHb.toFixed(3)})`);

  // auditLoopClosure: seam-quiet signal passes default endpoint audit; periodic harmonic passes periodic audit; drift fails
  const closedAudit = clock59.auditLoopClosure((f) => {
    const t = clock59.time(f);
    return {
      hb: clock59.heartbeatEnvelope(t, hbCfg),
      win: clock59.smoothWindow(t, 5, 50, 1.0, 1.0),
    };
  });
  ok(closedAudit.ok && closedAudit.seamMaxDelta === 0, 'seam-quiet evaluator passes endpoint auditLoopClosure');

  const periodicAudit = clock59.auditLoopClosure(
    (f) => ({ a: clock59.harmonic(3, f), b: clock59.harmonicCos(5, f, 0.4) }),
    { mode: 'periodic' },
  );
  ok(periodicAudit.ok && periodicAudit.wrapMaxDelta === 0, 'harmonic evaluator passes periodic auditLoopClosure');

  const brokenAudit = clock59.auditLoopClosure((f) => ({ drift: f / clock59.totalFrames }));
  ok(!brokenAudit.ok && brokenAudit.seamMaxDelta > 0.9, 'drifting evaluator fails auditLoopClosure');
}

// ── 5. Chiaroscuro Room Lighting (`src/core/room_lighting.js`) ───────────────

{
  const expectedPresets = [
    'gothic_twilight',
    'candlelight_study',
    'storm_night',
    'golden_afternoon',
    'archival_daylight',
  ];
  for (const key of expectedPresets) {
    const p = ROOM_LIGHTING_PRESETS[key];
    ok(Boolean(p), `preset "${key}" exists`);
    ok(p.maxSrgbChannel <= 243, `preset "${key}" maxSrgbChannel ${p.maxSrgbChannel} <= 243`);
    for (const c of [p.hemi.sky, p.hemi.ground, p.key.color, p.fill.color, p.practical.color, p.candle.color, p.ember.color, p.lightning.color]) {
      const srgb = linearToSrgb8(c);
      for (let ch = 0; ch < 3; ch++) {
        ok(Number.isFinite(srgb[ch]) && srgb[ch] <= 243, `preset "${key}" channel sRGB ${srgb[ch]} <= 243`);
      }
    }
  }

  const rig = createLightingRig({ shadows: false });
  const room = createRoomLighting(rig, 'storm_night', {
    loopPeriod: 59,
    pureBlackBackground: true,
    practicals: [
      { id: 'desk_candle', kind: 'candle', priority: 10, pos: [0.5, 0.95, -0.4] },
      { id: 'hearth_ember', kind: 'ember', priority: 6, pos: [-1.2, 0.35, -1.3] },
    ],
  });
  ok(room.background === '#000000', 'pureBlackBackground yields #000000');

  const sampleTimes = [0, 1.5, 12.25, 29.5, 45.1, 59];
  const modAt = (t) => ({
    lightning: pulseEnvelope(t, 12.25, 0.35, 2),
    candleFlicker: 0.8,
    emberPulse: 0.7,
    moonDrift: 0.5,
  });

  // Zero-allocation check: repeated apply() returns exact same pre-allocated state & sub-arrays
  const s0 = room.apply(0, modAt(0));
  const p0Ref = s0.points[0];
  const d0Ref = s0.dirs[0];
  const sMid = room.apply(12.25, modAt(12.25));
  ok(s0 === sMid && sMid.points[0] === p0Ref && sMid.dirs[0] === d0Ref, 'createRoomLighting.apply performs zero state allocations');
  ok(sMid.dirs[0].intensity > ROOM_LIGHTING_PRESETS.storm_night.key.intensity, 'lightning modulator lifts key intensity');

  const digestAt = (t) => {
    room.apply(t, modAt(t));
    const d = createDigest();
    rig.mixInto(d);
    return d.hex();
  };

  // Forward, Reverse, Shuffled bit-exact seek parity
  const fwd = sampleTimes.map(digestAt);
  ok(fwd[0] === fwd[fwd.length - 1], 'loopPeriod lighting digest is bit-identical at t=0 and t=59');

  for (let i = sampleTimes.length - 1; i >= 0; i--) {
    ok(digestAt(sampleTimes[i]) === fwd[i], `roomLighting reverse seek t=${sampleTimes[i]} bit-identical`);
  }
  for (const idx of shuffled(sampleTimes.map((_, i) => i), 99)) {
    ok(digestAt(sampleTimes[idx]) === fwd[idx], `roomLighting shuffled seek t=${sampleTimes[idx]} bit-identical`);
  }
}

console.log(`[test_studio_document] PASS (${checks} checks)`);
