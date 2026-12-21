// updater.test.mjs — self-updater core (mod/updater.cjs) unit tests.
// Pure Node, no Electron: semver, checksums, release parsing, decisions, local-HTTP
// download/verify, cleanup, cached fallback lookup and in-place replace/rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const U = require('../updater.cjs');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(prefix = 'pkr-upd-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers, method: req.method });
    handler(req, res, requests.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    requests,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ── semver ───────────────────────────────────────────────────────────────────
test('updater semver: parse v-prefix, prerelease, build, malformed', () => {
  assert.deepEqual(U.parseSemver('v1.2.3').version, '1.2.3');
  assert.equal(U.parseSemver('V1.2.3').major, 1);
  assert.equal(U.parseSemver(' 1.2.3 ').patch, 3);
  const pre = U.parseSemver('1.2.3-beta.1+build.7');
  assert.equal(pre.version, '1.2.3-beta.1');
  assert.deepEqual(pre.pre, ['beta', '1']);
  assert.equal(pre.build, 'build.7');
  assert.equal(U.parseSemver('1.2.3').pre.length, 0);
  for (const bad of ['', 'v', '1.2', '1.2.3.4', 'abc', '1.x.0', 'v1.2.3-', '1.2.3-+x', null, undefined, 123]) {
    assert.equal(U.parseSemver(bad), null, `expected malformed: ${JSON.stringify(bad)}`);
  }
});

test('updater semver: numeric compare, v-prefix, prerelease ordering, malformed', () => {
  assert.equal(U.compareSemver('1.1.0', '1.1.1'), -1);
  assert.equal(U.compareSemver('v1.10.0', '1.9.9'), 1);
  assert.equal(U.compareSemver('v1.1.0', '1.1.0'), 0);
  assert.equal(U.compareSemver('1.1.0-beta.2', '1.1.0-beta.10'), -1);
  assert.equal(U.compareSemver('1.1.0-rc.1', '1.1.0'), -1);
  assert.equal(U.compareSemver('1.1.0', '1.1.0-rc.1'), 1);
  assert.equal(U.compareSemver('1.1.0-alpha', '1.1.0-beta'), -1);
  assert.equal(U.compareSemver('1.1.0-1', '1.1.0-alpha'), -1);
  assert.equal(U.compareSemver('1.1.0+build1', '1.1.0+build2'), 0);
  assert.equal(U.compareSemver('banana', '1.1.0'), null);
  assert.equal(U.compareSemver('1.1.0', ''), null);
  assert.equal(U.isNewerVersion('1.1.0', 'v1.1.1'), true);
  assert.equal(U.isNewerVersion('1.1.0', '1.1.0'), false);
  assert.equal(U.isNewerVersion('1.1.1', '1.1.0'), false);
  assert.equal(U.isNewerVersion('1.1.0', 'garbage'), false);
  assert.equal(U.isNewerVersion('garbage', '1.1.1'), false);
});

// ── checksums ────────────────────────────────────────────────────────────────
test('updater checksums: parse two-space, star, CRLF, comments and junk lines', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const c = 'c'.repeat(64);
  const text = [
    '# comment',
    `${a}  PKR.exe`,
    `${b.toUpperCase()} *twofly.json`,
    `${c}\tchecksums.txt`,
    'not a checksum line',
    `${'z'.repeat(64)}  bad.exe`,
    `${'d'.repeat(63)}  short.exe`,
    '',
  ].join('\r\n');
  const sums = U.parseChecksums(text);
  assert.equal(sums['PKR.exe'], a);
  assert.equal(sums['twofly.json'], b);
  assert.equal(sums['checksums.txt'], c);
  assert.equal(sums['bad.exe'], undefined);
  assert.equal(sums['short.exe'], undefined);
  assert.equal(U.lookupChecksum(sums, 'pkr.EXE'), a);
  assert.equal(U.lookupChecksum(sums, 'missing.exe'), null);
  assert.equal(U.lookupChecksum(null, 'PKR.exe'), null);
  assert.equal(Object.keys(U.parseChecksums(null)).length, 0);
});

test('updater checksums: verify match/mismatch/missing/digest', () => {
  const good = '1'.repeat(64);
  const other = '2'.repeat(64);
  const sums = U.parseChecksums(`${good}  PKR.exe\n${other}  twofly.json\n`);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good }).ok, true);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good.toUpperCase() }).ok, true);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: `sha256:${good}` }).ok, true);
  const mismatch = U.verifyAssetHash({ checksums: sums, sha256: other });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /mismatch/i);
  assert.equal(U.verifyAssetHash({ checksums: U.parseChecksums(`${other}  twofly.json`), sha256: other }).ok, false);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: 'nothex' }).ok, false);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good, digest: `sha256:${good}` }).ok, true);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good, digest: `sha256:${other}` }).ok, false);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good, digest: 'sha256:zzz' }).ok, false);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good, digest: null }).ok, true);
  assert.equal(U.verifyAssetHash({ checksums: sums, sha256: good, digest: 'md5:1234' }).ok, true); // other algorithms ignored
});

// ── release feed / decision ──────────────────────────────────────────────────
function ghRelease(over = {}) {
  return {
    tag_name: 'v1.1.1',
    draft: false,
    prerelease: false,
    assets: [
      { name: 'PKR.exe', browser_download_url: 'https://example.test/PKR.exe', size: 123, digest: `sha256:${'a'.repeat(64)}` },
      { name: 'checksums.txt', browser_download_url: 'https://example.test/checksums.txt', size: 90 },
      { name: 'twofly.json', browser_download_url: 'https://example.test/twofly.json', size: 50 },
    ],
    ...over,
  };
}

test('updater feed: parse release, ignore drafts/prereleases/malformed tags', () => {
  const r = U.parseRelease(ghRelease());
  assert.equal(r.ok, true);
  assert.equal(r.tag, 'v1.1.1');
  assert.equal(r.version, '1.1.1');
  assert.equal(r.assets.length, 3);
  assert.equal(U.pickAsset(r, 'PKR.exe').size, 123);
  assert.equal(U.pickAsset(r, 'pkr.exe').name, 'PKR.exe');
  assert.equal(U.pickAsset(r, 'nope.bin'), null);
  assert.equal(U.parseRelease(ghRelease({ draft: true })).reason, 'draft');
  assert.equal(U.parseRelease(ghRelease({ prerelease: true })).reason, 'prerelease');
  assert.equal(U.parseRelease(ghRelease({ tag_name: 'v1.2.0-beta.1' })).reason, 'prerelease');
  assert.equal(U.parseRelease(ghRelease({ tag_name: 'release-1' })).reason, 'malformed');
  assert.equal(U.parseRelease(null).reason, 'malformed');
  const noAssets = U.parseRelease({ tag_name: '1.2.3', assets: [{ name: '', browser_download_url: 'x' }, { name: 'A', browser_download_url: 'u' }] });
  assert.equal(noAssets.ok, true);
  assert.deepEqual(noAssets.assets.map((a) => a.name), ['A']);
});

test('updater decision: newer/older/same/deferred/ignored + exit codes', () => {
  const rel = U.parseRelease(ghRelease());
  assert.deepEqual(U.decide({ currentVersion: '1.1.0', release: rel }), { action: 'update', version: '1.1.1', currentVersion: '1.1.0' });
  assert.equal(U.decide({ currentVersion: '1.1.1', release: rel }).action, 'up-to-date');
  assert.equal(U.decide({ currentVersion: '1.2.0', release: rel }).action, 'up-to-date');
  assert.equal(U.decide({ currentVersion: 'v1.1.0', release: rel }).action, 'update');
  assert.equal(U.decide({ currentVersion: '1.1.0', release: rel, deferred: true }).action, 'defer');
  assert.equal(U.decide({ currentVersion: '1.1.0', release: U.parseRelease(ghRelease({ prerelease: true })) }).action, 'ignore');
  assert.equal(U.decide({ currentVersion: '1.1.0', release: null }).action, 'ignore');

  assert.equal(U.exitCodeFor({ status: 'updated' }), 0);
  assert.equal(U.exitCodeFor({ status: 'up-to-date' }), 0);
  assert.equal(U.exitCodeFor({ status: 'staged' }), 0);
  assert.equal(U.exitCodeFor({ status: 'deferred' }), 2);
  assert.equal(U.exitCodeFor({ status: 'disabled' }), 2);
  assert.equal(U.exitCodeFor({ status: 'offline' }), 1);
  assert.equal(U.exitCodeFor({ status: 'error' }), 1);
  assert.equal(U.exitCodeFor('updated'), 0);
  assert.equal(U.exitCodeFor('unknown'), 1);
  assert.equal(U.exitCodeFor(null), 1);
});

test('updater status text: calm Options-screen strings', () => {
  assert.equal(U.statusText('up-to-date'), 'automatic · up to date');
  assert.equal(U.statusText('idle'), 'automatic · up to date');
  assert.equal(U.statusText('available', '1.1.1'), 'update v1.1.1 found — installing…');
  assert.equal(U.statusText('installing', '1.2.0'), 'update v1.2.0 found — installing…');
  assert.equal(U.statusText('deferred'), 'deferred');
  assert.equal(U.statusText('offline'), 'offline');
  assert.equal(U.statusText('disabled'), 'off');
  assert.equal(U.statusText('checking'), 'checking…');
});

test('updater relaunch args: strips stale --updated and appends the new one', () => {
  assert.deepEqual(U.relaunchArgs(['--mute', '--updated=1.0.0', '--state-dir', 'x'], '1.1.1'), ['--mute', '--state-dir', 'x', '--updated=1.1.1']);
  assert.deepEqual(U.relaunchArgs([], '1.1.1'), ['--updated=1.1.1']);
  assert.deepEqual(U.relaunchArgs(null, '1.1.1'), ['--updated=1.1.1']);
  // bare feed URL must never survive as a separate argv token (Electron 45 URL argv quirk)
  assert.deepEqual(
    U.relaunchArgs(['--mute', '--state-dir', 'x', '--update-feed', 'http://127.0.0.1:9/r', '--updated=1.0.0'], '1.1.1', { feedUrl: 'http://127.0.0.1:9/r' }),
    ['--mute', '--state-dir', 'x', '--update-feed=http://127.0.0.1:9/r', '--updated=1.1.1'],
  );
  assert.deepEqual(
    U.relaunchArgs(['--mute', '--update-feed=http://old/r'], '1.1.1', { feedUrl: 'http://new/r' }),
    ['--mute', '--update-feed=http://new/r', '--updated=1.1.1'],
  );
  assert.deepEqual(U.relaunchArgs(['--update-feed', 'http://old/r'], '1.1.1'), ['--updated=1.1.1']);
});

// ── HTTP feed ────────────────────────────────────────────────────────────────
test('updater feed: local server 200 + headers, redirect, 404, junk, timeout', async () => {
  const body = JSON.stringify(ghRelease());
  const srv = await startServer((req, res) => {
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/releases/latest' });
      res.end();
    } else if (req.url === '/missing') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"message":"Not Found"}');
    } else if (req.url === '/junk') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('not json');
    } else if (req.url === '/hang') {
      // never respond
    } else {
      res.writeHead(500);
      res.end();
    }
  });
  try {
    const ok = await U.fetchRelease({ feedUrl: `${srv.base}/releases/latest`, timeoutMs: 1500 });
    assert.equal(ok.ok, true);
    assert.equal(ok.release.version, '1.1.1');
    const req = srv.requests.find((r) => r.url === '/releases/latest');
    assert.equal(req.headers.accept, 'application/vnd.github+json');
    assert.equal(req.headers['user-agent'], 'PKR-updater');

    const redir = await U.fetchRelease({ feedUrl: `${srv.base}/redirect`, timeoutMs: 1500 });
    assert.equal(redir.ok, true);
    assert.equal(redir.release.version, '1.1.1');

    const nf = await U.fetchRelease({ feedUrl: `${srv.base}/missing`, timeoutMs: 1500 });
    assert.equal(nf.ok, false);
    assert.equal(nf.offline, false);
    assert.match(nf.error, /404/);

    const junk = await U.fetchRelease({ feedUrl: `${srv.base}/junk`, timeoutMs: 1500 });
    assert.equal(junk.ok, false);
    assert.equal(junk.offline, false);

    const t0 = Date.now();
    const t = await U.fetchRelease({ feedUrl: `${srv.base}/hang`, timeoutMs: 200 });
    assert.equal(t.ok, false);
    assert.equal(t.offline, true);
    assert.match(t.error, /timeout|ETIMEDOUT/i);
    assert.ok(Date.now() - t0 < 2000, 'timeout should be short');

    const refused = await U.fetchRelease({ feedUrl: 'http://127.0.0.1:1/none', timeoutMs: 500 });
    assert.equal(refused.ok, false);
    assert.equal(refused.offline, true);
  } finally {
    await srv.close();
  }
});

// ── stageUpdate (download + verify) ──────────────────────────────────────────
async function stageFixture({ exeBuf, feedExeDigest = null, feedExeSize = null, sumsText = null, includeSums = true, truncate = false }) {
  const exeSha = sha256(exeBuf);
  const sums = sumsText != null ? sumsText : `${exeSha}  PKR.exe\n${'9'.repeat(64)}  twofly.json\n`;
  const srv = await startServer((req, res) => {
    if (req.url === '/files/checksums.txt') {
      res.writeHead(200, { 'Content-Length': Buffer.byteLength(sums) });
      res.end(sums);
    } else if (req.url === '/files/PKR.exe') {
      if (truncate) {
        res.writeHead(200, { 'Content-Length': exeBuf.length });
        res.write(exeBuf.subarray(0, Math.max(1, Math.floor(exeBuf.length / 2))));
        setTimeout(() => { try { res.destroy(); } catch (_) {} }, 30);
      } else {
        res.writeHead(200, { 'Content-Length': exeBuf.length });
        res.end(exeBuf);
      }
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const release = U.parseRelease({
    tag_name: 'v2.0.0',
    draft: false,
    prerelease: false,
    assets: [
      ...(includeSums ? [{ name: 'checksums.txt', browser_download_url: `${srv.base}/files/checksums.txt`, size: Buffer.byteLength(sums) }] : []),
      {
        name: 'PKR.exe',
        browser_download_url: `${srv.base}/files/PKR.exe`,
        size: feedExeSize != null ? feedExeSize : exeBuf.length,
        ...(feedExeDigest != null ? { digest: feedExeDigest } : {}),
      },
    ],
  });
  return { srv, release, exeSha };
}

test('updater stage: downloads, verifies SHA-256, commits cache dir + update.json', async () => {
  const root = tmpDir();
  const cache = path.join(root, 'cache', 'updates');
  const exeBuf = Buffer.from('MZ fake new pkr build v2');
  const { srv, release, exeSha } = await stageFixture({ exeBuf, feedExeDigest: `sha256:${sha256(exeBuf)}` });
  try {
    const logs = [];
    const res = await U.stageUpdate({ release, cacheUpdatesDir: cache, feedUrl: `${srv.base}/releases/latest`, timeoutMs: 2000, log: (m) => logs.push(m) });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.version, '2.0.0');
    const dir = path.join(cache, '2.0.0');
    assert.equal(res.dir, dir);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'PKR.exe')), exeBuf);
    assert.equal(U.parseChecksums(fs.readFileSync(path.join(dir, 'checksums.txt'), 'utf8'))['PKR.exe'], exeSha);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'));
    assert.equal(meta.version, '2.0.0');
    assert.equal(meta.sha256, exeSha);
    assert.equal(meta.size, exeBuf.length);
    assert.equal(meta.digest, `sha256:${sha256(exeBuf)}`);
    assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length, 0);
    assert.ok(logs.some((l) => l.includes('verified PKR.exe v2.0.0')));
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater stage: wrong SHA-256 refused and bad download deleted', async () => {
  const root = tmpDir();
  const cache = path.join(root, 'cache', 'updates');
  const exeBuf = Buffer.from('MZ fake new pkr build v2');
  const { srv, release } = await stageFixture({ exeBuf, sumsText: `${'0'.repeat(64)}  PKR.exe\n` });
  try {
    const res = await U.stageUpdate({ release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.match(res.error, /mismatch/i);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false, 'bad download dir must be deleted');
    const leftovers = fs.existsSync(cache) ? fs.readdirSync(cache).flatMap((d) => [d, ...fs.readdirSync(path.join(cache, d))]) : [];
    assert.deepEqual(leftovers, [], 'no partial download left in cache');
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater stage: missing checksums entry, missing checksums.txt asset, digest mismatch refused', async () => {
  const root = tmpDir();
  const cache = path.join(root, 'cache', 'updates');
  const exeBuf = Buffer.from('MZ fake new pkr build v2');

  // checksums.txt exists but has no PKR.exe entry
  let f = await stageFixture({ exeBuf, sumsText: `${sha256(exeBuf)}  twofly.json\n` });
  try {
    const res = await U.stageUpdate({ release: f.release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.match(res.error, /no SHA-256 entry for PKR\.exe/);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false);
  } finally { await f.srv.close(); }

  // release without checksums.txt asset
  f = await stageFixture({ exeBuf, includeSums: false });
  try {
    const res = await U.stageUpdate({ release: f.release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.match(res.error, /no checksums\.txt asset/);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false);
  } finally { await f.srv.close(); }

  // asset digest says sha256:other
  f = await stageFixture({ exeBuf, feedExeDigest: `sha256:${'f'.repeat(64)}` });
  try {
    const res = await U.stageUpdate({ release: f.release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.match(res.error, /digest mismatch/i);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false);
  } finally { await f.srv.close(); }

  fs.rmSync(root, { recursive: true, force: true });
});

test('updater stage: truncated download / size mismatch refused and cleaned', async () => {
  const root = tmpDir();
  const cache = path.join(root, 'cache', 'updates');
  const exeBuf = Buffer.from('MZ fake new pkr build v2 '.repeat(200));
  const f = await stageFixture({ exeBuf, truncate: true });
  try {
    const res = await U.stageUpdate({ release: f.release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false, 'partial download must be deleted');
  } finally { await f.srv.close(); }

  const f2 = await stageFixture({ exeBuf, feedExeSize: exeBuf.length + 10 });
  try {
    const res = await U.stageUpdate({ release: f2.release, cacheUpdatesDir: cache, timeoutMs: 2000 });
    assert.equal(res.ok, false);
    assert.match(res.error, /size mismatch/i);
    assert.equal(fs.existsSync(path.join(cache, '2.0.0')), false);
  } finally { await f2.srv.close(); }
  fs.rmSync(root, { recursive: true, force: true });
});

// ── cleanup + cached fallback ────────────────────────────────────────────────
test('updater cleanup: removes stale .old and older cache versions, keeps newest', () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  fs.writeFileSync(exe, 'current');
  fs.writeFileSync(exe + '.old', 'old build');
  const cache = path.join(root, 'cache', 'updates');
  for (const v of ['1.0.0', '1.1.1', '1.2.0']) {
    fs.mkdirSync(path.join(cache, v), { recursive: true });
    fs.writeFileSync(path.join(cache, v, 'PKR.exe'), 'x');
  }
  fs.mkdirSync(path.join(cache, 'not-a-version'), { recursive: true });
  const res = U.cleanup({ exePath: exe, cacheUpdatesDir: cache });
  assert.equal(res.removedOld, true);
  assert.equal(fs.existsSync(exe + '.old'), false);
  assert.deepEqual(res.removedDirs.sort(), ['1.0.0', '1.1.1']);
  assert.equal(res.keptDir, '1.2.0');
  assert.equal(fs.existsSync(path.join(cache, '1.2.0')), true);
  assert.equal(fs.existsSync(path.join(cache, '1.0.0')), false);
  assert.equal(fs.existsSync(path.join(cache, '1.1.1')), false);
  assert.equal(fs.existsSync(path.join(cache, 'not-a-version')), true, 'unknown dirs are left alone');
  // running cache exe is never deleted even when older than newest
  fs.mkdirSync(path.join(cache, '1.1.0'), { recursive: true });
  fs.writeFileSync(path.join(cache, '1.1.0', 'PKR.exe'), 'running');
  const res2 = U.cleanup({ exePath: path.join(cache, '1.1.0', 'PKR.exe'), cacheUpdatesDir: cache });
  assert.equal(fs.existsSync(path.join(cache, '1.1.0', 'PKR.exe')), true);
  assert.deepEqual(res2.removedDirs, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater cached fallback: finds only verified newer cache exe', async () => {
  const root = tmpDir();
  const cache = path.join(root, 'cache', 'updates');
  const exeBuf = Buffer.from('MZ cached 1.1.1 exe');
  const dir = path.join(cache, '1.1.1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'PKR.exe'), exeBuf);
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ version: '1.1.1', sha256: sha256(exeBuf), size: exeBuf.length }));
  const found = await U.findVerifiedCached({ cacheUpdatesDir: cache, currentVersion: '1.1.0' });
  assert.equal(found.version, '1.1.1');
  assert.equal(found.exePath, path.join(dir, 'PKR.exe'));
  assert.equal(found.meta.sha256, sha256(exeBuf));
  assert.equal(await U.findVerifiedCached({ cacheUpdatesDir: cache, currentVersion: '1.1.1' }), null);
  assert.equal(await U.findVerifiedCached({ cacheUpdatesDir: cache, currentVersion: '1.2.0' }), null);
  // tampered file is rejected
  fs.writeFileSync(path.join(dir, 'PKR.exe'), 'tampered');
  assert.equal(await U.findVerifiedCached({ cacheUpdatesDir: cache, currentVersion: '1.1.0' }), null);
  // missing update.json → not verified
  fs.writeFileSync(path.join(dir, 'PKR.exe'), exeBuf);
  fs.rmSync(path.join(dir, 'update.json'));
  assert.equal(await U.findVerifiedCached({ cacheUpdatesDir: cache, currentVersion: '1.1.0' }), null);
  assert.equal(await U.findVerifiedCached({ cacheUpdatesDir: path.join(root, 'nope'), currentVersion: '1.1.0' }), null);
  fs.rmSync(root, { recursive: true, force: true });
});

// ── in-place replace / rollback / spawn ──────────────────────────────────────
test('updater install: replaces exe in place, keeps .old, no .new left', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  const cacheDir = path.join(root, 'cache');
  const cached = path.join(cacheDir, 'PKR.exe');
  fs.writeFileSync(exe, 'old 1.1.0 binary');
  fs.writeFileSync(exe + '.old', 'very old stale');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cached, 'new 1.1.1 binary!');
  const logs = [];
  const res = await U.installInPlace({ exePath: exe, cacheExePath: cached, version: '1.1.1', expectedSize: 17, log: (m) => logs.push(m) });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'in-place');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'new 1.1.1 binary!');
  assert.equal(fs.readFileSync(exe + '.old', 'utf8'), 'old 1.1.0 binary');
  assert.equal(fs.existsSync(exe + '.new'), false);
  assert.ok(logs.some((l) => l.includes('replaced PKR.exe with v1.1.1')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater install: simulated read-only leaves files untouched; failures roll back', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  const cached = path.join(root, 'cached.exe');
  fs.writeFileSync(exe, 'old');
  fs.writeFileSync(cached, 'newbytes');
  const sim = await U.installInPlace({ exePath: exe, cacheExePath: cached, version: '1.1.1', simulateRO: true });
  assert.equal(sim.ok, false);
  assert.equal(sim.code, 'EACCES');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old');
  assert.equal(fs.existsSync(exe + '.old'), false);

  // copy failure: make <exe>.new a directory so copyFileSync fails → rollback restores exe
  fs.mkdirSync(exe + '.new');
  const fail = await U.installInPlace({ exePath: exe, cacheExePath: cached, version: '1.1.1', retryDelayMs: 10 });
  assert.equal(fail.ok, false);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old', 'exe restored after failed placement');
  assert.equal(fs.existsSync(exe + '.old'), false, '.old cleaned up by rollback');
  assert.equal(fs.existsSync(exe + '.new'), false, 'partial .new removed');
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater install: size mismatch after copy rolls back', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  const cached = path.join(root, 'cached.exe');
  fs.writeFileSync(exe, 'old');
  fs.writeFileSync(cached, 'newbytes');
  const res = await U.installInPlace({ exePath: exe, cacheExePath: cached, version: '1.1.1', expectedSize: 999, retryDelayMs: 10 });
  assert.equal(res.ok, false);
  assert.match(res.error, /size mismatch/i);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old');
  assert.equal(fs.existsSync(exe + '.old'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater staged install: stage .new + marker, complete rotates target in place', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  fs.writeFileSync(exe, 'old exe 1.1.0');
  const cache = path.join(root, 'cache', 'updates');
  const dir = path.join(cache, '1.1.1');
  fs.mkdirSync(dir, { recursive: true });
  const newBuf = Buffer.from('new exe 1.1.1 bytes');
  fs.writeFileSync(path.join(dir, 'PKR.exe'), newBuf);
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ version: '1.1.1', sha256: sha256(newBuf), size: newBuf.length }));
  const staged = await U.stageNewFile({ exePath: exe, cacheExePath: path.join(dir, 'PKR.exe'), expectedSize: newBuf.length });
  assert.equal(staged.ok, true);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old exe 1.1.0', 'target untouched while staging');
  assert.deepEqual(fs.readFileSync(exe + '.new'), newBuf);
  assert.equal(fs.existsSync(exe + '.new.part'), false);
  assert.equal(U.setInstallTarget(dir, exe), true);
  assert.equal(U.hasInstallTargetFor(cache, exe), true);
  const res = await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe'), retryDelayMs: 10 });
  assert.equal(res.applied, true);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'new exe 1.1.1 bytes');
  assert.equal(fs.readFileSync(exe + '.old', 'utf8'), 'old exe 1.1.0');
  assert.equal(fs.existsSync(exe + '.new'), false);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'));
  assert.equal(meta.installTarget, undefined);
  assert.ok(meta.installedAt);
  assert.equal(meta.installedTo, path.resolve(exe));
  assert.equal(U.hasInstallTargetFor(cache, exe), false);
  // second call: no marker → no-op; non-cache exe → no-op
  assert.equal((await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe') })).applied, false);
  assert.equal((await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: exe })).reason, 'not-from-cache');
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater staged install: tampered/missing .new refused without touching target', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  fs.writeFileSync(exe, 'old exe');
  const cache = path.join(root, 'cache', 'updates');
  const dir = path.join(cache, '1.1.1');
  fs.mkdirSync(dir, { recursive: true });
  const newBuf = Buffer.from('new exe bytes');
  fs.writeFileSync(path.join(dir, 'PKR.exe'), newBuf);
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ version: '1.1.1', sha256: sha256(newBuf), size: newBuf.length }));
  await U.stageNewFile({ exePath: exe, cacheExePath: path.join(dir, 'PKR.exe'), expectedSize: newBuf.length });
  U.setInstallTarget(dir, exe);
  // tamper with the staged file → rejected, removed, marker cleared, target untouched
  fs.writeFileSync(exe + '.new', 'tampered bytes');
  const bad = await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe'), retryDelayMs: 10 });
  assert.equal(bad.applied, false);
  assert.match(bad.reason, /rejected/i);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old exe');
  assert.equal(fs.existsSync(exe + '.old'), false);
  assert.equal(fs.existsSync(exe + '.new'), false, 'tampered staged file deleted');
  assert.equal(U.hasInstallTargetFor(cache, exe), false, 'marker cleared');
  // missing .new → marker cleared, target untouched
  U.setInstallTarget(dir, exe);
  const missing = await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe'), retryDelayMs: 10 });
  assert.equal(missing.applied, false);
  assert.equal(missing.code, 'ENOENT');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old exe');
  assert.equal(U.hasInstallTargetFor(cache, exe), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater staged install: retries while target is blocked, keeps marker; stage failure is clean', async () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  fs.writeFileSync(exe, 'old exe');
  const cache = path.join(root, 'cache', 'updates');
  const dir = path.join(cache, '1.1.1');
  fs.mkdirSync(dir, { recursive: true });
  const newBuf = Buffer.from('new exe bytes');
  fs.writeFileSync(path.join(dir, 'PKR.exe'), newBuf);
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ version: '1.1.1', sha256: sha256(newBuf), size: newBuf.length }));
  // stage failure when cache exe is missing
  const badStage = await U.stageNewFile({ exePath: exe, cacheExePath: path.join(root, 'nope.exe'), expectedSize: 1 });
  assert.equal(badStage.ok, false);
  assert.equal(fs.existsSync(exe + '.new'), false);
  assert.equal(fs.existsSync(exe + '.new.part'), false);
  // block the rotation: <exe>.old is a non-empty directory, so it cannot be removed as a file
  fs.mkdirSync(path.join(exe + '.old', 'blocker'), { recursive: true });
  await U.stageNewFile({ exePath: exe, cacheExePath: path.join(dir, 'PKR.exe'), expectedSize: newBuf.length });
  U.setInstallTarget(dir, exe);
  const blocked = await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe'), retryMs: 60, retryDelayMs: 20 });
  assert.equal(blocked.applied, false);
  assert.equal(blocked.reason, 'unwritable');
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old exe', 'target untouched while blocked');
  assert.equal(fs.existsSync(exe + '.new'), true, 'staged file kept for the next attempt');
  assert.equal(U.hasInstallTargetFor(cache, exe), true, 'marker kept for the next start');
  // unblock → next attempt applies
  fs.rmSync(exe + '.old', { recursive: true, force: true });
  const ok = await U.completeStagedInstall({ cacheUpdatesDir: cache, runningExePath: path.join(dir, 'PKR.exe'), retryMs: 200, retryDelayMs: 20 });
  assert.equal(ok.applied, true);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'new exe bytes');
  assert.equal(fs.readFileSync(exe + '.old', 'utf8'), 'old exe');
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater cleanup: stale .new/.new.part removed only without marker; marker keeps .new', () => {
  const root = tmpDir();
  const exe = path.join(root, 'PKR.exe');
  const cache = path.join(root, 'cache', 'updates');
  const dir = path.join(cache, '1.1.1');
  fs.writeFileSync(exe, 'exe');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(exe + '.new', 'stale staged');
  fs.writeFileSync(exe + '.new.part', 'partial');
  let res = U.cleanup({ exePath: exe, cacheUpdatesDir: cache });
  assert.equal(res.removedStaleNew, true);
  assert.equal(fs.existsSync(exe + '.new'), false);
  assert.equal(fs.existsSync(exe + '.new.part'), false);
  // with marker → .new is kept, only .new.part removed
  fs.writeFileSync(exe + '.new', 'wanted staged');
  fs.writeFileSync(exe + '.new.part', 'partial');
  fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ version: '1.1.1', installTarget: path.resolve(exe) }));
  res = U.cleanup({ exePath: exe, cacheUpdatesDir: cache });
  assert.equal(res.removedStaleNew, false);
  assert.equal(fs.existsSync(exe + '.new'), true);
  assert.equal(fs.existsSync(exe + '.new.part'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('updater spawn: relaunches detached with env stripped; missing exe reports error', async () => {
  const root = tmpDir();
  const out = path.join(root, 'spawned.txt');
  const code = "require('fs').writeFileSync(process.argv[1], (process.env.PKR_UPDATE_SIMULATE_RO||'stripped') + '|' + process.argv.slice(2).join(','))";
  const res = await U.spawnNewExe(process.execPath, ['-e', code, out, '--updated=1.1.1'], { env: { ...process.env, PKR_UPDATE_SIMULATE_RO: '1' } });
  assert.equal(res.ok, true);
  for (let i = 0; i < 100 && !fs.existsSync(out); i++) await sleep(30);
  assert.ok(fs.existsSync(out), 'spawned child wrote its marker');
  const text = fs.readFileSync(out, 'utf8');
  assert.ok(text.startsWith('stripped|'), `simulation env must be stripped: ${text}`);
  assert.match(text, /--updated=1\.1\.1/);
  const bad = await U.spawnNewExe(path.join(root, 'does-not-exist.exe'), ['--updated=1.1.1']);
  assert.equal(bad.ok, false);
  fs.rmSync(root, { recursive: true, force: true });
});
