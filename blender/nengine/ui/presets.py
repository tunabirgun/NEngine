# SPDX-License-Identifier: GPL-3.0-or-later
"""Presets of the add-on and of the user, the same way for people, movements, objects, materials and the look.

The user's presets are files in Blender's own folder for presets, so they are there in every new file. The settings of
the chosen one are also kept with the object, to show what was changed since, and to go back.
"""
from pathlib import Path

import bpy
from bpy import props
from bpy_extras.io_utils import ExportHelper, ImportHelper

from ..options import LABELS, decode, encode, mix
from ..options.animation import walk_strips
from ..options.movements import ALONE, MOVEMENTS
from .settings import SCENE, apply, base, choices, equal, read, remember, targets


def folder(kind, create=False):
    return Path(bpy.utils.user_resource('SCRIPTS', path=str(Path('presets', 'nengine', kind)), create=create))


def saved(scene, kind):
    """The user's presets as {name: text}: those in the user folder, and those that older versions kept in the scene."""
    out = {p.name: p.text for p in scene.ne_saved if p.kind == kind}
    for path in sorted(folder(kind).glob('*.json')):
        try:
            text = path.read_text(encoding='utf8')
            out[decode(kind, text)[0]] = text
        except (OSError, ValueError):
            continue  # not one of ours, or damaged
    return out


def store(kind, name, values):
    path = folder(kind, create=True)/(bpy.path.clean_name(name) + '.json')
    if path.exists():
        path = path.with_stem(f'{path.stem}_{len(list(path.parent.iterdir()))}')
    path.write_text(encode(kind, name, values), encoding='utf8')


def owners(op, context):
    """What the settings of this operator belong to, the active one first. None with a message."""
    found = [o for o in targets(context, op.kind) if o.is_editable]
    if found and (context.mode == 'OBJECT' or op.kind in (*SCENE, 'material')):
        return found
    op.report({'ERROR'}, f"Select an editable {LABELS.get(op.kind, op.kind).lower()} in Object Mode")


def change(op, context, values, name=''):
    """Apply `values(obj)` to all chosen objects of the kind. One that refuses stays as it was."""
    found = owners(op, context)
    if not found:
        return {'CANCELLED'}
    errors = []
    for obj in found:
        try:
            apply(context, obj, op.kind, values(obj), name)
        except ValueError as error:
            errors.append(str(error) if len(found) == 1 else f'{obj.name}: {error}')
    if errors:
        op.report({'ERROR' if len(errors) == len(found) else 'WARNING'}, '. '.join(errors))
    return {'CANCELLED'} if len(errors) == len(found) else {'FINISHED'}


class NENGINE_OT_choose(bpy.types.Operator):
    """Use this preset for everything of the kind that is selected"""
    bl_idname = 'nengine.choose'
    bl_label = 'Apply Preset'
    bl_options = {'REGISTER', 'UNDO'}

    kind: props.StringProperty(options={'HIDDEN'})
    choice: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})
    saved: props.BoolProperty(options={'HIDDEN', 'SKIP_SAVE'})
    amount: props.FloatProperty(name='Mix', min=0, max=1, default=1, subtype='FACTOR', options={'SKIP_SAVE'},
                                description='How far to go from the present settings to the preset')

    def execute(self, context):
        found = owners(self, context)
        if not found:
            return {'CANCELLED'}
        known = choices(found[0], self.kind)
        name = self.choice or next(iter(known))
        try:
            values = decode(self.kind, saved(context.scene, self.kind)[name])[1] if self.saved else known[name]
        except (KeyError, ValueError):
            self.report({'ERROR'}, 'This preset is no longer there')
            return {'CANCELLED'}
        if self.choice and self.amount < 1:
            return change(self, context, lambda obj: mix(self.kind, read(obj, self.kind), values, self.amount))
        return change(self, context, lambda obj: values, name)


class NENGINE_OT_reset(bpy.types.Operator):
    """Go back to the value of the preset"""
    bl_idname = 'nengine.reset'
    bl_label = 'Reset to Preset'
    bl_options = {'UNDO'}

    kind: props.StringProperty(options={'HIDDEN'})
    field: props.StringProperty(options={'HIDDEN', 'SKIP_SAVE'})

    def execute(self, context):
        def values(obj):
            chosen = base(obj, self.kind)[1]
            return {**read(obj, self.kind), self.field: chosen[self.field]} if self.field else chosen
        return change(self, context, values)


class NENGINE_OT_save_preset(bpy.types.Operator):
    """Keep these settings under a name, for this and all other files"""
    bl_idname = 'nengine.save_preset'
    bl_label = 'Save as Preset'
    bl_options = {'UNDO'}

    kind: props.StringProperty(options={'HIDDEN'})
    title: props.StringProperty(name='Name', maxlen=48)

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        name, found = self.title.strip(), owners(self, context)
        if not found:
            return {'CANCELLED'}
        if not name or name in choices(found[0], self.kind) or name in saved(context.scene, self.kind):
            self.report({'ERROR'}, "Choose a new preset name")
            return {'CANCELLED'}
        values = read(found[0], self.kind)
        try:
            store(self.kind, name, values)
        except OSError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        remember(found[0], self.kind, name, values)
        return {'FINISHED'}


class NENGINE_OT_remove_preset(bpy.types.Operator):
    """Take this preset of yours out of the list. What was made with it stays as it is"""
    bl_idname = 'nengine.remove_preset'
    bl_label = 'Remove Preset'
    bl_options = {'UNDO'}

    kind: props.StringProperty(options={'HIDDEN'})
    title: props.StringProperty(options={'HIDDEN'})

    def invoke(self, context, event):
        return context.window_manager.invoke_confirm(self, event, title=f'Remove the preset "{self.title}"?', confirm_text='Remove')

    def execute(self, context):
        entries = context.scene.ne_saved
        for k in reversed([k for k, p in enumerate(entries) if p.kind == self.kind and p.name == self.title]):
            entries.remove(k)
        for path in folder(self.kind).glob('*.json'):
            try:
                if decode(self.kind, path.read_text(encoding='utf8'))[0] == self.title:
                    path.unlink()
            except (OSError, ValueError):
                continue
        return {'FINISHED'}


class NENGINE_OT_export_preset(bpy.types.Operator, ExportHelper):
    """Share these settings as a JSON file"""
    bl_idname = 'nengine.export_preset'
    bl_label = 'Export Preset'
    filename_ext = '.json'
    filter_glob: props.StringProperty(default='*.json', options={'HIDDEN'})
    kind: props.StringProperty(options={'HIDDEN'})

    def execute(self, context):
        path, found = Path(self.filepath), owners(self, context)
        if not found:
            return {'CANCELLED'}
        try:
            path.write_text(encode(self.kind, path.stem[:48], read(found[0], self.kind)), encoding='utf8')
        except OSError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        return {'FINISHED'}


class NENGINE_OT_import_preset(bpy.types.Operator, ImportHelper):
    """Read a shared preset, then blend it with the current settings"""
    bl_idname = 'nengine.import_preset'
    bl_label = 'Import Preset'
    bl_options = {'UNDO'}
    filter_glob: props.StringProperty(default='*.json', options={'HIDDEN'})
    kind: props.StringProperty(options={'HIDDEN'})
    amount: props.FloatProperty(name='Mix', subtype='FACTOR', min=0, max=1, default=1)

    def execute(self, context):
        try:
            path = Path(self.filepath)
            if path.stat().st_size > 65536:
                raise ValueError("Choose a preset smaller than 64 KB")
            name, values = decode(self.kind, path.read_text(encoding='utf8'))
        except (OSError, ValueError, OverflowError, RecursionError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        found = targets(context, self.kind)
        known = choices(found[0], self.kind) if found else {}
        known.update((n, decode(self.kind, text)[1]) for n, text in saved(context.scene, self.kind).items())
        label, i = name, 1
        while label in known and not all(equal(known[label][k], v) for k, v in values.items()):
            label = f'{name[:40]} {i}'
            i += 1
        done = change(self, context, lambda obj: mix(self.kind, read(obj, self.kind), values, self.amount), label if self.amount == 1 else '')
        if done == {'FINISHED'} and label not in known:
            try:
                store(self.kind, label, values)
            except OSError as error:
                self.report({'WARNING'}, str(error))
        return done


class NENGINE_MT_presets(bpy.types.Menu):
    """Choose, keep or share settings"""
    bl_idname = 'NENGINE_MT_presets'
    bl_label = 'Presets'

    def draw(self, context):
        layout, kind = self.layout, context.ne_kind
        first = targets(context, kind)[0]
        several = kind in MOVEMENTS and len(walk_strips(first)) > 1
        for name in choices(first, kind):
            if several and (kind, name) in ALONE:
                continue
            op = layout.operator('nengine.choose', text=name)
            op.kind, op.choice = kind, name
        mine = saved(context.scene, kind)
        if mine:
            layout.separator()
        for name in mine:
            op = layout.operator('nengine.choose', text=name, icon='USER')
            op.kind, op.choice, op.saved = kind, name, True
        layout.separator()
        layout.operator('nengine.reset', icon='LOOP_BACK').kind = kind
        layout.operator('nengine.save_preset', text='Save as Preset...', icon='ADD').kind = kind
        name = base(first, kind)[0]
        if name in mine:
            op = layout.operator('nengine.remove_preset', text=f'Remove {name}', icon='REMOVE')
            op.kind, op.title = kind, name
        layout.separator()
        layout.operator('nengine.import_preset', text='Import...').kind = kind
        layout.operator('nengine.export_preset', text='Export...').kind = kind


CLASSES = (NENGINE_OT_choose, NENGINE_OT_reset, NENGINE_OT_save_preset, NENGINE_OT_remove_preset, NENGINE_OT_export_preset,
           NENGINE_OT_import_preset, NENGINE_MT_presets)
