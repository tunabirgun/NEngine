#!/usr/bin/env node
/**
 * NEngine Mirror Test Suite (`aimMirror`, `mirrorSight`, `seenInMirror`, `lookFromMirror`, `auditMirrors`)
 *
 *   1. The law of reflection: a mirror aimed at a point shows it in the middle, from 5 cameras to 4 points
 *   2. How far down a mirror looks follows from the height of the camera
 *   3. The picture of the pipeline: a point falls on the glass exactly where the reflected line of sight meets it, for upright,
 *      leaning, lying and scaled mirrors, and the picture covers the pane and nothing more
 *   4. Pictures are as fine as the glass is large in the frame, the same for equal frames
 *   5. The scene of the showcase: the face is in the table mirror, both glasses are free and filled
 *   6. Planted faults: every code of the audit is found
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { aimMirror, applyCamSpec, createAtelier, createStageCamera, createTheme, mirrorPane, mirrorSight, seenInMirror } from '../src/core/index.js';
import { lookFromMirror, mirrorPixels, sightOf } from '../src/core/mirror.js';
import { MIRROR_VIOLATION_CODES, auditMirrors, proveAudit } from '../src/validation/index.js';
import { CAMERA, FACE, buildRoom, buildTableMirror, hangGlass } from '../showcase/mirror_scene.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
const equal = (a, b, message) => { checks++; assert.equal(a, b, message); };
const near = (a, b, tolerance, message) => ok(Math.abs(a - b) <= tolerance, `${message}: ${a} instead of ${b}`);
const refuses = (fn, pattern) => { checks++; assert.throws(fn, pattern); };

const camera = (azimuth, elevation, halfHeight = 1.5) => ({ target: [0, 0.8, 0], azimuth, elevation, halfHeight, distance: 24 });
const CAMERAS = [camera(0, 0), camera(30, 33), camera(-45, 33), camera(120, 20), camera(10, 60)];
/** A pane of glass facing +Z in its own frame. */
function hang(at, yaw = 0, pitch = 0, size = [0.4, 0.6], spec = {}) {
  const m = new T.Mesh(new T.PlaneGeometry(...size), new T.MeshBasicMaterial());
  m.name = 'glass';
  m.position.set(...at);
  m.rotation.order = 'YXZ';
  m.rotation.set(pitch, yaw, 0);
  m.userData.nxMirror = { normal: [0, 0, 1], ...spec };
  m.updateMatrixWorld(true);
  return m;
}

// ── 1: aiming ───────────────────────────────────────────────────────────────
for (const cam of CAMERAS) {
  for (const target of [[0.5, 1.2, 1.4], [-0.8, 0.3, 0.9], [0.1, 2.2, 0.6], [1.5, 1.0, 0.2]]) {
    const at = [0.1, 1.0, -0.4];
    const { normal, yaw, pitch } = aimMirror({ at, target, camera: cam });
    const glass = hang(at, yaw, pitch);
    const facing = new T.Vector3(0, 0, 1).transformDirection(glass.matrixWorld);
    near(facing.distanceTo(normal), 0, 1e-12, 'yaw and pitch give the normal');
    // Angle in is angle out, in one plane
    const back = sightOf(cam).negate();
    const out = new T.Vector3(...target).sub(new T.Vector3(...at)).normalize();
    near(back.dot(normal), out.dot(normal), 1e-12, 'law of reflection');
    near(back.clone().cross(out).dot(normal), 0, 1e-12, 'one plane');
    const seen = seenInMirror(mirrorPane(glass), cam, target);
    ok(seen && Math.abs(seen.x) < 1e-9 && Math.abs(seen.y) < 1e-9, 'the target is not in the middle of the glass');
    near(seen.distance, new T.Vector3(...target).distanceTo(new T.Vector3(...at)), 1e-9, 'distance');
  }
}
refuses(() => aimMirror({ at: [0, 1, 0], target: [0, 1, 0], camera: CAMERAS[0] }), RangeError);
refuses(() => aimMirror({ at: [0, 1, 0], target: sightOf(CAMERAS[1]).multiplyScalar(2).add(new T.Vector3(0, 1, 0)).toArray(), camera: CAMERAS[1] }), /line of sight/);

// ── 2: how far down it looks ────────────────────────────────────────────────
for (const [elevation, drop] of [[0, 0], [20, 0.364], [33, 0.6494], [45, 1]]) {
  near(mirrorSight([0, 0, 1], camera(0, elevation)).drop, drop, 5e-4, `upright mirror under a camera at ${elevation} degrees`);
}
ok(mirrorSight([0, 0, 1], camera(180, 33)).facing < 0, 'a mirror seen from behind');
equal(seenInMirror(mirrorPane(hang([0, 1, 0])), camera(180, 33), [0, 1, 1]), null);
equal(seenInMirror(mirrorPane(hang([0, 1, 0])), camera(0, 33), [0, 1, -1]), null);

// ── 3: the picture ──────────────────────────────────────────────────────────
let points = 0;
const through = new T.OrthographicCamera();
const toPicture = new T.Matrix4();
const plane = new T.Plane();
const stage = createStageCamera();
for (const cam of CAMERAS) {
  applyCamSpec(stage, cam, 1.5);
  stage.updateMatrixWorld(true);
  const { azimuth } = cam;
  const glasses = [
    hang([0.2, 1, -0.5], (azimuth * Math.PI) / 180 + 0.3, 0), hang([-0.4, 1.2, 0.3], (azimuth * Math.PI) / 180 - 0.5, -0.3), hang([0, 0.02, 0], 0, -Math.PI / 2, [0.5, 0.3]),
    hang([0.3, 0.8, 0], (azimuth * Math.PI) / 180, -0.1, [0.3, 0.3], { offset: 0.004 }),
  ];
  glasses[3].scale.setScalar(1.4);
  for (const glass of glasses) {
    glass.updateMatrixWorld(true);
    const pane = mirrorPane(glass);
    const facing = lookFromMirror(stage, pane, through, toPicture, plane);
    if (facing < 0.02) continue; // a mirror lying on the floor under a camera at eye height
    near(facing, mirrorSight(new T.Vector3(0, 0, 1).transformDirection(glass.matrixWorld), cam).facing, 1e-6, 'both ways to the line of sight');
    // The corners of the pane span the picture
    const spans = [[1, 0], [1, 0]];
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const p = pane.middle.clone().addScaledVector(pane.x, (a * pane.size[0]) / 2).addScaledVector(pane.y, (b * pane.size[1]) / 2).applyMatrix4(glass.matrixWorld);
      near(plane.distanceToPoint(p), 0, 1e-9, 'the plane is that of the glass');
      p.applyMatrix4(toPicture);
      [p.x, p.y].forEach((v, k) => { spans[k] = [Math.min(spans[k][0], v), Math.max(spans[k][1], v)]; });
    }
    for (const [lo, hi] of spans) ok(Math.abs(lo) < 1e-6 && Math.abs(hi - 1) < 1e-6, `the picture covers ${lo} to ${hi} of the pane`);
    // Any point before the glass: its picture lies under the place where the camera sees it in the glass
    const n = plane.normal;
    for (let i = 0; i < 12; i++) {
      const world = pane.middle.clone().applyMatrix4(glass.matrixWorld).addScaledVector(n, 0.2 + 0.15 * i).add(new T.Vector3(Math.sin(i * 2.1), Math.cos(i * 1.3), Math.sin(i)).multiplyScalar(0.1));
      const seen = seenInMirror(pane, cam, world);
      if (!seen) continue;
      const [inPicture, onGlass] = [world.clone().applyMatrix4(toPicture), seen.at.clone().applyMatrix4(toPicture)];
      ok(Math.hypot(inPicture.x - onGlass.x, inPicture.y - onGlass.y) < 1e-5, 'the picture of a point misses its place on the glass');
      ok(inPicture.z > 0 && inPicture.z < 1, 'the point is cut off by the near or far plane');
      points++;
    }
    // What lies behind is cut off by the plane of the glass, and in a steep view by the near plane as well
    const behind = pane.middle.clone().applyMatrix4(glass.matrixWorld).addScaledVector(n, -0.3);
    ok(plane.distanceToPoint(behind) < -0.29 && (facing < 0.8 || behind.applyMatrix4(toPicture).z < 0), 'what lies behind the glass is drawn');
  }
}
ok(points > 150, `only ${points} points`);

// ── 4: size of the picture ──────────────────────────────────────────────────
for (const px of [3, 40, 300, 700]) {
  const size = mirrorPixels(px, 2048);
  ok(Number.isInteger(size) && size >= Math.min(2048, 2 * px) - 1 && size <= Math.max(64, 2.9 * px), `${px} pixels give a picture of ${size}`);
  equal(size, mirrorPixels(px, 2048));
}
equal(mirrorPixels(5000, 2048), 2048);

// ── 5: the scene of the showcase ────────────────────────────────────────────
const K = createAtelier(createTheme('night_study'));
const room = (change = {}) => {
  const root = new T.Group();
  buildRoom(K, root);
  const parts = buildTableMirror(K, root, change);
  hangGlass(K, parts);
  return root;
};
const shows = [{ mirror: 'tableMirror.glass', points: [[...FACE]] }];
const ask = (root, more = {}) => auditMirrors(root, { camera: CAMERA, height: 1200, shows, ...more });
const good = ask(room());
ok(good.ok, JSON.stringify(good.violations));
equal(good.checked.mirrors, 2);
ok(good.checked.rays === 162 && good.checked.subjects === 1);
const table = good.mirrors.find((m) => m.id === 'tableMirror.glass');
ok(table.shows.some((s) => /skull|hair/.test(s.name)), `the table mirror shows ${table.shows.map((s) => s.name)}`);
ok(good.mirrors.find((m) => m.id === 'cheval.glass').shows[0].name === 'floor', 'an upright mirror under a high camera shows the floor');

// ── 6: planted faults ───────────────────────────────────────────────────────
const found = new Set();
function plant(code, root, more) {
  ok(!good.violations.some((v) => v.code === code));
  const r = ask(root, more);
  ok(r.violations.some((v) => v.code === code), `${code} went unnoticed: ${JSON.stringify(r.violations)}`);
  found.add(code);
}
const turned = room();
turned.getObjectByName('tableMirror').rotation.y += Math.PI;
plant('TURNED_AWAY', turned);
const blocked = room();
const screen = K.box(blocked, K.mat('#777777', 0.8, 0), 0.4, 1.4, 0.2, 0.9, 0.9, 0.02);
screen.name = 'screen';
plant('BLOCKED', blocked);
plant('SUBJECT_LOST', blocked);
plant('SUBJECT_LOST', room({ face: [0, 0.2, 1.5] })); // aimed at something else
plant('SUBJECT_LOST', room({ camera: { ...CAMERA, azimuth: -20 } })); // the camera was moved after the mirror was set
plant('SEES_NOTHING', room({ face: [0, 4, -0.4] })); // turned to the empty sky
plant('TOO_SMALL', room(), { height: 120 });
plant('NOTHING_TESTED', new T.Group());
plant('NOTHING_TESTED', room(), { shows: [{ mirror: 'shop.mirror', points: [[0, 1, 0]] }] });
refuses(() => auditMirrors(room(), { camera: {} }), TypeError);
assert.deepEqual([...found].sort(), [...MIRROR_VIOLATION_CODES].sort(), 'a kind of fault was never planted');

// ── 7: single-sided occluders, three.js parallel camera, perspective refusal, multi-frame spare ──
{
  const scene = room();
  const stageCam = createStageCamera();
  applyCamSpec(stageCam, CAMERA, 1600 / 1200);
  const orthoRes = auditMirrors(scene, { camera: stageCam, height: 1200, shows });
  ok(orthoRes.ok, `parallel three.js camera: ${JSON.stringify(orthoRes.violations)}`);
  equal(orthoRes.checked.mirrors, 2);

  const persp = new T.PerspectiveCamera(40, 4 / 3, 0.1, 40);
  persp.position.set(2, 2, 4);
  persp.lookAt(0, 1, 0);
  refuses(() => auditMirrors(scene, { camera: persp, height: 1200 }), RangeError);

  // Single-sided FrontSide curtain before mirror: drawn side blocks, undrawn side leaves free
  const boxScene = new T.Group();
  K.box(boxScene, K.mat('#aaaaaa', 0.9, 0), 0, 0, 0, 14, 0.1, 14).name = 'floor';
  const glass = new T.Mesh(new T.PlaneGeometry(0.8, 1.0), new T.MeshStandardMaterial());
  glass.name = 'shop.glass';
  glass.position.set(0, 1.2, -0.5);
  glass.userData.nxMirror = { normal: [0, 0, 1] };
  boxScene.add(glass);
  const curtain = new T.Mesh(new T.PlaneGeometry(2.0, 2.0), new T.MeshStandardMaterial({ color: '#333333', side: T.FrontSide }));
  curtain.name = 'frontSideBlocker';
  curtain.position.set(0, 1.2, 0.5);
  boxScene.add(curtain);
  const shot = { target: [0, 1.2, 0], azimuth: 0, elevation: 15, halfHeight: 2 };
  const orthoCam = createStageCamera();
  applyCamSpec(orthoCam, shot, 4 / 3);
  for (const [label, camArg] of [['shot', shot], ['three.js ortho', orthoCam]]) {
    curtain.rotation.y = Math.PI; // faces away from camera -> undrawn
    const sideBefore = curtain.material.side;
    const proof = proveAudit(
      () => auditMirrors(boxScene, { camera: camArg, height: 1080 }),
      [{ name: `FrontSide wall facing camera (${label})`, code: 'BLOCKED', plant: () => { curtain.rotation.y = 0; return () => { curtain.rotation.y = Math.PI; }; } }],
      { name: 'auditMirrors' },
    );
    ok(proof.ok, `${label}: ${JSON.stringify(proof.violations)}`);
    equal(curtain.material.side, sideBefore, `${label}: material side mutated`);
    ok(proof.mirrors[0].free === 1, `${label}: undrawn wall blocked mirror`);
  }

  // Multi-frame evalFrame + frames + spare
  curtain.rotation.y = 0;
  const evalFrame = (f) => { curtain.position.x = f === 20 ? 0 : 8; };
  const multiProof = proveAudit(
    () => auditMirrors(boxScene, { camera: orthoCam, height: 1080, evalFrame, frames: [0, 10, 20, 30, 40], spare: 0.25 }),
    [{ name: 'blocked in 1 of 5 frames with spare 0', code: 'BLOCKED', run: () => auditMirrors(boxScene, { camera: orthoCam, height: 1080, evalFrame, frames: [0, 10, 20, 30, 40], spare: 0 }) }],
    { name: 'auditMirrors' },
  );
  ok(multiProof.ok, `multi-frame: ${JSON.stringify(multiProof.violations)}`);

  // Switched-off stage throws a clear RangeError
  boxScene.visible = false;
  refuses(() => auditMirrors(boxScene, { camera: shot, height: 1080 }), /director\.evaluate/);
  boxScene.visible = true;

  // Far mirrors with shot lacking explicit distance (or target) still catch blockers in front (f499f48 parity)
  for (const [label, zPos, farShot] of [
    ['no target at z=70', 70, { azimuth: 0, elevation: 15, halfHeight: 2 }],
    ['target at 0, no distance at z=30', 30, { target: [0, 1.2, 0], azimuth: 0, elevation: 15, halfHeight: 2 }],
  ]) {
    const farRoot = new T.Group();
    K.box(farRoot, K.mat('#aaaaaa', 0.9, 0), 0, 0, zPos, 14, 0.1, 14).name = 'floor';
    const farGlass = new T.Mesh(new T.PlaneGeometry(0.8, 1.0), new T.MeshStandardMaterial());
    farGlass.name = 'far.glass';
    farGlass.position.set(0, 1.2, zPos);
    farGlass.userData.nxMirror = { normal: [0, 0, 1] };
    const farWall = new T.Mesh(new T.PlaneGeometry(2.0, 2.0), new T.MeshStandardMaterial({ side: T.FrontSide }));
    farWall.name = 'farBlocker';
    farWall.position.set(0, 1.2, zPos + 1.0);
    farWall.visible = false;
    farRoot.add(farGlass, farWall);
    const farProof = proveAudit(
      () => auditMirrors(farRoot, { camera: farShot, height: 1080 }),
      [{ name: `far mirror blocked (${label})`, code: 'BLOCKED', plant: () => { farWall.visible = true; return () => { farWall.visible = false; }; } }],
      { name: 'auditMirrors' },
    );
    ok(farProof.ok, `${label}: ${JSON.stringify(farProof.violations)}`);
  }

  // Non-positive height throws RangeError naming height (not width)
  refuses(() => auditMirrors(boxScene, { camera: shot, height: 0 }), /height/i);
}

console.log(`${points} points followed through ${CAMERAS.length} cameras, ${good.checked.rays} rays in the scene, table mirror ${(100 * table.free).toFixed(0)}% free and ${(100 * table.filled).toFixed(0)}% filled`);
console.log(`[test_mirror] PASS — ${checks} checks, ${found.size} kinds of planted fault found`);
