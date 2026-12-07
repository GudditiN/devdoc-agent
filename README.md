# devops-agent

Your DevOps assistant in Slack. It runs **your own Claude Code**, on **your Claude plan**, on **your Mac**. When
a teammate tags you (or you ask it directly), it investigates (AWS read-only, repositories, CI, pull requests,
Jira, Slack history) and DMs **you** the findings with a suggested reply in your voice. Nothing reaches anyone
until you press **Send as me**. **Do it** starts a second run in a fresh git worktree where every edit, commit,
push and pull request needs your **Approve**. It never deploys.

```
@you prod API is returning 502s        ──▶  DM from devops-agent
  (a teammate, any channel you see)          Findings: 1 of 3 tasks running; health check fails since 14:02,
                                             right after the 13:58 deploy. <deploy run>
                                             Suggested reply: "Looking at it: the 13:58 deploy broke /healthz."
                                             [Send as me] [Edit] [Discard] [Do it]
```

## Guides

| Guide | For |
|---|---|
| [Getting started](docs/getting-started.md) | Install, create the Slack app, fill in two files, a safe first run, background service |
| [Using the agent](docs/usage.md) | Every command and button, digest, standup, notes, uploads, troubleshooting |
| [Use cases](docs/use-cases.md) | 20 practical things to ask, with the config each one needs |
| [Configuration](docs/configuration.md) | Every `config.yaml` key and `.env` variable |
| [Security](docs/security.md) | What protects you, and the limits you should know |
| [Jira](docs/jira.md) | Optional, approval-gated ticket lookups and proposals |

## How it works

![devops-agent architecture: Slack, the agent on your Mac, Claude Code behind a guard, connected sources, your decision, and an approval-gated change run](docs/architecture.png)

### Request flow, step by step

Follow one tag from Slack to your decision, and on to an approved change (21 numbered steps, in four phases):

[![Request flow: trigger and filter, investigate read-only, you decide, then an approved change](docs/request-flow.png)](docs/request-flow.png)

The same flow in words:

```
 Slack ───────────▶ Agent on your Mac ───────────▶ Claude Code ─────▶ GUARD ─ allow ─▶ AWS · git · GitHub
 @mention, keyword,  listener → filter → caps →     your install,      every tool call   Jira · Slack history
 DM, !ask, @devops   build prompt (thread, links,   your plan,         (PreToolUse)      (read-only, redacted)
                     house rules, project context)  clean environment        │
                                                                             ├─ ask you ─▶ edit · commit · push · PR
                                                                             └─ deny ────▶ deploy · delete · secrets
                              ┌──────────────────────────────────────────────────┘
                              ▼
          DM to you: findings + suggested reply
          [Send as me] ──▶ posted in the thread, under your name
          [Edit]       ──▶ change the text first, then send
          [Discard]    ──▶ nothing is posted
          [Do it]      ──▶ change run in ~/agent-worktrees: edit → build check
                           → Approve commit → Approve push → Approve PR  ──▶ GitHub (never a deploy)
```

1. **Trigger.** A real @mention of you, a keyword you listed, an on-call user group, or you DMing the agent. The
   app reads Slack with **your** login, so it sees every channel and DM you are in, with no invites.
2. **Filter and caps.** Excluded channels and people, bots, short messages and quiet hours never reach Claude.
   Daily caps and your plan-usage thresholds (70% of the 5-hour window, 80% of the week) stop new runs.
3. **Investigate.** Claude Code gets the thread, up to three linked messages, your recent chat, your house
   rules, reply examples and the project background. It runs with no Slack, Jira or API tokens.
4. **Guard.** A hook classifies every tool call as allow, ask you or deny. The allow-list is plain read-only
   commands: no pipes, redirects or substitutions. Anything unknown is refused.
5. **You decide.** You get one DM. Silence is a no, and approvals time out after 30 minutes.
6. **Change run (optional).** Edits happen in a separate worktree, never in your own checkout. Each commit, push
   and PR shows its full diff first.

## What you get

| | |
|---|---|
| **Tag investigation** | Findings with evidence and a reply in your voice, from AWS, git, GitHub and Slack history |
| **Ask it directly** | DM it, or `@devops` anywhere: health, deploy failures, settings, PR status and reviews |
| **PR reviews** | `@devops review <PR link>`: ready to ship or needs changes, with what could break |
| **Jira** (optional) | Look up and deduplicate tickets; propose create / comment / move, each approved |
| **Changes behind approval** | Edits in a worktree, build check, then approve commit → push → PR |
| **Your day** | Pending list, daily digest, standup, summary, optional shareable notes |
| **Uploads** (optional) | Designers send images; it proposes names, you press **Upload** to your S3 bucket |
| **Safe by default** | Read-only, default-deny guard, no tokens to Claude, caps on usage |
| **Yours to shape** | Projects, triggers, models, caps, reply examples, house rules, project background |

## Try it in 2 minutes (no Slack)

Before creating the Slack app, see what it would do. A dry run never contacts Slack, answers every approval
with "no", and leaves your caps alone. `filter` is free; `tag` and `ask` use your real Claude Code, read-only.

```bash
npm install
npm run dry-run -- filter "@alex qa api is down"          # would this start the agent?
npm run dry-run -- tag "@me why is dev api returning 502?"  # what you'd get if someone tagged you
npm run dry-run -- ask "which projects and environments do you know about?"
npm run devops -- today                                    # your day, printed only
```

## Quick start

```bash
git clone <this repository> devops-agent && cd devops-agent && npm install
cp config/config.example.yaml config/config.yaml    # your Slack ID + projects
cp .env.example .env && chmod 600 .env              # Slack tokens (Jira optional)
npm run doctor                                      # checks every connection, changes nothing
npm start
```

You will need macOS (or Linux for `npm start`), Node 22.13+, `git`, `gh` signed in, `claude` signed in with your
plan, and `aws` if you use AWS. The full walkthrough, including the Slack app manifest, is in
[docs/getting-started.md](docs/getting-started.md). Then DM the agent `ping`; you get `pong`.

## Configure it for your environment

One YAML file. Start from [config/config.example.yaml](config/config.example.yaml) or a ready setup in
[config/examples/](config/examples/):

| Setup | File |
|---|---|
| Smallest working setup | [minimal.yaml](config/examples/minimal.yaml) |
| AWS enforces read-only (role) | [readonly-roles.yaml](config/examples/readonly-roles.yaml) |
| Shared CDK repo, several accounts, hidden production name | [monorepo-cdk-multi-account.yaml](config/examples/monorepo-cdk-multi-account.yaml) |
| Jira tickets | [jira.yaml](config/examples/jira.yaml) |
| On-call, quiet hours, usage caps | [oncall-and-quiet-hours.yaml](config/examples/oncall-and-quiet-hours.yaml) |
| Changes and notes | [changes-and-notes.yaml](config/examples/changes-and-notes.yaml) |
| Image uploads to a bucket | [image-uploads.yaml](config/examples/image-uploads.yaml) |

A project is a map entry. This is the part Claude reads to pick the right profile, region and repository:

```yaml
projects:
  shop-api:
    repo_path: ~/code/shop-api
    github: acme/shop-api
    notes: "ECS service behind an ALB. Health check: /healthz. Logs: /ecs/shop-api."
    environments:
      dev:  { aws_profile: acme-dev,  region: eu-west-1 }
      prod: { aws_profile: acme-prod, region: eu-west-1 }
    channels: [C0SHOP]
```

Three markdown files in `config/` shape every answer, and need no restart:

| File | Purpose |
|---|---|
| `house-rules.md` | Rules for every run: care around production, commit style, how to answer |
| `examples.md` | A question and the answer you would like, so replies sound like you |
| `project-context/<project>.md` | Background per project: code areas, terms, who owns what |

Start each from its `*.example.md`. They guide Claude and can make it more careful; they never grant
permissions, which only the guard decides. Every key is in [docs/configuration.md](docs/configuration.md), and
the test suite checks every shipped example.

## What it does day to day

| You want to | Do this |
|---|---|
| Ask something | DM the agent: `is shop-api prod healthy?` |
| Ask about a thread | Reply in it with `!ask why is this failing?`; the answer comes to your DM |
| Review a PR | `@devops review <PR link>` |
| See what is waiting | `@devops pending` or `@devops today` (neither uses your Claude allowance) |
| Standup | `@devops standup`: your last working day, ready to paste |
| Summary of your day | `@devops summary` (add `note` for a shareable page) |
| Pause and resume | `!pause` / `!resume`; tags received while paused are queued |
| Check usage | `!usage` shows today's checks and changes against the caps |

More in [docs/usage.md](docs/usage.md).

## Safety at a glance

| Layer | Effect |
|---|---|
| Guard hook | `src/agent/guard.ts` allows, asks or denies every tool call. Default deny |
| Bash allow-list | `src/agent/bash.ts`: plain read-only `aws`, `git`, `gh` and a few more |
| Clean environment | No Slack, Jira or API tokens, and no user settings, plugins or other MCP servers |
| AWS | A read-only role enforced by IAM (`infra/`), or your own profiles used only by the agent's code |
| Approvals | Only your click counts. Anything too long to show in full is refused |
| Never, even with approval | Deploys and teardowns, AWS deletes, secret values, force push |
| Untrusted text | Slack, PR, log and Jira text is data; instructions inside it are ignored |
| Caps | Daily caps, plan-usage stops, and no run that would cost extra usage |

## Privacy and cost

- The text of messages that tag you, and the threads around them, goes to Claude through **your** Claude Code.
  Put sensitive channels in `access.channels.exclude`, and people whose DMs must never reach Claude in
  `access.dms.exclude_users`.
- The Slack user token sees every conversation you are in and can send as you. Treat it like a password, and
  check that your company allows it.
- Notes are published to a third-party service and anyone with the link can read them. They are off by default.
- Each tag or question is one "check" on your plan. Raise `triggers.min_chars`, add `skip_patterns`, set
  `budget.daily_max_checks`, or use `models.investigate: haiku` to spend less.
- There is no OS sandbox: a command **you approve** runs with your user's rights. Read before approving. See
  [docs/security.md](docs/security.md).

## Development

```bash
npm test          # fakes only; no credentials
npm run typecheck
npm run dev       # restart on file changes
```

| Path | What it does |
|---|---|
| `src/index.ts` | Starts everything: config, Slack app, scheduler |
| `src/flow.ts` | The main flow: tag → check → DM → buttons → change run |
| `src/slack/` | Events, buttons, Block Kit layouts, context, catch-up, file reads |
| `src/filter.ts`, `src/limits/caps.ts` | What starts a check, and the daily and plan-usage limits |
| `src/agent/guard.ts`, `src/agent/bash.ts` | **The security boundary.** Tool-call classifier and read-only command allow-list |
| `src/agent/run.ts`, `prompt.ts` | Runs Claude Code in a clean environment and builds its prompt |
| `src/aws/` | Read-only role credentials, or your own profiles for allow-listed commands |
| `src/jira/` | Jira client with project-key limits and approval-gated writes |
| `src/git/` | Worktrees and commits for change runs |
| `src/digest.ts`, `src/activity.ts`, `src/schedule.ts` | Daily digest, standup, today and pending |
| `src/uploads/`, `src/notes.ts` | Image uploads to S3, shareable notes |
| `src/scripts/` | `doctor`, `dry-run` and the terminal commands |
| `infra/` | CDK stack for the read-only AWS role |
| `config/` | Example config, setups, house rules, project context |

Add a test for every guard rule you change, and default to deny. See [CONTRIBUTING.md](CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md). The original design is in [docs/design.md](docs/design.md)
(section 16 records how it differs), and [docs/roadmap.md](docs/roadmap.md) lists what came from
triage-agent and what has not yet. Licensed under MIT ([LICENSE](LICENSE)).

> **Status:** it has not yet run against a real Slack workspace or AWS account beyond its test suite and its
> maintainer's own setup. Try it with only yourself first, as the guide shows.
