# Using the agent

Every way to talk to it, what you get back, and how the daily features work. New here? Start with [getting-started.md](getting-started.md).

## How to use

Keep the agent running (`npm start`, or the login service from step 6). It only works while your Mac is awake.
Restart it after changing the config.

## Where you talk to it

| You want to | Do this | You get |
|---|---|---|
| Ask something | DM **devops-agent**: `is shop-api prod healthy?` | The answer in that DM |
| Ask about a thread | Reply in the thread: `!ask why is this failing?` | The answer in your DM |
| Save a note about a thread | Reply in the thread: `!note summarise the issue and next steps` | An approval, then the note link |
| Save a note without posting in the thread | DM: `save a note about <message link>` | The same |
| Get your day's summary as a note | `@devops summary note` (add `keep forever` or `7d` if you like) | An approval with the full text, then the link. With `notes.summary_without_approval: true`, the link straight away |
| Any other way of asking about your day | `@devops what happened today?`, `@devops give me today's recap` | A summary written fresh from what has happened so far |
| Read a note | DM: `read <note link> and list the open items` | The answer in your DM |
| Is a PR merged? | `@devops is this merged <PR link>` | One or two sentences |
| Review a PR | `@devops review <PR link>` | ✅ ready to ship or ⚠️ needs changes, with what could break. **Do it** makes the fix on a new branch and opens a PR into that PR's branch, asking you before each step |
| Check CI, a PR or an issue | DM: `why did the last shop-api deploy fail?` | The answer in your DM |
| Summary of your day | `@devops summary` (uses one check) | Waiting on you, asked and answered (with your reply), your work, what else happened, follow-ups |
| See today | `@devops today` anywhere, or DM `today` | Today's tags (✅ handled, ⏳ open), what you wrote in Slack, your PRs and commits, reviews waiting, your PRs stuck over a day |
| See what's waiting on you | `@devops pending` anywhere, or DM `pending` | The pending list |

`@devops` works for everything: `@devops note …`, `@devops why is qa down?` (the same as `!ask`),
`@devops status`, `pause`, `resume`. Only your own messages count, and the app doesn't need adding to the
channel (if Slack offers to invite it, you can ignore that). `today` and `pending` use no Claude allowance.

`@devops`, `!ask` and `!note` messages are visible to everyone in that conversation; the answers are not. The agent reads
up to three message links per request and remembers your last six exchanges (`!reset` forgets them).
For your own questions it can also read text documents attached in Slack (`.md`, `.txt`, logs, JSON, YAML; env and key files never, logins redacted), search your Slack history, and tells you when something posted there differs from what's configured. AWS answers need the roles from setup step 4.

### When someone tags you

Nothing needs to be added to any channel: the app reads with **your** Slack login, so it sees every channel,
group and DM you are in. It starts on a real @mention of you and on the names in `triggers.keywords` (for
example `alex` or `@alex` typed as text). Your own messages (apart from `!ask` and `!note`), bots and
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

Notes (`notes.enabled: true`) are published through a devdoc-style MCP server (default <https://devdoc.is-a.dev/>). **Anyone with the link can read them**, so check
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

### Image uploads

Set the Slack member IDs in `uploads.requesters` and `uploads.enabled: true` (the Slack app needs the
`files:read` user scope). Then:

1. A listed uploader sends you images by DM, or tags you with them.
2. The agent proposes clean file names and a folder, and DMs you the plan.
3. Press **Upload**, **Edit names** or **Discard**. A file that would replace an existing one is marked.
4. After uploading with your `your upload` profile it warms the CDN and drafts a reply with the links, which you
   send with **Send as me**.

This replaces copying files to the bucket by hand.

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
| Login service problems | Logs are in `~/Library/Logs/devops-agent/` |

## Making changes

With `changes.auto_edit: true`:

1. Ask in your DM, for example "add FOO=1 to shop-api backend, dev and prod". For someone else's tag, press *Do it*.
2. It edits a separate copy of the repository under `~/agent-worktrees`, not your own folder.
3. It runs `npm run build` when that is a plain `tsc`. If the build fails, it stops and shows the error.
4. It asks **Can I commit this as you?** with the message and the full diff. Approve and it commits under your git identity.
5. It asks **Push the branch?** and, once pushed, **Open a pull request?** Deny either to stop there. It never deploys.

Edits to files that a build or hook runs (such as `package.json`, `tsconfig.json` or shell scripts) are still asked one by one.

## House rules

Rules the agent follows on every run, for every project: coding habits, commit style, care around production, how to answer. Edit `config/house-rules.md` (start from `config/house-rules.example.md`). Changes count from the next run. They guide Claude and can make it more careful; they never grant permissions, which only the guard decides. This is not model training: the text is sent with each run, so keep it short.

| Put it in | When |
|---|---|
| `config/house-rules.md` | It applies everywhere |
| `config/project-context/<project>.md` | It is about one project |
| `config/examples.md` | It shows how a reply should look |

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

## What protects you (summary: see [security.md](security.md))

| Layer | Effect |
|---|---|
| IAM `AgentReadOnly` (role setup only) | No AWS writes, secret values or customer data |
| AWS keys | Claude only ever sees temporary credentials for that role; with your own profiles it sees no keys at all and only gets the output of read-only commands |
| `PreToolUse` hook | Every tool call is classified: allow, ask you, or deny. The automatic check cannot change anything |
