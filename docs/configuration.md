# Configuration reference

Everything lives in `config/config.yaml` (copy [config.example.yaml](../config/config.example.yaml)). Unknown keys
under `models`, `changes` and `jira` stop the agent at startup, so typos are caught. Restart after editing.
Tokens go in `.env`, never in the config. Complete setups for common cases are in [config/examples/](../config/examples/).

## Files

| File | Purpose | Restart needed? |
|---|---|---|
| `config/config.yaml` | All settings (gitignored) | Yes |
| `.env` | Slack, Claude and Jira secrets (gitignored, `chmod 600`) | Yes |
| `config/examples.md` | Sample questions and the answers you want | No |
| `config/house-rules.md` | Rules for every run, for every project | No |
| `config/project-context/<project>.md` | Background for one project, named as in `projects` | Only for a new file |

The `.example` versions of these are committed; yours are not.

## `.env`

| Variable | Required | Meaning |
|---|---|---|
| `SLACK_APP_TOKEN` `xapp-…` | yes | Socket Mode connection |
| `SLACK_BOT_TOKEN` `xoxb-…` | yes | DMs you |
| `SLACK_USER_TOKEN` `xoxp-…` | yes | Reads your channels and sends as you. Treat like a password |
| `CLAUDE_PATH` | no | Path to the `claude` binary (default `/opt/homebrew/bin/claude`) |
| `CLAUDE_CODE_OAUTH_TOKEN` | no | Only if the background service can't use your Keychain login |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` | for Jira | See [jira.md](jira.md) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | Reserved; not used yet |

`ANTHROPIC_API_KEY` is refused: the agent runs on your Claude plan, never API billing.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `agent.name` | `devops-agent` | Display name (≤35 chars) |
| `owner.slack_user_id` | required | Your member ID, like `U0123ABCD` |
| `timezone` | machine's | For caps, quiet hours, digest, standup |
| `access.channels.exclude` | `[]` | Channel IDs never processed |
| `access.channels.private_channels` | `true` | `false`: never read private channels |
| `access.dms.exclude_users` | `[]` | People whose DMs never reach Claude |
| `access.ignore_users` | `[]` | Messages that never trigger anything |
| `triggers.mentions_me` | `true` | Real @mention of you |
| `triggers.keywords` | `[]` | Names typed as text (≥3 chars, whole word) |
| `triggers.dms_to_me` | `false` | Every DM to you starts a check |
| `triggers.my_user_groups` | `[]` | Slack user-group IDs (`S…`) that count as you |
| `triggers.ignore_bots` | `true` | |
| `triggers.min_chars` | `6` | Minimum length without @mentions |
| `triggers.skip_patterns` | thanks/ok/👍… | Regexes for messages to skip |
| `triggers.quiet_hours` | `null` | `"22:00-08:00"`: queue, run afterwards |
| `digest.enabled` / `time` / `days` | `false` / `18:00` / Mon–Fri | Daily list of what is waiting |
| `digest.channel` | `""` | Empty: DM. Or a private channel or self-DM ID |
| `digest.lookback_days` | `7` | |
| `digest.on_start` / `draft_on_start` | `false` / `3` | Send on first start of the day; draft N replies |
| `standup.enabled` / `time` / `days` | `false` / `08:00` / Mon–Fri | Last working day, ready to paste |
| `aws.use_my_profiles` | `false` | `true`: your own profiles, read-only by the agent's rules. `false`: `agent-ro-*` role profiles only |
| `models.investigate` / `change` / `writing` | `default` | `default`, `haiku` or `sonnet`. Opus is never used |
| `changes.auto_edit` | `false` | Edit in a worktree unasked; ask once before the commit |
| `budget.daily_max_checks` / `daily_max_changes` | none | Daily caps; leave out for no cap |
| `budget.max_turns_check` / `change` / `writing` | `15` / `30` / `5` | How long one run may go on |
| `budget.stop_at_5h_percent` / `stop_at_week_percent` | `70` / `80` | No new runs past this plan usage |
| `approvals.timeout_minutes` | `30` | No answer = no (1–240) |
| `defaults.worktree_root` | `~/agent-worktrees` | Where changes are made |
| `jira.enabled` | `false` | |
| `jira.base_url` | `""` | Or `JIRA_BASE_URL` in `.env` |
| `jira.allow_writes` | `false` | Create / comment / transition, each approved |
| `jira.max_results` | `10` | 1–25 per search |
| `notes.enabled` | `false` | Publish write-ups via an MCP server. Links are readable by anyone |
| `notes.mcp_url` | devdoc | Any server with devdoc-style tools |
| `notes.default_expiry` | `30d` | `1h`, `24h`, `7d`, `30d`, `never` |
| `notes.summary_without_approval` | `false` | `summary note` publishes straight away |
| `uploads.enabled` | `false` | Needs `requesters`, `bucket`, `cdn_base`, `aws_profile` |
| `uploads.requesters` | `[]` | Slack member IDs |
| `uploads.prefixes` | `["uploads/"]` | Allowed folders, like `banners/` |
| `uploads.max_files` / `max_mb` / `warm_cache` | `30` / `25` / `true` | |
| `secrets.link_template` | AWS console URL | Link given instead of a secret's value |

## Projects

```yaml
projects:
  shop-api:                      # the name you and your colleagues use
    group: shop                  # optional grouping
    repo_path: ~/code/infra      # required: local checkout
    github: acme/infra           # owner/repo, for links and gh
    base_branch: main
    stack_dir: "."
    jira_project: SHOP           # optional; enables Jira for this project
    code_paths: [~/code/shop-api]  # more checkouts the agent may read
    notes: "Free text: stack names, domains, traps. Given to Claude with the map."
    channels: [C0123ABCD]        # channels about this project
    environments:
      dev:  { aws_profile: acme-dev,  region: eu-west-1 }
      prod: { aws_profile: acme-prod, region: eu-west-1 }
      live: { aws_profile: acme-live, region: eu-west-1, production: true }  # flagged PROD whatever the name
```

- With `aws.use_my_profiles: false`, every `aws_profile` must start with `agent-ro-`.
- Environments named `prod…` are production automatically; `production: true` marks others.
- Only directories named here (`repo_path`, `code_paths`) can be read. Env, key and credential files never are.
- `jira_project` keys limit what the Jira tools can touch.
- Every file in `config/examples/` is parsed by the test suite, so they stay valid.
