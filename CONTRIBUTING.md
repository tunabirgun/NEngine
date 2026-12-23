# Contributing to NEngine

Thank you for your interest in contributing to **NEngine**. Every change to the engine is held to strict determinism, zero-allocation runtime performance, and open-source hygiene standards.

## Core Engineering Invariants

1. **Frame-Pure Determinism**
   - `evaluate(frame)` must be a pure function of `frame` (and world-local `tLocal`).
   - Evaluating any timeline in Forward, Reverse, and Seeded-Shuffled order must produce bit-identical transforms, uniforms, and geometry digests (`64-bit FNV-1a` parity).
   - Never depend on wall-clock timers (`Date.now()`, `performance.now()`), unseeded `Math.random()`, or hidden cross-frame mutable accumulators inside scene evaluation or kinematics solvers.

2. **Zero-Local-Stuff Open-Source Hygiene**
   - Run `npm run test:hygiene` before every commit.
   - Never commit absolute local filesystem paths, personal identifiers, credentials, API keys, private brand/project slugs, parent-directory relative escapes, or media binaries (`.mp4`, `.wav`, `.m4a`, etc.).
   - Keep `NEngine` strictly general-purpose and themeable: aesthetics flow through `src/themes/`, and external narration and publishing pipelines live outside the engine. Sound and voice catalogs, planning, and audits live in `src/audio/`; audio files, voice IDs, and API keys stay outside. Numbers derived from generated audio go only into `src/audio/learned_profiles.js`.

3. **Zero-GC Per-Frame Hot Loops**
   - Avoid allocating temporary `Vector3`, `Quaternion`, `Matrix4`, or short-lived arrays inside `evaluate(frame)`, kinematics solvers, or narrow-phase spatial checks.
   - Reuse pre-allocated typed-array rings and scratch pools from `src/runtime/scratch_pool.js`.

4. **Three-Condition Empirical Verification**
   - Every new solver, shader pass, validation gate, or runtime optimization must be verified across at least **three distinct parameterized test conditions** (for example: varied character heights/terrains, varied resolutions/sample counts, or varied scene densities).
   - Every validation gate must also ship with at least one **synthetic negative control** proving the gate catches the defect it guards against, and state what it looked at: `withChecked()` fails a report that inspected nothing, and `proveAudit()` runs planted faults.

## Local Verification

Requirements: Node.js `>= 22` and `three` (`>= 0.179.0`).

Run the hygiene gate and every headless test file in `tests/` (several at a time; new `tests/test_*.mjs` files are found by themselves):

```bash
npm test
```

Or run a subset, a shard, or an individual gate:

```bash
npm run test:hygiene
node scripts/run_tests.mjs --only talking
node scripts/run_tests.mjs --shard 1/3
node scripts/run_tests.mjs --list
```

## Pull Request Checklist

- [ ] `npm run test:hygiene` passes with zero findings.
- [ ] All headless CPU test suites pass on Node 22+ (`npm test`).
- [ ] New behavior is verified across at least 3 distinct test conditions.
- [ ] New validation rules include synthetic negative controls.
- [ ] Public API changes are exported cleanly through `package.json` subpath exports.
- [ ] Changes keep memory allocations out of per-frame evaluation loops.
