import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { localParts } from "../schedule.ts";

export type RunKind = "check" | "change";

type Window = { utilization?: number; resetsAt?: number };
/** What Claude Code reports about your plan during a run. Usage is a fraction, 1 being the whole window. */
export interface PlanInfo {
  status?: string;
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
  isUsingOverage?: boolean;
  unifiedWindows?: Record<string, Window>;
}
const WINDOWS = { five_hour: "5-hour", seven_day: "weekly" } as const;

/** Daily run caps and the pause flag: the bot shares your Claude plan limits. */
export class Caps {
  constructor(
    private store: Store,
    private config: Config,
    private now: () => Date = () => new Date(),
  ) {}

  private key(what: string): string {
    return `${what}:${localParts(this.now(), this.config.timezone).date}`;
  }

  used(kind: RunKind): number {
    return Number(this.store.get(this.key(kind)) ?? 0);
  }

  max(kind: RunKind): number {
    return (kind === "check" ? this.config.budget.daily_max_checks : this.config.budget.daily_max_changes) ?? Infinity;
  }

  /** "3/20", or just "3" when there is no daily cap. */
  private count(kind: RunKind): string {
    const max = this.max(kind);
    return max === Infinity ? String(this.used(kind)) : `${this.used(kind)}/${max}`;
  }

  /** Remembers the latest plan usage Claude Code reported. */
  notePlan(info: PlanInfo): void {
    const seen: Record<string, Window> = { ...this.plan(), ...info.unifiedWindows };
    const type = info.rateLimitType?.startsWith("seven_day") ? "seven_day" : info.rateLimitType === "five_hour" ? "five_hour" : null;
    const full = info.status === "rejected" || info.isUsingOverage;
    if (type && (full || info.utilization !== undefined)) seen[type] = { utilization: full ? 1 : info.utilization, resetsAt: info.resetsAt };
    this.store.set("plan", JSON.stringify(seen));
  }

  private plan(): Record<string, Window> {
    return JSON.parse(this.store.get("plan") ?? "{}") as Record<string, Window>;
  }

  /** Windows that haven't reset since they were reported. */
  private live() {
    const { budget } = this.config;
    const limits = { five_hour: budget.stop_at_5h_percent, seven_day: budget.stop_at_week_percent };
    return (Object.keys(WINDOWS) as (keyof typeof WINDOWS)[]).flatMap((key) => {
      const w = this.plan()[key];
      if (w?.utilization === undefined || !w.resetsAt || w.resetsAt * 1000 <= this.now().getTime()) return [];
      return [{ name: WINDOWS[key], percent: Math.round(w.utilization * 100), limit: limits[key], resetsAt: new Date(w.resetsAt * 1000) }];
    });
  }

  /** Why no run may start because of your plan usage, or null. */
  private held(): string | null {
    const w = this.live().find((x) => x.percent >= x.limit);
    if (!w) return null;
    const when = w.resetsAt.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: this.config.timezone });
    return `Holding back to save your Claude plan: ${w.name} usage is ${w.percent}% (my stop is ${w.limit}%). It resets ${when}.`;
  }

  /** What to tell you when take() said no. */
  why(kind: RunKind): string {
    return this.held() ?? `Daily ${kind} limit reached.`;
  }

  /** Counts a run if your plan usage and today's cap allow it. */
  take(kind: RunKind): boolean {
    const used = this.used(kind);
    if (used >= this.max(kind) || this.held()) return false;
    this.store.set(this.key(kind), String(used + 1));
    return true;
  }

  /** The SDK's cost figure is an estimate for visibility; plan usage is not billed. */
  addCost(usd: number): void {
    this.store.set(this.key("cost"), String(Number(this.store.get(this.key("cost")) ?? 0) + usd));
  }

  get paused(): boolean {
    return this.store.get("paused") === "1";
  }

  set paused(value: boolean) {
    this.store.set("paused", value ? "1" : "0");
  }

  summary(): string {
    const cost = Number(this.store.get(this.key("cost")) ?? 0);
    const plan = this.live().map((w) => `${w.name} ${w.percent}% (stops at ${w.limit}%)`).join(", ");
    return `${plan ? `Plan used: ${plan}.\n` : ""}Today: ${this.count("check")} checks, ${this.count("change")} changes, estimated token value $${cost.toFixed(2)} (not billed).${this.paused ? " Paused." : ""}`;
  }
}
