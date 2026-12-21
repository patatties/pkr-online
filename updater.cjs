// PKR — self-updater core (pure Node CJS; no electron imports so `node --test` covers it).
//
// Flow (AGENTS.md §6):
//   feed (GitHub releases/latest) -> semver decision -> download PKR.exe + checksums.txt
//   into <STATE_DIR>/cache/updates/<version>/ -> verify SHA-256 (+ optional asset digest)
//   -> install: rename running exe -> .old, copy verified exe -> .new, rename .new -> exe
//   -> caller relaunches the new exe with the original user args + --updated=<version>.
// If the exe folder is read-only the verified exe stays in the cache and is launched from there.
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_FEED_URL = 'https://api.github.com/repos/patatties/pkr-online/releases/latest';
const EXE_ASSET = 'PKR.exe';
const CHECKSUMS_ASSET = 'checksums.txt';
const USER_AGENT = 'PKR-updater';
const API_TIMEOUT_MS = 3000;
const API_MAX_BYTES = 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120000;
const MAX_REDIRECTS = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── semver ───────────────────────────────────────────────────────────────────
/** Parse 'v1.2.3', '1.2.3-beta.1', '1.2.3+build' → {major,minor,patch,pre[],build} | null. */
function parseSemver(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/^[vV]/, '');
  if (!s) return null;
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(s);
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : [];
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre,
    build: m[5] || null,
    version: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${pre.length ? '-' + pre.join('.') : ''}`,
  };
}

function compareParsed(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  const ap = a.pre || [];
  const bp = b.pre || [];
  if (!ap.length && !bp.length) return 0;
  if (!ap.length) return 1;   // 1.2.0 > 1.2.0-rc.1
  if (!bp.length) return -1;
  const n = Math.max(ap.length, bp.length);
  for (let i = 0; i < n; i++) {
    if (i >= ap.length) return -1;
    if (i >= bp.length) return 1;
    const x = ap[i];
    const y = bp[i];
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1; // numeric identifiers sort before alphanumeric
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** Compare two semver strings (or parsed objects) → -1 | 0 | 1, or null when either is malformed. */
function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a;
  const pb = typeof b === 'string' ? parseSemver(b) : b;
  if (!pa || !pb) return null;
  return compareParsed(pa, pb);
}

/** True only when candidate is strictly newer than current; malformed input → false. */
function isNewerVersion(current, candidate) {
  const c = compareSemver(current, candidate);
  return c === -1;
}

// ── checksums ────────────────────────────────────────────────────────────────
/** Parse `<sha256>  <name>` / `<sha256> *<name>` lines → { exactName: lowercaseSha }. */
function parseChecksums(text) {
  const out = Object.create(null);
  if (typeof text !== 'string') return out;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (!m) continue;
    out[m[2]] = m[1].toLowerCase();
  }
  return out;
}

/** Case-insensitive lookup of a file name in a parsed checksums map; returns lowercase sha or null. */
function lookupChecksum(checksums, name) {
  if (!checksums || typeof checksums !== 'object' || !name) return null;
  const want = String(name).toLowerCase();
  for (const k of Object.keys(checksums)) {
    if (k.toLowerCase() === want) {
      const v = String(checksums[k] || '').trim().toLowerCase();
      return /^[0-9a-f]{64}$/.test(v) ? v : null;
    }
  }
  return null;
}

function normalizeSha256(s) {
  if (typeof s !== 'string') return null;
  const t = s.trim().replace(/^sha256:/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(t) ? t : null;
}

/**
 * Verify a downloaded file against checksums.txt (required entry) and, if the release
 * asset carries `digest: "sha256:..."`, against that digest too.
 */
function verifyAssetHash({ checksums, name = EXE_ASSET, sha256, digest = null }) {
  const want = lookupChecksum(checksums, name);
  if (!want) return { ok: false, error: `${CHECKSUMS_ASSET} has no SHA-256 entry for ${name}` };
  const got = normalizeSha256(sha256);
  if (!got) return { ok: false, error: `computed SHA-256 for ${name} is malformed` };
  if (got !== want) return { ok: false, error: `SHA-256 mismatch for ${name}: checksums.txt says ${want}, file is ${got}` };
  if (digest != null && String(digest).trim() !== '') {
    if (/^sha256:/i.test(String(digest))) {
      const wantDigest = normalizeSha256(digest);
      if (!wantDigest) return { ok: false, error: `asset digest for ${name} is malformed: ${digest}` };
      if (wantDigest !== got) return { ok: false, error: `asset digest mismatch for ${name}: digest ${wantDigest}, file ${got}` };
    }
  }
  return { ok: true, sha256: got };
}

// ── release feed ─────────────────────────────────────────────────────────────
/** Parse a GitHub releases/latest JSON body; draft/prerelease/malformed → {ok:false, reason}. */
function parseRelease(json) {
  if (!json || typeof json !== 'object') return { ok: false, reason: 'malformed', error: 'release JSON is not an object' };
  if (json.draft === true) return { ok: false, reason: 'draft', error: 'release is a draft' };
  if (json.prerelease === true) return { ok: false, reason: 'prerelease', error: 'release is a prerelease' };
  const tag = typeof json.tag_name === 'string' ? json.tag_name.trim() : '';
  const parsed = parseSemver(tag);
  if (!parsed) return { ok: false, reason: 'malformed', error: `invalid tag_name ${JSON.stringify(json.tag_name)}` };
  if (parsed.pre.length) return { ok: false, reason: 'prerelease', error: `tag ${tag} is a prerelease` };
  const assets = [];
  for (const a of Array.isArray(json.assets) ? json.assets : []) {
    if (!a || typeof a !== 'object') continue;
    const name = typeof a.name === 'string' ? a.name : '';
    const url = typeof a.browser_download_url === 'string' ? a.browser_download_url
      : (typeof a.url === 'string' ? a.url : '');
    if (!name || !url) continue;
    const size = Number(a.size);
    assets.push({
      name,
      url,
      size: Number.isFinite(size) && size > 0 ? size : 0,
      digest: typeof a.digest === 'string' ? a.digest : null,
    });
  }
  return {
    ok: true,
    tag,
    version: parsed.version,
    parsed,
    assets,
  };
}

function pickAsset(release, name) {
  if (!release || !Array.isArray(release.assets)) return null;
  const exact = release.assets.find((a) => a.name === name);
  if (exact) return exact;
  const lower = String(name).toLowerCase();
  return release.assets.find((a) => String(a.name).toLowerCase() === lower) || null;
}

/**
 * Pure update decision. deferred → defer; ignored release (draft/prerelease/malformed) → ignore;
 * strictly newer → update; otherwise up-to-date.
 */
function decide({ currentVersion, release, deferred = false } = {}) {
  if (deferred) return { action: 'defer', version: release && release.ok ? release.version : null };
  if (!release || !release.ok) return { action: 'ignore', reason: release ? release.reason : 'no-release' };
  if (isNewerVersion(currentVersion, release.version)) return { action: 'update', version: release.version, currentVersion };
  return { action: 'up-to-date', version: release.version, currentVersion };
}

// --update-only exit codes: 0 updated / up to date / staged, 2 disabled or deferred, 1 error.
const EXIT_CODES = {
  updated: 0,
  'up-to-date': 0,
  staged: 0,
  deferred: 2,
  disabled: 2,
  offline: 1,
  error: 1,
};
function exitCodeFor(result) {
  const st = typeof result === 'string' ? result : (result && result.status);
  return Object.prototype.hasOwnProperty.call(EXIT_CODES, st) ? EXIT_CODES[st] : 1;
}

/** Calm one-line status text for the Options screen. */
function statusText(state, version) {
  switch (state) {
    case 'checking': return 'checking…';
    case 'available':
    case 'installing': return `update v${version || '?'} found — installing…`;
    case 'deferred': return 'deferred';
    case 'offline': return 'offline';
    case 'error': return 'update check failed';
    case 'disabled': return 'off';
    case 'up-to-date':
    default: return 'automatic · up to date';
  }
}

// ── HTTP (short timeout, redirects, no external deps) ────────────────────────
function requestStream(url, { headers = {}, timeoutMs = API_TIMEOUT_MS } = {}, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) {
      reject(Object.assign(new Error(`invalid URL ${url}`), { code: 'EBADURL' }));
      return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      reject(Object.assign(new Error(`unsupported protocol ${u.protocol}`), { code: 'EBADURL' }));
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    let req;
    try { req = mod.get(u, { headers }, onResponse); } catch (e) { reject(e); return; }
    req.setTimeout(timeoutMs, () => {
      try { req.destroy(Object.assign(new Error(`timeout after ${timeoutMs} ms`), { code: 'ETIMEDOUT' })); } catch (_) {}
    });
    req.on('error', reject);

    function onResponse(res) {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) { reject(Object.assign(new Error('too many redirects'), { code: 'EREDIRECT' })); return; }
        let next;
        try { next = new URL(res.headers.location, u).toString(); } catch (e) { reject(Object.assign(new Error('bad redirect location'), { code: 'EREDIRECT' })); return; }
        resolve(requestStream(next, { headers, timeoutMs }, redirectsLeft - 1));
        return;
      }
      resolve({ res, url: u.toString() });
    }
  });
}

function readBody(res, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const fail = (e) => { if (done) return; done = true; reject(e); };
    res.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { fail(Object.assign(new Error(`response larger than ${maxBytes} bytes`), { code: 'ETOOBIG' })); try { res.destroy(); } catch (_) {} return; }
      chunks.push(c);
    });
    res.on('error', fail);
    res.on('aborted', () => fail(Object.assign(new Error('response aborted'), { code: 'EABORTED' })));
    res.on('end', () => {
      if (done) return;
      if (res.complete === false) { fail(Object.assign(new Error('response incomplete'), { code: 'EINCOMPLETE' })); return; }
      done = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

/** Fetch + parse the release feed. Never throws. */
async function fetchRelease({ feedUrl = DEFAULT_FEED_URL, timeoutMs = API_TIMEOUT_MS, log = () => {} } = {}) {
  let res;
  try {
    log(`GET ${feedUrl} (timeout ${timeoutMs} ms)`);
    const r = await requestStream(feedUrl, {
      timeoutMs,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    res = r.res;
  } catch (e) {
    return { ok: false, offline: true, error: `${(e && e.code) || 'ENET'} ${(e && e.message) || e}` };
  }
  let body;
  try {
    body = await readBody(res, API_MAX_BYTES);
  } catch (e) {
    return { ok: false, offline: true, error: `${(e && e.code) || 'ENET'} ${(e && e.message) || e}` };
  }
  const code = res.statusCode || 0;
  if (code !== 200) return { ok: false, offline: false, statusCode: code, error: `feed HTTP ${code}` };
  let json;
  try { json = JSON.parse(body.toString('utf8')); } catch (e) {
    return { ok: false, offline: false, error: 'feed JSON parse failed: ' + e.message };
  }
  const release = parseRelease(json);
  if (!release.ok) return { ok: false, offline: false, ignored: true, release, error: release.error };
  return { ok: true, release };
}

async function downloadToFile(url, dest, { timeoutMs = DOWNLOAD_TIMEOUT_MS, headers = {} } = {}) {
  const { res } = await requestStream(url, {
    timeoutMs,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream', ...headers },
  });
  const code = res.statusCode || 0;
  if (code !== 200) {
    try { res.resume(); } catch (_) {}
    throw Object.assign(new Error(`download HTTP ${code} for ${url}`), { code: 'EHTTP' });
  }
  const expectedLen = Number(res.headers['content-length']);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    let bytes = 0;
    let done = false;
    const fail = (e) => {
      if (done) return;
      done = true;
      try { res.destroy(); } catch (_) {}
      try { out.destroy(); } catch (_) {}
      reject(e);
    };
    res.on('data', (c) => { bytes += c.length; });
    res.on('error', (e) => fail(Object.assign(new Error(`download stream error: ${e.message}`), { code: e.code || 'ESTREAM' })));
    res.on('aborted', () => fail(Object.assign(new Error('download aborted'), { code: 'EABORTED' })));
    out.on('error', fail);
    out.on('finish', () => {
      if (done) return;
      if (res.complete === false) { fail(Object.assign(new Error('download incomplete'), { code: 'EINCOMPLETE' })); return; }
      if (Number.isFinite(expectedLen) && expectedLen > 0 && bytes !== expectedLen) {
        fail(Object.assign(new Error(`download truncated (${bytes}/${expectedLen} bytes)`), { code: 'ETRUNCATED' }));
        return;
      }
      done = true;
      resolve();
    });
    res.pipe(out);
  });
  return fs.statSync(dest).size;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function isPathInside(child, parent) {
  if (!child || !parent) return false;
  const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
}

function samePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();
}

// ── staged install (portable stub locks its own exe while running) ───────────
// electron-builder's portable PKR.exe is an NSIS launcher that keeps its own exe file
// open while the inner Electron app runs (rename → EBUSY). So the running app stages the
// verified exe as <exe>.new + installTarget marker in update.json, spawns the cached new
// exe, and that new process completes the in-place rotation (<exe> → .old, .new → <exe>)
// at startup once the old launcher has exited.
function readUpdateMeta(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8')); } catch (_) { return null; }
}
function writeUpdateMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify(meta, null, 2));
}

/** Copy the verified cache exe to <exePath>.new (via .new.part) without touching <exePath>. */
async function stageNewFile({ exePath, cacheExePath, expectedSize = 0, log = () => {} } = {}) {
  const newPath = exePath + '.new';
  const partPath = exePath + '.new.part';
  try {
    try { fs.rmSync(partPath, { force: true }); } catch (_) {}
    fs.copyFileSync(cacheExePath, partPath);
    const st = fs.statSync(partPath);
    if (expectedSize && st.size !== expectedSize) {
      throw new Error(`staged size mismatch (expected ${expectedSize}, got ${st.size})`);
    }
    try { fs.rmSync(newPath, { force: true }); } catch (_) {}
    fs.renameSync(partPath, newPath);
    log(`staged ${path.basename(newPath)} (${st.size} bytes)`);
    return { ok: true, newPath };
  } catch (e) {
    try { fs.rmSync(partPath, { force: true }); } catch (_) {}
    const code = (e && e.code) || 'EFAIL';
    log(`staging ${path.basename(newPath)} failed (${code}: ${(e && e.message) || e})`);
    return { ok: false, code, error: (e && e.message) || String(e) };
  }
}

/** Mark a verified cache dir as the source for an in-place install into targetExe. */
function setInstallTarget(cacheDir, targetExe) {
  const meta = readUpdateMeta(cacheDir);
  if (!meta) return false;
  meta.installTarget = path.resolve(targetExe);
  meta.installStagedAt = new Date().toISOString();
  writeUpdateMeta(cacheDir, meta);
  return true;
}

function hasInstallTargetFor(cacheUpdatesDir, targetExe) {
  if (!cacheUpdatesDir || !fs.existsSync(cacheUpdatesDir)) return false;
  let entries = [];
  try { entries = fs.readdirSync(cacheUpdatesDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return false; }
  for (const d of entries) {
    const meta = readUpdateMeta(path.join(cacheUpdatesDir, d.name));
    if (meta && meta.installTarget && samePath(meta.installTarget, targetExe)) return true;
  }
  return false;
}

/**
 * Called at startup by a process running from the cache (cache/updates/<ver>/PKR.exe).
 * If its update.json carries an installTarget marker, rotate the installed exe in place:
 * verify <target>.new → delete stale <target>.old → rename <target> → .old → rename .new → <target>.
 * Retries while the old portable launcher is still exiting (EBUSY). Never touches the target
 * when the staged file is missing or fails SHA-256 verification.
 */
async function completeStagedInstall({
  cacheUpdatesDir,
  runningExePath,
  log = () => {},
  retryMs = 15000,
  retryDelayMs = 200,
} = {}) {
  if (!cacheUpdatesDir || !runningExePath || !isPathInside(runningExePath, cacheUpdatesDir)) {
    return { applied: false, reason: 'not-from-cache' };
  }
  const dir = path.dirname(path.resolve(runningExePath));
  const meta = readUpdateMeta(dir);
  if (!meta || !meta.installTarget) return { applied: false, reason: 'no-staged-install' };
  const target = String(meta.installTarget);
  const newPath = target + '.new';
  const oldPath = target + '.old';
  const clearMarker = () => {
    delete meta.installTarget;
    delete meta.installStagedAt;
    try { writeUpdateMeta(dir, meta); } catch (_) {}
  };
  const fail = (reason, extra = {}) => {
    log(`staged install: ${reason}`);
    return { applied: false, reason, ...extra };
  };
  if (!meta.sha256) return fail('update.json has no sha256 (marker cleared)', { code: 'EMETA' });
  if (!fs.existsSync(newPath)) {
    clearMarker();
    return fail(`${path.basename(newPath)} is missing (marker cleared)`, { code: 'ENOENT' });
  }
  try {
    const st = fs.statSync(newPath);
    if (meta.size && st.size !== meta.size) {
      throw Object.assign(new Error(`staged size mismatch (expected ${meta.size}, got ${st.size})`), { code: 'ESIZE' });
    }
    const actual = await sha256File(newPath);
    const verified = verifyAssetHash({
      checksums: { [EXE_ASSET]: normalizeSha256(meta.sha256) || '' },
      name: EXE_ASSET,
      sha256: actual,
      digest: meta.digest || null,
    });
    if (!verified.ok) throw Object.assign(new Error(verified.error), { code: 'EHASH' });
  } catch (e) {
    try { fs.rmSync(newPath, { recursive: true, force: true }); } catch (_) {}
    clearMarker();
    return fail(`staged ${path.basename(newPath)} rejected (${e.code || ''} ${e.message}); removed and marker cleared`, { code: e.code || 'EHASH' });
  }
  const deadline = Date.now() + retryMs;
  let lastCode = '';
  let loggedWait = false;
  for (;;) {
    try {
      if (fs.existsSync(oldPath)) fs.rmSync(oldPath, { force: true });
      let hadOld = false;
      if (fs.existsSync(target)) {
        fs.renameSync(target, oldPath);
        hadOld = true;
      }
      try {
        fs.renameSync(newPath, target);
      } catch (e) {
        if (hadOld) { try { fs.renameSync(oldPath, target); } catch (_) {} }
        throw e;
      }
      meta.installedAt = new Date().toISOString();
      meta.installedTo = target;
      delete meta.installTarget;
      delete meta.installStagedAt;
      writeUpdateMeta(dir, meta);
      log(`completed staged install: replaced ${target} with v${meta.version} in place (running from cache for this session)`);
      return { applied: true, target, version: meta.version, oldPath: hadOld ? oldPath : null };
    } catch (e) {
      lastCode = (e && e.code) || 'EFAIL';
      if (!loggedWait) {
        log(`staged install: waiting for ${path.basename(target)} to unlock (${lastCode}); retrying up to ${retryMs} ms`);
        loggedWait = true;
      }
      if (Date.now() >= deadline) break;
      await sleep(retryDelayMs);
    }
  }
  log(`staged install: could not replace ${target} (${lastCode}); running from cache`);
  return { applied: false, reason: 'unwritable', code: lastCode };
}

// ── download + verify into cache/updates/<version>/ ──────────────────────────
/**
 * Download PKR.exe + checksums.txt for a parsed release, verify SHA-256, and commit them
 * to <cacheUpdatesDir>/<version>/ with an update.json metadata file.
 * Any failure removes the bad download; returns {ok:false, error, version}.
 */
async function stageUpdate({
  release,
  cacheUpdatesDir,
  feedUrl = null,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  log = () => {},
} = {}) {
  if (!release || !release.ok) return { ok: false, error: 'no valid release to stage' };
  const version = release.version;
  const exeAsset = pickAsset(release, EXE_ASSET);
  const sumsAsset = pickAsset(release, CHECKSUMS_ASSET);
  if (!exeAsset) {
    const error = `release ${release.tag} has no ${EXE_ASSET} asset`;
    log(`update v${version} refused: ${error}`);
    return { ok: false, version, error };
  }
  if (!sumsAsset) {
    const error = `release ${release.tag} has no ${CHECKSUMS_ASSET} asset`;
    log(`update v${version} refused: ${error}`);
    return { ok: false, version, error };
  }

  const dir = path.join(cacheUpdatesDir, version);
  const tmp = path.join(dir, `download-${process.pid}.tmp`);
  const rmTmp = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} };
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });

    log(`downloading ${CHECKSUMS_ASSET} (${sumsAsset.url})`);
    const sumsPath = path.join(tmp, CHECKSUMS_ASSET);
    const sumsSize = await downloadToFile(sumsAsset.url, sumsPath, { timeoutMs });
    if (sumsAsset.size && sumsSize !== sumsAsset.size) {
      throw new Error(`${CHECKSUMS_ASSET} size mismatch (expected ${sumsAsset.size}, got ${sumsSize})`);
    }
    const checksums = parseChecksums(fs.readFileSync(sumsPath, 'utf8'));
    if (!lookupChecksum(checksums, EXE_ASSET)) {
      throw new Error(`${CHECKSUMS_ASSET} has no SHA-256 entry for ${EXE_ASSET}`);
    }

    log(`downloading ${EXE_ASSET} (${exeAsset.url}, ${exeAsset.size || '?'} bytes)`);
    const exeTmp = path.join(tmp, EXE_ASSET);
    const exeSize = await downloadToFile(exeAsset.url, exeTmp, { timeoutMs });
    if (exeAsset.size && exeSize !== exeAsset.size) {
      throw new Error(`${EXE_ASSET} size mismatch (expected ${exeAsset.size}, got ${exeSize})`);
    }
    const sha256 = await sha256File(exeTmp);
    const verified = verifyAssetHash({ checksums, name: EXE_ASSET, sha256, digest: exeAsset.digest });
    if (!verified.ok) throw new Error(verified.error);

    // commit verified files
    fs.mkdirSync(dir, { recursive: true });
    for (const f of [CHECKSUMS_ASSET, EXE_ASSET]) {
      const to = path.join(dir, f);
      try { fs.rmSync(to, { force: true }); } catch (_) {}
      fs.renameSync(path.join(tmp, f), to);
    }
    const meta = {
      version,
      asset: EXE_ASSET,
      sha256,
      size: exeSize,
      digest: exeAsset.digest || null,
      verifiedAt: new Date().toISOString(),
      feed: feedUrl || null,
    };
    fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify(meta, null, 2));
    rmTmp();
    log(`verified ${EXE_ASSET} v${version} (sha256 ${sha256}, ${exeSize} bytes)`);
    return { ok: true, version, dir, exePath: path.join(dir, EXE_ASSET), sha256, size: exeSize };
  } catch (e) {
    rmTmp();
    // remove the bad/partial download; keep a previously verified dir (update.json present)
    if (!fs.existsSync(path.join(dir, 'update.json'))) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
    const error = e && e.message ? e.message : String(e);
    log(`update v${version} refused: ${error}`);
    return { ok: false, version, error };
  }
}

// ── cleanup: stale .old + older cache versions ───────────────────────────────
function cleanup({ exePath = null, cacheUpdatesDir = null, log = () => {} } = {}) {
  const out = { removedOld: false, oldError: null, removedDirs: [], keptDir: null, removedStaleNew: false };
  if (exePath) {
    const oldPath = exePath + '.old';
    if (fs.existsSync(oldPath)) {
      try {
        fs.rmSync(oldPath, { force: true });
        out.removedOld = true;
        log(`removed stale ${path.basename(oldPath)}`);
      } catch (e) {
        out.oldError = e.code || e.message;
        log(`could not remove ${path.basename(oldPath)} yet: ${e.code || e.message}`);
      }
    }
    try { fs.rmSync(exePath + '.new.part', { force: true }); } catch (_) {}
    // a stale <exe>.new without an installTarget marker is left over from an interrupted stage
    if (fs.existsSync(exePath + '.new') && !hasInstallTargetFor(cacheUpdatesDir, exePath)) {
      try {
        fs.rmSync(exePath + '.new', { force: true });
        out.removedStaleNew = true;
        log(`removed stale ${path.basename(exePath + '.new')}`);
      } catch (e) {
        log(`could not remove stale ${path.basename(exePath + '.new')}: ${e.code || e.message}`);
      }
    }
  }
  if (cacheUpdatesDir && fs.existsSync(cacheUpdatesDir)) {
    let entries = [];
    try { entries = fs.readdirSync(cacheUpdatesDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { entries = []; }
    const dirs = entries
      .map((d) => ({ name: d.name, full: path.join(cacheUpdatesDir, d.name), parsed: parseSemver(d.name) }))
      .filter((d) => d.parsed);
    let newest = null;
    for (const d of dirs) {
      if (!newest || compareParsed(d.parsed, newest.parsed) > 0) newest = d;
    }
    for (const d of dirs) {
      if (d === newest) { out.keptDir = d.name; continue; }
      if (exePath && isPathInside(exePath, d.full)) continue; // never delete the running cache exe
      try {
        fs.rmSync(d.full, { recursive: true, force: true });
        out.removedDirs.push(d.name);
        log(`removed old update cache ${d.name}`);
      } catch (e) {
        log(`could not remove old update cache ${d.name}: ${e.code || e.message}`);
      }
    }
  }
  return out;
}

/**
 * Find the newest verified cached exe that is strictly newer than currentVersion.
 * Re-hashes PKR.exe against update.json before returning it.
 */
async function findVerifiedCached({ cacheUpdatesDir, currentVersion, log = () => {} } = {}) {
  if (!cacheUpdatesDir || !fs.existsSync(cacheUpdatesDir)) return null;
  let entries = [];
  try { entries = fs.readdirSync(cacheUpdatesDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return null; }
  const candidates = [];
  for (const d of entries) {
    const dir = path.join(cacheUpdatesDir, d.name);
    const metaFile = path.join(dir, 'update.json');
    const exePath = path.join(dir, EXE_ASSET);
    if (!fs.existsSync(metaFile) || !fs.existsSync(exePath)) continue;
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) { continue; }
    const ver = meta && meta.version ? String(meta.version) : d.name;
    if (!parseSemver(ver)) continue;
    if (!isNewerVersion(currentVersion, ver)) continue;
    candidates.push({ dir, exePath, meta, version: ver });
  }
  candidates.sort((a, b) => compareSemver(b.version, a.version));
  for (const c of candidates) {
    try {
      const actual = await sha256File(c.exePath);
      const sums = { [EXE_ASSET]: normalizeSha256(c.meta.sha256) || '' };
      const v = verifyAssetHash({ checksums: sums, name: EXE_ASSET, sha256: actual, digest: c.meta.digest || null });
      if (!v.ok) { log(`cached update v${c.version} failed verification: ${v.error}`); continue; }
      const st = fs.statSync(c.exePath);
      if (c.meta.size && st.size !== c.meta.size) { log(`cached update v${c.version} size mismatch`); continue; }
      return { ...c, actualSha256: actual };
    } catch (e) {
      log(`cached update v${c.version} unreadable: ${e.message}`);
    }
  }
  return null;
}

// ── in-place replace ─────────────────────────────────────────────────────────
/**
 * Replace the running/installed exe in place:
 *   delete stale .old → rename exe → .old → copy verified exe → .new → rename .new → exe.
 * On any failure the original exe is restored (rollback) and {ok:false, mode:'readonly'}
 * is returned so the caller can run the verified cached exe instead.
 */
async function installInPlace({
  exePath,
  cacheExePath,
  version,
  expectedSize = 0,
  simulateRO = false,
  log = () => {},
  retryDelayMs = 300,
} = {}) {
  const oldPath = exePath + '.old';
  const newPath = exePath + '.new';
  if (simulateRO) {
    const msg = 'simulated read-only exe folder (PKR_UPDATE_SIMULATE_RO=1)';
    log(`install: ${msg}`);
    return { ok: false, mode: 'readonly', code: 'EACCES', error: msg };
  }
  try {
    if (fs.existsSync(oldPath)) {
      try {
        fs.rmSync(oldPath, { force: true });
      } catch (_) {
        await sleep(retryDelayMs);
        fs.rmSync(oldPath, { force: true });
      }
    }
    fs.renameSync(exePath, oldPath);
  } catch (e) {
    const code = (e && e.code) || 'EFAIL';
    log(`install: cannot rename ${path.basename(exePath)} to .old (${code}: ${e && e.message})`);
    return { ok: false, mode: 'readonly', code, error: (e && e.message) || String(e) };
  }
  let moved = true;
  try {
    try { fs.rmSync(newPath, { force: true }); } catch (_) {}
    fs.copyFileSync(cacheExePath, newPath);
    const st = fs.statSync(newPath);
    if (expectedSize && st.size !== expectedSize) {
      throw new Error(`copied size mismatch (expected ${expectedSize}, got ${st.size})`);
    }
    fs.renameSync(newPath, exePath);
    moved = false;
    log(`install: replaced ${path.basename(exePath)} with v${version} in place (old kept as .old until next start)`);
    return { ok: true, mode: 'in-place', exePath, oldPath };
  } catch (e) {
    const code = (e && e.code) || 'EFAIL';
    log(`install: failed placing new exe (${code}: ${e && e.message}); rolling back`);
    try { fs.rmSync(newPath, { recursive: true, force: true }); } catch (_) {}
    if (moved) {
      try { fs.renameSync(oldPath, exePath); log('install: rolled back .old to exe'); }
      catch (re) { log(`install: ROLLBACK FAILED (${re.code || re.message})`); }
    }
    return { ok: false, mode: 'readonly', code, error: (e && e.message) || String(e) };
  }
}

/**
 * Original user args without stale --updated=/--update-feed tokens, plus the one-shot
 * --updated=<version> and (single-token!) --update-feed=<url>.
 * Electron 45 on Windows mis-parses a bare http(s):// argument followed by more args
 * (the process exits 0xFFFFFFFF before main runs), so a feed URL must never be passed
 * as a separate argv token to the relaunched app.
 */
function relaunchArgs(userArgs, version, { feedUrl = null } = {}) {
  const args = [];
  const list = Array.isArray(userArgs) ? userArgs.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.startsWith('--updated=')) continue;
    if (s.startsWith('--update-feed=')) continue;
    if (s === '--update-feed') { i++; continue; } // drop the flag and its URL value
    args.push(s);
  }
  if (feedUrl) args.push(`--update-feed=${feedUrl}`);
  args.push(`--updated=${version}`);
  return args;
}

/**
 * Spawn the replacement exe detached with the relaunch args (simulation env stripped).
 * Resolves {ok, pid} on the spawn event, {ok:false, error} when spawning fails.
 */
function spawnNewExe(exePath, args, { env = process.env, log = () => {} } = {}) {
  return new Promise((resolve) => {
    const childEnv = { ...env };
    delete childEnv.PKR_UPDATE_SIMULATE_RO;
    let child;
    try {
      child = spawn(exePath, args, { detached: true, stdio: 'ignore', env: childEnv });
    } catch (e) {
      log(`spawn failed for ${exePath}: ${e.message}`);
      resolve({ ok: false, error: e.message });
      return;
    }
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: true, pid: child.pid }), 4000);
    child.once('error', (e) => {
      log(`spawn failed for ${exePath}: ${(e && e.code) || (e && e.message) || e}`);
      finish({ ok: false, error: (e && e.message) || String(e) });
    });
    child.once('spawn', () => {
      try { child.unref(); } catch (_) {}
      finish({ ok: true, pid: child.pid });
    });
  });
}

module.exports = {
  DEFAULT_FEED_URL,
  EXE_ASSET,
  CHECKSUMS_ASSET,
  USER_AGENT,
  API_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  parseSemver,
  compareSemver,
  isNewerVersion,
  parseChecksums,
  lookupChecksum,
  normalizeSha256,
  verifyAssetHash,
  parseRelease,
  pickAsset,
  decide,
  exitCodeFor,
  statusText,
  fetchRelease,
  downloadToFile,
  sha256File,
  isPathInside,
  samePath,
  readUpdateMeta,
  writeUpdateMeta,
  stageUpdate,
  cleanup,
  findVerifiedCached,
  stageNewFile,
  setInstallTarget,
  hasInstallTargetFor,
  completeStagedInstall,
  installInPlace,
  relaunchArgs,
  spawnNewExe,
};
