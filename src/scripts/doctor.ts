/** Checks every connection. Changes nothing and prints no secret. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { WebClient } from "@slack/web-api";
import { agentEnv } from "../agent/env.ts";
import { awsCli } from "../aws/credentials.ts";
import { ownLoginProblems } from "../aws/direct.ts";
import { type Config, type Secrets, awsProfiles, loadConfig, loadSecrets } from "../config.ts";
import { Jira } from "../jira/client.ts";
import { jiraProjects } from "../agent/run.ts";
import { expand } from "../paths.ts";

let failed = 0;
async function check(name: string, run: () => unknown): Promise<void> {
  try {
    const detail = await run();
    console.log(`✓ ${name}${detail ? `: ${detail}` : ""}`);
  } catch (err) {
    failed++;
    console.log(`✗ ${name}: ${(err as Error).message.split("\n").slice(0, 3).join(" ").slice(0, 250)}`);
  }
}
const version = (bin: string) => execFileSync(bin, ["--version"], { encoding: "utf8", env: agentEnv() }).split("\n")[0];

let config!: Config;
let secrets!: Secrets;
await check("config.yaml", () => void (config = loadConfig()));
await check(".env tokens", () => void (secrets = loadSecrets()));
await check("claude", () => version(secrets?.claudePath ?? "claude"));
for (const bin of ["git", "gh", "aws"]) await check(bin, () => version(bin));
await check("gh signed in", () => void execFileSync("gh", ["auth", "status"], { stdio: "pipe" }));

if (config?.jira.enabled) {
  await check("jira", async () => {
    const j = secrets?.jira;
    const base = config.jira.base_url || j?.baseUrl;
    if (!j || !base) throw new Error("set JIRA_EMAIL, JIRA_API_TOKEN and JIRA_BASE_URL (or jira.base_url) in .env");
    const client = new Jira(base, j.email, j.token);
    const me = await client.myself();
    for (const key of jiraProjects(config)) if (!(await client.projectExists(key))) throw new Error(`project ${key} not found or not visible to ${me.displayName}`);
    return `${me.displayName}, ${config.jira.allow_writes ? "writes allowed (each needs your Approve)" : "read-only"}`;
  });
}

if (config) {
  for (const [name, p] of Object.entries(config.projects)) {
    await check(`project ${name}`, () => {
      const todo = JSON.stringify(p).includes("TODO");
      if (!existsSync(expand(p.repo_path))) throw new Error(`repo_path not found: ${p.repo_path}`);
      if (todo) throw new Error("still has TODO values");
    });
  }
  if (config.aws.use_my_profiles) {
    for (const { profile } of awsProfiles(config)) {
      const [problem] = await ownLoginProblems([profile]);
      // An expired login is normal: you sign in when a question needs it.
      if (problem?.includes("session expired")) console.log(`- aws ${problem}`);
      else await check(`aws ${profile}`, () => {
        if (problem) throw new Error(problem);
        return "signed in (your own profile: only the agent's rules keep it read-only)";
      });
    }
  } else for (const { profile } of awsProfiles(config)) {
    await check(`aws ${profile}`, async () => {
      const arn = await awsCli(["sts", "get-caller-identity", "--profile", profile, "--query", "Arn", "--output", "text"]);
      if (!arn.includes(":assumed-role/AgentReadOnly/")) throw new Error("not the AgentReadOnly role");
      // A secret that does not exist: the explicit deny must answer before "not found".
      const denied = await awsCli(["secretsmanager", "get-secret-value", "--secret-id", "devops-agent-deny-probe", "--profile", profile, "--query", "Name"]).then(
        () => false,
        (e: { stderr?: string }) => /AccessDenied/.test(e.stderr ?? ""),
      );
      if (!denied) throw new Error("reading secrets is NOT explicitly denied");
      return "read-only role, secret reads denied";
    });
  }
}
if (config?.uploads.enabled) {
  await check(`upload bucket ${config.uploads.bucket}`, async () => {
    await awsCli(["s3api", "head-bucket", "--bucket", config.uploads.bucket, "--profile", config.uploads.aws_profile, "--region", config.uploads.region]);
    return "reachable";
  });
}
if (config && secrets) {
  await check("Slack bot token", async () => (await new WebClient(secrets.slackBotToken).auth.test()).team);
  await check("Slack user token", async () => {
    const me = await new WebClient(secrets.slackUserToken).auth.test();
    if (me.user_id !== config.owner.slack_user_id) throw new Error("belongs to someone other than owner.slack_user_id");
    return me.user;
  });
  if (config.notes.enabled) {
    await check("notes MCP", async () => {
      const res = await fetch(config.notes.mcp_url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return "reachable";
    });
  }
}
console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
