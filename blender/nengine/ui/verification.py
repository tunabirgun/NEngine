# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the three Blender motion checks together and keep the last report visible."""
import json

import bpy

from ..checks.motion import SCENE_REPORT_PROP
from . import work


class NENGINE_PT_verify(bpy.types.Panel):
    bl_label = "Motion Checks"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "NoeticEngine"

    def draw(self, context):
        layout, scene = self.layout, context.scene
        layout.prop(scene, 'ne_motion_loop')
        if scene.use_preview_range:
            layout.prop(scene, 'ne_motion_range')
        use_range = scene.use_preview_range and scene.ne_motion_range
        label = 'Check Motion in Range' if use_range else 'Check Motion'
        check = layout.operator('nengine.check_motion', text=label, icon='VIEWZOOM')
        check.use_preview_range, check.loop = use_range, scene.ne_motion_loop
        rig = context.object
        if rig and rig.get('ne_body'):
            rig = rig.parent
        if rig and getattr(rig, 'ne_ground', None):
            check.ground_object = rig.ne_ground.name
        raw = scene.get(SCENE_REPORT_PROP)
        if not raw:
            work.tell(layout, context, "Overlap, support and continuity")
            return
        try:
            report = json.loads(raw)
            results = report['categories']
            labels = {'no_unintended_overlap': 'Overlap', 'contact_and_support': 'Contact and support',
                      'continuity': 'Continuity'}
            values = [(label, results[key]['decision']) for key, label in labels.items()]
            spans = report['coverage']['evaluated_spans']
            interval = ', '.join(f'{a:g}–{b:g}' for a,b in spans)
        except (TypeError, ValueError, KeyError):
            work.tell(layout, context, 'Run a new check to update the report', 'INFO')
            return
        box = layout.box()
        work.tell(box, context, 'Last check, frames ' + interval)
        for label, decision in values:
            row = box.row()
            row.label(text=label)
            row.label(text=decision.title(), icon={'pass': 'CHECKMARK', 'fail': 'ERROR'}.get(decision.lower(), 'QUESTION'))
        if not report['coverage'].get('full_timeline', False):
            work.tell(box, context, 'Partial check. Check the whole scene before rendering.', 'INFO')
        name = scene.get('ne_motion_report_name')
        if name and name in bpy.data.texts:
            work.tell(box, context, f'Open {name} in the Text Editor for details')


def register():
    bpy.types.Scene.ne_motion_loop = bpy.props.BoolProperty(
        name="Loop", description="Include the interval from the last frame to the first")
    bpy.types.Scene.ne_motion_range = bpy.props.BoolProperty(
        name="Preview Range Only", description="Check just the preview range after a local edit")
    bpy.utils.register_class(NENGINE_PT_verify)


def unregister():
    bpy.utils.unregister_class(NENGINE_PT_verify)
    del bpy.types.Scene.ne_motion_range
    del bpy.types.Scene.ne_motion_loop
