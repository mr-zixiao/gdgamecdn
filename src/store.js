import { access, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

export async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Atomic JSON write: a crash never leaves a half-written file behind. */
export async function writeJson(file, data) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data), "utf8");
  await rename(tmp, file);
}

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** Delete detail files whose ids are no longer in the ranking. */
export async function pruneDetailFiles(dir, keepIds) {
  let removed = 0;
  const files = await readdir(dir).catch(() => []);
  for (const name of files) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!keepIds.has(id)) {
      await unlink(path.join(dir, name)).catch(() => {});
      removed++;
    }
  }
  return removed;
}
