# SPDX-License-Identifier: GPL-3.0-or-later
"""Check seated cloth stability, response and repeatability on three chairs."""
import numpy as np

from nengine.engine.characters import index as figures
from nengine.engine.characters.sitting import buildSittingPose
from nengine.engine.characters.sitting_legs import normalizeSeat, solveSittingLegs
from nengine.engine.core.index import THREE, createAtelier
from nengine.engine.js import Obj
from nengine.engine.library.seating import index as seats


def measure(chair, coat, way):
    atelier = createAtelier("archival_paper")
    world = THREE.Group()
    seat = seats.createSeating(atelier, world, chair, Obj(name="Seat"))
    actor = figures.createFigure(
        atelier, world, Obj(name="Visitor", height=1.72, coat=coat, garments="continuous",
                             armPosture="relaxed", hands="articulated", upperBody="articulated"))
    if coat == "overcoat":
        figures.wearFootwear(atelier, actor, Obj(kind="longBoot"))
    world.updateMatrixWorld(True)
    surface = normalizeSeat(actor, seat, Obj(placeIndex=0))
    legs = solveSittingLegs(actor, way, "left", surface)
    assert legs.ok, (chair, way, legs.why)
    pose = buildSittingPose(actor, surface, legs).pose
    height = pose.hips.dy

    def fabric(shift):
        pose.hips.dy = height + shift
        actor.applyPose(pose)
        world.updateMatrixWorld(True)
        part = actor.garments.parts[0]
        coordinates = np.asarray(part.geometry.attributes.position.array, dtype=np.float64).copy().reshape(-1, 3)
        assert len(coordinates) > 100 and np.isfinite(coordinates).all()
        return coordinates

    base = fabric(0.0)
    def displacement(delta):
        return float(np.max(np.linalg.norm(fabric(delta) - base, axis=1)))

    # Round-off in the solver and float32 placement in Blender should both
    # leave a landed link resting on the cushion.
    for offset, limit in ((1e-15, 1e-6), (1e-14, 1e-6), (1e-9, 1e-6),
                          (3e-8, 5e-6), (1e-7, 1e-5)):
        drift = max(displacement(-offset), displacement(offset))
        assert drift < limit, (chair, "unstable fold", offset, drift)
    # A real height change still moves the surface and returning restores it.
    assert displacement(0.003) > 0.0005, (chair, "no response")
    assert displacement(0.0) < 1e-6, (chair, "did not return")
    print("PASS seated cloth", chair, coat, way, flush=True)


for case in (("chair.shell_lounge", "overcoat", "ankle_on_knee"),
             ("chair.bentwood_cafe", "overcoat", "ankles_under"),
             ("chair.shaker_dining", "jacket", "ankle_on_knee")):
    measure(*case)
