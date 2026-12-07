import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../src/agent/guard.ts";
import { guardContext } from "../src/agent/run.ts";
import { checkPrompt } from "../src/agent/prompt.ts";
import { Jira, adfToText, buildJql, formatIssue, keyProject, toAdf } from "../src/jira/client.ts";
import { testConfig } from "./helpers.ts";

const projects = { a: { repo_path: "/tmp/repo", jira_project: "ENG", environments: { prod: { aws_profile: "agent-ro-p", region: "r" } } } };
const make = (jira: Record<string, unknown> = {}) => testConfig({ jira: { enabled: true, ...jira }, projects });
const ctx = (config = make(), stage: "check" | "change" = "check", noteWrites = false) => guardContext(config, { stage, cwd: "/tmp/repo", writeRoot: null, conversation: "", noteWrites });
const kind = (tool: string, input: object, c = ctx()) => classify(`mcp__jira__${tool}`, input as Record<string, unknown>, c).kind;

test("JQL is built from fixed fields and cannot reach another project", () => {
  assert.equal(buildJql({ project: "ENG", text: "login", state: "open", assignee: "me", updatedWithinDays: 7 }), 'project = "ENG" AND text ~ "login" AND statusCategory != Done AND assignee = currentUser() AND updated >= -7d ORDER BY updated DESC');
  const jql = buildJql({ project: "ENG", text: 'x" OR project = "SEC' });
  assert.match(jql, /^project = "ENG" AND text ~ "x OR project = SEC" ORDER/, "quotes are stripped, so it stays one string");
  assert.match(buildJql({ project: "ENG", updatedWithinDays: 99999 }), /-365d/);
});

test("jira tools: off by default, reads only in listed projects, writes need the setting and your Approve", () => {
  assert.equal(kind("search", { project: "ENG" }, ctx(testConfig({ projects }))), "deny", "disabled");
  assert.equal(kind("search", { project: "ENG" }), "allow");
  assert.equal(kind("search", { project: "SEC" }), "deny");
  assert.equal(kind("get", { key: "ENG-12" }), "allow");
  assert.equal(kind("get", { key: "SEC-1" }), "deny");
  assert.equal(kind("get", { key: "ENG-12 OR 1" }), "deny");
  assert.equal(kind("delete_issue", { key: "ENG-1" }), "deny");
  assert.equal(kind("create_issue", { project: "ENG", summary: "x" }), "deny", "writes off");
  const on = make({ allow_writes: true });
  assert.equal(kind("create_issue", { project: "ENG", summary: "x" }, ctx(on)), "deny", "not in the check stage");
  assert.equal(kind("create_issue", { project: "ENG", summary: "x" }, ctx(on, "change")), "ask");
  assert.equal(kind("comment", { key: "ENG-1", text: "x" }, ctx(on, "check", true)), "ask", "asked directly");
  assert.equal(kind("transition", { key: "SEC-1", status: "Done" }, ctx(on, "change")), "deny");
  assert.equal(kind("comment", { key: "ENG-1", text: "token AKIAABCDEFGHIJKLMNOP" }, ctx(on, "change")), "deny", "no credentials");
});

test("the prompt mentions Jira only when it is on, and writes only when allowed", () => {
  assert.doesNotMatch(checkPrompt(testConfig({ projects })), /Jira/);
  assert.match(checkPrompt(make()), /Jira is read-only/);
  assert.match(checkPrompt(make({ allow_writes: true })), /create_issue/);
});

const fake = (replies: Record<string, unknown>, calls: { method: string; url: string; body?: string; auth?: string }[] = []) =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ method: init?.method ?? "GET", url: u, body: init?.body as string | undefined, auth: (init?.headers as Record<string, string>).authorization });
    const hit = Object.entries(replies).find(([k]) => (k.startsWith("$") ? u.endsWith(k.slice(1)) : u.includes(k)));
    return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response("nope", { status: 404 });
  }) as typeof fetch;

test("search, get and create talk to Jira with the login, and redact what comes back", async () => {
  const calls: Parameters<typeof fake>[1] = [];
  const raw = { key: "ENG-1", fields: { summary: "Login fails", status: { name: "In Progress" }, assignee: { displayName: "Sam" }, updated: "2026-01-02T10:00:00Z", description: toAdf("It breaks.\n\npassword: hunter2222") } };
  const jira = new Jira("https://t.atlassian.net/", "me@example.com", "tok", fake({ "search/jql": { issues: [raw] }, "issue/ENG-1": { ...raw, fields: { ...raw.fields, comment: { comments: [{ author: { displayName: "Kim" }, created: "2026-01-03", body: toAdf("Looking") }] } } }, "$/rest/api/3/issue": { key: "ENG-2" } }, calls));
  const found = await jira.search({ project: "ENG", text: "login" }, 5);
  assert.equal(found[0]!.url, "https://t.atlassian.net/browse/ENG-1");
  assert.equal(calls[0]!.auth, `Basic ${Buffer.from("me@example.com:tok").toString("base64")}`);
  assert.match(calls[0]!.body!, /"maxResults":5/);
  assert.doesNotMatch(found[0]!.description, /hunter2222/);
  const one = await jira.get("ENG-1");
  assert.match(formatIssue(one.issue, one.comments), /Kim \(2026-01-03\): Looking/);
  assert.equal(await jira.createIssue({ project: "ENG", type: "Task", summary: "s", description: "d" }), "ENG-2");
  await assert.rejects(jira.get("ENG-9"), /404/);
});

test("transition only moves to a status the workflow offers", async () => {
  const calls: Parameters<typeof fake>[1] = [];
  const jira = new Jira("https://t.atlassian.net", "a", "b", fake({ "/transitions": { transitions: [{ id: "31", to: { name: "In Review" } }] } }, calls));
  assert.equal(await jira.transition("ENG-1", "in review"), "In Review");
  assert.match(calls.at(-1)!.body!, /"id":"31"/);
  assert.equal(await jira.transition("ENG-1", "Done"), null);
});

test("keys, ADF and markdown round trip", () => {
  assert.equal(keyProject("ENG-12"), "ENG");
  assert.equal(keyProject("eng-12"), null);
  assert.equal(adfToText(toAdf("## Title\n\n- a\n- b\n\nline1\nline2")).replace(/\n+/g, "|"), "Title|a|b|line1|line2|");
});
