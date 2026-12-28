# SPDX-License-Identifier: MIT
"""Finite thin surfaces, late subframes, selected contacts and loop boundaries."""
import math
from pathlib import Path
import sys
import traceback

import bpy

sys.path.insert(0,str(Path(__file__).resolve().parent))
import motion_checks as tests
from nengine.checks.motion import check_motion, IntentionalContact

category='no_unintended_overlap'
key=tests._key_loc_rot
linear=tests._set_linear_interp
fresh=tests._fresh_scene
pane=tests._make_sheet


def plate(shape, thickness=0.):
    if shape=='disc':
        outline=[(.1*math.cos(math.tau*i/24),.1*math.sin(math.tau*i/24)) for i in range(24)]
    elif shape=='card':
        outline=[(-.085,-.10),(.085,-.10),(.1,-.085),(.1,.085),(.085,.1),(-.085,.1),(-.1,.085),(-.1,-.085)]
    else:
        outline=[(-.3,-.015),(.3,-.015),(.3,.015),(-.3,.015)]
    n=len(outline)
    verts=[(x,-thickness/2,z) for x,z in outline]
    faces=[tuple(range(n))]
    if thickness:
        verts.extend((x,thickness/2,z) for x,z in outline)
        faces.append(tuple(reversed(range(n,2*n))))
        for i in range(n):
            j=(i+1)%n
            faces.append((i,n+i,n+j,j))
    mesh=bpy.data.meshes.new(shape)
    mesh.from_pydata(verts,[],faces)
    mesh.update()
    obj=bpy.data.objects.new('Tool',mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def verdict(scene,label,fail=True,code='SURFACE_CROSSING',**opts):
    r=check_motion(scene,write_text=False,store_on_scene=False,**opts)
    v=r.categories[category].decision
    print('Checked',label,v,tests._codes(r,category),tests._incomplete_codes(r,category),flush=True)
    assert v==('fail' if fail else 'pass'),(label,v,tests._codes(r),tests._incomplete_codes(r))
    if fail:
        findings = [f for f in r.categories[category].findings if f.code == code]
        assert findings, (label, code, tests._codes(r))
        if code == 'SURFACE_CROSSING':
            assert any(f.details['between_frames'] and
                       f.details['loop_seam'] == bool(opts.get('loop')) for f in findings)


def shapes():
    for kind,thick,tilt in (('disc',0,0),('card',.003,0),('card',.006,.1),('disc',0,1),('disc',.003,1),('bar',0,0)):
        scene=fresh('Crossing',frame_end=10)
        if kind=='bar':
            pane('Panel',(0,0,1),.04,.5)
        elif thick:
            tests._make_box('Panel',(0,0,1),(.6,thick,.6))
        else:
            pane('Panel',(0,0,1),.6,.6)
        moving=plate(kind,thick)
        for f in (1,10):
            xrot=tilt + (.4*(f-5) if kind=='bar' else 0)
            key(moving,f,loc=(0,.002*(f-5.12),1),euler_xyz=(math.radians(xrot),0,0))
        linear(moving)
        verdict(scene,(kind,thick,tilt),code='PROP_OVERLAP' if (kind,thick,tilt)==('disc',.003,1)
                else 'SURFACE_CROSSING')


def slow():
    for shape in ('disc','card','bar'):
        scene=fresh('Slow',frame_end=20)
        pane('Panel',(0,0,1),.6,.6)
        tool=plate(shape)
        key(tool,1,loc=(0,-.00613,1))
        key(tool,20,loc=(0,.00907,1))
        linear(tool)
        verdict(scene,shape)


def tolerance():
    for depth,allowed,fail in ((.00005,None,False),(.005,.006,False),(.010,.006,True)):
        scene=fresh('Paper',frame_end=5)
        pane('Panel',(0,0,1),.6,.6)
        tool=pane('Tool',(0,0,1),.2,.2)
        for f,y in ((1,-.01),(3,depth),(5,-.01)):
            key(tool,f,loc=(0,y,1))
        linear(tool)
        rules=[] if not allowed else [IntentionalContact('Tool','Tool','Panel',target_part='Panel',
                                     start_frame=1,end_frame=5,depth_limit_m=allowed,reason='Paper insert')]
        verdict(scene,(depth,allowed),fail, intentional_contacts=rules)


def late():
    for t in (100,500,5000):
        scene=fresh('Late',frame_start=t,frame_end=t+2)
        pane('Panel',(0,0,1),.6,.6)
        moving=pane('Tool',(0,0,1),.2,.2)
        for f in (t,t+2):
            key(moving,f,loc=(0,.10*(f-t-.213),1))
        linear(moving)
        verdict(scene,t)


def wrap():
    for direction,sign in ((1,1),(-1,1),(1,-1),(-1,-1)):
        scene=fresh('First contact',frame_end=7)
        pane('Panel',(0,0,1),.6,.6)
        tool=pane('Tool',(0,0,1),.2,.2)
        # Return around the side of the pane, so only the seam can cross it.
        for f,x,y in ((1,0,0),(2,0,0),(3,0,.02),(4,.6,.02),(5,.6,-.02*sign),(6,0,-.02*sign),(7,0,-.02*sign)):
            key(tool,f,loc=(x,direction*y,1))
        linear(tool)
        verdict(scene,(direction,sign),sign==1,loop=True)


def misses():
    for shape in ('disc','card','bar'):
        scene=fresh('Near miss',frame_end=6)
        pane('Panel',(0,0,1),.6,.6)
        tool=plate(shape)
        for f in (1,6):
            key(tool,f,loc=(.602 if shape=='bar' else .402,.02*(f-3.27),1),
                euler_xyz=(math.radians(1.5),0,0))
        linear(tool)
        verdict(scene,shape,False)


def corners():
    # Bounding boxes overlap. Only the circle that cuts the actual corner crosses.
    for side,hit in ((.363,True),(.376,False),(.395,False)):
        scene=fresh('Corner',frame_end=6)
        pane('Panel',(0,0,1),.6,.6)
        tool=plate('disc')
        for f in (1,6):
            key(tool,f,loc=(side,.02*(f-3.22),1+side))
        linear(tool)
        verdict(scene,side,hit)


def expiry():
    for end,fail in ((2.,True),(4.,True),(6.,False)):
        scene=fresh('Expiry',frame_end=6)
        pane('Panel',(0,0,1),.6,.6)
        tool=pane('Tool',(0,0,1),.2,.2)
        for f,y in ((1,-.01),(3,.005),(6,.005)):
            key(tool,f,loc=(0,y,1))
        linear(tool)
        rule=IntentionalContact('Tool','Tool','Panel',target_part='Panel',
            start_frame=1,end_frame=end,depth_limit_m=.006,reason='Specified insertion')
        verdict(scene,end,fail,intentional_contacts=[rule])


def release():
    for side in (1.,-1.):
        for start,stay,amount,fail in ((1,0,.00005,False),(1,2,.00005,False),(4,1,.00005,False),
                                       (1,2,.010,True),(4,1,.010,True)):
            scene=fresh('Release',frame_end=10)
            pane('Panel',(0,0,1),.6,.6)
            tool=pane('Tool',(0,0,1),.2,.2)
            if start>1:
                for f in (1,start-1):
                    key(tool,f,loc=(0,.015*side,1))
            for f in {start,start+stay}:
                key(tool,f,loc=(0,amount*side,1))
            key(tool,10,loc=(0,-.010*side,1))
            linear(tool)
            verdict(scene,(start,stay,side,amount),fail,cuts=[] if start==1 else [start])


failed=[]
asked=set(sys.argv[sys.argv.index('--')+1:])
for case in (shapes,slow,tolerance,late,wrap,misses,corners,expiry,release):
    if asked and case.__name__ not in asked:
        continue
    try:
        case()
        print('PASS',case.__name__,flush=True)
    except Exception as error:
        traceback.print_exc(limit=2)
        print('FAIL',case.__name__,str(error)[:165],flush=True)
        failed.append(case.__name__)
assert not failed,failed
