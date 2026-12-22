/**
 * NEngine Sound and Speech Generation Client for the ElevenLabs API, With a Hash Cache
 *
 * Endpoints: `/sound-generation`, `/text-to-speech/{voice_id}`, `/text-to-voice/design` and
 * `/text-to-voice`. No dependencies. Node only: the module loads anywhere, but creating a client
 * needs a file system.
 *
 *   offline  default. Reads the cache and throws on a miss, so tests and renders never bill
 *   plan     returns the request and its estimated cost without a network call
 *   live     sends requests that are not in the cache
 *
 * An identical request always maps to the same SHA-256 and is billed once. Every request reserves
 * its estimated cost first, so parallel calls cannot pass `maxCredits` together. Keys are read
 * when a live request needs one and never reach errors, metadata, or logs. Speech needs an
 * explicit language code, because short lines can otherwise come back in another language.
 *
 * Terms at the time of writing (elevenlabs.io/sound-effects-terms, elevenlabs.io/use-policy):
 * commercial use needs a paid plan, generated effects may be used inside productions but not
 * passed on as isolated files or in a sound library, and output may not train AI models.
 */

const IS_NODE = typeof process !== 'undefined' && !!process.versions?.node;
const fs = IS_NODE ? (await import('node:fs')).default : null;
const path = IS_NODE ? (await import('node:path')).default : null;
const crypto = IS_NODE ? (await import('node:crypto')).default : null;

export const AUDIO_API = Object.freeze({
  base: 'https://api.elevenlabs.io/v1',
  speechModel: 'eleven_v4',
  soundModel: 'eleven_text_to_sound_v3',
  designModel: 'eleven_ttv_v4',
  outputFormat: 'mp3_44100_128',
  keyVariable: 'ELEVENLABS_API_KEY',
});

export const AUDIO_CLIENT_MODES = Object.freeze(['offline', 'plan', 'live']);

/** Language codes accepted by the client: ISO 639-1 or 639-3, with an optional region. */
export const LANGUAGE_CODE_RE = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;
const VOICE_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const NAME_RE = /^[A-Za-z0-9_-]+$/;
const MIN_BYTES = 256;

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

/** SHA-256 of a request, independent of field order. */
export function audioCacheKey(kind, descriptor) {
  if (!crypto) throw new Error('audioCacheKey: needs Node.js');
  if (typeof kind !== 'string' || !kind) throw new TypeError('audioCacheKey: kind must be a non-empty string');
  return crypto.createHash('sha256').update(canonical({ kind, ...descriptor }), 'utf8').digest('hex');
}

/**
 * Upper estimate of the credits a request uses. Effects follow the documented 40 credits per
 * second and speech one credit per character; the response header holds the real cost.
 */
export function estimateCredits(kind, { seconds = 30, text = '' } = {}) {
  if (kind === 'sound') return Math.ceil((seconds ?? 30) * 40);
  if (kind === 'speech' || kind === 'design') return text.length;
  throw new RangeError(`estimateCredits: unknown kind "${String(kind)}" (expected sound, speech, design)`);
}

/** Reads one variable from the environment or a dotenv file. Returns null when it is absent. */
export function readKey({ env = IS_NODE ? process.env : {}, envPath = null, name = AUDIO_API.keyVariable } = {}) {
  if (env[name]?.trim()) return env[name].trim();
  if (!envPath || !fs?.existsSync(envPath)) return null;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m && m[1] === name) return m[2].trim().replace(/^(["'])(.*)\1$/, '$2') || null;
  }
  return null;
}

function requireNumber(fn, label, value, lo, hi) {
  if (typeof value !== 'number' || !(value >= lo && value <= hi)) throw new RangeError(`${fn}: ${label} must be within [${lo}, ${hi}] (got ${String(value)})`);
}

/**
 * Creates a client.
 *
 *   mode           'offline' | 'plan' | 'live'
 *   dir            folder for audio and its `.meta.json` files
 *   voices         `{ catalogKey: voiceId }`, supplied by the user
 *   blockedVoices  voice IDs this client must refuse
 *   maxCredits     hard ceiling for this client
 *   envPath, env   where the key is looked up
 *   fetchImpl      replacement for `fetch`, used by tests
 */
export function createAudioClient({
  mode = 'offline', dir = null, voices = {}, blockedVoices = [], maxCredits = Infinity, envPath = null,
  env = IS_NODE ? process.env : {}, base = AUDIO_API.base, outputFormat = AUDIO_API.outputFormat, timeoutMs = 120_000, retries = 3, fetchImpl = null,
} = {}) {
  const fn = 'createAudioClient';
  if (!IS_NODE) throw new Error(`${fn}: needs Node.js`);
  if (!AUDIO_CLIENT_MODES.includes(mode)) throw new RangeError(`${fn}: unknown mode "${String(mode)}" (expected ${AUDIO_CLIENT_MODES.join(', ')})`);
  if (!(maxCredits >= 0)) throw new RangeError(`${fn}: maxCredits must be 0 or more`);
  const blocked = new Set(blockedVoices);
  const ledger = [];
  let spent = 0, reserved = 0, hits = 0, calls = 0;

  const extension = outputFormat.startsWith('mp3') ? '.mp3' : outputFormat.startsWith('wav') ? '.wav' : outputFormat.startsWith('opus') ? '.opus' : '.pcm';

  function files(name, hash, sub) {
    if (!dir) return null;
    if (name !== null && !NAME_RE.test(name)) throw new RangeError(`${fn}: file names may hold letters, digits, "_" and "-" (got "${String(name)}")`);
    if (sub && !sub.split('/').every((s) => NAME_RE.test(s))) throw new RangeError(`${fn}: unsafe folder "${String(sub)}"`);
    const folder = path.join(path.resolve(dir), sub || '');
    const stem = path.join(folder, name ?? hash.slice(0, 24));
    return { folder, audio: `${stem}${extension}`, meta: `${stem}.meta.json` };
  }

  function cached(at, hash) {
    if (!at || !fs.existsSync(at.audio) || !fs.existsSync(at.meta)) return null;
    let meta;
    try { meta = JSON.parse(fs.readFileSync(at.meta, 'utf8')); } catch { return null; }
    if (meta.sha256 !== hash || fs.statSync(at.audio).size < MIN_BYTES) return null;
    hits++;
    return { cached: true, sha256: hash, file: at.audio, credits: 0, meta };
  }

  async function post(url, body) {
    const send = fetchImpl ?? globalThis.fetch;
    const key = readKey({ env, envPath });
    if (!key) throw new Error(`${fn}: no API key found (set ${AUDIO_API.keyVariable} or pass envPath)`);
    for (let attempt = 0; ; attempt++) {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      headers.set('xi-api-key', key);
      const res = await send(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      calls++;
      if (res.ok) return res;
      const text = (await res.text()).replace(/\s+/g, ' ').replaceAll(key, '[key]').slice(0, 280);
      if (attempt >= retries || !(res.status === 429 || res.status >= 500)) throw Object.assign(new Error(`${fn}: HTTP ${res.status}: ${text}`), { status: res.status });
      await new Promise((r) => { setTimeout(r, 1500 * 2 ** attempt); });
    }
  }

  const costOf = (res, estimate) => {
    const raw = res.headers.get('character-cost');
    const n = Number(raw);
    return raw !== null && raw !== '' && Number.isFinite(n) ? { credits: n, source: 'header' } : { credits: estimate, source: 'estimate' };
  };

  async function billed(label, estimate, run) {
    if (spent + reserved + estimate > maxCredits) {
      throw new RangeError(`${fn}: "${label}" would pass the credit ceiling (spent ${spent}, reserved ${reserved}, estimate ${estimate}, ceiling ${maxCredits})`);
    }
    reserved += estimate;
    try {
      const out = await run();
      spent += out.credits;
      ledger.push(Object.freeze({ label, credits: out.credits, source: out.source }));
      return out;
    } finally {
      reserved -= estimate;
    }
  }

  function save(at, buffer, meta) {
    if (!at) return;
    fs.mkdirSync(at.folder, { recursive: true });
    fs.writeFileSync(`${at.audio}.part`, buffer);
    fs.renameSync(`${at.audio}.part`, at.audio);
    fs.writeFileSync(at.meta, `${JSON.stringify(meta, null, 2)}\n`);
  }

  async function request({ kind, label, url, body, descriptor, details, estimate, name, sub }) {
    const sha256 = audioCacheKey(kind, { outputFormat, ...descriptor });
    const at = files(name, sha256, sub);
    const hit = cached(at, sha256);
    if (hit) return hit;
    if (mode === 'plan') return { cached: false, planned: true, sha256, file: at?.audio ?? null, url, body, estimate, credits: 0 };
    if (mode === 'offline') throw new Error(`${fn}: "${label}" is not in the cache and the client is offline`);
    const { buffer, credits, source } = await billed(label, estimate, async () => {
      const res = await post(url, body);
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length < MIN_BYTES) throw new Error(`${fn}: "${label}" came back empty (${data.length} bytes)`);
      return { buffer: data, ...costOf(res, estimate) };
    });
    const meta = { kind, sha256, ...details, outputFormat, characterCost: credits, costSource: source, bytes: buffer.length };
    save(at, buffer, meta);
    return { cached: false, sha256, file: at?.audio ?? null, credits, meta, ...(at ? {} : { buffer }) };
  }

  /**
   * Generates or loads a sound effect from a catalog member or `{ prompt, seconds, loop }`. The
   * service takes no seed for effects, so `take` numbers further recordings of the same request.
   */
  async function sound({ prompt, seconds = null, loop = false }, { take = 1, influence = 0.4, model = AUDIO_API.soundModel, name = null, sub = '' } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('sound: prompt must be a non-empty string');
    if (seconds !== null) requireNumber('sound', 'seconds', seconds, 0.5, 30);
    requireNumber('sound', 'influence', influence, 0, 1);
    if (!Number.isInteger(take) || take < 1) throw new RangeError(`sound: take must be a whole number, 1 or more (got ${String(take)})`);
    const body = { text: prompt.trim(), model_id: model, prompt_influence: influence, ...(seconds === null ? {} : { duration_seconds: seconds }), ...(loop ? { loop: true } : {}) };
    return request({
      kind: 'sound', label: name ?? prompt.slice(0, 40), url: `${base}/sound-generation?output_format=${outputFormat}`, body, descriptor: { body, ...(take > 1 ? { take } : {}) },
      details: { model, prompt: body.text, seconds, loop, influence, take }, estimate: estimateCredits('sound', { seconds }), name, sub,
    });
  }

  function resolveVoice(voice) {
    const id = Object.hasOwn(voices, voice) ? voices[voice] : voice;
    if (typeof id !== 'string' || !VOICE_ID_RE.test(id)) throw new RangeError(`speech: no voice ID for "${String(voice)}"; pass it in the client's \`voices\``);
    if (blocked.has(id)) throw new RangeError('speech: this voice is blocked by the client configuration');
    return id;
  }

  /** Generates or loads speech. `voice` is a key of the client's `voices` or a voice ID. */
  async function speech({ voice, text, languageCode }, { model = AUDIO_API.speechModel, settings = undefined, seed = undefined, name = null, sub = '' } = {}) {
    const id = resolveVoice(voice);
    if (typeof text !== 'string' || !text.trim()) throw new TypeError('speech: text must be a non-empty string');
    if (!LANGUAGE_CODE_RE.test(languageCode ?? '')) throw new RangeError(`speech: an explicit languageCode such as "tr" is required (got ${String(languageCode)})`);
    const body = { text: text.trim(), model_id: model, language_code: languageCode, ...(settings ? { voice_settings: settings } : {}), ...(seed === undefined ? {} : { seed }) };
    return request({
      kind: 'speech', label: name ?? text.slice(0, 40), url: `${base}/text-to-speech/${id}?output_format=${outputFormat}`, body, descriptor: { voiceId: id, body },
      details: { model, voiceId: id, languageCode, text: body.text }, estimate: estimateCredits('speech', { text: body.text }), name, sub,
    });
  }

  /** Designs a voice from a description. Returns previews with audio buffers; saves nothing. */
  async function designVoice({ description, text }, { model = AUDIO_API.designModel, guidance = 4, seed = undefined } = {}) {
    if (typeof description !== 'string' || !description.trim()) throw new TypeError('designVoice: description must be a non-empty string');
    if (typeof text !== 'string' || text.length < 100 || text.length > 1000) throw new RangeError('designVoice: text must hold 100 to 1000 characters');
    const body = { voice_description: description, text, model_id: model, guidance_scale: guidance, ...(seed === undefined ? {} : { seed }) };
    const estimate = estimateCredits('design', { text });
    if (mode !== 'live') return { planned: true, body, estimate, previews: [] };
    const out = await billed('voice design', estimate, async () => {
      const res = await post(`${base}/text-to-voice/design?output_format=${outputFormat}`, body);
      return { json: await res.json(), ...costOf(res, estimate) };
    });
    return { credits: out.credits, source: out.source, previews: out.json.previews.map((p) => ({ id: p.generated_voice_id, seconds: p.duration_secs, language: p.language, buffer: Buffer.from(p.audio_base_64, 'base64') })) };
  }

  /** Stores a designed preview as a voice in the account and returns its voice ID. Uses one slot. */
  async function keepVoice({ previewId, name, description }) {
    if (mode !== 'live') throw new Error('keepVoice: only a live client can store a voice');
    const res = await post(`${base}/text-to-voice`, { voice_name: name, voice_description: description, generated_voice_id: previewId });
    return (await res.json()).voice_id;
  }

  return Object.freeze({
    mode, sound, speech, designVoice, keepVoice,
    stats: () => Object.freeze({ spent, reserved, maxCredits, cacheHits: hits, networkCalls: calls, ledger: Object.freeze([...ledger]) }),
  });
}
