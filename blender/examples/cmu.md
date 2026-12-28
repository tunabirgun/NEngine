# CMU BVH motion

In Blender, choose the indexed folder under **NEngine → Motion Library**. Search for `18_01`, leave **Include partner** on and select the take. NEngine places both people relative to the cursor and bakes the greeting at the current frame.

To work with the original takes in Blender’s Python Console, first set **Library folder** in the panel.

```python
from pathlib import Path
import bpy
from bl_ext.user_default.nengine import api

root = Path(bpy.path.abspath(bpy.context.scene.ne_motion_library.folder))
a = api.load_cmu_motion(root / 'CMU/data/018/18_01.bvh', fps=30)
b = api.load_cmu_motion(root / 'CMU/data/019/19_01.bvh', fps=30)
a, b = api.handshake_pair(a, b)
poses = a.pose(30), b.pose(30)
```

The adapter uses Blender’s bundled BVH reader and the [CMU scale](https://mocap.cs.cmu.edu/faqs.php). By default it skips the conversion’s initial T-pose. Frame zero is the first performance sample. Fractional frames interpolate between samples. To read an excerpt, pass both `start` and `seconds` in seconds. The last valid frame is `clip.end` at the requested playback rate.

The [18_01](https://github.com/una-dinosauria/cmu-mocap/blob/master/data/018/18_01.bvh) and [19_01](https://github.com/una-dinosauria/cmu-mocap/blob/master/data/019/19_01.bvh) pair has an extra right-hand constraint with approach, hold and release cues. The solver gives the sleeves room at the shoulders and elbows and guides the free hand past the hip. Apply the constraint to the full takes before cutting an excerpt. The library handles this automatically for this pair.

Other paired takes share world coordinates and a common end time. The importer estimates joint rotations from limb directions. Fingers, props, exact contact and toe flexion need inspection after retargeting. Long arms, short arms and different shoulder widths can change what's reachable.

The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.
