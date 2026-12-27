const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("idpulse", {
  isElectron: true,
  flashAttention: () => ipcRenderer.send("flash-attention"),
  focusWindow: () => ipcRenderer.send("focus-window"),
  openVoipWindow: () => ipcRenderer.send("open-voip-window"),
  setVoipCompact: (enabled) => ipcRenderer.send("voip-set-compact", Boolean(enabled)),
  setVoipAlwaysOnTop: (enabled) => ipcRenderer.send("voip-set-always-on-top", Boolean(enabled)),
  getUpdateState: () => ipcRenderer.invoke("updater:state"),
  checkUpdates: () => ipcRenderer.invoke("updater:check"),
  installUpdate: () => ipcRenderer.invoke("updater:install"),
  onUpdateState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("updater:state", listener);
    return () => ipcRenderer.removeListener("updater:state", listener);
  },
});
