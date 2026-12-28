# SPDX-License-Identifier: MIT
"""Run with Blender's bundled Python from the repository root."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver.dcgrasp import refine_hand_pose, sample_hand_surface
from nengine.solver.hands import HAND_POSES


def sphere(center, radius):
    return lambda points: np.linalg.norm(points - center, axis=1) - radius


def main():
    q = HAND_POSES['open'].copy()
    matrix = np.eye(4)
    for side, center, radius in (
        ('R', (0.0, -0.045, 0.105), 0.035),
        ('L', (0.0, -0.040, 0.100), 0.030),
        ('R', (0.015, -0.050, 0.110), 0.040),
    ):
        sdf = sphere(np.asarray(center), radius)
        result, stats = refine_hand_pose(q, matrix, side, sdf, iterations=12)
        assert stats['final_loss'] < stats['initial_loss'] * 0.99, stats
        assert np.max(np.abs(result - q)) <= 0.5000001
        assert np.array_equal(q, HAND_POSES['open'])
        assert sample_hand_surface(result, matrix, side).shape == (30, 3)
        repeat, again = refine_hand_pose(q, matrix, side, sdf, iterations=12)
        assert np.array_equal(result, repeat) and stats == again
        print(side, radius, stats)
    sdf = sphere(np.array((0.0, -0.04, 0.105)), 0.05)
    _, collision = refine_hand_pose(q, matrix, 'R', sdf, iterations=12, collision_weight=30)
    assert collision['initial_penetration'] > 1e-5
    assert collision['final_penetration'] < collision['initial_penetration'] * 0.1
    target = np.full(30, 0.01)
    _, profile = refine_hand_pose(q, matrix, 'R', sdf, target, iterations=12)
    assert profile['final_loss'] < profile['initial_loss']
    for bad_sdf, targets in ((lambda p: np.zeros(29), None),
                             (lambda p: np.full(30, np.nan), None),
                             (sphere(np.zeros(3), 1), np.zeros(29))):
        try:
            refine_hand_pose(q, matrix, 'R', bad_sdf, targets, iterations=1)
        except ValueError:
            pass
        else:
            raise AssertionError('invalid input accepted')
    print('DCGrasp proxy tests passed')


if __name__ == '__main__':
    main()
