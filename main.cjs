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

// ---- CLI flags (test harness) -------------------------------------------------
function argValue(name, def = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  return def;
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
};

// ---- State dir: Documents\My Games\PKR ----------------------------------------
// --state-dir lets parallel test runs use an isolated directory.
const STATE_DIR = FLAGS.stateDir ? path.resolve(FLAGS.stateDir) : path.join(app.getPath('documents'), 'My Games', 'PKR');
for (const sub of ['config', 'saves', 'logs', 'cache']) {
  fs.mkdirSync(path.join(STATE_DIR, sub), { recursive: true });
}
const LOG_FILE = path.join(STATE_DIR, 'logs', 'pkr.log');
function logLine(msg) {
  try { fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`); } catch (_) {}
}
process.on('uncaughtException', (e) => logLine('uncaughtException: ' + (e && e.stack || e)));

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

app.whenReady().then(() => {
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
  createWindow();
  if (FLAGS.test) logLine('test flags ' + JSON.stringify(FLAGS));
});

app.on('window-all-closed', () => { app.quit(); });
app.on('before-quit', () => {
  try { lan.stopAll(); } catch (_) {}
  logLine('quit');
});
