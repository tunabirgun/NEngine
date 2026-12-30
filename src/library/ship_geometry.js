/** Shipyard primitives. Rings run from the starboard quarter towards the bow. */
import * as T from '../core/three.js';

export const sides = [-1, 1];
export const paint = {
  white: 0xf4f3eb, shade: 0xb7c6c9, trim: 0x82999f, navy: 0x142c40, black: 0x182127,
  steel: 0x59666b, brass: 0xbf904c, teak: 0xc39463, glass: 0x21495d, sky: 0x5890a1,
  red: 0xb64130, orange: 0xfa6922, gold: 0xf7b642, sea: 0x248d94,
};

// Rounded rectangular plan with independently swept front and back corners.
export function plan(w, aft, fore, r, reach = r, x = 0) {
  const points = [];
  for (const s of [1, -1]) {
    for (const end of [-s, s]) {
      const z = end > 0 ? fore : aft;
      const run = end > 0 ? reach : r;
      for (let i = 0; i <= 6; i++) {
        const a = (s === end ? i : 6 - i) * Math.PI / 12;
        points.push([x + s * (w - r + r * Math.cos(a)), z + end * run * (Math.sin(a) - 1)]);
      }
    }
  }
  return points;
}

const up = new T.Vector3(0, 1, 0);
const glazing = new Set([paint.glass, paint.sky, 0x34677a, 0x42bcc4]);

// One instance buffer per primitive and finish. Lofted parts have unique outlines
// and share a vertex-coloured draw instead. Each moving pivot owns its own batch.
export function shipyard(K, root) {
  const batches = new Map(), parts = [[], []];
  const primitives = {
    panel: () => new T.BoxGeometry(),
    post: () => new T.CylinderGeometry(1, 1, 1, 12),
    pipe: () => new T.CylinderGeometry(1, 1, 1, 7),
    dome: () => new T.SphereGeometry(1, 20, 14),
    ring: () => new T.TorusGeometry(1, 0.24, 8, 24),
  };
  function instance(type, color, x, y, z, w, h, d, rotation) {
    const glass = glazing.has(color);
    const key = glass ? type + 'Glass' : type;
    if (!batches.has(key)) batches.set(key, { type, glass, entries: [] });
    const q = rotation?.isQuaternion ? rotation : new T.Quaternion().setFromEuler(new T.Euler(...(rotation || [])));
    const matrix = new T.Matrix4().compose(new T.Vector3(x, y, z), q, new T.Vector3(w, h, d));
    batches.get(key).entries.push([matrix, color]);
  }
  const box = (...args) => instance('panel', ...args);
  const post = (c, x, y, z, r, h, rotation) => instance('post', c, x, y, z, r, h, r, rotation);
  const ball = (...args) => instance('dome', ...args);
  const ring = (c, x, y, z, r, rotation) => instance('ring', c, x, y, z, r, r, r, rotation);
  function pipe(c, a, b, radius) {
    const v = new T.Vector3().fromArray(b).sub(new T.Vector3().fromArray(a));
    const length = v.length();
    instance('pipe', c, ...a.map((t, i) => (t + b[i]) / 2), radius, length, radius,
      new T.Quaternion().setFromUnitVectors(up, v.normalize()));
  }

  // Independent cap vertices give a sharp deck edge without faceting the sides.
  function loft(c, layers, deck = c) {
    const n = layers[0][1].length, pos = [], rgb = [], uv = [], idx = [];
    const tint = new T.Color(c), top = new T.Color(deck);
    function vertex(x, y, z, color) {
      pos.push(x, y, z);
      rgb.push(color.r, color.g, color.b);
      uv.push(x, z);
    }
    for (const [y, outline] of layers) {
      const start = pos.length / 3;
      for (const [x, z] of outline) vertex(x, y, z, tint);
      if (start) for (let i = 0; i < n; i++) {
        const a = start + i, b = start + (i + 1) % n;
        idx.push(a - n, a, b, a - n, b, b - n);
      }
    }
    for (const end of [0, 1]) {
      const [y, outline] = end ? layers.at(-1) : layers[0];
      const start = pos.length / 3, color = end ? top : tint;
      let cx = 0, cz = 0;
      for (const [x, z] of outline) {
        cx += x; cz += z;
        vertex(x, y, z, color);
      }
      vertex(cx / n, y, cz / n, color);
      for (let i = 0; i < n; i++) {
        const a = start + i, b = start + (i + 1) % n;
        if (end) idx.push(start + n, b, a);
        else idx.push(start + n, a, b);
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    parts[Number(glazing.has(c))].push(g);
  }
  function slab(c, y, h, outline, deck) {
    loft(c, [[y, outline], [y + h, outline]], deck);
  }

  // Spaced uprights and continuous handrails, including the rounded returns.
  function rails(outline, y, height = 1.05, closed = true, cap = paint.white) {
    for (let i = 0; i < outline.length - (closed ? 0 : 1); i++) {
      const [x, z] = outline[i], [u, v] = outline[(i + 1) % outline.length];
      const count = Math.ceil(Math.hypot(u - x, v - z) / 2.25);
      for (let j = 0; j < count; j++) {
        box(paint.white, x + (u - x) * j / count, y + height / 2, z + (v - z) * j / count, .052, height, .052);
      }
      for (const h of [height * .51, height]) {
        pipe(h === height ? cap : paint.shade, [x, y + h, z], [u, y + h, v], h === height ? .047 : .027);
      }
    }
    if (!closed) {
      const [x, z] = outline.at(-1);
      box(paint.white, x, y + height / 2, z, .052, height, .052);
    }
  }
  function finish() {
    function material(glass, vertexColors) {
      return K.mat('#ffffff', glass ? .19 : .5, glass ? .36 : .1,
        { name: glass ? 'shipGlazing' : 'shipEnamel', vertexColors });
    }
    function attach(o, name) {
      o.name = root.name + '.' + name;
      o.castShadow = o.receiveShadow = true;
      o.userData.nxNoBake = true;
      root.add(o);
    }
    for (const [i, geometries] of parts.entries()) {
      if (!geometries.length) continue;
      const g = geometries.length === 1 ? geometries[0] : T.mergeGeometries(geometries, false);
      // Retain the plating seams as separate closed shells for auditManifolds.
      let start = 0;
      g.userData.nxShells = geometries.map(({ index: { count } }) => {
        const shell = { start, count, solid: true, open: null };
        start += count;
        return shell;
      });
      attach(new T.Mesh(g, material(i, true)), i ? 'windows' : 'plating');
    }
    for (const [key, { type, glass, entries }] of batches) {
      const mesh = new T.InstancedMesh(primitives[type](), material(glass, false), entries.length);
      const tint = new T.Color();
      entries.forEach(([matrix, color], i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, tint.set(color));
      });
      attach(mesh, key);
    }
  }
  return { box, post, pipe, ball, ring, loft, slab, rails, finish };
}
