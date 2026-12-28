# SPDX-License-Identifier: GPL-3.0-or-later
"""Build the two-camera walking study in a new scene.

Open this file in Blender's Text Editor and run it in Object Mode. The bake can
take a few minutes. The script leaves the original scene, render output and
files alone. Select a camera and press Ctrl+Numpad 0 to change the view.
"""
from types import SimpleNamespace

import bpy
from mathutils import Vector

from bl_ext.user_default.nengine.options import preset
from bl_ext.user_default.nengine.options.engine_figure import build_engine_walk
from bl_ext.user_default.nengine.options.walk import StyledWalk


def surface(label, rgb, roughness, metallic=0.0):
    material = bpy.data.materials.new(label)
    material.diffuse_color = (*rgb, 1.0)
    if not material.node_tree:
        material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = material.diffuse_color
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    return material


def place(collection, name, data, location):
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj.location = location
    return obj


def blocks(collection, label, centre, sections, material, bevel=0.0):
    """Build repeated details as islands of one editable mesh."""
    points, faces = [], []
    for (cx, cy, cz), size in sections:
        x, y, z = (v / 2 for v in size)
        start = len(points)
        for h in (-z, z):
            points.extend((cx + u, cy + v, cz + h) for u, v in ((-x, -y), (x, -y), (x, y), (-x, y)))
        for face in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
                     (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            faces.append(tuple(start + i for i in face))
    mesh = bpy.data.meshes.new(label)
    mesh.from_pydata(points, [], faces)
    mesh.materials.append(material)
    obj = place(collection, label, mesh, centre)
    if bevel:
        edge = obj.modifiers.new("Eased edge", 'BEVEL')
        edge.width, edge.segments, edge.harden_normals = bevel, 3, True
        obj.modifiers.new("Face normals", 'WEIGHTED_NORMAL')
    return obj


def platform(collection):
    oak = surface("Fumed oak", (.052, .031, .022), .5)
    brass = surface("Brass", (.61, .365, .145), .32, .76)
    steel = surface("Blued steel", (.04, .056, .073), .37, .68)
    edge = surface("Ebonised oak", (.014, .01, .008), .48)
    inlay = surface("Graduations", (.72, .53, .28), .37, .34)
    for name, z, size, finish, bevel in (
        ("Walkway floor", -.039, (1, 4.34, .078), oak, .008),
        ("Lip", -.083, (1.01, 4.35, .01), brass, .003),
        ("Fascia", -.131, (.97, 4.31, .086), steel, .007),
        ("Moulding", -.179, (1.02, 4.36, .01), brass, .002),
        ("Foot", -.201, (1.05, 4.39, .034), edge, .008),
    ):
        blocks(collection, name, (0, -1.6, z), [((0, 0, 0), size)], finish, bevel)
    # Ticks every five centimetres. The larger strokes mark each half metre.
    for side in (-1, 1):
        blocks(collection, "Guide", (side * .422, -1.6, .00015), [((0, 0, 0), (.009, 4.25, .0003))], brass)
        marks = []
        for i in range(85):
            length = .051 if i % 10 == 0 else .032 if i % 2 == 0 else .014
            thickness = .006 if i % 10 == 0 else .003
            marks.append(((side * length / 2, 2.1 - .05 * i, 0), (length, thickness, .00038)))
        blocks(collection, "Inlay", (side * .43, -1.6, .00019), marks, inlay)


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def illuminate(collection):
    for name, position, watts, size, tint in (
        ("Key", (-2.8, -4.3, 4.2), 405, (2.1, 2.7), (1, .82, .57)),
        ("Window", (1.95, -.45, 2.9), 335, (2.4, .68), (.61, .79, 1)),
        ("Bounce", (-.75, 1.5, 1.2), 54, (1.75, 2.4), (.82, .74, .65)),
        ("Rim", (.12, -4.5, 1.6), 64, (.9, .55), (1, .88, .72)),
        ("Soft fill", (-2.6, -1.55, .44), 28, (.58, 4.1), (.75, .85, 1)),
    ):
        light = bpy.data.lights.new(name, 'AREA')
        light.shape = 'RECTANGLE'
        light.size, light.size_y = size
        light.energy, light.color = watts, tint
        aim(place(collection, name, light, position), (0, -1.6, .72))


def camera(collection, name, target, offset, width):
    data = bpy.data.cameras.new(name)
    data.type, data.ortho_scale = 'ORTHO', width
    obj = place(collection, name, data, Vector(target) + Vector(offset))
    aim(obj, target)
    return obj


def study():
    context = bpy.context
    if context.mode != 'OBJECT' or not context.window:
        raise RuntimeError("Run this example in Object Mode with an active window")
    previous = context.scene
    scene = bpy.data.scenes.new("Walking study")
    context.window.scene = scene
    try:
        scene.render.fps = 60
        scene.frame_start = 1
        settings = SimpleNamespace(**preset("walk", "Regular"))
        walk = StyledWalk(3.2, float(settings.speed), settings)
        rig, _, _, _, action = build_engine_walk(scene.collection, walk, height=1.72,
                                                coat='shirt', hair_model='shoulder', seed=7)
        scene.frame_end = action.end + 1
        stage = bpy.data.collections.new("Measuring platform")
        scene.collection.children.link(stage)
        platform(stage)
        illuminate(scene.collection)
        scene.camera = camera(scene.collection, "Whole figure", (0, -1.6, .79), (-7.65, -1.5, 1.8), 4.95)
        detail = camera(scene.collection, "Footwork", (0, -.04, .255), (-7.65, -.7, .95), 1.39)
        follow = detail.constraints.new('COPY_LOCATION')
        follow.target, follow.subtarget = rig, 'hips'
        follow.use_x, follow.use_y, follow.use_z = False, True, False
        follow.use_offset = True
        for title, frame in (("Heel contact", 91), ("Foot flat", 103), ("Heel lift", 128)):
            scene.timeline_markers.new(title, frame=frame)
        scene.render.engine = 'CYCLES'
        scene.cycles.samples = 24
        scene.cycles.max_bounces = 4
        scene.cycles.use_denoising = True
        scene.render.resolution_x, scene.render.resolution_y = 1280, 800
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.view_settings.view_transform = 'AgX'
        scene.view_settings.look = 'AgX - Medium High Contrast'
        scene.view_settings.exposure = -.2
        scene.world = bpy.data.worlds.new("Ambient light")
        scene.world.color = (.08, .07, .065)
        scene.frame_set(1)
        return scene
    except Exception:
        context.window.scene = previous
        raise


if __name__ == '__main__':
    study()
