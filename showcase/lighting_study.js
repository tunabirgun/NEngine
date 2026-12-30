/** A tabletop in a loggia. All surfaces, geometry and reflections are local. */
import { CatmullRomCurve3, Group, Vector3 } from '../src/core/three.js';
import {
  composeLighting, createAtelier, createDirector, createPBRMaterial, createStudioEnvironment, createTheme,
} from '../src/core/index.js';

export const picture = Object.freeze({
  ambientOcclusion: 'fine',
  scattering: { preset: 'valley', start: 0.42, visibility: 105, scaleHeight: 1.35 },
  colorGrade: { preset: 'amber', temperature: 0.17, contrast: 1.09 },
});

// Subdivide only the clay walls. Keep the foot, lip and inner rim crisp.
function clayWall(points) {
  const curve = new CatmullRomCurve3(points.map(([r,y]) => new Vector3(r, y, 0)));
  return curve.getPoints(6 * (points.length - 1)).map(p => [p.x, p.y]);
}

export function createScene({ width = 1200, height = 800, fps = 60, shadows = true, pbr = true } = {}) {
  const theme = createTheme('night_study', { outline: { opacity: 0 } });
  const K = createAtelier(theme, { pbr });
  const { m, lathe, ring, roundedBox, cylOn, egg, pipe } = K;
  const room = new Group();
  const finish = (name, color) => pbr ? createPBRMaterial(name, { color }) : K.mat(color, 0.72);
  const celadon = finish('porcelain', '#286962');
  const binding = finish('leather', '#72332B');
  const page = K.mat('#E7D3A8', 0.95);
  const stucco = K.mat('#CEC0A3', 0.91);
  const herb = K.mat('#58643C', 0.75);
  const leaf = K.mat('#879464', 0.78);
  const berry = K.mat('#D96816', 0.53);
  function blade(parent, material, x, y, z, length, width) {
    const mesh = egg(parent, material, x, y, z, width, length, 0.002, 18);
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / length;
      pos.setX(i, pos.getX(i) * Math.sqrt(Math.max(0, 1 - t*t)));
      pos.setZ(i, pos.getZ(i) + 0.004 * t*t + Math.abs(pos.getX(i)) * 0.25);
    }
    mesh.geometry.computeVertexNormals();
    return mesh;
  }

  // A deep row of paired columns behind the near, shaded reveal.
  K.box(room, stucco, -1.33, 0.4, -0.67, 1.58, 3, 0.19);
  K.box(room, m.ashlar, 0, -0.4, -0.8, 6, 0.96, 0.32);
  K.box(room, m.marble, 0, 0.095, -0.8, 6, 0.032, 0.375);
  for (let row = 0; row < 4; row++) {
    const z = -1.1 - row * 2.1;
    for (let i = -3; i <= 3; i++) {
      const x = 0.52 + 0.94 * i + 0.09 * row;
      cylOn(room, stucco, x, -0.45, z, 0.09, 2, 48, 0.074);
      cylOn(room, m.ashlar, x, -0.32, z, 0.114, 0.32, 48);
      cylOn(room, m.ashlar, x, 0, z, 0.1, 0.04, 48);
    }
    K.box(room, m.ashlar, 0, -0.65, z, 8, 0.77, 0.42);
  }
  K.box(room, K.mat('#426157', 0.9), 0, -1, -10, 20, 8, 0.6);
  roundedBox(room, m.oak, 0, -0.034, 0, 1.94, 0.068, 0.89, { radius: 0.009 });
  roundedBox(room, m.walnut, 0, -0.141, 0, 1.85, 0.146, 0.82);
  roundedBox(room, m.brass, 0, -0.086, 0.412, 1.84, 0.004, 0.004);

  // Celadon vase with a rolled lip and splayed olive stems.
  const x0 = -0.285, z0 = -0.112;
  lathe(room, celadon, [[0,0],[0.078,0],[0.079,0.009],...clayWall([[0.074,0.014],[0.101,0.055],
    [0.12,0.11],[0.125,0.15],[0.121,0.19],[0.11,0.223],[0.088,0.251],[0.053,0.281],
    [0.046,0.303],[0.046,0.351],[0.054,0.361]]),[0.053,0.366],[0.045,0.366],[0.04,0.35],
    [0.039,0.3],[0.045,0.273],[0.098,0.22],[0.112,0.15],[0.068,0.02],[0,0.02]], x0, 0, z0, 96);
  ring(room, m.brass, x0, 0.363, z0, 0.054, 0.0025, 72);
  for (const [b, dx, dy, dz] of [[0,-0.2,0.21,0],[1,0.145,0.31,0.015],[2,0.24,0.145,0.06],[3,-0.06,0.29,-0.08]]) {
    const point = t => [x0 + dx * t * t, 0.332 + dy * t, z0 + dz * t];
    pipe(room, herb, [0,0.25,0.5,0.75,1].map(point), 0.002, 8);
    for (let j = 1; j <= 10; j++) {
      const t = 0.16 + j * 0.083;
      const [x,y,z] = point(t);
      const a = (j % 2 ? 1 : -1) * (0.88 + 0.34 * Math.sin(b * 4 + j)) + dx;
      const r = 0.039 - 0.014 * t;
      const sprig = blade(room, j % 3 ? herb : leaf, x, y, z, r, 0.009);
      sprig.geometry.translate(0, r, -0.004);
      sprig.rotation.set(0.32 * Math.cos(j), 0.6 * Math.sin(j), -a);
      if ((b+j) % 4 === 0) egg(room, berry, x, y, z+0.006, 0.009, 0.011, 0.009);
    }
  }

  // Two bound books, gilt spine bands and a polished copper tea caddy.
  function book(w, depth, bottom, h, a, cover) {
    const g = new Group();
    room.add(g);
    g.position.set(0.17, bottom, -0.09);
    g.rotation.y = a;
    for (const y of [0.0025, h-0.0025]) roundedBox(g, cover, 0, y, 0, w, 0.005, depth);
    roundedBox(g, page, 0, h/2, 0, w-0.013, h-0.01, depth-0.014);
    roundedBox(g, cover, 0, h/2, depth/2-0.006, w, h, 0.015, { radius: 0.007 });
    for (const side of [-1,1]) for (const inset of [0.026,0.033,0.064])
      roundedBox(g, m.gold, side*(w/2-inset), h/2, depth/2+0.002, 0.002, h-0.003, 0.0012);
  }
  book(0.398, 0.248, 0, 0.059, -0.09, binding);
  book(0.36, 0.227, 0.059, 0.042, 0.065, m.walnut);
  const tx = 0.2, tz = -0.1;
  lathe(room, m.copper, [[0,0],[0.069,0],[0.077,0.006],[0.079,0.014],[0.079,0.145],
    [0.075,0.155],[0.06,0.161],[0.06,0.172],[0,0.172]], tx, 0.101, tz, 96);
  for (const y of [0.115,0.235,0.242]) ring(room, m.brass, tx, y, tz, 0.079, 0.0017, 80);
  cylOn(room, m.brass, tx, 0.273, tz, 0.067, 0.012, 80);
  egg(room, m.ebony, tx, 0.295, tz, 0.016, 0.013, 0.016, 32);

  // Porcelain cup and saucer, real wall thickness and a separate liquid surface.
  const cx = -0.043, cz = 0.2;
  lathe(room, m.porcelain, [[0,0],[0.055,0],[0.108,0.013],[0.112,0.018],[0.107,0.02],[0.06,0.007],[0,0.007]],cx,0,cz,80);
  lathe(room, m.porcelain, [[0,0],[0.034,0],...clayWall([[0.036,0.008],[0.048,0.017],[0.057,0.033],
    [0.061,0.055],[0.063,0.095]]),[0.059,0.095],[0.056,0.053],[0.051,0.032],[0.033,0.014],[0,0.014]],cx,0.007,cz,80);
  ring(room, m.brass, cx, 0.102, cz, 0.061, 0.0017, 80);
  for (const y of [0.087,0.092]) ring(room, celadon, cx, y, cz, 0.062, 0.0012, 80);
  pipe(room, m.porcelain, [[0.059,0.086],[0.088,0.086],[0.094,0.07],[0.08,0.048],[0.053,0.037]]
    .map(([x,y]) => [cx+x,y,cz]), 0.005, 14);
  cylOn(room, K.mat('#542713', 0.15), cx, 0.086, cz, 0.058, 0.001, 80);
  for (let i = 0; i < 2; i++) {
    const x = 0.37 + i*0.108, z = 0.173 - i*0.065;
    egg(room, berry, x, 0.058, z, 0.065, 0.058, 0.064, 48);
    egg(room, herb, x, 0.115, z, 0.008, 0.003, 0.008);
    const sprig = blade(room, leaf, x, 0.115, z, 0.034, 0.014);
    sprig.geometry.translate(0, 0.034, -0.004);
    sprig.rotation.set(0.16, 0.63, 1.27 - i * 0.18);
  }
  K.applyShadowDefaults(room);
  const light = composeLighting('archivalDaylight', {
    hemi: { intensity: 0.42 }, key: { color: [1,0.86,0.66], intensity: 3.5, dir: [-0.8,0.9,0.38] },
    fill: { intensity: 0.34 }, shadowSpan: 1.48, keyShadow: { angularSize: 0.065, intensity: 0.94 },
  });
  const view = { target: [0,0.281,0], azimuth: 11, elevation: 15, halfHeight: Math.max(0.479, 0.66*height/width), distance: 8, ccMatte: 0 };
  const director = createDirector({
    theme, width, height, fps, shadows,
    lighting: { softShadows: true, shadowMapSize: 2048,
      shadowMapping: { stable: true, contactGap: 0.22, keyNormalBias: 0.0016, keyBias: -0.000035 } },
    worlds: [{ name: 'loggia', root: room, lighting: () => light, update() {} }],
    segments: [{ world: 'loggia', start: 0, end: 120, shots: [{ type: 'hold', start: 0, end: 120, from: view, to: view }] }],
  });
  if (pbr) {
    director.scene.environment = createStudioEnvironment();
    director.scene.environmentIntensity = 0.67;
  }
  return { director };
}
