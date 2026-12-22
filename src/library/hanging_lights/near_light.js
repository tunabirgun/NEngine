/**
 * Light of a many-flamed fixture on the fixture itself.
 *
 * A ring of candles is pooled into one light in its middle, which is right for the room and wrong
 * for the stem, the arms and the drops a hand's breadth from it: one point there would burn them
 * out. Inside the ring the flames surround whatever they light, so the pooled light may rise no
 * further than it stands at the distance of the flames themselves. Everything beyond the ring,
 * and every other lamp, falls off as before.
 */

import * as T from '../../core/three.js';

const FALLOFF = 'max( pow( lightDistance, decayExponent ), 0.01 )';
const caches = new WeakMap();

/** Root mean square distance in metres of light points `[{ x, y, z }]` from their middle. */
export function lightSpread(points) {
  const n = points.length || 1;
  const mid = [0, 0, 0];
  for (const p of points) { mid[0] += p.x / n; mid[1] += p.y / n; mid[2] += p.z / n; }
  return Math.sqrt(points.reduce((s, p) => s + ((p.x - mid[0]) ** 2 + (p.y - mid[1]) ** 2 + (p.z - mid[2]) ** 2) / n, 0));
}

/** Fragment shader whose lamps stop brightening nearer than `uLightSpread` metres. */
export const nearLightGlsl = (source) => source
  .replace('#include <lights_pars_begin>', `uniform float uLightSpread;\n${T.ShaderChunk.lights_pars_begin.replace(FALLOFF, 'max( pow( lightDistance, decayExponent ), max( 0.01, pow( uLightSpread, decayExponent ) ) )')}`);

function limit(material, spread) {
  const inherited = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = function compile(shader, renderer) {
    inherited?.call(material, shader, renderer);
    shader.uniforms.uLightSpread = { value: spread };
    shader.fragmentShader = nearLightGlsl(shader.fragmentShader);
  };
  material.customProgramCacheKey = () => `${key}|nearLight`;
  material.userData.nxLightSpread = spread;
  return material;
}

/**
 * Limits the near light on every lit mesh under `root`. Materials shared with other objects are
 * copied, one copy per atelier and spread; those in `own` belong to the fixture and are changed in
 * place, since its flames and shades drive them. Returns the spread, 0 when nothing was needed.
 */
export function limitNearLight(K, root, points, own = []) {
  const spread = lightSpread(points);
  if (spread < 0.04) return 0;
  const rounded = Math.round(spread * 200) / 200;
  let copies = caches.get(K);
  if (!copies) caches.set(K, (copies = new Map()));
  const done = new Set();
  root.traverse((o) => {
    if (!o.isMesh || !o.material?.isMeshStandardMaterial || o.material.userData.nxLightSpread) return;
    const m = o.material;
    if (own.includes(m)) {
      if (!done.has(m)) limit(m, rounded);
      done.add(m);
      return;
    }
    const id = `${m.uuid}:${rounded}`;
    let copy = copies.get(id);
    if (!copy) {
      copy = m.clone();
      copy.name = m.name;
      // Clones do not inherit shader hooks.
      copy.onBeforeCompile = m.onBeforeCompile;
      const key = m.customProgramCacheKey();
      copy.customProgramCacheKey = () => key;
      copies.set(id, limit(copy, rounded));
    }
    o.material = copy;
  });
  return rounded;
}
