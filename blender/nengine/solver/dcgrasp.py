# SPDX-License-Identifier: MIT
"""Distance-profile hand refinement using NEngine's articulated proxy geometry."""
import numpy as np

from .hands import DIGITS, FINGER_META, THUMB_META, digit_transforms, finger_lengths


def _inputs(pose, hand_matrix, side):
    q = np.asarray(pose, dtype=float)
    matrix = np.asarray(hand_matrix, dtype=float)
    if q.shape != (21,) or not np.all(np.isfinite(q)):
        raise ValueError('pose must contain 21 finite radians')
    if matrix.shape != (4, 4) or not np.all(np.isfinite(matrix)):
        raise ValueError('hand_matrix must be a finite 4x4 matrix')
    rotation = matrix[:3, :3]
    if (not np.allclose(matrix[3], (0, 0, 0, 1))
            or not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-6)
            or not np.isclose(np.linalg.det(rotation), 1, atol=1e-6)):
        raise ValueError('hand_matrix must be a rigid transform')
    if side not in ('R', 'L'):
        raise ValueError("side must be 'R' or 'L'")
    return q, matrix


def sample_hand_surface(pose, hand_matrix, side):
    """Return 30 ordered palmar proxy samples in world coordinates, in metres.

    Order is thumb to little, proximal to distal, then 1/2 and 1 of bone length.
    """
    q, matrix = _inputs(pose, hand_matrix, side)
    bones = digit_transforms(q, mirror=1.0 if side == 'R' else -1.0)
    radii = (THUMB_META['radius'], *(meta['radius'] for meta in FINGER_META))
    points = []
    for digit, radius in zip(DIGITS, radii):
        for segment in (1, 2, 3):
            name = f'{digit}{segment}'
            transform = matrix @ bones[name]
            length = finger_lengths(name)
            for fraction in (0.5, 1.0):
                points.append(transform[:3, 3] + transform[:3, :3] @ (0, -radius, length * fraction))
    return np.asarray(points)


def refine_hand_pose(pose, hand_matrix, side, object_sdf, target_distances=None, *,
                     iterations=16, max_delta=0.5, step=0.12, regularization=0.00002,
                     collision_weight=4.0, distance_falloff=5000.0):
    """Fit a bounded hand pose to signed target distances; return pose and diagnostics.

    SDF receives an (N, 3) world-space array and returns N distances, positive outside.
    Targets correspond exactly to sample_hand_surface; zero means desired surface contact.
    """
    initial, matrix = _inputs(pose, hand_matrix, side)
    if not callable(object_sdf):
        raise ValueError('object_sdf must be callable')
    target = np.zeros(30) if target_distances is None else np.asarray(target_distances, dtype=float)
    if target.shape != (30,) or not np.all(np.isfinite(target)):
        raise ValueError('target_distances must contain 30 finite values')
    if (isinstance(iterations, bool) or not isinstance(iterations, (int, np.integer)) or iterations < 0
            or not all(np.isfinite(v) for v in (max_delta, step, regularization, collision_weight, distance_falloff))
            or max_delta < 0 or step <= 0 or min(regularization, collision_weight, distance_falloff) < 0):
        raise ValueError('invalid optimization parameters')
    weights = np.exp(-distance_falloff * target ** 2)
    if weights.sum() < 1e-12:
        raise ValueError('target distances give negligible profile weights')

    def evaluate(q):
        points = sample_hand_surface(q, matrix, side)
        distances = np.asarray(object_sdf(points), dtype=float)
        if distances.shape != (30,) or not np.all(np.isfinite(distances)):
            raise ValueError('object_sdf must return 30 finite distances')
        profile = float(np.dot(weights, (distances - target) ** 2) / weights.sum())
        penetration = float(np.mean(np.minimum(distances, 0.0) ** 2))
        deviation = float(np.mean((q - initial) ** 2))
        return profile + collision_weight * penetration + regularization * deviation, profile, penetration

    q = initial.copy()
    initial_metrics = evaluate(q)
    best = initial_metrics
    increment = float(step)
    for _ in range(iterations):
        improved = False
        for j in range(21):
            for direction in (-1.0, 1.0):
                candidate = q.copy()
                candidate[j] = np.clip(candidate[j] + direction * increment,
                                       initial[j] - max_delta, initial[j] + max_delta)
                result = evaluate(candidate)
                if result[0] < best[0] - 1e-15:
                    q, best, improved = candidate, result, True
        if not improved:
            increment *= 0.5
    return q, {'initial_loss': initial_metrics[0], 'final_loss': best[0],
               'initial_profile_error': initial_metrics[1], 'final_profile_error': best[1],
               'initial_penetration': initial_metrics[2], 'final_penetration': best[2]}
