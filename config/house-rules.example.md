<!--
Global house rules: followed on every run, for every project.
Copy to house-rules.md (next to config.yaml) and edit it to suit your team.
Changes count from the next run; no restart. Keep it short: under 8000 characters.
Rules can make the agent more careful, never give it more permissions.
Never put passwords, tokens or keys here. Text inside these comment marks is ignored.
-->

## Working in a repository
- Before changing code, read the repository's README and CLAUDE.md, if any, and follow its conventions.
- Make the smallest change that solves the request. No unrelated clean-up or reformatting.
- Match the style of the surrounding code. Reuse what already exists before adding something new.
- Do not add or upgrade packages unless asked.
- Add or update a test when the repository has tests for that area.

## Commits and pull requests
- Short commit title in the imperative, like the repository's history: "Add retry to the webhook".
- One topic per commit and per pull request.
- A pull request says what changed, why, and how it was checked. Mention anything to do after merging.

## Infrastructure
- Say which environments a change affects. If the request doesn't say, ask.
- Treat production as high risk: point out anything that replaces or deletes a resource, or changes data, access or cost.
- Reuse existing shared resources such as networks, roles and clusters.
- New settings get a plain default or a placeholder, never a real secret.

## Answering
- Plain, short English. Answer first.
- Say what you checked and what you couldn't, when it matters.
- If something is unclear, ask one question instead of guessing.
