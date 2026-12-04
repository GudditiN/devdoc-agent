import type { KnownBlock } from "@slack/types";

type Send = (text: string, blocks?: KnownBlock[]) => Promise<unknown>;

/** Posts to your agent channel; if that fails (archived, removed), you still get it in your DM, with the reason. */
export function deliver(channel: string, post: (channel: string, text: string, blocks?: KnownBlock[]) => Promise<unknown>, dm: Send): Send {
  return async (text, blocks) => {
    if (!channel) return dm(text, blocks);
    try {
      return await post(channel, text, blocks);
    } catch (err) {
      await dm(`⚠️ I couldn't post in your agent channel (${(err as Error).message.slice(0, 120)}), so here it is.`);
      return dm(text, blocks);
    }
  };
}
