/** Rıhtım Caddesi facing the pier. Metres, east along +X, sea along +Z. */
import {
  archRing, bar, beam, blockOn, concat, emit, loft, plate, profileX, scatter, slab, sweep,
  turned, wallPieces,
} from './arch/geometry.js';
import { furnishShop, roomDepth } from './karakoy_interiors.js';
import { archCurve } from './arch/rules.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { drawEmblem } from './streetscape/emblems.js';
import { fitText } from './streetscape/lettering.js';
import { move, rectPath } from './streetscape/raster.js';

const sides = [-1, 1];
const count = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const cream = '#FFF6DC', blue = '#174896', cobalt = '#0662C2', wine = '#842D39', ink = '#28282A';

// West lot line, depth, upper floors, pitch, wall finish and shop valance.
// The first three plots fix the scale. The smaller shops share the remaining 38.4 m.
const lots = [
  ['han',      -4.6, 14.3, 4, 3.62, 'ivory'],
  ['iskele',   -9.2, 12.2, 3, 3.22, 'ivory', 'İSKELE', ink, 'condensed'],
  ['afrodit', -15.6, 14.6, 5, 3.04, 'cement', 'BALIK VE IZGARA', blue, 'slab'],
  ['mare',    -19.5, 11.7, 1, 3.62, 'umber', 'MARE KARAKÖY', '#EAB934', 'fatserif'],
  ['derya',   -23.8, 13.5, 4, 3.16, 'white', 'DERYA KAFETERYA', wine, 'script'],
  ['odessa',  -29.2, 13.1, 4, 3.01, 'cement', 'KARAKÖY BALIK DÜRÜM', cobalt, 'slab'],
  ['sinova',  -34.9, 15.1, 5, 3.14, 'slate', 'BY SİNOVA', '#555353', 'roman'],
  ['kilciksiz', -39, 12.4, 3, 3.35, 'sand', 'kılçıksız balık', cobalt, 'script'],
  ['eczane',  -42.2, 13.7, 5, 3.11, 'rose', 'ECZANE', '#9F2436', 'grotesque'],
  ['olimpiyat', -46.4, 13.7, 5, 3.11, 'rose', 'OLİMPİYAT RESTAURANT', blue, 'condensed'],
  ['espresso', -49.9, 14.3, 3, 3.29, 'umber', 'ESPRESSOLAB', ink, 'geometric'],
  ['mado',      -54, 14.3, 3, 3.29, 'sand', 'MADO', '#B82935', 'roman'],
];

function finishes(K) {
  const paint = (name, color, roughness = 0.8, metalness = 0, opts = {}) =>
    K.mat(color, roughness, metalness, { name: 'rihtim.' + name, ...opts });
  // Share the grain across tints. Keep the metre projection on both returns and reveals.
  const finishMap = (kind, span) => {
    const sheet = new Sheet(span,span,256/span);
    sheet.each(surfaceMaterial(kind,{ tone:'#F5F5F5', seed:71 }));
    const map = new K.T.DataTexture(new Uint8Array(sheet.data.buffer),sheet.W,sheet.H);
    map.wrapS = map.wrapT = K.T.RepeatWrapping;
    map.repeat.set(1/span,1/span);
    map.colorSpace = K.T.SRGBColorSpace;
    map.magFilter = K.T.LinearFilter;
    map.minFilter = K.T.LinearMipmapLinearFilter;
    map.generateMipmaps = map.needsUpdate = true;
    return map;
  };
  const lime = { map:finishMap('concrete',3.65), bumpMap:K.tex.plaster, bumpScale:0.017 };
  const render = (name,tint) => paint(name,tint,0.89,0,lime);
  return {
    ivory: render('ivory','#F3EADA'), white: render('whitewash','#FFFBF2'),
    stone: paint('cutStone','#D3CABC',0.85,0,{ ...lime, normalMap:K.tex.travertineNormal }),
    cement: render('concrete','#BDB9AC'), rose: render('rose','#D89F91'), sand: render('sand','#E2CDA7'),
    umber: paint('umber','#865E46',0.69,0,{ map:finishMap('timber',2.56) }), slate: paint('slate','#48565D'),
    lace: paint('lace','#FFF4DE',0.92,0,{ map:K.tex.linen, emissive:0xECD9BD, emissiveIntensity:0.16 }),
    sage: paint('sage','#72958C',0.65), oxblood: paint('lacquer','#902F36',0.34),
    amber: paint('lamplitWall','#EDC89D',0.88,0,{ emissive:0xFFC47D, emissiveIntensity:0.36 }),
    dusk: paint('shadedWall','#697D88',0.91,0,{ emissive:0x82969F, emissiveIntensity:0.18 }),
    windows: paint('windowGlass','#8AB2C4',0.14,0.25,{ transparent:true, opacity:0.135, depthWrite:false }),
    smoked: paint('curtainWall','#447C9B',0.1,0.42,{ transparent:true, opacity:0.218, depthWrite:false }),
    black: paint('charcoal', ink, 0.57), shade: paint('shadow', '#19191B'),
    wood: paint('joinery', '#55362B', 0.42), teal: paint('faience', '#167C89', 0.27),
    gold: paint('gilt', '#C7A363', 0.36, 0.47), iron: paint('iron', '#282930', 0.45, 0.43),
    tile: paint('pantile', '#AA5039'), ridge: paint('ridge', '#CE7352'),
    pane: paint('sashGlass', '#34434E', 0.17, 0.22), sky: paint('sky', '#586975', 0.22, 0.16),
    dark: paint('interior', '#242A31', 0.32, 0.11), mirror: paint('blueGlass', '#477B93', 0.16, 0.41),
    leaf: paint('leaves', '#3A573A'), bud: paint('geranium', '#D34941'),
    sapphire: paint('signBlue', cobalt, 0.41), enamel: paint('enamel', '#F2EFE3', 0.25),
    saffron: paint('wafer', '#DB9B4E'), pink: paint('strawberry', '#E89D8D'),
    glass: paint('displayGlass', '#ACC2C9', 0.14, 0.15, { transparent:true, opacity:0.14, depthWrite:false }),
    globe: paint('opal', '#FFE7B4', 0.47, 0, { emissive: 0xF1B366, emissiveIntensity: 0.34 }),
  };
}

function building(K, root, atlas, m, spec, east) {
  const [id, west, depth, floors, pitch, color, title, cloth, face] = spec;
  const w = east - west, g = K.anchor(root, id, (west + east) / 2);
  const base = id === 'han' ? 4.28 : 3.95, h = base + floors * pitch;
  const wall = m[color], back = 3.16;
  const core=depth-back;
  K.boxOn(g, wall, 0, base, -(core+back)/2, w, h-base, core-back).name = 'upperFloors';
  for (const side of [g, K.anchor(g,'laneRooms',0,0,-depth)]) {
    if (side !== g) side.rotation.y = Math.PI;
    for (const s of sides) K.boxOn(side,wall,s*(w/2-.065),base,-(back+.18)/2,.13,h-base,back-.18);
    for (let f=0; f<floors; f++) {
      const level = K.anchor(side,'furnishedFloor',0,base+f*pitch);
      K.boxOn(level,K.m.walnut,0,0,-(back+.15)/2,w-.25,.08,back-.15);
      upperRoom(K,level,m,w,pitch,id,f,back,side!==g);
    }
  }
  const room = id === 'han' ? 1.6 : roomDepth(id);
  K.boxOn(g, wall, 0, 0, -(depth+room)/2, w, base, depth-room).name = 'shopBlock';
  K.boxOn(g, wall, 0, base-0.24, -room/2, w, 0.24, room);
  for (const s of sides) K.boxOn(g, wall, s*(w/2-0.09), 0, -room/2, 0.18, base-0.24, room);
  return { K, g, m, atlas, id, w, depth, floors, pitch, wall, base, h, title, cloth, face };
}

/** Builds and batches just the row of buildings, including the shop terraces. */
export function buildKarakoyCafes(K, parent) {
  const root = K.anchor(parent, 'karakoyCafes'), atlas = createSheetAtlas(K), m = finishes(K);
  let east = 12.4;
  root.userData.rooms = [];
  for (const lot of lots) {
    const b = building(K, root, atlas, m, lot, east);
    if (b.id === 'han') {
      hanFront(b);
      tiledRoof(b);
    } else {
      upperFloors(b);
      root.userData.rooms.push(shop(b));
      terrace(b);
    }
    laneFront(b);
    east = lot[1];
  }
  atlas.finish();
  K.applyShadowDefaults(root);
  K.bakeStaticGroup(root);
  return root;
}

// Wrought rails. The outer balconies of the han bow both in plan and at the knees.
function balcony(b, x, y, width, depth, { bowed = false, gilt = false, plain = false } = {}) {
  const { K, g, m } = b;
  const bay = K.anchor(g, 'balcony', x, y), r = width/2-0.065;
  const face = u => depth-0.065 + (bowed ? 0.2*(1-u*u) : 0);
  const line = n => count(n+1, i => [r*(2*i/n-1), face(2*i/n-1)]);
  const edge = [[-r,0], ...line(bowed ? 12 : 1), [r,0]];
  const deck = extra => edge.map(([u,z]) => [u*(1+extra/r), z ? z+extra : -0.08]);
  emit(K, bay, m.stone, slab(deck(0.038), -0.18, -0.046), { name: 'balconyBed' });
  emit(K, bay, m.white, slab(deck(0.065), -0.061, 0), { name: 'dripEdge' });
  const rail = gilt ? m.gold : m.iron;
  const rails = [], posts = [], curls = [];
  for (const [h,t] of [[0.1,0.018],[0.84,0.016],[0.99,0.029]]) {
    const section = [[-t,-t], [t,-t], [t,t], [-t,t]];
    rails.push(sweep(edge.map(([u,z]) => [u,h,z]), section, [0,1,0]));
  }
  const n = 2*Math.round(width/(plain ? 0.35 : 0.43));
  for (const [i,[u,z]] of line(n).entries()) {
    const t = i%4 ? 0.012 : 0.021;
    if (bowed) {
      const levels = [[0,0],[0.11,0.04],[0.27,0.135],[0.39,0.125],[0.63,0.032],[0.83,0],[0.99,0]];
      posts.push(sweep(levels.map(([v,d]) => [u+0.33*d*u/r,v,z+d]),
        [[-t,-t],[t,-t],[t,t],[-t,t]], [1,0,0]));
    } else posts.push(blockOn(u,0,z,2*t,0.99,2*t));
    if (i%2 === 0) {
      posts.push(blockOn(u,0.88,z,0.075,0.071,0.075));
      if (!plain) posts.push(blockOn(u,0.97,z,0.045,0.074,0.045));
    }
    if (plain || i%2 === 0) continue;
    // Paired S-scrolls with a turned-in tip between the stanchions.
    for (const s of sides) {
      const path = [[0.066,0.22],[0.119,0.19],[0.159,0.234],[0.151,0.31],[0.024,0.465],
        [0.019,0.54],[0.142,0.655],[0.16,0.731],[0.119,0.786],[0.056,0.776],[0.06,0.718]];
      curls.push(sweep(path.map(([a,v]) => [u+s*a,v,z+(bowed ? 0.142*Math.sin((0.85-v)*2.64) : 0.012)]),
        [[-0.009,-0.012],[0.009,-0.012],[0.009,0.012],[-0.009,0.012]], [0,0,1]));
    }
  }
  for (const s of sides) {
    const steps = Math.ceil(face(1)/0.17);
    for (let j = 0; j < steps; j++) posts.push(blockOn(s*r,0,face(1)*j/steps,0.025,0.99,0.025));
    if (bowed) {
      const a = s*(r-0.24);
      emit(K, bay, m.ivory, profileX([[0,-0.16],[0.72,-0.16],[0.69,-0.26],
        [0.53,-0.28],[0.46,-0.39],[0.28,-0.43],[0.2,-0.61],[0,-0.68]],0.19,a));
      K.box(bay, m.white, a, -0.24, 0.37, 0.28, 0.095, 0.77);
    }
  }
  emit(K, bay, rail, concat(...posts), { name: 'balusters' });
  emit(K, bay, rail, concat(...rails), { name: 'handrails' });
  if (curls.length) emit(K, bay, rail, concat(...curls), { name: 'scrollwork' });
}

// Intersect each line x = k + slope*y with the sampled arch and its chord.
// Both families stop at the actual reveal, even on the pointed heads.
function fanlight(K, g, m, arc, y) {
  const bars = [], points = arc.points;
  for (const sign of sides) {
    const slope = sign*0.78;
    for (let i = -6; i <= 6; i++) {
      const hits = [], k = (i+0.23)*0.202;
      points.forEach(([u,v], j) => {
        const [a,b] = points[(j+1)%points.length];
        const d = u-slope*v-k, e = a-slope*b-k;
        if ((d < 0) === (e < 0)) return;
        const t = d/(d-e);
        hits.push([u+t*(a-u), y+v+t*(b-v), -0.072+sign*0.008]);
      });
      if (hits.length === 2) bars.push(beam(hits[0], hits[1], 0.024, 0.019));
    }
  }
  emit(K, g, m.wood, concat(...bars), { name: 'lattice' });
}

function hanWindow(b, i, floor) {
  const { K, g, m, base, pitch } = b;
  const outer = Math.abs(i) === 2, door = outer && floor > 0, top = floor === 3;
  const x = outer ? Math.sign(i)*7.04 : i*3.72, y = base+pitch*floor;
  const z = outer ? 0 : 0.89, bay = outer ? 2.92 : 3.72;
  const w = top && !outer ? 2.34 : outer ? 1.58 : 1.76;
  const sill = door ? 0.12 : 0.87, head = top ? 3.01 : 3.13;
  const frame = K.anchor(g, 'archedBay', x, y, z);
  const op = { x: 0, y: sill, w, h: head-sill, segments: 16, rise: 0.55,
    profile: floor === 2 || (outer && top) ? 'drop' : top ? 'tudor' : 'segmental', sharpness: 0.646 };
  const arc = archCurve(op.profile,w,op), spring = head-arc.rise;
  for (const part of wallPieces({ width: bay, height: pitch, thickness: 0.228, openings: [op] })) {
    emit(K, frame, m.ivory, part, { name: 'windowReveal' });
  }
  const headPath = arc.points.map(([u,v]) => [u,spring+v]);
  emit(K, frame, m.windows, plate([[-w/2,sill], ...headPath, [w/2,sill]],0.027,-0.153), { name: 'glazing' });
  windowRoom(b,frame,0,sill,w,head-sill,i+2,floor);
  emit(K, frame, m.white, archRing(arc,0.157,0.215,{ y:spring, z:-0.029 }), { name: 'carvedArch' });
  emit(K, frame, m.stone, archRing(arc,0.044,0.071,{ y:spring, z:0.071 }));
  if (top && !outer) {
    emit(K, frame, m.stone, archRing(arc,0.302,0.064,{ y:spring, z:0.002 }));
    emit(K, frame, m.white, archRing(arc,0.247,0.06,{ y:spring, z:0.028, count:11, joint:0.011 }));
  } else {
    // Carved rectangular hood with recessed spandrels.
    const side = w/2+0.173;
    for (const s of sides) K.box(frame,m.stone,s*side,(sill+head+0.23)/2,0.037,0.058,head+0.23-sill,0.094);
    K.box(frame,m.white,0,head+0.222,0.045,2*side+0.144,0.085,0.16);
  }
  const span = spring-sill;
  for (const s of sides) {
    const a = s*(w/2+0.061);
    K.boxOn(frame,m.white,a,sill,0.018,0.131,span,0.136);
    K.boxOn(frame,m.wood,s*(w/2-0.022),sill,-0.073,0.064,span,0.116);
    K.box(frame,m.white,a,spring,0.046,0.214,0.084,0.193);
    K.boxOn(frame,m.stone,a,sill,0.035,0.183,0.13,0.166);
    K.boxOn(frame,m.wood,s*w/4,sill,-0.088,0.041,span,0.083);
    if (top || door) K.boxOn(frame,m.wood,s*w/4,spring,-0.091,0.035,arc.rise*0.8,0.071);
    if (floor === 2 || top) {
      const u = s*(w/2+0.022), v = head+0.021;
      const rosette = count(16, j => [u+(j%2 ? 0.049 : 0.09)*Math.sin(j*Math.PI/8),
        v+(j%2 ? 0.049 : 0.09)*Math.cos(j*Math.PI/8)]);
      emit(K,frame,m.stone,plate(rosette,0.043,0.065));
    }
  }
  K.boxOn(frame,m.wood,0,sill,-0.063,0.073,span,0.112);
  K.box(frame,m.wood,0,spring,-0.062,w,0.089,0.129);
  K.box(frame,m.wood,0,sill+span*0.33,-0.086,w,0.046,0.088);
  K.box(frame,m.white,0,sill-0.032,0.035,w+0.38,0.105,0.365);
  fanlight(K,frame,m,arc,spring);
  if (door) balcony(b,x,y+0.085,2.32,0.84,{ bowed:true });
  else {
    K.box(frame,m.stone,0,0.456,0.025,w+0.183,0.483,0.086);
    K.box(frame,m.white,0,0.456,0.072,w+0.105,0.392,0.052);
    const n = top ? 7 : 5, step = (w-0.14)/n;
    for (let j=0; j<n; j++) {
      const a = step*(j-(n-1)/2);
      K.box(frame,K.m.zellige,a,0.464,0.104,step-0.029,0.244,0.025);
      emit(K,frame,m.ivory,plate([[a-0.089,0.464],[a,0.561],[a+0.089,0.464],[a,0.367]],0.023,0.12));
    }
  }
}

function hanFront(b) {
  const { K, g, m, base, pitch, h, w } = b;
  for (let f=0; f<4; f++) {
    for (let i=-2; i<=2; i++) hanWindow(b,i,f);
    K.boxOn(g,K.m.walnut,0,base+f*pitch,.285,11.16,.08,.87);
    for (const s of sides) K.boxOn(g,m.ivory,s*5.519,base+f*pitch,.341,.122,pitch,.709);
    for (const s of sides) K.box(g,m.white,s*7.04,base+f*pitch,0.027,2.92,0.117,0.259);
    K.box(g,m.white,0,base+f*pitch,0.48,11.32,0.135,1.064);
    K.box(g,m.stone,0,base+f*pitch-0.082,0.49,11.23,0.057,0.978);
  }
  for (const i of [-1.5,-0.5,0.5,1.5]) {
    const x = i*3.72;
    K.boxOn(g,m.white,x,base+0.08,0.91,0.304,h-base-0.13,0.131);
    for (let f=0; f<4; f++) {
      const y = base+f*pitch;
      const a = y+0.58, v = y+(f === 3 ? 1.73 : 3.37);
      emit(K,g,m.teal,plate([[x,a-0.12],[x-0.062,a],[x-0.062,v],[x,v+0.118],
        [x+0.062,v],[x+0.062,a]],0.038,0.986),{ name:'faienceInlay' });
      K.egg(g,m.teal,x,y+0.297,0.992,0.112,0.112,0.068,9);
      K.box(g,m.ivory,x,y+3.486,0.94,0.416,0.112,0.209);
    }
    for (const s of sides) {
      const a = x+s*0.184;
      emit(K,g,m.stone,profileX([[0,base],[1.032,base],[1.032,base-0.17],[0.934,base-0.23],
        [0.91,base-0.35],[0.718,base-0.348],[0.568,base-0.396],[0.381,base-0.564],
        [0.28,base-0.817],[0.158,base-0.92],[0,base-0.92]],0.218,a),{ name:'orielConsole' });
      K.box(g,m.white,a,base-0.192,0.502,0.288,0.115,1.109);
    }
  }
  for (const s of sides) {
    K.boxOn(g,m.stone,s*8.33,base,0.034,0.264,h-base,0.145);
    for (let j=0; j<25; j++) K.box(g,m.ivory,s*8.33,base+0.29+j*0.572,0.083,0.304,0.533,0.087);
  }
  // The ground storey was screened off during works.
  K.boxOn(g,m.slate,0,0,-0.69,w-0.35,base-0.24,1.38);
  for (let j=0; j<16; j++) {
    const x = (j-7.5)*1.06;
    K.boxOn(g,j%4 === 1 ? m.cement : m.stone,x,0.025,0.087,1.044,3.482,0.094);
    for (let i=-3; i<=3; i++) K.boxOn(g,m.stone,x+i*0.133,0.057,0.141,0.034,3.416,0.033);
    for (const y of [0.213,1.748,3.333]) K.box(g,m.slate,x-0.42,y,0.165,0.039,0.039,0.017);
  }
  for (const y of [0.092,3.475]) K.box(g,m.slate,0,y,0.179,w,0.117,0.088);
  K.box(g,m.ivory,0,3.805,0.013,w,0.499,0.192);
  for (const s of sides) K.box(g,m.slate,3.18+s*1.051,1.741,0.193,0.083,3.444,0.08);
  K.box(g,m.slate,3.18,1.72,0.195,0.052,3.424,0.072);
  K.box(g,m.iron,3.18,1.14,0.249,0.373,0.067,0.069);
  K.box(g,m.white,0,h-0.026,0.428,w,0.215,1.29);
}

// Four hipped slopes. Taper each course at both ends to meet the hip caps.
function tiledRoof(b) {
  const { K, g, m, h, depth, w } = b;
  const eave = h+0.397, front = 1.47, half = (depth+front)/2, z = front-half, rise = 2.09;
  const roof = K.anchor(g,'hippedRoof',0,eave,z);
  for (const [up,out,height] of [[0.021,0.993,0.21],[0.139,1.184,0.082],[0.239,1.299,0.184],[0.354,front,0.109]]) {
    K.box(g,m.white,0,h+up,(out-depth)/2,w,height,depth+out);
  }
  for (let i=-21; i<=21; i++) K.box(g,m.ivory,0.39*i,h+0.025,1.078,0.184,0.225,0.237);
  const rectangle = (v) => {
    const a = w/2-v*half, d = half*(1-v);
    return [[-a,rise*v,-d],[a,rise*v,-d],[a,rise*v,d],[-a,rise*v,d]];
  };
  emit(K,roof,m.tile,loft([rectangle(0),rectangle(0.997)]),{ name:'roofBody', crease:0.12 });
  const hips = [], rolls = [], courses = [];
  const ridge = w/2-half;
  for (const s of sides) {
    for (const t of sides) hips.push(bar([s*(w/2-0.089),0.058,t*(half-0.065)],
      [s*ridge,rise+0.074,t*0.018],0.092,8));
    for (const across of [true,false]) {
      const arm = across ? w/2 : half;
      const at = (a,v,lift) => {
        const d = s*(arm-v*half+(across ? -ridge : ridge)), y = rise*v+lift;
        return across ? [a,y,d] : [d,y,a];
      };
      const n = Math.floor(arm/0.124);
      for (let i=0; i<n; i++) {
        const a = arm*((2*i+1)/n-1), v = Math.min(0.994,(arm-Math.abs(a))/half);
        rolls.push(bar(at(a,0.002,0.014),at(a,v,0.014),0.036,5));
      }
      for (let i=1; i<31; i++) {
        const v = i/31, end = arm-v*half;
        courses.push(beam(at(-end,v,0.012),at(end,v,0.012),0.045,0.034));
      }
    }
  }
  hips.push(bar([-ridge,rise+0.07,0],[ridge,rise+0.07,0],0.119,9));
  emit(K,roof,m.ridge,concat(...rolls),{ name:'tileRolls' });
  emit(K,roof,m.ridge,concat(...courses),{ name:'tileLaps' });
  emit(K,roof,m.stone,concat(...hips),{ name:'ridgeCaps' });
  for (const s of sides) {
    const dormer = K.anchor(roof,'dormer',s*2.22,0,half-1.21);
    K.box(dormer,m.umber,0,0.692,-1.38,1.19,0.821,2.76);
    K.box(dormer,m.dark,0,0.734,0.031,1.018,0.697,0.068);
    K.box(dormer,m.wood,0,0.734,0.077,0.054,0.697,0.063);
    emit(K,dormer,m.wood,plate([[-0.6,1.082],[0,1.413],[0.6,1.082]],2.72,-1.352));
    for (const t of sides) {
      K.box(dormer,m.tile,t*0.34,1.276,-1.27,0.826,0.114,2.998).rotation.z = -t*0.489;
      K.box(dormer,m.ivory,t*0.34,1.245,0.242,0.821,0.065,0.062).rotation.z = -t*0.489;
    }
  }
  K.boxOn(roof,m.umber,-0.91,1.51,-1.95,0.68,1.44,0.728);
  K.boxOn(roof,m.tile,-0.91,2.91,-1.95,0.805,0.173,0.854);
}

function pediment(b) {
  const { K, g, m, w, h } = b;
  const a = w/2-0.112, rise = b.id === 'iskele' ? 0.971 : 0.788;
  const crown = K.anchor(g,'pediment',0,h);
  emit(K,crown,m.ivory,plate([[-a,0],[0,rise],[a,0]],0.414,0.018));
  emit(K,crown,m.stone,plate([[-a*0.67,0.135],[0,rise-0.164],[a*0.67,0.135]],0.101,0.214));
  for (const s of sides) {
    emit(K,crown,m.white,beam([0,rise,0.081],[a*s,0,0.081],0.567,0.135));
    K.box(crown,m.stone,s*(a-0.172),0.088,0.093,0.344,0.311,0.385);
    K.box(crown,m.white,s*(a-0.172),0.26,0.093,0.41,0.088,0.43);
  }
  K.cyl(crown,m.ivory,0,rise*0.421,0.266,0.199,0.088,16).rotation.x = Math.PI/2;
  K.cyl(crown,m.teal,0,rise*0.421,0.314,0.117,0.044,16).rotation.x = Math.PI/2;
  K.box(crown,m.white,0,0,0.103,w,0.147,0.68);
}

function flatRoof(b) {
  const { K, g, m, w, depth, id, h, wall } = b;
  K.boxOn(g,m.stone,0,h,-depth/2+0.081,w,0.185,depth+0.162);
  const parapet = id === 'iskele' || id === 'kilciksiz' ? 0.15 : 0.51;
  for (const s of sides) {
    K.boxOn(g,wall,s*(w/2-0.076),h+0.18,-depth/2,0.148,parapet,depth);
    K.boxOn(g,wall,0,h+0.18,(s-1)*(depth-0.16)/2,w-0.3,parapet,0.169);
    K.box(g,m.stone,0,h+0.185+parapet,(s-1)*(depth-0.16)/2,w,0.098,0.267);
  }
  if (id === 'iskele' || id === 'kilciksiz') pediment(b);
  if (id === 'mare') return;
  const unit = K.anchor(g,'roofPlant',w*0.116,h+0.185,-depth*0.6);
  K.boxOn(unit,m.cement,0,0,0,w*0.513,1.438,3.18);
  K.boxOn(unit,m.stone,0,1.429,0,w*0.531,0.125,3.346);
  K.boxOn(unit,m.slate,0,0.413,1.622,1.118,0.716,0.094);
  for (let j=0; j<6; j++) K.box(unit,m.cement,0,0.465+j*0.116,1.672,1.13,0.042,0.081);
  if (id === 'afrodit' || id === 'derya' || id === 'olimpiyat') {
    K.cylOn(unit,K.m.steel,-0.52,1.528,0,0.028,2.02,7);
    for (let i=0; i<4; i++) K.box(unit,m.iron,-0.52,3.441-i*0.159,0,0.74+i*0.16,0.023,0.026);
    K.cylOn(unit,m.slate,0.473,1.52,-0.67,0.139,1.04,10);
    K.cylOn(unit,m.stone,0.473,2.55,-0.67,0.243,0.115,10,0.059);
  }
}

function flowers(b, x, y, z, width) {
  const { K, g, m } = b;
  const bed = K.anchor(g,'windowBox',x,y,z);
  K.boxOn(bed,m.umber,0,0,0,width,0.226,0.265);
  K.boxOn(bed,m.tile,0,0.184,0,width+0.046,0.074,0.301);
  for (const s of sides) K.boxOn(bed,m.iron,s*width*0.39,-0.026,0.126,0.055,0.28,0.057);
  const leaves = [], blossoms = [];
  for (let j=0; j<Math.round(width*7); j++) {
    const u = (j+0.5)/Math.round(width*7)*width-width/2;
    const v = 0.307+0.188*scatter(x,y,j), a = 0.08*Math.sin(j*1.7);
    leaves.push(turned([[0.038,0.207],[0.127,0.319],[0.074,v+0.018]],5,u,a));
    for (const s of sides) {
      leaves.push(bar([u,0.285,a],[u+s*0.13,v*0.88,0.2],0.053,4,0.016));
      blossoms.push(turned([[0.034,v-0.053],[0.068,v],[0.023,v+0.052]],5,u+s*0.058,a+0.037*s));
    }
  }
  emit(K,bed,m.leaf,concat(...leaves),{ name:'foliage' });
  emit(K,bed,m.bud,concat(...blossoms),{ name:'flowers' });
}

// The rooms share a floor across the whole frontage. The view along the
// street picks up the side returns more often than the far wall.
function upperRoom(K,g,m,w,pitch,id,f,depth,lane) {
  const k = scatter(id,f,lane), dining = ['mare','afrodit','odessa','sinova'].includes(id);
  const room = K.anchor(g,'salon',0,.08), span = w-.26, right = span/2;
  const upholstery = [m.teal,m.oxblood,m.sage,m.saffron,m.rose][Math.floor(5*k)];
  const timber = k<.43 ? K.m.walnut : m.wood, wall = k<.37 ? m.amber : k<.72 ? m.dusk : m.sand;
  const box = (a,x,y,z,u,v,d) => K.boxOn(room,a,x,y,z,u,v,d);
  box(wall,0,0,-depth+.036,span,pitch-.08,.072);
  for (const s of sides) box(wall,s*(right-.019),0,-1.669,.038,pitch-.08,2.958);
  // Book spines, fine shelves and a lower cupboard on the return.
  const east = K.anchor(room,'bookcase',right-.038,0,-1.069);
  east.rotation.y = -Math.PI/2;
  const shelf = (a,x,y,z,u,v,d) => K.boxOn(east,a,x,y,z,u,v,d);
  shelf(timber,0,0,.185,1.364,.785,.37);
  for(const s of sides){
    shelf(k<.5?m.sage:m.umber,s*.332,.073,.381,.641,.654,.03);
    shelf(m.gold,s*.069,.591,.406,.038,.084,.022);
    shelf(timber,s*.667,.785,.152,.042,1.531,.304);
  }
  const spines = [m.oxblood,m.lace,m.saffron,m.sage,m.teal,m.sand,m.rose,m.slate];
  for(let j=0;j<=4;j++){
    const y=.785+.372*j;
    shelf(timber,0,y,.161,1.312,.039,.322);
    if(j===4)break;
    for(let i=0;i<9;i++){
      const t=scatter(id,f,j,i,lane);
      if(t<.156)continue;
      shelf(spines[Math.floor(t*8)],(i-4)*.139,y+.039,.171,.127,.18+.141*t,.225);
    }
  }
  function chair(x,z,yaw){
    const seat=K.anchor(room,'sideChair',x,0,z);
    seat.rotation.y=yaw;
    for(const s of sides){
      K.boxOn(seat,timber,.18*s,0,.182,.045,.446,.045);
      K.boxOn(seat,timber,.18*s,0,-.182,.045,.917,.045);
    }
    K.boxOn(seat,upholstery,0,.422,0,.452,.078,.439);
    K.boxOn(seat,upholstery,0,.619,-.181,.387,.285,.073);
    K.boxOn(seat,timber,0,.904,-.181,.448,.052,.081);
  }
  function shade(x,z,y,standing){
    if(standing)K.cylOn(room,timber,x,0,z,.183,.037,9);
    K.cylOn(room,m.gold,x,standing ? .037 : y,z,.019,standing ? y-.037 : pitch-.08-y,6);
    K.cylOn(room,k<.24?m.saffron:m.globe,x,y-.176,z,.24,.289,10,.133);
    K.egg(room,m.globe,x,y-.17,z,.103,.085,.103,7);
  }
  function plant(x,y,z){
    K.cylOn(room,k<.5?m.tile:m.enamel,x,y,z,.102,.249,8,.148);
    for(let j=-2;j<=2;j++){
      const h=j===0?.279:.222;
      K.egg(room,j%2?m.leaf:m.sage,x+j*.093,y+.211+h*.72,z+.061*(j%2),.086,h,.081,6).rotation.z=-j*.514;
    }
  }
  // Window tables and pendants are staggered across the panes, independent
  // of the transom spacing. Leave a clear path behind the chairs.
  if (dining) {
    const n=span>4.64 ? 3 : 2, step=(span-.508)/n;
    for(let i=0;i<n;i++){
      const x=-right+.072+step*(i+.5),z=-.785-.206*scatter(id,i,f);
      K.cylOn(room,timber,x,0,z,.207,.047,9);
      K.cylOn(room,m.iron,x,.047,z,.053,.681,7);
      K.cylOn(room,id==='mare'?K.m.oak:m.lace,x,.728,z,.388,.062,14);
      chair(x,z-.617,.32*(i%2?1:-1));
      K.cylOn(room,m.teal,x+.142,.79,z,.068,.177,8,.046);
      K.cylOn(room,m.enamel,x-.149,.79,z-.07,.119,.027,10);
      if(i%2===0||k>.33)shade(x,z,1.993+.225*k,false);
    }
    box(timber,-.095,0,-2.694,span-.44,.341,.586);
    box(upholstery,-.095,.341,-2.694,span-.44,.148,.586);
    box(upholstery,-.095,.489,-2.929,span-.44,.632,.107);
  } else {
    const bays=id==='han'?5:span>4.63?2:1,step=(span-.54)/bays;
    for(let j=0;j<bays;j++){
      const x=-right+.066+step*(j+.5),t=scatter(id,j,f,lane,3);
      const z=-.785-.113*t;
      if(t>.43){
        box(timber,x,.735,z,1.358,.068,.635);
        for(const s of sides)box(timber,x+s*.614,0,z,.074,.735,.566);
        chair(x+.071,z-.546,-.37);
        if(t>.72)plant(x+.382,.803,z);
        else {
          box(m.iron,x+.331,.803,z,.283,.139,.086);
          box(m.slate,x+.331,.942,z,.523,.336,.06);
          box(m.dusk,x+.331,.963,z+.034,.48,.289,.012);
        }
        for(let i=0;i<3;i++)box(spines[i+2],x-.376,.803+.046*i,z,.354,.046,.27).rotation.y=.052*i;
        shade(x-.293,z,1.887+k*.311,false);
      } else {
        chair(x-.241,-.967,.574);
        shade(x+.33,-.627,1.529,true);
        plant(x+.436,0,-1.352);
      }
      box(timber,x,0,-2.641,1.841,.262,.767);
      box(upholstery,x,.262,-2.641,1.841,.199,.767);
      box(upholstery,x,.461,-2.924,1.841,.537,.201);
      for(const s of sides){
        box(upholstery,x+s*.851,.461,-2.638,.139,.251,.761);
        box(s>0?m.lace:m.saffron,x+s*.49,.461,-2.717,.391,.381,.168).rotation.x=-.17;
      }
    }
  }
  const n=Math.max(1,Math.floor(span/1.86));
  for(let i=0;i<n;i++){
    const x=(i-(n-1)/2)*span/n;
    box(timber,x,1.283,-3.061,1.28,.874,.054);
    box(m.lace,x,1.335,-3.029,1.166,.763,.016);
    box(k>.62?m.sky:m.teal,x,1.414,-3.017,1.012,.596,.012);
    box(m.sage,x,1.414,-3.008,1.012,.208,.007);
    K.cyl(room,m.saffron,x+.24,1.821,-3.004,.105,.01,12).rotation.x=Math.PI/2;
  }
}

// Curtains and blinds stay on the window side of the furniture.
function windowRoom(b, floor, x, sill, w, h, index, f, dining = false) {
  const { K, m, id } = b;
  const bay = K.anchor(floor,'windowRoom',x,sill);
  const seed = scatter(id,index,f,!!b.lane);
  const blind = (id === 'sinova' && seed > .49) || (id !== 'han' && seed > .82);
  if (blind) {
    const drop = h*(0.084+0.269*scatter(index,id,f,1));
    const shade = id === 'sinova' ? m.cement : m.sand;
    K.boxOn(bay,shade,0,h-drop,-0.296,w,drop,0.029);
    const slats = count(Math.floor(drop/0.095),j => blockOn(0,h-drop+j*0.095,-0.266,w,0.032,0.052));
    emit(K,bay,m.ivory,concat(...slats),{ name:'venetianBlind' });
  } else if (!dining && seed < .61) {
    const drape = seed < 0.32 ? m.lace : id === 'odessa' ? m.oxblood : seed < 0.49 ? m.sage : m.ivory;
    for (const s of sides) {
      const fullness = w*(0.072+0.114*scatter(id,index,s,f));
      const cloth = z => (u,v) => [
        s*(w/2-0.009-u*fullness*(1-0.36*Math.sin(Math.PI*v))),
        0.047+v*(h-0.053), z+0.034*Math.cos(u*6*Math.PI)-0.026*v,
      ];
      emit(K,bay,drape,shell(12,3,cloth(-0.349),cloth(-0.326)),{ name:'gatheredDrape' });
    }
  }
  if (sill>.4) K.box(bay,m.wood,0,-.019,-.271,w,.046,.148);
}

// Behind the documented frontage the lane is an interpretation. Return the
// stonework around each corner and build the upper bays into the same core.
function laneFront(b) {
  const {K,g,m,w,h,depth,base,floors,id,atlas,pitch}=b;
  const back=K.anchor(g,'laneFront',0,0,-depth);
  back.rotation.y=Math.PI;
  const bay={...b,g:back,lane:true};
  for(let f=0;f<floors;f++){
    if(id==='han'){
      for(let i=-2;i<=2;i++)hanWindow(bay,i,f);
      K.boxOn(back,K.m.walnut,0,base+f*pitch,.285,11.16,.08,.87);
      for (const s of sides) K.boxOn(back,m.ivory,s*5.519,base+f*pitch,.341,.122,pitch,.709);
    } else if(id==='sinova')loggia(bay,f);
    else sashWindows(bay,f);
  }
  K.box(back,m.stone,0,h,.04,w,.173,.342);
  K.box(back,m.white,0,base-.143,.117,w,.176,.368);
  const pipes=id==='han' ? [-1,1] : [1];
  for(const s of pipes) {
    const x=s*(w/2-.114);
    K.cylOn(back,m.iron,x,.154,.231,.063,h-.16,9);
    for(let j=0;j<=floors;j++)K.cyl(back,m.slate,x,.658+j*b.pitch,.231,.078,.07,8);
  }
  const n=id==='han' ? 5 : id==='afrodit' || id==='sinova' || id==='odessa' ? 3 : 2;
  const step=(w-.54)/n, wood=['derya','mare','espresso','iskele'].includes(id);
  const frame=wood?m.wood:id==='han'?m.teal:m.slate;
  for(let i=0;i<n;i++){
    const x=(i-(n-1)/2)*step, r=step*.43, door=i===Math.floor(n/2);
    const tint=wood?m.amber:i%2?m.dusk:m.sky;
    K.box(back,tint,x,1.62,.043,r*2,2.979,.089);
    for(let j=-1;j<=1;j++) {
      K.box(back,frame,x+j*r,1.59,.291,.084,3.07,.147);
      if(!door)for(let k=0;k<3;k++){
        const u=x+j*r*.562;
        K.box(back,k%2?m.stone:m.umber,u,.813+.452*k,.157,r*.487,.078,.168);
        for(const d of sides)K.cylOn(back,k%2?m.sand:m.ivory,u+d*r*.105,.853+k*.452,.157,.06,.185,7,.076);
      }
    }
    K.box(back,m.windows,x,1.67,.238,r*1.96,2.8,.023);
    for(const y of [.179,2.53,3.11])K.box(back,frame,x,y,.293,r*2+.069,.114,.143);
    K.box(back,frame,x,.317,.317,2*r,.435,.091);
    K.box(back,m.stone,x,.092,.261,2*r+.13,.172,.723);
    if(door)for(const s of sides)K.cylOn(back,m.gold,x+s*.114,.826,.385,.023,.552,7);
    if(id==='han'){
      K.box(back,m.stone,x-r-.1,1.865,.167,.214,3.727,.338);
      K.box(back,m.stone,x,3.445,.121,r*2+.08,.448,.213);
      for(let j=-3;j<=3;j++)K.box(back,m.teal,x+j*.329,3.44,.239,.174,.174,.045).rotation.z=Math.PI/4;
    }
  }
  if(id!=='han'){
    const cloth=wood ? m.oxblood : id==='mado'?m.ivory:m.sage;
    K.box(back,cloth,0,3.057,.812,w-.182,.079,1.354).rotation.x=.284;
    K.box(back,cloth,0,2.762,1.451,w-.18,.216,.062);
    for(const s of sides) K.rod(back,m.iron,[s*(w/2-.153),2.512,.264],[s*(w/2-.153),2.861,1.421],.025,7);
    K.box(back,frame,0,3.504,.221,w-.27,.462,.176);
    const word={afrodit:'AFRODİT',iskele:'İSKELE',mare:'MARE',derya:'DERYA',odessa:'ODESSA',
      sinova:'SİNOVA',kilciksiz:'KILÇIKSIZ',eczane:'ECZANE',olimpiyat:'OLİMPİYAT',espresso:'ESPRESSOLAB',mado:'MADO'}[id];
    const cap={iskele:.289,derya:.271,espresso:.172,mado:.268,odessa:.252}[id] ?? .234;
    raised(b,back,word,b.face,0,3.51,.308,w-.59,cap,wood?'#EDD598':'#FCF1D6');
    for(const side of sides)atlas.box(back,'#AF9163',0,3.5+side*.209,.314,w-.332,.021,.012,{metal:true});
  }
}

function sashWindows(b, f) {
  const { K, g, m, w, pitch, base, wall, id } = b;
  const ornate = ['iskele','derya','kilciksiz'].includes(id);
  const y = base+f*pitch, doors = id === 'iskele' || (id === 'olimpiyat' && f%2 === 0);
  const ribbon = id === 'espresso' || id === 'eczane';
  const n = ribbon ? 1 : id === 'derya' ? 3 : 2, step = (w-0.43)/n;
  const width = step*(ribbon ? 0.935 : ornate ? 0.668 : 0.804);
  const sill = doors ? 0.136 : id === 'mado' ? 0.502 : 0.726, top = pitch-0.484;
  const storey = K.anchor(g,'sashFloor',0,y);
  const openings = count(n,i => ({ x: (i-(n-1)/2)*step, w:width, y:sill, h:top-sill }));
  for (const piece of wallPieces({width:w,height:pitch,thickness:0.203,openings})) emit(K,storey,wall,piece);
  for (const [i, op] of openings.entries()) {
    const { x, h } = op, jamb = id === 'iskele' ? m.sage : id === 'derya' || id === 'eczane' ? m.ivory :
      ornate || id === 'mado' ? m.wood : m.slate;
    windowRoom(b,storey,x,sill,width,h,i,f);
    K.boxOn(storey,m.windows,x,sill,-0.143,width,h,0.028);
    for (const s of sides) {
      K.boxOn(storey,jamb,x+s*(width/2-0.038),sill,-0.066,0.076,h,0.116);
      if (ornate) K.boxOn(storey,m.stone,x+s*(width/2+0.045),sill,0.029,0.098,h,0.109);
    }
    const lights = id === 'espresso' ? 4 : ribbon || id === 'mado' ? 3 : 2;
    for (let j=1; j<lights; j++) K.boxOn(storey,jamb,x+width*(j/lights-0.5),sill,-0.036,0.053,h,0.102);
    const transom = id === 'kilciksiz' ? sill+h*0.51 : top-(doors ? 0.442 : 0.512);
    for (const v of [sill+0.042,transom,top-0.039]) K.box(storey,jamb,x,v,-0.04,width,0.077,0.114);
    if (id === 'mado' || id === 'iskele') {
      for (let j=0; j<lights; j++) K.boxOn(storey,jamb,x+width*((j+0.5)/lights-0.5),transom,-0.061,0.026,top-transom,0.071);
    }
    if (id === 'kilciksiz') {
      const s = i ? -1 : 1, u = x+s*step/2;
      const leafWidth = (step-width)/2-0.104;
      K.boxOn(storey,m.sage,u-s*leafWidth/2,sill,0.096,leafWidth-0.008,h,0.075);
      const louvres = count(13,j => blockOn(u-s*leafWidth/2,sill+0.1+j*(h-0.22)/12,0.144,leafWidth-0.046,0.057,0.051));
      emit(K,storey,m.teal,concat(...louvres),{ name:'shutter' });
    }
    K.box(storey,m.white,x,sill-0.043,0.038,width+0.242,0.096,0.27);
    if (ornate) {
      K.box(storey,m.ivory,x,top+0.073,0.045,width+0.243,0.158,0.167);
      K.box(storey,m.white,x,top+0.16,0.063,width+0.338,0.054,0.218);
      K.box(storey,m.stone,x,top+0.087,0.127,0.18,0.226,0.073);
    }
  }
  K.box(storey,ornate ? m.white : m.stone,0,0,0.035,w,0.145,0.259);
  for (const s of sides) {
    K.boxOn(storey,ornate ? m.ivory : m.cement,s*(w/2-0.11),0.078,0.053,0.19,pitch-0.154,0.163);
    if (ornate) for (let j=0; j<5; j++) K.box(storey,m.stone,s*(w/2-0.12),0.339+0.615*j,0.108,0.228,0.279,0.091);
  }
  if (doors) balcony(b,0,y+0.088,w-0.617,0.766,{plain:id !== 'iskele'});
  if (id === 'mado' && f === 1) balcony(b,0,y+0.162,w-0.354,0.427,{ gilt:true });
  if (id === 'espresso') {
    K.box(storey,K.m.walnut,0,sill-0.328,0.023,width,0.47,0.073);
    for (let j=0; j<16; j++) K.box(storey,K.m.oak,width*((j+0.5)/16-0.5),sill-0.328,0.081,0.073,0.463,0.052);
  }
  if (id === 'derya' && f === 0) flowers(b,0,y+0.676,0.201,width+0.102);
}

function loggia(b, f) {
  const { K, g, m, w, pitch, base, id } = b;
  const y = base+f*pitch, blueGlass = id === 'sinova';
  const floor = K.anchor(g,'diningFloor',0,y);
  const n = blueGlass ? 5 : id === 'mare' ? 3 : 4;
  const step = (w-0.32)/n, frame = blueGlass ? m.slate : m.iron;
  const depth = id === 'mare' ? 1.462 : 1.125;
  for (let i=0; i<n; i++) {
    const x = (i-(n-1)/2)*step;
    windowRoom(b,floor,x,0.084,step,pitch-0.19,i,f,true);
    K.boxOn(floor,blueGlass ? m.smoked : m.windows,x,0.015,-0.091,step-0.009,pitch-0.03,0.03);
    K.boxOn(floor,frame,x-step/2,0,0.004,0.069,pitch,0.148);
    if (!blueGlass) K.box(floor,frame,x,1.083,-0.012,step,0.036,0.105);
  }
  for (const s of sides) {
    K.boxOn(floor,blueGlass ? frame : b.wall,s*(w/2-0.081),0,-0.044,0.178,pitch,0.319);
    if (!blueGlass) K.boxOn(floor,b.wall,s*(w/2-0.141),0,depth-0.171,0.192,pitch,0.196);
  }
  K.box(floor,frame,0,pitch-0.622,0,w,0.073,0.153);
  K.box(floor,frame,0,pitch-0.069,0,w,0.144,0.154);
  if (blueGlass) {
    K.box(floor,m.slate,0,0.223,0.014,w,0.437,0.146);
    K.box(floor,K.m.steel,0,0.46,0.066,w,0.059,0.094);
    return;
  }
  balcony(b,0,y+0.05,w-0.076,depth,{ gilt:id === 'odessa', plain:id === 'mare' });
  K.box(floor,b.wall,0,pitch-0.107,depth/2,w,0.184,depth+0.105);
  if (id === 'afrodit') {
    for (const s of sides) flowers(b,s*1.691,y+0.813,depth+0.029,1.411);
    K.box(floor,m.ivory,0,pitch-0.187,depth+0.044,w,0.149,0.106);
  }
  if (id === 'odessa') {
    const sign = K.anchor(floor,'balconyFascia',0,pitch-0.257,depth+0.118);
    const named = f === 0 || f === b.floors-1;
    K.box(sign,named ? m.sapphire : K.m.walnut,0,0,0,w-0.084,0.454,0.172);
    for (const s of sides) K.box(sign,m.gold,0,s*0.218,0.096,w-0.101,0.027,0.033);
    if (named) {
      raised(b,sign,'ODESSA',b.face,-1.207,0,0.085,2.25,0.318,cream,{ tracking:0.093 });
      raised(b,sign,'RESTAURANT','plate',1.243,0,0.085,1.992,0.181,'#FFE3A2',{ tracking:0.139 });
      const compass = count(16,j => {
        const r = j%2 ? 0.044 : j%4 ? 0.085 : 0.149;
        return [r*Math.sin(j*Math.PI/8),r*Math.cos(j*Math.PI/8)];
      });
      emit(K,sign,m.gold,plate(compass,0.029,0.099),{ name:'compassRose' });
    } else for (let j=-3; j<=3; j++) K.box(sign,K.m.zellige,j*0.702,0,0.084,0.639,0.354,0.049);
  }
}

function upperFloors(b) {
  const { K, g, m, id, h, base, w, depth } = b;
  const open = ['mare','afrodit','odessa','sinova'].includes(id);
  for (let f=0; f<b.floors; f++) {
    if (open) loggia(b,f);
    else sashWindows(b,f);
  }
  if (id === 'derya') K.boxOn(g,m.rose,w/2,base,-depth/2,0.041,h-base,depth-0.115);
  if (id !== 'sinova') {
    const x = -w/2+0.098;
    K.cylOn(g,m.slate,x,base-0.118,0.19,0.051,h-base+0.194,8);
    for (let i=0; i<b.floors; i++) K.box(g,K.m.steel,x,base+0.527+i*b.pitch,0.145,0.14,0.057,0.215);
  }
  flatRoof(b);
}

import { shell, softBlock } from './arch/geometry.js';
import { noise, rgb, Sheet } from './streetscape/raster.js';
import { surfaceMaterial } from './streetscape/surfaces.js';

// Paint shop names into a single shared atlas. Measure real outlines including
// dotted İ, umlauts and descenders before centring on the cut fabric.
function typeContours(text, face, width, cap, options) {
  const { contours } = fitText(face,text,width,{ cap, ...options });
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const contour of contours) for (const [u,v] of contour) {
    left=Math.min(left,u); right=Math.max(right,u); top=Math.min(top,v); bottom=Math.max(bottom,v);
  }
  const scale = Math.min(1,width/(right-left),cap*1.17/(bottom-top));
  return move(contours,-scale*(left+right)/2,-scale*(top+bottom)/2,scale);
}

function textLine(sheet, text, face, x, y, width, cap, color, options) {
  sheet.text(move(typeContours(text,face,width,cap,options),x,y),color);
}

function raised(b, parent, text, face, x, y, z, width, cap, color, options = {}) {
  const contours = typeContours(text,face,width,cap,options);
  const depth = options.depth ?? Math.min(0.052,0.13*cap);
  const letters = b.atlas.cutOut(parent,color,contours,depth,{ x,y,z,metal:options.metal });
  letters.name = text;
  return letters;
}

function lettering(b, title, w, h, bg, font, fg = cream) {
  return b.atlas.face(w,h,sheet => {
    sheet.fill(rectPath(0,0,w,h),bg);
    for (const v of [0.026,h-0.026]) sheet.line([[0.024,v],[w-0.024,v]],0.012,fg);
    textLine(sheet,title,font,w/2,h/2,w*0.915,0.644*h,fg);
  },{ ppm: Math.min(300,Math.floor(1008/w)) });
}

function afroditSign(b) {
  const { K, g, m } = b;
  const box = K.anchor(g,'KARAKÖY AFRODİT RESTAURANT',0,4.305);
  const outline = [[-3.094,1.12],[-1.744,2.558],[1.744,2.558],[3.094,1.12]];
  emit(K,box,m.sapphire,slab(outline,-0.53,0.53));
  for (const y of [-0.564,0.564]) emit(K,box,m.enamel,slab(outline,y-0.034,y+0.034));
  for (let i=0; i<3; i++) {
    const [x0,z0] = outline[i], [x1,z1] = outline[i+1];
    const face = K.anchor(box,'enamelReturn',(x0+x1)/2,0,(z0+z1)/2);
    face.rotation.y = -Math.atan2(z1-z0,x1-x0);
    const width = Math.hypot(x1-x0,z1-z0), front = i === 1;
    emit(K,face,m.sapphire,softBlock(-width/2,width/2,-0.54,0.54,-0.035,0.049,0.017));
    for (const s of sides) {
      K.box(face,m.gold,0,s*0.496,0.053,width-0.065,0.023,0.026);
      K.box(face,m.enamel,s*(width/2-0.039),0,0.051,0.035,1.015,0.029);
      for (const v of [-0.425,0.425]) K.egg(face,m.gold,s*(width/2-0.106),v,0.054,0.028,0.028,0.018,7);
    }
    if (front) {
      // The central enamel rises in a shallow arch above the two mitred returns.
      const crown = count(21,j => {
        const u = (j-10)/10;
        return [u*1.52,0.469+0.294*(1-u*u)];
      });
      emit(K,face,m.gold,plate(crown,0.174,-0.021),{ name:'giltCrest' });
      emit(K,face,m.sapphire,plate([...crown.map(([u,v]) => [u*0.984,v-0.033]),
        [1.496,0.283],[-1.496,0.283]],0.039,0.059));
      raised(b,face,'KARAKÖY','geometric',0,0.515,0.078,1.895,0.15,'#FFE4AA',{ tracking:0.365, arch:0.089 });
      raised(b,face,'AFRODİT','slab',0,0.016,0.048,width-0.38,0.402,'#FFFDF0',{ tracking:0.039 });
      raised(b,face,'RESTAURANT','plate',0,-0.356,0.048,2.47,0.144,cream,{ tracking:0.343 });
    } else {
      raised(b,face,'AFRODİT','condensed',0,0.09,0.048,width-0.249,0.336,cream,{ tracking:0.19 });
      raised(b,face,'RESTAURANT','plate',0,-0.268,0.048,width-0.38,0.139,'#FFE4AA',{ tracking:0.11 });
    }
  }
  for (const s of sides) {
    K.rod(box,m.iron,[s*1.506,0.569,2.438],[s*1.506,1.23,1.023],0.019,6);
    K.box(box,m.iron,s*1.506,1.157,1.041,0.074,0.253,0.109);
  }
}

function fishSign(b) {
  const { K, g, m, title } = b;
  const fish = K.anchor(g,title,0.428,4.428,1.45);
  fish.rotation.y = -1.05;
  const path = [[-1.183,0.488],[-0.705,0.178],[-0.298,0.395],[0.086,0.482],[0.458,0.446],
    [0.849,0.313],[1.104,0.137],[1.233,0.009],[1.106,-0.155],[0.788,-0.335],
    [0.35,-0.474],[0.097,-0.484],[-0.29,-0.378],[-0.724,-0.172],[-1.193,-0.469],[-1.037,-0.008]];
  emit(K,fish,m.white,plate(path,0.128));
  emit(K,fish,m.sapphire,plate(path.map(([u,v]) => [u*0.954,v*0.926]),0.161));
  for (const s of sides) {
    const side = K.anchor(fish,'fishEnamel',0,0,s*0.08);
    side.rotation.y = s === 1 ? 0 : Math.PI;
    raised(b,side,'kılçıksız','script',s*0.031,0.117,0,1.208,0.205,cream,{ arch:0.052, depth:0.013 });
    raised(b,side,'balık','slabnarrow',s*0.104,-0.153,0,0.732,0.174,'#FFE4AA',{ tracking:0.053, depth:0.013 });
    const gill = [[0.799,0.21],[0.736,0.103],[0.725,-0.037],[0.754,-0.137],[0.834,-0.207]];
    emit(K,side,m.gold,sweep(gill.map(([u,v]) => [u*s,v,0.01]),
      [[-0.012,-0.013],[0.012,-0.013],[0.012,0.013],[-0.012,0.013]],[0,0,1]));
    for (const t of [-1,0,1]) K.rod(side,m.enamel,[-0.772*s,t*0.072,0.007],[-1.025*s,t*0.251,0.007],0.011,5);
  }
  K.cyl(fish,m.white,0.926,0.065,0,0.071,0.182,12).rotation.x = Math.PI/2;
  K.cyl(fish,m.iron,0.939,0.066,0,0.034,0.19,10).rotation.x = Math.PI/2;
  // The cantilever and its hangers share the projecting sign's diagonal.
  const reach = fish.position.z / Math.sin(-fish.rotation.y);
  K.box(fish,m.iron,(0.56-reach)/2,0.735,0,reach+0.56,0.084,0.081);
  K.rod(fish,m.iron,[-reach,1.251,0],[-0.392,0.735,0],0.026,7);
  for (const u of [-0.494,0.461]) K.cylOn(fish,m.iron,u,0.239,0,0.017,0.496,6);
}

// A folded enamel blade, hung clear of the first-floor window and its flower box.
function deryaBlade(b) {
  const { K, g, m, w } = b;
  const x = w/2-0.31, y = 5.381;
  const blade = K.anchor(g,'Derya',x,y,0.858);
  blade.rotation.y = -1.152;
  for (const v of [-0.832,0.832]) {
    K.box(g,m.iron,x-0.118,y+v,0.303,0.049,0.061,0.539);
    K.box(g,m.iron,x-0.118,y+v,0.099,0.098,0.174,0.064);
  }
  const path = [[-0.325,1.042],[-0.244,1.131],[0.244,1.131],[0.325,1.042],
    [0.325,-0.954],[0,-1.138],[-0.325,-0.954]];
  emit(K,blade,m.gold,plate(path,0.132));
  emit(K,blade,m.oxblood,plate(path.map(([u,v])=>[u*0.899,v*0.968]),0.167));
  for (const s of sides) {
    const face = K.anchor(blade,'enamelFace',0,0,s*0.083);
    face.rotation.y = s > 0 ? 0 : Math.PI;
    for (const [i,ch] of [...'DERYA'].entries()) {
      raised(b,face,ch,'slab',0,0.839-i*0.399,0,0.436,0.284,cream,{ depth:0.025 });
    }
  }
}

function iskeleCanopy(b, width, reach) {
  const { K, g, m } = b;
  K.box(g,m.black,0,3.112,reach/2,width,0.856,reach);
  K.box(g,K.m.walnut,0,2.686,reach/2,width-0.16,0.056,reach-0.092);
  for (const s of [-1,0,1]) {
    const w = s ? reach : width;
    const panel = K.anchor(g,'İSKELE',s*width/2,3.112,s ? reach/2 : reach);
    panel.rotation.y = s*Math.PI/2;
    if (!s) {
      raised(b,panel,b.title,'condensed',-0.799,0,-0.003,2.369,0.544,'#FF795E',{ tracking:0.155, depth:0.061 });
      K.box(panel,m.gold,0.491,0,0.007,0.024,0.515,0.022);
      raised(b,panel,'sokak','casual',1.335,0.136,-0.002,1.284,0.207,cream,{ slant:0.068 });
      raised(b,panel,'lezzetleri','casual',1.335,-0.129,-0.002,1.38,0.194,cream,{ slant:0.068 });
    } else {
      raised(b,panel,b.title,'condensed',0,0.12,-0.003,w-0.423,0.358,'#FF795E',{ tracking:0.208 });
      raised(b,panel,'sokak lezzetleri','geometric',0,-0.217,-0.002,w-0.662,0.132,cream,{ tracking:0.095 });
    }
    for (const t of sides) {
      K.box(panel,m.gold,0,0.377*t,0.006,w-0.052,0.023,0.025);
      K.box(panel,K.m.walnut,t*(w/2-0.071),0,0.009,0.089,0.849,0.063);
      K.egg(panel,m.gold,t*(w/2-0.073),0,0.047,0.025,0.025,0.013,8);
    }
  }
  for (const s of sides) {
    K.boxOn(g,m.black,s*(width/2-0.079),0,reach-0.102,0.092,2.697,0.092);
    K.boxOn(g,m.gold,s*(width/2-0.079),0.041,reach-0.102,0.12,0.107,0.12);
    K.box(g,m.black,s*(width/2-0.079),2.673,reach/2,0.109,0.104,reach+0.034);
    K.rod(g,m.gold,[s*(width/2-0.079),2.164,reach-0.102],[s*(width/2-0.079),2.687,reach-0.725],0.029,7);
    for (const z of [0.83,2.33]) K.cyl(g,m.globe,s*1.24,2.646,z,0.135,0.038,12);
  }
  K.box(g,m.wood,0,2.672,reach,width,0.071,0.1);
}

// One ink pass over the weave. The pale yarn and the paint fade together along the fold.
function paintedHem(b, shop, w, h, reach, fall, upper) {
  const { K, m, atlas, id, title, cloth, face } = b;
  const gold = '#F4CB7B', fg = id === 'mare' ? ink : cream;
  const spacing = { mare:upper ? 0.38 : 0.63, derya:0.302, kilciksiz:0.70, mado:0.412 };
  const panels = Math.round(w/(spacing[id] ?? 0.383)), n = panels*8;
  const drop = { mare:upper ? 0.054 : 0.096, derya:0.073, kilciksiz:0.058, mado:0.091 }[id] ?? 0.009;
  const faceMap = atlas.face(w,h,s => {
    const dye = rgb(cloth);
    s.each((u,v) => {
      const yarn = (noise(13*u,110*v,7)-0.5)*13+(noise(105*u,v*3,11)-0.5)*11;
      const wear = 12*(v/h)**3 - 17*Math.exp(-v*28) + 9*Math.sin(u*panels*2*Math.PI/w);
      return [dye[0]+yarn+wear,dye[1]+yarn+wear,dye[2]+yarn+wear];
    });
    const line = (text,font,x,width,size,tone,options,y=0.493) =>
      textLine(s,text,font,w*(0.5+x),h*y,w*width,h*size,tone,options);
    const mark = (key,x,size) => drawEmblem(s,key,w*(0.5+x),h*0.5,size,{ a:fg,b:gold,c:cloth });
    switch (id) {
      case 'mare':
        if (upper) line(title,'geometric',0,0.75,0.494,ink,{ tracking:0.234 });
        else {
          line('MARE','fatserif',0,0.597,0.538,ink,{ tracking:0.082, arch:0.058 },0.379);
          line('KARAKÖY','geometric',0,0.375,0.207,ink,{ tracking:0.254 },0.811);
        }
        for (const a of sides) mark('wave',a*0.389,h*1.064);
        break;
      case 'derya':
        mark('teapot',-0.412,h*0.836);
        line('Derya','script',-0.133,0.408,0.681,cream,{ slant:0.178, wobble:0.085 });
        line('KAFETERYA','condensed',0.269,0.344,0.407,'#FFE1A0',{ tracking:0.115 },0.554);
        break;
      case 'odessa':
        line('KARAKÖY','plate',-0.35,0.227,0.388,'#FFDC86',{ tracking:0.037 });
        line('BALIK DÜRÜM','italic',0.134,0.649,0.658,cream,{ tracking:0.016 });
        break;
      case 'kilciksiz':
        line(title,face,-0.074,0.762,0.68,cream,{ wobble:0.136, arch:0.046 });
        mark('fish',0.394,h*1.206);
        break;
      case 'afrodit':
        mark('fish',-0.403,h*1.728);
        line('BALIK','condensed',-0.174,0.218,0.67,cream,{ tracking:0.17 });
        line('ve','casual',0,0.08,0.404,gold,{ slant:0.12 });
        line('IZGARA','condensed',0.202,0.289,0.67,cream,{ tracking:0.17 });
        mark('lemon',0.416,h*0.988);
        break;
      case 'mado':
        // Leave the centre free for the carved oval mounted over the canvas.
        for (const x of [0.041,0.851]) for (const v of [0.412,0.556]) {
          s.line([[x*w,v*h],[(x+0.108)*w,v*h]],0.014,gold);
        }
        break;
    }
  },{ ppm:Math.min(295,Math.floor(1008/w)) });

  // Work on the hanging edge only so the painted baseline stays level and
  // the piping follows the same cloth on the reverse and at the end caps.
  const hem = u => Math.abs(Math.sin(Math.PI*panels*u))**(id === 'derya' ? 0.68 : id === 'mare' ? 1 : 2);
  const bow = u => 0.021*hem(u)+0.009*Math.sin(6*Math.PI*u);
  const geo = new K.T.BoxGeometry(w,h,0.028,n,4,1);
  const p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i=0; i<p.count; i++) {
    const u = p.getX(i)/w+0.5, v = p.getY(i)/h+0.5;
    uv.setXY(i,u,v);
    p.setZ(i,p.getZ(i)+bow(u)*(1-v));
    if (v < 0.01) p.setY(i,p.getY(i)-drop*hem(u));
  }
  geo.computeVertexNormals();
  const end = geo.groups[4], first = geo.index.getX(end.start);
  const vertices = (n+1)*5;
  const blank = atlas.swatch(cloth);
  atlas.piece(shop,geo,[[0,first,blank,true],[first,vertices,faceMap,false],
    [first+vertices,p.count-first-vertices,blank,true]],'matte',0,-fall-h/2,reach).name = 'paintedValance';
  const edge = count(n+1,j => [w*(j/n-0.5),-fall-h-drop*hem(j/n),reach+bow(j/n)]);
  const binding = id === 'mare' ? m.wood : id === 'mado' || id === 'derya' ? m.gold : m.ivory;
  emit(K,shop,binding,sweep(edge,[[-0.013,-0.019],[0.013,-0.019],[0.013,0.019],[-0.013,0.019]],
    [0,0,1]),{ name:'boundHem' });
  if (!upper) K.rod(shop,binding,[-w/2,-fall-0.027,reach+0.014],[w/2,-fall-0.027,reach+0.014],0.01,6);
  if (id === 'mado') {
    const oval = K.anchor(shop,'ovalFascia',0,-fall-h/2,reach+0.066);
    const rim = count(40,i => [w*0.332*Math.cos(i*Math.PI/20),0.404*Math.sin(i*Math.PI/20)]);
    emit(K,oval,m.gold,plate(rim,0.102));
    emit(K,oval,m.oxblood,plate(rim.map(([x,y]) => [x*0.967,y*0.902]),0.042,0.065));
    raised(b,oval,title,face,0,0,0.085,w*0.51,0.367,cream,{ tracking:0.086 });
  }
}

function cabinet(b, shop, w, h, reach, fall) {
  const { K, m, id, title } = b;
  const sign = K.anchor(shop,'fascia',0,-fall-h/2,reach);
  const a = w/2, c = h/2;
  if (id === 'eczane') {
    emit(K,sign,m.enamel,softBlock(-a,a,-c,c,-0.179,0.019,0.018));
    emit(K,sign,m.oxblood,softBlock(-a+0.049,a-0.049,-c+0.052,c-0.052,0.013,0.046,0.011));
    raised(b,sign,title,'grotesque',0,0,0.045,w-0.278,0.489,'#FFF9ED',{ tracking:0.058, depth:0.059 });
  } else if (id === 'espresso') {
    // Open channel letters fastened to a pair of rails below the coffee canopy.
    K.box(sign,m.iron,0,c-0.046,-0.06,w,0.1,0.157);
    for (const s of sides) {
      K.box(sign,m.black,0,s*0.082-0.029,-0.021,w-0.398,0.044,0.051);
      K.box(sign,m.iron,s*(a-0.192),0,-0.045,0.04,h-0.107,0.053);
    }
    raised(b,sign,'ESPRESSO','geometric',-0.411,-0.031,0.003,2.012,0.278,cream,{ tracking:0.034 });
    raised(b,sign,'LAB','geometric',1.014,-0.031,0.003,0.747,0.278,'#F46651',{ tracking:0.034 });
  } else if (id === 'olimpiyat') {
    const corners = (x,y) => [[-x,y],[x,y],[x,-y+0.167],[x-0.166,-y],
      [-x+0.166,-y],[-x,-y+0.167]];
    emit(K,sign,m.enamel,plate(corners(a,c),0.152,-0.065));
    emit(K,sign,m.sapphire,plate(corners(a-0.034,c-0.034),0.041,0.029));
    raised(b,sign,'OLİMPİYAT',b.face,0,0.096,0.048,w-0.656,0.265,cream,{ tracking:0.144 });
    raised(b,sign,'RESTAURANT','plate',0,-0.182,0.048,w*0.471,0.115,'#FFDF92',{ tracking:0.25 });
    for (const s of sides) for (let i=0; i<3; i++) {
      const d = 0.673-i*0.121;
      K.box(sign,m.gold,s*(1.076+d/2),-0.134-i*0.044,0.056,d,0.019,0.024);
    }
  } else {
    // A high centre and dropped apron, like the carved crest on a sideboard.
    const profile = (x,y) => [[-x,y],[-1.559,y],[-1.412,y+0.089],[-0.79,y+0.089],
      ...count(13,j => [(j-6)*0.117,y+0.113+0.089*Math.sin(j*Math.PI/12)]),
      [0.79,y+0.089],[1.412,y+0.089],[1.559,y],[x,y],[x,-y+0.097],
      [1.742,-y+0.097],[1.526,-y-0.069],[-1.526,-y-0.069],[-1.742,-y+0.097],[-x,-y+0.097]];
    emit(K,sign,m.gold,plate(profile(a,c),0.179,-0.073));
    emit(K,sign,K.m.walnut,plate(profile(a-0.039,c-0.033),0.041,0.031));
    raised(b,sign,'BY','roman',0,0.298,0.05,0.596,0.114,cream,{ tracking:0.291 });
    raised(b,sign,'SİNOVA','roman',0,-0.051,0.05,2.963,0.377,'#FFD991',{ tracking:0.386,metal:true });
    for (const s of sides) {
      K.box(sign,m.gold,s*2.052,0.037,0.055,0.901,0.021,0.024);
      K.box(sign,m.gold,s*2.514,0.037,0.055,0.089,0.089,0.031).rotation.z = Math.PI/4;
    }
  }
}

/** Paints a weathered canvas awning top: single dye lot, subtle ~2 cm sewn seams, even weave, light soot and optional woven block stripes. */
export function paintAwningTop(s, { width, length, cloth, panels, seed = 0, stripeHex = null }) {
  const dyeA = rgb(cloth);
  const dyeB = stripeHex ? rgb(stripeHex) : null;
  const nStripes = dyeB ? 2 * Math.max(3, Math.round(width / 0.36)) + 1 : 0;
  const desat = [146, 140, 132];
  s.each((u, v) => {
    const fu = u / width;
    const fv = v / length;
    const idx = Math.min(panels - 1, Math.floor(fu * panels));
    const baseC = dyeB && (Math.floor(fu * nStripes) % 2 === 1) ? dyeB : dyeA;
    // One cloth, one dye lot: keep panel-to-panel shift mild so strips do not read as boards.
    const panelVar = (scatter(seed, idx, 11) - 0.5) * 5;
    const weave = (noise(64 * u, 64 * v, 3) - 0.5) * 6;
    const patch = (noise(1.5 * u + seed, 1.9 * v + seed * 0.4, 21) - 0.5) * 20;
    const rain = (noise(7.5 * u + seed, 0.9 * v, 41) - 0.48) * 7 * (0.35 + 0.65 * (1 - fv));
    const sootWarp = (noise(1.5 * u, 4 * v, 31) - 0.5) * 0.14;
    const wallGrime = -30 * Math.exp(-Math.max(0, fv + sootWarp) * 5.2) - 9 * Math.exp(-(1 - fv) * 9.5);
    const sunMask = Math.sin(Math.PI * fv) * (0.55 + 0.45 * noise(1.2 * u, 1.2 * v, 15));
    const sunFade = 14 * sunMask;
    const bleach = Math.min(0.28, sunMask * 0.2);
    const pFrac = Math.abs(((fu * panels) % 1) - 0.5);
    // Sewn lap seam about 2 cm wide with faint flanking stitch ticks.
    const seam = -12 * Math.exp(-(((0.5 - pFrac) * 52) ** 2));
    const stitch = 2.5 * Math.exp(-(((0.465 - pFrac) * 55) ** 2)) * (Math.sin(v * 90) > 0.2 ? 1 : 0);
    const delta = panelVar + weave + patch + rain + sunFade + seam + stitch;
    const r = baseC[0] * (1 - bleach) + desat[0] * bleach + wallGrime * 0.94 + delta;
    const g = baseC[1] * (1 - bleach) + desat[1] * bleach + wallGrime * 0.98 + delta;
    const b = baseC[2] * (1 - bleach) + desat[2] * bleach + wallGrime * 1.06 + delta;
    return [Math.max(18, Math.min(242, r)), Math.max(18, Math.min(242, g)), Math.max(18, Math.min(242, b))];
  });
}

function awning(b, high, reach, fall, upper = false, { stripeHex = null } = {}) {
  const { K, g, m, w, id, title, cloth, atlas } = b;
  const width = w - 0.072, shop = K.anchor(g, upper ? 'terraceAwning' : title, 0, high);
  const rigid = ['sinova', 'eczane', 'espresso', 'olimpiyat'].includes(id);
  const height = upper ? 0.307 : { eczane: 0.733, sinova: 0.594, mado: 0.439, odessa: 0.395,
    mare: 0.555, derya: 0.514, afrodit: 0.402, espresso: 0.552, olimpiyat: 0.672 }[id] ?? 0.476;
  const canvas = K.mat(cloth, 0.94, 0, { name: 'rihtim.canvas.' + id, bumpMap: K.tex.linen, bumpScale: 0.011 });
  const length = Math.hypot(reach, fall), angle = Math.atan2(fall, reach);
  const panels = 2 * Math.round(width / 1.25) + 1;
  if (id === 'eczane') {
    K.box(shop, m.enamel, 0, -fall / 2, reach / 2, width, 0.093, length).rotation.x = angle;
  } else {
    const seedT = scatter(id, upper ? 1 : 0, 53) * 37;
    const paintTop = s => paintAwningTop(s, { width, length, cloth, panels, seed: seedT, stripeHex });
    const topFace = atlas.face(width, length, paintTop, { ppm: Math.min(68, Math.floor(320 / Math.max(width, length))) });
    const nu = panels * 4, nv = 7;
    const geo = new K.T.BoxGeometry(width, 0.024, length, nu, 1, nv);
    const p = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / width + 0.5;
      const v = p.getZ(i) / length + 0.5;
      uv.setXY(i, u, 1 - v);
      // Stretched cloth sags smoothly across seams with no sharp V-shaped ridges.
      const rafterSag = (0.044 + 0.006 * Math.sin(Math.PI * u * panels) ** 2) * Math.sin(Math.PI * v);
      const ripple = 0.005 * Math.sin(Math.PI * u * panels * 2) * (0.25 + 0.75 * v);
      const seamRidge = 0.002 * Math.exp(-((Math.abs(((u * panels + 0.5) % 1) - 0.5) * 18) ** 2));
      p.setY(i, p.getY(i) - fall * v - rafterSag + ripple + seamRidge);
      p.setZ(i, reach * v);
    }
    geo.computeVertexNormals();
    const blank = atlas.swatch(cloth);
    const spans = [];
    for (let gi = 0; gi < geo.groups.length; gi++) {
      const grp = geo.groups[gi];
      let v0 = geo.index.getX(grp.start), vmax = v0;
      for (let ii = grp.start; ii < grp.start + grp.count; ii++) {
        const vi = geo.index.getX(ii);
        if (vi < v0) v0 = vi;
        if (vi > vmax) vmax = vi;
      }
      spans.push([v0, vmax - v0 + 1, gi === 2 ? topFace : blank, gi !== 2]);
    }
    atlas.piece(shop, geo, spans, 'matte', 0, 0, 0).name = 'weatheredCanvas';
  }
  if (rigid) cabinet(b,shop,width,height,reach,fall);
  else paintedHem(b,shop,width,height,reach,fall,upper);
  K.box(shop,m.iron,0,0,0.067,width,0.142,0.124);
  K.rod(shop,m.slate,[-width/2,-fall-0.045,reach-0.052],[width/2,-fall-0.045,reach-0.052],0.063,9);
  for (const s of sides) {
    const x = s*(width/2-0.097), joint = [x,-0.121-fall*0.59,reach*0.59];
    K.rod(shop,m.slate,[x,-0.15,0.05],[x,-fall-0.063,reach-0.058],0.038,7);
    K.rod(shop,m.iron,[x,-0.815,0.05],joint,0.028,6);
    K.cyl(shop,K.m.steel,...joint,0.059,0.101,8).rotation.z = Math.PI/2;
    K.box(shop,m.iron,x,-0.486,0.039,0.136,0.838,0.103);
    const deep = ['derya','odessa','mado'].includes(id);
    const skirt = deep ? 0.254 : 0.106;
    K.box(shop,canvas,x+s*0.071,-fall/2-skirt/2,reach/2,0.047,skirt,length).rotation.x = angle;
  }
}

function shop(b) {
  const { K, g, m, w, id, atlas, cloth } = b;
  const room = furnishShop(b, table);
  if (id === 'iskele') iskeleCanopy(b,w-0.064,3.327);
  else if (id === 'eczane') {
    awning(b,3.612,0.685,0.138);
    const e = lettering(b,'E',0.709,0.769,cloth,'grotesque');
    atlas.box(g,cloth,w/2-0.209,4.051,0.791,0.155,0.769,0.709,{ faces:{ px:e, nx:e } });
    K.box(g,m.iron,w/2-0.209,4.093,0.27,0.093,0.075,0.59);
  } else {
    const reach = { afrodit:3.477, mare:2.94, derya:3.223, sinova:2.847, mado:3.532 }[id] ?? 2.654;
    const fall = { sinova:0.384, derya:0.481, mare:0.586, olimpiyat:0.477, espresso:0.289, mado:0.548 };
    const stripeHex = ['derya','mado','olimpiyat'].includes(id) ? '#D8CEB5' : null;
    awning(b,3.617,reach,fall[id] ?? 0.64,false,{ stripeHex });
    if (id === 'afrodit') afroditSign(b);
    if (id === 'derya') deryaBlade(b);
    if (id === 'kilciksiz') fishSign(b);
    if (id === 'mare') awning(b,7.372,2.102,0.577,true,{ stripeHex:'#D8CEB5' });
  }
  return room;
}

function coneStand(b, x, flavors) {
  const { K, g, m } = b;
  const stand = K.anchor(g,'dondurma',x,0,2.937);
  K.cylOn(stand,m.iron,0,0,0,0.236,0.071,16,0.213);
  K.cylOn(stand,m.gold,0,0.071,0,0.054,0.332,9);
  emit(K,stand,m.saffron,turned([[0.048,0.303],[0.226,1.096],[0.255,1.116],[0.248,1.209]],16));
  const ridges = [];
  for (let i=0; i<10; i++) for (const s of sides) {
    const line = count(7,j => {
      const a = (2*i+s*0.798*j)*Math.PI/10, r = 0.059+0.028*j;
      return [r*Math.sin(a),0.349+j*0.123,r*Math.cos(a)];
    });
    ridges.push(sweep(line,[[-0.007,-0.008],[0.007,-0.008],[0.007,0.008],[-0.007,0.008]],[0,1,0]));
  }
  emit(K,stand,m.gold,concat(...ridges),{ name:'waffle' });
  K.cylOn(stand,m.gold,0,1.15,0,0.263,0.031,16);
  for (const [i,flavor] of flavors.entries()) {
    const r = 0.231-i*0.021, y = 1.233+i*0.255;
    K.egg(stand,flavor,0,y,0,r,r*0.92,r,13);
    for (let j=0; j<8; j++) {
      const a = j*Math.PI/4+0.43*i;
      K.egg(stand,flavor,0.804*r*Math.cos(a),y-0.053,0.804*r*Math.sin(a),0.069,0.059,0.073,7);
    }
  }
}

function menuBoard(b, x, z, heading, items, yaw, fish = true) {
  const { K, g, m, atlas } = b;
  const sign = K.anchor(g,heading,x,0,z);
  sign.rotation.y = yaw;
  const w = 0.612, h = 0.832, black = '#20312E';
  const board = atlas.face(w,h,s => {
    s.fill(rectPath(0,0,w,h),black);
    textLine(s,heading,'casual',w/2,0.127,0.559,0.105,'#F1C67C');
    s.line([[0.064,0.224],[0.535,0.224]],0.009,'#EAC594');
    for (const [i,item] of items.entries()) textLine(s,item,'geometric',w/2,0.316+0.105*i,0.539,0.056,cream);
    drawEmblem(s,fish ? 'fish' : 'teaGlass',w/2,0.695,fish ? 0.35 : 0.196,{a:cream,c:black});
  },{ppm:443});
  for (const side of sides) {
    const panel = K.anchor(sign,'menuFace',0,0.58,side*0.114);
    panel.rotation.y = side > 0 ? 0 : Math.PI;
    const boardFrame = K.group(panel);
    boardFrame.rotation.x = -0.184;
    atlas.box(boardFrame,black,0,0,0,w,h,0.042,{ faces:{ pz:board } });
    for (const s of sides) {
      K.box(boardFrame,K.m.oak,0,s*(h/2+0.02),0,w+0.085,0.053,0.066);
      K.box(boardFrame,K.m.oak,s*(w/2+0.021),-0.052,0,0.047,1.062,0.062);
    }
  }
  K.cyl(sign,m.gold,0,1.037,0,0.032,0.746,8).rotation.z = Math.PI/2;
  for (const s of sides) K.box(sign,m.iron,0.319*s,0.227,0,0.026,0.019,0.355);
}

function bistroChair(b, table, angle, tone) {
  const { K, m } = b, d = 0.574;
  const seat = K.anchor(table,'cafeChair',d*Math.sin(angle),0,d*Math.cos(angle));
  seat.rotation.y = angle;
  const frame = b.id === 'mado' || b.id === 'iskele' ? m.umber : m.iron;
  for (const s of sides) {
    const u = 0.189*s;
    K.rod(seat,frame,[u*1.111,0.008,-0.206],[u,0.434,-0.166],0.019,6);
    K.rod(seat,frame,[u*1.111,0.008,0.217],[u,0.434,0.167],0.02,6);
    K.rod(seat,frame,[u,0.414,0.165],[u,0.847,0.223],0.021,6);
    K.rod(seat,frame,[u,0.206,0.183],[u,0.206,-0.181],0.012,5);
  }
  K.box(seat,frame,0,0.415,0,0.425,0.041,0.406);
  for (let j=0; j<5; j++) K.box(seat,tone,0,0.454,(j-2)*0.082,0.42,0.033,0.076);
  for (let j=0; j<3; j++) {
    const rail = count(6,i => {
      const v = i/2.5-1;
      return [v*0.209,0.607+j*0.095,0.189+j*0.013+0.051*(1-v*v)];
    });
    emit(K,seat,tone,sweep(rail,[[-0.035,-0.014],[0.035,-0.014],[0.035,0.014],[-0.035,0.014]],[0,1,0]));
  }
}

function table(b, x, z, angle) {
  const { K, g, m, id } = b;
  const top = K.anchor(g,'cafeTable',x,0,z);
  top.rotation.y = angle;
  const wood = ['iskele','derya','espresso','mado'].includes(id);
  const tone = wood ? K.m.oak : id === 'mare' ? m.saffron : m.teal;
  emit(K,top,m.iron,turned([[0.262,0],[0.254,0.036],[0.095,0.067],[0.041,0.133],
    [0.038,0.663],[0.147,0.701],[0.158,0.716]],12));
  K.cylOn(top,wood ? K.m.walnut : m.enamel,0,0.711,0,0.352,0.042,22);
  K.cylOn(top,wood ? m.gold : m.slate,0,0.716,0,0.355,0.016,22);
  for (const s of sides) {
    bistroChair(b,top,(s+1)*Math.PI/2+(scatter(x,z,s)-0.5)*0.228,tone);
    if (s === 1 && scatter(x,z) > 0.71) continue;
    K.cylOn(top,m.enamel,-0.071*s,0.754,0.171*s,0.073,0.013,10,0.079);
    emit(K,top,m.tile,turned([[0.032,0.767],[0.037,0.803],[0.024,0.835],[0.032,0.879]],8,-0.071*s,0.171*s));
    K.cylOn(top,m.gold,-0.071*s,0.878,0.171*s,0.033,0.005,8);
  }
  K.boxOn(top,m.umber,0.211,0.754,0,0.096,0.107,0.146);
  K.boxOn(top,m.white,0.211,0.838,0,0.051,0.069,0.129);
  return top;
}

function seafoodCase(b, x, z) {
  const { K, g, m, atlas } = b;
  const counter = K.anchor(g,'fishCounter',x,0,z);
  K.boxOn(counter,m.slate,0,0,0,1.278,0.127,0.609);
  K.boxOn(counter,K.m.stainless,0,0.122,0,1.339,0.633,0.668);
  const face = lettering(b,'GÜNLÜK BALIK',1.309,0.434,blue,'plate');
  atlas.box(counter,blue,0,0.468,0.341,1.309,0.434,0.066,{ faces:{ pz:face } });
  const tray = K.anchor(counter,'iceBed',0,0.865);
  tray.rotation.x = 0.358;
  K.box(tray,m.white,0,0,0,1.427,0.125,0.791);
  for (const s of sides) {
    K.box(tray,K.m.steel,s*0.724,0.016,0,0.041,0.211,0.804);
    K.box(tray,K.m.steel,0,0.015,s*0.405,1.477,0.237,0.034);
    K.boxOn(counter,K.m.steel,s*0.713,0.803,-0.298,0.026,0.536,0.032);
  }
  K.box(counter,m.glass,0,1.336,-0.014,1.474,0.023,0.633);
  K.box(counter,K.m.steel,0,1.301,0.287,1.495,0.058,0.033);
  for (let j=0; j<9; j++) {
    const a = (j-4)*0.143;
    for (const s of sides) {
      const fish = K.anchor(tray,'catch',a,0.119,s*0.17);
      fish.rotation.y = 0.084+0.206*scatter(x,j,s);
      K.egg(fish,j%2 ? m.sky : K.m.steel,0,0,0.013,0.053,0.046,0.139,7);
      emit(K,fish,m.slate,slab([[-0.001,-0.079],[-0.059,-0.176],[0,-0.163],[0.051,-0.177]],-0.016,0.017));
      K.egg(fish,m.iron,0.013,0.031,0.104,0.013,0.011,0.013,6);
    }
  }
}

function terrace(b) {
  const { id, m } = b;
  switch (id) {
    case 'iskele':
      table(b,-1.36,1.379,0.132);
      table(b,1.358,1.29,-0.063);
      coneStand(b,-1.621,[m.pink,m.enamel,m.wood]);
      coneStand(b,1.645,[m.wood,m.pink,m.enamel]);
      menuBoard(b,0.894,3.805,'İSKELE',['Gözleme','Dondurma','Çay'],0.219,false);
      break;
    case 'afrodit':
      for (const x of [-2.51,1.159,2.398]) table(b,x,1.942,x*0.061);
      seafoodCase(b,-1.174,2.919);
      menuBoard(b,1.354,3.81,'AFRODİT',['Levrek','Çipura','Kalamar'],-0.24);
      break;
    case 'mare':
      table(b,1.026,1.447,0.11);
      table(b,-1.061,2.566,-0.165);
      menuBoard(b,1.164,3.657,'MARE',['Kahvaltı','Türk kahvesi','Çay'],0.125,false);
      break;
    case 'derya':
      for (const x of [-1.33,1.248]) table(b,x,1.648,0.162);
      menuBoard(b,-1.192,3.53,'GÖZLEME',['Peynirli','Patatesli','Ispanaklı'],-0.292,false);
      break;
    case 'odessa':
      table(b,1.395,1.719,-0.193);
      seafoodCase(b,-1.667,2.012);
      menuBoard(b,1.046,3.108,'Balık dürüm',['Uskumru','Hamsi tava','Ayran'],0.157);
      break;
    case 'kilciksiz':
      seafoodCase(b,1.178,1.688);
      table(b,-1.099,1.818,-0.124);
      menuBoard(b,-1.336,3.183,'Taze balık',['Balık ekmek','Balık dürüm','Midye tava'],-0.182);
      break;
    case 'sinova':
    case 'olimpiyat':
    case 'espresso':
    case 'mado':
      for (const s of sides) {
        const x = s*b.w*0.294;
        table(b,x,1.239,s*0.11);
        if (id !== 'espresso') table(b,x,3.192,s*0.087);
      }
      if (id === 'espresso') menuBoard(b,-1.05,3.038,'Kahve',['Espresso','Latte','Filtre kahve'],0.272,false);
      break;
  }
}
