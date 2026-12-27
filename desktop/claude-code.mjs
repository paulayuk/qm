import { query } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { loginEnv, runShell } from "./shell.mjs";

const PERMISSION_SECONDS = 86_400;
const PATH_MARK = "qm-path:";
const TOOL_PREFIX = "mcp__qm__";
const SIGN_IN = "Run claude in your terminal, type /login and choose your Claude plan.";
const FOLDER_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"];

function handOver(tools) {
  const instance = new McpServer({ name: "qm", version: "1.0.0" }, { capabilities: { tools: {} } });
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  instance.server.setRequestHandler(CallToolRequestSchema, () => new Promise(() => {}));
  return {
    mcpServers: { qm: { type: "sdk", name: "qm", instance, alwaysLoad: true } },
  };
}

async function realTarget(target) {
  try {
    return await realpath(target);
  } catch (error) {
    if (error.code !== "ENOENT" || (await lstat(target).catch(() => undefined))?.isSymbolicLink()) throw error;
    return path.join(await realTarget(path.dirname(target)), path.basename(target));
  }
}

export function folderGate(folders, mayChange) {
  const refuse = (permissionDecisionReason) => ({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason },
  });
  return async ({ tool_name: tool, tool_input: input }) => {
    if (tool.startsWith(TOOL_PREFIX)) return {};
    if (!FOLDER_TOOLS.includes(tool)) return refuse("This tool isn't available.");
    const key = tool === "Glob" || tool === "Grep" ? "path" : "file_path";
    const pattern = tool === "Glob" ? input.pattern : (input.glob ?? "");
    let roots, target;
    try {
      roots = await Promise.all((await folders()).map(realTarget));
      target = await realTarget(path.resolve(roots[0] ?? "", input[key] ?? ""));
    } catch (error) {
      return refuse(`That path can't be opened: ${error.message}`);
    }
    if (
      !roots.some((root) => target === root || target.startsWith(path.join(root, path.sep))) ||
      ["/", "~"].includes(pattern[0]) ||
      pattern.includes("..")
    )
      return refuse("That is outside the folders this person lets you use.");
    if ((tool === "Edit" || tool === "Write") && !(await mayChange(target, input)))
      return refuse("The person didn't allow this change.");
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { ...input, [key]: target },
      },
    };
  };
}

const folderNote = (folders) =>
  folders.length
    ? `This person lets you use these folders on their computer:\n${folders.join("\n")}\nRead, Glob and Grep work inside them. Edit and Write ask the person first. What you read there isn't kept for your next message, so read it again when you need it, and only quote what the question needs.`
    : "You can't open files on this person's computer. They can choose folders for you in the QM app's menu, under Claude on This Computer.";

const toolCallsIn = ({ content }) =>
  content
    .filter(({ type, name }) => type === "tool_use" && name.startsWith(TOOL_PREFIX))
    .map(({ id, name, input }) => ({ id, name: name.slice(TOOL_PREFIX.length), arguments: input }));

async function terminalPath(signal) {
  signal.throwIfAborted();
  const { stdout, ...outcome } = await runShell(
    `"$SHELL" -ic 'printf "${PATH_MARK}%s\\n" "$PATH"'`,
    undefined,
    undefined,
    true,
    signal,
  );
  signal.throwIfAborted();
  const found = stdout.split(PATH_MARK).at(1)?.split("\n")[0];
  if (!found) throw new Error("Could not read your terminal's PATH.", { cause: outcome });
  return found;
}

function assertPlan({ subscriptionType, apiKeySource }) {
  if (subscriptionType) return;
  throw new Error(
    apiKeySource
      ? `Claude Code is signed in with an API key, which is billed per use. ${SIGN_IN}`
      : `Claude Code isn't signed in to a Claude plan. ${SIGN_IN}`,
  );
}

export async function askClaude(
  { messages, system, tools = [] },
  { cwd, folders, mayChange },
  abortController,
  onText = () => {},
) {
  const chosen = await folders();
  const approved = Promise.withResolvers();
  const turn = query({
    prompt: (async function* () {
      yield await approved.promise;
    })(),
    options: {
      pathToClaudeCodeExecutable: "claude",
      env: { ...loginEnv(await terminalPath(abortController.signal)), CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" },
      cwd,
      abortController,
      tools: [],
      ...(chosen.length
        ? {
            tools: FOLDER_TOOLS,
            hooks: { PreToolUse: [{ timeout: PERMISSION_SECONDS, hooks: [folderGate(folders, mayChange)] }] },
          }
        : {}),
      canUseTool: async (tool) =>
        tool.startsWith(TOOL_PREFIX)
          ? { behavior: "deny", message: "QM runs this tool.", interrupt: true }
          : { behavior: "deny", message: "Claude Code protects this file, so it can't be changed from QM." },
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      systemPrompt: [system, folderNote(chosen)].filter(Boolean).join("\n\n"),
      includePartialMessages: true,
      ...(tools.length ? handOver(tools) : {}),
    },
  });
  try {
    const account = await turn.accountInfo();
    assertPlan(account);
    approved.resolve({
      type: "user",
      message: {
        role: "user",
        content: messages.map((text, i) => ({
          type: "text",
          text,
          ...(i === messages.length - 1 ? { cache_control: { type: "ephemeral", ttl: "1h" } } : {}),
        })),
      },
      parent_tool_use_id: null,
    });
    let text = "";
    const toolCalls = [];
    for await (const message of turn) {
      if (message.type === "stream_event" && message.event.type === "message_start" && text) {
        text += "\n\n";
        onText("\n\n");
      }
      const delta = message.type === "stream_event" ? message.event.delta : undefined;
      if (delta?.type === "text_delta") {
        text += delta.text;
        onText(delta.text);
      }
      if (message.type === "assistant" && message.error === "authentication_failed") {
        const reason = message.message.content.map((part) => part.text).join("\n");
        throw new Error(`Claude's sign-in didn't work: ${reason}\n\nIf it keeps happening: ${SIGN_IN}`, {
          cause: message,
        });
      }
      if (message.type === "assistant") toolCalls.push(...toolCallsIn(message.message));
      if (message.type !== "result") continue;
      if (toolCalls.length) return { text, toolCalls, plan: account.subscriptionType };
      if (message.is_error)
        throw new Error(message.result || message.errors?.join("\n") || message.subtype, { cause: message });
      return { text: message.result, plan: account.subscriptionType };
    }
    throw new Error("Claude Code stopped before it answered.");
  } catch (error) {
    if (error.errorClass !== "executable_not_found") throw error;
    throw new Error("Claude Code isn't installed on this computer. Install it, then try again.", { cause: error });
  } finally {
    turn.close();
  }
}
