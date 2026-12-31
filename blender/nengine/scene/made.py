# SPDX-License-Identifier: GPL-3.0-or-later
"""Build inputs and line anchors for scene checks, independent of ownership marks."""
from hashlib import blake2b
import json
from pathlib import Path
import tomllib

from .. import own

with (Path(__file__).parents[1] / 'blender_manifest.toml').open('rb') as manifest:
    VERSION = tomllib.load(manifest)['version']


def fingerprint(value):
    data = json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':'), default=float)
    return blake2b(data.encode(), digest_size=16).hexdigest()


def made(target, what, *, content=None, **sources):
    """Record the source hashes and optional hour on an object or collection."""
    prior = json.loads(target.get('nengine_made', '{}'))
    previous = prior.get('from', {})
    if 'wind' in sources and what == prior.get('what'):
        previous.pop('hour', None)
    record = {'what': what, 'from': {k: v for k, v in (previous | sources).items() if v is not None},
              'engine': VERSION}
    if content is None:
        data = getattr(target, 'data', target)
        action = getattr(getattr(target, 'animation_data', None), 'action', None)
        keys = getattr(data, 'shape_keys', None)
        if keys:
            animation = keys.animation_data
            content = own.digest(data, action, *keys.key_blocks, animation.action if animation else None)
        else:
            content = own.digest(data, action)
    digest = fingerprint((record, content))
    target['nengine_made'] = json.dumps(record, sort_keys=True, allow_nan=False)
    target['nengine_hash'] = digest
    return target


def tied(line, start, end):
    """Both anchors are (object, local XYZ[, pose bone name])."""
    def anchor(end, target, at, bone=''):
        if len(at) != 3 or (bone and (not target.pose or bone not in target.pose.bones)):
            raise ValueError('Give local XYZ and an existing bone when tying a line')
        return dict(end=end, to=target.name, bone=bone, at=list(map(float, at)))

    line['nengine_tied'] = json.dumps([anchor('start', *start), anchor('end', *end)], allow_nan=False)
    return line
