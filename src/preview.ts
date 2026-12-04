import { redact } from "./redact.ts";

/** One line of a Slack message for a list: code blocks and secret-looking values never appear in it. */
export function preview(text: string, length = 100): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, " [code] ")
    .replace(/`[^`\n]{24,}`/g, "[code]")
    .replace(/<[@!#][^>]*>/g, "")
    .replace(/<([^>|]*)\|([^>]*)>/g, "$2")
    .replace(/<([^>]*)>/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  // Long unbroken strings are usually keys or tokens.
  const safe = redact(plain).replace(/(?<![\w/.:-])[A-Za-z0-9+=_]{32,}(?![\w/.-])/g, "[redacted]").replace(/\s+/g, " ").trim();
  return safe.length > length ? `${safe.slice(0, length)}…` : safe;
}
