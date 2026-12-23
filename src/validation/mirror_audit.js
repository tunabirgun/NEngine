/**
 * NEngine Mirror Audit (Pure CPU)
 *
 * A mirror can be drawn without fault and still show nothing: for a parallel camera it looks one way only. `auditMirrors()`
 * follows the line of sight of a camera into every glass and out again and asks
 *
 *   TURNED_AWAY    does the glass face the camera?
 *   BLOCKED        does something stand between the camera and the glass?
 *   SEES_NOTHING   does the line meet anything after the glass, or only the empty stage?
 *   SUBJECT_LOST   are the things it is meant to show inside the glass, with a free line to them?
 *   TOO_SMALL      is the glass large enough in the picture to read what it shows?
 */

import * as T from '../core/three.js';
import { mirrorPane, mirrorSight, seenInMirror, sightOf } from '../core/mirror.js';

export const MIRROR_VIOLATION_CODES = Object.freeze(['NOTHING_TESTED', 'TURNED_AWAY', 'BLOCKED', 'SEES_NOTHING', 'SUBJECT_LOST', 'TOO_SMALL']);
export const MIRROR_LIMITS = Object.freeze({
  free: 0.7, // share of the glass the camera must reach
  filled: 0.6, // share of the free glass that must show something
  filledWithSky: 0.15, // the same for a glass that has something to show `beyond` the scene
  pixels: 40, // smaller side of the glass in the picture
  subject: 0.05, // m; how close to a subject its line must pass before something else does
});

const shown = (o) => {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

/**
 * @param {object} root - The scene or one world
 * @param {object} o
 * @param {object} o.camera - `{ target, azimuth, elevation, halfHeight }`, as a shot has it
 * @param {number} [o.height] - Height of the picture in pixels
 * @param {object[]} [o.shows] - What a mirror is there to show: `[{ mirror: name, points: [[x, y, z], ...] }]`
 * @param {number} [o.grid] - Rays along each side of a glass
 * @returns {{ ok: boolean, checked: object, violations: object[], mirrors: object[] }} `mirrors` tells for each glass how much of it is free
 *   and filled, how far its line of sight falls for every metre, and the names of what it meets, the most frequent first
 */
export function auditMirrors(root, { camera, height = 1080, shows = [], grid = 9, limits = {} } = {}) {
  if (!Number.isFinite(camera?.azimuth) || !Number.isFinite(camera?.elevation) || !(camera?.halfHeight > 0)) throw new TypeError('auditMirrors: camera needs azimuth, elevation and halfHeight');
  const L = { ...MIRROR_LIMITS, ...limits };
  const r = { ok: true, checked: { mirrors: 0, rays: 0, subjects: 0 }, violations: [], mirrors: [] };
  const add = (code, id, message, measured = null, required = null) => {
    r.ok = false;
    r.violations.push({ code, id, message, measured, required });
  };
  root.updateMatrixWorld(true);
  const things = [];
  const panes = [];
  root.traverse((o) => {
    if (!o.isMesh || !shown(o)) return;
    if (o.userData.nxMirror) panes.push(o);
    if (!o.material?.transparent && o.userData.nxAtmospheric !== true) things.push(o);
  });
  const ray = new T.Raycaster();
  const first = (from, direction, far, but) => {
    ray.set(from, direction);
    ray.near = 1e-4;
    ray.far = far;
    return ray.intersectObjects(but ? things.filter((o) => o !== but) : things, false)[0] ?? null;
  };
  const sight = sightOf(camera);
  const seenNames = new Set();
  for (const mesh of panes) {
    const id = mesh.name;
    const pane = mirrorPane(mesh);
    const normal = new T.Vector3().copy(pane.normal).transformDirection(mesh.matrixWorld);
    const { direction, facing, drop } = mirrorSight(normal, camera);
    r.checked.mirrors++;
    seenNames.add(id);
    if (facing <= 0.02) {
      add('TURNED_AWAY', id, `${id} shows the camera its back or its edge`, facing, 0.02);
      continue;
    }
    // The glass in the picture: its corners along the camera's own axes
    const [xs, ys] = [[], []];
    const right = new T.Vector3().crossVectors(sight, new T.Vector3(0, 1, 0)).normalize();
    const up = new T.Vector3().crossVectors(right, sight);
    const place = (a, b) => new T.Vector3().copy(pane.middle).addScaledVector(pane.x, (a * pane.size[0]) / 2).addScaledVector(pane.y, (b * pane.size[1]) / 2).applyMatrix4(mesh.matrixWorld);
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const p = place(a, b);
      xs.push(p.dot(right));
      ys.push(p.dot(up));
    }
    const pixels = (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * height) / (2 * camera.halfHeight);
    if (pixels < L.pixels) add('TOO_SMALL', id, `${id} is ${pixels.toFixed(0)} pixels across in a picture of ${height}`, pixels, L.pixels);
    let [free, filled] = [0, 0];
    const met = new Map();
    for (let i = 0; i < grid; i++) {
      for (let j = 0; j < grid; j++) {
        const p = place((2 * (i + 0.5)) / grid - 1, (2 * (j + 0.5)) / grid - 1);
        r.checked.rays++;
        const start = p.clone().addScaledVector(normal, 0.0005);
        if (first(start, sight.clone().negate(), 60, mesh)) continue;
        free++;
        const hit = first(start, direction, 60, mesh);
        if (!hit) continue;
        filled++;
        met.set(hit.object.name, (met.get(hit.object.name) ?? 0) + 1);
      }
    }
    const all = grid * grid;
    if (free / all < L.free) add('BLOCKED', id, `the camera reaches ${((100 * free) / all).toFixed(0)}% of ${id}`, free / all, L.free);
    const enough = mesh.userData.nxMirror.beyond ? L.filledWithSky : L.filled;
    if (free && filled / free < enough) add('SEES_NOTHING', id, `${id} shows something on ${((100 * filled) / free).toFixed(0)}% of its glass; its line of sight falls ${drop.toFixed(2)} m for every metre`, filled / free, enough);
    for (const { points } of shows.filter((s) => s.mirror === id)) {
      for (const point of points) {
        r.checked.subjects++;
        const at = seenInMirror(pane, camera, point);
        const label = `${id}: the point ${point.map((v) => v.toFixed(2)).join(', ')}`;
        if (!at) add('SUBJECT_LOST', id, `${label} lies behind the glass`);
        else if (Math.abs(at.x) > 1 || Math.abs(at.y) > 1) add('SUBJECT_LOST', id, `${label} would appear beside the glass, at ${at.x.toFixed(2)}, ${at.y.toFixed(2)} of its half size`, Math.max(Math.abs(at.x), Math.abs(at.y)), 1);
        else {
          // Both legs of the line: from the camera to the glass, and from the glass to the subject
          const start = at.at.clone().addScaledVector(normal, 0.0005);
          const hit = first(start, sight.clone().negate(), 60, mesh) ?? first(start, direction, at.distance - L.subject, mesh);
          if (hit) add('SUBJECT_LOST', id, `${label} is hidden behind ${hit.object.name || 'something'}`, hit.distance, at.distance);
        }
      }
    }
    r.mirrors.push({ id, pixels, facing, drop, free: free / all, filled: free ? filled / free : 0, shows: [...met].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, share: n / free })) });
  }
  for (const { mirror } of shows) if (!seenNames.has(mirror)) add('NOTHING_TESTED', mirror, `there is no mirror "${mirror}"`, 0, 1);
  if (!r.checked.mirrors) add('NOTHING_TESTED', 'mirrors', 'there is no mirror to look into', 0, 1);
  return r;
}
