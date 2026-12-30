# SPDX-License-Identifier: MIT
# Translated from src/core/steady_material.js. Do not edit.
"""Guard against single black or white pixels on materials that carry colour in their vertices.

Where a triangle covers only part of a pixel, multisampling reads colour and normal at the middle of that pixel, which
can lie outside the triangle. On a narrow triangle they then run far past the values at its corners: the colour falls
below zero or shoots up, the normals of a thin edge cancel out, and the pixel flashes for one frame.
`steadyVertexColors()` reads both inside the triangle (centroid sampling), keeps the colour in range and falls back to
the plane of the triangle for a normal that has cancelled out.
"""
from ..js import Error, JsTypeError, Obj, at, entries, freeze_data, get, includes, nil, replace, text, undefined
from . import three as T

KEY = "steadyVertexColors"
COLOR = "#include <color_fragment>"
NORMAL = "#include <normal_fragment_begin>"
PARTS = freeze_data(Obj(vertexShader=["color_pars_vertex", "normal_pars_vertex"], fragmentShader=["color_pars_fragment",
    "normal_pars_fragment"]))

def swap(source, from_, to):
    """Replaces text that must be there: a silent miss would leave the dots in."""
    if not includes(source, from_):
        raise Error(f"steadyVertexColors: the shader has no {text(from_)}")
    return replace(source, from_, lambda: to)

def steadyVertexColors(material):
    """Adds the guard to a lit material with vertex colours and returns it. An earlier `onBeforeCompile` still runs."""
    if not get(material, "vertexColors"):
        raise JsTypeError("steadyVertexColors: the material has no vertex colors")
    if hasSteadyVertexColors(material):
        return material
    inherited = material.onBeforeCompile
    inheritedKey = material.customProgramCacheKey()
    def steady_2(shader=undefined, renderer=undefined, *_):
        undefined if nil(inherited) else inherited(shader, renderer)
        for stage, names in entries(PARTS):
            for name in names:
                shader[stage] = swap(at(shader, stage), f"#include <{text(name)}>", replace(T.THREE.ShaderChunk[name],
                    "varying ", "centroid varying ", every=True))
        shader.fragmentShader = swap(shader.fragmentShader, COLOR, "diffuseColor.rgb *= clamp( vColor.rgb, 0.0, 1.0 );")
        shader.fragmentShader = swap(shader.fragmentShader, NORMAL,
            f"{NORMAL}\n  if ( ! ( dot( vNormal, vNormal ) > 0.04 ) || dot( normal, normalize( vViewPosition ) ) < 0.0 ) {{\n    vec3 facing = cross( dFdx( vViewPosition ), dFdy( vViewPosition ) );\n    normal = dot( facing, facing ) > 0.0 ? normalize( facing ) : normalize( vViewPosition );\n  }}")
    material.onBeforeCompile = steady_2
    material.customProgramCacheKey = lambda *_: f"{text(inheritedKey)}|{KEY}"
    return material

def hasSteadyVertexColors(material):
    """Whether a material carries the guard. A plain `material.clone()` loses it."""
    return includes(material.customProgramCacheKey(), KEY)
