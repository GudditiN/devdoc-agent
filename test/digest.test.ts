import { previousWorkday } from "../src/schedule.ts";
import { publishNote } from "../src/notes.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { githubToday, scanTags, slackSent } from "../src/activity.ts";
import { classifyBash } from "../src/agent/bash.ts";
import type { RunRequest, Runner } from "../src/agent/run.ts";
import { Store } from "../src/db.ts";
import { Digest } from "../src/digest.ts";
import { preview } from "../src/preview.ts";
import { filterMessage, ownCommand, setAgentId } from "../src/filter.ts";
import { Flow, slackLinks } from "../src/flow.ts";
import { Caps } from "../src/limits/caps.ts";
import { assertDigestTarget } from "../src/slack/app.ts";
import { SlackContext } from "../src/slack/context.ts";
import { ME, testConfig } from "./helpers.ts";

process.env.LOG_LEVEL = "silent";
const config = testConfig({ digest: { enabled: true, time: "18:00" } });

test("!note works in a conversation, only for you", () => {
  const m = { channel: "C1", channel_type: "channel", user: ME, text: "!note summarise this", ts: "5.5", thread_ts: "5.0" };
  const v = filterMessage(config, m);
  assert.ok(v.kind === "command" && v.incoming.refer && v.incoming.direct);
  assert.equal(filterMessage(config, { ...m, user: "U2" }).kind, "skip");
  assert.equal(filterMessage(config, { ...m, text: "I'll note that" }).kind, "skip");
  assert.equal(filterMessage(config, { ...m, channel: "C0RANDOM" }).kind, "skip");
});

test("message links are read", () => {
  const [a] = slackLinks("note <https://x.slack.com/archives/C0ABC/p1712345678901234?thread_ts=1712345000.000100&cid=C0ABC|this>", ME);
  assert.deepEqual([a!.channel, a!.ts, a!.threadTs], ["C0ABC", "1712345678.901234", "1712345000.000100"]);
});

test("a command brings its conversation to Claude", async () => {
  const store = new Store(":memory:");
  const runs: RunRequest<unknown>[] = [];
  const flow = new Flow({
    config, store, caps: new Caps(store, config),
    owner: { dm: async () => "1", update: async () => undefined },
    approvals: { request: async () => false },
    runner: (async (r: RunRequest<unknown>) => (runs.push(r), { result: { answer: "ok", project: null, env: null, proposed_change: null }, costUsd: 0 })) as Runner,
    read: async () => ({ who: "me", where: "#ops", context: "Ravi: api returns 502" }),
    credentials: async () => [], postAsOwner: async () => undefined,
  });
  await flow.ask({ channel: "C1", channelType: "channel", user: ME, text: "!note next steps", ts: "6.0", direct: true, refer: true });
  assert.match(runs[0]!.task, /api returns 502[\s\S]*Save a note about this\. next steps/);
});

test("the digest lists unanswered asks once a day and drops answered ones", async () => {
  const store = new Store(":memory:");
  const item = (ts: string, who: string) => ({ incoming: { channel: "C1", channelType: "channel", user: "U2", text: `<@${ME}> check <!channel> qa`, ts }, who, where: "#ops" });
  store.addPending("a", item("1796290000.1", "Ravi"));
  store.addPending("b", item("1796290001.1", "Sonu"));
  const dms: string[] = [];
  let now = new Date("2026-12-03T17:00:00Z");
  const digest = new Digest({ config, store, replied: async (i) => i.ts === "1796290001.1", dm: async (t) => dms.push(t), post: async () => assert.fail("no channel set"), now: () => now });
  await digest.tick();
  assert.equal(dms.length, 0);
  now = new Date("2026-12-03T18:05:00Z");
  await digest.tick();
  await digest.tick();
  assert.equal(dms.length, 1);
  assert.match(dms[0]!, /Waiting for your reply \(1\)[\s\S]*Ravi/);
  assert.doesNotMatch(dms[0]!, /Sonu|<!channel>/);
});

test("GitHub issues can be read", () => {
  assert.equal(classifyBash("gh issue view 12 --repo o/r", { stage: "check", cwd: "/tmp", readRoots: [], awsProfiles: [] }).kind, "allow");
});

test("typing !note in a thread doesn't count as replying", async () => {
  let text = "!note keep this";
  const client = { conversations: { replies: async () => ({ messages: [{ user: ME, ts: "11.0", text }] }) } };
  const context = new SlackContext(client as never, {} as never);
  const asked = { channel: "C1", channelType: "channel", user: "U2", text: "help", ts: "10.0" };
  assert.equal(await context.repliedSince(asked, ME), false);
  text = "done, restarted it";
  assert.equal(await context.repliedSince(asked, ME), true);
});

test("the digest can go to your self-DM but not to someone else's DM", async () => {
  const user = (who: string) => ({ conversations: { info: async () => ({ channel: { user: who } }) } }) as never;
  await assertDigestTarget(user(ME), "D0SELF000", ME);
  await assert.rejects(assertDigestTarget(user("U0OTHER00"), "D0OTHER00", ME), /someone else/);
  assert.equal(testConfig({ digest: { channel: "D0SELF000" } }).digest.channel, "D0SELF000");
});

test("@devops works like a command, only at the start of your message", () => {
  assert.equal(ownCommand("@devops today"), "!today");
  assert.equal(ownCommand("@devdoc-agent today"), "!today"); // the earlier name still works
  assert.equal(ownCommand("@devdocagent today"), "!today");
  assert.equal(ownCommand("@devops-agent, pending?"), "!pending");
  assert.equal(ownCommand("@devops note next steps"), "!note next steps");
  assert.equal(ownCommand("@devops status of shop prod?"), "!ask status of shop prod?");
  assert.equal(ownCommand("ask @devops today"), null);
  assert.equal(ownCommand("@devopsy today"), null);
  assert.equal(ownCommand("!important"), null);
  setAgentId("U0BOT0000");
  assert.equal(ownCommand("<@U0BOT0000> today"), "!today");
  assert.equal(ownCommand("<@U0OTHER00> today"), null);
  setAgentId("");
  const m = { channel: "C1", channel_type: "channel", user: "U2", text: "@devops today", ts: "7.0" };
  assert.equal(filterMessage(config, m).kind, "skip");
  assert.equal(filterMessage(config, { ...m, user: ME }).kind, "command");
});

test("today shows what came in today and what is older", async () => {
  const store = new Store(":memory:");
  const now = new Date("2026-12-03T12:00:00Z");
  const add = (key: string, at: string, who: string) => store.addPending(key, { incoming: { channel: "C1", channelType: "channel", user: "U2", text: "help", ts: `${Date.parse(at) / 1000}.0` }, who, where: "#ops" });
  add("a", "2026-12-03T09:00:00Z", "Ravi");
  add("b", "2026-12-03T10:00:00Z", "Sonu");
  add("c", "2026-12-01T10:00:00Z", "Meera");
  store.donePending("b");
  const text = await new Digest({ config, store, replied: async () => false, dm: async () => 0, post: async () => 0, now: () => now }).today();
  assert.match(text, /2 messages are waiting[\s\S]*From today \(1\)[\s\S]*Ravi[\s\S]*From earlier \(1\)[\s\S]*Meera[\s\S]*Answered\*\nSonu/);
});

test("today finds tags it missed, and what you did", async () => {
  const store = new Store(":memory:");
  const now = new Date();
  const ts = `${Math.floor(now.getTime() / 1000)}.000100`;
  const date = now.toISOString().slice(0, 10);
  const match = (user: string, text: string) => ({ ts, user, username: "ravi", text, permalink: "https://x.slack.com/p1", channel: { id: "C1", name: "ops" } });
  const user = { search: { messages: async ({ query }: { query: string }) => ({ messages: { matches: query.startsWith("from:") ? [match(ME, "restarted qa"), match(ME, "@devops today")] : [match("U2", `<@${ME}> qa is down again`)] } }) } } as never;
  await scanTags(user, store, config, 7, now);
  assert.equal(store.openPending(7).length, 1);
  const sent = await slackSent(user, config, date, "D0BOT");
  assert.deepEqual([sent.lines.length, /\|#ops>$/.test(sent.lines[0]!)], [1, true]);
  const gh = async (args: string[]) => JSON.stringify(args[1] === "commits" ? [{ repository: { fullName: "o/r" }, url: "u", commit: { message: "fix: x", author: { date: now.toISOString() } } }] : []);
  assert.match((await githubToday(gh, config, date, now)).at(-1)!.lines[0]!, /\|r> fix: x/);
  const text = await new Digest({ config, store, replied: async () => false, dm: async () => 0, post: async () => 0, activity: [async () => { throw new Error("search down"); }] }).today();
  assert.match(text, /qa is down again[\s\S]*Couldn't check[\s\S]*search down/);
});

test("previews never carry code blocks or secret values", () => {
  const text = 'Sharing generated values. ```{ "US_VENUE_ENCRYPTION_KEY": "abc123def456" }``` see <http://us.shop.example|us.shop.example>';
  assert.equal(preview(text, 200), "Sharing generated values. [code] see us.shop.example");
  assert.doesNotMatch(preview('{ "API_SECRET": "abc123def456" } and QWxhZGRpbjpvcGVuc2VzYW1lMTIzNDU2Nzg5MA==', 200), /abc123|QWxhZ/);
});

test("summary is its own command", () => {
  for (const t of ["@devops summary", "@devops give me a summary of today", "@devops summarise my day", "@devdoc-agent today summary"]) assert.equal(ownCommand(t), "!summary", t);
  assert.equal(ownCommand("@devops summary of the 502 errors in qa"), "!ask summary of the 502 errors in qa");
});

test("a long request for the day's summary is recognised", () => {
  const v = ownCommand("@devops today @devops summary which need to give summary what happened, anything waiting for my response");
  assert.match(v!, /^!summary summary which need/);
  assert.equal(ownCommand("@devops summary of the 502 errors in qa"), "!ask summary of the 502 errors in qa");
});

test("the summary can be published as a note, word for word, only after you approve", async () => {
  for (const c of ["@devops summary note", "@devops note my summary", "@devops save today's summary as a note"]) assert.match(ownCommand(c)!, /^!summary note/, c);
  assert.equal(ownCommand("@devops note next steps"), "!note next steps");
  assert.equal(ownCommand("@devops summary"), "!summary");
  const store = new Store(":memory:");
  const published: { content: string; expiry: string }[] = [];
  const asked: string[] = [];
  let ok = false;
  let runs = 0;
  const next = Array.from({ length: 9 }, (_, i) => ({ action: `step ${i}`, who: "Jeel", urgent: false, url: "https://evil.example/x" }));
  const flow = new Flow({
    config, store, caps: new Caps(store, config),
    owner: { dm: async () => "1", update: async () => undefined },
    approvals: { request: async (r) => (asked.push(r.detail), ok) },
    runner: (async () => (runs++, { result: { headline: "Shipped", topics: [], next, others: [] }, costUsd: 0 })) as Runner,
    read: async () => ({ who: "me", where: "#ops", context: "" }),
    credentials: async () => [], postAsOwner: async () => undefined,
    publish: async (_, note) => (published.push(note), "https://devdoc.is-a.dev/v/abc"),
  });
  const material = async () => ({ text: "did things", facts: ["1 PR reviewed"] });
  assert.match((await flow.summaryNote(material, "note")).text, /Not published/);
  assert.equal(published.length, 0);
  ok = true;
  assert.match((await flow.summaryNote(material, "note keep forever")).text, /devdoc\.is-a\.dev\/v\/abc/);
  assert.equal(runs, 2);
  assert.equal(published[0]!.content, asked[1]);
  assert.equal(published[0]!.expiry, "never");
  assert.match(published[0]!.content, /step 8/);
  assert.doesNotMatch(published[0]!.content, /evil/);
});

test("the notes answer is read from JSON or an event, and a foreign link is refused", async () => {
  const reply = (url: string, sse: boolean) => (async () => {
    const json = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ url }) }] } });
    return new Response(sse ? `event: message\ndata: ${json}\n\n` : json);
  }) as typeof fetch;
  const note = { title: "t", content: "c", expiry: "1h" };
  for (const sse of [true, false]) assert.equal(await publishNote(config.notes.mcp_url, note, reply("https://devdoc.is-a.dev/v/abc", sse)), "https://devdoc.is-a.dev/v/abc");
  await assert.rejects(publishNote(config.notes.mcp_url, note, reply("https://evil.example/v/abc", false)), /no link/);
});

test("summary note skips the approval only when you turned that on, and never publishes a credential", async () => {
  const run = async (headline: string) => {
    const store = new Store(":memory:");
    const open = testConfig({ notes: { enabled: true, summary_without_approval: true } });
    let asked = 0;
    const published: string[] = [];
    const flow = new Flow({
      config: open, store, caps: new Caps(store, open),
      owner: { dm: async () => "1", update: async () => undefined },
      approvals: { request: async () => (asked++, false) },
      runner: (async () => ({ result: { headline, topics: [], next: [], others: [] }, costUsd: 0 })) as Runner,
      read: async () => ({ who: "me", where: "#ops", context: "" }),
      credentials: async () => [], postAsOwner: async () => undefined,
      publish: async (_, note) => (published.push(note.content), "https://devdoc.is-a.dev/v/abc"),
    });
    const report = await flow.summaryNote(async () => ({ text: "x", facts: [] }), "note");
    return { asked, published, text: report.text };
  };
  const fine = await run("Shipped");
  assert.deepEqual([fine.asked, fine.published.length], [0, 1]);
  const leaky = await run("key AKIAABCDEFGHIJKLMNOP");
  assert.ok(!leaky.published.join().includes("AKIAABCDEFGHIJKLMNOP"));
  assert.equal(testConfig().notes.summary_without_approval, false);
});

test("asking about your day always means a fresh summary", () => {
  for (const c of ["what's the summary of today?", "give me today's recap", "summarise my day", "what happened today?"]) assert.match(ownCommand(`@devops ${c}`)!, /^!summary\b/, c);
  assert.match(ownCommand("@devops can you put today's summary in a note")!, /^!summary note/);
  for (const c of ["summarise this thread", "summarise today's incident in qa", "summary of today's deploy", "why is qa down today?"]) assert.match(ownCommand(`@devops ${c}`)!, /^!ask/, c);
});

test("any wording of a summary about you is your day; a named subject is a normal question", () => {
  for (const c of ["summary", "give me all summary related to me and mine happened", "what happened today, give me a summary", "can you write the summary of my work"]) assert.match(ownCommand(`@devops ${c}`)!, /^!summary\b/, c);
  for (const c of ["add notes summary of my day", "save my summary in notes please"]) assert.match(ownCommand(`@devops ${c}`)!, /^!summary note/, c);
  for (const c of ["summary of the kalshi issue", "add a note with the shop qa stacks", "is qa up? add notes"]) assert.match(ownCommand(`@devops ${c}`)!, /^!(ask|note)/, c);
});

test("the first start of the day lists what is waiting and drafts only unchecked messages", async () => {
  const on = testConfig({ digest: { on_start: true, draft_on_start: 2 } });
  const store = new Store(":memory:");
  const now = Math.floor(Date.now() / 1000);
  const item = (n: number) => ({ incoming: { channel: "C1", channelType: "channel", user: "U2", text: `<@${ME}> q${n}`, ts: `${now - 100 + n}.000100` }, who: "Ravi", where: "#ops" });
  for (const n of [1, 2, 3, 4, 5]) store.addPending(`C1:${item(n).incoming.ts}`, item(n));
  store.claimMessage(`C1:${item(5).incoming.ts}`);
  const sent: string[] = [];
  const drafted: string[] = [];
  const digest = new Digest({ config: on, store, replied: async (i) => i.text.endsWith("q4"), dm: async (t) => sent.push(t), post: async () => undefined });
  const draft = async (i: { text: string }) => void drafted.push(i.text.slice(-2));
  await digest.start(draft);
  await digest.start(draft);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /Waiting for your reply \(4\)[\s\S]*Drafting replies for 2/);
  assert.deepEqual(drafted, ["q3", "q2"]);
  const off = new Store(":memory:");
  await new Digest({ config: testConfig(), store: off, replied: async () => false, dm: async (t) => sent.push(t), post: async () => undefined }).start(draft);
  assert.equal(sent.length, 1);
});

test("the standup covers the last working day and is sent once from its time", async () => {
  assert.equal(previousWorkday("2026-12-07", ["Mon", "Tue", "Wed", "Thu", "Fri"]), "2026-12-04");
  assert.equal(previousWorkday("2026-12-04", ["Mon", "Tue", "Wed", "Thu", "Fri"]), "2026-12-03");
  for (const c of ["@devops standup", "@devops give me my standup summary", "@devops what did i do yesterday?"]) assert.equal(ownCommand(c), "!standup", c);
  assert.match(ownCommand("@devops why was standup moved?")!, /^!ask/);
  const config = testConfig({ standup: { enabled: true, time: "08:00" } });
  const store = new Store(":memory:");
  const dates: string[] = [];
  let clock = new Date("2026-12-07T07:00:00Z");
  let sent = 0;
  const digest = new Digest({ config, store, now: () => clock, replied: async () => false, dm: async () => undefined, post: async () => undefined,
    activity: [async (date) => (dates.push(date), [{ title: "Commits", lines: ["• fix login"] }])] });
  await digest.standupTick(async () => sent++);
  clock = new Date("2026-12-07T09:45:00Z");
  await digest.standupTick(async () => sent++);
  await digest.standupTick(async () => sent++);
  assert.equal(sent, 1);
  const runs: RunRequest<unknown>[] = [];
  const flow = new Flow({ config, store, caps: new Caps(store, config), now: () => clock,
    owner: { dm: async () => "1", update: async () => undefined }, approvals: { request: async () => false },
    runner: (async (r: RunRequest<unknown>) => (runs.push(r), { result: { done: ["Fixed `login` <!channel>"], today: [], blockers: [] }, costUsd: 0 })) as Runner,
    read: async () => ({ who: "me", where: "#ops", context: "" }), credentials: async () => [], postAsOwner: async () => undefined });
  const report = await flow.standup((date) => digest.standupMaterial(date));
  assert.deepEqual(dates, ["2026-12-04"]);
  assert.match(runs[0]!.task, /fix login/);
  assert.match(report.text, /```\nFri 4 Dec\n• Fixed login &lt;!channel&gt;[\s\S]*Blockers\n• None\n```/);
});

test("your own open pull requests are flagged once they have waited a day", async () => {
  const pr = (number: number, createdAt: string) => ({ repository: { nameWithOwner: "o/infra" }, number, title: "t", state: "open", url: `https://github.com/o/infra/pull/${number}`, createdAt });
  const gh = async (args: string[]) => JSON.stringify(args.includes("--review=approved") ? [pr(1, "2026-12-01T00:00:00Z")] : args.includes("--review=none") ? [pr(2, "2026-12-04T09:00:00Z"), pr(3, "2026-12-02T00:00:00Z")] : []);
  const stuck = (await githubToday(gh, testConfig(), "2026-12-04", new Date("2026-12-04T12:00:00Z"))).find((s) => s.title.includes("stuck"));
  assert.equal(stuck!.lines.length, 2);
  assert.match(stuck!.lines.join("\n"), /#1> t \(approved, not merged\)[\s\S]*#3> t \(no review yet\)/);
});
