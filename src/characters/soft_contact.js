/**
 * Soft leg contact deformation and unpressed limb-crush measurement.
 *
 * Leg-specific geometry: longitudinal oval smoothing along rings, compliance-weighted dividing plane
 * between two ovals with >= 12 mm rounded border and 0.4 mm air, and unpressed `LIMB_CRUSHED` audit.
 * The small contact-splitting stand-in block at the top matches `../library/softness.js` so it swaps
 * out cleanly in one import line once exported there.
 */

import * as T from '../core/three.js';
import { clamp, pi as PI } from '../core/math.js';
import { RIGID_MODULUS, softnessOf } from '../library/softness.js';

const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };

export const TROUSER_EASE = 0.005;      // fabric ease on top of bare limb (5 mm per leg)
export const CONTACT_AIR = 0.0004;      // minimum air left between two soft surfaces (0.4 mm)
export const OVAL_FADE_SPAN = 0.08;     // default longitudinal fade half-width along the leg (8 cm)
export const BORDER_FILLET_K = 0.018;   // smooth-max width -> 2D fillet curvature radius >= 12.7 mm
export const FLESH_BETA = 0.49 / 0.51;  // lateral widening factor beta = nu / (1 - nu) (~0.96)
const OVAL_SHARE = 0.76;
const MAX_OVAL_Q = 0.24;

// ── Local stand-in matching softness.js contract (limitOf, splitDepth, markWidth); swap once exported there. ──

const LEG_LIMITS = Object.freeze({
  thigh: Object.freeze({ layer: 0.045, ordinary: 0.016, stop: 0.020 }),
  calf: Object.freeze({ layer: 0.040, ordinary: 0.014, stop: 0.018 }),
  knee: Object.freeze({ layer: 0.009, ordinary: 0.0029, stop: 0.0036 }),
  shin: Object.freeze({ layer: 0.005, ordinary: 0.0014, stop: 0.0018 }),
});
const readVal = (x) => (typeof x === 'number' ? x : x && typeof x === 'object' ? x.value : null);
const TISSUES = Object.freeze(Object.fromEntries(Object.entries(LEG_LIMITS).map(([k, lim]) => {
  const rec = softnessOf(k), modulus = readVal(rec.modulus), poisson = readVal(rec.poisson);
  return [k, Object.freeze({ modulus, poisson, beta: poisson / (1 - poisson), layer: lim.layer, ordinary: lim.ordinary, stop: lim.stop })];
})));

function resolveSpec(material) {
  if (typeof material !== 'string') return material;
  if (Object.prototype.hasOwnProperty.call(TISSUES, material)) return TISSUES[material];
  const rec = softnessOf(material), modulus = readVal(rec.modulus), poisson = readVal(rec.poisson);
  const layer = readVal(rec.layerThickness) ?? 0, ms = readVal(rec.maxStrain);
  return { modulus, poisson, beta: modulus >= RIGID_MODULUS ? 0 : poisson / (1 - poisson), layer, stop: modulus >= RIGID_MODULUS ? 0 : (layer > 0 && ms != null ? layer * ms : Infinity) };
}

const workingH = (layer, radius) => 1 / ((layer > 1e-6 ? 1 / layer : 0) + 2 / (PI * Math.max(radius, 1e-4)));
const complianceOfSpec = (spec, radius) => (spec.modulus >= RIGID_MODULUS ? 0 : ((1 - spec.poisson * spec.poisson) * workingH(spec.layer ?? 0, radius)) / spec.modulus);

/** Stand-in for `softness.js` `limitOf(bodyPart)`: returns `{ ordinary, stop }` in rig metres (at 1.77 m). */
export const limitOf = (bodyPart) => (LEG_LIMITS[bodyPart] ? { ordinary: LEG_LIMITS[bodyPart].ordinary, stop: LEG_LIMITS[bodyPart].stop } : null);

/** Stand-in for `softness.js` `splitDepth(a, b, { depth, radius, out })`: two-stop compliance split `{ a, b, left }`. */
export function splitDepth(a, b, { depth = 0, radius = 0.06, stopA = undefined, stopB = undefined, out = null } = {}) {
  const A = resolveSpec(a), B = resolveSpec(b), res = out || { a: 0, b: 0, left: 0 };
  const D = depth > 0 ? depth : 0, cA = complianceOfSpec(A, radius), cB = complianceOfSpec(B, radius), sum = cA + cB;
  if (D <= 0 || sum <= 1e-18) { res.a = 0; res.b = 0; res.left = D; return res; }
  const sA = stopA !== undefined ? stopA : (A.modulus >= RIGID_MODULUS ? 0 : (A.stop ?? Infinity));
  const sB = stopB !== undefined ? stopB : (B.modulus >= RIGID_MODULUS ? 0 : (B.stop ?? Infinity));
  let dA = Math.min((D * cA) / sum, sA);
  const dB = Math.min(D - dA, sB);
  dA = Math.min(D - dB, sA);
  res.a = dA; res.b = dB; res.left = Math.max(0, D - dA - dB);
  return res;
}

/** Stand-in for `softness.js` `markWidth(a, b, { depth, rA, rB, out })`: mark half-width and working thicknesses. */
export function markWidth(a, b, { depth = 0, rA = 0.08, rB = 0.08, out = null } = {}) {
  const A = resolveSpec(a), B = resolveSpec(b), res = out || { a: 0, hA: 0, hB: 0, a0: 0.05 };
  const D = depth > 0 ? depth : 0;
  const invR = (rA > 1e-5 && Number.isFinite(rA) ? 1 / rA : 0) + (rB > 1e-5 && Number.isFinite(rB) ? 1 / rB : 0);
  const R = invR > 1e-6 ? 1 / invR : 0.08;
  const a0 = Math.sqrt(Math.max(1e-8, 2 * R * Math.max(D, 0.002)));
  const hA = workingH(A.layer ?? 0, a0), hB = workingH(B.layer ?? 0, a0);
  const useA = complianceOfSpec(A, a0) >= complianceOfSpec(B, a0);
  const soft = useA ? A : B, hSoft = useA ? hA : hB;
  const k = soft.layer > 1e-6 ? 1 + hSoft / soft.layer : 1;
  res.a = D > 0 ? Math.min(rA, rB, Math.sqrt(k * R * D)) : 0;
  res.hA = hA; res.hB = hB; res.a0 = a0;
  return res;
}

// ── Leg Tissue Map, Plane & Smooth Border ────────────────────────────────────

/** Blended tissue record along a leg (`share` 0=hip, 1=knee, 2=ankle; `antDot` +1=front kneecap/shin, -1=calf). */
export function legTissueAt(share, antDot = 0, out = { modulus: 14000, poisson: 0.49, beta: FLESH_BETA, layer: 0.045, stop: 0.020, ordinary: 0.016 }) {
  let wTh = 0, wCa = 0, wKn = 0, wSh = 0;
  if (share <= 1) { wKn = smooth(0.65, 0.92, share); wTh = 1 - wKn; }
  else {
    const kneeTail = 1 - smooth(1.00, 1.14, share);
    wCa = smooth(1.06, 1.26, share) * (1 - smooth(1.52, 1.84, share)) * (1 - smooth(0.15, 0.65, antDot)) * (1 - kneeTail);
    wKn = kneeTail * (1 - wCa);
    wSh = Math.max(0, 1 - wCa - wKn);
  }
  const { thigh: th, calf: ca, knee: kn, shin: sh } = TISSUES;
  out.modulus = wTh * th.modulus + wCa * ca.modulus + wKn * kn.modulus + wSh * sh.modulus;
  out.poisson = 0.49; out.beta = FLESH_BETA;
  out.layer = wTh * th.layer + wCa * ca.layer + wKn * kn.layer + wSh * sh.layer;
  out.stop = wTh * th.stop + wCa * ca.stop + wKn * kn.stop + wSh * sh.stop;
  out.ordinary = wTh * th.ordinary + wCa * ca.ordinary + wKn * kn.ordinary + wSh * sh.ordinary;
  return out;
}

const _tmpSpec = { modulus: 14000, poisson: 0.49, beta: FLESH_BETA, layer: 0.045, stop: 0.020, ordinary: 0.016 };
export const legSoftnessAt = (share, antDot = 0) => complianceOfSpec(legTissueAt(share, antDot, _tmpSpec), 0.05);
export const legRegionAt = (share, antDot = 0) => (share < 0.86 ? 'thigh' : share <= 1.14 ? 'knee' : (share >= 1.76 || antDot > 0.35) ? 'shin' : 'calf');

/** Polynomial smooth-maximum (`smax_k(a, b) >= max(a, b)`) giving a C^1 rounded border (radius >= 0.707 * k). */
export function smaxPoly(a, b, k) {
  if (k <= 1e-7) return a > b ? a : b;
  const h = k - Math.abs(a - b);
  return h > 0 ? (a > b ? a : b) + (h * h) / (4 * k) : (a > b ? a : b);
}

/** Signed distance to the compliance-weighted dividing plane between two soft surfaces (`-Infinity` if both rigid). */
export function softContactPlane(penA, penB, softA, softB, air = CONTACT_AIR) {
  const cA = typeof softA === 'number' ? Math.max(0, softA) : complianceOfSpec(resolveSpec(softA), 0.05);
  const cB = typeof softB === 'number' ? Math.max(0, softB) : complianceOfSpec(resolveSpec(softB), 0.05);
  const sum = cA + cB;
  return sum <= 1e-18 ? -Infinity : -((cB * penA - cA * penB) / sum - 0.5 * air);
}

// ── Reusable Ring-Field Oval Operator (Legs, Seat & Arm Contacts) ────────────

export function createSoftRingField(maxRings) {
  const f = () => new Float64Array(maxRings);
  return {
    count: 0, anyActive: false, t: f(), r: f(), soft: f(), tx: f(), ty: f(), tz: f(),
    rawQ: f(), rawOv: f(), rawSpan: f(), rawBeta: f(), rawNx: f(), rawNy: f(), rawNz: f(),
    qIn: f(), cIn: f(), cOut: f(), wide: f(), nx: f(), ny: f(), nz: f(), mx: f(), my: f(), mz: f(), filletK: f(), tmpQ: f(),
  };
}

/** Spreads whole-limb thinning `q = d/(2R)` smoothly over `a + H` along rings, keeping resting area within 3%. */
export function solveSoftRings(field, count, { span = OVAL_FADE_SPAN, ovalShare = OVAL_SHARE, filletK = BORDER_FILLET_K, maxQ = MAX_OVAL_Q } = {}) {
  field.count = count;
  const { t, r, soft, tx, ty, tz, rawQ, rawOv, rawSpan, rawBeta, rawNx, rawNy, rawNz, qIn, cIn, cOut, wide, nx, ny, nz, mx, my, mz, filletK: outK, tmpQ } = field;
  let any = false;
  for (let i = 0; i < count; i++) if (rawQ[i] > 1e-6 || rawOv[i] > 1e-6) { any = true; break; }
  field.anyActive = any;
  if (!any) {
    for (let i = 0; i < count; i++) {
      qIn[i] = 0; cIn[i] = 1; cOut[i] = 1; wide[i] = 1; outK[i] = 0;
      nx[i] = 1; ny[i] = 0; nz[i] = 0; mx[i] = 0; my[i] = 0; mz[i] = 1;
    }
    return false;
  }
  for (let i = 0; i < count; i++) {
    const ti = t[i], si = soft[i];
    let envQ = 0, vx = 0, vy = 0, vz = 0;
    for (let j = 0; j < count; j++) {
      const rq = rawQ[j], ro = rawOv[j];
      if (rq <= 1e-7 && ro <= 1e-7) continue;
      const spJ = rawSpan[j] > 1e-3 ? clamp(rawSpan[j], 0.04, 0.10) : span;
      const dt = Math.abs(ti - t[j]);
      if (dt >= spJ) continue;
      const kern = 0.5 * (1 + Math.cos((PI * dt) / spJ));
      const candQ = rq * kern * (soft[j] > 1e-15 ? Math.min(1, si / soft[j]) : 1);
      if (candQ > envQ) envQ = candQ;
      const wDir = (rq + 0.01 * ro) * kern;
      vx += wDir * rawNx[j]; vy += wDir * rawNy[j]; vz += wDir * rawNz[j];
    }
    tmpQ[i] = envQ;
    const locOv = 0.15 * rawOv[i > 0 ? i - 1 : 0] + 0.70 * rawOv[i] + 0.15 * rawOv[i + 1 < count ? i + 1 : count - 1];
    outK[i] = Math.min(filletK, 1.45 * Math.max(0, (1 - ovalShare) * locOv)) * smooth(0, 0.004, locOv);

    const txi = tx[i], tyi = ty[i], tzi = tz[i];
    const dotT = vx * txi + vy * tyi + vz * tzi;
    vx -= dotT * txi; vy -= dotT * tyi; vz -= dotT * tzi;
    let vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (vl <= 1e-6) {
      vx = Math.abs(txi) < 0.8 ? 1 : 0; vy = Math.abs(txi) < 0.8 ? 0 : 1; vz = 0;
      const fd = vx * txi + vy * tyi + vz * tzi;
      vx -= fd * txi; vy -= fd * tyi; vz -= fd * tzi;
      vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
    }
    nx[i] = vx / vl; ny[i] = vy / vl; nz[i] = vz / vl;
    const mxi = tyi * nz[i] - tzi * ny[i], myi = tzi * nx[i] - txi * nz[i], mzi = txi * ny[i] - tyi * nx[i];
    const ml = Math.sqrt(mxi * mxi + myi * myi + mzi * mzi) || 1;
    mx[i] = mxi / ml; my[i] = myi / ml; mz[i] = mzi / ml;
  }
  const SEG_K = 4 / (3 * PI);
  for (let i = 0; i < count; i++) {
    const qOval = clamp(0.20 * tmpQ[i > 0 ? i - 1 : 0] + 0.60 * tmpQ[i] + 0.20 * tmpQ[i + 1 < count ? i + 1 : count - 1], 0, maxQ) * ovalShare;
    const ci = Math.max(0.50, 1 - 2 * qOval), qEff = 0.5 * (1 - ci), beta = rawBeta[i] > 0 ? rawBeta[i] : FLESH_BETA;
    qIn[i] = qOval; cIn[i] = ci; cOut[i] = 1;
    const wideOval = 1 + beta * (1 / (1 - qEff) - 1);
    const fC = clamp(Math.max(0, 2 * rawQ[i] - 2 * qOval) / Math.max(0.45, ci), 0, 0.35);
    const segArea = fC > 1e-5 ? clamp(SEG_K * Math.pow(2 * fC, 1.5) * (1 - 0.15 * fC) * (ci / Math.max(0.5, 1 - qEff)), 0, 0.20) : 0;
    const filTrim = rawQ[i] > 1e-4 && r[i] > 1e-4 ? clamp(0.18 * (outK[i] / r[i]) ** 2, 0, 0.025) : 0;
    wide[i] = wideOval / Math.max(0.75, 1 - beta * (segArea + filTrim));
  }
  return true;
}

/** Evaluates a point on ring `i`'s area-preserving oval, keeping bent-knee slant exact at `cIn=cOut=wide=1`. */
export function evalOvalPoint(field, i, r, cx, cy, cz, dirX, dirY, dirZ, out) {
  const nxi = field.nx[i], nyi = field.ny[i], nzi = field.nz[i], mxi = field.mx[i], myi = field.my[i], mzi = field.mz[i];
  const u = dirX * nxi + dirY * nyi + dirZ * nzi, v = dirX * mxi + dirY * myi + dirZ * mzi;
  const sn = (u >= 0 ? field.cIn[i] : field.cOut[i]) - 1, sm = field.wide[i] - 1;
  return out.set(cx + r * (dirX + sn * u * nxi + sm * v * mxi), cy + r * (dirY + sn * u * nyi + sm * v * myi), cz + r * (dirZ + sn * u * nzi + sm * v * mzi));
}

/** First-order (Sampson) signed penetration depth (> 0 inside oval, |grad| = 1) in body space. */
export function ovalPenetration(px, py, pz, cx, cy, cz, r, cIn, cOut, wide, nx, ny, nz, mx, my, mz, tx, ty, tz) {
  const dx = px - cx, dy = py - cy, dz = pz - cz;
  const dn = dx * nx + dy * ny + dz * nz, dm = dx * mx + dy * my + dz * mz, dt = dx * tx + dy * ty + dz * tz;
  const a = (dn >= 0 ? cIn : cOut) * r, b = wide * r;
  const ua = dn / a, ub = dm / b, ut = dt / r, e = Math.sqrt(ua * ua + ub * ub + ut * ut);
  if (e < 1e-5) return a < b ? a : b;
  const gLen = Math.sqrt((ua / a) ** 2 + (ub / b) ** 2 + (ut / r) ** 2);
  return (1 - e) / (gLen > 1e-9 ? gLen : 1 / r);
}

// ── Unpressed Limb-Crush Measurement (`pressOf`) ─────────────────────────────

const _wOut = new T.Vector3(), _wDir = new T.Vector3();
const _ptOut = { cx: 0, cy: 0, cz: 0, tx: 0, ty: -1, tz: 0, r: 0.08, share: 0, antX: 0, antY: 0, antZ: 1 };
const _axOut = { cx: 0, cy: 0, cz: 0, tx: 0, ty: -1, tz: 0, t: 0, r: 0.08, share: 0, dist: 1, gap: 1, antX: 0, antY: 0, antZ: 1 };
const _spA = { modulus: 14000, poisson: 0.49, beta: FLESH_BETA, layer: 0.045, stop: 0.020, ordinary: 0.016 };
const _spB = { modulus: 14000, poisson: 0.49, beta: FLESH_BETA, layer: 0.045, stop: 0.020, ordinary: 0.016 };
const _mwOut = { a: 0, hA: 0, hB: 0, a0: 0.05 }, _splitOut = { a: 0, b: 0, left: 0 };

/**
 * Measures leg-on-leg pressing on the UNPRESSED curved shapes of `figure` against stature-scaled
 * depth stops (`limitOf`, plus 5 mm trousers ease per leg). Reuses the trouser tubes' own curved axes
 * and fast-exits in one AABB test whenever both legs stay apart.
 */
export function pressOf(figure) {
  const tubes = figure?.garments?._legTubes;
  if (!tubes || tubes.length < 2) return { ok: true, worst: null, crushed: [], contacts: [] };
  const b0 = tubes[0].bounds, b1 = tubes[1].bounds, pad = b0.effMaxR + b1.effMaxR + 0.002;
  if (!Number.isFinite(b0.minX + b1.minX) || b0.maxX + pad < b1.minX || b0.minX - pad > b1.maxX || b0.maxY + pad < b1.minY || b0.minY - pad > b1.maxY || b0.maxZ + pad < b1.minZ || b0.minZ - pad > b1.maxZ) {
    return { ok: true, worst: null, crushed: [], contacts: [] };
  }
  tubes[0].ensureBezier(); tubes[1].ensureBezier();
  if (figure.body) figure.body.updateWorldMatrix(true, false);
  const bodyM = figure.body?.matrixWorld;
  const s = bodyM ? (Math.hypot(bodyM.elements[0], bodyM.elements[1], bodyM.elements[2]) || (figure.scale ?? 1)) : (figure.scale ?? 1);
  const bestByKey = new Map();

  for (let i = 0; i < 2; i++) {
    const own = tubes[i], oth = tubes[1 - i], side = i === 0 ? 'R' : 'L', otherSide = i === 0 ? 'L' : 'R';
    const totalLen = own.length() - 0.004;
    for (let k = 3; k <= 36; k++) {
      own.sampleAxis((k / 36) * totalLen, _ptOut);
      const { cx: px, cy: py, cz: pz, r, share: sh } = _ptOut;
      oth.closestAxis(px, py, pz, _axOut);
      if (sh < 0.20 && _axOut.share < 0.20) continue;
      const ov = r + _axOut.r - _axOut.dist;
      if (ov <= 0) continue;

      const invD = _axOut.dist > 1e-6 ? 1 / _axOut.dist : 0;
      const nx = (_axOut.cx - px) * invD, ny = (_axOut.cy - py) * invD, nz = (_axOut.cz - pz) * invD;
      const antOwn = sh > 1 ? nx * _ptOut.antX + ny * _ptOut.antY + nz * _ptOut.antZ : 0;
      const antOth = _axOut.share > 1 ? -(nx * _axOut.antX + ny * _axOut.antY + nz * _axOut.antZ) : 0;
      const fleshR = Math.max(1e-4, r - TROUSER_EASE), fleshOv = Math.max(0, ov - 2 * TROUSER_EASE);
      const place = legRegionAt(sh, antOwn), limA = LEG_LIMITS[place], limB = LEG_LIMITS[legRegionAt(_axOut.share, antOth)];
      legTissueAt(sh, antOwn, _spA); legTissueAt(_axOut.share, antOth, _spB);
      markWidth(_spA, _spB, { depth: fleshOv, rA: fleshR, rB: Math.max(1e-4, _axOut.r - TROUSER_EASE), out: _mwOut });
      splitDepth(_spA, _spB, { depth: fleshOv, radius: _mwOut.a0, stopA: limA.stop, stopB: limB.stop, out: _splitOut });

      const excess = _splitOut.left, cA = complianceOfSpec(_spA, _mwOut.a0), cB = complianceOfSpec(_spB, _mwOut.a0);
      const effDepth = _splitOut.a + excess * (cA + cB > 1e-18 ? cA / (cA + cB) : 0);
      const ratio = limA.stop > 1e-6 ? effDepth / limA.stop : 0, crushedNow = excess > 1e-6;
      const key = `${side}:${place}`, prev = bestByKey.get(key);
      if (!prev || (crushedNow && !prev.crushed) || (crushedNow === prev.crushed && (excess > prev.excessRig + 1e-7 || (Math.abs(excess - prev.excessRig) <= 1e-7 && ratio > prev.ratio)))) {
        const rawD = Math.min(r, TROUSER_EASE + effDepth);
        const cx = px + nx * Math.max(0, r - rawD), cy = py + ny * Math.max(0, r - rawD), cz = pz + nz * Math.max(0, r - rawD);
        const atPt = bodyM ? _wOut.set(cx, cy, cz).applyMatrix4(bodyM).toArray() : [cx * s, cy * s, cz * s];
        const wayOut = bodyM ? _wDir.set(-nx, -ny, -nz).transformDirection(bodyM).multiplyScalar(excess * s).toArray() : [-nx * excess * s, -ny * excess * s, -nz * excess * s];
        bestByKey.set(key, {
          side, limb: `${sh <= 1 ? 'thigh' : 'shin'}${side}`, otherLimb: `${_axOut.share <= 1 ? 'thigh' : 'shin'}${otherSide}`, place,
          crushed: crushedNow, excessRig: excess, ratio,
          depth: effDepth * s, limit: limA.stop * s, ordinary: limA.ordinary * s, excess: excess * s,
          share: effDepth / fleshR, limitShare: limA.stop / fleshR, radius: fleshR * s,
          overlap: ov * s, fleshOverlap: fleshOv * s, along: sh, at: atPt, wayOut,
        });
      }
    }
  }
  const contacts = [...bestByKey.values()].sort((a, b) => (b.crushed - a.crushed) || (b.excess - a.excess) || (b.ratio - a.ratio)).map(({ excessRig, ratio, ...rest }) => rest);
  const crushed = contacts.filter((c) => c.crushed);
  return { ok: crushed.length === 0, worst: contacts[0] || null, crushed, contacts };
}
