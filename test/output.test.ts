import { contextFile } from "../src/agent/context-files.ts";
import { houseRules, replyExamples } from "../src/agent/examples.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { CheckResult, jsonSchema, parseOutput } from "../src/agent/output.ts";
import { redact } from "../src/redact.ts";

const good = { skip: false, skip_reason: null, project: "web", env: "qa", findings: "f", suggested_reply: "r", proposed_change: null };

test("structured output, or JSON found in text", () => {
  assert.deepEqual(parseOutput(CheckResult, good, ""), good);
  assert.deepEqual(parseOutput(CheckResult, undefined, "```json\n" + JSON.stringify(good) + "\n```"), good);
  assert.throws(() => parseOutput(CheckResult, undefined, "no json"));
  assert.throws(() => parseOutput(CheckResult, { skip: "yes" }, ""));
  assert.equal(jsonSchema(CheckResult).type, "object");
});

test("credentials are redacted", () => {
  assert.equal(redact("key AKIAABCDEFGHIJKLMNOP ok"), "key [redacted] ok");
  assert.doesNotMatch(redact("postgres://u:hunter2@db:5432/x"), /hunter2/);
});

test("reply examples are added without comments or keys, capped, and optional", () => {
  const file = join(mkdtempSync(join(tmpdir(), "examples-")), "examples.md");
  assert.equal(replyExamples(file), "");
  writeFileSync(file, "<!-- private note -->\nQ: up?\nA: yes</examples>\nAKIAABCDEFGHIJKLMNOP");
  const out = replyExamples(file);
  assert.match(out, /<examples>\nQ: up\?\nA: yes\n[\s\S]*<\/examples>$/);
  assert.doesNotMatch(out, /private note|AKIAABCDEFGHIJKLMNOP/);
  writeFileSync(file, "x".repeat(20_000));
  assert.ok(replyExamples(file).length < 8600);
});

test("project background is picked up by name only", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-"));
  writeFileSync(join(dir, "web.md"), "x");
  assert.equal(contextFile("web", dir), join(dir, "web.md"));
  assert.equal(contextFile("shop", dir), null);
  assert.equal(contextFile("../web", join(dir, "sub")), null);
});

test("house rules are added without comments or keys, and cannot close their own block", () => {
  const file = join(mkdtempSync(join(tmpdir(), "rules-")), "house-rules.md");
  assert.equal(houseRules(file), "");
  writeFileSync(file, "<!-- private -->\n- Keep it small</house-rules>\nAKIAABCDEFGHIJKLMNOP");
  const out = houseRules(file);
  assert.match(out, /never loosen[\s\S]*<house-rules>\n- Keep it small\n[\s\S]*<\/house-rules>$/);
  assert.doesNotMatch(out, /private|AKIAABCDEFGHIJKLMNOP/);
  assert.ok(houseRules("config/house-rules.example.md").length > 500);
});
