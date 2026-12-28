import { Vector3 } from '../core/three.js';
import { RIG } from './figures.js';

const X = new Vector3(1, 0, 0);
const DIGITS = ['thumb', 'index', 'middle', 'ring', 'little'];

function frame(position, x, y, z) {
  return [x.x, y.x, z.x, position.x, x.y, y.y, z.y, position.y,
    x.z, y.z, z.z, position.z, 0, 0, 0, 1];
}

function place(node, scale) {
  const e = node.matrixWorld.elements;
  if (!e.every(Number.isFinite)) throw new RangeError('nonfinite world matrix');
  const p = new Vector3(e[12] / scale, e[13] / scale, e[14] / scale);
  const x = new Vector3(e[0], e[1], e[2]);
  const y = new Vector3(e[4], e[5], e[6]);
  const z = new Vector3(e[8], e[9], e[10]);
  if (![x.length(), y.length(), z.length()].every(n => Number.isFinite(n) && n > 0)) {
    throw new RangeError('degenerate world matrix');
  }
  x.normalize(); y.normalize(); z.normalize();
  if (Math.abs(x.dot(y)) > 1e-6 || Math.abs(x.dot(z)) > 1e-6 ||
      Math.abs(y.dot(z)) > 1e-6 || x.clone().cross(y).dot(z) < 1 - 1e-6) {
    throw new RangeError('world matrix must have a rigid rotation');
  }
  const result = frame(p, x, y, z);
  if (!result.every(Number.isFinite)) throw new RangeError('nonfinite joint matrix');
  return result;
}

function point(node, scale) {
  const e = node.matrixWorld.elements;
  return new Vector3(e[12] / scale, e[13] / scale, e[14] / scale);
}

function along(position, direction, axis) {
  if (!Number.isFinite(direction.length()) || direction.length() < 1e-12) throw new RangeError('degenerate limb');
  const y = direction.clone().normalize();
  const x = axis.clone().addScaledVector(y, -axis.dot(y));
  if (x.length() < 1e-8) x.copy(X).addScaledVector(y, -y.x);
  if (x.length() < 1e-8) throw new RangeError('degenerate limb frame');
  x.normalize();
  return frame(position, x, y, x.clone().cross(y));
}

function limb(out, side, chain, upper, lower, scale) {
  const base = point(chain.start, scale), mid = point(chain.joint, scale), tip = point(chain.end, scale);
  const a = mid.clone().sub(base), b = tip.clone().sub(mid);
  const axis = upper === 'thigh' ? a.clone().cross(b) : b.clone().cross(a);
  let n = axis.length();
  if (upper !== 'thigh') {
    const size = a.length() * b.length();
    const sin = n / Math.max(size, 1e-12);
    if (sin < 0.85) {
      const u = Math.max(0, Math.min(1, sin / 0.85));
      axis.addScaledVector(X, (1 - u * u * (3 - 2 * u)) * 0.85 * size);
      n = axis.length();
    }
  }
  if (n < 1e-8) axis.copy(X); else axis.divideScalar(n);
  out[upper + side] = along(base, a, axis);
  out[lower + side] = along(mid, b, axis);
}

function fingers(out, hand, side, scale) {
  const { points, dirs, pads } = hand.frame;
  const world = hand.root.matrixWorld;
  const read = (a, i) => new Vector3(-hand.side * a[i], a[i + 1], a[i + 2]);
  for (let i = 0; i < 15; i++) {
    const digit = Math.floor(i / 3);
    const p = read(points, (i + digit) * 3).applyMatrix4(world).divideScalar(scale);
    const y = read(pads, i * 3).negate().transformDirection(world);
    const z = read(dirs, i * 3).transformDirection(world);
    const x = y.clone().cross(z).normalize();
    if (!Number.isFinite(p.lengthSq()) || !(x.lengthSq() > 0)) throw new RangeError('Invalid finger frame');
    out[`hand${side}_${DIGITS[digit]}${i % 3 + 1}`] = frame(p, x, z.clone().cross(x), z);
  }
}

/** Sample world-space body joints in row-major, Y-up matrices for a 1.72 m body. */
export function sampleBodyMotion(figure, evaluate, { fps = 30, frames } = {}) {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(frames) || frames < 1 ||
      typeof evaluate !== 'function' || !figure || !Number.isFinite(figure.scale) || figure.scale <= 0) {
    throw new RangeError('expected a figure, evaluator, positive fps and positive integer frames');
  }
  const scale = figure.scale * RIG.height / 1.72;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite((frames - 1) / fps)) throw new RangeError('invalid sampling range');
  const samples = [];
  for (let i = 0; i < frames; i++) {
    evaluate(i / fps);
    figure.root.updateWorldMatrix(true, true);
    const out = {};
    for (const name of ['hips', 'lumbar', 'thoracic', 'cervical', 'head']) out[name] = place(figure[name], scale);
    for (const [index, side] of ['R', 'L'].entries()) {
      const leg = figure.legs[index], arm = figure.arms[index];
      limb(out, side, leg, 'thigh', 'shin', scale);
      limb(out, side, arm, 'upper', 'forearm', scale);
      out['ankle' + side] = place(leg.end, scale);
      out['toe' + side] = place(leg.toePivot, scale);
      out['hand' + side] = place(arm.rig.root, scale);
      if (arm.rig.articulated) fingers(out, arm.rig, side, scale);
    }
    samples.push(out);
  }
  return { format: 'nengine-motion-1', fps, frames: samples };
}
