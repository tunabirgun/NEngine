# NoeticEngine desktop

NoeticEngine opens a native window with an editable studio scene. The Rust application uses eframe for the editor and wgpu for both the viewport and offscreen rendering. It needs a compatible graphics driver. Blender runs separately for the optional reference tests.

## First scene

Choose **File → New project** for an empty workspace, **Open loggia still life** to explore a modeled interior or **Open walking study** for an animated mannequin. Press **Space** to play the walk. Click a mesh or its name in the scene list to select it. The checkbox controls visibility in both the viewport and the final image.

Use **Find objects** to search by words in any order. Filter the list to animated, rigged, hidden, visible, textured, transparent or physics objects. Filtering leaves the actual scene and its render visibility unchanged.

Choose **Collections** to browse parts of an assembly. Each object belongs to one path. Type `Turbine/Rotor` under **Destination** and choose **Assign selected**. The slash creates a nested branch. A path can have up to eight levels with 1–64 characters each. Empty branches disappear. Clear the destination to move selected objects to the scene root.

Click a branch to narrow the list. **Parent** moves up one level and **Root** shows the full tree. Search and type filters can narrow the visible rows further. **Select visible matches** uses those filters. Inside **Collections**, **Select visible**, **Hide all** and **Show all** affect the entire branch and its descendants. Visibility changes affect both the viewport and exported images. **Show all** reveals previously hidden members too. Use Undo to restore individual visibility settings.

To move or rename a branch, select it, type an unused destination and click **Rename branch**. Objects retain their transforms and animation. GLB export groups visible meshes under named parent nodes. Import recognizes named grouping nodes without transforms. A branch is for organization and has no transform of its own.

Choose **View → Local View** or press `/` over the viewport to isolate selected objects. Press **A** to reselect the isolated group. The scene list and picking use the same group. Press **0** to check the full shot. Press `/` again or click the gold exit button to restore the previous view and scene list.

Local View leaves the saved visibility and camera unchanged. Explicit edits still affect the project, including hiding objects. Changing the object count, replacing the selected topology or hiding the last visible member ends isolation. Include the cutter in the selection before using a Boolean modifier.

Choose **File → Open lotus lamp** to work with animated bones. **Gallery** opens a searchable collection of seventeen stills and eighteen loops. Click any thumbnail to edit the scene. NoeticEngine generates the meshes locally and renders previews when you first open the gallery. These scenes are separate from the EEVEE comparison fixtures.

Use **File → Save as** to keep the editable project in a self-contained `.noetic` file. The editor reads versions 1 through 19 of the JSON format. Skinning, compositing and exposure sampling require at least version 2. Loop exposure, local shadows and per-track cuts require version 3. Reflections and rigid body settings require version 4. Transparent materials and vertex colors require version 5. Named markers and joints require version 6. Bézier timing requires version 7. Cloth uses version 8. Panorama lighting uses version 9. Editable text uses version 10. Optical glass uses version 11. Transparent film uses version 12. Boolean modifiers use version 13. Metallic and roughness maps use version 14. Object and camera paths use version 15. A custom sun diameter uses version 16. Editable sweeps use version 17. Collections and custom ambient occlusion use version 18. Rigs with a bone count other than four use version 19. The application writes a temporary file beside the destination before replacing a saved project. Keep projects below 192 MiB. The interactive limit is 10,000 objects and two million triangles.

## Open projects and sequences

Use **File → Open** or drop a `.noetic` project, `.noeticcut` sequence or GLB scene into the editor. On macOS, use **Open With → NoeticEngine** in Finder for native projects and sequences. Select the packaged application. If several versions are present, choose the one you want to run. The Linux archive includes a desktop launcher and MIME definitions for desktop installations. Extracting the archive leaves system associations unchanged.

A project opens in the 3D workspace. A sequence opens in the shot sequencer, where **Back to scene** returns to the 3D project. Each workspace has its own unsaved changes and save prompt. If you send several documents at once, choose one from the list. The chooser accepts up to 32 paths. Queued requests can wait for renders, editing tools and dialogs. Exit movie playback to return to the workspace.

If a read takes more than 1.5 seconds, **Choose file…** lets you select a project, sequence or movie of the same kind through the system picker. **Cancel** keeps the existing workspace. The operating system can continue a pending read after you cancel. The editor ignores its result and allows up to four outstanding requests.

### Manage collections from the command line

```sh
noeticengine --gallery foundry Foundry.noetic
noeticengine --collection Foundry.noetic Parts.noetic assign Turbine/Rotor Impeller
noeticengine --collections Parts.noetic
noeticengine --collection Parts.noetic Cabinet.noetic rename Turbine Cabinet
noeticengine --collection Cabinet.noetic Open.noetic hide Cabinet/Rotor
noeticengine --collection Open.noetic Closed.noetic show Cabinet/Rotor
noeticengine --retime Closed.noetic Slow.noetic 1 121 1 241 0 @collection:Cabinet
```

Use `/` for the root. The listing distinguishes direct members from the total including children. Retiming skips hidden objects. Each editing command requires an unused output path.

## Controls

| Task | Control |
| --- | --- |
| Orbit, pan and zoom | Drag with the middle or right mouse button, hold Shift to pan and scroll to zoom |
| Frame the selection | F |
| Toggle objects in the viewport or scene list | Shift-click |
| Select visible objects or clear | A or Alt A in Object mode |
| Select by origin | B then drag, Shift adds and Ctrl subtracts |
| Front, right or top view | 1, 3 or 7 in Object mode |
| Preview the output aspect ratio | 0 or Camera |
| Add or duplicate | Shift A or Shift D |
| Move, rotate or scale | G, R or S with the pointer over the viewport, then X, Y or Z for one axis |
| Snap or move slowly | Hold Ctrl or Shift during a transform |
| Confirm or cancel | Click or Enter to confirm, right-click or Esc to cancel |
| Toggle Edit mode | Tab |
| Join selected objects | Ctrl J or Cmd J |
| Separate selected faces or disconnected pieces | P |
| Select vertices, edges or faces | 1, 2 or 3 in Edit mode |
| Toggle a component, select linked, all or none | Shift-click, L, A or Alt A |
| Extrude selected faces | E in Edit mode |
| Bevel selected edges | Ctrl B or Cmd B in Edit mode |
| Delete selected components and their incident faces | X over the viewport in Edit mode |
| Adjust the brush | [ and ] change the radius, Shift smooths and Ctrl reverses a draw stroke |
| Toggle wireframe or inspector | Z or N |
| Undo or redo | Ctrl Z or Ctrl Shift Z, using Cmd on macOS |
| Play or step | Space or the left and right arrows |
| Insert or remove a key | I or Alt I |
| Save an image | F12 |

The scene uses a right-handed coordinate system with Y up. Positions and lengths use scene units. The inspector shows rotation in degrees. New meshes appear at the camera target.

Orbit, pan, zoom and the axis views let you inspect a shot without changing the saved camera or filling the undo history. Choose **Set camera to view** to use that view in a render, or **Reset view** to follow the camera again. With **Camera keys** active, pressing **I** records the current view in the camera track.

Press **0** for camera view. **Refine** is on by default. In **Render**, choose 4, 8 or 16 samples and set the shutter angle. Pause briefly to see the sample count advance. The draft stays visible until the last sample resolves. Changing the shot discards unfinished samples and playback uses one sample per frame. Turn off **Refine** to keep the draft.

The preview uses the studio renderer at viewport resolution, with an opaque background and no grid. For exact output dimensions or a transparent background, export a frame. The studio renderer combines four coverage samples in a fixed order for refined previews and exports. This reduces rounding differences at edges between repeated exports. The draft uses the graphics adapter’s built-in resolve. The path tracer has separate controls.

### Work with a selection

In **Object** mode, Shift-click objects in the viewport or scene list. Gold marks the active object. Cyan marks the other selected objects. Click a single object with **Select** to start again. Press **A** over the viewport to select visible objects or **Alt A** to clear.

Press **B** and drag a rectangle around object origins. Hidden objects are excluded. Visible objects behind another mesh can be selected. Hold Shift when starting the drag to add, or Ctrl to subtract. Esc cancels. To select by name, open **Ripple** in the gallery, type **Jade** in **Find objects** and click **Select visible matches**. Press **F** to frame the middle ring.

Use **G**, **R** or **S** to transform the selection. The pivot is the mean of the selected origins. Rotation uses world axes. Constrained scaling moves origins on the world axis and scales the matching local channel on each mesh, so rotated meshes stay free of shear. Inspector fields edit the active object. **Shift D** duplicates the selection with a small X offset. **X** removes it. Undo restores the group in one step.

With the object track active, **I** keys the whole selection. **Alt I** removes those keys at the playhead. Camera and pose tracks remain separate. The graph, curve controls and timeline diamonds follow the active track.

Choose **Arrange** to align the minimum, center or maximum of each object's visible bounds with the active object. With three or more objects, space their centers or gaps evenly while keeping the two outer objects fixed. **Copy active material to selection** keeps each mesh's own texture, vertex colors and shading mode.

### Model and sculpt

Choose **Add** for primitives. In **Edit**, click a component and Shift-click to toggle more. Use **Select** to grow or shrink a selection, follow linked geometry or extend a face selection across a flat surface. Selected parts are highlighted through the mesh. For large selections only the first 8,192 highlights are drawn.

Drag with G, R or S or type an exact value and press Enter. For example, **G X 1.5** adds 1.5 world units along X, **R Y 90** adds 90 degrees around Y and **S 2** doubles the size. Component rotation and scaling use local axes about the average of the selected vertices. Typed movement defaults to X and rotation defaults to Y. Only positive scale factors are supported.

Select a flat patch of faces, set **Distance** and press E to extrude the whole region. **Inset** moves each patch toward its center by the chosen fraction. **Split** divides selected edges and repairs neighboring triangles. **Bridge** joins two compatible boundary edges and **Flip edge** changes a diagonal shared by two triangles. Use **Offset normals** for displacement along surface normals. Subdivide a coarse surface before using the sculpt brushes. Each stroke can be undone.

In the Object inspector, use **Add modifier** to build a stack of arrays, bends, twists, tapers, mirror copies, solidification and subdivision. Reorder or remove entries to change the evaluated result. **Apply modifiers** bakes that result for direct face editing or sculpting. Mirror copies are separate shells. Solidify can create intersections on tight folds.

Open **Gallery → Burrow** and choose **Sculpt → Grab**. Increase **Radius** to 1.8, then pull the tip of one ear. **Stroke → Connected only** keeps the other ear and head still. The first face fixes the connected part for the entire stroke, including mirrored tips. Turn this off to sculpt across separate parts of the same object. **Front faces** checks the direction of each vertex normal against the camera. Another surface can still obscure a front-facing vertex.

**Clay** deposits material toward a raised plane. **Crease** cuts a narrow groove and pinches its sides. **Scrape** trims high spots. Hold Ctrl to carve, raise a ridge or fill depressions respectively. Hold Shift to smooth. **Stroke → Spacing** controls the distance between marks as a percentage of the initial projected radius. The stroke follows the surface at press time. Grab locks to the original vertices and depth. Moving outside the viewport ends the stroke.

**Protected** can grow or shrink the mask by one edge at a time. Smooth softens the boundary and Sharpen increases local contrast. These filters follow connected vertices and ignore overlapping parts.

Choose **Sculpt** and enable any combination of local X, Y and Z symmetry. **Pinch** pulls vertices together along the surface and Ctrl reverses it. **Mask** protects the painted vertices. Ctrl erases protection and the **Protected** menu can invert or clear it. The purple overlay shows a sample of up to 8,192 protected vertices. Masks belong to the editing session and can be undone. Topology changes clear them and saved projects omit them.

In Edit mode press **2** for edges and choose **Select → Sharp edges** on a cube. Choose a width in local units and use one segment for a chamfer or up to eight for a rounded profile. Press **Ctrl B** or **Cmd B** over the viewport. Bevel works on closed convex shells with outward normals. It skips flat diagonals. Undo before trying a different width.

### Join and separate meshes

Open **Gallery → Keepsake**. In Object mode select **Rings**, move the pointer over the viewport and press **P → By loose parts**. The six colors are now separate objects. Press **Ctrl J** or **Cmd J** to join them again. Undo or redo either operation in one step. The same commands are in **Edit**.

**Join meshes** brings the selected geometry into the active object's coordinate system. The active name, origin and transform remain in place. Vertices stay separate even where surfaces overlap. To cut away overlapping interiors, use a Boolean union. Matching materials can have different base colors on non-emitting opaque surfaces. Join stores these colors as vertex paint. Image maps must contain the same pixels, but UV layouts may differ.

If material, smoothing or shadow settings differ, **Edit → Join using active surface** explicitly replaces those settings with the active object's settings. It keeps existing vertex paint. The normal Join command rejects glass because the viewport estimates thickness from the combined bounds. Nonuniform scale can affect smooth normals. Splitting an object can change the way translucent parts cast shadows.

**By loose parts** splits the active mesh wherever triangles share no vertex indices. **Selected faces** moves a face selection to a new object and duplicates vertices along the cut. In Edit mode press **3** to select faces, leave at least one face on the original, then use **P**. The new piece stays active in Edit mode. Press **Tab** to move it as an object.

Parts keep the original origin, transform keys and timing. Join accepts static objects or objects with a shared transform and matching motion tracks. Apply modifiers, bake rigs, freeze cloth and turn off rigid bodies before these operations. **Object → Convert text to mesh** keeps the displayed mesh and removes editable lettering. UVs, paint and sculpt masks follow their vertices through the operations. Masks remain local to the editing session.

For command-line use, choose unused output paths and unique, case-sensitive names. The first mesh named after the output path becomes the active object.

```sh
noeticengine --gallery keepsake Keepsake.noetic
noeticengine --separate Keepsake.noetic Loose.noetic Rings
noeticengine --join Loose.noetic Joined.noetic Rings Rings.001 Rings.002 Rings.003 Rings.004 Rings.005
```

### Boolean modeling

Select a solid in **Object** mode. Choose **Boolean…** in the Object inspector and pick another visible object as the cutter. **Difference** removes the overlapping volume, **Union** joins the solids and **Intersection** keeps only their overlap. Drag the preview to orbit and adjust the local offset. Choose **Add modifier** to accept the preview. Undo restores both the original surface and cutter visibility.

The modifier stores the cutter geometry at the current pose, in the target’s local coordinates. Moving the source later leaves the snapshot unchanged. In **Modifiers**, change the operation, offset, rotation or scale. Rotation and scale use the center of the cutter bounds. Remove the modifier to restore its input or use **Apply modifiers** to bake the surface for direct editing.

Use closed, consistently oriented solids. Open boundaries, self-intersections, very thin fragments and point-only joins can fail. Each operand supports up to 16,384 triangles and 128 shells, with a 32,768-triangle result limit. Dense overlaps have a separate work limit. The result uses the target’s material and flat shading. Remove maps and vertex colors from the target first. Use a target without editable text, cloth or a rig.

For a scripted cut, save two overlapping objects named Plate and Tool in Parts.noetic. Run `noeticengine --boolean Parts.noetic Plate difference Tool Cut.noetic`. Use unique, case-sensitive names. The command hides the original tool in the new project. Replace `difference` with `union` or `intersection` for the other operations.

Open **Gallery → Aperture** and inspect the speaker plate. One modifier cuts all 16 slots. Geometry evaluation uses [boolmesh 0.2.3](https://docs.rs/crate/boolmesh/0.2.3). NoeticEngine validates the operands and result, including edge pairing, winding, intersections and volume.

### Shade and light

**Surface** controls the base color, roughness, metallic fraction, emission, smooth shading and shadow casting. Use object-space wood, marble, checker or brushed patterns, or choose a PNG or JPEG and project it onto a pair of local axes. UVs from supported GLB files are used until you change the projection. Remove image maps before topology changes.

Open **Gallery → Inlay** and select **Compass rose**. In **Surface**, lower **Roughness** to compare the polished and satin facets of the gold dial. Use **Load finish map…** to replace the finish without changing the color image. Choose a PNG for exact values. JPEG compression can change the channels.

Both renderers follow the [glTF metallic-roughness convention](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#metallic-roughness-material). Green scales roughness and blue scales metallic in linear space. Red and alpha have no effect. Glass ignores metallic. The first finish map sets the active sliders to 1. Replacing or removing a map keeps the slider values. Both images share the first UV set and repeat outside it. Their resolutions can differ, up to 4096 × 4096 each. **Paint** edits the color image. Create a canvas first if the object has only a finish map.

To apply a map from the command line, use `noeticengine --finish Model.noetic Panel Finish.png Coated.noetic`. Choose a unique object name and a new output file.

Open **Midnight Drift** in the gallery. Select **Bell 1** and try **Opacity** and **Use image alpha**. The latter multiplies the material opacity by the image alpha. **Alpha cutout** hides pixels below the threshold and keeps the rest solid. GLB import and export use [glTF alpha coverage](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#alpha-coverage). Images in existing projects stay opaque until you enable their alpha.

In the viewport, fractional coverage uses [weighted blended transparency](https://jcgt.org/published/0002/02/09/). Overlapping colors are approximate and the front and back of a closed object both contribute. The effect adds about 95 MiB of render targets at 1920 × 1080. Transparent objects receive shadows without casting them. Viewport shadows treat blended surfaces as transparent.

### Transparent film

Open **Silk Current** for a rigged four-second example. Choose **Render → Transparent background** to remove the world and grid from exports. Hide any ground mesh separately. The world still illuminates objects and appears in reflections. The editing viewport keeps its background. Transparent PNGs and animated PNGs use straight alpha. Linear OpenEXR uses premultiplied RGBA. The compositor blends image overlays with the matte. Bloom stays inside it.

For glass, the studio renderer estimates opacity from the transmitted light. The path tracer includes the refracted world inside the silhouette. A single alpha channel cannot bend a replacement background. Render the backdrop inside the scene for that effect.

Open **Gallery → Meridian** and choose **World → Sun**. Change **Diameter** from 1° to 8° and watch the shadow across the sundial. Larger angles spread the sun's energy across wider reflections and soften shadow edges. The range is 0.1° to 20°. Projects without the setting use 4°.

The studio renderer approximates the reflection of the sun with a disk and limits the shadow filter radius to 10 shadow texels in the viewport and 20 in multisample exports. Very soft shadows can reach this limit. Path tracing samples the light directly. Larger angles on polished materials can require more samples.

In **World → Ambient occlusion**, set **Strength** between 0 and 1. The default is 0.5. Zero skips the screen-space contact shading step. **Follow camera distance** uses 3.6% of the orbit distance. Disable it to set **Radius** in scene units. The search spans up to 55 pixels and uses visible depth, so contact shading can change near silhouettes and frame edges. This affects studio images, including linear exports. The path tracer computes its own indirect lighting.

Open **Gallery → Foundry** and press **Space**. The rotor makes one revolution in four seconds. Select **Impeller** and raise **Roughness** to spread the studio reflections across the steel blades. The copper spinner and painted housing provide fixed points of comparison. Select **World** and rotate the environment to change the strip reflections.

In **Surface → Material preview**, choose **Object** to isolate the selected mesh with its current maps and vertex colors. Choose **Sphere** to see only the material settings. Switch between **Studio** and **Coast**, drag to orbit and double-click to reset the view. Preview lighting leaves the project camera, lights and environment unchanged.

Choose **Pin original** before changing the finish. Try **Copper** and drag **Wipe** to compare the pinned material on the left with the current one on the right. **Restore** applies the pinned material as an undoable edit. Both sides share the current maps, vertex colors and smoothing. Changing the mesh or selection, hiding the inspector or opening another document clears the pin. Pins are temporary.

The studio renderer and the path tracer share directional GGX integrals. Their lighting and shadow approximations differ. Version 0.34 changes highlights on metals and distributes local light samples across eight and sixteen-pass exports. Use one build for a complete sequence to avoid a visible change between frames.

Version 0.35 keeps the studio renderer’s lighting calculations on the visible triangle at partially covered edges. It also uses the full light disk on polished surfaces at grazing angles and where normals change rapidly. Small moving highlights can still flicker.

**World** controls the camera, background, ambient intensity and sun. Enable **Point and spot shadows** for up to eight local lights. Each spot with a cone up to 120° uses a 512 × 512 depth map. Wider spots and point lights use six views. The renderer skips meshes outside each light view. When a mesh moves, the renderer updates the views that cover its previous or current position. A mesh outside the camera frame can still cast a visible shadow. The option uses up to 48 MiB of additional shadow textures per renderer and requires project version 3. **Cast shadows** on each mesh controls its contribution to local and sun shadows.

Aperture is an artistic blur amount. Use **Focus on view center** to focus at the orbit target. **FX** adds bloom, fog or a seeded particle emitter. Embers, fountain and snow use ballistic motion without collisions or fluid simulation.

Open **Arc** from **Gallery** and try **World → Environment**. Choose **Coast** for sunset light or **Softboxes** for strip highlights. Adjust **Strength** and **Rotation**. Clear **Show background** to keep the light and reflections while using the solid background. Removing the map restores ambient light. The sun and local lights stay independent.

Use **Load…** for a 2:1 equirectangular panorama up to 4096 × 2048 and 160 MiB. Use linear RGB in a flat single-part OpenEXR or sRGB in JPEG or PNG. Alpha is ignored. Projects embed half-precision linear radiance. **Save map…** exports that map as EXR without applying the world controls. The studio renderer approximates diffuse and glossy lighting with prefiltered data. The path tracer samples the original map on escaping rays. Bright regions also contribute through targeted light samples on up to two bounces. Small bright sources can still take more samples to converge. The loader clips radiance to the range 0–64,000 per channel. A 4096 × 2048 map adds about 85 MiB to each stored shot, even when multiple shots use the same panorama. Use smaller maps to stay within the 192 MiB project or sequence limit.

Turn on **Screen-space reflections** in **World** and try a smooth metallic floor with a roughness near 0.12. This adds a reflection pass on glossy surfaces. The pass can only see surfaces present in the current image. Reflections can fade, break or disappear at silhouettes, occlusions and screen edges. Wireframe mode disables the pass.

Enable **Sample light radius** for broader highlights from nearby lights. Turn it off for faster shading. **Soft highlight roll-off** retains the hue of bright surfaces. **Composite** adds up to 12 ordered adjustments with opacity, masks and blend modes. Combine color grading, selective hue controls, fill, grain, chromatic aberration and one embedded image overlay. The stack operates on display values after tone mapping.

### Trace glass

Open **Chromatic Tide** in the gallery. Select the aquamarine sphere and change **Index of refraction** under **Surface**. Choose **Water**, **Crown** or **Crystal** for a starting point. **Transmission** is the color of white light after traveling one **Tint distance** inside the material. Double that distance to weaken the tint. Roughness up to 0.025 gives a polished surface. Higher values scatter the reflected and transmitted rays. The metallic slider has no effect on glass.

Use closed meshes with outward normals and keep the glass volumes separate. Keep the camera outside partially covered objects. The path tracer uses the entry surface for tint and coverage. It handles one medium at a time. Overlapping and nested glass can produce incorrect colors. Allow 8–12 bounces for reflections inside a solid. At least three surface evaluations are needed to see a print behind two glass interfaces.

The viewport estimates thickness from the shortest scaled mesh dimension. It shows reflection and tint with a straight view through the glass. With four samples per pixel, glass adds about 32 MiB of render targets at 1920 × 1080 over ordinary transparent surfaces. **Render → Path trace** bends rays and models internal reflection. Direct shadows through glass use a straight, tinted segment with up to 12 crossings. They omit focused refractive caustics. The four glass objects in Chromatic Tide have **Cast shadows** off to illuminate the print evenly.

GLB records full transmission, index of refraction and volume absorption. Other viewers may use the shortest local mesh dimension as thickness. The importer accepts fully transmissive nonmetal solids with constant transmission and positive untextured thickness. It combines surface and volume tint at the reference distance. Thin sheets, mixed metals and partial or mapped transmission use the ordinary surface material.

### Extrude text

Choose **Add → 3D text…** or press Shift A. Type up to 256 characters on eight lines. Select Ubuntu Light or Hack Regular, adjust the size, depth, tracking and line spacing, then drag the preview to orbit. Depth and tracking are relative to the font size. Alignment anchors each line by its advance width. A line uses one inferred script direction. The bundled fonts cover Latin and Turkish letters. Missing outlines and intersecting contours can prevent mesh creation.

**Editable title** saves the text settings and generated mesh. Use **Object → Edit 3D text…** to change it later. Applying the text again replaces manual changes to its mesh while retaining the material, transform and keys. Clear masks, vertex colors and image maps before regenerating. Apply modifiers or bake deformations first.

**Separate letters** creates independent meshes centered on their own pivots. Ligatures and combined marks can share a pivot. **Cascade** also adds staggered rise and rotation keys starting at frame 1. Both modes bake the spelling. Open **Orbit** in the gallery to explore a four-second loop with individually timed letter turns. GLB carries the mesh and sampled animation. Use a native project to keep editable wording.

### Revolve an outline

Choose **Add → Revolve profile…**. Select Vase, Cup or Ring. Drag a point on the right half of the chart, or select its number and enter **Radius** and **Height**. Drag the shaded preview to orbit. Use **Fit** to recenter the outline. Hold Shift to snap to the grid.

**Split segment** inserts a midpoint. **Remove** deletes the selected point. A profile has 2–128 points and 3–192 sides. Only the ends of an open outline can touch the axis. Use zero radius at each end to cap both ends. Use **Close outline** for a ring that stays clear of the axis. The editor rejects intersecting outlines.

**Create mesh** adds a regular mesh in one undo step. Open **Kiln** and select any of the three ceramic forms. In **Object**, click **Edit revolved profile…**. The editor recognizes the original ring order in the saved mesh. Sculpting, changing topology or passing through another format can prevent recognition. Clear masks and remove maps and vertex colors before changing a profile. The neutral preview keeps scene materials intact.

### Path trace a still or animation

Open **Northlight** in the gallery and choose **Render → Path trace**. Start at 32 samples and five bounces. Press **Render** to capture the project camera at the playhead. The image refines in the background. **Cancel** retains your last completed frame. Changing the project leaves that frame intact. Check its label before saving.

Raise the samples for cleaner glossy reflections. **Denoise** filters the final image using depth, normals, surface color and local variance. It can soften thin edges and leave mottling on metal. Turn it off to inspect raw samples. **Save PNG** includes exposure and highlight roll-off. **Save EXR** preserves linear half-float color before the display transform. If filter preparation fails after tracing finishes, the editor labels the result as raw. Both formats then save the unfiltered samples. The command line reports this fallback on standard error.

This mode traces camera aperture, reflections, indirect illumination and fractional shadow coverage. It always samples local light radius and shadows, regardless of the viewport switches. Mesh shadow flags still apply. The sun uses the angular diameter in **World**, initially 4°. Without a map, ambient intensity controls the indirect environment, while the background is visible to the camera. Small emissive meshes can produce isolated bright pixels. Bloom and the composite stack are unavailable in this mode.

Set **Shutter** in the path tracing window to sample camera and object motion, rig poses, baked cloth and particles. **Use scene** copies the project angle. **Off** freezes the current pose. The default is 0°. A 180° shutter integrates half a frame centered on the playhead. The sample count is the total per pixel. Motion blur needs at least two samples. The default limit is 32 poses. For fast motion, raise **Poses** up to the sample count to spread the paths over more times. Each pose can require a geometry update. Fast silhouettes can show discrete steps, and the spatial denoiser can soften moving details.

For an animation, set **First** and **Last** or click **All**, then **Export APNG…** or **Export MOV…**. The timeline shows progress and **Cancel**. Both endpoints are included. Output uses the project frame rate. A failed or cancelled render leaves an existing file intact. If denoising fails on a frame, the export stops to avoid mixing raw and filtered images. A short range still samples the original animation at its boundaries. Use the full range for a seamless loop.

The compute adapter needs seven storage buffers per shader stage. A still can use up to 8,388,608 pixels, 4,096 per side, 1,024 samples and 12 bounces. Visible geometry including particles is limited to 512,000 triangles and 1,536,000 vertices. Lower the resolution or hide objects if GPU memory runs short.

### Paint textures and pose a mesh

Select **Paint**, create a canvas and draw directly on the selected object or on its texture. Use **Edit UVs** to move individual coordinates or transform the map, then apply the change. New maps start with planar projection. Overlapping coordinates share paint. Sample colors with a right-click on the canvas. A PNG texture export preserves the original alpha channel.

### Build and pose a rig

Choose **Gallery → Manta** for a sixteen-bone ray with two wings and a tail. Open **Rig** with the ray selected. In Object mode, use **Select** and click a numbered bone in the viewport. The active bone turns gold. In **View → Motion guides**, track its tip to inspect the arc of its movement.

For a new rig, apply modifiers first. In **Rig**, set **Bones** to a number from 1 to 64 and click **Bind rig**. The chain follows the mesh’s longest local axis. In **Rest**, change a tip offset or connect the selected bone to an earlier parent. **Add child** starts a new branch at the selected tip with neutral rotations and no assigned weight. **Remove leaf** transfers its influence to the parent. The other bones keep their keyed rotations.

**Weights** paints through the mesh on the selected plane. Each vertex can blend up to four bones. Adding a fifth influence replaces the weakest. Painting and recalculation normalize the remaining weights. A one-bone rig always has full weight. **Pose** rotates a bone or solves a two-bone chain at the current frame. The IK control writes rotations. It does not pin a target across time.

With **Rig** visible and camera keys off, **I** keys a pose and **Alt I** removes it. Subsequent edits add pose keys automatically. Drag diamonds to move keys. Local angles interpolate linearly in degrees. **Bake pose** keeps the current deformed mesh and removes the rig. **Unbind** restores the original mesh.

### Sweep a profile along a curve

Choose **Add → Sweep curve…**. Start with **Bend**, **Coil** or **Knot**. Drag a point on the left. Choose XY, XZ or YZ to edit another plane. Hold Shift to snap to the grid. **Insert** adds a point after the selection or splits the last open segment. Drag the shaded preview to orbit. **Undo** and **Redo** in the dialog affect the draft. **Create sweep** places the object at the saved camera target.

- **Round** makes a tube. Adjust **Sides** for the cross section and **Aspect** to turn it into an oval.
- **Rectangle** uses four corners. **Ribbon** makes a strip with no thickness. Use Solidify to give it depth.
- **Roll** sets the initial orientation. **Twist** adds rotation along the curve. **Taper** scales the far end of an open curve. **Caps** closes the ends of an open round or rectangular sweep.
- **Closed** shares the first ring of vertices across the seam. It resets taper to 1 and rounds twist to whole turns. Omit the duplicate endpoint.

Use 2–64 control points, at least three for a loop. **Steps** sets the number of segments along the whole curve, from 3 to 1024. Keep twist below 180° per segment. Increase Steps on tight turns. Wide profiles can intersect themselves. Check the result before using a sweep as a Boolean operand.

Select **Object → Edit sweep…** to reshape the original curve. The shaded preview shows the base shape. Applying an edit reevaluates the modifier stack. To sculpt or edit vertices directly, choose **Convert sweep to mesh**. Applying modifiers or freezing a simulation bakes the final shape and removes the curve settings. Undo restores them.

### Use a sweep for motion

Open **Gallery → Flux**, select **Rail** and choose **Object → Edit sweep…**. Change a point and choose **Shuttle** from **Motion**. **Apply changes** replaces that object's keys, cuts and custom timing using the new curve and its saved motion settings. Undo restores both edits. The default **Keep existing keys** leaves all tracks alone.

For a new track, select a different object and choose **Add → Follow path… → From sweep**, or use **Camera path… → From sweep**. This copies the guide's centerline at the current frame before modifiers. Use uniform scale on the guide. To make geometry from an object's saved route, select it and choose **Add → Sweep curve… → From motion**. Each copy is independent. Later edits to keys, transforms or control points do not propagate automatically.

To try the command line, save this profile as `guide.json`. Coordinates are local to the sweep. The profile can be `Round`, `Rectangle` or `Ribbon`. Omitted settings use the Bend preset.

```json
{"points":[[-2,0,0],[0,1,0],[2,0,0]],"profile":"Round","radius":0.08,"steps":96,"sides":24}
```

```sh
noeticengine --sweep @empty guide.json Rail.noetic
noeticengine --gallery flux Flux.noetic
noeticengine --follow-sweep Flux.noetic Shuttle Rail Motion.noetic
```

Use an existing project instead of `@empty` to append a sweep. The follow command takes a unique traveler name or `@camera`, followed by the guide name and a new output filename. It fits the animation to the timeline within the path duration limits and aligns local +Z to the tangent for an object. GLB carries the mesh and sampled poses. Save the native project to retain curve controls.

### Animate a path

Open **Gallery → Transit**, select **Surveyor** and choose **Add → Follow path…**. For a moving camera, choose **Add → Camera path…**. Try **Orbit**, **Arc** or **Rise**. Drag a point on the left and switch between XZ, XY and YZ to change its depth. Shift snaps the drag to grid steps. Drag the right view to orbit around the preview. Use **Insert** and **Remove** to change the route. Keep 2–64 points, at least three for a loop. Omit the duplicate endpoint.

The curve uses centripetal Catmull–Rom interpolation. By default each frame advances an equal distance along the curve. **Ease in/out** slows both ends. **Align +Z to path** turns the mesh along the tangent. **Bank** adds a constant roll in degrees. A camera keeps its current field of view and looks at one fixed point. Avoid passing through that point or directly above or below it.

**Duration** counts frame intervals. **Fit timeline** spans the full project. A closed route with Start 1 and Duration 120 writes 121 keys and plays frames 1–120 when End is 120. Enable **Loop motion blur** for shutter sampling across that seam. A shorter route holds its closing pose through the remaining frames. The timeline extends for longer routes.

**Bake path** replaces the selected track's keys, timing and cuts. It keeps the current object scale and, with alignment off, the current rotation. For rigid bodies use Animated or disable simulation. Review the preview and confirm replacement if the track already has keys. Undo restores the prior track in one step. Reopen the tool to edit the route. Manual key edits leave the route unchanged. **Detach path** removes the saved route and keeps the keys. GLB exports the playback frames.

For the command line, save the following as `route.json`. This camera circles the origin at a height of two units.

```json
{"points":[[0,2,9],[9,2,0],[0,2,-9],[-9,2,0]],"closed":true,"duration":120,"target":[0,0,0]}
```

```sh
noeticengine --gallery transit Transit.noetic
noeticengine --follow Transit.noetic @camera route.json Orbiting.noetic
```

Replace `@camera` with a unique object name to animate a mesh. The command replaces the specified track in a new project. Use world coordinates and a duration of 1–4096 intervals, at least three for a closed path. The last key must be at or before frame 100000. Optional fields default to `start` 1, `closed`, `ease` and `orient` false, `bank` 0 and `target` at the origin.

### Make a motion array

Select a visible mesh and choose **Add → Motion array…** or **Object → Motion array…**. Use a mesh without a rig, active physics or cloth. **Count** includes the source. Choose 2–256 objects.

- **Line** places each copy one XYZ step beyond its neighbor.
- **Grid** uses X between columns and Y and Z between rows.
- **Ring** uses the original pivot as its center and moves the first object out along X. **Face outward** adds a Y turn to each copy.

For a static source, choose **Still**, **Rise** or **Wave**. Rise begins below the final position with an offset angle and scale. Wave creates one cycle of vertical motion and rotation. Use **Fit one cycle** to fill frames 1 through End, with the closing key one frame later. A shorter wave holds its final pose. Use **Loop motion blur** for a looping exposure.

If the source already has transform keys, **Follow source keys** shifts their timing, including custom curves and cuts. Set **Delay** in frames per copy. **Reverse order** changes which object leads. The preview uses separate lighting. Drag to orbit, pause or scrub to inspect the result.

**Create array** writes independent objects and ordinary keyframes. End extends when needed. **Frame array in viewport** adjusts only the inspection view. Choose **Set camera to view** to make it the render camera. Undo removes the array in one step. The project still stores geometry for each copy, so large meshes and textures can reach the 192 MiB save limit.

Open **Ripple** in the gallery for three concentric rings of 60, 40 and 24 independently animated fins. Select **Jade** and open **Graph** to inspect the middle ring moving against the other two.

### Animate and export

Set the playhead, position a mesh and press **I**. At another frame, transform the same mesh. Once a track exists, edits to its pose set a key at the current frame. Toggle **Camera keys** to address the camera. Choose Hold, Linear, Ease or Bézier for the active track. Drag a diamond to retime a key. Moving onto an occupied frame is rejected.

Open **Relay** in the gallery. Select the upper-left tile, **Vane 01**, at frame 1. Open **Timing** and select **Frames 1–23**. Try **Ease out**, then **Apply timing**. The vane now starts quickly and slows into its second key. **Use track** removes the override. **Track** edits the default and **Clear overrides** removes custom intervals. Hold suspends overrides. Imported STEP intervals retain their cuts.

### Retime several tracks

Choose **Retime** beside **Timing**. Use **Active object**, **Selected** or **Camera**. The source range includes both endpoints. **All keys** restores the full source range. Move **Start** to shift the target, change **End** to stretch it or choose **To playhead** to keep the duration. **Half**, **Original** and **Double** use the source duration. Fractional positions round to the nearest frame, with ties going to the later frame.

For a wave, open **Relay**, search for **Vane** and click **Select visible matches**. Choose **Selected** and set **Stagger** to 1 frame. Every participating object starts one frame later than the preceding object in scene order. Negative values move later objects earlier. Hidden objects and tracks without keys in the source range are skipped.

The colored bars show the source range and the span of the resulting keys. A move cannot merge keys, cross another key or leave frames 1–100000. **Apply retime** preserves cuts and timing handles, keeps the playhead fixed and extends playback if needed. Undo reverses the whole edit. Markers, pose keys, simulations and path recipes stay in place. For a loop, check the closing key and adjust playback **End** before export.

The command line accepts an input project, an unused output path, source first and last frames, target first and last frames, signed stagger and one or more unique object names. Use `@all` for visible objects or `@camera` with zero stagger for camera keys.

```sh
noeticengine --gallery relay Relay.noetic
noeticengine --retime Relay.noetic Wave.noetic 1 121 1 61 2 "Vane 01" "Vane 02" "Vane 03"
```

### Edit timing curves

Drag the gold start or blue end handle to shape the curve, or type their **Time** and **Value** coordinates between 0 and 1. The horizontal axis is elapsed time and the vertical axis is progress. Each interval applies to all transform channels on that object or camera. Overrides travel with the starting key. Inserting a key subdivides the active Bézier curve. The timeline warns when a new handle falls outside the normalized range and requires approximation. The shutter and sequencer evaluate the cubic at fractional frames. GLB bakes whole frames. Bone rotations retain their own interpolation.

Choose **Graph** beside the interpolation control to inspect individual object and camera channels. Select a channel, then drag an existing key vertically or use **Value** and **Set** to change it precisely. Click the curve area to scrub, use **Prev key** and **Next key** to move between keys, and **Fit** to restore the full range. Pose keys stay on the timeline.

**Path** shows previous positions in blue and future positions in orange. In **View → Motion guides**, choose the span and spacing, display surrounding poses or follow a bone tip. The local Y tip is a point one local unit above the object origin. Enable **Camera keys** and orbit away from the shot to inspect the camera path. These guides stay out of exported frames.

Switch the graph to **Velocity** to inspect signed change in one channel from the preceding frame, multiplied by fps. Coral triangles mark incoming steps. Drag to scrub. Return to **Value** to edit. **Snap** rounds dragged values. Typed values stay exact.

Choose **Markers** to name a frame. Type a label and frame number, then press Enter. Use **Previous** and **Next** or click a flag to jump. Drag its label to move it. **Snap keys** attracts keys within seven interface points of a marker. Markers after the playback range remain saved. Extend End to see them again.

### Bake physics

Choose **File → Open physics study** and press Space. In **Physics**, change the striker's launch speed and press **Bake physics**. This recalculates motion from frame 1 and replaces the transform tracks of all dynamic objects, including hidden ones. The result is a set of ordinary animation keys. Cancel keeps the previous tracks and Undo restores a completed bake.

Set each body to **Dynamic**, **Fixed**, **Animated collider** or **Off**. Fixed bodies have no keys. Animated colliders follow their sampled translation and rotation and can push dynamic bodies. Active bodies need a constant scale and cannot use a rig. Collisions use oriented bounding boxes or enclosing spheres. Units are meters, kilograms and seconds, with Y up and spin in degrees per second. Each dynamic body can have its own horizontal floor.

The solver limits bakes to 128 colliders and 200,000 dynamic keys. Adaptive substeps help with fast motion, but thin features, very high speeds and extreme mass ratios can still produce missed contacts or jitter. The solver does not compute exact triangle contacts or perform continuous collision detection. It uses sequential impulses with friction following [Erin Catto’s Solver2D discussion](https://box2d.org/posts/2024/02/solver2d/).

Choose **File → Open pendulum study** to explore nine hinged bodies. Jump to **Phase spread** at frame 70. In **Physics**, a dynamic body can have one **World joint**. A hinge rotates around a fixed world axis. A ball socket pins a point while allowing rotation on all axes. A distance joint keeps the center at its original distance from the anchor and leaves rotation free. Changing Length moves the anchor. Rebuild keys with **Bake physics** after edits. The solver supports world attachments only, without body-to-body joints, motors or angular limits.

### Drape fabric

Choose **File → Open cloth study**. In **Physics** click **Bake cloth**, then play or scrub the shot. The patterned fabric falls over a fixed sphere. The bake starts at the rest mesh and updates all cloth sheets, including hidden ones. The cache travels inside the project. Clear it to see the original sheet, freeze the current pose for further modeling or remove cloth to restore the rest mesh. Undo restores the previous state.

For a hanging panel, choose **Add → Fabric grid**, place it above the floor and click **Enable cloth**. The new grid starts pinned along its upper row. In Edit mode select vertices, edges or faces, then choose **Pin selection** to replace the pin set. Mint dots in the Physics view show pinned vertices. **Top edge** pins the highest local Y row. **Free all** releases them. Changing settings or pins discards that sheet’s cache. Bake again after moving a collider or changing the frame range.

Use world-space gravity and wind. **Stretch stiffness** resists changes in edge length. Higher steps and iterations improve constraint convergence and cost more time. The [XPBD](https://mmacklin.com/xpbd.pdf) solver uses area-weighted mass, [substeps](https://mmacklin.com/smallsteps.pdf), an approximate bending constraint and vertex contact against the floor and up to 32 fixed sphere colliders. It excludes cloth self-contact, triangle-interior contacts, moving colliders and boxes. Keep a contact margin on coarse fabric. The solver can stretch fabric and tight folds can intersect.

A cloth mesh needs a triangulated surface with connected fans, no rig, active rigid body or modifiers and no transform keys at bake time. Move or key the result after baking. A shot supports 2–600 frames, up to 6,000 vertices and 14,000 faces per sheet, and two million cached vertex positions in total. Very high iteration counts can exceed the work budget. The shutter interpolates adjacent poses and holds the first and last pose even when other tracks wrap.

GLB writes animated cloth as [morph targets](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#morph-targets). Export allows 256 sampled poses per sheet, 2,048 targets across visible sheets and 64 MiB for morph animation. Native GLB import does not read morph animation. Reopen the original project to edit the simulation.

### Render and inspect movies

Choose **Render → Save lossless MOV…** for the full scene. In **Path trace**, set **First** and **Last** and choose **Export MOV…**. The sequencer can also export MOV. The Rust writer streams independently seekable PNG frames into a QuickTime movie. It preserves straight RGBA, keeps the exact integer frame rate and writes no audio. Long clips can be large. No additional encoder installation is required.

Choose **File → View rendered movie…** or drop a NoeticEngine MOV into the 3D workspace. Press Space to play or pause, use the arrow keys to step, and switch between **Checker**, **Black**, **White** and **Alpha**. The frame label identifies the last decoded image. Playback can skip frames on slow machines. Pause and choose **Save frame…** for the original RGBA image. Press Esc to return to the scene.

Pause and choose **Check frames** to scan a movie of two or more frames. Turn on **Loop** before scanning to include the transition from the last frame to the first. The viewer checks the decoded frames over a neutral checkerboard regardless of the preview backdrop. Playback pauses during the check. **Cancel check** stops the scan and keeps the movie open.

Select a frame number in the report to inspect a cut, flash, black image, hold or brightness change. **Local change** outlines the strongest flagged tile on the displayed frame. Step backward and forward to compare adjacent frames. Fast movement can trigger this warning, and an intentional edit can trigger the cut check. The overlay only appears in the viewer. **Dismiss** clears the report and keeps your place.

In **Sequencer → Add file**, choose a NoeticEngine MOV up to 128 MiB. The saved edit embeds the compressed movie. Each movie uses about a third more space in the edit, which has a 192 MiB total limit. Set the output resolution in **Render**. Movies keep their aspect ratio and have transparent margins when necessary. Use **Blend frames** to interpolate neighboring frames when changing speed. Leave it off for exact frame holds. The player and sequencer accept this application’s lossless MOV layout only. Other QuickTime files and MP4 imports are unsupported.

The container follows the [QuickTime video sample description](https://developer.apple.com/documentation/quicktime-file-format/video_sample_description). Each sample is a complete 8-bit RGBA image. The writer uses 64-bit file offsets and retains only the index and current frames. The .mov file becomes visible at its destination after successful encoding.

### Assemble shots

Open **Sequencer** to combine scene snapshots. Use the active scene or add a saved project. Set the output frame rate, arrange shots and trim the first and last source frames. Speed ranges from 25% to 400%. Reverse starts at the last frame. New 3D shots use **Sample between frames** to evaluate motion at fractional source times. Turn it off for whole-frame holds. Cuts saved by 0.5 load with whole-frame timing. Dissolves overlap the start of a shot with the previous shot and mix the rendered colors in linear light. Leave at least one unblended frame per shot.

Save a separate `.noeticcut` file to keep the whole edit, including copies of all source scenes. Changes in a source project do not propagate into the edit. The preview uses one sample. Animated PNG and MOV exports use the sampling settings of each 3D source. The sequencer supports up to 32 shots, 100,000 output frames and a 192 MiB file. The sequence has no audio track.

Without overlays, edits containing movies use sequence format version 3 and scene-only edits use version 2. To reproduce the cross-rate check, assemble Lotus at 24 fps and Midnight Drift at 30 fps into a 30 fps edit with an 18-frame dissolve. The two shots cover 312 output frames. Inspect frames 163 through 180 to see both sources.

### Animate overlays

Add a base shot and move the playhead to the first frame of the effect. In **Sequencer → Overlays**, choose **Add current scene** or **Add file…** for a saved project or a NoeticEngine MOV. Up to eight layers can span cuts and dissolves. **Raise** moves a layer toward the viewer. Click its timeline lane to edit it. Click a shot to return to shot controls.

**Duration** of zero follows the trimmed source at its playback speed. A longer duration holds the final displayed pose. **To end** fits the duration to the remaining edit. The base shots set the total length. Fades count frame intervals and reach zero opacity on the outer endpoint. Overlapping fades use the lower opacity.

Enable **Animate to end** and set the second transform. Offset percentages refer to the full output width and height. Positive X moves right, positive Y moves down and positive rotation turns clockwise around the center. Use 720° for two turns. **Ease in and out** slows both ends. These transforms are sampled once per output frame. Shutter settings affect motion inside a 3D source.

**Transparent world** hides the native scene background. Movies retain their recorded alpha. For a colored screen, enable **Chroma key**, choose a color, raise **Tolerance** until the screen clears and adjust **Softness** and **Spill removal** at the edges. The key uses chroma distance. The compositor filters premultiplied pixels and blends in linear light using Normal, Add, Screen or Multiply. Rotated reductions use a square filter approximation. Draft playback uses bilinear filtering. Each layer resolves to 8-bit sRGB before the next.

Create the four-second Night Express example in a new folder. Keep the 16:10 aspect ratio so the train is off screen at the loop seam and the scenery fills the frame. Open `Night Express.noeticcut` or reconstruct the edit with the three source projects and two settings files.

```sh
noeticengine --express Express
noeticengine --assemble Lake.noeticcut 30 0 Express/Base.noetic
noeticengine --overlay Lake.noeticcut "Express/Overlay 1.noetic" "Express/Overlay 1.json" Train.noeticcut
noeticengine --overlay Train.noeticcut "Express/Overlay 2.noetic" "Express/Overlay 2.json" Complete.noeticcut
noeticengine --mov Complete.noeticcut Crossing.mov 1280 800
noeticengine --check-mov Crossing.mov 120 30 --loop
```

The settings file is a JSON object. An empty object places the source at frame 1 with its original scale and a transparent world. Use `{"start":12,"duration":60,"from":{"x":-0.5},"to":{"x":0.5},"ease":true,"fade_in":6,"fade_out":6}` to cross one screen width over 60 frames. Offsets and opacity use fractions in JSON. Adding an overlay upgrades the saved edit to version 4. Earlier applications cannot open it.

### Render and exchange

Select the output dimensions in **Render**. The viewport uses four-sample MSAA. Additional export samples (4, 8 or 16) accumulate jittered views in a linear half-float buffer before tone mapping. Set the shutter angle to zero for a sharp still or try 180° for motion blur. Animated exposure normally holds the shot endpoints. Turn on **Loop motion blur** to wrap the shutter across a seamless loop. The viewport previews the framing at one sample.

For soft shadows, start with eight studio samples. The renderer rotates the shadow filter across passes and splits the filter positions between them at 8 and 16 samples. It also distributes pixel offsets independently of the direction of motion to reduce differences between leftward and rightward pans. These changes affect multi-sample exports starting in 0.24. If you resume a sequence begun with an earlier version, render the full shot in one version to keep the appearance consistent.

On GLB import a STEP transition holds the affected object's whole transform, the camera or a rig's full pose during that interval. Other tracks continue to move. On export, mixed tracks hold the earlier value until the last representable timestamp before a jump. Third-party importers may merge those closely spaced keys. Earlier projects with global cuts retain their original absolute cut times when individual keys move. Reimport the source GLB for per-track cuts.

Use **Render → Check motion** or **Check loop** to inspect timing, jumps, holds and camera movement before export. The walk study also checks planted feet and leg lengths. Thresholds flag unusual motion for review. An intentional cut can trigger a failure. The checker samples visible transform, camera and rig tracks, with a two-million-sample budget. For baked cloth, it also checks vertex motion, pin drift, floor and sphere clearance and extension of mesh edges. A peak extension over 15% is a review cue. The checker skips skinned vertex motion and particle simulation.

Export a still, a looping animated PNG, a lossless MOV or a numbered PNG sequence. Background exports use a snapshot of the scene. Cancel leaves completed sequence frames in place. Pick an empty output folder for sequences.

Choose **Render → Save linear OpenEXR** for a still or **Render OpenEXR sequence** for individual frames. The [OpenEXR](https://openexr.com/en/latest/TechnicalIntroduction.html) files store half-float RGB with lossless ZIP compression. They include lighting, fog, depth of field, bloom, vignette and accumulated motion blur before exposure adjustment, highlight roll-off, sRGB encoding and display-space compositing. Transparent renders also include alpha. There is no depth layer or separate render pass. These outputs are available for a 3D scene. Shot edits export animated PNG, MOV and command-line PNG sequences.

OBJ imports and exports static triangles. Use **Append static OBJ or GLB** to add unrigged geometry. Open or drop a GLB to create a new project from its default scene. Set **GLB sampling** in File to choose a one-based clip number and sampling rate. The defaults are clip 1 and 30 fps. Opening never makes the GLB the project's save destination.

GLB exchange includes embedded PNG or JPEG color and finish maps, basic material factors, the first vertex color set, sampled object transforms and a perspective camera track. The camera uses world up and a fixed lens on export. Compatible skins have a single root, 1–64 connected joints, one set of up to four influences per vertex, translation-only inverse bind matrices and rotation-only bone animation. Imported joints are reordered so parents precede their children. Leaf handles extend the incoming segment. A lone joint gets a unit handle along local Y. Skinning and object animation share the one-million-node-frame budget. The editor samples one clip per import. Preserve the native project for original curves, patterns, modifiers, lights, particles, lens effects and compositing.

The native application currently has no direct `.blend` reader, support for disconnected armatures, node compositor or full video sequencer. The walking study uses editable keys on rigid segments. The [Blender extension](../blender/README.md) remains available for existing workflows.

## Build and test

Run these commands from this directory with Rust 1.95 or later. Choose a job count that leaves room for the editor and other applications.

```sh
cargo build --locked --release -j 2
cargo run --locked --release
cargo test --locked --all-targets -- --test-threads=2
cargo test --locked --bin noeticengine -- --ignored --test-threads=1
cargo clippy --locked --all-targets -- -D warnings
```

GPU tests require a live adapter. For a local development bundle, first build the release binary, then run `cargo run --locked --offline --release --example package`. The packager creates a new directory under `target/release` with the platform binary and license notices. Supply a fresh directory after `--` to package another build. The macOS packager signs and verifies the complete bundle locally with an ad hoc signature. Distribution and notarization are separate steps. The [desktop workflow](../.github/workflows/native.yml) defines separate build and smoke checks for macOS, Windows and Linux.

## Command line

To package a cross-compiled executable, build the application with Cargo's `--target` option and build the package example for the host. For example, run `target/release/examples/package --target x86_64-unknown-linux-gnu target/Linux` after both release builds. The packager collects license notices for the selected target. Run the resulting executable on a compatible system to test it.

Use the built executable on the path or replace `noeticengine` below with `target/release/noeticengine`. Choose unused output names. A still render without a frame number uses the saved pose. The path tracer accepts shutter degrees and a pose limit after the frame number. For path-traced animations specify start frame, end frame and shutter degrees, then optionally a pose limit.

```sh
noeticengine --demo Studio.noetic
noeticengine --gallery aperture Radio.noetic
noeticengine --physics Collision.noetic
noeticengine --drape Drape.noetic
noeticengine --bake-cloth Drape.noetic NewDrape.noetic
noeticengine --check-motion NewDrape.noetic
noeticengine --pendulum Pendulum.noetic
noeticengine --bake-physics Collision.noetic Rebaked.noetic
noeticengine --loggia Loggia.noetic
noeticengine --walk Walk.noetic
noeticengine --lotus Lotus.noetic
noeticengine --gallery
noeticengine --gallery crossing Crossing.noetic
noeticengine --gallery drift Drift.noetic
noeticengine --gallery relay Relay.noetic
noeticengine --gallery ripple Ripple.noetic
noeticengine --gallery arc Arc.noetic
noeticengine --gallery kiln Kiln.noetic
noeticengine --gallery meridian Meridian.noetic
noeticengine --gallery orbit Orbit.noetic
noeticengine --gallery glasshouse Tide.noetic
noeticengine --trace Tide.noetic Tide.png 1600 1000 192 10
noeticengine --text "Kıyı" Sign.noetic
noeticengine --cascade "Kıyı" Cascade.noetic
noeticengine --light-world Arc.noetic coast Sunset.noetic
noeticengine --save-world Sunset.noetic Coast.exr
noeticengine --light-world Arc.noetic Coast.exr Relit.noetic
noeticengine --check-motion Relay.noetic --loop
noeticengine --gallery northlight Northlight.noetic
noeticengine --trace Northlight.noetic Northlight.png 1600 1000 128 5
noeticengine --trace-raw Northlight.noetic Northlight.exr 1600 1000 128 5
noeticengine --trace Relay.noetic Motion.png 1600 1000 128 5 103 180 64
noeticengine --trace-apng Relay.noetic Turning.png 800 500 48 5 1 120 102
noeticengine --trace-apng-raw Arc.noetic Preview.png 480 300 16 4 9 18 144
noeticengine --assemble Reel.noeticcut 30 12 Crossing.noetic Drift.noetic
noeticengine --render Reel.noeticcut Transition.png 1280 800 235
noeticengine --apng Reel.noeticcut Reel.png 1280 800
noeticengine Walk.noetic
noeticengine --render Loggia.noetic Table.png 1600 1000
noeticengine --render Walk.noetic Pose.png 800 500 9
noeticengine --sequence Walk.noetic Frames 800 500
noeticengine --exr Lotus.noetic Lamp.exr 1600 1000
noeticengine --exr-sequence Pendulum.noetic LinearFrames 1280 800
noeticengine --apng Walk.noetic Loop.png 800 500
noeticengine --convert Walk.noetic Walk.glb
noeticengine --import Walk.glb Imported.noetic 30 1
noeticengine --convert Lotus.noetic Closed.obj 73
noeticengine --check-motion Walk.noetic --loop
noeticengine --check-apng Loop.png 240 30 --loop
noeticengine --gallery koi Koi.noetic
noeticengine --apng Koi.noetic Koi.png 1280 800
noeticengine --check-apng Koi.png 120 30 --loop --alpha
noeticengine --mov Koi.noetic Koi.mov 1280 800
noeticengine --check-mov Koi.mov 120 30 --loop --alpha
noeticengine --mov-frame Koi.mov 24 Frame.png
noeticengine --trace-mov Koi.noetic Detail.mov 640 400 16 4 11 40 110 8
noeticengine --trace-mov-raw Koi.noetic Raw.mov 640 400 16 4 11 40 110 8
noeticengine --assemble Mixed.noeticcut 30 18 Koi.mov Drift.noetic
noeticengine --mov Mixed.noeticcut Mixed.mov 960 600
noeticengine --film Koi.noetic opaque World.noetic
noeticengine --benchmark Walk.noetic 120 1280 720
noeticengine --benchmark-png Studio.noetic 20 640 400
```

Both benchmarks report the first frame and exclude five warmups from the median and p95. `--benchmark` advances the timeline, renders and reads the pixels back. `--benchmark-png` holds the pose fixed and includes encoding and atomic file writes to temporary storage. Neither measures application launch, scene loading or interactive refresh. The animation checker decodes every output frame and reports timing, dark or frozen stretches, brightness changes, suspected cuts and local changes. It checks full-canvas RGBA with opaque pixels by default. Add `--alpha` to measure visible changes over a fixed checkerboard and ignore invisible RGB values. For image comparisons and interchange verification, see the [Blender reference checks](reference/README.md).
