import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Card, CardStatus, Incoming, Pending, UploadJob, UploadStatus } from "./types.ts";

/** Local state: handled messages, queued messages, result cards and counters. */
export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS processed (key TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS queue (key TEXT PRIMARY KEY, incoming TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cards (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, card TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS uploads (id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL, job TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pending (key TEXT PRIMARY KEY, done INTEGER NOT NULL DEFAULT 0, item TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  /** Marks a message as handled. Returns false when it already was (edits, re-deliveries, catch-up). */
  claimMessage(key: string): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO processed (key) VALUES (?)").run(key).changes) === 1;
  }

  wasHandled(key: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM processed WHERE key = ?").get(key));
  }

  enqueue(key: string, incoming: Incoming): void {
    this.db.prepare("INSERT OR REPLACE INTO queue (key, incoming) VALUES (?, ?)").run(key, JSON.stringify(incoming));
  }

  dequeueAll(): Incoming[] {
    const rows = this.db.prepare("SELECT incoming FROM queue ORDER BY rowid").all() as { incoming: string }[];
    this.db.exec("DELETE FROM queue");
    return rows.map((r) => JSON.parse(r.incoming) as Incoming);
  }

  createCard(card: Card): number {
    return Number(
      this.db.prepare("INSERT INTO cards (status, card) VALUES ('open', ?)").run(JSON.stringify(card)).lastInsertRowid,
    );
  }

  getCard(id: number): { status: CardStatus; card: Card } | undefined {
    const row = this.db.prepare("SELECT status, card FROM cards WHERE id = ?").get(id) as
      | { status: CardStatus; card: string }
      | undefined;
    return row && { status: row.status, card: JSON.parse(row.card) as Card };
  }

  updateCard(id: number, card: Card): void {
    this.db.prepare("UPDATE cards SET card = ? WHERE id = ?").run(JSON.stringify(card), id);
  }

  /** Moves a card from one state to another. False when it wasn't in `from`, so a double click acts once. */
  moveCard(id: number, from: CardStatus, to: CardStatus): boolean {
    return Number(this.db.prepare("UPDATE cards SET status = ? WHERE id = ? AND status = ?").run(to, id, from).changes) === 1;
  }

  /** `atSeconds` dates something found later at the time it was sent. */
  addPending(key: string, item: Pending, atSeconds?: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO pending (key, item, at) VALUES (?, ?, coalesce(datetime(?, 'unixepoch'), datetime('now')))")
      .run(key, JSON.stringify(item), atSeconds ? Math.floor(atSeconds) : null);
  }

  donePending(key: string): void {
    this.db.prepare("UPDATE pending SET done = 1 WHERE key = ?").run(key);
  }

  recentPending(days: number): { key: string; item: Pending; done: boolean }[] {
    const rows = this.db
      .prepare("SELECT key, item, done FROM pending WHERE at >= datetime('now', ?) ORDER BY at")
      .all(`-${days} days`) as { key: string; item: string; done: number }[];
    return rows.map((r) => ({ key: r.key, item: JSON.parse(r.item) as Pending, done: r.done === 1 }));
  }

  openPending(days: number): { key: string; item: Pending }[] {
    return this.recentPending(days).filter((p) => !p.done);
  }

  /** Recent proposed changes you have neither started nor discarded. */
  waitingChanges(): Card[] {
    const rows = this.db.prepare("SELECT card FROM cards WHERE status != 'discarded' ORDER BY id DESC LIMIT 100").all() as { card: string }[];
    return rows.map((r) => JSON.parse(r.card) as Card).filter((c) => c.proposedChange && !c.changeStarted);
  }

  openUploads(): UploadJob[] {
    const rows = this.db.prepare("SELECT job FROM uploads WHERE status = 'open' ORDER BY id").all() as { job: string }[];
    return rows.map((r) => JSON.parse(r.job) as UploadJob);
  }

  createUpload(job: UploadJob): number {
    return Number(this.db.prepare("INSERT INTO uploads (status, job) VALUES ('open', ?)").run(JSON.stringify(job)).lastInsertRowid);
  }

  getUpload(id: number): { status: UploadStatus; job: UploadJob } | undefined {
    const row = this.db.prepare("SELECT status, job FROM uploads WHERE id = ?").get(id) as { status: UploadStatus; job: string } | undefined;
    return row && { status: row.status, job: JSON.parse(row.job) as UploadJob };
  }

  updateUpload(id: number, job: UploadJob): void {
    this.db.prepare("UPDATE uploads SET job = ? WHERE id = ?").run(JSON.stringify(job), id);
  }

  moveUpload(id: number, from: UploadStatus, to: UploadStatus): boolean {
    return Number(this.db.prepare("UPDATE uploads SET status = ? WHERE id = ? AND status = ?").run(to, id, from).changes) === 1;
  }

  get(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  set(key: string, value: string): void {
    this.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)").run(key, value);
  }
}
