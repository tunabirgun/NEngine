# SPDX-License-Identifier: GPL-3.0-or-later
"""What a movement needs and does not find, in a sentence. Without it a wrong pose is all that anybody sees."""
import os
import struct
import sys

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot

HEAD = struct.Struct('<12siiffi')  # of a point cache: mark, version, points, first frame, step, samples


def _path(owner, path):
    return bpy.path.abspath(path, library=owner.library)


def _cache(obj, mod, scene):
    """What is wrong with the file that moves the points of an object."""
    if mod.type == 'MESH_SEQUENCE_CACHE':
        file = mod.cache_file and _path(mod.cache_file, mod.cache_file.filepath)
        return None if file and os.path.isfile(file) else f'its movement is read from "{os.path.basename(file or "")}", which is missing'
    path = _path(obj, mod.filepath)
    name = f'"{os.path.basename(path)}"'
    if not os.path.isfile(path):
        return f'its movement is read from {name}, which is missing in {os.path.dirname(path) or "this folder"}'
    if mod.cache_format != 'PC2':
        return None
    with open(path, 'rb') as f:
        head = f.read(HEAD.size)
    if len(head) < HEAD.size or head[:11] != b'POINTCACHE2':
        return f'{name} is not a point cache'
    _, _, points, first, step, samples = HEAD.unpack(head)
    if points != len(obj.data.vertices):
        return f'{name} moves {points} points, but the object has {len(obj.data.vertices)}'
    if os.path.getsize(path) < HEAD.size + 12*points*samples:
        return f'{name} is cut off'
    if first > scene.frame_start or first + step*(samples-1) < scene.frame_end:
        return f'{name} holds frames {first:g} to {first+step*(samples-1):g} only'
    return None


def _person(rig):
    """What a person of the engine lacks for the movement it plays."""
    from ..scene.figure import body_of, cloth
    body, anim = body_of(rig), rig.animation_data
    action = anim.action if anim else None
    if not body:
        yield 'its body was deleted'
    else:
        if not any(m.type == 'ARMATURE' and m.object == rig and m.show_render for m in body.modifiers):
            yield 'its body no longer follows the bones, because the Armature modifier is missing, off or set to another object'
        lost = [g.name for g in body.vertex_groups if g.name not in rig.data.bones]
        if lost:
            yield f'bones were renamed or deleted ({", ".join(lost[:3])}{", ..." if lost[3:] else ""}), so their part of the body stays behind'
        if None in cloth(body):
            yield 'shapes of its clothes were deleted. Calculate the movement again'
    if not action:
        if rig.get('ne_plays') and not (anim and any(s.action and not s.mute for t in anim.nla_tracks if not t.mute for s in t.strips)):
            there = rig['ne_plays'] in bpy.data.actions
            yield f'its Action "{rig["ne_plays"]}" is {"not chosen" if there else "gone"}, so it does not move. {"Choose it" if there else "Calculate the movement again"}'
        return
    if action.get('ne_person', rig['ne_person']) != rig['ne_person']:
        yield f'the Action "{action.name}" was calculated for another person. The bones may fit, the clothes do not'
    bag = action_get_channelbag_for_slot(action, anim.action_slot)
    if not bag or not bag.fcurves:
        yield f'nothing in the Action "{action.name}" moves this person. Choose another slot'
    elif any(rig.get('cloth', ())) and not bag.fcurves.find('["cloth"]', index=0):
        yield f'the Action "{action.name}" does not say how the clothes fall, so they keep the folds of the movement before'
    for thing in rig.children:
        own = thing.get('ne_thing') and thing.animation_data and thing.animation_data.action
        if own and own != action and not thing.hide_render:
            yield f'{thing.name} still plays "{own.name}", but the person plays "{action.name}". Hide it in this movement'


def missing(objects, scene):
    """(object, sentence) for everything that the objects need for their movement and do not have."""
    found = []
    for obj in objects:
        why = [w for m in obj.modifiers if m.type in ('MESH_CACHE', 'MESH_SEQUENCE_CACHE') and m.show_render and (w := _cache(obj, m, scene))]
        if obj.get('ne_person'):
            why += _person(obj)
        action = obj.animation_data and obj.animation_data.action
        if action and action.is_missing:
            why.append(f'its Action "{action.name}" lies in a file that is missing')
        found += [(obj, f'{obj.name}: {w}.') for w in why]
    return found


@bpy.app.handlers.persistent
def tell(*_):
    """Before a render and after opening a file."""
    said = [text for _, text in missing(bpy.context.scene.objects, bpy.context.scene)]
    if not said:
        return
    print('\n'.join(['', 'NEngine: not everything can move as it should.', *said, '']), file=sys.stderr, flush=True)
    if not bpy.app.background:
        def show():
            bpy.context.window_manager.popup_menu(lambda menu, _: [menu.layout.label(text=t) for t in said[:8]], title='Not everything can move as it should', icon='ERROR')
        bpy.app.timers.register(show, first_interval=0.5)


HANDLERS = bpy.app.handlers.load_post, bpy.app.handlers.render_init


def register():
    for handlers in HANDLERS:
        handlers.append(tell)


def unregister():
    for handlers in HANDLERS:
        handlers.remove(tell)
