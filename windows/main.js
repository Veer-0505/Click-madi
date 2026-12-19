const { app, BrowserWindow, globalShortcut, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

const DEV_URL = 'https://ais-dev-msjr7vec2ondvsqfjvvhp7-359055398684.asia-northeast1.run.app';
const CONFIG_FILE = path.join(app.getPath('userData'), 'kiosk-config.json');

let mainWindow = null;
let kioskLocked = true;

function loadSavedConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch {
    // ignore invalid config
  }
  return { serverUrl: DEV_URL, kioskLocked: true };
}

function saveConfig(patch) {
  const next = { ...loadSavedConfig(), ...patch };
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // ignore write error
  }
}

function createWindow() {
  const cfg = loadSavedConfig();
  kioskLocked = cfg.kioskLocked !== false;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    kiosk: kioskLocked,
    fullscreen: kioskLocked,
    autoHideMenuBar: true,
    backgroundColor: '#141311',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL(cfg.serverUrl || DEV_URL);

  mainWindow.on('close', (e) => {
    if (kioskLocked && !app.isQuitting) {
      e.preventDefault();
    }
  });
}

app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (
      permission === 'media' ||
      permission === 'fullscreen' ||
      permission === 'mediaKeySystem'
    ) {
      callback(true);
      return;
    }
    callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return (
      permission === 'media' ||
      permission === 'camera' ||
      permission === 'microphone' ||
      permission === 'fullscreen' ||
      permission === 'mediaKeySystem'
    );
  });

  if (typeof session.defaultSession.setDevicePermissionHandler === 'function') {
    session.defaultSession.setDevicePermissionHandler(() => true);
  }

  createWindow();

  // Emergency operator exit shortcut on Windows: Ctrl+Shift+Q
  globalShortcut.register('CommandOrControl+Shift+Q', () => {
    kioskLocked = false;
    app.isQuitting = true;
    app.quit();
  });
});

ipcMain.on('kiosk-set-lock', (_event, locked) => {
  kioskLocked = Boolean(locked);
  saveConfig({ kioskLocked });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setKiosk(kioskLocked);
    mainWindow.setFullScreen(kioskLocked);
  }
});

ipcMain.on('kiosk-exit', () => {
  kioskLocked = false;
  app.isQuitting = true;
  app.quit();
});

ipcMain.on('kiosk-set-url', (_event, url) => {
  const trimmed = String(url || '').trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return;
  saveConfig({ serverUrl: trimmed });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(trimmed);
  }
});

// True 1-click silent USB/Wi-Fi printing to the Windows default printer
ipcMain.handle('kiosk-print-image', async (_event, payload) => {
  const { imageSource, copies = 1, paperSize = '4x6' } = payload || {};
  if (!imageSource) {
    return { ok: false, error: 'Missing image source' };
  }

  const safeCopies = Math.max(1, Math.min(6, Number(copies) || 1));
  const isA4 = paperSize === 'a4';
  const pageSizeCss = isA4 ? 'A4 portrait' : '4in 6in';

  const printWin = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const sheetsHtml = Array.from({ length: safeCopies })
    .map(
      () =>
        `<div class="sheet"><img src="${String(imageSource).replace(/"/g, '&quot;')}" alt="Print"/></div>`
    )
    .join('');

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: ${pageSizeCss}; margin: ${isA4 ? '6mm' : '0'}; }
    html, body { margin: 0; padding: 0; background: #fff; }
    .sheet { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; page-break-after: always; }
    .sheet:last-child { page-break-after: auto; }
    img { max-width: 100%; max-height: 100%; width: 100%; height: 100%; object-fit: contain; display: block; }
  </style></head><body>${sheetsHtml}</body></html>`;

  try {
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await new Promise((resolve) => {
      printWin.webContents.print(
        {
          silent: true,
          printBackground: true,
          margins: { marginType: 'none' },
          pageSize: isA4 ? 'A4' : { width: 101600, height: 152400 },
        },
        (success, failureReason) => {
          printWin.destroy();
          resolve(
            success
              ? { ok: true, method: 'windows_silent_print' }
              : { ok: false, error: failureReason || 'Windows print failed' }
          );
        }
      );
    });
  } catch (err) {
    printWin.destroy();
    return { ok: false, error: err && err.message ? err.message : 'Print error' };
  }
});

app.on('window-all-closed', () => {
  if (!kioskLocked) {
    app.quit();
  }
});
