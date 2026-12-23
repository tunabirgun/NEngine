#!/usr/bin/env node
/**
 * NEngine Camera View, Audit Input, Sight & Moving Demos Verification Suite
 *
 * Tests:
 *   1. `createProjector`: read-only width, height, and perMetre(point) (parallel and perspective)
 *   2. `createView`: three.js parallel camera, shot spec, perspective camera, update(), toCamera()
 *   3. `readAuditInput`: figures (map, list, single, duplicate name), frames (start..end and list),
 *      needs errors, pose(frame) with poseFigures, and switched-off stage error
 *   4. `createSight`: FrontSide / BackSide / DoubleSide as drawn, multi-material hit face,
 *      nxNoOcclude, ignore (names and function), position.version bounds refresh,
 *      toCamera().distance limit, and material side restoration even on thrown errors
 *   5. Clean moving showcase demos through `auditAppearances`
 *
 * Run: node tests/test_audit_input.mjs
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { applyCamSpec, createProjector, createStageCamera, createView, pixelsPerMetre } from '../src/core/camera.js';
import { readAuditInput } from '../src/validation/audit_input.js';
import { createSight, materialCovers, meshCovers } from '../src/validation/sight.js';
import { auditAppearances } from '../src/validation/appearance_audit.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';
import { createAtelier } from '../src/core/atelier.js';
import { createFigure } from '../src/characters/figures.js';

let passed = 0;
let failed = 0;
function test(name, run) {
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 6).join('\n         ')}`);
  }
}

console.log('Camera: createProjector & createView');

test('createProjector attaches read-only width, height and perMetre', () => {
  const ortho = createStageCamera();
  applyCamSpec(ortho, { target: [0, 1, 0], azimuth: 30, elevation: 20, halfHeight: 3, distance: 12 }, 16 / 9);
  const pO = createProjector(ortho, 1280, 720);
  assert.equal(pO.width, 1280);
  assert.equal(pO.height, 720);
  assert.throws(() => { pO.width = 100; }, TypeError);
  assert.throws(() => { pO.height = 100; }, TypeError);
  assert.throws(() => { pO.perMetre = () => 0; }, TypeError);
  const expectedO = pixelsPerMetre(ortho, 720);
  assert.ok(Math.abs(pO.perMetre([0, 1, 0]) - expectedO) < 1e-9);
  assert.ok(Math.abs(pO.perMetre([4, -2, -5]) - expectedO) < 1e-9);

  const persp = new T.PerspectiveCamera(40, 16 / 9, 0.2, 50);
  persp.position.set(0, 1, 6);
  persp.lookAt(0, 1, 0);
  const pP = createProjector(persp, 1600, 900);
  assert.equal(pP.width, 1600);
  assert.equal(pP.height, 900);
  for (const [z, d] of [[0, 6], [2, 4], [-4, 10]]) {
    const got = pP.perMetre([1.5, 1, z]);
    const want = pixelsPerMetre(persp, 900, d);
    assert.ok(Math.abs(got - want) < 1e-6, `z=${z}: ${got} vs ${want}`);
  }
  assert.equal(pP.perMetre([0, 1, 8]), 0); // behind eye
  return 'parallel constant + 3 perspective depths';
});

test('createView handles three.js parallel, shot spec, perspective, toCamera and update()', () => {
  const spec = { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 12, near: 0.5, far: 50 };
  const vShot = createView(spec, 1280, 720);
  assert.equal(vShot.width, 1280);
  assert.equal(vShot.height, 720);
  assert.ok(vShot.camera.isOrthographicCamera);
  const out = { direction: new T.Vector3(), distance: 0 };
  vShot.toCamera([0, 1, 0], out);
  assert.ok(Math.abs(out.direction.z - 1) < 1e-9 && Math.abs(out.distance - 11.5) < 1e-9, `shot toCamera: ${out.distance}`);
  vShot.toCamera([0, 1, 11.8], out); // past near plane (11.5)
  assert.equal(out.distance, 0);

  const persp = new T.PerspectiveCamera(40, 16 / 9, 0.3, 40);
  persp.position.set(0, 1, 5);
  persp.lookAt(0, 1, 0);
  const vPersp = createView(persp, 1280, 720);
  const r0 = vPersp.toCamera([0, 1, 0]);
  assert.ok(Math.abs(r0.direction.z - 1) < 1e-9 && Math.abs(r0.distance - 4.7) < 1e-9);
  const px0 = vPersp.project([0, 1, 0]);
  // Move camera and call update(): project and toCamera must reflect new pose
  persp.position.set(3, 1, 5);
  persp.lookAt(0, 1, 0);
  vPersp.update();
  const r1 = vPersp.toCamera([0, 1, 0]);
  assert.ok(Math.abs(r1.distance - (Math.hypot(3, 5) - 0.3)) < 1e-6);
  const px1 = vPersp.project([1, 1, 0]);
  assert.ok(Math.abs(px1[0] - px0[0]) > 20);

  assert.throws(() => createView({}, 1280, 720), RangeError);
  assert.throws(() => createView(spec, 0, 720), RangeError);
  return 'ortho near-plane, persp eye-near, moving update()';
});

test('Camera under a moved parent rig updates ancestors first, and perspective off-axis near plane stops clipped blockers', () => {
  const rig = new T.Group();
  const cam = createStageCamera(0.5, 50);
  applyCamSpec(cam, { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10, near: 0.5, far: 50 }, 16 / 9);
  rig.add(cam);
  rig.updateMatrixWorld(true);
  // Move parent rig WITHOUT calling rig.updateMatrixWorld()
  rig.position.set(5, 0, 0);
  const p = createProjector(cam, 1280, 720);
  const px = p([5, 1, 0]);
  assert.ok(Math.abs(px[0] - 640) < 1e-6 && Math.abs(px[1] - 360) < 1e-6, `stale parent matrix in createProjector: ${px}`);

  // Also test createView().update() and auditAppearances when rig moves outside root
  const root = new T.Group();
  const box = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial());
  box.position.set(5, 1, 0);
  root.add(box);
  rig.position.set(0, 0, 0);
  rig.updateMatrixWorld(true);
  const r = auditAppearances({
    root, camera: cam, width: 1280, height: 720, frames: 10, loop: false, watch: { box },
    evalFrame: () => { rig.position.set(5, 0, 0); },
  });
  assert.ok(r.ok, `camera under moved parent caused false jumps: ${JSON.stringify(r.violations)}`);

  // Perspective off-axis near plane: FOV 90, near 2.0, eye at (0,0,5) -> near plane is z = 3.0.
  // An occluder at z = 3.3 is behind the near plane (clipped by WebGL) and must not block (4.5, 0, 0).
  const wide = new T.PerspectiveCamera(90, 16 / 9, 2.0, 50);
  wide.position.set(0, 0, 5);
  wide.lookAt(0, 0, 0);
  const wView = createView(wide, 1280, 720);
  const wRoot = new T.Group();
  const nearWall = new T.Mesh(new T.PlaneGeometry(20, 20), new T.MeshStandardMaterial({ side: T.DoubleSide }));
  nearWall.position.set(0, 0, 3.3);
  wRoot.add(nearWall);
  wRoot.updateMatrixWorld(true);
  const wSight = createSight(wRoot, wView);
  wSight.refresh();
  assert.equal(wSight.hidden([4.5, 0, 0]), null, 'occluder behind off-axis perspective near plane must not block');
  nearWall.position.set(0, 0, 2.5); // in front of near plane z=3.0 -> must block!
  wRoot.updateMatrixWorld(true);
  wSight.refresh();
  assert.equal(wSight.hidden([4.5, 0, 0]), nearWall, 'occluder in front of off-axis near plane must block');
  return 'parent rig ancestors + off-axis perspective near plane';
});

console.log('Input: readAuditInput');

test('readAuditInput normalizes figures, frames, view, needs, pose and hidden root', () => {
  const K = createAtelier();
  const root = new T.Group();
  const figA = createFigure(K, root, { name: 'Ada', coat: 'shirt' });
  const figB = createFigure(K, root, { name: 'Ben', coat: 'shirt' });
  const dup = createFigure(K, root, { name: 'Ada', coat: 'shirt' });

  // Single figure, list, and map
  assert.deepEqual(Object.keys(readAuditInput({ figures: figA }, { name: 'test' }).figures), ['Ada']);
  assert.deepEqual(Object.keys(readAuditInput({ figures: [figA, figB] }, { name: 'test' }).figures), ['Ada', 'Ben']);
  assert.deepEqual(Object.keys(readAuditInput({ figures: { First: figA, Second: figB } }, { name: 'test' }).figures), ['First', 'Second']);
  assert.throws(() => readAuditInput({ figures: [figA, dup] }, { name: 'test' }), RangeError);

  // Frames: start..end (end excluded) and explicit list
  assert.deepEqual(readAuditInput({ start: 2, end: 6 }, { name: 'test' }).frames, [2, 3, 4, 5]);
  assert.deepEqual(readAuditInput({ frames: [0, 15, 30] }, { name: 'test' }).frames, [0, 15, 30]);
  assert.equal(readAuditInput({}, { name: 'test' }).view, null);

  // Missing required fields name check and field
  for (const field of ['root', 'figures', 'camera', 'view', 'width', 'height', 'evalFrame', 'frames']) {
    assert.throws(
      () => readAuditInput({}, { name: 'myCheck', needs: [field] }),
      (err) => err instanceof RangeError && err.message.includes('myCheck') && err.message.toLowerCase().includes(field.toLowerCase()),
      `missing ${field}`,
    );
  }

  // pose(frame) applies returned poses via poseFigures and updates root & view
  const cam = createStageCamera();
  applyCamSpec(cam, { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10 }, 16 / 9);
  const baseA = figA.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const movedA = figA.restPose({ x: 1.25, y: 0, z: 0, yaw: 0 });
  const parsed = readAuditInput({
    root, figures: figA, camera: cam, width: 640, height: 360,
    evalFrame: (f) => { cam.position.x = f * 0.1; return f === 1 ? movedA : baseA; },
    start: 0, end: 2,
  }, { name: 'myCheck', needs: ['root', 'figures', 'camera', 'evalFrame', 'frames'] });
  parsed.pose(1);
  assert.ok(Math.abs(figA.root.position.x - 1.25) < 1e-6);
  assert.ok(Math.abs(parsed.view.toCamera([0, 1, 0]).direction.z - 1) < 1e-6);

  // Switched-off stage or parent throws the director message
  root.visible = false;
  assert.throws(() => parsed.pose(0), /the stage is switched off; pose it through director\.evaluate\(frame\)/);
  root.visible = true;
  const parent = new T.Group();
  parent.add(root);
  parent.visible = false;
  assert.throws(() => parsed.pose(0), /the stage is switched off; pose it through director\.evaluate\(frame\)/);
  parent.visible = true;
  return 'figures, frames, needs, poseFigures, hidden-stage guard';
});

console.log('Sight: createSight');

test('createSight handles sides as drawn, multi-material, nxNoOcclude, ignore, deformed bounds, distance limit and error restore', () => {
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = createStageCamera(0.5, 50); applyCamSpec(c, { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10, near: 0.5, far: 50 }, 16 / 9); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(40, 16 / 9, 0.5, 50); c.position.set(0, 1, 10); c.lookAt(0, 1, 0); return c; }],
  ]) {
    const root = new T.Group();
    const wallMat = new T.MeshStandardMaterial({ side: T.FrontSide });
    const wall = new T.Mesh(new T.PlaneGeometry(3, 3), wallMat);
    wall.name = 'wall';
    wall.position.set(0, 1, 2);
    root.add(wall);
    const view = createView(makeCam(), 1280, 720);
    const sight = createSight(root, view);

    // FrontSide facing camera -> drawn -> covers
    wall.rotation.y = 0;
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), wall, `${camName}: FrontSide facing camera must cover`);
    assert.equal(wallMat.side, T.FrontSide);

    // FrontSide facing away -> not drawn -> does not cover
    wall.rotation.y = Math.PI;
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, `${camName}: FrontSide facing away must not cover`);
    assert.equal(wallMat.side, T.FrontSide);

    // BackSide facing away (so its back face faces camera) -> drawn -> covers
    wallMat.side = T.BackSide;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), wall, `${camName}: BackSide drawn face must cover`);
    assert.equal(wallMat.side, T.BackSide);

    // BackSide facing camera (so its back face is away) -> not drawn -> does not cover
    wall.rotation.y = 0;
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, `${camName}: BackSide undrawn face must not cover`);
    assert.equal(wallMat.side, T.BackSide);

    // DoubleSide covers from either orientation
    wallMat.side = T.DoubleSide;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), wall);
    wall.rotation.y = Math.PI;
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), wall);
    assert.equal(wallMat.side, T.DoubleSide);

    // Error thrown during hidden() still restores material.side!
    wallMat.side = T.FrontSide;
    wall.rotation.y = 0;
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.throws(() => sight.hidden([0, 1, 0], { but: () => { throw new Error('boom'); } }), /boom/);
    assert.equal(wallMat.side, T.FrontSide, `${camName}: material side was not restored after error`);

    // Wall behind camera (> toCamera().distance) hides nothing
    wall.position.set(0, 1, 15);
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, `${camName}: wall behind camera must not cover`);

    // Multi-material box: +Z face (group 4) is transparent 0.2, -Z face (group 5) is opaque
    const clearMat = new T.MeshStandardMaterial({ transparent: true, opacity: 0.2 });
    const opaqueMat = new T.MeshStandardMaterial({ opacity: 1 });
    const mats = [clearMat, clearMat, clearMat, clearMat, clearMat, opaqueMat];
    const multi = new T.Mesh(new T.BoxGeometry(2, 2, 0.2), mats);
    multi.name = 'multiBox';
    multi.position.set(0, 1, 2);
    root.remove(wall);
    root.add(multi);
    root.updateMatrixWorld(true);
    sight.refresh();
    // From [0,1,0] to camera at z=10, the camera sees +Z face (clearMat, opacity 0.2 -> NOT covering!),
    // while -Z face faces away from camera (culled as FrontSide -> NOT drawn!). So multi must NOT cover!
    assert.equal(sight.hidden([0, 1, 0]), null, `${camName}: multi-material transparent camera-facing face must not cover`);
    // Swap so +Z face is opaque -> now covers!
    mats[4] = opaqueMat;
    mats[5] = clearMat;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), multi, `${camName}: multi-material opaque camera-facing face must cover`);

    // userData.nxNoOcclude and ignore (names and function)
    multi.userData.nxNoOcclude = true;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null);
    multi.userData.nxNoOcclude = false;
    const byName = createSight(root, view, { ignore: ['multiBox'] });
    byName.refresh();
    assert.equal(byName.hidden([0, 1, 0]), null);
    const byFn = createSight(root, view, { ignore: (o) => o === multi });
    byFn.refresh();
    assert.equal(byFn.hidden([0, 1, 0]), null);

    // Moving vertex deformation refreshes stale bounds via position.version
    root.remove(multi);
    const geo = new T.BoxGeometry(1, 1, 0.1);
    geo.translate(-5, 1, 2);
    geo.computeBoundingSphere();
    const cloth = new T.Mesh(geo, new T.MeshStandardMaterial());
    cloth.name = 'cloth';
    root.add(cloth);
    root.updateMatrixWorld(true);
    const check = () => {
      sight.refresh();
      const hit = sight.hidden([0, 1, 0]);
      return withChecked({ ok: !hit, violations: hit ? [{ code: 'BLOCKED', id: hit.name }] : [] }, { rays: 1 }, { name: 'createSight' });
    };
    const proof = proveAudit(check, [{
      name: `deformed cloth (${camName})`,
      code: 'BLOCKED',
      plant: () => {
        const p = geo.attributes.position;
        for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + 5);
        p.needsUpdate = true;
        return () => {
          for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) - 5);
          p.needsUpdate = true;
        };
      },
    }], { name: 'createSight' });
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
  }
  return 'parallel + perspective, sides, multi-mat, bounds, error restore';
});

test('createSight handles exact 0.5 opacity boundary, mirrored and moved InstancedMesh, layers, clippingPlanes, and group ignore', () => {
  const cam = createStageCamera(0.5, 50);
  applyCamSpec(cam, { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10, near: 0.5, far: 50 }, 16 / 9);
  const view = createView(cam, 1280, 720);

  // 1. Exact 0.5 vs 0.49 opacity boundary (kills M3 on materialCovers, meshCovers, and createSight)
  {
    const root = new T.Group();
    const mat = new T.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
    const wall = new T.Mesh(new T.PlaneGeometry(3, 3), mat);
    wall.position.set(0, 1, 2);
    root.add(wall);
    root.updateMatrixWorld(true);
    assert.equal(materialCovers(mat), true, 'materialCovers: opacity 0.5 must cover');
    assert.equal(meshCovers(wall), true, 'meshCovers: opacity 0.5 must cover');
    const sight = createSight(root, view);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), wall, 'opacity 0.5 must cover');
    mat.opacity = 0.49;
    assert.equal(materialCovers(mat), false, 'materialCovers: opacity 0.49 must not cover');
    assert.equal(meshCovers(wall), false, 'meshCovers: opacity 0.49 must not cover');
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, 'opacity 0.49 must not cover');
  }

  // 2. InstancedMesh: mirrored instances match WebGL culling & moved instances refresh boundingSphere
  {
    const root = new T.Group();
    const inst = new T.InstancedMesh(new T.PlaneGeometry(3, 3), new T.MeshStandardMaterial({ side: T.FrontSide }), 2);
    inst.name = 'mirroredInst';
    const m0 = new T.Matrix4().compose(new T.Vector3(-8, 1, 2), new T.Quaternion(), new T.Vector3(1, 1, 1));
    const m1 = new T.Matrix4().compose(new T.Vector3(0, 1, 2), new T.Quaternion(), new T.Vector3(-1, 1, 1)); // det < 0, scaleX -> culled in WebGL
    inst.setMatrixAt(0, m0);
    inst.setMatrixAt(1, m1);
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    root.add(inst);
    root.updateMatrixWorld(true);
    const sight = createSight(root, view);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, 'FrontSide InstancedMesh instance with scale(-1,1,1) is culled by WebGL');

    // Change instance 1 to scale(1,1,-1) -> drawn by WebGL!
    m1.compose(new T.Vector3(0, 1, 2), new T.Quaternion(), new T.Vector3(1, 1, -1));
    inst.setMatrixAt(1, m1);
    inst.instanceMatrix.needsUpdate = true;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), inst, 'FrontSide InstancedMesh instance with scale(1,1,-1) is drawn by WebGL');

    // Moving a positive-det instance from x=-8 to x=0 without manual computeBoundingSphere must be caught
    m1.compose(new T.Vector3(8, 1, 2), new T.Quaternion(), new T.Vector3(1, 1, 1));
    inst.setMatrixAt(1, m1);
    m0.compose(new T.Vector3(-8, 1, 2), new T.Quaternion(), new T.Vector3(1, 1, 1));
    inst.setMatrixAt(0, m0);
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere(); // stale sphere at x=-8 and x=+8 (actually check 1-instance move!)
    const mover = new T.InstancedMesh(new T.PlaneGeometry(2, 2), new T.MeshStandardMaterial({ side: T.FrontSide }), 1);
    mover.name = 'movedInst';
    mover.setMatrixAt(0, new T.Matrix4().makeTranslation(-8, 1, 2));
    mover.instanceMatrix.needsUpdate = true;
    mover.computeBoundingSphere();
    root.remove(inst);
    root.add(mover);
    root.updateMatrixWorld(true);
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null);
    mover.setMatrixAt(0, new T.Matrix4().makeTranslation(0, 1, 2));
    mover.instanceMatrix.needsUpdate = true;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), mover, 'moved InstancedMesh must refresh stale boundingSphere');
  }

  // 3. Camera layers
  {
    const root = new T.Group();
    const w0 = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshStandardMaterial());
    w0.name = 'layer0Wall';
    w0.position.set(0, 1, 2);
    const w1 = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshStandardMaterial());
    w1.name = 'layer1Wall';
    w1.position.set(0, 1, 3);
    w1.layers.set(1);
    root.add(w0, w1);
    root.updateMatrixWorld(true);
    const layerCam = createStageCamera(0.5, 50);
    applyCamSpec(layerCam, { target: [0, 1, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10, near: 0.5, far: 50 }, 16 / 9);
    layerCam.layers.set(1);
    const lSight = createSight(root, createView(layerCam, 1280, 720));
    lSight.refresh();
    assert.equal(lSight.hidden([0, 1, 0]), w1, 'camera on layer 1 only sees layer 1 wall');
    layerCam.layers.set(2);
    assert.equal(lSight.hidden([0, 1, 0]), null, 'camera on layer 2 sees neither layer 0 nor layer 1 wall');
  }

  // 4. Material clippingPlanes (union + clipIntersection) and global clippingPlanes
  {
    const root = new T.Group();
    const mat = new T.MeshStandardMaterial();
    const wall = new T.Mesh(new T.PlaneGeometry(4, 4), mat);
    wall.name = 'clippedWall';
    wall.position.set(0, 1, 2);
    root.add(wall);
    root.updateMatrixWorld(true);
    const sight = createSight(root, view);
    // Plane x >= 1 keeps only x >= 1, clipping x = 0 away
    mat.clippingPlanes = [new T.Plane(new T.Vector3(1, 0, 0), -1)];
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, 'hit point clipped by material.clippingPlanes must not block');
    assert.equal(sight.hidden([1.5, 1, 0]), wall, 'unclipped side of wall must still block');

    // clipIntersection: clipped only when ALL planes clip (x < 1 AND y < 2)
    mat.clippingPlanes = [new T.Plane(new T.Vector3(1, 0, 0), -1), new T.Plane(new T.Vector3(0, 1, 0), -2)];
    mat.clipIntersection = true;
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, 'clipIntersection clips where all planes are negative');
    assert.equal(sight.hidden([0, 2.5, 0]), wall, 'clipIntersection keeps where one plane is positive');

    // Global clippingPlanes option on createSight
    mat.clippingPlanes = null;
    mat.clipIntersection = false;
    const gSight = createSight(root, view, { clippingPlanes: [new T.Plane(new T.Vector3(1, 0, 0), -1)] });
    gSight.refresh();
    assert.equal(gSight.hidden([0, 1, 0]), null, 'global clippingPlanes clips wall');
    assert.equal(gSight.hidden([1.5, 1, 0]), wall, 'unclipped side still blocks with global clippingPlanes');
  }

  // 5. ignore predicate on parent Group skips whole group
  {
    const root = new T.Group();
    const grp = new T.Group();
    grp.name = 'ignoredGroup';
    const child = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshStandardMaterial());
    child.name = 'childMesh';
    child.position.set(0, 1, 2);
    grp.add(child);
    root.add(grp);
    root.updateMatrixWorld(true);
    const sight = createSight(root, view, { ignore: (o) => o.name === 'ignoredGroup' });
    sight.refresh();
    assert.equal(sight.hidden([0, 1, 0]), null, 'ignore predicate on parent group must skip child meshes');
  }
  return '0.5 boundary, InstancedMesh, layers, clippingPlanes, group ignore';
});

console.log('Clean moving showcase demos');

const DEMO_CHECKS = [
  ['sweeping', async () => {
    const { createScene, SWEEPING_DEMO } = await import('../showcase/sweeping_scene.js');
    const s = createScene();
    return { root: s.root, camera: { ...SWEEPING_DEMO.view, distance: 9 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: 240, watch: { Sweeper: s.figure.root, Broom: s.broom, Leaves: s.litter }, width: 1280, height: 720, loop: false };
  }],
  ['ball_play', async () => {
    const { createScene, BALL_PLAY_DEMO } = await import('../showcase/ball_play_scene.js');
    const s = createScene();
    const watch = Object.fromEntries([...s.players.map((p) => [p.figure.name, p.figure.root]), ['Ball', s.ball]]);
    return { root: s.root, camera: { ...BALL_PLAY_DEMO.view, distance: 10 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: 240, watch, width: 1280, height: 720, loop: false };
  }],
  ['daily_life', async () => {
    const { createScene, LIFE_DEMO } = await import('../showcase/daily_life_scene.js');
    const s = createScene();
    const watch = Object.fromEntries(Object.entries(s.figures).map(([k, f]) => [k, f.root]));
    return { root: s.root, camera: { ...LIFE_DEMO.view, distance: 9 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: 240, watch, width: 1280, height: 720, loop: false };
  }],
  ['talking', async () => {
    const { createScene, TALKING_DEMO } = await import('../showcase/talking_scene.js');
    const s = createScene();
    const watch = Object.fromEntries(Object.entries(s.figures).map(([k, f]) => [k, f.root]));
    return { root: s.root, camera: { ...TALKING_DEMO.view, distance: 9 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: 240, watch, width: 1280, height: 720, loop: false };
  }],
  ['backgammon', async () => {
    const { createScene, BACKGAMMON_DEMO } = await import('../showcase/backgammon_scene.js');
    const s = createScene({ turns: 1 });
    const watch = Object.fromEntries([...s.players.map((p) => [p.figure.name, p.figure.root]), ['Game', s.set]]);
    return { root: s.root, camera: { ...BACKGAMMON_DEMO.view, distance: 9 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: Math.min(240, s.totalFrames), watch, width: 1280, height: 720, loop: false };
  }],
  ['haircut', async () => {
    const { createScene, HAIRCUT_DEMO } = await import('../showcase/haircut_scene.js');
    const s = createScene({ count: 2 });
    return { root: s.root, camera: { ...HAIRCUT_DEMO.view, distance: 9 }, evalFrame: (f) => s.director.evaluate(f), start: 0, end: Math.min(240, s.totalFrames), watch: { Barber: s.barber.root, Client: s.client.root, Scissors: s.scissors, Comb: s.comb }, width: 1280, height: 720, loop: false };
  }],
  ['showcase', async () => {
    const { createScene } = await import('../showcase/showcase_scene.js');
    const s = createScene({ width: 1280, height: 720 });
    // Watch ALL three study figures including Visitor (panels figure whose arm spins 91 deg at f200/f276).
    const watch = Object.fromEntries(s.study.figures.map((f, i) => [f.name || `Fig${i}`, f.root]));
    return { root: s.study.root, camera: s.director.camera, evalFrame: (f) => s.director.evaluate(f), start: 0, end: 300, watch, width: 1280, height: 720, loop: false };
  }],
];

for (const [name, load] of DEMO_CHECKS) {
  const opts = await load();
  test(`showcase/${name}_scene.js passes auditAppearances cleanly`, () => {
    const r = auditAppearances(opts);
    assert.ok(r.ok, r.violations.map((v) => `${v.code}: ${v.message}`).join('\n'));
    assert.ok(r.checked.steps > 100 && r.checked.inPicture > 100);
    return `${r.checked.objects} objects, ${r.checked.steps} steps, ${r.checked.changes} changes`;
  });
}

console.log(`\nAUDIT INPUT & SIGHT TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
