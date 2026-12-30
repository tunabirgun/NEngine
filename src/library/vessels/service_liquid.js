import { clearTea } from '../../characters/tea_liquid.js';
import { drinkProfile } from '../../characters/sip_plan.js';
import { clamp } from '../../core/math.js';
import { vesselInnerRadiusAt } from '../../kinematics/fluid_dynamics.js';
import { uid } from '../common.js';
import { FLUID_APPEARANCE } from './beverages.js';
import { createLiquidBody } from './liquid.js';

/** Give a profiled liquid body the same seek and volume contract as the frustum visual. */
export function createProfileLiquid(K, parent, opts) {
  const { profile, fluid = 'water', material, fill = 0.65 } = opts;
  const { capacityMl, brim, limit } = drinkProfile(profile);
  const name = uid('FluidVisual', opts.name);
  const group = K.dynamic(parent, name);
  Object.assign(group.userData, { nxNoBake: true, nxNoCollide: true });
  const look = FLUID_APPEARANCE[fluid] ?? FLUID_APPEARANCE.water;
  const body = createLiquidBody(K, group, profile.inner, {
    name: name + '.mesh', fluid, fill,
    material: material ?? K.mat(look.color, look.roughness, look.metalness, {
      transparent: look.transparent, opacity: look.opacity, depthWrite: !look.transparent,
    }),
  });
  const { mesh } = body;
  const tea = !material && fluid === 'tea' ? clearTea(mesh, {
    wall: y => vesselInnerRadiusAt(profile, y), floor: profile.yMin, high: profile.yMax,
    glow: opts.glow, strength: opts.strength,
  }) : null;
  const normal = K.V();
  const state = { capacityMl, fluid, fill: 0 };

  function setState(next = {}) {
    const { tiltX = 0, tiltZ = 0, time = 0 } = next;
    const amount = next.volumeMl == null ? next.fill ?? state.fill : next.volumeMl / capacityMl;
    if (![amount, tiltX, tiltZ, time].every(Number.isFinite)) {
      throw new RangeError('Fluid visual state requires finite fill, tiltX, tiltZ and time');
    }
    const shown = clamp(amount);
    const sx = Math.tan(clamp(tiltZ, -limit, limit)), sz = -Math.tan(clamp(tiltX, -limit, limit));
    const slope = Math.hypot(sx, sz);
    // The action owns the volume ledger. Cap the slope at the first spill,
    // keeping the small render clearance out of the physical capacity.
    const angle = shown && slope ? Math.min(brim(shown), Math.atan(slope)) : 0;
    const scale = slope ? Math.tan(angle) / slope : 0;
    normal.set(-sx * scale, 1, -sz * scale).normalize();
    const surface = body.setUp(shown || 0.04, normal.x, normal.y, normal.z, time);
    mesh.visible = shown > 0;
    tea?.setSurface(surface.height, normal);
    return Object.assign(state, { fill: shown, volumeMl: shown * capacityMl, visible: mesh.visible,
      level: surface.height, surfaceTilt: surface.tilt, headDepth: surface.headDepth, tiltX, tiltZ, time });
  }

  setState({ fill, volumeMl: opts.volumeMl });
  const getState = () => ({ ...state });
  Object.assign(group.userData, { mesh, profile, api: { setState, getState } });
  return Object.assign(group, { mesh, profile, fluid, initialVolumeMl: state.volumeMl, setState, getState });
}
