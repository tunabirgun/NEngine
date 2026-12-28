# SPDX-License-Identifier: MIT
"""Exercise the published Blender Python interface from an isolated installed ZIP."""
from pathlib import Path
import sys

import bpy

out=Path(sys.argv[-1]).resolve()
assert bpy.app.background and not bpy.data.filepath
assert Path(bpy.utils.user_resource('EXTENSIONS')).resolve().is_relative_to(out.parent)
out.mkdir(exist_ok=False)
bpy.ops.wm.read_factory_settings(use_empty=True)
base='bl_ext.user_default.nengine'
assert bpy.ops.preferences.addon_enable(module=base)=={'FINISHED'}
from bl_ext.user_default.nengine import api

assert len(api.routes())>800 and len(api.object_types())==351
assert api.params({'value':{'side':'left'}}, array=[{'a':3}]).array[0].a==3
assert api.load_catalogs('./library')['./library']==api.library
assert api.engine.capture.planShards(0,5340,2)[-1].end==5340
print('PASS high-level script access',len(api.TITLES),len(api.routes()),flush=True)
ctx=bpy.context
original=ctx.scene
for i,k in enumerate(('armchair','gothic_casement_window','mosque_lamp')):
    choice=api.options.presets(k)[1]
    obj=api.add(k,location=(2*i,0,0),preset=choice)
    assert obj.get('ne_kind')==k and obj.location.x==2*i
    assert ctx.scene.cursor.location.length==0
assert bpy.ops.nengine.new_stage(template='blank',seconds=1,step=2)=={'FINISHED'}
scene=ctx.scene
assert scene!=original and len(original.objects)>=3
assert scene.camera and scene.render.fps==60
assert api.check(scene,frame_start=1,frame_end=2,store_on_scene=False,write_text=False).blocks_completion
print('PASS add, presets, camera and partial check',flush=True)

scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.use_denoising = False
scene.cycles.samples = 1
scene.render.resolution_percentage = 100
scene.render.resolution_x,scene.render.resolution_y=64,48
scene.render.use_stamp = True
scene.render.use_stamp_note = True
scene.render.stamp_note_text = 'This note must stay in the scene'
scene.frame_set(9,subframe=.25)
scene.render.filepath = '//my_original/'
scene.render.image_settings.file_format='JPEG'
scene.render.threads_mode='FIXED'
scene.render.threads=1
scene.render.use_compositing=False
bpy.ops.wm.save_as_mainfile(filepath=str(out/'example.blend'),compress=True)
assert not bpy.data.is_dirty

def verify_state():
    assert scene.render.image_settings.file_format=='JPEG'
    assert scene.render.filepath=='//my_original/'
    assert scene.render.use_stamp and scene.render.stamp_note_text.startswith('This note')
    assert scene.frame_current==9 and abs(scene.frame_subframe-.25)<1e-6
    assert not bpy.data.is_dirty

frames=out/'frames'
count=[]
ready=api.capture.render_frames(frames,first=1,last=4,resume=True,stop=lambda:len(count)==2,
                              progress=lambda f,path:count.append(f))
assert len(ready)==2 and count==[1,2]
verify_state()
saved = [p.stat().st_mtime_ns for p in ready]
paths=api.engine.capture.captureSharded(frames,first=1,last=4,resume=True)
assert len(paths)==4 and [p.stat().st_mtime_ns for p in paths[:2]]==saved
verify_state()
for path in paths:
    assert b'This note' not in path.read_bytes() and api.output.inspect_png(path)['bit_depth']==16
fresh=api.capture.render_still(out/'still',frame=9,depth=8,alpha=True)
assert api.output.inspect_png(fresh)['color_type']==6
verify_state()
for opts in ({'resume':False},{'resume':True,'depth':8},{'resume':True,'alpha':True}):
    try:
        api.capture.render_frames(frames,first=1,last=1,**opts)
    except (ValueError,FileExistsError):
        verify_state()
    else:
        raise AssertionError('A mismatched render reused its destination')
print('PASS checkpoint, resume, depth, alpha and state restoration',flush=True)

from types import SimpleNamespace
from bl_ext.user_default.nengine.ui.perform import NENGINE_AP_preferences

# The instructions in Preferences must be usable in the actual extension namespace.
class Layout:
    def __init__(self):
        self.lines=[]
    def box(self):
        return self
    def label(self, text, **extra):
        self.lines.append(text)
    def prop(self, owner, name):
        assert name=='processes'


for width in (290,550,900):
    fake=SimpleNamespace(layout=Layout())
    NENGINE_AP_preferences.draw(fake,SimpleNamespace(region=SimpleNamespace(width=width)))
    assert f'from {base} import api' in fake.layout.lines
    assert "api.object_types('chair')" in fake.layout.lines and api.object_types('chair')
    assert 'list(api.TITLES.values())' in fake.layout.lines and list(api.TITLES.values())
print('PASS preferences and working console examples at three widths',flush=True)
profile=api.engine.probeHardware()
assert profile.renderer.engine=='CYCLES' and profile.renderer.cyclesDevice=='CPU'
assert profile.cpu.logicalCores>=1 and profile.cpu.renderThreads==1
assert api.runtime.profileHardware().cpuAuditWorkers==profile.cpuAuditWorkers
assert api.validation.getAuditWorkerCount(1,profile)==1
for w,h,n,tier,expected in [(3840,2160,106545,'4k',True),(2160,3840,5340,'4k',True),
                            (2560,1440,160,'1440p',True),(720,720,0,'1080p',True),
                            (1025,960,41,'1080p',False),(7680,4320,120,'4k',False)]:
    settings=dict(width=w,height=h,totalFrames=n,fps=60)
    plan=api.engine.recommendSchedule(settings,profile=profile)
    plan2=api.runtime.planConcurrency(api.params(**settings))
    assert plan2.resolution.tier==plan.resolution.tier==tier
    assert plan.render.totalFrames==n and plan.captureWorkers==1
    assert api.engine.capture.isCaptureSize(w,h)==expected
    assert sum(p.count for p in plan.shards)==n
    assert all(a.end==b.start and b.start%plan.render.gopFrames==0 for a,b in zip(plan.shards,plan.shards[1:]))
    assert not n or (plan.shards[0].start==0 and plan.shards[-1].end==n)
for invalid in [dict(width=0),dict(fps=float('nan')),dict(totalFrames=-10),dict(unknown=True)]:
    try:
        api.runtime.recommendSchedule(invalid)
    except ValueError:
        pass
    else:
        raise AssertionError(invalid)
print('PASS native hardware profile, six plans and four invalid inputs',flush=True)

def check_original():
    verify_state()
    r=scene.render
    assert (r.resolution_x,r.resolution_y,r.resolution_percentage)==(64,48,100)

for w,h,d,alpha in ((72,48,8,False),(48,72,16,True),(80,80,8,True)):
    where=out/f'pipeline{w}'
    with api.engine.createRenderPipeline(dict(scene=scene,directory=where),depth=d,alpha=alpha) as pipeline:
        assert pipeline.info()['width']==64
        pipeline.setSize(w,h)
        assert pipeline.info()['height']==h and pipeline.info()['engine']=='CYCLES'
        image=pipeline.renderFrame(3)
        state=api.output.inspect_png(image)
        assert (state['width'],state['height'],state['bit_depth'])==(w,h,d)
        assert state['color_type']==(6 if alpha else 2)
        check_original()
        try:
            pipeline.render(3)
        except FileExistsError:
            pass
        else:
            raise AssertionError('The same destination was accepted twice')
        assert pipeline.render(4,stop=lambda:True) is None
        check_original()
    try:
        pipeline.info()
    except RuntimeError:
        pass
    else:
        raise AssertionError('A disposed pipeline stayed open')
print('PASS three native render configurations, cancellation, refusal and restoration',flush=True)

# Public operators must also work from the installed extension namespace.
assert bpy.ops.nengine.detailed_person(coat='overcoat') == {'FINISHED'}
actor = bpy.context.active_object
assert bpy.ops.nengine.winter_wear(scarf='tucked', bag='messenger') == {'FINISHED'}
assert actor['ne_winter_outfit'] and not bpy.ops.nengine.winter_wear.poll()
bpy.ops.object.select_all(action='DESELECT')
bpy.ops.mesh.primitive_cube_add()
api.output.apply_render_format(bpy.context.scene, 'post1080')
assert bpy.ops.nengine.frame_diorama(margin=.06) == {'FINISHED'}
assert not api.check_fixed_camera(first=1, last=2)
print('PASS installed outerwear, accessory and fixed framing controls')
