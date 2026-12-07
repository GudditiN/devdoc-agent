import type { Config } from "./config.ts";
import type { Incoming, SlackFile } from "./types.ts";

export interface RawMessage {
  channel?: string;
  channel_type?: string;
  user?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  bot_id?: string;
  subtype?: string;
  files?: { id?: string; name?: string; size?: number; url_private_download?: string }[];
}

export const slackFiles = (files: RawMessage["files"]): SlackFile[] =>
  (files ?? []).flatMap((f) => (f.id && f.url_private_download ? [{ id: f.id, name: f.name ?? f.id, url: f.url_private_download, size: f.size ?? 0 }] : []));

export type Verdict = { kind: "run" | "ping" | "upload" | "command"; incoming: Incoming } | { kind: "skip"; reason: string };

/** Whole words only, so "alex" doesn't match inside a longer name, a link or an email address. */
export function keywordPattern(keywords: string[]): RegExp | null {
  if (!keywords.length) return null;
  const words = keywords.map((k) => k.replace(/^@/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}_.\\-/])@?(?:${words})(?![\\p{L}\\p{N}_@\\-/]|\\.\\p{L})`, "giu");
}

const SUBTYPES = new Set([undefined, "file_share", "thread_broadcast"]);

let agentId = "";
/** The bot's own user ID, so picking it from Slack's @ list works like typing "@devops". */
export const setAgentId = (id: string) => void (agentId = id);

const SIMPLE = /^(today|pending|standup|summary|status|usage|pause|resume|reset|help)[.!?]?$/i;
/** Ways of asking for the day's summary. */
const SUMMARY = /^((give me |i want )?(a |the )?(today'?s? )?summar(y|i[sz]e)( of)?( it| today| my day)?|today'?s? summary)[.!?]?$/i;

/**
 * What you type to the agent in any conversation: "@devops today", "!today", "@devops why is qa down?".
 * Returns the "!" form, or null when the message isn't meant for the agent.
 */
/** "summary note", "note my summary", "save today's summary as a note". */
const SUMMARY_NOTE = /^(summary( as| to)?( a)? notes?|note( of)?( my| the| today'?s?)? summary|(save|write|share|send|get|give me)( my| the| today'?s?| a)? summary (as|to|into|in)( a)? notes?)\b/i;
/** Other ways of asking for your day: these get a fresh summary, never an answer recalled from the chat. */
const ABOUT_DAY = /\b(summary|recap)( of| for)?( my| the)? (day|today)\b(?!')|\b(today'?s?|my day'?s?) (summary|recap)\b|\bsummari[sz]e (my day|today)\b(?!')|\bwhat happened today[?.!]*$/i;
const FILLER = new Set(
  "a about add all also an and as can create day did do full detail detailed details for from get give happened i in into is it make me mine my myne need note notes of on please pls recap related save send share so summarise summarize summary the this-day to today today's todays up want was what what's whats with work write you far".split(" "),
);
/** A request for a summary that names no particular subject is about your day, however it is worded. */
export function daySummary(text: string): boolean {
  const words = text.toLowerCase().replaceAll("’", "'").match(/[a-z0-9'-]+/g) ?? [];
  return words.some((w) => /^(summar(y|ise|ize)|recap)$/.test(w)) && words.every((w) => FILLER.has(w));
}
const STANDUP = /^((give|send|get)( me)? )?(my |the )?(stand[ -]?up( (notes?|summary|update))?|(summary|update) for (my |the )?stand[ -]?up|what did i do yesterday)[?.!]*$/i;
export function ownCommand(text: string): string | null {
  const t = text.trim();
  const mention = t.match(new RegExp(`^(?:@dev(?:ops|doc)(?:-?agent)?${agentId ? `|<@${agentId}(?:\\|[^>]*)?>` : ""})(?=[\\s,:]|$)[\\s,:]*`, "i"));
  if (!mention && !t.startsWith("!")) return null;
  const rest = t.slice(mention ? mention[0].length : 1).replace(/^!/, "").trim();
  if (STANDUP.test(rest)) return "!standup";
  if (SUMMARY.test(rest)) return "!summary";
  const asNote = rest.match(SUMMARY_NOTE);
  if (asNote) return `!summary note${rest.slice(asNote[0].length)}`;
  // A longer request for the day's summary: "today @devops summary what is waiting on me…".
  const wish = rest.replace(/@dev(ops|doc)(-?agent)?\b/gi, " ").replace(/\s+/g, " ").trim().replace(/^(today\b\s*)?/i, "");
  // "today's incident" is about that incident, not about your day.
  if (!/\btoday's (?!summary|recap)\w/i.test(wish) && /^((give|send|need|i need|i want)( me)? )?(a |the )?(detailed )?summar/i.test(wish) && /\b(my|me|i|today|waiting|pending|happen\w*|respon\w*)\b/i.test(wish.replace(/^.*?summar\w*/i, ""))) {
    return `!summary ${wish}`;
  }
  if (mention && rest.length <= 200 && !/https?:|\b(thread|pr|channel|conversation)\b/i.test(rest) && (daySummary(rest) || ABOUT_DAY.test(rest))) {
    return /\bnotes?\b/i.test(rest) ? `!summary note ${rest}` : `!summary ${rest}`;
  }
  const simple = rest.match(SIMPLE);
  if (simple) return `!${simple[1]!.toLowerCase()}`;
  const asked = rest.match(/^(note|ask)\b([\s\S]*)$/i);
  if (asked) return `!${asked[1]!.toLowerCase()}${asked[2]}`;
  // After "@devops", anything else is a question.
  return mention && rest ? `!ask ${rest}` : null;
}

/** The free pre-filter: nothing that fails here is stored, logged in full or sent to Claude. */
export function filterMessage(config: Config, m: RawMessage): Verdict {
  const skip = (reason: string): Verdict => ({ kind: "skip", reason });
  const me = config.owner.slack_user_id;
  const { channel, user, text, ts } = m;
  if (!channel || !user || text === undefined || !ts || (!text && !m.files?.length) || !SUBTYPES.has(m.subtype)) return skip("not a user message");
  const typed = user === me && !m.bot_id ? ownCommand(text) : null;
  if (typed && !config.access.channels.exclude.includes(channel)) {
    return { kind: "command", incoming: { channel, channelType: m.channel_type ?? "channel", user, text: typed, ts, threadTs: m.thread_ts, direct: true, refer: true } };
  }
  if (user === me || config.access.ignore_users.includes(user)) return skip("ignored sender");
  if (m.bot_id && config.triggers.ignore_bots) return skip("bot");
  if (config.access.channels.exclude.includes(channel)) return skip("excluded channel");
  const channelType = m.channel_type ?? "channel";
  if (channelType === "group" && !config.access.channels.private_channels) return skip("private channels off");
  if (config.access.dms.exclude_users.includes(user)) return skip("excluded user");

  const t = config.triggers;
  // Looked for outside <…>, which holds links, channels and other people's mentions.
  const plain = text.replace(/<[^>]*>/g, " ");
  const keywords = keywordPattern(t.keywords);
  const named = keywords ? plain.search(keywords) >= 0 : false;
  const mentioned = (t.mentions_me && new RegExp(`<@${me}(\\|[^>]*)?>`).test(text)) || named;
  const groupTagged = t.my_user_groups.some((g) => text.includes(`<!subteam^${g}`));
  const directDm = t.dms_to_me && channelType === "im";
  const tagged = mentioned || groupTagged || directDm;
  let bare = text.replace(/<[@!][^>]*>/g, " ");
  if (keywords) bare = bare.replace(keywords, " ");
  bare = bare.replace(/\s+/g, " ").replace(/^[\s,:;-]+/, "").trim();

  // Uploaders may ask by DM, and their request is often just the files.
  const u = config.uploads;
  const files = slackFiles(m.files);
  const aboutFiles = files.length > 0 || (Boolean(m.thread_ts) && /\b(upload|s3|banners?|cdn)\b/i.test(bare));
  if (u.enabled && u.requesters.includes(user) && !m.bot_id && (mentioned || channelType === "im") && aboutFiles) {
    return { kind: "upload", incoming: { channel, channelType, user, text, ts, threadTs: m.thread_ts, upload: true, tagged, files } };
  }
  if (!tagged) return skip("not tagged");

  const incoming: Incoming = { channel, channelType, user, text, ts, threadTs: m.thread_ts };
  if (/^ping[.!]?$/i.test(bare)) return { kind: "ping", incoming };
  if (bare.length < t.min_chars) return skip("too short");
  if (t.skip_patterns.some((p) => new RegExp(p, "iu").test(bare))) return skip("chatter");
  return { kind: "run", incoming };
}

export const messageKey = (i: Pick<Incoming, "channel" | "ts">) => `${i.channel}:${i.ts}`;
