import type { KnownBlock } from "@slack/types";
import type { z } from "zod";
import type { SummaryResult } from "../agent/output.ts";
import { redact } from "../redact.ts";
import { esc } from "./blocks.ts";
import { divider, layout } from "./template.ts";

export interface Report {
  /** Shown in notifications, and where blocks can't be. */
  text: string;
  blocks?: KnownBlock[];
}

const section = (text: string): KnownBlock => ({ type: "section", text: { type: "mrkdwn", text }, expand: true }) as KnownBlock;
/** Joins lines into as few sections as Slack's 3000-character limit allows. */
function sections(lines: string[]): KnownBlock[] {
  const out: string[] = [];
  for (const line of lines.map((l) => l.slice(0, 2900))) {
    if (out.length && out.at(-1)!.length + line.length < 2900) out[out.length - 1] += `\n${line}`;
    else out.push(line);
  }
  return out.map(section);
}

const ICONS: [RegExp, string][] = [[/waiting/, "⏳"], [/answered/, "✅"], [/conversation/, "💬"], [/review/i, "🔎"], [/commit/, "🛠"], [/PR/, "🔀"]];

/** "3 requests answered" as a field with an icon and a large number. */
const stat = (fact: string) => {
  const [n, ...words] = fact.split(" ");
  return `${ICONS.find(([p]) => p.test(fact))?.[1] ?? "▫️"}  *${n}*  ${words.join(" ")}`;
};

const scoreboard = (facts: string[]): KnownBlock => ({ type: "section", fields: facts.slice(0, 10).map((f) => ({ type: "mrkdwn", text: stat(f) })) });

/** The title used when a message doesn't bring its own, by the icon it starts with. */
const TITLES: Record<string, string> = { "❗": "Something went wrong", "⚠️": "Heads up", "📝": "Note", "📋": "Pending", "✅": "Done", "📩": "Message for you" };

/**
 * Any plain message in the common layout. `icon *Title*` as the first paragraph names it, and a closing
 * `_line_` becomes the note at the bottom.
 */
export function textReport(text: string): Report {
  const parts = text.split("\n\n").filter(Boolean);
  let title = parts[0]?.match(/^(\S+) \*([^*\n]+)\*$/)?.slice(1).join(" ");
  if (title) parts.shift();
  else {
    const icon = parts[0]?.match(/^(\p{Extended_Pictographic}\uFE0F?)\s*/u);
    if (icon) parts[0] = parts[0]!.slice(icon[0].length);
    title = icon ? `${icon[1]} ${TITLES[icon[1]!] ?? "Update"}` : "ℹ️ Update";
  }
  const hint = parts.length > 1 || !title.endsWith("Update") ? parts.at(-1)?.match(/(?:^|\n)_([^\n]+)_$/) : null;
  if (hint) parts[parts.length - 1] = parts.at(-1)!.slice(0, hint.index);
  const blocks: KnownBlock[] = [];
  for (const p of parts.filter(Boolean)) {
    const lines = p.split("\n");
    if (lines.every((l) => l.startsWith("▪ "))) blocks.push(scoreboard(lines.map((l) => l.slice(2))), divider);
    else blocks.push(...sections(lines));
  }
  return { text, blocks: layout(title, blocks.slice(0, 47), hint?.[1]) };
}

/** Short "I'm working on it" replies stay one line. Everything else gets the common layout. */
export const dressed = (text: string, blocks?: KnownBlock[]): KnownBlock[] | undefined =>
  blocks ?? (/^(👀 |pong$|Writing your )/.test(text) ? undefined : textReport(text).blocks);

type Summary = z.infer<typeof SummaryResult>;

const short = (s: string, n: number) => {
  const t = redact(s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Only links Claude was given are shown, so nothing written in Slack can plant one. */
function trusted(url: string | null, material: string): { url: string; label: string } | null {
  if (!url || !/^https:\/\/([\w-]+\.slack\.com|github\.com)\/[^\s<>|]*$/.test(url) || !material.includes(url)) return null;
  const pr = url.match(/github\.com\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)/);
  return { url, label: pr ? `${pr[1]}#${pr[2]}` : url.includes("github.com") ? "GitHub" : "thread" };
}

const link = (url: string | null, material: string) => {
  const t = trusted(url, material);
  return t ? `  <${t.url}|${t.label} ›>` : "";
};

const STATUS = { done: "🟢 Done", doing: "🟡 In progress", waiting: "🔵 Waiting" } as const;

const cell = (text: string) => ({ type: "raw_text", text: text || "–" });
const linkCell = (url: string | null, material: string) => {
  const t = trusted(url, material);
  return t ? { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "link", url: t.url, text: t.label }] }] } : cell("");
};

/** A table of what you still have to do. Its cells are plain text: nothing in them is interpreted. */
function stepTable(steps: Summary["next"], material: string): KnownBlock {
  const rows = [
    [cell("⚡"), cell("Next step"), cell("With"), cell("Link")],
    ...steps.map((s) => [cell(s.urgent ? "🔴" : "🟡"), cell(short(s.action, 140).replaceAll("`", "")), cell(short(s.who, 30)), linkCell(s.url, material)]),
  ];
  return { type: "table", column_settings: [{ align: "center" }, { is_wrapped: true }, { is_wrapped: true }, { is_wrapped: true }], rows } as unknown as KnownBlock;
}

/** A briefing: the takeaway, the score, each topic with its status, then what to do. */
export function summaryReport(result: Summary, date: string, material: string, facts: string[]): Report {
  const title = `📣 Your day so far  ·  ${date}`;
  const headline = `>*${esc(short(result.headline, 220))}*`;
  const topics = result.topics.slice(0, 8).map((t) => `*${esc(short(t.area, 40))}*   ${STATUS[t.status]}\n${esc(short(t.text, 220))}${link(t.url, material)}`);
  const steps = result.next.slice(0, 6);
  const others = result.others.slice(0, 4).map((i) => `🔵  ${esc(short(i.text, 160))}${link(i.url, material)}`);
  const nothing = "🎉  Nothing pending. You're all caught up.";
  const blocks: KnownBlock[] = [section(headline)];
  if (facts.length) blocks.push(scoreboard(facts));
  blocks.push(divider, ...topics.map(section), divider, section("*👉 Your next steps*"));
  blocks.push(steps.length ? stepTable(steps, material) : section(nothing));
  if (others.length) blocks.push(section(`*⏳ Waiting on others*\n${others.join("\n")}`));
  const plain = [
    `*${title}*`,
    headline,
    ...topics,
    `*👉 Your next steps*\n${steps.length ? steps.map((s) => `${s.urgent ? "🔴" : "🟡"}  ${esc(short(s.action, 140))}${link(s.url, material)}`).join("\n") : nothing}`,
    others.length ? `*⏳ Waiting on others*\n${others.join("\n")}` : "",
  ].filter(Boolean);
  return { text: plain.join("\n\n"), blocks: layout(title, blocks, "Say `@devops summary note` to save this as a note.") };
}

/** The same briefing as a document, with nothing cut short. */
export function summaryMarkdown(result: Summary, date: string, material: string, facts: string[]): string {
  const clean = (s: string) => redact(s).replace(/\s+/g, " ").trim();
  const md = (url: string | null) => {
    const t = trusted(url, material);
    return t ? `[${t.label}](${t.url})` : "";
  };
  const cell = (s: string) => clean(s).replaceAll("|", "\\|") || "–";
  return [
    `# 📣 Day summary · ${date}`,
    `> ${clean(result.headline)}`,
    facts.map((f) => `- ${clean(f)}`).join("\n"),
    ...result.topics.map((t) => `## ${clean(t.area)} · ${STATUS[t.status]}\n${clean(t.text)} ${md(t.url)}`.trim()),
    "## 👉 Next steps",
    result.next.length
      ? ["| ⚡ | Next step | With | Link |", "|---|---|---|---|", ...result.next.map((s) => `| ${s.urgent ? "🔴" : "🟡"} | ${cell(s.action)} | ${cell(s.who)} | ${md(s.url) || "–"} |`)].join("\n")
      : "Nothing pending.",
    result.others.length ? `## ⏳ Waiting on others\n${result.others.map((o) => `- ${clean(o.text)} ${md(o.url)}`.trimEnd()).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

/** A standup update in one block you can copy as it is. */
export function standupReport(result: { done: string[]; today: string[]; blockers: string[] }, date: string, worked: string): Report {
  const lines = (items: string[], none: string) =>
    items.length ? items.slice(0, 6).map((i) => `• ${esc(short(i, 110).replaceAll("`", ""))}`).join("\n") : `• ${none}`;
  const body = [`${worked}\n${lines(result.done, "Nothing recorded")}`, `Today\n${lines(result.today, "Nothing carried over")}`, `Blockers\n${lines(result.blockers, "None")}`].join("\n\n");
  const title = `🧍 Standup  ·  ${date}`;
  const block = `\`\`\`\n${body}\n\`\`\``;
  return { text: `*${title}*\n${block}`, blocks: layout(title, [section(block)], "Check it before you share. Use the copy button on the block.") };
}
