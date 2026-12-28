/**
 * NEngine Capture Barrel
 *
 * Exports the hardware-aware Apple Silicon sharded capture orchestrator,
 * GOP shard planner, Chrome/Three.js discovery helpers, and ffprobe verifier.
 * Loads Node-only orchestrator code lazily so browser capture pages importing
 * the top-level `nengine` entry point never fail on `node:*` built-in specifiers.
 */

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const _mod = IS_NODE ? await import('./capture_sharded.mjs') : null;
const _steps = IS_NODE ? await import('./film_steps.js') : null;
const _audit = IS_NODE ? await import('./film_audit.js') : null;

const nodeOnly = (name) => () => {
  throw new Error(`${name}() requires a Node.js runtime`);
};

export const GOP = _mod ? _mod.GOP : 120;
export const DEFAULT_UNIT_FRAMES = _mod ? _mod.DEFAULT_UNIT_FRAMES : 240;
export const FPS = _mod ? _mod.FPS : 60;
export const CAPTURE_HTML_PATH = _mod ? _mod.CAPTURE_HTML_PATH : null;
export const findChromeExecutable = _mod ? _mod.findChromeExecutable : nodeOnly('findChromeExecutable');
export const getSystemFontDirs = _mod ? _mod.getSystemFontDirs : nodeOnly('getSystemFontDirs');
export const buildFontLookup = _mod ? _mod.buildFontLookup : nodeOnly('buildFontLookup');
export const formatConcatLine = _mod ? _mod.formatConcatLine : nodeOnly('formatConcatLine');
export const assertHardwareRenderer = _mod ? _mod.assertHardwareRenderer : nodeOnly('assertHardwareRenderer');
export const buildChromeLaunchArgs = _mod ? _mod.buildChromeLaunchArgs : nodeOnly('buildChromeLaunchArgs');
export const renameWithRetry = _mod ? _mod.renameWithRetry : nodeOnly('renameWithRetry');
export const resolveThreePackageRoot = _mod ? _mod.resolveThreePackageRoot : nodeOnly('resolveThreePackageRoot');
export const planShards = _mod ? _mod.planShards : nodeOnly('planShards');
export const planUnits = _mod ? _mod.planUnits : nodeOnly('planUnits');
export const runUnitPool = _mod ? _mod.runUnitPool : nodeOnly('runUnitPool');
export const createWatchdog = _mod ? _mod.createWatchdog : nodeOnly('createWatchdog');
export const verifyVideo = _mod ? _mod.verifyVideo : nodeOnly('verifyVideo');
export const verifyVideoAsync = _mod ? _mod.verifyVideoAsync : nodeOnly('verifyVideoAsync');
export const runProcessAsync = _mod ? _mod.runProcessAsync : nodeOnly('runProcessAsync');
export const hashFileContents = _mod ? _mod.hashFileContents : nodeOnly('hashFileContents');
export const hashDirectoryTree = _mod ? _mod.hashDirectoryTree : nodeOnly('hashDirectoryTree');
export const collectTransitiveImports = _mod ? _mod.collectTransitiveImports : nodeOnly('collectTransitiveImports');
export const hashSceneImportGraph = _mod ? _mod.hashSceneImportGraph : nodeOnly('hashSceneImportGraph');
export const hashThreePackage = _mod ? _mod.hashThreePackage : nodeOnly('hashThreePackage');
export const hashReferencedFonts = _mod ? _mod.hashReferencedFonts : nodeOnly('hashReferencedFonts');
export const writeFileAtomicSync = _mod ? _mod.writeFileAtomicSync : nodeOnly('writeFileAtomicSync');
export const resolveManifestShardDir = _mod ? _mod.resolveManifestShardDir : nodeOnly('resolveManifestShardDir');
export const shardOkMarkerPath = _mod ? _mod.shardOkMarkerPath : nodeOnly('shardOkMarkerPath');
export const commitVerifiedShard = _mod ? _mod.commitVerifiedShard : nodeOnly('commitVerifiedShard');
export const isShardReusable = _mod ? _mod.isShardReusable : nodeOnly('isShardReusable');
export const computeCaptureManifest = _mod ? _mod.computeCaptureManifest : nodeOnly('computeCaptureManifest');
export const buildCaptureExtraArgs = _mod ? _mod.buildCaptureExtraArgs : nodeOnly('buildCaptureExtraArgs');
export const resolveCaptureDocument = _mod ? _mod.resolveCaptureDocument : nodeOnly('resolveCaptureDocument');
export const manifestMatches = _mod ? _mod.manifestMatches : nodeOnly('manifestMatches');
export const isCaptureSize = _mod ? _mod.isCaptureSize : nodeOnly('isCaptureSize');
export const removeWorkDir = _mod ? _mod.removeWorkDir : nodeOnly('removeWorkDir');
export const captureSharded = _mod ? _mod.captureSharded : nodeOnly('captureSharded');
export const runCaptureGates = _mod ? _mod.runCaptureGates : nodeOnly('runCaptureGates');
export const buildCaptureRecord = _mod ? _mod.buildCaptureRecord : nodeOnly('buildCaptureRecord');
export const writeCaptureRecord = _mod ? _mod.writeCaptureRecord : nodeOnly('writeCaptureRecord');
export const compareRecords = _mod ? _mod.compareRecords : nodeOnly('compareRecords');
export const checkCapturePin = _mod ? _mod.checkCapturePin : nodeOnly('checkCapturePin');
export const verifyCaptureInputsUnchanged = _mod ? _mod.verifyCaptureInputsUnchanged : nodeOnly('verifyCaptureInputsUnchanged');
export const resolveThemeOption = _mod ? _mod.resolveThemeOption : nodeOnly('resolveThemeOption');
export const loadGateModule = _mod ? _mod.loadGateModule : nodeOnly('loadGateModule');
export const encodeFilm = _steps ? _steps.encodeFilm : nodeOnly('encodeFilm');
export const stageForTransfer = _steps ? _steps.stageForTransfer : nodeOnly('stageForTransfer');
export const muxFilm = _steps ? _steps.muxFilm : nodeOnly('muxFilm');
export const FILM_LIMITS = _audit ? _audit.FILM_LIMITS : Object.freeze({
  longSide: 720,
  fpsTolerance: 1e-3,
  darkRatio: 0.7,
  darkWindowSeconds: 0.5,
  darkMaxSeconds: 0.5,
  darkStepRatio: 0.2,
  darkStepMin: 8,
  blackMean: 2,
  blackMinSeconds: 0.5,
  stillSeconds: 2,
  stillPixelFraction: 0.00004,
  stillPixelDiff: 12,
  repeatMaxMean: 0.2,
  repeatNeighborMinMean: 0.5,
  joinRatio: 1.1,
  joinPad: 0.75,
  joinLocalBlock: 8,
  joinLocalDiff: 24,
  soundSampleDiff: 1024,
});
export const auditFilm = _audit ? _audit.auditFilm : nodeOnly('auditFilm');
export const diffFilms = _audit ? _audit.diffFilms : nodeOnly('diffFilms');
