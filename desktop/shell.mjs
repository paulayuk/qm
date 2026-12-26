import { spawn } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const RESULT_TEXT_LIMIT = 100_000;
const PROFILE = readFileSync(path.join(import.meta.dirname, "shell.sb"), "utf8");
const running = new Set();

function kill(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function capture(stream) {
  const half = RESULT_TEXT_LIMIT / 4;
  let head = "";
  let tail = "";
  let total = 0;
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    total += chunk.length;
    if (head.length < half) {
      const room = half - head.length;
      head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    tail = (tail + chunk).slice(-half);
  });
  return () => {
    const dropped = total - head.length - tail.length;
    return dropped > 0
      ? `${head}\n[${dropped} characters omitted: computer.run keeps the first and last ${half}]\n${tail}`
      : head + tail;
  };
}

export function loginEnv(searchPath) {
  const { shell, homedir, username } = os.userInfo();
  const tmp = realpathSync(os.tmpdir());
  return Object.fromEntries(
    Object.entries({
      HOME: homedir,
      USER: username,
      LOGNAME: username,
      SHELL: shell,
      TMPDIR: tmp,
      TMPPREFIX: path.join(tmp, "zsh"),
      LANG: process.env.LANG ?? "en_US.UTF-8",
      PATH: searchPath,
    }).filter(([, value]) => value),
  );
}

export function runShell(command, cwd, deadline, unsandboxed = false, signal = undefined) {
  const { shell, homedir } = os.userInfo();
  const env = loginEnv("/usr/bin:/bin:/usr/sbin:/sbin");
  if (cwd !== undefined && !statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    return Promise.reject(new Error(`No such directory: ${cwd}`));
  return new Promise((resolve, reject) => {
    const login = [shell, "-lc", command];
    const [file, ...args] = unsandboxed ? login : ["sandbox-exec", "-D", `TMP=${env.TMPDIR}`, "-p", PROFILE, ...login];
    const child = spawn(file, args, {
      cwd: cwd ?? homedir,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(child);
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    let timedOut = false;
    const stop = () => kill(child);
    signal?.addEventListener("abort", stop);
    const timer =
      deadline === undefined
        ? undefined
        : setTimeout(
            () => {
              timedOut = true;
              stop();
            },
            Math.max(1, deadline - Date.now()),
          );
    child.on("error", (error) => {
      clearTimeout(timer);
      running.delete(child);
      reject(error);
    });
    child.on("close", (exitCode, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      running.delete(child);
      resolve({ exitCode, signal: exitSignal, timedOut, stdout: stdout(), stderr: stderr() });
    });
  });
}

export function stopShell() {
  for (const child of running) kill(child);
}
