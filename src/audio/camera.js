/** Offline listener for animated Three.js cameras, mono sources and explicit mesh blockers. */
import { THREE } from '../core/three.js';
import { equalPowerPan } from './placement.js';
import { filterSamples, lowpass, SOUNDTRACK_LIMITS, STEP_BACK, stepBackDb, voicesOverStreet } from './mix.js';

function blocked(eye, target, walls, ray) {
  const beam = target.clone().sub(eye);
  ray.far = beam.length();
  if (!ray.far) return false;
  ray.set(eye, beam.normalize());
  if (ray.intersectObjects(walls, false).length) return true;
  // A single-sided wall can face away from the lens.
  ray.set(target, beam.negate());
  return ray.intersectObjects(walls, false).length > 0;
}

/**
 * Return a Map keyed by source Object3D, with one sample per frame. update(frame, seconds)
 * sets the pose before sampling, starting at frame zero. The last pose stays in the scene.
 * Distances are metres and smoothing is the occlusion time constant in seconds.
 */
export function sampleCameraAudio(sources, {
  camera, frames, fps = 60, update, blockers = [], radius = .18, smoothing = .1, referenceDistance = 1,
} = {}) {
  if (!Number.isSafeInteger(frames) || frames < 1 || ![fps, radius, smoothing, referenceDistance].every(Number.isFinite)
    || fps <= 0 || radius < 0 || smoothing < 0 || referenceDistance <= 0) throw new RangeError('Invalid camera audio timing or distance');
  const tracks = new Map();
  for (const source of new Set(sources)) {
    if (!source?.isObject3D) throw new TypeError('Expected a source Object3D');
    tracks.set(source, { distance: new Float64Array(frames), pan: new Float64Array(frames),
      gain: new Float64Array(frames), occlusion: new Float64Array(frames) });
  }
  if (!tracks.size) return tracks;
  if (!(camera?.isPerspectiveCamera || camera?.isOrthographicCamera) || blockers.some(x => !x?.isMesh))
    throw new TypeError('Expected a perspective or orthographic camera and mesh blockers');
  const alpha = smoothing ? -Math.expm1(-1 / (fps * smoothing)) : 1;
  const ray = new THREE.Raycaster();
  for (let i = 0; i < frames; i++) {
    update?.(i, i / fps);
    camera.updateProjectionMatrix();
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const offsets = [new THREE.Vector3()];
    for (const mesh of blockers) mesh.updateWorldMatrix(true, false);
    if (radius && blockers.length) for (const axis of [0, 1]) {
      const delta = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, axis).setLength(radius);
      offsets.push(delta, delta.clone().negate());
    }
    for (const [source, track] of tracks) {
      const pos = source.getWorldPosition(new THREE.Vector3());
      const distance = pos.distanceTo(eye);
      const local = pos.clone().applyMatrix4(camera.matrixWorldInverse);
      track.distance[i] = distance;
      track.gain[i] = referenceDistance / Math.max(.3, distance);
      track.pan[i] = local.z < 0 ? Math.max(-.94, Math.min(.94, local.applyMatrix4(camera.projectionMatrix).x)) : 0;
      const shade = blockers.length ? offsets.filter(d => blocked(eye, pos.clone().add(d), blockers, ray)).length / offsets.length : 0;
      const prev = i ? track.occlusion[i - 1] : shade;
      track.occlusion[i] = prev + alpha * (shade - prev);
    }
  }
  return tracks;
}

function validatePCM(pcm) {
  if (!(Array.isArray(pcm) || ArrayBuffer.isView(pcm)) || !pcm.length)
    throw new TypeError('Expected nonempty finite mono PCM');
  for (let i = 0; i < pcm.length; i++) if (!Number.isFinite(pcm[i])) throw new TypeError('Expected finite PCM samples');
}

/**
 * Mix { source, pcm, start (seconds), kind ('dialogue', 'chatter' or 'foley'), gain (linear), id }
 * cues at one sample rate. Options extend sampleCameraAudio. The ambience bed loops.
 * PCM, voices and rest are unclipped [left, right] arrays. Audit each line against all
 * other simultaneous voices, foley and ambience. Use chatter for background
 * voices that should recede with the street and never trigger ducking.
 */
export function mixCameraAudio(cues, options = {}) {
  const { frames, fps = 60, sampleRate = 48000, ambience = null, duckDb = STEP_BACK.db } = options;
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000 || !Number.isFinite(duckDb) || duckDb < 0)
    throw new RangeError('Expected integer sample rate >= 8000 and nonnegative duckDb');
  const tracks = sampleCameraAudio(cues.map(c => c.source), options);
  const count = Math.round(frames * sampleRate / fps);
  const stereo = n => [new Float64Array(n), new Float64Array(n)];
  const voices = stereo(count), rest = stereo(count), lines = [];
  if (ambience !== null) {
    const bed = Array.isArray(ambience) && typeof ambience[0] !== 'number' ? ambience : [ambience];
    if (!bed.length || bed.length > 2) throw new TypeError('Expected mono or stereo ambience');
    bed.forEach(validatePCM);
    if (bed[0].length !== bed.at(-1).length) throw new RangeError('Ambience channels differ in length');
    rest.forEach((ch, k) => {
      const data = bed[k % bed.length];
      for (let i = 0; i < count; i++) ch[i] = data[i % data.length];
    });
  }
  for (const [index, { source, pcm, start = 0, kind = 'foley', gain = 1, id = index }] of cues.entries()) {
    validatePCM(pcm);
    if (!['foley', 'dialogue', 'chatter'].includes(kind) || !Number.isFinite(start) || !Number.isFinite(gain) || gain < 0)
      throw new RangeError('Check cue kind, start and gain');
    const offset = Math.round(start * sampleRate);
    const a = Math.max(0, offset), b = Math.min(count, offset + pcm.length);
    if (b <= a) continue;
    const track = tracks.get(source);
    const filtered = track.occlusion.some(x => x > 0) ? filterSamples(pcm, [lowpass(2080, sampleRate)]) : null;
    const line = kind === 'dialogue' ? stereo(b - a) : null;
    const bus = line ? voices : rest;
    for (let i = a; i < b; i++) {
      const frame = Math.min(frames - 1, i * fps / sampleRate);
      const j = Math.floor(frame), next = Math.min(frames - 1, j + 1);
      const at = x => x[j] + (x[next] - x[j]) * (frame - j);
      const shade = at(track.occlusion), dry = pcm[i - offset];
      const x = (filtered ? dry * (1 - .94 * shade) + .67 * filtered[i - offset] * shade : dry) * gain * at(track.gain);
      const pan = equalPowerPan(at(track.pan));
      bus[0][i] += x * pan.left;
      bus[1][i] += x * pan.right;
      if (line) {
        line[0][i - a] = x * pan.left;
        line[1][i - a] = x * pan.right;
      }
    }
    if (line) lines.push({ id, a, b, start: a / sampleRate, end: b / sampleRate, line });
  }
  if (duckDb && lines.length) {
    const focus = new Float32Array(count);
    for (const l of lines) {
      const lo = Math.max(0, Math.floor((l.start - STEP_BACK.before) * sampleRate));
      const hi = Math.min(count, Math.ceil((l.end + STEP_BACK.after) * sampleRate));
      const single = [l];
      for (let i = lo; i < hi; i++) focus[i] = Math.min(focus[i], stepBackDb(i / sampleRate, single, { db: duckDb }));
    }
    for (let i = 0; i < count; i++) {
      const gain = 10 ** (focus[i] / 20);
      rest[0][i] *= gain;
      rest[1][i] *= gain;
    }
  }
  const pcm = voices.map((ch, k) => ch.map((x, i) => x + rest[k][i]));
  const report = lines.map(({ id, a, b, start, end, line }) => {
    const others = line.map((ch, k) => ch.map((x, i) => voices[k][a + i] - x + rest[k][a + i]));
    const { mean: over } = voicesOverStreet(line, others, [{ start: 0, end: (b - a) / sampleRate }], { sampleRate });
    return { id, start, end, over };
  });
  const violations = report.filter(l => l.over < SOUNDTRACK_LIMITS.lineOver).map(l => ({ code: 'LINE_BURIED', ...l }));
  return { pcm, voices, rest, sampleRate, tracks, audit: { ok: !violations.length, lines: report, violations } };
}
