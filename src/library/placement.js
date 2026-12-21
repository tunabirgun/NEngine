/**
 * NEngine Safe Spatial Surface Placement
 *
 * Pure zero-duplication re-exports of the canonical object edge-limits and
 * safe surface placement engine in `../validation/edge_limits.js`.
 */

export {
  EDGE_LIMIT_DEFAULTS,
  EDGE_TARGETS,
  EDGE_PRESETS,
  EDGE_SUBCODES,
  resolveEdgeLimits,
  resolveSurface,
  placePropSafely,
  stackProp,
} from '../validation/edge_limits.js';
