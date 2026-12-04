import type { Section } from "./activity.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { log } from "./log.ts";
import { preview } from "./preview.ts";
import { dueToday, localParts } from "./schedule.ts";
import { esc } from "./slack/blocks.ts";
import type { Incoming, Pending } from "./types.ts";

export interface DigestDeps {
  config: Config;
  store: Store;
  replied: (incoming: Incoming) => Promise<boolean>;
  dm: (text: string) => Promise<unknown>;
  post: (channel: string, text: string) => Promise<unknown>;
  now?: () => Date;
  /** Looks for tags the agent didn't see arrive. */
  scan?: (days: number) => Promise<void>;
  /** Extra sections about what you did on a local date. */
  activity?: ((date: string) => Promise<Section[]>)[];
  /** The text of a conversation, for a summary. */
  read?: (incoming: Incoming) => Promise<{ where: string; context: string }>;
}

const part = (title: string, lines: string[]) =>
  lines.length ? `*${title} (${lines.length})*\n${lines.slice(0, 15).join("\n")}${lines.length > 15 ? `\n…and ${lines.length - 15} more` : ""}` : "";

/** What is still waiting for you. Built from Slack and local state, so it costs no Claude usage. */
export class Digest {
  constructor(private d: DigestDeps) {}

  /** Whether you have dealt with it. If you can't be sure, it stays on the list. */
  private async handled(key: string, item: Pending): Promise<boolean> {
    const answered = await this.d.replied(item.incoming).catch((err: Error) => (log.warn({ err: err.message }, "reply check"), false));
    if (answered) this.d.store.donePending(key);
    return answered;
  }

  private line(item: Pending): string {
    const when = new Date(Number(item.incoming.ts) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: this.d.config.timezone });
    const words = preview(item.incoming.text, 120);
    return `${when} · *${esc(item.who)}* in ${esc(item.where)}: ${esc(words)}${item.permalink ? ` <${item.permalink}|open>` : ""}`;
  }

  /** A source that fails says so, rather than looking like a quiet day. */
  private async look(what: string, job: () => Promise<unknown>, problems: string[]): Promise<void> {
    await job().catch((err: Error) => {
      log.warn({ err: err.message }, what);
      problems.push(`⚠️ Couldn't check ${what}: ${esc(err.message.slice(0, 200))}`);
    });
  }

  private mine(): string[] {
    const changes = this.d.store.waitingChanges().map((c) => `• ${esc(c.who)}: ${esc(c.proposedChange!.slice(0, 120))}`);
    const uploads = this.d.store.openUploads().map((u) => `• ${esc(u.who)}: ${u.items.length} file(s) for ${esc(u.prefix)}`);
    return [part("Proposed changes not started", changes), part("Uploads waiting for you", uploads)];
  }

  async build(): Promise<string> {
    const days = this.d.config.digest.lookback_days;
    const waiting: string[] = [];
    const problems: string[] = [];
    await this.look("Slack for tags", async () => this.d.scan?.(days), problems);
    for (const { key, item } of this.d.store.openPending(days)) {
      if (!(await this.handled(key, item))) waiting.push(`• ${this.line(item)}`);
    }
    const body = [part("Waiting for your reply", waiting), ...this.mine(), ...problems].filter(Boolean);
    return body.length ? `📋 *Pending, last ${days} days*\n\n${body.join("\n\n")}` : "📋 Nothing is waiting for you. 🎉";
  }

  /** A short view of today: the takeaway, what needs you, what you did. */
  async today(refs: Incoming[] = [], facts: string[] = []): Promise<string> {
    const date = (d: Date) => localParts(d, this.d.config.timezone).date;
    const clock = this.d.now?.() ?? new Date();
    const now = date(clock);
    const waiting: string[] = [];
    const earlier: string[] = [];
    const answered = new Map<string, number>();
    const problems: string[] = [];
    await this.look("Slack for tags", async () => this.d.scan?.(this.d.config.digest.lookback_days), problems);
    const did: string[] = [];
    const counts: string[] = [];
    for (const [n, source] of (this.d.activity ?? []).entries()) {
      await this.look(`activity source ${n + 1}`, async () => {
        for (const s of await source(now)) {
          refs.push(...(s.refs ?? []));
          if (!s.lines.length) continue;
          if (s.noun) counts.push(`${s.lines.length} ${s.noun[s.lines.length === 1 ? 0 : 1]}`);
          const more = s.lines.length > 8 ? `  +${s.lines.length - 8} more` : "";
          if (s.inline) did.push(`*${s.title}*\n${s.lines.slice(0, 8).join("  ·  ")}${more}`);
          else did.push(`*${s.title}*\n${s.lines.slice(0, 8).join("\n")}${more}`);
        }
      }, problems);
    }
    for (const { key, item, done } of this.d.store.recentPending(this.d.config.digest.lookback_days)) {
      const closed = done || (await this.handled(key, item));
      const today = date(new Date(Number(item.incoming.ts) * 1000)) === now;
      if (today || !closed) refs.push(item.incoming);
      if (!closed) (today ? waiting : earlier).push(`•  ${this.line(item)}`);
      else if (today) {
        const who = `${esc(item.who)}${item.where.startsWith("#") ? ` in ${esc(item.where)}` : ""}`;
        const label = item.permalink ? `<${item.permalink}|${who}>` : who;
        answered.set(label, (answered.get(label) ?? 0) + 1);
      }
    }
    const replied = [...answered.values()].reduce((a, b) => a + b, 0);
    const names = [...answered].map(([label, n]) => (n > 1 ? `${label} ×${n}` : label));
    if (names.length) did.unshift(`*✅ Answered*\n${names.join("  ·  ")}`);
    if (replied) counts.unshift(`${replied} request${replied === 1 ? "" : "s"} answered`);
    const open = waiting.length + earlier.length;
    counts.unshift(`${open} waiting for you`);
    facts.push(...counts);
    const headline = open
      ? `>*${open} ${open === 1 ? "message is" : "messages are"} waiting for your reply.*`
      : ">*You're all caught up. Nothing is waiting for your reply.* 🎉";
    const title = `🗓 *Today at a glance  ·  ${clock.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: this.d.config.timezone })}*`;
    return [
      title,
      headline,
      counts.map((c) => `▪ ${c}`).join("\n"),
      part("⏳ From today", waiting),
      part("🕘 From earlier", earlier),
      ...this.mine(),
      did.join("\n\n"),
      problems.join("\n"),
    ].filter(Boolean).join("\n\n");
  }

  /** What you did on one local date, with the conversations behind it, and what is still open. */
  async standupMaterial(date: string): Promise<string> {
    const days = this.d.config.digest.lookback_days;
    const refs: Incoming[] = [];
    const problems: string[] = [];
    const did: string[] = [];
    const open: string[] = [];
    await this.look("Slack for tags", async () => this.d.scan?.(days), problems);
    for (const [n, source] of (this.d.activity ?? []).entries()) {
      await this.look(`activity source ${n + 1}`, async () => {
        for (const s of await source(date)) {
          refs.push(...(s.refs ?? []));
          if (s.lines.length) did.push(`${s.title}\n${s.lines.slice(0, 30).join("\n")}`);
        }
      }, problems);
    }
    for (const { key, item, done } of this.d.store.recentPending(days)) {
      const closed = done || (await this.handled(key, item));
      if (localParts(new Date(Number(item.incoming.ts) * 1000), this.d.config.timezone).date === date) refs.push(item.incoming);
      if (!closed) open.push(this.line(item));
    }
    return [`# Activity on ${date}`, ...did, "# Still waiting for a reply", ...open, ...problems, "# Conversations", await this.talks(refs)].join("\n\n").slice(0, 60_000);
  }

  private async talks(refs: Incoming[]): Promise<string> {
    const seen = new Set<string>();
    const talks: string[] = [];
    for (const ref of refs) {
      const key = `${ref.channel}:${ref.threadTs ?? ""}`;
      if (seen.has(key) || talks.length >= 15) continue;
      seen.add(key);
      const c = await this.d.read?.(ref).catch(() => undefined);
      if (c) talks.push(`## ${c.where}\n${c.context.slice(-3500)}`);
    }
    return talks.join("\n\n");
  }

  /** Once on each standup day, from its time on. Marked first, so a failure never burns your checks in a loop. */
  async standupTick(send: () => Promise<unknown>): Promise<void> {
    const c = this.d.config.standup;
    if (!c.enabled) return;
    const today = dueToday(this.d.now?.() ?? new Date(), c.time, this.d.config.timezone, this.d.store.get("standup-date"), c.days);
    if (!today) return;
    this.d.store.set("standup-date", today);
    await send();
  }

  /** Today's list plus what was said in those conversations, for Claude to summarise. */
  async material(): Promise<{ text: string; facts: string[] }> {
    const refs: Incoming[] = [];
    const facts: string[] = [];
    const list = await this.today(refs, facts);
    return { text: `${list}\n\n# Conversations\n${await this.talks(refs)}`.slice(0, 60_000), facts };
  }

  /**
   * The first start of the day: what is waiting for you, and a suggested reply for the newest messages
   * that never had one. Drafts only reach your DM; nothing is sent without you.
   */
  async start(draft: (incoming: Incoming) => Promise<unknown>): Promise<void> {
    const c = this.d.config.digest;
    if (!c.on_start) return;
    const today = localParts(this.d.now?.() ?? new Date(), this.d.config.timezone).date;
    if (this.d.store.get("start-date") === today) return;
    let text = (await this.build()).slice(0, 37_000);
    const fresh = this.d.store
      .openPending(c.lookback_days)
      .filter((p) => !this.d.store.wasHandled(p.key))
      .sort((a, b) => Number(b.item.incoming.ts) - Number(a.item.incoming.ts))
      .slice(0, c.draft_on_start);
    if (fresh.length) text += `\n\n_Drafting replies for ${fresh.length} of these. They arrive in your DM, and nothing is sent until you press Send as me._`;
    await (c.channel ? this.d.post(c.channel, text) : this.d.dm(text));
    this.d.store.set("start-date", today);
    for (const { item } of fresh) void draft(item.incoming).catch((err: Error) => log.warn({ err: err.message }, "draft"));
  }

  /** Posts once a day at the configured time. */
  async tick(): Promise<void> {
    const c = this.d.config.digest;
    if (!c.enabled) return;
    const today = dueToday(this.d.now?.() ?? new Date(), c.time, this.d.config.timezone, this.d.store.get("digest-date"), c.days);
    if (!today) return;
    const text = (await this.build()).slice(0, 38_000);
    await (c.channel ? this.d.post(c.channel, text) : this.d.dm(text));
    this.d.store.set("digest-date", today);
  }
}
