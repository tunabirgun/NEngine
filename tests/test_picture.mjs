import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDisplayFragment, buildFinishFragment, createRenderPipeline, createStudioEnvironment,
  DISPLAY_FRAGMENT, FINISH_FRAGMENT, FINISH_ATMOSPHERE_FRAGMENT,
  normalizeScattering, normalizeColorGrade, normalizeAmbientOcclusion,
} from '../src/core/index.js';
import { EquirectangularReflectionMapping, LinearSRGBColorSpace } from '../src/core/three.js';
import { buildCaptureExtraArgs, buildCapturePictureOptions, hashSceneImportGraph } from '../src/capture/capture_sharded.mjs';
import { pictureArgs } from '../src/capture/picture_args.js';
import { createScene, picture } from 'nengine/lighting-study';

// Scene helpers are outside src and need their own package entries. Follow
// nested imports as well, including the construction site in the quay scene.
const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const packed = new Set(pkg.files);
for (const entry of Object.values(pkg.exports).filter(p => p.startsWith('./showcase/'))) {
  for (const file of hashSceneImportGraph(join(root, entry)).files) {
    const name = relative(root, file).split(sep).join('/');
    if (name.startsWith('showcase/')) assert.ok(packed.has(name), entry + ' needs ' + name);
  }
}

// A movie wrapper can live outside the package. Its resume key must still
// include the actual showcase file, which lives outside the src tree.
const dir = mkdtempSync(join(tmpdir(), 'picture-dependencies-'));
try {
  const entry = join(dir, 'scene.mjs');
  const study = fileURLToPath(new URL('../showcase/lighting_study.js', import.meta.url));
  for (const source of [
    "export { createScene } from 'nengine/lighting-study'",
    "import { picture } from 'nengine/lighting-study'",
    "const study = await import('nengine/lighting-study')",
    'const study = await import(`nengine/lighting-study`)',
  ]) {
    writeFileSync(entry, source);
    assert.ok(hashSceneImportGraph(entry).files.includes(study), source);
  }
  writeFileSync(entry, "// import 'nengine/lighting-study'\nimport 'nengine/missing'");
  assert.deepEqual(hashSceneImportGraph(entry).files, [entry]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

assert.equal(buildFinishFragment(), FINISH_FRAGMENT);
assert.equal(buildFinishFragment({ fogged: true, scattering: false }), FINISH_ATMOSPHERE_FRAGMENT);
assert.equal(buildDisplayFragment(false), DISPLAY_FRAGMENT);
assert.deepEqual(buildCapturePictureOptions({}), {});
const canonical = buildCapturePictureOptions(picture);
assert.deepEqual(buildCapturePictureOptions(JSON.parse(JSON.stringify(canonical))), canonical);
assert.deepEqual(buildCaptureExtraArgs(picture).colorGrade, canonical.colorGrade);
assert.equal(buildCapturePictureOptions(pictureArgs({ 'ambient-occlusion': 'off' })).ambientOcclusion.contact, 0);
assert.throws(() => buildCapturePictureOptions({ surround: true, ambientOcclusion: 'fine' }), /either/);
for (const fn of [normalizeScattering, normalizeColorGrade, normalizeAmbientOcclusion]) {
  for (const bad of ['constructor', 'unknown', 1, [], { typo: 2 }]) assert.throws(() => fn(bad));
  assert.ok(Object.isFrozen(fn(true)));
}
for (const bad of [{ visibility: 0 }, { sky: [1,1] }, { sunDirection: [0,0,0] }, { anisotropy: 1 }])
  assert.throws(() => normalizeScattering(bad));
for (const bad of [{ saturation: -1 }, { shadows: [0,0,NaN] }, { contrast: 0 }])
  assert.throws(() => normalizeColorGrade(bad));
for (const bad of [{ bias: 1, radius: 0.1 }, { strength: -1 }, { quality: 'off' }])
  assert.throws(() => normalizeAmbientOcclusion(bad));
const fragment = buildFinishFragment({ ...picture, fogged: true, fogBanks: 2, samples: 1 });
assert.equal(fragment.match(/float dzdx =/g).length, 1);
assert.ok(fragment.includes('float planeBias = uAoBias'));
assert.ok(fragment.indexOf('c = applyBanks') < fragment.indexOf('c = scatterLight'));
const grade = buildDisplayFragment('dusk');
assert.ok(grade.indexOf('c = gradePicture') < grade.indexOf('float m = max'));
assert.ok(grade.indexOf('float m = max') < grade.indexOf('vec4 o = texture2D'));

const map = createStudioEnvironment();
assert.equal(map.mapping, EquirectangularReflectionMapping);
assert.equal(map.colorSpace, LinearSRGBColorSpace);
assert.ok(map.image.data.every(n => Number.isFinite(n) && n >= 0));
assert.ok(map.image.data.some(n => n > 1));
map.dispose();

const { director } = createScene();
let finish, display;
const renderer = {
  domElement: {}, capabilities: { isWebGL2: true, maxSamples: 4 }, shadowMap: {},
  info: { render: {}, programs: [], reset() {} },
  setPixelRatio() {}, setSize() {}, setOpaqueSort() {}, setRenderTarget() {}, setClearColor() {}, clear() {}, dispose() {},
  render(scene, camera) {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const u = scene.children[0]?.material?.uniforms;
    if (u?.uAo) finish = u;
    if (u?.uOverlayOn) display = u;
  },
};
for (const samples of [1,4,8,16]) {
  const pipe = createRenderPipeline({ director, width: 600, height: 400, samples, renderer, ...picture });
  pipe.renderFrame(35);
  assert.equal(finish.uPass.value, samples - 1);
  assert.equal(finish.uAoBias.value, canonical.ambientOcclusion.bias);
  assert.ok(Math.abs(finish.uSunAxis.value.length() - 1) < 1e-6);
  assert.ok(finish.uRayleigh.value.z > finish.uRayleigh.value.x);
  assert.ok(finish.uSunRadiance.value.x > 0);
  assert.ok(display.uWhite.value.x > display.uWhite.value.z);
  const first = finish.uViewToWorld.value.clone();
  pipe.renderFrame(2);
  pipe.renderFrame(35);
  assert.ok(first.equals(finish.uViewToWorld.value));
  pipe.dispose();
}
const disabled = createRenderPipeline({ director, width: 600, height: 400, samples: 1, renderer, ambientOcclusion: false });
disabled.renderFrame(45);
assert.equal(finish.uAo.value, 0);
assert.equal(finish.uSurroundStrength, undefined);
assert.equal(finish.uAirSky, undefined);
assert.equal(display.uWhite, undefined);
disabled.dispose();
console.log('PASS picture settings, pass ordering, capture round trip and frame seeks');
