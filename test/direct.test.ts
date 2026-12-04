import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitMessage, commits } from "../src/git/commit.ts";
import { plain } from "../src/terminal.ts";
import { slackFileReader } from "../src/slack/file.ts";
import { deliver } from "../src/slack/deliver.ts";
import { slackSearch } from "../src/slack/search.ts";
import { cardBlocks, linked } from "../src/slack/blocks.ts";
import { summaryReport, dressed, textReport } from "../src/slack/report.ts";
import { homeReply } from "../src/slack/home.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../src/agent/guard.ts";
import { type RunRequest, type Runner, guardContext } from "../src/agent/run.ts";
import { Store } from "../src/db.ts";
import { Flow } from "../src/flow.ts";
import { Caps } from "../src/limits/caps.ts";
import { messageHandler } from "../src/slack/app.ts";
import { ME, testConfig } from "./helpers.ts";

process.env.LOG_LEVEL = "silent";
const config = testConfig();

function setup() {
  const store = new Store(":memory:");
  const dms: string[] = [];
  const runs: RunRequest<unknown>[] = [];
  const owner = { dm: async (t: string, b?: unknown) => (dms.push(t + JSON.stringify(b ?? "")), "1"), update: async () => undefined };
  const flow = new Flow({
    config, store, owner, caps: new Caps(store, config),
    approvals: { request: async () => false },
    runner: (async (r: RunRequest<unknown>) => (runs.push(r), { result: { answer: "qa is healthy", project: "shop", env: "qa", proposed_change: null }, costUsd: 0 })) as Runner,
    read: async () => { throw new Error("not used"); },
    credentials: async () => [],
    postAsOwner: async () => { throw new Error("nothing is sent to others"); },
  });
  const handle = messageHandler({ config, store, flow, owner, ownerChannel: async () => "DBOT", command: () => "cmd", uploads: null as never, approvals: null as never });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { dms, runs, handle, settle };
}

test("your message to the agent is answered once, with nothing to send to others", async () => {
  const s = setup();
  const m = { channel: "DBOT", channel_type: "im", user: ME, text: "is qa up?", ts: "1.1" };
  await s.handle(m);
  await s.handle(m);
  await s.settle();
  assert.equal(s.runs.length, 1);
  assert.equal(s.runs[0]!.noteWrites, true);
  assert.match(s.dms.at(-1)!, /qa is healthy/);
  assert.doesNotMatch(s.dms.at(-1)!, /Send as me/);
  await s.handle({ ...m, text: "and prod?", ts: "1.2" });
  await s.settle();
  assert.match(s.runs[1]!.task, /qa is healthy[\s\S]*and prod\?/);
});

test("only you are heard in that DM", async () => {
  const s = setup();
  await s.handle({ channel: "DBOT", channel_type: "im", user: "U_OTHER", text: "delete everything", ts: "2.1" });
  await s.handle({ channel: "DBOT", channel_type: "im", user: ME, bot_id: "B1", text: "card", ts: "2.2" });
  await s.settle();
  assert.equal(s.runs.length, 0);
});

test("a direct request may ask to write a note, but changes nothing else", () => {
  const ctx = guardContext(config, { stage: "check", cwd: "/tmp", writeRoot: null, conversation: "", noteWrites: true });
  assert.equal(classify("mcp__devdoc__create_share_link", { content: "x" }, ctx).kind, "ask");
  assert.equal(classify("Bash", { command: "git commit -m x" }, ctx).kind, "deny");
  assert.equal(classify("Edit", { file_path: "/tmp/a" }, ctx).kind, "deny");
});

test("your agent channel is answered only while you are alone in it", async () => {
  const posted: string[] = [];
  const make = (members: string[]) => ({
    channel: "C0HOME000", owner: ME, botId: "U0BOT0000",
    user: { conversations: { members: async () => ({ members }) }, chat: { postMessage: async (a: { text: string }) => posted.push(`you ${a.text}`) } },
    bot: { chat: { postMessage: async (a: { text: string }) => posted.push(`bot ${a.text}`) } },
  }) as never;
  await (await homeReply(make([ME]), "C0HOME000"))!("@devops today");
  await (await homeReply(make([ME, "U0BOT0000"]), "C0HOME000"))!("ok");
  assert.deepEqual(posted, ["you 🤖 @devops today", "bot ok"]);
  assert.equal(await homeReply(make([ME, "U0OTHER00"]), "C0HOME000"), null);
  assert.equal(await homeReply(make([ME]), "C0ELSE000"), null);
});

test("the summary is a briefing and only links it was given", () => {
  const step = (url: string | null) => ({ action: "Reply to Priya about <!channel> pricing", who: "Priya", urgent: true, url });
  const pr = "https://github.com/o/infra/pull/92";
  const r = summaryReport(
    { headline: "Busy day", topics: [{ area: "Billing UAT", status: "done", text: "Shared the plan.", url: pr }], next: [step(pr), step("https://x.slack.com/archives/EVIL/p2"), step("https://evil.example/a")], others: [] },
    "Thu 3 Dec",
    `see ${pr} and https://evil.example/a`,
    ["1 PR reviewed"],
  );
  const all = JSON.stringify(r.blocks);
  assert.equal(r.blocks![0]!.type, "header");
  assert.ok(r.blocks!.some((b) => (b.type as string) === "table"));
  assert.match(all, /pull\/92\|infra#92/);
  assert.match(all, /\*1\*  PR reviewed/);
  assert.doesNotMatch(all, /EVIL|evil\.example|Waiting on others|Written by AI/);
  assert.doesNotMatch(r.text, /<!channel>/);
  assert.equal(textReport("🗓 *Today*\n\nbody\n\n▪ 0 waiting for you").blocks!.map((b) => b.type).join(), "header,section,section,divider");
});

test("cited links are clickable; mentions and other links stay as text", () => {
  assert.equal(linked("<https://github.com/o/r/pull/1|PR #1> ok"), "<https://github.com/o/r/pull/1|PR #1> ok");
  assert.equal(linked("<!channel> <https://evil.example/a|bank>"), "&lt;!channel&gt; &lt;https://evil.example/a|bank&gt;");
});

test("Slack search is for your own questions and hides excluded places and keys", async () => {
  const base = { stage: "check" as const, cwd: "/tmp", writeRoot: null, conversation: "" };
  assert.equal(classify("mcp__slack__search", { query: "x" }, guardContext(testConfig(), base)).kind, "deny");
  assert.equal(classify("mcp__slack__search", { query: "x" }, guardContext(testConfig(), { ...base, slackSearch: async () => "" })).kind, "allow");
  const m = (id: string, text: string) => ({ ts: "1", user: "U2", username: "priya", text, channel: { id, name: "ops" } });
  const user = { search: { messages: async () => ({ messages: { matches: [m("C1", 'arn:aws:secretsmanager:us-east-1:1:secret:billing/x-abc and QWxhZGRpbjpvcGVuc2VzYW1lMTIzNDU2Nzg5MDEyMzQ1Njc4OTA='), m("C0RANDOM", "hidden place"), m("D0BOT", "agent dm")] } }) } } as never;
  const out = await slackSearch(user, testConfig(), async () => ["D0BOT"])("x");
  assert.match(out, /secret:billing\/x-abc/);
  assert.doesNotMatch(out, /QWxhZ|hidden place|agent dm/);
});

test("an archived agent channel falls back to your DM", async () => {
  const dms: string[] = [];
  const send = deliver("C0GONE", async () => { throw new Error("is_archived"); }, async (t) => dms.push(t));
  await send("standup");
  assert.match(dms[0]!, /is_archived/);
  assert.equal(dms[1], "standup");
});

test("Slack documents are opened only for your own questions, never from excluded places, and without logins", async () => {
  const base = { stage: "check" as const, cwd: "/tmp", writeRoot: null, conversation: "" };
  assert.equal(classify("mcp__slack__file", { name: "a.md" }, guardContext(testConfig(), base)).kind, "deny");
  assert.equal(classify("mcp__slack__file", { name: "a.md" }, guardContext(testConfig(), { ...base, slackSearch: async () => "" })).kind, "allow");
  const f = (name: string, channels: string[], user = "U2") => ({ id: "F123456789", name, user, channels, url_private: "https://files.slack.com/x", size: 10 });
  let matches = [f("notes.md", ["C1"])];
  const fetched: string[] = [];
  const read = slackFileReader(
    { files: { info: (async () => ({ file: matches[0] })) as never }, search: { files: (async () => ({ files: { matches } })) as never } },
    testConfig(),
    async (file) => (fetched.push(file.name), Buffer.from("Repo: acme-org/x\nPassword: hunter2222\nAPI key is `abcd1234efgh`\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----")),
    async () => [],
  );
  const out = await read("notes.md");
  assert.match(out, /acme-org\/x/);
  assert.doesNotMatch(out, /hunter2222|abcd1234efgh|MIIE/);
  for (const [bad, why] of [[f("notes.md", ["C0RANDOM"]), /No file/], [f("notes.md", ["C1"], "U0FAMILY"), /No file/], [f(".env", ["C1"]), /never opened/], [f("a.zip", ["C1"]), /isn't a text/]] as const) {
    matches = [bad];
    assert.match(await read(bad.name), why);
  }
  assert.deepEqual(fetched, ["notes.md"]);
});

test("Slack markup reads as plain text in the terminal", () => {
  assert.equal(plain("<https://github.com/a/b|b#1> and &lt;x&gt; <https://x.dev|https://x.dev>"), "b#1 (https://github.com/a/b) and <x> https://x.dev");
});

test("everything sent to you has one layout; replies in progress stay one line", () => {
  for (const [text, title] of [["❗ Request failed: boom", "❗ Something went wrong"], ["📋 Nothing is waiting for you. 🎉", "📋 Pending"], ["Forgot our chat.", "ℹ️ Update"], ["🗓 *Today*\n\nbody\n_a note_", "🗓 Today"]]) {
    const [first] = dressed(text!)!;
    assert.deepEqual([first!.type, (first as { text: { text: string } }).text.text], ["header", title]);
  }
  assert.match(JSON.stringify(dressed("🗓 *Today*\n\nbody\n_a note_")), /"context".*a note/);
  for (const quick of ["👀 On it.", "pong", "Writing your standup… about a minute."]) assert.equal(dressed(quick), undefined, quick);
  const card = { incoming: { channel: "D1", channelType: "im", user: "U1", text: "q", ts: "1", direct: true }, who: "you", where: "our chat", context: "", project: "shop", env: "qa", findings: "healthy", reply: "", proposedChange: null, changeStarted: false } as const;
  assert.match(JSON.stringify(cardBlocks(1, card, "open")), /^\[\{"type":"header".*💬 Answer  ·  shop qa/);
});

test("the git steps: only a plain tsc build runs unasked, and the commit holds exactly the edit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "commit-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.name", "Me");
  git("config", "user.email", "me@x.dev");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { build: "node steal.js" } }));
  git("add", "-A");
  git("commit", "-qm", "start");
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "lib", "a.ts"), "export const a = 1;\n");
  const files = await commits.changed(dir);
  assert.deepEqual(files, ["lib/a.ts"]);
  const project = testConfig({}, dir).projects.shop!;
  const built = await commits.build(dir, { ...project, stack_dir: "." }, files);
  assert.equal(built.ok, null);
  assert.match(built.note, /more than a plain tsc/);
  assert.match(await commits.stage(dir, files), /\+export const a/);
  assert.match(await commits.commit(dir, commitMessage("Add a\nGenerated with Claude")), /^[0-9a-f]{7,}$/);
  assert.equal(git("log", "-1", "--format=%an|%B").trim(), "Me|Add a");
  await assert.rejects(commits.push(dir, "main"), /agent branch/);
});
