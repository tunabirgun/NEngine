# SPDX-License-Identifier: GPL-3.0-or-later
"""Known answers for motion that is difficult to spot at integer frame numbers."""
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import traceback

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import motion_checks as fixtures
from nengine.checks.motion import check_motion, ClearanceRule
from nengine.checks.geometry import SolidInstance, SolidTopology, measure_pair_overlap

fresh = fixtures._fresh_scene
box = fixtures._make_box
sheet = fixtures._make_sheet
set_key = fixtures._key_loc_rot
linear = fixtures._set_linear_interp
kind = 'no_unintended_overlap'


def inspect(scene, **opts):
    return check_motion(scene, write_text=False, store_on_scene=False, **opts)


def overlap(report, name, expect='fail'):
    decision = report.categories[kind].decision
    details = (decision, fixtures._codes(report), fixtures._incomplete_codes(report))
    print('  ', name, details, flush=True)
    assert decision == expect, (name, details)


def thin():
    for thickness in (0.0, .003):
        for step in (.0008, .010, .040):
            scene = fresh('Face on', frame_end=8)
            def plate(name, side):
                if thickness:
                    return box(name, (0,0,1), (side,thickness,side))
                return sheet(name, (0,0,1), side, side)
            plate('Pane', .6)
            tool = plate('Card', .2)
            for f in (1,8):
                set_key(tool, f, loc=(0, step*(-5.03+2*(f-1)), 1))
            linear(tool)
            overlap(inspect(scene), (thickness,step))
    for x in (.406,.52,.7):
        scene = fresh('Near miss', frame_end=8)
        sheet('Panel', (0,0,1), .6, .6)
        moving = sheet('Card', (0,0,1), .2, .2)
        for f in (1,8):
            set_key(moving, f, loc=(x, .01*(-5.03+2*(f-1)), 1))
        linear(moving)
        overlap(inspect(scene), x, 'pass')


def sampled_contact():
    for thickness in (0.,.001,.003):
        for crosses in (True,False):
            scene = fresh('Contact at a sample',frame_end=5)
            def panel(name, size):
                if thickness:
                    return box(name,(0,0,1),(size,thickness,size))
                return sheet(name,(0,0,1),size,size)
            panel('Surface',.6)
            tool = panel('Card',.2)
            # Sheets that merely touch and return must stay clean.
            for f,y in ((1,-.08),(3,0 if crosses else -thickness),(5,.08 if crosses else -.08)):
                set_key(tool, f, loc=(0,y,1))
            linear(tool)
            overlap(inspect(scene),(thickness,crosses),'fail' if crosses else 'pass')


def eased():
    for onset in (.390,.392,.394):
        scene=fresh('Eased departure',frame_end=2)
        sheet('Surface',(0,0,1),.6,.6)
        tool=sheet('Card',(0,0,1),.2,.2)
        set_key(tool,1,loc=(onset,-.01,1))
        set_key(tool,1.5,loc=(.408,.01,1))
        linear(tool)
        c=tool.animation_data.action.layers[0].strips[0].channelbags[0].fcurves[0]
        assert c.data_path=='location' and c.array_index==0
        a,b=c.keyframe_points
        a.interpolation='BEZIER'
        a.handle_right_type=b.handle_left_type='FREE'
        a.handle_right=(1+1/6,.408)
        b.handle_left=(1.5-1/6,.408)
        c.update()
        assert c.evaluate(1.25)>.404
        overlap(inspect(scene),onset,'pass')


def mixed():
    for dx in (0.,.2,-.3):
        scene=fresh('Two static boxes and one moving object',frame_end=5)
        box('Shell',(0,0,1),(1.,1.,1.))
        box('Insert',(dx,0,1),(.1,.1,.1))
        outside=box('Distant',(3,0,0),(.1,.1,.1))
        set_key(outside,1,loc=(3,0,0))
        set_key(outside,5,loc=(3.5,0,0))
        report=inspect(scene)
        overlap(report,dx)
        assert 'ENCLOSED_OVERLAP' in fixtures._codes(report)
        assert report.diagnostics['stats']['narrow_phase_pair_tests']==1
        assert not inspect(scene,check_static_pairs=False).passed


def skin():
    for count in (2,3,4):
        scene=fresh('Body sections',frame_end=3)
        with TemporaryDirectory() as scratch:
            _,body=fixtures._build_standing_person(scene,Path(scratch))
        array=body.modifiers.new('Changing connectivity','ARRAY')
        array.use_relative_offset=False
        array.use_constant_offset=True
        array.constant_offset_displace=(2,0,0)
        for f,n in ((1,1),(3,count)):
            array.count=n
            array.keyframe_insert('count',frame=f)
        report=inspect(scene)
        assert 'BODY_TOPOLOGY_CHANGE' in fixtures._incomplete_codes(report),report.status
        assert not report.complete and report.blocks_completion


def glazing():
    for off in (0,.031,.047):
        scene = fresh('Large glazing',frame_end=3)
        box('Panel',(0,0,1),(4,.006,3))
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=.025)
        ball = bpy.context.object
        for f in (1,3):
            set_key(ball,f,loc=(off+.013,.01*(f-2),1.021+off))
        linear(ball)
        overlap(inspect(scene), off)


def visibility():
    for when in (1.25,2.0,3.75):
        scene = fresh('Appearing',frame_end=6)
        box('Crate',(0,0,1),(.4,.4,.4))
        block = box('Appears',(0,0,1),(.08,.08,.08))
        for frame, hide in [(1,True),(when,False),(when+.125,True)]:
            block.hide_render = hide
            block.keyframe_insert('hide_render', frame=frame)
        overlap(inspect(scene),when)


def topology():
    for count in (2,3,5):
        scene = fresh('Adding sections',frame_end=5)
        box('Wall',((count-1)*.2,0,0),(.16,.16,.16))
        block = box('Rails',(0,0,0),(.10,.10,.10))
        array = block.modifiers.new('Extending', 'ARRAY')
        array.use_relative_offset = False
        array.use_constant_offset = True
        array.constant_offset_displace = (.2,0,0)
        for f, n in ((1,1),(4,count)):
            array.count = n
            array.keyframe_insert('count',frame=f)
        report = inspect(scene)
        overlap(report, count)
        assert 'TOPOLOGY_CHANGE' in fixtures._incomplete_codes(report)


def orbit():
    for angle in (10,15,25):
        scene = fresh('Rotating parent',fps=24,frame_end=9)
        box('Post',(.8145,0,1),(.04,.04,.4))
        pivot = bpy.data.objects.new('Pivot',None)
        scene.collection.objects.link(pivot)
        tip = box('Orbiter',(.75,0,1),(.10,.02,.04))
        tip.parent = pivot
        for f in (1,9):
            set_key(pivot,f,euler_xyz=(0,0,math.radians(angle*(4*(f-5)-1))))
        linear(pivot)
        overlap(inspect(scene),angle)


def seam():
    for angle in (10,15,25):
        scene=fresh('Seam',frame_end=24)
        box('Post',(.8145,0,1),(.04,.04,.4))
        tip=box('Swing',(0,0,1),(.10,.02,.04),pivot_offset=(.75,0,0))
        set_key(tip,1,euler_xyz=(0,0,math.radians(angle)))
        set_key(tip,24,euler_xyz=(0,0,math.radians(360-angle)))
        linear(tip)
        overlap(inspect(scene),angle,'pass')
        report=inspect(scene,loop=True)
        overlap(report,angle)
        assert any(f.details.get('loop_seam') for f in report.categories[kind].findings)
    for n in (24,30,36):
        scene=fresh('Rotor',frame_end=n)
        tip=box('Rotor',(0,0,1),(.2,.08,.02))
        for f in (1,n):
            set_key(tip,f,euler_xyz=(0,0,math.tau*(f-1)/n))
        linear(tip)
        report=inspect(scene,loop=True)
        assert report.passed,(n,fixtures._codes(report))


def windows():
    for t in (2.25,2.125,3.875):
        scene = fresh('Rule window',frame_end=5)
        box('A',(0,0,1),(.1,.1,.1))
        box('B',(.103,0,1),(.1,.1,.1))
        rule=ClearanceRule('A','B',.006,start_frame=t,end_frame=t+.01)
        overlap(inspect(scene,clearance_rules=[rule]),t)


def enclosed():
    def solid(name, items):
        verts=[]
        tris=[]
        for x in items:
            block=box('source', (0,0,0), (.08,.08,.08), pivot_offset=(x,0,0))
            mesh=block.data
            mesh.calc_loop_triangles()
            tris.extend(np.array(t.vertices) + len(verts) for t in mesh.loop_triangles)
            verts.extend(np.array(v.co) for v in mesh.vertices)
        verts=np.asarray(verts)
        return SolidInstance(name,name,name,SolidTopology.build(verts,np.asarray(tris)),verts)
    for extra in ([],[.49],[.49,.51]):
        fresh('Excluded crossing and enclosed island',frame_end=1)
        inner=solid('Insert',[0.,*extra])
        outer=solid('Shell',[0.])
        verts = np.empty((8,3))
        verts[outer.topology.source_vidx] = 12.5*outer.P[:8]
        outer=SolidInstance('Outer','Outer','Outer',outer.topology,verts)
        exclusion=[(inner.P[0],.05),(np.array([.5,0,0]),.11)]
        result=measure_pair_overlap(inner,outer,limit_m=.004,exclusions=exclusion)
        assert result.depth_m > .40 and result.enclosed, (extra,result)


def scaled_box(name, location, size):
    """Use a unit mesh so the evaluated transform supplies all three dimensions."""
    obj = box(name, location, (1, 1, 1))
    obj.scale = size
    return obj


orientations = ((0, 0, 0), (.23, .31, .45), (-.41, .16, -.78))


def evaluated(obj, rotation=None, offset=(0., 0., 0.)):
    placed = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = placed.data
    mesh.calc_loop_triangles()
    local = np.array([v.co for v in mesh.vertices], dtype=np.float64)
    tris = np.array([t.vertices for t in mesh.loop_triangles])
    topology = SolidTopology.build(local, tris)
    matrix = np.array(placed.matrix_world, dtype=np.float64)
    matrix[:3, 3] += offset
    if rotation is not None:
        matrix[:3] = rotation @ matrix[:3]
    world = local @ matrix[:3, :3].T + matrix[:3, 3]
    return SolidInstance(obj.name, obj.name, obj.name, topology, world, matrix_world=matrix)


def flush_details():
    """Flush, spaced and crossing surfaces with either baked or unapplied scale."""
    from mathutils import Euler

    failures = []
    for make in (box, scaled_box):
        fresh('Inlaid scale', frame_end=1)
        floor = box('Oak', (0, 0, -.039), (1., 4.34, .078))
        edge = floor.modifiers.new('Eased edge', 'BEVEL')
        edge.width, edge.segments = .008, 3
        tick = make('Brass', (.4555, .1, .00019), (.051, .006, .00038))
        card = make('Card', (0, 0, 0), (.20, .003, .35))
        knife = make('Blade', (0, 0, 0), (.06, .25, .006))
        glass = sheet('Glass', (0, 0, 0), .60, .40)
        raised = make('Block', (0, 0, .012), (.08, .10, .04))
        bpy.context.view_layer.update()
        for orientation in orientations:
            rotation = np.array(Euler(orientation).to_matrix(), dtype=float)
            wood = evaluated(floor, rotation)
            brass = evaluated(tick, rotation)
            assert not brass.topology.is_thin_sheet
            for a, b in ((wood, brass), (brass, wood)):
                result = measure_pair_overlap(a, b, limit_m=.004, clearance_m=.001)
                if result.through_pierce or result.depth_m > 1e-6 or result.clearance_m > 1e-6:
                    failures.append((make.__name__, orientation, a.name, result.depth_m, result.clearance_m))
            # The matrix roundoff guard is bounded well below a 20 micrometre intrusion.
            sunk = evaluated(tick, rotation, (0, 0, -.00002))
            for a, b in ((wood, sunk), (sunk, wood)):
                depth = measure_pair_overlap(a, b, limit_m=.00001).depth_m
                assert depth > .00001, (make.__name__, orientation, a.name, depth)
            gap = evaluated(tick, rotation, (0, 0, .002))
            distance = measure_pair_overlap(wood, gap, limit_m=.004, clearance_m=.004)
            assert distance.depth_m == 0 and .00199 < distance.clearance_m < .00201, distance
            collision = measure_pair_overlap(wood, evaluated(raised, rotation), limit_m=.004)
            assert collision.depth_m > .0079, collision
            blade = evaluated(knife, rotation)
            for plate in (card, glass):
                result = measure_pair_overlap(evaluated(plate, rotation), blade, limit_m=.004)
                if result.depth_m <= .004 or not result.through_pierce:
                    failures.append((make.__name__, orientation, plate.name, result.depth_m, result.through_pierce))
    assert not failures, failures


def scaled_panels():
    """A rotated scaled cube can pass through a second plate between poses."""
    from mathutils import Euler, Vector

    for orientation in orientations:
        for offset in (0., .46):
            scene = fresh('Unapplied dimensions', frame_end=8)
            rotation = Euler(orientation).to_matrix()
            pane = scaled_box('Pane', (0, 0, 1), (.6, .003, .6))
            mover = scaled_box('Card', (0, 0, 1), (.2, .003, .2))
            pane.rotation_euler = mover.rotation_euler = orientation
            for frame in (1, 8):
                travel = .0008 * (-5.03 + 2 * (frame - 1))
                loc = rotation @ Vector((offset, travel, 0)) + Vector((0, 0, 1))
                set_key(mover, frame, loc=loc)
            linear(mover)
            overlap(inspect(scene), (orientation, offset), 'pass' if offset else 'fail')


def mount(scene, location, angles, *objects):
    parent = bpy.data.objects.new('Stand', None)
    scene.collection.objects.link(parent)
    parent.location = location
    parent.rotation_euler = angles
    for obj in objects:
        obj.parent = parent
    bpy.context.view_layer.update()


def placed_inlays():
    """Blender writes the parent transform to both objects at single precision."""
    for make in (box, scaled_box):
        for angles in orientations:
            scene = fresh('Mounted ruler', frame_end=1)
            board = box('Oak', (0, 0, -.039), (1., 4.34, .078))
            edge = board.modifiers.new('Edge', 'BEVEL')
            edge.width, edge.segments = .008, 3
            mark = make('Brass', (.4555, .1, .00019), (.051, .006, .00038))
            mount(scene, (1.97, 1.1, 2.1), angles, board, mark)
            rule = ClearanceRule('Brass', 'Oak', .001)
            overlap(inspect(scene), ('flush', make.__name__, angles), 'pass')
            overlap(inspect(scene, clearance_rules=[rule]), 'missing clearance')
            mark.location.z += .002
            bpy.context.view_layer.update()
            overlap(inspect(scene, clearance_rules=[rule]), '2 mm gap', 'pass')
            # This placement once reported the board's length as the penetration.
            board.parent.location = (1.7, -.03, 1.2)
            mark.location.z = .00019 - .0002
            bpy.context.view_layer.update()
            oak, brass = evaluated(board), evaluated(mark)
            normal = np.array(board.parent.matrix_world)[:3, 2]
            for a, b, sign in ((oak, brass, -1), (brass, oak, 1)):
                hit = measure_pair_overlap(a, b, limit_m=.004)
                assert abs(hit.depth_m - .0002) < .000002, (angles, a.name, hit)
                assert hit.way_out is not None and sign * (hit.way_out @ normal) > .000198, hit
                # The reported contact must be at the inlay, not the far end of the board.
                centre = np.array(mark.matrix_world)[:3, 3]
                assert hit.point is not None and np.linalg.norm(hit.point - centre) < .026, hit
            overlap(inspect(scene), '0.2 mm inlay', 'pass')
            overlap(inspect(scene, clearance_rules=[rule]), 'inlay with required gap')
            mark.location.z = .00219
            block = make('Block', (0, 0, .012), (.08, .1, .04))
            block.parent = board.parent
            bpy.context.view_layer.update()
            overlap(inspect(scene), '8 mm intrusion')


def bent_cards():
    """A shaft piercing a curved card can miss the coarse grid on both surfaces."""
    import bmesh

    for make in (box, scaled_box):
        for angles in orientations:
            scene = fresh('Curved sign', frame_end=1)
            card = make('Card', (0, 0, 0), (.2, .003, .35))
            mesh = bmesh.new()
            try:
                mesh.from_mesh(card.data)
                edges = [e for e in mesh.edges if abs(e.verts[0].co.x - e.verts[1].co.x) > .05]
                bmesh.ops.subdivide_edges(mesh, edges=edges, cuts=9, use_grid_fill=True)
                mesh.to_mesh(card.data)
            finally:
                mesh.free()
            card.data.update()
            card.shape_key_add(name='Basis')
            bend = card.shape_key_add(name='Bend')
            for point in bend.data:
                point.co.y += .025 * (point.co.x * card.scale.x / .1) ** 2 / card.scale.y
            bend.value = 1.
            rod = box('Shaft', (0, 0, 0), (.011, .25, .011))
            mount(scene, (.5, 0, 1), angles, card, rod)
            for offset in (.013, .046, .12):
                rod.location.x = offset
                bpy.context.view_layer.update()
                overlap(inspect(scene), (make.__name__, angles, offset), 'pass' if offset > .1 else 'fail')
            # The end of the shaft touches only the outside skin of the bend.
            rod.location = (0, .126, 0)
            bpy.context.view_layer.update()
            overlap(inspect(scene), 'one side only', 'pass')


cases = [visibility, topology, orbit, seam, windows, enclosed, thin, glazing, sampled_contact,
         eased, mixed, skin, flush_details, scaled_panels, placed_inlays, bent_cards]
asked = set(sys.argv[sys.argv.index('--')+1:])
failed = []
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
