const PATTERNS = [
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-[A-Za-z0-9-]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp)s?:\/\/[^\s:/@]+:[^\s@]+@\S+/g,
];

/** NAME=value where the name says it is secret: the name stays, the value goes. */
const ASSIGNMENT = /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*)(?!\[redacted\])["']?[^\s"'<>${}\[\]]{6,}["']?/g;

const SECRETISH = "(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|ENCRYPTION|CREDENTIAL)";
/** "NAME": "value" in JSON, for secret-looking names. */
const JSON_VALUE = new RegExp(`("[A-Z0-9_]*${SECRETISH}[A-Z0-9_]*"\\s*:\\s*")(?!\\[redacted\\])[^"<>]{6,}(?=")`, "g");

/** A quoted value given to a name that ends like a secret, in code or JSON: swaggerPassword: "…". */
const LITERAL = /\b([\w-]*(?:password|passwd|secret|token|api_?key|private_?key|secret_?key|access_?key)["'`]?\s*[:=]\s*)(["'`])(?!\[redacted\]|<)(?:(?!\2)[^\n$]){4,}\2/gi;

/** Removes things that look like credentials. A safety net, not a guarantee. */
export function redact(text: string): string {
  return PATTERNS.reduce((t, p) => t.replace(p, "[redacted]"), text).replace(ASSIGNMENT, "$1[redacted]").replace(JSON_VALUE, "$1[redacted]").replace(LITERAL, "$1$2[redacted]$2");
}

export const looksSecret = (text: string) => redact(text) !== text;
