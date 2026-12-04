import { z } from "zod";

export const CheckResult = z.object({
  skip: z.boolean(),
  skip_reason: z.string().nullable(),
  project: z.string().nullable(),
  env: z.string().nullable(),
  findings: z.string(),
  suggested_reply: z.string(),
  proposed_change: z.string().nullable(),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const ChangeResult = z.object({
  summary: z.string(),
  links: z.array(z.string()),
  suggested_reply: z.string(),
  commit_message: z.string(),
});
export type ChangeResult = z.infer<typeof ChangeResult>;

export const SummaryResult = z.object({
  headline: z.string(),
  topics: z.array(z.object({ area: z.string(), status: z.enum(["done", "doing", "waiting"]), text: z.string(), url: z.string().nullable() })),
  next: z.array(z.object({ action: z.string(), who: z.string(), urgent: z.boolean(), url: z.string().nullable() })),
  others: z.array(z.object({ text: z.string(), url: z.string().nullable() })),
});

export const StandupResult = z.object({
  done: z.array(z.string()),
  today: z.array(z.string()),
  blockers: z.array(z.string()),
});

export const AskResult = z.object({
  answer: z.string(),
  start_change: z.boolean(),
  project: z.string().nullable(),
  env: z.string().nullable(),
  proposed_change: z.string().nullable(),
});
export type AskResult = z.infer<typeof AskResult>;

export const UploadPlan = z.object({
  is_upload_request: z.boolean(),
  prefix: z.string().nullable(),
  files: z.array(z.object({ file: z.string(), name: z.string() })),
  note: z.string(),
});
export type UploadPlan = z.infer<typeof UploadPlan>;

export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

/** Prefers the SDK's structured output; falls back to the JSON object in the final text. */
export function parseOutput<T>(schema: z.ZodType<T>, structured: unknown, text: string): T {
  if (structured !== undefined && structured !== null) return schema.parse(structured);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Claude did not return a JSON result");
  return schema.parse(JSON.parse(text.slice(start, end + 1)));
}
