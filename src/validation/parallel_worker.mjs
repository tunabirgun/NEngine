/**
 * NEngine Parallel Validation Worker Thread
 *
 * Executed by `parallel_runner.js` via `node:worker_threads`.
 * Supports:
 *   - `seek_parity`: evaluates Forward, Reverse, or LCG-1729 Shuffled order and
 *     writes 64-bit FNV-1a (hi, lo) signatures directly into a SharedArrayBuffer.
 *   - `timeline_audit`: evaluates a contiguous frame range with 2-frame halos so
 *     finite-difference kinematics, resting-skate, and biomechanical traces match
 *     single-threaded evaluation identically.
 */

import { parentPort, workerData } from 'node:worker_threads'
import { auditSceneSpatial, auditFrameSpatial, snapshotResting } from './spatial_audit.js'
import { createCollisionProbe } from './collision_gates.js'
import {
  auditManifolds,
  auditTransforms,
  createMotionProbe,
  createBiomechanicalProbe,
  computeSceneSignature,
  parseDigestHex,
  shuffled,
} from './physics_audit.js'

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

async function loadHarness(moduleUrl, moduleOptions) {
  const mod = await import(moduleUrl)
  const factory = mod.createAuditHarness || mod.createScene || mod.default
  if (typeof factory === 'function') {
    return await factory(moduleOptions || {})
  }
  return mod
}

async function runSeekParityWorker(data) {
  const started = now()
  const { moduleUrl, moduleOptions, frames, order, seed, sab, sliceOffset } = data
  const harness = await loadHarness(moduleUrl, moduleOptions)
  const view = new Uint32Array(sab)
  const n = frames.length

  const indexList = new Array(n)
  for (let i = 0; i < n; i++) indexList[i] = i
  const visitOrder =
    order === 'reverse'
      ? indexList.reverse()
      : order === 'shuffled'
        ? shuffled(indexList, seed)
        : indexList

  const getSig = (f) => {
    if (typeof harness.signature === 'function') return harness.signature(f)
    if (harness.director && typeof harness.director.signature === 'function') return harness.director.signature(f)
    if (harness.director && typeof harness.director.evaluate === 'function') {
      const st = harness.director.evaluate(f)
      return computeSceneSignature(st?.world?.root || harness.director.scene, {
        camera: harness.director.camera || null,
      })
    }
    if (typeof harness.evaluate === 'function') harness.evaluate(f)
    return computeSceneSignature(harness.root, { camera: harness.camera || null })
  }

  for (let k = 0; k < visitOrder.length; k++) {
    const idx = visitOrder[k]
    const f = frames[idx]
    const sig = getSig(f)
    let hi, lo
    if (Array.isArray(sig)) {
      hi = sig[0] >>> 0
      lo = sig[1] >>> 0
    } else if (typeof sig === 'string') {
      ;[hi, lo] = parseDigestHex(sig)
    } else {
      hi = sig.hi >>> 0
      lo = sig.lo >>> 0
    }
    const slot = (sliceOffset + idx) * 2
    view[slot] = hi
    view[slot + 1] = lo
  }

  return {
    ok: true,
    order,
    evaluated: n,
    ms: Number((now() - started).toFixed(2)),
  }
}

function discoverFigures(root, explicitFigures) {
  if (Array.isArray(explicitFigures) && explicitFigures.length > 0) return explicitFigures
  if (!root || typeof root.traverse !== 'function') return []
  const found = []
  root.traverse((o) => {
    if (o.userData?.figure) found.push(o.userData.figure)
  })
  return found
}

function mergeMotionReports(reports) {
  if (!reports.length) return null
  const violations = []
  const rows = []
  let footSkate = 0
  let soleErr = 0
  let armDegPerFrame = 0
  let elbowDip = 0
  let residual = 0
  let gripSlip = 0
  let sampledFootFrames = 0
  let sampledHandFrames = 0
  let figuresCount = 0
  for (const r of reports) {
    for (const v of r.violations) violations.push(v)
    for (const row of r.rows) rows.push(row)
    if (r.footSkate > footSkate) footSkate = r.footSkate
    if ((r.soleErr || 0) > soleErr) soleErr = r.soleErr || 0
    if (r.armDegPerFrame > armDegPerFrame) armDegPerFrame = r.armDegPerFrame
    if (r.elbowDip > elbowDip) elbowDip = r.elbowDip
    if (r.residual > residual) residual = r.residual
    if (r.gripSlip > gripSlip) gripSlip = r.gripSlip
    sampledFootFrames += r.sampledFootFrames || 0
    sampledHandFrames += r.sampledHandFrames || 0
    figuresCount += r.figuresCount || 0
  }
  return {
    ok: violations.length === 0,
    violations,
    rows,
    footSkate,
    soleErr,
    armDegPerFrame,
    elbowDip,
    residual,
    gripSlip,
    sampledFootFrames,
    sampledHandFrames,
    figuresCount,
  }
}

async function runTimelineAuditWorker(data) {
  const started = now()
  const {
    moduleUrl,
    moduleOptions,
    chunk,
    step = 1,
    auditSpatial = true,
    auditFrame = false,
    auditManifolds: doManifolds = true,
    auditTransforms: doTransforms = true,
    auditPhysics = true,
    auditBiomechanics = true,
    auditCollisions: doCollisions = false,
    spatialOptions = {},
    frameOptions = {},
    collisionOptions = {},
    physicsLimits,
  } = data

  if (!Number.isInteger(step) || step < 1) {
    throw new RangeError(`runTimelineAuditWorker: step must be a positive integer >= 1 (got ${step})`)
  }
  if ((auditPhysics || auditBiomechanics) && step !== 1) {
    throw new RangeError(
      `runTimelineAuditWorker: step must be 1 when auditPhysics or auditBiomechanics is enabled (got ${step})`,
    )
  }
  if (
    !chunk ||
    !Number.isFinite(chunk.haloStart) ||
    !Number.isFinite(chunk.haloEnd) ||
    !Number.isFinite(chunk.coreStart) ||
    !Number.isFinite(chunk.coreEnd) ||
    !(chunk.coreEnd > chunk.coreStart) ||
    !(chunk.haloEnd >= chunk.coreEnd) ||
    !(chunk.haloStart <= chunk.coreStart)
  ) {
    throw new RangeError(`runTimelineAuditWorker: invalid chunk bounds (${JSON.stringify(chunk)})`)
  }

  const harness = await loadHarness(moduleUrl, moduleOptions)
  const director =
    harness.director ||
    (typeof harness.evaluate === 'function' && Array.isArray(harness.worlds) && harness.camera ? harness : null)
  const motionProbes = new Map()
  const coreProbeKeys = new Set()
  const bioProbe = auditBiomechanics ? createBiomechanicalProbe(physicsLimits) : null
  const collisionProbe = doCollisions
    ? createCollisionProbe({
        ...collisionOptions,
        coreStart: chunk.coreStart,
        coreEnd: chunk.coreEnd,
      })
    : null
  const checkedManifoldWorlds = new Set()

  const spatialViolations = []
  const frameViolations = []
  const collisionViolations = []
  let manifoldReport = null
  let transformReport = null
  let previousResting = null
  let lastWorldKey = null
  let lastStageRun = null
  let coreFramesEvaluated = 0
  let haloFramesEvaluated = 0

  for (let f = chunk.haloStart; f < chunk.haloEnd; f += step) {
    let evalState = null
    let activeWorld = null
    let activeRoot = null
    let activeCameras = []
    let activeFigures = []
    let worldKey = 'default'
    let stageRun = 0

    if (director) {
      evalState = director.evaluate(f)
      activeWorld = evalState?.world || null
      activeRoot = activeWorld?.root || director.scene
      activeCameras = director.camera ? [director.camera] : []
      activeFigures = discoverFigures(activeRoot, activeWorld?.figures)
      worldKey = activeWorld?.name || activeRoot?.name || 'default'
      if (Array.isArray(director.timeline) && evalState?.segment) {
        stageRun = Math.max(0, director.timeline.indexOf(evalState.segment))
      } else if (Array.isArray(director.worlds) && activeWorld) {
        stageRun = Math.max(0, director.worlds.indexOf(activeWorld))
      }
    } else {
      if (typeof harness.evaluate === 'function') harness.evaluate(f)
      activeRoot = harness.root
      activeCameras = Array.isArray(harness.cameras)
        ? harness.cameras
        : (harness.camera ? [harness.camera] : [])
      activeFigures = discoverFigures(activeRoot, harness.figures)
      worldKey = activeRoot?.name || 'default'
      stageRun = 0
    }

    if (!activeRoot) {
      throw new Error(
        `runTimelineAuditWorker: loaded scene module "${moduleUrl}" exposed neither root nor director.evaluate().world.root`,
      )
    }

    if (worldKey !== lastWorldKey || stageRun !== lastStageRun) {
      previousResting = null
      if (collisionProbe) collisionProbe.resetPrevious()
      lastWorldKey = worldKey
      lastStageRun = stageRun
    }

    const inCore = f >= chunk.coreStart && f < chunk.coreEnd
    if (inCore) coreFramesEvaluated++
    else haloFramesEvaluated++

    if (auditPhysics && activeFigures.length > 0) {
      const probeKey = `${worldKey}#${stageRun}`
      let probe = motionProbes.get(probeKey)
      if (!probe) {
        probe = createMotionProbe(activeFigures, physicsLimits, {
          coreStart: chunk.coreStart,
          coreEnd: chunk.coreEnd,
        })
        motionProbes.set(probeKey, probe)
      }
      if (inCore) coreProbeKeys.add(probeKey)
      probe.sample(f)
    }
    if (bioProbe && inCore) bioProbe.sample(activeRoot, f, stageRun)
    if (collisionProbe) {
      const before = collisionProbe.report().violations.length
      collisionProbe.sample(activeRoot, activeFigures, f)
      const allV = collisionProbe.report().violations
      for (let vi = before; vi < allV.length; vi++) {
        collisionViolations.push({ ...allV[vi], world: worldKey })
      }
    }

    if (inCore) {
      if (doManifolds && !checkedManifoldWorlds.has(worldKey)) {
        checkedManifoldWorlds.add(worldKey)
        const mr = auditManifolds(activeRoot)
        if (!manifoldReport) {
          manifoldReport = {
            ok: mr.ok,
            checked: mr.checked,
            triangles: mr.triangles,
            open: [...mr.open],
            inverted: [...mr.inverted],
            worlds: [worldKey],
          }
        } else {
          manifoldReport.ok = manifoldReport.ok && mr.ok
          manifoldReport.checked += mr.checked
          manifoldReport.triangles += mr.triangles
          for (const o of mr.open) manifoldReport.open.push(o)
          for (const inv of mr.inverted) manifoldReport.inverted.push(inv)
          manifoldReport.worlds.push(worldKey)
        }
      }
      if (doTransforms) {
        const tr = auditTransforms(activeRoot)
        if (!tr.ok || transformReport === null) {
          if (!transformReport) {
            transformReport = { ...tr, invalid: [...tr.invalid] }
          } else if (!tr.ok) {
            transformReport.ok = false
            for (const inv of tr.invalid) transformReport.invalid.push({ ...inv, frame: f })
          }
        }
      }
      if (auditSpatial) {
        const res = auditSceneSpatial(activeRoot, { ...spatialOptions, previous: previousResting })
        for (const v of res.violations) spatialViolations.push({ ...v, frame: f, world: worldKey })
      }
      if (auditFrame) {
        const effFrameOpts = director
          ? {
              width: director.width || 1920,
              height: director.height || 1080,
              ccMatte: (evalState?.ccMatte || 0) >= 1,
              interactions: activeWorld?.interactions,
              subjects: evalState?.subjects || undefined,
              ...frameOptions,
            }
          : frameOptions
        for (let ci = 0; ci < activeCameras.length; ci++) {
          const fres = auditFrameSpatial(activeRoot, activeCameras[ci], effFrameOpts)
          for (const v of fres.violations) {
            frameViolations.push({ ...v, frame: f, cameraIndex: ci, world: worldKey })
          }
        }
      }
    }

    if (auditSpatial) {
      previousResting = snapshotResting(activeRoot)
    }
  }

  const probeReports = []
  for (const [probeKey, probe] of motionProbes) {
    if (!coreProbeKeys.has(probeKey)) continue
    probeReports.push(probe.report())
  }
  const physicsReport = mergeMotionReports(probeReports)
  const bioTraces = bioProbe ? bioProbe.exportTraces() : {}

  return {
    chunkIndex: chunk.index,
    coreStart: chunk.coreStart,
    coreEnd: chunk.coreEnd,
    haloStart: chunk.haloStart,
    haloEnd: chunk.haloEnd,
    coreFramesEvaluated,
    haloFramesEvaluated,
    spatialViolations,
    frameViolations,
    collisionViolations,
    physicsReport,
    manifoldReport,
    transformReport,
    bioTraces,
    ms: Number((now() - started).toFixed(2)),
  }
}

;(async () => {
  try {
    const result =
      workerData.mode === 'seek_parity'
        ? await runSeekParityWorker(workerData)
        : await runTimelineAuditWorker(workerData)
    parentPort.postMessage({ ok: true, result })
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      error: {
        name: err?.name || 'Error',
        message: err?.message || String(err),
        stack: err?.stack || '',
      },
    })
  }
})()
