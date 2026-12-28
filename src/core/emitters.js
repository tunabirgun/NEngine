/**
 * NEngine Emitter Pool: Descriptors to Fixed Light Slots
 *
 * Turns the emitter descriptors found in a scene (see `emitter_tags.js` for the contract)
 * into point, spot, and area slots of the existing rig. Slot assignment is static: priority
 * descending, then id, never camera distance or brightness, so lights cannot trade slots
 * mid-shot. Evaluation reuses its slot objects and allocates nothing per frame.
 */

import * as T from './three.js';
import { clamp } from './math.js';
import { LIGHT_SLOTS, SPOT_SLOTS_MAX } from './lighting_rig.js';
import { AREA_SLOTS_MAX } from './area_lights.js';
import { createFlickerState, evalFlicker } from './flicker.js';
import { resolveLightSource } from './light_sources.js';
import { collectEmitters, compareEmitters, emitterLevel, emitterNits } from './emitter_tags.js';
import { coneSolidAngle, emitterSolidAngle, interreflectedLux, lumensToNits } from './photometry.js';
import {
  applyGel,
  chromaticityToLinear,
  constrainLightColor,
  linearLuminance,
  peakNormalize,
  whiteBalance,
} from './light_color.js';
import { hexToLinear } from '../themes/index.js';

// Share of lamp flux a reflector or shade puts into its beam.
export const LUMINAIRE_EFFICIENCY = 0.7;
const AREA_SHAPES = new Set(['rect', 'disc', 'tube']);
const TUBE_REFLECTOR_WIDTH = 0.12;
const GLOW_MIN = 0.75;
const GLOW_MAX = 2.4;

function check(ok, fn, message) {
  if (!ok) throw new RangeError(`${fn}: ${message}`);
}

/**
 * Light colour of an emitter as linear RGB with peak 1, plus filter transmission.
 * `constrained` keeps it inside the house envelope.
 */
export function emitterColor(e, { white = null, adaptation = 0.75, constrained = false, theme = undefined, strength = 'restrained' } = {}) {
  const src = resolveLightSource(e.source);
  let color = e.color
    ? peakNormalize(typeof e.color === 'string' ? hexToLinear(e.color) : e.color)
    : src.chroma && e.kelvin == null
      ? [src.chroma[0], src.chroma[1], src.chroma[2]]
      : chromaticityToLinear({ kelvin: e.kelvin ?? src.kelvin.value, duv: e.duv ?? src.duv });
  let transmission = 1;
  if (e.gel) {
    const g = applyGel(color, e.gel);
    color = g.color;
    transmission = g.transmission;
  }
  if (white) color = peakNormalize(whiteBalance(color, white, adaptation));
  if (constrained) color = constrainLightColor(color, { theme, strength });
  return { color, transmission };
}

/** Physical peak candela of an emitter at level 1, including beam shaping. */
export function emitterCandela(e) {
  if (e.beam) return (e.lumens * LUMINAIRE_EFFICIENCY) / coneSolidAngle(e.beam.angle);
  return e.lumens / emitterSolidAngle(e.shape);
}

const _pos = new T.Vector3();
const _axis = new T.Vector3();
const _quat = new T.Quaternion();
const lookColor = (c) => (typeof c === 'string' ? hexToLinear(c) : [c[0], c[1], c[2]]);

/**
 * Builds a pool over the emitters under `root` (or a ready list).
 *
 *   mode        'look' uses each descriptor's authored light (emitters without a `look` are
 *               listed in `dropped`); 'physical' derives intensity from flux and needs
 *               `exposure`
 *   exposure    from `createExposure`
 *   white, adaptation   camera balance in kelvin and its strength
 *   constrained, theme, strength   keep colours inside the budget of a `LIGHT_STRENGTHS` level
 *   flicker     false freezes light output at its mean
 *   focus       [x, y, z] or Object3D that free-radiating key sources aim their shadow at
 *   maxPoints, maxSpots, maxAreas   slot budget; areas need a rig created with `areaLights`
 *   softShadows   true when the rig was created with `softShadows`, for true penumbra widths
 *   heroSpill   share of a shadowed free source kept in an unshadowed point (default 0.18)
 *
 * Overflow emitters are listed in `dropped`, never silently merged; give them a `group`.
 */
export function createEmitterPool(root, opts = {}) {
  const fn = 'createEmitterPool';
  const {
    mode = 'look',
    exposure = null,
    white = null,
    adaptation = 0.75,
    constrained = false,
    theme = undefined,
    flicker = true,
    focus = null,
    maxPoints = LIGHT_SLOTS.point,
    shadowSpots = undefined,
    maxSpots = shadowSpots ?? LIGHT_SLOTS.spot,
    maxAreas = 0,
    heroSpill = 0.18,
    softShadows = false,
    strength = 'restrained',
    loopPeriod = 0,
  } = opts;
  check(mode === 'look' || mode === 'physical', fn, `mode must be "look" or "physical" (got "${String(mode)}")`);
  check(mode === 'look' || exposure?.scale > 0, fn, 'physical mode needs an exposure from createExposure');
  check(Number.isInteger(maxPoints) && maxPoints >= 0 && maxPoints <= LIGHT_SLOTS.point, fn, `maxPoints must be in [0, ${LIGHT_SLOTS.point}]`);
  check(Number.isInteger(maxSpots) && maxSpots >= 0 && maxSpots <= SPOT_SLOTS_MAX, fn, `maxSpots must be in [0, ${SPOT_SLOTS_MAX}]`);
  check(Number.isInteger(maxAreas) && maxAreas >= 0 && maxAreas <= AREA_SLOTS_MAX, fn, `maxAreas must be in [0, ${AREA_SLOTS_MAX}]`);

  const emitters = Array.isArray(root) ? root.slice().sort(compareEmitters) : collectEmitters(root);
  let k = exposure ? exposure.scale : 1;

  // One record per light: a lone emitter, or every member of a group at its flux centroid.
  const records = [];
  const groups = new Map();
  for (const e of emitters) {
    if (e.group !== null && groups.has(e.group)) {
      groups.get(e.group).members.push(e);
      continue;
    }
    const rec = {
      members: [e], states: [], colors: [], seen: [], pos: [0, 0, 0], axis: [0, 0, 1],
      point: null, spot: null, area: null, output: 0, assigned: false,
    };
    if (e.group !== null) groups.set(e.group, rec);
    records.push(rec);
  }

  const points = [];
  const spots = [];
  const areas = [];
  const assigned = [];
  const dropped = [];
  const makePoint = () => ({ color: [0, 0, 0], intensity: 0, pos: [0, 2, 0], distance: 0, decay: 2 });
  const makeSpot = () => ({
    color: [0, 0, 0], intensity: 0, pos: [0, 2, 0], target: [0, 0, 0],
    distance: 0, angle: 0.6, penumbra: 0.6, decay: 2, shadowRadius: 3.2,
  });
  const makeArea = () => ({ color: [0, 0, 0], intensity: 0, pos: [0, 2, 0], target: [0, 0, 0], width: 1, height: 1 });

  for (const rec of records) {
    const lead = rec.members[0];
    for (const e of rec.members) {
      rec.states.push(createFlickerState());
      rec.colors.push(null);
      rec.seen.push(null, null, null, null);
      e.flicker.flames = Math.max(e.flicker.flames ?? 1, e.count);
    }
    if (mode === 'look') {
      const look = rec.members.find((e) => e.look)?.look;
      if (look && points.length < maxPoints) {
        rec.point = makePoint();
        rec.point.distance = look.distance;
        rec.point.decay = look.decay;
        points.push(rec.point);
        rec.assigned = true;
      }
    } else {
      const flat = AREA_SHAPES.has(lead.shape) && !lead.beam;
      if (flat && areas.length < maxAreas) {
        rec.area = makeArea();
        const [w, h] = lead.size;
        rec.area.width = w;
        rec.area.height = lead.shape === 'tube' ? Math.max(h, TUBE_REFLECTOR_WIDTH) : h;
        areas.push(rec.area);
        rec.assigned = true;
      }
      const wantsSpot = lead.beam !== null || (lead.shadow !== false && !flat && focus !== null) || lead.shadow === true;
      if (wantsSpot && spots.length < maxSpots) {
        rec.spot = makeSpot();
        spots.push(rec.spot);
        rec.assigned = true;
      }
      const needsPoint = !rec.area && !(lead.beam && rec.spot);
      if (needsPoint && points.length < maxPoints) {
        rec.point = makePoint();
        points.push(rec.point);
        rec.assigned = true;
      }
    }
    for (const e of rec.members) (rec.assigned ? assigned : dropped).push(e.id);
  }

  const colorOpts = { white, adaptation, constrained, theme, strength };
  // Recomputes a member's colour only when one of its colour inputs changed.
  function syncColor(rec, i) {
    const e = rec.members[i];
    const s = rec.seen;
    const at = i * 4;
    const a = mode === 'look' ? (e.look?.color ?? null) : e.color;
    if (rec.colors[i] && s[at] === a && s[at + 1] === e.kelvin && s[at + 2] === e.duv && s[at + 3] === e.gel) return;
    s[at] = a;
    s[at + 1] = e.kelvin;
    s[at + 2] = e.duv;
    s[at + 3] = e.gel;
    if (mode === 'look') rec.colors[i] = e.look ? { color: lookColor(e.look.color), transmission: 1 } : null;
    else rec.colors[i] = emitterColor(e, colorOpts);
  }
  for (const rec of records) for (let i = 0; i < rec.members.length; i++) syncColor(rec, i);

  function focusPoint(out) {
    if (focus?.isObject3D) {
      focus.getWorldPosition(_pos);
      out[0] = _pos.x;
      out[1] = _pos.y;
      out[2] = _pos.z;
    } else {
      out[0] = focus[0];
      out[1] = focus[1];
      out[2] = focus[2];
    }
    return out;
  }

  // What a luminous mesh should show: the light's own colour at its exposed luminance.
  const glow = { color: [1, 1, 1], radiance: 1 };

  /**
   * Moves every flame mesh to time `t` and, in physical mode, sets luminous meshes to their
   * exposed brightness. Call from a world's `update`.
   */
  function update(t, callOpts = null) {
    const lp = callOpts?.loopPeriod > 0 ? callOpts.loopPeriod : loopPeriod;
    for (const rec of records) {
      for (let i = 0; i < rec.members.length; i++) {
        const e = rec.members[i];
        if (!e.drive) continue;
        syncColor(rec, i);
        evalFlicker(t, e.flicker, rec.states[i], lp);
        if (mode === 'physical') {
          const c = rec.colors[i].color;
          glow.color[0] = c[0];
          glow.color[1] = c[1];
          glow.color[2] = c[2];
          // A visible source always outshines the set, and never exceeds the shoulder's reach.
          glow.radiance = clamp((emitterNits(e) * k) / Math.max(0.05, linearLuminance(c)), GLOW_MIN, GLOW_MAX);
        }
        e.drive(rec.states[i], emitterLevel(e), mode === 'physical' ? glow : null);
      }
    }
  }

  const bounce = { lumens: 0, color: [0, 0, 0] };
  const extras = { points, spots, ...(maxAreas > 0 ? { areas } : {}) };
  const aim = [0, 0, 0];
  const mix = [0, 0, 0];
  const tint = [0, 0, 0];

  function put(slot, rec, intensity) {
    for (let q = 0; q < 3; q++) {
      slot.color[q] = tint[q];
      slot.pos[q] = rec.pos[q];
    }
    slot.intensity = intensity;
  }

  /** Writes light slots for time `t` and returns `{ points, spots, areas? }` for `composeLighting`. */
  function evaluate(t, callOpts = null) {
    const lp = callOpts?.loopPeriod > 0 ? callOpts.loopPeriod : loopPeriod;
    bounce.lumens = 0;
    bounce.color[0] = bounce.color[1] = bounce.color[2] = 0;
    for (const rec of records) {
      const lead = rec.members[0];
      let weight = 0;
      let value = 0;
      let flux = 0;
      mix[0] = mix[1] = mix[2] = 0;
      rec.pos[0] = rec.pos[1] = rec.pos[2] = 0;
      for (let i = 0; i < rec.members.length; i++) {
        const e = rec.members[i];
        syncColor(rec, i);
        const c = rec.colors[i];
        if (!c) continue;
        evalFlicker(t, e.flicker, rec.states[i], lp);
        const level = emitterLevel(e) * (flicker ? rec.states[i].gain : 1);
        // Position weights ignore state so a dimmed member never drags the light around.
        const w = Math.max(1e-6, mode === 'look' ? e.look.intensity : e.lumens);
        e.anchor.getWorldPosition(_pos);
        rec.pos[0] += _pos.x * w;
        rec.pos[1] += _pos.y * w;
        rec.pos[2] += _pos.z * w;
        weight += w;
        const amount = mode === 'look' ? e.look.intensity * level : emitterCandela(e) * level * c.transmission;
        const y = mode === 'look' ? 1 : Math.max(1e-6, linearLuminance(c.color));
        mix[0] += (c.color[0] / y) * amount;
        mix[1] += (c.color[1] / y) * amount;
        mix[2] += (c.color[2] / y) * amount;
        value += amount;
        const lm = e.lumens * level * c.transmission;
        flux += lm;
        bounce.lumens += lm;
        const cy = Math.max(1e-6, linearLuminance(c.color));
        for (let q = 0; q < 3; q++) bounce.color[q] += (c.color[q] / cy) * lm;
      }
      if (weight > 0) {
        rec.pos[0] /= weight;
        rec.pos[1] /= weight;
        rec.pos[2] /= weight;
      }
      rec.output = value;
      // Peak-1 colour; intensity keeps the photometric (or authored) total.
      const peak = Math.max(mix[0], mix[1], mix[2]);
      const single = mode === 'look' && rec.members.length === 1 && rec.colors[0] !== null;
      const intensity = single ? value : peak * (mode === 'look' ? 1 : k);
      const inv = peak > 0 ? 1 / peak : 0;
      for (let q = 0; q < 3; q++) tint[q] = single ? rec.colors[0].color[q] : mix[q] * inv;
      if (rec.area || lead.beam || rec.spot) {
        lead.anchor.getWorldQuaternion(_quat);
        _axis.set(lead.axis[0], lead.axis[1], lead.axis[2]).normalize().applyQuaternion(_quat);
        rec.axis[0] = _axis.x;
        rec.axis[1] = _axis.y;
        rec.axis[2] = _axis.z;
      }
      if (rec.area) {
        const a = rec.area;
        // Re-express flux as luminance over the slot's face.
        const nits = lumensToNits(flux, a.width * a.height);
        put(a, rec, value > 0 ? (intensity * nits) / value : 0);
        for (let q = 0; q < 3; q++) a.target[q] = a.pos[q] + rec.axis[q];
      }
      if (rec.spot) {
        const s = rec.spot;
        if (lead.beam) {
          put(s, rec, intensity);
          s.angle = lead.beam.angle;
          s.penumbra = lead.beam.penumbra;
          for (let q = 0; q < 3; q++) s.target[q] = s.pos[q] + rec.axis[q] * 3;
        } else {
          put(s, rec, intensity * (rec.area ? 0.35 : 1));
          if (focus) focusPoint(aim);
          else for (let q = 0; q < 3; q++) aim[q] = s.pos[q] + rec.axis[q];
          const d = Math.max(0.05, Math.hypot(aim[0] - s.pos[0], aim[1] - s.pos[1], aim[2] - s.pos[2]));
          for (let q = 0; q < 3; q++) s.target[q] = aim[q];
          s.angle = 1.18;
          s.penumbra = 0.55;
          // Filter radius from emitter size: half the penumbra at a gap equal to the throw.
          const width = Math.max(lead.size[0], lead.size[1] * 0.5) * Math.sqrt(lead.count);
          const texel = (2 * d * Math.tan(s.angle)) / 2048;
          s.shadowRadius = clamp((0.25 * width) / texel, 1.5, softShadows ? 14 : 4);
        }
      }
      if (rec.point) put(rec.point, rec, intensity * (rec.spot && !lead.beam ? heroSpill : 1));
    }
    return extras;
  }

  return {
    mode,
    flicker: Boolean(flicker),
    emitters,
    assigned,
    dropped,
    records,
    bounce,
    update,
    evaluate,
    /** Changes exposure without reassigning slots. */
    setExposure(next) {
      check(next?.scale > 0, fn, 'setExposure needs an exposure from createExposure');
      k = next.scale;
    },
    /** Mean room bounce in lux for the current output, `{ lux, color }`. */
    roomBounce(surfaceArea, reflectance = 0.35) {
      return {
        lux: interreflectedLux(bounce.lumens, surfaceArea, reflectance),
        color: peakNormalize(bounce.color),
      };
    },
    counts: () => ({ point: points.length, spot: spots.length, area: areas.length, dropped: dropped.length }),
  };
}
