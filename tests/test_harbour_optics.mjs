import assert from 'node:assert/strict';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createSeaSurface } from '../src/library/sea_surface.js';
import { installHarbourOptics } from '../src/library/harbour_optics.js';

const scene = new T.Scene(), root = new T.Group();
const background = new T.Color('#161413');
scene.background = background;
scene.add(root);
root.position.y = 0.5;
const sea = createSeaSurface(createAtelier('night_study'), root,
  { width: 12, length: 9, cell: 0.3, y: -0.5, yaw: 0.38 });
scene.updateMatrixWorld();
const mesh = sea.children[0], { material, geometry } = mesh;
const before = mesh.onBeforeRender, compile = material.onBeforeCompile, key = material.customProgramCacheKey();
assert.throws(() => installHarbourOptics(root), TypeError);
assert.throws(() => installHarbourOptics(sea, { resolution: 0 }), RangeError);
const optics = installHarbourOptics(sea);
assert.equal(installHarbourOptics(sea), optics);
assert.equal(mesh.material, material);
assert.notEqual(material.customProgramCacheKey(), key);
const shader = { ...T.ShaderLib.physical, uniforms: {} };
material.onBeforeCompile(shader);
const u = shader.uniforms;
assert.match(shader.fragmentShader, /harbourFocus\(q, depth\)/);
assert.match(shader.fragmentShader, /refract\(-V, N/);
assert.match(shader.fragmentShader, /outgoingLight \+= \(sky - totalDiffuse\)/);
assert.equal(u.harbourActive.value, false);

const camera = new T.OrthographicCamera(-3, 3, 16 / 3, -16 / 3, 0.1, 60);
camera.position.set(5, 6, 10);
camera.lookAt(0, 0, 0);
camera.updateMatrixWorld();
camera.viewport = new T.Vector4(24, 48, 2000, 3700);
const main = new T.WebGLRenderTarget(2160, 3840);
const color = new T.Color('#483421'), passes = [];
let fail = false;
const renderer = {
  isWebGLRenderer: true, clippingPlanes: [], target: main, face: 0, mip: 0,
  info: { autoReset: true }, state: { viewport(rect) { this.rect = rect; } },
  autoClear: false, autoClearColor: false, autoClearDepth: false,
  shadowMap: { autoUpdate: true, needsUpdate: true }, clear: color.clone(), alpha: 0.34,
  getClearColor(out) { return out.copy(this.clear); },
  getClearAlpha() { return this.alpha; },
  setClearColor(c, a) { this.clear.set(c); this.alpha = a; },
  getDrawingBufferSize(out) { return out.set(main.width, main.height); },
  getRenderTarget() { return this.target; },
  getActiveCubeFace() { return this.face; },
  getActiveMipmapLevel() { return this.mip; },
  setRenderTarget(target, face = 0, mip = 0) {
    Object.assign(this, { target, face, mip });
    this.state.viewport(target.viewport);
  },
  render(world, cam) {
    assert.equal(world, scene);
    assert.equal(world.background, null);
    assert.equal(this.alpha, 0);
    assert.equal(mesh.visible, false);
    assert.equal(this.info.autoReset, false);
    assert.deepEqual(this.shadowMap, { autoUpdate: false, needsUpdate: false });
    assert.ok(this.autoClear && this.autoClearColor && this.autoClearDepth);
    assert.ok(this.target.depthTexture.isDepthTexture && this.target.samples === 0);
    assert.ok(this.target.width <= 1024 && this.target.height <= 1024);
    passes.push({ camera: cam, target: this.target });
    draw(cam);
    if (fail) throw new Error('interrupted capture');
  },
};
function draw(cam = camera, mat = material) {
  mesh.onBeforeRender(renderer, scene, cam, geometry, mat, null);
}
function restored() {
  assert.equal(mesh.visible, true);
  assert.equal(scene.background, background);
  assert.equal(renderer.target, main);
  assert.equal(renderer.state.rect, camera.viewport);
  assert.equal(renderer.info.autoReset, true);
  assert.ok(renderer.clear.equals(color) && renderer.alpha === 0.34);
  assert.ok(!renderer.autoClear && !renderer.autoClearColor && !renderer.autoClearDepth);
  assert.deepEqual(renderer.shadowMap, { autoUpdate: true, needsUpdate: true });
}

draw();
restored();
assert.equal(u.harbourActive.value, true);
assert.equal(u.harbourLevel.value, 0);
assert.equal(passes.length, 2);
const forward = camera.getWorldDirection(new T.Vector3());
for (const [i, sign] of [-1, 1].entries()) {
  const pass = passes[i], vp = i ? u.harbourMirrorVP.value : u.harbourBedVP.value;
  const ray = pass.camera.getWorldDirection(new T.Vector3());
  assert.ok(ray.y * sign > 0);
  const eta = i ? 1 : 1 / material.ior;
  assert.ok(Math.abs(ray.x - forward.x * eta) < 1e-10 && Math.abs(ray.z - forward.z * eta) < 1e-10);
  const surface = new T.Vector3(0.8, 0, -0.3);
  const start = surface.clone().applyMatrix4(vp);
  const end = surface.clone().addScaledVector(ray, 1 / Math.abs(ray.y)).applyMatrix4(vp);
  assert.ok(Math.abs(start.x - end.x) < 1e-10 && Math.abs(start.y - end.y) < 1e-10);
  assert.ok(Math.abs(start.z + 1) < 1e-10 && Math.abs((end.z + 1) * 32 - 1) < 1e-10);
  assert.ok(surface.clone().setY(-sign * 0.01).applyMatrix4(vp).z < -1);
}

camera.setViewOffset(2160, 3840, 0.25, -0.375, 2160, 3840);
draw();
assert.equal(passes.length, 2);
const phase = u.seaPhase.value.clone();
sea.userData.api.setTime(2.1);
draw();
assert.notDeepEqual(u.seaPhase.value, phase);
assert.equal(passes.length, 4);
assert.equal(passes[2].target, passes[0].target);
assert.equal(passes[3].camera, passes[1].camera);

optics.invalidate();
draw(new T.PerspectiveCamera());
draw(camera, new T.MeshDepthMaterial());
renderer.target = { depthBuffer: false };
draw();
renderer.target = main;
scene.overrideMaterial = new T.MeshNormalMaterial();
draw();
scene.overrideMaterial = null;
assert.equal(u.harbourActive.value, false);
assert.equal(passes.length, 4);
fail = true;
assert.throws(() => draw(), /interrupted capture/);
restored();
fail = false;
draw();
assert.equal(passes.length, 7);
root.position.y += 0.15;
scene.updateMatrixWorld();
draw();
assert.equal(passes.length, 9);
assert.ok(Math.abs(u.harbourLevel.value - 0.15) < 1e-10);
camera.position.x += 1;
camera.updateMatrixWorld();
draw();
assert.equal(passes.length, 11);
restored();
const eye = new T.PerspectiveCamera(54, .75, .1, 600);
eye.position.set(3,8,14);
eye.lookAt(0,.15,0);
eye.updateMatrixWorld();
for (const [j,shift] of [0,-.24].entries()) {
  eye.userData.verticalShift = eye.projectionMatrix.elements[9] = shift;
  draw(eye);
  assert.equal(passes.length, 13 + 2*j);
  const p = new T.Vector3(.9,.15,1.1);
  const mirror = p.clone().applyMatrix4(u.harbourMirrorVP.value);
  const direct = p.clone().project(eye);
  assert.ok(Math.abs(mirror.x-direct.x)<1e-9 && Math.abs(mirror.y+direct.y)<1e-9);
  assert.ok(Math.abs(mirror.z+1)<1e-9);
  const q = p.clone().setY(2);
  assert.ok(q.clone().applyMatrix4(u.harbourMirrorVP.value)
    .applyMatrix4(u.harbourMirrorInverse.value).distanceTo(q)<1e-8);
}
let disposed = 0;
for (const { target } of passes.slice(0, 2)) target.addEventListener('dispose', () => disposed++);
optics.dispose();
optics.dispose();
assert.equal(disposed, 2);
assert.equal(mesh.onBeforeRender, before);
assert.equal(material.onBeforeCompile, compile);
assert.equal(material.customProgramCacheKey(), key);
console.log('PASS harbour optics, clipped orthographic projections, reuse, fallback and cleanup');
