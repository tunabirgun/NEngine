/**
 * Moving air at a fixture, turned from the axes of the scene into the fixture's own.
 *
 * Winds are given for the scene, while flames, swings and stems are posed inside objects that may
 * be turned any way. `localAir` reads the wind where the object is and undoes the turn.
 */

import * as T from '../../core/three.js';
import { airVelocity } from '../../kinematics/wind_field.js';

/**
 * `wind` is a wind field, a function `(t, out) => out`, or nothing. A field is read where `spot`
 * stands: near the ground the wind dies away, so a flame's own height matters.
 *
 *   at(t, vx, vz)     air velocity `[x, y, z]` in the axes of `node`; `vx` may be such a function,
 *                     and `vx`, `vz` numbers in scene axes replace the wind
 *   turned(wind)      the wind as a function `(t, out) => out` in the axes `owner` has now, for
 *                     motion planned ahead
 *   toward(d)         a scene direction, `[x, z]` or an azimuth, in those same axes
 */
export function localAir(owner, node, wind = null, spot = node) {
  const v = [0, 0, 0];
  const at3 = new T.Vector3();
  const reader = (source, at) => {
    if (!source) return null;
    if (typeof source === 'function') return source;
    const read = airVelocity(source);
    return (t, out) => { const p = at(); return read(p.x, p.y, p.z, t, out); };
  };
  // Turn about the vertical and any tilt, without scale.
  const turn = (o, x, z, out) => {
    const e = o.matrixWorld.elements;
    const sx = Math.hypot(e[0], e[1], e[2]) || 1;
    const sz = Math.hypot(e[8], e[9], e[10]) || 1;
    out[0] = (e[0] * x + e[2] * z) / sx;
    out[2] = (e[8] * x + e[10] * z) / sz;
    return out;
  };
  const live = reader(wind, () => { spot.updateWorldMatrix(true, false); return at3.setFromMatrixPosition(spot.matrixWorld); });
  const fresh = () => owner.updateWorldMatrix(true, false);
  return {
    at(t, vx, vz) {
      node.updateWorldMatrix(true, false);
      v[0] = v[1] = v[2] = 0;
      if (typeof vx === 'function') vx(t, v);
      else if (vx === undefined) { if (live) live(t, v); } else { v[0] = vx; v[2] = vz ?? 0; }
      return turn(node, v[0], v[2], v);
    },
    turned(source) {
      if (!source) return null;
      fresh();
      spot.updateWorldMatrix(true, false);
      const place = new T.Vector3().setFromMatrixPosition(spot.matrixWorld);
      const e = owner.matrixWorld.elements;
      const s = Math.hypot(e[0], e[2]) || 1;
      const [cx, cz] = [e[0] / s, e[2] / s];
      const read = reader(source, () => place);
      return (t, out) => {
        read(t, out);
        const x = out[0];
        const z = out[2];
        out[0] = cx * x + cz * z;
        out[2] = -cz * x + cx * z;
        return out;
      };
    },
    toward(d = [1, 0]) {
      fresh();
      const [x, z] = Array.isArray(d) ? d : [Math.sin(d), Math.cos(d)];
      const e = owner.matrixWorld.elements;
      const s = Math.hypot(e[0], e[2]) || 1;
      return [(e[0] * x + e[2] * z) / s, (-e[2] * x + e[0] * z) / s];
    },
  };
}
