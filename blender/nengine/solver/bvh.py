# SPDX-License-Identifier: MIT
"""Extract a bounded range for Blender's whole-file BVH reader."""
from itertools import islice
from math import ceil, isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np


def read_window(path, start, seconds, *, scale=1., skip_bind=False, hold=False):
    from io_anim_bvh.import_bvh import read_bvh

    if not isfinite(start) or start < 0 or not 0 < seconds <= 120:
        raise ValueError('Choose a nonnegative start and a duration of up to 120 seconds')
    with Path(path).open(encoding='utf-8-sig') as src, TemporaryDirectory() as folder:
        header = []
        for line in islice(src, 1000):
            header.append(line)
            if line.strip() == 'MOTION':
                break
        if not header or header[-1].strip() != 'MOTION':
            raise ValueError('Missing BVH motion header')
        if hold and 'ROOT Z_UP_WORLD_ORIGIN' not in ''.join(header):
            raise ValueError('Expected a Z-up HOLD BVH')
        total = int(src.readline().removeprefix('Frames:').strip())
        dt = float(src.readline().removeprefix('Frame Time:').strip())
        if not 1/1000 <= dt < 1 or start >= total*dt:
            raise ValueError('Invalid BVH timing or start outside recording')
        if hold:
            if not np.isclose(dt, 1/120, atol=1e-6):
                raise ValueError('Expected a 120 Hz HOLD recording')
            dt = 1/120
        # Keep both neighbours of fractional endpoints for interpolation.
        at = int(skip_bind)+start/dt
        first = int(at)
        count = min(total, ceil(at+seconds/dt)+1)-first
        if count < 2:
            raise ValueError('No motion in the requested range')
        window = Path(folder)/'window.bvh'
        channels = sum(int(line.split()[1]) for line in header if line.strip().startswith('CHANNELS'))
        with window.open('x', encoding='utf-8') as dest:
            dest.writelines(header)
            dest.write(f'Frames: {count}\nFrame Time: {dt}\n')
            written = 0
            for line in islice(src, first, first+count):
                values = np.asarray(line.split(), float)
                if len(values) != channels or not np.isfinite(values).all():
                    raise ValueError('Invalid BVH channel data')
                dest.write(line)
                written += 1
            if written != count:
                raise ValueError('Truncated BVH file')
        nodes, _, n = read_bvh(None, str(window), global_scale=scale)
    return nodes, dt, n, at-first
