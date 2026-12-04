import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { WebClient } from "@slack/web-api";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { filterMessage, messageKey, ownCommand } from "./filter.ts";
import { preview } from "./preview.ts";
import { localParts } from "./schedule.ts";
import { esc } from "./slack/blocks.ts";
import type { Incoming } from "./types.ts";

const run = promisify(execFile);
export type Gh = (args: string[]) => Promise<string>;
export const ghCli: Gh = async (args) => (await run("gh", args, { timeout: 30_000 })).stdout;

export interface Section {
  title: string;
  lines: string[];
  /** Shown on one line, side by side. */
  inline?: boolean;
  /** How to count the lines: one, many. */
  noun?: [string, string];
  /** The conversations behind the lines, for a summary. */
  refs?: Incoming[];
}

interface Match {
  ts?: string;
  user?: string;
  username?: string;
  text?: string;
  permalink?: string;
  channel?: { id?: string; name?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean };
}

const search = async (user: Pick<WebClient, "search">, query: string): Promise<Match[]> =>
  ((await user.search.messages({ query, sort: "timestamp", sort_dir: "desc", count: 100 })).messages?.matches ?? []) as Match[];

/** Slack's own notices and the agent's posts aren't something you said. */
const NOISE = /^(<@\w+(\|[^>]*)?> )?has (joined|left|renamed|archived) the|^(🤖|🗓|📋|:robot_face:|:spiral_calendar_pad:|:clipboard:)/u;

/** "mpdm-ann--bob--cat-1" is how search names a group DM. */
function place(m: Match, me = ""): string {
  if (m.channel?.is_im) return "a DM";
  if (!m.channel?.is_mpim) return `#${m.channel?.name ?? "channel"}`;
  const people = (m.channel.name ?? "").replace(/^mpdm-|-\d+$/g, "").split("--").filter((n) => n && n !== me);
  return people.length ? `${people.slice(0, 3).join(", ")}${people.length > 3 ? ` +${people.length - 3}` : ""}` : "a group DM";
}

/** Records tags of you from the last `days` days that the agent didn't see arrive. Costs no Claude usage. */
export async function scanTags(user: Pick<WebClient, "search"> & Partial<Pick<WebClient, "users">>, store: Store, config: Config, days: number, now = new Date()): Promise<void> {
  const since = now.getTime() / 1000 - days * 86_400;
  for (const query of [`<@${config.owner.slack_user_id}>`, ...config.triggers.keywords]) {
    for (const m of await search(user, query)) {
      if (!m.ts || Number(m.ts) < since) continue;
      const verdict = filterMessage(config, {
        channel: m.channel?.id,
        channel_type: m.channel?.is_im ? "im" : m.channel?.is_mpim ? "mpim" : m.channel?.is_private ? "group" : "channel",
        user: m.user,
        text: m.text,
        ts: m.ts,
        thread_ts: m.permalink ? (new URL(m.permalink).searchParams.get("thread_ts") ?? undefined) : undefined,
      });
      if (verdict.kind !== "run" && verdict.kind !== "upload") continue;
      if (verdict.incoming.tagged === false) continue;
      store.addPending(messageKey(verdict.incoming), { incoming: verdict.incoming, who: (await firstName(user, m.user)) ?? m.username ?? "someone", where: m.channel?.is_mpim ? "a group DM" : place(m), permalink: m.permalink }, Number(m.ts));
    }
  }
}

/** People's first names, looked up once. */
const known = new Map<string, string>();
async function firstName(user: Partial<Pick<WebClient, "users">>, id: string | undefined): Promise<string | undefined> {
  if (!id) return undefined;
  if (!known.has(id)) {
    const info = await user.users?.info({ user: id }).then((r) => r.user, () => undefined);
    const name = (info?.profile?.display_name || info?.profile?.real_name || info?.real_name || info?.name)?.split(/[\s.]+/)[0];
    if (!name) return undefined;
    known.set(id, name[0]!.toUpperCase() + name.slice(1));
  }
  return known.get(id);
}

async function groupName(user: Partial<Pick<WebClient, "users" | "conversations">>, channel: string, me: string): Promise<string | undefined> {
  const members = await user.conversations?.members({ channel, limit: 10 }).then((r) => r.members ?? [], () => []);
  const names = (await Promise.all((members ?? []).filter((m) => m !== me).slice(0, 3).map((m) => firstName(user, m)))).filter(Boolean);
  const rest = (members?.length ?? 0) - 1 - names.length;
  return names.length ? `${names.join(", ")}${rest > 0 ? ` +${rest}` : ""}` : undefined;
}

/** Who a DM is with. Search doesn't always say, so ask about the conversation first. */
async function dmName(user: Partial<Pick<WebClient, "users" | "conversations">>, channel: string, me: string, fallback = ""): Promise<string> {
  const other = await user.conversations?.info({ channel }).then((r) => (r.channel as { user?: string } | undefined)?.user, () => undefined);
  if (other === me) return "notes to yourself";
  const name = await firstName(user, other ?? fallback);
  return name ? `${name} (DM)` : "a DM";
}

/** Where you wrote in Slack today, one line per conversation. */
export async function slackSent(user: Pick<WebClient, "search"> & Partial<Pick<WebClient, "users" | "conversations">>, config: Config, date: string, skipChannel: string): Promise<Section> {
  const places = new Map<string, { count: number; last: Match }>();
  for (const m of await search(user, `from:<@${config.owner.slack_user_id}>`)) {
    const id = m.channel?.id;
    if (!m.ts || !id || id === skipChannel || id === config.digest.channel || config.access.channels.exclude.includes(id)) continue;
    if (m.channel?.is_im && config.access.dms.exclude_users.includes(m.channel.name ?? "")) continue;
    if (localParts(new Date(Number(m.ts) * 1000), config.timezone).date !== date || ownCommand(m.text ?? "") !== null || NOISE.test(m.text ?? "")) continue;
    const seen = places.get(id);
    // Newest first, so the first one seen is the latest.
    places.set(id, { count: (seen?.count ?? 0) + 1, last: seen?.last ?? m });
  }
  const lines: string[] = [];
  const refs: Incoming[] = [];
  for (const [id, { last }] of places) {
    const me = config.owner.slack_user_id;
    const label = last.channel?.is_im
      ? await dmName(user, id, me, last.channel.name)
      : ((last.channel?.is_mpim ? await groupName(user, id, me) : undefined) ?? place(last, last.username));
    lines.push(last.permalink ? `<${last.permalink}|${esc(label)}>` : esc(label));
    refs.push({
      channel: id,
      channelType: last.channel?.is_im ? "im" : last.channel?.is_mpim ? "mpim" : "channel",
      user: config.owner.slack_user_id,
      text: last.text ?? "",
      ts: last.ts!,
      threadTs: last.permalink ? (new URL(last.permalink).searchParams.get("thread_ts") ?? undefined) : undefined,
    });
  }
  return { title: "💬 Chats", lines, refs, inline: true, noun: ["conversation", "conversations"] };
}

interface Found {
  repository?: { nameWithOwner?: string; fullName?: string };
  number?: number;
  title?: string;
  state?: string;
  url?: string;
  updatedAt?: string;
  createdAt?: string;
  commit?: { message?: string; author?: { date?: string } };
}

/** Your pull requests and commits today, and reviews waiting for you. */
export async function githubToday(gh: Gh, config: Config, date: string, now = new Date()): Promise<Section[]> {
  // A day early, then filtered by your local date.
  const from = new Date(Math.min(now.getTime() - 86_400_000, Date.parse(date)) - 86_400_000).toISOString().slice(0, 10);
  const today = (iso?: string) => Boolean(iso) && localParts(new Date(iso!), config.timezone).date === date;
  const find = async (args: string[]) => JSON.parse(await gh(["search", ...args, "--limit", "50"])) as Found[];
  const fields = ["--json", "repository,number,title,state,url,updatedAt"];
  // Your open pull requests from the last month that need a push: no draft, a day old or more.
  const open = (review: string) => find(["prs", "--author=@me", "--state=open", "--draft=false", `--review=${review}`, `--updated=>=${new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10)}`, "--json", "repository,number,title,state,url,createdAt"]);
  const old = (f: Found) => Boolean(f.createdAt) && now.getTime() - Date.parse(f.createdAt!) >= 86_400_000;
  const [approved, unreviewed, mine, reviewed, waiting, commits] = await Promise.all([
    open("approved"),
    open("none"),
    find(["prs", "--author=@me", `--updated=>=${from}`, ...fields]),
    find(["prs", "--reviewed-by=@me", `--updated=>=${from}`, ...fields]),
    find(["prs", "--review-requested=@me", "--state=open", ...fields]),
    find(["commits", "--author=@me", `--author-date=>=${from}`, "--json", "repository,commit,url"]),
  ]);
  const repo = (f: Found) => f.repository?.nameWithOwner ?? f.repository?.fullName ?? "";
  const pr = (f: Found) => `• <${f.url}|${esc(repo(f).split("/").pop()!)}#${f.number}> ${esc((f.title ?? "").slice(0, 70))} (${f.state?.toLowerCase()})`;
  const stuck = (list: Found[], why: string) => list.filter(old).map((f) => `• <${f.url}|${esc(repo(f).split("/").pop()!)}#${f.number}> ${esc((f.title ?? "").slice(0, 60))} (${why})`);
  return [
    { title: "🔀 Your pull requests", noun: ["of your PRs updated", "of your PRs updated"], lines: mine.filter((f) => today(f.updatedAt)).map(pr) },
    { title: "🔎 Reviewed", noun: ["PR reviewed", "PRs reviewed"], lines: reviewed.filter((f) => today(f.updatedAt) && !mine.some((m) => m.url === f.url)).map(pr) },
    { title: "👀 Reviews waiting for you", noun: ["review waiting", "reviews waiting"], lines: waiting.map(pr) },
    { title: "⏰ Your PRs stuck over a day", noun: ["PR stuck", "PRs stuck"], lines: [...stuck(approved, "approved, not merged"), ...stuck(unreviewed, "no review yet")] },
    { title: "🛠 Commits", noun: ["commit", "commits"], lines: commits.filter((c) => today(c.commit?.author?.date)).map((c) => `• <${c.url}|${esc(repo(c).split("/").pop()!)}> ${esc((c.commit?.message ?? "").split("\n")[0]!.slice(0, 70))}`) },
  ];
}
