# SPDX-License-Identifier: GPL-3.0-or-later
"""All movements in one table, and how each one is planned. Panel, chooser, search and tests are made from this table."""
from dataclasses import dataclass
from math import atan2, degrees, hypot
from types import SimpleNamespace

from mathutils import Matrix
import numpy as np

from ..solver.path import WalkPath
from . import preset
from .idle import Idle
from .models import body_envelope
from .walk import StyledWalk

ASIDE = 35  # degrees that a walk may begin beside the way the person faces
ALONE = {('walk', 'Carrying')}  # only as the single movement of a person: the crate cannot be put down yet


class Aside(ValueError):
    """A walk would begin to another side than the person faces."""
    def __init__(self, step):
        super().__init__('Finish is not in front of the person. Add a Turn before this walk')
        self.step = step


@dataclass(frozen=True)
class Movement:
    label: str
    icon: str
    group: str
    tooltip: str
    plan: object           # (rig, step, options, depsgraph) -> (plan, new place of the person or None)
    needs: tuple = ()      # properties of the person that point to other objects


def _bend(x, z):
    """A path to a point at `x`, `z` that begins straight ahead."""
    if abs(x) < 0.003*z:
        return WalkPath.straight(hypot(x, z))
    u = np.linspace(0, 1, 40)[:, None]
    a, b, c = np.array((0, 0)), np.array((0, hypot(x, z)/2.5)), np.array((x, z))
    return WalkPath.from_points((1-u)**2*a + 2*u*(1-u)*b + u*u*c)


def walk(rig, step, o, depsgraph):
    from .animation import curve_to_path, plan_for
    if step.first:
        plan, origin, heading = plan_for(rig, depsgraph=depsgraph, o=o, needs=step.needs)
        return plan, (origin, heading)
    scale = round(rig.ne_person.height, 5)/1.72
    here = step.world.inverted()
    if step.needs.get('ne_path'):
        points = []
        origin, heading, _ = curve_to_path(step.needs['ne_path'], scale, depsgraph=depsgraph)
        away = here @ origin
        turn = Matrix.Rotation(heading-step.world.to_euler().z, 3, 'Z').to_euler().z
        if away.xy.length > 0.25 or abs(degrees(turn)) > ASIDE:
            raise ValueError('The path must begin where the person stands and in the way they face')
        path = _path_from(step.needs['ne_path'], here, depsgraph)
    else:
        if not step.needs.get('ne_finish'):
            raise ValueError('Choose where the walk ends')
        to = here @ step.needs['ne_finish'].matrix_world.translation
        x, z = to.x, -to.y
        if not 0.5 <= hypot(x, z)*scale <= 20:
            raise ValueError('Put Finish 0.5 to 20 m away from the person')
        if abs(degrees(atan2(x, z))) > ASIDE:
            raise Aside(step)
        path = _bend(x, z)
    plan = StyledWalk(path.length, round(o.speed, 5)/scale, o, body_env=body_envelope(rig), path=None if path.is_straight else path)
    return plan, None


def _path_from(curve, here, depsgraph):
    mesh = curve.evaluated_get(depsgraph).to_mesh()
    try:
        points = [here @ (curve.matrix_world @ v.co) for v in mesh.vertices]
    finally:
        curve.evaluated_get(depsgraph).to_mesh_clear()
    if points[-1].xy.length < points[0].xy.length:
        points.reverse()
    return WalkPath.from_points([(0, 0)]+[(p.x, -p.y) for p in points if p.xy.length > 0.3])


def turn(rig, step, o, depsgraph):
    angle = o.angle
    if step.needs.get('ne_face'):
        to = step.world.inverted() @ step.needs['ne_face'].matrix_world.translation
        angle = atan2(to.x, -to.y)
    scale = round(rig.ne_person.height, 5)/1.72
    how = SimpleNamespace(**{**preset('walk', o.manner), 'speed': round(o.speed, 5)/scale, 'before': 0., 'after': 0.})
    if abs(angle) < 0.03:
        raise ValueError('Choose a larger angle')
    return StyledWalk(0., how.speed, how, body_env=body_envelope(rig), turn=angle), None


def idle(rig, step, o, depsgraph):
    return Idle(step.before, step.after, o, step.until), None


MOVEMENTS = {
    'walk': Movement('Walk', 'ANIM', 'Walking', 'Walk to a marker or along a curve', walk, ('ne_start', 'ne_finish', 'ne_path')),
    'turn': Movement('Turn', 'FILE_REFRESH', 'Turning', 'Turn on the spot with real steps', turn, ('ne_face',)),
    'idle': Movement('Idle', 'USER', 'Resting', 'Stand, breathe, shift the weight and look around', idle),
}
