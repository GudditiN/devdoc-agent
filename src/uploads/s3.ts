import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Config } from "../config.ts";
import type { UploadItem } from "../types.ts";

const run = promisify(execFile);

export type S3Cli = (args: string[]) => Promise<string>;
export const s3Cli: S3Cli = async (args) => {
  // Always real AWS: a leftover LocalStack override must not redirect an upload.
  const env = { ...process.env };
  delete env.AWS_ENDPOINT_URL;
  delete env.AWS_ENDPOINT_URL_S3;
  return (await run("aws", args, { env, timeout: 300_000 })).stdout;
};

export class Bucket {
  constructor(
    private config: Config["uploads"],
    private cli: S3Cli = s3Cli,
  ) {}

  private auth(): string[] {
    return ["--profile", this.config.aws_profile, "--region", this.config.region];
  }

  url(prefix: string, item: UploadItem): string {
    return `${this.config.cdn_base.replace(/\/+$/, "")}/${prefix}${item.name}.${item.ext}`;
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.cli(["s3api", "head-object", "--bucket", this.config.bucket, "--key", key, ...this.auth()]);
      return true;
    } catch (err) {
      const message = (err as { stderr?: string }).stderr || (err as Error).message;
      if (/\(404\)|Not Found/i.test(message)) return false;
      throw new Error(`Could not check s3://${this.config.bucket}/${key}: ${message.trim().slice(0, 200)}`);
    }
  }

  async put(key: string, item: UploadItem): Promise<void> {
    await this.cli(["s3", "cp", item.path, `s3://${this.config.bucket}/${key}`, "--content-type", item.contentType, "--no-progress", ...this.auth()]);
  }

  /** Fetches each URL twice, so CloudFront holds it before anyone opens the page. Returns the ones that failed. */
  async warm(urls: string[], get: typeof fetch = fetch): Promise<string[]> {
    const failed: string[] = [];
    for (const url of urls) {
      let ok = false;
      for (let pass = 0; pass < 2; pass++) {
        ok = await get(url, { signal: AbortSignal.timeout(60_000) }).then(
          async (r) => (await r.arrayBuffer(), r.ok),
          () => false,
        );
      }
      if (!ok) failed.push(url);
    }
    return failed;
  }
}
