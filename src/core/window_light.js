/**
 * NEngine Window Light: Mullioned Shafts & Soft Skylight (Opt-In)
 *
 * A window admits two lights. The sun or moon arrives as parallel rays and draws the panes
 * as a shaft through the air; the sky arrives as a broad panel. `createWindowLight` turns a
 * window opening and a daylight state into rig channels for both.
 *
 * The shaft is the sunlit volume itself: the opening extruded along the light direction and
 * integrated along each view ray, so mullions leave dark planes in it and its brightness
 * falls with distance. It is analytic and frame-pure, with no noise. Furniture does not
 * carve the shaft; scene depth only ends it.
 */

import * as T from './three.js';
import { linearLuminance, peakNormalize } from './light_color.js';
import { extinctionFromVisibility, phaseHG } from './atmosphere.js';

export const SHAFT_SLOTS_MAX = 2;
const SHAFT_STEPS = 40;

const SHAFT_VERTEX = `
uniform vec3 uOrigin, uRight, uUp, uDir;
uniform vec2 uSize;
uniform float uLength;
varying vec3 vWorld;
void main() {
  vWorld = uOrigin + uRight * position.x * uSize.x + uUp * position.y * uSize.y + uDir * position.z * uLength;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;

// Back faces cover every pixel of the volume once; the slab test finds the entry point.
const SHAFT_FRAGMENT = `
varying vec3 vWorld;
uniform vec3 uOrigin, uRight, uUp, uDir, uColor;
uniform vec2 uSize, uPanes, uBar;
uniform float uLength, uAlpha, uReach, uSoft, uInvSamples, uDepthSpan;
uniform sampler2D depthMap;
uniform vec2 size;
// Light through one row of panes at u in [0, 1]; bars soften as the penumbra opens.
float panes(float u, float count, float bar, float soft) {
  float edge = smoothstep(0.0, soft, u) * smoothstep(0.0, soft, 1.0 - u);
  float line = 1.0;
  for (int i = 1; i < 6; i++) {
    if (float(i) >= count) break;
    float d = abs(u - float(i) / count);
    line *= 1.0 - (bar / max(bar, soft)) * (1.0 - smoothstep(0.5 * bar, 0.5 * bar + soft, d));
  }
  return edge * line;
}
void main() {
  float sceneZ = texture2D(depthMap, gl_FragCoord.xy / size).x;
  if (sceneZ >= 1.0) discard;
  vec3 ray = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  // World to shaft coordinates; the three axes are oblique, so solve with cross products.
  vec3 ax = uRight * uSize.x, ay = uUp * uSize.y, az = uDir * uLength;
  float det = dot(ax, cross(ay, az));
  vec3 q = vWorld - uOrigin;
  vec3 p = vec3(dot(q, cross(ay, az)), dot(q, cross(az, ax)), dot(q, cross(ax, ay))) / det;
  vec3 r = vec3(dot(ray, cross(ay, az)), dot(ray, cross(az, ax)), dot(ray, cross(ax, ay))) / det;
  r += vec3(lessThan(abs(r), vec3(1e-6))) * 1e-6;
  vec3 lo = (vec3(-0.5, -0.5, 0.0) - p) / r;
  vec3 hi = (vec3(0.5, 0.5, 1.0) - p) / r;
  vec3 near3 = min(lo, hi);
  float t0 = max(max(near3.x, near3.y), near3.z);
  float t1 = min(0.0, (sceneZ - gl_FragCoord.z) * uDepthSpan);
  if (t1 <= t0) discard;
  float sum = 0.0;
  for (int i = 0; i < ${SHAFT_STEPS}; i++) {
    float t = mix(t0, t1, (float(i) + 0.5) / ${SHAFT_STEPS}.0);
    vec3 s = p + r * t;
    float d = clamp(s.z, 0.0, 1.0) * uLength;
    vec2 soft = (0.012 + uSoft * d) / uSize;
    float lit = panes(s.x + 0.5, uPanes.x, uBar.x, soft.x) * panes(s.y + 0.5, uPanes.y, uBar.y, soft.y);
    float reach = 1.0 / (1.0 + (d * d) / (uReach * uReach));
    sum += lit * reach * smoothstep(1.0, 0.7, s.z);
  }
  gl_FragColor = vec4(uColor, sum * (t1 - t0) / ${SHAFT_STEPS}.0 * uAlpha * uInvSamples);
}`;

/** Allocates shaft volumes that share the rig's FX depth uniforms. */
export function createShaftPool(count, shared) {
  if (!Number.isInteger(count) || count < 0 || count > SHAFT_SLOTS_MAX) {
    throw new RangeError(`createShaftPool: count must be an integer in [0, ${SHAFT_SLOTS_MAX}] (got ${String(count)})`);
  }
  return Array.from({ length: count }, (_, i) => {
    const geometry = new T.BoxGeometry(1, 1, 1);
    geometry.translate(0, 0, 0.5);
    const material = new T.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: false, side: T.BackSide, blending: T.AdditiveBlending,
      uniforms: {
        uOrigin: { value: new T.Vector3() }, uRight: { value: new T.Vector3(1, 0, 0) }, uUp: { value: new T.Vector3(0, 1, 0) },
        uDir: { value: new T.Vector3(0, 0, 1) }, uColor: { value: new T.Color(0, 0, 0) }, uSize: { value: new T.Vector2(1, 1) },
        uPanes: { value: new T.Vector2(1, 1) }, uBar: { value: new T.Vector2(0, 0) }, uLength: { value: 1 }, uAlpha: { value: 0 },
        uReach: { value: 1 }, uSoft: { value: 0.01 }, ...shared,
      },
      vertexShader: SHAFT_VERTEX,
      fragmentShader: SHAFT_FRAGMENT,
    });
    material.name = 'windowShaft';
    const mesh = new T.Mesh(geometry, material);
    mesh.name = `shaft.${i}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    return mesh;
  });
}

/** Loads one `state.shafts` entry into a pooled volume, or hides it. */
export function applyShaft(mesh, s) {
  const u = mesh.material.uniforms;
  mesh.visible = Boolean(s && s.alpha > 1e-6);
  u.uAlpha.value = mesh.visible ? s.alpha : 0;
  if (!mesh.visible) return;
  u.uOrigin.value.set(s.origin[0], s.origin[1], s.origin[2]);
  u.uRight.value.set(s.right[0], s.right[1], s.right[2]);
  u.uUp.value.set(s.up[0], s.up[1], s.up[2]);
  u.uDir.value.set(s.dir[0], s.dir[1], s.dir[2]);
  // The box must stay right-handed for its back faces to face away from the camera.
  const c = u.uRight.value;
  const handed = (c.y * s.up[2] - c.z * s.up[1]) * s.dir[0] + (c.z * s.up[0] - c.x * s.up[2]) * s.dir[1] + (c.x * s.up[1] - c.y * s.up[0]) * s.dir[2];
  if (handed < 0) c.negate();
  u.uColor.value.setRGB(s.color[0], s.color[1], s.color[2]);
  u.uSize.value.set(s.width, s.height);
  u.uPanes.value.set(s.cols, s.rows);
  u.uBar.value.set(s.bar / s.width, s.bar / s.height);
  u.uLength.value = s.length;
  u.uReach.value = s.reach;
  u.uSoft.value = s.softness;
}

const lerp = (a, b, w) => a + (b - a) * w;

/** Interpolates two shaft entries; a missing side fades from the other's geometry. */
export function blendShaft(a, b, w) {
  const from = a || { ...b, alpha: 0 };
  const to = b || { ...a, alpha: 0 };
  const vec = (k) => from[k].map((v, i) => lerp(v, to[k][i], w));
  const near = w < 0.5 ? from : to;
  const out = { cols: near.cols, rows: near.rows };
  for (const k of ['origin', 'right', 'up', 'dir', 'color']) out[k] = vec(k);
  for (const k of ['width', 'height', 'bar', 'length', 'alpha', 'reach', 'softness']) out[k] = lerp(from[k], to[k], w);
  return out;
}

/**
 * Opening of a room shell's left-hand window, from the shell's `userData.info`. `normal`
 * points into the room.
 */
export function windowOpening(info, { cols = 2, rows = 3, bar = 0.022 } = {}) {
  const w = info?.window;
  if (!w || !(info.width > 0)) throw new RangeError('windowOpening: expected shell info with a window');
  return {
    center: [-info.width / 2, w.sill + w.h / 2, w.z], right: [0, 0, 1], up: [0, 1, 0], normal: [1, 0, 0],
    width: w.w - 0.08, height: w.h - 0.04, reveal: info.wallT ?? 0.16, cols, rows, bar,
  };
}

/**
 * Light a window brings into a room, as `{ areas, spots, shafts }` for `composeLighting`
 * (rig created with `areaLights` and `shafts`).
 *
 *   opening     from `windowOpening`, or `{ center, right, up, normal, width, height, ... }`
 *   sky         a state from `evalDaylight`
 *   exposure    from `createExposure`
 *   tone        `(color, role) => color`, for example `lighting.tone`
 *   target      subject the soft form shadow is aimed at
 *   skyShare    share of the window's skylight carried by the area light at the glass; the rest
 *               comes from a shadow-casting spot outside, so furniture still casts a soft
 *               shadow and the sill does not burn out beside the panel
 *   transmission   light passing the glass, curtains, or a neutral filter on the panes
 *   visibility  metres of visual range in the room air; lower makes the shaft denser
 *   reach       distance in metres at which the shaft has lost half its brightness
 *   shaftGain   multiplies the shaft only; 0 removes it
 *   mullionGain   widens the glazing bars inside the shaft. Seen across a deep window, bars at
 *               true width (1) blur away; the default is a design value that keeps them legible
 */
export function createWindowLight(opening, {
  sky, exposure, tone = (c) => c, target = [0, 1, 0], skyShare = 0.4, transmission = 0.8,
  visibility = 60, reach = 2.2, shaftGain = 1, mullionGain = 4, softness = 0.02, length = null,
} = {}) {
  const fn = 'createWindowLight';
  if (!Array.isArray(opening?.center) || !(opening.width > 0) || !(opening.height > 0)) throw new RangeError(`${fn}: opening needs center, width, and height`);
  if (!Array.isArray(sky?.sunDir)) throw new RangeError(`${fn}: sky must come from evalDaylight`);
  if (!(exposure?.scale > 0)) throw new RangeError(`${fn}: exposure must come from createExposure`);
  for (const [v, k] of [[skyShare, 'skyShare'], [transmission, 'transmission']]) {
    if (!(v >= 0 && v <= 1)) throw new RangeError(`${fn}: ${k} must be in [0, 1]`);
  }
  if (!(reach > 0) || !(shaftGain >= 0) || !(softness >= 0) || !(mullionGain >= 0)) throw new RangeError(`${fn}: reach must be positive; shaftGain, mullionGain, and softness non-negative`);
  const { center, right, up, normal, width, height, reveal = 0.16, cols = 2, rows = 3, bar = 0.022 } = opening;
  const k = exposure.scale;
  const area = width * height;
  const at = (n, u = 0) => center.map((v, i) => v + normal[i] * n + up[i] * u);

  const out = { areas: [], spots: [], shafts: [] };
  // A vertical window sees half the dome: its panel carries the mean sky luminance.
  const nits = (sky.skyLux / Math.PI) * transmission;
  const skyColor = tone(peakNormalize(sky.skyColor), 'fill');
  const ySky = Math.max(1e-6, linearLuminance(skyColor));
  if (nits * k > 1e-6) {
    // Set back to the glass, the panel lights the reveal at a glancing angle, not head-on.
    const pos = at(-0.5 * reveal);
    out.areas.push({ color: skyColor, intensity: (nits * skyShare * k) / ySky, pos, target: pos.map((v, i) => v + normal[i] - 0.18 * up[i]), width, height });
    if (skyShare < 1) {
      const from = at(-1.6, 0.55);
      out.spots.push({
        color: skyColor, intensity: (nits * (1 - skyShare) * area * k) / ySky, pos: from, target: [...target],
        distance: 0, angle: Math.atan(0.62 * Math.hypot(width, height) / 1.6), penumbra: 1, decay: 2, shadowRadius: 12,
      });
    }
  }

  const sun = sky.sunLux >= sky.moonLux;
  const lux = (sun ? sky.sunLux : sky.moonLux) * transmission;
  const toward = sun ? sky.sunDir : sky.moonDir;
  const facing = -(toward[0] * normal[0] + toward[1] * normal[1] + toward[2] * normal[2]);
  if (shaftGain > 0 && facing > 0.05 && lux * k > 1e-6) {
    const color = tone(peakNormalize(sun ? sky.sunColor : sky.moonColor), 'key');
    const beta = extinctionFromVisibility(visibility);
    out.shafts.push({
      origin: at(0.01), right: [...right], up: [...up], dir: toward.map((v) => -v), width, height, cols, rows, bar: bar * mullionGain,
      length: length ?? 3.2 * reach, reach, softness, color,
      // In-scattered luminance per metre of lit air, seen from the side.
      alpha: (shaftGain * lux * k * beta * phaseHG(Math.cos(1.25))) / Math.max(1e-6, linearLuminance(color)),
    });
  }
  return out;
}
