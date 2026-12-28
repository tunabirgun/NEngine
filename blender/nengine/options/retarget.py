# SPDX-License-Identifier: GPL-3.0-or-later
"""Retarget NEngine's natural walk onto any user-supplied humanoid armature (Rigify, Mixamo, generic).

Maps bones by name (reporting every missing required bone clearly), measures actual limb lengths and
rest-pose frames directly from the rig's bones, removes T-pose / A-pose / arbitrary bone-roll
differences, and re-solves 2-bone leg & arm IK in the user rig's exact proportions.
"""
from dataclasses import dataclass
from math import cos, hypot, sin, sqrt
import re

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix
import numpy as np

from ..scene.rig import C, CONVERT
from ..solver.gait import ANKLE, BALL, HEEL, SCALE, SHIN, THIGH, TOE, clamp
from ..solver.hands import DIGITS
from ..solver.rig import X, Y, Z, align, along, cross3, limb, matrix, rx, ry, rz, two_bone

# Canonical required slots and human-readable names for crisp error reporting.
REQUIRED_SLOTS = (
    ('hips', 'Hips / Pelvis (hips, DEF-spine, Hips)'),
    ('spine', 'Lower Spine (lumbar, DEF-spine.001, Spine)'),
    ('chest', 'Upper Spine / Chest (thoracic, DEF-spine.002/003, Spine2)'),
    ('head', 'Head (head, DEF-spine.006, Head)'),
    ('thighR', 'Right Thigh (thighR, DEF-thigh.R, RightUpLeg)'),
    ('thighL', 'Left Thigh (thighL, DEF-thigh.L, LeftUpLeg)'),
    ('shinR', 'Right Shin (shinR, DEF-shin.R, RightLeg)'),
    ('shinL', 'Left Shin (shinL, DEF-shin.L, LeftLeg)'),
    ('footR', 'Right Foot (ankleR, DEF-foot.R, RightFoot)'),
    ('footL', 'Left Foot (ankleL, DEF-foot.L, LeftFoot)'),
    ('upperR', 'Right Upper Arm (upperR, DEF-upper_arm.R, RightArm)'),
    ('upperL', 'Left Upper Arm (upperL, DEF-upper_arm.L, LeftArm)'),
    ('forearmR', 'Right Forearm (forearmR, DEF-forearm.R, RightForeArm)'),
    ('forearmL', 'Left Forearm (forearmL, DEF-forearm.L, LeftForeArm)'),
    ('handR', 'Right Hand (handR, DEF-hand.R, RightHand)'),
    ('handL', 'Left Hand (handL, DEF-hand.L, LeftHand)'),
)

OPTIONAL_SLOTS = (
    'root', 'neck', 'toeR', 'toeL', 'shoulderR', 'shoulderL',
    'spine_mid',
)

_PREFIX_RE = re.compile(r'^(?:mixamorig\d*[:_]?|bip0*\d*[_\s-]?|valvebiped[_\s-]?|cc_base_|j_bip_[clr]_)', re.I)


def _norm(name: str) -> str:
    s = name.strip()
    s = _PREFIX_RE.sub('', s)
    return s.lower()


def _strip_rigify_prefix(name: str) -> tuple[str, int]:
    """Return `(base_lower, priority)` where DEF- bones outrank ORG-/MCH- bones on Rigify rigs."""
    low = name.lower()
    if low.startswith('def-'):
        return low[4:], 3
    if low.startswith('org-'):
        return low[4:], 1
    if low.startswith('mch-') or low.startswith('ctrl-') or low.startswith('vis-'):
        return low[4:], 0
    return low, 2


def _bone_side(name: str) -> str | None:
    """Detect bone side `'R'` or `'L'` from suffix (`.R`, `_R`, `R`) or prefix (`Right`, `Left`)."""
    raw = _PREFIX_RE.sub('', name.strip())
    low = raw.lower()
    if re.search(r'(?:[._\-\s]r|right)$', low) or re.match(r'^(?:def-|org-)?(?:right|r[._\-])', low):
        return 'R'
    if re.search(r'(?:[._\-\s]l|left)$', low) or re.match(r'^(?:def-|org-)?(?:left|l[._\-])', low):
        return 'L'
    # CamelCase suffix like `thighR`, `handL`, `UpperArmR`
    if len(raw) >= 2 and raw[-1] in ('R', 'L') and raw[-2].islower():
        return raw[-1]
    if 'right' in low and 'left' not in low:
        return 'R'
    if 'left' in low and 'right' not in low:
        return 'L'
    return None


def _base_no_side(name: str) -> str:
    base, _ = _strip_rigify_prefix(_norm(name))
    base = re.sub(r'^(?:right|left)[._\-\s]?', '', base)
    base = re.sub(r'[._\-\s]?(?:right|left)$', '', base)
    base = re.sub(r'[._\-\s][rl]$', '', base)
    # Strip single trailing r/l only for known NEngine compact names
    if base in ('thighr', 'thighl', 'shinr', 'shinl', 'ankler', 'anklel', 'toer', 'toel',
                'upperr', 'upperl', 'forearmr', 'forearml', 'handr', 'handl',
                'shoulderr', 'shoulderl', 'hipr', 'hipl', 'kneer', 'kneel', 'wristr', 'wristl'):
        base = base[:-1]
    return re.sub(r'[^a-z0-9.]+', '_', base).strip('_')


def _pick_best(bones, pred):
    best = None
    best_score = -1
    for b in bones:
        _, pri = _strip_rigify_prefix(b.name)
        if pri == 0:
            continue
        score = pred(b, pri)
        if score > best_score:
            best_score = score
            best = b.name
    return best if best_score > 0 else None


def detect_rig_mapping(rig) -> dict[str, str]:
    """Map canonical humanoid slots onto `rig.data.bones` for NEngine, Rigify, Mixamo, and generic rigs.

    Raises `ValueError` naming every missing required bone when the armature cannot be mapped.
    """
    if rig is None or rig.type != 'ARMATURE' or not rig.data or not rig.data.bones:
        raise ValueError("Select an Armature object first")

    bones = list(rig.data.bones)
    names = {b.name for b in bones}
    mapping: dict[str, str] = {}

    # 1. Exact NEngine native rig fast path
    native_req = {
        'hips': 'hips', 'spine': 'lumbar', 'chest': 'thoracic', 'neck': 'cervical', 'head': 'head',
        'thighR': 'thighR', 'thighL': 'thighL', 'shinR': 'shinR', 'shinL': 'shinL',
        'footR': 'ankleR', 'footL': 'ankleL', 'toeR': 'toeR', 'toeL': 'toeL',
        'upperR': 'upperR', 'upperL': 'upperL', 'forearmR': 'forearmR', 'forearmL': 'forearmL',
        'handR': 'handR', 'handL': 'handL',
    }
    if all(v in names for k, v in native_req.items() if k not in ('neck', 'toeR', 'toeL')):
        for slot, bn in native_req.items():
            if bn in names:
                mapping[slot] = bn
        if 'root' in names:
            mapping['root'] = 'root'
        for side in 'RL':
            for digit in DIGITS:
                for k in (1, 2, 3):
                    fn = f'hand{side}_{digit}{k}'
                    if fn in names:
                        mapping[fn] = fn
        return mapping

    # 2. Rigify numbered spine chain detection (`DEF-spine` .. `DEF-spine.006` or plain `spine` .. `spine.006`)
    rigify_spine = {}
    for b in bones:
        base, pri = _strip_rigify_prefix(b.name)
        if pri == 0:
            continue
        m = re.match(r'^spine(?:\.(\d+))?$', base)
        if m:
            idx = int(m.group(1)) if m.group(1) else 0
            cur = rigify_spine.get(idx)
            if cur is None or pri > cur[1]:
                rigify_spine[idx] = (b.name, pri)

    if len(rigify_spine) >= 4:
        # Standard Rigify metarig / generated rig:
        # 0=pelvis/hips, 1=lower spine, 2=mid spine, 3=chest, 4=neck, 5=neck_top, 6=head
        idxs = sorted(rigify_spine)
        mapping['hips'] = rigify_spine[idxs[0]][0]
        mapping['head'] = rigify_spine[idxs[-1]][0]
        if len(idxs) >= 7:
            mapping['spine'] = rigify_spine[idxs[1]][0]
            mapping['spine_mid'] = rigify_spine[idxs[2]][0]
            mapping['chest'] = rigify_spine[idxs[3]][0]
            mapping['neck'] = rigify_spine[idxs[4]][0]
        elif len(idxs) >= 5:
            mapping['spine'] = rigify_spine[idxs[1]][0]
            mapping['chest'] = rigify_spine[idxs[2]][0]
            mapping['neck'] = rigify_spine[idxs[3]][0]
        else:
            mapping['spine'] = rigify_spine[idxs[1]][0]
            mapping['chest'] = rigify_spine[idxs[2]][0]

    # 3. Generic / Mixamo / Unity / Unreal / Blender humanoid matching
    def _match_center(tokens, forbid=()):
        def pred(b, pri):
            if _bone_side(b.name) is not None:
                return 0
            base = _base_no_side(b.name)
            if any(f in base for f in forbid):
                return 0
            for rank, tok in enumerate(tokens):
                if base == tok:
                    return 100 * pri - rank * 5
            for rank, tok in enumerate(tokens):
                if tok in base:
                    return 40 * pri - rank * 3
            return 0
        return _pick_best(bones, pred)

    if 'hips' not in mapping:
        m_hips = _match_center(('hips', 'pelvis', 'hip', 'cog', 'torso', 'spine'), forbid=('head', 'neck', 'chest'))
        if m_hips:
            mapping['hips'] = m_hips
    if 'head' not in mapping:
        m_head = _match_center(('head', 'cranium', 'skull'), forbid=('end', 'top', 'tip', 'eye'))
        if m_head:
            mapping['head'] = m_head
    if 'neck' not in mapping:
        m_neck = _match_center(('neck', 'cervical', 'neck1', 'neck_01'), forbid=('head',))
        if m_neck:
            mapping['neck'] = m_neck
    if 'chest' not in mapping:
        m_chest = _match_center(('chest', 'upperchest', 'thoracic', 'spine2', 'spine_02', 'spine_2', 'spine1', 'spine_01'),
                                forbid=('pelvis', 'hip'))
        if m_chest and m_chest != mapping.get('hips'):
            mapping['chest'] = m_chest
    if 'spine' not in mapping:
        m_spine = _match_center(('lumbar', 'spine', 'spine0', 'spine_00', 'spine_01', 'spine1', 'abdomen', 'waist', 'belly'),
                                forbid=('pelvis', 'hip', 'head', 'neck'))
        if m_spine and m_spine not in (mapping.get('hips'), mapping.get('chest')):
            mapping['spine'] = m_spine
        elif 'chest' in mapping:
            # 2-bone spine fallback (hips -> chest -> head)
            p_b = rig.data.bones[mapping['chest']].parent
            if p_b and p_b.name != mapping.get('hips'):
                mapping['spine'] = p_b.name
            else:
                mapping['spine'] = mapping['chest']
    if 'root' not in mapping:
        m_root = _match_center(('root', 'armature'), forbid=('head', 'hand', 'foot'))
        if m_root and m_root not in mapping.values():
            mapping['root'] = m_root

    def _match_sided(side, exact_tokens, sub_tokens=(), forbid=()):
        def pred(b, pri):
            if _bone_side(b.name) != side:
                return 0
            base = _base_no_side(b.name)
            if any(f in base for f in forbid):
                return 0
            # Prefer primary segment (.001 excluded if unnumbered or .001 is upper)
            for rank, tok in enumerate(exact_tokens):
                if base == tok:
                    return 120 * pri - rank * 5
            for rank, tok in enumerate(sub_tokens):
                if tok in base:
                    return 50 * pri - rank * 3
            return 0
        return _pick_best(bones, pred)

    for side in ('R', 'L'):
        mapping_s = {
            f'thigh{side}': _match_sided(
                side,
                ('thigh', 'upleg', 'upperleg', 'upper_leg', 'femur', 'thigh_01', 'thigh.001'),
                ('thigh', 'upleg', 'upper_leg', 'femur'),
                forbid=('twist', 'end', 'ik', 'fk', 'tweak', 'pole'),
            ),
            f'shin{side}': _match_sided(
                side,
                ('shin', 'calf', 'lowerleg', 'lower_leg', 'leg', 'tibia', 'shin_01', 'shin.001'),
                ('shin', 'calf', 'lowerleg', 'lower_leg', 'tibia'),
                forbid=('upleg', 'upper', 'twist', 'end', 'ik', 'fk', 'tweak', 'pole'),
            ),
            f'foot{side}': _match_sided(
                side,
                ('foot', 'ankle', 'foot_01'),
                ('foot', 'ankle'),
                forbid=('toe', 'ball', 'heel', 'end', 'ik', 'fk', 'tweak', 'roll'),
            ),
            f'toe{side}': _match_sided(
                side,
                ('toe', 'toebase', 'toe_base', 'toes', 'ball', 'foot_toe'),
                ('toe',),
                forbid=('end', 'tip', 'ik', 'fk', 'tweak'),
            ),
            f'upper{side}': _match_sided(
                side,
                ('upper_arm', 'upperarm', 'arm', 'humerus', 'upper', 'upper_arm.001', 'upperarm_01'),
                ('upper_arm', 'upperarm', 'humerus'),
                forbid=('forearm', 'lower', 'twist', 'ik', 'fk', 'tweak', 'pole'),
            ),
            f'forearm{side}': _match_sided(
                side,
                ('forearm', 'fore_arm', 'lowerarm', 'lower_arm', 'ulna', 'radius', 'forearm.001', 'forearm_01'),
                ('forearm', 'lowerarm', 'lower_arm'),
                forbid=('twist', 'ik', 'fk', 'tweak', 'pole'),
            ),
            f'hand{side}': _match_sided(
                side,
                ('hand', 'wrist', 'palm'),
                ('hand', 'wrist'),
                forbid=('thumb', 'index', 'middle', 'ring', 'pinky', 'little', 'end', 'ik', 'fk', 'tweak'),
            ),
            f'shoulder{side}': _match_sided(
                side,
                ('shoulder', 'clavicle', 'collar'),
                ('clavicle', 'shoulder'),
                forbid=('ik', 'fk', 'tweak'),
            ),
        }
        for slot, bn in mapping_s.items():
            if bn:
                mapping[slot] = bn

        # Optional Rigify / Mixamo fingers
        digit_aliases = {
            'thumb': ('thumb',),
            'index': ('f_index', 'index', 'handindex'),
            'middle': ('f_middle', 'middle', 'handmiddle'),
            'ring': ('f_ring', 'ring', 'handring'),
            'little': ('f_pinky', 'pinky', 'little', 'handpinky', 'handlittle'),
        }
        for digit, aliases in digit_aliases.items():
            for seg in (1, 2, 3):
                pat = tuple(f'{a}.{seg:02d}' for a in aliases) + tuple(f'{a}{seg}' for a in aliases) + tuple(f'{a}_{seg:02d}' for a in aliases) + tuple(f'{a}_{seg}' for a in aliases)
                bn = _match_sided(side, pat, (), forbid=('end', 'tip', '04', 'tweak', 'ik', 'fk'))
                if bn:
                    mapping[f'hand{side}_{digit}{seg}'] = bn

    missing = [desc for slot, desc in REQUIRED_SLOTS if slot not in mapping]
    if missing:
        raise ValueError(
            f"Cannot use rig '{rig.name}' — missing {len(missing)} required bone(s): "
            + "; ".join(missing)
        )
    return mapping


@dataclass
class RigProfile:
    """Measured proportions, rest-pose canonical alignment, and bone mapping of a user armature."""
    mapping: dict[str, str]
    facing_sign: float  # +1 if rig faces Blender -Y (engine +Z); -1 if rig faces Blender +Y
    convert: Matrix     # 4x4 engine-to-Blender-local conversion for this rig
    thigh_len: float
    shin_len: float
    leg_len: float
    ankle_h: float
    foot_len: float
    hip_w: float
    hip_rest_y: float
    floor_y: float
    upper_arm_len: float
    forearm_len: float
    arm_len: float
    height_equiv: float
    leg_scale: float
    rest_eng: dict[str, np.ndarray]   # canonical engine 4x4 rest frame per mapped slot
    axis_off: dict[str, Matrix]       # constant rest->bone axis conversion per mapped slot
    rest_bones: dict[str, np.ndarray] # raw bone head/tail in canonical engine coords


def _canon_frame(y_dir, z_hint):
    """Build right-handed orthonormal frame `(x, y, z)` with `y` along bone and `z` closest to `z_hint`."""
    y = y_dir / max(1e-8, float(np.linalg.norm(y_dir)))
    z = z_hint - float(z_hint @ y) * y
    zn = float(np.linalg.norm(z))
    if zn < 1e-5:
        fb = X if abs(float(y[0])) < 0.8 else Y
        z = fb - float(fb @ y) * y
        z /= max(1e-8, float(np.linalg.norm(z)))
    else:
        z /= zn
    x = cross3(y, z)
    xn = float(np.linalg.norm(x))
    x = x / xn if xn > 1e-8 else X.copy()
    z = cross3(x, y)
    return np.column_stack((x, y, z))


def _child_mesh_floor_z(rig):
    """Lowest vertex Z in armature local space across any mesh deformed by `rig`, or None."""
    z_min = None
    inv = rig.matrix_world.inverted()
    for obj in bpy.data.objects:
        if obj.type != 'MESH' or not obj.data.vertices:
            continue
        linked = (obj.parent == rig) or any(m.type == 'ARMATURE' and m.object == rig for m in obj.modifiers)
        if not linked:
            continue
        rel = inv @ obj.matrix_world
        m = np.array(rel, dtype=float)
        co = np.empty(len(obj.data.vertices) * 3, dtype=float)
        obj.data.vertices.foreach_get('co', co)
        pts = co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
        vz = float(pts[:, 2].min())
        z_min = vz if z_min is None else min(z_min, vz)
    return z_min


def measure_rig_proportions(rig, mapping: dict[str, str] | None = None) -> RigProfile:
    """Measure exact limb lengths, floor contact height, and rest-pose frames from `rig.data.bones`."""
    mp = mapping if mapping is not None else detect_rig_mapping(rig)
    bones = rig.data.bones

    # Detect whether rig faces Blender -Y (L on +X, standard) or Blender +Y (L on -X)
    hx_r = float(bones[mp['thighR']].head_local.x)
    hx_l = float(bones[mp['thighL']].head_local.x)
    facing_sign = 1.0 if hx_l >= hx_r else -1.0
    if facing_sign > 0.0:
        conv = CONVERT.copy()
    else:
        conv = Matrix.Rotation(np.pi, 4, 'Z') @ CONVERT
    conv_inv = conv.inverted()

    def _to_eng(vec3):
        p = conv_inv @ vec3
        return np.array((float(p.x), float(p.y), float(p.z)), dtype=float)

    def _ht(slot):
        b = bones[mp[slot]]
        return _to_eng(b.head_local), _to_eng(b.tail_local)

    hipR_h, _ = _ht('thighR')
    hipL_h, _ = _ht('thighL')
    knR_h, _ = _ht('shinR')
    knL_h, _ = _ht('shinL')
    ankR_h, ankR_t = _ht('footR')
    ankL_h, ankL_t = _ht('footL')
    shR_h, _ = _ht('upperR')
    shL_h, _ = _ht('upperL')
    elR_h, _ = _ht('forearmR')
    elL_h, _ = _ht('forearmL')
    wrR_h, _ = _ht('handR')
    wrL_h, _ = _ht('handL')

    thigh_len = 0.5 * (float(np.linalg.norm(knR_h - hipR_h)) + float(np.linalg.norm(knL_h - hipL_h)))
    shin_len = 0.5 * (float(np.linalg.norm(ankR_h - knR_h)) + float(np.linalg.norm(ankL_h - knL_h)))
    leg_len = max(0.20, thigh_len + shin_len)
    leg_scale = leg_len / (THIGH + SHIN)
    hip_w = max(0.04, 0.5 * float(np.linalg.norm(hipL_h - hipR_h)))

    upper_arm_len = 0.5 * (float(np.linalg.norm(elR_h - shR_h)) + float(np.linalg.norm(elL_h - shL_h)))
    forearm_len = 0.5 * (float(np.linalg.norm(wrR_h - elR_h)) + float(np.linalg.norm(wrL_h - elL_h)))
    arm_len = max(0.15, upper_arm_len + forearm_len)

    ank_y = 0.5 * (ankR_h[1] + ankL_h[1])
    mesh_floor = _child_mesh_floor_z(rig)
    if mesh_floor is not None and mesh_floor < ank_y - 0.015:
        floor_y = float(mesh_floor)
    else:
        # Use toe tip Y if lower than ankle, otherwise canonical ankle height proportion
        toe_ys = []
        for s in ('R', 'L'):
            if 'toe' + s in mp:
                th, tt = _ht('toe' + s)
                toe_ys.extend([th[1], tt[1]])
            else:
                _, ft = _ht('foot' + s)
                toe_ys.append(ft[1])
        est_floor = ank_y - ANKLE * leg_scale
        floor_y = min(est_floor, min(toe_ys)) if toe_ys else est_floor
    ankle_h = max(0.03, ank_y - floor_y)

    # Measure foot length (ankle to ball/toe)
    foot_lens = []
    for s, (ah, at) in (('R', (ankR_h, ankR_t)), ('L', (ankL_h, ankL_t))):
        if 'toe' + s in mp:
            th, _ = _ht('toe' + s)
            foot_lens.append(float(hypot(th[0] - ah[0], th[2] - ah[2])))
        else:
            foot_lens.append(float(hypot(at[0] - ah[0], at[2] - ah[2])))
    foot_len = max(0.05, float(np.mean(foot_lens))) if foot_lens else BALL * leg_scale

    hip_rest_y = 0.5 * (hipR_h[1] + hipL_h[1]) - floor_y
    height_equiv = 1.72 * leg_scale

    # Build canonical engine rest frames for every mapped bone so T-pose, A-pose, and arbitrary
    # bone rolls are cleanly removed with ZERO axial twist!
    rest_eng: dict[str, np.ndarray] = {}
    axis_off: dict[str, Matrix] = {}
    rest_bones: dict[str, np.ndarray] = {}

    for slot, bname in mp.items():
        b = bones[bname]
        h_e = _to_eng(b.head_local)
        t_e = _to_eng(b.tail_local)
        rest_bones[slot] = np.vstack((h_e, t_e))
        d_e = t_e - h_e
        dn = float(np.linalg.norm(d_e))
        if dn < 1e-6:
            d_e = Y.copy()
        if slot in ('root', 'hips', 'spine', 'spine_mid', 'chest', 'neck', 'head'):
            # Torso chain: +Y along bone up, +Z forward
            r_c = _canon_frame(d_e, Z)
        elif slot in ('footR', 'footL', 'toeR', 'toeL'):
            # Foot/toe chain: engine foot frame has +Z forward along foot, +Y up, +X left
            # (canonical ankle frame is identity aligned to engine world axes at standing rest!)
            r_c = np.eye(3, dtype=float)
        elif slot.startswith('shoulder'):
            r_c = _canon_frame(d_e, Z)
        elif slot.startswith('hand') and '_' in slot:
            # Finger phalanges: +Z along bone, +Y dorsal
            z_f = d_e / max(1e-8, dn)
            y_f = Y - float(Y @ z_f) * z_f
            yn = float(np.linalg.norm(y_f))
            y_f = y_f / yn if yn > 1e-5 else Z.copy()
            x_f = cross3(y_f, z_f)
            r_c = np.column_stack((x_f, y_f, z_f))
        else:
            # Limbs (thigh, shin, upper, forearm, hand):
            # +Y along bone (head -> tail), -Z forward-facing back axis so T-pose/A-pose/hanging
            # arms all rotate cleanly in the frontal XY plane with ZERO twist!
            r_c = _canon_frame(d_e, -Z)

        m_rest = matrix(h_e, r_c)
        rest_eng[slot] = m_rest
        axis_off[slot] = Matrix(m_rest).inverted() @ conv_inv @ b.matrix_local

    return RigProfile(
        mapping=mp,
        facing_sign=facing_sign,
        convert=conv,
        thigh_len=thigh_len,
        shin_len=shin_len,
        leg_len=leg_len,
        ankle_h=ankle_h,
        foot_len=foot_len,
        hip_w=hip_w,
        hip_rest_y=hip_rest_y,
        floor_y=floor_y,
        upper_arm_len=upper_arm_len,
        forearm_len=forearm_len,
        arm_len=arm_len,
        height_equiv=height_equiv,
        leg_scale=leg_scale,
        rest_eng=rest_eng,
        axis_off=axis_off,
        rest_bones=rest_bones,
    )


def _eval_retarget_pose(plan, prof: RigProfile, frame: float) -> dict[str, np.ndarray]:
    """Compute canonical engine 4x4 target transforms for every mapped slot of `prof` at `frame`."""
    steps = getattr(plan, 'steps', plan)
    pose = plan.pose(frame)
    j = pose.joints
    mp = prof.mapping
    s_leg = prof.leg_scale
    s_arm = prof.arm_len / ((0.321 + 0.347) * SCALE)
    out: dict[str, np.ndarray] = {}

    # 1. Pelvis / Hips position & rotation (preserving exact ground elevation & tall standing height!)
    # Shift vertical pelvis offset so user rig stands cleanly at its measured `ankle_h + thigh + shin`
    solver_hip_p = j['hips'][:3, 3]
    r_hips = j['hips'][:3, :3]
    # Vertical offset: keep exact height above ground matching user's ankle_h + leg_len!
    solver_rest_hip = ANKLE + THIGH + SHIN - 0.0020 * SCALE
    user_rest_hip = prof.ankle_h + prof.thigh_len + prof.shin_len - 0.0020 * s_leg * SCALE
    y_shift = user_rest_hip - solver_rest_hip * s_leg
    hips_pos = np.array((solver_hip_p[0] * s_leg, solver_hip_p[1] * s_leg + y_shift, solver_hip_p[2] * s_leg))

    if 'root' in mp:
        out['root'] = matrix(np.array((hips_pos[0], 0.0, hips_pos[2])), np.eye(3))
    out['hips'] = matrix(hips_pos, r_hips @ prof.rest_eng['hips'][:3, :3])

    # 2. Spine chain (`spine`, optional `spine_mid`, `chest`, optional `neck`, `head`)
    # Preserve user rig's exact rest bone lengths while applying solver's exact world torso rotations!
    r_lum_d = j['lumbar'][:3, :3]
    r_tho_d = j['thoracic'][:3, :3]
    r_cer_d = j['cervical'][:3, :3]
    r_hd_d = j['head'][:3, :3]

    def _chain_slot(slot, parent_slot, r_delta):
        p_rest = prof.rest_eng[parent_slot]
        c_rest = prof.rest_eng[slot]
        rel_off = np.linalg.solve(p_rest[:3, :3], c_rest[:3, 3] - p_rest[:3, 3])
        p_cur = out[parent_slot]
        pos = p_cur[:3, 3] + p_cur[:3, :3] @ rel_off
        out[slot] = matrix(pos, r_delta @ c_rest[:3, :3])

    _chain_slot('spine', 'hips', r_lum_d)
    if 'spine_mid' in mp:
        # Mid-spine blends lumbar and thoracic rotation cleanly
        m_mid = 0.5 * (r_lum_d + r_tho_d)
        u, _, vt = np.linalg.svd(m_mid)
        r_mid = u @ vt
        if np.linalg.det(r_mid) < 0.0:
            u[:, -1] *= -1.0
            r_mid = u @ vt
        _chain_slot('spine_mid', 'spine', r_mid)
        _chain_slot('chest', 'spine_mid', r_tho_d)
    elif mp['spine'] != mp['chest']:
        _chain_slot('chest', 'spine', r_tho_d)
    else:
        out['chest'] = out['spine']

    if 'neck' in mp:
        _chain_slot('neck', 'chest', r_cer_d)
        _chain_slot('head', 'neck', r_hd_d)
    else:
        _chain_slot('head', 'chest', r_hd_d)

    # 3. Legs: re-solve 2-bone IK in the user rig's EXACT `(thigh_len, shin_len, ankle_h, hip_w)`!
    # Guarantee reachable pelvis height if user rig has unusually short legs vs wide stance
    hips_r_cur = r_hips
    hip_world = {}
    ank_targets = {}
    foot_rots = {}
    foot_bends = {}
    knee_poles = {}
    for idx, side in enumerate('RL'):
        rel_hip = prof.rest_bones['thigh' + side][0] - prof.rest_eng['hips'][:3, 3]
        hp_w = hips_pos + hips_r_cur @ rel_hip
        hip_world[side] = hp_w

        # Compute exact scaled sole-to-ankle target matching solver's planted foot!
        foot_obj = steps.foot(idx, frame) if hasattr(steps, 'foot') else None
        m_ank_s = j['ankle' + side]
        r_ank = m_ank_s[:3, :3]
        if foot_obj is not None:
            sole_p = np.asarray(foot_obj.pos, dtype=float) * s_leg
            # Match exact ankle offset above the planted sole using USER's measured `ankle_h`!
            # Solver foot has ankle at sole + r_ank @ (0, ANKLE, 0) adjusted by rocker pivot.
            s_ank_off = j['ankle' + side][:3, 3] - np.asarray(foot_obj.pos, dtype=float)
            # Scale horizontal offset by s_leg, vertical ankle height by prof.ankle_h / ANKLE!
            ank_y_scale = prof.ankle_h / ANKLE
            ank_w = np.array((
                sole_p[0] + s_ank_off[0] * s_leg,
                sole_p[1] + s_ank_off[1] * ank_y_scale,
                sole_p[2] + s_ank_off[2] * s_leg,
            ))
            foot_bends[side] = float(foot_obj.bend)
        else:
            ank_w = m_ank_s[:3, 3] * s_leg + np.array((0.0, y_shift, 0.0))
            foot_bends[side] = 0.0
        ank_targets[side] = ank_w
        foot_rots[side] = r_ank
        # Knee bend pole from solver's knee direction
        s_hp = j['hip' + side][:3, 3]
        s_kn = j['knee' + side][:3, 3]
        s_an = j['ankle' + side][:3, 3]
        k_vec = s_kn - 0.5 * (s_hp + s_an)
        if float(np.linalg.norm(k_vec)) < 1e-4:
            k_vec = r_ank @ Z
        knee_poles[side] = k_vec

    # Softly lower pelvis ONLY if either foot exceeds 99.6% of user leg reach (never locks or slips!)
    max_reach = 0.996 * (prof.thigh_len + prof.shin_len)
    drop_y = 0.0
    for side in ('R', 'L'):
        d_vec = ank_targets[side] - hip_world[side]
        d_xz = hypot(float(d_vec[0]), float(d_vec[2]))
        if d_xz < max_reach:
            max_dy = sqrt(max_reach * max_reach - d_xz * d_xz)
            excess = (hip_world[side][1] - ank_targets[side][1]) - max_dy
            if excess > drop_y:
                drop_y = excess
    if drop_y > 1e-5:
        for slot in ('hips', 'spine', 'spine_mid', 'chest', 'neck', 'head'):
            if slot in out:
                out[slot] = out[slot].copy()
                out[slot][1, 3] -= drop_y
        for side in ('R', 'L'):
            hip_world[side] = hip_world[side].copy()
            hip_world[side][1] -= drop_y

    for side in ('R', 'L'):
        hp_w = hip_world[side]
        ank_w = ank_targets[side]
        kn_w, an_solved = two_bone(hp_w, ank_w, prof.thigh_len, prof.shin_len, knee_poles[side], 0.0, soft_k=0.002)
        # Build zero-twist canonical leg frames (`+Y` along bone, `-Z` back/pole)
        a_v, b_v = kn_w - hp_w, an_solved - kn_w
        axis = cross3(a_v, b_v)
        anrm = float(np.linalg.norm(axis))
        sc_k = float(np.linalg.norm(a_v) * np.linalg.norm(b_v))
        sin_k = anrm / max(sc_k, 1e-12)
        ref_x = r_hips @ X
        if sin_k < 0.85:
            u_s = clamp(sin_k / 0.85)
            w_st = (1.0 - u_s * u_s * (3.0 - 2.0 * u_s)) * 0.85 * sc_k
            axis = axis + w_st * ref_x
            anrm = float(np.linalg.norm(axis))
        axis = ref_x if anrm < 1e-8 else (axis / anrm)
        out['thigh' + side] = matrix(hp_w, along(a_v, axis))
        out['shin' + side] = matrix(kn_w, along(b_v, axis))
        out['foot' + side] = matrix(an_solved, foot_rots[side])
        if 'toe' + side in mp:
            toe_rel = prof.rest_bones['toe' + side][0] - prof.rest_bones['foot' + side][0]
            toe_pos = an_solved + foot_rots[side] @ toe_rel
            out['toe' + side] = matrix(toe_pos, foot_rots[side] @ rx(-foot_bends[side]))

    # 4. Arms: re-solve 2-bone IK in user rig's EXACT `(upper_arm_len, forearm_len)`!
    r_chest = r_tho_d
    chest_cur = out['chest']
    for idx, side in enumerate('RL'):
        if 'shoulder' + side in mp:
            _chain_slot('shoulder' + side, 'chest', r_chest)
            sh_parent = 'shoulder' + side
        else:
            sh_parent = 'chest'
        p_rest = prof.rest_eng[sh_parent]
        rel_sh = np.linalg.solve(p_rest[:3, :3], prof.rest_bones['upper' + side][0] - p_rest[:3, 3])
        sh_w = out[sh_parent][:3, 3] + out[sh_parent][:3, :3] @ rel_sh

        s_sh = j['shoulder' + side][:3, 3]
        s_el = j['elbow' + side][:3, 3]
        s_wr = j['wrist' + side][:3, 3]
        wr_w = sh_w + (s_wr - s_sh) * s_arm
        el_pole = (s_el - 0.5 * (s_sh + s_wr))
        if float(np.linalg.norm(el_pole)) < 1e-4:
            el_pole = r_chest @ np.array(((2 * idx - 1) * 0.25, -0.2, -1.0))

        el_w, wr_solved = two_bone(sh_w, wr_w, prof.upper_arm_len, prof.forearm_len, el_pole, 0.0)
        # Canonical arm frame matches `limb()` with smooth stabilization near straight arms!
        a_v, b_v = el_w - sh_w, wr_solved - el_w
        axis = cross3(b_v, a_v)
        anrm = float(np.linalg.norm(axis))
        sc_a = float(np.linalg.norm(a_v) * np.linalg.norm(b_v))
        sin_a = anrm / max(sc_a, 1e-12)
        ref_x = r_chest @ X
        if sin_a < 0.85:
            u_s = clamp(sin_a / 0.85)
            w_st = (1.0 - u_s * u_s * (3.0 - 2.0 * u_s)) * 0.85 * sc_a
            axis = axis + w_st * ref_x
            anrm = float(np.linalg.norm(axis))
        axis = ref_x if anrm < 1e-8 else (axis / anrm)
        out['upper' + side] = matrix(sh_w, along(a_v, axis))
        out['forearm' + side] = matrix(el_w, along(b_v, axis))

        # Hand frame: orient with forearm + solver wrist roll/curl
        h_s = j['hand' + side][:3, :3]
        # Solver hand has +Z along fingers, +Y out of back; canonical limb has +Y along bone, -Z back.
        # Map solver's hand rotation cleanly into canonical hand frame (`+Y` along hand, `-Z` dorsal)
        h_dir = h_s @ Z
        h_back = h_s @ Y
        out['hand' + side] = matrix(wr_solved, _canon_frame(h_dir, -h_back))

        # Optional fingers
        if pose.fingers:
            for digit in DIGITS:
                for k_f in (1, 2, 3):
                    fslot = f'hand{side}_{digit}{k_f}'
                    if fslot in mp and fslot in pose.fingers:
                        par = f'hand{side}_{digit}{k_f - 1}' if k_f > 1 else ('hand' + side)
                        fp_rest = prof.rest_eng[par]
                        fc_rest = prof.rest_eng[fslot]
                        rel_f = np.linalg.solve(fp_rest[:3, :3], fc_rest[:3, 3] - fp_rest[:3, 3])
                        f_pos = out[par][:3, 3] + out[par][:3, :3] @ rel_f
                        out[fslot] = matrix(f_pos, pose.fingers[fslot][:3, :3])

    return out


def retarget_walk_action(rig, plan, prof: RigProfile, rate=60.0, final=False, name='Retargeted Walk'):
    """Bake or preview `plan` onto user armature `rig` using `prof` (60 fps + half-frames when `final`)."""
    mp = prof.mapping
    conv = prof.convert
    slot_by_bone = {bname: slot for slot, bname in mp.items()}
    # Order mapped bones parent-before-child
    depth_of = {}
    for b in rig.data.bones:
        d, cur = 0, b.parent
        while cur is not None:
            d += 1
            cur = cur.parent
        depth_of[b.name] = d
    mapped_bones = sorted(
        (rig.data.bones[bn] for bn in set(mp.values())),
        key=lambda b: depth_of[b.name],
    )
    local_inv = {}
    for b in mapped_bones:
        if b.parent:
            local_inv[b.name] = b.matrix_local.inverted() @ b.parent.matrix_local
        else:
            local_inv[b.name] = b.matrix_local.inverted()

    if final:
        frames = sorted({k / 2.0 for k in range(2 * plan.end + 1)} | set(getattr(plan, 'breaks', ())))
    else:
        frames = sorted({*range(0, plan.end, max(14, plan.end // 18)), *getattr(plan, 'breaks', ()), plan.end})

    keys = np.zeros((len(mapped_bones), len(frames), 7), dtype=np.float32)
    # Compute local pose-bone matrix relative to parent (preserving any unmapped intermediate bones!)
    for k, f in enumerate(frames):
        eng_mats = _eval_retarget_pose(plan, prof, f)
        world = {}
        for b in mapped_bones:
            slot = slot_by_bone[b.name]
            world[b.name] = conv @ Matrix(eng_mats[slot]) @ prof.axis_off[slot]

        def _world_of(bone):
            m = world.get(bone.name)
            if m is not None:
                return m
            if bone.parent is None:
                m = bone.matrix_local
            else:
                m = _world_of(bone.parent) @ bone.parent.matrix_local.inverted() @ bone.matrix_local
            world[bone.name] = m
            return m

        for i, b in enumerate(mapped_bones):
            m_w = world[b.name]
            rel = _world_of(b.parent).inverted() @ m_w if b.parent else m_w
            loc, rot, _ = (local_inv[b.name] @ rel).decompose()
            keys[i, k] = (*loc, *rot)

    # Ensure continuous quaternion sign across all frames (zero double-cover flip!)
    quats = keys[:, :, 3:]
    flips = (quats[:, 1:] * quats[:, :-1]).sum(axis=2) < 0
    quats[:, 1:] *= np.cumprod(np.where(flips, -1, 1), axis=1)[:, :, None]

    times = 1.0 + np.asarray(frames, dtype=np.float32) * float(rate) / float(plan.fps)
    action = bpy.data.actions.new(name)
    slot = action.slots.new(rig.id_type, rig.name)
    bag = action_ensure_channelbag_for_slot(action, slot)
    linear = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['LINEAR'].value

    for i, b in enumerate(mapped_bones):
        pb = rig.pose.bones[b.name]
        pb.rotation_mode = 'QUATERNION'
        channels = keys[i]
        # Only root/hips need translation channels unless bone is detached from parent
        is_root_bone = (slot_by_bone[b.name] in ('root', 'hips')) or (b.parent is None)
        start_ch = 0 if is_root_bone else 3
        for j in range(start_ch, 7):
            vals = channels[:, j]
            prop, idx = ('location', j) if j < 3 else ('rotation_quaternion', j - 3)
            path = pb.path_from_id(prop)
            pts = bag.fcurves.new(path, index=idx, group_name=b.name).keyframe_points
            n = 1 if np.ptp(vals) < 1e-6 else len(times)
            pts.add(n)
            pts.foreach_set('co', np.column_stack((times[:n], vals[:n])).ravel())
            pts.foreach_set('interpolation', np.full(n, linear, dtype='i'))

    action['ne_walk'] = True
    return action


def adopt_own_rig(context, rig):
    """Attach NEngine walk controls (`ne_kind='person'`, `ne_retarget=True`) to a user's own armature.

    Measures proportions, validates all required bones (raising `ValueError` with exact missing names
    if incomplete), creates Start/Finish markers if absent, and previews the walk immediately.
    """
    from ..scene.rig import object_in
    from .animation import update_walk

    prof = measure_rig_proportions(rig)
    col = rig.users_collection[0] if rig.users_collection else context.collection
    if getattr(rig, 'ne_start', None) is None:
        start = object_in(col, f'{rig.name}_Start', None)
        start.location = rig.matrix_world.translation.copy()
        start.empty_display_type = 'CIRCLE'
        start.empty_display_size = 0.15
        rig.ne_start = start
    if getattr(rig, 'ne_finish', None) is None:
        finish = object_in(col, f'{rig.name}_Finish', None)
        finish.location = rig.ne_start.location.copy()
        finish.location.y -= 5.0
        finish.empty_display_type = 'CIRCLE'
        finish.empty_display_size = 0.15
        rig.ne_finish = finish

    rig.ne_person.height = clamp(prof.height_equiv, 1.40, 2.05)
    rig['ne_retarget'] = True
    rig['ne_kind'] = 'person'
    context.view_layer.update()
    update_walk(context, rig, final=False)
    return prof
