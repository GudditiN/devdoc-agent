import { parseConfig } from "../src/config.ts";

export const ME = "U0OWNER000";

export function testConfig(over: Record<string, unknown> = {}, repo = "/tmp/repo") {
  return parseConfig({
    owner: { slack_user_id: ME },
    timezone: "UTC",
    notes: { enabled: true },
    access: { channels: { exclude: ["C0RANDOM"] }, dms: { exclude_users: ["U0FAMILY"] } },
    projects: {
      "shop-api": { repo_path: repo, environments: { prod: { aws_profile: "agent-ro-prod", region: "eu-west-1" } } },
      web: { repo_path: repo, environments: { qa: { aws_profile: "agent-ro-qa", region: "us-east-1" } } },
    },
    ...over,
  });
}
