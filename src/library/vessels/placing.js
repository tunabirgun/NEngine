/** Stability of a filled vessel, and placement on furniture, in niches and on pedestals. */

import { placePropSafely, resolveSurface } from '../placement.js';
import { composeBody, liquidPart, tipAngle } from '../physical.js';

const DEG = Math.PI / 180;

/** Vessel bodies must resist this lean before an edge is left at its ordinary distance. */
export const STEADY_TIP = 12 * DEG;

/**
 * Overturning of a vessel with liquid at `fill` (default: what it holds now) and any stems:
 * `{ angle, mass, com, height, inset, steady }`, angles in radians.
 */
export function vesselStability(vessel, { fill, density = 998 } = {}) {
  const { info, api } = vessel.userData;
  if (!info?.inner) throw new RangeError('vesselStability: vessel must come from createVessel');
  const parts = [vessel.userData.nx.physics];
  const level = fill ?? api.liquidState?.().fill ?? 0;
  const { body } = liquidPart(info.inner, level, density);
  if (body) parts.push(body);
  if (vessel.userData.arrangement) parts.push(vessel.userData.arrangement.body);
  const all = composeBody(parts);
  const tip = tipAngle(all, info.baseHull, 0);
  return { angle: tip.angle, mass: all.mass, com: all.com, height: tip.height, inset: tip.inset, steady: tip.angle >= STEADY_TIP };
}

function heightOf(vessel) {
  let top = vessel.userData.nx.prop.localMaxY;
  const g = vessel.userData.arrangement?.group;
  if (g) top = Math.max(top, g.userData.nx.prop.localMaxY);
  return top;
}

/**
 * Seats a vessel on a tagged surface through `placePropSafely`. A vessel that tips early is set
 * further from every edge, by the distance its centre of mass would travel at `STEADY_TIP`. In
 * an enclosure (niche, bay, shelf) it must also fit below the head. Throws when it cannot.
 */
export function placeVesselSafely(vessel, surfaceRef, opts = {}) {
  const { headroom = 0.04, ...place } = opts;
  const { info } = vessel.userData;
  if (info?.rest === 'stand' || info?.rest === 'lean') throw new RangeError(`placeVesselSafely: ${vessel.name} stands on the floor in its stand or against a wall, not on furniture`);
  const steady = vesselStability(vessel);
  if (!(steady.angle > 3 * DEG)) throw new RangeError(`placeVesselSafely: ${vessel.name} cannot stand by itself (tips at ${(steady.angle / DEG).toFixed(1)} degrees)`);
  const { obj, tag } = resolveSurface(surfaceRef, opts.surfaceId ?? null);
  const bays = (obj.userData.nx?.enclosures || []).filter((e) => e.surfaceIds?.includes(tag.id) && Number.isFinite(e.maxY));
  const need = heightOf(vessel) + headroom;
  for (const bay of bays) {
    const clear = bay.maxY - tag.topY;
    if (need > clear) throw new RangeError(`placeVesselSafely: ${vessel.name} needs ${need.toFixed(2)} m but ${bay.id} is ${clear.toFixed(2)} m high`);
  }
  const extra = steady.steady ? 0 : steady.height * Math.tan(STEADY_TIP) - steady.inset;
  const inset = extra > 0 ? { insetEdge: Math.max(opts.insetEdge ?? 0, 0.085 + extra) } : {};
  return placePropSafely(vessel, surfaceRef, { ...place, ...inset });
}
