# SPDX-License-Identifier: MIT
# Translated from src/characters/interaction_grips.js. Do not edit.
"""NEngine Interaction Grips — which hand shape meets which handle, and where it touches

`gripFor` reads a contract handle and returns `{ frame, shape, grip }` for `planInteraction`.
Shapes are fitted to the real radius of the handle and work on both hands: the articulated hand
uses the joints and `contact`, the mitt its own parameters and `grasp`.
"""
import math
from ..js import Float64Array, Map, Obj, default, fields, fixed, freeze_data, get, merge, nil, take, text, undefined
from ..core import three as T
from ..core.math import clamp
from ..library.anchors import anchorsOf
from .figures import RIG
from .hand_grasp import fitCylinderGrasp, fitWrapGrasp, fitPinchGrasp, fitSphereGrasp
from .hand_model import createHandFrame, createHandPose, solveHandFrame
from .hand_poses import HAND_POSES
from .interaction import handleFrame, handlePlace

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
UP = freeze_data([0, 1, 0])

# Tip of the mitt for a curl, from the centreline its mesh is bent along.
def mittTip(curl):
    y = 0
    z = 0
    n = 48
    for i in range(1, n + 1):
        u = clamp(((i - 0.5) / n - 0.42) / 0.58)
        a = curl * u * u * u * (10 + u * (-15 + 6 * u))
        y -= math.sin(a) * RIG.handLength / n
        z += math.cos(a) * RIG.handLength / n
    return [y, z]

# Rise of a pressing finger toward its button: the soft side of the tip meets it.
FINGER_RISE = 0.34

def fn():
    base = HAND_POSES.point
    frame = solveHandFrame(Float64Array(base.joints), createHandFrame())
    tip = 1 * 12 + 9
    dir = (1 * 3 + 2) * 3
    r = 0.0056
    soft = [0, -math.sin(FINGER_RISE), math.cos(FINGER_RISE)]
    contact = [frame.points[tip + i] - frame.dirs[dir + i] * r + soft[i] * r for i in [0, 1, 2]]
    curl = 0.16
    y, z = take(mittTip(curl), 2)
    return freeze_data(merge(base, curl=curl, cup=0.18, thumbAbduct=0.12, thumbOppose=0.3, contact=freeze_data(contact),
        grasp=freeze_data([0, y + 0.002, z])))
pressing = fn()

open = createHandPose(Obj(thumb=[-8, 2, 4, 8], index=[-19, 7, 4, 5], middle=[-18, 7, 4, 0], ring=[-18, 7, 4, 3],
    little=[-17, 7, 4, 7], arch=2, contact=[0, -0.0152, 0.088], grasp=[0, -0.0105, 0.124]))

FIST = createHandPose(Obj(thumb=[18, 34.2, 30, 40.7], index=[72, 104, 70], middle=[80, 104, 70], ring=[86, 98, 70],
    little=[88, 90, 58.9], arch=16, contact=[0.004, 0.0065, 0.0935], grasp=[0, -0.004, 0.092]))

# Shapes beyond the pose library: an open hand that pushes, a finger that presses, a fist that knocks.
CONTACT_SHAPES = freeze_data(Obj(push=freeze_data(merge(open, curl=0.06, cup=0.06, thumbAbduct=0.35, thumbOppose=0.05)),
    press=pressing, knock=FIST))

SMALL_KNOB = 0.022  # m, radius that two fingers hold rather than the hand
cache = Map()

def fitted(key, make):
    if not cache.has(key):
        cache.set(key, make())
    return cache.get(key)

def formKey(figure):
    form = get(get(get(get(figure, "arms"), 0), "rig"), "form")
    return f"{fixed(form.girth, 3)}:{fixed(form.taper, 3)}" if form else "default"

def barShape(radius, scale, figure=undefined):
    """Bar held across the fingers; thin wires and bails are hooked rather than wrapped."""
    if figure is undefined:
        figure = None
    return fitted(f"bar/{fixed(radius, 4)}/{fixed(scale, 4)}/{formKey(figure)}", 
# Approach a moving lever with the thumb clear of the folding index.
lambda: fitWrapGrasp(radius, Obj(scale=scale, form=get(get(get(get(figure, "arms"), 0), "rig"), "form"), seat=0.073,
    thumbSeed=[0, 10, 0, 22])).shape)

def knobShape(radius, scale, figure=undefined):
    """Knob in the fingers of the whole hand."""
    if figure is undefined:
        figure = None
    return fitted(f"knob/{fixed(radius, 4)}/{fixed(scale, 4)}/{formKey(figure)}",
        lambda: fitSphereGrasp(Obj(radius=radius, scale=scale, form=get(get(get(get(figure, "arms"), 0), "rig"),
        "form"))).shape)

def pinchFit(thickness, scale, figure=undefined):
    """Pinch on a dial rim, curtain edge, or thin pull: `shape`, and the axes `grip` it was fitted along."""
    if figure is undefined:
        figure = None
    return fitted(f"pinch/{fixed(thickness, 4)}/{fixed(scale, 4)}/{formKey(figure)}",
        lambda: fitPinchGrasp(Obj(thickness=clamp(thickness, 0.004, 0.045), scale=scale, form=get(get(get(get(figure,
        "arms"), 0), "rig"), "form"))))

def pinchAt(figure, frame, thickness):
    """Thumb and forefinger on something small, coming at it along `frame.out`."""
    src = pinchFit(thickness, figure.scale, figure)
    shape, grip = src.shape, src.grip
    return Obj(frame=frame, shape=shape, grip=Obj(kind="pinch", fit=grip))

def medialOf(out, side):
    """Direction toward the middle of the body for a hand that works against `out`."""
    return V().crossVectors(V(*UP), V().copy(out).negate()).multiplyScalar(-1 if side else 1).normalize()

def gripFor(figure, object_, index, side, opts=undefined):
    """Hold on handle `index` of an object: levers and rings from above, upright bars with the thumb
    up, knobs with the palm behind them. `palm` overrides the way the palm faces, `shift` moves the
    hand along the bar.
    """
    palm, shift, follow, turns = fields(opts, palm=None, shift=0, follow=undefined, turns=0)
    src = handlePlace(figure, object_, index)
    out, frame = src.out, src.frame
    at = handleFrame(object_, index, Obj(shift=shift))
    if frame.kind == "knob" and frame.radius < SMALL_KNOB:
        return pinchAt(figure, at, 2 * frame.radius)
    if frame.kind == "knob":
        return Obj(frame=at, shape=knobShape(frame.radius, figure.scale, figure), grip=Obj(kind="knob",
            follow=default(follow, 0.6), roll=turns))
    upright = abs(V(*at.along).transformDirection(frame.node.matrixWorld).y) > 0.7
    scale = figure.scale * default(figure.dims.handScale, 1)
    # A ring is drawn by the crooks of the fingers. Leave clearance for its
    # curve and let the thumb close on the fingers outside the loop.
    shape = fitted(f"ring/{text(frame.radius)}/{text(scale)}/{formKey(figure)}",
        lambda: fitCylinderGrasp(Obj(radius=max(0.0058, frame.radius), tilt=0, scale=scale,
        form=figure.arms[0].rig.form)).shape) if frame.kind == "ring" else barShape(frame.radius, scale, figure)
    return Obj(frame=at, shape=shape, grip=Obj(kind="bar", follow=follow, palm=(medialOf(out,
        side).toArray() if upright else [0, -1, 0]) if nil(palm) else palm))

def pinchOn(figure, frame, thickness=0.016, extra=undefined):
    """Pinch on a rim, edge or fabric fold."""
    if extra is undefined:
        extra = Obj()
    return Obj(frame=frame, shape=pinchFit(thickness, figure.scale, figure).shape, grip=merge(Obj(kind="edge", thumb=1),
        extra))

def palmOn(frame, extra=undefined):
    """Open hand on a surface."""
    if extra is undefined:
        extra = Obj()
    return Obj(frame=frame, shape=CONTACT_SHAPES.push, grip=merge(Obj(kind="palm", pitch=0.38), extra))

def fingerOn(frame, extra=undefined):
    """Index finger, or the end of the mitt, on a surface."""
    if extra is undefined:
        extra = Obj()
    return Obj(frame=frame, shape=CONTACT_SHAPES.press, grip=merge(Obj(kind="finger", rise=FINGER_RISE, follow=0.5),
        extra))

def slideGrip(figure, object_, index, side):
    """Hold on the pull of a sliding panel: fingertips in a recessed one, a grip on a bar that stands off."""
    return gripFor(figure, object_, index, side,
        Obj(follow=0)) if anchorsOf(object_).handle[index].kind == "bar" else fingerOn(handleFrame(object_, index),
        Obj(rise=0.16, follow=0.3))
