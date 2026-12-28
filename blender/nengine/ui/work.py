# SPDX-License-Identifier: GPL-3.0-or-later
"""Work that takes longer than a moment. It goes on in steps while Blender stays usable, and can be cancelled."""
from time import monotonic, sleep

from textwrap import wrap

import bpy

from .. import own
from ..options import LABELS, sequence
from ..options.animation import checks

running = None  # the job that the sidebar shows


class Steps:
    """A generator as a job: `poll` until it returns False. It yields what it does and how much of the work is done."""

    def __init__(self, steps):
        self.steps, self.start = steps, monotonic()
        self.state, self.error, self.doing, self.share = 'running', '', 'Starting', 0

    @property
    def text(self):
        return f'{self.doing}, {monotonic()-self.start:.0f} s'

    def poll(self):
        if self.state == 'running':
            try:
                self.doing, self.share = next(self.steps)
            except StopIteration:
                self.state = 'done'
            except (ValueError, ReferenceError) as error:
                self.state = 'failed'
                self.error = str(error) if isinstance(error, ValueError) else 'The person was changed or removed meanwhile'
        return self.state == 'running'

    def close(self):
        if self.state == 'running':
            self.steps.close()
            self.state = 'cancelled'


def begin(context, rig, kind, values, needs, name=''):
    """Add a movement to a person. This is the only place where the interface starts one.

    Returns None if the movement is there at once. Otherwise a job with `poll`, `text`, `state`, `error` and `close`,
    and with `finish(context)` to put the result into the scene. Until then everything stays as it was.
    """
    sequence.add(context, rig, kind, values, needs, name)


def bake(context, rig):
    """The job that bakes every movement which is still a preview, and then checks them all."""
    return Steps(_bake(context, rig.name))


def _bake(context, name):
    def person():
        rig = context.scene.objects.get(name)
        if rig is None:
            raise ReferenceError
        return rig

    steps, chosen = sequence.read(person())
    sequence.show(person(), steps[chosen])
    # Keys edited by hand are only made anew for the movement that the user has chosen.
    todo = [k for k, s in enumerate(steps) if k == chosen or not s.old.get('ne_final') and not own.changed(s.old)]
    values, needs = steps[chosen].values, steps[chosen].needs
    try:
        for n, k in enumerate(todo):
            steps, _ = sequence.read(person())
            if k == chosen:
                steps[k].values, steps[k].needs = values, needs
            yield f'Baking {LABELS[steps[k].kind]}, {n+1} of {len(todo)}', n/len(todo)
            sequence.update(context, person(), steps, k, final=True, replace=k == chosen)
    finally:
        if name in context.scene.objects:
            person().ne_step = chosen
    yield from _check(context, person())


def check(context, rig, frames=None):
    """The job that looks for sliding or sinking feet in all movements, within `frames`."""
    return Steps(_check(context, rig, frames))


def _check(context, rig, frames=None):
    for action, k, count in checks(context, rig, frames):
        yield f'Checking {LABELS[action.get("ne_movement", "walk")]}, {k+1} of {count}', k/count


class Runs:
    """For operators: do the work of a job. In a window the user can go on meanwhile, and Esc or Cancel ends it."""

    def run(self, context, job):
        global running
        self.job = job
        if job is None:
            return self.end(context)
        if bpy.app.background or context.window is None:
            while job.poll():
                if not isinstance(job, Steps):
                    sleep(0.1)
            return self.end(context)
        running = job
        self.timer = context.window_manager.event_timer_add(0.1, window=context.window)
        context.window_manager.modal_handler_add(self)
        return {'RUNNING_MODAL'}

    def modal(self, context, event):
        global running
        if event.type == 'ESC' and event.value == 'PRESS':
            self.job.close()
        elif event.type != 'TIMER' or context.mode != 'OBJECT' and self.job.state == 'running':
            return {'PASS_THROUGH'}
        going = self.job.poll()
        for area in context.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()
        if going:
            return {'RUNNING_MODAL'}
        context.window_manager.event_timer_remove(self.timer)
        running = None
        return self.end(context)

    def end(self, context):
        job = self.job
        if job and job.state == 'done' and hasattr(job, 'finish'):
            try:
                job.finish(context)
            except ValueError as error:
                job.state, job.error = 'failed', str(error)
        if job is None or job.state == 'done':
            return {'FINISHED'}
        if job.state == 'failed':
            self.report({'ERROR'}, job.error)
        else:
            self.report({'INFO'}, 'Cancelled. What was there before is still in place')
        # Undo must know about the movements that are already baked.
        return {'FINISHED'} if isinstance(job, Steps) and job.share else {'CANCELLED'}


class NENGINE_OT_cancel(bpy.types.Operator):
    """End the work that is going on. What was there before stays"""
    bl_idname = 'nengine.cancel'
    bl_label = 'Cancel'
    bl_options = {'INTERNAL'}

    @classmethod
    def poll(cls, context):
        return running is not None

    def execute(self, context):
        running.close()
        return {'FINISHED'}


def width(context):
    return context.region.width/context.preferences.system.ui_scale


def narrow(context):
    """True if two things no longer fit beside each other."""
    return width(context) < 260


def tell(layout, context, text, icon='INFO'):
    """A sentence in as many lines as the sidebar needs for it."""
    letters = int(width(context)/6.6) - 7
    column = layout.column(align=True)
    for k, line in enumerate(wrap(text, max(letters, 12))):
        column.label(text=line, icon='BLANK1' if k else icon)


def draw(layout):
    """The progress of the work, if there is any."""
    if running is None:
        return False
    column = layout.column(align=True)
    column.progress(text=running.text, factor=getattr(running, 'share', 0))
    column.operator('nengine.cancel', icon='X')
    return True


@bpy.app.handlers.persistent
def forget(*_):
    """Another file is opened while something is going on."""
    global running
    if running:
        running.close()
        running = None
