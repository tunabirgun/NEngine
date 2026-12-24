/**
 * NEngine Figure Part Map and Allowed Contact Table
 *
 * Maps every drawn mesh under a figure into named body parts (head, neck, hair, long hair, hat,
 * glasses, trunk, upper arms, forearms, palms, five digits per articulated hand, thighs, shins,
 * feet, and hanging cloth sheets) and defines the allowed penetration depth for every pair of
 * parts, between two people, and between a person and a scene object.
 *
 * Any visible mesh below a figure that matches no rule is reported in `parts.unknown` so new
 * clothes or attachments cannot slip past the gate (`PART_UNKNOWN`). Fewer than 15 drawn parts
 * throws, because the stage is switched off.
 */

import * as T from '../core/three.js';
import { createSolid, geometryIndex, outerWallIndex } from './solid_depth.js';

/**
 * Allowed contact depths in metres at `RIG.height` (1.768 m), scaled linearly with `figure.scale`.
 * Anything not covered by a specific pair rule uses `default`.
 */
export const BODY_CONTACTS = Object.freeze({
  default: 0.004,         // TALK_LIMITS.inBody; any hand, forearm, leg, head or trunk against another part
  digitDigit: 0.002,      // HAND_CONTACT_TOLERANCE (1.2 mm) + facets; max 1.7 mm in 58,000 frames
  digitPalm: 0.003,       // estimate; outer 36 mm of finger, 26 mm of thumb
  upperarmTrunk: 0.004,   // outside 170 mm round shoulder
  forearmUpperarm: 0.012, // soft contact at full bend outside 135 mm round elbow
  thighShin: 0.012,       // soft contact at full bend outside 170 mm round knee
  thighThigh: 0.006,      // seated legs may press, outside 170 mm round both hips
  legLegCloth: 0.006,     // thigh, knee or shin against other leg's shin/knee in one-piece cloth; simple figures use 4 mm
  thighTrunk: 0.004,      // outside 240 mm round hip; skipped under one-piece cloth
  handHair: 0.012,        // HAIR_LIMITS.press
  hairTrunk: 0.004,       // HAIR_LIMITS.collar
  handHeld: 0.003,        // HAND_CONTACT_TOLERANCE + facets for a held prop
  seatCushion: 0.010,     // thigh or trunk on a cushioned seat (`seat.sink` set)
  seatHard: 0.004,        // thigh or trunk on a hard seat
  seatFrontThigh: 0.012,  // thigh at the front edge of a seat (hard or cushioned)
  otherPerson: 0.004,     // between two people (same as inside one person)
});

export const MIN_FIGURE_PARTS = 15;
export const DIGIT_NAMES = Object.freeze(['thumb', 'index', 'middle', 'ring', 'little']);

const HEAD_GROUP = new Set(['head', 'neck', 'hair', 'longhair', 'hat', 'glasses']);
const HAND_BASE = new Set(['palm', ...DIGIT_NAMES]);
const TRUNK_TRIM_RE = /\.(collar|lapel|lapelCloth|button|apronBand|apronTie|apronStrap)$/;
const TRUNK_TRIM_SOLID_RE = /\.(collar|lapel|lapelCloth|apronBand|apronTie|apronStrap)$/;

// Half-thickness in metres at 1.768 m for between-frame sweep step sizing.
const HALF_THICKNESS = Object.freeze({
  thumb: 0.007,
  index: 0.007,
  middle: 0.007,
  ring: 0.007,
  little: 0.007,
  palm: 0.014,
  forearm: 0.020,
  upperarm: 0.025,
  shin: 0.028,
  thigh: 0.035,
  foot: 0.020,
  head: 0.030,
  neck: 0.030,
  hair: 0.030,
  longhair: 0.030,
  hat: 0.030,
  glasses: 0.007,
  trunk: 0.050,
});

export const isShown = (obj) => {
  for (let cur = obj; cur; cur = cur.parent) if (!cur.visible) return false;
  return true;
};

export const baseOfPart = (name) => (name.startsWith('cloth:') ? name : name.replace(/[RL]$/, ''));
export const sideOfPart = (name) => (!name.startsWith('cloth:') && /[RL]$/.test(name) ? name.slice(-1) : '');
export const isHandBase = (base) => HAND_BASE.has(base);
export const isHandPart = (name) => HAND_BASE.has(baseOfPart(name));

/**
 * Effective world scale of `figure`: `figure.scale` multiplied by the world matrix scale of
 * `figure.root` (handles scaled parent groups such as `scale = 2` or `0.5`, staying positive under
 * mirrored transforms).
 */
export function figureWorldScale(figure) {
  const base = figure?.scale ?? 1;
  const root = figure?.root;
  if (!root?.matrixWorld) return base;
  const e = root.matrixWorld.elements;
  const sx = Math.hypot(e[0], e[1], e[2]);
  const sy = Math.hypot(e[4], e[5], e[6]);
  const sz = Math.hypot(e[8], e[9], e[10]);
  const ws = (sx + sy + sz) / 3;
  return Number.isFinite(ws) && ws > 1e-6 ? base * ws : base;
}

export const partHalfThickness = (part) => {
  const s = figureWorldScale(part.figure);
  if (part.base.startsWith('cloth:')) return 0.007 * s;
  return (HALF_THICKNESS[part.base] ?? 0.020) * s;
};

/**
 * Splits a seamless articulated hand mesh into thumb, four fingers, and palm.
 * Every digit ends in a tip pole of triangle valence 16. `hand_mesh.js` emits the five digit tip
 * poles in ascending vertex-index order `[thumb, index, middle, ring, little]` on both hands, so
 * reading them in vertex-index order stays exact even when fingers are tightly curled on frame 0.
 */
function splitArticulatedHand(rig, mesh, handSpace) {
  const idx = geometryIndex(mesh.geometry);
  const pos = mesh.geometry.attributes.position;
  const n = pos.count;
  const valence = new Int32Array(n);
  for (let i = 0; i < idx.length; i++) valence[idx[i]]++;

  const rawPoles = [];
  for (let i = 0; i < n; i++) if (valence[i] === 16) rawPoles.push(i);
  if (rawPoles.length !== 5) {
    throw new Error(`bodyPartsOf: articulated hand "${mesh.name}" has ${rawPoles.length} digit tips (expected 5)`);
  }
  // In hand_mesh.js, the five valence-16 tip poles appear in ascending vertex-index order
  // [thumb, index, middle, ring, little] for both left and right hands in every pose.
  const poles = rawPoles;

  const near = Array.from({ length: n }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    near[a].add(b).add(c);
    near[b].add(a).add(c);
    near[c].add(a).add(b);
  }

  const owner = new Int8Array(n).fill(-1);
  const lengths = rig.form.lengths;
  const curPos = new T.Vector3();
  const prevMean = new T.Vector3();
  const nextMean = new T.Vector3();

  // Walk rings of 16 vertices back from each tip to the web (`solid` root belongs to the palm).
  for (let d = 0; d < 5; d++) {
    const solidRoot = d === 0 ? 0.035 : 0.0222;
    const maxLen = lengths[3 * d] + lengths[3 * d + 1] + lengths[3 * d + 2] - solidRoot;
    let ring = [poles[d]];
    prevMean.fromBufferAttribute(pos, poles[d]);
    owner[poles[d]] = d;
    let dist = 0;
    for (;;) {
      const next = new Set();
      for (let i = 0; i < ring.length; i++) {
        for (const nb of near[ring[i]]) if (owner[nb] < 0) next.add(nb);
      }
      if (next.size !== 16) break;
      nextMean.set(0, 0, 0);
      for (const nb of next) nextMean.add(curPos.fromBufferAttribute(pos, nb));
      nextMean.divideScalar(16);
      dist += nextMean.distanceTo(prevMean);
      if (dist > maxLen + 0.0012) break;
      prevMean.copy(nextMean);
      ring = [...next];
      for (let i = 0; i < ring.length; i++) owner[ring[i]] = d;
    }
  }

  const triBuckets = [[], [], [], [], [], []];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const oa = owner[a], ob = owner[b], oc = owner[c];
    const bucket = oa >= 0 && oa === ob && ob === oc ? oa : 5;
    triBuckets[bucket].push(a, b, c);
  }

  const names = [...DIGIT_NAMES, 'palm'];
  return triBuckets.map((tris, d) => {
    const solid = createSolid(mesh, { index: tris, space: handSpace, tag: names[d] });
    solid.digit = d;
    if (d < 5) solid.pole = poles[d];
    return solid;
  });
}

/**
 * Extracts all drawn body parts of a figure as `[{ name, solids, ... }]`.
 * Unrecognized visible meshes are attached on `parts.unknown` (non-enumerable) for `PART_UNKNOWN`,
 * and `parts.knownMeshes` holds every mesh under `figure.root` accounted for by the map.
 * When `includeHidden` is true, hidden sub-meshes (e.g. a hat toggled on in a later frame) are
 * still mapped onto their parts so per-frame visibility changes can activate/deactivate them
 * without freezing frame-0 visibility. Throws a `RangeError` if fewer than 15 parts are shown.
 */
export function bodyPartsOf(figure, { space = 0.012, handSpace = 0.006, includeHidden = false } = {}) {
  if (!figure?.root || !Array.isArray(figure.limbs)) {
    throw new TypeError('bodyPartsOf: expected a figure from createFigure()');
  }
  const map = new Map();
  const get = (name) => {
    let part = map.get(name);
    if (!part) {
      part = {
        figure,
        name,
        base: baseOfPart(name),
        side: sideOfPart(name),
        solids: [],
        hand: '',
        digit: -1,
        mitten: false,
        limb: null,
        sheet: false,
        longCoat: false,
        deepHem: false,
      };
      map.set(name, part);
    }
    return part;
  };

  const sideChar = (s) => (s > 0 ? 'L' : 'R');
  const taken = new Set();
  const allMeshes = [];
  figure.root.traverse((o) => { if (o.isMesh && (includeHidden || isShown(o))) allMeshes.push(o); });

  const clothParts = figure.garments?.parts ?? [];
  const hasCloth = clothParts.length > 0;
  if (hasCloth) {
    // Cut one-piece sleeves and trouser legs 66 mm (arm) and 80 mm (leg) from the middle joint
    // using `uv.y` so end caps sit in clean ovals outside the sharp crease of a bend.
    const sleeveMeshes = clothParts.filter((m) => /\.sleeve$/.test(m.name));
    const trouserMeshes = clothParts.filter((m) => /\.trouser$/.test(m.name));
    let si = 0, ti = 0;
    for (const limb of figure.limbs) {
      if (limb.a.visible) continue;
      const m = limb.arm ? sleeveMeshes[si++] : trouserMeshes[ti++];
      if (!m || (!includeHidden && !isShown(m))) continue;
      taken.add(m);
      const uv = m.geometry.attributes.uv;
      const outer = outerWallIndex(m.geometry);
      const upper = [], lower = [], bend = [];
      const w = limb.arm ? 0.066 : 0.080;
      for (let t = 0; t < outer.length; t += 3) {
        const a = outer[t], b = outer[t + 1], c = outer[t + 2];
        const y = Math.max(uv.getY(a), uv.getY(b), uv.getY(c));
        const dest = y > -limb.l1 + w ? upper : y > -limb.l1 - w ? bend : lower;
        dest.push(a, b, c);
      }
      const sc = sideChar(limb.side);
      const upPart = get(`${limb.arm ? 'upperarm' : 'thigh'}${sc}`);
      const loPart = get(`${limb.arm ? 'forearm' : 'shin'}${sc}`);
      upPart.limb = loPart.limb = limb;
      if (upper.length) upPart.solids.push(createSolid(m, { index: upper, space, tag: 'cloth' }));
      if (lower.length) loPart.solids.push(createSolid(m, { index: lower, space, tag: 'cloth' }));
      if (bend.length) loPart.solids.push(createSolid(m, { index: bend, space, tag: 'bend' }));
    }
  }

  // Separate-solid limb pieces (simple panel figures, or limbs without one-piece tubes).
  const wristEnds = new Map();
  for (const limb of figure.limbs) {
    const sc = sideChar(limb.side);
    const upPart = get(`${limb.arm ? 'upperarm' : 'thigh'}${sc}`);
    const loPart = get(`${limb.arm ? 'forearm' : 'shin'}${sc}`);
    upPart.limb = loPart.limb = limb;
    if (limb.arm) wristEnds.set(limb.end, sc);
    for (const [part, list] of [[upPart, [limb.a, limb.shoulder]], [loPart, [limb.b, limb.joint]]]) {
      for (const m of list) {
        taken.add(m);
        if (isShown(m) || (includeHidden && !hasCloth)) {
          const tag = m === limb.joint || m === limb.shoulder ? 'joint' : 'link';
          part.solids.push(createSolid(m, { space, tag }));
        }
      }
    }
  }

  const prefix = figure.name ?? '';
  const unknown = [];

  for (const mesh of allMeshes) {
    if (taken.has(mesh)) continue;
    const q = prefix && mesh.name.startsWith(prefix) ? mesh.name.slice(prefix.length) : mesh.name;
    const addSolid = (partName, opts = {}) => {
      const solid = createSolid(mesh, { space, tag: q || mesh.name || partName, ...opts });
      get(partName).solids.push(solid);
      return solid;
    };

    let hit;
    if (/\.garment$/.test(q)) {
      const s = addSolid('trunk', { outerOnly: true });
      s.cloth = true;
      // Identify the top neck-opening cap loop on `.garment` so beard tips dipping into the
      // hollow neck hole do not trigger false alarms against the invisible centroid cap.
      const gp = mesh.geometry.attributes.position;
      const uv = mesh.geometry.attributes.uv;
      const hasUv = Boolean(uv && uv.count === gp.count && uv.count > 0);
      if (s.extra.length > 0) {
        let bestK = -1, bestY = -Infinity;
        for (let k = 0; k < s.extra.length; k++) {
          const ring = s.extra[k];
          if (!ring.length) continue;
          let sumY = 0;
          for (let i = 0; i < ring.length; i++) sumY += hasUv ? uv.getY(ring[i]) : gp.getY(ring[i]);
          const avgY = sumY / ring.length;
          if (avgY > bestY) { bestY = avgY; bestK = k; }
        }
        if (bestK >= 0) {
          const cv = s.baseNv + bestK;
          const tris = [];
          for (let t = 0; t < s.nt; t++) {
            if (!s.cap[t]) continue;
            const o = 3 * t;
            if (s.tri[o] === cv || s.tri[o + 1] === cv || s.tri[o + 2] === cv) tris.push(t);
          }
          if (tris.length > 0) {
            s.neckCap = { cv, tris: Int32Array.from(tris), cx: 0, cy: 0, cz: 0, nx: 0, ny: 1, nz: 0, rMax: 0, stamp: NaN };
          }
        }
      }
      // Classify coat hem length from static `uv.y` (rig units from hips stored by `clothing.js`:
      // waistcoat -0.055, shirt -0.10, jacket -0.20, overcoat -0.40) so seated frame-0 poses never
      // misclassify a knee-length coat as waist-length.
      if (hasUv) {
        let minUvY = Infinity;
        for (let i = 0; i < uv.count; i++) {
          const vy = uv.getY(i);
          if (vy < minUvY) minUvY = vy;
        }
        if (minUvY < -0.30) get('trunk').longCoat = true;
        if (minUvY < -0.18) get('trunk').deepHem = true;
      } else {
        const hy = figure.hips.position.y, hz = figure.hips.position.z;
        let maxReach = 0;
        const halfV = gp.count >> 1;
        for (let i = 0; i < halfV; i++) {
          const py = gp.getY(i);
          if (py >= hy + 0.08) continue;
          const dy = Math.max(0, hy - py);
          const dz = Math.max(0, Math.abs(gp.getZ(i) - hz) - 0.16);
          const d = Math.hypot(dy, dz);
          if (d > maxReach) maxReach = d;
        }
        if (maxReach > 0.30) get('trunk').longCoat = true;
        if (maxReach > 0.18) get('trunk').deepHem = true;
      }
      taken.add(mesh);
    } else if (/\.(torsoLower|torsoUpper|pelvis)$/.test(q)) {
      // Under one-piece cloth `pelvis` and panel torso shells are inner structure hidden beneath `.garment`.
      if (!hasCloth) addSolid('trunk');
      taken.add(mesh);
    } else if (/\.(turtleneck|collarBand)$/.test(q)) {
      // Neck collars (`turtleneck`, `collarBand`) wrap the neck under the jaw; belong to `neck` (exempt vs head/hair/trunk).
      addSolid('neck');
      taken.add(mesh);
    } else if (TRUNK_TRIM_RE.test(q)) {
      // Collars, lapels, and apron straps belong to the trunk; tiny decorative buttons stay non-colliding trim.
      if (TRUNK_TRIM_SOLID_RE.test(q)) {
        const isSheetTrim = /\.(lapelCloth|apronTie|apronStrap)$/.test(q);
        addSolid('trunk', { open: isSheetTrim });
      }
      taken.add(mesh);
    } else if ((hit = /\.([RL])\.skin$/.exec(q))) {
      const sc = hit[1];
      const rig = figure.hands[sc === 'L' ? 1 : 0];
      for (const solid of splitArticulatedHand(rig, mesh, handSpace)) {
        const part = get(`${solid.tag}${sc}`);
        part.solids.push(solid);
        part.hand = sc;
        part.digit = solid.digit;
      }
      taken.add(mesh);
    } else if ((hit = /\.([RL])\.(mitt|thumbMesh)$/.exec(q))) {
      const sc = hit[1];
      const partName = `${hit[2] === 'mitt' ? 'palm' : 'thumb'}${sc}`;
      const part = get(partName);
      part.hand = sc;
      part.mitten = true;
      part.digit = hit[2] === 'mitt' ? 5 : 0;
      part.solids.push(createSolid(mesh, { space: handSpace, tag: q }));
      taken.add(mesh);
    } else if (/\.skull$/.test(q)) {
      addSolid('head');
      taken.add(mesh);
    } else if (/\.neck$/.test(q)) {
      addSolid('neck');
      taken.add(mesh);
    } else if (/\.hair\.wrap$/.test(q)) {
      // Shawl turns wound around the cervical node belong to `neck` (exempt vs head/trunk, active vs hands/things).
      addSolid('neck', { open: true });
      taken.add(mesh);
    } else if (/\.hair\.end$/.test(q)) {
      // Shawl end lying on the thoracic chest belongs to trunk clothing (exempt vs trunk, active vs hands/things).
      addSolid('trunk', { open: true });
      taken.add(mesh);
    } else if (/\.hair(\.(front|beard))?$/.test(q)) {
      const s = addSolid('hair', { open: true });
      if (/\.beard$/.test(q)) s.beard = true;
      taken.add(mesh);
    } else if (/\.hair\.(length|scarf)$/.test(q)) {
      addSolid('longhair', { open: true });
      taken.add(mesh);
    } else if (/\.(cap|crown|brim|band|peak)$/.test(q)) {
      addSolid('hat', { open: true });
      taken.add(mesh);
    } else if (/\.(temple|lensFrame|bridge)$/.test(q)) {
      addSolid('glasses');
      taken.add(mesh);
    } else if ((hit = /\.([RL])\.(ankleCap|midSole|shoeVamp|bootShaft|foreSole|toeCap)$/.exec(q)) || (hit = /\.([RL])\.shoe\.\w+$/.exec(q))) {
      addSolid(`foot${hit[1]}`);
      taken.add(mesh);
    } else if ((hit = /\.(tail|coatFront|apron)(\w*)Mesh$/.exec(q))) {
      const s = addSolid(`cloth:${hit[1]}${hit[2]}`, { open: true });
      s.sheet = true;
      get(`cloth:${hit[1]}${hit[2]}`).sheet = true;
      taken.add(mesh);
    } else if (/\.apron$/.test(q)) {
      const s = addSolid('cloth:apron', { open: true });
      s.sheet = true;
      get('cloth:apron').sheet = true;
      taken.add(mesh);
    } else if (mesh.name === '' && wristEnds.has(mesh.parent)) {
      const sc = wristEnds.get(mesh.parent);
      const s = addSolid(`forearm${sc}`);
      s.cuff = true;
      taken.add(mesh);
    } else {
      unknown.push(mesh);
    }
  }

  const parts = [...map.values()].filter((p) => p.solids.length > 0);
  const shownParts = parts.filter((p) => p.solids.some((s) => isShown(s.mesh))).length;
  if (shownParts < MIN_FIGURE_PARTS) {
    throw new RangeError(
      `${figure.name || 'figure'}: only ${shownParts} drawn parts found (need at least ${MIN_FIGURE_PARTS}); the stage may be switched off — pose it through director.evaluate(frame)`,
    );
  }
  Object.defineProperty(parts, 'unknown', { value: unknown, enumerable: false });
  Object.defineProperty(parts, 'knownMeshes', { value: taken, enumerable: false });
  return parts;
}

/** Resolves a full limits table by merging optional single-entry overrides onto `BODY_CONTACTS`. */
export function resolveBodyLimits(overrides) {
  if (!overrides) return BODY_CONTACTS;
  for (const [key, val] of Object.entries(overrides)) {
    if (!Object.hasOwn(BODY_CONTACTS, key)) {
      throw new RangeError(`auditBodies: unknown limit "${key}"; valid keys are ${Object.keys(BODY_CONTACTS).join(', ')}`);
    }
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new RangeError(`auditBodies: limit "${key}" must be a non-negative finite number in metres`);
    }
  }
  return { ...BODY_CONTACTS, ...overrides };
}

/**
 * Rule for a pair of body parts (same figure or two figures).
 * Returns `null` when the pair is one continuous piece of body (exempt), or
 * `{ limit, away, only, bend, fold, sheet }`.
 */
export function pairRule(partA, partB, limits = BODY_CONTACTS) {
  const a = partA.base;
  const b = partB.base;

  // Between two different figures (coat panels, aprons, and skirts count too).
  if (partA.figure !== partB.figure) {
    const s = Math.min(figureWorldScale(partA.figure), figureWorldScale(partB.figure));
    const handHair = (isHandBase(a) && (b === 'hair' || b === 'longhair')) || (isHandBase(b) && (a === 'hair' || a === 'longhair'));
    return { limit: (handHair ? limits.handHair : limits.otherPerson) * s };
  }

  // Same figure.
  const sameSide = partA.side !== '' && partA.side === partB.side;
  const s = figureWorldScale(partA.figure);
  const has = (x, y) => (a === x && b === y) || (a === y && b === x);
  const limbOf = (base) => (a === base ? partA : partB).limb;

  if (HEAD_GROUP.has(a) && HEAD_GROUP.has(b)) return null;
  if (has('neck', 'trunk') || has('neck', 'upperarm')) return null;

  if (isHandBase(a) && isHandBase(b) && sameSide) {
    if (partA.mitten || partB.mitten) return null;
    if (a === 'palm' || b === 'palm') return { limit: limits.digitPalm * s, fold: true };
    return { limit: limits.digitDigit * s };
  }
  if (sameSide && ((isHandBase(a) && b === 'forearm') || (isHandBase(b) && a === 'forearm'))) {
    return a === 'palm' || b === 'palm' || a === 'thumb' || b === 'thumb' ? null : { limit: limits.default * s };
  }
  if (sameSide && has('upperarm', 'forearm')) {
    return { limit: limits.forearmUpperarm * s, bend: true, away: [[limbOf('forearm').joint, 0.135 * s]] };
  }
  if (sameSide && has('thigh', 'shin')) {
    return { limit: limits.thighShin * s, bend: true, away: [[limbOf('shin').joint, 0.170 * s]] };
  }
  if (sameSide && has('shin', 'foot')) return null;
  if (sameSide && has('thigh', 'foot')) return { limit: limits.default * s };

  if (has('upperarm', 'trunk')) {
    return { limit: limits.upperarmTrunk * s, away: [[limbOf('upperarm').start, 0.170 * s]], only: 'upperarm' };
  }
  if (has('thigh', 'trunk')) {
    return partA.figure.garments ? null : { limit: limits.thighTrunk * s, away: [[limbOf('thigh').start, 0.240 * s]], only: 'thigh' };
  }
  if (has('shin', 'trunk')) {
    // Continuous knee-length coats (overcoat, hem < -0.30) drape over thighs and bent knees as an
    // open-bottom cloth skirt whose synthetic hem cap encloses empty air. Test only real drawn coat
    // faces against the shin (`only: 'trunk'`, excluding the knee-bend cap piece `bend: true`) so
    // tucked legs never hit the hem cap while real coat-wall breaches below the knee are caught.
    const trunkPart = a === 'trunk' ? partA : partB;
    return trunkPart.longCoat
      ? { limit: limits.default * s, bend: true, only: 'trunk' }
      : { limit: limits.default * s };
  }
  if (has('foot', 'trunk')) {
    // Continuous coats and jackets whose hem drops past the hips (`hem < -0.18`) close their open
    // bottom hem with a synthetic fan cap; test only real drawn coat faces against the foot so
    // tucked shoes under the skirt never hit the cap while a foot pushed through the hem from
    // outside (or inside) is still caught.
    const trunkPart = a === 'trunk' ? partA : partB;
    return trunkPart.longCoat || trunkPart.deepHem
      ? { limit: limits.default * s, only: 'trunk' }
      : { limit: limits.default * s };
  }
  if (has('thigh', 'thigh')) {
    return { limit: limits.thighThigh * s, away: [[partA.limb.start, 0.170 * s], [partB.limb.start, 0.170 * s]] };
  }
  // Thigh, knee or shin against the other leg's shin or knee: 6 mm in one-piece cloth, 4 mm on simple panel figures.
  if (!sameSide && (has('shin', 'shin') || has('thigh', 'shin'))) {
    return { limit: (partA.figure.garments ? limits.legLegCloth : limits.default) * s };
  }
  if (partA.sheet || partB.sheet) {
    const other = partA.sheet ? b : a;
    if (partA.sheet && partB.sheet) return null;
    return isHandBase(other) || other === 'forearm' ? { limit: limits.default * s, sheet: true } : null;
  }
  if ((isHandBase(a) && (b === 'hair' || b === 'longhair')) || (isHandBase(b) && (a === 'hair' || a === 'longhair'))) {
    return { limit: limits.handHair * s };
  }
  if (has('hair', 'trunk') || has('longhair', 'trunk')) {
    return { limit: limits.hairTrunk * s };
  }
  return { limit: limits.default * s };
}

/**
 * Rule for a body part against a scene thing (prop/furniture).
 * Coat panels, aprons, and skirts are checked at `default` like any other part.
 * Re-checks dynamic `held` state on each frame via `thing.isHeld()`.
 */
export function thingPairLimit(part, thing, limits = BODY_CONTACTS) {
  const s = figureWorldScale(part.figure);
  const a = part.base;
  if (part.sheet) return limits.default * s;
  if (isHandBase(a) && thing.isHeld()) return limits.handHeld * s;
  // Thigh or trunk on a seat: 10 mm on a cushioned seat (`seat.sink` set), 4 mm on a hard seat.
  if ((a === 'thigh' || a === 'trunk') && thing.isSeat) {
    return (thing.isCushion ? limits.seatCushion : limits.seatHard) * s;
  }
  return limits.default * s;
}

/**
 * Allowed depth for a thigh at the front edge of a seat (12 mm at 1.768 m on hard and cushioned
 * seats), or `0` when not applicable.
 */
export function seatFrontThighLimit(part, thing, limits = BODY_CONTACTS) {
  if (part.base !== 'thigh' || !thing.isSeat) return 0;
  return limits.seatFrontThigh * figureWorldScale(part.figure);
}
