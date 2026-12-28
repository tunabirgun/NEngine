# SPDX-License-Identifier: MIT
"""Solver verification (against recorded human curves, contact, smoothness & planted faults)
and pure-Python static figure mesh export (`body` mode) replacing the old Node reference script.
"""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tests'))


def export_body(out: Path):
    """Export static stand-in figure parts (`body.json`) from the translated Python engine."""
    from nengine.engine.characters.figures import createFigure
    from nengine.engine.characters.motions import planWalk
    from nengine.engine.core.atelier import createAtelier
    from nengine.engine.core.three import Group, Matrix4, Vector3
    from nengine.engine.js import Obj

    out.mkdir(parents=True, exist_ok=True)
    height, distance, pace, fps = 1.72, 5, 1.3, 60
    f = createFigure(createAtelier(), Group(), Obj(height=height, coat='shirt', garments='panels'))
    plan = planWalk(f, Obj(waypoints=[[0, 0], [0, distance]], startFrame=0, pace=pace, fps=fps))
    joints, bindings = {}, {}

    def bind(name, origin, rotation=None):
        rot = origin if rotation is None else rotation
        joints[name] = (origin, rot)
        bindings[rot] = name

    for key in ('root', 'hips', 'lumbar', 'thoracic', 'cervical', 'head'):
        bind(key, f[key])
    for i, side in enumerate('RL'):
        leg, arm = f.legs[i], f.arms[i]
        for chain, upper, lower, base in ((leg, 'thigh', 'shin', 'hip'), (arm, 'upper', 'forearm', 'shoulder')):
            bind(upper + side, chain.start, chain.a)
            bind(lower + side, chain.joint, chain.b)
            bind(base + side, chain.shoulder)
            bind(('elbow' if getattr(chain, 'arm', False) else 'knee') + side, chain.joint)
        bind('ankle' + side, leg.end)
        bind('toe' + side, leg.toePivot)
        bind('wrist' + side, arm.end)
        bind('hand' + side, arm.rig.root)

    f.applyPose(plan.pose(0))
    f.root.updateWorldMatrix(True, True)

    bind_pose = {}
    for name, (origin, axis) in joints.items():
        m = Matrix4().extractRotation(axis.matrixWorld)
        m.elements[12] = origin.matrixWorld.elements[12]
        m.elements[13] = origin.matrixWorld.elements[13]
        m.elements[14] = origin.matrixWorld.elements[14]
        bind_pose[name] = m

    parts = []

    def visit(mesh):
        if not getattr(mesh, 'isMesh', False):
            return
        node = mesh
        while node not in bindings:
            node = node.parent
        bone = bindings[node]
        relative = bind_pose[bone].clone().invert().multiply(mesh.matrixWorld)
        attrs = mesh.geometry.attributes
        pos, uv = attrs.position, getattr(attrs, 'uv', None)
        vertices = [Vector3().fromBufferAttribute(pos, j).applyMatrix4(relative).toArray()
                    for j in range(pos.count)]
        idx = mesh.geometry.index
        parts.append({
            'bone': bone,
            'vertices': vertices,
            'triangles': list(idx.array) if idx else None,
            'uv': list(uv.array) if uv else None,
            'color': mesh.material.color.toArray(),
            'roughness': mesh.material.roughness,
        })

    f.root.traverseVisible(visit)
    assert len(parts) > 0
    (out / 'body.json').write_text(json.dumps({'height': height, 'parts': parts}))
    print(f"Exported body.json: {len(parts)} parts, {sum(len(p['vertices']) for p in parts)} vertices")


args = sys.argv[sys.argv.index('--') + 1:]
out = Path(args[0]).resolve()
out.mkdir(parents=True, exist_ok=True)
mode = args[1] if len(args) > 1 else 'solver'

if mode == 'body':
    export_body(out)
else:
    from movement import run_solver_suite
    run_solver_suite()
    print("PASS SOLVER STAGE")
