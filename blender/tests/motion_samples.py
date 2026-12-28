# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- LIBRARY [SEED]. Check a random interval in every recording."""
from pathlib import Path
from random import Random
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.solver.footplant import stabilize_contacts

args = sys.argv[sys.argv.index('--')+1:]
root = Path(args[0])
seed = int(args[1]) if len(args) > 1 else 3041
rng = Random(seed)
rows = {r['id']: r for r in api.search_motions(root) if r['source'] in ('CMU', 'HOLD')}
assert rows
for key, row in rows.items():
    if 'partner' in row:
        assert rows[row['partner']]['partner'] == key
    load = api.load_hold_motion if row['source'] == 'HOLD' else api.load_cmu_motion
    start = rng.uniform(0., max(0., row['seconds']-.15))
    take = load(root/row['file'], start=start, seconds=.1)
    for t in (0., take.end*.5, take.end):
        pose = take.pose(t)
        assert np.isfinite(np.stack(list(pose.joints.values()))).all(), (key, start)
        assert pose.feet[:, :, 1].min() >= -1e-6, (key, start)
print('Sampled', len(rows), 'recordings with seed', seed)

# Measure drift only for markers near the floor moving under 0.15 m/s before cleanup.
for name in ('77_30', '75_07', '137_10', '85_06', '94_04', '28_08', '14_27',
             '21_13', '20_13', '18_01', '19_01'):
    row = rows['CMU:'+name]
    take = api.load_cmu_motion(root/row['file'], start=row['seconds']/2-1, seconds=2.)
    poses = [take.pose(t) for t in range(61)]
    samples = [p.all_joints() for p in poses]
    pts = np.stack([p.feet for p in poses])
    original = np.stack([[j['ankle'+side][:3, 3] for side in 'RL'] for j in samples])
    stabilize_contacts(samples, take.fps)
    delta = np.stack([[j['ankle'+side][:3, 3] for side in 'RL'] for j in samples])-original
    assert np.max(np.linalg.norm(delta, axis=-1)) <= .022
    slow = np.linalg.norm(np.diff(pts, axis=0), axis=-1)*take.fps < .15
    mask = (pts[1:, :, :, 1] < .012) & (pts[:-1, :, :, 1] < .012) & slow

    def drift(points):
        movement = np.diff(points[:, :, :, ::2], axis=0)
        return np.linalg.norm(movement, axis=-1)[mask].mean()

    assert mask.any() and drift(pts+delta[:, :, None, :]) < drift(pts), name
print('Foot contact checks passed')
