# Direct a winter street

Run [winter_walk.py](winter_walk.py) in Blender’s Text Editor to try a walk, a glance, a wool scarf, a shoulder bag and fresh snow in a new scene. It keeps the original scene and writes no files. Fitting the clothes can take a few minutes. The example is silent. Supply local recordings for the sound steps below.

## Establish the place

For a reconstruction, keep a local record for each frontage. Record the side of the street, adjacent doors, historical number, source date, camera direction and which details are uncertain. Verify a business against the address **and** the year. Compare the order of windows, cornices, passage entrances and street junctions across photographs before transferring a location from a modern map. Use current views for surviving geometry. Leave uncertain tenants unlabeled or identify the inference in the production notes.

Model the visible return walls, roof pitches, ridges, chimneys, rainwater paths and shop depth individually. Give each window a sill and an interior behind it. Check lettering, prices and street furniture at the delivery size. For a tram, inspect the wheel and rail contact, clearance under the apron, driver height, hand controls, platform and overhead connection from the locked shot and a low side view. Keep an unobstructed line to the driver's window and the nearest speaking pair.

## Set the shot

1. In **Audio, Captions & Output**, apply **Portrait 3:4 Post (1080 × 1440)** before framing. It sets 60 fps and stereo AAC. A shot lasting 89 seconds at 60 fps uses frames 1 through 5340 inclusive. Other durations and formats remain available.
2. Set the camera direction. Select the static set, including the front buildings, and choose **Frame Selected Set**. It fits evaluated geometry at this frame, preserves the previous camera, sets a minimum margin of 5.5% and gives camera rays a black background. Check the final compositor, especially if it adds glow or a world override.
3. Check the tallest umbrella, the vehicle at both ends of its route and the closest passing coat. Supply extra framing geometry if a moving part extends outside the selected set. Use `api.check_fixed_camera()` for the full range and `api.capture.render_frames(folder, fixed_camera=True)` to refuse camera or lens drift before capture.

## Direct the movement

Use **Add → Detailed Person** and choose the coat in Adjust Last Operation. Apply a movement, select the armature and choose **Winter Wear**. Choose a scarf, a front or rear bag and a free hand for the umbrella. Use Undo to change an outfit. The neutral face setting hides separate eye and nose parts while retaining glasses, hair and facial hair. The umbrella pose needs a bound body. Check both eyelets, the shoulder and the returning arm over the whole stride. The strap is fitted against the resting garment.

Time the glance before the stressed word. Let the head settle, then the hand, while the feet continue. Use separate timing for the listener. A listening gesture can be as small as a nod with `gesture=0`. `api.ActingWalk` applies these functions to a fresh pose at any requested frame.

| Beat | Control and check |
| --- | --- |
| A shop across the street | `point_at` takes a shoulder-relative target in Blender axes. Let the eyes’ implied direction, head and chest lead the wrist. Check the hand against the actual sign. |
| Holding a sleeve | `sleeve_reach` follows the partner’s moving forearm. Set start, arrival, release and end in seconds. Inspect the withdrawal frame by frame. |
| Linking arms | `arm_in_arm` returns both poses. Use the same time for both and apply the partner offset once when placing the second actor. The supporting forearm enters the bent arm from below. |
| An icy step | `slip_recovery` moves the sliding foot and counters with hips and arms. Solve a supporting hand after applying the recovery. |
| After a line | Use `speech_reaction` and `brush_lapel` sparingly. Give each person a reason to look away, browse, keep walking or wait. |

The [paired motion tests](../tests/acting.py) show both sides, staggered strides and the elbow intersection check. Retargeting, arm clearance and clothing can change the final pose. Review contact in the delivered view and a close side view.

## Use either skeleton

The following example uses the installed extension and an existing `model_path` pointing at the local GNM Body file. The model is separate from the extension. The same marker calls work with the native armature in the winter walk example. **Winter Wear** targets the native detailed rig. For a GNM body choose its own outfit, shoes and hair when baking.

```python
from functools import partial
from bl_ext.user_default.nengine import api

walk = api.Walk(distance=2.4, pace=.98, seed=6)
plan = api.ActingWalk(walk, partial(api.speech_reaction, accent=1.2, yaw=.45))
rig = api.bake_gnm_body(model_path, plan, chest=.94, reach=.96, glasses=True)
actor = api.street_actor(rig, plan, name="Walker",
                         surface=lambda x, y: "snow" if y > -2 else "tile")
```

The head, chest and ankle markers follow evaluated bones. When the bake starts late, pass the same Blender frame as `start` to both calls. The gait schedule supplies the footfalls. Placements, rotations and scales are sampled at each strike. Recompute the strikes after changing the route. Use upright rigs with uniform ground scale and metre units. For a clip with no gait schedule, call `street_actor(rig)` for markers and supply measured `Footfall` events separately.

## Check blocking and contact

Pass named chest markers to `api.check_staging`. A street rectangle uses minimum X, minimum Y, maximum X, maximum Y in metres. Door circles use centre X, centre Y and radius. The check flags visible crossings outside the doors, abrupt position or visibility changes, obscured speakers, companions drifting apart and actors who fail to move during a walking cue. Use the mesh that changes visibility for a switch test. An Empty follows position only. The [staging example](../tests/staging.py) includes deliberate failures.

For sightlines list opaque blockers explicitly. Four blocked rays out of five hide a marker. Orthographic views use parallel sightlines. Run `api.check` on the actual meshes as well. Give the vehicle and each pedestrian a `ClearanceRule`, including the widest passing bag. Use `IntentionalContact` for the exact parts and time window of a grip. Inspect steps between frames. Keep a loop only if the motion, snow state and audio also match across the join.

## Make the snow and sound agree

Use a separate height grid for each surface that can collect snow, including awnings and roofs over pavement. Use `sky_exposure` and `settle_snow` to account for shelter and shedding. Refine the grid near edges and footprints. Supply moving roofs and umbrellas to the flake receiver when required. Pass `actor.strikes` to `snow_tracks`, then call `bake_snow_tracks`. The relief retains the first compression of a cell. This approximation has no later melt or refill.

At one sample rate, provide several mono footstep recordings per surface. `actor.footsteps({"snow": snow_clips, "tile": tile_clips})` returns cues timed to the same landings. Use `actor.speaker` as the source of each line. Put intelligible foreground turns on `dialogue`, conversations intended to blend into the street on `chatter` and the bell, wheels and steps on `foley`. Keep a continuous ambience bed. Record distinct performances, allow brief interruptions and listen to each reply with the surrounding voices before adjusting its start.

`api.mix_camera_audio(cues, ambience=bed, blockers=walls)` follows the camera and moving sources, returning unclipped stereo samples, separate stems and a line report. Review `LINE_BURIED` for masked words. Check peaks before delivery. Intelligibility and emotional timing still require listening.

## Inspect the master

Pass `static_regions` to `api.output.audit_film`. Choose small fixed patches clear of moving objects. Each dictionary needs `id`, `x`, `y`, `width` and `height` as fractions measured from the upper left. `maxStep` limits the mean absolute change in brightness between frames and `maxMean` limits absolute brightness on a scale of 0 to 255. Use the latter for black borders. The report uses zero-based frame indices. Review `metrics["seconds"]` for coverage and each interval’s largest change. Watch every second at speed, including the quiet moments after dialogue, and step through the contact and release frames.
