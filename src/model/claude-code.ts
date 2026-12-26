import type { Api, Model } from "@earendil-works/pi-ai";

export const CLAUDE_CODE_MODEL_ID = "claude-code";
export const CLAUDE_CODE_PROVIDER = "claude-code";
export const CLAUDE_CODE_NAME = "Claude on this computer";

export const CLAUDE_CODE_MODEL: Model<Api> = {
  id: CLAUDE_CODE_MODEL_ID,
  name: CLAUDE_CODE_NAME,
  api: CLAUDE_CODE_PROVIDER,
  provider: CLAUDE_CODE_PROVIDER,
  baseUrl: "claude-code://this-computer",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 32_000,
};
