import type { KnownBlock } from "@slack/types";
import type { WebClient } from "@slack/web-api";
import { log } from "../log.ts";
import { dressed } from "./report.ts";

export type Reply = (text: string, blocks?: KnownBlock[]) => Promise<void>;

export interface HomeDeps {
  /** Your own agent channel (digest.channel). Empty: everything goes to your DM. */
  channel: string;
  owner: string;
  botId: string;
  user: Pick<WebClient, "conversations" | "chat">;
  bot: Pick<WebClient, "chat">;
}

/**
 * A reply into your agent channel, for something you typed there. Null, meaning "use the DM", when it was
 * typed elsewhere or anyone besides you and the agent can read that channel.
 */
export async function homeReply(d: HomeDeps, typedIn: string): Promise<Reply | null> {
  if (!d.channel || typedIn !== d.channel || d.channel.startsWith("D")) return null;
  // Checked every time: someone may have joined since.
  const members = await d.user.conversations.members({ channel: d.channel, limit: 10 }).then((r) => r.members ?? [], (err: Error) => (log.warn({ err: err.message }, "channel members"), null));
  if (!members?.includes(d.owner) || members.some((m) => m !== d.owner && m !== d.botId)) return null;
  // As the agent when it has been invited, otherwise under your name.
  const client = members.includes(d.botId) ? d.bot : d.user;
  return async (text, blocks) => {
    // The marker keeps an answer from ever reading as a command of yours.
    await client.chat.postMessage({ channel: d.channel, text: `${client === d.bot ? "" : "🤖 "}${text}`.slice(0, 38_000), blocks: dressed(text, blocks), unfurl_links: false, unfurl_media: false });
  };
}
