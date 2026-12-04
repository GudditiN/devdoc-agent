# devops-agent

When someone tags you in Slack, this runs your installed Claude Code on your Claude plan, investigates
(AWS read-only, repos, CI, PRs) and DMs you findings plus a suggested reply. Nothing is posted until you
press **Send as me**. **Do it** starts a second run in a fresh git worktree, where every change needs your
**Approve**. It runs on macOS and needs a Claude Pro or Max plan; no API key.

## What it does

| | |
|---|---|
| **When you're tagged** | Investigates and sends you findings with a suggested reply |
| **When you ask** | Answers questions about code, pull requests, CI, AWS and Slack history |
| **When a change is needed** | Edits on a feature branch, then asks before commit, push and pull request |
| **Every day** | Lists what's waiting on you, writes your standup and summary, flags stuck pull requests |

It works only while your Mac is awake and the agent is running. It never deploys.

## Architecture

![Slack to the agent on your Mac, to Claude Code, through a safety guard to the connected sources, then a private reply, your approval and the action](docs/architecture.png)

| Part | What it does | Code |
|---|---|---|
| **Slack** | Where tags, direct messages and commands come from, and where replies arrive | `src/slack/` |
| **Agent on your Mac** | Receives and filters messages, queues them, applies limits, remembers context in a local database | `src/index.ts`, `src/filter.ts`, `src/flow.ts`, `src/db.ts` |
| **Claude Code** | Your installed Claude Code, on your plan: investigates, drafts and edits | `src/agent/run.ts`, `src/agent/prompt.ts` |
| **Safety guard** | Checks every tool call and allows it, asks you, or denies it | `src/agent/guard.ts`, `src/agent/bash.ts` |
| **Connected sources** | Your repositories, GitHub, AWS (read-only), Slack search and documents, shared notes (optional) | `src/aws/`, `src/notes.ts` |
| **Private reply** | Findings and a suggested reply that only you see | `src/slack/blocks.ts`, `src/slack/report.ts` |
| **Your approval** | Buttons in your direct message. No answer means no | `src/slack/approvals.ts` |
| **Action** | Posts your reply in Slack, or commits, pushes and opens a pull request on GitHub | `src/flow.ts`, `src/git/commit.ts` |

### How a request flows

1. Someone tags you, or you message the agent. A catch-up picks up anything missed while your Mac slept.
2. A filter drops chatter, bots, excluded channels and repeats without using Claude.
3. Claude investigates read-only. It can't change anything at this stage, and the guard checks each step.
4. You get the findings privately. Choose **Send as me**, **Edit**, **Discard** or **Do it**.
5. For a change, it works in a separate copy of the repository and asks you before each step that leaves your Mac.

### Connected tools (MCP)

| Tool | Used for |
|---|---|
| Slack (built in) | Searching history and reading text attachments, only for your own questions |
| AWS (built in) | Read-only commands, when you use your own AWS profiles |
| Notes ([devdoc](https://devdoc.is-a.dev/), optional) | Publishing summaries and write-ups. Anyone with a link can read it |

No other MCP servers are loaded, including those set up in your own Claude Code. Adding one needs a code
change with a guard rule.

### Make it yours

| File | Controls |
|---|---|
| `config/config.yaml` | Projects, environments, schedules, models and limits |
| `config/examples.md` | How it should reply |
| `config/project-context/<project>.md` | What it should know about a project |
| `.env` | Slack tokens |

## Setup

1. **Tools.** macOS, Node 22.13+, `git`, `aws`, `gh` (`brew install gh && gh auth login`) and
   [Claude Code](https://claude.com/claude-code), signed in with your Claude plan.
2. **Get it.**
   ```bash
   git clone <this repository> devops-agent && cd devops-agent
   npm install
   ```
3. **Slack.** Create an app from [slack-app-manifest.yaml](slack-app-manifest.yaml), add an app-level token
   with `connections:write`, and install it as yourself. Check your company allows an app that reads your messages.
4. **Settings.** Your copies are never committed.
   ```bash
   cp -n config/config.example.yaml config/config.yaml        # fill every TODO
   cp -n .env.example .env && chmod 600 .env                  # Slack tokens; check CLAUDE_PATH with `which claude`
   cp -n config/examples.example.md config/examples.md        # optional: how it should reply
   ```
5. **AWS.** Choose one.
   - **Read-only role** (recommended, AWS enforces it): deploy it once per account, then add `agent-ro-*`
     profiles to `~/.aws/config` that assume the role from your own profile.
     ```bash
     cd infra && npm install
     npx cdk deploy --profile <source> -c region=<region> -c principal=<your IAM user or SSO role ARN>
     ```
     By default the role cannot read any S3 object; pass `-c sensitiveBuckets=a,b` to deny only those instead.
   - **Your own profiles** (nothing to deploy): set `aws.use_my_profiles: true` and put your profile names in
     the project map. The agent runs plain read-only commands itself, so Claude never sees your keys, but AWS
     blocks nothing: only the agent's rules stop a secret read or a write.
6. **Check and run.**
   ```bash
   npm run doctor    # checks every connection, changes nothing
   npm run agent     # starts it; run again to stop
   ```
   Have a colleague post `@you ping`: you get a `pong` DM.

## Test it yourself first

Go in this order. Only steps 3 and 4 use your Claude allowance.

1. **Code.** `npm test` and `npm run typecheck` use fakes and need no credentials.
2. **Connections and triggers.** Nothing is changed:
   ```bash
   npm run doctor
   npm run dry-run -- filter "@sam qa api is down"     # would this start the agent?
   npm run dry-run -- filter "thanks @sam"
   ```
3. **A tag, from your terminal.** `@me` stands for a real mention of you:
   ```bash
   npm run dry-run -- tag "@me can you check why myapp dev api is returning 502?"
   ```
4. **Your own request:**
   ```bash
   npm run dry-run -- ask "which projects and environments do you know about?"
   npm run dry-run -- ask "save a note saying this is a test"      # shows the approval, publishes nothing
   ```

A dry run never contacts Slack, answers every approval with no, and leaves your daily caps alone. It does
run your real Claude Code, with read-only access to your repositories and `agent-ro-*` roles.

5. **Live, with only you.** Run `npm start`, then in your DM with **devops-agent** send `ping`, `!status`,
   `!pending` and a question. To try a thread command, post in a private channel that only you are in, reply
   `!ask summarise this`, and later `!note this is a test` (press **Deny** to publish nothing).
6. **Live tag.** Ask one trusted colleague to post `@you ping`, then a real question. Check the suggested
   reply and press **Discard**: nothing reaches them unless you press **Send as me**.

Leave `uploads.enabled: false` until the rest works; **Upload** writes to the production bucket.

## From the terminal or Claude Code

```bash
npm run devops -- standup                      # also: today, pending, summary, status
npm run devops -- ask "is myapp dev healthy?"
```
In Claude Code opened in this folder: `/devops standup`, `/devops start`, `/devops stop`, `/devops <question>`.
Answers are printed only: nothing is posted or published. `standup`, `summary` and `ask` use one daily check.

## Start and stop with one command

```bash
npm run agent
```

It starts the agent if it is stopped and stops it if it is running. It runs in the background, so you can close the terminal. It does not start by itself after a restart.

From any folder: `<path to this project>/scripts/devops.command`

Logs are in `~/.devops-agent/agent.log`.

## How to use

Keep the agent running (`npm run agent`, or `npm start` in a terminal). It only works while your Mac is awake.
Restart it after changing the config.

### Where you talk to it

| You want to | Do this | You get |
|---|---|---|
| Ask something | DM **devops-agent**: `is myapp prod healthy?` | The answer in that DM |
| Ask about a thread | Reply in the thread: `!ask why is this failing?` | The answer in your DM |
| Save a note about a thread | Reply in the thread: `!note summarise the issue and next steps` | An approval, then the note link |
| Save a note without posting in the thread | DM: `save a note about <message link>` | The same |
| Get your day's summary as a note | `@devops summary note` (add `keep forever` or `7d` if you like) | An approval with the full text, then the link. With `notes.summary_without_approval: true`, the link straight away |
| Any other way of asking about your day | `@devops what happened today?`, `@devops give me today's recap` | A summary written fresh from what has happened so far |
| Read a note | DM: `read https://devdoc.is-a.dev/v/<id> and list the open items` | The answer in your DM |
| Is a PR merged? | `@devops is this merged <PR link>` | One or two sentences |
| Review a PR | `@devops review <PR link>` | ✅ ready to ship or ⚠️ needs changes, with what could break. **Do it** makes the fix on a new branch and opens a PR into that PR's branch, asking you before each step |
| Check CI, a PR or an issue | DM: `why did the last myapp deploy fail?` | The answer in your DM |
| Summary of your day | `@devops summary` (uses one check) | Waiting on you, asked and answered (with your reply), your work, what else happened, follow-ups |
| See today | `@devops today` anywhere, or DM `today` | Today's tags (✅ handled, ⏳ open), what you wrote in Slack, your PRs and commits, reviews waiting, your PRs stuck over a day |
| See what's waiting on you | `@devops pending` anywhere, or DM `pending` | The pending list |

`@devops` (or the earlier `@devdoc-agent`) works for everything: `@devops note …`, `@devops why is qa down?` (the same as `!ask`),
`@devops status`, `pause`, `resume`. Only your own messages count, and the app doesn't need adding to the
channel (if Slack offers to invite it, you can ignore that). `today` and `pending` use no Claude allowance.

`@devops`, `!ask` and `!note` messages are visible to everyone in that conversation; the answers are not. The agent reads
up to three message links per request and remembers your last six exchanges (`!reset` forgets them).
For your own questions it can also read text documents attached in Slack (`.md`, `.txt`, logs, JSON, YAML; env and key files never, logins redacted), search your Slack history, and tells you when something posted there differs from what's configured. AWS answers need setup step 5.

### When someone tags you

Nothing needs to be added to any channel: the app reads with **your** Slack login, so it sees every channel,
group and DM you are in. It starts on a real @mention of you and on the names in `triggers.keywords` (for
example `sam` or `@sam` typed as text). Your own messages (apart from `!ask` and `!note`), bots and
excluded channels are ignored.

You get a DM with the findings and a suggested reply:

| Button | What happens |
|---|---|
| **Send as me** | Posts the suggested reply under your name, in the thread (in a DM, in the conversation) |
| **Edit** | Change the reply first, then send it |
| **Discard** | Nothing is posted |
| **Do it** | Shown when there is a proposed change: starts a run that makes it |

While a change runs, each edit, commit, push, PR or note arrives as **Approve** / **Deny**. Read the detail
before approving, especially when marked **PROD** or **destructive**. No click within 30 minutes means no.
The agent never deploys.

To test the connection, ask a colleague to post `@you ping`, or DM the agent `ping`: you get `pong`.

### Notes

Notes are published to [devdoc](https://devdoc.is-a.dev/). **Anyone with the link can read them**, so check
the text in the approval first. They expire after 30 days unless you ask for something else
(`notes.default_expiry`). You can also ask it to update a note, add a comment or unpublish it.

#### Your own agent channel

Set `digest.channel` to a private channel that only you are in. `@devops today`, `pending`, `status` and
questions typed there are answered in that channel, and the scheduled summary goes there too. Invite the bot
(`/invite @devops-agent`) to have replies come from it; otherwise they appear under your name. Approvals and
buttons always arrive in your DM. If anyone else joins the channel, command replies go back to your DM, but
the scheduled summary is still posted there.

### When you start it each day

With `digest.on_start: true`, the first start of the day sends what is waiting for you, and drafts a suggested
reply for up to `digest.draft_on_start` waiting messages that never had one (one check each). Drafts arrive in
your DM; nothing is sent until you press **Send as me**.

### Standup

With `standup.enabled: true` you get a short update about your last working day (Friday on a Monday): what you
did, what you're doing today and any blockers, in a block you can copy. It arrives from `standup.time` on, or
when you first start the agent after that, and uses one check. Ask for it any time with `@devops standup`.

### Daily pending summary

At `digest.time` on `digest.days` you get a list of:

- tags and requests from the last `digest.lookback_days` days that you haven't answered
- proposed changes you haven't started
- uploads waiting for you

```yaml
digest:
  enabled: true
  time: "18:00"
  days: [Mon, Tue, Wed, Thu, Fri]
  channel: ""          # empty = DM with the agent; or your self-DM or a channel ID, posted as you
  lookback_days: 7
```

If you set `channel`, its members see who is waiting on you and part of their message. The list covers
messages the agent saw while running or found when catching up. A reply in the thread (or later in a DM)
counts as answered; an emoji reaction, `!ask` and `!note` don't. **Send as me** and **Discard** also clear
an item. If the Mac was asleep at that time, the summary is sent when it wakes the same day. It uses no
Claude usage.

### Image uploads (optional)

Fill in the `uploads` section and set `enabled: true` (the Slack app needs the
`files:read` user scope). Then:

1. A listed uploader sends you images by DM, or tags you with them.
2. The agent proposes clean file names and a folder, and DMs you the plan.
3. Press **Upload**, **Edit names** or **Discard**. A file that would replace an existing one is marked.
4. After uploading with your `uploads.aws_profile` it warms the CDN and drafts a reply with the links, which you
   send with **Send as me**.

### Commands (in your DM with the agent)

| Command | Effect |
|---|---|
| `!today` | What came in today and what is still open |
| `!pending` | What is waiting for you |
| `!pause` / `!resume` | Stop and restart; tags received while paused are queued |
| `!status` | Whether it's running, and usage |
| `!usage` | Today's checks and changes against the daily caps |
| `!reset` | Forget your recent chat |
| `!help` | Short help |

### If something doesn't work

| Symptom | Check |
|---|---|
| No reaction at all | Is the agent running? `ping` it, then run `npm run doctor` |
| `AWS access problems` | The `agent-ro-*` profile is missing or its source login expired |
| `Daily check limit reached` | Raise the cap under `budget`, or wait until tomorrow |
| A tag was ignored | Excluded channel, too short (`triggers.min_chars`) or matched `triggers.skip_patterns` |
| Nothing during certain hours | `triggers.quiet_hours` queues tags until the window ends |

## Making changes

With `changes.auto_edit: true`:

1. Ask in your DM, for example "add FOO=1 to myapp backend, dev and prod". For someone else's tag, press *Do it*.
2. It edits a separate copy of the repository under `~/agent-worktrees`, not your own folder.
3. It runs `npm run build` when that is a plain `tsc`. If the build fails, it stops and shows the error.
4. It asks **Can I commit this as you?** with the message and the full diff. Approve and it commits under your git identity.
5. It asks **Push the branch?** and, once pushed, **Open a pull request?** Deny either to stop there. It never deploys.

Edits to files that a build or hook runs (such as `package.json`, `tsconfig.json` or shell scripts) are still asked one by one.

## Reply examples

Put examples of how you want it to answer in `config/examples.md` (start from `config/examples.example.md`). Write them as a question and the answer you'd like. They are read on every message, so no restart is needed after editing. They shape wording only and can't give the agent new permissions. Standup and summary don't use them. Keep secrets out; the file is limited to 8000 characters.

## Project background

Write what the agent should know about a project in `config/project-context/<project>.md` (start from `config/project-context.example.md`): code areas, terms, who owns what. It is read only when a question is about that project. No restart is needed to edit a file; restart once after adding a new one. No secrets.

## Message format

Everything the agent sends you in Slack has one layout: a title with an icon, the content, and a closing note under a line when there is something to add. Short "working on it" replies stay one line. Replies sent **as you** to other people are plain text, with no layout.

## Models and limits

Set in `config/config.yaml`, then restart the agent.

| Setting | Controls |
|---|---|
| `models.investigate` | Questions and tags: `default`, `haiku` or `sonnet` |
| `models.change` | Changes you approve |
| `models.writing` | Standup and summary |
| `budget.daily_max_checks`, `daily_max_changes` | Runs per day. Leave out for no daily cap |
| `budget.stop_at_5h_percent`, `stop_at_week_percent` | No new runs once your Claude plan usage reaches this (70 and 80) |
| `budget.max_turns_check`, `max_turns_change`, `max_turns_writing` | How long one run may go on |

`default` is the model set in your own Claude Code when that is Haiku or Sonnet, otherwise Sonnet: Opus is never used. Plan usage is what Claude Code reports during the agent's own runs, so your other Claude use shows up at its next run. If a run would count as paid extra usage, it is stopped. Standup and summary never get tools, whatever you set. A misspelled model or `models` key stops the agent at startup.

## What protects you

| Layer | Effect |
|---|---|
| IAM `AgentReadOnly` (role setup only) | No AWS writes, secret values or customer data |
| AWS keys | Claude only ever sees temporary credentials for that role; with your own profiles it sees no keys at all and only gets the output of read-only commands |
| `PreToolUse` hook | Every tool call is classified: allow, ask you, or deny. The automatic check cannot change anything |
| Clean environment | No Slack tokens or API key; no user or repo settings, plugins or other MCP servers |
| Approvals | Only your click counts; silence for 30 minutes is a no |
| Never, even with approval | Deploys and teardowns (`cdk`, `terraform`, `sam`, deploy scripts), AWS deletes, secret values, force push |
| Values | Declared format comes from infra code and docs, real values from read-only AWS; GitHub variables and secrets are never read. Ordinary settings written in code are answered with the value. Anything secret gets only "it's added, please check it" and a link. Env and `.tfvars` files are never read or written (names only), diffs show them as binary, AWS environment values are left out, and secret-looking assignments are redacted |
| Infrastructure edits | Marked **destructive** when they remove a resource, turn off deletion protection, auto-delete data, open public access or grant wide permissions |
| Caps | Daily run caps, and no new runs past your plan usage stops |

Limits to know: there is no OS sandbox, so a command **you approve** runs with your Mac user's rights
(including `cdk diff`, which runs repository code). Read it before approving. Secret redaction is a
pattern match, not a guarantee. Notes published to devdoc are readable by anyone with the link.

## Development

`npm test` and `npm run typecheck`. Tests use fakes and need no credentials.
