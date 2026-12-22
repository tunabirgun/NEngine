/**
 * NEngine Element Marks: Pooled Instanced Strokes for Weather, Water & Fire
 *
 * Rain, flakes, splashes, smoke, embers, and spray are drawn as a few clean strokes from
 * one kind of batch. Positions are computed on the CPU as closed forms of time and written
 * into fixed instance buffers, so what an audit samples is exactly what is drawn, seeks are
 * exact, and nothing is allocated per frame.
 *
 * Kinds:
 *   streak  camera-facing dash along `axis`            bead  water along `axis`, joined or round
 *   disc    round soft dot                             puff  soft cloud, lit from above
 *   ring    thin circle lying on the ground            slick soft dash lying on the ground
 *
 * A stroke thinner than a pixel is drawn one pixel wide and proportionally fainter, so it
 * never crawls or sparkles. Marks write no depth, cast nothing, and are never outlined.
 */

import * as T from '../core/three.js';

export const MARK_KINDS = Object.freeze(['streak', 'bead', 'disc', 'puff', 'ring', 'slick']);

const VERTEX = `
attribute vec3 iPos, iAxis, iColor;
attribute vec4 iShape;
uniform float uPixels, uMinPixels;
varying vec2 vQ;
varying vec4 vTint;
varying vec2 vExtra;
void main() {
  vec2 q = position.xy;
  vQ = q;
  vExtra = iShape.zw;
  float width = iShape.x;
  float alpha = iShape.y;
  vec3 centre = (modelMatrix * vec4(iPos, 1.0)).xyz;
  vec3 axis = mat3(modelMatrix) * iAxis;
#if defined(KIND_RING)
  float r = width;
  vec3 world = centre + vec3(q.x, 0.0, q.y) * r * 1.2;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
#elif defined(KIND_SLICK)
  float span = length(axis.xz);
  vec2 d = span > 1e-6 ? axis.xz / span : vec2(1.0, 0.0);
  vec3 world = centre + vec3(d.x * (span + width), axis.y, d.y * (span + width)) * q.y + vec3(-d.y, 0.0, d.x) * q.x * width;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
#else
  vec4 c = viewMatrix * vec4(centre, 1.0);
  float perPixel = 2.0 / (projectionMatrix[1][1] * uPixels);
  if (projectionMatrix[2][3] < 0.0) perPixel *= max(0.01, -c.z);
  vec3 a = mat3(viewMatrix) * axis;
  float span = length(a.xy);
  vec2 d = span > 1e-6 ? a.xy / span : vec2(0.0, 1.0);
  vec2 n = vec2(-d.y, d.x);
  float drawn = max(width, uMinPixels * perPixel);
  #if defined(KIND_DISC)
    alpha *= (width * width) / (drawn * drawn);
  #elif !defined(KIND_PUFF)
    alpha *= width / drawn;
  #endif
  c.xy += d * q.y * (span + drawn) + n * q.x * drawn;
  c.z += a.z * q.y;
  // Height of this corner over the mark's centre, for light from above.
  vExtra.x = d.y * q.y + n.y * q.x;
  gl_Position = projectionMatrix * c;
#endif
  vTint = vec4(iColor, alpha);
}`;

const FRAGMENT = `
varying vec2 vQ;
varying vec4 vTint;
varying vec2 vExtra;
uniform vec3 uShade;
void main() {
  float a;
  vec3 c = vTint.rgb;
#if defined(KIND_STREAK)
  a = (1.0 - smoothstep(0.30, 1.0, abs(vQ.x))) * (1.0 - smoothstep(0.35, 1.0, abs(vQ.y)));
#elif defined(KIND_BEAD)
  float r = length(vQ);
  a = 1.0 - smoothstep(0.72, 1.0, r);
  // A joined stream is evenly lit; single drops are shaded round.
  c *= mix(1.0, 0.62 + 0.62 * smoothstep(-0.35, 0.8, vExtra.x), vExtra.y);
#elif defined(KIND_DISC)
  a = 1.0 - smoothstep(vExtra.y, 1.0, length(vQ));
#elif defined(KIND_PUFF)
  float r2 = dot(vQ, vQ);
  a = max(0.0, 1.0 - r2);
  a *= a;
  c = mix(uShade * c, c, smoothstep(-0.55, 0.75, vExtra.x));
#elif defined(KIND_RING)
  float r = length(vQ) * 1.2;
  float t = max(vExtra.x, 0.9 * fwidth(r));
  a = (1.0 - smoothstep(0.35 * t, t, abs(r - 1.0))) * min(1.0, vExtra.x / t + 0.35);
#else
  a = max(0.0, 1.0 - vQ.x * vQ.x) * max(0.0, 1.0 - vQ.y * vQ.y);
  a *= a;
#endif
  a *= vTint.a;
  if (a < 0.002) discard;
  gl_FragColor = vec4(c, a);
}`;

const _size = new T.Vector2();

/**
 * Creates a batch of `capacity` marks. Per frame: `begin()`, `push(...)` for each mark, then
 * `commit()`. Marks beyond the capacity are counted in `overflow`, never drawn elsewhere.
 */
export function createMarkBatch(parent, { kind, capacity, name = 'Marks', additive = false, minPixels = 0.6, shade = [0.6, 0.6, 0.66], renderOrder = 10 }) {
  const fn = 'createMarkBatch';
  if (!MARK_KINDS.includes(kind)) throw new RangeError(`${fn}: kind must be one of ${MARK_KINDS.join(', ')} (got "${String(kind)}")`);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 8192) throw new RangeError(`${fn}: capacity must be an integer in [1, 8192]`);
  const geometry = new T.InstancedBufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const buffers = {};
  for (const [key, size] of [['iPos', 3], ['iAxis', 3], ['iShape', 4], ['iColor', 3]]) {
    const attribute = new T.InstancedBufferAttribute(new Float32Array(capacity * size), size);
    attribute.setUsage(T.DynamicDrawUsage);
    geometry.setAttribute(key, attribute);
    buffers[key] = attribute;
  }
  geometry.instanceCount = 0;
  const material = new T.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, side: T.DoubleSide,
    blending: additive ? T.AdditiveBlending : T.NormalBlending,
    uniforms: { uPixels: { value: 1080 }, uMinPixels: { value: minPixels }, uShade: { value: new T.Color(shade[0], shade[1], shade[2]) } },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: { [`KIND_${kind.toUpperCase()}`]: '' },
  });
  material.name = `marks.${kind}`;
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = renderOrder;
  Object.assign(mesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxAtmospheric: true, nxOpen: 'marks' });
  mesh.onBeforeRender = (renderer) => {
    const target = renderer.getRenderTarget();
    material.uniforms.uPixels.value = target ? target.height : renderer.getDrawingBufferSize(_size).y;
  };
  if (parent) parent.add(mesh);

  const pos = buffers.iPos.array;
  const axis = buffers.iAxis.array;
  const shape = buffers.iShape.array;
  const color = buffers.iColor.array;
  const batch = {
    kind, capacity, mesh, buffers,
    count: 0,
    overflow: 0,
    begin() {
      batch.count = 0;
      batch.overflow = 0;
    },
    /** Position, half-axis, width or radius, alpha, kind-specific `extra`, and linear colour. */
    push(x, y, z, ax, ay, az, width, alpha, extra, r, g, b) {
      if (!(alpha > 0.002)) return;
      if (batch.count >= capacity) {
        batch.overflow++;
        return;
      }
      const i = batch.count++;
      const i3 = i * 3;
      const i4 = i * 4;
      pos[i3] = x;
      pos[i3 + 1] = y;
      pos[i3 + 2] = z;
      axis[i3] = ax;
      axis[i3 + 1] = ay;
      axis[i3 + 2] = az;
      shape[i4] = width;
      shape[i4 + 1] = alpha;
      shape[i4 + 2] = extra;
      shape[i4 + 3] = extra;
      color[i3] = r;
      color[i3 + 1] = g;
      color[i3 + 2] = b;
    },
    commit() {
      geometry.instanceCount = batch.count;
      mesh.visible = batch.count > 0;
      for (const key of ATTRIBUTES) {
        const attribute = buffers[key];
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, batch.count * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    },
  };
  return batch;
}
const ATTRIBUTES = ['iPos', 'iAxis', 'iShape', 'iColor'];

/** Default light for marks: a dim, cool overcast. */
export const DEFAULT_TONES = Object.freeze({
  zenith: Object.freeze([0.20, 0.24, 0.30]), horizon: Object.freeze([0.26, 0.29, 0.33]), sun: Object.freeze([0, 0, 0]),
  sunDir: Object.freeze([0, 1, 0]), lamps: Object.freeze([]),
});

/**
 * Adds the light of nearby lamps to a mark at (x, y, z): `lamps` are
 * `[{ pos, color, power }]` with power in engine candela, `catch_` how much a mark scatters.
 */
export function lampLight(tones, x, y, z, catch_, out) {
  for (let i = 0; i < tones.lamps.length; i++) {
    const l = tones.lamps[i];
    const dx = l.pos[0] - x;
    const dy = l.pos[1] - y;
    const dz = l.pos[2] - z;
    const e = (catch_ * l.power) / (0.12 + dx * dx + dy * dy + dz * dz);
    out[0] += l.color[0] * e;
    out[1] += l.color[1] * e;
    out[2] += l.color[2] * e;
  }
  return out;
}
