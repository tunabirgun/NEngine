import { archCurve } from './arch/rules.js';
import {
  archRing, bar, beam, blockOn, concat, emit, freeSpans, loft, plate, profileX, scatter, shell, wallPieces,
} from './arch/geometry.js';
import { createRoof } from './arch/edges.js';
import { starPath } from './joinery.js';
import { createParkBench } from './outdoor.js';
import { createRoofMetal } from './roof_metal.js';
import { tagEmitter } from '../core/emitter_tags.js';

const sides = [-1, 1];
const halfPi = Math.PI / 2;

function frieze(K, parent, width, height, y, z) {
  K.box(parent, K.m.zellige, 0, y, z, width, height, 0.09).name = 'tileFrieze';
  const count = Math.floor(width / (2.1*height));
  const stars = Array.from({ length: count }, (_, i) =>
    plate(starPath(((i+0.5)/count-0.5)*width, y, 0.39*height, 0.202*height, 4), 0.02, z+0.05));
  emit(K, parent, K.m.porcelain, concat(...stars), { name: 'tileRosettes' });
}

function weatherboards(K, wall, paint, width, openings) {
  const planks = [], stones = [];
  // The butt of each board stands proud of the one below it. Cut back around each fanlight.
  for (let i = 0; i < 19; i++) {
    const y = 0.27 + i*0.15;
    const cuts = openings.map(op => {
      const h = Math.max(0, y - (op.y + op.h - op.rise));
      const r = (op.w**2 / 4 + op.rise**2) / (2*op.rise);
      return { ...op, w: 2*Math.sqrt(Math.max(0, r*r - (r - op.rise + h)**2)) };
    });
    for (const [a,b] of freeSpans(width, y, y+0.149, cuts)) {
      planks.push(profileX([[-0.003,y], [0.046,y], [0.019,y+0.149], [-0.003,y+0.149]], b-a, (a+b)/2));
    }
  }
  for (const [a,b] of freeSpans(width, 0, 0.27, openings)) {
    const count = Math.ceil((b-a)/0.85), step = (b-a)/count;
    for (let i = 0; i < count; i++) stones.push(blockOn(a+(i+0.5)*step, 0, 0, step-0.009, 0.234, 0.266));
    K.box(wall, K.m.travertine, (a+b)/2, 0.252, 0, b-a, 0.055, 0.308);
  }
  emit(K, wall, paint.boards, concat(...planks), { name: 'lapSiding', uv: 'grain' });
  emit(K, wall, K.m.travertine, concat(...stones), { name: 'plinthBlocks' });
}

// A pierced timber knee, drawn once in the plane of each supporting beam.
function knee(reach, drop, thickness) {
  const points = [[0,0],[1,0],[1,0.12],[0.91,0.16],[0.86,0.25],[0.74,0.23],
    [0.59,0.29],[0.45,0.4],[0.33,0.55],[0.24,0.74],[0.26,0.85],[0.16,0.9],[0.12,1],[0,1]];
  return plate(points.map(([u,v]) => [reach*u,-drop*v]), thickness, 0,
    [starPath(0.243*reach,-0.228*drop,Math.min(reach,drop)*0.154,0.052,4)]);
}

// Small static geraniums on the projecting sill. Batch the leaves and flower heads by finish.
function windowBox(K, wall) {
  const trough = K.group(wall, 0, 0.765, 0.668);
  const foliage = [[],[]], blooms = [];
  K.boxOn(trough, K.m.oak, 0, 0, 0, 1.49, 0.17, 0.258);
  K.box(trough, K.m.walnut, 0, 0.171, 0, 1.424, 0.02, 0.217);
  K.box(trough, K.m.verdigris, 0, 0.151, 0.127, 1.512, 0.04, 0.034);
  for (const s of sides) K.box(trough, K.m.bronzeDark, s*0.586, 0.059, 0.126, 0.046, 0.214, 0.029);
  for (let i = 0; i < 8; i++) {
    const x = (i-3.5)*0.173, y = 0.318+0.109*scatter(wall.position.x,i);
    const z = 0.051*Math.sin(3.8*i);
    foliage[0].push(bar([x,0.171,z], [x,y,z], 0.008, 4));
    for (let j = 0; j < 5; j++) {
      const a = i*0.66+j*2.4, dx = Math.cos(a), dz = Math.sin(a);
      const leaf = (r,h,w) => [
        [x+r*dx-w*dz,h,z+r*dz+w*dx], [x+r*dx,h+w*0.48,z+r*dz],
        [x+r*dx+w*dz,h,z+r*dz-w*dx], [x+r*dx,h-w*0.27,z+r*dz],
      ];
      const base = 0.181+j*0.022;
      foliage[j%2].push(loft([leaf(0,base,0.009),leaf(0.082,base+0.054,0.057),
        leaf(0.143,base+0.028+0.069*scatter(i,j),0.016)]));
    }
    for (let j = 0; j < 3; j++) {
      const a = i+2.094*j;
      blooms.push(plate(starPath(x+0.032*Math.sin(a),y+0.028*Math.cos(a),0.04,0.027,5,a),0.038,z+j*0.011));
    }
  }
  emit(K, trough, K.mat('#365337',0.81), concat(...foliage[0]), { name: 'geraniumLeaves' });
  emit(K, trough, K.mat('#65804A',0.78), concat(...foliage[1]), { name: 'newLeaves' });
  emit(K, trough, K.mat('#CF493E',0.72), concat(...blooms), { name: 'geraniums' });
}

function endBay(K, wall, paint) {
  const stays = [], seams = [];
  for (const s of sides) {
    K.box(wall, K.m.flutedGlass, s*0.83, 1.54, 0.24, 0.016, 1.64, 0.48);
    for (const y of [1.48,2.36]) K.box(wall, paint.blue, s*0.83, y, 0.25, 0.092, 0.066, 0.53);
    stays.push(beam([s*0.62,0.29,0.06], [s*0.62,0.68,0.61], 0.086, 0.108));
  }
  emit(K, wall, K.m.oak, concat(...stays), { name: 'bayStays' });
  K.box(wall, K.m.oak, 0, 0.66, 0.294, 1.95, 0.092, 0.72);
  windowBox(K, wall);
  K.box(wall, K.m.verdigris, 0, 3.08, 0.436, 6.82, 0.071, 0.917).rotation.x = 0.185;
  K.box(wall, paint.blue, 0, 2.945, 0.854, 6.84, 0.115, 0.095);
  K.box(wall, paint.white, 0, 2.885, 0.854, 6.87, 0.044, 0.115);
  for (let i = -8; i <= 8; i++) seams.push(beam([i*0.4,3.21,0], [i*0.4,3.045,0.88], 0.023, 0.03));
  emit(K, wall, K.m.verdigris, concat(...seams), { name: 'bayFlashing' });
  const bracket = knee(0.81, 0.62, 0.095);
  for (const x of [-3.22,-1.1,1.1,3.22]) {
    emit(K, wall, paint.blue, bracket, { x, y: 2.932, z: 0.046, name: 'awningKnee' }).rotation.y = -halfPi;
  }
}

// Blue surrounds, white joinery and fanlights, with a clear central passage on both long faces.
function facade(K, hall, paint, width, x, z, yaw) {
  const wall = K.group(hall, x, 0, z);
  wall.rotation.y = yaw;
  const through = width === 16;
  const bays = through ? [-6.55, -4.5, -2.45, 2.45, 4.5, 6.55] : [-2.2, 0, 2.2];
  const openings = bays.map(cx => ({
    x: cx, y: 0.72, w: 1.66, h: 2.12, profile: 'segmental', rise: 0.48, segments: 12,
  }));
  if (through) openings.push({ x: 0, y: 0, w: 2.8, h: 2.96, profile: 'segmental', rise: 0.54, segments: 16 });
  else endBay(K, wall, paint);
  for (const piece of wallPieces({ width, height: 3.64, thickness: 0.15, openings })) {
    emit(K, wall, paint.white, piece, { name: 'clapboardWall' });
  }
  weatherboards(K, wall, paint, width, openings);
  const frames = [], sashes = [], glass = [], fans = [], trim = [], transoms = [], stops = [];
  for (const op of openings) {
    const { x: cx, w, y } = op, spring = y + op.h - op.rise;
    const arc = archCurve(op.profile, w, op);
    const out = !through && cx === 0 ? 0.52 : 0;
    frames.push(archRing(arc, 0.107, 0.17+out, { x: cx, y: spring, z: 0.018+out/2 }));
    for (const s of sides) {
      const jamb = cx + s*(w/2+0.052);
      trim.push(blockOn(jamb, y, 0.016, 0.104, spring-y+0.038, 0.15));
      if (out) trim.push(blockOn(jamb, y, out, 0.104, spring-y+0.038, 0.15));
      stops.push(blockOn(jamb, y+0.04, out+0.1, 0.036, spring-y-0.062, 0.024));
      K.box(wall, K.m.oak, jamb, spring, out+0.03, 0.19, 0.086, 0.23);
    }
    transoms.push(plate(arc.points.map(([a,b]) => [cx+a, spring+b]), 0.016, out-0.064));
    trim.push(blockOn(cx, spring-0.034, out-0.023, w, 0.068, 0.092));
    for (let i = 2; i < arc.points.length-1; i += 2) {
      const [a,b] = arc.points[i];
      fans.push(bar([cx+a*0.12,spring,out-0.028], [cx+a,spring+b,out-0.028], 0.018, 5));
    }
    if (y === 0) continue;
    glass.push(blockOn(cx, y, out-0.064, w, spring-y, 0.016));
    for (const i of [-1, 0, 1]) sashes.push(blockOn(cx+i*w/4, y, out-0.032, 0.047, spring-y, 0.075));
    sashes.push(blockOn(cx, 1.446, out-0.023, w, 0.068, 0.092));
    K.box(wall, paint.blue, cx, y, out-0.012, w+0.33, 0.095, 0.38);
    K.box(wall, K.m.oak, cx, y-0.081, out+0.053, w+0.19, 0.072, 0.145);
  }
  for (const [pieces, material, name] of [
    [frames, paint.blue, 'archedHeads'], [trim, paint.blue, 'surrounds'], [glass, K.m.flutedGlass, 'glazing'],
    [sashes, paint.white, 'mullions'], [fans, paint.white, 'fanlights'],
    [transoms, paint.transom, 'transoms'], [stops, paint.white, 'jambBeads'],
  ]) emit(K, wall, material, concat(...pieces), { name });
  frieze(K, wall, width, 0.36, 3.31, 0.036);
  for (const h of [3.1, 3.54]) K.box(wall, paint.blue, 0, h, 0.018, width, 0.075, 0.19);
}

function stationClock(K, parent, paint) {
  const clock = K.anchor(parent, 'stationClock', 0, 3.38, -1.33);
  K.cyl(clock, paint.blue, 0, 0, 0, 0.55, 0.22, 48).rotation.x = halfPi;
  K.cyl(clock, K.m.porcelain, 0, 0, 0.112, 0.479, 0.025, 48).rotation.x = halfPi;
  K.ring(clock, K.m.brass, 0, 0, 0.125, 0.49, 0.026, 48).rotation.x = 0;
  for (let i = 0; i < 12; i++) {
    const a = Math.PI*i/6;
    K.box(clock, paint.blue, 0.399*Math.sin(a), 0.399*Math.cos(a), 0.133,
      i%3 ? 0.024 : 0.046, 0.085, 0.015).rotation.z = -a;
  }
  const hands = [0.255, 0.344].map((length, i) => {
    const pivot = K.dynamic(clock, i ? 'minuteHand' : 'hourHand', 0, 0, 0.15 + i*0.022);
    K.box(pivot, paint.blue, 0, length*0.45, 0, i ? 0.028 : 0.049, length*1.1, 0.018);
    return pivot;
  });
  K.egg(clock, K.m.brass, 0, 0, 0.192, 0.046);
  function setClock(minutes) {
    if (!Number.isFinite(minutes)) throw new RangeError('Expected finite minutes since midnight');
    hands[0].rotation.z = -(minutes % 720)*Math.PI/360;
    hands[1].rotation.z = -(minutes % 60)*Math.PI/30;
  }
  setClock(610);
  return { clock, setClock };
}

// A shallow copper vault springs from the two inner posts and dies into the hall eaves.
function entrance(K, awning, paint) {
  const arc = archCurve('segmental', 3.28, { rise: 0.92, segments: 24 });
  const edge = arc.points.map(([x,y]) => [x,3.05+y]);
  const at = (u,v) => {
    const [x,y] = edge[Math.round(u*(edge.length-1))];
    return [x, y*(1-v)+3.64*v, -1.29-3.75*v];
  };
  const vault = shell(edge.length-1, 1, at, (u,v) => {
    const [x,y,z] = at(u,v);
    return [x,y+0.076,z];
  });
  const cover = emit(K, awning, K.m.verdigris, vault, { name: 'barrelCanopy' });
  const rim = archRing(arc, 0.09, 0.16, { y: 3.05, z: -1.355 });
  emit(K, awning, paint.white, rim, { name: 'archedVerge' });
  emit(K, awning, paint.blue, plate([[-1.64,2.97],...edge,[1.64,2.97]], 0.09, -1.472),
    { name: 'clockPediment' });
  const ribs = [], rays = [];
  for (let i = 2; i < edge.length-1; i += 2) {
    const [x,y,z] = at(i/(edge.length-1),0);
    ribs.push(beam([x,y+0.077,z], [x,3.717,-5.04], 0.03, 0.036));
    rays.push(beam([x*0.22,3.11,-1.42], [x,y+0.015,-1.42], 0.036, 0.036));
  }
  const seams = emit(K, awning, K.m.verdigris, concat(...ribs), { name: 'vaultSeams' });
  emit(K, awning, K.m.oak, concat(...rays), { name: 'sunburst' });
  return [cover, seams];
}

function portals(K, hall, paint) {
  // Deeper jambs and a second arched casing give the passage a visible reveal.
  const head = archCurve('segmental', 2.8, { rise: 0.54, segments: 16 });
  for (const s of sides) {
    const portal = K.group(hall, 0, 0, s*3.5);
    if (s < 0) portal.rotation.y = Math.PI;
    emit(K, portal, K.m.oak, archRing(head, 0.139, 0.39, { y: 2.42, z: 0.203 }), { name: 'portalArch' });
    emit(K, portal, paint.blue, archRing(head, 0.087, 0.088, { y: 2.42, z: 0.411 }), { name: 'portalCasing' });
    for (const end of sides) {
      const x = end*1.49;
      K.boxOn(portal, K.m.oak, x, 0, 0.195, 0.18, 2.44, 0.391);
      K.boxOn(portal, paint.blue, x, 0, 0.406, 0.173, 2.435, 0.09);
      K.boxOn(portal, K.m.travertine, x, 0, 0.235, 0.24, 0.35, 0.492);
      K.box(portal, paint.white, x, 2.417, 0.235, 0.239, 0.106, 0.493);
    }
  }
}

// Project in the awning frame even where the vault turns steeply near its springing.
function cladCanopy(K, parts) {
  const bounds = new K.T.Box3(), p = K.V();
  for (const mesh of parts) {
    mesh.updateMatrix();
    const { position, uv } = mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(mesh.matrix);
      bounds.expandByPoint(p);
      uv.setXY(i, p.x, p.z);
    }
  }
  const { x: width, z: depth } = bounds.getSize(K.V());
  const metal = createRoofMetal(K, { width, depth, seed: 'pierCanopy', finish: 'verdigris' });
  for (const mesh of parts) {
    mesh.material = metal;
    const { uv } = mesh.geometry.attributes;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (uv.getX(i) - bounds.min.x) / width, (uv.getY(i) - bounds.min.z) / depth);
    }
  }
}

function canopy(K, deck, paint) {
  const awning = K.anchor(deck, 'canopy');
  const slope = 0.15;
  const sheets = entrance(K, awning, paint);
  for (const s of sides) {
    const wing = K.box(awning, K.m.verdigris, s*5.04, 3.29, -3.24, 6.84, 0.12, 3.7 / Math.cos(slope));
    wing.rotation.x = slope;
    sheets.push(wing);
    K.box(awning, K.m.oak, s*8.414, 3.225, -3.24, 0.116, 0.17, 3.71 / Math.cos(slope)).rotation.x = slope;
  }
  K.box(awning, paint.blue, 0, 2.94, -1.43, 16.92, 0.19, 0.17);
  frieze(K, awning, 16.74, 0.153, 2.94, -1.374);
  K.box(awning, paint.white, 0, 2.82, -1.43, 16.93, 0.064, 0.18);
  const seams = [], teeth = [];
  for (let i = -20; i <= 20; i++) {
    if (Math.abs(i) >= 4) seams.push(beam([i*0.41, 3.637, -5.08], [i*0.41, 3.08, -1.4], 0.029, 0.043));
    teeth.push(blockOn(i*0.41, 2.715, -1.43, 0.13, 0.08, 0.155));
  }
  sheets.push(emit(K, awning, K.m.verdigris, concat(...seams), { name: 'standingSeams' }));
  cladCanopy(K, sheets);
  emit(K, awning, paint.white, concat(...teeth), { name: 'dentils' });
  K.box(awning, K.m.oak, 0, 2.867, -1.72, 16.32, 0.172, 0.148);
  const bracket = knee(0.86, 0.619, 0.111);
  for (const x of [-7.86,-4.7,-1.56,1.56,4.7,7.86]) {
    K.boxOn(awning, paint.blue, x, 0, -1.72, 0.145, 2.99, 0.145);
    K.boxOn(awning, paint.white, x, 0, -1.72, 0.225, 0.42, 0.225);
    for (const h of [0.43, 2.29, 2.69]) K.box(awning, K.m.oak, x, h, -1.72, 0.21, 0.076, 0.21);
    K.box(awning, K.m.walnut, x, 3.132, -3.26, 0.13, 0.195, 3.67).rotation.x = slope;
    for (const s of sides) {
      if (Math.abs(x + s*0.74) > 8.45) continue;
      const brace = emit(K, awning, paint.blue, bracket, { x, y: 2.834, z: -1.72, name: 'piercedKnee' });
      if (s < 0) brace.rotation.y = Math.PI;
    }
    emit(K, awning, K.m.oak, bracket, { x, y: 2.902, z: -1.72, name: 'rafterKnee' }).rotation.y = halfPi;
  }
  for (const x of [-6.3, -3.14, 3.14, 6.3]) {
    K.cyl(awning, K.m.bronzeDark, x, 2.97, -3.18, 0.022, 0.55);
    K.cyl(awning, K.m.verdigris, x, 2.722, -3.18, 0.185, 0.104, 20, 0.071);
    const globe = K.anchor(awning, 'pendant.' + x, x, 2.565, -3.18);
    K.egg(globe, K.m.gasGlow, 0, 0, 0, 0.127, 0.166, 0.127);
    tagEmitter(awning, { id: deck.parent.name + '.pendant.' + x, source: 'tungsten', anchor: globe,
      size: [0.254,0.332], lumens: 470, shadow: false });
  }
  return stationClock(K, awning, paint);
}

// Each course has a thick down-slope lip. Keep the staggered tile map running across
// the fall of each face, including the triangular slopes at the ends of the ridge.
function tiledHip(K, roof, paint, w, d, rise) {
  const count = Math.round(d/0.29), run = d/count, ridge = w-d;
  const caps = [];
  for (let face = 0; face < 4; face++) {
    const half = face%2 ? d : w, depth = face%2 ? w : d;
    const courses = [];
    for (let i = 0; i < count; i++) {
      const at = (u,v,top) => {
        const t = i*run+v*(run+(i < count-1 ? 0.032 : 0));
        return [(2*u-1)*(half-t), rise*t/d + (top ? 0.202-0.038*v : 0.126), depth-t];
      };
      courses.push(shell(1, 1, (u,v) => at(u,v,false), (u,v) => at(u,v,true)));
    }
    const tiles = emit(K, roof, K.m.terracotta, concat(...courses), { name: 'pantileCourses' });
    tiles.rotation.y = face*halfPi;
    const { position, normal, uv } = tiles.geometry.attributes;
    for (let i = 0; i < uv.count; i++) {
      if (Math.abs(normal.getY(i)) > 0.5) uv.setXY(i, position.getX(i), 0.05+(depth-position.getZ(i))*0.1/run);
    }
  }
  for (const s of sides) for (const end of sides) {
    caps.push(bar([s*w,0.185,end*d], [s*ridge,rise+0.187,0], 0.104, 10, 0.081));
  }
  const n = Math.ceil(2*ridge/0.42), step = 2*ridge/n;
  for (let i = 0; i < n; i++) {
    const x = -ridge+i*step;
    caps.push(bar([x-0.029,rise+0.181,0], [x+step+0.012,rise+0.181,0], 0.124, 10, 0.094));
  }
  emit(K, roof, K.m.terracotta, concat(...caps), { name: 'ridgeCaps' });
  K.box(roof, K.m.oak, 0, -0.133, 0, 2*w-0.21, 0.105, 2*d-0.21);
  K.box(roof, paint.white, 0, -0.064, 0, 2*w-0.125, 0.046, 2*d-0.125);
  K.box(roof, paint.blue, 0, 0.037, 0, 2*w-0.087, 0.164, 2*d-0.087);
  K.box(roof, K.m.walnut, 0, 0.122, 0, 2*w-0.036, 0.043, 2*d-0.036);
}

function lantern(K, hall, paint) {
  const heads = [], lights = [], mullions = [];
  const openings = [-1.21,0,1.21].map(x => ({
    x, y: 0.267, w: 1.04, h: 0.717, profile: 'segmental', rise: 0.257, segments: 10,
  }));
  for (const op of openings) {
    const arc = archCurve(op.profile, op.w, op), spring = op.y+op.h-op.rise;
    heads.push(archRing(arc, 0.065, 0.14, { x: op.x, y: spring }));
    lights.push(plate([[op.x-op.w/2,op.y], ...arc.points.map(([x,y]) => [op.x+x,spring+y]),
      [op.x+op.w/2,op.y]], 0.02,-0.05));
    mullions.push(blockOn(op.x,op.y,0,0.046,op.h,0.054), blockOn(op.x,spring-0.02,0,op.w,0.04,0.066));
    for (const s of sides) heads.push(blockOn(op.x+s*0.551,op.y,0,0.063,spring-op.y+0.014,0.132));
  }
  const kneePlate = knee(0.59, 0.44, 0.096);
  for (const s of sides) {
    const face = K.group(hall, 0, 3.9, s*4.07);
    if (s < 0) face.rotation.y = Math.PI;
    for (const part of wallPieces({ width: 3.98, height: 1.11, thickness: 0.14, openings })) {
      emit(K, face, paint.boards, part, { name: 'clerestoryWall' });
    }
    emit(K, face, paint.blue, concat(...heads), { name: 'clerestoryArches' });
    emit(K, face, paint.transom, concat(...lights), { name: 'clerestoryLights' });
    emit(K, face, paint.white, concat(...mullions), { name: 'clerestorySashes' });
    K.box(face, K.m.oak, 0, 0.246, 0, 4.13, 0.082, 0.28);
    for (const x of [-1.902,1.902]) {
      K.boxOn(face, paint.blue, x, 0.12, 0.016, 0.15, 1, 0.157);
      emit(K, face, K.m.oak, kneePlate, { x, y: 1.106, name: 'eaveKnee' }).rotation.y = -halfPi;
    }
    K.box(hall, paint.white, s*1.929, 4.45, 0, 0.12, 1.12, 7.994);
    const boards = [];
    for (let i = 0; i < 7; i++) {
      boards.push(blockOn(s*2,3.967+i*0.15,0,0.06,0.143,8.045));
    }
    emit(K, hall, paint.boards, concat(...boards), { name: 'lanternSiding', uv: 'grain' });
    K.box(hall, K.m.verdigris, s*2, 4.031, 0, 0.149, 0.08, 8.128);
  }
  const roof = K.group(hall, 0, 5.18, 0);
  roof.rotation.y = halfPi;
  // Keep the original finial elevation above deck with the ridge turned across the hall.
  const rise = 6.695864 - roof.position.y - 0.18 - 0.436;
  tiledHip(K, roof, paint, 4.74, 2.56, rise);
  for (const s of sides) {
    K.lathe(roof, K.m.verdigris, [[0,0],[0.148,0],[0.118,0.076],[0.053,0.121],[0.096,0.204],
      [0.045,0.285],[0,0.436]], s*(4.74-2.56), rise+0.18, 0, 14);
  }
}

export function buildPavilion(K, deck, paint) {
  const hall = K.anchor(deck, 'waitingHall', 0, 0, -8.5);
  for (const s of sides) {
    facade(K, hall, paint, 16, 0, 3.5*s, s === 1 ? 0 : Math.PI);
    facade(K, hall, paint, 6.7, 7.99*s, 0, s*halfPi);
    for (const end of sides) K.boxOn(hall, paint.blue, s*7.94, 0, end*3.41, 0.215, 3.67, 0.245);
  }
  K.box(hall, K.m.herringboneOak, 0, 0.007, 0, 15.7, 0.014, 6.7);
  portals(K, hall, paint);
  const eave = 0.88, rise = 1.075, pitch = Math.atan(rise/(3.5+eave));
  const roof = createRoof(K, hall, { type: 'hipped', width: 16, depth: 7, eave, pitch,
    cover: K.m.terracotta, wood: K.m.walnut, y: 3.81, name: deck.parent.name + '.roof' });
  tiledHip(K, roof, paint, 8+eave, 3.5+eave, rise);
  lantern(K, hall, paint);
  const benches = [-5.3,5.3].map(x => createParkBench(K, deck, { name: deck.parent.name + '.bench.' + x,
    x, z: -4.42, width: 2.5, materials: { wood: K.m.oak, iron: paint.blue } }));
  return { ...canopy(K, deck, paint), benches, hall };
}
