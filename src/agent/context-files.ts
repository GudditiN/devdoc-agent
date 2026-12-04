import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_PATH } from "../paths.ts";

/** Your notes about each project: config/project-context/<project>.md. */
export const CONTEXT_DIR = join(dirname(CONFIG_PATH), "project-context");

/** The notes file for a project, if you wrote one. It is read only when a run needs it, to save your plan. */
export function contextFile(project: string, dir = CONTEXT_DIR): string | null {
  const path = join(dir, `${project}.md`);
  return /^[\w.-]+$/.test(project) && existsSync(path) ? path : null;
}
