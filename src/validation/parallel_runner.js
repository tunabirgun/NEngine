/**
 * NEngine Parallel P-Core Validation Runner (`node:worker_threads`)
 *
 * Uses `probeHardware()` from `../runtime/silicon.js` (`12` audit workers on
 * Apple M5 Pro, P-core count on M1..M4, portable fallback on Linux/Windows)
 * to shard frame-range spatial/physics audits with 2-frame overlap halos and
 * run 3-order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity
 * concurrently into a single SharedArrayBuffer.
 */

import { probeHardware } from '../runtime/silicon.js'
import {
  PHYSICS_LIMITS,
  auditNoCrabWalk,
  auditNoFloatingIdleHands,
  createDigest,
  formatDigestPair,
} from './physics_audit.js'

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node)
const _path = IS_NODE ? (await import('node:path')).default : null
const _url = IS_NODE ? await import('node:url') : null
const _wt = IS_NODE ? await import('node:worker_threads') : null
const Worker = _wt ? _wt.Worker : null
const WORKER_SCRIPT_URL = new URL('./parallel_worker.mjs', import.meta.url)

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

function toModuleUrl(moduleSpec) {
  if (moduleSpec instanceof URL) return moduleSpec.href
  const s = String(moduleSpec)
  if (s.startsWith('file://')) return s
  if (!_path || !_url) return s
  return _url.pathToFileURL(_path.resolve(s)).href
}

/**
 * Resolves the optimal CPU audit worker count from `silicon.js`.
 * Returns `12` on Apple M5 Pro (`5` Super + `10` Performance cores).
 */
export function getAuditWorkerCount(override = null, profile = null) {
  if (Number.isFinite(override) && override > 0) return Math.floor(override)
  const hw = profile || probeHardware()
  const detected = hw?.cpuAuditWorkers ?? hw?.defaults?.cpuAuditWorkers ?? 1
  return Math.max(1, Math.floor(detected))
}

/**
 * Partitions `[startFrame, endFrame)` into contiguous worker chunks with
 * `haloFrames` overlap on both sides so finite-difference velocities,
 * accelerations, resting-skate, and foot-skate match single-threaded execution.
 */
export function splitFrameChunks(startFrame, endFrame, workerCount, haloFrames = 2, step = 1) {
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame)) {
    throw new RangeError(
      `splitFrameChunks: startFrame (${startFrame}) and endFrame (${endFrame}) must be finite numbers`,
    )
  }
  if (!Number.isInteger(step) || step < 1) {
    throw new RangeError(`splitFrameChunks: step must be a positive integer >= 1 (got ${step})`)
  }
  if (!Number.isInteger(haloFrames) || haloFrames < 0) {
    throw new RangeError(
      `splitFrameChunks: haloFrames must be a non-negative integer (got ${haloFrames})`,
    )
  }
  if (workerCount != null && (!Number.isFinite(workerCount) || workerCount < 1)) {
    throw new RangeError(
      `splitFrameChunks: workerCount must be a finite number >= 1 (got ${workerCount})`,
    )
  }
  const start = Math.floor(startFrame)
  const end = Math.floor(endFrame)
  const stride = step
  const halo = haloFrames
  if (!(end > start)) {
    throw new RangeError(
      `splitFrameChunks: endFrame (${end}) must be strictly greater than startFrame (${start})`,
    )
  }

  const totalSteps = Math.ceil((end - start) / stride)
  const count = Math.max(1, Math.min(Math.floor(workerCount ?? 1), totalSteps))
  const baseSteps = Math.floor(totalSteps / count)
  const rem = totalSteps % count

  const chunks = []
  let cursor = start
  for (let i = 0; i < count; i++) {
    const stepsForChunk = baseSteps + (i < rem ? 1 : 0)
    const coreStart = cursor
    const coreEnd = Math.min(end, coreStart + stepsForChunk * stride)
    const haloStart = Math.max(start, coreStart - halo * stride)
    const haloEnd = Math.min(end, coreEnd + halo * stride)
    chunks.push({
      index: i,
      coreStart,
      coreEnd,
      haloStart,
      haloEnd,
      haloLeft: Math.round((coreStart - haloStart) / stride),
      haloRight: Math.round((haloEnd - coreEnd) / stride),
    })
    cursor = coreEnd
  }
  return chunks
}

function runWorkerTask(workerData) {
  if (!Worker) {
    return Promise.reject(new Error('Parallel validation workers require Node.js worker_threads'))
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SCRIPT_URL, { workerData })
    let settled = false
    const finish = (fn, val) => {
      if (settled) return
      settled = true
      worker.terminate().catch(() => {})
      fn(val)
    }
    worker.on('message', (msg) => {
      if (msg && msg.ok) finish(resolve, msg.result)
      else {
        const e = new Error(msg?.error?.message || 'Parallel validation worker failed')
        if (msg?.error?.stack) e.stack = msg.error.stack
        finish(reject, e)
      }
    })
    worker.on('error', (err) => finish(reject, err))
    worker.on('exit', (code) => {
      if (!settled) finish(reject, new Error(`Validation worker exited unexpectedly with code ${code}`))
    })
  })
}

async function runBoundedWorkers(tasks, maxConcurrency) {
  const limit = Math.max(1, Math.min(maxConcurrency, tasks.length))
  const results = new Array(tasks.length)
  let nextIdx = 0
  let failure = null

  async function loop() {
    while (!failure) {
      const idx = nextIdx++
      if (idx >= tasks.length) return
      try {
        results[idx] = await runWorkerTask(tasks[idx])
      } catch (err) {
        if (!failure) failure = err
        return
      }
    }
  }

  const loops = []
  for (let w = 0; w < limit; w++) loops.push(loop())
  await Promise.all(loops)
  if (failure) throw failure
  return results
}

/**
 * Parallel 3-Order Forward / Reverse / LCG-1729 Shuffled 64-Bit FNV-1a Seek Parity.
 *
 * Launches 3 concurrent `node:worker_threads` sharing a single `SharedArrayBuffer`
 * (3 disjoint slices of 2x Uint32 per frame) and compares all 3 slices on the main
 * thread in sub-millisecond time.
 */
export async function auditSeekParityParallel(
  moduleSpec,
  frames,
  { seed = 1729, moduleOptions = {}, workers = 3, profile = null } = {},
) {
  const started = now()
  const frameList = Array.from(frames)
  const n = frameList.length
  const orders = ['forward', 'reverse', 'shuffled']
  if (n === 0) {
    return {
      ok: true,
      frames: 0,
      orders,
      mismatches: [],
      digest: createDigest().hex(),
      distinct: 0,
      workersUsed: 0,
      ms: 0,
    }
  }

  const moduleUrl = toModuleUrl(moduleSpec)
  const sab = new SharedArrayBuffer(orders.length * n * 8) // 2x uint32 (8 bytes) per frame per order
  const maxWorkers = Math.max(1, Math.min(orders.length, workers, getAuditWorkerCount(null, profile)))

  const tasks = orders.map((order, oi) => ({
    mode: 'seek_parity',
    moduleUrl,
    moduleOptions,
    frames: frameList,
    order,
    seed,
    sab,
    sliceOffset: oi * n,
  }))

  const workerReports = await runBoundedWorkers(tasks, maxWorkers)
  const view = new Uint32Array(sab)
  const mismatches = []
  const digest = createDigest()
  const distinct = new Set()

  for (let i = 0; i < n; i++) {
    const fHi = view[i * 2]
    const fLo = view[i * 2 + 1]
    const fHex = formatDigestPair(fHi, fLo)
    distinct.add(fHex)
    digest.mixBytes(fHex)

    for (let oi = 1; oi < orders.length; oi++) {
      const slot = (oi * n + i) * 2
      const oHi = view[slot]
      const oLo = view[slot + 1]
      if (oHi !== fHi || oLo !== fLo) {
        mismatches.push({
          order: orders[oi],
          frame: frameList[i],
          expected: fHex,
          got: formatDigestPair(oHi, oLo),
        })
      }
    }
  }

  return {
    ok: mismatches.length === 0,
    frames: n,
    orders,
    mismatches,
    digest: digest.hex(),
    distinct: distinct.size,
    workersUsed: maxWorkers,
    workerMs: workerReports.map((r) => ({ order: r.order, ms: r.ms })),
    ms: Number((now() - started).toFixed(2)),
  }
}

/**
 * Parallel P-core timeline spatial & physics audit with 2-frame overlap halos.
 *
 * Splits `[startFrame, endFrame)` across `getAuditWorkerCount()` `worker_threads`
 * (`12` on Apple M5 Pro), evaluates each chunk with `haloFrames = 2` so boundary
 * velocities, resting-skate, foot-skate, and arm angular speeds match single-threaded
 * execution identically, and stitches cross-chunk biomechanical spans on the main thread.
 */
export async function auditTimelineParallel(
  moduleSpec,
  {
    startFrame = 0,
    endFrame = 0,
    step = 1,
    haloFrames = 2,
    workers = null,
    profile = null,
    moduleOptions = {},
    auditSpatial = true,
    auditFrame = false,
    auditManifolds = true,
    auditTransforms = true,
    auditPhysics = true,
    auditBiomechanics = true,
    auditCollisions = false,
    fps = 60,
    spatialOptions = {},
    frameOptions = {},
    collisionOptions = {},
    physicsLimits = PHYSICS_LIMITS,
  } = {},
) {
  const started = now()
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame)) {
    throw new RangeError(
      `auditTimelineParallel: startFrame (${startFrame}) and endFrame (${endFrame}) must be finite numbers`,
    )
  }
  const start = Math.floor(startFrame)
  const end = Math.floor(endFrame)
  if (!(end > start)) {
    throw new RangeError(
      `auditTimelineParallel: endFrame (${end}) must be strictly greater than startFrame (${start})`,
    )
  }
  if (!Number.isInteger(step) || step < 1) {
    throw new RangeError(`auditTimelineParallel: step must be a positive integer >= 1 (got ${step})`)
  }
  if ((auditPhysics || auditBiomechanics) && step !== 1) {
    throw new RangeError(
      `auditTimelineParallel: step must be 1 when auditPhysics or auditBiomechanics is enabled (got ${step})`,
    )
  }
  if (!Number.isInteger(haloFrames) || haloFrames < 0) {
    throw new RangeError(
      `auditTimelineParallel: haloFrames must be a non-negative integer (got ${haloFrames})`,
    )
  }
  const requiresOverlapHalo = Boolean(auditPhysics || auditBiomechanics || auditSpatial || auditCollisions)
  if (requiresOverlapHalo && haloFrames < 2) {
    throw new RangeError(
      `auditTimelineParallel: haloFrames must be an integer >= 2 when auditPhysics, auditBiomechanics, or auditSpatial resting-skate checks are active (got ${haloFrames})`,
    )
  }
  const effectiveStep = (auditPhysics || auditBiomechanics) ? 1 : step
  const moduleUrl = toModuleUrl(moduleSpec)
  const workerBudget = getAuditWorkerCount(workers, profile)
  const chunks = splitFrameChunks(start, end, workerBudget, haloFrames, effectiveStep)

  if (chunks.length === 0) {
    throw new RangeError(
      `auditTimelineParallel: frame range [${start}, ${end}) produced 0 audit chunks`,
    )
  }

  const tasks = chunks.map((chunk) => ({
    mode: 'timeline_audit',
    moduleUrl,
    moduleOptions,
    chunk,
    step: effectiveStep,
    auditSpatial,
    auditFrame,
    auditManifolds,
    auditTransforms,
    auditPhysics,
    auditBiomechanics,
    auditCollisions,
    spatialOptions,
    frameOptions,
    collisionOptions,
    physicsLimits,
  }))

  const concurrency = Math.min(workerBudget, chunks.length)
  const chunkResults = await runBoundedWorkers(tasks, concurrency)
  chunkResults.sort((a, b) => a.chunkIndex - b.chunkIndex)

  const spatialViolations = []
  const frameViolations = []
  const physicsViolations = []
  const collisionViolations = []
  const stitchedBio = new Map()
  const manifoldWorldsSeen = new Set()
  let mergedManifold = null
  let mergedTransform = null
  let totalCoreFrames = 0
  let totalHaloFrames = 0
  let physicsFootFrames = 0
  let physicsHandFrames = 0
  let physicsFiguresSeen = 0

  for (const res of chunkResults) {
    totalCoreFrames += res.coreFramesEvaluated
    totalHaloFrames += res.haloFramesEvaluated
    for (const v of res.spatialViolations) spatialViolations.push(v)
    for (const v of res.frameViolations) frameViolations.push(v)
    for (const v of res.collisionViolations || []) collisionViolations.push(v)
    if (res.physicsReport) {
      physicsFootFrames += res.physicsReport.sampledFootFrames || 0
      physicsHandFrames += res.physicsReport.sampledHandFrames || 0
      physicsFiguresSeen = Math.max(physicsFiguresSeen, res.physicsReport.figuresCount || 0)
      for (const v of res.physicsReport.violations) physicsViolations.push(v)
    }
    if (res.manifoldReport) {
      const worlds = Array.isArray(res.manifoldReport.worlds) ? res.manifoldReport.worlds : ['default']
      const unseen = worlds.some((w) => !manifoldWorldsSeen.has(w))
      if (!mergedManifold) {
        mergedManifold = {
          ok: res.manifoldReport.ok,
          checked: res.manifoldReport.checked,
          triangles: res.manifoldReport.triangles,
          open: [...res.manifoldReport.open],
          inverted: [...res.manifoldReport.inverted],
          worlds: [...worlds],
        }
        for (const w of worlds) manifoldWorldsSeen.add(w)
      } else if (unseen) {
        mergedManifold.ok = mergedManifold.ok && res.manifoldReport.ok
        mergedManifold.checked += res.manifoldReport.checked
        mergedManifold.triangles += res.manifoldReport.triangles
        for (const o of res.manifoldReport.open) mergedManifold.open.push(o)
        for (const inv of res.manifoldReport.inverted) mergedManifold.inverted.push(inv)
        for (const w of worlds) {
          if (!manifoldWorldsSeen.has(w)) {
            manifoldWorldsSeen.add(w)
            mergedManifold.worlds.push(w)
          }
        }
      } else if (!res.manifoldReport.ok && mergedManifold.ok) {
        mergedManifold.ok = false
        for (const o of res.manifoldReport.open) mergedManifold.open.push(o)
        for (const inv of res.manifoldReport.inverted) mergedManifold.inverted.push(inv)
      }
    }
    if (res.transformReport) {
      if (!mergedTransform) {
        mergedTransform = { ...res.transformReport, invalid: [...res.transformReport.invalid] }
      } else if (!res.transformReport.ok) {
        mergedTransform.ok = false
        mergedTransform.invalid.push(...res.transformReport.invalid)
      }
    }
    // Stitch per-figure biomechanical samples across chunk order (each frame emitted once in core)
    for (const [name, trace] of Object.entries(res.bioTraces || {})) {
      let acc = stitchedBio.get(name)
      if (!acc) {
        acc = {
          name: trace.name,
          s: trace.s,
          atTable: false,
          sampledHandFrames: 0,
          sampledFootFrames: 0,
          loco: [],
          hands: { left: [], right: [] },
        }
        stitchedBio.set(name, acc)
      }
      acc.atTable = acc.atTable || Boolean(trace.atTable)
      acc.sampledHandFrames += trace.sampledHandFrames || 0
      acc.sampledFootFrames += trace.sampledFootFrames || 0
      acc.loco.push(...trace.loco)
      acc.hands.left.push(...trace.hands.left)
      acc.hands.right.push(...trace.hands.right)
    }
  }

  const biomechanicalViolations = []
  let bioHandFrames = 0
  let bioFootFrames = 0
  for (const rec of stitchedBio.values()) {
    bioHandFrames += rec.sampledHandFrames
    bioFootFrames += rec.sampledFootFrames
    if (rec.atTable && rec.sampledHandFrames <= 0) {
      biomechanicalViolations.push({
        code: 'ZERO_HAND_COVERAGE',
        figure: rec.name,
        measured: 0,
        required: 1,
        message: `${rec.name}: seated/at-table figure produced 0 hand grounding samples`,
      })
    }
    rec.loco.sort((a, b) => a.frame - b.frame)
    rec.hands.left.sort((a, b) => a.frame - b.frame)
    rec.hands.right.sort((a, b) => a.frame - b.frame)
    biomechanicalViolations.push(
      ...auditNoCrabWalk(rec.loco, { figure: rec.name, fps, stride: effectiveStep, limits: physicsLimits }).violations,
    )
    biomechanicalViolations.push(
      ...auditNoFloatingIdleHands(rec.hands.left, { figure: rec.name, hand: 'left', fps, stride: effectiveStep, limits: physicsLimits }).violations,
    )
    biomechanicalViolations.push(
      ...auditNoFloatingIdleHands(rec.hands.right, { figure: rec.name, hand: 'right', fps, stride: effectiveStep, limits: physicsLimits }).violations,
    )
  }

  const sortByFrameCode = (a, b) => (a.frame ?? 0) - (b.frame ?? 0) || String(a.code).localeCompare(String(b.code))
  spatialViolations.sort(sortByFrameCode)
  frameViolations.sort(sortByFrameCode)
  physicsViolations.sort(sortByFrameCode)
  biomechanicalViolations.sort(sortByFrameCode)
  collisionViolations.sort(sortByFrameCode)

  const violations = [
    ...spatialViolations,
    ...frameViolations,
    ...physicsViolations,
    ...biomechanicalViolations,
    ...collisionViolations,
  ]
  const counts = {}
  for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1

  const manifoldOk = mergedManifold ? mergedManifold.ok : true
  const transformOk = mergedTransform ? mergedTransform.ok : true
  const sampledHandFrames = Math.max(physicsHandFrames, bioHandFrames)
  const sampledFootFrames = Math.max(physicsFootFrames, bioFootFrames)

  return {
    ok: violations.length === 0 && manifoldOk && transformOk,
    chunks: chunks.length,
    workersUsed: concurrency,
    step: effectiveStep,
    haloFrames,
    framesEvaluated: totalCoreFrames,
    haloFramesEvaluated: totalHaloFrames,
    sampledHandFrames,
    sampledFootFrames,
    physicsCoverage: {
      figures: physicsFiguresSeen,
      sampledHandFrames: physicsHandFrames,
      sampledFootFrames: physicsFootFrames,
    },
    bioCoverage: {
      figures: stitchedBio.size,
      sampledHandFrames: bioHandFrames,
      sampledFootFrames: bioFootFrames,
    },
    violations,
    spatialViolations,
    frameViolations,
    physicsViolations,
    biomechanicalViolations,
    collisionViolations,
    manifoldReport: mergedManifold,
    transformReport: mergedTransform,
    counts,
    chunkStats: chunkResults.map((r) => ({
      chunkIndex: r.chunkIndex,
      coreStart: r.coreStart,
      coreEnd: r.coreEnd,
      haloStart: r.haloStart,
      haloEnd: r.haloEnd,
      ms: r.ms,
    })),
    ms: Number((now() - started).toFixed(2)),
  }
}
