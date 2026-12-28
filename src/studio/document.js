/**
 * NEngine scene override documents (`src/studio/document.js`)
 *
 * Frame-pure `<scene>.studio.json` overrides for headless capture and scene validation:
 *   - `STUDIO_DOCUMENT_VERSION = 1`
 *   - `createEmptyDocument(scenePath)` / `isEmptyDocument(doc)`
 *   - `validateStudioDocument(doc)`
 *   - `loadStudioDocument(filePath)` / `saveStudioDocument(filePath, doc)`
 *     (atomic disk writes; browser-safe via lazy `IS_NODE` dynamic `node:*` imports)
 *   - `applyDocument(built, doc)` returning `{ applied, summary, restore() }`
 *
 * Invariants:
 *   1. Null or empty documents leave `director` completely untouched -> 100%
 *      bit-identical scene digests.
 *   2. Every object, lighting, material, camera/shot, and pose offset override
 *      is evaluated as a pure function of `frame` (restoring base state before
 *      applying), so Forward, Reverse, and Shuffled seek orders agree bit for bit.
 *   3. `restore()` reverts every scene mutation and restores original digests.
 */

import { clamp, DEG } from '../core/math.js';
import { applyCamSpec } from '../core/camera.js';
import { MOODS } from '../core/lighting_rig.js';
import { EXTENDED_MOODS } from '../core/lighting_palettes.js';
import { ROOM_LIGHTING_PRESETS } from '../core/room_lighting.js';
import { clonePose } from '../characters/figures.js';

export const STUDIO_DOCUMENT_VERSION = 1;

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(v) {
  return Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2]);
}

function isColorValue(v) {
  if (typeof v === 'string') return HEX_COLOR_RE.test(v.trim());
  if (isVec3(v)) return v[0] >= 0 && v[1] >= 0 && v[2] >= 0;
  return false;
}

function resolveMoodPreset(name) {
  if (typeof name !== 'string') return null;
  if (Object.hasOwn(MOODS, name)) return MOODS[name];
  if (Object.hasOwn(EXTENDED_MOODS, name)) return EXTENDED_MOODS[name];
  if (Object.hasOwn(ROOM_LIGHTING_PRESETS, name)) return ROOM_LIGHTING_PRESETS[name];
  return null;
}

function quintic(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * u * (u * (u * 6 - 15) + 10);
}

function evalLayerWeight(frame, layer) {
  const start = layer.startFrame ?? -Infinity;
  const end = layer.endFrame ?? Infinity;
  if (frame < start || frame > end) return 0;
  let easeIn = Math.max(0, layer.easeIn ?? 0);
  let easeOut = Math.max(0, layer.easeOut ?? 0);
  const span = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : Infinity;
  if (Number.isFinite(span) && easeIn + easeOut > span && easeIn + easeOut > 0) {
    const s = span / (easeIn + easeOut);
    easeIn *= s;
    easeOut *= s;
  }
  const wIn = easeIn > 0 && Number.isFinite(start) ? quintic((frame - start) / easeIn) : 1;
  const wOut = easeOut > 0 && Number.isFinite(end) ? quintic((end - frame) / easeOut) : 1;
  return wIn < wOut ? wIn : wOut;
}

/** Creates an empty v1 studio override document for `scenePath`. */
export function createEmptyDocument(scenePath = '') {
  return {
    version: STUDIO_DOCUMENT_VERSION,
    scene: typeof scenePath === 'string' ? scenePath : '',
    objects: {},
    light: {},
    materials: {},
    camera: null,
    shots: [],
    poseOffsets: {},
    audio: { cues: [] },
    export: {},
  };
}

/** Returns true when `doc` is null/undefined or contains zero active overrides. */
export function isEmptyDocument(doc) {
  if (!doc || typeof doc !== 'object') return true;
  const hasObjects = isPlainObject(doc.objects) && Object.keys(doc.objects).length > 0;
  const hasLight = isPlainObject(doc.light) && Object.keys(doc.light).some((k) => doc.light[k] !== undefined && doc.light[k] !== null);
  const hasMaterials = isPlainObject(doc.materials) && Object.keys(doc.materials).length > 0;
  const hasCamera = isPlainObject(doc.camera) && Object.keys(doc.camera).some((k) => doc.camera[k] !== undefined && doc.camera[k] !== null);
  const hasShots = Array.isArray(doc.shots) && doc.shots.length > 0;
  const hasPoseOffsets = isPlainObject(doc.poseOffsets) && Object.keys(doc.poseOffsets).some((k) => {
    const entry = doc.poseOffsets[k];
    return Array.isArray(entry) ? entry.length > 0 : isPlainObject(entry) && Object.keys(entry).length > 0;
  });
  return !(hasObjects || hasLight || hasMaterials || hasCamera || hasShots || hasPoseOffsets);
}

/** Validates a v1 studio document and returns `{ ok, errors, warnings, normalized }`. */
export function validateStudioDocument(doc) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['document must be a plain object'], warnings, normalized: null };
  }

  if (doc.version !== STUDIO_DOCUMENT_VERSION) {
    errors.push(`version must be ${STUDIO_DOCUMENT_VERSION} (got ${String(doc.version)})`);
  }

  if (doc.scene !== undefined && typeof doc.scene !== 'string') {
    errors.push('scene must be a string when provided');
  }

  // Validate objects
  if (doc.objects !== undefined && !isPlainObject(doc.objects)) {
    errors.push('objects must be a plain object');
  } else if (isPlainObject(doc.objects)) {
    for (const [name, entry] of Object.entries(doc.objects)) {
      if (!isPlainObject(entry)) {
        errors.push(`objects["${name}"] must be a plain object`);
        continue;
      }
      if (entry.pos !== undefined && !isVec3(entry.pos)) {
        errors.push(`objects["${name}"].pos must be a finite [dx, dy, dz] triple`);
      }
      if (entry.yaw !== undefined && !isFiniteNum(entry.yaw)) {
        errors.push(`objects["${name}"].yaw must be a finite number`);
      }
      if (entry.scale !== undefined) {
        const validScalar = isFiniteNum(entry.scale) && entry.scale > 0;
        const validVec = isVec3(entry.scale) && entry.scale[0] > 0 && entry.scale[1] > 0 && entry.scale[2] > 0;
        if (!validScalar && !validVec) {
          errors.push(`objects["${name}"].scale must be a positive number or positive [sx, sy, sz] triple`);
        }
      }
      if (entry.visible !== undefined && typeof entry.visible !== 'boolean') {
        errors.push(`objects["${name}"].visible must be a boolean`);
      }
    }
  }

  // Validate light
  if (doc.light !== undefined && doc.light !== null && !isPlainObject(doc.light)) {
    errors.push('light must be a plain object or null');
  } else if (isPlainObject(doc.light)) {
    const l = doc.light;
    if (l.mood !== undefined && l.mood !== null) {
      if (typeof l.mood !== 'string' || !resolveMoodPreset(l.mood)) {
        errors.push(`light.mood "${String(l.mood)}" is not a known MOODS, EXTENDED_MOODS, or ROOM_LIGHTING_PRESETS key`);
      }
    }
    if (l.sunElevation !== undefined && (!isFiniteNum(l.sunElevation) || l.sunElevation < -90 || l.sunElevation > 90)) {
      errors.push('light.sunElevation must be finite within [-90, 90]');
    }
    if (l.sunAzimuth !== undefined && (!isFiniteNum(l.sunAzimuth) || l.sunAzimuth < -360 || l.sunAzimuth > 360)) {
      errors.push('light.sunAzimuth must be finite within [-360, 360]');
    }
    if (l.keyIntensity !== undefined && (!isFiniteNum(l.keyIntensity) || l.keyIntensity < 0)) {
      errors.push('light.keyIntensity must be a finite number >= 0');
    }
    if (l.hemiIntensity !== undefined && (!isFiniteNum(l.hemiIntensity) || l.hemiIntensity < 0)) {
      errors.push('light.hemiIntensity must be a finite number >= 0');
    }
    if (l.exposure !== undefined && (!isFiniteNum(l.exposure) || l.exposure < 0)) {
      errors.push('light.exposure must be a finite number >= 0');
    }
  }

  // Validate materials
  if (doc.materials !== undefined && !isPlainObject(doc.materials)) {
    errors.push('materials must be a plain object');
  } else if (isPlainObject(doc.materials)) {
    for (const [name, mat] of Object.entries(doc.materials)) {
      if (!isPlainObject(mat)) {
        errors.push(`materials["${name}"] must be a plain object`);
        continue;
      }
      if (mat.color !== undefined && !isColorValue(mat.color)) {
        errors.push(`materials["${name}"].color must be a #RRGGBB hex string or non-negative [r, g, b] triple`);
      }
      if (mat.roughness !== undefined && (!isFiniteNum(mat.roughness) || mat.roughness < 0 || mat.roughness > 1)) {
        errors.push(`materials["${name}"].roughness must be finite within [0, 1]`);
      }
      if (mat.metalness !== undefined && (!isFiniteNum(mat.metalness) || mat.metalness < 0 || mat.metalness > 1)) {
        errors.push(`materials["${name}"].metalness must be finite within [0, 1]`);
      }
    }
  }

  // Validate camera and shots
  const validateCameraSpec = (cam, label) => {
    if (!isPlainObject(cam)) {
      errors.push(`${label} must be a plain object`);
      return;
    }
    if (cam.azimuth !== undefined && !isFiniteNum(cam.azimuth)) errors.push(`${label}.azimuth must be finite`);
    if (cam.elevation !== undefined && (!isFiniteNum(cam.elevation) || cam.elevation < -89 || cam.elevation > 89)) {
      errors.push(`${label}.elevation must be finite within [-89, 89]`);
    }
    if (cam.halfHeight !== undefined && (!isFiniteNum(cam.halfHeight) || !(cam.halfHeight > 0))) {
      errors.push(`${label}.halfHeight must be positive`);
    }
    if (cam.target !== undefined && !isVec3(cam.target)) {
      errors.push(`${label}.target must be a finite [x, y, z] triple`);
    }
    if (cam.distance !== undefined && (!isFiniteNum(cam.distance) || !(cam.distance > 0))) {
      errors.push(`${label}.distance must be positive`);
    }
    if (cam.shiftX !== undefined && !isFiniteNum(cam.shiftX)) errors.push(`${label}.shiftX must be finite`);
    if (cam.fov !== undefined && (!isFiniteNum(cam.fov) || cam.fov <= 0 || cam.fov >= 180)) {
      errors.push(`${label}.fov must be finite within (0, 180)`);
    }
  };

  if (doc.camera !== undefined && doc.camera !== null) {
    validateCameraSpec(doc.camera, 'camera');
  }

  if (doc.shots !== undefined) {
    if (!Array.isArray(doc.shots)) {
      errors.push('shots must be an array');
    } else {
      doc.shots.forEach((shot, i) => {
        validateCameraSpec(shot, `shots[${i}]`);
        if (isPlainObject(shot)) {
          if (shot.startFrame !== undefined && !isFiniteNum(shot.startFrame)) {
            errors.push(`shots[${i}].startFrame must be finite`);
          }
          if (shot.endFrame !== undefined && !isFiniteNum(shot.endFrame)) {
            errors.push(`shots[${i}].endFrame must be finite`);
          }
          if (isFiniteNum(shot.startFrame) && isFiniteNum(shot.endFrame) && shot.endFrame <= shot.startFrame) {
            errors.push(`shots[${i}].endFrame must be > startFrame`);
          }
        }
      });
    }
  }

  // Validate poseOffsets
  if (doc.poseOffsets !== undefined && !isPlainObject(doc.poseOffsets)) {
    errors.push('poseOffsets must be a plain object');
  } else if (isPlainObject(doc.poseOffsets)) {
    const angleFields = ['pelvisYaw', 'torsoPitch', 'torsoYaw', 'torsoRoll', 'headYaw', 'headPitch', 'headRoll'];
    for (const [figName, entry] of Object.entries(doc.poseOffsets)) {
      const layers = Array.isArray(entry) ? entry : [entry];
      layers.forEach((layer, idx) => {
        const tag = `poseOffsets["${figName}"]${Array.isArray(entry) ? `[${idx}]` : ''}`;
        if (!isPlainObject(layer)) {
          errors.push(`${tag} must be a plain object`);
          return;
        }
        if (layer.startFrame !== undefined && !isFiniteNum(layer.startFrame)) errors.push(`${tag}.startFrame must be finite`);
        if (layer.endFrame !== undefined && !isFiniteNum(layer.endFrame)) errors.push(`${tag}.endFrame must be finite`);
        if (isFiniteNum(layer.startFrame) && isFiniteNum(layer.endFrame) && layer.endFrame < layer.startFrame) {
          errors.push(`${tag}.endFrame must be >= startFrame`);
        }
        if (layer.easeIn !== undefined && (!isFiniteNum(layer.easeIn) || layer.easeIn < 0)) errors.push(`${tag}.easeIn must be >= 0`);
        if (layer.easeOut !== undefined && (!isFiniteNum(layer.easeOut) || layer.easeOut < 0)) errors.push(`${tag}.easeOut must be >= 0`);
        for (const f of angleFields) {
          if (layer[f] !== undefined && !isFiniteNum(layer[f])) errors.push(`${tag}.${f} must be finite`);
        }
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, normalized: null };
  }

  const normalized = {
    version: STUDIO_DOCUMENT_VERSION,
    scene: doc.scene ?? '',
    objects: isPlainObject(doc.objects) ? doc.objects : {},
    light: isPlainObject(doc.light) ? doc.light : {},
    materials: isPlainObject(doc.materials) ? doc.materials : {},
    camera: isPlainObject(doc.camera) ? doc.camera : null,
    shots: Array.isArray(doc.shots) ? doc.shots : [],
    poseOffsets: isPlainObject(doc.poseOffsets) ? doc.poseOffsets : {},
    audio: isPlainObject(doc.audio) ? doc.audio : { cues: [] },
    export: isPlainObject(doc.export) ? doc.export : {},
  };

  return { ok: true, errors, warnings, normalized };
}

/** Loads and validates a `<scene>.studio.json` file (Node.js only; lazy-loaded). */
export async function loadStudioDocument(filePath) {
  if (!IS_NODE) {
    throw new Error('loadStudioDocument() requires a Node.js runtime');
  }
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('loadStudioDocument: filePath must be a non-empty string');
  }
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new SyntaxError(`loadStudioDocument: invalid JSON in "${filePath}": ${err.message}`);
  }
  const check = validateStudioDocument(parsed);
  if (!check.ok) {
    throw new RangeError(`loadStudioDocument: invalid studio document "${filePath}": ${check.errors.join('; ')}`);
  }
  return check.normalized;
}

/** Validates and atomically writes a `<scene>.studio.json` file (Node.js only; lazy-loaded). */
export async function saveStudioDocument(filePath, doc) {
  if (!IS_NODE) {
    throw new Error('saveStudioDocument() requires a Node.js runtime');
  }
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('saveStudioDocument: filePath must be a non-empty string');
  }
  const check = validateStudioDocument(doc);
  if (!check.ok) {
    throw new RangeError(`saveStudioDocument: invalid studio document: ${check.errors.join('; ')}`);
  }
  const { mkdir, writeFile, rename, unlink } = await import('node:fs/promises');
  const { dirname, resolve } = await import('node:path');
  const abs = resolve(filePath);
  const dir = dirname(abs);
  await mkdir(dir, { recursive: true });
  const tmp = `${abs}.${process.pid}.${Date.now()}.${Math.floor(Math.random() * 1e6)}.tmp`;
  const payload = `${JSON.stringify(check.normalized, null, 2)}\n`;
  try {
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, abs);
  } catch (err) {
    try {
      await unlink(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  return abs;
}

// ── Scene Lookup & Frame-Pure Override Helpers ───────────────────────────────

function collectFigures(built, scene) {
  const byName = new Map();
  const addFig = (fig, fallbackKey = null) => {
    if (!fig || typeof fig !== 'object' || !fig.root) return;
    if (fig.name) byName.set(fig.name, fig);
    if (fig.root?.name) byName.set(fig.root.name, fig);
    if (fallbackKey && !byName.has(fallbackKey)) byName.set(fallbackKey, fig);
  };
  if (built?.figures) {
    if (Array.isArray(built.figures)) {
      built.figures.forEach((f) => addFig(f));
    } else if (typeof built.figures === 'object') {
      for (const [k, f] of Object.entries(built.figures)) addFig(f, k);
    }
  }
  if (Array.isArray(built?.players)) {
    for (const p of built.players) addFig(p?.figure || p);
  }
  if (scene) {
    scene.traverse((obj) => {
      if (obj.userData?.figure) addFig(obj.userData.figure, obj.name);
    });
  }
  return byName;
}

function findObjectByName(scene, worlds, name) {
  if (scene) {
    const direct = scene.getObjectByName(name);
    if (direct) return direct;
  }
  if (Array.isArray(worlds)) {
    for (const w of worlds) {
      if (w?.root) {
        const hit = w.root.getObjectByName(name);
        if (hit) return hit;
      }
    }
  }
  return null;
}

function collectMatchingMaterials(scene, name) {
  const found = [];
  const seen = new Set();
  const pushMat = (m) => {
    if (m && typeof m === 'object' && !seen.has(m)) {
      seen.add(m);
      found.push(m);
    }
  };
  const visit = (obj, inheritedMatch) => {
    const matched = inheritedMatch || obj.name === name;
    if (obj.isMesh && obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (matched || m?.name === name) pushMat(m);
      }
    }
    for (const child of obj.children) visit(child, matched);
  };
  if (scene) visit(scene, false);
  return found;
}

function applyLightOverrides(baseState, lightDoc) {
  if (!baseState || !lightDoc) return baseState;
  const moodPreset = lightDoc.mood ? resolveMoodPreset(lightDoc.mood) : null;

  const hemi = moodPreset
    ? {
        sky: moodPreset.hemi.sky.slice(),
        ground: moodPreset.hemi.ground.slice(),
        intensity: moodPreset.hemi.intensity,
      }
    : {
        sky: baseState.hemi.sky.slice(),
        ground: baseState.hemi.ground.slice(),
        intensity: baseState.hemi.intensity,
      };

  const baseDir0 = baseState.dirs?.[0] || { color: [1, 1, 1], intensity: 1, dir: [0, 1, 0] };
  const baseDir1 = baseState.dirs?.[1] || { color: [1, 1, 1], intensity: 0.3, dir: [0, 1, 0] };

  const dir0 = moodPreset
    ? {
        color: moodPreset.key.color.slice(),
        intensity: moodPreset.key.intensity,
        dir: moodPreset.key.dir.slice(),
      }
    : {
        color: baseDir0.color.slice(),
        intensity: baseDir0.intensity,
        dir: baseDir0.dir.slice(),
      };

  const dir1 = moodPreset
    ? {
        color: moodPreset.fill.color.slice(),
        intensity: moodPreset.fill.intensity,
        dir: moodPreset.fill.dir.slice(),
      }
    : {
        color: baseDir1.color.slice(),
        intensity: baseDir1.intensity,
        dir: baseDir1.dir.slice(),
      };

  if (lightDoc.sunElevation !== undefined || lightDoc.sunAzimuth !== undefined) {
    const cur = dir0.dir;
    const curLen = Math.hypot(cur[0], cur[1], cur[2]) || 1;
    const curEl = Math.asin(clamp(cur[1] / curLen, -1, 1)) / DEG;
    const curAz = Math.atan2(cur[0], cur[2]) / DEG;
    const el = (lightDoc.sunElevation ?? curEl) * DEG;
    const az = (lightDoc.sunAzimuth ?? curAz) * DEG;
    const cEl = Math.cos(el);
    dir0.dir = [cEl * Math.sin(az), Math.sin(el), cEl * Math.cos(az)];
  }

  if (lightDoc.keyIntensity !== undefined) dir0.intensity = lightDoc.keyIntensity;
  if (lightDoc.hemiIntensity !== undefined) hemi.intensity = lightDoc.hemiIntensity;

  const exposure = lightDoc.exposure !== undefined ? lightDoc.exposure : 1.0;
  const scaleIntensity = exposure !== 1.0;

  if (scaleIntensity) {
    hemi.intensity *= exposure;
    dir0.intensity *= exposure;
    dir1.intensity *= exposure;
  }

  const points = (baseState.points || []).map((p) => (
    scaleIntensity ? { ...p, intensity: p.intensity * exposure } : p
  ));
  const spots = (baseState.spots || []).map((s) => (
    scaleIntensity ? { ...s, intensity: s.intensity * exposure } : s
  ));

  return {
    ...baseState,
    mood: moodPreset ? moodPreset.label : baseState.mood,
    hemi,
    dirs: [dir0, dir1],
    points,
    spots,
  };
}

function resolveCameraOverrideForFrame(doc, frame) {
  let override = null;
  if (isPlainObject(doc.camera)) {
    override = { ...doc.camera };
  }
  if (Array.isArray(doc.shots) && doc.shots.length > 0) {
    for (let i = 0; i < doc.shots.length; i++) {
      const s = doc.shots[i];
      const start = s.startFrame ?? -Infinity;
      const end = s.endFrame ?? Infinity;
      if (frame >= start && frame < end) {
        override = override ? { ...override, ...s } : { ...s };
        break;
      }
    }
  }
  return override;
}

/**
 * Applies a `<scene>.studio.json` override document to a built scene or director.
 *
 * Non-mutating when `doc` is null/empty (returns `{ applied: false, summary, restore }`
 * immediately for 100% bit-identical digests).
 *
 * When non-empty, wraps world updates, lighting, `director.evaluate`, and
 * `director.signature` cleanly so every frame evaluates purely from rest state +
 * authored state + document overrides (Forward === Reverse === Shuffled seek order)
 * and `restore()` reverts all changes cleanly.
 */
export function applyDocument(built, doc) {
  const emptySummary = Object.freeze({
    objects: 0,
    light: false,
    materials: 0,
    camera: false,
    shots: 0,
    poseOffsets: 0,
  });

  if (!built || typeof built !== 'object') {
    throw new TypeError('applyDocument: built scene or director object is required');
  }
  const director = built.director && typeof built.director.evaluate === 'function' ? built.director : built;
  if (!director || typeof director.evaluate !== 'function') {
    throw new TypeError('applyDocument: expected built scene with director.evaluate()');
  }

  // If a previous document is active on this director, restore it first so Tier-1 edits never compound.
  if (typeof director.__studioDocumentRestore === 'function') {
    director.__studioDocumentRestore();
  }

  if (!doc || isEmptyDocument(doc)) {
    return {
      applied: false,
      summary: emptySummary,
      restore() {},
    };
  }

  const check = validateStudioDocument(doc);
  if (!check.ok) {
    throw new RangeError(`applyDocument: invalid studio document: ${check.errors.join('; ')}`);
  }
  const normalized = check.normalized;

  const scene = director.scene;
  const worlds = Array.isArray(director.worlds) ? director.worlds : [];
  const origEvaluate = director.evaluate;
  const origSignature = director.signature;

  // 1. Snapshot & bind object placement overrides.
  const objectEntries = [];
  for (const [name, spec] of Object.entries(normalized.objects)) {
    const obj = findObjectByName(scene, worlds, name);
    if (!obj) continue;
    objectEntries.push({
      name,
      obj,
      spec,
      base: {
        px: obj.position.x,
        py: obj.position.y,
        pz: obj.position.z,
        rx: obj.rotation.x,
        ry: obj.rotation.y,
        rz: obj.rotation.z,
        sx: obj.scale.x,
        sy: obj.scale.y,
        sz: obj.scale.z,
        visible: obj.visible,
      },
    });
  }

  // 2. Snapshot & apply material overrides immediately (and keep snapshots for restore).
  const materialEntries = [];
  const seenMats = new Set();
  for (const [name, spec] of Object.entries(normalized.materials)) {
    const mats = collectMatchingMaterials(scene, name);
    for (const mat of mats) {
      if (seenMats.has(mat)) continue;
      seenMats.add(mat);
      const base = {
        color: mat.color ? mat.color.clone() : null,
        roughness: mat.roughness,
        metalness: mat.metalness,
      };
      materialEntries.push({ name, mat, spec, base });
      if (spec.color !== undefined && mat.color) {
        if (typeof spec.color === 'string') {
          mat.color.set(spec.color);
        } else {
          mat.color.setRGB(spec.color[0], spec.color[1], spec.color[2]);
        }
      }
      if (spec.roughness !== undefined && 'roughness' in mat) mat.roughness = spec.roughness;
      if (spec.metalness !== undefined && 'metalness' in mat) mat.metalness = spec.metalness;
      mat.needsUpdate = true;
    }
  }

  // 3. Snapshot & bind figure pose offset layers.
  const figureMap = collectFigures(built, scene);
  const poseEntries = [];
  for (const [figName, rawLayers] of Object.entries(normalized.poseOffsets)) {
    const figure = figureMap.get(figName);
    if (!figure) continue;
    const layers = Array.isArray(rawLayers) ? rawLayers : [rawLayers];
    if (!layers.length) continue;
    poseEntries.push({
      name: figName,
      figure,
      layers,
      basePose: figure.pose ? clonePose(figure.pose) : null,
      baseBones: {
        hips: figure.hips ? [figure.hips.rotation.x, figure.hips.rotation.y, figure.hips.rotation.z] : null,
        lumbar: figure.lumbar ? [figure.lumbar.rotation.x, figure.lumbar.rotation.y, figure.lumbar.rotation.z] : null,
        thoracic: figure.thoracic ? [figure.thoracic.rotation.x, figure.thoracic.rotation.y, figure.thoracic.rotation.z] : null,
        cervical: figure.cervical ? [figure.cervical.rotation.x, figure.cervical.rotation.y, figure.cervical.rotation.z] : null,
        head: figure.head ? [figure.head.rotation.x, figure.head.rotation.y, figure.head.rotation.z] : null,
      },
    });
  }

  const hasLightOverride = Object.keys(normalized.light).some(
    (k) => normalized.light[k] !== undefined && normalized.light[k] !== null,
  );
  const hasCameraOverride = Boolean(normalized.camera) || normalized.shots.length > 0;

  // 4. Wrap world.update and world.lighting cleanly.
  const wrappedWorlds = worlds.map((world) => {
    const origUpdate = world.update;
    const origLighting = world.lighting;

    world.update = (ctx) => {
      // Restore base transforms before authored update so static props never accumulate offsets.
      for (let i = 0; i < objectEntries.length; i++) {
        const { obj, base } = objectEntries[i];
        obj.position.set(base.px, base.py, base.pz);
        obj.rotation.set(base.rx, base.ry, base.rz);
        obj.scale.set(base.sx, base.sy, base.sz);
        obj.visible = base.visible;
      }
      for (let i = 0; i < poseEntries.length; i++) {
        const { figure, basePose, baseBones } = poseEntries[i];
        if (basePose && typeof figure.applyPose === 'function') {
          figure.applyPose(basePose);
        } else {
          if (figure.hips && baseBones.hips) figure.hips.rotation.set(...baseBones.hips);
          if (figure.lumbar && baseBones.lumbar) figure.lumbar.rotation.set(...baseBones.lumbar);
          if (figure.thoracic && baseBones.thoracic) figure.thoracic.rotation.set(...baseBones.thoracic);
          if (figure.cervical && baseBones.cervical) figure.cervical.rotation.set(...baseBones.cervical);
          if (figure.head && baseBones.head) figure.head.rotation.set(...baseBones.head);
        }
      }

      const updateRes = typeof origUpdate === 'function' ? origUpdate(ctx) : undefined;
      const frame = ctx?.frame ?? 0;

      // Apply eased additive pose offsets purely from `frame`.
      for (let i = 0; i < poseEntries.length; i++) {
        const { figure, layers } = poseEntries[i];
        let pelvisYaw = 0;
        let torsoPitch = 0;
        let torsoYaw = 0;
        let torsoRoll = 0;
        let headYaw = 0;
        let headPitch = 0;
        let headRoll = 0;
        let anyWeight = false;

        for (let j = 0; j < layers.length; j++) {
          const layer = layers[j];
          const w = evalLayerWeight(frame, layer);
          if (w <= 0) continue;
          anyWeight = true;
          if (layer.pelvisYaw) pelvisYaw += layer.pelvisYaw * w;
          if (layer.torsoPitch) torsoPitch += layer.torsoPitch * w;
          if (layer.torsoYaw) torsoYaw += layer.torsoYaw * w;
          if (layer.torsoRoll) torsoRoll += layer.torsoRoll * w;
          if (layer.headYaw) headYaw += layer.headYaw * w;
          if (layer.headPitch) headPitch += layer.headPitch * w;
          if (layer.headRoll) headRoll += layer.headRoll * w;
        }

        if (!anyWeight) continue;

        if (figure.pose && typeof figure.applyPose === 'function') {
          const nextPose = clonePose(figure.pose);
          nextPose.hips.yaw = (nextPose.hips.yaw || 0) + pelvisYaw;
          nextPose.spine.pitch = (nextPose.spine.pitch || 0) + torsoPitch;
          nextPose.spine.yaw = (nextPose.spine.yaw || 0) + torsoYaw;
          nextPose.spine.roll = (nextPose.spine.roll || 0) + torsoRoll;
          if (nextPose.spineDistribution) {
            const sd = nextPose.spineDistribution;
            sd.lumbar.pitch = (sd.lumbar.pitch || 0) + torsoPitch * 0.42;
            sd.lumbar.yaw = (sd.lumbar.yaw || 0) + torsoYaw * 0.42;
            sd.lumbar.roll = (sd.lumbar.roll || 0) + torsoRoll * 0.42;
            sd.thoracic.pitch = (sd.thoracic.pitch || 0) + torsoPitch * 0.46;
            sd.thoracic.yaw = (sd.thoracic.yaw || 0) + torsoYaw * 0.46;
            sd.thoracic.roll = (sd.thoracic.roll || 0) + torsoRoll * 0.46;
            sd.cervical.pitch = (sd.cervical.pitch || 0) + torsoPitch * 0.12;
            sd.cervical.yaw = (sd.cervical.yaw || 0) + torsoYaw * 0.12;
            sd.cervical.roll = (sd.cervical.roll || 0) + torsoRoll * 0.12;
          }
          nextPose.head.yaw = (nextPose.head.yaw || 0) + headYaw;
          nextPose.head.pitch = (nextPose.head.pitch || 0) + headPitch;
          nextPose.head.roll = (nextPose.head.roll || 0) + headRoll;
          figure.applyPose(nextPose);
        } else {
          if (figure.hips) figure.hips.rotation.y += pelvisYaw;
          if (figure.lumbar) {
            figure.lumbar.rotation.x += torsoPitch * 0.45;
            figure.lumbar.rotation.y += torsoYaw * 0.45;
            figure.lumbar.rotation.z += torsoRoll * 0.45;
          }
          if (figure.thoracic) {
            figure.thoracic.rotation.x += torsoPitch * 0.55;
            figure.thoracic.rotation.y += torsoYaw * 0.55;
            figure.thoracic.rotation.z += torsoRoll * 0.55;
          }
          if (figure.head) {
            figure.head.rotation.y += headYaw;
            figure.head.rotation.x += headPitch;
            figure.head.rotation.z += headRoll;
          }
        }
      }

      // Apply relative object placement offsets AFTER pose offsets so figure root overrides stack cleanly.
      for (let i = 0; i < objectEntries.length; i++) {
        const { obj, spec } = objectEntries[i];
        if (spec.pos) {
          obj.position.x += spec.pos[0];
          obj.position.y += spec.pos[1];
          obj.position.z += spec.pos[2];
        }
        if (spec.yaw !== undefined) {
          obj.rotation.y += spec.yaw;
        }
        if (spec.scale !== undefined) {
          if (Array.isArray(spec.scale)) {
            obj.scale.set(
              obj.scale.x * spec.scale[0],
              obj.scale.y * spec.scale[1],
              obj.scale.z * spec.scale[2],
            );
          } else {
            obj.scale.multiplyScalar(spec.scale);
          }
        }
        if (spec.visible !== undefined) {
          obj.visible = spec.visible;
        }
      }

      return updateRes;
    };

    if (hasLightOverride && typeof origLighting === 'function') {
      world.lighting = (ctx) => applyLightOverrides(origLighting(ctx), normalized.light);
    }

    return { world, origUpdate, origLighting };
  });

  // 5. Wrap director.evaluate & director.signature so camera/shot overrides apply everywhere identically.
  const origCameraFov = director.camera && 'fov' in director.camera ? director.camera.fov : null;

  const wrappedEvaluate = (frameRaw, opts) => {
    const res = origEvaluate(frameRaw, opts);
    if (hasCameraOverride && res?.camSpec) {
      const camOv = resolveCameraOverrideForFrame(normalized, res.frame);
      if (camOv) {
        const merged = {
          ...res.camSpec,
          ...(camOv.azimuth !== undefined ? { azimuth: camOv.azimuth } : {}),
          ...(camOv.elevation !== undefined ? { elevation: camOv.elevation } : {}),
          ...(camOv.halfHeight !== undefined ? { halfHeight: camOv.halfHeight } : {}),
          ...(camOv.target !== undefined ? { target: camOv.target.slice() } : {}),
          ...(camOv.distance !== undefined ? { distance: camOv.distance } : {}),
          ...(camOv.shiftX !== undefined ? { shiftX: camOv.shiftX } : {}),
          ...(camOv.fov !== undefined ? { fov: camOv.fov } : {}),
        };
        applyCamSpec(director.camera, merged, director.aspect);
        if (camOv.fov !== undefined && director.camera?.isPerspectiveCamera) {
          director.camera.fov = camOv.fov;
          director.camera.updateProjectionMatrix();
        }
        res.camSpec = merged;
        if (camOv.target !== undefined && director.rig && res.world?.lighting) {
          director.rig.apply(res.world.lighting(res.ctx), { focus: merged.target, tLocal: res.ctx.tLocal });
        }
      }
    }
    return res;
  };

  const wrappedSignature = (frame) => {
    if (frame !== undefined) wrappedEvaluate(frame);
    return origSignature();
  };

  director.evaluate = wrappedEvaluate;
  if (typeof origSignature === 'function') {
    director.signature = wrappedSignature;
  }

  let restored = false;
  function restore() {
    if (restored) return;
    restored = true;

    for (let i = 0; i < wrappedWorlds.length; i++) {
      const { world, origUpdate, origLighting } = wrappedWorlds[i];
      world.update = origUpdate;
      world.lighting = origLighting;
    }

    director.evaluate = origEvaluate;
    if (typeof origSignature === 'function') {
      director.signature = origSignature;
    }
    if (director.__studioDocumentRestore === restore) {
      delete director.__studioDocumentRestore;
    }

    for (let i = 0; i < objectEntries.length; i++) {
      const { obj, base } = objectEntries[i];
      obj.position.set(base.px, base.py, base.pz);
      obj.rotation.set(base.rx, base.ry, base.rz);
      obj.scale.set(base.sx, base.sy, base.sz);
      obj.visible = base.visible;
    }

    for (let i = 0; i < materialEntries.length; i++) {
      const { mat, base } = materialEntries[i];
      if (base.color && mat.color) mat.color.copy(base.color);
      if (base.roughness !== undefined && 'roughness' in mat) mat.roughness = base.roughness;
      if (base.metalness !== undefined && 'metalness' in mat) mat.metalness = base.metalness;
      mat.needsUpdate = true;
    }

    for (let i = 0; i < poseEntries.length; i++) {
      const { figure, basePose, baseBones } = poseEntries[i];
      if (basePose && typeof figure.applyPose === 'function') {
        figure.applyPose(basePose);
      } else {
        if (figure.hips && baseBones.hips) figure.hips.rotation.set(...baseBones.hips);
        if (figure.lumbar && baseBones.lumbar) figure.lumbar.rotation.set(...baseBones.lumbar);
        if (figure.thoracic && baseBones.thoracic) figure.thoracic.rotation.set(...baseBones.thoracic);
        if (figure.cervical && baseBones.cervical) figure.cervical.rotation.set(...baseBones.cervical);
        if (figure.head && baseBones.head) figure.head.rotation.set(...baseBones.head);
      }
    }

    if (origCameraFov !== null && director.camera && 'fov' in director.camera) {
      director.camera.fov = origCameraFov;
      director.camera.updateProjectionMatrix();
    }

    if (scene) scene.updateMatrixWorld(true);
  }

  director.__studioDocumentRestore = restore;

  const summary = Object.freeze({
    objects: objectEntries.length,
    light: hasLightOverride,
    materials: materialEntries.length,
    camera: Boolean(normalized.camera),
    shots: normalized.shots.length,
    poseOffsets: poseEntries.length,
  });

  return {
    applied: true,
    summary,
    restore,
  };
}

export default applyDocument;
