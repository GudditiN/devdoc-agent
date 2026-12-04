import { ownCommand } from "../filter.ts";
import type { WebClient } from "@slack/web-api";
import type { Config } from "../config.ts";
import { slackFiles } from "../filter.ts";
import { redact } from "../redact.ts";
import type { Incoming, SlackFile } from "../types.ts";

export interface Conversation {
  who: string;
  where: string;
  permalink?: string;
  context: string;
}

/** Reads a thread (or the messages just before) with your user token. Name lookups are cached. */
export class SlackContext {
  private names = new Map<string, string>();

  constructor(
    private client: WebClient,
    private config: Config,
  ) {}

  async name(userId: string): Promise<string> {
    const cached = this.names.get(userId);
    if (cached) return cached;
    const info = await this.client.users.info({ user: userId }).catch(() => undefined);
    const name = info?.user?.profile?.real_name || info?.user?.real_name || info?.user?.name || userId;
    this.names.set(userId, name);
    return name;
  }

  private async resolveMentions(text: string): Promise<string> {
    let out = text;
    for (const id of new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]!))) {
      out = out.replace(new RegExp(`<@${id}(\\|[^>]*)?>`, "g"), `@${await this.name(id)}`);
    }
    return out;
  }

  /** Whether you answered after this message: in its thread, or anywhere later in a DM. */
  async repliedSince(incoming: Incoming, me: string): Promise<boolean> {
    const { channel, ts, threadTs, channelType } = incoming;
    // A command to the agent isn't an answer to the person.
    const mine = (list: { user?: string; ts?: string; text?: string }[] | undefined) =>
      (list ?? []).some((m) => m.user === me && Number(m.ts) > Number(ts) && ownCommand(m.text ?? "") === null);
    const thread = await this.client.conversations.replies({ channel, ts: threadTs ?? ts, limit: 100 });
    if (mine(thread.messages)) return true;
    if (threadTs || (channelType !== "im" && channelType !== "mpim")) return false;
    return mine((await this.client.conversations.history({ channel, oldest: ts, limit: 50 })).messages);
  }

  /** A conversation around a message, including what came after it, with your own lines marked. */
  async transcript(incoming: Incoming, me: string): Promise<{ where: string; context: string }> {
    const { channel, ts, threadTs } = incoming;
    const replies = async (root: string) => (await this.client.conversations.replies({ channel, ts: root, limit: 60 })).messages ?? [];
    let messages;
    if (threadTs) messages = await replies(threadTs);
    else {
      const around = (await this.client.conversations.history({ channel, oldest: String(Number(ts) - 6 * 3600), limit: 60 })).messages ?? [];
      messages = [...around].reverse();
      // Answers often sit in threads under the messages.
      const threads = messages.filter((m) => m.reply_count && m.ts).slice(-6);
      for (const t of threads) messages.splice(messages.indexOf(t), 1, ...(await replies(t.ts!)));
    }
    const lines: string[] = [];
    for (const m of messages) {
      if (!m.text || (m.user && this.config.access.dms.exclude_users.includes(m.user))) continue;
      const who = m.user === me ? "ME" : m.user ? await this.name(m.user) : "bot";
      const at = new Date(Number(m.ts) * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: this.config.timezone });
      lines.push(`[${at}] ${who}${m.thread_ts && m.thread_ts !== m.ts ? " (in thread)" : ""}: ${await this.resolveMentions(m.text)}`);
    }
    const info = await this.client.conversations.info({ channel }).catch(() => undefined);
    const where = incoming.channelType === "im" ? "a DM" : incoming.channelType === "mpim" ? "a group DM" : info?.channel?.name ? `#${info.channel.name}` : "a channel";
    const permalink = await this.client.chat.getPermalink({ channel, message_ts: ts }).then((r) => r.permalink, () => undefined);
    return { where: permalink ? `${where} (${permalink})` : where, context: redact(lines.join("\n")).slice(-12_000) };
  }

  async threadFiles(incoming: Incoming): Promise<SlackFile[]> {
    if (!incoming.threadTs) return [];
    const res = await this.client.conversations.replies({ channel: incoming.channel, ts: incoming.threadTs, limit: 50 });
    return (res.messages ?? []).flatMap((m) => slackFiles(m.files));
  }

  async read(incoming: Incoming): Promise<Conversation> {
    const { channel, ts, threadTs } = incoming;
    const messages = threadTs
      ? ((await this.client.conversations.replies({ channel, ts: threadTs, limit: 50 })).messages ?? [])
      : ((await this.client.conversations.history({ channel, latest: ts, inclusive: true, limit: 8 })).messages ?? []).reverse();
    const excluded = this.config.access.dms.exclude_users;
    const lines: string[] = [];
    for (const m of messages) {
      const files = m.files?.length ? ` [files: ${m.files.map((f) => `${f.name} (file ${f.id})`).join(", ")}]` : "";
      if ((!m.text && !files) || (m.user && excluded.includes(m.user))) continue;
      const mark = m.ts === ts ? " ← tagged" : "";
      lines.push(`${m.user ? await this.name(m.user) : "bot"}${mark}: ${await this.resolveMentions(m.text ?? "")}${files}`);
    }
    const who = await this.name(incoming.user);
    if (!messages.some((m) => m.ts === ts)) lines.push(`${who} ← tagged: ${await this.resolveMentions(incoming.text)}`);
    const info = await this.client.conversations.info({ channel }).catch(() => undefined);
    const where = incoming.channelType === "im" ? "a DM" : incoming.channelType === "mpim" ? "a group DM" : info?.channel?.name ? `#${info.channel.name}` : "a channel";
    const permalink = await this.client.chat.getPermalink({ channel, message_ts: ts }).then((r) => r.permalink, () => undefined);
    // Keep the newest part when a thread is very long.
    return { who, where, permalink, context: redact(lines.join("\n")).slice(-12_000) };
  }
}

/** Downloads a Slack file with your token, which is only ever sent to Slack. */
export async function downloadSlackFile(token: string, file: SlackFile, maxBytes: number): Promise<Buffer> {
  const url = new URL(file.url);
  if (url.protocol !== "https:" || url.hostname !== "files.slack.com") throw new Error(`Unexpected file address for ${file.name}`);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Slack refused ${file.name} (HTTP ${res.status})`);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) throw new Error(`${file.name} is too large`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) throw new Error(`${file.name} is too large`);
  if ((res.headers.get("content-type") ?? "").startsWith("text/html")) throw new Error(`Could not download ${file.name}: add the files:read user scope`);
  return data;
}
