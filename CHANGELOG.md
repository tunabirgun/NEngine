# NEngine changelog

## 0.5.1 · 29 December 2026

### Fixed

- Fit cuffs and hems across the take to reduce clipping when wrists turn or knees rise. Keep sleeves aligned through overhead reaches and elbow bends.
- Check the space around packs and straps between keyframes, including clearance from hair and headwear.
- Allow fractional frame numbers in outfit checks to catch intersections between whole frames.

### Changed

- Single dressed CMU clips now move free wrists clear of hips and thighs by default. Turn off **Clear hips and thighs** or pass `free_wrists=False` to `add_motion` to preserve a hand placement, such as a grip on a prop. Paired clips keep their recorded interaction.

### Compatibility

- Rebake existing characters to apply the new fitting and motion corrections. Inspect unusually deep bends or fast turns with the fit checker. Sampled checks can miss brief intersections.
- The JavaScript runtime is unchanged.

## 0.5.0 · 29 December 2026

### Added

- Browse built-in activities and local CMU, HOLD and DIMOS motion in Blender. Queue excerpts, blend them on one character or add both performers from a paired recording.
- Retarget motion to a dressed GNM Body rig. Fit clothing, boots, eyewear, hair and packs to different proportions. Inspect the outfit at the current frame or enable cloth simulation for the top.
- Export body and articulated hand motion from JavaScript. Use mass-dependent timing for lifting and carrying, or follow a route and climb a generated staircase.
- Direct a fixed street shot with timed gestures, snow, footprints, camera-relative sound and staging checks. Check changes inside selected regions of a film and prepare local transfer copies.
- Retain the recorded leg and foot orientation when toes point down. Turn off level-floor correction for sloping ground or steps. Blend movement speeds and align headings when joining recordings.
- Check pack and strap placement against moving arms. Discard unfinished actors if a fitting fails during a paired import. Inspect hidden intersections between the top and the skin.

### Changed

- Blender and JavaScript now share one version number. The Blender ZIP targets Blender 5.3 or later. The JavaScript tarball requires Node.js 22 or later and Three.js 0.179.0 or later.
- CMU and HOLD excerpts use a bounded reader, except for the synchronized handshake. Repeated body fits reuse the model’s relevant shape controls.
- `createSnowfall` now requires a positive integer capacity, a finite numeric seed and a finite, nonnegative margin.

### Fixed

- Keep named cuffs associated with their own forearms during body checks.
- Run the JavaScript CLI when invoked through npm’s executable link.

### Compatibility

The release packages contain engine code and bundled resources. The GNM model, motion recordings, DIMOS checkpoints and scene datasets remain separate. Supply local files to use these optional features. The DIMOS adapter reads exported numeric routes and joints. Generated grips and clothing use NEngine tools and Blender physics. Inspect contact after changes to motion, terrain or proportions.

Sleeves can still intersect the fabric at the sides of the torso. The outfit checker reports self-intersections separately from skin contact at whole frames. Pack clearance is sampled during fitting. Recheck it after editing an action.
