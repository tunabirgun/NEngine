# SPDX-License-Identifier: MIT
# Translated from src/library/arch_kit.js. Do not edit.
"""NEngine Architectural Kit of Parts (1:1 Metres, Y-up)

Parametric structural parts across eras and cultures, reduced to the profile that makes each
recognisable. `arch_compose.js` assembles them into shells; this module is the part catalog.

Factories take `(K, parent, opts)` and accept `name`, `x`, `y`, `z`, `yaw` and `material` (an
atelier material or a stock name). Parts run along local X, stand on y = 0 and face +Z. Walls
keep their inner face on z = 0 with the thickness behind it; floors walk on y = 0; vaults and
domes put their springing line there, roofs their wall plate. Each returns a group with

  userData.info     dimensions, `variant` (row id), `setting { eraStart, eraEnd, culture, style }`
  userData.anchors  named points such as `top`, `crown`, `oculus`
  userData.arch     proportion records read by `auditArchitecture`

`section: 'stage'` on vaults, domes, roofs and ceilings leaves out what stands between the
stage camera (+X, +Z, above) and the space, keeping ribs and rafters as the line of the cut.

| Group    | Factory (`option`: values)                                                         |
|----------|------------------------------------------------------------------------------------|
| Supports | `createColumn`, `createColonnade` (`order`: keys of `COLUMN_ORDERS`)               |
| Spans    | `createEntablature`, `createPediment`, `createBeam`, `createArch` (`profile`: keys |
|          | of `ARCH_PROFILES`), `createArcade`, `createJoistCeiling`, `createFlatSlab`        |
| Vaults   | `createVault`, `createDome`, `createMuqarnas`                                      |
| Walls    | `createWallBay` (`type`: keys of `WALL_TYPES`), `createScreenBay`                  |
| Floors   | `createFloorBay` (`type`: keys of `FLOOR_TYPES`)                                   |
| Edges    | `createStylobate`, `createDais`, `createStair`, `createBalustrade`                 |
| Roofs    | `createTruss`, `createRoof` (`type`: keys of `ROOF_TYPES`)                         |
| Walks    | `createPortico`, `createCoveredWalk`, `createPergola`, `createEngawa`              |
"""
from ..js import Obj, at, freeze_data
from .arch.rules import checkArch
from .arch.structure import (createArcade, createArch, createBeam, createColonnade, createColumn, createEntablature,
    createFlatSlab, createJoistCeiling, createPediment, createTruss)
from .arch.vaults import createDome, createMuqarnas, createVault
from .arch.enclosure import createFloorBay, createScreenBay, createWallBay
from .arch.edges import (createBalustrade, createCoveredWalk, createDais, createEngawa, createPergola, createPortico,
    createRoof, createStair, createStylobate)

from .arch.rules import (ARCH_SOURCES, COLUMN_ORDERS, INTERCOLUMNIATION, ARCH_PROFILES, STAIR_LIMITS, TATAMI,
    TATAMI_ROOMS, KAMOI, ARCH_RULE_CODES, columnSize, axialSpacing, shaftDiminution, archCurve, archResidual, stairPlan,
    tatamiLayout, tatamiFaults, checkArch, erasOverlap, eraIntersection)
from .arch.variants import (ARCH_KIT_VARIANTS, ARCH_BODY)
from .arch.parts import (archMaterial)
from .arch.enclosure import (WALL_TYPES, FLOOR_TYPES)
from .arch.edges import (ROOF_TYPES, RAIL_STYLES)

ARCH_KIT_CATALOG = freeze_data(Obj(createColumn=createColumn, createColonnade=createColonnade,
    createEntablature=createEntablature, createPediment=createPediment, createBeam=createBeam, createArch=createArch,
    createArcade=createArcade, createTruss=createTruss, createJoistCeiling=createJoistCeiling,
    createFlatSlab=createFlatSlab, createVault=createVault, createDome=createDome, createMuqarnas=createMuqarnas,
    createWallBay=createWallBay, createScreenBay=createScreenBay, createFloorBay=createFloorBay,
    createStylobate=createStylobate, createDais=createDais, createStair=createStair, createBalustrade=createBalustrade,
    createRoof=createRoof, createPortico=createPortico, createCoveredWalk=createCoveredWalk,
    createPergola=createPergola, createEngawa=createEngawa))

def auditArchitecture(root):
    """Checks every proportion record under `root`: column slenderness and spacing, arch geometry,
    rise and going, and mat modules. Returns `{ ok, violations, stats }` like the other audits.
    """
    violations = []
    stats = Obj()
    def fn(o, *_):
        if not isinstance(o.userData.arch, list):
            return
        for record in o.userData.arch:
            stats[record.kind] = (at(stats, record.kind) or 0) + 1
            violations.extend(checkArch(record, o.name))
    root.traverse(fn)
    return Obj(ok=len(violations) == 0, violations=violations, stats=stats)


__all__ = ["ARCH_SOURCES", "COLUMN_ORDERS", "INTERCOLUMNIATION", "ARCH_PROFILES", "STAIR_LIMITS", "TATAMI",
    "TATAMI_ROOMS", "KAMOI", "ARCH_RULE_CODES", "columnSize", "axialSpacing", "shaftDiminution", "archCurve",
    "archResidual", "stairPlan", "tatamiLayout", "tatamiFaults", "checkArch", "erasOverlap", "eraIntersection",
    "ARCH_KIT_VARIANTS", "ARCH_BODY", "archMaterial", "WALL_TYPES", "FLOOR_TYPES", "ROOF_TYPES", "RAIL_STYLES",
    "createColumn", "createColonnade", "createEntablature", "createPediment", "createBeam", "createArch",
    "createArcade", "createTruss", "createJoistCeiling", "createFlatSlab", "createVault", "createDome",
    "createMuqarnas", "createWallBay", "createScreenBay", "createFloorBay", "createStylobate", "createDais",
    "createStair", "createBalustrade", "createRoof", "createPortico", "createCoveredWalk", "createPergola",
    "createEngawa", "ARCH_KIT_CATALOG", "auditArchitecture"]
