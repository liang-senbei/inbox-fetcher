// inbox-fetcher desktop — a thin, hardened Electron client for the hosted service.
//
// It loads the first-party site (https://inbox.omggrow.com) in a locked-down
// window. Mail fetching happens on the server (hk13), which is the only host
// with outbound IMAP:993 — so the app works regardless of the user's local
// network, and no credentials are handled by the desktop process itself.
//
// Security posture (deliberate — the opposite of AdsPower's nodeIntegration+remote RCE):
//   contextIsolation:true, nodeIntegration:false, sandbox:true, and only the
//   trusted first-party origin is loaded in-app; every other link opens in the
//   system browser.
const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');

const APP_URL = process.env.INBOX_FETCHER_URL || 'https://inbox.omggrow.com';
const ORIGIN = new URL(APP_URL).origin;

function createWindow() {
  const win = new BrowserWindow({
    width: 800,
    height: 920,
    minWidth: 380,
    minHeight: 560,
    title: `inbox·fetcher  v${app.getVersion()}`,
    backgroundColor: '#0e1621',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.loadURL(APP_URL);

  // Keep the app on the first-party origin; send everything else to the OS browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    try {
      if (new URL(url).origin !== ORIGIN) {
        e.preventDefault();
        shell.openExternal(url);
      }
    } catch {
      e.preventDefault();
    }
  });

  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
