import * as T from '../core/three.js';
import { clamp, ease } from '../core/math.js';
import { G_ACCEL } from '../kinematics/vehicle_physics.js';
import { expose, uid } from './common.js';

// The turbulent core and the two diverging wave trains are independent.
// The strips live in the water's frame, so yesterday's wake cannot turn
// with today's rudder. Each point uses a past, absolute track sample.
export function createShipWake(K, parent, voyage, { name, lifetime, color = '#DBF1E9', strength = 1 } = {}) {
  const { length, beam, cruiseSpeed, track, height } = voyage;
  const life = lifetime ?? clamp(3.6 * length / cruiseSpeed, 10, 48);
  if (!(life > 0 && Number.isFinite(life) && strength >= 0 && Number.isFinite(strength))) {
    throw new RangeError('Invalid wake lifetime or strength');
  }
  const group = K.dynamic(parent, uid('Wake', name));
  const along = 60, across = 6, row = across + 1, strip = (along + 1) * row;
  const geometry = new T.BufferGeometry();
  const attribute = (key, size) => {
    const a = new T.BufferAttribute(new Float32Array(3 * strip * size), size);
    a.setUsage(T.DynamicDrawUsage);
    geometry.setAttribute(key, a);
    return a;
  };
  const position = attribute('position', 3), detail = attribute('detail', 4);
  const indices = [];
  for (let k = 0; k < 3; k++) for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) {
    const p = k * strip + i * row + j;
    indices.push(p, p + 1, p + row, p + row, p + 1, p + row + 1);
  }
  geometry.setIndex(indices);
  const material = new T.ShaderMaterial({
    side: T.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
    uniforms: { tint: { value: new T.Color(color) }, time: { value: 0 }, scale: { value: 7 / beam } },
    vertexShader: `
      attribute vec4 detail;
      varying vec4 foam;
      varying vec2 water;
      void main(){
        water = position.xz;
        foam = detail;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec4 foam;
      varying vec2 water;
      uniform vec3 tint;
      uniform float time, scale;
      float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * vec3(.1031, .11369, .13787));
        q += dot(q, q.yzx + 19.19);
        return fract((q.x + q.y) * q.z);
      }
      float noise(vec2 p) {
        vec2 a = floor(p), b = fract(p);
        b = b * b * (3. - 2. * b);
        return mix(mix(hash(a), hash(a+vec2(1.,0.)), b.x),
                   mix(hash(a+vec2(0.,1.)), hash(a+vec2(1.,1.)), b.x), b.y);
      }
      void main() {
        vec2 p = water * scale;
        float n = noise(p + .28 * time);
        float wave = noise(p*3.7 - .54*time + n);
        float froth = noise(p*10.5 + wave*2.1 + time*.8);
        float edge = 1. - smoothstep(.17, 1., abs(foam.x + .38*(n-.5)));
        float wash = smoothstep(.18,.91, .44*n + .30*wave + .26*froth);
        float crest = .5 + .5*cos(foam.z + 8.*foam.x + 3.*n);
        float a = foam.y * edge * mix(.12 + .82 * wash, (.19 + .75*crest)*wash, foam.w);
        gl_FragColor = vec4(tint * (.73 + .31*froth), clamp(a, 0., .91));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = K.mesh(group, geometry, material);
  mesh.name = group.name + '.foam';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  Object.assign(mesh.userData, { nxOpen: 'water', nxNoCollide: true, nxDynamicVertices: true,
    nxNoBake: true, nxNoShadow: true, nxShadowSet: true, nxNoOcclude: true });
  const update = t => {
    const now = track(t);
    material.uniforms.time.value = t;
    let opacity = 0;
    for (let i = 0; i <= along; i++) {
      const age = life * (i / along) ** 1.45;
      const then = track(t - age);
      const sn = Math.sin(then.yaw), cs = Math.cos(then.yaw);
      const distance = now.s - then.s;
      const froude = then.speed / Math.sqrt(G_ACCEL * length);
      // Deep-water Kelvin half-angle, tending to a narrower apparent
      // crest envelope for fast, short boats (Rabaud and Moisy, 2013).
      const spread = Math.min(Math.SQRT1_2 / 2, 0.23 / Math.max(0.01, froude));
      const intensity = strength * ease(0, 0.65 * cruiseSpeed, then.speed) *
        (1 - ease(0.08, 1, age / life)) * ease(0, 0.45, t - age);
      opacity = Math.max(opacity, intensity);
      for (let k = 0; k < 3; k++) {
        const side = k - 1, lateral = Math.abs(side);
        const halfWidth = lateral ? beam * 0.13 + distance * 0.042 : beam * 0.32 + distance * 0.085;
        const offset = side * (0.19 * beam + distance * spread);
        const fore = length * (lateral ? 0.41 : -0.45);
        const a = intensity * (lateral ? 0.83 : 1.16);
        for (let j = 0; j <= across; j++) {
          const u = 2 * j / across - 1;
          const x = then.x + sn * fore + cs * (offset + u * halfWidth);
          const z = then.z + cs * fore - sn * (offset + u * halfWidth);
          const p = k * strip + i * row + j;
          position.setXYZ(p, x, height(x, z, t) + 0.012, z);
          detail.setXYZW(p, u, a, distance * 4 / beam - age * 1.85, lateral);
        }
      }
    }
    mesh.visible = opacity > 1e-5;
    position.needsUpdate = detail.needsUpdate = true;
    geometry.computeBoundingSphere();
    return group;
  };
  update(0);
  return expose(group, { update }, {}, { lifetime: life });
}
