import { Matrix4, Vector3 } from '../core/three.js';
import { clamp, glide, lerp } from '../core/math.js';
import { isShown } from '../validation/body_map.js';
import { createSolid } from '../validation/solid_depth.js';

// Distances in metres. Leave room for the thick face of the webbing,
// plus a small allowance for the chord between sampled strap sections.
const PAD_GAP = 0.005, WEB_GAP = 0.007;
const sections = 16;
const normals = Array.from({ length: sections + 1 }, (_, i) => {
  const angle = Math.PI * i / sections;
  return [Math.sin(angle), Math.cos(angle)];
});
const outside = d => d > 0 ? d * d / 0.012 : 0;
const panelSolids = new WeakMap();

// Support lines of the posed cloth in a band around each strap. The
// quadratic falloff keeps a fold moving into or out of the band continuous.
function contour() {
  const support = new Float64Array(normals.length).fill(-Infinity);
  return {
    add(u, v, allowance) {
      for (let i = 0; i < normals.length; i++) {
        const n = normals[i];
        support[i] = Math.max(support[i], u * n[0] + v * n[1] + allowance);
      }
    },
    // Intersect a radial line from the section centre with the convex
    // boundary. Varying the angle gives a rail over the outside of folds.
    point(angle, origin) {
      const u = Math.sin(angle), v = Math.cos(angle);
      let r = Infinity;
      for (let i = 0; i < normals.length; i++) {
        const n = normals[i], dot = n[0] * u + n[1] * v;
        if (dot > 0) r = Math.min(r, (support[i] - origin * n[0]) / dot);
      }
      return [origin + r * u, r * v];
    },
    support,
  };
}

/** Collect posed meshes in pack coordinates. Garment parts are double
 * walled, with the outside in the first half of the position buffer. */
function samples(figure, prop) {
  const toPack = prop.matrixWorld.clone().invert(), m = new Matrix4(), p = new Vector3();
  const parts = [];
  figure.root.traverse(o => {
    if (!o.isMesh || !isShown(o)) return;
    const cloth = o.userData.nxGarment;
    if (!cloth && !/\.(torsoUpper|torsoLower|arm|pelvis|lapel|collarBand|coatFront\w*Mesh|tail\w*Mesh)$/.test(o.name)) return;
    const sleeve = /\.(arm|sleeve)$/.test(o.name);
    if (!cloth && !figure.garments) {
      // Panel rigs have long triangles between sparse rows. Use the
      // engine's barycentric samples to cover those faces as well.
      if (sleeve && figure.arms.some(arm => arm.b === o || arm.joint === o)) return;
      let solid = panelSolids.get(o);
      if (!solid) {
        solid = createSolid(o, { space: 0.012 });
        panelSolids.set(o, solid);
      }
      solid.load();
      const src = solid.points(), points = new Float64Array(src.length);
      for (let i = 0; i < src.length; i += 3) p.fromArray(src, i).applyMatrix4(toPack).toArray(points, i);
      parts.push({ points, n: points.length, sleeve });
      return;
    }
    const { position, uv } = o.geometry.attributes;
    const count = cloth ? position.count / 2 : position.count;
    const points = new Float64Array(count * 3);
    m.multiplyMatrices(toPack, o.matrixWorld);
    let n = 0;
    for (let i = 0; i < count; i++) {
      // Only the shoulder cap goes under the arch. The forearm can
      // cross the chest in front of the webbing during a reach.
      if (sleeve && cloth && uv.getY(i) < -0.15) continue;
      p.fromBufferAttribute(position, i).applyMatrix4(m).toArray(points, n);
      n += 3;
    }
    parts.push({ points, n, sleeve });
  });
  return parts;
}

// A straight tangent from shoulder to waist bridges the hollow of the
// chest. The webbing can settle into it, especially below a lapel.
function fitChest(path, parts, shift, shoulderY, chestY) {
  const start = path[sections], end = path[sections + 1];
  path.splice(sections + 1, 0, ...[0.25, 0.5, 0.75].map(t => start.clone().lerp(end, t)));
  for (let k = sections - 4; k <= sections + 6; k++) {
    const pt = path[k];
    let front = -Infinity;
    for (const { points: p, n } of parts) {
      for (let i = 0; i < n; i += 3) {
        // Include both edges of the 34 mm strap and the 18 mm buckle.
        const inset = outside(Math.abs(p[i] - pt.x) - 0.017) + outside(Math.abs(p[i + 1] - pt.y) - 0.009);
        front = Math.max(front, p[i + 2] - shift - inset);
      }
    }
    const weight = glide(chestY - 0.065, chestY, pt.y) * (1 - glide(shoulderY + 0.08, shoulderY + 0.135, pt.y));
    pt.z = lerp(pt.z, front + 0.009, weight);
  }
}

/** Fit both straps to the current drape. Nothing is read from the previous
 * strap positions, including on a backwards seek or an abrupt change of pose. */
export function fitBackpack(figure, prop, params) {
  if (figure.garments?.resting) return null;
  const { bodyHeight: height, halfWidth, backZ } = prop.userData.info;
  const scale = figure.scale;
  const parts = samples(figure, prop);
  if (!parts.length) return null;
  let rear = Infinity;
  for (const { points: p, n, sleeve } of parts) {
    if (sleeve) continue;
    for (let i = 0; i < n; i += 3) {
      const x = Math.abs(p[i]), y = p[i + 1], z = p[i + 2];
      rear = Math.min(rear, z + outside(x - halfWidth) + outside(Math.max(-y, y - height)));
    }
  }
  const shift = Math.min(0.024, rear - backZ - PAD_GAP);
  const shoulderY = height - 0.095 * scale;
  const waistY = Math.max(height * 0.15, height - 0.38 * scale);
  const chestY = waistY + (shoulderY - waistY) * 0.47;
  const midZ = backZ + params.forwardZ * 0.46 - shift;
  const spread = clamp(params.spread, 0.088, 0.69 * figure.dims.shoulderX);
  const paths = [];

  for (const side of [-1, 1]) {
    const top = contour(), waist = contour();
    for (const { points: p, n, sleeve } of parts) {
      for (let i = 0; i < n; i += 3) {
        const x = side * p[i], y = p[i + 1], z = p[i + 2] - shift - midZ;
        const band = outside(Math.abs(x - spread) - 0.022);
        const shoulder = band + outside(shoulderY - 0.03 - y);
        if (shoulder < 0.12) top.add(y, -z, 0.0048 + WEB_GAP - shoulder);
        if (sleeve || x < -0.03) continue;
        const belt = outside(Math.max(waistY - 0.012 - y, y - chestY - 0.025));
        if (belt < 0.12) waist.add(x, z, 0.012 - belt);
      }
    }
    const path = [];
    const add = (x, y, z) => path.push(new Vector3(side * x, y, midZ + z));
    // The top and bottom stitches stay embedded in the back cushions.
    const stitchZ = backZ - 0.007 - midZ;
    add(halfWidth * 0.46, height * 0.83, stitchZ);
    for (let i = 1; i <= sections; i++) {
      const [y, z] = top.point(Math.PI * i / sections, shoulderY);
      add(spread, y, -z);
    }
    const front = Math.atan2(spread, waist.support[0]);
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      const [x, z] = waist.point(front + (Math.PI * 0.78 - front) * u, 0);
      add(x, waistY + (chestY - waistY) * (1 - u) ** 3, z);
    }
    add(halfWidth * 0.69, height * 0.17, stitchZ);
    fitChest(path, parts, shift, shoulderY, chestY);
    paths.push(path);
  }
  return { shift, paths };
}
