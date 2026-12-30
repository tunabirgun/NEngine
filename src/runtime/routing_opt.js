/**
 * NEngine Catalog Routing, Asset Interning & Pure-Boundary Memoization
 *
 * Pure-ESM runtime utilities with zero external dependencies and zero circular
 * imports across subsystems:
 *   - Deterministic O(1) catalog routing (`buildCatalogRegistry`, `resolveCatalog`,
 *     `listCatalogRoutes`, `registerCatalogNamespaces`) with Levenshtein typo hints
 *   - Curated, traversal-safe lazy ESM subpath loader (`CATALOG_SUBPATHS`, `loadCatalogs`)
 *   - Canonical material interner (`createMaterialInterner`) preserving dynamic-material safety
 *   - Procedural geometry interner (`createGeometryInterner`) for repeated mesh parts
 *   - Bounded frame-pure boundary memoizer (`createBoundaryMemoizer`) for motion seams
 */

export const CATALOG_SUBPATHS = Object.freeze({
  '.': '../index.js',
  './themes': '../themes/index.js',
  './runtime': './index.js',
  './routing': './routing_opt.js',
  './core': '../core/index.js',
  './kinematics': '../kinematics/index.js',
  './characters': '../characters/index.js',
  './library': '../library/index.js',
  './physical': '../library/physical.js',
  './softness': '../library/softness.js',
  './soft_press': '../library/soft_press.js',
  './anchors': '../library/anchors.js',
  './validation': '../validation/index.js',
  './capture': '../capture/index.js',
  './audio': '../audio/index.js',
  'characters/body_motion': '../characters/body_motion.js',
  'library/architecture': '../library/architecture.js',
  'library/furniture': '../library/furniture.js',
  'library/seating': '../library/seating.js',
  'library/props': '../library/props.js',
  'library/instruments': '../library/instruments.js',
  'library/organics': '../library/organics.js',
  'library/mechanisms': '../library/mechanisms.js',
  'library/strings': '../library/strings.js',
  'library/venue': '../library/venue.js',
  'library/hospitality': '../library/hospitality.js',
  'library/screens': '../library/screens.js',
  'library/cleaning': '../library/cleaning.js',
  'library/board_games': '../library/board_games.js',
  'library/sports': '../library/sports.js',
  'library/grooming': '../library/grooming.js',
  'library/footwear': '../library/footwear.js',
  'library/devices': '../library/devices.js',
  'library/written_media': '../library/written_media.js',
  'library/writing_instruments': '../library/writing_instruments.js',
  'library/media_forms': '../library/media_forms.js',
  'library/outdoor': '../library/outdoor.js',
  'library/street_service': '../library/street_service.js',
  'library/courtyard': '../library/courtyard.js',
  'library/drinkware': '../library/drinkware.js',
  'library/cleat_hitch': '../library/cleat_hitch.js',
  'library/double_ended_ferry': '../library/double_ended_ferry.js',
  'library/ferry_emblem': '../library/ferry_emblem.js',
  'library/ferry_pier': '../library/ferry_pier.js',
  'library/ferry_surfaces': '../library/ferry_surfaces.js',
  'library/flags': '../library/flags.js',
  'library/harbour_optics': '../library/harbour_optics.js',
  'library/iett': '../library/iett.js',
  'library/iett_coachwork': '../library/iett_coachwork.js',
  'library/iett_fittings': '../library/iett_fittings.js',
  'library/istanbul_ferries': '../library/istanbul_ferries.js',
  'library/istanbul_fittings': '../library/istanbul_fittings.js',
  'library/karakoy': '../library/karakoy.js',
  'library/karakoy_bookshop': '../library/karakoy_bookshop.js',
  'library/karakoy_cafes': '../library/karakoy_cafes.js',
  'library/karakoy_east': '../library/karakoy_east.js',
  'library/karakoy_hall': '../library/karakoy_hall.js',
  'library/karakoy_interiors': '../library/karakoy_interiors.js',
  'library/karakoy_stalls': '../library/karakoy_stalls.js',
  'library/karakoy_terminal': '../library/karakoy_terminal.js',
  'library/mooring_eye': '../library/mooring_eye.js',
  'library/mooring_line': '../library/mooring_line.js',
  'library/pier_pavilion': '../library/pier_pavilion.js',
  'library/pier_signals': '../library/pier_signals.js',
  'library/road_coachwork': '../library/road_coachwork.js',
  'library/road_transport': '../library/road_transport.js',
  'library/roof_metal': '../library/roof_metal.js',
  'library/sea_surface': '../library/sea_surface.js',
  'library/ship_geometry': '../library/ship_geometry.js',
  'library/ship_wake': '../library/ship_wake.js',
  'library/ships': '../library/ships.js',
  'characters/ferry_cast': '../characters/ferry_cast.js',
  'characters/ferry_dispatch': '../characters/ferry_dispatch.js',
  'characters/ferry_hitch': '../characters/ferry_hitch.js',
  'characters/ferry_lines': '../characters/ferry_lines.js',
  'characters/ferry_passage': '../characters/ferry_passage.js',
  'characters/ferry_seating': '../characters/ferry_seating.js',
  'library/botanical_extended': '../library/botanical_extended.js',
  'library/music_instruments': '../library/music_instruments.js',
  'library/vapor': '../library/vapor.js',
  'library/physical': '../library/physical.js',
  'library/softness': '../library/softness.js',
  'library/softness_table': '../library/softness_table.js',
  'library/soft_press': '../library/soft_press.js',
  'library/anchors': '../library/anchors.js',
  'library/bodies': '../library/bodies.js',
  'library/doors': '../library/doors.js',
  'library/windows': '../library/windows.js',
  'library/wall_controls': '../library/wall_controls.js',
  'library/openings': '../library/openings.js',
  'library/joinery': '../library/joinery.js',
  'library/drapery': '../library/drapery.js',
  'library/glass_light': '../library/glass_light.js',
  'library/operation_guide': '../library/operation_guide.js',
  'library/arch_kit': '../library/arch_kit.js',
  'library/arch_compose': '../library/arch_compose.js',
  'library/element_marks': '../library/element_marks.js',
  'library/weather_elements': '../library/weather_elements.js',
  'library/snow_cover': '../library/snow_cover.js',
  'library/water_elements': '../library/water_elements.js',
  'library/fire_elements': '../library/fire_elements.js',
  'library/ground_elements': '../library/ground_elements.js',
  'library/terrain': '../library/terrain.js',
  'library/artisan_books': '../library/artisan_books.js',
  'library/artisan_tables': '../library/artisan_tables.js',
  'library/bags': '../library/bags.js',
  'library/birds': '../library/birds.js',
  'library/clocks': '../library/clocks.js',
  'library/gothic_study': '../library/gothic_study.js',
  'library/pass_points': '../library/pass_points.js',
  'library/railways': '../library/railways.js',
  'library/sculptures': '../library/sculptures.js',
  'library/surface_craft': '../library/surface_craft.js',
  'library/trains': '../library/trains.js',
  'library/vehicles': '../library/vehicles.js',
  'library/settings_outdoor': '../library/settings_outdoor.js',
  'library/vessels': '../library/vessels.js',
  'library/hanging_lights': '../library/hanging_lights.js',
  'library/sweep': '../library/sweep.js',
  'library/burning': '../library/burning.js',
  'library/smoke': '../library/smoke.js',
  'library/smoking': '../library/smoking.js',
  'library/sticks': '../library/sticks.js',
  'library/settings_indoor': '../library/settings_indoor.js',
  'audio/sound_catalog': '../audio/sound_catalog.js',
  'audio/voice_catalog': '../audio/voice_catalog.js',
  'audio/levels': '../audio/levels.js',
  'audio/placement': '../audio/placement.js',
  'audio/bridge': '../audio/bridge.js',
  'audio/audit': '../audio/audit.js',
  'audio/camera': '../audio/camera.js',
});

const UNSAFE_ROUTE_RE = /(?:^|\/)\.\.(?:\/|$)|\\|^\/|^[a-zA-Z]:|[\0\r\n]/;

function assertSafeRoute(route, fnName) {
  if (typeof route !== 'string' || route.trim().length === 0) {
    throw new TypeError(`${fnName}: route must be a non-empty string`);
  }
  if (UNSAFE_ROUTE_RE.test(route)) {
    throw new RangeError(`${fnName}: unsafe or non-canonical route "${route}"`);
  }
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function closestMatches(query, candidates, limit = 3) {
  const q = query.toLowerCase();
  const scored = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const cl = c.toLowerCase();
    const tail = cl.includes('/') ? cl.slice(cl.lastIndexOf('/') + 1) : cl;
    const qTail = q.includes('/') ? q.slice(q.lastIndexOf('/') + 1) : q;
    const dist = Math.min(levenshtein(q, cl), levenshtein(qTail, tail) + 1);
    scored.push({ route: c, dist });
  }
  scored.sort((x, y) => x.dist - y.dist || x.route.localeCompare(y.route));
  return scored.slice(0, limit).map((s) => s.route);
}

let _defaultRegistry = null;

/**
 * Builds an immutable O(1) lookup registry over all exported `*_CATALOG` tables
 * inside the provided subsystem namespaces (`{ library, characters, core, ... }`).
 */
export function buildCatalogRegistry(namespaces) {
  if (!namespaces || typeof namespaces !== 'object') {
    throw new TypeError('buildCatalogRegistry: namespaces object is required');
  }
  const byRoute = new Map();
  const byShort = new Map();
  const shortAmbiguous = new Set();
  const catalogs = new Map();
  const canonicalRoutes = [];

  const nsNames = Object.keys(namespaces).sort();
  for (let ni = 0; ni < nsNames.length; ni++) {
    const domain = nsNames[ni];
    const mod = namespaces[domain];
    if (!mod || typeof mod !== 'object') continue;

    const exportNames = Object.keys(mod).sort();
    for (let ei = 0; ei < exportNames.length; ei++) {
      const expName = exportNames[ei];
      if (!expName.endsWith('_CATALOG')) continue;
      const table = mod[expName];
      if (!table || typeof table !== 'object') continue;

      const catKey = expName.slice(0, -'_CATALOG'.length).toLowerCase();
      const catRoute = `${domain}/${catKey}`;
      catalogs.set(catRoute, table);
      if (!catalogs.has(catKey)) catalogs.set(catKey, table);

      const entryKeys = Object.keys(table).sort();
      for (let ki = 0; ki < entryKeys.length; ki++) {
        const entryName = entryKeys[ki];
        const value = table[entryName];
        const fullRoute = `${domain}/${catKey}/${entryName}`;
        const shortRoute = `${catKey}/${entryName}`;

        byRoute.set(fullRoute, value);
        canonicalRoutes.push(fullRoute);

        if (byShort.has(shortRoute)) {
          shortAmbiguous.add(shortRoute);
          byShort.delete(shortRoute);
        } else if (!shortAmbiguous.has(shortRoute)) {
          byShort.set(shortRoute, value);
        }
      }
    }
  }

  canonicalRoutes.sort();
  const frozenRoutes = Object.freeze(canonicalRoutes);
  const catalogNames = Object.freeze([...catalogs.keys()].sort());

  return Object.freeze({
    routes: frozenRoutes,
    catalogs: catalogNames,
    resolve(route) {
      assertSafeRoute(route, 'resolveCatalog');
      const key = route.trim();
      if (byRoute.has(key)) return byRoute.get(key);
      if (byShort.has(key)) return byShort.get(key);
      if (catalogs.has(key)) return catalogs.get(key);
      const pool = key.includes('/') ? frozenRoutes : catalogNames;
      const hints = closestMatches(key, pool.length ? pool : frozenRoutes, 3);
      const suffix = hints.length ? ` (did you mean: ${hints.join(', ')}?)` : '';
      throw new RangeError(`resolveCatalog: unknown catalog route "${key}"${suffix}`);
    },
    list(filter = null) {
      if (filter == null || filter === '') return frozenRoutes;
      if (typeof filter !== 'string') {
        throw new TypeError('listCatalogRoutes: filter must be a string or null');
      }
      const f = filter.trim().toLowerCase();
      return Object.freeze(frozenRoutes.filter((r) => r.toLowerCase().startsWith(f) || r.toLowerCase().includes(`/${f}/`)));
    },
  });
}

/**
 * Registers the default subsystem namespaces used by top-level `resolveCatalog`
 * and `listCatalogRoutes`. Called automatically by `src/index.js`.
 */
export function registerCatalogNamespaces(namespaces) {
  _defaultRegistry = buildCatalogRegistry(namespaces);
  return _defaultRegistry;
}

/**
 * Resolves a canonical catalog or factory route (`'library/furniture/createExecutiveDesk'`,
 * `'furniture/createExecutiveDesk'`, or `'library/furniture'`).
 */
export function resolveCatalog(route, namespaces = null) {
  const reg = namespaces ? buildCatalogRegistry(namespaces) : _defaultRegistry;
  if (!reg) {
    throw new Error('resolveCatalog: no catalog namespaces registered; import from NEngine root or pass namespaces');
  }
  return reg.resolve(route);
}

/**
 * Returns the sorted canonical list of registered catalog routes, optionally filtered
 * by domain or catalog prefix (e.g. `'library'`, `'library/furniture'`, `'characters'`).
 */
export function listCatalogRoutes(filter = null, namespaces = null) {
  const reg = namespaces ? buildCatalogRegistry(namespaces) : _defaultRegistry;
  if (!reg) {
    throw new Error('listCatalogRoutes: no catalog namespaces registered; import from NEngine root or pass namespaces');
  }
  return reg.list(filter);
}

const _inflightLoads = new Map();

/**
 * Lazily loads one or more curated NEngine subpaths with concurrent promise
 * deduplication and strict path-traversal rejection.
 */
export async function loadCatalogs(subpaths) {
  const list = Array.isArray(subpaths) ? subpaths : [subpaths];
  if (list.length === 0) {
    throw new RangeError('loadCatalogs: at least one subpath is required');
  }
  const normalized = [];
  for (let i = 0; i < list.length; i++) {
    const sp = list[i];
    if (typeof sp !== 'string' || sp.trim().length === 0) {
      throw new TypeError('loadCatalogs: every subpath must be a non-empty string');
    }
    const key = sp.trim();
    if (!Object.prototype.hasOwnProperty.call(CATALOG_SUBPATHS, key)) {
      const hints = closestMatches(key, Object.keys(CATALOG_SUBPATHS), 3);
      throw new RangeError(
        `loadCatalogs: unknown or disallowed subpath "${key}" (allowed examples: ${hints.join(', ')})`,
      );
    }
    normalized.push(key);
  }

  const loaded = await Promise.all(
    normalized.map((key) => {
      let promise = _inflightLoads.get(key);
      if (!promise) {
        const rel = CATALOG_SUBPATHS[key];
        promise = import(rel).catch((err) => {
          _inflightLoads.delete(key);
          throw err;
        });
        _inflightLoads.set(key, promise);
      }
      return promise;
    }),
  );

  const out = {};
  for (let i = 0; i < normalized.length; i++) {
    out[normalized[i]] = loaded[i];
  }
  return Object.freeze(out);
}

function quant(v, scale = 10000) {
  return Number.isFinite(v) ? Math.round(v * scale) : 'na';
}

function colorKey(c) {
  if (c == null) return 'none';
  if (typeof c === 'number') return `#${(c >>> 0).toString(16).padStart(6, '0')}`;
  if (typeof c === 'string') return c.trim().toLowerCase();
  if (typeof c.getHexString === 'function') return `#${c.getHexString()}`;
  return String(c);
}

function texKey(t) {
  if (!t) return '-';
  return t.uuid || t.name || 'tex';
}

/**
 * Canonical PBR material interner.
 *
 * Shares identical static PBR materials across procedural assets so `bakeStaticGroup`
 * and `createBatchedStaticGroup` merge more geometry into fewer draw calls & PSO buckets.
 *
 * Safety contract:
 *   - `opts.unique === true` always allocates a fresh instance.
 *   - Transparent or emissive materials (`opts.transparent === true` or
 *     `opts.emissiveIntensity > 0`) bypass sharing by default unless `opts.shared === true`,
 *     preventing animated flames, sunbeams, or dimming lamps from cross-coupling.
 */
export function createMaterialInterner({ autoSkipDynamic = true } = {}) {
  const cache = new Map();
  let hits = 0;
  let misses = 0;
  let bypassed = 0;

  function buildKey(color, roughness, metalness, opts) {
    const o = opts || {};
    return [
      colorKey(o.color !== undefined ? o.color : color),
      quant(o.roughness !== undefined ? o.roughness : roughness),
      quant(o.metalness !== undefined ? o.metalness : metalness),
      texKey(o.map),
      texKey(o.roughnessMap),
      texKey(o.normalMap),
      texKey(o.alphaMap),
      colorKey(o.emissive),
      quant(o.emissiveIntensity ?? 0),
      o.transparent ? 1 : 0,
      quant(o.opacity ?? 1),
      o.depthWrite === false ? 0 : 1,
      o.side ?? 0,
      o.flatShading ? 1 : 0,
      o.polygonOffset ? 1 : 0,
      quant(o.polygonOffsetFactor ?? 0, 100),
      quant(o.polygonOffsetUnits ?? 0, 100),
      o.name || '',
    ].join('|');
  }

  const INTERNABLE_OPT_KEYS = new Set([
    'color',
    'roughness',
    'metalness',
    'map',
    'roughnessMap',
    'normalMap',
    'alphaMap',
    'emissive',
    'emissiveIntensity',
    'transparent',
    'opacity',
    'depthWrite',
    'side',
    'flatShading',
    'polygonOffset',
    'polygonOffsetFactor',
    'polygonOffsetUnits',
    'name',
    'unique',
    'shared',
  ]);

  function canIntern(opts) {
    if (!opts) return true;
    if (opts.unique === true) return false;
    const keys = Object.keys(opts);
    for (let i = 0; i < keys.length; i++) {
      if (!INTERNABLE_OPT_KEYS.has(keys[i]) && opts[keys[i]] !== undefined) {
        return false;
      }
    }
    if (opts.shared === true) return true;
    if (autoSkipDynamic) {
      if (opts.transparent === true) return false;
      if (typeof opts.emissiveIntensity === 'number' && opts.emissiveIntensity > 0) return false;
      if (opts.emissive !== undefined) return false;
    }
    return true;
  }

  return {
    get size() {
      return cache.size;
    },
    getOrCreate(color, roughness, metalness, opts, factory) {
      if (typeof factory !== 'function') {
        throw new TypeError('materialInterner.getOrCreate: factory function is required');
      }
      if (!canIntern(opts)) {
        bypassed++;
        return factory();
      }
      const key = buildKey(color, roughness, metalness, opts);
      const existing = cache.get(key);
      if (existing !== undefined) {
        hits++;
        return existing;
      }
      misses++;
      const mat = factory();
      cache.set(key, mat);
      return mat;
    },
    stats() {
      const total = hits + misses;
      return {
        size: cache.size,
        hits,
        misses,
        bypassed,
        hitRate: total > 0 ? Number((hits / total).toFixed(4)) : 0,
      };
    },
    clear() {
      cache.clear();
      hits = 0;
      misses = 0;
      bypassed = 0;
    },
  };
}

/**
 * Deterministic procedural geometry interner keyed by canonical geometry descriptors.
 */
export function createGeometryInterner({ maxEntries = 1024 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`createGeometryInterner: maxEntries must be an integer >= 1 (got ${maxEntries})`);
  }
  const cache = new Map();
  let hits = 0;
  let misses = 0;

  return {
    get size() {
      return cache.size;
    },
    keyOf(kind, params) {
      if (typeof kind !== 'string' || !kind) {
        throw new TypeError('geometryInterner.keyOf: kind must be a non-empty string');
      }
      if (!Array.isArray(params)) return kind;
      let out = kind;
      for (let i = 0; i < params.length; i++) {
        const v = params[i];
        out += '|' + (typeof v === 'number' ? quant(v, 100000) : String(v));
      }
      return out;
    },
    getOrCreate(key, factory) {
      if (typeof key !== 'string' || !key) {
        throw new TypeError('geometryInterner.getOrCreate: key must be a non-empty string');
      }
      if (typeof factory !== 'function') {
        throw new TypeError('geometryInterner.getOrCreate: factory must be a function');
      }
      const existing = cache.get(key);
      if (existing !== undefined) {
        hits++;
        return existing;
      }
      misses++;
      const geo = factory();
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        cache.delete(oldest);
      }
      cache.set(key, geo);
      return geo;
    },
    stats() {
      const total = hits + misses;
      return {
        size: cache.size,
        hits,
        misses,
        hitRate: total > 0 ? Number((hits / total).toFixed(4)) : 0,
      };
    },
    clear() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
}

/**
 * Bounded pure-value memoizer for constant transition seam boundaries.
 */
export function createBoundaryMemoizer({ maxEntries = 256 } = {}) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(`createBoundaryMemoizer: maxEntries must be an integer >= 1 (got ${maxEntries})`);
  }
  const cache = new Map();
  let hits = 0;
  let misses = 0;

  return {
    get size() {
      return cache.size;
    },
    getOrCompute(key, computeFn) {
      if (typeof computeFn !== 'function') {
        throw new TypeError('boundaryMemoizer.getOrCompute: computeFn must be a function');
      }
      if (cache.has(key)) {
        hits++;
        return cache.get(key);
      }
      misses++;
      const val = computeFn();
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        cache.delete(oldest);
      }
      cache.set(key, val);
      return val;
    },
    stats() {
      const total = hits + misses;
      return {
        size: cache.size,
        hits,
        misses,
        hitRate: total > 0 ? Number((hits / total).toFixed(4)) : 0,
      };
    },
    clear() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
}
