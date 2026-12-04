import { randomUUID } from "node:crypto";
import type { ApprovalRequest } from "../agent/guard.ts";
import { approvalBlocks } from "./blocks.ts";
import type { Owner } from "./notify.ts";

/** Approve/Deny buttons in your DM. No answer, an aborted run or a restart all mean "deny". */
export class Approvals {
  private pending = new Map<string, (ok: boolean, by: string) => void>();

  constructor(
    private owner: Owner,
    private ownerId: string,
    private timeoutMs: number,
  ) {}

  async request(request: ApprovalRequest, about: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const id = randomUUID();
    let settle!: (ok: boolean, why: string) => void;
    const answer = new Promise<{ ok: boolean; why: string }>((resolve) => {
      settle = (ok, why) => {
        if (this.pending.delete(id)) resolve({ ok, why });
      };
    });
    this.pending.set(id, settle);
    const timer = setTimeout(() => settle(false, "⌛ Timed out: denied."), this.timeoutMs);
    const abort = () => settle(false, "Run stopped: denied.");
    signal.addEventListener("abort", abort, { once: true });
    try {
      const text = `Approval needed: ${request.reason}`;
      const ts = await this.owner.dm(text, approvalBlocks(id, request, about));
      const { ok, why } = await answer;
      await this.owner.update(ts, text, approvalBlocks(id, request, about, why)).catch(() => undefined);
      return ok;
    } finally {
      this.pending.delete(id);
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  /** Handles a button click. Returns false when it wasn't yours or is no longer waiting. */
  decide(id: string, ok: boolean, userId: string): boolean {
    if (userId !== this.ownerId) return false;
    const settle = this.pending.get(id);
    settle?.(ok, ok ? "✅ Approved." : "⛔ Denied.");
    return Boolean(settle);
  }
}
