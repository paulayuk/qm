const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("claude", {
  folders: () => ipcRenderer.invoke("qm:claude-folders"),
  addFolder: () => ipcRenderer.invoke("qm:claude-folder-add"),
  removeFolder: (folder) => ipcRenderer.invoke("qm:claude-folder-remove", folder),
  ask: (prompt) => ipcRenderer.invoke("qm:claude-ask", prompt),
});
