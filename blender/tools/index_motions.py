# SPDX-License-Identifier: MIT
"""Build the same offline motion index as the Blender sidebar, using Python alone."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.motion_index import index


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path, help='Parent of the CMU and HOLD folders')
    try:
        count, pairs = index(parser.parse_args().folder)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(count, 'recordings and', pairs, 'pairs')
