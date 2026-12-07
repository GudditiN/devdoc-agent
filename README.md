# devops-agent

A DevOps assistant that lives in your Slack. When someone tags you, it runs **your own Claude Code** on **your
Claude plan**, investigates (AWS read-only, repositories, CI, pull requests, Jira) and DMs **you** the findings
plus a suggested reply. Nothing is posted until you press **Send as me**. **Do it** starts a second run in a fresh
git worktree where every edit, commit, push and PR needs your **Approve**. It never deploys.

```
@you prod API is returning 502s        ──▶  DM from devops-agent
  (a teammate, any channel you see)          Findings: 1 of 3 tasks running; health check fails since 14:02,
                                             right after the 13:58 deploy. <deploy run>
                                             Suggested reply: "Looking at it: the 13:58 deploy broke /healthz."
                                             [Send as me] [Edit] [Discard] [Do it]
```

## What you get

| | |
|---|---|
| **Tag investigation** | Findings with evidence and a reply in your voice, from AWS, git, GitHub, Slack history |
| **Ask it directly** | DM it, or `@devops` anywhere: health, deploy failures, settings, PR status and reviews |
| **Jira** (optional) | Look up and deduplicate tickets; propose create / comment / move, each approved |
| **Changes behind approval** | Edits in a worktree, build check, then approve commit → push → PR |
| **Your day** | Pending list, daily digest, standup, summary, optional shareable notes |
| **Safe by default** | Read-only, default-deny guard, no tokens to Claude, caps on usage ([security](docs/security.md)) |
| **Yours to shape** | Projects, triggers, models, caps, reply examples, house rules, project background |

## Quick start

```bash
git clone <this repository> devops-agent && cd devops-agent && npm install
cp config/config.example.yaml config/config.yaml    # your Slack ID + projects
cp .env.example .env && chmod 600 .env              # Slack tokens (Jira optional)
npm run doctor                                      # checks every connection, changes nothing
npm start
```

The full walkthrough, including creating the Slack app and trying it safely first, is in
[docs/getting-started.md](docs/getting-started.md).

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

Also in `config/`: `examples.example.md` (how you want it to answer), `house-rules.example.md` (rules for every run)
and `project-context.example.md` (background per project). Every key is explained in
[docs/configuration.md](docs/configuration.md). Every shipped example is checked by the test suite.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, Slack app, config, safe first run, background service |
| [Using the agent](docs/usage.md) | Commands, buttons, digest, standup, uploads, troubleshooting |
| [Use cases](docs/use-cases.md) | 20 practical things to ask, with the config each needs |
| [Configuration](docs/configuration.md) | Every setting and `.env` variable |
| [Jira](docs/jira.md) | Setup, tools, safety |
| [Security](docs/security.md) | What protects you, and the limits |
| [Roadmap](docs/roadmap.md) | What came from triage-agent and what hasn't yet |
| [Design](docs/design.md) | The original design; section 16 records how it differs |

## Development

```bash
npm test          # fakes only; no credentials
npm run typecheck
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md). Licensed under MIT
([LICENSE](LICENSE)). Status: it has not yet run against a real Slack workspace or AWS account beyond its test
suite and its maintainer's own setup; try it with only yourself first, as the guide shows.
