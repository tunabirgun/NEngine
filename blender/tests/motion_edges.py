# SPDX-License-Identifier: MIT
"""Independent boundary regressions for local edits and exact Blender geometry."""
from pathlib import Path
import sys
import json
import traceback

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import motion_checks as fixtures
from nengine.checks.motion import check_motion, ClearanceRule

fresh = fixtures._fresh_scene
box = fixtures._make_box
set_key = fixtures._key_loc_rot
kind = "no_unintended_overlap"
out = Path(sys.argv[sys.argv.index('--')+1])
out.mkdir(parents=True, exist_ok=True)


def inspect(scene, **opts):
    return check_motion(scene, write_text=False, store_on_scene=False, **opts)


def missing_body():
    scene=fresh('Missing body',frame_end=5)
    obj=box('Stand-in', (0,0,1), (.2,.2,1.5))
    obj['ne_body']=True
    report=inspect(scene)
    assert not report.complete and report.blocks_completion, report.status


def no_stride():
    scene=fresh('Locally planted',frame_end=1)
    rig, _, _=fixtures._build_walk_person(scene,out,distance=1.4,speed=1.15)
    spans=[(35,45)]
    report=inspect(scene,changed_spans=spans)
    assert report.coverage['local_pass'] and not report.coverage['full_timeline'], report.status
    assert not report.passed and not report.complete and report.blocks_completion
    assert report.categories['contact_and_support'].metrics['people']['Walker']['samples']>=45
    explicit=inspect(scene,changed_spans=spans,foot_config={'require_strides':True})
    assert 'ZERO_GAIT_COVERAGE' in fixtures._codes(explicit)
    for axis, sign, code in ((1,-1,'GAIT_SLIP'),(2,-1,'GAIT_SOLE_DEPTH')):
        for t in (35,45):
            pos=[0.,0.,0.]
            pos[axis]=sign*0.009
            for f,loc in ((1,(0,0,0)),(t-1,(0,0,0)),(t,pos),(t+1,(0,0,0)),(scene.frame_end,(0,0,0))):
                set_key(rig,f,loc=loc)
            fixtures._set_linear_interp(rig)
            report=inspect(scene,changed_spans=spans)
            assert code in fixtures._codes(report), (code,t,fixtures._codes(report))
            set_key(rig,t,loc=(0,0,0))
    report=inspect(scene,frame_start=35,frame_end=45)
    assert report.coverage['local_pass'] and not report.coverage['full_timeline']
    report=inspect(scene,changed_spans=[(35,45),(95,100)])
    assert len(report.coverage['evaluated_spans'])==2 and report.coverage['local_pass']
    rig.animation_data.action = rig.animation_data.action.copy()
    for t in [1,34,35,36,44,45,46,scene.frame_end]:
        set_key(rig,t,loc=(0,0,.015))
    floating = inspect(scene,changed_spans=spans)
    assert 'NO_PLANTED_CONTACT' in fixtures._incomplete_codes(floating)
    assert not floating.coverage['local_pass']


def clearance():
    for dx, animated in ((.099,True),(.107,False),(.111,False),(.101,True)):
        scene=fresh('Clearance',frame_end=4)
        box('Plate',(0,0,1),(.1,.1,.1))
        tool=box('Tool',(dx,0,1),(.1,.1,.1))
        if animated:
            set_key(tool,1,loc=(dx,0,1))
            set_key(tool,4,loc=(dx,0,1))
        rule=ClearanceRule('Plate','Tool',.010)
        report=inspect(scene, clearance_rules=[rule])
        verdict=report.categories[kind]
        assert (verdict.decision=='pass')==(dx>.11),(dx,animated,verdict.decision,fixtures._codes(report))


def excursion():
    for t,step in ((5.25,.5),(5.125,.5),(5.5,1)):
        scene=fresh('Returns within the interval',frame_end=8)
        box('Glass',(0,0,1),(.22,.06,.3))
        tool=box('Tip',(0,-.15,1),(.04,.04,.04))
        for f in (1,5,t,5.5 if t!=5.5 else 6,8):
            set_key(tool,f,loc=(0,0 if t==f else -.15,1))
        fixtures._set_linear_interp(tool)
        report=inspect(scene,step=step)
        assert report.categories[kind].decision=='fail',(t,report.status,fixtures._codes(report))


def static_enclosure():
    scene=fresh('Static enclosed item',frame_end=5)
    box('Outer',(0,0,0),(1,1,1))
    box('Inner',(0,0,0),(.1,.1,.1))
    report=inspect(scene)
    assert 'ENCLOSED_OVERLAP' in fixtures._codes(report),report.status


def text_ownership():
    scene=fresh('First scene',frame_end=4)
    box('Ground',(0,0,0),(1,1,.04))
    user=bpy.data.texts.new('Check Motion')
    user.from_string('Keep my notes.')
    check_motion(scene)
    assert user.as_string()=='Keep my notes.'
    name=scene['ne_motion_report_name']
    assert name!=user.name
    count=len(bpy.data.texts)
    check_motion(scene)
    assert name==scene['ne_motion_report_name'] and count==len(bpy.data.texts)
    edited=bpy.data.texts[name]
    edited.from_string('Notes on this take')
    check_motion(scene)
    assert edited.as_string()=='Notes on this take' and name!=scene['ne_motion_report_name']
    original=scene['ne_motion_report_name']
    check_motion(scene,write_text=False)
    assert len(bpy.data.texts)==count+1
    other=scene.copy()
    bpy.context.window.scene=other
    check_motion(other)
    assert other['ne_motion_report_name']!=original and scene['ne_motion_report_name']==original


cases=[missing_body,clearance,excursion,static_enclosure,text_ownership,no_stride]
asked=set(sys.argv[sys.argv.index('--')+2:])
failed=[]
for case in cases:
    if asked and case.__name__ not in asked:
        continue
    try:
        case()
        print('PASS',case.__name__,flush=True)
    except Exception as error:
        traceback.print_exc()
        print('FAIL',case.__name__,str(error)[:200],flush=True)
        failed.append(case.__name__)
assert not failed, failed
