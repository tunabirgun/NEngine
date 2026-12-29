# Body and movement library

Open Blender 5.3 or later. [Install the NEngine ZIP](../README.md#install-and-play-the-first-walk), press **N** in a 3D Viewport and open **NEngine → Motion Library**. Set **Library folder** to the directory containing `motions.json` and `gnm_body.npz`. Leave the field empty to browse just the built-in activities.

Choose **Movement**, enter any search words and press **Search Library**. Search accepts recording IDs, activity names, categories and sources. **Pick at Random** highlights a match without adding anything. Movement filters use the titles, so a crouched walk can appear under both walking and crouching. Some source titles are incomplete.

## Try a movement

| Movement | Starting point | What to expect |
| --- | --- | --- |
| Walk | `CMU:02_01` | A short forward walk |
| Run | `CMU:09_01` | A running stride at capture speed |
| Climb stairs | **Add Stair Walk** | A fitted staircase and an ascending or descending walker |
| Climb a ladder | `CMU:13_33` from 2 s | Body motion only. Supply the ladder and check the grips |
| Crouch | `NEngine:crouch` or `CMU:136_09` | A crouch or a moving crouch |
| Sit and rise | `NEngine:chair` | Approach, turn, sit, stand and depart with a chair |
| Greet someone | `CMU:18_01` | Two people with a timed handshake |
| Reach | `HOLD:BimanualARStepAndReach_001` from 11 s | A step and two-handed reach |
| Pass an object | `NEngine:handover` | Two people and a bottle |

Click a title to add it at the current frame. NEngine activities have their own figures, props and timing. CMU and HOLD recordings move bodies only. Choose an excerpt of up to 120 seconds and enable **Include partner** for paired takes. The start positions share a common frame at the cursor.

Use **Level floor** for recordings on flat ground. **Steady planted feet** reduces small drifts during contact and leaves longer slides and pivots alone. Turn **Level floor** off for uneven ground or steps. This preserves recorded foot heights, disables foot locking and skips sole compression against the zero plane. In Python, pass `flat_floor=False` to `add_motion` or `add_motion_sequence`. Inspect foot contact against the actual terrain. **Add Stair Walk** uses its own tread heights.

## Blend recordings on one person

1. Click **Queue** next to each recording in playback order. Each entry stores its own start and length in seconds. Search again to find the next take.
2. Adjust the excerpts and **Blend (s)**. Start with 0.45 s and leave at least six playback samples in each clip. Keep the requested total within 120 s.
3. Choose the build and outfit, then **Bake Sequence**. Scrub the new armature’s action. Use the X beside an entry to remove it from the queue.

A starting example is `02_01`, `09_01`, `02_02`, then `136_09`. The solver compares hand and foot positions and speeds, allowing up to 0.32 s of adjustment at the next in-point. It aligns headings, blends horizontal speed and eases joint rotations across the overlap. The overlap shortens for short clips. The sequence uses one performer from each take. Use the single-take button for synchronized partners and the native activity for prop constraints. Check the join when switching between unrelated poses or different ground levels.

## Fit a person

Use **Add → GNM Body** and choose the Google GNM Body 4.0 file. Select **New Walk**, **Carry a Box**, an existing NEngine armature or an imported performance. In **Selected Person** mode the original stays in place. A separate editable rig appears beside it.

The 88-bone rig uses the model’s deformation weights and selected shape controls, with a plain oval head and visible neck. Chest, waist, hip and arm-length controls range from 0.85 to 1.15. Knitwear, trousers and shoes follow the fitted body. Hair, facial hair, glasses and a hat are optional. Check clearance on extreme builds and bent poses. The [garment tools](garment.md) can bind a separate mesh or transfer it to a second build.

**Carry a Box** uses mass to vary lean, box position, sway and finger curl. A [distance-based hand solver](dcgrasp.md) adjusts the grip. These are geometric controls inspired by [MACS](https://vcai.mpi-inf.mpg.de/projects/MACS/) and DCGrasp. The extension does not include their trained models, GarmentCrafter inference or the full GNM pose-correction network.

## Dress a recording

Expand **Body and wardrobe** before adding or sequencing clips. Choose a top and bottoms, footwear, a hairstyle and colour, facial hair, eyewear, a hat and a pack. The boot shaft follows the shin, the sole bends at the toes, and trousers taper inside tall boots. Packs fit against sampled torso positions and respond to acceleration. The shoulder straps close across the sternum. Changing the action after fitting can change clearance.

The fitted panels follow the armature by default. **Simulate fabric** adds Blender cloth to the top, with a pinned yoke and sleeves, a flexible hem, body collision and self-collision. Play forward from the start or bake Blender’s cloth cache before rendering out of order. Keep the cache with the scene. Fully covered faces are omitted on the visible mannequin. A separate, intact surface drives the fit and collisions.

Rebake an existing character to use the updated fit. NEngine sets cuff length and hem height once for the take, then adjusts shoulder and elbow clearance as the arms move.

**Clear hips and thighs** gives free wrists room near the hips and raised thighs in a single CMU recording. For a hand that must follow a prop, turn this off or pass `free_wrists=False` to `api.add_motion`. Paired takes skip the adjustment automatically. Check reach after changing arm length or chest width.

Select a dressed body and choose **Check Outfit at Current Frame**. The check includes the fractional part of the playhead position. Two Python calls let you inspect several frames.

- `api.check_outfit(rig, [1, 12.5, 24])` returns frame, object names and intersecting face-pair count for selected visible layers. It compares skin with clothing, packs and straps with body, clothing, hair, head and hat, glasses with head, hair and hat, and hair with hat.
- `api.check_fit(rig, [1, 12, 24])` checks the top against the complete skin. Look for negative estimated clearance in metres, vertices inside the skin, crossing faces and self-intersections in the top or underarm. With live cloth, evaluate consecutive frames from the start.

These checks sample specific surfaces and poses. Pack fitting also tests intermediate poses and interpolates nearby surfaces between samples. If an arm or hairstyle leaves no clear path for the straps, choose another pack, shorten the hair or adjust the movement. Very abrupt motion can require more animation keys. Check fast movements, deep bends and interactions again after editing a baked action.

## Use Blender’s Python Console

Set the library folder in the sidebar first. Each example creates a new rig. Move the cursor between examples to separate them.

```python
from pathlib import Path
import bpy
from bl_ext.user_default.nengine import api

root = Path(bpy.path.abspath(bpy.context.scene.ne_motion_library.folder))
runs = api.search_motions(root, movement='Running')
pair = api.add_motion(root, 'CMU:18_01', paired=True)
sequence = api.add_motion_sequence(root, [
    ('CMU:02_01', 0, 2.4), ('CMU:09_01', 0, 1.25),
    ('CMU:02_02', 0, 2.4), ('CMU:136_09', 1, 2),
], blend=.47)
walker, steps = api.add_stair_walk(root, steps=5, descending=True)
carry = api.MassCarry(api.Walk(distance=2), mass_kg=6)
actor = api.bake_gnm_body(root / 'gnm_body.npz', carry, chest=.95, hair='bob')
```

Use `api.animate('chair')` for a native activity with its props. For JavaScript performances, call `characters.sampleBodyMotion(figure, evaluate, {fps: 30, frames: 90})`. Have `evaluate(seconds)` apply the pose to the figure. Save the returned object as JSON and use **GNM Body → JavaScript Clip**. It includes body matrices normalized to a 1.72 m reference and finger frames when both hands are articulated. Props are separate.

## Prepare a library

The extension reads local files offline. The separate model and recordings retain their source terms.

- Place [GNM Body 4.0](https://huggingface.co/google/gnm-v4/tree/main/v4_0) at the root as `gnm_body.npz`. See the [body specification](https://github.com/google/GNM/blob/main/gnm/shape/README_BODY.md).
- Keep the [CMU MotionBuilder conversion](https://github.com/una-dinosauria/cmu-mocap) under `CMU/`, including its index text file and data folders. See the [paired capture guide](cmu.md).
- Place full-scale 120 Hz [HOLD recordings](https://github.com/rai-opensource/hold) with estimated sole markers under `HOLD/`.
- Put [DIMOS exports](dimos.md) in `DIMOS/`. Search again after adding numeric waypoint or joint files. These entries need no reindexing.

To index your own collection, choose its parent folder in **Motion Library** and click **Create Library Index**. The same index can be built from the repository root with `python3 blender/tools/index_motions.py "/path/to/library"`. Both methods leave an existing index untouched. To rebuild, move the old index to a backup location first. If the folder already contains `motions.json`, go straight to **Search Library**.

The GitHub release contains the offline Blender extension and a separate JavaScript package. Supply the model and recordings locally. NEngine makes no network requests to obtain them.
