# SPDX-License-Identifier: GPL-3.0-or-later
"""The five starter scenes from NEngine's scene generator, as native Blender scenes."""
from math import cos, radians, sin, tau

import bpy
from mathutils import Vector

from ..engine.characters.index import createFigure, poseStandingIdle
from ..engine.core.atelier import createAtelier
from ..engine.core.three import Group
from ..engine.js import Obj
from ..engine.library import index as objects
from .lighting import apply_light_preset, mark_practical
from .rig import object_in
from .take import Take, bake_take

# Title, light preset and orthographic camera in NEngine coordinates.
TEMPLATES = {
    'blank': ('Blank', 'Day', (35,22,(0,.35,0),1.2,9,20)),
    'isometric-room': ('Isometric Room','Evening',(45,23,(0,.85,0),1.65,12,26)),
    'gothic-study': ('Gothic Study','Candlelight',(32,21,(0,.92,0),1.55,10,24)),
    'street-reel': ('Street Reel','Street at Night',(16,18,(0,1.05,0),1.75,12,26)),
    'dialogue': ('Dialogue','Day',(8,15,(0,.92,.1),1.28,10,22)),
}


def camera(scene, *, azimuth=32, elevation=21, target=(0,.92,0), half_height=1.55,
           distance=10, near=.4, far=24, name='Camera', collection=None):
    """Create an editable stage camera from a Y-up NEngine shot specification."""
    if not (0 < near < far and half_height > 0 and near < distance < far):
        raise ValueError('Check the camera distance, clipping planes and view height')
    az, el = radians(azimuth), radians(elevation)
    center = Vector((target[0],-target[2],target[1]))
    back = Vector((cos(el)*sin(az),-cos(el)*cos(az),sin(el)))
    data = bpy.data.cameras.new(name)
    data.type = 'ORTHO'
    data.clip_start, data.clip_end = near, far
    r = scene.render
    aspect = (r.resolution_x*r.pixel_aspect_x)/(r.resolution_y*r.pixel_aspect_y)
    data.ortho_scale = 2*half_height*max(1.,aspect)
    obj = object_in(collection or scene.collection,name,data)
    obj.location = center + distance*back
    obj.rotation_euler = (-back).to_track_quat('-Z','Y').to_euler()
    scene.camera = obj
    return obj


def starter(key, seconds=4., name=None):
    """Build the procedural starter take without touching the current Blender file."""
    if key not in TEMPLATES or not 0 < seconds <= 3600:
        raise ValueError('Choose a starter and duration of up to one hour')
    title = name or TEMPLATES[key][0]
    root, kit = Group(), createAtelier()
    root.name = title
    people = []
    marker = None

    def block(label, colour, roughness, where, size, metal=.02):
        obj = kit.boxOn(root, kit.mat(colour,roughness,metal), *where, *size)
        obj.name = label
        return obj

    def actor(label, height, x, z, yaw, amp, **options):
        figure = createFigure(kit,root,Obj(name=label, height=height, upperBody='articulated',
                                        hands='articulated', armPosture='relaxed',**options))
        rest = figure.restPose(Obj(x=x,y=0,z=z,yaw=yaw))
        people.append((figure,rest,Obj(seed=title+'_'+label,amp=amp,loopPeriod=seconds)))

    if key == 'blank':
        block('Ground','#3A3530',.92,(0,-.04,0),(5,.04,5))
        marker = block('Marker Block','#7A6852',.68,(0,0,0),(.6,.6,.6),.05)
    elif key in ('isometric-room','gothic-study'):
        study = key == 'gothic-study'
        w,d,h,t = (4.4,3.8,3.2,.22) if study else (4.2,4.2,2.9,.18)
        block('Floor','#3D2E22' if study else '#4B3B2D',.82,(0,-.06,0),(w,.06,d))
        block('Back Wall','#322E2B' if study else '#585048',.90,(t/2,0,(-d+t)/2),(w-t,h,t))
        block('Left Wall','#322E2B' if study else '#4E4740',.92,((-w+t)/2,0,0),(t,h,d))
        if study:
            block('Window Frame','#513B2A',.72,(0,.85,-1.64),(1.12,1.55,.08),.05)
        top = .76 if study else .74
        objects.createSeminarTable(kit,root,Obj(name='Desk' if study else 'Table',width=1.45 if study else 1.3,
                                  depth=.74 if study else .72,topY=top,x=0,z=-.45 if study else 0))
        objects.createStudyChair(kit,root,Obj(name='Chair',x=0,z=.34 if study else .65,yaw=tau/2))
        objects.createBookStack(kit,root,Obj(name='Books',count=3 if study else 2,
                              x=-.46 if study else -.35,y=top,z=-.52 if study else -.1))
        if study:
            objects.createTallowCandle(kit,root,Obj(name='Desk Candle',x=.48,y=.76,z=-.54))
            actor('Scholar',1.72,.65,.42,-2.45,.42,coat='jacket',hair='swept')
        else:
            actor('Occupant',1.70,.92,.45,-2.1,.45)
    elif key == 'street-reel':
        block('Cobble Base','#3A3835',.92,(0,-.06,0),(5.2,.06,4.4))
        block('Facade','#473E36',.90,(0,0,-1.65),(5.2,3.6,.24))
        objects.createStreetLamp(kit,root,Obj(name='Corner Lamp',x=-1.25,z=-.95))
        actor('Passerby',1.74,.12,.25,.35,.48,coat='overcoat')
    else:
        block('Ground','#D0C6B6',.94,(0,-.04,0),(7,.04,5.5),0)
        block('Wall','#DFD4C2',.92,(0,0,-1.6),(7,3.2,.2),0)
        objects.createSeminarTable(kit,root,Obj(name='Dialogue Table',width=1.2,depth=.65,topY=.74,x=0,z=.55))
        actor('Speaker A',1.74,-.52,0,1.28,.46,coat='jacket')
        actor('Speaker B',1.67,.52,0,-1.28,.46,coat='shirt',hair='bun')

    def apply(t):
        phase = tau*(t%seconds)/seconds
        if marker is not None:
            marker.rotation.y = .25*sin(phase)
        for i,(figure,rest,options) in enumerate(people):
            pose = poseStandingIdle(figure,rest,t%seconds,options)
            if key == 'gothic-study':
                pose.head.yaw = (pose.head.yaw or 0)+.025*sin(2*phase)
            elif key == 'dialogue':
                pose.head.pitch = (pose.head.pitch or 0)+.04*sin(3*phase+i*tau/4)
            figure.applyPose(pose)
    return Take(root,apply,float(seconds),title)


def new_scene(key, *, name=None, seconds=4., fps=60, width=1920, height=1080, step=2, context=None):
    """Make a fresh scene with an editable take, camera and lighting, preserving all other scenes."""
    context = context or bpy.context
    if not (context.window and 1<=fps<=240 and 4<=width<=65536 and 4<=height<=65536):
        raise ValueError('Use an active Blender window, a valid frame rate and positive dimensions')
    count = max(1, round(seconds*fps))
    take = starter(key, count/fps, name)
    _, preset, (az,el,target,half,dist,far) = TEMPLATES[key]
    previous = context.window.scene
    scene = bpy.data.scenes.new(take.title)
    context.window.scene = scene
    try:
        r = scene.render
        r.engine = 'BLENDER_EEVEE'
        r.resolution_x, r.resolution_y, r.resolution_percentage = width,height,100
        r.fps = fps
        r.fps_base = 1
        scene.frame_start, scene.frame_end = 1,count
        group=bake_take(take,scene=scene,start=1,step=step)
        group['ne_template'] = key
        camera(scene,azimuth=az,elevation=el,target=target,half_height=half,distance=dist,far=far)
        sources = {'gothic-study':('Candle',(.48,.54,.94),18.),
                   'isometric-room':('Lamp',(.35,.2,1.35),25.),
                   'street-reel':('Street Lantern',(-1.25,.95,2.55),55.)}
        if key in sources:
            label,where,power = sources[key]
            light = bpy.data.lights.new(label,'POINT')
            light.color = (1.0,.68,.4)
            light.energy = power
            light.shadow_soft_size = .055
            lamp = object_in(scene.collection,label,light)
            lamp.location = where
            mark_practical(lamp,'candle' if key=='gothic-study' else 'lamp')
        apply_light_preset(scene,preset,photometric=False)
        scene.frame_set(1)
        return scene
    except Exception:
        context.window.scene=previous
        bpy.data.scenes.remove(scene)
        raise
