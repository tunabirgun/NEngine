import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { VESSEL_PROFILES } from '../kinematics/fluid_dynamics.js';
import { fitVesselHold, fitSaucerCradle, fitPinchGrasp, fitWrapGrasp } from './hand_grasp.js';
import { createHandFrame, HAND_JOINT_LIMITS, handShapeFromJoints, solveDigitFrame } from './hand_model.js';
import { anchorsOf } from '../library/anchors.js';

const V = (x, y, z) => new T.Vector3(x, y, z);
const _drinkFitCache = new WeakMap();

// Ergonomic grip defaults per vessel preset.
export const VESSEL_ERGONOMICS = Object.freeze({
  tumbler: Object.freeze({ gripPreset: 'cup_cradle', handleSideOffset: 0, hold: 'wrap_body' }),
  mug: Object.freeze({ gripPreset: 'handle_grip', handleSideOffset: 0.014, hold: 'handle_loop' }),
  wine_glass: Object.freeze({ gripPreset: 'cup_cradle', handleSideOffset: 0, hold: 'stem_pinch' }),
  bottle: Object.freeze({ gripPreset: 'handle_grip', handleSideOffset: 0, hold: 'wrap_body' }),
  pitcher: Object.freeze({ gripPreset: 'handle_grip', handleSideOffset: 0.018, hold: 'handle_loop' }),
});

function unitArr(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function crossArr(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function rejectArr(v, n) {
  const k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  return unitArr([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]]);
}
function basisQ(y, z) {
  const x = crossArr(y, z);
  return new T.Quaternion().setFromRotationMatrix(
    new T.Matrix4().makeBasis(V(x[0], x[1], x[2]), V(y[0], y[1], y[2]), V(z[0], z[1], z[2])),
  );
}

// The cup's lathe runs up the outside and down the inside. Stop at the
// rim so a finger cannot settle on an inner wall through the porcelain.
function outerWall(points, scaleR, scaleY) {
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (b.y <= a.y) {
      if (segments.length) break;
      continue;
    }
    const dr = (b.x - a.x) * scaleR, dh = (b.y - a.y) * scaleY;
    segments.push({ r: a.x * scaleR, h: a.y * scaleY, dr, dh, lengthSq: dr * dr + dh * dh });
  }
  const top = segments.at(-1);
  const height = top.h + top.dh;
  return (radius, y) => {
    let gap = Infinity;
    for (const s of segments) {
      const r = radius - s.r, h = y - s.h;
      const u = clamp((r * s.dr + h * s.dh) / s.lengthSq, 0, 1);
      const d = Math.hypot(r - u * s.dr, h - u * s.dh);
      if (d < Math.abs(gap)) gap = y >= 0 && y <= height && r * s.dh < h * s.dr ? -d : d;
    }
    return gap;
  };
}

// A rim-sized cylinder leaves the lower fingers off the wall. Close each
// digit independently on the taper, starting with the shared cylinder fit.
function fitTaper(figure, fit, gripY, rBot, rTop, height, outer = null) {
  const frame = createHandFrame(figure.arms[0].rig.form);
  const q = Float64Array.from(fit.shape.joints);
  if (outer) {
    // Bring the outside fingers toward each other on the short cup.
    q[5] -= 0.10;
    q[17] -= 0.10;
  }
  const { center, axis } = fit.object;
  const slope = (rTop - rBot) / height, norm = Math.hypot(1, slope);
  const scale = figure.scale * figure.dims.handScale, balls = frame.balls;
  function gap(d) {
    solveDigitFrame(q, d, frame);
    let g = Infinity;
    for (let i = 64 * d + frame.form.from[d] * 4; i < 64 * (d + 1); i += 4) {
      const x = balls[i] - center[0], y = balls[i + 1] - center[1], z = balls[i + 2] - center[2];
      const along = x * axis[0] + y * axis[1] + z * axis[2];
      const r = Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along)) * scale;
      const h = gripY + along * scale;
      const wall = (r - rBot - slope * h) / norm;
      const cap = Math.max(-h, h - height);
      g = Math.min(g, (outer ? outer(r, h) : Math.max(wall, cap)) - balls[i + 3] * scale);
    }
    return g;
  }
  const gaps = [];
  for (let d = 0; d < 5; d++) {
    // Oppose the thumb at its base so a wide rim need not force the MCP
    // to its extension limit.
    const j = d * 4;
    let lo = Math.max(HAND_JOINT_LIMITS[j][0], q[j] - 0.35);
    let hi = Math.min(HAND_JOINT_LIMITS[j][1], q[j] + 0.55);
    for (let i = 0; i < 16; i++) {
      q[j] = (lo + hi) / 2;
      if (gap(d) > 0.0005) lo = q[j];
      else hi = q[j];
    }
    q[j] = lo;
    gaps.push(gap(d));
  }
  return { ...fit, shape: handShapeFromJoints(q, fit.shape.contact), gaps: Object.freeze(gaps) };
}

// Pose evaluators use the prop's local geometry. Its current stage transform
// belongs to the last frame evaluated and must never enter the fit.
export function resolveDrinkHoldFit(figure, presetKey, profile, hold, hand, vessel = null, action = 'drink') {
  if (!figure.arms?.[hand]?.rig?.articulated) return null;
  profile ??= VESSEL_PROFILES[presetKey];
  hold ??= VESSEL_ERGONOMICS[presetKey].hold;
  const anchor = anchorsOf(vessel)?.grips?.[0];
  const at = vessel?.userData?.anchors?.grip?.position ??
    (anchor?.node === vessel && anchor ? V(...anchor.origin) : anchor?.node?.position);
  const ear = presetKey === 'mug' && vessel?.children?.find(c => c.name.endsWith('.handle') && c.geometry?.parameters?.tube);
  const body = presetKey === 'mug' && hold === 'wrap_body' && vessel?.children?.find(c => c.name.endsWith('.body'));
  const profilePoints = vessel?.userData?.info?.rimY > 0 && body?.geometry?.parameters?.points;
  const scaleR = vessel?.scale ? Math.max(vessel.scale.x, vessel.scale.z) : 1;
  const scaleY = vessel?.scale?.y ?? 1;
  const scale = figure.scale * figure.dims.handScale;
  const cup = presetKey === 'mug' && vessel?.userData?.info;
  let map = _drinkFitCache.get(figure);
  if (!map) { map = new Map(); _drinkFitCache.set(figure, map); }
  const key = [presetKey, hold, hand, action, profile.spoutLocal, profile.rBottom, profile.rTop, profile.baseOuterRadius,
    profile.rimOuterRadius, profile.yMin, profile.yMax, profile.gripY, profile.stemRadius,
    anchor?.radius, anchor?.length, at?.x, at?.y, at?.z, scaleR, scaleY, ear?.position?.x,
    ear?.position?.y, ear?.geometry?.parameters?.radius, ear?.geometry?.parameters?.tube,
    cup?.rimY, cup?.rimRadius, cup?.bodyRadius, profilePoints && body.geometry.id].join('|');
  let entry = map.get(key);
  if (entry) return entry;

  const side = hand ? 1 : -1;
  const mirror = hand ? -1 : 1;
  const wallT = 0.0055;
  const rBot = (profile.baseOuterRadius ?? (profile.rBottom + wallT)) * scaleR;
  const rTop = (profile.rimOuterRadius ?? (profile.rTop + wallT)) * scaleR;
  const H = Math.max(0.03, profile.yMax - profile.yMin);
  const rOuterAt = (y) => lerp(rBot, rTop, clamp((y - profile.yMin) / H, 0, 1));
  const hasHandle = presetKey === 'mug' || presetKey === 'pitcher';
  const effective = hold === 'saucer_two_hand' ? (hasHandle ? 'handle_loop' : 'pinch_rim') : hold;

  let gripY = profile.yMin + 0.52 * H;
  let rFit;
  const longHandle = effective === 'handle_loop' && presetKey === 'pitcher';
  const tapered = presetKey === 'tumbler' && (effective === 'wrap_body' || effective === 'base_cupped');
  const handleRadius = (longHandle ? anchor?.radius ?? 0.012 : 0.0155) * scaleR;
  const handleLength = (longHandle ? anchor?.length ?? H * 0.62 : Math.min(0.062, H * 0.62)) * scaleY;
  const radial = action === 'drink' ? [side * 0.60, 0, 0.80]
    : action === 'pour' && profile.spoutLocal ? [side, 0, 0] : unitArr([side, 0, -0.28]);
  let handleOffset = 0;

  if (effective === 'pinch_rim') {
    gripY = Math.max(profile.yMin + 0.55 * H, profile.yMax - 0.017);
    rFit = rTop + 0.0015;
  } else if (effective === 'base_cupped') {
    gripY = profile.yMin + 0.36 * H;
    rFit = Math.max(rOuterAt(gripY), rTop) + 0.0096;
  } else if (effective === 'handle_loop') {
    gripY = longHandle ? (at?.y ?? profile.gripY ?? gripY) * scaleY : Math.min(profile.yMin + 0.72 * H, 0.057);
    const bodyR = Math.max(rOuterAt(gripY), rTop);
    handleOffset = longHandle && (at?.x || at?.z) ? Math.hypot(at.x, at.z) * scaleR : bodyR + 0.038;
    rFit = bodyR;
  } else if (effective === 'stem_pinch') {
    gripY = (at?.y ?? profile.gripY ?? Math.max(0.030, profile.yMin * 0.52)) * scaleY;
    rFit = (anchor?.radius ?? profile.stemRadius ?? 0.0055) * scaleR;
  } else {
    // 'wrap_body'
    gripY = profilePoints ? Math.min(0.036 * scale, cup.rimY * 0.60 * scaleY)
      : (at?.y ?? profile.gripY ?? gripY) * scaleY;
    rFit = hasHandle ? (cup?.rimRadius ? cup.rimRadius * scaleR : rTop)
      : anchor?.radius ? anchor.radius * scaleR : presetKey === 'bottle' ? rBot : rOuterAt(gripY / scaleY);
  }

  // A tall pitcher's vertical bar takes the whole hand. Only a small ear
  // needs the shorter hook with the lower fingers tucked beneath it.
  let fit;
  if (longHandle) {
    const wrap = fitWrapGrasp(handleRadius, { figure, scale, half: handleLength / 2 });
    fit = { ...wrap, vesselAxis: wrap.grip.along, toPalm: wrap.grip.palm };
  } else if (ear && effective === 'handle_loop') {
    // This small porcelain loop admits only a fingertip. Pinch its upper
    // arc between the index and thumb, lifting the other fingers clear.
    const { radius, tube } = ear.geometry.parameters;
    const width = tube * scaleR * 2;
    const pinch = fitPinchGrasp({ figure, scale, thickness: width, size: [width, 2 * width] });
    const x = V(...pinch.object.normal).negate();
    const y = V(...pinch.object.across).negate().applyAxisAngle(x, 0.88);
    fit = { ...pinch, vesselAxis: y.toArray(), toPalm: x.cross(y).toArray() };
    handleOffset = (ear.position.x + radius * Math.cos(0.70)) * scaleR;
    gripY = (ear.position.y + radius * Math.sin(0.70)) * scaleY;
  } else {
    fit = fitVesselHold({
      hold, figure, scale,
      radius: tapered ? rTop : rFit,
      rimRadius: rTop + 0.0022,
      half: profilePoints ? 0.05 : tapered ? profile.yMax * scaleY / 2 : Math.min(0.065, H * 0.46) * scaleY,
      tilt: profilePoints ? -6 : tapered || effective === 'base_cupped' ? 14 : undefined,
      hasHandle, handleRadius, handleLength,
      bodyRadius: Math.max(rOuterAt(gripY), rTop),
      handleOffset,
      stemRadius: rFit,
    });
    if (profilePoints) {
      // Raise the heel of the palm above the saucer. Fit the fingers to
      // the wall in this same frame so the thumb stays below the rim.
      const bank = 0.44;
      const axis = V(...fit.vesselAxis).multiplyScalar(Math.cos(bank))
        .addScaledVector(V(...fit.toPalm), Math.sin(bank)).toArray();
      fit = { ...fit, vesselAxis: axis, object: { ...fit.object, axis } };
      fit = fitTaper(figure, fit, gripY, rBot, rTop, cup.rimY * scaleY, outerWall(profilePoints, scaleR, scaleY));
    } else if (tapered) fit = fitTaper(figure, fit, gripY, rBot, rTop, profile.yMax * scaleY);
  }

  // Hand basis inside canonical grip frame: vesselAxis -> vessel +Y, toPalm -> radial toward palm.
  const ay = unitArr([fit.vesselAxis[0] * mirror, fit.vesselAxis[1], fit.vesselAxis[2]]);
  const az = rejectArr([fit.toPalm[0] * mirror, fit.toPalm[1], fit.toPalm[2]], ay);
  const qHandInGrip = basisQ(ay, az).invert();
  const inVessel = basisQ([0, 1, 0], radial);
  const qHandInVessel = inVessel.multiply(qHandInGrip);

  entry = Object.freeze({
    hold,
    effective,
    fit,
    shape: fit.shape,
    gripLocal: Object.freeze([radial[0] * handleOffset, gripY, radial[2] * handleOffset]),
    handleOffset, qHandInGrip,
    handleYaw: effective === 'handle_loop'
      ? Math.atan2(-radial[2], radial[0]) + (longHandle && at ? Math.atan2(at.z, at.x) : 0) : 0,
    qHandInVessel,
    gaps: fit.gaps,
  });
  map.set(key, entry);
  return entry;
}

export function resolveSaucerCradleFit(figure, hand, saucerR = 0.056, saucerRimY = 0.0135, saucerWellY = 0.0045) {
  let map = _drinkFitCache.get(figure);
  if (!map) { map = new Map(); _drinkFitCache.set(figure, map); }
  const key = `saucer|${hand}|${saucerR}|${saucerRimY}|${saucerWellY}`;
  let entry = map.get(key);
  if (entry) return entry;

  const side = hand ? 1 : -1;
  const mirror = hand ? -1 : 1;
  const fit = fitSaucerCradle({ figure, scale: figure.scale * figure.dims.handScale,
    radius: saucerR, rimHeight: saucerRimY, wellHeight: saucerWellY });
  const ay = unitArr([fit.axis[0] * mirror, fit.axis[1], fit.axis[2]]);
  const az = rejectArr([fit.toPalm[0] * mirror, fit.toPalm[1], fit.toPalm[2]], ay);
  const inHand = basisQ(ay, az);
  // Saucer held on its near-front rim edge toward the supporting hand (`otherSide`), clear of any cup handle.
  const radial = unitArr([side * 0.42, 0, -0.91]);
  const inSaucer = basisQ([0, 1, 0], radial);
  const qHandInSaucer = inSaucer.clone().multiply(inHand.clone().invert());
  const holdR = saucerR * 0.99;
  const edgeLocal = Object.freeze([radial[0] * holdR, saucerRimY - 0.0035, radial[2] * holdR]);

  entry = Object.freeze({
    fit,
    shape: fit.shape,
    edgeLocal,
    qHandInSaucer,
    gaps: fit.gaps,
  });
  map.set(key, entry);
  return entry;
}
