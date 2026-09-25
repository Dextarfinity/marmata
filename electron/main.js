const { app, BrowserWindow, Menu, Notification, ipcMain, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

// Remove the default File/Edit/View/Window/Help menu bar — this is an internal
// business app, not a document editor, so the OS menu adds nothing.
Menu.setApplicationMenu(null);

// Attribute native OS notifications to this app so Windows shows them in its
// notification panel with the app name.
const APP_USER_MODEL_ID = 'com.marmata.app';
app.setAppUserModelId(APP_USER_MODEL_ID);
if (app.setName) {
  app.setName('Mata Memorial Chapel');
}

// Windows only surfaces toasts in the Action Center for apps it can resolve to a
// Start Menu shortcut carrying the same AppUserModelID. A packaged install gets
// one from the NSIS installer; running unpackaged (npm start) does not, which is
// why notifications would fire but never persist in the panel. Write it once.
function ensureWindowsShortcut() {
  if (process.platform !== 'win32') return;
  const programs = path.join(
    os.homedir(),
    'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'
  );
  try {
    // Drop the shortcut written under the old MARMATA name so the Start Menu
    // doesn't keep two entries for the same app after the rename.
    fs.unlinkSync(path.join(programs, 'MARMATA.lnk'));
  } catch (_) { /* not there — nothing to clean up */ }
  try {
    // 'create', not 'update': update only edits a shortcut that already exists
    // and fails outright on the first run, which silently cost us the very
    // Action Center persistence this function exists to provide.
    shell.writeShortcutLink(path.join(programs, 'Mata Memorial Chapel.lnk'), 'create', {
      target: process.execPath,
      args: app.isPackaged ? '' : `"${app.getAppPath()}"`,
      appUserModelId: APP_USER_MODEL_ID,
      description: 'Mata Memorial Chapel — Funeral Lay-Away & Services',
    });
  } catch (err) {
    // Non-fatal (notifications still pop, they just may not persist in the
    // panel) but log it rather than hiding a broken shortcut again.
    console.warn('[shortcut] could not write Start Menu shortcut:', err.message);
  }
}

// Renderer-side notifications go through the main process rather than the Web
// Notification API: a file:// renderer is an opaque origin, so Windows attributes
// its toasts to Electron instead of MARMATA and drops them from the panel.
function registerNotificationBridge() {
  ipcMain.handle('marmata:notify', (_event, payload) => {
    const { title, body } = payload || {};
    if (!Notification.isSupported() || !title) return false;
    const note = new Notification({
      title: String(title),
      body: String(body || ''),
      icon: path.join(__dirname, '..', 'www', 'assets', 'img', 'mata.png'),
    });
    note.on('click', () => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    note.show();
    return true;
  });
}

// ---------------------------------------------------------------------------
// Backend lifecycle — start the FastAPI server automatically with the app so
// the user never has to launch it from a terminal, and stop it on exit. If a
// backend is already running (e.g. started manually) we reuse it and leave it be.
// ---------------------------------------------------------------------------
const BACKEND_DIR = path.join(__dirname, '..', 'backend');
const BACKEND_HOST = '127.0.0.1';
const BACKEND_PORT = 8000;
let backendProc = null;

// A released build ships www/assets/app-config.js pointing at the office server
// (https://matamemorial.com via Cloudflare Tunnel). Those machines have neither
// Python nor PostgreSQL, so starting a local backend there would fail noisily and
// pointlessly — the app is a client, not a server. Only self-host when the
// configured API is local (or absent, i.e. a developer checkout).
function usesRemoteBackend() {
  try {
    const config = fs.readFileSync(
      path.join(__dirname, '..', 'www', 'assets', 'app-config.js'),
      'utf8'
    );
    const match = config.match(/MARMATA_API_BASE_URL\s*=\s*['"]([^'"]+)['"]/);
    if (!match) return false;
    const host = new URL(match[1]).hostname;
    return host !== 'localhost' && host !== '127.0.0.1';
  } catch (_) {
    return false; // no config file -> developer checkout -> run a local backend
  }
}

// Resolve true if something already answers on the backend port.
function backendIsUp() {
  return new Promise((resolve) => {
    const req = http.get(
      // /health, not /docs: the interactive docs are disabled in app-only mode.
      { host: BACKEND_HOST, port: BACKEND_PORT, path: '/health', timeout: 1500 },
      (res) => { res.resume(); resolve(true); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function spawnBackend(command) {
  // Don't leak Electron's own node-mode flags to the Python child.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;

  const child = spawn(
    command,
    ['-m', 'uvicorn', 'app.main:app', '--host', BACKEND_HOST, '--port', String(BACKEND_PORT), '--app-dir', '.'],
    { cwd: BACKEND_DIR, env, windowsHide: true }
  );
  if (child.stdout) child.stdout.on('data', (d) => process.stdout.write(`[backend] ${d}`));
  if (child.stderr) child.stderr.on('data', (d) => process.stderr.write(`[backend] ${d}`));
  return child;
}

async function startBackend() {
  if (usesRemoteBackend()) {
    console.log('[backend] configured for the remote API — not starting a local server.');
    return;
  }
  if (await backendIsUp()) {
    console.log('[backend] already running — reusing the existing server.');
    return;
  }
  // Try "python" first, then the Windows "py" launcher if it isn't on PATH.
  backendProc = spawnBackend('python');
  backendProc.on('error', (err) => {
    if (err && err.code === 'ENOENT') {
      console.warn('[backend] "python" not found on PATH — trying "py"...');
      backendProc = spawnBackend('py');
      backendProc.on('error', (e2) => console.error('[backend] could not start:', e2.message));
    } else {
      console.error('[backend] could not start:', err.message);
    }
  });
  backendProc.on('exit', (code) => console.log(`[backend] process exited (code ${code}).`));
}

function stopBackend() {
  // Only stop a backend we started ourselves; never kill one the user launched.
  if (!backendProc || !backendProc.pid) return;
  const pid = backendProc.pid;
  backendProc = null;
  try {
    if (process.platform === 'win32') {
      // /T kills the whole process tree, /F forces it — reliable on Windows.
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch (_) { /* already gone — fine */ }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    icon: path.join(__dirname, '..', 'www', 'assets', 'img', 'mata.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // Contact links (email, Facebook) point outside the app. Without these two
  // handlers Electron would either navigate the app window away from the UI or
  // open a bare second window with no chrome, stranding the user. Send anything
  // that isn't a local page to the system browser / mail client instead.
  const openExternally = (url) => {
    if (/^(https?|mailto):/i.test(url)) {
      shell.openExternal(url);
      return true;
    }
    return false;
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    // External destinations (Facebook, mailto) go to the OS, not a new app window.
    if (openExternally(url)) {
      return { action: 'deny' };
    }
    // Everything else is the app opening a window for itself -- notably the
    // print preview, which does window.open('', '_blank') and then writes the
    // printable HTML into it. Denying that returned null and produced the
    // "Allow pop-ups for this site" toast on every page with a print button.
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 900,
        height: 1000,
        autoHideMenuBar: true,
      },
    };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://') && openExternally(url)) {
      event.preventDefault();
    }
  });

  win.loadFile(path.join(__dirname, '..', 'www', 'views', 'landing.html'));
}

app.whenReady().then(() => {
  ensureWindowsShortcut();
  registerNotificationBridge();
  // Kick off the backend in the background; the landing page needs no server, so
  // by the time the user reaches a login the API is ready.
  startBackend();
  createWindow();
});

app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') app.quit();
});

// Belt-and-suspenders: also stop the backend on any quit path.
app.on('before-quit', stopBackend);
app.on('will-quit', stopBackend);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
