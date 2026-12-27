import { app, BrowserWindow, dialog, shell } from "electron";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { saveList, savedList } from "./saved-list.mjs";

const FOLDERS = "claude-folders.json";
const SHOWN_CHANGE_CHARS = 1500;

export const claudeFolders = () => savedList(FOLDERS);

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
  if (top !== ".." && (top === "Library" || top.startsWith(".")))
    throw new Error("Choose another folder. That one can hold passwords and logins.");
  if (
    home.startsWith(path.join(folder, path.sep)) ||
    !top ||
    `${data}${path.sep}`.startsWith(path.join(folder, path.sep))
  )
    throw new Error("Choose a folder inside your home folder, not all of it. It holds your passwords and logins.");
  return folders.includes(folder) ? folders : saveList(FOLDERS, [...folders, folder]);
}

export const removeClaudeFolder = async (folder) =>
  saveList(
    FOLDERS,
    (await claudeFolders()).filter((kept) => kept !== folder),
  );

const changeText = (file, { content, old_string: before, new_string: after, replace_all: every }) =>
  content === undefined
    ? `${file}\n\nReplace${every ? " every" : ""}:\n${before}\n\nWith:\n${after}`
    : `${file}\n\nThe whole file will be:\n${content}`;

async function openChange(text) {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), "qm-change-")), "Claude's change.txt");
  await writeFile(file, text, { mode: 0o400 });
  const failure = await shell.openPath(file);
  if (failure) throw new Error(failure);
}

export const confirmChange = (contents, signal) => async (file, change) => {
  const text = changeText(file, change);
  const long = text.length > SHOWN_CHANGE_CHARS;
  for (;;) {
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(contents), {
      type: "question",
      message: `Let Claude change ${path.basename(file)}?`,
      detail: long
        ? `${text.slice(0, SHOWN_CHANGE_CHARS)}…\n\nThis is only the start. Choose Show All to read the whole change first.`
        : text,
      buttons: ["Allow", "Don't Allow", ...(long ? ["Show All"] : [])],
      defaultId: long ? 2 : 1,
      cancelId: 1,
      signal,
    });
    if (response !== 2) return response === 0;
    await openChange(text);
  }
};
