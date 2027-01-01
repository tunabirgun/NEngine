# NoeticEngine

NoeticEngine is a standalone 3D editor and renderer written in Rust. Model a part, sculpt its surface, keyframe a camera and assemble the rendered shots in one desktop workspace. The editor runs locally with a GPU. Blender, Node.js and a browser are optional tools for the other projects in this repository.

[Desktop manual](native/README.md) · [Progress and known limits](docs/progress.md) · [Renderer comparisons](native/reference/README.md) · [Blender extension](blender/README.md) · [JavaScript guide](docs/javascript.md) · [Changelog](CHANGELOG.md)

## Start the desktop app

Use Rust 1.95 or newer, Cargo and a compatible graphics driver. From the repository root, run

```sh
cd native
cargo run --release --locked
```

The first build downloads and compiles the locked dependencies. The app opens a studio scene. Drag with the middle mouse button to orbit. Hold Shift while dragging to pan. Scroll to zoom.

| Try this | Where to start |
| --- | --- |
| Pose a rig | Open **Gallery → Manta** and switch to **Rig**. Click a numbered bone in the viewport. In **Pose**, adjust its rotation, then play the shot. |
| Inspect a part | Select one or more meshes. Press `/` over the viewport to isolate them. Press **0** to check the whole shot through the camera. Press `/` again to return. |
| Organize an assembly | Open **Gallery → Foundry** and select **Impeller**. Click **Collections**, type **Turbine/Rotor** in **Destination** and click **Assign selected**. |
| Stagger a group of moving parts | Open **Gallery → Relay**. Search for **Vane** and click **Select visible matches**. Choose **Retime**, set **Stagger** to 1 frame and click **Apply retime**. |
| Preview motion blur | Open **Gallery → Foundry**, set **Render → Samples** to **8** and **Shutter** to **180°**. Press **0** over the viewport. Pause playback and watch the sample counter beside **Refine**. |
| Model a rail and animate a shuttle | Open **Gallery → Flux**. Select **Rail** and choose **Object → Edit sweep…**. Choose **Shuttle** under **Motion** to update its route along with the rail. |
| Shape a shadow | Open **Gallery → Meridian**. In **World → Sun**, increase **Diameter** and compare the shadow across the dial. |
| Compare metal finishes | Open **Gallery → Foundry**, select **Impeller** and choose **Surface → Material preview**. Click **Pin original**, try **Copper** and drag **Wipe**. |
| Cut openings in a solid | Open **Gallery → Aperture**. Select the speaker grille and inspect its Boolean modifier. |
| Sculpt a clay figure | Open **Gallery → Burrow**. In **Sculpt**, use **Grab** to bend one ear. **Stroke → Connected only** keeps the head in place. |
| Compare polished and satin metal | Open **Gallery → Inlay**. Select **Compass rose** and adjust **Roughness** in **Surface**. The dial shares one color image across both finishes. |
| Take a model apart | Open **Gallery → Keepsake**. Select **Rings**, press **P** over the viewport and choose **By loose parts**. Press **Ctrl J** or **Cmd J** to rejoin them. |
| Work with several objects | Shift-click to add a selection. Use **G**, **R** or **S**, followed by an axis and an optional number. |
| Fly along a curve | Open **Gallery → Transit**. Select **Surveyor** and choose **Add → Follow path…**. Drag a point and orbit the preview. |
| Animate a mechanism | Open **Ripple**, press **Space**, then select a fin and open **Graph** to inspect the motion. |
| Render a transparent subject | Open **Silk Current**, press **0** for camera framing and **F12** for a PNG. |
| Work with light | Open **Chromatic Tide** and choose **Render → Path trace** to see refraction through glass. |
| Assemble a movie | Open **Sequencer** to trim, retime and dissolve between scenes or lossless movies. |
| Animate a foreground layer | In **Sequencer → Overlays**, add a scene, enable **Animate to end** and adjust the end position. Try [Night Express](native/README.md#animate-overlays) for a complete example. |

## Render from the command line

The desktop executable also renders without a window. Run these commands in `native/` after building. Choose unused filenames. GPU rendering requires a graphics adapter even without a window.

```sh
cargo run --release --locked -- --gallery aperture Radio.noetic
cargo run --release --locked -- --render Radio.noetic Radio.png 1600 1000
cargo run --release --locked -- --gallery koi Koi.noetic
cargo run --release --locked -- --mov Koi.noetic Koi.mov 1280 800
cargo run --release --locked -- --check-mov Koi.mov 120 30 --alpha --loop
```

The packaged Mac app accepts projects and shot sequences from Finder. On all platforms, use **File → Open** or drag a document into the editor.

The gallery builds its scenes from source. Native projects use `.noetic`, and self-contained edits use `.noeticcut`. Export geometry as GLB or OBJ, stills as PNG or linear OpenEXR, and animations as image sequences, APNG or lossless QuickTime movies.

## What is included

| Directory | Purpose |
| --- | --- |
| [native](native/) | Rust desktop application, GPU renderer, path tracer, modifier stack, sculpting, UV painting, animation, cloth and rigid bodies |
| [native/reference](native/reference/) | Reproducible Blender comparisons for image quality, geometry, animation and interchange |
| [blender](blender/) | Independently installable extension for Blender 5.3 or later, with character, clothing and scene tools |
| [src](src/) and [bin](bin/) | JavaScript motion library and command-line tools for Three.js |
| [showcase](showcase/) | JavaScript scenes and examples |
| [tests](tests/) and [scripts](scripts/) | JavaScript tests and project checks |

The Blender extension ID, JavaScript package and command remain `nengine` so existing imports, scripts and saved projects continue to work.

## Development status

The standalone desktop application is in development. It targets macOS, Windows and Linux. [Build and test instructions](native/README.md#build-and-test) cover the native test suites and local packages. The [desktop workflow](.github/workflows/native.yml) checks the three operating systems. [Existing downloads](https://github.com/tunabirgun/NoeticEngine/releases) may be for the Blender extension or JavaScript library. Check the asset description before installing.

The editor supports 1–64 connected bones per rig and four influences per vertex. Movie import currently accepts the lossless PNG-in-MOV files generated by NoeticEngine. There is no audio track, support for disconnected armatures or direct `.blend` reader. The [comparison guide](native/reference/README.md) explains what the EEVEE and Cycles tests measure and where the results apply.

## Contributing and licensing

See [Contributing](CONTRIBUTING.md) for checks and conventions. The native app and JavaScript library use the [MIT License](LICENSE). The Blender extension has [separate licensing terms](blender/README.md#licence). Native packages include third-party notices and the source location of the unmodified MPL-2.0 Boolean library.
