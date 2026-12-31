# SPDX-License-Identifier: MIT
"""Assemble an offline extension from source and the generated static mesh only."""
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from zlib import crc32


def preview_payload(data):
    """Copy PNG pixels and color management verbatim, omitting optional file annotations."""
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('Invalid preview signature')
    pos = 8
    output = bytearray(data[:pos])
    while pos < len(data):
        size = int.from_bytes(data[pos:pos+4], 'big')
        tag = data[pos+4:pos+8]
        end = pos+12+size
        if end > len(data) or crc32(data[pos+4:end-4]) != int.from_bytes(data[end-4:end],'big'):
            raise ValueError(f'Damaged preview chunk {tag!r}')
        if tag not in (b'tEXt',b'zTXt',b'iTXt',b'eXIf',b'tIME'):
            output.extend(data[pos:end])
        pos = end
        if tag == b'IEND':
            if pos!=len(data):
                raise ValueError('Unexpected bytes after preview')
            return bytes(output)
    raise ValueError('Incomplete preview')

source = Path(__file__).resolve().parents[1] / 'nengine'
out = Path(sys.argv[sys.argv.index('--')+1] if '--' in sys.argv else 'out')
files = sorted(source.rglob('*.py')) + [source / p for p in ('blender_manifest.toml', 'abilities.json', 'COPYING', 'solver/LICENSE')]
files += sorted(source.glob('solver/*.json'))  # measured gait curves, with their credit lines
files += sorted(source.glob('library/pictures/*.png'))  # for the Add menu
files += sorted([*source.glob('engine/**/*LICENSE'), *source.glob('engine/**/licences/*.txt')])  # of the translated parts
members = {path.relative_to(source).as_posix():path for path in files}
if len(members)!=len(files) or 'library/body.json' in members:
    raise ValueError('Duplicate extension path')
members['library/body.json'] = out/'body.json'
with ZipFile(out/'nengine.zip', 'x', compression=ZIP_DEFLATED) as archive:
    for name, path in sorted(members.items()):
        if path.is_symlink() or not path.is_file() or any(p.startswith('.') for p in Path(name).parts):
            raise ValueError(f'Invalid extension file {name}')
        data = path.read_bytes()
        if name.endswith('.png'):
            data = preview_payload(data)
        info = ZipInfo(name, date_time=(1980,1,1,0,0,0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        archive.writestr(info,data,compress_type=ZIP_DEFLATED,compresslevel=7)
with ZipFile(out/'nengine.zip') as archive:
    if archive.testzip() or set(archive.namelist()) != set(members):
        raise ValueError('Extension verification failed')
print('Extension contains',len(members),'files')
