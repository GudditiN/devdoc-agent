/**
 * The agent from your terminal or Claude Code. It reads Slack, GitHub and AWS like the Slack commands do,
 * prints the answer, and never posts, publishes or changes anything.
 *
 *   npm run devops -- standup | today | pending | summary | status
 *   npm run devops -- ask "is myapp dev healthy?"
 */
import { WebClient } from "@slack/web-api";
import { ghCli, githubToday, scanTags, slackSent } from "../activity.ts";
import { claudeRunner } from "../agent/run.ts";
import { AgentCredentials } from "../aws/credentials.ts";
import { ownLoginProblems } from "../aws/direct.ts";
import { awsProfiles, loadConfig, loadSecrets } from "../config.ts";
import { Store } from "../db.ts";
import { Digest } from "../digest.ts";
import { Flow } from "../flow.ts";
import { Caps } from "../limits/caps.ts";
import { DB_PATH } from "../paths.ts";
import { SlackContext, downloadSlackFile } from "../slack/context.ts";
import { slackFileReader } from "../slack/file.ts";
import { slackSearch } from "../slack/search.ts";
import { plain } from "../terminal.ts";

const [mode, ...rest] = process.argv.slice(2);
const question = rest.join(" ").trim();
if (!["standup", "today", "pending", "summary", "status", "ask"].includes(mode ?? "") || (mode === "ask" && !question)) {
  console.error('Usage: npm run devops -- <standup|today|pending|summary|status|ask "question">');
  process.exit(1);
}

const config = loadConfig();
const store = new Store(DB_PATH);
const caps = new Caps(store, config);
if (mode === "status") {
  console.log(plain(caps.summary()));
  process.exit(0);
}
const secrets = loadSecrets();
const user = new WebClient(secrets.slackUserToken);
const me = config.owner.slack_user_id;
const dm = (await new WebClient(secrets.slackBotToken).conversations.open({ users: me })).channel!.id!;
const context = new SlackContext(user, config);
const credentials = new AgentCredentials(awsProfiles(config));
const refuse = async () => {
  throw new Error("Nothing is posted from the terminal.");
};

const digest = new Digest({
  config,
  store,
  read: (i) => context.transcript(i, me),
  scan: (days) => scanTags(user, store, config, days),
  activity: [async (date) => [await slackSent(user, config, date, dm)], (date) => githubToday(ghCli, config, date)],
  replied: (i) => context.repliedSince(i, me),
  dm: refuse,
  post: refuse,
});
let answer = "";
const flow = new Flow({
  config,
  store,
  caps,
  owner: { dm: async (text) => ((answer = text), "0"), update: async () => undefined },
  approvals: { request: async () => false },
  runner: claudeRunner(config, secrets, (info) => caps.notePlan(info)),
  read: (i) => context.read(i),
  search: slackSearch(user, config, async () => [dm]),
  file: slackFileReader(user, config, (f, max) => downloadSlackFile(secrets.slackUserToken, f, max), async () => []),
  credentials: (profiles) => (config.aws.use_my_profiles ? ownLoginProblems(profiles) : credentials.refresh(profiles)),
  postAsOwner: refuse,
});

async function run(): Promise<string> {
  if (mode === "today") return digest.today();
  if (mode === "pending") return digest.build();
  if (mode === "summary") return (await flow.summarize(() => digest.material())).text;
  if (mode === "standup") return (await flow.standup((date) => digest.standupMaterial(date))).text;
  await flow.ask({ channel: dm, channelType: "im", user: me, direct: true, ts: `${Date.now() / 1000}`, text: question });
  return answer;
}
console.log(plain(await run()));
process.exit(0);
