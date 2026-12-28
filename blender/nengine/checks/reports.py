# SPDX-License-Identifier: GPL-3.0-or-later
"""Store local check results without replacing text created or edited by the artist."""
from hashlib import blake2s

import bpy


def _digest(text):
    return blake2s(text.as_string().encode('utf-8')).hexdigest()


def write_report(scene, title, field, content):
    name = scene.get(field)
    block = bpy.data.texts.get(name) if isinstance(name, str) else None
    if (block is None or block.library or block.filepath or block.get('ne_report_title') != title
            or block.get('ne_report_digest') != _digest(block)
            or any(other != scene and other.get(field) == block.name for other in bpy.data.scenes)):
        block = bpy.data.texts.new(title)
    block.from_string(content)
    block['ne_report_title'] = title
    block['ne_report_digest'] = _digest(block)
    scene[field] = block.name
    return block.name
