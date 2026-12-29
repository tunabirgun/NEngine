# SPDX-License-Identifier: MIT
"""Read CMU BVH motion through Blender's bundled BVH parser."""
import numpy as np
from mathutils import Euler


def _world(nodes, index):
    """Evaluate parser nodes at a zero-based source frame; return name -> 4x4 matrix."""
    result = {}
    for node in sorted(nodes.values(), key=lambda n: n.index):
        if index < 0 or index + 1 >= len(node.anim_data):
            raise ValueError('frame outside BVH motion')
        data = node.anim_data[index + 1]
        local = np.eye(4)
        local[:3, :3] = np.asarray(Euler(data[3:], node.rot_order_str[::-1]).to_matrix())
        local[:3, 3] = data[:3] if node.has_loc else node.rest_head_local
        result[node.name] = (result[node.parent.name] @ local if node.parent else local)
    return result


class CMUMotion:
    def __init__(self, nodes, frame_time, count, fps, first, seconds=None, *, flat_floor=True):
        if not 0 < fps <= 240 or not frame_time or frame_time <= 0 or count < 2:
            raise ValueError('Invalid BVH timing')
        self.nodes = nodes
        self.flat_floor = flat_floor
        self.first = first
        self.fps = float(fps)
        self.step = frame_time * self.fps
        self.end = (count - 1 - self.first)*self.step
        if seconds is not None:
            self.end = min(self.end, seconds*self.fps)
        self.count = count
        self.rest_axes = {}
        for side in ('Right', 'Left'):
            # This conversion rolls each leg in the bind pose. Undo its local roll
            # before applying the recorded rotations, including when toes point down.
            up = -np.array(nodes[side+'Foot'].rest_head_local, dtype=float)
            up[2] = 0.
            if np.linalg.norm(up) < 1e-6:
                raise ValueError('Missing CMU shin direction')
            up /= np.linalg.norm(up)
            self.rest_axes[side] = np.column_stack(((up[1], -up[0], 0.), up, (0., 0., 1.)))
        self.pose(0)

    def pose(self, frame):
        from mathutils import Matrix
        from .dimos import _motion_pose
        from .footplant import settle, shoe_points
        from .rig import along, matrix
        if not np.isfinite(frame):
            raise ValueError('Expected a finite frame')
        t = min(self.count-1, self.first+min(self.end, max(0., frame))/self.step)
        i = int(t)
        a = _world(self.nodes, i)
        if i+1 < self.count and t > i:
            b = _world(self.nodes, i+1)
            a = {n: np.array(Matrix(m).lerp(Matrix(b[n]), t-i)) for n, m in a.items()}
        p = np.zeros((55, 3))
        names = {1:'LeftUpLeg', 2:'RightUpLeg', 3:'Spine', 4:'LeftLeg', 5:'RightLeg',
                 7:'LeftFoot', 8:'RightFoot', 9:'Spine1', 10:'LeftToeBase', 11:'RightToeBase', 12:'Neck1',
                 15:'Head', 16:'LeftArm', 17:'RightArm', 18:'LeftForeArm', 19:'RightForeArm',
                 20:'LeftHand', 21:'RightHand', 28:'LeftHandIndex1', 43:'RightHandIndex1'}
        try:
            for k, name in names.items():
                p[k] = a[name][:3, 3]
            p[0] = (p[1]+p[2])*.5
            for side, wrist, mid, index, pinky, sign in (('Left',20,28,25,31,1), ('Right',21,43,40,46,-1)):
                # The CMU conversion ends the forearm early. Keep its direction but use
                # the engine's natural forearm-to-upper-arm ratio for the wrist.
                lower = p[wrist]-p[wrist-2]
                length = np.linalg.norm(p[wrist-2]-p[wrist-4])*(.280/.325)
                shift = lower*(length/np.linalg.norm(lower)-1)
                p[wrist] += shift
                p[mid] += shift
                across = a[side+'Hand'][:3, 2]
                p[index] = p[mid] + .01*across
                p[pinky] = p[mid] - .01*across
        except KeyError as exc:
            raise ValueError(f'Missing CMU joint: {exc}') from exc
        result = _motion_pose(p)
        soles = []
        for side, prefix in [('R', 'Right'), ('L', 'Left')]:
            ankle = result.joints['ankle'+side]
            shoe = a[prefix+'Foot'][:3, :3]@self.rest_axes[prefix]
            ankle = matrix(ankle[:3, 3], shoe)
            sole = shoe_points(ankle, ankle, side)
            # Keep the shoe edges above the floor even when the foot is banked.
            gap = sole[:, 1].min()
            shift = settle(gap)-gap if self.flat_floor else 0.
            ankle[1, 3] += shift
            sole = sole[:3]+(0., shift, 0.)
            soles.append(sole)
            result.joints['ankle'+side] = ankle
            result.joints['toe'+side] = matrix(sole[1], shoe)
            for parent, child, source in [('thigh', 'shin', 'UpLeg'), ('shin', 'ankle', 'Leg')]:
                bone = result.joints[parent+side]
                axis = a[prefix+source][:3, :3]@self.rest_axes[prefix][:, 0]
                bone[:3, :3] = along(result.joints[child+side][:3, 3]-bone[:3, 3], axis)
        result.feet = np.array(soles)
        return result


def load_cmu_motion(path, *, fps=30, skip_bind=True, start=0., seconds=None, flat_floor=True):
    """Read a CMU MotionBuilder BVH, optionally just a range after the T-pose.

    Pass flat_floor=False to keep recorded heights, including those below zero.
    """
    from io_anim_bvh.import_bvh import read_bvh
    from .bvh import read_window
    scale = .0254/.45
    if seconds is None:
        if start != 0:
            raise ValueError('Specify seconds when choosing a start time')
        nodes, dt, count = read_bvh(None, str(path), global_scale=scale)
        first = int(skip_bind)
    else:
        nodes, dt, count, first = read_window(path, start, seconds, scale=scale, skip_bind=skip_bind)
    return CMUMotion(nodes, dt, count, fps, first, seconds, flat_floor=flat_floor)


def clear_free_wrists(joints):
    """Adjust a standalone capture for the dressed figure's hips and raised thighs."""
    from .gait import ease
    from .rig import limb, two_bone

    hips = joints['hips']
    separation = np.linalg.norm(joints['handL'][:3, 3]-joints['handR'][:3, 3])
    swing = ease((separation-.13)/.10)
    if not swing:
        return
    for side, sign in (('R', -1), ('L', 1)):
        shoulder, elbow, wrist = (joints[k+side][:3, 3] for k in ('upper', 'forearm', 'hand'))
        hip, knee = (joints[k+side][:3, 3] for k in ('thigh', 'shin'))
        axis = knee-hip
        t = np.clip((wrist-hip)@axis/(axis@axis), 0., 1.)
        offset = wrist-(hip+t*axis)
        # A resting hand follows the top of a raised thigh. Fade out when
        # the leg lowers or the hand moves away from that thigh.
        weight = ease((.16-np.linalg.norm(offset))/.09)*ease((.37+axis[1])/.20)
        x, y, z = hips[:3, :3].T@(wrist-hips[:3, 3])
        flank = ease((.255-abs(z))/.12)*ease((.29-abs(y))/.14)*ease(sign*x/.11)
        push = flank*min(.065, max(0., .232-sign*x))
        if not weight and not push:
            continue
        goal = wrist+sign*hips[:3, 0]*push*swing
        if weight:
            from mathutils import Matrix
            from .gnm import _swing
            normal = np.array([0., 1., 0.])-axis*(axis[1]/(axis@axis))
            length = np.linalg.norm(normal)
            weight *= swing*ease(length/.4)
            normal /= max(length, 1e-8)
            # The wrist can be outside the trousers while the fingertips
            # still point through them. Turn the palm toward the tangent.
            forward = joints['hand'+side][:3, 2]
            tangent = forward-normal*min(0., forward@normal)
            size = np.linalg.norm(tangent)
            # A palm pointing into the thigh has no preferred tangent.
            # Fade only the turn near that singularity, keeping the lift.
            tangent = tangent/size if size > 1e-6 else forward
            turn = np.array(Matrix.Identity(3).lerp(Matrix(_swing(forward, tangent)), weight*ease(size/.2)))
            goal += normal*weight*max(0., .14-normal@(goal-hip))
        lower = np.linalg.norm(elbow-wrist)
        mid, tip = two_bone(shoulder, goal, np.linalg.norm(elbow-shoulder), lower, elbow-shoulder,
                            soft_k=.001)
        limb(joints, side, ('upper', 'forearm', 'shoulder', 'elbow'), shoulder, mid, tip,
             ref_x=joints['thoracic'][:3, 0])
        for name in ('hand', 'wrist'):
            joints[name+side] = joints[name+side].copy()
            if weight:
                joints[name+side][:3, :3] = turn@joints[name+side][:3, :3]
            joints[name+side][:3, 3] = tip


def _sleeve_room(pose, grip):
    """Make room for the sleeves during a greeting without disturbing hand contact."""
    from .gait import ease
    from .rig import limb, two_bone
    j = pose.joints
    # Follow the reference rig's spine to the chest, including the performer's lean.
    torso = j['thoracic'][:3, :3]
    centre = (j['hips'][:3, 3]+j['hips'][:3, :3]@(0., .122, 0.)+
              j['lumbar'][:3, :3]@(0., .111, -.013)+torso@(0., .095, 0.))
    for side, sign in (('R', -1), ('L', 1)):
        shoulder, elbow, wrist = (j[k+side][:3, 3] for k in ('upper', 'forearm', 'hand'))
        outward = sign*torso[:, 0]
        # Calibrated in metres for the dressed 1.72 m rig. Let a free hand
        # brush past the hip instead of passing through it after release.
        low = ease((-torso[:, 1]@(wrist-centre)-.32)/.13)
        if side == 'R':
            low *= 1-grip
        drift = low*max(0., .218-outward@(wrist-centre))
        shift = max(0., .194-outward@(shoulder-centre))
        bend = max(0., .245-outward@(elbow-centre))
        if not shift and not bend and not drift:
            continue
        base = shoulder+outward*shift
        goal = wrist+outward*drift
        pole = elbow-shoulder+(outward-low*torso[:, 2])*bend
        mid, tip = two_bone(base, goal, np.linalg.norm(elbow-shoulder), np.linalg.norm(wrist-elbow),
                            pole, soft_k=.0001)
        if np.linalg.norm(tip-goal) < .0001:
            limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), base, mid, goal, ref_x=torso[:, 0])
            if drift:
                for bone in ('hand', 'wrist'):
                    j[bone+side][:3, 3] = goal
                for bone, transform in pose.fingers.items():
                    if bone.startswith('hand'+side+'_'):
                        transform[:3, 3] += outward*drift
                pose.targets[2 if side == 'R' else 3] = goal
    return pose


class _Handshake:
    def __init__(self, myself, partner, window):
        self.actor, self.partner, self.window = myself, partner, window
        self.end, self.fps = min(myself.end, partner.end), myself.fps

    def pose(self, frame):
        from mathutils import Matrix
        from .gait import ease
        from .hands import HAND_POSES, hand_joints
        from .rig import limb, matrix, two_bone
        a, b, c, d = self.window
        time = frame/self.fps
        u = ease((time-a)/(b-a))*ease((d-time)/(d-c))
        p = self.actor.pose(frame)
        if u == 0:
            return _sleeve_room(p, 0.)
        j = p.joints
        other = self.partner.pose(frame).joints
        base, elbow, wrist = [j[k+'R'][:3, 3] for k in ('upper','forearm','hand')]
        across = other['upperR'][:3, 3]-base
        across[1] = 0
        forward = across/np.linalg.norm(across)
        up = np.array([0., 1., 0.])
        outward = np.cross(forward, up)
        midpoint = (wrist+other['handR'][:3, 3])/2
        # Calibrated against the v4 palms and thumb webs on the paired 18/19 take.
        target = midpoint-(.087+.02*(1-u))*forward+(.0319+.12*(1-u))*outward
        goal = wrist+u*(target-wrist)
        pole = j['thoracic'][:3, :3]@(-.52, -.95, -.35)
        mid, tip = two_bone(base, goal, np.linalg.norm(elbow-base), np.linalg.norm(wrist-elbow),
                            (1-u)*(elbow-base)+u*pole, soft_k=.001)
        limb(j, 'R', ('upper', 'forearm', 'shoulder', 'elbow'), base, mid, tip, ref_x=j['thoracic'][:3, 0])
        grip = matrix(tip, np.column_stack((up, outward, forward)))
        turn = ease(min(1., u*1.7))
        hand = np.array(Matrix(j['handR']).lerp(Matrix(grip), turn))
        hand[:3, 3] = tip
        j['wristR'], j['handR'] = hand.copy(), hand
        q = HAND_POSES['rest']*(1-turn)+HAND_POSES['open']*turn
        p.fingers.update(hand_joints(hand, 'R', -1, q))
        p.targets[2] = tip
        return _sleeve_room(p, turn)


def handshake_pair(a, b, *, window=(.32, .76, 1.50, 1.94)):
    """Coordinate two right hands over approach, contact and release times in seconds."""
    if a.fps != b.fps or len(window) != 4 or not 0 <= window[0] < window[1] < window[2] < window[3] <= min(a.end, b.end)/a.fps:
        raise ValueError('Expected synchronized clips and four ordered cue times within both clips')
    return _Handshake(a, b, window), _Handshake(b, a, window)
