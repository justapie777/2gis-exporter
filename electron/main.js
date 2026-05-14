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

/** Windows: frameless + in-page title & menu bar (mockup). Other OS: native frame + menu. */
const USE_CUSTOM_CHROME = process.platform === 'win32';

let appMenu = null;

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
  ]);
}

const BUILD_VERSION =
  process.env.BUILD_VERSION && /^\d+$/.test(process.env.BUILD_VERSION)
    ? Number(process.env.BUILD_VERSION)
    : Date.now();

function isDev() {
  return !app.isPackaged || process.env.NODE_ENV === 'development';
}

// --- Shared: mapgl-capture root (UI loads HTML here; decode scripts run from here) ---
function mapglCaptureRoot() {
  return path.join(__dirname, '..', 'tools', 'mapgl-capture');
}

function indexHtmlPath() {
  return path.join(mapglCaptureRoot(), 'index.html');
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

  let rasterUnderlay = false;
  try {
    rasterUnderlay = runRasterUnderlay(decodedDir).rasterUnderlay;
  } catch (err) {
    console.warn(`Raster underlay skipped: ${err && err.message ? err.message : err}`);
  }

  return { decodedDir, rofl: true, models: true, rasterUnderlay };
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
    { id: 'models', label: 'Resolving 2GIS models', weight: 16 },
    { id: 'raster', label: 'Generating PNG underlay', weight: 12 },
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

  let rasterUnderlay = false;
  startStep(steps[4]);
  try {
    rasterUnderlay = (await runRasterUnderlayAsync(decodedDir)).rasterUnderlay;
    finishStep(steps[4], rasterUnderlay ? 'PNG underlay ready' : 'PNG underlay not generated');
  } catch (err) {
    console.warn(`Raster underlay skipped: ${err && err.message ? err.message : err}`);
    finishStep(steps[4], `PNG underlay skipped: ${err && err.message ? err.message : err}`);
  }

  emitDecodeProgress(sender, {
    status: 'completed',
    stage: 'done',
    label: 'Decode pipeline complete',
    percent: 100,
    decodedDir,
    steps,
  });
  return { decodedDir, rofl: true, models: true, rasterUnderlay };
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
  installCaptureRedirect(session);
  if (dev) {
    session.clearCache().then(() => console.log('Session cache cleared (dev)'));
    session
      .clearStorageData({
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
      })
      .then(() => console.log('Session storage cleared (dev)'));
  }

  const indexPath = indexHtmlPath();
  console.log('Loading index.html from:', indexPath);
  console.log('Packaged:', app.isPackaged, 'Dev:', dev, 'Build:', BUILD_VERSION);

  const indexUrl = `${pathToFileURL(indexPath).href}?v=${encodeURIComponent(BUILD_VERSION)}&t=${Date.now()}`;
  mainWindow.loadURL(indexUrl);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (dev) {
      setTimeout(() => {
        mainWindow.webContents.reloadIgnoringCache();
        console.log('Forced reload with cache bypass (dev)');
      }, 800);
    }
  });

  if (dev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('before-quit', () => {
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
    const out = runRasterUnderlay(p);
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
        if (canonicalUrl.protocol !== 'https:' || (!h.endsWith('.2gis.com') && h !== '2gis.com')) {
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

      const forwardHeaders = { ...req.headers };
      delete forwardHeaders['x-dgis-proxy-target'];
      delete forwardHeaders['X-DGIS-Proxy-Target'];
      forwardHeaders.host = upstreamHostHeader;

      const options = {
        hostname: upstreamHostname,
        path: upstreamPath,
        method: req.method,
        headers: forwardHeaders,
      };

      const proxyReq = https.request(options, (proxyRes) => {
        if (shouldCapture(canonicalUrl) || shouldCaptureAuxiliaryTileXhr(canonicalUrl)) {
          captureResponse(canonicalUrl, req.method, proxyRes);
        }

        res.writeHead(proxyRes.statusCode, proxyRes.headers);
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
  if (host !== '2gis.com' && !host.endsWith('.2gis.com')) return false;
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
  session.webRequest.onBeforeRequest({ urls: ['https://*.2gis.com/*', 'https://2gis.com/*'] }, (details, callback) => {
    if (!activeProxyPort || !shouldConsiderCaptureRedirect(details)) {
      callback({});
      return;
    }
    const redirectURL =
      `http://127.0.0.1:${activeProxyPort}/__dgis_capture__?target=${encodeURIComponent(details.url)}`;
    callback({ redirectURL });
  });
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

function pathLooksLikeMetafilesJson(pathname) {
  return /\/metafiles\/.+\.json(?:[/?#]|$)/i.test(pathname);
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
  if (host.includes('tile') && host.endsWith('.2gis.com')) return true;
  if (host.includes('tiles') && host.endsWith('.2gis.com')) return true;
  if (/\/tiles(?:[/?#]|$)/i.test(p)) return true;
  return false;
}

function shouldCapture(url) {
  const pathname = url.pathname;
  return (
    pathLooksLikeTerrain(url) ||
    pathLooksLikeVt(pathname) ||
    pathLooksLikeAld(pathname) ||
    isMetatileJsonPath(pathname) ||
    pathLooksLikeTraffic(url) ||
    (CAPTURE_FULL_2GIS && pathLooksLikeMetafilesJson(pathname))
  );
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
    const capture = {
      id: captureIdCounter++,
      kind: getCaptureKind(url),
      status: response.statusCode,
      byteLength: totalBytes,
      contentType: response.headers['content-type'] || 'application/octet-stream',
      url: url.toString(),
      tileSet: url.searchParams.get('ts') || '',
      timestamp: new Date().toISOString(),
      data: rawBuf.toString('base64'),
    };

    persistRawCaptureArtifact(url, method, response, rawBuf, capture);

    captureStore.push(capture);

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('capture-added', capture);
    }
  });
}

function getCaptureKind(url) {
  const pathname = url.pathname;
  if (pathLooksLikeTraffic(url)) {
    if (/\/meta(?:[/?#]|$)/i.test(pathname)) return 'traffic_meta';
    return 'traffic_tile';
  }
  if (pathLooksLikeTerrain(url)) return 'dem';
  if (pathLooksLikeVt(pathname)) return 'vt';
  if (pathLooksLikeAld(pathname)) return 'ald';
  if (isMetatileJsonPath(pathname)) return 'metatile';
  if (pathLooksLikeMetafilesJson(pathname)) return 'metafile_json';
  if (shouldCaptureAuxiliaryTileXhr(url)) return 'tile_xhr';
  return 'unknown';
}

ipcMain.handle('get-captures', () => captureStore);

ipcMain.handle('clear-captures', () => {
  captureStore = [];
  captureIdCounter = 1;
  resetRawTileDumpSessionDir();
  return { ok: true };
});

ipcMain.handle('save-captures', async (event) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Captures',
      defaultPath: `mapgl-captures-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    const payload = {
      schema: 'mapgl-captures.v1',
      exportedAt: new Date().toISOString(),
      captures: captureStore,
    };

    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2));

    let decodedDir = null;
    let rofl = false;
    try {
      const out = await runDecodePipelineAsync(result.filePath, event.sender);
      decodedDir = out.decodedDir;
      rofl = out.rofl;
    } catch (decodeError) {
      console.error('Decode pipeline failed:', decodeError);
      emitDecodeProgress(event.sender, {
        status: 'error',
        stage: 'error',
        label: decodeError.message || String(decodeError),
        percent: 100,
      });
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
  mapglProxyUrl:
    typeof activeProxyPort === 'number' && activeProxyPort > 0
      ? `http://127.0.0.1:${activeProxyPort}`
      : null,
}));
