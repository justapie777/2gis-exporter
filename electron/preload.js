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

contextBridge.exposeInMainWorld('dgisEnv', {
  /** true only when running unpackaged (`electron .`) or explicit NODE_ENV=development — never true in packaged exe */
  isDev: Boolean(process.defaultApp) || process.env.NODE_ENV === 'development',
  mapglProxyUrl: mapglProxyUrlSync(),
});

// Безопасный API для renderer process
contextBridge.exposeInMainWorld('electronAPI', {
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
});
