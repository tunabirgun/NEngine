/**
 * NEngine Body-Aware Transitions Showcase Scene (`transitions_scene.js`)
 *
 * A 30-second (1,800-frame @ 60 fps) continuous study in a sunlit architectural studio.
 * One dressed figure (`proportions: 'natural'`, continuous jacket, articulated hands & upper body,
 * `armPosture: 'relaxed'`) flows smoothly through 10+ distinct acts on a single transition graph:
 *
 *   stand -> walk -> behind_back -> crossed_arms -> talk -> walk -> crouch -> stand (rise)
 *         -> walk -> sit -> sit_crossed -> uncross & rise -> walk
 *
 * Every limb-crossing transition (`behind_back -> crossed_arms`, `crossed_arms -> talk`,
 * `crouch -> stand`, `sit_crossed -> uncross -> rise -> walk`, `talk -> walk`) automatically
 * inserts C2 raised/widened body-clearance mid-keys and automatic seated leg uncrossing so limbs
 * stay clear of the dressed torso, legs, floor, and chair with zero snaps and bit-exact seek parity.
 */

import { core, characters, library } from '../src/index.js';
import { planArmsAtRest, poseArmsAtRest } from '../src/characters/arms_at_rest.js';
import { planCrouch, poseCrouch } from '../src/characters/low_work.js';
import { createTransitionGraph } from '../src/characters/transitions.js';

const { clonePose: clonePoseFull } = characters;
const T = core.THREE;
const PI = Math.PI;

export const TRANSITIONS_DEMO = Object.freeze({
  fps: 60,
  seconds: 30,
  totalFrames: 1800,
  acts: Object.freeze([
    'stand',
    'walk',
    'behind_back',
    'crossed_arms',
    'talk',
    'walk',
    'crouch',
    'stand',
    'walk',
    'sit',
    'sit_crossed',
    'walk',
  ]),
  stillNames: Object.freeze([
    '01_behind_to_crossed',
    '02_crouch_to_rise',
    '03_sit_crossed_uncross_rise',
    '04_talk_to_walk',
  ]),
});

export function createScene({
  theme = 'archival_paper',
  width = 1920,
  height = 1080,
  fps = TRANSITIONS_DEMO.fps,
  garments = 'continuous',
} = {}) {
  const own = core.createTheme(theme, { id: 'transitions_demo' });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'transitions_demo';

  // ── Architectural Studio Environment (floor strictly flush at y = 0) ──────
  const floorMat = K.mat('#D6CEC0', 0.94, 0);
  const seamMat = K.mat('#C6BDAE', 0.95, 0);
  const wallMat = K.mat('#E8E1D5', 0.95, 0);
  const pilasterMat = K.mat('#DDD5C6', 0.94, 0);
  const plinthMat = K.mat('#C5B9A7', 0.92, 0);

  K.boxOn(root, floorMat, 0, -0.05, 0, 12, 0.05, 9).name = 'Floor';
  // Subtle recessed floor joint lines strictly below y = 0
  for (const sx of [-2.2, -0.7, 0.8, 2.3]) {
    K.boxOn(root, seamMat, sx, -0.001, 0, 0.018, 0.001, 7.6).name = `FloorJointX_${sx}`;
  }
  K.boxOn(root, wallMat, 0, 0, -2.15, 12, 3.8, 0.22).name = 'BackWall';
  K.boxOn(root, plinthMat, 0, 0, -2.03, 12, 0.16, 0.04).name = 'Baseboard';
  for (const px of [-3.2, -1.05, 1.05, 3.2]) {
    K.boxOn(root, pilasterMat, px, 0, -2.02, 0.22, 3.8, 0.06).name = `Pilaster_${px}`;
  }

  // Bentwood cafe chair placed cleanly on the right station, angled gently toward camera
  const chairPos = { x: 0.88, z: -0.22, yaw: 0.12 };
  const chair = library.createSeating(K, root, 'chair.bentwood_cafe', chairPos);
  root.updateMatrixWorld(true);

  // ── Hero Figure (`proportions: 'natural'`, relaxed posture, continuous jacket) ──
  const figure = characters.createFigure(K, root, {
    name: 'TransitionHero',
    height: 1.74,
    build: 1.00,
    proportions: 'natural',
    garments,
    coat: 'jacket',
    coatMat: K.mat('#4C606E', 0.88, 0),
    shirtMat: K.mat('#EBE4D8', 0.90, 0),
    trouserMat: K.mat('#3D3B39', 0.90, 0),
    hair: 'swept',
    hairColor: '#3A2E26',
    skin: '#D5A282',
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
  });
  const s = figure.dims.scale;
  const seatSpec = characters.seatSpecOf(figure, chair);

  const sitFlatPlan = characters.planSitting(figure, { seat: chair, way: 'feet_down', seed: 3 });
  const sitCrossPlan = characters.planSitting(figure, { seat: chair, way: 'crossed_knee', seed: 3 });
  const sitSample = sitFlatPlan.pose(0);
  const chairFwdX = Math.sin(chairPos.yaw);
  const chairFwdZ = Math.cos(chairPos.yaw);

  // Smooth collinear studio path so every act transition aligns naturally with zero sharp pivots:
  //   P0 (-0.98, -1.06) --walk1--> P1 (-0.44, -0.26) [behind_back, crossed_arms, talk]
  //   P1 (-0.44, -0.26) --walk2--> P2 (-0.02,  0.42) [crouch, rise] (well clear of chair!)
  //   P2 (-0.02,  0.42) --walk3--> PChair (aligned directly in front of chair) [sit, sit_crossed]
  //   PChair            --uncross & rise -> walk4--> P3 (walking forward away from chair)
  const P0 = { x: -0.92, z: -0.96, yaw: 0.56 };
  const walk1 = characters.planWalk(figure, {
    waypoints: [[P0.x, P0.z], [-0.46, -0.28]],
    pace: 'slow',
    startFrame: 0,
    fps,
  });
  const walk1Frames = Math.ceil(walk1.endFrame) + 6;
  const w1End = walk1.pose(walk1.endFrame);
  const P1 = { x: w1End.root.x, z: w1End.root.z, yaw: 0.52 };

  const walk2 = characters.planWalk(figure, {
    waypoints: [[P1.x, P1.z], [-0.08, 0.30]],
    pace: 'slow',
    startFrame: 0,
    fps,
  });
  const walk2Frames = Math.ceil(walk2.endFrame) + 6;
  const w2End = walk2.pose(walk2.endFrame);
  const P2 = { x: w2End.root.x, z: w2End.root.z, yaw: 0.50 };

  // Align PChairTarget directly with seated feet midpoint so stand -> sit executes a pure pinned sit-down
  const PChairTarget = {
    x: 0.5 * (sitSample.feet[0].pos[0] + sitSample.feet[1].pos[0]),
    z: 0.5 * (sitSample.feet[0].pos[2] + sitSample.feet[1].pos[2]),
  };
  const dxChair = PChairTarget.x - P2.x;
  const dzChair = PChairTarget.z - P2.z;
  const walkToChairYaw = Math.atan2(dxChair, dzChair);
  const walkToChairDist = Math.hypot(dxChair, dzChair);
  const walkToChair = characters.planTurnWalkTurn(figure, {
    startPos: [P2.x, 0, P2.z],
    startYaw: P2.yaw,
    walkYaw: walkToChairYaw,
    endYaw: chairPos.yaw,
    walkDist: walkToChairDist,
    tStart: 0,
    walkSpeed: 0.98,
  });
  const walkToChairEndSec = walkToChair.timings.t3;
  const walkToChairFrames = Math.ceil(walkToChairEndSec * fps) + 4;

  // Final walk forward away from chair after automatic uncross & rise
  const P3 = {
    x: PChairTarget.x + chairFwdX * 1.15 * s,
    z: PChairTarget.z + chairFwdZ * 1.15 * s,
  };
  const walkOut = characters.planWalk(figure, {
    waypoints: [[PChairTarget.x, PChairTarget.z], [P3.x, P3.z]],
    pace: 'slow',
    startFrame: 0,
    fps,
  });

  // ── Act Builders ──────────────────────────────────────────────────────────
  const baseP0 = figure.restPose({ x: P0.x, y: 0, z: P0.z, yaw: P0.yaw });
  const baseP1 = figure.restPose({ x: P1.x, y: 0, z: P1.z, yaw: P1.yaw });
  const baseP2 = figure.restPose({ x: P2.x, y: 0, z: P2.z, yaw: P2.yaw });
  figure.applyPose(baseP0);

  const behindPlan = planArmsAtRest(figure, baseP1, { style: 'behind_back', hold: 2.5 });
  const crossedPlan = planArmsAtRest(figure, baseP1, { style: 'crossed', hold: 2.5 });
  const crouchPlan = planCrouch(figure, baseP2, { style: 'crouch', holdDur: 2.5, kneeSupport: true });

  const tBehindHold = behindPlan.timings.enter + behindPlan.timings.settle + 0.5;
  const tCrossHold = crossedPlan.timings.enter + crossedPlan.timings.settle + 0.5;
  const tCrouchHold = crouchPlan.timings.stepDur + crouchPlan.timings.descendDur + 0.5;

  const behindPose = poseArmsAtRest(behindPlan, tBehindHold);
  const crossedPose = poseArmsAtRest(crossedPlan, tCrossHold);
  const crouchPose = poseCrouch(crouchPlan, tCrouchHold);

  const standPoseAt = (base, f) => {
    const p = clonePoseFull(base);
    const t = f / fps;
    p.chestLift = 0.004 * s * Math.sin(2 * PI * 0.22 * t);
    p.head.yaw = 0.05 * Math.sin(2 * PI * 0.14 * t);
    return p;
  };

  // Expressive two-hand conversational pose in P1's local frame
  const sn1 = Math.sin(P1.yaw);
  const cs1 = Math.cos(P1.yaw);
  const toWorldP1 = (lx, ly, lz) => [
    P1.x + lx * cs1 + lz * sn1,
    ly,
    P1.z - lx * sn1 + lz * cs1,
  ];
  const talkPoseAt = (f) => {
    const p = clonePoseFull(baseP1);
    const t = f / fps;
    const waveR = Math.sin(2 * PI * 0.48 * t);
    const waveL = Math.cos(2 * PI * 0.36 * t);
    p.spine.pitch = 0.035;
    p.head.yaw = -0.08 + 0.06 * Math.sin(2 * PI * 0.25 * t);
    p.head.pitch = 0.03 * waveR;
    p.chestLift = 0.004 * s * Math.sin(2 * PI * 0.28 * t);
    p.hands[0].pos = toWorldP1(
      -0.23 * figure.build * s + 0.025 * s * waveR,
      baseP1.hips.dy + (0.21 + 0.045 * waveR) * s,
      (0.35 + 0.03 * waveR) * s,
    );
    p.hands[0].swivel = figure.standingSwivel;
    p.hands[0].roll = -0.40 + 0.14 * waveR;
    p.hands[1].pos = toWorldP1(
      0.21 * figure.build * s + 0.02 * s * waveL,
      baseP1.hips.dy + (0.14 + 0.03 * waveL) * s,
      (0.28 + 0.02 * waveL) * s,
    );
    p.hands[1].swivel = figure.standingSwivel;
    p.hands[1].roll = 0.32 + 0.10 * waveL;
    return p;
  };

  // ── 30-Second (1,800-frame) Continuous Multi-Act Transition Graph ─────────
  const totalFrames = TRANSITIONS_DEMO.seconds * fps;
  const s0End = 36;
  const s1End = s0End + walk1Frames;
  const s2End = s1End + 114;
  const s3End = s2End + 224;
  const s4End = s3End + 108;
  const s5End = s4End + walk2Frames;
  const s6End = s5End + 132;
  const s7End = s6End + 144;
  const s8End = s7End + walkToChairFrames;
  const s9End = s8End + 134;
  const s10End = totalFrames - 66;
  const segments = [
    // 0: stand
    { type: 'stand', start: 0, end: s0End, pose: (f) => standPoseAt(baseP0, f) },
    // 1: walk P0 -> P1
    { type: 'walk', start: s0End, end: s1End, pose: (f) => walk1.pose(Math.min(walk1.endFrame, Math.max(0, f - s0End))) },
    // 2: behind_back
    { type: 'behind_back', start: s1End, end: s2End, pose: (f) => {
      const p = clonePoseFull(behindPose);
      p.chestLift = 0.003 * s * Math.sin(2 * PI * 0.22 * (f / fps));
      return p;
    } },
    // 3: crossed_arms <-- Seam 2->3: behind_back -> crossed_arms (Still 1)
    { type: 'crossed_arms', start: s2End, end: s3End, transition: { duration: 3.15 }, pose: () => clonePoseFull(crossedPose) },
    // 4: talk
    { type: 'talk', start: s3End, end: s4End, pose: (f) => talkPoseAt(f - s3End) },
    // 5: walk P1 -> P2 <-- Seam 4->5: talk -> walk (Still 4)
    { type: 'walk', start: s4End, end: s5End, pose: (f) => walk2.pose(Math.min(walk2.endFrame, Math.max(0, f - s4End))) },
    // 6: crouch at P2
    { type: 'crouch', start: s5End, end: s6End, pose: (f) => {
      const p = clonePoseFull(crouchPose);
      p.chestLift = 0.003 * s * Math.sin(2 * PI * 0.24 * (f / fps));
      return p;
    } },
    // 7: stand (rise from crouch) at P2 <-- Seam 6->7: crouch -> rise (Still 2)
    { type: 'stand', start: s6End, end: s7End, pose: (f) => standPoseAt(baseP2, f - s6End) },
    // 8: turn-walk-turn P2 -> PChair (exact completion frame so stand -> sit aligns cleanly)
    { type: 'walk', start: s7End, end: s8End, pose: (f) => walkToChair.pose(Math.min(Math.round(walkToChairEndSec * fps), Math.max(0, f - s7End))) },
    // 9: sit (feet_down) on chair
    { type: 'sit', seat: seatSpec, sittingPlan: sitFlatPlan, start: s8End, end: s9End, pose: (f) => sitFlatPlan.pose((f - s8End) / fps) },
    // 10: sit_crossed (crossed_knee) on chair (1.75 s cross + hold + 4.8 s uncross & rise)
    { type: 'sit_crossed', seat: seatSpec, sittingPlan: sitCrossPlan, start: s9End, end: s10End, pose: (f) => sitCrossPlan.pose((f - s9End) / fps) },
    // 11: walk forward away from chair <-- Seam 10->11: sit_crossed -> uncross & rise -> walk (Still 3)
    { type: 'walk', start: s10End, end: totalFrames, pose: (f) => walkOut.pose(Math.min(walkOut.endFrame, Math.max(0, f - s10End))) },
  ];

  const graph = createTransitionGraph(figure, segments, { fps });

  // Locate exact mid-transition frames directly from graph seams so the 4 stills capture peak limb clearance
  const seamBehindToCrossed = graph.seams[2];  // behind_back -> crossed_arms
  const seamTalkToWalk = graph.seams[4];       // talk -> walk
  const seamCrouchToRise = graph.seams[6];     // crouch -> stand (rise)
  const seamSitCrossedRise = graph.seams[10];  // sit_crossed -> uncross & rise -> walk

  const fBehindToCrossed = seamBehindToCrossed.cut + 115;
  const fTalkToWalk = Math.round(seamTalkToWalk.cut + seamTalkToWalk.blendFrames * 0.44);
  const fCrouchToRise = Math.round(seamCrouchToRise.cut + seamCrouchToRise.blendFrames * 0.48);
  // Capture mid-uncross clear of the stance shin before hips lift
  const fSitCrossedUncrossRise = seamSitCrossedRise.bridge
    ? Math.round(seamSitCrossedRise.bridge.start + (seamSitCrossedRise.bridge.end - seamSitCrossedRise.bridge.start) * 0.24)
    : Math.round(seamSitCrossedRise.cut + 24);

  const stillFrames = Object.freeze({
    behindToCrossed: fBehindToCrossed,
    crouchToRise: fCrouchToRise,
    sitCrossedUncrossRise: fSitCrossedUncrossRise,
    talkToWalk: fTalkToWalk,
  });

  K.applyShadowDefaults(root);

  const evalPose = (frame) => {
    const f = Math.min(totalFrames, Math.max(0, frame));
    const p = graph.pose(f);
    figure.applyPose(p);
    root.updateMatrixWorld(true);
    return p;
  };
  evalPose(0);

  // ── Studio Daylight Lighting & Sculptural Camera Framing ──────────────────
  const mood = core.daylightMood(
    core.evalDaylight({ sunElevation: 44, sunAzimuth: -36, cloud: 0.12, clarity: 0.76 }),
    { daylightFactor: 1, groundAlbedo: 0.38, label: 'studio_day' },
  );
  const light = core.composeLighting(mood, {
    hemi: { intensity: 1.55 },
    key: { intensity: 3.15 },
    shadowSpan: 8,
  });

  // Camera framings tailored to each region of the 30-second sequence (hero clear, head-to-shoe framed)
  const camP1Wide = {
    azimuth: 18,
    elevation: 15,
    target: [P1.x + 0.04, 0.90, P1.z + 0.04],
    halfHeight: 1.12,
    distance: 9.0,
    near: 0.5,
    far: 30,
    ccMatte: 0,
  };
  const camTalkToWalk = {
    azimuth: 10,
    elevation: 16,
    target: [P1.x + 0.14, 0.90, P1.z + 0.18],
    halfHeight: 1.15,
    distance: 9.2,
    near: 0.5,
    far: 30,
    ccMatte: 0,
  };
  const camCrouchRise = {
    azimuth: -28,
    elevation: 17,
    target: [P2.x + 0.02, 0.78, P2.z + 0.04],
    halfHeight: 1.06,
    distance: 8.8,
    near: 0.5,
    far: 30,
    ccMatte: 0,
  };
  const camSitUncrossRise = {
    azimuth: -24,
    elevation: 17,
    target: [chairPos.x + 0.04, 0.76, chairPos.z + 0.20],
    halfHeight: 1.06,
    distance: 8.8,
    near: 0.5,
    far: 30,
    ccMatte: 0,
  };
  const camWalkOut = {
    azimuth: -18,
    elevation: 16,
    target: [chairPos.x + 0.12, 0.88, chairPos.z + 0.65],
    halfHeight: 1.18,
    distance: 9.4,
    near: 0.5,
    far: 30,
    ccMatte: 0,
  };

  const world = {
    name: root.name,
    root,
    lighting: () => light,
    update: ({ frame }) => evalPose(frame),
  };

  const director = core.createDirector({
    theme: own,
    width,
    height,
    fps,
    worlds: [world],
    segments: [{
      world: root.name,
      start: 0,
      end: totalFrames,
      shots: [
        { type: 'hold', start: 0, end: s4End - 12, from: camP1Wide, to: camP1Wide },
        { type: 'hold', start: s4End - 12, end: s5End, from: camTalkToWalk, to: camTalkToWalk },
        { type: 'hold', start: s5End, end: s8End, from: camCrouchRise, to: camCrouchRise },
        { type: 'hold', start: s8End, end: s10End, from: camSitUncrossRise, to: camSitUncrossRise },
        { type: 'hold', start: s10End, end: totalFrames, from: camWalkOut, to: camWalkOut },
      ],
    }],
    lighting: { softShadows: true },
  });

  return {
    director,
    root,
    figure,
    figures: [figure],
    chair,
    graph,
    stillFrames,
    evalPose,
    totalFrames,
    fps,
    modules: { K },
  };
}

export default createScene;
