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
import { assertClothesDraped } from '../characters/clothing.js';
import { DEG } from '../core/math.js';
import { mirrorPane, mirrorSight, seenInMirror, sightOf } from '../core/mirror.js';
import { readAuditInput } from './audit_input.js';
import { createSight, materialCovers, meshCovers } from './sight.js';

export const MIRROR_VIOLATION_CODES = Object.freeze(['NOTHING_TESTED', 'TURNED_AWAY', 'BLOCKED', 'SEES_NOTHING', 'SUBJECT_LOST', 'TOO_SMALL']);
export const MIRROR_LIMITS = Object.freeze({
  free: 0.7, // share of the glass the camera must reach
  filled: 0.6, // share of the free glass that must show something
  filledWithSky: 0.15, // the same for a glass that has something to show `beyond` the scene
  pixels: 40, // smaller side of the glass in the picture
  subject: 0.05, // m; how close to a subject its line must pass before something else does
});

const _fwd = new T.Vector3();
const _back = new T.Vector3();

/** Reads `{ azimuth, elevation, halfHeight }` from a parallel three.js camera. */
function specFromOrtho(cam) {
  cam.getWorldDirection(_fwd);
  _back.copy(_fwd).negate();
  const elevation = Math.asin(Math.max(-1, Math.min(1, _back.y))) / DEG;
  const horiz = Math.hypot(_back.x, _back.z);
  const azimuth = horiz > 1e-9 ? Math.atan2(_back.x, _back.z) / DEG : 0;
  const halfHeight = (cam.top - cam.bottom) / (2 * (cam.zoom || 1));
  return { azimuth, elevation, halfHeight };
}

function buildIgnore(userIgnore) {
  if (!userIgnore) return (o) => o.userData?.nxAtmospheric === true;
  if (typeof userIgnore === 'function') return (o) => o.userData?.nxAtmospheric === true || userIgnore(o);
  const names = new Set(Array.isArray(userIgnore) ? userIgnore : [userIgnore]);
  return (o) => {
    if (o.userData?.nxAtmospheric === true) return true;
    for (let q = o; q; q = q.parent) if (q.name && names.has(q.name)) return true;
    return false;
  };
}

/**
 * @param {object} root - The scene or one world
 * @param {object} o
 * @param {object} o.camera - A shot `{ target, azimuth, elevation, halfHeight }` or a parallel three.js `OrthographicCamera`
 * @param {number} [o.width] - Width of the picture in pixels (defaults to `height * 16 / 9`)
 * @param {number} [o.height] - Height of the picture in pixels
 * @param {object[]} [o.shows] - What a mirror is there to show: `[{ mirror: name, points: [[x, y, z], ...] }]`
 * @param {number} [o.grid] - Rays along each side of a glass
 * @param {function} [o.evalFrame] - Poses the scene for multi-frame checks
 * @param {number[]} [o.frames] - Frames to look at (or `start`/`end`)
 * @param {number} [o.spare] - Share of frames in which a mirror may be blocked before failing (default 0)
 * @returns {{ ok: boolean, checked: object, violations: object[], mirrors: object[] }} `mirrors` tells for each glass how much of it is free
 *   and filled, how far its line of sight falls for every metre, and the names of what it meets, the most frequent first
 */
export function auditMirrors(root, {
  camera,
  width = null,
  height = 1080,
  shows = [],
  grid = 9,
  limits = {},
  evalFrame = null,
  start = 0,
  end = null,
  frames = null,
  spare = 0,
  ignore = null,
} = {}) {
  if (camera?.isPerspectiveCamera) {
    throw new RangeError('auditMirrors: perspective cameras are not supported; the reflection rules are for parallel cameras');
  }
  const isOrtho = Boolean(camera?.isOrthographicCamera);
  if (!isOrtho && (!Number.isFinite(camera?.azimuth) || !Number.isFinite(camera?.elevation) || !(camera?.halfHeight > 0))) {
    throw new TypeError('auditMirrors: camera needs azimuth, elevation and halfHeight');
  }
  if (!(height > 0)) throw new RangeError('auditMirrors: height must be positive');
  const W = width ?? Math.round((height * 16) / 9);
  const hasExplicitCamera = isOrtho || (Array.isArray(camera.target) && Number.isFinite(camera.distance));
  const parsed = readAuditInput(
    {
      root,
      camera: hasExplicitCamera ? camera : null,
      width: hasExplicitCamera ? W : null,
      height: hasExplicitCamera ? height : null,
      evalFrame,
      start,
      end,
      frames: frames ?? (end == null ? [0] : null),
    },
    { name: 'auditMirrors', needs: hasExplicitCamera ? ['root', 'camera', 'frames'] : ['root', 'frames'] },
  );
  if (parsed.frames.length > 1 && !evalFrame) {
    throw new RangeError('auditMirrors: evalFrame is required for more than one frame');
  }

  // Shots without explicit target + distance cast 60 m camera rays from each mirror point, matching parallel views anywhere on stage.
  const shotBack = !hasExplicitCamera ? sightOf(camera).negate() : null;
  const sightView =
    parsed.view ?? {
      toCamera(_point, out = { direction: new T.Vector3(), distance: 0 }) {
        if (!out.direction) out.direction = new T.Vector3();
        out.direction.copy(shotBack);
        out.distance = 60;
        return out;
      },
    };

  const L = { ...MIRROR_LIMITS, ...limits };
  const r = { ok: true, checked: { mirrors: 0, rays: 0, subjects: 0, frames: parsed.frames.length }, violations: [], mirrors: [] };
  const add = (code, id, message, measured = null, required = null) => {
    r.ok = false;
    r.violations.push({ code, id, message, measured, required });
  };
  assertClothesDraped(root, 'auditMirrors');
  const sight = createSight(root, sightView, { ignore: buildIgnore(ignore), name: 'auditMirrors' });
  const ray = new T.Raycaster();
  const seenNames = new Set();
  const rows = new Map();

  for (const f of parsed.frames) {
    parsed.pose(f);
    sight.refresh();
    const spec = isOrtho ? specFromOrtho(parsed.view.camera) : camera;
    const camSight = sightOf(spec);
    const right = new T.Vector3().crossVectors(camSight, new T.Vector3(0, 1, 0)).normalize();
    const up = new T.Vector3().crossVectors(right, camSight);

    const things = [];
    const panes = [];
    root.traverseVisible((o) => {
      if (!o.isMesh) return;
      if (o.userData.nxMirror) panes.push(o);
      if (o.userData.nxAtmospheric !== true && meshCovers(o, 0.5)) things.push(o);
    });

    // Reflection leg travels WITH the reflected viewing direction, so front faces are already facing the ray.
    const reflectFirst = (from, direction, far, but) => {
      ray.set(from, direction);
      ray.near = 1e-4;
      ray.far = far;
      const hits = ray.intersectObjects(but ? things.filter((o) => o !== but) : things, false);
      for (let h = 0; h < hits.length; h++) {
        const hit = hits[h];
        const mat = Array.isArray(hit.object.material) ? hit.object.material[hit.face?.materialIndex ?? 0] : hit.object.material;
        if (materialCovers(mat, 0.5)) return hit;
      }
      return null;
    };

    for (const mesh of panes) {
      const id = mesh.name;
      const pane = mirrorPane(mesh);
      const normal = new T.Vector3().copy(pane.normal).transformDirection(mesh.matrixWorld);
      const { direction, facing, drop } = mirrorSight(normal, spec);
      seenNames.add(id);
      let row = rows.get(id);
      if (!row) {
        row = {
          id,
          frames: 0,
          facing,
          drop,
          lowestPixels: Infinity,
          sumFree: 0,
          lowestFree: Infinity,
          blocked: 0,
          blockedAt: null,
          sumFilled: 0,
          filledFrames: 0,
          lowestFilled: Infinity,
          turnedAway: null,
          seesNothing: null,
          met: new Map(),
          metTotal: 0,
          subjectRows: new Map(),
        };
        rows.set(id, row);
      }
      row.frames++;
      if (facing <= 0.02) {
        if (!row.turnedAway || facing < row.turnedAway.facing) row.turnedAway = { facing, frame: f };
        continue;
      }
      // The glass in the picture: its corners along the camera's own axes
      const [xs, ys] = [[], []];
      const place = (a, b) => new T.Vector3().copy(pane.middle).addScaledVector(pane.x, (a * pane.size[0]) / 2).addScaledVector(pane.y, (b * pane.size[1]) / 2).applyMatrix4(mesh.matrixWorld);
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const p = place(a, b);
        xs.push(p.dot(right));
        ys.push(p.dot(up));
      }
      const pixels = (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * height) / (2 * spec.halfHeight);
      if (pixels < row.lowestPixels) row.lowestPixels = pixels;

      let [free, filled] = [0, 0];
      for (let i = 0; i < grid; i++) {
        for (let j = 0; j < grid; j++) {
          const p = place((2 * (i + 0.5)) / grid - 1, (2 * (j + 0.5)) / grid - 1);
          r.checked.rays++;
          const startPt = p.clone().addScaledVector(normal, 0.0005);
          if (sight.hidden(startPt, { but: mesh, near: 1e-4 })) continue;
          free++;
          const hit = reflectFirst(startPt, direction, 60, mesh);
          if (!hit) continue;
          filled++;
          row.met.set(hit.object.name, (row.met.get(hit.object.name) ?? 0) + 1);
        }
      }
      const all = grid * grid;
      const freeShare = free / all;
      row.sumFree += freeShare;
      if (freeShare < row.lowestFree) { row.lowestFree = freeShare; row.blockedAt = f; }
      if (freeShare < L.free) row.blocked++;
      row.metTotal += free;
      const enough = mesh.userData.nxMirror.beyond ? L.filledWithSky : L.filled;
      if (free) {
        const filledShare = filled / free;
        row.sumFilled += filledShare;
        row.filledFrames++;
        if (filledShare < row.lowestFilled) row.lowestFilled = filledShare;
        if (filledShare < enough && (!row.seesNothing || filledShare < row.seesNothing.filled)) {
          row.seesNothing = { filled: filledShare, enough, drop };
        }
      }
      let pIdx = 0;
      for (const { points } of shows.filter((s) => s.mirror === id)) {
        for (const point of points) {
          r.checked.subjects++;
          const key = pIdx++;
          let sr = row.subjectRows.get(key);
          if (!sr) { sr = { point, frames: 0, lost: 0, sample: null }; row.subjectRows.set(key, sr); }
          sr.frames++;
          const at = seenInMirror(pane, spec, point);
          const label = `${id}: the point ${point.map((v) => v.toFixed(2)).join(', ')}`;
          let loss = null;
          if (!at) loss = { message: `${label} lies behind the glass`, measured: null, required: null };
          else if (Math.abs(at.x) > 1 || Math.abs(at.y) > 1) {
            loss = { message: `${label} would appear beside the glass, at ${at.x.toFixed(2)}, ${at.y.toFixed(2)} of its half size`, measured: Math.max(Math.abs(at.x), Math.abs(at.y)), required: 1 };
          } else {
            const startPt = at.at.clone().addScaledVector(normal, 0.0005);
            const cover = sight.hidden(startPt, { but: mesh, near: 1e-4 });
            if (cover) loss = { message: `${label} is hidden behind ${cover.name || 'something'}`, measured: null, required: at.distance };
            else {
              const hit = reflectFirst(startPt, direction, at.distance - L.subject, mesh);
              if (hit) loss = { message: `${label} is hidden behind ${hit.object.name || 'something'}`, measured: hit.distance, required: at.distance };
            }
          }
          if (loss) { sr.lost++; sr.sample ??= loss; }
        }
      }
    }
  }

  for (const row of rows.values()) {
    r.checked.mirrors++;
    if (row.turnedAway) {
      add('TURNED_AWAY', row.id, `${row.id} shows the camera its back or its edge`, row.turnedAway.facing, 0.02);
      continue;
    }
    if (row.lowestPixels < L.pixels) {
      add('TOO_SMALL', row.id, `${row.id} is ${row.lowestPixels.toFixed(0)} pixels across in a picture of ${height}`, row.lowestPixels, L.pixels);
    }
    if (row.blocked / row.frames > spare) {
      const when = parsed.frames.length > 1 ? ` in frame ${row.blockedAt}` : '';
      add('BLOCKED', row.id, `the camera reaches ${(100 * row.lowestFree).toFixed(0)}% of ${row.id}${when}`, row.lowestFree, L.free);
    }
    if (row.seesNothing) {
      add('SEES_NOTHING', row.id, `${row.id} shows something on ${(100 * row.seesNothing.filled).toFixed(0)}% of its glass; its line of sight falls ${row.seesNothing.drop.toFixed(2)} m for every metre`, row.seesNothing.filled, row.seesNothing.enough);
    }
    for (const sr of row.subjectRows.values()) {
      if (sr.lost / sr.frames > spare) add('SUBJECT_LOST', row.id, sr.sample.message, sr.sample.measured, sr.sample.required);
    }
    const free = row.lowestFree === Infinity ? 0 : row.lowestFree;
    const filled = row.filledFrames ? row.lowestFilled : 0;
    r.mirrors.push({
      id: row.id,
      pixels: row.lowestPixels,
      facing: row.facing,
      drop: row.drop,
      free,
      meanFree: row.sumFree / row.frames,
      blocked: row.blocked / row.frames,
      filled,
      shows: [...row.met].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, share: row.metTotal ? n / row.metTotal : 0 })),
    });
  }

  for (const { mirror } of shows) if (!seenNames.has(mirror)) add('NOTHING_TESTED', mirror, `there is no mirror "${mirror}"`, 0, 1);
  if (!r.checked.mirrors) add('NOTHING_TESTED', 'mirrors', 'there is no mirror to look into', 0, 1);
  return r;
}
