/**
 * NEngine Fire Elements: Hearth, Torch, Brazier, Bonfire, Embers & Smoke
 *
 * A fire is described by its heat release and burning diameter. Flame height, pulse rate,
 * lean, ember throw, plume rise, and the light it gives all follow from those two numbers
 * and the wind field. Flames are a handful of overlapping tongues shaped in the vertex
 * shader; `flicker` drives tongues and light from one state, so they cannot drift apart.
 */

import * as T from '../core/three.js';
import { clamp, hash2 } from '../core/math.js';
import { tagEmitter } from '../core/emitter_tags.js';
import { createDriftTable, createWindField, createWindSample } from '../kinematics/wind_field.js';
import {
  emberGlow, emberPath, emberTemperature, fireState, FIRE_TYPES, flameTilt, forEachFirePop, plumeHeight, plumeRadius,
} from '../kinematics/fire_plume.js';
import { kelvinToLinear } from '../core/lighting_palettes.js';
import { createMarkBatch, DEFAULT_TONES } from './element_marks.js';
import { tagFurniture, tagProp } from '../validation/spatial_tags.js';
import { expose, seat, solidSpan, uid } from './common.js';

const TAU = Math.PI * 2;
const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
const STILL = createWindField({ speed: 0 });

const FLAME_VERTEX = `
attribute vec3 iBase;
attribute vec4 iForm;
uniform float uTime, uPulse, uStretch, uWidth, uRise;
uniform vec2 uLean;
uniform float uUpright;
varying float vUp, vFace, vHeat;
void main() {
  float y = position.y;
  float height = iForm.y * uStretch;
  // Necks and bulges form at the base and ride up at the speed of the gas.
  float ride = uTime * uPulse - y * height * uPulse / uRise + iForm.z;
  float swell = 1.0 + 0.20 * y * sin(6.2831853 * ride);
  float r = iForm.x * uWidth * swell;
  float side = 0.55 * iForm.x * y * y;
  vec3 p = vec3(position.x * r, y * height, position.z * r);
  p.x += side * sin(6.2831853 * (0.61 * ride) + 1.7 * iForm.z) + uLean.x * height * pow(y, 1.35);
  p.z += side * cos(6.2831853 * (0.53 * ride) + 2.9 * iForm.z) + uLean.y * height * pow(y, 1.35);
  // Wind tips the flame over; it does not make it longer.
  p.y *= uUpright;
  vec4 mv = modelViewMatrix * vec4(iBase + p, 1.0);
  vec3 n = normalize(normalMatrix * vec3(normal.x, normal.y * 0.35, normal.z));
  vFace = abs(n.z);
  vUp = y;
  vHeat = iForm.w;
  gl_Position = projectionMatrix * mv;
}`;

const FLAME_FRAGMENT = `
varying float vUp, vFace, vHeat;
uniform vec3 uCore, uBody, uTip;
uniform float uGain;
void main() {
  float inner = smoothstep(0.30, 0.95, vFace);
  float up = clamp(vUp, 0.0, 1.0);
  vec3 c = mix(uBody, uTip, smoothstep(0.45, 1.0, up));
  c = mix(c, uCore, inner * (1.0 - smoothstep(0.18, 0.72, up)) * vHeat);
  float alpha = smoothstep(0.02, 0.62, vFace) * smoothstep(0.0, 0.07, up) * (1.0 - smoothstep(0.62, 1.0, up));
  gl_FragColor = vec4(c * uGain, alpha * (0.52 + 0.40 * vHeat * inner));
}`;

function tongueGeometry() {
  const rows = 18;
  const around = 14;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= rows; i++) {
    const u = i / rows;
    const r = Math.sin(Math.PI * u ** 0.62) ** 0.85 * (1 - 0.35 * u);
    for (let j = 0; j <= around; j++) {
      const a = (j / around) * TAU;
      pos.push(r * Math.cos(a), u, r * Math.sin(a));
    }
  }
  const w = around + 1;
  for (let i = 0; i < rows; i++) for (let j = 0; j < around; j++) {
    const a = i * w + j;
    idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Flame body over a burning area. `drive(flicker, level, glow)` is an emitter drive hook.
 *
 *   diameter, heatReleaseKw   size of the fire
 *   tongues   overlapping flames, default 3 to 7 by size
 */
export function createFlameBody(K, parent, opts = {}) {
  const { diameter = 0.44, heatReleaseKw = 32, seed = 1, spread = 0.55 } = opts;
  const state = fireState({ heatReleaseKw, diameter });
  const tongues = opts.tongues ?? clamp(Math.round(3 + 4 * Math.sqrt(diameter)), 1, 9);
  if (!Number.isInteger(tongues) || tongues < 1 || tongues > 12) throw new RangeError('createFlameBody: tongues must be an integer in [1, 12]');
  const unit = tongueGeometry();
  const geometry = new T.InstancedBufferGeometry();
  geometry.index = unit.index;
  geometry.setAttribute('position', unit.attributes.position);
  geometry.setAttribute('normal', unit.attributes.normal);
  const base = new Float32Array(tongues * 3);
  const form = new Float32Array(tongues * 4);
  for (let i = 0; i < tongues; i++) {
    const inner = i === 0 ? 0 : 0.35 + 0.65 * Math.sqrt(i / tongues);
    const a = i * 2.39996 + seed;
    base[i * 3] = inner * spread * 0.5 * diameter * Math.cos(a);
    base[i * 3 + 2] = inner * spread * 0.5 * diameter * Math.sin(a);
    const tall = i === 0 ? 1.08 : 0.55 + 0.42 * hash2(i, 3, seed);
    form[i * 4] = Math.min(0.30 * diameter, 0.17 * state.height) * (i === 0 ? 1.12 : 0.72 + 0.4 * hash2(i, 5, seed));
    form[i * 4 + 1] = state.height * tall;
    form[i * 4 + 2] = hash2(i, 7, seed);
    form[i * 4 + 3] = i === 0 ? 1 : 0.55 + 0.4 * hash2(i, 11, seed);
  }
  geometry.setAttribute('iBase', new T.InstancedBufferAttribute(base, 3));
  geometry.setAttribute('iForm', new T.InstancedBufferAttribute(form, 4));
  geometry.instanceCount = tongues;
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: false, side: T.FrontSide,
    uniforms: {
      uTime: { value: 0 }, uPulse: { value: state.frequency }, uRise: { value: state.riseSpeed }, uStretch: { value: 1 }, uWidth: { value: 1 }, uLean: { value: new T.Vector2() }, uUpright: { value: 1 }, uGain: { value: 1 },
      uCore: { value: new T.Color(1.35, 0.98, 0.52) }, uBody: { value: new T.Color(1.15, 0.46, 0.10) }, uTip: { value: new T.Color(0.62, 0.14, 0.03) },
    },
    vertexShader: FLAME_VERTEX,
    fragmentShader: FLAME_FRAGMENT,
  });
  material.name = 'flameBody';
  const mesh = new T.Mesh(geometry, material);
  mesh.name = uid('FlameBody', opts.name);
  if (opts.x !== undefined || opts.y !== undefined || opts.z !== undefined) {
    mesh.position.set(opts.x ?? 0, opts.y ?? 0, opts.z ?? 0);
  }
  mesh.frustumCulled = false;
  mesh.renderOrder = 7;
  Object.assign(mesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxOpen: 'flame' });
  parent.add(mesh);
  const u = material.uniforms;
  return {
    mesh, state, tongues,
    setTime(t) {
      u.uTime.value = t;
    },
    drive(f, level = 1, glow = null) {
      mesh.visible = level > 0.02;
      u.uStretch.value = Math.max(0.05, f.height * Math.min(1.4, level));
      u.uWidth.value = f.width * Math.sqrt(Math.min(1.4, level));
      // Mesh rotations from the flicker state, turned into the share of the height that lies over.
      const tilt = Math.hypot(f.leanX, f.leanZ);
      const angle = Math.min(1.3, tilt);
      const over = tilt > 1e-9 ? Math.sin(angle) / tilt : 1;
      u.uLean.value.set(-f.leanZ * over, f.leanX * over);
      u.uUpright.value = Math.cos(angle);
      // Under a camera exposure, flames keep their own colour and only shift in level.
      u.uGain.value = f.gain * (glow ? clamp(0.55 * glow.radiance, 0.8, 1.35) : 1);
    },
  };
}

/**
 * Smoke that rises with the heat, bends over in wind, and widens as it mixes. Puffs leave
 * the source evenly and each follows the drift of the air since its own birth.
 *
 * `flame` (metres) starts the smoke at the tip of a flame that tall, leaning as it leaned
 * when that smoke was born.
 *
 * `api.update(t, { wind, tones, density })`; `api.sampleRise(age, windSpeed)` gives height.
 */
export function createSmokePlume(K, parent, opts = {}) {
  const fn = 'createSmokePlume';
  const { heatReleaseKw = 32, source = [0, 0.6, 0], life = 6.5, capacity = 44, opacity = 0.46, color = [0.17, 0.165, 0.165], startRadius = 0.07, seed = 1, taper = 1, flame = 0 } = opts;
  if (!(heatReleaseKw > 0) || !(life > 0.2)) throw new RangeError(`${fn}: heatReleaseKw and life must be positive`);
  const g = seat(K.dynamic(parent, uid('SmokePlume', opts.name)), {});
  const puffs = createMarkBatch(g, { kind: 'puff', capacity, name: `${g.name}.puffs`, shade: [0.52, 0.52, 0.56], renderOrder: 11 });
  const tables = new WeakMap();
  const moved = [0, 0];
  const w = createWindSample();
  const world = new T.Vector3();
  const height = (age, speed) => plumeHeight(age, heatReleaseKw, speed);
  const lit = 0.235 * heatReleaseKw ** 0.4;
  const lo = [0, 0, 0];
  const hi = [0, 0, 0];
  // Centre line of the plume for air that left the source `age` seconds before `t`.
  function point(t, age, speed, p3, table, wind, out) {
    const z = height(age, speed);
    table.leaving(t - age, t, moved);
    // Air near the ground moves less; use the share at the height the smoke has reached.
    const carry = Math.min(1.25, wind.mean(source[1] + 0.6 * z + 0.2, t) / p3);
    out[0] = carry * moved[0];
    out[1] = z;
    out[2] = carry * moved[1];
    if (flame > 0) {
      wind.sample(world.x, world.y + source[1], world.z, t - age, w);
      const tilt = flameTilt(w.speed, heatReleaseKw);
      const reach = w.speed > 1e-6 ? (flame * Math.sin(tilt)) / w.speed : 0;
      out[0] += w.x * reach;
      out[1] += flame * Math.cos(tilt);
      out[2] += w.z * reach;
    }
  }
  function update(t, { wind = STILL, tones = DEFAULT_TONES, density = 1, glow = null } = {}) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.update: t must be finite`);
    puffs.begin();
    if (density > 0.01) {
      let table = tables.get(wind);
      if (!table) tables.set(wind, (table = createDriftTable(wind, { height: 3, back: life + 1, ahead: 0.5 })));
      g.getWorldPosition(world);
      table.load(t, world.x, world.z);
      const speed = wind.mean(Math.max(1, source[1] + 1), t);
      const p3 = Math.max(1e-3, wind.mean(3, t));
      const step = (0.5 * life) / capacity;
      for (let i = 0; i < capacity; i++) {
        const q = t / life + i / capacity;
        const n = Math.floor(q);
        const age = (q - n) * life;
        const u = age / life;
        // Centre line just before and after this puff; the puff covers the stretch between.
        point(t, Math.max(0.001, age - step), speed, p3, table, wind, lo);
        point(t, age + step, speed, p3, table, wind, hi);
        const z = height(age, speed);
        const mid = 0.5 * (lo[1] + hi[1]);
        const radius = plumeRadius(z, heatReleaseKw, speed, startRadius) * (0.86 + 0.28 * hash2(i, n, seed));
        const a = TAU * hash2(i, n, seed + 5);
        const stray = 0.26 * radius * smooth(0, 0.4, u);
        // The whole column meanders slowly as it climbs, more the higher it is.
        const bend = 0.55 * radius * smooth(0.1, 0.8, u);
        const mx = bend * Math.sin(1.9 * z - 1.3 * t + seed);
        const mz = bend * Math.cos(1.5 * z - 1.1 * t + 2.3 * seed);
        // Firelight reaches the underside of the smoke for about two flame lengths.
        const heat = glow ? 0.34 * Math.exp(-z / (1.6 * lit)) : 0;
        // Overlap grows as puffs crowd each other, so thin them to keep the column even.
        const gap = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        const even = clamp((0.55 * (gap + 0.12 * radius)) / radius, 0.18, 1);
        puffs.push(
          source[0] + 0.5 * (lo[0] + hi[0]) + mx + stray * Math.cos(a), source[1] + mid + 0.35 * stray * Math.sin(2 * a), source[2] + 0.5 * (lo[2] + hi[2]) + mz + stray * Math.sin(a),
          0.62 * (hi[0] - lo[0]), 0.62 * (hi[1] - lo[1]), 0.62 * (hi[2] - lo[2]), radius,
          opacity * density * even * smooth(0, 0.012, u) * (1 - smooth(0.35, 1, u)) ** taper * Math.sqrt(startRadius / (startRadius + 0.35 * radius)), 0,
          color[0] * (1.8 * (tones.zenith[0] + tones.horizon[0]) + 0.9 * tones.sun[0]) + heat * (glow?.[0] ?? 0),
          color[1] * (1.8 * (tones.zenith[1] + tones.horizon[1]) + 0.9 * tones.sun[1]) + heat * (glow?.[1] ?? 0),
          color[2] * (1.8 * (tones.zenith[2] + tones.horizon[2]) + 0.9 * tones.sun[2]) + heat * (glow?.[2] ?? 0),
        );
      }
    }
    puffs.commit();
    return g;
  }
  update(0, {});
  return expose(g, { update, sampleRise: height }, {}, { kind: 'smoke', heatReleaseKw, life, capacity, batches: { puffs }, budget: capacity });
}

const EMBER_LUT = Array.from({ length: 65 }, (_, i) => kelvinToLinear(1000 + (i / 64) * 1000));

/** Glowing fragments thrown out by the pops of a wood fire. */
export function createEmbers(K, parent, { heatReleaseKw = 32, source = [0, 0.3, 0], spread = 0.12, capacity = 72, life = 2.6, moisture = 0.4, seed = 1, drizzle = 5, name } = {}) {
  const g = seat(K.dynamic(parent, uid('Embers', name)), {});
  const sparks = createMarkBatch(g, { kind: 'streak', capacity, name: `${g.name}.sparks`, minPixels: 0.75, renderOrder: 12 });
  const p = [0, 0, 0];
  const before = [0, 0, 0];
  const O = [0, 0, 0];
  const V = [0, 0, 0];
  const A = [0, 0, 0];
  const shape = { lag: 0.28, fall: 0.9 };
  const world = new T.Vector3();
  const tables = new WeakMap();
  const moved = [0, 0];
  let table = null;
  const rise = 0.42 * 1.03 * (0.7 * heatReleaseKw) ** (1 / 3);
  const popOpts = { heatReleaseKw, moisture, seed };
  let popLevel = 1;
  let popTime = 0;
  function onPop(time, strength, sparkCount) {
    const id = Math.round(time * 1000);
    for (let j = 0; j < sparkCount * 2; j++) throwOne(popTime - time, id, j, strength, popLevel);
  }
  function throwOne(age, i, j, strength, gain) {
    const az = TAU * hash2(i, j, seed + 3);
    const out = (0.35 + 0.9 * hash2(i, j, seed + 5)) * strength;
    const r = spread * Math.sqrt(hash2(i, j, seed + 11));
    O[0] = source[0] + r * Math.cos(az);
    O[1] = source[1];
    O[2] = source[2] + r * Math.sin(az);
    V[0] = out * Math.cos(az);
    V[1] = (1.6 + 2.2 * hash2(i, j, seed + 7)) * (0.5 + 0.5 * strength) * Math.min(1.8, 0.6 + rise * 0.5);
    V[2] = out * Math.sin(az);
    shape.lag = 0.22 + 0.16 * hash2(i, j, seed + 13);
    shape.fall = 0.5 + 0.8 * hash2(i, j, seed + 17);
    // Mean air the fragment has met since it was thrown.
    if (age > 1e-6) {
      table.leaving(popTime - age, popTime, moved);
      A[0] = moved[0] / age;
      A[2] = moved[1] / age;
    } else A[0] = A[2] = 0;
    emberPath(age, O, V, A, shape, p);
    emberPath(Math.max(0, age - 1 / 90), O, V, A, shape, before);
    const kelvin = emberTemperature(age, 1300, 0.75 + 0.7 * hash2(i, j, seed + 19));
    const glow = emberGlow(kelvin);
    if (glow <= 0 || p[1] < 0.004) return;
    const c = EMBER_LUT[Math.round(clamp((kelvin - 1000) / 1000, 0, 1) * 64)];
    const e = 1.6 * glow * gain;
    sparks.push(p[0], p[1], p[2], 0.5 * (p[0] - before[0]), 0.5 * (p[1] - before[1]), 0.5 * (p[2] - before[2]), 0.0034, Math.min(1, glow * 1.6) * smooth(0, 0.05, age), 0, c[0] * e, c[1] * e, c[2] * e);
  }
  function update(t, { wind = STILL, level = 1 } = {}) {
    sparks.begin();
    if (level > 0.02) {
      g.getWorldPosition(world);
      table = tables.get(wind);
      if (!table) tables.set(wind, (table = createDriftTable(wind, { height: Math.max(1, source[1] + 0.8), back: life + 0.5, ahead: 0.5 })));
      table.load(t, world.x, world.z);
      A[1] = rise;
      popTime = t;
      popLevel = level;
      forEachFirePop(t - life, t, popOpts, onPop);
      // A few fragments leave quietly between the pops.
      for (let i = 0; i < drizzle; i++) {
        const q = t / life + hash2(i, 23, seed);
        const n = Math.floor(q);
        throwOne((q - n) * life, i + 500, n, 0.35, level);
      }
    }
    sparks.commit();
    return g;
  }
  update(0, {});
  return expose(g, { update }, {}, { kind: 'embers', capacity, batches: { sparks }, budget: capacity });
}

function buildFuel(K, g, kind, name, s, seed) {
  const { m } = K;
  if (kind === 'torch') {
    // Bound resin head on a turned shaft, held or set in a bracket.
    K.cyl(g, m.walnut ?? m.oak, 0, 0.46, 0, 0.017, 0.92, 12, 0.021).name = `${name}.shaft`;
    K.lathe(g, m.bark ?? m.walnut, [[0, 0.90], [0.034, 0.90], [0.052, 0.95], [0.056, 1.02], [0.046, 1.08], [0, 1.09]], 0, 0, 0, 16).name = `${name}.head`;
    for (let i = 0; i < 3; i++) K.ring(g, m.castIron, 0, 0.93 + 0.05 * i, 0, 0.049 + 0.004 * i, 0.004, 20, 6).name = `${name}.binding.${i}`;
    return { top: 1.06, footprint: 0.06, height: 1.1 };
  }
  if (kind === 'brazier') {
    K.lathe(g, m.bronzeDark, [[0, 0], [0.15, 0], [0.155, 0.018], [0.06, 0.05], [0.032, 0.20], [0.036, 0.46], [0, 0.47]], 0, 0, 0, 20).name = `${name}.stem`;
    K.turnHollow(g, m.bronzeDark, [[0, 0.44], [0.08, 0.44], [0.19, 0.50], [0.235, 0.60], [0.245, 0.62]], [[0.215, 0.62], [0.20, 0.585], [0.13, 0.52], [0, 0.51]], 0, 0, 0, 24).name = `${name}.bowl`;
    return { top: 0.585, footprint: 0.25, height: 0.62 };
  }
  const logs = kind === 'bonfire' ? 9 : 4;
  const R = 0.5 * s.diameter;
  if (kind === 'hearth') {
    K.boxOn(g, m.castIron, 0, 0, 0, 0.74, 0.03, 0.42).name = `${name}.hearthPlate`;
    for (const sx of [-1, 1]) {
      K.boxOn(g, m.castIron, sx * 0.21, 0.03, 0, 0.026, 0.055, 0.36).name = `${name}.firedog`;
      K.lathe(g, m.castIron, [[0, 0.03], [0.018, 0.03], [0.014, 0.13], [0.022, 0.15], [0.016, 0.175], [0, 0.18]], sx * 0.21, 0, 0.19, 12).name = `${name}.finial`;
    }
    for (let i = 0; i < logs; i++) {
      const y = i < 3 ? 0.115 : 0.185;
      const z = i < 3 ? (i - 1) * 0.105 : 0.02;
      const log = K.cyl(g, m.bark ?? m.walnut, 0.02 * (i - 1), y, z, 0.040 - 0.004 * (i % 2), 0.56 - 0.05 * i, 10, 0.036);
      log.rotation.set(0, i === 3 ? 0.42 : 0.07 * (i - 1), Math.PI / 2, 'YXZ');
      log.name = `${name}.log.${i}`;
    }
    return { top: 0.17, footprint: 0.37, height: 0.22 };
  }
  // Bonfire: logs leaning into a cone inside a ring of field stones.
  for (let i = 0; i < logs; i++) {
    const a = (i / logs) * TAU + 0.2 * hash2(i, 3, seed);
    const foot = R * 0.92;
    const len = 0.92 * s.diameter;
    K.rod(g, m.bark ?? m.walnut, [Math.cos(a) * foot, 0.035, Math.sin(a) * foot], [Math.cos(a + 0.35) * 0.07, len * 0.72, Math.sin(a + 0.35) * 0.07], 0.042 + 0.012 * hash2(i, 5, seed), 9).name = `${name}.log.${i}`;
  }
  const stones = 15;
  for (let i = 0; i < stones; i++) {
    const a = (i / stones) * TAU;
    const r = 0.085 + 0.035 * hash2(i, 7, seed);
    const stone = K.egg(g, m.ashlar, Math.cos(a) * R * 1.42, r * 0.52, Math.sin(a) * R * 1.42, r * 1.15, r * 0.72, r, 12);
    stone.rotation.y = a;
    stone.name = `${name}.stone.${i}`;
  }
  return { top: 0.12, footprint: R * 1.42 + 0.13, height: 0.72 * 0.92 * s.diameter };
}

const LIGHT_SOURCE_FOR = { torch: 'torch', brazier: 'brazier', hearth: 'hearth', bonfire: 'bonfire' };

/**
 * A complete fire: fuel, flames, embers, smoke, and a tagged light source.
 *
 *   kind   'hearth' | 'torch' | 'brazier' | 'bonfire'
 *   heatReleaseKw, diameter   override the type's size
 *   smoke, embers   false leaves them out
 *
 * Per frame: `api.update(t, { wind, tones, level })` in a world's `update`, then the emitter
 * pool's `update(t)`, which shapes the flames and the light from one flicker state.
 */
export function createFire(K, parent, opts = {}) {
  const fn = 'createFire';
  const { kind = 'hearth', seed = 1, smoke = true, embers = true, moisture = 0.4 } = opts;
  if (!Object.hasOwn(LIGHT_SOURCE_FOR, kind)) throw new RangeError(`${fn}: kind must be one of ${Object.keys(LIGHT_SOURCE_FOR).join(', ')} (got "${String(kind)}")`);
  const type = FIRE_TYPES[kind];
  const s = fireState({ heatReleaseKw: opts.heatReleaseKw ?? type.heatReleaseKw, diameter: opts.diameter ?? type.diameter });
  const name = uid('Fire', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const fuel = buildFuel(K, g, kind, name, s, seed);

  const coals = K.mat('#2A1C16', 0.95, 0, { emissive: '#D4541C', emissiveIntensity: 0.6, unique: true });
  coals.name = 'emberBed';
  if (kind !== 'torch') {
    const n = kind === 'bonfire' ? 22 : 11;
    for (let i = 0; i < n; i++) {
      const a = i * 2.39996;
      const r = 0.42 * s.diameter * Math.sqrt((i + 0.5) / n);
      const lump = K.egg(g, coals, Math.cos(a) * r, fuel.top - 0.04 - (kind === 'hearth' ? 0.09 : 0), Math.sin(a) * r * (kind === 'hearth' ? 0.55 : 1), 0.038, 0.022, 0.032, 8);
      lump.name = `${name}.coal.${i}`;
    }
  }
  const seatY = kind === 'bonfire' ? 0.10 : fuel.top - (kind === 'hearth' ? 0.06 : 0.02);
  const body = K.dynamic(g, `${name}.flames`, 0, seatY, 0);
  const flame = createFlameBody(K, body, { ...s, seed, name: `${name}.body`, spread: kind === 'torch' ? 0.3 : 0.62, tongues: opts.tongues });
  if (kind === 'hearth') body.scale.set(1.25, 1, 0.72);
  // Air moves in world axes, so sparks and smoke hang in a frame that undoes the fire's turn.
  const air = K.dynamic(g, `${name}.air`, 0, 0, 0);
  const ember = embers ? createEmbers(K, air, { heatReleaseKw: s.heatReleaseKw, source: [0, seatY + 0.12, 0], spread: 0.32 * s.diameter, moisture, seed, capacity: kind === 'bonfire' ? 110 : 56, drizzle: kind === 'bonfire' ? 9 : 4, name: `${name}.embers` }) : null;
  const plume = smoke ? createSmokePlume(K, air, {
    heatReleaseKw: s.heatReleaseKw, source: [0, seatY, 0], flame: Math.max(0.12, 0.60 * s.height - 0.5 * plumeHeight(0.08, s.heatReleaseKw, 0)), startRadius: 0.22 * s.diameter + 0.02, capacity: kind === 'bonfire' ? 56 : 38,
    life: kind === 'bonfire' ? 5.5 : 5, opacity: kind === 'torch' ? 0.30 : 0.46, seed, name: `${name}.smoke`,
  }) : null;

  const light = K.anchor(g, `${name}.light`, 0, seatY + 0.42 * s.height, 0);
  const emitter = tagEmitter(g, {
    source: LIGHT_SOURCE_FOR[kind], anchor: light, size: [0.8 * s.diameter, s.height], flicker: { diameter: s.diameter },
    look: { color: '#E8904A', intensity: { torch: 1.9, brazier: 2.3, hearth: 2.8, bonfire: 9 }[kind], distance: kind === 'bonfire' ? 9 : 5, decay: 2 },
    drive(f, level, glow) {
      flame.drive(f, level, glow);
      coals.emissiveIntensity = 0.25 + 0.55 * f.gain * Math.min(1.2, level);
    },
  });

  const w = createWindSample();
  const world = new T.Vector3();
  const glow = [0.9, 0.34, 0.08];
  function update(t, { wind = STILL, tones = DEFAULT_TONES, level = 1, density = 1 } = {}) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.update: t must be finite`);
    light.getWorldPosition(world);
    wind.sample(world.x, world.y, world.z, t, w);
    const tilt = flameTilt(w.speed, s.heatReleaseKw);
    const yaw = g.rotation.y;
    const dx = w.speed > 1e-6 ? w.x / w.speed : 0;
    const dz = w.speed > 1e-6 ? w.z / w.speed : 0;
    // The flame body lives in the fire's own frame.
    const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const lz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
    emitter.flicker.draught = clamp(0.75 + 0.5 * (w.speed / s.riseSpeed), 0, 1.6);
    emitter.flicker.windLeanX = tilt * lz;
    emitter.flicker.windLeanZ = -tilt * lx;
    flame.setTime(t);
    air.rotation.y = -yaw;
    emitter.state.level = clamp(level, 0, 2);
    if (ember) ember.userData.api.update(t, { wind, level });
    if (plume) plume.userData.api.update(t, { wind, tones, density: density * Math.min(1, level), glow });
    return g;
  }
  const extent = fuel.footprint;
  if (kind === 'torch') tagProp(g, { id: name, key: Boolean(opts.key) });
  else tagFurniture(g, { id: name, kind: 'fire', solids: [solidSpan('fire', -extent, extent, 0, fuel.height, -extent, extent)], grounded: true, corridorExempt: true });
  update(0, {});
  flame.drive({ height: 1, width: 1, leanX: 0, leanZ: 0, gain: 1 }, 1, null);
  return expose(g, { update, setTime: (t) => update(t) }, { light, flame: body }, {
    kind, ...s, tongues: flame.tongues, moisture, light: { color: '#E8904A', intensity: emitter.look.intensity, distance: emitter.look.distance, decay: 2 },
    parts: { flame, ember, plume }, budget: (ember?.userData.info.budget ?? 0) + (plume?.userData.info.budget ?? 0),
  });
}
