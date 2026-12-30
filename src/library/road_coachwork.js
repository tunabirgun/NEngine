import * as T from '../core/three.js';
import { clamp, cosEase, lerp, pi, tau } from '../core/math.js';
import { shell } from './seating/forms.js';
import { Sheet, move, rgb } from './streetscape/raster.js';
import { fitText } from './streetscape/lettering.js';

const sides = [-1, 1];
const rounded = (K, p, mat, x, y, z, w, h, d, radius = 0.02) =>
  K.roundedBox(p, mat, x, y, z, w, h, d, { radius, segments: 2 });

// A distant sky and street reflection for stages without an environment map.
// Work in world space so the glint travels over the curved panels on a turn.
function enamel(material, glazing = false) {
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      #ifndef USE_ENVMAP
        vec3 ray = (vec4(reflect(-geometryViewDir, normal), 0.) * viewMatrix).xyz;
        float y = ray.y + .032 * sin(8. * ray.x + 2. * ray.z);
        vec3 shade = mix(vec3(.048,.057,.061), vec3(.58,.69,.73), smoothstep(.11,.245,y));
        shade = mix(shade, vec3(.18,.32,.44), smoothstep(.245,.97,y));
        float rim = pow(1. - saturate(dot(normal, geometryViewDir)), 3.);
        outgoingLight += shade * (${glazing ? '.255 + .38 * rim' : '.065 + .235 * rim'});
      #endif
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => glazing ? 'coachGlass' : 'coachPaint';
  return material;
}

export function roadFinishes(K, paint) {
  return {
    paint: enamel(new T.MeshPhysicalMaterial({ color: paint, roughness: 0.32, metalness: 0.21, clearcoat: 0.58, clearcoatRoughness: 0.24 })),
    cream: K.mat('#f4e6be', 0.32, 0.16), dark: K.mat('#20262c', 0.38, 0.16),
    rubber: K.mat('#232325', 0.87), well: K.mat('#101319', 0.79), seat: K.mat('#45474c', 0.86),
    chrome: K.mat('#c6ced2', 0.22, 0.57), alloy: K.mat('#8e989f', 0.28, 0.46),
    glass: enamel(new T.MeshPhysicalMaterial({ color: '#192B35', roughness: 0.21, metalness: 0.24,
      transparent: true, opacity: 0.89, depthWrite: true }), true),
    white: K.mat('#deebed', 0.18, 0.16, { emissive: '#fff4d8', emissiveIntensity: 0.28 }),
    amber: K.mat('#f18118', 0.24, 0.10), red: K.mat('#901626', 0.19, 0.14),
    brake: K.mat('#d41b25', 0.23, 0.12, { unique: true, emissive: '#f0180b', emissiveIntensity: 0.12 }),
  };
}

// Closed lathed tyre with rounded shoulders, tread channels and a separate steered knuckle.
export function buildRoadWheel(K, root, spec, m, key, front, side) {
  const { wheelRadius: r, tyreWidth, trackWidth, frontZ, rearZ, variant } = spec;
  const pivot = K.dynamic(root, key + 'Knuckle', side * trackWidth / 2, r, front ? frontZ : rearZ);
  const hub = K.dynamic(pivot, key + 'Wheel');
  const w = tyreWidth / 2, rim = r * (variant === 'dolmus' ? 0.575 : 0.645);
  const profile = [[rim - 0.006, -w * 0.8], [rim + 0.012, -w], [r - 0.035, -w], [r - 0.008, -w * 0.9], [r, -w * 0.74]];
  for (const a of [-0.45, 0, 0.45]) profile.push([r, w * a - 0.004], [r - 0.006, w * a], [r, w * a + 0.004]);
  profile.push([r, w * 0.74], [r - 0.008, w * 0.9], [r - 0.035, w], [rim + 0.012, w], [rim - 0.006, w * 0.8], profile[0]);
  const tyre = K.lathe(hub, m.rubber, profile, 0, 0, 0, 64);
  tyre.name = key + 'Tyre';
  tyre.rotation.z = pi / 2;
  const disc = (p, material, offset, radius, depth, segments = 32) => {
    const part = K.cyl(p, material, side * offset, 0, 0, radius, depth, segments);
    part.rotation.z = pi / 2;
    return part;
  };
  disc(hub, m.well, -0.016, rim, tyreWidth * 0.68);
  disc(hub, m.alloy, w * 0.62, rim * 0.76, 0.012);
  rounded(K, pivot, m.dark, side * w * 0.74, 0, -rim * 0.63, 0.019, 0.105, 0.052);
  for (const [radius, tube, mat] of [[rim, 0.012, m.chrome], [rim + 0.028, 0.003, m.dark]]) {
    K.ring(hub, mat, side * w * 0.94, 0, 0, radius, tube, 44, 8).rotation.set(0, pi / 2, 0);
  }
  const count = variant === 'dolmus' ? 8 : variant === 'city_hatch' ? 10 : 15;
  for (let i = 0; i < count; i++) {
    const spoke = K.group(hub, side * w * 0.99);
    spoke.rotation.x = i * tau / count;
    const arm = rounded(K, spoke, i%2 && count === 10 ? m.dark : m.chrome, 0, rim * 0.58, 0,
      0.022, rim * 0.84, count === 10 ? 0.051 : 0.031, 0.008);
    arm.rotation.x = count === 15 ? 0.12 : (i % 2 ? -0.135 : 0.135);
  }
  disc(hub, m.alloy, w, 0.068, 0.036);
  disc(hub, m.dark, w + 0.02, 0.031, 0.008);
  for (let i = 0; i < 5; i++) {
    const nut = disc(hub, m.chrome, w + 0.02, 0.0095, 0.012, 6);
    nut.position.y = 0.049 * Math.sin(i * tau / 5);
    nut.position.z = 0.049 * Math.cos(i * tau / 5);
  }
  return { pivot, hub, tyre };
}

// The same local outline faces and metre-based rasteriser used by street signs.
function plaque(K, p, text, x, y, z, w, h, yaw, colour, ink, face = 'condensed') {
  const sheet = new Sheet(w, h, 512 / w);
  const line = fitText(face, text, w * 0.91, { cap: h * 0.62, tracking: 0.05 });
  const paper = colour ? rgb(colour) : [0,0,0,0];
  sheet.each(() => paper).fill(move(line.contours, (w - line.width) / 2, (h + line.cap) / 2), ink);
  const tex = new T.DataTexture(new Uint8Array(sheet.data.buffer), sheet.W, sheet.H);
  tex.flipY = true;
  tex.colorSpace = T.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.needsUpdate = true;
  const sign = K.solid(K.mesh(p, new T.BoxGeometry(w, h, 0.004), K.mat('#ffffff', 0.38, 0.05, {
    map: tex, alphaTest: colour ? 0 : .28,
  }), x, y, z));
  sign.rotation.y = yaw;
  sign.name = text;
  return sign;
}

function cabin(K, body, m, bus, hatch, belt) {
  const frontSeat = bus ? 1.27 : hatch ? 0.17 : 0.23;
  const base = bus ? 0.94 : 0.49;
  const seat = (x, z) => {
    const floor = bus ? 0.56 : 0.245;
    K.box(body, m.well, x, (base + floor) / 2, z, 0.31, base - floor, 0.314);
    rounded(K, body, m.dark, x, base - 0.085, z, 0.44, 0.15, 0.47, 0.06);
    rounded(K, body, m.seat, x, base + 0.208, z - 0.20, 0.448, 0.55, 0.112, 0.054).rotation.x = -0.16;
    rounded(K, body, m.dark, x, base + 0.22, z - 0.148, 0.298, 0.413, 0.039, 0.018).rotation.x = -0.16;
    for (const s of sides) K.cyl(body, m.alloy, x + s * 0.072, base + 0.51, z - 0.245, 0.008, 0.09, 8);
    rounded(K, body, m.dark, x, base + 0.617, z - 0.245, 0.26, 0.155, 0.12, 0.045);
  };
  for (const side of sides) seat(side * (bus ? 0.52 : 0.38), frontSeat);
  if (bus) {
    for (const z of [0.4, -0.31, -1.02, -1.73, -2.44]) {
      for (const x of [0.24, 0.70]) seat(x, z);
      if (z < -0.5) seat(-0.67, z);
    }
    for (const s of sides) {
      K.rod(body, m.cream, [s * 0.54, 2.09, -2.76], [s * 0.54, 2.09, 0.75], 0.017);
      for (const z of [-2.55, -0.98, 0.62]) K.cyl(body, m.alloy, s * 0.54, 2.26, z, 0.014, 0.354);
    }
    for (const z of [-0.55, 0.68]) K.cyl(body, m.cream, -0.825, 1.438, z, 0.018, 1.77);
    rounded(K, body, m.dark, -0.71, 0.464, 0.06, 0.096, 0.18, 1.22);
    rounded(K, body, m.dark, -0.846, 0.375, 0.06, 0.346, 0.068, 1.22);
    rounded(K, body, m.alloy, -0.97, 0.413, 0.06, 0.065, 0.012, 1.18);
  } else {
    for (const x of [-0.435, 0, 0.435]) seat(x, -0.668);
    rounded(K, body, m.dark, 0, 0.418, -0.078, 0.198, 0.326, 0.79);
    K.rod(body, m.alloy, [0, 0.54, 0.286], [0, 0.686, 0.248], 0.012);
    K.egg(body, m.dark, 0, 0.688, 0.248, 0.035);
  }
  const x = bus ? 0.52 : 0.38, z = frontSeat + 0.398;
  rounded(K, body, m.dark, 0, belt - 0.118, z + 0.216, bus ? 1.88 : 1.59, 0.217, 0.337, 0.057);
  rounded(K, body, m.well, 0, belt - 0.03, z + 0.047, 0.226, 0.148, 0.039);
  K.box(body, m.glass, 0, belt - 0.03, z + 0.025, 0.202, 0.119, 0.005);
  const column = K.group(body, x, belt - 0.073, z);
  column.rotation.x = 0.50;
  K.rod(column, m.dark, [0, 0, 0], [0, 0, 0.19], 0.045);
  const steering = K.dynamic(column, 'steeringWheel');
  K.ring(steering, m.dark, 0, 0, 0, 0.17, 0.016, 36).rotation.x = 0;
  for (const end of [[0.166, 0.018, 0], [-0.166, 0.018, 0], [0, -0.166, 0]]) K.rod(steering, m.alloy, [0, 0, 0], end, 0.018);
  rounded(K, steering, m.dark, 0, 0, 0, 0.16, 0.105, 0.064);
  return steering;
}

// The same station functions define the panel edges, windscreen and roof rails.
// A real opening between body sections lets the entire door leave the doorway.
export function buildCoachwork(K, body, spec, m) {
  const { variant, wheelRadius: r, frontZ, rearZ, height } = spec;
  const bus = variant === 'dolmus', hatch = variant === 'city_hatch', taxi = variant === 'istanbul_taxi';
  const half = spec.width / 2, end = spec.length / 2 - 0.045;
  const belt = bus ? 1.255 : hatch ? 0.903 : 0.917;
  const bottom = bus ? 0.207 : 0.157;
  const roofY = height - (bus ? 0.132 : 0.094);
  const w = half - 0.012, roofW = w - (bus ? 0.134 : 0.233);
  const arch = r + (bus ? 0.068 : 0.052);
  const front = frontZ - arch - 0.025, rear = rearZ + arch + 0.025;
  const wind = bus ? 2.265 : front, tail = bus ? -2.78 : hatch ? -1.758 : -1.61;
  const brow = bus ? 1.517 : hatch ? 0.124 : 0.161;
  const back = bus ? -2.66 : hatch ? -1.322 : -0.986;
  const pillar = bus ? 0.70 : hatch ? -0.188 : -0.157;
  const sideEnd = bus ? -0.575 : pillar, sideFront = bus ? pillar : front;
  const door = K.dynamic(body, bus ? 'slidingDoor' : 'passengerDoor', -w, 0, sideFront);
  const panel = K.group(door, w, 0, -sideFront);
  const mid = (sideFront + sideEnd) / 2;
  rounded(K, panel, m.dark, -w + 0.082, (belt + bottom) / 2, mid, 0.052, belt - bottom - 0.089, sideFront - sideEnd - 0.054);
  rounded(K, panel, m.seat, -w + 0.128, belt - 0.253, mid, 0.082, 0.083, 0.50);
  rounded(K, panel, m.alloy, -w + 0.116, belt - 0.129, mid + 0.187, 0.028, 0.034, 0.148);
  if (bus) {
    // Upper guide and sliding roller arm, carried with the door.
    K.rod(body, m.dark, [-roofW + 0.033, roofY, -1.987], [-roofW + 0.033, roofY, 0.692], 0.018);
    K.rod(panel, m.alloy, [-roofW, roofY, sideEnd + 0.05], [-roofW + 0.179, roofY, sideEnd + 0.05], 0.016);
  } else {
    for (const y of [0.347, 0.769]) K.cyl(body, m.alloy, -w, y, sideFront, 0.018, 0.078);
  }
  const setDoor = value => {
    const u = clamp(value);
    if (bus) {
      door.position.x = -w - 0.145 * cosEase(u / 0.25);
      door.position.z = sideFront - 1.31 * cosEase((u - 0.14) / 0.86);
    } else door.rotation.y = 1.116 * u;
  };
  const sill = z => belt + (bus ? 0 : hatch ? 0.114 : 0.076) * clamp((wind - z) / (wind - tail)) ** 1.54;
  const shoulder = z => {
    const u = z > wind ? (z - wind) / (end - wind) : z < tail ? (tail - z) / (end + tail) : 0;
    return sill(z) - (z > wind ? (bus ? 0.276 : 0.227) : bus ? 0.036 : 0.111) *
      (0.59 * u ** 1.28 + 0.41 * u ** 5);
  };
  const inset = bus ? 0.046 : 0.064;
  const width = z => {
    const corner = Math.min(bus ? 0.41 : 0.58, z < 0 ? end + tail : end - wind);
    const t = clamp(1 - (end - Math.abs(z)) / corner);
    return w - (bus ? .004 : .014) - (bus ? 0.124 : 0.182) * (0.34 * t * t + 0.66 * t ** 5);
  };
  const retreat = (z, x) => {
    const reach = Math.min(0.5, z < 0 ? end + tail : end - wind);
    const t = clamp(1 - (end - Math.abs(z)) / reach);
    return z - Math.sign(z) * (bus ? 0.088 : 0.145) * t ** 1.3 * (x / width(z)) ** 2;
  };
  const skin = (s, z, y) => {
    const v = clamp((y - bottom) / (shoulder(z) - bottom));
    const axle = Math.min(Math.abs(z - rearZ), Math.abs(z - frontZ));
    const haunch = Math.exp(-((axle / .586) ** 2));
    const flute = Math.exp(-(((v - (hatch ? .31 : .72)) / .098) ** 2));
    const x = width(z) - 0.067 * (1 - v) ** 5 - inset * v ** 7 +
      ((bus ? .005 : .014) * haunch - (bus ? .004 : .017) * (1-haunch) -
       (hatch ? .033 : .016) * flute * (1-haunch)) * Math.sin(pi*v) +
      0.005 * Math.sin(v * pi * 0.8);
    return [s * x, y, retreat(z, x)];
  };
  const strip = (part, mat, fn, nu, nv, thickness, name) => {
    const partMesh = shell(K, part, mat, fn, { nu, nv, thickness });
    partMesh.name = name;
    return partMesh;
  };
  const line = (fn, n = 16) => Array.from({ length: n + 1 }, (_, i) => fn(i / n));
  const roof = m.paint;
  const crown = z => roofY - (bus ? 0.066 : hatch ? 0.088 : 0.079) * ((z - back) * 2 / (brow - back) - 1) ** 2;
  const top = (x, v) => {
    const z = lerp(back, brow, v);
    return [x * roofW, crown(z) + (1 - 0.52 * x ** 2 - 0.48 * x ** 6) * (height - roofY - 0.014),
      z + (2 * v - 1) * (1 - x * x) * 0.092];
  };
  const archZ = (a, b, v) => lerp(a, b, v) + (a - b) * (bus ? 0.044 : 0.105) * Math.sin(pi * v);
  const across = (s, z, v) => {
    const x = lerp(width(0) - inset + 0.003, roofW, v) + (bus ? 0.037 : 0.033) * Math.sin(pi * v);
    const h = crown(clamp(z, back, brow));
    return [s * x, lerp(sill(z), h, v) + (bus ? 0.077 : 0.046) * Math.sin(pi * v), z];
  };
  strip(body, roof, (u, v) => top(2 * u - 1, v), 28, 22, 0.028, 'crownedRoof');
  rounded(K, body, m.well, 0, bottom + 0.038, 0, (spec.trackWidth / 2 - 0.264) * 2, 0.088, end * 2 - 0.16);
  rounded(K, body, m.dark, 0, bus ? 0.549 : 0.25, (front + rear) / 2, 2 * w - 0.159, 0.082, front - rear);
  rounded(K, body, m.dark, 0, bus ? 0.549 : 0.25, (front - end) / 2, spec.trackWidth - 0.5, 0.083, front + end - 0.10);
  const engine = rounded(K, body, m.well, 0, shoulder(end) - 0.128, (wind + end) / 2 - 0.105,
    spec.trackWidth - 0.5, 0.134, end - wind - 0.21);
  engine.name = 'engineBay';
  if (!bus) rounded(K, body, m.dark, 0, belt - 0.067, (tail - 1.02) / 2, 1.51, 0.081, -tail - 1.02);
  for (const z of [frontZ, rearZ]) K.rod(body, m.well, [-w + 0.14, r, z], [w - 0.14, r, z], 0.047);
  const steering = cabin(K, body, m, bus, hatch, belt);

  for (const s of sides) {
    const entry = s < 0 ? panel : body;
    const wall = (part, z0, z1, axle) => {
      const stations = [[z0, bottom]];
      if (axle !== undefined) {
        // Keep the stations monotonic in Z even below the axle. The upper
        // corners then stay smooth where the arch blends into the sill.
        for (let i = 1; i < 12; i++) stations.push([lerp(z0, axle - arch - 0.01, i / 12), bottom]);
        const edge = [];
        for (let i = 0; i <= 32; i++) {
          const t = (i - 16) * pi / 30;
          const foot = i === 0 || i === 32;
          const z = axle + (foot ? Math.sign(t) * (arch + 0.01) : arch * Math.sin(t));
          const y = foot ? bottom : r + arch * Math.cos(t);
          stations.push([z, y]);
          const pt = skin(s, z, y);
          edge.push([pt[0] + s * 0.003, y, pt[2]]);
        }
        K.pipe(body, hatch ? m.dark : m.paint, edge, 0.014, 8, false, 36);
        strip(body, m.well, (u, v) => {
          const [x, y, z] = edge[Math.round(u * 32)];
          return [x - s * (0.014 + 0.335 * v), y, z];
        }, 32, 1, 0.015, 'wheelLiner');
      }
      for (let i = 1, start = stations.at(-1)[0]; i <= 12; i++) stations.push([lerp(start, z1, i / 12), bottom]);
      strip(part, m.paint, (u, v) => {
        const [z, low] = stations[Math.round(u * (stations.length - 1))];
        return skin(s, z, lerp(low, shoulder(z), v));
      }, stations.length - 1, 18, 0.024, 'bodyPanel');
      if (bus) strip(part, m.cream, (u, v) => {
        const [x, y, z] = skin(s, lerp(z0, z1, u), 0.884 + 0.084 * v);
        return [x + s * 0.014, y, z];
      }, 32, 2, 0.006, 'waistStripe');
    };
    wall(body, -end, rear, rearZ);
    wall(body, front, end, frontZ);
    wall(body, rear, sideEnd);
    wall(entry, sideEnd, sideFront);
    if (bus) wall(body, sideFront, front);
    const sidePane = (part, a, b, c, d, material = m.glass) => {
      const point = (u, v) => across(s, lerp(archZ(a, c, v), archZ(b, d, v), u), v);
      strip(part, material, point, 14, 18, material === m.glass ? 0.007 : 0.041, 'sideLight');
      if (material !== m.glass) return;
      const border = m.dark;
      for (const k of [0, 1]) {
        K.pipe(part, k ? border : m.dark, line(t => point(t, k)), k ? 0.032 : 0.019);
        K.pipe(part, border, line(t => point(k, t)), bus ? 0.037 : 0.032);
        // Quarter-round reveals in the corners, set into the painted pillars.
        for (const h of [0, 1]) {
          const rim = (t, v) => {
            const p = point(k + (1 - 2*k) * 0.13 * (1 - Math.cos(t)) * v,
              h + (1 - 2*h) * 0.19 * (1 - Math.sin(t)) * v);
            p[0] += s * 0.009;
            return p;
          };
          strip(part, border, (u, v) => rim(u * pi / 2, 0.15 + 0.85 * v), 8, 2, 0.011, 'cornerFillet');
        }
      }
      if (bus) strip(part, roof, (u, v) => point(u, 0.78 + v * 0.22), 18, 7, 0.061, 'roofBand');
    };
    if (bus) {
      sidePane(body, tail, -1.735, back, -1.735);
      sidePane(body, -1.735, sideEnd, -1.735, sideEnd);
      sidePane(entry, sideEnd, pillar, sideEnd, pillar);
      sidePane(body, pillar, wind, pillar, brow);
      K.rod(body, m.dark, [s * (w + 0.007), 0.816, -2.08], [s * (w + 0.007), 0.816, sideEnd], 0.016);
      // The route list travels with the sliding door, behind the forward cab.
      const list = K.group(entry, s*(w - .013), 1.713, .38);
      list.rotation.y = s*pi/2;
      rounded(K, list, m.dark, 0, 0, 0, .42, .718, .027);
      ['KADIKÖY', 'GÖZTEPE', 'ERENKÖY', 'SUADİYE', 'BOSTANCI'].forEach((stop, i) =>
        plaque(K, list, stop, 0, .254-i*.128, .015, .408, .123, 0,
          i === 0 ? '#863928' : '#20262C', i === 0 ? '#FFF8E0' : '#F0C167'));
      for (const [p, a, b] of [[body, rear, sideEnd], [entry, sideEnd, sideFront], [body, sideFront, front]]) {
        rounded(K, p, m.dark, s * (w-.003), .455, (a+b)/2, .044, .107, b-a-.01, .014);
      }
      K.pipe(body, roof, line(t => top(s, t)), 0.057);
      for (const z of [-2.29, -1.166]) {
        K.rod(body, m.dark, across(s, z - 0.54, 0.74), across(s, z + 0.54, 0.74), 0.014);
        K.pipe(body, m.dark, line(t => across(s, z, 0.74 + t * 0.26)), 0.013);
      }
    } else {
      const quarter = hatch ? -1.364 : -1.224;
      sidePane(body, tail, quarter, back, back + 0.157, m.paint);
      sidePane(body, quarter, pillar, back + 0.157, pillar - 0.058);
      sidePane(entry, pillar, wind, pillar - 0.058, brow);
      K.pipe(body, m.dark, line(t => across(s, archZ(pillar, pillar - 0.058, t), t)), 0.047);
      K.pipe(body, m.paint, line(t => across(s, archZ(tail, back, t), t)), 0.051);
      K.pipe(body, roof, line(t => top(s, t)), 0.036);
      for (const [part, a, b] of [[body, quarter, pillar], [entry, pillar, wind]]) {
        K.pipe(part, hatch ? m.dark : m.chrome, line(t => {
          const [x, y, z] = across(s, lerp(a, b, t), 0);
          return [x + 0.021 * s, y, z];
        }), 0.007);
      }
      K.pipe(body, m.dark, line(t => {
        const z = lerp(quarter, rearZ, t), y = lerp(sill(quarter), r + arch, t);
        return [skin(s, z, y)[0] + s * 0.012, y, z];
      }), 0.004);
    }
    for (const z of [sideEnd, sideFront]) {
      const line = Array.from({ length: 8 }, (_, j) => {
        const [x, y] = skin(s, z, lerp(bottom, sill(z), j / 7));
        return [x + s * 0.012, y, z];
      });
      K.pipe(entry, m.dark, line, 0.005);
    }
    for (const [p, z] of [[entry, bus ? sideFront - 0.136 : pillar + 0.185], [body, bus ? 0.897 : -0.89]]) {
      if (hatch && z < 0) continue;
      const x = skin(s, z, sill(z) - .126)[0];
      K.egg(p, m.dark, x + s*.011, sill(z)-.126, z, .018, .027, .099, 18);
      rounded(K, p, bus ? m.dark : hatch ? m.paint : m.chrome, x + s*.033, sill(z) - .12, z, .029, .028, .17);
    }
    rounded(K, body, m.dark, s * (w - 0.047), bottom, (rear + front) / 2, 0.096, 0.05, front - rear);
    const mirror = bus ? body : entry, mz = wind - (bus ? 0.481 : 0.175), my = belt + (bus ? 0.185 : 0.071);
    K.rod(mirror, m.dark, [s * (w - 0.06), belt, mz + 0.036], [s * (w + 0.096), my, mz], 0.027);
    const mx = s * (w + (bus ? 0.143 : 0.071));
    rounded(K, mirror, bus ? m.dark : m.paint, mx, my, mz, 0.17, bus ? 0.313 : 0.104, 0.124, 0.049);
    rounded(K, mirror, m.alloy, mx, my, mz - 0.059, 0.145, bus ? 0.278 : 0.08, 0.013);
    rounded(K, mirror, m.white, mx, my - 0.016, mz + 0.06, 0.112, 0.012, 0.009);
    if (taxi) {
      const transfer = plaque(K, entry, '34 TKS 28', 0, 0, 0, .769, .154, s*pi/2, null, '#19283a', 'plate');
      // Conform both faces to the curved lower skin, with painted edges.
      const geom = new T.BoxGeometry(.769, .154, .001, 20, 8, 1);
      const p = geom.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const z = .368 - s*p.getX(i), y = .425+p.getY(i);
        p.setXYZ(i, -s*z, y, Math.abs(skin(s,z,y)[0]) + .0138+p.getZ(i));
      }
      geom.computeVertexNormals();
      transfer.geometry = geom;
      transfer.castShadow = false;
      transfer.userData.nxNoShadow = true;
    }
    if (bus) plaque(K, body, 'M 0218', s*(w+.014), 1.066, 1.338, .69, .17, s*pi/2, null, '#183857', 'plate');
    if (hatch) {
      for (const [part,a,b] of [[entry,pillar,front],[body,rear,pillar]]) {
        K.pipe(part, m.alloy, line(t => {
          const z = lerp(a+.014,b-.014,t), h = .246 + .083*((front-z)/(front-rear))**2;
          return [skin(s,z,h)[0]+s*.014,h,z];
        }), .009);
      }
    }
  }

  for (const sign of sides) {
    const z0 = sign > 0 ? wind : tail, z1 = sign > 0 ? brow : back;
    const pane = (u, v) => {
      const x = u * 2 - 1;
      const z = archZ(z0, z1, v);
      const [side, edgeY] = across(1, z, v);
      const roofPoint = top(x, sign > 0 ? 1 : 0);
      return [x * side, edgeY + lerp(0.041 * (1 - x*x), roofPoint[1] - crown(z1), v),
        z + sign * (1 - x*x) * (0.092 + 0.044 * Math.sin(pi * v))];
    };
    strip(body, m.glass, pane, 28, 20, 0.008, 'windscreen');
    for (const k of [0, 1]) {
      K.pipe(body, m.paint, line(t => pane(k, t)), bus ? 0.069 : 0.047, 12);
      K.pipe(body, k ? roof : m.dark, line(t => pane(t, k)), k ? 0.03 : 0.018);
    }
    if (bus) strip(body, roof, (u, v) => pane(u, 0.904 + v * 0.096), 20, 4, 0.044, 'brow');
    if (sign > 0) for (const u of [0.27, 0.71]) {
      K.rod(body, m.dark, pane(u - 0.112, 0), pane(u, 0.085), 0.008);
      K.rod(body, m.dark, pane(u - 0.144, 0.071), pane(u + 0.152, 0.101), 0.011);
    }
    const deck = (u, v) => {
      const x = 2 * u - 1, z = lerp(z0, sign * end, v);
      const edge = skin(1, z, shoulder(z))[0];
      const px = x * edge;
      const bow = (1 - x*x) * (0.041 * (1 - v) + 0.042 * Math.sin(pi*v)) +
        0.029 * Math.sin(pi*v) * Math.exp(-((Math.abs(x)-0.78) ** 2) * 68);
      return [px, shoulder(z) + bow, retreat(z, px) + sign * (1 - v) * 0.092 * (1 - x*x)];
    };
    strip(body, m.paint, deck, 36, 26, 0.022, sign > 0 ? 'bonnet' : 'boot');
    const tip = sign * end;
    strip(body, m.paint, (u, v) => {
      const [x, y] = skin(1, tip, lerp(bottom, shoulder(tip), v));
      const px = x * (2 * u - 1);
      return [px, y, retreat(tip, px) - sign * (0.056 * (1 - v) ** 4 + 0.026 * v ** 6)];
    }, 32, 18, 0.026, 'valance');
    // Roll the leading edge under the bonnet into the painted nose.
    strip(body, m.paint, (u, v) => {
      const [x, y, z] = deck(u, 1);
      return [x, y - 0.046 * (1 - Math.cos(v*pi/2)), z + sign * (0.014 * Math.sin(v*pi) - 0.017 * v)];
    }, 32, 8, 0.016, 'rolledEdge');
    fascia(K, body, m, sign, end, bottom, shoulder(tip), width(tip), variant);
  }

  if (taxi) {
    rounded(K, body, m.dark, 0, height - 0.006, -0.23, 0.458, 0.038, 0.187);
    rounded(K, body, m.paint, 0, height + 0.065, -0.23, 0.43, 0.133, 0.155, 0.042);
    for (const s of sides) plaque(K, body, 'TAKSİ', 0, height + 0.063, -0.23 + s * 0.079,
      0.349, 0.101, s > 0 ? 0 : pi, '#ffcf39', '#131d22', 'grotesque');
  }
  if (bus) {
    const z = archZ(wind, brow, 0.795);
    const route = K.group(body, 0, lerp(belt, height, 0.772), z + 0.147);
    route.rotation.x = Math.atan2(wind - brow, height - belt);
    rounded(K, route, m.dark, 0, 0, 0, 1.43, 0.226, 0.065);
    plaque(K, route, 'KADIKÖY - BOSTANCI', 0, 0, 0.034, 1.36, 0.193, 0, '#20232c', '#ffeac2');
    rounded(K, body, m.cream, 0, height - 0.022, -0.665, 1.231, 0.13, 1.117, 0.063);
    for (let i = 0; i < 9; i++) K.box(body, m.dark, 0, height + 0.044, -0.961 + i * 0.079, 0.841, 0.005, 0.03);

  }
  if (hatch) {
    rounded(K, body, m.dark, 0, crown(back) + 0.035, back - 0.049, roofW * 2.04, 0.064, 0.163);
    rounded(K, body, m.brake, 0, crown(back) + 0.035, back - 0.133, 0.42, 0.024, 0.012);
  }
  return { door, steering, setDoor };
}

function fascia(K, body, m, sign, end, bottom, high, width, variant) {
  const bus = variant === 'dolmus', hatch = variant === 'city_hatch';
  const face = K.group(body, 0, 0, sign * end);
  face.rotation.y = sign < 0 ? pi : 0;
  const brow = high - (bus ? 0.187 : 0.132);
  const bumper = bottom + (bus ? 0.139 : 0.081);
  const setback = x => -(bus ? 0.088 : 0.145) * (x / width) ** 2;
  // Wrap the inserts around the nose instead of placing them on a flat board.
  function band(material, y, w, h, bulge, thickness, taper = 0) {
    return shell(K, face, material, (u, v) => {
      const x = (2 * u - 1) * w * (1 - taper * (1 - v));
      return [x, y + h * (v - 0.5) + 0.018 * (x / width) ** 2,
        setback(x) + bulge - 0.014 * (v * 2 - 1) ** 2];
    }, { nu: 32, nv: 8, thickness });
  }
  band(m.paint, bumper, width * 0.975, bus ? 0.21 : 0.154, 0.011, 0.068, 0.05);
  band(m.dark, bumper - 0.035, width * 0.944, 0.062, 0.029, 0.026);
  if (sign > 0) {
    const gw = bus ? 0.456 : hatch ? 0.363 : 0.412;
    const grilleH = bus ? 0.291 : hatch ? 0.139 : 0.169;
    band(m.well, brow - 0.023, gw, grilleH, 0.019, 0.023, 0.21);
    const count = bus ? 5 : hatch ? 1 : 3;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      if (variant === 'istanbul_taxi') {
        for (let k = -4; k <= 4; k++) {
          const x = k * .076 + (i%2 ? .018 : -.018);
          rounded(K, face, m.alloy, x, brow - .023 + grilleH*(t-.5), setback(x)+.037, .041, .011, .01);
        }
      } else band(i === count - 1 ? m.chrome : m.alloy, brow - 0.023 + grilleH * (t - 0.5),
        gw * lerp(.783,.985,t), bus ? .023 : .013, .036, .014);
    }
    band(m.well, bumper + 0.106, width * 0.69, 0.141, 0.022, 0.026, -0.108);
    for (const s of sides) {
      const fog = K.group(face, s * (width - 0.126), bumper + 0.124, setback(width - 0.126) + 0.016);
      fog.rotation.y = s * (bus ? 0.165 : 0.31);
      K.egg(fog, m.dark, 0, 0, 0, 0.096, 0.05, 0.023, 24);
      K.egg(fog, m.white, 0, 0, 0.019, 0.057, 0.013, 0.009, 22);
      const a = gw - .005, b = width + (bus ? .011 : .041);
      const lamp = K.group(face, 0, 0, 0);
      // Swept teardrop housing, continuing around the corner into the wing.
      const p = (t, y, dz = 0) => {
        const x = lerp(a, b, t);
        return [s*x, brow + y + (bus ? 0.103 : hatch ? 0.111 : 0.095) * t*t,
          setback(x) - (bus ? .024 : .046) * t**6 + dz];
      };
      const lens = (mat, h, d) => shell(K, lamp, mat, (u, v) =>
        p(0.006 + 0.988*u, (2*v-1) * h * (0.09 + 0.91 * Math.sin(pi * u)**0.47),
          d + 0.012*Math.sin(pi*v)), { nu: 28, nv: 8, thickness: 0.014 });
      lens(m.dark, bus ? .149 : hatch ? .059 : .078, .015);
      lens(m.alloy, bus ? .116 : hatch ? .042 : .059, .027);
      for (const u of [0.272, 0.591]) {
        const center = p(u, 0, 0.047);
        const reflector = K.group(lamp, ...center);
        reflector.rotation.y = s * (bus ? 0.172 : 0.34);
        K.egg(reflector, m.white, 0, 0, 0, bus ? .064 : .038, hatch ? .016 : .032, .013, 20);
        if (!hatch) K.ring(reflector, m.chrome, 0, 0, 0, .037, .004, 24, 6).rotation.x = 0;
      }
      const strip = [.04,.27,.5,.7,.865].map(t => p(t, (bus ? .099 : .045)*Math.sin(pi*t)**.5, .044));
      if (hatch) strip.push(p(.93,-.025,.044), p(.86,-.116,.044), p(.63,-.138,.044));
      K.pipe(lamp, m.white, strip, .009);
      K.pipe(lamp, m.amber, [0.78,0.84,0.89].map(t => p(t, 0, 0.044)), 0.016);
    }
  } else {
    band(m.chrome, brow - 0.006, width * 0.6, 0.023, 0.016, 0.013);
    for (const s of sides) {
      const x = s * (width - (bus ? 0.109 : 0.187));
      const lampBody = K.group(face, x, brow, setback(x) + 0.015);
      lampBody.rotation.y = s * (bus ? 0.164 : 0.31);
      rounded(K, lampBody, m.red, 0, 0, 0, bus ? 0.147 : 0.364, bus ? 0.343 : 0.146, 0.052, 0.024);
      for (const d of [-1, 1]) {
        const lamp = rounded(K, lampBody, d < 0 ? m.white : m.brake, 0, d * (bus ? 0.07 : 0.029), 0.025,
          bus ? 0.089 : 0.272, bus ? 0.087 : 0.029, 0.012);
        lamp.name = d < 0 ? 'reverseLamp' : 'brakeLamp';
      }
    }
  }
  const plate = bus ? '34 M 0218' : hatch ? '34 K 1874' : '34 TKS 28';
  const y = sign > 0 ? bumper + 0.123 : (brow + bumper) / 2;
  rounded(K, face, m.dark, 0, y, 0.025, 0.546, 0.131, 0.032, 0.012);
  plaque(K, face, plate, 0.014, y, 0.043, 0.487, 0.106, 0, '#efefe8', '#1b202a', 'plate');
  K.box(face, K.mat('#204b93'), -0.244, y, 0.043, 0.031, 0.106, 0.004);
}
