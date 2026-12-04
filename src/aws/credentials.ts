import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { AWS_DIR } from "../paths.ts";

const run = promisify(execFile);

export type AwsCli = (args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;
export const awsCli: AwsCli = async (args, env) => (await run("aws", args, { timeout: 30_000, env: env ?? process.env })).stdout;

interface Creds {
  AccessKeyId: string;
  SecretAccessKey: string;
  SessionToken?: string;
  Expiration?: string;
}

/**
 * Assumes each agent-ro role outside Claude and writes only those temporary credentials to a private
 * file. Claude Code is pointed at that file, so your own profiles don't exist for it.
 */
export class AgentCredentials {
  private cache = new Map<string, { creds: Creds; expires: number }>();

  constructor(
    private profiles: { profile: string; region: string }[],
    private cli: AwsCli = awsCli,
    private dir = AWS_DIR,
  ) {}

  private async fetch(profile: string): Promise<Creds> {
    // Fail closed: the profile must really resolve to the read-only role.
    const arn = (await this.cli(["sts", "get-caller-identity", "--profile", profile, "--query", "Arn", "--output", "text"])).trim();
    if (!/:assumed-role\/AgentReadOnly\//.test(arn)) throw new Error(`${profile} is not the AgentReadOnly role`);
    const creds = JSON.parse(await this.cli(["configure", "export-credentials", "--profile", profile, "--format", "process"])) as Creds;
    if (!creds.SessionToken) throw new Error(`${profile} did not return temporary credentials`);
    return creds;
  }

  /** Refreshes the named profiles (all of them if none are named) and returns what could not be. */
  async refresh(only?: string[]): Promise<string[]> {
    const problems: string[] = [];
    await Promise.all(
      this.profiles.filter((p) => !only || only.includes(p.profile)).map(async ({ profile }) => {
        const have = this.cache.get(profile);
        if (have && have.expires - Date.now() > 20 * 60_000) return;
        try {
          const creds = await this.fetch(profile);
          this.cache.set(profile, { creds, expires: creds.Expiration ? Date.parse(creds.Expiration) : Date.now() + 30 * 60_000 });
        } catch (err) {
          this.cache.delete(profile);
          problems.push(explain(profile, (err as { stderr?: string }).stderr || (err as Error).message));
        }
      }),
    );
    this.write();
    return problems.sort();
  }

  private write(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const credentials = [...this.cache]
      .map(([p, { creds }]) => `[${p}]\naws_access_key_id = ${creds.AccessKeyId}\naws_secret_access_key = ${creds.SecretAccessKey}\naws_session_token = ${creds.SessionToken}\n`)
      .join("\n");
    const config = this.profiles.map((p) => `[profile ${p.profile}]\nregion = ${p.region}\n`).join("\n");
    for (const [name, content] of [["credentials", credentials], ["config", config]] as const) {
      const path = join(this.dir, name);
      writeFileSync(`${path}.tmp`, content, { mode: 0o600 });
      chmodSync(`${path}.tmp`, 0o600);
      renameSync(`${path}.tmp`, path);
    }
  }
}

export function explain(profile: string, error: string): string {
  if (/sso|token has expired|ExpiredToken|refresh failed/i.test(error)) {
    return `${profile}: session expired. Run \`aws sso login --profile ${profile.replace(/^agent-ro-/, "")}\`, then ask again.`;
  }
  return `${profile}: ${error.trim().split("\n").pop()?.slice(0, 200)}`;
}
