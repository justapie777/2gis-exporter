const { contextBridge, ipcRenderer } = require('electron');

/**
 * Renderer bridge: `dgisEnv` + `window.electronAPI`.
 * UI domain keeps stable method names for renderer; data pipeline may add new IPC-backed methods.
 * @see docs/AGENT_TRACKS.md
 */

/** Synchronous: must be available before the first MapGL script fetch (async getRuntimeInfo is too late). */
function mapglProxyUrlSync() {
  try {
    const v = ipcRenderer.sendSync('dgis-get-mapgl-proxy-url');
    return typeof v === 'string' && v.length > 0 ? v : null;
  } catch {
    return null;
  }
}

function isLocalCapturePage() {
  try {
    const protocol = window.location && window.location.protocol;
    return protocol === 'file:' || protocol === 'app:';
  } catch {
    return false;
  }
}

function installSiteCaptureOverlay() {
  const ready = () => {
    if (document.getElementById('dgis-capture-overlay')) return;

    const root = document.createElement('div');
    root.id = 'dgis-capture-overlay';
    root.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'top:12px',
      'right:12px',
      'display:flex',
      'gap:8px',
      'align-items:center',
      'padding:10px',
      'border-radius:12px',
      'background:rgba(18,22,28,.92)',
      'box-shadow:0 10px 28px rgba(0,0,0,.28)',
      'font:13px system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
      'color:#fff',
      'pointer-events:auto',
    ].join(';');

    const status = document.createElement('span');
    status.textContent = 'Capture: 0';
    status.style.cssText = 'min-width:86px;white-space:nowrap;color:#d7e2ee';

    const makeButton = (label, primary) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = [
        'border:0',
        'border-radius:9px',
        'padding:8px 11px',
        'font:inherit',
        'font-weight:700',
        'cursor:pointer',
        primary ? 'background:#28d17c;color:#07130d' : 'background:#2b3542;color:#fff',
      ].join(';');
      return button;
    };

    const captureButton = makeButton('Capture', false);
    const exportButton = makeButton('Export', true);
    const viewerButton = makeButton('Viewer', false);
    const localButton = makeButton('Local', false);

    captureButton.title = 'Clear previous captures and keep capturing new 2GIS requests.';
    exportButton.title = 'Save current captures and run decode pipeline.';
    viewerButton.title = 'Open decoded layers viewer (local MapGL capture tool).';
    localButton.title = 'Return to local MapGL capture UI.';

    const setBusy = (busy) => {
      captureButton.disabled = busy;
      exportButton.disabled = busy;
      viewerButton.disabled = busy;
      localButton.disabled = busy;
      root.style.opacity = busy ? '.78' : '1';
    };

    const refreshStats = async () => {
      try {
        const stats = await ipcRenderer.invoke('get-stats');
        status.textContent = `Capture: ${stats && typeof stats.total === 'number' ? stats.total : 0}`;
      } catch {
        status.textContent = 'Capture: ?';
      }
    };

    captureButton.addEventListener('click', async () => {
      setBusy(true);
      try {
        await ipcRenderer.invoke('clear-captures');
        status.textContent = 'Capture: 0';
      } finally {
        setBusy(false);
      }
    });

    exportButton.addEventListener('click', async () => {
      setBusy(true);
      status.textContent = 'Saving...';
      try {
        const result = await ipcRenderer.invoke('save-captures');
        status.textContent = result && result.ok ? 'Saved' : 'Save canceled';
      } catch {
        status.textContent = 'Save failed';
      } finally {
        setBusy(false);
        setTimeout(refreshStats, 1200);
      }
    });

    localButton.addEventListener('click', () => {
      ipcRenderer.invoke('set-capture-mode', { mode: 'local' });
    });

    viewerButton.addEventListener('click', () => {
      setBusy(true);
      ipcRenderer
        .invoke('navigate-mapgl-capture', { page: 'viewer' })
        .catch(() => {
          status.textContent = 'Viewer failed';
          setBusy(false);
        });
    });

    root.append(status, captureButton, exportButton, viewerButton, localButton);
    document.documentElement.appendChild(root);
    refreshStats();
    setInterval(refreshStats, 1500);
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', ready, { once: true });
  } else {
    ready();
  }
}

contextBridge.exposeInMainWorld('dgisEnv', {
  /** true only when running unpackaged (`electron .`) or explicit NODE_ENV=development — never true in packaged exe */
  isDev: Boolean(process.defaultApp) || process.env.NODE_ENV === 'development',
  mapglProxyUrl: mapglProxyUrlSync(),
});

// Безопасный API для renderer process
const localCaptureApi = {
  // Захваты
  getCaptures: () => ipcRenderer.invoke('get-captures'),
  clearCaptures: () => ipcRenderer.invoke('clear-captures'),
  saveCaptures: () => ipcRenderer.invoke('save-captures'),
  
  // Декодирование
  getDecodedCaptures: () => ipcRenderer.invoke('get-decoded-captures'),
  
  // Статистика
  getStats: () => ipcRenderer.invoke('get-stats'),
  
  // Системное
  getUserDataPath: () => ipcRenderer.invoke('get-user-data-path'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  
  // События
  onCaptureAdded: (callback) => {
    ipcRenderer.on('capture-added', (event, capture) => callback(capture));
  },

  onDecodeProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('decode-progress', listener);
    return () => ipcRenderer.removeListener('decode-progress', listener);
  },
  
  getVersion: () => ipcRenderer.invoke('get-version'),

  getRuntimeInfo: () => ipcRenderer.invoke('get-runtime-info'),

  windowControl: (action) => ipcRenderer.invoke('window-control', action),

  menuPopup: (menuLabel, x, y) =>
    ipcRenderer.invoke('menu-popup', { menuLabel, x, y }),

  /** Clears HTTP cache, SW, Cache Storage, shader cache (not localStorage); reloads the page. */
  hardResetSession: () => ipcRenderer.invoke('hard-reset-session'),

  pickJsonFile: () => ipcRenderer.invoke('dialog-pick-json'),
  pickFolder: () => ipcRenderer.invoke('dialog-pick-folder'),
  pathToFileUrl: (absPath) => ipcRenderer.invoke('path-to-file-url', absPath),
  decodeCaptureJson: (absPath) => ipcRenderer.invoke('decode-capture-json', { path: absPath }),
  generateRasterUnderlay: (decodedDir) => ipcRenderer.invoke('generate-raster-underlay', { decodedDir }),
  getApiKey: () => ipcRenderer.invoke('settings-get-api-key'),
  setApiKey: (apiKey) => ipcRenderer.invoke('settings-set-api-key', apiKey),
  setCaptureMode: (mode) => ipcRenderer.invoke('set-capture-mode', { mode }),

  navigateMapglCapture: (page) =>
    ipcRenderer.invoke('navigate-mapgl-capture', { page: page === 'viewer' ? 'viewer' : 'capture' }),
};

const remoteSiteApi = {
  getRuntimeInfo: () => ipcRenderer.invoke('get-runtime-info'),
};

if (!isLocalCapturePage()) {
  installSiteCaptureOverlay();
}

contextBridge.exposeInMainWorld('electronAPI', isLocalCapturePage() ? localCaptureApi : remoteSiteApi);
