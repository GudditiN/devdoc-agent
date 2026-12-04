import type { KnownBlock, ModalView } from "@slack/types";
import type { ApprovalRequest } from "../agent/guard.ts";
import type { Card, CardStatus, UploadJob, UploadStatus } from "../types.ts";
import { preview } from "../preview.ts";
import { layout } from "./template.ts";

export const ACTIONS = { send: "card_send", edit: "card_edit", discard: "card_discard", doIt: "card_do", approve: "approve", deny: "deny" } as const;
export const EDIT_MODAL = "edit_reply";

export const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Escaped, except named links to places the agent cites. Anything else stays visible as text. */
export const linked = (s: string) =>
  esc(s).replace(/&lt;(https:\/\/(?:github\.com|devdoc\.is-a\.dev|[\w-]+\.slack\.com|(?:[\w-]+\.)?console\.aws\.amazon\.com)\/(?:(?!&lt;|&gt;)[^\s|])*)\|((?:(?!&lt;|&gt;)[^|\n])+)&gt;/g, "<$1|$2>");

/** Splits long text into section blocks within Slack's 3000-character limit, losing nothing. */
export function sections(text: string, code = false): KnownBlock[] {
  const out: KnownBlock[] = [];
  const safe = code ? esc(text.replaceAll("```", "ˋˋˋ")) : linked(text);
  for (let i = 0; i < safe.length; i += 2800) {
    const part = safe.slice(i, i + 2800);
    out.push({ type: "section", text: { type: "mrkdwn", text: code ? `\`\`\`${part}\`\`\`` : part }, expand: true } as KnownBlock);
  }
  return out;
}

const button = (text: string, action: string, value: string, style?: "primary" | "danger") => ({
  type: "button" as const,
  text: { type: "plain_text" as const, text },
  action_id: action,
  value,
  ...(style ? { style } : {}),
});

const part = (title: string, text: string) => sections(`*${title}*\n${text}`);
const target = (card: Card) => (card.project ? `  ·  ${card.project}${card.env ? ` ${card.env}` : ""}` : "");

/** The answer to your own question, or the report of a change you started. Also used in your agent channel. */
export function answerBlocks(card: Card, actions: KnownBlock[] = [], footer?: string): KnownBlock[] {
  const title = card.changeStarted && !card.proposedChange ? "🏁 Change finished" : "💬 Answer";
  const body = sections(card.findings.slice(0, 8000));
  if (card.proposedChange) body.push(...part("Change I can make", card.proposedChange.slice(0, 2500)));
  return layout(`${title}${target(card)}`, [...body, ...actions], footer);
}

export function cardBlocks(id: number, card: Card, status: CardStatus): KnownBlock[] {
  const pending = card.proposedChange && !card.changeStarted && status !== "discarded";
  const doIt = button("Do it", ACTIONS.doIt, String(id));
  // Your own question: just the answer, with nothing to send to anyone.
  if (card.incoming.direct) {
    return answerBlocks(card, pending ? [{ type: "actions", elements: [doIt] }] : [], pending ? "*Do it* starts the change. Each step asks you first." : undefined);
  }
  const link = card.permalink ? `  ·  <${card.permalink}|open>` : "";
  const body: KnownBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: `>${esc(preview(card.incoming.text, 300))}${link}` } },
    ...sections(card.findings.slice(0, 8000)),
  ];
  if (card.reply) body.push(...part("Reply I'd send", card.reply.slice(0, 3000)));
  if (card.proposedChange) body.push(...part("Change I can make", card.proposedChange.slice(0, 2500)));
  const buttons = status === "open" ? [button("Send as me", ACTIONS.send, String(id), "primary"), button("Edit", ACTIONS.edit, String(id)), button("Discard", ACTIONS.discard, String(id))] : [];
  if (pending) buttons.push(doIt);
  if (buttons.length) body.push({ type: "actions", elements: buttons });
  const footer = status === "open" ? "Nothing is sent until you press *Send as me*." : status === "sent" ? "✅ Reply sent as you." : "Discarded.";
  const change = card.changeStarted && !card.proposedChange ? "🏁 Change finished  ·  " : "📩 ";
  return layout(`${change}${card.who} in ${card.where}${target(card)}`, body, footer);
}

export function editModal(id: number, reply: string): ModalView {
  return {
    type: "modal",
    callback_id: EDIT_MODAL,
    private_metadata: String(id),
    title: { type: "plain_text", text: "Edit reply" },
    submit: { type: "plain_text", text: "Send as me" },
    blocks: [
      {
        type: "input",
        block_id: "reply",
        label: { type: "plain_text", text: "Reply" },
        element: { type: "plain_text_input", action_id: "text", multiline: true, initial_value: reply.slice(0, 3000) },
      },
    ],
  };
}

export function approvalBlocks(id: string, request: ApprovalRequest, about: string, outcome?: string): KnownBlock[] {
  const title = `🔐 Approval needed${request.prod ? "  ·  ⚠️ PROD" : ""}${request.danger ? "  ·  🔴 destructive" : ""}`;
  const body: KnownBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: `*${esc(request.reason)}*\n_${esc(about)}_ · tool \`${esc(request.tool)}\`` } },
    ...sections(request.detail, true),
  ];
  if (!outcome) body.push({ type: "actions", elements: [button("Approve", ACTIONS.approve, id, request.danger || request.prod ? "danger" : "primary"), button("Deny", ACTIONS.deny, id)] });
  return layout(title, body, outcome ?? "No answer means no.");
}

export const UPLOAD_ACTIONS = { go: "upload_go", edit: "upload_edit", discard: "upload_discard" } as const;
export const UPLOAD_MODAL = "upload_names";

export function uploadBlocks(id: number, job: UploadJob, bucket: string, status: UploadStatus): KnownBlock[] {
  const replaces = job.items.some((i) => i.exists);
  const list = job.items
    .map((i) => `• ${i.original} → ${i.name}.${i.ext} (${Math.max(1, Math.round(i.size / 1024))} KB)${i.exists ? "  ⚠️ REPLACES an existing file" : ""}`)
    .join("\n");
  const link = job.permalink ? `  ·  <${job.permalink}|open>` : "";
  const blocks: KnownBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: `*${esc(job.who)}* in ${esc(job.where)} asks for an upload${link}\n*PROD* \`s3://${esc(bucket)}/${esc(job.prefix)}\`` } },
    ...sections(list),
  ];
  if (job.note) blocks.push(...sections(`Note: ${job.note.slice(0, 1500)}`));
  if (status === "open") {
    blocks.push({
      type: "actions",
      elements: [
        button(replaces ? "Upload and replace" : "Upload", UPLOAD_ACTIONS.go, String(id), replaces ? "danger" : "primary"),
        button("Edit names", UPLOAD_ACTIONS.edit, String(id)),
        button("Discard", UPLOAD_ACTIONS.discard, String(id)),
      ],
    });
  }
  const footer = status === "open" ? "Nothing is uploaded until you press the button." : status === "done" ? "✅ Uploaded." : status === "uploading" ? "⏳ Uploading…" : "Discarded.";
  return layout("🖼 Upload request  ·  PROD", blocks, footer);
}

export function uploadModal(id: number, job: UploadJob, prefixes: string[]): ModalView {
  const option = (p: string) => ({ text: { type: "plain_text" as const, text: p }, value: p });
  return {
    type: "modal",
    callback_id: UPLOAD_MODAL,
    private_metadata: String(id),
    title: { type: "plain_text", text: "Edit names" },
    submit: { type: "plain_text", text: "Save" },
    blocks: [
      { type: "input", block_id: "prefix", label: { type: "plain_text", text: "Folder" }, element: { type: "static_select", action_id: "value", options: prefixes.map(option), initial_option: option(job.prefix) } },
      { type: "input", block_id: "names", label: { type: "plain_text", text: "Names, one per line, in order" }, element: { type: "plain_text_input", action_id: "value", multiline: true, initial_value: job.items.map((i) => i.name).join("\n") } },
    ],
  };
}
