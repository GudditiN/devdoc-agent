# Getting started

About 20 minutes. You will create a Slack app, fill in two files, run a check and try the agent on yourself
before anyone else can reach it. Only steps 6 and 7 use your Claude allowance.

## 1. Requirements

- macOS (the background service uses launchd; `npm start` also works on Linux).
- Node 22.13+, `git`, `gh` (`gh auth login`), `claude` signed in with your Claude plan, and `aws` if you use AWS.
- A Slack workspace where your company allows an app that reads your messages with your login.

Work from a clone outside cloud-synced folders: `npm install` adds about 500 MB.

```bash
git clone <this repository> devops-agent && cd devops-agent
npm install
```

## 2. Create the Slack app

1. <https://api.slack.com/apps> → **Create New App → From a manifest** → paste
   [slack-app-manifest.yaml](../slack-app-manifest.yaml).
2. **Basic Information → App-Level Tokens**: create one with `connections:write` (the `xapp-` token).
3. **Install App** to your workspace **as yourself**. Copy the Bot token (`xoxb-`) and User token (`xoxp-`).
4. Find your member ID: your Slack profile → ⋯ → **Copy member ID**.

## 3. Fill in the two files

```bash
mkdir -p ~/.devops-agent && chmod 700 ~/.devops-agent
cp -n config/config.example.yaml config/config.yaml
cp -n .env.example .env && chmod 600 .env
```

- `.env`: the three Slack tokens. Optional Jira login ([jira.md](jira.md)).
- `config/config.yaml`: your member ID and at least one project. Replace every `TODO`. If you have a
  different shape of setup, start from a file in [config/examples/](../config/examples/) instead.

## 4. AWS (skip if you only use GitHub or Jira)

Choose one:

- **Your own profiles** (nothing to deploy). Set `aws.use_my_profiles: true` and put your profile names under
  `environments`. The agent runs plain read-only commands itself, so Claude never sees your keys. AWS blocks
  nothing: only the agent's rules stop a secret read or write. Expired SSO logins are fine: when a question
  needs one you get the `aws sso login` command to run.
- **A read-only role** (AWS enforces it). Deploy it once per account, then use `agent-ro-*` profiles:
  ```bash
  cd infra && npm install
  npx cdk deploy --profile <source> -c region=<region> -c principal=<your IAM user or SSO role ARN>
  ```
  Add `agent-ro-*` profiles to `~/.aws/config` (see [design.md](design.md) §8). The role cannot read S3 objects
  by default; pass `-c sensitiveBuckets=a,b` to deny only those instead.

## 5. Check the setup

```bash
npm test                # fakes only, no credentials
npm run typecheck
npm run doctor          # checks every connection; changes nothing
```

`doctor` verifies config, tokens, `claude`, `git`, `gh`, `aws`, each project folder, each AWS profile and,
if enabled, Jira.

## 6. Try it without Slack

```bash
npm run dry-run -- filter "@alex qa api is down"      # would this start the agent? (free)
npm run dry-run -- filter "thanks @alex"              # should be skipped (free)
npm run dry-run -- tag "@me can you check why dev api is returning 502?"
npm run dry-run -- ask "which projects and environments do you know about?"
npm run dry-run -- ask "save a note saying this is a test"   # shows the approval, publishes nothing
```

A dry run never contacts Slack, answers every approval with no, and leaves your daily caps alone. It does run
your real Claude Code, read-only. `@me` stands for a real mention of you.

## 7. Go live with only you

```bash
npm start
```

In your DM with the app send `ping` (you get `pong`), `!status`, `!pending`, then a question. Then ask one
trusted colleague to post `@you ping` and a real question. Press **Discard** on the suggested reply: nothing
reaches them unless you press **Send as me**.

Leave `uploads.enabled: false` until the rest works: **Upload** writes to a real bucket.

## 8. Run it in the background

```bash
./scripts/install-service.sh        # a LaunchAgent; run it again after changing code
```

Logs: `~/Library/Logs/devops-agent/`. For a one-command toggle without the service, `npm run agent`
starts the agent if stopped and stops it if running (logs in `~/.devops-agent/agent.log`).

## From the terminal or Claude Code

```bash
npm run devops -- standup           # also: today, pending, summary, status
npm run devops -- ask "is shop-api dev healthy?"
```

In Claude Code opened in this folder: `/devops standup`, `/devops start`, `/devops stop`, `/devops <question>`.
Answers are printed only: nothing is posted or published.

## Next

- Everything it can do: [usage.md](usage.md) and [use-cases.md](use-cases.md)
- Every setting: [configuration.md](configuration.md)
- Tickets: [jira.md](jira.md)
- What protects you: [security.md](security.md)
