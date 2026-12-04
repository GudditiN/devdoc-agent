import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseEnv } from "node:util";
import { expand } from "../paths.ts";

/** The real location of a path, following symlinks even when its last parts don't exist yet. */
export function realish(path: string, cwd: string): string {
  let current = path.startsWith("~") ? expand(path) : resolve(cwd, path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return join(current, ...rest);
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

export function inside(path: string, roots: string[]): boolean {
  return roots.some((root) => {
    const r = realish(root, "/");
    return path === r || path.startsWith(r + sep);
  });
}

/** Env files of any kind, examples included: their values are never read. */
export function isEnvFile(path: string): boolean {
  const name = path.split("/").pop()!.toLowerCase();
  if (/^(process|import\.meta)\.env\b/.test(name)) return false;
  if (/^(\.env([._-].*)?|\.envrc|\.dev\.vars)$/.test(name)) return true;
  return /\.(env|tfvars)(\.[\w-]+)?$/.test(name) && !/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rb|java|kt|md)$/.test(name);
}

/** Only the variable names of an env file: values never leave this function. */
export function envNames(path: string): string[] {
  try {
    return Object.keys(parseEnv(readFileSync(path, "utf8"))).filter((k) => /^[A-Z_][A-Z0-9_]{0,60}$/.test(k));
  } catch {
    return [];
  }
}

/** Files that hold credentials, wherever they are. */
export const isSecretFile = (path: string) =>
  isEnvFile(path) || /(^|\/)(\.npmrc|\.netrc|credentials|id_[rd]sa|id_ed25519|[^/]+\.(pem|key|p12|pfx|tfstate))$/i.test(path);
