const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('WindowsKiosk', {
  isNativeApp: () => true,
  getVersion: () => '1.0.0',
  hasPrintSupport: () => true,
  printImage: (imageSource, jobName, copies, format, paperSize) =>
    ipcRenderer.invoke('kiosk-print-image', {
      imageSource,
      jobName,
      copies,
      format,
      paperSize,
    }),
  setKioskLock: (locked) => ipcRenderer.send('kiosk-set-lock', Boolean(locked)),
  exitKiosk: () => ipcRenderer.send('kiosk-exit'),
  setServerUrl: (url) => ipcRenderer.send('kiosk-set-url', String(url || '')),
});
