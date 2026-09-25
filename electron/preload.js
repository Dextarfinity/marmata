const { contextBridge, ipcRenderer } = require('electron');

// Native OS notifications raised by the main process, so Windows attributes them
// to MARMATA and keeps them in the notification panel.
contextBridge.exposeInMainWorld('marmataDesktop', {
  isDesktop: true,
  notify: (title, body) => ipcRenderer.invoke('marmata:notify', { title, body }),
});

window.addEventListener('DOMContentLoaded', () => {
  const replaceText = (selector, text) => {
    const element = document.getElementById(selector);
    if (element) element.innerText = text;
  };

  for (const dependency of ['chrome', 'node', 'electron']) {
    replaceText(`${dependency}-version`, process.versions[dependency]);
  }
});
