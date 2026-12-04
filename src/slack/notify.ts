import type { KnownBlock } from "@slack/types";

/** The one way the bot talks: a DM to the owner. */
export interface Owner {
  dm(text: string, blocks?: KnownBlock[]): Promise<string>;
  update(ts: string, text: string, blocks?: KnownBlock[]): Promise<void>;
}
