# SPDX-License-Identifier: GPL-3.0-or-later
"""The movements of a person: buttons, the list in which they follow each other, baking and checking.

Buttons, menu and search are made from the table in options/movements.py.
"""
import json

import bpy
from bpy import props
from mathutils import Vector

from ..options import LABELS, decode, preset, presets, sequence
from ..options.animation import corrections, marker, update_walk, walk_strips
from ..options.movements import ALONE, MOVEMENTS
from . import settings, work
from .presets import saved
from .settings import movement, selected, target_for

FIRST = list(MOVEMENTS)[:8]  # the buttons that are always there
PROBLEMS = {'GAIT_SLIP': 'A foot slides while it stands', 'GAIT_SOLE_DEPTH': 'A shoe sinks into the floor',
            'ZERO_GAIT_COVERAGE': 'No steady strides to check'}


def people(context):
    """The selected people, the active one first. The marker of a person stands for the person."""
    found = [selected(context), *(o.parent if o.get('ne_body') else o for o in context.selected_objects)]
    return list(dict.fromkeys(o for o in found if o and o.get('ne_kind') == 'person' and o.is_editable))


def needs(context, rig, kind):
    """What a movement needs, from what is selected beside the person."""
    others = [o for o in context.selected_objects if o != rig and o.parent != rig and o.get('ne_kind') != 'person']
    others.sort(key=lambda o: o != context.active_object)
    names, out = MOVEMENTS[kind].needs, {}
    curve = next((o for o in others if o.type == 'CURVE'), None)
    if 'ne_path' in names and curve:
        out['ne_path'] = curve
    elif 'ne_finish' in names:
        own = [m for m in (rig.ne_start, rig.ne_finish) if m]
        out['ne_finish'] = next((o for o in others if o not in own), None)
    if 'ne_face' in names and others:
        out['ne_face'] = others[0]
    return out


def marker_ahead(rig, distance=3):
    """A new marker in front of the place where the person stands at the end."""
    here = sequence.end_of(rig)
    ahead = (here.to_3x3() @ Vector((0, -1, 0))).normalized()*distance
    return marker(rig.users_collection[0], 'Finish', here.translation + ahead)


class NENGINE_OT_move(work.Runs, bpy.types.Operator):
    bl_idname = 'nengine.move'
    bl_label = 'Add Movement'
    bl_options = {'UNDO'}

    kind: props.EnumProperty(items=[(k, m.label, m.tooltip) for k, m in MOVEMENTS.items()])
    choice: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})
    saved: props.BoolProperty(options={'HIDDEN', 'SKIP_SAVE'})

    @classmethod
    def poll(cls, context):
        if context.mode == 'OBJECT' and work.running is None and people(context):
            return True
        cls.poll_message_set('Select a person first, in Object Mode')
        return False

    @classmethod
    def description(cls, context, properties):
        return MOVEMENTS[properties.kind].tooltip + '. It follows the last movement of the person'

    def execute(self, context):
        try:
            values = decode(self.kind, saved(context.scene, self.kind)[self.choice])[1] if self.saved else preset(self.kind, self.choice or None)
        except (KeyError, ValueError):
            self.report({'ERROR'}, 'This preset is no longer there')
            return {'CANCELLED'}
        done, errors, found = None, [], people(context)
        for rig in found:
            wanted, made = needs(context, rig, self.kind), None
            if 'ne_finish' in wanted and wanted['ne_finish'] is None:
                made = wanted['ne_finish'] = marker_ahead(rig)
            try:
                job = work.begin(context, rig, self.kind, values, wanted, self.choice or presets(self.kind)[0])
            except ValueError as error:
                errors.append(str(error) if len(found) == 1 else f'{rig.name}: {error}')
                if made:
                    bpy.data.objects.remove(made)
                continue
            settings.show_step(rig)
            done = self.run(context, job)
        if errors:
            self.report({'WARNING' if done else 'ERROR'}, '. '.join(errors))
        context.window_manager.ne_search = ''
        return done or {'CANCELLED'}


class NENGINE_OT_steps(bpy.types.Operator):
    bl_idname = 'nengine.steps'
    bl_label = 'Change Sequence'
    bl_options = {'UNDO'}

    operation: props.EnumProperty(items=[
        ('REMOVE', 'Remove', 'Take the chosen movement out of the sequence. Keys edited by hand stay in the file'),
        ('UP', 'Move Up', 'Let the chosen movement come before the one above it'),
        ('DOWN', 'Move Down', 'Let the chosen movement come after the one below it')])

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and work.running is None and bool(people(context))

    @classmethod
    def description(cls, context, properties):
        return cls.bl_rna.properties['operation'].enum_items[properties.operation].description

    def execute(self, context):
        rig = people(context)[0]
        k = sequence.read(rig)[1]
        try:
            if self.operation == 'REMOVE':
                sequence.remove(context, rig, k)
            else:
                sequence.move(context, rig, k, -1 if self.operation == 'UP' else 1)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        settings.show_step(rig)
        return {'FINISHED'}


class NENGINE_OT_motion(work.Runs, bpy.types.Operator):
    bl_idname = 'nengine.motion'
    bl_label = 'Update Movement'
    bl_options = {'UNDO'}

    operation: props.EnumProperty(items=[
        ('PREVIEW', 'Update Movement', 'Make the chosen movement again from its settings and markers. Keys edited by hand stay in the file'),
        ('BAKE', 'Bake & Check', 'Calculate every movement exactly and look for sliding or sinking feet. Movements with keys edited by hand stay as they are'),
        ('CHECK', 'Check', 'Look for sliding or sinking feet, in the preview range if there is one'),
        ('EDIT', 'Edit by Hand', 'Pose the person on a layer of its own. It stays on top when the movements are made anew')])

    @classmethod
    def poll(cls, context):
        rig = target_for(context, 'walk')
        return context.mode == 'OBJECT' and work.running is None and bool(rig and rig.is_editable)

    @classmethod
    def description(cls, context, properties):
        return cls.bl_rna.properties['operation'].enum_items[properties.operation].description

    def execute(self, context):
        rig, scene = selected(context), context.scene
        kind = movement(rig)[0]
        try:
            if rig.get('ne_retarget') and self.operation in {'PREVIEW', 'BAKE'}:
                update_walk(context, rig, final=self.operation == 'BAKE', replace=True)
                settings.note(rig, 'walk')
                settings.refuse(rig, 'walk')
                return {'FINISHED'}
            if self.operation == 'BAKE':
                sequence.read(rig)
                return self.run(context, work.bake(context, rig))
            if self.operation == 'EDIT':
                corrections(rig)
                settings.select(context, rig)
            elif self.operation == 'CHECK':
                frames = (scene.frame_preview_start, scene.frame_preview_end) if scene.use_preview_range else None
                return self.run(context, work.check(context, rig, frames))
            else:
                update_walk(context, rig, replace=True)
                settings.note(rig, kind)
                settings.refuse(rig, kind)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        return {'FINISHED'}

    def end(self, context):
        done = super().end(context)
        rig = selected(context)
        if rig and self.job.state == 'done':
            settings.note(rig, movement(rig)[0])
            settings.refuse(rig, movement(rig)[0])
        return done


class NENGINE_MT_movements(bpy.types.Menu):
    """All movements with their presets. Type to search"""
    bl_idname = 'NENGINE_MT_movements'
    bl_label = 'All Movements'
    bl_options = {'SEARCH_ON_KEY_PRESS'}

    def draw(self, context):
        row = self.layout.row()
        groups = {}
        for kind, m in MOVEMENTS.items():
            groups.setdefault(m.group, []).append(kind)
        for group, kinds in groups.items():
            column = row.column()
            column.label(text=group)
            column.separator()
            for kind in kinds:
                draw_choices(column, kind, saved(context.scene, kind))


def choices(kind, mine=()):
    """(text, preset, saved by the user) for each way to do a movement."""
    label = MOVEMENTS[kind].label
    for k, name in enumerate((*presets(kind), *mine)):
        if (kind, name) not in ALONE:
            yield label if not k else f'{label}, {name}', name, k >= len(presets(kind))


def draw_choices(layout, kind, mine=(), query=''):
    shown = [c for c in choices(kind, mine) if all(w in f'{c[0]} {MOVEMENTS[kind].group}'.casefold() for w in query.casefold().split())]
    for text, name, own in shown:
        op = layout.operator('nengine.move', text=text, icon='USER' if own else MOVEMENTS[kind].icon)
        op.kind, op.choice, op.saved = kind, name, own
    return bool(shown)


class NENGINE_UL_steps(bpy.types.UIList):
    """The movements in the order in which they are played"""
    def draw_item(self, context, layout, data, strip, icon, active_data, active_property, index):
        draw_step(layout, context, strip.action, strip.frame_end-strip.frame_start)

    def filter_items(self, context, data, name):
        return [], []


def draw_step(layout, context, action, frames):
    kind = action.get('ne_movement', 'walk') if action else 'walk'
    name = json.loads(action.get('ne_preset', '["", 0]'))[0] if action else ''
    row = layout.row()
    row.label(text=LABELS[kind] if name in ('', presets(kind)[0]) else f'{LABELS[kind]}, {name}', icon=MOVEMENTS[kind].icon)
    if work.narrow(context):
        return
    row = row.row()
    row.alignment = 'RIGHT'
    row.label(text=f'{frames*context.scene.render.fps_base/context.scene.render.fps:.1f} s')


def draw_movement(layout, context):
    """Buttons and list. Without a person the buttons are grey and say why."""
    found = people(context)
    if work.draw(layout):
        return
    if found and found[0].get('ne_retarget'):
        layout.label(text='Walk on ' + found[0].name, icon='ARMATURE_DATA')
        return
    if not found:
        if context.object and context.object.type == 'ARMATURE' and not context.object.get('ne_look'):
            layout.operator('nengine.use_own_rig', icon='ARMATURE_DATA')
        else:
            work.tell(layout, context, 'Select a person to move them')
    grid = layout.grid_flow(row_major=True, columns=1 if work.narrow(context) else 2, even_columns=True, align=True)
    for kind in FIRST:
        op = grid.operator('nengine.move', text=MOVEMENTS[kind].label, icon=MOVEMENTS[kind].icon)
        op.kind, op.choice = kind, ''
    row = layout.row()
    row.enabled = bool(found)
    row.menu('NENGINE_MT_movements', icon='VIEWZOOM')
    if not found:
        return
    rig = found[0]
    strips = walk_strips(rig)
    layout.label(text='Sequence')
    row = layout.row()
    if strips:
        track = next(t for t in rig.animation_data.nla_tracks if strips[0] in t.strips[:])
        row.template_list('NENGINE_UL_steps', '', track, 'strips', rig, 'ne_step', rows=min(max(len(strips), 3), 9))
        column = row.column(align=True)
        column.operator('nengine.steps', text='', icon='REMOVE').operation = 'REMOVE'
        column.separator()
        column.operator('nengine.steps', text='', icon='TRIA_UP').operation = 'UP'
        column.operator('nengine.steps', text='', icon='TRIA_DOWN').operation = 'DOWN'
        last = max(s.frame_end for s in strips if not s.action or s.action.get('ne_movement') != 'idle') if any(
            s.action and s.action.get('ne_movement') != 'idle' for s in strips) else 0
    else:
        action = movement(rig)[1]
        if action is None:
            row.label(text='No movement yet')
            return
        first, last = action.curve_frame_range
        draw_step(row.box(), context, action, last-first)
        last = 0 if action.get('ne_movement') == 'idle' else last
    if round(last) > context.scene.frame_end:
        narrow = work.narrow(context)
        op = layout.operator('wm.context_set_int', text=f"Extend {'' if narrow else 'Scene '}to Frame {round(last)}", icon='NONE' if narrow else 'ERROR')
        op.data_path, op.value = 'scene.frame_end', round(last)


def draw_needs(layout, context, rig, kind):
    """The markers of the movement. A missing one is red."""
    if kind == 'idle' and rig.ne_step >= len(walk_strips(rig))-1:
        work.tell(layout, context, 'The last movement goes on until the scene ends')
    names = [n for n in MOVEMENTS[kind].needs if n != 'ne_start' or rig.ne_step == 0]
    if kind == 'walk':
        names.extend(('ne_ground', 'ne_rail'))
    if not names:
        return
    column = layout.column()
    column.use_property_split, column.use_property_decorate = not work.narrow(context), False
    for name in names:
        if work.narrow(context):
            column.label(text=rig.bl_rna.properties[name].name)
        row = column.row()
        row.active = name not in ('ne_start', 'ne_finish') or not getattr(rig, 'ne_path')
        row.alert = kind == 'walk' and name == 'ne_finish' and not rig.ne_finish and not rig.ne_path
        row.prop(rig, name, text='' if work.narrow(context) else None)
    layout.operator('nengine.motion', text='Update Movement', icon='FILE_REFRESH').operation = 'PREVIEW'


def draw_bake(layout, context, rig):
    if work.draw(layout):
        return
    layout.operator('nengine.motion', text='Bake All Movements', icon='CHECKMARK').operation = 'BAKE'
    row = layout.column(align=True) if work.narrow(context) else layout.row(align=True)
    anim = rig.animation_data
    if anim and anim.action and not anim.action.get('ne_walk'):
        layout.label(text='Your own keys play on top', icon='NLA')
    else:
        row.operator('nengine.motion', text='Edit by Hand').operation = 'EDIT'
    column = layout.column(align=True)
    status = rig.get('ne_status', 'Preview')
    if status.startswith('{'):
        report = json.loads(status)
        for code in report['codes']:
            work.tell(column, context, PROBLEMS.get(code, code), 'ERROR')
        if not report['codes']:
            column.label(text='Checked, no problems', icon='CHECKMARK')
        work.tell(column, context, f"Feet slide {report['slip']:.2f} mm a frame and shoes sink {report['soleDepth']:.2f} mm. Up to 2 mm is fine", 'BLANK1')
    else:
        work.tell(column, context, 'Quick preview, not checked yet' if status == 'Preview' else status)


CLASSES = NENGINE_OT_move, NENGINE_OT_steps, NENGINE_OT_motion, NENGINE_MT_movements, NENGINE_UL_steps
