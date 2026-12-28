# SPDX-License-Identifier: MIT
# Translated from src/validation/audit_input.js. Do not edit.
"""NEngine Common Audit Input

Reads the shared input form `{ root, figures, camera, width, height, evalFrame, start, end, frames, fps, loop }`
for validation checks: normalises `figures` to `{ name: figure }`, builds a `view` via `createView()`, resolves
the frame list, validates required fields, and provides `pose(frame)` which applies returned poses, guards
against a switched-off stage, and refreshes world matrices and the view.
"""
from ..js import (Obj, RangeError, at, entries, every, fields, get, has_own, is_finite, is_object, nil, number, text,
    truthy, undefined, values)
from . import motion_envelope as _motion_envelope
from ..core.camera import createView

def isFigure(x):
    return bool(x and is_object(x) and callable(get(x, "applyPose")))

def isStageShown(o):
    """Whether `o` and every ancestor up to the scene root are visible."""
    p = o
    while p:
        if not p.visible:
            return False
        p = p.parent
    return True

def normalizeFigures(raw, name=undefined):
    if nil(raw):
        return Obj()
    if isFigure(raw):
        return Obj({text(get(raw, "name") if truthy(get(raw, "name")) else "figure"): raw})
    if isinstance(raw, list):
        out = Obj()
        for f in raw:
            if not f or not is_object(f):
                raise RangeError(f"{text(name)}: every entry in figures must be a figure")
            key = f.name if truthy(f.name) else "figure"
            if has_own(out, key):
                raise RangeError(f"{text(name)}: two figures share the name \"{text(key)}\"")
            out[key] = f
        return out
    if is_object(raw):
        out = Obj()
        for k, f in entries(raw):
            if not f or not is_object(f):
                raise RangeError(f"{text(name)}: figures.{text(k)} is missing")
            out[k] = f
        return out
    raise RangeError(f"{text(name)}: figures must be a figure, a list of figures, or a {{ name: figure }} map")

def readAuditInput(input=undefined, opts=undefined):
    """Normalises common audit input and verifies every field named in `needs`.
    Missing required fields throw a `RangeError` naming both check and field.
    """
    name, needs, allowHiddenRoot = fields(opts, name="audit", needs=[], allowHiddenRoot=False)
    if not input or not is_object(input):
        raise RangeError(f"{name}: expected an input object")
    root, figures, camera, width, height, evalFrame, start, end, frames, fps, loop = fields(input, root=None,
        figures=None, camera=None, width=None, height=None, evalFrame=None, start=0, end=None, frames=None, fps=60,
        loop=False)

    if not fps > 0:
        raise RangeError(f"{name}: fps must be positive")
    if not nil(evalFrame) and not callable(evalFrame):
        raise RangeError(f"{name}: evalFrame must be a function")

    figureMap = normalizeFigures(figures, name)
    figureList = values(figureMap)

    frameList = []
    if not nil(frames):
        if not isinstance(frames, list) or not every(frames, is_finite):
            raise RangeError(f"{name}: frames must be a list of frame numbers")
        frameList = [*frames]
    elif not nil(end):
        if not is_finite(start) or not is_finite(end):
            raise RangeError(f"{name}: start and end must be finite numbers")
        f = start
        while f < number(end):
            frameList.append(f)
            f += 1

    view = None
    if not nil(camera):
        if not number(width) > 0:
            raise RangeError(f"{name}: width is required with camera")
        if not number(height) > 0:
            raise RangeError(f"{name}: height is required with camera")
        view = createView(camera, width, height)

    for field in needs:
        if field == "root":
            if not root or not callable(get(root, "updateMatrixWorld")):
                raise RangeError(f"{name}: root is required")
        elif field == "figures":
            if not len(figureList):
                raise RangeError(f"{name}: figures is required")
        elif field == "camera" or field == "view":
            if not view:
                raise RangeError(f"{name}: {text(field)} is required")
        elif field == "width":
            if not number(width) > 0:
                raise RangeError(f"{name}: width is required")
        elif field == "height":
            if not number(height) > 0:
                raise RangeError(f"{name}: height is required")
        elif field == "evalFrame":
            if not callable(evalFrame):
                raise RangeError(f"{name}: evalFrame is required")
        elif field == "frames":
            if not len(frameList):
                raise RangeError(f"{name}: frames is required")
        elif field == "end":
            if not number(end) > start:
                raise RangeError(f"{name}: end must be greater than start")
        elif nil(at(input, field)):
            raise RangeError(f"{name}: {text(field)} is required")

    def pose(frame=undefined, *_):
        if evalFrame:
            returned = evalFrame(frame)
            if len(figureList) and returned is not undefined:
                _motion_envelope.poseFigures(figureList, returned)
        if root:
            if not allowHiddenRoot and not isStageShown(root):
                raise RangeError(f"{name}: the stage is switched off; pose it through director.evaluate(frame)")
            root.updateMatrixWorld(True)
        if view:
            view.update()

    return Obj(root=root, figures=figureMap, view=view, evalFrame=evalFrame, start=start, end=end, frames=frameList,
        fps=fps, loop=bool(loop), pose=pose)

