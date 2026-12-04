import { inside, isEnvFile, isSecretFile, realish } from "./paths.ts";
import { tokenize } from "./shell.ts";

export type Stage = "check" | "change";

export type Decision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | { kind: "ask"; reason: string; danger: boolean };

export interface BashContext {
  stage: Stage;
  cwd: string;
  readRoots: string[];
  awsProfiles: string[];
}

export const allow: Decision = { kind: "allow" };
export const deny = (reason: string): Decision => ({ kind: "deny", reason });
export const ask = (reason: string, danger = false): Decision => ({ kind: "ask", reason, danger });

/** Changes are only ever possible after [Do it]; the automatic check is read-only. */
const mutation = (ctx: BashContext, reason: string, danger = false) =>
  ctx.stage === "check" ? deny("The check stage is read-only. Describe this as proposed_change instead.") : ask(reason, danger);

/** Never allowed, even with approval. Matched on the raw text, so it also covers piped commands. */
const FORBIDDEN: [RegExp, string][] = [
  [/\bcdk\b[^;|&]*\b(deploy|destroy|bootstrap|import)\b/, "Deploys are never run by the agent."],
  [/get-secret-value|batch-get-secret-value|get-parameter(s|s-by-path|-history)?\b|\bkms\s+decrypt\b/, "Secret values are never read. Give the console link instead."],
  [/\.aws\/|\.devops-agent|\.ssh\/|AWS_(CONFIG|SHARED|PROFILE|ACCESS|SECRET|SESSION)/, "Credential files and AWS credential variables are off limits."],
  [/\bsecurity\s+(find|dump|export)|\bgh\s+auth\b|\bprintenv\b|(^|[;&|]\s*)env(\s|$)/, "Reading tokens or the environment is not allowed."],
  [/\b(curl|wget)\b[^;&]*\|\s*(sudo\s+)?(ba|z)?sh\b/, "Piping a download into a shell is not allowed."],
  // Deploys and teardowns by other routes.
  [/(^|[;&|]\s*)(npm|yarn|pnpm|bun)\s+(run(-script)?\s+)?[\w:.-]*(deploy|destroy)/, "Deploys are never run by the agent."],
  [/(^|[;&|]\s*)make\s+[\w.-]*(deploy|destroy)/, "Deploys are never run by the agent."],
  [/(^|[;&|]\s*|\b(ba|z)?sh\s+)(\.\/)?[\w./-]*(deploy|destroy)[\w.-]*\.sh\b/, "Deploy scripts are never run by the agent."],
  [/(^|[;&|]\s*)(terraform|tofu)\b[^;|&]*\s(apply|destroy|import|state\s+(rm|mv|push))\b/, "Infrastructure is never applied or destroyed by the agent."],
  [/(^|[;&|]\s*)(npx\s+)?(sam|serverless|sls|sst|pulumi|amplify|eb)\s+(deploy|remove|destroy|up|delete|terminate)\b/, "Deploys are never run by the agent."],
  [/(^|[;&|'"]\s*|\b(ba|z)?sh\s+-c\s+)aws\s+([\w-]+\s+(delete|terminate|destroy|purge|remove)[-\w]*|s3\s+(rm|rb|mv|sync))\b/, "The agent never deletes AWS resources or data."],
  [/\$\{?\w*(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY)/, "Reading tokens or the environment is not allowed."],
  // Commits and pull requests are in the owner's name only.
  [/co-authored-by|noreply@anthropic\.com|generated (with|by) \[?claude|\bGIT_(AUTHOR|COMMITTER)_/i, "No co-author or AI attribution: commits and pull requests are in the owner's name only."],
  [/\bgit\b[^;|&]*\bcommit\b[^;|&]*\s(--author|--trailer|--file|-F)\b/, "Write the commit message with -m, under the owner's own git identity."],
  [/\bgh\b[^;|&]*\bpr\b[^;|&]*\s(--body-file|-F)\b/, "Pass the text with --body, so it can be checked."],
  [/\bsudo\b|\brm\s+-\w*(r\w*f|f\w*r)/, "sudo and rm -rf are not allowed."],
  [/\bgit\b[^;|&]*\bpush\b[^;|&]*(\s--force|\s-f\b|\s--mirror|\s--delete|\s\+)/, "Force push and remote deletes are not allowed."],
];

export function classifyBash(command: string, ctx: BashContext): Decision {
  for (const [pattern, reason] of FORBIDDEN) if (pattern.test(command)) return deny(reason);
  const words = tokenize(command);
  const envFile = words
    ? words.some((w) => !/\s/.test(w) && isEnvFile(w.split(/[:=]/).pop()!))
    : /(^|[\s'"=\/<:])(\.env([._-][\w.-]+)?|\.envrc|[\w-]+\.tfvars)(?![\w])/.test(command);
  if (envFile) return deny("Env files are never read or written by a command. Read the file to get its variable names.");
  if (!words) {
    if (ctx.stage === "check") {
      return deny("Run one plain command at a time: no pipes, chaining, redirects, variables or globs. Use --query to filter AWS output, and Read/Grep for files.");
    }
    if (/\b(aws|git\s+push)\b/.test(command)) return deny("Run aws and git push commands on their own, so they can be checked.");
    return ask("Compound shell command", /\b(rm|mv|truncate|dd|chmod|chown|kill)\b/.test(command));
  }
  // Quoting can hide a word from the raw patterns, so check the unquoted form too.
  const plain = words.join(" ");
  for (const [pattern, reason] of FORBIDDEN) if (pattern.test(plain)) return deny(reason);

  const [bin, ...args] = words as [string, ...string[]];
  if (bin === "aws") return classifyAws(args, ctx);
  if (bin === "git") return classifyGit(args, ctx);
  if (bin === "gh") return classifyGh(args, ctx);
  const cdk = bin === "cdk" ? args : bin === "npx" && args[0] === "cdk" ? args.slice(1) : null;
  if (cdk && (cdk[0] === "synth" || cdk[0] === "diff")) return ask("cdk runs the repository's own code on your Mac");
  return mutation(ctx, `Runs ${bin}`, /^(rm|mv|rmdir|truncate|dd|kill)$/.test(bin));
}

const VALUE_OPTIONS = new Set(["--profile", "--region", "--output", "--query", "--color", "--cli-read-timeout", "--cli-connect-timeout"]);
const FLAG_OPTIONS = new Set(["--no-paginate", "--no-cli-pager"]);
const BANNED_OPTIONS = ["--endp", "--no-verify", "--no-sign", "--debug", "--ca-bundle", "--cli-input", "--generate-cli", "--follow", "--cli-auto"];

const READ_SERVICES = new Set(
  "acm application-autoscaling autoscaling cloudformation cloudfront cloudtrail cloudwatch dynamodb ec2 ecr ecs elasticache elbv2 elb events iam lambda logs rds route53 s3api secretsmanager sns sqs ssm sts wafv2 apigateway apigatewayv2 stepfunctions scheduler".split(" "),
);
const DENIED: Record<string, RegExp> = {
  s3api: /^get-object/,
  dynamodb: /^(get-item|batch-get-item|query|scan|transact-get-items|get-records)$/,
  ecr: /^get-(login-password|authorization-token|download-url-for-layer)$/,
  sts: /^(?!get-caller-identity$)/,
  // Passwords, console output and VPN keys.
  ec2: /^(get-password-data|get-console-(output|screenshot)|describe-vpn-connections|get-vpn-connection-device-sample-configuration)$/,
  ssm: /^get-access-token$/,
  // Key values, and exports that write a file on your Mac.
  apigateway: /^get-(api-keys?|export|sdk|usage-plan-keys?)$/,
  apigatewayv2: /^get-api-keys?$/,
};
/** Reads that return environment values: only with a --query that leaves the values out. */
const ENV_QUERIES: Record<string, string> = {
  "lambda get-function-configuration": "[Runtime,Handler,MemorySize,Timeout,LastModified,State,LastUpdateStatus,keys(Environment.Variables)]",
  "lambda get-function": "Configuration.[Runtime,Handler,MemorySize,Timeout,LastModified,State,LastUpdateStatus,keys(Environment.Variables)]",
  "lambda list-functions": "Functions[].[FunctionName,Runtime,LastModified]",
  "lambda list-versions-by-function": "Versions[].[Version,LastModified]",
  "ecs describe-task-definition": "taskDefinition.containerDefinitions[].[name,image,cpu,memory,environment[].name,secrets[].name]",
  "ecs describe-tasks": "tasks[].[taskArn,lastStatus,stoppedReason,stopCode,containers[].[name,exitCode,reason]]",
};
/** Environment values with no safe way to leave them out. */
const ENV_ONLY: Record<string, RegExp> = {
  cloudformation: /^get-template$/,
  ec2: /^describe-(instance-attribute|launch-template-versions|spot-instance-requests|spot-fleet-requests)$/,
  autoscaling: /^describe-launch-configurations$/,
  events: /^list-targets-by-rule$/,
  scheduler: /^get-schedule$/,
};
/** Output of commands run on servers can hold anything, so you approve each one. */
const SENSITIVE: Record<string, RegExp> = {
  ssm: /^(get|list)-(command|automation)/,
};
const NEVER_SERVICES = /^(configure|sso|sso-oidc|rds-data|athena|cognito-.*|codeartifact|kms|eks)$/;

function classifyAws(args: string[], ctx: BashContext): Decision {
  const positionals: string[] = [];
  const profiles: string[] = [];
  const queries: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (/fileb?:\/\//.test(a)) return deny("file:// parameters are not allowed.");
    if (!a.startsWith("--")) {
      if (a.startsWith("-")) return deny(`Unsupported option ${a}.`);
      positionals.push(a);
      continue;
    }
    const [name, inline] = a.split(/=(.*)/s) as [string, string?];
    // Banned by prefix, and also when abbreviated.
    if (BANNED_OPTIONS.some((b) => name.startsWith(b)) || ["--endpoint-url", "--debug", "--no-verify-ssl", "--no-sign-request", "--ca-bundle"].some((f) => f.startsWith(name))) {
      return deny(`${name} is not allowed.`);
    }
    // The CLI accepts abbreviated options, so anything that could stand for --profile must be exact.
    if (name !== "--profile" && "--profile".startsWith(name)) return deny("Spell --profile out in full.");
    if (name !== "--query" && name.length > 3 && "--query".startsWith(name)) return deny("Spell --query out in full.");
    if (name === "--query") queries.push(inline ?? args[i + 1] ?? "");
    if (name === "--profile") profiles.push(inline ?? args[++i] ?? "");
    else if (VALUE_OPTIONS.has(name) && inline === undefined) i++;
    else if (positionals.length < 2 && !VALUE_OPTIONS.has(name) && !FLAG_OPTIONS.has(name)) {
      return deny(`Put ${name} after the service and operation.`);
    }
  }
  const [service, operation] = positionals;
  if (!service || !operation) return deny("Expected: aws <service> <operation> --profile agent-ro-…");
  if (NEVER_SERVICES.test(service)) return deny(`aws ${service} is not available to the agent.`);
  if (profiles.length !== 1 || !ctx.awsProfiles.includes(profiles[0]!)) {
    return deny(`Pass exactly one --profile from the project map (${ctx.awsProfiles.join(", ")}).`);
  }
  if (service === "s3") return operation === "ls" ? allow : deny("Only `aws s3 ls` is allowed.");
  if (DENIED[service]?.test(operation)) return deny(`aws ${service} ${operation} reads data or credentials.`);
  if (ENV_ONLY[service]?.test(operation)) return deny(`aws ${service} ${operation} returns environment values. Use the repository code instead.`);
  const safe = ENV_QUERIES[`${service} ${operation}`];
  if (safe) return queries.length === 1 && queries[0] === safe ? allow : deny(`Environment values are never read. Use exactly: --query '${safe}'`);
  if (SENSITIVE[service]?.test(operation)) return ask(`aws ${service} ${operation} can reveal secrets held in configuration`);
  const read =
    /^(describe|list|get|head)-/.test(operation) ||
    (service === "logs" && /^(filter-log-events|tail|start-query|stop-query)$/.test(operation)) ||
    (service === "cloudtrail" && operation === "lookup-events");
  if (!read) return deny("The agent only reads AWS. Changes go through a pull request.");
  return READ_SERVICES.has(service) ? allow : ask(`aws ${service} is not on the automatic read list`);
}

const GIT_READ = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "branch"]);
const BRANCH_FLAGS = new Set(["-a", "-r", "-v", "-vv", "--all", "--list", "--show-current", "--remotes"]);
const BRANCH_FILTERS = new Set(["--contains", "--no-contains", "--merged", "--no-merged"]);
const AGENT_BRANCH = /^(HEAD:)?agent\/[\w./-]+$/;

function classifyGit(args: string[], ctx: BashContext): Decision {
  let cwd = ctx.cwd;
  while (args[0] === "-C" && args[1]) {
    cwd = realish(args[1], cwd);
    if (!inside(cwd, ctx.readRoots)) return deny("That directory is outside the allowed repositories.");
    args = args.slice(2);
  }
  const [sub, ...rest] = args;
  if (!sub || sub.startsWith("-")) return deny("git global options other than -C are not allowed.");
  if (sub === "config" || sub === "remote" || sub === "credential") return deny(`git ${sub} is not allowed.`);
  if (rest.some((a) => /^(--output|--no-index|--ext-diff|--textconv|--open-files-in-pager|--exec|--upload-pack|--receive-pack)/.test(a))) {
    return deny("That git option is not allowed.");
  }
  if (rest.some((a) => isSecretFile(a.split(":").pop()!))) return deny("Credential files are never read.");
  // Would print env files that are otherwise shown as binary.
  if (["diff", "show", "log"].includes(sub) && rest.some((a) => a === "-a" || a.startsWith("--tex"))) return deny("--text is not allowed.");
  // After --contains and friends comes a commit to filter by, not a branch to create.
  if (sub === "branch" && !rest.every((a, i) => BRANCH_FLAGS.has(a) || BRANCH_FILTERS.has(a) || (BRANCH_FILTERS.has(rest[i - 1] ?? "") && !a.startsWith("-")))) {
    return mutation(ctx, "Changes branches", rest.some((a) => /^-[dD]|--delete/.test(a)));
  }
  // Outside a repository, `git diff a b` reads any two files, so paths must stay in the allowed roots.
  const stray = rest.map((a) => a.replace(/^--[\w-]+=/, "")).find((a) => (/^[/~]/.test(a) || /(^|\/)\.\.(\/|$)/.test(a)) && !inside(realish(a, cwd), ctx.readRoots));
  if (sub === "grep") {
    // Long options may be abbreviated, and short ones bundled.
    if (rest.some((a) => /^--(op|unt|no-i|no-ex)/.test(a) || /^-[A-Za-z]*[Of]/.test(a))) return deny("That git option is not allowed.");
    if (stray) return deny(`${stray} is outside the allowed repositories.`);
    const excluded = rest.flatMap((a) => a.match(/^:(?:\(exclude\)|!|\^)(.+)$/)?.slice(1) ?? []);
    if (rest.some((a) => a === "-l" || a === "--name-only" || a === "--files-with-matches") || ENV_GLOBS.every((g) => excluded.includes(g))) return allow;
    return deny(`Use the Grep tool, or leave env files out: add -- ${ENV_GLOBS.map((g) => `':(exclude)${g}'`).join(" ")}`);
  }
  if (GIT_READ.has(sub)) return stray ? deny(`${stray} is outside the allowed repositories.`) : allow;
  if (sub === "push") {
    const plain = rest.filter((a) => a !== "-u" && a !== "--set-upstream");
    if (plain.length !== 2 || plain[0] !== "origin" || !AGENT_BRANCH.test(plain[1]!) || plain[1]!.includes("..")) {
      return deny("Push only an agent branch: git push -u origin agent/<name>.");
    }
    return mutation(ctx, "Pushes a branch to GitHub");
  }
  return mutation(ctx, `git ${sub}`, /^(rm|reset|clean|restore|checkout|rebase|stash)$/.test(sub));
}

const ENV_GLOBS = ["*.env*", "*.tfvars*", "*.dev.vars*"];

function classifyGh(args: string[], ctx: BashContext): Decision {
  const [group, sub] = args;
  if (args.some((a) => a === "--web" || a === "-w")) return deny("--web is not allowed.");
  if (group === "run" && (sub === "list" || sub === "view")) return allow;
  if (group === "pr" && ["view", "list", "checks"].includes(sub ?? "")) return allow;
  if (group === "pr" && sub === "diff") {
    const excluded = args.filter((_, i) => args[i - 1] === "--exclude" || args[i - 1] === "-e");
    if (args.includes("--name-only") || ENV_GLOBS.every((g) => excluded.includes(g))) return allow;
    return deny(`Leave env files out of the diff: add ${ENV_GLOBS.map((g) => `--exclude '${g}'`).join(" ")}`);
  }
  if (group === "repo" && sub === "view") return allow;
  if (group === "issue" && (sub === "view" || sub === "list")) return allow;
  if (group === "pr" && ["create", "comment", "review", "edit", "ready"].includes(sub ?? "")) return mutation(ctx, `gh pr ${sub}`);
  if (group === "pr" && (sub === "close" || sub === "merge")) return mutation(ctx, `gh pr ${sub}`, true);
  return deny(`gh ${group ?? ""} ${sub ?? ""} is not available to the agent.`);
}
