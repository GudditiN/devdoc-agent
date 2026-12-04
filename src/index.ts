import { ghCli, githubToday, scanTags, slackSent } from "./activity.ts";
import { claudeRunner } from "./agent/run.ts";
import { AgentCredentials } from "./aws/credentials.ts";
import { ownLoginProblems } from "./aws/direct.ts";
import { command } from "./commands.ts";
import { awsProfiles, loadConfig, loadSecrets } from "./config.ts";
import { Store } from "./db.ts";
import { Digest } from "./digest.ts";
import { setAgentId } from "./filter.ts";
import { Flow } from "./flow.ts";
import { collectWorktrees } from "./git/worktree.ts";
import { Caps } from "./limits/caps.ts";
import { log } from "./log.ts";
import { DB_PATH } from "./paths.ts";
import { createSlack, messageHandler, registerHandlers } from "./slack/app.ts";
import { Approvals } from "./slack/approvals.ts";
import { catchUp, catchUpDirect } from "./slack/catchup.ts";
import { type Reply, homeReply } from "./slack/home.ts";
import { type Report, textReport } from "./slack/report.ts";
import { deliver } from "./slack/deliver.ts";
import { slackFileReader } from "./slack/file.ts";
import { slackSearch } from "./slack/search.ts";
import { SlackContext, downloadSlackFile } from "./slack/context.ts";
import { Uploads } from "./uploads/flow.ts";
import { Bucket } from "./uploads/s3.ts";

const config = loadConfig();
const secrets = loadSecrets();
const store = new Store(DB_PATH);
const caps = new Caps(store, config);
const slack = createSlack(secrets, config);

// "Send as me" and context reads must be you, and the bot only answers to you.
const me = await slack.user.auth.test();
if (me.user_id !== config.owner.slack_user_id) {
  throw new Error(`SLACK_USER_TOKEN belongs to ${me.user_id}, but owner.slack_user_id is ${config.owner.slack_user_id}`);
}

const approvals = new Approvals(slack.owner, config.owner.slack_user_id, config.approvals.timeout_minutes * 60_000);
const credentials = new AgentCredentials(awsProfiles(config));
const context = new SlackContext(slack.user, config);
const runner = claudeRunner(config, secrets, (info) => caps.notePlan(info));
const uploads = new Uploads({
  config,
  store,
  caps,
  owner: slack.owner,
  approvals,
  runner,
  bucket: new Bucket(config.uploads),
  download: (file) => downloadSlackFile(secrets.slackUserToken, file, config.uploads.max_mb * 1_048_576),
  threadFiles: (incoming) => context.threadFiles(incoming),
});
const toChannel = deliver(config.digest.channel, (channel, text, blocks) => slack.postToChannel(channel, text, blocks), (text, blocks) => slack.owner.dm(text, blocks));
let botId = "";
const home = (channel: string) =>
  homeReply({ channel: config.digest.channel, owner: config.owner.slack_user_id, botId, user: slack.user, bot: slack.app.client }, channel);
const flow = new Flow({
  search: slackSearch(slack.user, config, async () => [await slack.ownerChannel()]),
  file: slackFileReader(slack.user, config, (file, max) => downloadSlackFile(secrets.slackUserToken, file, max), async () => []),
  echo: async (incoming, text, blocks) => (await home(incoming.channel))?.(text, blocks),
  config,
  store,
  caps,
  owner: slack.owner,
  approvals,
  runner,
  upload: (incoming, convo) => uploads.propose(incoming, convo),
  read: (incoming) => context.read(incoming),
  credentials: (profiles) => (config.aws.use_my_profiles ? ownLoginProblems(profiles) : credentials.refresh(profiles)),
  postAsOwner: slack.postAsOwner,
});

const digest = new Digest({
  read: (incoming) => context.transcript(incoming, config.owner.slack_user_id),
  scan: (days) => scanTags(slack.user, store, config, days),
  activity: [
    async (date) => [await slackSent(slack.user, config, date, await slack.ownerChannel())],
    (date) => githubToday(ghCli, config, date),
  ],
  config,
  store,
  replied: (incoming) => context.repliedSince(incoming, config.owner.slack_user_id),
  dm: (text) => slack.owner.dm(text, textReport(text).blocks),
  post: (_, text) => toChannel(text, textReport(text).blocks),
});
botId = (await slack.app.client.auth.test()).user_id!;
setAgentId(botId);
const toDm: Reply = async (text, blocks) => void (await slack.owner.dm(text, blocks));
const report = (build: () => Promise<Report>, reply: Reply = toDm) => () => void build().then((r) => reply(r.text, r.blocks)).catch((err: Error) => log.error({ err: err.message }, "report"));
const started = new Date();
const writeStandup = () => flow.standup((date) => digest.standupMaterial(date));
const sendStandup = async () => {
  const { text, blocks } = await writeStandup();
  await toChannel(text, blocks);
};
const deps = {
  config,
  store,
  flow,
  uploads,
  owner: slack.owner,
  approvals,
  ownerChannel: slack.ownerChannel,
  home,
  command: (text: string, reply?: Reply) =>
    command(text, caps, flow, () => `${config.agent.name}, running since ${started.toLocaleString()} with ${secrets.claudePath}, ${Object.keys(config.projects).length} projects.`, store, report(() => digest.build().then(textReport), reply), report(() => digest.today().then(textReport), reply), (wishes) => report(() => (/^note\b/i.test(wishes ?? "") ? flow.summaryNote(() => digest.material(), wishes) : flow.summarize(() => digest.material(), wishes)), reply)(), report(writeStandup, reply)),
};
registerHandlers(slack.app, deps);
await slack.ownerChannel();
await slack.app.start();
log.info(`${config.agent.name} is running`);

/** Runs now and then every `seconds`, never overlapping. */
function every(seconds: number, name: string, job: () => Promise<unknown>): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await job();
    } catch (err) {
      log.warn({ job: name, err: (err as Error).message }, "job failed");
    } finally {
      running = false;
    }
  };
  void tick();
  setInterval(tick, seconds * 1000);
}

every(300, "catch-up", () => catchUp(slack.user, store, config.owner.slack_user_id, config.triggers.keywords, messageHandler(deps)));
every(300, "catch-up-direct", async () => catchUpDirect(slack.app.client, await slack.ownerChannel(), store, messageHandler(deps)));
every(300, "digest", () => digest.tick());
every(60, "standup", () => digest.standupTick(sendStandup));
void digest.start((incoming) => flow.receive(incoming)).catch((err: Error) => log.warn({ err: err.message }, "start summary"));
every(60, "queue", () => flow.drain());
every(86_400, "worktree-gc", () => collectWorktrees(config.defaults.worktree_root));
