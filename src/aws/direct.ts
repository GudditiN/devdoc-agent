import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { classifyBash } from "../agent/bash.ts";
import { tokenize } from "../agent/shell.ts";
import { redact } from "../redact.ts";
import { type AwsCli, explain } from "./credentials.ts";

const run = promisify(execFile);
const MAX_OUTPUT = 40_000;

/** Your own AWS files, and nothing else from the bot's environment. */
export const ownAwsCli: AwsCli = async (args) => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, AWS_PAGER: "" };
  return (await run("aws", args, { timeout: 60_000, maxBuffer: 8_000_000, env })).stdout;
};

/** Checks that your login for each profile still works. Only ever asked about a profile a command is about to use. */
export async function ownLoginProblems(profiles: string[], cli: AwsCli = ownAwsCli): Promise<string[]> {
  const problems = await Promise.all(
    profiles.map((profile) =>
      cli(["sts", "get-caller-identity", "--profile", profile, "--query", "Arn"]).then(
        () => null,
        (err: { stderr?: string; message: string }) => redact(explain(profile, err.stderr || err.message)),
      ),
    ),
  );
  return problems.filter((p) => p !== null);
}

/**
 * With your own profiles AWS blocks nothing, so this is the whole boundary: one plain `aws` command that
 * the rules call read-only. Anything that would merely need approval is refused too.
 */
export function ownProfileRefusal(command: string, profiles: string[]): string | null {
  const words = tokenize(command);
  if (words?.[0] !== "aws") return "Give one plain aws command, without pipes, redirects or variables.";
  const decision = classifyBash(command, { stage: "check", cwd: "/", readRoots: [], awsProfiles: profiles });
  if (decision.kind === "allow") return null;
  return decision.kind === "deny" ? decision.reason : "Only plain read-only commands run with the owner's profiles.";
}

/** Runs the command in the bot's process, so the keys are never visible to Claude. */
export async function runOwnAws(command: string, profiles: string[], cli: AwsCli = ownAwsCli): Promise<string> {
  const refusal = ownProfileRefusal(command, profiles);
  if (refusal) return refusal;
  const args = tokenize(command)!.slice(1);
  try {
    const out = redact(await cli(args));
    return out.length > MAX_OUTPUT ? `${out.slice(0, MAX_OUTPUT)}\n[cut off: narrow it with --query]` : out || "(no output)";
  } catch (err) {
    const profile = args[args.indexOf("--profile") + 1] ?? "aws";
    return `Failed. ${redact(explain(profile, (err as { stderr?: string }).stderr || (err as Error).message))}`;
  }
}
