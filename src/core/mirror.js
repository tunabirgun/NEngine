/**
 * True mirrors for a parallel camera.
 *
 * A parallel camera looks in one direction everywhere, so a flat mirror turns its line of sight in one direction as well:
 * the glass shows what lies along that line and nothing else. From above, as street scenes are usually seen, a mirror on
 * a wall therefore looks at the ground close to it. `aimMirror()` turns a glass so that it shows a given point, and
 * `seenInMirror()` tells where on the glass a point appears; plan with them before building a scene round a mirror.
 *
 * The render pipeline draws every mesh listed in `world.mirrors`, a flat pane with
 * `userData.nxMirror = { normal, offset, size, reflectivity, tint, age, beyond }`.
 */

import * as T from './three.js';
import { cameraBasis } from './camera.js';

const V = () => new T.Vector3();
const _n = V();
const _d = V();
const _u = V();
const _p = V();
const _x = V();
const _y = V();
const _q = new T.Quaternion();
const _box = new T.Box3();

/**
 * The pane of a mirror in its own frame: middle, normal, two axes along the glass and half its size, from
 * `userData.nxMirror` and the shape of the mesh.
 */
export function mirrorPane(mesh) {
  const spec = mesh.userData.nxMirror ?? {};
  const normal = V().set(...(spec.normal ?? [0, 0, 1])).normalize();
  const across = V().set(0, 1, 0);
  if (Math.abs(normal.y) > 0.9) across.set(0, 0, -Math.sign(normal.y));
  const x = V().crossVectors(across, normal).normalize();
  const y = V().crossVectors(normal, x);
  mesh.geometry.computeBoundingBox();
  _box.copy(mesh.geometry.boundingBox);
  const middle = _box.getCenter(V());
  const half = _box.getSize(V()).multiplyScalar(0.5);
  const reach = (v) => Math.abs(v.x) * half.x + Math.abs(v.y) * half.y + Math.abs(v.z) * half.z;
  const size = spec.size ?? [2 * reach(x), 2 * reach(y)];
  middle.addScaledVector(normal, (spec.offset ?? 0) - middle.dot(normal));
  return { mesh, middle, normal, x, y, size };
}

/** Direction in which a parallel camera looks. */
export const sightOf = ({ azimuth, elevation }) => cameraBasis(azimuth, elevation).back.negate();

/**
 * Where a parallel camera looks in a mirror with this normal: the direction from the glass on, and `drop`, how many metres
 * the line falls for every metre it goes away from the glass (negative when it rises).
 */
export function mirrorSight(normal, camera) {
  const n = V().set(...(normal.isVector3 ? normal.toArray() : normal)).normalize();
  const direction = sightOf(camera);
  const facing = -direction.dot(n);
  direction.addScaledVector(n, 2 * facing);
  return { direction, facing, drop: -direction.y / Math.max(1e-9, Math.hypot(direction.x, direction.z)) };
}

/**
 * Turns a mirror at `at` so that the camera sees `target` in its middle. Returns the normal and the turns `yaw` and `pitch`
 * for an object that faces +Z and has `rotation.order = 'YXZ'`: `rotation.set(pitch, yaw, 0)`.
 */
export function aimMirror({ at, target, camera }) {
  const normal = V().set(...target).sub(_p.set(...at));
  if (normal.lengthSq() < 1e-8) throw new RangeError('aimMirror: the target lies in the mirror');
  // The glass halves the angle between the way to the camera and the way to the target
  normal.normalize().sub(sightOf(camera));
  if (normal.lengthSq() < 1e-6) throw new RangeError('aimMirror: the target lies straight behind the mirror, on the line of sight');
  normal.normalize();
  return { normal, yaw: Math.atan2(normal.x, normal.z), pitch: -Math.asin(normal.y) };
}

/**
 * Where on the glass a point appears to a parallel camera: `x` and `y` from -1 to 1 inside the pane, and the distance from
 * the glass to the point; `null` for a point behind the glass or for a mirror that is turned away. Things in between are
 * not looked at; `auditMirrors()` does.
 */
export function seenInMirror(pane, camera, point) {
  const { mesh } = pane;
  mesh.updateWorldMatrix(true, false);
  const middle = V().copy(pane.middle).applyMatrix4(mesh.matrixWorld);
  const n = V().copy(pane.normal).transformDirection(mesh.matrixWorld);
  const { direction, facing } = mirrorSight(n, camera);
  if (facing <= 1e-6) return null;
  const p = V().set(...(point.isVector3 ? point.toArray() : point));
  const away = V().subVectors(p, middle).dot(n) / direction.dot(n);
  if (away <= 0) return null;
  p.addScaledVector(direction, -away);
  const scale = mesh.getWorldScale(V());
  const local = mesh.worldToLocal(p.clone()).sub(pane.middle);
  return { x: (2 * local.dot(pane.x)) / pane.size[0], y: (2 * local.dot(pane.y)) / pane.size[1], distance: away, at: p, scale: scale.x };
}

/**
 * Sets `out`, an orthographic camera, to look out of the mirror as the camera looks into it, framed to the pane alone so
 * that the whole picture falls on the glass. Writes the matrix from the world to that picture into `toPicture` and
 * the plane of the glass into `plane`. Allocates nothing.
 */
export function lookFromMirror(camera, pane, out, toPicture, plane) {
  const { mesh, size } = pane;
  const m = mesh.matrixWorld;
  _p.copy(pane.middle).applyMatrix4(m);
  _n.copy(pane.normal).transformDirection(m);
  plane.setFromNormalAndCoplanarPoint(_n, _p);
  _d.set(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(_q));
  _u.set(0, 1, 0).applyQuaternion(_q);
  const facing = -_d.dot(_n);
  _d.addScaledVector(_n, 2 * facing);
  _u.addScaledVector(_n, -2 * _u.dot(_n));
  const back = 2;
  out.position.copy(_p).addScaledVector(_d, -back);
  out.up.copy(_u);
  out.lookAt(_p);
  out.updateMatrixWorld(true);
  let [left, right, bottom, top, near] = [Infinity, -Infinity, Infinity, -Infinity, Infinity];
  for (let i = 0; i < 4; i++) {
    _x.copy(pane.middle).addScaledVector(pane.x, (i & 1 ? 0.5 : -0.5) * size[0]).addScaledVector(pane.y, (i & 2 ? 0.5 : -0.5) * size[1]);
    _x.applyMatrix4(m).applyMatrix4(out.matrixWorldInverse);
    left = Math.min(left, _x.x);
    right = Math.max(right, _x.x);
    bottom = Math.min(bottom, _x.y);
    top = Math.max(top, _x.y);
    near = Math.min(near, -_x.z);
  }
  out.left = left;
  out.right = right;
  out.bottom = bottom;
  out.top = top;
  // The renderer clips at the glass; for shaders of their own that ignore it, the near plane at its nearest corner helps
  out.near = Math.max(0.01, near - 0.005);
  out.far = back + (camera.far - camera.near);
  out.updateProjectionMatrix();
  toPicture.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(out.projectionMatrix).multiply(out.matrixWorldInverse);
  return facing;
}

/** Side of a mirror's picture in pixels for a side of `pixels` in the frame: twice as fine, in steps, so that equal frames get equal pictures. */
export function mirrorPixels(pixels, most) {
  return Math.min(most, 2 ** (Math.ceil(2 * Math.log2(Math.max(32, 2 * pixels))) / 2) | 0);
}

export const MIRROR_VERTEX = `
uniform mat4 uTextureMatrix;
uniform vec3 uMiddle;
uniform vec3 uAcross;
uniform vec3 uUp;
varying vec4 vProj;
varying vec2 vPane;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vProj = uTextureMatrix * world;
  vPane = vec2(dot(position - uMiddle, uAcross), dot(position - uMiddle, uUp));
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

// With age the silver greys and dark spots creep in from the edge.
export const MIRROR_FRAGMENT = `
uniform sampler2D tMirror;
uniform vec3 uTint;
uniform float uReflectivity;
uniform float uAge;
uniform float uBlank;
uniform vec2 uHalf;
uniform vec3 uBeyondLow;
uniform vec3 uBeyondHigh;
varying vec4 vProj;
varying vec2 vPane;
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec4 got = texture2D(tMirror, vProj.xy / vProj.w);
  vec3 beyond = mix(uBeyondLow, uBeyondHigh, smoothstep(-1.0, 1.0, vPane.y / uHalf.y));
  vec3 seen = got.rgb + beyond * (1.0 - clamp(got.a, 0.0, 1.0));
  seen = mix(seen, vec3(dot(seen, vec3(0.2126, 0.7152, 0.0722))), 0.25 * uAge);
  vec3 c = mix(uTint, seen, uReflectivity * (1.0 - 0.12 * uAge) * (1.0 - uBlank));
  vec2 inside = uHalf - abs(vPane);
  float edge = min(inside.x, inside.y);
  float spots = smoothstep(0.66, 0.86, n(vPane * 190.0) * 0.55 + n(vPane * 430.0) * 0.45 + 0.34 * smoothstep(0.014, 0.0, edge));
  c = mix(c, vec3(0.085, 0.072, 0.058), uAge * spots * smoothstep(0.028, 0.0, edge) * 0.8);
  gl_FragColor = vec4(c, 1.0);
}`;
