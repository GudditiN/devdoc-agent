import { parseConfig } from "../src/config.ts";

export const ME = "U0OWNER000";

export function testConfig(over: Record<string, unknown> = {}, repo = "/tmp/repo") {
  return parseConfig({
    owner: { slack_user_id: ME },
    timezone: "UTC",
    access: { channels: { exclude: ["C0RANDOM"] }, dms: { exclude_users: ["U0FAMILY"] } },
    projects: {
      "billing": { repo_path: repo, environments: { prod: { aws_profile: "agent-ro-acme-stage", region: "ca-central-1" } } },
      shop: { repo_path: repo, environments: { qa: { aws_profile: "agent-ro-qa", region: "us-east-1" } } },
    },
    ...over,
  });
}
