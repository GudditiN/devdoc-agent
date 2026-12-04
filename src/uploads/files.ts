export interface FileType {
  ext: string;
  contentType: string;
}

const t = (ext: string, contentType: string): FileType => ({ ext, contentType });

/** The type according to the file's content, never its name. Null for anything that isn't an image or MP4. */
export function detectType(data: Buffer): FileType | null {
  const hex = data.subarray(0, 4).toString("hex");
  const ascii = (from: number, to: number) => data.subarray(from, to).toString("latin1");
  if (hex.startsWith("ffd8ff")) return t("jpg", "image/jpeg");
  if (hex === "89504e47") return t("png", "image/png");
  if (ascii(0, 4) === "GIF8") return t("gif", "image/gif");
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return t("webp", "image/webp");
  if (hex === "00000100") return t("ico", "image/x-icon");
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand.startsWith("avi")) return t("avif", "image/avif");
    if (/^(heic|heix|mif1|heif)/.test(brand)) return t("heic", "image/heic");
    return t("mp4", "video/mp4");
  }
  const head = data.toString("utf8").trimStart();
  // An SVG can carry script, which would run from your CDN.
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) {
    return /<script|\son\w+\s*=|javascript:|<foreignObject/i.test(head) ? null : t("svg", "image/svg+xml");
  }
  return null;
}

export function cleanName(name: string): string {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, "");
  return base.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 80).replace(/-+$/, "") || "image";
}

/** Adds -2, -3… so no two files in one request share a key. */
export function uniqueNames<T extends { name: string; ext: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.map((item) => {
    let name = item.name;
    for (let n = 2; seen.has(`${name}.${item.ext}`); n++) name = `${item.name}-${n}`;
    seen.add(`${name}.${item.ext}`);
    return { ...item, name };
  });
}
