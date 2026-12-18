const { ipcRenderer } = require('electron');

ipcRenderer.on('spoke:capture', () => window.dispatchEvent(new Event('spoke:capture')));
