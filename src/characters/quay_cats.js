/** Absolute seconds, metres in the waterfront bank's local frame. */
import * as T from '../core/three.js';
import { glide, hash01, held, lerp, tau, wrapAngle } from '../core/math.js';
import { rootPoint } from './motions.js';
import {
  blendPetPose, createCat, planPetWalk, posePetCurlSleep, posePetIdle, posePetSit, posePetStretch,
} from './pets.js';

const coping = 0.0875;

// The common seated pose plants the front paws and tucks the rear pair.
const settle = posePetSit;

function bow(cat, root, t) {
  const p = posePetStretch(cat, root, 0.67*held(0.32, 3.72, 1.16, t));
  // Reach one paw at a time, then step back under the rising chest.
  for (let i = 2; i < 4; i++) {
    const side = i === 2 ? -1 : 1;
    const reach = held(0.63 + side*0.18, 3.44 - side*0.18, 0.36, t);
    const lift = 0.022 * Math.sin(Math.PI*reach);
    const foot = p.feet[i];
    foot.pos = rootPoint(root, side*cat.dims.shoulderX, lift, cat.dims.bodyLen*(0.5+0.32*reach));
    foot.planted = lift < 1e-8;
    foot.contact = foot.planted ? 1 : 0;
  }
  return p;
}

function promenade(cat, fps) {
  const walk = planCatWalk(cat, {
    fps, startFrame: 4.2*fps, endFrame: 17.8*fps, liftRatio: 0.112,
    waypoints: [[-46.78, coping, -0.696], [-40.86, coping, -0.696]],
  });
  const start = walk.startPose().root, end = walk.endPose().root;
  return t => {
    const sit = glide(18.45, 19.87, t);
    const base = t < 4.2 ? bow(cat, start, t) : t < 17.8 ? walk.pose(t*fps) : settle(cat, end, sit);
    const p = posePetIdle(cat, base, 'calm', t, { amp: 0.3, gazeStabilize: 0 });
    // Look down at the water, then turn toward a sound over the left shoulder.
    const glance = held(18.1, 24.8, 1.35, t) + held(39, 46, 1.2, t);
    const turn = held(29, 32.4, 0.69, t) + held(51.4, 56, 0.86, t);
    p.neck.yaw += 0.45*turn - 0.5*glance;
    p.head.yaw += 0.61*turn - 0.73*glance;
    p.head.pitch += 0.31*glance - 0.13*turn;
    p.ears.left.yaw += 0.42*turn;
    p.tail[2].pitch += 0.43*held(4.1, 17.6, 1.7, t);
    if (t > 4.2 && t < 17.8) strideTail(p, walk, t*fps, 0.35);
    swingTail(cat, p, t, { sweep: 0.85*sit, flick: lerp(0.25, 0.75, sit), slot: 6.3, span: 3.3 });
    cat.applyPose(p);
  };
}

function watch(cat, bank, t) {
  const root = { x: -31.16, y: coping, z: -0.32, yaw: -0.4 };
  const sit = held(5.4, 32.2, 1.36, t) + glide(46.3, 47.76, t);
  const base = settle(cat, root, sit);
  // Follow the western orbit in quay_gulls with a short visual response delay.
  const a = 0.55*(t-0.13) + 2.1;
  const target = [-43.5 + 9.2*Math.cos(a), 10.8 + 2.1*Math.sin(0.79*a+2.1) - bank.position.y,
    35 + 19*Math.sin(a)];
  const focus = posePetIdle(cat, base, 'alert', t, { amp: 0.42, lookAt: target });
  const pause = held(11.3, 17.2, 0.94, t) + held(31.4, 38, 1.28, t) + held(49, 55, 0.87, t);
  const p = blendPetPose(focus, posePetIdle(cat, base, 'calm', t,
    { amp: 0.25, lookAt: [-29.1, -0.7, 1.85] }), pause);
  p.head.roll += 0.14*held(12.8, 15, 0.48, t);
  // Short, quick beats of the tip while a gull holds its attention.
  p.tail[2].yaw += 0.34*Math.sin(6.4*t)*held(32.2, 34.3, 0.43, t);
  swingTail(cat, p, t, { sweep: 0.7*sit, flick: 1, slot: 4.6, span: 2.3 });
  cat.applyPose(p);
}

const britishWashes = [
  { from: 3, to: 10.8, side: -1, wipes: [6.4, 7.7] },
  { from: 25.7, to: 32, side: 1, wipes: [28.9] },
  { from: 43, to: 51, side: -1, wipes: [46, 47.3, 48.5] },
];
function wash(cat, t, drowse) {
  const root = { x: 5.25, y: 0, z: -16.3, yaw: -0.67 };
  const bout = britishWashes.find(w => t < w.to + 1) ?? britishWashes.at(-1);
  const busy = held(bout.from - 0.6, bout.to + 0.6, 1.1, t);
  const p = seated(cat, root, 1, t, 'sleepy', { amp: 0.42, gazeStabilize: 0 },
    { sweep: 0.6*(1 - 0.85*busy)*(1 - 0.7*drowse), flick: 0.8*(1 - 0.6*busy), slot: 7.4, span: 3.7 });
  p.neck.pitch += 0.32*drowse;
  p.head.pitch += 0.21*drowse;
  p.ears.right.roll += 0.22*drowse;
  p.ears.left.roll -= 0.22*drowse;
  washFace(cat, p, t, bout);
}

export function createQuayCats(K, bank, { fps = 60 } = {}) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('Expected positive finite fps');
  const angora = createCat(K, bank, { variant: 'turkish_angora', name: 'İpek' });
  const van = createCat(K, bank, { variant: 'turkish_van', name: 'Tarçın' });
  const british = createCat(K, bank, { variant: 'british_shorthair', name: 'Duman' });
  const cats = [angora, van, british];
  const stroll = promenade(angora, fps);
  function update(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite time in seconds');
    const drowse = held(13, 24, 3.2, t) + glide(53, 59, t);
    stroll(t);
    watch(van, bank, t);
    wash(british, t, drowse);
  }
  update(0);
  return { cats, update };
}

/** A cat's stride is longer than the walk planner's default reach allows. */
function planCatWalk(cat, options) {
  const reach = { ...cat, dims: { ...cat.dims, legReach: 1.5*cat.dims.legReach } };
  const plan = planPetWalk(reach, { cruise: 0.16, ...options });
  const { pawLen } = cat.dims;
  return { ...plan, pose(frame) {
    const p = plan.pose(frame);
    p.feet.forEach((f, i) => {
      const swing = plan.windows[i].find(([a, b]) => frame > a && frame < b);
      if (!swing) return;
      // The heel peels off first and the toes leave last. The paw levels out
      // and lands on the pads with the toes slightly raised.
      const v = (frame - swing[0])/(swing[1] - swing[0]);
      const rise = Math.max(0, f.pos[1] - p.root.y);
      const bend = (most, length) => Math.asin(most*rise/(rise + most*length));
      f.pitch = bend(0.62, 0.6*pawLen)*(1 - glide(0.24, 0.63, v)) - bend(0.17, 0.4*pawLen)*glide(0.55, 0.86, v);
    });
    return p;
  } };
}

/** One slow movement in some stretches of time and rest in the others. */
function spell(cat, t, slot, span, salt, chance = 0.72) {
  const n = Math.floor(t/slot), key = 31*n + salt;
  if (hash01(cat.name, key) > chance) return 0;
  const u = (t - n*slot - (slot - span)*hash01(cat.name, key + 401))/span;
  return (0.6 + 0.4*hash01(cat.name, key + 877))*glide(0, 0.44, u)*(1 - glide(0.53, 1, u));
}

/** The tail swings against the hips once in every stride. */
function strideTail(p, plan, frame, amount = 1) {
  const u = (frame - plan.startFrame)/(plan.endFrame - plan.startFrame);
  for (let i = 0; i < 3; i++) {
    p.tail[i].yaw += amount*(0.11 + 0.075*i)*held(0, 1, 0.16, u)*Math.sin(tau*u*(plan.numCycles + 1) - 0.4 - 0.75*i);
  }
}

/** Sweeps start at the root and run out along the tail. Flicks stay in the tip. */
function swingTail(cat, p, t, { sweep = 0, flick = 0, slot = 5.7, span = 2.9 } = {}) {
  [0.37, 0.53, 0.61].forEach((width, i) => {
    p.tail[i].yaw -= width*sweep*spell(cat, t - 0.17*i, slot, span, 7);
  });
  const tip = flick*spell(cat, t, 0.71*slot, 0.44*span, 53)*Math.sin(1.62*tau*t);
  p.tail[1].yaw += 0.09*tip;
  p.tail[2].yaw += 0.41*tip;
}

/** Seated idle. The tail has its own rhythm, separate from the breathing. */
function seated(cat, root, u, t, preset, options, tail) {
  const base = posePetSit(cat, root, u);
  const p = posePetIdle(cat, base, preset, t, options);
  p.tail = base.tail;
  const sway = u*Math.sin(0.39*t + tau*hash01(cat.name, 5));
  p.body.dx += 0.004*sway;
  p.body.roll += 0.011*sway;
  swingTail(cat, p, t, tail);
  return p;
}

/** Point and outward normal on the furred head, in the head's own frame. */
function headSkin(cat, turn, y) {
  const r = 1.12*cat.spec.headR, s = Math.sin(turn), c = Math.cos(turn);
  // Below the nose the drawn muzzle runs back to the chin in a straight line.
  const z = lerp(0.035 + 1.09*(1 - 0.55*(y + 0.1)**2)*c, 1.27 + 0.45*y, glide(0.71, 1, c));
  return {
    point: new T.Vector3(1.03*(1 - 0.58*(y - 0.05)**2)*s, y, z).multiplyScalar(r),
    normal: new T.Vector3(s, 0.9*y, c).normalize(),
  };
}

const stroke = u => glide(0, 0.5, u)*(1 - glide(0.54, 1.18, u));

/**
 * Wash the face with one forepaw. The tongue passes over the raised paw, then
 * the paw draws forward over the cheek. `wipes` holds the start of each pass.
 */
function washFace(cat, p, t, { from, to, side, wipes }) {
  const lift = held(from, to, 1.05, t), lean = held(from - 0.42, to + 0.47, 0.9, t);
  const wipe = wipes.reduce((sum, at) => sum + stroke(t - at), 0);
  const lick = lift*Math.max(0, 1 - 1.6*wipe)*Math.sin(tau*1.69*t + 0.38*Math.sin(2.4*t));
  p.body.dx -= side*0.014*lean;
  p.neck.yaw += side*0.13*lift;
  p.head.yaw += side*0.1*lift;
  p.neck.pitch += 0.38*lift + 0.035*lick;
  p.head.pitch += 0.27*lift + 0.13*wipe + 0.06*lick;
  p.head.roll -= side*(0.07*lift + 0.21*wipe);
  p.ears[side < 0 ? 'right' : 'left'].pitch -= 0.23*wipe;
  // The tail reaches out a little as a prop while three paws carry the weight.
  p.tail[0].yaw -= 0.16*lean;
  p.tail[1].yaw -= 0.27*lean;
  cat.applyPose(p);
  if (!lift) return;

  const { pawH, pawR, pawLen } = cat.dims, { parent } = cat.root;
  // The head nods and the paw stays, so the contact slides along the fur.
  const { point, normal } = headSkin(cat, side*1.17*wipe, lerp(-0.35, 0.18, wipe) + 0.055*lick);
  const forward = cat.stagePoint(cat.head).negate().add(parent.worldToLocal(cat.head.localToWorld(new T.Vector3(0, 0, 1))));
  const tip = parent.worldToLocal(cat.head.localToWorld(
    point.addScaledVector(normal, 0.001 + 0.021*wipe*(1 - wipe))));
  // The tongue meets the top of the paw. The cheek meets the inside of the paw.
  // The wrist turns with the muzzle, which also looks about while washing.
  const pitch = lerp(-1.02, -1.24, wipe), foot = p.feet[side < 0 ? 2 : 3];
  const turn = wrapAngle(Math.atan2(forward.x, forward.z) - p.root.yaw)*(1 - wipe);
  const pad = new T.Vector3(-side*pawR*wipe, pawH*lerp(1.25, 0.7, wipe), pawLen*lerp(0.33, 0.35, wipe))
    .applyEuler(new T.Euler(pitch, p.root.yaw + turn, 0, 'YXZ'));
  tip.sub(pad).toArray().forEach((v, i) => { foot.pos[i] = lerp(foot.pos[i], v, lift); });
  foot.pitch = pitch*lift;
  foot.yaw = p.root.yaw + turn*lift;
  foot.planted = false;
  foot.contact = 0;
  cat.applyPose(p);
}

function terraceTabby(cat) {
  const root = { x: -13.61, y: 0, z: -13.638, yaw: Math.PI };
  const washes = [
    { from: 4.7, to: 16.6, side: 1, wipes: [8.1, 9.36, 10.6, 13.2, 14.4] },
    { from: 37.1, to: 47.9, side: -1, wipes: [40.7, 41.9, 44.8, 46.02] },
  ];
  return t => {
    const wash = washes[t < 27 ? 0 : 1], busy = held(wash.from - 0.6, wash.to + 0.6, 1.1, t);
    const p = seated(cat, root, 1, t, 'calm', { amp: lerp(0.9, 0.22, busy) },
      { sweep: 1 - 0.85*busy, flick: 1 - 0.7*busy });
    washFace(cat, p, t, wash);
  };
}

function terraceGinger(cat, fps) {
  const corner = [-30.19, -13.22];
  const first = planCatWalk(cat, { fps, startFrame: Math.round(18*fps), endFrame: Math.round(25.6*fps),
    waypoints: [[-34.14, -12.39], [-32.45, -12.81], corner] });
  const second = planCatWalk(cat, { fps, startFrame: Math.round(28.6*fps), endFrame: Math.round(33.6*fps),
    startYaw: first.endPose().root.yaw, waypoints: [corner, [-28.05, -13.46]] });
  const start = first.startPose().root, nest = second.endPose().root;
  const wash = { from: 43.4, to: 54.6, side: 1, wipes: [46.9, 48.1, 49.34, 52.3] };
  return t => {
    const frame = t*fps, walking = frame > first.startFrame && frame < second.endFrame;
    if (!walking) {
      const waiting = frame <= first.startFrame;
      const sit = waiting ? 1 - glide(16.1, 17.6, t) : glide(34, 35.4, t);
      const busy = held(wash.from - 0.6, wash.to + 0.6, 1.1, t);
      // Look up at whoever is talking about it, first one woman, then the other.
      const heard = held(35.3, 41.4, 0.9, t), other = glide(37.9, 38.8, t);
      const root = waiting ? start : nest, tail = { sweep: sit*(1 - 0.85*busy), flick: 1 - 0.7*busy, slot: 5.1 };
      const calm = seated(cat, root, sit, t, 'alert', { amp: lerp(0.7, 0.2, busy) }, tail);
      const p = heard ? blendPetPose(calm, seated(cat, root, sit, t, 'alert', { amp: 0.7,
        lookAt: [lerp(-28.66, -27.78, other), 1.46, lerp(-12.65, -12.29, other)] }, tail), heard) : calm;
      if (!waiting) raiseTail(p, 1 - glide(33.7, 34.9, t));
      washFace(cat, p, t, wash);
      return;
    }
    const plan = frame < second.startFrame ? first : second;
    const step = plan.pose(Math.min(frame, plan.endFrame));
    const base = cat.restPose(step.root);
    // Keep the standing rhythm at either end of the walk. Crossfade the
    // two tip gestures, since changing a slot mid-flick would reset its phase.
    const moving = held(first.startFrame/fps, second.endFrame/fps, 0.39, t);
    const p = posePetIdle(cat, step, 'alert', t, { amp: lerp(0.7, 0.5, moving) });
    // The fishmonger calls. It stops, listens, smells the ground and goes on.
    const listen = held(25.3, 27.2, 0.62, t), sniff = held(26.7, 28.7, 0.71, t);
    p.neck.yaw += 0.16*listen;
    p.head.yaw += 0.2*listen;
    p.neck.pitch += 0.9*sniff - 0.12*listen;
    p.head.pitch += (0.37 + 0.022*Math.sin(tau*3.3*t))*sniff;
    p.head.yaw += 0.13*sniff*Math.sin(2.9*t);
    p.body.pitch += 0.29*sniff;
    p.ears.left.pitch += 0.12*listen;
    p.ears.right.pitch += 0.12*listen;

    p.tail = base.tail;
    strideTail(p, plan, frame);
    swingTail(cat, p, t, { flick: 0.8*moving });
    if (moving < 1) swingTail(cat, p, t, { flick: 1 - moving, slot: 5.1 });
    raiseTail(p, 0.34*glide(18, 19.4, t)*(1 - glide(26.6, 27.5, t)) + glide(28.5, 30.1, t));
    cat.applyPose(p);
  };
}

/** Upright with a hooked tip, as a cat comes up to people it knows. */
function raiseTail(p, up) {
  p.tail[0].pitch += 0.78*up;
  p.tail[1].pitch += 0.17*up;
  p.tail[2].pitch -= 0.52*up;
}

function terraceSleeper(cat) {
  const root = { x: -36.14, y: 0, z: -16.67, yaw: 0.44 };
  return t => {
    const p = posePetCurlSleep(cat, root, t);
    p.ears = posePetIdle(cat, p, 'sleepy', t, { amp: 0.6 }).ears;
    // Chin down beside the forepaw, tail laid along the ground round the haunch.
    const stir = held(26.1, 30.7, 1.4, t);
    Object.assign(p.neck, { pitch: 1.2, yaw: 0.65 });
    Object.assign(p.head, { pitch: -0.4, yaw: 0.65, roll: -0.25 });
    [[-0.829, -0.645], [-0.265, -1.349], [-0.369, -0.769]].forEach(([pitch, yaw], i) =>
      Object.assign(p.tail[i], { pitch, yaw }));
    // It half wakes at the fishmonger's call and lies down again.
    p.neck.pitch -= 0.52*stir;
    p.head.pitch -= 0.12*stir;
    p.head.roll += 0.1*stir;
    // Only the end of the tail moves, slowly and rarely.
    const tip = spell(cat, t, 8.7, 3.4, 53, 0.8);
    p.tail[1].yaw += 0.07*tip;
    p.tail[2].yaw += 0.36*tip;
    cat.applyPose(p);
  };
}

/** Three cats of the restaurant terrace. Returns an update for each, in this order. */
export function restaurantCatMotions(tabby, ginger, black, fps = 60) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('Expected positive finite fps');
  return [terraceTabby(tabby), terraceGinger(ginger, fps), terraceSleeper(black)];
}
