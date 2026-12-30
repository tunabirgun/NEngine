/** A case travels between two covered stops on the gas-lit street. */
import { core, characters as C, library as L } from '../src/index.js';

const { DEG, THREE: T } = core;
const startX = -0.85, endX = 2.04, lane = 0.62, reach = 0.17, yaw = 62 * DEG;

function attendant(K, parent, name, shirt, hair, wardrobe = {}) {
  return C.createFigure(K, parent, {
    name, height: 1.72, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed',
    coat: 'shirt', garments: 'continuous', shirtMat: K.mat(shirt, 0.87, 0),
    trouserMat: K.mat('#343743', 0.92, 0), hair, hairColor: '#392921',
    footwear: { kind: 'derby', color: '#422F24' },
    ...wardrobe,
  });
}

// The same two grip frames serve both a set-down and its reverse, the pick-up.
function exchange(K, box, customer, clerk, topY) {
  const giver = customer.restPose({ x: -0.46, y: 0, z: 0, yaw: 76 * DEG });
  // Keep the receiving hand ready near the waistcoat as the porter arrives.
  const away = [-0.19, 1.10, 0.22];
  giver.hands[0] = { ...giver.hands[0], pos: [-0.19, giver.hips.dy + 0.1, 0.22] };
  const taker = clerk.restPose({ x: 0.46, y: 0, z: 0, yaw: -76 * DEG });
  return C.planHandover({
    prop: box, start: 1, shared: 0.18,
    giver: { figure: customer, hand: 0, grip: 'spineEdge', base: giver, away },
    taker: { figure: clerk, hand: 1, grip: 'foreEdge', base: taker, away: taker.hands[1].pos },
    lay: { position: [reach, topY, lane], quaternion: new T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), yaw) },
  });
}

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = 60 } = {}) {
  const own = core.createTheme(theme, { id: 'street_service', outline: { opacity: 0.18, widthPx1080: 1.25 } });
  const K = core.createAtelier(own), root = K.group();
  root.name = 'street_service';
  const stops = [startX - 0.21, endX - 0.36].map(x => L.createStreetShelter(K, root, { x, z: 0.47 }));
  const shelters = stops.map(stop => stop.userData.api.rainRoof());
  const street = L.createGasLitStreetSetting(K, root, { shelters });
  const env = street.userData.api.createEnvironment({
    weatherTimeline: { preset: 'steady_rain', wind: 0.14, rain: 12, fogBanks: 0.1 },
    site: { sunElevation: -2.1 }, ev: 0.25,
  });
  const surfaces = core.createSurfaceWeather({ shelters });
  for (const stop of stops) surfaces.apply(stop);
  const drains = L.createDrips(K, root, {
    points: stops.map(stop => [stop.position.x + 0.965, 0.046, stop.position.z - 0.872]), interval: 0.29,
  });
  const trolley = L.createServiceTrolley(K, root, { x: startX, z: lane });
  const west = K.anchor(root, 'Dispatch', startX - reach, 0, 0);
  const east = K.anchor(root, 'Delivery', endX - reach, 0, 0);
  const loader = attendant(K, west, 'Sender', '#AF6948', 'cropped', { apron: true });
  const clerk = attendant(K, east, 'Clerk', '#8EA8A4', 'bun', { hairColor: '#603A29' });
  const customer = attendant(K, east, 'Customer', '#D7BF94', 'swept', {
    coat: 'waistcoat', coatMat: K.mat('#6F4034', 0.76, 0), glasses: true,
  });
  const porter = attendant(K, root, 'Porter', '#547590', 'cropped', { height: 1.75, hat: 'flatcap' });
  const box = L.createLiddedBox(K, east, { name: 'Case', held: true });
  const { topY } = trolley.userData.info;
  const handover = exchange(K, box, customer, clerk, topY);
  const begin = handover.events.let + 0.06;
  // Allow the last edge of the case to settle without speeding up the fingers.
  const ramp = 0.46, slow = 0.56, added = ramp * slow / 2;
  const settle = handover.events.laid - begin + added;
  const depart = handover.duration - begin + 2 * added;
  const arrive = depart + 4.2, lift = arrive + depart - settle;
  const seconds = arrive + depart + begin;
  const totalFrames = Math.ceil(seconds * fps);
  const { width: w, depth } = box.userData.info;
  const plan = C.planSupportTransfer({
    prop: box, support: trolley, settle, depart, arrive, lift, yaw,
    footprint: { width: w, depth, comHeight: box.userData.nx.prop.com[1] },
  });
  const distance = endX - startX;
  const push = C.planTrolleyPush(porter, trolley, { distance, depart, arrive, fps });
  const { travel } = push;
  const loadPose = C.createPoseBuffer(), liftPose = C.createPoseBuffer();
  const offset = K.V(), axis = K.V(), turn = new T.Quaternion(), wrist = new T.Quaternion();
  function carry(figure, base, time = handover.duration) {
    const pose = C.clonePoseInto(figure === loader ? loadPose : liftPose, base);
    const hand = pose.hands[1];
    const t = time - handover.events.laid, g = core.glide;
    // Keep the shoes planted. Shift the shoulders with the load so the elbow
    // clears the apron without forcing the wrist sideways at the exchange.
    const sharing = g(-3.62, -2.94, t) * (1 - g(-1.26, -0.58, t));
    const tipping = g(-1.23, -0.62, t) * (1 - g(-0.50, 0.11, t));
    const releasing = g(-0.20, 0.025, t) * (1 - g(0.68, 0.99, t));
    const idle = 1 - g(-3.64, -2.82, t) + g(0.35, 1.18, t);
    const shift = 0.113 * sharing + 0.042 * g(-0.17, 0.08, t) * (1 - g(0.43, 0.63, t));
    pose.root.z -= shift;
    pose.feet[0].pos[2] -= 0.05;
    pose.feet[1].pos[2] -= 0.05;
    pose.hands[0].pos[2] -= shift;
    hand.swivel += 0.46 * idle + 0.025 * sharing + 0.22 * tipping + 0.129 * releasing;
    pose.hands[0].swivel += 0.24;
    // The palm follows the bottom as the case tips. Withdraw along the case's
    // local X axis, then lift the fingers clear of the deck on the way back.
    const contact = g(handover.events.taken - 0.5, handover.events.taken, time) * (1 - g(0.03, 0.2, t));
    if (contact > 0 || sharing > 0) {
      const out = 0.007 * (1 - g(-1, -0.70, t)) + 0.020 * g(-0.30, -0.08, t);
      offset.set(out * contact - 0.004 * sharing, -0.001 * (contact + sharing), 0).applyQuaternion(box.quaternion);
      hand.pos[0] += offset.x;
      hand.pos[1] += offset.y;
      hand.pos[2] += offset.z;
      const angle = 0.145 * g(-1.18, -0.55, t) * (1 - g(-0.48, -0.305, t));
      if (angle && hand.quat) {
        turn.setFromAxisAngle(axis.set(0, 0, 1).applyQuaternion(box.quaternion), angle);
        wrist.fromArray(hand.quat).premultiply(turn).toArray(hand.quat);
      }
      if (sharing && hand.quat) {
        turn.setFromAxisAngle(axis.set(0, 1, 0).applyQuaternion(box.quaternion), 0.135 * sharing);
        wrist.fromArray(hand.quat).premultiply(turn).toArray(hand.quat);
      }
    }
    hand.pos[1] += 0.043 * g(0.24, 0.60, t) * (1 - g(0.73, 1, t));
    // Ease out of the reach before the arm reaches full extension.
    hand.pos[1] += 0.010 * g(0.94, 1.31, time) * (1 - g(1.35, 1.76, time));
    figure.applyPose(pose);
  }
  // The exchange solver reuses its finger buffers. Own both stationary hand shapes.
  const resting = C.clonePoseInto(C.createPoseBuffer(), handover.pose('taker', handover.duration));
  const waiting = C.clonePoseInto(C.createPoseBuffer(), handover.pose('giver', handover.duration));
  const atSide = customer.restPose(waiting.root).hands[0].pos;
  const ready = C.createPoseBuffer();
  function receiveAt(t, base) {
    const pose = C.clonePoseInto(ready, base);
    const u = core.glide(arrive + 0.10, arrive + 1.35, t);
    const p = pose.hands[0].pos;
    for (let j = 0; j < 3; j++) p[j] = atSide[j] + (p[j] - atSide[j]) * u;
    p[0] += 0.09 * Math.sin(Math.PI * u);
    p[2] += 0.04 * Math.sin(Math.PI * u);
    customer.applyPose(pose);
  }
  // Let each station settle into the same pose used at the start of the reach.
  function waitAt(figure, base, seed) {
    const buffer = C.createPoseBuffer();
    return (t, weight) => {
      const pose = C.clonePoseInto(buffer, base);
      pose.spine.pitch += weight * 0.012 * Math.sin(1.7 * t + seed);
      pose.head.yaw += weight * 0.12 * Math.sin(0.9 * t + seed);
      pose.head.pitch += weight * (0.09 + 0.045 * Math.sin(t + seed));
      if (figure === customer) receiveAt(t, pose);
      else carry(figure, pose);
    };
  }
  const senderIdle = waitAt(loader, resting, 0);
  const clerkIdle = waitAt(clerk, resting, 2);
  const customerIdle = waitAt(customer, waiting, 4);
  const wet = core.createSurfaceWeather();
  wet.apply(trolley);
  wet.apply(box);
  const damp = env.weather.wetnessAlong(t => surfaces.exposureAt(startX + travel(t), topY, lane));

  // Ease the last edge of the case onto the deck. The two contact times and the
  // active hand stay in sync in both directions.
  function contactTime(offset) {
    const u = Math.min(1, Math.abs(offset) / ramp);
    const delay = slow * ramp * (u - u ** 3 + 0.5 * u ** 4);
    return handover.events.laid + offset - Math.sign(offset) * delay;
  }

  function pose(t) {
    push.apply(t);
    if (t < depart) {
      // The dispatch clerk finishes the carry at the west stop in the same local frame.
      const time = contactTime(t - settle);
      handover.apply(time);
      carry(loader, clerk.pose, time);
      box.position.x -= distance;
    } else senderIdle(t, core.glide(depart, depart + 0.8, t));
    if (t <= arrive) {
      const amount = 1 - core.glide(arrive - 0.8, arrive, t);
      clerkIdle(t, amount);
      customerIdle(t, amount);
    } else {
      const time = contactTime(lift - t);
      handover.apply(time);
      carry(clerk, clerk.pose, time);
      if (t < arrive + 1.35) receiveAt(t, customer.pose);
    }
    plan.place(t);
    box.updateWorldMatrix(true, true);
  }

  K.applyShadowDefaults(root);
  const world = {
    name: root.name, root,
    update({ tLocal: t }) {
      pose(t);
      const state = env.update(t);
      surfaces.set({ wetness: state.wetness, tones: env.tones });
      wet.set({ wetness: damp(t), tones: env.tones });
      drains.userData.api.update(t, { tones: env.tones });
    },
    lighting: ({ tLocal }) => env.evaluateLighting(tLocal),
  };
  const camera = (x, y, z, halfHeight, azimuth, elevation) => ({
    target: [x, y, z], halfHeight, azimuth, elevation, distance: 12, near: 0.5, far: 35, ccMatte: 0,
  });
  const at = t => Math.round(t * fps);
  const wide = camera(0.21, 1.24, 0.28, 1.85, 6, 12);
  const load = camera(startX - 0.14, 1.04, 0.51, 0.55, 10, 19);
  const receive = camera(endX - reach - 0.1, 1.18, 0.27, 0.82, 5, 12);
  const pullBack = at(settle + 0.1), departWide = at(depart + 0.62);
  const approach = at(arrive - 0.46), delivery = at(lift - 0.04);
  const shots = [
    { type: 'hold', start: 0, end: pullBack, from: load, to: load },
    { type: 'dolly', start: pullBack, end: departWide, from: load, to: wide },
    { type: 'hold', start: departWide, end: approach, from: wide, to: wide },
    { type: 'dolly', start: approach, end: delivery, from: wide, to: receive },
    { type: 'hold', start: delivery, end: totalFrames, from: receive, to: receive },
  ];
  const director = core.createDirector({
    theme: own, width, height, fps, worlds: [world], lighting: { softShadows: true },
    segments: [{ world: world.name, start: 0, end: totalFrames, shots }],
  });
  return { director, root, fps, totalFrames, seconds, trolley, box, stops, porter, clerk, customer, loader,
    pose, handover, supportTransfers: [plan], damp, travel, push, shots };
}

export default createScene;
