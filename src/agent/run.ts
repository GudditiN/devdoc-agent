import { existsSync, readFileSync } from "node:fs";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { SlackSearch } from "../slack/search.ts";
import type { SlackFileReader } from "../slack/file.ts";
import type { Config, Secrets } from "../config.ts";
import { awsProfiles } from "../config.ts";
import { runOwnAws } from "../aws/direct.ts";
import { Jira, formatIssue, formatIssues, keyProject } from "../jira/client.ts";
import type { PlanInfo } from "../limits/caps.ts";
import { log } from "../log.ts";
import { expand } from "../paths.ts";
import { CONTEXT_DIR } from "./context-files.ts";
import { agentEnv } from "./env.ts";
import { houseRules, replyExamples } from "./examples.ts";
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
    jira: { enabled: config.jira.enabled, writes: config.jira.allow_writes, projects: jiraProjects(config) },
    conversation: r.conversation,
    noteWrites: r.noteWrites,
    writing: r.writing,
    autoEdit: r.autoEdit && r.stage === "change" && Boolean(r.writeRoot),
    slack: Boolean(r.slackSearch),
    awsReady: r.awsReady,
    awsDirect: config.aws.use_my_profiles,
  };
}

/** The Jira projects this agent may touch. */
export const jiraProjects = (config: Config): string[] => [...new Set(Object.values(config.projects).flatMap((p) => (p.jira_project ? [p.jira_project] : [])))];

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

const jiraServer = (jira: Jira, projects: string[], max: number) => {
  const allowed = (key: string) => {
    const p = keyProject(key);
    if (!p || !projects.includes(p)) throw new Error("That Jira project is not allowed.");
  };
  return createSdkMcpServer({
    name: "jira",
    tools: [
      tool(
        "search",
        "Search issues in one Jira project. Fields are combined with AND. Use it to find existing tickets before suggesting a new one.",
        { project: z.string(), text: z.string().optional(), state: z.enum(["open", "done"]).optional(), assignee: z.enum(["me", "unassigned"]).optional(), status: z.string().optional(), updated_within_days: z.number().int().optional() },
        async (a) => {
          if (!projects.includes(a.project)) throw new Error("That Jira project is not allowed.");
          return text(formatIssues(await jira.search({ project: a.project, text: a.text, state: a.state, assignee: a.assignee, status: a.status, updatedWithinDays: a.updated_within_days }, max)));
        },
      ),
      tool("get", "Read one Jira issue with its latest comments.", { key: z.string() }, async ({ key }) => {
        allowed(key);
        const r = await jira.get(key);
        return text(formatIssue(r.issue, r.comments));
      }),
      tool(
        "create_issue",
        "Create a Jira issue. The owner approves the exact text first. Search for duplicates before using this.",
        { project: z.string(), type: z.string(), summary: z.string().max(250), description: z.string().max(8000), priority: z.string().optional(), labels: z.array(z.string()).max(10).optional() },
        async (a) => {
          if (!projects.includes(a.project)) throw new Error("That Jira project is not allowed.");
          const key = await jira.createIssue(a);
          return text(`Created ${key}: ${jira.issueUrl(key)}`);
        },
      ),
      tool("comment", "Add a comment to a Jira issue. The owner approves the exact text first.", { key: z.string(), text: z.string().max(8000) }, async (a) => {
        allowed(a.key);
        await jira.comment(a.key, a.text);
        return text(`Commented on ${a.key}: ${jira.issueUrl(a.key)}`);
      }),
      tool("transition", "Move a Jira issue to another status, by status name. The owner approves it first.", { key: z.string(), status: z.string() }, async (a) => {
        allowed(a.key);
        const now = await jira.transition(a.key, a.status);
        return text(now ? `${a.key} is now ${now}.` : `${a.key} cannot move to "${a.status}" from its current status.`);
      }),
    ],
  });
};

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
export function claudeRunner(config: Config, secrets: Pick<Secrets, "claudePath" | "oauthToken" | "jira">, onPlan?: (info: PlanInfo) => void): Runner {
  const jira = config.jira.enabled && secrets.jira && (config.jira.base_url || secrets.jira.baseUrl) ? new Jira(config.jira.base_url || secrets.jira.baseUrl, secrets.jira.email, secrets.jira.token) : undefined;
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
          ...(jira ? { jira: jiraServer(jira, ctx.jira.projects, config.jira.max_results) } : {}),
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
        systemPrompt: { type: "preset", preset: "claude_code", append: r.system + houseRules() + (r.writing ? "" : replyExamples()) },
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
