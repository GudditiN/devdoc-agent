import { pino } from "pino";

// Message text and tokens are never logged: only ids, decisions and errors.
export const log = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: ["token", "*.token", "headers.authorization"],
});
