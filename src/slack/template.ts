import type { KnownBlock } from "@slack/types";

// The one layout of everything the agent sends you: a title, the body, then a closing note.

export const header = (text: string): KnownBlock => ({ type: "header", text: { type: "plain_text", text: text.slice(0, 150), emoji: true } });
export const context = (text: string): KnownBlock => ({ type: "context", elements: [{ type: "mrkdwn", text }] });
export const divider: KnownBlock = { type: "divider" };

/** "💬 Answer  ·  myapp qa", the body, and, when there is something to add, a line under a divider. */
export function layout(title: string, body: KnownBlock[], footer?: string): KnownBlock[] {
  // Nothing is cut here: a message too large for Slack fails loudly, so an approval is never shown in part.
  return [header(title), ...body, ...(footer ? [divider, context(footer)] : [])];
}
