// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runHygieneCheck } from '../scripts/check_oss_hygiene.mjs';

const folder = 'blender/nengine/library/pictures';
const thumbnail = readFileSync(new URL('../' + folder + '/armchair.png', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'nengine-icons-'));
function write(name, data) {
  const target = join(root, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data, { flag: 'wx' });
}

try {
  for (const name of ['armchair', 'material oak', 'light Street at Night']) {
    write(folder + '/' + name + '.png', thumbnail);
  }
  const valid = runHygieneCheck(root);
  assert.equal(valid.scannedFiles, 3);
  assert.deepEqual(valid.findings, []);

  const large = Buffer.from(thumbnail);
  large.writeUInt32BE(1920, 16);
  const annotated = Buffer.from(thumbnail);
  annotated.write('tEXt', 37, 'ascii');
  const broken = Buffer.from(thumbnail);
  const index = broken.indexOf('IDAT', 33, 'ascii');
  assert.ok(index > 0);
  broken[index + 4] = 0;
  const blocked = new Map([
    ['src/armchair.png', thumbnail],
    [folder + '/drafts/chair.png', thumbnail],
    [folder + '/full_frame.png', large],
    [folder + '/notes.png', annotated],
    [folder + '/appended.png', Buffer.concat([thumbnail, Buffer.from('notes')])],
    [folder + '/broken.png', broken],
    [folder + '/truncated.png', thumbnail.subarray(0, -1)],
    [folder + '/clip.mp4', thumbnail],
  ]);
  for (const [name, data] of blocked) write(name, data);
  const result = runHygieneCheck(root);
  assert.equal(result.ok, false);
  assert.ok(result.findings.every(item => item.rule === 'forbidden-media-binary'));
  assert.deepEqual(result.findings.map(item => item.file).sort(), [...blocked.keys()].sort());
  console.log('PASS Blender menu previews and', blocked.size, 'rejected media fixtures');
} finally {
  rmSync(root, { recursive: true, force: true });
}
