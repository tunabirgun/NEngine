/**
 * NEngine Appearance Audit (Pure CPU)
 *
 * Nobody may appear, disappear, change or jump while the camera can see them. People and things come from outside
 * the picture or from behind something, and leave the same way; whatever is exchanged is exchanged out of sight.
 *
 * Every frame of a scene is posed and read, the join of a loop included. Only where an object is switched, moved
 * at one stroke or dressed anew are rays sent from the camera, so a minute of film takes seconds.
 *
 * The audit sees meshes, not pictures. A gap thinner than the spacing of its points stays unnoticed, and so does
 * what shows a hidden object by other means: its shadow on open ground, or a mirror.
 */

import * as T from '../core/three.js';
import { createProjector } from '../core/camera.js';
import { hash01 } from '../core/math.js';

export const APPEARANCE_LIMITS = Object.freeze({
  seenShare: { value: 0.02, from: 'E: share of the points of an object that may be in sight while it changes; one or two pixels of an elbow at the edge of a wall' },
  jumpShare: { value: 0.012, from: 'E: way within one frame as a share of the picture height, beyond the way in the frames beside it; a brisk walk in a wide shot makes 0.0015' },
  opacityStep: { value: 0.004, from: 'E: change of opacity within one frame; people and things do not fade' },
  scaleStep: { value: 0.004, from: 'E: change of size within one frame, as a share' },
  covers: { value: 0.5, from: 'E: a thing less opaque than this hides nothing' },
});
const limit = (name) => APPEARANCE_LIMITS[name].value;

const materialsOf = (mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);
const opacityOf = (m) => (m.visible === false ? 0 : m.transparent ? m.opacity ?? 1 : 1);
/** Whether an object and all it hangs on are switched on, up to but without `top`. */
const shownUpTo = (o, top) => {
  for (let p = o; p && p !== top; p = p.parent) if (!p.visible) return false;
  return true;
};

/** Reads one object: whether it is there, how it looks and where a fixed set of its points is. */
function createReader(object, points, root) {
  const a = new T.Vector3();
  const b = new T.Vector3();
  const c = new T.Vector3();
  const s = new T.Vector3();
  let picks = null;
  /** Points spread evenly over the surfaces of the meshes, always the same ones for the same meshes. */
  function choose(meshes) {
    const list = [];
    let total = 0;
    for (const m of meshes) {
      const { index, attributes: { position } } = m.geometry;
      const n = index ? index.count : position.count;
      for (let i = 0; i + 2 < n; i += 3) {
        const t = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
        a.fromBufferAttribute(position, t[0]).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(position, t[1]).applyMatrix4(m.matrixWorld).sub(a);
        c.fromBufferAttribute(position, t[2]).applyMatrix4(m.matrixWorld).sub(a);
        const area = 0.5 * b.cross(c).length();
        if (!(area > 0)) continue;
        total += area;
        list.push([m, t, total]);
      }
    }
    const out = [];
    let k = 0;
    for (let n = 0; n < points && list.length; n++) {
      const goal = ((n + hash01(n, 1)) / points) * total;
      while (k < list.length - 1 && list[k][2] < goal) k++;
      const u = Math.sqrt(hash01(n, 2));
      const w = hash01(n, 3);
      out.push([list[k][0], list[k][1], [1 - u, u * (1 - w), u * w]]);
    }
    return out;
  }
  return () => {
    const meshes = [];
    object.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position?.count) meshes.push(o); });
    let opacity = 0;
    const look = [];
    for (const m of meshes) {
      const there = shownUpTo(m, root);
      const mats = materialsOf(m);
      const o = there ? Math.max(...mats.map(opacityOf)) : 0;
      opacity = Math.max(opacity, o);
      look.push(`${m.geometry.uuid}:${there ? 1 : 0}:${mats.map((q) => `${q.uuid}/${q.color ? q.color.getHexString() : ''}/${q.map?.uuid ?? ''}`).join('+')}`);
    }
    object.getWorldScale(s);
    const scale = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
    const there = shownUpTo(object, root) && opacity > limit('opacityStep') && scale > 1e-4 && meshes.length > 0;
    const key = meshes.map((m) => m.uuid).join();
    if (there && picks?.key !== key) picks = { key, list: choose(meshes) };
    const place = new Float32Array(there ? 3 * picks.list.length : 0);
    if (there) picks.list.forEach(([m, t, w], k) => {
      const { position } = m.geometry.attributes;
      a.fromBufferAttribute(position, t[0]).multiplyScalar(w[0]);
      a.addScaledVector(b.fromBufferAttribute(position, t[1]), w[1]).addScaledVector(b.fromBufferAttribute(position, t[2]), w[2]);
      a.applyMatrix4(m.matrixWorld).toArray(place, 3 * k);
    });
    return { there, opacity, scale, look: look.join('|'), place };
  };
}

/** Pixels of the points of a state, and the share of them inside the picture. */
function pictureOf(state, project, width, height) {
  const n = state.place.length / 3;
  const at = new Float32Array(2 * n);
  const p = [0, 0, 0];
  const pixel = [0, 0, 0];
  let inside = 0;
  for (let k = 0; k < n; k++) {
    p[0] = state.place[3 * k]; p[1] = state.place[3 * k + 1]; p[2] = state.place[3 * k + 2];
    project(p, pixel);
    const here = pixel[0] >= 0 && pixel[0] <= width && pixel[1] >= 0 && pixel[1] <= height && pixel[2] > -1 && pixel[2] < 1;
    at[2 * k] = pixel[0];
    at[2 * k + 1] = pixel[1];
    if (here) inside++;
    else if (pixel[2] <= -1 || pixel[2] >= 1) at[2 * k] = NaN;
  }
  return { at, inside: n ? inside / n : 0 };
}

/** Measures how much of an object the camera sees at a frame, by rays from its points to the camera. */
function createSight({ root, camera, evalFrame, width, height, watch, points = 90, ignore = [] }) {
  const readers = Object.fromEntries(Object.entries(watch).map(([k, o]) => [k, createReader(o, points, root)]));
  const ray = new T.Raycaster();
  const from = new T.Vector3();
  const back = new T.Vector3();
  const counted = { rays: 0 };
  const pose = (f) => {
    evalFrame(f);
    root.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
  };
  function share(name, frame) {
    pose(frame);
    const state = readers[name]();
    if (!state.there) return 0;
    const { at } = pictureOf(state, createProjector(camera, width, height), width, height);
    const own = watch[name];
    const walls = [];
    // The root may be switched off as a whole while nothing is drawn.
    for (const child of root.children) child.traverseVisible((o) => {
      if (!o.isMesh || !materialsOf(o).some((m) => opacityOf(m) >= limit('covers'))) return;
      for (let q = o; q; q = q.parent) if (q === own || ignore.includes(q.name)) return;
      // Cloth and hands move their own vertices, so their bounds are those of this frame.
      if (o.geometry.attributes.position.version > 0) o.geometry.computeBoundingSphere();
      walls.push(o);
    });
    const n = state.place.length / 3;
    let seen = 0;
    for (let k = 0; k < n; k++) {
      if (!(at[2 * k] >= 0 && at[2 * k] <= width && at[2 * k + 1] >= 0 && at[2 * k + 1] <= height)) continue;
      from.set(state.place[3 * k], state.place[3 * k + 1], state.place[3 * k + 2]);
      if (camera.isOrthographicCamera) camera.getWorldDirection(back).negate();
      else back.setFromMatrixPosition(camera.matrixWorld).sub(from);
      ray.near = 0.004;
      ray.far = camera.isOrthographicCamera ? camera.far : back.length();
      ray.set(from, back.normalize());
      counted.rays++;
      // Rays run towards the camera and meet the backs of thin walls as well.
      if (!hitsAny(ray, walls)) seen++;
    }
    return n ? seen / n : 0;
  }
  return { pose, share, readers, counted };
}

const _hits = [];
function hitsAny(ray, walls) {
  for (const w of walls) {
    const mats = materialsOf(w);
    const sides = mats.map((m) => m.side);
    mats.forEach((m) => { m.side = T.DoubleSide; });
    _hits.length = 0;
    ray.intersectObject(w, false, _hits);
    mats.forEach((m, i) => { m.side = sides[i]; });
    if (_hits.length) return true;
  }
  return false;
}

/**
 * Checks a scene over `[0, frames)`.
 *
 * `root` holds everything that is drawn, `camera` is the camera of the film (it may move with the frames),
 * `evalFrame(frame)` poses the scene. `watch`: `{ name: Object3D }`, people, animals and things that come, go or
 * change. `loop`: the last frame is followed by the first. `points`: how many points stand for an object.
 * `ignore`: names of objects that hide nothing, such as smoke or rain.
 *
 * Returns `{ ok, violations, checked, events }`; `events` lists every change that was found, seen or not, with the
 * share of the object that was in sight. An audit that saw none of its objects in the picture fails.
 */
export function auditAppearances({ root, camera, evalFrame, frames, watch, width, height, loop = true, points = 90, ignore = [] }) {
  const names = Object.keys(watch ?? {});
  if (!names.length) throw new RangeError('Expected at least one object to watch');
  if (!(frames > 1) || !(width > 0) || !(height > 0)) throw new RangeError('Expected frames, width and height');
  const violations = [];
  const events = [];
  const checked = { objects: names.length, frames, steps: 0, changes: 0, rays: 0, inPicture: 0 };
  const sight = createSight({ root, camera, evalFrame, width, height, watch, points, ignore });
  const { pose, share } = sight;

  const was = names.map(() => null);
  const first = names.map(() => null);
  const ways = names.map(() => []);
  const doubts = [];
  function compare(i, a, b, before, after) {
    checked.steps++;
    const doubt = (kind, value) => doubts.push({ i, kind, before, after, value });
    if (a.state.there !== b.state.there) {
      doubt(b.state.there ? 'APPEARS' : 'DISAPPEARS', 1);
      ways[i].push(0);
      return;
    }
    if (!b.state.there) { ways[i].push(0); return; }
    if (a.state.look !== b.state.look) doubt('CHANGES', 1);
    if (Math.abs(a.state.opacity - b.state.opacity) > limit('opacityStep')) doubt('FADES', Math.abs(a.state.opacity - b.state.opacity));
    if (Math.abs(a.state.scale / b.state.scale - 1) > limit('scaleStep')) doubt('RESIZES', Math.abs(a.state.scale / b.state.scale - 1));
    // The middle one of all points: a fast hand is no jump of a person.
    let way = 0;
    if (a.at.length === b.at.length) {
      const d = [];
      for (let k = 0; k < a.at.length; k += 2) { const q = Math.hypot(b.at[k] - a.at[k], b.at[k + 1] - a.at[k + 1]); if (q >= 0) d.push(q); }
      d.sort((x, y) => x - y);
      way = d[Math.floor(d.length / 2)] ?? 0;
    }
    ways[i].push(way);
  }
  for (let f = 0; f < frames; f++) {
    pose(f);
    const project = createProjector(camera, width, height);
    names.forEach((_, i) => {
      const state = sight.readers[names[i]]();
      const { at, inside } = state.there ? pictureOf(state, project, width, height) : { at: new Float32Array(0), inside: 0 };
      if (inside > 0) checked.inPicture++;
      const now = { state, at };
      if (was[i]) compare(i, was[i], now, f - 1, f);
      else first[i] = now;
      was[i] = now;
    });
  }
  if (loop) names.forEach((_, i) => compare(i, was[i], first[i], frames - 1, 0));
  // A jump is a way far beyond the ways of the frames beside it.
  ways.forEach((w, i) => w.forEach((way, k) => {
    const n = w.length;
    const beside = [k - 2, k - 1, k + 1, k + 2].map((q) => (loop ? w[(q + n) % n] : w[q] ?? 0));
    const over = way - Math.max(...beside);
    if (over > limit('jumpShare') * height) doubts.push({ i, kind: 'JUMPS', before: k, after: (k + 1) % frames, value: over });
  }));

  const VERB = { APPEARS: 'appears', DISAPPEARS: 'disappears', CHANGES: 'changes its look', FADES: 'fades', RESIZES: 'changes its size', JUMPS: 'jumps' };
  for (const d of doubts) {
    const name = names[d.i];
    const seen = Math.max(d.kind === 'APPEARS' ? 0 : share(name, d.before), d.kind === 'DISAPPEARS' ? 0 : share(name, d.after));
    checked.changes++;
    events.push({ name, kind: d.kind, frame: d.after, seen });
    if (seen > limit('seenShare')) violations.push({ code: `${d.kind}_IN_VIEW`, name, frame: d.after, value: seen, limit: limit('seenShare'), message: `${name} ${VERB[d.kind]} at frame ${d.after} while ${(100 * seen).toFixed(0)} percent of it is in sight` });
  }
  checked.rays = sight.counted.rays;
  if (!checked.inPicture) violations.push({ code: 'NOTHING_CHECKED', name: '-', frame: null, value: 0, limit: 1, message: 'none of the watched objects was ever in the picture' });
  return { ok: violations.length === 0, violations, checked, events };
}

/**
 * Stretches in which the camera sees nothing of an object, `[[from, to]]` in frames, both included: the times at
 * which it may be exchanged, moved or dressed anew. `every`: distance of the frames that are looked at.
 */
export function findHidden(options, name, { every = 6 } = {}) {
  if (!options.watch?.[name]) throw new RangeError(`Unknown object "${name}"`);
  const { frames } = options;
  const { share } = createSight({ ...options, watch: { [name]: options.watch[name] } });
  const out = [];
  let open = null;
  for (let f = 0; f < frames; f += every) {
    if (share(name, f) === 0) open ??= f;
    else if (open != null) {
      out.push([open, f - every]);
      open = null;
    }
  }
  if (open != null) out.push([open, frames - 1]);
  return out;
}
