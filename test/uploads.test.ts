import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Runner } from "../src/agent/run.ts";
import { Store } from "../src/db.ts";
import { filterMessage } from "../src/filter.ts";
import { Caps } from "../src/limits/caps.ts";
import { cleanName, detectType, uniqueNames } from "../src/uploads/files.ts";
import { Uploads } from "../src/uploads/flow.ts";
import { Bucket } from "../src/uploads/s3.ts";
import { ME, testConfig } from "./helpers.ts";

process.env.LOG_LEVEL = "silent";
const UPLOADER = "U0UPLOADER0000";
const config = testConfig({ uploads: { enabled: true, requesters: [UPLOADER], warm_cache: false, aws_profile: "lumen-prod", bucket: "lumen-bucket", cdn_base: "https://d111111abcdef8.cloudfront.net", prefixes: ["gallery-images/", "files/"] } });
const png = Buffer.from("89504e470d0a1a0a", "hex");
const file = { id: "F1", name: "IMG 0001.PNG", url: "https://files.slack.com/x", size: 8 };
const raw = { channel: "D1", channel_type: "im", user: UPLOADER, text: "", ts: "1.1", subtype: "file_share", files: [{ id: "F1", name: "a.png", size: 8, url_private_download: file.url }] };

test("only listed uploaders start an upload", () => {
  assert.equal(filterMessage(config, raw).kind, "upload");
  assert.equal(filterMessage(config, { ...raw, user: "U9" }).kind, "skip");
  assert.equal(filterMessage(config, { ...raw, channel_type: "channel", text: "photo" }).kind, "skip");
  assert.equal(filterMessage(config, { ...raw, channel_type: "channel", text: `<@${ME}> upload` }).kind, "upload");
  assert.equal(filterMessage(testConfig(), raw).kind, "skip");
});

test("types come from content; names are cleaned and unique", () => {
  assert.equal(detectType(png)?.ext, "png");
  assert.equal(detectType(Buffer.from("#!/bin/sh\n")), null);
  assert.equal(detectType(Buffer.from("<svg onload=alert(1)>")), null);
  assert.equal(detectType(Buffer.from('<svg xmlns="x"></svg>'))?.ext, "svg");
  assert.equal(cleanName("../Aurora Sale (final).JPG"), "aurora-sale-final");
  assert.deepEqual(uniqueNames([{ name: "a", ext: "png" }, { name: "a", ext: "png" }]).map((i) => i.name), ["a", "a-2"]);
});

function setup(existing: string[] = []) {
  const store = new Store(":memory:");
  const calls: string[][] = [];
  const dms: string[] = [];
  const bucket = new Bucket(config.uploads, async (args) => {
    calls.push(args);
    if (args[1] === "head-object" && !existing.includes(args[args.indexOf("--key") + 1]!)) throw Object.assign(new Error("x"), { stderr: "An error occurred (404): Not Found" });
    return "";
  });
  const uploads = new Uploads({
    config, store, caps: new Caps(store, config), bucket,
    owner: { dm: async (t, b) => (dms.push(t + JSON.stringify(b ?? "")), "1"), update: async () => undefined },
    approvals: { request: async () => false },
    runner: (async () => ({ result: { is_upload_request: true, prefix: "somewhere-else/", files: [{ file: "file-1.png", name: "Aurora Poster" }], note: "" }, costUsd: 0 })) as Runner,
    download: async () => png,
    threadFiles: async () => [],
    dir: mkdtempSync(join(tmpdir(), "up-")),
  });
  const propose = () => uploads.propose({ channel: "D1", channelType: "im", user: UPLOADER, text: "upload", ts: "1.1", upload: true, files: [file] }, { who: "Quinn", where: "a DM", context: "Quinn: upload" });
  const puts = () => calls.filter((c) => c[1] === "cp");
  return { store, uploads, dms, propose, puts, existing };
}

test("nothing is uploaded until you press Upload, and only once", async () => {
  const s = setup();
  await s.propose();
  assert.equal(s.puts().length, 0);
  const job = s.store.getUpload(1)!.job;
  assert.equal(job.prefix, "gallery-images/", "an unknown folder falls back to an allowed one");
  assert.equal(job.items[0]!.name, "aurora-poster");
  await Promise.all([s.uploads.upload(1), s.uploads.upload(1)]);
  assert.equal(s.puts().length, 1);
  assert.equal(s.puts()[0]![3], "s3://lumen-bucket/gallery-images/aurora-poster.png");
  assert.match(s.dms.at(-1)!, /cloudfront\.net\/gallery-images\/aurora-poster\.png/);
  assert.equal(existsSync(job.dir), false);
});

test("a file that appears after review is not replaced unseen", async () => {
  const s = setup();
  await s.propose();
  s.existing.push("gallery-images/aurora-poster.png");
  await s.uploads.upload(1);
  assert.equal(s.puts().length, 0);
  assert.match(s.dms.at(-1)!, /REPLACES/);
  await s.uploads.upload(1);
  assert.equal(s.puts().length, 1);
});

test("renaming validates the folder and count; discard stops the upload", async () => {
  const s = setup();
  await s.propose();
  assert.match((await s.uploads.rename(1, "other/", "a"))!, /Folder/);
  assert.match((await s.uploads.rename(1, "files/", "a\nb"))!, /exactly 1/);
  assert.equal(await s.uploads.rename(1, "files/", "New Name.png"), null);
  assert.equal(s.store.getUpload(1)!.job.items[0]!.name, "new-name");
  s.uploads.discard(1);
  await s.uploads.upload(1);
  assert.equal(s.puts().length, 0);
});
