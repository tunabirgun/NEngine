/**
 * NEngine Tobacco Smoke: Tip Plume & Exhaled Cloud
 *
 * Both effects are frame-pure. A parcel of smoke is placed from the position its source had when
 * the parcel left it, so a moving hand leaves its smoke behind in the stage and any frame can be
 * drawn on its own. Setters update fixed vertex buffers and allocate nothing.
 *
 * Tip plume: thin sheets that rise straight for a few centimetres, then fold. Measured on film,
 * tip smoke climbs at 0.12 to 0.24 m/s and first kinks 3 to 5 cm above a moving smoker's cigarette.
 * Exhaled cloud: a slowing jet that widens, drifts upward and stays visible for over 4 s; the
 * front of quiet mouth breathing peaks near 1.3 m/s (Tang et al. 2013), relaxed smoke at 0.3 to
 * 0.7 m/s.
 *
 * A source is `(t, out) => out`, writing the stage point `x, y, z`, a `strength` of 0..1 and, for
 * the cloud, the unit direction `dx, dy, dz` at time `t`. It must be a pure function of time.
 */

import * as T from '../core/three.js';
import { hash01 } from '../core/math.js';
import { uid } from './common.js';

const TAU = Math.PI * 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (u) => { const x = clamp01(u); return x * x * (3 - 2 * x); };

export const SMOKE_SOURCES = Object.freeze({
  FILM1954: 'Timed on public-domain film, Tobacco and the Human Body (1954), scale from head height',
  TANG2013: 'Tang, J. W. et al. (2013), Airflow dynamics of human jets, PLoS ONE 8(4)',
});

/** Reference ranges the defaults are tested against. */
export const SMOKE_LIMITS = Object.freeze({
  tipRise: Object.freeze([0.12, 0.24]), // m/s over the first 10 cm
  exhaleFront: 1.5, // m/s
  cloudVisible: 4, // s, at least
  plumeLife: 3, // s, at least
});

export const createSmokeSample = () => ({ x: 0, y: 0, z: 0, strength: 0, dx: 0, dy: 0, dz: 1 });

function smokeMesh(K, parent, name, geometry, material) {
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  Object.assign(mesh.userData, { nxOpen: 'smoke', nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxDynamicGeometry: true, nxDynamicVertices: true, nxNoOcclude: true });
  const group = K.dynamic(parent, name.slice(0, name.lastIndexOf('.')));
  group.add(mesh);
  return { group, mesh };
}

const attribute = (geo, name, array, size) => {
  const a = new T.BufferAttribute(array, size);
  a.setUsage(T.DynamicDrawUsage);
  geo.setAttribute(name, a);
  return a;
};

// ── Tip plume ────────────────────────────────────────────────────────────────

export const PLUME_DEFAULTS = Object.freeze({
  lifetime: 3.6, // s
  riseStart: 0.15, // m/s at the coal
  riseLate: 0.2, // m/s once the column has gathered
  gather: 0.6, // s
  laminar: 0.055, // m of straight column in still air
  width: 0.0026, // m, half width at the coal
  opacity: 0.34,
});

/** Height in metres of a parcel `age` seconds old. */
export function plumeRise(age, { riseStart, riseLate, gather } = PLUME_DEFAULTS) {
  const a = Math.max(0, age);
  return riseStart * a + (riseLate - riseStart) * (a - gather * (1 - Math.exp(-a / gather)));
}

const SHEET_VERTEX = `
attribute float aAlpha;
attribute vec2 aSheet;
varying float vAlpha;
varying vec2 vSheet;
varying float vFacing;
void main() {
  vAlpha = aAlpha;
  vSheet = aSheet;
  vFacing = abs(normalize(normalMatrix * normal).z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
// A sheet seen edge-on is a longer path through the smoke, so its folds read as bright lines.
const SHEET_FRAGMENT = `
uniform vec3 uColor;
varying float vAlpha;
varying vec2 vSheet;
varying float vFacing;
void main() {
  float s = vSheet.x;
  float edge = 1.0 - s * s;
  float path = 0.30 + 0.70 * pow(1.0 - vFacing, 2.0);
  float a = vAlpha * edge * edge * path;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.85));
}`;

/**
 * Sidestream of a cigar, cigarette, pipe bowl or spent match. `setPlume(t, source)` draws the
 * smoke that `source` has given off during the last `lifetime` seconds.
 */
export function createTipPlume(K, parent, opts = {}) {
  const P = { ...PLUME_DEFAULTS };
  for (const k of Object.keys(P)) if (opts[k] !== undefined) P[k] = opts[k];
  if (!Object.values(P).every((v) => Number.isFinite(v) && v > 0) || P.opacity > 1) throw new RangeError('createTipPlume: every dimension must be positive and opacity at most 1');
  const { rows = 96, columns = 9, sheets = 2, seed = 7 } = opts;
  if (!(rows >= 8 && rows <= 256 && columns >= 3 && columns <= 24 && sheets >= 1 && sheets <= 4)) throw new RangeError('createTipPlume: rows, columns or sheets out of range');
  const name = uid('TipPlume', opts.name), count = rows * columns * sheets;
  const geo = new T.BufferGeometry();
  const pos = attribute(geo, 'position', new Float32Array(count * 3), 3), nrm = attribute(geo, 'normal', new Float32Array(count * 3), 3);
  const alpha = attribute(geo, 'aAlpha', new Float32Array(count), 1), sheet = new Float32Array(count * 2), index = [];
  for (let k = 0; k < sheets; k++) {
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < columns; j++) {
        const v = k * rows * columns + i * columns + j;
        sheet[v * 2] = (2 * j) / (columns - 1) - 1;
        sheet[v * 2 + 1] = i / (rows - 1);
        if (i + 1 < rows && j + 1 < columns) index.push(v, v + 1, v + columns, v + 1, v + columns + 1, v + columns);
      }
    }
  }
  geo.setAttribute('aSheet', new T.BufferAttribute(sheet, 2));
  geo.setIndex(index);
  const material = new T.ShaderMaterial({
    name: 'smokeSheet', uniforms: { uColor: { value: new T.Color(opts.color ?? K.blend(K.palette.ash, '#9FB0C0', 0.35)) } },
    vertexShader: SHEET_VERTEX, fragmentShader: SHEET_FRAGMENT, transparent: true, depthWrite: false, side: T.DoubleSide,
  });
  const { group, mesh } = smokeMesh(K, parent, `${name}.sheets`, geo, material);

  // Waves that fold the column: metres, cycles per metre, metres per second, phase, heading.
  const waves = [[0.018, 1 / 0.21, 0.13], [0.0125, 1 / 0.098, 0.125], [0.0062, 1 / 0.053, 0.118]].map(([amp, k, c], i) => ({
    amp, k: k * TAU, c, phase: TAU * hash01(seed, 11 + i), turn: TAU * hash01(seed, 31 + i), roll: [0.35, 0.8, 0.95][i],
  }));
  const spin = Array.from({ length: sheets }, (_, k) => TAU * hash01(seed, 53 + k) * 0.5 + (k * Math.PI) / sheets);
  const now = createSmokeSample(), before = createSmokeSample(), p = pos.array, n = nrm.array, al = alpha.array;
  const range = { drift: opts.drift ?? 0.02, heading: opts.heading ?? 0.6 };

  function setPlume(t, source) {
    let any = false;
    for (let i = 0; i < rows; i++) {
      // Rows crowd toward the coal, where the thread is sharpest.
      const u = i / (rows - 1), age = P.lifetime * u ** 1.25, te = t - age;
      source(te, now);
      source(te - 0.06, before);
      const speed = Math.hypot(now.x - before.x, now.y - before.y, now.z - before.z) / 0.06;
      const h = plumeRise(age, P), straight = P.laminar * (1 - 0.65 * clamp01(speed / 0.4));
      const wild = smooth((h - straight) / 0.24), wide = P.width * (1 + h / 0.022) ** 0.72;
      // Smoke is laid down thinner where the tip sweeps along.
      const thin = 0.17 / Math.max(0.17, Math.hypot(speed, 0.12));
      const fade = (1 - u) ** 1.3 * smooth(age / 0.035) * now.strength * P.opacity * thin * (P.width / wide) ** 0.42;
      const gust = range.drift * wild * (1 + 0.6 * Math.sin(0.43 * te + 1.7 * hash01(seed, 71)));
      if (fade > 1e-4) any = true;
      for (let k = 0; k < sheets; k++) {
        const angle = spin[k] + 2.6 * h / 0.3 + 0.35 * Math.sin(0.31 * t + k), ca = Math.cos(angle), sa = Math.sin(angle);
        for (let j = 0; j < columns; j++) {
          const v = k * rows * columns + i * columns + j, s = sheet[v * 2];
          let x = now.x + s * wide * ca + gust * Math.cos(range.heading), y = now.y + h, z = now.z + s * wide * sa + gust * Math.sin(range.heading);
          for (let w = 0; w < 3; w++) {
            const q = waves[w], a = q.amp * wild, th = q.k * (h - q.c * t) + q.phase + s * (0.5 + 0.55 * w) * wild + k * 0.5;
            const c = Math.cos(th), e = Math.sin(th), d = q.turn + 0.25 * Math.sin(0.23 * te + w);
            // Trochoidal: the crests lean over and curl as in a real rising column.
            x += a * e * Math.cos(d);
            z += a * e * Math.sin(d);
            y += a * q.roll * c;
          }
          p[v * 3] = x; p[v * 3 + 1] = y; p[v * 3 + 2] = z;
          al[v] = fade;
        }
      }
    }
    // Normals from the grid neighbours.
    for (let k = 0; k < sheets; k++) {
      for (let i = 0; i < rows; i++) {
        const up = i + 1 < rows ? columns : 0, down = i > 0 ? columns : 0;
        for (let j = 0; j < columns; j++) {
          const v = k * rows * columns + i * columns + j, r = j + 1 < columns ? 1 : 0, l = j > 0 ? 1 : 0;
          const a = (v + r) * 3, b = (v - l) * 3, c = (v + up) * 3, d = (v - down) * 3;
          const ux = p[a] - p[b], uy = p[a + 1] - p[b + 1], uz = p[a + 2] - p[b + 2], vx = p[c] - p[d], vy = p[c + 1] - p[d + 1], vz = p[c + 2] - p[d + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, m = Math.hypot(nx, ny, nz) || 1;
          n[v * 3] = nx / m; n[v * 3 + 1] = ny / m; n[v * 3 + 2] = nz / m;
        }
      }
    }
    pos.needsUpdate = nrm.needsUpdate = alpha.needsUpdate = true;
    mesh.visible = any;
  }
  mesh.visible = false;
  group.userData.api = { setPlume };
  group.userData.info = { ...P, vertices: count, triangles: index.length / 3 };
  return group;
}

// ── Exhaled cloud ────────────────────────────────────────────────────────────

export const CLOUD_DEFAULTS = Object.freeze({
  speed: 0.85, // m/s at the lips
  reach: 0.42, // m the jet travels before it stalls
  lift: 0.075, // m/s of buoyant rise once slow
  spread: 0.2, // half width gained per metre
  lifetime: 5.6, // s of one parcel
  opacity: 0.2,
});

/** Distance from the lips in metres of the front, `age` seconds after it left them. */
export const cloudFront = (age, { speed, reach } = CLOUD_DEFAULTS) => reach * (1 - Math.exp((-speed * Math.max(0, age)) / reach));
/** Share of the opacity left at `age` seconds. */
export const cloudFade = (age, { lifetime } = CLOUD_DEFAULTS) => (age <= 0 || age >= lifetime ? 0 : smooth(age / 0.12) * (1 - smooth((age / lifetime - 0.12) / 0.88)));

// Smooth value noise on an integer lattice, with quintic interpolation: soft, never grainy.
function drift(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, q = (t) => t * t * t * (t * (t * 6 - 15) + 10), u = q(f), v = q(g);
  const at = (a, b) => hash01(seed, (a & 63) * 64 + (b & 63));
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

// Four folded density maps in one atlas. The folds come from warping smooth noise by itself.
let _atlas = null;
function cloudAtlas() {
  if (_atlas) return _atlas;
  const cell = 128, size = cell * 2, pixels = new Uint8Array(size * size * 4);
  for (let q = 0; q < 4; q++) {
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const a = ((x + 0.5) / cell) * 2 - 1, b = ((y + 0.5) / cell) * 2 - 1, r = Math.hypot(a, b);
        const wx = 1.5 * drift(2.1 * a + 9, 2.1 * b + 4, 70 + q), wy = 1.5 * drift(2.1 * a + 3, 2.1 * b + 13, 80 + q);
        const folds = drift(2.6 * (a + wx) + 7, 2.6 * (b + wy) + 7, 90 + q), fine = drift(5.4 * (a + 0.7 * wy) + 5, 5.4 * (b + 0.7 * wx) + 5, 60 + q);
        const ridge = 1 - Math.abs(2 * folds - 1), body = Math.max(0, 1 - r * r);
        const o = 4 * (x + (q % 2) * cell + (y + (q >> 1) * cell) * size);
        pixels[o] = pixels[o + 1] = pixels[o + 2] = 255;
        pixels[o + 3] = Math.round(255 * body ** 1.6 * Math.min(1, 0.16 + 0.62 * ridge ** 1.8 + 0.3 * fine * ridge));
      }
    }
  }
  _atlas = new T.DataTexture(pixels, size, size);
  _atlas.magFilter = _atlas.minFilter = T.LinearFilter;
  _atlas.needsUpdate = true;
  return _atlas;
}

const CLOUD_VERTEX = `
attribute vec2 aCorner;
attribute vec4 aLook;
attribute vec2 aCell;
varying vec2 vUv;
varying float vAlpha;
varying float vHigh;
varying float vThin;
void main() {
  vAlpha = aLook.z;
  vThin = aLook.w;
  float c = cos(aLook.y), s = sin(aLook.y);
  vec2 turned = vec2(c * aCorner.x - s * aCorner.y, s * aCorner.x + c * aCorner.y);
  vUv = (aCell + (aCorner * 0.98 + 1.0) * 0.5) * 0.5;
  vHigh = turned.y;
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  view.xy += turned * aLook.x;
  gl_Position = projectionMatrix * view;
}`;
const CLOUD_FRAGMENT = `
uniform sampler2D uMap;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAlpha;
varying float vHigh;
varying float vThin;
void main() {
  // With age the thin parts go first and the folds are left standing as wisps.
  float d = texture2D(uMap, vUv).a, a = d * smoothstep(vThin * 0.5, vThin * 0.5 + 0.45, d + 0.12) * vAlpha;
  gl_FragColor = vec4(uColor * (0.88 + 0.12 * vHigh), a);
}`;

/**
 * Cloud blown from the lips. `setCloud(t, breaths, source)` draws every breath in `breaths`
 * (`[{ t, duration, strength? }]`); `source` gives the lips and the direction of the jet.
 */
export function createExhaledCloud(K, parent, opts = {}) {
  const P = { ...CLOUD_DEFAULTS };
  for (const k of Object.keys(P)) if (opts[k] !== undefined) P[k] = opts[k];
  if (!Object.values(P).every((v) => Number.isFinite(v) && v > 0) || P.opacity > 1) throw new RangeError('createExhaledCloud: every dimension must be positive and opacity at most 1');
  const { parcels = 44, breathsVisible = 2, seed = 5 } = opts;
  if (!(parcels >= 4 && parcels <= 96 && breathsVisible >= 1 && breathsVisible <= 4)) throw new RangeError('createExhaledCloud: parcels or breathsVisible out of range');
  const name = uid('ExhaledCloud', opts.name), quads = parcels * breathsVisible, count = quads * 4;
  const geo = new T.BufferGeometry();
  const pos = attribute(geo, 'position', new Float32Array(count * 3), 3), look = attribute(geo, 'aLook', new Float32Array(count * 4), 4);
  const corner = new Float32Array(count * 2), cell = new Float32Array(count * 2), index = [];
  for (let i = 0; i < quads; i++) {
    const q = Math.floor(4 * hash01(seed, 300 + i));
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], j) => {
      const v = i * 4 + j;
      corner[v * 2] = x; corner[v * 2 + 1] = y;
      cell[v * 2] = q % 2; cell[v * 2 + 1] = q >> 1;
    });
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  }
  geo.setAttribute('aCorner', new T.BufferAttribute(corner, 2));
  geo.setAttribute('aCell', new T.BufferAttribute(cell, 2));
  geo.setIndex(index);
  const material = new T.ShaderMaterial({
    name: 'smokeCloud', uniforms: { uMap: { value: cloudAtlas() }, uColor: { value: new T.Color(opts.color ?? K.blend(K.palette.ash, '#9AA2AA', 0.25)) } },
    vertexShader: CLOUD_VERTEX, fragmentShader: CLOUD_FRAGMENT, transparent: true, depthWrite: false,
  });
  const { group, mesh } = smokeMesh(K, parent, `${name}.parcels`, geo, material);
  const out = createSmokeSample(), p = pos.array, l = look.array;
  const rand = Array.from({ length: quads }, (_, i) => [hash01(seed, i * 5), hash01(seed, i * 5 + 1), hash01(seed, i * 5 + 2), hash01(seed, i * 5 + 3)]);

  // Newest breath that owns block `q`, or -1. A breath keeps its block for life.
  function breathOf(q, t, breaths) {
    for (let b = breaths.length - 1; b >= 0; b--) {
      if (b % breathsVisible === q && t > breaths[b].t) return t < breaths[b].t + breaths[b].duration + P.lifetime ? b : -1;
    }
    return -1;
  }

  function setCloud(t, breaths, source) {
    let any = false;
    for (let q = 0; q < breathsVisible; q++) {
      const breath = breaths[breathOf(q, t, breaths)] ?? null;
      for (let i = 0; i < parcels; i++) {
        const k = q * parcels + i, r = rand[k], share = (i + r[0]) / parcels;
        const te = breath ? breath.t + breath.duration * share : 0, age = breath ? t - te : 0;
        let alpha = 0, size = 0, turn = 0, thin = 0, x = 0, y = 0, z = 0;
        if (age > 0 && age < P.lifetime) {
          source(te, out);
          // The breath swells and then runs out.
          const push = Math.sin(Math.PI * Math.min(1, 0.12 + 0.88 * share)) ** 0.6, v = P.speed * (0.62 + 0.38 * push);
          const along = P.reach * (0.72 + 0.28 * push) * (1 - Math.exp((-v * age) / P.reach)), radius = 0.007 + P.spread * along + 0.017 * Math.sqrt(age);
          const swirl = TAU * r[1] + (r[2] - 0.5) * 2.4 * Math.log1p(age), off = radius * 0.62 * Math.sqrt(r[3]);
          // Any two directions across the jet will do: the cone is round.
          const flat = Math.hypot(out.dx, out.dz) || 1, ax = out.dz / flat, az = -out.dx / flat, bx = out.dy * az, by = out.dz * ax - out.dx * az, bz = -out.dy * ax;
          const c = Math.cos(swirl) * off, s = Math.sin(swirl) * off;
          x = out.x + out.dx * along + ax * c + bx * s + 0.012 * age * Math.sin(1.1 * age + TAU * r[1]);
          y = out.y + out.dy * along + by * s + P.lift * (age - 0.9 * (1 - Math.exp(-age / 0.9)));
          z = out.z + out.dz * along + az * c + bz * s;
          size = radius * (1.25 + 0.5 * r[2]);
          turn = TAU * r[0] + (r[1] - 0.5) * 0.7 * Math.log1p(age);
          alpha = P.opacity * (breath.strength ?? 1) * out.strength * cloudFade(age, P) * (0.35 + 0.65 * push) * Math.min(1, (0.03 / radius) ** 0.8 + 0.12);
          thin = Math.min(1, age / (0.75 * P.lifetime));
          any = true;
        }
        for (let j = 0; j < 4; j++) {
          const v = (k * 4 + j) * 3, w = (k * 4 + j) * 4;
          p[v] = x; p[v + 1] = y; p[v + 2] = z;
          l[w] = size; l[w + 1] = turn; l[w + 2] = alpha; l[w + 3] = thin;
        }
      }
    }
    pos.needsUpdate = look.needsUpdate = true;
    mesh.visible = any;
  }
  mesh.visible = false;
  group.userData.api = { setCloud };
  group.userData.info = { ...P, vertices: count, triangles: quads * 2 };
  return group;
}

export const SMOKE_CATALOG = Object.freeze({ createTipPlume, createExhaledCloud });
