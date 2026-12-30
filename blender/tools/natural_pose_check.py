# SPDX-License-Identifier: GPL-3.0-or-later
"""blender -b FILE.blend --python-exit-code 2 -P tools/natural_pose_check.py -- [--start N --end N --step N --out FILE]"""
import argparse
from collections import defaultdict
import json
from math import ceil, floor
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

here = Path(__file__).resolve().parent
sys.path[:0] = [str(here.parent), str(here)]
from nengine.solver import natural_pose as natural
from people_moves_check import TURN_FIX, Y_UP

SIDES = ('left', 'right')
JOINTS = ('hips', 'head') + tuple(side + '_' + part for side in SIDES
                                  for part in ('arm', 'elbow', 'hand', 'leg', 'knee', 'foot', 'toe_base'))


def cast(scene):
    groups = [(None, scene.objects)]
    for obj in scene.objects:
        if obj.instance_type == 'COLLECTION' and obj.instance_collection:
            groups.append((obj, obj.instance_collection.all_objects))
    for instance, objects in groups:
        for rig in objects:
            if rig.type != 'ARMATURE' or 'hips' not in rig.pose.bones:
                continue
            bones = rig.pose.bones
            if not all(k in bones for k in JOINTS):
                continue
            bodies = [o for o in rig.children if o.type == 'MESH']
            props = [b for b in bones if b.name.startswith(
                ('bag', 'case', 'rod', 'lead', 'cane', 'tray', 'pram', 'holder'))]
            name = rig.name.removesuffix(' rig')
            if instance:
                name = instance.name + '/' + name
            yield name, rig, instance, bodies, props


# Handle positions for common props in the puppet basis (x, -z, y).
GRIPS = {'case': [(0, .08, 1)], 'cane': [(0, .068, .838)],
         'pram': [(-.15, .46, .98), (.15, .46, .98)]}


def holding(world, props, hand, length):
    for bone in props:
        transform = world @ bone.matrix
        if (transform.translation - hand).length < (.78 if bone.name == 'rod' else .32)*length:
            return True
        for anchor in GRIPS.get(bone.name, ()):
            if (transform @ Vector(anchor) - hand).length < .32*length:
                return True
    return False


def occupied(angles, wrist, seated, near_prop, walking):
    flex, spread, bend, lift = angles
    height, reach, lateral = wrist
    if near_prop:
        return True
    # A supported hand, a forward gesture, folded arms, or hand near the head.
    if seated and reach < -.18 and height < -.28 and bend <= 50:
        return True
    if height > -.35 and reach > .3 and flex > 0:
        return True
    if seated and -.86 < height < -.18 and -.18 < reach and lateral < .28:
        return True
    if (height > -.76 and reach > .15 and bend > 45) or (not walking and reach > .48):
        return True
    if not walking and reach > .26 and height > -.84 and flex > -25:
        return True
    if height > -.22 and reach > -.12 and bend > 55:
        return True
    if not walking and -.85 < height < -.44 and -.105 < reach < .24 and abs(lateral) < .17 and bend > 50 and flex > -46 and spread < 36:
        return True
    # Pocket or waistband. A rearward wrist or flared elbow alone is insufficient.
    return (-.85 < height < -.55 and .045 < reach < .24 and
            -.15 < lateral < .09 and bend > 45 and spread < 26 and flex > -35)


def projection(scene):
    render = scene.render
    camera = scene.camera
    mat = camera.calc_matrix_camera(
        bpy.context.evaluated_depsgraph_get(), x=render.resolution_x, y=render.resolution_y,
        scale_x=render.pixel_aspect_x, scale_y=render.pixel_aspect_y)
    return mat @ camera.matrix_world.normalized().inverted()


def picture(mat, points, centre, camera):
    if mat is None:
        return 'distance=n/a xy=n/a'
    for point in points:
        x, y, z, w = mat @ point.to_4d()
        if -w <= z <= w and abs(x) <= w and abs(y) <= w and w > 0:
            distance = (camera.matrix_world.translation - centre).length
            return f'distance={distance:.1f}m xy={.5+.5*x/w:.3f},{.5-.5*y/w:.3f}'
    return None


def sample(rig, world, props, p):
    """Use the same rest-frame corrections as the full-rate movement check."""
    turns = []
    for key, name in [('hips', 'hips'), ('head', 'head'), ('handL', 'left_hand'), ('handR', 'right_hand')]:
        bone = rig.pose.bones[name]
        raw = world @ bone.matrix @ bone.bone.matrix_local.inverted()
        turns.append(np.array(raw.to_3x3().normalized()) @ Y_UP[:3, :3] @ TURN_FIX[key])
    contacts = []
    for side in SIDES:
        a, b, c = (p[side+'_'+k] for k in ('arm', 'elbow', 'hand'))
        contacts.append(holding(world, props, c, (b-a).length+(c-b).length))
    return np.array(list(p.values())), turns, contacts


def analyse(name, rows, fps, step, walkers, gait, pushing):
    frames, points, turns, contacts, speeds, locations = zip(*rows)
    frames = np.array(frames)
    points = dict(zip(JOINTS, np.swapaxes(np.array(points), 0, 1)))
    turns = dict(zip(('hips', 'head', 'handL', 'handR'), np.swapaxes(np.array(turns), 0, 1)))
    joints = {}
    for key, part in [('hips', 'hips'), ('head', 'head')]:
        joints[key] = np.concatenate((turns[key], points[part][..., None]), axis=-1)
    for letter, side in zip('LR', SIDES):
        for key, part in zip(('upper', 'forearm', 'hand', 'thigh', 'shin', 'ankle', 'toe'),
                             ('arm', 'elbow', 'hand', 'leg', 'knee', 'foot', 'toe_base')):
            j = joints[key+letter] = np.zeros((len(rows), 3, 4))
            j[:, :, 3] = points[side+'_'+part]
            if key == 'hand':
                j[:, :, :3] = turns[key+letter]
    features = natural.features(joints)
    data = natural.load_library()
    findings = []

    def record(key, values, limit, mask=True, *, block=False):
        excess = np.where(mask, values-limit, -np.inf)
        if np.any(excess > 0):
            i = excess.argmax()
            findings.append(dict(actor=name, fault=key, block=block, frame=int(frames[i]),
                                 value=round(float(values[i]), 2),
                                 limit=round(float(np.broadcast_to(limit, values.shape)[i]), 2),
                                 samples=int((excess > 0).sum()), place=locations[i]))

    active = {}
    walking = np.asarray(speeds) > .32
    mid = (points['left_arm']+points['right_arm'])/2
    up = mid-points['hips']
    seated = np.logical_and.reduce([
        ((points[s+'_knee']-points['hips'])*up).sum(1) > -.54*(up*up).sum(1) for s in SIDES])
    for group, q in features.items():
        free = np.ones(len(rows), bool)
        if group.startswith('arm'):
            letter = group[-1]
            side = SIDES['LR'.index(letter)]
            angles = natural.arm_angles(letter, q)
            for label, (values, limit, mask) in natural.arm_guards(angles).items():
                record(group+' '+label, values, limit, mask, block=True)
            locked = natural.stiff_arm(frames, angles, fps, step)
            record(group+' stiff reach', angles[:, 3], 50., locked, block=True)
            a, b, c = (points[side+'_'+k] for k in ('arm', 'elbow', 'hand'))
            length = np.linalg.norm(b-a, axis=1)+np.linalg.norm(c-b, axis=1)
            wrist = np.einsum('ni,nij->nj', (c-a)/length[:, None],
                              natural.trunk_frame(points['hips'], points['left_arm'], points['right_arm']))
            wrist = wrist[:, [1, 2, 0]]
            if letter == 'R':
                wrist[:, 2] *= -1
            free = np.array([not occupied(x, w, sit, prop, moving) for x, w, sit, prop, moving in
                             zip(angles, wrist, seated, np.array(contacts)[:, 'LR'.index(letter)], walking)])
            active[letter] = ~free
            eligible = free & walking & ~seated
            if eligible.any():
                walkers[name].extend(angles[eligible])
            for tag, state in [('walk', walking), ('stand', ~walking)]:
                lo, hi = natural.FREE[tag]
                for k, label in enumerate(('forward', 'outward', 'bend', 'lift')):
                    record(group+' '+tag+' '+label, angles[:, k], hi[k], state & free, block=True)
                    if lo[k] < 0:
                        record(group+' '+tag+' negative '+label, -angles[:, k], -lo[k], state & free, block=True)
        if group != 'trunk':
            bend = np.degrees(np.arccos(np.clip((q[:, 0]*q[:, 1]).sum(1), -1., 1.)))
            record(group+' conditional bend', bend, natural.bend_limit(group[:3], q[:, 0]))
        score, _ = natural.nearest(group, q)
        record(group+' nearest', score, data['percentiles'][group][-1], free)
        if len(q) >= 3:
            speed, accel = natural.motion_rates(q, fps/step)
            consecutive = np.diff(frames) == step
            for key, values, valid in [('Speed', speed, consecutive),
                                       ('Accel', accel, consecutive[1:] & consecutive[:-1])]:
                limits = data['rates'][group+key][-1]
                for k, limit in enumerate(limits):
                    record(f'{group} {key} {k}', np.r_[np.zeros(len(rows)-len(values)), values[:, k]],
                           limit, np.r_[np.zeros(len(rows)-len(values), bool), valid])
    # Never join a stride across a cut or an off-camera interval.
    spans = np.split(np.arange(len(frames)), np.flatnonzero(np.diff(frames) != step)+1)
    for span in spans:
        if len(span) < 5:
            continue
        summary = natural.gait_summary({k: j[span] for k, j in joints.items()}, fps/step, vertical=2,
                                       active={k: v[span] for k, v in active.items()}, pushing=pushing)
        # Retain the longest continuous observation for each outcome.
        for key, measurements in summary.items():
            if key not in gait[name] or len(span) > gait[name][key][0]:
                gait[name][key] = len(span), measurements
    return findings


def run(scene, first, last, step):
    if first > last or step < 1:
        raise ValueError('Expected ordered frame range and positive step')
    people = list(cast(scene))
    fps = scene.render.fps/scene.render.fps_base
    rows = defaultdict(list)
    scene.frame_set(first+step)
    previous = {name: r.matrix_world @ r.pose.bones['hips'].head for name, r, *_ in people}
    for frame in range(first, last+1, step):
        scene.frame_set(frame)
        mat = projection(scene) if scene.camera else None
        for name, rig, instance, bodies, props in people:
            world = rig.matrix_world
            bones = rig.pose.bones
            hip = world @ bones['hips'].head
            speed = (hip-previous[name]).length*fps/step
            previous[name] = hip
            if (instance and instance.hide_render) or (bodies and all(o.hide_render for o in bodies)):
                continue
            if instance:
                world = instance.matrix_world @ Matrix.Translation(-instance.instance_collection.instance_offset) @ world
            p = {k: world @ bones[k].head for k in JOINTS}
            mid = (p['left_arm']+p['right_arm'])*.5
            crown = p['head']+.38*(mid-p['hips'])
            where = picture(mat, (mid, crown, *p.values()), mid, scene.camera)
            if where is not None:
                if instance:
                    world = rig.matrix_world
                    p = {k: world @ bones[k].head for k in JOINTS}
                rows[name].append((frame, *sample(rig, world, props, p), speed, where))
    if not rows:
        raise ValueError('No visible humanoids with complete limb landmarks')
    walkers = defaultdict(list)
    faults = []
    gait = defaultdict(dict)
    pushing = {name for name, rig, *_ in people if 'pram' in rig.pose.bones}
    for name, samples in rows.items():
        faults.extend(analyse(name, samples, fps, step, walkers, gait, name in pushing))
    summaries = {n: {k: value for k, (_, value) in parts.items()} for n, parts in gait.items()}
    gait_issues, population = natural.gait_checks(summaries)
    faults.extend(gait_issues)
    crowd = [row for samples in walkers.values() for row in samples]
    medians = []
    if crowd:
        values, bad = natural.crowd_check(crowd)
        medians = values.round(2).tolist()
        if len(walkers) >= 5 and len(crowd) >= 40:
            for i, key in enumerate(('forward', 'outward', 'bend', 'lift')):
                if bad[i]:
                    faults.append(dict(actor='CROWD', fault=key, block=True, value=medians[i],
                                       limit=natural.CROWD[:, i].tolist(), samples=len(crowd)))
    blockers = [item for item in faults if item['block']]
    notes = [item for item in faults if not item['block']]

    def severity(item):
        value, limit = item['value'], item['limit']
        if isinstance(limit, list):
            lo, hi = limit
            return max(lo-value, value-hi)/max(hi-lo, 1e-6)
        return value/max(limit, 1e-6)-1

    notes.sort(key=severity, reverse=True)
    return dict(actors=len(rows), walkers=len(walkers), medians=medians, gait=summaries,
                population=population, blocks=len(blockers), notes=len(notes), faults=blockers+notes[:20])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--start', type=int)
    parser.add_argument('--end', type=int)
    parser.add_argument('--step', type=int, default=3)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    scene = bpy.context.scene
    if not scene.objects:
        for c in bpy.data.collections:
            if any(o.type == 'ARMATURE' and 'hips' in o.pose.bones for o in c.objects):
                scene.collection.children.link(c)
        scene.render.fps = 24
        scene.frame_end = 1416
        # A single-actor excerpt can start late. Avoid scoring Blender's held endpoints.
        actions = [r.animation_data.action for r in scene.objects if r.type == 'ARMATURE'
                   and r.animation_data and r.animation_data.action]
        if len(actions) == 1:
            lo, hi = actions[0].frame_range
            if hi-lo >= 1:
                scene.frame_start, scene.frame_end = ceil(lo), floor(hi)
    result = run(scene, scene.frame_start if args.start is None else args.start,
                 scene.frame_end if args.end is None else args.end, args.step)
    print(f"NATURAL_POSE actors={result['actors']} faults={result['blocks']} notes={result['notes']}")
    print(f"CROWD walkers={result['walkers']} forward/outward/bend/lift={result['medians']}")
    print('GAIT medians', result['population'])
    for row in result['faults']:
        label = 'POSE' if row['block'] else 'NOTE'
        print(f"  {label} {row['actor']} | {row['fault']} {row['value']} limit {row['limit']} "
              f"@{row.get('frame', '-')} {row.get('place', '')}")
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=1, allow_nan=False)+'\n', encoding='utf-8')
    if result['blocks']:
        sys.exit(1)


if __name__ == '__main__':
    main()
