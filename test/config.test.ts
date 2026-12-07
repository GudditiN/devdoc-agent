import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { awsProfiles, loadConfig } from "../src/config.ts";
import { testConfig } from "./helpers.ts";

test("the example config and every shipped variant are valid", () => {
  const files = ["config/config.example.yaml", ...readdirSync("config/examples").map((f) => `config/examples/${f}`)];
  assert.ok(files.length >= 8);
  for (const f of files) assert.ok(Object.keys(loadConfig(f).projects).length >= 1, f);
});

test("an environment can be marked production whatever its name", () => {
  const c = loadConfig("config/examples/monorepo-cdk-multi-account.yaml");
  assert.equal(awsProfiles(c).find((p) => p.profile === "acme-billing")?.prod, true);
  assert.equal(awsProfiles(c).find((p) => p.profile === "acme-staging")?.prod, false);
});

test("jira and uploads need their settings when turned on", () => {
  const p = { a: { repo_path: "/x", jira_project: "ENG", environments: { prod: { aws_profile: "agent-ro-p", region: "r" } } } };
  assert.throws(() => testConfig({ jira: { enabled: true }, projects: { a: { ...p.a, jira_project: undefined } } }), /jira_project/);
  assert.equal(testConfig({ jira: { enabled: true }, projects: p }).jira.allow_writes, false, "writes are off unless asked for");
  assert.throws(() => testConfig({ uploads: { enabled: true, requesters: ["U0AAAAAA"] } }), /uploads.bucket/);
  assert.throws(() => testConfig({ jira: { enabled: true, writes: true }, projects: p }), /writes/);
  assert.throws(() => testConfig({ projects: { a: { ...p.a, jira_project: "eng" } } }), /Jira project key/);
});

test("your own AWS profiles are refused unless you turn them on", () => {
  assert.throws(() => testConfig({ projects: { x: { repo_path: "/x", environments: { prod: { aws_profile: "prod", region: "r" } } } } }), /agent-ro/);
});
