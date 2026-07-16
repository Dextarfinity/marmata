const { app, BrowserWindow } = require('electron');
const path = require('path');

// Attribute native OS notifications (Web Notification API in the renderer) to
// this app so Windows shows them in its notification panel with the app name.
app.setAppUserModelId('com.marmata.app');
if (app.setName) {
  app.setName('MARMATA');
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js')
    }
  });

  win.loadFile(path.join(__dirname, '..', 'www', 'views', 'landing.html'));
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
