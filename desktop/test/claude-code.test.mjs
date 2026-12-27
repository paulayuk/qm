import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { askClaude, folderGate } from "../claude-code.mjs";

const standIn = (account) => `#!${process.execPath}
const reply = (message) => console.log(JSON.stringify(message));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { type, request, request_id, message } = JSON.parse(line);
  if (type === "control_request")
    reply({ type: "control_response", response: { subtype: "success", request_id, response: { account: ${JSON.stringify(account)} } } });
  if (type === "user" && JSON.stringify(message).includes("remember")) {
    const content = [{ type: "tool_use", id: "t1", name: "mcp__qm__memory", input: { action: "read" } }];
    reply({ type: "assistant", message: { content } });
    return reply({ type: "result", subtype: "error_during_execution", is_error: true });
  }
  if (type === "user" && JSON.stringify(message).includes("expired")) {
    reply({ type: "system", subtype: "api_retry", error: "authentication_failed" });
    return reply({ type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Login expired" }] } });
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
    askClaude(
      { system: "house rules", ...request },
      { cwd: home, folders: async () => [] },
      new AbortController(),
      (text) => streamed.push(text),
    );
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

  await assert.rejects(ask({ messages: ["expired"] }), /Login expired.*\/login/s);

  await rm(path.join(home, "heard"));
  await signIn({ apiKeySource: "/login managed key" });
  await assert.rejects(ask(), /billed per use/);
  await signIn({ tokenSource: "none" });
  await assert.rejects(ask(), /isn't signed in/);
  await assert.rejects(access(path.join(home, "heard")), { code: "ENOENT" });
});

test("Claude reaches only the chosen folders, not through links, and asks before a change", async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "qm-folders-")));
  t.after(() => rm(root, { recursive: true }));
  const [chosen, other] = [path.join(root, "chosen"), path.join(root, "chosen-not")];
  await Promise.all([mkdir(chosen), mkdir(other)]);
  await Promise.all([writeFile(path.join(other, "key"), "secret"), symlink(other, path.join(chosen, "link"))]);
  await symlink(path.join(other, "made"), path.join(chosen, "dangling"));
  let folders = [chosen];
  const asked = [];
  const gate = folderGate(
    async () => folders,
    async (file) => asked.push(file) > 1,
  );
  const decide = async (tool_name, tool_input) =>
    (await gate({ tool_name, tool_input })).hookSpecificOutput.permissionDecision;
  const file = path.join(chosen, "new", "notes.md");
  assert.equal(await decide("Read", { file_path: file }), "allow");
  assert.equal(await decide("Grep", { pattern: "launch" }), "allow");
  for (const file_path of [
    path.join(other, "key"),
    "../chosen-not/key",
    path.join(chosen, "link", "key"),
    path.join(chosen, "dangling"),
    root,
  ])
    for (const tool of ["Read", "Write"]) assert.equal(await decide(tool, { file_path, content: "" }), "deny");
  for (const pattern of [`${other}/*`, "../*", "~/*"]) assert.equal(await decide("Glob", { pattern }), "deny");
  assert.equal(await decide("Bash", { command: "ls" }), "deny");
  assert.deepEqual(asked, []);
  assert.equal(await decide("Write", { file_path: file, content: "" }), "deny");
  assert.equal(await decide("Write", { file_path: file, content: "" }), "allow");
  assert.deepEqual(asked, [file, file]);
  folders = [];
  assert.equal(await decide("Read", { file_path: file }), "deny");
});
