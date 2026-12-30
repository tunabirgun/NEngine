import * as T from '../core/three.js';
import { waveOmega } from '../kinematics/water_waves.js';

const installed = new WeakMap();
const capturing = new WeakSet();
const span = 64; // Vertical metres on either side of the mean surface.

function makePass() {
  const target = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter,
    depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType),
  });
  return { target, camera: new T.OrthographicCamera(), vp: new T.Matrix4(), local: new T.Vector3() };
}

// Keep XY orthographic. Replace clip Z with signed height above/below the
// waterline. The near plane then cuts even custom shaders, and a single depth
// lookup gives the height in metres without touching global clipping state.
function aim(pass, direction, sign, level, centre, corners, right, layers) {
  const { camera, vp, local } = pass;
  camera.layers.mask = layers;
  camera.position.copy(centre).addScaledVector(direction, -span);
  camera.up.crossVectors(right, direction).normalize();
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  let w = 0, h = 0;
  for (const point of corners) {
    local.copy(point).applyMatrix4(camera.matrixWorldInverse);
    w = Math.max(w, Math.abs(local.x));
    h = Math.max(h, Math.abs(local.y));
  }
  // Leave room for wave displacement and sloping rays at the frame edges.
  camera.right = w + 0.65;
  camera.left = -camera.right;
  camera.top = h + 0.85;
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
  const m = camera.matrixWorld.elements, p = camera.projectionMatrix.elements;
  const scale = 2 * sign / span;
  p[2] = m[1] * scale;
  p[6] = m[5] * scale;
  p[10] = m[9] * scale;
  p[14] = (m[13] - level) * scale - 1;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

// Mirror a finite eye about the mean surface. Replace the near plane with
// the waterline while retaining perspective XY and W. The sampled depth is
// unprojected in the shader because it is no longer linear in world height.
function reflectedEye(pass, eye, level, direction, right) {
  const camera=pass.camera;
  camera.layers.mask=eye.layers.mask;
  camera.position.setFromMatrixPosition(eye.matrixWorld);
  camera.position.y=2*level-camera.position.y;
  camera.up.crossVectors(right,direction).normalize();
  camera.lookAt(pass.local.copy(camera.position).add(direction));
  camera.updateMatrixWorld();
  camera.fov=eye.getEffectiveFOV();
  camera.aspect=eye.aspect;
  camera.updateProjectionMatrix();
  const p=camera.projectionMatrix.elements, m=camera.matrixWorld.elements;
  // The reflected camera's up vector is reversed. Mirror the permanent
  // lens shift while keeping subpixel sample jitter out of this pass.
  p[9]=-(eye.userData.verticalShift??0);
  p[2]=.8*m[1]; p[6]=.8*m[5]; p[10]=.8*m[9]+1; p[14]=.8*(m[13]-level);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  pass.vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
}

// Resolve short harbour chop at the pixel scale. The lower frequency
// displacement and the vessel motion still come from the sea field.
const componentCount=36;
function windSpectrum(info) {
  const waves=[];
  let state=30443;
  const random=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296);
  for (let i=0;i<componentCount;i++) {
    const cross=i%4===1;
    const theta=info.toward*Math.PI/180+(cross ? 1.86 : 0)+1.36*(random()+random()-1);
    const wavelength=4.3*Math.pow(.044,(i+random())/componentCount);
    const k=2*Math.PI/wavelength;
    const amplitude=.021*(.76+.48*random())*(cross ? .82 : 1);
    const v=new T.Vector4(Math.sin(theta)*k,Math.cos(theta)*k,amplitude,random()*6.283185);
    waves.push({v,phase:v.w,omega:waveOmega(k,info.depth)});
  }
  return waves;
}

const declarations = /* glsl */ `
  uniform bool harbourActive;
  uniform float harbourTime;
  uniform vec4 harbourWaves[${componentCount}];

  // Smooth noise and its analytical gradient modulate each wave packet.
  float harbourHash(vec2 p) {
    vec3 k = fract(p.xyx * vec3(.1031,.1030,.0973));
    k += dot(k, k.yzx + 33.33);
    return fract((k.x + k.y) * k.z);
  }
  vec3 slopeNoise(vec2 uv) {
    vec2 i=floor(uv), f=fract(uv);
    vec2 u=f*f*f*(f*(6.*f-15.)+10.);
    vec2 du=30.*f*f*(f-1.)*(f-1.);
    float a=harbourHash(i), b=harbourHash(i+vec2(1.,0.));
    float c=harbourHash(i+vec2(0.,1.)), d=harbourHash(i+1.);
    return vec3(mix(mix(a,b,u.x),mix(c,d,u.x),u.y)-.5,
                du*vec2(mix(b-a,d-c,u.y),mix(c-a,d-b,u.x)));
  }
  uniform sampler2D harbourMirror, harbourMirrorDepth, harbourBed, harbourBedDepth;
  uniform mat4 harbourMirrorVP, harbourBedVP, harbourMirrorInverse;
  uniform vec3 harbourHorizon, harbourZenith, harbourExtinction;
  uniform float harbourLevel, harbourReflection;
  const float harbourSpan = ${span.toFixed(1)};

  vec2 harbourUV(mat4 vp, vec3 p) {
    vec4 projected = vp * vec4(p, 1.0);
    return projected.xy / max(.001, projected.w) * .5 + .5;
  }

  // Inverse area of a bundle of light rays through the short waves.
  float harbourFocus(vec2 q, float depth) {
    vec4 phase = q.x * seaKx + q.y * seaKz - seaPhase;
    vec4 keep = 1.0 - smoothstep(vec4(1.0), vec4(2.8), fwidth(phase));
    vec4 curvature = -sin(phase) * keep * seaRipple * vec4(0.005, 0.0025, 0.00115, 0.0005);
    vec4 lens = curvature * (0.27 * min(depth, 1.6));
    float xx = 1.0 + dot(lens, seaKx * seaKx);
    float zz = 1.0 + dot(lens, seaKz * seaKz);
    float xz = dot(lens, seaKx * seaKz);
    float focus = min(4.0, 1.10 / (0.10 + abs(xx * zz - xz * xz)));
    return 1.0 + (focus - 1.0) * 0.58 * smoothstep(0.02, 0.25, depth) * exp(-0.6 * depth);
  }
`;

// Cross the existing wind ripples at a second heading. Their phases already
// follow absolute simulation time, including setTime() and out-of-order seeks.
const ripples = /* glsl */ `
  if (harbourActive) {
    vec2 q = vSea.xy;
    float t = harbourTime;
    vec2 curl=vec2(slopeNoise(q*.21+vec2(.04,-.14)*t).x,
                   slopeNoise(q*.17+vec2(.17,.065)*t).x);
    vec2 p=q + curl*.67;
    vec2 slopes=vec2(0.);
    vec2 dx=dFdx(p),dy=dFdy(p);
    float fold=0., unresolved=0.;
    for(int j=0;j<${componentCount};j++){
      vec4 c=harbourWaves[j];
      float stepAngle=max(abs(dot(c.xy,dx)),abs(dot(c.xy,dy)));
      float keep=1.-smoothstep(1.35,2.65,stepAngle);
      float phase=dot(p,c.xy)+c.w;
      slopes+=normalize(c.xy)*c.z*keep*cos(phase);
      fold+=c.z*keep*sin(phase);
      unresolved+=.5*c.z*c.z*(1.-keep*keep);
    }
    float gust = 1.62+.68*curl.x+.31*curl.y;
    vec3 waterUp=normalize(cross(vSeaZ,vSeaX));
    vec3 slope=(slopes.x*vSeaX+slopes.y*vSeaZ)/max(.52,1.-1.22*fold);
    normal=normalize(mix(waterUp,normal,.036)-gust*seaRipple*(1.-froth)*slope);
    roughnessFactor = min(.9,roughnessFactor+.57*sqrt(unresolved));
  }
`;

const optics = /* glsl */ `
  if (harbourActive) {
    vec3 p = cameraPosition - (vec4(vViewPosition, 0.0) * viewMatrix).xyz;
    vec3 V = (vec4(geometryViewDir, 0.0) * viewMatrix).xyz;
    vec3 N = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
    N = normalize(N + V * max(0.0, 0.08 - dot(N, V)));
    float levelOffset = p.y - harbourLevel;

    // Trace from the displaced surface. Refine once at the sampled shelf
    // height so nearby stones move less than the deeper channel.
    vec3 ray = refract(-V, N, 1.0 / ior);
    vec2 uv = harbourUV(harbourBedVP, p);
    float depth = texture2D(harbourBedDepth, uv).r * harbourSpan + levelOffset;
    uv = harbourUV(harbourBedVP, p + ray * (clamp(depth, 0.0, 4.0) / max(0.2, -ray.y)));
    depth = clamp(texture2D(harbourBedDepth, uv).r * harbourSpan + levelOffset, 0.0, 8.0);
    float path = depth / max(0.2, -ray.y);
    vec4 bed = texture2D(harbourBed, uv, -0.45);
    #ifdef HARBOUR_OPEN
      vec2 bedEdge=min(uv,1.-uv);
      depth=mix(8.,depth,smoothstep(0.,.03,min(bedEdge.x,bedEdge.y)));
      path=depth/max(.2,-ray.y);
    #endif
    #if NUM_DIR_LIGHTS > 0
      vec3 sun = (vec4(directionalLights[0].direction, 0.0) * viewMatrix).xyz;
      vec3 sunRay = refract(-sun, vec3(0.0, 1.0, 0.0), 1.0 / ior);
      vec3 drift = mat3(viewMatrix) * (ray * path - sunRay * (depth / max(0.2, -sunRay.y)));
      vec2 q = vSea.xy + vec2(dot(drift, vSeaX), dot(drift, vSeaZ));
      bed.rgb *= harbourFocus(q, depth);
    #endif
    vec3 transmissionRGB = exp(-harbourExtinction * (path + 1.12 * depth));
    float band = slopeNoise(vSea.xy*.037 + vec2(.012,.019)*harbourTime).x;
    float eddy = slopeNoise(vSea.xy*.126 + vec2(.05,-.024)*harbourTime).x;
    float lightLevel = clamp(dot(totalDiffuse / max(diffuseColor.rgb,vec3(.001)),vec3(.25,.5,.25)),.26,1.6);
    vec3 body = vec3(.003,.035,.046)*(.84 + .29*band + .21*eddy)*lightLevel;
    vec3 through = body + transmissionRGB * (bed.rgb - bed.a * body);

    // The long slopes carry the reflected silhouettes. The full normal
    // controls Fresnel and the physical material's direct specular highlights.
    vec3 R = reflect(-V, normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.73)));
    R.y = max(0.015, abs(R.y));
    vec2 mirrorUV = harbourUV(harbourMirrorVP, p);
    float sampleZ = texture2D(harbourMirrorDepth, mirrorUV).r;
    float rise = sampleZ*harbourSpan-levelOffset;
    if (!isOrthographic && sampleZ<1.) {
      vec4 hit=harbourMirrorInverse*vec4(mirrorUV*2.-1.,sampleZ*2.-1.,1.);
      rise=hit.y/max(.00001,hit.w)-p.y;
    }
    float run = clamp(rise / max(0.08, V.y), 0.0, 6.5);
    mirrorUV = harbourUV(harbourMirrorVP, p + R * run);
    #ifdef HARBOUR_OPEN
      // Past the sheltered berth a pixel covers many facets. Broaden their
      // reflection lobes and break the hull images into short horizontal bands.
      float reach=smoothstep(125.,530.,length(vViewPosition));
      vec2 field=p.xz+vec2(.41,-.68)*harbourTime;
      float rippleRow=slopeNoise(field*vec2(.124,.077)).x
        +.58*slopeNoise(field*vec2(.051,.041)+harbourTime*.04).x;
      float ribbon=harbourHash(floor(field*vec2(.49,.12)))-.5;
      mirrorUV+=reach*vec2(.009*rippleRow,.028*rippleRow+.019*ribbon);
      vec4 seen=texture2D(harbourMirror,mirrorUV,-.22);
      seen*=1.-.58*reach;
    #else
      vec4 seen = texture2D(harbourMirror, mirrorUV, -0.65);
    #endif
    vec2 edge = min(mirrorUV,1.-mirrorUV);
    seen *= smoothstep(0.,.016,min(edge.x,edge.y));
    vec3 sky = mix(harbourHorizon, harbourZenith, 1.0 - exp(-2.6 * R.y));
    vec3 mirror = seen.rgb + (1.0 - seen.a) * sky;
    float f = 0.0204 + 0.9796 * pow(1.0 - saturate(dot(N, V)), 5.0);
    f += harbourReflection * (1.0 - f) * smoothstep(0.01, 0.25, depth);
    vec3 shine = reflectedLight.directSpecular;
    // Let only the facet normals aligned with the bright strip of sky
    // catch the low sunlight. Larger waves break the strip into pools.
    vec2 across=normalize(vec2(-V.z,V.x));
    float u=dot(across,p.xz)+.08*harbourTime;
    float pool=exp(-pow(abs((u+29.)*.073),2.));
    float peak=pow(max(0.,dot(N,normalize(vec3(.063,1.,.08)))),135.);
    float fleck=pow(max(0.,dot(N,normalize(vec3(.097,1.,.145)))),680.);
    shine=shine*.31 + vec3(1.,.855,.641) * (.081+.919*pool)*(.042*peak+.91*fleck)*seaRipple*(1.-seen.a);
    vec3 water = mix(through, mirror, min(f, 0.94)) + shine/(1.+shine*.81);
    #ifdef HARBOUR_OPEN
      float breeze=slopeNoise(field*vec2(.010,.006)).x;
      water*=1.+reach*(.136*breeze+.094*rippleRow+.044*ribbon);
    #endif
    #ifdef HARBOUR_OPEN
      // The wide grid interpolates peaks over metres. Keep foam along
      // the breaking edge and break up its surface at the capillary scale.
      float crestGrain=slopeNoise(field*vec2(5.6,9.4)+vec2(rippleRow,-rippleRow)*2.5).x;
      float broken=smoothstep(.175,.57,crestGrain+.21*rippleRow);
      froth*=broken*smoothstep(.04,.43,froth);
    #endif
    outgoingLight = mix(water, seaFoam, froth);
  }
`;

/**
 * Add planar optics to a horizontal createSeaSurface. The sea's usual update
 * refreshes both captures. Call invalidate() for other changes on a paused sea,
 * and dispose() to restore the original material hooks and release the targets.
 */
export function installHarbourOptics(sea, {
  resolution = 1024, horizon = '#C1DCE7', zenith = '#5895BD',
  extinction = [0.98, 0.49, 0.38], reflection = 0.105,
} = {}) {
  const mesh = sea?.children?.[0], info = sea?.userData?.info;
  if (info?.kind !== 'sea_surface' || !mesh?.material?.isMeshPhysicalMaterial) {
    throw new TypeError('installHarbourOptics: expected a sea surface');
  }
  if (installed.has(mesh)) return installed.get(mesh);
  if (!Number.isInteger(resolution) || resolution < 1 || !Number.isFinite(reflection) || reflection < 0 || reflection > 1 ||
      extinction?.length !== 3 || !extinction.every(v => Number.isFinite(v) && v >= 0)) {
    throw new RangeError('installHarbourOptics: invalid optical settings');
  }
  const material = mesh.material, before = mesh.onBeforeRender;
  const compile = material.onBeforeCompile, cacheKey = material.customProgramCacheKey;
  const originalKey = cacheKey.call(material);
  const openSea=info.width>1500;
  const mirror = makePass(), bed = makePass();
  const parallel=mirror.camera, lens=new T.PerspectiveCamera();
  const waves=windSpectrum(info);
  const uniforms = {
    harbourWaves: { value: waves.map(w=>w.v) },
    harbourTime: { value: 0 }, harbourActive: { value: false }, harbourLevel: { value: 0 },
    harbourMirror: { value: mirror.target.texture }, harbourMirrorDepth: { value: mirror.target.depthTexture },
    harbourBed: { value: bed.target.texture }, harbourBedDepth: { value: bed.target.depthTexture },
    harbourMirrorInverse: { value:new T.Matrix4() },
    harbourMirrorVP: { value: mirror.vp }, harbourBedVP: { value: bed.vp },
    harbourZenith: { value: new T.Color(zenith) }, harbourHorizon: { value: new T.Color(horizon) },
    harbourExtinction: { value: new T.Vector3(...extinction) }, harbourReflection: { value: reflection },
  };
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    if(openSea)shader.defines.HARBOUR_OPEN=1;
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', declarations + '\nvoid main() {')
      .replace('#include <lights_physical_fragment>', ripples + '\n#include <lights_physical_fragment>')
      .replace('#include <opaque_fragment>', optics + '\n#include <opaque_fragment>');
  };
  material.customProgramCacheKey = () => originalKey + (openSea ? '|openHarbourOptics' : '|harbourOptics');
  material.needsUpdate = true;

  const view = new T.Vector3(), right = new T.Vector3(), dir = new T.Vector3(), centre = new T.Vector3();
  const corners = Array.from({ length: 4 }, () => new T.Vector3());
  const bounds = new T.Box3(), transform = new T.Matrix4(), size = new T.Vector2();
  const clear = new T.Color(), lastCamera = new T.Matrix4(), lastMesh = new T.Matrix4();
  let lastRenderer, lastScene, version = -1, frame;

  function frameWater(camera) {
    const level = mesh.matrixWorld.elements[13];
    uniforms.harbourLevel.value = level;
    // Crop to the patch in the unjittered stage view. No sample or moving
    // crest may shift the auxiliary cameras between subpixel passes.
    transform.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
    bounds.min.set(-info.width / 2, 0, -info.length / 2);
    bounds.max.set(info.width / 2, 0, info.length / 2);
    bounds.applyMatrix4(transform);
    if (camera.isPerspectiveCamera) {
      if (camera.matrixWorld.elements[13]<=level+.01) return false;
      for (let i=0;i<4;i++) corners[i].set((i&1 ? .5 : -.5)*info.width,0,
        (i&2 ? .5 : -.5)*info.length).applyMatrix4(mesh.matrixWorld);
      centre.setFromMatrixPosition(mesh.matrixWorld);
      if(openSea){
        // Reserve the refraction map for the foreground. A kilometres-wide
        // bed texture would smear shallow details over several metres.
        centre.setFromMatrixPosition(camera.matrixWorld).addScaledVector(view,-110);
        centre.y=level;
        for(let i=0;i<4;i++)corners[i].set(centre.x+(i&1?155:-155),level,centre.z+(i&2?155:-155));
      }
    } else {
      const cx = (camera.left + camera.right) / 2, cy = (camera.top + camera.bottom) / 2;
      const dx = (camera.right - camera.left) / (2 * camera.zoom);
      const dy = (camera.top - camera.bottom) / (2 * camera.zoom);
      const x0 = Math.max(cx - dx, bounds.min.x), x1 = Math.min(cx + dx, bounds.max.x);
      const y0 = Math.max(cy - dy, bounds.min.y), y1 = Math.min(cy + dy, bounds.max.y);
      if (x1 <= x0 || y1 <= y0) return false;
      centre.set(0, 0, 0);
      for (let i = 0; i < 4; i++) {
        const p = corners[i].set(i & 1 ? x1 : x0, i & 2 ? y1 : y0, 0).applyMatrix4(camera.matrixWorld);
        p.addScaledVector(view, (level - p.y) / view.y);
        centre.addScaledVector(p, 0.25);
      }
    }
    right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    dir.set(-view.x, view.y, -view.z);
    mirror.camera=camera.isPerspectiveCamera?lens:parallel;
    if (camera.isPerspectiveCamera) {
      reflectedEye(mirror,camera,level,dir,right);
      uniforms.harbourMirrorInverse.value.copy(mirror.vp).invert();
    } else aim(mirror, dir, 1, level, centre, corners, right, camera.layers.mask);
    const eta = 1 / material.ior;
    dir.set(-view.x * eta, -Math.sqrt(1 - eta * eta * (1 - view.y * view.y)), -view.z * eta);
    aim(bed, dir, -1, level, centre, corners, right, camera.layers.mask);
    return true;
  }

  function capture(renderer, scene, target, viewport) {
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const { autoClear, autoClearColor, autoClearDepth, shadowMap } = renderer;
    const { autoUpdate, needsUpdate } = shadowMap;
    const autoReset = renderer.info.autoReset;
    const background = scene.background, visible = mesh.visible;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(clear);
    capturing.add(renderer);
    try {
      mesh.visible = false;
      renderer.info.autoReset = false;
      shadowMap.autoUpdate = shadowMap.needsUpdate = false;
      scene.background = null;
      renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = true;
      renderer.setClearColor(0, 0);
      for (const pass of [bed, mirror]) {
        pass.target.setSize(Math.min(resolution, size.x), Math.min(resolution, size.y));
        renderer.setRenderTarget(pass.target);
        renderer.render(scene, pass.camera);
      }
    } finally {
      capturing.delete(renderer);
      mesh.visible = visible;
      renderer.info.autoReset = autoReset;
      scene.background = background;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
      renderer.autoClear = autoClear;
      renderer.autoClearColor = autoClearColor;
      renderer.autoClearDepth = autoClearDepth;
      renderer.setRenderTarget(target, face, mip);
      if (viewport) renderer.state.viewport(viewport);
      renderer.setClearColor(clear, alpha);
    }
  }

  mesh.onBeforeRender = function (renderer, scene, camera, geometry, drawMaterial, group) {
    before.call(this, renderer, scene, camera, geometry, drawMaterial, group);
    uniforms.harbourActive.value = false;
    if (!renderer.isWebGLRenderer || !(camera.isOrthographicCamera || camera.isPerspectiveCamera) || camera.reversedDepth || renderer.capabilities?.reversedDepthBuffer ||
        renderer.xr?.isPresenting || capturing.has(renderer) || scene.overrideMaterial ||
        drawMaterial !== material || !material.colorWrite || renderer.clippingPlanes.length) return;
    const target = renderer.getRenderTarget();
    if (target?.depthBuffer === false || target?.isWebGLCubeRenderTarget) return;
    view.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
    if (view.y < 0.02) return;
    renderer.getDrawingBufferSize(size);
    const key = [camera.left, camera.right, camera.top, camera.bottom, camera.zoom, camera.fov, camera.aspect, camera.userData.verticalShift, camera.layers.mask, size.x, size.y].join();
    if (lastRenderer !== renderer || lastScene !== scene || version !== geometry.attributes.position.version ||
        frame !== key || !lastCamera.equals(camera.matrixWorld) || !lastMesh.equals(mesh.matrixWorld)) {
      version = -1;
      if (!frameWater(camera)) return;
      capture(renderer, scene, target, camera.viewport);
      lastRenderer = renderer;
      lastScene = scene;
      lastCamera.copy(camera.matrixWorld);
      lastMesh.copy(mesh.matrixWorld);
      frame = key;
      version = geometry.attributes.position.version;
    }
    const t=mesh.userData.seaTime;
    uniforms.harbourTime.value=t;
    for(const wave of waves)wave.v.w=(wave.phase-wave.omega*t)%(2*Math.PI);
    uniforms.harbourActive.value = true;
  };

  function dispose() {
    if (!installed.delete(mesh)) return;
    mesh.onBeforeRender = before;
    material.onBeforeCompile = compile;
    material.customProgramCacheKey = cacheKey;
    material.needsUpdate = true;
    material.removeEventListener('dispose', dispose);
    lastRenderer = lastScene = null;
    mirror.target.dispose();
    bed.target.dispose();
  }
  material.addEventListener('dispose', dispose);
  const controller = { dispose, invalidate() { version = -1; } };
  installed.set(mesh, controller);
  return controller;
}
