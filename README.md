# NEngine

NEngine builds 3D scenes and animates people, props and cameras. Use it inside Blender or as a JavaScript library.

The [release downloads](https://github.com/tunabirgun/NEngine/releases) separate the installable Blender ZIP from the JavaScript tarball. See the [changelog](CHANGELOG.md) for changes and compatibility notes.

## NEngine for Blender

[Install the extension or build the ZIP](https://github.com/tunabirgun/NEngine/blob/v0.5.1/blender/README.md) for Blender 5.3 or later. The extension works offline with Blender’s bundled Python. It includes editable scenes, armatures, actions, materials, lights and tools for audio, captions and export.

For a first walk, press **N** in the 3D Viewport and choose **NEngine → Add → Starter Room**. Start playback, then open **Motion Checks**. One pass checks for unintended overlap, loss of contact or support, and discontinuities. Use the preview range to check a local edit.

## JavaScript library

The [motion library](https://github.com/tunabirgun/NEngine/blob/v0.5.1/blender/examples/body_motion.md) connects JavaScript character animation, Blender activities and local motion capture. Use `characters.sampleBodyMotion` to export a performance for the dressed GNM Body rig.

The Three.js engine uses native ESM. It evaluates a pose from `(frame, tLocal)` so you can seek, play backwards or distribute frames across workers. The sections below describe the JavaScript API and its capture tools.

---

## JavaScript architecture

```text
                        ┌───────────────────────────────────────┐
                        │            src/themes/                │
                        │  OKLab/OKLCH · WCAG 2.1 · Swatches    │
                        └───────────────────┬───────────────────┘
                                            ▼
┌───────────────────────┐   ┌───────────────────────────────────────┐   ┌───────────────────────┐
│     src/runtime/      │   │              src/core/                │   │    src/kinematics/    │
│  Apple Silicon Probe  │──▶│  Atelier PBR · BatchedMesh · Camera   │◀──│  Springs · 2-Bone IK  │
│  Zero-GC Scratch Pool │   │  Lighting Rig · TBDR Finish · Overlay │   │  3-Bone Spine · Gait  │
└───────────────────────┘   │  Seek-Safe Director & FNV-1a Digest   │   │  Pendulum · Wind/Curl │
                            └───────────┬───────────────┬───────────┘   └───────────┬───────────┘
                                        ▼               ▼                           ▼
                        ┌──────────────────────┐  ┌─────────────────────────────────────────────┐
                        │    src/library/      │  │              src/characters/                │
                        │  6 Room Shells       │  │  Sculptural Figures · Tailored Wool/Linen   │
                        │  Sculptural Trees    │  │  2-Mesh Hands · Beveled 4-Rocker Footwear   │
                        │  14 Furniture Pieces │  │  Living Idle Engine · Motion Controllers    │
                        │  25+ Props & Tools   │  └──────────────────────┬──────────────────────┘
                        │  Safe Placement      │                         │
                        └──────────┬───────────┘                         │
                                   └──────────────────┬──────────────────┘
                                                      ▼
                        ┌───────────────────────────────────────────────┐
                        │               src/validation/                 │
                        │  22-Gate Spatial Auditor · SpatialHash2D      │
                        │  Scalar SAT-OBB · Local BVH Occlusion         │
                        │  Manifold & Motion Probes · P-Core Parallel   │
                        └───────────────────────┬───────────────────────┘
                                                ▼
                        ┌───────────────────────────────────────────────┐
                        │                src/capture/                   │
                        │  GOP-Aligned Sharded WebCodecs / VideoToolbox │
                        │  4x4 Subpixel Jittered AA · ffprobe Verifier  │
                        └───────────────────────────────────────────────┘
```

---

## Apple Silicon Native Optimizations

NEngine is engineered specifically to exploit Apple Silicon's Tile-Based Deferred Renderer (TBDR), Unified Memory Architecture (UMA), and heterogeneous CPU/Media Engine clusters while maintaining clean cross-platform fallback on Linux and Windows:

- **Hardware Auto-Profiler (`nengine/runtime`):** Reads macOS `sysctl` (`hw.perflevel0/1`, `hw.memsize_usable`) and `system_profiler` GPU/Metal metadata across M1–M4 (`Performance + Efficiency`) and M5+ (`Super + Performance`) topologies to right-size capture shards, VideoToolbox queues, and P-core audit worker pools.
- **Multi-Draw Static Batching (`createBatchedStaticGroup`):** Merges static room, furniture, and prop geometry per `(material, shadowFlags)` into `THREE.BatchedMesh` via `WEBGL_multi_draw` with per-object frustum culling (falling back seamlessly to `mergeGeometries` when `WEBGL_multi_draw` is unavailable).
- **TBDR-Friendly Anti-Flicker Render Pipeline (`createRenderPipeline`):** PSO material sorting, shadow-state hashing to skip redundant shadow-map renders on static frames, fixed-slot light pooling (zero shader recompiles across mood glides), highlight shoulder compression (`<= 243` sRGB), manual bilinear depth-contour anti-aliasing (eliminating sub-pixel outline shimmer on vertical edges and glass mullions), and `4`-pass × `4x` MSAA (`16x` effective AA) subpixel jitter accumulation.
- **Zero-GC Per-Frame Hot Loops (`createScratchPool`):** Pre-allocated `Float32Array`/`Float64Array` ring buffers and reusable `Vector3`/`Quaternion`/`Matrix4` pools keep kinematics solvers, figure posing, and spatial audits allocation-free over long 60 fps timelines.
- **GOP-Aligned Sharded Capture (`nengine/capture`):** Partitions timelines on exact `120`-frame GOP boundaries across bounded hardware-accelerated Chrome + WebCodecs VideoToolbox workers and concatenates shards losslessly with `ffprobe` verification.

---

## JavaScript quickstart

Use **Node.js 22 or later** and **Three.js 0.179.0 or later**. Download the JavaScript tarball from the release and install it from the directory containing the download.

```bash
npm install ./nengine-0.5.1.tgz three
```

```js
import * as THREE from 'three';
import {
  createAtelier,
  nightStudyTheme,
  library,
  characters,
  validation,
} from 'nengine';

// 1. Build a theme-driven procedural PBR atelier (1:1 metres, Y-up)
const K = createAtelier(nightStudyTheme);
const stage = new THREE.Group();

// 2. Construct an architectural shell, ergonomic desk + chair, and safely placed props
const shell = library.createStudyShell(K, stage, { name: 'Study' });
const desk = library.createExecutiveDesk(K, stage, { name: 'Desk', x: -0.5, z: -0.4, yaw: Math.PI });
const chair = library.createStudyChair(K, stage, { name: 'Chair', x: -0.5, z: -1.02 });
library.pairChairToDesk(chair, desk); // Enforces >= 220 mm ergonomic knee clearance

const lamp = library.placePropSafely(
  library.createBankerLamp(K, null, { name: 'Lamp' }),
  desk,
  { u: 0.16, v: 0.75 },
);
const folio = library.placePropSafely(
  library.createManuscriptFolio(K, null, { name: 'Folio' }),
  desk,
  { u: 0.54, v: 0.70 },
);
const lantern = library.createEmberLantern(K, stage, { name: 'Lantern', held: true });

// 3. Create an articulated sculptural figure and evaluate frame-pure kinematics
const scholar = characters.createFigure(K, stage, {
  name: 'Scholar',
  coat: 'overcoat',
  wardrobe: 'slate',
  collar: 'turtleneck',
  glasses: true,
  hair: 'swept',
});

const seat = characters.seatSpecOf(scholar, chair);
const risePose = characters.poseSitStand(scholar, { seat, u: 0.35 }); // Schenkman pre-seat-off lean
scholar.applyPose(risePose);

// Animate isometric conical page turn & coupled lantern swing
folio.userData.api.setPageTurn(0.42);
lantern.userData.api.setSwing(0.08, -0.05);

// 4. Verify zero spatial violations & watertight outward manifolds (pure CPU)
const spatial = validation.auditSceneSpatial(stage);
const manifolds = validation.auditManifolds(stage);
console.log({ spatialOk: spatial.ok, manifoldsOk: manifolds.ok, solids: manifolds.checked });
```

---

## One-Piece Clothing

Figures wear clothes in one piece: sleeves and trouser legs bend without a joint, cloth hangs: a coat opens in front below its last button, falls over the lap and the edge of the seat, and drops from the chest when its wearer bends. It costs about 1 to 1.5 ms a figure and frame. For a crowd, or figures that stay small in the picture, use `garments: 'panels'`: about four times cheaper, made of separate solids whose joints show from near.

`coat` chooses the cut (`GARMENT_CUTS`: shirt, waistcoat, jacket, overcoat, frockCoat, cardigan, skirt, dress, longRobe, wrappedRobe); `apron: true` adds a bib apron, `apron: 'waist'` a waist apron. `figure.garments` holds the draped parts and `figure.panels` holds only `null`s; code that turns `figure.panels.apronFront` or reads other panel meshes needs `garments: 'panels'`.

For your own cut, build a simple figure (`garments: 'panels'`) and call `dressFigure()` (uses `K`, `stage`, `characters` from Quickstart; `linen = K.mat('#D8CFC0')`, `cotton = K.mat('#E6E2D8')`):

```js
const cook = characters.createFigure(K, stage, { name: 'Cook', coat: 'shirt', garments: 'panels' });
characters.dressFigure(K, cook, {
  top: { material: linen, hem: -0.10 },
  apron: { material: cotton, hem: -0.36, bib: 0.37 },
});
```

`top.spare` is the share of extra width at the hem that stands in folds; `top.cloth` (or `material.userData.cloth`) names a cloth of the softness table, such as `'denim'`, and its bending stiffness sets how many folds there are. `node tests/test_hanging_cloth.mjs` checks length, width, calm and that no trousers show through.

Lengths are rig units from the hip joints. The cloth is computed from the pose alone, so always pose the figure through `figure.applyPose(pose)`. `node tests/test_clothing.mjs` checks closed surfaces, legs inside the cloth and order-independent evaluation.

The knee follows the foot unless you say otherwise: `pose.feet[i].knee` points it, `pose.feet[i].quat` turns a shoe that is off the ground (used together with `anklePos`). `legJoints(figure, pose, i, out)` reads hip, knee and ankle as drawn. Legs in one-piece clothes are soft: where they lie on each other they flatten and do not pass through. Legs of simple figures are hard. A pose that presses the legs further than flesh gives is reported by `auditBodies()` as `LIMB_CRUSHED`, and `characters.pressOf(figure)` says where and how far: move the pose apart.

## Soft Things

Uses `K`, `stage`, `library` from Quickstart and time `t` in seconds:

```js
const bed = library.createFeatherBed(K, stage, { x: -2 });
stage.updateMatrixWorld(true);
library.pressSoft(bed, [{ at: [-2, 0.55, 0.12], shape: 'buttock', load: 590, since: 1, until: 4 }], t);
```

`pressSoft()` dents cushions, seats, backs and mattresses by weight (`load` in newtons) and lets them come back afterwards (down keeps its dent unless it is built with `markStays: 0`); it is a pure function of the contacts and `t`, and things nobody presses stay as they are. Call `prepareSoft(thing)` before `bakeStaticGroup()`, and use `seatSinkOf(thing, { mass })` when a heavier or lighter person should sit deeper than the `sink` of the seat anchor says. `softnessLevel('oak')` gives 0 (hard) to 5 (very soft) for the things in `SOFTNESS_TABLE` (all but four that flow or lie loose, such as honey); every value there names its basis, `est` is an estimate, and `null` means not known. The values are for drawing, not for engineering or medicine.

Arms in one-piece clothes hang at ease beside the body and rest flush on the lap when seated; coats, skirts, aprons and trouser legs give way softly up to 30 mm under a hanging arm (`figure.garments.armYield`). When placing a hand yourself, call `clearArms()` while planning or pass `body: true` to `comfortSpin()`, and verify with `auditBodies()`.

## Shoes and Boots

Uses `K`, `stage`, `characters`, `library`, `validation` from Quickstart, and `poseFrame = (frame) => { ... }` to pose `ada` for each frame:

```js
const ada = characters.createFigure(K, stage, { name: 'Ada', footwear: { kind: 'chelsea', color: '#22201F' } });
library.createFootwearPair(K, stage, { kind: 'derby', color: '#5A3420', length: 0.29, x: 0.6 });
console.log(validation.auditWornFootwear(ada, { frames: 180, evaluate: poseFrame }).violations);
```

`FOOTWEAR_KINDS` holds 11 kinds built on one last: `oxford`, `derby`, `loafer`, `monk`, `workBoot`, `chelsea`, `longBoot`, `pump`, `strapShoe`, `sneaker` and `slipper`. As props they stand on the ground with a lining and a full heel; `segments: 36` halves the points for a shelf in the distance. On a figure (`footwear: { kind }` or `characters.wearFootwear()`) the same shoe bends at the ball of the foot, a boot follows the shin, a short boot goes under the trousers and a long one over them, with simple and with one-piece legs. The ankle leaves room for a heel of 40 mm at 1.77 m body height, so higher heels are worn at that height; `sock` colours what shows between shoe and trousers. Without the option a figure keeps its plain shoes. `auditFootwear()` and `auditWornFootwear()` check the sole on the ground, size, side, holes and the trouser hem. `showcase/footwear_sheet.js` shows every kind from three sides and worn, and `node tests/test_footwear.mjs` walks all of them on three bodies.

## Hair, Beards and Headscarves

Uses `K`, `characters`, `validation` from Quickstart, a `figure` with `pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 })`, and `poseFrame = (frame) => figure.applyPose(pose)`:

```js
const hair = characters.dressHair(K, figure, { model: 'sidePart', color: '#4A3A2E', age: 58, face: 'moustache', seed: 7 });
const surface = characters.createHeadSurface(figure);
characters.layHandOnHead(figure, surface, pose, 0, { phi: -100, y: 0.05 });
const hairReport = validation.auditHair(figure, { frames: 240, evaluate: poseFrame, touch: 0 });
console.log(validation.formatHairAudit(hairReport));
```

`dressHair()` gives a figure one of 23 cuts and scarves (`HAIR_STYLES`) and, if wanted, one of 7 kinds of face hair (`FACE_HAIR`); put hat, glasses and clothes on first, or pass the same options as `hair` to `createFigure()`. `HAIR_EXAMPLES` holds a starting point for every cut. `age` sets a typical share of grey and a typical `density`, and `grey`, `density`, `color`, `roots` and `tips` override it. Loose hair hangs from the pose alone and lies on the back when the head leans back; `hair.setAir(phase)` moves it in a light breeze. No cut hangs a single strand over the face, and the sides of `fade` are one calm tone, because both read as scratches or flicker at a distance. `hairFingerprint(hair)` returns 16 hexadecimal characters that change with the shape or colour of a head and with nothing else, so a list taken before and after a change shows which heads it touched. `createHeadSurface()` measures the head with everything on it, `layHandOnHead()` rests a hand there with an easy wrist, and `keepHandOffHead()` clears one that passes by. `auditHair()` checks hair against head, face, hat, clothes and hands and prints how many points it measured; a check that measured nothing fails. Materials with colours in their vertices need `steadyVertexColors()` from `nengine/core`, or narrow triangles flash single dots; `auditVertexColors()` finds those without it. `node tests/test_hair.mjs` runs all checks with their planted faults, and `showcase/hair_sheet.js` shows every cut from the front, the side and the back.

For a walk, call `hair.setAir(phase, pitch, roll)` after `figure.applyPose(pose)`. The optional pitch and roll are angles in radians. The loose hair swings before it settles against the back. Calling the method twice with the same pose and angles gives the same result.

## Articulated Hands

`createFigure(K, stage, { hands: 'articulated' })` replaces the mitt with a five-digit hand: one watertight mesh and one draw call per hand, 21 joints with active ranges of motion. Every controller and `HAND_PRESETS` entry works on it unchanged. The mitt stays the default.

Uses `K`, `stage`, `library`, `characters` from Quickstart, `anchorsOf` from `'nengine/anchors'`, `bottle = library.createBottle(K, stage)`, and time `t` in seconds:

```js
const reader = characters.createFigure(K, stage, { name: 'Reader', hands: 'articulated' });
const pose = reader.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

// Named poses, fingers fitted to an object of a given size, or a grip on a tagged object
pose.hands[0].shape = 'tripod';
const { shape } = characters.fitCylinderGrasp({ radius: 0.034, figure: reader });
const grip = anchorsOf(bottle).grips[0]; // from 'nengine/anchors'
characters.placeGrasp(pose.hands[0], characters.fitGrasp(grip, { figure: reader }), grip, reader);

// Reach that opens past the object, peaks at 72 to 81% and closes inside the joint-rate limits
const reach = characters.createReachGrasp({ grasp: shape, duration: 1.2 });
const buffer = characters.createHandShapeBuffer();
pose.hands[0].shape = reach.sample(t, buffer);
```

- **Size:** finger girth follows the figure's `build`. `handGirth` and `handTaper` override it, and grips fitted with `{ figure }` or `{ form }` use the same dimensions.
- **Fitting:** `fitCylinderGrasp()`, `fitSphereGrasp()`, `fitPinchGrasp()`, `fitTripodGrasp()`, `fitScissorGrasp()` and `fitGrasp()` for any cylinder, sphere or slab in the grip frame, or a `grips` or `handle` anchor. `shape.contact` is the point that lands on the hand target, the object centre for grips. For per-frame use, `fitGraspInto()` and its siblings write into a `createGraspBuffer()`.
- **Blending:** `blendHandShape()` and every controller route articulated fingers around each other, so no blend between library poses or presets pushes one digit through another.
- **Motion:** `planHandTransition()`, `createReachGrasp()`, `createFingerPress()`, `createThumbSwipe()`, `createIndexPoint()`, `createFingerCount()` and `createGripDrift()` plan once and sample into a reusable buffer. Rates come from `MOTION_LIMITS`; pass `tier` as `'calm'`, `'everyday'` or `'expressive'`, and `figure` when its `build` is not average.
- **Checks:** `auditHandRange()`, `auditHandRates()`, `auditHandSelfOverlap()` and `auditHandObjectContact()` in `nengine/validation`. `auditMotionEnvelope()` includes finger joint rates for articulated figures.

Fingers need time between two grips, up to 0.7 s from a full grip to a pinch. When two contacts of one hand follow each other faster, `planInteraction()` lets the change run on into the second one and says so in `plan.warnings`; when even that is too short it refuses the plan and names the time that is missing. A gaze lets go when its target passes behind the back.

---

### Choosing and animating a grasp

The 33 entries in `characters.GRASP_TYPES` use the numbering in [Feix et al., Figures 4 and 5](https://www.eng.yale.edu/grablab/pubs/Feix_THMS2016.pdf#page=5). Each identifies the primary contact digits, thumb posture and type of opposition. Digit 0 is the thumb. The object dimensions and selection thresholds are adjustable animation defaults. The gallery in `nengine/grasp-gallery` shows one fitted right hand per frame in numerical order.

Use `characters.selectGrasp({ geometry: 'sphere', diameter: 0.028 })` to choose a grip by size. Add `task: 'precision'` to handle a larger ball at the fingertips. Use `characters.fitGraspType(20, { figure: reader, diameter: 0.009, length: 0.14 })` to fit a writing tripod to a specific barrel. These fits are computed at setup. Reuse the solution as the anchor moves.

Existing `grips` and `handle` frames use the action, pose, radius and available length. A pull ring can rest on curled fingers, a button takes a single finger, and a sheet has opposing faces. For custom frames, set `gripShape` and optionally `task`, or choose `graspType` by number or name. Length runs along the frame's Y axis. Radius is half the diameter or the thickness of one half of a flat object. For disks, Y is the symmetry axis and `thickness` sets the axial span. Sizes are in metres. A uniform prop scale changes the fitted aperture. Set up a new interaction if the object changes size during the shot.

The following example uses the staged figure and bottle grip above. Place the bottle within reach before planning.

```js
const idle = t => characters.poseIdle(reader, pose, 'standing_waiting', t)
const action = characters.planGripInteraction(reader, idle, { hand: 0, anchor: grip, hold: 1.2 })
action.apply(action.contactAt)
const contact = validation.auditObjectGrip({ figure: reader, hand: 0, anchor: grip })
```

Call `action.apply(t)` after moving the object each frame. The hand opens on approach, stays attached from `contactAt` to `releaseAt`, loosens before `withdrawAt` and returns to the live idle at `duration`. All times are in seconds. The motion planner checks a sampled path against the fitted primitive. Use separate mesh checks for nearby obstacles, irregular handles or a prop that changes course. The scene's hands gate measures active contact bindings after inverse kinematics. Mitt figures retain their coarse shape and cannot supply a five-digit contact report.

The [ContactPose examples](https://contactpose.cc.gatech.edu/) illustrate how a task affects the contact pattern. Vehicle and drink controllers also draw on [steering positions](https://www.nhtsa.gov/sites/nhtsa.gov/files/steeringtechniques.pdf), [British Rowing's sculling technique](https://www.britishrowing.org/scullingfestivalskills/) and [wine glass handling](https://winefolly.com/tips/hold-wine-glass-civilized/). Run `npm run test:grips` to exercise mirrored contacts, moving targets and release paths.

### Clothing and worn loads

Continuous sleeves settle with gravity and gather on the inside of a bent elbow. Set `figure.garments.wind` to a scene wind field to move hems with the airflow relative to the wearer. A sheltered motion can pass `wind: null` to `characters.clothSwingForFigure`. Fit a backpack through `characters.applyCarry` or `characters.planCarry` with `mode: 'backpack'`. Straps, pads and buckles follow the dressed figure, including the last pose after deferred draping. The example in `nengine/grasp-transition` combines a worn pack, breathing idle and a handrail.

The garment work uses [CLOTH3D](https://arxiv.org/abs/1912.02792) and [CAPE](https://cape.is.tue.mpg.de/dataset.html) as references for varying clothing, body shape and movement. Broad drape and local compression folds draw on [TailorNet](https://virtualhumans.mpi-inf.mpg.de/tailornet/) and [wrinkles in coarse cloth](https://www.cs.ubc.ca/labs/imager/tr/2015/CoarseClothWrinkle/index.html). Cloth clearance follows the thickness principle in [Bridson et al.](https://www.cs.ubc.ca/~rbridson/docs/cloth2002.pdf). The implementation uses NEngine's geometry and constraint solvers. No external weights, datasets or runtime libraries are needed.

## People for Close Work

Work with fingers, such as a haircut or a board game, needs `createFigure(K, stage, { hands: 'articulated', upperBody: 'articulated' })`. With mitten hands the planners refuse; without the articulated upper body they warn, because the wrist then bends too far. `armPosture: 'relaxed'` lets the arms hang closer; clothes are already one-piece by default (use `garments: 'panels'` for crowds or distant figures).

- `hands: 'articulated'` — five-digit hands instead of mitts; required by `planBackgammon()` and the barber in `planHaircut()`, recommended for `planSweep()`.
- `upperBody: 'articulated'` — moving clavicles and shoulders that keep wrists in range; without it `planBackgammon()` and `planHaircut()` warn and `planSweep()` can exceed wrist limits.
- `armPosture: 'relaxed'` — lets hanging arms rest closer to the body.
- `garments: 'panels'` — switches from the default one-piece cloth to simple panel coats for crowds or distant figures.
- Talking, daily life and ball play work with the defaults of `createFigure()`.

Base poses come from three places: `figure.restPose({ x, y, z, yaw })` for standing or a plain seat, `characters.poseSitStand(figure, { seat: characters.seatSpecOf(figure, chair), u: 0 })` after `stage.updateMatrixWorld(true)` for a chair or stool, and `characters.poseStandingIdle(figure, base, t, options)` (or `characters.poseSeatedIdle(figure, base, t, options)`) for a living idle over a base.

## Sitting

People sit on a seat as it is drawn, not on its measures. `poseSettleBack(ada, { piece: chair, u: 1 })` moves the pelvis back until the back or the head touches the back rest, if the legs allow it; `poseSitAndSettle()` sits down, settles and rises again in one move. Feet stand flat, on the balls, on a rung or hang, hands lie on an arm rest, the thighs or the table, and flesh and cushions give as deep as `giveUnder()` says for their material. `fitSeat(ada, seatContextOf(ada, chair))` returns the pose together with what was found: `feet`, `back`, `lean`.

People do not all sit alike. `planSitting(ada, { seat: chair, way: 'crossed_knee', side: 'left' })` seats somebody by name, `planSitting(ada, { seat: chair, occasion: 'waiting', seed: 7 })` picks what people do there, and `seatRoom({ Ada: { figure, seat }, Ben: { figure, seat } }, { occasion: 'cafe' })` sees to it that neighbours differ. `pose(t)` or `base` of the plan goes into every activity: talking, tea, reading, a game. Hands rest in the lap or on the thighs with the elbows close to the trunk, never mirrored: `planSitting(ada, { seat: chair, hands: 'folded' })` names one of `HAND_RESTS` (`folded`, `wrist`, `one_in_lap`, `thighs`, `knee`, `between`), otherwise the seed picks one that fits, and neighbours in `seatRoom()` hold theirs differently. `waysFor(ada, chair)` tells what fits this person on this seat, with which leg, and why the rest does not; it draws each way once, so ask while you plan, not in every frame. For a kerb, a step or a wall give the measures: `seat: { top: 0.18, front: 0.22, width: 1.2, x, z, yaw }`. Crossed legs need one-piece clothes. `auditSitting()` checks that legs rest, feet stand and nobody slides off. `showcase/sitting_scene.js` is a waiting room with six people. On the floor, `cross_legged` and `knee_up` are only used when asked for by name (`byName: true`), since hems do not yet lie well over spread knees; in a jacket, `knee_up` and `kneeling` mostly do not fit.

## Talking and Listening

`characters.createTalk()` moves people who talk and people who listen. Give it the syllables measured in the recording and one entry per line. Head, trunk and breath follow the voice by themselves, listeners turn to the speaker after the first word, stay turned and answer once, and a hand is led through a few places whose strokes land on a stressed syllable. Movement runs on across the join of a loop.

Uses `characters`, `validation` from Quickstart, `core` from `'nengine'`, default figures `ada` and `ben` with `basePose` and `benBase` from `restPose()`, `camera = core.createStageCamera()` placed with `core.applyCamSpec()`, `faceOf(who, t)` returning each face's `[x, y, z]`, and time `t` in seconds:

```js
const words = characters.timeSyllables({ hello: { speaker: 'Ada', start: 1, end: 2.2 } }, {
  hello: { words: ['good', 'morning'], syllables: [{ word: 0, on: 0.1, off: 0.3, stress: 1 }, { word: 1, on: 0.5, off: 0.8, stress: 2 }, { word: 1, on: 0.9, off: 1.1 }] },
});
const talk = characters.createTalk({
  words, loop: 12, placeOf: (who, t) => faceOf(who, t), // stage point of a face
  view: { pixelsPerMetre: core.pixelsPerMetre(camera, 1080), height: 1080 },
  score: { lines: [{ line: 'hello', to: 'Ben', hands: { 0: [
    { hit: words.at('hello', 'morning'), take: 0.6, to: [0.12, -0.15, 0.34], shape: 'open', palm: 90 }, // [outward, up, forward] from the shoulder
    { to: 'home', start: words.end('hello', 'morning') + 0.1 },
  ] } }] },
});
ada.applyPose(talk.pose(ada, basePose, 'Ada', t)); // any seated, standing, walking or working pose
const evalTalk = (f) => {
  ada.applyPose(talk.pose(ada, basePose, 'Ada', f / 60));
  ben.applyPose(talk.pose(ben, benBase, 'Ben', f / 60));
};
const end = 12 * 60 - 1; // frames at 60 fps (loop and lines are seconds)
const talkReport = validation.auditTalk(validation.recordTalk({ Ada: ada, Ben: ben }, evalTalk, 0, end), talk);
```

Plan for the size at which people are seen. With `view`, movement grows in a wide shot up to a natural limit, and `talk.warnings` says when the camera has to come closer instead. One clear stroke on the main word is worth more than several small ones, many lines need no hands at all, and a rest may be as long as it likes. In `validation.recordTalk(figures, evalTalk, 0, end)`, `end` is a **frame** number, whereas `loop` and line times are in seconds. `validation.auditTalk()` finds even swinging, frozen or parked hands, strokes beside their syllable, turned elbows, twitches, listeners who look away and movement too small to see; `checked` counts what it looked at. It cannot tell whether a gesture suits its words, so watch the clip. `showcase/talking_scene.js` is a small example.

`auditTalk()` also looks at those who listen. A listener whose chest and head hardly move between the first word and a moment after the last, or who stands completely still for a second and a half, is reported as `LISTENER_STILL`; mark `still` where that is meant. Somebody who hears the speaker from far to the side is listed as a warning, because only the scene knows whether they should turn.

## Life Between the Lines

`characters.planLife()` keeps everybody busy before, during and after a talk and across the join of a loop. Each person gets small actions that fit the posture (`SMALL_ACTIONS`: look about, shift the weight, rub a knee, stretch the legs, pick lint from a sleeve, smooth the jacket, look at the wrist and more, or your own), an own pace and an own order. A speaker does nothing else, a listener only what keeps the face with the speaker, and rests may be as long as you like.

Uses `characters` from Quickstart, `words` from Talking and Listening, `lines` such as `[{ line: 'hello', to: 'Ben' }]`, and `placeOf = (who, t) => faceOf(who, t)`:

```js
const life = characters.planLife({ loop: 26, words, lines, people: {
  Ada: { posture: 'seated', does: ['rub_knee', 'stretch_legs', 'look_about'], rest: [0.5, 4] },
  Ben: { busy: [[4, 9, 'sweeps']], hands: [false, true] }, // busy times and hands are planned elsewhere
} });
const lifeTalk = characters.createTalk({ words, loop: 26, placeOf, score: { lines, actions: life.actions } });
```

`validation.auditLife(recording, life, { project, height })` finds people who turn into statues, move in step, repeat themselves or disturb a talk, and a loop that does not close. It also measures what can be seen: `characters.lifeTable(life, { every: 5, quiet })` returns `{ text, rows, empty, every, starts }` (it prints nothing) — `text` is a Markdown table of who does what in every five seconds, and `empty` marks the stretches in which a full plan still looks empty in the picture. `showcase/daily_life_scene.js` is a small example.

## Entrances and Exits

Nobody should appear, disappear, change clothes or jump while the camera can see them. `validation.auditAppearances()` follows people and things over every frame of a scene, the join of a loop included, and sends rays from the camera wherever something is switched, dressed anew or moved at one stroke. `validation.findHidden()` lists the frames in which the camera sees nothing of somebody: that is the time to exchange them.

Uses `stage`, `validation` from Quickstart, `ada` from Shoes and Boots, `camera`, an `evalFrame(frame)` posing function, and any watched `cart` object in `stage`:

```js
const options = { root: stage, camera, evalFrame, frames: 960, width: 1280, height: 720, watch: { Ada: ada.root, Cart: cart } };
validation.findHidden(options, 'Ada');            // [[0, 78], [300, 959]]
const appearanceReport = validation.auditAppearances(options); // { ok, violations, checked, events }
```

It sees meshes, not pictures: the shadow of a hidden person on open ground, or a mirror, still needs a look. `showcase/entrances_scene.js` lets four people pass with two walkers.

Checks that ask what the camera sees share one answer: a wall hides something only if it is drawn from the camera's side, at least half opaque, and stands between the thing and the camera. Give them your camera or the shot, and pose the scene through `director.evaluate(frame)`. `auditAppearances()` also looks at single parts, so one leaf that jumps or a button that vanishes is found with the mesh named.

`auditSightCrossings()` finds hands and tools of different people that seem to touch because one passes in front of the other. It reports a crossing that lasts a quarter of a second or longer while both are at least 8 cm apart. Name the owner of each tool, otherwise the hands that hold it are compared with it too. Move one of the two a little, or change the moment; `allow` is for crossings you want. It checks drawn meshes rather than finished pixels, so a passing scene can still hold a crossing a viewer notices. Shoulder and upper third of the arm are left out, because people who work on each other pass there all the time.

## Everyday Work

Work with a tool is planned from the tool: it goes where the job needs it, and the hands follow it. `characters.planSweep()` draws a broom over the ground in strokes of different length, presses its straw onto the ground, lifts it on the way back and takes leaves along.

Uses `K`, `stage`, `library`, `characters` from Quickstart, close-work `ada` with `basePose = ada.restPose({ x: 0, y: 0, z: 0, yaw: 0 })`, and time `t` in seconds:

```js
const broom = library.createBroom(K, stage, { length: library.fitBroom(1.70) });
const litter = library.createLitter(K, stage, { count: 120, area: [-0.4, 0.4, 0.4, 0.8] });
const work = characters.planSweep(ada, basePose, { broom, litter, bouts: [[1, 4], [9, 4]] }); // [start in s, strokes]
work.apply(t); // figure, broom and leaves; work.strokes has the times for the sound
```

The base may be a function of time, so that a person steps on between two bouts. `characters.auditSweep(ada, work)` measures hands, wrists, straw, legs and pace. For any activity, `validation.auditMotionEnvelope()` compares the pace with recorded people and `validation.auditDarts(validation.recordTalk({ Ada: ada }, evalFrame, 0, end))` finds limbs that twitch. `showcase/sweeping_scene.js` is a small example.

`library.createDustpan()` adds a long-handled dustpan sized with `library.fitDustpan(stature)`, and `litter.userData.api.put(i, position, quaternion)` places a leaf at any 3D pose for heaps or inside a pan. On sloped paving, pass `ground: (x, z) => y` in stage metres to `createLitter()`, `planSweep()`, and `auditSweep()`; `planSweep()` also returns `warnings` covering every frame (wrists, reach, speed, leg room, and uneven ground). Limit: `planSweep()` fits a single tangent plane under the broom head per frame, so it suits smooth slopes and warns with `GROUND_UNEVEN` when rough cobbles, gutters, kerbs, or steps rise more than 3 mm or dip more than 5 mm from a plane (`auditSweep()` catches any buried bristles).

A board game is played by its rules. `characters.playBackgammon({ seed, turns })` throws seeded dice and chooses legal moves, `characters.planBackgammon()` lets two seated people play them: they pick up the dice, shake and throw, take each checker by its rim and set it down, and watch each other's moves.

Uses `K`, `stage`, `library`, `characters` from Quickstart, table surface height `tableTop` in metres (e.g. `0.70`), close-work `ada` and `ben` with seated poses `adaSeated` and `benSeated`, and time `t` in seconds:

```js
const set = library.createBackgammonSet(K, stage, { y: tableTop });
const game = characters.playBackgammon({ seed: 3, turns: 4 });
const play = characters.planBackgammon({ set, game, players: [{ figure: ada, base: adaSeated }, { figure: ben, base: benSeated, hand: 1 }] });
play.apply(t); // both people, thirty checkers and two dice; play.sounds has the times for throws and checkers
```

Give your own game as `{ start, turns: [{ player, dice, steps }] }`; `characters.replayBackgammon()` says what is wrong with it. `characters.auditBackgammon(play)` measures fingertips, checkers, dice and the board after every turn. Bearing off is not included. `showcase/backgammon_scene.js` is a small example.

Ball play is planned from the ball. `characters.planBallPlay()` lets people pass a football round on level ground: it rolls, or flies and bounces, slows down by itself and is stopped under the sole, held, rolled a little and played on with the inside of the foot or chipped with the toe.

Uses `K`, `stage`, `library`, `characters` from Quickstart, default figures `ada` and `ben`, and time `t` in seconds:

```js
const ball = library.createFootball(K, stage);
const round = characters.planBallPlay({ ball, players: [{ figure: ada, x: -1.4, z: 0, yaw: Math.PI / 2 }, { figure: ben, x: 1.4, z: 0, yaw: -Math.PI / 2, foot: 1 }],
  passes: [{ to: 1 }, { to: 0, kind: 'chip' }] }); // the ball starts with player 0
round.apply(t); // the people and the ball; round.sounds has kicks, stops and bounces
```

Nobody walks: a pass has to come and go within 40 degrees of the way a player looks, and the plan says so when it does not. `characters.auditBallPlay(round)` measures the surface of the shoes against ball and ground, standing feet, balance and the way of the ball. `showcase/ball_play_scene.js` is a small example.

A haircut is planned on the measured head (see `createHeadSurface()`). `characters.planHaircut()` finds a place to stand and a hold for both hands, then cuts scissors over comb: the comb rises through the hair, the blades shut along it, and the next stroke begins beside the last one. Tools and hands follow the head when it moves.

Uses `K`, `stage`, `library`, `characters` from Quickstart, close-work barber `ada`, seated client `ben` with `benSeated` and `benNow = characters.poseSeatedIdle(ben, benSeated, t, { loopPeriod: 12, seed: 'Ben' })`, and time `t` in seconds:

```js
const scissors = library.createHairScissors(K, stage);
const comb = library.createComb(K, stage);
const cut = characters.planHaircut({ barber: { figure: ada }, client: { figure: ben, base: benSeated }, scissors, comb, phi: 170 }); // 180 is the back of the head
cut.apply(t, { client: benNow }); // cut.sounds has the snips
```

It is made for short hair at the back and the sides and for a right-handed barber. Read `cut.warnings`: it says when a wrist would be bent too far, a hand has no room or the hair stands out too far. The hair itself does not get shorter. `characters.auditHaircut(cut)` measures fingers in the rings, comb, blades, head and both bodies. `showcase/haircut_scene.js` is a small example.

`characters.planHandover({ prop, giver, taker })` lets one person give a thing to another as real pairs do: the two hands take different roles, close together and at an angle. One hand drapes over a bottle, the other supports it from below; a book or a saucer is held by one edge and taken at another, thumb on top; something small is let down into an open palm, which closes on it. The giver's grip anchor says where the giver holds; for such things the planner finds the taker's place itself. Things with two handles of their own are still held by both anchors. The thing then follows the taker, down to `lay` if you name a place. It refuses with a `RangeError` that says what to change when no natural movement is found, and `auditHandover()` tells when the thing floats, jumps or is pulled out of closed fingers.

## Stone Paving

Uses `K`, `stage` from Quickstart:

```js
import { createGully, createKerb, createPaving } from 'nengine/streetscape';

const gully = { at: [-1.33, -2.6], size: 0.3 };
const street = createPaving(K, stage, {
  rect: [-1.5, 1.5, -3, 3], height: (x, z) => 0.03 * z + 0.025 * (x + 1.5), year: 1995,
  main: { stone: 'basalt', lay: 'arcs', age: 80 }, gutter: { side: 'minX' }, gullies: [gully], open: ['minZ'],
  repairs: [
    { cause: 'pipeTrench', at: [0, 1], turn: Math.PI / 2, age: 9, stone: 'greyBlock', lay: 'herringbone' },
    { cause: 'gully', ...gully, size: [0.56, 0.56], turn: 0, stone: 'darkBasalt', lay: ['rows', { l: 0.1, w: 0.1 }] },
  ],
});
const ground = street.userData.api.heightAt; // for feet, wheels, kerbs and gullies
createKerb(K, stage, { from: [-1.575, -3], to: [-1.575, 3], ground: (x, z) => ground(-1.5, z) });
createGully(K, stage, { ...gully, ground });
```

`createPaving()` lays a street stone by stone in one of seven ways (`LAYINGS`: rows, slabs, arcs, herringbone, zigzag, offcuts, rings) and mends it in other stones, as streets really are. A repair is an event with a cause: `planPatch()` decides its outline, its edge and how far it has sunk, and the paving closes the hole with stones of their own size, direction and joints. `stepMax` limits the step at its edge. Lengths are measured along the slope, so a sett on a hill is as long as one on the flat; steps, gutters and the fall towards a gully are real geometry. Stones come from a register with the years and places they were used in; `registerStone()` adds local ones, and `stoneKeys({ year, place })` lists what fits. `createKerb()` sets kerbstones of mixed length that follow the ground and can be lowered at a crossing, `createGully()` a cast grate over a shaft. `auditPaving()`, `auditKerbs()` and `auditGullies()` in `nengine/validation` check sizes, repairs, periods, standing water, kerbs and grates and say how much they measured; pass `stage` (the parent that holds paving, grate and kerb) to `auditKerbs()` and `auditGullies()`, not `street` alone. `node tests/test_paving.mjs` runs them with their planted faults; `showcase/paving_sheet.js` shows four streets.

## Fixed street scenes

Use `post1080` for 1080 × 1440 portrait frames. For Blender, see the [street direction guide](https://github.com/tunabirgun/NEngine/blob/v0.5.1/blender/examples/street_direction.md) and [winter walk](https://github.com/tunabirgun/NEngine/blob/v0.5.1/blender/examples/winter_walk.py). The guide covers historical placement, props, staging, native and GNM characters, contact and camera checks.

## Deliver a case across a rainy street

The [street delivery example](showcase/street_service_scene.js) uses the 1878 gas-lit street. A sender puts a case on a parked trolley. A porter takes it between two shelters, then a clerk lifts it and passes it to a customer. Import `createScene` from `nengine/street-service` or capture a frame from the checkout.

```sh
node bin/nengine.mjs still showcase/street_service_scene.js --fps 30 --frame 327 --out delivery.png
```

Use `library.createStreetShelter`, `createServiceTrolley` and `createLiddedBox` separately or load `library/street_service` through `runtime.loadCatalogs`. The trolley travels along local +X from its construction pose. Its upper deck is the first rest anchor. The case has two opposite grips and a fixed lid.

1. Create the figure with `hands: 'articulated'`. Place the figure and trolley under the same parent on level ground. Call `characters.planTrolleyPush(figure, trolley, { distance, depart, arrive, fps })`. Distance is in metres and times are in seconds. Both hands start and finish on the bar. Each thumb wraps around the near side and the other four fingers curl over the far side.
2. Call `characters.planSupportTransfer({ prop, support: trolley, footprint, settle, depart, arrive, lift })`. Supply the rectangular footprint's `width`, `depth`, local base height `bottom` and centre-of-mass height above the base `comHeight`. Use `x`, `z` and `yaw` to offset and turn the load on the deck. The static friction coefficient `mu` defaults to 0.5.
3. On each seek, call `push.apply(t)`, evaluate the hands and call `transfer.place(t)` last. It controls the prop from `settle` through `lift` without changing its parent. Outside that window the hand controller owns the prop. Use `transfer.target(position, quaternion)` for the world pose at either stop.

Pass `supportTransfers: [transfer]` to `validation.auditScene`, or run `validation.auditSupportTransfers` alone. Include consecutive frames from before set-down through after pickup, with at least two frames at each stop. The check measures deck-relative slip, spin, gap, penetration, overhang and abrupt changes. Its friction and tipping estimates assume a rigid load and omit rotational inertia. Keep `characters.auditHandover` for finger contact. Use `validation.auditTrolleyRoute(push, obstacles)` for the straight sweep of the trolley against fixed furniture solids. Check people and cargo separately.

After each pose, `validation.auditTrolleyGrip(push)` checks which side of the bar each digit wraps around and measures its distance to the rail. The scene audit also picks up `supportTransfers` returned by a single-world scene or declared on a director world.

For Blender, `transfer.contactSpec(fps, firstFrame)` returns fields for `SupportContactSpec`. Use the same names on the two rigid mesh objects in Blender. Geometry and baked actions stay in their original scene.

### Rain and shared surfaces

Pass the same array of `shelter.userData.api.rainRoof()` rectangles to `library.createRainfall` as `surfaces` and `core.createSurfaceWeather` as `shelters`. The gas-lit street accepts `shelters` in its own coordinates. Use level axis-aligned roofs and light wind. Each rectangle gives the X and Z bounds and top height `y`. A sloping awning can set `yEnd` at the far Z edge. Rain lands on the slope and the material mask reaches the lower edge. The mask estimates vertical exposure and does not trace wind around walls.

The surface shader combines up to 12 roofs before softening the boundary. Use `feather: 0` for sharp edges. For moving objects, bake `weather.wetnessAlong(t => surfaces.exposureAt(x(t), y(t), z(t)))` once and feed the returned function's value to a separate surface material at each seek. Wet objects dry gradually under cover.

For pieces cut from a continuous surface, call `core.applyAssemblyUVs(mesh, frame, scale)` on each piece after positioning it. Use a shared, unscaled reference object and matching texture repeat settings. Projection is baked into a geometry copy, so moving the whole assembly preserves grain. Separate boards can use different offsets. The function targets ordinary rigid meshes with box-projected materials.

## Snow on terrain

Use the same local coordinates for the terrain, snow cover and falling flakes. With `K` and `stage` from the quickstart, call `snowAt(t)` with scene time in seconds.

```js
import { core as winter, library as L } from 'nengine';

const weather = winter.createWeather({ timeline: { preset: 'snowfall', toward: 90 }, start: { snowDepth: 0.03 } });
const hill = L.createTerrainField(K, stage, { width: 3, depth: 2, step: 0.025, height: (x) => Math.exp(-8 * x * x) });
const cover = L.createSnowCover(K, stage, { field: hill.userData.info.field, drift: [1, 0] });
const flakes = L.createSnowfall(K, stage, { seed: 7, surface: cover.userData.api.heightAt });
cover.userData.api.setFootfalls([{ time: 0.5, x: 1, z: 0, yaw: 0 }]);
function snowAt(t) {
  const { snow, snowDepth } = weather.at(t);
  cover.userData.api.setDepth(snowDepth);
  cover.userData.api.setTime(t);
  flakes.userData.api.update(t, { intensity: snow, wind: weather.wind });
}
```

`setDepth` takes the total open-sky depth in metres, independent of the number of visible flakes. A fixed `drift` gives X and Z travel per metre fallen. Nine rays estimate shelter, then steep slopes shed snow to neighbouring cells without losing mass at the edges. This adapts Paul Fearing's [exposure and stability model](https://cgl.ethz.ch/Downloads/Seminar_Arbeiten/2002_03/fearingSiggraph2000.pdf) to a regular grid. For a custom deposit, pass an array of depths in the field's row order to skip the exposure step.

Use sole centres in local metres, with yaw in radians from +Z towards +X. Pass all landings once. A heel presses before the toe, leaving a compacted centre and a raised edge. The first depression of each point persists until the list is replaced. A different `surface` such as `tile` leaves the snow untouched. On a settled surface call only `setTime` as the playhead changes.

Flakes follow the wind timeline and disappear on contact. For moving receivers, supply `surface(x, z, t)` and set `collisionStep` below the shortest crossing time (default 1/24 second). The example uses the current snow surface throughout each flight.

## Painted Signs

Uses `K` from Quickstart, a `scene` group holding `wall`, and an `evaluate(frame)` callback:

```js
import { createSheetAtlas, createSign } from 'nengine/streetscape';
import { auditSignsSeen } from 'nengine/validation';

const atlas = createSheetAtlas(K); // one texture for the street
createSign(K, wall, {
  variant: 'script_panel', years: 10, atlas, x: 0, y: 2.8,
  lines: [{ text: 'Çiçekçi', hand: 'script', edge: '#F6EFD9', shade: '#C98F1F' }],
  side: [{ text: 'ÇELENK' }, { text: 'BALKON ÇİÇEĞİ', ink: '#9A1F46' }],
});
createSign(K, wall, { variant: 'shaped_blade', shape: 'arch', picture: 'shoe', lines: [{ text: 'SHOE REPAIRS', hand: 'narrow' }], atlas, x: 2, y: 2.8 });
atlas.finish(wall);

auditSignsSeen(scene, { view: { direction: [1, 1, 1] }, frames: [0, 60, 120], evaluate });
```

A sign painter's letters are strokes, not type. `strokeLine()` writes them in one of six hands (`quick`, `square`, `narrow`, `wide`, `leaning`, `homemade`; more with `registerHand()`) or as joined `script`, with every letter of Turkish and English and the accents of other Latin alphabets. Lines are lists: each has its hand, ink, block shade and contour and is stretched to the width of its field. The boards that carry them are tin on laths, domed enamel, glass gilded from behind with ridged letters (`paintRidged()`, any outline face), film on aluminium, boards of any outline on an iron arm (`BOARD_SHAPES`), city plates, price boards, window lettering, cards and a tray. `weatherSheet()` ages a sheet by a list of effects (`WEATHER_EFFECTS`): sun, runs, scratches, chips, breaks, threads of rust, specks, lifting film. `auditBrushLettering()` checks that every letter exists, joins, and keeps its marks clear; `auditSignsSeen()` sends rays from the lettering to the camera through a loop and names what covers it. `node tests/test_signs.mjs` runs both with their planted faults; `showcase/sign_sheet.js` shows the wall and the alphabets.

## True Mirrors

Uses a scene `root` holding a mirror `frame` group with its `glass` plane mesh, camera spec `shot = { azimuth, elevation, halfHeight }`, and world `lighting` and `update` callback:

```js
import { aimMirror } from 'nengine/core';
import { auditMirrors } from 'nengine/validation';

const { yaw, pitch } = aimMirror({ at: [0, 1.02, -0.5], target: [0, 1.23, 0], camera: shot }); // shot: { azimuth, elevation, halfHeight }
frame.rotation.set(pitch, yaw, 0, 'YXZ');
glass.userData.nxMirror = { normal: [0, 0, 1], age: 0.5, beyond: ['#6E655A', '#8FA3AE'] };
const world = { name: 'room', root, mirrors: [glass], lighting, update };
const mirrorReport = auditMirrors(root, { camera: shot, shows: [{ mirror: glass.name, points: [[0, 1.23, 0]] }] }); // points lie on the surface to be seen, not inside a head
```

A flat mesh listed in `world.mirrors` reflects the scene. Each glass has a picture of its own, framed to its pane and twice as fine as the pane is in the frame, so small mirrors stay sharp and several can hang in one room; a mirror seen in another stays dull. A parallel camera looks into a mirror in one direction only, so its place has to be planned: an upright mirror under a camera at 33 degrees looks 0.65 m down for every metre away and shows the ground close to it. `aimMirror()` turns a glass so that the camera sees a chosen point in its middle, `mirrorSight()` tells where a glass looks, and `seenInMirror()` where on it a point appears. `age` from 0 to 1 greys the silver and lets dark spots in from the edge; `beyond` colours what lies past the end of the scene. `auditMirrors()` needs `halfHeight` in `camera` (or a parallel Three.js camera); give `shows` points on the surface that is to be seen, not in the middle of a head. It follows the line of sight into every glass and out again and reports mirrors that are turned away, blocked, too small or empty, or that lost what they should show. `node tests/test_mirror.mjs` runs it with its planted faults; `npm run test:pixels` needs Chrome and proves on drawn pictures that a mirror changes nothing outside its pane; `showcase/mirror_scene.js` shows a face in an aimed mirror.

## Karaköy waterfront

The [Karaköy scene](showcase/karakoy.js) opens on a 59-second portrait cutaway. The camera stays fixed while a sea taxi passes, passengers move between the shore and terminal, gulls bank over the boats and two dolphins surface in succession. At 24 fps the shot contains 1,416 frames. The camera fits the whole block, including the section below the water.

```js
import { createScene, conversation } from 'nengine/karakoy';

const { director, totalFrames, world: quayWorld } = createScene({
  width: 1080, height: 1440, fps: 24, slice: true, view: 4,
});
director.evaluate(540);
const { terminal, bridge } = quayWorld.waterfront.userData.anchors;
const { seats, gates, boards } = terminal.userData.anchors;
```

Choose `view` 1 through 6 for another locked angle. View 4 looks diagonally along Rıhtım Caddesi at 34° elevation. For the separate 56-second tour through the hall, bookshop and street, use landscape dimensions with `slice: false`. For capture, spread the module’s `picture` settings into `captureSharded()`. The 3072 × 4096 portrait master requires a compatible encoder. The exported `conversation` array gives the Turkish lines and their start times and durations in seconds. Recorded sound is distributed separately.

The portrait scene includes a partial [worksite enclosure](showcase/quay_works.js) near Merkez Han. It closes the path at the water’s edge and keeps the building entrance accessible from inland. The [crowd test](tests/test_quay_motion.mjs) measures clearance against the modelled barriers, shops and carts. Run it after moving any of these props.

Six cats share the scene clock. Sarman walks past the fish counter, stops when the vendor calls and looks up as two people talk about him. Tekir alternates paws while grooming. Their markings stay on one continuous skin as the forelegs bend and the tail swings. Run `node tests/test_cat_behaviour.mjs` for the three restaurant cats and `node tests/test_quay_cats.mjs` for the three by the water and the shops.

[Şehir Hatları](https://sehirhatlari.istanbul/tr/iskeleler/karakoy-29) gives the floating platform’s 81 × 27.6 m footprint. Roof and room dimensions, the street frontage and the submerged section are estimates. The model extends 23.5 m below still water. Where the channel runs deeper, the lower edge cuts through water. `quayWorld.sea.userData.api.depthAt(x, z)` returns the estimated full depth in sea-local metres. Use this field for scenery only.

### Water and transport

- `nengine/fleet` shows the Istanbul ferries, a water taxi, tug, expedition and cruise ships, three road vehicles and three İETT buses. Use `library.createIETTBus()` with `midibus`, `solo` or `articulated`. With `library.planBusTrip()`, boarding begins after a full stop.
- `nengine/ferry-service` demonstrates the deck crew, mooring eye, cleat hitch, passenger crossing and seating. Use the `characters` planners `planFerryCast`, `planFerryHitch`, `planFerryLines`, `planFerryDispatch`, `planFerryPassage` and `planFerrySeat` for individual actions.
- `nengine/seaside` pairs a courtyard with a floating launch. `library.createSeaSurface()` exposes `sampleAt`, `heightAt` and `particleAt` for surface contact. Pass the sea to `kinematics.planVoyage()` and the voyage to `library.createShipWake()` to keep the wake on the vessel’s path.

### Table service

Use `library.createCup()` for `demitasse`, `teacup`, `stoneware`, `teaGlass` or `latte`. Use `library.createCarafe()` for `pitcher`, `waterCarafe` or `wineCarafe`. Set `variant`, `fluid` and `volumeMl` on creation. The interior profile determines the liquid height.

See the eight pieces together in `nengine/table-service`. The [pouring study](showcase/tasting_flights.js) compares 31 drinks at the same volume. In [the drinking example](showcase/beverage_scene.js), `characters.applyDrinkSequence()` takes three sips from 226 mL, leaving 194, 158 and 118 mL. Seeking directly to a frame gives the same volume as playing from the start.

## Physical materials and lighting

Run `node bin/nengine.mjs still showcase/lighting_study.js --size 1200x800 --samples 8 --ambient-occlusion fine --scattering valley --color-grade amber --out loggia.png` to see glazed porcelain, metal, wood and leather under a single key light. The same flags work on `sheet` and `render`. Existing scenes keep their original settings until you opt in.

Use `createAtelier(theme, { pbr: true })` for 32 physical finishes, or call `createPBRMaterial('porcelain', { color: '#286962' })` for a single surface. The presets are artistic starting points. Use sRGB for colour textures and `NoColorSpace` for normal and packed data textures. The red, green and blue channels of `ormMap` carry occlusion, roughness and metalness respectively. Assign `director.scene.environment = createStudioEnvironment()` for soft studio reflections. Dispose of the environment and any textures you supplied when you finish using them.

Pass `lighting: { shadowMapSize: 2048, softShadows: true, shadowMapping: { stable: true, contactGap: 0.22, softness: 1 } }` to `createDirector()`. Stable projection adds depth snapping to the shadow grid, keeps the light frame steady near the zenith and centres the soft filter. Set `keyShadow.angularSize` in radians in `composeLighting()`. Softness uses one representative gap in metres between caster and receiver. Adjust `keyNormalBias` and `spotNormalBias` in metres for close shots.

Use these options on `createRenderPipeline()` or `captureSharded()`. Each accepts a preset name or an object with a `preset` and individual overrides. The CLI example uses the named presets. For the study’s lighter foreground haze and subtler warmth, import `picture` from `nengine/lighting-study` and spread `...picture` into your capture options.

| Option | Presets | Controls |
| --- | --- | --- |
| `ambientOcclusion` | `balanced`, `fine`, `broad` | `radius` and `bias` in metres, horizon `strength` and local `contact` |
| `scattering` | `daylight`, `dust`, `valley` | `visibility`, `scaleHeight`, `start`, `distanceScale`, `anisotropy`, `rayleigh`, `sky` and `sunStrength` |
| `colorGrade` | `neutral`, `amber`, `dusk`, `silver` | `exposure` in stops, `contrast`, `saturation`, relative `temperature` and `tint`, RGB stops for `shadows` and `highlights` |

Occlusion uses visible depth on the orthographic stage and can miss off-screen objects. The presets enable clean contours and reduce the original contact shading to avoid darkening corners twice. Choose either `ambientOcclusion` or the older `surround` control. Set `ambientOcclusion: false` or `--ambient-occlusion off` to disable both contact and horizon shading. Texture occlusion remains visible.

Scattering integrates a single layer along the camera ray. Distances are in metres. A negative `start` begins in front of the camera target. Set `distanceScale: 1` for the actual stage depth. A positive `backgroundDistance` also affects empty sky. Combining this with authored fog adds both layers. Grading follows sample averaging and precedes highlight compression and overlays, so captions retain their authored colours.

## Surround Shading, Motion Blur, and Clean Contours

`surround: { radius: 0.35 }` shades corners, folds and the ground under feet by what stands around them. Use it for close and light scenes; in a wide night scene it does little. Direct-light separation without a second target is approximated by fading surround shading out at high linear luminance (`smoothstep(0.25, 0.9, luminance)`). Known limits: refracting `opticalGlass` and `crystalGlass` (`depthWrite: true`) cast solid surround shading onto surfaces beneath them and block corner shading behind the pane, and dim or mid-brightness self-lit emissive screens (linear luminance below `0.9`) darken near bezels.

`shutter: 0.5` gives moving things the soft edges of a film camera. It needs 8 or 16 samples and poses every frame that many times, so it is slow; use it when feet, balls or tools move fast (16 samples is smoother than 8 above ~15 px/frame). Pass `loop: true` to `createDirector()` (or `loop: true` on a segment) for a looped film so frame 0 takes moments before 0 seamlessly from the end; without `loop`, frame 0 opens the shutter one-sided from 0 on (`[0, shutter]`) and the last frame closes one-sided (`[end - 1 - shutter, end - 1]`). Scene changes and hard camera cuts never mix two shots, objects that appear or disappear by a step sample only the moments matching whole-frame visibility (no 50% ghost), and figures whose gait steps rigidly on integer frames (`Math.floor` / `Math.round` / `Math.ceil`) across consecutive intervals are refused at startup naming the world and figure (set `userData.nxStepped = true` to opt out; ticking props such as clock hands are allowed).

`cleanContour: true` cures the faint silhouette echo and sloped-floor halo of the contact AO ring by sampling nearest depth against the local surface plane. It stays off by default so existing graded films stay bit-identical: removing the old contact ring's false slope darkening visibly lightens sloped floors and angled walls by up to 22 sRGB steps because the old picture was too dark there.

All three options are off by default, keep every frame independent of the others, and are exposed on `createRenderPipeline()`, `captureSharded()`, and the capture CLI (`--surround 0.35`, `--shutter 0.5`, `--clean-contour`).

## Sound and Voices

For camera-relative stereo use `audio.mixCameraAudio(cues, { camera, frames, fps, update, blockers, ambience, sampleRate })`. Provide mono PCM per cue with `source` set to a moving Object3D and `start` measured in seconds. Choose `kind` as `dialogue`, `chatter` or `foley`. A foreground line ducks the surrounding street once, even during interruptions. Background voices follow the listener and blend with the ambience. The result includes separate stereo arrays, source tracks and a line-by-line masking check. See the [moving listener test](https://github.com/tunabirgun/NEngine/blob/v0.5.1/tests/test_camera_audio.mjs).

`nengine/audio` plans sound. The engine contains and offers no sounds or voices: it describes them, and you record or generate your own under your own account and its terms. Files, voice IDs and API keys stay outside the engine.

For a recurring character, look up a profile with `audio.getVoice('tr_vakif')` or `audio.queryVoices({ name: 'Vakıf' })`. The `description` guides casting. Check each new performance against the `signature` and `pronunciation` notes. Use the stable catalog key to look up the same saved voice in your private library. Keep the delivery of each line separate from the speaker description.

Uses `weather = core.createWeather({ seed: 1, duration: 10 })`:

```js
import { audio, core } from 'nengine';

// Find a description by what the sound is
const [wave] = audio.querySounds({ family: 'waves', material: 'pebbles', size: 'small', distance: 'near' });

// Place it: gain comes from the real-world level, not from the clip
const barber = audio.planPlacement({ level: 'voice_normal', position: [1, 1.6, -2] }, { space: 'street' });
const purr = audio.planPlacement({ level: 'cat_purr', position: [-1, 0.3, -2] }, { space: 'street' });

// Cues from engine state (runs completely offline)
const cues = audio.cuesFromWeather(core.exportWeatherTrack(weather, { fps: 60, end: 600 }), { cover: 'street' });
```

Optional: generate a file with your own account (uses `audio` and `wave` from above; the default mode, `'offline'`, never uses the network):

```js
const client = audio.createAudioClient({ mode: 'live', dir: 'sounds', maxCredits: 1000, voices: { tr_aegean_man_80s: process.env.VOICE_ID } });
await client.sound(wave, { name: wave.key });
```

- **Levels:** `SOUND_LEVELS` gives each class a reference in dB(A) with a range, a source, and whether it is measured, converted or an estimate. Most small foley levels are estimates. Normal speech at 1 m plays at -20 LUFS; 10 dB less in reality is 6 dB less in the mix, and 10 dB more is 4 dB more, so the order never changes.
- **Footsteps:** Footsteps come from the drawn shoes. `validation.readLandings(figures, evalFrame, { end })` poses each frame once and lists when, where, how high, at what downward sole speed (over the last 0.05 s), and after how long a shoe-ball path each foot lands, in any scene: walks, stairs, work, a turn on the spot, stamps or jumps. Shoes hanging in the air or swivelling flat on a rung do not count; a foot already airborne at frame 0 without `loop` marks its first landing `partial: true`. Afterwards the scene stands at the last evaluated frame. `audio.cuesFromLandings(list, { surfaceAt, prefix })` turns landings into cues: a low step of 10 or 20 cm lands softer than a stride, calm climbs stay at or below walking level, and fast stamps or jumps above 1.5 m/s stand out by up to +2 dB inside the level class. IDs default to `step.<who>.<n>` per call; pass a distinct `prefix` or combine landings into one call when merging several clips into one mix.
- **Audits:** `auditMix()` flags sounds played in the wrong order or too close together, speech without a language code, dry voices and cues cut by a loop. `auditClip()` finds clipping, near silence, rumble, piercing bands, hiss, missing events and loop faults. It is a poor judge of realism. On 53 effects used to set its limits it caught 11 of 26 clips that one listener rejected and flagged 3 of 27 accepted ones. On 122 clips held out from that, it caught 2 of 5 rejected ones and flagged 5 of 117 accepted ones. After an adjustment, a further 146 unseen clips gave 1 of 15 caught and 11 of 131 flagged; the hand-set `GENERAL_CLIP_LIMITS` also caught 1 and flagged 1. On another 35, neither caught any of 8 rejects. The hand-set limits are therefore the default, and `LEARNED_CLIP_LIMITS` are opt-in through `limits`. Judging realism needs a listener. Nothing measured told a natural voice from a sterile one.
- **Distance:** a sound recorded close and turned down still sounds close. `planPlacement()` therefore gives every source a `tone`, the same rule for voices, steps and hand sounds: less treble and less body with the way, and a soft start for steps and hand sounds. `applyTone()` applies it to samples, `toneFilters()` returns plain biquads for any mixer. `planThroughOpening()` places a sound that leaves a room: it comes from the door or window, over both ways, with what the opening lets through. `firstEchoes()` gives the echoes of walls, and `echoFilters()` takes out of them what makes a street sound like a corridor.
- **Finished mix:** `auditSoundtrack({ voices, rest, lines }, { loop, targetLufs })` measures how far the voices stand over everything else, weighted for hearing and averaged over the lines (5 to 8 dB), what the last limiter has to take off (at most 3.5 dB), and the join of a loop. `stepBackDb()` lets the rest give way by 2 dB while somebody speaks; at 5 dB listeners heard it pump. These are working values from three finished street scenes that two listeners judged, without real recordings to compare with. The join check is weak: it finds a jump of the bed, a knock at the join and a click, but two earlier mixes whose join one listener heard pass it.
- **Learned numbers:** `src/audio/learned_profiles.js` holds the fitted clip limits and `SOUND_PROFILES`, measured on generated clips. They describe generated audio, not field recordings.
- **Provider terms:** commercial use needs a paid plan. If you generate effects, you may use them inside a production but not share them as isolated files or as a sound library ([sound effects terms](https://elevenlabs.io/sound-effects-terms)), and output may not be used to train AI models ([use policy](https://elevenlabs.io/use-policy)).

---

## Film in Steps

Make a film in three steps when quality matters: `captureSharded()` at a high bitrate, `encodeFilm()` at constant quality, `muxFilm()` for the sound. A new mix then goes on the finished picture without a new capture or encode. `gates` run checks before the capture and refuse a scene that fails; `record` writes down which engine, scene and sound made the film, and `pin` refuses to go on with another engine. Re-encoded files name no tool; copied audio keeps whatever its own file says. ffmpeg with libx264 is needed for these steps only.

`encodeFilm()` defaults to `crf: 3`, measured on a calm picture (19 to 23 Mbit/s, SSIM 0.9999 at 2160 x 2880); a lively picture needs a higher `crf` or a `maxRate`.

The film is cut into fixed units of 240 frames, each with its own encoder, so the pictures do not depend on the number of workers, and a stopped capture goes on from the units it has. When you capture for `encodeFilm()`, give `quantizer` (for example `quantizer: 20`) instead of a bitrate, so that the quality stays even where two units meet.

A capture finds its own number of workers. It starts with one, adds one while memory is free and the last one made it at least a fifth faster, and steps back when memory gets short or somebody else needs the machine. Each decision is one line in the log, and the pictures are the same whatever the number was; `proof: true` writes their hashes down. Big pictures with 16 samples are limited by the graphics part: more than two workers cost memory there and bring almost nothing. If the capture itself is killed from outside, its browser stops working after half a minute and gives back most of its memory, but the empty browser stays until you close it.

## Proving a Film and What Changed

Pass `staticRegions` to `capture.auditFilm` for fixed architecture and borders. Use the same normalized rectangles and brightness limits as in the Blender guide. Inspect `metrics.seconds` for the first frame, number of frames and peak change in each second.

For local phone transfer, `await capture.stageForTransfer(source, localFolder, { name: 'Post' })` creates a fresh folder under an existing directory. A PNG keeps its exact bytes. An MP4 or MOV with H.264 or HEVC and optional AAC becomes a fast-start MOV with the same picture and sound packets. The helper checks packet equality and duration. It starts no transfer. Inspect the source master’s colour declarations before staging.

`fingerprintScene()` turns a scene into short codes, one for all and one per part, over many frames. Compare them before and after a change, or between two versions of the engine: `diffFingerprints()` names the people and things that differ, in seconds and without a film. `auditFilm()` checks the finished file, from colour tags and names of tools to dark frames, standing pictures, the join of a loop and the length of the sound. `diffFilms()` lists where and when two films differ.

Known limits: in `auditFilm()`, the shortest meant interior dark scene is `> 0.5 s` (`darkMaxSeconds`, so a `0.4 s` night cut is flagged as `DARK_FRAME`), and an abrupt short drop below `darkRatio: 0.7` (more than 30% drop, such as a two-frame flicker of `38%`) is also flagged as `DARK_FRAME`; `JOIN_JUMPS` local seam checks use 8x8 working blocks in the 720-px picture with motion-matched neighborhood support up to 32 px/frame (isolated seam patches much smaller than 8x8 working pixels are below the local floor). In `diffFilms()`, the default `scale: 0.5, threshold: 12` compares half-size luma and chroma (attenuating isolated 1-pixel features ~4x, so a single pixel under ~49/255 is unseen); pass `{ scale: 1, threshold: 0 }` to find a 1-pixel, 1-step change on lossless video.

---

## Module Map

| Subpath Import | Contents |
| :--- | :--- |
| `nengine` | Unified namespace barrel (`themes`, `runtime`, `core`, `kinematics`, `characters`, `library`, `validation`, `capture`, `audio`), primary factories, `resolveCatalog()`, and `loadCatalogs()` |
| `nengine/themes` | `nightStudyTheme`, `archivalPaperTheme`, `createTheme()`, OKLab/OKLCH blending, WCAG 2.1 contrast validator, strict swatch lookup |
| `nengine/runtime` | `probeHardware()`, `recommendSchedule()`, `createGovernor()`, `runParallelPool()`, `TypedArrayRingBuffer`, `createScratchPool()`, `loadCatalogs()`, `resolveCatalog(route, namespaces)` |
| `nengine/core` | `createAtelier()`, `createBatchedStaticGroup()`, `createStageCamera()`, `createLightingRig()` (chiaroscuro inverse-square moods, dual `2048²` shadow-casting spotlights + `4096²` texel-snapped key, 6 source-to-target volumetric light-path beams with `topRadius` taper & `createMotivatedLight()`), `createRenderPipeline()`, `createOverlayComposer()`, `createDirector()`, `createDigest()` |
| `nengine/lighting` | Opt-in physical lighting for the same rig: era source library (`LIGHT_SOURCES`, 32 entries with dates, kelvin, lumens, and basis tags), `createPhysicalLighting()` in lux and lumens, `evalDaylight()` with twilight, moon, and sky backdrop, seek-safe `evalFlicker()`, filters, eight named hue schemes at three strengths (`restrained`, `moderate`, `vivid`), window shafts and skylight, a layered sky backdrop, soft shadows, haze, optional area lights, and emitter tags (`tagEmitter()`, `createEmitterPool()`). Authored moods are unchanged; checks live in `validation.auditLighting()` |
| `nengine/kinematics` | Exact 3-regime analytical springs, Bollo quintic/quat inertializers, Holden dead-blending, Tolani 2-bone soft IK, White & Panjabi 3-bone spine, Perry 4-rocker reverse foot, gait, Schenkman/Kralj transfers, cephalocaudal turn-walk-turn, Flash & Hogan curved reach, Duhamel coupled pendulum & follow-through lag, exertion/wrist-lock respiration, rim-pivot settle, soft-latch door swing, preload/detent lever pull, Hong-Card-Chen conical page turn, Bridson curl-noise steam, Zioma/Sousa 3-tier wind gusts |
| `nengine/characters` | `createFigure()` (mitt hands by default, five-digit hands with `hands: 'articulated'`; one-piece cloth by default, simple panel figure with `garments: 'panels'`), `dressFigure()`, `createBodyOutline()`, `armDepth()`, `clearArms()`, `GARMENT_CUTS`, `GARMENT_SWATCHES`, `HAND_PRESETS`, `HAND_POSES`, `createHandPose()`, `evalIdleProfile()` (7 personalities, 12 core + 4 extended organic posture presets), `planWalk()`, `planPaceLoop()`, `applyWalkCurve()`, `applyTurnWalkTurn()`, `planStairClimb()`, `poseSitStand()`, seated postures (`poseSettleBack()`, `poseSitAndSettle()`, `poseLounge()`, `poseChaiseRecline()`, `poseFloorSeat()`, `poseBarStool()`, `poseRocking()`, `poseBenchShare()`, `poseBenchShift()`, `posePostureIdle()`, `fitSeat()`, `auditSeatContact()`), ways of sitting (`SITTING_WAYS`, `SITTING_OCCASIONS`, `HAND_RESTS`, `waysFor()`, `planSitting()`, `seatRoom()`), `poseDeskWrite()`, `poseTypeHover()`, `poseReachAndGrasp()`, `planContactHandoff()`, `posePlaceProp()`, `poseDoorAction()`, `poseLeverPull()`, `poseBookTurn()`, `poseTurnHeadGaze()`, `poseInspectObject()`, `posePonderChin()`, `poseGestureExplain()`, `poseLeanRail()`, `poseOpenCloseBook()`, `chainMotionPhases()` |
| `nengine/library` | 6 architectural shells (`ARCHITECTURE_CATALOG`), 8 living organic models (`ORGANICS_CATALOG`: trees, potted botanicals, reeds, ripples, living flame/embers, sunbeam dust motes, linen curtains, twilight flyers), 7 deterministic kinetic mechanisms (`MECHANISMS_CATALOG`: hooded void conveyors, under-floor bevel drives, wall gear trains & escapements, overhead line shafts, hooded feed chutes, planetary differentials, cam-rocker drives), 14 ergonomic furniture items (`FURNITURE_CATALOG`, `pairChairToDesk()`), 47 historical chairs, sofas and tables (`SEATING_CATALOG`, `createSeating()`, `querySeating()`, `pairSeating()`; route lookup via `resolveCatalog('library/seating')` from `nengine`, and `SEATING_VARIANTS` via `(await loadCatalogs('library/seating'))['library/seating'].SEATING_VARIANTS` from `nengine` or `nengine/runtime`), 25+ tactile props & precision instruments (`PROP_CATALOG`, `INSTRUMENT_CATALOG`), operable doors, windows and wall controls from the Middle Ages on (`createDoor()`, `createWindow()`, `createWallControl()`, `fitOpening()`, `planOperation()`, `guideOperation()`, `createGlassLight()`, `createDrape()`), `placePropSafely()`, `stackProp()` |
| Architectural kit (`nengine/library`) | Sourced columns, arches, vaults, walls, floors, stairs and roofs from antiquity to the present (`ARCH_KIT_CATALOG`, `ARCH_KIT_VARIANTS`); `composeShell()` assembles them on a bay grid into tagged, era-dated rooms and precincts; `auditArchitecture()` checks column, arch, stair and mat proportions |
| Indoor era settings (`nengine/library`) | Ten reusable high-detail indoor era settings from 60 AD to 1985 (`INDOOR_SETTINGS_CATALOG`, `createIndoorSetting()`, `queryIndoorSettings()`, `auditSettingEra()`): Roman atrium, medieval scriptorium, Gothic nave bay, Renaissance studiolo, Ottoman medrese, Japanese washitsu, 18th-c. Enlightenment salon, line-shaft factory, mid-century modernist pavilion, and 1980s computer lab, each carrying period lighting presets, operable openings, wind/element hookups, acoustic descriptors, staging anchors, and reserved dressing slots |
| `nengine/physical` | Sourced SI registry (`MATERIALS`, `FRICTION`, `FAMILY_BANDS`, `SOURCES`), rigid-body, tipping, pendulum and door-closer helpers, variant schema (`validateVariant()`, `defineVariants()`, `queryVariants()`); no Three.js dependency |
| Screens, devices and written media (`nengine/library`) | 64 sourced variants from clay tablets to slab phones: `createDisplay()`, `createLaptop()`, `createHandheld()`, `createKeyboard()`, `createCodex()`, `createScroll()`, `createWritingInstrument()`, `createInkTrace()` and more, with frame-pure keys, displays, page turns and ink, checked by `auditMediaInterfaces()` |
| Natural elements and weather (`nengine/core`, `nengine/kinematics`, `nengine/library`, `nengine/validation`) | Scene-wide wind field (`createWindField()`, `createWindTimeline()`, `createDriftTable()`, `airVelocity()`, `applyDraught()`), weather director & track export (`createWeather()`, `exportWeatherTrack()`, `createSurfaceWeather()`, `evalFogBanks()`, `createStrike()`, `flashLighting()`), pooled marks (`createRainfall()`, `createSnowfall()`, `createFallingLeaves()`, `createDustDrift()`, `createBreath()`), dispersion water (`createOpenWater()`, `createShore()`, `createRiver()`, `createFountainWater()`, `createDrips()`), fires (`createFire()`, `createSmokePlume()`, `createEmbers()`), ground forms (`createDuneField()`, `createSnowBlanket()`, `createScree()`, `createRockStrata()`), and 13 element audit gates |
| Vessels, chandeliers and candle holders (`nengine/library`) | 21 museum-measured vases and vessels (`createVessel()`, `createAmphoraStand()`, `arrangeStems()`, `placeVesselSafely()`, `vesselStability()`, constant-volume tilted liquids), 16 era-lit chandeliers and hanging lights (`createHangingLight()`, `planHang()`, `hangFixture()`, compound-pendulum `planSwing()` with wind input), and 7 burning candle holders (`createCandleHolder()`, real `CANDLE_BURN` shortening) |
| Smoking articles, sticks & choreography (`nengine/library`, `nengine/characters`) | 31 sourced smoking variants + safety match (`SMOKING_CATALOG`, `SMOKING_VARIANTS`: cigars, cigarettes, holders, pipes, ashtrays, lighters, cutter, tamper, pouch, boxes), frame-pure burning (`planBurn()`, `evalBurn()`) and smoke (`createTipPlume()`, `createExhaledCloud()`), 18 sticks & stand (`STICK_CATALOG`, `STICK_VARIANTS`, `fitStickLength()`), and real-pace smoking, stick handling & walk-overlay choreography (`SMOKING_MOTION_CATALOG`, `STICK_MOTION_CATALOG`, `planStickWalk()`, `auditStickWalk()`, `auditSmokingCadence()`) |
| Stairs, slopes and uneven ground (`nengine/characters`, `nengine/kinematics`) | `planTerrainWalk()` walks a figure over any `heightAt(x, z)`: one foothold per tread, weight over the leading foot before it lifts the body, controlled lowering, lean into a slope, matched steps before and after, loads, hand on the thigh, `railHand()`, pauses, both feet per tread; placed footholds for turning, shuffling and sidestepping, `groundStandPose()` for feet at different heights, `flightGround()` makes ground from a flight, `auditTerrainWalk()` checks planted feet, nosings, support, weight and pelvis pulses |
| Turning on the spot and small steps (`nengine/characters`) | `planTurnInPlace(ada, standing, Math.PI / 2)` turns a standing person foot by foot: the near foot steps round, the weight goes over it, the other one follows. It lies over the pose or the movement you give it, so an idle goes on and a tray stays in the hands. A quarter turn takes about three seconds; hurry it with `pace` and `auditFootSteps()` tells you when it starts to look like a hop. `planFootSteps()` takes single small steps in the same way. Both return `landings` for the footstep sounds. `fixedHands: [false, true]` leaves a hand on a rail; a turn that takes it out of reach is refused, and so is one that would take the legs through each other. A base may be another plan: `(t) => first.pose(first.duration + t)`. |
| Talking and listening (`nengine/characters`, `nengine/validation`) | `createTalk()`, `timeSyllables()`, `talkScale()`, `TALK_SHAPES`, `TALK_PROFILES`: gestures, head, trunk, breath, gaze and listeners from measured syllables, over any base pose and across a loop; `planLife()`, `SMALL_ACTIONS` and `lifeTable()` for what people do in between; `recordTalk()`, `auditTalk()`, `auditLife()`, `TALK_LIMITS` and `LIFE_LIMITS` with the source of every limit; `auditAppearances()` and `findHidden()` for entrances and exits; `pixelsPerMetre()` and `createProjector()` in `nengine/core` |
| Everyday work (`nengine/characters`, `nengine/library`) | `createBroom()`, `fitBroom()`, `createLitter()`, `planStrokes()`, `planSweep()`, `auditSweep()` and `SWEEP_LIMITS`: sweeping with both hands, straw that bends on the ground and litter that goes along; `auditDarts()` in `nengine/validation` for twitching limbs in any activity |
| Backgammon (`nengine/library`, `nengine/characters`) | `createBackgammonSet()`, `readDie()`; `legalPlays()`, `playBackgammon()`, `replayBackgammon()`, `planBackgammon()`, `auditBackgammon()` and `BACKGAMMON_LIMITS`; `fitDiscGrasp()` lays thumb and forefinger on the rim of any flat disc between its neighbours |
| Ball play (`nengine/library`, `nengine/characters`) | `createFootball()`; `planPass()` for the way of a rolled or chipped ball, `planBallPlay()`, `auditBallPlay()`, `BALL_PHYSICS`, `BALL_TIMES` and `BALL_PLAY_LIMITS` |
| Haircut (`nengine/library`, `nengine/characters`) | `createHairScissors()`, `createComb()`; `planHaircut()`, `planCutStrokes()`, `auditHaircut()` and `HAIRCUT_LIMITS`: scissors over comb on the measured head; `fitScissorsGrasp()` puts thumb and ring finger through the rings of any scissors |
| Tea (`nengine/characters`) | Tulip glass, saucer, spoon and sugar dish with constant-volume tea (`createTeaSet()`), and seek-safe sips, stirring and rests at measured reach-to-drink pace: `teaReadyPose()`, `createTeaDrinker()`, `planTeaSip()`, `planTeaStir()`, `planTeaRest()`, `planTeaSession()`; `auditTeaPlan()` gates contact, clearance, level and smooth joins, `auditArmPosture()` catches crossed, winged and thrust-back elbows on any controller |
| Arm posture (`nengine/characters`) | `auditArmPosture()` finds arms that are solved correctly and still look wrong: turned inside out (the elbow drawn in before the trunk while the forearm goes back out), an elbow level with the shoulder although the hand hangs, an elbow behind the back, an arm winged out. A reach across the body, a hand at the ear or a page being turned are fine. It says nothing about parts that touch; use the overlap audits for that. Pass `limits` for work that needs a raised arm. With `step` greater than 1 short faults can be missed; use `step: 1` for a film. |
| Terrain kit & outdoor era settings (`nengine/library`) | Walkable height-field terrain & shelter kit (`TERRAIN_CATALOG`, `createTerrainField()`, `createRakedGravelBed()`, `createQuayWall()`, `createSwitchbackTrail()`, `createYurt()`, `createRuinedColumn()`, `createWaterChannel()`, `createSteppingStones()`, `auditTerrain()`) complementary to `ground_elements.js`, plus 10 historically grounded high-detail outdoor era settings (`OUTDOOR_SETTINGS_CATALOG`, `createOutdoorSetting()`, `auditOutdoorSetting()`): Greek stoa, Nasrid/Ottoman courtyard, medieval cloister garden, Japanese *karesansui* Zen garden, 19th-c. gas-lit street, desert sanctuary ruins, Eurasian steppe yurt camp, 18th-c. historic harbour, Ottoman covered bazaar, and alpine mountain pass — with recessed see-through window interiors, varied wind-coupled curtains (`CURTAIN_STYLES`, `createCurtain()`, `createWindowInteriorBay()`), coherent `wind_field` + `weather` + `softShadows` presets, and named staging anchors |
| `nengine/streetscape` | Signs, lettering, street lamps, fixings and patched surfaces. 49 sign variants (`createSign()`, `SIGN_VARIANTS`) from cut stone, gilded fascias and guild blades to brushed tin, domed enamel, neon and cut vinyl, with wear from years, sun, rain and salt (`evalAgeing()`); 14 outline faces that set the Latin-1 and Latin Extended-A letters in present use (`setText()`, `upper()` and `lower()` by language); six painters' hands and a joined script drawn stroke by stroke (`strokeLine()`), ridged gold (`paintRidged()`) and ageing by a list of effects (`weatherSheet()`); 12 street lamps by period (`createPeriodStreetLamp()`: oil, gas, arc, filament, mercury, sodium, diode) on the emitter contract; 15 rope, wire and cable fixings (`FIXING_CATALOG`, `line()`); and repairs planned from their cause (`planPatch()`, `applyPatches()`, `createCrossing()`, `createStepRepair()`). One texture and three materials per street (`createSheetAtlas()`). New places and periods are data: `registerSign()`, `registerFace()`, `registerEmblem()`, `registerSurface()`, `registerCause()`. Checks: `auditStreetscape()`, `auditClearance()` |
| `nengine/anchors` | Interaction frames on objects: `tagAnchors()`, `anchorsOf()`, `anchorPose()` (grips, handles, hinges, seats, screens, pages, vessels and more) |
| `nengine/validation` | 22-gate spatial placement auditor (`27` violation codes with `suggestedFix`), `SpatialHash2D`, scalar Ericson 15-axis SAT-OBB, local triangle BVH occlusion, watertight manifold checker, biomechanical motion probes, `auditTemporalFlicker()` (temporal second-difference shimmer detector), `auditConveyorContinuity()` (void-portal pop gate), `auditPhysicalPlausibility()` (size, mass, tipping, centre of mass, pendulum rate, anchor contract), `auditConnections()` and `auditLooseParts()` (a rope, chain, or cloth declared with `tagLine()` reaches its fixing, the fixing its support, and what hangs the line; no piece of an object floats), `auditOverlaps()` and `auditMovingParts()` (named things and moving members compared on their drawn triangles in every pose), `withChecked()` and `proveAudit()` (audits that count what they looked at and find a planted fault), `auditHandFlips()`, `auditLayerEnds()`, `readLandings()`, `auditHandleAccess()` (every handle has room for the hand that holds it and is within reach of a 1.55 m person, or is marked as worked with a pole), P-core parallel timeline & 3-order FNV-1a seek-parity runners, `fingerprintScene()`, `diffFingerprints()`, `createSolid()`, `BODY_CONTACTS`, `bodyPartsOf()`, `BODY_VIOLATION_CODES`, `auditSitting()` (legs rest, feet stand, nobody slides off the seat), `auditBodies()` and `bodiesGate` (checks drawn body parts against self, other people and solid scene objects across every frame and between fast frames, refuses resting clothes, verifies shortest freeing `wayOut`, and supports explicit named `accept` entries) |
| `nengine/studio` | Read, validate and apply non-destructive scene edits stored in `<scene>.studio.json` files. |
| `nengine/capture` | `captureSharded()`, `encodeFilm()`, `muxFilm()`, `auditFilm()`, `diffFilms()`, `FILM_LIMITS`, `runCaptureGates()`, `checkCapturePin()`, `isCaptureSize()`, `planShards()`, `findChromeExecutable()`, `verifyVideo()`, cross-platform macOS Metal + Windows D3D11/WebCodecs browser harness |
| Trains, railways & vehicles (`nengine/library`, `nengine/kinematics`, `nengine/characters`) | Five parametric railway track types (`createRailwayTrack()`, `RAILWAY_TYPES`: `ballast_timber`, `modern_concrete_catenary`, `street_grooved_tramway`, `narrow_gauge_industrial`, `stone_viaduct`), multi-era rolling stock (`createSteamLocomotive()` with fixed-length Walschaerts valve gear & world-space smoke, `createCoalTender()`, `createElectricTrain()`, `createHeritageElectricLoco()`, `createPassengerCoach()`, `createFreightWagon()`, `evalTrainConsist()`, `auditRailPhysics()`), and ten sculpted vehicles (`VEHICLE_CATALOG`: bicycle, handcart, vintage tram, rowboat, classic car, scooter, delivery van, city bus, harbour launch, horse carriage) with chassis suspension/steering physics (`vehicle_physics.js`) and human boarding, operating, and exiting choreography (`vehicle_use.js`) |
| Procedural craft, books & expanded motion (`nengine/library`, `nengine/characters`, `nengine/validation`) | Deterministic multi-scale wood, stone, wool, velvet, and historical leather/marbled-paper PBR craft (`surface_craft.js`), 14-archetype conservation antique bookbinding archive with era checking (`createVariedBookRow()`, `createVariedBookStack()`, `auditBooksEra()`), carved tables/desks (`artisan_tables.js`), Gothic study kits (`gothic_study.js`, `birds.js`, `sculptures.js`, `clocks.js`), plus real-life motion modules (`walk_manner.js`, `seat_visit.js`, `cloth_swing.js`, `seat_softness.js`, `arms_at_rest.js`, `low_work.js`, `carrying.js`, `dustpan_work.js`, `jog.js`, `transitions.js`, `pass_points.js`, `fit_table.js`) |
| `nengine/audio` | Sound and voice planning; contains no sounds: `SOUND_CATALOG` (descriptions and prompts with material, size, distance, room and intensity), `VOICE_CATALOG`, `SOUND_LEVELS` with one gain law, `planPlacement()`, cues from settings, weather, walks, typing and burning (`soundsForSetting()`, `cuesFromWeather()`, `cuesFromWalk()`, `cuesFromLandings()`), `auditClip()` and `auditMix()`, tone of a distance, sound through an opening and checks on a finished mix (`distanceTone()`, `planThroughOpening()`, `auditSoundtrack()`), `SOUND_PROFILES`, and `createAudioClient()` with a hash cache that is offline by default |
| Motion envelope (`nengine/kinematics`, `nengine/characters`, `nengine/validation`) | `MOTION_LIMITS` (calm, everyday and provisional expressive tiers with units and sources), duration planners such as `planReachDuration()`; `motionDuration()` for real-time controller durations; `auditMotionEnvelope()` for speed, acceleration and one-frame jump checks, `fitMotionDuration()`; `createWalkGait()` for upright walking and `auditGaitPosture()` for its knee, heel, pelvis and trunk ranges |
| Doors, windows & wall controls (`nengine/characters`, `nengine/validation`) | Shared-timeline, seek-safe whole-body choreography via `planInteraction()` / `applyInteraction()`: hinged doors (`planDoorPassage()`, `planDoorClose()`, `planDoorPeek()`, `planDoorHold()`, `planDoorKnock()`, `planDoubleDoors()`), sliding/revolving/cabinet leaves (`planSlidingPassage()`, `planRevolvingPassage()`, `planCupboardFetch()`), windows & curtains (`planSashWindow()`, `planCasementWindow()`, `planShutters()`, `planShojiWindow()`, `planHatchVent()`, `planCurtainDraw()`), and wall controls (`planSwitchFlick()`, `planButtonPress()`, `planDoorbell()`, `planThermostatDial()`). While a leaf moves, people take one or two real steps with it, planned by `planFootSteps()` so that no leg passes through the other, and arm, shoulder and trunk do the rest; a leaf waits for the feet when a small person needs longer. All of it is checked by `auditInteraction()` (with `withChecked`) for lost contact, grip snaps (`GRIP_SNAP`), leaf, jamb and drawer clearance, bent wrists and foot slip; a planner throws when there is no room or a grip change cannot finish before the contact ends |

---

## Spatial & Biomechanical Guarantees

NEngine treats physical plausibility as a build-time invariant enforced by pure CPU tests:

| Invariant | Hard Gate |
| :--- | :--- |
| **Prop edge margins** | `>= 80 mm` free edge base inset (`>= 50 mm` overhang), `>= 60 mm` user edge, `>= 140 mm` CoM inset |
| **Open corner keep-outs** | `>= 140 mm` Euclidean (`L2`), `>= 200 mm` chamfer (`L1`), `>= 200 mm` CoM distance |
| **Ergonomic knee clearance** | `underApronY - seatY >= 220 mm` enforced at construction via `pairChairToDesk()` |
| **Grounding & anti-skate** | `<= 2 mm` support contact gap; `<= 0.5 mm` resting prop drift across playback |
| **Watertight solid manifolds** | Zero open boundary edges, zero non-manifold edges, strictly positive signed outward volume |
| **Planted foot slide** | `0.000 mm` analytical reverse-foot stance contact (`<= 2 mm` hard probe limit) |
| **Grip & handoff fidelity** | `<= 1.5 mm` locked grip slip; `>= 4` shared contact frames during two-figure handoffs |
| **Spine & limb biomechanics** | Lumbar axial yaw strictly capped `<= 8°`; smooth C1 soft-reach extension; elbows clear desk tops |
| **Deterministic seek parity** | Bit-identical 64-bit FNV-1a scene digests across Forward, Reverse, and LCG-1729 Shuffled evaluation |

### Bodies That Pass Through Nothing

`auditBodies()` checks that no part of a figure passes through another part, another person or a thing. It reads what is drawn, clothes, closed glass and hair included, in every frame and between frames, and refuses figures whose clothes are frozen inside `restClothes()`. A list of frames may leave out some: steps up to 0.1 s are followed as movement, longer gaps are not checked in between, and the report counts them and warns. A hand may rest on a thigh; it may not sink into it. The report names both parts, the frames, the depth and the shortest verified way out (or `null` if no straight shift under 300 mm frees it). What you accept on purpose needs a line with a reason and a depth, and is always listed. Clothes against themselves, open or zero-thickness surfaces, pure visual effects and many-pieced things are left out and listed in `warnings`.

### Scene Gates

The collisions gate follows held and dynamic props through playback. It checks relative motion between props, as well as the clearance between a worn backpack and clothing. A dropped or skipped frame breaks the sweep. The static strap check is also available as `validation.auditStrapClearance({ figure, prop })`.

For two particular meshes, pass `surfacePairs: [{ a: strap, b: coat, clearance: 0.001, id: 'shoulder' }]` to `auditScene` or return it on the scene's world. The surface gate needs consecutive frames and fixed triangle topology. It tests contact at each endpoint and linear vertex motion between them. Positive clearance is in metres. `SURFACE_UNRESOLVED` means the gate could not certify the interval. Pair the surface test with solid containment checks for an object already completely enclosed. A fast rotation can require more samples.

The moving checks adapt broad-phase filtering and interval bounds from the [IPC Toolkit](https://ipctk.xyz/v1.4.0/tutorials/getting_started.html#continuous-collision-detection) and [Tight Inclusion](https://continuous-collision-detection.github.io/tight_inclusion/). The [moving separating-axis method](https://www.geometrictools.com/Documentation/DynamicCollisionDetection.pdf) guides the rigid translation tests. Run `npm run test:clearance` for garment, strap and collision checks with deliberately introduced faults.

`auditScene()` runs every check that applies to a scene and tells you which did not, and why. A check that applied and could not look fails the report (`blind`); nothing passes in silence.

Your scene module should export `createScene(opts)` (returning `{ director }`, or `director` directly) and may also export:
- `gateExceptions` — an array of `{ gate, code, id, most?, size?, why, world? }` records for known, deliberate deviations (`most` bounds numeric findings; `size` (`[W, H]`) restricts an exception to one picture size; `why` is required; wildcards are refused; unused exceptions fail the run; multi-world scenes may add `world`).
- `captions = true` — tells the `frame` gate to enforce the bottom caption safe strip.
- `still = true` — marks a short multi-frame clip as a declared still so `motion` reports `not needed` instead of `blind`.
- `sceneGates(built)` — returns scene-specific gate objects (`{ name, needs, reads, applies, run }`) alongside `SCENE_GATES`.

Run `node src/validation/gates/scene.mjs my_scene.js` (optional `--start N --end M`, `--width W --height H`, `--timeout ms`, `--json`, `--all`), or pass `--gate src/validation/gates/scene.mjs` to a capture. Static checks look at the first frame. No check knows whether a movement looks natural: look at it.

### Checks That Prove Themselves

A check that looked at nothing passes too. `withChecked(report, { hands: 4, steps: 480 })` states what a report looked at and fails it when a count is zero; the interaction, motion, gait, hand rate, overlap, connection, handle, and mix audits use it. `proveAudit(audit, faults)` runs any audit of the engine again on planted faults and fails when one of them goes unnoticed. Three checks look for faults that range, speed, and overlap checks let through: `auditHandFlips()` finds a grip or hand turn that changes within one frame, the loop join included; `auditDarts()` finds a hand, foot, or knee that shoots out and back within 0.4 s while the trunk is still; `auditLayerEnds()` finds a movement laid over a pose that is cut off before it reaches zero. Their limits are working values from rendered films. On one scene in which a viewer had listed ten darting legs, `auditDarts()` finds these ten; its limits were set on that scene. On three finished scenes with 27 people it reports none; one false alarm there, a knee bending for a small step, led to a rule of its own.

Uses `validation` from Quickstart, `figures` such as `{ Ada: ada }`, `evalFrame(frame)`, and a `let broken = false` flag read by `evalFrame`:

```js
const run = () => validation.auditHandFlips(figures, evalFrame, 0, 3600, { loop: true });
const proof = validation.proveAudit(run, [{
  name: 'a grip that closes within one frame', code: 'GRIP_FLIP',
  plant: () => { broken = true; return () => { broken = false; }; }, // read by evalFrame
}]);
```

After `createScene()`, a director has switched its worlds off (`root.visible = false`); pose a director-managed scene through `director.evaluate(frame)` before a check so the active world is shown. `auditHandFlips()` and `auditMotionEnvelope()` accept a single figure, a list, or `{ name: figure }` like `recordTalk()`.

---

## JavaScript command line

The Blender extension runs entirely inside Blender. For JavaScript projects, the optional `nengine` command can create scenes, search the library and check or render a shot.

```bash
nengine version
nengine new my_scene
nengine audit showcase/handover_scene.js
nengine still showcase/handover_scene.js --frame 120 --out still.png
nengine sheet showcase/handover_scene.js --frames 0,120 --out sheet.png
nengine render showcase/handover_scene.js --out render.mp4
nengine catalog tram
```

Use `--document <scene>.studio.json` with `audit`, `still` or `render` to apply saved overrides without rewriting the scene source.

---

## Testing & Verification

Run the complete headless CPU verification suite on Node 22+:

```bash
npm test
```

`npm test` runs the hygiene gate and then every file in `tests/`, several at a time. `node scripts/run_tests.mjs --only talking` runs one suite, `--shard 1/3` a third of them, `--list` shows what would run. New test files are found by themselves. CI runs the core suites on every push (`npm run test:core`) and a few portable ones on Windows; the long activity suites run with `npm test` only.

Or run individual verification gates:

```bash
npm run test:hygiene     # Open-source hygiene gate (zero local paths, secrets, or private identifiers)
npm run test:kinematics  # Analytical springs, IK, spine, reverse-foot, locomotion & tactile dynamics
npm run test:spatial     # 22-gate spatial placement, SAT-OBB, BVH occlusion, planted faults & motion continuity
npm run test:integrity   # Full catalog sweep, manifolds, motion physics & 3-order seek parity
```

---

## License

The JavaScript library uses the [MIT License](LICENSE). The [Blender extension](https://github.com/tunabirgun/NEngine/blob/v0.5.1/blender/README.md#licence) uses GPL-3.0-or-later and includes components under their original licences. The lettering outlines in `src/library/streetscape/faces/` retain the SIL Open Font License 1.1. See [the font sources](src/library/streetscape/faces/SOURCES.md).
