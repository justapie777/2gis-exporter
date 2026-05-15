const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const { URL, pathToFileURL } = require('url');

/**
 * Main process: split between UI shell and capture/decode data plane.
 * Region comments mark UI shell vs data pipeline. Avoid parallel edits on the same hunk.
 * @see docs/AGENT_TRACKS.md
 */

/** One app instance: avoids second EXE holding 8766 and breaking the capture proxy. */
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// --- UI shell: primary BrowserWindow ---
let mainWindow;

// --- Data pipeline: in-memory captures & local proxy ---
let captureStore = [];
let captureIdCounter = 1;
const CAPTURE_FULL_2GIS = process.env.CAPTURE_FULL_2GIS !== '0';
/** Per proxy lifecycle: raw .bin + .meta.json + requests.ndjson for offline analysis. */
let rawTileDumpSessionDir = null;
let proxyServer = null;
/** In-flight upstream HTTPS requests so we can abort them on shutdown (no lingering handles). */
const activeProxyUpstream = new Set();
/** Set after proxy listens (dynamic port avoids EADDRINUSE from zombies / second process). */
let activeProxyPort = null;
let captureRedirectSession = null;
let captureMode = process.env.DGIS_CAPTURE_MODE === 'local' ? 'local' : 'site';
let siteDebuggerWebContents = null;
const siteDebuggerRequests = new Map();

/** Windows: frameless + in-page title & menu bar (mockup). Other OS: native frame + menu. */
const USE_CUSTOM_CHROME = process.platform === 'win32';

let appMenu = null;

// The original 2GIS site may serve map assets through ddos-guard cert chains that Electron
// rejects on some machines. This app is a dedicated capture shell, so allow those assets to load.
app.commandLine.appendSwitch('ignore-certificate-errors');

// --- UI shell: application menu ---
function buildAppMenu() {
  const dev = isDev();
  const viewItems = [
    { role: 'reload', label: 'Reload' },
    { role: 'forceReload', label: 'Force reload' },
    {
      label: 'Hard reset cache',
      click(_item, focusedWindow) {
        if (focusedWindow && !focusedWindow.isDestroyed()) {
          hardResetWebContentsSession(focusedWindow.webContents).catch((err) =>
            console.error('Hard reset cache failed:', err),
          );
        }
      },
    },
  ];
  if (dev) {
    viewItems.push({ role: 'toggleDevTools', label: 'Toggle developer tools' });
  }
  const captureItems = [
    {
      label: 'Open local API capture',
      click() {
        captureMode = 'local';
        loadCurrentCaptureMode();
      },
    },
    {
      label: 'Open original 2GIS site',
      click() {
        captureMode = 'site';
        loadCurrentCaptureMode();
      },
    },
    { type: 'separator' },
    {
      label: 'Clear captures',
      click() {
        clearCaptureStore();
      },
    },
    {
      label: 'Save captures…',
      click(_item, focusedWindow) {
        saveCapturesFromWindow(focusedWindow || mainWindow).catch((err) =>
          console.error('Save captures failed:', err),
        );
      },
    },
  ];
  return Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [{ role: 'quit', label: 'Exit' }],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize', label: 'Minimize' },
        { type: 'separator' },
        { role: 'close', label: 'Close' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: '2GIS for developers',
          click: () => shell.openExternal('https://dev.2gis.com/'),
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Undo' },
        { role: 'redo', label: 'Redo' },
        { type: 'separator' },
        { role: 'cut', label: 'Cut' },
        { role: 'copy', label: 'Copy' },
        { role: 'paste', label: 'Paste' },
        { role: 'selectAll', label: 'Select all' },
      ],
    },
    {
      label: 'View',
      submenu: viewItems,
    },
    {
      label: 'Capture',
      submenu: captureItems,
    },
  ]);
}

const BUILD_VERSION =
  process.env.BUILD_VERSION && /^\d+$/.test(process.env.BUILD_VERSION)
    ? Number(process.env.BUILD_VERSION)
    : Date.now();

function isDev() {
  return !app.isPackaged || process.env.NODE_ENV === 'development';
}

function isAllowed2gisHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === '2gis.com' ||
    host.endsWith('.2gis.com') ||
    host === '2gis.ru' ||
    host.endsWith('.2gis.ru') ||
    host === 'urbi.ae' ||
    host.endsWith('.urbi.ae')
  );
}

function defaultOriginal2gisUrl() {
  return process.env.DGIS_SITE_URL || 'https://2gis.ru/chelyabinsk?m=61.392198%2C55.16923%2F18';
}

function allowedCorsOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return null;
  try {
    const parsed = new URL(origin);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && isAllowed2gisHost(parsed.hostname)) {
      return parsed.origin;
    }
  } catch (_) {
    /* ignore */
  }
  return null;
}

function withProxyCorsHeaders(headers, req) {
  const out = { ...headers };
  delete out['set-cookie'];
  delete out['set-cookie2'];
  const origin = allowedCorsOrigin(req.headers.origin);
  if (origin) {
    out['access-control-allow-origin'] = origin;
    out['access-control-allow-credentials'] = 'true';
    out['access-control-allow-methods'] = 'GET,POST,OPTIONS';
    out['access-control-allow-headers'] =
      req.headers['access-control-request-headers'] || 'content-type,range,x-requested-with';
    out['access-control-expose-headers'] = 'content-length,content-type,content-encoding,etag,last-modified';
    out.vary = out.vary ? `${out.vary}, Origin` : 'Origin';
  }
  return out;
}

app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  try {
    const parsed = new URL(url);
    if (isAllowed2gisHost(parsed.hostname)) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch (_) {
    /* fall through */
  }
  callback(false);
});

// --- Shared: mapgl-capture root (UI loads HTML here; decode scripts run from here) ---
function mapglCaptureRoot() {
  return path.join(__dirname, '..', 'tools', 'mapgl-capture');
}

function indexHtmlPath() {
  return path.join(mapglCaptureRoot(), 'index.html');
}

function viewerHtmlPath() {
  return path.join(mapglCaptureRoot(), 'viewer.html');
}

function localCaptureUrl() {
  return `${pathToFileURL(indexHtmlPath()).href}?v=${encodeURIComponent(BUILD_VERSION)}&t=${Date.now()}`;
}

function localViewerUrl() {
  return `${pathToFileURL(viewerHtmlPath()).href}?v=${encodeURIComponent(BUILD_VERSION)}&t=${Date.now()}`;
}

function loadCurrentCaptureMode() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (captureMode === 'site') {
    const target = defaultOriginal2gisUrl();
    console.log('Loading original 2GIS site:', target);
    installSiteDebuggerCapture(mainWindow.webContents);
    mainWindow.loadURL(target);
    return;
  }
  uninstallSiteDebuggerCapture();
  const indexPath = indexHtmlPath();
  console.log('Loading index.html from:', indexPath);
  mainWindow.loadURL(localCaptureUrl());
}

function install2gisCertificatePolicy(session) {
  if (!session || typeof session.setCertificateVerifyProc !== 'function') return;
  session.setCertificateVerifyProc((request, callback) => {
    if (isAllowed2gisHost(request.hostname)) {
      callback(0);
      return;
    }
    callback(-3);
  });
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readSettings() {
  try {
    const file = settingsPath();
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('Failed to read settings:', err && err.message ? err.message : err);
    return {};
  }
}

function writeSettings(next) {
  const file = settingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

function getSavedApiKey() {
  const settings = readSettings();
  return typeof settings.mapglApiKey === 'string' ? settings.mapglApiKey : '';
}

function setSavedApiKey(value) {
  const settings = readSettings();
  const apiKey = typeof value === 'string' ? value.trim() : '';
  if (apiKey) settings.mapglApiKey = apiKey;
  else delete settings.mapglApiKey;
  writeSettings(settings);
  return apiKey;
}

// --- Data pipeline: subprocess helpers, raster, full decode pipeline ---
function decodeNodeEnv(extraEnv = {}) {
  const existing = process.env.NODE_OPTIONS || '';
  const heapFlag = '--max-old-space-size=8192';
  const nodeOptions = existing.includes('--max-old-space-size')
    ? existing
    : `${existing} ${heapFlag}`.trim();
  return { NODE_OPTIONS: nodeOptions, ...extraEnv };
}

function runNodeScript(scriptPath, args, cwd, extraEnv = {}) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: cwd || path.dirname(scriptPath),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extraEnv },
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stderr = (result.stderr || '').trim();
  const stdout = (result.stdout || '').trim();
  if (stdout) console.log(stdout);
  if (stderr) console.error(stderr);
  return result;
}

function runNodeScriptAsync(scriptPath, args, cwd, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: cwd || path.dirname(scriptPath),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extraEnv },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      resolve({ status: 1, stdout, stderr: `${stderr}\n${error.message}`.trim(), error });
    });
    child.on('close', (status) => {
      const out = stdout.trim();
      const err = stderr.trim();
      if (out) console.log(out);
      if (err) console.error(err);
      resolve({ status: status == null ? 1 : status, stdout: out, stderr: err });
    });
  });
}

function emitDecodeProgress(sender, payload) {
  if (!sender || sender.isDestroyed()) return;
  sender.send('decode-progress', {
    timestamp: new Date().toISOString(),
    ...payload,
  });
}

function resolveDecodedDirInput(input) {
  const root = mapglCaptureRoot();
  const decodedRoot = path.resolve(root, 'decoded');
  let raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('Decoded folder path is empty');
  if (raw.startsWith('file:')) {
    raw = new URL(raw).pathname;
    if (process.platform === 'win32' && raw.startsWith('/')) raw = raw.slice(1);
    raw = decodeURIComponent(raw);
  }
  const resolved = path.resolve(path.isAbsolute(raw) ? raw : path.join(root, raw));
  if (resolved !== decodedRoot && !resolved.startsWith(`${decodedRoot}${path.sep}`)) {
    throw new Error(`Decoded folder must be inside ${decodedRoot}`);
  }
  return resolved;
}

function runRasterUnderlay(decodedDirInput) {
  const root = mapglCaptureRoot();
  const decodedDir = resolveDecodedDirInput(decodedDirInput);
  const captureRasterUnderlay = path.join(root, 'capture-raster-underlay.js');
  if (!fs.existsSync(captureRasterUnderlay)) {
    throw new Error(`Raster underlay script missing: ${captureRasterUnderlay}`);
  }
  const savedApiKey = getSavedApiKey();
  if (!savedApiKey) {
    throw new Error('No saved MapGL API key for raster underlay');
  }
  const result = runNodeScript(captureRasterUnderlay, [decodedDir], root, {
    DGIS_RASTER_KEY: savedApiKey,
  });
  if (result.status !== 0) {
    throw new Error(`capture-raster-underlay.js failed with exit ${result.status}`);
  }
  return {
    decodedDir,
    rasterUnderlay: fs.existsSync(path.join(decodedDir, 'raster-underlay', 'manifest.json')),
  };
}

async function runRasterUnderlayAsync(decodedDirInput) {
  const root = mapglCaptureRoot();
  const decodedDir = resolveDecodedDirInput(decodedDirInput);
  const captureRasterUnderlay = path.join(root, 'capture-raster-underlay.js');
  if (!fs.existsSync(captureRasterUnderlay)) {
    throw new Error(`Raster underlay script missing: ${captureRasterUnderlay}`);
  }
  const savedApiKey = getSavedApiKey();
  if (!savedApiKey) {
    throw new Error('No saved MapGL API key for raster underlay');
  }
  const result = await runNodeScriptAsync(captureRasterUnderlay, [decodedDir], root, {
    DGIS_RASTER_KEY: savedApiKey,
  });
  if (result.status !== 0) {
    throw new Error(`capture-raster-underlay.js failed with exit ${result.status}`);
  }
  return {
    decodedDir,
    rasterUnderlay: fs.existsSync(path.join(decodedDir, 'raster-underlay', 'manifest.json')),
  };
}

/**
 * Full decode: capture JSON → decode-captures.js → decode-rofl-streams.js (Blender-ready rofl-*.geojson).
 */
function runDecodePipeline(captureJsonPath) {
  const root = mapglCaptureRoot();
  const decodeCaptures = path.join(root, 'decode-captures.js');
  const decodeRofl = path.join(root, 'decode-rofl-streams.js');
  const extractTrafficLanes = path.join(root, 'extract-traffic-lanes.js');
  const extractModels = path.join(root, 'extract-2gis-model-assets.js');

  if (!fs.existsSync(decodeCaptures)) {
    throw new Error(`Decoder script missing: ${decodeCaptures}`);
  }

  const r1 = runNodeScript(decodeCaptures, [captureJsonPath], root);
  if (r1.status !== 0) {
    throw new Error(`decode-captures.js failed with exit ${r1.status}`);
  }

  const captureName = path.basename(captureJsonPath, '.json');
  const decodedDir = path.join(root, 'decoded', captureName);
  if (!fs.existsSync(path.join(decodedDir, 'summary.json'))) {
    throw new Error(`Decode output missing summary.json in ${decodedDir}`);
  }

  if (!fs.existsSync(decodeRofl)) {
    console.warn('decode-rofl-streams.js not found, skipping ROFL classification');
    return { decodedDir, rofl: false };
  }

  const r2 = runNodeScript(decodeRofl, [decodedDir], root, decodeNodeEnv());
  if (r2.status !== 0) {
    throw new Error(`decode-rofl-streams.js failed with exit ${r2.status}`);
  }

  if (fs.existsSync(extractTrafficLanes)) {
    const laneResult = runNodeScript(extractTrafficLanes, [decodedDir], root);
    if (laneResult.status !== 0) {
      throw new Error(`extract-traffic-lanes.js failed with exit ${laneResult.status}`);
    }
  }

  if (!fs.existsSync(extractModels)) {
    console.warn('extract-2gis-model-assets.js not found, skipping model asset extraction');
    return { decodedDir, rofl: true, models: false };
  }

  const r3 = runNodeScript(extractModels, [decodedDir], root);
  if (r3.status !== 0) {
    throw new Error(`extract-2gis-model-assets.js failed with exit ${r3.status}`);
  }

  return { decodedDir, rofl: true, models: true, rasterUnderlay: false };
}

async function runDecodePipelineAsync(captureJsonPath, sender) {
  const root = mapglCaptureRoot();
  const decodeCaptures = path.join(root, 'decode-captures.js');
  const decodeRofl = path.join(root, 'decode-rofl-streams.js');
  const extractTrafficLanes = path.join(root, 'extract-traffic-lanes.js');
  const extractModels = path.join(root, 'extract-2gis-model-assets.js');
  const steps = [
    { id: 'decode-captures', label: 'Reading capture JSON', weight: 18 },
    { id: 'decode-rofl', label: 'Decoding ROFL vector tiles', weight: 42 },
    { id: 'traffic-lanes', label: 'Deriving traffic lines', weight: 12 },
    { id: 'models', label: 'Resolving 2GIS models', weight: 28 },
  ];
  const totalWeight = steps.reduce((sum, step) => sum + step.weight, 0);
  let completedWeight = 0;
  const startStep = (step) => {
    emitDecodeProgress(sender, {
      status: 'running',
      stage: step.id,
      label: step.label,
      percent: Math.round((completedWeight / totalWeight) * 100),
      steps,
    });
  };
  const finishStep = (step, detail) => {
    completedWeight += step.weight;
    emitDecodeProgress(sender, {
      status: 'running',
      stage: step.id,
      label: detail || `${step.label} done`,
      percent: Math.round((completedWeight / totalWeight) * 100),
      steps,
    });
  };

  emitDecodeProgress(sender, {
    status: 'starting',
    stage: 'start',
    label: 'Preparing decode pipeline',
    percent: 0,
    steps,
  });

  if (!fs.existsSync(decodeCaptures)) {
    throw new Error(`Decoder script missing: ${decodeCaptures}`);
  }

  startStep(steps[0]);
  const r1 = await runNodeScriptAsync(decodeCaptures, [captureJsonPath], root);
  if (r1.status !== 0) {
    throw new Error(`decode-captures.js failed with exit ${r1.status}`);
  }
  finishStep(steps[0]);

  const captureName = path.basename(captureJsonPath, '.json');
  const decodedDir = path.join(root, 'decoded', captureName);
  if (!fs.existsSync(path.join(decodedDir, 'summary.json'))) {
    throw new Error(`Decode output missing summary.json in ${decodedDir}`);
  }

  if (!fs.existsSync(decodeRofl)) {
    emitDecodeProgress(sender, {
      status: 'completed',
      stage: 'done',
      label: 'Decoded without ROFL pass',
      percent: 100,
      decodedDir,
      steps,
    });
    return { decodedDir, rofl: false };
  }

  startStep(steps[1]);
  const r2 = await runNodeScriptAsync(decodeRofl, [decodedDir], root, decodeNodeEnv());
  if (r2.status !== 0) {
    throw new Error(`decode-rofl-streams.js failed with exit ${r2.status}`);
  }
  finishStep(steps[1], (r2.stdout || '').split('\n').filter(Boolean).slice(-1)[0]);

  if (fs.existsSync(extractTrafficLanes)) {
    startStep(steps[2]);
    const laneResult = await runNodeScriptAsync(extractTrafficLanes, [decodedDir], root);
    if (laneResult.status !== 0) {
      throw new Error(`extract-traffic-lanes.js failed with exit ${laneResult.status}`);
    }
    finishStep(steps[2], (laneResult.stdout || '').split('\n').filter(Boolean)[0]);
  } else {
    finishStep(steps[2], 'Traffic lines skipped');
  }

  if (!fs.existsSync(extractModels)) {
    emitDecodeProgress(sender, {
      status: 'completed',
      stage: 'done',
      label: 'Decoded without model extraction',
      percent: 100,
      decodedDir,
      steps,
    });
    return { decodedDir, rofl: true, models: false };
  }

  startStep(steps[3]);
  const r3 = await runNodeScriptAsync(extractModels, [decodedDir], root);
  if (r3.status !== 0) {
    throw new Error(`extract-2gis-model-assets.js failed with exit ${r3.status}`);
  }
  finishStep(steps[3], (r3.stdout || '').split('\n').filter(Boolean).slice(-1)[0]);

  emitDecodeProgress(sender, {
    status: 'completed',
    stage: 'done',
    label: 'Decode pipeline complete',
    percent: 100,
    decodedDir,
    steps,
  });
  return { decodedDir, rofl: true, models: true, rasterUnderlay: false };
}

/** HTTP cache + SW + Cache Storage + shader; keeps localStorage (e.g. API key). */
const HARD_RESET_STORAGES = [
  'appcache',
  'filesystem',
  'indexdb',
  'shadercache',
  'websql',
  'serviceworkers',
  'cachestorage',
];

// --- UI shell: clear web caches for MapGL (keeps localStorage e.g. API key) ---
async function hardResetWebContentsSession(wc) {
  if (!wc || wc.isDestroyed()) return;
  const ses = wc.session;
  await ses.clearCache();
  await ses.clearStorageData({ storages: HARD_RESET_STORAGES });
  try {
    if (typeof ses.clearCodeCaches === 'function') {
      await ses.clearCodeCaches({});
    }
  } catch (_) {
    /* optional in older Electron */
  }
  if (!wc.isDestroyed()) {
    wc.reloadIgnoringCache();
  }
}

// --- UI shell: BrowserWindow, session, load capture page ---
function createWindow() {
  const dev = isDev();
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1200,
    minHeight: 800,
    frame: !USE_CUSTOM_CHROME,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false,
      devTools: dev,
      partition: dev ? 'persist:2gis-capture-dev' : 'persist:2gis-capture',
    },
    icon: fs.existsSync(path.join(__dirname, '..', 'build', 'icon.png'))
      ? path.join(__dirname, '..', 'build', 'icon.png')
      : undefined,
    title: dev ? `2GIS Capture (dev) ${BUILD_VERSION}` : '2GIS Capture',
    backgroundColor: '#2d3436',
    titleBarStyle: USE_CUSTOM_CHROME ? 'default' : process.platform === 'darwin' ? 'hiddenInset' : 'default',
    show: false,
  });

  const session = mainWindow.webContents.session;
  install2gisCertificatePolicy(session);
  installCaptureRedirect(session);
  let sessionReady = Promise.resolve();
  if (dev) {
    sessionReady = Promise.all([
      session.clearCache().then(() => console.log('Session cache cleared (dev)')),
      session.clearStorageData({
        storages: [
          'appcache',
          'filesystem',
          'indexdb',
          'localstorage',
          'shadercache',
          'websql',
          'serviceworkers',
          'cachestorage',
        ],
      }).then(() => console.log('Session storage cleared (dev)')),
    ]).catch((err) => console.error('Session reset failed (dev):', err));
  }

  console.log('Packaged:', app.isPackaged, 'Dev:', dev, 'Build:', BUILD_VERSION);

  sessionReady.finally(() => loadCurrentCaptureMode());

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (dev && captureMode === 'local') {
      setTimeout(() => {
        mainWindow.webContents.reloadIgnoringCache();
        console.log('Forced reload with cache bypass (dev)');
      }, 800);
    }
  });

  if (dev && captureMode === 'local') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('before-quit', () => {
  uninstallSiteDebuggerCapture();
  uninstallCaptureRedirect();
  stopProxy();
});

// --- IPC: handlers split by domain in docs/AGENT_TRACKS.md ---
ipcMain.handle('window-control', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !USE_CUSTOM_CHROME) return { ok: false };
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  } else if (action === 'close') win.close();
  else return { ok: false };
  return { ok: true };
});

ipcMain.handle('menu-popup', (event, payload) => {
  const { menuLabel, x, y } = payload || {};
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appMenu || typeof menuLabel !== 'string') return { ok: false };
  const item = appMenu.items.find((i) => i.label === menuLabel);
  if (!item || !item.submenu) return { ok: false };
  item.submenu.popup({
    window: win,
    x: Math.max(0, Math.floor(Number(x) || 0)),
    y: Math.max(0, Math.floor(Number(y) || 0)),
  });
  return { ok: true };
});

ipcMain.handle('hard-reset-session', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { ok: false, error: 'no window' };
  try {
    await hardResetWebContentsSession(win.webContents);
    return { ok: true };
  } catch (err) {
    console.error('hard-reset-session:', err);
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('dialog-pick-json', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { ok: false, error: 'no window' };
  const r = await dialog.showOpenDialog(win, {
    title: 'Файл захвата (mapgl-captures .json)',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
  return { ok: true, path: r.filePaths[0] };
});

ipcMain.handle('dialog-pick-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { ok: false, error: 'no window' };
  const r = await dialog.showOpenDialog(win, {
    title: 'Папка с декодированными слоями',
    properties: ['openDirectory'],
  });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
  return { ok: true, path: r.filePaths[0] };
});

ipcMain.handle('path-to-file-url', (_event, absPath) => {
  if (typeof absPath !== 'string' || !absPath.trim()) return { ok: false, error: 'empty path' };
  try {
    return { ok: true, href: pathToFileURL(absPath.trim()).href };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('settings-get-api-key', () => ({ ok: true, apiKey: getSavedApiKey() }));

ipcMain.handle('settings-set-api-key', (_event, apiKey) => {
  try {
    return { ok: true, apiKey: setSavedApiKey(apiKey) };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('decode-capture-json', async (event, payload) => {
  const p = payload && payload.path;
  if (typeof p !== 'string' || !p.trim() || !fs.existsSync(p)) {
    return { ok: false, error: 'Файл не найден' };
  }
  try {
    const out = await runDecodePipelineAsync(p.trim(), event.sender);
    return { ok: true, decodedDir: out.decodedDir, rofl: Boolean(out.rofl) };
  } catch (err) {
    emitDecodeProgress(event.sender, {
      status: 'error',
      stage: 'error',
      label: err.message || String(err),
      percent: 100,
    });
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('generate-raster-underlay', async (_event, payload) => {
  const p = payload && payload.decodedDir;
  try {
    const out = await runRasterUnderlayAsync(p);
    return { ok: true, decodedDir: out.decodedDir, rasterUnderlay: out.rasterUnderlay };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

app.whenReady().then(async () => {
  appMenu = buildAppMenu();
  if (USE_CUSTOM_CHROME) {
    Menu.setApplicationMenu(null);
  } else {
    Menu.setApplicationMenu(appMenu);
  }

  if (isDev()) {
    const session = require('electron').session;
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({
      storages: [
        'appcache',
        'filesystem',
        'indexdb',
        'localstorage',
        'shadercache',
        'websql',
        'serviceworkers',
        'cachestorage',
      ],
    });
    console.log('Default session cache cleared (dev)');
  }

  try {
    await startProxy();
  } catch (err) {
    console.error('Failed to start MapGL capture proxy:', err);
  }
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// --- Data pipeline: HTTP capture proxy & webRequest redirect ---
function startProxy() {
  return new Promise((resolve, reject) => {
    stopProxy();

    const srv = http.createServer((req, res) => {
      const addr = srv.address();
      const localPort =
        addr && typeof addr === 'object' && typeof addr.port === 'number' ? addr.port : 0;
      const localUrl = new URL(req.url, `http://127.0.0.1:${localPort || 8766}`);

      const rawTarget = req.headers['x-dgis-proxy-target'];
      const headerTargetStr = Array.isArray(rawTarget) ? rawTarget[0] : rawTarget;
      const queryTargetStr = localUrl.searchParams.get('target');
      const targetStr = headerTargetStr || queryTargetStr;

      let canonicalUrl;
      let upstreamHostname;
      let upstreamPath;
      let upstreamHostHeader;

      if (targetStr) {
        try {
          canonicalUrl = new URL(targetStr);
        } catch {
          if (!res.headersSent) {
            res.writeHead(400);
            res.end('Bad X-DGIS-Proxy-Target');
          }
          return;
        }
        const h = canonicalUrl.hostname;
        if (canonicalUrl.protocol !== 'https:' || !isAllowed2gisHost(h)) {
          if (!res.headersSent) {
            res.writeHead(403);
            res.end('Forbidden proxy target');
          }
          return;
        }
        upstreamHostname = canonicalUrl.hostname;
        upstreamPath = `${canonicalUrl.pathname}${canonicalUrl.search}`;
        upstreamHostHeader = canonicalUrl.host;
      } else {
        upstreamHostname = 'mapgl.2gis.com';
        upstreamPath = `${localUrl.pathname}${localUrl.search}`;
        upstreamHostHeader = 'mapgl.2gis.com';
        canonicalUrl = new URL(upstreamPath, 'https://mapgl.2gis.com/');
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, withProxyCorsHeaders({}, req));
        res.end();
        return;
      }

      const forwardHeaders = { ...req.headers };
      delete forwardHeaders['x-dgis-proxy-target'];
      delete forwardHeaders['X-DGIS-Proxy-Target'];
      delete forwardHeaders.origin;
      forwardHeaders.host = upstreamHostHeader;

      const options = {
        hostname: upstreamHostname,
        path: upstreamPath,
        method: req.method,
        headers: forwardHeaders,
        rejectUnauthorized: !isAllowed2gisHost(upstreamHostname),
      };

      const proxyReq = https.request(options, (proxyRes) => {
        if (shouldCapture(canonicalUrl) || shouldCaptureAuxiliaryTileXhr(canonicalUrl)) {
          captureResponse(canonicalUrl, req.method, proxyRes);
        }

        res.writeHead(proxyRes.statusCode, withProxyCorsHeaders(proxyRes.headers, req));
        proxyRes.pipe(res);
      });

      activeProxyUpstream.add(proxyReq);
      const detachUpstream = () => {
        activeProxyUpstream.delete(proxyReq);
      };
      proxyReq.on('close', detachUpstream);
      proxyReq.on('error', (error) => {
        detachUpstream();
        console.error('Proxy error:', error);
        if (!res.headersSent) {
          try {
            res.writeHead(500);
            res.end('Proxy error');
          } catch (_) {
            /* ignore */
          }
        }
      });

      req.pipe(proxyReq);
    });

    srv.on('error', (err) => {
      console.error('Proxy server error:', err.message);
      reject(err);
    });

    srv.listen(0, '127.0.0.1', () => {
      proxyServer = srv;
      const a = srv.address();
      activeProxyPort = a && typeof a === 'object' ? a.port : null;
      console.log(`Proxy server running on http://127.0.0.1:${activeProxyPort}`);
      resolve();
    });
  });
}

function resetRawTileDumpSessionDir() {
  rawTileDumpSessionDir = null;
}

function ensureRawTileDumpSessionDir() {
  if (rawTileDumpSessionDir) return rawTileDumpSessionDir;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  rawTileDumpSessionDir = path.join(app.getPath('userData'), 'tile-raw-dumps', `session-${stamp}`);
  fs.mkdirSync(rawTileDumpSessionDir, { recursive: true });
  console.log(`Raw tile dump dir: ${rawTileDumpSessionDir}`);
  return rawTileDumpSessionDir;
}

function persistRawCaptureArtifact(url, method, response, rawBuf, capture) {
  try {
    const dir = ensureRawTileDumpSessionDir();
    const fname = `${String(capture.id).padStart(8, '0')}-${capture.kind}`;
    fs.writeFileSync(path.join(dir, `${fname}.bin`), rawBuf);
    const meta = {
      id: capture.id,
      kind: capture.kind,
      method,
      status: capture.status,
      contentType: capture.contentType,
      byteLength: capture.byteLength,
      tileSet: capture.tileSet,
      timestamp: capture.timestamp,
      url: capture.url,
    };
    fs.writeFileSync(path.join(dir, `${fname}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`);
    fs.appendFileSync(
      path.join(dir, 'requests.ndjson'),
      `${JSON.stringify({ ...meta, dumpBin: `${fname}.bin` })}\n`,
    );
  } catch (err) {
    console.error('persistRawCaptureArtifact:', err && err.message ? err.message : err);
  }
}

function stopProxy() {
  for (const proxyReq of activeProxyUpstream) {
    try {
      proxyReq.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  activeProxyUpstream.clear();

  const srv = proxyServer;
  if (!srv) return;
  proxyServer = null;
  activeProxyPort = null;

  try {
    if (typeof srv.closeAllConnections === 'function') {
      srv.closeAllConnections();
    }
  } catch (_) {
    /* ignore */
  }

  try {
    srv.close(() => {});
  } catch (_) {
    /* ignore */
  }
}

/** Only vector metatile JSON — not GLB/other assets under /metafiles/ (proxies must not hijack those). */
function shouldConsiderCaptureRedirect(details) {
  const rawUrl = typeof details === 'string' ? details : details.url;
  let url;
  try {
    url = new URL(rawUrl);
  } catch (_) {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname;
  if (!isAllowed2gisHost(host)) return false;
  if (shouldCapture(url)) return true;
  const rt = String((details && details.resourceType) || '').toLowerCase();
  if ((rt === 'xhr' || rt === 'xmlhttprequest' || rt === 'fetch') && shouldCaptureAuxiliaryTileXhr(url))
    return true;
  return false;
}

function installCaptureRedirect(session) {
  if (!session || captureRedirectSession === session) return;
  uninstallCaptureRedirect();
  captureRedirectSession = session;
  session.webRequest.onBeforeRequest(
    {
      urls: [
        'https://*.2gis.com/*',
        'https://2gis.com/*',
        'https://*.2gis.ru/*',
        'https://2gis.ru/*',
        'https://*.urbi.ae/*',
        'https://urbi.ae/*',
      ],
    },
    (details, callback) => {
      if (captureMode === 'site') {
        callback({});
        return;
      }
      if (!activeProxyPort || !shouldConsiderCaptureRedirect(details)) {
        callback({});
        return;
      }
      const redirectURL =
        `http://127.0.0.1:${activeProxyPort}/__dgis_capture__?target=${encodeURIComponent(details.url)}`;
      callback({ redirectURL });
    },
  );
}

function uninstallCaptureRedirect() {
  if (!captureRedirectSession) return;
  try {
    captureRedirectSession.webRequest.onBeforeRequest(null);
  } catch (_) {
    /* ignore */
  }
  captureRedirectSession = null;
}

function isMetatileJsonPath(pathname) {
  return /\/metafiles\/.+\/metatile\.json$/i.test(pathname);
}

function pathLooksLikeVt(pathname) {
  return /\/vt(?:[/?#]|$)/.test(pathname);
}

function pathLooksLikeAld(pathname) {
  return /\/v2\/ald(?:[/?#]|$)/.test(pathname);
}

function is2gisTileHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    /^tile\d*\.maps\.2gis\.(?:com|ru)$/.test(host) ||
    /^tiles?\d*\./.test(host) ||
    (host.includes('tile') && isAllowed2gisHost(host))
  );
}

function pathLooksLikeMetafilesJson(pathname) {
  return /\/metafiles\/.+\.json(?:[/?#]|$)/i.test(pathname);
}

function pathLooksLikeMetafileAsset(pathname) {
  return /\/metafiles\/.+\.(?:bin|dat|glb|gltf|ktx2?|basis|webp|png|jpg|jpeg)(?:[/?#]|$)/i.test(pathname);
}

function pathLooksLikeModelAsset(url) {
  const p = String(url.pathname || '').toLowerCase();
  const host = String(url.hostname || '').toLowerCase();
  if (!isAllowed2gisHost(host) && host !== 'disk.2gis.com') return false;
  return (
    /(?:^|\/)(?:models?|model_assets?|objects?|meshes)(?:\/|$)/i.test(p) ||
    /\.(?:glb|gltf|ktx2?|basis)(?:[?#]|$)/i.test(p)
  );
}

function pathLooksLikeTraffic(url) {
  const host = String(url.hostname || '').toLowerCase();
  if (host !== 'jam.api.2gis.com') return false;
  const p = String(url.pathname || '').toLowerCase();
  return /\/tiles(?:[/?#]|$)/i.test(p) || /\/meta(?:[/?#]|$)/i.test(p);
}

function pathLooksLikeTerrain(url) {
  const text = `${url.pathname} ${url.search}`.toLowerCase();
  const tileSet = (url.searchParams.get('ts') || '').toLowerCase();
  return (
    tileSet === 'dem' ||
    tileSet === 'terrain' ||
    /(?:^|[/?#&=_-])(dem|terrain|elevation|heightmap|hillshade|relief)(?:$|[/?#&=_-])/.test(text)
  );
}

function isTileDataHost(url) {
  const host = String(url.hostname || '').toLowerCase();
  return isAllowed2gisHost(host) && (host.includes('tile') || host.includes('tiles') || host.includes('maps'));
}

function isMostlyPageAssetContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  return (
    ct.includes('text/html') ||
    ct.includes('text/css') ||
    ct.includes('javascript') ||
    ct.includes('font/') ||
    ct.includes('application/font') ||
    ct.includes('application/wasm')
  );
}

function isVectorTileLikeResponse(url, headers) {
  const pathname = String(url.pathname || '').toLowerCase();
  const contentType = getHeaderValue(headers, 'content-type').toLowerCase();
  if (!isTileDataHost(url)) return false;
  if (/\/metafiles\//i.test(pathname)) return false;
  if (pathLooksLikeTerrain(url) || pathLooksLikeTraffic(url)) return false;
  if (pathLooksLikeVt(pathname)) return true;
  if (url.searchParams.has('r')) return true;
  if (url.searchParams.has('x') && url.searchParams.has('y') && url.searchParams.has('z')) return true;
  if (/\/tiles?(?:[/?#]|$)/i.test(pathname)) return true;
  return (
    contentType.includes('application/octet-stream') ||
    contentType.includes('application/x-protobuf') ||
    contentType.includes('application/protobuf') ||
    contentType.includes('application/vnd.google.protobuf')
  );
}

/**
 * XHR/fetch tile-ish traffic not matched by /vt, /v2/ald, metatile.json, DEM.
 * Excludes fonts and /metafiles assets (e.g. .glb) so MapGL keeps working.
 */
function shouldCaptureAuxiliaryTileXhr(url) {
  const pathname = url.pathname || '';
  const p = pathname.toLowerCase();
  if (/\.glb(\?|$|#)/i.test(p)) return false;
  if (/\.(woff2?|ttf|otf)(\?|$|#)/i.test(p)) return false;
  if (/\/metafiles\//i.test(p) && !/metatile\.json$/i.test(p)) return false;
  const host = url.hostname.toLowerCase();
  if (host === 'jam.api.2gis.com') {
    if (/\/tiles(?:[/?#]|$)/i.test(p)) return true;
    if (/\/meta(?:[/?#]|$)/i.test(p)) return true;
  }
  if (isTileDataHost(url)) return true;
  if (/\/tiles(?:[/?#]|$)/i.test(p)) return true;
  return false;
}

function pathLooksLikeStyleOrMetadata(url) {
  const p = String(url.pathname || '').toLowerCase();
  const host = String(url.hostname || '').toLowerCase();
  if (!isAllowed2gisHost(host)) return false;
  if (/\/styles?(?:[/?#]|$)/i.test(p)) return true;
  if (/\/styles?\/.+\.json(?:[/?#]|$)/i.test(p)) return true;
  if (/\/mapgl\/styles?(?:[/?#]|$)/i.test(p)) return true;
  if (/\/assets\/(?:icons|models)\/.+\.(?:json|glb|gltf)(?:[/?#]|$)/i.test(p)) return true;
  return false;
}

function pathLooksLikeSiteTileData(url) {
  const p = String(url.pathname || '').toLowerCase();
  const host = String(url.hostname || '').toLowerCase();
  if (is2gisTileHost(host)) return true;
  if (/\/(?:tiles?|tile|vector|vectors|objects?|features?|layers?)(?:[/?#]|$)/i.test(p)) return true;
  if (/\/(?:3d|models?|objects?|instances?)(?:[/?#]|$)/i.test(p)) return true;
  return false;
}

function shouldCapture(url) {
  const pathname = url.pathname;
  return (
    pathLooksLikeTerrain(url) ||
    pathLooksLikeVt(pathname) ||
    pathLooksLikeAld(pathname) ||
    isMetatileJsonPath(pathname) ||
    pathLooksLikeMetafileAsset(pathname) ||
    pathLooksLikeTraffic(url) ||
    pathLooksLikeModelAsset(url) ||
    pathLooksLikeSiteTileData(url) ||
    pathLooksLikeStyleOrMetadata(url) ||
    (CAPTURE_FULL_2GIS && pathLooksLikeMetafilesJson(pathname))
  );
}

function normalizeHeaderValue(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (value == null) return '';
  return String(value);
}

function getHeaderValue(headers, name) {
  const target = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (String(key).toLowerCase() === target) return normalizeHeaderValue(value);
  }
  return '';
}

function encodeVtVarint(value) {
  const bytes = [];
  let next = Number(value) >>> 0;
  while (next > 127) {
    bytes.push((next & 0x7f) | 0x80);
    next >>>= 7;
  }
  bytes.push(next);
  return Buffer.from(bytes);
}

function encodeVtVarintField(fieldNumber, value) {
  return Buffer.concat([encodeVtVarint((fieldNumber << 3) | 0), encodeVtVarint(value)]);
}

function encodeVtBytesField(fieldNumber, body) {
  return Buffer.concat([encodeVtVarint((fieldNumber << 3) | 2), encodeVtVarint(body.length), body]);
}

function encodeVtRParam(x, y, z) {
  const tile = Buffer.concat([
    encodeVtVarintField(1, x),
    encodeVtVarintField(2, y),
    encodeVtVarintField(3, z),
  ]);
  return encodeVtBytesField(1, tile).toString('base64');
}

function collectCoverageTiles(coverage, radius = 3) {
  const byZoom = coverage && coverage.tiles_covering_region;
  if (!byZoom || typeof byZoom !== 'object') return [];
  const zooms = Object.keys(byZoom)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => b - a);
  const z = zooms[0];
  if (!Number.isFinite(z)) return [];
  const rows = byZoom[String(z)] || {};
  const tiles = [];
  for (const [xText, ranges] of Object.entries(rows)) {
    const x = Number(xText);
    if (!Number.isFinite(x) || !Array.isArray(ranges)) continue;
    for (let index = 0; index < ranges.length; index += 2) {
      const start = Number(ranges[index]);
      const end = Number(ranges[index + 1] == null ? ranges[index] : ranges[index + 1]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      for (let y = start; y <= end; y += 1) tiles.push({ x, y, z });
    }
  }
  if (!tiles.length) return [];
  const centerX = Math.round((Math.min(...tiles.map((tile) => tile.x)) + Math.max(...tiles.map((tile) => tile.x))) / 2);
  const centerY = Math.round((Math.min(...tiles.map((tile) => tile.y)) + Math.max(...tiles.map((tile) => tile.y))) / 2);
  return tiles.filter((tile) => Math.abs(tile.x - centerX) <= radius && Math.abs(tile.y - centerY) <= radius);
}

function collectBackfillVtTilesFromCaptures() {
  const seen = new Set();
  const tiles = [];
  for (const capture of captureStore) {
    if (capture.kind !== 'metatile') continue;
    try {
      const raw = Buffer.from(capture.data || '', 'base64');
      const body = decodePossiblyGzip(raw, capture.contentType || '');
      const metatile = JSON.parse(body.toString('utf8'));
      for (const tile of collectCoverageTiles(metatile.tileCoverage, 3)) {
        const key = `${tile.z}/${tile.x}/${tile.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        tiles.push(tile);
      }
    } catch (_) {
      /* malformed or empty metatile */
    }
  }
  return tiles.slice(0, 120);
}

function decodePossiblyGzip(buffer, contentType) {
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    return require('zlib').gunzipSync(buffer);
  }
  if (String(contentType || '').toLowerCase().includes('gzip')) {
    try {
      return require('zlib').gunzipSync(buffer);
    } catch (_) {
      return buffer;
    }
  }
  return buffer;
}

function requestBuffer(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = https.request(
      {
        hostname: target.hostname,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers,
        rejectUnauthorized: !isAllowed2gisHost(target.hostname),
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ statusCode: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function backfillSiteVectorTiles() {
  if (captureMode !== 'site') return { attempted: 0, added: 0 };
  const apiKey = getSavedApiKey() || '43b3c397-b615-4601-aea8-38ea025e3d37';
  if (!apiKey) return { attempted: 0, added: 0 };
  const existingR = new Set(
    captureStore
      .filter((capture) => capture.kind === 'vt')
      .map((capture) => {
        try {
          return new URL(capture.url).searchParams.get('r') || '';
        } catch (_) {
          return '';
        }
      })
      .filter(Boolean),
  );
  const candidates = collectBackfillVtTilesFromCaptures();
  let attempted = 0;
  let added = 0;
  const sessionId = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
  for (const tile of candidates) {
    const r = encodeVtRParam(tile.x, tile.y, tile.z);
    if (existingR.has(r)) continue;
    attempted += 1;
    const subdomain = Math.abs(tile.x + tile.y + tile.z) % 3;
    const url = new URL(`https://tile${subdomain}-sdk.maps.2gis.com/vt`);
    url.searchParams.set('r', r);
    url.searchParams.set('ts', 'vector_a');
    url.searchParams.set('key', apiKey);
    url.searchParams.set('appId', 'empty');
    url.searchParams.set('lang', 'ru');
    url.searchParams.set('s', sessionId);
    url.searchParams.set('dt', 'static,immersive_roads');
    try {
      const response = await requestBuffer(url.toString(), {
        accept: '*/*',
        referer: 'https://2gis.ru/',
        'user-agent': '2GIS Capture',
      });
      if (response.statusCode >= 200 && response.statusCode < 300 && response.body.length) {
        storeCapturedBuffer(url, 'GET', response.statusCode, response.headers, response.body);
        existingR.add(r);
        added += 1;
      }
    } catch (err) {
      console.warn('VT backfill failed:', err && err.message ? err.message : err);
    }
  }
  if (attempted || added) console.log(`VT backfill: attempted=${attempted}, added=${added}`);
  return { attempted, added };
}

function storeCapturedBuffer(url, method, statusCode, headers, rawBuf) {
  const capture = {
    id: captureIdCounter++,
    kind: getCaptureKind(url, headers),
    status: statusCode,
    byteLength: rawBuf.length,
    contentType: getHeaderValue(headers, 'content-type') || 'application/octet-stream',
    url: url.toString(),
    tileSet: url.searchParams.get('ts') || '',
    timestamp: new Date().toISOString(),
    data: rawBuf.toString('base64'),
  };

  persistRawCaptureArtifact(url, method, { statusCode, headers }, rawBuf, capture);

  captureStore.push(capture);

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('capture-added', capture);
  }
}

function captureResponse(url, method, response) {
  const chunks = [];
  let totalBytes = 0;

  response.on('data', (chunk) => {
    chunks.push(chunk);
    totalBytes += chunk.length;
  });

  response.on('end', () => {
    const rawBuf = Buffer.concat(chunks);
    storeCapturedBuffer(url, method, response.statusCode, response.headers, rawBuf);
  });
}

function getCaptureKind(url, headers = {}) {
  const pathname = url.pathname;
  if (pathLooksLikeTraffic(url)) {
    if (/\/meta(?:[/?#]|$)/i.test(pathname)) return 'traffic_meta';
    return 'traffic_tile';
  }
  if (pathLooksLikeTerrain(url)) return 'dem';
  if (isVectorTileLikeResponse(url, headers)) return 'vt';
  if (pathLooksLikeVt(pathname)) return 'vt';
  if (pathLooksLikeAld(pathname)) return 'ald';
  if (isMetatileJsonPath(pathname)) return 'metatile';
  if (pathLooksLikeStyleOrMetadata(url)) return 'site_metadata';
  if (pathLooksLikeMetafilesJson(pathname)) return 'metafile_json';
  if (shouldCaptureAuxiliaryTileXhr(url)) return 'tile_xhr';
  return 'unknown';
}

function shouldCaptureSiteResponse(url, response = {}, resourceType = '') {
  if (!isAllowed2gisHost(url.hostname)) return false;
  const headers = response.headers || {};
  const contentType = getHeaderValue(headers, 'content-type') || response.mimeType || '';
  if (shouldCapture(url) || shouldCaptureAuxiliaryTileXhr(url) || isVectorTileLikeResponse(url, headers)) {
    return true;
  }
  const rt = String(resourceType || '').toLowerCase();
  if (rt === 'document' || rt === 'script' || rt === 'stylesheet' || rt === 'font') return false;
  if (isMostlyPageAssetContentType(contentType)) return false;
  return true;
}

function uninstallSiteDebuggerCapture() {
  const wc = siteDebuggerWebContents;
  siteDebuggerWebContents = null;
  siteDebuggerRequests.clear();
  if (!wc || wc.isDestroyed()) return;
  try {
    if (wc.debugger.isAttached()) {
      wc.debugger.detach();
    }
  } catch (_) {
    /* ignore debugger detach races */
  }
}

function installSiteDebuggerCapture(wc) {
  if (!wc || wc.isDestroyed() || siteDebuggerWebContents === wc) return;
  uninstallSiteDebuggerCapture();
  siteDebuggerWebContents = wc;

  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
    }
    wc.debugger.sendCommand('Network.enable', {
      maxResourceBufferSize: 100 * 1024 * 1024,
      maxTotalBufferSize: 300 * 1024 * 1024,
    });
  } catch (err) {
    console.error('Site debugger capture attach failed:', err && err.message ? err.message : err);
    siteDebuggerWebContents = null;
    return;
  }

  wc.debugger.on('detach', (_event, reason) => {
    if (siteDebuggerWebContents === wc) {
      siteDebuggerWebContents = null;
      siteDebuggerRequests.clear();
      console.warn('Site debugger capture detached:', reason);
    }
  });

  wc.debugger.on('message', (_event, method, params) => {
    if (!params || siteDebuggerWebContents !== wc) return;

    if (method === 'Network.requestWillBeSent') {
      const request = params.request || {};
      siteDebuggerRequests.set(params.requestId, {
        url: request.url,
        method: request.method || 'GET',
      });
      return;
    }

    if (method === 'Network.responseReceived') {
      const current = siteDebuggerRequests.get(params.requestId) || {};
      const response = params.response || {};
      let parsed;
      try {
        parsed = new URL(response.url || current.url || '');
      } catch (_) {
        siteDebuggerRequests.delete(params.requestId);
        return;
      }
      if (!shouldCaptureSiteResponse(parsed, response, params.type)) {
        siteDebuggerRequests.delete(params.requestId);
        return;
      }
      siteDebuggerRequests.set(params.requestId, {
        ...current,
        url: parsed.toString(),
        status: response.status,
        headers: response.headers || {},
      });
      return;
    }

    if (method === 'Network.loadingFinished') {
      const meta = siteDebuggerRequests.get(params.requestId);
      siteDebuggerRequests.delete(params.requestId);
      if (!meta || !meta.url) return;

      wc.debugger
        .sendCommand('Network.getResponseBody', { requestId: params.requestId })
        .then((bodyResult) => {
          if (siteDebuggerWebContents !== wc) return;
          const rawBuf = bodyResult.base64Encoded
            ? Buffer.from(bodyResult.body || '', 'base64')
            : Buffer.from(bodyResult.body || '', 'utf8');
          if (!rawBuf.length) return;
          storeCapturedBuffer(
            new URL(meta.url),
            meta.method || 'GET',
            meta.status || 0,
            meta.headers || {},
            rawBuf,
          );
        })
        .catch(() => {
          /* Some cached/streaming responses are not exposed by CDP. */
        });
    }

    if (method === 'Network.loadingFailed') {
      siteDebuggerRequests.delete(params.requestId);
    }
  });

  console.log('Site debugger capture enabled');
}

function clearCaptureStore() {
  captureStore = [];
  captureIdCounter = 1;
  resetRawTileDumpSessionDir();
  return { ok: true };
}

async function saveCapturesFromWindow(win) {
  const owner = win && !win.isDestroyed() ? win : mainWindow;
  try {
    const result = await dialog.showSaveDialog(owner || undefined, {
      title: 'Save Captures',
      defaultPath: `mapgl-captures-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    const backfill = await backfillSiteVectorTiles();

    const payload = {
      schema: 'mapgl-captures.v1',
      exportedAt: new Date().toISOString(),
      sourceMode: captureMode,
      backfill,
      captures: captureStore,
    };

    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2));

    if (captureMode === 'site') {
      return {
        ok: true,
        file: result.filePath,
        decoded: false,
        skippedDecode: true,
        backfill,
      };
    }

    let decodedDir = null;
    let rofl = false;
    try {
      const out = await runDecodePipelineAsync(result.filePath, owner ? owner.webContents : null);
      decodedDir = out.decodedDir;
      rofl = out.rofl;
    } catch (decodeError) {
      console.error('Decode pipeline failed:', decodeError);
      if (owner && !owner.isDestroyed()) {
        emitDecodeProgress(owner.webContents, {
          status: 'error',
          stage: 'error',
          label: decodeError.message || String(decodeError),
          percent: 100,
        });
      }
      return {
        ok: true,
        file: result.filePath,
        decoded: false,
        decodeError: decodeError.message,
      };
    }

    return {
      ok: true,
      file: result.filePath,
      decoded: true,
      decodedDir,
      rofl,
    };
  } catch (error) {
    console.error('Error saving captures:', error);
    return { ok: false, error: error.message };
  }
}

ipcMain.handle('get-captures', () => captureStore);

ipcMain.handle('clear-captures', () => {
  return clearCaptureStore();
});

ipcMain.handle('save-captures', async (event) => {
  return saveCapturesFromWindow(BrowserWindow.fromWebContents(event.sender) || mainWindow);
});

ipcMain.handle('get-decoded-captures', () => {
  try {
    const decodedRoot = path.join(mapglCaptureRoot(), 'decoded');
    const latestPath = path.join(decodedRoot, 'latest.json');
    const latest = fs.existsSync(latestPath)
      ? JSON.parse(fs.readFileSync(latestPath, 'utf8'))
      : null;
    const latestDir = latest && latest.decodedDir ? String(latest.decodedDir) : null;

    const dirs = fs.existsSync(decodedRoot)
      ? fs
          .readdirSync(decodedRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
      : [];

    return {
      root: decodedRoot,
      latestJson: latestPath,
      latestDir: latestDir && fs.existsSync(latestDir) ? latestDir : null,
      sessionDirs: dirs.map((name) => {
        const full = path.join(decodedRoot, name);
        const st = fs.statSync(full);
        return { name, path: full, mtime: st.mtime };
      }),
    };
  } catch (error) {
    console.error('Error reading decoded captures:', error);
    return { root: null, latestDir: null, sessionDirs: [], error: error.message };
  }
});

ipcMain.handle('open-external', async (event, url) => {
  await shell.openExternal(url);
  return { ok: true };
});

ipcMain.handle('get-user-data-path', () => app.getPath('userData'));

ipcMain.handle('get-stats', () => {
  const total = captureStore.length;
  const vt = captureStore.filter((c) => c.kind === 'vt').length;
  const ald = captureStore.filter((c) => c.kind === 'ald').length;
  const metatile = captureStore.filter((c) => c.kind === 'metatile').length;
  const dem = captureStore.filter((c) => c.kind === 'dem').length;

  return { total, vt, ald, metatile, dem };
});

ipcMain.handle('get-version', () => app.getVersion());

ipcMain.handle('set-capture-mode', async (event, payload) => {
  const requestedMode = payload && payload.mode === 'site' ? 'site' : 'local';
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win !== mainWindow || win.isDestroyed()) return { ok: false, error: 'no window' };
  captureMode = requestedMode;
  loadCurrentCaptureMode();
  return { ok: true, mode: captureMode };
});

ipcMain.handle('navigate-mapgl-capture', async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win !== mainWindow || win.isDestroyed()) return { ok: false, error: 'no window' };
  const page = payload && payload.page === 'viewer' ? 'viewer' : 'capture';
  uninstallSiteDebuggerCapture();
  if (page === 'viewer') {
    win.loadURL(localViewerUrl());
    return { ok: true, page: 'viewer' };
  }
  captureMode = 'local';
  win.loadURL(localCaptureUrl());
  return { ok: true, page: 'capture' };
});

ipcMain.on('dgis-get-mapgl-proxy-url', (event) => {
  event.returnValue =
    typeof activeProxyPort === 'number' && activeProxyPort > 0
      ? `http://127.0.0.1:${activeProxyPort}`
      : '';
});

ipcMain.handle('get-runtime-info', () => ({
  isPackaged: app.isPackaged,
  isDev: isDev(),
  buildVersion: BUILD_VERSION,
  mapglRoot: mapglCaptureRoot(),
  customChrome: USE_CUSTOM_CHROME,
  platform: process.platform,
  captureMode,
  original2gisUrl: defaultOriginal2gisUrl(),
  mapglProxyUrl:
    typeof activeProxyPort === 'number' && activeProxyPort > 0
      ? `http://127.0.0.1:${activeProxyPort}`
      : null,
}));
