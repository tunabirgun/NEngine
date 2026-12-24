/**
 * NEngine Runtime Barrel
 */

export {
  probeHardware,
  recommendSchedule,
  runParallelPool,
  profileHardware,
  planConcurrency,
} from './silicon.js';

export {
  TypedArrayRingBuffer,
  createFloat32Ring,
  createFloat64Ring,
  ScratchVec3,
  ScratchQuat,
  ScratchMat4,
  createScratchPool,
  createThreeScratchPool,
} from './scratch_pool.js';

export {
  CATALOG_SUBPATHS,
  buildCatalogRegistry,
  registerCatalogNamespaces,
  resolveCatalog,
  listCatalogRoutes,
  loadCatalogs,
  createMaterialInterner,
  createGeometryInterner,
  createBoundaryMemoizer,
} from './routing_opt.js';
export {
  createGovernor,
  createSystemReadings,
  estimateCaptureWorkerBytes,
  pickMacFreeBytes,
  reserveBytesFor,
  stepUpMarginFor,
  readWorkerMemoryBytes,
} from './governor.js';
