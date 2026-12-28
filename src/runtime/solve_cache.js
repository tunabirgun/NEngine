/**
 * NEngine Deterministic Content-Addressed Solve Cache
 *
 * Caches expensive pure planning solves (`solveCanonicalSeatedLap`, standing rest-hand
 * placement, `comfortSpin`, and unpressed `armDepth`) keyed by
 * `{ version, solver, figureSig, garmentSig, inputHash }`.
 *
 * Every numeric input is hashed as exact IEEE-754 float64 bit patterns (`-0` folded to `+0`)
 * across four independent 32-bit mixing lanes (128-bit digest), so any change to figure
 * dimensions, garment cut/stiffness, active seat geometry, or input pose invalidates the key.
 */

export const SOLVE_CACHE_VERSION = 'nengine-solve-v1';

const _garmentCuts = new WeakMap();

/** Records a figure's continuous-garment cut metadata for signature hashing (called by `hanging_cloth.js`). */
export function recordGarmentCut(figure, cutInfo) {
  if (figure && typeof figure === 'object') _garmentCuts.set(figure, cutInfo);
}

/** Fast 128-bit deterministic IEEE-754 float64 word hasher (zero external dependencies). */
export function createHasher() {
  let h0 = 0x9e3779b9 | 0;
  let h1 = 0x85ebca6b | 0;
  let h2 = 0xc2b2ae35 | 0;
  let h3 = 0x27d4eb2f | 0;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);

  const step = (w) => {
    h0 = Math.imul(h0 ^ w, 0x01000193); h0 ^= h0 >>> 15;
    h1 = Math.imul(h1 ^ (w + 0x9e3779b9), 0x5bd1e995); h1 ^= h1 >>> 13;
    h2 = Math.imul(h2 ^ (w ^ (h0 >>> 7)), 0x1b873593); h2 ^= h2 >>> 16;
    h3 = Math.imul(h3 ^ (w + (h1 >>> 5)), 0x85ebca6b); h3 ^= h3 >>> 14;
  };

  const mixNum = (v) => {
    if (Number.isNaN(v)) { step(0x7ff80000); step(0); return; }
    f64[0] = v === 0 ? 0 : v;
    step(u32[0]);
    step(u32[1]);
  };
  const mixBool = (v) => step(v ? 0x51a7b3c9 : 0x12345678);
  const mixStr = (s) => {
    const str = String(s);
    step(0x53545200 ^ str.length);
    for (let i = 0; i < str.length; i++) step(str.charCodeAt(i));
  };
  const mixArray = (arr) => {
    step(0x41525200 ^ arr.length);
    for (let i = 0; i < arr.length; i++) mixNum(arr[i]);
  };
  const mixValue = (val) => {
    if (val === null) { step(0x4e554c4c); return; }
    if (val === undefined) { step(0x554e4446); return; }
    const t = typeof val;
    if (t === 'number') { step(0x4e554d01); mixNum(val); return; }
    if (t === 'boolean') { step(0x424f4f4c); mixBool(val); return; }
    if (t === 'string') { mixStr(val); return; }
    if (ArrayBuffer.isView(val)) { mixArray(val); return; }
    if (Array.isArray(val)) {
      step(0x4c535400 ^ val.length);
      for (let i = 0; i < val.length; i++) mixValue(val[i]);
      return;
    }
    if (t === 'object') {
      const keys = Object.keys(val).sort();
      step(0x4f424a00 ^ keys.length);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        mixStr(k);
        mixValue(val[k]);
      }
      return;
    }
    mixStr(String(val));
  };

  return {
    step,
    mixNum,
    mixBool,
    mixStr,
    mixArray,
    mixValue,
    hex: () =>
      (h0 >>> 0).toString(16).padStart(8, '0') +
      (h1 >>> 0).toString(16).padStart(8, '0') +
      (h2 >>> 0).toString(16).padStart(8, '0') +
      (h3 >>> 0).toString(16).padStart(8, '0'),
  };
}

function isIdentityMat4(el) {
  return (
    el[0] === 1 && el[1] === 0 && el[2] === 0 && el[3] === 0 &&
    el[4] === 0 && el[5] === 1 && el[6] === 0 && el[7] === 0 &&
    el[8] === 0 && el[9] === 0 && el[10] === 1 && el[11] === 0 &&
    el[12] === 0 && el[13] === 0 && el[14] === 0 && el[15] === 1
  );
}

function mixVec3(h, v) {
  if (!v) { h.step(0x56330000); return; }
  h.mixNum(v.x); h.mixNum(v.y); h.mixNum(v.z);
}

function mixBBox(h, box) {
  if (!box) { h.step(0x42420000); return; }
  mixVec3(h, box.min); mixVec3(h, box.max);
}

/** Mixes any seat in `figure.seats` whose bounds match a reference hip point (or all seats if `refHip === true`). */
export function mixActiveSeats(h, figure, refHip = null) {
  if (!figure?.seats?.size) { h.step(0x53454154); return; }
  const entries = [];
  for (const [node, s] of figure.seats) {
    if (node.matrixWorldNeedsUpdate) node.updateWorldMatrix(true, false);
    const m = node.matrixWorld?.elements;
    const f = s.from?.elements;
    if (Array.isArray(refHip) && m && f) {
      // Quick world-space distance guard matching `seat_rest.js` bounds (expanded safely for any orientation).
      const sx = m[12] + f[12], sy = m[13] + f[13], sz = m[14] + f[14];
      const span = Math.max(s.halfW || 0, Math.abs(s.rear || 0), Math.abs(s.front || 0)) + 1.2;
      if (Math.abs(refHip[0] - sx) > span || Math.abs(refHip[2] - sz) > span || Math.abs(refHip[1] - (sy + (s.y || 0))) > 1.2) continue;
    }
    entries.push({ m, f, s });
  }
  h.step(0x53540000 ^ entries.length);
  for (let i = 0; i < entries.length; i++) {
    const { m, f, s } = entries[i];
    if (m) h.mixArray(m);
    if (f) h.mixArray(f);
    h.mixNum(s.y ?? 0); h.mixNum(s.halfW ?? 0); h.mixNum(s.rear ?? 0); h.mixNum(s.front ?? 0);
    h.mixBool(Boolean(s.hasBack));
    if (s.topGrid) {
      h.mixNum(s.nx ?? 0); h.mixNum(s.topNZ ?? 0); h.mixNum(s.x0 ?? 0); h.mixNum(s.topZ0 ?? 0);
      h.mixNum(s.cell ?? 0); h.mixNum(s.topMax ?? 0);
      h.mixArray(s.topGrid);
    }
    if (s.hasBack && s.backGrid) {
      h.mixNum(s.low ?? 0); h.mixNum(s.backNB ?? 0); h.mixNum(s.backMax ?? 0);
      h.mixArray(s.backGrid);
    }
  }
}

/** Deterministic signature of a figure's body proportions, limb/hand geometry, parent transform, and active seats. */
export function computeFigureSignature(figure, { seatRefHip = null } = {}) {
  const h = createHasher();
  if (!figure) return h.hex();
  h.mixNum(figure.scale ?? 1);
  h.mixNum(figure.build ?? 1);
  h.mixNum(figure.standingSwivel ?? 0);
  if (figure.dims) {
    const d = figure.dims;
    h.mixBool(Boolean(d.articulated));
    for (const k of ['scale', 'height', 'hipStand', 'hipRest', 'legStand', 'ankle', 'stance', 'seatDrop', 'legReach', 'armReach', 'shoulderHeight', 'shoulderX', 'headHeight']) {
      h.mixNum(d[k] ?? 0);
    }
  }
  for (const bone of [figure.lumbar, figure.thoracic, figure.cervical, figure.head]) {
    mixVec3(h, bone?.position);
  }
  for (const limb of figure.arms || []) {
    h.mixNum(limb.l1 ?? 0); h.mixNum(limb.l2 ?? 0); h.mixNum(limb.side ?? 0);
    mixVec3(h, limb.start?.position);
    h.mixBool(Boolean(limb.a?.visible)); h.mixBool(Boolean(limb.b?.visible));
    mixBBox(h, limb.a?.geometry?.boundingBox);
    mixBBox(h, limb.b?.geometry?.boundingBox);
  }
  for (const limb of figure.legs || []) {
    h.mixNum(limb.l1 ?? 0); h.mixNum(limb.l2 ?? 0); h.mixNum(limb.side ?? 0);
    mixVec3(h, limb.start?.position);
    h.mixBool(Boolean(limb.a?.visible)); h.mixBool(Boolean(limb.b?.visible));
    mixBBox(h, limb.a?.geometry?.boundingBox);
  }
  for (const hand of figure.hands || []) {
    h.mixBool(Boolean(hand?.articulated));
    h.mixNum(hand?.side ?? 0);
    h.mixValue(hand?.contact ?? null);
    h.mixValue(hand?.form ?? null);
    h.mixNum(hand?.mitt?.geometry?.attributes?.position?.count ?? 0);
    h.mixBool(Boolean(hand?.thumb));
  }
  const parentMat = figure.root?.parent?.matrixWorld?.elements;
  if (parentMat && !isIdentityMat4(parentMat)) h.mixArray(parentMat);
  else h.step(0x4944454e);
  if (seatRefHip !== null) mixActiveSeats(h, figure, seatRefHip);
  return h.hex();
}

/** Deterministic signature of a figure's clothing cut, fabric stiffness, apron/lapel/button layout, and leg recut. */
export function computeGarmentSignature(figure) {
  const h = createHasher();
  if (!figure) return h.hex();
  h.mixBool(Boolean(figure.garments));
  const cut = _garmentCuts.get(figure);
  if (cut) {
    h.step(0x43555401);
    h.mixNum(cut.hem); h.mixNum(cut.collar); h.mixNum(cut.rows); h.mixNum(cut.columns);
    h.mixNum(cut.flare); h.mixNum(cut.spare);
    h.mixValue(cut.open); h.mixStr(cut.cloth ?? '');
    const sheets = cut.sheets || [];
    h.step(0x53480000 ^ sheets.length);
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      h.mixNum(s.first); h.mixNum(s.count); h.mixNum(s.step); h.mixNum(s.M);
      h.mixNum(s.extra ?? 0); h.mixNum(s.turn ?? 0); h.mixNum(s.folds ?? 0);
      h.mixArray(s.angle); h.mixArray(s.lift); h.mixArray(s.x); h.mixArray(s.z);
    }
  }
  const prefix = figure.name || '';
  if (figure.garments?.parts) {
    const parts = figure.garments.parts;
    h.step(0x50540000 ^ parts.length);
    for (let i = 0; i < parts.length; i++) {
      const m = parts[i];
      const suffix = prefix && m.name?.startsWith(prefix) ? m.name.slice(prefix.length) : (m.name || '');
      h.mixStr(suffix);
      h.mixBool(Boolean(m.visible));
      h.mixStr(m.material?.userData?.cloth ?? '');
      h.mixNum(m.geometry?.attributes?.position?.count ?? 0);
      h.mixNum(m.geometry?.index?.count ?? 0);
      const uv = m.geometry?.attributes?.uv?.array;
      if (uv) h.mixArray(uv);
    }
  } else if (figure.panels) {
    const keys = Object.keys(figure.panels).sort();
    h.step(0x504e0000 ^ keys.length);
    for (let i = 0; i < keys.length; i++) {
      const panel = figure.panels[keys[i]];
      h.mixStr(keys[i]);
      h.mixBool(Boolean(panel?.visible));
      if (panel?.children) {
        for (let j = 0; j < panel.children.length; j++) {
          h.mixNum(panel.children[j].geometry?.attributes?.position?.count ?? 0);
        }
      }
    }
  }
  const legTubes = figure.garments?._legTubes;
  if (legTubes?.length) {
    h.step(0x4c540000 ^ legTubes.length);
    const probes = [0, 0.25, 0.5, 0.8, 1.0, 1.25, 1.6, 1.88, 2.0];
    for (let i = 0; i < legTubes.length; i++) {
      for (let j = 0; j < probes.length; j++) h.mixNum(legTubes[i].drawnWidth(probes[j]));
    }
  }
  if (figure.footwear) {
    h.mixStr(figure.footwear.kind ?? '');
    h.mixValue(figure.footwear.legCut ?? null);
  }
  if (figure.body?.children) {
    let buttons = 0;
    for (let i = 0; i < figure.body.children.length; i++) {
      if (figure.body.children[i].name?.endsWith('.button')) buttons++;
    }
    h.mixNum(buttons);
  }
  return h.hex();
}

/** Deterministic content hash for arbitrary plain solver inputs (poses, targets, options). */
export function hashSolveInput(value) {
  const h = createHasher();
  h.mixValue(value);
  return h.hex();
}

/** Formats the canonical content-addressed cache key `{ version, solver, figureSig, garmentSig, inputHash }`. */
export function formatSolveCacheKey({ version = SOLVE_CACHE_VERSION, solver, figureSig, garmentSig, inputHash }) {
  if (!solver || typeof solver !== 'string') throw new TypeError('solveCache: solver name must be a non-empty string');
  return `${version}|${solver}|${figureSig ?? ''}|${garmentSig ?? ''}|${inputHash ?? ''}`;
}

/**
 * Creates a deterministic, content-addressed solve cache with LRU eviction and JSON persistence.
 */
export function createSolveCache({ version = SOLVE_CACHE_VERSION, maxEntries = 32768, maxEphemeral = 131072, enabled = true } = {}) {
  const store = new Map();
  const ephemeral = new Map();
  let isEnabled = Boolean(enabled);
  let hits = 0;
  let misses = 0;

  const resolveKey = (keyOrParts) => (
    typeof keyOrParts === 'string'
      ? keyOrParts
      : formatSolveCacheKey({ version, ...keyOrParts })
  );

  return {
    version,
    keyOf: resolveKey,
    isEnabled: () => isEnabled,
    setEnabled(flag) {
      isEnabled = Boolean(flag);
      return isEnabled;
    },
    has(keyOrParts, { ephemeral: isEph = false } = {}) {
      if (!isEnabled) return false;
      const map = isEph ? ephemeral : store;
      return map.has(resolveKey(keyOrParts));
    },
    get(keyOrParts, { ephemeral: isEph = false } = {}) {
      if (!isEnabled) return undefined;
      const map = isEph ? ephemeral : store;
      const k = resolveKey(keyOrParts);
      if (!map.has(k)) {
        misses++;
        return undefined;
      }
      const val = map.get(k);
      if (!isEph) {
        // Refresh insertion order for LRU eviction on persistent entries.
        map.delete(k);
        map.set(k, val);
      }
      hits++;
      return val;
    },
    set(keyOrParts, value, { ephemeral: isEph = false } = {}) {
      if (!isEnabled) return false;
      const map = isEph ? ephemeral : store;
      const cap = isEph ? maxEphemeral : maxEntries;
      const k = resolveKey(keyOrParts);
      if (!isEph && map.has(k)) map.delete(k);
      map.set(k, value);
      while (map.size > cap) {
        const oldest = map.keys().next().value;
        map.delete(oldest);
      }
      return true;
    },
    clear() {
      store.clear();
      ephemeral.clear();
      hits = 0;
      misses = 0;
    },
    stats: () => ({
      version,
      enabled: isEnabled,
      size: store.size,
      ephemeralSize: ephemeral.size,
      maxEntries,
      maxEphemeral,
      hits,
      misses,
    }),
    toJSON() {
      return {
        version,
        entries: Array.from(store.entries()),
      };
    },
    fromJSON(data, { replace = false } = {}) {
      const obj = typeof data === 'string' ? JSON.parse(data) : data;
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.entries)) {
        throw new TypeError('solveCache.fromJSON: expected { version, entries: [...] }');
      }
      if (replace) store.clear();
      if (obj.version !== version) {
        return { imported: 0, skipped: obj.entries.length };
      }
      const prefix = `${version}|`;
      let imported = 0;
      let skipped = 0;
      for (let i = 0; i < obj.entries.length; i++) {
        const pair = obj.entries[i];
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !pair[0].startsWith(prefix)) {
          skipped++;
          continue;
        }
        if (store.has(pair[0])) store.delete(pair[0]);
        store.set(pair[0], pair[1]);
        imported++;
        while (store.size > maxEntries) {
          const oldest = store.keys().next().value;
          store.delete(oldest);
        }
      }
      return { imported, skipped };
    },
  };
}

let _globalSolveCache = createSolveCache();

export function getGlobalSolveCache() {
  return _globalSolveCache;
}

export function setGlobalSolveCache(cache) {
  if (!cache || typeof cache.get !== 'function' || typeof cache.set !== 'function' || typeof cache.clear !== 'function') {
    throw new TypeError('setGlobalSolveCache: expected a cache created by createSolveCache()');
  }
  _globalSolveCache = cache;
  return _globalSolveCache;
}

export function clearSolveCache() {
  _globalSolveCache.clear();
}

export function setSolveCacheEnabled(enabled) {
  return _globalSolveCache.setEnabled(enabled);
}

export function exportSolveCacheJSON(cache = _globalSolveCache) {
  return JSON.stringify(cache.toJSON());
}

export function importSolveCacheJSON(json, cache = _globalSolveCache, opts = {}) {
  return cache.fromJSON(json, opts);
}
