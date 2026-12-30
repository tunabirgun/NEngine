import * as T from './three.js';

export function shadowOptions(shadowMapSize, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('createLightingRig: shadowMapping must be an object');
  }
  const {
    spotMapSize = 2048, stable = false, keyBias = -0.00018, spotBias = -0.0002,
    keyNormalBias, spotNormalBias, contactGap = 1.2, softness = 1,
  } = options;
  for (const [name, size] of Object.entries({ shadowMapSize, spotMapSize })) {
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new RangeError(`createLightingRig: ${name} must be a positive integer`);
    }
  }
  if (typeof stable !== 'boolean') throw new TypeError('createLightingRig: stable must be a boolean');
  for (const [name, value] of Object.entries({ keyBias, spotBias })) {
    if (!Number.isFinite(value)) throw new RangeError(`createLightingRig: ${name} must be finite`);
  }
  for (const [name, value] of Object.entries({ keyNormalBias, spotNormalBias, contactGap, softness })) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(`createLightingRig: ${name} must be finite and non-negative`);
    }
  }
  return { spotMapSize, stable, keyBias, spotBias, keyNormalBias, spotNormalBias, contactGap, softness };
}

const up = new T.Vector3(0, 1, 0);
const rotation = new T.Quaternion();

// Rotate a top-down frame with the light. A fixed world-up vector would give
// lookAt an undefined roll at the zenith. Both camera and snap use this frame.
export function orientShadowCamera(camera, direction) {
  rotation.setFromUnitVectors(up, direction);
  camera.up.set(0, 0, -1).applyQuaternion(rotation);
}

// Rebuild from integer coordinates, including depth, so sub-texel camera
// motion leaves the complete light transform (and the depth cache) unchanged.
export function snapShadowTarget(target, camera, direction, texel, right) {
  right.crossVectors(camera.up, direction).normalize();
  const x = Math.round(target.dot(right) / texel) * texel;
  const y = Math.round(target.dot(camera.up) / texel) * texel;
  const z = Math.round(target.dot(direction) / texel) * texel;
  target.copy(right).multiplyScalar(x).addScaledVector(camera.up, y).addScaledVector(direction, z);
}

// Keep the map-building pass centred. Remove the residual shift of a finite
// Vogel disk so changing the sample count cannot move the mean shadow edge.
export function centeredDisk(count, goldenAngle) {
  const disk = new Float64Array(2 * count);
  if (count <= 2) return disk;
  let x = 0, y = 0;
  for (let i = 1; i < count; i++) {
    const r = Math.sqrt(i / (count - 1));
    disk[2 * i] = r * Math.cos(i * goldenAngle);
    disk[2 * i + 1] = r * Math.sin(i * goldenAngle);
    x += disk[2 * i];
    y += disk[2 * i + 1];
  }
  let reach = 0;
  for (let i = 1; i < count; i++) {
    disk[2 * i] -= x / (count - 1);
    disk[2 * i + 1] -= y / (count - 1);
    reach = Math.max(reach, Math.hypot(disk[2 * i], disk[2 * i + 1]));
  }
  for (let i = 2; i < disk.length; i++) disk[i] /= reach;
  return disk;
}
