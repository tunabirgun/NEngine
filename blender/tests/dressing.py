# SPDX-License-Identifier: GPL-3.0-or-later
"""Run with -- gnm_body.npz. Verify multi-garment dressing, clearance and plain heads."""
from math import radians
from pathlib import Path
import sys

import numpy as np
from mathutils.bvhtree import BVHTree
from numpy.linalg import norm

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine import api, scene as ne_scene
from nengine.scene.dresser import dress, neutral, wide
from nengine.scene.tailor import COLUMNS, ROWS, pose_piece
from nengine.solver.rig import rx


def seated_joints(ref):
    """Bend hips and knees from a standing joint dictionary into a seated pose."""
    j = {k: v.copy() for k, v in ref.items()}
    for s in ('L', 'R'):
        hip = j['thigh' + s][:3, 3].copy()
        rot_thigh = rx(radians(-82))
        for k in ('thigh' + s, 'shin' + s, 'ankle' + s, 'toe' + s):
            j[k][:3, 3] = rot_thigh @ (j[k][:3, 3] - hip) + hip
            j[k][:3, :3] = rot_thigh @ j[k][:3, :3]
        knee = j['shin' + s][:3, 3].copy()
        rot_shin = rx(radians(82))
        for k in ('shin' + s, 'ankle' + s, 'toe' + s):
            j[k][:3, 3] = rot_shin @ (j[k][:3, 3] - knee) + knee
            j[k][:3, :3] = rot_shin @ j[k][:3, :3]
    return j


def check_mesh_intact(piece, posed, max_edge=.15):
    assert len(piece.f) > 1000 and len(piece.p) > 500
    assert np.isfinite(piece.p).all() and np.isfinite(posed).all()
    assert piece.f.min() >= 0 and piece.f.max() < len(piece.p)
    wsum = piece.a['w'].sum(1)
    assert wsum.min() > .98 and wsum.max() < 1.02, (float(wsum.min()), float(wsum.max()))
    for pts in (piece.p, posed):
        e0 = norm(pts[piece.f[:, 1]] - pts[piece.f[:, 0]], axis=1)
        e1 = norm(pts[piece.f[:, 2]] - pts[piece.f[:, 1]], axis=1)
        e2 = norm(pts[piece.f[:, 0]] - pts[piece.f[:, 2]], axis=1)
        worst = float(max(e0.max(), e1.max(), e2.max()))
        assert worst < max_edge, ('torn edge', worst)
    return worst


def check_cloth_outside_body(cloth_pts, body_tree, max_inward=.004):
    """Signed normal clearance of cloth vertices against the posed body surface."""
    depths = np.empty(len(cloth_pts))
    for i, v in enumerate(cloth_pts):
        hit = body_tree.find_nearest(v.tolist())
        depths[i] = (v - np.array(hit[0])) @ np.array(hit[1])
    worst = float(depths.min())
    inside_pct = float((depths < -max_inward).mean())
    assert inside_pct < .005 and worst > -.012, ('cloth inside body', worst, inside_pct)
    return worst


def main():
    path = sys.argv[sys.argv.index('--') + 1]
    assert {'dresser', 'garments', 'looks', 'tailor', 'dress', 'Person', 'Head'} <= set(api.__all__)
    assert ne_scene.dresser is api.dresser and ne_scene.garments is api.garments

    walk = api.Walk(distance=2., pace=1.1, seed=1)
    ref = walk.pose(0).all_joints()
    walk_mid = walk.pose(42).all_joints()
    seat = seated_joints(ref)

    specs = [
        ('woman_coat', dict(
            sex='f', build=-.25, seed=11,
            wear=[('jeans', (.08, .12, .22)), ('sweater', (.38, .18, .14), {'pattern': ('stripes', (.85, .82, .76), .05)}), ('trench', (.42, .35, .25))],
            bags=[('bag', (.12, .08, .06))],
            hair=('bob', (.06, .04, .03)),
            phones=(.04, .04, .05),
            shoes=('running', (.8, .78, .74)),
        ), None),
        ('man_blazer', dict(
            sex='m', build=.45, seed=23,
            wear=[('cargo', (.32, .28, .22)), ('shirt', (.76, .78, .80), {'stripe': (.20, .28, .44)}), ('blazer', (.07, .09, .14), {'front': 'closed'})],
            bags=[('backpack', (.10, .12, .14))],
            hair=('crop', (.04, .03, .02)),
            hat=('cap', (.14, .16, .20)),
            beard='short',
            shoes=('derby', (.12, .08, .05)),
        ), None),
        ('woman_skirt', dict(
            sex='f', build=.0, seed=37,
            wear=[('skirt', (.10, .12, .18), {'cut': 'dress', 'belt': (.12, .08, .05)}), ('cardigan', (.24, .14, .12))],
            bags=[('beltbag', (.06, .06, .07))],
            scarf=('hijab', (.18, .24, .30)),
            shoes=('flat', (.10, .07, .05)),
        ), None),
    ]

    for label, spec, pose in specs:
        P, table, out = dress(spec, path, ref, pose=pose)
        assert out.hem is not None or label == 'man_blazer'
        # Plain egg head default: scanned face/ears are replaced by the smooth egg.
        head = api.Head(table)
        assert not (head.keep & table.person.groups['ears'][table.f].any(1)).any()
        assert len(head.egg[0]) > 200 and len(head.egg[1]) > 400

        maps = wide(P.bones(P.pose(neutral(ref) if pose is None else pose)))
        posed = pose_piece(out, maps)
        worst_edge = check_mesh_intact(out, posed)

        # Also check a second posed walk frame does not tear the skinned mesh.
        walk_maps = wide(P.bones(P.pose(walk_mid)))
        check_mesh_intact(out, pose_piece(out, walk_maps))

        if label == 'woman_skirt':
            # Verify the settled skirt hem drapes over seated knees via hem.swing without tearing.
            seat_frame = P.pose(seat)
            seat_body = P.bones(seat_frame)
            n = P.names
            legs = np.array([[seat_frame[n.index(f'{a}_{b}')][:3, 3] for b in ('leg', 'knee', 'foot')] for a in ('left', 'right')])
            cage = api.hem_cage(out.hem, COLUMNS, ROWS)
            hips_seq = np.repeat(seat_body[None, 0], 18, axis=0)
            legs_seq = np.repeat(legs[None], 18, axis=0)
            hem_maps = api.swing_hem(cage, hips_seq, legs_seq, 1 / 30)
            seat_maps = np.concatenate((seat_body, hem_maps[-1]), axis=0)
            check_mesh_intact(out, pose_piece(out, seat_maps))

        # Verify settled main garments stay outside the posed body surface.
        body = table.surface()
        body_posed = pose_piece(body, maps)
        body_tree = BVHTree.FromPolygons(body_posed.tolist(), body.f.tolist(), all_triangles=True)
        # Part 0 is the trimmed body, remaining parts include garments, accessories, and shoes.
        cloth_faces = out.g['part'] > 0
        cloth_verts = np.unique(out.f[cloth_faces])
        # Exclude shoe soles under the feet and head accessories; test garment vertices on trunk/limbs.
        garment_mask = (out.a['rest'][cloth_verts, 1] > table.ankle + .05) & (out.a['rest'][cloth_verts, 1] < table.neck[1] + .02)
        cloth_pts = posed[cloth_verts[garment_mask]]
        assert len(cloth_pts) > 500
        min_clear = check_cloth_outside_body(cloth_pts, body_tree)
        print(f'PASS dress {label}: verts={len(out.p)}, faces={len(out.f)}, '
              f'max_edge={worst_edge*1000:.1f} mm, min_clear={min_clear*1000:.1f} mm', flush=True)

        if label == 'woman_coat':
            pat_on = np.flatnonzero(out.a['pat'][:, 2] > 0.)
            assert 'pat' in out.a and 'pat2' in out.a and len(pat_on) > 100
            import bpy
            mesh = bpy.data.meshes.new('pattern_check')
            sub = pat_on[:8]
            mesh.from_pydata(out.p[sub].tolist(), [], [[0, 1, 2], [2, 3, 0]])
            api.patterns.attach(mesh, out.a['pat'][sub], out.a['pat2'][sub])
            assert {'Pat', 'Pat2'} <= set(mesh.attributes.keys())
            mat = bpy.data.materials.new('pattern_mat')
            mat.use_nodes = True
            tree = mat.node_tree
            col = tree.nodes.new('ShaderNodeAttribute')
            col.attribute_name = 'Col'
            out_sock = api.patterns.nodes(tree, col.outputs['Color'])
            assert out_sock is not None
            bpy.data.materials.remove(mat)
            bpy.data.meshes.remove(mesh)
            # Open-border-preserving mesh reduction shrinks face count cleanly while keeping finite vertices.
            part1 = out.g['part'] == 1
            kept, inv = np.unique(out.f[part1], return_inverse=True)
            q_red, f_red, c_red, m_red = api.tailor.reduce_mesh(
                out.p[kept], inv.reshape(-1, 3), out.g['col'][part1], out.g['mat'][part1],
                max(120, int(part1.sum() // 3)), weld=True,
            )
            assert 80 <= len(f_red) < int(part1.sum()) and np.isfinite(q_red).all()
            assert len(c_red) == 3 * len(f_red) and len(m_red) == len(f_red)
            # Folded hems get sharp edges via set_sharp_from_angle(70 deg); a smooth sleeve has none along its length.
            nr, nh = 24, 10
            ang = np.linspace(0., 2. * np.pi, nr, endpoint=False)
            ys = np.linspace(0., .30, nh)
            pts_s = np.stack((.06 * np.cos(ang)[None, :] * np.ones((nh, 1)),
                              ys[:, None] * np.ones((1, nr)),
                              .06 * np.sin(ang)[None, :] * np.ones((nh, 1))), -1).reshape(-1, 3)
            idx_s = np.arange(nr * nh).reshape(nh, nr)
            a_s, b_s = idx_s[:-1], idx_s[1:]
            c_s, d_s = np.roll(a_s, -1, 1), np.roll(b_s, -1, 1)
            f_s = np.vstack((np.stack((a_s, c_s, d_s), -1).reshape(-1, 3),
                             np.stack((a_s, d_s, b_s), -1).reshape(-1, 3)))
            sleeve = api.Piece({'p': pts_s, 'w': np.ones((len(pts_s), 1), 'f4')}, f_s,
                               {'col': np.full((len(f_s), 3), .4), 'mat': np.zeros(len(f_s), int)}, 'sleeve')
            folded = api.tailor.turn_hem(sleeve, width=.012, thick=.0025)
            for tag, kw in (('plain', {}), ('decimated', {'target_faces': 420})):
                me_fold = api.dresser.to_mesh(folded, 'SleeveFold_' + tag, convert=False, **kw)
                sharp_attr = me_fold.attributes.get('sharp_edge')
                assert sharp_attr is not None, ('expected sharp_edge attribute on folded hem mesh', tag)
                sharp_flags = np.empty(len(me_fold.edges), bool)
                sharp_attr.data.foreach_get('value', sharp_flags)
                e_verts = np.empty(2 * len(me_fold.edges), 'i4')
                me_fold.edges.foreach_get('vertices', e_verts)
                e_verts = e_verts.reshape(-1, 2)
                v_co = np.empty(3 * len(me_fold.vertices), 'f4')
                me_fold.vertices.foreach_get('co', v_co)
                v_y = v_co.reshape(-1, 3)[:, 1]
                e_y = v_y[e_verts]
                mid_sleeve = (e_y.min(1) > .04) & (e_y.max(1) < .26)
                at_hem = (e_y.max(1) < .025) | (e_y.min(1) > .275)
                assert int(sharp_flags[at_hem].sum()) >= 2 * nr, (tag, 'folded hem missing sharp edges', int(sharp_flags[at_hem].sum()))
                assert int(sharp_flags[mid_sleeve].sum()) == 0, (tag, 'smooth sleeve got sharp edges', int(sharp_flags[mid_sleeve].sum()))
                bpy.data.meshes.remove(me_fold)
            me_person = api.dresser.to_mesh(out, 'DressedPersonCheck')
            assert me_person.attributes.get('sharp_edge') is not None
            bpy.data.meshes.remove(me_person)
            # Planted negative control 1: tearing a single vertex fails check_mesh_intact.
            torn = posed.copy()
            torn[cloth_verts[0]] += (.30, 0., 0.)
            with np.testing.assert_raises(AssertionError):
                check_mesh_intact(out, torn)
            # Planted negative control 2: pulling garments inward into torso fails clearance.
            sunk = cloth_pts.copy()
            sunk[:, 0] *= .55
            sunk[:, 2] *= .55
            with np.testing.assert_raises(AssertionError):
                check_cloth_outside_body(sunk, body_tree)

    print('PASS dressing suite')


if __name__ == '__main__':
    main()
