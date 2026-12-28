# Distance-aware hand refinement

The hand refiner uses the distance-weighted profile idea from [DCGrasp](https://4dqv.mpi-inf.mpg.de/DCGrasp/), with NEngine's articulated hand. It is a lightweight geometric approximation, not the trained DCGrasp model or its MANO mesh.

```python
import numpy as np
from nengine.solver.dcgrasp import refine_hand_pose
from nengine.solver.hands import HAND_POSES

center = np.array((0.0, -0.045, 0.105))
radius = 0.035

def object_sdf(points):
    return np.linalg.norm(points - center, axis=1) - radius

pose, diagnostics = refine_hand_pose(
    HAND_POSES['open'], np.eye(4), 'R', object_sdf, iterations=16,
)
```

The matrix maps hand space to world space and must be rigid. Points and signed distances use metres; the SDF must be positive outside and negative inside. The result is a new 21-angle pose in radians. The wrist remains fixed. The deterministic coordinate search is intended for offline preparation, not a per-frame hot loop.

By default every proxy point targets zero distance. Pass a 30-element `target_distances` array for an explicit profile. Its order is defined by `sample_hand_surface`: thumb through little finger, three segments per digit, midpoint then end of each segment. Profiles must use these exact samples and the SDF sign convention. DCGrasp's sampled MANO vertices and signed-distance definition are different, so its raw profiles cannot be passed directly without a validated mapping and sign conversion. This implementation does not load model files or run inference.

The proxy samples approximate the palmar surface; they do not cover the palm or all of the hand, detect object penetration through unsampled regions, enforce anatomical limits, optimize wrist position, or guarantee contact or force closure. `max_delta` limits each angle relative to the input, and collision penalties discourage sampled penetration. Inspect results against the actual geometry.
