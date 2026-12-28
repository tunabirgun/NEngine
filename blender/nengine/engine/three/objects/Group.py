# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/objects/Group.js, shortened to the used part. Do not edit.
from ..core.Object3D import Object3D

class Group(Object3D):
    def __init__(self):
        super().__init__()

        self.isGroup = True

        self.type = "Group"

