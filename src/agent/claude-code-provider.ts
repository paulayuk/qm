import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Message,
  type Model,
  type TextContent,
} from "@earendil-works/pi-ai";
import { CLAUDE_CODE_MODEL } from "../model/claude-code.ts";
import { KEYLESS_ENDPOINT } from "../model/custom-providers.ts";
import type { ProviderErrorInfo } from "../model/provider-capture.ts";
import type { DesktopClaude } from "../surfaces/desktop-calls.ts";
import { errMessage } from "../util/errors.ts";

const SYSTEM_PROMPT =
  "You are Claude, answering in a QM chat. Everyone in the chat can read your answer. You run on the computer of the person who sent the latest message. You have no tools here: you can't open files, run commands, browse the web, or read QM's memory. Say so if you are asked to. Attached files and images don't reach you. When a chat already has messages, they come first as a JSON list, and the entries with the role assistant are earlier answers in this chat.";

const NO_DESKTOP_TEXT =
  "Claude on this computer answers only messages you send yourself from the QM desktop app. Open this chat there, or choose another model.";

function textOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part): part is TextContent => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function promptFrom(messages: readonly Message[]): string {
  const spoken = messages
    .filter((message) => message.role !== "toolResult")
    .map((message) => ({ role: message.role, text: textOf(message) }))
    .filter((message) => message.text.trim());
  const answered = spoken.findLastIndex((message) => message.role === "assistant") + 1;
  const latest = spoken
    .slice(answered)
    .map((message) => message.text)
    .join("\n\n");
  return answered ? `Earlier in this chat:\n${JSON.stringify(spoken.slice(0, answered))}\n\n${latest}` : latest;
}

export function claudeCodeProvider(ask: DesktopClaude | undefined, onRequest: () => void) {
  const streamSimple = (
    model: Model<Api>,
    context: { messages: Message[] },
    options?: { signal?: AbortSignal | undefined },
  ) => {
    const stream = createAssistantMessageEventStream();
    const block: TextContent = { type: "text", text: "" };
    const message: AssistantMessage & { providerError?: ProviderErrorInfo } = {
      role: "assistant",
      content: [block],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    const add = (delta: string) => {
      if (!delta) return;
      block.text += delta;
      stream.push({ type: "text_delta", contentIndex: 0, delta, partial: message });
    };
    const answer = async () => {
      if (!ask) throw new Error(NO_DESKTOP_TEXT);
      onRequest();
      stream.push({ type: "start", partial: message });
      stream.push({ type: "text_start", contentIndex: 0, partial: message });
      const text = await ask({ system: SYSTEM_PROMPT, prompt: promptFrom(context.messages) }, add, options?.signal);
      if (text.startsWith(block.text)) add(text.slice(block.text.length));
      block.text = text;
      stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
      stream.push({ type: "done", reason: "stop", message });
    };
    answer().catch((error: unknown) => {
      const reason = options?.signal?.aborted ? "aborted" : "error";
      Object.assign(message, {
        stopReason: reason,
        errorMessage: errMessage(error),
        ...(reason === "error" ? { providerError: { type: "own_computer" } } : {}),
      });
      stream.push({ type: "error", reason, error: message });
    });
    return stream;
  };
  return {
    api: CLAUDE_CODE_MODEL.api,
    apiKey: KEYLESS_ENDPOINT,
    models: [CLAUDE_CODE_MODEL],
    streamSimple,
  };
}
