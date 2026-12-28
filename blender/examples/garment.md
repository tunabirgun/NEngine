# Bind a reconstructed garment

Fit a single mesh to the GNM body's rest A-pose in Blender, with the body and garment aligned in Blender's Z-up coordinates and metres. The garment must be unparented, without an armature modifier or groups named for the body's bones. Keep the mesh close to the body: the default maximum distance is 0.15 m.

In Blender's Python Console, with `rig` referring to the GNM Body armature and `garment` to the fitted mesh:

```python
from bl_ext.user_default.nengine.scene.garment import bind_garment

bind_garment(rig, garment, max_distance=0.15)
```

For an OBJ containing one mesh, `import_garment(path, rig, max_distance=0.15)` imports it with Blender's OBJ importer and binds it. Use Blender's import options and `bind_garment` instead if the file needs a different axis convention or manual fitting. If the extension is installed in another repository, replace `user_default` in the import path.

The binder finds the nearest body triangle in the undeformed rest mesh and interpolates its bone weights. It adds vertex groups, parents the garment to the armature and adds an armature modifier. Scrub the animation and inspect the fit. Nearest-surface weights can cross between nearby limbs or layers; this method does not fit the garment, resolve collisions, simulate cloth, or preserve arbitrary pre-existing bone weights.

[GarmentCrafter's project page](https://humansensinglab.github.io/garment-crafter/) describes a progressive point-cloud reconstruction method. Its [repository](https://github.com/humansensinglab/garment-crafter) currently lists no released model or documented output format and provides no license file. This generic OBJ workflow has not been tested against a GarmentCrafter export and does not include its code or model.

## Refit for another body

Use `refit_garment(garment, source_rig, target_rig, max_distance=0.15, clearance=0.0)` to create a separate bound copy. The source can be unbound or already bound to the source rig. Both bodies must have matching mesh topology. The garment must be fitted to the source rest pose and have no shape keys or other modifiers. `clearance` sets a minimum offset along the target surface normal in metres.

The transfer follows corresponding triangles and carries the local surface offset to the target body. Check the result during motion, especially around loose clothing, overlapping limbs and seams. It does not simulate fabric or guarantee collision-free fit.
