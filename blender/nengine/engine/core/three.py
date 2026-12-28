"""The three.js names the engine uses; everything comes from the translated MIT sources in `three/`."""

from ..js import undefined
from ..three import index as THREE
from ..three.addons.BufferGeometryUtils import mergeGeometries, mergeVertices, toCreasedNormals
from ..three.addons.RoundedBoxGeometry import RoundedBoxGeometry
from ..three.index import *

THREE.THREE = THREE


class _NoShaders:
    """GLSL text is of no use in Blender; every chunk is empty."""

    def __getattr__(self, name):
        return ""


ShaderChunk = THREE.ShaderChunk = _NoShaders()


def __getattr__(name):
    """Names of three.js that only exist for drawing."""
    if name.startswith("__"):
        raise AttributeError(name)
    return undefined
