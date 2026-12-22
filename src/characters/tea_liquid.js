/**
 * NEngine Tea Liquid — clear black tea as light passing through it
 *
 * Tea has no surface colour of its own: it takes blue and most of the green out of whatever is behind it,
 * the more of it the light has to cross. So the liquid is drawn in two passes over the finished solid scene:
 * one multiplies the background by exp(-absorption * path), channel by channel, and one adds the little
 * light that the tea returns itself, with a bright line where its surface climbs the glass. Multiplying needs
 * no sorting, so several glasses in one line of sight come out right in any order.
 *
 * The path is followed per pixel through the profile of a round vessel standing on its local Y axis, so the
 * waist of a tulip glass is paler than its belly, a tilted surface is right, and nothing is counted twice.
 */

import * as T from '../core/three.js';

/** Absorption per metre for red, green and blue: a belly 4.6 cm across lets about 40, 4 and 0.2 % through. */
export const TEA_ABSORPTION = Object.freeze([20, 69, 135]);

const VERTEX = /* glsl */ `
varying vec3 vAt;
varying vec3 vEye;
void main() {
  vAt = position;
  mat3 turn = mat3(modelMatrix);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec3 toEye = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : cameraPosition - world.xyz;
  vEye = transpose(turn) * toEye;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const WALLS = 12;
const PATH = /* glsl */ `
uniform vec3 uAbsorb;
uniform float uFloor;
uniform float uHigh;
uniform float uWall[${WALLS}];
uniform float uLevel;
uniform vec3 uUp;
uniform float uGlow;
varying vec3 vAt;
varying vec3 vEye;
float wallAt(float y) {
  float x = clamp((y - uFloor) / (uHigh - uFloor), 0.0, 1.0) * ${(WALLS - 1).toFixed(1)};
  float r = uWall[0];
  for (int i = 1; i < ${WALLS}; i++) r = mix(r, uWall[i], clamp(x - float(i - 1), 0.0, 1.0));
  return r;
}
// Depth under the nearest boundary of the tea, negative outside it.
float underTea(vec3 p) {
  return min(min(p.y - uFloor, uLevel * uUp.y - dot(p, uUp)), wallAt(p.y) - length(p.xz));
}
// x: metres of tea along the sight line, negative where another part of the same tea lies in front; y: the
// bright line where the surface climbs the glass and where the tea stands on the foot.
vec2 throughTea() {
  vec3 d = -normalize(vEye);
  float span = 2.0 * (uHigh - uFloor);
  for (int i = 1; i <= 14; i++) if (underTea(vAt - d * (0.0009 + span * float(i) / 28.0)) > 0.0002) return vec2(-1.0, 0.0);
  float run = 0.0;
  float pace = span / 28.0;
  // Each stride counts by how far it lies inside, so the depth changes smoothly and never in bands.
  for (int i = 0; i < 28; i++) run += pace * smoothstep(-0.5, 0.5, underTea(vAt + d * (pace * (float(i) + 0.5))) / pace);
  vec3 n = normalize(cross(dFdx(vAt), dFdy(vAt)));
  bool surface = abs(dot(n, uUp)) > 0.93;
  // Seen through the curved wall the edge still shows some depth: glass bends the sight line inward.
  // The foot does the same from below, so the tea ends in a clear line and does not fade into the saucer.
  if (!surface) run = max(run, 0.0085 + 0.0065 * smoothstep(0.012, 0.002, vAt.y - uFloor));
  float line = surface ? smoothstep(0.86, 0.985, length(vAt.xz) / wallAt(vAt.y)) : 0.55 * smoothstep(0.0017, 0.0006, vAt.y - uFloor);
  return vec2(run, line);
}`;

/**
 * The shader's sight line on the CPU, for checks and for light meters: metres of tea from an entry point
 * `at` along the unit vector `along`, or -1 where another part of the same tea lies in front.
 */
export function teaPath(at, along, { wall, floor, high, level = high, up = [0, 1, 0] }) {
  const span = 2 * (high - floor);
  const pace = span / 28;
  const under = (k) => {
    const x = at[0] + along[0] * k;
    const y = at[1] + along[1] * k;
    const z = at[2] + along[2] * k;
    return Math.min(y - floor, level * up[1] - (x * up[0] + y * up[1] + z * up[2]), wall(Math.min(high, Math.max(floor, y))) - Math.hypot(x, z));
  };
  for (let i = 1; i <= 14; i++) if (under(-(0.0009 + (span * i) / 28)) > 0.0002) return -1;
  let run = 0;
  for (let i = 0; i < 28; i++) {
    const u = Math.min(1, Math.max(0, under(pace * (i + 0.5)) / pace + 0.5));
    run += pace * u * u * (3 - 2 * u);
  }
  return run;
}

const make = (name, body, extra) => new T.ShaderMaterial({
  name,
  transparent: true,
  depthWrite: false,
  vertexShader: VERTEX,
  fragmentShader: `${PATH}\n${body}`,
  uniforms: { uAbsorb: { value: new T.Vector3(...TEA_ABSORPTION) }, uFloor: { value: 0 }, uHigh: { value: 1 }, uWall: { value: new Float32Array(WALLS) }, uLevel: { value: 1 }, uUp: { value: new T.Vector3(0, 1, 0) }, uGlow: { value: 1 } },
  ...extra,
});

/**
 * Turns a closed liquid mesh into clear tea. The mesh must be round about its local Y axis and share one
 * scale with the world; it may be reshaped every frame, as long as `setSurface` is told.
 *
 * @param {object} mesh
 * @param {object} o
 * @param {(y: number) => number} o.wall - inner radius of the vessel at a height
 * @param {number} o.floor - height of the bottom
 * @param {number} o.high - height of the rim
 * @param {number} [o.glow] - light standing in the vessel: 1 in sun, about 0.6 in shade
 * @param {number} [o.strength] - 1 is a strong red tea, 0.6 a light one
 */
export function clearTea(mesh, { wall, floor, high, glow = 1, strength = 1 }) {
  const absorb = make('tea', 'void main() { vec2 p = throughTea(); if (p.x < 0.0) discard; gl_FragColor = vec4(exp(-uAbsorb * p.x), 1.0); }', {
    blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.ZeroFactor, blendDst: T.SrcColorFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor,
  });
  const glint = make('teaGlow', /* glsl */ `void main() {
    vec2 p = throughTea();
    if (p.x < 0.0) discard;
    vec3 held = vec3(1.0) - exp(-uAbsorb * p.x);
    vec3 own = vec3(0.085, 0.0095, 0.0006) * held.g * held.g;
    own += vec3(0.30, 0.075, 0.010) * p.y;
    gl_FragColor = vec4(own * uGlow, 1.0);
  }`, { blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.OneFactor, blendDst: T.OneFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor });
  for (const m of [absorb, glint]) {
    m.uniforms.uAbsorb.value.multiplyScalar(strength);
    m.uniforms.uFloor.value = floor;
    m.uniforms.uHigh.value = high;
    for (let i = 0; i < WALLS; i++) m.uniforms.uWall.value[i] = wall(floor + ((high - floor) * i) / (WALLS - 1));
    m.uniforms.uLevel.value = high;
    m.uniforms.uGlow.value = glow;
  }
  mesh.material = absorb;
  mesh.renderOrder = 4;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  const own = new T.Mesh(mesh.geometry, glint);
  own.name = `${mesh.name}.glow`;
  own.renderOrder = 5;
  own.frustumCulled = mesh.frustumCulled;
  Object.assign(own.userData, { nxNoBake: true, nxNoCollide: true, nxNoShadow: true, nxShadowSet: true, nxNoOcclude: true, nxOpen: 'pass' });
  Object.assign(mesh.userData, { nxNoBake: true, nxNoShadow: true, nxShadowSet: true, nxNoOcclude: true });
  mesh.add(own);
  return {
    absorb,
    glint,
    mesh: own,
    /** `level` is where the surface crosses the vessel's axis, `up` the world's up in the vessel's frame. */
    setSurface(level, up) {
      absorb.uniforms.uLevel.value = level;
      glint.uniforms.uLevel.value = level;
      absorb.uniforms.uUp.value.copy(up);
      glint.uniforms.uUp.value.copy(up);
    },
  };
}

/** Thin clear glass for small vessels: a faint cool film that never hides what stands in it. */
export function thinGlass(K) {
  return K.mat('#C4D6D2', 0.05, 0.02, { name: 'thinGlass', transparent: true, opacity: 0.10, depthWrite: false });
}

/**
 * Warm patch that sun coming through the tea leaves on the saucer: the light there has lost its blue. `sun` points toward the sun, `top(r)`
 * gives the height of the saucer at a distance from its axis, `reach` how far out the patch may go.
 */
export function teaLight(K, parent, { sun, top, foot = 0.021, reach = 0.050, strength = 0.6, name = 'teaLight' }) {
  const [ROWS, COLS] = [10, 14];
  const angle = Math.atan2(-sun[0], -sun[2]);
  const long = Math.min(reach - foot, (0.030 * Math.hypot(sun[0], sun[2])) / Math.max(0.2, sun[1]) + 0.012);
  const position = [];
  const uv = [];
  const index = [];
  for (let i = 0; i <= ROWS; i++) {
    for (let j = 0; j <= COLS; j++) {
      const v = i / ROWS;
      const u = (j / COLS) * 2 - 1;
      const r = foot + v * long;
      const a = angle + u * 0.72;
      position.push(r * Math.sin(a), top(r) + 0.0005, r * Math.cos(a));
      uv.push(u * 0.5 + 0.5, v);
      if (i < ROWS && j < COLS) {
        const k = i * (COLS + 1) + j;
        index.push(k, k + COLS + 1, k + COLS + 2, k, k + COLS + 2, k + 1);
      }
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const material = new T.ShaderMaterial({
    name: 'teaLight', transparent: true, depthWrite: false, side: T.DoubleSide, uniforms: { uStrength: { value: strength } },
    blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.ZeroFactor, blendDst: T.SrcColorFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor,
    vertexShader: 'varying vec2 vUv; void main() { vUv = vec2(uv.x * 2.0 - 1.0, uv.y); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uStrength; varying vec2 vUv; void main() {
      float across = smoothstep(1.0, 0.35, abs(vUv.x));
      float along = smoothstep(1.0, 0.45, vUv.y);
      vec2 c = vec2(vUv.x * 1.5, (vUv.y - 0.38) * 2.6);
      vec3 tint = mix(vec3(1.0), vec3(1.02, 0.50, 0.20), across * along);
      tint = mix(tint, vec3(1.12, 0.70, 0.34), exp(-3.5 * dot(c, c)));
      gl_FragColor = vec4(mix(vec3(1.0), tint, uStrength), 1.0);
    }`,
  });
  const mesh = K.mesh(parent, geometry, material);
  mesh.name = name;
  mesh.renderOrder = 1;
  Object.assign(mesh.userData, { nxOpen: 'sheet', nxNoBake: true, nxNoCollide: true, nxNoShadow: true, nxShadowSet: true, nxNoOcclude: true });
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}
