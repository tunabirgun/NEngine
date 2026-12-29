# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline motion catalogue shared by the sidebar and Python API."""
from functools import lru_cache
import json
from math import isfinite
from pathlib import Path

import bpy

from ..solver.cmu import handshake_pair, load_cmu_motion
from ..solver.hold import load_hold_motion
from ..solver.dimos import load_joint_motion, load_waypoint_walk
from ..solver.movements import labels
from .activities import GROUPS
from .gnm import _new_actors, bake_gnm_body


@lru_cache(maxsize=2)
def _read(path, modified):
    rows = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(rows, list):
        raise ValueError('Expected a list of motion records')
    table = {}
    for row in rows:
        if not isinstance(row, dict) or not all(isinstance(row.get(k), str) and row[k]
                                               for k in ('id', 'source', 'title', 'category', 'file')):
            raise ValueError('Incomplete motion record')
        if row['source'] not in ('CMU', 'HOLD') or row['id'] in table:
            raise ValueError('Unknown source or duplicate motion key')
        table[row['id']] = row
    return table


def _catalogue(folder):
    root = Path(bpy.path.abspath(str(folder))).resolve()
    path = root/'motions.json'
    dimos = root/'DIMOS'
    if not dimos.is_dir():
        return root, _read(path, path.stat().st_mtime_ns)
    table = _read(path, path.stat().st_mtime_ns).copy() if path.exists() else {}
    for file in sorted(dimos.iterdir()):
        if file.suffix.lower() not in ('.npy', '.npz') or not file.is_file():
            continue
        key = 'DIMOS:'+file.name
        table[key] = dict(id=key, title=file.stem.replace('_', ' '), source='DIMOS',
                          category='Indoor motion', file=file.relative_to(root).as_posix())
    return root, table


def search_motions(folder=None, query='', category='', movement=''):
    """Search local takes and built-in activities by words, category, provider or ID."""
    words = query.casefold().split()
    category = category.strip().casefold()
    rows = [dict(id='NEngine:'+key, title=title, source='NEngine', category=group)
            for group, actions in GROUPS.items() for key, title in actions.items()]
    if folder:
        rows.extend(_catalogue(folder)[1].values())
    result = []
    for row in rows:
        if category not in row['category'].casefold():
            continue
        actions = labels(row['title'])
        if movement and movement.casefold() not in actions.casefold():
            continue
        searchable = ' '.join((row['title'], row['id'], row['category'], row.get('tags', ''), actions)).casefold()
        if all(word in searchable for word in words):
            result.append(row.copy())
    return result


class _Excerpt:
    def __init__(self, clip, start, seconds, fps=None):
        self.clip, self.fps = clip, fps or clip.fps
        self.offset = start*clip.fps
        self.end = min((clip.end-self.offset)/clip.fps, seconds)*self.fps
        if self.end <= 0:
            raise ValueError('Start is past the end of the recording')

    def pose(self, frame):
        return self.clip.pose(self.offset+frame*self.clip.fps/self.fps)


def _recording(root, row, fps, start, seconds, *, flat_floor=True):
    path = (root/row['file']).resolve()
    if not path.is_relative_to(root):
        raise ValueError('Recording must be inside the motion library')
    if row['source'] == 'DIMOS':
        import numpy as np
        if not isfinite(start) or start < 0 or not 0 < seconds <= 120:
            raise ValueError('Invalid DIMOS excerpt')
        route = path.suffix.lower() == '.npy'
        if not route:
            with np.load(path, allow_pickle=False) as archive:
                route = 'wpath' in archive.files and 'joints' not in archive.files
        clip = load_waypoint_walk(path) if route else load_joint_motion(path)
        return _Excerpt(clip, start, seconds, fps)
    if path.suffix.casefold() != '.bvh':
        raise ValueError('Expected a BVH inside the motion library')
    loader = load_hold_motion if row['source'] == 'HOLD' else load_cmu_motion
    return loader(path, fps=fps, start=start, seconds=seconds, flat_floor=flat_floor)


def add_motion_sequence(folder, entries, *, blend=.45, stabilize_feet=True, flat_floor=True, **appearance):
    """Bake a single actor from (recording ID, start seconds, duration seconds) entries."""
    from ..solver.sequence import MotionSequence
    entries = list(entries)
    if len(entries) < 2 or sum(seconds for _, _, seconds in entries) > 120:
        raise ValueError('Queue two or more excerpts totalling up to 120 seconds')
    root, table = _catalogue(folder)
    scene = bpy.context.scene
    fps = min(60., scene.render.fps/scene.render.fps_base)
    clips = [_recording(root, table[key], fps, start, seconds, flat_floor=flat_floor)
             for key, start, seconds in entries]
    plan = MotionSequence(clips, blend=blend, flat_floor=flat_floor)
    anchor = plan.pose(0).joints['hips'][:3, 3]
    scale = (appearance.get('height') or 1.72)/1.72
    cursor = scene.cursor.location
    location = (cursor.x-scale*anchor[0], cursor.y+scale*anchor[2], cursor.z)
    rig = bake_gnm_body(root/'gnm_body.npz', plan, location=location, start=scene.frame_current,
                        stabilize_feet=stabilize_feet and flat_floor, flat_floor=flat_floor, **appearance)
    rig.name = 'Motion sequence'
    rig['ne_clips'] = json.dumps(entries)
    rig['ne_blend_frames'] = [scene.frame_current+t*scene.render.fps/scene.render.fps_base/fps
                              for join in plan.joins for t in join]
    return rig


def add_motion(folder, key, *, start=0., seconds=5., paired=True, stabilize_feet=True, flat_floor=True,
               free_wrists=True, **appearance):
    """Place a recorded performance at the cursor. Preserve the relative positions of partners."""
    if not isfinite(start) or start < 0 or not 0 < seconds <= 120:
        raise ValueError('Choose a nonnegative start and a duration of up to 120 seconds')
    root, table = _catalogue(folder)
    entry = table[key]
    keys = [key]
    if paired and entry.get('partner'):
        keys.append(entry['partner'])
    plans = []
    greeting = set(keys) == {'CMU:18_01', 'CMU:19_01'}
    rate = bpy.context.scene.render
    fps = min(60., rate.fps/rate.fps_base)
    for k in keys:
        row = table[k]
        # The short greeting needs both original clocks for the contact cues.
        plan = _recording(root, row, fps, 0. if greeting else start, None if greeting else seconds,
                          flat_floor=flat_floor)
        plans.append(plan)
    if greeting:
        plans = handshake_pair(*plans)
        plans = [_Excerpt(p, start, seconds) for p in plans]
    if len(plans) == 2:
        stop = min(p.end for p in plans)
        for p in plans:
            p.end = stop
    for k in ('hat', 'face'):
        if appearance.get(k) == 'none':
            appearance[k] = None
    anchor = sum(p.pose(0).joints['hips'][:3, 3] for p in plans)/len(plans)
    scale = (appearance.get('height') or 1.72)/1.72
    cursor = bpy.context.scene.cursor.location
    # DIMOS exports refer to objects in an existing Z-up scene.
    location = None if entry['source'] == 'DIMOS' else (cursor.x-scale*anchor[0], cursor.y+scale*anchor[2], cursor.z)
    with _new_actors() as actors:
        for i, plan in enumerate(plans):
            look = dict(appearance)
            if i:
                look.update(outfit='crew' if look.get('outfit') != 'crew' else 'knit',
                            hair='brushedBack', face=None, glasses=False, hat=None)
            actor = bake_gnm_body(root/'gnm_body.npz', plan, location=location,
                                  free_wrists=free_wrists and len(plans) == 1,
                                  stabilize_feet=stabilize_feet and flat_floor,
                                  start=bpy.context.scene.frame_current, flat_floor=flat_floor, **look)
            actor.name = keys[i]+' '+table[keys[i]]['title']
            actors.append(actor)
    return tuple(actors)


def add_stair_walk(folder, *, steps=5, descending=False, rise=.16, tread=.30, **appearance):
    """Build stairs and animate a dressed walker using the same surface in metres."""
    from ..solver.terrain import TerrainSurface, TerrainWalk
    from .rig import material, object_in

    if type(steps) is not int or not 2 <= steps <= 16 or not .10 <= rise <= .19 or not .27 <= tread <= .40:
        raise ValueError('Choose 2–16 steps, rise 0.10–0.19 m and tread 0.27–0.40 m')
    model = Path(bpy.path.abspath(str(folder)))/'gnm_body.npz'
    scale = (appearance.get('height') or 1.72)/1.72
    edges = [1.+i*tread for i in range(steps)]
    levels = [i*rise for i in range(steps+1)]
    if descending:
        levels.reverse()

    def height(x, z):
        return levels[sum(z*scale >= edge for edge in edges)]/scale

    end = edges[-1]+1.25
    walk = TerrainWalk(distance=end/scale, surface=TerrainSurface.from_height_fn(height))
    scene = bpy.context.scene
    anchor = scene.cursor.location.copy()
    rig = bake_gnm_body(model, walk, location=anchor, start=scene.frame_current, flat_floor=False, **appearance)
    rig.name = 'Descend stairs' if descending else 'Climb stairs'
    vertices, faces = [], []
    for front, back, top in zip([-.45]+edges, edges+[end+.45], levels, strict=True):
        n = len(vertices)
        vertices.extend((x, -z, h) for h in (-.12, top)
                        for x, z in ((-.65, back), (.65, back), (.65, front), (-.65, front)))
        faces.extend(tuple(n+k for k in quad) for quad in (
            (3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)))
    mesh = bpy.data.meshes.new('Steps and landings')
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(material('Limestone', (.57, .49, .38), .85))
    stairs = object_in(bpy.context.collection, 'Staircase', mesh)
    stairs.location = anchor
    bevel = stairs.modifiers.new('Tread edges', 'BEVEL')
    bevel.width, bevel.segments = .004, 2
    return rig, stairs
