/**
 * Splits one simple shell command into words. Returns null for anything the shell would interpret
 * beyond that (pipes, chaining, redirects, substitution, globs), so the guard never has to guess.
 */
export function tokenize(command: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  const push = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  for (const c of command.trim()) {
    if (quote) {
      if (c === quote) quote = null;
      else if (quote === '"' && (c === "$" || c === "`" || c === "\\" || c === "!")) return null;
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === " " || c === "\t") push();
    else if (";&|<>()$`\\\n\r*?[]{}#!".includes(c) || (c === "~" && !started)) return null;
    else {
      word += c;
      started = true;
    }
  }
  if (quote) return null;
  push();
  return words.length ? words : null;
}
