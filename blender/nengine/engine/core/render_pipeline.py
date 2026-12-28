# SPDX-License-Identifier: MIT
# Translated from src/core/render_pipeline.js. Do not edit.
"""NEngine Apple Silicon TBDR / Metal WebGL2 Render Pipeline & Backend Adapters

Pipeline stages:
  1. shadow  -> dirty-hashed cached 2048^2 shadow pass (skipped when unchanged)
  2. mirror  -> one on-demand picture per flat mirror, framed to its pane (see mirror.js)
  3. scene   -> 4x MSAA HalfFloat target with DepthTexture and on-chip MSAA discard
                (`storeMultisampledDepthBuffer: false, storeMultisampledColorBuffer: false`
                saves 530.8 MB/frame of unified DRAM writes at 4K s=4 on Apple TBDR)
  4. finish  -> height-normalized (`height / 1080`) bilinear 2-ring contour ink + contact AO, runtime `uDepthSpan`
  5. fx      -> additive depth-tested volumetric cones & rising steam ribbons
  6. display -> hue-preserving C1 highlight shoulder (asymptote 0.90 linear <= 243 sRGB,
                zero clipped pixels, zero dark-field grain), dip-to-ground, GPU-resident
                dirty-cached `uOverlayTex`; pure-card frames bypass all 3D passes (>200 fps)

Also exports the pluggable `BackendAdapter` interface (`MetalWebGL2Backend` and
`ExternalStreamBackend` with the brand-free `NENG0001` binary stream protocol
for native Rust/`wgpu`-Metal engines).
"""
import math
from ..js import (Float64Array, Obj, RangeError, Uint32Array, at, char_code, default, div, get, i32, imul, irange,
    iround, is_finite, is_number, is_object, length, nil, power, rem, replace, text as js_text, to_string, truthy,
    typeof, u32 as js_u32, undefined)
from . import three as T

from .atmosphere import ATMOSPHERE_UNIFORMS_GLSL

SHOULDER_KNEE = 0.62
SHOULDER_RANGE = 0.28
SHOULDER_ASYMPTOTE = SHOULDER_KNEE + SHOULDER_RANGE
INK_CONTOUR = 0.24
CONTACT_AO = 0.068

CC_MATTE_TOP = 0.775
CC_MATTE_FULL = 0.836

def highlightShoulder(m, knee=undefined, asymptote=undefined):
    """CPU mirror of the display highlight shoulder: scalar multiplier applied to a
    linear RGB color whose largest channel is `m`.
    """
    if knee is undefined:
        knee = SHOULDER_KNEE
    if asymptote is undefined:
        asymptote = SHOULDER_ASYMPTOTE
    if m <= knee:
        return 1
    range_ = max(1e-5, asymptote - knee)
    return div(knee + range_ * (1 - math.exp(-(m - knee) / range_)), m)

def maxDisplaySrgb8(asymptote=undefined):
    """Maximum 8-bit sRGB value the display shader can emit for any scene radiance."""
    if asymptote is undefined:
        asymptote = SHOULDER_ASYMPTOTE
    return iround((1.055 * power(asymptote, 1 / 2.4) - 0.055) * 255)

def jitterLattice(samples):
    """Rank-1 pixel-centered sub-pixel jitter lattice for spatial accumulation."""
    if not samples in (1, 4, 8, 16,):
        raise RangeError("jitterLattice: use 1, 4, 8, or 16 spatial samples")
    step = 7 if samples == 16 else 3
    return [[div(i + 0.5, samples) - 0.5, div(rem(i * step, samples) + 0.5, samples) - 0.5] for i in irange(samples)]

_shadowTmpMat = T.Matrix4()

def createWordDigest():
    """Streaming 64-bit word digest over two independent 32-bit lanes.

    Processes IEEE-754 float64 values as two 32-bit words (folding `-0` onto `+0`)
    with the same methods as `createDigest()`. Used by `computeShadowStateHash()`
    to answer whether the shadow state matches the previous frame inside one run;
    its values are never persisted.
    """
    a = i32(0x9e3779b9)
    b = i32(0x85ebca6b)
    f64 = Float64Array(1)
    u32 = Uint32Array(f64.buffer)

    def step(w, *_):
        nonlocal a, b
        # Two independent bijective 32-bit multiply-xorshift lanes (FNV-1a prime
        # 0x01000193 and MurmurHash2 constant 0x5bd1e995, Appleby 2008).
        a = imul(a ^ js_u32(w), 0x01000193)
        a = i32(a ^ (a & 0xFFFFFFFF) >> 15)
        b = imul(b ^ js_u32(w), 0x5bd1e995)
        b = i32(b ^ (b & 0xFFFFFFFF) >> 13)

    def reset(*_):
        nonlocal a, b
        a = i32(0x9e3779b9)
        b = i32(0x85ebca6b)
    def mix(value, *_):
        f64[0] = 0 if value == 0 else value
        step(u32[0])
        step(u32[1])
    def mixArray(arr, stride=undefined, *_):
        if stride is undefined:
            stride = 1
        i = 0
        while i < length(arr):
            f64[0] = 0 if at(arr, i) == 0 else arr[i]
            step(u32[0])
            step(u32[1])
            i += stride
    def mixBytes(text, *_):
        s = js_text(text)
        step(i32(len(s)))
        for i in range(len(s)):
            step(js_u32(char_code(s, i)) & 0xff)
    return Obj(reset=reset, mix=mix, mixArray=mixArray, mixBytes=mixBytes, parts=lambda *_: [a & 0xFFFFFFFF,
        b & 0xFFFFFFFF], hex=lambda *_: to_string(a & 0xFFFFFFFF, 16).rjust(8, "0") + to_string(b & 0xFFFFFFFF,
        16).rjust(8, "0"))

def computeShadowStateHash(scene, rig, activeWorldName=undefined, digest=undefined):
    """Computes a fast deterministic 64-bit dirty hash (32-bit word digest by default)
    over the shadow-casting lighting rig state and every visible shadow-casting
    object's full transform (matrixWorld + X/Y/Z position, quaternion, scale),
    dynamic vertex positions (all X/Y/Z channels + attribute version), morph/skinning
    weights, and `InstancedMesh` / `BatchedMesh` per-instance matrices.
    Identical hashes guarantee the shadow maps are bit-identical and can be reused.
    """
    if activeWorldName is undefined:
        activeWorldName = ""
    if digest is undefined:
        digest = createWordDigest()
    digest.reset()
    if activeWorldName:
        digest.mixBytes(activeWorldName)
    if rig and callable(get(rig, "mixShadowInto")):
        rig.mixShadowInto(digest)
    def visit(o, *_):
        if not get(o, "visible"):
            return
        if get(o, "isMesh") and get(o, "castShadow"):
            digest.mix(get(o, "id"))
            digest.mixArray(get(o, "matrixWorld").elements)
            digest.mix(get(o, "position").x)
            digest.mix(get(o, "position").y)
            digest.mix(get(o, "position").z)
            digest.mix(get(o, "quaternion").x)
            digest.mix(get(o, "quaternion").y)
            digest.mix(get(o, "quaternion").z)
            digest.mix(get(o, "quaternion").w)
            digest.mix(get(o, "scale").x)
            digest.mix(get(o, "scale").y)
            digest.mix(get(o, "scale").z)

            posAttr = get(get(get(o, "geometry"), "attributes"), "position")
            if posAttr:
                ver = default(posAttr.version, 0)
                isDyn = bool(get(o, "userData").nxDynamicGeometry or get(o, "userData").nxDynamicVertices)
                if isDyn:
                    # Hash dynamic vertex coordinates directly (exact full scan for <= 512 vertices,
                    # dense X/Y/Z triple stride + version for larger dynamic meshes) so unchanged
                    # poses produce bit-identical shadow hashes without spurious version dirties.
                    arr = posAttr.array
                    len_ = len(arr)
                    digest.mix(posAttr.count)
                    if posAttr.count <= 512:
                        for i in range(len_):
                            digest.mix(arr[i])
                    else:
                        digest.mix(ver)
                        vertexStep = max(1, math.floor(posAttr.count / 96))
                        stride = vertexStep * 3
                        lastSampled = -1
                        i = 0
                        while i + 2 < len_:
                            digest.mix(arr[i])
                            digest.mix(arr[i + 1])
                            digest.mix(arr[i + 2])
                            lastSampled = i
                            i += stride
                        if len_ >= 3 and lastSampled != len_ - 3:
                            digest.mix(at(arr, len_ - 3))
                            digest.mix(at(arr, len_ - 2))
                            digest.mix(at(arr, len_ - 1))
                elif ver > 0:
                    digest.mix(ver)
                    arr = posAttr.array
                    len_ = len(arr)
                    digest.mix(posAttr.count)
                    vertexStep = max(1, math.floor(posAttr.count / 96))
                    stride = vertexStep * 3
                    lastSampled = -1
                    i = 0
                    while i + 2 < len_:
                        digest.mix(arr[i])
                        digest.mix(arr[i + 1])
                        digest.mix(arr[i + 2])
                        lastSampled = i
                        i += stride
                    if len_ >= 3 and lastSampled != len_ - 3:
                        digest.mix(at(arr, len_ - 3))
                        digest.mix(at(arr, len_ - 2))
                        digest.mix(at(arr, len_ - 1))

            if isinstance(get(o, "morphTargetInfluences"), list) and length(get(o, "morphTargetInfluences")):
                digest.mixArray(get(o, "morphTargetInfluences"))
            if get(o, "isSkinnedMesh") and get(get(o, "skeleton"), "boneMatrices"):
                digest.mixArray(get(o, "skeleton").boneMatrices)

            if get(o, "isInstancedMesh") and get(o, "instanceMatrix"):
                count = default(get(o, "count"), 0)
                digest.mix(count)
                if get(o, "instanceMatrix").version is not undefined:
                    digest.mix(get(o, "instanceMatrix").version)
                arr = get(o, "instanceMatrix").array
                limit = min(len(arr), count * 16)
                for i in irange(limit):
                    digest.mix(arr[i])

            if get(o, "isBatchedMesh"):
                digest.mix(default(get(o, "instanceCount"), 0))
                if get(get(o, "_matricesTexture"), "version") is not undefined:
                    digest.mix(get(o, "_matricesTexture").version)
                instInfo = get(o, "_instanceInfo") if isinstance(get(o, "_instanceInfo"), list) else None
                if truthy(instInfo):
                    digest.mix(len(instInfo))
                    for i in range(len(instInfo)):
                        info = at(instInfo, i)
                        digest.mix(1 if get(info, "active") else 0)
                        if not get(info, "active"):
                            continue
                        digest.mix(1 if info.visible else 0)
                        digest.mix(default(info.geometryIndex, -1))
                        if info.visible and callable(get(o, "getMatrixAt")):
                            o.getMatrixAt(i, _shadowTmpMat)
                            digest.mixArray(_shadowTmpMat.elements)
                elif callable(get(o, "getMatrixAt")):
                    count = default(get(o, "maxInstanceCount") if nil(get(o, "instanceCount")) else get(o,
                        "instanceCount"), 0)
                    for i in irange(count):
                        vis = True
                        if callable(get(o, "getVisibleAt")):
                            try:
                                vis = bool(o.getVisibleAt(i))
                            except Exception:
                                digest.mix(-1)
                                continue
                        digest.mix(1 if vis else 0)
                        if vis:
                            try:
                                o.getMatrixAt(i, _shadowTmpMat)
                                digest.mixArray(_shadowTmpMat.elements)
                            except Exception:
                                digest.mix(-1)
        for child in get(o, "children"):
            visit(child)
    if scene:
        visit(scene)
    return digest.hex()

FINISH_FRAGMENT = "\nvarying vec2 v;\nuniform sampler2D photo, depthMap;\nuniform vec2 pixel;\nuniform vec3 ink;\nuniform float scale, uDepthSpan, uInvSamples, uInk, uAo;\n\n// Continuous C0 manual bilinear depth sampling over NearestFilter DepthTextures.\nfloat depBilinear(vec2 uv) {\n  vec2 minUv = pixel * 0.5;\n  vec2 maxUv = vec2(1.0) - minUv;\n  vec2 texel = uv / pixel - 0.5;\n  vec2 base = floor(texel);\n  vec2 f = fract(texel);\n  vec2 uv00 = clamp((base + vec2(0.5, 0.5)) * pixel, minUv, maxUv);\n  vec2 uv10 = clamp((base + vec2(1.5, 0.5)) * pixel, minUv, maxUv);\n  vec2 uv01 = clamp((base + vec2(0.5, 1.5)) * pixel, minUv, maxUv);\n  vec2 uv11 = clamp((base + vec2(1.5, 1.5)) * pixel, minUv, maxUv);\n  float d00 = texture2D(depthMap, uv00).x;\n  float d10 = texture2D(depthMap, uv10).x;\n  float d01 = texture2D(depthMap, uv01).x;\n  float d11 = texture2D(depthMap, uv11).x;\n  return mix(mix(d00, d10, f.x), mix(d01, d11, f.x), f.y) * uDepthSpan;\n}\n\nfloat dep(vec2 offset) {\n  return depBilinear(v + offset * pixel);\n}\n\nvoid main() {\n  vec3 c = texture2D(photo, v).rgb;\n  float z = dep(vec2(0.0));\n  float ao = 0.0;\n  float outl = 0.0;\n  if (z < uDepthSpan - 0.9) {\n    // Radially-weighted 2-ring anti-aliased depth-contour filter\n    // (replaces legacy single-ring scale * 1.12 nearest-tap threshold).\n    float r1 = max(0.55, 0.72 * scale);\n    float r2 = max(1.05, 1.38 * scale);\n    float rAo = scale * 6.0;\n    vec2 k = vec2(0.92388, 0.38268);\n    for (int i = 0; i < 8; i++) {\n      float d1 = dep(k * r1) - z;\n      float d2 = dep(k * r2) - z;\n      outl += 0.62 * smoothstep(0.08, 0.42, d1) + 0.38 * smoothstep(0.08, 0.42, d2);\n      float dd = z - dep(k * rAo);\n      ao += smoothstep(0.006, 0.05, dd) * (1.0 - smoothstep(0.23, 0.6, dd));\n      k = mat2(0.707107, -0.707107, 0.707107, 0.707107) * k;\n    }\n    c *= max(0.0, 1.0 - ao * uAo);\n    vec3 rimInk = mix(c * 1.42 + ink * 0.14, ink, 0.38);\n    float edge = smoothstep(0.95, 4.2, outl);\n    c = mix(c, rimInk, clamp(uInk * edge, 0.0, 1.0));\n  }\n  gl_FragColor = vec4(c, 1.0) * uInvSamples;\n}"

# Finish shader with fog and aerial perspective. Rigs without an atmosphere keep compiling
# `FINISH_FRAGMENT` itself, so default frames run byte-identical shader source.
FINISH_ATMOSPHERE_FRAGMENT = replace(replace(FINISH_FRAGMENT, "void main() {",
    f"uniform float uNear;{ATMOSPHERE_UNIFORMS_GLSL}\nvoid main() {{"), "  gl_FragColor = vec4(c, 1.0) * uInvSamples;",
    "  c = applyAtmosphere(c, uNear + z, 2.0 * v.y - 1.0, step(uDepthSpan - 0.05, z));\n"
    + "  gl_FragColor = vec4(c, 1.0) * uInvSamples;")

DEFAULT_SURROUND_RADIUS = 0.35
DEFAULT_SURROUND_STRENGTH = 1.0

def normalizeShutterOption(shutter):
    """Validates and normalizes the `shutter` motion-blur option (fraction of a frame
    the shutter stays open, `0` to `1`). Returns `0` when omitted or null.
    """
    if nil(shutter) or shutter is False:
        return 0
    if not is_number(shutter) or not is_finite(shutter) or shutter < 0 or shutter > 1:
        raise RangeError(f"shutter must be a finite number in [0, 1] (got {js_text(shutter)})")
    return shutter

def shutterMoment(pass_, samples, shutter):
    """Stratified temporal offset (in frames) for pass `pass` of `samples` within a
    centered shutter window of length `shutter` (P. Haeberli & K. Akeley, 1990,
    "The Accumulation Buffer", SIGGRAPH 1990).
    """
    return shutter * (div(pass_ + 0.5, samples) - 0.5)

def normalizeSurroundOption(surround):
    """Validates and normalizes the `surround` shading option.
    Returns `null` when disabled (`null`, `undefined`, `false`), or `{ radius, strength }`.
    """
    if nil(surround) or surround is False:
        return None
    if surround is True:
        return Obj(radius=DEFAULT_SURROUND_RADIUS, strength=DEFAULT_SURROUND_STRENGTH)
    if is_number(surround):
        if not is_finite(surround) or surround <= 0:
            raise RangeError(f"surround radius must be a positive finite number (got {js_text(surround)})")
        return Obj(radius=surround, strength=DEFAULT_SURROUND_STRENGTH)
    if is_object(surround) and not isinstance(surround, list):
        radius = DEFAULT_SURROUND_RADIUS if get(surround, "radius") is undefined else get(surround, "radius")
        strength = DEFAULT_SURROUND_STRENGTH if get(surround, "strength") is undefined else get(surround, "strength")
        if not is_number(radius) or not is_finite(radius) or radius <= 0:
            raise RangeError(f"surround.radius must be a positive finite number (got {js_text(radius)})")
        if not is_number(strength) or not is_finite(strength) or strength < 0:
            raise RangeError(f"surround.strength must be a non-negative finite number (got {js_text(strength)})")
        return Obj(radius=radius, strength=strength)
    raise RangeError("surround must be null, boolean, positive radius, or { radius, strength }")

def normalizeCleanContourOption(cleanContour):
    """Validates the `cleanContour` option (boolean; defaults to `false`)."""
    if nil(cleanContour):
        return False
    if not isinstance(cleanContour, bool):
        raise RangeError(f"cleanContour must be a boolean (got {typeof(cleanContour)})")
    return cleanContour

