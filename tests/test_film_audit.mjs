#!/usr/bin/env node
/**
 * NEngine Film Audit & Diff Suite: auditFilm, diffFilms, FILM_LIMITS
 *
 * Synthesizes test films from ffmpeg's own sources (`testsrc2`, `sine`, `color`,
 * `anullsrc`) encoded with `encodeFilm` / `muxFilm` across three sizes and frame
 * rates. Proves every audit rule with `proveAudit` against planted faults and
 * healthy edge cases (fades, mid-film dips, end cuts, meant dark scenes, smooth
 * fast loops, still CRF-18 loops, slow smooth motion, cross-seam rest, healthy
 * title words), verifies repeated-frame warnings, silence peak messages, corrupt
 * headers, and checks `diffFilms` on identical clips, 40x40 boxes, offset clips,
 * PNG diff maps, truncated/uncounted MKV-vs-MP4 inputs, 1-px 1-step lossless diffs
 * at `scale: 1, threshold: 0`, and pure chroma diffs.
 *
 * If ffmpeg / libx264 is missing, runs pure-JS checks, prints
 * `SKIPPED: ffmpeg not found`, and exits 0 (or 1 when `NENGINE_NEEDS_FFMPEG=1`).
 *
 * Run: node tests/test_film_audit.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FILM_LIMITS, auditFilm, diffFilms } from '../src/capture/film_audit.js';
import { encodeFilm, muxFilm } from '../src/capture/film_steps.js';
import { proveAudit } from '../src/validation/proof.js';

const CONDITIONS = [
  { name: 'landscape_60', width: 320, height: 180, fps: 60, frames: 36 },
  { name: 'upright_30', width: 240, height: 320, fps: 30, frames: 36 },
  { name: 'sd_24', width: 320, height: 240, fps: 24, frames: 36 },
];

let passed = 0;
const ok = (value, msg) => {
  assert.ok(value, msg);
  passed++;
};
const eq = (actual, expected, msg) => {
  assert.equal(actual, expected, msg);
  passed++;
};
const rejects = async (fn, match, msg) => {
  await assert.rejects(fn, match, msg);
  passed++;
};

function hasFfmpegAndLibx264() {
  const ff = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (ff.error || ff.status !== 0) return false;
  const fp = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  if (fp.error || fp.status !== 0) return false;
  return /\blibx264\b/.test(ff.stdout || '');
}

function runFfmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function appendFreeBox(srcFile, dstFile, text) {
  const src = fs.readFileSync(srcFile);
  const payload = Buffer.from(text, 'utf8');
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(8 + payload.length, 0);
  hdr.write('free', 4, 'ascii');
  fs.writeFileSync(dstFile, Buffer.concat([src, hdr, payload]));
}

async function makeCleanFilm(dir, name, { width, height, fps, frames, extraVf = null, sound = false }) {
  const raw = path.join(dir, `${name}_raw.mp4`);
  const enc = path.join(dir, `${name}_enc.mp4`);
  const srcFilter = `testsrc2=size=${width}x${height}:rate=${fps}:duration=${(frames / fps + 0.5).toFixed(4)}`;
  const vfArgs = extraVf ? ['-vf', extraVf] : [];
  runFfmpeg(['-f', 'lavfi', '-i', srcFilter, ...vfArgs, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', raw]);
  await encodeFilm(raw, enc, { preset: 'ultrafast', crf: 10 });
  if (!sound) return enc;

  const wav = path.join(dir, `${name}.wav`);
  const out = path.join(dir, `${name}.mp4`);
  const dur = (frames / fps + 0.25).toFixed(4);
  runFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`, '-c:a', 'pcm_s24le', wav]);
  await muxFilm(enc, wav, out);
  return out;
}

// ---------------------------------------------------------------------------
// 1. Pure-JS checks (no ffmpeg needed): import without ffmpeg, limits, arg errors
// ---------------------------------------------------------------------------
async function testWithoutFfmpeg() {
  ok(typeof FILM_LIMITS === 'object' && FILM_LIMITS !== null, 'FILM_LIMITS exported');
  eq(FILM_LIMITS.longSide, 720, 'default longSide is 720');
  eq(FILM_LIMITS.stillSeconds, 2, 'default stillSeconds is 2 s');
  eq(FILM_LIMITS.blackMean, 2, 'default blackMean is 2');

  const modUrl = new URL('../src/capture/film_audit.js', import.meta.url).href;
  const sub = spawnSync(
    process.execPath,
    ['-e', `import(${JSON.stringify(modUrl)}).then(m => console.log(typeof m.auditFilm, typeof m.diffFilms))`],
    { env: { ...process.env, PATH: '' }, encoding: 'utf8' },
  );
  eq(sub.status, 0, `import without PATH succeeds: ${sub.stderr}`);
  eq(sub.stdout.trim(), 'function function', 'exports available without ffmpeg on PATH');

  const emptyPathSub = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
       const { auditFilm, diffFilms } = await import(${JSON.stringify(modUrl)});
       const f = path.join(os.tmpdir(), 'nengine-no-ffmpeg-' + process.pid + '.mp4');
       fs.writeFileSync(f, 'x');
       try {
         let e1 = '', e2 = '';
         try { await auditFilm(f); } catch (e) { e1 = e.message; }
         try { await diffFilms(f, f); } catch (e) { e2 = e.message; }
         console.log(JSON.stringify({ e1, e2 }));
       } finally { fs.rmSync(f, { force: true }); }`,
    ],
    { env: { ...process.env, PATH: '' }, encoding: 'utf8' },
  );
  eq(emptyPathSub.status, 0, `empty-PATH call check exited 0: ${emptyPathSub.stderr}`);
  const errs = JSON.parse(emptyPathSub.stdout.trim());
  ok(/ffmpeg/i.test(errs.e1), `auditFilm without ffmpeg gives clear error (${errs.e1})`);
  ok(/ffmpeg/i.test(errs.e2), `diffFilms without ffmpeg gives clear error (${errs.e2})`);

  await rejects(() => auditFilm(null), TypeError, 'auditFilm rejects non-string path');
  await rejects(() => diffFilms(null, 'b.mp4'), TypeError, 'diffFilms rejects non-string path');
}

// ---------------------------------------------------------------------------
// 2. Three sizes & rates + healthy cases (1.4 s rest, fades, dips, cuts,
//    meant dark scene, smooth fast loop, CRF-18 still loop, slow motion,
//    subtle 18-grey motion killing M5, cross-seam 1.4 s rest, healthy words)
// ---------------------------------------------------------------------------
async function testCleanAndHealthyCases(dir) {
  for (const c of CONDITIONS) {
    const film = await makeCleanFilm(dir, `clean_${c.name}`, { ...c, sound: true });
    const report = await auditFilm(film, {
      fps: c.fps,
      frames: c.frames,
      width: c.width,
      height: c.height,
      sound: { lufs: [-30, -10], peak: -1 },
    });
    eq(report.ok, true, `${c.name}: clean film passes (${JSON.stringify(report.violations)})`);
    eq(report.checked.frames, c.frames, `${c.name}: checked.frames exact`);
    eq(report.checked.steps, c.frames - 1, `${c.name}: checked.steps exact`);
    ok(report.checked.bytes > 0, `${c.name}: checked.bytes > 0`);
    ok(report.checked.soundSeconds > 0, `${c.name}: checked.soundSeconds > 0`);
    ok(Number.isFinite(report.metrics.lufs), `${c.name}: metrics.lufs measured`);
    ok(Number.isFinite(report.metrics.peak), `${c.name}: metrics.peak measured`);
    eq(report.metrics.seconds.length, Math.ceil(c.frames / c.fps), 'One interval per second');
    eq(report.metrics.seconds.reduce((n, segment) => n + segment.frames, 0), c.frames, 'No gaps at second boundaries');
    if (c.name === 'upright_30') {
      const box = { id: 'facade', x: .1, y: .1, width: .8, height: .8 };
      const moving = await auditFilm(film, { staticRegions: [{ ...box, maxStep: 0, maxMean: 0 }] });
      for (const code of ['STATIC_REGION_CHANGED', 'BORDER_LEVEL'])
        ok(moving.violations.some(v => v.code === code && v.id === box.id), code);
      await rejects(() => auditFilm(film, { staticRegions: [{ ...box, x: .9 }] }), RangeError, 'region outside image');
    }
  }

  const W = 240, H = 180, FPS = 30, N = 90;

  // 2a. Clean 1.4 s rest (42 frames at 30 fps) between moving segments -> pass (limit 2 s)
  const p1 = path.join(dir, 'rest_p1.mp4');
  const p2 = path.join(dir, 'rest_p2.mp4');
  const p3 = path.join(dir, 'rest_p3.mp4');
  const stillPng = path.join(dir, 'rest_still.png');
  const listFile = path.join(dir, 'rest_list.txt');
  const restRaw = path.join(dir, 'rest_raw.mp4');
  const restEnc = path.join(dir, 'rest_enc.mp4');

  runFfmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}:duration=1`, '-frames:v', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', p1]);
  runFfmpeg(['-i', p1, '-vf', 'select=eq(n\\,23)', '-vframes', '1', stillPng]);
  runFfmpeg(['-loop', '1', '-i', stillPng, '-r', String(FPS), '-frames:v', '42', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', p2]);
  runFfmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}:duration=2`, '-ss', '0.8', '-frames:v', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', p3]);
  fs.writeFileSync(listFile, `file '${p1}'\nfile '${p2}'\nfile '${p3}'\n`);
  runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', restRaw]);
  await encodeFilm(restRaw, restEnc, { preset: 'ultrafast', crf: 10 });

  const restReport = await auditFilm(restEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(restReport.ok, true, `1.4 s rest is clean (${JSON.stringify(restReport.violations)})`);
  ok(restReport.metrics.longestStillSeconds >= 1.3 && restReport.metrics.longestStillSeconds < 2.0, `measured still run ~1.4 s (got ${restReport.metrics.longestStillSeconds.toFixed(2)} s)`);

  const strictRest = await auditFilm(restEnc, { fps: FPS, frames: N, width: W, height: H, limits: { stillSeconds: 1.0 } });
  eq(strictRest.ok, false, 'custom stillSeconds: 1.0 catches 1.4 s rest');
  ok(strictRest.violations.some((v) => v.code === 'STANDS_STILL'), 'custom limit raises STANDS_STILL');

  // 2b. Healthy fade out to black, fade in from black, and smooth mid-film dip to black
  const srcMoving = path.join(dir, 'h_moving.mp4');
  runFfmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}:duration=3.2`, '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', srcMoving]);

  const fadeOutEnc = path.join(dir, 'h_fade_out.mp4');
  const fadeOutRaw = path.join(dir, 'h_fade_out_raw.mp4');
  runFfmpeg(['-i', srcMoving, '-vf', 'fade=t=out:st=2.0:d=0.9', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', fadeOutRaw]);
  await encodeFilm(fadeOutRaw, fadeOutEnc, { preset: 'ultrafast', crf: 8 });
  const fadeOutRep = await auditFilm(fadeOutEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(fadeOutRep.ok, true, `healthy fade to black passes (${JSON.stringify(fadeOutRep.violations)})`);

  const fadeInEnc = path.join(dir, 'h_fade_in.mp4');
  const fadeInRaw = path.join(dir, 'h_fade_in_raw.mp4');
  runFfmpeg(['-i', srcMoving, '-vf', 'fade=t=in:st=0:d=0.9', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', fadeInRaw]);
  await encodeFilm(fadeInRaw, fadeInEnc, { preset: 'ultrafast', crf: 8 });
  const fadeInRep = await auditFilm(fadeInEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(fadeInRep.ok, true, `healthy fade in from black passes (${JSON.stringify(fadeInRep.violations)})`);

  // Smooth mid-film dip to black (0.6 s fade out at 0.9..1.5 s + 0.6 s fade in at 1.5..2.1 s)
  const dipRaw = path.join(dir, 'h_dip_raw.mp4');
  const dipEnc = path.join(dir, 'h_dip.mp4');
  runFfmpeg([
    '-i', srcMoving,
    '-filter_complex',
    '[0:v]split[a][b];[a]trim=start_frame=0:end_frame=45,setpts=PTS-STARTPTS,fade=t=out:st=0.9:d=0.6[fa];[b]trim=start_frame=45:end_frame=90,setpts=PTS-STARTPTS,fade=t=in:st=0:d=0.6[fb];[fa][fb]concat=n=2:v=1:a=0',
    '-r', String(FPS), '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p',
    dipRaw,
  ]);
  await encodeFilm(dipRaw, dipEnc, { preset: 'ultrafast', crf: 8 });
  const dipRep = await auditFilm(dipEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(dipRep.ok, true, `healthy mid-film smooth dip to black passes (${JSON.stringify(dipRep.violations)})`);

  // 2c. Healthy cut to darker scene near the end (0.27 s = 8 frames remaining, non-black)
  const cutEndRaw = path.join(dir, 'h_cut_end_raw.mp4');
  const cutEndEnc = path.join(dir, 'h_cut_end.mp4');
  runFfmpeg([
    '-i', srcMoving,
    '-vf', "eq=brightness=-0.35:enable='gte(n,82)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p',
    cutEndRaw,
  ]);
  await encodeFilm(cutEndRaw, cutEndEnc, { preset: 'ultrafast', crf: 8 });
  const cutEndRep = await auditFilm(cutEndEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(cutEndRep.ok, true, `healthy cut to darker scene near end passes (${JSON.stringify(cutEndRep.violations)})`);

  // 2d. Healthy meant dark scene mid-film lasting 0.7 s (21 frames > 0.5 s, mean ~30, hard cuts) -> kills M3!
  const darkSceneRaw = path.join(dir, 'h_dark_scene_raw.mp4');
  const darkSceneEnc = path.join(dir, 'h_dark_scene.mp4');
  runFfmpeg([
    '-i', srcMoving,
    '-vf', "lutyuv=y='16+(val-16)*0.25':enable='between(n,35,55)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p',
    darkSceneRaw,
  ]);
  await encodeFilm(darkSceneRaw, darkSceneEnc, { preset: 'ultrafast', crf: 8 });
  const darkSceneRep = await auditFilm(darkSceneEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(darkSceneRep.ok, true, `healthy 0.7 s meant dark scene passes (kills M3) (${JSON.stringify(darkSceneRep.violations)})`);

  // 2e. Healthy slow smooth motion ramp (3.0 s, +2 grey/frame) -> neither DARK_FRAME nor STANDS_STILL
  const slowRaw = path.join(dir, 'h_slow_raw.mp4');
  const slowEnc = path.join(dir, 'h_slow.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS},geq=lum=40+N*2:cb=128:cr=128`,
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p',
    slowRaw,
  ]);
  await encodeFilm(slowRaw, slowEnc, { preset: 'ultrafast', crf: 8 });
  const slowRep = await auditFilm(slowEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(slowRep.ok, true, `healthy 3.0 s slow smooth motion passes (${JSON.stringify(slowRep.violations)})`);

  // 2f. Subtle moving clip with ~18 grey/frame pixel steps (> 12, < 24) -> kills M5!
  const subtleRaw = path.join(dir, 'h_subtle18_raw.mp4');
  const subtleEnc = path.join(dir, 'h_subtle18.mp4');
  // Small alternating checkerboard patch (24x24) toggling by 18 grey on every frame;
  // stays within 18 grey of frame 0 so anchor check also stays <= 18 (< 24) if M5 mutates stillPixelDiff to 24!
  runFfmpeg([
    '-f', 'lavfi', '-i',
    `color=c=gray:s=${W}x${H}:r=${FPS},geq=lum='if(between(X,40,63)*between(Y,40,63),120+18*mod(N,2),120)':cb=128:cr=128`,
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p',
    subtleRaw,
  ]);
  await encodeFilm(subtleRaw, subtleEnc, { preset: 'ultrafast', crf: 3 });
  const subtleRep = await auditFilm(subtleEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(subtleRep.ok, true, `subtle 18-grey pixel step passes at stillPixelDiff=12 (kills M5) (${JSON.stringify(subtleRep.violations)})`);

  // 2g. Healthy smooth fast periodic loops: pulse at seam + moving bars/discs at 4, 8, 16, 32 px/frame
  //     (horizontal, diagonal, and round circular orbit) must all pass without JOIN_JUMPS.
  const pulseRaw = path.join(dir, 'h_pulse_raw.mp4');
  const pulseEnc = path.join(dir, 'h_pulse.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i',
    `color=c=gray:s=${W}x${H}:r=${FPS},geq=lum='128+75*sin(2*PI*N/30)*exp(-8*(1-cos(2*PI*N/30)))':cb=128:cr=128`,
    '-frames:v', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
    pulseRaw,
  ]);
  await encodeFilm(pulseRaw, pulseEnc, { preset: 'ultrafast', crf: 6 });
  const pulseRep = await auditFilm(pulseEnc, { fps: FPS, frames: 30, width: W, height: H, loop: true });
  eq(pulseRep.ok, true, `healthy smooth fast periodic loop passes (${JSON.stringify(pulseRep.violations)})`);

  // Fast moving bars/discs at 4, 8, 16, 32 px/frame across horizontal, diagonal, and round motion
  const fastLoopSpecs = [
    // Exact periodic widths so v * frames === width (seamless wrap across frame N-1 -> 0)
    { name: 'horiz_4px', w: 240, h: 160, frames: 60, expr: "if(lt(mod(X-4*N+2400,240),36),220,40)" },
    { name: 'horiz_8px', w: 240, h: 160, frames: 30, expr: "if(lt(mod(X-8*N+2400,240),40),220,40)" },
    { name: 'horiz_16px', w: 256, h: 160, frames: 16, expr: "if(lt(mod(X-16*N+2560,256),40),220,40)" },
    { name: 'horiz_32px', w: 256, h: 160, frames: 8, expr: "if(lt(mod(X-32*N+2560,256),40),220,40)" },
    { name: 'diag_4px', w: 240, h: 240, frames: 80, expr: "if(lt(mod(X-3*N+2400,240),36)*lt(mod(Y-3*N+2400,240),36),220,40)" },
    { name: 'diag_8px', w: 240, h: 240, frames: 40, expr: "if(lt(mod(X-6*N+2400,240),36)*lt(mod(Y-6*N+2400,240),36),220,40)" },
    { name: 'diag_16px', w: 240, h: 240, frames: 20, expr: "if(lt(mod(X-12*N+2400,240),36)*lt(mod(Y-12*N+2400,240),36),220,40)" },
    { name: 'diag_32px', w: 240, h: 240, frames: 10, expr: "if(lt(mod(X-24*N+2400,240),36)*lt(mod(Y-24*N+2400,240),36),220,40)" },
    // Round disc orbiting on a circle: speed = 2*PI*r/frames (~4, 8, 16, 32 px/frame)
    { name: 'round_4px', w: 240, h: 240, frames: 96, expr: "if(lt(hypot(X-(120+60*cos(2*PI*N/96)),Y-(120+60*sin(2*PI*N/96))),18),220,40)" },
    { name: 'round_8px', w: 240, h: 240, frames: 48, expr: "if(lt(hypot(X-(120+60*cos(2*PI*N/48)),Y-(120+60*sin(2*PI*N/48))),18),220,40)" },
    { name: 'round_16px', w: 240, h: 240, frames: 24, expr: "if(lt(hypot(X-(120+60*cos(2*PI*N/24)),Y-(120+60*sin(2*PI*N/24))),18),220,40)" },
    { name: 'round_32px', w: 240, h: 240, frames: 12, expr: "if(lt(hypot(X-(120+60*cos(2*PI*N/12)),Y-(120+60*sin(2*PI*N/12))),18),220,40)" },
  ];
  for (const sp of fastLoopSpecs) {
    const rPath = path.join(dir, `h_fast_${sp.name}_raw.mp4`);
    const ePath = path.join(dir, `h_fast_${sp.name}.mp4`);
    runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=black:s=${sp.w}x${sp.h}:r=${FPS},geq=lum='${sp.expr}':cb=128:cr=128`,
      '-frames:v', String(sp.frames), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
      rPath,
    ]);
    await encodeFilm(rPath, ePath, { preset: 'ultrafast', crf: 6 });
    const rep = await auditFilm(ePath, { fps: FPS, frames: sp.frames, width: sp.w, height: sp.h, loop: true });
    eq(rep.ok, true, `healthy fast moving loop ${sp.name} passes (${JSON.stringify(rep.violations)})`);
  }

  // Planted 12x12 bright box on the last frame of a fast 8 px/frame moving bar loop MUST still be caught!
  const fastBoxRaw = path.join(dir, 'f_fast_box12_raw.mp4');
  const fastBoxEnc = path.join(dir, 'f_fast_box12.mp4');
  runFfmpeg([
    '-i', path.join(dir, 'h_fast_horiz_8px.mp4'),
    '-vf', "drawbox=x=120:y=20:w=12:h=12:color=white:t=fill:enable='eq(n,29)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
    fastBoxRaw,
  ]);
  await encodeFilm(fastBoxRaw, fastBoxEnc, { preset: 'ultrafast', crf: 6 });
  const fastBoxRep = await auditFilm(fastBoxEnc, { fps: FPS, frames: 30, width: 240, height: 160, loop: true });
  eq(fastBoxRep.ok, false, '12x12 box on last frame of 8 px/frame moving loop fails');
  ok(fastBoxRep.violations.some((v) => v.code === 'JOIN_JUMPS'), `12x12 box on moving loop raises JOIN_JUMPS (got ${JSON.stringify(fastBoxRep.violations)})`);

  // 2h. Healthy still textured loop (1.5 s) encoded at CRF 18 -> must not false-alarm JOIN_JUMPS
  const stillCrfRaw = path.join(dir, 'h_still_crf18_raw.mp4');
  const stillCrfEnc = path.join(dir, 'h_still_crf18.mp4');
  runFfmpeg(['-loop', '1', '-i', stillPng, '-r', String(FPS), '-frames:v', '45', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', stillCrfRaw]);
  await encodeFilm(stillCrfRaw, stillCrfEnc, { preset: 'ultrafast', crf: 18 });
  const stillCrfRep = await auditFilm(stillCrfEnc, { fps: FPS, frames: 45, width: W, height: H, loop: true });
  eq(stillCrfRep.ok, true, `healthy 1.5 s still textured loop at CRF 18 passes (${JSON.stringify(stillCrfRep.violations)})`);

  // 2i. Healthy 1.4 s rest spanning across loop seam (0.7 s end + 0.7 s start = 42 frames)
  const seamRestRaw = path.join(dir, 'h_seam_rest_raw.mp4');
  const seamRestEnc = path.join(dir, 'h_seam_rest.mp4');
  const sr1 = path.join(dir, 'sr_p1.mp4');
  const sr2 = path.join(dir, 'sr_p2.mp4');
  const sr3 = path.join(dir, 'sr_p3.mp4');
  const srList = path.join(dir, 'sr_list.txt');
  runFfmpeg(['-loop', '1', '-i', stillPng, '-r', String(FPS), '-frames:v', '21', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', sr1]);
  runFfmpeg(['-i', p1, '-filter_complex', '[0:v]split[a][b];[a]reverse[r];[r][b]concat=n=2:v=1:a=0', '-r', String(FPS), '-frames:v', '48', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', sr2]);
  runFfmpeg(['-loop', '1', '-i', stillPng, '-r', String(FPS), '-frames:v', '21', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', sr3]);
  fs.writeFileSync(srList, `file '${sr1}'\nfile '${sr2}'\nfile '${sr3}'\n`);
  runFfmpeg(['-f', 'concat', '-safe', '0', '-i', srList, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', seamRestRaw]);
  await encodeFilm(seamRestRaw, seamRestEnc, { preset: 'ultrafast', crf: 8 });
  const seamRestRep = await auditFilm(seamRestEnc, { fps: FPS, frames: N, width: W, height: H, loop: true });
  eq(seamRestRep.ok, true, `healthy 1.4 s rest across loop seam passes (${JSON.stringify(seamRestRep.violations)})`);

  // 2j. Healthy English words (Monochrome, Chromium, Lavender, Enclave, polished chrome) in free box must NOT trigger NAMES_A_TOOL
  const healthyWordsFilm = path.join(dir, 'h_healthy_words.mp4');
  appendFreeBox(restEnc, healthyWordsFilm, 'Monochrome Chromium Lavender Enclave polished chrome studio');
  const healthyWordsRep = await auditFilm(healthyWordsFilm, { fps: FPS, frames: N, width: W, height: H });
  eq(healthyWordsRep.ok, true, `healthy words in MP4 free box do not false-alarm NAMES_A_TOOL (${JSON.stringify(healthyWordsRep.violations)})`);
}

// ---------------------------------------------------------------------------
// 3. proveAudit with planted faults covering every auditFilm rule + all mutations
// ---------------------------------------------------------------------------
async function testAuditPlantedFaults(dir) {
  const W = 240, H = 180, FPS = 30, N = 90; // 3.0 s

  const half = path.join(dir, 'loop_half.mp4');
  const loopRaw = path.join(dir, 'loop_raw.mp4');
  const loopEnc = path.join(dir, 'loop_enc.mp4');
  const cleanWav = path.join(dir, 'loop_clean.wav');
  const cleanFilm = path.join(dir, 'loop_clean.mp4');

  runFfmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${FPS}:duration=2`, '-frames:v', '45', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', half]);
  runFfmpeg(['-i', half, '-filter_complex', '[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0', '-r', String(FPS), '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', loopRaw]);
  await encodeFilm(loopRaw, loopEnc, { preset: 'ultrafast', crf: 8 });
  runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3.5', '-c:a', 'pcm_s24le', cleanWav]);
  await muxFilm(loopEnc, cleanWav, cleanFilm);

  const opts = {
    fps: FPS,
    frames: N,
    width: W,
    height: H,
    loop: true,
    sound: { lufs: [-26, -12], peak: -1 },
  };
  const nonLoopOpts = { ...opts, loop: false };
  const cleanReport = await auditFilm(cleanFilm, opts);

  // Fault 1a: one black frame in the middle (frame 45) -> DARK_FRAME
  const darkRaw = path.join(dir, 'fault_dark_raw.mp4');
  const darkEnc = path.join(dir, 'fault_dark_enc.mp4');
  const darkFilm = path.join(dir, 'fault_dark.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='eq(n,45)'", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', darkRaw]);
  await encodeFilm(darkRaw, darkEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(darkEnc, cleanWav, darkFilm);
  const darkReport = await auditFilm(darkFilm, opts);

  // Fault 1b & 1c: single black frame at frame 0 AND at frame N-1 (non-loop -> kills M10!)
  const dark0Raw = path.join(dir, 'fault_dark0_raw.mp4');
  const dark0Enc = path.join(dir, 'fault_dark0_enc.mp4');
  const dark0Film = path.join(dir, 'fault_dark0.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='eq(n,0)'", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', dark0Raw]);
  await encodeFilm(dark0Raw, dark0Enc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(dark0Enc, cleanWav, dark0Film);
  const dark0Report = await auditFilm(dark0Film, nonLoopOpts);

  const darkLastRaw = path.join(dir, 'fault_dark_last_raw.mp4');
  const darkLastEnc = path.join(dir, 'fault_dark_last_enc.mp4');
  const darkLastFilm = path.join(dir, 'fault_dark_last.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', `drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='eq(n,${N - 1})'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', darkLastRaw]);
  await encodeFilm(darkLastRaw, darkLastEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(darkLastEnc, cleanWav, darkLastFilm);
  const darkLastReport = await auditFilm(darkLastFilm, nonLoopOpts);

  // Fault 1d: 10-frame (0.33 s <= 0.5 s) abrupt dark flash mid-film -> DARK_FRAME
  const dark10Raw = path.join(dir, 'fault_dark10_raw.mp4');
  const dark10Enc = path.join(dir, 'fault_dark10_enc.mp4');
  const dark10Film = path.join(dir, 'fault_dark10.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(n,40,49)'", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', dark10Raw]);
  await encodeFilm(dark10Raw, dark10Enc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(dark10Enc, cleanWav, dark10Film);
  const dark10Report = await auditFilm(dark10Film, nonLoopOpts);

  // Fault 2: black stretch > 0.5 s (24 frames = 0.8 s) -> BLACK
  const blackRaw = path.join(dir, 'fault_black_raw.mp4');
  const blackEnc = path.join(dir, 'fault_black_enc.mp4');
  const blackFilm = path.join(dir, 'fault_black.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', "drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(n,30,53)'", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', blackRaw]);
  await encodeFilm(blackRaw, blackEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(blackEnc, cleanWav, blackFilm);
  const blackReport = await auditFilm(blackFilm, opts);

  // Fault 3a: stretch of 2.5 s frozen mid-film -> STANDS_STILL
  const freezeStill = path.join(dir, 'fault_freeze.png');
  const freezeRaw = path.join(dir, 'fault_freeze_raw.mp4');
  const freezeEnc = path.join(dir, 'fault_freeze_enc.mp4');
  const freezeFilm = path.join(dir, 'fault_freeze.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', 'select=eq(n\\,10)', '-vframes', '1', freezeStill]);
  runFfmpeg([
    '-i', loopEnc,
    '-loop', '1', '-i', freezeStill,
    '-filter_complex', "[0:v][1:v]overlay=0:0:enable='between(n,10,84)':shortest=1",
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', freezeRaw,
  ]);
  await encodeFilm(freezeRaw, freezeEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(freezeEnc, cleanWav, freezeFilm);
  const freezeReport = await auditFilm(freezeFilm, opts);

  // Fault 3b: 2.5 s frozen stretch spanning across the loop seam (1.0 s end + 1.5 s start) -> STANDS_STILL
  const seamFreezeStill = path.join(dir, 'fault_seam_freeze.png');
  const seamFreezeRaw = path.join(dir, 'fault_seam_freeze_raw.mp4');
  const seamFreezeEnc = path.join(dir, 'fault_seam_freeze_enc.mp4');
  const seamFreezeFilm = path.join(dir, 'fault_seam_freeze.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', 'select=eq(n\\,0)', '-vframes', '1', seamFreezeStill]);
  runFfmpeg([
    '-i', loopEnc,
    '-loop', '1', '-i', seamFreezeStill,
    '-filter_complex', "[0:v][1:v]overlay=0:0:enable='lt(n,45)+gte(n,60)':shortest=1",
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', seamFreezeRaw,
  ]);
  await encodeFilm(seamFreezeRaw, seamFreezeEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(seamFreezeEnc, cleanWav, seamFreezeFilm);
  const seamFreezeReport = await auditFilm(seamFreezeFilm, opts);

  // Warning test: single repeated frame inside movement -> REPEATED_FRAME warning (ok stays true)
  const repRaw = path.join(dir, 'warn_repeat_raw.mp4');
  const repEnc = path.join(dir, 'warn_repeat_enc.mp4');
  runFfmpeg([
    '-i', loopEnc,
    '-filter_complex',
    '[0:v]split=3[a][b][c];[a]trim=start_frame=0:end_frame=21,setpts=PTS-STARTPTS[p1];[b]trim=start_frame=20:end_frame=21,setpts=PTS-STARTPTS[dup];[c]trim=start_frame=22:end_frame=90,setpts=PTS-STARTPTS[p2];[p1][dup][p2]concat=n=3:v=1:a=0',
    '-r', String(FPS), '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
    repRaw,
  ]);
  await encodeFilm(repRaw, repEnc, { preset: 'ultrafast', crf: 6 });
  const repReport = await auditFilm(repEnc, { fps: FPS, frames: N, width: W, height: H });
  eq(repReport.ok, true, `single repeated frame stays warning-only ok=true (${JSON.stringify(repReport.violations)})`);
  ok(
    Array.isArray(repReport.warnings) && repReport.warnings.some((w) => w.code === 'REPEATED_FRAME'),
    `single repeated frame inside movement emits REPEATED_FRAME warning (got ${JSON.stringify(repReport.warnings)})`,
  );

  // Fault 4a: brighter last frame in a loop -> JOIN_JUMPS
  const joinRaw = path.join(dir, 'fault_join_raw.mp4');
  const joinEnc = path.join(dir, 'fault_join_enc.mp4');
  const joinFilm = path.join(dir, 'fault_join.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', `eq=brightness=0.55:enable='eq(n,${N - 1})'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', joinRaw]);
  await encodeFilm(joinRaw, joinEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(joinEnc, cleanWav, joinFilm);
  const joinReport = await auditFilm(joinFilm, opts);

  // Fault 4b: gradual non-looping drift -> JOIN_JUMPS
  const driftRaw = path.join(dir, 'fault_drift_raw.mp4');
  const driftEnc = path.join(dir, 'fault_drift_enc.mp4');
  const driftFilm = path.join(dir, 'fault_drift.mp4');
  runFfmpeg(['-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS},geq=lum=40+N*2:cb=128:cr=128`, '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', driftRaw]);
  await encodeFilm(driftRaw, driftEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(driftEnc, cleanWav, driftFilm);
  const driftReport = await auditFilm(driftFilm, opts);

  // Fault 4c: snap-back on last frame (frame N-1 = frame 0 on non-looping ramp) -> JOIN_JUMPS
  const snapRaw = path.join(dir, 'fault_snap_raw.mp4');
  const snapEnc = path.join(dir, 'fault_snap_enc.mp4');
  const snapFilm = path.join(dir, 'fault_snap.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS},geq=lum='if(eq(N,89),40,40+N*2)':cb=128:cr=128`,
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', snapRaw,
  ]);
  await encodeFilm(snapRaw, snapEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(snapEnc, cleanWav, snapFilm);
  const snapReport = await auditFilm(snapFilm, opts);

  // Fault 4d: TWO altered end frames (N-2 and N-1 brightened) -> JOIN_JUMPS
  const twoEndRaw = path.join(dir, 'fault_two_end_raw.mp4');
  const twoEndEnc = path.join(dir, 'fault_two_end_enc.mp4');
  const twoEndFilm = path.join(dir, 'fault_two_end.mp4');
  runFfmpeg(['-i', loopEnc, '-vf', `eq=brightness=0.55:enable='between(n,${N - 2},${N - 1})'`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', twoEndRaw]);
  await encodeFilm(twoEndRaw, twoEndEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(twoEndEnc, cleanWav, twoEndFilm);
  const twoEndReport = await auditFilm(twoEndFilm, opts);

  // Fault 4e: mid-loop cut + broken join -> JOIN_JUMPS
  const cutJoinRaw = path.join(dir, 'fault_cut_join_raw.mp4');
  const cutJoinEnc = path.join(dir, 'fault_cut_join_enc.mp4');
  const cutJoinFilm = path.join(dir, 'fault_cut_join.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${FPS},geq=lum='if(lt(N,45),60+mod(N,3)*2,160+mod(N,3)*2)':cb=128:cr=128`,
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', cutJoinRaw,
  ]);
  await encodeFilm(cutJoinRaw, cutJoinEnc, { preset: 'ultrafast', crf: 8 });
  await muxFilm(cutJoinEnc, cleanWav, cutJoinFilm);
  const cutJoinReport = await auditFilm(cutJoinFilm, opts);

  // Fault 4f: pure chroma glitch on last frame (identical Y, shifted U/V) -> JOIN_JUMPS
  const chromaJoinRaw = path.join(dir, 'fault_chroma_join_raw.mp4');
  const chromaJoinEnc = path.join(dir, 'fault_chroma_join_enc.mp4');
  const chromaJoinFilm = path.join(dir, 'fault_chroma_join.mp4');
  runFfmpeg([
    '-i', loopEnc,
    '-vf', `geq=lum='lum(X,Y)':cb='if(eq(N,${N - 1}),220,cb(X,Y))':cr='if(eq(N,${N - 1}),220,cr(X,Y))'`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
    chromaJoinRaw,
  ]);
  await encodeFilm(chromaJoinRaw, chromaJoinEnc, { preset: 'ultrafast', crf: 6 });
  await muxFilm(chromaJoinEnc, cleanWav, chromaJoinFilm);
  const chromaJoinReport = await auditFilm(chromaJoinFilm, opts);

  // Fault 4g: small 12x12 bright box on last frame only -> JOIN_JUMPS
  const box12Raw = path.join(dir, 'fault_box12_raw.mp4');
  const box12Enc = path.join(dir, 'fault_box12_enc.mp4');
  const box12Film = path.join(dir, 'fault_box12.mp4');
  runFfmpeg([
    '-i', loopEnc,
    '-vf', `drawbox=x=100:y=80:w=12:h=12:color=white:t=fill:enable='eq(n,${N - 1})'`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '6', '-pix_fmt', 'yuv420p',
    box12Raw,
  ]);
  await encodeFilm(box12Raw, box12Enc, { preset: 'ultrafast', crf: 6 });
  await muxFilm(box12Enc, cleanWav, box12Film);
  const box12Report = await auditFilm(box12Film, opts);

  // Fault 4h: near-threshold join jump (~1.8x of ordinary step -> kills M4 when joinRatio is doubled 1.1 -> 2.2!)
  const ratioRaw = path.join(dir, 'fault_join_ratio_raw.mp4');
  const ratioEnc = path.join(dir, 'fault_join_ratio_enc.mp4');
  const ratioFilm = path.join(dir, 'fault_join_ratio.mp4');
  // Stays strictly inside [40, 194] (no 235 clamping): ordinary step ~4.1 full-range, join step ~7.5 full-range (~1.8x)
  runFfmpeg([
    '-f', 'lavfi', '-i',
    `color=c=gray:s=${W}x${H}:r=${FPS},geq=lum='if(lt(N,45),40+N*3.5,40+44*3.5-(N-44)*3.28)':cb=128:cr=128`,
    '-frames:v', String(N), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p',
    ratioRaw,
  ]);
  await encodeFilm(ratioRaw, ratioEnc, { preset: 'ultrafast', crf: 3 });
  await muxFilm(ratioEnc, cleanWav, ratioFilm);
  const ratioReport = await auditFilm(ratioFilm, opts);

  // Fault 5a: container says BT.709, ONLY frame0 VUI says iec61966-2-1 -> COLOUR_TAGS (kills M7!)
  const splitColorFilm = path.join(dir, 'fault_color_split.mp4');
  runFfmpeg([
    '-i', cleanFilm,
    '-c', 'copy',
    '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1:video_full_range_flag=0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-map_metadata', '-1', '-fflags', '+bitexact',
    splitColorFilm,
  ]);
  const splitColorReport = await auditFilm(splitColorFilm, opts);

  // Fault 6: extra metadata tag -> NAMES_A_TOOL
  const badTagFilm = path.join(dir, 'fault_tag.mp4');
  runFfmpeg(['-i', cleanFilm, '-c', 'copy', '-fflags', '+bitexact', '-metadata', 'comment=private_tool_build', badTagFilm]);
  const badTagReport = await auditFilm(badTagFilm, opts);

  // Fault 7a: raw libx264 SEI ONLY (clean metadata tags, x264 - core in mdat SEI -> kills M8!)
  const seiOnlyFilm = path.join(dir, 'fault_sei_only.mp4');
  runFfmpeg([
    '-i', loopRaw, '-i', cleanWav,
    '-t', (N / FPS).toFixed(6),
    '-vf', 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', '-flags:a', '+bitexact',
    '-map_metadata', '-1', '-fflags', '+bitexact',
    '-metadata:s:v', 'encoder=', '-metadata:s:a', 'encoder=',
    seiOnlyFilm,
  ]);
  const seiOnlyReport = await auditFilm(seiOnlyFilm, opts);

  // Fault 7b: previously missed raw tool names in MP4 free box -> all caught as NAMES_A_TOOL
  const missedToolReports = [];
  for (const token of ['FFmpeg', 'VideoToolbox', 'x265', 'libx264', 'Chrome', 'Lavc', 'Lavf']) {
    const f = path.join(dir, `fault_tool_${token}.mp4`);
    appendFreeBox(cleanFilm, f, `built with ${token} here`);
    missedToolReports.push({ name: `raw tool name ${token}`, code: 'NAMES_A_TOOL', run: () => auditFilm(f, opts) });
  }
  const resolvedToolFaults = [];
  for (const t of missedToolReports) {
    const r = await t.run();
    resolvedToolFaults.push({ name: t.name, code: t.code, run: () => r });
  }

  // Fault 8: sound 60 ms too long -> SOUND_SHAPE
  const longSndFilm = path.join(dir, 'fault_long_sound.mp4');
  runFfmpeg([
    '-i', loopEnc, '-i', cleanWav,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', '-flags:a', '+bitexact',
    '-t', (N / FPS + 0.06).toFixed(6),
    '-map_metadata', '-1', '-fflags', '+bitexact',
    '-metadata:s:v', 'encoder=', '-metadata:s:a', 'encoder=',
    longSndFilm,
  ]);
  const longSndReport = await auditFilm(longSndFilm, opts);

  // Fault 9a & 9b: missing sound & raw PCM sound -> SOUND_SHAPE
  const noSndReport = await auditFilm(loopEnc, opts);
  const pcmFilm = path.join(dir, 'fault_pcm.mp4');
  runFfmpeg([
    '-i', loopEnc, '-i', cleanWav,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'copy',
    '-t', (N / FPS).toFixed(6),
    '-map_metadata', '-1', '-fflags', '+bitexact',
    '-metadata:s:v', 'encoder=', '-metadata:s:a', 'encoder=',
    pcmFilm,
  ]);
  const pcmReport = await auditFilm(pcmFilm, opts);

  // Fault 10a: loudness & peak out of range -> SOUND_LEVEL
  const loudWav = path.join(dir, 'fault_loud.wav');
  const loudFilm = path.join(dir, 'fault_loud.mp4');
  runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=3.5', '-af', 'volume=17.5dB', '-c:a', 'pcm_s24le', loudWav]);
  await muxFilm(loopEnc, loudWav, loudFilm);
  const loudReport = await auditFilm(loudFilm, opts);

  // Fault 10b: 100% digital silence with peak-only request -> clear text mentioning silence (never "-Infinity exceeds")
  const silentWav = path.join(dir, 'fault_silent.wav');
  const silentFilm = path.join(dir, 'fault_silent.mp4');
  runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '3.5', '-c:a', 'pcm_s24le', silentWav]);
  await muxFilm(loopEnc, silentWav, silentFilm);
  const silentPeakReport = await auditFilm(silentFilm, { fps: FPS, frames: N, width: W, height: H, sound: { peak: -1 } });
  eq(silentPeakReport.ok, false, 'digital silence with peak request reports SOUND_LEVEL');
  const silentViol = silentPeakReport.violations.find((v) => v.code === 'SOUND_LEVEL');
  ok(Boolean(silentViol), 'silence produces SOUND_LEVEL violation');
  ok(/silent|silence/i.test(silentViol.message) && !/exceeds/i.test(silentViol.message), `silence peak message is clear ("${silentViol.message}")`);

  // Fault 11: one frame too few, wrong width, wrong fps -> WRONG_SHAPE
  const shortRaw = path.join(dir, 'fault_short_raw.mp4');
  const shortEnc = path.join(dir, 'fault_short_enc.mp4');
  const shortFilm = path.join(dir, 'fault_short.mp4');
  runFfmpeg(['-i', loopRaw, '-frames:v', String(N - 1), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv420p', shortRaw]);
  await encodeFilm(shortRaw, shortEnc, { preset: 'ultrafast', crf: 10 });
  await muxFilm(shortEnc, cleanWav, shortFilm);
  const shortReport = await auditFilm(shortFilm, opts);
  const wrongDimReport = await auditFilm(cleanFilm, { ...opts, width: W + 16 });
  const wrongFpsReport = await auditFilm(cleanFilm, { ...opts, fps: 60 });

  // Fault 12a: video mdat corruption -> DECODE_ERROR
  const corruptFilm = path.join(dir, 'fault_corrupt.mp4');
  const bytes = Buffer.from(fs.readFileSync(cleanFilm));
  const mdatPos = bytes.indexOf(Buffer.from('mdat'));
  ok(mdatPos > 0, 'located mdat box for corruption test');
  const startCorrupt = mdatPos + Math.floor((bytes.length - mdatPos) * 0.4);
  for (let i = 0; i < 4096 && startCorrupt + i < bytes.length; i++) bytes[startCorrupt + i] ^= 0xff;
  fs.writeFileSync(corruptFilm, bytes);
  const corruptReport = await auditFilm(corruptFilm, opts);

  // Fault 12b: audio-only packet corruption (clean video, broken AAC packet -> kills M9!)
  const pktInfo = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'packet=pos,size', '-of', 'json', cleanFilm],
      { encoding: 'utf8' },
    ),
  );
  const aPkts = pktInfo.packets || [];
  ok(aPkts.length > 20, 'located audio packets for audio-only corruption test');
  const audioCorruptFilm = path.join(dir, 'fault_audio_corrupt.mp4');
  const aBytes = Buffer.from(fs.readFileSync(cleanFilm));
  for (let k = 10; k < 20; k++) {
    const pos = Number(aPkts[k].pos);
    const sz = Number(aPkts[k].size);
    for (let i = 0; i < sz && pos + i < aBytes.length; i++) aBytes[pos + i] ^= 0xff;
  }
  fs.writeFileSync(audioCorruptFilm, aBytes);
  const audioCorruptReport = await auditFilm(audioCorruptFilm, opts);

  // Fault 12c: 0-byte empty file -> returns DECODE_ERROR report instead of raw throw
  const emptyFile = path.join(dir, 'fault_empty.mp4');
  fs.writeFileSync(emptyFile, '');
  const emptyReport = await auditFilm(emptyFile, opts);
  eq(emptyReport.ok, false, '0-byte file fails cleanly');
  ok(emptyReport.violations.some((v) => v.code === 'DECODE_ERROR'), '0-byte file reports DECODE_ERROR');

  const proved = proveAudit(
    () => cleanReport,
    [
      { name: 'one black frame (middle)', code: 'DARK_FRAME', run: () => darkReport },
      { name: 'black frame 0 (kills M10)', code: 'DARK_FRAME', run: () => dark0Report },
      { name: 'black frame N-1 (kills M10)', code: 'DARK_FRAME', run: () => darkLastReport },
      { name: '0.33 s abrupt dark flash', code: 'DARK_FRAME', run: () => dark10Report },
      { name: '0.8 s black stretch', code: 'BLACK', run: () => blackReport },
      { name: '2.5 s frozen stretch', code: 'STANDS_STILL', run: () => freezeReport },
      { name: '2.5 s frozen stretch across loop seam', code: 'STANDS_STILL', run: () => seamFreezeReport },
      { name: 'brighter last frame in loop', code: 'JOIN_JUMPS', run: () => joinReport },
      { name: 'gradual non-looping drift', code: 'JOIN_JUMPS', run: () => driftReport },
      { name: 'snap-back on last frame', code: 'JOIN_JUMPS', run: () => snapReport },
      { name: 'two altered end frames', code: 'JOIN_JUMPS', run: () => twoEndReport },
      { name: 'mid-loop cut plus broken join', code: 'JOIN_JUMPS', run: () => cutJoinReport },
      { name: 'pure chroma glitch on last frame', code: 'JOIN_JUMPS', run: () => chromaJoinReport },
      { name: 'small 12x12 bright box on last frame', code: 'JOIN_JUMPS', run: () => box12Report },
      { name: 'near-threshold 1.6x join jump (kills M4)', code: 'JOIN_JUMPS', run: () => ratioReport },
      { name: 'container-709 / frame0-bad colour tag (kills M7)', code: 'COLOUR_TAGS', run: () => splitColorReport },
      { name: 'extra metadata tag', code: 'NAMES_A_TOOL', run: () => badTagReport },
      { name: 'bitstream-only x264 SEI (kills M8)', code: 'NAMES_A_TOOL', run: () => seiOnlyReport },
      ...resolvedToolFaults,
      { name: 'sound 60 ms too long', code: 'SOUND_SHAPE', run: () => longSndReport },
      { name: 'raw PCM sound (not AAC)', code: 'SOUND_SHAPE', run: () => pcmReport },
      { name: 'sound missing although asked', code: 'SOUND_SHAPE', run: () => noSndReport },
      { name: 'loudness and peak out of range', code: 'SOUND_LEVEL', run: () => loudReport },
      { name: 'one frame too few', code: 'WRONG_SHAPE', run: () => shortReport },
      { name: 'wrong width', code: 'WRONG_SHAPE', run: () => wrongDimReport },
      { name: 'wrong frame rate', code: 'WRONG_SHAPE', run: () => wrongFpsReport },
      { name: 'corrupted video mdat', code: 'DECODE_ERROR', run: () => corruptReport },
      { name: 'corrupted audio-only packets (kills M9)', code: 'DECODE_ERROR', run: () => audioCorruptReport },
    ],
    { name: 'auditFilm' },
  );

  eq(proved.ok, true, `proveAudit passed for all ${proved.planted.length} planted film faults (${JSON.stringify(proved.violations)})`);
  ok(proved.planted.every((p) => p.found), 'every planted film fault found');
  return { cleanChecked: cleanReport.checked, plantedCount: proved.planted.length };
}

// ---------------------------------------------------------------------------
// 4. diffFilms: same, 40x40 box, offset:10, cut to 25 throws, MKV-vs-MP4 without
//    nb_frames throws, 1-px 1-step lossless at scale:1 threshold:0, pure chroma diff
// ---------------------------------------------------------------------------
async function testDiffFilms(dir) {
  const W = 320, H = 240, FPS = 30, N = 30;
  const filmA = await makeCleanFilm(dir, 'diff_a', { width: W, height: H, fps: FPS, frames: N });

  // 4a. Same film against itself
  const sameRes = await diffFilms(filmA, filmA);
  eq(sameRes.same, true, 'same film has same === true');
  eq(sameRes.frames, N, 'same film compares all 30 frames');
  eq(sameRes.checked.frames, N, 'same film checked.frames === 30');
  eq(sameRes.stretches.length, 0, 'same film has 0 stretches');
  eq(sameRes.quiet, 0, 'same film quiet max diff is 0');

  // 4b. Bright 40x40 box at (120, 80) in frames 10..13
  const boxRaw = path.join(dir, 'diff_box_raw.mp4');
  const filmB = path.join(dir, 'diff_box.mp4');
  runFfmpeg([
    '-i', filmA,
    '-vf', "drawbox=x=120:y=80:w=40:h=40:color=white:t=fill:enable='between(n,10,13)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p',
    boxRaw,
  ]);
  await encodeFilm(boxRaw, filmB, { preset: 'ultrafast', crf: 3 });

  const mapPath = path.join(dir, 'diff_map.png');
  const boxRes = await diffFilms(filmA, filmB, { map: mapPath });
  eq(boxRes.same, false, 'planted box detected as different');
  eq(boxRes.frames, N, 'box diff compares all 30 frames');
  eq(boxRes.checked.frames, N, 'box diff checked.frames === 30');
  eq(boxRes.stretches.length, 1, `exactly 1 differing stretch (got ${JSON.stringify(boxRes.stretches)})`);
  const st = boxRes.stretches[0];
  eq(st.from, 10, 'stretch starts at frame 10');
  eq(st.until, 14, 'stretch ends at frame 14');
  ok(st.most > 12, `stretch max diff > threshold (${st.most})`);
  ok(st.pixels > 0, `stretch changed pixels > 0 (${st.pixels})`);
  const [x0, y0, x1, y1] = st.box;
  ok(x0 >= 116 && x0 <= 120, `box x0 within 4 px of 120 (got ${x0})`);
  ok(y0 >= 76 && y0 <= 80, `box y0 within 4 px of 80 (got ${y0})`);
  ok(x1 >= 160 && x1 <= 164, `box x1 within 4 px of 160 (got ${x1})`);
  ok(y1 >= 120 && y1 <= 124, `box y1 within 4 px of 120 (got ${y1})`);
  ok(boxRes.quiet <= 12, `quiet frames stay within threshold (${boxRes.quiet})`);

  ok(fs.existsSync(mapPath), 'diff map PNG written');
  const pngBytes = fs.readFileSync(mapPath);
  ok(pngBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'diff map has valid PNG signature');
  const mapProbe = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', mapPath], { encoding: 'utf8' }),
  );
  eq(mapProbe.streams[0].width, W / 2, 'diff map PNG width is half size');
  eq(mapProbe.streams[0].height, H / 2, 'diff map PNG height is half size');

  // 4c. Clip with offset: 10
  const clipRaw = path.join(dir, 'diff_clip_raw.mp4');
  const clipEnc = path.join(dir, 'diff_clip.mp4');
  runFfmpeg(['-i', filmB, '-vf', 'trim=start_frame=10:end_frame=20,setpts=PTS-STARTPTS', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p', clipRaw]);
  await encodeFilm(clipRaw, clipEnc, { preset: 'ultrafast', crf: 3 });

  const offRes = await diffFilms(filmA, clipEnc, { from: 10, until: 20, offset: 10 });
  eq(offRes.same, false, 'offset clip detects planted box');
  eq(offRes.frames, 10, 'offset clip compared 10 frames');
  eq(offRes.stretches.length, 1, 'offset clip has 1 stretch');
  eq(offRes.stretches[0].from, 10, 'offset stretch reports frame in A coordinates (10)');
  eq(offRes.stretches[0].until, 14, 'offset stretch ends at 14');

  const offSame = await diffFilms(filmB, clipEnc, { from: 10, until: 20, offset: 10 });
  eq(offSame.same, true, 'offset clip matches source filmB');

  // 4d. Film cut to 25 frames throws, AND 30-frame MKV (no nb_frames) vs 29-frame MP4 throws!
  const cutRaw = path.join(dir, 'diff_cut_raw.mp4');
  const cutEnc = path.join(dir, 'diff_cut.mp4');
  runFfmpeg(['-i', filmA, '-frames:v', '25', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p', cutRaw]);
  await encodeFilm(cutRaw, cutEnc, { preset: 'ultrafast', crf: 3 });

  await rejects(() => diffFilms(filmA, cutEnc), /frame/i, '25-frame film vs 30-frame film throws');
  await rejects(() => diffFilms(filmA, cutEnc, { from: 0, until: 30 }), /frame/i, 'explicit 0..30 on 25-frame film throws');

  const mkv30 = path.join(dir, 'diff_30.mkv');
  const mp4_29 = path.join(dir, 'diff_29.mp4');
  runFfmpeg(['-i', filmA, '-c:v', 'copy', mkv30]);
  runFfmpeg(['-i', filmA, '-frames:v', '29', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '3', '-pix_fmt', 'yuv420p', mp4_29]);
  await rejects(() => diffFilms(mkv30, mp4_29), /frame/i, '30-frame MKV (no nb_frames) vs 29-frame MP4 refuses instead of truncating');

  // 4e. 1-pixel by 1-step lossless diff at scale: 1, threshold: 0 -> FOUND!
  const lossA = path.join(dir, 'diff_loss_a.mkv');
  const lossB = path.join(dir, 'diff_loss_b.mkv');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=gray:s=128x128:r=30,geq=lum=120:cb=128:cr=128',
    '-frames:v', '10', '-c:v', 'ffv1', '-pix_fmt', 'yuv420p', lossA,
  ]);
  runFfmpeg([
    '-f', 'lavfi', '-i', "color=c=gray:s=128x128:r=30,geq=lum='if(eq(N,5)*eq(X,64)*eq(Y,50),121,120)':cb=128:cr=128",
    '-frames:v', '10', '-c:v', 'ffv1', '-pix_fmt', 'yuv420p', lossB,
  ]);
  const fullRes = await diffFilms(lossA, lossB, { scale: 1, threshold: 0 });
  eq(fullRes.same, false, '1-pixel 1-step change found at scale:1 threshold:0');
  eq(fullRes.stretches.length, 1, '1-pixel 1-step change has 1 stretch');
  eq(fullRes.stretches[0].from, 5, '1-pixel stretch starts at frame 5');
  eq(fullRes.stretches[0].until, 6, '1-pixel stretch ends at frame 6');
  eq(fullRes.stretches[0].pixels, 1, '1-pixel stretch counts exactly 1 pixel');
  ok(fullRes.stretches[0].most >= 1, `1-pixel stretch max diff >= 1 (got ${fullRes.stretches[0].most})`);
  eq(fullRes.stretches[0].box.join(','), '64,50,65,51', '1-pixel stretch box is exact [64,50,65,51]');

  // 4f. Pure chroma change (identical Y plane, changed U/V) -> FOUND by diffFilms!
  const chromaB = path.join(dir, 'diff_chroma_b.mkv');
  const chromaMap = path.join(dir, 'diff_chroma_map.png');
  runFfmpeg([
    '-f', 'lavfi', '-i',
    "color=c=gray:s=128x128:r=30,geq=lum=120:cb='if(eq(N,4)*between(X,20,39)*between(Y,16,35),210,128)':cr='if(eq(N,4)*between(X,20,39)*between(Y,16,35),210,128)'",
    '-frames:v', '10', '-c:v', 'ffv1', '-pix_fmt', 'yuv420p', chromaB,
  ]);
  const chromaRes = await diffFilms(lossA, chromaB, { map: chromaMap });
  eq(chromaRes.same, false, 'pure chroma box change detected at default scale:0.5 threshold:12');
  eq(chromaRes.stretches.length, 1, 'pure chroma change has 1 stretch');
  eq(chromaRes.stretches[0].from, 4, 'pure chroma stretch starts at frame 4');
  eq(chromaRes.stretches[0].until, 5, 'pure chroma stretch ends at frame 5');
  ok(chromaRes.stretches[0].most > 12, `pure chroma diff > 12 (got ${chromaRes.stretches[0].most})`);
  ok(fs.existsSync(chromaMap), 'pure chroma diff map written');

  // 4g. Different size or fps must throw
  const otherSize = await makeCleanFilm(dir, 'diff_other_size', { width: 240, height: 180, fps: FPS, frames: N });
  await rejects(() => diffFilms(filmA, otherSize), /size|dimension|width|height/i, 'different size throws');

  const otherRate = await makeCleanFilm(dir, 'diff_other_rate', { width: W, height: H, fps: 24, frames: N });
  await rejects(() => diffFilms(filmA, otherRate), /rate|fps/i, 'different rate throws');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
await testWithoutFfmpeg();

if (!hasFfmpegAndLibx264()) {
  console.log('SKIPPED: ffmpeg not found');
  process.exit(process.env.NENGINE_NEEDS_FFMPEG === '1' ? 1 : 0);
}

const tmpDir = makeTempDir('nengine-film-audit-');
let auditStats;
try {
  await testCleanAndHealthyCases(tmpDir);
  auditStats = await testAuditPlantedFaults(tmpDir);
  await testDiffFilms(tmpDir);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(
  `[test_film_audit] PASS (${passed} assertions, 3 sizes/rates, ${auditStats.plantedCount} planted faults proved, checked=${JSON.stringify(auditStats.cleanChecked)})`,
);
console.log(
  '[test_film_audit] Default limits note: diffFilms default (scale=0.5, threshold=12) attenuates 1-px features ~4x (misses single pixels under ~49/255); use { scale: 1, threshold: 0 } for 1-px 1-step lossless sensitivity. auditFilm JOIN_JUMPS local check uses 8x8 blocks in the 720-px picture (misses isolated patches much smaller than 8x8 working pixels).',
);
