# SPDX-License-Identifier: GPL-3.0-or-later
"""Smoke test a local CMU paired capture directory supplied on the command line."""
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver.cmu import load_cmu_motion
from nengine.solver.gnm import REQUIRED


def main(directory):
    clips = [load_cmu_motion(Path(directory) / f'{n}_01.bvh') for n in (18, 19)]
    for clip in clips:
        for t in (0, clip.end / 2, clip.end):
            j = clip.pose(t).all_joints()
            for n in REQUIRED:
                m = j[n]
                assert np.isfinite(m).all()
                np.testing.assert_allclose(m[:3,:3].T @ m[:3,:3], np.eye(3), atol=1e-6)
        assert abs(clip.fps - 30) < 1e-9
        try:
            clip.pose(float('nan'))
        except ValueError:
            pass
        else:
            raise AssertionError('nonfinite frame accepted')
        np.testing.assert_allclose(clip.pose(-1).joints['hips'], clip.pose(0).joints['hips'])
    print('initial pelvis separation:', np.linalg.norm(clips[0].pose(0).joints['hips'][:3,3] - clips[1].pose(0).joints['hips'][:3,3]))


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--') + 1])
