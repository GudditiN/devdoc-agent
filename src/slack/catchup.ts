import type { WebClient } from "@slack/web-api";
import type { Store } from "../db.ts";
import type { RawMessage } from "../filter.ts";

/** Finds tags that arrived while the Mac was asleep or the bot was down. Needs the search:read user scope. */
export async function catchUp(user: WebClient, store: Store, ownerId: string, keywords: string[], handle: (m: RawMessage) => Promise<void>): Promise<void> {
  const since = store.get("catchup-ts");
  const started = String(Date.now() / 1000);
  if (since) {
    const matches = [];
    for (const query of [`<@${ownerId}>`, ...keywords]) {
      const res = await user.search.messages({ query, sort: "timestamp", sort_dir: "desc", count: 40 });
      matches.push(...(res.messages?.matches ?? []));
    }
    // The filter and the once-only claim deal with false hits and repeats.
    const missed = matches.filter((m) => m.ts && m.ts > since).sort((a, b) => Number(a.ts) - Number(b.ts));
    for (const m of missed) {
      const c = m.channel as { id?: string; is_im?: boolean; is_mpim?: boolean; is_private?: boolean } | undefined;
      const threadTs = m.permalink ? (new URL(m.permalink).searchParams.get("thread_ts") ?? undefined) : undefined;
      await handle({
        channel: c?.id,
        channel_type: c?.is_im ? "im" : c?.is_mpim ? "mpim" : c?.is_private ? "group" : "channel",
        user: m.user,
        text: m.text,
        ts: m.ts,
        thread_ts: threadTs,
      });
    }
  }
  // Overlap by a few minutes: search indexing lags, and duplicates are dropped anyway.
  store.set("catchup-ts", String(Number(started) - 300));
}

/** The same for what you typed to the agent while it was away. Uses the bot token. */
export async function catchUpDirect(bot: WebClient, channel: string, store: Store, handle: (m: RawMessage) => Promise<void>): Promise<void> {
  const since = store.get("direct-ts");
  const started = String(Date.now() / 1000);
  if (since) {
    const res = await bot.conversations.history({ channel, oldest: since, limit: 30 });
    for (const m of (res.messages ?? []).reverse()) await handle({ ...(m as RawMessage), channel, channel_type: "im" });
  }
  store.set("direct-ts", String(Number(started) - 60));
}
