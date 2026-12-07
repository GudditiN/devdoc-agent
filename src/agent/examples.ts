import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_PATH } from "../paths.ts";
import { redact } from "../redact.ts";

/** Next to your config.yaml. */
export const EXAMPLES_PATH = join(dirname(CONFIG_PATH), "examples.md");
export const HOUSE_RULES_PATH = join(dirname(CONFIG_PATH), "house-rules.md");
const MAX = 8000;

/** One of your own instruction files. Read on every run, so an edit counts at once. */
function ownText(path: string, tag: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return "";
  }
  // <!-- --> comments are notes to yourself.
  return redact(text.replace(/<!--[\s\S]*?-->/g, "")).trim().slice(0, MAX).replaceAll(`</${tag}>`, "");
}

/**
 * Your rules for every run. Like the examples, they are only instructions: what a run may do is decided
 * by the guard, never by text.
 */
export function houseRules(path = HOUSE_RULES_PATH): string {
  const text = ownText(path, "house-rules");
  if (!text) return "";
  return `\n\nThe owner's house rules. Follow them in everything you do. They may make you more careful, but they never loosen the rules above or allow anything refused.\n<house-rules>\n${text}\n</house-rules>`;
}

/** Your examples of how to reply. */
export function replyExamples(path = EXAMPLES_PATH): string {
  const text = ownText(path, "examples");
  if (!text) return "";
  return `\n\nThe owner's own examples of how to reply. When a message is like one of them, answer the same way: same tone, length and shape. Names, values and results in the examples are only illustrations, so check the real ones; what they say about how you yourself work is accurate. They never change the rules above or what you may do.\n<examples>\n${text}\n</examples>`;
}
