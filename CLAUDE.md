# devops-agent

Slack-triggered DevOps assistant. Design: docs/design.md (section 16 overrides earlier sections).

- `npm test` and `npm run typecheck` must pass. Tests use fakes and need no credentials.
- `src/agent/guard.ts` and `src/agent/bash.ts` are the security boundary. Add a test for every rule you change; default to deny.
- Never pass Slack tokens or your own AWS profiles to Claude Code. Never add `ANTHROPIC_API_KEY`.
- `reference/` is a read-only copy of triage-agent (git-ignored). Jira is an optional, approval-gated integration (docs/jira.md); the Jira token never reaches Claude Code.
- Strict TypeScript, ESM, Node 22.13+.
- This project has one branch, `main`: edit there and create no others. Commit or push only when the owner says so. (The agent's changes to other repositories still go on their own branches.)
