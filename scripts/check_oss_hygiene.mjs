#!/usr/bin/env node
/**
 * NEngine Open-Source Hygiene Gate
 *
 * Scans tracked and non-ignored source files inside the NEngine package root
 * using universal open-source hygiene checks:
 *   - hardcoded local user, volume, and temporary directory paths
 *   - parent-repository relative escapes (imports, import.meta.url URLs, __dirname joins)
 *   - generic API secret and private-key patterns
 *   - media & raster binaries (.mp4, .wav, .m4a, .png, etc.) inside the source tree
 *   - forbidden local/secret files and build directories
 *
 * Downstream organizations can supply additional custom checks via:
 *   - CLI:  node scripts/check_oss_hygiene.mjs --denylist <path>
 *   - Env:  NENGINE_HYGIENE_DENYLIST=<path> (or comma-separated terms)
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// Assemble generic path/key pattern fragments so this scanner does not self-trigger.
const joinParts = (parts) => parts.join('');

const FORBIDDEN_MEDIA_EXTS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.wav',
  '.m4a',
  '.mp3',
  '.flac',
  '.ogg',
  '.aac',
  '.pyc',
  '.pyo',
]);

const FORBIDDEN_SOURCE_IMAGE_EXTS = new Set([
  '.png',
]);

// The Add menu needs its 160 px previews even on a fresh offline installation.
const PREVIEW = /^blender\/nengine\/library\/pictures\/(?:[a-z0-9_]+|(?:light|material) [A-Za-z0-9_ ]+)\.png$/;
const PNG_COLOUR_AND_SIZE = new Set(['cICP', 'iCCP', 'sRGB', 'gAMA', 'cHRM', 'oFFs', 'pHYs']);

function isBlenderPreview(file, rel, stat) {
  if (!PREVIEW.test(rel) || !stat.isFile() || stat.size < 57 || stat.size > 128 * 1024) return false;
  const png = fs.readFileSync(file);
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      png.readUInt32BE(8) !== 13 || png.toString('latin1', 12, 16) !== 'IHDR' ||
      png.readUInt32BE(16) !== 160 || png.readUInt32BE(20) !== 160 ||
      !png.subarray(24, 29).equals(Buffer.from([8, 6, 0, 0, 0]))) return false;
  const pixels = [];
  for (let pos = 33; pos + 12 <= png.length;) {
    const size = png.readUInt32BE(pos);
    const end = pos + 12 + size;
    if (end > png.length) return false;
    const tag = png.toString('latin1', pos + 4, pos + 8);
    if (tag === 'IDAT') {
      pixels.push(png.subarray(pos + 8, end - 4));
    } else if (tag === 'IEND') {
      if (size || end !== png.length || !pixels.length) return false;
      const bytes = 160 * (1 + 160 * 4); // Filter byte plus RGBA for each row.
      try {
        return inflateSync(Buffer.concat(pixels), { maxOutputLength: bytes }).length === bytes;
      } catch {
        return false;
      }
    } else if (pixels.length || !PNG_COLOUR_AND_SIZE.has(tag)) {
      return false;
    }
    pos = end;
  }
  return false;
}

const FORBIDDEN_FILENAMES = new Set([
  '.DS_Store',
  '.env',
]);

const FORBIDDEN_DIR_SEGMENTS = new Set([
  'renders',
  'cache',
  'outdated',
  'secrets',
  '__pycache__',
  'coverage',
]);

const SKIP_WALK_DIRS = new Set([
  '.git',
  'node_modules',
]);

const BINARY_SAMPLE_BYTES = 4096;
const MAX_NON_TEXT_FILE_BYTES = 2 * 1024 * 1024;

const BASE_TEXT_RULES = Object.freeze([
  {
    id: 'local-macos-home-path',
    regex: new RegExp(joinParts(['/', 'Us', 'ers', '/']), 'g'),
    message: 'Hardcoded macOS local user path detected',
  },
  {
    id: 'local-linux-home-path',
    regex: new RegExp(joinParts(['/', 'ho', 'me', '/[A-Za-z0-9._-]+/']), 'g'),
    message: 'Hardcoded Linux local user path detected',
  },
  {
    id: 'local-windows-home-path',
    regex: new RegExp(joinParts(['[A-Za-z]:\\\\', 'Us', 'ers', '\\\\']), 'gi'),
    message: 'Hardcoded Windows local user path detected',
  },
  {
    id: 'local-volume-path',
    regex: new RegExp(joinParts(['/', 'Vol', 'umes', '/']), 'g'),
    message: 'Hardcoded local volume path detected',
  },
  {
    id: 'hardcoded-tmp-path',
    regex: new RegExp(joinParts(['["\'`]/', 'tm', 'p/']), 'g'),
    message: 'Hardcoded temporary directory literal detected (use os.tmpdir() instead)',
    onlyUnder: ['src/', 'tests/', 'examples/', 'scripts/', 'showcase/'],
  },
  {
    id: 'secret-google-api-key',
    regex: new RegExp(joinParts(['AI', 'za[0-9A-Za-z_-]{35}']), 'g'),
    message: 'Possible Google API key detected',
  },
  {
    id: 'secret-provider-key',
    regex: new RegExp(
      joinParts([
        '\\b(?:s', 'k-[A-Za-z0-9_-]{20,}|',
        's', 'k_(?:live|test)_[A-Za-z0-9]{16,}|',
        'gh', 'p_[A-Za-z0-9]{36}|',
        'github_', 'pat_[A-Za-z0-9_]{20,}|',
        'gh', 'o_[A-Za-z0-9]{36}|',
        'AK', 'IA[0-9A-Z]{16})\\b',
      ]),
      'g',
    ),
    message: 'Possible API token or secret key detected',
  },
  {
    id: 'secret-pem-private-key',
    regex: new RegExp(joinParts(['-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRI', 'VATE KEY-----']), 'g'),
    message: 'PEM private key block detected',
  },
  {
    id: 'secret-bot-token',
    regex: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
    message: 'Possible bot credential token detected',
  },
  {
    id: 'secret-api-header-key',
    regex: new RegExp(joinParts(['\\bxi-api-k', 'ey\\b\\s*[:=]']), 'gi'),
    message: 'Possible API key credential assignment detected',
  },
]);

const IMPORT_SPECIFIER_RE =
  /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const RELATIVE_URL_RE =
  /new\s+URL\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
const DIRNAME_PATH_RE =
  /path\.(?:resolve|join)\s*\(\s*__dirname\s*,\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;

function escapeRegexLiteral(term) {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRuleEntry(entry, idx) {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
    const regexMatch = trimmed.match(/^\/(.+)\/([dgimsuvy]*)$/);
    if (regexMatch) {
      const flags = regexMatch[2].includes('g') ? regexMatch[2] : `${regexMatch[2]}g`;
      return {
        id: `denylist-pattern-${idx}`,
        regex: new RegExp(regexMatch[1], flags),
        message: `Blocked denylist pattern matched (#${idx})`,
      };
    }
    return {
      id: `denylist-term-${idx}`,
      regex: new RegExp(escapeRegexLiteral(trimmed), 'gi'),
      message: `Blocked denylist term matched (${trimmed.length} chars)`,
    };
  }
  if (entry && typeof entry === 'object' && typeof entry.pattern === 'string') {
    const rawFlags = typeof entry.flags === 'string' ? entry.flags : 'gi';
    const flags = rawFlags.includes('g') ? rawFlags : `${rawFlags}g`;
    return {
      id: entry.id || `denylist-rule-${idx}`,
      regex: new RegExp(entry.pattern, flags),
      message: entry.message || `Blocked denylist rule "${entry.id || idx}" matched`,
      onlyUnder: Array.isArray(entry.onlyUnder) ? entry.onlyUnder : undefined,
    };
  }
  return null;
}

/**
 * Loads optional custom denylist rules from a `.json` or newline-delimited `.txt` file.
 */
export function loadDenylistFile(filePath) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Denylist file not found: ${absPath}`);
  }
  const raw = fs.readFileSync(absPath, 'utf8');
  const rules = [];
  if (path.extname(absPath).toLowerCase() === '.json') {
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed)
      ? parsed
      : [
          ...(Array.isArray(parsed?.terms) ? parsed.terms : []),
          ...(Array.isArray(parsed?.patterns) ? parsed.patterns : []),
          ...(Array.isArray(parsed?.rules) ? parsed.rules : []),
        ];
    entries.forEach((entry, i) => {
      const rule = parseRuleEntry(entry, i + 1);
      if (rule) rules.push(rule);
    });
  } else {
    raw.split(/\r?\n/).forEach((line, i) => {
      const rule = parseRuleEntry(line, i + 1);
      if (rule) rules.push(rule);
    });
  }
  return { absPath, rules };
}

function buildExtraRules({ denylistPath = null, extraTerms = null } = {}) {
  const rules = [];
  const skipFiles = new Set();

  const resolvedDenylist = denylistPath || process.env.NENGINE_HYGIENE_DENYLIST || '';
  if (resolvedDenylist) {
    const candidate = path.resolve(resolvedDenylist);
    if (denylistPath || (fs.existsSync(candidate) && fs.statSync(candidate).isFile())) {
      const loaded = loadDenylistFile(resolvedDenylist);
      rules.push(...loaded.rules);
      skipFiles.add(loaded.absPath);
    } else {
      // Allow comma-separated inline terms in NENGINE_HYGIENE_DENYLIST when not a file path.
      resolvedDenylist
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((term, i) => {
          const rule = parseRuleEntry(term, i + 1);
          if (rule) rules.push(rule);
        });
    }
  }

  const inlineExtras = [];
  if (Array.isArray(extraTerms)) inlineExtras.push(...extraTerms);
  if (process.env.NENGINE_HYGIENE_EXTRA_BLOCKLIST) {
    inlineExtras.push(
      ...process.env.NENGINE_HYGIENE_EXTRA_BLOCKLIST.split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  inlineExtras.forEach((term, i) => {
    const rule = parseRuleEntry(term, rules.length + i + 1);
    if (rule) rules.push(rule);
  });

  return { rules, skipFiles };
}

function normalizePosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function listFilesViaGit(rootDir) {
  try {
    const trackedRaw = execFileSync(
      'git',
      ['ls-files', '-z'],
      { cwd: rootDir, encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const untrackedRaw = execFileSync(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z'],
      { cwd: rootDir, encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const tracked = trackedRaw.toString('utf8').split('\0').filter(Boolean);
    const untracked = untrackedRaw.toString('utf8').split('\0').filter(Boolean);
    const combined = new Set([...tracked, ...untracked]);
    return {
      mode: 'git',
      tracked: new Set(tracked.map(normalizePosix)),
      files: Array.from(combined).map(normalizePosix).sort(),
    };
  } catch {
    return null;
  }
}

function listFilesViaWalk(rootDir) {
  const files = [];
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_WALK_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        files.push(normalizePosix(path.relative(rootDir, fullPath)));
      }
    }
  }
  walk(rootDir);
  return { mode: 'walk', tracked: new Set(), files: files.sort() };
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, BINARY_SAMPLE_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function checkRelativePathEscapes(rootDir, relPosix, text, findings) {
  const ext = path.extname(relPosix).toLowerCase();
  if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs' && ext !== '.ts') return;
  const fileDir = path.dirname(path.join(rootDir, relPosix));

  const inspectPattern = (re, ruleId, label) => {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      const spec = match[1] || match[2];
      if (!spec || (!spec.startsWith('./') && !spec.startsWith('../'))) continue;
      const resolved = path.resolve(fileDir, spec);
      const relToRoot = path.relative(rootDir, resolved);
      if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
        findings.push({
          file: relPosix,
          line: lineNumberAt(text, match.index),
          rule: ruleId,
          message: `${label} "${spec}" escapes the package root`,
        });
      }
    }
  };

  inspectPattern(IMPORT_SPECIFIER_RE, 'parent-repo-import-escape', 'Relative import');
  inspectPattern(RELATIVE_URL_RE, 'parent-repo-path-escape', 'Relative URL');
  inspectPattern(DIRNAME_PATH_RE, 'parent-repo-path-escape', 'Relative path');
}

export function runHygieneCheck(
  rootDir = REPO_ROOT,
  { denylistPath = null, extraTerms = null } = {},
) {
  const resolvedRoot = path.resolve(rootDir);
  const { rules: extraRules, skipFiles } = buildExtraRules({ denylistPath, extraTerms });
  const textRules = [...BASE_TEXT_RULES, ...extraRules];
  const discovery = listFilesViaGit(resolvedRoot) ?? listFilesViaWalk(resolvedRoot);
  const findings = [];
  let scannedFiles = 0;

  for (const relPosix of discovery.files) {
    const absPath = path.join(resolvedRoot, relPosix);
    if (skipFiles.has(absPath)) continue;
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.lstatSync(absPath);
    if (stat.isDirectory()) continue;

    scannedFiles++;
    const baseName = path.basename(relPosix);
    const ext = path.extname(relPosix).toLowerCase();
    const segments = relPosix.split('/');

    // 1. Forbidden directories and filenames
    for (const seg of segments.slice(0, -1)) {
      if (FORBIDDEN_DIR_SEGMENTS.has(seg) || seg.startsWith('chrome-')) {
        findings.push({
          file: relPosix,
          line: 0,
          rule: 'forbidden-directory',
          message: `Forbidden build/media/secret directory segment "${seg}/"`,
        });
      }
    }

    if (
      FORBIDDEN_FILENAMES.has(baseName) ||
      (baseName.startsWith('.env.') && baseName !== '.env.example')
    ) {
      findings.push({
        file: relPosix,
        line: 0,
        rule: 'forbidden-filename',
        message: `Forbidden local/secret file "${baseName}"`,
      });
    }

    if (
      FORBIDDEN_MEDIA_EXTS.has(ext) ||
      (FORBIDDEN_SOURCE_IMAGE_EXTS.has(ext) && !relPosix.startsWith('docs/') &&
       !isBlenderPreview(absPath, relPosix, stat))
    ) {
      findings.push({
        file: relPosix,
        line: 0,
        rule: 'forbidden-media-binary',
        message: `Forbidden media or image binary extension "${ext}" inside source tree`,
      });
      continue;
    }

    // 2. Symlink escape check
    if (stat.isSymbolicLink()) {
      const target = fs.realpathSync(absPath);
      const relTarget = path.relative(resolvedRoot, target);
      if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
        findings.push({
          file: relPosix,
          line: 0,
          rule: 'symlink-escape',
          message: 'Symbolic link resolves outside package root',
        });
      }
      continue;
    }

    // 3. Content inspection
    const buf = fs.readFileSync(absPath);
    if (isBinaryBuffer(buf)) {
      if (buf.length > MAX_NON_TEXT_FILE_BYTES) {
        findings.push({
          file: relPosix,
          line: 0,
          rule: 'oversized-binary',
          message: `Oversized binary file (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`,
        });
      }
      continue;
    }

    const text = buf.toString('utf8');

    for (const rule of textRules) {
      if (rule.onlyUnder && !rule.onlyUnder.some((prefix) => relPosix.startsWith(prefix))) {
        continue;
      }
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(text)) !== null) {
        findings.push({
          file: relPosix,
          line: lineNumberAt(text, match.index),
          rule: rule.id,
          message: rule.message,
        });
        if (match.index === rule.regex.lastIndex) rule.regex.lastIndex++;
      }
    }

    checkRelativePathEscapes(resolvedRoot, relPosix, text, findings);
  }

  return {
    rootDir: resolvedRoot,
    mode: discovery.mode,
    scannedFiles,
    denylistRules: extraRules.length,
    findings,
    ok: findings.length === 0,
  };
}

function isSameEntryFile(a, b, platform = process.platform) {
  if (!a || !b) return false;
  const res = platform === 'win32' ? path.win32.resolve : path.resolve;
  const norm = (p) => {
    let out;
    if (platform === process.platform) {
      try {
        out = fs.realpathSync(res(p));
      } catch {
        out = res(p);
      }
    } else {
      out = res(p);
    }
    return platform === 'win32' ? out.toLowerCase() : out;
  };
  return norm(a) === norm(b);
}

const isMain = Boolean(process.argv[1]) && isSameEntryFile(process.argv[1], __filename);

if (isMain) {
  try {
    const { values } = parseArgs({
      options: {
        denylist: { type: 'string' },
        root: { type: 'string' },
      },
    });
    const result = runHygieneCheck(values.root ? path.resolve(values.root) : REPO_ROOT, {
      denylistPath: values.denylist || null,
    });
    if (result.ok) {
      const extra = result.denylistRules > 0 ? `, ${result.denylistRules} denylist rule(s)` : '';
      console.log(
        `[nengine:hygiene] PASS (${result.scannedFiles} files scanned via ${result.mode}${extra}, 0 findings)`,
      );
      process.exit(0);
    } else {
      console.error(
        `[nengine:hygiene] FAIL (${result.findings.length} findings across ${result.scannedFiles} files):`,
      );
      for (const f of result.findings) {
        const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
        console.error(`  - [${f.rule}] ${loc}: ${f.message}`);
      }
      process.exit(1);
    }
  } catch (err) {
    console.error(`[nengine:hygiene] ERROR: ${err?.message || err}`);
    process.exit(2);
  }
}
