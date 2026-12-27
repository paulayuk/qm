import { app, BrowserWindow, dialog } from "electron";
import { readFile, realpath, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SHOWN_CHANGE_CHARS = 1500;

const foldersFile = () => path.join(app.getPath("userData"), "claude-folders.json");

export async function claudeFolders() {
  try {
    return JSON.parse(await readFile(foldersFile(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function saveFolders(folders) {
  const saving = `${foldersFile()}.tmp`;
  await writeFile(saving, JSON.stringify(folders), { mode: 0o600 });
  await rename(saving, foldersFile());
  return folders;
}

export async function addClaudeFolder(window) {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: "Choose a folder Claude can use",
    buttonLabel: "Let Claude Use This Folder",
    properties: ["openDirectory", "createDirectory"],
  });
  const folders = await claudeFolders();
  if (canceled) return folders;
  const folder = await realpath(filePaths[0]);
  const [home, data] = await Promise.all([realpath(os.homedir()), realpath(app.getPath("userData"))]);
  const [top] = path.relative(home, folder).split(path.sep);
  if (home.startsWith(path.join(folder, path.sep)) || !top || data.startsWith(folder))
    throw new Error("Choose a folder inside your home folder, not all of it. It holds your passwords and logins.");
  if (top !== ".." && (top === "Library" || top.startsWith(".")))
    throw new Error("Choose another folder. That one can hold passwords and logins.");
  return folders.includes(folder) ? folders : saveFolders([...folders, folder]);
}

export const removeClaudeFolder = async (folder) =>
  saveFolders((await claudeFolders()).filter((kept) => kept !== folder));

const shown = (text) =>
  text.length > SHOWN_CHANGE_CHARS
    ? `${text.slice(0, SHOWN_CHANGE_CHARS)}\n… and ${text.length - SHOWN_CHANGE_CHARS} more characters`
    : text;

export const confirmChange = (contents, signal) => async (file, change) => {
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(contents), {
    type: "question",
    message: `Let Claude change ${path.basename(file)}?`,
    detail:
      change.content === undefined
        ? `${file}\n\nReplace${change.replace_all ? " every" : ""}:\n${shown(change.old_string)}\n\nWith:\n${shown(change.new_string)}`
        : `${file}\n\nThe whole file will be:\n${shown(change.content)}`,
    buttons: ["Allow", "Don't Allow"],
    defaultId: 1,
    cancelId: 1,
    signal,
  });
  return response === 0;
};
