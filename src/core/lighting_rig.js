/**
 * NEngine Fixed-Slot Warm/Cool Lighting Rig & Depth-Tested Atmospheric FX
 *
 * Constant 13-slot light pool allocated once at startup:
 *   1 Hemisphere + 2 Directional + 8 Point + 2 Spot
 * Unused slots remain bound at `intensity = 0` so zero Metal PSO / WebGL2
 * shader recompilations occur across room or mood transitions.
 *
 * Includes texel-snapped camera-tracking 2048x2048 shadows, luminous twilight
 * and outdoor mood presets (clamped cleanly under the display shoulder), and
 * softly smoothstep-feathered depth-tested volumetric light cones and steam.
 */

import * as T from './three.js';
import { clamp, lerp, mixOklab, hexToLinear, DEG } from './math.js';

export const LIGHT_SLOTS = Object.freeze({ hemi: 1, dir: 2, point: 8, spot: 2 });
export const FX_SLOTS = Object.freeze({ beams: 4, ribbons: 6 });
export const SHADOW_MAP_SIZE = 4096;

const lin = (hex) => hexToLinear(hex);

const direction = (azimuth, elevation) => {
  const az = azimuth * DEG;
  const el = elevation * DEG;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
};

const mood = (label, hemi, key, fill, practical, air = {}) =>
  Object.freeze({
    label,
    hemi: Object.freeze({ sky: lin(hemi[0]), ground: lin(hemi[1]), intensity: hemi[2] }),
    key: Object.freeze({ color: lin(key[0]), intensity: key[1], dir: direction(key[2], key[3]) }),
    fill: Object.freeze({ color: lin(fill[0]), intensity: fill[1], dir: direction(fill[2], fill[3]) }),
    practical: Object.freeze({
      color: lin(practical[0]),
      intensity: practical[1],
      distance: practical[2],
      decay: practical[3] ?? 1.6,
    }),
    air: Object.freeze({ beam: air.beam ?? 0.1, ribbon: air.ribbon ?? 0.22 }),
  });

const _clinicalGlass = mood(
  'Clinical Fresnel Glass',
  ['#CCD8E2', '#4D555E', 1.32],
  ['#DCE6EE', 1.18, -20, 62],
  ['#8FB5D4', 0.78, 140, 18],
  ['#C9D8E4', 2.75, 3.8],
  { beam: 0.045 },
);

const _gaslitArchive = mood(
  'Gaslit Archive',
  ['#C4B091', '#3D3125', 0.86],
  ['#E0BC7C', 0.92, -48, 44],
  ['#688AA6', 0.42, 110, 20],
  ['#DDB877', 4.2, 4.4],
  { beam: 0.035, ribbon: 0.26 },
);

const _sandstoneDais = mood(
  'Sandstone Dais',
  ['#E5D9C0', '#605344', 1.38],
  ['#F5DFB6', 1.82, -28, 38],
  ['#A4BCD0', 0.62, 150, 34],
  ['#ECCB96', 3.05, 4.0],
  { beam: 0.048 },
);

// Twilight outdoor mood boosted ~+18% in moonlight fill and warm practical bounce
// for luminous atmospheric legibility while keeping final sRGB <= 243 via shoulder.
const _twilightGrove = mood(
  'Twilight Grove',
  ['#B8C9DA', '#565049', 1.58],
  ['#C4D7E8', 1.78, 52, 48],
  ['#92B9D8', 0.68, -110, 18],
  ['#E2985C', 4.05, 3.8],
  { beam: 0.036, ribbon: 0.22 },
);

/**
 * Named architectural and outdoor lighting mood presets.
 * Tuple layout:
 *   hemi:      [skyHex, groundHex, intensity]
 *   key/fill:  [colorHex, intensity, azimuthDeg, elevationDeg]
 *   practical: [colorHex, intensity, distance, decay?]
 */
export const MOODS = Object.freeze({
  nightStudyWarmHearth: mood(
    'Night Study Warm Hearth',
    ['#D6C4A8', '#4A3E33', 1.2],
    ['#E6C493', 1.3, -35, 52],
    ['#7FA8C9', 0.6, 118, 24],
    ['#DFBA88', 4.2, 3.4],
    { beam: 0.035 },
  ),
  lectureHall: mood(
    'Stone Lecture Hall',
    ['#D8D0C0', '#463E36', 1.12],
    ['#EBD8B4', 1.28, -62, 46],
    ['#8FAAC0', 0.52, 80, 30],
    ['#E0C89C', 3.0, 3.8],
    { beam: 0.04 },
  ),
  clinicalGlass: _clinicalGlass,
  clinicalFresnelGlassCage: _clinicalGlass,
  gaslitArchive: _gaslitArchive,
  gaslitVictorianArchive: _gaslitArchive,
  sandstoneDais: _sandstoneDais,
  desertSandstoneDais: _sandstoneDais,
  twilightGrove: _twilightGrove,
  archivalDaylight: mood(
    'Archival Daylight',
    ['#F2ECE0', '#C4B9A8', 1.45],
    ['#FFF6E8', 1.55, -35, 54],
    ['#B6C6D8', 0.65, 130, 26],
    ['#E8D4B0', 2.4, 4.2],
    { beam: 0.025, ribbon: 0.16 },
  ),
});

const OFF_POINT = Object.freeze({
  color: [0, 0, 0],
  intensity: 0,
  pos: [0, 2, 0],
  distance: 3,
  decay: 1.6,
});

const OFF_SPOT = Object.freeze({
  color: [0, 0, 0],
  intensity: 0,
  pos: [0, 3, 0],
  target: [0, 0, 0],
  distance: 6,
  angle: 0.5,
  penumbra: 0.6,
  decay: 2,
});

const _tmpWorldPos = new T.Vector3();

const point3 = (v, fallback) => {
  if (!v) return fallback;
  if (v.isObject3D) {
    v.getWorldPosition(_tmpWorldPos);
    return [_tmpWorldPos.x, _tmpWorldPos.y, _tmpWorldPos.z];
  }
  if (v.isVector3) return [v.x, v.y, v.z];
  return v;
};

const colour = (v) => (typeof v === 'string' ? lin(v) : v);

/**
 * Composes a full 13-slot lighting and FX state from a mood preset and world
 * practical anchors. Call after the active world has positioned its props.
 */
export function composeLighting(moodName, extras = {}) {
  const base = typeof moodName === 'string' ? MOODS[moodName] : moodName;
  if (!base) throw new RangeError(`composeLighting: unknown mood "${String(moodName)}"`);

  const points = (extras.points || []).map((p) => ({
    color: colour(p.color) || base.practical.color,
    intensity: p.intensity ?? base.practical.intensity,
    pos: point3(p.anchor || p.pos, OFF_POINT.pos),
    distance: p.distance ?? base.practical.distance,
    decay: p.decay ?? base.practical.decay,
  }));

  const spots = (extras.spots || []).map((s) => ({
    color: colour(s.color) || base.practical.color,
    intensity: s.intensity ?? 8,
    pos: point3(s.anchor || s.pos, OFF_SPOT.pos),
    target: point3(s.target, OFF_SPOT.target),
    distance: s.distance ?? 6,
    angle: s.angle ?? 0.5,
    penumbra: s.penumbra ?? 0.6,
    decay: s.decay ?? 2,
  }));

  if (points.length > LIGHT_SLOTS.point || spots.length > LIGHT_SLOTS.spot) {
    throw new RangeError(
      `composeLighting: at most ${LIGHT_SLOTS.point} point and ${LIGHT_SLOTS.spot} spot lights fit the fixed pool`,
    );
  }
  while (points.length < LIGHT_SLOTS.point) points.push(OFF_POINT);
  while (spots.length < LIGHT_SLOTS.spot) spots.push(OFF_SPOT);

  const beams = (extras.beams || []).slice(0, FX_SLOTS.beams).map((b) => ({
    from: point3(b.from, [0, 3, 0]),
    to: point3(b.to, [0, 0, 0]),
    radius: b.radius ?? 1,
    alpha: (b.alpha ?? 1) * base.air.beam,
    color: colour(b.color) || base.practical.color,
  }));

  const ribbons = (extras.ribbons || []).slice(0, FX_SLOTS.ribbons).map((r, i) => ({
    origin: point3(r.anchor || r.origin, [0, 0, 0]),
    height: r.height ?? 0.32,
    width: r.width ?? 0.022,
    alpha: (r.alpha ?? 1) * base.air.ribbon,
    seed: r.seed ?? i,
  }));

  return {
    mood: base.label,
    hemi: { ...base.hemi, ...(extras.hemi || {}) },
    dirs: [
      { ...base.key, ...(extras.key || {}) },
      { ...base.fill, ...(extras.fill || {}) },
    ],
    points,
    spots,
    beams,
    ribbons,
    shadowSpan: extras.shadowSpan ?? 7,
  };
}

/**
 * Perceptually crossfades two lighting states through OKLab. Inactive lights
 * fade in place rather than drifting across the room.
 */
export function glideLighting(a, b, u) {
  const w = clamp(u);
  if (w <= 0) return a;
  if (w >= 1) return b;
  const v3 = (p, q) => [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)];
  const place = (p, q, key) => (p.intensity <= 0 ? q[key] : q.intensity <= 0 ? p[key] : v3(p[key], q[key]));
  const tint = (p, q) => (p.intensity <= 0 ? q.color : q.intensity <= 0 ? p.color : mixOklab(p.color, q.color, w));
  const dir = (p, q) => {
    const d = v3(p.dir, q.dir);
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    return [d[0] / len, d[1] / len, d[2] / len];
  };
  const pair = (list, other, off, fn) =>
    Array.from({ length: Math.max(list.length, other.length) }, (_, i) =>
      fn(
        list[i] || { ...off, ...(other[i] || {}), intensity: 0, alpha: 0 },
        other[i] || { ...off, ...(list[i] || {}), intensity: 0, alpha: 0 },
      ),
    );

  return {
    mood: w < 0.5 ? a.mood : b.mood,
    hemi: {
      sky: mixOklab(a.hemi.sky, b.hemi.sky, w),
      ground: mixOklab(a.hemi.ground, b.hemi.ground, w),
      intensity: lerp(a.hemi.intensity, b.hemi.intensity, w),
    },
    dirs: a.dirs.map((p, i) => ({
      color: mixOklab(p.color, b.dirs[i].color, w),
      intensity: lerp(p.intensity, b.dirs[i].intensity, w),
      dir: dir(p, b.dirs[i]),
    })),
    points: a.points.map((p, i) => {
      const q = b.points[i];
      return {
        color: tint(p, q),
        intensity: lerp(p.intensity, q.intensity, w),
        pos: place(p, q, 'pos'),
        distance: lerp(p.distance, q.distance, w),
        decay: lerp(p.decay, q.decay, w),
      };
    }),
    spots: a.spots.map((p, i) => {
      const q = b.spots[i];
      return {
        color: tint(p, q),
        intensity: lerp(p.intensity, q.intensity, w),
        pos: place(p, q, 'pos'),
        target: place(p, q, 'target'),
        distance: lerp(p.distance, q.distance, w),
        angle: lerp(p.angle, q.angle, w),
        penumbra: lerp(p.penumbra, q.penumbra, w),
        decay: lerp(p.decay, q.decay, w),
      };
    }),
    beams: pair(
      a.beams,
      b.beams,
      { from: [0, 3, 0], to: [0, 0, 0], radius: 1, color: [0, 0, 0] },
      (p, q) => ({
        from: v3(p.from, q.from),
        to: v3(p.to, q.to),
        radius: lerp(p.radius, q.radius, w),
        alpha: lerp(p.alpha || 0, q.alpha || 0, w),
        color:
          (p.alpha || 0) <= 0
            ? q.color
            : (q.alpha || 0) <= 0
              ? p.color
              : mixOklab(p.color, q.color, w),
      }),
    ),
    ribbons: pair(
      a.ribbons,
      b.ribbons,
      { origin: [0, 0, 0], height: 0.3, width: 0.02, seed: 0 },
      (p, q) => ({
        origin: (p.alpha || 0) <= 0 ? q.origin : p.origin,
        height: lerp(p.height, q.height, w),
        width: lerp(p.width, q.width, w),
        alpha: lerp(p.alpha || 0, q.alpha || 0, w),
        seed: (p.alpha || 0) <= 0 ? q.seed : p.seed,
      }),
    ),
    shadowSpan: lerp(a.shadowSpan, b.shadowSpan, w),
  };
}

const FX_VERTEX = `
varying vec2 v;
varying float edge;
varying vec3 world;
void main() {
  world = (modelMatrix * vec4(position, 1.0)).xyz;
  v = uv;
  edge = abs(normalize(normalMatrix * normal).z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Depth-tested atmospheric FX shader with softly feathered smoothstep cone edges.
const fxFragment = (smoke) => `
varying vec2 v;
varying float edge;
varying vec3 world;
uniform float time, alpha, uInvSamples, uDepthSpan;
uniform sampler2D depthMap;
uniform vec3 tint;
uniform vec2 size;
void main() {
  float z = texture2D(depthMap, gl_FragCoord.xy / size).x;
  // Depth-tested against scene geometry only; background canvas remains clean.
  if (gl_FragCoord.z > z || z >= 1.0) discard;
  ${
    smoke
      ? `float softSide = smoothstep(0.0, 0.35, v.x) * (1.0 - smoothstep(0.65, 1.0, v.x));
  float softRise = smoothstep(0.0, 0.14, v.y) * pow(max(0.0, 1.0 - v.y), 1.45);
  float fade = softSide * softRise;`
      : `float softDepth = smoothstep(0.0, 1.0, clamp(uDepthSpan * (z - gl_FragCoord.z) / 2.2, 0.0, 1.0));
  float softEdge = smoothstep(0.10, 0.95, edge);
  softEdge *= softEdge;
  float softEnds = smoothstep(0.02, 0.44, v.y) * (1.0 - smoothstep(0.70, 0.99, v.y));
  float fade = softDepth * softEdge * softEnds;`
  }
  vec3 q = world * vec3(5.0, 6.0, 4.0) + vec3(6.0, -16.0, 8.0) * time;
  float noise = sin(q.x + sin(q.z)) * cos(q.y + 0.67 * cos(q.x)) + 0.32 * sin(q.x + q.z + 1.75 * q.y);
  gl_FragColor = vec4(tint, fade * alpha * (1.0 + 0.22 * noise) * uInvSamples);
}`;

/**
 * Creates the fixed-slot 13-light rig and depth-tested FX layer.
 * Add `rig.group` to the main scene once; `rig.fx.scene` is rendered additively
 * by the render pipeline against the resolved depth texture.
 */
export function createLightingRig({ shadows = true, shadowMapSize = SHADOW_MAP_SIZE } = {}) {
  const group = new T.Group();
  group.name = 'LightingRig';

  const hemi = new T.HemisphereLight(0xffffff, 0x444444, 0.3);
  const dirs = [new T.DirectionalLight(0xffffff, 0.3), new T.DirectionalLight(0xffffff, 0.2)];
  const points = Array.from({ length: LIGHT_SLOTS.point }, () => new T.PointLight(0xffffff, 0, 3, 1.6));
  const spots = Array.from({ length: LIGHT_SLOTS.spot }, () => new T.SpotLight(0xffffff, 0, 6, 0.5, 0.6, 2));

  hemi.name = 'hemi';
  dirs.forEach((l, i) => {
    l.name = `dir.${i}`;
    group.add(l, l.target);
  });
  points.forEach((l, i) => {
    l.name = `point.${i}`;
  });
  spots.forEach((l, i) => {
    l.name = `spot.${i}`;
    group.add(l.target);
  });
  group.add(hemi, ...points, ...spots);

  // Constant shadow flags for zero mid-render PSO recompiles: key dir + spot 0.
  const key = dirs[0];
  key.castShadow = shadows;
  key.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  key.shadow.bias = -0.0002;
  key.shadow.normalBias = 0.026;
  key.shadow.radius = 2.5;
  key.shadow.intensity = 0.42;
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = 48;

  spots[0].castShadow = shadows;
  spots[0].shadow.mapSize.set(2048, 2048);
  spots[0].shadow.bias = -0.0002;
  spots[0].shadow.normalBias = 0.024;
  spots[0].shadow.radius = 2.5;
  spots[0].shadow.intensity = 0.6;

  const fxScene = new T.Scene();
  const uniformsShared = {
    depthMap: { value: null },
    size: { value: new T.Vector2(1, 1) },
    uInvSamples: { value: 1 },
    uDepthSpan: { value: 59.9 },
  };

  const fxMaterial = (smoke) =>
    new T.ShaderMaterial({
      depthWrite: false,
      depthTest: false,
      transparent: true,
      side: smoke ? T.DoubleSide : T.FrontSide,
      blending: T.AdditiveBlending,
      uniforms: {
        alpha: { value: 0 },
        time: { value: 0 },
        tint: { value: new T.Color(0, 0, 0) },
        ...uniformsShared,
      },
      vertexShader: FX_VERTEX,
      fragmentShader: fxFragment(smoke),
    });

  const beams = Array.from({ length: FX_SLOTS.beams }, (_, i) => {
    const mesh = new T.Mesh(new T.CylinderGeometry(0.045, 1, 1, 40, 1, true), fxMaterial(false));
    mesh.name = `beam.${i}`;
    mesh.frustumCulled = false;
    fxScene.add(mesh);
    return mesh;
  });

  const RIBBON_SEGS = 24;
  const ribbons = Array.from({ length: FX_SLOTS.ribbons }, (_, i) => {
    const mesh = new T.Mesh(new T.PlaneGeometry(1, 1, 1, RIBBON_SEGS), fxMaterial(true));
    mesh.name = `ribbon.${i}`;
    mesh.frustumCulled = false;
    fxScene.add(mesh);
    return mesh;
  });

  const up = new T.Vector3(0, 1, 0);
  const a = new T.Vector3();
  const b = new T.Vector3();
  const d = new T.Vector3();
  const x = new T.Vector3();
  const y = new T.Vector3();
  let current = null;

  function apply(state, { focus = [0, 1, 0], tLocal = 0 } = {}) {
    current = state;
    hemi.color.setRGB(...state.hemi.sky);
    hemi.groundColor.setRGB(...state.hemi.ground);
    hemi.intensity = state.hemi.intensity;

    // Texel-snapped camera-tracking shadow frustum eliminates edge shimmer during pans.
    const span = state.shadowSpan;
    const texel = (2 * span) / shadowMapSize;

    dirs.forEach((light, i) => {
      const s = state.dirs[i];
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      d.set(...s.dir).normalize();
      a.set(...focus);
      if (i === 0) {
        x.crossVectors(Math.abs(d.y) > 0.99 ? b.set(1, 0, 0) : up, d).normalize();
        y.crossVectors(d, x);
        const fx = a.dot(x);
        const fy = a.dot(y);
        a.addScaledVector(x, Math.round(fx / texel) * texel - fx).addScaledVector(
          y,
          Math.round(fy / texel) * texel - fy,
        );
        const cam = light.shadow.camera;
        cam.left = -span;
        cam.right = span;
        cam.top = span;
        cam.bottom = -span;
        cam.updateProjectionMatrix();
      }
      light.target.position.copy(a);
      light.position.copy(a).addScaledVector(d, 22);
    });

    points.forEach((light, i) => {
      const s = state.points[i];
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      light.distance = s.distance;
      light.decay = s.decay;
      light.position.set(...s.pos);
    });

    spots.forEach((light, i) => {
      const s = state.spots[i];
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      light.distance = s.distance;
      light.decay = s.decay;
      light.angle = s.angle;
      light.penumbra = s.penumbra;
      light.position.set(...s.pos);
      light.target.position.set(...s.target);
    });

    beams.forEach((mesh, i) => {
      const s = state.beams[i];
      const u = mesh.material.uniforms;
      mesh.visible = Boolean(s && s.alpha > 1e-5);
      u.alpha.value = s ? s.alpha : 0;
      u.time.value = 0.06 * tLocal;
      if (!mesh.visible) return;
      u.tint.value.setRGB(...s.color);
      a.set(...s.from);
      b.set(...s.to);
      d.subVectors(a, b);
      const len = d.length();
      mesh.position.lerpVectors(b, a, 0.5);
      mesh.scale.set(s.radius, len, s.radius);
      mesh.quaternion.setFromUnitVectors(up, d.normalize());
    });

    ribbons.forEach((mesh, i) => {
      const s = state.ribbons[i];
      const u = mesh.material.uniforms;
      const pos = mesh.geometry.attributes.position;
      mesh.visible = Boolean(s && s.alpha > 1e-5);
      u.alpha.value = s ? s.alpha : 0;
      u.time.value = 0.05 * tLocal;
      if (!mesh.visible) return;
      u.tint.value.setRGB(0.9, 0.886, 0.855);
      for (let k = 0; k <= RIBBON_SEGS; k++) {
        const rise = 1 - k / RIBBON_SEGS;
        const drift =
          rise *
          (0.028 * Math.sin(6.5 * rise - 0.92 * tLocal + s.seed * 1.7) +
            0.016 * Math.cos(11 * rise - 1.47 * tLocal + s.seed * 2.9));
        const half = s.width * (0.28 + 1.05 * rise);
        for (let side = 0; side <= 1; side++) {
          const dx = drift + (2 * side - 1) * half;
          pos.setXYZ(2 * k + side, s.origin[0] + dx, s.origin[1] + s.height * rise, s.origin[2] - dx * 0.5);
        }
      }
      pos.needsUpdate = true;
    });

    group.updateMatrixWorld(true);
    fxScene.updateMatrixWorld(true);
    return state;
  }

  function bindDepth(depthTexture, width, height, samples, depthSpan) {
    uniformsShared.depthMap.value = depthTexture;
    uniformsShared.size.value.set(width, height);
    uniformsShared.uInvSamples.value = 1 / samples;
    uniformsShared.uDepthSpan.value = depthSpan;
  }

  function updateDepthSpan(depthSpan) {
    uniformsShared.uDepthSpan.value = depthSpan;
  }

  function mixShadowInto(digest) {
    const cam = key.shadow.camera;
    digest.mix(key.castShadow ? 1 : 0);
    digest.mix(key.intensity);
    digest.mix(key.position.x);
    digest.mix(key.position.y);
    digest.mix(key.position.z);
    digest.mix(key.target.position.x);
    digest.mix(key.target.position.y);
    digest.mix(key.target.position.z);
    digest.mix(cam.left);
    digest.mix(cam.right);
    digest.mix(cam.top);
    digest.mix(cam.bottom);
    digest.mix(cam.near);
    digest.mix(cam.far);

    const sp = spots[0];
    digest.mix(sp.castShadow ? 1 : 0);
    digest.mix(sp.intensity);
    if (sp.intensity > 0) {
      digest.mix(sp.position.x);
      digest.mix(sp.position.y);
      digest.mix(sp.position.z);
      digest.mix(sp.target.position.x);
      digest.mix(sp.target.position.y);
      digest.mix(sp.target.position.z);
      digest.mix(sp.angle);
      digest.mix(sp.distance);
    }
  }

  function mixInto(digest) {
    digest.mix(hemi.intensity);
    for (const c of [hemi.color, hemi.groundColor]) {
      digest.mix(c.r);
      digest.mix(c.g);
      digest.mix(c.b);
    }
    for (const light of [...dirs, ...points, ...spots]) {
      digest.mix(light.intensity);
      digest.mix(light.color.r);
      digest.mix(light.color.g);
      digest.mix(light.color.b);
      digest.mix(light.position.x);
      digest.mix(light.position.y);
      digest.mix(light.position.z);
      if (light.target) {
        digest.mix(light.target.position.x);
        digest.mix(light.target.position.y);
        digest.mix(light.target.position.z);
      }
      if (light.isSpotLight) {
        digest.mix(light.angle);
        digest.mix(light.penumbra);
      }
      if (light.distance !== undefined) digest.mix(light.distance);
    }
    for (const mesh of [...beams, ...ribbons]) {
      digest.mix(mesh.visible ? 1 : 0);
      digest.mix(mesh.material.uniforms.alpha.value);
      digest.mix(mesh.material.uniforms.time.value);
      if (!mesh.visible) continue;
      for (const v of mesh.matrixWorld.elements) digest.mix(v);
      const arr = mesh.geometry.attributes.position.array;
      if (mesh.name.startsWith('ribbon')) {
        for (let k = 0; k < arr.length; k += 3) digest.mix(arr[k]);
      }
    }
  }

  return {
    group,
    hemi,
    dirs,
    points,
    spots,
    key,
    fx: { scene: fxScene, beams, ribbons },
    apply,
    bindDepth,
    updateDepthSpan,
    mixShadowInto,
    mixInto,
    glide: glideLighting,
    get state() {
      return current;
    },
    counts: () => ({
      hemi: 1,
      dir: dirs.length,
      point: points.length,
      spot: spots.length,
      lightsInScene: 1 + dirs.length + points.length + spots.length,
    }),
  };
}
