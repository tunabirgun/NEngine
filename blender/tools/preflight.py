# SPDX-License-Identifier: GPL-3.0-or-later
"""Pre-render checks using Blender's evaluated geometry and BVHTree, and NumPy corrcoef."""
import argparse
from contextlib import redirect_stdout
from importlib import import_module
from collections import Counter, defaultdict
import json
from math import dist
from pathlib import Path
import re
import sys
from time import time
import tomllib

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parent))
sys.path.insert(0, str(HERE))
from nengine import crew
from nengine.checks.contacts import GEOMETRY_ERRORS, nearby_pairs, surfaces
from nengine.checks.motion import _render_members
from nengine.scene.render_speed import _transparent_materials
from people_cloth_check import BodyClothProbe
from popping_check import run_popping_check

VERSION = tomllib.loads((HERE.parent / 'nengine/blender_manifest.toml').read_text())['version']
LINE = re.compile(r'\b(lead|leash|rope|line|mooring|cable|strap|tether|cord)\b', re.I)
WIND = re.compile(r'\b(smoke|flags?|leaves|awning|steam)\b', re.I)
LEVELS = ('faults', 'notes', 'excluded', 'unmeasured')

class Report:
    def __init__(self):
        self.rows, self.frame = {level: {} for level in LEVELS}, None

    def add(self, level, why, name, value=0, unit=''):
        self.extend(level, f'{why} | {name}', self.frame, self.frame, self.frame, 1, value, unit)

    def extend(self, level, key, first, last, frame, frames, value, unit):
        row = self.rows[level].setdefault(key, dict(key=key, frame=frame, first=first, last=None, frames=0, value=0., unit=unit))
        if last is not None and row['last'] != last: row.update(last=last, frames=row['frames']+frames)
        if value > row['value']: row.update(value=float(value), frame=frame)

def traces(scene, report):
    sources, kinds = defaultdict(lambda: defaultdict(list)), {}
    collections = {scene.collection, *scene.collection.children_recursive}
    while more := {o.instance_collection for c in collections for o in c.objects if o.instance_collection} - collections:
        collections.update(more, *(c.children_recursive for c in more))
    objects = {o for c in collections for o in c.objects}
    for item in sorted((o for o in collections | objects | {scene} if 'nengine_made' in o), key=lambda o: o.name_full):
        try:
            record = json.loads(item['nengine_made'])
            version, inputs = record['engine'], record['from']
            if not all(isinstance(x, str) and x for x in (record['what'], version, *inputs.values())):
                raise ValueError
            kinds[item] = record['what'].lower()
            if version != VERSION:
                report.add('faults', f'engine {version} differs from {VERSION}', item.name)
            for key, digest in inputs.items(): sources[key][digest].append(item)
        except (KeyError, TypeError, ValueError, AttributeError):
            report.add('faults', 'invalid nengine_made', item.name)
    if not kinds: report.add('unmeasured', 'no build traces', scene.name)
    else:
        for obj in objects - kinds.keys() - {o for c in collections if c in kinds for o in c.all_objects}:
            if obj.type in {'MESH', 'CURVE'}: report.add('unmeasured', 'no part trace', obj.name)
    for key, variants in sources.items():
        authority = next((d for d, users in variants.items() if scene in users), None)
        authority = authority or next((d for d, users in variants.items() if any(kinds[o] == key for o in users)), None)
        if len(variants) == 1 and not authority: report.add('unmeasured', 'no current source for', key)
        for digest in variants.keys() - {authority} if len(variants) > 1 else ():
            for obj in variants[digest]:
                report.add('faults', f'conflicting {key} source', obj.name)
    return kinds

def endpoints(obj):
    if obj.type == 'CURVE' and len(obj.data.splines) == 1:
        s = obj.data.splines[0]
        points = s.bezier_points if s.type == 'BEZIER' else s.points
        if not s.use_cyclic_u and len(points) >= 2:
            return [obj.matrix_world @ p.co.to_3d() for p in (points[0], points[-1])]
    m = obj.data
    indices = obj.original.get('nengine_ends')
    if indices is None and m.polygons:
        from nengine.checks.geometry import _find_open_rims
        rims, _ = _find_open_rims(np.array([t.vertices[:] for t in m.loop_triangles]))
    else:
        degree = Counter(i for e in m.edges for i in e.vertices) if indices is None else {}
        rims = [[i] for i in (indices if indices is not None else (v for v in degree if degree[v] == 1))]
    if len(rims) != 2: raise ValueError('need two endpoints')
    return [obj.matrix_world @ (sum((m.vertices[i].co for i in r), Vector())/len(r)) for r in rims]

def ties(scene, line, graph, report, tolerance, animals, group):
    try:
        if group:
            hands = [line.parent.matrix_world @ b.head for b in line.parent.pose.bones if b.name.endswith('_hand')]
            pts = [line.matrix_world @ line.data.vertices[i].co for i in group]
            last = max(pts, key=lambda p: min((p-h).length for h in hands))
            nearest = min(animals, key=lambda a: (Vector(a.centre)-last).length)
            gap = nearest.tree.find_nearest(last)[3]
            if gap > .25: report.add('faults', 'detached lead', line.name, gap*1000, 'mm')
            return
        rows = json.loads(line.original['nengine_tied'])
        if len(rows) == 1 and 'hand' in rows[0].get('bone', '').lower():
            points = [line.matrix_world.translation]*2
        elif len(rows) == 2 and {r['end'] for r in rows} == {'start', 'end'}:
            points = endpoints(line)
        else: raise ValueError('need start and end')
        for row in rows:
            end, target = row['end'], scene.objects[row['to']].evaluated_get(graph)
            at = Vector(row['at'])
            local = target.pose.bones[row['bone']].matrix @ at if row.get('bone') else at
            gap = (points[int(end == 'end')] - target.matrix_world @ local).length
            if not np.isfinite(gap): raise ValueError
            if gap > tolerance:
                report.add('faults', f'detached {end}', f'{line.name} / {target.name}', gap*1000, 'mm')
            if len(rows) == 2 and any(a.object == target for a in animals):
                source, start = rows[1-rows.index(row)]['to'], points[int(end == 'start')]
                nearest = min(animals, key=lambda a: (Vector(a.centre)-start).length)
                if nearest.object != target or target.original.get('nengine_owner', source) != source:
                    report.add('faults', 'wrong lead target', line.name)
    except GEOMETRY_ERRORS as exc:
        report.add('faults', f'invalid tie ({exc})', line.name)

def afloat(obj, sea, graph, report, tolerance):
    fitted = obj.original.get('nengine_float_target')  # The sea, or a plane laid over it for a whole hull.
    if sea is None or (fitted and sea.original not in (fitted, fitted.get('nengine_sea'))):
        return report.add('unmeasured', 'need one evaluated sea', obj.name)
    if fitted: sea = fitted.evaluated_get(graph)
    pos, inv = obj.matrix_world.translation, sea.matrix_world.inverted()
    z = max((sea.matrix_world @ Vector(p)).z for p in sea.bound_box) + 1
    hit, point, _, _ = sea.ray_cast(inv @ Vector((pos.x, pos.y, z)), inv.to_3x3() @ Vector((0, 0, -1)))
    if not hit: return report.add('faults' if fitted else 'unmeasured', 'outside sea mesh', obj.name)
    level = (sea.matrix_world @ point).z
    error = pos.z - float(obj.original.get('nengine_float', 0.)) - level
    if not np.isfinite(error): raise ValueError('non-finite waterline')
    if abs(error) > tolerance:
        report.add('faults', 'above wave' if error > 0 else 'below wave', obj.name, abs(error)*1000, 'mm')
    if obj.type == 'MESH' and max((obj.matrix_world @ Vector(p)).z for p in obj.bound_box) < level:
        report.add('faults', 'submerged', obj.name)

def wind(scene, obj, graph, report, kind):
    def direction(node):
        v = Vector((*node['nengine_wind'][:2], 0.))
        if not v.length or not np.isfinite(v).all(): raise ValueError('invalid horizontal wind')
        return v.normalized()

    mean = direction(scene)
    if direction(obj.original).dot(mean) < 0: report.add('faults', 'opposes wind data', obj.name)
    points = obj.original.get('nengine_wind_points')
    if not points:
        if kind not in ('awning', 'tree', 'hair', 'washing', 'leaf', 'foliage'):  # These show no heading.
            report.add('unmeasured', 'no wind points', obj.name)
        return
    a, b = (obj.matrix_world @ (sum((obj.data.vertices[i].co for i in part), Vector())/len(part))
            for part in (points[:len(points)//2], points[len(points)//2:]))
    if (b-a).length < 1e-6: raise ValueError('coincident wind points')
    if (b-a).dot(mean) < -.1*(b-a).length:
        report.add('faults', 'geometry opposes wind', obj.name)
    cam, r = scene.camera.evaluated_get(graph), scene.render
    base, tip, expected = [world_to_camera_view(scene, cam, p) for p in (a, b, a+mean)]
    scale = np.array([r.resolution_x*r.pixel_aspect_x, r.resolution_y*r.pixel_aspect_y])
    if min(base.z, tip.z, expected.z) <= 0 or (expected-base).to_2d().length < 1e-6:
        report.add('unmeasured', 'wind projection ambiguous', obj.name)
    elif np.dot(s := scale*(tip-base)[:2], e := scale*(expected-base)[:2]) < -.1*np.linalg.norm(s)*np.linalg.norm(e):
        report.add('faults', 'opposes wind on camera', obj.name)

def shadows(scene, obj, report):
    data = obj.data
    if (scene.render.engine == 'BLENDER_EEVEE' and scene.eevee.use_shadows and data.use_shadow
            and data.energy > 0 and data.type != 'SUN' and (data.type == 'AREA' or data.shadow_soft_size > 0)):
        if not data.use_shadow_jitter or data.shadow_filter_radius < 2 or scene.eevee.taa_render_samples < 16:
            report.add('notes', 'soft shadow speckle risk', obj.name)

def actor(obj):
    if obj.type == 'ARMATURE' or any(obj.get(k) for k in ('nengine_actor','ne_body','ne_animal','ne_actor','ne_person','ne_gnm_body')):
        return obj.find_armature() or obj
    return obj.find_armature() or (actor(obj.parent) if obj.parent else False)

def crowd(tracks, start, end, fps, report, seconds):
    count, full = max(4, min(end-start+1, round(seconds*fps))), end-start+1 >= round(seconds*fps)
    if not full: report.add('unmeasured', 'shorter than stillness window', f'{seconds:g} s')
    last = end-count+1
    for f in sorted({*range(start, last+1, count//3), last}):
        report.frame = f
        signals = []
        for name, track in tracks.items():
            if not all(i in track for i in range(f, f+count)): continue
            p = np.array([track[i] for i in range(f, f+count)])
            body = p[:, 3:-3] if p.shape[1] > 3 else p
            if full and np.ptp(body, axis=0).max() < .008:
                report.add('faults', 'frozen', name, seconds, 's')
            if body.shape[1] >= 6 and not p[:, -3].any() and np.ptp(body[:, :6], 0).max() < .12 and np.ptp(p[:, -2:], 0).max() > .2:
                report.add('faults', 'sliding feet', name)
            speed = np.diff(body, axis=0)
            if full and speed.std(0).max() > .0001:
                signals.append((name, p[:, :3].mean(0), speed[:, speed.std(0).argmax()]))
        if len(signals) > 1:
            names, centres, waves = zip(*signals)
            for i, j in zip(*np.where(np.triu(np.corrcoef(waves) > .97, 1))):
                if dist(centres[i], centres[j]) < 5:
                    report.add('faults', 'crowd in step', f'{names[i]} / {names[j]}')

class View:
    def __init__(self, scene, graph, items, report):
        self.eye, self.items = None, items
        if scene.camera:
            cam, r = scene.camera.evaluated_get(graph), scene.render
            self.eye = np.array(cam.matrix_world.translation)
            m = cam.calc_matrix_camera(graph, x=r.resolution_x, y=r.resolution_y, scale_x=r.pixel_aspect_x, scale_y=r.pixel_aspect_y)
            self.p = np.array(m @ cam.matrix_world.inverted_safe())
            self.focus = abs(m[1][1])*r.resolution_y*r.resolution_percentage/200
            omitted = {s for s in items if s.owner and self.pixels(s.centre, s.radius*2, s.radius) < 10}
            for s in omitted: report.add('excluded', 'actor off camera or below 10 px', s.label)
            self.items = items = [s for s in items if s not in omitted]
        self.lo, self.hi = (np.array([getattr(s, k) for s in items]) for k in ('lo', 'hi'))

    def pixels(self, at, length, radius=0):
        if self.eye is None: return None
        x, y, z, d = self.p @ (*at, 1.)
        if d+radius <= 0 or max(abs(x), abs(y), abs(z)) > d+radius*(1+np.abs(self.p[:3,:3]).max()*2):
            return 0.
        return float(length*self.focus/max(.01, d-radius*np.linalg.norm(self.p[3, :3])))

    def visible(self, points, *own):
        if self.eye is None: return True
        for pt in points[::max(1, len(points)//12)]:
            d = pt-self.eye
            inv = 1/np.where(d == 0, 1e-12, d)
            a, b = (self.lo-self.eye)*inv, (self.hi-self.eye)*inv
            near, far = np.minimum(a, b).max(1), np.maximum(a, b).min(1)
            candidates = (self.items[j] for j in np.flatnonzero((near <= far) & (far > 0) & (near < 1)))
            if self.pixels(pt, 1.) and not any(s not in own and s.tree and s.tree.ray_cast(
                    self.eye, d, np.linalg.norm(d)-.02)[0] is not None and not transparent(s.object) for s in candidates):
                return True
        return False

def transparent(obj):
    materials = {m.material for m in obj.material_slots if m.material}
    return materials and materials == _transparent_materials(materials)

def bodies_cut(a, b, overlap):
    """Whether two people cut each other beyond linked arms. Arms may press, bodies may touch over 12 cm and hems brush over 35."""
    sides = []
    for s, faces in zip((a, b), np.asarray(overlap).T):
        names, kinds = [g.name for g in s.object.vertex_groups], {}
        for f in np.unique(faces):
            groups = (s.object.data.vertices[i].groups for i in s.mesh[1][f])
            part = ' '.join(names[max(g, key=lambda w: w.weight).group] for g in groups if len(g))
            kinds[f] = 0 if re.search('hand|elbow|arm|finger|thumb|wrist', part) else 1 if 'hem' in part else 2
        sides.append(np.array([kinds[f] for f in faces]))
    least = np.minimum(*sides)
    for kind, limit in ((2, .12), (1, .35)):
        if not (least == kind).any(): continue
        p, q = (s.points(np.unique(f)) for s, f in zip((a, b), np.asarray(overlap)[least == kind].T))
        if np.linalg.norm(np.minimum(p.max(0), q.max(0)) - np.maximum(p.min(0), q.min(0))) > limit: return True
    return False

def contacts(view, report):
    for a, b in nearby_pairs(view.items):
        pair = f'{a.label} / {b.label}'
        try:
            if a.owner == b.owner and a.label == a.object.name and b.label == b.object.name:
                report.add('excluded', 'same actor', pair)
                continue
            enclosed = (b.lo <= a.lo).all() and (a.hi <= b.hi).all()
            if not enclosed and b.tree:
                point, gap = b.clearance.get(a.label, (a.centre, 0.))
                if gap > a.radius and dist(point, a.centre)+a.radius < gap: continue
                if b.tree.find_nearest(a.centre, a.radius+.25)[0] is None:
                    b.clearance[a.label] = (a.centre, a.radius+.25)
                    continue
            if not a.tree or not b.tree:
                report.add('excluded', 'no evaluated faces', pair)
                continue
            overlap = a.tree.overlap(b.tree)
            note = ''
            if overlap:
                x, y = (s.points(np.unique(i)) for s, i in zip((a, b), np.asarray(overlap).T))
                lo, hi = np.maximum(x.min(0), y.min(0)), np.minimum(x.max(0), y.max(0))
                depth = min((x.max(0)-y.min(0)).min(), (y.max(0)-x.min(0)).min())
                if not b.owner and (view.pixels(a.centre, np.linalg.norm(hi-lo)) or 0) >= 9:
                    v = a.mesh[0]
                    patch = v[((v >= lo-.12) & (v <= hi+.12)).all(1)]
                    depth = max((d for p in patch for q, n, _, d in [b.tree.find_nearest(p)]
                                 if (Vector(p)-q).dot(n) < 0 and (b.tree.ray_cast(p, -n, 1.)[1] or n).dot(n) < 0), default=depth)
                declared = any(b.object.original.get(k) for k in ('ne_ground','ne_floor','ne_seat','nengine_tied'))
                if not b.owner and abs(hi[2]-getattr(a, 'seat', -1e10)) < .05 and depth < .04:
                    note = 'declared contact' if declared else 'level seat'
                elif (b.owner and all(any('hand' in s.object.vertex_groups[w.group].name for i in np.unique(s.mesh[1][idx])
                                          for w in s.object.data.vertices[i].groups) for s, idx in zip((a, b), np.asarray(overlap).T))
                      and not bodies_cut(a, b, overlap)):
                    note = 'linked hands'
                elif depth < .003 or (depth < .035 and declared) or (view.pixels(a.centre, depth) or 10) < 4:
                    note = 'declared contact' if declared or hi[2] < getattr(a, 'foot', -1e10)+.1 else 'shallow contact'
                elif any(not o.visible_shadow and transparent(o) for o in (a.object, b.object)):
                    note = 'transparent effect'
                reason = 'actors intersect' if b.owner else 'actor intersects solid'
                points = x.reshape(-1, 3, 3).mean(1).clip(lo, hi)
            else:
                inner = b if a.contains(b) else a if enclosed and b.contains(a) else None
                if not inner: continue
                lo, hi, points, reason = inner.lo, inner.hi, inner.mesh[0], 'contained mesh'
            span = np.linalg.norm(hi-lo)
            size = view.pixels((lo+hi)*.5, span, span*.5)
            if size is not None and size < 10: note = 'small or off camera'
            if not note and not view.visible(points, a, b): note = 'occluded'
            report.add('notes' if note else 'faults', note or reason, pair, size or 0, 'px' if size else '')
        except GEOMETRY_ERRORS as error:
            report.add('unmeasured', f'geometry unavailable ({error})', pair)

def people(view, graph, report, probes, tracks):
    for a in view.items:
        if not a.owner or a.object.type != 'MESH': continue
        obj = a.object.original
        try:
            name = a.label.removesuffix(obj.name) + a.owner.name
            rig = a.owner.evaluated_get(graph)
            bones = rig.pose.bones if rig.type == 'ARMATURE' else {}
            keys = ('hips', 'left_foot', 'right_foot', 'left_knee', 'right_knee', 'head', 'left_hand', 'right_hand')
            if all(k in bones for k in keys[:5]):
                world = Matrix(a.matrix_world) @ a.object.matrix_world.inverted_safe() @ rig.matrix_world
                local = [bones[k].head for k in keys if k in bones]
                hip, left, right, k1, k2 = [world @ p for p in local[:5]]
                foot = min(left, right, key=lambda p: p.z)
                seat = hip.z-(k1.z+k2.z)*.5 <= .22 and hip.z-foot.z > .32
                origin = hip if seat else foot
                use = ((view.lo <= origin) & (view.hi >= np.array(origin)-(0, 0, 1))).all(1)
                hits = (s.tree.ray_cast(origin+Vector((x, y, 0)), (0, 0, -1), 1)
                        for s in (view.items[i] for i in np.flatnonzero(use)) if not s.owner and s.tree
                        for x, y in ((0, 0), (.06, 0), (-.06, 0), (0, .06), (0, -.06)))
                a.foot = foot.z
                gap = min((d for _, n, _, d in hits if n and abs(n.z) > .8), default=None)
                a.seat = hip.z-gap if seat and gap and .03 < gap < .2 else -1e10
                travel = (rig.matrix_world @ local[0])[:2]  # Ignore motion of the enclosing instance.
                tracks[name][str(report.frame)] = [*hip, *(x for p in local[1:] for x in p-local[0]), int(seat), *travel]
                if gap is None: report.add('unmeasured', 'no support below body', a.label)
                elif gap > (.2 if seat else .24) and view.visible([np.array(origin)], a):
                    report.add('faults', 'above seat' if seat else 'floating', a.label, gap*1000, 'mm')
            else: tracks[name][str(report.frame)] = a.centre.tolist()
            if not probes.get('full'): continue
            if 'layer' not in obj.data.attributes and 'part' not in obj.data.attributes:
                report.add('unmeasured', 'no garment layers', a.label)
                continue
            if obj not in probes: probes[obj] = BodyClothProbe(obj, legs_only=True)
            probe = probes[obj]
            if probe.short_layers: report.add('excluded', 'ankle or waist layers', a.label)
            if not probe.under: report.add('excluded', 'no covered leg vertices', a.label)
            else:
                p = a.mesh[0]
                reliable, gap, i = probe.leg_gap(p, view.eye, a.__dict__.get('tree'))
                if gap:
                    size = view.pixels(p[i], gap)
                    block = reliable and size and size >= 5 and view.visible([p[i]], a)
                    report.add('faults' if block else 'notes', 'leg outside garment', a.label, size or 0, 'px')
        except GEOMETRY_ERRORS as error:
            report.add('unmeasured', f'actor geometry unavailable ({error})', a.label)

def units(first, last, size=48, **settings):
    if size < 1 or last < first: raise ValueError('Expected an ordered range and positive unit size')
    return [dict(start=i, end=min(i+size-1, last), span=[first, last], **settings)
            for i in range(first, last+1, size)]

def work(unit):
    scene = bpy.context.scene
    first, last, quick = unit['start'], unit['end'], unit.get('quick', False)
    tie_m, wave_m = unit.get('tie_m', .03), unit.get('wave_m', .05)
    if first > last or not all(x > 0 and np.isfinite(x) for x in (tie_m, wave_m, unit.get('still_s', 3.))):
        raise ValueError('Expected ordered frames and positive tolerances')
    saved, sub = scene.frame_current, scene.frame_subframe
    bpy.context.view_layer.update()
    members, viewport = (_render_members(bpy.context.view_layer, viewport=k) for k in (False, True))
    report = Report()
    kinds = traces(scene, report)
    roles, jobs, seas, cache, moving = {}, [], [], {}, set()
    probes, tracks, inventory, loose = {'full': not quick}, defaultdict(dict), {}, defaultdict(list)
    for obj in scene.objects:
        if obj not in members:
            report.add('excluded', 'collection disabled for render', obj.name)
            continue
        if obj.type in {'CURVES', 'POINTCLOUD', 'VOLUME', 'GREASEPENCIL'}:
            report.add('unmeasured', f'no solid surface for {obj.type}', obj.name)
        if any(m.show_render != m.show_viewport for m in obj.modifiers):
            report.add('unmeasured', 'different render modifiers', obj.name)
        label = f"{kinds.get(obj, '')} {obj.name}".replace('_', ' ')
        if obj.type == 'MESH' and (obj.get('nengine_sea') or kinds.get(obj) == 'sea'):
            seas.append(obj)
        width, length = sorted(obj.dimensions)[1:] if obj.type == 'MESH' else (0, 0)
        group = obj.vertex_groups.get('lead') if obj.type == 'MESH' else None
        tied = 'nengine_tied' in obj
        if not tied and (group or LINE.search(label) or length > 20*width or obj.type == 'CURVE' or
                         (obj.type == 'MESH' and obj.data.edges and not obj.data.polygons)):
            report.add('unmeasured', 'line without nengine_tied', obj.name)
        group = group and not tied and [v.index for v in obj.data.vertices if any(g.group == group.index for g in v.groups)]
        wind_job = 'nengine_wind' in obj or 'nengine_wind_points' in obj or WIND.search(label)
        if 'nengine_float' not in obj and 'nengine_float_constraint' not in obj and re.search(r'\b(boat|gull|buoy|afloat)\b', label, re.I):
            report.add('unmeasured', 'no declared waterline', obj.name)
        jobs.append((obj, tied, group, wind_job))

    def who(obj, label):
        if obj in seas or obj.get('ne_check_ignore'):
            report.add('excluded', 'water is not a solid' if obj in seas else 'ne_check_ignore', label)
            return None
        if obj not in roles:
            roles[obj] = actor(obj)
            replay = any(n.type == 'SAMPLE_INDEX' and any(link.from_node.type == 'POSITION' for link in n.inputs['Value'].links)
                         for m in obj.modifiers if m.type == 'NODES' and m.node_group for n in m.node_group.nodes)
            if not roles[obj] and (obj.animation_data or obj.constraints or obj.modifiers or getattr(obj.data, 'shape_keys', None)):
                moving.add(obj)
                roles[obj] = obj if replay and 'Col' in obj.data.attributes else False
        if obj.name != label and any(k in obj for k in ('nengine_tied', 'nengine_float', 'nengine_wind')):
            report.add('unmeasured', 'instanced environment or line probe', label)
        inventory[label] = roles[obj].name if roles[obj] else None
        return roles[obj]

    def omit(why, name):
        report.add('unmeasured' if why.startswith('geometry unavailable') else 'excluded', why, name)

    try:
        if not quick and scene.camera:
            pops = run_popping_check(scene, start=max(scene.frame_start, first-1), end=last, ignore_prefixes=(), quiet=True)
            for row in pops['faults']:
                report.frame = row['frame']
                obj = scene.objects[row['object']]
                soft = row['size_px'] < 5 or (not obj.visible_shadow and transparent(obj))
                report.add('notes' if soft else 'faults', row['event'], obj.name, row['size_px'], 'px')
        if not scene.camera:
            report.add('unmeasured', 'no camera for visibility or popping', scene.name)
        for frame in sorted({first, (first+last)//2, last}) if quick else range(first, last+1):
            report.frame = frame
            scene.frame_set(frame)
            graph = bpy.context.evaluated_depsgraph_get()
            items = list(surfaces(graph, who, omit, cache, polygons=True))
            animals = [a for a in items if a.owner and a.owner.type != 'ARMATURE']
            active = [o.evaluated_get(graph) for o in seas if not o.hide_render]
            for obj, tied, group, follower in jobs:
                if obj.hide_render:
                    report.add('excluded', 'hidden from render', obj.name)
                    continue
                if obj.hide_viewport or obj not in viewport or obj.hide_get():
                    report.add('unmeasured', 'hidden from evaluation', obj.name)
                ev = obj.evaluated_get(graph)
                if tied or (group and animals): ties(scene, ev, graph, report, tie_m, animals, group)
                if ev.type == 'LIGHT': shadows(scene, ev, report)
                try:
                    if 'nengine_float' in obj or 'nengine_float_constraint' in obj:
                        afloat(ev, active[0] if len(active) == 1 else None, graph, report, wave_m)
                    if follower: wind(scene, ev, graph, report, kinds.get(obj))
                except GEOMETRY_ERRORS as exc:
                    report.add('unmeasured', 'invalid wind or water probe', f'{ev.name} ({exc})')
            view = View(scene, graph, items, report)
            for s in view.items:
                if s.object.original not in moving: continue
                report.add('unmeasured', 'moving without nengine_actor', s.label, view.pixels(s.centre, s.radius*2, s.radius) or 0, 'px')
                loose[s.label].append(s.centre.tolist())
            people(view, graph, report, probes, tracks)
            contacts(view, report)
            if bpy.app.background and frame % 8 == 0:
                for image in bpy.data.images:
                    if image.source == 'SEQUENCE' and image.has_data and not image.is_dirty:
                        image.buffers_free()
        reach = {label: [np.min(p, 0).tolist(), np.max(p, 0).tolist()] for label, p in loose.items()}
        return dict(unit=unit, rows=report.rows, tracks=tracks, inventory=inventory, reach=reach,
                    scene=[scene.name, scene.frame_start, scene.frame_end, scene.render.fps/scene.render.fps_base, bool(scene.camera)])
    finally:
        scene.frame_set(saved, subframe=sub)

def join(parts, *, all_checks=False):
    """Merge in frame order. Score motion here so short units never split a gait or stillness window."""
    ordered = sorted(parts, key=lambda p: p['unit']['start'])
    if not ordered: raise ValueError('No frame ranges returned')
    options = ordered[0]['unit']
    first, last = options['span']
    scene_name, lo, hi, fps, camera = ordered[0]['scene']
    report, tracks, inventory, reach = Report(), defaultdict(dict), {}, defaultdict(list)
    cursor = first
    for part in ordered:
        u = part['unit']
        if (u['start'] != cursor or u != dict(options, start=cursor, end=u['end']) or u['end'] < cursor
                or part['scene'] != ordered[0]['scene']):
            raise ValueError('Inconsistent, overlapping or missing frame range')
        cursor = u['end']+1
        inventory.update(part['inventory'])
        for name, ends in part['reach'].items(): reach[name] += ends
        for name, points in part['tracks'].items():
            tracks[name].update((int(f), p) for f, p in points.items())
        for level, rows in part['rows'].items():
            for row in rows.values():
                report.extend(level, **row)
    if cursor != last+1: raise ValueError('Missing final frame range')
    rows = report.rows['unmeasured']
    for name, points in reach.items():
        if np.linalg.norm(np.ptp(points, axis=0)) > .25:  # A suitcase on its way matters more than a swaying bush.
            row = rows.pop('moving without nengine_actor | '+name)
            row['key'] = 'travelling without nengine_actor | '+name
            rows[row['key']] = row
    partial = first > lo or last < hi
    if partial: report.add('unmeasured', 'outside requested frame range', f'{first}-{last} selected')
    if not any(inventory.values()): report.add('unmeasured', 'no actors identified', scene_name)
    quick = options.get('quick', False)
    if quick: report.add('unmeasured', 'sampled frames only, no coats, crowd or popping', scene_name)
    else: crowd(tracks, first, last, fps, report, options.get('still_s', 3.))
    checks = {}
    if all_checks and not quick:
        scene = bpy.context.scene
        saved, sub = scene.frame_current, scene.frame_subframe
        targets = '|'.join(re.escape(o.name) for o in scene.objects if o.get('nengine_actor') or o.get('nengine_clearance'))
        if not targets and not scene.get('nengine_clear'):
            report.add('unmeasured', 'no declared clearance targets', scene_name)
        args = dict(solid=dict(frame=first), seated=dict(frames=[first]), people_cloth=dict(frames=[first]),
                    natural_pose=dict(first=first, last=last, step=3),
                    clear=dict(start=first, end=last, pattern=scene.get('nengine_clear', f'^(?:{targets})$')))
        for name in ('solid', 'moving', 'people_touch', 'people_moves', 'natural_pose', 'people_cloth', 'clear', 'seated'):
            try:
                mod = import_module(name+'_check')
                with redirect_stdout(None):
                    result = (getattr(mod, 'run_'+name+'_check', None) or mod.run)(scene, **args.get(name, dict(start=first, end=last)))
                checks[name] = result if isinstance(result, dict) else dict(pairs=result)
                checks[name].pop('time', None)
            except Exception as exc:
                report.add('unmeasured', 'check failed', f'{name} ({exc})')
            finally:
                scene.frame_set(saved, subframe=sub)
    for tool in sorted(HERE.glob('*_check.py')):
        if tool.stem[:-6] not in checks and (tool.stem != 'popping_check' or quick or not camera):
            report.add('unmeasured', 'not run', f"blender -b FILE -P tools/{tool.name} --" + (' PATTERN' if tool.stem == 'clear_check' else ''))
    rows = {k: sorted(v.values(), key=lambda r: (-r['value'], r['key'])) for k, v in report.rows.items()}
    return dict(quick=quick, partial=partial, start=first, end=last, actor_by_surface=inventory, checks=checks, **rows)

def run_preflight(scene, *, start=None, end=None, quick=False, all_checks=True, workers=1, **settings):
    """workers=None lets copies of the saved file share the frames, as many as the computer can carry."""
    if scene != bpy.context.scene:
        raise ValueError('Make this scene active before checking evaluated geometry')
    first, last = scene.frame_start if start is None else start, scene.frame_end if end is None else end
    job = units(first, last, last-first+1, **settings)[0]
    started = time()
    result = join([work(dict(job, quick=True))])
    quick_s = time()-started
    if not quick:
        shares = units(first, last, **settings)
        if workers == 1 or len(shares) == 1:
            parts = [work(job)]
        else:
            file = bpy.data.filepath
            parts = crew.run([bpy.app.binary_path, '--background', '--factory-startup', '--offline-mode', '--python-exit-code', '1',
                              '-t', '2', file, '--python', str(HERE/'preflight.py'), '--', '--serve'],
                             shares, most=workers, timeout=900, size=lambda u: u['end']-u['start']+1,
                             memory=max(.6*crew.GiB, 1.5*Path(file).stat().st_size), tell=lambda line: print(line, flush=True))
        result = join(parts, all_checks=all_checks)
    return dict(result, time=started, quick_s=quick_s, total_s=time()-started)

def summary(data, limit=10):
    """Name what a viewer could see, and count the rest."""
    def kinds(level):
        groups = defaultdict(list)
        for r in sorted(data[level], key=lambda r: not r['key'].startswith('travelling')): groups[r['key'].split(' | ', 1)[0]].append(r)
        return groups
    for level, title in (('unmeasured', 'NOT MEASURED'), ('faults', 'FAULTS'), ('notes', 'NOTES'), ('excluded', 'EXCLUDED')):
        groups = kinds(level)
        print(f'{title}:', ', '.join(f'{len(rows)} {k}' for k, rows in groups.items()) or 'none')
        for kind, rows in groups.items():
            if kind.startswith('travelling'):
                print(f'  {kind}:', ', '.join(r['key'].split(' | ', 1)[1] for r in rows))
                continue
            if level == 'unmeasured': rows = rows if kind == 'not run' or kind.endswith('without nengine_actor') else []
            elif kind in ('level seat', 'shallow contact'): rows = [r for r in rows if r['value'] >= 30]
            elif level == 'excluded' or kind in ('declared contact', 'occluded', 'small or off camera', 'transparent effect'): rows = []
            for r in rows[:limit]: print(f"  F{r['frame'] or '-'} {r['key']} {r['value']:.3g} {r['unit']}")
            if len(rows) > limit: print(f'  and {len(rows)-limit} more in the report')
    for name, check in data['checks'].items():
        print(name, len(check.get('faults', check.get('pairs', []))), 'raw findings' if 'faults' in check else 'pairs')

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--quick', action='store_true')
    parser.add_argument('--all', action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument('--workers', type=int, help='one process, or by default as many as the computer can carry')
    parser.add_argument('--serve', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--start', type=int)
    parser.add_argument('--end', type=int)
    parser.add_argument('--out', type=Path, default=Path('preflight.json'))
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    if args.serve:
        crew.serve(work)
        sys.exit()
    if args.out.suffix.lower() != '.json': parser.error('Choose a JSON report file')
    result = run_preflight(bpy.context.scene, quick=args.quick, start=args.start, end=args.end, all_checks=args.all,
                           workers=args.workers if bpy.data.filepath else 1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=1, allow_nan=False), encoding='utf-8')
    summary(result)
    print('Full report', args.out)
    sys.exit(2 if result['unmeasured'] else int(bool(result['faults'])))
