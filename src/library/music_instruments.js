/**
 * NEngine Musical Instruments Catalog (10 Grounded & Ergonomic Held Pieces)
 *
 * Exports `MUSIC_INSTRUMENT_CATALOG` (distinct from scientific `INSTRUMENT_CATALOG`)
 * plus all 10 primary factories and convenience aliases (`createTrumpet`,
 * `createSaxophone`, `createViolin`, `createCello`).
 *
 * Invariants:
 * - Every solid is a closed outward 2-manifold (`auditManifolds`: 0 open, 0 inverted);
 *   thin sheet music, cymbals, drumheads, and bow hair are closed solids >= 0.0015 m thick.
 * - Grounded instruments rest strictly on local y = 0 (`|minY| < 1e-6`).
 * - Held instruments (`opts.held: true`) pivot cleanly around their ergonomic origin
 *   with `nxDynamic = true` and `nxNoBake = true` across the root and descendant meshes.
 * - All options are validated up front; invalid values throw `RangeError` BEFORE
 *   creating or attaching any objects to `parent`.
 * - User-facing edge of seated furniture/instruments (piano, drum kit) is local +Z.
 */

import { THREE } from '../core/three.js';
import { clamp } from '../core/math.js';
import { tagProp, tagFurniture, tagSurface } from '../validation/spatial_tags.js';
import { uid, seat, solidBox, solidSpan, expose, gripAnchor } from './common.js';

const PI = Math.PI;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// ── Up-front validation helpers (always run BEFORE attaching to parent) ─────

function assertFiniteRange(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be finite in [${min}, ${max}] (got ${value})`);
  }
}

function assertPlacementOpts(opts, label) {
  if (opts == null) return;
  if (typeof opts !== 'object') {
    throw new RangeError(`${label}: options must be an object`);
  }
  for (const key of ['x', 'y', 'z', 'yaw']) {
    if (opts[key] !== undefined && (typeof opts[key] !== 'number' || !Number.isFinite(opts[key]))) {
      throw new RangeError(`${label}: ${key} must be finite (got ${opts[key]})`);
    }
  }
}

function assertEnum(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw new RangeError(`${label} must be one of [${allowed.join(', ')}] (got ${value})`);
  }
}

function markNoBake(root) {
  root.userData.nxNoBake = true;
  root.userData.nxDynamic = true;
  root.traverse((o) => {
    o.userData.nxNoBake = true;
  });
  return root;
}

function groundGroupToFloor(group) {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group, true);
  const originY = Number.isFinite(box.min.y) ? -box.min.y : 0;
  if (Math.abs(originY) > 1e-12) {
    for (const child of group.children) {
      child.position.y += originY;
    }
  }
  return originY;
}

/**
 * Builds a closed-manifold lathe cymbal (thickness >= 0.0024 m) centered at (x, y, z)
 * where `y` is the nominal bow strike plane.
 */
function buildClosedCymbal(K, parent, material, radius, bellR, bellH, thickness = 0.0026) {
  const t = Math.max(0.002, thickness);
  const rMid = radius * 0.58;
  const bowDrop = radius * 0.065;
  const edgeDrop = radius * 0.095;
  const profile = [
    [0, bellH],
    [bellR * 0.72, bellH - 0.003],
    [bellR, 0.005],
    [rMid, -bowDrop],
    [radius, -edgeDrop],
    [radius, -edgeDrop - t],
    [rMid, -bowDrop - t],
    [bellR, 0.005 - t],
    [bellR * 0.72, bellH - 0.003 - t],
    [0, bellH - t],
  ];
  return K.lathe(parent, material, profile, 0, 0, 0, 32);
}

// ── 1. Upright Piano (88-Key Authentic Geometry + 3 Brass Pedals) ───────────

const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

/**
 * Acoustic upright piano with authentic 88-key layout (52 white keys at 23.5 mm pitch,
 * 36 raised black keys shorter by 50 mm, balance-rail pivot 230 mm behind front, 10 mm dip),
 * 3 animated brass pedals (55 mm spacing, 11 mm travel), music desk with closed sheet music,
 * and `underApronY = 0.70` so `pairChairToDesk(pianoBench, uprightPiano)` clears `>= 0.22 m`.
 */
export function createUprightPiano(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createUprightPiano');
  const {
    width = 1.46,
    height = 1.24,
    depth = 0.60,
    keybedY = 0.73,
    backEdge = 'wall_backed',
  } = opts;
  assertFiniteRange(width, 1.32, 1.85, 'createUprightPiano.width');
  assertFiniteRange(height, 1.05, 1.55, 'createUprightPiano.height');
  assertFiniteRange(depth, 0.52, 0.80, 'createUprightPiano.depth');
  assertFiniteRange(keybedY, 0.68, 0.80, 'createUprightPiano.keybedY');

  const name = uid('UprightPiano', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const caseMat = materials.case ?? m.walnut;
  const trimMat = materials.trim ?? m.coal;
  const ivoryMat = materials.whiteKey ?? m.porcelain;
  const ebonyMat = materials.blackKey ?? m.recess;
  const brassMat = materials.brass ?? m.brass;
  const feltMat = materials.felt ?? m.bookOxblood;
  const paperMat = materials.sheet ?? m.ruledPaper;

  const g = seat(K.anchor(parent, name), opts);

  const halfW = width / 2;
  const halfD = depth / 2;
  const upperD = 0.34;
  const upperBackZ = -halfD;
  const upperFrontZ = upperBackZ + upperD; // 0.04 for depth = 0.60
  const keybedSlab = 0.015;
  const whiteKeyH = 0.015;
  const underApronY = keybedY - whiteKeyH - keybedSlab; // 0.73 - 0.03 = 0.70 exact!

  // Main upper & lower acoustic cabinet (recessed behind knees so under-keybed kneehole is open).
  const lowerBackD = 0.25;
  K.boxOn(g, caseMat, 0, 0, upperBackZ + lowerBackD / 2, width - 0.04, underApronY, lowerBackD).name = `${name}.lowerCabinet`;
  K.boxOn(g, caseMat, 0, keybedY, upperBackZ + upperD / 2, width - 0.02, height - keybedY - 0.032, upperD).name = `${name}.upperCabinet`;
  K.roundedSlab(g, caseMat, 0, height - 0.032, upperBackZ + upperD / 2 + 0.008, width + 0.02, 0.032, upperD + 0.024, 0.014).name = `${name}.topLid`;

  // Decorative recessed upper front panel framing
  K.boxOn(g, trimMat, 0, keybedY + 0.08, upperFrontZ + 0.004, width - 0.14, height - keybedY - 0.16, 0.008).name = `${name}.frontPanel`;

  // Keybed shelf (thin 15 mm structural shelf from y = underApronY to y = keybedY - whiteKeyH).
  const keybedFrontZ = halfD;
  const keybedD = keybedFrontZ - upperBackZ;
  K.roundedSlab(g, caseMat, 0, underApronY, upperBackZ + keybedD / 2, width, keybedSlab, keybedD, 0.01).name = `${name}.keybed`;

  // Left & right structural side cheeks and front console legs grounded strictly at y = 0.
  const cheekW = 0.052;
  const legW = 0.048;
  const legD = 0.056;
  const legZ = keybedFrontZ - 0.065;
  for (const sx of [-1, 1]) {
    // Toe-block skid grounded at y = 0 connecting lower cabinet to front leg
    K.boxOn(g, caseMat, sx * (halfW - cheekW / 2), 0, 0, cheekW, 0.055, depth - 0.04).name = `${name}.toeSkid`;
    // Console leg supporting front of keybed
    K.boxOn(g, caseMat, sx * (halfW - cheekW / 2), 0.055, legZ, legW, underApronY - 0.055, legD).name = `${name}.frontLeg`;
    // End cheek blocks flanking the 88-key bed
    const cheekBlockW = Math.max(0.04, (width - 1.224) / 2);
    K.boxOn(
      g,
      caseMat,
      sx * (halfW - cheekBlockW / 2),
      underApronY + keybedSlab,
      upperFrontZ + (keybedFrontZ - upperFrontZ) / 2,
      cheekBlockW,
      0.044,
      keybedFrontZ - upperFrontZ,
    ).name = `${name}.cheekBlock`;
  }

  // Red baize felt rail behind the keys
  const whiteKeyLen = 0.150;
  const whiteFrontZ = keybedFrontZ - 0.020; // 0.280
  const keyRearZ = whiteFrontZ - whiteKeyLen; // 0.130
  K.boxOn(g, feltMat, 0, keybedY - 0.002, keyRearZ - 0.008, 1.226, 0.008, 0.014).name = `${name}.keyFelt`;

  // Music desk + closed-manifold sheet music pages (>= 0.002 m thick)
  const musicDesk = K.anchor(g, `${name}.musicDesk`, 0, keybedY + 0.16, upperFrontZ + 0.022);
  K.boxOn(musicDesk, caseMat, 0, 0, 0.012, 0.72, 0.014, 0.044).name = `${name}.musicLedge`;
  const deskBack = K.anchor(musicDesk, `${name}.musicBack`, 0, 0.014, -0.002);
  deskBack.rotation.x = -0.22;
  K.boxOn(deskBack, caseMat, 0, 0, 0, 0.70, 0.23, 0.012).name = `${name}.musicRack`;

  const sheetMusic = K.anchor(deskBack, `${name}.sheetMusic`, 0, 0.006, 0.012);
  K.boxOn(sheetMusic, m.bookSlate, 0, 0, -0.003, 0.45, 0.295, 0.004).name = `${name}.sheetFolio`;
  for (const sx of [-1, 1]) {
    K.boxOn(sheetMusic, paperMat, sx * 0.11, 0.004, 0.001, 0.212, 0.285, 0.003).name = `${name}.sheetPage`;
  }

  // ── 88-Key Authentic Keyboard ─────────────────────────────────────────────
  // 52 white keys at 23.5 mm pitch spanning 1.222 m; 36 black keys raised 12 mm and shorter 50 mm.
  // Balance rail pivot sits 230 mm behind white key front; full press dips front by 10 mm.
  const whitePitch = 0.0235;
  const whiteWidth = 0.0222;
  const blackWidth = 0.0126;
  const blackRise = 0.012;
  const blackShorter = 0.050;
  const blackLen = whiteKeyLen - blackShorter; // 0.100 m
  const blackH = whiteKeyH + blackRise; // 0.027 m
  const balanceRailOffset = 0.230;
  const keyDip = 0.010;
  const pivotZ = whiteFrontZ - balanceRailOffset; // 0.050 m
  const pivotY = keybedY - whiteKeyH * 0.5;
  const maxDipAngle = Math.atan2(keyDip, balanceRailOffset);

  const keyboard = K.anchor(g, `${name}.keyboard`, 0, 0, 0);
  const keyRecords = [];
  let whiteIdx = 0;

  for (let idx = 0; idx < 88; idx++) {
    const pc = (idx + 9) % 12; // idx 0 = A0 (pc 9), idx 3 = C1 (pc 0), idx 87 = C8 (pc 0)
    const isBlack = BLACK_PITCH_CLASSES.has(pc);

    let keyX;
    let meshCenterY;
    let meshCenterZ;
    let meshW;
    let meshH;
    let meshD;

    if (!isBlack) {
      keyX = (whiteIdx - 25.5) * whitePitch;
      meshW = whiteWidth;
      meshH = whiteKeyH;
      meshD = whiteKeyLen;
      meshCenterY = keybedY - whiteKeyH / 2;
      meshCenterZ = keyRearZ + whiteKeyLen / 2;
      whiteIdx++;
    } else {
      keyX = (whiteIdx - 26) * whitePitch;
      meshW = blackWidth;
      meshH = blackH;
      meshD = blackLen;
      meshCenterY = keybedY + blackRise - blackH / 2;
      meshCenterZ = keyRearZ + blackLen / 2;
    }

    const pivot = K.dynamic(keyboard, `${name}.keyPivot.${idx}`, keyX, pivotY, pivotZ);
    const relY = meshCenterY - pivotY;
    const relZ = meshCenterZ - pivotZ;
    const keyMesh = K.box(pivot, isBlack ? ebonyMat : ivoryMat, 0, relY, relZ, meshW, meshH, meshD);
    keyMesh.name = `${name}.key.${idx}`;
    keyMesh.userData.nxNoBake = true;

    keyRecords.push({
      idx,
      isBlack,
      x: keyX,
      pivot,
      mesh: keyMesh,
      // Exact top center of key mesh in pivot-local space:
      topLocalY: relY + meshH / 2,
      topLocalZ: relZ,
      depth: 0,
    });
  }

  // ── 3 Brass Pedals (55 mm spacing, 11 mm travel) ──────────────────────────
  const pedalSpacing = 0.055;
  const pedalTravel = 0.011;
  const pedalPivotZ = upperBackZ + lowerBackD - 0.02; // -0.07
  const pedalPivotY = 0.074;
  const pedalTipRelZ = 0.145; // tip at z = +0.075 (in front of lower cabinet for heel-rocker foot)
  const pedalRestTopY = 0.068;
  const pedalMaxAngle = Math.atan2(pedalTravel, pedalTipRelZ);
  const pedalRecords = [];
  const pedalAnchors = [];
  const pedalNames = ['soft', 'sostenuto', 'sustain'];

  for (let i = 0; i < 3; i++) {
    const px = (i - 1) * pedalSpacing;
    const pPivot = K.dynamic(g, `${name}.pedalPivot.${pedalNames[i]}`, px, pedalPivotY, pedalPivotZ);
    // Brass stem + rounded foot pad
    K.box(pPivot, brassMat, 0, -0.012, pedalTipRelZ * 0.45, 0.014, 0.012, pedalTipRelZ * 0.9).name = `${name}.pedalArm.${i}`;
    K.roundedBox(pPivot, brassMat, 0, pedalRestTopY - pedalPivotY - 0.008, pedalTipRelZ, 0.024, 0.016, 0.052, {
      radius: 0.004,
      segments: 2,
    }).name = `${name}.pedalPad.${i}`;
    const anchor = K.anchor(pPivot, `${name}.pedalAnchor.${pedalNames[i]}`, 0, pedalRestTopY - pedalPivotY, pedalTipRelZ);
    pedalAnchors.push(anchor);
    pedalRecords.push({ pivot: pPivot, anchor, u: 0 });
  }

  // Pure mechanical API
  function pressKey(idx, depth = 1) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 88) {
      throw new RangeError(`pressKey: key index must be an integer in [0, 87] (got ${idx})`);
    }
    if (typeof depth !== 'number' || !Number.isFinite(depth)) {
      throw new RangeError(`pressKey: depth must be finite (got ${depth})`);
    }
    const d = clamp(depth, 0, 1);
    const rec = keyRecords[idx];
    rec.depth = d;
    rec.pivot.rotation.x = maxDipAngle * d;
    return rec.pivot.rotation.x;
  }

  function resetKeys() {
    for (let i = 0; i < keyRecords.length; i++) {
      keyRecords[i].depth = 0;
      keyRecords[i].pivot.rotation.x = 0;
    }
  }

  function restKeyPoint(idx, out = new THREE.Vector3()) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 88) {
      throw new RangeError(`restKeyPoint: key index must be an integer in [0, 87] (got ${idx})`);
    }
    const rec = keyRecords[idx];
    return out.set(rec.x, pivotY + rec.topLocalY, pivotZ + rec.topLocalZ);
  }

  /** Playing point of a key as it stands now, or where it would be at a given `depth` in [0, 1]. */
  function keyPoint(idx, out = new THREE.Vector3(), depth = null) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 88) {
      throw new RangeError(`keyPoint: key index must be an integer in [0, 87] (got ${idx})`);
    }
    const rec = keyRecords[idx];
    const a = depth == null ? rec.pivot.rotation.x : maxDipAngle * clamp(depth, 0, 1);
    const cs = Math.cos(a);
    const sn = Math.sin(a);
    const ly = rec.topLocalY;
    const lz = rec.topLocalZ;
    // Exact rotation about X-axis around (rec.x, pivotY, pivotZ)
    const ry = ly * cs - lz * sn;
    const rz = ly * sn + lz * cs;
    return out.set(rec.x, pivotY + ry, pivotZ + rz);
  }

  function setPedal(idx, u) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 3) {
      throw new RangeError(`setPedal: pedal index must be an integer in [0, 2] (got ${idx})`);
    }
    if (typeof u !== 'number' || !Number.isFinite(u)) {
      throw new RangeError(`setPedal: u must be finite (got ${u})`);
    }
    const c = clamp(u, 0, 1);
    const rec = pedalRecords[idx];
    rec.u = c;
    rec.pivot.rotation.x = pedalMaxAngle * c;
    return rec.pivot.rotation.x;
  }

  const solids = [
    solidSpan('lowerCabinet', -halfW, halfW, 0, underApronY, upperBackZ, upperBackZ + lowerBackD),
    solidSpan('upperCabinet', -halfW, halfW, keybedY, height, upperBackZ, upperFrontZ),
    solidSpan('keybed', -halfW, halfW, underApronY, keybedY + 0.044, upperBackZ, keybedFrontZ),
    solidSpan('legLeft', -halfW, -halfW + cheekW, 0, underApronY, upperBackZ, keybedFrontZ),
    solidSpan('legRight', halfW - cheekW, halfW, 0, underApronY, upperBackZ, keybedFrontZ),
  ];

  const surface = tagSurface(g, {
    id: `${name}.keybed`,
    type: 'desk',
    topY: keybedY,
    underApronY,
    rect: { minX: -halfW, maxX: halfW, minZ: upperBackZ, maxZ: keybedFrontZ },
    edges: { maxZ: 'user_edge', minZ: backEdge, minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'piano', solids, wallBacked: opts.wallBacked });

  const seatSpot = K.anchor(g, `${name}.seatSpot`, 0, 0, keybedFrontZ + 0.36);

  return expose(
    g,
    { pressKey, resetKeys, keyPoint, restKeyPoint, setPedal },
    {
      keyboard,
      musicDesk,
      sheetMusic,
      pedals: pedalAnchors,
      softPedal: pedalAnchors[0],
      sostenutoPedal: pedalAnchors[1],
      sustainPedal: pedalAnchors[2],
      seatSpot,
    },
    {
      width,
      height,
      depth,
      keybedY,
      topY: keybedY,
      underApronY,
      keyCount: 88,
      whiteKeyCount: 52,
      blackKeyCount: 36,
      whiteKeyPitch: whitePitch,
      keyDip,
      balanceRailOffset,
      pedalSpacing,
      pedalTravel,
      pedalRestLocal: [
        [-pedalSpacing, pedalRestTopY, pedalPivotZ + pedalTipRelZ],
        [0, pedalRestTopY, pedalPivotZ + pedalTipRelZ],
        [pedalSpacing, pedalRestTopY, pedalPivotZ + pedalTipRelZ],
      ],
      surfaceId: surface.id,
    },
  );
}

// ── 2. Piano Bench ──────────────────────────────────────────────────────────

/**
 * Padded walnut and leather piano bench grounded at y = 0 (`seatY = 0.48`).
 * Compatible with `pairChairToDesk(bench, uprightPiano)` (`0.70 - 0.48 = 0.22 m`).
 */
export function createPianoBench(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createPianoBench');
  const { width = 0.78, depth = 0.36, seatY = 0.48 } = opts;
  assertFiniteRange(width, 0.50, 1.20, 'createPianoBench.width');
  assertFiniteRange(depth, 0.28, 0.50, 'createPianoBench.depth');
  assertFiniteRange(seatY, 0.42, 0.58, 'createPianoBench.seatY');

  const name = uid('PianoBench', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const woodMat = materials.wood ?? m.walnut;
  const cushionMat = materials.cushion ?? m.leather;
  const brassMat = materials.brass ?? m.brass;

  const g = seat(K.anchor(parent, name), opts);
  const cushionH = 0.055;
  const apronH = 0.055;
  const apronBot = seatY - cushionH - apronH;
  const lx = width / 2 - 0.048;
  const lz = depth / 2 - 0.048;

  const solids = [
    solidSpan('seat', -width / 2, width / 2, apronBot, seatY, -depth / 2, depth / 2),
  ];

  // Four tapered legs resting strictly at y = 0
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.cylOn(g, woodMat, sx * lx, 0, sz * lz, 0.017, apronBot + apronH, 14, 0.024).name = `${name}.leg`;
      solids.push(solidBox('leg', sx * lx, apronBot / 2, sz * lz, 0.048, apronBot, 0.048));
    }
    // Side adjustment knobs
    const knob = K.cyl(g, brassMat, sx * (width / 2 + 0.012), apronBot + apronH / 2, 0, 0.016, 0.024, 14);
    knob.rotation.z = PI / 2;
    knob.name = `${name}.knob`;
  }

  // Apron frame and tufted leather cushion with exact top at seatY
  K.boxOn(g, woodMat, 0, apronBot, 0, width - 0.04, apronH, depth - 0.04).name = `${name}.apron`;
  K.roundedSlab(g, cushionMat, 0, seatY - cushionH, 0, width, cushionH, depth, 0.025).name = `${name}.cushion`;

  const seatAnchor = K.anchor(g, `${name}.seatAnchor`, 0, seatY, 0.02);
  tagFurniture(g, { id: name, kind: 'chair', seatY, solids });
  return expose(g, {}, { seatAnchor }, { width, depth, seatY });
}

// ── 3. Compact Acoustic Jazz Club Drum Kit ──────────────────────────────────

/**
 * Compact acoustic club jazz drum kit grounded strictly at y = 0.
 * Drummer sits on the local +Z side facing -Z (right = +X, left = -X):
 * - Bass drum on telescoping spurs + animated kick pedal (`api.hitKick(u)`)
 * - Snare drum at y = 0.64 on tripod stand (`api.hitSnare(u)`)
 * - Hi-hat cymbals at y = 0.88 (`api.setHiHatOpen(u)`, `api.hitHiHat(u)`)
 * - Ride cymbal at y = 1.04 on boom stand (`api.hitRide(u, phase)` with damped wobble)
 * - Floor tom at y = 0.62 on 3 splayed legs (`api.hitTom(u)`)
 */
export function createJazzDrumKit(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createJazzDrumKit');
  const { snareY = 0.64, hiHatY = 0.88, rideY = 1.04, tomY = 0.62 } = opts;
  assertFiniteRange(snareY, 0.55, 0.78, 'createJazzDrumKit.snareY');
  assertFiniteRange(hiHatY, 0.78, 1.05, 'createJazzDrumKit.hiHatY');
  assertFiniteRange(rideY, 0.90, 1.25, 'createJazzDrumKit.rideY');
  assertFiniteRange(tomY, 0.52, 0.78, 'createJazzDrumKit.tomY');

  const name = uid('JazzDrumKit', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const shellMat = materials.shell ?? m.bookOxblood;
  const hoopMat = materials.hoop ?? m.oak;
  const headMat = materials.head ?? m.paper;
  const chromeMat = materials.chrome ?? m.chrome;
  const cymbalMat = materials.cymbal ?? m.brass;
  const rubberMat = materials.rubber ?? m.castIron;

  const g = seat(K.anchor(parent, name), opts);

  function addTripodBase(host, cx, cz, legSpan, hubY, tubeTopY, label) {
    // Central tube resting strictly above floor via 3 splayed legs + rubber feet at y = 0
    K.cylOn(host, chromeMat, cx, hubY * 0.45, cz, 0.011, tubeTopY - hubY * 0.45, 12).name = `${label}.post`;
    K.cylOn(host, rubberMat, cx, hubY - 0.015, cz, 0.019, 0.036, 12).name = `${label}.collar`;
    for (let i = 0; i < 3; i++) {
      const a = (i * TAU) / 3 + PI / 6;
      const fx = cx + Math.cos(a) * legSpan;
      const fz = cz + Math.sin(a) * legSpan;
      K.cylOn(host, rubberMat, fx, 0, fz, 0.015, 0.014, 10).name = `${label}.foot.${i}`;
      K.rod(host, chromeMat, [fx, 0.012, fz], [cx, hubY, cz], 0.007, 8).name = `${label}.leg.${i}`;
      K.rod(host, chromeMat, [cx + Math.cos(a) * legSpan * 0.52, hubY * 0.48, cz + Math.sin(a) * legSpan * 0.52], [cx, hubY * 0.52, cz], 0.0045, 6).name = `${label}.brace.${i}`;
    }
  }

  // 1. Bass drum (18" jazz club kick) + telescoping spurs + animated kick pedal
  const kickX = 0.06;
  const kickR = 0.23;
  const kickD = 0.36;
  const kickY = 0.255;
  const kickZ = -0.22;
  const kickGroup = K.anchor(g, `${name}.bassDrum`, kickX, kickY, kickZ);
  const kickShell = K.cyl(kickGroup, shellMat, 0, 0, 0, kickR, kickD, 28);
  kickShell.rotation.x = PI / 2;
  kickShell.name = `${name}.kickShell`;
  for (const sz of [-1, 1]) {
    const hoop = K.ring(kickGroup, hoopMat, 0, 0, sz * (kickD / 2 - 0.008), kickR + 0.005, 0.010, 28, 10);
    hoop.rotation.set(0, 0, 0);
    hoop.name = `${name}.kickHoop`;
    const head = K.cyl(kickGroup, headMat, 0, 0, sz * (kickD / 2 + 0.002), kickR - 0.006, 0.006, 28);
    head.rotation.x = PI / 2;
    head.name = `${name}.kickHead`;
  }
  // Bass drum spurs grounded strictly at y = 0
  for (const sx of [-1, 1]) {
    const spurX = kickX + sx * (kickR + 0.07);
    const spurZ = kickZ - 0.06;
    K.cylOn(g, rubberMat, spurX, 0, spurZ, 0.014, 0.012, 10).name = `${name}.kickSpurFoot`;
    K.rod(g, chromeMat, [spurX, 0.01, spurZ], [kickX + sx * kickR * 0.94, kickY - 0.04, kickZ - 0.04], 0.006, 8).name = `${name}.kickSpur`;
  }

  // Kick pedal assembly grounded strictly at y = 0
  const pedalX = kickX + 0.03;
  const pedalBaseZ = kickZ + kickD / 2 + 0.14; // +0.10
  K.boxOn(g, rubberMat, pedalX, 0, pedalBaseZ, 0.092, 0.012, 0.26).name = `${name}.kickPedalBase`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, chromeMat, pedalX + sx * 0.038, 0.012, pedalBaseZ - 0.10, 0.012, 0.14, 0.022).name = `${name}.kickPedalPost`;
  }
  const footboardPivot = K.dynamic(g, `${name}.kickFootboard`, pedalX, 0.016, pedalBaseZ + 0.11);
  footboardPivot.rotation.x = 0.24;
  K.box(footboardPivot, chromeMat, 0, 0.008, -0.105, 0.064, 0.010, 0.21).name = `${name}.kickFootboardPlate`;
  const kickPedalAnchor = K.anchor(footboardPivot, `${name}.kickPedal`, 0, 0.016, -0.13);

  const beaterPivot = K.dynamic(g, `${name}.kickBeater`, pedalX, 0.135, pedalBaseZ - 0.10);
  K.rod(beaterPivot, chromeMat, [0, 0, 0], [0, 0.13, 0], 0.004, 8).name = `${name}.beaterRod`;
  K.egg(beaterPivot, headMat, 0, 0.135, -0.012, 0.020, 0.024, 0.018, 12).name = `${name}.beaterHead`;

  // 2. Snare drum (y = 0.64 exact top surface) on tripod stand
  const snareX = -0.14;
  const snareZ = 0.16;
  const snareR = 0.175;
  const snareH = 0.135;
  addTripodBase(g, snareX, snareZ, 0.18, 0.20, snareY - snareH - 0.02, `${name}.snareStand`);
  const snareBasket = K.dynamic(g, `${name}.snareBasket`, snareX, snareY, snareZ);
  K.cyl(snareBasket, shellMat, 0, -snareH / 2 - 0.004, 0, snareR, snareH, 28).name = `${name}.snareShell`;
  K.cyl(snareBasket, headMat, 0, -0.002, 0, snareR - 0.004, 0.004, 28).name = `${name}.snareHead`;
  K.ring(snareBasket, chromeMat, 0, -0.004, 0, snareR + 0.002, 0.005, 28, 8).name = `${name}.snareRimTop`;
  K.ring(snareBasket, chromeMat, 0, -snareH - 0.002, 0, snareR + 0.002, 0.005, 28, 8).name = `${name}.snareRimBot`;
  const snareStrike = K.anchor(snareBasket, `${name}.snareStrike`, 0, 0, 0);

  // 3. Hi-hat stand & cymbals (y = 0.88 exact strike height)
  const hhX = -0.36;
  const hhZ = 0.06;
  const hhR = 0.172;
  addTripodBase(g, hhX, hhZ, 0.18, 0.22, hiHatY + 0.08, `${name}.hiHatStand`);
  // Hi-hat foot pedal grounded strictly at y = 0
  K.boxOn(g, rubberMat, hhX + 0.02, 0, hhZ + 0.14, 0.075, 0.012, 0.22).name = `${name}.hiHatPedalBase`;
  const hhPedalPivot = K.dynamic(g, `${name}.hiHatPedalPivot`, hhX + 0.02, 0.016, hhZ + 0.23);
  hhPedalPivot.rotation.x = 0.16;
  K.box(hhPedalPivot, chromeMat, 0, 0.008, -0.095, 0.056, 0.009, 0.19).name = `${name}.hiHatPedalPlate`;
  const hiHatPedal = K.anchor(hhPedalPivot, `${name}.hiHatPedal`, 0, 0.015, -0.11);

  // Bottom fixed hi-hat cymbal (inverted closed lathe) & top animated hi-hat cymbal
  const hhBot = buildClosedCymbal(K, g, cymbalMat, hhR, 0.042, 0.018, 0.0024);
  hhBot.position.set(hhX, hiHatY - 0.012, hhZ);
  hhBot.rotation.x = PI;
  hhBot.name = `${name}.hiHatBottom`;

  const hhTopPivot = K.dynamic(g, `${name}.hiHatTopPivot`, hhX, hiHatY + 0.012, hhZ);
  buildClosedCymbal(K, hhTopPivot, cymbalMat, hhR, 0.042, 0.018, 0.0024).name = `${name}.hiHatTop`;
  const hiHatStrike = K.anchor(g, `${name}.hiHatStrike`, hhX + 0.075, hiHatY, hhZ + 0.065);

  // 4. Ride cymbal (y = 1.04 exact strike height) on tripod boom stand with damped wobble
  const rideBaseX = 0.44;
  const rideBaseZ = -0.22;
  addTripodBase(g, rideBaseX, rideBaseZ, 0.20, 0.24, 0.92, `${name}.rideStand`);
  const rideCx = 0.34;
  const rideCz = -0.04;
  const rideR = 0.245;
  K.rod(g, chromeMat, [rideBaseX + 0.08, 0.84, rideBaseZ - 0.12], [rideCx, rideY + 0.025, rideCz], 0.007, 10).name = `${name}.rideBoom`;
  K.egg(g, rubberMat, rideBaseX + 0.08, 0.84, rideBaseZ - 0.12, 0.018, 0.018, 0.018, 10).name = `${name}.rideCounterweight`;

  const ridePivot = K.dynamic(g, `${name}.ridePivot`, rideCx, rideY + 0.015, rideCz);
  ridePivot.rotation.x = 0.12; // gently angled toward drummer
  buildClosedCymbal(K, ridePivot, cymbalMat, rideR, 0.058, 0.028, 0.0028).name = `${name}.rideCymbal`;
  const rideStrike = K.anchor(g, `${name}.rideStrike`, rideCx - 0.08, rideY, rideCz + 0.09);

  // 5. Floor tom (y = 0.62 exact top head surface) on 3 splayed steel legs grounded at y = 0
  const tomX = 0.36;
  const tomZ = 0.20;
  const tomR = 0.180;
  const tomH = 0.34;
  const tomGroup = K.dynamic(g, `${name}.floorTom`, tomX, tomY, tomZ);
  K.cyl(tomGroup, shellMat, 0, -tomH / 2 - 0.004, 0, tomR, tomH, 28).name = `${name}.tomShell`;
  K.cyl(tomGroup, headMat, 0, -0.002, 0, tomR - 0.004, 0.004, 28).name = `${name}.tomHead`;
  K.ring(tomGroup, chromeMat, 0, -0.004, 0, tomR + 0.002, 0.005, 28, 8).name = `${name}.tomRimTop`;
  K.ring(tomGroup, chromeMat, 0, -tomH - 0.002, 0, tomR + 0.002, 0.005, 28, 8).name = `${name}.tomRimBot`;
  for (let i = 0; i < 3; i++) {
    const a = (i * TAU) / 3 + 0.4;
    const fx = tomX + Math.cos(a) * (tomR + 0.045);
    const fz = tomZ + Math.sin(a) * (tomR + 0.045);
    K.cylOn(g, rubberMat, fx, 0, fz, 0.013, 0.012, 10).name = `${name}.tomFoot.${i}`;
    K.rod(g, chromeMat, [fx, 0.01, fz], [tomX + Math.cos(a) * (tomR + 0.012), tomY - tomH * 0.55, tomZ + Math.sin(a) * (tomR + 0.012)], 0.0055, 8).name = `${name}.tomLeg.${i}`;
  }
  const tomStrike = K.anchor(tomGroup, `${name}.tomStrike`, 0, 0, 0);

  // Pure mechanical setters
  let hiHatOpenU = 0;
  let hiHatHitU = 0;

  function updateHiHat() {
    hhTopPivot.position.y = hiHatY + 0.004 + 0.024 * hiHatOpenU;
    hhPedalPivot.rotation.x = 0.06 + 0.16 * hiHatOpenU;
    hhTopPivot.rotation.x = 0.06 * hiHatHitU;
    hhTopPivot.rotation.z = -0.05 * hiHatHitU;
  }

  function hitKick(u) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('hitKick: u must be finite');
    const c = clamp(u, 0, 1);
    footboardPivot.rotation.x = 0.24 - 0.18 * c;
    beaterPivot.rotation.x = -0.55 * (1 - c) + 0.12 * c;
  }

  function hitSnare(u) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('hitSnare: u must be finite');
    const c = clamp(u, 0, 1);
    snareBasket.position.y = snareY - 0.004 * c;
  }

  function setHiHatOpen(u) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('setHiHatOpen: u must be finite');
    hiHatOpenU = clamp(u, 0, 1);
    updateHiHat();
  }

  function hitHiHat(u) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('hitHiHat: u must be finite');
    hiHatHitU = clamp(u, 0, 1);
    updateHiHat();
  }

  function hitRide(u, phase = 0) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('hitRide: u must be finite');
    if (typeof phase !== 'number' || !Number.isFinite(phase)) throw new RangeError('hitRide: phase must be finite');
    const c = clamp(u, 0, 1);
    // Damped cymbal wobble around natural 0.12 rad forward rest angle
    ridePivot.rotation.x = 0.12 + 0.18 * c * Math.cos(phase);
    ridePivot.rotation.z = -0.14 * c * Math.sin(phase * 0.85 + 0.4);
  }

  function hitTom(u) {
    if (typeof u !== 'number' || !Number.isFinite(u)) throw new RangeError('hitTom: u must be finite');
    const c = clamp(u, 0, 1);
    tomGroup.position.y = tomY - 0.004 * c;
  }

  hitKick(0);
  updateHiHat();

  const solids = [
    solidSpan('bassDrum', kickX - kickR, kickX + kickR, 0, kickY + kickR, kickZ - kickD / 2, kickZ + kickD / 2),
    solidSpan('snare', snareX - snareR, snareX + snareR, 0, snareY, snareZ - snareR, snareZ + snareR),
    solidSpan('hiHat', hhX - hhR, hhX + hhR, 0, hiHatY + 0.06, hhZ - hhR, hhZ + hhR),
    solidSpan('ride', rideCx - rideR, rideCx + rideR, 0, rideY + 0.05, rideCz - rideR, rideCz + rideR),
    solidSpan('floorTom', tomX - tomR, tomX + tomR, 0, tomY, tomZ - tomR, tomZ + tomR),
  ];

  tagFurniture(g, { id: name, kind: 'drum_kit', solids });
  const throneSpot = K.anchor(g, `${name}.throneSpot`, 0, 0, 0.58);

  // Rest-frame kit-local coordinates for frame-pure seek-invariant pose evaluation
  g.updateMatrixWorld(true);
  const gInv = new THREE.Matrix4().copy(g.matrixWorld).invert();
  const restLocalOf = (obj) => {
    const p = obj.getWorldPosition(new THREE.Vector3()).applyMatrix4(gInv);
    return [p.x, p.y, p.z];
  };
  const restAnchors = {
    snareStrike: [snareX, snareY, snareZ],
    hiHatStrike: [hhX + 0.075, hiHatY, hhZ + 0.065],
    rideStrike: [rideCx - 0.08, rideY, rideCz + 0.09],
    tomStrike: [tomX, tomY, tomZ],
    kickPedal: restLocalOf(kickPedalAnchor),
    hiHatPedal: restLocalOf(hiHatPedal),
  };

  return expose(
    g,
    { hitKick, hitSnare, setHiHatOpen, hitHiHat, hitRide, hitTom },
    { snareStrike, hiHatStrike, rideStrike, tomStrike, kickPedal: kickPedalAnchor, hiHatPedal, throneSpot },
    { snareY, hiHatY, rideY, tomY, restAnchors },
  );
}

// ── 4. Drum Throne ──────────────────────────────────────────────────────────

/**
 * Round padded leather drum throne on a chrome tripod base (`seatY = 0.50`).
 */
export function createDrumThrone(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createDrumThrone');
  const { seatY = 0.50, radius = 0.165 } = opts;
  assertFiniteRange(seatY, 0.42, 0.66, 'createDrumThrone.seatY');
  assertFiniteRange(radius, 0.13, 0.22, 'createDrumThrone.radius');

  const name = uid('DrumThrone', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const cushionMat = materials.cushion ?? m.leather;
  const chromeMat = materials.chrome ?? m.chrome;
  const rubberMat = materials.rubber ?? m.castIron;

  const g = seat(K.anchor(parent, name), opts);
  const padH = 0.085;
  const padBot = seatY - padH;

  // Tripod legs grounded strictly at y = 0
  const legR = 0.24;
  const hubY = 0.18;
  for (let i = 0; i < 3; i++) {
    const a = (i * TAU) / 3 + PI / 2;
    const fx = Math.cos(a) * legR;
    const fz = Math.sin(a) * legR;
    K.cylOn(g, rubberMat, fx, 0, fz, 0.017, 0.016, 12).name = `${name}.foot.${i}`;
    K.rod(g, chromeMat, [fx, 0.014, fz], [0, hubY, 0], 0.009, 10).name = `${name}.leg.${i}`;
    K.rod(g, chromeMat, [fx * 0.52, hubY * 0.48, fz * 0.52], [0, 0.09, 0], 0.006, 8).name = `${name}.brace.${i}`;
  }
  K.cylOn(g, rubberMat, 0, 0.08, 0, 0.022, 0.12, 14).name = `${name}.hub`;
  K.cylOn(g, chromeMat, 0, 0.18, 0, 0.014, padBot - 0.18, 16).name = `${name}.spindle`;

  // Round leather cushion closed on axis with top strictly at seatY
  K.lathe(
    g,
    cushionMat,
    [
      [0, padBot],
      [radius * 0.94, padBot],
      [radius, padBot + 0.015],
      [radius, seatY - 0.016],
      [radius * 0.92, seatY - 0.003],
      [radius * 0.72, seatY],
      [0, seatY],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.seat`;

  const solids = [
    solidSpan('base', -legR, legR, 0, padBot, -legR, legR),
    solidSpan('seat', -radius, radius, padBot, seatY, -radius, radius),
  ];

  const seatAnchor = K.anchor(g, `${name}.seatAnchor`, 0, seatY, 0);
  tagFurniture(g, { id: name, kind: 'chair', seatY, solids });
  return expose(g, {}, { seatAnchor }, { seatY, radius });
}

// ── 5. Drumstick / Jazz Brush ───────────────────────────────────────────────

/**
 * Tapered hickory drumstick (`variant = 'stick'`) or retractable wire jazz brush
 * (`variant = 'brush'`). When `held: true`, origin `(0, 0, 0)` sits at the ergonomic
 * grip fulcrum and the stick extends along local `+Z` toward `anchors.tip`.
 */
export function createDrumstick(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createDrumstick');
  const { variant = 'stick', length = 0.406, held = false } = opts;
  assertEnum(variant, ['stick', 'brush'], 'createDrumstick.variant');
  assertFiniteRange(length, 0.30, 0.48, 'createDrumstick.length');

  const name = uid(variant === 'brush' ? 'JazzBrush' : 'Drumstick', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const woodMat = materials.wood ?? m.oak;
  const handleMat = materials.handle ?? m.castIron;
  const wireMat = materials.wire ?? m.steel;

  const g = held ? K.dynamic(null, name) : K.anchor(null, name);
  const buttZ = -length * 0.31; // grip fulcrum at z = 0
  const tipZ = length + buttZ;

  if (variant === 'stick') {
    // Closed lathe along +Y, then rotated +PI/2 around X so +Y maps to +Z.
    const neckStart = tipZ - 0.115;
    const neckEnd = tipZ - 0.018;
    const profile = [
      [0, buttZ],
      [0.0055, buttZ + 0.003],
      [0.0074, buttZ + 0.012],
      [0.0074, neckStart],
      [0.0036, neckEnd],
      [0.0056, tipZ - 0.008],
      [0.0044, tipZ - 0.002],
      [0, tipZ],
    ];
    const shaft = K.lathe(g, woodMat, profile, 0, 0, 0, 16);
    shaft.rotation.x = PI / 2;
    shaft.name = `${name}.shaft`;
  } else {
    // Jazz brush: rubber handle + closed wire bristle fan (each wire diameter 1.8 mm >= 1.5 mm)
    const handleEnd = tipZ - 0.125;
    const handleLen = handleEnd - buttZ;
    const handle = K.cyl(g, handleMat, 0, 0, buttZ + handleLen / 2, 0.0075, handleLen, 16);
    handle.rotation.x = PI / 2;
    handle.name = `${name}.handle`;
    const ferrule = K.cyl(g, wireMat, 0, 0, handleEnd + 0.006, 0.0065, 0.014, 14);
    ferrule.rotation.x = PI / 2;
    ferrule.name = `${name}.ferrule`;
    const strands = 9;
    for (let i = 0; i < strands; i++) {
      const f = (i / (strands - 1)) * 2 - 1;
      const spreadX = f * 0.044;
      const spreadY = (Math.abs(f) - 0.5) * 0.004;
      K.rod(g, wireMat, [f * 0.004, 0, handleEnd + 0.01], [spreadX, spreadY, tipZ], 0.0009, 6).name = `${name}.bristle.${i}`;
    }
  }

  const grip = gripAnchor(K, g, `${name}.grip`, 0, 0, 0, 'handle_grip');
  const tip = K.anchor(g, `${name}.tip`, 0, 0, tipZ);

  const originY = held ? 0 : groundGroupToFloor(g);
  if (parent) parent.add(g);
  seat(g, opts);
  if (held) markNoBake(g);
  tagProp(g, { id: name, instrument: true, held, dynamic: held });

  return expose(
    g,
    {},
    { grip, tip },
    { variant, length, buttZ, tipZ, tipOffset: tipZ, originY },
  );
}

// ── 6. Brass Horn (Trumpet & Alto Saxophone) ────────────────────────────────

/**
 * Brass horn (`kind = 'trumpet' | 'alto_sax'`) with sculpted closed-manifold flared bell,
 * coiled tubing, and 3 animated valves/keys (`api.pressValve(i, u)`).
 * When `held: true`, origin `(0, 0, 0)` sits cleanly at `anchors.mouthpiece`.
 */
export function createBrassHorn(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createBrassHorn');
  const { kind = 'trumpet', held = false } = opts;
  assertEnum(kind, ['trumpet', 'alto_sax'], 'createBrassHorn.kind');

  const name = uid(kind === 'alto_sax' ? 'AltoSaxophone' : 'Trumpet', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const brassMat = materials.brass ?? m.brass;
  const accentMat = materials.accent ?? m.gold;
  const pearlMat = materials.pearl ?? m.porcelain;
  const mouthMat = materials.mouthpiece ?? (kind === 'alto_sax' ? m.recess : m.chrome);

  const g = held ? K.dynamic(null, name) : K.anchor(null, name);
  const valves = [];
  let leftGrip;
  let rightGrip;
  let mouthpiece;

  if (kind === 'trumpet') {
    // Mouthpiece cup & shank with rim center at (0, 0, 0), pointing along +Z
    const mp = K.lathe(
      g,
      mouthMat,
      [
        [0.0085, 0],
        [0.0135, 0],
        [0.0135, 0.004],
        [0.010, 0.016],
        [0.0058, 0.032],
        [0.0052, 0.068],
        [0, 0.068],
        [0, 0.022],
        [0.0085, 0.004],
        [0.0085, 0],
      ],
      0,
      0,
      0,
      20,
    );
    mp.rotation.x = PI / 2;
    mp.name = `${name}.mouthpiece`;

    // Main leadpipe + tuning slide U-bend + lower return into valve cluster
    K.pipe(
      g,
      brassMat,
      [
        [0, 0, 0.060],
        [0, 0, 0.22],
        [0, -0.004, 0.34],
        [0, -0.024, 0.385],
        [0, -0.048, 0.35],
        [0, -0.052, 0.24],
        [0, -0.052, 0.14],
        [0, -0.030, 0.11],
        [0, -0.006, 0.14],
        [0, 0.018, 0.22],
        [0, 0.022, 0.34],
      ],
      0.0062,
      10,
      false,
      48,
    ).name = `${name}.tubing`;

    // Sculpted closed-manifold flared brass bell (wall thickness >= 0.0022 m)
    const bellWall = 0.0024;
    const bellProfile = [
      [0.0062, 0.0],
      [0.0085, 0.045],
      [0.0145, 0.085],
      [0.0260, 0.115],
      [0.0450, 0.138],
      [0.0620, 0.150],
      [0.0620, 0.152],
      [0.0595, 0.152],
      [0.0425, 0.138],
      [0.0235, 0.115],
      [0.0120, 0.085],
      [0.0060, 0.045],
      [0.0038, 0.0],
      [0.0062, 0.0],
    ];
    const bell = K.lathe(g, brassMat, bellProfile, 0, 0.022, 0.335, 32);
    bell.rotation.x = PI / 2;
    bell.name = `${name}.bell`;

    // 3 piston valve casings & animated valve plungers
    const valveZs = [0.210, 0.232, 0.254];
    for (let i = 0; i < 3; i++) {
      const vz = valveZs[i];
      K.cyl(g, brassMat, 0, -0.022, vz, 0.0095, 0.082, 16).name = `${name}.valveCasing.${i}`;
      const cap = K.dynamic(g, `${name}.valvePlunger.${i}`, 0, 0.034, vz);
      K.cyl(cap, accentMat, 0, -0.008, 0, 0.004, 0.026, 12).name = `${name}.valveStem.${i}`;
      K.cyl(cap, pearlMat, 0, 0.006, 0, 0.0085, 0.006, 16).name = `${name}.valveButton.${i}`;
      valves.push({ node: cap, restY: 0.034, travel: 0.014, axis: 'y' });
    }

    // Finger ring on 3rd valve slide & pinky hook
    K.ring(g, brassMat, 0.016, -0.022, 0.254, 0.012, 0.0022, 18, 8).name = `${name}.leftFingerRing`;
    mouthpiece = K.anchor(g, `${name}.mouthpieceAnchor`, 0, 0, 0);
    leftGrip = gripAnchor(K, g, `${name}.leftGrip`, 0.016, -0.024, 0.232, 'handle_grip');
    rightGrip = gripAnchor(K, g, `${name}.rightGrip`, -0.012, 0.044, 0.232, 'type_hover');
  } else {
    // Alto saxophone: mouthpiece at (0, 0, 0), swan neck curving forward & down to body + U-bow + flared bell
    const mp = K.lathe(
      g,
      mouthMat,
      [
        [0, 0],
        [0.009, 0.004],
        [0.011, 0.022],
        [0.010, 0.056],
        [0, 0.056],
      ],
      0,
      0,
      0,
      16,
    );
    mp.rotation.x = PI / 2;
    mp.name = `${name}.mouthpiece`;

    // Curved neck + conical main body + bottom U-bow up toward bell
    K.pipe(
      g,
      brassMat,
      [
        [0, 0, 0.050],
        [0, 0.008, 0.115],
        [0, -0.028, 0.158],
        [0, -0.095, 0.165],
      ],
      0.0095,
      12,
      false,
      20,
    ).name = `${name}.neck`;

    // Tapered conical body tube
    K.cyl(g, brassMat, 0, -0.275, 0.165, 0.024, 0.37, 20, 0.012).name = `${name}.bodyTube`;

    // Bottom U-bow sweeping forward and upward to the bell base
    K.pipe(
      g,
      brassMat,
      [
        [0, -0.455, 0.165],
        [0, -0.505, 0.195],
        [0, -0.510, 0.245],
        [0, -0.465, 0.278],
        [0, -0.370, 0.285],
      ],
      0.025,
      16,
      false,
      28,
    ).name = `${name}.bow`;

    // Sculpted closed-manifold flared bell opening upward & slightly forward
    const bellProfile = [
      [0.025, 0.0],
      [0.028, 0.045],
      [0.035, 0.090],
      [0.048, 0.130],
      [0.064, 0.158],
      [0.066, 0.162],
      [0.062, 0.162],
      [0.045, 0.130],
      [0.032, 0.090],
      [0.025, 0.045],
      [0.022, 0.0],
      [0.025, 0.0],
    ];
    const bell = K.lathe(g, brassMat, bellProfile, 0, -0.372, 0.285, 32);
    bell.rotation.x = 0.22;
    bell.name = `${name}.bell`;

    // Brace connecting body tube to bell
    K.rod(g, accentMat, [0, -0.31, 0.185], [0, -0.31, 0.272], 0.0045, 8).name = `${name}.bellBrace`;

    // 3 animated key touchpieces + pearl cups along front of body tube
    const keyYs = [-0.155, -0.215, -0.325];
    for (let i = 0; i < 3; i++) {
      const ky = keyYs[i];
      const keyPivot = K.dynamic(g, `${name}.key.${i}`, 0, ky, 0.196);
      K.cyl(keyPivot, accentMat, 0, 0, 0, 0.011, 0.008, 16).rotation.x = PI / 2;
      const pearl = K.cyl(keyPivot, pearlMat, 0, 0, 0.005, 0.0085, 0.004, 16);
      pearl.rotation.x = PI / 2;
      pearl.name = `${name}.keyPearl.${i}`;
      valves.push({ node: keyPivot, restZ: 0.196, travel: 0.010, axis: 'z' });
    }

    mouthpiece = K.anchor(g, `${name}.mouthpieceAnchor`, 0, 0, 0);
    leftGrip = gripAnchor(K, g, `${name}.leftGrip`, 0.024, -0.175, 0.168, 'handle_grip');
    rightGrip = gripAnchor(K, g, `${name}.rightGrip`, -0.024, -0.335, 0.175, 'handle_grip');
  }

  function pressValve(i, u) {
    if (!Number.isInteger(i) || i < 0 || i >= 3) {
      throw new RangeError(`pressValve: valve index must be an integer in [0, 2] (got ${i})`);
    }
    if (typeof u !== 'number' || !Number.isFinite(u)) {
      throw new RangeError(`pressValve: u must be finite (got ${u})`);
    }
    const c = clamp(u, 0, 1);
    const v = valves[i];
    if (v.axis === 'y') {
      v.node.position.y = v.restY - v.travel * c;
    } else {
      v.node.position.z = v.restZ - v.travel * c;
    }
    return c;
  }

  const originY = held ? 0 : groundGroupToFloor(g);
  if (parent) parent.add(g);
  seat(g, opts);
  if (held) markNoBake(g);
  tagProp(g, { id: name, instrument: true, held, dynamic: held });

  return expose(
    g,
    { pressValve },
    { mouthpiece, leftGrip, rightGrip },
    { kind, valveCount: 3, originY },
  );
}

/** Trumpet convenience alias for `createBrassHorn(K, parent, { ...opts, kind: 'trumpet' })`. */
export function createTrumpet(K, parent, opts = {}) {
  return createBrassHorn(K, parent, { ...opts, kind: 'trumpet' });
}

/** Alto saxophone convenience alias for `createBrassHorn(K, parent, { ...opts, kind: 'alto_sax' })`. */
export function createSaxophone(K, parent, opts = {}) {
  return createBrassHorn(K, parent, { ...opts, kind: 'alto_sax' });
}

// ── 7. Bowed String Instruments (Violin & Cello) ────────────────────────────

function bowedOutline(upperW, waistW, lowerW, halfLen) {
  const s = new THREE.Shape();
  s.moveTo(0, halfLen);
  const side = [
    [upperW * 0.56, halfLen * 1.02, upperW, halfLen * 0.80, upperW, halfLen * 0.52],
    [upperW, halfLen * 0.32, waistW * 1.12, halfLen * 0.24, waistW, halfLen * 0.04],
    [waistW * 0.96, -halfLen * 0.16, lowerW * 1.02, -halfLen * 0.24, lowerW, -halfLen * 0.54],
    [lowerW, -halfLen * 0.88, lowerW * 0.62, -halfLen * 1.02, 0, -halfLen],
  ];
  for (const seg of side) s.bezierCurveTo(...seg);
  for (let i = side.length - 1; i >= 0; i--) {
    const [a, b, c, d] = side[i];
    const prev = side[i - 1];
    s.bezierCurveTo(-c, d, -a, b, prev ? -prev[4] : 0, prev ? prev[5] : halfLen);
  }
  s.closePath();
  return s;
}

/**
 * Bowed string instrument (`kind = 'violin' | 'cello'`) matching the `strings.js`
 * contract: neck along +Y, soundboard facing +Z, 4 strings with `api.stringPoint(index, u, out)`
 * (`RangeError` on out-of-range index or u outside `[0, 1]`), carved figure-8 body, f-holes,
 * curved bridge, fingerboard, and `chinrest` (violin) / `endpin` (cello) anchor.
 *
 * String ordering (index 0..3):
 * - Violin: `['G', 'D', 'A', 'E']` from -X to +X
 * - Cello:  `['C', 'G', 'D', 'A']` from -X to +X
 */
export function createBowedString(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createBowedString');
  const { kind = 'violin', held = false } = opts;
  assertEnum(kind, ['violin', 'cello'], 'createBowedString.kind');

  const isCello = kind === 'cello';
  const name = uid(isCello ? 'Cello' : 'Violin', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const maple = materials.side ?? m.walnut;
  const spruce = materials.top ?? m.oak;
  const binding = materials.binding ?? m.brass;
  const ebony = materials.board ?? m.recess;
  const wire = materials.wire ?? m.steel;

  const g = held ? K.dynamic(null, name) : K.anchor(null, name);

  // Dimensional spec (1:1 metres)
  const spec = isCello
    ? {
        halfLen: 0.378,
        upperW: 0.172,
        waistW: 0.118,
        lowerW: 0.220,
        ribDepth: 0.116,
        bridgeY: -0.045,
        bridgeH: 0.082,
        bridgeSpan: 0.048,
        nutY: 0.655,
        nutSpan: 0.022,
        fingerboardEnd: 0.105,
        boardWBot: 0.056,
        boardWTop: 0.032,
        stringR: 0.0011,
        endpinLength: 0.715,
        stringNames: ['C', 'G', 'D', 'A'],
      }
    : {
        halfLen: 0.178,
        upperW: 0.084,
        waistW: 0.056,
        lowerW: 0.104,
        ribDepth: 0.036,
        bridgeY: -0.020,
        bridgeH: 0.030,
        bridgeSpan: 0.033,
        nutY: 0.305,
        nutSpan: 0.016,
        fingerboardEnd: 0.052,
        boardWBot: 0.040,
        boardWTop: 0.024,
        stringR: 0.00085,
        endpinLength: 0,
        stringNames: ['G', 'D', 'A', 'E'],
      };

  const faceZ = spec.ribDepth / 2;
  const bodyShape = bowedOutline(spec.upperW, spec.waistW, spec.lowerW, spec.halfLen);
  K.carve(g, maple, bodyShape, spec.ribDepth, isCello ? 0.005 : 0.003, 0, 0, -faceZ).name = `${name}.body`;
  K.carve(g, binding, bodyShape, 0.004, 0.0015, 0, 0, faceZ + 0.002).name = `${name}.binding`;
  const topPlate = K.carve(g, spruce, bodyShape, 0.004, 0.002, 0, 0, faceZ + 0.006);
  topPlate.scale.set(0.975, 0.985, 1);
  topPlate.name = `${name}.soundboard`;

  // F-holes (closed relief pipes & eyelets on soundboard, zero open planes)
  const fZ = faceZ + 0.012;
  for (const sx of [-1, 1]) {
    const fx = sx * spec.waistW * 0.72;
    const fScale = isCello ? 1.0 : 0.48;
    const path = [
      [fx + sx * 0.010 * fScale, 0.055 * fScale, fZ],
      [fx - sx * 0.002 * fScale, 0.042 * fScale, fZ],
      [fx, -0.015 * fScale, fZ],
      [fx + sx * 0.014 * fScale, -0.068 * fScale, fZ],
      [fx + sx * 0.003 * fScale, -0.080 * fScale, fZ],
    ];
    K.pipe(g, ebony, path, Math.max(0.0018, 0.0042 * fScale), 7).name = `${name}.fHole`;
    for (const pt of [path[0], path[path.length - 1]]) {
      K.egg(g, ebony, pt[0], pt[1], pt[2], 0.008 * fScale, 0.008 * fScale, 0.003, 10).name = `${name}.fHoleEye`;
    }
  }

  // Neck, sloping ebony fingerboard, nut & scroll pegbox
  const boardSlope = isCello ? 0.042 : 0.028;
  const boardBaseZ = faceZ + (isCello ? 0.064 : 0.026);
  const boardDepth = (y) => boardBaseZ - boardSlope * (y - spec.fingerboardEnd);

  const neckLen = spec.nutY - spec.halfLen * 0.88;
  const neckMidY = spec.halfLen * 0.88 + neckLen / 2;
  const neck = K.cyl(
    g,
    maple,
    0,
    neckMidY,
    boardDepth(neckMidY) - (isCello ? 0.028 : 0.014),
    isCello ? 0.022 : 0.012,
    neckLen,
    18,
    isCello ? 0.017 : 0.010,
  );
  neck.rotation.x = -Math.atan(boardSlope);
  neck.name = `${name}.neck`;

  const boardShape = new THREE.Shape();
  boardShape.moveTo(-spec.boardWBot / 2, spec.fingerboardEnd);
  boardShape.lineTo(-spec.boardWTop / 2, spec.nutY);
  boardShape.lineTo(spec.boardWTop / 2, spec.nutY);
  boardShape.lineTo(spec.boardWBot / 2, spec.fingerboardEnd);
  boardShape.closePath();
  const fingerboard = K.carve(
    g,
    ebony,
    boardShape,
    isCello ? 0.014 : 0.007,
    0.0015,
    0,
    0,
    boardDepth(0) - (isCello ? 0.015 : 0.008),
  );
  fingerboard.rotation.x = -Math.atan(boardSlope);
  fingerboard.name = `${name}.fingerboard`;

  // Nut
  K.box(g, ebony, 0, spec.nutY, boardDepth(spec.nutY), spec.boardWTop + 0.003, 0.005, 0.006).name = `${name}.nut`;

  // Pegbox, scroll volute & 4 tuning pegs
  const scroll = K.group(g, 0, spec.nutY, boardDepth(spec.nutY) - (isCello ? 0.016 : 0.009));
  scroll.rotation.x = -0.26;
  const sScale = isCello ? 0.72 : 0.36;
  K.roundedBox(scroll, maple, 0, 0.08 * sScale, -0.008 * sScale, 0.044 * sScale, 0.16 * sScale, 0.036 * sScale, {
    radius: 0.003,
    segments: 2,
  }).name = `${name}.pegbox`;
  K.egg(scroll, maple, 0, 0.175 * sScale, 0, 0.028 * sScale, 0.036 * sScale, 0.036 * sScale, 14).name = `${name}.scroll`;
  for (let i = 0; i < 4; i++) {
    const sx = i % 2 === 0 ? -1 : 1;
    const py = (0.030 + i * 0.032) * sScale;
    K.rod(scroll, ebony, [-0.022 * sScale, py, 0], [sx * 0.056 * sScale, py, 0], Math.max(0.002, 0.005 * sScale), 8).name = `${name}.peg.${i}`;
    K.egg(scroll, ebony, sx * 0.062 * sScale, py, 0, 0.007 * sScale, 0.014 * sScale, 0.009 * sScale, 10).name = `${name}.pegHead.${i}`;
  }

  // Arched maple bridge
  const bridgeBaseZ = faceZ + 0.010;
  const bridgeTopZ = bridgeBaseZ + spec.bridgeH;
  const bridgeShape = new THREE.Shape();
  const bw = spec.bridgeSpan * 0.78;
  bridgeShape.moveTo(-bw, 0);
  bridgeShape.lineTo(-bw * 0.85, spec.bridgeH * 0.86);
  bridgeShape.quadraticCurveTo(0, spec.bridgeH * 1.12, bw * 0.85, spec.bridgeH * 0.86);
  bridgeShape.lineTo(bw, 0);
  bridgeShape.closePath();
  const bridge = K.carve(g, spruce, bridgeShape, isCello ? 0.010 : 0.0045, 0.001, 0, spec.bridgeY, bridgeBaseZ);
  bridge.rotation.x = PI / 2;
  bridge.name = `${name}.bridge`;

  // Tailpiece
  const tailBotY = -spec.halfLen * 0.90;
  const tailTopY = spec.bridgeY - (isCello ? 0.105 : 0.055);
  const tailShape = new THREE.Shape();
  tailShape.moveTo(-spec.bridgeSpan * 0.58, tailTopY);
  tailShape.lineTo(spec.bridgeSpan * 0.58, tailTopY);
  tailShape.lineTo(spec.bridgeSpan * 0.25, tailBotY);
  tailShape.lineTo(-spec.bridgeSpan * 0.25, tailBotY);
  tailShape.closePath();
  K.carve(g, ebony, tailShape, isCello ? 0.012 : 0.006, 0.0015, 0, 0, faceZ + (isCello ? 0.022 : 0.012)).name = `${name}.tailpiece`;

  // 4 strings with bridge arch curvature (closed cylinders >= 1.7 mm diameter)
  const strings = [];
  for (let i = 0; i < 4; i++) {
    const f = (i - 1.5) / 1.5; // -1, -1/3, +1/3, +1
    const bx = f * (spec.bridgeSpan * 0.5);
    const nx = f * (spec.nutSpan * 0.5);
    const archDrop = (isCello ? 0.012 : 0.005) * f * f;
    const start = [bx, spec.bridgeY, bridgeTopZ - archDrop + spec.stringR];
    const stop = [nx, spec.nutY, boardDepth(spec.nutY) + 0.004 + spec.stringR];
    // Afterlength from tailpiece to bridge
    K.rod(g, wire, [bx * 0.82, tailTopY, faceZ + (isCello ? 0.036 : 0.018)], start, spec.stringR, 6).name = `${name}.afterString.${i}`;
    // Playable string segment (bridge u = 0 to nut u = 1)
    strings.push({ start: new THREE.Vector3(...start), stop: new THREE.Vector3(...stop) });
    K.rod(g, wire, start, stop, spec.stringR, 6).name = `String ${i + 1}`;
  }

  // Chinrest (violin) or Endpin (cello)
  const anchors = { fingerboard, bridge, scroll };
  if (isCello) {
    K.cyl(g, ebony, 0, -spec.halfLen - 0.010, 0, 0.018, 0.028, 14).name = `${name}.endpinCollar`;
    K.rod(g, wire, [0, -spec.halfLen - 0.015, 0], [0, -spec.endpinLength + 0.006, 0], 0.005, 10).name = `${name}.endpinRod`;
    K.egg(g, ebony, 0, -spec.endpinLength + 0.008, 0, 0.010, 0.008, 0.010, 10).name = `${name}.endpinTip`;
    anchors.endpin = K.anchor(g, `${name}.endpin`, 0, -spec.endpinLength, 0);
  } else {
    // Ebony chinrest cup on lower-left bout (-X when looking at soundboard)
    const crX = -0.052;
    const crY = -0.132;
    const crZ = faceZ + 0.022;
    K.egg(g, ebony, crX, crY, crZ, 0.044, 0.032, 0.008, 16).name = `${name}.chinrest`;
    K.rod(g, binding, [crX - 0.015, -spec.halfLen + 0.01, -faceZ], [crX - 0.015, crY, crZ], 0.0022, 8).name = `${name}.chinrestClamp`;
    anchors.chinrest = K.anchor(g, `${name}.chinrestAnchor`, crX, crY, crZ + 0.008);
  }

  const originY = held ? 0 : groundGroupToFloor(g);
  if (parent) parent.add(g);
  seat(g, opts);
  if (held) markNoBake(g);
  tagProp(g, { id: name, instrument: true, held, dynamic: held });

  function stringPoint(index, u, out = new THREE.Vector3()) {
    if (!Number.isInteger(index) || index < 0 || index >= strings.length) {
      throw new RangeError(`stringPoint: string index must be in [0, ${strings.length - 1}] (got ${index})`);
    }
    if (typeof u !== 'number' || !Number.isFinite(u) || u < 0 || u > 1) {
      throw new RangeError(`stringPoint: u must be finite in [0, 1] (got ${u})`);
    }
    const { start, stop } = strings[index];
    out.lerpVectors(start, stop, u);
    out.y += originY;
    return out;
  }

  return expose(
    g,
    { stringPoint, boardDepth: (y) => boardDepth(y - originY) },
    anchors,
    {
      kind,
      stringCount: 4,
      stringNames: Object.freeze([...spec.stringNames]),
      bridgeY: spec.bridgeY + originY,
      nutY: spec.nutY + originY,
      fingerboardEnd: spec.fingerboardEnd + originY,
      endpinLength: spec.endpinLength,
      originY,
    },
  );
}

/** Violin convenience alias for `createBowedString(K, parent, { ...opts, kind: 'violin' })`. */
export function createViolin(K, parent, opts = {}) {
  return createBowedString(K, parent, { ...opts, kind: 'violin' });
}

/** Cello convenience alias for `createBowedString(K, parent, { ...opts, kind: 'cello' })`. */
export function createCello(K, parent, opts = {}) {
  return createBowedString(K, parent, { ...opts, kind: 'cello' });
}

// ── 8. Violin / Cello Bow ───────────────────────────────────────────────────

/**
 * Pernambuco bow with tapered cambered stick, ebony frog, silver adjuster screw,
 * and closed-manifold horsehair ribbon (`>= 0.002 m` thick).
 * When `held: true`, origin `(0, 0, 0)` sits at `anchors.frogGrip` and the hair runs along `+Z`.
 * `api.hairPoint(u, out)` samples the exact hair ribbon centerline for `u in [0, 1]`.
 */
export function createBow(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createBow');
  const { kind = 'violin', held = false } = opts;
  assertEnum(kind, ['violin', 'cello'], 'createBow.kind');
  const defaultLen = kind === 'cello' ? 0.715 : 0.745;
  const length = opts.length ?? defaultLen;
  assertFiniteRange(length, 0.55, 0.85, 'createBow.length');

  const name = uid(kind === 'cello' ? 'CelloBow' : 'ViolinBow', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const stickMat = materials.stick ?? m.walnut;
  const frogMat = materials.frog ?? m.recess;
  const hairMat = materials.hair ?? m.paper;
  const metalMat = materials.metal ?? m.chrome;

  const g = held ? K.dynamic(null, name) : K.anchor(null, name);

  const buttZ = -0.060;
  const hairStartZ = 0.025;
  const hairEndZ = length + buttZ - 0.018;
  const hairLen = hairEndZ - hairStartZ;
  const hairY = -0.017;
  const hairThick = 0.0022; // >= 0.0015 m closed ribbon solid
  const hairWidth = kind === 'cello' ? 0.012 : 0.010;

  // Cambered pernambuco stick dipping gently toward mid-bow
  const stickPts = [
    [0, 0.008, buttZ + 0.016],
    [0, 0.008, 0.04],
    [0, 0.004, hairStartZ + hairLen * 0.28],
    [0, 0.001, hairStartZ + hairLen * 0.55],
    [0, 0.003, hairStartZ + hairLen * 0.82],
    [0, 0.006, hairEndZ + 0.008],
  ];
  K.pipe(g, stickMat, stickPts, kind === 'cello' ? 0.0046 : 0.0038, 10, false, 30).name = `${name}.stick`;

  // Silver adjuster button at butt
  const screw = K.cyl(g, metalMat, 0, 0.008, buttZ + 0.008, 0.0048, 0.018, 12);
  screw.rotation.x = PI / 2;
  screw.name = `${name}.screw`;

  // Ebony frog & ferrule
  K.roundedBox(g, frogMat, 0, -0.006, 0.004, 0.013, 0.022, 0.046, { radius: 0.0025, segments: 2 }).name = `${name}.frog`;
  K.box(g, metalMat, 0, -0.013, 0.025, 0.0135, 0.008, 0.007).name = `${name}.ferrule`;

  // Bow head / tip plate bridging stick down to hair end
  K.box(g, stickMat, 0, -0.005, hairEndZ + 0.005, 0.010, 0.024, 0.014).name = `${name}.head`;

  // Closed-manifold horsehair ribbon (exact box center at y = hairY, z in [hairStartZ, hairEndZ])
  const hairMesh = K.box(g, hairMat, 0, hairY, hairStartZ + hairLen / 2, hairWidth, hairThick, hairLen);
  hairMesh.name = `${name}.hair`;

  const frogGrip = gripAnchor(K, g, `${name}.frogGrip`, 0, 0, 0, 'writing_pinch');
  const tip = K.anchor(g, `${name}.tip`, 0, hairY, hairEndZ);

  const originY = held ? 0 : groundGroupToFloor(g);
  if (parent) parent.add(g);
  seat(g, opts);
  if (held) markNoBake(g);
  tagProp(g, { id: name, instrument: true, held, dynamic: held });

  function hairPoint(u, out = new THREE.Vector3()) {
    if (typeof u !== 'number' || !Number.isFinite(u) || u < 0 || u > 1) {
      throw new RangeError(`hairPoint: u must be finite in [0, 1] (got ${u})`);
    }
    return out.set(0, hairY + originY, hairStartZ + u * hairLen);
  }

  return expose(
    g,
    { hairPoint },
    { frogGrip, tip },
    { kind, length, hairLength: hairLen, hairStartZ, hairEndZ, hairY: hairY + originY, originY },
  );
}

// ── 9. Orchestra Music Stand ────────────────────────────────────────────────

/**
 * Weighted tripod music stand with telescoping shaft, tilted slotted desk facing +Z,
 * and closed-manifold sheet music pages (`>= 0.002 m` thick). Grounded strictly at y = 0.
 */
export function createMusicStand(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createMusicStand');
  const { height = 1.08, tiltDeg = 32, withSheet = true } = opts;
  assertFiniteRange(height, 0.65, 1.55, 'createMusicStand.height');
  assertFiniteRange(tiltDeg, 0, 75, 'createMusicStand.tiltDeg');

  const name = uid('MusicStand', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const metalMat = materials.metal ?? m.castIron;
  const brassMat = materials.brass ?? m.brass;
  const paperMat = materials.sheet ?? m.ruledPaper;

  const g = seat(K.anchor(parent, name), opts);

  // Weighted tripod base resting strictly at y = 0
  const legR = 0.25;
  const hubY = 0.12;
  for (let i = 0; i < 3; i++) {
    const a = (i * TAU) / 3 + PI / 2;
    const fx = Math.cos(a) * legR;
    const fz = Math.sin(a) * legR;
    K.cylOn(g, metalMat, fx, 0, fz, 0.016, 0.014, 12).name = `${name}.foot.${i}`;
    K.rod(g, metalMat, [fx, 0.012, fz], [0, hubY, 0], 0.0085, 8).name = `${name}.leg.${i}`;
  }
  K.cylOn(g, metalMat, 0, 0.05, 0, 0.022, 0.10, 16).name = `${name}.hub`;

  // Telescoping vertical shaft
  const midY = Math.min(height - 0.20, 0.68);
  K.cylOn(g, metalMat, 0, 0.14, 0, 0.012, midY - 0.14, 14).name = `${name}.outerShaft`;
  K.cylOn(g, brassMat, 0, midY - 0.015, 0, 0.017, 0.032, 16).name = `${name}.clutch`;
  K.cylOn(g, metalMat, 0, midY, 0, 0.0085, height - midY, 14).name = `${name}.innerShaft`;

  // Tilted slotted desk facing +Z (all closed solid bars, zero open edges)
  const desk = K.anchor(g, `${name}.desk`, 0, height, 0);
  desk.rotation.x = -tiltDeg * DEG;

  const deskW = 0.49;
  const deskH = 0.34;
  const deskT = 0.005;
  // Top bar, bottom bar, outer stiles, and 4 inner vertical ribs forming 5 decorative slots
  K.box(desk, metalMat, 0, deskH / 2 - 0.022, 0, deskW, 0.044, deskT).name = `${name}.deskTopBar`;
  K.box(desk, metalMat, 0, -deskH / 2 + 0.024, 0, deskW, 0.048, deskT).name = `${name}.deskBotBar`;
  const ribCount = 6;
  for (let i = 0; i < ribCount; i++) {
    const rx = -deskW / 2 + 0.024 + (i / (ribCount - 1)) * (deskW - 0.048);
    K.box(desk, metalMat, rx, 0, 0, 0.036, deskH - 0.088, deskT).name = `${name}.deskRib.${i}`;
  }
  // Bottom sheet ledge lip projecting toward +Z
  K.box(desk, metalMat, 0, -deskH / 2 + 0.004, 0.024, deskW, 0.008, 0.048).name = `${name}.deskLip`;

  if (withSheet) {
    K.box(desk, m.bookSlate, 0, -0.005, 0.006, 0.44, 0.30, 0.003).name = `${name}.sheetCover`;
    for (const sx of [-1, 1]) {
      K.box(desk, paperMat, sx * 0.106, -0.005, 0.009, 0.206, 0.288, 0.0025).name = `${name}.sheetPage`;
    }
  }

  const sheetTarget = K.anchor(desk, `${name}.sheetTarget`, 0, 0, 0.012);
  tagProp(g, { id: name, instrument: false });
  return expose(g, {}, { desk, sheetTarget }, { height, tiltDeg, withSheet });
}

// ── 10. Vintage Condenser Mic Stand ─────────────────────────────────────────

/**
 * Weighted cast-iron round base, telescoping shaft, articulated boom arm, and
 * vintage condenser capsule with `anchors.micTarget`. Grounded strictly at y = 0.
 */
export function createVintageMicStand(K, parent, opts = {}) {
  assertPlacementOpts(opts, 'createVintageMicStand');
  const { height = 1.52, boomLength = 0.42, boomAngleDeg = 22 } = opts;
  assertFiniteRange(height, 0.80, 2.05, 'createVintageMicStand.height');
  assertFiniteRange(boomLength, 0, 0.85, 'createVintageMicStand.boomLength');
  assertFiniteRange(boomAngleDeg, -45, 75, 'createVintageMicStand.boomAngleDeg');

  const name = uid('VintageMicStand', opts.name);
  const { m } = K;
  const materials = opts.materials ?? {};
  const ironMat = materials.base ?? m.castIron;
  const chromeMat = materials.chrome ?? m.chrome;
  const brassMat = materials.brass ?? m.brass;

  const g = seat(K.anchor(parent, name), opts);

  // Heavy cast-iron dome base resting strictly at y = 0
  K.lathe(
    g,
    ironMat,
    [
      [0, 0],
      [0.148, 0],
      [0.148, 0.010],
      [0.132, 0.022],
      [0.065, 0.032],
      [0.024, 0.042],
      [0, 0.042],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.base`;

  const boomRad = boomAngleDeg * DEG;
  const frontBoom = boomLength * 0.72;
  const rearBoom = boomLength * 0.28;
  const clampY = Math.max(0.45, height - frontBoom * Math.sin(boomRad));
  const midY = Math.min(clampY - 0.16, 0.88);

  // Telescoping chrome shaft
  K.cylOn(g, chromeMat, 0, 0.040, 0, 0.011, midY - 0.040, 14).name = `${name}.lowerShaft`;
  K.cylOn(g, ironMat, 0, midY - 0.018, 0, 0.016, 0.038, 16).name = `${name}.clutch`;
  K.cylOn(g, chromeMat, 0, midY, 0, 0.008, clampY - midY, 14).name = `${name}.upperShaft`;

  // Boom pivot clamp
  K.egg(g, ironMat, 0, clampY, 0, 0.020, 0.022, 0.022, 12).name = `${name}.boomClamp`;

  const tipY = clampY + frontBoom * Math.sin(boomRad);
  const tipZ = frontBoom * Math.cos(boomRad);
  const rearY = clampY - rearBoom * Math.sin(boomRad);
  const rearZ = -rearBoom * Math.cos(boomRad);

  if (boomLength > 0.01) {
    K.rod(g, chromeMat, [0, rearY, rearZ], [0, tipY, tipZ], 0.006, 10).name = `${name}.boomArm`;
    K.egg(g, ironMat, 0, rearY, rearZ, 0.018, 0.018, 0.026, 12).name = `${name}.counterweight`;
  }

  // Vintage pill-shaped condenser microphone capsule + yoke mount
  const micHead = K.anchor(g, `${name}.micHead`, 0, tipY, tipZ);
  // Shock-mount yoke ring
  const yoke = K.ring(micHead, brassMat, 0, 0.038, 0, 0.034, 0.0035, 22, 8);
  yoke.rotation.set(0, 0, 0);
  yoke.name = `${name}.yoke`;
  // Microphone body & chrome grille capsule
  K.cyl(micHead, ironMat, 0, 0.012, 0, 0.013, 0.030, 16).name = `${name}.micBase`;
  K.egg(micHead, chromeMat, 0, 0.046, 0, 0.024, 0.038, 0.022, 18).name = `${name}.capsule`;
  K.ring(micHead, brassMat, 0, 0.044, 0, 0.0245, 0.0028, 22, 8).name = `${name}.capsuleBand`;

  const micTarget = K.anchor(micHead, `${name}.micTarget`, 0, 0.048, 0.026);
  tagProp(g, { id: name, instrument: false });
  return expose(
    g,
    {},
    { micTarget, micHead },
    { height: tipY + 0.048, boomLength, boomAngleDeg },
  );
}

// ── Catalog Barrel (Distinct from scientific INSTRUMENT_CATALOG) ────────────

export const MUSIC_INSTRUMENT_CATALOG = Object.freeze({
  createUprightPiano,
  createPianoBench,
  createJazzDrumKit,
  createDrumThrone,
  createDrumstick,
  createBrassHorn,
  createBowedString,
  createBow,
  createMusicStand,
  createVintageMicStand,
});
