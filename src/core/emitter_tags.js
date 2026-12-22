/**
 * NEngine Emitter Contract
 *
 * Any object declares the light it gives off with one plain descriptor per source in
 * `object.userData.emitters`. Objects never own `THREE.Light` instances; `createEmitterPool`
 * turns the descriptors found in a scene into the rig's fixed light slots.
 *
 * Descriptor fields (built by `tagEmitter`, readable without importing this module):
 *
 *   id        string    unique in the scene; defaults to the object's name; breaks slot ties
 *   source    string    key of `LIGHT_SOURCES`
 *   anchor    Object3D  emitter frame; its origin is the photometric centre
 *   axis      [x, y, z] emission direction in the anchor frame, default +Z; used by flat,
 *                       tube, and beam emitters
 *   lumens    number    total flux at level 1, all `count` elements together
 *   count     integer   identical luminous elements pooled here; flicker falls as 1/sqrt(n)
 *   shape     string    one of `EMITTER_SHAPES`
 *   size      [w, h]    luminous size of one element in metres
 *   kelvin    number|null   colour temperature override; null uses the source's value
 *   duv       number|null   green (+) or magenta (-) offset override
 *   color     string|[r, g, b]|null   explicit light colour; overrides kelvin and duv
 *   gel       string|string[]|null   filter ids from `GELS`
 *   beam      { angle, penumbra }|null   half angle in radians; null radiates freely
 *   flicker   { class, diameter, draught, seed, ... }   see `evalFlicker`
 *   state     { on: boolean, level: number }   mutable; level 0..2 scales flux
 *   priority  number    higher claims a slot first
 *   group     string|null   emitters sharing a group always merge into one light
 *   shadow    boolean|null  true asks for a shadow-casting slot, false refuses one
 *   look      { color, intensity, distance, decay }|null   authored house-look light
 *   years     [from, to]|null   era override when a scene means the anachronism
 *   drive     function|null   (flickerState, level, glow) => void; moves the flame and
 *                       lights the luminous mesh. `glow` is null in look mode, else
 *                       `{ color, radiance }` in engine units
 *
 * Frame order: set `state` and call `pool.update(t)` inside a world's `update`, then
 * `pool.evaluate(t)` inside `lighting`. Both are pure functions of `t` and current state.
 */

import { hashSeed } from './math.js';
import { resolveLightSource } from './light_sources.js';
import { EMITTER_SHAPES, emitterArea, emitterSolidAngle, lumensToNits } from './photometry.js';

export const EMITTER_FIELDS = Object.freeze([
  'id', 'source', 'anchor', 'axis', 'lumens', 'count', 'shape', 'size', 'kelvin', 'duv', 'color', 'gel', 'beam',
  'flicker', 'state', 'priority', 'group', 'shadow', 'look', 'years', 'drive',
]);

function check(ok, fn, message) {
  if (!ok) throw new RangeError(`${fn}: ${message}`);
}

/** Validates one descriptor and returns the list of problems (empty when valid). */
export function validateEmitter(e) {
  const issues = [];
  const need = (ok, field, message) => {
    if (!ok) issues.push({ field, message });
  };
  if (!e || typeof e !== 'object') return [{ field: 'emitter', message: 'must be an object' }];
  need(typeof e.id === 'string' && e.id.length > 0, 'id', 'must be a non-empty string');
  let src = null;
  try {
    src = resolveLightSource(e.source);
  } catch (err) {
    issues.push({ field: 'source', message: err.message });
  }
  need(!src || src.lumens !== null, 'source', `"${e.source}" is a sky source; light it with evalDaylight`);
  need(e.anchor?.isObject3D === true, 'anchor', 'must be an Object3D');
  need(Array.isArray(e.axis) && e.axis.length === 3 && e.axis.every(Number.isFinite) && Math.hypot(...e.axis) > 1e-6, 'axis', 'must be a non-zero vector');
  need(Number.isFinite(e.lumens) && e.lumens >= 0, 'lumens', 'must be a finite number >= 0');
  need(Number.isInteger(e.count) && e.count >= 1, 'count', 'must be an integer >= 1');
  need(EMITTER_SHAPES.includes(e.shape), 'shape', `must be one of ${EMITTER_SHAPES.join(', ')}`);
  need(Array.isArray(e.size) && e.size.length === 2 && e.size.every((v) => Number.isFinite(v) && v > 0), 'size', 'must be two positive metres');
  need(e.kelvin == null || (Number.isFinite(e.kelvin) && e.kelvin >= 1000 && e.kelvin <= 25000), 'kelvin', 'must be null or within [1000, 25000]');
  need(e.duv == null || (Number.isFinite(e.duv) && Math.abs(e.duv) <= 0.05), 'duv', 'must be null or within [-0.05, 0.05]');
  need(e.beam == null || (e.beam.angle > 0.02 && e.beam.angle <= 1.45), 'beam', 'angle must be within (0.02, 1.45] radians');
  need(e.state && typeof e.state.on === 'boolean' && Number.isFinite(e.state.level) && e.state.level >= 0 && e.state.level <= 2, 'state', 'needs boolean on and level in [0, 2]');
  need(Number.isFinite(e.priority), 'priority', 'must be finite');
  need(e.look == null || (Number.isFinite(e.look.intensity) && e.look.intensity >= 0), 'look', 'intensity must be >= 0');
  need(e.years == null || (Array.isArray(e.years) && e.years.length === 2), 'years', 'must be null or [from, to]');
  need(e.drive == null || typeof e.drive === 'function', 'drive', 'must be null or a function');
  return issues;
}

/**
 * Declares a light source on `object` and returns the live descriptor. Only `source` and
 * `anchor` are required; everything else defaults from the source library.
 */
export function tagEmitter(object, spec) {
  const fn = 'tagEmitter';
  check(object?.isObject3D, fn, 'object must be an Object3D');
  check(spec && typeof spec === 'object', fn, 'spec must be an object');
  for (const key of Object.keys(spec)) check(EMITTER_FIELDS.includes(key), fn, `unknown field "${key}" (expected ${EMITTER_FIELDS.join(', ')})`);
  const src = resolveLightSource(spec.source);
  const list = object.userData.emitters || [];
  const base = object.name || `emitter.${spec.source}`;
  const id = spec.id ?? (list.length ? `${base}.${list.length}` : base);
  const emitter = {
    id,
    source: spec.source,
    anchor: spec.anchor ?? object,
    axis: spec.axis ? [spec.axis[0], spec.axis[1], spec.axis[2]] : [0, 0, 1],
    lumens: spec.lumens ?? (src.lumens ? src.lumens.value * (spec.count ?? 1) : 0),
    count: spec.count ?? 1,
    shape: spec.shape ?? src.shape,
    size: spec.size ? [spec.size[0], spec.size[1]] : [src.size[0], src.size[1]],
    kelvin: null,
    duv: spec.duv ?? null,
    color: null,
    gel: spec.gel ?? null,
    beam: spec.beam ? { angle: spec.beam.angle, penumbra: spec.beam.penumbra ?? 0.6 } : null,
    flicker: { ...src.flicker, ...(spec.flicker || {}), flames: spec.count ?? 1, seed: spec.flicker?.seed ?? hashSeed(id) % 65521 },
    state: spec.state ?? { on: true, level: 1 },
    priority: spec.priority ?? 0,
    group: spec.group ?? null,
    shadow: spec.shadow ?? null,
    look: spec.look ? (spec.look.decay === undefined ? { decay: 2, distance: 0, ...spec.look } : spec.look) : null,
    years: spec.years ?? null,
    drive: spec.drive ?? null,
  };
  // Accessor-valued fields let a dimmable or tunable fixture keep its descriptor live.
  for (const key of ['kelvin', 'color']) {
    const desc = Object.getOwnPropertyDescriptor(spec, key);
    if (desc?.get) Object.defineProperty(emitter, key, { get: desc.get, enumerable: true, configurable: true });
    else emitter[key] = spec[key] ?? null;
  }
  const issues = validateEmitter(emitter);
  check(issues.length === 0, fn, `${id}: ${issues.map((i) => `${i.field} ${i.message}`).join('; ')}`);
  check(!list.some((e) => e.id === id), fn, `duplicate emitter id "${id}" on one object`);
  list.push(emitter);
  object.userData.emitters = list;
  return emitter;
}

/**
 * State whose changes also reach the object: `apply(level)` runs on every change with the
 * effective level (zero when off). `set(level)` updates silently, for setters that have
 * already changed the mesh themselves.
 */
export function createEmitterState(apply = null, level = 1) {
  let on = true;
  let amount = level;
  const push = () => apply?.(on ? amount : 0);
  return {
    get on() {
      return on;
    },
    set on(v) {
      on = Boolean(v);
      push();
    },
    get level() {
      return amount;
    },
    set level(v) {
      amount = v;
      push();
    },
    set(v) {
      amount = Math.min(2, Math.max(0, v));
    },
  };
}

/**
 * Dims and re-lights meshes that share a catalog material. Materials are copied on the first
 * real change, so untouched props keep the shared material and its exact look.
 *
 *   dim(level)                        scales the authored emissive strength
 *   drive(flickerState, level, glow)  emitter `drive` hook; does nothing in look mode
 */
export function createEmissiveControl(...meshes) {
  let base = null;
  const own = () => {
    if (base) return;
    base = meshes.map((m) => {
      m.material = m.material.clone();
      return m.material.emissiveIntensity;
    });
  };
  return {
    dim(level) {
      own();
      for (let i = 0; i < meshes.length; i++) meshes[i].material.emissiveIntensity = base[i] * level;
    },
    drive(flick, level, glow) {
      if (!glow) return;
      own();
      for (let i = 0; i < meshes.length; i++) paintGlow(meshes[i].material, glow, flick.gain * level, 0.25);
    },
  };
}

/** Sets a material to emit `glow` at `amount`; `whiten` 0..1 burns the core toward white. */
export function paintGlow(material, glow, amount, whiten = 0) {
  const c = glow.color;
  const w = whiten * 0.8;
  material.emissive.setRGB(c[0] + (1 - c[0]) * w, c[1] + (1 - c[1]) * w, c[2] + (1 - c[2]) * w);
  material.emissiveIntensity = glow.radiance * amount;
}

/** Sets on/off and dim level on a descriptor, or on every emitter an object declares. */
export function setEmitterState(target, { on, level } = {}) {
  const list = Array.isArray(target?.userData?.emitters) ? target.userData.emitters : [target];
  for (const e of list) {
    check(e?.state, 'setEmitterState', 'target has no emitter state');
    if (on !== undefined) e.state.on = Boolean(on);
    if (level !== undefined) {
      check(Number.isFinite(level) && level >= 0 && level <= 2, 'setEmitterState', `level must be in [0, 2] (got ${String(level)})`);
      e.state.level = level;
    }
  }
  return target;
}

/** Effective dim level: zero when switched off. */
export const emitterLevel = (e) => (e.state.on ? e.state.level : 0);

/** Static slot order: priority descending, then id ascending. */
export const compareEmitters = (a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Collects every descriptor under `root` in static slot order: priority descending, then
 * id. Order never depends on camera, brightness, or on/off state, so slots stay put.
 */
export function collectEmitters(root) {
  const out = [];
  const seen = new Set();
  root.traverse((o) => {
    const list = o.userData?.emitters;
    if (!Array.isArray(list)) return;
    for (const e of list) {
      const issues = validateEmitter(e);
      check(issues.length === 0, 'collectEmitters', `${e?.id ?? o.name}: ${issues.map((i) => `${i.field} ${i.message}`).join('; ')}`);
      check(!seen.has(e.id), 'collectEmitters', `duplicate emitter id "${e.id}"`);
      seen.add(e.id);
      out.push(e);
    }
  });
  return out.sort(compareEmitters);
}

/** Mean luminance in nits of one element's face, for plausibility checks and emissive meshes. */
export function emitterNits(e) {
  const area = emitterArea(e.shape, e.size[0], e.size[1]);
  const each = (e.lumens / e.count) * emitterLevel(e);
  return e.shape === 'rect' || e.shape === 'disc' ? lumensToNits(each, area) : each / emitterSolidAngle(e.shape) / area;
}
