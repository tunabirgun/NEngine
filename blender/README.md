# NoeticEngine for Blender

Build a scene, animate a character and check the result in Blender 5.3 or later. The extension runs offline. Blender supplies Python, the renderer and the Video Sequencer. Longer jobs can use background instances of the same Blender installation.

## Install and play the first walk

1. Keep the extension ZIP compressed. In Blender, open **Edit → Preferences → Get Extensions**.
2. Open the menu at the upper right, choose **Install from Disk…** and select the ZIP. Enable NoeticEngine if it is unchecked.
3. In the 3D Viewport, switch to Object Mode and press **N**. Choose **NoeticEngine → Add → Starter Room**.
4. Start playback. The walk has its own scene, camera and armature. Select the armature and open the Action Editor to inspect the keys.

The original scene stays in the file. Use Blender’s scene selector to return to it. A saved starter walk plays in Blender without the extension. Keep external media and point caches with any project that uses them.

## Browse the motion library

Open **NoeticEngine → Motion Library**. Search with the folder empty to browse built-in activities, including people and props. Choose an indexed folder to add recordings. The [body and movement guide](examples/body_motion.md) covers walking, running, stairs, sitting, paired actions and fitting clothes.

## Recreate the walking study

Open [walk_study.py](examples/walk_study.py) in Blender’s Text Editor. With the extension enabled and the 3D Viewport in Object Mode, choose **Run Script**. The example uses the default local extension repository. Allow a few minutes for the bake.

The figure walks 3.2 m on a platform marked every 5 cm. **Whole figure** shows the full path. **Footwork** follows the shoes. Select either camera in the Outliner and press **Ctrl + Numpad 0** over the 3D Viewport to [switch the active camera](https://docs.blender.org/manual/en/latest/editors/3dview/navigate/camera_view.html).

Use the Timeline markers to follow the left foot. The heel touches down at frame 91, the sole rests on the wood at 103 and the heel lifts at 128. You can switch cameras while paused on any frame.

## Direct a winter street

Open the [winter walk example](examples/winter_walk.py) or follow the [street direction guide](examples/street_direction.md) for a fixed portrait camera, acting, contact, snow, distance mixing and delivery checks. Native and GNM characters can share speaker, chest and foot markers through `api.street_actor`.

## Make a scene

**Add → New Scene** offers Blank, Isometric Room, Gothic Study, Street Reel and Dialogue. Use the search box in **Add** to find a person, a model or a movement. Place the 3D cursor where you want to add it.

Use **Movement** and **Bake & Edit** for an individual character. **Animated Groups** creates a complete action with the people and props it needs. Once baked, the motion is editable in Blender. Save a copy before replacing an action you have adjusted by hand.

The **Material**, **Light** and **Look of the Scene** panels control appearance. Use **Audio, Captions & Output** for shot markers, local sound files, subtitles, overlays and sequence export. Render with Blender’s own camera, render engine and compositor.

## Check a change

Open **Motion Checks** and choose **Check Motion**. A single pass returns three decisions.

| Check | What to inspect |
| --- | --- |
| Overlap | Unintended intersections and insufficient clearance, including crossings between sampled poses |
| Contact and support | Foot sliding, hovering, stairs, seats, grips and support points |
| Continuity | Sudden jumps or turns in a body, joint or prop |

Set a preview range in the Timeline and enable **Preview Range Only** to check a local edit. Clear it to check the whole shot. Turn on **Loop** if the last frame leads back to the first. The panel shows which frames the last check covered. Run it again after editing.

A partial check applies only to its range. If geometry or contact data cannot be evaluated, inspect the report in Blender’s Text Editor before relying on the result. For a deliberate touch, define the participating parts and the frames of contact. The Python interface exposes `IntentionalContact`, `SupportContactSpec` and `ClearanceRule`.

## Use Blender’s Python Console

For the default local extension repository, run these lines in Blender’s Python Console. They create a separate four-second scene and move the playhead to its midpoint.

```python
from bl_ext.user_default.nengine import api

scene = api.new_scene("gothic-study", seconds=4, fps=60, step=2)
scene.frame_set(120)
print(api.object_types("chair"))
```

If you chose another extension repository, replace `user_default` with its module name. See [the public interface](nengine/api.py) and [executable examples](tests/package_api.py). Use `api.add` for a model, `api.animate` for a named action or custom take, and `api.check` for a motion report. Inspect `api.TITLES` for action keys.

Locations passed to `api.add` use Blender’s Z-up coordinates. The lower-level engine planners use metres with Y up. `api.bake_take` converts the group to Blender coordinates.

The extension includes the procedural engine, native scene builders, motion checks and local media tools. Browser capture workers, Node process management and remote voice services belong to the JavaScript project. Supply your own audio files.

### Point at a moving target

Sample `api.point_at(t, target, accent=2.1, side=1)` at each frame. Use seconds for the current time and the word you want to emphasize. The target is a vector from the shoulder in metres, with local −Y forward and +Z up. Use `side=1` for the left arm and `side=-1` for the right.

Blend the head angles with `attention`, apply `chest_yaw` to the torso and blend the wrist offset with `weight` before solving the elbow. The `index` value controls finger extension. See the [motion tests](tests/pointing.py) for an example with both arms.

### Fit a hand to an object

`api.GRASP_PROFILES` follows the 33 numbered types in [Feix et al.](https://www.eng.yale.edu/grablab/pubs/Feix_THMS2016.pdf#page=5). Use `api.select_grasp('sphere', diameter=0.028)` to choose by object size or `fit = api.fit_grasp(20, diameter=0.009, length=0.14, side='R')` for a specific writing grip. Dimensions are in metres. Use `fit.duration` for the planned finger timing in seconds and `fit.bones(hand_matrix, phase)` for a phase from 0 to 1. Pass `release=True` to reverse the opening and closure. The caller supplies the moving wrist and object transforms.

To close the skinned hand of a GNM `Person` directly onto a prop mesh or named shape (`cup`, `glass`, `rod`, `bag`, `phone`, `sheet`), use `api.PersonHand`, `api.close_grip`, `api.fit_person_grip` and `api.solve_hands`:

```python
hand = api.PersonHand(person, 'R')
grip = api.fit_person_grip(hand, 'cup')
aim = api.free_turn(prop_matrix, joints['handR'], grip.place, shoulder=joints['upperR'][:3, 3])
pose = api.solve_hands(person, joints, {'R': (aim, grip.angles, 1.0)})
```

Use `api.approach_hand`, `api.blend_hand` and `api.free_turn` with a persistent `memory` dict (or `sides={}` in `api.solve_hands`) to keep hand-overs and near-half-turn blends on one side without wrist snaps. Use `api.level_held_frame` to keep held vessels upright below chin height and at most 41 degrees at the mouth. For drinking sips, `api.plan_sips`, `api.sip_vessel_frame` and `api.apply_sip` place the rim 4 to 6 mm in front of the lips while tilting the vessel toward the mouth (at most 41 degrees). Check skinned finger clearances across a shot with `api.HandSurface`, `api.audit_holds` and `api.judge_holds`.

People do not all hold the same thing alike. `nengine.solver.holding_ways` lists three or more ordinary ways each for a cup, simit, phone, cigarette, tea glass, tray, strap, fishing rod and bag, and at least two for a phone call. `choose('cup', seed, 'walk', near=(...))` picks one that no neighbour has, `arm(way, grip, shift(way, seed))` returns the arm pose and `goes(way, seed, first, last)` the seconds at which it goes to the mouth.

For a shoulder bag, `nengine.solver.strap_hold.find(person, joints, side, grip, points, faces, strap, cloth)` closes the fist on the strap in the dressed mesh, and `lifted(hold, points, strap)` draws the strap out to the hand. It returns no hold when the upper arm would lie more than 34° behind the chest or 35° away from it; let that arm hang.

Test: `blender --background --factory-startup --python tests/holding_ways.py -- /path/to/gnm_body.npz`

Rails and umbrella handles use a fitted cylindrical grip. A crate rests on the four finger pads with the thumb bracing the side. Winter scarf and strap fitting samples the posed clothing and stores adjustments on the accessories. The outfit check uses intermediate samples and swept vertices. Small gaps and fast edge crossings may need additional sampling.

### Dress a person in tailored garments

`api.dress` builds a shaped `api.Person`, replaces the scanned head and ears with a plain smooth oval head by default (no eyes, nose, mouth or ears; `face_gain=0.0`), cuts garments with `api.garments` and `api.tailor`, settles cloth layers outside the posed body and shoes, and trims hidden interior faces.

```python
ref = api.Walk(distance=2.0, pace=1.1, seed=1).pose(0).all_joints()
spec = {
    'sex': 'f', 'build': 0.0, 'seed': 11,
    'wear': [
        ('jeans', (0.08, 0.12, 0.22)),
        ('sweater', (0.38, 0.18, 0.14), {'pattern': ('stripes', (0.85, 0.82, 0.76), 0.05)}),
        ('trench', (0.42, 0.35, 0.25)),
    ],
    'bags': [('bag', (0.12, 0.08, 0.06))],
    'shoes': ('running', (0.80, 0.78, 0.74)),
}
person, table, piece = api.dress(spec, 'gnm_body.npz', ref)
```

Skirts, dresses and long coats carry a hem descriptor (`piece.hem`). Build a bone cage with `api.hem_cage(piece.hem, 12, 4)` and animate it over seated knees or walking strides with `api.swing_hem(cage, hips_mats, leg_joints, dt, air=wind_cb)`. Keep wrists, forearms and elbows outside dressed garments across a shot without elbow jumps using `api.clear_arms_outside(piece, person, joints_seq, frames, bodies, dt)`, which tracks smooth elbow poles from frame to frame (measured forearm turns drop from 57 to 103 deg/frame down to 8 to 20 deg/frame). Transfer garment pattern attributes (`stripes`, `pinstripe`, `check`, `sleeves`, `chest`, `yoke`, `sides`, `hem`, `pleats`) onto a Blender mesh with `api.patterns.attach` and mix them in a shader tree with `api.patterns.nodes`. Convert a dressed `Piece` into a Blender mesh (with optional open-border decimation via `api.tailor.reduce_mesh`) using `api.dresser.to_mesh`, which marks edges above 70 degrees sharp (`mesh.set_sharp_from_angle`) so smooth shading does not wrap around folded hems and cuffs.

`hem.swing(..., radius=..., bind=...)` accepts the size of the dressed leg in several directions. With `bind`, the leg joints of the rest pose, a coat or skirt is never pushed further from the leg than its cut allows. Key the hem and the legs at least every fourth frame while the person walks; between sparser keys the leg slips through the cloth.

`garments.shoulder_bag(..., ride=.03)` tips the lower edge of a tall bag outwards for a walker, so that the thigh does not swing into it. The armhole of `garments.vest` stays with the trunk when the arm moves, and the shirt below keeps to the vest up to its edge.

`dresser.dress` lays every trouser leg over the shaft of its shoe, or into a knee-high boot, and lets the hem move with the shoe. Headscarves and long hair lie over the straps of bags.

Test: `blender --background --factory-startup --python tests/trousers_over_shoes.py -- /path/to/gnm_body.npz`

Tailored dressing and `api.Person` read a local `gnm_body.npz` file supplied by the user from the GNM Body dataset (not shipped in the extension; follow the upstream GNM licence terms). Recorded motion clips in the motion library come from user-supplied CMU Motion Capture and HOLD archives under their respective upstream licences.

### Check a pose against recorded movement

Use `api.natural_pose.distances(joints)` on the engine's Y-up joint matrices. Each arm, each leg and the trunk with the head get a separate distance in degrees. To adjust a free arm or try to keep a grip, pass the same world coordinates throughout.

```python
pose = api.natural_pose
point = lambda key: joints[key][:3, 3]
trunk = pose.trunk_frame(point('hips'), point('upperL'), point('upperR'))
elbow, wrist, hand = pose.pull_arm(
    'L', point('upperL'), point('forearmL'), point('handL'), trunk,
    activity='walk', target=None,
)
```

The result preserves segment lengths. The columns of the hand rotation give the transverse axis, back of the hand and finger direction. Pass a wrist position as `target` to try a two-link solution. The solver returns the closest eligible recorded configuration if reaching it would break the bend or free-arm limits, or rotate a segment more than 15° from the reference. Check the returned wrist against the object. A sequence of independent nearest samples can jump between poses.

From the Blender source directory, run `blender -b FILE.blend --python-exit-code 2 -P tools/natural_pose_check.py -- --step 3 --out report.json`. Use `--start` and `--end` for a shorter interval. The tool reads humanoids with named arm, elbow, hand, leg, knee, foot and toe-base bones, including direct collection instances. A camera restricts the check to projected body landmarks. It does not test occlusion. Empty library scenes use the 24 fps, 1,416-frame people timeline. A single animated actor defaults to its keyed interval.

The report contains all blockers and up to 20 notes ranked by relative excess. Each finding has a `block` flag. Exit 1 means at least one blocker. Free arm angles, individual leg and trunk medians outside P1–P99, and standing support knees above 12° block the take. Crowd checks cover arm angles, stance minimum, loading peak, stride median knee bend, standing support, forward lean and free-hand thumb direction. The latter avoids the unstable roll axis of a straight elbow. Nearest distances, conditional bend, directional speed and acceleration are review notes. Motion rates use the sampled frame interval and can miss a spike between samples.

All arms, even during contact, have production limits. Flag extension beyond 60°, extension beyond 40° with over 50° of elbow bend, and an upper arm behind the trunk with over 50° outward tilt. A forward arm lifted over 50° with less than 3° elbow bend for more than two continuous seconds also blocks. These are art direction choices. Real seated and waiting poses can exceed the coupled limit. Standing uses the straighter knee in each sample, then takes its median over stable intervals of at least one second.

The library stores 1,702 poses from 37 CMU subject codes as parent-relative rotations. They cover walking, standing, conversation, sitting, carrying, reaching, crouching, telephone use and eating. Each limb is matched as a unit. The arm rows give shoulder-to-elbow, elbow-to-wrist, fingers and the back of the hand in trunk coordinates. A match minimizes the root mean squared chord distance across directions and reports the corresponding angle. On 7,705 frames from 12 separate subject codes, P99.5 was 43.2° and 55.3° for the left and right arms, 29.2° and 30.6° for the legs and 26.5° for trunk with head. These are pooled sample percentiles. The hand and thumb axes are estimates because the CMU conversion does not track individual fingers.

`load_library()['gait']` includes 101-point percentile curves for ankle, knee, hip and pelvis from the 138 able-bodied participants in [Van Criekinge et al. (2023)](https://pubmed.ncbi.nlm.nih.gov/38040770/) ([CC0 workbook](https://doi.org/10.6084/m9.figshare.24192489.v1)). Only aggregate curves and summaries ship. Peak forward ankle separation approximates heel contact. The level-walking check uses steady strides at 0.6–2.2 m/s and skips detected flight, height changes, turns and prams. It compares stride length and cadence with speed normalized by estimated height, twice the summed thigh and shin lengths. The report gives measured metres and steps per minute per leg, and dimensionless residuals for the population. The unsigned rig knee angle cannot distinguish hyperextension. Brief appearances may lack a complete stride.

`ROM` records reference excursions in degrees, including the larger of the two adult group means in the [CDC range of motion study, ages 20–44](https://archive.cdc.gov/www_cdc_gov/ncbddd/jointrom/index.html), [shoulder measurements](https://johnson.edu/wp-content/uploads/2022/09/Skills-Checklist-Booklet-2022-23.pdf#page=44), [wrist measurements](https://www.skinbonescme.com/wp-content/uploads/2025/05/Randolph-Orthopaedic-Physical-Exam-Techniques-Travis-Randolph.pdf#page=8) and the [spinal measurement convention, note 2](https://www.law.cornell.edu/cfr/text/38/4.71a). Group means are descriptive. The conditional elbow and knee guards interpolate examples from [Jiang and Liu, figures 4 and 5](https://arxiv.org/pdf/1709.08685). The comparison uses the ideas of pose conditioning and distance to real movement in [Akhter and Black](https://openaccess.thecvf.com/content_cvpr_2015/papers/Akhter_Pose-Conditioned_Joint_Angle_2015_CVPR_paper.pdf), [Pose-NDF](https://arxiv.org/pdf/2207.13807) and [NRDF](https://arxiv.org/html/2403.03122v2). It uses no third-party trained weights.

The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217. CMU permits worldwide research and commercial use. Bruce Hahne's 2010 MotionBuilder BVH conversion adds no restrictions. The solver data file contains the credit and take list. See also [CMU BVH motion](examples/cmu.md).

For hanging arms, `api.clear_arms_outside` turns the whole arm by at most 2.6° and returns a Boolean mask whose `.remainder` gives the clearance still needed from the garment in metres per sample, left then right. Across a shot it chooses one continuous elbow side (warm-started, damped and smoothed without envelope hold when `sits=True`), counts a hand as inside a pocket only when stationary there for 0.5 s before and after and never while walking, allows 15 mm of sleeve-to-coat touch when standing or walking, and caps standing/walking shifts at 5 cm for free wrists and 0.12 / 0.25 rad for free / led elbows.

### Standing, seated, uneven ground and varied idle

`api.Stand`, `api.Sit`, `api.Crouch`, `api.Route`, `api.Run`, `api.OnGround`, `api.Linked` and `api.Still` compose full-body joint motion in Y-up metres while keeping feet planted, arm blends clear of the trunk and joints inside anatomical limits. Attach `api.attach_idle` with an `api.IdleConfig` to layer breathing, weight shifts, head glances and free-hand adjustments driven by the engine's idle planner.

```python
act = api.Stand(seed=11, arms=('hang', 'hang'))
plan = api.attach_idle(act, api.IdleConfig(name='person_a', duration=20.0, mood='day'))
mover = api.Still(act, x=0.0, z=0.0, yaw=0.0)
samples = api.sample_joints(mover, [i / 24.0 for i in range(240)])
faults = api.audit_movement(samples, kind='still', fps=24.0)
```

People on a ledge or quay often lean back on one hand. `api.lean_on_hand(act, side, spans, drop=0.0)` puts the palm flat on the ground about 25 cm behind the hip during `spans` (seconds) and the hand on the thigh between them. `drop` is how far the ground lies below the seat, up to 0.1 m. The palm does not slide while the trunk breathes or the head turns, and on its way it passes close to the hip so the elbow stays behind the body. Raised arms tire after some seconds: `api.lower_between(act, side, 'point')` lets the arm down between shorter spells, also for `photo`, `offer` and `shade`.

Wrap a walking `api.Route` in `api.OnGround(route, 0.0, route.end, floor=height_fn)` so footsteps follow ramps or steps without sinking. Keep neighbours sharing a bench at least 0.70 m apart without crossing the bench ends using `api.elbow_room` and `api.space_bench_seats`. Check idle naturalness and neighbour desynchronisation with `api.audit_idle` and `api.neighbour_similarity`.

### Plan a crowd before baking

`api.Traffic` reserves a path and a time for every person, so a walker waits, or the walk is refused, instead of passing through another person or the furniture. `api.Pace` sets the speed from age, hurry and a personal variation.

```python
square = api.Traffic.from_scene(bpy.context.evaluated_depsgraph_get(), floor=.15)
first = square.walk('first', (-6, 0), (6, 0), at=0, pace=api.Pace(age=38, seed=1))
second = square.walk('second', (0, -6), (0, 6), at=0, pace=api.Pace(age=72, seed=2), wait=6)
first = api.Gesture(first, 'R', 'phone', 2, 7)
first.check()
```

Ground positions are `(x, z)` in the solver's Y-up metres, so Blender's Y is `-z`. A refused walk raises `ValueError` and names what blocks it. The result goes to `api.bake_gnm_body`. The [busy square example](examples/busy_square.py) places 30 people.

`api.Bend` lets a person stoop while walking. `api.Follow` keeps a pet or companion at a distance and in step with its own legs. `api.Contact` holds a hand on a moving point, such as another palm or a handle, and `api.lead` returns the hanging curve of a leash.

### Check a load on a moving surface

For a rigid case on a trolley, give the cargo mesh and supporting mesh unique names. Pass `support_contacts=[api.SupportContactSpec('support', 'Case', 'Deck', start_frame=31, end_frame=180, max_gap_m=.002, max_slip_m=.0005, max_penetration_m=.0002)]` to `api.check`. Use the frames when the case rests on the deck. For a JavaScript transfer, unpack the fields returned by `transfer.contactSpec(fps, firstFrame)` instead.

The slip limit for two props applies to total movement since contact. The checker follows the cargo vertices in the deck's frame, so turning in place counts as slip. Hand grips retain their per-frame limit. If a contact name refers to multiple visible instances, use unique objects for the check.

### Match grain and shelter across pieces

Give aligned panels a common, unscaled Blender object as `texture_frame` in `api.material('oak', texture_frame=origin)`. The grain moves with that object. Leave the option out for separate boards with their own grain.

For exposed pavement, `api.material('wetSlate', shelters=[(-2, 2, -1, 1, 2.25)])` keeps the area below a roof dry. Each rectangle gives the minimum and maximum X, minimum and maximum Y and roof height Z in Blender world metres. The material's wetness control still adjusts the exposed area. This sharp mask works on stationary surfaces.

### Shade and grade an EEVEE scene

Choose the lighting first. The Day preset sets the World and selects AgX. Apply grading afterward so the preset keeps its calibrated exposure as the starting point.

```python
api.apply_light_preset(scene, 'Day')
api.shadow_maps(scene, 'Crisp')
mist = api.add_atmosphere(scene, ((-6, -8, 0), (6, 8, 4)), preset='mist')
api.color_grade(scene, exposure=scene.view_settings.exposure - 0.3,
                temperature=6050, tint=4, look='AgX - Medium High Contrast')
```

`shadow_maps` enables EEVEE shadows and sets scene-wide shadow quality. Choose `Clean`, `Balanced`, `Crisp` or `Legacy`. It returns the number of intact, unshared preset lamps it adjusted. Pass `set_samples=True` to adopt the preset’s render sample count. `color_grade` takes absolute exposure in stops, white balance in kelvin, tint and a look supported by the current view transform. Omit any setting to keep its value.

Each `add_atmosphere` call creates a separate light-scattering Volume between two XYZ corners in metres. It leaves the World alone. Choose `clear`, `haze`, `mist`, `fog` or `dense_fog`. For a uniform layer with 200 m visibility, pass `visibility=200, distance_scale=1, scale_height=0`. A positive scale height in metres fades the density above the lower corner. Positive `anisotropy` favours forward scattering. Hide the volume in renders to disable it.

For a UV-mapped mesh, pass Blender images to `api.material('wetSlate', image_map=paint, orm_map=packed, normal_map=normals, ao_strength=0.4, ao_distance=0.25)`. Set the packed image and tangent-space normal map to **Non-Color** first. Red darkens the base colour using baked occlusion, green supplies roughness and blue supplies metalness. Use either `orm_map` or `rough_map`. The normal map replaces the procedural normal before any bump map is applied. Adjust it with `normal_strength`.

`ao_strength` controls additional contact darkening from 0 to 1. It leaves baked occlusion and procedural dirt intact. `ao_distance` sets the sampling radius from 0.01 to 1 metre. EEVEE samples visible geometry in screen space, so contacts near the frame edge may fade.

### Check practical lamp lumens

`api.audit_lamp_lumens` checks every non-sun scene lamp against the lumen ranges in `engine/core/light_sources.py`, accounting for Blender's omnidirectional spot-power convention through `api.spot_sphere_share`. Pass `scale` when all lamps share an exposure multiplier, `kinds` as `(regex, source_kind, count)` rules, and `limit=True` to clamp lamps that exceed their fixture budget.

```python
rows = api.audit_lamp_lumens(
    scene,
    scale=1.0,
    kinds=[(r'^Street', 'street_led', 1), (r'^Pendant', 'led_warm', 2)],
    default_kind=('led_warm', 1),
    limit=True,
)
```

Each checked light datablock records `ne_lumens` and `ne_lamp`. Specular water-glint twins (`ne_water_glint`) are skipped automatically.

### Animate the sea

Choose **Shift A → NoeticEngine → Animated Sea** at the first frame of the shot. Press **F9** to switch from **Ocean** to **Harbour** or change the size, duration, grid resolution and variation. The surface appears at the 3D cursor. Each wavelength has a pair of shape keys. Edit both curves in the Graph Editor to adjust that component of the swell or chop.

```python
sea = api.bake_sea(preset='ocean', width=24, length=18, resolution=96,
                   wind=8.5, toward=32, depth=16, seconds=8, start=1, seed=4)
```

Distances are in metres and wind speed is in metres per second. The wind heading runs from local −Y toward +X in degrees. Pass `shore_depth=.6` to make the water shallower toward the −Y edge. Waves bend and shorten as the depth decreases. Set `choppiness=0` to keep only vertical motion. Increase `resolution` on wide patches to retain shorter waves. The animation runs at the scene frame rate and holds its last pose after the keyed interval.

Shader wave layers use physical deep-water phase speed `api.wave_pace(length)` (`sqrt(9.81 * length / (2 * pi))`). Matching short ripple speed to physical dispersion reduced single-frame water glitter from 6.1% to 1.5% on night water renders.

For night water reflections without extra scene lighting, build a 1D skyline strip with `api.horizon_profile` and wire broken horizon streaks onto the sea material with `api.water_trails`. Add specular-only, shadowless twin point lights linked exclusively to the water mesh with `api.water_glints`:

```python
strip = api.horizon_profile([(0.30, (1.0, 0.72, 0.35), 8.0, 0.015), (0.72, (0.95, 0.85, 0.65), 6.0, 0.02)])
api.water_trails(sea, strip, strength=1.0, wind_angle=15.0)
glints = api.water_glints(scene, sea, cutoff_distance=170.0)
```

An open boat lies lower inside than the waves outside. `api.keep_dry(sea, boats)` hides the water within the hull outline of each boat (`api.OPEN_HULL`, or your own `hull`) while she rolls and drifts.

`api.hang_washing(collection, a, b, materials, seconds=10.0)` fills a line between two points with towels, shirts and trousers that hang in folds from their pegs and swing slowly. Draw the rope with the same `sag`.

For water impacts, `api.splash(collection, place, frame, direction, size, seed, eye)` creates thousands of millimetre drops on free ballistic flight, drawn as 1/48 s camera-facing streaks that settle in under a second and hide outside their active frames. Pass the resulting splash objects or their `obj['foam']` tuples `(x, y, born_seconds, size)` to `api.bake_sea(..., patches=...)` or `api.foam_patches(sea, patches)` to paint spreading foam directly in the sea shader: white at first, broken into lace after about a second, and gone after about four seconds:

```python
burst = api.splash(scene.collection, (2.5, -1.5, 0.0), 48, (1.8, 0.0, 0.0), 1.0, 7, (0.0, -18.0, 5.0))
sea = api.bake_sea(preset='harbour', width=24, length=18, resolution=64, seconds=8, start=1, patches=[burst])
```

### Share one wind across the scene

Create one `api.Wind` per shot and hand it to everything that moves in the air. Speed is in metres per second at 10 m height. The heading runs from −Y toward +X in degrees, as for the sea.

```python
wind = api.Wind(4.2, 135, seed=1, roughness='suburb')
sea = api.bake_sea(preset='harbour', width=60, length=40, resolution=64, seconds=8, start=1,
                   wind=wind, spectrum='jonswap', fetch=2500, fine=(0, -12, 20, 10), slicks=.4)
api.blow(flag, wind, freedom, kind='flag')
api.plume(wind, (3, 1, 2.6), seconds=8, steam=True)
```

`freedom` gives each vertex a value from 0 where the cloth is fixed to 1 at its free end. `api.blow` also moves trees, awnings, washing and hair. `api.drift_leaf` lets a loose leaf slide until something stops it. Pass the same wind to `api.hang_washing`, and `air=api.hem_air(wind)` to `api.swing_hem`.

With `spectrum='jonswap'` the wave heights follow from the wind and the open water in front of it (`fetch`, in metres). `fine=(x, y, width, length)` puts the dense part of the grid where the camera looks. `current` moves the water, `reflection` returns waves from the listed `walls`, and `slicks` adds smoother bands. The scene records which wind each part was made with, and the check before a render reports parts that no longer match.

`api.float_on(boat, sea, length=9, beam=3)` keeps a hull on the moving surface. Call `api.check_floats(sea)` after you edit its route. `api.footing`, `api.hull_foam` and `api.ripple` add the foam and rings where walls, hulls and small floats meet the water.

### Add a cup or carafe

Choose **Shift A → NoeticEngine → Cup or Carafe** or use the same button in the NoeticEngine sidebar. Choose one of the 17 vessels and one of the 33 drinks listed below. **Fill** sets the fraction of usable volume below the rounded lip. The dialog shows the amount in millilitres. Set it to zero for an empty vessel. Press **F9** immediately after adding the prop to change these choices.

The selected shell sits at the 3D cursor. Moving it carries the handle, liquid and bubbles with it. Edit these meshes separately in Edit Mode. The foam uses a second material on the top and upper sides of the liquid. Use `api.add_saucer` to add a saucer with teaspoon and sugar cubes; its `ne_seat` property gives the height in metres for a cup or tea glass standing on it.

```python
saucer = api.add_saucer(location=(0, 0, 0))
cup = api.add_vessel('teaGlass', fluid='tea', fill=.72, location=(0, 0, saucer['ne_seat']))
carafe = api.add_vessel('wineCarafe', fluid='wine',
                        fill=750 / api.capacity_ml('wineCarafe'), location=(.22, 0, 0))
```

For a cup or glass that moves or tilts during a shot, attach a Geometry Nodes level-liquid cavity with `api.attach_level_liquid` and key its volume-conserving height and slosh with `api.bake_level_liquid`:

```python
liquid = api.attach_level_liquid(cup, 'teaGlass', fluid='tea', fill=.72)
api.bake_level_liquid(liquid, world_matrices, start=1, fps=24.0)
```

Available vessels in `api.VESSELS`: `demitasse`, `teacup`, `mug`, `teaGlass`, `latte`, `pitcher`, `waterCarafe`, `wineCarafe`, `rakiGlass`, `waterGlass`, `tumbler`, `beerGlass`, `wineGlass`, `rakiCarafe`, `waterBottle`, `paperCup` and `plasticCup`. The shell records `ne_capacity_ml`, `ne_fill` and `ne_fluid`. The liquid records `ne_volume_ml`. These values describe the original geometry and stay fixed after manual edits.

### Animate repeated sips

In **Animated Groups → Everyday Actions**, expand **Drink from a Glass / While Seated**. Choose a drink and set the initial fill, sip count and millilitres per sip. Hover over a drink for its cycle duration and a suggested sip size. Select **Drink from a Glass** for a standing character or **Drink While Seated** for a seated one. The separate **Sip Tea** action uses its own tea set.

```python
group = api.animate('sit_drink', fluid='tea', fill=.72, sips=3, sip_ml=38, start=1)
liquid = next(obj for obj in group.objects if 'ne_volume_ml' in obj)
```

In this example the glass starts 72% full and loses 114 mL over three 5.4-second cycles. Each cycle lifts the same tumbler, tips it at the lips and sets it down. The last sip takes at most what remains. The liquid disappears when empty and the action ends after set-down. Use `'drink'` for a standing character.

Use these case-sensitive names for `fluid` in either action.

| Drink group | Python identifiers |
| --- | --- |
| Water and soft drinks | `water`, `sparklingWater`, `cola`, `gingerAle`, `lemonade` |
| Hot drinks | `coffee`, `tea`, `turkishCoffee`, `espresso`, `cappuccino`, `latte`, `hotChocolate`, `matcha` |
| Milk, juice and blended drinks | `milk`, `oatMilk`, `ayran`, `orangeJuice`, `appleJuice`, `smoothie`, `milkshake` |
| Beer and cider | `beer`, `lager`, `stout`, `cider` |
| Wine and spirits | `wine`, `whiteWine`, `roseWine`, `champagne`, `whiskey`, `liquor`, `vodka`, `rum`, `raki` |

The presets control timing, colour and how quickly the surface settles. A milkshake drains later in the sip and settles faster than water. Cappuccino has a thicker foam layer than latte, and champagne has finer bubble trails than sparkling water. These are animation settings. To plan a trim, read `api.activity('drink', fluid='milkshake', sips=2).seconds` before baking.

The liquid mesh has editable shape keys and an animated `ne_volume_ml` custom property. The property records the planned volume at each sample. Changing it after baking leaves the shape keys unchanged. Foam and bubbles have separate shape keys and add no volume to the drink. For the closest match between the moving surface and the glass, keep **Keys** at **Every frame**.

### Bake snow

Run `api.bake_snowfall(api.snowfall(((-2, -2, 0), (2, 2, 4)), 4, 60, seed=42))` to add four seconds of flakes in a four-metre cube. The animation starts at the scene’s first frame. Pass a `surface(x, y, time)` callback to `snowfall` to stop flakes at the first sampled roof or moving object.

For accumulation on a height grid, compute shelter with `api.sky_exposure` and redistribute a depth field with `api.settle_snow`. The [snow tests](tests/snow.py) cover conservation, moving surfaces and playback in arbitrary frame order.

## Before a long render

Run automated scene, contact, movement and shadow checks on the assembled master file before committing GPU time to a full render. Start with the combined check from the Blender source directory. It leaves the file unchanged:

```sh
blender -b masters/scene.blend -P tools/preflight.py -- --out checks/preflight-day.json
```

It reads every picture as the camera sees it and looks for people inside solids or each other, floating feet and seats, legs through clothing, things that appear or vanish, people who freeze or move in step, loose lines and leads, boats off the water and parts made with an older wind, sea or engine. The first lines name what could not be measured. Things that travel but belong to no actor are named first, because nothing checks what they pass through. Then come the faults, and last the notes. Look at every `linked hands` note, since an arm pressed too deep into a partner looks the same to the check as a natural hold. Exit code 0 means clean, 1 means faults and 2 means incomplete. Copies of a saved file share the pictures between as many background instances as the computer can carry. Use `--workers 1` to stay in one process, `--quick` to look at three pictures only, or `--start` and `--end` for part of a shot.

The single checks below go deeper into one subject.

1. **Solid, moving, popping and seat checks:** Run `tools/check.sh` on a master blend and variant name to write `solid-<variant>.json` and `touch-<variant>.json` in the gate schema (pass `--popping`, `--seated` and `--people` to include visibility, seat-support and actor checks), or call the underlying scripts directly: `tools/solid_check.py`, `tools/moving_check.py`, `tools/clear_check.py`, `tools/popping_check.py` (line-of-sight check that no object appears or vanishes in view of the camera) and `tools/seated_check.py` (vertical ray check that every seated actor has a surface beneath the hips). From Python, `api.check_scene_contacts` and `api.check_solid_contacts` report triangle overlaps, penetration depth in millimetres (`api.penetration_depth_mm`) and world coordinates across a frame range.
2. **Actor movement, cloth, idle and grip audits:** Run `tools/people_moves_check.py` (per-bone turn limit 25 deg/frame including forearms, elbow jump 9 cm, knee snap 32 deg walking / 40 deg running, knee jerk 34 deg/frame squared), `tools/people_touch_check.py` (body-part solid contacts) and `tools/people_cloth_check.py` (camera-visible inner-layer poke-through and sunken arms/hands). From Python, `api.audit_movement`, `api.audit_idle`, `api.neighbour_similarity` and `api.audit_holds` check sampled actors for foot sliding, floor sinking, hip jumps, elbow jumps, lockstep neighbours and loose hand holds before baking final shots.
3. **Capability and freshness gate:** Copy [capabilities.example.json](tools/capabilities.example.json) and [allowed.example.json](tools/allowed.example.json) into your project and list the abilities, check JSON files and reasoned fault waivers for each variant (`day`, `night`, and so on). Run `tools/gate.sh` to verify engine module coverage, scene evidence, part freshness, unallowed faults, missing textures, unassigned meshes and transparent shadows in one pass.
4. **Shadow cache audit:** Call `api.check_shadow_cache(scene)` and wrap the render in `with api.cache_shadows(scene):` so transparent shadows and jittered lights do not force per-sample EEVEE shadow redraws.

```sh
sh tools/check.sh masters/scene.blend day --checks-dir checks --step 12 --popping --seated --people
sh tools/gate.sh masters/scene.blend day --capabilities capabilities.json --allowed allowed.json
```

Numbers alone do not tell whether a pose looks natural. Put close pictures of the reported people on one sheet, each as `NAME@FRAME:AZIMUTH:ELEVATION:HALFHEIGHT`:

```sh
blender masters/scene.blend -b --python-exit-code 1 -P tools/people_sheet.py -- sheet.png 420 16 'waiter@120:40:14:1.05' 'waiter@128:40:14:1.05'
```

## Background workers

Background jobs start with the capacity that is free, read it again every two seconds and add or drop workers as the load changes. Only one of them renders at a time. A finished job keeps its **Worker Log** in the scene. To share your own work, call `api.crew.run(command, units)` with a command that ends in `api.crew.serve(work)`. Each unit and each result must fit in JSON.

## Rendering a film faster

In EEVEE, shadow maps are reused across samples for a frame unless a shadow-casting material uses transparent shadows (jittered transparency, [Blender pull request 119480](https://projects.blender.org/blender/blender/pulls/119480)) or a light uses jittered shadows ([Light Settings (EEVEE)](https://docs.blender.org/manual/en/latest/render/eevee/light_settings.html)). Either setting forces EEVEE to redraw shadow maps on every sample.

Use `api.cache_shadows(scene)` before rendering, or wrap the render in a `with` block so every setting is restored afterward. It switches `use_transparent_shadow` off on materials and turns off `visible_shadow` on objects made only of see-through materials, while reporting mixed objects that keep full shadows. Pass `keep=(...)` to leave named materials unchanged. Call `api.check_shadow_cache(scene)` to list see-through shadow materials in use and lights with jittered shadows.

```python
report = api.check_shadow_cache(scene)
with api.cache_shadows(scene) as cached:
    api.capture.render_frames(output_dir, first=1, last=240, resume=True)
```

`api.capture.render_frames` renders neighbouring missing frames in animation runs (24 frames at a time by default) instead of starting a new render call per frame. Existing frames are never overwritten, `resume=True` records completed frame digests, and `stop()` can pause between frames.

Measured on an Apple M5 Pro on an EEVEE film scene with 10 M faces, 390 dressed people and 1,300 materials (81 transparent materials with `use_transparent_shadow` enabled):

- Turning off transparent shadows cut 1080 × 1440 (16 samples) render time from 6.5 s to 2.1 s per frame. Picture difference against a 32-sample reference was unchanged (SSIM 0.9949 before and after).
- Before the shadow change, rendering one call per frame took 8 to 10 s per frame, while rendering the same frames in one animation run took 6 s per frame.
- Rendering at 2160 × 2880 with 8 samples took 2.25 s per frame and was closer to the reference than 1080 × 1440 at 16 samples, even when both were viewed at 1080 × 1440 (SSIM 0.988 against 0.968).

Settings that did not help on the same scene:

- Running two Blender render processes side by side gave no gain (2.8 s per frame against 2.6 s), because the GPU was already busy.
- Persistent data gave no gain.
- Halving shadow map resolution was 8% faster, but changed 1% of pixels by more than 10%.
- Screen-traced reflections and fast GI added almost no render time here.

## Build from source

Run these commands from the `blender` directory in a POSIX shell. Set `B` to your Blender executable if it is outside your search path. The build uses Blender’s bundled Python and needs no package manager. Use a fresh output directory for each build.

```sh
export OUT="$(mktemp -d)"
sh tests/run.sh build
sh tests/run.sh install
sh tests/run.sh replay
```

The installable file is `$OUT/nengine.zip`. The build creates the reference body, packages [the extension](nengine/) and validates its manifest. The install test uses a private profile under `$OUT` and saves a walk. The replay test opens that file in a second profile and compares the baked poses with the solver.

Use the same `OUT` for additional tests. Run each group with `sh tests/run.sh` followed by its name.

| Group | Coverage |
| --- | --- |
| `solver`, `terrain` | Walking styles, reference curves, slopes, stairs and turns |
| `dressed` | Cloth stability on three chairs, hem drape over seated knees, hair and shirt clearance, sole contact and playback on three paths |
| `plait` | Braid movement and garment clearance at half-frame intervals on straight, curved and sloping paths |
| `api`, `interface`, `edits` | Installed Python API, lamp lumen audit, posture and idle checks, scene contact, pre-render and gate checks, scene controls and preservation of manual edits |
| `look` | Native PBR texture channels, ambient occlusion, shadows, volume bounds and colour grading from source |
| `speed` | EEVEE shadow caching, redraw checks, restore, linked libraries and animation-run frame capture from source |
| `motion`, `compare` | Planted faults, planned crowds and comparison against exhaustive pair testing |
| `workers` | Sharing work between background instances, changing load, lost workers and cancelling |
| `models`, `actions` | Model construction, action sampling, short bakes and retargeting |
| `liquids` | Installed sea, wave spectrum, shared wind, floating and wall contact, night water trails and glints, physical wave speed, 33 drink presets, sip timing, foam, bubbles, mesh volumes, surface tilt and shuffled playback |
| `drinkware` | 17 vessels, saucers, level liquid in tilted glasses, handle fit, interior clearance, mesh volumes, drink choices and the add operator |
| `library "/path/to/library"` | Indexing, recorded movement, sequences, paired hands, clothing, shoes, packs, tailored multi-garment dressing, person grips, hand-overs, pets, gestures and companions using the [local motion library](examples/body_motion.md) |
| `street` | Fixed framing, staging, pointing, linked arms, winter wear, footprints, camera sound and actor markers |
| `media` | Sequencer, soundtrack, captions and local export |

## Licence

The Blender integration uses [GPL-3.0-or-later](nengine/COPYING). The [procedural core](nengine/engine/LICENSE), [solver](nengine/solver/LICENSE) and [three.js components](nengine/engine/three/LICENSE) retain their MIT licences. Earcut and the lettering outlines retain their respective ISC and SIL Open Font licences. Their notices ship inside the extension.
