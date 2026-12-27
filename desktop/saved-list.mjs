import { app } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const fileFor = (name) => path.join(app.getPath("userData"), name);

export async function savedList(name) {
  try {
    return JSON.parse(await readFile(fileFor(name), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export async function saveList(name, list) {
  const saving = `${fileFor(name)}.tmp`;
  await writeFile(saving, JSON.stringify(list), { mode: 0o600 });
  await rename(saving, fileFor(name));
  return list;
}
