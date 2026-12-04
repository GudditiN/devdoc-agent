import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { RunRequest, Runner } from "../src/agent/run.ts";
import { AgentCredentials } from "../src/aws/credentials.ts";
import { command } from "../src/commands.ts";
import { Store } from "../src/db.ts";
import { Flow } from "../src/flow.ts";
import { branchName, createPrWorktree, prRef } from "../src/git/worktree.ts";
import { Caps } from "../src/limits/caps.ts";
import { inQuietHours } from "../src/schedule.ts";
import { Approvals } from "../src/slack/approvals.ts";
import type { Incoming } from "../src/types.ts";
import { ME, testConfig } from "./helpers.ts";

process.env.LOG_LEVEL = "silent";

function setup(over: Record<string, unknown> = {}, result: object = {}) {
  const config = testConfig(over);
  const store = new Store(":memory:");
  const caps = new Caps(store, config);
  const dms: string[] = [];
  const sent: string[] = [];
  const runs: RunRequest<unknown>[] = [];
  const owner = { dm: async (t: string) => (dms.push(t), String(dms.length)), update: async () => undefined };
  const runner = (async (r: RunRequest<unknown>) => {
    runs.push(r);
    const base = r.stage === "check"
      ? { skip: false, skip_reason: null, project: "shop", env: "qa", findings: "healthy", suggested_reply: "all good", proposed_change: "set LOG_LEVEL" }
      : { summary: "opened PR", links: ["https://github.com/o/r/pull/1"], suggested_reply: "done" };
    return { result: { ...base, ...result }, costUsd: 0.1 };
  }) as Runner;
  const flow = new Flow({
    config, store, caps, owner, runner,
    approvals: { request: async () => false },
    read: async () => ({ who: "Nilo", where: "#ops", context: "Nilo: qa down?" }),
    credentials: async () => [],
    postAsOwner: async (_i, t) => void sent.push(t),
    worktree: async () => "/tmp/tree",
  });
  return { flow, store, caps, dms, sent, runs };
}
const incoming = (ts = "1.1"): Incoming => ({ channel: "C1", channelType: "channel", user: "U2", text: "qa down?", ts });

test("check → card → send once", async () => {
  const s = setup();
  await s.flow.receive(incoming());
  await s.flow.receive(incoming());
  assert.equal(s.runs.length, 1);
  assert.equal(s.runs[0]!.stage, "check");
  assert.equal(s.runs[0]!.writeRoot, null);
  assert.equal(s.sent.length, 0, "nothing is posted by itself");
  assert.equal(await s.flow.send(1), true);
  assert.equal(await s.flow.send(1), false);
  assert.deepEqual(s.sent, ["all good"]);
});

test("Do it runs once, in a worktree on an agent branch", async () => {
  const s = setup();
  await s.flow.receive(incoming());
  await Promise.all([s.flow.doIt(1), s.flow.doIt(1)]);
  assert.equal(s.runs.length, 2);
  assert.equal(s.runs[1]!.writeRoot, "/tmp/tree");
  assert.match(s.runs[1]!.system, /branch agent\/set-log-level-1/);
});

test("skip sends nothing; the cap DMs the raw message without a run", async () => {
  const quiet = setup({}, { skip: true });
  await quiet.flow.receive(incoming());
  assert.equal(quiet.dms.length, 0);
  const capped = setup({ budget: { daily_max_checks: 0 } });
  await capped.flow.receive(incoming());
  assert.equal(capped.runs.length, 0);
  assert.match(capped.dms[0]!, /limit reached.*Nilo[\s\S]*qa down/);
});

test("pause queues and resume runs", async () => {
  const s = setup();
  command("!pause", s.caps, s.flow, () => "");
  await s.flow.receive(incoming());
  assert.equal(s.runs.length, 0);
  s.caps.paused = false;
  await s.flow.drain();
  assert.equal(s.runs.length, 1);
});

test("quiet hours cross midnight", () => {
  const at = (h: string) => new Date(`2026-12-01T${h}:00Z`);
  assert.equal(inQuietHours(at("23:30"), "23:00-08:00", "UTC"), true);
  assert.equal(inQuietHours(at("07:59"), "23:00-08:00", "UTC"), true);
  assert.equal(inQuietHours(at("12:00"), "23:00-08:00", "UTC"), false);
});

test("approvals: only you can answer, and silence is a no", async () => {
  let blocks = "";
  const owner = { dm: async (_t: string, b?: unknown) => ((blocks = JSON.stringify(b)), "1"), update: async () => undefined };
  const approvals = new Approvals(owner, ME, 5000);
  const request = { tool: "Bash", reason: "r", detail: "git add .", danger: false, prod: false };
  const answer = approvals.request(request, "x", new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  const id = /"value":"([0-9a-f-]{36})"/.exec(blocks)![1]!;
  assert.equal(approvals.decide(id, true, "U_OTHER"), false);
  assert.equal(approvals.decide(id, true, ME), true);
  assert.equal(await answer, true);
  assert.equal(await new Approvals(owner, ME, 10).request(request, "x", new AbortController().signal), false);
});

test("only AgentReadOnly credentials are written, privately", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aws-"));
  const creds = new AgentCredentials(
    [{ profile: "agent-ro-qa", region: "us-east-1" }, { profile: "agent-ro-bad", region: "us-east-1" }],
    async (args) => {
      if (args[0] === "sts") return args.includes("agent-ro-bad") ? "arn:aws:iam::1:user/admin" : "arn:aws:sts::1:assumed-role/AgentReadOnly/s";
      return JSON.stringify({ AccessKeyId: "A", SecretAccessKey: "S", SessionToken: "T" });
    },
    dir,
  );
  const problems = await creds.refresh();
  assert.equal(problems.length, 1);
  const file = readFileSync(join(dir, "credentials"), "utf8");
  assert.match(file, /\[agent-ro-qa\]/);
  assert.doesNotMatch(file, /agent-ro-bad/);
  assert.equal(statSync(join(dir, "credentials")).mode & 0o777, 0o600);
});

test("branch names", () => {
  assert.equal(branchName("Set LOG_LEVEL=debug!", 7), "agent/set-log-level-debug-7");
});

test("a fix for a pull request starts from that pull request", () => {
  assert.deepEqual(prRef("is <https://github.com/acme-org/billing/pull/877> merged?"), { repo: "acme-org/billing", number: 877 });
  assert.equal(prRef("see https://github.com/acme-org/billing/issues/3"), null);
});

test("the wrong repository is never used for a pull request", async () => {
  await assert.rejects(createPrWorktree("/tmp/agent-wt-test", [], { repo: "o/r", number: 1 }, "agent/x"), /no local clone/);
});

test("AWS is only fetched and reported for a profile a run actually uses", async () => {
  const dms: string[] = [];
  const asked: string[] = [];
  const store = new Store(":memory:");
  const flow = new Flow({
    config: testConfig(), store, caps: new Caps(store, testConfig()),
    owner: { dm: async (t: string) => (dms.push(t), "1"), update: async () => undefined },
    approvals: { request: async () => false },
    runner: (async (r: RunRequest<unknown>) => (asked.length ? 0 : (await r.awsReady!("agent-ro-qa"), await r.awsReady!("agent-ro-prod"), await r.awsReady!("agent-ro-prod")), { result: { answer: "ok", project: null, env: null, proposed_change: null }, costUsd: 0 })) as never,
    read: async () => ({ who: "you", where: "chat", context: "" }),
    credentials: async ([p]) => (asked.push(p!), [p === "agent-ro-qa" ? "agent-ro-qa: aws: [ERROR]: The config profile (agent-ro-qa) could not be found" : "agent-ro-prod: login expired"]),
    postAsOwner: async () => undefined,
  });
  await flow.ask({ channel: "D1", channelType: "im", user: "U1", text: "hi", ts: "1.1", direct: true });
  const aws = dms.filter((d) => d.includes("AWS"));
  assert.deepEqual(asked, ["agent-ro-qa", "agent-ro-prod", "agent-ro-prod"]);
  assert.equal(aws.length, 1);
  assert.match(aws[0]!, /agent-ro-prod/);
  assert.doesNotMatch(aws[0]!, /agent-ro-qa/);
});

test("standup and summary run as writing tasks; questions do not", async () => {
  const s = setup({}, { done: ["a"], today: [], blockers: [], headline: "h", topics: [], next: [], others: [] });
  await s.flow.standup(async () => "material");
  await s.flow.summarize(async () => ({ text: "material", facts: [] }));
  await s.flow.receive(incoming("9.9"));
  assert.deepEqual(s.runs.map((r) => Boolean(r.writing)), [true, true, false]);
});

test("runs stop before your plan runs out, until the window resets", () => {
  let now = new Date("2026-12-04T08:00:00Z");
  const caps = new Caps(new Store(":memory:"), testConfig(), () => now);
  const at = (h: string) => Date.parse(h) / 1000;
  const windows = (five: number, week: number) => ({ unifiedWindows: { five_hour: { utilization: five, resetsAt: at("2026-12-04T10:00:00Z") }, seven_day: { utilization: week, resetsAt: at("2026-12-09T00:00:00Z") } } });
  caps.notePlan(windows(0.29, 0.24));
  assert.equal(caps.take("check"), true);
  assert.match(caps.summary(), /5-hour 29% \(stops at 70%\), weekly 24%/);
  caps.notePlan(windows(0.7, 0.24));
  assert.equal(caps.take("check"), false);
  assert.match(caps.why("check"), /5-hour usage is 70%/);
  now = new Date("2026-12-04T10:00:01Z");
  assert.equal(caps.take("check"), true, "window reset");
  caps.notePlan(windows(0.1, 0.85));
  assert.equal(caps.take("change"), false);
  assert.match(caps.why("change"), /weekly usage is 85%/);
  const full = new Caps(new Store(":memory:"), testConfig(), () => now);
  full.notePlan({ status: "rejected", rateLimitType: "five_hour", resetsAt: at("2026-12-04T15:00:00Z") });
  assert.equal(full.take("check"), false);
});

function changing(answers: boolean[], over: { ok?: boolean | null; prFails?: boolean } = {}) {
  const config = testConfig({ changes: { auto_edit: true } });
  const store = new Store(":memory:");
  const dms: string[] = [], asked: string[] = [], did: string[] = [], runs: RunRequest<unknown>[] = [], cards: string[] = [];
  const runner = (async (r: RunRequest<unknown>) => (runs.push(r), { costUsd: 0, result: r.stage === "check"
    ? { skip: false, findings: "Vesna wants FOO", suggested_reply: "which env?", answer: "On it.", start_change: true, project: "shop", env: "qa", proposed_change: "add FOO to the stack" }
    : { summary: "Added FOO.", links: [], suggested_reply: "", commit_message: "Add FOO\n\nCo-Authored-By: Claude <noreply@anthropic.com>" } })) as Runner;
  const flow = new Flow({ config, store, caps: new Caps(store, config), runner,
    owner: { dm: async (t: string, b?: unknown) => (dms.push(t), cards.push(JSON.stringify(b)), `ts${dms.length}`), update: async () => undefined },
    approvals: { request: async (r) => (asked.push(`${r.reason}\n${r.detail}`), answers.shift() ?? false) },
    read: async () => ({ who: "Vesna", where: "a group DM", context: "Vesna: add FOO" }), credentials: async () => [], postAsOwner: async () => undefined, worktree: async () => "/tmp/tree",
    commits: {
      changed: async () => ["lib/a.ts"], build: async () => ({ ok: over.ok === undefined ? true : over.ok, note: "build note" }), stage: async () => "+FOO", identity: async () => "Me <me@x.dev>",
      commit: async (_d, m) => (did.push(`commit:${m}`), "abc123"), base: async () => "main", push: async () => void did.push("push"),
      openPr: async () => { if (over.prFails) throw new Error("gh down"); did.push("pr"); return "https://github.com/o/r/pull/9"; },
    } });
  return { flow, store, dms, asked, did, runs, cards };
}
const typed = (ts: string, text: string, threadTs?: string): Incoming => ({ channel: "D1", channelType: "im", user: ME, text, ts, threadTs, direct: true });

test("asked to make a change: it edits, builds, then asks once before committing as you", async () => {
  const s = changing([true, false]);
  await s.flow.ask(typed("1", "add FOO and make the change"));
  await s.flow.started;
  assert.equal(s.runs[1]!.autoEdit, true);
  assert.match(s.asked[0]!, /commit this as Me <me@x\.dev>\?[\s\S]*Add FOO[\s\S]*build note[\s\S]*\+FOO/);
  assert.deepEqual(s.did, ["commit:Add FOO"], "no attribution, and no push without a second yes");
  assert.match(s.cards.at(-1)!, /Committed `abc123`[\s\S]*Not pushed/);
});

test("no yes means no commit; a failed build is never offered", async () => {
  const no = changing([false]);
  await no.flow.ask(typed("1", "make the change"));
  await no.flow.started;
  assert.deepEqual(no.did, []);
  assert.match(no.cards.at(-1)!, /Nothing is committed/);
  const broken = changing([true], { ok: false });
  await broken.flow.ask(typed("1", "make the change"));
  await broken.flow.started;
  assert.deepEqual([broken.asked.length, broken.did.length], [0, 0]);
});

test("the next message knows what was just discussed, and thread replies carry their card", async () => {
  const s = changing([]);
  await s.flow.receive({ channel: "G1", channelType: "mpim", user: "U2", text: `<@${ME}> add FOO`, ts: "5" });
  await s.flow.ask(typed("6", "what was that about?"));
  assert.match(s.runs[1]!.task, /alert: Vesna in a group DM/);
  await s.flow.started;
  await s.flow.ask(typed("7", "do this one", "ts1"));
  assert.match(s.runs.findLast((r) => r.stage === "check")!.task, /replying to this, from Vesna[\s\S]*Change you proposed/);
});

test("push and pull request are each asked for, and progress is reported if a step fails", async () => {
  const run = async (answers: boolean[], over = {}) => {
    const s = changing(answers, over);
    await s.flow.ask(typed("1", "make the change"));
    await s.flow.started;
    return s;
  };
  const pushed = await run([true, true, false]);
  assert.deepEqual(pushed.did, ["commit:Add FOO", "push"]);
  assert.match(pushed.cards.at(-1)!, /Pushed[\s\S]*No pull request opened/);
  const all = await run([true, true, true]);
  assert.deepEqual(all.did, ["commit:Add FOO", "push", "pr"]);
  assert.equal(all.asked.length, 3);
  assert.match(all.cards.at(-1)!, /pull\/9/);
  assert.match((await run([true, true, true], { prFails: true })).cards.at(-1)!, /Committed[\s\S]*Pushed[\s\S]*gh down/);
});

test("without daily caps runs are not counted out, but the plan stop still holds them", () => {
  const now = new Date("2026-12-04T08:00:00Z");
  const caps = new Caps(new Store(":memory:"), testConfig({ budget: {} }), () => now);
  for (let i = 0; i < 60; i++) assert.equal(caps.take("check"), true);
  assert.match(caps.summary(), /Today: 60 checks, 0 changes/);
  caps.notePlan({ unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: now.getTime() / 1000 + 3600 } } });
  assert.equal(caps.take("check"), false);
});
