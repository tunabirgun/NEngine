# SPDX-License-Identifier: GPL-3.0-or-later
"""A cat and two dogs eat from the ground: the same numbers as the JavaScript source, and it fades in from standing."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.engine import index as engine
from nengine.engine.characters import pets
from nengine.engine.js import Obj

# mouth x, y, z, neck pitch and drop of the body for a pet at (1, 0, 2) turned by 0.6, at 0.2 s
SOURCE = {
    ('cat', 'ginger'): (1.11547, .035, 2.16878, 1.13705, -.06),
    ('dog', 'terrier'): (1.17143, .035, 2.25058, 1.02147, -.0952),
    ('dog', 'shepherd'): (1.27812, .035, 2.40652, 1.19351, -.1856),
}


def main():
    kit = engine.core.createAtelier()
    root = kit.group()
    for (species, variant), wanted in SOURCE.items():
        pet = pets.createPet(kit, root, Obj(species=species, variant=variant, name=variant))
        place = Obj(x=1, y=0, z=2, yaw=.6)
        pose = pets.posePetEat(pet, place, .2)
        got = (*pose.mouth, pose.neck.pitch, pose.body.dy)
        assert max(abs(a - b) for a, b in zip(got, wanted)) < 2e-5, (species, variant, got, wanted)
        standing = pets.posePetEat(pet, place, .2, 0)
        assert standing.neck.pitch == standing.body.dy == 0
    print('PASS pet_eating:', ', '.join(v for _, v in SOURCE))


if __name__ == '__main__':
    main()
