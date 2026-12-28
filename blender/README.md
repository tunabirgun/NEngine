# NEngine for Blender

Build a scene, animate a character and check the result in Blender 5.3 or later. The extension runs offline. Blender supplies Python, the renderer and the Video Sequencer. Longer jobs can use background instances of the same Blender installation.

## Install and play the first walk

1. Keep the extension ZIP compressed. In Blender, open **Edit → Preferences → Get Extensions**.
2. Open the menu at the upper right, choose **Install from Disk…** and select the ZIP. Enable NEngine if it is unchecked.
3. In the 3D Viewport, switch to Object Mode and press **N**. Choose **NEngine → Add → Starter Room**.
4. Start playback. The walk has its own scene, camera and armature. Select the armature and open the Action Editor to inspect the keys.

The original scene stays in the file. Use Blender’s scene selector to return to it. A saved starter walk plays in Blender without the extension. Keep external media and point caches with any project that uses them.

## Recreate the walking study

Open [walk_study.py](examples/walk_study.py) in Blender’s Text Editor. With the extension enabled and the 3D Viewport in Object Mode, choose **Run Script**. The example uses the default local extension repository. Allow a few minutes for the bake.

The figure walks 3.2 m on a platform marked every 5 cm. **Whole figure** shows the full path. **Footwork** follows the shoes. Select either camera in the Outliner and press **Ctrl + Numpad 0** over the 3D Viewport to [switch the active camera](https://docs.blender.org/manual/en/latest/editors/3dview/navigate/camera_view.html).

Use the Timeline markers to follow the left foot. The heel touches down at frame 91, the sole rests on the wood at 103 and the heel lifts at 128. You can switch cameras while paused on any frame.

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
| `dressed` | Cloth stability on three chairs, hair and shirt clearance, sole contact and playback on three paths |
| `plait` | Braid movement and garment clearance at half-frame intervals on straight, curved and sloping paths |
| `api`, `interface`, `edits` | Installed Python API, scene controls and preservation of manual edits |
| `motion`, `compare` | Planted faults and comparison against exhaustive pair testing |
| `models`, `actions` | Model construction, action sampling, short bakes and retargeting |
| `media` | Sequencer, soundtrack, captions and local export |

## Licence

The Blender integration uses [GPL-3.0-or-later](nengine/COPYING). The [procedural core](nengine/engine/LICENSE), [solver](nengine/solver/LICENSE) and [three.js components](nengine/engine/three/LICENSE) retain their MIT licences. Earcut and the lettering outlines retain their respective ISC and SIL Open Font licences. Their notices ship inside the extension.
