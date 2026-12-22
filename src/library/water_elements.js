/**
 * NEngine Water Elements: Open Water, Shore, River, Fountain Water & Drips
 *
 * All surfaces are one kind of sheet. For every wave the sheet stores, per vertex, the phase
 * accumulated across the local depth, the local wavenumber, and the local amplitude; the
 * vertex shader adds up sines for the height and the fragment shader for the slope, so ripples
 * finer than the mesh keep their true length and direction. Because the wavenumber solves the dispersion relation at
 * each depth, swell shortens, steepens, and turns toward a beach without any extra rule.
 */

import * as T from '../core/three.js';
import { clamp, hash2 } from '../core/math.js';
import {
  ballistic, breakingHeight, breakupLength, channelSpeed, flightTime, GRAVITY, groupSpeed, jetSpeed, seaComponents, standingWavenumber,
  strandDiameter, swash, waveOmega, wavenumberFor,
} from '../kinematics/water_waves.js';
import { createMarkBatch, DEFAULT_TONES, lampLight } from './element_marks.js';
import { expose, seat, uid } from './common.js';

const TAU = Math.PI * 2;
export const SHEET_WAVES = 8;
const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

const SHEET_VERTEX = `
attribute vec4 aPhase0, aPhase1, aWave0, aWave1, aAmp0, aAmp1;
attribute float aDepth;
uniform vec4 uOmega0, uOmega1, uGain0, uGain1;
uniform float uTime, uSwash;
varying vec4 vPhase0, vPhase1, vSteep0, vSteep1;
varying vec3 vWorld;
varying float vDepth, vCrest;
varying vec2 vSide;
void main() {
  vSide = vec2(uv.y, uv.x);
  vec4 p0 = aPhase0 - uOmega0 * uTime, p1 = aPhase1 - uOmega1 * uTime;
  vec4 s0 = sin(p0), s1 = sin(p1);
  vec4 a0 = aAmp0 * uGain0, a1 = aAmp1 * uGain1;
  float top = uv.x;
  float lift = dot(a0, s0) + dot(a1, s1);
  // Steeper crests and flatter troughs, second-order Stokes shape.
  lift += 0.5 * (dot(a0 * a0 * aWave0, 1.0 - 2.0 * s0 * s0) + dot(a1 * a1 * aWave1, 1.0 - 2.0 * s1 * s1)) * -1.0;
  float run = uSwash * (1.0 - smoothstep(0.0, 0.10, aDepth));
  vec3 pos = position;
  pos.y += top * (lift + run);
  vPhase0 = p0;
  vPhase1 = p1;
  vSteep0 = a0 * aWave0 * top;
  vSteep1 = a1 * aWave1 * top;
  vCrest = lift;
  vDepth = aDepth + lift + run;
  vec4 world = modelMatrix * vec4(pos, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const SHEET_FRAGMENT = `
varying vec4 vPhase0, vPhase1, vSteep0, vSteep1;
uniform vec4 uHeadX0, uHeadX1, uHeadZ0, uHeadZ1;
varying vec3 vWorld;
varying float vDepth, vCrest;
varying vec2 vSide;
uniform vec3 uDeep, uShallow, uZenith, uHorizon, uSun, uSunDir, uFoam;
uniform float uClarity, uCrestScale, uFoamLine, uCaps, uOpacity;
void main() {
  // No film where the bed stands clear of the water, and no far walls behind the block.
  if (vDepth <= 0.0006 || (vSide.x > 0.5 && !gl_FrontFacing)) discard;
  // Slope of the drawn waves; a wave fades out before it gets finer than the pixels can show.
  vec4 k0 = vSteep0 * cos(vPhase0) * (1.0 - smoothstep(1.0, 2.6, fwidth(vPhase0)));
  vec4 k1 = vSteep1 * cos(vPhase1) * (1.0 - smoothstep(1.0, 2.6, fwidth(vPhase1)));
  vec2 slope = vec2(dot(k0, uHeadX0) + dot(k1, uHeadX1), dot(k0, uHeadZ0) + dot(k1, uHeadZ1));
  vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 v = isOrthographic ? normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])) : normalize(cameraPosition - vWorld);
  float facing = clamp(dot(n, v), 0.0, 1.0);
  float mirror = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
  vec3 r = reflect(-v, n);
  vec3 sky = mix(uHorizon, uZenith, 1.0 - exp(-2.6 * max(0.0, r.y)));
  // Light scattered back: greener where thin, and glowing through raised crests.
  float thin = exp(-max(0.0, vDepth) * uClarity);
  float glow = clamp(0.5 + 0.5 * vCrest * uCrestScale, 0.0, 1.0);
  vec3 body = mix(uDeep, uShallow, clamp(thin * 0.85 + 0.30 * glow * glow, 0.0, 1.0));
  vec3 c = mix(body, sky, mirror);
  float glint = pow(max(0.0, dot(r, uSunDir)), 180.0);
  c += uSun * glint * 0.9;
  // Foam only where water thins on the beach and on the steepest crests.
  float edge = uFoamLine * (1.0 - smoothstep(0.004, 0.020, vDepth)) * smoothstep(0.0, 0.003, vDepth);
  float steep = length(slope);
  // A thin veil on the very crest, never a solid patch.
  float cap = 0.38 * uCaps * smoothstep(0.72, 0.96, glow) * smoothstep(0.20, 0.40, steep);
  c = mix(c, uFoam, clamp(edge + cap, 0.0, 0.92));
  float alpha = mix(uOpacity * smoothstep(0.0, 0.05, vDepth) , 1.0, clamp(edge + cap, 0.0, 1.0));
  // Through the cut: light fades with depth below the surface.
  if (vSide.x > 0.5) {
    c = mix(uDeep, uShallow, 0.55 * pow(vSide.y, 1.6));
    alpha = 0.985;
  }
  gl_FragColor = vec4(c, alpha);
}`;

/**
 * Builds a wave sheet over the rectangle `width` x `length` (local x, z), centred.
 *
 *   waves     up to 8 `{ k | omega, amplitude, heading, phase, omega }`
 *   depthAt   `(x, z) => metres`, default constant `depth`; negative inland of a beach
 *   shore     heading in radians that depth varies along (needed with `depthAt`)
 */
function createWaveSheet(K, parent, { width, length, cell, depth = 2, depthAt = null, shore = 0, waves, name, colors, opacity = 0.94, clarity = 1.6, foamLine = 0, caps = 0, skirt = null }) {
  const nx = clamp(Math.round(width / cell), 8, 260);
  const nz = clamp(Math.round(length / cell), 8, 260);
  const verts = (nx + 1) * (nz + 1);
  const position = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const aDepth = new Float32Array(verts);
  const phase = [new Float32Array(verts * 4), new Float32Array(verts * 4)];
  const wave = [new Float32Array(verts * 4), new Float32Array(verts * 4)];
  const amp = [new Float32Array(verts * 4), new Float32Array(verts * 4)];
  const sx = Math.sin(shore);
  const sz = Math.cos(shore);

  // Cross-shore tables: phase integral and wavenumber against distance along the shore axis.
  const N = 512;
  const reach = Math.abs(sx) * width / 2 + Math.abs(sz) * length / 2;
  const tables = waves.map((w) => {
    const h0 = depthAt ? Math.max(0.05, depthAt(-sx * reach, -sz * reach)) : depth;
    const omega = w.omega ?? waveOmega(w.k, h0);
    const k0 = w.k ?? wavenumberFor(omega, h0);
    const still = w.fixed === true;
    const dir = w.heading - shore;
    const along = k0 * Math.sin(dir);
    const K_ = new Float64Array(N + 1);
    const S = new Float64Array(N + 1);
    const A = new Float64Array(N + 1);
    const cg0 = groupSpeed(k0, h0);
    let sum = 0;
    let last = 0;
    for (let i = 0; i <= N; i++) {
      const s = ((i / N) * 2 - 1) * reach;
      const h = depthAt ? Math.max(0.012, depthAt(sx * s, sz * s)) : depth;
      const k = depthAt && !still ? wavenumberFor(omega, h) : k0;
      const across = Math.sign(Math.cos(dir) || 1) * Math.sqrt(Math.max(0, k * k - along * along));
      if (i > 0) sum += 0.5 * (across + last) * ((2 * reach) / N);
      last = across;
      K_[i] = k;
      S[i] = sum;
      // Shoaling keeps the energy flux; breaking caps the height at the local limit.
      const grown = w.amplitude * Math.sqrt(cg0 / Math.max(0.05, groupSpeed(k, h)));
      A[i] = Math.min(grown, 0.39 * h, 0.5 * breakingHeight(k, h));
    }
    return { K: K_, S, A, along, omega: w.drift !== undefined ? w.drift : omega, phase: w.phase ?? 0, heading: w.heading };
  });

  for (let iz = 0; iz <= nz; iz++) {
    for (let ix = 0; ix <= nx; ix++) {
      const i = iz * (nx + 1) + ix;
      const x = (ix / nx - 0.5) * width;
      const z = (iz / nz - 0.5) * length;
      position[i * 3] = x;
      position[i * 3 + 2] = z;
      uv[i * 2] = 1;
      aDepth[i] = depthAt ? depthAt(x, z) : depth;
      const s = clamp(((x * sx + z * sz) / reach) * 0.5 + 0.5) * N;
      const j = Math.min(N - 1, Math.floor(s));
      const f = s - j;
      const c = -x * sz + z * sx;
      for (let w = 0; w < SHEET_WAVES; w++) {
        const at = i * 4 + (w % 4);
        const half = w < 4 ? 0 : 1;
        const tb = tables[w];
        if (!tb) continue;
        phase[half][at] = tb.S[j] + (tb.S[j + 1] - tb.S[j]) * f - tb.along * c + tb.phase;
        wave[half][at] = tb.K[j] + (tb.K[j + 1] - tb.K[j]) * f;
        amp[half][at] = tb.A[j] + (tb.A[j + 1] - tb.A[j]) * f;
      }
    }
  }
  // Cut sides: the rim is repeated twice, once riding the waves and once on the bed.
  const rim = [];
  if (skirt) {
    for (let ix = 0; ix <= nx; ix++) rim.push(nz * (nx + 1) + ix);
    for (let iz = nz; iz >= 0; iz--) rim.push(iz * (nx + 1) + nx);
    for (let ix = nx; ix >= 0; ix--) rim.push(ix);
    for (let iz = 0; iz <= nz; iz++) rim.push(iz * (nx + 1));
  }
  const grow = (array, size, fill) => {
    const out = new Float32Array(array.length + rim.length * 2 * size);
    out.set(array);
    rim.forEach((v, i) => {
      for (let half = 0; half < 2; half++) for (let c = 0; c < size; c++) out[array.length + (i * 2 + half) * size + c] = fill ? fill(v, half, c) : array[v * size + c];
    });
    return out;
  };
  const index = [];
  for (let i = 0; i + 1 < rim.length; i++) {
    const a = verts + i * 2;
    index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * (nx + 1) + ix;
      const b = a + nx + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(grow(position, 3, (v, half, c) => (c === 1 && half ? skirt(position[v * 3], position[v * 3 + 2]) : position[v * 3 + c])), 3));
  geometry.setAttribute('uv', new T.BufferAttribute(grow(uv, 2, (_v, half, c) => (c === 0 ? 1 - half : 1)), 2));
  geometry.setAttribute('aDepth', new T.BufferAttribute(grow(aDepth, 1), 1));
  for (let h = 0; h < 2; h++) {
    geometry.setAttribute(`aPhase${h}`, new T.BufferAttribute(grow(phase[h], 4), 4));
    geometry.setAttribute(`aWave${h}`, new T.BufferAttribute(grow(wave[h], 4), 4));
    geometry.setAttribute(`aAmp${h}`, new T.BufferAttribute(grow(amp[h], 4), 4));
  }
  geometry.setIndex(index);
  geometry.computeBoundingSphere();

  const vec = (pick) => [0, 4].map((o) => new T.Vector4(...[0, 1, 2, 3].map((q) => (tables[o + q] ? pick(tables[o + q]) : 0))));
  const [o0, o1] = vec((b) => b.omega);
  const [x0, x1] = vec((b) => Math.sin(b.heading));
  const [z0, z1] = vec((b) => Math.cos(b.heading));
  const total = tables.reduce((q, b) => q + b.A[0], 0);
  const hue = { deep: '#1B2E38', shallow: '#4F7A78', foam: '#D8DDDA', ...colors };
  const lin = (hex) => new T.Color(hex);
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: true, side: T.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uSwash: { value: 0 },
      uOmega0: { value: o0 }, uOmega1: { value: o1 }, uHeadX0: { value: x0 }, uHeadX1: { value: x1 }, uHeadZ0: { value: z0 }, uHeadZ1: { value: z1 },
      uGain0: { value: new T.Vector4(1, 1, 1, 1) }, uGain1: { value: new T.Vector4(1, 1, 1, 1) },
      uDeep: { value: lin(hue.deep) }, uShallow: { value: lin(hue.shallow) }, uFoam: { value: lin(hue.foam) },
      uZenith: { value: new T.Color(0.2, 0.24, 0.3) }, uHorizon: { value: new T.Color(0.26, 0.29, 0.33) }, uSun: { value: new T.Color(0, 0, 0) }, uSunDir: { value: new T.Vector3(0, 1, 0) },
      uClarity: { value: clarity }, uCrestScale: { value: total > 1e-6 ? 1 / total : 0 }, uFoamLine: { value: foamLine }, uCaps: { value: caps }, uOpacity: { value: opacity },
    },
    vertexShader: SHEET_VERTEX,
    fragmentShader: SHEET_FRAGMENT,
  });
  material.name = 'waterSheet';
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;
  Object.assign(mesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxOpen: 'water' });
  parent.add(mesh);
  const base = { deep: lin(hue.deep), shallow: lin(hue.shallow), foam: lin(hue.foam) };

  function light(tones) {
    const u = material.uniforms;
    const e = 0.55 * (tones.zenith[1] + tones.horizon[1]) + 0.5 * tones.sun[1] * Math.max(0, tones.sunDir[1]);
    u.uZenith.value.setRGB(...tones.zenith);
    u.uHorizon.value.setRGB(...tones.horizon);
    u.uSun.value.setRGB(...tones.sun);
    u.uSunDir.value.set(...tones.sunDir);
    u.uDeep.value.copy(base.deep).multiplyScalar(2.4 * e);
    u.uShallow.value.copy(base.shallow).multiplyScalar(2.4 * e);
    u.uFoam.value.copy(base.foam).multiplyScalar(1.15 * e);
  }
  /** Same sum as the shader, for floating things and audits (local metres). */
  function heightAt(x, z, t) {
    const s = clamp(((x * sx + z * sz) / reach) * 0.5 + 0.5) * N;
    const j = Math.min(N - 1, Math.floor(s));
    const f = s - j;
    const c = -x * sz + z * sx;
    let y = 0;
    for (const tb of tables) {
      const a = tb.A[j] + (tb.A[j + 1] - tb.A[j]) * f;
      const k = tb.K[j] + (tb.K[j + 1] - tb.K[j]) * f;
      const q = Math.sin(tb.S[j] + (tb.S[j + 1] - tb.S[j]) * f - tb.along * c + tb.phase - tb.omega * t);
      y += a * q - 0.5 * a * a * k * (1 - 2 * q * q);
    }
    return y;
  }
  return { mesh, material, tables, light, heightAt, vertices: verts };
}

/**
 * A cut block of open water under wind: sea or pond chop, with optional swell.
 *
 *   wind     mean 10 m wind in m/s, or a wind field
 *   toward   heading in degrees when `wind` is a number
 *   fetch    metres of open water upwind; Infinity for a developed sea
 *   swell    `{ height, wavelength, toward }` from a distant wind
 *   patch    longest wind wave drawn, default 1.1 x the smaller side
 *
 * `api.update(t, { tones, gain })`; `api.heightAt(x, z, t)` floats things.
 */
export function createOpenWater(K, parent, opts = {}) {
  const fn = 'createOpenWater';
  const { width = 9, length = 6.4, depth = 4, wind = 5, toward = 58, fetch = Infinity, swell = null, seed = 1, block = 0.9, cell = 0.055 } = opts;
  if (!(width > 0.5) || !(length > 0.5) || !(depth > 0.01)) throw new RangeError(`${fn}: width, length, and depth must be positive metres`);
  const speed = wind?.isWindField ? wind.speed : wind;
  const heading = wind?.isWindField ? (wind.toward ?? (Math.atan2(wind.heading(0)[0], wind.heading(0)[2]) * 180) / Math.PI) : toward;
  const patch = opts.patch ?? 1.1 * Math.min(width, length);
  const waves = seaComponents({ speed, fetch, toward: heading, depth, patch, swell, seed, count: SHEET_WAVES });
  const g = seat(K.dynamic(parent, uid('OpenWater', opts.name)), opts);
  // Whitecaps start near Beaufort 3 to 4 and are common from 5.
  const caps = smooth(4.5, 11, speed);
  const sheet = createWaveSheet(K, g, { width, length, cell, depth, waves, name: `${g.name}.surface`, colors: opts.colors, caps, opacity: opts.opacity ?? 1, skirt: block > 0 ? () => -block : null });
  function update(t, { tones = DEFAULT_TONES, gain = 1 } = {}) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.update: t must be finite`);
    sheet.material.uniforms.uTime.value = t;
    sheet.material.uniforms.uGain0.value.setScalar(gain);
    sheet.material.uniforms.uGain1.value.setScalar(gain);
    sheet.light(tones);
    return g;
  }
  update(0);
  return expose(g, { update, heightAt: sheet.heightAt }, {}, { kind: 'open_water', width, length, depth, speed, waves, vertices: sheet.vertices });
}

/**
 * Sloping beach with waves that shorten, grow, and break toward the shore, and a thin wash
 * that runs up fast and drains back slowly. Local -z is seaward.
 */
export function createShore(K, parent, opts = {}) {
  const fn = 'createShore';
  const { width = 9, length = 7, slope = 0.09, waterline = 0.6, wind = 4, swell = { height: 0.16, wavelength: 3.4 }, seed = 1, sand = '#B79F78', period = null } = opts;
  if (!(slope > 0.01 && slope < 0.6)) throw new RangeError(`${fn}: slope must be within (0.01, 0.6)`);
  const g = seat(K.dynamic(parent, uid('Shore', opts.name)), opts);
  const shoreZ = length * (waterline - 0.5) + 0;
  const depthAt = (_x, z) => slope * (shoreZ - z);
  const deepest = depthAt(0, -length / 2);
  // Swell comes straight in; wind chop rides on it.
  const waves = seaComponents({ speed: wind, fetch: 400, toward: 0, depth: deepest, patch: 1.2, count: 5, seed });
  for (const w of waves) w.heading = 0.35 * Math.sin(w.heading * 3.1);
  const omega = waveOmega(TAU / swell.wavelength, deepest);
  waves.push({ k: TAU / swell.wavelength, omega, amplitude: 0.5 * swell.height, heading: 0, phase: 0 });
  const sheet = createWaveSheet(K, g, { width, length, cell: 0.05, depthAt, shore: 0, waves, name: `${g.name}.surface`, colors: opts.colors, foamLine: 0.85, caps: 0.5, clarity: 5, opacity: 0.9, skirt: (_x, z) => Math.min(0, -depthAt(0, z)) - 0.002 });

  // The bed is a closed wedge of sand.
  const bed = new T.BufferGeometry();
  const y0 = -deepest;
  const y1 = -depthAt(0, length / 2);
  const base = y0 - 0.25;
  const hx = width / 2;
  const hz = length / 2;
  const p = [-hx, y0, -hz, hx, y0, -hz, hx, y1, hz, -hx, y1, hz, -hx, base, -hz, hx, base, -hz, hx, base, hz, -hx, base, hz];
  const idx = [0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  bed.setAttribute('position', new T.Float32BufferAttribute(p, 3));
  bed.setIndex(idx);
  const flat = bed.toNonIndexed();
  flat.computeVertexNormals();
  flat.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(flat.attributes.position.count * 2), 2));
  const sandMat = K.mat(sand, 0.94, 0, { unique: true });
  sandMat.name = 'beachSand';
  const bedMesh = K.mesh(g, flat, sandMat);
  bedMesh.name = `${g.name}.bed`;
  bedMesh.receiveShadow = true;
  bedMesh.castShadow = true;
  Object.assign(bedMesh.userData, { nxSurfaceWeather: 'sand' });

  const cycle = period ?? TAU / omega;
  const runup = Math.min(0.12, 0.9 * Math.sqrt(swell.height * swell.wavelength) * slope + 0.02);
  function level(t) {
    return runup * (0.72 * swash(t / cycle) + 0.28 * swash(t / (1.618 * cycle) + 0.37)) - 0.25 * runup;
  }
  function update(t, { tones = DEFAULT_TONES } = {}) {
    sheet.material.uniforms.uTime.value = t;
    sheet.material.uniforms.uSwash.value = level(t);
    sheet.light(tones);
    return g;
  }
  update(0);
  return expose(g, { update, heightAt: sheet.heightAt, washLevel: level }, {}, { kind: 'shore', width, length, slope, shoreZ, runup, period: cycle, waves, deepest, bed: bedMesh, vertices: sheet.vertices });
}

/**
 * A straight reach of river flowing along +x. Speed follows Manning's formula; the surface
 * carries waves that stand still against the stream, ripples that ride down with it, and
 * slender flow lines that move faster in mid-stream than near the banks.
 */
export function createRiver(K, parent, opts = {}) {
  const fn = 'createRiver';
  const { length = 9, width = 3, depth = 0.45, slope = 0.004, roughness = 0.035, lines = 26, seed = 1 } = opts;
  if (!(width > 0.3) || !(depth > 0.02) || !(slope > 0)) throw new RangeError(`${fn}: width, depth, and slope must be positive`);
  const radius = (width * depth) / (width + 2 * depth);
  const speed = channelSpeed(radius, slope, roughness);
  const g = seat(K.dynamic(parent, uid('River', opts.name)), opts);
  const waves = [];
  const ks = standingWavenumber(speed, depth);
  if (ks > 0 && ks < 60) {
    waves.push({ k: ks, omega: 0.001, drift: 0, fixed: true, amplitude: Math.min(0.022, 0.10 / ks), heading: Math.PI / 2 + 0.22, phase: 0.4 });
    waves.push({ k: ks, omega: 0.001, drift: 0, fixed: true, amplitude: Math.min(0.016, 0.07 / ks), heading: Math.PI / 2 - 0.31, phase: 2.1 });
  }
  for (let i = 0; i < 4; i++) {
    const k = TAU / (0.22 + 0.20 * i);
    const heading = Math.PI / 2 + (hash2(i, 5, seed) - 0.5) * 1.5;
    // Seen from the bank a ripple moves with the stream plus its own speed.
    waves.push({ k, fixed: true, drift: waveOmega(k, depth) + k * Math.sin(heading) * speed, amplitude: 0.0022 + 0.0012 * i, heading, phase: TAU * hash2(i, 9, seed) });
  }
  const sheet = createWaveSheet(K, g, { width: length, length: width, cell: 0.05, depth, waves, name: `${g.name}.surface`, colors: { deep: '#22352F', shallow: '#5E7A62', ...opts.colors }, clarity: 2.2, opacity: 0.93 });
  const flow = createMarkBatch(g, { kind: 'slick', capacity: lines, name: `${g.name}.flow`, renderOrder: 6 });
  // Open-channel profile across the stream: fastest in the middle, slow at the banks.
  const speedAt = (z) => speed * 1.22 * (1 - Math.abs((2 * z) / width) ** 2.6 * 0.86);
  const c = [0, 0, 0];
  function update(t, { tones = DEFAULT_TONES } = {}) {
    sheet.material.uniforms.uTime.value = t;
    sheet.light(tones);
    flow.begin();
    for (let i = 0; i < lines; i++) {
      const z = (hash2(i, 13, seed) - 0.5) * width * 0.92;
      const v = speedAt(z);
      const span = length + 1.2;
      const u = (((v * t) / span + hash2(i, 17, seed)) % 1 + 1) % 1;
      const x = (u - 0.5) * span;
      const half = 0.10 + 0.22 * hash2(i, 19, seed) * (v / speed);
      const fade = smooth(0, 0.6, length / 2 - Math.abs(x)) * (0.5 + 0.5 * hash2(i, 23, seed));
      c[0] = tones.horizon[0] * 1.5;
      c[1] = tones.horizon[1] * 1.5;
      c[2] = tones.horizon[2] * 1.5;
      flow.push(x, sheet.heightAt(x, z, t) + 0.004, z, half, 0, 0, 0.010 + 0.012 * hash2(i, 29, seed), 0.42 * fade, 0, c[0], c[1], c[2]);
    }
    flow.commit();
    return g;
  }
  update(0);
  return expose(g, { update, heightAt: sheet.heightAt, speedAt }, {}, { kind: 'river', length, width, depth, speed, standingWavelength: ks > 0 ? TAU / ks : 0, waves, batches: { flow }, budget: lines, vertices: sheet.vertices });
}

/**
 * Running water for `createStoneFountain`: a rising centre jet, four nozzle arcs, a sheet
 * falling from the bowl that narrows and tears into strands, and rings where it all lands.
 * Every path is ballistic; speeds come from the height or reach asked for.
 */
export function createFountainWater(K, fountain, opts = {}) {
  const fn = 'createFountainWater';
  const info = fountain?.userData?.info;
  if (!(info?.waterRadius > 0) || !(info?.spoutY > 0)) throw new RangeError(`${fn}: expected a fountain from createStoneFountain`);
  const { jetHeight = 0.42, seed = 1, nozzles = 4, sheet = true } = opts;
  if (!(jetHeight >= 0 && jetHeight <= 4)) throw new RangeError(`${fn}: jetHeight must be within [0, 4]`);
  const g = K.dynamic(fountain, uid('FountainWater', opts.name));
  const perJet = 46;
  const perArc = 30;
  const perStrand = 13;
  const strands = 16;
  const capacity = perJet * 2 + nozzles * perArc + strands * perStrand;
  const beads = createMarkBatch(g, { kind: 'bead', capacity, name: `${g.name}.water`, minPixels: 0.7 });
  const rings = createMarkBatch(g, { kind: 'ring', capacity: 48, name: `${g.name}.rings`, renderOrder: 9 });

  const top = info.tierHeight;
  const bowl = info.bowlY - 0.05;
  const v0 = jetSpeed(jetHeight);
  const jetFlight = flightTime(v0, top, bowl);
  const jetD = 0.017;
  // Nozzle arcs rise at 52 degrees and must land inside the bowl.
  const reach = 0.72 * info.bowlRadius - info.nozzleRadius * 0.4;
  const climb = 52 * (Math.PI / 180);
  const dropY = info.spoutY - 0.025 - bowl;
  const va = Math.sqrt((GRAVITY * reach * reach) / (2 * Math.cos(climb) ** 2 * (reach * Math.tan(climb) + dropY)));
  const arcFlight = reach / (va * Math.cos(climb));
  const arcD = 0.008;
  // The sheet leaves the rim almost flat and slow.
  const lip = 0.32;
  const rimR = info.bowlRadius * 1.02;
  const fallTime = Math.sqrt((2 * (info.bowlY - info.waterY)) / GRAVITY);
  const p = [0, 0, 0];
  const c = [0, 0, 0];
  const spot = new T.Vector3();

  let film = null;
  if (sheet) {
    const sides = info.shape === 'octagonal' ? 8 : 24;
    const rows = 22;
    const cols = 5;
    const pos = [];
    const uvs = [];
    const idx = [];
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * TAU;
      const a1 = ((s + 1) / sides) * TAU;
      const at = pos.length / 3;
      for (let r = 0; r <= rows; r++) {
        const tau_ = (r / rows) * fallTime;
        const y = info.bowlY - 0.5 * GRAVITY * tau_ * tau_;
        const R = rimR + lip * tau_;
        for (let q = 0; q <= cols; q++) {
          // Surface tension draws each falling pane together toward its middle.
          const w = 0.5 + (q / cols - 0.5) * (0.92 - 0.34 * (tau_ / fallTime));
          const x = R * (Math.sin(a0) * (1 - w) + Math.sin(a1) * w);
          const z = R * (Math.cos(a0) * (1 - w) + Math.cos(a1) * w);
          pos.push(x, y, z);
          uvs.push(q / cols + s * 1.37, tau_);
        }
      }
      for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
        const i = at + r * (cols + 1) + q;
        idx.push(i, i + cols + 1, i + 1, i + 1, i + cols + 1, i + cols + 2);
      }
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(idx);
    geometry.computeVertexNormals();
    const material = new T.ShaderMaterial({
      transparent: true, depthWrite: false, side: T.DoubleSide,
      uniforms: { uTime: { value: 0 }, uFall: { value: fallTime }, uTone: { value: new T.Color(0.4, 0.45, 0.5) } },
      vertexShader: `
varying vec2 vUv;
varying vec3 vN;
void main() {
  vUv = uv;
  vN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      // Marks ride down at the water's own speed because uv.y is time since the rim.
      fragmentShader: `
varying vec2 vUv;
varying vec3 vN;
uniform float uTime, uFall;
uniform vec3 uTone;
void main() {
  float age = vUv.y / uFall;
  float across = fract(vUv.x);
  float side = floor(vUv.x);
  float lane = 0.5 + 0.30 * cos(6.2831853 * (1.9 * across + 0.37 * side)) + 0.20 * cos(6.2831853 * (4.3 * across + 0.61 * side));
  float run = 0.5 + 0.5 * sin(6.2831853 * (3.1 * (uTime - vUv.y) + 0.9 * side + 0.8 * across));
  float torn = smoothstep(0.35, 1.0, age);
  float body = mix(1.0, smoothstep(0.34, 0.72, lane), torn);
  float rim = pow(1.0 - abs(vN.z), 2.0);
  float alpha = (0.10 + 0.16 * lane + 0.10 * run * (0.4 + 0.6 * torn) + 0.20 * rim) * body * (1.0 - 0.55 * torn) * smoothstep(0.0, 0.03, age);
  gl_FragColor = vec4(uTone * (0.85 + 0.5 * lane), alpha);
}`,
    });
    material.name = 'fallingSheet';
    film = new T.Mesh(geometry, material);
    film.name = `${g.name}.sheet`;
    film.renderOrder = 8;
    Object.assign(film.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxOpen: 'water' });
    g.add(film);
  }

  // One drop of a jet: long and joined near the nozzle, round once the stream has broken up.
  function drop(origin, velocity, age, spacing, d, whole, alpha, tones) {
    ballistic(origin, velocity, age, p);
    const vy = velocity[1] - GRAVITY * age;
    const speed = Math.hypot(velocity[0], vy, velocity[2]);
    const travelled = Math.hypot(velocity[0], velocity[1], velocity[2]) * age;
    const loose = smooth(0.35 * whole, whole, travelled);
    // A joined stream spans the gap to its neighbour; a loose drop smears over a short exposure.
    const half = 0.85 * spacing + (0.0045 - 0.85 * spacing) * loose + (0.3 * d) / Math.max(0.3, speed);
    // Water lets most light through: it shows the sky it mirrors and only a little of the sun.
    c[0] = 1.2 * tones.horizon[0] + 0.2 * tones.sun[0];
    c[1] = 1.2 * tones.horizon[1] + 0.2 * tones.sun[1];
    c[2] = 1.2 * tones.horizon[2] + 0.2 * tones.sun[2];
    spot.set(p[0], p[1], p[2]).applyMatrix4(g.matrixWorld);
    lampLight(tones, spot.x, spot.y, spot.z, 0.10, c);
    beads.push(p[0], p[1], p[2], velocity[0] * half, vy * half, velocity[2] * half, d * (0.42 - 0.20 * loose), alpha * (1 - 0.3 * loose), loose, c[0], c[1], c[2]);
  }

  const O = [0, 0, 0];
  const V = [0, 0, 0];
  const cycle = (t, T_, i, n) => (((t / T_ + i / n) % 1) + 1) % 1;
  function update(t, { tones = DEFAULT_TONES, flow = 1 } = {}) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.update: t must be finite`);
    beads.begin();
    rings.begin();
    if (flow > 0.01) {
      if (jetHeight > 0.02) {
        const n = perJet * 2;
        const whole = breakupLength(jetD, v0);
        for (let i = 0; i < n; i++) {
          const u = cycle(t, jetFlight, i, n);
          const age = u * jetFlight;
          const b = Math.floor(t / jetFlight + i / n);
          const az = TAU * hash2(i, b, seed);
          // Turbulence spreads the stream a little; it widens with age and falls clear.
          const out = 0.008 + 0.055 * hash2(i, b, seed + 3) ** 2;
          O[0] = 0;
          O[1] = top;
          O[2] = 0;
          V[0] = Math.cos(az) * out;
          V[1] = v0 * (0.95 + 0.07 * hash2(i, b, seed + 7));
          V[2] = Math.sin(az) * out;
          drop(O, V, age, jetFlight / n, jetD, 0.7 * whole, 0.8 * flow * (1 - smooth(0.93, 1, u)), tones);
        }
      }
      for (let j = 0; j < nozzles; j++) {
        const a = (j * Math.PI) / 2;
        O[0] = Math.cos(a) * info.nozzleRadius;
        O[1] = info.spoutY - 0.025;
        O[2] = Math.sin(a) * info.nozzleRadius;
        V[0] = Math.cos(a) * va * Math.cos(climb);
        V[1] = va * Math.sin(climb);
        V[2] = Math.sin(a) * va * Math.cos(climb);
        for (let i = 0; i < perArc; i++) {
          const u = cycle(t, arcFlight, i, perArc);
          drop(O, V, u * arcFlight, arcFlight / perArc, arcD, breakupLength(arcD, va), 0.75 * flow * (1 - smooth(0.94, 1, u)), tones);
        }
      }
      for (let s = 0; s < strands; s++) {
        const a = ((s + 0.5) / strands) * TAU;
        const face = Math.cos(Math.PI / (info.shape === 'octagonal' ? 8 : 24));
        O[0] = Math.sin(a) * rimR * face;
        O[1] = info.bowlY;
        O[2] = Math.cos(a) * rimR * face;
        V[0] = Math.sin(a) * lip;
        V[1] = 0;
        V[2] = Math.cos(a) * lip;
        for (let i = 0; i < perStrand; i++) {
          const u = cycle(t * (0.985 + 0.03 * hash2(s, 3, seed)), fallTime, i + 0.85 * hash2(i, s, seed + 5), perStrand);
          const d = strandDiameter(0.016, 0.45, info.bowlY - (info.bowlY - 0.5 * GRAVITY * (u * fallTime) ** 2));
          drop(O, V, u * fallTime, fallTime / perStrand, d, 0.35, 0.55 * flow * smooth(0.45, 0.8, u) * (1 - smooth(0.96, 1, u)), tones);
        }
      }
      // Rings run out from where the strands strike, at the group speed for short waves.
      const cg = groupSpeed(TAU / 0.05, info.waterDepth);
      const land = rimR + lip * fallTime;
      for (let i = 0; i < rings.capacity; i++) {
        const life = 0.75;
        const q = t / life + hash2(i, 3, seed);
        const b = Math.floor(q);
        const u = q - b;
        const s = Math.floor(hash2(i, b, seed + 5) * strands);
        const a = ((s + 0.5) / strands) * TAU;
        const r = land * 0.98 + (hash2(i, b, seed + 9) - 0.5) * 0.05;
        const e = 1.15 * tones.horizon[1] + 0.12 * tones.sun[1];
        rings.push(Math.sin(a) * r, info.waterY + 0.010, Math.cos(a) * r, 0, 0, 0, 0.012 + cg * u * life, flow * 0.34 * (1 - u) ** 1.5 * smooth(0, 0.1, u), 0.12, e, e * 1.03, e * 1.05);
      }
    }
    beads.commit();
    rings.commit();
    if (film) {
      film.visible = flow > 0.01;
      film.material.uniforms.uTime.value = t;
      film.material.uniforms.uTone.value.setRGB(1.15 * tones.horizon[0] + 0.16 * tones.sun[0], 1.15 * tones.horizon[1] + 0.16 * tones.sun[1], 1.15 * tones.horizon[2] + 0.16 * tones.sun[2]);
    }
    return g;
  }
  update(0);
  return expose(g, { update }, {}, {
    kind: 'fountain_water', jetHeight, jetSpeed: v0, jetFlight, arcSpeed: va, arcFlight, fallTime, landingRadius: rimR + lip * fallTime,
    batches: { beads, rings }, budget: beads.capacity + rings.capacity,
  });
}

/**
 * Drips from fixed points, for eaves, taps, and branches after rain. A drop swells while it
 * hangs, lets go, falls freely, and leaves a ring.
 *
 *   points   `[[x, y, z], ...]`; floorY   height they land on; interval   seconds between drops
 */
export function createDrips(K, parent, opts = {}) {
  const fn = 'createDrips';
  const { points = [[0, 1, 0]], floorY = 0, interval = 1.7, seed = 1, diameter = 0.0046 } = opts;
  if (!Array.isArray(points) || !points.length || points.length > 64) throw new RangeError(`${fn}: points must list 1 to 64 positions`);
  const g = seat(K.dynamic(parent, uid('Drips', opts.name)), {});
  const drops = createMarkBatch(g, { kind: 'bead', capacity: points.length * 2, name: `${g.name}.drops`, minPixels: 0.8 });
  const rings = createMarkBatch(g, { kind: 'ring', capacity: points.length * 2, name: `${g.name}.rings`, renderOrder: 9 });
  const cg = groupSpeed(TAU / 0.04);
  function update(t, { tones = DEFAULT_TONES, rate = 1 } = {}) {
    drops.begin();
    rings.begin();
    if (rate > 0.01) points.forEach((q, i) => {
      const period = (interval * (0.8 + 0.5 * hash2(i, 3, seed))) / Math.max(0.1, rate);
      const n = Math.floor(t / period + hash2(i, 5, seed));
      const since = t - (n - hash2(i, 5, seed)) * period;
      const flight = Math.sqrt((2 * (q[1] - floorY)) / GRAVITY);
      const e = 1.6 * tones.horizon[1] + 0.4 * tones.sun[1];
      const hang = Math.min(1, since / period);
      drops.push(q[0], q[1] - diameter * hang, q[2], 0, 0.25 * diameter * hang, 0, 0.5 * diameter * hang ** 0.5, 0.85, 1, e, e, 1.04 * e);
      if (since < flight) {
        const v = GRAVITY * since;
        drops.push(q[0], q[1] - 0.5 * GRAVITY * since * since, q[2], 0, v / 240 + diameter * 0.3, 0, 0.5 * diameter, 0.85, 1, e, e, 1.04 * e);
      } else {
        const age = since - flight;
        if (age < 0.7) rings.push(q[0], floorY + 0.004, q[2], 0, 0, 0, 0.008 + cg * age * 0.7, 0.4 * (1 - age / 0.7) ** 1.5 * smooth(0, 0.06, age), 0.12, e, e, 1.04 * e);
      }
    });
    drops.commit();
    rings.commit();
    return g;
  }
  update(0);
  return expose(g, { update }, {}, { kind: 'drips', batches: { drops, rings }, budget: points.length * 4 });
}
