import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UploadPlan } from "../agent/output.ts";
import { uploadPrompt, uploadTask } from "../agent/prompt.ts";
import type { Runner } from "../agent/run.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import type { Caps } from "../limits/caps.ts";
import { log } from "../log.ts";
import { expand } from "../paths.ts";
import type { Approvals } from "../slack/approvals.ts";
import { cardBlocks, uploadBlocks } from "../slack/blocks.ts";
import type { Conversation } from "../slack/context.ts";
import type { Owner } from "../slack/notify.ts";
import type { Card, Incoming, SlackFile, UploadItem, UploadJob } from "../types.ts";
import { cleanName, detectType, uniqueNames } from "./files.ts";
import type { Bucket } from "./s3.ts";

export interface UploadDeps {
  config: Config;
  store: Store;
  caps: Caps;
  owner: Owner;
  approvals: Pick<Approvals, "request">;
  runner: Runner;
  bucket: Bucket;
  download: (file: SlackFile) => Promise<Buffer>;
  /** Files posted anywhere in the thread, for "please upload these" replies. */
  threadFiles: (incoming: Incoming) => Promise<SlackFile[]>;
  dir?: string;
}

export class Uploads {
  constructor(private d: UploadDeps) {}

  /** Downloads the files, lets Claude propose names, and DMs you the plan. Nothing is uploaded here. */
  async propose(incoming: Incoming, convo: Conversation): Promise<boolean> {
    const settings = this.d.config.uploads;
    const found = incoming.files?.length ? incoming.files : await this.d.threadFiles(incoming);
    if (!found.length) return false;

    const dir = join(expand(this.d.dir ?? "~/agent-worktrees/_uploads"), `${incoming.channel}-${incoming.ts}`.replace(/[^\w.-]/g, ""));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const skipped: string[] = [];
    const items: UploadItem[] = [];
    for (const file of found.slice(0, settings.max_files)) {
      if (file.size > settings.max_mb * 1_048_576) {
        skipped.push(`${file.name}: larger than ${settings.max_mb} MB`);
        continue;
      }
      const data = await this.d.download(file);
      const type = detectType(data);
      if (!type) {
        skipped.push(`${file.name}: not a supported image or MP4`);
        continue;
      }
      const path = join(dir, `file-${items.length + 1}.${type.ext}`);
      writeFileSync(path, data, { mode: 0o600 });
      items.push({ path, original: file.name, name: cleanName(file.name), ...type, size: data.length, exists: false });
    }
    if (found.length > settings.max_files) skipped.push(`${found.length - settings.max_files} more file(s) over the limit of ${settings.max_files}`);
    if (!items.length) {
      rmSync(dir, { recursive: true, force: true });
      await this.d.owner.dm(`Upload request from ${convo.who}: nothing I can upload.\n${skipped.join("\n")}`);
      return true;
    }

    const files = items.map((i) => ({ file: i.path, original: i.original }));
    const { result, costUsd } = await this.d.runner({
      stage: "check",
      cwd: dir,
      writeRoot: null,
      system: uploadPrompt(this.d.config),
      task: uploadTask(convo.who, convo.where, convo.context, files),
      conversation: convo.context,
      schema: UploadPlan,
      requestApproval: (r, signal) => this.d.approvals.request(r, `upload for ${convo.who}`, signal),
    });
    this.d.caps.addCost(costUsd);
    if (!result.is_upload_request) {
      rmSync(dir, { recursive: true, force: true });
      return false;
    }

    const prefix = settings.prefixes.find((p) => p === result.prefix) ?? settings.prefixes[0]!;
    const named = uniqueNames(
      items.map((i) => {
        const proposed = result.files.find((f) => f.file === i.path || i.path.endsWith(`/${f.file}`));
        return { ...i, name: proposed ? cleanName(proposed.name) : i.name };
      }),
    );
    const job: UploadJob = {
      incoming,
      who: convo.who,
      where: convo.where,
      permalink: convo.permalink,
      dir,
      prefix,
      items: await this.markExisting(prefix, named),
      note: [result.note, result.prefix === prefix ? "" : `Folder was not stated: using ${prefix}`, ...skipped].filter(Boolean).join("\n"),
    };
    const id = this.d.store.createUpload(job);
    await this.d.owner.dm(`Upload request from ${job.who}`, uploadBlocks(id, job, this.d.config.uploads.bucket, "open"));
    return true;
  }

  private markExisting(prefix: string, items: UploadItem[]): Promise<UploadItem[]> {
    return Promise.all(items.map(async (i) => ({ ...i, exists: await this.d.bucket.exists(`${prefix}${i.name}.${i.ext}`) })));
  }

  /** The edit form: "folder" plus one name per line, in order. Returns an error message, or null. */
  async rename(id: number, prefix: string, names: string): Promise<string | null> {
    const row = this.d.store.getUpload(id);
    if (row?.status !== "open") return "This upload was already handled.";
    if (!this.d.config.uploads.prefixes.includes(prefix)) return `Folder must be one of ${this.d.config.uploads.prefixes.join(", ")}`;
    const lines = names.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length !== row.job.items.length) return `Give exactly ${row.job.items.length} name(s), one per line.`;
    const items = uniqueNames(row.job.items.map((i, n) => ({ ...i, name: cleanName(lines[n]!) })));
    this.d.store.updateUpload(id, { ...row.job, prefix, items: await this.markExisting(prefix, items) });
    return null;
  }

  discard(id: number): boolean {
    const row = this.d.store.getUpload(id);
    if (!row || !this.d.store.moveUpload(id, "open", "discarded")) return false;
    rmSync(row.job.dir, { recursive: true, force: true });
    return true;
  }

  /** Runs only from your Upload button. */
  async upload(id: number): Promise<void> {
    const row = this.d.store.getUpload(id);
    if (!row || !this.d.store.moveUpload(id, "open", "uploading")) return;
    const { job } = row;
    const done: string[] = [];
    try {
      const now = await this.markExisting(job.prefix, job.items);
      if (now.some((i, n) => i.exists && !job.items[n]!.exists)) {
        this.d.store.updateUpload(id, { ...job, items: now });
        this.d.store.moveUpload(id, "uploading", "open");
        await this.d.owner.dm("A file now exists at one of those keys. Review again before replacing it.", uploadBlocks(id, { ...job, items: now }, this.d.config.uploads.bucket, "open"));
        return;
      }
      for (const item of job.items) {
        readFileSync(item.path); // fail with a clear error if the download is gone
        await this.d.bucket.put(`${job.prefix}${item.name}.${item.ext}`, item);
        done.push(this.d.bucket.url(job.prefix, item));
      }
    } catch (err) {
      log.error({ err: (err as Error).message }, "upload failed");
      this.d.store.moveUpload(id, "uploading", "open");
      await this.d.owner.dm(`❗ Upload failed after ${done.length}/${job.items.length} file(s): ${(err as Error).message.slice(0, 400)}${done.length ? `\nUploaded:\n${done.join("\n")}` : ""}`);
      return;
    }
    this.d.store.moveUpload(id, "uploading", "done");
    const cold = this.d.config.uploads.warm_cache ? await this.d.bucket.warm(done) : [];
    const replaced = job.items.filter((i) => i.exists).length;
    const card: Card = {
      incoming: job.incoming,
      who: job.who,
      where: job.where,
      permalink: job.permalink,
      context: "",
      project: "uploads",
      env: "prod",
      findings: [
        `Uploaded ${done.length} file(s) to s3://${this.d.config.uploads.bucket}/${job.prefix}`,
        cold.length ? `Not reachable through the CDN yet:\n${cold.join("\n")}` : "",
        replaced ? `${replaced} replaced an existing file: CloudFront may serve the old copy until its cache expires.` : "",
      ].filter(Boolean).join("\n"),
      reply: `Uploaded. Here ${done.length === 1 ? "is the link" : "are the links"}:\n${done.join("\n")}`,
      proposedChange: null,
      changeStarted: true,
    };
    const cardId = this.d.store.createCard(card);
    await this.d.owner.dm("Upload finished", cardBlocks(cardId, card, "open"));
    rmSync(job.dir, { recursive: true, force: true });
  }
}
