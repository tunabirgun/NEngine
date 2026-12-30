import { clamp, ease, lerp } from '../core/math.js';
import { breakingHeight, groupSpeed, seaComponents, wavenumberFor } from './water_waves.js';

export const SEA_PRESETS = Object.freeze({
  harbour: Object.freeze({
    wind: 3.4, toward: 38, fetch: 8500, depth: 4, choppiness: 0.85,
    swell: Object.freeze({ height: 0.085, wavelength: 5.8, toward: 12 }),
  }),
  ocean: Object.freeze({
    wind: 8.5, toward: 32, fetch: 32000, depth: 16, choppiness: 1.28,
    swell: Object.freeze({ height: 0.68, wavelength: 15, toward: -12 }),
  }),
});

function range(v, key, lo = -Infinity, hi = Infinity) {
  if (!Number.isFinite(v) || v < lo || v > hi) throw new RangeError(`createSeaField: invalid ${key}`);
  return v;
}

// Parallel depth contours. Keep frequency and alongshore wavenumber fixed,
// integrate the cross-shore phase and limit orbital compression before folding.
function profile(waves, depth, near, start, end, choppiness) {
  const n = near < depth ? 256 : 1;
  const dz = (end - start) / n;
  const rows = [];
  const offshore = waves.map(w => ({
    kx: w.k * Math.sin(w.heading), kz: w.k * Math.cos(w.heading), cg: groupSpeed(w.k, depth),
  }));
  let bound = 0;
  for (let i = 0; i <= n; i++) {
    const h = lerp(depth, near, i / n);
    const previous = rows[i - 1];
    const row = waves.map((w, j) => {
      const { kx, kz, cg } = offshore[j];
      const k = i && near < depth ? wavenumberFor(w.omega, h) : w.k;
      const across = i && near < depth ? Math.sign(kz || 1) * Math.sqrt(Math.max(0, k * k - kx * kx)) : kz;
      const phase = i ? previous[j].phase + 0.5 * (previous[j].kz + across) * dz : w.phase + start * kz;
      const grown = w.amplitude * Math.sqrt(cg / groupSpeed(k, h));
      const a = Math.min(grown, 0.5 * breakingHeight(k, h));
      return { kx, kz: across, k, a, phase };
    });
    const total = row.reduce((sum, w) => sum + w.a, 0);
    const gain = total > 0 ? Math.min(1, 0.39 * h / total) : 1;
    let strain = 0;
    for (const [j, w] of row.entries()) {
      w.a *= gain;
      w.dx = w.a * w.kx / w.k;
      w.dz = w.a * w.kz / w.k;
      if (i) {
        const p = previous[j];
        strain += Math.max(w.k, p.k) * Math.max(w.a, p.a) + Math.hypot(w.dx - p.dx, w.dz - p.dz) / dz;
      }
    }
    bound = Math.max(bound, strain);
    rows.push(row);
  }
  const chop = Math.min(choppiness, 0.75 / Math.max(1e-8, bound));
  const active = waves.map(() => ({}));
  // The mesh visits a whole row at once. No previous time enters the solution.
  let lastZ;
  return function at(z) {
    if (z === lastZ) return active;
    lastZ = z;
    const u = clamp((z - start) / dz, 0, n);
    const i = Math.min(n - 1, Math.floor(u));
    const f = u - i;
    const inv = z >= start && z <= end ? 1 / dz : 0;
    const extra = z - clamp(z, start, end);
    for (let j = 0; j < waves.length; j++) {
      const w = active[j], p = rows[i][j], q = rows[i + 1][j];
      w.kx = p.kx;
      w.kz = lerp(p.kz, q.kz, f);
      w.k = Math.hypot(w.kx, w.kz);
      w.phase = p.phase + 0.5 * (p.kz + w.kz) * f * dz + extra * w.kz;
      w.a = lerp(p.a, q.a, f);
      w.dx = chop * lerp(p.dx, q.dx, f);
      w.dz = chop * lerp(p.dz, q.dz, f);
      w.az = (q.a - p.a) * inv;
      w.dxz = chop * (q.dx - p.dx) * inv;
      w.dzz = chop * (q.dz - p.dz) * inv;
    }
    return active;
  };
}

/**
 * Local metres, seconds and headings in degrees from +Z toward +X. The shore
 * shoals toward +Z, ending at shore.depth metres of still water. shore.slope
 * is the rise per metre, up to the offshore depth. Set swell to null for
 * wind alone. Wind fields supply a fixed mean spectrum. An optional
 * bathymetry(x,z) supplies local still-water depth for queries and shading.
 * Dispersion uses the offshore reference depth or the linear shore profile.
 *
 * particleAt follows a parcel from its rest coordinates. sampleAt inverts
 * that displacement at a boat's actual XZ. velocity is the parcel's m/s,
 * heightRate the vertical rate at fixed XZ. slope is [dh/dx, dh/dz].
 */
export function createSeaField(opts = {}) {
  const preset = opts.preset ?? 'harbour';
  if (!Object.hasOwn(SEA_PRESETS, preset)) throw new RangeError('createSeaField: unknown preset');
  const { width = 24, length = 18, depth, wind, fetch, toward, swell, seed = 1, choppiness, foam = 1, shore = null } =
    { ...SEA_PRESETS[preset], ...opts };
  range(width, 'width', 0.1, 1e5);
  range(length, 'length', 0.1, 1e5);
  range(depth, 'depth', 0.02, 1e4);
  range(choppiness, 'choppiness', 0, 3);
  range(foam, 'foam', 0, 2);
  range(seed, 'seed', -2147483648, 2147483647);
  const speed = range(wind?.isWindField ? wind.speed : wind, 'wind', 0, 40);
  const heading = range(wind?.isWindField ? wind.toward : toward, 'toward');
  if (fetch !== Infinity) range(fetch, 'fetch', 1);
  if (swell !== null) {
    range(swell.height, 'swell.height', 0, 100);
    range(swell.wavelength, 'swell.wavelength', 0.05, 1e4);
    range(swell.toward ?? heading, 'swell.toward');
  }
  const end = length / 2;
  const near = shore === null ? depth : range(shore.depth, 'shore.depth', 0.02, depth);
  const slope = shore?.slope === undefined ? Math.min(0.18, (depth - near) / length) : range(shore.slope, 'shore.slope', 0.001, 0.6);
  const start = near < depth ? Math.max(-end, end - (depth - near) / slope) : -end;
  const offshore = Math.min(depth, near + slope * length);
  const {bathymetry}=opts;
  if(bathymetry!==undefined && (typeof bathymetry!=='function' || shore!==null))
    throw new RangeError('createSeaField: supply either a bathymetry function or a shore profile');
  const depthAt = bathymetry
    ? (x,z)=>range(bathymetry(x,z),'bathymetry',.02,1e4)
    : (_x,z)=>clamp(near + slope * (end - z), near, offshore);
  const waves = seaComponents({ speed, toward: heading, fetch, depth: offshore, seed, swell, count: 9 })
    .filter(w => w.amplitude > 0).map(Object.freeze);
  const at = profile(waves, offshore, near, start, end, choppiness);
  const info = Object.freeze({ kind: 'sea_surface', preset, width, length, depth: offshore, near, slope, speed, toward: heading,
    waves: Object.freeze(waves), amplitude: waves.reduce((sum, w) => sum + w.amplitude, 0) });

  function evaluate(x, z, t, out, invert) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(t)) throw new RangeError('Sea coordinates and time must be finite');
    let u = x, v = z;
    for (let step = 0; step < 24; step++) {
      const row = at(v);
      let X = u, Y = 0, Z = v, vx = 0, vy = 0, vz = 0;
      let Xu = 1, Xv = 0, Yu = 0, Yv = 0, Zu = 0, Zv = 1, crest = 0;
      for (let j = 0; j < row.length; j++) {
        const w = row[j], omega = waves[j].omega;
        const phase = w.kx * u + w.phase - omega * t;
        const s = Math.sin(phase), c = Math.cos(phase);
        X += w.dx * c;
        Y += w.a * s;
        Z += w.dz * c;
        vx += w.dx * omega * s;
        vy -= w.a * omega * c;
        vz += w.dz * omega * s;
        Xu -= w.dx * w.kx * s;
        Xv += w.dxz * c - w.dx * w.kz * s;
        Yu += w.a * w.kx * c;
        Yv += w.az * s + w.a * w.kz * c;
        Zu -= w.dz * w.kx * s;
        Zv += w.dzz * c - w.dz * w.kz * s;
        crest += w.a * s * w.k;
      }
      const jac = Xu * Zv - Xv * Zu;
      if (invert && Math.max(Math.abs(X - x), Math.abs(Z - z)) > 1e-10) {
        u -= ((X - x) * Zv - (Z - z) * Xv) / jac;
        v -= ((Z - z) * Xu - (X - x) * Zu) / jac;
        continue;
      }
      const sx = (Yu * Zv - Yv * Zu) / jac;
      const sz = (Yv * Xu - Yu * Xv) / jac;
      const scale = 1 / Math.sqrt(1 + sx * sx + sz * sz);
      const h = depthAt(X, Z);
      const cap = ease(0.19, 0.36, Math.max(crest, 1 - jac)) * ease(0, 0.07, Y);
      const spill = ease(0.19, 0.36, Y / h);
      out ??= {};
      out.position ??= [];
      out.normal ??= [];
      out.slope ??= [];
      out.velocity ??= [];
      out.position[0] = X; out.position[1] = Y; out.position[2] = Z;
      out.normal[0] = -sx * scale; out.normal[1] = scale; out.normal[2] = -sz * scale;
      out.slope[0] = sx; out.slope[1] = sz;
      out.velocity[0] = vx; out.velocity[1] = vy; out.velocity[2] = vz;
      out.height = Y;
      out.heightRate = vy - sx * vx - sz * vz;
      out.depth = h;
      out.foam = clamp(foam * Math.max(cap, spill));
      out.jacobian = jac;
      return out;
    }
    throw new RangeError('Sea displacement did not converge');
  }
  const particleAt = (x, z, t, out) => evaluate(x, z, t, out, false);
  const sampleAt = (x, z, t, out) => evaluate(x, z, t, out, true);
  const scratch = {};
  const heightAt = (x, z, t) => sampleAt(x, z, t, scratch).height;
  return { info, depthAt, particleAt, sampleAt, heightAt };
}
