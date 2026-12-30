/** A harbour courtyard in late afternoon. Y points up, distances are metres. */
import { THREE as T, createAtelier, createDirector, composeLighting, createTheme } from '../src/core/index.js';
import {
  createBotanicalTree, createCourtyardArcade, createHarborLaunch, createPottedBotanical,
  createSeaSurface, createTimberShopfront, createWallFountain,
} from '../src/library/index.js';

export const picture = Object.freeze({
  ambientOcclusion: 'fine',
  scattering: { preset: 'daylight', visibility: 1120, distanceScale: 2, start: 0.4, sky: [0.59, 0.72, 0.79] },
  colorGrade: { preset: 'amber', temperature: 0.12, contrast: 1.03, saturation: 1.04 },
});

function blossoms(K, root, x, z, scale) {
  const green = K.mat('#56683C', 0.81), blossom = K.mat('#AD4231', 0.66);
  const stem = K.group(root, x, 0.14*scale, z);
  stem.scale.setScalar(scale);
  for (let j = 0; j < 13; j++) {
    const a = j*2.4, r = 0.055+0.042*Math.sin(a*4)**2;
    const cx = Math.cos(a)*r, cz = Math.sin(a)*r;
    const h = 0.12+0.088*Math.cos(2*a)**2;
    K.rod(stem, green, [0, 0, 0], [cx, h, cz], 0.003, 6);
    const blade = K.egg(stem, green, cx, h-0.04, cz, 0.031, 0.017, 0.047, 10);
    blade.rotation.set(0.23, a, 0.65);
    for (let k = 0; k < 5; k++) {
      const b = k*Math.PI*0.4;
      K.egg(stem, blossom, cx+0.015*Math.cos(b), h+0.022*(k%2), cz+0.015*Math.sin(b), 0.014, 0.016, 0.014, 8);
    }
  }
}

function fittings(K, launch) {
  const canvas = K.mat('#E7DFCA', 0.78);
  const line = K.mat('#806044', 0.81);
  for (const z of [-1.75, -0.61, 0.25]) {
    K.pipe(launch, line, [[-0.81, 0.69, z], [-0.87, 0.77, z], [-0.92, 0.67, z], [-0.922, 0.6, z]], 0.008);
    K.egg(launch, canvas, -0.922, 0.488, z, 0.074, 0.164, 0.074, 18);
    K.ring(launch, K.m.ironGall, -0.922, 0.549, z, 0.069, 0.006, 20);
  }
}

function courtyard(K, root) {
  const m = K.m;
  const plaster = K.mat('#DFCCA9', 0.94);
  K.boxOn(root, m.ashlar, 0, -2.7, 3.4, 21, 2.59, 11);
  for (let i = -7; i <= 7; i++) for (let j = 0; j < 10; j++) {
    const stone = j === 6 ? m.sandstone : m.travertine;
    const p = K.roundedBox(root, stone, 1.06*i + (j%2)*0.53, -0.055, -1.735+j*0.73, 1.056, 0.11, 0.726, { radius: 0.008, segments: 1 });
    K.applyAssemblyUVs(p, root);
  }
  createTimberShopfront(K, root, { x: -3.48, z: 1.43, yaw: Math.PI/2 });
  K.boxOn(root, plaster, -4.85, 0, 1.4, 1.66, 3.72, 5.88);
  K.boxOn(root, m.terracotta, -4.82, 3.72, 1.4, 1.86, 0.19, 6.08);
  K.boxOn(root, plaster, -1.97, 0, -1.31, 4.1, 3.46, 0.68);
  K.boxOn(root, m.sandstone, -1.97, 3.46, -1.31, 4.1, 0.13, 0.8);
  K.boxOn(root, m.terracotta, -1.97, 3.59, -1.31, 4.1, 0.18, 0.93);
  createCourtyardArcade(K, root, { x: 4.56, z: -1.31, bays: 3 });
  const fountain = createWallFountain(K, root, { x: -1.48, z: -0.97 });
  fountain.userData.api.setFlow(0.8);
  const jet = fountain.getObjectByName('stream');
  jet.material = K.mat('#9DCDCF', 0.16, 0.04, { transparent: true, opacity: 0.82, depthWrite: false });
  createBotanicalTree(K, root, { species: 'olive', x: 5.31, z: 0.78, height: 3.4, spread: 1.68, seed: 73 });
  for (const [x, z, scale, kind] of [[-2.82, 3.19, 2.5, 'olive'], [-2.51, 3.5, 1.55, 'fern'], [-2.53, -0.37, 1.85, 'fern'], [-0.33, -0.43, 1.64, 'olive'], [4.72, 1.19, 1.72, 'fern']])
    createPottedBotanical(K, root, { x, z, kind, scale, seed: Math.round(100*scale)});
  blossoms(K, root, -2.51, 3.5, 1.55);
  blossoms(K, root, -2.53, -0.37, 1.85);
  blossoms(K, root, 4.72, 1.19, 1.72);
  return fountain;
}

function breakwater(K, root) {
  // A distant stepped sea wall leaves a clear skyline above the swell.
  const hill = new T.MeshBasicMaterial({ color: '#789499' });
  for (let i = 0; i < 8; i++) {
    const x = -9.1+i*1.08;
    K.egg(root, hill, x, -1.12, -18.1, 2.6, 0.88+0.61*Math.cos(i*0.52), 1.05, 18);
  }
  const chalk = K.mat('#D7D3BA', 0.9);
  const clay = K.mat('#964B33', 0.8);
  const stone = K.mat('#646B66', 0.95);
  const g = K.group(root, -4.63, -0.52, -9.3);
  g.scale.setScalar(0.53);
  for (let i = 0; i < 23; i++) {
    const r = 0.47 + 0.19*Math.cos(i*3.1);
    K.egg(g, stone, -0.7-i*0.49, -0.47, Math.sin(i*2.51)*0.23, 0.68, r, 0.74, 9);
  }
  K.cylOn(g, stone, 0, -1, 0, 1.24, 1.06, 24, 0.97);
  K.cylOn(g, chalk, 0, 0.06, 0, 0.51, 1.38, 32, 0.37);
  K.cylOn(g, clay, 0, 1.44, 0, 0.39, 0.18, 32);
  K.cylOn(g, K.m.gasGlow, 0, 1.62, 0, 0.238, 0.43, 12);
  K.cylOn(g, clay, 0, 2.05, 0, 0.35, 0.21, 12, 0.03);
  for (let i = 0; i < 6; i++) K.cylOn(g, K.m.castIron, 0.24*Math.cos(i*Math.PI/3), 1.62, 0.24*Math.sin(i*Math.PI/3), 0.018, 0.43);
}

// Fit a local plane to symmetric samples along both chines. A smooth
// crest allowance keeps the water below the open cockpit floor at 0.26 m.
function afloat(launch, sea, t) {
  const x = -1.95 + 0.14*Math.sin(0.54*t), z = -7.2 + 0.12*Math.cos(0.69*t);
  const yaw = 0.94 + 0.04*Math.sin(0.8*t);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const wave = (u, v) => sea.userData.api.heightAt(x + u*c + v*s - sea.position.x, z - u*s + v*c - sea.position.z);
  let sum = 0, roll = 0, pitch = 0, xx = 0, zz = 0;
  for (const u of [-0.48, 0.48]) for (const v of [-2, -1, 0, 1, 2]) {
    const h = wave(u, v);
    sum += h;
    roll += u*h;
    pitch += v*h;
    xx += u*u;
    zz += v*v;
  }
  const a = roll/xx, b = pitch/zz;
  // Exponential mean over the cockpit, with a 9.5 mm falloff from each crest.
  const sharpness = 105;
  let crest = 0, count = 0;
  for (let i = -12; i <= 8; i++) for (const u of [-0.57, -0.28, 0, 0.28, 0.57]) {
    const v = i*0.2;
    crest += Math.exp(sharpness * (wave(u, v) - a*u - b*v));
    count++;
  }
  const y = Math.max(sum/10 - 0.23, Math.log(crest/count)/sharpness - 0.198);
  launch.rotation.set(-Math.atan(b), yaw, Math.atan(a), 'YXZ');
  launch.position.set(x, sea.position.y+y, z);
}

export function createScene({ width = 1280, height = 720, fps = 60 }={}) {
  const theme = createTheme('night_study', { outline: { opacity: 0.09 }});
  const K = createAtelier(theme, { pbr: true });
  const root = new T.Group();
  const quay = K.group(root);
  const fountain = courtyard(K, quay);
  breakwater(K, root);
  const sea = createSeaSurface(K, root, { name: 'Harbour', width: 36, length: 26, cell: 0.129, z: -4.3, y: -0.58,
    roughness: 0.275, wind: 3.65, toward: 42, swell: { height: 0.105, wavelength: 7.3, toward: 14 }, seed: 53,
    colors: { deep: '#0E4455', shallow: '#64AFA5' } });
  const launch = createHarborLaunch(K, root, { name: 'Morning Star' });
  fittings(K, launch);
  K.applyShadowDefaults(root);
  const sun = composeLighting('archivalDaylight', {
    key: { color: [1, 0.86, 0.67], intensity: 3.55, dir: [0.7, 0.77, 0.48] },
    fill: { color: [0.84, 0.93, 1], intensity: 0.072, dir: [-0.073, 0.25, -0.93] },
    hemi: { sky: [0.72, 0.89, 1], ground: [0.51, 0.43, 0.31], intensity: 1.36 },
    keyShadow: { angularSize: 0.035, intensity: 0.91 }, shadowSpan: 8,
  });
  const view = (target, azimuth, elevation, h, distance) => ({
    target, azimuth, elevation, halfHeight: Math.max(h, 1.55*h*height/width), distance, ccMatte: 0,
  });
  const frame = s => Math.round(s*fps);
  const shots = [
    { type: 'glide', start: 0, end: frame(5), from: view([0, 1.46, 0.72], 38, 11, 2.8, 16), to: view([0.18, 1.47, 0.54], 31, 9, 2.58, 16) },
    { type: 'glide', start: frame(5), end: frame(10), transition: 'cut', from: view([-2.1, 0.22, -7.2], 0, 10, 2.09, 16), to: view([-1.94, 0.21, -7.2], 0, 10.5, 1.94, 16) },
  ];
  const director = createDirector({
    theme, width, height, fps, lighting: { softShadows: true, shadowMapSize: 2048, shadowMapping: { stable: true, contactGap: 0.62 }},
    worlds: [{
      name: 'port', root, lighting: () => sun,
      update({ tLocal }) {
        // Cut to the water side of the quay without clipping near waves.
        quay.visible = tLocal < frame(5) / fps;
        sea.userData.api.update(tLocal);
        afloat(launch, sea, tLocal);
      },
    }],
    segments: [{ world: 'port', start: 0, end: frame(10), shots }],
  });
  director.scene.background.set('#AFCDD8');
  return { director, sea, launch, fountain };
}
