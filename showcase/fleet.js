/** Passenger craft, working ships and a timber landing in independent metre-scale worlds. */
import { buildLanding } from './landing.js';
import { core, kinematics as D, library as L } from '../src/index.js';

export const picture = Object.freeze({
  ambientOcclusion: 'fine',
  colorGrade: { preset: 'amber', temperature: -0.08, saturation: 1.09 },
});

function lighting(size) {
  return core.composeLighting('archivalDaylight', {
    key: { color: [1, 0.91, 0.78], intensity: 3.35, dir: [0.66, 0.87, 0.59] },
    hemi: { sky: [0.72, 0.87, 1], ground: [0.58, 0.53, 0.45], intensity: 1.28 },
    fill: { intensity: 0.52, dir: [-0.7, 0.3, -0.8] },
    shadowSpan: size, keyShadow: { angularSize: 0.05, intensity: 0.85 },
  });
}

function underway(K, variant) {
  const root = K.group();
  const build = variant === L.KUCUKSU.variant ? L.createDoubleEndedFerry
    : L.ISTANBUL_FERRIES[variant] ? L.createIstanbulFerry : L.createShip;
  const vessel = build(K, root, { variant, name: variant });
  const { length, beam, cruiseSpeed } = vessel.userData.info;
  const size = Math.max(length, beam * 3.2);
  const ocean = length > 100;
  const sea = L.createSeaSurface(K, root, {
    preset: ocean ? 'ocean' : 'harbour', depth: Math.max(12, size / 6),
    width: size * 3.25, length: size * 4.2, cell: size / 57,
    colors: { deep: '#0F4955', shallow: '#558C95' },
  });
  const speed = Math.min(cruiseSpeed * 0.82, size * 0.21);
  const elapsed = Math.max(12, 1.45 * size / speed);
  const plan = D.planVoyage(vessel, { sea, startYaw: Math.PI / 2,
    startX: -speed * (elapsed + 2), segments: [{ duration: elapsed + 5, fromSpeed: speed }] });
  const wake = L.createShipWake(K, root, plan);
  K.applyShadowDefaults(root);
  const light = lighting(size * 0.86);
  const focus = [0, size * (ocean ? 0.084 : 0.113), 0];
  return { root, name: variant, plan, vessel, sea, wake, lighting: () => light,
    views: [[focus, 38, 18, size * 0.31], [focus, 17, 12, size * 0.335]],
    follow: () => vessel.position.x,
    update({ tLocal }) {
      const t = tLocal + elapsed;
      sea.userData.api.update(t);
      plan.apply(t);
      wake.userData.api.update(t);
      vessel.userData.api.setFlagTime?.(t, speed+3.6);
      vessel.userData.api.setFlagYaw?.(0.12 + 0.11 * Math.sin(t * 2.8));
    } };
}

function avenue(K) {
  const street = K.group();
  const asphalt = K.mat('#54595C', 0.88), paint = K.mat('#E2DBBE', 0.69);
  K.box(street, asphalt, 0, -0.08, 0, 90, 0.16, 12);
  for (const side of [-1, 1]) {
    K.box(street, K.m.ashlar, 0, -0.049, side * 18, 90, 0.31, 24);
    for (let i = -18; i <= 18; i++) {
      K.roundedBox(street, K.m.sandstone, i*2, 0.064, side*6.02, 1.994, 0.17, 0.305, { radius: .014, segments: 1 });
      K.box(street, paint, i * 5, 0.001, side * 1.94, 2.55, 0.002, 0.095);
      for (let j = 0; j < 7; j++) {
        const tile = K.roundedBox(street, (i+j)%5 ? K.m.travertine : K.m.sandstone,
          i*2 + (j%2), 0.124, side*(6.51+j*.68), 1.988, .043, .669, { radius: .007, segments: 1 });
        K.applyAssemblyUVs(tile, street);
      }
    }
  }
  K.box(street, K.m.ashlar, 0, 3.97, -13.6, 79, 8, 4);
  for (let i = -2; i <= 2; i++) {
    const x = i * 14.56;
    L.createCourtyardArcade(K, street, { x, y: .145, z: -9.8, bays: 5 });
    K.box(street, K.mat(i%2 ? '#DAAD82' : '#D8C59E', .9), x, 6.29, -10.54, 14.56, 4.79, 1.55);
    K.box(street, K.m.terracotta, x, 3.934, -10.5, 14.56, .186, 2.23);
    for (let j = -2; j <= 2; j++) {
      const u = x + 2.8 * j;
      K.box(street, K.m.walnut, u, 5.69, -9.696, 1.39, 2.17, .149);
      for (const k of [-1,1]) K.box(street, K.m.flutedGlass, u+k*.321, 5.69, -9.615, .561, 1.98, .047);
      K.box(street, K.m.travertine, u, 4.59, -9.635, 1.59, .138, .49);
    }
  }
  for (let i = -5; i <= 5; i++) {
    const x = 5.62*i + 1.18;
    K.roundedBox(street, K.m.ironGall, x, .151, -7.36, 1.41, .024, 1.22);
    for (let j = -4; j <= 4; j++) {
      K.box(street, K.m.castIron, x + j*.138, .166, -7.36, .07, .012, 1.18);
    }
    L.createBotanicalTree(K, street, { species: i%3 ? 'olive' : 'oak', x, z: -7.36, y: .16,
      height: 4.7 + .44*Math.cos(i*13.6), spread: 2.04, seed: 365 + i, planter: false });
  }
  K.bakeStaticGroup(street);
  K.applyShadowDefaults(street);
  return street;
}

function traffic(K, close = false) {
  const root = K.group();
  const trips = ['city_hatch', 'dolmus', 'istanbul_taxi'].map((variant, i) => {
    const speed = 4.12 + 0.34 * i;
    const v = L.createRoadTransport(K, root, { variant, x: (1 - i) * 4.5 - speed * 2, z: (i - 1) * 3.86, yaw: Math.PI / 2 });
    return L.planRoadTrip(v, { segments: [{ fromSpeed: speed, duration: 4.1 }] });
  });
  K.applyShadowDefaults(root);
  const light = lighting(close ? 8 : 15);
  return { root, name: close ? 'Taxi' : 'Avenue', trips, lighting: () => light,
    views: close ? [[[0, .78, 3.86], 53, 8, 1.71], [[0, .76, 3.86], 29, 11, 1.62]]
      : [[[0, 1.05, 0], 42, 23, 5.5], [[0, 1.05, 0], 29, 11, 5.06]],
    follow: t => trips[close ? 2 : 1].sample(t).x,
    update({ tLocal }) { for (const trip of trips) trip.apply(tLocal); } };
}

function transit(K,variant) {
  const root = K.group();
  const length = L.IETT_BUSES[variant].length;
  const long = variant === 'articulated', stop = variant === 'solo';
  const bus = L.createIETTBus(K,root,{variant,yaw:Math.PI/2-(long ? .25 : 0),z:stop ? 4.45 : 0,x:-6});
  const plan = L.planBusTrip(bus,{boarding:stop,curvature:long ? .034 : 0,segments:stop
    ? [{duration:2.8,fromSpeed:3.1,toSpeed:0}] : [{duration:5,fromSpeed:4.21}]});
  const h = Math.max(3.21,length*.327);
  const light = lighting(Math.max(11,length));
  K.applyShadowDefaults(root);
  const time = t=>stop ? t+1.87 : t;
  const views = [[[0,1.55,bus.position.z],long ? 24 : 48,long ? 24 : 13,h],
    [[0,1.46,bus.position.z],long ? 39 : 22,long ? 18 : 9,h]];
  return {root,name:variant,bus,plan,views,lighting:()=>light,
    follow:()=>bus.position.x, update:({tLocal})=>plan.apply(time(tLocal))};
}

export function createScene({ width = 1440, height = 810, fps = 60, shadows = true } = {}) {
  const theme = core.createTheme('night_study', { outline: { opacity: 0 } });
  const K = core.createAtelier(theme, { pbr: true });
  const worlds = ['pasabahce', 'barisManco', 'denizTaksi', 'harbour_tug', 'expedition', 'ocean_cruise']
    .map(variant => underway(K, variant));
  worlds.push(buildLanding(K, fps), traffic(K), underway(K, 'kucuksu'), traffic(K, true));
  const street = avenue(K);
  for (const variant of Object.keys(L.IETT_BUSES)) worlds.push(transit(K,variant));
  const frames = Math.round(4 * fps);
  function view([target, azimuth, elevation, h]) {
    return { target: [...target], azimuth, elevation, halfHeight: h * Math.max(1, 1.74 * height / width),
      distance: h * 8, near: h * 0.1, far: h * 22, ccMatte: 0 };
  }
  const segments = worlds.map((world, i) => {
    const { name, views, follow, update } = world;
    const start = i * frames, end = start + frames;
    const from = view(views[0]), to = view(views[1]);
    if (world.distance) from.distance = to.distance = world.distance;
    // Track translation exactly. Only the orbit and focal size should ease.
    if (follow) world.update = ctx => {
      if ((world.bus || world.trips) && street.parent !== world.root) world.root.add(street);
      update(ctx);
      from.target[0] = to.target[0] = follow(ctx.tLocal);
      if (world.bus) from.target[2] = to.target[2] = world.bus.position.z;
    };
    return { world: name, start, end, transition: 'cut',
      shots: [{ type: 'glide', start, end, from, to }] };
  });
  const director = core.createDirector({ theme, width, height, fps, shadows, worlds, segments,
    lighting: { softShadows: true, shadowMapSize: 2048, shadowMapping: { stable: true, contactGap: .56 } } });
  director.scene.background.set('#B8CED2');
  return { director, worlds, segments, fps, frames, totalFrames: frames * worlds.length };
}

export default createScene;
