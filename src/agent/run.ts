import { existsSync, readFileSync } from "node:fs";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { SlackSearch } from "../slack/search.ts";
import type { SlackFileReader } from "../slack/file.ts";
import type { Config, Secrets } from "../config.ts";
import { awsProfiles } from "../config.ts";
import { runOwnAws } from "../aws/direct.ts";
import type { PlanInfo } from "../limits/caps.ts";
import { log } from "../log.ts";
import { expand } from "../paths.ts";
import { CONTEXT_DIR } from "./context-files.ts";
import { agentEnv } from "./env.ts";
import { replyExamples } from "./examples.ts";
import { type GuardContext, type RequestApproval, makeGuard } from "./guard.ts";
import { jsonSchema, parseOutput } from "./output.ts";

export interface RunRequest<T> {
  stage: "check" | "change";
  cwd: string;
  writeRoot: string | null;
  system: string;
  task: string;
  conversation: string;
  schema: z.ZodType<T>;
  noteWrites?: boolean;
  /** Edit without asking; you are asked before the commit instead. */
  autoEdit?: boolean;
  /** A standup or summary: its own model and turn limit, and no tools at all. */
  writing?: boolean;
  /** Present only when you asked: lets Claude look through your Slack history. */
  slackSearch?: SlackSearch;
  slackFile?: SlackFileReader;
  awsReady?: GuardContext["awsReady"];
  requestApproval: RequestApproval;
  onDecision?: (tool: string, kind: string) => void;
}

export type Runner = <T>(request: RunRequest<T>) => Promise<{ result: T; costUsd: number }>;

export function guardContext(config: Config, r: Pick<RunRequest<unknown>, "stage" | "cwd" | "writeRoot" | "conversation" | "noteWrites" | "autoEdit" | "writing" | "slackSearch" | "awsReady">): GuardContext {
  const profiles = awsProfiles(config);
  return {
    stage: r.stage,
    cwd: r.cwd,
    writeRoot: r.writeRoot,
    readRoots: [r.cwd, ...Object.values(config.projects).flatMap((p) => [p.repo_path, ...p.code_paths]).map(expand), CONTEXT_DIR],
    awsProfiles: profiles.map((p) => p.profile),
    prodProfiles: profiles.filter((p) => p.prod).map((p) => p.profile),
    notes: { enabled: config.notes.enabled, defaultExpiry: config.notes.default_expiry },
    conversation: r.conversation,
    noteWrites: r.noteWrites,
    writing: r.writing,
    autoEdit: r.autoEdit && r.stage === "change" && Boolean(r.writeRoot),
    slack: Boolean(r.slackSearch),
    awsReady: r.awsReady,
    awsDirect: config.aws.use_my_profiles,
  };
}

/**
 * The model you set as your own Claude Code default. Settings files are not loaded for bot runs (they
 * could widen access), so this one value is carried over; nothing else is.
 */
export function defaultModel(path = expand("~/.claude/settings.json")): string | undefined {
  try {
    const model = (JSON.parse(readFileSync(path, "utf8")) as { model?: unknown }).model;
    return typeof model === "string" && model ? model : undefined;
  } catch {
    return undefined;
  }
}

const ENV_DENY = [".env", ".env.*", ".env-*", ".env_*", ".envrc", ".dev.vars", "*.env", "*.env.*", "*.tfvars"].flatMap((f) => [`Read(**/${f})`, `Read(//**/${f})`]);

const slackServer = (search: SlackSearch, file?: SlackFileReader) =>
  createSdkMcpServer({
    name: "slack",
    tools: [
      tool("search", "Search the owner's Slack messages. Query with a name, identifier or a few words; newest first.", { query: z.string() }, async ({ query: q }) => ({
        content: [{ type: "text" as const, text: await search(q) }],
      })),
      ...(file
        ? [tool("file", "Read a text document attached in Slack (markdown, text, log, JSON, YAML). Give its file name, file id or file link.", { name: z.string() }, async ({ name }) => ({
            content: [{ type: "text" as const, text: await file(name) }],
          }))]
        : []),
    ],
  });

const awsServer = (profiles: string[]) =>
  createSdkMcpServer({
    name: "aws",
    tools: [
      tool("read", "Run one read-only aws CLI command, e.g. `aws ecs list-clusters --profile <name> --region <region>`. No pipes; filter with --query.", { command: z.string() }, async ({ command }) => ({
        content: [{ type: "text" as const, text: await runOwnAws(command, profiles) }],
      })),
    ],
  });

/** Your own default is used only when it is Haiku or Sonnet; anything larger, or unset, becomes Sonnet. */
const affordable = (model: string | undefined) => (model && /^(claude-)?(haiku|sonnet)(-\d+)*$/.test(model) ? model : "sonnet");

/** The model, turn limit and tools for one kind of task, from `models` and `budget` in your config. */
export function runLimits(config: Config, r: Pick<RunRequest<unknown>, "stage" | "writing">, own = defaultModel) {
  const task = r.writing ? "writing" : r.stage === "check" ? "investigate" : "change";
  const model = config.models[task];
  const turns = { investigate: config.budget.max_turns_check, change: config.budget.max_turns_change, writing: config.budget.max_turns_writing };
  return {
    model: model === "default" ? affordable(own()) : model,
    maxTurns: turns[task],
    tools: task === "writing" ? [] : ["Read", "Grep", "Glob", "Bash", ...(task === "change" ? ["Edit", "Write"] : [])],
  };
}

/** Runs your installed Claude Code on your Claude plan. */
export function claudeRunner(config: Config, secrets: Pick<Secrets, "claudePath" | "oauthToken">, onPlan?: (info: PlanInfo) => void): Runner {
  return async <T>(r: RunRequest<T>) => {
    const ctx = guardContext(config, r);
    const limits = runLimits(config, r);
    const stream = query({
      prompt: r.task,
      options: {
        pathToClaudeCodeExecutable: secrets.claudePath,
        model: limits.model,
        cwd: r.cwd,
        additionalDirectories: r.writing ? [] : [...new Set(ctx.readRoots.slice(1))].filter((d) => existsSync(d)),
        maxTurns: limits.maxTurns,
        permissionMode: "default",
        // No settings files, plugins or other MCP servers: a repo or user setting must not widen access.
        settingSources: [],
        settings: {
          forceLoginMethod: "claudeai",
          includeCoAuthoredBy: false,
          attribution: { commit: "", pr: "" },
          // Also keeps env files out of Grep and Glob results.
          permissions: { deny: ENV_DENY },
        },
        strictMcpConfig: true,
        mcpServers: r.writing ? {} : {
          ...(config.notes.enabled ? { devdoc: { type: "http" as const, url: config.notes.mcp_url } } : {}),
          ...(r.slackSearch ? { slack: slackServer(r.slackSearch, r.slackFile) } : {}),
          ...(ctx.awsDirect ? { aws: awsServer(ctx.awsProfiles) } : {}),
        },
        tools: limits.tools,
        env: agentEnv(secrets.oauthToken),
        persistSession: false,
        hooks: {
          PreToolUse: [
            {
              hooks: [makeGuard(ctx, r.requestApproval, r.onDecision)],
              // Longer than the approval timeout, so a slow answer is denied by us first.
              timeout: config.approvals.timeout_minutes * 60 + 120,
              onFailure: "block",
            },
          ],
        },
        // Anything the hook did not explicitly allow is refused.
        canUseTool: async () => ({ behavior: "deny", message: "Not approved." }),
        systemPrompt: { type: "preset", preset: "claude_code", append: r.writing ? r.system : r.system + replyExamples() },
        outputFormat: { type: "json_schema", schema: jsonSchema(r.schema) },
      },
    });
    for await (const message of stream) {
      if (message.type === "system" && message.subtype === "init") {
        // Leaving the loop ends the process: never run on an API key, which would be billed.
        if (message.apiKeySource !== "none") throw new Error(`Claude Code is using an API key (${message.apiKeySource}). Sign in with your Claude plan.`);
        log.info({ model: message.model, tools: message.tools, mcp: message.mcp_servers.map((m) => `${m.name}:${m.status}`) }, "claude run");
      }
      if (message.type === "rate_limit_event") {
        const info = message.rate_limit_info as PlanInfo;
        onPlan?.(info);
        // Extra usage is billed on top of the plan: stop at once.
        if (info.isUsingOverage) throw new Error("Stopped: your plan limit is used up and this would count as paid extra usage.");
      }
      if (message.type !== "result") continue;
      if (message.subtype !== "success" || message.is_error) {
        const detail = message.subtype === "success" ? message.result : message.subtype;
        throw new Error(`Claude run failed: ${detail.slice(0, 300)}`);
      }
      return { result: parseOutput(r.schema, message.structured_output, message.result), costUsd: message.total_cost_usd };
    }
    throw new Error("Claude ended without a result");
  };
}
