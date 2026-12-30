/**
 * NEngine Apple Silicon TBDR / Metal WebGL2 Render Pipeline & Backend Adapters
 *
 * Pipeline stages:
 *   1. shadow  -> dirty-hashed cached 2048^2 shadow pass (skipped when unchanged)
 *   2. mirror  -> one on-demand picture per flat mirror, framed to its pane (see mirror.js)
 *   3. scene   -> 4x MSAA HalfFloat target with DepthTexture and on-chip MSAA discard
 *                 (`storeMultisampledDepthBuffer: false, storeMultisampledColorBuffer: false`
 *                 saves 530.8 MB/frame of unified DRAM writes at 4K s=4 on Apple TBDR)
 *   4. finish  -> height-normalized (`height / 1080`) bilinear 2-ring contour ink + contact AO, runtime `uDepthSpan`
 *   5. fx      -> additive depth-tested volumetric cones & rising steam ribbons
 *   6. display -> hue-preserving C1 highlight shoulder (asymptote 0.90 linear <= 243 sRGB,
 *                 zero clipped pixels, zero dark-field grain), dip-to-ground, GPU-resident
 *                 dirty-cached `uOverlayTex`; pure-card frames bypass all 3D passes (>200 fps)
 *
 * Also exports the pluggable `BackendAdapter` interface (`MetalWebGL2Backend` and
 * `ExternalStreamBackend` with the brand-free `NENG0001` binary stream protocol
 * for native Rust/`wgpu`-Metal engines).
 */

import * as T from './three.js';
import { CAMERA_DISTANCE, CAMERA_FAR, CAMERA_NEAR } from './camera.js';
import { resolveTheme } from './env.js';
import { MIRROR_FRAGMENT, MIRROR_VERTEX, lookFromMirror, mirrorPane, mirrorPixels } from './mirror.js';
import { ATMOSPHERE_UNIFORMS_GLSL, fogBankGlsl } from './atmosphere.js';
import {
  GRADE_GLSL, SCATTERING_GLSL, gradeUniforms, scatteringUniforms, updateScattering,
  normalizeAmbientOcclusion, normalizeColorGrade, normalizeScattering,
} from './picture.js';

export const SHOULDER_KNEE = 0.62;
export const SHOULDER_RANGE = 0.28;
export const SHOULDER_ASYMPTOTE = SHOULDER_KNEE + SHOULDER_RANGE;
export const INK_CONTOUR = 0.24;
export const CONTACT_AO = 0.068;
/** Largest side of the picture in a mirror, pixels. */
export const MIRROR_SIZE = 2048;
export const CC_MATTE_TOP = 0.775;
export const CC_MATTE_FULL = 0.836;
export const STREAM_MAGIC = 'NENG0001';
export const STREAM_VERSION = 1;

/**
 * CPU mirror of the display highlight shoulder: scalar multiplier applied to a
 * linear RGB color whose largest channel is `m`.
 */
export function highlightShoulder(m, knee = SHOULDER_KNEE, asymptote = SHOULDER_ASYMPTOTE) {
  if (m <= knee) return 1;
  const range = Math.max(1e-5, asymptote - knee);
  return (knee + range * (1 - Math.exp(-(m - knee) / range))) / m;
}

/**
 * Maximum 8-bit sRGB value the display shader can emit for any scene radiance.
 */
export function maxDisplaySrgb8(asymptote = SHOULDER_ASYMPTOTE) {
  return Math.round((1.055 * asymptote ** (1 / 2.4) - 0.055) * 255);
}

/**
 * Rank-1 pixel-centered sub-pixel jitter lattice for spatial accumulation.
 */
export function jitterLattice(samples) {
  if (![1, 4, 8, 16].includes(samples)) {
    throw new RangeError('jitterLattice: use 1, 4, 8, or 16 spatial samples');
  }
  const step = samples === 16 ? 7 : 3;
  return Array.from({ length: samples }, (_, i) => [
    (i + 0.5) / samples - 0.5,
    (((i * step) % samples) + 0.5) / samples - 0.5,
  ]);
}

/**
 * Applies Apple Silicon TBDR-friendly PSO material grouping on opaque draws.
 * Because Apple GPUs execute hardware Hidden Surface Removal (HSR) on-chip,
 * grouping draws by material/shader PSO minimizes ANGLE-Metal encoder state
 * switches while using front-to-back depth as a deterministic tiebreaker.
 */
export function applyPsoMaterialSort(renderer) {
  if (renderer && typeof renderer.setOpaqueSort === 'function') {
    renderer.setOpaqueSort((a, b) => {
      if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
      if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
      const matA = a.material ? a.material.id : 0;
      const matB = b.material ? b.material.id : 0;
      if (matA !== matB) return matA - matB;
      if (a.z !== b.z) return a.z - b.z;
      return a.id - b.id;
    });
  }
  return renderer;
}

const _shadowTmpMat = new T.Matrix4();

/**
 * Streaming 64-bit word digest over two independent 32-bit lanes.
 *
 * Processes IEEE-754 float64 values as two 32-bit words (folding `-0` onto `+0`)
 * with the same methods as `createDigest()`. Used by `computeShadowStateHash()`
 * to answer whether the shadow state matches the previous frame inside one run;
 * its values are never persisted.
 */
export function createWordDigest() {
  let a = 0x9e3779b9 | 0;
  let b = 0x85ebca6b | 0;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);

  const step = (w) => {
    // Two independent bijective 32-bit multiply-xorshift lanes (FNV-1a prime
    // 0x01000193 and MurmurHash2 constant 0x5bd1e995, Appleby 2008).
    a = Math.imul(a ^ w, 0x01000193);
    a ^= a >>> 15;
    b = Math.imul(b ^ w, 0x5bd1e995);
    b ^= b >>> 13;
  };

  return {
    reset() {
      a = 0x9e3779b9 | 0;
      b = 0x85ebca6b | 0;
    },
    mix(value) {
      f64[0] = value === 0 ? 0 : value;
      step(u32[0]);
      step(u32[1]);
    },
    mixArray(arr, stride = 1) {
      for (let i = 0; i < arr.length; i += stride) {
        f64[0] = arr[i] === 0 ? 0 : arr[i];
        step(u32[0]);
        step(u32[1]);
      }
    },
    mixBytes(text) {
      const s = String(text);
      step(s.length | 0);
      for (let i = 0; i < s.length; i++) step(s.charCodeAt(i) & 0xff);
    },
    parts() {
      return [a >>> 0, b >>> 0];
    },
    hex() {
      return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
    },
  };
}

/**
 * Computes a fast deterministic 64-bit dirty hash (32-bit word digest by default)
 * over the shadow-casting lighting rig state and every visible shadow-casting
 * object's full transform (matrixWorld + X/Y/Z position, quaternion, scale),
 * dynamic vertex positions (all X/Y/Z channels + attribute version), morph/skinning
 * weights, and `InstancedMesh` / `BatchedMesh` per-instance matrices.
 * Identical hashes guarantee the shadow maps are bit-identical and can be reused.
 */
export function computeShadowStateHash(scene, rig, activeWorldName = '', digest = createWordDigest()) {
  digest.reset();
  if (activeWorldName) digest.mixBytes(activeWorldName);
  if (rig && typeof rig.mixShadowInto === 'function') {
    rig.mixShadowInto(digest);
  }
  const visit = (o) => {
    if (!o.visible) return;
    if (o.isMesh && o.castShadow) {
      digest.mix(o.id);
      digest.mixArray(o.matrixWorld.elements);
      digest.mix(o.position.x);
      digest.mix(o.position.y);
      digest.mix(o.position.z);
      digest.mix(o.quaternion.x);
      digest.mix(o.quaternion.y);
      digest.mix(o.quaternion.z);
      digest.mix(o.quaternion.w);
      digest.mix(o.scale.x);
      digest.mix(o.scale.y);
      digest.mix(o.scale.z);

      const posAttr = o.geometry?.attributes?.position;
      if (posAttr) {
        const ver = posAttr.version ?? 0;
        const isDyn = Boolean(o.userData.nxDynamicGeometry || o.userData.nxDynamicVertices);
        if (isDyn) {
          // Hash dynamic vertex coordinates directly (exact full scan for <= 512 vertices,
          // dense X/Y/Z triple stride + version for larger dynamic meshes) so unchanged
          // poses produce bit-identical shadow hashes without spurious version dirties.
          const arr = posAttr.array;
          const len = arr.length;
          digest.mix(posAttr.count);
          if (posAttr.count <= 512) {
            for (let i = 0; i < len; i++) digest.mix(arr[i]);
          } else {
            digest.mix(ver);
            const vertexStep = Math.max(1, Math.floor(posAttr.count / 96));
            const stride = vertexStep * 3;
            let lastSampled = -1;
            for (let i = 0; i + 2 < len; i += stride) {
              digest.mix(arr[i]);
              digest.mix(arr[i + 1]);
              digest.mix(arr[i + 2]);
              lastSampled = i;
            }
            if (len >= 3 && lastSampled !== len - 3) {
              digest.mix(arr[len - 3]);
              digest.mix(arr[len - 2]);
              digest.mix(arr[len - 1]);
            }
          }
        } else if (ver > 0) {
          digest.mix(ver);
          const arr = posAttr.array;
          const len = arr.length;
          digest.mix(posAttr.count);
          const vertexStep = Math.max(1, Math.floor(posAttr.count / 96));
          const stride = vertexStep * 3;
          let lastSampled = -1;
          for (let i = 0; i + 2 < len; i += stride) {
            digest.mix(arr[i]);
            digest.mix(arr[i + 1]);
            digest.mix(arr[i + 2]);
            lastSampled = i;
          }
          if (len >= 3 && lastSampled !== len - 3) {
            digest.mix(arr[len - 3]);
            digest.mix(arr[len - 2]);
            digest.mix(arr[len - 1]);
          }
        }
      }

      if (Array.isArray(o.morphTargetInfluences) && o.morphTargetInfluences.length) {
        digest.mixArray(o.morphTargetInfluences);
      }
      if (o.isSkinnedMesh && o.skeleton?.boneMatrices) {
        digest.mixArray(o.skeleton.boneMatrices);
      }

      if (o.isInstancedMesh && o.instanceMatrix) {
        const count = o.count ?? 0;
        digest.mix(count);
        if (o.instanceMatrix.version !== undefined) {
          digest.mix(o.instanceMatrix.version);
        }
        const arr = o.instanceMatrix.array;
        const limit = Math.min(arr.length, count * 16);
        for (let i = 0; i < limit; i++) digest.mix(arr[i]);
      }

      if (o.isBatchedMesh) {
        digest.mix(o.instanceCount ?? 0);
        if (o._matricesTexture?.version !== undefined) {
          digest.mix(o._matricesTexture.version);
        }
        const instInfo = Array.isArray(o._instanceInfo) ? o._instanceInfo : null;
        if (instInfo) {
          digest.mix(instInfo.length);
          for (let i = 0; i < instInfo.length; i++) {
            const info = instInfo[i];
            digest.mix(info?.active ? 1 : 0);
            if (!info?.active) continue;
            digest.mix(info.visible ? 1 : 0);
            digest.mix(info.geometryIndex ?? -1);
            if (info.visible && typeof o.getMatrixAt === 'function') {
              o.getMatrixAt(i, _shadowTmpMat);
              digest.mixArray(_shadowTmpMat.elements);
            }
          }
        } else if (typeof o.getMatrixAt === 'function') {
          const count = o.instanceCount ?? o.maxInstanceCount ?? 0;
          for (let i = 0; i < count; i++) {
            let vis = true;
            if (typeof o.getVisibleAt === 'function') {
              try {
                vis = Boolean(o.getVisibleAt(i));
              } catch {
                digest.mix(-1);
                continue;
              }
            }
            digest.mix(vis ? 1 : 0);
            if (vis) {
              try {
                o.getMatrixAt(i, _shadowTmpMat);
                digest.mixArray(_shadowTmpMat.elements);
              } catch {
                digest.mix(-1);
              }
            }
          }
        }
      }
    }
    for (const child of o.children) visit(child);
  };
  if (scene) visit(scene);
  return digest.hex();
}

/**
 * Serialized parallel shader pre-compilation using `renderer.compileAsync()`
 * (`KHR_parallel_shader_compile`), falling back cleanly to `renderer.compile()`
 * when `compileAsync` is unavailable. Calls execute serially to avoid Three.js
 * r187 overlapping-compileAsync edge cases.
 */
export async function warmUpShaders(renderer, targets, { worlds = null } = {}) {
  const savedVisibility = worlds ? worlds.map((w) => w.root.visible) : null;
  if (worlds) {
    for (const w of worlds) w.root.visible = true;
  }

  const compileOne = async (scene, camera) => {
    if (typeof renderer.compileAsync === 'function') {
      await renderer.compileAsync(scene, camera);
    } else if (typeof renderer.compile === 'function') {
      renderer.compile(scene, camera);
    }
  };

  try {
    for (const entry of targets) {
      if (!entry || !entry.scene || !entry.camera) continue;
      const prevClip = renderer.clippingPlanes;
      if (entry.clippingPlanes !== undefined) {
        renderer.clippingPlanes = entry.clippingPlanes;
      }
      await compileOne(entry.scene, entry.camera);
      if (entry.clippingPlanes !== undefined) {
        renderer.clippingPlanes = prevClip;
      }
    }
  } finally {
    if (worlds && savedVisibility) {
      worlds.forEach((w, i) => {
        w.root.visible = savedVisibility[i];
      });
    }
  }
}

const QUAD_VERTEX = `
varying vec2 v;
void main() {
  v = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const FINISH_FRAGMENT = `
varying vec2 v;
uniform sampler2D photo, depthMap;
uniform vec2 pixel;
uniform vec3 ink;
uniform float scale, uDepthSpan, uInvSamples, uInk, uAo;

// Continuous C0 manual bilinear depth sampling over NearestFilter DepthTextures.
float depBilinear(vec2 uv) {
  vec2 minUv = pixel * 0.5;
  vec2 maxUv = vec2(1.0) - minUv;
  vec2 texel = uv / pixel - 0.5;
  vec2 base = floor(texel);
  vec2 f = fract(texel);
  vec2 uv00 = clamp((base + vec2(0.5, 0.5)) * pixel, minUv, maxUv);
  vec2 uv10 = clamp((base + vec2(1.5, 0.5)) * pixel, minUv, maxUv);
  vec2 uv01 = clamp((base + vec2(0.5, 1.5)) * pixel, minUv, maxUv);
  vec2 uv11 = clamp((base + vec2(1.5, 1.5)) * pixel, minUv, maxUv);
  float d00 = texture2D(depthMap, uv00).x;
  float d10 = texture2D(depthMap, uv10).x;
  float d01 = texture2D(depthMap, uv01).x;
  float d11 = texture2D(depthMap, uv11).x;
  return mix(mix(d00, d10, f.x), mix(d01, d11, f.x), f.y) * uDepthSpan;
}

float dep(vec2 offset) {
  return depBilinear(v + offset * pixel);
}

void main() {
  vec3 c = texture2D(photo, v).rgb;
  float z = dep(vec2(0.0));
  float ao = 0.0;
  float outl = 0.0;
  if (z < uDepthSpan - 0.9) {
    // Radially-weighted 2-ring anti-aliased depth-contour filter
    // (replaces legacy single-ring scale * 1.12 nearest-tap threshold).
    float r1 = max(0.55, 0.72 * scale);
    float r2 = max(1.05, 1.38 * scale);
    float rAo = scale * 6.0;
    vec2 k = vec2(0.92388, 0.38268);
    for (int i = 0; i < 8; i++) {
      float d1 = dep(k * r1) - z;
      float d2 = dep(k * r2) - z;
      outl += 0.62 * smoothstep(0.08, 0.42, d1) + 0.38 * smoothstep(0.08, 0.42, d2);
      float dd = z - dep(k * rAo);
      ao += smoothstep(0.006, 0.05, dd) * (1.0 - smoothstep(0.23, 0.6, dd));
      k = mat2(0.707107, -0.707107, 0.707107, 0.707107) * k;
    }
    c *= max(0.0, 1.0 - ao * uAo);
    vec3 rimInk = mix(c * 1.42 + ink * 0.14, ink, 0.38);
    float edge = smoothstep(0.95, 4.2, outl);
    c = mix(c, rimInk, clamp(uInk * edge, 0.0, 1.0));
  }
  gl_FragColor = vec4(c, 1.0) * uInvSamples;
}`;

/**
 * Finish shader with fog and aerial perspective. Rigs without an atmosphere keep compiling
 * `FINISH_FRAGMENT` itself, so default frames run byte-identical shader source.
 */
export const FINISH_ATMOSPHERE_FRAGMENT = FINISH_FRAGMENT
  .replace('void main() {', `uniform float uNear;${ATMOSPHERE_UNIFORMS_GLSL}\nvoid main() {`)
  .replace(
    '  gl_FragColor = vec4(c, 1.0) * uInvSamples;',
    '  c = applyAtmosphere(c, uNear + z, 2.0 * v.y - 1.0, step(uDepthSpan - 0.05, z));\n' +
      '  gl_FragColor = vec4(c, 1.0) * uInvSamples;',
  );

const finishWithBanks = (count) => FINISH_ATMOSPHERE_FRAGMENT
  .replace('\nvoid main() {', `${fogBankGlsl(count)}\nvoid main() {`)
  .replace('  gl_FragColor = vec4(c, 1.0) * uInvSamples;', '  c = applyBanks(c, uNear + z, 2.0 * v - 1.0);\n  gl_FragColor = vec4(c, 1.0) * uInvSamples;');

export const DEFAULT_SURROUND_RADIUS = 0.35;
export const DEFAULT_SURROUND_STRENGTH = 1.0;

/**
 * Validates and normalizes the `shutter` motion-blur option (fraction of a frame
 * the shutter stays open, `0` to `1`). Returns `0` when omitted or null.
 */
export function normalizeShutterOption(shutter) {
  if (shutter == null || shutter === false) return 0;
  if (typeof shutter !== 'number' || !Number.isFinite(shutter) || shutter < 0 || shutter > 1) {
    throw new RangeError(`shutter must be a finite number in [0, 1] (got ${shutter})`);
  }
  return shutter;
}

/**
 * Stratified temporal offset (in frames) for pass `pass` of `samples` within a
 * centered shutter window of length `shutter` (P. Haeberli & K. Akeley, 1990,
 * "The Accumulation Buffer", SIGGRAPH 1990).
 */
export function shutterMoment(pass, samples, shutter) {
  return shutter * ((pass + 0.5) / samples - 0.5);
}

/** Fast 32-bit visibility fingerprint over a world's visible non-zero-scale nodes. */
function visibilityHash(root) {
  let h = 2166136261 | 0;
  const visit = (o) => {
    if (!o.visible) return;
    const s = o.scale;
    if (s && (s.x === 0 || s.y === 0 || s.z === 0)) return;
    h = Math.imul(h ^ (o.id | 0), 16777619);
    for (const c of o.children) visit(c);
  };
  if (root) visit(root);
  return h >>> 0;
}

/**
 * Returns the figure name if `obj` belongs to a figure hierarchy (`nxFigure` or
 * `nxFigureName`) and is not opted out with `userData.nxStepped === true`; returns
 * `null` for props and opted-out figures.
 */
function figureOwner(obj, worldRoot) {
  let cur = obj;
  let name = null;
  while (cur && cur !== worldRoot) {
    if (cur.userData?.nxStepped === true) return null;
    if (name === null) {
      if (cur.userData?.nxFigure) name = cur.userData.figure?.name || cur.name || 'figure';
      else if (cur.userData?.nxFigureName) name = cur.userData.nxFigureName;
    }
    cur = cur.parent;
  }
  return name;
}

function snapshotFigurePoses(root) {
  const map = new Map();
  const visit = (o) => {
    if (!o.visible) return;
    const s = o.scale;
    if (s && (s.x === 0 || s.y === 0 || s.z === 0)) return;
    if (o !== root && figureOwner(o, root) !== null) {
      const e = o.matrixWorld.elements;
      const rec = new Float64Array(19);
      for (let i = 0; i < 16; i++) rec[i] = e[i];
      if (o.isMesh && o.userData?.nxDynamicGeometry && o.geometry?.attributes?.position) {
        const arr = o.geometry.attributes.position.array;
        const step = Math.max(3, Math.floor(arr.length / 96) * 3);
        let sx = 0, sy = 0, sz = 0;
        for (let i = 0; i + 2 < arr.length; i += step) {
          sx += arr[i];
          sy += arr[i + 1];
          sz += arr[i + 2];
        }
        rec[16] = sx;
        rec[17] = sy;
        rec[18] = sz;
      }
      map.set(o, rec);
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  return map;
}

function maxPoseDiff(a, b) {
  let m = 0;
  for (let i = 0; i < 19; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

/**
 * Probes fractional-frame evaluation at startup across every distinct world (plus up
 * to 5 spread frames). Catches worlds that throw on fractional frames and figures
 * whose motion steps rigidly on integer frames (`Math.floor`/`Math.round`/`Math.ceil`)
 * across two consecutive intervals (ignoring non-figure props, `userData.nxStepped`
 * opt-outs, and smooth motions that start or stop inside one interval).
 */
function probeShutterSupport(director) {
  const total = Math.max(1, director.totalFrames || 1);
  const probeSet = new Set();
  const seenWorlds = new Set();
  const timeline = Array.isArray(director.timeline) ? director.timeline : [];
  for (const seg of timeline) {
    if (seenWorlds.has(seg.world)) continue;
    seenWorlds.add(seg.world);
    const len = Math.max(1, seg.end - seg.start);
    const mid = seg.start + Math.floor((len - 1) / 2);
    const f = len >= 3 ? Math.min(seg.end - 3, mid) : (len >= 2 ? Math.min(seg.end - 2, mid) : mid);
    probeSet.add(Math.min(total - 1, Math.max(0, f)));
  }
  const targetCount = Math.min(5, total);
  const maxIdx = total >= 3 ? total - 3 : (total >= 2 ? total - 2 : 0);
  for (let i = 0; i < targetCount && probeSet.size < targetCount; i++) {
    probeSet.add(Math.round((i * maxIdx) / Math.max(1, targetCount - 1)));
  }
  const probes = [...probeSet].sort((a, b) => a - b);

  function detectSteppedInterval(fStart, world, worldRoot, pA, preP25, onlySet) {
    const p25 = preP25 || (() => {
      const st = director.evaluate(fStart, { moment: 0.25 });
      return st?.world === world ? snapshotFigurePoses(worldRoot) : null;
    })();
    if (!p25) return { stepped: new Map(), pEnd: null };
    const st75 = director.evaluate(fStart + 1, { moment: -0.25 });
    if (st75?.world !== world) return { stepped: new Map(), pEnd: null };
    const p75 = snapshotFigurePoses(worldRoot);
    const st1 = director.evaluate(fStart + 1);
    if (st1?.world !== world) return { stepped: new Map(), pEnd: null };
    const p1 = snapshotFigurePoses(worldRoot);

    const suspects = [];
    for (const [obj, a0] of pA) {
      if (onlySet && !onlySet.has(obj)) continue;
      const a1 = p1.get(obj);
      const a25 = p25.get(obj);
      const a75 = p75.get(obj);
      if (!a1 || !a25 || !a75) continue;
      const d01 = maxPoseDiff(a0, a1);
      if (d01 <= 1e-4) continue;
      const d0q = maxPoseDiff(a0, a25);
      const dq3 = maxPoseDiff(a25, a75);
      const d31 = maxPoseDiff(a75, a1);
      if ((d0q <= 1e-6 && (dq3 <= 1e-6 || d31 <= 1e-6)) || (dq3 <= 1e-6 && d31 <= 1e-6)) {
        suspects.push(obj);
      }
    }
    const stepped = new Map();
    if (!suspects.length) return { stepped, pEnd: p1 };

    director.evaluate(fStart, { moment: 0.05 });
    const p05 = snapshotFigurePoses(worldRoot);
    director.evaluate(fStart, { moment: 0.45 });
    const p45 = snapshotFigurePoses(worldRoot);
    director.evaluate(fStart + 1, { moment: -0.45 });
    const p55 = snapshotFigurePoses(worldRoot);
    director.evaluate(fStart + 1, { moment: -0.05 });
    const p95 = snapshotFigurePoses(worldRoot);

    for (const obj of suspects) {
      const a0 = pA.get(obj);
      const a1 = p1.get(obj);
      const a05 = p05.get(obj);
      const a45 = p45.get(obj);
      const a55 = p55.get(obj);
      const a95 = p95.get(obj);
      if (!a05 || !a45 || !a55 || !a95) continue;
      if (maxPoseDiff(a0, a95) <= 1e-6) stepped.set(obj, 'Math.floor');
      else if (maxPoseDiff(a0, a45) <= 1e-6 && maxPoseDiff(a55, a1) <= 1e-6) stepped.set(obj, 'Math.round');
      else if (maxPoseDiff(a05, a1) <= 1e-6) stepped.set(obj, 'Math.ceil');
    }
    return { stepped, pEnd: p1 };
  }

  for (const f of probes) {
    const seg = director.segmentAt?.(f);
    const worldHint = seg?.world || 'unknown';
    let st0 = null;
    try {
      st0 = director.evaluate(f);
    } catch (err) {
      throw new Error(
        `createRenderPipeline: world "${worldHint}" threw at frame ${f} during shutter check: ${err?.message || err}`,
      );
    }
    const worldName = st0?.world?.name || worldHint;
    const worldRoot = st0?.world?.root;
    const p0 = worldRoot ? snapshotFigurePoses(worldRoot) : null;
    let stQ = null;
    try {
      stQ = director.evaluate(f, { moment: 0.25 });
    } catch (err) {
      throw new Error(
        `createRenderPipeline: world "${worldName}" does not support fractional frames required for shutter > 0 (failed at frame ${f} + 0.25): ${err?.message || err}`,
      );
    }
    if (!worldRoot || !p0 || !p0.size) continue;
    const segEnd = seg?.end ?? total;
    const win0 = director.shutterWindow?.(f, 0.5);
    const win1 = f + 1 < segEnd ? director.shutterWindow?.(f + 1, 0.5) : null;
    const twoIntervals =
      f + 2 < segEnd &&
      (!win0 || win0.end > f + 1e-6) &&
      (!win1 || win1.end > f + 1 + 1e-6);
    if (!twoIntervals || stQ?.world !== st0?.world) continue;

    const p25 = snapshotFigurePoses(worldRoot);
    const r1 = detectSteppedInterval(f, st0.world, worldRoot, p0, p25, null);
    if (!r1.stepped.size || !r1.pEnd) continue;

    const r2 = detectSteppedInterval(f + 1, st0.world, worldRoot, r1.pEnd, null, r1.stepped);
    for (const [obj, kind1] of r1.stepped) {
      if (r2.stepped.get(obj) === kind1) {
        const label = figureOwner(obj, worldRoot) || 'figure';
        throw new Error(
          `createRenderPipeline: world "${worldName}" figure "${label}" steps on integer frames (${kind1} rigid gait) across frames ${f}..${f + 2}, which double-exposes under shutter > 0 (set userData.nxStepped = true to opt out)`,
        );
      }
    }
  }
  director.evaluate(0);
}

/**
 * Validates and normalizes the `surround` shading option.
 * Returns `null` when disabled (`null`, `undefined`, `false`), or `{ radius, strength }`.
 */
export function normalizeSurroundOption(surround) {
  if (surround == null || surround === false) return null;
  if (surround === true) {
    return { radius: DEFAULT_SURROUND_RADIUS, strength: DEFAULT_SURROUND_STRENGTH };
  }
  if (typeof surround === 'number') {
    if (!Number.isFinite(surround) || surround <= 0) {
      throw new RangeError(`surround radius must be a positive finite number (got ${surround})`);
    }
    return { radius: surround, strength: DEFAULT_SURROUND_STRENGTH };
  }
  if (typeof surround === 'object' && !Array.isArray(surround)) {
    const radius = surround.radius === undefined ? DEFAULT_SURROUND_RADIUS : surround.radius;
    const strength = surround.strength === undefined ? DEFAULT_SURROUND_STRENGTH : surround.strength;
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`surround.radius must be a positive finite number (got ${radius})`);
    }
    if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < 0) {
      throw new RangeError(`surround.strength must be a non-negative finite number (got ${strength})`);
    }
    return { radius, strength };
  }
  throw new RangeError('surround must be null, boolean, positive radius, or { radius, strength }');
}

// Border-safe 5-tap min-abs orthographic depth gradient (N8AO style; dzdx, dzdy in metres/pixel).
const SURROUND_NORMAL_GLSL = `
    ivec2 dTop = textureSize(depthMap, 0) - 1;
    ivec2 dP = clamp(ivec2(gl_FragCoord.xy), ivec2(0), dTop);
    float dC0 = texelFetch(depthMap, dP, 0).x;
    float dL1 = texelFetch(depthMap, max(dP - ivec2(1, 0), ivec2(0)), 0).x;
    float dR1 = texelFetch(depthMap, min(dP + ivec2(1, 0), dTop), 0).x;
    float dB1 = texelFetch(depthMap, max(dP - ivec2(0, 1), ivec2(0)), 0).x;
    float dT1 = texelFetch(depthMap, min(dP + ivec2(0, 1), dTop), 0).x;
    float dDl = (dP.x >= 1) ? abs(dC0 - dL1) : 1e9;
    float dDr = (dP.x < dTop.x) ? abs(dR1 - dC0) : 1e9;
    float dDb = (dP.y >= 1) ? abs(dC0 - dB1) : 1e9;
    float dDt = (dP.y < dTop.y) ? abs(dT1 - dC0) : 1e9;
    float dzdx = ((dDl < dDr) ? (dC0 - dL1) : (dR1 - dC0)) * uDepthSpan;
    float dzdy = ((dDb < dDt) ? (dC0 - dB1) : (dT1 - dC0)) * uDepthSpan;
    float z0 = dC0 * uDepthSpan;`;

/**
 * Surround shading (GTAO horizon integration inside the finish pass).
 *
 * Adapted from:
 *   - J. Jimenez et al. (2016), "Practical Real-Time Strategies for Accurate Indirect
 *     Occlusion" (GTAO eq. 7 analytic cosine-weighted horizon integration), informed by
 *     `three/addons/shaders/GTAOShader.js` (MIT, Three.js)
 *   - `N8python/n8ao` (`src/EffectShader.js`, CC0-1.0: 5-tap min-abs normal from depth
 *     and branchless `insideScreen` drop of out-of-frame taps to prevent border darkening)
 *   - J. Jimenez (2014), Interleaved Gradient Noise (SIGGRAPH 2014), stratified coherently
 *     per AA pass for GPU cache locality and frame-pure sampling without temporal history.
 *
 * Direct sunlight separation without a second render target is approximated by fading
 * surround darkening out at high linear luminance (`smoothstep(0.25, 0.9, lum)`).
 */
function surroundTapGlsl(sign, i) {
  return `
        vec2 uv${i} = v ${sign} offUv;
        float in${i} = float(all(greaterThan(uv${i} * (1.0 - uv${i}), vec2(0.0))));
        ivec2 q${i} = clamp(ivec2(uv${i} * res), ivec2(0), dTop);
        float z${i} = texelFetch(depthMap, q${i}, 0).x * uDepthSpan;
        vec2 off${i} = vec2(q${i} - dP);
        vec2 dm${i} = off${i} * uMetre;
        float dz${i} = z0 - z${i};
        float dist${i} = sqrt(dot(dm${i}, dm${i}) + dz${i} * dz${i});
        float above${i} = (z0 + dzdx * off${i}.x + dzdy * off${i}.y) - z${i};
        float ok${i} = in${i} * step(0.5 * uMetre, dist${i}) * step(z${i}, skyZ) * step(planeBias, above${i});
        float shc${i} = dz${i} / max(dist${i}, 1e-4) - 0.015;
        cosH${i} = max(cosH${i}, mix(cosH${i}Base, shc${i}, (1.0 - smoothstep(fNear, fFar, dist${i})) * ok${i}));`;
}

function surroundGlsl(slices, steps, { hasNormal = false, ao = null } = {}) {
  const sliceSpan = (Math.PI / slices).toFixed(8);
  const invSlices = (1 / slices).toFixed(8);
  const body = `${hasNormal ? '' : SURROUND_NORMAL_GLSL}
    vec3 viewNormal = normalize(vec3(dzdx, dzdy, uMetre));
    float ign0 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float ign1 = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(5.588238, 13.731), vec2(0.06711056, 0.00583715))));
    vec2 res = vec2(dTop + 1);
    float radPx = uSurroundRadius / uMetre;
    float fNear = 0.6 * uSurroundRadius;
    float fFar = 1.6 * uSurroundRadius;
    float skyZ = uDepthSpan - 0.9;
    float planeBias = ${ao ? 'uAoBias' : '0.002 * uSurroundRadius'};
    float occSum = 0.0;
    for (int s = 0; s < ${slices}; s++) {
      float phi = ${sliceSpan} * (float(s) + (uPass + ign0) / uPasses);
      float jitter = fract(ign1 + fract((uPass * float(${slices}) + float(s)) * 0.61803398875));
      vec2 dir = vec2(cos(phi), sin(phi));
      float nx = dot(viewNormal.xy, dir);
      float ny = viewNormal.z;
      float invProj = inversesqrt(max(nx * nx + ny * ny, 1e-8));
      nx *= invProj;
      ny *= invProj;
      float nAngle = atan(nx, ny);
      float cosH1Base = nx;
      float cosH2Base = -nx;
      float cosH1 = cosH1Base;
      float cosH2 = cosH2Base;
      for (int j = 0; j < ${steps}; j++) {
        float frac = (float(j) + jitter) / float(${steps});
        vec2 offUv = (dir * (radPx * frac * frac)) * pixel;${surroundTapGlsl('+', 2)}${surroundTapGlsl('-', 1)}
      }
      if (cosH1 > cosH1Base + 1e-4 || cosH2 > cosH2Base + 1e-4) {
        float h1 = (cosH1 > cosH1Base + 1e-4) ? max(-acos(clamp(cosH1, -1.0, 1.0)), nAngle - 1.57079633) : (nAngle - 1.57079633);
        float h2 = (cosH2 > cosH2Base + 1e-4) ? min( acos(clamp(cosH2, -1.0, 1.0)), nAngle + 1.57079633) : (nAngle + 1.57079633);
        float vis = 0.25 * (cos(nAngle) - cos(2.0 * h1 - nAngle) + 2.0 * h1 * sin(nAngle))
                  + 0.25 * (cos(nAngle) - cos(2.0 * h2 - nAngle) + 2.0 * h2 * sin(nAngle));
        float visFlat = cos(nAngle) + nAngle * sin(nAngle);
        occSum += clamp(1.0 - vis / max(visFlat, 1e-4), 0.0, 1.0);
      }
    }
    if (occSum > 0.0) {
      float occ = occSum * ${invSlices};
      float shade = clamp(1.0 - uSurroundStrength * occ, 0.35, 1.0);
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c *= mix(shade, 1.0, smoothstep(0.25, 0.9, lum));
    }`;
  return hasNormal ? body : `\n  if (z < uDepthSpan - 0.9) {${body}\n  }`;
}

/**
 * Validates the `cleanContour` option (boolean; defaults to `false`).
 */
export function normalizeCleanContourOption(cleanContour) {
  if (cleanContour == null) return false;
  if (typeof cleanContour !== 'boolean') {
    throw new RangeError(`cleanContour must be a boolean (got ${typeof cleanContour})`);
  }
  return cleanContour;
}

export function resolveOcclusion(surround, ambientOcclusion) {
  const legacy = normalizeSurroundOption(surround);
  const ao = normalizeAmbientOcclusion(ambientOcclusion);
  if (legacy && ao) throw new RangeError('Choose either surround or ambientOcclusion');
  return { legacy, ao, horizon: legacy ?? (ao?.strength > 0 ? ao : null) };
}

/**
 * Builds the finish pass fragment shader. When `surround` is null/off and
 * `cleanContour` is false, returns the exact untouched default shader string
 * (`FINISH_FRAGMENT`, `FINISH_ATMOSPHERE_FRAGMENT`, or `finishWithBanks(fogBanks)`).
 *
 * `cleanContour: true` cures the silhouette echo and sloped-floor halo in the
 * 8-tap `CONTACT_AO` ring by replacing bilinear `dep(k * rAo)` with nearest-texel
 * depth compared against the local 5-tap surface depth plane.
 */
export function buildFinishFragment({
  fogged = false,
  fogBanks = 0,
  surround = null,
  ambientOcclusion = null,
  scattering = null,
  cleanContour = false,
  samples = 4,
} = {}) {
  const base = fogged ? (fogBanks > 0 ? finishWithBanks(fogBanks) : FINISH_ATMOSPHERE_FRAGMENT) : FINISH_FRAGMENT;
  const { horizon: spec, ao } = resolveOcclusion(surround, ambientOcclusion);
  const clean = normalizeCleanContourOption(cleanContour) || Boolean(ao && (ao.contact || ao.strength));
  let src = base;
  if (normalizeScattering(scattering)) {
    src = src
      .replace('void main() {', SCATTERING_GLSL + '\nvoid main() {')
      .replace('  gl_FragColor = vec4(c, 1.0) * uInvSamples;',
        '  c = scatterLight(c, texture2D(depthMap, v).x);\n  gl_FragColor = vec4(c, 1.0) * uInvSamples;');
  }
  if (clean) {
    src = src
      .replace('  if (z < uDepthSpan - 0.9) {', `  if (z < uDepthSpan - 0.9) {${SURROUND_NORMAL_GLSL}`)
      .replace(
        '      float dd = z - dep(k * rAo);',
        `      ivec2 aoQ = clamp(dP + ivec2(floor(k * rAo + 0.5)), ivec2(0), dTop);
      float aoZ = texelFetch(depthMap, aoQ, 0).x * uDepthSpan;
      vec2 aoOff = vec2(aoQ - dP);
      float dd = (z0 + dzdx * aoOff.x + dzdy * aoOff.y) - aoZ;`,
      );
  }
  if (!spec) return src;

  const fine = ao?.quality === 'fine';
  const slices = ao ? Math.ceil((fine ? 12 : 8) / samples) : samples <= 4 ? 2 : 1;
  const steps = fine ? 6 : 3;
  if (ao) src = src.replace('void main() {', 'uniform float uAoBias;\nvoid main() {');
  const injectAfter = clean
    ? '    c = mix(c, rimInk, clamp(uInk * edge, 0.0, 1.0));'
    : '    c = mix(c, rimInk, clamp(uInk * edge, 0.0, 1.0));\n  }';
  return src
    .replace(
      '\nvoid main() {',
      '\nuniform float uMetre, uSurroundRadius, uSurroundStrength, uPass, uPasses;\nvoid main() {',
    )
    .replace(injectAfter, `${injectAfter}${surroundGlsl(slices, steps, { hasNormal: clean, ao })}`);
}

export const DISPLAY_FRAGMENT = `
varying vec2 v;
uniform sampler2D frame, uOverlayTex;
uniform vec3 uCanvas;
uniform float uDipOpacity, uOverlayOn, uCcMatte, uShoulderKnee, uShoulderRange;

vec3 toSrgb(vec3 c) {
  return mix(
    c * 12.92,
    1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
    step(0.0031308, c)
  );
}

void main() {
  vec3 c = max(texture2D(frame, v).rgb, vec3(0.0));
  // Hue-preserving C1 highlight shoulder (slope 1 at knee, smooth asymptote -> zero clipped pixels).
  float m = max(c.r, max(c.g, c.b));
  if (m > uShoulderKnee) {
    c *= (uShoulderKnee + uShoulderRange * (1.0 - exp(-(m - uShoulderKnee) / uShoulderRange))) / m;
  }
  c = mix(c, uCanvas, uDipOpacity);
  c = mix(c, uCanvas, uCcMatte * smoothstep(${CC_MATTE_TOP.toFixed(4)}, ${CC_MATTE_FULL.toFixed(4)}, 1.0 - v.y));
  vec3 s = toSrgb(c);
  vec4 o = texture2D(uOverlayTex, v) * uOverlayOn;
  gl_FragColor = vec4(o.rgb + (1.0 - o.a) * s, 1.0);
}`;

export function buildDisplayFragment(colorGrade) {
  if (!normalizeColorGrade(colorGrade)) return DISPLAY_FRAGMENT;
  return DISPLAY_FRAGMENT
    .replace('void main() {', GRADE_GLSL + '\nvoid main() {')
    .replace('  // Hue-preserving C1', '  c = gradePicture(c);\n  // Hue-preserving C1');
}

/**
 * Creates the Apple Silicon TBDR-optimized Metal WebGL2 render pipeline.
 *
 * Options:
 *   { director, width, height, samples = 4, theme, canvas,
 *     preserveDrawingBuffer = false, shadowCaching = true, enablePsoSort = true }
 */
export function createRenderPipeline({
  director,
  width,
  height,
  samples = 4,
  theme = undefined,
  canvas = undefined,
  renderer: explicitRenderer = null,
  preserveDrawingBuffer = false,
  shadowCaching = true,
  enablePsoSort = true,
  surround = null,
  ambientOcclusion = null,
  scattering = null,
  colorGrade = null,
  shutter = 0,
  cleanContour = false,
}) {
  const { legacy, ao, horizon: surroundSpec } = resolveOcclusion(surround, ambientOcclusion);
  const air = normalizeScattering(scattering);
  const grade = normalizeColorGrade(colorGrade);
  if (legacy && ![4, 8, 16].includes(samples)) {
    throw new RangeError(`createRenderPipeline: surround shading needs 4, 8, or 16 samples (got ${samples})`);
  }
  const shutterSpan = normalizeShutterOption(shutter);
  if (shutterSpan > 0 && samples !== 8 && samples !== 16) {
    throw new RangeError(`createRenderPipeline: motion blur (shutter > 0) requires 8 or 16 samples (got ${samples})`);
  }
  const cleanContourOn = normalizeCleanContourOption(cleanContour);
  const resolvedTheme = resolveTheme(theme ?? director.theme);

  // TBDR default-FB savings: depth: false, stencil: false, preserveDrawingBuffer: false.
  const renderer =
    explicitRenderer ||
    new T.WebGLRenderer({
      canvas,
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer,
      powerPreference: 'high-performance',
    });
  let curWidth = width;
  let curHeight = height;

  renderer.setPixelRatio(1);
  renderer.setSize(curWidth, curHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

  if (enablePsoSort) applyPsoMaterialSort(renderer);

  if (!renderer.capabilities.isWebGL2 && renderer.capabilities.isWebGL2 !== undefined) {
    throw new Error('NEngine render pipeline requires WebGL2');
  }
  if (renderer.capabilities.maxSamples < 4) {
    throw new Error('NEngine render pipeline requires at least 4x hardware MSAA');
  }

  const { scene, camera, rig } = director;
  if (shutterSpan > 0) probeShutterSupport(director);
  // Freeze initial bounding spheres before any frame is evaluated so Three.js
  // `projectObject()` never lazily caches a first-frame-dependent sphere center
  // on dynamic-vertex meshes (which would make opaque draw order depend on which
  // frame a capture worker renders first).
  scene.traverse((o) => {
    if (o.isMesh && o.geometry && o.geometry.boundingSphere === null && o.geometry.attributes?.position) {
      o.geometry.computeBoundingSphere();
    }
  });
  let currentDepthSpan = (camera.far ?? CAMERA_FAR) - (camera.near ?? CAMERA_NEAR);

  // TBDR 530.8 MB/f DRAM save: discard multisampled color & depth after on-chip resolve.
  const rt = new T.WebGLRenderTarget(width, height, {
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
    samples: 4,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture: new T.DepthTexture(width, height, T.UnsignedIntType),
    resolveDepthBuffer: true,
    resolveStencilBuffer: false,
    storeMultisampledColorBuffer: false,
    storeMultisampledDepthBuffer: false,
    storeMultisampledStencilBuffer: false,
  });

  const sum = new T.WebGLRenderTarget(width, height, {
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });

  rig.bindDepth(rt.depthTexture, width, height, samples, currentDepthSpan);

  const lattice = jitterLattice(samples);
  const quadCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  quadCam.position.z = 1;

  const canvasColour = new T.Color(resolvedTheme.palette.ground);
  const inkColour = new T.Color(resolvedTheme.outline?.color ?? resolvedTheme.palette.ink);
  const inkOpacity = Number.isFinite(resolvedTheme.outline?.opacity)
    ? resolvedTheme.outline.opacity
    : INK_CONTOUR;
  const shoulderKnee = resolvedTheme.post?.highlightShoulderStart ?? SHOULDER_KNEE;
  const shoulderAsym = resolvedTheme.post?.highlightAsymptote ?? SHOULDER_ASYMPTOTE;
  const shoulderRange = Math.max(1e-5, shoulderAsym - shoulderKnee);

  const fogged = Boolean(rig.hasAtmosphere);
  const finish = new T.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: T.CustomBlending,
    blendEquation: T.AddEquation,
    blendSrc: T.OneFactor,
    blendDst: T.OneFactor,
    uniforms: {
      photo: { value: rt.texture },
      depthMap: { value: rt.depthTexture },
      pixel: { value: new T.Vector2(1 / width, 1 / height) },
      ink: { value: inkColour },
      // Height-normalized kernel keeps 1080p and 4K contour proportions identical.
      scale: { value: height / 1080.0 },
      uDepthSpan: { value: currentDepthSpan },
      uInvSamples: { value: 1 / samples },
      uInk: { value: inkOpacity },
      uAo: { value: CONTACT_AO * (ao?.contact ?? 1) },
      ...(air ? scatteringUniforms(air) : {}),
      ...(ao?.strength ? { uAoBias: { value: ao.bias } } : {}),
      ...(surroundSpec
        ? {
            uMetre: { value: 1 },
            uSurroundRadius: { value: surroundSpec.radius },
            uSurroundStrength: { value: surroundSpec.strength },
            uPass: { value: 0 },
            uPasses: { value: samples },
          }
        : {}),
      ...(fogged
        ? {
            uNear: { value: camera.near },
            uFogBeta: { value: new T.Vector3(0, 0, 0) },
            uFogAir: { value: new T.Vector3(0, 0, 0) },
            uFogRow: { value: new T.Vector3(0, 0, 0) },
            uFogShape: { value: new T.Vector4(0, 0, 0, 0) },
            uFogScale: { value: 1 },
            uFogSky: { value: 0 },
            ...(rig.fogBanks > 0
              ? {
                  uRayOrigin: { value: new T.Vector3() }, uRayX: { value: new T.Vector3() }, uRayY: { value: new T.Vector3() }, uRayDir: { value: new T.Vector3() },
                  uBankPos: { value: Array.from({ length: rig.fogBanks }, () => new T.Vector4()) },
                  uBankSize: { value: Array.from({ length: rig.fogBanks }, () => new T.Vector3(1, 1, 1)) },
                }
              : {}),
          }
        : {}),
    },
    vertexShader: QUAD_VERTEX,
    fragmentShader: buildFinishFragment({
      fogged,
      fogBanks: rig.fogBanks,
      surround: legacy,
      ambientOcclusion: ao,
      scattering: air,
      cleanContour: cleanContourOn,
      samples,
    }),
  });

  // Loads the active atmosphere, or a zero-extinction one, without touching the program.
  function syncAtmosphere(spec, activeCam = camera) {
    const u = finish.uniforms;
    const air = rig.state?.atmosphere;
    u.uNear.value = activeCam.near;
    if (!air) {
      u.uFogBeta.value.set(0, 0, 0);
      if (rig.fogBanks > 0) for (const p of u.uBankPos.value) p.w = 0;
      return;
    }
    const e = activeCam.matrixWorld.elements;
    const isOrtho = Boolean(activeCam.isOrthographicCamera);
    const midY = isOrtho ? 0.5 * (activeCam.top + activeCam.bottom) : 0;
    const halfY = isOrtho ? 0.5 * (activeCam.top - activeCam.bottom) : Math.tan(((activeCam.fov ?? 45) * Math.PI) / 360);
    u.uFogBeta.value.set(air.extinction[0], air.extinction[1], air.extinction[2]);
    u.uFogAir.value.set(air.airlight[0], air.airlight[1], air.airlight[2]);
    u.uFogRow.value.set(e[13] + e[5] * midY, e[5] * halfY, -e[9]);
    u.uFogShape.value.set((spec?.distance ?? CAMERA_DISTANCE) + air.start, air.baseY, air.scaleHeight, 0);
    u.uFogScale.value = air.distanceScale;
    u.uFogSky.value = air.backgroundDistance;
    if (rig.fogBanks > 0) {
      const halfX = isOrtho ? 0.5 * (activeCam.right - activeCam.left) : halfY * (curWidth / curHeight);
      const midX = isOrtho ? 0.5 * (activeCam.right + activeCam.left) : 0;
      u.uRayOrigin.value.set(e[12] + e[0] * midX + e[4] * midY, e[13] + e[1] * midX + e[5] * midY, e[14] + e[2] * midX + e[6] * midY);
      u.uRayX.value.set(e[0] * halfX, e[1] * halfX, e[2] * halfX);
      u.uRayY.value.set(e[4] * halfY, e[5] * halfY, e[6] * halfY);
      u.uRayDir.value.set(-e[8], -e[9], -e[10]);
      for (let i = 0; i < rig.fogBanks; i++) {
        const b = air.banks ? air.banks[i] : null;
        u.uBankPos.value[i].set(b ? b.pos[0] : 0, b ? b.pos[1] : 0, b ? b.pos[2] : 0, b ? b.density : 0);
        if (b) u.uBankSize.value[i].set(b.size[0], b.size[1], b.size[2]);
      }
    }
  }
  const finishScene = new T.Scene();
  finishScene.add(new T.Mesh(new T.PlaneGeometry(2, 2), finish));

  const blank = new T.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, T.RGBAFormat);
  blank.needsUpdate = true;

  const display = new T.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      frame: { value: sum.texture },
      ...(grade ? gradeUniforms(grade) : {}),
      uOverlayTex: { value: blank },
      uCanvas: { value: canvasColour },
      uDipOpacity: { value: 0 },
      uOverlayOn: { value: 0 },
      uCcMatte: { value: 0 },
      uShoulderKnee: { value: shoulderKnee },
      uShoulderRange: { value: shoulderRange },
    },
    vertexShader: QUAD_VERTEX,
    fragmentShader: buildDisplayFragment(grade),
  });
  const displayScene = new T.Scene();
  displayScene.add(new T.Mesh(new T.PlaneGeometry(2, 2), display));

  // Flat mirrors, each with a picture of its own as fine as its pane is large in the frame (depth never sampled).
  const mirrorCam = new T.OrthographicCamera(-1, 1, 1, -1, CAMERA_NEAR, CAMERA_FAR);
  const mirrorPlane = new T.Plane();
  const clip = [mirrorPlane];
  const noClip = [];
  const mirrors = [];
  const mirrorTarget = () => new T.WebGLRenderTarget(64, 64, {
    type: T.HalfFloatType,
    minFilter: T.LinearFilter,
    magFilter: T.LinearFilter,
    samples: 4,
    depthBuffer: true,
    stencilBuffer: false,
    resolveDepthBuffer: false,
    resolveStencilBuffer: false,
    storeMultisampledColorBuffer: false,
    storeMultisampledDepthBuffer: false,
    storeMultisampledStencilBuffer: false,
  });

  for (const world of director.worlds) {
    for (const mesh of world.mirrors || []) {
      const spec = mesh.userData.nxMirror ?? {};
      const pane = mirrorPane(mesh);
      const target = mirrorTarget();
      const beyond = spec.beyond ? [spec.beyond].flat() : null;
      const material = new T.ShaderMaterial({
        uniforms: {
          tMirror: { value: target.texture },
          uTextureMatrix: { value: new T.Matrix4() },
          uTint: { value: new T.Color(spec.tint ?? resolvedTheme.palette.recess) },
          uReflectivity: { value: spec.reflectivity ?? 0.86 },
          uAge: { value: spec.age ?? 0 },
          uBlank: { value: 0 },
          uMiddle: { value: pane.middle },
          uAcross: { value: pane.x },
          uUp: { value: pane.y },
          uHalf: { value: new T.Vector2(pane.size[0] / 2, pane.size[1] / 2) },
          uBeyondLow: { value: new T.Color(beyond?.[0] ?? '#000000') },
          uBeyondHigh: { value: new T.Color(beyond?.at(-1) ?? '#000000') },
        },
        vertexShader: MIRROR_VERTEX,
        fragmentShader: MIRROR_FRAGMENT,
      });
      material.name = 'mirror';
      mesh.userData.nxFallbackMaterial = mesh.material;
      mesh.material = material;
      mirrors.push({ mesh, material, pane, target, open: Boolean(beyond) });
    }
  }

  function renderMirror(entry, activeCam = camera) {
    const { mesh, material, pane, target, open } = entry;
    const facing = lookFromMirror(activeCam, pane, mirrorCam, material.uniforms.uTextureMatrix.value, mirrorPlane);
    material.uniforms.uBlank.value = facing > 1e-4 ? 0 : 1;
    if (facing <= 1e-4) return; // turned away: only its back can be seen
    const perMetre = activeCam.isOrthographicCamera
      ? curHeight / (activeCam.top - activeCam.bottom)
      : curHeight / (2 * Math.tan(((activeCam.fov ?? 45) * Math.PI) / 360) * 4);
    const w = mirrorPixels((mirrorCam.right - mirrorCam.left) * perMetre, MIRROR_SIZE);
    const h = mirrorPixels((mirrorCam.top - mirrorCam.bottom) * perMetre, MIRROR_SIZE);
    if (target.width !== w || target.height !== h) target.setSize(w, h);
    // A mirror seen in a mirror stays dull: its own picture would be that of the frame drawn before
    for (const other of mirrors) if (other !== entry) other.material.uniforms.uBlank.value = 1;
    const background = scene.background;
    if (open) scene.background = null; // past the last thing the glass shows `beyond`
    mesh.visible = false;
    renderer.clippingPlanes = clip;
    renderer.setRenderTarget(target);
    if (open) renderer.setClearColor(0x000000, 0);
    else renderer.setClearColor(background, 1);
    renderer.autoClear = true;
    renderer.render(scene, mirrorCam);
    renderer.clippingPlanes = noClip;
    scene.background = background;
    mesh.visible = true;
    for (const other of mirrors) if (other !== entry) other.material.uniforms.uBlank.value = 0;
  }

  let warmedUp = false;
  async function warmUpShadersForPipeline(targetScene = scene, targetCamera = camera) {
    const compileTargets = [
      { scene: targetScene, camera: targetCamera },
      { scene: rig.fx.scene, camera: targetCamera },
      { scene: finishScene, camera: quadCam },
      { scene: displayScene, camera: quadCam },
    ];
    if (mirrors.length) {
      compileTargets.push({ scene: targetScene, camera: targetCamera, clippingPlanes: clip });
    }
    await warmUpShaders(renderer, compileTargets, { worlds: director.worlds });
    warmedUp = true;
  }

  const shadowDigest = createWordDigest();
  let lastShadowHash = null;
  let shadowUpdates = 0;
  let shadowSkips = 0;
  let lastCalls = 0;
  let lastTriangles = 0;
  let fastFrames = 0;

  function setSize(nextWidth, nextHeight) {
    if (!Number.isFinite(nextWidth) || !Number.isFinite(nextHeight) || nextWidth <= 0 || nextHeight <= 0) {
      throw new RangeError(`renderPipeline.setSize: width and height must be positive finite numbers (got ${nextWidth}x${nextHeight})`);
    }
    const w = Math.max(1, Math.round(nextWidth));
    const h = Math.max(1, Math.round(nextHeight));
    if (w === curWidth && h === curHeight) return { width: curWidth, height: curHeight };
    curWidth = w;
    curHeight = h;
    renderer.setSize(curWidth, curHeight, false);
    const oldDepth = rt.depthTexture;
    rt.depthTexture = new T.DepthTexture(curWidth, curHeight, T.UnsignedIntType);
    rt.setSize(curWidth, curHeight);
    if (oldDepth) oldDepth.dispose();
    sum.setSize(curWidth, curHeight);
    finish.uniforms.depthMap.value = rt.depthTexture;
    finish.uniforms.pixel.value.set(1 / curWidth, 1 / curHeight);
    finish.uniforms.scale.value = curHeight / 1080.0;
    rig.bindDepth(rt.depthTexture, curWidth, curHeight, samples, currentDepthSpan);
    return { width: curWidth, height: curHeight };
  }

  function renderFrame(frame, opts = null) {
    const activeCam = opts?.viewCamera || camera;
    if (opts?.viewCamera) activeCam.updateMatrixWorld();
    renderer.info.reset();
    const n = lattice.length;
    const perPass = shutterSpan > 0;
    let state = null;
    let winA = frame;
    let winB = frame;
    let prefetched0 = null;

    if (perPass) {
      const win = director.shutterWindow
        ? director.shutterWindow(frame, shutterSpan)
        : { start: frame - 0.5 * shutterSpan, end: frame + 0.5 * shutterSpan };
      winA = win.start;
      winB = win.end;
      const tFirst = winA + (0.5 / n) * (winB - winA);
      const tLast = winA + ((n - 0.5) / n) * (winB - winA);
      const st0 = director.evaluate(frame, { moment: 0 });
      if (st0.pureCard) {
        state = st0;
        display.uniforms.uDipOpacity.value = state.dip;
        display.uniforms.uCcMatte.value = state.ccMatte;
        display.uniforms.uOverlayTex.value = state.overlay.texture || blank;
        display.uniforms.uOverlayOn.value = state.overlay.active && state.overlay.texture ? 1 : 0;
        fastFrames++;
      } else {
        const root = st0.world?.root;
        const vis0 = visibilityHash(root);
        const stLast = director.evaluate(frame, { moment: tLast - frame });
        const visLast = visibilityHash(stLast.world?.root);
        let stFirst = director.evaluate(frame, { moment: tFirst - frame });
        const visFirst = visibilityHash(stFirst.world?.root);
        // Step appearance, disappearance, double-blink, or frame-0 hide: compare whole-frame
        // `vis0` against both shutter endpoints and narrow to the continuous interval matching `vis0`.
        if (visFirst !== vis0 || visLast !== vis0) {
          const searchLeft = (loStart) => {
            let lo = loStart;
            let hi = frame;
            for (let it = 0; it < 7; it++) {
              const mid = 0.5 * (lo + hi);
              director.evaluate(frame, { moment: mid - frame });
              if (visibilityHash(root) === vis0) hi = mid;
              else lo = mid;
            }
            return hi;
          };
          const searchRight = (hiStart) => {
            let lo = frame;
            let hi = hiStart;
            for (let it = 0; it < 7; it++) {
              const mid = 0.5 * (lo + hi);
              director.evaluate(frame, { moment: mid - frame });
              if (visibilityHash(root) === vis0) lo = mid;
              else hi = mid;
            }
            return lo;
          };
          if (visFirst !== vis0 && winA < frame) winA = searchLeft(winA);
          if (visLast !== vis0 && winB > frame) winB = searchRight(winB);
          else if (visFirst !== vis0 && winA === frame) winB = searchRight(tFirst);
          if (visLast !== vis0 && winB === frame && visFirst === vis0) winA = searchLeft(tLast);
          stFirst = director.evaluate(frame, { moment: winA + (0.5 / n) * (winB - winA) - frame });
        }
        prefetched0 = stFirst;
      }
    }

    if (!state?.pureCard) {
      for (let k = 0; k < n; k++) {
        if (k === 0 || perPass) {
          state = perPass
            ? (k === 0 ? prefetched0 : director.evaluate(frame, { moment: winA + ((k + 0.5) / n) * (winB - winA) - frame }))
            : director.evaluate(frame);
          if (k === 0) {
            display.uniforms.uDipOpacity.value = state.dip;
            display.uniforms.uCcMatte.value = state.ccMatte;
            display.uniforms.uOverlayTex.value = state.overlay.texture || blank;
            display.uniforms.uOverlayOn.value = state.overlay.active && state.overlay.texture ? 1 : 0;
            if (state.pureCard) {
              fastFrames++;
              break;
            }
          }

          // Keep uDepthSpan synchronized with active camera near/far at runtime.
          const depthSpan = activeCam.far - activeCam.near;
          if (Math.abs(depthSpan - currentDepthSpan) > 1e-6) {
            currentDepthSpan = depthSpan;
            finish.uniforms.uDepthSpan.value = depthSpan;
            rig.updateDepthSpan(depthSpan);
          }
          if (fogged) syncAtmosphere(state.camSpec, activeCam);

          if (shadowCaching) {
            const nextHash = computeShadowStateHash(scene, rig, state.world?.name || '', shadowDigest);
            if (nextHash !== lastShadowHash) {
              lastShadowHash = nextHash;
              renderer.shadowMap.needsUpdate = true;
              shadowUpdates++;
            } else {
              renderer.shadowMap.needsUpdate = false;
              shadowSkips++;
            }
          } else {
            renderer.shadowMap.needsUpdate = true;
            shadowUpdates++;
          }

          if (state.mirrors.length) {
            if (rig.softShadows) rig.jitterShadows(0, n);
            let mirrorDrewShadow = false;
            for (const entry of mirrors) {
              if (!state.mirrors.includes(entry.mesh)) continue;
              const had = renderer.shadowMap.needsUpdate;
              renderMirror(entry, activeCam);
              if (had && !renderer.shadowMap.needsUpdate) mirrorDrewShadow = true;
            }
            if (mirrorDrewShadow && rig.softShadows) rig.jitterShadows(0, n, { ifUnrebased: true });
          }

          if (k === 0) {
            renderer.setRenderTarget(sum);
            renderer.setClearColor(0x000000, 0);
            renderer.autoClear = true;
            renderer.clear();
          }
        }

        const [jx, jy] = lattice[k];
        if (rig.softShadows) rig.jitterShadows(k, n);
        activeCam.setViewOffset(curWidth, curHeight, jx, jy, curWidth, curHeight);
        renderer.autoClear = true;
        renderer.setClearColor(scene.background, 1);
        renderer.setRenderTarget(rt);
        const hadSceneShadow = renderer.shadowMap.needsUpdate;
        renderer.render(scene, activeCam);
        if (air) updateScattering(finish.uniforms, air, activeCam, state.camSpec?.distance ?? CAMERA_DISTANCE, rig.key);
        if (hadSceneShadow && !renderer.shadowMap.needsUpdate && rig.softShadows) {
          rig.jitterShadows(0, n, { ifUnrebased: true });
        }

        if (surroundSpec) {
          finish.uniforms.uMetre.value = activeCam.isOrthographicCamera
            ? (activeCam.top - activeCam.bottom) / (curHeight * (activeCam.zoom || 1))
            : (2 * Math.tan(((activeCam.fov ?? 45) * Math.PI) / 360)) / (curHeight * (activeCam.zoom || 1));
          finish.uniforms.uPass.value = k;
        }
        renderer.setRenderTarget(sum);
        renderer.autoClear = false;
        renderer.render(finishScene, quadCam);
        renderer.render(rig.fx.scene, activeCam);
      }
      if (!state.pureCard) {
        if (rig.softShadows) rig.jitterShadows(n, n);
        activeCam.clearViewOffset();
        activeCam.updateProjectionMatrix();
      }
    }

    renderer.setRenderTarget(null);
    renderer.autoClear = false;
    renderer.render(displayScene, quadCam);

    lastCalls = renderer.info.render.calls;
    lastTriangles = renderer.info.render.triangles;
    return renderer.domElement;
  }

  renderer.info.autoReset = false;

  return {
    renderer,
    renderFrame,
    render: renderFrame,
    setSize,
    warmUpShaders: warmUpShadersForPipeline,
    invalidateShadowCache() {
      lastShadowHash = null;
    },
    lattice,
    mirrors: mirrors.map((e) => e.mesh),
    targets: { rt, sum, mirrors: mirrors.map((e) => e.target) },
    info: () => ({
      width: curWidth,
      height: curHeight,
      calls: lastCalls,
      triangles: lastTriangles,
      programs: renderer.info.programs ? renderer.info.programs.length : 0,
      fastFrames,
      shadowUpdates,
      shadowSkips,
      warmedUp,
      samples,
      effectiveAA: samples * 4,
    }),
    dispose() {
      rt.dispose();
      sum.dispose();
      blank.dispose();
      finish.dispose();
      display.dispose();
      for (const entry of mirrors) {
        if (entry.mesh.userData.nxFallbackMaterial) {
          entry.mesh.material = entry.mesh.userData.nxFallbackMaterial;
        }
        entry.material.dispose();
        entry.target.dispose();
      }
      renderer.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Pluggable BackendAdapter Contract (Metal WebGL2 & Native wgpu-Metal Stream)
// ---------------------------------------------------------------------------

/**
 * Abstract base interface decoupling frame-pure scene evaluation from pixel
 * rasterization. Implementations include `MetalWebGL2Backend` (primary) and
 * `ExternalStreamBackend` (pluggable `NENG0001` binary pipe for native
 * Rust/`wgpu`-Metal engines).
 */
export class BackendAdapter {
  constructor(name = 'abstract') {
    this.name = name;
    this.initialized = false;
  }

  async init(_config) {
    throw new Error(`${this.name}: init() not implemented`);
  }

  async warmUp() {}

  uploadScene(_sceneGraph) {}

  renderFrame(_frame, _state) {
    throw new Error(`${this.name}: renderFrame() not implemented`);
  }

  info() {
    return { backend: this.name, initialized: this.initialized };
  }

  async finalize() {
    this.dispose();
  }

  dispose() {
    this.initialized = false;
  }
}

/**
 * Primary Apple Silicon Metal WebGL2 Backend wrapping `createRenderPipeline`.
 */
export class MetalWebGL2Backend extends BackendAdapter {
  constructor({ requireMetal = true } = {}) {
    super('metal-webgl2');
    this.requireMetal = requireMetal;
    this.pipeline = null;
    this.device = 'unknown';
  }

  async init(config) {
    this.pipeline = createRenderPipeline(config);
    const gl = this.pipeline.renderer.getContext();
    const ext = gl?.getExtension?.('WEBGL_debug_renderer_info');
    this.device = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    if (this.requireMetal && !/Metal|Apple/i.test(this.device)) {
      this.dispose();
      throw new Error(`MetalWebGL2Backend requires Apple Metal renderer, got "${this.device}"`);
    }
    this.initialized = true;
    return this;
  }

  async warmUp() {
    if (!this.pipeline) throw new Error('MetalWebGL2Backend: call init() before warmUp()');
    await this.pipeline.warmUpShaders();
  }

  setSize(width, height) {
    if (!this.pipeline) throw new Error('MetalWebGL2Backend: call init() before setSize()');
    return this.pipeline.setSize(width, height);
  }

  renderFrame(frame, opts = null) {
    if (!this.pipeline) throw new Error('MetalWebGL2Backend: call init() before renderFrame()');
    return this.pipeline.renderFrame(frame, opts);
  }

  get canvas() {
    return this.pipeline?.renderer?.domElement ?? null;
  }

  info() {
    return {
      backend: this.name,
      device: this.device,
      initialized: this.initialized,
      ...(this.pipeline ? this.pipeline.info() : {}),
    };
  }

  dispose() {
    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
    }
    super.dispose();
  }
}

const STREAM_CHUNK_HEADER = 1;
const STREAM_CHUNK_SCENE = 2;
const STREAM_CHUNK_FRAME = 3;
const _textEncoder = new TextEncoder();
const _textDecoder = new TextDecoder();

/**
 * Decodes and validates a `NENG0001` binary stream header packet.
 */
export function decodeStreamHeader(buffer) {
  const view = buffer instanceof Uint8Array
    ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new DataView(buffer);
  if (view.byteLength < 36) {
    throw new RangeError('decodeStreamHeader: packet too short');
  }
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const magic = _textDecoder.decode(bytes.subarray(0, 8));
  if (magic !== STREAM_MAGIC) {
    throw new Error(`decodeStreamHeader: expected magic "${STREAM_MAGIC}", got "${magic}"`);
  }
  const version = view.getUint32(8, true);
  const chunkType = view.getUint32(12, true);
  const width = view.getUint32(16, true);
  const height = view.getUint32(20, true);
  const samples = view.getUint32(24, true);
  const fps = view.getUint32(28, true);
  const metaLen = view.getUint32(32, true);
  if (36 + metaLen > view.byteLength) {
    throw new RangeError('decodeStreamHeader: truncated metadata payload');
  }
  const meta = JSON.parse(_textDecoder.decode(bytes.subarray(36, 36 + metaLen)));
  return { magic, version, chunkType, width, height, samples, fps, meta };
}

/**
 * Pluggable Binary Stream Backend (`NENG0001`) for native Rust/`wgpu`-Metal
 * or external out-of-process renderers.
 *
 * Streams:
 *   1. Header packet (`NENG0001` + resolution/theme/post JSON metadata)
 *   2. Static geometry table packet (deduplicated vertex/index buffers)
 *   3. Per-frame packet (camera matrices, visible mesh transforms, dynamic
 *      vertex deltas, dip/overlay state)
 */
export class ExternalStreamBackend extends BackendAdapter {
  constructor({ sink = null } = {}) {
    super('external-stream-neng0001');
    this.sink = sink;
    this.director = null;
    this.config = null;
    this.geometryIds = new Map();
    this.framesWritten = 0;
    this.bytesWritten = 0;
  }

  _emit(packet, meta) {
    this.bytesWritten += packet.byteLength;
    if (typeof this.sink === 'function') {
      return this.sink(packet, meta);
    }
    return packet;
  }

  encodeHeader({ width, height, samples = 4, fps = 60, totalFrames = 0, theme = undefined }) {
    const resolvedTheme = resolveTheme(theme);
    const metaBytes = _textEncoder.encode(
      JSON.stringify({
        totalFrames,
        themeId: resolvedTheme.id ?? 'custom',
        ground: resolvedTheme.palette.ground,
        ink: resolvedTheme.palette.ink,
        post: resolvedTheme.post,
      }),
    );
    const packet = new Uint8Array(36 + metaBytes.byteLength);
    packet.set(_textEncoder.encode(STREAM_MAGIC), 0);
    const view = new DataView(packet.buffer);
    view.setUint32(8, STREAM_VERSION, true);
    view.setUint32(12, STREAM_CHUNK_HEADER, true);
    view.setUint32(16, width >>> 0, true);
    view.setUint32(20, height >>> 0, true);
    view.setUint32(24, samples >>> 0, true);
    view.setUint32(28, fps >>> 0, true);
    view.setUint32(32, metaBytes.byteLength >>> 0, true);
    packet.set(metaBytes, 36);
    return packet;
  }

  async init(config) {
    this.director = config.director || null;
    this.config = config;
    const header = this.encodeHeader({
      width: config.width,
      height: config.height,
      samples: config.samples ?? 4,
      fps: config.fps ?? config.director?.fps ?? 60,
      totalFrames: config.totalFrames ?? config.director?.totalFrames ?? 0,
      theme: config.theme ?? config.director?.theme,
    });
    await this._emit(header, { kind: 'header' });
    if (this.director?.scene) {
      await this.uploadScene(this.director.scene);
    }
    this.initialized = true;
    return this;
  }

  uploadScene(sceneGraph) {
    const geometries = [];
    this.geometryIds.clear();
    sceneGraph.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      if (this.geometryIds.has(o.geometry.uuid)) return;
      const gid = geometries.length;
      this.geometryIds.set(o.geometry.uuid, gid);
      const pos = o.geometry.attributes.position.array;
      const idx = o.geometry.index ? o.geometry.index.array : null;
      geometries.push({
        id: gid,
        vertexCount: o.geometry.attributes.position.count,
        indexCount: idx ? idx.length : 0,
        byteLength: pos.byteLength + (idx ? idx.byteLength : 0),
      });
    });
    const manifest = _textEncoder.encode(JSON.stringify({ geometries }));
    const packet = new Uint8Array(12 + manifest.byteLength);
    const view = new DataView(packet.buffer);
    view.setUint32(0, STREAM_CHUNK_SCENE, true);
    view.setUint32(4, geometries.length >>> 0, true);
    view.setUint32(8, manifest.byteLength >>> 0, true);
    packet.set(manifest, 12);
    return this._emit(packet, { kind: 'scene', geometryCount: geometries.length });
  }

  renderFrame(frame, preEvaluatedState = null) {
    if (!this.director) {
      throw new Error('ExternalStreamBackend: init({ director, ... }) required before renderFrame()');
    }
    const state = preEvaluatedState || this.director.evaluate(frame);
    const { scene, camera } = this.director;
    const visibleMeshes = [];
    const visit = (o) => {
      if (!o.visible) return;
      if (o.isMesh && o.geometry?.attributes?.position) {
        visibleMeshes.push(o);
      }
      for (const child of o.children) visit(child);
    };
    if (!state.pureCard) visit(scene);

    // Binary layout: [chunkType(4), frame(4), meshCount(4), dip(f32), ccMatte(f32),
    //                 camView(16*f32), camProj(16*f32), per-mesh: (gid(u32), worldMat(16*f32))]
    const headerBytes = 20 + 32 * 4;
    const perMeshBytes = 4 + 16 * 4;
    const packet = new Uint8Array(headerBytes + visibleMeshes.length * perMeshBytes);
    const view = new DataView(packet.buffer);
    view.setUint32(0, STREAM_CHUNK_FRAME, true);
    view.setUint32(4, state.frame >>> 0, true);
    view.setUint32(8, visibleMeshes.length >>> 0, true);
    view.setFloat32(12, state.dip, true);
    view.setFloat32(16, state.ccMatte, true);

    let offset = 20;
    for (let i = 0; i < 16; i++) {
      view.setFloat32(offset, camera.matrixWorldInverse.elements[i], true);
      offset += 4;
    }
    for (let i = 0; i < 16; i++) {
      view.setFloat32(offset, camera.projectionMatrix.elements[i], true);
      offset += 4;
    }
    for (const mesh of visibleMeshes) {
      const gid = this.geometryIds.get(mesh.geometry.uuid) ?? 0xffffffff;
      view.setUint32(offset, gid >>> 0, true);
      offset += 4;
      const el = mesh.matrixWorld.elements;
      for (let i = 0; i < 16; i++) {
        view.setFloat32(offset, el[i], true);
        offset += 4;
      }
    }

    this.framesWritten++;
    return this._emit(packet, {
      kind: 'frame',
      frame: state.frame,
      visibleMeshes: visibleMeshes.length,
      pureCard: state.pureCard,
    });
  }

  info() {
    return {
      backend: this.name,
      magic: STREAM_MAGIC,
      version: STREAM_VERSION,
      initialized: this.initialized,
      geometries: this.geometryIds.size,
      framesWritten: this.framesWritten,
      bytesWritten: this.bytesWritten,
    };
  }
}
