import type { KnownBlock } from "@slack/types";
import { App, type BlockAction, LogLevel } from "@slack/bolt";
import { WebClient } from "@slack/web-api";
import type { Config, Secrets } from "../config.ts";
import type { Store } from "../db.ts";
import { type RawMessage, filterMessage, messageKey, ownCommand, slackFiles, daySummary } from "../filter.ts";
import type { Flow } from "../flow.ts";
import { log } from "../log.ts";
import type { Incoming } from "../types.ts";
import type { Approvals } from "./approvals.ts";
import type { Uploads } from "../uploads/flow.ts";
import { ACTIONS, EDIT_MODAL, UPLOAD_ACTIONS, UPLOAD_MODAL, cardBlocks, editModal, esc, uploadBlocks, uploadModal } from "./blocks.ts";
import type { Reply } from "./home.ts";
import { dressed } from "./report.ts";
import type { Owner } from "./notify.ts";

/** A DM is only a valid digest target when it is your own: the list must not reach another person. */
export async function assertDigestTarget(user: Pick<WebClient, "conversations">, id: string, me: string): Promise<void> {
  if (!id.startsWith("D")) return;
  const { channel } = await user.conversations.info({ channel: id });
  if ((channel as { user?: string } | undefined)?.user !== me) throw new Error(`digest.channel ${id} is a DM with someone else. Use a channel, your self-DM, or leave it empty.`);
}

export function createSlack(secrets: Secrets, config: Config) {
  const app = new App({ token: secrets.slackBotToken, appToken: secrets.slackAppToken, socketMode: true, logLevel: LogLevel.WARN });
  const user = new WebClient(secrets.slackUserToken);
  let dmChannel = "";
  const channel = async () =>
    (dmChannel ||= (await app.client.conversations.open({ users: config.owner.slack_user_id })).channel!.id!);
  const owner: Owner = {
    // Unfurling is off: a link in a draft must not be fetched by anything.
    async dm(text, blocks) {
      const res = await app.client.chat.postMessage({ channel: await channel(), text, blocks: dressed(text, blocks), unfurl_links: false, unfurl_media: false });
      return res.ts!;
    },
    async update(ts, text, blocks) {
      await app.client.chat.update({ channel: await channel(), ts, text, blocks });
    },
  };
  const postAsOwner = async (i: Incoming, text: string) => {
    const threadTs = i.threadTs ?? (i.channelType === "im" || i.channelType === "mpim" ? undefined : i.ts);
    // Escaped, so a draft can never fire @channel or a hidden link.
    await user.chat.postMessage({ channel: i.channel, thread_ts: threadTs, text: esc(text), unfurl_links: false, unfurl_media: false });
  };
  /** Only used for a digest you configured to go to a channel. */
  const postToChannel = async (id: string, text: string, blocks?: KnownBlock[]) => {
    await assertDigestTarget(user, id, config.owner.slack_user_id);
    await user.chat.postMessage({ channel: id, text, blocks: dressed(text, blocks), unfurl_links: false, unfurl_media: false });
  };
  return { app, user, owner, postAsOwner, postToChannel, ownerChannel: channel };
}

export interface HandlerDeps {
  config: Config;
  store: Store;
  flow: Flow;
  uploads: Uploads;
  owner: Owner;
  approvals: Approvals;
  ownerChannel: () => Promise<string>;
  /** `reply` receives anything the command produces later. */
  command: (text: string, reply?: Reply) => string | null;
  /** A reply into your own agent channel, or null to use the DM. */
  home?: (channel: string) => Promise<Reply | null>;
}

export function messageHandler(d: HandlerDeps): (m: RawMessage) => Promise<void> {
  return async (m) => {
    // Your DM with the agent: commands and your own requests. Only you are heard there.
    if (m.channel === (await d.ownerChannel())) {
      if (m.user !== d.config.owner.slack_user_id || m.bot_id || !m.ts) return;
      if (m.subtype && m.subtype !== "file_share") return;
      const text = m.text?.trim() ?? "";
      const files = slackFiles(m.files);
      if (!text && !files.length) return;
      const incoming: Incoming = { channel: m.channel, channelType: "im", user: m.user, text, ts: m.ts, threadTs: m.thread_ts, direct: true, files, upload: d.config.uploads.enabled && files.length > 0 };
      // In your DM, "today" and "pending" work on their own.
      const typed = ownCommand(text) ?? (/^(today|pending|standup|summary( note)?)[.!?]?$/i.test(text) ? ownCommand(`!${text}`) : daySummary(text) ? ownCommand(`@devops ${text}`) : null);
      const asks = typed !== null && /^!(note|ask)\b/.test(typed);
      if ((typed && !asks) || (!typed && text.startsWith("!")) || /^ping[.!]?$/i.test(text)) {
        if (!d.store.claimMessage(messageKey(incoming))) return;
        const answer = /^ping/i.test(text) ? "pong" : (d.command(typed ?? text) ?? "Unknown command. Try `!help`.");
        if (answer) await d.owner.dm(answer);
        return;
      }
      void d.flow.ask(typed ? { ...incoming, text: typed } : incoming);
      return;
    }
    const verdict = filterMessage(d.config, m);
    if (verdict.kind === "skip") return;
    if (verdict.kind === "command") {
      const { text } = verdict.incoming;
      if (/^!(note|ask)\b/.test(text)) void d.flow.ask(verdict.incoming);
      else if (d.store.claimMessage(messageKey(verdict.incoming))) {
        const here = await d.home?.(verdict.incoming.channel);
        const answer = d.command(text, here ?? undefined) ?? "Unknown command. Try `!help`.";
        // In your channel the list itself is enough; no "collecting…" first.
        if (!answer) return;
        if (!here) await d.owner.dm(answer);
        else if (!answer.startsWith("Writing")) await here(answer);
      }
      return;
    }
    if (verdict.kind === "ping") {
      if (d.store.claimMessage(messageKey(verdict.incoming))) await d.owner.dm("pong");
      return;
    }
    // Not awaited: Slack events must be acknowledged quickly.
    void d.flow.receive(verdict.incoming);
  };
}

export function registerHandlers(app: App, d: HandlerDeps): void {
  const handle = messageHandler(d);
  app.event("message", async ({ event, body }) => {
    // Delivered to the bot rather than to you: only your DM with it counts, never other people's DMs to it.
    const toBot = body.authorizations?.[0]?.is_bot === true;
    if (toBot && (event as unknown as RawMessage).channel !== (await d.ownerChannel())) return;
    await handle(event as unknown as RawMessage).catch((err: Error) => log.error({ err: err.message }, "message handler"));
  });

  /** Every button is yours alone. */
  const onButton = (action: string, run: (value: string, body: BlockAction) => Promise<void>) =>
    app.action<BlockAction>(action, async ({ ack, body, action: a }) => {
      await ack();
      if (body.user.id !== d.config.owner.slack_user_id || a.type !== "button" || !a.value) return;
      await run(a.value, body).catch((err: Error) => log.error({ err: err.message, action }, "button handler"));
    });

  const redraw = async (id: number, ts: string | undefined) => {
    const row = d.store.getCard(id);
    if (row && ts) await d.owner.update(ts, "Result", cardBlocks(id, row.card, row.status));
  };

  onButton(ACTIONS.approve, async (v, body) => void d.approvals.decide(v, true, body.user.id));
  onButton(ACTIONS.deny, async (v, body) => void d.approvals.decide(v, false, body.user.id));
  onButton(ACTIONS.send, async (v, body) => {
    await d.flow.send(Number(v));
    await redraw(Number(v), body.message?.ts);
  });
  onButton(ACTIONS.discard, async (v, body) => {
    d.flow.discard(Number(v));
    await redraw(Number(v), body.message?.ts);
  });
  onButton(ACTIONS.doIt, async (v, body) => {
    void d.flow.doIt(Number(v));
    await redraw(Number(v), body.message?.ts);
  });
  onButton(ACTIONS.edit, async (v, body) => {
    const row = d.store.getCard(Number(v));
    if (row?.status !== "open") return;
    d.store.set(`card-ts:${v}`, body.message?.ts ?? "");
    await app.client.views.open({ trigger_id: (body as { trigger_id: string }).trigger_id, view: editModal(Number(v), row.card.reply) });
  });

  const redrawUpload = async (id: number, ts: string | undefined) => {
    const row = d.store.getUpload(id);
    if (row && ts) await d.owner.update(ts, "Upload", uploadBlocks(id, row.job, d.config.uploads.bucket, row.status));
  };
  onButton(UPLOAD_ACTIONS.go, async (v, body) => {
    const running = d.uploads.upload(Number(v));
    await redrawUpload(Number(v), body.message?.ts);
    await running;
    await redrawUpload(Number(v), body.message?.ts);
  });
  onButton(UPLOAD_ACTIONS.discard, async (v, body) => {
    d.uploads.discard(Number(v));
    await redrawUpload(Number(v), body.message?.ts);
  });
  onButton(UPLOAD_ACTIONS.edit, async (v, body) => {
    const row = d.store.getUpload(Number(v));
    if (row?.status !== "open") return;
    d.store.set(`upload-ts:${v}`, body.message?.ts ?? "");
    await app.client.views.open({ trigger_id: (body as { trigger_id: string }).trigger_id, view: uploadModal(Number(v), row.job, d.config.uploads.prefixes) });
  });
  app.view(UPLOAD_MODAL, async ({ ack, view, body }) => {
    await ack();
    if (body.user.id !== d.config.owner.slack_user_id) return;
    const id = Number(view.private_metadata);
    const prefix = view.state.values.prefix?.value?.selected_option?.value ?? "";
    const names = view.state.values.names?.value?.value ?? "";
    const problem = await d.uploads.rename(id, prefix, names).catch((err: Error) => err.message);
    if (problem) await d.owner.dm(problem);
    else await redrawUpload(id, d.store.get(`upload-ts:${id}`));
  });

  app.view(EDIT_MODAL, async ({ ack, view, body }) => {
    await ack();
    if (body.user.id !== d.config.owner.slack_user_id) return;
    const id = Number(view.private_metadata);
    const text = view.state.values.reply?.text?.value;
    if (!text) return;
    await d.flow.send(id, text);
    await redraw(id, d.store.get(`card-ts:${id}`));
  });
}
