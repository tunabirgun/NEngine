/** Rıhtım Caddesi east of the pier. Front planes face +Z and the pavement is at y = 0. */
import {
  archRing, bar, blockOn, concat, emit, loft, openingCurve, plate, profileX, scatter, slab,
  shell, turned, wallPieces,
} from './arch/geometry.js';
import { createRoof } from './arch/edges.js';
import { createFlag } from './flags.js';
import { starPath } from './joinery.js';
import { createStoneCraftTexture, STONE_STYLES } from './surface_craft.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { fitText } from './streetscape/lettering.js';
import { ellipse, move, rectPath, rgb } from './streetscape/raster.js';

const sides = [-1, 1];
const halfPi = Math.PI / 2;
const series = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));

function finishes(K) {
  const paint = (name, color, roughness = 0.8, metalness = 0.02, opts = {}) =>
    K.mat(color, roughness, metalness, { name: 'rihtim.' + name, ...opts });
  // Keep the local limewash colours while retaining the stone's mineral variation.
  const masonry = (name, color, style = 'aged_plaster') => {
    const { map, bumpMap, bumpScale, roughnessMap } = createStoneCraftTexture(style,
      { tile: style === 'aged_plaster' ? [3.8, 3.8] : [1.88, 1.644] });
    const base = new K.T.Color(...STONE_STYLES[style].base.map(v => v / 255)).convertSRGBToLinear();
    const tint = new K.T.Color(color).multiply(new K.T.Color(1 / base.r, 1 / base.g, 1 / base.b));
    return paint(name, tint, 1, 0, { map, bumpMap, bumpScale, roughnessMap });
  };
  const glass = (name, color, opacity) => paint(name, color, 0.14, 0.13,
    { transparent: true, opacity, depthWrite: false });
  const linen = (name, color) => paint(name, color, 0.91, 0, { bumpMap: K.tex.linen, bumpScale: 0.001 });
  return {
    peach: masonry('peach', '#E7AD84'), white: paint('whitewash', '#F4F2E8'),
    cream: masonry('cream', '#E7DAC2'), stone: K.m.travertine,
    limestone: masonry('limestone', '#E0DCD2', 'carved_limestone'), shell: paint('shell', '#F1EADB'),
    tile: K.m.terracotta, ridge: paint('hipTile', '#BB7051'),
    brown: paint('oxide', '#8F5742'), wood: paint('joinery', '#55362B', 0.42, 0, { bumpMap: K.tex.walnut, bumpScale: 0.002 }),
    iron: paint('iron', '#282930', 0.45, 0.43), brass: K.m.brass,
    silver: paint('aluminium', '#C3CBCD', 0.3, 0.55), dark: paint('interior', '#242A31', 0.32, 0.11),
    pane: glass('sashGlass', '#83ABBA', 0.21), sky: glass('sky', '#AFCBD0', 0.29),
    blue: paint('enamel', '#24486A', 0.25, 0.19), green: linen('awning', '#184539'),
    drapes: [linen('muslin', '#E8E1CF'), linen('duckEgg', '#8EAEAA'), linen('flax', '#CBAC83')],
    cool: paint('office', '#858D89'), sage: paint('sage', '#657873'),
    warm: paint('lamplitPlaster', '#C8A27A', 0.91, 0, { emissive: '#FFB668', emissiveIntensity: 0.42 }),
    opal: paint('opal', '#FFF0C9', 0.32, 0, { emissive: '#FFD38B', emissiveIntensity: 1.65 }),
    leaf: paint('laurel', '#314932'), olive: paint('palm', '#60703B'), tips: paint('palmTips', '#829050'),
  };
}

// One course per storey leaves full-depth jambs around the recessed joinery.
function course(K, g, mat, width, bottom, top, openings, depth = 0.36) {
  const cuts = openings.map(o => ({ ...o, y: o.y - bottom }));
  for (const part of wallPieces({ width, height: top - bottom, thickness: depth, openings: cuts })) {
    emit(K, g, mat, part, { y: bottom, name: 'masonry' });
  }
}

// Folded linen hangs just behind the sash. The tie narrows the folds at hand height.
function curtains({ K, m }, room, w, h, seed, clinic) {
  const half = clinic && seed < 0.58;
  const top = h * (half ? 0.54 : 0.98);
  const fabric = m.drapes[clinic ? 0 : Math.floor(seed * m.drapes.length)];
  K.box(room, m.brass, 0, top, -0.47, w, 0.023, 0.022);
  for (const d of sides) {
    const reach = half ? 0.49 : 0.17 + 0.29 * scatter(seed,d);
    const folds = Math.max(2, Math.round(w * reach / 0.115));
    const face = thickness => (u,v) => {
      const gather = half ? 1 : 1 - 0.48 * Math.sin(Math.PI * v ** 0.7);
      const wave = Math.sin(2 * Math.PI * folds * u + 0.55 * v);
      return [d*w*(0.5 - reach*u*gather), top*v + (0.068+0.019*wave)*(1-v),
        -0.47 + thickness + 0.034 * wave * gather];
    };
    emit(K, room, fabric, shell(4*folds, 4, face(-0.005), face(0.005)), { name: 'pleatedCurtain' });
  }
}

// Two small framed ferry prints share the street atlas.
function harbourPrint(atlas, dusk) {
  return atlas.face(1, 0.6, s => {
    s.each(() => dusk ? [225,180,132] : [182,199,192]);
    s.fill(ellipse(dusk ? 0.73 : 0.26, 0.19, 0.082), '#F3E0AD');
    const shore = series(21, i => [i/20, 0.25+0.05*Math.sin(i/4)+0.044*scatter(i,dusk)]);
    s.fill([[...shore,[1,0.42],[0,0.42]]], dusk ? '#836065' : '#647F7A');
    s.fill(rectPath(0,0.375,1,0.225), dusk ? '#425768' : '#407087');
    const x = dusk ? 0.17 : 0.36;
    s.fill([[[x,0.398],[x+0.53,0.398],[x+0.45,0.461],[x+0.07,0.461]]], '#25353C');
    s.fill(rectPath(x+0.064,0.319,0.399,0.077),'#F8E2BB');
    s.fill(rectPath(x+0.21,0.225,0.06,0.094),'#94382A');
    for (let i = 0; i < 7; i++) s.fill(rectPath(x+0.084+i*0.052,0.339,0.03,0.024),'#323A40');
    for (let i = 0; i < 9; i++) s.fill(rectPath(0.9*scatter(i,8),0.47+0.11*scatter(i,9),0.105,0.009),'#D6C9AA');
  }, { ppm: 144 });
}

function roomBehind(ctx, g, o, { depth = 1.64, clinic = false, entrance = false, blinds = false } = {}) {
  const { K, m, atlas } = ctx;
  const { x, y, w, h } = o;
  const room = K.group(g, x, y);
  const seed = scatter(x, y, g.position.x, g.position.z, g.rotation.y);
  const lit = seed < (entrance ? 0.7 : 0.29) || (entrance && w > 2.5);
  const side = scatter(seed, 1) < 0.5 ? -1 : 1;
  const back = -depth, wall = lit ? m.warm : seed < 0.6 ? m.cool : m.sage;
  const span = w + 0.14, run = depth - 0.3;
  K.boxOn(room, wall, 0, 0, back-0.032, span, h+0.04, 0.064).name = 'roomBack';
  for (const d of sides) K.boxOn(room, wall, d*span/2, 0, back+run/2, 0.055, h+0.04, run);
  K.boxOn(room, m.wood, 0, -Math.min(y,0.042), back+run/2, span, 0.042, run);
  K.box(room, wall, 0, h+0.02, back+run/2, span, 0.04, run);
  K.boxOn(room, m.wood, 0, 0, back+0.023, span, h*0.22, 0.046);
  K.box(room, m.brown, 0, h*0.22, back+0.046, span, 0.042, 0.065);

  if (lit) {
    const u = -side * w * 0.112, drop = Math.min(0.76, h * 0.23);
    K.box(room, m.iron, u, h-drop/2, back*0.7, 0.017, drop, 0.017);
    K.cyl(room, m.brass, u, h-drop, back*0.7, 0.167, 0.121, 10, 0.058);
    K.egg(room, m.opal, u, h-drop-0.068, back*0.7, 0.114, 0.079, 0.114, 8).name = 'pendant';
  }

  if (seed < 0.46 || (entrance && side > 0)) {
    // A shallow records cabinet with uneven runs of cloth-bound ledgers.
    const u = side*w*0.245, width = w*0.46, top = Math.min(1.71, h*0.66);
    K.boxOn(room, m.wood, u, 0, back+0.036, width, top, 0.07);
    for (const d of sides) K.boxOn(room, m.wood, u+d*(width/2-0.018), 0, back+0.15, 0.036, top, 0.3);
    for (let row = 0; row < 3; row++) {
      const v = top-row*0.362;
      K.box(room, m.wood, u, v, back+0.153, width, 0.038, 0.306);
      if (!row) continue;
      const count = Math.floor((width-0.09)/0.092 * (0.56 + 0.42 * scatter(seed,row)));
      for (let i = 0; i < count; i++) {
        const tone = ['#8F4C37','#C39356','#486264','#D7C8A7','#455062'][Math.floor(5*scatter(row,i,seed))];
        const height = 0.21+0.105*scatter(seed,i,row);
        atlas.box(room, tone, u-width/2+0.09+i*0.092, v+0.02+height/2, back+0.18,
          0.084, height, 0.218).name = 'ledger';
      }
    }
  } else {
    const u = side*w*0.107, v = h*0.56;
    K.box(room, m.wood, u, v, back+0.038, w*0.57, 0.67, 0.061);
    K.box(room, m.shell, u, v, back+0.072, w*0.57-0.061, 0.61, 0.012);
    const prints = ctx.prints ??= [harbourPrint(atlas,false), harbourPrint(atlas,true)];
    atlas.box(room, '#D3B289', u, v, back+0.083, w*0.46, 0.48, 0.012,
      { faces: { pz: prints[seed > 0.73 ? 1 : 0] } }).name = 'ferryPrint';
  }
  if (depth < 1) return;
  // Populate the bays opposite the record cases with seating. The desk
  // side alternates so the same window never repeats across a whole floor.
  if(!entrance&&seed<=.46&&w>1.029){
    const x=-side*w*.206, z=-.892;
    const fabric=clinic?m.drapes[1]:m.drapes[Math.floor(3*scatter(seed,22))];
    for(const dx of sides)for(const dz of sides)
      K.boxOn(room,m.wood,x+.181*dx,0,z+.195*dz,.049,.377,.049);
    K.box(room,fabric,x,.415,z,.516,.113,.505).name='waitingChair';
    K.box(room,fabric,x,.69,z-.213,.524,.521,.106).rotation.x=-.126;
    if(w>1.58){
      const table=x+side*.643;
      K.cylOn(room,m.brass,table,0,z,.037,.558,8);
      K.cylOn(room,m.wood,table,.552,z,.244,.041,14);
      K.box(room,m.shell,table,.616,z,.197,.043,.251).rotation.y=seed;
    }
  }
  if (entrance || seed > 0.46) {
    const desk = -side*w*0.16, high = entrance ? 1.01 : 0.48;
    K.boxOn(room, m.wood, desk, 0, -0.866, w*0.55, high, 0.419);
    K.box(room, m.brown, desk, high, -0.866, w*0.61, 0.07, 0.485);
    K.box(room, m.shell, desk, high+0.071, -0.851, 0.312, 0.074, 0.225).rotation.y = 0.23;
    if(seed<.655&&w>1.36){
      const screenX=desk-side*.152;
      K.box(room,m.iron,screenX,high+.192,-.997,.071,.328,.052);
      K.box(room,m.dark,screenX,high+.377,-.985,.505,.326,.051).name='officeMonitor';
      K.box(room,m.sage,screenX,high+.377,-.952,.456,.27,.013);
    }
    if (seed > 0.69) {
      const u = desk + side*w*0.183;
      K.cylOn(room, m.ridge, u, high+0.035, -0.8, 0.093, 0.198, 9, 0.134);
      for (let j = -1; j <= 1; j++) {
        K.egg(room, j ? m.olive : m.leaf, u+j*0.104, high+0.355, -0.8, 0.079, 0.196, 0.056, 6).rotation.z = -j*0.66;
      }
    }
  }
  if (blinds) {
    const length = h*(0.18+0.48*scatter(seed,3));
    for (let v = 0.04; v < length; v += 0.091) {
      K.box(room, m.drapes[0], 0, h-v, -0.423, w, 0.022, 0.115).rotation.x = 0.64;
    }
    K.box(room, m.wood, 0, h-length, -0.42, w, 0.044, 0.085);
  } else if (!entrance && (clinic || scatter(seed,5) < 0.63)) {
    curtains(ctx, room, w, h-(openingCurve(o)?.rise ?? 0), seed, clinic);
  }
}

function sash(ctx, g, o, frame, glass, opts = {}) {
  const { K } = ctx;
  const { divisions = 2, barWidth = 0.053, z = -0.17, transom = 0.71 } = opts;
  roomBehind(ctx, g, o, opts);
  const { x, y, w, h } = o, curve = openingCurve(o);
  const spring = y + h - (curve?.rise ?? 0), leg = spring - y;
  const bars = [], t = barWidth;
  K.boxOn(g, glass, x, y, z - 0.06, w, leg, 0.048).name = 'glazing';
  if (curve) {
    emit(K, g, glass, plate(curve.points, 0.048), { x, y: spring, z: z - 0.06, name: 'fanlight' });
    emit(K, g, frame, archRing(curve, t, 0.092), { x, y: spring, z, name: 'archedSash' });
  }
  for (let i = 0; i <= divisions; i++) {
    const u = (i / divisions - 0.5) * (w - t), edge = !i || i === divisions;
    let rise = 0;
    if (curve && !edge) {
      const j = curve.points.findIndex(([a]) => a >= u);
      const [a,b] = curve.points[j - 1], [c,d] = curve.points[j];
      rise = b + (d - b) * (u - a) / (c - a);
    }
    bars.push(blockOn(x + u, y, z, t, leg + rise, 0.11));
  }
  for (const v of [y, spring - t, y + leg * transom]) {
    bars.push(blockOn(x, v, z + 0.015, w, t, 0.092));
  }
  emit(K, g, frame, concat(...bars), { name: 'sashBars' });
}

function grille(K, g, mat, x, y, z, w, h, n, rows) {
  const rods = series(n, i => blockOn(x + ((i + 0.5) / n - 0.5) * w, y, z, 0.024, h, 0.03));
  for (const v of rows) rods.push(blockOn(x, y + h * v, z + 0.015, w, 0.032, 0.038));
  emit(K, g, mat, concat(...rods), { name: 'ironwork' });
}

function lettering(sheet, text, x, y, width, cap, ink, face = 'plate') {
  const line = fitText(face, text, width, { cap, tracking: 0.045, limit: 1 });
  sheet.text(move(line.contours, x - line.width / 2, y + line.cap / 2), ink);
}

function raisedLine(atlas, g, text, y, z, width, cap, ink, depth) {
  const line = fitText('plate', text, width, { cap, tracking: 0.045, limit: 1 });
  for (const { contours } of line.glyphs) {
    atlas.cutOut(g, ink, contours, depth, { x: -line.width / 2, y: y - line.cap / 2, z,
      metal: true }).name = 'raisedLetter';
  }
}

function bezel({ K, m }, g, w, h, z) {
  for (const d of sides) {
    K.box(g, m.silver, d * w/2, 0, z, 0.029, h, 0.065);
    K.box(g, m.silver, 0, d * h/2, z, w+0.029, 0.029, 0.065);
    for (const e of sides) {
      K.cyl(g, m.brass, d*(w/2-0.046), e*(h/2-0.044), z, 0.014, 0.026, 8).rotation.x = halfPi;
    }
  }
}

function numberPlate(atlas, g, text, x, y, z) {
  const pz = atlas.face(0.27, 0.2, sheet => {
    sheet.each(() => [157, 48, 44]);
    lettering(sheet, text, 0.135, 0.1, 0.23, 0.13, '#FFFFFF');
  }, { ppm: 400 });
  atlas.box(g, '#953128', x, y, z, 0.27, 0.2, 0.036, { faces: { pz } }).name = text;
}

// Project the enamel artwork onto the clock and seal.
function enamel(atlas, g, geo, face, project, x, y, z) {
  const { position, uv } = geo.attributes;
  for (let i = 0; i < position.count; i++) uv.setXY(i, ...project(position.getX(i), position.getY(i), position.getZ(i)));
  return atlas.piece(g, geo, [[0, position.count, face, false]], 'matte', x, y, z);
}

function flagpole({ K, m }, g, x, z, national) {
  const pole = K.group(g, x, 0, z);
  emit(K, pole, m.silver, turned([[0.124,0],[0.124,0.18],[0.08,0.29],[0.069,0.54],
    [0.055,0.58],[0.034,9.88]], 14), { name: 'flagstaff' });
  K.egg(pole, m.brass, 0, 9.93, 0, 0.082, 0.11, 0.082, 10);
  K.rod(pole, m.silver, [0.066,1.21,0], [0.044,9.8,0], 0.008, 6);
  return createFlag(K, pole, {
    name: national ? 'Türk bayrağı' : 'yellowFlag', variant: national ? 'turkish' : 'plain',
    color: national ? undefined : '#F7C82A', seed: national ? 31 : 32,
    x: -0.041, y: 8.725, yaw: 2.48, width: 1.5, height: 1,
  });
}

function streetClock({ K, m, atlas }, g) {
  const post = K.anchor(g, 'streetClock', -6.46, 0, 2.48);
  emit(K, post, m.iron, turned([[0.17,0],[0.17,0.09],[0.13,0.14],[0.115,0.51],[0.14,0.55],
    [0.14,0.6],[0.073,0.69],[0.062,3.76],[0.098,3.83],[0.098,3.88],[0.055,3.93],[0.013,4.16]], 16));
  for (const y of [0.6, 2.8, 3.76]) K.cyl(post, m.brass, 0, y, 0, 0.101, 0.041, 14);
  const scroll = (points, r) => K.pipe(post, m.iron, points.map(([x,y]) => [x,y,0]), r, 7, false, 36);
  scroll([[0,3.79],[0.38,3.79],[0.97,3.79],[1.19,3.81],[1.24,3.96],[1.15,4.01],[1.1,3.94]], 0.029);
  scroll([[0.19,3.08],[0.12,3.04],[0.07,3.13],[0.18,3.23],[0.34,3.46],[0.53,3.68],
    [0.73,3.72],[0.77,3.61],[0.68,3.61]], 0.022);
  scroll([[0.04,3.75],[0.18,3.67],[0.32,3.73],[0.35,3.89],[0.23,3.96],[0.17,3.89],[0.24,3.83]], 0.018);
  K.box(post, m.iron, 0.92, 3.71, 0, 0.09, 0.19, 0.1);
  const dial = K.anchor(post, 'clockDial', 0.92, 3.25, 0);
  K.cyl(dial, m.iron, 0, 0, 0, 0.404, 0.16, 48).rotation.x = halfPi;
  const face = atlas.face(1, 1, s => {
    s.each(() => [250,242,213]);
    for (let i = 0; i < 60; i++) {
      const a = i * Math.PI / 30, point = r => [0.5 + r * Math.sin(a), 0.5 - r * Math.cos(a)];
      s.line([point(0.475), point(i % 5 ? 0.451 : 0.426)], i % 5 ? 0.005 : 0.012, '#272323');
      if (i % 5 === 0) lettering(s, String(i / 5 || 12), ...point(0.353), 0.137, 0.091, '#201F1C', 'roman');
    }
  }, { ppm: 320 });
  for (const d of sides) {
    const side = K.group(dial);
    if (d < 0) side.rotation.y = Math.PI;
    K.ring(side, m.brass, 0, 0, 0.078, 0.366, 0.021, 44, 6).rotation.x = 0;
    const disk = new K.T.CylinderGeometry(0.35, 0.35, 0.014, 44);
    enamel(atlas, side, disk, face, (x,y,z) => [0.5 + x / 0.7, 0.5 - z / 0.7], 0, 0, 0.086).rotation.x = halfPi;
    for (const [angle, len, z] of [[-55,0.165,0.099],[60,0.239,0.109]]) {
      const hand = K.group(side, 0, 0, z);
      hand.rotation.z = -angle * Math.PI / 180;
      emit(K, hand, m.iron, plate([[-0.012,-0.032],[-0.019,0.086],[0,len],[0.019,0.086],[0.012,-0.032]], 0.01));
    }
    K.cyl(side, m.brass, 0, 0, 0.117, 0.022, 0.016, 10).rotation.x = halfPi;
  }
}

function garden({ K, m }, g) {
  for (const d of sides) {
    const bed = K.group(g, d * 4.23, 0, 1.29);
    K.boxOn(bed, m.stone, 0, 0, 0, 4.84, 0.36, 1.94);
    K.boxOn(bed, m.wood, 0, 0.36, -0.04, 4.58, 0.05, 1.56);
    K.box(bed, m.white, 0, 0.37, 0.89, 4.88, 0.088, 0.21);
    const pickets = [], tips = [];
    for (let i = -14; i <= 14; i++) {
      const x = i * 0.168, z = 0.889;
      const bend = 0.046 * (i % 2 ? -1 : 1);
      const section = (u,y,r) => [[u-r,y,z-r],[u+r,y,z-r],[u+r,y,z+r],[u-r,y,z+r]];
      pickets.push(loft([section(x,0.398,0.018), section(x,0.59,0.016), section(x+bend,0.9,0.016),
        section(x,1.23,0.016),section(x,1.36,0.014)]));
      tips.push(loft([section(x,1.35,0.014),section(x,1.407,0.037),section(x,1.52,0.003)]));
    }
    emit(K, bed, m.iron, concat(...pickets, ...tips), { name: 'lanceFence' });
    for (const y of [0.55,1.22]) K.box(bed, m.iron, 0, y, 0.889, 4.8, 0.045, 0.06);
    for (const x of [-2.37,0,2.37]) {
      K.boxOn(bed, m.iron, x, 0.39, 0.889, 0.063, 1.13, 0.063);
      K.egg(bed, m.iron, x, 1.53, 0.889, 0.06, 0.074, 0.06, 8);
    }
    for (let i = 0; i < 6; i++) {
      const x = (i - 2.5) * 0.706, h = 0.61 + scatter(d, i) * 0.47;
      K.cylOn(bed, m.wood, x, 0.39, 0, 0.038, h * 0.74, 6);
      for (let j = 0; j < 6; j++) {
        const a = j * 2.4, r = 0.16 + scatter(i, j) * 0.146;
        K.egg(bed, j % 3 ? m.leaf : m.olive, x + 0.227 * Math.cos(a), h + 0.058 * j, 0.25 * Math.sin(a),
          r, r * 1.31, r, 7).rotation.z = Math.cos(a) * 0.48;
      }
    }
  }

  const palm = K.anchor(g, 'datePalm', 4.09, 0.405, 1.25);
  const bark = [[0.205,0]];
  for (let i = 0; i < 17; i++) bark.push([0.155 + i * 0.002,0.137 * i + 0.021],[0.211,0.137 * i + 0.13]);
  emit(K, palm, m.wood, turned(bark, 10));
  // Paired leaflets follow the droop and twist of each frond.
  for (let i = 0; i < 16; i++) {
    const frond = K.group(palm, 0, 2.22 + i * 0.024, 0);
    frond.rotation.y = 2.4 * i;
    const reach = (2.08 - 0.073 * i) / (1 + 0.8 * Math.abs(Math.sin(frond.rotation.y)));
    const path = t => [reach * t, 3.37 * t - (3.6 - 0.161 * i) * t * t, 0.104 * t * Math.sin(4 * t + i)];
    K.pipe(frond, m.olive, series(7, j => path(j / 6)), 0.023, 5, false, 10);
    const leaves = [];
    for (let j = 0; j < 12; j++) for (const d of sides) {
      const t = 0.135 + j * 0.069 + d * 0.009, length = 0.16 + 0.39 * Math.sin(Math.PI * t);
      const [x,y,z] = path(t);
      const section = (u,w) => {
        const a = x + length * u * 0.41, b = y + u * (0.13 - t * 0.19) - 0.26 * u * u;
        const c = z + length * d * u;
        return [[a-w,b,c],[a,b+0.014,c],[a+w,b,c],[a,b-0.008,c]];
      };
      leaves.push(loft([section(0,0.019), section(0.45,0.058), section(1,0.004)]));
    }
    emit(K, frond, [m.leaf,m.olive,m.tips][i % 3], concat(...leaves), { name: 'palmLeaflets' });
  }
}

function healthSign(ctx, g) {
  const { K, m, atlas } = ctx;
  const sign = K.anchor(g, 'İSTANBUL SEYAHAT SAĞLIĞI MERKEZİ', 0, 7.85, 0.37);
  const blue = '#133970', red = '#A62936', white = '#FFFBED';
  for (const x of [-2.64,2.64]) {
    K.box(sign, m.white, x, -0.77, -0.68, 0.12, 1.14, 0.12);
    K.rod(sign, m.silver, [x,-0.39,-0.14],[x,-1.08,-0.68],0.056);
  }
  K.box(sign, m.white, 0, -0.73, -0.62, 6.47, 0.13, 1.19);
  const w = 1.18;
  const side = atlas.face(w, 0.99, sheet => {
    sheet.each(() => rgb(blue));
    for (const y of [0.036,0.914]) sheet.fill(rectPath(0,y,w,0.037),red);
    lettering(sheet, 'İSTANBUL', w / 2, 0.228, w * 0.78, 0.2, white);
    lettering(sheet, 'SEYAHAT SAĞLIĞI MERKEZİ', w / 2, 0.645, w * 0.945, 0.34, white);
  }, { ppm: 216 });
  atlas.box(sign, blue, 0, 0, -0.584, 6.42, 0.99, 1.18,
    { faces: { nx: side, px: side } }).name = sign.name;
  bezel(ctx, sign, 6.42, 0.99, 0.016);
  for (const d of sides) atlas.box(sign, red, 0, d*0.44, 0.013, 6.38, 0.037, 0.02);
  raisedLine(atlas, sign, 'İSTANBUL', 0.243, 0.006, 5, 0.2, white, 0.045);
  raisedLine(atlas, sign, 'SEYAHAT SAĞLIĞI MERKEZİ', -0.157, 0.006, 6.06, 0.34, white, 0.066);
  emit(K, sign, m.iron, plate([[-1.06,0.48],[-0.47,1.03],[0.47,1.03],[1.06,0.48]], 0.16,-0.09));
  const seal = atlas.face(1, 1, s => {
    s.each(() => rgb(white));
    for (const r of [0.466,0.329]) {
      s.fill(ellipse(0.5,0.5,r),red).fill(ellipse(0.5,0.5,r-0.018),white);
    }
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8;
      s.fill([starPath(0.5+0.399*Math.cos(a),0.5+0.399*Math.sin(a),0.033,0.014,5)],red);
    }
    s.fill(ellipse(0.5,0.39,0.114),red).fill(ellipse(0.538,0.37,0.09),white);
    s.fill([starPath(0.606,0.342,0.047,0.02,5)],red);
    s.line([[0.27,0.51],[0.5,0.593],[0.73,0.51]],0.045,red).line([[0.5,0.49],[0.5,0.753]],0.03,red);
  });
  const disk = new K.T.CylinderGeometry(0.452, 0.452, 0.121, 36);
  enamel(atlas, sign, disk, seal, (x,y,z) => [0.5+x/0.904,0.5-z/0.904],0,0.959,0.019).rotation.x = halfPi;
  K.ring(sign, m.silver, 0, 0.959, 0.079, 0.452, 0.018, 40, 6).rotation.x = 0;
}

function healthOffice(ctx, g) {
  const { K, m, atlas } = ctx;
  const door = { x: 0, y: 0.48, w: 2.88, h: 5.28, profile: 'drop', sharpness: 0.585, segments: 20 };
  const windows = [-4.96,-2.88,2.88,4.96].map(x =>
    ({ x, y: 1.38, w: 1.27, h: 4.19, profile: 'drop', sharpness: 0.72, segments: 18 }));
  K.boxOn(g, m.peach, 0, 0, -5.2, 13.6, 6.54, 6.8);
  const lane = K.anchor(g, 'clinicLane', 0, 0, -10.35);
  lane.rotation.y = Math.PI;
  const bays = series(5, i => ({ x: (i-2)*2.55, y: 1.32, w: 1.47, h: 3.84,
    profile: 'drop', sharpness: 0.64, segments: 16 }));
  course(K, lane, m.peach, 13.6, 0, 6.54, bays);
  for (const d of sides) K.boxOn(lane, m.peach, d*6.617, 0, -1.05, 0.366, 6.54, 1.38);
  for (const o of bays) {
    const curve = openingCurve(o), spring = o.y + o.h - curve.rise;
    sash(ctx, lane, o, m.white, m.pane, { clinic: true, divisions: 3 });
    emit(K, lane, m.white, archRing(curve, 0.133, 0.158), { x: o.x, y: spring, z: 0.043 });
    for (const d of sides) K.boxOn(lane, m.white, o.x+d*0.801, o.y, 0.034, 0.133, spring-o.y, 0.11);
    K.box(lane, m.stone, o.x, o.y, 0.079, 1.896, 0.129, 0.26);
    grille(K, lane, m.iron, o.x, o.y, 0.04, o.w, spring-o.y, 7, [0.12,0.51,0.93]);
  }
  K.box(lane, m.white, 0, 6.39, -0.76, 13.6, 0.245, 1.894);
  K.box(lane, m.stone, 0, 0.413, 0.034, 13.6, 0.826, 0.138);
  for (const d of sides) K.boxOn(g, m.peach, d*6.614, 0, -1.085, 0.372, 6.54, 1.43);
  K.box(g, m.peach, 0, 6.43, -1.085, 12.856, 0.22, 1.43);
  course(K, g, m.peach, 13.6, 0, 6.54, [door,...windows], 0.37);
  for (const o of [door,...windows]) {
    const { x, y, w, h } = o, curve = openingCurve(o), spring = y + h - curve.rise;
    const trim = o === door ? 0.177 : 0.133;
    emit(K, g, m.white, archRing(curve, trim, 0.158), { x, y: spring, z: 0.043, name: 'pointedHood' });
    for (const d of sides) {
      const u = x + d * (w + trim) / 2;
      K.boxOn(g, m.white, u, y, 0.033, trim, spring - y, 0.11);
      K.box(g, m.white, u, spring, 0.074, trim + 0.111, 0.125, 0.216);
    }
    if (o === door) {
      sash(ctx, g, o, m.white, m.pane, { entrance: true, z: -0.292, divisions: 6, transom: 0.97, barWidth: 0.062 });
      K.box(g, m.white, 0, spring - 0.19, -0.224, w, 0.38, 0.076);
      K.box(g, m.white, 0, spring + 0.41, -0.257, 2.54, 0.047, 0.09);
      K.box(g, m.white, 0, spring + 0.95, -0.257, 1.76, 0.05, 0.09);
      for (const d of sides) {
        const u = d * 0.576;
        K.boxOn(g, m.white, d * 1.291, 0.48, -0.228, 0.292, 3.32, 0.119);
        K.boxOn(g, m.white, u, 0.48, -0.176, 1.141, 1.6, 0.106);
        K.boxOn(g, m.white, u, 3.644, -0.176, 1.141, 0.146, 0.106);
        for (const e of sides) K.boxOn(g, m.white, u+e*0.506, 2.08, -0.176, 0.129, 1.564, 0.106);
        K.box(g, m.stone, u, 1.158, -0.11, 0.911, 1.092, 0.032);
        K.box(g, m.white, u, 1.158, -0.088, 0.82, 0.994, 0.033);
        K.box(g, m.iron, u, 1.89, -0.109, 0.262, 0.057, 0.059);
        K.rod(g, m.brass, [d*0.102,1.71,-0.084],[d*0.102,2.04,-0.084],0.023);
        K.boxOn(g, m.white, d * 1.774, 3.91, 0.048, 0.1, 2.13, 0.092);
      }
      K.box(g, m.white, 0, 6.04, 0.056, 3.648, 0.094, 0.13);
      K.box(g, m.white, 0, 3.93, 0.079, 3.69, 0.113, 0.194);
    } else {
      sash(ctx, g, o, m.white, m.pane, { clinic: true, divisions: 3, transom: 0.82 });
      grille(K, g, m.iron, x, y, 0.042, w, spring - y, 7, [0.09,0.29,0.48,0.69,0.89]);
      K.box(g, m.white, x, y, 0.073, 1.71, 0.13, 0.29);
    }
  }
  for (let i = 0; i < 3; i++) {
    const depth = 1.95 - i * 0.363;
    K.boxOn(g, m.white, 0, i * 0.16, depth / 2 - 0.34, 3.31 - i * 0.094, 0.16, depth).name = 'marbleStep';
    K.box(g, m.stone, 0, 0.16 * i + 0.121, depth - 0.34, 3.326 - i * 0.094, 0.027, 0.051);
  }
  for (const [y,h,d] of [[6.24,0.066,0.119],[6.39,0.181,0.229],[6.54,0.089,0.377]]) {
    K.box(g, m.white, 0, y, 0, 13.58, h, d);
  }
  createRoof(K, g, { type: 'hipped', name: 'healthOfficeRoof', y: 6.51, z: -5.12, width: 13.18,
    depth: 10.3, pitch: 0.404, eave: 0.13, cover: m.tile, wood: m.ridge });
  const rolls = [];
  for (let i = -27; i <= 27; i++) {
    const x = i * 0.24, run = Math.min(5.23,6.69-Math.abs(x));
    rolls.push(bar([x,6.65,0.16],[x,6.65+run*Math.tan(0.404),0.16-run],0.051,6));
  }
  emit(K, g, m.ridge, concat(...rolls), { name: 'roofTiles' });
  numberPlate(atlas, g, '31', -1.98, 2.16, 0.044);
  healthSign(ctx, g);
  garden(ctx, g);
  streetClock(ctx, g);
  return sides.map(d => flagpole(ctx, g, 3.251 * d, 2.419, d === -1));
}

function authorityEntry(ctx, g) {
  const { K, m, atlas } = ctx;
  const frame = m.shell;
  roomBehind(ctx, g, { x: 0, y: 0, w: 2.97, h: 2.65 }, { entrance: true });
  K.box(g, m.stone, 0, 0.027, 0.445, 2.97, 0.054, 1.5);
  for (const d of sides) {
    K.boxOn(g, m.pane, d * 1.47, 0, 0.586, 0.039, 2.54, 1.193);
    K.boxOn(g, m.sky, d * 1.168, 0, 1.132, 0.594, 2.54, 0.03);
    K.boxOn(g, m.pane, d * 0.45, 0, 1.115, 0.885, 2.54, 0.036);
    for (const u of [0.905,1.483]) K.boxOn(g, frame, d * u, 0, 1.16, 0.093, 2.55, 0.114);
    K.box(g, frame, d * 1.48, 2.654, 0.56, 0.095, 0.126, 1.39).rotation.x = 0.143;
    K.cyl(g, frame, d * 0.486, 1.27, 1.141, 0.101, 0.029, 16).rotation.x = halfPi;
  }
  K.boxOn(g, frame, 0, 0, 1.161, 0.066, 2.54, 0.085);
  K.box(g, frame, 0, 2.532, 1.274, 3.291, 0.078, 0.115);
  K.box(g, m.stone, 0, 2.654, 0.64, 3.27, 0.069, 1.358).rotation.x = 0.143;
  K.box(g, m.white, 0, 2.786, 0.182, 3.23, 0.128, 0.373);
  K.box(g, m.cream, 0, 2.74, -0.18, 2.97, 0.18, 0.36);
  sash(ctx, g, { x: 0, y: 2.83, w: 2.97, h: 2.488 }, m.wood, m.sky, { divisions: 4 });
  for (const d of sides) {
    K.boxOn(g, m.cream, d * 0.941, 2.83, -0.119, 0.337, 2.44, 0.45);
  }
  grille(K, g, m.iron, 0, 2.846, -0.023, 1.57, 2.4, 10, [0.07,0.34,0.62,0.91]);
  numberPlate(atlas, g, '33', 12.256, 3.465, 0.035);
}

function crest(ctx, g) {
  const { K, m, atlas } = ctx;
  const head = K.anchor(g, 'harbourCrest', 0, 13.48, 0.836);
  const outline = [[-5.633,0],[-5.633,0.978],[-3.13,0.978],[-2.788,1.08],[-2.565,1.326],
    [-2.32,2.283],[-1.92,2.283],[-1.92,2.92],[-0.945,2.92],[-0.945,3.344]];
  const mirror = a => [...a,...a.slice().reverse().map(([x,y]) => [-x,y])];
  emit(K, head, m.cream, plate(mirror(outline), 0.568, -0.241), { name: 'steppedParapet' });
  const trim = [[-1.921,0.072],[-1.921,2.159],[-0.765,2.159],[-0.765,2.417]];
  K.pipe(head, m.brown, mirror(trim).map(([x,y]) => [x,y,0.108]), 0.035, 6, false, 50);
  for (let i = -1; i <= 1; i++) {
    const x = i * 0.974, h = i ? 1.531 : 1.766;
    K.boxOn(head, m.wood, x, 0.19, 0.093, 0.62, h, 0.16).name = 'slitVent';
    K.boxOn(head, m.dark, x, 0.227, 0.186, 0.526, h-0.082, 0.035);
    for (let j = 1; j < 5; j++) K.box(head, m.wood, x, 0.19+j*h/5, 0.21, 0.543, 0.052, 0.057);
  }
  for (const d of sides) {
    for (const [x,h] of [[2.204,2.616],[5.53,1.438]]) {
      K.boxOn(head, m.shell, x*d, -0.24, 0.054, 0.37, h, 0.537);
      K.egg(head, m.shell, x*d, h-0.24, 0.061, 0.18, 0.305, 0.22, 10);
      K.boxOn(head, m.brown, x*d, -0.48, 0.061, 0.265, 0.258, 0.452);
    }
  }
  K.box(head, m.brown, 0, 2.919, 0.083, 3.752, 0.103, 0.51);
  K.cyl(head, m.shell, 0, 3.668, -0.047, 0.587, 0.363, 24).rotation.x = halfPi;
  K.ring(head, m.blue, 0, 3.778, 0.141, 0.35, 0.041, 24, 6).rotation.x = 0;
  K.box(head, m.blue, 0, 3.766, 0.166, 0.064, 0.473, 0.054);
  K.box(head, m.blue, 0, 3.855, 0.165, 0.283, 0.06, 0.06);
  K.pipe(head, m.blue, [[-0.244,3.705,0.162],[0,3.559,0.162],[0.244,3.705,0.162]],0.033,6);
  const sign = K.anchor(head, 'İstanbul Bölge Liman Başkanlığı', 0, 3.285, 0.2515);
  K.box(sign, m.shell, 0, 0, -0.1755, 2.587, 0.628, 0.351);
  bezel(ctx, sign, 2.587, 0.628, 0.004);
  raisedLine(atlas, sign, 'İSTANBUL BÖLGE', 0.117, 0, 2.42, 0.181, '#23446B', 0.034);
  raisedLine(atlas, sign, 'LİMAN BAŞKANLIĞI', -0.155, 0, 2.42, 0.19, '#23446B', 0.034);
  K.cylOn(head, m.silver, 0, 4.21, 0, 0.038, 0.421, 10, 0.013);
}

function authorityWindows(ctx, g, bays, width, upper) {
  const { K, m } = ctx;
  const levels = upper ? [[6.16,6.955,9.847],[9.847,10.433,13.48]] : [[2.093,2.974,6.16]];
  for (const [bottom,y,top] of levels) {
    const windows = bays.map(x => !upper && x === 0
      ? { x, y: bottom, w: 2.97, h: y+2.344-bottom } : { x, y, w: 1.835, h: 2.344 });
    course(K, g, m.cream, width, bottom, top, windows);
    for (const o of windows) {
      const { x, w } = o;
      if (!upper && !x) continue;
      const shade = scatter(x+g.position.x,y);
      sash(ctx, g, o, m.wood, shade < 0.29 ? m.sky : m.pane,
        { divisions: 4, transom: 0.618, barWidth: 0.068, blinds: shade < 0.46 });
      K.box(g, m.wood, x, y+0.448, -0.161, w, 0.041, 0.072);
      K.box(g, m.brown, x, y-0.055, 0.019, w+0.106, 0.091, 0.259);
      K.box(g, m.stone, x, y-0.136, 0.02, w+0.012, 0.076, 0.168);
    }
  }
  for (const x of bays) {
    if (!upper && x === 0) continue;
    const y = upper ? 7.095 : 3.127, h = upper ? 5.964 : 2.508;
    for (const d of sides) {
      K.boxOn(g, m.brown, x+d*1.211, y, 0.024, 0.092, h, 0.116);
      K.boxOn(g, m.shell, x+d*1.287, y-0.055, 0.031, 0.055, h+0.192, 0.079);
      K.box(g, m.brown, x+d*1.057, y, 0.03, 0.302, 0.098, 0.126);
    }
    K.box(g, m.brown, x, y+h, 0.025, 2.507, 0.101, 0.112);
    K.box(g, m.shell, x, y+h+0.101, 0.064, 2.649, 0.117, 0.157);
  }
}

function harbourAuthority(ctx, g) {
  const { K, m } = ctx;
  const pitch = 26 / 7, half = 1.5 * pitch;
  const bays = series(7, i => (i-3)*pitch);
  // Leave space along both party walls as well as behind the front offices.
  K.boxOn(g, m.cream, 0, 0, -7, 24.1, 13.48, 10.4);
  // Kemankeş side. Grilled basement lights below timber sashes and a service door.
  const rear = K.anchor(g, 'portLane', 0, 0, -14.012);
  rear.rotation.y = Math.PI;
  const lights = bays.filter(x => x !== 0).map(x => ({ x, y: 0.3, w: 1.764, h: 1.39 }));
  course(K, rear, m.limestone, 26, 0, 2.093, [...lights,{ x:0, y:0, w:2.97, h:2.093 }]);
  for (const o of lights) {
    sash(ctx, rear, o, m.wood, m.sky, { depth:0.81 });
    grille(K, rear, m.shell, o.x, o.y, -0.04, o.w, o.h, 9, [0.26,0.73]);
  }
  authorityWindows(ctx, rear, bays, 26, false);
  authorityWindows(ctx, rear, bays, 26, true);
  sash(ctx, rear, { x:0, y:0, w:2.97, h:5.318 }, m.wood, m.pane, { divisions:4, transom:0.51 });
  for (const d of sides) {
    K.boxOn(rear, m.sage, d*0.738, 0, -0.085, 1.413, 2.612, 0.091);
    K.box(rear, m.brass, d*0.132, 1.212, -0.009, 0.036, 0.46, 0.062);
    K.cylOn(rear, m.brown, d*12.49, 0, 0.156, 0.074, 13.384, 9);
  }
  for (const y of [2.093,6.16,13.4]) K.box(rear, m.shell, 0, y, 0.09, 26, 0.172, 0.255);
  K.box(g, m.cream, 0, 13.4, -7.186, 25.28, 0.16, 13.652);
  const cuts = [{ x: 0, y: 0, w: 2.97, h: 2.093 }];
  for (const x of bays) {
    if (x === 0) continue;
    for (const d of sides) {
      const u = x + d * 0.516;
      cuts.push({ x: u, y: 0.297, w: 0.602, h: 1.366 });
      sash(ctx, g, cuts.at(-1), m.wood, m.sky, { divisions: 1, depth: 0.81 });
      grille(K, g, m.shell, u, 0.296, -0.056, 0.601, 1.375, 4, [0.225,0.736]);
    }
  }
  course(K, g, m.cream, 26, 0, 2.093, cuts);
  for (const d of sides) K.boxOn(g, m.brown, d*7.25, 0, 0.036, 11.5, 0.217, 0.175);
  authorityWindows(ctx, g, bays, 26, false);
  authorityEntry(ctx, g);
  // The central oriel projects above the lower office windows on four tapered corbels.
  const centre = K.anchor(g, 'threeBayOriel', 0, 0, 0.868);
  for (const d of sides) K.boxOn(centre, m.cream, d*(half-0.084), 6.16, -0.806, 0.168, 7.32, 0.892);
  authorityWindows(ctx, centre, [-pitch,0,pitch], 2*half, true);
  for (const d of sides) {
    const wing = K.group(g, d*2.5*pitch);
    authorityWindows(ctx, wing, [-pitch/2,pitch/2], 2*pitch, true);
    K.boxOn(wing, m.shell, 0, 6.128, 0.044, 0.393, 7.228, 0.137);
    K.boxOn(wing, m.cream, 0, 13.469, -0.165, 2*pitch, 0.67, 0.335);
    K.box(wing, m.stone, 0, 14.151, -0.143, 2*pitch, 0.104, 0.492);
    for (const x of [0, d*3.32]) K.box(wing, m.shell, x, 13.793, 0.025, 0.152, 0.619, 0.137);
    // High, narrow windows on the party walls exposed by the setback and the lane.
    const flank = K.group(g, d * 12.95, 0, -7.186);
    flank.rotation.y = d * halfPi;
    for (const [bottom,y,top] of [[0,2.95,6.16],[6.16,6.95,9.847],[9.847,10.425,13.48]]) {
      const bays = d === -1 && y < 10 ? [5.668] : [-4.912,-1.64,1.64,5.668];
      const openings = bays.map(x => ({ x, y, h: 2.29, w: 1.112 }));
      course(K, flank, m.cream, 13.652, bottom, top, openings, 0.31);
      for (const o of openings) {
        sash(ctx, flank, o, m.wood, m.pane, { depth: 0.71 });
        K.box(flank, m.stone, o.x, y-0.054, -0.054, 1.382, 0.123, 0.208);
      }
    }
    K.box(flank, m.brown, 0, 13.382, -0.051, 13.652, 0.163, 0.192);
    K.box(flank, m.shell, 0, 13.168, -0.051, 13.652, 0.196, 0.202);
  }
  for (const [part, w, y, reach] of [[g,26,6.04,0.18],[centre,2*half+0.17,6.04,1.129],
    [g,26,13.42,0.26],[centre,2*half+0.189,13.42,1.146]]) {
    K.box(part, m.brown, 0, y, 0.187-reach/2, w, 0.247, reach);
    K.box(part, m.shell, 0, y+0.148, 0.214-reach/2, w, 0.074, reach+0.074);
    K.box(part, m.brown, 0, y-0.176, 0.119-reach/2, w, 0.065, reach);
  }
  for (const i of [-1.5,-0.5,0.5,1.5]) {
    const x = i * pitch;
    const section = [[-0.06,5.844],[0.969,5.844],[0.969,5.602],[0.856,5.535],[0.823,5.378],
      [0.663,5.281],[0.551,5.057],[0.469,4.831],[0.407,4.495],[0.37,2.912],[0.279,2.618],[-0.06,2.618]];
    emit(K, g, m.brown, profileX(section, 0.437, x), { name: 'orielCorbel' });
    K.boxOn(g, m.stone, x, 3.371, 0.409, 0.286, 1.624, 0.094);
    K.box(g, m.stone, x, 5.596, 0.474, 0.503, 0.061, 0.967);
    K.box(g, m.brown, x, 2.685, 0.148, 0.32, 0.211, 0.387);
    K.egg(g, m.brown, x, 2.491, 0.149, 0.089, 0.137, 0.086, 8);
    K.boxOn(centre, m.brown, x, 11.554, 0.041, 0.141, 1.697, 0.153);
    K.egg(centre, m.brown, x, 11.542, 0.041, 0.068, 0.158, 0.076, 8);
  }
  createRoof(K, g, { name: 'harbourRoof', type: 'hipped', width: 25.67, depth: 13.68,
    y: 13.51, z: -7.04, pitch: 0.296, eave: 0.096, cover: m.tile, wood: m.ridge });
  K.boxOn(g, m.cream, -8.66, 14.28, -6.289, 0.779, 2.293, 0.887);
  K.box(g, m.stone, -8.66, 16.594, -6.289, 0.918, 0.106, 1.017);
  crest(ctx, g);
}

// Merkez Han has broad glazed bays between paired piers and narrow groups of three.
// Coloured tiles sit behind the cornices and fill the panels between the attic windows.
function tilePanel(atlas) {
  const tile = atlas.face(1, 1, s => {
    s.each(() => [61,101,116]);
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 6; j++) {
      const x = i / 4, y = j / 6;
      s.fill([starPath(x,y,0.098,0.057,8)],'#9FB4B7');
      s.fill([starPath(x,y,0.075,0.038,8)],'#294F65');
      s.fill(ellipse(x,y,0.022,0.019,8),'#CBA470');
    }
  }, { ppm: 192 });
  return (g, x, y, z, w, h) => {
    atlas.box(g, '#426372', x, y, z, w, h, 0.05, { faces: { pz: tile } }).name = 'faience';
  };
}

function balcony({ K, m }, g, x, y, w, balustrade) {
  const metal = balustrade ? m.shell : m.iron, z = balustrade ? 0.44 : 0.286;
  K.box(g, m.shell, x, y-0.063, z/2, w+0.18, 0.126, z+0.174);
  K.box(g, m.stone, x, y-0.161, z/2, w+0.055, 0.074, z+0.091);
  if (balustrade) {
    const n = Math.ceil(w / 0.265);
    emit(K, g, metal, concat(...series(n, i => turned([[0.083,0],[0.083,0.098],[0.063,0.133],
      [0.079,0.23],[0.052,0.363],[0.051,0.605],[0.091,0.669],[0.091,0.714]], 7, x+w*((i+0.5)/n-0.5), z))),
    { y, name: 'balusters' });
    K.box(g, metal, x, y+0.737, z, w+0.137, 0.103, 0.265);
  } else {
    grille(K, g, metal, x, y, z, w, 0.746, Math.ceil(w / 0.134), [0.067,0.746,0.869]);
    K.box(g, metal, x, y+0.748, z, w+0.075, 0.059, 0.061);
  }
  for (const d of sides) {
    const t = balustrade ? 0.166 : 0.047;
    K.boxOn(g, metal, x+d*w/2, y, z, t, 0.752, t);
    K.box(g, metal, x+d*w/2, y+0.738, z/2, t, t, z);
  }
}

function pilaster({ K, m }, g, x) {
  K.boxOn(g, m.limestone, x, 8.141, 0.023, 0.746, 10.224, 0.394);
  emit(K, g, m.shell, turned([[0.317,8.227],[0.32,8.49],[0.36,8.544],[0.353,8.687],[0.297,8.801],
    [0.265,10.815],[0.227,17.583],[0.261,17.635],[0.266,17.802],[0.339,18.082],
    [0.351,18.157],[0.403,18.198],[0.403,18.275]], 14, x, 0.205), { name: 'engagedColumn' });
  for (const y of [8.936,9.283,9.63,9.977,10.324,10.671,17.353,17.525]) {
    K.cyl(g, m.stone, x, y, 0.203, y < 11 ? 0.303 : 0.255, 0.057, 14);
  }
  for (const d of sides) {
    K.ring(g, m.shell, x + d * 0.244, 18.019, 0.554, 0.093, 0.034, 12, 5).rotation.x = 0;
    K.cyl(g, m.stone, x + d * 0.244, 18.019, 0.553, 0.064, 0.068, 10).rotation.x = halfPi;
  }
  K.box(g, m.shell, x, 18.311, 0.186, 0.867, 0.094, 0.865);
}

const awning = { z: 0.359, height: 0.117, depth: 0.937, pitch: 0.307 };

function hanBay(ctx, g, bay, openings, panel) {
  const { K, m } = ctx;
  const { x, wide, width, corner } = bay;
  const [door, arch, ...upper] = openings;
  sash(ctx, g, door, m.iron, m.pane, { entrance: true, divisions: wide ? 4 : 3, barWidth: 0.078 });
  if (wide) {
    grille(K, g, m.iron, x, 0.036, -0.021, door.w, 3.354, 17, [0.03,0.23,0.408,0.54,0.798,0.937]);
    for (let j = -2; j <= 2; j++) for (let i = 0; i < 3; i++) {
      K.box(g, m.iron, x+j*0.44, 0.687+i*0.899, 0.009, 0.31, 0.31, 0.046).rotation.z = Math.PI / 4;
    }
  } else {
    K.box(g, m.green, x, 2.75, awning.z, door.w+0.13, awning.height, awning.depth).rotation.x = awning.pitch;
    K.box(g, m.green, x, 2.527, 0.788, door.w+0.129, 0.197, 0.067);
    if (x>0) {
      const shop=K.anchor(g,'awningLettering',x,2.527,.824);
      raisedLine(ctx.atlas,shop,'PUNTO',0,0,.673,.102,'#F7EDE0',.008);
    }
    for (const d of sides) K.rod(g, m.iron, [x+door.w*d*0.49,2.176,0], [x+door.w*d*0.49,2.539,0.779], 0.019, 6);
  }
  sash(ctx, g, arch, m.iron, m.sky, { divisions: wide ? 4 : 3 });
  const head = openingCurve(arch);
  emit(K, g, m.shell, archRing(head, wide ? 0.28 : 0.093, wide ? 0.419 : 0.15,
    { count: wide ? 15 : 0, joint: 0.014 }), { x, y: arch.y+arch.h-head.rise, z: 0.065, name: 'archStones' });
  K.box(g, m.stone, x, arch.y-0.073, 0.063, arch.w+0.21, 0.139, 0.32);
  if (wide) {
    for (const d of sides) pilaster(ctx, g, x + d * (corner ? 2.153 : width / 2 - 0.378));
  }
  for (let i = 0; i < upper.length; i++) {
    const o = upper[i], { w, y, h } = o, curve = openingCurve(o);
    const top = y + h;
    sash(ctx, g, o, m.iron, scatter(x,y) < 0.38 ? m.sky : m.pane,
      { divisions: wide ? 4 : 2, barWidth: 0.055, transom: 0.837 });
    for (const d of sides) {
      K.boxOn(g, m.shell, x+d*(w/2+0.068), y, 0.021, 0.122, h-(curve?.rise ?? 0), 0.164);
    }
    if (curve) {
      emit(K, g, m.shell, archRing(curve, 0.142, 0.218), { x, y: top-curve.rise, z: 0.033 });
      K.box(g, m.shell, x, top+0.074, 0.103, 0.153, 0.233, 0.149);
    } else {
      K.box(g, m.shell, x, top+0.068, 0.071, w+0.343, 0.143, 0.284);
      K.box(g, m.stone, x, top+0.18, 0.097, w+0.556, 0.083, 0.396);
      if (i === 0 || wide) panel(g, x, top+0.327, 0.023, w+0.093, 0.176);
    }
    if (i === 0 && !wide) {
      K.box(g, m.stone, x, y-0.058, 0.068, w+0.229, 0.102, 0.337);
    } else {
      balcony(ctx, g, x, y+0.02, w+0.187, i === 3 && wide);
    }
    if (i === 2 && !wide) for (const d of sides) {
      const a = x + d * w * 0.433;
      emit(K, g, m.shell, profileX([[-0.023,y-0.163],[0.337,y-0.163],[0.302,y-0.269],
        [0.204,y-0.321],[0.114,y-0.541],[-0.023,y-0.559]], 0.188, a));
    }
  }
}

function hanOpenings({ x, wide, width }) {
  const w = wide ? 2.72 : width * 0.473;
  return [
    { x, y: 0.063, w: wide ? 2.56 : width*0.707, h: 3.35 },
    { x, y: 4.243, w: wide ? 2.811 : width*0.705, h: 2.872, profile: 'segmental', rise: wide ? 0.68 : 0.383, segments: 16 },
    { x, y: 8.527, w, h: 2.649 }, { x, y: 11.963, w, h: 2.831 },
    { x, y: 15.502, w: w+0.127, h: 2.697, profile: 'segmental', rise: 0.419, segments: 14 },
    { x, y: 19.467, w: wide ? 2.633 : w, h: 2.462, ...(wide ? { profile: 'segmental', rise: 0.803, segments: 16 } : {}) },
  ];
}

function hanWall(ctx, g, width, bays, panel) {
  const { K, m } = ctx;
  const cuts = bays.map(hanOpenings);
  const levels = [0,3.716,7.959,11.758,15.315,18.98,23.273];
  for (let i = 0; i < levels.length-1; i++) {
    course(K, g, m.limestone, width, levels[i], levels[i+1], cuts.map(ops => ops[i]));
  }
  bays.forEach((bay,i) => hanBay(ctx, g, bay, cuts[i], panel));
  if (bays.length === 1) return;
  for (let i = 1; i < bays.length; i++) {
    const a = bays[i-1], b = bays[i];
    if (a.wide || b.wide) continue;
    const x = (a.x + b.x) / 2;
    K.boxOn(g, m.shell, x, 8.293, 0.004, 0.47, 10.318, 0.164);
    K.boxOn(g, m.shell, x, 18.952, 0.041, 1.025, 3.274, 0.168);
    panel(g, x, 20.605, 0.137, 0.858, 2.889);
    K.box(g, m.shell, x, 22.089, 0.068, 1.182, 0.139, 0.354);
  }
  for (const { x, wide } of bays) {
    if (wide) continue;
    for (const d of sides) K.boxOn(g, m.shell, x+d*0.99, 19.095, 0.062, 0.14, 3.034, 0.233);
  }
  // Rusticated joints stop at the jambs.
  for (let i = 1; i <= 18; i++) {
    const y = 0.411 * i;
    let left = -width/2;
    for (const openings of cuts) {
      const o = openings.find(t => y > t.y && y < t.y+t.h);
      if (!o) continue;
      const right = o.x - o.w/2;
      K.box(g, m.stone, (left+right)/2, y, 0.006, right-left, 0.031, 0.029);
      left = o.x + o.w/2;
    }
    K.box(g, m.stone, (left+width/2)/2, y, 0.006, width/2-left, 0.031, 0.029);
  }
}

function hanTerrace({ K, m }, g) {
  K.boxOn(g, m.cool, 17.6, 23.639, -12.72, 13.14, 2.327, 7.367);
  K.boxOn(g, m.pane, 16.715, 23.639, -7.304, 14.91, 2.327, 0.043);
  K.boxOn(g, m.sky, 9.281, 23.639, -11.843, 0.042, 2.327, 9.121);
  K.boxOn(g, m.iron, 10.145, 23.639, -16.341, 1.77, 2.327, 0.125);
  K.boxOn(g, m.iron, 24.11, 23.639, -8.159, 0.12, 2.327, 1.753);
  for (let i = 0; i < 5; i++) {
    const x = 10.87+i*2.938;
    K.cylOn(g, m.iron, x, 23.89, -8.17, 0.065, 0.72, 8);
    K.cyl(g, m.wood, x, 24.61, -8.17, 0.542, 0.067, 14);
    K.box(g, m.iron, x, 25.612, -8.17, 0.018, 0.52, 0.018);
    K.egg(g, i%2 ? m.shell : m.opal, x, 25.32, -8.17, 0.159, 0.128, 0.159, 8);
  }
  for (let i = -5; i <= 5; i++) K.boxOn(g, m.iron, 16.715+i*1.469, 23.686, -7.25, 0.102, 2.288, 0.124);
  for (let i = 0; i <= 6; i++) K.boxOn(g, m.iron, 9.234, 23.686, -7.365-i*1.46, 0.12, 2.288, 0.095);
  K.box(g, m.iron, 16.715, 25.959, -11.76, 15.682, 0.213, 9.848);
  K.box(g, m.stone, 16.715, 26.092, -11.76, 15.782, 0.081, 9.977);
  for (const [x,z] of [[5,-3.29],[8.63,-3.657],[25.831,-4.114],[3.491,-13.739]]) {
    K.cylOn(g, m.wood, x, 23.617, z, 0.112, 1.419, 8, 0.075);
    for (let j = 0; j < 7; j++) {
      const a = j * 2.4, r = 0.65 + scatter(x,j) * 0.532;
      K.egg(g, j % 3 ? m.leaf : m.olive, x + r*Math.sin(a), 24.864 + scatter(z,j)*0.58,
        z + r*Math.cos(a), r, 0.564, r, 8);
    }
  }
}

function merkezHan(ctx, root) {
  const { K, m, atlas } = ctx, panel = tilePanel(atlas);
  // Keep even the ends of the awnings inside the lot.
  const inset = awning.z + (awning.depth * Math.cos(awning.pitch) + awning.height * Math.sin(awning.pitch)) / 2;
  const g = K.group(root, inset);
  const radius = 4.5, depth = 23, width = 31-inset, half = 1.84;
  // A flat window chord in a quarter-circle bay. The cheeks and projecting
  // string courses continue around the corner from the quay into the lane.
  const reach = Math.sqrt(radius * radius - half * half);
  const arc = (a, r = radius) => [radius + r * Math.sin(a), -radius + r * Math.cos(a)];
  const point = (x, z) => [radius + (x-z)*Math.SQRT1_2, -radius + (x+z)*Math.SQRT1_2];
  const core = [[1.8,-depth],[1.8,-radius],point(-half,reach-1.8),point(half,reach-1.8),
    [radius,-1.8],[width,-1.8],[width,-depth]];
  emit(K, g, m.limestone, slab(core, 0, 23.273), { name: 'hanBlock' });
  K.boxOn(g, m.limestone, 1.08, 0, -depth+0.09, 1.44, 23.273, 0.18);
  K.boxOn(g, m.limestone, width-0.09, 0, -1.08, 0.18, 23.273, 1.44);
  const angle = Math.asin(half / radius);
  for (const d of sides) {
    const edge = d < 0 ? -halfPi : 0;
    const inner = -Math.PI / 4 + d * angle;
    const cheek = series(8, i => arc(edge + (inner-edge)*i/7));
    cheek.push(point(d*half,reach-0.36), arc(edge, radius-0.36));
    emit(K, g, m.limestone, slab(cheek, 0, 23.273), { name: 'roundedCorner' });
  }
  const [cx,cz] = point(0,reach), corner = K.anchor(g, 'cornerBay', cx, 0, cz);
  corner.rotation.y = -Math.PI / 4;
  hanWall(ctx, corner, 2*half, [{ x: 0, width: 2*half, wide: true, corner: true }], panel);
  const nameplate = K.anchor(corner, 'Merkez Han', 0, 3.762, 0.123);
  K.box(nameplate, m.blue, 0, 0, -0.064, 2.867, 0.472, 0.128);
  bezel(ctx, nameplate, 2.867, 0.472, 0.005);
  raisedLine(atlas, nameplate, 'MERKEZ HAN', 0, 0, 2.61, 0.286, '#E7CA86', 0.049);
  const front = K.group(g, (width+radius)/2), lane = K.group(g, 0, 0, -(depth+radius)/2);
  lane.rotation.y = -halfPi;
  for (const [wall, span, count] of [[front,width-radius,3],[lane,depth-radius,2]]) {
    const centre = 4.994, step = (span-centre)/(2*count);
    const bays = [{ x: 0, width: centre, wide: true }];
    for (const d of sides) for (let i = 0; i < count; i++) {
      bays.push({ x: d * (centre/2 + (i+0.5)*step), width: step });
    }
    hanWall(ctx, wall, span, bays.sort((a,b) => a.x-b.x), panel);
    const n = Math.round(span/0.314);
    const dentils = series(n,i => blockOn(span*((i+0.5)/n-0.5), 22.279, 0.127, 0.179, 0.219, 0.263));
    emit(K, wall, m.shell, concat(...dentils), { name: 'corniceDentils' });
  }
  for (const [bottom,top,out,mat] of [
    [7.519,7.623,0.14,m.stone], [7.623,7.972,0.295,m.shell], [7.972,8.083,0.456,m.stone],
    [8.083,8.238,0.519,m.shell], [18.67,18.767,0.182,m.stone], [18.767,18.935,0.286,m.shell],
    [18.935,19.048,0.401,m.stone], [22.463,22.578,0.318,m.shell], [22.578,22.717,0.429,m.stone],
    [22.717,22.87,0.507,m.shell], [23.273,23.763,0.128,m.limestone], [23.763,23.891,0.246,m.shell],
  ]) {
    const outline = [[-out,-depth], ...series(19, i => arc(-halfPi + halfPi*i/18, radius+out)), [width,out]];
    if (bottom >= 23.273) outline.push([width,-depth]);
    else outline.push([width,-0.04],[radius,-0.04],point(half,reach-0.04),point(-half,reach-0.04),
      [0.04,-radius],[0.04,-depth]);
    emit(K, g, mat, slab(outline, bottom, top), { name: 'curvedCornice' });
  }
  hanTerrace(ctx, g);
}

/** Add only the three east frontage buildings. All coordinates are local to parent. */
export function buildKarakoyEast(K, parent, { slice=false }={}) {
  const root = K.anchor(parent, 'KarakoyEast');
  const ctx = { K, m: finishes(K), atlas: createSheetAtlas(K) };
  const health = K.anchor(root, 'İstanbul Seyahat Sağlığı Merkezi', 19.2, 0, -2.5);
  const port = K.anchor(root, 'İstanbul Bölge Liman Başkanlığı', 39, 0, 0);
  const han = K.anchor(root, 'Merkez Han', slice ? 80 : 58, 0, 0);
  // Runtime handles only. The scene already owns the flag groups through their poles.
  Object.defineProperty(root.userData, 'flags', { value: healthOffice(ctx, health) });
  harbourAuthority(ctx, port);
  merkezHan(ctx, han);
  ctx.atlas.finish();
  K.applyShadowDefaults(root);
  for (const part of [health,port,han]) K.bakeStaticGroup(part);
  return root;
}
