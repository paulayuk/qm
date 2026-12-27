import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { askClaude } from "../claude-code.mjs";

const standIn = (account) => `#!${process.execPath}
const reply = (message) => console.log(JSON.stringify(message));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { type, request, request_id, message } = JSON.parse(line);
  if (type === "control_request")
    reply({ type: "control_response", response: { subtype: "success", request_id, response: { account: ${JSON.stringify(account)} } } });
  if (type === "user" && JSON.stringify(message).includes("remember")) {
    const content = [{ type: "tool_use", id: "t1", name: "mcp__qm__memory", input: { action: "read" } }];
    reply({ type: "assistant", message: { content } });
    return reply({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "tool_use" } } });
  }
  if (type === "user") {
    require("node:fs").writeFileSync("heard", "");
    const heard = { message: JSON.stringify(message.content), key: process.env.ANTHROPIC_API_KEY, noFiles: process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS, tools: process.argv.find((arg) => arg.startsWith("--tools=")) };
    reply({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } });
    reply({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(heard) });
  }
});`;

test("answers only with the person's own Claude plan, found on their terminal's PATH, with no tools or API key", async (t) => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "qm-claude-")));
  t.after(() => rm(home, { recursive: true }));
  mock.method(os, "userInfo", () => ({ shell: "/bin/bash", homedir: home, username: "person" }));
  process.env.ANTHROPIC_API_KEY = "billed-key";
  const streamed = [];
  const ask = (request = { messages: ["hello"] }) =>
    askClaude({ system: "house rules", ...request }, home, new AbortController(), (text) => streamed.push(text));
  const bin = path.join(home, "bin");
  await mkdir(bin);
  await writeFile(path.join(home, ".bashrc"), `echo welcome\nexport PATH="${bin}"\n`);
  await assert.rejects(ask(), /isn't installed/);

  const signIn = (account) => writeFile(path.join(bin, "claude"), standIn(account), { mode: 0o755 });
  await signIn({ subscriptionType: "Claude Max" });
  const { text, plan } = await ask();
  assert.equal(plan, "Claude Max");
  const heard = JSON.parse(text);
  assert.match(heard.message, /hello/);
  assert.equal(heard.key, undefined);
  assert.equal(heard.noFiles, "1");
  assert.equal(heard.tools, "--tools=");
  assert.deepEqual(streamed, ["Hi"]);

  const tools = [{ name: "memory", description: "Shared memory", inputSchema: { type: "object" } }];
  const { toolCalls } = await ask({ messages: ["remember"], tools });
  assert.deepEqual(toolCalls, [{ id: "t1", name: "memory", arguments: { action: "read" } }]);

  await rm(path.join(home, "heard"));
  await signIn({ apiKeySource: "/login managed key" });
  await assert.rejects(ask(), /billed per use/);
  await signIn({ tokenSource: "none" });
  await assert.rejects(ask(), /isn't signed in/);
  await assert.rejects(access(path.join(home, "heard")), { code: "ENOENT" });
});
