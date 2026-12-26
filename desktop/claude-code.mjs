import { query } from "@anthropic-ai/claude-agent-sdk";
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { loginEnv, runShell } from "./shell.mjs";

const PATH_MARK = "qm-path:";

async function terminalPath() {
  const { stdout, stderr } = await runShell(
    `"$SHELL" -ic 'printf "${PATH_MARK}%s\\n" "$PATH"'`,
    undefined,
    Date.now() + 10_000,
    true,
  );
  const found = stdout.split(PATH_MARK).at(1)?.split("\n")[0];
  if (!found) throw new Error(`Could not read your terminal's PATH. ${stderr}`.trim());
  return found;
}

function findClaude(searchPath) {
  for (const folder of searchPath.split(path.delimiter)) {
    const file = path.join(folder, "claude");
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
    }
  }
  throw new Error("Claude Code isn't installed on this computer. Install it, then try again.");
}

function assertPlan({ subscriptionType, apiKeySource }) {
  if (subscriptionType) return;
  throw new Error(
    apiKeySource
      ? "Claude Code is signed in with an API key, which is billed per use. Run claude in your terminal, type /login and choose your Claude plan."
      : "Claude Code isn't signed in to a Claude plan. Run claude in your terminal, type /login and choose your Claude plan.",
  );
}

export async function askClaude(prompt, cwd, abortController) {
  const searchPath = await terminalPath();
  abortController.signal.throwIfAborted();
  const turn = query({
    prompt,
    options: {
      pathToClaudeCodeExecutable: findClaude(searchPath),
      env: loginEnv(searchPath),
      cwd,
      abortController,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
    },
  });
  try {
    const account = await turn.accountInfo();
    assertPlan(account);
    for await (const message of turn) {
      if (message.type !== "result") continue;
      if (message.is_error) throw new Error(message.result ?? message.errors.join("\n"));
      return { text: message.result, plan: account.subscriptionType };
    }
    throw new Error("Claude Code stopped before it answered.");
  } finally {
    turn.close();
  }
}
