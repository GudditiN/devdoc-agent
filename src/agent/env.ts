import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AWS_DIR } from "../paths.ts";

const ATTRIBUTES = fileURLToPath(new URL("./gitattributes", import.meta.url));

const PASS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM", "SSH_AUTH_SOCK"];

/**
 * The only environment Claude Code gets. No Slack tokens, no API key, and AWS files that contain
 * nothing but short-lived read-only credentials.
 */
export function agentEnv(oauthToken?: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASS) if (base[name]) env[name] = base[name];
  return {
    ...env,
    AWS_CONFIG_FILE: join(AWS_DIR, "config"),
    AWS_SHARED_CREDENTIALS_FILE: join(AWS_DIR, "credentials"),
    AWS_PAGER: "",
    GIT_PAGER: "cat",
    GH_PAGER: "cat",
    GH_PROMPT_DISABLED: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.attributesFile",
    GIT_CONFIG_VALUE_0: ATTRIBUTES,
    CLAUDE_AGENT_SDK_CLIENT_APP: "devops-agent/1.0.0",
    ...(oauthToken ? { CLAUDE_CODE_OAUTH_TOKEN: oauthToken } : {}),
  };
}
