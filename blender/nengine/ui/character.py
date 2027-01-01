# SPDX-License-Identifier: GPL-3.0-or-later
"""Operators for the engine's detailed character and an existing armature."""
import bpy
from bpy import props

from .settings import select
from ..scene.body_bags import BAG_ITEMS
from ..scene.gnm_shoes import SHOE_ITEMS
from ..scene.headwear import HAIR_ITEMS, FACE_ITEMS, EYEWEAR_ITEMS, HAT_ITEMS
from ..scene.outfit import OUTFIT_ITEMS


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
    """Add the detailed NoeticEngine figure at the cursor, with articulated fingers and deforming clothes"""
    bl_idname = 'nengine.detailed_person'
    bl_label = 'Detailed Person'
    bl_options = {'REGISTER', 'UNDO'}

    height: props.FloatProperty(name='Height', subtype='DISTANCE', min=1.45, max=2.05, default=1.72)
    coat: props.EnumProperty(name='Outerwear', items=[
        ('shirt', 'Shirt', ''), ('cardigan', 'Cardigan', ''), ('jacket', 'Jacket', ''),
        ('overcoat', 'Overcoat', ''), ('frockCoat', 'Frock coat', '')], default='shirt')

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT'

    def execute(self, context):
        from ..scene.movements import add_person
        rig = add_person(context.collection, {'height': round(self.height, 5), 'coat': self.coat})
        rig.location = context.scene.cursor.location
        select(context, rig)
        return {'FINISHED'}


class NENGINE_OT_gnm_body(bpy.types.Operator):
    """Bake a walk or the selected NoeticEngine performance onto a separate GNM Body v4.0 rig"""
    bl_idname = 'nengine.gnm_body'
    bl_label = 'GNM Body'
    bl_options = {'UNDO'}

    filepath: props.StringProperty(name='Body model', subtype='FILE_PATH')
    filter_glob: props.StringProperty(default='*.npz', options={'HIDDEN'})
    source: props.EnumProperty(name='Motion', items=[
        ('WALK', 'New Walk', 'Walk from the 3D cursor'),
        ('CARRY', 'Carry a Box', 'Fit both hands around a load and walk with it'),
        ('ROUTE', 'DIMOS Route', 'Follow numeric Z-up waypoints on a flat floor'),
        ('JOINTS', 'DIMOS Motion', 'Retarget world-space SMPL-X joint samples from a numeric NPZ'),
        ('HOLD', 'HOLD capture', 'A range of full-scale motion with estimated foot markers'),
        ('CMU', 'CMU capture', 'Carnegie Mellon MotionBuilder BVH'),
        ('RIG', 'Selected Person', 'Copy the scene or preview range, one metre beside the original'),
        ('CLIP', 'JavaScript Clip', 'Import a sampleBodyMotion JSON file at the cursor')])
    clip: props.StringProperty(name='Motion JSON', subtype='FILE_PATH')
    route: props.StringProperty(name='Waypoints', subtype='FILE_PATH')
    joints: props.StringProperty(name='Joint motion', subtype='FILE_PATH')
    capture: props.StringProperty(name='BVH file', subtype='FILE_PATH')
    free_wrists: props.BoolProperty(name='Clear hips and thighs', default=True,
        description='Adjust free hands in a single CMU take. Turn off for precise hand contacts')
    flat_floor: props.BoolProperty(name='Level floor', default=True,
        description='Use a floor at local height zero. Turn off to retain motion on slopes or steps')
    offset: props.FloatProperty(name='Start (s)', default=0, min=0)
    seconds: props.FloatProperty(name='Duration (s)', default=5, min=.1, max=120)
    mass: props.FloatProperty(name='Mass (kg)', default=3, min=.05, max=25)
    distance: props.FloatProperty(name='Distance', default=2, min=0.5, max=20, subtype='DISTANCE')
    pace: props.FloatProperty(name='Speed', default=1.12, min=0.5, max=1.8, unit='VELOCITY')
    height: props.FloatProperty(name='Height', default=1.72, min=1.40, max=2.15, subtype='DISTANCE')
    chest: props.FloatProperty(name='Chest', default=.95, min=.85, max=1.15)
    waist: props.FloatProperty(name='Waist', default=1., min=.85, max=1.15)
    hips: props.FloatProperty(name='Hips', default=.97, min=.85, max=1.15)
    reach: props.FloatProperty(name='Arm length', default=1., min=.85, max=1.15)
    outfit: props.EnumProperty(name='Outfit', items=OUTFIT_ITEMS, default='knit')
    shoes: props.EnumProperty(name='Footwear', items=SHOE_ITEMS, default='derby')
    hair: props.EnumProperty(name='Hair', items=HAIR_ITEMS, default='crop')
    hair_color: props.EnumProperty(name='Hair colour', items=[
        ('#3A2D25', 'Chestnut', ''), ('#191616', 'Black', ''), ('#794737', 'Auburn', ''),
        ('#B88C54', 'Honey', ''), ('#696967', 'Grey', ''), ('#DED7C9', 'Silver', '')])
    face: props.EnumProperty(name='Facial hair', items=FACE_ITEMS, default='none')
    glasses: props.BoolProperty(name='Round glasses', options={'HIDDEN'})
    eyewear: props.EnumProperty(name='Eyewear', items=EYEWEAR_ITEMS, default='none')
    hat: props.EnumProperty(name='Hat', items=HAT_ITEMS, default='none')
    bag: props.EnumProperty(name='Bag', items=BAG_ITEMS, default='none')
    cloth: props.BoolProperty(name='Simulate fabric', default=False,
        description='Simulate the top with pinned shoulders and collisions. Play from the first frame')

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT'

    def invoke(self, context, event):
        obj = context.object
        from pathlib import Path
        folder = context.scene.ne_motion_library.folder
        if folder and not self.filepath:
            model = Path(bpy.path.abspath(folder))/'gnm_body.npz'
            if model.is_file():
                self.filepath = str(model)
        if obj and (obj.get('ne_body') or (obj.type == 'ARMATURE' and obj.data.get('ne_rest'))):
            self.source = 'RIG'
        context.window_manager.fileselect_add(self)
        return {'RUNNING_MODAL'}

    def draw(self, context):
        self.layout.label(text='Choose gnm_body.npz')
        self.layout.prop(self, 'source')
        if self.source in {'WALK', 'CARRY'}:
            self.layout.prop(self, 'distance')
            self.layout.prop(self, 'pace')
            if self.source == 'CARRY':
                self.layout.prop(self, 'mass')
        elif self.source == 'ROUTE':
            self.layout.prop(self, 'route')
            self.layout.prop(self, 'pace')
        elif self.source == 'CLIP':
            self.layout.prop(self, 'clip')
        elif self.source == 'JOINTS':
            self.layout.prop(self, 'joints')
        elif self.source in {'HOLD', 'CMU'}:
            self.layout.prop(self, 'capture')
            self.layout.prop(self, 'offset')
            self.layout.prop(self, 'seconds')
        if self.source in {'HOLD', 'CMU', 'JOINTS', 'CLIP'}:
            self.layout.prop(self, 'flat_floor')
        if self.source == 'CMU':
            self.layout.prop(self, 'free_wrists')
        if self.source in {'WALK', 'CARRY'}:
            self.layout.prop(self, 'height')
        for key in ('chest', 'waist', 'hips', 'reach', 'outfit', 'shoes', 'hair', 'hair_color', 'face', 'eyewear', 'hat', 'bag', 'cloth'):
            self.layout.prop(self, key)

    def execute(self, context):
        import json
        from zipfile import BadZipFile
        from ..scene.gnm import bake_gnm_body
        from ..solver import Walk

        scene = context.scene
        try:
            options = dict(location=scene.cursor.location.copy())
            if self.source == 'RIG':
                obj = context.object
                motion = obj.parent if obj and obj.get('ne_body') else obj
                options = {}
                if scene.use_preview_range:
                    options.update(first=scene.frame_preview_start, last=scene.frame_preview_end)
            elif self.source == 'CLIP':
                with open(bpy.path.abspath(self.clip), encoding='utf-8') as stream:
                    motion = json.load(stream)
            elif self.source == 'ROUTE':
                from ..solver.dimos import load_waypoint_walk
                motion = load_waypoint_walk(bpy.path.abspath(self.route), pace=self.pace)
                options = {}
            elif self.source == 'JOINTS':
                from ..solver.dimos import load_joint_motion
                motion = load_joint_motion(bpy.path.abspath(self.joints))
                options = {}
            elif self.source in {'HOLD', 'CMU'}:
                from ..solver.cmu import load_cmu_motion
                from ..solver.hold import load_hold_motion
                path = bpy.path.abspath(self.capture)
                loader = load_hold_motion if self.source == 'HOLD' else load_cmu_motion
                motion = loader(path, start=self.offset, seconds=self.seconds, flat_floor=self.flat_floor)
                options = {}
            else:
                motion = Walk(distance=self.distance, pace=self.pace)
                options['height'] = round(self.height, 6)
                if self.source == 'CARRY':
                    from ..solver.load_motion import MassCarry
                    motion = MassCarry(motion, self.mass, size=tuple(v*1.72/options['height'] for v in (.40, .21, .24)))
            rig = bake_gnm_body(self.filepath, motion, **options,
                                chest=self.chest, waist=self.waist, hips=self.hips, reach=self.reach,
                                outfit=self.outfit, shoes=self.shoes, hair=self.hair, hair_color=self.hair_color,
                                glasses=self.eyewear if self.eyewear != 'none' else self.glasses,
                                bag=self.bag, cloth=self.cloth,
                                free_wrists=self.free_wrists,
                                flat_floor=self.source in {'WALK', 'CARRY', 'ROUTE'} or
                                (self.source != 'RIG' and self.flat_floor),
                                face=None if self.face == 'none' else self.face,
                                hat=None if self.hat == 'none' else self.hat)
        except (ValueError, OSError, KeyError, BadZipFile, EOFError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        if self.source == 'RIG':
            rig.location.x += 1
        select(context, rig)
        return {'FINISHED'}


class NENGINE_OT_winter_wear(bpy.types.Operator):
    """Fit accessories to the selected detailed person after applying movement"""
    bl_idname = 'nengine.winter_wear'
    bl_label = 'Winter Wear'
    bl_options = {'REGISTER', 'UNDO'}

    scarf: props.EnumProperty(name='Scarf', items=[
        ('none', 'None', ''), ('wrap', 'Wrap', ''), ('long', 'Long', ''),
        ('double', 'Double', ''), ('tucked', 'Tucked', '')], default='wrap')
    bag: props.EnumProperty(name='Bag', items=[
        ('none', 'None', ''), ('messenger', 'Rear messenger', ''), ('saddle', 'Front saddle', '')])
    umbrella: props.EnumProperty(name='Umbrella', items=[
        ('none', 'None', ''), ('L', 'Left hand', ''), ('R', 'Right hand', '')])
    neutral: props.BoolProperty(name='Hide eyes and nose', default=True)
    secondary: props.BoolProperty(name='Follow movement over scene range', default=True)
    seed: props.IntProperty(name='Variation', default=0, min=0)

    @classmethod
    def poll(cls, context):
        rig = context.active_object
        return bool(context.mode == 'OBJECT' and rig and rig.type == 'ARMATURE' and rig.is_editable
                    and 'ne_rest' in rig.data and not rig.get('ne_winter_outfit')
                    and any(child.get('ne_body') for child in rig.children))

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        from ..scene.winter_wear import attach_winter_wear
        rig = context.active_object
        choices = {key: value if value != 'none' else None for key, value in
                   [('scarf', self.scarf), ('bag', self.bag), ('umbrella', self.umbrella)]}
        if not any(choices.values()) and not self.neutral:
            return {'CANCELLED'}
        if self.secondary and rig.animation_data and rig.animation_data.action:
            choices.update(start=context.scene.frame_start, end=context.scene.frame_end)
        try:
            attach_winter_wear(rig, seed=self.seed, neutral_face=self.neutral, **choices)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        rig['ne_winter_outfit'] = True
        return {'FINISHED'}


CLASSES = NENGINE_OT_use_own_rig, NENGINE_OT_detailed_person, NENGINE_OT_gnm_body, NENGINE_OT_winter_wear
