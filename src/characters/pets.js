/**
 * NEngine Sculptural Quadruped Companions & Human-Pet Interaction Controllers (1:1 Metres)
 *
 * Conventions:
 * - Right-handed Y-up, local +Z forward, +X left, -X right, floor datum y = 0.
 * - Foot order `feet[0..3]`:
 *     0 = RH (right hind, -X, -Z)
 *     1 = LH (left hind,  +X, -Z)
 *     2 = RF (right fore, -X, +Z)
 *     3 = LF (left fore,  +X, +Z)
 * - Closed-form digitigrade hind-leg pantograph 2-bone IK `(L1 + L3, L2)` keeping
 *   metatarsus strictly parallel to femur: hind knee points forward (+Z), hock points
 *   back (-Z), fore elbow points back (-Z), paw pad bottom strictly at y = 0 when planted.
 * - Exact Hildebrand gait tables (`PET_GAITS`), Alexander Froude stride law
 *   (`Fr = v^2 / (g * h_hip)`, `lambda = 2.3 * Fr^0.3`), stance-center paw locking
 *   (<= 0.5 mm paw skate on straight & curved paths), 3-segment follow-through tail,
 *   stride-8 collision capsule extraction, and height-tiered human-pet interactions.
 *
 * Every mesh is a watertight outward 2-manifold (`nxNoBake = true`) and every pose
 * controller is frame-pure, side-effect-free, and bit-exact seek-safe.
 */

import * as T from '../core/three.js';
import { catBody, catFur } from './cat_coat.js';
import { clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau } from '../core/math.js';
import {
  minJerk,
  solve2BoneSoftIK,
  evalFollowThroughLag,
  evalBreathCycle,
} from '../kinematics/index.js';
import { tagHead } from '../validation/spatial_tags.js';
import { uid } from '../library/common.js';
import {
  RIG,
  HAND_PRESETS,
  blendHandShape,
  clonePose,
} from './figures.js';
import {
  rootPoint,
  evalCosCruise,
  buildWalkCurve,
  planWalk,
} from './motions.js';

const GRAVITY = 9.81;
const PET_CAPSULE_COUNT = 12;
const PET_CAPSULE_STRIDE = 8;
const UP = new T.Vector3(0, 1, 0);

// ── Hildebrand Gait Tables ──────────────────────────────────────────────────

export const PET_GAITS = Object.freeze({
  walk: Object.freeze({
    name: 'walk',
    beats: 4,
    sequence: 'lateral',
    phases: Object.freeze([0.0, 0.5, 0.25, 0.75]), // [RH, LH, RF, LF]
    dutyFactor: 0.65,
    duty: 0.65,
  }),
  trot: Object.freeze({
    name: 'trot',
    beats: 2,
    sequence: 'diagonal',
    phases: Object.freeze([0.0, 0.5, 0.5, 0.0]), // [RH, LH, RF, LF]
    dutyFactor: 0.44,
    duty: 0.44,
  }),
});

// ── Architectural Coat Swatches ─────────────────────────────────────────────

export const PET_COAT_SWATCHES = Object.freeze({
  angora_white: Object.freeze({
    color: '#EEEAE1', secondary: '#D8CFC0', nose: '#C88279', roughness: 0.77, pattern: 'solid',
  }),
  van_auburn: Object.freeze({
    color: '#F0E6D4', secondary: '#B45F32', nose: '#BF746A', roughness: 0.81, pattern: 'van',
  }),
  british_blue: Object.freeze({
    color: '#657184', secondary: '#8790A0', nose: '#453941', roughness: 0.90, pattern: 'solid',
  }),
  short_hair: Object.freeze({
    color: '#5E636A',
    secondary: '#7B8087',
    nose: '#3A3432',
    roughness: 0.84,
    pattern: 'solid',
  }),
  tabby: Object.freeze({
    color: '#B39573',
    secondary: '#503E31',
    nose: '#7A5448',
    roughness: 0.86,
    pattern: 'tabby',
  }),
  tuxedo: Object.freeze({
    color: '#2B2928',
    secondary: '#C9C1B4',
    nose: '#3A3331',
    roughness: 0.83,
    pattern: 'tuxedo',
  }),
  ginger: Object.freeze({
    color: '#D8914F',
    secondary: '#D4A576',
    nose: '#9E6A58',
    roughness: 0.86,
    pattern: 'tabby',
  }),
  terrier_wheat: Object.freeze({
    color: '#A58860',
    secondary: '#7E6444',
    nose: '#282422',
    roughness: 0.90,
    pattern: 'solid',
  }),
  retriever_gold: Object.freeze({
    color: '#BA9158',
    secondary: '#CEAA74',
    nose: '#2B2420',
    roughness: 0.88,
    pattern: 'solid',
  }),
  hound_umber: Object.freeze({
    color: '#6E4C36',
    secondary: '#A68362',
    nose: '#26201D',
    roughness: 0.84,
    pattern: 'saddle',
  }),
  shepherd_sable: Object.freeze({
    color: '#8F6F4A',
    secondary: '#332B24',
    nose: '#221E1C',
    roughness: 0.87,
    pattern: 'saddle',
  }),
  obsidian: Object.freeze({
    color: '#1C1B1F',
    secondary: '#2E2D34',
    nose: '#17161A',
    roughness: 0.68,
    pattern: 'solid',
  }),
});

// ── Species & Variant Specifications ────────────────────────────────────────

function freezeVariant(spec) {
  return Object.freeze(spec);
}

export const PET_SPECIES = Object.freeze({
  cat: Object.freeze({
    species: 'cat',
    defaultVariant: 'tabby',
    gazeStabilize: 0.85,
    breathHz: 0.42,
    walkSpeed: 0.62,
    trotSpeed: 1.32,
    variants: Object.freeze({
      turkish_angora: freezeVariant({
        species: 'cat', variant: 'turkish_angora', coat: 'angora_white',
        shoulderH: 0.254, hipH: 0.268, bodyLen: 0.313, chestDepth: 0.108,
        chestW: 0.092, waistW: 0.076, pelvisW: 0.091, neckLen: 0.073,
        headR: 0.047, muzzleLen: 0.022, muzzleW: 0.026, earStyle: 'pointed', earH: 0.049,
        tailLen: 0.318, tailRadius: 0.029, tailCarriage: 0.69,
        pawR: 0.017, pawH: 0.014, pawLen: 0.03, legRadius: 0.016,
        fur: 'silky',
      }),
      turkish_van: freezeVariant({
        species: 'cat', variant: 'turkish_van', coat: 'van_auburn',
        shoulderH: 0.269, hipH: 0.277, bodyLen: 0.328, chestDepth: 0.123,
        chestW: 0.114, waistW: 0.091, pelvisW: 0.105, neckLen: 0.072,
        headR: 0.051, muzzleLen: 0.024, muzzleW: 0.03, earStyle: 'pointed', earH: 0.043,
        tailLen: 0.30, tailRadius: 0.031, tailCarriage: 0.34,
        pawR: 0.02, pawH: 0.015, pawLen: 0.034, legRadius: 0.019,
        fur: 'brush',
      }),
      british_shorthair: freezeVariant({
        species: 'cat', variant: 'british_shorthair', coat: 'british_blue',
        shoulderH: 0.235, hipH: 0.24, bodyLen: 0.279, chestDepth: 0.127,
        chestW: 0.12, waistW: 0.105, pelvisW: 0.113, neckLen: 0.059,
        headR: 0.053, muzzleLen: 0.017, muzzleW: 0.033, earStyle: 'pointed', earH: 0.034,
        tailLen: 0.245, tailRadius: 0.022, tailCarriage: 0.23,
        pawR: 0.02, pawH: 0.015, pawLen: 0.033, legRadius: 0.02,
        fur: 'plush',
      }),
      short_hair: freezeVariant({
        species: 'cat',
        variant: 'short_hair',
        coat: 'short_hair',
        shoulderH: 0.25,
        hipH: 0.256,
        bodyLen: 0.30,
        chestDepth: 0.104,
        chestW: 0.092,
        waistW: 0.072,
        pelvisW: 0.086,
        neckLen: 0.068,
        headR: 0.050,
        muzzleLen: 0.022,
        muzzleW: 0.026,
        earStyle: 'pointed',
        earH: 0.044,
        tailLen: 0.28,
        tailRadius: 0.014,
        tailCarriage: 0.36,
        pawR: 0.017,
        pawH: 0.014,
        pawLen: 0.030,
        legRadius: 0.016,
      }),
      tabby: freezeVariant({
        species: 'cat',
        variant: 'tabby',
        coat: 'tabby',
        shoulderH: 0.25,
        hipH: 0.256,
        bodyLen: 0.30,
        chestDepth: 0.108,
        chestW: 0.096,
        waistW: 0.076,
        pelvisW: 0.090,
        neckLen: 0.068,
        headR: 0.051,
        muzzleLen: 0.022,
        muzzleW: 0.027,
        earStyle: 'pointed',
        earH: 0.044,
        tailLen: 0.28,
        tailRadius: 0.015,
        tailCarriage: 0.34,
        pawR: 0.018,
        pawH: 0.014,
        pawLen: 0.030,
        legRadius: 0.017,
      }),
      tuxedo: freezeVariant({
        species: 'cat',
        variant: 'tuxedo',
        coat: 'tuxedo',
        shoulderH: 0.25,
        hipH: 0.256,
        bodyLen: 0.30,
        chestDepth: 0.105,
        chestW: 0.094,
        waistW: 0.074,
        pelvisW: 0.088,
        neckLen: 0.068,
        headR: 0.050,
        muzzleLen: 0.022,
        muzzleW: 0.026,
        earStyle: 'pointed',
        earH: 0.044,
        tailLen: 0.28,
        tailRadius: 0.014,
        tailCarriage: 0.38,
        pawR: 0.017,
        pawH: 0.014,
        pawLen: 0.030,
        legRadius: 0.016,
      }),
      ginger: freezeVariant({
        species: 'cat',
        variant: 'ginger',
        coat: 'ginger',
        shoulderH: 0.25,
        hipH: 0.256,
        bodyLen: 0.30,
        chestDepth: 0.108,
        chestW: 0.096,
        waistW: 0.078,
        pelvisW: 0.090,
        neckLen: 0.068,
        headR: 0.052,
        muzzleLen: 0.023,
        muzzleW: 0.028,
        earStyle: 'pointed',
        earH: 0.044,
        tailLen: 0.28,
        tailRadius: 0.015,
        tailCarriage: 0.32,
        pawR: 0.018,
        pawH: 0.014,
        pawLen: 0.031,
        legRadius: 0.017,
      }),
    }),
  }),
  dog: Object.freeze({
    species: 'dog',
    defaultVariant: 'retriever',
    gazeStabilize: 0.65,
    breathHz: 0.34,
    walkSpeed: 0.92,
    trotSpeed: 1.88,
    variants: Object.freeze({
      terrier: freezeVariant({
        species: 'dog',
        variant: 'terrier',
        coat: 'terrier_wheat',
        shoulderH: 0.34,
        hipH: 0.336,
        bodyLen: 0.38,
        chestDepth: 0.142,
        chestW: 0.130,
        waistW: 0.102,
        pelvisW: 0.118,
        neckLen: 0.088,
        headR: 0.062,
        muzzleLen: 0.054,
        muzzleW: 0.038,
        earStyle: 'perky_fold',
        earH: 0.058,
        tailLen: 0.18,
        tailRadius: 0.019,
        tailCarriage: 0.68,
        pawR: 0.023,
        pawH: 0.018,
        pawLen: 0.040,
        legRadius: 0.022,
      }),
      retriever: freezeVariant({
        species: 'dog',
        variant: 'retriever',
        coat: 'retriever_gold',
        shoulderH: 0.54,
        hipH: 0.528,
        bodyLen: 0.62,
        chestDepth: 0.220,
        chestW: 0.204,
        waistW: 0.160,
        pelvisW: 0.180,
        neckLen: 0.146,
        headR: 0.086,
        muzzleLen: 0.086,
        muzzleW: 0.054,
        earStyle: 'drop',
        earH: 0.104,
        tailLen: 0.38,
        tailRadius: 0.028,
        tailCarriage: 0.22,
        pawR: 0.034,
        pawH: 0.026,
        pawLen: 0.060,
        legRadius: 0.032,
      }),
      hound: freezeVariant({
        species: 'dog',
        variant: 'hound',
        coat: 'hound_umber',
        shoulderH: 0.50,
        hipH: 0.494,
        bodyLen: 0.58,
        chestDepth: 0.204,
        chestW: 0.166,
        waistW: 0.124,
        pelvisW: 0.152,
        neckLen: 0.148,
        headR: 0.076,
        muzzleLen: 0.096,
        muzzleW: 0.042,
        earStyle: 'long_drop',
        earH: 0.132,
        tailLen: 0.35,
        tailRadius: 0.020,
        tailCarriage: 0.18,
        pawR: 0.030,
        pawH: 0.024,
        pawLen: 0.056,
        legRadius: 0.027,
      }),
      shepherd: freezeVariant({
        species: 'dog',
        variant: 'shepherd',
        coat: 'shepherd_sable',
        shoulderH: 0.58,
        hipH: 0.548,
        bodyLen: 0.66,
        chestDepth: 0.228,
        chestW: 0.206,
        waistW: 0.158,
        pelvisW: 0.182,
        neckLen: 0.158,
        headR: 0.086,
        muzzleLen: 0.098,
        muzzleW: 0.048,
        earStyle: 'erect',
        earH: 0.106,
        tailLen: 0.42,
        tailRadius: 0.030,
        tailCarriage: 0.06,
        pawR: 0.036,
        pawH: 0.028,
        pawLen: 0.064,
        legRadius: 0.034,
      }),
    }),
  }),
});

// ── Coat Materials ──────────────────────────────────────────────────────────

function resolveCoatSwatch(coatOpt, fallbackKey) {
  if (!coatOpt) return PET_COAT_SWATCHES[fallbackKey] || PET_COAT_SWATCHES.tabby;
  if (typeof coatOpt === 'string') {
    if (Object.hasOwn(PET_COAT_SWATCHES, coatOpt)) return PET_COAT_SWATCHES[coatOpt];
    if (/^#[0-9a-fA-F]{6}$/.test(coatOpt)) {
      return { color: coatOpt, secondary: coatOpt, nose: '#2A2422', roughness: 0.86, pattern: 'solid' };
    }
    throw new RangeError(`createPet: unknown coat swatch "${coatOpt}"`);
  }
  if (typeof coatOpt === 'object' && typeof coatOpt.color === 'string') {
    return {
      color: coatOpt.color,
      secondary: coatOpt.secondary || coatOpt.color,
      nose: coatOpt.nose || '#2A2422',
      roughness: Number.isFinite(coatOpt.roughness) ? coatOpt.roughness : 0.86,
      pattern: coatOpt.pattern || 'solid',
    };
  }
  throw new RangeError('createPet: invalid coat option');
}

function buildCoatMaterials(K, swatchSpec, tag) {
  const feline = tag.startsWith('cat.');
  const map = feline ? null : K.tex?.woolTwill || null;
  const make = (hex, rough, label) => {
    const m = feline ? catFur(hex,rough) : map
      ? K.mapped(map, rough, 0.01, { color: hex })
      : K.mat(hex, rough, 0.01);
    m.name = `pet.${tag}.${label}`;
    return m;
  };
  return {
    primary: make(swatchSpec.color, swatchSpec.roughness, 'coat'),
    secondary: make(swatchSpec.secondary, swatchSpec.roughness + 0.02, 'accent'),
    nose: K.mat(swatchSpec.nose, 0.44, 0.03),
  };
}

// ── Watertight Sculptural Geometry Builders ─────────────────────────────────

function buildTorsoLathe(K, parent, mat, len, rx, ry, backTaper = 0.72, frontTaper = 0.76, segs = 18) {
  const half = len * 0.5;
  const o = K.lathe(
    parent,
    mat,
    [
      [0, -half],
      [0.48 * backTaper, -half * 0.94],
      [0.86 * backTaper, -half * 0.72],
      [0.98, -half * 0.24],
      [1.0, half * 0.10],
      [0.92 * frontTaper, half * 0.68],
      [0.52 * frontTaper, half * 0.94],
      [0, half],
    ],
    0,
    0,
    0,
    segs,
  );
  o.rotation.x = pi / 2;
  o.scale.set(rx, 1, ry);
  return o;
}

function buildLimbSegment(K, parent, mat, rTop, rBot, segs = 12) {
  return K.lathe(
    parent,
    mat,
    [
      [0, -0.5],
      [rTop * 0.84, -0.492],
      [rTop * 1.02, -0.32],
      [lerp(rTop, rBot, 0.45), 0.0],
      [rBot * 1.02, 0.34],
      [rBot * 0.84, 0.492],
      [0, 0.5],
    ],
    0,
    0,
    0,
    segs,
  );
}

/**
 * Watertight sculpted paw whose bottom pad sits strictly at `y = -pawH` in `end` space
 * so `end.position.y = pawH` guarantees exact `y = 0.000000` floor contact.
 */
function buildPawMesh(K, parent, mat, pawR, pawH, pawLen, name) {
  const bSize = Math.min(0.0035, pawH * 0.25);
  const bThick = Math.min(0.0045, pawR * 0.32);
  const width = Math.max(0.012, pawR * 2.0 - 2 * bThick);
  const s = new T.Shape();
  const zBack = -pawLen * 0.38 + bSize;
  const zFront = pawLen * 0.62 - bSize;
  const yBot = -pawH + bSize;
  const yTop = Math.max(yBot + 0.003, pawH * 0.35 - bSize);
  s.moveTo(zBack, yBot);
  s.lineTo(zFront - bSize, yBot);
  s.quadraticCurveTo(zFront + bSize * 0.4, yBot + (yTop - yBot) * 0.35, zFront - pawLen * 0.12, yTop * 0.65);
  s.quadraticCurveTo(0, yTop * 1.15, zBack + pawLen * 0.08, yTop);
  s.quadraticCurveTo(zBack - bSize * 0.3, (yBot + yTop) * 0.5, zBack, yBot);
  s.closePath();

  const geo = new T.ExtrudeGeometry(s, {
    depth: width,
    bevelEnabled: true,
    bevelSize: bSize,
    bevelThickness: bThick,
    bevelSegments: 3,
    curveSegments: 10,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-pi * 0.5);
  geo.computeBoundingBox();
  geo.translate(0, -pawH - geo.boundingBox.min.y, 0);
  geo.computeVertexNormals();
  K.ensureOutward(geo);
  const m = K.solid(K.mesh(parent, geo, mat));
  m.name = name;
  return m;
}

function buildEar(K, head, mat, accentMat, spec, side, name) {
  const { headR, earStyle, earH } = spec;
  const ear = K.dynamic(
    head,
    `${name}.ear${side > 0 ? 'L' : 'R'}`,
    side * headR * (earStyle === 'drop' || earStyle === 'long_drop' ? 0.78 : 0.56),
    headR * (earStyle === 'drop' || earStyle === 'long_drop' ? 0.44 : 0.72),
    -headR * 0.14,
  );
  ear.rotation.order = 'YXZ';

  if (earStyle === 'pointed' || earStyle === 'erect') {
    const rBase = earH * (earStyle === 'erect' ? 0.34 : 0.38);
    const cone = K.lathe(
      ear,
      mat,
      [
        [0, -0.004],
        [rBase * 0.85, 0.0],
        [rBase, earH * 0.18],
        [rBase * 0.74, earH * 0.58],
        [rBase * 0.32, earH * 0.90],
        [0, earH],
      ],
      0,
      0,
      0,
      12,
    );
    cone.scale.set(0.82, 1, 0.54);
    cone.rotation.set(0.14, side * 0.18, -side * (earStyle === 'erect' ? 0.12 : 0.22));
    cone.name = `${ear.name}.pinna`;
  } else if (earStyle === 'perky_fold') {
    const rBase = earH * 0.34;
    const base = K.lathe(
      ear,
      mat,
      [
        [0, -0.004],
        [rBase * 0.9, 0.0],
        [rBase * 0.95, earH * 0.38],
        [rBase * 0.65, earH * 0.66],
        [0, earH * 0.70],
      ],
      0,
      0,
      0,
      12,
    );
    base.scale.set(0.85, 1, 0.46);
    base.rotation.set(0.10, side * 0.16, -side * 0.24);
    base.name = `${ear.name}.base`;

    const tip = K.egg(
      ear,
      accentMat,
      side * earH * 0.18,
      earH * 0.58,
      earH * 0.22,
      rBase * 0.72,
      earH * 0.26,
      rBase * 0.38,
      10,
    );
    tip.rotation.set(0.75, side * 0.18, -side * 0.32);
    tip.name = `${ear.name}.fold`;
  } else {
    // 'drop' (retriever) or 'long_drop' (hound)
    const w = earH * (earStyle === 'long_drop' ? 0.30 : 0.40);
    const flap = K.lathe(
      ear,
      accentMat,
      [
        [0, 0.006],
        [w * 0.75, -earH * 0.06],
        [w, -earH * 0.42],
        [w * 0.88, -earH * 0.82],
        [w * 0.52, -earH * 0.96],
        [0, -earH],
      ],
      side * headR * 0.14,
      0,
      0,
      12,
    );
    flap.scale.set(0.36, 1, 0.92);
    flap.rotation.set(0.06, side * 0.08, side * 0.16);
    flap.name = `${ear.name}.flap`;
  }

  return ear;
}

// Pigment follows the surface through head and tail articulation.
function coatPigment(mesh, primary, accent, weight) {
  const pos = mesh.geometry.attributes.position;
  const colors = new T.Float32BufferAttribute(new Float32Array(pos.count * 3), 3);
  const c = new T.Color();
  for (let i = 0; i < pos.count; i++) {
    c.copy(primary.color).lerp(accent.color, weight(pos.getX(i), pos.getY(i), pos.getZ(i)));
    colors.setXYZ(i, c.r, c.g, c.b);
  }
  mesh.geometry.setAttribute('color', colors);
  mesh.material = primary.clone();
  mesh.material.color.set(0xffffff);
  mesh.material.vertexColors = true;
}

function catEars(spec,mats,skull,ears,van) {
  if (van) {
    const r=spec.headR;
    coatPigment(skull,mats.primary,mats.secondary,(x,y,z)=>
      glide(.06,.22,Math.abs(x/r+.05))*glide(.18,.38,(y-.26*z+.09*x)/r));
  }
  for (const ear of ears) {
    ear.position.y*=.86;
    ear.position.x*=1.03;
    const shell=ear.children[0];
    shell.scale.set(1.21,.93,.65);
    if(van)shell.material=mats.secondary;
  }
}

function catTail(K, node, spec, mats, index, van) {
  const length = spec.tailLen / 3, r = spec.tailRadius;
  const plush = spec.fur === 'plush';
  const profile = [[0, -r*0.69]];
  for (let j = 0; j <= 12; j++) {
    const u = j/12, s = (index+u)/3;
    const width = plush ? 1 - 0.24*s :
      0.62 + 0.4*Math.sin(pi*s) + 0.035*Math.sin(12*pi*s);
    profile.push([r*width, length*u]);
  }
  profile.push([r*(plush ? 0.54 : 0.36), length+r*0.45], [0, length+r*0.73]);
  const tail = K.lathe(node, mats.primary, profile, 0, 0, 0, 16);
  if (!plush) tail.scale.z = 1.17;
  if (spec.variant==='tabby'||spec.variant==='ginger') {
    const dark=spec.variant==='ginger'?K.mat('#9D4A1D'):mats.secondary;
    coatPigment(tail,mats.primary,dark,(x,y,z)=>Math.max(
      glide(.18,.91,Math.cos(4*tau*y/length*.5+.56*x/r+.13*z/r)),
      index===2?glide(.65,.89,y/length):0));
  }
  if (van) {
    const ring = K.mat('#854326', 0.85);
    coatPigment(tail, mats.secondary, ring, (x,y,z) =>
      glide(-0.2, 0.85, Math.cos(4*pi*y/length + 0.53*x/r + 0.18*z/r)));
  }
  return tail;
}

// ── Leg & Spine Kinematic Metrics ───────────────────────────────────────────

// The seated chord shortens as the spine flexes between the two control joints.
const spineChord=(spec,pitch)=>spec.species==='cat' ? 1-.245*glide(.18,1.11,-pitch) : 1;

function computeMetrics(spec, scale) {
  const pelvisY = spec.hipH - spec.chestDepth * 0.34;
  const thoracicY = spec.shoulderH - spec.chestDepth * 0.34;
  const hipX = spec.pelvisW * 0.44;
  const shoulderX = spec.chestW * 0.46;
  const hipSocketLocalY = -spec.chestDepth * 0.14;
  const shoulderSocketLocalY = -spec.chestDepth * 0.22;
  const hipSocketY = pelvisY + hipSocketLocalY;
  const shoulderSocketY = thoracicY + shoulderSocketLocalY;
  const hHind = Math.max(0.06, hipSocketY - spec.pawH);
  const hFore = Math.max(0.06, shoulderSocketY - spec.pawH);

  // Digitigrade hind-leg pantograph: L_eff1 = L1 + L3 = 0.64*hHind, L_eff2 = L2 = 0.60*hHind
  // -> |L_eff1 - L_eff2| = 0.04*hHind (folds tightly in sit/sleep with zero clamping!)
  const femur = 0.40 * hHind;
  const tibia = 0.60 * hHind;
  const metatarsus = 0.24 * hHind;
  const hindEff1 = femur + metatarsus;
  const hindEff2 = tibia;

  // Foreleg 2-bone IK: humerus + radius
  const humerus = 0.60 * hFore;
  const radius = 0.64 * hFore;

  const lumbarZ = spec.bodyLen * 0.38;
  const thoracicZ = spec.bodyLen * 0.62;
  const thoracicDY = thoracicY - pelvisY;
  const neckOffsetY = spec.chestDepth * (spec.species==='cat' ? .099 : .18);
  const neckOffsetZ = spec.bodyLen * (spec.species==='cat' ? .117 : .18);
  const headOffsetY = spec.neckLen * 0.62;
  const headOffsetZ = spec.neckLen * 0.78;
  const petZoneOffsetY = spec.chestDepth * 0.34 + 0.014;
  const petZoneOffsetZ = spec.bodyLen * 0.06;
  const tailSegLen = spec.tailLen / 3;
  const tailRootY = spec.chestDepth * 0.20;
  const tailRootZ = -spec.bodyLen * 0.16;

  return Object.freeze({
    scale,
    species: spec.species,
    variant: spec.variant,
    shoulderH: spec.shoulderH * scale,
    hipH: spec.hipH * scale,
    bodyLen: spec.bodyLen * scale,
    chestDepth: spec.chestDepth * scale,
    chestW: spec.chestW * scale,
    waistW: spec.waistW * scale,
    pelvisW: spec.pelvisW * scale,
    headR: spec.headR * scale,
    tailLen: spec.tailLen * scale,
    pawH: spec.pawH * scale,
    pawR: spec.pawR * scale,
    pawLen: spec.pawLen * scale,
    hipX: hipX * scale,
    shoulderX: shoulderX * scale,
    legReach: Math.min(hindEff1 + hindEff2, humerus + radius) * 0.992 * scale,
    hindReach: (hindEff1 + hindEff2) * 0.992 * scale,
    foreReach: (humerus + radius) * 0.992 * scale,
    // Unscaled body-frame metrics
    raw: Object.freeze({
      pelvisY,
      thoracicY,
      hipX,
      shoulderX,
      hipSocketLocalY,
      shoulderSocketLocalY,
      hipSocketY,
      shoulderSocketY,
      hHind,
      hFore,
      femur,
      tibia,
      metatarsus,
      hindEff1,
      hindEff2,
      humerus,
      radius,
      lumbarZ,
      thoracicZ,
      thoracicDY,
      neckOffsetY,
      neckOffsetZ,
      headOffsetY,
      headOffsetZ,
      petZoneOffsetY,
      petZoneOffsetZ,
      tailSegLen,
      tailRootY,
      tailRootZ,
    }),
  });
}

// ── Rig Factory: createPet / createCat / createDog ──────────────────────────

/**
 * Builds a watertight sculptural quadruped companion rig (`cat` or `dog`).
 *
 * @param {object} K - Atelier instance from `createAtelier`
 * @param {object} parent - Parent Three.js Object3D
 * @param {object} [opts] - `{ species = 'dog', variant, scale = 1, coat, name, x = 0, y = 0, z = 0, yaw = 0 }`
 */
export function createPet(K, parent, opts = {}) {
  const species = opts.species ?? 'dog';
  if (typeof species !== 'string' || !Object.hasOwn(PET_SPECIES, species)) {
    throw new RangeError(`createPet: unknown species "${species}" (expected "cat" or "dog")`);
  }
  const speciesDef = PET_SPECIES[species];
  const variant = opts.variant ?? speciesDef.defaultVariant;
  if (typeof variant !== 'string' || !Object.hasOwn(speciesDef.variants, variant)) {
    throw new RangeError(
      `createPet: unknown variant "${variant}" for species "${species}" (expected one of ${Object.keys(speciesDef.variants).join(', ')})`,
    );
  }
  const scale = opts.scale ?? 1;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`createPet: scale must be a finite positive number, got ${scale}`);
  }
  const x0 = opts.x ?? 0;
  const y0 = opts.y ?? 0;
  const z0 = opts.z ?? 0;
  const yaw0 = opts.yaw ?? 0;
  if (![x0, y0, z0, yaw0].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new RangeError('createPet: x, y, z, yaw must be finite numbers');
  }

  const spec = speciesDef.variants[variant];
  const swatchSpec = resolveCoatSwatch(opts.coat, spec.coat);
  const name = uid(species === 'cat' ? 'Cat' : 'Dog', opts.name);
  const dims = computeMetrics(spec, scale);
  const raw = dims.raw;
  const mats = buildCoatMaterials(K, swatchSpec, `${species}.${variant}`);

  // All validation succeeded — now create & attach to parent!
  const root = K.dynamic(parent, name, x0, y0, z0);
  root.rotation.y = yaw0;
  root.userData.nxPet = true;

  const body = K.anchor(root, `${name}.body`);
  body.scale.setScalar(scale);

  // ── Articulated Spine Hierarchy: pelvis -> lumbar -> thoracic -> neck -> head ─
  const pelvis = K.dynamic(body, `${name}.pelvis`, 0, raw.pelvisY, -spec.bodyLen * 0.5);
  pelvis.rotation.order = 'YXZ';

  const lumbar = K.dynamic(pelvis, `${name}.lumbar`, 0, 0, raw.lumbarZ);
  lumbar.rotation.order = 'YXZ';

  const thoracic = K.dynamic(lumbar, `${name}.thoracic`, 0, raw.thoracicDY, raw.thoracicZ);
  thoracic.rotation.order = 'YXZ';

  const neck = K.dynamic(thoracic, `${name}.neck`, 0, raw.neckOffsetY, raw.neckOffsetZ);
  neck.rotation.order = 'YXZ';

  const head = K.dynamic(neck, `${name}.head`, 0, raw.headOffsetY, raw.headOffsetZ);
  head.rotation.order = 'YXZ';

  const feline = species === 'cat';
  let thoracicMesh, thoracicBaseScale;
  if (!feline) {
    // Sculpted overlapping closed-manifold torso segments
    const pelvisMesh = buildTorsoLathe(
      K,
      pelvis,
      swatchSpec.pattern === 'saddle' ? mats.secondary : mats.primary,
      spec.bodyLen * 0.54,
      spec.pelvisW * 0.50,
      spec.chestDepth * 0.44,
      0.82,
      0.86,
      18,
    );
    pelvisMesh.position.set(0, -spec.chestDepth * 0.08, spec.bodyLen * 0.12);
    pelvisMesh.name = `${name}.pelvisMesh`;

    const lumbarMesh = buildTorsoLathe(
      K,
      lumbar,
      swatchSpec.pattern === 'saddle' ? mats.secondary : mats.primary,
      spec.bodyLen * 0.58,
      spec.waistW * 0.52,
      spec.chestDepth * 0.42,
      0.88,
      0.92,
      18,
    );
    lumbarMesh.position.set(0, -spec.chestDepth * 0.10, spec.bodyLen * 0.24);
    lumbarMesh.name = `${name}.lumbarMesh`;

    thoracicMesh = buildTorsoLathe(
      K,
      thoracic,
      mats.primary,
      spec.bodyLen * 0.56,
      spec.chestW * 0.50,
      spec.chestDepth * 0.50,
      0.84,
      0.78,
      20,
    );
    thoracicMesh.position.set(0, -spec.chestDepth * 0.16, -spec.bodyLen * 0.04);
    thoracicMesh.name = `${name}.thoracicMesh`;
    thoracicBaseScale = thoracicMesh.scale.clone();

    if (swatchSpec.pattern === 'tuxedo') {
      const bib = K.egg(
        thoracic,
        mats.secondary,
        0,
        -spec.chestDepth * 0.20,
        spec.bodyLen * 0.16,
        spec.chestW * 0.34,
        spec.chestDepth * 0.34,
        spec.bodyLen * 0.12,
        14,
      );
      bib.name = `${name}.chestBib`;
    } else if (swatchSpec.pattern === 'tabby') {
      for (let sIdx = 0; sIdx < 3; sIdx++) {
        const zOff = (-0.12 + sIdx * 0.11) * spec.bodyLen;
        const stripe = K.egg(
          thoracic,
          mats.secondary,
          0,
          spec.chestDepth * 0.10,
          zOff,
          spec.chestW * 0.46,
          spec.chestDepth * 0.22,
          spec.bodyLen * 0.036,
          12,
        );
        stripe.name = `${name}.stripe.${sIdx}`;
      }
    }
  }

  // Sculpted neck
  const neckMesh = K.lathe(
    neck,
    mats.primary,
    [
      [0, -0.012],
      [spec.headR * 0.72, 0.0],
      [spec.headR * 0.68, spec.neckLen * 0.5],
      [spec.headR * 0.60, spec.neckLen * 0.96],
      [0, spec.neckLen * 1.04],
    ],
    0,
    0,
    0,
    14,
  );
  neckMesh.rotation.x = Math.atan2(raw.headOffsetZ, raw.headOffsetY);
  neckMesh.name = `${name}.neckMesh`;

  // Sculpted head + species-distinct muzzle + nose + ears
  const skull = K.egg(
    head,
    mats.primary,
    0,
    0,
    0,
    spec.headR * 0.96,
    spec.headR * 0.90,
    spec.headR * 1.04,
    feline ? 36 : 18,
  );
  skull.name = `${name}.skull`;

  const muzzleMat = swatchSpec.pattern === 'tuxedo' ? mats.secondary : mats.primary;
  const muzzle = buildTorsoLathe(
    K,
    head,
    muzzleMat,
    spec.muzzleLen * 1.35,
    spec.muzzleW * 0.56,
    spec.muzzleW * (species === 'cat' ? 0.46 : 0.52),
    0.96,
    variant === 'terrier' ? 0.88 : variant === 'hound' ? 0.64 : 0.72,
    14,
  );
  muzzle.position.set(0, -spec.headR * 0.18, spec.headR * 0.78 + spec.muzzleLen * 0.36);
  muzzle.name = `${name}.muzzle`;

  const nose = K.egg(
    head,
    mats.nose,
    0,
    -spec.headR * 0.08,
    spec.headR * 0.92 + spec.muzzleLen * 0.88,
    spec.muzzleW * 0.24,
    spec.muzzleW * 0.18,
    spec.muzzleW * 0.20,
    10,
  );
  nose.name = `${name}.nose`;

  const earR = buildEar(K, head, mats.primary, mats.secondary, spec, -1, name);
  const earL = buildEar(K, head, mats.primary, mats.secondary, spec, 1, name);
  const van = swatchSpec.pattern === 'van';
  if (feline) catEars(spec,mats,skull,[earR,earL],van);
  tagHead(head, { id: `${name}.head`, radius: spec.headR * scale });

  // Named anchors (`petZone` on dorsal withers crest, `crown` on head top)
  const petZone = K.anchor(thoracic, `${name}.petZone`, 0, raw.petZoneOffsetY, raw.petZoneOffsetZ);
  const crown = K.anchor(head, `${name}.crown`, 0, spec.headR * 0.96, 0);

  // ── 3-Segment Articulated Tail (`tail0 -> tail1 -> tail2`) ────────────────
  const tail0 = K.dynamic(pelvis, `${name}.tail0`, 0, raw.tailRootY, raw.tailRootZ);
  tail0.rotation.order = 'YXZ';
  const tail1 = K.dynamic(tail0, `${name}.tail1`, 0, 0, -raw.tailSegLen);
  tail1.rotation.order = 'YXZ';
  const tail2 = K.dynamic(tail1, `${name}.tail2`, 0, 0, -raw.tailSegLen);
  tail2.rotation.order = 'YXZ';
  const tailNodes = [tail0, tail1, tail2];
  const tailRadii = [
    [spec.tailRadius * 1.05, spec.tailRadius * 0.92],
    [spec.tailRadius * 0.90, spec.tailRadius * 0.72],
    [spec.tailRadius * 0.70, spec.tailRadius * 0.38],
  ];
  for (let ti = 0; ti < 3; ti++) {
    const [r0, r1] = tailRadii[ti];
    const segMat = ti === 2 && swatchSpec.pattern === 'tuxedo' ? mats.secondary : mats.primary;
    const seg = feline ? catTail(K, tailNodes[ti], spec, mats, ti, van) : K.lathe(
      tailNodes[ti],
      segMat,
      [
        [0, -0.004],
        [r0 * 0.85, 0],
        [r0, raw.tailSegLen * 0.25],
        [lerp(r0, r1, 0.5), raw.tailSegLen * 0.62],
        [r1 * 0.88, raw.tailSegLen * 0.94],
        [0, raw.tailSegLen + 0.004],
      ],
      0,
      0,
      0,
      10,
    );
    // Point along -Z in tailNode-local space (rotateX(-pi/2) maps +Y -> -Z).
    seg.rotation.x = -pi / 2;
    seg.name = `${name}.tailSeg${ti}`;
  }

  // ── 4 Articulated Legs (0:RH, 1:LH, 2:RF, 3:LF) ───────────────────────────
  const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
  const legDefs = [
    { index: 0, label: 'RH', side: -1, isFore: false },
    { index: 1, label: 'LH', side: 1, isFore: false },
    { index: 2, label: 'RF', side: -1, isFore: true },
    { index: 3, label: 'LF', side: 1, isFore: true },
  ];

  const pawMat = swatchSpec.pattern === 'tuxedo' ? mats.secondary : mats.primary;
  const legs = legDefs.map(({ index, label, side, isFore }) => {
    const start = K.anchor(
      isFore ? thoracic : pelvis,
      `${name}.${label}.socket`,
      side * (isFore ? raw.shoulderX : raw.hipX),
      isFore ? raw.shoulderSocketLocalY : raw.hipSocketLocalY,
      0,
    );

    const rLeg = spec.legRadius;
    const upper = buildLimbSegment(K, body, mats.primary, rLeg * (isFore ? 1.24 : 1.48), rLeg * (isFore ? 0.94 : 1.06), 12);
    const lower = buildLimbSegment(K, body, mats.primary, rLeg * 0.94, rLeg * 0.72, 12);
    const meta = isFore
      ? null
      : buildLimbSegment(K, body, pawMat, rLeg * 0.74, rLeg * 0.64, 10);

    const hipBall = K.egg(body, mats.primary, 0, 0, 0, rLeg * 1.18, rLeg * 1.18, rLeg * 1.18, 10);
    const midBall = K.egg(body, mats.primary, 0, 0, 0, rLeg * 0.94, rLeg * 0.94, rLeg * 0.94, 10);
    const hockBall = isFore
      ? null
      : K.egg(body, mats.primary, 0, 0, 0, rLeg * 0.74, rLeg * 0.74, rLeg * 0.74, 10);

    const end = K.dynamic(body, `${name}.${label}.ankle`);
    end.rotation.order = 'YXZ';
    const pawMesh = buildPawMesh(K, end, pawMat, spec.pawR, spec.pawH, spec.pawLen, `${name}.${label}.paw`);

    upper.name = `${name}.${label}.upper`;
    lower.name = `${name}.${label}.lower`;
    hipBall.name = `${name}.${label}.socketBall`;
    midBall.name = `${name}.${label}.midBall`;
    if (meta) meta.name = `${name}.${label}.metatarsus`;
    if (hockBall) hockBall.name = `${name}.${label}.hockBall`;

    // Pre-allocated zero-GC scratch buffers per leg
    const origin = V();
    const kneeV = V();
    const hockV = V();
    const effV = V();
    const _dirV = V();
    const _poleV = V();
    const _upV = V();
    const _acrossV = V();
    const _oArr = [0, 0, 0];
    const _tArr = [0, 0, 0];
    const _refArr = [0, 0, 1];
    const _ikOut = {
      mid: [0, 0, 0],
      end: [0, 0, 0],
      upperDir: [0, 0, 0],
      lowerDir: [0, 0, 0],
      bendDir: [0, 0, 0],
      rawDist: 0,
      effDist: 0,
      upperAngle: 0,
      hingeAngle: 0,
      softClamped: false,
    };

    const leg = {
      index,
      label,
      side,
      isFore,
      start,
      upper,
      lower,
      meta,
      hipBall,
      midBall,
      hockBall,
      end,
      pawMesh,
      // Body-local solved joints
      origin,
      knee: kneeV,
      elbow: kneeV,
      hock: hockV,
      eff: effV,
      residual: 0,
      softClamped: false,
    };

    leg.solve = (targetBody, yawLocal, stifleFlare = 0) => {
      start.getWorldPosition(origin);
      body.worldToLocal(origin);

      _oArr[0] = origin.x;
      _oArr[1] = origin.y;
      _oArr[2] = origin.z;
      _tArr[0] = targetBody.x;
      _tArr[1] = targetBody.y;
      _tArr[2] = targetBody.z;

      const sY = Math.sin(yawLocal);
      const cY = Math.cos(yawLocal);

      if (isFore) {
        // A paw reaching up to the cheek folds back on itself. Keep the
        // elbow low and outside the ribcage as the wrist rises past it.
        const fold = feline ? glide(.31,.86,targetBody.y/spec.shoulderH) : 0;
        const lx = side * (.04 + .56*fold);
        const lz = -1 + 1.12*fold;
        _refArr[0] = lx * cY + lz * sY;
        _refArr[1] = -fold;
        _refArr[2] = -lx * sY + lz * cY;
        const softZone = 0.002 * (raw.humerus + raw.radius);
        solve2BoneSoftIK(_oArr, _tArr, raw.humerus, raw.radius, 0, { limbType: 'leg', refVector: _refArr, softZone }, _ikOut);

        kneeV.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2]);
        effV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2]);

        // Analytical elbow-floor circle clamp: preserves exact humerus & radius lengths while keeping elbow >= floor
        const minElbowY = spec.legRadius * 1.12;
        if (kneeV.y < minElbowY) {
          _dirV.subVectors(effV, origin);
          const len = Math.max(1e-5, _dirV.length());
          _dirV.divideScalar(len);
          const along = (raw.humerus * raw.humerus - raw.radius * raw.radius + len * len) / (2 * len);
          const rad = Math.sqrt(Math.max(0, raw.humerus * raw.humerus - along * along));
          _upV.set(0, 1, 0).addScaledVector(_dirV, -_dirV.y);
          const spanU = _upV.length();
          if (rad > 1e-4 && spanU > 0.05) {
            _upV.divideScalar(spanU);
            _acrossV.crossVectors(_dirV, _upV).normalize();
            const needDot = clamp((minElbowY - origin.y - along * _dirV.y) / (rad * spanU), -1, 0.995);
            const curBack = _acrossV.x * _refArr[0] + _acrossV.y * _refArr[1] + _acrossV.z * _refArr[2];
            const turn = curBack >= 0 ? 1 : -1;
            _poleV
              .copy(_upV)
              .multiplyScalar(needDot)
              .addScaledVector(_acrossV, turn * Math.sqrt(Math.max(0, 1 - needDot * needDot)));
            kneeV.copy(origin).addScaledVector(_dirV, along).addScaledVector(_poleV, rad);
          }
        }

        hockV.copy(effV);
        leg.residual = Math.abs(_ikOut.rawDist - _ikOut.effDist);
        leg.softClamped = _ikOut.softClamped;

        K.span(upper, origin, kneeV);
        K.span(lower, kneeV, effV);
        hipBall.position.copy(origin);
        midBall.position.copy(kneeV);
        end.position.copy(effV);
      } else {
        // Digitigrade hind-leg pantograph 2-bone IK `(L1 + L3, L2)`:
        // Metatarsus (L3) stays strictly parallel to femur (L1).
        // Knee/stifle points FORWARD (+Z) with optional lateral flare during sit;
        // hock points BACK (-Z).
        const lx = side * Math.max(0.02, stifleFlare);
        const lz = 1.0;
        _refArr[0] = lx * cY + lz * sY;
        _refArr[1] = 0;
        _refArr[2] = -lx * sY + lz * cY;
        const softZone = 0.002 * (raw.hindEff1 + raw.hindEff2);
        solve2BoneSoftIK(_oArr, _tArr, raw.hindEff1, raw.hindEff2, 0, { limbType: 'leg', refVector: _refArr, softZone }, _ikOut);

        let ux = _ikOut.upperDir[0];
        let uy = _ikOut.upperDir[1];
        let uz = _ikOut.upperDir[2];
        effV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2]);
        kneeV.set(origin.x + raw.femur * ux, origin.y + raw.femur * uy, origin.z + raw.femur * uz);
        hockV.set(effV.x - raw.metatarsus * ux, effV.y - raw.metatarsus * uy, effV.z - raw.metatarsus * uz);

        // Keep hock strictly above floor during extreme crouched/curled poses by rotating bend plane laterally
        const minHockY = spec.legRadius * 0.85;
        if (hockV.y < minHockY) {
          _dirV.subVectors(effV, origin);
          const len = Math.max(1e-5, _dirV.length());
          _dirV.divideScalar(len);
          const L1e = raw.hindEff1;
          const L2e = raw.hindEff2;
          const along = (L1e * L1e - L2e * L2e + len * len) / (2 * len);
          const rad = Math.sqrt(Math.max(0, L1e * L1e - along * along));
          _upV.set(0, 1, 0).addScaledVector(_dirV, -_dirV.y);
          const spanU = _upV.length();
          if (rad > 1e-4 && spanU > 0.05) {
            _upV.divideScalar(spanU);
            _acrossV.crossVectors(_dirV, _upV).normalize();
            const maxUy = (effV.y - minHockY) / raw.metatarsus;
            const maxDot = clamp((maxUy * L1e - along * _dirV.y) / (rad * spanU), -0.995, 0.995);
            const curLat = _acrossV.x * _refArr[0] + _acrossV.y * _refArr[1] + _acrossV.z * _refArr[2];
            const turn = curLat >= 0 ? 1 : -1;
            _poleV
              .copy(_upV)
              .multiplyScalar(maxDot)
              .addScaledVector(_acrossV, turn * Math.sqrt(Math.max(0, 1 - maxDot * maxDot)));
            ux = (along * _dirV.x + rad * _poleV.x) / L1e;
            uy = (along * _dirV.y + rad * _poleV.y) / L1e;
            uz = (along * _dirV.z + rad * _poleV.z) / L1e;
            kneeV.set(origin.x + raw.femur * ux, origin.y + raw.femur * uy, origin.z + raw.femur * uz);
            hockV.set(effV.x - raw.metatarsus * ux, effV.y - raw.metatarsus * uy, effV.z - raw.metatarsus * uz);
          }
        }

        leg.residual = Math.abs(_ikOut.rawDist - _ikOut.effDist);
        leg.softClamped = _ikOut.softClamped;

        K.span(upper, origin, kneeV);
        K.span(lower, kneeV, hockV);
        K.span(meta, hockV, effV);
        hipBall.position.copy(origin);
        midBall.position.copy(kneeV);
        hockBall.position.copy(hockV);
        end.position.copy(effV);
      }
      return leg;
    };

    return leg;
  });

  // Retain the individual contact volumes for placement and for existing
  // callers using paw, muzzle and bone handles. Draw the continuous skin.
  if(feline)body.traverse(o=>{
    if(o.isMesh) {
      o.visible=false;
      o.userData.nxContactProxy=true;
    }
  });
  const mantle=feline ? catBody(K,body,spec,mats,swatchSpec.pattern,name,
    {pelvis,lumbar,head,tail:tailNodes,legs,ears:[earR,earL]}) : null;

  // Mark EVERY mesh under pet.root with `nxNoBake = true` so bakeStaticGroup skips all pet meshes!
  root.traverse((o) => {
    if (o.isMesh) o.userData.nxNoBake = true;
  });

  // ── Live State & Zero-GC `applyPose` ──────────────────────────────────────
  const state = {
    feet: [0, 1, 2, 3].map((idx) => ({
      index: idx,
      label: legDefs[idx].label,
      contact: V(),
      soleY: 0,
      soleWorldY: 0,
      planted: true,
      residual: 0,
      pitch: 0,
    })),
    petZone: V(),
    headCenter: V(),
  };

  const mLocal = new T.Matrix4();
  const mInv = new T.Matrix4();
  const mEndStage = new T.Matrix4();
  const mEndWorld = new T.Matrix4();
  const tmpA = V();
  const tmpB = V();
  const solePt = V();

  let lastPose = null;

  function applyPose(pose) {
    const r = pose.root;
    const b = pose.body;
    const sp = pose.spine;
    const nk = pose.neck;
    const hd = pose.head;

    root.position.set(r.x, r.y || 0, r.z);
    root.rotation.set(0, r.yaw || 0, 0);

    pelvis.position.set(
      (b.dx || 0) / scale,
      raw.pelvisY + (b.dy || 0) / scale,
      -spec.bodyLen * 0.5 + (b.dz || 0) / scale,
    );
    pelvis.rotation.set(b.pitch || 0, b.yaw || 0, b.roll || 0);

    const lum = sp?.lumbar || { pitch: 0, yaw: 0, roll: 0 };
    const tho = sp?.thoracic || { pitch: 0, yaw: 0, roll: 0 };
    const chord=spineChord(spec,pelvis.rotation.x);
    lumbar.position.z=raw.lumbarZ*chord;
    thoracic.position.z=raw.thoracicZ*chord;
    lumbar.rotation.set(lum.pitch || 0, lum.yaw || 0, lum.roll || 0);
    thoracic.rotation.set(tho.pitch || 0, tho.yaw || 0, tho.roll || 0);

    // Respiratory ribcage expansion (strictly positive scale)
    const exp = clamp(sp?.chestExpand || 0, -0.04, 0.08);
    if (!feline) thoracicMesh.scale.set(
      thoracicBaseScale.x * (1 + exp),
      thoracicBaseScale.y,
      thoracicBaseScale.z * (1 + exp * 1.15),
    );

    neck.rotation.set(nk?.pitch || 0, nk?.yaw || 0, nk?.roll || 0);
    head.rotation.set(hd?.pitch || 0, hd?.yaw || 0, hd?.roll || 0);

    const earLPose = pose.ears?.left;
    const earRPose = pose.ears?.right;
    earL.rotation.set(earLPose?.pitch || 0, earLPose?.yaw || 0, earLPose?.roll || 0);
    earR.rotation.set(earRPose?.pitch || 0, earRPose?.yaw || 0, earRPose?.roll || 0);

    const tailPose = pose.tail;
    for (let ti = 0; ti < 3; ti++) {
      const tp = tailPose?.[ti];
      tailNodes[ti].rotation.set(tp?.pitch || 0, tp?.yaw || 0, tp?.roll || 0);
    }

    root.updateMatrix();
    body.updateMatrix();
    mLocal.multiplyMatrices(root.matrix, body.matrix);
    mInv.copy(mLocal).invert();
    root.updateWorldMatrix(true, true);

    for (let i = 0; i < 4; i++) {
      const f = pose.feet[i];
      const leg = legs[i];
      const yawLocal = wrapAngle((f.yaw ?? r.yaw ?? 0) - (r.yaw || 0));
      const pitch = f.pitch || 0;

      // Convert stage paw-pad contact position -> stage ankle position -> body-local target
      const fx = Math.sin(f.yaw ?? r.yaw ?? 0);
      const fz = Math.cos(f.yaw ?? r.yaw ?? 0);
      const ankleUp = dims.pawH * Math.cos(pitch);
      const ankleAlong = dims.pawH * Math.sin(pitch);
      tmpA.set(f.pos[0] + fx * ankleAlong, f.pos[1] + ankleUp, f.pos[2] + fz * ankleAlong);
      tmpB.copy(tmpA).applyMatrix4(mInv);

      leg.solve(tmpB, yawLocal, f.stifleFlare || 0);
      leg.end.rotation.set(pitch, yawLocal, 0);
      leg.end.updateMatrix();

      mEndStage.multiplyMatrices(mLocal, leg.end.matrix);
      mEndWorld.multiplyMatrices(body.matrixWorld, leg.end.matrix);

      let minSoleStageY = Infinity;
      let minSoleWorldY = Infinity;
      const zBack = -spec.pawLen * 0.36;
      const zFront = spec.pawLen * 0.58;
      for (const lz of [zBack, 0, zFront]) {
        solePt.set(0, -spec.pawH, lz).applyMatrix4(mEndStage);
        if (solePt.y < minSoleStageY) minSoleStageY = solePt.y;
        solePt.set(0, -spec.pawH, lz).applyMatrix4(mEndWorld);
        if (solePt.y < minSoleWorldY) minSoleWorldY = solePt.y;
      }

      solePt.set(0, -spec.pawH, 0).applyMatrix4(mEndStage);
      const st = state.feet[i];
      st.contact.set(solePt.x, minSoleStageY, solePt.z);
      st.soleY = minSoleStageY;
      st.soleWorldY = minSoleWorldY;
      st.planted = Boolean(f.planted);
      st.residual = leg.residual * scale;
      st.pitch = pitch;
    }

    if (mantle) mantle(exp, glide(.25,1.1,-pelvis.rotation.x),chord);
    root.updateWorldMatrix(false, true);
    petZone.getWorldPosition(state.petZone);
    head.getWorldPosition(state.headCenter);
    if (root.parent) {
      root.parent.worldToLocal(state.petZone);
      root.parent.worldToLocal(state.headCenter);
    }

    lastPose = pose;
    return pose;
  }

  /**
   * Neutral standing pose for a root placement. Pure function of its arguments.
   */
  function restPose(rootSpec = { x: 0, y: 0, z: 0, yaw: 0 }) {
    const r = {
      x: rootSpec.x || 0,
      y: rootSpec.y || 0,
      z: rootSpec.z || 0,
      yaw: rootSpec.yaw || 0,
    };
    const halfLen = dims.bodyLen * 0.5;
    const feet = [
      { pos: rootPoint(r, -dims.hipX, 0, -halfLen), yaw: r.yaw, pitch: 0, planted: true, contact: 1, stifleFlare: 0 },
      { pos: rootPoint(r, dims.hipX, 0, -halfLen), yaw: r.yaw, pitch: 0, planted: true, contact: 1, stifleFlare: 0 },
      { pos: rootPoint(r, -dims.shoulderX, 0, halfLen), yaw: r.yaw, pitch: 0, planted: true, contact: 1, stifleFlare: 0 },
      { pos: rootPoint(r, dims.shoulderX, 0, halfLen), yaw: r.yaw, pitch: 0, planted: true, contact: 1, stifleFlare: 0 },
    ];
    return {
      root: r,
      body: { dx: 0, dy: 0, dz: 0, pitch: 0, yaw: 0, roll: 0 },
      spine: {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        chestExpand: 0,
      },
      neck: { pitch: 0, yaw: 0, roll: 0 },
      head: { pitch: 0, yaw: 0, roll: 0 },
      ears: {
        left: { pitch: 0, yaw: 0, roll: 0 },
        right: { pitch: 0, yaw: 0, roll: 0 },
      },
      tail: [
        { pitch: spec.tailCarriage, yaw: 0, roll: 0 },
        { pitch: spec.tailCarriage * 0.35, yaw: 0, roll: 0 },
        { pitch: spec.tailCarriage * 0.20, yaw: 0, roll: 0 },
      ],
      feet,
    };
  }

  applyPose(restPose({ x: x0, y: y0, z: z0, yaw: yaw0 }));

  const anchors = Object.freeze({ petZone, crown });
  const pet = {
    name,
    species,
    variant,
    spec,
    speciesDef,
    scale,
    dims,
    root,
    body,
    pelvis,
    lumbar,
    thoracic,
    neck,
    head,
    ears: Object.freeze({ right: earR, left: earL }),
    tail: Object.freeze(tailNodes),
    legs: Object.freeze(legs),
    anchors,
    state,
    capsuleCount: PET_CAPSULE_COUNT,
    capsuleStride: PET_CAPSULE_STRIDE,
    restPose,
    applyPose,
    get pose() {
      return lastPose;
    },
    stagePoint(obj, out = V()) {
      obj.getWorldPosition(out);
      return root.parent ? root.parent.worldToLocal(out) : out;
    },
  };

  root.userData.pet = pet;
  root.userData.anchors = anchors;
  return pet;
}

export function createCat(K, parent, opts = {}) {
  return createPet(K, parent, { ...opts, species: 'cat' });
}

export function createDog(K, parent, opts = {}) {
  return createPet(K, parent, { ...opts, species: 'dog' });
}

// ── Pose Cloning & Blending ─────────────────────────────────────────────────

export function clonePetPose(p) {
  return {
    root: { x: p.root.x, y: p.root.y || 0, z: p.root.z, yaw: p.root.yaw || 0 },
    body: {
      dx: p.body.dx || 0,
      dy: p.body.dy || 0,
      dz: p.body.dz || 0,
      pitch: p.body.pitch || 0,
      yaw: p.body.yaw || 0,
      roll: p.body.roll || 0,
    },
    spine: {
      lumbar: {
        pitch: p.spine?.lumbar?.pitch || 0,
        yaw: p.spine?.lumbar?.yaw || 0,
        roll: p.spine?.lumbar?.roll || 0,
      },
      thoracic: {
        pitch: p.spine?.thoracic?.pitch || 0,
        yaw: p.spine?.thoracic?.yaw || 0,
        roll: p.spine?.thoracic?.roll || 0,
      },
      chestExpand: p.spine?.chestExpand || 0,
    },
    neck: { pitch: p.neck?.pitch || 0, yaw: p.neck?.yaw || 0, roll: p.neck?.roll || 0 },
    head: { pitch: p.head?.pitch || 0, yaw: p.head?.yaw || 0, roll: p.head?.roll || 0 },
    ears: {
      left: { pitch: p.ears?.left?.pitch || 0, yaw: p.ears?.left?.yaw || 0, roll: p.ears?.left?.roll || 0 },
      right: { pitch: p.ears?.right?.pitch || 0, yaw: p.ears?.right?.yaw || 0, roll: p.ears?.right?.roll || 0 },
    },
    tail: [0, 1, 2].map((i) => ({
      pitch: p.tail?.[i]?.pitch || 0,
      yaw: p.tail?.[i]?.yaw || 0,
      roll: p.tail?.[i]?.roll || 0,
    })),
    feet: [0, 1, 2, 3].map((i) => ({
      pos: p.feet[i].pos.slice(),
      yaw: p.feet[i].yaw ?? p.root.yaw ?? 0,
      pitch: p.feet[i].pitch || 0,
      planted: Boolean(p.feet[i].planted),
      contact: p.feet[i].contact ?? (p.feet[i].planted ? 1 : 0),
      stifleFlare: p.feet[i].stifleFlare || 0,
    })),
  };
}

export function blendPetPose(a, b, w) {
  if (w <= 0) return clonePetPose(a);
  if (w >= 1) return clonePetPose(b);
  const num = (x, y) => lerp(x || 0, y || 0, w);
  const rot = (p, q) => ({
    pitch: num(p?.pitch, q?.pitch),
    yaw: lerpAngle(p?.yaw || 0, q?.yaw || 0, w),
    roll: num(p?.roll, q?.roll),
  });
  return {
    root: {
      x: num(a.root.x, b.root.x),
      y: num(a.root.y, b.root.y),
      z: num(a.root.z, b.root.z),
      yaw: lerpAngle(a.root.yaw || 0, b.root.yaw || 0, w),
    },
    body: {
      dx: num(a.body.dx, b.body.dx),
      dy: num(a.body.dy, b.body.dy),
      dz: num(a.body.dz, b.body.dz),
      ...rot(a.body, b.body),
    },
    spine: {
      lumbar: rot(a.spine?.lumbar, b.spine?.lumbar),
      thoracic: rot(a.spine?.thoracic, b.spine?.thoracic),
      chestExpand: num(a.spine?.chestExpand, b.spine?.chestExpand),
    },
    neck: rot(a.neck, b.neck),
    head: rot(a.head, b.head),
    ears: {
      left: rot(a.ears?.left, b.ears?.left),
      right: rot(a.ears?.right, b.ears?.right),
    },
    tail: [0, 1, 2].map((i) => rot(a.tail?.[i], b.tail?.[i])),
    feet: [0, 1, 2, 3].map((i) => {
      const fa = a.feet[i];
      const fb = b.feet[i];
      const samePos =
        Math.hypot(fa.pos[0] - fb.pos[0], fa.pos[1] - fb.pos[1], fa.pos[2] - fb.pos[2]) < 1e-9;
      return {
        pos: [lerp(fa.pos[0], fb.pos[0], w), lerp(fa.pos[1], fb.pos[1], w), lerp(fa.pos[2], fb.pos[2], w)],
        yaw: lerpAngle(fa.yaw ?? a.root.yaw ?? 0, fb.yaw ?? b.root.yaw ?? 0, w),
        pitch: num(fa.pitch, fb.pitch),
        planted: Boolean(fa.planted && fb.planted && samePos),
        contact: num(fa.contact ?? (fa.planted ? 1 : 0), fb.contact ?? (fb.planted ? 1 : 0)),
        stifleFlare: num(fa.stifleFlare, fb.stifleFlare),
      };
    }),
  };
}

// ── Stride-8 Collision Capsule Extraction (Zero-GC Into Float64Array) ───────

const _capA = new T.Vector3();
const _capB = new T.Vector3();

function writeCapsule(buf, idx, ax, ay, az, bx, by, bz, r, partId) {
  const o = idx * PET_CAPSULE_STRIDE;
  buf[o] = ax;
  buf[o + 1] = ay;
  buf[o + 2] = az;
  buf[o + 3] = bx;
  buf[o + 4] = by;
  buf[o + 5] = bz;
  buf[o + 6] = r;
  buf[o + 7] = partId;
}

/**
 * Packs body + head + 4 legs into a stride-8 capsule buffer `[ax,ay,az,bx,by,bz,r,partId]`
 * (12 capsules = 96 floats) in world space for collision-gate interoperability.
 */
export function extractPetCapsules(pet, outBuf = null) {
  const needed = PET_CAPSULE_COUNT * PET_CAPSULE_STRIDE;
  const buf = outBuf || new Float64Array(needed);
  if (buf.length < needed) {
    throw new RangeError(`extractPetCapsules: outBuf length ${buf.length} < required ${needed}`);
  }
  pet.root.updateWorldMatrix(true, true);
  const s = pet.scale;
  const sp = pet.spec;

  // 0: head + muzzle
  _capA.set(0, 0, -sp.headR * 0.15).applyMatrix4(pet.head.matrixWorld);
  _capB.set(0, -sp.headR * 0.10, sp.headR * 0.72 + sp.muzzleLen * 0.72).applyMatrix4(pet.head.matrixWorld);
  writeCapsule(buf, 0, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.headR * 0.88 * s, 0);

  // 1: thoracic ribcage
  _capA.set(0, -sp.chestDepth * 0.16, -sp.bodyLen * 0.22).applyMatrix4(pet.thoracic.matrixWorld);
  _capB.set(0, -sp.chestDepth * 0.14, sp.bodyLen * 0.16).applyMatrix4(pet.thoracic.matrixWorld);
  writeCapsule(buf, 1, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.chestW * 0.48 * s, 1);

  // 2: lumbar abdomen
  _capA.set(0, -sp.chestDepth * 0.10, 0).applyMatrix4(pet.lumbar.matrixWorld);
  _capB.set(0, -sp.chestDepth * 0.10, sp.bodyLen * 0.42).applyMatrix4(pet.lumbar.matrixWorld);
  writeCapsule(buf, 2, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.waistW * 0.48 * s, 2);

  // 3: pelvis rump
  _capA.set(0, -sp.chestDepth * 0.08, -sp.bodyLen * 0.08).applyMatrix4(pet.pelvis.matrixWorld);
  _capB.set(0, -sp.chestDepth * 0.08, sp.bodyLen * 0.26).applyMatrix4(pet.pelvis.matrixWorld);
  writeCapsule(buf, 3, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.pelvisW * 0.48 * s, 3);

  // 4..11: 4 legs (2 capsules per leg: upper + lower)
  const rUpper = sp.legRadius * 1.15 * s;
  const rLower = sp.legRadius * 0.85 * s;
  for (let i = 0; i < 4; i++) {
    const leg = pet.legs[i];
    const baseIdx = 4 + i * 2;
    leg.hipBall.getWorldPosition(_capA);
    leg.midBall.getWorldPosition(_capB);
    writeCapsule(buf, baseIdx, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, rUpper, baseIdx);

    leg.midBall.getWorldPosition(_capA);
    leg.end.getWorldPosition(_capB);
    writeCapsule(buf, baseIdx + 1, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, rLower, baseIdx + 1);
  }

  return buf;
}

// ── Alexander Froude Stride Law & Quadruped Gait Evaluator ──────────────────

function wrap01(x) {
  const r = x - Math.floor(x);
  return r < 0 ? r + 1 : r;
}

/**
 * Evaluates Alexander Froude stride law (`Fr = v^2 / (g * h_hip)`, `lambda = 2.3 * Fr^0.3`)
 * and exact Hildebrand 4-foot quadruped gait phase state at continuous cycle `phase`.
 */
export function evalQuadrupedGait(phase, gaitName = 'walk', opts = {}) {
  const gaitSpec = typeof gaitName === 'string' ? PET_GAITS[gaitName] : gaitName;
  if (!gaitSpec || !Array.isArray(gaitSpec.phases)) {
    throw new RangeError(`evalQuadrupedGait: unknown gait "${gaitName}"`);
  }
  const hHip = Math.max(0.05, opts.hHip ?? 0.35);
  const speed = Math.max(0, opts.speed ?? (gaitSpec.name === 'trot' ? 1.55 : 0.78));
  const dutyFactor = clamp(opts.dutyFactor ?? gaitSpec.dutyFactor, 0.25, 0.85);
  const liftRatio = Math.max(0, opts.liftRatio ?? 0.15);

  // Alexander (1976) dynamic similarity Froude stride law
  const froude = (speed * speed) / (GRAVITY * hHip);
  const lambda = froude > 1e-9 ? 2.3 * Math.pow(froude, 0.3) : 0;
  const strideLen = opts.strideLen ?? lambda * hHip;
  const strideFreq = strideLen > 1e-6 && speed > 1e-6 ? speed / strideLen : 0;

  const feet = [0, 1, 2, 3].map((i) => {
    const phi = wrap01(phase - gaitSpec.phases[i]);
    const planted = phi < dutyFactor;
    const stanceU = planted ? phi / dutyFactor : 0;
    const swingU = planted ? 0 : (phi - dutyFactor) / (1 - dutyFactor);
    const lift = planted ? 0 : liftRatio * hHip * (Math.sin(pi * swingU) ** 2);
    const along = planted ? 0.5 - stanceU : -0.5 + minJerk(swingU);
    return {
      index: i,
      phase: phi,
      planted,
      contact: planted ? 1 : 0,
      stanceU,
      swingU,
      lift,
      along,
    };
  });

  const cycleRad = tau * phase;
  const isTrot = gaitSpec.name === 'trot';
  const bodyBob = (isTrot ? 0.032 : 0.016) * hHip * Math.cos(2 * cycleRad);
  const spinePitch = (isTrot ? 0.045 : 0.028) * Math.sin(2 * cycleRad);
  const spineYaw = (isTrot ? 0.040 : 0.065) * Math.sin(cycleRad);
  const bodyRoll = (isTrot ? 0.025 : 0.038) * Math.sin(cycleRad);

  return {
    gait: gaitSpec.name,
    phase: wrap01(phase),
    dutyFactor,
    froude,
    lambda,
    strideLen,
    strideFreq,
    speed,
    hHip,
    feet,
    bodyBob,
    spinePitch,
    spineYaw,
    bodyRoll,
  };
}

// ── Pure Forward-Kinematics Helpers (Zero Scene-Graph Side Effects) ─────────

const _fkMatRoot = new T.Matrix4();
const _fkMatBody = new T.Matrix4();
const _fkMatPelvis = new T.Matrix4();
const _fkMatLumbar = new T.Matrix4();
const _fkMatThoracic = new T.Matrix4();
const _fkMatNeck = new T.Matrix4();
const _fkMatHead = new T.Matrix4();
const _fkMatTmp = new T.Matrix4();
const _fkEuler = new T.Euler(0, 0, 0, 'YXZ');
const _fkQuat = new T.Quaternion();
const _fkPos = new T.Vector3();
const _fkScale = new T.Vector3();

function composeNode(px, py, pz, rx, ry, rz, sx, sy, sz, outMat) {
  _fkPos.set(px, py, pz);
  _fkEuler.set(rx, ry, rz, 'YXZ');
  _fkQuat.setFromEuler(_fkEuler);
  _fkScale.set(sx, sy, sz);
  return outMat.compose(_fkPos, _fkQuat, _fkScale);
}

/**
 * Pure stage-frame FK for pet anchors (`petZone`, `headCenter`, `thoracicCenter`, `pelvisCenter`, `petFwd`)
 * directly from a `petPose` object — zero mutation of `pet.root`!
 */
function evalPetPoseFK(pet, petPose) {
  const s = pet.scale;
  const sp = pet.spec;
  const raw = pet.dims.raw;
  const r = petPose.root;
  const b = petPose.body;
  const lum = petPose.spine?.lumbar || { pitch: 0, yaw: 0, roll: 0 };
  const tho = petPose.spine?.thoracic || { pitch: 0, yaw: 0, roll: 0 };
  const nk = petPose.neck || { pitch: 0, yaw: 0, roll: 0 };
  const hd = petPose.head || { pitch: 0, yaw: 0, roll: 0 };

  composeNode(r.x, r.y || 0, r.z, 0, r.yaw || 0, 0, 1, 1, 1, _fkMatRoot);
  composeNode(0, 0, 0, 0, 0, 0, s, s, s, _fkMatTmp);
  _fkMatBody.multiplyMatrices(_fkMatRoot, _fkMatTmp);

  composeNode(
    (b.dx || 0) / s,
    raw.pelvisY + (b.dy || 0) / s,
    -sp.bodyLen * 0.5 + (b.dz || 0) / s,
    b.pitch || 0,
    b.yaw || 0,
    b.roll || 0,
    1,
    1,
    1,
    _fkMatTmp,
  );
  _fkMatPelvis.multiplyMatrices(_fkMatBody, _fkMatTmp);

  const chord=spineChord(sp,b.pitch||0);
  composeNode(0, 0, raw.lumbarZ*chord, lum.pitch || 0, lum.yaw || 0, lum.roll || 0, 1, 1, 1, _fkMatTmp);
  _fkMatLumbar.multiplyMatrices(_fkMatPelvis, _fkMatTmp);

  composeNode(0, raw.thoracicDY, raw.thoracicZ*chord, tho.pitch || 0, tho.yaw || 0, tho.roll || 0, 1, 1, 1, _fkMatTmp);
  _fkMatThoracic.multiplyMatrices(_fkMatLumbar, _fkMatTmp);

  composeNode(0, raw.neckOffsetY, raw.neckOffsetZ, nk.pitch || 0, nk.yaw || 0, nk.roll || 0, 1, 1, 1, _fkMatTmp);
  _fkMatNeck.multiplyMatrices(_fkMatThoracic, _fkMatTmp);

  composeNode(0, raw.headOffsetY, raw.headOffsetZ, hd.pitch || 0, hd.yaw || 0, hd.roll || 0, 1, 1, 1, _fkMatTmp);
  _fkMatHead.multiplyMatrices(_fkMatNeck, _fkMatTmp);

  const petZone = new T.Vector3(0, raw.petZoneOffsetY, raw.petZoneOffsetZ).applyMatrix4(_fkMatThoracic);
  const headCenter = new T.Vector3(0, 0, 0).applyMatrix4(_fkMatHead);
  const mouth = new T.Vector3(0, -sp.headR * 0.3, sp.headR * 0.85 + sp.muzzleLen * 0.85).applyMatrix4(_fkMatHead);
  const thoracicCenter = new T.Vector3(0, -sp.chestDepth * 0.16, 0).applyMatrix4(_fkMatThoracic);
  const pelvisCenter = new T.Vector3(0, -sp.chestDepth * 0.08, 0).applyMatrix4(_fkMatPelvis);
  const fwdEnd = new T.Vector3(0, 0, 1).applyMatrix4(_fkMatThoracic);
  const fwdStart = new T.Vector3(0, 0, 0).applyMatrix4(_fkMatThoracic);
  const petFwd = fwdEnd.sub(fwdStart).normalize();

  return {
    petZone,
    headCenter,
    mouth,
    headR: sp.headR * s,
    thoracicCenter,
    pelvisCenter,
    petFwd,
  };
}

/**
 * Pure stage-frame FK for human shoulders, hips, and head directly from a `humanPose` object.
 */
function evalHumanPoseFK(human, humanPose) {
  const s = human.dims.scale;
  const r = humanPose.root;
  const h = humanPose.hips;
  const sp = humanPose.spine || { pitch: 0, yaw: 0, roll: 0 };
  const sd = humanPose.spineDistribution;

  const lumPitch = sd ? (sd.lumbar.pitch || 0) : (sp.pitch || 0) * 0.42;
  const lumYaw = sd ? (sd.lumbar.yaw || 0) : clamp((sp.yaw || 0) * 0.14, -8 * pi / 180, 8 * pi / 180);
  const lumRoll = sd ? (sd.lumbar.roll || 0) : (sp.roll || 0) * 0.35;

  const thoPitch = sd ? (sd.thoracic.pitch || 0) : (sp.pitch || 0) * 0.58;
  const thoYaw = sd ? (sd.thoracic.yaw || 0) : (sp.yaw || 0) - lumYaw;
  const thoRoll = sd ? (sd.thoracic.roll || 0) : (sp.roll || 0) * 0.65;

  composeNode(r.x, r.y || 0, r.z, 0, r.yaw || 0, 0, 1, 1, 1, _fkMatRoot);
  composeNode(0, 0, 0, 0, 0, 0, s, s, s, _fkMatTmp);
  _fkMatBody.multiplyMatrices(_fkMatRoot, _fkMatTmp);

  composeNode((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s, h.pitch || 0, h.yaw || 0, h.roll || 0, 1, 1, 1, _fkMatTmp);
  _fkMatPelvis.multiplyMatrices(_fkMatBody, _fkMatTmp);

  composeNode(0, 0, 0, lumPitch, lumYaw, lumRoll, 1, 1, 1, _fkMatTmp);
  _fkMatLumbar.multiplyMatrices(_fkMatPelvis, _fkMatTmp);

  composeNode(0, RIG.lumbarY + (humanPose.chestLift || 0) / s, 0, thoPitch, thoYaw, thoRoll, 1, 1, 1, _fkMatTmp);
  _fkMatThoracic.multiplyMatrices(_fkMatLumbar, _fkMatTmp);

  const shoulders = [
    new T.Vector3(-RIG.shoulderX * human.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThoracic),
    new T.Vector3(RIG.shoulderX * human.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThoracic),
  ];
  const hips = [
    new T.Vector3(-RIG.hipX, 0, 0).applyMatrix4(_fkMatPelvis),
    new T.Vector3(RIG.hipX, 0, 0).applyMatrix4(_fkMatPelvis),
  ];
  const headPos = new T.Vector3(0, RIG.cervicalY + RIG.headFromCervicalY, 0.008).applyMatrix4(_fkMatThoracic);
  return { shoulders, hips, headPos };
}

// ── Frame-Pure Motion Controllers ───────────────────────────────────────────

/**
 * Living pet idle: asymmetric respiration, deterministic ear twitches,
 * species-specific tail dynamics (cat S-wave / dog joyful wag), and clamped
 * gaze tracking (`±90°`) with strong cat gaze stabilization (~0.85).
 */
export function posePetIdle(pet, base, preset = 'calm', t = 0, opts = {}) {
  const out = clonePetPose(base);
  const sp = pet.spec;
  const isCat = pet.species === 'cat';
  const seed = opts.seed ?? pet.name;
  const amp = clamp(opts.amp ?? 1.0, 0, 1.5);
  const gazeStabilize = clamp(opts.gazeStabilize ?? pet.speciesDef.gazeStabilize, 0, 1);

  const presetCfg =
    preset === 'alert'
      ? { breathMul: 1.15, tailFreq: isCat ? 0.55 : 2.2, tailAmp: isCat ? 0.16 : 0.22, earLift: 0.14 }
      : preset === 'playful'
        ? { breathMul: 1.28, tailFreq: isCat ? 0.85 : 3.2, tailAmp: isCat ? 0.34 : 0.48, earLift: 0.18 }
        : preset === 'sleepy'
          ? { breathMul: 0.65, tailFreq: isCat ? 0.22 : 0.45, tailAmp: 0.08, earLift: -0.14 }
          : { breathMul: 1.0, tailFreq: isCat ? 0.45 : 1.45, tailAmp: isCat ? 0.24 : 0.28, earLift: 0.0 };

  // Ribcage breathing via NEngine's asymmetric evalBreathCycle
  const bc = evalBreathCycle(t, {
    rateHz: pet.speciesDef.breathHz * presetCfg.breathMul,
    phaseOffset: hash01(seed, 11),
    scale: pet.scale,
  });
  out.spine.chestExpand += 0.032 * amp * bc.breath;
  out.spine.thoracic.pitch += -0.018 * amp * (bc.breath - 0.5);

  // Subtle weight shift (only when standing, not seated/curled)
  const isStanding = Math.abs(out.body.dy) < 0.04 * pet.scale && Math.abs(out.body.pitch) < 0.15;
  if (isStanding) {
    const shift = sp.fur ? glide(0.04, 0.01, Math.abs(out.body.dy)/pet.scale) *
      glide(0.15, 0.04, Math.abs(out.body.pitch)) : 1;
    out.body.dx += 0.005 * pet.scale * amp * Math.sin(0.52 * t + hash01(seed, 23) * tau) * shift;
    out.body.roll += 0.014 * amp * Math.sin(0.52 * t + hash01(seed, 23) * tau) * shift;
  }

  // Deterministic seek-safe ear twitches (independent left/right bursts)
  for (let ei = 0; ei < 2; ei++) {
    const key = ei === 0 ? 'right' : 'left';
    const side = ei === 0 ? -1 : 1;
    const slot = 3.2 + ei * 0.7;
    const cell = Math.floor(t / slot);
    const localT = t - cell * slot;
    const triggerAt = 0.4 + hash01(seed, 71 + cell * 19 + ei * 101) * (slot - 0.9);
    const age = localT - triggerAt;
    const twitchDur = 0.26;
    let flick = 0;
    if (age > 0 && age < twitchDur && hash01(seed, 137 + cell * 31 + ei * 53) > 0.35) {
      flick = Math.sin(pi * (age / twitchDur)) ** 2;
    }
    out.ears[key].pitch += (presetCfg.earLift - 0.18 * flick) * amp;
    out.ears[key].yaw += side * 0.24 * flick * amp;
    out.ears[key].roll += side * 0.14 * flick * amp;
  }

  // Species-specific tail motion (cat sinusoidal S-wave vs dog joyful wag)
  const wTail = tau * presetCfg.tailFreq;
  const tailPhase0 = hash01(seed, 47) * tau;
  for (let ti = 0; ti < 3; ti++) {
    if (isCat) {
      // Travelling S-wave along the sleek 3-segment feline tail
      const wave = Math.sin(wTail * t + tailPhase0 - ti * 1.18);
      const liftWave = Math.cos(wTail * 0.5 * t + tailPhase0 - ti * 0.9);
      const flick=glide(.18,.48,Math.sin(.91*t+tailPhase0))*glide(.62,.91,Math.cos(1.81*t+tailPhase0));
      const moving=lerp(1,.035+.97*flick,glide(.19,.94,-out.body.pitch));
      out.tail[ti].yaw += presetCfg.tailAmp * (0.65 + 0.35 * ti) * wave * amp * moving;
      out.tail[ti].pitch += 0.09 * (0.6 + 0.35 * ti) * liftWave * amp;
    } else {
      // Joyful canine wag with progressive whip toward tip
      const wag = Math.sin(wTail * t + tailPhase0 - ti * 0.42);
      out.tail[ti].yaw += presetCfg.tailAmp * (0.72 + 0.32 * ti) * wag * amp;
      out.tail[ti].pitch += 0.04 * Math.cos(2 * wTail * t) * amp;
    }
  }

  // Head gaze tracking (`lookAt`, yaw clamped ±90°) + strong cat gaze stabilization (~0.85)
  const bodyPitchSum = (out.body.pitch || 0) + (out.spine.lumbar.pitch || 0) + (out.spine.thoracic.pitch || 0);
  const bodyYawSum = (out.body.yaw || 0) + (out.spine.lumbar.yaw || 0) + (out.spine.thoracic.yaw || 0);
  const bodyRollSum = (out.body.roll || 0) + (out.spine.lumbar.roll || 0) + (out.spine.thoracic.roll || 0);

  if (opts.lookAt) {
    const lx = Array.isArray(opts.lookAt) ? opts.lookAt[0] : opts.lookAt.x;
    const ly = Array.isArray(opts.lookAt) ? opts.lookAt[1] : opts.lookAt.y;
    const lz = Array.isArray(opts.lookAt) ? opts.lookAt[2] : opts.lookAt.z;
    const fk = evalPetPoseFK(pet, out);
    const dx = lx - fk.headCenter.x;
    const dy = ly - fk.headCenter.y;
    const dz = lz - fk.headCenter.z;
    const horiz = Math.hypot(dx, dz);
    const desiredWorldYaw = horiz > 1e-5 ? Math.atan2(dx, dz) : (out.root.yaw || 0);
    const relYaw = clamp(
      wrapAngle(desiredWorldYaw - (out.root.yaw || 0) - bodyYawSum),
      -pi * 0.5,
      pi * 0.5,
    );
    // Negative pitch around +X looks UP (+Y); positive pitch looks DOWN (-Y)
    const desiredWorldPitch = -Math.atan2(dy, Math.max(1e-4, horiz));
    const relPitch = clamp(desiredWorldPitch - bodyPitchSum * gazeStabilize, -0.78, 0.72);
    const stabRoll = -bodyRollSum * gazeStabilize;

    out.neck.yaw = relYaw * 0.40;
    out.head.yaw = relYaw * 0.60;
    out.neck.pitch = relPitch * 0.38;
    out.head.pitch = relPitch * 0.62;
    out.head.roll += stabRoll;
  } else {
    // Ambient curious glance + gaze stabilization counter-rotation against spine/body motion
    const glance = isCat ? glide(.21,.92,-out.body.pitch)*glide(.38,.95,Math.sin(.57*t+hash01(seed,13)*tau)) : 0;
    const scanYaw = amp*(0.14*Math.sin(0.42*t+hash01(seed,59)*tau)+.81*glance*Math.cos(.266*t+.32));
    const scanPitch = 0.05 * amp * Math.sin(0.31 * t + hash01(seed, 61) * tau);
    const netYaw = clamp(scanYaw - bodyYawSum * gazeStabilize, -pi * 0.5, pi * 0.5);
    const seat = isCat ? glide(.2,.93,-out.body.pitch) : 0;
    const netPitch = clamp(scanPitch - bodyPitchSum * gazeStabilize*(1-seat), -0.65, 0.65);
    out.neck.yaw += netYaw * 0.38;
    out.head.yaw += netYaw * 0.62;
    out.neck.pitch += netPitch * 0.35;
    out.head.pitch += netPitch * 0.65;
    out.head.roll += -bodyRollSum * gazeStabilize;
  }

  return out;
}

/**
 * Plans a seek-safe, stance-center paw-locked quadruped walk or trot along straight or curved
 * waypoints. Guarantees `<= 0.5 mm` paw skate, exact Hildebrand footfall phases, Alexander Froude
 * stride scaling, smooth min-jerk swing lift (`0.15 * h_hip`), spine undulation, head gaze
 * stabilization, and Duhamel/delayed tail follow-through.
 */
export function planPetWalk(
  pet,
  {
    waypoints,
    startFrame = 0,
    endFrame = 180,
    gait = 'walk',
    fps = 60,
    speed = null,
    startYaw = null,
    endYaw = null,
    cruise = 0.22,
    liftRatio = 0.15,
    strideScale = 1.0,
  } = {},
) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    throw new RangeError('planPetWalk: expected at least 2 waypoints');
  }
  if (!Object.hasOwn(PET_GAITS, gait)) {
    throw new RangeError(`planPetWalk: unknown gait "${gait}" (expected "walk" or "trot")`);
  }
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame) || endFrame <= startFrame) {
    throw new RangeError('planPetWalk: expected finite startFrame < endFrame');
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError('planPetWalk: expected positive finite fps');
  }

  const gaitSpec = PET_GAITS[gait];
  const d = pet.dims;
  const sp = pet.spec;
  const hHip = d.hipH;
  const curve = buildWalkCurve(waypoints, startYaw, endYaw);
  const L = curve.totalLen;
  const durSec = Math.max(0.1, (endFrame - startFrame) / fps);
  const effSpeed = speed ?? Math.max(0.15, L / Math.max(0.15, durSec * (1 - cruise)));

  // Alexander Froude stride law: Fr = v^2 / (g * h_hip), lambda = 2.3 * Fr^0.3
  const froude = (effSpeed * effSpeed) / (GRAVITY * hHip);
  const lambda = 2.3 * Math.pow(Math.max(1e-4, froude), 0.3);
  const rawStride = lambda * hHip * strideScale;
  const maxSafeStride = d.legReach * 0.96;
  const strideLen = clamp(rawStride, 0.35 * hHip, Math.max(0.40 * hHip, maxSafeStride));

  const minCyclesForReach = Math.ceil((L * gaitSpec.dutyFactor) / Math.max(0.05, d.legReach * 0.72));
  const numCycles = Math.max(2, Math.round(L / strideLen), minCyclesForReach);
  const totalCycleSpan = numCycles + 1.0;
  const duty = gaitSpec.dutyFactor;
  const swingDur = 1 - duty;

  const halfLen = d.bodyLen * 0.5;
  const footLocalOffsets = [
    [-d.hipX, -halfLen],      // 0: RH
    [d.hipX, -halfLen],       // 1: LH
    [-d.shoulderX, halfLen],  // 2: RF
    [d.shoulderX, halfLen],   // 3: LF
  ];

  const bodyAtFrame = (frame) => {
    const u = clamp((frame - startFrame) / Math.max(1e-6, endFrame - startFrame), 0, 1);
    return curve.sample(L * evalCosCruise(u, cruise));
  };

  const footOnBody = (bodySample, i) => {
    const [lx, lz] = footLocalOffsets[i];
    const sn = Math.sin(bodySample.yaw);
    const cs = Math.cos(bodySample.yaw);
    return {
      pos: [bodySample.x + lx * cs + lz * sn, bodySample.y, bodySample.z - lx * sn + lz * cs],
      yaw: bodySample.yaw,
    };
  };

  // Enumerate exact Hildebrand swing windows `[liftFrame, strikeFrame]` per foot so
  // strike ordering matches `gaitSpec.phases` identically while starting and ending cleanly planted.
  const frameOfCycle = (c) => startFrame + (clamp(c, 0, totalCycleSpan) / totalCycleSpan) * (endFrame - startFrame);
  const windows = [[], [], [], []];
  const footholds = [[], [], [], []];

  const startBody = bodyAtFrame(startFrame);
  const endBody = bodyAtFrame(endFrame);

  for (let i = 0; i < 4; i++) {
    const phi = gaitSpec.phases[i];
    const rawSwings = [];
    for (let k = 0; k <= numCycles + 1; k++) {
      const cStrike = k + phi;
      const cLift = cStrike - swingDur;
      if (cLift >= 0.02 && cStrike <= totalCycleSpan - 0.02) {
        rawSwings.push([frameOfCycle(cLift), frameOfCycle(cStrike), cLift, cStrike]);
      }
    }
    windows[i] = rawSwings;

    // Stance 0: starts planted at startBody
    const stands = [footOnBody(startBody, i)];
    for (let m = 0; m < rawSwings.length; m++) {
      const strikeF = rawSwings[m][1];
      const nextLiftF = m + 1 < rawSwings.length ? rawSwings[m + 1][0] : endFrame;
      if (m === rawSwings.length - 1) {
        // Final stance lands cleanly at endBody
        stands.push(footOnBody(endBody, i));
      } else {
        // Stance-center paw locking: body(t_mid) + R(yaw(t_mid)) * hipOffset
        const tMid = 0.5 * (strikeF + nextLiftF);
        stands.push(footOnBody(bodyAtFrame(tMid), i));
      }
    }
    footholds[i] = stands;
  }

  const footAt = (i, frame, bodyNow) => {
    const sw = windows[i];
    const stands = footholds[i];
    let done = 0;
    for (let m = 0; m < sw.length; m++) {
      const [liftF, strikeF] = sw[m];
      if (frame >= strikeF) {
        done = m + 1;
        continue;
      }
      if (frame > liftF) {
        const from = stands[m];
        const to = stands[m + 1];
        const v = clamp((frame - liftF) / Math.max(1e-6, strikeF - liftF), 0, 1);
        const e = minJerk(v);
        const sinV = Math.sin(pi * v);
        const lift = liftRatio * hHip * (sinV * sinV);

        let fx = lerp(from.pos[0], to.pos[0], e);
        const fy = lerp(from.pos[1], to.pos[1], e) + lift;
        let fz = lerp(from.pos[2], to.pos[2], e);

        // Keep swinging paw safely on its lateral lane during tight curves
        const side = i % 2 === 0 ? -1 : 1;
        const minLat = (i < 2 ? d.hipX : d.shoulderX) * 0.78;
        const lx = Math.cos(bodyNow.yaw);
        const lz = -Math.sin(bodyNow.yaw);
        const signedLat = ((fx - bodyNow.x) * lx + (fz - bodyNow.z) * lz) * side;
        if (signedLat < minLat) {
          const push = (minLat - signedLat) * (sinV * sinV);
          fx += side * lx * push;
          fz += side * lz * push;
        }

        const swingPitch = -0.18 * Math.sin(tau * v) * Math.sin(pi * v);
        return {
          pos: [fx, fy, fz],
          yaw: lerpAngle(from.yaw, to.yaw, e),
          pitch: swingPitch,
          planted: false,
          contact: 0,
          stifleFlare: 0,
        };
      }
      break;
    }
    const st = stands[done];
    return {
      pos: st.pos.slice(),
      yaw: st.yaw,
      pitch: 0,
      planted: true,
      contact: 1,
      stifleFlare: 0,
    };
  };

  const rootSampler = (tSec, scratch) => {
    const b = bodyAtFrame(tSec * fps);
    if (scratch) {
      scratch.x = b.x;
      scratch.y = b.y;
      scratch.z = b.z;
      scratch.yaw = b.yaw;
      if (scratch.pos) {
        scratch.pos[0] = b.x;
        scratch.pos[1] = b.y;
        scratch.pos[2] = b.z;
      }
      return scratch;
    }
    return b;
  };

  // Reach-safe body vertical ceiling so planted paws NEVER lose ground contact on long strides/turns.
  const reachDyCeiling = (bodyNow, feet) => {
    const raw = d.raw;
    const sn = Math.sin(bodyNow.yaw);
    const cs = Math.cos(bodyNow.yaw);
    let maxDy = 0;
    for (let i = 0; i < 4; i++) {
      const f = feet[i];
      if (!f.planted) continue;
      const isFore = i >= 2;
      const [lx, lz] = footLocalOffsets[i];
      const sockX = bodyNow.x + lx * cs + lz * sn;
      const sockZ = bodyNow.z - lx * sn + lz * cs;
      const sockBaseY = (isFore ? raw.shoulderSocketY : raw.hipSocketY) * pet.scale;
      const reach = (isFore ? d.foreReach : d.hindReach) * 0.978;
      const horiz = Math.hypot(f.pos[0] - sockX, f.pos[2] - sockZ);
      const maxVert = Math.sqrt(Math.max(1e-4, reach * reach - horiz * horiz));
      const allowedDy = (f.pos[1] - bodyNow.y) + d.pawH + maxVert - sockBaseY;
      if (allowedDy < maxDy) maxDy = allowedDy;
    }
    return maxDy;
  };

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);
    const u = (frame - startFrame) / Math.max(1e-6, endFrame - startFrame);
    const bodyNow = bodyAtFrame(frame);
    const r = { x: bodyNow.x, y: bodyNow.y, z: bodyNow.z, yaw: bodyNow.yaw };
    const feet = [0, 1, 2, 3].map((i) => footAt(i, frame, bodyNow));

    const env = clamp(Math.sin(pi * u) * 2.2, 0, 1);
    const cycle = u * totalCycleSpan;
    const gaitState = evalQuadrupedGait(cycle, gait, { speed: effSpeed, hHip, liftRatio, strideLen });

    // Subtle body bob clamped strictly below reach ceiling so planted paws keep 0.000 mm sole error
    const maxDy = reachDyCeiling(bodyNow, feet);
    const desiredDy = gaitState.bodyBob * env;
    const bodyDy = Math.min(desiredDy, maxDy);

    // Spine undulation (lateral bending + pitch rhythm)
    const isCat = pet.species === 'cat';
    const undulAmp = isCat ? 1.25 : 0.85;
    const spinePitch = gaitState.spinePitch * env;
    const spineYaw = gaitState.spineYaw * undulAmp * env;
    const bodyRoll = gaitState.bodyRoll * env;

    // Head gaze stabilization (cat ~0.85, dog ~0.65)
    const stab = pet.speciesDef.gazeStabilize;
    const nextBody = bodyAtFrame(Math.min(endFrame, frame + Math.max(1, fps * 0.12)));
    const lookAheadYaw = clamp(wrapAngle(nextBody.yaw - bodyNow.yaw), -0.45, 0.45);

    // 3-segment delayed tail follow-through + gait sway
    const follow = evalFollowThroughLag(rootSampler, frame / fps, {
      lags: [0.06, 0.12, 0.18],
      weights: [0.45, 0.75, 1.0],
      dt: 1 / fps,
    });
    const tailSegs = [0, 1, 2].map((ti) => {
      const segLag = follow.segments[ti] || { trailPitch: 0, lateralWhip: 0 };
      const sway = (isCat ? 0.18 : 0.24) * env * Math.sin(tau * cycle - ti * 0.75);
      const basePitch = sp.tailCarriage * (ti === 0 ? 1.0 : ti === 1 ? 0.35 : 0.20);
      return {
        pitch: basePitch - segLag.trailPitch * (0.28 + 0.12 * ti) * env,
        yaw: segLag.lateralWhip * (0.55 + 0.25 * ti) + sway,
        roll: 0,
      };
    });

    const base = pet.restPose(r);
    return {
      ...base,
      body: {
        dx: 0,
        dy: bodyDy,
        dz: 0,
        pitch: spinePitch * 0.35,
        yaw: -spineYaw * 0.25,
        roll: bodyRoll,
      },
      spine: {
        lumbar: { pitch: spinePitch * 0.55, yaw: spineYaw * 0.55, roll: -bodyRoll * 0.35 },
        thoracic: { pitch: -spinePitch * 0.40, yaw: -spineYaw * 0.45, roll: -bodyRoll * 0.45 },
        chestExpand: 0.015 * env * (0.5 + 0.5 * Math.sin(tau * cycle)),
      },
      neck: {
        pitch: -spinePitch * 0.45 * stab,
        yaw: lookAheadYaw * 0.42 - spineYaw * 0.15 * stab,
        roll: -bodyRoll * 0.35 * stab,
      },
      head: {
        pitch: -spinePitch * 0.40 * stab,
        yaw: lookAheadYaw * 0.58 - spineYaw * 0.20 * stab,
        roll: -bodyRoll * 0.50 * stab,
      },
      tail: tailSegs,
      feet,
    };
  }

  return {
    pose,
    poseAtTime: (tSec) => pose(tSec * fps),
    startFrame,
    endFrame,
    fps,
    gait,
    gaitSpec,
    froude,
    lambda,
    strideLen,
    numCycles,
    curve,
    windows,
    footholds,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
  };
}

export function applyPetWalk(pet, plan, frame) {
  return pet.applyPose(plan.pose(frame));
}

/**
 * Seated pet posture (`u in [0, 1]`): planted forepaws, smooth haunch drop onto floor,
 * folded hind legs with positive lateral stifle-to-ribcage clearance (`>= 5 mm`),
 * level gaze, and gentle seated idle breathing at time `t`.
 */
export function posePetSit(pet, root, u = 1, t = 0) {
  const w = glide(0, 1, clamp(u, 0, 1));
  const base = pet.restPose(root);
  const d = pet.dims;
  const sp = pet.spec;
  const raw = d.raw;
  const s = pet.scale;

  if(pet.species==='cat'){
    // Fold over the hips with a round lumbar curve. The forefeet stay
    // planted while each rear foot takes a short, staggered step in.
    const p=base, L=d.bodyLen;
    const pitch=1.11, chord=spineChord(sp,-pitch);
    const high=sp.pawH+.957*(raw.humerus+raw.radius)+sp.chestDepth*.17;
    const mid=Math.asin(clamp((high-sp.chestDepth*.67-.004-raw.thoracicDY*.8
      -Math.sin(pitch)*raw.lumbarZ*chord)/(raw.thoracicZ*chord),.31,.78));
    const tuck=L-(Math.cos(pitch)*raw.lumbarZ+Math.cos(mid)*raw.thoracicZ)*chord*s-.029*s;
    p.body.dy=-(raw.pelvisY-sp.chestDepth*.67-.004)*s*w-.038*s*w*(1-w);
    p.body.dz=tuck*w;
    p.body.pitch=-pitch*w;
    p.spine.lumbar.pitch=(pitch-mid)*w;
    p.spine.thoracic.pitch=-.09*w;
    p.neck.pitch=.11*w;
    p.head.pitch=(mid-.02)*w;
    for(let i=0;i<2;i++){
      const j=glide(.055+i*.1,.925+i*.07,u),side=i===0?-1:1;
      const rise=.018*s*Math.sin(pi*j);
      const f=p.feet[i];
      f.pos=rootPoint(p.root,side*(d.hipX+.008*s*j),rise,-L*.5+(tuck+.026*s)*j);
      f.planted=rise<1e-7;
      f.contact=f.planted?1:0;
      f.stifleFlare=.187*w;
    }
    p.tail[0].pitch=lerp(sp.tailCarriage,pitch+(sp.fur ? .063 : -.048),w);
    p.tail[0].yaw=.4*w;
    p.tail[1].pitch=lerp(sp.tailCarriage*.35,.02,w);
    p.tail[1].yaw=.81*w;
    p.tail[2].pitch=lerp(sp.tailCarriage*.2,.015,w);
    p.tail[2].yaw=.87*w;
    p.spine.chestExpand=.022*evalBreathCycle(t,{rateHz:pet.speciesDef.breathHz*.92,scale:s}).breath;
    return p;
  }

  // Haunch drops smoothly close to floor while keeping rump bottom safely >= +0.008*s above y = 0
  const pelvisStandY = raw.pelvisY * s;
  const pelvisSitY = (sp.chestDepth * 0.56 + 0.014) * s;
  const dropY = Math.max(0.02 * s, pelvisStandY - pelvisSitY);

  // Negative pitch around +X lifts +Z (chest/shoulders) upward so forelimbs stay upright above planted forepaws
  const sinPitch = clamp((dropY * 0.92) / d.bodyLen, 0.18, 0.72);
  const sitPitch = Math.asin(sinPitch);
  const dzComp = d.bodyLen * (1 - Math.cos(sitPitch)) * 0.82;

  const out = clonePetPose(base);
  out.body.dy = -dropY * w;
  out.body.dz = dzComp * w;
  out.body.pitch = -sitPitch * w;

  // Gentle upright thoracic curvature
  out.spine.lumbar.pitch = -0.06 * w;
  out.spine.thoracic.pitch = 0.08 * w;

  // Counter-pitch neck & head to keep gaze level and attentive
  out.neck.pitch = sitPitch * 0.68 * w;
  out.head.pitch = sitPitch * 0.26 * w;

  // Forepaws (2: RF, 3: LF) remain strictly planted at standing position!
  // Hind paws (0: RH, 1: LH) stay planted on y = 0 with lateral stifle flare >= 5 mm past ribcage!
  const hindShiftZ = dzComp * 0.55 * w;
  const hindOutX = 0.022 * s * w;
  const sn = Math.sin(out.root.yaw);
  const cs = Math.cos(out.root.yaw);
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? -1 : 1;
    out.feet[i].pos[0] += (side * hindOutX) * cs + hindShiftZ * sn;
    out.feet[i].pos[2] += -(side * hindOutX) * sn + hindShiftZ * cs;
    out.feet[i].pos[1] = out.root.y || 0;
    out.feet[i].planted = true;
    out.feet[i].contact = 1;
    out.feet[i].stifleFlare = 0.92 * w;
  }

  // Sweep tail calmly sideways along floor (stays strictly above y = 0)
  // Thick plumes need extra lift as the pelvis pitches back.
  out.tail[0].pitch = lerp(sp.tailCarriage, sp.fur ? Math.max(0.08, sitPitch - 0.24) : 0.08, w);
  out.tail[0].yaw = 0.42 * w;
  out.tail[1].pitch = lerp(sp.tailCarriage * 0.35, 0.06, w);
  out.tail[1].yaw = 0.48 * w;
  out.tail[2].pitch = lerp(sp.tailCarriage * 0.20, 0.08, w);
  out.tail[2].yaw = 0.36 * w;

  if (t !== 0) {
    const bc = evalBreathCycle(t, { rateHz: pet.speciesDef.breathHz * 0.92, scale: s });
    out.spine.chestExpand += 0.028 * bc.breath;
    out.tail[2].yaw += 0.08 * Math.sin(2.4 * t) * w;
  }

  return out;
}

/**
 * Curled sleeping posture: curled spine, tucked paws (`min.y >= -0.002 m`),
 * and slow respiratory ribcage expansion.
 */
export function posePetCurlSleep(pet, root, t = 0) {
  const base = pet.restPose(root);
  const out = clonePetPose(base);
  const d = pet.dims;
  const sp = pet.spec;
  const raw = d.raw;
  const s = pet.scale;
  const r = out.root;
  const floorY = r.y || 0;

  // Lower torso gently onto floor while keeping all torso/head/tail meshes >= y = 0
  const pelvisStandY = raw.pelvisY * s;
  const pelvisRestY = (sp.chestDepth * 0.68 + 0.008) * s;
  out.body.dy = -(pelvisStandY - pelvisRestY);
  out.body.roll = 0.16;
  out.body.pitch = 0.04;

  // Curled C-spine
  out.spine.lumbar.yaw = 0.56;
  out.spine.thoracic.yaw = 0.60;
  out.spine.thoracic.pitch = 0.06;

  // Head tucked comfortably down near forepaws (strictly above floor y = 0)
  out.neck.yaw = 0.48;
  out.neck.pitch = 0.12;
  out.head.yaw = 0.34;
  out.head.pitch = 0.08;
  out.head.roll = -0.14;

  // Relaxed lowered ears
  out.ears.left.pitch = -0.18;
  out.ears.right.pitch = -0.18;

  // Tail curls smoothly around the flank, strictly above floor
  out.tail[0].pitch = 0.08;
  out.tail[0].yaw = -0.58;
  out.tail[1].pitch = 0.05;
  out.tail[1].yaw = -0.68;
  out.tail[2].pitch = 0.06;
  out.tail[2].yaw = -0.64;

  // Tuck all 4 paws neatly on y = floorY close beneath the curled body (within IK reach)
  const fk = evalPetPoseFK(pet, out);
  const halfLen = d.bodyLen * 0.5;
  out.feet[0] = {
    pos: rootPoint(r, -d.hipX * 0.95, 0, -halfLen * 0.72),
    yaw: r.yaw + 0.25,
    pitch: 0,
    planted: true,
    contact: 1,
    stifleFlare: 0.72,
  };
  out.feet[1] = {
    pos: rootPoint(r, d.hipX * 1.10, 0, -halfLen * 0.42),
    yaw: r.yaw + 0.45,
    pitch: 0,
    planted: true,
    contact: 1,
    stifleFlare: 0.72,
  };
  // Place forepaws cleanly below curled thoracic chest on floorY
  const thX = fk.thoracicCenter.x;
  const thZ = fk.thoracicCenter.z;
  const thoYaw = r.yaw + out.spine.lumbar.yaw + out.spine.thoracic.yaw;
  const csT = Math.cos(thoYaw);
  const snT = Math.sin(thoYaw);
  out.feet[2] = {
    pos: [thX - d.shoulderX * 0.85 * csT + 0.05 * s * snT, floorY, thZ + d.shoulderX * 0.85 * snT + 0.05 * s * csT],
    yaw: thoYaw,
    pitch: 0,
    planted: true,
    contact: 1,
    stifleFlare: 0,
  };
  out.feet[3] = {
    pos: [thX + d.shoulderX * 0.85 * csT + 0.08 * s * snT, floorY, thZ - d.shoulderX * 0.85 * snT + 0.08 * s * csT],
    yaw: thoYaw,
    pitch: 0,
    planted: true,
    contact: 1,
    stifleFlare: 0,
  };

  // Slow deep sleeping breath expansion
  const bc = evalBreathCycle(t, { rateHz: pet.speciesDef.breathHz * 0.52, scale: s });
  out.spine.chestExpand = 0.045 * bc.breath;

  return out;
}

/**
 * Play-bow / front-extension stretch (`u in [0, 1]`):
 * - Chest drops `>= 0.25 * shoulderH` while staying strictly `>= 0`
 * - Forepaws extend forward `>= 0.22 * bodyLen`
 * - Tail elevates joyfully
 */
export function posePetStretch(pet, root, u = 1) {
  const w = glide(0, 1, clamp(u, 0, 1));
  const base = pet.restPose(root);
  const out = clonePetPose(base);
  const d = pet.dims;
  const sp = pet.spec;
  const s = pet.scale;

  // Target chest drop >= 0.32 * shoulderH while keeping chest bottom >= +0.02 * shoulderH > 0
  const maxSafeDrop = Math.max(0.28 * d.shoulderH, d.shoulderH - d.chestDepth - 0.025 * d.shoulderH);
  const targetDrop = Math.min(0.40 * d.shoulderH, maxSafeDrop);
  const stretchPitch = Math.asin(clamp(targetDrop / d.bodyLen, 0.26, 0.78));

  // Keep rump high while pitching spine forward-down (+X rotation pitches +Z down!)
  out.body.dy = 0.014 * d.shoulderH * w;
  out.body.pitch = stretchPitch * w;
  out.spine.lumbar.pitch = 0.08 * w;
  out.spine.thoracic.pitch = -0.10 * w;

  // Counter-pitch neck & head up eagerly
  out.neck.pitch = -stretchPitch * 0.78 * w;
  out.head.pitch = -0.16 * w;
  out.ears.left.pitch = 0.14 * w;
  out.ears.right.pitch = 0.14 * w;

  // Forepaws extend smoothly forward >= 0.30 * bodyLen (>= 0.22 * bodyLen) staying flat on floor
  const foreExt = 0.32 * d.bodyLen * w;
  const sn = Math.sin(out.root.yaw);
  const cs = Math.cos(out.root.yaw);
  for (let i = 2; i < 4; i++) {
    out.feet[i].pos[0] += foreExt * sn;
    out.feet[i].pos[2] += foreExt * cs;
    out.feet[i].pos[1] = out.root.y || 0;
    out.feet[i].planted = true;
    out.feet[i].contact = 1;
  }

  // Elevate tail (remember: tail points along -Z, so POSITIVE pitch lifts tail UP!)
  out.tail[0].pitch = sp.tailCarriage + 0.62 * w;
  out.tail[1].pitch = sp.tailCarriage * 0.35 + 0.26 * w;
  out.tail[2].pitch = sp.tailCarriage * 0.20 + 0.14 * w;

  return out;
}

const VALID_REACTIONS = Object.freeze(['alert', 'happy_wag', 'head_tilt', 'arch_purr']);

/**
 * Eats or drinks from a bowl on the ground: crouched, the mouth `height` metres above it and nibbling.
 * Place the bowl at the returned pose's `mouth` ([x, y, z] at rest). `u` fades the pose in from standing.
 */
export function posePetEat(pet, root, t = 0, u = 1, height = 0.035) {
  const out = clonePetPose(pet.restPose(root)), d = pet.dims, w = glide(0, 1, clamp(u, 0, 1));
  const bite = Math.sin(2 * pi * 2.1 * t), above = () => out.mouth[1] - (root.y || 0) - height;
  out.spine.lumbar.pitch = 0.06;
  out.spine.thoracic.pitch = 0.25;
  // A short neck needs a deeper crouch.
  for (let crouch = 0.2; crouch < 0.45; crouch += 0.04) {
    out.body.dy = -crouch * d.shoulderH;
    let low = 0, high = 1.45;
    for (let k = 0; k < 14; k++) {
      out.neck.pitch = (low + high) / 2;
      out.head.pitch = 0.2 + 0.12 * out.neck.pitch;
      const m = evalPetPoseFK(pet, out).mouth;
      out.mouth = [m.x, m.y, m.z];
      if (above() > 0) low = out.neck.pitch; else high = out.neck.pitch;
    }
    if (above() < 0.004) break;
  }
  out.body.dy *= w;
  out.spine.lumbar.pitch *= w;
  out.spine.thoracic.pitch *= w;
  out.neck.pitch = w * (out.neck.pitch - 0.02 + 0.02 * bite);
  out.head.pitch = w * (out.head.pitch - 0.04 + 0.04 * bite);
  return out;
}

/**
 * Expressive pet reaction layered cleanly onto `base` without mutating `base`.
 * `kind`: `'alert' | 'happy_wag' | 'head_tilt' | 'arch_purr'`.
 */
export function posePetReaction(pet, base, kind, u = 1, opts = {}) {
  if (!VALID_REACTIONS.includes(kind)) {
    throw new RangeError(
      `posePetReaction: unknown reaction kind "${kind}" (expected ${VALID_REACTIONS.join(', ')})`,
    );
  }
  const w = glide(0, 1, clamp(u, 0, 1));
  const out = clonePetPose(base);
  const t = opts.t ?? 0;
  const side = opts.side === -1 ? -1 : 1;
  const s = pet.scale;

  if (kind === 'alert') {
    out.body.dz += 0.012 * s * w;
    out.neck.pitch += -0.18 * w;
    out.head.pitch += -0.10 * w;
    out.ears.left.pitch += 0.24 * w;
    out.ears.right.pitch += 0.24 * w;
    out.ears.left.yaw += -0.12 * w;
    out.ears.right.yaw += 0.12 * w;
    out.tail[0].pitch += 0.36 * w;
    out.tail[1].pitch += 0.14 * w;
  } else if (kind === 'happy_wag') {
    const wagFreq = pet.species === 'cat' ? 7.5 : 15.5;
    out.tail[0].pitch += 0.48 * w;
    out.tail[1].pitch += 0.16 * w;
    for (let ti = 0; ti < 3; ti++) {
      out.tail[ti].yaw += (0.34 + 0.16 * ti) * Math.sin(wagFreq * t - ti * 0.45) * w;
    }
    out.body.yaw += 0.07 * Math.sin(wagFreq * t) * w;
    out.neck.pitch += -0.12 * w;
    out.ears.left.pitch += 0.14 * w;
    out.ears.right.pitch += 0.14 * w;
  } else if (kind === 'head_tilt') {
    out.head.roll += side * 0.42 * w;
    out.neck.roll += side * 0.12 * w;
    out.head.pitch += -0.08 * w;
    out.ears.left.pitch += (side > 0 ? 0.16 : -0.06) * w;
    out.ears.right.pitch += (side > 0 ? -0.06 : 0.16) * w;
  } else if (kind === 'arch_purr') {
    // Classic affectionate dorsal arch rising into a petting hand
    out.body.dy += 0.010 * s * w;
    out.spine.lumbar.pitch += -0.20 * w;
    out.spine.thoracic.pitch += 0.24 * w;
    out.neck.pitch += -0.14 * w;
    out.head.roll += side * 0.16 * w;
    out.tail[0].pitch += 0.72 * w;
    out.tail[1].pitch += 0.22 * w;
    out.tail[2].pitch += -0.18 * w;
    out.spine.chestExpand += 0.025 * (0.6 + 0.4 * Math.sin(18 * t)) * w;
  }

  return out;
}

// ── Human-Pet Interaction Controllers ───────────────────────────────────────

const _palmQ = new T.Quaternion();
const _palmM = new T.Matrix4();
const _palmX = new T.Vector3();
const _palmY = new T.Vector3();
const _palmZ = new T.Vector3();

/**
 * Builds a stage-frame palm-down quaternion (`+Z` fingers along `fwdXZ`, `-Y` palm down).
 */
function buildPalmDownQuat(fwdX, fwdZ) {
  const len = Math.hypot(fwdX, fwdZ);
  const zx = len > 1e-5 ? fwdX / len : 0;
  const zz = len > 1e-5 ? fwdZ / len : 1;
  _palmZ.set(zx, -0.16, zz).normalize();
  _palmY.set(0, 1, 0);
  _palmX.crossVectors(_palmY, _palmZ).normalize();
  _palmY.crossVectors(_palmZ, _palmX).normalize();
  _palmM.makeBasis(_palmX, _palmY, _palmZ);
  _palmQ.setFromRotationMatrix(_palmM);
  return [_palmQ.x, _palmQ.y, _palmQ.z, _palmQ.w];
}

/**
 * Computes maximum permissible `hips.dy` keeping both planted human feet within `legReachFrac * legReach`.
 */
function maxHumanHipYForFeet(human, pose, legReachFrac = 0.980) {
  const d = human.dims;
  const s = d.scale;
  const r = pose.root;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const reach = d.legReach * legReachFrac;
  let best = d.hipRest;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    const side = i ? 1 : -1;
    const lx = (pose.hips.dx || 0) + side * RIG.hipX * s;
    const lz = pose.hips.dz || 0;
    const hipX = r.x + lx * cs + lz * sn;
    const hipZ = r.z - lx * sn + lz * cs;
    const horiz = Math.hypot(f.pos[0] - hipX, f.pos[2] - hipZ);
    const maxVert = Math.sqrt(Math.max(0.01 * s * s, reach * reach - horiz * horiz));
    const ceilY = (f.pos[1] - (r.y || 0)) + d.ankle + maxVert;
    if (ceilY < best) best = ceilY;
  }
  return best;
}

function measureMaxLegReachRatio(human, pose) {
  const fk = evalHumanPoseFK(human, pose);
  const d = human.dims;
  let maxRatio = 0;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    const dist = Math.hypot(
      f.pos[0] - fk.hips[i].x,
      (f.pos[1] + d.ankle) - fk.hips[i].y,
      f.pos[2] - fk.hips[i].z,
    );
    const r = dist / d.legReach;
    if (r > maxRatio) maxRatio = r;
  }
  return maxRatio;
}

/**
 * Ensures stroking target stays strictly outside the pet's skull sphere (zero skull penetration).
 */
function safePetStrokeTarget(petFK, strokeOff, humanScale) {
  const tx = petFK.petZone.x + petFK.petFwd.x * strokeOff;
  const ty = petFK.petZone.y + petFK.petFwd.y * strokeOff;
  const tz = petFK.petZone.z + petFK.petFwd.z * strokeOff;
  const minSkullDist = petFK.headR + 0.038 * humanScale;
  const dx = tx - petFK.headCenter.x;
  const dy = ty - petFK.headCenter.y;
  const dz = tz - petFK.headCenter.z;
  const dSkull = Math.hypot(dx, dy, dz);
  // Below the limit the push keeps an 8 mm margin; above it the margin fades in over 16 mm without a step.
  const spare = dSkull - minSkullDist;
  if (spare >= 0.016) return [tx, ty, tz];
  const push = spare <= 0 ? 0.008 - spare : (0.016 - spare) ** 2 / 0.032;
  return [
    tx - petFK.petFwd.x * push * 0.85,
    ty + push * 0.55,
    tz - petFK.petFwd.z * push * 0.85,
  ];
}

// Pure deterministic plan cache for synchronized walk_alongside / greet_approach (bounded FIFO)
const _walkPairCache = new Map();
function getCachedPairPlan(key, builder) {
  if (_walkPairCache.has(key)) return _walkPairCache.get(key);
  const val = builder();
  if (_walkPairCache.size >= 24) {
    const oldest = _walkPairCache.keys().next().value;
    _walkPairCache.delete(oldest);
  }
  _walkPairCache.set(key, val);
  return val;
}

const VALID_INTERACTION_MODES = Object.freeze([
  'pet_standing',
  'pet_seated',
  'walk_alongside',
  'greet_approach',
]);

/**
 * Side-effect-free human-pet interaction controller.
 * Never mutates `humanBase` or `petBase`; returns `{ humanPose, petPose, contacts }`
 * 100% compatible with `human.applyPose(humanPose)` and `pet.applyPose(petPose)`.
 *
 * Modes: `'pet_standing' | 'pet_seated' | 'walk_alongside' | 'greet_approach'`.
 */
export function poseHumanPetInteraction(human, pet, humanBase, petBase, opts = {}) {
  const mode = opts.mode ?? 'pet_standing';
  if (!VALID_INTERACTION_MODES.includes(mode)) {
    throw new RangeError(
      `poseHumanPetInteraction: unknown mode "${mode}" (expected ${VALID_INTERACTION_MODES.join(', ')})`,
    );
  }

  const dH = human.dims;
  const sH = dH.scale;
  const sP = pet.scale;

  // ── Mode 1: Standing Petting (Height-Tiered Stooping) ───
  if (mode === 'pet_standing') {
    const t = opts.t ?? 0;
    const u = clamp(opts.u ?? 1, 0, 1);
    const w = glide(0, 1, u);
    const hand = opts.hand === 1 ? 1 : 0;
    const strokeAmp = opts.strokeAmp ?? 0.032;
    const strokeHz = opts.strokeHz ?? 0.85;

    const humanPose = clonePose(humanBase);
    // Pet arches affectionately into the petting hand & looks warmly up toward human's face
    const humanBaseFK = evalHumanPoseFK(human, humanPose);
    // The stoop is chosen once, from the fully engaged pose. Choosing it from the partial pose would
    // switch tiers partway through the approach.
    const petArchPose = posePetReaction(pet, petBase, 'arch_purr', 1, { t: 0, side: hand === 0 ? 1 : -1 });
    let petPose = posePetReaction(pet, petBase, 'arch_purr', w, { t, side: hand === 0 ? 1 : -1 });
    petPose = posePetIdle(pet, petPose, 'calm', t, {
      amp: 0.45,
      lookAt: [humanBaseFK.headPos.x, humanBaseFK.headPos.y, humanBaseFK.headPos.z],
    });

    const petNomFK = evalPetPoseFK(pet, petArchPose);
    const petFK = evalPetPoseFK(pet, petPose);
    const strokeOff = strokeAmp * sP * (0.5 * Math.sin(tau * strokeHz * t) - 0.5) * w;
    const target = safePetStrokeTarget(petFK, strokeOff, sH);
    // Compute steady stoop depth from the time-invariant arched petZone (plus full stroke margin)
    // so knees & hips stay rock-steady during stroking while the entire stroke arc stays <= 0.90*armReach.
    const nominalTarget = safePetStrokeTarget(petNomFK, -0.5 * strokeAmp * sP, sH);

    const r = humanPose.root;
    const H = dH.height;
    const L_torso = (RIG.lumbarY + RIG.cervicalY) * sH;
    const h_t = nominalTarget[1] - (r.y || 0);

    // Height-tiered stooping kinematics
    let tier;
    let hinge = 0;
    let kneeFlex = 0;
    let hipDz = 0;
    let spineExtraPitch = 0;

    if (h_t >= 0.55 * H) {
      tier = 'stand_reach';
      hinge = clamp((0.72 * H - h_t) / (0.72 * H), 0.05, 0.22);
      kneeFlex = 0.06;
      hipDz = -0.18 * L_torso * Math.sin(hinge);
    } else if (h_t >= 0.30 * H) {
      tier = 'mid_stoop';
      const frac = clamp((0.55 * H - h_t) / (0.25 * H), 0, 1);
      hinge = lerp(0.38, 0.88, frac); // strictly <= 0.90 rad
      kneeFlex = lerp(0.30, 0.50, frac); // 0.3..0.5 rad
      hipDz = -0.35 * L_torso * Math.sin(hinge);
    } else {
      tier = 'deep_stoop';
      const frac = clamp((0.30 * H - h_t) / (0.30 * H), 0, 1);
      hinge = 0.90;
      spineExtraPitch = lerp(0.14, 0.24, frac);
      kneeFlex = lerp(0.68, 1.08, frac);
      hipDz = -0.35 * L_torso * Math.sin(hinge);
    }

    const baseHipY = humanBase.hips.dy;
    const computeHipDrop = (kf) =>
      RIG.thigh * sH * (1 - Math.cos(kf)) + RIG.shin * sH * (1 - Math.cos(kf * 0.82));

    // Direction from human root to pet in local frame for warm torso & head orientation
    const toPetX = nominalTarget[0] - r.x;
    const toPetZ = nominalTarget[2] - r.z;
    const toPetYaw = Math.atan2(toPetX, toPetZ);
    const relYaw = clamp(wrapAngle(toPetYaw - r.yaw), -0.65, 0.65);

    const applyStoop = (curHinge, curKnee, curDz, curExtraPitch, w = 1) => {
      const targetHipY = Math.max(0.36 * dH.hipStand, baseHipY - computeHipDrop(curKnee));
      humanPose.hips.dz = lerp(humanBase.hips.dz || 0, curDz, w);
      const maxLegY = maxHumanHipYForFeet(human, humanPose, 0.980);
      humanPose.hips.dy = Math.min(lerp(baseHipY, targetHipY, w), maxLegY);
      humanPose.hips.pitch = lerp(humanBase.hips.pitch || 0, curHinge * 0.32, w);
      humanPose.spine.pitch = lerp(humanBase.spine.pitch || 0, curHinge * 0.68 + curExtraPitch, w);
      humanPose.spine.yaw = lerp(humanBase.spine.yaw || 0, relYaw * 0.55, w);
      humanPose.spineDistribution = null;
    };

    applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch);

    // Pure iterative reach refinement ensuring arm reach <= 0.90 * armReach & leg reach <= 0.985 * legReach
    const strokeMargin = strokeAmp * sP;
    for (let iter = 0; iter < 8; iter++) {
      const fk = evalHumanPoseFK(human, humanPose);
      const sh = fk.shoulders[hand];
      const dist = Math.hypot(nominalTarget[0] - sh.x, nominalTarget[1] - sh.y, nominalTarget[2] - sh.z) + strokeMargin;
      if (dist <= 0.87 * dH.armReach) break;
      const deficit = dist - 0.85 * dH.armReach;
      if (hinge < 0.90) {
        hinge = Math.min(0.90, hinge + deficit / Math.max(0.2, L_torso));
        hipDz = -0.35 * L_torso * Math.sin(hinge);
      } else {
        spineExtraPitch = Math.min(0.32, spineExtraPitch + deficit * 0.65);
      }
      // Only deepen knee flexion when shoulder is still well above target height
      if (sh.y > nominalTarget[1] + 0.16 * sH) {
        kneeFlex = Math.min(1.22, kneeFlex + deficit * 1.25);
      } else {
        // Already at target height: gently reduce backward COM counter-shift within balance bounds
        hipDz *= 0.80;
      }
      applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch);
    }

    // Clamp hipDz if leg reach exceeds 0.982 * legReach
    const overReach = measureMaxLegReachRatio(human, humanPose) > 0.982;
    if (overReach) hipDz *= 0.65;
    applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch, w);
    if (overReach) humanPose.hips.dy = Math.min(humanPose.hips.dy, maxHumanHipYForFeet(human, humanPose, 0.978));

    const fkFinal = evalHumanPoseFK(human, humanPose);
    const shFinal = fkFinal.shoulders[hand];
    const armDist = Math.hypot(target[0] - shFinal.x, target[1] - shFinal.y, target[2] - shFinal.z);

    // Head looks gently down at the pet's face
    const headDx = petFK.headCenter.x - fkFinal.headPos.x;
    const headDy = petFK.headCenter.y - fkFinal.headPos.y;
    const headDz = petFK.headCenter.z - fkFinal.headPos.z;
    const headHoriz = Math.hypot(headDx, headDz);
    const headPitchTarget = clamp(Math.atan2(-headDy, Math.max(0.1, headHoriz)) - humanPose.spine.pitch - humanPose.hips.pitch, -0.35, 0.55);
    humanPose.head.pitch = lerp(humanBase.head.pitch || 0, headPitchTarget, w);
    humanPose.head.yaw = lerp(humanBase.head.yaw || 0, relYaw * 0.45, w);

    // Palm-down petting hand tracking `petZone`
    const palmQuat = buildPalmDownQuat(target[0] - shFinal.x, target[2] - shFinal.z);
    const fromHand = humanBase.hands[hand];
    humanPose.hands[hand] = {
      ...fromHand,
      pos: [
        lerp(fromHand.pos[0], target[0], w),
        lerp(fromHand.pos[1], target[1], w),
        lerp(fromHand.pos[2], target[2], w),
      ],
      quat: palmQuat,
      hold: w,
      swivel: lerp(fromHand.swivel ?? -0.72, -0.52, w),
      roll: lerp(fromHand.roll ?? -1.32, 0, w),
      shape: blendHandShape(fromHand.shape, HAND_PRESETS.rest_flat, w),
    };

    // Opposite balance hand drops cleanly beside hip/thigh
    const other = 1 - hand;
    const otherSide = other ? 1 : -1;
    const balPos = rootPoint(
      r,
      otherSide * 0.21 * human.build * sH,
      humanPose.hips.dy - 0.14 * sH,
      (humanPose.hips.dz || 0) + 0.08 * sH,
    );
    const fromOther = humanBase.hands[other];
    humanPose.hands[other] = {
      ...fromOther,
      pos: [
        lerp(fromOther.pos[0], balPos[0], w),
        lerp(fromOther.pos[1], balPos[1], w),
        lerp(fromOther.pos[2], balPos[2], w),
      ],
      swivel: lerp(fromOther.swivel ?? -0.72, -0.68, w),
    };

    const skullClearance =
      Math.hypot(target[0] - petFK.headCenter.x, target[1] - petFK.headCenter.y, target[2] - petFK.headCenter.z) -
      petFK.headR;

    return {
      humanPose,
      petPose,
      contacts: {
        mode,
        tier,
        hand,
        target,
        hinge,
        kneeFlex,
        armReachRatio: armDist / dH.armReach,
        maxLegReachRatio: measureMaxLegReachRatio(human, humanPose),
        skullClearance,
      },
    };
  }

  // ── Mode 2: Seated Petting Beside Chair ───────────────────────────────────
  if (mode === 'pet_seated') {
    const t = opts.t ?? 0;
    const u = clamp(opts.u ?? 1, 0, 1);
    const w = glide(0, 1, u);
    const strokeAmp = opts.strokeAmp ?? 0.028;
    const strokeHz = opts.strokeHz ?? 0.80;

    const humanPose = clonePose(humanBase);
    const r = humanPose.root;
    const seatY = opts.seat?.y ?? opts.seatY ?? (r.y + humanBase.hips.dy - dH.seatDrop);

    // Pet sits attentively beside the chair and arches slightly toward the human's hand
    let petPose = posePetSit(pet, petBase.root, 1, t);
    petPose = posePetReaction(pet, petPose, 'arch_purr', w * 0.45, { t });
    const humanBaseFK = evalHumanPoseFK(human, humanPose);
    petPose = posePetIdle(pet, petPose, 'calm', t, {
      amp: 0.35,
      lookAt: [humanBaseFK.headPos.x, humanBaseFK.headPos.y, humanBaseFK.headPos.z],
    });

    const petFK = evalPetPoseFK(pet, petPose);
    const strokeOff = strokeAmp * sP * (0.5 * Math.sin(tau * strokeHz * t) - 0.5) * w;
    const target = safePetStrokeTarget(petFK, strokeOff, sH);
    // The lean is solved once against the engaged pet at mid-stroke, so the trunk stays steady under the hand.
    const petNomFK = evalPetPoseFK(pet, posePetReaction(pet, posePetSit(pet, petBase.root, 1, 0), 'arch_purr', 0.45, { t: 0 }));
    const nominalTarget = safePetStrokeTarget(petNomFK, -0.5 * strokeAmp * sP, sH);

    // Pick nearer hand if not explicitly specified
    const lxAxis = Math.cos(r.yaw);
    const lzAxis = -Math.sin(r.yaw);
    const petLocalX = (target[0] - r.x) * lxAxis + (target[2] - r.z) * lzAxis;
    const hand = opts.hand === 0 || opts.hand === 1 ? opts.hand : petLocalX >= 0 ? 1 : 0;
    const handSide = hand ? 1 : -1;

    // Seated human leans smoothly sideways & slightly forward toward the pet without unseating
    let leanPitch = 0.22;
    let leanRoll = -handSide * 0.16;
    const relYaw = clamp(wrapAngle(Math.atan2(target[0] - r.x, target[2] - r.z) - r.yaw), -0.75, 0.75);

    const applySeatedLean = (pAng, rAng, w = 1) => {
      humanPose.spine.pitch = lerp(humanBase.spine.pitch || 0, pAng, w);
      humanPose.spine.roll = lerp(humanBase.spine.roll || 0, rAng, w);
      humanPose.spine.yaw = lerp(humanBase.spine.yaw || 0, relYaw * 0.45, w);
      humanPose.spineDistribution = null;
    };
    applySeatedLean(leanPitch, leanRoll);

    for (let iter = 0; iter < 5; iter++) {
      const fk = evalHumanPoseFK(human, humanPose);
      const sh = fk.shoulders[hand];
      const dist =
        Math.hypot(nominalTarget[0] - sh.x, nominalTarget[1] - sh.y, nominalTarget[2] - sh.z) + 0.5 * strokeAmp * sP;
      if (dist <= 0.88 * dH.armReach) break;
      const excess = dist - 0.86 * dH.armReach;
      leanPitch = Math.min(0.62, leanPitch + excess * 1.15);
      leanRoll = -handSide * Math.min(0.36, Math.abs(leanRoll) + excess * 0.75);
      applySeatedLean(leanPitch, leanRoll);
    }
    applySeatedLean(leanPitch, leanRoll, w);

    const fkFinal = evalHumanPoseFK(human, humanPose);
    const shFinal = fkFinal.shoulders[hand];
    const armDist = Math.hypot(target[0] - shFinal.x, target[1] - shFinal.y, target[2] - shFinal.z);

    // Head looks warmly down at the pet
    const hDx = petFK.headCenter.x - fkFinal.headPos.x;
    const hDy = petFK.headCenter.y - fkFinal.headPos.y;
    const hDz = petFK.headCenter.z - fkFinal.headPos.z;
    humanPose.head.pitch = lerp(
      humanBase.head.pitch || 0,
      clamp(Math.atan2(-hDy, Math.max(0.1, Math.hypot(hDx, hDz))) - humanPose.spine.pitch, -0.25, 0.55),
      w,
    );
    humanPose.head.yaw = lerp(humanBase.head.yaw || 0, relYaw * 0.55, w);

    // Keep elbow strictly above seat.y!
    const elbowFloor = seatY + 0.055 * sH;
    const palmQuat = buildPalmDownQuat(target[0] - shFinal.x, target[2] - shFinal.z);
    const fromHand = humanBase.hands[hand];
    humanPose.hands[hand] = {
      ...fromHand,
      pos: [
        lerp(fromHand.pos[0], target[0], w),
        lerp(fromHand.pos[1], target[1], w),
        lerp(fromHand.pos[2], target[2], w),
      ],
      quat: palmQuat,
      hold: w,
      floor: elbowFloor,
      swivel: lerp(fromHand.swivel ?? -0.58, -0.52, w),
      roll: lerp(fromHand.roll ?? 0, 0, w),
      shape: blendHandShape(fromHand.shape, HAND_PRESETS.rest_flat, w),
    };

    // Estimate minimum horizontal clearance between human legs and pet torso
    const legPetClearance =
      Math.min(
        Math.hypot(fkFinal.hips[0].x - petFK.thoracicCenter.x, fkFinal.hips[0].z - petFK.thoracicCenter.z),
        Math.hypot(fkFinal.hips[1].x - petFK.thoracicCenter.x, fkFinal.hips[1].z - petFK.thoracicCenter.z),
        Math.hypot(humanPose.feet[0].pos[0] - petFK.thoracicCenter.x, humanPose.feet[0].pos[2] - petFK.thoracicCenter.z),
        Math.hypot(humanPose.feet[1].pos[0] - petFK.thoracicCenter.x, humanPose.feet[1].pos[2] - petFK.thoracicCenter.z),
      ) - (0.075 * sH + pet.dims.chestW * 0.5);

    const skullClearance =
      Math.hypot(target[0] - petFK.headCenter.x, target[1] - petFK.headCenter.y, target[2] - petFK.headCenter.z) -
      petFK.headR;

    return {
      humanPose,
      petPose,
      contacts: {
        mode,
        hand,
        target,
        seatY,
        elbowFloor,
        armReachRatio: armDist / dH.armReach,
        legPetClearance,
        skullClearance,
      },
    };
  }

  // ── Mode 3: Synchronized Curved Walk Alongside ────────────────────────────
  if (mode === 'walk_alongside') {
    const waypoints = opts.waypoints;
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
      throw new RangeError('poseHumanPetInteraction(walk_alongside): expected waypoints array of length >= 2');
    }
    const startFrame = opts.startFrame ?? 0;
    const endFrame = opts.endFrame ?? 240;
    const frame = clamp(opts.frame ?? startFrame, startFrame, endFrame);
    const fps = opts.fps ?? 60;
    const side = opts.side === 1 ? 1 : -1;
    // Centerline separation >= 0.72 m ensures >= 0.42 m lateral clearance even surface-to-surface
    const lateralOffset = Math.max(0.56, opts.lateralOffset ?? 0.72);
    const gait = opts.gait ?? 'walk';
    const cruise = opts.cruise ?? 0.24;

    let humanPlan = opts.humanPlan || null;
    let petPlan = opts.petPlan || null;

    if (!humanPlan || !petPlan) {
      const wpKey = waypoints.map((p) => p.map((v) => Number(v).toFixed(4)).join(',')).join(';');
      const yawKey = `${opts.startYaw ?? 'auto'}|${opts.endYaw ?? 'auto'}`;
      const actorKey = `${human.scale ?? 1}|${human.build ?? 0}|${pet.species}|${pet.variant}|${pet.scale ?? 1}`;
      const cacheKey = `walk|${human.name}|${pet.name}|${actorKey}|${wpKey}|${yawKey}|${startFrame}|${endFrame}|${fps}|${side}|${lateralOffset.toFixed(4)}|${gait}|${cruise}`;
      const pair = getCachedPairPlan(cacheKey, () => {
        const baseCurve = buildWalkCurve(waypoints, opts.startYaw ?? null, opts.endYaw ?? null);
        const samples = 11;
        const petWaypoints = [];
        for (let k = 0; k <= samples; k++) {
          const s = (k / samples) * baseCurve.totalLen;
          const c = baseCurve.sample(s);
          // Local +X (left) = (+cos(yaw), 0, -sin(yaw))
          const ox = c.x + side * lateralOffset * Math.cos(c.yaw);
          const oz = c.z - side * lateralOffset * Math.sin(c.yaw);
          petWaypoints.push([ox, c.y, oz]);
        }
        return {
          humanPlan: planWalk(human, {
            waypoints,
            startFrame,
            endFrame,
            startYaw: opts.startYaw ?? null,
            endYaw: opts.endYaw ?? null,
            fps,
            cruise,
          }),
          petPlan: planPetWalk(pet, {
            waypoints: petWaypoints,
            startFrame,
            endFrame,
            startYaw: opts.startYaw ?? null,
            endYaw: opts.endYaw ?? null,
            gait,
            fps,
            cruise,
          }),
        };
      });
      humanPlan = humanPlan || pair.humanPlan;
      petPlan = petPlan || pair.petPlan;
    }

    const humanPose = clonePose(humanPlan.pose(frame));
    const petPose = clonePetPose(petPlan.pose(frame));

    const dx = petPose.root.x - humanPose.root.x;
    const dz = petPose.root.z - humanPose.root.z;
    const centerDistance = Math.hypot(dx, dz);
    const lx = Math.cos(humanPose.root.yaw);
    const lz = -Math.sin(humanPose.root.yaw);
    const lateralDistance = Math.abs(dx * lx + dz * lz);
    const humanBodyHalf = dH.stance + 0.06 * sH;
    const petBodyHalf = Math.max(pet.dims.chestW * 0.5, pet.dims.shoulderX + pet.dims.pawR);
    const surfaceClearance = Math.max(0, lateralDistance - humanBodyHalf - petBodyHalf);

    return {
      humanPose,
      petPose,
      contacts: {
        mode,
        frame,
        u: (frame - startFrame) / Math.max(1e-6, endFrame - startFrame),
        centerDistance,
        lateralDistance,
        lateralClearance: Math.min(lateralDistance, centerDistance),
        surfaceClearance,
      },
    };
  }

  // ── Mode 4: Greet Approach (Pet Trots -> Halts >= 0.48 m -> Mutual Gaze) ─
  const startFrame = opts.startFrame ?? 0;
  const endFrame = opts.endFrame ?? 180;
  const frame = clamp(opts.frame ?? startFrame, startFrame, endFrame);
  const fps = opts.fps ?? 60;
  const haltDist = Math.max(0.50, opts.haltDist ?? 0.58); // strictly >= 0.48 m
  const trotEndFrac = 0.72;
  const trotEndFrame = startFrame + (endFrame - startFrame) * trotEndFrac;

  const humanPose = clonePose(humanBase);
  const hRoot = humanPose.root;
  const pStart = petBase.root;

  // Direction from human to pet start so pet halts strictly at `haltDist >= 0.48 m` facing human
  const rawDx = pStart.x - hRoot.x;
  const rawDz = pStart.z - hRoot.z;
  const startDist = Math.hypot(rawDx, rawDz);
  const dirX = startDist > 1e-4 ? rawDx / startDist : Math.sin(hRoot.yaw);
  const dirZ = startDist > 1e-4 ? rawDz / startDist : Math.cos(hRoot.yaw);

  const haltX = hRoot.x + dirX * haltDist;
  const haltZ = hRoot.z + dirZ * haltDist;
  const faceHumanYaw = Math.atan2(-dirX, -dirZ);
  const travelDist = Math.hypot(haltX - pStart.x, haltZ - pStart.z);

  let petPose;
  const halted = frame >= trotEndFrame || travelDist < 0.06;
  if (travelDist >= 0.06) {
    const petKey = `${pet.species}|${pet.variant}|${pet.scale ?? 1}`;
    const cacheKey = `greet|${pet.name}|${petKey}|${pStart.x.toFixed(4)},${(pStart.y || 0).toFixed(4)},${pStart.z.toFixed(4)}|${haltX.toFixed(4)},${(hRoot.y || 0).toFixed(4)},${haltZ.toFixed(4)}|${startFrame}|${trotEndFrame.toFixed(2)}|${fps}`;
    const greetPlan = getCachedPairPlan(cacheKey, () =>
      planPetWalk(pet, {
        waypoints: [
          [pStart.x, pStart.y || 0, pStart.z],
          [haltX, hRoot.y || 0, haltZ],
        ],
        startFrame,
        endFrame: trotEndFrame,
        gait: 'trot',
        fps,
        startYaw: faceHumanYaw,
        endYaw: faceHumanYaw,
        cruise: 0.20,
      }),
    );
    petPose = clonePetPose(greetPlan.pose(Math.min(frame, trotEndFrame)));
  } else {
    petPose = pet.restPose({ x: haltX, y: hRoot.y || 0, z: haltZ, yaw: faceHumanYaw });
  }

  const u = (frame - startFrame) / Math.max(1e-6, endFrame - startFrame);
  const greetW = glide(0.62, 0.94, u);
  const tSec = frame / fps;

  // After halting (and ramping in near arrival), pet wags happily & looks UP at human's head
  const humanFKPre = evalHumanPoseFK(human, humanPose);
  if (greetW > 1e-4) {
    petPose = posePetReaction(pet, petPose, 'happy_wag', greetW, { t: tSec });
  }
  petPose = posePetIdle(pet, petPose, halted ? 'playful' : 'alert', tSec, {
    amp: halted ? 0.85 : 0.35,
    lookAt: [humanFKPre.headPos.x, humanFKPre.headPos.y, humanFKPre.headPos.z],
  });

  // Human looks DOWN toward approaching pet and warmly acknowledges with slight lean & gentle open hand
  const petFK = evalPetPoseFK(pet, petPose);
  const ackW = glide(0.15, 0.88, u);
  const toPetYaw = Math.atan2(petFK.headCenter.x - hRoot.x, petFK.headCenter.z - hRoot.z);
  const relYaw = clamp(wrapAngle(toPetYaw - hRoot.yaw), -0.78, 0.78);
  const downPitch = clamp(
    Math.atan2(humanFKPre.headPos.y - petFK.headCenter.y, Math.max(0.2, Math.hypot(petFK.headCenter.x - humanFKPre.headPos.x, petFK.headCenter.z - humanFKPre.headPos.z))),
    0.15,
    0.68,
  );

  humanPose.spine.yaw = lerp(humanBase.spine.yaw || 0, relYaw * 0.35, ackW);
  humanPose.spine.pitch = lerp(humanBase.spine.pitch || 0, 0.09, ackW);
  humanPose.head.yaw = lerp(humanBase.head.yaw || 0, relYaw * 0.65, ackW);
  humanPose.head.pitch = lerp(humanBase.head.pitch || 0, downPitch - 0.08, ackW);
  humanPose.spineDistribution = null;

  // Welcoming lower-chest hand acknowledgement
  const hand = opts.hand === 1 ? 1 : 0;
  const handSide = hand ? 1 : -1;
  const waveW = glide(0.58, 0.92, u);
  const ackHandPos = rootPoint(
    hRoot,
    handSide * 0.19 * human.build * sH,
    humanPose.hips.dy - 0.06 * sH,
    0.26 * sH,
  );
  const fromHand = humanBase.hands[hand];
  humanPose.hands[hand] = {
    ...fromHand,
    pos: [
      lerp(fromHand.pos[0], ackHandPos[0], waveW),
      lerp(fromHand.pos[1], ackHandPos[1], waveW),
      lerp(fromHand.pos[2], ackHandPos[2], waveW),
    ],
    swivel: lerp(fromHand.swivel ?? -0.72, -0.58, waveW),
    shape: blendHandShape(fromHand.shape, HAND_PRESETS.open_gesture, waveW),
  };

  const distance = Math.hypot(petPose.root.x - hRoot.x, petPose.root.z - hRoot.z);

  return {
    humanPose,
    petPose,
    contacts: {
      mode,
      frame,
      u,
      distance,
      haltDist,
      halted,
      petLookingUp: petPose.neck.pitch + petPose.head.pitch < -0.05,
      humanLookingDown: humanPose.head.pitch + humanPose.spine.pitch > 0.15,
    },
  };
}

// ── Frozen Catalog Manifest ─────────────────────────────────────────────────

export const PET_CATALOG = Object.freeze({
  PET_SPECIES,
  PET_GAITS,
  PET_COAT_SWATCHES,
  createPet,
  createCat,
  createDog,
  clonePetPose,
  blendPetPose,
  evalQuadrupedGait,
  posePetIdle,
  planPetWalk,
  applyPetWalk,
  posePetSit,
  posePetCurlSleep,
  posePetStretch,
  posePetEat,
  posePetReaction,
  poseHumanPetInteraction,
  extractPetCapsules,
});
