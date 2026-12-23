/**
 * NEngine Sheet Atlas
 *
 * One texture and three materials for a whole street of painted things.
 */

import * as T from '../../core/three.js';
import { Sheet, rgb, hex } from './raster.js';

const GUTTER = 6;

/**
 * Collects painted faces and flat colours of any number of objects into one texture.
 *
 *   const atlas = createSheetAtlas(K);
 *   createSign(K, wall, { variant: 'tin_board', text: 'Bakery', atlas });
 *   atlas.finish(wall);
 *
 * Everything drawn through one atlas shares three materials: matte, metal and decal. `finish(...roots)`
 * paints the texture, sets the UVs and merges the static pieces under each root; call it once, last.
 */
export function createSheetAtlas(K, { width = 2048 } = {}) {
  const atlas = { owner: null }, regions = [], swatches = new Map(), bound = [];
  const map = new T.DataTexture(new Uint8Array(4), 1, 1, T.RGBAFormat);
  Object.assign(map, { colorSpace: T.SRGBColorSpace, magFilter: T.LinearFilter, minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8 });
  const opt = { map, unique: true };
  const mats = {
    matte: K.mat('#FFFFFF', 0.82, 0.02, { ...opt, name: 'sheet.matte' }),
    metal: K.mat('#FFFFFF', 0.46, 0.42, { ...opt, name: 'sheet.metal' }),
    decal: K.mat('#FFFFFF', 0.88, 0.0, { ...opt, name: 'sheet.decal', transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
  };

  /** Registers a painted face of w x h metres. paint(sheet) runs in finish(). */
  function face(w, h, paint, { ppm = 300 } = {}) {
    const r = { w, h, ppm, paint, owner: atlas.owner };
    regions.push(r);
    return r;
  }
  function swatch(colour) {
    const c = typeof colour === 'string' ? colour.toLowerCase() : hex(colour);
    if (!swatches.has(c)) swatches.set(c, face(0.04, 0.04, (s) => s.each(() => rgb(c)), { ppm: 150 }));
    return swatches.get(c);
  }
  const region = (x) => (typeof x === 'string' || Array.isArray(x) ? swatch(x) : x);

  /** Mesh with a region per draw range. ranges: [[firstVertex, count, region, flat]]; flat pins the UV to the region centre. */
  function piece(parent, geo, ranges, mat = 'matte', x = 0, y = 0, z = 0, solid = true) {
    const mesh = K.mesh(parent, geo, mats[mat], x, y, z);
    if (solid) K.solid(mesh); else mesh.userData.nxOpen = 'sheet';
    bound.push({ geo, ranges, mesh });
    return mesh;
  }

  /** Box; faces: { px, nx, py, ny, pz, nz } override the flat colour with a region. */
  function box(parent, colour, x, y, z, w, h, d, { faces = {}, metal = false } = {}) {
    const geo = new T.BoxGeometry(w, h, d), order = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
    return piece(parent, geo, order.map((k, i) => [i * 4, 4, faces[k] ?? region(colour), !faces[k]]), metal ? 'metal' : 'matte', x, y, z);
  }
  function flat(parent, geo, colour, { metal = false, x = 0, y = 0, z = 0 } = {}) {
    return piece(parent, geo, [[0, geo.attributes.position.count, region(colour), true]], metal ? 'metal' : 'matte', x, y, z);
  }
  const cyl = (parent, colour, x, y, z, r, l, { segs = 12, top = r, metal = false } = {}) =>
    flat(parent, new T.CylinderGeometry(top, r, l, segs), colour, { metal, x, y, z });
  function rod(parent, colour, a, b, r = 0.01, { segs = 8, metal = true } = {}) {
    const A = new T.Vector3(...a), B = new T.Vector3(...b), d = B.clone().sub(A), l = d.length();
    const m = flat(parent, new T.CylinderGeometry(r, r, l, segs), colour, { metal });
    m.position.copy(A).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize());
    return m;
  }
  /** Bent tube with closed ends. */
  function tube(parent, colour, points, r = 0.012, { segs = 8, steps = points.length * 5, metal = true } = {}) {
    const probe = new T.Group();
    const m = K.pipe(probe, mats.metal, points.map((p) => (Array.isArray(p) ? p : [p.x, p.y, p.z])), r, segs, false, steps);
    return flat(parent, m.geometry, colour, { metal });
  }
  function lathe(parent, colour, profile, x, y, z, { segs = 16, metal = true } = {}) {
    const m = K.lathe(new T.Group(), mats.metal, profile, 0, 0, 0, segs);
    return flat(parent, m.geometry, colour, { metal, x, y, z });
  }
  /** Flat letters or marks cut from sheet and stood off: contours in metres, v down. */
  function cutOut(parent, colour, contours, depth, { metal = false, x = 0, y = 0, z = 0 } = {}) {
    const outer = [], inner = [];
    const signed = (c) => c.reduce((s, [a, b], i) => { const [u, v] = c[(i + 1) % c.length]; return s + a * v - u * b; }, 0);
    const inside = ([px, py], c) => { let r = false; for (let i = 0, j = c.length - 1; i < c.length; j = i++) { const [xi, yi] = c[i], [xj, yj] = c[j]; if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) r = !r; } return r; };
    const main = Math.sign(signed([...contours].sort((a, b) => Math.abs(signed(b)) - Math.abs(signed(a)))[0]));
    for (const c of contours) (Math.sign(signed(c)) === main ? outer : inner).push(c);
    const vec = (c) => c.map(([u, v]) => new T.Vector2(u, -v));
    const shapes = outer.map((c) => { const s = new T.Shape(vec(c)); s.holes = inner.filter((k) => inside(k[0], c)).map((k) => new T.Path(vec(k))); return s; });
    const geo = new T.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 1 });
    K.ensureOutward(geo);
    return flat(parent, geo, colour, { metal, x, y, z });
  }
  /** Painted sheet with soft or broken edges, `lift` metres off the surface; faces +Z. Never writes depth. */
  function decal(parent, w, h, paint, { x = 0, y = 0, z = 0, lift = 0.003, ppm = 220 } = {}) {
    const r = typeof paint === 'function' ? face(w, h, paint, { ppm }) : paint;
    return piece(parent, new T.PlaneGeometry(w, h), [[0, 4, r, false]], 'decal', x, y, z + lift, false);
  }
  /** Frame for work on the ground: local x and y lie on the surface, z is its normal. pitchX/pitchZ follow a slope (radians, rise per +x / +z). */
  function ground(parent, x, y, z, { yaw = 0, pitchX = 0, pitchZ = 0, name: n = 'ground' } = {}) {
    const g = K.anchor(parent, n, x, y, z);
    const m = new T.Matrix4().makeBasis(
      new T.Vector3(Math.cos(pitchX), Math.sin(pitchX), 0),
      new T.Vector3(0, -Math.sin(pitchZ), -Math.cos(pitchZ)),
      new T.Vector3(-Math.sin(pitchX), Math.cos(pitchX) * Math.cos(pitchZ), -Math.sin(pitchZ)).normalize(),
    );
    g.quaternion.setFromRotationMatrix(m).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), yaw));
    return g;
  }
  const anchor = (parent, n, x, y, z, yaw = 0) => { const g = K.anchor(parent, n, x, y, z); g.rotation.y = yaw; return g; };

  function pack() {
    const list = regions.map((r) => ({ r, s: new Sheet(r.w, r.h, r.ppm) })).sort((a, b) => b.s.H - a.s.H || b.s.W - a.s.W);
    const shelves = [];
    let top = 0;
    for (const e of list) {
      const W = e.s.W + 2 * GUTTER, H = e.s.H + 2 * GUTTER;
      if (W > width) throw new RangeError(`createSheetAtlas: a face ${e.r.w.toFixed(2)} m wide does not fit ${width} px at ${e.r.ppm} px/m`);
      let shelf = shelves.find((k) => k.x + W <= width && k.h >= H);
      if (!shelf) { shelves.push((shelf = { x: 0, y: top, h: H })); top += H; }
      Object.assign(e.r, { px: shelf.x + GUTTER, py: shelf.y + GUTTER, W: e.s.W, H: e.s.H });
      shelf.x += W;
    }
    const height = 2 ** Math.ceil(Math.log2(Math.max(64, top)));
    if (height > 4096) throw new RangeError(`createSheetAtlas: faces need ${top} px of height; lower ppm or use a second atlas`);
    return { list, height };
  }

  /** Tells the owner of a face where its lettering stands: the corners of its box on the drawn surface, in the frame of the object. */
  function lettering(geo, first, count, mesh, r) {
    const uv = geo.attributes.uv, p = geo.attributes.position, at = (i) => new T.Vector3().fromBufferAttribute(p, i), end = first + count;
    r.owner.root.updateWorldMatrix(true, true);
    const local = r.owner.root.matrixWorld.clone().invert().multiply(mesh.matrixWorld), n = new T.Vector3(), way = new T.Vector3();
    const seen = new Set();
    for (let i = first; i < end; i++) { // one box for each side that carries the face, as on a board painted on both sides
      n.fromBufferAttribute(geo.attributes.normal, i);
      const key = ['x', 'y', 'z'].map((a) => Math.round(n[a])).join();
      if (seen.has(key)) continue;
      seen.add(key);
      const own = []; for (let k = first; k < end; k++) if (way.fromBufferAttribute(geo.attributes.normal, k).dot(n) > 0.7) own.push(k);
      let a = own[0], b = a, c = a, wide = 0, off = 0;
      for (const k of own) { const d = Math.hypot(uv.getX(k) - uv.getX(a), uv.getY(k) - uv.getY(a)); if (d > wide) { wide = d; b = k; } }
      const cross = (k) => (uv.getX(b) - uv.getX(a)) * (uv.getY(k) - uv.getY(a)) - (uv.getY(b) - uv.getY(a)) * (uv.getX(k) - uv.getX(a));
      for (const k of own) if (Math.abs(cross(k)) > off) { off = Math.abs(cross(k)); c = k; }
      if (off < 1e-6) continue;
      const A = at(a), B = at(b).sub(A), C = at(c).sub(A), det = cross(c);
      const point = (u, v) => { const x = u - uv.getX(a), y = v - uv.getY(a), s = (x * (uv.getY(c) - uv.getY(a)) - y * (uv.getX(c) - uv.getX(a))) / det, t = ((uv.getX(b) - uv.getX(a)) * y - (uv.getY(b) - uv.getY(a)) * x) / det; return A.clone().addScaledVector(B, s).addScaledVector(C, t).applyMatrix4(local).toArray(); };
      const [u0, v0, u1, v1] = r.letters;
      r.owner.field([point(u0 / r.w, 1 - v0 / r.h), point(u1 / r.w, 1 - v0 / r.h), point(u0 / r.w, 1 - v1 / r.h)]);
    }
  }

  /** Paints and uploads the texture, sets UVs, merges static pieces under each root. */
  function finish(...targets) {
    const { list, height } = pack(), data = new Uint8Array(width * height * 4);
    for (const { r, s } of list) {
      r.paint(s);
      if (r.owner) { const c = s.contrast(); if (c !== null) r.owner.note(c, s.margin()); r.letters = s.lettered(); }
      for (let y = -GUTTER; y < r.H + GUTTER; y++) for (let x = -GUTTER; x < r.W + GUTTER; x++) { // edge colour runs into the gutter so mipmaps stay clean
        const i = (Math.min(r.H - 1, Math.max(0, y)) * r.W + Math.min(r.W - 1, Math.max(0, x))) * 4, j = ((height - 1 - (r.py + y)) * width + r.px + x) * 4;
        data[j] = s.data[i]; data[j + 1] = s.data[i + 1]; data[j + 2] = s.data[i + 2]; data[j + 3] = s.data[i + 3];
      }
    }
    for (const { geo, ranges, mesh } of bound) for (const [first, count, r, isFlat] of ranges) if (!isFlat && r.owner?.root && r.letters) lettering(geo, first, count, mesh, r);
    map.image = { data, width, height };
    map.needsUpdate = true;
    for (const { geo, ranges } of bound) {
      const uv = geo.attributes.uv;
      for (const [first, count, r, isFlat] of ranges) for (let i = first; i < first + count; i++) {
        const u = isFlat ? 0.5 : uv.getX(i), v = isFlat ? 0.5 : uv.getY(i);
        uv.setXY(i, (r.px + u * r.W) / width, 1 - (r.py + (1 - v) * r.H) / height);
      }
    }
    const flags = (o) => {
      const paint = o.material === mats.decal;
      o.castShadow = !paint; o.receiveShadow = true;
      o.userData.nxShadowSet = true; o.userData.nxNoShadow = true; // keeps later blanket shadow passes from unlighting the decals
      if (paint) o.userData.nxNoOcclude = true;
    };
    for (const { mesh } of bound) flags(mesh);
    for (const root of targets) K.bakeStaticGroup(root);
    let triangles = 0, draws = 0;
    for (const root of targets) root.traverse((o) => {
      if (!o.isMesh) return;
      flags(o);
      draws++; triangles += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
    });
    return { triangles, draws, texture: [width, height], faces: regions.length };
  }

  return Object.assign(atlas, { K, T, mats, bound, face, swatch, region, piece, box, flat, cyl, rod, tube, lathe, cutOut, decal, ground, anchor, finish });
}
