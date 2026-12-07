# Contributing

Thanks for helping. The project is small and strict on purpose.

```bash
npm install
npm test            # fakes only: no Slack, AWS, Jira or Claude account needed
npm run typecheck
```

Both must pass. Strict TypeScript, ESM, Node 22.13+.

## Ground rules

- **Default to deny.** `src/agent/guard.ts` and `src/agent/bash.ts` decide what a run may do. Every rule you
  add or change needs a test in `test/`. If you are unsure whether something is safe, refuse it.
- **No secrets to Claude Code.** Slack tokens, Jira tokens and your own AWS profiles stay in the agent's own
  process. Never add `ANTHROPIC_API_KEY`: the agent runs on the owner's Claude plan.
- **Integrations are opt-in.** A new integration is off by default, limited by config (like
  `jira_project`), and every write needs the owner's Approve.
- **Config is documented.** New keys go in `src/config.ts`, `config/config.example.yaml` and
  `docs/configuration.md`. Every file in `config/examples/` is parsed by a test, so keep them valid.
- **Keep it generic.** Use made-up names (`acme`, `shop-api`) in examples, tests and docs. No real accounts, IDs or
  company names.

## Ideas that are welcome

See [docs/roadmap.md](docs/roadmap.md). Smaller things: more reply examples, more `config/examples/`
setups, Terraform and Kubernetes examples, and fixes to the docs.
