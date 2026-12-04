import { execFile } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Project } from "../config.ts";
import { expand } from "../paths.ts";
import { redact } from "../redact.ts";
import type { PrRef } from "./worktree.ts";

const run = promisify(execFile);
/** Without the bot's own environment: hooks and builds never see your Slack tokens. */
const env = () => Object.fromEntries(["PATH", "HOME", "SSH_AUTH_SOCK", "LANG"].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
const exec = async (cwd: string, bin: string, ...args: string[]) => (await run(bin, args, { cwd, env: env(), timeout: 300_000, maxBuffer: 20 * 1_048_576 })).stdout;
const git = (cwd: string, ...args: string[]) => exec(cwd, "git", ...args);

/** What the bot itself does with a finished change, each step after your yes. Claude does none of it. */
export interface Commits {
  changed(dir: string): Promise<string[]>;
  build(dir: string, project: Project | undefined, files: string[]): Promise<Build>;
  /** Stages exactly these files and returns the diff to be committed. */
  stage(dir: string, files: string[]): Promise<string>;
  identity(dir: string): Promise<string>;
  commit(dir: string, message: string): Promise<string>;
  base(dir: string, project: Project | undefined, pr: PrRef | null): Promise<string | null>;
  push(dir: string, branch: string): Promise<void>;
  /** Opens a pull request for the pushed branch; returns its link. */
  openPr(dir: string, branch: string, base: string, message: string): Promise<string>;
}

/** ok is null when no build was run; the note says why. */
export interface Build {
  ok: boolean | null;
  note: string;
}

async function build(dir: string, project: Project | undefined, files: string[]): Promise<Build> {
  const skip = (why: string): Build => ({ ok: null, note: `⚠️ Build not checked: ${why}.` });
  if (!project) return skip("this isn't one of your project folders");
  const stack = join(dir, project.stack_dir);
  if (!existsSync(join(stack, "package.json"))) return skip("there's no package.json");
  // `npm run` executes whatever the script says, so only a plain TypeScript compile is run unasked.
  if (files.some((f) => /(^|\/)package\.json$/.test(f))) return skip("package.json changed");
  const scripts = (JSON.parse(readFileSync(join(stack, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
  if (!/^tsc( --?[A-Za-z][\w-]*( [\w./]+)?)*$/.test(scripts.build ?? "") || scripts.prebuild || scripts.postbuild) return skip("the build script is more than a plain tsc");
  // A fresh worktree has no dependencies: borrow the ones in your clone, only for the length of the build.
  const modules = join(stack, "node_modules");
  const own = join(expand(project.repo_path), project.stack_dir, "node_modules");
  const borrowed = !existsSync(modules) && existsSync(own);
  if (borrowed) symlinkSync(own, modules);
  try {
    await exec(stack, "npm", "run", "build");
    return { ok: true, note: "✅ `npm run build` passed." };
  } catch (err) {
    const e = err as Error & { stdout?: string; stderr?: string };
    return { ok: false, note: redact(`${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message).slice(-1200) };
  } finally {
    if (borrowed) unlinkSync(modules);
  }
}

export const commits: Commits = {
  async changed(dir) {
    const out = await git(dir, "status", "--porcelain", "-z", "--untracked-files=all", "--no-renames");
    return out.split("\0").filter(Boolean).map((line) => line.slice(3));
  },
  build,
  async stage(dir, files) {
    await git(dir, "add", "-A", "--", ...files);
    return git(dir, "diff", "--cached", "--no-color", "--no-ext-diff");
  },
  async identity(dir) {
    const [name, email] = await Promise.all(["user.name", "user.email"].map(async (k) => (await git(dir, "config", k)).trim()));
    return `${name} <${email}>`;
  },
  async commit(dir, message) {
    await git(dir, "commit", "-m", message);
    return (await git(dir, "rev-parse", "--short", "HEAD")).trim();
  },
  async base(dir, project, pr) {
    if (!pr) return project?.base_branch ?? null;
    const v = JSON.parse(await exec(dir, "gh", "pr", "view", String(pr.number), "--repo", pr.repo, "--json", "state,headRefName,baseRefName,isCrossRepository")) as { state: string; headRefName: string; baseRefName: string; isCrossRepository: boolean };
    if (v.isCrossRepository) return null;
    return v.state === "OPEN" ? v.headRefName : v.baseRefName;
  },
  async push(dir, branch) {
    if (!branch.startsWith("agent/")) throw new Error("Only an agent branch is pushed.");
    await git(dir, "push", "-u", "origin", branch);
  },
  async openPr(dir, branch, base, message) {
    const [title, ...body] = message.split("\n");
    return (await exec(dir, "gh", "pr", "create", "--head", branch, "--base", base, "--title", title!, "--body", body.join("\n").trim() || title!)).trim().split("\n").at(-1)!;
  },
};

/** Your commit, in your name: any line crediting an assistant is dropped. */
export const commitMessage = (text: string) =>
  redact(text).split("\n").filter((l) => !/co-authored-by|anthropic|\bclaude\b|generated (with|by)/i.test(l)).join("\n").trim().slice(0, 1500);
