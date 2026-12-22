/**
 * NEngine Rectangular Area Light Pool (Opt-In, Fixed Slots)
 *
 * three.js area lights accept intensity in nits, light PBR materials only, and cast no
 * shadow. The pool therefore supplies the soft body of a window, screen, or tube, while a
 * shadow-casting spot in the same direction carries the form shadow.
 *
 * A pool is allocated once when the rig is created. Its slot count never changes, so moods
 * glide without a shader recompile, and rigs created without it compile exactly as before.
 */

import * as T from './three.js';

let uniformsLib = null;
try {
  ({ RectAreaLightUniformsLib: uniformsLib } = await import('three/addons/lights/RectAreaLightUniformsLib.js'));
} catch {
  uniformsLib = null;
}

export const AREA_SLOTS_MAX = 4;
let initialised = false;

/** Allocates `count` rectangular lights at zero intensity. */
export function createAreaLightPool(count) {
  if (!Number.isInteger(count) || count < 0 || count > AREA_SLOTS_MAX) {
    throw new RangeError(`createAreaLightPool: count must be an integer in [0, ${AREA_SLOTS_MAX}] (got ${String(count)})`);
  }
  if (count === 0) return [];
  if (!uniformsLib) {
    throw new Error('createAreaLightPool: three/addons/lights/RectAreaLightUniformsLib.js is unavailable');
  }
  if (!initialised) {
    uniformsLib.init();
    initialised = true;
  }
  return Array.from({ length: count }, (_, i) => {
    const light = new T.RectAreaLight(0xffffff, 0, 1, 1);
    light.name = `area.${i}`;
    return light;
  });
}
