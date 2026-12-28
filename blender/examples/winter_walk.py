# SPDX-License-Identifier: GPL-3.0-or-later
"""A short winter performance in a new scene. Run in Blender's Text Editor in Object Mode."""
from functools import partial

import bpy
import numpy as np

from bl_ext.user_default.nengine import api
from bl_ext.user_default.nengine.options.engine_figure import build_engine_walk


def winter_walk():
    scene = bpy.data.scenes.new('Winter walk')
    bpy.context.window.scene = scene
    api.output.apply_render_format(scene, 'post1080')
    api.apply_light_preset(scene, 'Day', photometric=False)
    walk = api.Walk(distance=1.35, pace=.93, seed=9)
    plan = api.ActingWalk(walk, partial(api.speech_reaction, accent=1.1, yaw=.63,
                                        nod=.10, side='L', gesture=.24))
    scene.frame_start, scene.frame_end = 1, int(plan.end)+1
    rig, body, _, _, _ = build_engine_walk(scene.collection, plan, coat='overcoat',
                                           hair_model='crop', seed=5, settle_extra=0.)
    rig.location.y = .675
    wear = api.attach_winter_wear(rig, scarf='double', bag='messenger', seed=3,
                                  neutral_face=True, start=1, end=scene.frame_end)
    # Both the tread deformation and optional footstep sounds consume these events.
    strikes = api.walk_footfalls(plan, origin=(0., rig.location.y), actor=rig.name)
    bed = np.zeros((171, 101))
    snow = api.snow_tracks(bed, .022, .02, strikes, origin=(-1., -1.7))
    surface = api.bake_snow_tracks(snow)
    paths = api.snowfall(((-.85, -1.5, 0), (.85, 1.5, 2.25)), plan.end/plan.fps, 24.,
                         seed=9, surface=lambda x, y, t: .022)
    api.bake_snowfall(paths)
    scene.frame_set(1)
    api.frame_diorama([surface, body, *wear.values()], azimuth=-19, elevation=21,
                       perspective=False, margin=.105)
    scene.frame_set(1+round(plan.fps*1.1))
    return scene, rig, strikes


if __name__ == '__main__':
    scene, rig, strikes = winter_walk()
    print(scene.name, scene.frame_end, 'frames,', len(strikes), 'footfalls')
