/**
 * NEngine Orthographic Stage Camera & Caption-Safe Framing
 *
 * Camera spec:
 *   { target: [x, y, z], azimuth (deg), elevation (deg), halfHeight (m),
 *     distance (m), shiftX (m), ccMatte (0..1) }
 *
 * Azimuth 0 looks from +Z toward the target; positive azimuth orbits toward +X.
 */

import * as T from './three.js';
import { DEG, lerp } from './math.js';
import { CC_SAFE_RATIO } from './env.js';

export const CAMERA_NEAR = 0.1;
export const CAMERA_FAR = 60;
export const CAMERA_DISTANCE = 24;

// Reusable scratch vector for zero-GC camera evaluation.
const _back = new T.Vector3();

export function createStageCamera(near = CAMERA_NEAR, far = CAMERA_FAR) {
  return new T.OrthographicCamera(-1, 1, 1, -1, near, far);
}

export function cameraBasis(azimuth, elevation) {
  const az = azimuth * DEG;
  const el = elevation * DEG;
  const cosEl = Math.cos(el);
  const back = new T.Vector3(cosEl * Math.sin(az), Math.sin(el), cosEl * Math.cos(az));
  const right = new T.Vector3(Math.cos(az), 0, -Math.sin(az));
  const up = new T.Vector3().crossVectors(back, right).normalize();
  return { back, right, up };
}

/** Pixels per metre in a picture of `height` pixels; a perspective camera also needs the distance to the subject. */
export function pixelsPerMetre(camera, height, distance = null) {
  if (camera.isOrthographicCamera) return (height * camera.zoom) / (camera.top - camera.bottom);
  if (!(distance > 0)) throw new RangeError('A perspective camera needs the distance to the subject');
  return (height * camera.zoom) / (2 * distance * Math.tan((camera.fov * DEG) / 2));
}

/**
 * Returns `(point, out)`, which writes the pixel position `[x, y, depth]` of a stage point `[x, y, z]`, y counted
 * downwards and depth from -1 (near) to 1 (far). The camera is read once; call again after moving it.
 * The returned function carries read-only `width`, `height`, and `perMetre(point)` (pixels per metre at a stage
 * point; constant for a parallel camera).
 */
export function createProjector(camera, width, height) {
  camera.updateWorldMatrix(true, false);
  camera.updateMatrixWorld(true);
  const m = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const ortho = Boolean(camera.isOrthographicCamera);
  const orthoScale = ortho ? pixelsPerMetre(camera, height) : 0;
  const eye = new T.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fwd = camera.getWorldDirection(new T.Vector3());
  const perspK = ortho ? 0 : (height * camera.zoom) / (2 * Math.tan((camera.fov * DEG) / 2));
  const v = new T.Vector3();
  const project = (point, out = [0, 0, 0]) => {
    v.set(point[0], point[1], point[2]).applyMatrix4(m);
    out[0] = (v.x + 1) * 0.5 * width;
    out[1] = (1 - v.y) * 0.5 * height;
    out[2] = v.z;
    return out;
  };
  const perMetre = (point) => {
    if (ortho) return orthoScale;
    if (!point) throw new RangeError('A perspective camera needs a stage point');
    const x = point.isVector3 ? point.x : point[0];
    const y = point.isVector3 ? point.y : point[1];
    const z = point.isVector3 ? point.z : point[2];
    const d = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z;
    return d > 0 ? perspK / d : 0;
  };
  Object.defineProperties(project, {
    width: { value: width, enumerable: true },
    height: { value: height, enumerable: true },
    perMetre: { value: perMetre, enumerable: true },
  });
  return project;
}

function isShotSpec(camera) {
  return Boolean(
    camera &&
      typeof camera === 'object' &&
      !camera.isCamera &&
      Array.isArray(camera.target) &&
      camera.target.length >= 3 &&
      Number.isFinite(camera.azimuth) &&
      Number.isFinite(camera.elevation) &&
      camera.halfHeight > 0,
  );
}

/**
 * Wraps a three.js camera or a shot `{ target, azimuth, elevation, halfHeight, distance, shiftX }` for a picture
 * of `width` by `height` pixels. Returns `{ camera, width, height, update(), project, toCamera(point, out) }`.
 * `toCamera` returns `{ direction, distance }` from a stage point towards the camera, ending at the near plane
 * for a parallel camera and at eye minus `near` for a perspective camera. Call `update()` after moving the camera.
 */
export function createView(camera, width, height) {
  if (!(width > 0) || !(height > 0)) throw new RangeError('createView: width and height must be positive');
  let cam;
  if (camera?.isCamera) {
    cam = camera;
  } else if (isShotSpec(camera)) {
    cam = createStageCamera(camera.near ?? CAMERA_NEAR, camera.far ?? CAMERA_FAR);
    applyCamSpec(cam, camera, width / height);
  } else {
    throw new RangeError('createView: expected a three.js camera or a shot { target, azimuth, elevation, halfHeight }');
  }

  const m = new T.Matrix4();
  const eye = new T.Vector3();
  const fwd = new T.Vector3();
  const back = new T.Vector3();
  const v = new T.Vector3();
  let ortho = Boolean(cam.isOrthographicCamera);
  let orthoScale = 0;
  let perspK = 0;

  function update() {
    cam.updateWorldMatrix(true, false);
    cam.updateMatrixWorld(true);
    m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    eye.setFromMatrixPosition(cam.matrixWorld);
    cam.getWorldDirection(fwd);
    back.copy(fwd).negate();
    ortho = Boolean(cam.isOrthographicCamera);
    orthoScale = ortho ? pixelsPerMetre(cam, height) : 0;
    perspK = ortho ? 0 : (height * cam.zoom) / (2 * Math.tan((cam.fov * DEG) / 2));
    return view;
  }

  const project = (point, out = [0, 0, 0]) => {
    v.set(point[0], point[1], point[2]).applyMatrix4(m);
    out[0] = (v.x + 1) * 0.5 * width;
    out[1] = (1 - v.y) * 0.5 * height;
    out[2] = v.z;
    return out;
  };
  const perMetre = (point) => {
    if (ortho) return orthoScale;
    if (!point) throw new RangeError('A perspective camera needs a stage point');
    const x = point.isVector3 ? point.x : point[0];
    const y = point.isVector3 ? point.y : point[1];
    const z = point.isVector3 ? point.z : point[2];
    const d = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z;
    return d > 0 ? perspK / d : 0;
  };
  Object.defineProperties(project, {
    width: { value: width, enumerable: true },
    height: { value: height, enumerable: true },
    perMetre: { value: perMetre, enumerable: true },
  });

  function toCamera(point, out = { direction: new T.Vector3(), distance: 0 }) {
    if (!out.direction) out.direction = new T.Vector3();
    const x = point.isVector3 ? point.x : point[0];
    const y = point.isVector3 ? point.y : point[1];
    const z = point.isVector3 ? point.z : point[2];
    if (ortho) {
      out.direction.copy(back);
      const along = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z;
      out.distance = Math.max(0, along - cam.near);
    } else {
      out.direction.set(eye.x - x, eye.y - y, eye.z - z);
      const len = out.direction.length();
      if (len > 1e-12) out.direction.divideScalar(len);
      else out.direction.copy(back);
      const along = (x - eye.x) * fwd.x + (y - eye.y) * fwd.y + (z - eye.z) * fwd.z;
      out.distance = along > cam.near ? len * (1 - cam.near / along) : 0;
    }
    return out;
  }

  const view = { camera: cam, width, height, update, project, toCamera };
  return update();
}

/**
 * Writes a serializable camera spec onto an OrthographicCamera.
 * Pure: identical spec and aspect always produce bit-identical matrices.
 */
export function applyCamSpec(camera, spec, aspect = 16 / 9) {
  const az = spec.azimuth * DEG;
  const el = spec.elevation * DEG;
  const cosEl = Math.cos(el);
  _back.set(cosEl * Math.sin(az), Math.sin(el), cosEl * Math.cos(az));

  const distance = spec.distance ?? CAMERA_DISTANCE;
  const halfW = spec.halfHeight * aspect;
  const shift = spec.shiftX || 0;

  camera.position
    .set(spec.target[0], spec.target[1], spec.target[2])
    .addScaledVector(_back, distance);
  camera.up.set(0, 1, 0);
  camera.lookAt(spec.target[0], spec.target[1], spec.target[2]);
  camera.left = -halfW + shift;
  camera.right = halfW + shift;
  camera.top = spec.halfHeight;
  camera.bottom = -spec.halfHeight;
  camera.near = spec.near ?? CAMERA_NEAR;
  camera.far = spec.far ?? CAMERA_FAR;
  camera.zoom = 1;
  if (camera.view) camera.clearViewOffset();
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

export function lerpCamSpec(a, b, u) {
  return {
    target: [
      lerp(a.target[0], b.target[0], u),
      lerp(a.target[1], b.target[1], u),
      lerp(a.target[2], b.target[2], u),
    ],
    azimuth: lerp(a.azimuth, b.azimuth, u),
    elevation: lerp(a.elevation, b.elevation, u),
    halfHeight: Math.exp(lerp(Math.log(a.halfHeight), Math.log(b.halfHeight), u)),
    distance: lerp(a.distance ?? CAMERA_DISTANCE, b.distance ?? CAMERA_DISTANCE, u),
    ...(a.near == null && b.near == null ? {} : { near: lerp(a.near ?? CAMERA_NEAR, b.near ?? CAMERA_NEAR, u) }),
    ...(a.far == null && b.far == null ? {} : { far: lerp(a.far ?? CAMERA_FAR, b.far ?? CAMERA_FAR, u) }),
    shiftX: lerp(a.shiftX || 0, b.shiftX || 0, u),
    // Hold the caption matte across any move whose start or end requires it.
    ccMatte:
      u <= 0
        ? a.ccMatte || 0
        : u >= 1
          ? b.ccMatte || 0
          : Math.max(a.ccMatte || 0, b.ccMatte || 0),
  };
}

/**
 * C2-continuous quintic camera bridge between two specs (`a -> b`) with optional
 * Van Wijk-Nuij pull-back zoom arc (`arcLift` in log-halfHeight) and jib crane
 * elevation lift (`elevLift` in degrees). Velocity and acceleration are identically
 * zero at u=0 and u=1 so adjacent shots connect without hard cuts or jerks.
 */
export function bridgeCamSpec(
  a,
  b,
  u,
  { arcLift = 0, elevLift = 0, maxHalfHeight = null } = {},
) {
  const t = u <= 0 ? 0 : u >= 1 ? 1 : u;
  const s = t * t * t * (t * (t * 6 - 15) + 10); // C2 quintic smootherstep
  const spec = lerpCamSpec(a, b, s);

  // Shortest-arc azimuth delta in degrees (guards against 359 -> 1 deg wrap).
  const dAz = ((((b.azimuth - a.azimuth) % 360) + 540) % 360) - 180;
  spec.azimuth = a.azimuth + dAz * s;

  const sinPi = Math.sin(Math.PI * s);
  const bell = sinPi * sinPi; // C2 symmetric bell: 0 at endpoints, 1 at s=0.5

  if (arcLift > 0 && bell > 0) {
    let hh = spec.halfHeight * Math.exp(arcLift * bell);
    if (Number.isFinite(maxHalfHeight) && maxHalfHeight > 0) {
      const cap = Math.max(maxHalfHeight, a.halfHeight, b.halfHeight);
      if (hh > cap) hh = cap;
    }
    spec.halfHeight = hh;
  }

  if (elevLift !== 0 && bell > 0) {
    spec.elevation += elevLift * bell;
  }

  return spec;
}

/**
 * Frames world points (or a THREE.Box3) cleanly between the top margin and
 * the lower safe-zone boundary (defaulting just above the 16:9 caption band).
 */
export function fitCameraToBounds(bounds, opts = {}) {
  const {
    azimuth = 45,
    elevation = 22,
    aspect = 16 / 9,
    top = 0.07,
    bottom = CC_SAFE_RATIO - 0.022,
    side = 0.06,
    distance = CAMERA_DISTANCE,
    minHalfHeight = 0.2,
  } = opts;

  let points = bounds;
  if (bounds && bounds.isBox3) {
    points = [];
    for (let i = 0; i < 8; i++) {
      points.push([
        i & 1 ? bounds.max.x : bounds.min.x,
        i & 2 ? bounds.max.y : bounds.min.y,
        i & 4 ? bounds.max.z : bounds.min.z,
      ]);
    }
  }

  const { back, right, up } = cameraBasis(azimuth, elevation);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let d0 = Infinity;
  let d1 = -Infinity;

  for (const p of points) {
    const x = p[0] * right.x + p[1] * right.y + p[2] * right.z;
    const y = p[0] * up.x + p[1] * up.y + p[2] * up.z;
    const d = p[0] * back.x + p[1] * back.y + p[2] * back.z;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (d < d0) d0 = d;
    if (d > d1) d1 = d;
  }

  const halfHeight = Math.max(
    minHalfHeight,
    (y1 - y0) / (2 * (bottom - top)),
    (x1 - x0) / (2 * (1 - 2 * side)) / aspect,
  );
  const band = (top + bottom) / 2;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2 + halfHeight * (2 * band - 1);
  const cd = (d0 + d1) / 2;
  const target = [
    cx * right.x + cy * up.x + cd * back.x,
    cx * right.y + cy * up.y + cd * back.y,
    cx * right.z + cy * up.z + cd * back.z,
  ];

  return { target, azimuth, elevation, halfHeight, distance, shiftX: 0, ccMatte: 0 };
}

/**
 * Collects world-space vertices of every visible mesh under `root`, thinned
 * to at most `limit` vertices while always retaining all mesh AABB corners.
 * Reads drawn mesh vertices directly; call outside `restClothes()` for dressed figures.
 */
export function pointsOf(root, limit = 60000) {
  root.updateMatrixWorld(true);
  const meshes = [];
  let total = 0;
  const visit = (o) => {
    if (!o.visible) return;
    if (o.isMesh && o.geometry?.attributes?.position) {
      meshes.push(o);
      total += o.geometry.attributes.position.count;
    }
    for (const child of o.children) visit(child);
  };
  visit(root);

  const stride = Math.max(1, Math.ceil(total / limit));
  const out = [];
  const v = new T.Vector3();

  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      out.push([v.x, v.y, v.z]);
    }
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    if (b) {
      for (let i = 0; i < 8; i++) {
        v.set(
          i & 1 ? b.max.x : b.min.x,
          i & 2 ? b.max.y : b.min.y,
          i & 4 ? b.max.z : b.min.z,
        ).applyMatrix4(mesh.matrixWorld);
        out.push([v.x, v.y, v.z]);
      }
    }
  }
  return out;
}

/**
 * World-space Box3 enclosing every visible mesh under `root`.
 * Reads drawn mesh bounds directly; call outside `restClothes()` for dressed figures.
 */
export function boundsOf(root) {
  root.updateMatrixWorld(true);
  const box = new T.Box3();
  const tmp = new T.Box3();
  const visit = (o) => {
    if (!o.visible) return;
    if (o.isMesh && o.geometry) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.geometry.boundingBox) {
        box.union(tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld));
      }
    }
    for (const child of o.children) visit(child);
  };
  visit(root);
  return box;
}
