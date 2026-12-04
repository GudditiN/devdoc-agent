import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Expands a leading "~" and makes the path absolute. */
export function expand(p: string): string {
  return resolve(p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);
}

/** Runtime files live outside the repo (and outside any synced folder). */
export const HOME_DIR = expand(process.env.DEVOPS_AGENT_HOME ?? "~/.devops-agent");
const PROJECT_ENV = fileURLToPath(new URL("../.env", import.meta.url));
/** DOTENV_PATH if set, else .env in the project root, else ~/.devops-agent/.env. */
export const ENV_PATH = expand(process.env.DOTENV_PATH ?? (existsSync(PROJECT_ENV) ? PROJECT_ENV : join(HOME_DIR, ".env")));
const PROJECT_CONFIG = fileURLToPath(new URL("../config/config.yaml", import.meta.url));
/** config/config.yaml in the project, else ~/.devops-agent/config.yaml. */
export const CONFIG_PATH = existsSync(PROJECT_CONFIG) ? PROJECT_CONFIG : join(HOME_DIR, "config.yaml");
export const DB_PATH = join(HOME_DIR, "state.db");
export const AWS_DIR = join(HOME_DIR, "aws");
export const SCRATCH_DIR = expand("~/agent-worktrees/_scratch");
