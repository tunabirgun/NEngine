# SPDX-License-Identifier: GPL-3.0-or-later
"""Link native and GNM armatures to street cues without changing their actions."""
from dataclasses import dataclass, replace
from math import atan2, floor, isfinite

import bpy
from mathutils import Vector

from ..solver.footprints import walk_footfalls
from .rig import object_in
from .spatial_audio import footfall_cues


@dataclass(frozen=True)
class StreetActor:
    name: str
    speaker: bpy.types.Object
    torso: bpy.types.Object
    feet: dict
    strikes: tuple

    def footsteps(self, samples, *, gain=1.):
        """Return timed foley cues for this actor using a bank per ground material."""
        return footfall_cues(self.strikes, {(self.name, s): foot for s, foot in self.feet.items()},
                             samples, gain=gain)


def _landings(scene, rig, plan, name, start, surface):
    # A carrying plan and acting layers both wrap the original gait.
    while hasattr(plan, 'plan') or hasattr(plan, 'walk'):
        plan = plan.plan if hasattr(plan, 'plan') else plan.walk
    fps = scene.render.fps/scene.render.fps_base
    unit = scene.unit_settings.scale_length
    local = walk_footfalls(plan, start=(start-scene.frame_start)/fps, actor=name)
    saved = scene.frame_current, scene.frame_subframe
    try:
        for hit in local:
            frame = scene.frame_start + hit.time*fps
            scene.frame_set(floor(frame), subframe=frame-floor(frame))
            graph = bpy.context.evaluated_depsgraph_get()
            world = rig.evaluated_get(graph).matrix_world
            axis = world.to_3x3()
            x, y = axis.col[0], axis.col[1]
            if (abs(x.z)+abs(y.z) > 1e-5 or abs(x.dot(y)) > 1e-5 or
                    abs(x.length-y.length) > 1e-5 or x.cross(y).z <= 0):
                raise ValueError('Use an upright rig with equal positive ground scales')
            p = (world @ Vector((hit.x, hit.y, 0.))) * unit
            kind = 'snow' if surface is None else surface(p.x, p.y)
            yield replace(hit, x=p.x, y=p.y, yaw=hit.yaw+atan2(x.y, x.x),
                          scale=hit.scale*x.length*unit, surface=kind)
    finally:
        scene.frame_set(saved[0], subframe=saved[1])


def street_actor(rig, plan=None, *, name=None, start=None, surface=None, collection=None):
    """Make speaker, chest and ankle markers. Sample gait contacts at the placed rig.

    Supply the original walk plan and the Blender frame of its first pose.
    For animation without a gait schedule omit plan to create just the markers.
    Contact positions are a snapshot. Recompute after editing the route.
    """
    scene = bpy.context.scene
    start = scene.frame_start if start is None else start
    if getattr(rig, 'type', None) != 'ARMATURE' or not isfinite(start):
        raise ValueError('Expected an armature and a finite start frame')
    name = name or rig.name
    bones = rig.data.bones
    chest, left, right = (('spine_3', 'left_foot', 'right_foot') if 'spine_3' in bones
                           else ('thoracic', 'ankleL', 'ankleR'))
    if not all(key in bones for key in ('head', chest, left, right)):
        raise ValueError('Expected NEngine or GNM head, torso and foot bones')
    strikes = () if plan is None else tuple(_landings(scene, rig, plan, name, start, surface))
    target = collection or rig.users_collection[0]

    def marker(label, bone):
        obj = object_in(target, f'{name} {label}', None)
        obj.empty_display_size = .025
        follow = obj.constraints.new('COPY_LOCATION')
        follow.target, follow.subtarget = rig, bone
        return obj

    actor = StreetActor(name, marker('Voice', 'head'), marker('Chest', chest),
                        {'L': marker('Left step', left), 'R': marker('Right step', right)}, strikes)
    bpy.context.view_layer.update()
    return actor
