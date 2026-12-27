import { app, BrowserWindow, ipcMain } from "electron";
import path from "node:path";
import { addClaudeFolder, claudeFolders, confirmChange, removeClaudeFolder } from "./claude-folders.mjs";
import { pathToFileURL } from "node:url";

const url = pathToFileURL(path.join(import.meta.dirname, "claude.html")).href;
let window;
let turn;

export function registerClaude() {
  const handle = (channel, run) =>
    ipcMain.handle(channel, (event, value) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== url
      )
        throw new Error("Untrusted Claude request");
      return run(value);
    });
  handle("qm:claude-folders", claudeFolders);
  handle("qm:claude-folder-add", async () => {
    try {
      return { folders: await addClaudeFolder(window) };
    } catch (error) {
      return { error: error.message };
    }
  });
  handle("qm:claude-folder-remove", async (folder) => ({ folders: await removeClaudeFolder(folder) }));
  handle("qm:claude-ask", async (prompt) => {
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Write a message first");
    if (turn) throw new Error("Claude is still answering");
    turn = new AbortController();
    try {
      const { askClaude } = await import("./claude-code.mjs");
      return await askClaude(
        { messages: [prompt] },
        {
          cwd: app.getPath("userData"),
          folders: await claudeFolders(),
          mayChange: confirmChange(window.webContents, turn.signal),
        },
        turn,
      );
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
    height: 680,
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
