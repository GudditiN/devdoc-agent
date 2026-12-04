import type { KnownBlock } from "@slack/types";
import { mkdirSync } from "node:fs";
import { AskResult, ChangeResult, CheckResult, SummaryResult, StandupResult } from "./agent/output.ts";
import { askPrompt, askTask, changePrompt, changeTask, checkPrompt, checkTask, standupPrompt, summaryPrompt } from "./agent/prompt.ts";
import type { Runner } from "./agent/run.ts";
import type { Config, Project } from "./config.ts";
import type { Store } from "./db.ts";
import { messageKey } from "./filter.ts";
import { preview } from "./preview.ts";
import { type Commits, commitMessage, commits } from "./git/commit.ts";
import { type PrRef, branchName, createPrWorktree, createWorktree, prRef } from "./git/worktree.ts";
import type { Caps } from "./limits/caps.ts";
import { log } from "./log.ts";
import { SCRATCH_DIR } from "./paths.ts";
import { redact, looksSecret } from "./redact.ts";
import { inQuietHours, localParts, previousWorkday } from "./schedule.ts";
import type { Approvals } from "./slack/approvals.ts";
import { answerBlocks, cardBlocks, esc, linked } from "./slack/blocks.ts";
import type { Conversation } from "./slack/context.ts";
import type { Owner } from "./slack/notify.ts";
import type { SlackSearch } from "./slack/search.ts";
import { type Report, standupReport, summaryMarkdown, summaryReport } from "./slack/report.ts";
import type { Card, Incoming } from "./types.ts";
import type { SlackFileReader } from "./slack/file.ts";
import { MAX_APPROVAL_CHARS } from "./agent/guard.ts";
import { publishNote } from "./notes.ts";

export interface FlowDeps {
  config: Config;
  store: Store;
  caps: Caps;
  owner: Owner;
  approvals: Pick<Approvals, "request">;
  runner: Runner;
  read: (incoming: Incoming) => Promise<Conversation>;
  /** Gets read-only AWS credentials for these profiles and returns any problems. */
  credentials: (profiles: string[]) => Promise<string[]>;
  /** Posts a reply in the original conversation as the owner. */
  postAsOwner: (incoming: Incoming, text: string) => Promise<void>;
  worktree?: typeof createWorktree;
  commits?: Commits;
  prWorktree?: typeof createPrWorktree;
  /** Handles an S3 upload request; false means it turned out not to be one. */
  upload?: (incoming: Incoming, convo: Conversation) => Promise<boolean>;
  /** Your Slack history, offered only to your own questions. */
  search?: SlackSearch;
  file?: SlackFileReader;
  /** Also shows an answer where you asked, when that is your own agent channel. */
  echo?: (incoming: Incoming, text: string, blocks?: KnownBlock[]) => Promise<void>;
  publish?: typeof publishNote;
  now?: () => Date;
}

/** Slack message links in your text, as places to read. */
export function slackLinks(text: string, user: string): Incoming[] {
  const found = text.matchAll(/https:\/\/[\w-]+\.slack\.com\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s>|]*?thread_ts=(\d+\.\d+))?/g);
  return [...found].slice(0, 3).map((m) => ({
    channel: m[1]!,
    channelType: m[1]!.startsWith("D") ? "im" : "channel",
    user,
    text: "",
    ts: `${m[2]}.${m[3]}`,
    threadTs: m[4],
  }));
}

/** Runs jobs one at a time. */
function serial(): (job: () => Promise<void>) => Promise<void> {
  let tail = Promise.resolve();
  return (job) => (tail = tail.then(job).catch((err: Error) => log.error({ err: err.message }, "job failed")));
}

export class Flow {
  // Checks keep running while a change waits for your approval.
  private checks = serial();
  private changes = serial();
  private reported = new Map<string, number>();
  /** A change started straight from your message. */
  started: Promise<void> = Promise.resolve();

  constructor(private d: FlowDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date();
  }

  /** A message that passed the filter. */
  receive(incoming: Incoming): Promise<void> {
    if (!this.d.store.claimMessage(messageKey(incoming))) return Promise.resolve();
    const { quiet_hours } = this.d.config.triggers;
    if (this.d.caps.paused || inQuietHours(this.now(), quiet_hours, this.d.config.timezone)) {
      this.d.store.enqueue(messageKey(incoming), incoming);
      log.info({ channel: incoming.channel }, "queued");
      return Promise.resolve();
    }
    return this.checks(() => this.check(incoming));
  }

  /** Something you typed to the agent yourself. Runs now, even in quiet hours. */
  ask(incoming: Incoming): Promise<void> {
    if (!this.d.store.claimMessage(messageKey(incoming))) return Promise.resolve();
    if (this.d.caps.paused) return this.d.owner.dm("I'm paused. Send `!resume` first.").then(() => undefined);
    return this.checks(() => this.answer(incoming));
  }

  private history(): { q: string; a: string }[] {
    return JSON.parse(this.d.store.get("chat") ?? "[]") as { q: string; a: string }[];
  }

  /** Kept for your next message, so "make that change" means the thing just discussed. */
  private remember(q: string, a: string): void {
    this.d.store.set("chat", JSON.stringify([...this.history(), { q: q.slice(0, 1000), a: a.slice(0, 1500) }].slice(-8)));
  }

  /** Sends a card and notes which message it is, for replies in its thread. */
  private async show(title: string, id: number, card: Card): Promise<void> {
    const ts = await this.d.owner.dm(title, cardBlocks(id, card, "open"));
    this.d.store.set(`msg:${ts}`, String(id));
  }

  private repliedTo(incoming: Incoming): string {
    const id = incoming.threadTs ? this.d.store.get(`msg:${incoming.threadTs}`) : undefined;
    const card = id ? this.d.store.getCard(Number(id))?.card : undefined;
    if (!card) return "";
    return `They are replying to this, from ${card.who} in ${card.where} (project ${card.project ?? "unknown"}, ${card.env ?? "environment unknown"}):\n${card.context.slice(-4000)}\nYour note on it: ${card.findings.slice(0, 1500)}${card.proposedChange ? `\nChange you proposed: ${card.proposedChange.slice(0, 1500)}` : ""}`;
  }

  private async answer(incoming: Incoming): Promise<void> {
    try {
      if (!this.d.caps.take("check")) {
        await this.d.owner.dm(this.d.caps.why("check"));
        return;
      }
      await this.d.owner.dm("👀 On it.");
      let message = incoming.text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
      if (/^!note\b/i.test(message)) message = `Save a note about this. ${message.slice(5).trim()}`.trim();
      else if (/^!ask\b/i.test(message)) message = message.slice(4).trim();
      // The conversation you typed the command in, and any Slack messages you linked.
      const referenced: string[] = [];
      for (const ref of [...(incoming.refer ? [incoming] : []), ...slackLinks(message, incoming.user)]) {
        if (this.d.config.access.channels.exclude.includes(ref.channel)) continue;
        const c = await this.d.read(ref).catch(() => null);
        referenced.push(c ? `Conversation in ${c.where}${c.permalink ? ` (${c.permalink})` : ""}:\n${c.context}` : "A linked Slack message could not be read.");
      }
      const thread = [...referenced, this.repliedTo(incoming)].filter(Boolean).join("\n\n").slice(-12_000);
      const history = this.history().map((t) => `Owner: ${t.q}\nYou: ${t.a}`).join("\n");
      const convo: Conversation = { who: "you", where: "our chat", context: `${history}\n${thread}\n${message}`.slice(-16_000) };
      if (incoming.upload && this.d.upload && (await this.d.upload(incoming, convo))) return;
      mkdirSync(SCRATCH_DIR, { recursive: true });
      const { result, costUsd } = await this.d.runner({
        stage: "check",
        cwd: SCRATCH_DIR,
        writeRoot: null,
        system: askPrompt(this.d.config),
        task: askTask(message, history.slice(-8000), thread),
        conversation: convo.context,
        schema: AskResult,
        noteWrites: true,
        slackSearch: this.d.search,
        slackFile: this.d.file,
        awsReady: this.awsReady,
        requestApproval: (r, signal) => this.d.approvals.request(r, "your request", signal),
      });
      this.d.caps.addCost(costUsd);
      const reply = redact(result.answer);
      this.remember(message, `${reply}${result.proposed_change ? `\nProposed change (${result.project ?? "project unknown"}): ${redact(result.proposed_change)}` : ""}`);
      const card: Card = {
        incoming,
        ...convo,
        project: result.project,
        env: result.env,
        findings: reply,
        reply: "",
        proposedChange: result.proposed_change ? redact(result.proposed_change) : null,
        changeStarted: false,
      };
      const id = this.d.store.createCard(card);
      const now = this.d.config.changes.auto_edit && result.start_change && Boolean(card.proposedChange && card.project);
      const shown = now ? { ...card, proposedChange: null } : card;
      await this.show(reply.slice(0, 3000), id, shown);
      const offer = shown.proposedChange ? "To make the changes, press *Do it* in your DM with me." : undefined;
      await this.d.echo?.(incoming, `${linked(reply)}${offer ? `\n_${offer}_` : ""}`, answerBlocks(shown, [], offer));
      if (now) this.started = this.doIt(id);
    } catch (err) {
      await this.fail("Request failed", err as Error);
    }
  }

  /** Starts queued messages once the pause or quiet hours are over. */
  drain(): Promise<void> {
    if (this.d.caps.paused || inQuietHours(this.now(), this.d.config.triggers.quiet_hours, this.d.config.timezone)) return Promise.resolve();
    return Promise.all(this.d.store.dequeueAll().map((i) => this.checks(() => this.check(i)))).then(() => undefined);
  }

  private async fail(what: string, err: Error): Promise<void> {
    log.error({ err: err.message }, what);
    await this.d.owner.dm(`❗ ${what}: ${redact(err.message).slice(0, 400)}`);
  }

  /** Called when a run first uses a profile, so you only hear about logins that were actually needed. */
  private awsReady = async (profile: string): Promise<string | null> => {
    const [problem] = await this.d.credentials([profile]);
    if (!problem) this.reported.delete(profile);
    // Said again only if you haven't heard it in the last ten minutes.
    else if (this.now().getTime() - (this.reported.get(profile) ?? 0) > 10 * 60_000 && !/config profile \(.+\) could not be found/.test(problem)) {
      this.reported.set(profile, this.now().getTime());
      await this.d.owner.dm(`I needed AWS for this and couldn't get in:\n• ${problem}`);
    }
    return problem ?? null;
  };

  private async check(incoming: Incoming): Promise<void> {
    try {
      const convo = await this.d.read(incoming);
      if (incoming.tagged !== false) {
        this.d.store.addPending(messageKey(incoming), { incoming, who: convo.who, where: convo.where, permalink: convo.permalink });
      }
      if (!this.d.caps.take("check")) {
        const link = convo.permalink ? ` <${convo.permalink}|open>` : "";
        await this.d.owner.dm(`${this.d.caps.why("check")} Not checked: *${esc(convo.who)}* in ${esc(convo.where)}${link}\n>${esc(incoming.text.slice(0, 1500))}`);
        return;
      }
      if (incoming.upload && this.d.upload) {
        if (await this.d.upload(incoming, convo)) return;
        if (!incoming.tagged) return;
      }
      mkdirSync(SCRATCH_DIR, { recursive: true });
      const { result, costUsd } = await this.d.runner({
        stage: "check",
        cwd: SCRATCH_DIR,
        writeRoot: null,
        system: checkPrompt(this.d.config),
        task: checkTask(incoming, convo.who, convo.where, convo.context),
        conversation: convo.context,
        schema: CheckResult,
        awsReady: this.awsReady,
        requestApproval: (r, signal) => this.d.approvals.request(r, `check for ${convo.who} in ${convo.where}`, signal),
        onDecision: (tool, kind) => log.debug({ tool, kind }, "guard"),
      });
      this.d.caps.addCost(costUsd);
      if (result.skip) {
        log.info({ channel: incoming.channel }, "skipped by Claude");
        this.d.store.donePending(messageKey(incoming));
        return;
      }
      const card: Card = {
        incoming,
        ...convo,
        project: result.project,
        env: result.env,
        findings: redact(result.findings),
        reply: redact(result.suggested_reply),
        proposedChange: result.proposed_change ? redact(result.proposed_change) : null,
        changeStarted: false,
      };
      const id = this.d.store.createCard(card);
      this.remember(`(alert: ${convo.who} in ${convo.where} wrote "${preview(incoming.text, 300)}")`, `${card.findings}${card.proposedChange ? `\nProposed change (${card.project ?? "project unknown"}): ${card.proposedChange}` : ""}`);
      await this.show(`📩 ${convo.who} in ${convo.where}`, id, card);
    } catch (err) {
      await this.fail("Check failed", err as Error);
    }
  }

  /** A written summary of the owner's day. Costs one check. */
  summarize(material: () => Promise<{ text: string; facts: string[] }>, wishes = ""): Promise<Report> {
    if (this.d.caps.paused) return Promise.resolve({ text: "I'm paused. Send `!resume` first." });
    return new Promise((done) => {
      void this.checks(async () => {
        try {
          if (!this.d.caps.take("check")) return done({ text: this.d.caps.why("check") });
          const found = await material();
          const text = redact(found.text);
          mkdirSync(SCRATCH_DIR, { recursive: true });
          const { result, costUsd } = await this.d.runner({
            stage: "check",
            cwd: SCRATCH_DIR,
            writeRoot: null,
            system: summaryPrompt(this.d.config),
            task: `Summarise my day from this.${wishes ? `\nWhat I asked for: ${wishes.slice(0, 500)}` : ""}\n<material>\n${text.replaceAll("</material>", "")}\n</material>`,
            conversation: "",
            schema: SummaryResult,
            writing: true,
            requestApproval: async () => false,
          });
          this.d.caps.addCost(costUsd);
          const date = this.now().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: this.d.config.timezone });
          // Handed to summaryNote.
          this.d.store.set("summary", JSON.stringify({ date, markdown: summaryMarkdown(result, date, text, found.facts) }));
          done(summaryReport(result, date, text, found.facts));
        } catch (err) {
          log.error({ err: (err as Error).message }, "summary failed");
          done({ text: `❗ Summary failed: ${redact((err as Error).message).slice(0, 300)}` });
        }
      });
    });
  }

  /** Your standup update about the last working day. Costs one check. */
  standup(material: (date: string) => Promise<string>): Promise<Report> {
    if (this.d.caps.paused) return Promise.resolve({ text: "I'm paused. Send `!resume` first." });
    return new Promise((done) => {
      void this.checks(async () => {
        try {
          if (!this.d.caps.take("check")) return done({ text: this.d.caps.why("check") });
          const { timezone, standup } = this.d.config;
          const today = localParts(this.now(), timezone).date;
          const last = previousWorkday(today, standup.days);
          const text = redact(await material(last));
          mkdirSync(SCRATCH_DIR, { recursive: true });
          const { result, costUsd } = await this.d.runner({
            stage: "check",
            cwd: SCRATCH_DIR,
            writeRoot: null,
            system: standupPrompt(this.d.config),
            task: `Today is ${today}. Write my standup about ${last} from this.\n<material>\n${text.replaceAll("</material>", "")}\n</material>`,
            conversation: "",
            schema: StandupResult,
            writing: true,
            requestApproval: async () => false,
          });
          this.d.caps.addCost(costUsd);
          const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
          done(standupReport(result, day(today), day(last)));
        } catch (err) {
          log.error({ err: (err as Error).message }, "standup failed");
          done({ text: `❗ Standup failed: ${redact((err as Error).message).slice(0, 300)}\nSend \`@devops standup\` to try again.` });
        }
      });
    });
  }

  /**
   * Your day's summary published as a note, exactly as written: no second run that could drop things.
   * It is always written fresh from what has happened up to now. You approve the full text first, unless
   * you turned that off.
   */
  async summaryNote(material: () => Promise<{ text: string; facts: string[] }>, wishes = ""): Promise<Report> {
    const notes = this.d.config.notes;
    if (!notes.enabled) return { text: "Notes are turned off." };
    // Emptied first, so a failed run can never publish an earlier summary.
    this.d.store.set("summary", "");
    const written = await this.summarize(material, 'This will be saved as a note others may read: write it in the first person ("I"), the way I would, instead of speaking to me as "you".');
    const saved = this.d.store.get("summary");
    if (!saved) return written;
    const summary = JSON.parse(saved) as { date: string; markdown: string };
    const expiry = /\b(forever|never)\b/i.test(wishes) ? "never" : (wishes.match(/\b(1h|24h|7d|30d)\b/i)?.[1]?.toLowerCase() ?? notes.default_expiry);
    const note = { title: `Day summary · ${summary.date}`, content: summary.markdown, expiry };
    if (looksSecret(note.content) || note.content.length > MAX_APPROVAL_CHARS) return { text: "I didn't publish it: the summary looks like it holds a credential, or is too long to show you in full." };
    const ok = notes.summary_without_approval || await this.d.approvals.request(
      { tool: "mcp__devdoc__create_share_link", reason: `Notes: publish your summary (anyone with the link can read it; expiry ${expiry})`, detail: note.content, danger: false, prod: false },
      "your summary",
      new AbortController().signal,
    );
    if (!ok) return { text: "Not published." };
    try {
      const url = await (this.d.publish ?? publishNote)(notes.mcp_url, note);
      return { text: `📝 Your summary is saved as a note:\n<${url}|${url}>\n_Anyone with the link can read it. Expiry: ${expiry}._` };
    } catch (err) {
      return { text: `❗ ${redact((err as Error).message).slice(0, 300)}` };
    }
  }

  /** [Send as me] or the edit modal. */
  async send(id: number, text?: string): Promise<boolean> {
    const row = this.d.store.getCard(id);
    if (!row || !this.d.store.moveCard(id, "open", "sent")) return false;
    const card = { ...row.card, reply: text ?? row.card.reply };
    try {
      await this.d.postAsOwner(card.incoming, card.reply);
    } catch (err) {
      this.d.store.moveCard(id, "sent", "open");
      await this.fail("Could not send your reply", err as Error);
      return false;
    }
    this.d.store.updateCard(id, card);
    this.d.store.donePending(messageKey(card.incoming));
    return true;
  }

  discard(id: number): boolean {
    const row = this.d.store.getCard(id);
    if (!row || !this.d.store.moveCard(id, "open", "discarded")) return false;
    this.d.store.donePending(messageKey(row.card.incoming));
    return true;
  }

  /** [Do it]: a second run that may change things, one approval at a time. */
  doIt(id: number): Promise<void> {
    const row = this.d.store.getCard(id);
    if (!row || row.status === "discarded" || !row.card.proposedChange || row.card.changeStarted) return Promise.resolve();
    if (this.d.caps.paused) return this.d.owner.dm("The agent is paused. Send `!resume` first.").then(() => undefined);
    if (!this.d.caps.take("change")) return this.d.owner.dm(this.d.caps.why("change")).then(() => undefined);
    this.d.store.updateCard(id, { ...row.card, changeStarted: true });
    return this.changes(() => this.change(id, row.card));
  }

  private async change(id: number, card: Card): Promise<void> {
    try {
      const project = card.project ? this.d.config.projects[card.project] : undefined;
      let cwd = SCRATCH_DIR;
      let branch: string | null = null;
      // A fix for a pull request starts from that pull request, in its own repository.
      const pr = prRef(card.incoming.text) ?? prRef(card.proposedChange!);
      if (pr) {
        branch = branchName(`fix pr ${pr.number}`, id);
        const clones = Object.values(this.d.config.projects).flatMap((p) => [p.repo_path, ...p.code_paths]);
        cwd = await (this.d.prWorktree ?? createPrWorktree)(this.d.config.defaults.worktree_root, [...new Set(clones)], pr, branch);
      } else if (project) {
        branch = branchName(card.proposedChange!, id);
        cwd = await (this.d.worktree ?? createWorktree)(this.d.config.defaults.worktree_root, card.project!, project, branch);
      } else mkdirSync(cwd, { recursive: true });
      const auto = this.d.config.changes.auto_edit && Boolean(branch);
      await this.d.owner.dm(auto ? "👀 On it. I'll make the edit, check the build and ask you before committing." : "👀 On it.");
      const about = `change for ${card.who} in ${card.where}${card.project ? ` · ${card.project} ${card.env ?? ""}` : ""}`;
      const { result, costUsd } = await this.d.runner({
        stage: "change",
        cwd,
        writeRoot: branch ? cwd : null,
        system: changePrompt(this.d.config, branch, auto),
        autoEdit: auto,
        task: pr
          ? `${changeTask(card)}\n\nThis worktree starts from the head of pull request #${pr.number} in ${pr.repo}. Open your pull request into that PR's branch (gh pr view ${pr.number} --repo ${pr.repo} --json state,headRefName,baseRefName), so its author can merge the fix. If it is already merged, target its base branch instead, applying only your fix.`
          : changeTask(card),
        conversation: card.context,
        schema: ChangeResult,
        awsReady: this.awsReady,
        requestApproval: (r, signal) =>
          this.d.approvals.request({ ...r, prod: r.prod || /^prod/i.test(card.env ?? "") }, about, signal),
      });
      this.d.caps.addCost(costUsd);
      const outcome = auto ? await this.commitStep(card, about, cwd, branch!, pr ? undefined : project, pr, result.commit_message) : "";
      const followUp: Card = { ...card, findings: redact([result.summary, ...result.links, outcome].filter(Boolean).join("\n")), reply: card.incoming.direct ? "" : redact(result.suggested_reply), proposedChange: null, changeStarted: true };
      const newId = this.d.store.createCard(followUp);
      this.remember(`(change for ${card.who} in ${card.where}, project ${card.project ?? "unknown"})`, followUp.findings);
      await this.show("Change finished", newId, followUp);
    } catch (err) {
      await this.fail("Change failed", err as Error);
    }
  }

  /** Build check, then a yes from you for each of commit, push and pull request. The bot does each, not Claude. */
  private async commitStep(card: Card, about: string, dir: string, branch: string, project: Project | undefined, pr: PrRef | null, suggested: string | undefined): Promise<string> {
    const git = this.d.commits ?? commits;
    const left = `Nothing is committed. The edit is in \`${dir}\`.`;
    // What has already happened is reported even if a later step fails.
    const done: string[] = [];
    try {
      const files = await git.changed(dir);
      if (!files.length) return "";
      const built = await git.build(dir, project, files);
      if (built.ok === false) return `❌ The build failed, so I didn't ask to commit. ${left}\n\`\`\`\n${built.note}\n\`\`\``;
      const message = commitMessage(suggested ?? "") || commitMessage(card.proposedChange!.split(/[.\n]/)[0]!.slice(0, 70));
      const detail = `Commit message:\n${message}\n\n${built.note}\n\n${redact(await git.stage(dir, files))}`;
      if (detail.length > MAX_APPROVAL_CHARS) return `The change is too large to show here, so please review and commit it yourself. ${left}`;
      const prod = /^prod/i.test(card.env ?? "");
      const ask = (tool: string, reason: string, text: string) => this.d.approvals.request({ tool, reason, detail: text, danger: false, prod }, about, new AbortController().signal);
      if (!(await ask("git commit", `Can I commit this as ${await git.identity(dir)}?`, detail))) return left;
      done.push(`✅ Committed \`${await git.commit(dir, message)}\` on branch \`${branch}\`.`);
      if (!(await ask("git push", `Push branch ${branch} to GitHub?`, message))) return [...done, "Not pushed."].join("\n");
      await git.push(dir, branch);
      done.push("✅ Pushed.");
      const base = await git.base(dir, project, pr);
      if (!base || !(await ask("gh pr create", `Open a pull request into ${base}?`, message))) return [...done, "No pull request opened."].join("\n");
      return [...done, `Pull request: ${await git.openPr(dir, branch, base, message)}`].join("\n");
    } catch (err) {
      log.error({ err: (err as Error).message }, "commit step");
      return [...done, `❌ I couldn't finish the git step: ${redact((err as Error).message).slice(0, 300)}`, `The work is in \`${dir}\`.`].join("\n");
    }
  }
}
