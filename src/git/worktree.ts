import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Project } from "../config.ts";
import { expand } from "../paths.ts";

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run("git", ["-C", cwd, ...args], { timeout: 120_000 })).stdout.trim();

export function branchName(description: string, id: number | string): string {
  const slug = description.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
  return `agent/${slug || "change"}-${id}`;
}

/** A fresh checkout of the base branch, so your own working copy is never touched. */
export async function createWorktree(root: string, name: string, project: Project, branch: string): Promise<string> {
  const repo = expand(project.repo_path);
  const dir = join(expand(root), `${name}-${Date.now()}`);
  mkdirSync(expand(root), { recursive: true });
  const fetched = await git(repo, "fetch", "origin", project.base_branch).then(() => true, () => false);
  const base = fetched ? `origin/${project.base_branch}` : project.base_branch;
  await git(repo, "worktree", "add", "-b", branch, dir, base);
  return dir;
}

export interface PrRef {
  repo: string;
  number: number;
}

export function prRef(text: string): PrRef | null {
  const m = text.match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/);
  return m ? { repo: m[1]!, number: Number(m[2]) } : null;
}

/** A checkout of a pull request's own code, made from your local clone of that repository. */
export async function createPrWorktree(root: string, clones: string[], pr: PrRef, branch: string): Promise<string> {
  const wanted = new RegExp(`[/:]${pr.repo.replaceAll(".", "\\.")}(\\.git)?/?$`, "i");
  for (const clone of clones.map(expand)) {
    const origin = await git(clone, "remote", "get-url", "origin").catch(() => "");
    if (!wanted.test(origin)) continue;
    const dir = join(expand(root), `${pr.repo.split("/")[1]}-pr${pr.number}-${Date.now()}`);
    mkdirSync(expand(root), { recursive: true });
    await git(clone, "fetch", "origin", `pull/${pr.number}/head`);
    await git(clone, "worktree", "add", "-b", branch, dir, "FETCH_HEAD");
    return dir;
  }
  // Never fall back to another repository: the fix would land in the wrong place.
  throw new Error(`I have no local clone of ${pr.repo}. Add its folder to a project's code_paths.`);
}

/** Removes old worktrees that have nothing uncommitted. `git worktree remove` refuses dirty ones. */
export async function collectWorktrees(root: string, maxAgeDays = 7): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(expand(root));
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!/-\d{13}$/.test(name)) continue;
    const dir = join(expand(root), name);
    if (Date.now() - statSync(dir).mtimeMs < maxAgeDays * 86_400_000) continue;
    const ok = await git(dir, "worktree", "remove", dir).then(() => true, () => false);
    if (ok) removed++;
  }
  return removed;
}
