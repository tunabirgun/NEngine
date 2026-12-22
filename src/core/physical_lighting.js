/**
 * NEngine Physical Lighting Composer (Opt-In)
 *
 * Joins natural light, emitters, room bounce, exposure, and atmosphere into one lighting
 * state for the existing rig. The output is a `composeLighting` state, so it glides against
 * authored moods and uses the same fixed slots.
 */

import * as T from './three.js';
import { composeLighting, MOODS } from './lighting_rig.js';
import { EXTENDED_MOODS } from './lighting_palettes.js';
import { constrainLightColor, linearLuminance, peakNormalize, whiteBalance } from './light_color.js';
import { createDaylightState, daylightMood, evalDaylight } from './daylight.js';
import { createEmitterPool } from './emitters.js';
import { createExposure } from './photometry.js';

const DARK_MOOD = Object.freeze({
  label: 'Dark',
  hemi: Object.freeze({ sky: Object.freeze([0, 0, 0]), ground: Object.freeze([0, 0, 0]), intensity: 0 }),
  key: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, dir: Object.freeze([0, 1, 0]) }),
  fill: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, dir: Object.freeze([0, 1, 0]) }),
  practical: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, distance: 0, decay: 2 }),
  air: Object.freeze({ beam: 0.085, ribbon: 0.22 }),
});

const smoothstep = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

/**
 * Unoccluded illuminance in lux at `position` for a lighting state, using the renderer's
 * own falloff. Without `normal`, the surface faces the net light direction.
 */
export function illuminanceAt(state, position, { exposureScale = 1, normal = null } = {}) {
  const parts = [];
  const add = (dx, dy, dz, amount) => {
    if (amount > 0) parts.push([dx, dy, dz, amount]);
  };
  for (const d of state.dirs) add(d.dir[0], d.dir[1], d.dir[2], d.intensity * linearLuminance(d.color));
  const toward = (pos) => {
    const x = pos[0] - position[0];
    const y = pos[1] - position[1];
    const z = pos[2] - position[2];
    const len = Math.max(0.05, Math.hypot(x, y, z));
    return [x / len, y / len, z / len, len];
  };
  const falloff = (len, distance, decay) => {
    let f = 1 / Math.max(len ** decay, 0.01);
    if (distance > 0) f *= Math.min(1, Math.max(0, 1 - (len / distance) ** 4)) ** 2;
    return f;
  };
  for (const p of state.points) {
    if (!(p.intensity > 0)) continue;
    const [x, y, z, len] = toward(p.pos);
    add(x, y, z, p.intensity * linearLuminance(p.color) * falloff(len, p.distance, p.decay));
  }
  for (const s of state.spots) {
    if (!(s.intensity > 0)) continue;
    const [x, y, z, len] = toward(s.pos);
    const ax = s.pos[0] - s.target[0];
    const ay = s.pos[1] - s.target[1];
    const az = s.pos[2] - s.target[2];
    const al = Math.hypot(ax, ay, az) || 1;
    const cone = smoothstep(Math.cos(s.angle), Math.cos(s.angle * (1 - s.penumbra)), (x * ax + y * ay + z * az) / al);
    add(x, y, z, s.intensity * linearLuminance(s.color) * cone * falloff(len, s.distance, s.decay));
  }
  for (const a of state.areas || []) {
    if (!(a.intensity > 0)) continue;
    const [x, y, z, len] = toward(a.pos);
    const nx = a.target[0] - a.pos[0];
    const ny = a.target[1] - a.pos[1];
    const nz = a.target[2] - a.pos[2];
    const nl = Math.hypot(nx, ny, nz) || 1;
    const face = Math.max(0, -(x * nx + y * ny + z * nz) / nl);
    const area = a.width * a.height;
    add(x, y, z, (a.intensity * linearLuminance(a.color) * area * face) / (len * len + area / Math.PI));
  }
  let n = normal;
  if (!n) {
    n = [0, 0, 0];
    for (const p of parts) for (let i = 0; i < 3; i++) n[i] += p[i] * p[3];
    const len = Math.hypot(n[0], n[1], n[2]);
    n = len > 1e-12 ? n.map((v) => v / len) : [0, 1, 0];
  }
  let total = 0;
  for (const p of parts) total += p[3] * Math.max(0, p[0] * n[0] + p[1] * n[1] + p[2] * n[2]);
  const up = 0.5 + 0.5 * n[1];
  total += state.hemi.intensity * (linearLuminance(state.hemi.sky) * up + linearLuminance(state.hemi.ground) * (1 - up));
  return total / exposureScale;
}

/**
 * Creates `{ evaluate, update, meter, tone, pool, exposure, sky }`.
 *
 *   emitters     Object3D root or descriptor list (optional)
 *   daylight     options for `evalDaylight`, or null for no natural light
 *   daylightFactor, groundAlbedo   see `daylightMood`
 *   exposure     `createExposure` result, `{ keyLux, biasStops }`, or `{ meterAt, biasStops }`
 *                to meter the lit scene once at a subject position
 *   room         `{ surfaceArea, reflectance }` adds emitter bounce to the ambient light
 *   white, adaptation, constrained, theme, strength   camera balance and house envelope;
 *                `strength` widens the envelope to a `LIGHT_STRENGTHS` budget
 *   focus, maxAreas, maxSpots, maxPoints, flicker, heroSpill, softShadows   passed to the pool
 *   mood         authored mood name or object; with it the pool runs in 'look' mode and
 *                natural light stays as authored
 *
 * `evaluate(t, extras)` returns a lighting state; `extras` accepts everything
 * `composeLighting` does, plus `daylight` to animate the sky per frame and `window` for a
 * `createWindowLight` result.
 */
export function createPhysicalLighting(opts = {}) {
  const fn = 'createPhysicalLighting';
  const {
    emitters = null, daylight = null, daylightFactor = 1, groundAlbedo = 0.2, room = null, mood = null,
    white = null, adaptation = 0.75, constrained = false, theme = undefined, strength = 'restrained', label = undefined, ...poolOpts
  } = opts;
  const authored = mood === null ? null : typeof mood === 'string' ? (MOODS[mood] ?? EXTENDED_MOODS[mood]) : mood;
  if (mood !== null && !authored) throw new RangeError(`${fn}: unknown mood "${String(mood)}"`);
  if (!authored && !opts.exposure) throw new RangeError(`${fn}: exposure is required without an authored mood`);
  const meterAt = !authored && Array.isArray(opts.exposure.meterAt) ? opts.exposure.meterAt : null;
  let exposure = authored
    ? null
    : opts.exposure.scale > 0
      ? opts.exposure
      : createExposure(meterAt ? { keyLux: 1 } : opts.exposure);
  delete poolOpts.exposure;

  const pool = emitters
    ? createEmitterPool(emitters, {
        mode: authored ? 'look' : 'physical', exposure, white, adaptation, constrained, theme, strength, ...poolOpts,
      })
    : null;
  const sky = createDaylightState();
  const graded = constrained || white !== null;
  const tone = (c, role = 'key') => {
    const balanced = white === null ? c : peakNormalize(whiteBalance(c, white, adaptation));
    return constrained ? constrainLightColor(balanced, { theme, strength, role }) : balanced;
  };

  function naturalMood(options) {
    if (!options) return DARK_MOOD;
    evalDaylight(options, sky);
    const m = daylightMood(sky, { exposure, daylightFactor, groundAlbedo, label });
    if (!graded) return m;
    // Balance and constrain hue; keep each light's luminous intensity.
    for (const [l, role] of [[m.key, 'key'], [m.fill, 'fill']]) {
      const y = linearLuminance(l.color);
      l.color = tone(l.color, role);
      l.intensity *= y / Math.max(1e-6, linearLuminance(l.color));
    }
    const y = linearLuminance(m.hemi.sky);
    m.hemi.sky = tone(m.hemi.sky, 'ambient');
    m.hemi.intensity *= y / Math.max(1e-6, linearLuminance(m.hemi.sky));
    return m;
  }

  function evaluate(t, extras = {}) {
    const { daylight: live = daylight, points = [], spots = [], areas = null, hemi = null, window: opening = null, ...rest } = extras;
    const base = authored || naturalMood(live);
    const lights = pool ? pool.evaluate(t) : null;
    let ambient = hemi;
    if (!authored && room && lights) {
      // Irradiance adds linearly, so mix the warm bounce into the sky and ground tones.
      const b = pool.roomBounce(room.surfaceArea, room.reflectance ?? 0.35);
      const e = (b.lux * exposure.scale) / Math.max(1e-6, linearLuminance(b.color));
      const up = base.hemi.sky.map((v, c) => v * base.hemi.intensity + b.color[c] * e);
      const down = base.hemi.ground.map((v, c) => v * base.hemi.intensity + b.color[c] * e * 0.8);
      const peak = Math.max(...up, 1e-9);
      ambient = { sky: up.map((v) => v / peak), ground: down.map((v) => v / peak), intensity: peak, ...(hemi || {}) };
    }
    const areaList = areas || opening || lights?.areas ? [...(lights?.areas || []), ...(opening?.areas || []), ...(areas || [])] : null;
    return composeLighting(base, {
      ...rest,
      ...(ambient ? { hemi: ambient } : {}),
      points: lights ? [...lights.points, ...points] : points,
      spots: [...(lights?.spots || []), ...(opening?.spots || []), ...spots],
      ...(opening?.shafts?.length ? { shafts: opening.shafts } : {}),
      ...(areaList ? { areas: areaList } : {}),
    });
  }

  /** Unoccluded lux at `position` for the scene as lit at time `t`. */
  const meter = (t, position, normal = null) =>
    illuminanceAt(evaluate(t), position, { exposureScale: exposure ? exposure.scale : 1, normal });
  if (meterAt) {
    // Meter with steady flames so exposure cannot depend on the sampled instant.
    const keyLux = Math.max(1e-4, meter(0, meterAt));
    const { meterAt: _drop, ...rest } = opts.exposure;
    exposure = createExposure({ ...rest, keyLux });
    pool?.setExposure(exposure);
  }

  return {
    evaluate,
    meter,
    /** Moves flame meshes; call inside a world's `update`. */
    update: (t) => pool?.update(t),
    /** Camera balance and house envelope applied to a colour, for backdrops and air. */
    tone,
    pool,
    get exposure() {
      return exposure;
    },
    sky,
  };
}

/**
 * Invisible slab that blocks light like a lighting flag. Cut-away room shells have no
 * ceiling, so without one the sun or moon pours over the wall tops instead of through the
 * window. It writes no colour or depth and only appears in shadow maps.
 */
export function createLightFlag(K, parent, { x = 0, y = 2.9, z = 0, width = 6, depth = 6, height = 0.04, name = 'LightFlag' } = {}) {
  for (const [v, k] of [[width, 'width'], [depth, 'depth'], [height, 'height']]) {
    if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`createLightFlag: ${k} must be positive`);
  }
  const material = new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  material.name = 'lightFlag';
  const mesh = new T.Mesh(new T.BoxGeometry(width, height, depth), material);
  mesh.name = name;
  mesh.position.set(x, y + height / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  Object.assign(mesh.userData, { nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxAtmospheric: true });
  if (parent) parent.add(mesh);
  return mesh;
}

/**
 * Flags the open sides of a cut-away room shell: the missing ceiling, both open walls, and
 * the back corner, where filtered shadow lookups would let a hairline of sun past the joint.
 * Returns the meshes, so a scene can hide them when no natural light is used.
 */
export function createRoomLightFlags(K, parent, { width, depth, height }) {
  const flag = (name, x, y, z, w, d, h) => createLightFlag(K, parent, { name, x, y, z, width: w, depth: d, height: h });
  return [
    flag('FlagCeiling', 0, height + 0.02, 0, width + 0.5, depth + 0.5, 0.04),
    flag('FlagRight', width / 2 + 0.06, 0, 0, 0.05, depth + 0.5, height),
    flag('FlagFront', 0, 0, depth / 2 + 0.06, width + 0.5, 0.05, height),
    flag('FlagCorner', -width / 2 - 0.12, 0, -depth / 2 - 0.02, 0.2, 0.36, height),
  ];
}

/** Room surface area in square metres for the bounce estimate, from a shell's `info`. */
export function roomSurfaceArea({ width, depth, height }) {
  if (!(width > 0) || !(depth > 0) || !(height > 0)) {
    throw new RangeError('roomSurfaceArea: width, depth, and height must be positive metres');
  }
  return 2 * (width * depth + width * height + depth * height);
}
