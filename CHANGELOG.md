# Changelog

## 1.0.0

First release.

- Slack-triggered DevOps assistant that runs your own Claude Code on your Claude plan. Tags and direct
  questions produce findings and a suggested reply in a DM; nothing is posted until you press **Send as me**.
- **Do it** change runs in a separate git worktree, with approval for every edit, commit, push and pull request.
  The agent never deploys.
- Default-deny guard (`src/agent/guard.ts`) and read-only command allow-list (`src/agent/bash.ts`); no Slack,
  Jira or API tokens reach Claude Code.
- AWS read-only through an IAM role (`infra/`) or your own profiles; optional approval-gated Jira; optional
  notes and image uploads.
- Daily digest, standup, summary, pending and today views; usage caps and quiet hours.
- Rewritten README, new architecture and request-flow diagrams (`docs/architecture.png`, `docs/request-flow.png`).
