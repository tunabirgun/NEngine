/**
 * NEngine Gate Proof Scene (`createGateScene`)
 *
 * A 3-second closed-loop street corner that exercises every general gate in `SCENE_GATES`:
 * a paved and kerbed strip with a gully, a wall with a sign, a mirror and a two-hook rope,
 * a table with a banker's lamp and a glass, a focal target, and two talking people (one with
 * dressed hair and beard, both wearing footwear).
 *
 *   fault: null   every gate in `SCENE_GATES` applies and reports `clean`
 *   fault: <key>  plants one named defect from `GATE_FAULTS` (or a special control fault)
 */

import * as T from '../../src/core/three.js';
import {
  aimMirror,
  composeLighting,
  createAtelier,
  createDirector,
  createTheme,
  daylightMood,
  evalDaylight,
} from '../../src/core/index.js';
import {
  TALK_SHAPES,
  createFigure,
  createTalk,
  dressHair,
  planLife,
  poseStandingIdle,
  timeSyllables,
} from '../../src/characters/index.js';
import {
  createBankerLamp,
  createSeminarTable,
  createTumbler,
  placePropSafely,
} from '../../src/library/index.js';
import {
  createGully,
  createKerb,
  createPaving,
  createSheetAtlas,
  createSign,
} from '../../src/library/streetscape/index.js';
import {
  tagFocalTarget,
  tagLine,
  tagSurface,
  tagWall,
} from '../../src/validation/index.js';

export const GATE_SCENE_CAMERA = Object.freeze({
  target: [0, 1.05, -0.25],
  azimuth: 16,
  elevation: 15,
  halfHeight: 1.85,
  distance: 24,
  near: 0.5,
  far: 60,
  ccMatte: 0,
});

export const GATE_SCENE_SECONDS = 4;

/** Every single-gate planted fault: `{ fault, gate, code, note }`. */
export const GATE_FAULTS = Object.freeze([
  Object.freeze({ fault: 'motion', gate: 'motion', code: /_JUMP$/, note: 'pelvis and knee jump in one frame' }),
  Object.freeze({ fault: 'hands', gate: 'hands', code: 'GRIP_FLIP', note: 'grip turns over on one odd frame' }),
  Object.freeze({ fault: 'arms', gate: 'arms', code: 'ELBOW_LEVEL', note: 'elbow level for 20 frames across loop join (10 before + 10 after)' }),
  Object.freeze({ fault: 'talk', gate: 'talk', code: 'LISTENER_STILL', note: 'listener stands still as a statue' }),
  Object.freeze({ fault: 'life', gate: 'life', code: 'DEAD_SPELL', note: 'both people freeze for the dead time' }),
  Object.freeze({ fault: 'bodies_self', gate: 'bodies', code: 'BODY_THROUGH_SELF', note: 'forearm 25 mm inside own trunk on one frame' }),
  Object.freeze({ fault: 'bodies_thing', gate: 'bodies', code: 'BODY_THROUGH_THING', note: 'glass inside hand on one frame' }),
  Object.freeze({ fault: 'appearances', gate: 'appearances', code: 'DISAPPEARS_IN_VIEW', note: 'coat button vanishes for one frame' }),
  Object.freeze({ fault: 'crossings', gate: 'crossings', code: 'SIGHT_CROSSING', note: 'hand before the other hand, 60 cm apart, 0.4 s' }),
  Object.freeze({ fault: 'hair', gate: 'hair', code: 'THROUGH_CLOTHES', note: 'beard pushed down into collar' }),
  Object.freeze({ fault: 'footwear', gate: 'footwear', code: 'SOLE_IN_GROUND', note: 'shoe pushed 30 mm below the floor' }),
  Object.freeze({ fault: 'spatial', gate: 'spatial', code: /^(?:EDGE_PERCHED|OVERHANG_BREACH|COM_UNSTABLE|EDGE_OVERHANG|COM_OVERHANG|UNSUPPORTED_LEVITATION)$/, note: 'glass pushed over the table edge' }),
  Object.freeze({ fault: 'borders', gate: 'borders', code: 'WALL_PENETRATION', note: 'table pushed into the back wall' }),
  Object.freeze({ fault: 'plausibility', gate: 'plausibility', code: 'DIMENSION_IMPLAUSIBLE', note: 'table scaled to 3 m tall' }),
  Object.freeze({ fault: 'frame', gate: 'frame', code: /^(?:FOCAL_OCCLUDED|KEY_PROP_OCCLUDED)$/, note: 'board blocking the focal target' }),
  Object.freeze({ fault: 'collisions', gate: 'collisions', code: /^(?:PARENT_FURNITURE_CLIP|PROP_SOLID_COLLISION)$/, note: 'glass sunk into the table top' }),
  Object.freeze({ fault: 'solids', gate: 'solids', code: 'INVERTED_MANIFOLD', note: 'back wall turned inside out' }),
  Object.freeze({ fault: 'transforms', gate: 'transforms', code: 'NON_FINITE_MATRIX', note: 'one mesh placed at NaN' }),
  Object.freeze({ fault: 'connections', gate: 'connections', code: 'LINE_END_LOOSE', note: 'rope shifted 5 cm off its hooks' }),
  Object.freeze({ fault: 'paving', gate: 'paving', code: 'STRETCHED', note: 'paving stretched to widen stones and joints' }),
  Object.freeze({ fault: 'kerbs', gate: 'kerbs', code: 'KERB_GAP', note: 'one kerbstone removed' }),
  Object.freeze({ fault: 'gullies', gate: 'gullies', code: 'GRATE_LEVEL', note: 'gully grate lowered 20 mm below paving' }),
  Object.freeze({ fault: 'streetscape', gate: 'streetscape', code: 'NO_FIXING', note: 'sign without a fixing' }),
  Object.freeze({ fault: 'lighting', gate: 'lighting', code: 'SOURCE_FLUX_RANGE', note: 'lamp flux out of tungsten range' }),
  Object.freeze({ fault: 'signs', gate: 'signs', code: 'COVERED', note: 'single-sided board before the sign' }),
  Object.freeze({ fault: 'mirrors', gate: 'mirrors', code: 'BLOCKED', note: 'single-sided board before the mirror' }),
  Object.freeze({ fault: 'purity', gate: 'purity', code: 'SEEK_DIFFERS', note: 'update remembers the previous frame' }),
]);

/** Builds syllable timing for one spoken line (~1.05 s) inside the 4-second loop. */
function makeSpeech() {
  let t = 0.04;
  const words = [];
  const raw = [
    ['sa', 1, 0.13, 0.05],
    ['lemo', 0, 0.12, 0.05],
    ['lemo', 2, 0.18, 0.05],
    ['kora', 1, 0.14, 0.06],
    ['bavi', 2, 0.20, 0.07],
  ];
  const syllables = raw.map(([word, stress, long, gap]) => {
    if (words.at(-1) !== word) words.push(word);
    t += gap;
    const s = { word: words.length - 1, stress, start: t - 0.04, on: t, off: t + long };
    t += long;
    return s;
  });
  return { greet: { words, syllables, length: t } };
}

function invertMeshWinding(mesh) {
  const geo = mesh.geometry;
  if (geo.index) {
    const arr = geo.index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    geo.index.needsUpdate = true;
  } else {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 3) {
      const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
      pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
      pos.setXYZ(i + 2, x1, y1, z1);
    }
    pos.needsUpdate = true;
  }
  geo.computeVertexNormals();
}

function addCoveringBoard(K, root, name, targetWorld, size, camera) {
  // Single-sided plane placed 0.22 m towards the camera from `targetWorld`, facing the camera.
  const az = (camera.azimuth * Math.PI) / 180;
  const el = (camera.elevation * Math.PI) / 180;
  const toCam = new T.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
  const pos = targetWorld.clone().addScaledVector(toCam, 0.22);
  const mat = K.mat('#7A5C48', 0.9, 0);
  mat.side = T.FrontSide;
  const board = K.mesh(root, new T.PlaneGeometry(size[0], size[1]), mat, pos.x, pos.y, pos.z);
  board.name = name;
  board.lookAt(pos.clone().add(toCam));
  board.userData.nxOpen = 'sheet';
  return board;
}

export function createGateScene({ fault = null, width = 1280, height = 720, fps = 60, bake = false } = {}) {
  const faultSet = new Set(Array.isArray(fault) ? fault : fault ? [fault] : []);
  const hasFault = (k) => faultSet.has(k);
  const theme = createTheme('night_study', { id: 'gate_scene', outline: { color: '#E6E2DA', opacity: 0.22, widthPx1080: 1.5 } });
  const K = createAtelier(theme);
  const root = new T.Group();
  root.name = 'gate_scene';

  const day = evalDaylight({ sunElevation: 44, sunAzimuth: 58, cloud: 0.08, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'corner' }), {
    hemi: { intensity: 1.8 },
    key: { intensity: 3.8 },
    shadowSpan: 8,
  });
  const totalFrames = GATE_SCENE_SECONDS * fps;

  if (hasFault('empty')) {
    const emptyWorld = { name: 'gate_scene', root, lighting: () => light, update() {} };
    const director = createDirector({
      theme,
      width,
      height,
      fps,
      worlds: [emptyWorld],
      segments: [{ world: 'gate_scene', start: 0, end: 1, shots: [{ type: 'hold', start: 0, end: 1, from: GATE_SCENE_CAMERA, to: GATE_SCENE_CAMERA }] }],
      lighting: { softShadows: true },
    });
    return { director, root, figures: {}, totalFrames: 1, fps, loop: false };
  }

  // ── Floor & Back Wall ──────────────────────────────────────────────────────
  const floor = K.boxOn(root, K.mat('#CFC6B6', 0.95, 0), 0, -0.04, 0, 8, 0.04, 8);
  floor.name = 'Floor';
  // `boxOn` centers the 0.04 m slab at y = -0.02, so its top plane sits at local y = +0.02 (world y = 0).
  tagSurface(floor, {
    id: 'Floor',
    type: 'floor',
    topY: 0.02,
    rect: { minX: -4, maxX: 4, minZ: -4, maxZ: 4 },
  });

  const wall = K.box(root, K.mat('#DFD2BC', 0.94, 0), 0, 1.5, -1.9, 6.0, 3.0, 0.2);
  wall.name = 'BackWall';
  // `wall` is centered at (0, 1.5, -1.9) with depth 0.2, so its front face sits at local (0, -1.5, +0.1) (world z = -1.8).
  tagWall(wall, { id: 'BackWall', point: [0, -1.5, 0.1], normal: [0, 0, 1], hard: true, ignore: ['CornerSign'] });
  if (hasFault('solids')) invertMeshWinding(wall);

  // Small untagged dynamic stone (used for `transforms` NaN and `purity` stateful drift).
  const pebbleAnchor = K.dynamic(root, 'CornerPebble', -1.75, 0.02, 0.35);
  const pebble = K.box(pebbleAnchor, K.mat('#9E9588', 0.9, 0), 0, 0, 0, 0.06, 0.04, 0.06);
  pebble.name = 'CornerPebble.mesh';

  // ── Street Strip: Paving, Kerb, Gully ──────────────────────────────────────
  const streetGroup = K.anchor(root, 'street', 0, 0.001, 1.55);
  const halfW = 1.4;
  const halfL = 0.72;
  const heightFn = (px, pz) => 0.022 * (pz + halfL) + 0.02 * Math.abs(px - halfW);
  const gullySpec = { at: [halfW - 0.18, -halfL + 0.36], size: 0.30 };
  const paving = createPaving(K, streetGroup, {
    name: 'street.paving',
    rect: [-halfW, halfW, -halfL, halfL],
    height: heightFn,
    year: 1995,
    main: { stone: 'granite', lay: ['rows', { l: 0.2, w: 0.12, vary: 0.15 }], age: 40 },
    gutter: { side: 'maxX', age: 40 },
    gullies: [gullySpec],
    repairs: [
      {
        cause: 'gully',
        at: gullySpec.at,
        size: [0.56, 0.56],
        turn: 0,
        age: 12,
        stone: 'darkBasalt',
        lay: ['rows', { l: 0.1, w: 0.1, vary: 0.1 }],
      },
    ],
    seed: 11,
    open: ['minZ'],
  });
  const { heightAt } = paving.userData.api;
  const streetAtlas = createSheetAtlas(K, { width: 1024 });
  const kerb = createKerb(K, streetGroup, {
    name: 'street.kerb',
    from: [halfW + 0.075, -halfL],
    to: [halfW + 0.075, halfL],
    ground: (px, pz) => heightAt(halfW - 0.001, pz),
    year: 1995,
    stones: ['granite'],
    lengths: [0.6, 0.85],
    seed: 12,
    atlas: streetAtlas,
  });
  const gully = createGully(K, streetGroup, {
    name: 'street.gully',
    ...gullySpec,
    ground: heightAt,
    atlas: streetAtlas,
  });
  streetAtlas.finish(streetGroup);

  if (hasFault('paving')) paving.scale.x = 1.25;
  if (hasFault('kerbs')) {
    // Remove the first kerbstone shell/mesh so `auditKerbs` sees a missing drawn stone (`KERB_GAP`).
    const kerbMesh = kerb.children.find((c) => c.isMesh && /^street\.kerb\.0$/.test(c.name));
    if (kerbMesh) {
      kerb.remove(kerbMesh);
    } else {
      // If merged by atlas, strip stone 0 from `nxShells`.
      streetGroup.traverse((o) => {
        const shells = o.geometry?.userData?.nxShells;
        if (Array.isArray(shells)) {
          o.geometry.userData.nxShells = shells.filter((s) => s.name !== 'street.kerb.0');
        }
      });
    }
  }
  if (hasFault('gullies')) gully.userData.nxGully.top -= 0.02;

  // ── Wall Sign (`signs` + `streetscape`) ────────────────────────────────────
  const signAtlas = createSheetAtlas(K, { width: 1024 });
  const signPos = new T.Vector3(-1.15, 2.28, -1.8);
  const sign = createSign(K, root, {
    variant: 'brushed_tin',
    name: 'CornerSign',
    years: 10,
    atlas: signAtlas,
    x: signPos.x,
    y: signPos.y,
    z: signPos.z,
    w: 1.25,
    h: 0.34,
    lines: [{ text: 'BAKERY', hand: 'quick' }],
    seed: 15,
  });
  signAtlas.finish(root);

  if (hasFault('streetscape')) {
    sign.userData.nx.sign.mounts.length = 0;
  }
  if (hasFault('signs')) {
    addCoveringBoard(K, root, 'SignCover', signPos, [1.45, 0.55], GATE_SCENE_CAMERA);
  }

  // ── Rope with Two Fixings (`connections`) ──────────────────────────────────
  const ropeGroup = K.anchor(root, 'WallRope', 0, 0, 0);
  const hookMat = K.mat('#8A6A34', 0.45, 0.5);
  const hookA = K.box(ropeGroup, hookMat, -0.32, 2.25, -1.78, 0.04, 0.04, 0.06);
  hookA.name = 'WallRope.hookA';
  const hookB = K.box(ropeGroup, hookMat, 0.32, 2.25, -1.78, 0.04, 0.04, 0.06);
  hookB.name = 'WallRope.hookB';
  const ropeMesh = K.rod(ropeGroup, K.mat('#7D6548', 0.9, 0), [-0.32, 2.25, -1.765], [0.32, 2.25, -1.765], 0.008, 10);
  ropeMesh.name = 'WallRope.cord';
  tagLine(ropeGroup, {
    id: 'WallRope',
    line: ropeMesh,
    ends: [
      { fixing: hookA, support: wall },
      { fixing: hookB, support: wall },
    ],
  });
  if (hasFault('connections')) ropeMesh.position.y -= 0.05;

  // ── Table, Banker's Lamp (`lighting`, `frame`), Glass (`spatial`, `collisions`) ──
  const table = createSeminarTable(K, root, {
    name: 'CornerTable',
    width: 1.8,
    depth: 0.85,
    topY: 0.74,
    x: 0,
    z: -1.12,
  });
  if (hasFault('borders')) table.position.z = -1.62;
  if (hasFault('plausibility')) table.scale.y = 4.05;

  const lamp = createBankerLamp(K, root, { name: 'CornerLamp' });
  const glass = createTumbler(K, root, { name: 'CornerGlass' });
  if (hasFault('bodies_thing')) glass.userData.nxDynamic = true;
  root.updateMatrixWorld(true);
  placePropSafely(lamp, table, { x: -0.45, z: -0.05 });
  placePropSafely(glass, table, { x: 0.45, z: 0.10 });

  const glassHome = glass.position.clone();

  if (hasFault('lighting')) lamp.userData.emitters[0].lumens = 50000;
  if (hasFault('spatial')) {
    // Push glass over the right table edge (`x = 0.90` is edge; glass radius ~0.04 m -> hangs 3 cm past edge).
    glass.position.x = 0.92;
  }
  if (hasFault('collisions')) {
    // Sink glass 35 mm into the table slab.
    glass.position.y -= 0.035;
  }

  // Focal target sitting cleanly above the table centre (`frame` gate).
  const focalAnchor = K.anchor(root, 'CornerFocal', 0, 1.05, -1.12);
  tagFocalTarget(focalAnchor, { id: 'CornerFocal', radius: 0.12 });
  if (hasFault('frame')) {
    addCoveringBoard(K, root, 'FocalBlocker', new T.Vector3(0, 1.05, -1.12), [0.55, 0.55], GATE_SCENE_CAMERA);
  }

  // ── Two People (`Ada` and `Ben`) ───────────────────────────────────────────
  const cloth = (color) => K.mat(color, 0.9, 0);
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const ada = createFigure(K, root, {
    ...dress,
    name: 'Ada',
    coat: 'jacket',
    coatMat: cloth('#8E6A4C'),
    shirtMat: cloth('#EAE3D5'),
    trouserMat: cloth('#535862'),
    hair: 'bald',
    height: 1.76,
    footwear: { kind: 'derby', color: '#4A2E1B' },
  });
  dressHair(K, ada, { model: 'crop', color: '#3B2C22', face: 'shortBeard', seed: 12 });

  const ben = createFigure(K, root, {
    ...dress,
    name: 'Ben',
    coat: 'shirt',
    shirtMat: cloth('#6A8496'),
    trouserMat: cloth('#4E4A45'),
    hair: 'short',
    hairColor: '#4A3A2E',
    height: 1.72,
    footwear: { kind: 'derby', color: '#2B2322' },
  });
  const figures = { Ada: ada, Ben: ben };

  // Compute camera direction unit vector (world direction toward camera) for the `crossings` fault.
  const camAz = (GATE_SCENE_CAMERA.azimuth * Math.PI) / 180;
  const camEl = (GATE_SCENE_CAMERA.elevation * Math.PI) / 180;
  const camBack = new T.Vector3(
    Math.sin(camAz) * Math.cos(camEl),
    Math.sin(camEl),
    Math.cos(camAz) * Math.cos(camEl),
  ).normalize();

  const benBasePos =
    hasFault('crossings')
      ? { x: -0.62 - 0.56 * camBack.x + 0.42, y: 0, z: -0.05 - 0.56 * camBack.z, yaw: -0.25 }
      : { x: 0.62, y: 0, z: -0.05, yaw: -0.65 };

  const bases = {
    Ada: ada.restPose({ x: -0.62, y: 0, z: -0.05, yaw: 0.65 }),
    Ben: ben.restPose(benBasePos),
  };

  // Hold resting arms slightly clear of continuous coat sleeves and thighs so clean poses stay out of own cloth.
  for (const base of Object.values(bases)) {
    const yaw = base.root.yaw;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1; // 0 = right (-X), 1 = left (+X)
      const out = 0.168;
      const fwd = 0.064;
      base.hands[i].pos[0] += side * out * c + fwd * s;
      base.hands[i].pos[2] += side * out * -s + fwd * c;
      base.hands[i].pos[1] += 0.042;
      base.hands[i].swivel = -0.05;
    }
  }

  // Locate Ada's first coat button (for `appearances`) and beard mesh (for `hair`).
  let adaButton = null;
  let adaBeard = null;
  ada.root.traverse((o) => {
    if (!adaButton && o.isMesh && o.name === 'Ada.button') adaButton = o;
    if (!adaBeard && o.isMesh && o.name === 'Ada.hair.beard') adaBeard = o;
  });
  if (hasFault('hair') && adaBeard) {
    // Shift beard down into the jacket collar so `auditHair` catches `THROUGH_CLOTHES`.
    adaBeard.position.y -= 0.14;
    adaBeard.position.z -= 0.02;
  }

  // Apply base poses once to read exact head world positions for mirror aiming and gaze targets.
  ada.applyPose(bases.Ada);
  ben.applyPose(bases.Ben);
  root.updateMatrixWorld(true);
  const adaFaceVec = new T.Vector3();
  const benFaceVec = new T.Vector3();
  ada.head.getWorldPosition(adaFaceVec);
  ben.head.getWorldPosition(benFaceVec);
  const adaFace = [adaFaceVec.x, adaFaceVec.y, adaFaceVec.z];

  // ── Wall Mirror (`mirrors`) aimed at Ada's face ────────────────────────────
  const mirrorAt = [1.28, 1.66, -1.75];
  const mirrorW = 0.48;
  const mirrorH = 0.58;
  const { yaw: mYaw, pitch: mPitch } = aimMirror({ at: mirrorAt, target: adaFace, camera: GATE_SCENE_CAMERA });
  const mirrorLeaf = K.dynamic(root, 'CornerMirror', ...mirrorAt);
  mirrorLeaf.rotation.order = 'YXZ';
  mirrorLeaf.rotation.set(mPitch, mYaw, 0);
  const gilt = K.mat('#8A6A34', 0.42, 0.55);
  for (const s of [-1, 1]) {
    K.box(mirrorLeaf, gilt, 0, (s * (mirrorH + 0.028)) / 2, 0, mirrorW + 0.056, 0.028, 0.026).name = 'CornerMirror.frame';
    K.box(mirrorLeaf, gilt, (s * (mirrorW + 0.028)) / 2, 0, 0, 0.028, mirrorH, 0.026).name = 'CornerMirror.frame';
  }
  K.box(mirrorLeaf, K.mat('#4A3524', 0.8, 0), 0, 0, -0.012, mirrorW, mirrorH, 0.008).name = 'CornerMirror.back';
  const mirrorGlass = K.mesh(mirrorLeaf, new T.PlaneGeometry(mirrorW, mirrorH), K.mat('#8C9AA0', 0.2, 0.6));
  mirrorGlass.name = 'CornerMirror.glass';
  Object.assign(mirrorGlass.userData, {
    nxOpen: 'sheet',
    nxNoBake: true,
    nxMirror: { normal: [0, 0, 1], age: 0.3, beyond: ['#6E655A', '#8FA3AE'] },
  });
  if (hasFault('mirrors')) {
    addCoveringBoard(K, root, 'MirrorCover', new T.Vector3(...mirrorAt), [0.65, 0.75], GATE_SCENE_CAMERA);
  }

  // ── Talk & Life Plans (4-second closed loop) ───────────────────────────────
  const speech = makeSpeech();
  const lines = { greet: { speaker: 'Ada', start: 0.95, end: 0.95 + speech.greet.length + 0.05 } };
  const words = timeSyllables(lines, speech);
  const { at, end } = words;
  const talkLines = [
    {
      line: 'greet',
      to: ['Ben'],
      body: [{ from: at('greet', 'lemo') - 0.38, until: end('greet', 'bavi') + 0.25, lean: 4, twist: 2 }],
      hands: {
        0: [
          { start: at('greet', 'sa') - 0.36, take: 0.50, to: [0.17, -0.32, 0.30], shape: 'loose', palm: 64, speed: 'soft' },
          { hit: at('greet', 'lemo'), take: 0.48, word: 'lemo', to: [0.20, -0.18, 0.36], shape: 'open', palm: 88, speed: 'soft' },
          { hit: at('greet', 'bavi'), take: 0.52, word: 'bavi', to: [0.26, -0.22, 0.31], shape: 'open', palm: 108, speed: 'soft' },
          { to: 'home', start: end('greet', 'bavi') + 0.14, take: 0.85 },
        ],
      },
    },
  ];
  const talkListeners = [
    {
      line: 'greet',
      who: 'Ben',
      look: [{ at: 'Ada', from: at('greet', 'sa') + 0.15, until: end('greet', 'bavi') + 0.55, take: 0.55 }],
      nods: [[end('greet', 'bavi') + 0.22, 13]],
      body: [{ from: at('greet', 'lemo'), until: end('greet', 'bavi') + 0.30, take: 0.65, back: 0.75, lean: 3.2, tilt: 1.4 }],
    },
  ];
  const life = planLife({
    loop: GATE_SCENE_SECONDS,
    words,
    lines: talkLines,
    people: {
      Ada: { seed: 11, rest: [0.2, 0.6], does: ['lay_hand_anew', 'breathe_out'] },
      Ben: { seed: 29, rest: [0.2, 0.6], does: ['lay_hand_anew', 'breathe_out'] },
    },
  });
  const faceOf = {
    Ada: adaFace,
    Ben: [benFaceVec.x, benFaceVec.y, benFaceVec.z],
  };
  const talk = createTalk({
    words,
    loop: GATE_SCENE_SECONDS,
    view: { pixelsPerMetre: height / (2 * GATE_SCENE_CAMERA.halfHeight), height },
    placeOf: (who) => faceOf[who],
    people: { Ada: { size: 1, seed: 7 }, Ben: { size: 1, seed: 19 } },
    score: { lines: talkLines, listeners: talkListeners, actions: life.actions },
  });

  if (hasFault('baked')) {
    ada.root.traverse((o) => {
      if (o.isMesh) o.userData.nxBaked = true;
    });
  }
  if (hasFault('transforms')) {
    pebbleAnchor.position.x = NaN;
  }

  K.applyShadowDefaults(root);

  // Stateful counter for the `purity` fault only.
  let prevFrameSeen = 0;

  function poseAt(frame) {
    const f = ((Math.round(frame) % totalFrames) + totalFrames) % totalFrames;
    const t = f / fps;

    // Reset transient per-frame mutations before evaluating this frame.
    if (adaButton) adaButton.visible = true;
    if (hasFault('bodies_thing')) glass.position.copy(glassHome);

    if (hasFault('purity')) {
      pebbleAnchor.position.z = 0.35 + prevFrameSeen * 0.001;
      prevFrameSeen = f;
    }

    const adaPose =
      hasFault('life')
        ? structuredClone(bases.Ada)
        : talk.layer(poseStandingIdle(ada, bases.Ada, t, { loopPeriod: GATE_SCENE_SECONDS, seed: 'Ada', amp: 0.8 }), ada, 'Ada', t);

    const benPose =
      hasFault('life') || hasFault('talk')
        ? structuredClone(bases.Ben)
        : talk.layer(poseStandingIdle(ben, bases.Ben, t, { loopPeriod: GATE_SCENE_SECONDS, seed: 'Ben', amp: 0.8 }), ben, 'Ben', t);

    // ── Planted Motion / Hand / Arm / Body / Crossing / NaN Faults ───────────
    if (hasFault('motion') && f === 60) {
      adaPose.root.y += 0.24;
      adaPose.hips.dy = (adaPose.hips.dy || 0) + 0.12;
    }

    if (hasFault('hands')) {
      // Hold open on frames 58..64 except frame 61 (odd frame) flipped to a tight fist -> `GRIP_FLIP`.
      if (f >= 58 && f <= 64) {
        adaPose.hands[0].shape = f === 61 ? TALK_SHAPES.fist : TALK_SHAPES.open;
      }
    }

    if (hasFault('arms')) {
      // ~20 frames of pure ELBOW_LEVEL on Ada's resting left arm split across the loop join (~10 before + ~10 after),
      // with a C2 quintic entry/exit over 48 frames so abduction, flexion, and motion all stay clean.
      const hold = 4;
      const ramp = 48;
      const dist = f >= totalFrames - hold || f < hold
        ? 0
        : f >= totalFrames - hold - ramp
          ? (totalFrames - hold - f) / ramp
          : f < hold + ramp
            ? (f - (hold - 1)) / ramp
            : 1;
      if (dist < 1) {
        const u = 1 - dist * dist * dist * (10 + dist * (6 * dist - 15));
        const yaw = bases.Ada.root.yaw;
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const sideOut = 0.22; // left (+X)
        const fwd = 0.56;
        const tx = bases.Ada.root.x + sideOut * c + fwd * s;
        const ty = 1.54;
        const tz = bases.Ada.root.z + sideOut * -s + fwd * c;
        const orig = adaPose.hands[1].pos;
        adaPose.hands[1].pos = [
          orig[0] + (tx - orig[0]) * u,
          orig[1] + (ty - orig[1]) * u,
          orig[2] + (tz - orig[2]) * u,
        ];
        adaPose.hands[1].swivel = (adaPose.hands[1].swivel ?? 0) * (1 - u);
        adaPose.spine.pitch = (adaPose.spine.pitch ?? 0) * (1 - u) - 0.45 * u;
      }
    }

    if (hasFault('bodies_self') && f === 60) {
      // Drive Ada's right wrist and forearm deep into her own trunk on frame 60 only.
      const sx = Math.sin(bases.Ada.root.yaw);
      const cz = Math.cos(bases.Ada.root.yaw);
      // Local chest centre in world coordinates: ~0.0 m X, 1.24 m Y, 0.02 m Z.
      adaPose.hands[0].pos = [bases.Ada.root.x + 0.02 * sx, 1.22, bases.Ada.root.z + 0.02 * cz];
      adaPose.hands[0].elbow = -0.25;
    }

    if (hasFault('nan_pose') && f >= 60 && f < 80) {
      adaPose.hands[0].pos = [NaN, NaN, NaN];
    }

    if (hasFault('crossings') && f >= 60 && f <= 86) {
      // Hold Ben's left hand at a reachable spot and Ada's right hand 0.60 m in front of it along the camera ray.
      const benTarget = new T.Vector3(benBasePos.x - 0.16, 1.12, benBasePos.z + 0.20);
      const adaTarget = benTarget.clone().addScaledVector(camBack, 0.60);
      const ramp = f < 62 ? (f - 59) / 3 : f > 84 ? (87 - f) / 3 : 1;
      const bOrig = benPose.hands[1].pos ?? [benBasePos.x - 0.2, 0.96, benBasePos.z + 0.12];
      const aOrig = adaPose.hands[0].pos ?? [bases.Ada.root.x + 0.2, 0.96, bases.Ada.root.z + 0.12];
      benPose.hands[1].pos = [
        bOrig[0] + (benTarget.x - bOrig[0]) * ramp,
        bOrig[1] + (benTarget.y - bOrig[1]) * ramp,
        bOrig[2] + (benTarget.z - bOrig[2]) * ramp,
      ];
      adaPose.hands[0].pos = [
        aOrig[0] + (adaTarget.x - aOrig[0]) * ramp,
        aOrig[1] + (adaTarget.y - aOrig[1]) * ramp,
        aOrig[2] + (adaTarget.z - aOrig[2]) * ramp,
      ];
    }

    ada.applyPose(adaPose);
    ben.applyPose(benPose);

    if (hasFault('footwear')) {
      ada.root.position.y -= 0.03;
    }

    if (hasFault('appearances') && f === 60 && adaButton) {
      adaButton.visible = false;
    }

    if (hasFault('bodies_thing') && f === 60) {
      // Move the unheld glass right onto Ada's right palm on frame 60 only (converted into glass.parent local space).
      root.updateMatrixWorld(true);
      const palmWorld = new T.Vector3();
      ada.hands[0].root.getWorldPosition(palmWorld);
      palmWorld.y -= 0.04;
      if (glass.parent) glass.parent.worldToLocal(palmWorld);
      glass.position.copy(palmWorld);
    }

    if (hasFault('one_away')) {
      ben.root.visible = false;
    } else if (hasFault('both_off')) {
      ada.root.visible = false;
      ben.root.visible = false;
    } else if (hasFault('stage_off')) {
      root.visible = false;
    }
  }

  const world = {
    name: 'gate_scene',
    root,
    mirrors: [mirrorGlass],
    lighting: () => light,
    update: ({ frame }) => poseAt(frame),
  };

  const director = createDirector({
    theme,
    width,
    height,
    fps,
    bake,
    worlds: [world],
    segments: [
      {
        world: 'gate_scene',
        start: 0,
        end: totalFrames,
        shots: [{ type: 'hold', start: 0, end: totalFrames, from: GATE_SCENE_CAMERA, to: GATE_SCENE_CAMERA }],
      },
    ],
    lighting: { softShadows: true },
  });

  // Evaluate frame 0 once so static consumers see the initial posed scene.
  director.evaluate(0);

  return {
    director,
    root,
    figures,
    bases,
    talk,
    life,
    totalFrames,
    fps,
    loop: true,
  };
}

export const createScene = createGateScene;
export default createGateScene;
