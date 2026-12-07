# Roadmap

What came from the triage-agent project, and what has not yet.

| Capability (triage-agent) | Status here |
|---|---|
| Jira client: search, read, create, comment, transition | **Ported**, read-only by default, approval-gated writes ([jira.md](jira.md)) |
| Duplicate check before suggesting a ticket | **Ported** as a prompt rule: it searches open and recent tickets first |
| ADF (Atlassian rich text) conversion | **Ported** |
| Project context files | Already present (`config/project-context/`) |
| Ticket drafts with fixed sections (Background, Acceptance criteria, Open questions, Source) | Idea: ship as a house-rules example |
| Gmail, Google Sheets and Google Docs intake | Not ported. `GOOGLE_CLIENT_ID/SECRET` are reserved in `.env.example` |
| Owner-approval card to create a ticket from any Slack thread | Partly: ask in a thread, approve the create. No watcher of every channel |
| PR ↔ ticket linking, QA passed/failed buttons | Not ported |
| Board, stale-PR list, weekly report, priority-call agenda | Not ported. The daily digest and standup exist |
| Teams, lanes and member weekly updates | Not ported (multi-person; this agent is one person's assistant) |
| Cost tracking | Daily caps and plan-usage stops exist |

## Other ideas

- Terraform, Kubernetes and GCP/Azure examples in `config/examples/`.
- A Linux service file next to the macOS LaunchAgent.
- PagerDuty/Opsgenie read-only lookup.
- Importing a Google Doc as project context.

Open an issue before starting a large one; see [CONTRIBUTING.md](../CONTRIBUTING.md).
