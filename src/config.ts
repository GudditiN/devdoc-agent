import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { CONFIG_PATH, ENV_PATH, expand } from "./paths.ts";
import { WEEKDAYS } from "./schedule.ts";

// No larger models: they would use up your Claude plan.
const MODELS = ["default", "haiku", "sonnet"] as const;

const Environment = z.object({
  /** An agent-ro-* role profile, or your own profile name when aws.use_my_profiles is on. */
  aws_profile: z.string().regex(/^[\w.-]+$/),
  source: z.string().optional(),
  region: z.string().min(1),
  /** Treat this environment as production (extra warning on approvals) even when it isn't named "prod…". */
  production: z.boolean().default(false),
});

const Project = z.object({
  group: z.string().default(""),
  repo_path: z.string().min(1),
  github: z.string().default(""),
  base_branch: z.string().default("main"),
  stack_dir: z.string().default("."),
  environments: z.record(z.string(), Environment),
  channels: z.array(z.string()).default([]),
  /** Where to look: stack names, domains, anything that helps Claude find the right resources. */
  notes: z.string().default(""),
  /** The Jira project key (e.g. "ENG") whose tickets belong to this project. Needed for the Jira tools. */
  jira_project: z.string().regex(/^[A-Z][A-Z0-9_]+$/, 'a Jira project key like "ENG"').optional(),
  /** Local checkouts of the application code, readable by the agent. */
  code_paths: z.array(z.string()).default([]),
});
export type Project = z.infer<typeof Project>;

export const ConfigSchema = z.object({
  agent: z.object({ name: z.string().min(1).max(35).default("devops-agent") }).prefault({}),
  owner: z.object({ slack_user_id: z.string().regex(/^[UW][A-Z0-9]{5,}$/, "your Slack member ID") }),
  timezone: z.string().default(Intl.DateTimeFormat().resolvedOptions().timeZone),
  access: z
    .object({
      channels: z
        .object({ exclude: z.array(z.string()).default([]), private_channels: z.boolean().default(true) })
        .prefault({}),
      dms: z.object({ exclude_users: z.array(z.string()).default([]) }).prefault({}),
      ignore_users: z.array(z.string()).default([]),
    })
    .prefault({}),
  triggers: z
    .object({
      mentions_me: z.boolean().default(true),
      /** Your names as people type them without a real mention, e.g. ["alex"] also matches "@alex". */
      keywords: z.array(z.string().min(3)).default([]),
      dms_to_me: z.boolean().default(false),
      my_user_groups: z.array(z.string()).default([]),
      ignore_bots: z.boolean().default(true),
      /** Counted after mentions are removed. */
      min_chars: z.number().int().min(0).default(6),
      skip_patterns: z.array(z.string()).default(["^(ok|okay|thanks|thank you|ty|done|👍|\\+1)\\W*$"]),
      quiet_hours: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, 'like "23:00-08:00"')
        .nullable()
        .default(null),
    })
    .prefault({}),
  aws: z
    .object({
      /** The bot runs read-only commands with your own profiles. AWS then blocks nothing: only the rules do. */
      use_my_profiles: z.boolean().default(false),
    })
    .prefault({}),
  /** A daily list of what is still waiting for you. */
  digest: z
    .object({
      enabled: z.boolean().default(false),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("18:00"),
      days: z.array(z.enum(WEEKDAYS)).default(["Mon", "Tue", "Wed", "Thu", "Fri"]),
      /** Channel ID or your self-DM ID to post in, as you. Empty: your DM with the agent. */
      channel: z.string().regex(/^([CGD][A-Z0-9]{5,})?$/).default(""),
      lookback_days: z.number().int().min(1).max(60).default(7),
      /** Also send the list the first time you start the agent each day. */
      on_start: z.boolean().default(false),
      /** How many waiting messages that were never checked get a suggested reply then. Each uses one check. */
      draft_on_start: z.number().int().min(0).max(10).default(3),
    })
    .prefault({}),
  /** What you did on your last working day, ready to read out. */
  standup: z
    .object({
      enabled: z.boolean().default(false),
      /** Sent from this time on, or when you first start the agent after it. */
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("08:00"),
      days: z.array(z.enum(WEEKDAYS)).default(["Mon", "Tue", "Wed", "Thu", "Fri"]),
    })
    .prefault({}),
  /** Which Claude model does which task. "default" is the one set as your own Claude Code default. */
  models: z
    .strictObject({
      investigate: z.enum(MODELS).default("default"),
      change: z.enum(MODELS).default("default"),
      /** Standup and day summary. These never get tools, whatever is set here. */
      writing: z.enum(MODELS).default("default"),
    })
    .prefault({}),
  changes: z
    .strictObject({
      /** Edit in a separate worktree without asking, check the build, then ask once before committing. */
      auto_edit: z.boolean().default(false),
    })
    .prefault({}),
  budget: z
    .object({
      /** Left out: no daily cap, and only the plan usage stops below hold runs back. */
      daily_max_checks: z.number().int().min(0).optional(),
      daily_max_changes: z.number().int().min(0).optional(),
      max_turns_check: z.number().int().min(1).default(15),
      max_turns_change: z.number().int().min(1).default(30),
      max_turns_writing: z.number().int().min(2).max(10).default(5),
      /** No new runs once your plan's 5-hour or weekly usage reaches this, so the rest stays yours. */
      stop_at_5h_percent: z.number().int().min(1).max(100).default(70),
      stop_at_week_percent: z.number().int().min(1).max(100).default(80),
    })
    .prefault({}),
  approvals: z.object({ timeout_minutes: z.number().min(1).max(240).default(30) }).prefault({}),
  defaults: z.object({ worktree_root: z.string().default("~/agent-worktrees") }).prefault({}),
  notes: z
    .object({
      /** Off by default: notes are published to a third-party service and anyone with the link can read them. */
      enabled: z.boolean().default(false),
      /** An MCP server that offers devdoc-style tools (create_share_link, get_shared_document, …). */
      mcp_url: z.url().default("https://devdoc.is-a.dev/mcp"),
      /** Applied when a note is published; links are readable by anyone who has them. */
      default_expiry: z.enum(["1h", "24h", "7d", "30d", "never"]).default("30d"),
      /** `summary note` publishes without asking: typing it is your yes. Every other note still asks. */
      summary_without_approval: z.boolean().default(false),
    })
    .prefault({}),
  uploads: z
    .object({
      enabled: z.boolean().default(false),
      /** Slack member IDs whose image requests may be uploaded. */
      requesters: z.array(z.string()).default([]),
      /** Your own profile, used only by the bot's upload code after you press Upload. Claude never gets it. */
      aws_profile: z.string().default(""),
      region: z.string().default("us-east-1"),
      bucket: z.string().default(""),
      /** Public base URL that serves the bucket (a CDN or the bucket's website URL). */
      cdn_base: z.union([z.url(), z.literal("")]).default(""),
      prefixes: z.array(z.string().regex(/^([\w-]+\/)+$/, 'like "banners/"')).min(1).default(["uploads/"]),
      max_files: z.number().int().min(1).max(100).default(30),
      max_mb: z.number().min(1).max(200).default(25),
      warm_cache: z.boolean().default(true),
    })
    .prefault({}),
  /**
   * Jira Cloud. The token lives in .env and is used only by the agent's own code, never by Claude Code.
   * Reads are limited to the Jira projects named in `projects.*.jira_project`.
   */
  jira: z
    .strictObject({
      enabled: z.boolean().default(false),
      /** Or set JIRA_BASE_URL in .env. */
      base_url: z.union([z.url(), z.literal("")]).default(""),
      /** Allows create/comment/transition tools. Each one is still shown to you and needs your Approve. */
      allow_writes: z.boolean().default(false),
      /** Most issues one search returns. */
      max_results: z.number().int().min(1).max(25).default(10),
    })
    .prefault({}),
  projects: z.record(z.string(), Project),
  secrets: z
    .object({
      link_template: z
        .string()
        .default("https://{region}.console.aws.amazon.com/secretsmanager/secret?name={name}&region={region}"),
    })
    .prefault({}),
});
export type Config = z.infer<typeof ConfigSchema>;

export function parseConfig(raw: unknown): Config {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) throw new Error(`Invalid config.yaml:\n${z.prettifyError(result.error)}`);
  for (const p of result.data.triggers.skip_patterns) new RegExp(p, "iu");
  const { uploads, jira } = result.data;
  if (uploads.enabled) {
    const missing = (["bucket", "cdn_base", "aws_profile"] as const).filter((k) => !uploads[k]);
    if (missing.length) throw new Error(`Invalid config.yaml: uploads.enabled needs ${missing.map((k) => `uploads.${k}`).join(", ")}`);
    if (!uploads.requesters.length) throw new Error("Invalid config.yaml: uploads.enabled needs uploads.requesters (Slack member IDs)");
  }
  if (jira.enabled) {
    if (!Object.values(result.data.projects).some((p) => p.jira_project)) throw new Error("Invalid config.yaml: jira.enabled needs at least one projects.<name>.jira_project");
  }
  const own = awsProfiles(result.data).find((p) => !p.profile.startsWith("agent-ro-"));
  if (own && !result.data.aws.use_my_profiles) {
    throw new Error(`Invalid config.yaml: ${own.profile} is not an agent-ro-* profile. Set aws.use_my_profiles: true to use your own.`);
  }
  return result.data;
}

export function loadConfig(path = CONFIG_PATH): Config {
  return parseConfig(parseYaml(readFileSync(path, "utf8")));
}

export interface Secrets {
  claudePath: string;
  oauthToken: string | undefined;
  slackAppToken: string;
  slackBotToken: string;
  slackUserToken: string;
  /** Jira Cloud login (an API token). Used only by the agent's own code. */
  jira?: { email: string; token: string; baseUrl: string };
}

/** Reads .env into an object. Tokens are never copied into process.env, so child processes can't inherit them. */
export function loadSecrets(path = ENV_PATH): Secrets {
  const env = parseEnv(readFileSync(path, "utf8")) as Record<string, string>;
  if (env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is set. Remove it: this bot must run on your Claude plan, never API billing.");
  }
  const need = (name: string, prefix: string) => {
    const v = env[name];
    if (!v?.startsWith(prefix) || v === prefix) throw new Error(`${name} in ${path} must be a ${prefix}… token`);
    return v;
  };
  return {
    claudePath: expand(env.CLAUDE_PATH || "/opt/homebrew/bin/claude"),
    oauthToken: env.CLAUDE_CODE_OAUTH_TOKEN || undefined,
    slackAppToken: need("SLACK_APP_TOKEN", "xapp-"),
    slackBotToken: need("SLACK_BOT_TOKEN", "xoxb-"),
    slackUserToken: need("SLACK_USER_TOKEN", "xoxp-"),
    jira: env.JIRA_EMAIL && env.JIRA_API_TOKEN ? { email: env.JIRA_EMAIL, token: env.JIRA_API_TOKEN, baseUrl: (env.JIRA_BASE_URL ?? "").replace(/\/+$/, "") } : undefined,
  };
}

/** Every agent profile in the project map. */
export function awsProfiles(config: Config): { profile: string; region: string; prod: boolean }[] {
  const out = new Map<string, { profile: string; region: string; prod: boolean }>();
  for (const p of Object.values(config.projects)) {
    for (const [name, e] of Object.entries(p.environments)) {
      const prod = /^prod/i.test(name) || e.production || (out.get(e.aws_profile)?.prod ?? false);
      out.set(e.aws_profile, { profile: e.aws_profile, region: e.region, prod });
    }
  }
  return [...out.values()];
}
