# Use cases

Practical things to ask, what happens, and the config each one needs. Messages are examples. `@devops` works
anywhere, or DM the agent directly. Nothing is posted to anyone until you press **Send as me**, and nothing is
changed until you **Approve**.

| # | You want to… | Say | Needs |
|---|---|---|---|
| 1 | Know if a service is healthy | `is shop-api prod healthy?` | a project with `environments` |
| 2 | Investigate an outage someone reported | Colleague tags you: `@you prod API is returning 502s` | `triggers.mentions_me` (default) |
| 3 | Find why a deploy failed | `why did the last shop-api deploy fail?` | `github` on the project, `gh` signed in |
| 4 | Check a setting | `is CACHE_TTL set for qa?` | repo in `repo_path` or `code_paths` |
| 5 | Get an env var's declared format | `what's the format of DB_URL for prod?` | infra docs in the repo; read-only AWS |
| 6 | Find a secret without reading it | `where's the staging db secret?` | `secrets.link_template` |
| 7 | Review a PR | `@devops review <PR link>` | `gh` |
| 8 | Ask if a PR merged | `@devops is this merged <PR link>` | `gh` |
| 9 | Make a small change | `add FEATURE_X=true to shop-api dev` then **Do it** | `changes.auto_edit` optional |
| 10 | Look up or deduplicate a ticket | `is there a ticket for the login timeout?` | `jira.enabled`, `jira_project` |
| 11 | Raise a ticket from a thread | Reply `!ask draft a ticket for this` then Approve | `jira.allow_writes` |
| 12 | Update a ticket | `comment on ENG-142 that the fix is in PR 877` | `jira.allow_writes` |
| 13 | See what is waiting on you | `@devops pending` or the daily digest | `digest.enabled` |
| 14 | Write your standup | `@devops standup` | `standup.enabled` for the scheduled one |
| 15 | Summarise your day | `@devops summary` | none |
| 16 | Save an incident write-up | `!note summarise the issue and next steps` | `notes.enabled` |
| 17 | Answer from earlier conversations | `what did we decide about the retry limit?` | Slack `search:read` scope |
| 18 | Publish designer images | A listed designer DMs you images → **Upload** | `uploads.*` |
| 19 | Stay out of the way at night | tags are queued until morning | `triggers.quiet_hours` |
| 20 | Keep your Claude plan | cap checks per day | `budget.*` |

## Examples in detail

### An outage tag (2)
A teammate writes `@you prod API is returning 502s` in a channel you can see. You get a DM:

> **Findings:** 1 of 3 tasks running in `shop-api` prod; the other two fail the `/healthz` check since 14:02,
> right after the 13:58 deploy. <link|deploy run>
> **Suggested reply:** `Looking at it, the 13:58 deploy broke the health check. Rolling back now.`
> [Send as me] [Edit] [Discard] [Do it]

The run used read-only AWS and `gh`. Press **Send as me** to post the reply as you, in the thread.

### A multi-environment question (4, 5)
`is CACHE_TTL set?` without naming an environment gives one short line per environment in the map:
`dev: 60 · prod: 120`. Anything that looks secret gets "it's added, please check it" and a link, never the value.

### Tickets (10–12)
With `jira.enabled: true` and `projects.<name>.jira_project: ENG`, ask about tickets in plain words. The agent
searches only the Jira projects you listed, quotes the key and status, and tells you when something already covers
a request. With `jira.allow_writes: true` it can also **propose** a new ticket, a comment or a status change;
you see the exact text and press Approve. See [jira.md](jira.md).

### A small change (9)
`add FEATURE_X=true to shop-api dev, then make the change`. The agent works in a fresh worktree under
`~/agent-worktrees`, runs the build, then asks **Can I commit this as you?** with the full diff. After that it
asks before pushing and again before opening the PR. It never deploys.

### Your on-call week (2, 13, 19)
Use [config/examples/oncall-and-quiet-hours.yaml](../config/examples/oncall-and-quiet-hours.yaml): the on-call user
group counts as a trigger, quiet hours hold messages overnight, and the digest lists whatever is still unanswered.

## Make it sound like you
Put sample questions and the answers you would give in `config/examples.md`. Put team-wide rules ("always link the
runbook", "never suggest restarting prod without asking") in `config/house-rules.md`. Put project background
(areas, owners, vocabulary) in `config/project-context/<project>.md`. All three are read live, so no restart is
needed, and none of them can grant permissions.
