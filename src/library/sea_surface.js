import * as T from '../core/three.js';
import { clamp, ease, lerp, tau } from '../core/math.js';
import { steadyVertexColors } from '../core/steady_material.js';
import { createSeaField } from '../kinematics/sea_field.js';
import { waveOmega } from '../kinematics/water_waves.js';
import { expose, seat, uid } from './common.js';
import { DEFAULT_TONES } from './element_marks.js';

export { createSeaField, SEA_PRESETS } from '../kinematics/sea_field.js';

// Leave direct sunlight, shadows, fog and environment lighting to the physical
// material. Add wind texture below the mesh scale and a sky for scenes without IBL.
function seaMaterial(info, foam, roughness) {
  const material = new T.MeshPhysicalMaterial({
    name: 'seaWater', vertexColors: true, ior: 1.333, metalness: 0, roughness,
  });
  const k = [0.72, 0.41, 0.235, 0.135].map(length => tau / length);
  const angle = [-0.33, 0.58, -0.81, 0.17].map(a => info.toward * Math.PI / 180 + a);
  const omega = k.map(q => waveOmega(q));
  const uniforms = {
    seaKx: { value: new T.Vector4(...k.map((q, i) => q * Math.sin(angle[i]))) },
    seaKz: { value: new T.Vector4(...k.map((q, i) => q * Math.cos(angle[i]))) },
    seaPhase: { value: new T.Vector4() },
    seaRipple: { value: ease(0.3, 9, info.speed) ** 0.5 },
    seaFoam: { value: foam },
    seaZenith: { value: new T.Color() },
    seaHorizon: { value: new T.Color() },
  };
  const varyings = 'varying vec3 vSea, vSeaX, vSeaZ;\n';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = varyings + 'attribute float aFoam;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', `#include <begin_vertex>
      vSea = vec3(uv, aFoam);
      vSeaX = normalMatrix[0];
      vSeaZ = normalMatrix[2];`);
    shader.fragmentShader = varyings + `
      uniform vec4 seaKx, seaKz, seaPhase;
      uniform vec3 seaFoam, seaZenith, seaHorizon;
      uniform float seaRipple;
    ` + shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      vec4 phi = vSea.x * seaKx + vSea.y * seaKz - seaPhase;
      vec4 detail = cos(phi) * (1.0 - smoothstep(vec4(0.85), vec4(2.8), fwidth(phi)));
      vec4 ripple = seaRipple * detail * vec4(0.005, 0.0025, 0.00115, 0.0005);
      float froth = clamp(vSea.z * (0.82 + dot(detail, vec4(0.12, 0.15, 0.17, 0.12))), 0.0, 1.0);
      normal = normalize(normal - (1.0 - froth) * (dot(ripple, seaKx) * vSeaX + dot(ripple, seaKz) * vSeaZ));
      roughnessFactor = mix(roughnessFactor, 0.78, froth);
      diffuseColor.rgb = mix(diffuseColor.rgb, seaFoam, froth);`)
      .replace('#include <opaque_fragment>', `
        #ifndef USE_ENVMAP
          vec3 reflected = reflect(-geometryViewDir, normal);
          float elevation = max(0.0, (vec4(reflected, 0.0) * viewMatrix).y);
          vec3 sky = mix(seaHorizon, seaZenith, 1.0 - exp(-3.0 * elevation));
          float fresnel = 0.0204 + 0.9796 * pow(1.0 - saturate(dot(normal, geometryViewDir)), 5.0);
          outgoingLight += (sky - totalDiffuse) * fresnel * (1.0 - froth);
        #endif
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'seaWater';
  steadyVertexColors(material);
  function light(t, tones) {
    uniforms.seaZenith.value.setRGB(...tones.zenith);
    uniforms.seaHorizon.value.setRGB(...tones.horizon);
    for (let i = 0; i < 4; i++) uniforms.seaPhase.value.setComponent(i, (omega[i] * t + i * 1.7) % tau);
  }
  return { material, light };
}

/**
 * A centred, open sea patch. update(t, { tones }) and setTime(t) accept absolute
 * seconds. Queries use local XZ metres and default to the last displayed time.
 * Set cell in metres for tessellation, or supply colors.deep, shallow and foam.
 */
export function createSeaSurface(K, parent, opts = {}) {
  const field = createSeaField(opts);
  const { width, length, amplitude, speed } = field.info;
  const { cell = 0.12, roughness = 0.17 + 0.065 * ease(2, 12, speed), colors = {} } = opts;
  if (!Number.isFinite(cell) || cell <= 0) throw new RangeError('createSeaSurface: expected a positive cell size');
  if (!Number.isFinite(roughness) || roughness < 0 || roughness > 1) throw new RangeError('createSeaSurface: invalid roughness');
  const nx = clamp(Math.ceil(width / cell), 4, 320);
  const nz = clamp(Math.ceil(length / cell), 4, 320);
  const geometry = new T.PlaneGeometry(width, length, nx, nz);
  const { position, normal, uv } = geometry.attributes;
  const color = new T.BufferAttribute(new Float32Array(position.count * 3), 3);
  const foam = new T.BufferAttribute(new Float32Array(position.count), 1);
  geometry.setAttribute('color', color);
  geometry.setAttribute('aFoam', foam);
  for (const attr of [position, normal, color, foam]) attr.setUsage(T.DynamicDrawUsage);
  for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i), -position.getY(i));

  const deep = new T.Color(colors.deep ?? '#193746');
  const shallow = new T.Color(colors.shallow ?? '#598984');
  const { material, light } = seaMaterial(field.info, new T.Color(colors.foam ?? '#D8DDDA'), roughness);
  const g = seat(K.dynamic(parent, uid('SeaSurface', opts.name)), opts);
  const mesh = K.mesh(g, geometry, material);
  mesh.name = `${g.name}.surface`;
  mesh.receiveShadow = true;
  Object.assign(mesh.userData, { nxOpen: 'water', nxDynamicVertices: true, nxNoBake: true, nxNoCollide: true, nxShadowSet: true, nxNoShadow: true });

  let time = 0;
  const sample = field.particleAt(0, 0, 0);
  const crestScale = 1 / Math.max(0.08, amplitude);
  function update(t, { tones = DEFAULT_TONES } = {}) {
    if (!Number.isFinite(t)) throw new RangeError('createSeaSurface: expected finite time');
    light(t, tones);
    for (let i = 0; i < position.count; i++) {
      field.particleAt(uv.getX(i), uv.getY(i), t, sample);
      const p = sample.position, n = sample.normal;
      position.setXYZ(i, p[0], p[1], p[2]);
      normal.setXYZ(i, n[0], n[1], n[2]);
      foam.setX(i, sample.foam);
      const thin = Math.exp(-0.86 * (sample.depth + sample.height));
      const glow = ease(-0.35, 0.7, sample.height * crestScale);
      const f = clamp(0.84 * thin + 0.34 * glow);
      color.setXYZ(i, lerp(deep.r, shallow.r, f), lerp(deep.g, shallow.g, f), lerp(deep.b, shallow.b, f));
    }
    position.needsUpdate = normal.needsUpdate = color.needsUpdate = foam.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    time = t;
    mesh.userData.seaTime = t;
    return g;
  }
  update(0);
  const sampleAt = (x, z, t = time, out) => field.sampleAt(x, z, t, out);
  const particleAt = (x, z, t = time, out) => field.particleAt(x, z, t, out);
  const heightAt = (x, z, t = time) => field.heightAt(x, z, t);
  return expose(g, { update, setTime: update, sampleAt, particleAt, heightAt, depthAt: field.depthAt }, {},
    { ...field.info, nx, nz, vertices: position.count });
}
