# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/scenes/Scene.js, shortened to the used part. Do not edit.
from ...js import Obj, undefined
from ..core.Object3D import Object3D
from ..math.Euler import Euler

class Scene(Object3D):
    def __init__(self):
        super().__init__()

        self.isScene = True

        self.type = "Scene"

        self.background = None

        self.environment = None

        self.fog = None

        self.backgroundBlurriness = 0

        self.backgroundIntensity = 1

        self.backgroundRotation = Euler()

        self.environmentIntensity = 1

        self.environmentRotation = Euler()

        self.overrideMaterial = None

        if not True:
            __THREE_DEVTOOLS__.dispatchEvent(CustomEvent("observe", Obj(detail=self)))

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.background = source.background.clone() if source.background is not None else None
        self.environment = source.environment.clone() if source.environment is not None else None
        self.fog = source.fog.clone() if source.fog is not None else None

        self.backgroundBlurriness = source.backgroundBlurriness
        self.backgroundIntensity = source.backgroundIntensity
        self.backgroundRotation.copy(source.backgroundRotation)

        self.environmentIntensity = source.environmentIntensity
        self.environmentRotation.copy(source.environmentRotation)

        self.overrideMaterial = source.overrideMaterial.clone() if source.overrideMaterial is not None else None

        self.matrixAutoUpdate = source.matrixAutoUpdate

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        if self.fog is not None:
            data.object.fog = self.fog.toJSON()

        data.object.backgroundBlurriness = self.backgroundBlurriness
        data.object.backgroundIntensity = self.backgroundIntensity
        data.object.backgroundRotation = self.backgroundRotation.toArray()

        data.object.environmentIntensity = self.environmentIntensity
        data.object.environmentRotation = self.environmentRotation.toArray()

        return data

