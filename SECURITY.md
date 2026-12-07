# Security

devops-agent reads your Slack with your own login and runs Claude Code on your machine, so its safety rules
matter. They are described in [docs/security.md](docs/security.md).

## Reporting a problem

Please report a vulnerability privately, not in a public issue: use GitHub's "Report a vulnerability"
(Security tab) on this repository. Include what you did, what you expected and what happened. Anything that
lets a run read a secret, write without your Approve, deploy, or send a token to Claude Code counts.

## Scope

`src/agent/guard.ts` and `src/agent/bash.ts` are the security boundary. A rule change there needs a test.
There is no OS sandbox: a command **you approve** runs with your user's rights.
