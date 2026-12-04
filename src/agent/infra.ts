/** Changes in infrastructure code that deserve a second look before you approve them. */
const ADDED: [RegExp, string][] = [
  [/RemovalPolicy\.DESTROY/g, "sets a resource to be destroyed on removal"],
  [/\b(autoDeleteObjects|autoDeleteImages|emptyOnDelete|force_destroy)\s*[:=]\s*true\b/g, "lets data be deleted automatically"],
  [/\b(deletionProtection(Enabled)?|terminationProtection|deletion_protection|prevent_destroy)\s*[:=]\s*false\b/g, "turns off deletion protection"],
  [/\bskip_final_snapshot\s*=\s*true\b/g, "skips the final database snapshot"],
  [/\bpublicReadAccess\s*:\s*true\b|0\.0\.0\.0\/0|\banyIpv[46]\(\)/g, "opens access to the internet"],
  [/\bactions\s*:\s*\[\s*["']\*["']|"Action"\s*:\s*"\*"|AdministratorAccess/g, "grants very wide permissions"],
];
/** Removing one of these usually deletes the real resource at the next deploy. */
const RESOURCE = /\bnew\s+[\w.]+\(\s*(this|scope|stack)\b|^\s*resource\s+"|\bType:\s*['"]?AWS::|"Type"\s*:\s*"AWS::/gm;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

export function infraRisks(before: string, after: string): string[] {
  const risks = ADDED.filter(([p]) => count(after, p) > count(before, p)).map(([, why]) => why);
  const removed = count(before, RESOURCE) - count(after, RESOURCE);
  if (removed > 0) risks.unshift(`removes ${removed} infrastructure resource${removed === 1 ? "" : "s"}`);
  return risks;
}
