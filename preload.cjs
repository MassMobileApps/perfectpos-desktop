const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('perfectpos', {
  isDesktop: true,
  platform: process.platform,
  version: process.versions.electron,
  listPrinters: () => ipcRenderer.invoke('pp:list-printers'),
  getSettings: () => ipcRenderer.invoke('pp:get-settings'),
  setPrinter: (docType, printerName) => ipcRenderer.invoke('pp:set-printer', docType, printerName),
  setOption: (key, value) => ipcRenderer.invoke('pp:set-option', key, value),
  printHtml: (docType, html, opts) => ipcRenderer.invoke('pp:print-html', docType, html, opts || {}),
  kickDrawer: () => ipcRenderer.invoke('pp:kick-drawer'),
  getAppVersion: () => ipcRenderer.invoke('pp:app-version'),
  checkForUpdates: (opts) => ipcRenderer.invoke('pp:check-updates', opts || {}),
});