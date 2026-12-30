# SPDX-License-Identifier: GPL-3.0-or-later
"""Trouser legs lie all around over the shaft of a boot, or all inside a knee-high one.
blender --background --factory-startup --python tests/trousers_over_shoes.py -- /path/to/gnm_body.npz"""
import sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from mathutils.bvhtree import BVHTree
from nengine.scene import garments as G
from nengine.scene.dresser import _outside, _over_shoes, measures
from nengine.scene.tailor import Table
from nengine.solver import Walk
from nengine.solver.person import Person

argv = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else sys.argv[1:]
if not argv:
    raise SystemExit('Pass gnm_body.npz or the body library directory containing it')
src = Path(argv[0])
body = src if src.is_file() else src/'gnm_body.npz'
reference = Walk(distance=5, pace=1.2, seed=1).pose(0).all_joints()


def inside(q, shoes, top):
    """Share of the points of the cloth beside the shaft that lie within the shoe, and the deepest in metres."""
    f = shoes.f[_outside(shoes.p, shoes.f)]; tree = BVHTree.FromPolygons(shoes.p.tolist(), f.tolist()); low = shoes.p[:, 1].min()+.09; d = []
    for v in q.p[(q.p[:, 1] < top) & (q.p[:, 1] > low)]:
        at, n, *_ = tree.find_nearest(v.tolist(), .05)
        if at is not None: d.append(float((v-np.array(at))@np.array(n)))
    d = np.array(d); return float((d < -.0015).mean()), float(max(0., -d.min()))


for sex, cut, shoe in (('f', 'slim', 'ankleboot'), ('m', 'slim', 'workBoot'), ('m', 'wide', 'chelsea'), ('f', 'slim', 'longBoot')):
    P = Person(body, reference, measures=measures(sex, 0.)); P.anchor(reference); t = Table(P); shoes = G.shoe_parts(t, shoe); q = G.trousers(t, (.1, .15, .3), leg=.011 if cut == 'slim' else .03); top = shoes.p[:, 1].max()-(.03 if shoe == 'longBoot' else 0.); before = inside(q, shoes, top); q = _over_shoes(q, shoes, shoes.p[:, 1].min()); after = inside(q, shoes, top); print(f'{shoe}: inside {before[0]:.0%} before, {after[0]:.1%} after, deepest {after[1]*1000:.1f} mm')
    if shoe == 'longBoot': assert after[0] > .97, 'the trousers must stand in a knee-high boot'
    else: assert after[0] < .03 and after[1] < .006, 'the hem cuts through the shaft'
print('TROUSERS OVER SHOES OK')
