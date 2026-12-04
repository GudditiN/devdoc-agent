import type { Flow } from "./flow.ts";
import type { Store } from "./db.ts";
import type { Caps } from "./limits/caps.ts";

/** Commands you type in your DM with the bot. */
export function command(text: string, caps: Caps, flow: Pick<Flow, "drain">, status: () => string, store?: Store, pending?: () => void, today?: () => void, summary?: (wishes?: string) => void, standup?: () => void): string | null {
  const wished = text.trim().match(/^!summary\s+([\s\S]+)$/i);
  switch (wished ? "!summary" : text.trim().toLowerCase()) {
    case "!pause":
      caps.paused = true;
      return "Paused. New tags are queued until `!resume`.";
    case "!resume":
      caps.paused = false;
      void flow.drain();
      return "Resumed. Running anything queued.";
    case "!usage":
      return caps.summary();
    case "!status":
      return `${status()}\n${caps.summary()}`;
    case "!summary":
      summary?.(wished?.[1]);
      return "Writing your summary… about a minute.";
    case "!standup":
      standup?.();
      return "Writing your standup… about a minute.";
    case "!today":
      today?.();
      return "";
    case "!pending":
      pending?.();
      return "";
    case "!reset":
      store?.set("chat", "[]");
      return "Forgot our chat.";
    case "!help":
      return "Message me to ask for anything: check an environment, look at a PR, save a note.\nAnywhere in Slack: `@devops summary`, `@devops summary note`, `@devops standup`, `@devops today`, `@devops pending`, `@devops note …` (about that conversation), `@devops <question>`.\nCommands: `!today` `!pending` `!pause` `!resume` `!usage` `!status` `!reset`";
    default:
      return null;
  }
}
