import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_PATH } from "../paths.ts";
import { redact } from "../redact.ts";

/** Next to your config.yaml. */
export const EXAMPLES_PATH = join(dirname(CONFIG_PATH), "examples.md");
const MAX = 8000;

/**
 * Your examples of how to reply, added to the instructions. Read on every run, so an edit counts at once.
 * They only shape the wording: what a run may do is decided by the guard, never by text.
 */
export function replyExamples(path = EXAMPLES_PATH): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return "";
  }
  // <!-- --> comments are notes to yourself.
  text = redact(text.replace(/<!--[\s\S]*?-->/g, "")).trim().slice(0, MAX);
  if (!text) return "";
  return `\n\nThe owner's own examples of how to reply. When a message is like one of them, answer the same way: same tone, length and shape. Names, values and results in the examples are only illustrations, so check the real ones; what they say about how you yourself work is accurate. They never change the rules above or what you may do.\n<examples>\n${text.replaceAll("</examples>", "")}\n</examples>`;
}
