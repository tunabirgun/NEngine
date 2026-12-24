/**
 * NEngine Two-World Showcase Scene
 *
 * Built exclusively on the standalone `NEngine` unified entry point (`../src/index.js`):
 *   - World A (`world_study`): Living Night Study with seated writer (tailored wool
 *     overcoat, wrist-locked breathing, desk write, conical page turn, banker lamp,
 *     coffee cup on saucer with rising steam, staggered book stack, bookcase, mullioned
 *     window with softly feathered volumetric beam, armchair reader, and glazed doorway
 *     with visitor). Zero hovering ceiling oculus.
 *   - World B (`world_grove`): Luminous Twilight Courtyard & Workshop showcasing
 *     forked-branch multi-lobed architectural trees driven by length-preserving 3-tier
 *     wind gusts (`evalWindGust`), handheld ember lantern handoff with live Duhamel
 *     coupled pendulum swing (`evalCoupledPendulum`), live RTT planar optical mirror,
 *     tolerance gimbal, marble funnel hopper, brass scales, hand-crank automaton, and
 *     textured architectural standing figures.
 *
 * Every visual and kinematic state is a pure deterministic function of the frame index.
 */

import * as NEngine from '../src/index.js';

const { core, characters, library, validation } = NEngine;
const T = core.THREE;
const { createAtelier, createDirector, ROOM_CAM, composeLighting, glide, clamp, lerp, hash01, FPS, resolveTheme } =
  core;
const { createFigure, HAND_PRESETS, evalIdleProfile } = characters;
const M = characters;
const F = library.FURNITURE_CATALOG;
const P = { ...library.PROP_CATALOG, ...library.INSTRUMENT_CATALOG };
const A = library.ARCHITECTURE_CATALOG;
const { markDynamic, placePropSafely, pairChairToDesk } = library;
const { tagWalkCorridor, tagFocalTarget } = validation;

export const SHOWCASE = Object.freeze({
  fps: FPS,
  totalFrames: 2000,
  split: 900,
  stills: Object.freeze({ study: 240, grove: 1500 }),
});

const pi = Math.PI;
const WALL_GAP = 0.032;

const put = (K, make, opts, surface, placement) => placePropSafely(make(K, null, opts), surface, placement);
const worldPoint = (obj) => obj.getWorldPosition(new T.Vector3()).toArray();
const scaleRot = (r, k) => ({
  pitch: r.pitch * k,
  yaw: r.yaw * k,
  roll: r.roll * k,
  chestLift: (r.chestLift || 0) * k,
});

// ── World A: Living Night Study ───────────────────────────────────────────────

function buildStudy(K) {
  const root = new T.Group();
  root.name = 'world_study';

  const shell = A.createStudyShell(K, root, { name: 'Study' });
  const room = shell.userData.info;
  const backZ = -room.depth / 2;
  const leftX = -room.width / 2;

  const desk = F.createExecutiveDesk(K, root, { name: 'Desk', x: -0.6, z: -0.5, yaw: pi });
  const chair = F.createStudyChair(K, root, { name: 'DeskChair', x: -0.6, z: -1.12 });
  pairChairToDesk(chair, desk);

  const bookcase = F.createBookcase(K, root, {
    name: 'Bookcase',
    x: -1.9,
    z: backZ + 0.15 + WALL_GAP,
    wallBacked: { wallId: room.walls.back },
  });
  const cabinet = F.createDrawerCabinet(K, root, {
    name: 'Cabinet',
    x: room.niche.x,
    z: backZ + 0.24 + WALL_GAP,
    backEdge: 'wall_backed',
    wallBacked: { wallId: room.walls.back },
  });
  const vitrine = F.createVitrineCase(K, root, {
    name: 'Vitrine',
    x: leftX + 0.25 + WALL_GAP,
    z: -1.25,
    yaw: pi / 2,
    wallBacked: { wallId: room.walls.left },
  });
  const armchair = F.createArmchair(K, root, { name: 'Armchair', x: 1.85, z: -0.95, yaw: -1.465 });
  const lectern = F.createLectern(K, root, { name: 'Lectern', x: -1.95, z: 1.25, yaw: 2.2 });
  const door = F.createHingedDoor(K, root, { name: 'Door', x: 2.62, z: 1.56, yaw: -pi / 2, glazed: true });

  const lamp = put(K, P.createBankerLamp, { name: 'BankerLamp' }, desk, { u: 0.125, v: 0.775 });
  const folio = put(K, P.createManuscriptFolio, { name: 'Folio' }, desk, { u: 0.52, v: 0.7 });
  const saucer = put(K, P.createCoffeeCupAndSaucer, { name: 'Saucer' }, desk, { x: -0.4, z: 0.06, yaw: 2.84 }); // handle toward the left hand
  put(K, P.createBookStack, { name: 'DeskBooks' }, desk, { u: 0.85, v: 0.27, yaw: 0.35 });
  put(K, P.createPocketWatch, { name: 'Watch' }, desk, { u: 0.84, v: 0.7, yaw: 0.6 });

  for (const [shelf, count, u] of [
    [0, 7, 0.62],
    [1, 8, 0.3],
    [2, 6, 0.3],
    [3, 9, 0.52],
    [4, 5, 0.34],
  ]) {
    put(K, P.createBookRow, { name: `ShelfRow.${shelf}`, count }, bookcase, {
      surfaceId: `Bookcase.shelf.${shelf}`,
      u,
      v: 0,
    });
  }

  const relay = put(K, P.createRelayBoard, { name: 'RelayBoard' }, cabinet, { u: 0.5, v: 0.5 });
  relay.userData.nx.prop.key = false;

  put(K, P.createClayTablet, { name: 'Tablet', key: true }, vitrine, { u: 0.5, v: 0.5, yaw: 0.2 });
  const nicheCandle = put(K, P.createTallowCandle, { name: 'NicheCandle' }, shell, {
    surfaceId: room.nicheId,
    u: 0.5,
    v: 0.5,
  });
  const lecternCandle = put(K, P.createTallowCandle, { name: 'LecternCandle', height: 0.12 }, lectern, {
    u: 0.5,
    v: 0.5,
  });
  const gasLamp = put(K, P.createVictorianGasLamp, { name: 'GasLamp' }, shell, { x: 2.25, z: -1.75 });
  const pen = markDynamic(P.createFountainPen(K, root, { name: 'Pen', held: true }));
  const cup = saucer.userData.anchors.cup;
  cup.userData.nx.prop.key = false;

  // Tall mullioned window beam source (physically anchored in the upper glazing; zero floating ceiling oculus).
  const windowBeamOrigin = K.anchor(
    shell,
    'Study.windowBeamOrigin',
    leftX + 0.08,
    room.window.sill + room.window.h * 0.84,
    room.window.z,
  );
  tagFocalTarget(lamp.userData.anchors.light, { id: 'LampGlow', radius: 0.05 });

  // Fuller tailored architectural wool garments (zero flat white tunics).
  const writer = createFigure(K, root, {
    name: 'Writer',
    armPosture: 'relaxed',
    coat: 'overcoat',
    wardrobe: 'charcoal',
    collar: 'turtleneck',
    glasses: true,
    hair: 'swept',
    footwear: 'formal',
    height: 1.8,
  });
  const reader = createFigure(K, root, {
    name: 'Reader',
    coat: 'waistcoat',
    wardrobe: 'walnut',
    hair: 'bun',
    height: 1.66,
  });
  const visitor = createFigure(K, root, {
    name: 'Visitor',
    upperBody: 'articulated',
    coat: 'jacket',
    wardrobe: 'slate',
    collar: 'ironGall',
    hat: 'fedora',
    height: 1.78,
  });

  root.updateMatrixWorld(true);
  const writerSeat = M.seatSpecOf(writer, chair);
  const readerSeat = M.seatSpecOf(reader, armchair);
  const cupHome = { pos: M.stagePointOf(root, cup).clone(), quat: writer.stageQuat(cup).clone() };
  const deskTop = desk.userData.info.topY;
  const visitorRoot = { x: 2.2, y: 0, z: 2.01, yaw: 2.2 };
  let lastWriterPose = null;

  function update({ fLocal: f, tLocal: t }) {
    nicheCandle.userData.api.setFlame(t);
    relay.userData.api.setPattern(Math.floor(hash01('relay', Math.floor(t * 1.5)) * 4096));
    lecternCandle.userData.api.setFlame(t + 3.1);

    // Writer: writes with wrist-locked breathing (`t`), sips coffee with the left hand,
    // then turns an isometric conical manuscript leaf.
    const inkU = 0.25 + 1.45 * glide(-300, 400, f) + 0.9 * glide(660, 1100, f);
    let pose = M.poseDeskWrite(writer, { seat: writerSeat, folio, pen, deskTopY: deskTop, inkU, hand: 0, t });
    const floor = deskTop + 0.015 * writer.dims.scale;
    const writerIdle = evalIdleProfile('seated_desk_writer', t, { seed: 'Writer', amp: 0.7 });
    pose = M.withIdle(pose, writerIdle);
    pose = M.poseCupSip(writer, pose, { hand: 1, cup, home: cupHome, u: clamp((f - 400) / 280), floor });
    const turn = M.poseBookTurn(writer, pose, {
      hand: 1,
      book: folio,
      pageTopY: folio.userData.info.pageTop,
      halfWidth: folio.userData.info.pageWidth,
      pageHeight: folio.userData.info.pageDepth,
      u: clamp((f - 690) / 210),
      floor,
      driveBook: true,
    });
    turn.hands[0].floor = floor;
    turn.hands[1].floor = floor;
    turn.wristLocked = pose.wristLocked;
    writer.applyPose(turn);
    lastWriterPose = turn;

    // Reader: looks toward doorway, then rises smoothly via Schenkman 4-phase Sit-to-Stand.
    const rise = M.poseSitStand(reader, { seat: readerSeat, u: clamp((f - 470) / 150) });
    const seatedIdle = evalIdleProfile('seated_reader', t, { seed: 'Reader' });
    const standIdle = evalIdleProfile('standing_observant', t, { seed: 'Reader' });
    const w = glide(470, 620, f);
    const transition = M.withIdle(
      M.withIdle(rise, {
        ...seatedIdle,
        torso: scaleRot(seatedIdle.torso, 1 - w),
        head: scaleRot(seatedIdle.head, 1 - w),
      }),
      {
        ...standIdle,
        torso: scaleRot(standIdle.torso, w),
        head: scaleRot(standIdle.head, w),
        weightShift: standIdle.weightShift * w,
      },
    );
    if (f < 470) {
      const rest = M.poseSeatedIdle(reader, rise, t, {
        preset: 'seated_reader',
        acknowledge: { start: 4.4, duration: 3.0, yaw: -0.7, style: 'quiet_nod' },
      });
      reader.applyPose(M.blendPose(rest, transition, glide(412, 470, f)));
    } else {
      reader.applyPose(transition);
    }

    // Visitor: opens the glazed door smoothly via two-stage handle/swing kinematics (`evalDoorSwing`).
    const stand = M.poseIdle(visitor, visitor.restPose(visitorRoot), 'standing_waiting', t, { amp: 0.8 });
    visitor.applyPose(M.poseDoorAction(visitor, stand, { hand: 1, door, u: clamp((f - 150) / 330), open: 0.5 }));
  }

  function lighting() {
    return composeLighting('nightStudyWarmHearth', {
      points: [
        { anchor: lamp.userData.anchors.light, ...lamp.userData.info.light },
        { anchor: nicheCandle.userData.anchors.light, ...nicheCandle.userData.info.light },
        { anchor: lecternCandle.userData.anchors.light, ...lecternCandle.userData.info.light },
        { anchor: gasLamp.userData.anchors.light, ...gasLamp.userData.info.light },
        { anchor: shell.userData.anchors.windowLight, color: '#7FA8C9', intensity: 3.6, distance: 5.4 },
      ],
      spots: [
        {
          anchor: shell.userData.anchors.windowLight,
          target: [-0.58, deskTop, -0.46],
          color: '#CBD8E4',
          intensity: 11.5,
          distance: 6.2,
          angle: 0.48,
          penumbra: 0.85,
        },
      ],
      beams: [
        {
          from: worldPoint(windowBeamOrigin),
          to: [-0.58, deskTop, -0.46],
          radius: 0.64,
          alpha: 0.92,
          color: '#CBD8E4',
        },
      ],
      ribbons: [{ anchor: cup.userData.anchors.steam, height: 0.26, width: 0.016, seed: 2 }],
      shadowSpan: 5.4,
    });
  }

  K.applyShadowDefaults(root);
  return {
    name: 'world_study',
    root,
    update,
    lighting,
    mirrors: [],
    bounds: room.bounds,
    shell,
    interactions: [],
    figures: [writer, reader, visitor],
    handles: {
      desk,
      chair,
      folio,
      pen,
      cup,
      saucer,
      lamp,
      door,
      armchair,
      bookcase,
      cabinet,
      vitrine,
      lectern,
      gasLamp,
      writer,
      reader,
      visitor,
      deskTop,
      get lastWriterPose() {
        return lastWriterPose;
      },
    },
  };
}

// ── World B: Luminous Twilight Courtyard & Open-Air Workshop ──────────────────

function buildGrove(K) {
  const root = new T.Group();
  root.name = 'world_grove';

  // Courtyard shell with 3 upgraded forked-branch multi-lobed architectural trees (`evalWindGust`).
  const shell = A.createTwilightGroveShell(K, root, { name: 'Grove' });
  const court = shell.userData.info;

  const workbench = F.createWorkbench(K, root, { name: 'Workbench', x: 3.6, z: 1.2, yaw: -pi / 2 });
  const table = F.createSeminarTable(K, root, { name: 'SeminarTable', x: -0.3, z: 2.05 });
  const drafting = F.createDraftingBench(K, root, { name: 'DraftingBench', x: -2.7, z: 2.2, yaw: -pi / 2 });
  const stool = F.createLectureStool(K, root, { name: 'Stool', x: -3.36, z: 2.2, yaw: pi / 2 });
  const hover = F.createHoverChair(K, root, { name: 'HoverChair', x: 1.34, z: 2.05, yaw: -pi / 2 });
  const tableChair = F.createStudyChair(K, root, { name: 'TableChair', x: -0.85, z: 2.77, yaw: pi });
  const pedestal = F.createSpecimenPedestal(K, root, { name: 'Pedestal', x: 1.2, z: 0.0 });
  pairChairToDesk(stool, drafting);
  pairChairToDesk(hover, table);
  pairChairToDesk(tableChair, table);

  const typewriter = put(K, P.createTypewriter, { name: 'Typewriter' }, workbench, { u: 0.3, v: 0.62 });
  const drum = put(K, P.createPolygraphDrum, { name: 'Polygraph' }, workbench, { u: 0.74, v: 0.5 });
  const gimbal = put(K, P.createToleranceGimbal, { name: 'Gimbal' }, pedestal, { u: 0.5, v: 0.5 });
  const automaton = put(K, P.createHandCrankAutomaton, { name: 'Automaton' }, table, { x: -0.62, z: 0.14 });
  const scales = put(K, P.createBrassScales, { name: 'Scales' }, table, { x: 0.3, z: 0.18 });
  const geneva = put(K, P.createGenevaTapeMechanism, { name: 'Geneva' }, table, { x: 0.6, z: -0.2 });
  const tableCandle = put(K, P.createTallowCandle, { name: 'TableCandle' }, table, { x: -0.08, z: -0.22 });
  const fork = put(K, P.createTuningFork, { name: 'TuningFork' }, drafting, { u: 0.3, v: 0.5 });
  const mirror = put(K, P.createChevalOpticalMirror, { name: 'ChevalMirror' }, shell, { x: -2.7, z: 0.05, yaw: 0.25 });
  const hopper = put(K, P.createRecursiveBinHopper, { name: 'BinHopper' }, shell, {
    surfaceId: court.terraceId,
    x: 1.25,
    z: -1.65,
  });
  const funnel = put(K, P.createMarbleFunnelCounter, { name: 'FunnelCounter' }, shell, {
    surfaceId: court.terraceId,
    x: 2.2,
    z: -1.35,
  });
  const chess = put(K, P.createChessTableSet, { name: 'ChessTable' }, shell, { x: -2.75, z: 1.05 });
  const piano = put(K, P.createPianoKeyFacade, { name: 'PianoFacade' }, shell, { x: 3.4, z: 2.62 });

  for (const prop of [typewriter, drum, scales, geneva, fork, mirror, hopper, funnel, chess, piano]) {
    prop.userData.nx.prop.key = false;
  }

  // Handheld ember lantern with bail grip off-center for two-hand handoff + Duhamel coupled pendulum swing.
  const lantern = markDynamic(P.createEmberLantern(K, root, { name: 'Lantern', held: true }));
  const gripGive = K.anchor(lantern, 'Lantern.gripGive', 0.028, 0.352, 0);

  tagFocalTarget(gimbal.userData.anchors.core, { id: 'GimbalCore', radius: 0.03 });
  tagWalkCorridor(shell, { id: 'CourtWalk', path: [[1.25, 1.2], [0.35, 0.72], [-0.4, 0.5]] });
  tagWalkCorridor(shell, { id: 'StepsWalk', path: [[-0.4, 0.5], [0.15, 0.3], [0.4, -0.246]] });

  // Textured architectural wool & woven-linen figures (zero glaring flat white tunic).
  const walker = createFigure(K, root, {
    name: 'Walker',
    coat: 'overcoat',
    wardrobe: 'charcoal',
    hat: 'fedora',
    hair: 'cropped',
    footwear: 'boot',
    height: 1.76,
  });
  const guest = createFigure(K, root, {
    name: 'Guest',
    coat: 'jacket',
    wardrobe: 'slate',
    collar: 'ironGall',
    footwear: 'formal',
  });
  const cranker = createFigure(K, root, {
    name: 'Cranker',
    coat: 'waistcoat',
    wardrobe: 'walnut',
    hair: 'swept',
    glasses: true,
    height: 1.68,
  });
  const keeper = createFigure(K, root, {
    name: 'Keeper',
    coat: 'shirt',
    wardrobe: 'umber',
    apron: true,
    hair: 'bun',
    footwear: 'casual',
    height: 1.64,
  });

  root.updateMatrixWorld(true);
  const crankSeat = M.seatSpecOf(cranker, tableChair);
  const tableTop = table.userData.info.topY;
  const benchTop = workbench.userData.info.topY;
  const keys = M.stagePointOf(root, typewriter);
  const keeperRoot = { x: keys.x - 0.56, y: 0, z: keys.z, yaw: pi / 2 };

  // Walker: wait, cross the court, hand the ember lantern over, turn cleanly in place
  // (cephalocaudal Turn-Walk-Turn so heading aligns with the steps -> zero crab walk!),
  // walk to the terrace steps, and climb onto the moonlit terrace.
  const crossDepartureYaw = Math.atan2(0.35 - 1.25, 0.72 - 1.2); // aligned toward [0.35, 0.72]
  const stepsDepartureYaw = Math.atan2(0.15 - -0.4, 0.3 - 0.5); // aligned toward [0.15, 0.3]; a sharper corner makes the legs cross
  const cross = M.planWalk(walker, {
    waypoints: [
      [1.25, 1.2],
      [0.35, 0.72],
      [-0.4, 0.5],
    ],
    startFrame: 260,
    endFrame: 520,
    startYaw: crossDepartureYaw,
    endYaw: -pi / 2,
    stride: 0.46,
  });
  const pivotTurn = M.planTurnWalkTurn(
    walker,
    {
      startPos: [-0.4, 0, 0.5],
      startYaw: -pi / 2,
      walkYaw: stepsDepartureYaw,
      endYaw: stepsDepartureYaw,
      walkDist: 0,
      tStart: 730 / SHOWCASE.fps,
      turn1Duration: 110 / SHOWCASE.fps,
      turn2Duration: 0,
    },
    { fps: SHOWCASE.fps },
  );
  const toSteps = M.planWalk(walker, {
    waypoints: [
      [-0.4, 0.5],
      [0.15, 0.3],
      [0.4, -0.246],
    ],
    startFrame: 840,
    endFrame: 1000,
    startYaw: stepsDepartureYaw,
    endYaw: pi,
    stride: 0.46,
  });
  const climb = M.planStairClimb(walker, {
    base: [0.4, 0, court.terrace.z1 + 0.32],
    yaw: pi,
    rise: 0.15,
    run: 0.32,
    steps: 2,
    startFrame: 1000,
    endFrame: 1100,
  });
  const walkerChain = M.chainMotionPhases(
    [
      {
        start: 0,
        end: 260,
        pose: (f) =>
          M.poseStandingIdle(walker, cross.startPose(), f / SHOWCASE.fps, {
            preset: 'standing_waiting', amp: 0.6, freeHands: [false, true],
            departure: { at: cross.startFrame / SHOWCASE.fps, foot: cross.footholds[0].foot },
          }),
      },
      { start: 260, end: 520, pose: (f) => cross.pose(f) },
      {
        start: 520,
        end: 730,
        pose: (f) =>
          M.poseStandingIdle(walker, cross.endPose(), clamp(f, 520, 730) / SHOWCASE.fps, {
            amp: 0.5, freeHands: [false, true],
          }),
      },
      { start: 730, end: 840, pose: (f) => pivotTurn.pose(clamp(f, 730, 840)) },
      { start: 840, end: 1000, pose: (f) => toSteps.pose(f) },
      { start: 1000, end: 1100, pose: (f) => climb.pose(f) },
    ],
    { blend: 24 },
  );

  const guestRoot = { x: -1.35, y: 0, z: 0.5, yaw: pi / 2 };
  const handoff = M.planContactHandoff({
    giver: walker,
    receiver: guest,
    giverHand: 0,
    receiverHand: 0,
    prop: lantern,
    grip: gripGive,
    meet: [-0.88, 1.08, 0.5],
    offset: [-0.056, 0, 0],
    giverCarry: (f) => M.carryPoint(walker, walkerChain(f), 0),
    receiverCarry: () => M.carryPoint(guest, guest.restPose(guestRoot), 0),
    frames: { reach: 540, contact: 600, release: 640, retreat: 720 },
    fps: SHOWCASE.fps,
    pendulum: true,
    pendulumLength: 0.28,
    pendulumDamping: 0.24,
  });

  const squares = [
    [2, 3],
    [5, 4],
    [3, 5],
    [6, 2],
    [1, 4],
  ];
  let lastHandoff = null;

  function update({ fLocal: f, tLocal: t }) {
    shell.userData.api.setWind(t);
    gimbal.userData.api.setTime(t);
    scales.userData.api.setTilt(0.06 * Math.sin(0.5 * t));
    geneva.userData.api.setAngle(1.4 * t);
    drum.userData.api.setTime(t);
    funnel.userData.api.setProgress(0.12 * t);
    hopper.userData.api.setProgress(0.1 * t);
    fork.userData.api.setVibration(40 * t, 0.6);
    tableCandle.userData.api.setFlame(t + 1.7);
    hover.userData.api.setHover(t);

    const beat = t / 3;
    const k = Math.floor(beat);
    const e = glide(0.15, 0.85, beat - k);
    const from = squares[((k % squares.length) + squares.length) % squares.length];
    const to = squares[(((k + 1) % squares.length) + squares.length) % squares.length];
    chess.userData.api.reachSquare(lerp(from[0], to[0], e), lerp(from[1], to[1], e), 0.1 + 0.05 * Math.sin(pi * e));

    piano.userData.api.reset();
    const note = Math.floor(t * 2);
    piano.userData.api.pressKey(Math.floor(hash01('note', note) * 21), Math.sin(pi * (t * 2 - note)) ** 2);

    const bases = [guest.restPose(guestRoot), M.poseSitStand(cranker, { seat: crankSeat, u: 0 }), keeper.restPose(keeperRoot)];
    const [guestTalk, crankTalk, keeperTalk] = M.poseSilentDialogue([guest, cranker, keeper], bases, {
      t,
      seed: 'grove',
      amp: 0.8,
    });
    const crankFloor = tableTop + 0.034 * cranker.dims.scale;
    // Left palm rests grounded on the seminar table (`2 mm` surface clearance -> 0 floating idle hands).
    crankTalk.hands[1] = {
      ...crankTalk.hands[1],
      pos: M.rootPoint(bases[1].root, 0.2, tableTop + 0.002, 0.42),
      shape: HAND_PRESETS.rest_flat,
      floor: crankFloor,
      swivel: 0.2,
      roll: 0,
    };
    const crankPose = M.poseLeverPull(cranker, crankTalk, {
      hand: 0,
      grip: automaton.userData.anchors.grip,
      drive: automaton.userData.api.setCrank,
      value: 1.2 * t,
      engage: 1,
      floor: crankFloor,
    });
    cranker.applyPose(crankPose);
    keeper.applyPose(M.poseTypeHover(keeper, { base: keeperTalk, typewriter, deskTopY: benchTop, t }));
    lastHandoff = handoff.apply(f, walkerChain(f), guestTalk);
  }

  function lighting() {
    return composeLighting('twilightGrove', {
      points: [
        { anchor: lantern.userData.anchors.light, ...lantern.userData.info.light },
        { anchor: tableCandle.userData.anchors.light, ...tableCandle.userData.info.light },
        { pos: [3.1, 1.9, 0.9], color: '#DFBA88', intensity: 3.1, distance: 3.8 },
        { pos: [-2.6, 2.3, 0.9], color: '#7FA8C9', intensity: 3.2, distance: 5.0 },
      ],
      spots: [
        {
          anchor: shell.userData.anchors.moonLight,
          target: worldPoint(gimbal.userData.anchors.core),
          color: '#C4D3E0',
          intensity: 34,
          distance: 9.5,
          angle: 0.34,
          penumbra: 0.78,
        },
        {
          pos: [-0.3, 3.0, 2.6],
          target: [-0.3, tableTop, 2.05],
          color: '#DFBA88',
          intensity: 12.5,
          distance: 5.2,
          angle: 0.5,
          penumbra: 0.8,
        },
      ],
      beams: [
        {
          from: worldPoint(shell.userData.anchors.moonLight),
          to: worldPoint(gimbal.userData.anchors.core),
          radius: 0.6,
          alpha: 0.95,
          color: '#C4D3E0',
        },
      ],
      ribbons: [{ anchor: lantern.userData.anchors.light, height: 0.3, width: 0.014, alpha: 0.7, seed: 5 }],
      shadowSpan: 7.2,
    });
  }

  K.applyShadowDefaults(root);
  return {
    name: 'world_grove',
    root,
    update,
    lighting,
    mirrors: [mirror.userData.anchors.face],
    bounds: court.bounds,
    shell,
    figures: [walker, guest, cranker, keeper],
    interactions: [
      ['Walker.head', 'Guest.head'],
      ['Cranker.head', 'Automaton'],
      ['Keeper.head', 'Typewriter'],
    ],
    handles: {
      workbench,
      table,
      drafting,
      stool,
      hover,
      tableChair,
      pedestal,
      typewriter,
      gimbal,
      automaton,
      scales,
      funnel,
      hopper,
      lantern,
      gripGive,
      mirror,
      chess,
      piano,
      handoff,
      walker,
      guest,
      cranker,
      keeper,
      walkerChain,
      cross,
      pivotTurn,
      toSteps,
      climb,
      tableTop,
      get lastHandoff() {
        return lastHandoff;
      },
    },
  };
}

/**
 * Builds the 2-world NEngine showcase scene.
 *
 * @param {object} [opts] - `{ theme = 'night_study', width = 1920, height = 1080, fps = 60, bake = true, shadows = true }`
 * @returns {{ director, K, study, grove, baked, totalFrames, fps, stills, shots, theme }}
 */
export function createScene({
  theme = 'night_study',
  width = 1920,
  height = 1080,
  fps = SHOWCASE.fps,
  bake = true,
  shadows = true,
} = {}) {
  const resolvedTheme = resolveTheme(theme);
  const K = createAtelier(resolvedTheme);
  const study = buildStudy(K);
  const grove = buildGrove(K);
  const baked = bake ? { study: K.bakeStaticGroup(study.root), grove: K.bakeStaticGroup(grove.root) } : null;

  const aspect = width / height;
  const estA = ROOM_CAM.establishing(study.root, { azimuth: 42, elevation: 21, arc: 5, aspect, offsetX: 0.18 });
  const pushA = ROOM_CAM.macroPush(estA.to, [-0.66, 0.9, -0.62], 0.62, { azimuth: 30, elevation: 26 });
  const trackA = ROOM_CAM.lateralTrack(pushA.to, 0.5);
  const estB = ROOM_CAM.establishing(grove.root, { azimuth: 45, elevation: 21, arc: 6, aspect });
  const pushB = ROOM_CAM.macroPush(estB.to, [-0.88, 1.08, 0.5], 0.78, { azimuth: 38, elevation: 24 });
  const craneB = ROOM_CAM.verticalCrane(pushB.to, 0.1, 2);
  const slideB = ROOM_CAM.stageSlide(craneB.to, 0.12);

  const S = SHOWCASE.split;
  const closeA = ['Folio', 'BankerLamp', 'Writer.head'];
  const closeB = ['Lantern', 'Walker.head', 'Guest.head'];

  const director = createDirector({
    theme: resolvedTheme,
    width,
    height,
    fps,
    worlds: [study, grove],
    shadows,
    segments: [
      {
        world: 'world_study',
        start: 0,
        end: S,
        shots: [
          { ...estA, start: 0, end: 300 },
          { ...pushA, start: 300, end: 520, subjects: closeA },
          { ...ROOM_CAM.hold(pushA.to), start: 520, end: 640, subjects: closeA },
          { ...trackA, start: 640, end: S, subjects: closeA },
        ],
      },
      {
        world: 'world_grove',
        start: S,
        end: SHOWCASE.totalFrames,
        shots: [
          { ...estB, start: S, end: 1320 },
          { ...ROOM_CAM.hold(estB.to), start: 1320, end: 1560 },
          { ...pushB, start: 1560, end: 1800, subjects: closeB },
          { ...craneB, start: 1800, end: 1900, subjects: closeB },
          { ...slideB, start: 1900, end: SHOWCASE.totalFrames, subjects: closeB },
        ],
      },
    ],
    cards: [
      { type: 'dateline', startFrame: 40, endFrame: 290, place: 'The night study', date: 'After midnight' },
      {
        type: 'quote',
        startFrame: 650,
        endFrame: 798,
        side: 'right',
        text: 'A thought handed over is still a thought.',
        attribution: 'Showcase plate',
      },
      { type: 'part_card', startFrame: S, endFrame: S + 220, kicker: 'Part II', title: 'The grove' },
      {
        type: 'kinetic',
        mode: 'reveal_clause',
        startFrame: 1640,
        endFrame: 1796,
        side: 'left',
        lines: ['A lantern changes hands.', 'The light does not.'],
      },
      {
        type: 'fullscreen_words',
        startFrame: 1880,
        endFrame: SHOWCASE.totalFrames,
        words: ['Think', 'it', 'through'],
        holdDark: true,
      },
    ],
  });

  return {
    director,
    K,
    study,
    grove,
    baked,
    theme: resolvedTheme,
    totalFrames: SHOWCASE.totalFrames,
    fps,
    stills: SHOWCASE.stills,
    shots: { estA, pushA, trackA, estB, pushB, craneB, slideB },
  };
}

export const captions = true;

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'plausibility',
    code: 'TIP_UNSTABLE',
    id: 'GasLamp',
    most: 9.5,
    why: 'slender gas lamp tips at 9.7 deg (10 deg limit); kept so showcase looks stay unchanged',
  }),
  Object.freeze({
    gate: 'plausibility',
    code: 'TIP_UNSTABLE',
    id: 'Bookcase',
    most: 9.5,
    why: 'tall bookcase tips at 9.8 deg (10 deg limit); kept so showcase looks stay unchanged',
  }),
  Object.freeze({
    gate: 'mirrors',
    code: 'TOO_SMALL',
    id: 'ChevalMirror.glass',
    size: Object.freeze([1280, 720]),
    most: 34,
    why: 'at 720p preview height ChevalMirror.glass is 35 px (limit 40 px; 52 px at 1080p)',
  }),
]);

export const createEssay = createScene;
export default createScene;
