# NoeticEngine progress, 1 January 2027

**Use 0.39.1 on main for current projects.** The native desktop app can take a small scene from modeling through animation and silent movie export. Its strongest verified workflows are short motion studies, product lighting and constrained rig animation. Blender EEVEE still has a substantial advantage in matching the high-sample reference, especially during motion.

Development is paused. The [experimental 0.40 compositor](https://github.com/tunabirgun/NoeticEngine/tree/development/compositor-0.40) is separate from main. It adds a node canvas, graph evaluation, GPU compositing and JSON look import and export. The draft passed 678 local Rust tests including ignored cases. Its interactive workflow, compatibility and platform packages still need review. Keep original projects when experimenting with it.

## What works in 0.39.1

| Area | Available workflow | Practical boundary |
| --- | --- | --- |
| Workspace | Orbit, pan, zoom, transform, organize nested collections and isolate a selection with Local View. | Isolation leaves camera output and saved visibility unchanged. |
| Modeling and sculpting | Edit meshes, combine solids, sweep profiles, sculpt surfaces and build arrays. | Arrays create independent geometry. Large copies can reach the 192 MiB project limit. |
| Lighting and rendering | Use the GPU studio renderer for previews and final frames, or path trace a shot. Adjust materials, environment lighting, shadows, fog and ambient occlusion. | Prefiltered reflections and soft shadows are approximations. Small bright sources can converge slowly in the path tracer. |
| Animation | Keyframe objects and cameras, follow guides, retime collections and inspect joint motion. | A rig has 1–64 connected bones and up to four influences per vertex. |
| Simulation | Bake rigid bodies, world joints and cloth. | The rigid solver allows 128 colliders and 200,000 dynamic keys. Thin obstacles and high speeds remain difficult. |
| Editing and effects | Composite layers, assemble scenes and native movies, add overlays and export PNG, APNG or lossless MOV. | A sequence embeds its sources and allows 32 shots, 100,000 frames and 192 MiB. It has no audio track. |
| Exchange | Keep editable scenes in `.noetic` and sequences in `.noeticcut`. Use GLB for compatible animated geometry and OBJ for static geometry. | The editor reads scene versions 1–19. GLB omits some native lighting, fog and rig controls. Direct `.blend` import is unavailable. |

The Rust editor runs independently of Blender and the older JavaScript tools. Its movie reader accepts the native PNG-in-QuickTime layout. MP4 viewing copies in earlier reviews came from FFmpeg. Keep a single renderer build throughout a shot to avoid visible changes between frames.

## What changed recently

- **0.37** added nested collections and adjustable ambient occlusion.
- **0.38** added Local View and a fixed four-sample coverage resolve for film and refined previews. Interactive drafts retain the hardware resolve.
- **0.39** expanded rig editing, bone picking and motion guides. It changed rough-surface energy distribution and the shadow filter on slopes.
- **0.39.1** corrected GLB import accounting for joints that inherit object motion. A 64-joint, 16,000-frame clip now imports without redundant pose keys. Maximum position error stayed below 0.00000055 scene units. On a 14,000-frame clip, median import and save time fell from 22.69 to 14.46 ms over seven alternating runs after warmup. A concurrent build may have affected timing.

## Rendering evidence

### Independent material check

Coatings uses 21 spheres, seven roughness values, three metallic settings, one camera and directional lighting. It was created after the shader changes. At 640 × 400, silhouette intersection over union was 0.99991. The foreground includes the floor. The reference was Blender 5.3.1 EEVEE at 128 samples.

| Eight-sample renderer | Mean absolute RGB error out of 255 | 95th percentile of maximum channel error | Warm PNG export |
| --- | ---: | ---: | ---: |
| NoeticEngine 0.38 | 1.152 | 5 | Unmeasured here |
| NoeticEngine 0.39.1 | 1.241 | 5 | 11.004 ms |
| EEVEE | 0.108 | 1 | 64.802 ms |

On one Apple M5 Pro, each program ran three rounds with alternating order, five warmups and 20 timed exports per round. Times are medians of round medians. Blender used two render threads. The measurement includes writing PNGs and excludes startup and scene construction.

**NoeticEngine exported this fixed view 5.89 times as fast.** The sampling work differs, and EEVEE more closely reproduced its own reference. Rough metal highlights and floor shadows regressed against 0.38. This result cannot establish viewport performance, equal-quality speed or general superiority.

### Animated engineering scenes

These scenes informed shader selection. Both engines used eight samples with the shutter closed. The reference used 128 EEVEE samples. RGB error averages absolute channel differences. Motion error compares signed changes between successive frames, including the loop seam, where a reference channel changed by at least eight levels. Lower values indicate closer agreement.

| Scene | 0.38 RGB | 0.39 RGB | EEVEE RGB | 0.38 motion | 0.39 motion | EEVEE motion |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Halo | 0.50509 | 0.47488 | 0.10232 | 1.83586 | 1.82459 | 1.23478 |
| Spin | 0.12187 | 0.12032 | 0.02161 | 1.31203 | 1.31887 | 0.63767 |
| Brass | 0.78812 | 0.60925 | 0.02399 | 1.73303 | 1.73370 | 0.19642 |
| Caliper | 1.54682 | 1.07724 | 0.09581 | 3.94628 | 3.78973 | 0.61579 |

All four RGB means improved. Motion error improved on Halo and Caliper and rose slightly on Spin and Brass. Of seven additional stills, five improved while Loggia and Raking regressed. Preserve those counterexamples when evaluating future shading changes.

## Motion, rigging and visual review

**Manta** exercises a 16-bone rig with two wings and a tail, 12 animated fish and an independent camera. Blender 5.3.1 evaluated 356,208 vertex samples across 12 frames per export. Maximum world-space error against native OBJ geometry was 0.000001222 scene units on first GLB export and 0.000001471 after reimport and export. This checks deformation only.

The 0.39 movie and viewing copy each decoded to 120 frames at 1280 × 800 and 30 fps. Neither had adjacent duplicates or a repeated endpoint. Track checks included the seam. On macOS, selecting bone 16, adding a child and undoing restored the rig and its tail guide.

| Review case | Observation to retain |
| --- | --- |
| Foundry | The 120-frame loop passed. Inspect frames 67–71 for red edge specks near the moving blade reflection. Frame 69 triggered the warning. |
| Zenith | In 0.38, one blue value at pixel (994, 248) varied between 146 and 147 across exports. Repeatability needs a pixel tolerance alongside exact comparisons. |
| Gear, train and ball studies | Frames 100, 82 and 35 respectively showed large local changes with continuous movement in adjacent frames. |
| Air Mail and Tidal Engine | Propeller rotation remained continuous around frame 34. Both connecting-rod endpoints were checked throughout Tidal Engine. |
| Shore Patrol and High Passage | Leg motion at frame 82 and a tree crossing at frame 81 were continuous. Separate checks covered planted feet and the suspension pivot. |

Creative reviews used separate scenes from the shader comparisons. Falling within motion thresholds cannot rule out every visual defect or establish anything about training-data overlap. The findings and editable inputs are the durable record. Old render files are unnecessary for the checks below.

## Verification and reproduction

The 0.39.1 local suite passed 662 Rust tests including GPU checks, and Clippy passed with warnings treated as errors. Apple Silicon received interactive checks with an ad hoc signed build. Linux x86-64 command-line checks ran under Debian 12 emulation. Windows and Linux x86-64 packages still need interactive tests on physical GPUs. Successful builds alone do not establish desktop usability.

With the release executable on the command path, run these commands in a fresh directory. The gallery creates the editable project locally.

```sh
noeticengine --gallery manta Manta.noetic
noeticengine --check-motion Manta.noetic --loop
noeticengine --render Manta.noetic Manta.png 1600 1000
noeticengine --mov Manta.noetic Manta.mov 1280 800
noeticengine --check-mov Manta.mov 120 30 --loop
```

See the [desktop manual](https://github.com/tunabirgun/NoeticEngine/blob/main/native/README.md) and [renderer comparison guide](https://github.com/tunabirgun/NoeticEngine/blob/main/native/reference/README.md) for build instructions, supported formats and reference procedures.

## Priorities for a future release

1. Measure time to matched image and motion error on fresh scenes. Retest Coatings, Foundry, Spin and Brass for highlights, edge stability and moving shadows.
2. Check project recovery, long edits, undo, memory pressure and large exports on physical Windows, Linux and macOS machines.
3. Verify the draft compositor through interactive editing, save and reopen, invalid graphs, alpha handling and parity between viewport and final output.
4. Expand topology and UV editing, rig constraints, skin weights, simulation contacts and animated interchange. Test round trips with independent applications.
5. Evaluate audio, broader video support and linked sequence sources before positioning the editor for longer productions.
