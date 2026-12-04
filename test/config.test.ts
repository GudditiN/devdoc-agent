import assert from "node:assert/strict";
import { test } from "node:test";
import { awsProfiles, loadConfig } from "../src/config.ts";
import { testConfig } from "./helpers.ts";

test("the example config is valid and prod environments count as prod", () => {
  const config = loadConfig("config/config.example.yaml");
  assert.deepEqual(Object.keys(config.projects), ["myapp"]);
  assert.equal(awsProfiles(config).find((p) => p.profile === "agent-ro-myapp-prod")?.prod, true);
  assert.throws(() => testConfig({ uploads: { enabled: true } }), /uploads\.bucket/);
});

test("your own AWS profiles are refused unless you turn them on", () => {
  assert.throws(() => testConfig({ projects: { x: { repo_path: "/x", environments: { prod: { aws_profile: "prod", region: "r" } } } } }), /agent-ro/);
});
