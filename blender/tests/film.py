# SPDX-License-Identifier: MIT
"""Decode native film exports, compare active intervals and exercise planted faults."""
from pathlib import Path
import math
import sys

import bpy

sys.path.insert(0,str(Path(__file__).resolve().parent))
from output_test import make_png,make_wav,output
from nengine.ui.output.film import _open_video, _labels, _motion, FILM_LIMITS
from types import SimpleNamespace
import numpy as np

root=Path(sys.argv[sys.argv.index('--')+1]).resolve()/'film'
root.mkdir(parents=True,exist_ok=False)
bpy.ops.wm.read_factory_settings(use_empty=True)
base=bpy.context.scene
base.name='Existing timeline'
base.frame_set(4,subframe=.25)
base.timeline_markers.new('Keep',frame=9)
before=set(bpy.data.scenes)

# The two frames next to the seam change by 0 and 1, while the seam changes by 60.
reader = SimpleNamespace(frames=4, fps=2, read=lambda i: np.full((8, 8, 3), (180, 181, 120, 120)[i]))
metrics = {}
_motion(reader, FILM_LIMITS, True, metrics, [], [], None)
assert abs(metrics['joinLocalExcess']-59) < .001, metrics
assert [v['frames'] for v in metrics['seconds']] == [2, 2]

def make(label, values, fps=30, sound=False):
    frames=[]
    for i,v in enumerate(values):
        color=v if isinstance(v,tuple) else (v,v,v)
        frames.append(make_png(root/label/f'{i:03d}.png',80,48,color))
    voice=make_wav(root/label/'sound.wav',len(values)/fps) if sound else None
    path=root/(label+'.mp4')
    output.assemble_png_wav_mp4(frames,voice,path,fps=fps,verify=True)
    return path


def check(path, required=(), warn=(), **spec):
    ticks=[]
    r = output.audit_film(path,progress=lambda n,total:ticks.append((n,total)),**spec)
    got = {v['code'] for v in r['violations']}
    notes = {v['code'] for v in r['warnings']}
    print('Checked',path.name,r['checked'],got,notes,flush=True)
    assert set(required)<=got and set(warn)<=notes and r['ok']==(not required),r
    if 'DECODE_ERROR' not in required:
        assert 'DECODE_ERROR' not in got,r
        assert len(ticks)==ticks[-1][1]==r['checked']['frames']
    assert bpy.context.scene==base and set(bpy.data.scenes)==before
    assert base.frame_current==4 and base.frame_subframe==.25 and base.timeline_markers['Keep'].frame==9
    return r


ramp=[60+5*i for i in range(18)]
a=make('ramp',ramp,sound=True)
b=make('shift',ramp[:6]+[(120,90,190)]*3+ramp[9:])
res=check(a,fps=30,frames=18,width=80,height=48,sound={'peak':0,'lufs':[-18,-3],'channels':2})
assert res['metrics']['samples']==28800
assert res['metrics']['seconds'][0]['frames'] == 18
box = dict(id='Facade', x=.2, y=.3, width=.18, height=.31, maxStep=.5, maxMean=20)
moving = check(a, ['STATIC_REGION_CHANGED', 'BORDER_LEVEL'], static_regions=[box])
assert moving['metrics']['staticRegions'][0]['stepFrame'] > 0
check(a,['WRONG_SHAPE','SOUND_LEVEL','SOUND_SHAPE'],fps=60,frames=17,height=47,width=77,
      sound={'peak':-25,'lufs':[-35,-25],'channels':1})
check(a,['JOIN_JUMPS'],loop=True)
check(b,['SOUND_SHAPE'],sound=True)
print('PASS media shape, loudness, silent film, measured seam and restoration',flush=True)
with _open_video(a) as reader:
    assert reader.frames==18 and reader.fps==30
    for i in (17,0,6,12):
        assert abs(float(reader.read(i).mean())-ramp[i])<3
print('PASS random access at 30 fps',flush=True)

out=root/'change.png'
assert output.diff_films(a,a,threshold=0,scale=1)['same']
r=output.diff_films(a,b,threshold=10,scale=.5,map_path=out)
assert not r['same'] and r['frames']==18 and len(r['stretches'])==1,r
s=r['stretches'][0]
assert (s['from'],s['until'],s['box'])==(6,9,[0,0,80,48]),s
assert output.inspect_png(out)['width']==40
assert output.diff_films(a,b,first=10,until=18)['same']
assert output.diff_films(a,b,first=2,until=5,offset=2,threshold=2)['same'] is False
for kw in ({'first':-1},{'until':25},{'first':4,'offset':7},{'map_path':out},{'scale':1.5}):
    try:
        output.diff_films(a,b,**kw)
        raise AssertionError(kw)
    except ValueError:
        pass
print('PASS equality, changed interval, offset, protected output and bounds',flush=True)
loop=make('loop',[round(90+22*math.cos(math.tau*i/24)) for i in range(24)],fps=24)
check(loop,loop=True)
flash=make('flash',ramp[:8]+[22]+ramp[9:],fps=60)
check(flash,['DARK_FRAME'])
repeat=make('repeat',ramp[:8]+[ramp[7]]+ramp[9:],fps=30)
check(repeat,warn=['REPEATED_FRAME'])
black=make('black',[80,92,114]+[0]*16+[114,122,135],fps=24)
check(black,['BLACK'])
still=make('still',[100]*52,fps=24)
check(still,['STANDS_STILL'])
check(loop,limits={'longSide':40})
print('PASS smooth loop, flash, single repeat, black, freeze and scaled reading',flush=True)
bad=root/'damaged.mp4'
bad.write_bytes(b'not a movie')
check(bad,['DECODE_ERROR'])
assert set(bpy.data.scenes)==before and not bpy.data.sounds
print('PASS invalid media leaves no scene or sound')
for i,tag in enumerate((b'/'+b'Users/example/video',b'/'+b'home/example/video',b'C:'+br'\Users\example\video',
                        b'Lavf62.1.100',b'x264 - core 164',b'Ordinary people go home')):
    probe=root/f'check{i}.bin'
    probe.write_bytes(bytes(1024*1024-3)+tag)
    assert _labels(probe)==(i!=5)
print('PASS metadata and paths crossing a read boundary')
