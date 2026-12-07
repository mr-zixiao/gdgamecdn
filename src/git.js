import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function run(cwd, args) {
  try {
    return await exec("git", args, { cwd, maxBuffer: 20 * 1024 * 1024 });
  } catch (err) {
    const detail = (err.stderr || err.stdout || err.message || "").trim();
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

/**
 * Stage data/, commit if anything changed, then push.
 * Requires git credentials to be configured (locally or via GITHUB_TOKEN in Actions).
 */
export async function gitPush({ cwd, message }) {
  await run(cwd, ["add", "-A", "data"]);
  const { stdout: status } = await run(cwd, ["status", "--porcelain", "--", "data"]);
  if (!status.trim()) return { committed: false, reason: "no changes" };

  await run(cwd, ["commit", "-m", message, "--", "data"]);

  const { stdout: branchOut } = await run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchOut.trim();
  if (branch !== "HEAD") {
    await run(cwd, ["push", "origin", branch]);
  } else {
    // Detached HEAD (common in CI): push explicitly to the ref we were given.
    const target = process.env.GITHUB_REF_NAME || process.env.GITHUB_HEAD_REF;
    if (!target) throw new Error("detached HEAD and no GITHUB_REF_NAME; check out a branch first");
    await run(cwd, ["push", "origin", `HEAD:${target}`]);
  }
  return { committed: true };
}
