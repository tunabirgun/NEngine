# SPDX-License-Identifier: MIT
# Translated from src/runtime/routing_opt.js. Do not edit.
"""NEngine Catalog Routing, Asset Interning & Pure-Boundary Memoization

Pure-ESM runtime utilities with zero external dependencies and zero circular
imports across subsystems:
  - Deterministic O(1) catalog routing (`buildCatalogRegistry`, `resolveCatalog`,
    `listCatalogRoutes`, `registerCatalogNamespaces`) with Levenshtein typo hints
  - Curated, traversal-safe lazy ESM subpath loader (`CATALOG_SUBPATHS`, `loadCatalogs`)
  - Canonical material interner (`createMaterialInterner`) preserving dynamic-material safety
  - Procedural geometry interner (`createGeometryInterner`) for repeated mesh parts
  - Bounded frame-pure boundary memoizer (`createBoundaryMemoizer`) for motion seams
"""
from ..js import (Error, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at, char_code, default, fixed,
    freeze_data, get, has_own, includes, irange, iround, is_finite, is_integer, is_number, is_object, join,
    keys as js_keys, last_index_of, length, locale_compare, nil, number, slice_of, sort, text, to_string, truthy, u32,
    undefined, with_getters)
CATALOG_SUBPATHS = freeze_data(Obj({".": "../index.js", "./themes": "../themes/index.js", "./runtime": "./index.js",
    "./routing": "./routing_opt.js", "./core": "../core/index.js", "./kinematics": "../kinematics/index.js",
    "./characters": "../characters/index.js", "./library": "../library/index.js",
    "./physical": "../library/physical.js", "./softness": "../library/softness.js",
    "./soft_press": "../library/soft_press.js", "./anchors": "../library/anchors.js",
    "./validation": "../validation/index.js", "./capture": "../capture/index.js", "./audio": "../audio/index.js",
    "characters/body_motion": "../characters/body_motion.js", "library/architecture": "../library/architecture.js",
    "library/furniture": "../library/furniture.js", "library/seating": "../library/seating.js",
    "library/props": "../library/props.js", "library/instruments": "../library/instruments.js",
    "library/organics": "../library/organics.js", "library/mechanisms": "../library/mechanisms.js",
    "library/strings": "../library/strings.js", "library/venue": "../library/venue.js",
    "library/hospitality": "../library/hospitality.js", "library/screens": "../library/screens.js",
    "library/cleaning": "../library/cleaning.js", "library/board_games": "../library/board_games.js",
    "library/sports": "../library/sports.js", "library/grooming": "../library/grooming.js",
    "library/footwear": "../library/footwear.js", "library/devices": "../library/devices.js",
    "library/written_media": "../library/written_media.js",
    "library/writing_instruments": "../library/writing_instruments.js",
    "library/media_forms": "../library/media_forms.js", "library/outdoor": "../library/outdoor.js",
    "library/street_service": "../library/street_service.js", "library/courtyard": "../library/courtyard.js",
    "library/drinkware": "../library/drinkware.js", "library/cleat_hitch": "../library/cleat_hitch.js",
    "library/double_ended_ferry": "../library/double_ended_ferry.js",
    "library/ferry_emblem": "../library/ferry_emblem.js", "library/ferry_pier": "../library/ferry_pier.js",
    "library/ferry_surfaces": "../library/ferry_surfaces.js",
    "library/flags": "../library/flags.js", "library/harbour_optics": "../library/harbour_optics.js",
    "library/iett": "../library/iett.js", "library/iett_coachwork": "../library/iett_coachwork.js",
    "library/iett_fittings": "../library/iett_fittings.js",
    "library/istanbul_ferries": "../library/istanbul_ferries.js",
    "library/istanbul_fittings": "../library/istanbul_fittings.js", "library/karakoy": "../library/karakoy.js",
    "library/karakoy_bookshop": "../library/karakoy_bookshop.js",
    "library/karakoy_cafes": "../library/karakoy_cafes.js", "library/karakoy_east": "../library/karakoy_east.js",
    "library/karakoy_hall": "../library/karakoy_hall.js",
    "library/karakoy_interiors": "../library/karakoy_interiors.js",
    "library/karakoy_stalls": "../library/karakoy_stalls.js",
    "library/karakoy_terminal": "../library/karakoy_terminal.js", "library/mooring_eye": "../library/mooring_eye.js",
    "library/mooring_line": "../library/mooring_line.js", "library/pier_pavilion": "../library/pier_pavilion.js",
    "library/pier_signals": "../library/pier_signals.js", "library/road_coachwork": "../library/road_coachwork.js",
    "library/road_transport": "../library/road_transport.js", "library/roof_metal": "../library/roof_metal.js",
    "library/sea_surface": "../library/sea_surface.js", "library/ship_geometry": "../library/ship_geometry.js",
    "library/ship_wake": "../library/ship_wake.js", "library/ships": "../library/ships.js",
    "characters/ferry_cast": "../characters/ferry_cast.js",
    "characters/ferry_dispatch": "../characters/ferry_dispatch.js",
    "characters/ferry_hitch": "../characters/ferry_hitch.js", "characters/ferry_lines": "../characters/ferry_lines.js",
    "characters/ferry_passage": "../characters/ferry_passage.js",
    "characters/ferry_seating": "../characters/ferry_seating.js",
    "library/botanical_extended": "../library/botanical_extended.js",
    "library/music_instruments": "../library/music_instruments.js", "library/vapor": "../library/vapor.js",
    "library/physical": "../library/physical.js", "library/softness": "../library/softness.js",
    "library/softness_table": "../library/softness_table.js", "library/soft_press": "../library/soft_press.js",
    "library/anchors": "../library/anchors.js", "library/bodies": "../library/bodies.js",
    "library/doors": "../library/doors.js", "library/windows": "../library/windows.js",
    "library/wall_controls": "../library/wall_controls.js", "library/openings": "../library/openings.js",
    "library/joinery": "../library/joinery.js", "library/drapery": "../library/drapery.js",
    "library/glass_light": "../library/glass_light.js", "library/operation_guide": "../library/operation_guide.js",
    "library/arch_kit": "../library/arch_kit.js", "library/arch_compose": "../library/arch_compose.js",
    "library/element_marks": "../library/element_marks.js",
    "library/weather_elements": "../library/weather_elements.js", "library/snow_cover": "../library/snow_cover.js",
    "library/water_elements": "../library/water_elements.js", "library/fire_elements": "../library/fire_elements.js",
    "library/ground_elements": "../library/ground_elements.js", "library/terrain": "../library/terrain.js",
    "library/artisan_books": "../library/artisan_books.js", "library/artisan_tables": "../library/artisan_tables.js",
    "library/bags": "../library/bags.js", "library/birds": "../library/birds.js",
    "library/clocks": "../library/clocks.js", "library/gothic_study": "../library/gothic_study.js",
    "library/pass_points": "../library/pass_points.js", "library/railways": "../library/railways.js",
    "library/sculptures": "../library/sculptures.js", "library/surface_craft": "../library/surface_craft.js",
    "library/trains": "../library/trains.js", "library/vehicles": "../library/vehicles.js",
    "library/settings_outdoor": "../library/settings_outdoor.js", "library/vessels": "../library/vessels.js",
    "library/hanging_lights": "../library/hanging_lights.js", "library/sweep": "../library/sweep.js",
    "library/burning": "../library/burning.js", "library/smoke": "../library/smoke.js",
    "library/smoking": "../library/smoking.js", "library/sticks": "../library/sticks.js",
    "library/settings_indoor": "../library/settings_indoor.js", "audio/sound_catalog": "../audio/sound_catalog.js",
    "audio/voice_catalog": "../audio/voice_catalog.js", "audio/levels": "../audio/levels.js",
    "audio/placement": "../audio/placement.js", "audio/bridge": "../audio/bridge.js",
    "audio/audit": "../audio/audit.js", "audio/camera": "../audio/camera.js"}))

UNSAFE_ROUTE_RE = Regex("(?:^|\\/)\\.\\.(?:\\/|$)|\\\\|^\\/|^[a-zA-Z]:|[\\0\\r\\n]")

def assertSafeRoute(route, fnName):
    if not isinstance(route, str) or len(route.strip()) == 0:
        raise JsTypeError(f"{text(fnName)}: route must be a non-empty string")
    if UNSAFE_ROUTE_RE.test(route):
        raise RangeError(f"{text(fnName)}: unsafe or non-canonical route \"{text(route)}\"")

def levenshtein(a, b):
    m = length(a)
    n = length(b)
    if m == 0:
        return n
    if n == 0:
        return m
    prev = Int32Array(n + 1)
    curr = Int32Array(n + 1)
    for j in irange(0, n, last=True):
        prev[j] = j
    for i in irange(1, m, last=True):
        curr[0] = i
        ca = char_code(a, i - 1)
        for j in irange(1, n, last=True):
            cost = 0 if ca == char_code(b, j - 1) else 1
            del_ = prev[j] + 1
            ins = at(curr, j - 1) + 1
            sub = at(prev, j - 1) + cost
            curr[j] = (del_ if del_ < sub else sub) if del_ < ins else ins if ins < sub else sub
        tmp = prev
        prev = curr
        curr = tmp
    return prev[n]

def closestMatches(query, candidates, limit=3):
    q = query.lower()
    scored = []
    for i in range(len(candidates)):
        c = candidates[i]
        cl = c.lower()
        tail = slice_of(cl, last_index_of(cl, "/") + 1) if includes(cl, "/") else cl
        qTail = slice_of(q, last_index_of(q, "/") + 1) if includes(q, "/") else q
        dist = min(levenshtein(q, cl), levenshtein(qTail, tail) + 1)
        scored.append(Obj(route=c, dist=dist))
    sort(scored, lambda x, y: got if truthy(got := x.dist - y.dist) else locale_compare(x.route, y.route))
    return [s.route for s in slice_of(scored, 0, limit)]

_defaultRegistry = None

def buildCatalogRegistry(namespaces):
    """Builds an immutable O(1) lookup registry over all exported `*_CATALOG` tables
    inside the provided subsystem namespaces (`{ library, characters, core, ... }`).
    """
    if not namespaces or not is_object(namespaces):
        raise JsTypeError("buildCatalogRegistry: namespaces object is required")
    byRoute = Map()
    byShort = Map()
    shortAmbiguous = Set()
    catalogs = Map()
    canonicalRoutes = []

    nsNames = sort(js_keys(namespaces))
    for ni in range(len(nsNames)):
        domain = nsNames[ni]
        mod = at(namespaces, domain)
        if not mod or not is_object(mod):
            continue

        exportNames = sort(js_keys(mod))
        for ei in range(len(exportNames)):
            expName = exportNames[ei]
            if not expName.endswith("_CATALOG"):
                continue
            table = at(mod, expName)
            if not table or not is_object(table):
                continue

            catKey = slice_of(expName, 0, -len("_CATALOG")).lower()
            catRoute = f"{text(domain)}/{catKey}"
            catalogs.set(catRoute, table)
            if not catalogs.has(catKey):
                catalogs.set(catKey, table)

            entryKeys = sort(js_keys(table))
            for ki in range(len(entryKeys)):
                entryName = entryKeys[ki]
                value = table[entryName]
                fullRoute = f"{text(domain)}/{catKey}/{text(entryName)}"
                shortRoute = f"{catKey}/{text(entryName)}"

                byRoute.set(fullRoute, value)
                canonicalRoutes.append(fullRoute)

                if byShort.has(shortRoute):
                    shortAmbiguous.add(shortRoute)
                    byShort.delete(shortRoute)
                elif not shortAmbiguous.has(shortRoute):
                    byShort.set(shortRoute, value)

    sort(canonicalRoutes)
    frozenRoutes = freeze_data(canonicalRoutes)
    catalogNames = freeze_data(sort([*catalogs.keys()]))

    def resolve(route, *_):
        assertSafeRoute(route, "resolveCatalog")
        key = route.strip()
        if byRoute.has(key):
            return byRoute.get(key)
        if byShort.has(key):
            return byShort.get(key)
        if catalogs.has(key):
            return catalogs.get(key)
        pool = frozenRoutes if includes(key, "/") else catalogNames
        hints = closestMatches(key, pool if len(pool) else frozenRoutes, 3)
        suffix = f" (did you mean: {join(hints, ", ")}?)" if len(hints) else ""
        raise RangeError(f"resolveCatalog: unknown catalog route \"{key}\"{suffix}")
    def list_(filter=undefined, *_):
        if filter is undefined:
            filter = None
        if nil(filter) or filter == "":
            return frozenRoutes
        if not isinstance(filter, str):
            raise JsTypeError("listCatalogRoutes: filter must be a string or null")
        f = filter.strip().lower()
        return freeze_data([r for r in frozenRoutes if r.lower().startswith(f) or includes(r.lower(), f"/{f}/")])
    return freeze_data(Obj(routes=frozenRoutes, catalogs=catalogNames, resolve=resolve, list=list_))

def registerCatalogNamespaces(namespaces):
    """Registers the default subsystem namespaces used by top-level `resolveCatalog`
    and `listCatalogRoutes`. Called automatically by `src/index.js`.
    """
    global _defaultRegistry
    _defaultRegistry = buildCatalogRegistry(namespaces)
    return _defaultRegistry

def resolveCatalog(route, namespaces=undefined):
    """Resolves a canonical catalog or factory route (`'library/furniture/createExecutiveDesk'`,
    `'furniture/createExecutiveDesk'`, or `'library/furniture'`).
    """
    if namespaces is undefined:
        namespaces = None
    reg = buildCatalogRegistry(namespaces) if namespaces else _defaultRegistry
    if not reg:
        raise Error("resolveCatalog: no catalog namespaces registered; import from NEngine root or pass namespaces")
    return reg.resolve(route)

def listCatalogRoutes(filter=undefined, namespaces=undefined):
    """Returns the sorted canonical list of registered catalog routes, optionally filtered
    by domain or catalog prefix (e.g. `'library'`, `'library/furniture'`, `'characters'`).
    """
    if filter is undefined:
        filter = None
    if namespaces is undefined:
        namespaces = None
    reg = buildCatalogRegistry(namespaces) if namespaces else _defaultRegistry
    if not reg:
        raise Error("listCatalogRoutes: no catalog namespaces registered; import from NEngine root or pass namespaces")
    return reg.list(filter)

_inflightLoads = Map()

def quant(v, scale=10000):
    return iround(v * scale) if is_finite(v) else "na"

def colorKey(c):
    if nil(c):
        return "none"
    if is_number(c):
        return f"#{to_string(u32(c), 16).rjust(6, "0")}"
    if isinstance(c, str):
        return c.strip().lower()
    if callable(get(c, "getHexString")):
        return f"#{text(c.getHexString())}"
    return text(c)

def texKey(t):
    if not t:
        return "-"
    return t.uuid or t.name or "tex"

def createMaterialInterner(opts=undefined):
    """Canonical PBR material interner.

    Shares identical static PBR materials across procedural assets so `bakeStaticGroup`
    and `createBatchedStaticGroup` merge more geometry into fewer draw calls & PSO buckets.

    Safety contract:
      - `opts.unique === true` always allocates a fresh instance.
      - Transparent or emissive materials (`opts.transparent === true` or
        `opts.emissiveIntensity > 0`) bypass sharing by default unless `opts.shared === true`,
        preventing animated flames, sunbeams, or dimming lamps from cross-coupling.
    """
    opts = default(opts, Obj())
    autoSkipDynamic = opts.autoSkipDynamic
    if autoSkipDynamic is undefined:
        autoSkipDynamic = True
    cache = Map()
    hits = 0
    misses = 0
    bypassed = 0

    def buildKey(color, roughness, metalness, opts):
        o = opts or Obj()
        return join([colorKey(o.color if o.color is not undefined else color), quant(o.roughness
            if o.roughness is not undefined else roughness), quant(o.metalness if o.metalness is not undefined
            else metalness), texKey(o.map), texKey(o.roughnessMap), texKey(o.normalMap), texKey(o.alphaMap),
            colorKey(o.emissive), quant(default(o.emissiveIntensity, 0)), 1 if o.transparent else 0,
            quant(default(o.opacity, 1)), 0 if o.depthWrite is False else 1, default(o.side, 0),
            1 if o.flatShading else 0, 1 if o.polygonOffset else 0, quant(default(o.polygonOffsetFactor, 0), 100),
            quant(default(o.polygonOffsetUnits, 0), 100), o.name if truthy(o.name) else ""], "|")

    INTERNABLE_OPT_KEYS = Set(["color", "roughness", "metalness", "map", "roughnessMap", "normalMap", "alphaMap",
        "emissive", "emissiveIntensity", "transparent", "opacity", "depthWrite", "side", "flatShading", "polygonOffset",
        "polygonOffsetFactor", "polygonOffsetUnits", "name", "unique", "shared"])

    def canIntern(opts):
        if not opts:
            return True
        if get(opts, "unique") is True:
            return False
        keys = js_keys(opts)
        for i in range(len(keys)):
            if not INTERNABLE_OPT_KEYS.has(keys[i]) and at(opts, at(keys, i)) is not undefined:
                return False
        if get(opts, "shared") is True:
            return True
        if autoSkipDynamic:
            if get(opts, "transparent") is True:
                return False
            if is_number(get(opts, "emissiveIntensity")) and get(opts, "emissiveIntensity") > 0:
                return False
            if get(opts, "emissive") is not undefined:
                return False
        return True

    def size(*_):
        return cache.size
    def getOrCreate(color, roughness, metalness, opts, factory, *_):
        nonlocal misses, bypassed, hits
        if not callable(factory):
            raise JsTypeError("materialInterner.getOrCreate: factory function is required")
        if not canIntern(opts):
            bypassed += 1
            return factory()
        key = buildKey(color, roughness, metalness, opts)
        existing = cache.get(key)
        if existing is not undefined:
            hits += 1
            return existing
        misses += 1
        mat = factory()
        cache.set(key, mat)
        return mat
    def stats(*_):
        total = hits + misses
        return Obj(size=cache.size, hits=hits, misses=misses, bypassed=bypassed, hitRate=number(fixed(hits / total,
            4)) if total > 0 else 0)
    def clear(*_):
        nonlocal hits, misses, bypassed
        cache.clear()
        hits = 0
        misses = 0
        bypassed = 0
    return with_getters(Obj(size=undefined, getOrCreate=getOrCreate, stats=stats, clear=clear), size=size)

def createGeometryInterner(opts=undefined):
    """Deterministic procedural geometry interner keyed by canonical geometry descriptors."""
    opts = default(opts, Obj())
    maxEntries = opts.maxEntries
    if maxEntries is undefined:
        maxEntries = 1024
    if not is_integer(maxEntries) or maxEntries < 1:
        raise RangeError(f"createGeometryInterner: maxEntries must be an integer >= 1 (got {text(maxEntries)})")
    cache = Map()
    hits = 0
    misses = 0

    def size(*_):
        return cache.size
    def keyOf(kind, params=undefined, *_):
        if not isinstance(kind, str) or not kind:
            raise JsTypeError("geometryInterner.keyOf: kind must be a non-empty string")
        if not isinstance(params, list):
            return kind
        out = kind
        for i in range(len(params)):
            v = params[i]
            out += "|" + text(quant(v, 100000) if is_number(v) else text(v))
        return out
    def getOrCreate(key, factory, *_):
        nonlocal misses, hits
        if not isinstance(key, str) or not key:
            raise JsTypeError("geometryInterner.getOrCreate: key must be a non-empty string")
        if not callable(factory):
            raise JsTypeError("geometryInterner.getOrCreate: factory must be a function")
        existing = cache.get(key)
        if existing is not undefined:
            hits += 1
            return existing
        misses += 1
        geo = factory()
        if cache.size >= maxEntries:
            oldest = next(iter(cache.keys()), undefined)
            cache.delete(oldest)
        cache.set(key, geo)
        return geo
    def stats(*_):
        total = hits + misses
        return Obj(size=cache.size, hits=hits, misses=misses, hitRate=number(fixed(hits / total,
            4)) if total > 0 else 0)
    def clear(*_):
        nonlocal hits, misses
        cache.clear()
        hits = 0
        misses = 0
    return with_getters(Obj(size=undefined, keyOf=keyOf, getOrCreate=getOrCreate, stats=stats, clear=clear), size=size)

def createBoundaryMemoizer(opts=undefined):
    """Bounded pure-value memoizer for constant transition seam boundaries."""
    opts = default(opts, Obj())
    maxEntries = opts.maxEntries
    if maxEntries is undefined:
        maxEntries = 256
    if not is_integer(maxEntries) or maxEntries < 1:
        raise RangeError(f"createBoundaryMemoizer: maxEntries must be an integer >= 1 (got {text(maxEntries)})")
    cache = Map()
    hits = 0
    misses = 0

    def size(*_):
        return cache.size
    def getOrCompute(key=undefined, computeFn=undefined, *_):
        nonlocal misses, hits
        if not callable(computeFn):
            raise JsTypeError("boundaryMemoizer.getOrCompute: computeFn must be a function")
        if cache.has(key):
            hits += 1
            return cache.get(key)
        misses += 1
        val = computeFn()
        if cache.size >= maxEntries:
            oldest = next(iter(cache.keys()), undefined)
            cache.delete(oldest)
        cache.set(key, val)
        return val
    def stats(*_):
        total = hits + misses
        return Obj(size=cache.size, hits=hits, misses=misses, hitRate=number(fixed(hits / total,
            4)) if total > 0 else 0)
    def clear(*_):
        nonlocal hits, misses
        cache.clear()
        hits = 0
        misses = 0
    return with_getters(Obj(size=undefined, getOrCompute=getOrCompute, stats=stats, clear=clear), size=size)



# SPDX-License-Identifier: MIT
from importlib import import_module


def load_catalogs(subpaths):
    """Load one or more allowlisted catalog routes from the installed engine."""
    routes = list(subpaths) if isinstance(subpaths, (list,tuple)) else [subpaths]
    if not routes:
        raise RangeError('loadCatalogs: at least one subpath is required')
    result = Obj()
    for route in routes:
        if not isinstance(route,str) or not route.strip():
            raise JsTypeError('loadCatalogs expects non-empty strings')
        key = route.strip()
        if not has_own(CATALOG_SUBPATHS, key):
            hints = closestMatches(key, js_keys(CATALOG_SUBPATHS), 3)
            raise RangeError(f'Unknown catalog route {key!r}. Try {", ".join(hints)}')
        rel = CATALOG_SUBPATHS[key].removesuffix('.js')
        prefix = '..' if rel.startswith('../') else '.'
        name = rel.removeprefix('../').removeprefix('./').replace('/','.')
        module = import_module(prefix+name, __package__)
        if hasattr(module,'__path__'):
            module = import_module('.index',module.__name__)
        result[key] = module
    return result


async def loadCatalogs(subpaths):
    return load_catalogs(subpaths)
