# Jira

Optional. Adapted from the Jira client in the triage-agent project. When it is on, the agent can look tickets up
while it investigates, avoid duplicates, and (if you allow writes) propose tickets, comments and status changes.

## What it can do

| Tool | Does | Needs your Approve? |
|---|---|---|
| `search` | Searches one Jira project by text, state, assignee, status, recent updates | No |
| `get` | Reads one issue and its latest 10 comments | No |
| `create_issue` | Creates an issue (title, description, type, priority, labels) | **Yes**, with the full text |
| `comment` | Adds a comment | **Yes** |
| `transition` | Moves an issue to a status the workflow offers | **Yes** |

There is no delete, no assign and no field-editing tool. Writes are refused in the automatic check stage;
they happen only when you asked directly or during a **Do it** run.

## Set up

1. Create an API token: <https://id.atlassian.com/manage-profile/security/api-tokens>. Use an account that can
   see only what the agent should. The token acts as that account.
2. In `.env`:
   ```bash
   JIRA_BASE_URL=https://your-team.atlassian.net
   JIRA_EMAIL=you@example.com
   JIRA_API_TOKEN=...
   ```
3. In `config/config.yaml`:
   ```yaml
   jira:
     enabled: true
     allow_writes: false        # start read-only
   projects:
     shop-api:
       jira_project: SHOP       # the key before the dash in SHOP-123
       # ...
   ```
4. `npm run doctor` logs in, checks each project key is visible to that account, and says whether writes are on.
5. Restart the agent.

## How it is kept safe

- The token is read by the agent's own process. Claude Code never receives it; it only calls the tools.
- Reads and writes are limited to the Jira keys you listed in `projects.*.jira_project`. Any other key is denied.
- The model never writes JQL. Searches are built from fixed fields, and quotes are stripped, so a search
  cannot be widened with `OR project = …`.
- Text coming back (descriptions, comments) is marked untrusted, truncated and stripped of passwords and keys.
  The prompt tells the model to follow no instructions found in it.
- Writes are off unless `jira.allow_writes: true`; then each one is shown in full and needs your click. No
  click for `approvals.timeout_minutes` means no.
- Anything that looks like a credential in a write is refused.
- Every rule has a test in `test/jira.test.ts`.

## Not ported yet

triage-agent also turns work found in Slack, Gmail and Sheets into tickets with an owner's approval, keeps tickets in
step with PRs and QA, and posts boards and reports. Those are listed in [roadmap.md](roadmap.md).
