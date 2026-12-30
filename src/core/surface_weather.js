/**
 * NEngine Surface Weather: Wet, Snowy, Dusty & Rippled Material States (Opt-In)
 *
 * `createSurfaceWeather().apply(root)` gives the standard materials under `root` one shared
 * set of weather uniforms. Materials are cloned first, so other scenes keep theirs, and the
 * change happens in the material itself: no extra draw calls and no recompiles while a
 * state glides.
 *
 *   wet     porous surfaces darken as pores fill (dry asphalt albedo 0.12 becomes 0.08) and
 *           every surface turns glossier; puddles lie flat and mirror sky and lamps
 *   snow    covers what faces up, up to the 38 degree angle of repose, first in patches
 *   dust    a thin matt layer on upward surfaces
 *   sand    wind ripples as a normal pattern, a few centimetres long, that fades out before
 *           it gets finer than the screen can show
 */

import * as T from './three.js';
import { clamp, ease } from './math.js';

export const PUDDLE_SLOTS = 12;
export const WET_LAMP_SLOTS = 4;
export const SHELTER_SLOTS = 12;

const PARS = `
varying vec3 vWxWorld;
uniform vec4 uWxState;
uniform vec4 uWxPuddles[${PUDDLE_SLOTS}];
uniform vec3 uWxLampPos[${WET_LAMP_SLOTS}], uWxLampColor[${WET_LAMP_SLOTS}];
uniform vec3 uWxZenith, uWxHorizon, uWxSnow, uWxDust;
uniform vec4 uWxRipple;
uniform vec2 uWxGround;
#ifdef WX_ROOFS
uniform vec4 uWxBounds[WX_ROOFS];
uniform float uWxHeight[WX_ROOFS];
uniform float uWxFeather;
uniform mat4 uWxShelterFrame;
#endif
float wxHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float wxField(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), f.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float wxGloss = 0.0;
`;

const SURFACE = `
{
  vec3 wxN = inverseTransformDirection(normal, viewMatrix);
  float porous = clamp((roughnessFactor - 0.5) / 0.4, 0.0, 1.0);
  // The same horizontal rectangles catch drops and keep the surface below dry.
  float wxOpen = 1.0;
#ifdef WX_ROOFS
  float areaCovered = 0.0;
  vec3 samplePoint = (uWxShelterFrame * vec4(vWxWorld, 1.0)).xyz;
  for (int i = 0; i < WX_ROOFS; i++) {
    if (samplePoint.y >= uWxHeight[i] - 0.001) continue;
    vec4 bounds = uWxBounds[i];
    vec2 p = samplePoint.xz;
    if (uWxFeather == 0.0) {
      if (all(greaterThanEqual(p, bounds.xy)) && all(lessThanEqual(p, bounds.zw))) wxOpen = 0.0;
    } else {
      vec2 span = max(vec2(0.0), min(bounds.zw, p + uWxFeather) - max(bounds.xy, p - uWxFeather));
      areaCovered += span.x * span.y;
    }
  }
  float f2 = uWxFeather * uWxFeather;
  if (f2 > 0.0) wxOpen = 1.0 - smoothstep(2.0 * f2, 4.0 * f2, areaCovered);
#endif
  // Rain reaches walls less than floors.
  float wet = wxOpen * uWxState.x * mix(0.45, 1.0, smoothstep(0.0, 0.7, wxN.y));
#ifdef WX_SAND
  float along = dot(vWxWorld.xz, uWxRipple.xy);
  float across = dot(vWxWorld.xz, vec2(-uWxRipple.y, uWxRipple.x));
  // Crests wander and fork slowly along their length.
  float wander = 0.9 * wxField(vec2(across * 1.3, along * 0.5)) + 0.5 * wxField(vec2(across * 3.1 + 9.0, along * 0.9));
  float phase = 6.2831853 * (along / uWxRipple.z + wander);
  float fine = fwidth(along / uWxRipple.z);
  float keep = (1.0 - smoothstep(0.22, 0.5, fine)) * smoothstep(0.80, 0.93, wxN.y) * uWxRipple.w * (1.0 - 0.85 * wet);
  // Asymmetric ripple: gentle upwind face, steeper lee.
  float tilt = (cos(phase) + 0.35 * cos(2.0 * phase + 0.6)) * keep;
  vec3 bent = normalize(wxN - vec3(uWxRipple.x, 0.0, uWxRipple.y) * tilt * 0.36);
  normal = normalize((viewMatrix * vec4(bent, 0.0)).xyz);
  diffuseColor.rgb *= 1.0 - 0.07 * keep * (0.5 - 0.5 * sin(phase));
#endif
  float puddle = 0.0;
  if (uWxState.y > 0.001 && wxN.y > 0.9 && abs(vWxWorld.y - uWxGround.x) < uWxGround.y) {
    for (int i = 0; i < ${PUDDLE_SLOTS}; i++) {
      vec4 q = uWxPuddles[i];
      if (q.z <= 0.0) continue;
      vec2 d = (vWxWorld.xz - q.xy) / q.zw;
      // Edges follow the paving: a slow wobble, never a fringe.
      float r = length(d) + 0.16 * (wxField(vWxWorld.xz * 2.3 + q.xy) - 0.5);
      puddle = max(puddle, 1.0 - smoothstep(0.92 * uWxState.y, uWxState.y, r));
    }
  }
  puddle *= wxOpen;
  diffuseColor.rgb *= 1.0 - 0.35 * porous * wet;
  diffuseColor.rgb *= 1.0 - 0.45 * puddle;
  roughnessFactor = mix(roughnessFactor, mix(0.24, 0.62, porous), 0.9 * wet);
  roughnessFactor = mix(roughnessFactor, 0.07, puddle);
  normal = normalize(mix(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, puddle));
  wxGloss = max(puddle, wet * mix(0.60, 0.26, porous) * smoothstep(-0.1, 0.8, wxN.y));
  float patchy = wxField(vWxWorld.xz * 1.9 + 3.0) * 0.6 + 0.4 * wxField(vWxWorld.xz * 5.3);
  float lie = wxOpen * smoothstep(0.70, 0.86, wxN.y) * smoothstep(0.0, 0.30, uWxState.z * 1.32 - 0.32 * patchy);
  float film = smoothstep(0.55, 0.90, wxN.y) * smoothstep(0.0, 0.55, uWxState.w * 1.3 - 0.45 * patchy) * 0.72;
  diffuseColor.rgb = mix(diffuseColor.rgb, uWxDust, film);
  roughnessFactor = mix(roughnessFactor, 0.96, film);
  diffuseColor.rgb = mix(diffuseColor.rgb, uWxSnow, lie);
  roughnessFactor = mix(roughnessFactor, 0.90, lie);
  metalnessFactor *= 1.0 - max(lie, film);
  wxGloss *= 1.0 - max(lie, film);
}
`;

const MIRROR = `
if (wxGloss > 0.002) {
  vec3 wxV = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
  float f0 = 0.02 + 0.98 * pow(1.0 - clamp(dot(normal, wxV), 0.0, 1.0), 5.0);
  vec3 wxR = inverseTransformDirection(reflect(-wxV, normal), viewMatrix);
  vec3 seen = mix(uWxHorizon, uWxZenith, 1.0 - exp(-2.6 * max(0.0, wxR.y)));
  outgoingLight += seen * f0 * wxGloss;
  // Lamps mirror as columns: a rough wet floor smears light up and down far more than across.
  for (int i = 0; i < ${WET_LAMP_SLOTS}; i++) {
    vec3 L = uWxLampPos[i] - vWxWorld;
    float s = dot(L, wxR);
    if (s <= 0.0) continue;
    vec3 miss = L - wxR * s;
    float w = 0.05 + 0.34 * roughnessFactor * s;
    float tall = w * (1.0 + 7.0 * roughnessFactor);
    float d = dot(miss.xz, miss.xz) / (w * w) + (miss.y * miss.y) / (tall * tall);
    outgoingLight += uWxLampColor[i] * f0 * wxGloss * exp(-d) * 0.034 / (0.004 + w * tall * 0.35);
  }
}
#include <opaque_fragment>`;

// Split the union into disjoint strips at build time. Adjacent roofs then share
// one dry footprint, and overlapping roofs only contribute the highest surface.
function roofUnion(rects) {
  const edges = (lo, hi) => [...new Set(rects.flatMap(r => [r[lo], r[hi]]))].sort((a, b) => a - b);
  const xs = edges('minX', 'maxX'), zs = edges('minZ', 'maxZ'), out = [];
  for (let i = 1; i < xs.length; i++) {
    const minX = xs[i - 1], maxX = xs[i];
    let last;
    for (let j = 1; j < zs.length; j++) {
      const minZ = zs[j - 1], maxZ = zs[j];
      let y = -Infinity;
      for (const r of rects) {
        if (r.minX <= minX && r.maxX >= maxX && r.minZ <= minZ && r.maxZ >= maxZ) y = Math.max(y, r.y);
      }
      if (y === -Infinity) continue;
      if (last?.y === y && last.maxZ === minZ) last.maxZ = maxZ;
      else {
        last = { minX, maxX, minZ, maxZ, y };
        out.push(last);
      }
    }
  }
  const merged = [];
  for (const part of out) {
    const left = merged.find(r => r.y === part.y && r.maxX === part.minX && r.minZ === part.minZ && r.maxZ === part.maxZ);
    if (left) left.maxX = part.maxX;
    else merged.push(part);
  }
  return merged;
}

/**
 * Creates shared weather uniforms.
 *
 *   puddles   `[{ x, z, rx, rz }]`, at most 12
 *   shelters  world-space rain surfaces `[{ minX, maxX, minZ, maxZ, y }]`
 *   shelterFrame  optional root for shelters expressed in local coordinates
 *   feather   width in metres of the damp strip inside each edge (0 for sharp edges)
 *   groundY, groundBand   height of the floor that can hold puddles, and its tolerance
 *   snowColor, dustColor
 *   ripples   `{ toward, wavelength, strength }` for surfaces marked as sand
 */
export function createSurfaceWeather(opts = {}) {
  const fn = 'createSurfaceWeather';
  const { puddles = [], groundY = 0, groundBand = 0.05, snowColor = '#E3E9EE', dustColor = '#A8906C', ripples = null } = opts;
  const { shelters = [], feather = 0.06, shelterFrame = null } = opts;
  if (shelterFrame && !shelterFrame.isObject3D) throw new TypeError('Expected a shelter frame Object3D');
  if (!Array.isArray(shelters) || shelters.length > SHELTER_SLOTS) throw new RangeError(`${fn}: at most ${SHELTER_SLOTS} shelters`);
  if (!Number.isFinite(feather) || feather < 0) throw new RangeError(`${fn}: feather must be finite and nonnegative`);
  const roofs = roofUnion(Array.from(shelters, (r) => {
    const { minX, maxX, minZ, maxZ, y, yEnd = y } = r ?? {};
    if (![minX, maxX, minZ, maxZ, y, yEnd].every(Number.isFinite) || minX >= maxX || minZ >= maxZ)
      throw new RangeError(`${fn}: expected a finite shelter height and positive X and Z spans`);
    // For a sloping awning keep the canvas exposed and mask up to its lowest edge.
    return { minX, maxX, minZ, maxZ, y: Math.min(y, yEnd) };
  }));
  if (!Array.isArray(puddles) || puddles.length > PUDDLE_SLOTS) throw new RangeError(`${fn}: at most ${PUDDLE_SLOTS} puddles`);
  const heading = ((ripples?.toward ?? 58) * Math.PI) / 180;
  const uniforms = {
    uWxState: { value: new T.Vector4(0, 0, 0, 0) },
    uWxPuddles: { value: Array.from({ length: PUDDLE_SLOTS }, (_, i) => (puddles[i] ? new T.Vector4(puddles[i].x, puddles[i].z, puddles[i].rx, puddles[i].rz) : new T.Vector4(0, 0, 0, 1))) },
    uWxLampPos: { value: Array.from({ length: WET_LAMP_SLOTS }, () => new T.Vector3(0, -1e3, 0)) },
    uWxLampColor: { value: Array.from({ length: WET_LAMP_SLOTS }, () => new T.Vector3(0, 0, 0)) },
    uWxZenith: { value: new T.Vector3(0.2, 0.24, 0.3) }, uWxHorizon: { value: new T.Vector3(0.26, 0.29, 0.33) },
    uWxSnow: { value: new T.Color(snowColor) }, uWxDust: { value: new T.Color(dustColor) },
    uWxRipple: { value: new T.Vector4(Math.sin(heading), Math.cos(heading), ripples?.wavelength ?? 0.10, ripples?.strength ?? 1) },
    uWxGround: { value: new T.Vector2(groundY, groundBand) },
  };
  const point = new T.Vector3();
  function syncFrame() {
    if (!shelterFrame || !roofs.length) return;
    shelterFrame.updateWorldMatrix(true, false);
    uniforms.uWxShelterFrame.value.copy(shelterFrame.matrixWorld).invert();
  }
  if (roofs.length) {
    uniforms.uWxShelterFrame = { value: new T.Matrix4() };
    syncFrame();
    uniforms.uWxBounds = { value: roofs.map(r => new T.Vector4(r.minX, r.minZ, r.maxX, r.maxZ)) };
    uniforms.uWxHeight = { value: roofs.map(r => r.y) };
    uniforms.uWxFeather = { value: feather };
  }
  const roofDefine = roofs.length ? `#define WX_ROOFS ${roofs.length}\n` : '';
  const clones = new Map();
  const touched = [];

  function convert(material, sand) {
    if (!material?.isMeshStandardMaterial || material.transparent) return material;
    const key = `${material.uuid}:${sand}`;
    let copy = clones.get(key);
    if (copy) return copy;
    copy = material.clone();
    copy.name = `${material.name || 'surface'}.weather`;
    const inherited = material.onBeforeCompile;
    const inheritedKey = material.customProgramCacheKey();
    copy.onBeforeCompile = (shader, renderer) => {
      inherited?.call(copy, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWxWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWxWorld = transpose(mat3(viewMatrix)) * (mvPosition.xyz - viewMatrix[3].xyz);');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${roofDefine}${sand ? '#define WX_SAND\n' : ''}${PARS}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${SURFACE}`)
        .replace('#include <opaque_fragment>', MIRROR);
    };
    copy.customProgramCacheKey = () => `${inheritedKey}|weather2|${sand}|${roofs.length}`;
    clones.set(key, copy);
    return copy;
  }

  const api = {
    uniforms,
    puddles,
    /** Fraction of direct precipitation at a world point, matching the material. */
    exposureAt(x, y, z) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new RangeError('exposureAt: expected finite coordinates');
      if (shelterFrame && roofs.length) {
        point.set(x, y, z).applyMatrix4(uniforms.uWxShelterFrame.value);
        x = point.x; y = point.y; z = point.z;
      }
      let area = 0;
      for (let i = 0; i < roofs.length; i++) {
        const r = roofs[i];
        if (y >= r.y - 0.001) continue;
        if (!feather) {
          if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) return 0;
          continue;
        }
        const dx = Math.max(0, Math.min(x + feather, r.maxX) - Math.max(x - feather, r.minX));
        const dz = Math.max(0, Math.min(z + feather, r.maxZ) - Math.max(z - feather, r.minZ));
        area += dx * dz;
      }
      return feather ? 1 - ease(2 * feather ** 2, 4 * feather ** 2, area) : 1;
    },
    /** Converts every opaque standard material under `root`; returns the number of meshes. */
    apply(root) {
      let n = 0;
      root.traverse((o) => {
        if (!o.isMesh || !o.material || o.userData.nxAtmospheric || o.userData.nxNoWeather) return;
        const sand = o.userData.nxSurfaceWeather === 'sand';
        const next = Array.isArray(o.material) ? o.material.map((m) => convert(m, sand)) : convert(o.material, sand);
        if (next === o.material) return;
        touched.push([o, o.material]);
        o.material = next;
        n++;
      });
      return n;
    },
    /** Puts the original materials back. */
    restore() {
      for (const [o, m] of touched) o.material = m;
      touched.length = 0;
    },
    /** `{ wetness, puddles, snow, dust }`, each 0..1, and light `tones`. */
    set({ wetness = 0, puddles: fill = 0, snow = 0, dust = 0, tones = null } = {}) {
      syncFrame();
      uniforms.uWxState.value.set(clamp(wetness), clamp(fill), clamp(snow), clamp(dust));
      if (tones) {
        uniforms.uWxZenith.value.set(...tones.zenith);
        uniforms.uWxHorizon.value.set(...tones.horizon);
        for (let i = 0; i < WET_LAMP_SLOTS; i++) {
          const l = tones.lamps[i];
          if (l) {
            uniforms.uWxLampPos.value[i].set(l.pos[0], l.pos[1], l.pos[2]);
            uniforms.uWxLampColor.value[i].set(l.color[0] * l.power, l.color[1] * l.power, l.color[2] * l.power);
          } else {
            uniforms.uWxLampPos.value[i].set(0, -1e3, 0);
            uniforms.uWxLampColor.value[i].set(0, 0, 0);
          }
        }
      }
      return api;
    },
    get count() {
      return clones.size;
    },
  };
  return api;
}

/** Wet albedo of a porous surface over its dry albedo; 0.68 for worn asphalt. */
export const wetAlbedoFactor = (roughness, wetness = 1) => 1 - 0.35 * clamp((roughness - 0.5) / 0.4) * clamp(wetness);
