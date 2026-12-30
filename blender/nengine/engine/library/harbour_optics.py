# SPDX-License-Identifier: MIT
# Translated from src/library/harbour_optics.js. Do not edit.
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Set, assign, default, div, fields, fixed, get, imul, is_finite,
    is_integer, join, length, nil, power, rem, replace, text, u32, undefined, whole)
from ..core import three as T
from ..kinematics.water_waves import waveOmega

installed = Map()
capturing = Set()
span = 64  # Vertical metres on either side of the mean surface.

def makePass():
    target = T.WebGLRenderTarget(1, 1, Obj(type=T.HalfFloatType, generateMipmaps=True,
        minFilter=T.LinearMipmapLinearFilter, depthTexture=T.DepthTexture(1, 1, T.UnsignedIntType)))
    return Obj(target=target, camera=T.OrthographicCamera(), vp=T.Matrix4(), local=T.Vector3())

# Keep XY orthographic. Replace clip Z with signed height above/below the
# waterline. The near plane then cuts even custom shaders, and a single depth
# lookup gives the height in metres without touching global clipping state.
def aim(pass_=undefined, direction=undefined, sign=undefined, level=undefined, centre=undefined, corners=undefined,
        right=undefined, layers=undefined):
    camera, vp, local = pass_.camera, pass_.vp, pass_.local
    camera.layers.mask = layers
    camera.position.copy(centre).addScaledVector(direction, -span)
    camera.up.crossVectors(right, direction).normalize()
    camera.lookAt(centre)
    camera.updateMatrixWorld()
    w = 0
    h = 0
    for point in corners:
        local.copy(point).applyMatrix4(camera.matrixWorldInverse)
        w = max(w, abs(local.x))
        h = max(h, abs(local.y))
    # Leave room for wave displacement and sloping rays at the frame edges.
    camera.right = w + 0.65
    camera.left = -camera.right
    camera.top = h + 0.85
    camera.bottom = -camera.top
    camera.updateProjectionMatrix()
    m = camera.matrixWorld.elements
    p = camera.projectionMatrix.elements
    scale = 2 * sign / span
    p[2] = m[1] * scale
    p[6] = m[5] * scale
    p[10] = m[9] * scale
    p[14] = (m[13] - level) * scale - 1
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)

# Mirror a finite eye about the mean surface. Replace the near plane with
# the waterline while retaining perspective XY and W. The sampled depth is
# unprojected in the shader because it is no longer linear in world height.
def reflectedEye(pass_, eye, level, direction, right):
    camera = pass_.camera
    camera.layers.mask = eye.layers.mask
    camera.position.setFromMatrixPosition(eye.matrixWorld)
    camera.position.y = 2 * level - camera.position.y
    camera.up.crossVectors(right, direction).normalize()
    camera.lookAt(pass_.local.copy(camera.position).add(direction))
    camera.updateMatrixWorld()
    camera.fov = eye.getEffectiveFOV()
    camera.aspect = eye.aspect
    camera.updateProjectionMatrix()
    p = camera.projectionMatrix.elements
    m = camera.matrixWorld.elements
    # The reflected camera's up vector is reversed. Mirror the permanent
    # lens shift while keeping subpixel sample jitter out of this pass.
    p[9] = -default(eye.userData.verticalShift, 0)
    p[2] = 0.8 * m[1]
    p[6] = 0.8 * m[5]
    p[10] = 0.8 * m[9] + 1
    p[14] = 0.8 * (m[13] - level)
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    pass_.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)

# Resolve short harbour chop at the pixel scale. The lower frequency
# displacement and the vessel motion still come from the sea field.
componentCount = 36

def windSpectrum(info):
    waves = []
    state = 30443
    def random():
        nonlocal state
        return div((state := u32(imul(1664525, state) + 1013904223)), 4294967296)
    for i in range(componentCount):
        cross = i % 4 == 1
        theta = info.toward * math.pi / 180 + (1.86 if cross else 0) + 1.36 * (random() + random() - 1)
        wavelength = 4.3 * power(0.044, (i + random()) / componentCount)
        k = div(2 * math.pi, wavelength)
        amplitude = 0.021 * (0.76 + 0.48 * random()) * (0.82 if cross else 1)
        v = T.Vector4(math.sin(theta) * k, math.cos(theta) * k, amplitude, random() * 6.283185)
        waves.append(Obj(v=v, phase=v.w, omega=waveOmega(k, info.depth)))
    return waves

declarations = f"\n  uniform bool harbourActive;\n  uniform float harbourTime;\n  uniform vec4 harbourWaves[{componentCount}];\n\n  // Smooth noise and its analytical gradient modulate each wave packet.\n  float harbourHash(vec2 p) {{\n    vec3 k = fract(p.xyx * vec3(.1031,.1030,.0973));\n    k += dot(k, k.yzx + 33.33);\n    return fract((k.x + k.y) * k.z);\n  }}\n  vec3 slopeNoise(vec2 uv) {{\n    vec2 i=floor(uv), f=fract(uv);\n    vec2 u=f*f*f*(f*(6.*f-15.)+10.);\n    vec2 du=30.*f*f*(f-1.)*(f-1.);\n    float a=harbourHash(i), b=harbourHash(i+vec2(1.,0.));\n    float c=harbourHash(i+vec2(0.,1.)), d=harbourHash(i+1.);\n    return vec3(mix(mix(a,b,u.x),mix(c,d,u.x),u.y)-.5,\n                du*vec2(mix(b-a,d-c,u.y),mix(c-a,d-b,u.x)));\n  }}\n  uniform sampler2D harbourMirror, harbourMirrorDepth, harbourBed, harbourBedDepth;\n  uniform mat4 harbourMirrorVP, harbourBedVP, harbourMirrorInverse;\n  uniform vec3 harbourHorizon, harbourZenith, harbourExtinction;\n  uniform float harbourLevel, harbourReflection;\n  const float harbourSpan = {fixed(span, 1)};\n\n  vec2 harbourUV(mat4 vp, vec3 p) {{\n    vec4 projected = vp * vec4(p, 1.0);\n    return projected.xy / max(.001, projected.w) * .5 + .5;\n  }}\n\n  // Inverse area of a bundle of light rays through the short waves.\n  float harbourFocus(vec2 q, float depth) {{\n    vec4 phase = q.x * seaKx + q.y * seaKz - seaPhase;\n    vec4 keep = 1.0 - smoothstep(vec4(1.0), vec4(2.8), fwidth(phase));\n    vec4 curvature = -sin(phase) * keep * seaRipple * vec4(0.005, 0.0025, 0.00115, 0.0005);\n    vec4 lens = curvature * (0.27 * min(depth, 1.6));\n    float xx = 1.0 + dot(lens, seaKx * seaKx);\n    float zz = 1.0 + dot(lens, seaKz * seaKz);\n    float xz = dot(lens, seaKx * seaKz);\n    float focus = min(4.0, 1.10 / (0.10 + abs(xx * zz - xz * xz)));\n    return 1.0 + (focus - 1.0) * 0.58 * smoothstep(0.02, 0.25, depth) * exp(-0.6 * depth);\n  }}\n"

# Cross the existing wind ripples at a second heading. Their phases already
# follow absolute simulation time, including setTime() and out-of-order seeks.
ripples = f"\n  if (harbourActive) {{\n    vec2 q = vSea.xy;\n    float t = harbourTime;\n    vec2 curl=vec2(slopeNoise(q*.21+vec2(.04,-.14)*t).x,\n                   slopeNoise(q*.17+vec2(.17,.065)*t).x);\n    vec2 p=q + curl*.67;\n    vec2 slopes=vec2(0.);\n    vec2 dx=dFdx(p),dy=dFdy(p);\n    float fold=0., unresolved=0.;\n    for(int j=0;j<{componentCount};j++){{\n      vec4 c=harbourWaves[j];\n      float stepAngle=max(abs(dot(c.xy,dx)),abs(dot(c.xy,dy)));\n      float keep=1.-smoothstep(1.35,2.65,stepAngle);\n      float phase=dot(p,c.xy)+c.w;\n      slopes+=normalize(c.xy)*c.z*keep*cos(phase);\n      fold+=c.z*keep*sin(phase);\n      unresolved+=.5*c.z*c.z*(1.-keep*keep);\n    }}\n    float gust = 1.62+.68*curl.x+.31*curl.y;\n    vec3 waterUp=normalize(cross(vSeaZ,vSeaX));\n    vec3 slope=(slopes.x*vSeaX+slopes.y*vSeaZ)/max(.52,1.-1.22*fold);\n    normal=normalize(mix(waterUp,normal,.036)-gust*seaRipple*(1.-froth)*slope);\n    roughnessFactor = min(.9,roughnessFactor+.57*sqrt(unresolved));\n  }}\n"

optics = "\n  if (harbourActive) {\n    vec3 p = cameraPosition - (vec4(vViewPosition, 0.0) * viewMatrix).xyz;\n    vec3 V = (vec4(geometryViewDir, 0.0) * viewMatrix).xyz;\n    vec3 N = normalize((vec4(normal, 0.0) * viewMatrix).xyz);\n    N = normalize(N + V * max(0.0, 0.08 - dot(N, V)));\n    float levelOffset = p.y - harbourLevel;\n\n    // Trace from the displaced surface. Refine once at the sampled shelf\n    // height so nearby stones move less than the deeper channel.\n    vec3 ray = refract(-V, N, 1.0 / ior);\n    vec2 uv = harbourUV(harbourBedVP, p);\n    float depth = texture2D(harbourBedDepth, uv).r * harbourSpan + levelOffset;\n    uv = harbourUV(harbourBedVP, p + ray * (clamp(depth, 0.0, 4.0) / max(0.2, -ray.y)));\n    depth = clamp(texture2D(harbourBedDepth, uv).r * harbourSpan + levelOffset, 0.0, 8.0);\n    float path = depth / max(0.2, -ray.y);\n    vec4 bed = texture2D(harbourBed, uv, -0.45);\n    #ifdef HARBOUR_OPEN\n      vec2 bedEdge=min(uv,1.-uv);\n      depth=mix(8.,depth,smoothstep(0.,.03,min(bedEdge.x,bedEdge.y)));\n      path=depth/max(.2,-ray.y);\n    #endif\n    #if NUM_DIR_LIGHTS > 0\n      vec3 sun = (vec4(directionalLights[0].direction, 0.0) * viewMatrix).xyz;\n      vec3 sunRay = refract(-sun, vec3(0.0, 1.0, 0.0), 1.0 / ior);\n      vec3 drift = mat3(viewMatrix) * (ray * path - sunRay * (depth / max(0.2, -sunRay.y)));\n      vec2 q = vSea.xy + vec2(dot(drift, vSeaX), dot(drift, vSeaZ));\n      bed.rgb *= harbourFocus(q, depth);\n    #endif\n    vec3 transmissionRGB = exp(-harbourExtinction * (path + 1.12 * depth));\n    float band = slopeNoise(vSea.xy*.037 + vec2(.012,.019)*harbourTime).x;\n    float eddy = slopeNoise(vSea.xy*.126 + vec2(.05,-.024)*harbourTime).x;\n    float lightLevel = clamp(dot(totalDiffuse / max(diffuseColor.rgb,vec3(.001)),vec3(.25,.5,.25)),.26,1.6);\n    vec3 body = vec3(.003,.035,.046)*(.84 + .29*band + .21*eddy)*lightLevel;\n    vec3 through = body + transmissionRGB * (bed.rgb - bed.a * body);\n\n    // The long slopes carry the reflected silhouettes. The full normal\n    // controls Fresnel and the physical material's direct specular highlights.\n    vec3 R = reflect(-V, normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.73)));\n    R.y = max(0.015, abs(R.y));\n    vec2 mirrorUV = harbourUV(harbourMirrorVP, p);\n    float sampleZ = texture2D(harbourMirrorDepth, mirrorUV).r;\n    float rise = sampleZ*harbourSpan-levelOffset;\n    if (!isOrthographic && sampleZ<1.) {\n      vec4 hit=harbourMirrorInverse*vec4(mirrorUV*2.-1.,sampleZ*2.-1.,1.);\n      rise=hit.y/max(.00001,hit.w)-p.y;\n    }\n    float run = clamp(rise / max(0.08, V.y), 0.0, 6.5);\n    mirrorUV = harbourUV(harbourMirrorVP, p + R * run);\n    #ifdef HARBOUR_OPEN\n      // Past the sheltered berth a pixel covers many facets. Broaden their\n      // reflection lobes and break the hull images into short horizontal bands.\n      float reach=smoothstep(125.,530.,length(vViewPosition));\n      vec2 field=p.xz+vec2(.41,-.68)*harbourTime;\n      float rippleRow=slopeNoise(field*vec2(.124,.077)).x\n        +.58*slopeNoise(field*vec2(.051,.041)+harbourTime*.04).x;\n      float ribbon=harbourHash(floor(field*vec2(.49,.12)))-.5;\n      mirrorUV+=reach*vec2(.009*rippleRow,.028*rippleRow+.019*ribbon);\n      vec4 seen=texture2D(harbourMirror,mirrorUV,-.22);\n      seen*=1.-.58*reach;\n    #else\n      vec4 seen = texture2D(harbourMirror, mirrorUV, -0.65);\n    #endif\n    vec2 edge = min(mirrorUV,1.-mirrorUV);\n    seen *= smoothstep(0.,.016,min(edge.x,edge.y));\n    vec3 sky = mix(harbourHorizon, harbourZenith, 1.0 - exp(-2.6 * R.y));\n    vec3 mirror = seen.rgb + (1.0 - seen.a) * sky;\n    float f = 0.0204 + 0.9796 * pow(1.0 - saturate(dot(N, V)), 5.0);\n    f += harbourReflection * (1.0 - f) * smoothstep(0.01, 0.25, depth);\n    vec3 shine = reflectedLight.directSpecular;\n    // Let only the facet normals aligned with the bright strip of sky\n    // catch the low sunlight. Larger waves break the strip into pools.\n    vec2 across=normalize(vec2(-V.z,V.x));\n    float u=dot(across,p.xz)+.08*harbourTime;\n    float pool=exp(-pow(abs((u+29.)*.073),2.));\n    float peak=pow(max(0.,dot(N,normalize(vec3(.063,1.,.08)))),135.);\n    float fleck=pow(max(0.,dot(N,normalize(vec3(.097,1.,.145)))),680.);\n    shine=shine*.31 + vec3(1.,.855,.641) * (.081+.919*pool)*(.042*peak+.91*fleck)*seaRipple*(1.-seen.a);\n    vec3 water = mix(through, mirror, min(f, 0.94)) + shine/(1.+shine*.81);\n    #ifdef HARBOUR_OPEN\n      float breeze=slopeNoise(field*vec2(.010,.006)).x;\n      water*=1.+reach*(.136*breeze+.094*rippleRow+.044*ribbon);\n    #endif\n    #ifdef HARBOUR_OPEN\n      // The wide grid interpolates peaks over metres. Keep foam along\n      // the breaking edge and break up its surface at the capillary scale.\n      float crestGrain=slopeNoise(field*vec2(5.6,9.4)+vec2(rippleRow,-rippleRow)*2.5).x;\n      float broken=smoothstep(.175,.57,crestGrain+.21*rippleRow);\n      froth*=broken*smoothstep(.04,.43,froth);\n    #endif\n    outgoingLight = mix(water, seaFoam, froth);\n  }\n"

def installHarbourOptics(sea, opts=undefined):
    """Add planar optics to a horizontal createSeaSurface. The sea's usual update
    refreshes both captures. Call invalidate() for other changes on a paused sea,
    and dispose() to restore the original material hooks and release the targets.
    """
    resolution, horizon, zenith, extinction, reflection = fields(opts, resolution=1024, horizon="#C1DCE7",
        zenith="#5895BD", extinction=[0.98, 0.49, 0.38], reflection=0.105)
    mesh = get(get(sea, "children"), 0)
    info = get(get(sea, "userData"), "info")
    if get(info, "kind") != "sea_surface" or not get(get(mesh, "material"), "isMeshPhysicalMaterial"):
        raise JsTypeError("installHarbourOptics: expected a sea surface")
    if installed.has(mesh):
        return installed.get(mesh)
    if not is_integer(resolution) or resolution < 1 or not is_finite(reflection) or reflection < 0 or reflection > 1 or (undefined
            if nil(extinction) else len(extinction)) != 3 or not all(is_finite(v) and v >= 0 for v in extinction):
        raise RangeError("installHarbourOptics: invalid optical settings")
    material = mesh.material
    before = mesh.onBeforeRender
    compile = material.onBeforeCompile
    cacheKey = material.customProgramCacheKey
    originalKey = cacheKey.call(material)
    openSea = info.width > 1500
    mirror = makePass()
    bed = makePass()
    parallel = mirror.camera
    lens = T.PerspectiveCamera()
    waves = windSpectrum(info)
    uniforms = Obj(harbourWaves=Obj(value=[w.v for w in waves]), harbourTime=Obj(value=0),
        harbourActive=Obj(value=False), harbourLevel=Obj(value=0), harbourMirror=Obj(value=mirror.target.texture),
        harbourMirrorDepth=Obj(value=mirror.target.depthTexture), harbourBed=Obj(value=bed.target.texture),
        harbourBedDepth=Obj(value=bed.target.depthTexture), harbourMirrorInverse=Obj(value=T.Matrix4()),
        harbourMirrorVP=Obj(value=mirror.vp), harbourBedVP=Obj(value=bed.vp), harbourZenith=Obj(value=T.Color(zenith)),
        harbourHorizon=Obj(value=T.Color(horizon)), harbourExtinction=Obj(value=T.Vector3(*extinction)),
        harbourReflection=Obj(value=reflection))
    def onBeforeCompile(shader=undefined, renderer=undefined, *_):
        compile(shader, renderer)
        assign(shader.uniforms, uniforms)
        if openSea:
            shader.defines.HARBOUR_OPEN = 1
        shader.fragmentShader = replace(replace(replace(shader.fragmentShader, "void main() {",
            declarations + "\nvoid main() {"), "#include <lights_physical_fragment>",
            ripples + "\n#include <lights_physical_fragment>"), "#include <opaque_fragment>",
            optics + "\n#include <opaque_fragment>")
    material.onBeforeCompile = onBeforeCompile
    material.customProgramCacheKey = lambda *_: text(originalKey) + ("|openHarbourOptics" if openSea
        else "|harbourOptics")
    material.needsUpdate = True

    view = T.Vector3()
    right = T.Vector3()
    dir = T.Vector3()
    centre = T.Vector3()
    corners = [T.Vector3() for _ in range(4)]
    bounds = T.Box3()
    transform = T.Matrix4()
    size = T.Vector2()
    clear = T.Color()
    lastCamera = T.Matrix4()
    lastMesh = T.Matrix4()
    lastRenderer = undefined
    lastScene = undefined
    version = -1
    frame = undefined

    def frameWater(camera):
        level = mesh.matrixWorld.elements[13]
        uniforms.harbourLevel.value = level
        # Crop to the patch in the unjittered stage view. No sample or moving
        # crest may shift the auxiliary cameras between subpixel passes.
        transform.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld)
        bounds.min.set(-info.width / 2, 0, -length(info) / 2)
        bounds.max.set(info.width / 2, 0, whole(length(info) / 2))
        bounds.applyMatrix4(transform)
        if get(camera, "isPerspectiveCamera"):
            if camera.matrixWorld.elements[13] <= level + 0.01:
                return False
            for i in range(4):
                corners[i].set((0.5 if u32(i) & 1 else -0.5) * info.width, 0, (0.5 if u32(i) & 2 else -0.5)
                    * length(info)).applyMatrix4(mesh.matrixWorld)
            centre.setFromMatrixPosition(mesh.matrixWorld)
            if openSea:
                # Reserve the refraction map for the foreground. A kilometres-wide
                # bed texture would smear shallow details over several metres.
                centre.setFromMatrixPosition(camera.matrixWorld).addScaledVector(view, -110)
                centre.y = level
                for i in range(4):
                    corners[i].set(centre.x + (155 if u32(i) & 1 else -155), level,
                        centre.z + (155 if u32(i) & 2 else -155))
        else:
            cx = (camera.left + camera.right) / 2
            cy = (camera.top + camera.bottom) / 2
            dx = div(camera.right - camera.left, 2 * camera.zoom)
            dy = div(camera.top - camera.bottom, 2 * camera.zoom)
            x0 = max(cx - dx, bounds.min.x)
            x1 = min(cx + dx, bounds.max.x)
            y0 = max(cy - dy, bounds.min.y)
            y1 = min(cy + dy, bounds.max.y)
            if x1 <= x0 or y1 <= y0:
                return False
            centre.set(0, 0, 0)
            for i in range(4):
                p = corners[i].set(x1 if u32(i) & 1 else x0, y1 if u32(i) & 2 else y0,
                    0).applyMatrix4(camera.matrixWorld)
                p.addScaledVector(view, div(level - p.y, view.y))
                centre.addScaledVector(p, 0.25)
        right.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
        dir.set(-view.x, view.y, -view.z)
        mirror.camera = lens if get(camera, "isPerspectiveCamera") else parallel
        if get(camera, "isPerspectiveCamera"):
            reflectedEye(mirror, camera, level, dir, right)
            uniforms.harbourMirrorInverse.value.copy(mirror.vp).invert()
        else:
            aim(mirror, dir, 1, level, centre, corners, right, camera.layers.mask)
        eta = div(1, material.ior)
        dir.set(-view.x * eta, -math.sqrt(1 - eta * eta * (1 - view.y * view.y)), -view.z * eta)
        aim(bed, dir, -1, level, centre, corners, right, camera.layers.mask)
        return True

    def capture(renderer, scene, target, viewport):
        face = renderer.getActiveCubeFace()
        mip = renderer.getActiveMipmapLevel()
        autoClear, autoClearColor, autoClearDepth, shadowMap = renderer.autoClear, renderer.autoClearColor, renderer.autoClearDepth, renderer.shadowMap
        autoUpdate, needsUpdate = shadowMap.autoUpdate, shadowMap.needsUpdate
        autoReset = renderer.info.autoReset
        background = scene.background
        visible = mesh.visible
        alpha = renderer.getClearAlpha()
        renderer.getClearColor(clear)
        capturing.add(renderer)
        try:
            mesh.visible = False
            renderer.info.autoReset = False
            shadowMap.autoUpdate = shadowMap.needsUpdate = False
            scene.background = None
            renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = True
            renderer.setClearColor(0, 0)
            for pass_ in [bed, mirror]:
                pass_.target.setSize(min(resolution, size.x), min(resolution, size.y))
                renderer.setRenderTarget(pass_.target)
                renderer.render(scene, pass_.camera)
        finally:
            capturing.delete(renderer)
            mesh.visible = visible
            renderer.info.autoReset = autoReset
            scene.background = background
            shadowMap.autoUpdate = autoUpdate
            shadowMap.needsUpdate = needsUpdate
            renderer.autoClear = autoClear
            renderer.autoClearColor = autoClearColor
            renderer.autoClearDepth = autoClearDepth
            renderer.setRenderTarget(target, face, mip)
            if viewport:
                renderer.state.viewport(viewport)
            renderer.setClearColor(clear, alpha)

    def onBeforeRender(renderer=undefined, scene=undefined, camera=undefined, geometry=undefined,
            drawMaterial=undefined, group=undefined, *_):
        nonlocal version, lastRenderer, lastScene, frame
        before(renderer, scene, camera, geometry, drawMaterial, group)
        uniforms.harbourActive.value = False
        if not get(renderer, "isWebGLRenderer") or not (get(camera, "isOrthographicCamera") or get(camera,
                "isPerspectiveCamera")) or camera.reversedDepth or get(renderer.capabilities,
                "reversedDepthBuffer") or get(renderer.xr,
                "isPresenting") or capturing.has(renderer) or scene.overrideMaterial or drawMaterial != material or not material.colorWrite or length(renderer.clippingPlanes):
            return
        target = renderer.getRenderTarget()
        if get(target, "depthBuffer") is False or get(target, "isWebGLCubeRenderTarget"):
            return
        view.setFromMatrixColumn(camera.matrixWorld, 2).normalize()
        if view.y < 0.02:
            return
        renderer.getDrawingBufferSize(size)
        key = join([camera.left, camera.right, camera.top, camera.bottom, camera.zoom, camera.fov, camera.aspect,
            camera.userData.verticalShift, camera.layers.mask, size.x, size.y])
        if lastRenderer != renderer or lastScene != scene or version != geometry.attributes.position.version or frame != key or not lastCamera.equals(camera.matrixWorld) or not lastMesh.equals(mesh.matrixWorld):
            version = -1
            if not frameWater(camera):
                return
            capture(renderer, scene, target, camera.viewport)
            lastRenderer = renderer
            lastScene = scene
            lastCamera.copy(camera.matrixWorld)
            lastMesh.copy(mesh.matrixWorld)
            frame = key
            version = geometry.attributes.position.version
        t = mesh.userData.seaTime
        uniforms.harbourTime.value = t
        for wave in waves:
            wave.v.w = rem(wave.phase - wave.omega * t, 2 * math.pi)
        uniforms.harbourActive.value = True
    mesh.onBeforeRender = onBeforeRender

    def dispose(*_):
        nonlocal lastRenderer, lastScene
        if not installed.delete(mesh):
            return
        mesh.onBeforeRender = before
        material.onBeforeCompile = compile
        material.customProgramCacheKey = cacheKey
        material.needsUpdate = True
        material.removeEventListener("dispose", dispose)
        lastRenderer = lastScene = None
        mirror.target.dispose()
        bed.target.dispose()

    material.addEventListener("dispose", dispose)
    def invalidate(*_):
        nonlocal version
        version = -1
    controller = Obj(dispose=dispose, invalidate=invalidate)
    installed.set(mesh, controller)
    return controller

