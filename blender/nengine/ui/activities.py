# SPDX-License-Identifier: GPL-3.0-or-later
"""Search and bake NoeticEngine activities into independent, editable Blender collections."""
import bpy
from bpy import props

from ..scene.activities import GROUPS, TITLES
from ..scene.drinks import DRINKS, drink_label
from ..scene.activity_job import ActivityJob
from . import perform, settings, work

ITEMS = [(k,v,'Add '+v+' with its figures and objects') for k,v in TITLES.items()]
GROUP_ITEMS = [(name,name,'Browse '+name) for name in GROUPS]
DRINK_ITEMS = [(key, drink_label(key), f'{drink.seconds:g} seconds per cycle. Try {drink.sip_ml} mL per sip')
               for key, drink in DRINKS.items()]
STEPS = [('1','Every frame','Key every frame at the scene rate'),
         ('0.5','Half frames','Key an additional sample between each pair of frames'),
         ('3','Preview','Draft keys every third frame, preserving the end pose')]


class NE_ActionSettings(bpy.types.PropertyGroup):
    group: props.EnumProperty(name='Group',items=GROUP_ITEMS)
    height: props.FloatProperty(name='Height',subtype='DISTANCE',default=1.72,min=1.45,max=2.05)
    seed: props.IntProperty(name='Variation',min=0,max=999,default=3)
    distance: props.FloatProperty(name='Distance',default=3,subtype='DISTANCE',min=1,max=15)
    text: props.StringProperty(name='Text',default='the quiet room',maxlen=256)
    spacing: props.EnumProperty(name='Keys',items=STEPS)
    fluid: props.EnumProperty(name='Drink', items=DRINK_ITEMS, default='water')
    fill: props.FloatProperty(name='Initial Fill', subtype='FACTOR', min=.01, max=1., default=.72)
    sips: props.IntProperty(name='Sips', min=1, max=32, default=1)
    sip_ml: props.FloatProperty(name='mL per Sip', min=1, max=300, default=30)
    first: props.FloatProperty(name='Start in Action',default=0,min=0,subtype='TIME_ABSOLUTE')
    length: props.FloatProperty(name='Length',default=0,min=0,subtype='TIME_ABSOLUTE',
                                description='Seconds to add. Zero keeps the rest of the action')


class NENGINE_OT_activity(perform.Runs,bpy.types.Operator):
    """Create a new animated group at the 3D cursor, beginning at the current frame. Esc cancels"""
    bl_idname='nengine.activity'
    bl_label='Add Animated Group'
    bl_options={'UNDO'}

    action: props.EnumProperty(name='Action',items=ITEMS)

    @classmethod
    def fits(cls,context):
        return bool(context.mode=='OBJECT' and context.collection and context.collection.is_editable
                    and work.running is None)

    def begin(self,context):
        options=context.scene.ne_action_settings
        drink = {}
        if self.action in ('drink', 'sit_drink'):
            drink = dict(fluid=options.fluid, sips=options.sips, fill=options.fill, sip_ml=options.sip_ml)
        return ActivityJob(context,self.action,height=round(options.height,5),seed=options.seed,
                           distance=round(options.distance,5),text=options.text or 'the quiet room',
                           step=float(options.spacing),first_second=options.first,seconds=options.length, **drink)

    def put(self,context,job):
        group=job.finish(context)
        root=next(o for o in group.objects if o.get('ne_take'))
        if root.name in context.view_layer.objects and root.visible_get():
            settings.select(context,root)
        self.report({'INFO'}, f'{group.name} begins at frame {group["ne_start"]:g}')


def matches(query):
    words = query.casefold().split()
    for key,title in TITLES.items():
        if all(w in (key+' '+title).casefold() for w in words):
            yield key,title


class NENGINE_PT_activities(bpy.types.Panel):
    bl_label='Animated Groups'
    bl_category='NoeticEngine'
    bl_space_type='VIEW_3D'
    bl_region_type='UI'
    bl_options={'DEFAULT_CLOSED'}

    def draw(self,context):
        layout=self.layout
        settings=context.scene.ne_action_settings
        layout.prop(settings,'group',text='')
        options=layout.column(align=True)
        options.use_property_split=True
        options.use_property_decorate=False
        if settings.group != 'Animals':
            options.prop(settings,'height')
        if settings.group in ('Animals','Movement'):
            options.prop(settings,'distance')
        if settings.group=='Desk':
            options.prop(settings,'text')
        if settings.group == 'Everyday Actions':
            header, body = layout.panel('ne_drinking', default_closed=True)
            header.label(text='Drink from a Glass / While Seated')
            if body:
                for name in ('fluid', 'fill', 'sips', 'sip_ml'):
                    body.prop(settings, name)
        options.prop(settings,'seed')
        options.prop(settings,'spacing')
        details = layout.panel('ne_clip_interval',default_closed=True)
        details[0].label(text='Trim Action')
        if details[1]:
            details[1].prop(settings,'first')
            details[1].prop(settings,'length')
        work.tell(layout,context,f'At the cursor from frame {context.scene.frame_current}')
        grid=layout.grid_flow(columns=1 if work.narrow(context) else 2,align=True)
        for key,title in GROUPS[settings.group].items():
            grid.operator('nengine.activity',text=title).action=key


CLASSES=NE_ActionSettings,NENGINE_OT_activity,NENGINE_PT_activities


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.ne_action_settings=props.PointerProperty(type=NE_ActionSettings)


def unregister():
    del bpy.types.Scene.ne_action_settings
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
