import { query } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { loginEnv, runShell } from "./shell.mjs";

const PATH_MARK = "qm-path:";
const TOOL_PREFIX = "mcp__qm__";

function handOver(tools) {
  const instance = new McpServer({ name: "qm", version: "1.0.0" }, { capabilities: { tools: {} } });
  instance.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  instance.server.setRequestHandler(CallToolRequestSchema, () => new Promise(() => {}));
  return {
    mcpServers: { qm: { type: "sdk", name: "qm", instance, alwaysLoad: true } },
    maxTurns: 1,
    allowedTools: tools.map(({ name }) => `${TOOL_PREFIX}${name}`),
  };
}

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
      ? "Claude Code is signed in with an API key, which is billed per use. Run claude in your terminal, type /login and choose your Claude plan."
      : "Claude Code isn't signed in to a Claude plan. Run claude in your terminal, type /login and choose your Claude plan.",
  );
}

export async function askClaude({ messages, system, tools = [] }, cwd, abortController, onText) {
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
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      ...(system ? { systemPrompt: system } : {}),
      ...(onText ? { includePartialMessages: true } : {}),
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
      const delta = message.type === "stream_event" ? message.event.delta : undefined;
      if (delta?.type === "text_delta") {
        text += delta.text;
        onText(delta.text);
      }
      if (message.type === "assistant") toolCalls.push(...toolCallsIn(message.message));
      if (delta?.stop_reason === "tool_use" && toolCalls.length)
        return { text, toolCalls, plan: account.subscriptionType };
      if (message.type !== "result") continue;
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
