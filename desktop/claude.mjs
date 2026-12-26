import { app, BrowserWindow, ipcMain } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";

const url = pathToFileURL(path.join(import.meta.dirname, "claude.html")).href;
let window;
let turn;

export function registerClaude() {
  ipcMain.handle("qm:claude-ask", async (event, prompt) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== url
    )
      throw new Error("Untrusted Claude request");
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Write a message first");
    if (turn) throw new Error("Claude is still answering");
    turn = new AbortController();
    try {
      const { askClaude } = await import("./claude-code.mjs");
      return await askClaude({ messages: [prompt] }, app.getPath("userData"), turn);
    } catch (error) {
      console.error("QM desktop Claude request failed", error);
      return { error: error.message };
    } finally {
      turn = undefined;
    }
  });
}

export function showClaude() {
  if (window) return window.show();
  window = new BrowserWindow({
    title: "Claude on this computer",
    width: 560,
    height: 520,
    minWidth: 420,
    minHeight: 360,
    backgroundColor: "#f7f6f2",
    webPreferences: {
      preload: path.join(import.meta.dirname, "claude-preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("closed", () => {
    window = undefined;
    turn?.abort();
  });
  void window.loadURL(url);
}
