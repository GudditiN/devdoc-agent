import { readFileSync } from "node:fs";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { ownProfileRefusal } from "../aws/direct.ts";
import { looksSecret } from "../redact.ts";
import { type BashContext, type Decision, allow, ask, classifyBash, deny } from "./bash.ts";
import { keyProject } from "../jira/client.ts";
import { infraRisks } from "./infra.ts";
import { envNames, inside, isEnvFile, isSecretFile, realish } from "./paths.ts";
import { tokenize } from "./shell.ts";

export const NOTES_PREFIX = "mcp__devdoc__";
export const AWS_TOOL = "mcp__aws__read";
export const JIRA_PREFIX = "mcp__jira__";

export interface GuardContext extends BashContext {
  /** Your own profiles are in use: AWS goes only through the bot's read-only tool. */
  awsDirect?: boolean;
  /** Gets one profile's read-only credentials when a command first needs them. A message means it can't. */
  awsReady?: (profile: string) => Promise<string | null>;
  /** Where Edit and Write may act (a worktree), or null when nothing may be edited. */
  writeRoot: string | null;
  notes: { enabled: boolean; defaultExpiry: string };
  /** The Slack message and thread: only note links that appear here are read without asking. */
  conversation: string;
  prodProfiles: string[];
  /** Slack history may be searched: only for your own questions. */
  slack?: boolean;
  /** Plain edits in the worktree need no approval; committing is asked once, afterwards, by the bot. */
  autoEdit?: boolean;
  /** A standup or summary: it only rewrites what it is given, so every tool is refused. */
  writing?: boolean;
  /** Jira tools: only these Jira projects (from `projects.*.jira_project`) can be read or written. */
  jira: { enabled: boolean; writes: boolean; projects: string[] };
  /** True when you asked directly: note writes may then be requested outside the change stage. */
  noteWrites?: boolean;
}

export interface ApprovalRequest {
  tool: string;
  reason: string;
  detail: string;
  danger: boolean;
  prod: boolean;
}

export type RequestApproval = (request: ApprovalRequest, signal: AbortSignal) => Promise<boolean>;

/** The most text an approval can show in full. Anything longer is refused, never approved unseen. */
export const MAX_APPROVAL_CHARS = 24_000;

/** Files that decide what a build, a hook or a pipeline runs: editing one is always asked. */
const RUNS_CODE = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig[\w.-]*\.json|cdk\.json|Makefile|Dockerfile[\w.-]*|[\w.-]+\.config\.[cm]?[jt]s|[\w.-]+\.sh|\.[\w-]*rc(\.[\w]+)?)$|(^|\/)\.(husky|github)\//;

type Input = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function classify(tool: string, input: Input, ctx: GuardContext): Decision {
  if (tool === "StructuredOutput") return allow;
  if (ctx.writing) return deny("This task only writes from the material given.");
  if (tool === "Bash") {
    if (input.dangerouslyDisableSandbox) return deny("Not allowed.");
    if (ctx.autoEdit && /(^|[;&|]\s*)(git(\s+-C\s+\S+)?\s+(commit|push)|gh\s+pr\s+create)\b/.test(str(input.command))) return deny("Don't commit, push or open a pull request: the owner is asked once you finish.");
    if (ctx.awsDirect && tokenize(str(input.command))?.[0] === "aws") return deny(`Run AWS commands with the ${AWS_TOOL} tool.`);
    return envNameRequest(str(input.command), ctx) ?? classifyBash(str(input.command), ctx);
  }
  if (tool === "Read" || tool === "Grep" || tool === "Glob") {
    for (const pattern of [tool === "Glob" ? str(input.pattern) : "", str(input.glob)]) {
      if (/^[/~]|\.\./.test(pattern)) return deny("Use a relative pattern inside an allowed directory.");
    }
    const target = str(input.file_path) || str(input.path) || ctx.cwd;
    const path = realish(target, ctx.cwd);
    if (tool === "Read" && isEnvFile(path) && inside(path, ctx.readRoots)) return namesOnly(path);
    if (isSecretFile(path) || isSecretFile(str(input.glob))) return deny("Credential and env files are never read.");
    return inside(path, ctx.readRoots) ? allow : deny(`Only these directories can be read: ${ctx.readRoots.join(", ")}`);
  }
  if (tool === "Edit" || tool === "Write") {
    if (ctx.stage === "check") return deny("The check stage is read-only. Describe the change as proposed_change instead.");
    if (!ctx.writeRoot) return deny("This run has no worktree to edit.");
    const path = realish(str(input.file_path), ctx.cwd);
    if (!inside(path, [ctx.writeRoot])) return deny(`Edit only files inside the worktree ${ctx.writeRoot}.`);
    if (isEnvFile(path)) return deny("Env files are never written. List the variable names to add, with placeholders, for the owner to set.");
    if (/\/\.(git|claude)(\/|$)/.test(path) || isSecretFile(path)) return deny("That file is protected.");
    const risks = tool === "Edit" ? infraRisks(str(input.old_string), str(input.new_string)) : infraRisks(current(path), str(input.content));
    const name = path.slice(realish(ctx.writeRoot, "/").length + 1);
    if (ctx.autoEdit && !risks.length && !RUNS_CODE.test(name)) return allow;
    return ask(`${tool} ${name}${risks.length ? `. Careful: this ${risks.join("; ")}` : ""}`, risks.length > 0);
  }
  if (tool === AWS_TOOL) {
    if (!ctx.awsDirect) return deny("That tool is not available.");
    const refusal = ownProfileRefusal(str(input.command), ctx.awsProfiles);
    return refusal ? deny(refusal) : allow;
  }
  if (tool === "mcp__slack__file") return ctx.slack ? allow : deny("Slack files are only opened for the owner's own questions.");
  if (tool === "mcp__slack__search") return ctx.slack ? allow : deny("Slack history can only be searched for the owner's own questions.");
  if (tool.startsWith(NOTES_PREFIX)) return classifyNote(tool.slice(NOTES_PREFIX.length), input, ctx);
  if (tool.startsWith(JIRA_PREFIX)) return classifyJira(tool.slice(JIRA_PREFIX.length), input, ctx);
  return deny(`${tool} is not available to this agent.`);
}

/** Reads stay inside the configured Jira projects. Writes need the setting, the right stage and your Approve. */
function classifyJira(name: string, input: Input, ctx: GuardContext): Decision {
  if (!ctx.jira.enabled) return deny("Jira is turned off.");
  const project = name === "search" || name === "create_issue" ? str(input.project) : (keyProject(str(input.key)) ?? "");
  if (!project || !ctx.jira.projects.includes(project)) return deny(`Only these Jira projects can be used: ${ctx.jira.projects.join(", ")}`);
  if (name === "search" || name === "get") return allow;
  if (name !== "create_issue" && name !== "comment" && name !== "transition") return deny(`jira ${name} is not available.`);
  if (!ctx.jira.writes) return deny("Jira writes are turned off (jira.allow_writes). Describe it as proposed_change instead.");
  if (ctx.stage === "check" && !ctx.noteWrites) return deny("The check stage cannot change Jira. Describe it as proposed_change instead.");
  if (looksSecret(JSON.stringify(input))) return deny("This looks like it contains a credential. Remove it.");
  return ask(`Jira: ${name.replaceAll("_", " ")} in ${project} (visible to everyone on that project)`, false);
}

/** The answer to any attempt to look into an env file. It is a "deny" so nothing ever opens the file. */
function namesOnly(path: string): Decision {
  return deny(`Env values are never read. Variable names in this file: ${envNames(path).join(", ") || "none found"}. Work from the names only.`);
}

/** `env-names <file>` isn't a program: the guard answers it itself, because Read is blocked before it gets here. */
function envNameRequest(command: string, ctx: GuardContext): Decision | null {
  const words = tokenize(command);
  if (words?.[0] !== "env-names") return null;
  const path = words.length === 2 ? realish(words[1]!, ctx.cwd) : "";
  return path && isEnvFile(path) && inside(path, ctx.readRoots) ? namesOnly(path) : deny("Usage: env-names <path to one env file inside the repositories>");
}

/** What a file holds now; empty when it is new. */
function current(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Notes live on a third-party service and anyone with the link can read them. */
function classifyNote(name: string, input: Input, ctx: GuardContext): Decision {
  if (!ctx.notes.enabled) return deny("Notes are turned off.");
  if (name === "get_shared_document" || name === "list_comments" || name === "list_versions") {
    const id = str(input.link).replace(/\/+$/, "").split("/").pop() ?? "";
    if (id.length >= 6 && ctx.conversation.includes(id)) return allow;
    return ctx.stage === "check" ? deny("Only notes linked in the conversation can be read.") : ask("Reads a note that was not linked in the conversation");
  }
  if (ctx.stage === "check" && !ctx.noteWrites) return deny("The check stage cannot publish or change notes. Describe it as proposed_change instead.");
  if (looksSecret(JSON.stringify(input))) return deny("This looks like it contains a credential. Remove it.");
  const removes = name === "unpublish_shared_document" || name === "delete_comment";
  return ask(`Notes: ${name.replaceAll("_", " ")} (readable by anyone with the link)`, removes);
}

/** The exact action, as the owner will see it. */
export function describe(tool: string, input: Input): string {
  if (tool === "Bash") return str(input.command);
  if (tool === "Edit") {
    const lines = (mark: string, s: string) => s.split("\n").map((l) => mark + l).join("\n");
    return `${str(input.file_path)}${input.replace_all ? " (every occurrence)" : ""}\n${lines("- ", str(input.old_string))}\n${lines("+ ", str(input.new_string))}`;
  }
  if (tool === "Write") return `${str(input.file_path)}\n${str(input.content)}`;
  return JSON.stringify(input, null, 2).replaceAll("\\n", "\n");
}

/**
 * The enforcement point: a PreToolUse hook runs for every tool call, including the ones Claude Code
 * would otherwise approve by itself.
 */
export function makeGuard(ctx: GuardContext, requestApproval: RequestApproval, onDecision?: (tool: string, kind: string) => void): HookCallback {
  return async (hook, _id, { signal }) => {
    const answer = (permissionDecision: "allow" | "deny", reason?: string, updatedInput?: Input) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason: reason, updatedInput },
    });
    try {
      if (hook.hook_event_name !== "PreToolUse") return answer("deny", "Unexpected event.");
      const tool = hook.tool_name;
      let input = (hook.tool_input ?? {}) as Input;
      // Published notes expire unless the request says otherwise.
      if (tool === `${NOTES_PREFIX}create_share_link` && !input.expiry) input = { ...input, expiry: ctx.notes.defaultExpiry };
      const decision = classify(tool, input, ctx);
      onDecision?.(tool, decision.kind);
      if (decision.kind === "deny") return answer("deny", decision.reason);
      if ((tool === "Bash" || tool === AWS_TOOL) && ctx.awsReady) {
        for (const [, profile] of String(input.command).matchAll(/--profile(?:=|\s+)["']?([\w.-]+)/g)) {
          if (!ctx.awsProfiles.includes(profile!)) continue;
          const problem = await ctx.awsReady(profile!);
          if (problem) return answer("deny", `AWS can't be checked there right now. ${problem}`);
        }
      }
      if (decision.kind === "allow") return answer("allow");
      const detail = describe(tool, input);
      if (detail.length > MAX_APPROVAL_CHARS) return answer("deny", "Too large to show for approval. Split it into smaller steps.");
      // The profile as a command names it: a profile called "prod" must not match the word in any text.
      const prod = ctx.prodProfiles.some((p) => new RegExp(`--profile(?:=|\\s+|\\\\?["'])+${p.replaceAll(".", "\\.")}(?![\\w-])`).test(detail));
      const ok = await requestApproval({ tool, reason: decision.reason, detail, danger: decision.danger, prod }, signal);
      return ok ? answer("allow", undefined, input) : answer("deny", "The owner did not approve this.");
    } catch (err) {
      return answer("deny", `The guard failed: ${(err as Error).message}`);
    }
  };
}
