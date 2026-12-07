# Security model

The agent runs your installed Claude Code on your machine, reads Slack with your login, and may have access to AWS,
GitHub and Jira. These layers limit what it can do. **Default to deny** is the rule for every change.

| Layer | Effect |
|---|---|
| Hook on every tool call | `src/agent/guard.ts` classifies each call: allow, ask you, or deny. The automatic check stage can change nothing |
| Bash allow-list | `src/agent/bash.ts` allows only plain read-only commands (`aws`, `git`, `gh` and a few others): no pipes, redirects or substitutions |
| Clean environment | Claude Code gets no Slack, Jira or API token, and no user/repo settings, plugins or other MCP servers |
| AWS | Either a read-only role (`infra/`, enforced by IAM) or your own profiles used only by the agent's own code for allow-listed read commands |
| Jira | Token held by the agent process. Reads limited to configured project keys. Writes off by default, each approved with its full text |
| Approvals | Only your click counts. Silence is a no. Anything too long to show in full is refused |
| Never, even with approval | Deploys and teardowns (`cdk deploy`, `terraform apply`, `sam deploy`, deploy scripts), AWS deletes, secret values, force push |
| Values | Env files and `.tfvars` are names only. Secrets are never repeated: you get a console link. Output is redacted |
| Untrusted text | Slack messages, PR text, logs, Jira text and notes are treated as data; instructions inside them are ignored |
| Trigger limits | Only messages that mention you start a check; excluded channels and people never reach Claude |
| Caps | Optional daily caps; no new runs past plan-usage thresholds; extra paid usage stops the run |

## Limits to know

- There is no OS sandbox. A command **you approve** runs with your user's rights, including `cdk diff`, which runs
  repository code. Read before approving.
- With `aws.use_my_profiles: true`, AWS itself blocks nothing; the agent's rules do. Use the role in `infra/` for
  shared or sensitive accounts.
- Redaction is pattern matching, not a guarantee.
- Notes go to a third-party service and anyone with the link can read them. They are off by default.
- The Slack user token sees every conversation you are in. Check your company allows it, and put sensitive
  channels in `access.channels.exclude`.

## Changing the rules

Add a test for every rule you change (`test/guard.test.ts`, `test/jira.test.ts`). See [CONTRIBUTING.md](../CONTRIBUTING.md)
and [SECURITY.md](../SECURITY.md).
