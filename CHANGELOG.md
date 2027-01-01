# NoeticEngine changelog

## Unreleased

### NoeticEngine desktop 0.39.1

- Fixed GLB import for long armature animations. Joints that only follow a moving parent no longer consume a sample per frame unless a visible mesh, camera, animated descendant or another rig needs the transform.

### NoeticEngine desktop 0.39

- Expanded rigs to 1–64 connected bones. Add a child, change its parent or remove a leaf while preserving pose tracks. Each vertex can blend four influences.
- Added bone selection in the viewport and motion guides for every joint. **Gallery → Manta** demonstrates a sixteen-bone skin with separate wing and tail motion.
- Added project version 19 for variable bone counts. Four-bone rigs retain their existing file layout. Compatible GLB skins can list joints in any order.
- Adjusted the diffuse and reflected contributions on rough surfaces and reduced shadow artifacts on sloping receivers. Use a single build for every frame of a shot.

### NoeticEngine desktop 0.38

- Added **Local View**. Press `/` to frame a selection, work on it in isolation and return to the previous view. The scene camera, exports and saved visibility stay independent of isolation.
- Changed how the studio renderer combines the four coverage samples for exports and refined previews. A fixed calculation in the shader reduces variation at edges between repeated renders. The interactive viewport keeps the faster hardware path.

### NoeticEngine desktop 0.37

- Added nested **Collections** with branch visibility, selection, moving and renaming. Retiming can target a collection from the command line.
- Added ambient occlusion strength and distance controls in **World**. Multisample renders rotate the occlusion pattern and use a lighter edge filter. Render each shot with one build for consistent shading.
- Added project version 18 for collections and custom occlusion settings. GLB exports use named parent nodes for visible branches.
- Grouped inspector controls by tab and local light so accessibility tools can reach the World panel in scenes with several lights.

### NoeticEngine desktop 0.36

- Added **Retime** to move, stretch and stagger keyframes across a selection. The preview reports affected keys and rejects collisions. A single undo restores the previous timing.
- Added `--retime` for camera and object animation in native projects.
- Accelerated local lighting by pairing opposite samples on the light disk and caching the directional response of the material on the GPU.

### NoeticEngine desktop 0.35

- Added **Refine** in camera view. Pause to preview the selected sample count and shutter angle. Playback and edits stay responsive with a single sample.
- Fixed false highlights on thin triangles. Studio lighting now uses a covered position and normal at partially covered pixels.
- Kept all eight light samples on polished surfaces near grazing angles or where normals change rapidly. Earlier shots can look different along thin edges. Use the same version for every frame of a sequence.

### NoeticEngine desktop 0.34

- Added an orbitable **Material preview** to **Surface**. Pin the original material, compare edits under studio or coastal lighting and restore the settings with undo support.
- Updated directional highlights on rough metals. A new numerical approximation redistributes energy along the reflection direction while retaining symmetry between the light and camera.
- Split local light samples across eight and sixteen-pass exports. The groups cover the same mean shutter time and variance. Use a single build for a complete shot to keep lighting consistent.

### NoeticEngine desktop 0.33

- Updated studio lighting for rough metals and coated surfaces. Environment lighting and screen-space reflections now use the same directional response. Direct highlights keep each light's angle.
- Added **Foundry**, a rotating turbine with a copper spinner, steel blades and an animated camera.
- Added GPU tests for uniform illumination and for the symmetry of reflected light when exchanging camera and sun directions. Finish an existing animation with the same build or rerender the whole shot to keep shading consistent.

### NoeticEngine desktop 0.32

- Added up to eight overlays in the sequencer. Animate position, rotation, scale and opacity across shot boundaries. Combine native scenes and lossless movies with fades, four blend modes and chroma keying.
- Added **Night Express**, a four-second study with three editable sources. Use `--express` to create the example and `--overlay` to build an edit from the command line.
- Fixed motion blur sampling outside a trimmed shot when **Sample between frames** was off. Edits with overlays require sequence format version 4.

### NoeticEngine desktop 0.31

- Added **Sweep curve** to model round and rectangular rails, tapered tubes and ribbons. Drag points in three planes, twist the profile, close the curve and inspect a shaded preview.
- Added **From motion** and **From sweep** to share routes between modeling and animation. Editing a guide can also replace one matching track in the same undo step.
- Added the four-second **Flux** loop, the `--sweep` and `--follow-sweep` commands, and format version 17 for editable sweeps.

### NoeticEngine desktop 0.30

- Added sun diameter to **World**, with a new **Meridian** sundial study. The studio renderer spreads glossy highlights over the sun disk. The path tracer uses the same diameter for illumination and glass reflections.
- Balanced the horizontal, vertical and diagonal distribution of the export samples. The multi-sample reconstruction filter now uses a fixed weight as edges move.
- Fixed an alpha error that made transparent textures opaque when either dimension was odd during mipmap generation. Complete a sequence with one renderer version to avoid changes between frames.

### NoeticEngine desktop 0.29

- Added **Follow path** and **Camera path** with draggable 3D control points, a wireframe motion preview, distance-based timing, fixed camera aim and optional object alignment and bank.
- Added **Transit**, a four-second satellite loop, and the `--follow` command. Format version 15 stores editable routes alongside the baked animation keys.

### NoeticEngine desktop 0.28

- Added Finder support for projects and shot sequences. Linux packages include desktop and MIME declarations for both formats.
- Added a document chooser for multi-file opens. Pending Finder requests wait for active renders and save prompts.
- Moved movie opening to a background thread. Slow project, movie or sequence opens offer a system file picker. Late results from superseded requests cannot replace the current document.

### NoeticEngine desktop 0.27

- Added Clay, Crease and Scrape brushes, adjustable spacing, perspective brush outlines and mirrored previews. Grab follows the original contact depth.
- Sculpt strokes start with **Connected only** enabled. **Front faces** is optional. The Protected menu can grow, shrink, smooth and sharpen masks.
- Added **Burrow**, an editable clay rabbit with eleven connected regions. Sculpting reuses vertex connectivity and checks only triangles touched by each mark.

### NoeticEngine desktop 0.26

- Added metallic and roughness maps to the studio renderer, path tracer, Surface panel and GLB exchange. Both images share UVs and can use different resolutions.
- Added the **Inlay** pocket compass and the `--finish` command. Projects with finish maps use format version 14.

### NoeticEngine desktop 0.25

- Added **Join meshes**, **Separate → Selected faces** and **Separate → By loose parts**. Compatible image maps, UVs, vertex paint, sculpt masks and shared motion tracks follow the geometry.
- Added **Convert text to mesh**, command-line assembly tools and the **Keepsake** gallery project with six separable painted rings.

### NoeticEngine desktop 0.24

- Corrected directional bias in studio motion blur. Reversing a slow pan previously changed the width of a moving edge.
- Improved edge detail in multi-sample studio renders. Eight- and sixteen-sample exports now share shadow filtering work across passes.

### NoeticEngine desktop 0.23

- Added **Check frames** to the lossless movie viewer. Scan the clip with or without its loop seam, jump to flagged frames and locate the strongest local change on the image.

### NoeticEngine desktop 0.22

- Reduced shadow rendering work in animated scenes. Moving an object now updates the point and spot light views it enters, occupies or leaves. Meshes outside a light view skip its depth pass.

### NoeticEngine desktop 0.21.1

- Fixed orientation errors when importing animated GLB poses close to a vertical rotation. Added tests for both poles and the walking study.

### NoeticEngine desktop 0.21

- Added the standalone Rust editor and its GPU viewport, offline path tracer and command-line renderer.
- Added a mesh modifier stack with editable solid Boolean operations, sculpting, painting, text and profile tools.
- Added keyframe editing, motion arrays, rigging, physics, cloth and motion checks.
- Added transparent PNG, OpenEXR and lossless movie export, a movie viewer and a shot sequencer.
- Kept the existing Blender extension and JavaScript API under their original identifiers. The [JavaScript guide](docs/javascript.md) now has its own page.

### Blender and JavaScript

- Added `tools/preflight.py`, one check to run before a long render. It reads every picture from the camera, names what it could not measure, and separates faults from notes. Copies of the saved file share the work.
- Background jobs now start with the capacity that is free, adjust as the load changes and keep a Worker Log with the result (`crew`). Only one process renders at a time.
- Added `Traffic` and `Pace` to plan individual and group walks around obstacles and each other before baking, and `Bend`, `Gesture`, `Follow`, `Contact` and `lead` for stooping, gestures, pets, companions, held points and leashes.
- Added `Wind`, one wind for a shot that moves flags, trees, awnings, washing, hems, hair, leaves, smoke, steam and the sea.
- The sea can now be made from wind and fetch (`spectrum='jonswap'`) with a finer grid near the camera, currents, reflections from walls and smoother bands. Short waves that a pixel cannot show are averaged, which removes the flicker of distant water. Added `float_on`, `check_floats`, `footing`, `hull_foam`, `ripple`, `sea_surface` and `night_shadows`.
- Added `made` and `tied` to record what a part was made from and where both ends of a line are fixed.
- The motion check now rejects distant pairs over the whole interval between frames, which makes crowds faster to check, and reports broken geometry as `NON_FINITE_GEOMETRY`. Do not rely on its results while a signal-based profiler is attached.
- Added `abilities.json`, a list of what the extension can do with the entry point and the test for each ability.
- Added `lean_on_hand` and `lower_between` for people who sit on a ledge or hold an arm up. The leaning palm now stays on the ground within 2 mm (`solver.idle.within_reach`), and the elbow stays behind the body while the hand goes down and comes back.
- Added `keep_dry` and `OPEN_HULL` in `scene/sea.py` to keep the sea out of open boats, and `hang_washing` in `scene/washing.py` for washing that swings on its line.
- Added `posePetEat` in JavaScript and Blender: cats and dogs crouch until the mouth reaches the bowl.
- Shore power hoses on the Karaköy promenade end in a coupling on a junction box, and the thwarts of the quay boats follow the hull.
- Added `tools/people_sheet.py`, which puts close pictures of named people on one sheet to look at what a check reported.
- `solver.arm_clearance.outside` now chooses one continuous elbow side across a shot, keeps seated elbows calm (warm-started per sample, damped across the sequence and smoothed without envelope hold), counts a hand as in a pocket only when it stays there for 0.5 s before and after (never while walking), caps standing/walking wrist and elbow adjustments (`FREE`), and allows 15 mm of standing/walking sleeve-to-coat contact (`TOUCH`).
- Updated `solver.posture.ARMS['strap']` to a palm-on-chest, elbow-at-ribs pose, and restricted seated posture changes in `solver.idle` so propped seats stay put and sitters with crossed/figure-four legs or hands on lap or thighs do not lean forward.
- Trousers in `dresser.dress` now lie all around over shoe shafts or inside knee-high boots and adopt shoe weights near the shaft; cloth beneath a sleeveless vest keeps to the vest up to the armhole (`_beneath`, `garments._armhole`), interior cloth patches disconnected from their own borders are dropped (`_reached`), and headscarves and long hair also clear bag straps between face vertices.
- Added `garments.give_way`, updated `garments.backpack`, and added `ride` stand-off tilt to `garments.shoulder_bag` so tall bags clear swinging thighs and stand off wide coats.
- Extended `solver.hem.swing` with directional leg radii (`radius`), rest-pose cut limits (`bind`), and full recovery (`DEEP`) when a leg passes through cloth.
- Added `solver.holding_ways` for varied everyday holding poses with neighbour avoidance and mouth-timing, `solver.strap_hold` for closing a fist on a worn bag strap within upper-arm angle limits, and regressions `tests/holding_ways.py` and `tests/trousers_over_shoes.py`.
- Walking and standing now follow the supporting leg, and coat clearance preserves the elbow bend and hand orientation of a swinging arm.
- Added recorded pose comparisons, arm adjustment with a soft wrist target, and a Blender check for individual and crowd movement. The report separates blocking poses from motion notes.
- The people contact check also reports a worn bag that cuts into its wearer's own arms, hands or legs. Contacts of the thighs are now named `leg`.
- Added a 59-second Karaköy cutaway, a separate interior tour, a moving crowd, quay cats, gulls, dolphin jumps and underwater life. The portrait view keeps both ferries and the street in frame.
- Added the partial shoreline closure at Merkez Han, individual shop signs and planted steps over the ferry apron. The cats now have a continuous coat, distinct walking and grooming motions, and tail movement that varies with activity.
- Added a depth field, moving sea surface, vessel wakes, harbour reflections, flag motion, ferries and crew actions. The fleet also includes road vehicles and three İETT bus types.
- Added cups, carafes, 31 beverage profiles and volume changes during drinking and pouring. Added courtyard architecture and six finishes including verdigris and fluted glass.
- Enabled 3:4 and 4:3 capture up to 4096 pixels on the long edge with a compatible encoder.
- Added 32 opt-in physical finishes, normal and packed surface maps, and a local HDR reflection environment.
- Added stable shadow projection, screen-space ambient occlusion, atmospheric scattering and colour grading to the WebGL pipeline. The lighting study demonstrates their combined effect.
- Added packed material channels, ambient occlusion controls, shadow presets, bounded scattering volumes and grading to the Blender API.
- Included packaged showcase imports in the capture dependency graph so an edited scene invalidates saved movie shards.
- Added 33 object-specific grasps in JavaScript and Blender, a grip gallery and a handrail example with reach, hold, release and return to idle.
- Fitted drinkware, vehicle controls, writing tools, handheld props and support handles to the hand and object. Added checks for loaded fingers and thumb opposition.
- Added sleeve settling, elbow folds, wind response and posed backpack fitting. Blender winter accessories now follow the garment surface.
- Extended collision checks to moving prop pairs and dressed backpack surfaces. Selected mesh pairs can be checked for overlap and crossing between frames.
- Added a street shelter, service trolley and lidded case, plus a two-handed push and a moving support check. The street delivery example includes a set-down, a stop and a handover.
- Added shared texture coordinates and shelter masks in JavaScript and Blender. The gas-lit street now catches rain on the shop awning and raised pavement. Each open gas burner and its pavement reflection now use 240 lumens.
- Fitted both hands to the trolley rail and added checks for contact and thumb opposition on each hand.
- Corrected handover measurements on transformed stages. Blender can now measure cumulative drift for one rigid object riding on another.
- Added `cache_shadows` and `check_shadow_cache` to the Blender API to switch off EEVEE transparent shadows, stop all-transparent objects from casting shadows with restore support, and report materials or jittered lights that force per-sample shadow redraws.
- Updated Blender `capture.render_frames` to render neighbouring missing frames in animation runs (24 frames at a time by default) while keeping atomic publishing, resume digests, per-frame stop and progress callbacks, and scene restoration.
- Regenerated the Blender translated engine package from the current core sources and synchronized character motion, beverage, sea, lighting and catalogue fixes.
- Added tailored multi-garment dressing (`dresser`, `garments`, `looks`, `patterns`, `tailor`, `hem`, `person`, `person_grip`) with cloth settling over body clearance, sharp vertex-attribute garment patterns, seated/walking hem dynamics with wind callbacks, open-border-preserving mesh reduction, sharp-angle folded hem shading (`set_sharp_from_angle(radians(70))` in `tailor.to_mesh`), expanded footwear lasts, bags and accessories, and plain smooth oval heads without facial features as the default.
- Added general posture, bench neighbour spacing (`elbow_room`, `space_bench_seats` at 0.70 m), uneven-ground support, varied idle behaviour (`solver/idle.py`), dressed arm clearance without elbow jumps (`solver/arm_clearance.py`, tracking smooth elbow poles across frames: measured forearm turns reduced from 57 to 103 deg/frame down to 8 to 20 deg/frame), and hand-over/sip solvers (`solver/hand_holds.py`, with persistent turn-side memory across frames and mouth-aligned drinking that stops the rim 4 to 6 mm in front of the lips with lean at most 41 degrees) together with movement, idle, grip and triangle contact checkers (`checks/posture.py`, `checks/contacts.py`).
- Expanded Blender drinkware to 17 vessels (including waisted tea glass, stemmed wine glass, tumblers, bottles, disposable cups and saucers) and 33 beverages (adding `raki` and `turkishCoffee`), with Geometry Nodes level liquid that stays horizontal and inside moving or tilted vessels.
- Added deep-water wave dispersion speed (`wave_pace`) to `scene/sea.py` (reducing single-frame night water glitter from 6.1% to 1.5%), plus night horizon light streaks (`horizon_profile`, `water_trails`), water-only specular lamp glints (`water_glints`), ballistic camera-facing water splashes (`splash`), and animated sea-material splash foam (`foam_patches` and `bake_sea(..., patches=...)`).
- Added `audit_lamp_lumens` and `spot_sphere_share` in `scene/lighting.py` to check and clamp practical lamps against `engine/core/light_sources.py`.
- Updated weathered shop awnings (`karakoy_cafes` `awning` and `paintAwningTop`) to keep strips near one dye lot, use an even canvas weave, narrow subtle 2 cm sewn seams without dark rods, reduced wall soot, smooth cloth sag without V-shaped ridges, and optional woven block stripes (`stripeHex`), regenerated in the Blender engine package.
- Updated Blender audit tools (`people_cloth_check.py`, `people_moves_check.py`, `people_touch_check.py`, `clear_check.py`, `seated_check.py`) to track animated `hide_render` per frame so hidden people and props are skipped on frames where they are not shown. The collision checks still leave out floor stains but now test stainless and stained parts.
- Added `hands[i].elbowSpread` to the character pose schema and transition blenders so carried elbows can clear moving obstacles such as door leaves without altering standard IK swivel; existing turn poses and joint positions are unchanged (turn test fingerprints updated for the zero-valued field).
- Added pre-render quality gate and scene/actor audit command-line tools under `blender/tools/` (`gate.py`, `gate.sh`, `check.sh`, `solid_check.py`, `moving_check.py`, `clear_check.py`, `popping_check.py`, `seated_check.py`, `people_touch_check.py`, `people_cloth_check.py`, `people_moves_check.py` with 25 deg/frame forearm turn, 9 cm elbow jump and 32/40 deg knee snap limits) with neutral example configuration lists (`capabilities.example.json`, `allowed.example.json`).

## 0.5.1 · 29 December 2026

### Fixed

- Fit cuffs and hems across the take to reduce clipping when wrists turn or knees rise. Keep sleeves aligned through overhead reaches and elbow bends.
- Check the space around packs and straps between keyframes, including clearance from hair and headwear.
- Allow fractional frame numbers in outfit checks to catch intersections between whole frames.

### Changed

- Single dressed CMU clips now move free wrists clear of hips and thighs by default. Turn off **Clear hips and thighs** or pass `free_wrists=False` to `add_motion` to preserve a hand placement, such as a grip on a prop. Paired clips keep their recorded interaction.

### Compatibility

- Rebake existing characters to apply the new fitting and motion corrections. Inspect unusually deep bends or fast turns with the fit checker. Sampled checks can miss brief intersections.
- The JavaScript runtime is unchanged.

## 0.5.0 · 29 December 2026

### Added

- Browse built-in activities and local CMU, HOLD and DIMOS motion in Blender. Queue excerpts, blend them on one character or add both performers from a paired recording.
- Retarget motion to a dressed GNM Body rig. Fit clothing, boots, eyewear, hair and packs to different proportions. Inspect the outfit at the current frame or enable cloth simulation for the top.
- Export body and articulated hand motion from JavaScript. Use mass-dependent timing for lifting and carrying, or follow a route and climb a generated staircase.
- Direct a fixed street shot with timed gestures, snow, footprints, camera-relative sound and staging checks. Check changes inside selected regions of a film and prepare local transfer copies.
- Retain the recorded leg and foot orientation when toes point down. Turn off level-floor correction for sloping ground or steps. Blend movement speeds and align headings when joining recordings.
- Check pack and strap placement against moving arms. Discard unfinished actors if a fitting fails during a paired import. Inspect hidden intersections between the top and the skin.

### Changed

- Blender and JavaScript now share one version number. The Blender ZIP targets Blender 5.3 or later. The JavaScript tarball requires Node.js 22 or later and Three.js 0.179.0 or later.
- CMU and HOLD excerpts use a bounded reader, except for the synchronized handshake. Repeated body fits reuse the model’s relevant shape controls.
- `createSnowfall` now requires a positive integer capacity, a finite numeric seed and a finite, nonnegative margin.

### Fixed

- Keep named cuffs associated with their own forearms during body checks.
- Run the JavaScript CLI when invoked through npm’s executable link.

### Compatibility

The release packages contain engine code and bundled resources. The GNM model, motion recordings, DIMOS checkpoints and scene datasets remain separate. Supply local files to use these optional features. The DIMOS adapter reads exported numeric routes and joints. Generated grips and clothing use NEngine tools and Blender physics. Inspect contact after changes to motion, terrain or proportions.

Sleeves can still intersect the fabric at the sides of the torso. The outfit checker reports self-intersections separately from skin contact at whole frames. Pack clearance is sampled during fitting. Recheck it after editing an action.
