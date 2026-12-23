/**
 * Guard against single black or white pixels on materials that carry colour in their vertices.
 *
 * Where a triangle covers only part of a pixel, multisampling reads colour and normal at the middle of that pixel, which
 * can lie outside the triangle. On a narrow triangle they then run far past the values at its corners: the colour falls
 * below zero or shoots up, the normals of a thin edge cancel out, and the pixel flashes for one frame.
 * `steadyVertexColors()` reads both inside the triangle (centroid sampling), keeps the colour in range and falls back to
 * the plane of the triangle for a normal that has cancelled out.
 */

import * as T from './three.js';

const KEY = 'steadyVertexColors';
const COLOR = '#include <color_fragment>';
const NORMAL = '#include <normal_fragment_begin>';
const PARTS = Object.freeze({
  vertexShader: ['color_pars_vertex', 'normal_pars_vertex'],
  fragmentShader: ['color_pars_fragment', 'normal_pars_fragment'],
});

/** Replaces text that must be there: a silent miss would leave the dots in. */
function swap(source, from, to) {
  if (!source.includes(from)) throw new Error(`steadyVertexColors: the shader has no ${from}`);
  return source.replace(from, () => to);
}

/** Adds the guard to a lit material with vertex colours and returns it. An earlier `onBeforeCompile` still runs. */
export function steadyVertexColors(material) {
  if (!material?.vertexColors) throw new TypeError('steadyVertexColors: the material has no vertex colors');
  if (hasSteadyVertexColors(material)) return material;
  const inherited = material.onBeforeCompile;
  const inheritedKey = material.customProgramCacheKey();
  material.onBeforeCompile = function steady(shader, renderer) {
    inherited?.call(this, shader, renderer);
    for (const [stage, names] of Object.entries(PARTS)) {
      for (const name of names) shader[stage] = swap(shader[stage], `#include <${name}>`, T.THREE.ShaderChunk[name].replaceAll('varying ', 'centroid varying '));
    }
    shader.fragmentShader = swap(shader.fragmentShader, COLOR, 'diffuseColor.rgb *= clamp( vColor.rgb, 0.0, 1.0 );');
    shader.fragmentShader = swap(shader.fragmentShader, NORMAL, `${NORMAL}
  if ( ! ( dot( vNormal, vNormal ) > 0.04 ) || dot( normal, normalize( vViewPosition ) ) < 0.0 ) {
    vec3 facing = cross( dFdx( vViewPosition ), dFdy( vViewPosition ) );
    normal = dot( facing, facing ) > 0.0 ? normalize( facing ) : normalize( vViewPosition );
  }`);
  };
  material.customProgramCacheKey = () => `${inheritedKey}|${KEY}`;
  return material;
}

/** Whether a material carries the guard. A plain `material.clone()` loses it. */
export const hasSteadyVertexColors = (material) => material.customProgramCacheKey().includes(KEY);
