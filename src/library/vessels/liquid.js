/**
 * Liquid standing in a vessel of revolution, at any tilt.
 *
 * The free surface is the horizontal plane that leaves the same volume below it: the height is
 * found by bisection on the volume under a tilted plane, integrated over horizontal slices as
 * circular segments. Past the angle where the plane reaches the lip, only the part the vessel
 * can still hold stays in, and the rest is reported as spilled.
 */

import * as T from '../../core/three.js';
import { evalFluidSlosh } from '../../kinematics/fluid_dynamics.js';
import { markDynamic } from '../common.js';
import { beerHead, FLUID_APPEARANCE } from './beverages.js';

const TAU = Math.PI * 2;
const SLICES = 72;
const COLUMNS = 40;
const ROWS = 16;
const WALL_GAP = 0.0006;
// Area of the regular polygon that stands in for each circular section.
const POLYGON = Math.sin(TAU / COLUMNS) / (TAU / COLUMNS);
const MAX_TILT = 1.45;

/** Slice table of a rising inner profile `[radius, y]`. */
export function sliceVessel(profile, wallGap = WALL_GAP) {
  const y0 = profile[0][1];
  const y1 = profile[profile.length - 1][1];
  const dy = (y1 - y0) / SLICES;
  const radius = new Float64Array(SLICES);
  let k = 1;
  let capacity = 0;
  for (let i = 0; i < SLICES; i++) {
    const y = y0 + (i + 0.5) * dy;
    while (k < profile.length - 1 && y > profile[k][1]) k++;
    const [ra, ya] = profile[k - 1];
    const [rb, yb] = profile[k];
    radius[i] = Math.max(1e-4, ra + ((rb - ra) * (y - ya)) / Math.max(1e-9, yb - ya) - wallGap);
    capacity += Math.PI * radius[i] * radius[i] * dy;
  }
  return { y0, y1, dy, radius, lip: Math.max(1e-4, profile[profile.length - 1][0] - wallGap), capacity };
}

/** Volume below the plane that crosses the axis at height `h`, tilted by `tilt` radians. */
export function volumeUnder(slices, h, tilt) {
  const { y0, dy, radius } = slices;
  const slope = Math.tan(tilt);
  let volume = 0;
  for (let i = 0; i < SLICES; i++) {
    const r = radius[i];
    const y = y0 + (i + 0.5) * dy;
    if (slope < 1e-7) {
      const share = Math.min(1, Math.max(0, (h - y0 - i * dy) / dy));
      volume += Math.PI * r * r * dy * share;
      continue;
    }
    // Wet where x * slope >= y - h: a circular segment beyond the chord at x = c.
    const c = (y - h) / slope;
    if (c >= r) continue;
    if (c <= -r) { volume += Math.PI * r * r * dy; continue; }
    volume += (r * r * Math.acos(c / r) - c * Math.sqrt(r * r - c * c)) * dy;
  }
  return volume;
}

/**
 * Level state for `fill` of capacity at `tilt`: writes `height` (plane on the axis), `volume`
 * held, `spilled` volume and `brim`, the tilt at which this amount would reach the lip.
 */
export function levelLiquid(slices, fill, tilt, out, maxTilt = MAX_TILT) {
  const t = Math.min(maxTilt, Math.abs(tilt));
  const want = Math.min(1, Math.max(0, fill)) * slices.capacity;
  const top = slices.y1 - slices.lip * Math.tan(t);
  const most = volumeUnder(slices, top, t);
  const held = Math.min(want, most);
  let lo = Math.min(top, slices.y0 - slices.lip * Math.tan(t)) - 0.5;
  let hi = top;
  for (let i = 0; i < 44; i++) {
    const mid = 0.5 * (lo + hi);
    if (volumeUnder(slices, mid, t) < held) lo = mid;
    else hi = mid;
  }
  out.height = 0.5 * (lo + hi);
  out.volume = held;
  out.spilled = Math.max(0, want - held);
  out.spilling = want > most * (1 + 1e-9);
  return out;
}

/** Tilt (rad) at which a vessel filled to `fill` starts to pour. */
export function pourAngle(slices, fill) {
  const want = Math.min(1, Math.max(0, fill)) * slices.capacity;
  let lo = 0;
  let hi = MAX_TILT;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (volumeUnder(slices, slices.y1 - slices.lip * Math.tan(mid), mid) > want) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

const LOOKS = {
  water: { color: '#7F969C', opacity: 0.42, roughness: 0.06 },
  wine: { color: '#4A1620', opacity: 0.94, roughness: 0.1 },
  oil: { color: '#A8893C', opacity: 0.72, roughness: 0.12 },
};

/**
 * Closed liquid body for an inner profile `[radius, y]`, floor to lip. `setState(fill, tiltX,
 * tiltZ)` takes the vessel's own tilt, so the surface comes out level in the world; the setter
 * allocates nothing. The surface plane is exact and the wall follows the inner profile.
 */
export function createLiquidBody(K, parent, profile, { name, fluid = 'water', material = null, fill = 0.6, lift = 1 } = {}) {
  const slices = sliceVessel(profile);
  slices.fluid = fluid;
  const look = LOOKS[fluid] || FLUID_APPEARANCE[fluid] || LOOKS.water;
  const mat = material || K.mat(look.color, look.roughness, 0, { transparent: look.opacity < 1, opacity: look.opacity, depthWrite: look.opacity === 1, name: `liquid.${fluid}` });
  const stride = ROWS + 1;
  const count = 2 + COLUMNS * stride;
  const positions = new Float32Array(count * 3);
  const indices = [];
  const at = (i, j) => 2 + (i % COLUMNS) * stride + j;
  for (let i = 0; i < COLUMNS; i++) {
    indices.push(0, at(i + 1, 0), at(i, 0));
    for (let j = 0; j < ROWS; j++) indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
    indices.push(1, at(i, ROWS), at(i + 1, ROWS));
  }
  // Wall path, floor corner to lip, with cumulative length for even rows.
  const n = profile.length;
  const pr = Float64Array.from(profile, (p) => Math.max(1e-4, p[0] - WALL_GAP));
  const py = Float64Array.from(profile, (p) => p[1]);
  py[0] += WALL_GAP;
  const ps = new Float64Array(n);
  for (let i = 1; i < n; i++) ps[i] = ps[i - 1] + Math.hypot(pr[i] - pr[i - 1], py[i] - py[i - 1]);
  const geo = new T.BufferGeometry();
  const attribute = new T.BufferAttribute(positions, 3);
  attribute.setUsage(T.DynamicDrawUsage);
  geo.setAttribute('position', attribute);
  geo.setAttribute('normal', new T.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2));
  geo.setIndex(indices);
  geo.boundingSphere = new T.Sphere(new T.Vector3(0, (py[0] + py[n - 1]) / 2, 0), Math.hypot(Math.max(...pr), (py[n - 1] - py[0]) / 2) + 0.01);
  const mesh = markDynamic(K.mesh(parent, geo, mat));
  mesh.name = name;
  mesh.renderOrder = lift;
  Object.assign(mesh.userData, { nxSolid: true, nxNoBake: true, nxNoCollide: true, nxDynamicGeometry: true, nxDynamicVertices: true, nxNoShadow: true });
  const normals = geo.attributes.normal;
  // Area-weighted vertex normals, written in place.
  function shade() {
    const out = normals.array;
    out.fill(0);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
      out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
      out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
    }
    for (let i = 0; i < out.length; i += 3) {
      const len = Math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i + 2]) || 1;
      out[i] /= len; out[i + 1] /= len; out[i + 2] /= len;
    }
    normals.needsUpdate = true;
  }
  const state = { fill: 0, height: 0, volume: 0, spilled: 0, spilling: false, tilt: 0, azimuth: 0, capacity: slices.capacity };
  const normal = new T.Vector3();
  const foam = beerHead(mesh, fluid, py[0], y =>
    slices.radius[Math.max(0, Math.min(SLICES - 1, Math.floor((y - slices.y0) / slices.dy)))]);

  /** `tiltX`, `tiltZ`: the vessel's own rotation, applied as `rotation.set(tiltX, 0, tiltZ)`. */
  function setState(amount, tiltX = 0, tiltZ = 0, time = 0) {
    if (!Number.isFinite(tiltX) || !Number.isFinite(tiltZ)) throw new RangeError('setState: tilts must be finite');
    return setUp(amount, Math.sin(tiltZ) * Math.cos(tiltX), Math.cos(tiltX) * Math.cos(tiltZ), -Math.sin(tiltX), time);
  }

  /** Same, for any orientation: `(ux, uy, uz)` is the world's up seen in the vessel's frame. */
  function setUp(amount, ux, uy, uz, time = 0) {
    if (!Number.isFinite(amount) || !Number.isFinite(ux + uy + uz) || !Number.isFinite(time)) throw new RangeError('setState: fill, up and time must be finite');
    const flat = Math.hypot(ux, uz);
    const tilt = Math.min(MAX_TILT, Math.atan2(flat, uy));
    // The liquid stands deepest on the low side, opposite the horizontal part of up.
    const dx = flat > 1e-9 ? -ux / flat : 1;
    const dz = flat > 1e-9 ? -uz / flat : 0;
    const shown = Math.min(1, Math.max(0, amount));
    levelLiquid(slices, shown, tilt, state);
    state.fill = shown;
    state.tilt = tilt;
    state.azimuth = Math.atan2(dx, dz);
    state.volumeMl = state.volume * 1e6;
    state.capacityMl = slices.capacity * 1e6;
    mesh.visible = shown > 0;
    const slope = Math.tan(tilt);
    const h = Math.max(state.height, py[0] + 2e-4);
    positions[0] = 0;
    positions[1] = py[0];
    positions[2] = 0;
    positions[3] = 0;
    positions[4] = h;
    positions[5] = 0;
    for (let i = 0; i < COLUMNS; i++) {
      const th = (i / COLUMNS) * TAU;
      const cx = Math.sin(th);
      const cz = Math.cos(th);
      const m = slope * (cx * dx + cz * dz);
      // First point of the wall path that stands above the plane.
      let end = ps[n - 1];
      let floorR = pr[0];
      if (py[0] > h + pr[0] * m) {
        floorR = Math.max(2e-4, m < -1e-9 ? (h - py[0]) / -m : pr[0]);
        end = 0;
      } else {
        for (let k = 1; k < n; k++) {
          const f1 = py[k] - h - pr[k] * m;
          if (f1 < 0) continue;
          const f0 = py[k - 1] - h - pr[k - 1] * m;
          end = ps[k - 1] + (ps[k] - ps[k - 1]) * (f1 - f0 > 1e-12 ? -f0 / (f1 - f0) : 0);
          break;
        }
      }
      let k = 1;
      for (let j = 0; j <= ROWS; j++) {
        const s = (end * j) / ROWS;
        while (k < n - 1 && s > ps[k]) k++;
        const u = Math.min(1, (s - ps[k - 1]) / Math.max(1e-9, ps[k] - ps[k - 1]));
        const r = end === 0 ? floorR : pr[k - 1] + (pr[k] - pr[k - 1]) * u;
        // A sliver of thickness keeps the body closed where the floor runs dry.
        const y = end === 0 ? py[0] + (2e-4 * j) / ROWS : py[k - 1] + (py[k] - py[k - 1]) * u;
        const q = at(i, j) * 3;
        positions[q] = r * cx;
        positions[q + 1] = y;
        positions[q + 2] = r * cz;
      }
    }
    attribute.needsUpdate = true;
    shade();
    if (foam) state.headDepth = foam(h, normal.set(ux, uy, uz), time, shown);
    return state;
  }

  setState(fill);
  return { mesh, state, setState, setUp, slices, polygon: POLYGON };
}

const _slosh = { tilt: [0, 0] };
const _opts = { fluid: 'water', fill: 0.5, radius: 0.05, height: 0.1, fluidDepth: 0.05 };

/**
 * Extra surface tilt from carrying: the existing slosh solver on this vessel's own radius and
 * depth. `motion(t, out)` returns the vessel's position; the result is written to `out` as
 * `[tiltX, tiltZ]`, to add to the vessel's own tilt before `setState`.
 */
export function sloshOf(slices, fill, motion, t, out) {
  _opts.fluid = FLUID_APPEARANCE[slices.fluid] ? slices.fluid : 'water';
  const level = levelLiquid(slices, fill, 0, _level).height;
  const i = Math.min(SLICES - 1, Math.max(0, Math.floor((level - slices.y0) / slices.dy - 1e-9)));
  _opts.fill = Math.min(1, Math.max(0, fill));
  _opts.radius = slices.radius[i];
  _opts.height = slices.y1 - slices.y0;
  _opts.fluidDepth = Math.max(1e-4, level - slices.y0);
  evalFluidSlosh(motion, t, _opts, _slosh);
  // The solver counts a rise toward -Z and +X as positive; a vessel's own turn does the opposite.
  out[0] = -_slosh.tiltX;
  out[1] = -_slosh.tiltZ;
  return out;
}
const _level = { height: 0, volume: 0, spilled: 0, spilling: false };
