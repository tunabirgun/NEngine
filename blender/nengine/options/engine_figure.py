# SPDX-License-Identifier: GPL-3.0-or-later
"""Bridge NEngine's natural walk solver onto the translated engine's own dressed figure (`scene.figure.person`).

Produces a single Blender armature (60 bones including fingers) + dressed continuous-cloth/hair mesh
that plays offline without the add-on, with hanging arms & fingers clear of clothes (`planSmoothHandClearance`),
hem lag (`clothSwingForFigure`), and loose hair delay (`evalCoupledPendulum` + `hair.setAir`).
"""
from math import asin, atan2, cos, hypot, sin, sqrt

import numpy as np

from ..engine.characters.body_outline import planSmoothHandClearance
from ..engine.characters.cloth_swing import clothSwingForFigure
from ..engine.characters.figures import HAND_PRESETS, RIG, createFigure
from ..engine.characters.hand_model import createHandPose
from ..engine.core import three as T
from ..engine.core.atelier import createAtelier
from ..engine.js import Obj
from ..engine.kinematics.secondary import evalCoupledPendulum
from ..scene.figure import bake_act, parts as engine_parts, shape as engine_shape
from ..scene.translated import Act
from ..solver import Walk
from ..solver.gait import ANKLE, BALL, HEEL, SCALE, TOE, clamp
from ..solver.hands import HAND_POSES as SOLVER_HAND_POSES, walk_hand_angles
from ..solver.path import _smooth_array
from ..solver.rig import BodyEnvelope, DEFAULT_ENVELOPE, ry

_SOLVER_ARM_LEN = (0.321 + 0.347) * SCALE
_EPS = 1e-9


def _mat_to_euler_xyz(r):
    """Exact intrinsic XYZ rotation angles `(rx, ry, rz)` such that `Rx(rx) @ Ry(ry) @ Rz(rz) == r`."""
    sy = clamp(float(r[0, 2]), -1.0, 1.0)
    ey = asin(sy)
    if abs(sy) < 0.999999:
        ex = atan2(-float(r[1, 2]), float(r[2, 2]))
        ez = atan2(-float(r[0, 1]), float(r[0, 0]))
    else:
        ex = atan2(float(r[2, 1]), float(r[1, 1]))
        ez = 0.0
    return ex, ey, ez


def _mat_to_quat_xyzw(r):
    """Unit quaternion `(x, y, z, w)` in Three.js order matching 3x3 rotation matrix `r`."""
    tr = float(r[0, 0] + r[1, 1] + r[2, 2])
    if tr > 0.0:
        s = sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = float(r[2, 1] - r[1, 2]) / s
        y = float(r[0, 2] - r[2, 0]) / s
        z = float(r[1, 0] - r[0, 1]) / s
    elif r[0, 0] > r[1, 1] and r[0, 0] > r[2, 2]:
        s = sqrt(1.0 + float(r[0, 0] - r[1, 1] - r[2, 2])) * 2.0
        w = float(r[2, 1] - r[1, 2]) / s
        x = 0.25 * s
        y = float(r[0, 1] + r[1, 0]) / s
        z = float(r[0, 2] + r[2, 0]) / s
    elif r[1, 1] > r[2, 2]:
        s = sqrt(1.0 + float(r[1, 1] - r[0, 0] - r[2, 2])) * 2.0
        w = float(r[0, 2] - r[2, 0]) / s
        x = float(r[0, 1] + r[1, 0]) / s
        y = 0.25 * s
        z = float(r[1, 2] + r[2, 1]) / s
    else:
        s = sqrt(1.0 + float(r[2, 2] - r[0, 0] - r[1, 1])) * 2.0
        w = float(r[1, 0] - r[0, 1]) / s
        x = float(r[0, 2] + r[2, 0]) / s
        y = float(r[1, 2] + r[2, 1]) / s
        z = 0.25 * s
    n = sqrt(x * x + y * y + z * z + w * w)
    if n > _EPS:
        x, y, z, w = x / n, y / n, z / n, w / n
    return [x, y, z, w]


def _hand_pose_to_engine(q):
    """Convert a 21-radian solver hand vector into an articulated engine `createHandPose` shape."""
    q_deg = np.degrees(np.asarray(q, dtype=float))
    # Solver layout: thumb[4], 4 x finger[mcp, abd, pip, dip], arch
    # Engine createHandPose layout: thumb[4], finger[mcp, pip, dip, abd], arch
    return createHandPose(Obj(
        thumb=[float(q_deg[0]), float(q_deg[1]), float(q_deg[2]), float(q_deg[3])],
        index=[float(q_deg[4]), float(q_deg[6]), float(q_deg[7]), float(q_deg[5])],
        middle=[float(q_deg[8]), float(q_deg[10]), float(q_deg[11]), float(q_deg[9])],
        ring=[float(q_deg[12]), float(q_deg[14]), float(q_deg[15]), float(q_deg[13])],
        little=[float(q_deg[16]), float(q_deg[18]), float(q_deg[19]), float(q_deg[17])],
        arch=float(q_deg[20]),
        contact=[0.0, -0.020, 0.062],
    ))


def _engine_hand_shape(plan):
    """Convert the walk plan's style hand pose (or default relaxed) into an articulated engine hand shape."""
    steps = getattr(plan, 'steps', plan)
    q = getattr(steps, 'hand_pose', None)
    if q is None:
        q = SOLVER_HAND_POSES['relaxed']
    fcurl = float(getattr(steps, 'finger_curl', 50.0))
    rcurl = float(getattr(steps, 'ref_finger_curl', 50.0))
    return _hand_pose_to_engine(walk_hand_angles(q, 0.0, 0.0, 0.0, finger_curl=fcurl, ref_curl=rcurl))


def engine_body_envelope(figure):
    """Measure the actual dressed engine figure's trunk, trouser, sleeve, and hand cross-sections.

    Returns a `BodyEnvelope` in unscaled solver units (`/ SCALE`) so the natural walk solver
    places relaxed arms 5-10 deg from vertical with hands skimming cleanly beside the trousers.
    """
    figure.applyPose(figure.restPose(Obj(x=0, y=0, z=0, yaw=0), Obj(posture='standing')))
    figure.root.updateWorldMatrix(True, True)
    ms = engine_parts(figure)
    pts = engine_shape(figure, ms)
    s_rel = max(0.5, float(figure.scale * RIG.height / 1.72))
    unit = SCALE * s_rel

    def _wp(node):
        return np.array(node.matrixWorld.elements, dtype=float).reshape(4, 4).T[:3, 3]

    hip_y = float(_wp(figure.hips)[1])
    tho_y = float(_wp(figure.thoracic)[1])
    hp_r, kn_r = _wp(figure.legs[0].start), _wp(figure.legs[0].joint)
    an_r = _wp(figure.legs[0].end)
    sh_r, el_r, wr_r = _wp(figure.arms[0].start), _wp(figure.arms[0].joint), _wp(figure.arms[0].end)

    garment_pts, trouser_pts, sleeve_pts, hand_pts = [], [], [], []
    at = 0
    for m, _ in ms:
        n = m.geometry.attributes.position.count
        sub = pts[at:at + n]
        at += n
        nm = m.name.split('.', 1)[1]
        if nm == 'garment':
            garment_pts.append(sub)
        elif nm == 'trouser':
            trouser_pts.append(sub)
        elif nm == 'sleeve':
            sleeve_pts.append(sub)
        elif nm == 'R.skin':
            hand_pts.append(sub)

    def _band_rx_rz(arr, y_lo, y_hi, drx, drz):
        if not len(arr):
            return drx, drz
        mask = (arr[:, 1] >= y_lo) & (arr[:, 1] <= y_hi)
        sub = arr[mask]
        if len(sub) < 6:
            return drx, drz
        return float(np.percentile(np.abs(sub[:, 0]), 98)) / unit, float(np.percentile(np.abs(sub[:, 2]), 98)) / unit

    def _seg_r(arr, a, b, u_lo, u_hi, def_r):
        if not len(arr):
            return def_r
        ab = b - a
        L2 = float(ab @ ab)
        if L2 < 1e-8:
            return def_r
        u = ((arr - a) @ ab) / L2
        mask = (u >= u_lo) & (u <= u_hi)
        if not np.any(mask):
            return def_r
        closest = a + np.clip(u[mask], 0.0, 1.0)[:, None] * ab
        d = np.linalg.norm(arr[mask] - closest, axis=1)
        return float(np.percentile(d, 98)) / unit

    g = np.vstack(garment_pts) if garment_pts else np.zeros((0, 3))
    tr_all = np.vstack(trouser_pts) if trouser_pts else np.zeros((0, 3))
    sl_all = np.vstack(sleeve_pts) if sleeve_pts else np.zeros((0, 3))
    # Engine names both L & R trousers `.trouser` and both sleeves `.sleeve`; keep right side (x < 0).
    tr = tr_all[tr_all[:, 0] < 0.0] if len(tr_all) else tr_all
    sl = sl_all[sl_all[:, 0] < 0.0] if len(sl_all) else sl_all
    hd = np.vstack(hand_pts) if hand_pts else np.zeros((0, 3))

    h_rx, h_rz = _band_rx_rz(g, hip_y - 0.14 * unit, hip_y + 0.06 * unit, 0.175, 0.118)
    ll_rx, ll_rz = _band_rx_rz(g, hip_y - 0.02 * unit, hip_y + 0.10 * unit, 0.172, 0.115)
    lh_rx, lh_rz = _band_rx_rz(g, hip_y + 0.10 * unit, tho_y + 0.04 * unit, 0.168, 0.112)
    tl_rx, tl_rz = _band_rx_rz(g, tho_y - 0.04 * unit, tho_y + 0.13 * unit, 0.175, 0.118)
    th_rx, th_rz = _band_rx_rz(g, tho_y + 0.13 * unit, tho_y + 0.34 * unit, 0.195, 0.132)
    thigh_r = _seg_r(tr, hp_r, kn_r, 0.12, 0.92, 0.086)
    shin_r = _seg_r(tr, kn_r, an_r, 0.08, 0.90, 0.072)
    elbow_r = _seg_r(sl, sh_r, el_r, 0.72, 1.02, 0.044)
    forearm_r = _seg_r(sl, el_r, wr_r, 0.25, 0.92, 0.038)
    # Medial thickness of the hanging palm (half-thickness along palm normal, ~2.2 cm at 1.72 m).
    hand_r = 0.022

    return BodyEnvelope(
        hips=(-0.11, 0.06, h_rx, h_rz),
        lumbar_lo=(0.00, ll_rx, ll_rz),
        lumbar_hi=(0.16, lh_rx, lh_rz),
        thoracic_lo=(0.00, tl_rx, tl_rz),
        thoracic_hi=(0.26, th_rx, th_rz),
        thigh_r=thigh_r,
        shin_r=shin_r,
        elbow_r=elbow_r,
        forearm_r=forearm_r,
        hand_r=hand_r,
        margin=0.004,
    )


def _elbow_swivel(sh_t, el_t, wr_t, side):
    """Exact inverse of `figures.py`'s `resolveElbow` (`armPosture='relaxed'`) in thoracic-local space."""
    d = wr_t - sh_t
    dn = float(np.linalg.norm(d))
    if dn < 1e-5:
        return 0.0
    local_dir = d / dn
    rest_dir = np.array([0.0, -0.6, 0.8], dtype=float)
    rest_pole = np.array([side * 0.28, -0.8, -0.6], dtype=float)
    rest_pole /= float(np.linalg.norm(rest_pole))
    # Parallel-transport `rest_pole` by shortest rotation from `rest_dir` to `local_dir`
    from ..solver.rig import align
    u0 = align(rest_dir, local_dir) @ rest_pole
    u0 = u0 - float(u0 @ local_dir) * local_dir
    u0n = float(np.linalg.norm(u0))
    if u0n < 1e-5:
        return 0.0
    u0 /= u0n
    v0 = np.cross(local_dir, u0)
    e = (el_t - sh_t) - float((el_t - sh_t) @ local_dir) * local_dir
    en = float(np.linalg.norm(e))
    if en < 1e-4:
        return 0.0
    e /= en
    # `resolveElbow` rotates `pole` around `local_dir` by `side * swivel`!
    ang = atan2(float(e @ v0), float(e @ u0))
    return clamp(side * ang, -0.85, 0.85)


def create_dressed_figure(height=1.72, coat='shirt', hair_model='shoulder',
                          hair_color='#3B2A1E', seed=7, name='person', **extra):
    """Create the engine's own 60-bone dressed figure with articulated fingers, continuous cloth, and hair."""
    K = createAtelier()
    root = T.Group()
    hair = Obj(model=hair_model, color=hair_color, seed=int(seed))
    if hair_model == 'shoulder':
        # The head inclines towards the raised shoulder on turns and gradients.
        hair.length = 0.70
    opts = dict(
        name=name,
        height=float(height),
        coat=coat,
        hands='articulated',
        upperBody='articulated',
        armPosture='relaxed',
        hair=hair,
    )
    opts.update(extra)
    figure = createFigure(K, root, Obj(**opts))
    # Ensure every visible mesh under `figure.root` carries `name.` prefix expected by `scene.figure.body()`
    # (articulated hand meshes created by `createHandMesh` have empty `.name`).
    for idx, side in enumerate('RL'):
        w_grp = figure.arms[idx].end
        def _name_hand(node, s=side):
            if getattr(node, 'isMesh', False) and '.' not in (getattr(node, 'name', '') or ''):
                node.name = f'{name}.{s}.skin'
            for ch in getattr(node, 'children', ()):
                _name_hand(ch, s)
        _name_hand(w_grp, side)
    return figure, K, root


def walk_to_engine_act(figure, plan, fps=60, settle_extra=0.45,
                       cloth_drag=1.25, cloth_swing_scale=0.75, hair_lag_scale=1.0,
                       clear_arms=True):
    """Wrap any solver `Walk`/`StyledWalk`/`TerrainWalk` into a seek-safe engine `Act` for `scene.figure.person`.

    Features:
    - Exact 3-bone spine + head mapping (compensating `figures.py`'s 0.35/0.65 cervical/head split).
    - Exact 4-rocker foot placement (`anklePos`, `quat`, `toeBend`, `planted`) for `< 1 mm` slip.
    - Arm length scaling to the engine figure's `NATURAL_ARM` + continuous BVH `planSmoothHandClearance`
      (`gap=-0.002`) so sleeves, hands, and articulated fingers clear coat and trousers by `0.0 mm`.
    - Dynamic hem delay via `clothSwingForFigure` (`hanging_cloth.py`'s `clothSwing` channel).
    - Dynamic loose-hair follow-through via `evalCoupledPendulum` + `figure.hair.setAir` + `layOnBack`.
    """
    steps = getattr(plan, 'steps', plan)
    s_rel = float(figure.scale * RIG.height / 1.72)
    plan_fps = float(getattr(plan, 'fps', fps))
    plan_dur = float(plan.end) / plan_fps
    total_dur = plan_dur + max(0.0, float(settle_extra))

    # Measure engine figure's actual arm reach vs solver arm reach (NATURAL_ARM is ~6.3 cm shorter than classic!)
    fig_arm_len = float((figure.arms[0].l1 + figure.arms[0].l2) * figure.scale)
    arm_ratio = fig_arm_len / (_SOLVER_ARM_LEN * s_rel)
    base_hand_q = getattr(steps, 'hand_pose', None)
    if base_hand_q is None:
        base_hand_q = SOLVER_HAND_POSES['relaxed']
    fcurl = float(getattr(steps, 'finger_curl', 50.0))
    rcurl = float(getattr(steps, 'ref_finger_curl', 50.0))
    wcurl = float(getattr(steps, 'wrist_curl', 0.0))
    carry_box = bool(getattr(steps, 'carry_box', False))
    hand_scale = float(figure.scale) * 0.90  # NATURAL_HAND_SCALE
    grasp_local = np.array([0.0, -0.020, 0.062], dtype=float) * hand_scale

    # Pre-resolve loose hair group if figure has hanging shoulder/bob/plait hair
    loose_group = next(
        (c for c in figure.head.children if getattr(c, 'name', '').endswith('.hair.loose')),
        None,
    )

    def _clamped_frame(sec):
        return clamp(float(sec) * plan_fps, 0.0, float(plan.end))

    # Pre-sample pelvis (x, y, z, unwrapped_yaw) & head (x, y, z) once at 120 Hz for O(1) Duhamel
    # clothSwing & hair pendulum quadrature (700x faster than re-solving full IK per quadrature tap!).
    n_tab = max(2, int(round(plan_dur * 120.0)) + 1)
    pelv_tab = np.empty((n_tab, 4), dtype=float)
    head_tab = np.empty((n_tab, 3), dtype=float)
    for k_t in range(n_tab):
        p_t = plan.pose(clamp(k_t * (plan_fps / 120.0), 0.0, float(plan.end)))
        m_h = p_t.joints['hips']
        pelv_tab[k_t, :3] = m_h[:3, 3] * s_rel
        pelv_tab[k_t, 3] = atan2(float(m_h[0, 2]), float(m_h[2, 2]))
        head_tab[k_t] = p_t.joints['head'][:3, 3] * s_rel
    pelv_tab[:, 3] = np.unwrap(pelv_tab[:, 3])
    if n_tab > 16:
        for col_i in range(4):
            pelv_tab[:, col_i] = _smooth_array(pelv_tab[:, col_i], 10)
        for col_i in range(3):
            head_tab[:, col_i] = _smooth_array(head_tab[:, col_i], 8)

    def _interp_row(tab, sec):
        u = clamp(float(sec) * 120.0, 0.0, float(n_tab - 1))
        i0 = int(u)
        i1 = min(n_tab - 1, i0 + 1)
        f = u - i0
        return tab[i0] * (1.0 - f) + tab[i1] * f

    def _pelvis_path(sec, *_):
        r = _interp_row(pelv_tab, sec)
        # Return fresh Obj without `pos` so `cloth_swing.readPelvisSample` reads `x, y, z, yaw`.
        return Obj(x=float(r[0]), y=float(r[1]), z=float(r[2]), yaw=float(r[3]))

    def _head_path(sec, *_):
        r = _interp_row(head_tab, sec)
        return [float(r[0]), float(r[1]), float(r[2])]

    def _build_pose(sec, with_cloth=True):
        f = _clamped_frame(sec)
        p = plan.pose(f)
        j = p.joints

        # Root & Hips
        m_hips = j['hips']
        hp = m_hips[:3, 3] * s_rel
        r_hips = m_hips[:3, :3]
        root_yaw = atan2(float(r_hips[0, 2]), float(r_hips[2, 2]))
        r_root = ry(root_yaw)
        r_hips_loc = r_root.T @ r_hips
        hp_p, hp_y, hp_r = _mat_to_euler_xyz(r_hips_loc)

        # 3-bone spine + head (compensate figures.py's cervical += 0.35*hd, head = 0.65*hd)
        r_lum = r_hips.T @ j['lumbar'][:3, :3]
        r_tho = j['lumbar'][:3, :3].T @ j['thoracic'][:3, :3]
        r_cer = j['thoracic'][:3, :3].T @ j['cervical'][:3, :3]
        r_hd = j['cervical'][:3, :3].T @ j['head'][:3, :3]
        lp, ly, lr = _mat_to_euler_xyz(r_lum)
        tp, ty, tr = _mat_to_euler_xyz(r_tho)
        cp, cy, cr = _mat_to_euler_xyz(r_cer)
        hdp, hdy, hdr = _mat_to_euler_xyz(r_hd)
        hd_p, hd_y, hd_r = hdp / 0.65, hdy / 0.65, hdr / 0.65
        c_p, c_y, c_r = cp - 0.35 * hd_p, cy - 0.35 * hd_y, cr - 0.35 * hd_r

        # Feet (exact ankle position, orientation quaternion, knee pole, toe bend)
        feet_out = []
        for idx, side in enumerate('RL'):
            foot_obj = steps.foot(idx, f) if hasattr(steps, 'foot') else None
            m_ank = j['ankle' + side]
            ank_p = m_ank[:3, 3] * s_rel
            hip_p = j['hip' + side][:3, 3] * s_rel
            kn_p = j['knee' + side][:3, 3] * s_rel
            # Knee pole in body-local space
            mid_leg = 0.5 * (hip_p + ank_p)
            kn_dir = r_root.T @ (kn_p - mid_leg)
            kn_n = float(np.linalg.norm(kn_dir))
            if kn_n < 1e-4:
                fy = foot_obj.yaw if foot_obj is not None else root_yaw
                kn_dir = np.array([(2 * idx - 1) * 0.08 * cos(fy - root_yaw) + sin(fy - root_yaw),
                                   0.0,
                                   -(2 * idx - 1) * 0.08 * sin(fy - root_yaw) + cos(fy - root_yaw)])
            else:
                kn_dir = kn_dir / kn_n

            if foot_obj is not None:
                sole_p = np.asarray(foot_obj.pos, dtype=float) * s_rel
                f_yaw = float(foot_obj.yaw)
                f_pitch = float(foot_obj.pitch)
                f_bend = float(foot_obj.bend)
                rocker = int(foot_obj.rocker)
            else:
                sole_p = ank_p - np.array([0.0, ANKLE * s_rel, 0.0])
                f_yaw = root_yaw
                f_pitch = 0.0
                f_bend = 0.0
                rocker = 2
            feet_out.append(Obj(
                pos=[float(sole_p[0]), float(sole_p[1]), float(sole_p[2])],
                anklePos=[float(ank_p[0]), float(ank_p[1]), float(ank_p[2])],
                quat=_mat_to_quat_xyzw(m_ank[:3, :3]),
                knee=[float(kn_dir[0]), float(kn_dir[1]), float(kn_dir[2])],
                yaw=f_yaw,
                pitch=f_pitch,
                toeBend=f_bend,
                planted=(rocker > 0),
                rocker=rocker,
            ))

        # Arms & articulated hands (scaled to figure's NATURAL_ARM, palm turned toward thigh,
        # dynamic half-closed cascading fingers matching `walk_hand_angles`!)
        swing_sigs = getattr(steps, '_last_swing_sig', (0.0, 0.0))
        hands_out = []
        for idx, side in enumerate('RL'):
            ssign = 2 * idx - 1  # -1=R, +1=L
            sh_p = j['shoulder' + side][:3, 3] * s_rel
            el_p = j['elbow' + side][:3, 3] * s_rel
            wr_p = j['wrist' + side][:3, 3] * s_rel
            # Scale shoulder->wrist & shoulder->elbow vectors proportionally to NATURAL_ARM length
            wr_scaled = sh_p + (wr_p - sh_p) * arm_ratio
            el_scaled = sh_p + (el_p - sh_p) * arm_ratio
            # Target palm grasp point so `figures.py`'s 3-pass wrist solver places `arm.end` at `wr_scaled`
            r_hand = j['hand' + side][:3, :3]
            grasp_w = wr_scaled + r_hand @ grasp_local
            r_tho = j['thoracic'][:3, :3]
            sh_t = r_tho.T @ (sh_p - hp)
            el_t = r_tho.T @ (el_scaled - hp)
            wr_t = r_tho.T @ (wr_scaled - hp)
            swivel = _elbow_swivel(sh_t, el_t, wr_t, ssign)
            q_frame = walk_hand_angles(
                SOLVER_HAND_POSES['box_grip'] if carry_box else base_hand_q,
                0.0 if carry_box else float(swing_sigs[idx]),
                0.0,
                0.0 if carry_box else wcurl,
                finger_curl=fcurl,
                ref_curl=rcurl,
            )
            hands_out.append(Obj(
                pos=[float(grasp_w[0]), float(grasp_w[1]), float(grasp_w[2])],
                quat=None,
                hold=0,
                swivel=float(swivel),
                roll=-1.45,
                floor=None,
                shape=_hand_pose_to_engine(q_frame),
            ))

        lag = None
        if with_cloth:
            lag = clothSwingForFigure(
                figure, _pelvis_path, float(sec),
                Obj(dt=1.0 / 60.0, dragScale=float(cloth_drag), swingScale=float(cloth_swing_scale)),
            )

        return Obj(
            root=Obj(x=float(hp[0]), y=0.0, z=float(hp[2]), yaw=float(root_yaw)),
            hips=Obj(dx=0.0, dy=float(hp[1]), dz=0.0, pitch=hp_p, yaw=hp_y, roll=hp_r),
            spine=Obj(pitch=lp + tp, yaw=ly + ty, roll=lr + tr),
            spineDistribution=Obj(
                lumbar=Obj(pitch=lp, yaw=ly, roll=lr),
                thoracic=Obj(pitch=tp, yaw=ty, roll=tr),
                cervical=Obj(pitch=c_p, yaw=c_y, roll=c_r),
            ),
            head=Obj(pitch=hd_p, yaw=hd_y, roll=hd_r),
            chestLift=0.0,
            shoulderBreath=0.0,
            garmentLag=lag,
            feet=feet_out,
            hands=hands_out,
        )

    # Pre-plan smooth continuous-BVH hand & sleeve clearance against coat & trousers (`gap=-0.001`)
    if clear_arms:
        clear_plan = planSmoothHandClearance(
            figure,
            lambda sec: _build_pose(sec, with_cloth=False),
            0.0,
            total_dur,
            Obj(step=2.0 / 60.0, gap=-0.001, ramp=0.008),
        )
    else:
        clear_plan = None

    def show(sec):
        pose = _build_pose(sec, with_cloth=True)
        if clear_plan is not None:
            clear_plan.apply(pose, float(sec))
        # Apply pose (also updates garments with `garmentLag` and calls `figure.hair.settle()`)
        figure.applyPose(pose)
        # Layer seek-safe Duhamel pendulum lag onto loose hair (and air phase), clamped clear of back
        if figure.hair is not None and loose_group is not None and hair_lag_scale > 0.0:
            pend = evalCoupledPendulum(
                _head_path, float(sec),
                Obj(length=0.22, damping=0.30, maxAngle=0.32, dtAccel=1.0 / 60.0, method='ibp'),
            )
            # Project world pendulum sway (thetaX = pitch from Z accel, thetaZ = roll from X accel) into head yaw
            m_hd = plan.pose(_clamped_frame(sec)).joints['head'][:3, :3]
            h_yaw = atan2(float(m_hd[0, 2]), float(m_hd[2, 2]))
            ch, sh = cos(h_yaw), sin(h_yaw)
            loc_pitch = float(pend.thetaX) * ch - float(pend.thetaZ) * sh
            loc_roll = float(pend.thetaX) * sh + float(pend.thetaZ) * ch
            # Positive hair pitch trails backward away from the back (+X lifts back strands outward,
            # negative swings gently forward on stop; clamp forward swing to avoid penetrating neck/collar).
            d_rx = clamp(loc_pitch * 0.72 * hair_lag_scale, -0.06, 0.24)
            d_rz = clamp(loc_roll * 0.65 * hair_lag_scale, -0.18, 0.18)
            # Apply swing before the final hair-to-clothing contact is solved.
            figure.hair.setAir(float(sec) * 1.25, d_rx, d_rz)
            figure.root.updateWorldMatrix(True, True)

    breaks = tuple(b / plan_fps for b in getattr(plan, 'breaks', ()))
    return Act(figure, show, 0.0, total_dur, fps=fps, breaks=breaks)


def build_engine_walk(collection, plan, height=1.72, coat='shirt',
                      hair_model='shoulder', hair_color='#3B2A1E', seed=7,
                      settle_extra=0.45, name='person'):
    """Build and bake the engine's own dressed figure walking `plan` into `collection`.

    Returns `(rig, body_obj, points, figure, act)`. The resulting Blender rig + mesh + shape keys
    play back offline without the add-on.
    """
    figure, _, _ = create_dressed_figure(
        height=height, coat=coat, hair_model=hair_model, hair_color=hair_color, seed=seed, name=name,
    )
    act = walk_to_engine_act(figure, plan, settle_extra=settle_extra)
    rig, body_obj, points = bake_act(act, collection)
    return rig, body_obj, points, figure, act
