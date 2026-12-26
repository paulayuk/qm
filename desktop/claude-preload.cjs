const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("claude", {
  ask: (prompt) => ipcRenderer.invoke("qm:claude-ask", prompt),
});
