# SPDX-License-Identifier: GPL-3.0-or-later
"""Gives a person a movement of the engine, or checks it, while Blender stays usable: the operators, their status line and Cancel."""
from textwrap import wrap

import bpy

from ..checks.missing import missing
from ..job import Refused

ADDON = __package__.rpartition('.')[0]
current = None  # the work on its way


class NENGINE_AP_preferences(bpy.types.AddonPreferences):
    bl_idname = ADDON

    processes: bpy.props.IntProperty(
        name='Background Blender Processes', default=1, min=1, max=6,
        description='Calculate a movement with at most this many processes. Fewer run if cores or memory are short')

    def draw(self, context):
        guide = self.layout.box()
        guide.label(text='Getting started', icon='INFO')
        for line in (
            'In the 3D Viewport, press N and open the NoeticEngine tab.',
            'Choose New Scene for a template or Starter Room for a walking example.',
            'Search in Add for objects or actions. Animated Groups starts at the current frame.',
            'Run Check Motion for overlap, contact and continuity. A range check covers only the selected span.',
            'Use Audio, Captions & Output in the viewport or Video Sequencer to finish the film.',
        ):
            for part in wrap(line, width=max(30, min(88, int(context.region.width / 9) - 12))):
                guide.label(text=part)
        scripts = self.layout.box()
        scripts.label(text='Python Console', icon='CONSOLE')
        scripts.label(text=f'from {ADDON} import api')
        scripts.label(text="api.object_types('chair')")
        scripts.label(text='list(api.TITLES.values())')
        self.layout.prop(self, 'processes')


def most(context):
    addon = context.preferences.addons.get(ADDON)
    return addon.preferences.processes if addon else 1


def busy():
    """The work on its way. Opening another file ends it."""
    return current if current and current.state == 'running' else None


def person(context):
    obj = context.object
    rig = obj.parent if obj and obj.get('ne_body') else obj
    return rig if rig and rig.get('ne_look') else None


def movements(self, context):
    from ..scene.movements import MOVEMENTS
    movements.items = [(k, title, f'Calculate "{title}" in the background') for k, (title, *_) in MOVEMENTS.items()]
    return movements.items  # Blender keeps no reference to the texts


class Runs:
    """For operators whose work goes on in the background: `begin` returns the job, `put` brings its result into the scene."""

    @classmethod
    def poll(cls, context):
        if busy():
            cls.poll_message_set('Something is already being calculated')
        return not busy() and context.mode in {'OBJECT', 'POSE'} and cls.fits(context)

    def start(self, context):
        try:
            return self.begin(context)
        except Refused as error:
            self.report({'ERROR'}, str(error))

    def end(self, context, job):
        if job.state == 'done':
            try:
                self.put(context, job)
                return {'FINISHED'}
            except Refused as error:
                job.error = str(error)
        self.report({'ERROR'} if job.error else {'INFO'}, job.error or 'Cancelled. What was there before is back')
        return {'CANCELLED'}

    def execute(self, context):
        job = self.start(context)
        if not job:
            return {'CANCELLED'}
        job.wait()
        return self.end(context, job)

    def invoke(self, context, event):
        global current
        if not context.window:
            return self.execute(context)
        self.job = current = self.start(context)
        if not self.job:
            return {'CANCELLED'}
        self.timer = context.window_manager.event_timer_add(0.1, window=context.window)
        context.window_manager.modal_handler_add(self)
        return {'RUNNING_MODAL'}

    def modal(self, context, event):
        global current
        if event.type == 'ESC' and event.value == 'PRESS':
            self.job.close()
        elif event.type != 'TIMER' or context.mode not in {'OBJECT', 'POSE'} and self.job.state == 'running':
            return {'PASS_THROUGH'}
        going = self.job.poll()
        for window in context.window_manager.windows:
            for area in window.screen.areas:
                if area.type == 'VIEW_3D':
                    area.tag_redraw()
        if going:
            return {'PASS_THROUGH'}
        context.window_manager.event_timer_remove(self.timer)
        current = None
        return self.end(context, self.job)


class NENGINE_OT_perform(Runs, bpy.types.Operator):
    """Calculate a movement for this person. The bones move first, the clothes follow. Esc cancels"""
    bl_idname = 'nengine.perform'
    bl_label = 'Perform Movement'
    bl_options = {'UNDO'}

    movement: bpy.props.EnumProperty(name='Movement', items=movements)

    @classmethod
    def fits(cls, context):
        return person(context) is not None

    def begin(self, context):
        from ..scene.movements import Movement
        return Movement(person(context), self.movement, most(context))

    def put(self, context, job):
        context.scene.frame_end = max(context.scene.frame_end, round(job.finish(context).frame_range[1]))


class NENGINE_OT_check(Runs, bpy.types.Operator):
    """Look in every frame for body parts that go through each other or through things, for jumps and for lost pieces. Esc cancels"""
    bl_idname = 'nengine.check'
    bl_label = 'Additional Scene Diagnostics'
    bl_options = {'REGISTER'}

    @classmethod
    def fits(cls, context):
        return bool(context.scene.objects)

    def begin(self, context):
        from ..checks.run import Check
        return Check(context.scene, most=most(context))

    def put(self, context, job):
        found = job.finish(context)
        name = context.scene.get('ne_detail_report_name','Movement Check')
        self.report({'WARNING' if found else 'INFO'},
                    f'{found[0]["text"]} ({len(found)} findings in "{name}")' if found
                    else f'No additional findings in "{name}"')


class NENGINE_OT_perform_cancel(bpy.types.Operator):
    """Stop calculating. What was there before comes back"""
    bl_idname = 'nengine.perform_cancel'
    bl_label = 'Cancel'
    bl_options = {'INTERNAL'}

    def execute(self, context):
        if current:
            current.close()
        return {'FINISHED'}


class NENGINE_PT_perform(bpy.types.Panel):
    bl_label = 'Detailed Figure'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'NoeticEngine'

    @classmethod
    def poll(cls, context):
        return busy() or person(context)

    def draw(self, context):
        if busy():
            self.layout.progress(text=current.text, factor=current.share)
            self.layout.operator('nengine.perform_cancel', icon='X')
        else:
            self.layout.operator_menu_enum('nengine.perform', 'movement')
            letters = int(context.region.width/context.preferences.system.ui_scale/6.6)-7
            for _, text in missing([person(context)], context.scene):
                lines = self.layout.column(align=True)
                for k, line in enumerate(wrap(text, max(letters, 12))):
                    lines.label(text=line, icon='BLANK1' if k else 'ERROR')


CLASSES = NENGINE_AP_preferences, NENGINE_OT_perform, NENGINE_OT_check, NENGINE_OT_perform_cancel, NENGINE_PT_perform


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)


def unregister():
    global current
    current = None
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
