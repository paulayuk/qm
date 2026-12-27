import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { claudeFolders, confirmChange } from "./claude-folders.mjs";

const SEND_EVERY_MS = 500;
const HEARTBEAT_MS = 10_000;
const turns = new Map();
const asking = new Map();

const allowedFile = () => path.join(app.getPath("userData"), "claude-workspaces.json");

async function allowedWorkspaces() {
  try {
    return JSON.parse(await readFile(allowedFile(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function askPermission(sender, origin) {
  if ((await allowedWorkspaces()).includes(origin)) return true;
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(sender), {
    type: "question",
    message: `Let ${new URL(origin).host} use Claude on this computer?`,
    detail:
      "Messages you send there will be answered by your own Claude plan and count toward its limits. Claude can use the memory and files shared in that workspace and the folders you choose under Claude on This Computer in the QM menu. It can't run commands, and your Claude login stays on this computer.",
    buttons: ["Allow", "Don't Allow"],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return false;
  const saving = `${allowedFile()}.tmp`;
  await writeFile(saving, JSON.stringify([...(await allowedWorkspaces()), origin]), { mode: 0o600 });
  await rename(saving, allowedFile());
  return true;
}

function mayUseClaude(sender, origin) {
  if (!asking.has(origin))
    asking.set(
      origin,
      askPermission(sender, origin).finally(() => asking.delete(origin)),
    );
  return asking.get(origin);
}

async function answer({ sender, senderFrame }, request, clientId, turn) {
  let unsent = "";
  let sentAt = Date.now();
  const send = () => {
    if (sender.isDestroyed() || (!unsent && Date.now() - sentAt < HEARTBEAT_MS)) return;
    sender.send("qm:workspace-claude-text", clientId, unsent);
    unsent = "";
    sentAt = Date.now();
  };
  const timer = setInterval(send, SEND_EVERY_MS);
  const leave = () => turn.abort();
  sender.once("destroyed", leave);
  sender.once("did-navigate", leave);
  try {
    if (!(await mayUseClaude(sender, senderFrame.origin)))
      return {
        content:
          "You didn't allow this workspace to use Claude on this computer. Send the message again to be asked again.",
        isError: true,
      };
    turn.signal.throwIfAborted();
    const { askClaude } = await import("./claude-code.mjs");
    const { text, toolCalls } = await askClaude(
      request,
      {
        cwd: app.getPath("userData"),
        folders: await claudeFolders(),
        mayChange: confirmChange(sender, turn.signal),
      },
      turn,
      (delta) => {
        unsent += delta;
      },
    );
    return { content: text, toolCalls };
  } catch (error) {
    console.error("QM desktop Claude request failed", error);
    return { content: error.message, isError: true };
  } finally {
    clearInterval(timer);
    sender.off("destroyed", leave);
    sender.off("did-navigate", leave);
  }
}

export function registerWorkspaceClaude(assertWorkspace, ownerOf) {
  ipcMain.handle("qm:workspace-claude-ask", async (event, request, clientId) => {
    assertWorkspace(event);
    const owner = ownerOf(event, clientId);
    if (
      !request?.messages?.every?.((text) => typeof text === "string") ||
      typeof request.system !== "string" ||
      !(request.tools ?? []).every?.(({ name }) => typeof name === "string")
    )
      throw new Error("Invalid Claude request");
    turns.get(owner)?.abort();
    const turn = new AbortController();
    turns.set(owner, turn);
    try {
      return await answer(event, request, clientId, turn);
    } finally {
      if (turns.get(owner) === turn) turns.delete(owner);
    }
  });
  ipcMain.handle("qm:workspace-claude-stop", (event, clientId) => {
    assertWorkspace(event);
    turns.get(ownerOf(event, clientId))?.abort();
  });
}
