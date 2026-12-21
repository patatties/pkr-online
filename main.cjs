// PKR — Electron main process
// Serves the renderer from mod/app over the pkr:// scheme, handles state files in
// Documents\My Games\PKR and provides window / screenshot IPC for the UI and tests.
const { app, BrowserWindow, protocol, net, ipcMain, screen, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = __dirname;
const APP_DIR = path.join(ROOT, 'app');
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const { LanRelay } = require(path.join(ROOT, 'net', 'lan_relay.cjs'));
const updater = require(path.join(ROOT, 'updater.cjs'));

// ---- CLI flags (test harness) -------------------------------------------------
function argValue(name, def = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const pre = name + '=';
  const eq = process.argv.find((a) => a.startsWith(pre));
  return eq ? eq.slice(pre.length) : def;
}
const FLAGS = {
  test: process.argv.includes('--test'),
  mute: process.argv.includes('--mute') || process.argv.includes('--test'),
  noInputCapture: process.argv.includes('--no-input-capture') || process.argv.includes('--test'),
  seed: parseInt(argValue('--seed', '12345'), 10),
  script: argValue('--test-script', null),
  shots: argValue('--test-shots', null),
  stateDir: argValue('--state-dir', null),
  page: argValue('--page', null),
  width: parseInt(argValue('--width', '0'), 10),
  height: parseInt(argValue('--height', '0'), 10),
  lanPort: parseInt(argValue('--lan-port', '0'), 10) || 0,
  lanHost: argValue('--lan-host', null),
  // ---- self-update (updater.cjs) ----
  noUpdate: process.argv.includes('--no-update'),
  updateOnly: process.argv.includes('--update-only'),
  updateFeed: argValue('--update-feed', null),
  updatedFrom: (() => {
    const a = process.argv.find((x) => x.startsWith('--updated='));
    return a ? a.slice('--updated='.length) : null;
  })(),
};

// ---- State dir: Documents\My Games\PKR ----------------------------------------
// --state-dir lets parallel test runs use an isolated directory.
const STATE_DIR = FLAGS.stateDir ? path.resolve(FLAGS.stateDir) : path.join(app.getPath('documents'), 'My Games', 'PKR');
for (const sub of ['config', 'saves', 'logs', 'cache']) {
  fs.mkdirSync(path.join(STATE_DIR, sub), { recursive: true });
}
const LOG_FILE = path.join(STATE_DIR, 'logs', 'pkr.log');
function appendLineSafe(file, line) {
  try { fs.appendFileSync(file, line); } catch (_) {}
}
function logLine(msg) {
  appendLineSafe(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`);
}
process.on('uncaughtException', (e) => logLine('uncaughtException: ' + (e && e.stack || e)));

// ---- self-update state (AGENTS.md §6) ------------------------------------------
const UPDATE_LOG = path.join(STATE_DIR, 'logs', 'update.log');
const UPDATE_DIR = path.join(STATE_DIR, 'cache', 'updates');
const FEED_URL = FLAGS.updateFeed || process.env.PKR_UPDATE_FEED || updater.DEFAULT_FEED_URL;
const IS_DEV = !app.isPackaged;
// With --test the update check is off (unless --update-only): tests must never hit the network.
const AUTO_UPDATE_ALLOWED = !FLAGS.test && !FLAGS.updateOnly && !IS_DEV;

function updateLog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  appendLineSafe(UPDATE_LOG, line + '\n');
  logLine('updater: ' + msg);
}

function launchedExePath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function isDeferred() {
  if (FLAGS.noUpdate) return true;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'config', 'settings.json'), 'utf8'));
    return !!(s && s.deferUpdates === true);
  } catch (_) { return false; }
}

let updateStatus = { state: 'idle', version: null, error: null };
function publicUpdateStatus() {
  const st = {
    state: updateStatus.state,
    version: updateStatus.version || null,
    error: updateStatus.error || null,
    deferred: isDeferred(),
    text: updater.statusText(updateStatus.state, updateStatus.version),
  };
  return st;
}
function setUpdateStatus(state, extra = {}) {
  updateStatus = { state, version: extra.version || null, error: extra.error ? String(extra.error) : null };
  const pub = publicUpdateStatus();
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('update:status', pub); } catch (_) {}
  }
  return pub;
}

function failMessage(e) { return String((e && e.message) || e); }

// ---- pkr:// protocol ----------------------------------------------------------
protocol.registerSchemesAsPrivileged([{
  scheme: 'pkr',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

let win = null;
let shotsDir = FLAGS.shots || path.join(ROOT, '..', 'work', 'shots');

function resolveStatePath(rel) {
  const p = path.normalize(path.join(STATE_DIR, String(rel || '')));
  if (!p.startsWith(STATE_DIR)) throw new Error('path outside state dir');
  return p;
}

function createWindow() {
  const disp = screen.getPrimaryDisplay();
  const wa = disp.workAreaSize;
  let w = 1600, h = 900;
  if (FLAGS.test || FLAGS.width) {
    w = FLAGS.width || 1280;
    h = FLAGS.height || 800;
  }
  w = Math.min(w, wa.width);
  h = Math.min(h, wa.height);

  win = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 1024,
    minHeight: 640,
    frame: false,
    show: false,
    icon: path.join(APP_DIR, 'assets', 'icon.png'),
    backgroundColor: '#06161c',
    title: 'PKR',
    webPreferences: {
      preload: path.join(ROOT, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);

  win.once('ready-to-show', () => {
    win.center();
    win.show();
    if (FLAGS.test) {
      try { win.setPosition(20, 20); } catch (_) {}
    }
  });

  win.webContents.on('render-process-gone', (_e, d) => logLine('renderer gone: ' + JSON.stringify(d)));
  win.webContents.on('console-message', (_e, level, message) => {
    if (FLAGS.test || level >= 2) logLine(`console[${level}] ${message}`);
  });
  win.webContents.on('did-finish-load', () => {
    logLine(`renderer loaded (version ${VERSION}${FLAGS.test ? ', test mode' : ''})`);
  });

  win.loadURL('pkr://pkr/' + (FLAGS.page || 'index.html'));
  win.on('closed', () => { win = null; });
}

// ---- self-update flow (updater.cjs) --------------------------------------------
let updateInFlight = null;

function scheduleAutoUpdate() {
  if (FLAGS.test) {
    updateLog('auto-update off in test mode (tests never hit the network)');
    setUpdateStatus('disabled');
    return;
  }
  if (IS_DEV) {
    updateLog('auto-update off in dev mode (electron . never updates itself)');
    setUpdateStatus('disabled');
    return;
  }
  if (isDeferred()) {
    updateLog('updates deferred');
    setUpdateStatus('deferred');
    return;
  }
  setTimeout(() => { runUpdate('auto'); }, 1500);
}

function runUpdate(mode) {
  if (updateInFlight) return updateInFlight;
  updateInFlight = performUpdate(mode)
    .catch((e) => {
      updateLog('update crashed: ' + ((e && e.stack) || e));
      setUpdateStatus('error', { error: failMessage(e) });
      return { status: 'error', error: failMessage(e) };
    })
    .finally(() => { updateInFlight = null; });
  return updateInFlight;
}

async function performUpdate(mode) {
  const exePath = launchedExePath();
  const deferred = isDeferred();

  if ((mode === 'auto' || mode === 'update-only') && deferred) {
    updateLog('updates deferred');
    setUpdateStatus('deferred');
    return { status: 'deferred' };
  }
  if (mode === 'update-only' && IS_DEV) {
    updateLog('updates disabled (dev mode)');
    setUpdateStatus('disabled');
    return { status: 'disabled' };
  }

  setUpdateStatus('checking');
  updateLog(`checking ${FEED_URL} (current v${VERSION}, exe ${exePath}${IS_DEV ? ', dev' : ''})`);
  const feed = await updater.fetchRelease({ feedUrl: FEED_URL, timeoutMs: updater.API_TIMEOUT_MS, log: updateLog });
  if (!feed.ok) {
    if (feed.offline) {
      updateLog('offline: ' + feed.error);
      setUpdateStatus('offline', { error: feed.error });
      return { status: 'offline', error: feed.error };
    }
    if (feed.ignored) {
      updateLog(`release ignored (${feed.release && feed.release.reason}): ${feed.error}`);
      setUpdateStatus('up-to-date');
      return { status: 'up-to-date', ignored: true };
    }
    updateLog('feed error: ' + feed.error);
    setUpdateStatus('error', { error: feed.error });
    return { status: 'error', error: feed.error };
  }

  const version = feed.release.version;
  if (!updater.isNewerVersion(VERSION, version)) {
    updateLog(`up to date (v${VERSION}; latest v${version})`);
    setUpdateStatus('up-to-date');
    return { status: 'up-to-date', version };
  }
  if (deferred) {
    // manual check while updates are deferred: report, never install
    updateLog(`update v${version} available but updates are deferred`);
    setUpdateStatus('deferred', { version });
    return { status: 'deferred', version };
  }

  updateLog(`update v${version} found (current v${VERSION}); fetching assets`);
  setUpdateStatus('available', { version });
  const staged = await updater.stageUpdate({
    release: feed.release,
    cacheUpdatesDir: UPDATE_DIR,
    feedUrl: FEED_URL,
    timeoutMs: updater.DOWNLOAD_TIMEOUT_MS,
    log: updateLog,
  });
  if (!staged.ok) {
    updateLog(`update v${version} not installed: ${staged.error}`);
    setUpdateStatus('error', { version, error: staged.error });
    return { status: 'error', version, error: staged.error };
  }
  setUpdateStatus('installing', { version });

  const args = updater.relaunchArgs(process.argv.slice(1), version, { feedUrl: FEED_URL });
  const runningFromCache = updater.isPathInside(exePath, UPDATE_DIR);

  if (mode === 'update-only') {
    if (runningFromCache) {
      updateLog(`update v${version} verified in cache; already running from cache dir`);
      return { status: 'staged', version };
    }
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      // The portable launcher locks its own exe while running, so the replace is completed by
      // the cached new exe right after this launcher exits (headless --update-only, no restart).
      if (process.env.PKR_UPDATE_SIMULATE_RO === '1') {
        updateLog('simulated read-only exe folder (PKR_UPDATE_SIMULATE_RO=1); verified exe stays in cache; no in-place replace');
        return { status: 'staged', version };
      }
      const stagedNew = await updater.stageNewFile({ exePath, cacheExePath: staged.exePath, expectedSize: staged.size, log: updateLog });
      if (!stagedNew.ok) {
        updateLog(`verified v${version} kept in cache (${staged.exePath}); cannot stage ${path.basename(exePath)}.new (${stagedNew.code}: ${stagedNew.error})`);
        return { status: 'staged', version };
      }
      updater.setInstallTarget(staged.dir, exePath);
      updateLog(`update-only: staged v${version} as ${path.basename(exePath)}.new; launching cached v${version} (headless) to complete the in-place replace after this launcher exits`);
      const helper = await updater.spawnNewExe(staged.exePath, updater.relaunchArgs(process.argv.slice(1), version, { feedUrl: FEED_URL }), { env: process.env, log: updateLog });
      if (!helper.ok) {
        updateLog(`ERROR: spawn of staged-install helper failed (${staged.exePath}): ${helper.error}`);
        return { status: 'error', version, error: 'staged-install helper spawn failed: ' + helper.error };
      }
      updateLog(`spawned cached v${version} pid=${helper.pid} to finish the replace; no window opened`);
      return { status: 'updated', version };
    }
    const inst = await updater.installInPlace({
      exePath,
      cacheExePath: staged.exePath,
      version,
      expectedSize: staged.size,
      simulateRO: process.env.PKR_UPDATE_SIMULATE_RO === '1',
      log: updateLog,
    });
    if (inst.ok) {
      updateLog(`updated to v${version} in place (update-only, no restart)`);
      return { status: 'updated', version };
    }
    updateLog(`verified v${version} kept in cache (${staged.exePath}); in-place replace not possible: ${inst.error}`);
    return { status: 'staged', version };
  }

  // auto / manual: apply and restart into the new version
  let launchPath;
  let fromCache = false;
  let deferredInstall = false;
  if (runningFromCache) {
    launchPath = staged.exePath;
    fromCache = true;
  } else if (process.env.PORTABLE_EXECUTABLE_FILE) {
    // Portable launcher locks its own exe while running (rename → EBUSY): stage <exe>.new +
    // installTarget marker, launch the cached new exe; it rotates <exe> in place at startup.
    if (process.env.PKR_UPDATE_SIMULATE_RO === '1') {
      updateLog('simulated read-only exe folder (PKR_UPDATE_SIMULATE_RO=1); keeping verified v' + version + ' in cache and running from cache');
      launchPath = staged.exePath;
      fromCache = true;
    } else {
      const stagedNew = await updater.stageNewFile({ exePath, cacheExePath: staged.exePath, expectedSize: staged.size, log: updateLog });
      if (stagedNew.ok) {
        updater.setInstallTarget(staged.dir, exePath);
        launchPath = staged.exePath;
        deferredInstall = true;
        updateLog(`staged v${version} as ${path.basename(exePath)}.new; cached v${version} replaces ${path.basename(exePath)} in place on startup`);
      } else {
        updateLog(`installed exe folder is not writable (${stagedNew.code}: ${stagedNew.error}); keeping verified v${version} in cache and running from cache`);
        launchPath = staged.exePath;
        fromCache = true;
      }
    }
  } else {
    const inst = await updater.installInPlace({
      exePath,
      cacheExePath: staged.exePath,
      version,
      expectedSize: staged.size,
      simulateRO: process.env.PKR_UPDATE_SIMULATE_RO === '1',
      log: updateLog,
    });
    if (inst.ok) {
      launchPath = exePath;
    } else {
      updateLog(`installed exe folder is not writable (${inst.error}); keeping verified v${version} in cache and running from cache`);
      launchPath = staged.exePath;
      fromCache = true;
    }
  }
  updateLog(`restarting into v${version} via ${launchPath}`);
  const sp = await updater.spawnNewExe(launchPath, args, { env: process.env, log: updateLog });
  if (!sp.ok) {
    updateLog(`ERROR: spawn of updated exe failed after replacement (${launchPath}): ${sp.error}`);
    setUpdateStatus('error', { version, error: 'restart failed: ' + sp.error });
    return { status: 'error', version, error: 'spawn failed: ' + sp.error };
  }
  if (fromCache) updateLog(`running from cache (${launchPath})`);
  else if (deferredInstall) updateLog(`running from cache for this session (${launchPath}); in-place replace completes on startup`);
  updateLog(`spawned v${version} pid=${sp.pid} with --updated=${version}; quitting current instance`);
  setTimeout(() => { try { app.quit(0); } catch (_) { app.exit(0); } }, 60);
  return { status: 'updated', version };
}

/**
 * Normal start with a verified newer exe already cached (e.g. the installed folder was
 * read-only last time): upgrade in place when possible, otherwise run the cached exe.
 */
async function startupCacheFallback() {
  if (!AUTO_UPDATE_ALLOWED || isDeferred()) return false;
  const exePath = launchedExePath();
  const cached = await updater.findVerifiedCached({ cacheUpdatesDir: UPDATE_DIR, currentVersion: VERSION, log: updateLog });
  if (!cached) return false;
  updateLog(`verified cached update v${cached.version} found (current v${VERSION})`);
  const runningFromCache = updater.isPathInside(exePath, UPDATE_DIR);
  let launchPath = cached.exePath;
  let ranFromCache = runningFromCache;
  if (!runningFromCache) {
    if (process.env.PKR_UPDATE_SIMULATE_RO === '1') {
      updateLog('simulated read-only exe folder (PKR_UPDATE_SIMULATE_RO=1); installed exe not replaceable; running from cache');
      ranFromCache = true;
    } else {
      const stagedNew = await updater.stageNewFile({ exePath, cacheExePath: cached.exePath, expectedSize: (cached.meta && cached.meta.size) || 0, log: updateLog });
      if (stagedNew.ok) {
        updater.setInstallTarget(cached.dir, exePath);
        updateLog(`staged cached v${cached.version} as ${path.basename(exePath)}.new; launching it to complete the in-place replace`);
        ranFromCache = false;
      } else {
        updateLog(`installed exe not replaceable (${stagedNew.code}: ${stagedNew.error}); running from cache`);
        ranFromCache = true;
      }
    }
  }
  const args = updater.relaunchArgs(process.argv.slice(1), cached.version, { feedUrl: FEED_URL });
  const sp = await updater.spawnNewExe(launchPath, args, { env: process.env, log: updateLog });
  if (!sp.ok) {
    updateLog(`ERROR: spawn of cached update failed (${launchPath}): ${sp.error}`);
    return false;
  }
  if (ranFromCache) updateLog(`running from cache (${launchPath})`);
  updateLog(`switching to cached v${cached.version} pid=${sp.pid}; quitting`);
  setTimeout(() => { try { app.quit(0); } catch (_) { app.exit(0); } }, 60);
  return true;
}

// ---- IPC ----------------------------------------------------------------------
ipcMain.handle('pkr:info', () => ({
  version: VERSION,
  stateDir: STATE_DIR,
  isTest: FLAGS.test,
  mute: FLAGS.mute,
  noInputCapture: FLAGS.noInputCapture,
  seed: FLAGS.seed,
  script: FLAGS.script,
  shotsDir,
  platform: process.platform,
  electron: process.versions.electron,
  lanPort: FLAGS.lanPort,
  lanHost: FLAGS.lanHost,
  update: publicUpdateStatus(),
}));

ipcMain.handle('pkr:read', (_e, rel) => {
  try {
    const p = resolveStatePath(rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  } catch (e) { return null; }
});
ipcMain.handle('pkr:write', (_e, rel, text) => {
  try {
    const p = resolveStatePath(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, String(text), 'utf8');
    fs.renameSync(tmp, p);
    return true;
  } catch (e) { logLine('write failed ' + rel + ': ' + e.message); return false; }
});
ipcMain.handle('pkr:append', (_e, rel, text) => {
  try {
    const p = resolveStatePath(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, String(text), 'utf8');
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('pkr:delete', (_e, rel) => {
  try {
    const p = resolveStatePath(rel);
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('pkr:report', (_e, name, json) => {
  try {
    fs.mkdirSync(shotsDir, { recursive: true });
    const file = path.join(shotsDir, 'report-' + String(name).replace(/[^a-z0-9_.-]/gi, '_') + '.json');
    fs.writeFileSync(file, typeof json === 'string' ? json : JSON.stringify(json, null, 2), 'utf8');
    return file;
  } catch (e) { logLine('report failed: ' + e.message); return null; }
});
ipcMain.on('pkr:log', (_e, msg) => logLine(String(msg)));

ipcMain.handle('pkr:capture', async (_e, name, opts = {}) => {
  try {
    if (!win) return null;
    fs.mkdirSync(shotsDir, { recursive: true });
    const img = await win.webContents.capturePage();
    const safe = String(name).replace(/[^a-z0-9_.-]/gi, '_');
    // opts.jpeg → fast JPEG frame (film capture at ~10 fps); default stays PNG for test screenshots
    const file = path.join(shotsDir, safe + (opts.jpeg ? '.jpg' : '.png'));
    fs.writeFileSync(file, opts.jpeg ? img.toJPEG(Math.max(40, Math.min(100, opts.quality || 88))) : img.toPNG());
    logLine((opts.jpeg ? 'frame ' : 'screenshot ') + file);
    return file;
  } catch (e) { logLine('capture failed: ' + e.message); return null; }
});

// window controls
ipcMain.handle('pkr:win', (_e, action, data = {}) => {
  if (!win) return false;
  try {
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') { win.isMaximized() ? win.unmaximize() : win.maximize(); }
    else if (action === 'close') win.close();
    else if (action === 'setMode') {
      const mode = data.mode || 'windowed';
      win.setAlwaysOnTop(false);
      if (mode === 'fullscreen') {
        if (data.width && data.height) { win.setFullScreen(false); win.setContentSize(data.width, data.height); }
        win.setFullScreen(true);
      } else if (mode === 'borderless') {
        win.setFullScreen(false);
        const disp = screen.getDisplayMatching(win.getBounds());
        win.setBounds(disp.bounds);
        win.setAlwaysOnTop(true);
      } else {
        win.setFullScreen(false);
        if (data.width && data.height) {
          const wa = screen.getPrimaryDisplay().workAreaSize;
          win.setContentSize(Math.min(data.width, wa.width), Math.min(data.height, wa.height));
          win.center();
        }
      }
    } else if (action === 'getMode') {
      return { fullscreen: win.isFullScreen(), maximized: win.isMaximized(), bounds: win.getBounds() };
    }
    return true;
  } catch (e) { logLine('win action failed ' + action + ': ' + e.message); return false; }
});

ipcMain.handle('pkr:quit', () => { app.quit(); return true; });

// ---- self-update IPC ----------------------------------------------------------
ipcMain.handle('update:status', () => publicUpdateStatus());
ipcMain.handle('update:check', async () => {
  if (FLAGS.test || FLAGS.updateOnly || IS_DEV) {
    updateLog(`manual update check skipped (${FLAGS.test ? 'test mode' : FLAGS.updateOnly ? 'update-only' : 'dev mode'})`);
    return publicUpdateStatus();
  }
  updateLog('manual update check requested from Options');
  await runUpdate('manual');
  return publicUpdateStatus();
});

// ---- LAN transport (lan_relay.cjs, design.md §13) -----------------------------
// Sockets are created lazily by the renderer (hostStart / discoverStart / join);
// nothing is opened unless the player uses LAN play.
const lan = new LanRelay();
lan.on((ev) => {
  if (ev && ev.type === 'error') logLine('lan error ' + JSON.stringify(ev));
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('lan:event', ev); } catch (_) {}
  }
});

ipcMain.handle('lan:localIps', () => lan.localIps());
ipcMain.handle('lan:hostStart', async (_e, opts) => {
  try { return await lan.hostStart(opts || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
ipcMain.handle('lan:hostSetInfo', (_e, info) => lan.hostSetInfo(info || {}));
ipcMain.handle('lan:hostSend', (_e, clientId, obj) => lan.hostSend(clientId, obj));
ipcMain.handle('lan:hostBroadcast', (_e, obj) => lan.hostBroadcast(obj));
ipcMain.handle('lan:hostStop', async () => { await lan.hostStop(); return true; });
ipcMain.handle('lan:discoverStart', () => lan.discoverStart());
ipcMain.handle('lan:discoverStop', () => lan.discoverStop());
ipcMain.handle('lan:join', async (_e, opts) => {
  try { return await lan.join(opts || {}); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
ipcMain.handle('lan:send', (_e, obj) => lan.send(obj));
ipcMain.handle('lan:leave', () => lan.leave());

app.whenReady().then(async () => {
  protocol.handle('pkr', (req) => {
    try {
      const u = new URL(req.url);
      let p = decodeURIComponent(u.pathname);
      if (!p || p === '/') p = '/index.html';
      const file = path.normalize(path.join(APP_DIR, p));
      if (!file.startsWith(APP_DIR)) return new Response('forbidden', { status: 403 });
      if (!fs.existsSync(file)) return new Response('not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    } catch (e) {
      return new Response('error ' + e.message, { status: 500 });
    }
  });

  const exePath = launchedExePath();
  updateLog(`startup v${VERSION} exe=${exePath} packaged=${app.isPackaged}${FLAGS.test ? ' test' : ''}${FLAGS.updateOnly ? ' update-only' : ''}${FLAGS.updatedFrom ? ' updatedFrom=' + FLAGS.updatedFrom : ''}`);
  if (FLAGS.updatedFrom) updateLog(`started after update to v${FLAGS.updatedFrom} (running v${VERSION})`);

  // next start: remove stale <exe>.old and older cache/updates/<ver> dirs (best effort)
  if (app.isPackaged) {
    const cl = updater.cleanup({ exePath, cacheUpdatesDir: UPDATE_DIR, log: updateLog });
    if (cl.oldError) setTimeout(() => updater.cleanup({ exePath, cacheUpdatesDir: UPDATE_DIR, log: updateLog }), 3000);
  }

  // a process running from cache/updates/<ver>/ completes a staged in-place install at startup
  if (app.isPackaged && updater.isPathInside(exePath, UPDATE_DIR)) {
    try {
      const comp = await updater.completeStagedInstall({ cacheUpdatesDir: UPDATE_DIR, runningExePath: exePath, log: updateLog });
      if (comp && comp.applied) updateLog(`staged install applied: v${comp.version} now at ${comp.target}`);
      else if (comp && comp.reason && comp.reason !== 'no-staged-install') updateLog(`staged install not applied (${comp.reason}${comp.code ? ': ' + comp.code : ''})`);
    } catch (e) {
      updateLog('staged install error: ' + failMessage(e));
    }
  }

  if (FLAGS.updateOnly) {
    const res = await runUpdate('update-only');
    const code = updater.exitCodeFor(res);
    updateLog(`update-only result: ${res.status}${res.version ? ' v' + res.version : ''}${res.error ? ' (' + res.error + ')' : ''} exit=${code}`);
    app.exit(code);
    return;
  }

  // verified cached newer exe (read-only fallback / interrupted past update): switch before the window
  if (app.isPackaged && AUTO_UPDATE_ALLOWED) {
    let switched = false;
    try { switched = await startupCacheFallback(); } catch (e) { updateLog('cached fallback check failed: ' + failMessage(e)); }
    if (switched) return;
  }

  createWindow();
  if (FLAGS.test) logLine('test flags ' + JSON.stringify(FLAGS));
  scheduleAutoUpdate();
});

app.on('window-all-closed', () => { app.quit(); });
app.on('before-quit', () => {
  try { lan.stopAll(); } catch (_) {}
  logLine('quit');
});
