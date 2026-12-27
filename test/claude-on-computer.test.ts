import "./support/auto-fake-sprites.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createServer } from "../src/api/server.ts";
import { userFacingFailureText } from "../plugins/chassis/src/failure-copy.ts";
import { buildApp } from "../src/wiring.ts";
import { stopAtEnd } from "./support/build-app.ts";
import { browserSessionCookie, browserSessionDeps } from "./support/browser-session.ts";
import { testConfig } from "./support/test-config.ts";

const built = stopAtEnd(
  buildApp(testConfig({ signingSecret: "claude-on-computer-signing-secret-01234", modelId: "claude-code" })),
);
built.runtime.start();
const server = createServer(built.app, { ...built, ...browserSessionDeps });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const announced: string[] = [];
const stops: string[] = [];
built.sessionStateBus.subscribe(({ ui }) => {
  if (ui?.kind === "desktop" && ui.claude) (ui.stop ? stops : announced).push(ui.callId);
});
async function next<T>(read: () => T | undefined): Promise<T> {
  for (let i = 0; i < 500; i++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("nothing arrived");
}
const post = async (path: string, body: unknown, user = "alice") => {
  const response = await fetch(`${base}/api/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: browserSessionDeps.portalUrl,
      cookie: browserSessionCookie(user),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const desktopClientId = randomUUID();
const threadRef = `web:alice:${randomUUID()}`;
const send = (text: string, from: object = { desktopClientId }) => post("turn", { text, threadRef, ...from });

test("a chat message is answered by the sender's own computer, streamed, saved, and stopped on request", async () => {
  const first = await send("What is QM?");
  const call = await next(() => announced.shift());
  assert.equal((await post(`desktop/calls/${call}/claim`, { desktopClientId }, "bob")).status, 404);
  const claim = await post(`desktop/calls/${call}/claim`, { desktopClientId });
  assert.match(claim.body.args.messages.at(-1), /What is QM\?/);
  assert.equal((await post(`desktop/calls/${call}/partial`, { desktopClientId, text: "forged" }, "bob")).status, 404);
  await post(`desktop/calls/${call}/partial`, { desktopClientId, text: "A shared " });
  await next(() => built.turnStream!.snapshot(first.body.runId) === "A shared " || undefined);
  await post(`desktop/calls/${call}/result`, { desktopClientId, result: { content: "A shared workspace." } });

  await built.runs.waitFor(first.body.runId, 10_000);
  const project = { name: "Launch", instructions: "Answer in French.", sharedMemory: true };
  const made = await built.app.personas!.create("alice", project);
  assert.ok(made.status === "ok");
  await built.app.personas!.assign("alice", (await built.sessions.getByThread(threadRef))!, made.value.id);
  const second = await send("Say more");
  const followUp = await next(() => announced.shift());
  const { args } = (await post(`desktop/calls/${followUp}/claim`, { desktopClientId })).body;
  assert.deepEqual(args.messages.slice(0, 1), claim.body.args.messages);
  assert.match(args.system, /Launch.*Save only what someone asks you to remember\..*Answer in French\./s);
  assert.match(args.messages.join(), /A shared workspace\..*Say more/s);
  await post(`runs/${second.body.runId}/signal`, { kind: "abort" });
  assert.equal(await next(() => stops.shift()), followUp);
});

test("a request the page missed is sent again, a failure is shown once, and a browser is told to use the desktop app", async () => {
  const failed = await send("Hello");
  const missedWhileReconnecting = await next(() => announced.shift());
  const call = await next(() => announced.shift());
  assert.equal(call, missedWhileReconnecting);
  await post(`desktop/calls/${call}/claim`, { desktopClientId });
  await post(`desktop/calls/${call}/result`, {
    desktopClientId,
    result: { content: "Claude Code isn't installed on this computer.", isError: true },
  });
  const { result } = await built.runs.waitFor(failed.body.runId, 10_000);
  assert.equal(userFacingFailureText(result!), "Claude Code isn't installed on this computer.");
  assert.equal(announced.length, 0);

  const browser = await send("Hello", {});
  assert.match(JSON.stringify(await built.runs.waitFor(browser.body.runId, 10_000)), /QM desktop app/);
});

test("a colleague's message sent mid-answer never runs on the first person's Claude", async () => {
  const mine = await send("Summarize the plan");
  const call = await next(() => announced.shift());
  await post(`desktop/calls/${call}/claim`, { desktopClientId });
  await built.signals.send(mine.body.runId, {
    kind: "steer",
    text: "And mine",
    ts: "1",
    request: {
      surface: "web",
      actor: { externalId: "bob" },
      conversation: { kind: "dm", threadRef },
      text: "And mine",
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await post(`desktop/calls/${call}/result`, { desktopClientId, result: { content: "Done." } });
  const { result } = await built.runs.waitFor(mine.body.runId, 10_000);
  assert.equal(result!.reply, "Done.");
  assert.equal(announced.length, 0);
});

test("Claude on the computer saves memory and files that a later chat finds, and can use nothing else", async () => {
  const ask = async (user: string, text: string, ...toolCalls: Array<{ name: string; arguments: object }>) => {
    const { body } = await post("turn", { text, threadRef: `web:${user}:${randomUUID()}`, desktopClientId }, user);
    const heard = [];
    for (const step of [...toolCalls, undefined]) {
      const call = await next(() => announced.shift());
      heard.push((await post(`desktop/calls/${call}/claim`, { desktopClientId }, user)).body.args);
      const result = { content: step ? "" : "Done.", ...(step ? { toolCalls: [{ id: randomUUID(), ...step }] } : {}) };
      await post(`desktop/calls/${call}/result`, { desktopClientId, result }, user);
    }
    return { heard, result: (await built.runs.waitFor(body.runId, 10_000)).result! };
  };
  const saved = await ask(
    "alice",
    "Remember the launch and write it down",
    { name: "memory", arguments: { action: "add", facts: [{ text: "The launch is on 9 March." }] } },
    {
      name: "attach",
      arguments: { files: [{ name: "launch.md", text: `Launch at noon.${" ".repeat(210_000)}Bring cake.` }] },
    },
  );
  assert.deepEqual(saved.heard[0].tools.map(({ name }: { name: string }) => name).sort(), [
    "attach",
    "files",
    "history",
    "memory",
  ]);
  const [file] = saved.result.attachments!;
  assert.equal(file!.name, "launch.md");
  const readFile = { name: "files", arguments: { action: "read", path: `shared/files/${file!.artifactId}/launch.md` } };
  const found = await ask(
    "alice",
    "When is it?",
    { name: "memory", arguments: { action: "search", query: "launch" } },
    readFile,
    { ...readFile, arguments: { ...readFile.arguments, offset: 209_000 } },
    { name: "files", arguments: { action: "write", path: "notes.md", content: "x" } },
    { name: "execute", arguments: { command: "ls" } },
  );
  const outputs = ({ heard }: typeof found) =>
    heard.slice(1).map(({ messages }) => JSON.parse(messages.at(-1)).text as string);
  const answers = outputs(found);
  assert.match(answers[0]!, /9 March/);
  assert.match(answers[1]!, /Launch at noon\..*read on with offset/s);
  assert.match(answers[2]!, /^[^L]*Bring cake\.$/);
  assert.match(answers[3]!, /expected "read"/);
  assert.match(answers[4]!, /not found/);
  assert.equal(found.result.reply, "Done.");
  assert.match(outputs(await ask("bob", "Open it", readFile))[0]!, /not found|no such/i);
});
