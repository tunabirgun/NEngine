# Compare the native renderer with EEVEE and Cycles

Run these commands from `native/` in a POSIX shell with Cargo and Blender 5.3.1 on the path. Both renderers need GPU access. Blender runs for the reference frames and the optional GLB import test. Choose a fresh output directory for each run to avoid reusing old frames.

## Grouped animation

For a grouped motion study, use a native version 18 project with at least 30 frames at 30 fps. Use distinct mesh names, no image textures and a camera with a fixed lens. Key the camera and each animated mesh on every playback frame. An extra closing key one frame beyond the end is allowed. Keep branch names distinct across the tree for Blender’s object list.

```sh
out=$(mktemp -d)
cargo run --release --locked -- --convert Grouped.noetic "$out/Grouped.glb"
blender -b --factory-startup -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- Grouped.noetic "$out/Grouped.glb"
```

The verifier checks names and collection paths in the GLB before Blender opens it. It then walks the imported parent nodes and compares every mesh and camera transform at each frame. Blender can append a numeric suffix when a mesh shares its name with its parent empty. The verifier checks for this specific collision.

## Studio

The first view includes the floor and cast shadows. Each renderer produces a color frame and a geometry mask from the same camera. The mask uses white emissive materials against black with all lights off.

```sh
out=$(mktemp -d)
cargo run --locked -- --demo "$out/studio.json"
blender -b --factory-startup -t 2 --python-exit-code 1 -P reference/eevee.py -- \
  "$out/studio.json" "$out/eevee.png" "$out/mask.json" "$out/eevee-mask.png"
cargo run --locked -- --render "$out/studio.json" "$out/native.png" 640 400
cargo run --locked -- --render "$out/mask.json" "$out/native-mask.png" 640 400
cargo run --locked --example compare -- \
  "$out/eevee.png" "$out/native.png" "$out/eevee-mask.png" "$out/native-mask.png"
```

## Path tracing against Cycles

Run this independent check in a fresh directory. For each scene, render a 128-sample reference and silhouette in Blender Cycles on the CPU. Use a box filter, seed 42, four indirect bounces and no adaptive sampling or denoising. NoeticEngine counts the first camera hit toward its five surface evaluations. It runs on the GPU. Compare image differences only. Elapsed time across those devices would confound renderer performance with hardware.

```sh
out=$(mktemp -d)
cargo build --release --locked --bin noeticengine --example compare
bin=target/release/noeticengine
"$bin" --demo "$out/studio.noetic"
"$bin" --loggia "$out/loggia.noetic"
"$bin" --light-world "$out/studio.noetic" coast "$out/coast.noetic"
"$bin" --save-world "$out/coast.noetic" "$out/coast.exr"
for scene in studio loggia coast
do
  p="$out/$scene"
  set --
  if [ "$scene" = coast ]; then
    set -- --panorama "$p.exr"
  fi
  blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
    -P reference/eevee.py -- "$p.noetic" "$p-cycles.png" "$p-mask.json" "$p-cycles-mask.png" \
    --path-reference --samples 128 "$@"
  "$bin" --trace-raw "$p-mask.json" "$p-mask.png" 640 400 32 1
  for mode in trace-raw trace
  do
    "$bin" "--$mode" "$p.noetic" "$p-$mode.png" 640 400 32 5
    target/release/examples/compare "$p-cycles.png" "$p-$mode.png" "$p-cycles-mask.png" "$p-mask.png"
  done
done
```

Studio and Loggia use a sun and constant ambient light. Coast replaces the ambient light in Studio with a panorama. The Blender script checks the EXR against every embedded pixel before rendering. Both engines use the same map rotation and strength. The real-time renderer approximates the lighting using [low-order spherical harmonics](https://graphics.stanford.edu/papers/envmap/) and [GGX specular prefiltering](https://learnopengl.com/PBR/IBL/Specular-IBL). The path tracers use the full map. The two integrators differ in their material response and sampling. An error against a finite-sample image measures agreement on these views. Check glossy detail and silhouettes separately before turning on filtering for a shot.

The implementation follows the discussions of [hierarchy construction](https://www.pbr-book.org/4ed/Primitives_and_Intersection_Acceleration/Bounding_Volume_Hierarchies), [ray-aligned triangle tests](https://www.pbr-book.org/4ed/Shapes/Triangle_Meshes) and [light transport](https://www.pbr-book.org/4ed/Light_Transport_I_Surface_Reflection/A_Better_Path_Tracer) in *Physically Based Rendering*. It uses [spherical caps for visible GGX normals](https://arxiv.org/abs/2306.05044) and an approximation for [multiple scattering](https://blog.selfshadow.com/2018/06/04/multi-faceted-part-2/). The optional spatial filter draws on [edge-aware wavelets](https://www.uni-ulm.de/fileadmin/website_uni_ulm/iui.inst.100/institut/Papers/atrousGIfilter.pdf) and [variance-guided filtering](https://research.nvidia.com/labs/rtr/publication/schied2017spatiotemporal/). It uses only the current image and surface guides.

## Panorama sampling

The path tracer samples bright parts of a panorama with an [alias table](https://www.pbr-book.org/4ed/Sampling_Algorithms/The_Alias_Method) and combines those directions with material sampling using [multiple importance sampling](https://www.pbr-book.org/4ed/Light_Transport_I_Surface_Reflection/A_Better_Path_Tracer). It subtracts mean radiance when constructing the [environment distribution](https://www.pbr-book.org/4ed/Light_Sources/Infinite_Area_Lights), keeping the original map for shading. It samples one extra direction at the first eligible bounce and repeats on the second for high-contrast maps. A uniform map needs no extra samples.

Use the same native files with both versions. For each scene, render a 1,024-sample reference with 0.10, then compare raw images with 0.10 at 32 samples and 0.11 at 16, 24 and 32. Include all displayed channels except alpha. Record one warmup and five subsequent render times per setting. Reverse the order of the settings on alternating rounds. Report the median of the last five. Check that repeated renders match before scoring.

```sh
"$bin" --light-world "$out/studio.noetic" studio "$out/softboxes.noetic"
"$bin" --gallery arc "$out/arc.noetic"
for scene in coast softboxes arc
do
  p="$out/$scene"
  "$previous" --trace-raw "$p.noetic" "$p-reference.png" 480 300 1024 5
  "$bin" --trace-raw "$p.noetic" "$p-16.png" 480 300 16 5
  target/release/examples/compare --frame "$p-reference.png" "$p-16.png"
done
```

Set `previous` to the 0.10 executable before running this example. The raw path time includes geometry and GPU setup after device creation, integration, readback and image development. It excludes program startup, device creation, project loading, file encoding and writes. The finite reference shares part of its sample sequence with the comparison images. These results measure agreement on these views and can favor the older sampler.

## Second view

Keep the same shell and output directory. The second view hides the floor, changes the camera and light directions, rotates the box and tilts the ring. Its mask exposes the ring opening and object edges that overlapped the floor in the first view.

```sh
blender -b --factory-startup -t 2 --python-exit-code 1 -P reference/eevee.py -- \
  "$out/studio.json" "$out/alt-eevee.png" "$out/alt-mask.json" "$out/alt-eevee-mask.png" \
  --alternate "$out/alt.json"
cargo run --locked -- --render "$out/alt.json" "$out/alt-native.png" 640 400
cargo run --locked -- --render "$out/alt-mask.json" "$out/alt-native-mask.png" 640 400
cargo run --locked --example compare -- \
  "$out/alt-eevee.png" "$out/alt-native.png" "$out/alt-eevee-mask.png" "$out/alt-native-mask.png"
```

## Loggia still life

The third view uses a separate scene with 41 editable objects, including a fluted vase, an arcade, a tea service and gilt books. Use the same settings and limits as for the studio.

```sh
cargo run --locked -- --loggia "$out/loggia.noetic"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 -P reference/eevee.py -- \
  "$out/loggia.noetic" "$out/table.png" "$out/table-mask.json" "$out/table-mask.png"
cargo run --locked -- --render "$out/loggia.noetic" "$out/table-native.png" 640 400
cargo run --locked -- --render "$out/table-mask.json" "$out/table-native-mask.png" 640 400
cargo run --locked --example compare -- \
  "$out/table.png" "$out/table-native.png" "$out/table-mask.png" "$out/table-native-mask.png"
```

## Lotus with local lights

The fourth view uses 17 skinned petals at the saved frame and three unshadowed point lights. The reference script removes the ground so the silhouette includes the base. It enables shadow casting on the bulb and disables bloom, vignette, highlight compression and composite layers in both renderers. The output JSON records this lighting fixture.

```sh
cargo run --locked -- --lotus "$out/lotus.noetic"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 -P reference/eevee.py -- \
  "$out/lotus.noetic" "$out/lotus-eevee.png" "$out/lotus-mask.json" "$out/lotus-eevee-mask.png" \
  --lotus "$out/lotus.json"
cargo run --locked -- --render "$out/lotus.json" "$out/lotus-native.png" 640 400
cargo run --locked -- --render "$out/lotus-mask.json" "$out/lotus-native-mask.png" 640 400
cargo run --locked --example compare -- \
  "$out/lotus-eevee.png" "$out/lotus-native.png" "$out/lotus-eevee-mask.png" "$out/lotus-native-mask.png"
```

For the shadowed variant, repeat the lotus test in a fresh folder and add `--local-shadows` after the lamp JSON path on the Blender command line. The script enables all three point sources' shadows in both renderers and writes a version 3 fixture. The bulb is a shadow caster. NoeticEngine uses six depth views per point source and reuses them for repeated renders of the same pose.

## Reading the results

The reference uses EEVEE at 32 samples, Blender's Standard view transform, sRGB output, a 4° sun and a constant environment. The script imports the saved triangles and transforms, converts the Y-up scene to Z-up, sets the vertical field of view and maps the material values to Principled BSDF inputs. Grid, bloom and fog must be off.

The comparator exits with a nonzero status for invalid inputs or a missed threshold. It classifies mask values of 128 or higher as foreground. It measures color over the union of the two silhouettes so that missing regions contribute to the error. Background pixels lie outside both masks.

| Measure | Review threshold | Purpose |
| --- | ---: | --- |
| Foreground intersection divided by union | ≥ 0.99 | Allow small edge differences between sampling methods |
| Mean absolute RGB channel error | ≤ 12/255 | Limit broad shifts in displayed color to about 5% of the code range |
| Mean absolute luminance error | ≤ 0.04 | Check brightness in linear light with Rec. 709 weights |
| 95th percentile of the largest channel error per pixel | ≤ 40/255 | Expose local differences hidden by a low mean |
| Background mean absolute RGB channel error | ≤ 2/255 | Check the constant backdrop with room for quantization and edge filtering |

These engineering limits cover four 640 × 400 views of three opaque scenes. Inspect highlights, contact shadows and small objects separately. A small region can differ substantially while the aggregate measurements pass. The checks say nothing about animation stability, complex materials, production speed or feature coverage. Use `cargo test --locked --example compare` to exercise the numerical checks with known values, shifted silhouettes, changed lighting and invalid inputs.

## Verify studio reflections

Use a working GPU with the offscreen renderer. From `native/` run

```sh
cargo test --locked --bin noeticengine -- gpu::dfg:: gpu::furnace:: --include-ignored --test-threads=1
```

The first group checks a numerical integral of GGX reflection against direct hemisphere integration and analytic limits. The second renders a flat tile in a uniform world with no direct lights. It compares linear half-float values at five roughnesses, four viewing angles and three metal fractions with the independent numerical calculation. A white tile should return the incident radiance. A separate test exchanges the sun and eye directions, removes the incident cosine and checks the reflected response in both directions.

The studio shader estimates repeated scattering separately for the metal and dielectric components. On metals, a pair of directional weights redistributes energy lost in the first reflection along the GGX lobe. The path tracer retains its broader multiple-scattering lobe. The diffuse term in the studio shader uses a symmetric transmission estimate with a grazing-angle cap. These approximations do not integrate the full light transport of a rough surface. The uniform-world test also excludes environment prefiltering and display conversion.

Starting in 0.36, the studio renderer caches the metal return weight and dielectric transmission for incoming local light in a 256 × 256 texture with two half-float channels. The GPU builds it on the first frame with local lights. A nonlinear grid gives additional samples to polished materials and grazing angles. The sun and camera directions still use the original functions. The GPU test `local_response_matches_direct_evaluation_between_texels` compares interpolated coefficients with those functions at 1025 × 257 points. This isolates interpolation and storage error from the approximation in the functions themselves.

In 0.39 the studio renderer returns part of the missing energy on rough dielectric surfaces to the reflection lobe. The empirical fraction is `0.032 r⁴ / (1 + r⁴)`, where `r` is roughness. The renderer subtracts that contribution from the transmission on each side. The diffuse response uses the product of the two transmission terms divided by their cosine-weighted mean, capped by the geometric mean. The GPU tests use independent numerical integration for single scattering. They check the model’s uniform illumination and reciprocity, without claiming that the empirical fraction is a measured material property.

### Directional fit

For the white conductor, let `K(v,l)` be single-scatter GGX times the incident cosine and `L(v)` the missing energy. The fitted weight solves `w(v) integral K(v,l) w(l) dl = L(v)` over the upper hemisphere. The direct return term uses the product of the weights for the two directions. This keeps the response symmetric when exchanging the camera and light.

The numerical grid used 25 roughnesses `0.06 + 0.94 j/24` and 129 cosines `sin²(π i/256)`, including both endpoints. Integrate the azimuth analytically as in [the GPU check](../src/gpu/furnace.rs). Use four-point Gauss–Legendre integration between consecutive cosines and linear interpolation of the weights, subdividing near the mirror peak at low roughness. Normalize each row to the [independent single-scatter integral](../src/gpu/dfg.rs). Start with `sqrt(L / (1 − L))` and apply 38 simultaneous updates `w ← sqrt(w L / (K w))`. The grazing endpoint stays zero.

The [studio shader](../src/studio.wgsl) evaluates a rational approximation to those weights. With `a = roughness²` and `t = cosine / (cosine + a)`, fit `t (1 − t) P / Q` in the coordinates `2t − 1` and `2a − 1`. Both polynomials are cubic in the first coordinate and quadratic in the second, with constant denominator coefficient 1. The fit used ten reweighted least-squares steps. No rendered images enter this calculation.

The direct-light GPU test integrates a fully rough white metal at three viewing angles. Four more cases use the analytic azimuth integral and measured values from 48 illumination angles per case. The narrow sun approximates a point source. A separate rotating-mirror test compares the motion blur of the same circular light along two axes. A distribution with equal mean time but unequal variance can make one reflection appear wider than the other.

## Compare export time and fidelity

Build the optimized executable. Repeat each EEVEE command above with distinct output names and `--samples 128` to generate a separate high-sample reference. Repeat again with `--benchmark 20` and `--samples 1`, `--samples 4` or `--samples 32`. The timed portion calls Blender's render operator with PNG output. Use the 128-sample color and mask as the first and third inputs to the comparator. Use each candidate's own image and mask as the second and fourth inputs.

```sh
cargo build --release --locked -j 2
target/release/noeticengine --benchmark-png "$out/studio.json" 20 640 400
target/release/noeticengine --benchmark-png "$out/loggia.noetic" 20 640 400
target/release/noeticengine --benchmark-png "$out/lotus.json" 20 640 400
```

For eight-sample export set `export_samples` to 8 and `version` to 2 on copies of both native input files, leaving shutter at zero. Measure and render the new copies. Each renderer writes an opaque RGBA8 PNG to local temporary storage. Both runs report the first export separately and time twenty repeats after five warmups. Keep other GPU workloads idle. Timings include each program's own render, readback, encoding and file-writing implementation. They exclude process launch and scene setup. Blender and NoeticEngine use different sampling and compression algorithms. A comparison to EEVEE's own high-sample image measures agreement with EEVEE and naturally favors its shading model.

The renderer design draws on Blender's public [shadow cache](https://github.com/blender/blender/blob/main/source/blender/draw/engines/eevee/eevee_shadow.cc), [light management](https://github.com/blender/blender/blob/main/source/blender/draw/engines/eevee/eevee_light.cc) and [sampling](https://github.com/blender/blender/blob/main/source/blender/draw/engines/eevee/eevee_sampling.cc) work. The native Rust and WGSL implementation caches directional and local light depth maps, samples nearby emitters over a disk and uses a centered Hammersley sequence for offline exposures. Its screen-space reflection pass uses perspective-correct ray tracing based on [McGuire and Mara](https://jcgt.org/published/0003/04/04/). Keep this option off when comparing the standard fixtures.

## Check a static GLB in Blender

Use the same studio JSON to export the scene and verify it through Blender's glTF importer. For the second view, replace `studio` with `alt` in all four paths to test rotations and exclusion of the hidden stage.

```sh
cargo run --locked -- --convert "$out/studio.json" "$out/studio.glb"
blender -b --factory-startup --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_glb.py -- "$out/studio.json" "$out/studio.glb"
```

The check requires an embedded GLB with one material per visible mesh, distinct object names and distinct vertex positions within each mesh. It matches vertices after the Y-up to Z-up conversion, compares world bounds and checks triangle connectivity and winding. It also compares linear base color, metallic, roughness and effective emission. Absolute tolerances of `1e-5` scene units and `1e-6` for material values allow for floating-point rounding in these fixtures. To test rejection, pair `studio.glb` with the white-emissive `mask.json`. Blender should report a material mismatch and exit with status 1.

## Check the walking study

Create the walking study and export its animation. The verifier imports the GLB into Blender at the source frame rate. It compares object and camera transforms at sampled poses and checks the animation channels and key counts.

```sh
cargo run --locked -- --walk "$out/walk.noetic"
cargo run --locked -- --convert "$out/walk.noetic" "$out/walk.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/walk.noetic" "$out/walk.glb"
```

## Check all 120 collision poses

The physics study stores the baked transforms as keys. Repeat the calculation from frame 1, check the saved motion, then send it through Blender's GLB importer. The verifier compares object and camera transforms at every frame. This checks animation transfer. Blender does not rerun the physics here. GLB stores the perspective camera's initial field of view and omits animated zoom.

```sh
bin=target/release/noeticengine
"$bin" --physics "$out/Collision.noetic"
"$bin" --bake-physics "$out/Collision.noetic" "$out/Repeat.noetic"
cmp "$out/Collision.noetic" "$out/Repeat.noetic"
"$bin" --check-motion "$out/Repeat.noetic"
"$bin" --convert "$out/Repeat.noetic" "$out/Collision.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/Repeat.noetic" "$out/Collision.glb"
```

## Verify the pendulum study

The checker imports 28 objects and evaluates all 150 frames. It checks the nine animated bodies against their original world anchors and X axes. It distinguishes repeated static fittings by their mount positions. These checks verify animation transfer and fixed bearings. The mass distribution is a box approximation of the full arm.

```sh
"$bin" --pendulum "$out/Pendulum.noetic"
"$bin" --convert "$out/Pendulum.noetic" "$out/Pendulum.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/Pendulum.noetic" "$out/Pendulum.glb"
```

## Check the Flux rail and shuttle

This loop uses one centerline for a closed sweep and a moving object. The native test checks the bore clearance and projected framing at all 120 frame centers. The Blender check compares the rail's vertices, triangle winding and connectivity, then verifies the imported transforms at every frame. Neither test certifies continuous collision avoidance between frames.

```sh
out=$(mktemp -d)
bin=target/release/noeticengine
"$bin" --gallery flux "$out/Flux.noetic"
"$bin" --convert "$out/Flux.noetic" "$out/Flux.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/Flux.noetic" "$out/Flux.glb"
```

## Check a banked orbit in Transit

The probe follows a closed 3D path. The native project stores the duplicate closing key at frame 121. GLB carries only the 120 playback frames. Check that the native endpoints agree, then compare all 120 transforms in Blender. This measures export accuracy at the frame centers. It does not measure subframe motion blur or how closely the path follows a physical orbit.

```sh
out=$(mktemp -d)
bin=target/release/noeticengine
"$bin" --gallery transit "$out/Transit.noetic"
"$bin" --convert "$out/Transit.noetic" "$out/Transit.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/Transit.noetic" "$out/Transit.glb"
```

## Check cubic timing in Relay

The original Relay loop has 39 animated meshes, including 36 vanes with separate return timing. The native evaluator uses a bracketed Newton iteration to invert the horizontal coordinate of each [cubic Bézier easing curve](https://www.w3.org/TR/css-easing-2/). Blender's verification script independently evaluates the original keys with 48 bisection steps. It compares the resulting transforms with the imported GLB on all 120 frames. This checks integer poses and key counts. It does not test the renderer’s shutter sampling.

```sh
out=$(mktemp -d)
bin=target/release/noeticengine
"$bin" --gallery relay "$out/Relay.noetic"
"$bin" --convert "$out/Relay.noetic" "$out/Relay.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_motion.py -- "$out/Relay.noetic" "$out/Relay.glb"
```

## Check cached cloth animation

Drape uses an untransformed sheet, a fixed sphere and a moving camera. Compare every evaluated Blender vertex with the original stored positions. The verifier matches vertices once in the rest pose, keeps those identities for all 96 frames and rejects any difference above 0.00005 scene units. This checks animation transfer. It does not compare cloth solvers.

```sh
out=$(mktemp -d)
bin=target/release/noeticengine
"$bin" --drape "$out/Drape.noetic"
"$bin" --check-motion "$out/Drape.noetic"
"$bin" --convert "$out/Drape.noetic" "$out/Drape.glb"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_cloth.py -- "$out/Drape.noetic" "$out/Drape.glb"
```

## Check a Boolean solid against Blender

The Aperture radio uses a single Boolean modifier to cut 16 slots in a thin plate. The comparison sends the base mesh and the unmodified cutter snapshot to Blender’s Exact solver. It checks the resulting meshes in the same local coordinate system. They can have different triangulations.

```sh
out=$(mktemp -d)
cargo run --locked --release -- --gallery aperture "$out/Radio.noetic"
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_boolean.py -- "$out/Radio.noetic"
```

Both surfaces must be closed with consistent winding, a matching Euler characteristic and positive volume. Relative area and volume errors must each stay within 0.00001. The script uses Blender’s bundled NumPy to calculate distances in double precision. Vertices, edge midpoints and triangle centers from each surface must lie within 0.00001 times the reference bounding-box diagonal of the other surface. It checks known face, edge and vertex distances before comparing the meshes. These samples can miss a localized defect between probes.

## Verify a lossless movie

Generate the same scene both ways. FFmpeg is an independent decoder for this check. [Blender’s sequencer](https://docs.blender.org/api/current/bpy.types.StripsTopLevel.html) checks the imported dimensions, frame count, rate and alpha interpretation. The separate frame comparison covers actual pixel values. Use an empty output directory.

```sh
bin=target/release/noeticengine
out=$(mktemp -d)
"$bin" --gallery koi "$out/koi.noetic"
"$bin" --mov "$out/koi.noetic" "$out/koi.mov" 1280 800
"$bin" --apng "$out/koi.noetic" "$out/koi.png" 1280 800
"$bin" --check-mov "$out/koi.mov" 120 30 --alpha --loop
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_movie.py -- "$out/koi.mov" 1280 800 120 30
for ext in mov png
do
  ffmpeg -v error -n -threads 2 -i "$out/koi.$ext" -map 0:v -fps_mode passthrough \
    -pix_fmt rgba -threads 1 -f hash -hash sha256 "$out/$ext.txt"
done
cmp "$out/mov.txt" "$out/png.txt"
```

## Check skinned animation

Use the native scene and the GLB interchange format to evaluate the same vertices independently. The imported animation runs at 24 fps. The script converts native world positions to Blender axes and checks a one-to-one match with evaluated vertices within 0.00005 scene units. The GLB follows the [Khronos skinning model](https://github.khronos.org/glTF-Tutorials/gltfTutorial/gltfTutorial_020_Skins.html).

```sh
bin=target/release/noeticengine
"$bin" --convert "$out/lotus.noetic" "$out/lotus.glb"
"$bin" --import "$out/lotus.glb" "$out/roundtrip.noetic" 24
"$bin" --convert "$out/roundtrip.noetic" "$out/reexport.glb"
for frame in 1 26 50 73 104 144
do
  "$bin" --convert "$out/lotus.noetic" "$out/pose-$frame.obj" "$frame"
done
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_skin.py -- "$out/reexport.glb" 1 "$out/pose-1.obj" 26 "$out/pose-26.obj" \
  50 "$out/pose-50.obj" 73 "$out/pose-73.obj" 104 "$out/pose-104.obj" 144 "$out/pose-144.obj"
```

Use `--manta` before the GLB path to check a single sixteen-joint skin with two wing chains and a tail. This test checks the branch count and evaluated positions for each supplied frame. The native projects retain the complete rest shape of the terminal bones.

```sh
"$bin" --gallery manta "$out/Manta.noetic"
"$bin" --convert "$out/Manta.noetic" "$out/Manta.glb"
for frame in 1 23 91 120
do
  "$bin" --convert "$out/Manta.noetic" "$out/manta-$frame.obj" "$frame"
done
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_skin.py -- --manta "$out/Manta.glb" 1 "$out/manta-1.obj" \
  23 "$out/manta-23.obj" 91 "$out/manta-91.obj" 120 "$out/manta-120.obj"
```

Use `--koi` before the GLB path for **Silk Current**. This checks one four-joint mesh at 30 fps. Generate its native scene with `--gallery koi` and sample within frames 1–120.

The **Midnight Drift** variant checks eight animated chains at 30 fps. Use `--drift` before the GLB path to select this fixture. The comparison covers world-space vertex positions. Transparency and surface appearance are separate checks.

```sh
"$bin" --gallery drift "$out/Drift.noetic"
"$bin" --convert "$out/Drift.noetic" "$out/Drift.glb"
for frame in 1 42 95 150
do
  "$bin" --convert "$out/Drift.noetic" "$out/drift-$frame.obj" "$frame"
done
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_skin.py -- --drift "$out/Drift.glb" 1 "$out/drift-1.obj" \
  42 "$out/drift-42.obj" 95 "$out/drift-95.obj" 150 "$out/drift-150.obj"
```

## Check lettering and camera motion

Create the three native fixtures and import their meshes in Blender 5.3.1. The script checks the Sign geometry counts, Orbit letter turns, Cascade camera and both animations at every exported frame. It evaluates the original Bézier timing through bisection before comparing matrices in Blender coordinates.

```sh
out=$(mktemp -d)
bin=target/release/noeticengine
"$bin" --text "Kıyı" "$out/Sign.noetic"
"$bin" --cascade "Kıyı" "$out/Cascade.noetic"
"$bin" --gallery orbit "$out/Orbit.noetic"
for name in Sign Cascade Orbit
do
  "$bin" --convert "$out/$name.noetic" "$out/$name.glb"
done
blender -b --factory-startup --offline-mode --disable-autoexec -t 2 --python-exit-code 1 \
  -P reference/verify_titles.py -- "$out"
```
