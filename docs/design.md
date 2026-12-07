> This is the original design document. It was written for the first maintainer's setup, so examples use made-up project names. Section 16 records where the built system differs from the earlier sections. For using the agent, start with the [README](../README.md).

# DevOps Slack Agent — Build Plan

A Slack bot that runs on my Mac and uses my **Claude Pro plan** with **no extra cost**.
**When anyone @mentions the owner (or DMs me) in any channel I'm in, Claude Code (default model) checks it automatically using my Slack user access. It investigates (AWS, repo, CI, PRs) and DMs me what it found plus a suggested reply.** I decide whether to send it.
Every commit and PR goes out under **my name**. Every edit, delete or push waits for **my approval** in Slack.

---

## 1. Constraints (non-negotiable)

| # | Constraint | How it's enforced |
|---|---|---|
| C1 | Zero cost beyond the Pro plan ($20 + GST) | Signed in with my Pro plan, Agent SDK runs **draw from my normal Pro limits** (same session/weekly limits as VS Code). Pro has no separate SDK credit (per Anthropic's Oct 2026 update). No `ANTHROPIC_API_KEY` anywhere. `forceLoginMethod: claudeai`. **Usage credits OFF** ($0), so hitting a limit pauses, never charges. The bot enforces daily run caps so it doesn't eat my coding budget |
| C2 | No GitHub Actions | CI failures and PR reviews run **on request** from Slack, through the local `gh` CLI |
| C3 | Commits/PRs in my name only | My local `git config` and `gh auth`. `includeCoAuthoredBy: false`, empty `attribution` |
| C4 | Never read secret values | IAM explicit deny (hard). Claude may only `list`/`describe` secrets and answers with a console **link** |
| C5 | Approval before any change | The SDK `canUseTool` hook sends Slack Approve/Deny buttons for every Edit/Write/delete/commit/push/PR. If no answer comes, the action is denied after a timeout |
| C6 | No deploys by the agent | `cdk deploy` is denied in settings, and the agent's IAM role has no write permissions |
| C7 | Minimal ops | One Node process on the Mac (a LaunchAgent) using Socket Mode. No servers, no public URL |
| C10 | Trigger = someone tags **@Alex** | The app listens with **my user token** (user-scoped events) across every channel, private channel, group DM and DM I'm in. Only messages containing `<@ALEX_ID>` (or DMs to me / my user groups, if enabled) start a run. No bot invite to channels needed |
| C8 | One flow, default model | Every qualifying message goes to Claude Code with **no model override** (uses the Claude Code default). No intent router or per-intent models; Claude decides what to check |
| C9 | Nothing auto-posted | Claude's output is always a **DM to me**: findings + suggested reply + [Send as me] [Edit] [Discard]. It never replies in the channel by itself |

---

## 2. Architecture

```
Message in ANY channel / private channel / group DM / DM I'm in (user-scoped events, my xoxp token)
   │
   ▼
Socket Mode WebSocket  ──►  devops-agent (Node, LaunchAgent on Mac)
                              │
                              ├─ 1. filter (code, $0):
                              │     text contains <@ALEX_ID>?  (or DM to me / <!subteam^MY_GROUP>, if enabled)
                              │     not sent by me, not a bot, channel not excluded,
                              │     not "thanks"/emoji, not already handled (dedupe by ts)
                              │        └─ no → ignore (message never leaves the Mac)
                              │     yes → fetch thread context with my user token (conversations.replies)
                              │
                              ├─ 2. Claude Code (Agent SDK, DEFAULT model, my existing install)
                              │     prompt = message + thread context + project map (config.yaml)
                              │     Claude decides on its own:
                              │       • which project/env → which agent-ro profile
                              │       • what to check: aws describe/logs/metrics, repo, cdk diff,
                              │         gh run view --log-failed, gh pr diff, list/describe secrets
                              │       • if a change is needed → propose (edits gated by approval)
                              │       • if not relevant to me/infra → returns SKIP
                              │
                              ├─ 3. DM to me:
                              │       📩 <who> in #<channel>: "<message>"
                              │       🔍 Findings: … (commands/evidence)
                              │       💬 Suggested reply: …
                              │       [Send as me] [Edit] [Discard] [Do it]  ← "Do it" = run proposed change
                              │
                              ├─ canUseTool guard ──► DM: [Approve] [Deny] for every edit/commit/push/PR
                              └─ run caps         ──► daily check/change limits, !pause
                              │
   AWS (agent-ro-* profiles, read-only)   GitHub (gh, my identity)
```

**Billing buckets**
- Building this from VS Code / the `claude` terminal → Pro interactive limits (what I already use).
- The running bot → **the same Pro limits** (session resets every ~5h, weekly reset). No extra charge, but it **shares** my coding budget. Daily caps + `!pause` keep it in check.
- Usage credits stay **$0 / off** → at a limit, both coding and the bot pause until reset; nothing is billed.

---

## 3. Prerequisites (Phase 0)

### 3.1 Claude account
- [ ] claude.ai → Settings → Usage: confirm **Usage credits = $0 / off** (already true)
- [ ] Reuse the **existing Claude Code install**: `which claude` → note the path for `pathToClaudeCodeExecutable` (§12)
- [ ] `claude` CLI logged in with **Claude account (Pro)**; `/status` confirms it. The bot reuses this Keychain login
- [ ] *(Optional fallback)* `claude setup-token` → add to `.env` only if the LaunchAgent can't read the Keychain
- [ ] Check that `ANTHROPIC_API_KEY` isn't set in any shell rc or in `launchctl getenv`
- [ ] console.anthropic.com / platform.claude.com billing = $0 (baseline to compare against later)

### 3.2 AWS (per account)
- [ ] Create an `AgentReadOnly` role (CDK, §8) with `ReadOnlyAccess` plus explicit denies
- [ ] Add `agent-ro-<project>-<env>` profiles to `~/.aws/config` (`role_arn` + `source_profile` = my existing profile)
- [ ] Verify: `aws secretsmanager get-secret-value --profile agent-ro-... ` → **AccessDenied**

### 3.3 Slack app (api.slack.com/apps → From manifest)
- [ ] Socket Mode **on** → app-level token `xapp-` (scope `connections:write`)
- [ ] Bot scopes (only for DMing me cards/approvals): `chat:write`, `im:write`, `im:history`, `users:read`
- [ ] **User scopes** (read with my access, send as me): `channels:history`, `channels:read`, `groups:history`, `groups:read`, `im:history`, `mpim:history`, `users:read`, `chat:write` → user token `xoxp-`
- [ ] Interactivity **on** (it works over Socket Mode)
- [ ] Event Subscriptions → **"Subscribe to events on behalf of users"**: `message.channels`, `message.groups`, `message.im`, `message.mpim`
      → events arrive for **every channel/DM I'm a member of**. The bot doesn't need to be invited anywhere
- [ ] If the workspace restricts apps, an admin must approve the user scopes
- [ ] Install to the workspace **as me** → copy `xoxp-` (user) and `xoxb-` (bot). No channel invites needed
- [ ] My member ID: Slack profile → ⋯ → Copy member ID → `owner.slack_user_id`

### 3.4 GitHub
- [ ] `gh auth status` shows my account with `repo` scope

### 3.5 Mac
- [ ] Node 20+ (`node -v`)
- [ ] Energy settings: prevent sleep while on power (or use `caffeinate`), so the bot stays connected during work hours

---

## 4. Repository layout

```
devops-agent/
├── PLAN.md
├── CLAUDE.md                     # build instructions for Claude Code in VS Code
├── package.json
├── tsconfig.json
├── .env.example
├── config/
│   └── config.example.yaml
├── src/
│   ├── index.ts                  # boot: load config, start Slack, catch-up scan
│   ├── config.ts                 # zod-validated config.yaml loader
│   ├── slack/
│   │   ├── app.ts                # Bolt app (Socket Mode), user-scoped message events
│   │   ├── context.ts            # fetch thread/channel context with my user token
│   │   ├── approvals.ts          # Approve/Deny buttons, pending-promise map, timeout
│   │   ├── drafts.ts             # Send-as-me / Edit / Discard flow (user token)
│   │   └── catchup.ts            # on start/wake: conversations.history (user token) for missed messages
│   ├── filter.ts                 # $0 pre-filter: @Alex tag?, not me/bot, excludes, chatter, dedupe
│   ├── agent/
│   │   ├── run.ts                # Agent SDK query() wrapper (default model, cwd, maxTurns)
│   │   ├── guard.ts              # canUseTool: classify → allow / ask Slack / deny
│   │   ├── prompt.ts             # single triage prompt + project map from config
│   │   └── output.ts             # parse Claude's JSON: {skip, project, env, findings, reply, proposed_change}
│   ├── git/
│   │   └── worktree.ts           # create/cleanup worktrees, branch naming
│   ├── limits/
│   │   └── caps.ts               # daily run counters, est. cost log (total_cost_usd), pause flag
│   └── log.ts                    # pino logger → ~/Library/Logs/devops-agent/
├── launchd/
│   └── com.devops-agent.plist
├── infra/                        # CDK app: AgentReadOnly role
│   ├── bin/infra.ts
│   └── lib/agent-readonly-stack.ts
└── test/
    ├── guard.test.ts
    ├── filter.test.ts
    └── output.test.ts
```

Runtime files (outside the repo):
```
~/.devops-agent/config.yaml      # real config (repos, profiles, channels)
~/.devops-agent/.env             # tokens, chmod 600
~/.devops-agent/usage.json       # daily run counters + estimated cost log
~/agent-worktrees/               # per-task worktrees
```

---

## 5. Configuration

### 5.1 `~/.devops-agent/config.yaml`
```yaml
owner:
  slack_user_id: U0XXXXXXX
access:
  read_as: user                # my xoxp token: sees every channel/DM I'm in
  channels:
    mode: all_member           # all channels I'm a member of
    exclude: [C0RANDOM, C0GENERAL, C0SOCIAL]   # never process these
    private_channels: true
  dms:
    exclude_users: [U0FAMILY]  # people whose messages never go to Claude
  ignore_users: [U0XXXXXXX]    # me (never process my own messages)
triggers:
  # A run starts ONLY when someone tags me. Untagged channel messages are ignored ($0).
  mentions_me: true            # <@owner.slack_user_id> anywhere in the message, any channel ← primary
  dms_to_me: false             # true = every DM someone sends me also triggers a check
  my_user_groups: []           # e.g. ["S0DEVOPS"] → <!subteam^S0DEVOPS> also triggers
  ignore_bots: true
  min_chars: 12                # skip "@Alex ok", "@Alex thanks"
  skip_patterns: ["^(ok|okay|thanks|thank you|ty|done|👍|\\+1)\\W*$"]
  dedupe: message_ts           # edits/re-deliveries don't start a second run
  quiet_hours: null            # e.g. "23:00-08:00" → queue, run in the morning
budget:
  # Bot shares my Pro limits with VS Code. Caps protect my coding budget.
  daily_max_checks: 20         # automatic check runs per day
  daily_max_changes: 5         # [Do it] runs per day
  on_cap: dm_raw               # over cap → DM me the raw message (no Claude run)
  max_turns_check: 15          # investigation run
  max_turns_change: 30         # after I press [Do it]
# model: not set → Claude Code default model
approvals:
  timeout_minutes: 30          # no answer = deny
defaults:
  worktree_root: ~/agent-worktrees
# aws_profile = agent read-only profile; source = my existing profile it assumes from (§8)
# TODO: fill repo_path, github, region, channels per project
projects:
  # ── Open Project ───────────────────────────────
  web:
    group: open-project
    repo_path: ~/code/web            # TODO
    github: acme/web             # TODO
    base_branch: main
    stack_dir: infra                     # TODO
    environments:
      dev:     { aws_profile: agent-ro-dev,     source: dev,     region: TODO }
      qa:      { aws_profile: agent-ro-qa,      source: qa,      region: TODO }
      staging: { aws_profile: agent-ro-staging, source: staging, region: TODO }
      prod:    { aws_profile: agent-ro-prod,    source: prod,    region: TODO }
    channels: [TODO]
  store:
    group: open-project
    repo_path: ~/code/store          # TODO
    github: acme/store           # TODO
    base_branch: main
    stack_dir: infra                     # TODO
    environments:
      dev:     { aws_profile: agent-ro-dev,     source: dev,     region: TODO }
      qa:      { aws_profile: agent-ro-qa,      source: qa,      region: TODO }
      staging: { aws_profile: agent-ro-staging, source: staging, region: TODO }
      prod:    { aws_profile: agent-ro-prod,    source: prod,    region: TODO }
    channels: [TODO]

  # ── Shop ───────────────────────────
  shop:
    group: shop
    repo_path: ~/code/shop          # TODO
    github: acme/shop           # TODO
    base_branch: main
    stack_dir: cdk                       # TODO
    environments:
      qa:   { aws_profile: agent-ro-qa-acct,   source: qa-acct,   region: TODO }
      prod: { aws_profile: agent-ro-prod-acct, source: prod-acct, region: TODO }
    channels: [TODO]
  shop:
    group: shop
    repo_path: ~/code/shop               # TODO
    github: acme/shop                # TODO
    base_branch: main
    stack_dir: cdk                       # TODO
    environments:
      qa:   { aws_profile: agent-ro-qa-acct,   source: qa-acct,   region: TODO }   # CONFIRM
      prod: { aws_profile: agent-ro-prod-acct, source: prod-acct, region: TODO }   # CONFIRM
    channels: [TODO]
  shop-api:
    group: shop
    repo_path: ~/code/shop-api            # TODO
    github: acme/shop-api             # TODO
    base_branch: main
    stack_dir: cdk                       # TODO
    environments:
      prod: { aws_profile: agent-ro-prod-acct, source: prod-acct, region: TODO } # prod-acct = shop-api PROD
    channels: [TODO]

  # ── Media ─────────────────────────────────
  media:
    group: media
    repo_path: ~/code/media         # TODO
    github: acme/media          # TODO
    base_branch: main
    stack_dir: infra                     # TODO
    environments:
      prod: { aws_profile: agent-ro-uploads-prod, source: uploads-prod, region: TODO }
    channels: [TODO]

# This map is injected into Claude's prompt so it picks the right profile itself.
# Rule for Claude: if project/env is ambiguous (e.g. "open project prod"), don't guess. Put the question in the suggested reply.
# Profile-name trap: "prod-acct" is PROD for shop-api. Never map the word "stage/staging" to prod-acct;
# the guard also labels any prod-acct action ⚠ PROD.
secrets:
  link_template: "https://{region}.console.aws.amazon.com/secretsmanager/secret?name={name}&region={region}"
docs:
  incidents: TODO              # not Notion. Options: DM write-up only | markdown PR to <repo>/docs/incidents/ | other tool
```

### 5.2 `~/.devops-agent/.env`
```bash
CLAUDE_PATH=/opt/homebrew/bin/claude   # existing Homebrew install
# CLAUDE_CODE_OAUTH_TOKEN=          # optional fallback; default = existing Keychain login
SLACK_APP_TOKEN=xapp-
SLACK_BOT_TOKEN=xoxb-
SLACK_USER_TOKEN=xoxp-              # reads all my channels/DMs + sends as me — treat like a password
# NEVER: ANTHROPIC_API_KEY
```

### 5.3 `~/.claude/settings.json` (merged)
```json
{
  "forceLoginMethod": "claudeai",
  "includeCoAuthoredBy": false,
  "attribution": { "commit": "", "pr": "" },
  "permissions": {
    "deny": [
      "Read(~/.devops-agent/.env)",
      "Read(~/.aws/credentials)",
      "Read(**/.env*)",
      "Bash(aws secretsmanager get-secret-value:*)",
      "Bash(aws ssm get-parameter:*)",
      "Bash(aws ssm get-parameters:*)",
      "Bash(aws kms decrypt:*)",
      "Bash(cdk deploy:*)",
      "Bash(npx cdk deploy:*)",
      "Bash(git push --force:*)",
      "Bash(git push -f:*)",
      "Bash(rm -rf:*)"
    ]
  }
}
```

### 5.4 `~/.claude/CLAUDE.md` (global agent rules)
```md
# DevOps agent rules
- Project/env/profile mapping: ~/.devops-agent/config.yaml. Never guess a profile.
- Always pass --profile and --region from config. Never use default/admin profiles.
- Work only inside the assigned git worktree.
- Branch: agent/<short-desc>. My git identity. No AI attribution.
- Run cdk diff before opening a PR; put the diff summary in the PR body.
- Never deploy, never push to base branch, never force-push.
- Never read secret values.
- Infra answers: show the command/evidence used. Output is a draft for me (findings + suggested reply); I decide what to send.
- Secrets: list/describe only; answer with the console link.
- Be terse.
```

---

## 6. Guardrails (defense in depth)

| Layer | What it blocks | Bypassable by prompt? |
|---|---|---|
| L1 IAM `AgentReadOnly` | All AWS writes, secret/param/KMS reads | No |
| L2 `canUseTool` → Slack approval | Edit/Write/MultiEdit, mutating Bash (git commit/push, gh pr create/merge/close, rm, mv) | No (enforced in code) |
| L3 `settings.json` deny list | Deploys, force-push, secret commands, .env reads | No |
| L4 Git worktree isolation | Touching my working copy | No |
| L5 Draft → "Send as me" | Anything posted in my name without my tap | No |
| L5b Stage split | Edits during the automatic check (stage 1 is read-only; changes only after [Do it]) | No |
| L6 Trigger filter + excludes | Runs start only on an @Alex tag (plus optional DMs/user groups); excluded channels/users never reach Claude | No |
| L7 Daily run caps + `!pause` | The bot eating my Pro coding budget | No |

### 6.1 `canUseTool` classification
| Tool / command | Decision |
|---|---|
| Read, Grep, Glob | allow (inside worktree / repo_path only) |
| `aws ... describe-*/list-*/get-*` (non-secret), `logs filter-log-events`, `cloudwatch get-metric-*` | allow |
| `git status/diff/log/branch`, `gh run list/view`, `gh pr view/diff`, `cdk synth/diff` | allow |
| Edit, Write, MultiEdit, NotebookEdit | **ask** (Slack shows file + diff preview) |
| `git add/commit/push origin agent/*`, `gh pr create`, `gh pr comment` | **ask** |
| `rm`, `mv`, `git branch -D`, `gh pr close/merge`, anything delete-like | **ask**, with a red ⚠ label |
| `cdk deploy`, `git push` to base branch, `--force`, secret commands, `curl \| sh` | **deny** |
| Anything unmatched | **ask** (default-deny on timeout) |

The approval message shows: requester, project/env, tool, the exact command or diff (truncated to about 3k chars) and the [Approve] [Deny] buttons. **Only `owner.slack_user_id` can click them.**

### 6.2 Approval sketch
```ts
canUseTool: async (tool, input, { signal }) => {
  const d = classify(tool, input, ctx);           // allow | ask | deny
  if (d.kind === "allow") return { behavior: "allow", updatedInput: input };
  if (d.kind === "deny")  return { behavior: "deny", message: d.reason };
  const ok = await requestApproval(ctx, tool, input, { timeoutMin: cfg.approvals.timeout_minutes, signal });
  return ok ? { behavior: "allow", updatedInput: input }
            : { behavior: "deny", message: "Denied by owner" };
}
```

---

## 7. The single flow

### 7.1 Stage 1: check (automatic, read-only)
Someone posts `@Alex …` → filter passes → thread context fetched → **one Claude Code run** (default model, `max_turns_check`, cwd = `~/agent-worktrees/_scratch`, read-only tools only; every edit is denied in this stage).

Claude returns JSON:
```json
{
  "skip": false,
  "project": "shop", "env": "qa",
  "findings": "ECS service shop-api-qa: 2/2 tasks running, last deploy 14:02, no 5xx in last 1h. Commands: …",
  "suggested_reply": "QA is healthy. Both tasks are up and there are no errors in the last hour. Can you share the request ID you saw failing?",
  "proposed_change": null
}
```
`skip: true` → nothing is sent (chatter, not infra-related, already answered).

### 7.2 Stage 2: DM to me
```
📩 Ravi in #shop-ops: "qa api throwing 502 since lunch?"
🔍 Findings: …
💬 Suggested reply: …
[Send as me]  [Edit]  [Discard]  [Do it]*      (* only if proposed_change)
```
- **Send as me** → posts the reply in the original thread with my user token
- **Edit** → modal with the reply prefilled → posts as me
- **Do it** → Stage 3

### 7.3 Stage 3: change (only after I press [Do it])
Second Claude Code run (default model, `max_turns_change`) in a fresh worktree `~/agent-worktrees/<project>-<ts>`, branch `agent/<short-desc>`.
Every Edit/commit/push/`gh pr create`/`gh pr review` goes through the **Slack approval** (§6). Result DM'd: PR link / review posted, plus a suggested channel reply.

### 7.4 What Claude typically does per message type (it decides; no routing code)
| Message | Claude checks | Suggested reply / proposal |
|---|---|---|
| "is media prod up?" | ECS/ALB/CloudWatch via `agent-ro-uploads-prod` | status + evidence |
| "where's shop prod db secret?" | `secretsmanager list-secrets` / `describe-secret` | console link only |
| "set LOG_LEVEL=debug on web qa" | finds env config in repo | proposed_change → [Do it] → PR |
| "deploy failed" | `gh run list --status failure` → `--log-failed` | root cause + fix; optional PR |
| "can you review PR 42" | `gh pr diff 42`, `cdk diff` | findings; [Do it] posts review |
| "document this incident" | thread + `git log` + CI logs | incident write-up (timeline, cause, fix) in my DM; destination per `docs.incidents` |

---

## 8. AWS read-only role (CDK)

`infra/lib/agent-readonly-stack.ts` (deployed by me, per account):
- Role `AgentReadOnly`, trusted by my IAM user/SSO role principal, max session 1h
- Managed policy: `ReadOnlyAccess`
- Inline **Deny**:
  - `secretsmanager:GetSecretValue`
  - `ssm:GetParameter`, `ssm:GetParameters`, `ssm:GetParametersByPath`
  - `kms:Decrypt`, `kms:GenerateDataKey*`
  - `s3:GetObject` on sensitive buckets (list in context)
  - `dynamodb:GetItem/Query/Scan`, `rds-data:*`, `athena:GetQueryResults` (no customer data reads)
- Tag `purpose=claude-devops-agent`

Deploy `AgentReadOnly` once **per AWS account**. Check which profiles share an account first:
```bash
for p in dev qa staging prod qa-acct prod-acct prod-acct uploads-prod; do
  printf "%-10s " $p; aws sts get-caller-identity --profile $p --query Account --output text
done
```
Profiles that resolve to the same account share one role.

`~/.aws/config`: add one agent profile per source profile (8 total):
```ini
# Web and store
[profile agent-ro-dev]
role_arn = arn:aws:iam::<dev-acct>:role/AgentReadOnly
source_profile = dev
region = <region>

[profile agent-ro-qa]
role_arn = arn:aws:iam::<qa-acct>:role/AgentReadOnly
source_profile = qa
region = <region>

[profile agent-ro-staging]
role_arn = arn:aws:iam::<staging-acct>:role/AgentReadOnly
source_profile = staging
region = <region>

[profile agent-ro-prod]
role_arn = arn:aws:iam::<prod-acct>:role/AgentReadOnly
source_profile = prod
region = <region>

# Shop
[profile agent-ro-qa-acct]
role_arn = arn:aws:iam::<qa-acct-acct>:role/AgentReadOnly
source_profile = qa-acct
region = <region>

[profile agent-ro-prod-acct]          # shop-api PROD
role_arn = arn:aws:iam::<prod-acct-acct>:role/AgentReadOnly
source_profile = prod-acct
region = <region>

[profile agent-ro-prod-acct]
role_arn = arn:aws:iam::<prod-acct-acct>:role/AgentReadOnly
source_profile = prod-acct
region = <region>

# Media
[profile agent-ro-uploads-prod]
role_arn = arn:aws:iam::<uploads-prod-acct>:role/AgentReadOnly
source_profile = uploads-prod
region = <region>
```
If a source profile uses SSO (`sso_session`), keep `source_profile`; the CLI chains through SSO. Run `aws sso login --profile <source>` when the session expires. The bot replies "SSO expired for <profile>" instead of failing silently.

Verify each:
```bash
for p in dev qa staging prod qa-acct prod-acct prod-acct uploads-prod; do
  aws sts get-caller-identity --profile agent-ro-$p --query Arn --output text
  aws secretsmanager list-secrets --profile agent-ro-$p --max-results 1 --query 'SecretList[0].Name' --output text \
    | xargs -I{} aws secretsmanager get-secret-value --secret-id {} --profile agent-ro-$p 2>&1 | grep -q AccessDenied \
    && echo "  $p: secret read blocked ✓" || echo "  $p: CHECK DENY ✗"
done
```

---

## 9. Cost control (stay inside Pro)

| Lever | Effect |
|---|---|
| Trigger only on **@Alex mentions** | Only real asks to me cost anything; normal channel traffic is $0 |
| $0 code filter (bots, me, "thanks", short msgs, dedupe by ts) | Drops noise mentions |
| Stage 1 read-only + `max_turns_check: 15` | Checks stay small; heavy work only after [Do it] |
| `quiet_hours` (optional) | Queue overnight messages instead of running immediately |
| Daily caps: 20 checks / 5 changes | Bounds how much of my Pro session/weekly budget the bot can use |
| `!pause` / `!resume` | Pause the bot during heavy coding sessions |
| Usage credits $0 / off | At a limit, everything pauses until reset; never billed |
| No `ANTHROPIC_API_KEY` + `forceLoginMethod` | Never falls back to API billing |
| Bot `!usage` command | Today's runs vs caps + estimated token cost (from `total_cost_usd`) |

Watch the claude.ai Usage page for the first week. If the bot pushes session/weekly usage too high, lower the caps.
Usage scales with how often people tag me, not with channel volume.

---

## 10. Build phases (in VS Code with Claude Code)

Each phase ends with its acceptance check passing. Commit after each phase.

| Phase | Deliverable | Acceptance |
|---|---|---|
| **P0** | Prerequisites (§3) | `/status` = Claude account; `which claude` resolved; secret read via agent-ro = AccessDenied; Slack tokens issued |
| **P1** | Skeleton: Bolt Socket Mode with user-event subscriptions, config loader (zod), logger, LaunchAgent | Teammate posts `@Alex ping` in any channel I'm in (bot not invited) → I get a DM "pong"; untagged messages ignored; survives reboot |
| **P2** | `filter.ts` + tests | `<@ALEX_ID>` passes; untagged/own/bot/"thanks"/excluded-channel skipped; dedupe by ts works |
| **P3** | Agent SDK wrapper (default model, existing install) + triage prompt + JSON output + daily caps | Message → Claude checks AWS via the correct agent-ro profile → JSON parsed; `skip` works; run counted |
| **P4** | DM card: findings + suggested reply + [Send as me]/[Edit]/[Discard] | Send posts in the original thread **as me**; Edit modal works |
| **P5** | `canUseTool` guard + Slack approvals | Stage 1 denies all edits; classifier unit tests; Approve/Deny works; timeout = deny; non-owner click rejected |
| **P6** | [Do it] → change run in worktree → PR / PR review / incident write-up | PR from `agent/*` authored by me, no co-author trailer, `cdk diff` in body, every mutation approved |
| **P7** | Scenario tests | Secret ask → link only; failed run → correct root cause; planted IAM `*` flagged in review; `prod-acct` labelled PROD |
| **P8** | Hardening: catch-up on start/wake, `!usage`, `!status`, `!pause`, worktree GC, quiet hours, README | Recovers missed messages after sleep; caps block runs and DM the raw message instead |

---

## 11. LaunchAgent

`~/Library/LaunchAgents/com.devops-agent.plist`:
- `ProgramArguments`: `/usr/local/bin/node /Users/<me>/code/devops-agent/dist/index.js`
- `EnvironmentVariables`: `DOTENV_PATH=~/.devops-agent/.env`, `PATH` including `aws`, `gh`, `git`, `npx`
- `RunAtLoad` true, `KeepAlive` true
- Logs → `~/Library/Logs/devops-agent/{out,err}.log`
- Load: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.devops-agent.plist`

Runs as a user agent (not a system daemon), so it uses my `aws`, `gh` and `git` configs and my Keychain.

---

## 12. Agent SDK settings (per run)

Uses the **existing Claude Code install**: same binary, Keychain login, `~/.claude/settings.json` and `CLAUDE.md`, plus the same `aws`/`gh`/`git` setup. Bot runs draw from my normal Pro limits (shared with VS Code).

```ts
query({
  prompt,
  options: {
    pathToClaudeCodeExecutable: process.env.CLAUDE_PATH, // existing install
    // no `model` → Claude Code default model
    cwd: stage === "check" ? scratchDir : worktreeDir,
    maxTurns: stage === "check" ? cfg.budget.max_turns_check : cfg.budget.max_turns_change,
    permissionMode: "default",
    settingSources: ["user", "project"],    // load ~/.claude settings + CLAUDE.md
    canUseTool: makeGuard(stage),           // check = read-only, change = approvals (§6)
    env: { ...process.env, ANTHROPIC_API_KEY: undefined }, // Claude passes --profile itself from the map
    systemPrompt: { type: "preset", preset: "claude_code", append: triagePrompt(cfg, message, thread) },
  },
});
```

---

## 13. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Mac asleep/offline → missed asks | Catch-up scan on start/wake; bot posts "offline, will pick up" on reconnect |
| Prompt injection from Slack text or logs | Tools are gated by code (L2) and IAM (L1), not by the prompt; approvals show the exact action |
| Bot uses up my Pro session/weekly limit → blocks my own coding | Daily caps, `!pause` while coding, tag-only trigger; usage credits off so nothing is billed |
| Lots of @Alex tags | `channels.exclude`, `dms.exclude_users`, lower caps |
| User token sees all my channels | Only @Alex-tagged messages (and their thread) leave the filter; nothing else is stored, logged or sent to Claude; findings go only to my DM; check company policy on apps reading Slack |
| Non-infra tags ("@Alex lunch?") | Claude returns `skip: true` → no DM (costs one small check; add frequent ones to `skip_patterns`) |
| `xoxp` user token leak = full read access to my Slack | `.env` chmod 600, denied to the agent (Read deny), never logged; rotate from the Slack app page |
| Keychain login unreadable by the LaunchAgent | Fall back to `CLAUDE_CODE_OAUTH_TOKEN` in `.env` (chmod 600, denied to the agent; rotate with `claude setup-token`) |
| Claude Code auto-update changes the binary path | `CLAUDE_PATH` from `which claude`; `!status` shows the resolved version |
| Wrong env targeted | Claude must name project+env in its JSON; if it's ambiguous, the suggested reply asks back. Prod changes get an extra ⚠ in the approval |
| `prod-acct` is actually shop-api **prod** | Never matched by the words "stage/staging"; reachable only via `shop-api prod`; always labelled ⚠ PROD |
| Open Project profiles shared by web + store | Claude asks which project if only "open project" is given; worktree/repo is per project |
| SSO session expired | Bot detects `ExpiredToken`/`SSO` errors and DMs "run `aws sso login --profile X`" |
| Agent edits my working copy | Worktrees only; repo_path is read-only to Edit/Write via the guard |
| Teammate mistakes the bot's reply for an official answer | Replies are sent by me after review |

---

## 14. Out of scope (for now)

- GitHub Actions / scheduled runs
- Any cloud hosting (Fargate etc.)
- Auto-deploy or auto-merge
- Reading secret values or customer data

---

## 15. Kickoff prompt for Claude Code (VS Code)

```
Read PLAN.md. Build phase P1 only: Bolt (Socket Mode) TypeScript app receiving
user-scoped message events via my user token, zod config loader for
~/.devops-agent/config.yaml, pino logger, `@Alex ping` in any channel → DM me "pong"
via the bot token, and the LaunchAgent plist. Use strict TS, ESM, Node 20.
Complete files, no placeholders. Stop after P1 acceptance passes.
```
---

## 16. Amendments (3 Dec 2026, as built)

These replace the earlier sections where they differ.

| Area | Change |
|---|---|
| Guard (§6, §12) | Enforced in a `PreToolUse` hook (`onFailure: block`), because `canUseTool` is skipped for auto-approved calls. `canUseTool` denies whatever reaches it |
| Settings (§5.3, §12) | `settingSources: []` and `strictMcpConfig`. No edits to `~/.claude` are needed; attribution and `forceLoginMethod` are passed inline. Only your default `model` is carried over |
| AWS (§8) | The bot assumes the `agent-ro-*` roles itself and gives Claude a private credentials file holding only those. Your own profiles don't exist for the agent |
| Environment (§12) | Claude gets an allowlist of variables. Slack tokens are never put in `process.env` |
| Bash (§6.1) | Check stage: one plain `aws`/`git`/`gh` command, no pipes or substitution |
| Approvals | `cdk synth/diff` and config reads that can expose secrets (Lambda, ECS task definitions, CloudFormation templates) need approval, also in the check stage. Anything too long to show in full is refused |
| IAM (§8) | Also denies `ssm:GetParameterHistory`, `BatchGetSecretValue`, ECR tokens, API keys and, unless you list buckets, all `s3:GetObject` |
| Notes | devdoc MCP (`https://devdoc.is-a.dev/mcp`). Anyone with a note's link can read it: writes only after [Do it] and an approval; default expiry 30 days |
| Catch-up (§10 P8) | Uses `search.messages` for missed tags (adds the `search:read` user scope) |
| Reuse | triage-agent is copied to `reference/triage-agent/`. Jira was left out of the first version; it is added back as an optional, approval-gated integration (docs/jira.md) |
| Location (§11) | `scripts/install-service.sh` copies the app to `~/.devops-agent/app`, outside Box |
| Uploads (new) | Images from listed requesters → Claude proposes names (read-only) → you press Upload → bot code copies them to `example-assets` with `uploads-prod` (Claude never gets that profile). Needs the `files:read` user scope |
| Project map | `shop` and `shop-api` are one entry; example project map |
| Name and direct chat | The agent is **devops-agent** (`agent.name`). Your DM with it takes plain requests: read-only for AWS and code, note writes with approval, code changes behind [Do it]. Adds the `message.im` bot event |
| Triggers | Also `triggers.keywords` (`alex`, `@alex` as plain text, whole word). No channel invites are needed |
| Regions | Regions come from each project's `environments` in the config |
| Notes from a conversation | `!note` / `!ask` typed by you in any conversation, or a message link in your DM |
| Daily digest | `digest`: unanswered asks, unstarted changes and open uploads; DM by default; no Claude usage |
| Infrastructure guard rails | Deploy scripts and other tools refused; risky infra edits flagged as destructive in the approval |
| Env values | Names only: env files denied, binary in git, excluded from search; AWS env reads need a fixed --query |
| Rename | The agent is now **devops-agent**; mention commands are `@devops` / `@devops-agent`. The notes service is still devdoc |
| Agent channel | Commands typed in `digest.channel` are answered there while only the owner and bot are members; approvals stay in the DM |
| Values in answers | Non-secret settings in code are stated; secrets get a link only. Env files and AWS environment values stay names only |
| Pull requests | State questions and short reviews; fixes start from the PR head in the matching local clone. Co-author and AI attribution are refused by the guard |
| GitHub variables | `gh variable get` for names that are not secret-like; `list` returns names only; secrets untouched |
| Slack history | `mcp__slack__search` (in-process), only for the owner's own requests; excluded places and key-like strings never returned |
| GitHub variables (reverted) | Not read. Values are built from infra docs, read-only AWS and, for own questions, Slack |
| AWS without a role | `aws.use_my_profiles` (maintainer's choice, 2026-12-03): the bot runs allow-listed read-only commands with the owner's profiles and Claude gets only the output. In this mode C4's IAM deny does not exist; `src/agent/bash.ts` is the only boundary |
| Summary note without approval | `notes.summary_without_approval` (maintainer's choice, 2026-12-03): typing `summary note` is the approval for that one publish. Credential check still applies; all other note writes still ask |
| Edit then ask to commit | `changes.auto_edit` (maintainer's choice, 2026-12-04, relaxes C5 for worktree edits): plain edits run unasked; files a build or hook executes and risky infra edits still ask. The bot, not Claude, runs a plain-`tsc` `npm run build`, then asks before `git commit`, before the push, and before opening the PR. A direct \"make the change\" starts it without *Do it*; tags from others still need the button |\n| Daily caps optional | `budget.daily_max_*` left out means no daily cap (maintainer's choice, 2026-12-04, relaxes C1's run caps). The plan usage stops and the paid-extra-usage abort remain |
| Model per task | `models` (maintainer's choice, 2026-12-04, replaces C8's single default model): investigate, change and writing each pick `default`, `haiku` or `sonnet`; a larger own default becomes Sonnet. New runs stop at `stop_at_5h_percent` / `stop_at_week_percent` of plan usage, and a run reporting paid extra usage is aborted. Standup and summary get no tools or MCP servers, enforced in `run.ts` and `guard.ts`, not configurable |
