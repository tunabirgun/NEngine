/**
 * NEngine Multi-Frame Scene Fingerprint & Diff
 *
 * Turns an animated scene into deterministic per-frame, per-part, and whole-scene
 * digests covering everything that changes the rendered picture: drawn meshes,
 * points, and lines, world transforms (rounded to 1e-6), shadow switches
 * (`castShadow`, `receiveShadow`, light shadow state), geometry positions,
 * normals, indices, UVs, vertex colours, morph targets and influences, instanced
 * matrices and colours, material colour / PBR / emissive / draw state
 * (`depthWrite`, `depthTest`, `blending`, `side`, `renderOrder`), shader patches
 * (`onBeforeCompile`, `customProgramCacheKey`, `defines`, own `onBeforeRender`),
 * `ShaderMaterial` uniforms (scalars, vectors, colours, matrices, textures,
 * arrays in sorted key order), transparent coplanar sibling order, texture
 * pixels and UV transforms, lights (with target), camera (including moved parent
 * rigs), scene background, and fog.
 *
 * Non-visual state never changes the digest: `uuid`, opaque sibling build order,
 * object/material/light/texture names (used only to report which part changed),
 * `userData`, and unused material slots not referenced by `geometry.groups`.
 * Textures whose pixels cannot be read (e.g. `CanvasTexture` or plain `Texture`
 * in Node) are reported in `warnings` by part name rather than skipped silently.
 *
 * Uses SHA-256 in Node.js (`kind: 'sha256'`) and falls back to 64-bit FNV-1a
 * (`createDigest()`, `kind: 'fnv1a64'`) in browsers without `node:crypto`.
 */

import { THREE } from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { createDigest } from './physics_audit.js';
import { withChecked } from './proof.js';

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const _crypto = IS_NODE ? await import('node:crypto') : null;

const TEXTURE_SLOTS = Object.freeze([
  'map',
  'emissiveMap',
  'roughnessMap',
  'metalnessMap',
  'normalMap',
  'bumpMap',
  'alphaMap',
  'aoMap',
  'envMap',
  'lightMap',
  'specularMap',
  'gradientMap',
]);

// Reusable scratch buffers for zero-GC numeric hashing and transparent depth/AABB checks.
const _f64 = new Float64Array(1);
const _f64Bytes = new Uint8Array(_f64.buffer);
const _u32 = new Uint32Array(1);
const _u32Bytes = new Uint8Array(_u32.buffer);
const _batchF64 = new Float64Array(1024);
const _batchBytes = new Uint8Array(_batchF64.buffer);
const _textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const _tmpVec = new THREE.Vector3();
const _tmpVec4 = new THREE.Vector4();
const _tmpBox = new THREE.Box3();
const _tmpMat = new THREE.Matrix4();
const _tmpVP = new THREE.Matrix4();

const QUANT_SCALE = 1e6;
const DEPTH_QUANT = 1e4; // 0.1 mm plane tolerance for coplanar transparent ordering

function round6(v) {
  if (!Number.isFinite(v)) return v;
  const r = Math.round(v * QUANT_SCALE);
  return r === 0 ? 0 : r;
}

function encodeUtf8(str) {
  if (_textEncoder) return _textEncoder.encode(str);
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function makeHasher(kind) {
  if (kind === 'sha256') {
    const h = _crypto.createHash('sha256');
    return {
      u32(v) {
        _u32[0] = v >>> 0;
        h.update(_u32Bytes);
      },
      f64(v) {
        _f64[0] = v === 0 ? 0 : v;
        h.update(_f64Bytes);
      },
      q6(v) {
        if (!Number.isFinite(v)) {
          _u32[0] = Number.isNaN(v) ? 0xdead0001 : v > 0 ? 0xdead0002 : 0xdead0003;
          h.update(_u32Bytes);
          return;
        }
        _f64[0] = round6(v);
        h.update(_f64Bytes);
      },
      str(s) {
        const bytes = encodeUtf8(String(s));
        _u32[0] = bytes.byteLength >>> 0;
        h.update(_u32Bytes);
        h.update(bytes);
      },
      bytes(u8) {
        _u32[0] = u8.byteLength >>> 0;
        h.update(_u32Bytes);
        h.update(u8);
      },
      q6Array(arr, count = arr.length) {
        _u32[0] = count >>> 0;
        h.update(_u32Bytes);
        let offset = 0;
        while (offset < count) {
          const n = Math.min(1024, count - offset);
          for (let i = 0; i < n; i++) {
            const v = arr[offset + i];
            _batchF64[i] = Number.isFinite(v) ? round6(v) : NaN;
          }
          h.update(_batchBytes.subarray(0, n * 8));
          offset += n;
        }
      },
      hex() {
        return h.digest('hex');
      },
    };
  }

  const d = createDigest();
  return {
    u32(v) {
      d.mixUint32(v >>> 0);
    },
    f64(v) {
      d.mix(v === 0 ? 0 : v);
    },
    q6(v) {
      if (!Number.isFinite(v)) {
        d.mixUint32(Number.isNaN(v) ? 0xdead0001 : v > 0 ? 0xdead0002 : 0xdead0003);
        return;
      }
      d.mix(round6(v));
    },
    str(s) {
      const bytes = encodeUtf8(String(s));
      d.mixUint32(bytes.byteLength >>> 0);
      for (let i = 0; i < bytes.byteLength; i++) d.mixUint32(bytes[i]);
    },
    bytes(u8) {
      const len = u8.byteLength;
      d.mixUint32(len >>> 0);
      let i = 0;
      for (; i + 4 <= len; i += 4) {
        d.mixUint32(
          (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24)) >>> 0,
        );
      }
      for (; i < len; i++) d.mixUint32(u8[i]);
    },
    q6Array(arr, count = arr.length) {
      d.mixUint32(count >>> 0);
      for (let i = 0; i < count; i++) {
        const v = arr[i];
        d.mix(Number.isFinite(v) ? round6(v) : NaN);
      }
    },
    hex() {
      return d.hex();
    },
  };
}

function hashFloatAttribute(attr, kind, attrCache) {
  const cached = attrCache.get(attr);
  if (cached && cached.version === attr.version) return cached.hash;
  const h = makeHasher(kind);
  h.u32(attr.count >>> 0);
  h.u32(attr.itemSize >>> 0);
  const arr = attr.array;
  const used = Math.min(arr.length, attr.count * attr.itemSize);
  h.q6Array(arr, used);
  const hash = h.hex();
  attrCache.set(attr, { version: attr.version, hash });
  return hash;
}

function hashIndexAttribute(index, kind, attrCache) {
  const cached = attrCache.get(index);
  if (cached && cached.version === index.version) return cached.hash;
  const h = makeHasher(kind);
  h.u32(index.count >>> 0);
  const arr = index.array;
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  h.bytes(bytes);
  const hash = h.hex();
  attrCache.set(index, { version: index.version, hash });
  return hash;
}

function tryReadTexturePixels(tex) {
  const img = tex?.image;
  if (!img) return null;
  if (ArrayBuffer.isView(img.data)) {
    return {
      width: img.width ?? 0,
      height: img.height ?? 0,
      bytes: new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength),
    };
  }
  if (typeof img.getContext === 'function' && img.width > 0 && img.height > 0) {
    try {
      const ctx = img.getContext('2d');
      if (ctx && typeof ctx.getImageData === 'function') {
        const data = ctx.getImageData(0, 0, img.width, img.height).data;
        if (ArrayBuffer.isView(data)) {
          return {
            width: img.width,
            height: img.height,
            bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          };
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

function hashTexture(tex, kind, frameTexCache, warnCtx) {
  let cached = frameTexCache.get(tex);
  if (!cached) {
    const h = makeHasher(kind);
    const px = tryReadTexturePixels(tex);
    const unreadable = px === null;
    if (px) {
      h.str('pixels');
      h.u32(px.width >>> 0);
      h.u32(px.height >>> 0);
      h.u32((tex.format ?? 0) >>> 0);
      h.u32((tex.type ?? 0) >>> 0);
      h.bytes(px.bytes);
    } else {
      h.str('unreadable');
      h.u32((tex.image?.width ?? 0) >>> 0);
      h.u32((tex.image?.height ?? 0) >>> 0);
      h.u32((tex.format ?? 0) >>> 0);
      h.u32((tex.type ?? 0) >>> 0);
    }
    // UV transforms and sampling state affect rendered pixels even on identical texels.
    if (tex.repeat) {
      h.q6(tex.repeat.x);
      h.q6(tex.repeat.y);
    }
    if (tex.offset) {
      h.q6(tex.offset.x);
      h.q6(tex.offset.y);
    }
    if (tex.center) {
      h.q6(tex.center.x);
      h.q6(tex.center.y);
    }
    h.q6(typeof tex.rotation === 'number' ? tex.rotation : 0);
    h.u32((tex.wrapS ?? 0) >>> 0);
    h.u32((tex.wrapT ?? 0) >>> 0);
    h.u32(tex.flipY ? 1 : 0);
    h.str(tex.colorSpace || '');
    cached = { hash: h.hex(), unreadable };
    frameTexCache.set(tex, cached);
  }

  if (cached.unreadable && warnCtx) {
    warnCtx.warnUnreadable(tex, warnCtx.partName, warnCtx.slot);
  }
  return cached.hash;
}

function hashUniformValueInto(h, val, kind, frameTexCache, warnCtx, seen) {
  if (val === null) {
    h.str('null');
    return;
  }
  if (val === undefined) {
    h.str('undef');
    return;
  }
  const t = typeof val;
  if (t === 'number') {
    h.str('num');
    h.q6(val);
    return;
  }
  if (t === 'boolean') {
    h.str('bool');
    h.u32(val ? 1 : 0);
    return;
  }
  if (t === 'string') {
    h.str('str');
    h.str(val);
    return;
  }
  if (t !== 'object') {
    h.str('other');
    return;
  }
  if (val.isTexture) {
    h.str('tex');
    h.str(hashTexture(val, kind, frameTexCache, warnCtx));
    return;
  }
  if (val.isColor) {
    h.str('col');
    h.q6(val.r);
    h.q6(val.g);
    h.q6(val.b);
    return;
  }
  if (val.isVector2) {
    h.str('v2');
    h.q6(val.x);
    h.q6(val.y);
    return;
  }
  if (val.isVector3) {
    h.str('v3');
    h.q6(val.x);
    h.q6(val.y);
    h.q6(val.z);
    return;
  }
  if (val.isVector4 || val.isQuaternion) {
    h.str(val.isQuaternion ? 'q4' : 'v4');
    h.q6(val.x);
    h.q6(val.y);
    h.q6(val.z);
    h.q6(val.w);
    return;
  }
  if (val.isMatrix3 || val.isMatrix4) {
    h.str(val.isMatrix4 ? 'm4' : 'm3');
    h.q6Array(val.elements, val.elements.length);
    return;
  }
  if (ArrayBuffer.isView(val)) {
    h.str('typed');
    if (val instanceof Float32Array || val instanceof Float64Array) {
      h.q6Array(val, val.length);
    } else {
      h.bytes(new Uint8Array(val.buffer, val.byteOffset, val.byteLength));
    }
    return;
  }
  if (seen.has(val)) {
    h.str('cycle');
    return;
  }
  seen.add(val);
  if (Array.isArray(val)) {
    h.str('arr');
    h.u32(val.length >>> 0);
    for (let i = 0; i < val.length; i++) {
      hashUniformValueInto(h, val[i], kind, frameTexCache, warnCtx, seen);
    }
  } else {
    h.str('obj');
    const keys = Object.keys(val).sort();
    h.u32(keys.length >>> 0);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      h.str(k);
      hashUniformValueInto(h, val[k], kind, frameTexCache, warnCtx, seen);
    }
  }
  seen.delete(val);
}

function hashMaterialInto(h, mat, kind, frameTexCache, partName, warnUnreadable) {
  if (!mat) {
    h.u32(0);
    return;
  }
  h.u32(1);
  h.str(mat.type || 'Material');
  h.u32(mat.visible === false ? 0 : 1);
  if (mat.color) {
    h.u32(1);
    h.q6(mat.color.r);
    h.q6(mat.color.g);
    h.q6(mat.color.b);
  } else {
    h.u32(0);
  }
  h.q6(typeof mat.opacity === 'number' ? mat.opacity : 1);
  h.u32(mat.transparent ? 1 : 0);
  h.q6(typeof mat.alphaTest === 'number' ? mat.alphaTest : 0);
  h.u32(mat.depthWrite === false ? 0 : 1);
  h.u32(mat.depthTest === false ? 0 : 1);
  h.u32((mat.blending ?? THREE.NormalBlending) >>> 0);
  h.u32((mat.side ?? THREE.FrontSide) >>> 0);
  h.u32(mat.wireframe ? 1 : 0);
  h.u32(mat.vertexColors ? 1 : 0);
  h.q6(typeof mat.roughness === 'number' ? mat.roughness : -1);
  h.q6(typeof mat.metalness === 'number' ? mat.metalness : -1);
  if (mat.emissive) {
    h.u32(1);
    h.q6(mat.emissive.r);
    h.q6(mat.emissive.g);
    h.q6(mat.emissive.b);
  } else {
    h.u32(0);
  }
  h.q6(typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 0);
  if (typeof mat.size === 'number') h.q6(mat.size);
  if (typeof mat.sizeAttenuation === 'boolean') h.u32(mat.sizeAttenuation ? 1 : 0);
  if (typeof mat.linewidth === 'number') h.q6(mat.linewidth);
  if (typeof mat.dashSize === 'number') h.q6(mat.dashSize);
  if (typeof mat.gapSize === 'number') h.q6(mat.gapSize);

  for (let i = 0; i < TEXTURE_SLOTS.length; i++) {
    const slot = TEXTURE_SLOTS[i];
    const tex = mat[slot];
    if (tex && tex.isTexture) {
      h.str(slot);
      h.str(hashTexture(tex, kind, frameTexCache, { warnUnreadable, partName, slot }));
    }
  }

  if (mat.uniforms && typeof mat.uniforms === 'object') {
    h.str('shader');
    if (typeof mat.vertexShader === 'string') h.str(mat.vertexShader);
    if (typeof mat.fragmentShader === 'string') h.str(mat.fragmentShader);
    const keys = Object.keys(mat.uniforms).sort();
    h.u32(keys.length >>> 0);
    const seen = new Set();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      h.str(k);
      const entry = mat.uniforms[k];
      const val = entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
      hashUniformValueInto(h, val, kind, frameTexCache, { warnUnreadable, partName, slot: `uniform.${k}` }, seen);
    }
  }
  if (typeof mat.onBeforeCompile === 'function') {
    h.str('obc');
    h.str(mat.onBeforeCompile.toString());
  }
  if (typeof mat.customProgramCacheKey === 'function') {
    h.str('pck');
    h.str(String(mat.customProgramCacheKey()));
  }
  if (mat.defines && typeof mat.defines === 'object') {
    const dKeys = Object.keys(mat.defines).sort();
    if (dKeys.length > 0) {
      h.str('defines');
      h.u32(dKeys.length >>> 0);
      for (let i = 0; i < dKeys.length; i++) {
        h.str(dKeys[i]);
        h.str(String(mat.defines[dKeys[i]]));
      }
    }
  }
  h.str('|');
}

function activeMaterialsFor(obj, geom) {
  const rawMat = obj.material;
  if (!rawMat) return { mats: [], groups: null };
  if (!Array.isArray(rawMat)) {
    return { mats: [rawMat], groups: null };
  }
  const rawGroups = Array.isArray(geom?.groups) ? geom.groups : [];
  const activeGroups = rawGroups.filter((g) => g && g.count > 0);
  if (activeGroups.length > 0) {
    const usedIndices = [];
    const seen = new Set();
    for (let i = 0; i < activeGroups.length; i++) {
      const idx = activeGroups[i].materialIndex ?? 0;
      if (!seen.has(idx)) {
        seen.add(idx);
        usedIndices.push(idx);
      }
    }
    usedIndices.sort((a, b) => a - b);
    const mats = usedIndices.map((idx) => rawMat[idx] || null);
    return { mats, groups: activeGroups, usedIndices };
  }
  return { mats: rawMat.length > 0 ? [rawMat[0]] : [], groups: null };
}

function isMaterialTransparent(mat) {
  if (!mat) return false;
  return Boolean(mat.transparent) || (typeof mat.opacity === 'number' && mat.opacity < 1);
}

function computeWorldBoxOf(obj, geom) {
  if (!geom.boundingBox) geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb || bb.isEmpty()) return null;
  _tmpBox.copy(bb).applyMatrix4(obj.matrixWorld);
  return {
    minX: _tmpBox.min.x,
    minY: _tmpBox.min.y,
    minZ: _tmpBox.min.z,
    maxX: _tmpBox.max.x,
    maxY: _tmpBox.max.y,
    maxZ: _tmpBox.max.z,
    cx: 0.5 * (_tmpBox.min.x + _tmpBox.max.x),
    cy: 0.5 * (_tmpBox.min.y + _tmpBox.max.y),
    cz: 0.5 * (_tmpBox.min.z + _tmpBox.max.z),
  };
}

function boxesOverlap(a, b, eps = 1e-4) {
  if (!a || !b) return true;
  return (
    a.minX <= b.maxX + eps &&
    a.maxX >= b.minX - eps &&
    a.minY <= b.maxY + eps &&
    a.maxY >= b.minY - eps &&
    a.minZ <= b.maxZ + eps &&
    a.maxZ >= b.minZ - eps
  );
}

function hashDrawableRecord(obj, kind, attrCache, frameTexCache, partName, warnUnreadable) {
  const geom = obj.geometry;
  const pos = geom?.attributes?.position;
  if (!pos) return null;

  const { mats, groups, usedIndices } = activeMaterialsFor(obj, geom);
  if (mats.length > 0 && mats.every((m) => m && m.visible === false)) return null;

  const h = makeHasher(kind);
  const drawType = obj.isMesh
    ? 'mesh'
    : obj.isPoints
      ? 'points'
      : obj.isLineLoop
        ? 'line_loop'
        : obj.isLineSegments
          ? 'line_segments'
          : 'line';
  h.str(drawType);
  h.q6(obj.renderOrder || 0);
  h.u32(obj.castShadow ? 1 : 0);
  h.u32(obj.receiveShadow ? 1 : 0);
  h.q6Array(obj.matrixWorld.elements, 16);
  h.str(hashFloatAttribute(pos, kind, attrCache));

  if (geom.attributes.normal) {
    h.u32(1);
    h.str(hashFloatAttribute(geom.attributes.normal, kind, attrCache));
  } else {
    h.u32(0);
  }
  if (geom.index) {
    h.u32(1);
    h.str(hashIndexAttribute(geom.index, kind, attrCache));
  } else {
    h.u32(0);
  }
  if (geom.attributes.color) {
    h.u32(1);
    h.str(hashFloatAttribute(geom.attributes.color, kind, attrCache));
  } else {
    h.u32(0);
  }
  if (geom.attributes.uv) {
    h.u32(1);
    h.str(hashFloatAttribute(geom.attributes.uv, kind, attrCache));
  } else {
    h.u32(0);
  }

  // Draw range if restricted
  const dr = geom.drawRange;
  if (dr && (dr.start !== 0 || dr.count !== Infinity)) {
    h.u32(1);
    h.u32(dr.start >>> 0);
    h.f64(dr.count);
  } else {
    h.u32(0);
  }

  // Morph targets and influences
  const influences = obj.morphTargetInfluences;
  if (Array.isArray(influences) && influences.length > 0) {
    h.u32(1);
    h.q6Array(influences, influences.length);
  } else {
    h.u32(0);
  }
  const morphAttrs = geom.morphAttributes;
  const morphKeys = morphAttrs && typeof morphAttrs === 'object' ? Object.keys(morphAttrs).sort() : [];
  if (morphKeys.length > 0) {
    h.u32(morphKeys.length >>> 0);
    h.u32(geom.morphTargetsRelative ? 1 : 0);
    for (let i = 0; i < morphKeys.length; i++) {
      const k = morphKeys[i];
      const list = Array.isArray(morphAttrs[k]) ? morphAttrs[k] : [];
      h.str(k);
      h.u32(list.length >>> 0);
      for (let j = 0; j < list.length; j++) {
        h.str(hashFloatAttribute(list[j], kind, attrCache));
      }
    }
  } else {
    h.u32(0);
  }

  // InstancedMesh matrices and instance colours
  if (obj.isInstancedMesh) {
    h.u32(obj.count >>> 0);
    if (obj.instanceMatrix?.array) {
      h.q6Array(obj.instanceMatrix.array, obj.count * 16);
    }
    if (obj.instanceColor?.array) {
      h.u32(1);
      h.q6Array(obj.instanceColor.array, obj.count * 3);
    } else {
      h.u32(0);
    }
  } else {
    h.u32(0);
  }

  // Active material groups & used material slots only (unused slots ignored)
  if (groups) {
    h.u32(groups.length >>> 0);
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      h.u32((g.start ?? 0) >>> 0);
      h.u32((g.count ?? 0) >>> 0);
      h.u32((g.materialIndex ?? 0) >>> 0);
    }
    h.u32(usedIndices.length >>> 0);
    for (let i = 0; i < usedIndices.length; i++) {
      h.u32(usedIndices[i] >>> 0);
      hashMaterialInto(h, mats[i], kind, frameTexCache, partName, warnUnreadable);
    }
  } else {
    h.u32(0);
    h.u32(mats.length >>> 0);
    for (let i = 0; i < mats.length; i++) {
      hashMaterialInto(h, mats[i], kind, frameTexCache, partName, warnUnreadable);
    }
  }
  if (Object.hasOwn(obj, 'onBeforeRender') && typeof obj.onBeforeRender === 'function') {
    h.str('obr');
    h.str(obj.onBeforeRender.toString());
  } else {
    h.u32(0);
  }

  const transparent = mats.some(isMaterialTransparent);
  return {
    hash: h.hex(),
    transparent,
    renderOrder: obj.renderOrder || 0,
    box: transparent ? computeWorldBoxOf(obj, geom) : null,
  };
}

function hashLightRecord(light, kind) {
  const h = makeHasher(kind);
  h.str('light');
  h.str(light.type || 'Light');
  h.q6Array(light.matrixWorld.elements, 16);
  if (light.color) {
    h.u32(1);
    h.q6(light.color.r);
    h.q6(light.color.g);
    h.q6(light.color.b);
  } else {
    h.u32(0);
  }
  h.q6(typeof light.intensity === 'number' ? light.intensity : 0);
  if (light.groundColor) {
    h.u32(1);
    h.q6(light.groundColor.r);
    h.q6(light.groundColor.g);
    h.q6(light.groundColor.b);
  } else {
    h.u32(0);
  }
  if (typeof light.distance === 'number') h.q6(light.distance);
  if (typeof light.decay === 'number') h.q6(light.decay);
  if (typeof light.angle === 'number') h.q6(light.angle);
  if (typeof light.penumbra === 'number') h.q6(light.penumbra);
  if (typeof light.width === 'number') h.q6(light.width);
  if (typeof light.height === 'number') h.q6(light.height);
  h.u32(light.castShadow ? 1 : 0);
  if (light.castShadow && light.shadow) {
    h.u32(1);
    h.q6(typeof light.shadow.bias === 'number' ? light.shadow.bias : 0);
    h.q6(typeof light.shadow.normalBias === 'number' ? light.shadow.normalBias : 0);
    h.q6(typeof light.shadow.radius === 'number' ? light.shadow.radius : 1);
    if (light.shadow.mapSize) {
      h.q6(light.shadow.mapSize.x);
      h.q6(light.shadow.mapSize.y);
    }
  } else {
    h.u32(0);
  }
  if (light.target?.isObject3D) {
    light.target.updateWorldMatrix(true, false);
    const te = light.target.matrixWorld.elements;
    h.u32(1);
    h.q6(te[12]);
    h.q6(te[13]);
    h.q6(te[14]);
  } else {
    h.u32(0);
  }
  return h.hex();
}

function hashCameraRecord(camera, kind) {
  if (!camera) return '';
  // updateWorldMatrix(true, false) updates ancestor transforms even if the camera
  // lives inside a parent rig outside `root`.
  camera.updateWorldMatrix(true, false);
  const h = makeHasher(kind);
  h.str('camera');
  h.str(camera.type || 'Camera');
  h.q6Array(camera.matrixWorld.elements, 16);
  h.q6Array(camera.projectionMatrix.elements, 16);
  return h.hex();
}

function hashEnvironmentRecord(sceneObj, kind, frameTexCache, warnUnreadable) {
  if (!sceneObj) return '';
  const bg = sceneObj.background;
  const fog = sceneObj.fog;
  if (!bg && !fog) return '';
  const h = makeHasher(kind);
  h.str('env');
  if (bg?.isColor) {
    h.str('bgColor');
    h.q6(bg.r);
    h.q6(bg.g);
    h.q6(bg.b);
  } else if (bg?.isTexture) {
    h.str('bgTex');
    h.str(hashTexture(bg, kind, frameTexCache, { warnUnreadable, partName: 'scene.background', slot: 'background' }));
  } else {
    h.str('bgNone');
  }
  if (typeof sceneObj.backgroundIntensity === 'number') h.q6(sceneObj.backgroundIntensity);
  if (typeof sceneObj.backgroundBlurriness === 'number') h.q6(sceneObj.backgroundBlurriness);
  if (fog) {
    h.str(fog.isFogExp2 ? 'fogExp2' : 'fogLinear');
    if (fog.color) {
      h.q6(fog.color.r);
      h.q6(fog.color.g);
      h.q6(fog.color.b);
    }
    if (typeof fog.near === 'number') h.q6(fog.near);
    if (typeof fog.far === 'number') h.q6(fog.far);
    if (typeof fog.density === 'number') h.q6(fog.density);
  } else {
    h.str('fogNone');
  }
  return h.hex();
}

function isObjectVisibleInTree(obj) {
  for (let p = obj; p; p = p.parent) {
    if (p.visible === false) return false;
  }
  return true;
}

function projectWorldBoxToScreen(box, vpMat) {
  if (!box) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const xs = [box.minX, box.maxX];
  const ys = [box.minY, box.maxY];
  const zs = [box.minZ, box.maxZ];
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        _tmpVec4.set(xs[ix], ys[iy], zs[iz], 1).applyMatrix4(vpMat);
        if (_tmpVec4.w <= 1e-6) return null;
        const nx = _tmpVec4.x / _tmpVec4.w;
        const ny = _tmpVec4.y / _tmpVec4.w;
        if (nx < minX) minX = nx;
        if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny;
        if (ny > maxY) maxY = ny;
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

function screenItemsOverlap(a, b, eps = 1e-4) {
  const sa = a.screen;
  const sb = b.screen;
  if (sa && sb) {
    return (
      sa.minX <= sb.maxX + eps &&
      sa.maxX >= sb.minX - eps &&
      sa.minY <= sb.maxY + eps &&
      sa.maxY >= sb.minY - eps
    );
  }
  return boxesOverlap(a.it.box, b.it.box, eps);
}

/**
 * Orders transparent draw records so:
 *  - `renderOrder` always defines draw order;
 *  - with a camera, back-to-front view-space depth orders non-coplanar objects
 *    independent of build order; within equal-depth ties, items whose projected
 *    picture bounds overlap keep tree traversal order, while disjoint items at
 *    the same depth sort canonically independent of build order;
 *  - without a camera, overlapping world-AABB clusters keep traversal order
 *    (catching coplanar sibling swaps) while disjoint clusters sort canonically.
 */
function orderTransparentRecords(items, camera) {
  if (items.length <= 1) return items.map((it) => it.hash);

  const byOrder = new Map();
  for (let i = 0; i < items.length; i++) {
    const ro = items[i].renderOrder;
    let bucket = byOrder.get(ro);
    if (!bucket) {
      bucket = [];
      byOrder.set(ro, bucket);
    }
    bucket.push(items[i]);
  }
  const orders = Array.from(byOrder.keys()).sort((a, b) => a - b);
  const out = [];

  if (camera) {
    camera.updateWorldMatrix(true, false);
    _tmpMat.copy(camera.matrixWorld).invert();
    const hasProj = Boolean(camera.projectionMatrix?.elements);
    if (hasProj) _tmpVP.multiplyMatrices(camera.projectionMatrix, _tmpMat);
    for (let oi = 0; oi < orders.length; oi++) {
      const bucket = byOrder.get(orders[oi]);
      const withDepth = bucket.map((it) => {
        const b = it.box;
        if (b) {
          _tmpVec.set(b.cx, b.cy, b.cz).applyMatrix4(_tmpMat);
        } else {
          _tmpVec.setFromMatrixPosition(it.obj.matrixWorld).applyMatrix4(_tmpMat);
        }
        return { it, depthKey: Math.round(_tmpVec.z * DEPTH_QUANT), screen: null };
      });
      // Painter order: more negative view-space z is farther away -> drawn first.
      withDepth.sort((a, b) => a.depthKey - b.depthKey);

      let start = 0;
      while (start < withDepth.length) {
        let end = start + 1;
        const dk = withDepth[start].depthKey;
        while (end < withDepth.length && withDepth[end].depthKey === dk) end++;
        const len = end - start;
        if (len === 1) {
          out.push(withDepth[start].it.hash);
        } else {
          if (hasProj) {
            for (let k = start; k < end; k++) {
              withDepth[k].screen = projectWorldBoxToScreen(withDepth[k].it.box, _tmpVP);
            }
          }
          const visited = new Uint8Array(len);
          const clusters = [];
          for (let i = 0; i < len; i++) {
            if (visited[i]) continue;
            const comp = [];
            const queue = [i];
            visited[i] = 1;
            while (queue.length > 0) {
              const cur = queue.pop();
              comp.push(withDepth[start + cur].it);
              for (let j = 0; j < len; j++) {
                if (!visited[j] && screenItemsOverlap(withDepth[start + cur], withDepth[start + j])) {
                  visited[j] = 1;
                  queue.push(j);
                }
              }
            }
            comp.sort((a, b) => a.traversalIndex - b.traversalIndex);
            const hashes = comp.map((c) => c.hash);
            clusters.push({ key: hashes.join('|'), hashes });
          }
          clusters.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
          for (let i = 0; i < clusters.length; i++) {
            for (let j = 0; j < clusters[i].hashes.length; j++) out.push(clusters[i].hashes[j]);
          }
        }
        start = end;
      }
    }
    return out;
  }

  for (let oi = 0; oi < orders.length; oi++) {
    const bucket = byOrder.get(orders[oi]);
    const n = bucket.length;
    const visited = new Uint8Array(n);
    const clusters = [];
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      const comp = [];
      const queue = [i];
      visited[i] = 1;
      while (queue.length > 0) {
        const cur = queue.pop();
        comp.push(bucket[cur]);
        for (let j = 0; j < n; j++) {
          if (!visited[j] && boxesOverlap(bucket[cur].box, bucket[j].box)) {
            visited[j] = 1;
            queue.push(j);
          }
        }
      }
      comp.sort((a, b) => a.traversalIndex - b.traversalIndex);
      const hashes = comp.map((c) => c.hash);
      clusters.push({ key: hashes.join('|'), hashes });
    }
    clusters.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (let i = 0; i < clusters.length; i++) {
      for (let j = 0; j < clusters[i].hashes.length; j++) out.push(clusters[i].hashes[j]);
    }
  }
  return out;
}

function collectVisibleHashes(
  rootObj,
  kind,
  attrCache,
  frameTexCache,
  drawRecordCache,
  partOfObj,
  warnUnreadable,
  opaqueOut,
  transparentOut,
  lightsOut,
  counter,
) {
  if (!rootObj || rootObj.visible === false) return;
  const stack = [rootObj];
  while (stack.length > 0) {
    const o = stack.pop();
    if (!o || o.visible === false) continue;
    if (o.isMesh || o.isPoints || o.isLine) {
      let rec = drawRecordCache.get(o);
      if (rec === undefined) {
        const partName = partOfObj(o);
        rec = hashDrawableRecord(o, kind, attrCache, frameTexCache, partName, warnUnreadable);
        drawRecordCache.set(o, rec);
      }
      if (rec !== null) {
        if (rec.transparent) {
          transparentOut.push({
            obj: o,
            hash: rec.hash,
            renderOrder: rec.renderOrder,
            box: rec.box,
            traversalIndex: counter.idx++,
          });
        } else {
          opaqueOut.push(rec.hash);
        }
      }
    } else if (o.isLight && lightsOut) {
      lightsOut.push(hashLightRecord(o, kind));
    }
    const children = o.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
}

function hasVisualContent(obj) {
  if (!obj) return false;
  const stack = [obj];
  while (stack.length > 0) {
    const o = stack.pop();
    if (!o) continue;
    if (o.isMesh || o.isPoints || o.isLine || o.isLight) return true;
    const ch = o.children;
    for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
  }
  return false;
}

function resolveParts(partsOption, partsRoot) {
  if (partsOption != null) {
    if (typeof partsOption !== 'object' || Array.isArray(partsOption)) {
      throw new TypeError('fingerprintScene: parts must be an object mapping name to Object3D');
    }
    return Object.keys(partsOption)
      .sort()
      .map((name) => [name, [partsOption[name]]]);
  }

  const byName = new Map();
  const children = partsRoot && Array.isArray(partsRoot.children) ? partsRoot.children : [];
  const usedExplicitNames = new Set();
  for (let i = 0; i < children.length; i++) {
    const name = typeof children[i]?.name === 'string' ? children[i].name.trim() : '';
    if (name) usedExplicitNames.add(name);
  }

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    let name = typeof child.name === 'string' ? child.name.trim() : '';
    if (!name) {
      // Skip empty unnamed helper objects (such as DirectionalLight.target) that hold no visual content.
      if (!hasVisualContent(child)) continue;
      // Stable positional name by place in the tree so unnamed children are never dropped.
      let candidate = `child_${i}`;
      let suffix = 1;
      while (usedExplicitNames.has(candidate) || byName.has(candidate)) {
        candidate = `child_${i}_${suffix++}`;
      }
      name = candidate;
    }
    let list = byName.get(name);
    if (!list) {
      list = [];
      byName.set(name, list);
    }
    list.push(child);
  }

  if (byName.size === 0 && partsRoot && (partsRoot.isMesh || partsRoot.isPoints || partsRoot.isLine)) {
    const rootName = typeof partsRoot.name === 'string' && partsRoot.name.trim() ? partsRoot.name.trim() : 'root';
    byName.set(rootName, [partsRoot]);
  }

  return Array.from(byName.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function resolveFrameList(start, end, step, frames) {
  if (frames != null) {
    if (!Array.isArray(frames)) {
      throw new TypeError('fingerprintScene: frames must be an array of frame numbers');
    }
    for (let i = 0; i < frames.length; i++) {
      if (typeof frames[i] !== 'number' || !Number.isFinite(frames[i])) {
        throw new RangeError(`fingerprintScene: invalid frame at index ${i} (${frames[i]})`);
      }
    }
    return frames.slice();
  }
  if (!Number.isInteger(step) || step <= 0) {
    throw new RangeError(`fingerprintScene: step must be a positive integer (got ${step})`);
  }
  if (typeof start !== 'number' || !Number.isFinite(start) || typeof end !== 'number' || !Number.isFinite(end)) {
    throw new TypeError('fingerprintScene: start and end must be finite numbers');
  }
  const out = [];
  for (let f = start; f < end; f += step) out.push(f);
  return out;
}

/**
 * Fingerprints a scene across sampled frames, returning whole-scene, per-part,
 * and per-frame digests plus `warnings` wrapped in `withChecked()`.
 *
 * `stage` is either a director (`{ evaluate, scene, camera, totalFrames, worlds }`)
 * or a `(frame) => void` evaluator passed together with `root` and `end` (or `frames`).
 */
export function fingerprintScene(
  stage,
  { root = null, start = 0, end = undefined, step = 15, frames = null, parts = null, camera = null } = {},
) {
  const isDirector = typeof stage === 'object' && stage !== null && typeof stage.evaluate === 'function';
  if (!isDirector && typeof stage !== 'function') {
    throw new TypeError('fingerprintScene: stage must be a director or a (frame) => void function');
  }

  const evalFn = isDirector ? (f) => stage.evaluate(f) : stage;
  const sceneRoot = isDirector ? (root || stage.scene) : root;
  if (!sceneRoot || typeof sceneRoot.updateMatrixWorld !== 'function') {
    throw new TypeError('fingerprintScene: root Object3D is required');
  }
  assertClothesDraped(isDirector ? [stage, sceneRoot] : sceneRoot, 'fingerprintScene');

  const effectiveCamera = camera || (isDirector ? stage.camera || null : null);
  const effectiveEnd = end !== undefined ? end : isDirector ? stage.totalFrames : undefined;
  if (frames == null && effectiveEnd === undefined) {
    throw new TypeError('fingerprintScene: end or frames is required when stage is a function');
  }

  const defaultPartsRoot = root
    ? root
    : isDirector && Array.isArray(stage.worlds) && stage.worlds.length === 1 && stage.worlds[0]?.root
      ? stage.worlds[0].root
      : sceneRoot;

  const partEntries = resolveParts(parts, defaultPartsRoot);
  const evalFrames = resolveFrameList(start, effectiveEnd, step, frames);
  const kind = _crypto ? 'sha256' : 'fnv1a64';

  const warnings = [];
  const warnedKeys = new Set();
  const warnUnreadable = (tex, partName, slot) => {
    const key = `${partName}\0${slot}\0${tex.uuid}`;
    if (warnedKeys.has(key)) return;
    warnedKeys.add(key);
    warnings.push({
      code: 'UNREADABLE_TEXTURE',
      part: partName,
      slot,
      message: `Texture pixels on "${partName}" (${slot}) cannot be read in this runtime and are excluded from the pixel hash`,
    });
  };

  if (evalFrames.length === 0) {
    return withChecked(
      { kind, total: null, parts: {}, frames: [], warnings },
      { frames: 0, meshes: 0, parts: partEntries.length },
      { name: 'fingerprintScene' },
    );
  }

  // Map each part root node to its assigned part name for readable warning attribution.
  const nodeToPartName = new Map();
  for (let i = 0; i < partEntries.length; i++) {
    const [pName, nodes] = partEntries[i];
    for (let k = 0; k < nodes.length; k++) {
      if (nodes[k]) nodeToPartName.set(nodes[k], pName);
    }
  }
  const partOfObj = (obj) => {
    for (let p = obj; p; p = p.parent) {
      const hit = nodeToPartName.get(p);
      if (hit) return hit;
    }
    return sceneRoot.name?.trim() || 'scene';
  };

  const attrCache = new Map();
  const frameRecords = [];
  let totalMeshesChecked = 0;

  const envSceneObj = isDirector && stage.scene ? stage.scene : sceneRoot;
  const extraRigGroup =
    isDirector && stage.rig?.group && sceneRoot !== stage.scene ? stage.rig.group : null;

  for (let idx = 0; idx < evalFrames.length; idx++) {
    const f = evalFrames[idx];
    evalFn(f);
    assertClothesDraped(sceneRoot, 'fingerprintScene');
    sceneRoot.updateMatrixWorld(true);
    if (extraRigGroup) extraRigGroup.updateMatrixWorld(true);

    // Per-frame texture cache avoids re-hashing shared textures within a frame while
    // always catching mid-call in-place DataTexture pixel mutations without needsUpdate.
    const frameTexCache = new Map();
    const drawRecordCache = new Map();
    const frameOpaque = [];
    const frameTransparent = [];
    const frameLights = [];
    const counter = { idx: 0 };

    collectVisibleHashes(
      sceneRoot,
      kind,
      attrCache,
      frameTexCache,
      drawRecordCache,
      partOfObj,
      warnUnreadable,
      frameOpaque,
      frameTransparent,
      frameLights,
      counter,
    );
    if (extraRigGroup) {
      collectVisibleHashes(
        extraRigGroup,
        kind,
        attrCache,
        frameTexCache,
        drawRecordCache,
        partOfObj,
        warnUnreadable,
        frameOpaque,
        frameTransparent,
        frameLights,
        counter,
      );
    }

    const drawnCount = frameOpaque.length + frameTransparent.length;
    totalMeshesChecked += drawnCount;
    frameOpaque.sort();
    const orderedTransparent = orderTransparentRecords(frameTransparent, effectiveCamera);
    frameLights.sort();

    const frameHasher = makeHasher(kind);
    frameHasher.f64(f);
    frameHasher.str(hashEnvironmentRecord(envSceneObj, kind, frameTexCache, warnUnreadable));
    frameHasher.u32(frameOpaque.length >>> 0);
    for (let i = 0; i < frameOpaque.length; i++) frameHasher.str(frameOpaque[i]);
    frameHasher.u32(orderedTransparent.length >>> 0);
    for (let i = 0; i < orderedTransparent.length; i++) frameHasher.str(orderedTransparent[i]);
    frameHasher.u32(frameLights.length >>> 0);
    for (let i = 0; i < frameLights.length; i++) frameHasher.str(frameLights[i]);
    frameHasher.str(hashCameraRecord(effectiveCamera, kind));
    const frameTotal = frameHasher.hex();

    const partHashes = new Map();
    for (let p = 0; p < partEntries.length; p++) {
      const [partName, nodes] = partEntries[p];
      const pOpaque = [];
      const pTransparent = [];
      const pLights = [];
      const pCounter = { idx: 0 };
      for (let k = 0; k < nodes.length; k++) {
        const node = nodes[k];
        if (!node || !isObjectVisibleInTree(node)) continue;
        node.updateWorldMatrix(true, true);
        collectVisibleHashes(
          node,
          kind,
          attrCache,
          frameTexCache,
          drawRecordCache,
          partOfObj,
          warnUnreadable,
          pOpaque,
          pTransparent,
          pLights,
          pCounter,
        );
      }
      pOpaque.sort();
      const pOrderedTransparent = orderTransparentRecords(pTransparent, effectiveCamera);
      pLights.sort();
      const ph = makeHasher(kind);
      ph.f64(f);
      ph.u32(pOpaque.length >>> 0);
      for (let i = 0; i < pOpaque.length; i++) ph.str(pOpaque[i]);
      ph.u32(pOrderedTransparent.length >>> 0);
      for (let i = 0; i < pOrderedTransparent.length; i++) ph.str(pOrderedTransparent[i]);
      ph.u32(pLights.length >>> 0);
      for (let i = 0; i < pLights.length; i++) ph.str(pLights[i]);
      partHashes.set(partName, ph.hex());
    }

    frameRecords.push({ frame: f, order: idx, total: frameTotal, partHashes });
  }

  // Canonicalize in ascending frame order so forward, reverse, and shuffled
  // evaluations of a frame-pure scene yield identical digests.
  frameRecords.sort((a, b) => (a.frame !== b.frame ? a.frame - b.frame : a.order - b.order));

  const totalHasher = makeHasher(kind);
  totalHasher.u32(frameRecords.length >>> 0);
  const outFrames = [];
  for (let i = 0; i < frameRecords.length; i++) {
    const rec = frameRecords[i];
    totalHasher.f64(rec.frame);
    totalHasher.str(rec.total);
    outFrames.push({ frame: rec.frame, total: rec.total });
  }

  const outParts = {};
  for (let p = 0; p < partEntries.length; p++) {
    const [partName] = partEntries[p];
    const ph = makeHasher(kind);
    ph.u32(frameRecords.length >>> 0);
    for (let i = 0; i < frameRecords.length; i++) {
      const rec = frameRecords[i];
      ph.f64(rec.frame);
      ph.str(rec.partHashes.get(partName));
    }
    outParts[partName] = ph.hex();
  }

  return withChecked(
    {
      kind,
      total: totalHasher.hex(),
      parts: outParts,
      frames: outFrames,
      warnings,
    },
    {
      frames: frameRecords.length,
      meshes: totalMeshesChecked,
      parts: partEntries.length,
    },
    { name: 'fingerprintScene' },
  );
}

/**
 * Compares two fingerprints from `fingerprintScene()`.
 * Throws when digest `kind` or sampled `frames` lists do not match.
 */
export function diffFingerprints(a, b) {
  if (!a || typeof a !== 'object' || !Array.isArray(a.frames) || !a.parts || typeof a.kind !== 'string') {
    throw new TypeError('diffFingerprints: first argument must be a fingerprint from fingerprintScene()');
  }
  if (!b || typeof b !== 'object' || !Array.isArray(b.frames) || !b.parts || typeof b.kind !== 'string') {
    throw new TypeError('diffFingerprints: second argument must be a fingerprint from fingerprintScene()');
  }
  if (a.kind !== b.kind) {
    throw new Error(`diffFingerprints: mismatched digest kind ("${a.kind}" vs "${b.kind}")`);
  }
  if (a.frames.length !== b.frames.length) {
    throw new Error(
      `diffFingerprints: mismatched frames lists (${a.frames.length} frames vs ${b.frames.length} frames)`,
    );
  }
  for (let i = 0; i < a.frames.length; i++) {
    if (a.frames[i]?.frame !== b.frames[i]?.frame) {
      throw new Error(
        `diffFingerprints: mismatched frames lists at index ${i} (frame ${a.frames[i]?.frame} vs ${b.frames[i]?.frame})`,
      );
    }
  }

  const aKeys = Object.keys(a.parts);
  const bKeys = Object.keys(b.parts);
  const aSet = new Set(aKeys);
  const bSet = new Set(bKeys);

  const added = bKeys.filter((k) => !aSet.has(k)).sort();
  const removed = aKeys.filter((k) => !bSet.has(k)).sort();
  const parts = aKeys.filter((k) => bSet.has(k) && a.parts[k] !== b.parts[k]).sort();

  const frames = [];
  for (let i = 0; i < a.frames.length; i++) {
    if (a.frames[i].total !== b.frames[i].total) {
      frames.push(a.frames[i].frame);
    }
  }

  const same =
    a.total === b.total &&
    parts.length === 0 &&
    added.length === 0 &&
    removed.length === 0 &&
    frames.length === 0;

  return { same, parts, added, removed, frames };
}
