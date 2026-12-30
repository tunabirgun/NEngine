# SPDX-License-Identifier: GPL-3.0-or-later
import json
import time

import bpy
from mathutils import Vector

from ..solver import Walk
from . import dresser, garments, looks, outfit, patterns, tailor
from .lighting import apply_light_preset
from .rig import bake, material, measure, object_in, skeleton, skin


def room(scene, collection, distance):
    centre = -distance/2
    depth = distance + 3
    plaster = material("Plaster", (0.56, 0.65, 0.68), 0.82)
    trim = material("Trim", (0.27, 0.38, 0.41), 0.62)
    floor = material("Oak", (0.45, 0.32, 0.21), 0.52)

    def block(name, location, size, mat):
        mesh = bpy.data.meshes.new(name)
        x, y, z = (s/2 for s in size)
        vertices = [(a, b, c) for a in (-x, x) for b in (-y, y) for c in (-z, z)]
        faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1),
                 (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
        mesh.from_pydata(vertices, [], faces)
        mesh.materials.append(mat)
        obj = object_in(collection, name, mesh)
        obj.location = location

    # Terminate the long wall and trim at the cross walls. The skirting
    # meets the plaster at x = 1.94 m along its back face.
    block("Floor", (-2.47, centre, -0.05), (9.06, depth + 0.1, 0.1), floor)
    block("Back wall", (2, centre, 2), (0.12, depth - 0.1, 4), plaster)
    block("Skirting", (1.915, centre, 0.065), (0.05, depth - 0.1, 0.13), trim)
    for end in (centre-depth/2, centre+depth/2):
        block("Side wall", (0.03, end, 2), (4.06, 0.1, 4), plaster)
    for name, y in (("Start", 0), ("Finish", -distance)):
        point = object_in(collection, name, None)
        point.location = (0, y, 0)
        point.empty_display_type = 'CIRCLE'
        point.empty_display_size = 0.13

    def aim(obj, location, height):
        obj.location = location
        obj.rotation_euler = (Vector((0, centre, height)) - obj.location).to_track_quat('-Z', 'Y').to_euler()

    cam = object_in(collection, "Room camera", bpy.data.cameras.new("Room camera"))
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = distance + 1.5
    cam.data.clip_end = 30  # EEVEE spreads the shadow map over this range; the default makes shadows ragged
    aim(cam, (-9, centre, 2.35), 1.10)
    scene.camera = cam
    apply_light_preset(scene, 'Calm', photometric=False)
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.render.resolution_percentage = 100
    scene.render.engine = 'BLENDER_EEVEE'


def build(context):
    plan = Walk()
    scene = bpy.data.scenes.new("Walk Through Room")
    context.window.scene = scene
    collection = bpy.data.collections.new("NEngine")
    scene.collection.children.link(collection)
    scene.frame_start, scene.frame_end = 1, plan.end+1
    scene.render.fps = plan.fps
    room(scene, collection, plan.distance)
    rest = plan.pose(0)
    rig = skeleton(context, collection, rest.joints)
    body, bounds = skin(collection, rig, rest)
    start = time.perf_counter()
    bake(rig, plan, rest.joints, bounds)
    scene["walk_bake_seconds"] = time.perf_counter() - start
    scene["walk_check"] = json.dumps(measure(context, rig, body))
    rig.select_set(False)
    for area in context.screen.areas:
        if area.type == 'VIEW_3D':
            space = area.spaces.active
            space.camera = scene.camera
            space.region_3d.view_perspective = 'CAMERA'
            space.shading.color_type = 'MATERIAL'
    return scene
