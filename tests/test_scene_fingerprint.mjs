#!/usr/bin/env node
/**
 * NEngine Scene Fingerprint Suite: fingerprintScene & diffFingerprints
 *
 * Tests multi-frame deterministic scene hashing (SHA-256 in Node, FNV-1a fallback),
 * per-part attribution, invariance to uuid / opaque creation order / names / userData
 * / unused material slots, sensitivity to 1 mm pose shifts, colours, PBR/draw state,
 * renderOrder, coplanar transparent sibling order, ShaderMaterial uniforms (including
 * real NEngine sky & smoke shaders), morph targets & influences, InstancedMesh,
 * geometry index & vertex colours, texture data & UV transforms, unreadable texture
 * warnings, lights & light targets, camera under a moved parent rig, scene background
 * & fog, Points & Lines, unnamed children stable naming, `NOTHING_CHECKED`, and
 * `proveAudit` coverage.
 *
 * Run: node tests/test_scene_fingerprint.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createScene as createBackgammon } from '../showcase/backgammon_scene.js';
import { createScene as createSweeping } from '../showcase/sweeping_scene.js';
import { createScene as createTalking } from '../showcase/talking_scene.js';
import { createAtelier } from '../src/core/atelier.js';
import { createSkyBackdrop, evalDaylight } from '../src/core/daylight.js';
import { THREE } from '../src/core/three.js';
import { createSmokePlume } from '../src/library/fire_elements.js';
import { computeSceneSignature } from '../src/validation/physics_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import { diffFingerprints, fingerprintScene } from '../src/validation/scene_fingerprint.js';
import {
  compareSnapshots,
  createExactDigest,
  proveExactComparison,
  shuffleFrames,
  worldFramesFor,
} from '../scripts/same_as_before.mjs';

let passed = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  passed++;
};
const eq = (a, b, msg) => {
  assert.equal(a, b, msg);
  passed++;
};
const deepEq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  passed++;
};
const throws = (fn, match, msg) => {
  assert.throws(fn, match, msg);
  passed++;
};

function findFirstMesh(root) {
  let found = null;
  root.traverse((o) => {
    if (!found && o.isMesh && o.material && !Array.isArray(o.material) && o.material.color) {
      found = o;
    }
  });
  return found;
}

// ---------------------------------------------------------------------------
// 1. Baseline fault: computeSceneSignature() and director.signature() miss colour changes
// ---------------------------------------------------------------------------
function testExistingSignaturesBlindToColor() {
  const demo = createSweeping({ width: 320, height: 180 });
  demo.director.evaluate(0);
  const mesh = findFirstMesh(demo.figure.root);
  ok(Boolean(mesh), 'sweeping demo figure has a coloured mesh');

  const sigValBefore = computeSceneSignature(demo.root);
  const sigDirBefore = demo.director.signature(0);
  const prevHex = mesh.material.color.getHex();

  mesh.material.color.setHex(0xff00ff);
  const sigValAfter = computeSceneSignature(demo.root);
  const sigDirAfter = demo.director.signature(0);
  mesh.material.color.setHex(prevHex);

  eq(sigValAfter, sigValBefore, 'existing computeSceneSignature stays unchanged and blind to colour');
  eq(sigDirAfter, sigDirBefore, 'existing director.signature stays unchanged and blind to colour');
}

// ---------------------------------------------------------------------------
// 2. Three demos: twice, reverse order, rebuilt twice, 1 mm hand shift, colour change
// ---------------------------------------------------------------------------
function testThreeDemos() {
  const demos = [
    {
      name: 'talking',
      build: () => createTalking({ width: 320, height: 180 }),
      frames: [0, 30, 60, 120, 180],
      movePart: 'Seated',
      colorPart: 'Tall',
      getFigure: (d, name) => d.figures[name],
    },
    {
      name: 'sweeping',
      build: () => createSweeping({ width: 320, height: 180 }),
      frames: [0, 30, 90, 150, 210],
      movePart: 'Sweeper',
      colorPart: 'Sweeper',
      getFigure: (d) => d.figure,
    },
    {
      name: 'backgammon',
      build: () => createBackgammon({ width: 320, height: 180 }),
      frames: [0, 30, 60, 120, 180],
      movePart: 'Near',
      colorPart: 'Far',
      getFigure: (d, name) => d.players.find((p) => p.figure.name === name).figure,
    },
  ];

  for (const spec of demos) {
    const d1 = spec.build();
    const fpA = fingerprintScene(d1.director, { frames: spec.frames });
    const fpB = fingerprintScene(d1.director, { frames: spec.frames });
    const fpRev = fingerprintScene(d1.director, { frames: spec.frames.slice().reverse() });

    eq(fpA.ok, true, `${spec.name}: fingerprint ok`);
    eq(fpA.kind, 'sha256', `${spec.name}: uses sha256 in Node`);
    eq(fpA.checked.frames, spec.frames.length, `${spec.name}: checked.frames matches`);
    ok(fpA.checked.meshes > 0, `${spec.name}: checked.meshes > 0 (${fpA.checked.meshes})`);
    ok(fpA.checked.parts > 0, `${spec.name}: checked.parts > 0 (${fpA.checked.parts})`);
    ok(spec.movePart in fpA.parts, `${spec.name}: default parts includes ${spec.movePart}`);
    ok(spec.colorPart in fpA.parts, `${spec.name}: default parts includes ${spec.colorPart}`);

    eq(fpB.total, fpA.total, `${spec.name}: same scene twice gives identical total`);
    deepEq(fpB.parts, fpA.parts, `${spec.name}: same scene twice gives identical parts`);
    deepEq(diffFingerprints(fpA, fpB), { same: true, parts: [], added: [], removed: [], frames: [] }, `${spec.name}: diff same twice`);

    eq(fpRev.total, fpA.total, `${spec.name}: reverse frame order gives identical total`);
    deepEq(fpRev.parts, fpA.parts, `${spec.name}: reverse frame order gives identical parts`);
    deepEq(diffFingerprints(fpA, fpRev), { same: true, parts: [], added: [], removed: [], frames: [] }, `${spec.name}: diff reverse order`);

    // Scene built twice independently (fresh uuids)
    const d2 = spec.build();
    const fpRebuilt = fingerprintScene(d2.director, { frames: spec.frames });
    eq(fpRebuilt.total, fpA.total, `${spec.name}: scene built twice gives identical total`);
    deepEq(fpRebuilt.parts, fpA.parts, `${spec.name}: scene built twice gives identical parts`);
    eq(diffFingerprints(fpA, fpRebuilt).same, true, `${spec.name}: diff rebuilt scene is same`);

    // One hand moved 1 mm in one sampled frame -> changes total and ONLY that person
    const targetFrame = spec.frames[1];
    const fpMoveBase = fingerprintScene(
      (f) => d1.director.evaluate(f),
      { root: d1.root, frames: spec.frames },
    );
    const figM = spec.getFigure(d1, spec.movePart);
    const handNode = figM.hands?.[0]?.root || findFirstMesh(figM.root);
    ok(Boolean(handNode), `${spec.name}: located hand node for ${spec.movePart}`);
    const savedHandX = handNode.position.x;
    const fpMovePerturbed = fingerprintScene(
      (f) => {
        handNode.position.x = savedHandX;
        d1.director.evaluate(f);
        if (f === targetFrame) {
          handNode.position.x += 0.001;
        }
      },
      { root: d1.root, frames: spec.frames },
    );
    handNode.position.x = savedHandX;
    ok(fpMovePerturbed.total !== fpMoveBase.total, `${spec.name}: 1 mm hand shift changes total`);
    const moveDiff = diffFingerprints(fpMoveBase, fpMovePerturbed);
    eq(moveDiff.same, false, `${spec.name}: 1 mm hand shift diff.same is false`);
    deepEq(moveDiff.parts, [spec.movePart], `${spec.name}: 1 mm hand shift names only ${spec.movePart}`);
    deepEq(moveDiff.frames, [targetFrame], `${spec.name}: 1 mm hand shift names only frame ${targetFrame}`);
    deepEq(moveDiff.added, [], `${spec.name}: 1 mm hand shift no added parts`);
    deepEq(moveDiff.removed, [], `${spec.name}: 1 mm hand shift no removed parts`);

    // One colour changed -> names ONLY that part
    const figC = spec.getFigure(d1, spec.colorPart);
    const colorMesh = findFirstMesh(figC.root);
    const savedMat = colorMesh.material;
    colorMesh.material = savedMat.clone();
    colorMesh.material.color.setHex(0x2a7f62);
    const fpColorChanged = fingerprintScene(d1.director, { frames: spec.frames });
    colorMesh.material = savedMat;
    const colorDiff = diffFingerprints(fpA, fpColorChanged);
    eq(colorDiff.same, false, `${spec.name}: colour change diff.same is false`);
    deepEq(colorDiff.parts, [spec.colorPart], `${spec.name}: colour change names only ${spec.colorPart}`);
    deepEq(colorDiff.frames, spec.frames, `${spec.name}: colour change affects all sampled frames`);
  }
}

// ---------------------------------------------------------------------------
// 3. Synthetic unit tests: all visual properties, real NEngine shaders,
//    morphs, transparent order, camera parent rig, Points/Line, background/fog,
//    name invariance, unused material slots, unreadable textures, unnamed children
// ---------------------------------------------------------------------------
function makeSyntheticScene({ reverseOrder = false, userDataVal = 'a' } = {}) {
  const scene = new THREE.Scene();
  scene.name = 'stage';
  scene.background = new THREE.Color(0x182028);
  scene.fog = new THREE.Fog(0x182028, 4, 18);

  const groupA = new THREE.Group();
  groupA.name = 'Alpha';
  groupA.userData = { tag: userDataVal };

  const texData = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
  const dataTex = new THREE.DataTexture(texData, 2, 2, THREE.RGBAFormat);
  dataTex.needsUpdate = true;

  const matA = new THREE.MeshStandardMaterial({
    color: 0x8090a0,
    opacity: 0.9,
    transparent: true,
    depthWrite: true,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
    roughness: 0.6,
    metalness: 0.2,
    emissive: 0x102030,
    emissiveIntensity: 0.5,
    map: dataTex,
  });

  // Geometry with index, vertex colours, morph targets, and groups using only slot 0
  const boxGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
  const posAttr = boxGeo.attributes.position;
  const vColors = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    vColors[i * 3] = 0.8;
    vColors[i * 3 + 1] = 0.6;
    vColors[i * 3 + 2] = 0.4;
  }
  boxGeo.setAttribute('color', new THREE.BufferAttribute(vColors, 3));
  const morphPos = new Float32Array(posAttr.array.length);
  for (let i = 0; i < morphPos.length; i += 3) {
    morphPos[i] = posAttr.array[i] * 1.25;
    morphPos[i + 1] = posAttr.array[i + 1] * 1.25;
    morphPos[i + 2] = posAttr.array[i + 2] * 1.25;
  }
  boxGeo.morphAttributes.position = [new THREE.BufferAttribute(morphPos, 3)];
  boxGeo.clearGroups();
  boxGeo.addGroup(0, boxGeo.index.count, 0);

  const unusedMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
  const meshA1 = new THREE.Mesh(boxGeo, [matA, unusedMat]);
  meshA1.name = 'Body';
  meshA1.position.set(0, 0.2, 0);
  meshA1.morphTargetInfluences = [0.2];
  meshA1.userData = { note: userDataVal };

  // ShaderMaterial mesh with scalar, vector, colour, matrix, texture uniforms
  const shaderTexData = new Uint8Array([12, 34, 56, 255]);
  const shaderTex = new THREE.DataTexture(shaderTexData, 1, 1, THREE.RGBAFormat);
  shaderTex.needsUpdate = true;
  const shaderMat = new THREE.ShaderMaterial({
    uniforms: {
      uLevel: { value: 0.5 },
      uTint: { value: new THREE.Color(0x4488cc) },
      uDir: { value: new THREE.Vector3(0, 1, 0) },
      uMat: { value: new THREE.Matrix3().identity() },
      uMap: { value: shaderTex },
    },
    vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }',
  });
  const meshShader = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), shaderMat);
  meshShader.name = 'Panel';
  meshShader.position.set(-0.6, 0.2, 0);

  // InstancedMesh
  const instGeo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
  const instMat = new THREE.MeshStandardMaterial({ color: 0xcc8844, roughness: 0.8 });
  const instMesh = new THREE.InstancedMesh(instGeo, instMat, 2);
  instMesh.name = 'Pebbles';
  const m0 = new THREE.Matrix4().makeTranslation(0.3, 0.1, 0);
  const m1 = new THREE.Matrix4().makeTranslation(0.4, 0.1, 0);
  instMesh.setMatrixAt(0, m0);
  instMesh.setMatrixAt(1, m1);
  instMesh.setColorAt(0, new THREE.Color(0xaa5522));
  instMesh.setColorAt(1, new THREE.Color(0x55aa22));
  instMesh.instanceMatrix.needsUpdate = true;
  instMesh.instanceColor.needsUpdate = true;

  // Points and Line
  const ptsGeo = new THREE.BufferGeometry();
  ptsGeo.setAttribute('position', new THREE.Float32BufferAttribute([0.2, 0.5, 0, 0.3, 0.6, 0], 3));
  const points = new THREE.Points(ptsGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.05 }));
  points.name = 'Dust';

  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.2, 0.5, 0, -0.1, 0.7, 0], 3));
  const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x00ffaa }));
  line.name = 'Wire';

  if (reverseOrder) {
    groupA.add(line, points, instMesh, meshShader, meshA1);
  } else {
    groupA.add(meshA1, meshShader, instMesh, points, line);
  }

  // Coplanar transparent siblings in Beta
  const groupB = new THREE.Group();
  groupB.name = 'Beta';
  const paneGeo = new THREE.PlaneGeometry(0.5, 0.5);
  const paneRed = new THREE.Mesh(
    paneGeo,
    new THREE.MeshStandardMaterial({ color: 0xdd3333, transparent: true, opacity: 0.5, depthWrite: false }),
  );
  paneRed.name = 'PaneRed';
  paneRed.position.set(1.0, 0.3, 0);
  paneRed.renderOrder = 1;

  const paneBlue = new THREE.Mesh(
    paneGeo,
    new THREE.MeshStandardMaterial({ color: 0x3333dd, transparent: true, opacity: 0.5, depthWrite: false }),
  );
  paneBlue.name = 'PaneBlue';
  paneBlue.position.set(1.0, 0.3, 0);
  paneBlue.renderOrder = 1;
  groupB.add(paneRed, paneBlue);

  // DirectionalLight with target (tests light.target mutation M15)
  const dirLight = new THREE.DirectionalLight(0xffeecc, 2.0);
  dirLight.name = 'Sun';
  dirLight.position.set(0, 3, 2);
  dirLight.target.position.set(0, 0, 0);

  if (reverseOrder) {
    scene.add(dirLight.target, dirLight, groupB, groupA);
  } else {
    scene.add(groupA, groupB, dirLight, dirLight.target);
  }

  // Camera inside a parent rig OUTSIDE scene (tests camera.updateWorldMatrix(true, false))
  const camRig = new THREE.Group();
  camRig.name = 'CameraRig';
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.set(0, 1, 5);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camRig.add(camera);

  const evaluate = (frame) => {
    meshShader.position.y = 0.2 + frame * 0.01;
  };

  return {
    root: scene,
    groupA,
    groupB,
    meshA1,
    boxGeo,
    matA,
    unusedMat,
    dataTex,
    meshShader,
    shaderMat,
    shaderTex,
    instMesh,
    points,
    line,
    paneRed,
    paneBlue,
    dirLight,
    camRig,
    camera,
    evaluate,
  };
}

function testInvarianceAndSensitivity() {
  const s1 = makeSyntheticScene({ reverseOrder: false, userDataVal: 'first' });
  const s2 = makeSyntheticScene({ reverseOrder: true, userDataVal: 'completely_different' });

  const fp1 = fingerprintScene(s1.evaluate, { root: s1.root, start: 0, end: 45, step: 15, camera: s1.camera });
  const fp2 = fingerprintScene(s2.evaluate, { root: s2.root, start: 0, end: 45, step: 15, camera: s2.camera });

  eq(fp1.ok, true, 'synthetic scene fp1 ok');
  eq(fp1.warnings.length, 0, 'readable DataTextures emit 0 warnings');
  deepEq(fp1.frames.map((x) => x.frame), [0, 15, 30], 'start/end/step produces expected frames');
  eq(fp2.total, fp1.total, 'opaque creation order, uuids and userData do not change total');
  deepEq(fp2.parts, fp1.parts, 'opaque creation order, uuids and userData do not change parts');

  // Sub-1e-6 jitter and -0 must not change hash
  s1.meshA1.position.x = -0;
  s1.meshA1.position.y = 0.2 + 1e-8;
  const fpJitter = fingerprintScene(s1.evaluate, { root: s1.root, start: 0, end: 45, step: 15, camera: s1.camera });
  eq(fpJitter.total, fp1.total, '1e-8 position noise and -0 stay within 1e-6 rounding');
  s1.meshA1.position.set(0, 0.2, 0);

  // Names NEVER change total or frame digests (mesh, group, light, material, geometry, camera, root)
  const savedNames = {
    root: s1.root.name,
    groupA: s1.groupA.name,
    meshA1: s1.meshA1.name,
    light: s1.dirLight.name,
    mat: s1.matA.name,
    geom: s1.boxGeo.name,
    cam: s1.camera.name,
  };
  s1.root.name = 'renamed_stage';
  s1.groupA.name = 'RenamedAlpha';
  s1.meshA1.name = 'RenamedBody';
  s1.dirLight.name = 'RenamedSun';
  s1.matA.name = 'RenamedMat';
  s1.boxGeo.name = 'RenamedGeo';
  s1.camera.name = 'RenamedCam';
  const fpRenamed = fingerprintScene(s1.evaluate, { root: s1.root, start: 0, end: 45, step: 15, camera: s1.camera });
  eq(fpRenamed.total, fp1.total, 'renaming objects/materials/lights/camera does NOT change total');
  deepEq(fpRenamed.frames, fp1.frames, 'renaming does NOT change per-frame totals');
  eq(fpRenamed.parts.RenamedAlpha, fp1.parts.Alpha, 'renamed top-level part keeps same part digest under new name');
  s1.root.name = savedNames.root;
  s1.groupA.name = savedNames.groupA;
  s1.meshA1.name = savedNames.meshA1;
  s1.dirLight.name = savedNames.light;
  s1.matA.name = savedNames.mat;
  s1.boxGeo.name = savedNames.geom;
  s1.camera.name = savedNames.cam;

  // Unused material slot in material[] (not referenced by geom.groups) must NOT change digest
  const prevUnused = s1.unusedMat.color.getHex();
  s1.unusedMat.color.setHex(0xff00aa);
  s1.unusedMat.roughness = 0.05;
  const fpUnusedSlot = fingerprintScene(s1.evaluate, { root: s1.root, start: 0, end: 45, step: 15, camera: s1.camera });
  eq(fpUnusedSlot.total, fp1.total, 'unused material slot mutation does NOT change total');
  deepEq(fpUnusedSlot.parts, fp1.parts, 'unused material slot mutation does NOT change parts');
  s1.unusedMat.color.setHex(prevUnused);
  s1.unusedMat.roughness = 0.9;

  // Every visual property change (including all 4 fingerprint mutations M12-M15) caught via proveAudit
  const checkMatchesBase = () => {
    const cur = fingerprintScene(s1.evaluate, { root: s1.root, start: 0, end: 45, step: 15, camera: s1.camera });
    const diff = diffFingerprints(fp1, cur);
    const violations = diff.same
      ? []
      : [{ code: 'SCENE_CHANGED', id: diff.parts.join(',') || 'scene', message: `changed frames ${diff.frames.join(',')}` }];
    return { ok: cur.ok && diff.same, violations, checked: cur.checked };
  };

  const proved = proveAudit(
    checkMatchesBase,
    [
      {
        name: 'opacity changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.opacity;
          s1.matA.opacity = 0.4;
          return () => { s1.matA.opacity = prev; };
        },
      },
      {
        name: 'roughness changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.roughness;
          s1.matA.roughness = 0.2;
          return () => { s1.matA.roughness = prev; };
        },
      },
      {
        name: 'metalness changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.metalness;
          s1.matA.metalness = 0.8;
          return () => { s1.matA.metalness = prev; };
        },
      },
      {
        name: 'emissive colour changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.emissive.getHex();
          s1.matA.emissive.setHex(0x884422);
          return () => { s1.matA.emissive.setHex(prev); };
        },
      },
      {
        name: 'emissive intensity changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.emissiveIntensity;
          s1.matA.emissiveIntensity = 1.5;
          return () => { s1.matA.emissiveIntensity = prev; };
        },
      },
      {
        name: 'depthWrite flipped',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.depthWrite;
          s1.matA.depthWrite = !prev;
          return () => { s1.matA.depthWrite = prev; };
        },
      },
      {
        name: 'blending mode changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.blending;
          s1.matA.blending = THREE.AdditiveBlending;
          return () => { s1.matA.blending = prev; };
        },
      },
      {
        name: 'material side changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.side;
          s1.matA.side = THREE.DoubleSide;
          return () => { s1.matA.side = prev; };
        },
      },
      {
        name: 'DataTexture pixel changed without needsUpdate',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.dataTex.image.data[0];
          s1.dataTex.image.data[0] = 250;
          return () => { s1.dataTex.image.data[0] = prev; };
        },
      },
      {
        name: 'DataTexture UV repeat/offset changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prevX = s1.dataTex.repeat.x;
          s1.dataTex.repeat.x = 3;
          return () => { s1.dataTex.repeat.x = prevX; };
        },
      },
      {
        name: 'ShaderMaterial scalar uniform changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.shaderMat.uniforms.uLevel.value;
          s1.shaderMat.uniforms.uLevel.value = 0.9;
          return () => { s1.shaderMat.uniforms.uLevel.value = prev; };
        },
      },
      {
        name: 'ShaderMaterial colour uniform changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.shaderMat.uniforms.uTint.value.getHex();
          s1.shaderMat.uniforms.uTint.value.setHex(0xff5522);
          return () => { s1.shaderMat.uniforms.uTint.value.setHex(prev); };
        },
      },
      {
        name: 'ShaderMaterial vector uniform changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.shaderMat.uniforms.uDir.value.x;
          s1.shaderMat.uniforms.uDir.value.x = 0.5;
          return () => { s1.shaderMat.uniforms.uDir.value.x = prev; };
        },
      },
      {
        name: 'ShaderMaterial matrix uniform changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.shaderMat.uniforms.uMat.value.elements[0];
          s1.shaderMat.uniforms.uMat.value.elements[0] = 2.0;
          return () => { s1.shaderMat.uniforms.uMat.value.elements[0] = prev; };
        },
      },
      {
        name: 'ShaderMaterial DataTexture uniform changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.shaderTex.image.data[0];
          s1.shaderTex.image.data[0] = 240;
          return () => { s1.shaderTex.image.data[0] = prev; };
        },
      },
      {
        name: 'morphTargetInfluences changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.meshA1.morphTargetInfluences[0];
          s1.meshA1.morphTargetInfluences[0] = 0.85;
          return () => { s1.meshA1.morphTargetInfluences[0] = prev; };
        },
      },
      {
        name: 'morphAttributes position changed',
        code: 'SCENE_CHANGED',
        plant() {
          const attr = s1.boxGeo.morphAttributes.position[0];
          const prev = attr.array[0];
          attr.array[0] = prev + 0.1;
          attr.needsUpdate = true;
          return () => { attr.array[0] = prev; attr.needsUpdate = true; };
        },
      },
      {
        name: 'geometry position changed',
        code: 'SCENE_CHANGED',
        plant() {
          const pos = s1.boxGeo.attributes.position;
          const prev = pos.array[0];
          pos.array[0] = prev + 0.05;
          pos.needsUpdate = true;
          return () => { pos.array[0] = prev; pos.needsUpdate = true; };
        },
      },
      {
        name: 'geometry index changed (kills M13)',
        code: 'SCENE_CHANGED',
        plant() {
          const idx = s1.boxGeo.index;
          const a = idx.array[0], b = idx.array[1];
          idx.array[0] = b;
          idx.array[1] = a;
          idx.needsUpdate = true;
          return () => { idx.array[0] = a; idx.array[1] = b; idx.needsUpdate = true; };
        },
      },
      {
        name: 'vertex colour attribute changed (kills M14)',
        code: 'SCENE_CHANGED',
        plant() {
          const col = s1.boxGeo.attributes.color;
          const prev = col.array[0];
          col.array[0] = 0.1;
          col.needsUpdate = true;
          return () => { col.array[0] = prev; col.needsUpdate = true; };
        },
      },
      {
        name: 'InstancedMesh instanceMatrix changed (kills M12)',
        code: 'SCENE_CHANGED',
        plant() {
          const orig = new THREE.Matrix4();
          s1.instMesh.getMatrixAt(0, orig);
          const moved = orig.clone().setPosition(0.9, 0.1, 0);
          s1.instMesh.setMatrixAt(0, moved);
          s1.instMesh.instanceMatrix.needsUpdate = true;
          return () => { s1.instMesh.setMatrixAt(0, orig); s1.instMesh.instanceMatrix.needsUpdate = true; };
        },
      },
      {
        name: 'transparent renderOrder swapped',
        code: 'SCENE_CHANGED',
        plant() {
          s1.paneRed.renderOrder = 2;
          s1.paneBlue.renderOrder = 1;
          return () => { s1.paneRed.renderOrder = 1; s1.paneBlue.renderOrder = 1; };
        },
      },
      {
        name: 'coplanar transparent siblings order swapped',
        code: 'SCENE_CHANGED',
        plant() {
          s1.groupB.children.reverse();
          return () => { s1.groupB.children.reverse(); };
        },
      },
      {
        name: 'Points geometry changed',
        code: 'SCENE_CHANGED',
        plant() {
          const pos = s1.points.geometry.attributes.position;
          const prev = pos.array[0];
          pos.array[0] = prev + 0.1;
          pos.needsUpdate = true;
          return () => { pos.array[0] = prev; pos.needsUpdate = true; };
        },
      },
      {
        name: 'Line material colour changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.line.material.color.getHex();
          s1.line.material.color.setHex(0xff0000);
          return () => { s1.line.material.color.setHex(prev); };
        },
      },
      {
        name: 'scene.background changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.root.background.getHex();
          s1.root.background.setHex(0x405060);
          return () => { s1.root.background.setHex(prev); };
        },
      },
      {
        name: 'scene.fog changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.root.fog.far;
          s1.root.fog.far = 9;
          return () => { s1.root.fog.far = prev; };
        },
      },
      {
        name: 'light intensity changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.dirLight.intensity;
          s1.dirLight.intensity = 3.5;
          return () => { s1.dirLight.intensity = prev; };
        },
      },
      {
        name: 'DirectionalLight target moved (kills M15)',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.dirLight.target.position.x;
          s1.dirLight.target.position.x = 2.0;
          return () => { s1.dirLight.target.position.x = prev; };
        },
      },
      {
        name: 'camera moved',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.camera.position.x;
          s1.camera.position.x = prev + 0.25;
          return () => { s1.camera.position.x = prev; };
        },
      },
      {
        name: 'camera parent rig moved outside root',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.camRig.position.x;
          s1.camRig.position.x = 5.0;
          return () => { s1.camRig.position.x = prev; };
        },
      },
      {
        name: 'vertex normal perturbed',
        code: 'SCENE_CHANGED',
        plant() {
          const n = s1.boxGeo.attributes.normal;
          const prev = n.array[0];
          n.array[0] = prev + 0.1;
          n.needsUpdate = true;
          return () => { n.array[0] = prev; n.needsUpdate = true; };
        },
      },
      {
        name: 'mesh castShadow switched',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.meshA1.castShadow;
          s1.meshA1.castShadow = !prev;
          return () => { s1.meshA1.castShadow = prev; };
        },
      },
      {
        name: 'mesh receiveShadow switched',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.meshA1.receiveShadow;
          s1.meshA1.receiveShadow = !prev;
          return () => { s1.meshA1.receiveShadow = prev; };
        },
      },
      {
        name: 'light castShadow switched',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.dirLight.castShadow;
          s1.dirLight.castShadow = !prev;
          return () => { s1.dirLight.castShadow = prev; };
        },
      },
      {
        name: 'light shadow.bias changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prevCast = s1.dirLight.castShadow;
          const prevBias = s1.dirLight.shadow.bias;
          s1.dirLight.castShadow = true;
          s1.dirLight.shadow.bias = prevBias + 0.002;
          return () => {
            s1.dirLight.castShadow = prevCast;
            s1.dirLight.shadow.bias = prevBias;
          };
        },
      },
      {
        name: 'material onBeforeCompile shader patch changed',
        code: 'SCENE_CHANGED',
        plant() {
          const hadOwn = Object.hasOwn(s1.matA, 'onBeforeCompile');
          const prev = s1.matA.onBeforeCompile;
          s1.matA.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('}', 'gl_FragColor.r = 1.0; }'); };
          return () => {
            if (hadOwn) s1.matA.onBeforeCompile = prev;
            else delete s1.matA.onBeforeCompile;
          };
        },
      },
      {
        name: 'material customProgramCacheKey changed',
        code: 'SCENE_CHANGED',
        plant() {
          const hadOwn = Object.hasOwn(s1.matA, 'customProgramCacheKey');
          const prev = s1.matA.customProgramCacheKey;
          s1.matA.customProgramCacheKey = () => 'custom-patch-v2';
          return () => {
            if (hadOwn) s1.matA.customProgramCacheKey = prev;
            else delete s1.matA.customProgramCacheKey;
          };
        },
      },
      {
        name: 'material defines changed',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.matA.defines;
          s1.matA.defines = { ...(prev || {}), EXTRA_PATCH: 1 };
          return () => { s1.matA.defines = prev; };
        },
      },
      {
        name: 'mesh own onBeforeRender hook changed',
        code: 'SCENE_CHANGED',
        plant() {
          const hadOwn = Object.hasOwn(s1.meshA1, 'onBeforeRender');
          const prev = s1.meshA1.onBeforeRender;
          s1.meshA1.onBeforeRender = () => { /* patched */ };
          return () => {
            if (hadOwn) s1.meshA1.onBeforeRender = prev;
            else delete s1.meshA1.onBeforeRender;
          };
        },
      },
      {
        name: 'mesh shifted by 0.1 mm',
        code: 'SCENE_CHANGED',
        plant() {
          const prev = s1.meshA1.position.x;
          s1.meshA1.position.x = prev + 0.0001;
          return () => { s1.meshA1.position.x = prev; };
        },
      },
    ],
    { name: 'fingerprintScene' },
  );
  eq(proved.ok, true, `proveAudit caught all ${proved.planted.length} planted visual faults (${JSON.stringify(proved.violations)})`);
  ok(proved.planted.every((p) => p.found), 'every planted visual fault was found');

  // Coplanar transparent siblings swapped WITHOUT a camera also detected
  const fpNoCamA = fingerprintScene(s1.evaluate, { root: s1.root, frames: [0] });
  s1.groupB.children.reverse();
  const fpNoCamB = fingerprintScene(s1.evaluate, { root: s1.root, frames: [0] });
  s1.groupB.children.reverse();
  eq(diffFingerprints(fpNoCamA, fpNoCamB).same, false, 'coplanar transparent siblings swap detected even without camera');

  // Disjoint same-depth transparent parts built in reversed order must NOT change digest (with AND without camera);
  // partially overlapping same-depth transparent parts MUST change digest when order is swapped.
  const makeTransparentPair = (xA, xB, reversed) => {
    const g = new THREE.Group();
    const pA = new THREE.Mesh(
      new THREE.PlaneGeometry(0.6, 0.6),
      new THREE.MeshStandardMaterial({ color: 0xcc4444, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    pA.position.set(xA, 0, 0);
    const pB = new THREE.Mesh(
      new THREE.PlaneGeometry(0.6, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x4444cc, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    pB.position.set(xB, 0, 0);
    if (reversed) g.add(pB, pA);
    else g.add(pA, pB);
    return g;
  };
  const camT = new THREE.OrthographicCamera(-5, 5, 3, -3, 0.1, 20);
  camT.position.set(0, 0, 5);
  camT.lookAt(0, 0, 0);
  camT.updateProjectionMatrix();

  const disj1 = makeTransparentPair(-3, 3, false);
  const disj2 = makeTransparentPair(-3, 3, true);
  const fpDisjCam1 = fingerprintScene(() => {}, { root: disj1, frames: [0], camera: camT });
  const fpDisjCam2 = fingerprintScene(() => {}, { root: disj2, frames: [0], camera: camT });
  eq(fpDisjCam1.total, fpDisjCam2.total, 'disjoint same-depth transparent siblings in reversed order give identical total (with camera)');
  const fpDisjNoCam1 = fingerprintScene(() => {}, { root: disj1, frames: [0] });
  const fpDisjNoCam2 = fingerprintScene(() => {}, { root: disj2, frames: [0] });
  eq(fpDisjNoCam1.total, fpDisjNoCam2.total, 'disjoint same-depth transparent siblings in reversed order give identical total (without camera)');

  const ovl1 = makeTransparentPair(-0.15, 0.15, false);
  const ovl2 = makeTransparentPair(-0.15, 0.15, true);
  const fpOvlCam1 = fingerprintScene(() => {}, { root: ovl1, frames: [0], camera: camT });
  const fpOvlCam2 = fingerprintScene(() => {}, { root: ovl2, frames: [0], camera: camT });
  ok(fpOvlCam1.total !== fpOvlCam2.total, 'partially overlapping same-depth transparent siblings in reversed order change total (with camera)');
  const fpOvlNoCam1 = fingerprintScene(() => {}, { root: ovl1, frames: [0] });
  const fpOvlNoCam2 = fingerprintScene(() => {}, { root: ovl2, frames: [0] });
  ok(fpOvlNoCam1.total !== fpOvlNoCam2.total, 'partially overlapping same-depth transparent siblings in reversed order change total (without camera)');

  // Same quantized depth (dz = 0.00004 < 0.5/1e4) overlapping in the picture must change digest with camera
  const makeNearCoplanarPair = (reversed) => {
    const g = new THREE.Group();
    const pA = new THREE.Mesh(
      new THREE.PlaneGeometry(0.6, 0.6),
      new THREE.MeshStandardMaterial({ color: 0xcc4444, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    pA.position.set(0, 0, 0);
    const pB = new THREE.Mesh(
      new THREE.PlaneGeometry(0.6, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x4444cc, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    pB.position.set(0.1, 0, 0.00004);
    if (reversed) g.add(pB, pA);
    else g.add(pA, pB);
    return g;
  };
  const fpNear1 = fingerprintScene(() => {}, { root: makeNearCoplanarPair(false), frames: [0], camera: camT });
  const fpNear2 = fingerprintScene(() => {}, { root: makeNearCoplanarPair(true), frames: [0], camera: camT });
  ok(fpNear1.total !== fpNear2.total, 'near-coplanar same-depth transparent siblings overlapping in picture change total (with camera)');

  // Perspective camera check: disjoint vs overlapping same-depth transparent siblings
  const camP = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 50);
  camP.position.set(0, 0, 8);
  camP.lookAt(0, 0, 0);
  camP.updateProjectionMatrix();
  const fpDisjPersp1 = fingerprintScene(() => {}, { root: disj1, frames: [0], camera: camP });
  const fpDisjPersp2 = fingerprintScene(() => {}, { root: disj2, frames: [0], camera: camP });
  eq(fpDisjPersp1.total, fpDisjPersp2.total, 'disjoint same-depth transparent siblings in reversed order give identical total (perspective camera)');
  const fpOvlPersp1 = fingerprintScene(() => {}, { root: ovl1, frames: [0], camera: camP });
  const fpOvlPersp2 = fingerprintScene(() => {}, { root: ovl2, frames: [0], camera: camP });
  ok(fpOvlPersp1.total !== fpOvlPersp2.total, 'overlapping same-depth transparent siblings in reversed order change total (perspective camera)');
}

// ---------------------------------------------------------------------------
// 4. Real NEngine ShaderMaterials (sky backdrop & smoke plume), unreadable
//    textures warning, unnamed children stable naming
// ---------------------------------------------------------------------------
function testRealShadersWarningsAndUnnamed() {
  // 4a. Real NEngine createSkyBackdrop: noon vs sunset
  const K = createAtelier('night_study');
  const skyRoot = new THREE.Group();
  const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);
  cam.position.set(0, 1.5, 5);
  cam.lookAt(0, 1.5, 0);
  cam.updateProjectionMatrix();
  const sky = createSkyBackdrop(K, skyRoot);
  const noon = evalDaylight({ sunElevation: 55, sunAzimuth: 40, cloud: 0.1, clarity: 0.7 });
  const sunset = evalDaylight({ sunElevation: 4, sunAzimuth: 85, cloud: 0.2, clarity: 0.5 });
  const fpNoon = fingerprintScene(() => sky.userData.api.setDaylight(noon, cam), { root: skyRoot, frames: [0], camera: cam });
  const fpSunset = fingerprintScene(() => sky.userData.api.setDaylight(sunset, cam), { root: skyRoot, frames: [0], camera: cam });
  eq(fpNoon.ok, true, 'real NEngine sky backdrop fingerprint ok');
  eq(diffFingerprints(fpNoon, fpSunset).same, false, 'createSkyBackdrop noon vs sunset detected');

  // 4b. Real NEngine createSmokePlume uniform mutation
  const smokeRoot = new THREE.Group();
  const plume = createSmokePlume(K, smokeRoot, { name: 'Chimney' });
  const fpSmokeA = fingerprintScene((f) => plume.userData.api.update(f / 60), { root: smokeRoot, frames: [0, 30] });
  let smokeMat = null;
  smokeRoot.traverse((o) => { if (!smokeMat && o.material?.isShaderMaterial) smokeMat = o.material; });
  ok(Boolean(smokeMat), 'createSmokePlume uses a ShaderMaterial');
  const firstScalarKey = Object.keys(smokeMat.uniforms).find((k) => typeof smokeMat.uniforms[k]?.value === 'number');
  ok(Boolean(firstScalarKey), 'smoke ShaderMaterial has a scalar uniform');
  const prevVal = smokeMat.uniforms[firstScalarKey].value;
  smokeMat.uniforms[firstScalarKey].value = prevVal + 123;
  const fpSmokeB = fingerprintScene((f) => plume.userData.api.update(f / 60), { root: smokeRoot, frames: [0, 30] });
  smokeMat.uniforms[firstScalarKey].value = prevVal;
  eq(diffFingerprints(fpSmokeA, fpSmokeB).same, false, `createSmokePlume uniform (${firstScalarKey}) change detected`);

  // 4c. Unreadable texture (plain Texture / CanvasTexture in Node) listed in warnings by part name
  const warnRoot = new THREE.Group();
  const part = new THREE.Group();
  part.name = 'Poster';
  const unreadableTex = new THREE.Texture();
  unreadableTex.name = 'poster_canvas';
  const posterMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshStandardMaterial({ map: unreadableTex }),
  );
  part.add(posterMesh);
  warnRoot.add(part);
  const fpWarn = fingerprintScene(() => {}, { root: warnRoot, frames: [0] });
  eq(fpWarn.ok, true, 'unreadable texture scene still fingerprints ok');
  ok(
    Array.isArray(fpWarn.warnings) && fpWarn.warnings.some((w) => w.code === 'UNREADABLE_TEXTURE' && w.part === 'Poster'),
    `unreadable texture listed in warnings naming part "Poster" (got ${JSON.stringify(fpWarn.warnings)})`,
  );

  // 4d. Unnamed children of root get stable names by place in the tree (never NOTHING_CHECKED)
  const unnamedRoot = new THREE.Group();
  const c0 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x336699 }));
  const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x996633 }));
  c1.position.x = 1;
  unnamedRoot.add(c0, c1);
  const fpUnnamed1 = fingerprintScene(() => {}, { root: unnamedRoot, frames: [0] });
  eq(fpUnnamed1.ok, true, 'unnamed root children do NOT fail NOTHING_CHECKED');
  eq(fpUnnamed1.checked.parts, 2, 'two unnamed children yield 2 parts');
  const partKeys = Object.keys(fpUnnamed1.parts);
  eq(partKeys.length, 2, 'stable names assigned for both unnamed children');
  c1.material.color.setHex(0x11cc44);
  const fpUnnamed2 = fingerprintScene(() => {}, { root: unnamedRoot, frames: [0] });
  const uDiff = diffFingerprints(fpUnnamed1, fpUnnamed2);
  eq(uDiff.same, false, 'mutation on unnamed child detected');
  deepEq(uDiff.parts, [partKeys[1]], 'only the mutated unnamed child is named in diff.parts');
}

function testEmptyRangeAndDiffErrors() {
  const s = makeSyntheticScene();

  // Empty range: start === end
  const empty1 = fingerprintScene(s.evaluate, { root: s.root, start: 10, end: 10, step: 15 });
  eq(empty1.ok, false, 'empty start===end fails');
  ok(empty1.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty start===end reports NOTHING_CHECKED');
  eq(empty1.checked.frames, 0, 'empty start===end has checked.frames === 0');

  // Empty range: frames: []
  const empty2 = fingerprintScene(s.evaluate, { root: s.root, frames: [] });
  eq(empty2.ok, false, 'empty frames:[] fails');
  ok(empty2.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty frames:[] reports NOTHING_CHECKED');

  // Explicit parts, added and removed parts
  const fpAB = fingerprintScene(s.evaluate, { root: s.root, frames: [0, 15], parts: { Alpha: s.groupA, Beta: s.groupB } });
  const fpAC = fingerprintScene(s.evaluate, { root: s.root, frames: [0, 15], parts: { Alpha: s.groupA, Gamma: s.groupB } });
  const diffParts = diffFingerprints(fpAB, fpAC);
  eq(diffParts.same, false, 'added/removed parts makes same false');
  deepEq(diffParts.added, ['Gamma'], 'reports added part');
  deepEq(diffParts.removed, ['Beta'], 'reports removed part');
  deepEq(diffParts.parts, [], 'Alpha itself did not change');

  // Mismatched frame lists throw
  const fpOtherFrames = fingerprintScene(s.evaluate, { root: s.root, frames: [0, 30] });
  throws(() => diffFingerprints(fpAB, fpOtherFrames), /frame/i, 'different frames lists throw');

  // Mismatched kind throws
  const fpFakeKind = { ...fpAB, kind: 'fnv1a64' };
  throws(() => diffFingerprints(fpAB, fpFakeKind), /kind/i, 'different digest kind throws');

  // Non-Node browser fallback (fnv1a64 via createDigest) works and detects colour changes
  const fpUrl = new URL('../src/validation/scene_fingerprint.js', import.meta.url).href;
  const threeUrl = new URL('../src/core/three.js', import.meta.url).href;
  const sub = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true });
       const { THREE } = await import(${JSON.stringify(threeUrl)});
       const { fingerprintScene, diffFingerprints } = await import(${JSON.stringify(fpUrl)});
       const root = new THREE.Group();
       const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x336699 }));
       m.name = 'Box';
       root.add(m);
       const a = fingerprintScene((f) => { m.position.x = f * 0.1; }, { root, frames: [0, 10] });
       m.material.color.setHex(0xff0000);
       const b = fingerprintScene((f) => { m.position.x = f * 0.1; }, { root, frames: [0, 10] });
       console.log(JSON.stringify({ kind: a.kind, ok: a.ok, diff: diffFingerprints(a, b) }));`,
    ],
    { encoding: 'utf8' },
  );
  eq(sub.status, 0, `browser fallback path runs cleanly: ${sub.stderr}`);
  const fallback = JSON.parse(sub.stdout.trim());
  eq(fallback.kind, 'fnv1a64', 'browser fallback reports kind fnv1a64');
  eq(fallback.ok, true, 'browser fallback fingerprint ok');
  eq(fallback.diff.same, false, 'browser fallback detects colour change');
  deepEq(fallback.diff.parts, ['Box'], 'browser fallback names changed part');
}

async function testExactComparisonAndFreshDemoFaults() {
  // Freshly built demo faults: no cache can hide normals, shadow switches, shader patches, or 0.1 mm shifts
  const freshFingerprint = (plant) => {
    const { director } = createTalking({ width: 320, height: 180 });
    let wall = null;
    director.scene.traverse((o) => { if (!wall && o.name === 'Wall') wall = o; });
    ok(Boolean(wall), 'talking demo has Wall mesh');
    plant?.(wall);
    return fingerprintScene(director, { frames: [0, 211, 500] });
  };

  const baseFresh = freshFingerprint();
  eq(freshFingerprint().total, baseFresh.total, 'freshly built talking demo fingerprints identically twice');
  for (const [label, plant] of [
    ['normals turned round', (w) => {
      w.geometry = w.geometry.clone();
      const a = w.geometry.attributes.normal;
      for (let i = 0; i < a.array.length; i++) a.array[i] *= -1;
      a.needsUpdate = true;
    }],
    ['castShadow and receiveShadow switched', (w) => {
      w.castShadow = !w.castShadow;
      w.receiveShadow = !w.receiveShadow;
    }],
    ['onBeforeCompile shader patch', (w) => {
      w.material = w.material.clone();
      w.material.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('}', 'gl_FragColor.r = 1.0; }'); };
    }],
    ['0.1 mm wall shift', (w) => {
      w.position.x += 0.0001;
      w.updateMatrix();
    }],
  ]) {
    const mutated = freshFingerprint(plant);
    ok(mutated.total !== baseFresh.total, `fresh demo fingerprint catches ${label}`);
  }

  // Exact comparison ruler: proveAudit over planted normal, shader line, 0.1 mm shift, and shadow switch
  const exactProof = await proveExactComparison();
  eq(exactProof.ok, true, `proveExactComparison passed (${JSON.stringify(exactProof.violations)})`);
  ok(exactProof.checked.frames === 3 && exactProof.checked.numbers > 1e6, `exact checked counts valid (${JSON.stringify(exactProof.checked)})`);
  ok(exactProof.planted.length >= 4 && exactProof.planted.every((p) => p.found), 'every exact planted fault caught');

  // Exact comparison detects single 32-bit float ULP change (stricter than 1e-6 rounded fingerprint)
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x336699 }));
  g.add(box);
  const cam = new THREE.PerspectiveCamera();
  const d0 = createExactDigest();
  d0.frame(g, cam);
  const h0 = d0.hex();
  const posArr = box.geometry.attributes.position.array;
  const origV = posArr[0];
  const u = new Uint32Array(new Float32Array([origV]).buffer);
  u[0] += 1;
  posArr[0] = new Float32Array(u.buffer)[0];
  const d1 = createExactDigest();
  d1.frame(g, cam);
  posArr[0] = origV;
  ok(d1.hex() !== h0, 'createExactDigest detects a single 32-bit float ULP vertex change');

  // Multi-world frame selection and deterministic shuffle
  const multiDir = {
    worlds: [{ name: 'wA' }, { name: 'wB' }],
    timeline: [
      { world: 'wA', start: 0, end: 100 },
      { world: 'wB', start: 100, end: 250 },
    ],
    totalFrames: 250,
  };
  const plans = worldFramesFor(multiDir, 12);
  eq(plans.length, 2, 'worldFramesFor covers both worlds');
  eq(plans[0].frames.length, 12, 'world wA gets 12 frames');
  eq(plans[1].frames.length, 12, 'world wB gets 12 frames');
  eq(plans[0].frames[0], 0, 'world wA starts at 0');
  eq(plans[0].frames[11], 99, 'world wA ends at 99');
  eq(plans[1].frames[0], 100, 'world wB starts at 100');
  eq(plans[1].frames[11], 249, 'world wB ends at 249');
  const shuf = shuffleFrames(plans[0].frames);
  eq(shuf.length, 12, 'shuffleFrames preserves length');
  ok(!shuf.every((v, i) => v === plans[0].frames[i]), 'shuffleFrames changes evaluation order');
  deepEq(shuf.slice().sort((a, b) => a - b), plans[0].frames, 'shuffleFrames keeps exact same frame set');

  // compareSnapshots catches diffs and shuffle parity failures
  const snapA = {
    demos: { 'a.js': { hex: 'aaa', worlds: { w: { hex: 'w1', frames: [0, 1] } }, parityOk: true, parityDiffs: [], frames: 2 } },
    catalogue: { hex: 'c1', factories: { 'library/x': 'f1' } },
  };
  const snapSame = structuredClone(snapA);
  eq(compareSnapshots(snapA, snapSame).ok, true, 'compareSnapshots passes on identical snapshots');
  const snapDiff = structuredClone(snapA);
  snapDiff.catalogue.factories['library/x'] = 'f2';
  const rDiff = compareSnapshots(snapA, snapDiff);
  eq(rDiff.ok, false, 'compareSnapshots fails on factory diff');
  ok(rDiff.violations.some((v) => v.code === 'FACTORY_DIFF'), 'reports FACTORY_DIFF');
  const snapParity = structuredClone(snapA);
  snapParity.demos['a.js'].parityOk = false;
  snapParity.demos['a.js'].parityDiffs = [1];
  const rParity = compareSnapshots(snapA, snapParity);
  eq(rParity.ok, false, 'compareSnapshots fails on shuffle parity mismatch');
  ok(rParity.violations.some((v) => v.code === 'SHUFFLE_PARITY'), 'reports SHUFFLE_PARITY');
}

// Run all
testExistingSignaturesBlindToColor();
testThreeDemos();
testInvarianceAndSensitivity();
testRealShadersWarningsAndUnnamed();
testEmptyRangeAndDiffErrors();
await testExactComparisonAndFreshDemoFaults();

console.log(`[test_scene_fingerprint] PASS (${passed} assertions, checked 3 demos + 41 planted visual faults + fresh demo faults + exact ruler + real shaders + browser fallback)`);
