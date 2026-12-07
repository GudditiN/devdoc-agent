/**
 * Try the agent from your terminal. Slack is never contacted, nothing is posted or published, and every
 * approval is answered "no". Your daily caps and state are untouched.
 *
 *   npm run dry-run -- filter "@alex qa api is down"   would this message start the agent? (free)
 *   npm run dry-run -- tag "@alex qa api is down"      what you'd get if someone tagged you
 *   npm run dry-run -- ask "is shop prod healthy?"     what you'd get if you DMed the agent
 *
 * "tag" and "ask" use your real Claude Code, plan allowance and read-only AWS roles.
 */
import { claudeRunner } from "../agent/run.ts";
import { AgentCredentials } from "../aws/credentials.ts";
import { ownLoginProblems } from "../aws/direct.ts";
import { awsProfiles, loadConfig, loadSecrets } from "../config.ts";
import { Store } from "../db.ts";
import { filterMessage } from "../filter.ts";
import { Flow } from "../flow.ts";
import { Caps } from "../limits/caps.ts";
import type { Owner } from "../slack/notify.ts";

const [mode, ...rest] = process.argv.slice(2);
const text = rest.join(" ").trim();
if (!["filter", "tag", "ask"].includes(mode ?? "") || !text) {
  console.error('Usage: npm run dry-run -- <filter|tag|ask> "your message"');
  process.exit(1);
}

const config = loadConfig();
config.triggers.quiet_hours = null;
const ts = `${Math.floor(Date.now() / 1000)}.000001`;
// A plain "@name" stays as text, as it would for a keyword; "@me" stands for a real Slack mention of you.
const message = text.replace(/@me\b/g, `<@${config.owner.slack_user_id}>`);
const verdict = filterMessage(config, { channel: "C0DRYRUN", channel_type: "channel", user: "U0DRYRUN", text: message, ts });

if (mode !== "ask") {
  console.log(verdict.kind === "skip" ? `Ignored: ${verdict.reason}` : `Would start: ${verdict.kind}`);
  if (mode === "filter" || verdict.kind !== "run") process.exit(0);
}

const unescape = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const owner: Owner = {
  async dm(fallback, blocks) {
    const lines = (blocks ?? []).flatMap((b) => {
      if (b.type === "section" && "text" in b && b.text) return [unescape(b.text.text)];
      if (b.type === "actions") return [`Buttons: ${b.elements.map((e) => ("text" in e && e.text ? `[${(e.text as { text: string }).text}]` : "")).join(" ")}`];
      return [];
    });
    console.log(`\n--- DM to you ---\n${lines.length ? lines.join("\n") : fallback}`);
    return "0";
  },
  async update() {},
};

const secrets = loadSecrets();
const credentials = new AgentCredentials(awsProfiles(config));
const store = new Store(":memory:");
const caps = new Caps(store, config);
const flow = new Flow({
  config,
  store,
  caps,
  owner,
  approvals: {
    async request(r) {
      console.log(`\n--- Approval it would ask for (answered NO) ---\n${r.reason}\n${r.detail}`);
      return false;
    },
  },
  runner: claudeRunner(config, secrets, (info) => caps.notePlan(info)),
  read: async () => ({
    who: mode === "ask" ? "you" : "a colleague",
    where: "#dry-run",
    context: mode === "ask" ? "(dry run: Slack is not contacted)" : `a colleague: ${text}`,
  }),
  credentials: (profiles) => (config.aws.use_my_profiles ? ownLoginProblems(profiles) : credentials.refresh(profiles)),
  postAsOwner: async (_, reply) => console.log(`\n--- Would post as you ---\n${reply}`),
});

const incoming = { channel: "C0DRYRUN", channelType: "channel", user: "U0DRYRUN", text: message, ts };
await (mode === "ask" ? flow.ask({ ...incoming, user: config.owner.slack_user_id, channelType: "im", direct: true }) : flow.receive(incoming));
console.log("\nDry run finished. Nothing was posted or published.");
process.exit(0);
