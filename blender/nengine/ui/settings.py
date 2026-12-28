# SPDX-License-Identifier: GPL-3.0-or-later
"""Build Blender properties from the same rows used by the file reader."""
import json
from math import isclose

import bpy
from bpy import props

from .. import own
from ..options import OBJECTS, OPTION_TABLES, TABLES, preset, presets, validate
from ..options.animation import generated, update_walk
from ..options.builder import rebuild_object
from ..options.models import bookcase, finish_case, person
from ..options.movements import MOVEMENTS
from ..scene.lighting import apply_light_preset, in_lumens
from ..scene.look import update_look
from ..scene.materials import material_choices, relevant_fields, update_material

OWN_MATERIAL = 'This material is your own choice. Change it under Material'
SCENE = 'look', 'light'  # settings that belong to the scene
UNITS = {'px': 'PIXEL', 'm': 'DISTANCE', 'rad': 'ANGLE', '%': 'PERCENTAGE', 's': 'TIME_ABSOLUTE', 'm/s': 'NONE'}
_batch = set()


def select(context, obj):
    for other in context.selected_objects:
        other.select_set(False)
    context.view_layer.objects.active = obj
    obj.select_set(True)
    context.window_manager.ne_search = ''


def selected(context):
    obj = context.active_object
    if obj and obj.get('ne_body'):
        obj = obj.parent
    if obj and obj.type == 'EMPTY':
        obj = next((o for o in context.scene.objects if o.get('ne_kind') == 'person'
                    and obj in (o.ne_start, o.ne_finish)), obj)
    return obj if obj and obj.get('ne_kind') in TABLES else None


def selected_material(context):
    obj = context.active_object
    mat = getattr(obj, 'active_material', None) if obj else None
    return mat if mat and mat.get('ne_material') else None


def target_for(context, kind):
    if kind in SCENE:
        return context.scene
    if kind == 'material':
        return selected_material(context)
    obj = selected(context)
    return obj if obj and obj['ne_kind'] == ('person' if kind in MOVEMENTS else kind) else None


def targets(context, kind):
    """All selected objects of a kind, or people whose chosen movement is of that kind. The active one comes first."""
    first = target_for(context, kind)
    if first is None or kind in (*SCENE, 'material'):
        return [first] if first else []
    others = [o.parent if o.get('ne_body') else o for o in context.selected_objects]
    return list(dict.fromkeys([first, *(o for o in others if o and o.get('ne_kind') == first['ne_kind']
                                        and (kind not in MOVEMENTS or movement(o)[0] == kind))]))


def movement(rig):
    """The kind of the chosen movement of a person and its Action."""
    try:
        action = generated(rig)[1]
    except ValueError:
        action = None
    return (action.get('ne_movement', 'walk'), action) if action else ('walk', None)


def show_step(rig, context=None):
    """Bring the settings and markers of the chosen movement into the panel. Nothing in the scene changes."""
    if rig in _batch or rig.get('ne_kind') != 'person':
        return
    kind, action = movement(rig)
    values = (own.inputs(action) or {}).get('values') if action else None
    if not values:
        return
    _batch.add(rig)
    try:
        for name in MOVEMENTS[kind].needs:
            setattr(rig, name, action.get(name))
    finally:
        _batch.remove(rig)
    _assign(rig, kind, {**preset(kind), **values})
    note(rig, kind)
    remember(rig, kind, *json.loads(action.get('ne_preset', '["", {}]')))


def settings(obj, kind):
    return getattr(obj, 'ne_' + kind)


def read(obj, kind):
    group = settings(obj, kind)
    values = {}
    for f in OPTION_TABLES[kind]:
        value = getattr(group, f.name)
        if f.unit == 'rgb':
            value = tuple(value)
        elif isinstance(value, float):
            low, high = f.hard or f.limits
            value = max(low, min(high, value))
        values[f.name] = value
    return values


def equal(x, y):
    if isinstance(x, tuple):
        return all(isclose(i, j, abs_tol=1e-6) for i, j in zip(x, y))
    return isclose(x, y, rel_tol=1e-6, abs_tol=1e-6) if isinstance(x, float) else x == y


def choices(obj, kind):
    """The presets that `obj` can have, as {name: settings}. Every material has its own."""
    return material_choices(obj['ne_material']) if kind == 'material' else {n: preset(kind, n) for n in presets(kind)}


def current(kind, values, among=None):
    for name, chosen in (among or {n: preset(kind, n) for n in presets(kind)}).items():
        if all(equal(values[key], val) for key, val in chosen.items()):
            return name
    return 'Custom'


def remember(obj, kind, name, values):
    """Keep which preset was chosen, and its settings, so that changes since then can be shown and taken back."""
    known = json.loads(obj.get('ne_presets', '{}'))
    known[kind] = name, values
    if not name:
        del known[kind]
    obj['ne_presets'] = json.dumps(known)


def base(obj, kind):
    """The name and the settings of the preset that was chosen last."""
    name, values = json.loads(obj.get('ne_presets', '{}')).get(kind, (None, {}))
    if name is None:
        known = choices(obj, kind)
        name = current(kind, read(obj, kind), known)
        name = next(iter(known)) if name == 'Custom' else name
        values = known[name]
    return name, {k: tuple(v) if isinstance(v, list) else v for k, v in {**preset(kind), **values}.items()}


def note(obj, kind, names=None):
    """Remember the settings that `obj` now shows, so the same value again changes nothing."""
    known = own.inputs(obj) or {}
    values = read(obj, kind)
    known.setdefault(kind, {}).update({k: values[k] for k in names or values})
    own.note(obj, known)


def forget(obj, kind):
    """`obj` no longer follows these settings. They go back to their defaults."""
    known = own.inputs(obj) or {}
    known.pop(kind, None)
    own.note(obj, known)
    _assign(obj, kind, preset(kind))
    remember(obj, kind, '', {})


def noted(obj, kind, name=None):
    known = (own.inputs(obj) or {}).get(kind, {})
    values = read(obj, kind)
    return all(k in known and (tuple(known[k]) if isinstance(known[k], list) else known[k]) == values[k]
               for k in ([name] if name else values))


def refuse(obj, kind, text=None):
    """Show in the panel why a setting had no effect, or take the message away."""
    said = obj['ne_refused'].to_dict() if 'ne_refused' in obj else {}
    said.pop(kind, None)
    if text:
        said[kind] = text
    obj['ne_refused'] = said


def follows(scene, kind):
    """True once the scene follows the settings of the look or the light. The user's own scenes start without."""
    return kind in (own.inputs(scene) or {})


def follow_look(scene, obj):
    """Let new materials of `obj` follow the look of the scene."""
    if follows(scene, 'look'):
        update_look(scene, read(scene, 'look'), objects=[obj, *obj.children_recursive])


def refresh(context, obj, kind, changed, *, interactive=True):
    """Bring `obj` up to its settings. A refusal is shown in the panel, or raised if not `interactive`."""
    _refresh(context, obj, kind, changed, interactive)
    if kind not in (*SCENE, 'material'):
        follow_look(context.scene, obj)


def _refresh(context, obj, kind, changed, interactive):
    if kind == 'look':
        if not follows(obj, kind):
            changed = set(read(obj, kind))
        update_look(obj, read(obj, kind), changed)
        note(obj, kind, changed)
        return
    if kind == 'light':
        v = read(obj, kind)
        controls = {name.removeprefix('light_'): value for name, value in v.items() if name.startswith('light_')}
        apply_light_preset(obj, v['light'], photometric=in_lumens(obj), **controls)
        note(obj, kind)
        return
    if kind == 'material':
        values, untouched = read(obj, kind), own.MARK in obj and not own.changed(obj)
        update_material(obj, {k: values[k] for k in relevant_fields(obj['ne_material']) if k in changed})
        note(obj, kind, changed)
        if untouched:  # these sliders are no edit by hand
            own.stamp(obj)
        return
    if kind == 'bookcase' and changed <= {'colour', 'wear'}:
        refuse(obj, kind, None if finish_case(obj) else OWN_MATERIAL)
        note(obj, kind, changed)
        return
    if kind == 'person':
        done = person(obj, changed)
        refuse(obj, kind, None if done else OWN_MATERIAL)
        note(obj, kind)
        if not changed & {'height', 'build'} and (interactive or obj.get('ne_rig_ver') == 2):  # a button adds missing fingers
            return
    moves = movement(obj)[0] if kind == 'person' else kind if kind in MOVEMENTS else None
    try:
        if kind == 'bookcase':
            bookcase(obj)
        elif kind in OBJECTS:
            scene = context.scene

            def done(shown):
                refuse(obj, kind, None if shown else OWN_MATERIAL)
                follow_look(scene, obj)

            rebuild_object(obj, kind, interactive=interactive, done=done)
            note(obj, kind)
            return
        else:
            update_walk(context, obj, live=interactive, every=kind == 'person')
    except ValueError as error:
        if not interactive and kind != 'person':
            raise
        refuse(obj, moves or kind, str(error))
    else:
        note(obj, kind)
        refuse(obj, moves or kind)


def _assign(obj, kind, values):
    group = settings(obj, kind)
    _batch.add(obj)
    try:
        for key, value in values.items():
            setattr(group, key, value)
    finally:
        _batch.remove(obj)


def apply(context, obj, kind, values, name=''):
    """Take over all values, or none if the object refuses them. `name` is the preset they come from."""
    validate(kind, values)
    old, kept = read(obj, kind), obj.get('ne_presets', '{}')
    if name:
        remember(obj, kind, name, values)
    changed = set(values) if kind in (*SCENE, 'material') else {k for k in values if not equal(old[k], values[k])}
    _assign(obj, kind, values)
    try:
        refresh(context, obj, kind, changed, interactive=False)
    except ValueError:
        _assign(obj, kind, old)
        obj['ne_presets'] = kept
        raise


def property_for(kind, f):
    def changed(group, context):
        owner = group.id_data
        if owner in _batch:
            return
        if noted(owner, kind, f.name):
            if noted(owner, kind):
                refuse(owner, kind)
            return
        if kind in SCENE:
            refresh(context, owner, kind, {f.name})
        elif kind == 'material':
            if owner.get('ne_material'):
                refresh(context, owner, kind, {f.name})
        elif owner.get('ne_kind'):
            refresh(context, owner, kind, {f.name}, interactive=True)

    args = dict(name=f.label, description=f.tooltip, default=f.default, update=changed, options=set())
    if f.unit == 'choice':
        return props.EnumProperty(items=[(n, n, '') for n in f.limits], **args)
    if f.unit == 'bool':
        return props.BoolProperty(**args)
    low, high = f.hard or f.limits
    args.update(min=low, max=high, soft_min=f.limits[0], soft_max=f.limits[1])
    if f.unit == 'count':
        return props.IntProperty(**args)
    if f.unit == 'rgb':
        return props.FloatVectorProperty(size=3, subtype='COLOR', **args)
    units = {'m': 'LENGTH', 'rad': 'ROTATION', 's': 'TIME_ABSOLUTE', 'm/s': 'VELOCITY'}
    return props.FloatProperty(subtype=UNITS[f.unit], unit=units.get(f.unit, 'NONE'),
                               precision={'m': 3, '%': 0}.get(f.unit, 2), **args)


GROUPS = {kind: type('NE_' + ''.join(w.title() for w in kind.split('_')), (bpy.types.PropertyGroup,), {
    '__annotations__': {f.name: property_for(kind, f) for f in rows}
}) for kind, rows in OPTION_TABLES.items()}


class NE_Preset(bpy.types.PropertyGroup):
    kind: props.StringProperty()
    text: props.StringProperty()


def _owner_type(kind):
    if kind in SCENE:
        return bpy.types.Scene
    return bpy.types.Material if kind == 'material' else bpy.types.Object


def _target_changed(obj, context):
    if obj.get('ne_kind') == 'person' and obj not in _batch:
        refresh(context, obj, movement(obj)[0], {'ne_path'})


def _poll_curve(self, obj):
    return obj.type == 'CURVE'


def _poll_mesh(self, obj):
    return obj.type == 'MESH'


def _poll_rail(self, obj):
    return obj.type in {'CURVE', 'MESH'}


def register():
    for kind, group in GROUPS.items():
        bpy.utils.register_class(group)
        setattr(_owner_type(kind), 'ne_' + kind, props.PointerProperty(type=group))
    bpy.utils.register_class(NE_Preset)
    marker = 'The {} of the walk, 0.5 to 20 m apart and level with each other'
    bpy.types.Object.ne_start = props.PointerProperty(
        name='Start', type=bpy.types.Object, description=marker.format('beginning'))
    bpy.types.Object.ne_finish = props.PointerProperty(
        name='Finish', type=bpy.types.Object, description=marker.format('end'))
    bpy.types.Object.ne_path = props.PointerProperty(
        name='Path', type=bpy.types.Object, poll=_poll_curve, update=_target_changed,
        description='A curve to walk along, instead of Start and Finish',
    )
    bpy.types.Object.ne_face = props.PointerProperty(
        name='Face', type=bpy.types.Object, update=_target_changed,
        description='An object to turn to, instead of the angle',
    )
    bpy.types.Object.ne_step = props.IntProperty(name='Movement', min=0, update=show_step, options=set())
    bpy.types.Object.ne_ground = props.PointerProperty(
        name='Ground', type=bpy.types.Object, poll=_poll_mesh, update=_target_changed,
        description='The mesh to walk on, for stairs and slopes',
    )
    bpy.types.Object.ne_rail = props.PointerProperty(
        name='Handrail', type=bpy.types.Object, poll=_poll_rail, update=_target_changed,
        description='A curve or edge that a hand rests on',
    )
    bpy.types.Scene.ne_saved = props.CollectionProperty(type=NE_Preset)
    bpy.types.WindowManager.ne_search = props.StringProperty(
        name='Search', description='Find objects and movements to add, and settings of what is selected', options={'SKIP_SAVE', 'TEXTEDIT_UPDATE'})


def unregister():
    del bpy.types.WindowManager.ne_search
    del bpy.types.Scene.ne_saved
    del bpy.types.Object.ne_step
    del bpy.types.Object.ne_face
    del bpy.types.Object.ne_rail
    del bpy.types.Object.ne_ground
    del bpy.types.Object.ne_path
    del bpy.types.Object.ne_finish
    del bpy.types.Object.ne_start
    bpy.utils.unregister_class(NE_Preset)
    for kind, group in reversed(GROUPS.items()):
        delattr(_owner_type(kind), 'ne_' + kind)
        bpy.utils.unregister_class(group)
