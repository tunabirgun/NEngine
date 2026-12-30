/**
 * Istanbul passenger craft. The origin is amidships on the design waterline.
 * +Z forward, +X starboard, +Y up. Distances in metres, bearings in radians.
 */
import { clamp, lerp, pi } from '../core/math.js';
import * as Three from '../core/three.js';
import { expose, seat, uid } from './common.js';
import { emit, loft, plate, profileX, ringAt, shell } from './arch/geometry.js';
import { deckFinish,dressSurface } from './ferry_surfaces.js';
import { crossedAnchors } from './ferry_emblem.js';
import { Sheet } from './streetscape/raster.js';
import { strokeCaps, strokeContours } from './streetscape/brush_lettering.js';
import {
  bench, controls, courses, ensign, finite, finishes, landing, lifeRing, lightPair,
  propulsion, railing, sample, sides,
} from './istanbul_fittings.js';

const knot = 1852 / 3600;
// Şehir Hatları lists depth and freeboard. Estimate draft from their difference
// (summer load line for Paşabahçe). The taxi's 16 kn is a scene cruising setting.
export const ISTANBUL_FERRIES = Object.freeze({
  pasabahce: Object.freeze({
    label: 'Paşabahçe', year: 1952, length: 73.84, beam: 13.17, draft: 3.27 - 1.042,
    cruiseSpeed: 18 * knot, deckHeight: 1.042,
    source: 'https://sehirhatlari.istanbul/tr/gemiler/pasabahce-2110',
  }),
  barisManco: Object.freeze({
    label: 'Barış Manço', year: 1973, length: 64.4, beam: 12.2, draft: 3.27 - 1.327,
    cruiseSpeed: 14 * knot, deckHeight: 1.327,
    source: 'https://sehirhatlari.istanbul/tr/gemiler/ms-baris-manco-eski-adi-inciburnu-131',
  }),
  denizTaksi: Object.freeze({
    label: 'Deniz Taksi', length: 11, beam: 3.75, draft: 0.75, cruiseSpeed: 16 * knot, deckHeight: 0.515,
    source: 'https://mercanyachting.com.tr/en/products-detail/sea-taxi-35/',
  }),
});

// Full shoulders, a rounded counter and long, fine entrance. Normalised
// stations run from -1 at the stern to +1 at the stem.
function plan(t) {
  if (t < -0.52) return Math.sqrt(Math.max(0.0004, 1 - ((-t - 0.52) / 0.48) ** 3.5));
  return Math.max(0.012, 1 - (clamp((t - 0.35) / 0.65)) ** 2.35);
}
const stations = sample(64, u => -Math.cos(pi * u));
const rise = t => 0.64 * clamp((t - 0.57) / 0.43) ** 2;

// Paint the vessel's name in the local signwriter's capitals. One small
// deterministic sheet serves both curved quarters and the landing lintels.
function lettering({ K, g, spec, taxi, H, U, width, m, anchors }) {
  const line = strokeCaps(spec.label.toLocaleUpperCase('tr'), { cap: 0.447, hand: 'wide', dance: 0, s: 0.156 });
  const sheet = new Sheet(line.width + 0.18, 0.684, 148);
  sheet.each(() => [247, 244, 233]).fill(strokeContours(line, 0.09, 0.53), '#1B2529');
  const map = new Three.DataTexture(new Uint8Array(sheet.data.buffer), sheet.W, sheet.H);
  Object.assign(map, { colorSpace: Three.SRGBColorSpace, magFilter: Three.LinearFilter,
    minFilter: Three.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4, needsUpdate: true });
  const paint = K.mat('#FFFFFF', m.ivory.roughness, m.ivory.metalness, { name: 'ferry.lettering', map, unique: true });
  const centre = taxi ? -1.62 : H * 0.857;
  const length = taxi ? 1.815 : sheet.w * 1.02;
  const height = taxi ? 0.318 : 0.695;
  const base = z => taxi ? 0.764 : U + 0.19 + rise(z / (0.996 * H));
  for (const sign of sides) {
    const face = offset => (u, v) => {
      const z = centre + (u - 0.5) * length, y = base(z) + v * height;
      const x = taxi
        ? lerp(1.389, 1.435, (y - 0.49) / 0.702) * (1 - 0.415 * ((z + 3.85) / 7.98) ** 4)
        : width(z / ((0.994 + 0.004 * v) * H));
      return [sign * (x + offset), y, z];
    };
    const panel = emit(K, g, paint, shell(14, 1, face(-0.029), face(0.016)), { name: 'vesselName' });
    const { position, uv } = panel.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      const z = position.getZ(i);
      uv.setXY(i, 0.5 - sign * (z - centre) / length, 1 - (position.getY(i) - base(z)) / height);
    }
    if (!taxi) {
      const step = sign > 0 ? anchors.starboardLanding : anchors.portLanding;
      const board = K.box(g, paint, sign * (spec.beam / 2 - 0.213), U - 0.281, step.position.z, 0.075, 0.314, 2.261);
      board.name = 'landingName';
      const { uv, position } = board.geometry.attributes;
      for (let i = 0; i < position.count; i++)
        uv.setXY(i, 0.5 - sign * position.getZ(i) / 2.261, 0.5 - position.getY(i) / 0.314);
    }
  }
}

function displacementHull(c) {
  const { K, g, m, H, R, D, U, spec, classic, width } = c;
  const d = spec.draft;
  const bilge = (k, taper) => t => width(t) * (k - taper * Math.abs(t) ** 3);
  courses(c, [
    [null, null, -d, -0.62 * H, 0.75 * H, bilge(0.32, 0.29)],
    ['keel', m.oxide, -0.963 * d, -0.66 * H, 0.84 * H, bilge(0.63, 0.58)],
    ['garboard', m.oxide, -0.82 * d, -0.706 * H, 0.888 * H, bilge(0.84, 0.68)],
    ['bilge', m.oxide, -0.52 * d, -0.76 * H, 0.916 * H, bilge(0.952, 0.62)],
    ['run', m.oxide, -0.18 * d, -0.846 * H, 0.932 * H, bilge(0.985, 0.44)],
    ['bottom', m.oxide, -0.06, -0.912 * H, 0.94 * H, bilge(0.991, 0.26)],
    ['bootTop', m.green, 0.19, -0.951 * H, 0.944 * H, bilge(0.996, 0.14)],
    ['topsides', m.black, D - 0.08, -H, 0.955 * H, width],
    ['mainDeck', m.deck, D, -H, 0.955 * H, width],
  ], stations);

  // The lower gallery blends into the forecastle in a curved cutaway.
  const apron = (start, end, y) => {
    const half = sample(24, u => {
      const t = lerp(start, 1, u);
      return [width(t), y + rise(t), t * H * end];
    });
    return [...half, ...half.toReversed().map(([x, h, z]) => [-x, h, z])];
  };
  emit(K, g, m.ivory, loft([
    apron(0.603, 0.955, D - 0.67), apron(0.664, 0.957, D + 0.05),
    apron(0.719, 0.967, D + 0.68), apron(0.733, 0.978, U - 0.72),
    apron(0.722, 0.984, U - 0.41), apron(0.684, 0.987, U - 0.21),
  ]), { name: 'forecastle' });
  courses(c, [
    [null, null, t => U - 0.22 + rise(t), -H * 0.992, H * 0.987, width],
    ['promenadeFascia', m.ivory, t => U - 0.094 + rise(t), -H * 0.992, H * 0.988, width],
    ['sheerStripe', m.ochre, t => U - 0.012 + rise(t), -H * 0.992, H * 0.989, width],
    ['promenade', m.deck, t => U + rise(t), -H * 0.992, H * 0.989, t => width(t) * 0.986],
  ], stations);
  emit(K, g, m.ivory, loft([apron(0.733, 0.989, U - 0.015), apron(0.757, 0.994, U + 0.19),
    apron(0.777, 0.998, U + 0.81), apron(0.792, 1, U + 1.03)]), { name: 'bowBulwark' });
  K.cylOn(g, m.rail, 0, U + 1.398, H * 0.959, 0.098, 0.728, 10);
  K.cyl(g, m.steel, 0, U + 2.134, H * 0.959, 0.289, 0.34, 16).rotation.x = pi / 2;
  K.cyl(g, m.light, 0, U + 2.134, H * 0.959 + 0.167, 0.24, 0.037, 16).rotation.x = pi / 2;

  for (const sign of sides) {
    // Sacrificial belting, with moulded rubber ribs standing proud of the hull.
    const rib = (height, thickness) => {
      const run = sample(48, u => {
        const t = lerp(-0.994, 0.788, u);
        return [sign * (width(t) + 0.092), D + height + 0.13 * Math.max(t, 0) ** 3, H * t * (t > 0 ? 0.955 : 1)];
      });
      K.pipe(g, m.rubber, run, thickness, 8, false, 68).name = 'rubStrake';
    };
    rib(-0.241, 0.128);
    for (const y of [-0.421, -0.072]) rib(y, 0.073);

    // Portholes, hawse and stockless anchor on the local tangent of the bow.
    for (const t of [0.759, 0.802, 0.845, 0.888, 0.925]) {
      const hawse = t > 0.91;
      const yaw = Math.atan2(sign, (width(t - 0.001) - width(t + 0.001)) / (0.00194 * H));
      const mount = K.anchor(g, hawse ? 'hawse' : 'porthole', sign * width(t), U - (hawse ? 1.56 : 0.74) + rise(t), H * t * (hawse ? 0.973 : 0.981));
      mount.rotation.y = yaw;
      const r = hawse ? 0.39 : 0.174;
      K.cyl(mount, m.black, 0, 0, 0.004, r, 0.127, 16).rotation.x = pi / 2;
      K.ring(mount, hawse ? m.black : m.bronze, 0, 0, 0.065, r, 0.029, 16, 6).rotation.x = 0;
      if (hawse) {
        K.rod(mount, m.black, [0, 0, 0.01], [0, -0.78, 0.3], 0.112);
        for (const k of sides) {
          K.rod(mount, m.black, [0, -0.78, 0.3], [k * 0.45, -0.52, 0.29], 0.135);
          K.cyl(mount, m.black, k * 0.45, -0.4, 0.29, 0.21, 0.47, 4, 0.025).name = 'fluke';
        }
      }
    }
    // Paired line-handling bitts on the bow and counter.
    for (const [x, y, z] of [[1.42, U, 0.703 * H], [2.4, D, -0.921 * H]]) {
      K.box(g, m.black, sign * x, y + 0.045, z, 0.53, 0.1, 1.13);
      for (const end of sides) {
        K.cylOn(g, m.black, sign * x, y + 0.084, z + end * 0.314, 0.151, 0.42, 12);
        K.cyl(g, m.black, sign * x, y + 0.51, z + end * 0.314, 0.212, 0.075, 12);
      }
    }
  }
  const roofEnd = classic ? 0.812 : 0.669;
  const topWidth = t => (R - 0.319) * (t < 0 ? plan(t) : plan(t * roofEnd));
  courses(c, [
    [null, null, c.T - 0.196, -0.99 * H, roofEnd * H, topWidth],
    ['galleryCanopy', m.ivory, c.T - 0.041, -0.99 * H, roofEnd * H, topWidth],
    ['sunDeck', m.deck, c.T, -0.988 * H, (roofEnd - 0.004) * H, t => topWidth(t) * 0.992],
  ], stations);
}

// The first swatch stays plain for the ports and companionway. The long
// saloon windows share a continuous sky reflection over the drawn curtains.
function saloonGlass(K, glass, bays) {
  const sheet = new Sheet(bays + 1, 1, 64);
  sheet.each((u, v) => {
    if (u < 1) return [39, 66, 83];
    const i = Math.floor(u), f = u - i;
    const light = 9 * Math.sin(i * 2.14) + 5 * Math.sin(0.69 * u);
    const reflection = 13 * v + (v > 0.48 + 0.12 * Math.sin(2.2 * u) ? 18 : 0);
    const brightness = light + reflection;
    const draw = [0, 0.18, 0, 0.11, 0.29, 0, 0.13][i % 7];
    const edge = Math.min(f, 1 - f);
    if (draw && edge < 0.08 + draw * (1 - 0.55 * Math.sin(v * Math.PI)) && v < 0.76) {
      const linen = 109 + 16 * Math.cos(84 * edge) + brightness;
      return [linen, linen + 4, linen - 2];
    }
    return [27 + brightness, 52 + brightness, 67 + brightness, .175 + .139 * v];
  });
  const map = new Three.DataTexture(new Uint8Array(sheet.data.buffer), sheet.W, sheet.H);
  Object.assign(map, { colorSpace: Three.SRGBColorSpace, generateMipmaps: true, anisotropy: 8,
    minFilter: Three.LinearMipmapLinearFilter, magFilter: Three.LinearFilter, needsUpdate: true });
  map.repeat.x = 1 / sheet.w;
  return K.mat('#FFFFFF', glass.roughness, glass.metalness, {
    name: glass.name, map, unique: true, transparent: true, depthWrite: false,
  });
}

// Transverse banks on timber plinths, separated by a central passage.
// Leave both vestibules and the cross-aisle in the middle of the room clear.
// The companion floor frames let each passenger follow the roll of the hull.
function furnishSaloon({K,g,m,anchors,classic},y,height,half,aft,fore,corner,count) {
  const pitch=(fore-aft-2*corner)/count,mid=(aft+fore)/2;
  const columns=half>4.9?4:3,span=columns*.583,run=fore-aft-2*corner;
  const cover=classic?m.green:m.oxide;
  for(const side of sides){
    const x=side*(half-.219-span/2);
    // Continuous joinery and battens, with narrow frosted ceiling lights.
    K.box(g,m.wood,side*(half-.126),y+.764,mid,.119,.112,run+.051).name='innerSill';
    K.box(g,m.rail,x,y+height-.061,mid,.24,.136,run+.045).name='lightingTrunk';
    for(let j=1;j<count;j+=3)
      K.cylOn(g,m.steel,x,y+height-.013,aft+corner+j*pitch,.033,.076,8).name='trunkHanger';
    for(const end of sides)
      K.box(g,m.rail,side*(half-.219-span*.25),y+height-.062,mid+end*(run/2-.127),
        span/2+.377,.104,.079).name='lightingBracket';
    for(let j=0;j<count;j++){
      const z=aft+corner+(j+.5)*pitch;
      if(j%2===0)K.box(g,m.light,x,y+height-.142,z,.129,.043,pitch*.86).name='saloonLight';
      if(j===Math.floor(count/2)||pitch<.9&&j%4===3)continue;
      const sign=j<count/2?1:-1;
      // Upholstery sits on the frame, which is supported at both ends.
      for(const e of sides)
        K.box(g,m.steel,x+e*(span/2-.16),y+.18,z,.075,.369,.337).name='benchPedestal';
      K.box(g,m.wood,x,y+.362,z,span,.09,.455).name='benchFrame';
      K.box(g,cover,x,y+.422,z,span-.02,.056,.442).name='benchCushion';
      const back=z-.238*sign;
      K.box(g,m.wood,x,y+.684,back,span,.656,.072).name='seatBack';
      K.box(g,cover,x,y+.725,back+.055*sign,span-.047,.47,.056).name='backPad';
      K.box(g,m.wood,x,y+1.012,back,span+.012,.05,.099).name='handRail';
      for(let col=0;col<columns;col++){
        const px=side*(half-.219-(col+.5)*.583);
        const frame=K.anchor(g,'saloonSeat.'+anchors.saloonSeats.length,px,y,z);
        frame.rotation.y=sign>0?0:pi;
        frame.userData.window=col===0;
        frame.userData.seatY=.45;
        anchors.saloonSeats.push(frame);
      }
    }
    for(let j=2;j<count-1;j+=5)
      K.cylOn(g,m.steel,side*(half-span-.42),y,aft+corner+j*pitch,.038,height+.012,8).name='grabPost';
  }
  // A low central locker on the wide deck, with space to walk either side.
  if(half>4.9){
    K.box(g,m.wood,0,y+.52,mid,1.47,1.042,run*.38).name='buffet';
    K.box(g,m.rail,0,y+1.067,mid,1.593,.071,run*.38+.08).name='counter';
    for(const sign of sides)K.box(g,m.wood,0,y+height*.5,mid+sign*run*.18,
      .134,height+.011,.134).name='casingPost';
  }
}

// Glazing sits between continuous coamings and lintels. The wraparound helm
// uses raked forward panes and narrower corners than the passenger saloons.
function cabin(c, y, height, half, aft, fore, count, helm = false) {
  const {K,g,m,classic,U}=c;
  const sill = helm ? 1.038 : .827, header = height - (helm ? 0.438 : 0.558);
  const corner = Math.min(half * 0.24, (fore - aft) * 0.152, 1.24);
  const outline = (h, extra = 0) => {
    const x = half + extra, back = aft - extra, front = fore + extra + (helm ? 0.14 * clamp(h - sill, 0, header - sill) : 0);
    const side = [[x - corner, back], [x, back + corner], [x, front - corner],
      [x - corner * 0.29, front - 0.29 * corner], [x - corner, front]];
    return [...side, ...side.toReversed().map(([w, z]) => [-w, z])].map(([w, z]) => [w, y + h, z]);
  };
  const saloon = !classic && !helm && y === U;
  const pitch = (fore - aft - 2 * corner) / count;
  for (const [h0, h1, material, extra, name] of [
    [0, sill, m.ivory, 0, 'coaming'], [sill, header, m.glass, -0.024, helm ? 'wheelhouseWindows' : 'saloonWindows'],
    [header, helm && !classic ? height - 0.14 : height, m.ivory, 0, 'lintel'],
    [sill - 0.054, sill + 0.016, helm ? m.wood : m.rail, 0.035, 'windowSill'],
  ]) {
    // A closed wall section has two narrow returns. A capped solid across
    // the whole beam would cut through everyone at sill height.
    const inner=extra-(material===m.glass?.016:.106);
    const outer=[outline(h0,extra),outline(h1,extra)];
    const skin=loft([...outer,outline(h1,inner),outline(h0,inner)],{loop:true});
    const part = emit(K, g, material, skin, { name, crease: 0.22 });
    if (material === m.glass) {
      const { position, normal, uv } = part.geometry.attributes;
      for (let k = 0; k < position.count; k++) {
        const side = !helm && Math.abs(normal.getX(k)) > 0.99;
        // Inner and outer faces of each pane see the very same curtain.
        const dz=position.getZ(k)-aft-corner;
        const u=(dz+extra)*(fore-aft-2*corner)/(pitch*(fore-aft-2*corner+2*extra));
        const v = (position.getY(k) - y - sill) / (header - sill);
        uv.setXY(k, side ? 1 + (position.getX(k) > 0 ? u : count - u) : 1.5, v);
      }
    }
  }
  if(!helm)furnishSaloon(c,y,height,half,aft,fore,corner,count);
  else {
    const consoleZ=fore-.548;
    K.box(g,m.wood,0,y+.475,consoleZ,half*1.42,.95,.616).name='chartConsole';
    K.box(g,m.black,0,y+.962,consoleZ,half*1.47,.08,.734);
    for(const x of [-1.77,-.53,1.885]){
      K.box(g,m.black,x,y+1.18,consoleZ,.606,.453,.107).rotation.x=.219;
      K.box(g,m.green,x,y+1.18,consoleZ-.058,.536,.379,.017).rotation.x=.219;
      K.box(g,m.steel,x,y+1.012,consoleZ-.23,.379,.04,.172);
    }
    K.cylOn(g,m.rail,0,y+.976,consoleZ-.13,.12,.315,14);
    K.ring(g,m.wood,0,y+1.266,consoleZ-.16,.229,.034,18,6);
    K.rod(g,m.steel,[-.213,y+1.266,consoleZ-.16],[.213,y+1.266,consoleZ-.16],.021);
    for(const s of sides){
      K.box(g,m.wood,s*(half-.53),y+.401,aft+1.55,.62,.81,.764);
      K.box(g,m.oxide,s*(half-.53),y+.807,aft+1.55,.619,.122,.774);
      K.rod(g,m.rail,[s*(half-.433),y+1.07,fore-1.4],[s*(half-.433),y+height-.05,fore-1.4],.033);
    }
  }
  if (saloon) {
    const span = count * pitch, z = (aft + fore) / 2;
    for (const s of sides) {
      const strip = (mat, h, offset, thickness, depth, name) => {
        K.box(g, mat, s * (half + offset), y + h, z, depth, thickness, span).name = name;
      };
      strip(m.ochre, height - 0.103, 0.044, 0.09, 0.101, 'saloonBrow');
      strip(m.steel, header + 0.031, 0.036, 0.073, 0.09, 'dripRail');
      strip(m.rail, header - 0.268, 0.006, 0.047, 0.083, 'transom');
      strip(m.steel, 0.145, 0.017, 0.083, 0.06, 'toeRail');
      for (let k = 0; k <= count; k++) {
        const u = aft + corner + k * pitch;
        K.box(g, m.black, s * (half + 0.009), y + (sill + header) / 2, u,
          0.088, header - sill, 0.263).name = 'windowRebate';
      }
    }
  }
  const lower = outline(sill), upper = outline(header);
  for (let i = 0; i < lower.length; i++) {
    const j = (i + 1) % lower.length;
    const n = i === 1 || i === 7 ? count : i === 4 || i === 9 ? Math.ceil((half - corner) * 1.65) : 1;
    for (let k = 0; k < n; k++) {
      const point = ring => ring[i].map((a, axis) => lerp(a, ring[j][axis], k / n));
      const a = point(lower), b = point(upper);
      const w = helm ? 0.122 : 0.209;
      const mullion = K.box(g, m.ivory, a[0], (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, w, Math.hypot(b[2] - a[2], header - sill) + 0.022, w);
      mullion.rotation.x = Math.atan2(b[2] - a[2], header - sill);
      mullion.name = 'mullion';
    }
  }
  if (helm) {
    if (!classic) emit(K, g, m.ochre, loft([outline(height - 0.14, 0.254), outline(height - 0.06, 0.28)]), { name: 'visorRim' });
    const visor=emit(K,g,m.deck,loft([outline(height-(classic?.14:.06),classic?.254:.28),
      outline(height,.281)]),{name:'visor'});
    dressSurface(visor,true,(aft+fore)/2);
    for (const k of [-1, 0, 1]) {
      const w = (half - corner) * 0.61 * k;
      K.rod(g, m.black, [w - 0.18, y + sill, fore + 0.026], [w + 0.19, y + header - 0.15, fore + 0.22], 0.023);
    }
  }
}

function galleries(c) {
  const { K, g, m, H, R, D, U, T, classic, width } = c;
  const gate = (classic ? 0.057 : -0.304) * H;
  const gap = classic ? 4.6 : 4.1;
  const coreAft = (classic ? -0.072 : -0.756) * H, coreFore = (classic ? 0.495 : 0.107) * H;
  const outer = R - 0.334;
  const bays = classic ? 17 : 23;
  m.glass = saloonGlass(K, m.glass, Math.max(bays,Math.ceil(1.44*H/1.25)));
  cabin(c, U, T - U - 0.19, outer, coreAft, coreFore, bays);
  // Recessed saloons leave a walkable outside promenade and a clear
  // transverse passage at the boarding gates.
  for (const [a, b] of [[-0.794 * H, gate - gap / 2 - 0.24], [gate + gap / 2 + 0.24, 0.62 * H]]) {
    cabin(c, D, U - D - 0.16, R - 2.259, a, b, Math.round((b - a) / 1.25));
  }
  if (classic) cabin(c, U, T - U - 0.19, R - 2.587, -0.834 * H, coreAft + 0.014, 20);
  else cabin(c, U, T - U - 0.19, R - 2.113, coreFore - 0.02, 0.636 * H, 13);
  // The open stern gallery has a sheltered seating strip. Two glazed
  // doors and the hose lockers return onto the aft ends of both saloons.
  if(!classic)aftGallery(c,coreAft);
  const landingX = R - 0.295;
  for (const sign of sides) {
    landing(c, sign, landingX, D, gate, gap);
    for (const end of sides) {
      const z = gate + end * (gap / 2 + 0.14);
      K.box(g, m.ivory, sign * (landingX - 0.243), (D + U - 0.207) / 2, z, 0.36, U - D - 0.207, 0.275);
    }
    // Flared bottom knees and radiused inner corners around the gallery openings.
    for (const [z, y, h] of [[gate - gap / 2, D, U - D - 0.21], [coreAft + 0.24, U, T - U - 0.177]]) {
      const edge = [[0, 0], [-2.716, 0], [-0.936, 0.668], [-0.559, 0.907],
        [-0.384, 1.14], [-0.346, h - 0.508], [-0.405, h - 0.321],
        [-0.544, h - 0.172], [-0.73, h - 0.102], [-1.49, h - 0.065], [-1.73, h], [0, h]];
      emit(K, g, m.ivory, profileX(edge.map(([u, v]) => [z + u, y + v]), 0.114,
        sign * (width(z / H) - 0.146)), { name: 'galleryKnee' });
    }
    for (const [a, b, y, scale] of [
      [-0.9974 * H, gate - gap / 2, D, 1], [gate + gap / 2, 0.71 * H, D, 1],
      [-0.9974 * H, coreAft, U, 0.992], [coreFore, 0.757 * H, U, 0.989],
    ]) {
      const count = Math.ceil((b - a) / 1.61);
      const edge = z => {
        const t = z / H;
        return [sign * (width(t) - 0.083), y === D ? y : y + rise(t), z * scale];
      };
      const line = sample(count, u => edge(lerp(a, b, u)));
      // Shorter intervals around the tight stern radius.
      if (a < -0.98 * H) {
        line.splice(1, 0, edge(a + 0.11), edge(a + 0.42), edge(a + 0.86));
        line.unshift([0, y, scale * (-H + 0.049)]);
      }
      railing(c, line);
      for (let i = 1; i < count; i += 3) {
        const [x, base, z] = edge(lerp(a, b, i / count));
        const top = y === D ? U - 0.19 + rise(z / H) : T - 0.17;
        if (y === U && z > H * (classic ? 0.802 : 0.66)) continue;
        K.cylOn(g, m.rail, x, base, z, 0.055, top - base, 9).name = 'galleryStanchion';
        for (const dir of sides) K.rod(g, m.rail, [x, top - 0.48, z], [x, top, z + dir * 0.43], 0.033, 7);
      }
      const n = y === D ? 2 : Math.round((b - a) / 1.99);
      for (let i = 0; i < n; i++) {
        const [x, h, z] = edge(lerp(Math.max(a, -0.893 * H), b, (i + 0.5) / n));
        const slope = (width((z - 0.05) / H) - width((z + 0.05) / H)) / 0.1;
        lifeRing(c, x + sign * 0.073, h + 0.638, z, Math.atan2(sign, slope));
      }
    }
    for (let z = -0.694 * H; z < 0.509 * H; z += 3.37) {
      if (Math.abs(z - gate) > gap / 2 + 1.81) bench(c, sign * (R - 1.918), D, z, sign);
      if (z < coreAft - 1.52 || z > coreFore + 1.52) bench(c, sign * (R - 1.716), U, z, sign);
    }
  }
  // The central casing has a different profile on the two boats.
  const length = classic ? 10.34 : 3.31, z = gate + gap / 2 + length / 2 + 0.36;
  for (const sign of sides) {
    const x = sign * (outer - 0.465);
    K.box(g, m.ivory, x, (D + U - 0.21) / 2, z, 0.458, U - D - 0.21, length);
    for (let i = 0; i < (classic ? 5 : 2); i++) {
      K.cyl(g, m.glass, x + 0.23 * sign, U - 0.745, z - length / 2 + 0.78 + i * 2.1, 0.136, 0.044, 14).rotation.z = pi / 2;
    }
  }
}

// Aft arrangement from the passenger photo of Barış Manço, 2020.
// https://commons.wikimedia.org/wiki/File:Barış_Manço_vapuru_(2020).jpg
function aftGallery({K,g,m,H,D,U,T,width},upperAft){
  for(const [floor,ceiling,z] of [[D,U,-.794*H],[U,T,upperAft]]){
    for(const sign of sides){
      const x=sign*.63;
      K.box(g,m.wood,x,floor+1.014,z-.081,1.185,2.028,.106).name='saloonDoor';
      K.box(g,m.black,x,floor+1.359,z-.144,.926,.932,.044);
      K.box(g,m.steel,sign*.201,floor+.97,z-.187,.054,.346,.064);
      const cx=sign*2.44;
      K.box(g,m.oxide,cx,floor+1.47,z-.095,.722,.79,.286).name='fireLocker';
      K.box(g,m.vermilion,cx,floor+1.47,z-.249,.695,.759,.04);
      K.box(g,m.rail,cx+.086,floor+1.45,z-.279,.053,.377,.023);
      for(const p of [0,1])K.box(g,m.rail,cx-.001+p*.016,floor+1.626-p*.156,z-.28,.207-.04*p,.05,.02);
      // Timber bench across the aft bulkhead, outside the doors.
      if(floor===U){
        const seat=K.anchor(g,'counterSeat',sign*4.014,U,z-.437);
        seat.rotation.y=pi;
        for(const j of [-.731,.731]){
          K.box(seat,m.rail,j,.212,0,.071,.426,.396);
          K.box(seat,m.rail,j,.647,-.258,.063,.61,.071);
        }
        for(let j=0;j<4;j++){
          K.box(seat,m.wood,0,.424,(j-1.5)*.126,1.967,.057,.117);
          if(j<3)K.box(seat,m.wood,0,.576+j*.146,-.222,1.96,.142,.076);
        }
      }
    }
    for(let i=-2;i<=2;i++){
      const px=i*1.49;
      K.box(g,m.rail,px,ceiling-.206,z-2.26,.214,.115,1.96);
      K.box(g,m.light,px,ceiling-.267,z-2.26,.139,.023,1.832).name='galleryStrip';
    }
    for(const side of sides){
      const px=side*3.18;
      K.cylOn(g,m.rail,px,floor,z-2.4,.051,ceiling-floor-.169,9);
      K.rod(g,m.rail,[px,ceiling-.68,z-2.4],[px,ceiling-.164,z-1.887],.045,7);
    }
  }
  // Drip channel and safety pickets around the stern counter.
  for(const side of sides)for(let j=0;j<39;j++){
    const t=-.994+.236*j/38;
    const x=side*(width(t)-.083);
    K.cylOn(g,m.rail,x,U,t*H*.992,.015,1.012,6);
  }
}

function funnel({ K, g, m, classic, H, T, anchors }) {
  const z = H * (classic ? 0.164 : -0.035);
  const stack = K.anchor(g, g.name + '.uptake', 0, T, z);
  const top = classic ? 4.65 : 5.22;
  const section = (h, lip = 0) => {
    const f = h / top, a = (classic ? 1.47 : 1.24) - 0.213 * f + lip;
    return ringAt(h, 32, a).map(([x, y, p]) => [x, y + p * f * 0.127, p * 1.51 - f * (classic ? 0.68 : 0.36)]);
  };
  const bands = classic
    ? [[0.1, m.black], [0.496, m.ochre], [0.91, m.ivory], [0.951, m.ochre], [1, m.black]]
    : [[0.19, m.black], [0.39, m.ochre], [0.819, m.ivory], [0.87, m.ochre], [1, m.black]];
  let bottom = 0;
  for (const [end, color] of bands) {
    let material=color;
    const emblem=color===m.ivory;
    if(emblem){
      const face=new Sheet(4,2.3,144);
      face.each(()=>[247,244,233]);
      crossedAnchors(face,2,1.15,1.934);
      const map=new Three.DataTexture(new Uint8Array(face.data.buffer),face.W,face.H);
      Object.assign(map,{colorSpace:Three.SRGBColorSpace,magFilter:Three.LinearFilter,
        minFilter:Three.LinearMipmapLinearFilter,generateMipmaps:true,anisotropy:8,needsUpdate:true});
      material=K.mat('#FFFFFF',color.roughness,color.metalness,{name:'ferry.crossedAnchors',map,unique:true});
    }
    // Paint the mantle itself so the mark follows both the rake and taper
    // of the stack, with no separate coplanar badge to shimmer.
    const part=emit(K,stack,material,loft([section(bottom),section(top*end)]),{name:'funnel'});
    if(emblem){
      const {position,uv}=part.geometry.attributes;
      for(let i=0;i<position.count;i++){
        const high=position.getY(i)>=(bottom+top*end)*.5;
        const f=high?end:bottom/top;
        const along=position.getZ(i)+f*(classic?.68:.36);
        uv.setXY(i,.5+along/4,high?0:1);
      }
    }
    bottom = top * end;
  }
  emit(K, stack, m.black, loft([section(top - 0.116, 0.058), section(top + 0.03, 0.067)]), { name: 'stackCap' });
  anchors.funnel = K.anchor(stack, g.name + '.exhaust', 0, top + 0.05, classic ? -0.68 : -0.36);
  for (const sign of sides) {
    for (const offset of [3.04, 5.07]) {
      const x = sign * 1.21, base = z - offset;
      K.cylOn(g, m.ochre, x, T, base, 0.32, 1.74, 14);
      K.cylOn(g, m.ochre, x, T + 1.47, base, 0.34, 0.35, 14, 0.468);
      K.cylOn(g, m.ochre, x, T + 1.82, base, 0.468, 0.375, 14);
      K.cylOn(g, m.black, x, T + 2.191, base, 0.433, 0.147, 14);
      K.cylOn(g, m.ochre, x, T + 2.323, base, 0.508, 0.103, 14, 0.482).name = 'ventilator';
    }
  }
}

function mast(c, base, z, height, main) {
  const { K, g, m, H, R, T, anchors, classic } = c;
  const top = base + height;
  const r = main ? 0.203 : 0.096;
  K.cylOn(g, m.ochre, 0, base, z, r, height, 14, 0.048).name = main ? 'mainmast' : 'foremast';
  K.cylOn(g, m.ochre, 0, base, z, r * 2.24, 0.89, 14, r * 0.92);
  const spread = main ? 2.44 : 1.19;
  K.rod(g, m.ochre, [-spread, top - 2.82, z], [spread, top - 2.82, z], 0.047);
  for (const sign of sides) {
    const yard = [sign * spread, top - 2.82, z];
    K.rod(g, m.black, [0, top - 0.11, z], yard, 0.019, 6);
    K.rod(g, m.black, yard, [sign * (R - 1), T, z - (main ? 4 : 1.8)], 0.016, 6);
    K.rod(g, m.black, [0, top - 0.39, z], [sign * (R - 1.46), T, z + (main ? 3.51 : 1.04)], 0.014, 6);
  }
  K.cylOn(g, m.black, 0, top - 0.13, z, 0.127, 0.135, 10);
  K.egg(g, m.light, 0, top + 0.076, z, 0.084, 0.119, 0.084, 10);
  if (main) {
    anchors.mast = K.anchor(g, g.name + '.masthead', 0, top, z);
    if (classic) K.cylOn(g, m.ochre, 0, top - 6.17, z, 0.59, 1.361, 16, 0.793);
    for (const h of [1.48, 3.63]) {
      K.rod(g, m.ochre, [0, base + h - 0.77, z], [0, base + h, z + 1.34], 0.083);
      K.box(g, m.ochre, 0, base + h, z + 0.79, 0.52, 0.13, 1.63);
      K.cylOn(g, m.rail, 0, base + h, z + 1.249, 0.215, 0.39, 12);
      // The upper scanner rotates. The lower fixed array faces forward.
      if (h > 2) {
        anchors.radar = K.dynamic(g, g.name + '.scanner', 0, base + h + 0.427, z + 1.249);
        K.box(anchors.radar, m.rail, 0, 0, 0, 2.124, 0.114, 0.202).name = 'radar';
      } else K.box(g, m.rail, 0, base + h + 0.427, z + 1.249, 1.692, 0.125, 0.212);
    }
  } else {
    K.rod(g, m.black, [0, top, z], [0, c.U + 1.63, H * 0.959], 0.019, 7);
    K.rod(g, m.black, [0, top, z], [0, anchors.mast.position.y - 3.84, anchors.mast.position.z], 0.016, 6);
  }
}

function davits({ K, g, m, H, R, T, U, classic }, sign) {
  const x = sign * (R - (classic ? 1.986 : 1.116)), y = classic ? U + 0.87 : T + 0.84;
  const z = (classic ? 0.59 : -0.119) * H;
  const boat = K.anchor(g, 'tender', x, y, z);
  for (const end of sides) {
    const u = end * 1.469;
    K.pipe(boat, m.rail, [[-sign * 0.967, -0.88, u], [-sign * 0.967, 1.035, u], [-sign * 0.69, 1.535, u], [0, 1.708, u]], 0.061);
    K.rod(boat, m.black, [0, 1.708, u], [0, 0.32, u], 0.02);
  }
  const row = (y, a, b) => ringAt(y, 18, 1).map(([x, h, z]) => [x * a, h + 0.114 * z ** 2, z * b]);
  emit(K, boat, m.ivory, loft([row(-0.42, 0.19, 1.6), row(-0.25, 0.51, 1.99), row(0.138, 0.727, 2.342)]), { name: 'tenderHull' });
  emit(K, boat, classic ? m.rail : m.vermilion, loft([row(0.133, 0.734, 2.35), row(0.346, 0.64, 2.24), row(0.44, 0.288, 1.95)]), { name: 'tenderCover' });
}

// Shallow camber for drainage, with the gallery framing set in from the
// eaves. The crown clears the two forward ventilator heads.
function passengerCanopy({ K, g, m, H, R, T }) {
  const centre = -0.38 * H, length = H * 0.39, half = R - 0.8705;
  const posts = [-0.553, -0.441, -0.331, -0.219].map(t => t * H);
  const crown = x => T + 2.28 + 0.235 * (1 - (x / half) ** 2);
  const section = (width, bottom, top) => {
    const span = sample(12, u => width * (2 * u - 1));
    return [...span.map(x => [x, crown(x) + bottom]), ...span.toReversed().map(x => [x, crown(x) + top])];
  };
  const awning=emit(K, g, m.deck, plate(section(half, 0, 0.146), length, centre), { name: 'galleryAwning' });
  dressSurface(awning,true,centre);
  for (const z of posts) {
    emit(K, g, m.rail, plate(section(half - 0.11, -0.117, 0.008), 0.125, z), { name: 'awningBeam' });
    for (const s of sides) {
      const x = s * (R - 1.591);
      K.cylOn(g, m.rail, x, T, z, 0.068, crown(x) - T - 0.042, 9);
      K.cylOn(g, m.steel, x, T, z, 0.099, 0.148, 9);
      K.rod(g, m.rail, [x, T + 1.864, z], [x - s * 0.524, crown(x) - 0.044, z], 0.048, 7);
    }
  }
  for (const s of sides) {
    const x = s * half;
    K.box(g, m.rail, x, T + 2.307, centre, 0.109, 0.213, length + 0.068).name = 'awningFascia';
    K.box(g, m.steel, x + s * 0.023, T + 2.409, centre, 0.092, 0.057, length + 0.082).name = 'dripEdge';
    K.box(g, m.green, x, T + 2.229, centre, 0.126, 0.061, length + 0.074).name='awningBinding';
    for(const z of posts){
      K.box(g,m.steel,x,T+2.36,z,.148,.129,.081).name='gutterClip';
      K.rod(g,m.rail,[x,T+2.255,z],[s*(R-1.591),T+2.047,z],.036,8);
    }
    const end = centre + s * length / 2;
    emit(K, g, m.rail, plate(section(half - 0.024, -0.072, 0.14), 0.094, end), { name: 'awningEnd' });
  }
  for (let k = -5; k <= 5; k++) {
    const x = half * k / 6;
    K.box(g, m.rail, x, crown(x) + 0.154, centre, 0.054, 0.035, length - 0.036).name = 'plateSeam';
  }
  for (let i = 0; i < posts.length - 1; i++) {
    const z = (posts[i] + posts[i+1]) / 2;
    for (const s of sides) {
      const x = s * (R - 1.591);
      K.rod(g, m.rail, [x, T + 1.92, posts[i]], [x, T + 2.259, posts[i] + 0.44], 0.04, 7);
      K.rod(g, m.rail, [x, T + 1.92, posts[i+1]], [x, T + 2.259, posts[i+1] - 0.44], 0.04, 7);
      K.box(g, m.rail, x, T + 2.295, z, 0.118, 0.137, posts[i+1] - posts[i]);
    }
  }
}

function upperWorks(c) {
  const { K, g, m, H, R, T, classic, anchors } = c;
  const fore = H * (classic ? 0.476 : 0.262), aft = fore - (classic ? 6.74 : 6.16);
  const helm = T + 2.67, half = R - 1.289;
  const stern = H * (classic ? -0.266 : -0.745);
  cabin(c, T, helm - T, half, aft, fore, 4, true);
  anchors.bridge = K.anchor(g, g.name + '.bridge', 0, T, fore - 1.31);
  lightPair(c, classic ? R - 0.329 : half + 0.083, T + 1.39, fore - 1.69);
  for (const sign of sides) {
    const x = sign * (R - 0.566);
    if (classic) {
      // The restored vessel has broad white bridge wings sweeping into the
      // upper promenade, with a short pair of side lights above the curved edge.
      const wing = [[-5.41, 0], [-4.02, 0.2], [-3.24, 0.54], [-2.63, 1.095],
        [-2.256, 1.748], [-1.996, 2.59], [-0.124, 2.59], [0.325, -0.121], [-5.41, -0.121]];
      const side = sign * (R - 0.464);
      emit(K, g, m.ivory, profileX(wing.map(([u, v]) => [fore + u, T + v]), 0.153, side), { name: 'bridgeWing' });
      for (const u of [-1.601, -0.814])
        K.box(g, m.glass, side + sign * 0.077, T + 1.968, fore + u, 0.039, 0.634, 0.613);
      K.box(g, m.ivory, sign * (R - 1.081), T + 2.589, fore - 1.171, 1.496, 0.152, 2.219);
    }
    railing(c, [[x, T, aft], [x, T, fore - 0.61], [sign * (half - 0.52), T, fore + 0.589], [0, T, fore + 0.589]]);
    K.cylOn(g, m.rail, 2.031 * sign, helm, fore - 1.345, 0.091, 0.623, 9);
    K.egg(g, m.rail, 2.031 * sign, helm + 0.758, fore - 1.345, 0.344, 0.307, 0.344);
    davits(c, sign);
    const end = classic ? aft : -0.216 * H;
    railing(c, sample(13, t => [x, T, lerp(stern, end, t)]));
    for (let z = stern + 1.2; z < end; z += 2.14) lifeRing(c, x + sign * 0.072, T + 0.586, z);
    for (let z = stern + 1.78; z < end - 1.26; z += 3.1) bench(c, sign * (R - 1.186), T, z, -sign);
    if (!classic) {
      K.cylOn(g, m.ochre, x - sign * 1.32, T, -0.694 * H, 0.204, 2.37, 12);
      K.cylOn(g, m.ochre, x - sign * 1.32, T + 2.33, -0.694 * H, 0.326, 0.42, 12);
    }
  }
  railing(c, sample(7, t => [(R - 0.566) * (2 * t - 1), T, stern]));
  // Companionway with paired doors, louvred vents and a drip edge.
  const access = classic ? stern + 1.712 : -H * 0.473;
  K.roundedBox(g, m.ivory, 0, T + 1.049, access, 2.56, 2.1, 2.31, { radius: 0.154, segments: 2 });
  K.box(g, m.rail, 0, T + 2.119, access, 2.663, 0.091, 2.384);
  for (const sign of sides) {
    K.box(g, m.wood, 0.448 * sign, T + 0.996, access - 1.164, 0.871, 1.968, 0.051);
    K.box(g, m.glass, 0.448 * sign, T + 1.408, access - 1.201, 0.623, 0.776, 0.041);
    K.rod(g, m.bronze, [0.101 * sign, T + 0.782, access - 1.204], [0.101 * sign, T + 0.996, access - 1.204], 0.022);
    K.box(g, m.black, 1.28 * sign, T + 1.309, access, 0.04, 0.868, 1.345);
    for (let i = 0; i < 7; i++)
      K.box(g, m.rail, 1.315 * sign, T + 0.938 + i * 0.124, access, 0.097, 0.046, 1.364).rotation.z = sign * 0.31;
  }
  // Liferaft canisters in chocks, clear of the side benches.
  const raftZ = classic ? -H * 0.37 : -H * 0.824;
  for (const sign of sides) {
    for (let i = 0; i < 3; i++) {
      const x = sign * (1.054 + 0.906 * i);
      K.box(g, m.steel, x, T + 0.084, raftZ, 0.631, 0.17, 1.417);
      K.roundedBox(g, m.rail, x, T + 0.473, raftZ, 0.753, 0.722, 1.566, { radius: 0.312, segments: 2 }).name = 'raftCase';
      for (const k of sides)
        K.cyl(g, m.ochre, x, T + 0.473, raftZ + k * 0.392, 0.384, 0.065, 16).rotation.x = pi / 2;
    }
  }
  if (!classic) passengerCanopy(c);
  funnel(c);
  mast(c, helm, fore - 3.64, classic ? 14.62 : 10.395, true);
  mast(c, T, (classic ? 0.649 : 0.583) * H, classic ? 10.42 : 8.413, false);
  ensign(c, T, -H + 2.761, 1.36);
}

function waterTaxi(c) {
  const { K, g, m, D, H, R, anchors } = c;
  const breadth = t => R * (1 - 0.163 * clamp((-t - 0.35) / 0.65) ** 2 - 0.982 * clamp((t - 0.22) / 0.78) ** 2.25);
  const sheer = t => D + 0.239 * clamp(t / 0.884) ** 2;
  const chine = k => t => k * breadth(t);
  courses(c, [
    [null, null, -c.spec.draft, -H * 0.615, H * 0.741, chine(0.071)],
    ['keel', m.black, -0.497, -H * 0.651, 0.792 * H, chine(0.58)],
    ['chine', m.black, -0.176, -H * 0.761, 0.871 * H, chine(0.866)],
    ['waterline', m.turquoise, 0.087, -H * 0.907, 0.931 * H, chine(0.946)],
    ['topsides', m.ivory, t => sheer(t) - 0.07, -H, 0.992 * H, chine(0.996)],
    ['rubRail', m.black, sheer, -H, H, breadth],
    ['foredeck', m.rail, t => sheer(t) + 0.035, -H, H * 0.998, chine(0.979)],
  ], stations);

  // Low, swept windscreen and a raised steering blister. The side windows
  // follow the sloping glasshouse all the way to the front quarter lights.
  const cabinRing = (y, radius, aft, fore) => {
    const half = sample(14, t => [
      radius * (1 - 0.415 * t ** 4), y, lerp(aft, fore, t),
    ]);
    return [...half, ...half.toReversed().map(([x, h, z]) => [-x, h, z])];
  };
  const steps = [
    [null, D + 0.01, 1.389, -3.891, 4.205], [m.ivory, 1.192, 1.435, -3.813, 4.03],
    [m.turquoise, 1.297, 1.452, -3.798, 3.988], [m.glass, 2.008, 1.281, -3.634, 2.617],
    [m.ivory, 2.132, 1.292, -3.651, 2.688], [m.turquoise, 2.2, 1.228, -3.58, 2.492],
  ];
  const rings = steps.map(([, ...args]) => cabinRing(...args));
  for (let j = 1; j < rings.length; j++)
    emit(K, g, steps[j][0], loft([rings[j - 1], rings[j]]), { name: j === 3 ? 'panoramicGlass' : 'coachroof' });
  const bridge = [[2.18, 0.914, -2.582, 0.491], [2.801, 0.811, -2.249, -0.418], [2.898, 0.831, -2.29, -0.381]];
  const helm = bridge.map(([h, x, back, front]) => [[x, h, back], [x, h, front], [-x, h, front], [-x, h, back]]);
  emit(K, g, m.glass, loft(helm.slice(0, 2)), { name: 'wheelhouseWindows' });
  emit(K, g, m.ivory, loft(helm.slice(1)), { name: 'wheelhouseCap' });
  anchors.bridge = K.anchor(g, g.name + '.bridge', 0, 2.2, -0.83);
  for (const [i, a] of helm[0].entries()) K.rod(g, m.ivory, a, helm[1][i], 0.057, 7);
  K.rod(g, m.ivory, [0, 1.279, 3.989], [0, 2.027, 2.612], 0.042);
  K.rod(g, m.ivory, [0, 2.187, 0.493], [0, 2.808, -0.423], 0.043);
  for (const sign of sides) {
    const corner = k => sign > 0 ? k : rings[2].length - k - 1;
    for (let j = 0; j <= 14; j += 2)
      K.rod(g, m.ivory, rings[2][corner(j)], rings[3][corner(j)], j === 0 ? 0.095 : 0.038, 8);
    for (const z of [-2.914, -1.56, -0.186, 1.207]) {
      K.rod(g, m.steel, [1.569 * sign, D, z], [1.569 * sign, 1.308, z - 0.296], 0.021);
    }
    const edge = sample(6, t => {
      const station = lerp(0.268, 0.978, t);
      return [sign * (breadth(station) - 0.083), sheer(station) + 0.019, station * H];
    });
    railing(c, edge, 0.769, m.steel, m.steel);
    K.pipe(g, m.steel, [[sign * 1.542, 1.284, -3.909], [sign * 1.569, 1.304, -2.845],
      [sign * 1.569, 1.31, 0.919], [edge[0][0], edge[0][1] + 0.769, edge[0][2]]], 0.025);
    landing(c, sign, 1.504, D + 0.035, -4.594, 1.184);
    K.box(g, m.ivory, sign * 0.82, 1.399, -3.762, 0.723, 1.581, 0.31).rotation.x = 0.12;
    K.pipe(g, m.steel, [[sign * 0.487, 0.933, -3.936], [sign * 0.487, 1.028, -4.066],
      [sign * 0.487, 1.852, -3.968], [sign * 0.487, 1.917, -3.797]], 0.021);
    K.rod(g, m.black, [sign * 0.428, 2.162, 0.564], [sign * 0.236, 2.644, -0.149], 0.013);
    K.cyl(g, m.steel, sign * 0.428, 2.159, 0.55, 0.039, 0.082, 10);
    K.rod(g, m.black, [sign * 0.202, 2.751, -0.299], [sign * 0.282, 2.449, 0.141], 0.016);
    K.roundedBox(g, m.ivory, sign * 0.583, 0.725, -5.163, 0.532, 0.425, 0.42, { radius: 0.116, segments: 2 });
    K.box(g, m.turquoise, sign * 0.583, 0.736, -5.163, 0.538, 0.069, 0.428);
  }
  K.box(g, m.rail, 0, 1.313, -3.859, 0.896, 1.624, 0.155).rotation.x = 0.118;
  K.box(g, m.glass, 0, 1.581, -3.923, 0.749, 0.681, 0.063).rotation.x = 0.118;
  lifeRing(c, 0.872, 1.39, -3.948, pi);
  railing(c, [[-1.511, D + 0.035, -5.329], [0, D + 0.035, -5.329], [1.511, D + 0.035, -5.329]], 1.021, m.steel, m.steel);
  lightPair(c, 0.834, 2.909, -1.486);
  K.cylOn(g, m.ivory, 0, 2.887, -1.256, 0.267, 0.243, 16);
  anchors.radar = K.dynamic(g, g.name + '.scanner', 0, 3.167, -1.256);
  K.box(anchors.radar, m.ivory, 0, 0, 0, 0.919, 0.106, 0.119).name = 'radar';
  K.cylOn(g, m.steel, 0, 2.884, -1.829, 0.04, 1.01, 10);
  K.egg(g, m.light, 0, 3.909, -1.829, 0.065, 0.093, 0.065);
  K.rod(g, m.steel, [0.819, 2.188, -3.043], [0.819, 3.891, -3.201], 0.015);
  anchors.mast = K.anchor(g, g.name + '.masthead', 0, 3.909, -1.829);
  ensign(c, 2.882, -1.991, 0.409);
}

/** Build a floating passenger vessel. setGate accepts a fraction and an
 * optional 'port', 'starboard' or 'both'. All setters take absolute values. */
export function createIstanbulFerry(K, parent, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('createIstanbulFerry: expected options');
  const { variant = 'pasabahce', name, propellerSpin = 0, rudder = 0, gate = 0, flagYaw = 0, radar = 0 } = options;
  if (typeof variant !== 'string' || !Object.hasOwn(ISTANBUL_FERRIES, variant)) throw new RangeError('createIstanbulFerry: unknown variant');
  if (name !== undefined && typeof name !== 'string') throw new TypeError('createIstanbulFerry: name must be a string');
  for (const field of ['x', 'y', 'z', 'yaw', 'propellerSpin', 'rudder', 'gate', 'flagYaw', 'radar'])
    if (options[field] !== undefined) finite(options[field], field);
  const spec = ISTANBUL_FERRIES[variant], { beam, length, deckHeight } = spec;
  const taxi = variant === 'denizTaksi', classic = variant === 'pasabahce';
  const D = taxi ? deckHeight - 0.035 : deckHeight;
  const H = length / 2, R = beam / 2, U = D + 2.842, T = U + (classic ? 3.191 : 2.946);
  const g = K.dynamic(null, uid('IstanbulFerry', name));
  const anchors = {
    bow: K.anchor(g, g.name + '.bow', 0, taxi ? D + 0.239 : U + 1.67, H),
    stern: K.anchor(g, g.name + '.stern', 0, taxi ? D + 0.035 : D, -H),
    keel: K.anchor(g, g.name + '.keel', 0, -spec.draft, 0),
    seats: [], saloonSeats: [], propellers: [], rudders: [],
  };
  const c = { K, g, m: finishes(K), anchors, spec, taxi, classic, H, R, D, U, T, gates: [],
    width: t => (R - 0.22) * plan(t) };
  if (taxi) waterTaxi(c);
  else {
    c.m.deck=deckFinish(K,variant);
    displacementHull(c);
    galleries(c);
    upperWorks(c);
  }
  propulsion(c);
  lettering(c);
  anchors.gates = c.gates.map(({ panel }) => panel);
  anchors.step = anchors.starboardLanding;
  anchors.deck = K.anchor(g, g.name + '.deck', 0, deckHeight, anchors.step.position.z);
  anchors.port = anchors.portLanding;
  anchors.starboard = anchors.starboardLanding;
  [anchors.propellerPort, anchors.propellerStarboard] = anchors.propellers;
  [anchors.rudderPort, anchors.rudderStarboard] = anchors.rudders;
  // Bake in vessel coordinates before applying the caller's transform. The
  // atelier preserves independent rigid groups for the screws, gates and flag.
  K.bakeStaticGroup(g);
  const api = controls(c);
  api.setPropellerSpin(propellerSpin);
  api.setRudder(rudder);
  api.setGate(gate);
  api.setFlagYaw(flagYaw);
  api.setRadar(radar);
  seat(g, options);
  if (parent) parent.add(g);
  return expose(g, api, anchors, { ...spec, variant });
}
