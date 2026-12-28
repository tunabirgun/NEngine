# SPDX-License-Identifier: MIT
# Translated from src/library/placement.js. Do not edit.
"""NEngine Safe Spatial Surface Placement

Pure zero-duplication re-exports of the canonical object edge-limits and
safe surface placement engine in `../validation/edge_limits.js`.
"""
from ..validation.edge_limits import (EDGE_LIMIT_DEFAULTS, EDGE_TARGETS, EDGE_PRESETS, EDGE_SUBCODES, resolveEdgeLimits,
    resolveSurface, placePropSafely, stackProp)
