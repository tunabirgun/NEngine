# SPDX-License-Identifier: MIT
"""Index a local CMU MotionBuilder conversion and full-scale HOLD captures for the sidebar."""
import json
from pathlib import Path
import re

CATEGORIES = {
    'Social interactions': 'shake hand|handshake|conversation|hug|hand over|hold hands|partner|comfort|two people',
    'Object handling': 'carry|suitcase|pick up|picking|lifting|lift |put down|push|pull|open|drink|reach|wash|box\\b|broom|throw|catch|sweep|construction',
    'Desk and seating': 'sitting|sit |chair|table|typing|desk|lying|getting up|stand up|stand from',
    'Dance': 'dance|dancing|salsa|charleston|cha cha|ballet|tango',
    'Sports': 'golf|basketball|football|soccer|baseball|tennis|boxing|swim|kick|martial|punch|karate|sport|skate|yoga|acrobat|cartwheel',
    'Balance and terrain': 'step|jump|climb|stair|obstacle|uneven|slope|balance|fall|slip|duck|squat|crawl|roll|flip|terrain',
    'Locomotion': 'walk|march|run|jog|sprint|turn|stride|limp|stroll|shuffle|locomotion',
    'Gestures and performance': 'gesture|wave|talk|signal|stretch|pantomime|rhyme|emotion|acting|yawn|bend|laugh|animal|story',
    'Daily life': 'everyday|daily|careful actions',
}
PARTNERS = {a: b for i in (18, 20, 22, 33) for a, b in ((i, i+1), (i+1, i))}
HOLD = {
    'BimanualARStepAndReach_001': 'Step and reach with both hands',
    'stand_and_reach_1st_depth_right_side_01': 'Standing reach, near right',
    'stand_and_reach_3rd_depth_left_side_06': 'Standing reach, far left',
    'slow_sidestep': 'Slow sidestep',
    'push_recover_from_stand': 'Recover from a push while standing',
    'shuffle_turn_in_place': 'Shuffle and turn in place',
    'squatting_001': 'Squat and rise',
}


def header(path, source):
    with path.open(encoding='utf-8-sig') as f:
        text = f.read(16384)
    if not text.startswith('HIERARCHY'):
        raise ValueError(f'Expected BVH data in {path.name}')
    frames = re.search(r'Frames:\s*(\d+)', text)
    timing = re.search(r'Frame Time:\s*([\d.]+)', text)
    if not frames or not timing:
        raise ValueError(f'Missing BVH timing in {path.name}')
    count, dt = int(frames[1]), float(timing[1])
    joints = set(re.findall(r'(?:ROOT|JOINT)\s+(\w+)', text))
    need = {'Hips', 'Spine', 'Spine1', 'Head', 'Neck1'}
    parts = ['Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot', 'ToeBase']
    if source == 'CMU':
        parts.append('HandIndex1')
    else:
        parts.extend(['SoleHeel_Estimated', 'SoleToe_Estimated'])
        need.update(['Z_UP_WORLD_ORIGIN', 'Spine2', 'Spine3', 'Neck'])
    need.update(side+name for side in ('Left', 'Right') for name in parts)
    if source == 'HOLD' and abs(dt-1/120) > 1e-6:
        raise ValueError(f'Expected a full-scale 120 Hz HOLD file in {path.name}')
    if need-joints or not .001 <= dt < 1 or count < 3:
        raise ValueError(f'Unsupported BVH in {path.name}: {sorted(need-joints)}')
    return count, dt


def index(folder):
    """Write a new index only after validating every recording. Keep existing indexes intact."""
    folder = Path(folder).resolve()
    if (folder/'motions.json').exists():
        raise FileExistsError('motions.json already exists. Move it aside before rebuilding.')
    titles, subjects = {}, {}
    cmu = folder/'CMU'
    descriptions = cmu/'cmu-mocap-index-text.txt'
    if descriptions.is_file() and descriptions.resolve().is_relative_to(folder):
        for line in descriptions.read_text(encoding='utf-8-sig').splitlines():
            if m := re.match(r'Subject #(\d+) \((.+)\)', line):
                subjects[int(m[1])] = m[2]
            if m := re.match(r'(\d+_\d+)\s+(.+)', line):
                titles[m[1]] = m[2].strip()
    table = {}
    for source in ('CMU', 'HOLD'):
        for path in sorted((folder/source).rglob('*.bvh')):
            if not path.resolve().is_relative_to(folder) or not path.is_file():
                raise ValueError(f'Expected a local recording inside the library: {path.name}')
            name = path.stem
            count, dt = header(path, source)
            key = source+':'+name
            if key in table:
                raise ValueError(f'Duplicate clip {key}')
            if source == 'CMU':
                subject, take = map(int, name.split('_'))
                title = titles.get(name, '')
                if title.casefold() in ('', 'unknown'):
                    title = subjects.get(subject, 'Unlabelled motion')+f' · {name}'
                if subject == 123:
                    title = 'Carry a suitcase, '+title
                tags = subjects.get(subject, '')
            else:
                title = HOLD.get(name, name.replace('_', ' '))
                tags = name
            category = next((k for label in (title, tags) for k, pattern in CATEGORIES.items()
                             if re.search(pattern, label, re.I)), 'Other')
            if 'shake hand' in title.casefold():
                tags += ' handshake'
            if source == 'HOLD':
                dt = 1/120
            row = dict(id=key, title=title, category=category, tags=tags, source=source,
                       seconds=round((count-(2 if source == 'CMU' else 1))*dt, 4),
                       file=path.relative_to(folder).as_posix())
            if source == 'CMU' and subject in PARTNERS:
                row.update(partner=f'CMU:{PARTNERS[subject]}_{take:02}', category='Paired interactions')
            table[key] = row
    for row in table.values():
        if row.get('partner') and row['partner'] not in table:
            del row['partner']
    if not table:
        raise ValueError('No CMU or HOLD motion files found')
    with (folder/'motions.json').open('x', encoding='utf-8') as stream:
        json.dump(list(table.values()), stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    return len(table), sum('partner' in row for row in table.values())//2
