# SPDX-License-Identifier: GPL-3.0-or-later
"""Operators for the engine's detailed character and an existing armature."""
import bpy
from bpy import props

from .settings import select


class NENGINE_OT_use_own_rig(bpy.types.Operator):
    """Fit a walk to a local humanoid armature, preserving its rest pose"""
    bl_idname = 'nengine.use_own_rig'
    bl_label = 'Use My Own Rig'
    bl_options = {'UNDO'}

    @classmethod
    def poll(cls, context):
        obj = context.active_object
        return bool(context.mode == 'OBJECT' and obj and obj.type == 'ARMATURE' and obj.is_editable
                    and not obj.get('ne_look') and not obj.get('ne_kind'))

    def execute(self, context):
        from ..options.retarget import adopt_own_rig
        rig = context.active_object
        if rig.animation_data and (rig.animation_data.action or rig.animation_data.nla_tracks):
            self.report({'ERROR'}, 'Use a copy of the armature without an active Action or NLA tracks')
            return {'CANCELLED'}
        try:
            profile = adopt_own_rig(context, rig)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        select(context, rig)
        self.report({'INFO'}, f"Mapped {len(profile.mapping)} bones on {rig.name}")
        return {'FINISHED'}


class NENGINE_OT_detailed_person(bpy.types.Operator):
    """Add the detailed NEngine figure at the cursor, with articulated fingers and deforming clothes"""
    bl_idname = 'nengine.detailed_person'
    bl_label = 'Detailed Person'
    bl_options = {'REGISTER', 'UNDO'}

    height: props.FloatProperty(name='Height', subtype='DISTANCE', min=1.45, max=2.05, default=1.72)

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT'

    def execute(self, context):
        from ..scene.movements import add_person
        rig = add_person(context.collection, {'height': round(self.height, 5)})
        rig.location = context.scene.cursor.location
        select(context, rig)
        return {'FINISHED'}


CLASSES = NENGINE_OT_use_own_rig, NENGINE_OT_detailed_person
