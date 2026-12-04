export interface Note {
  title: string;
  content: string;
  expiry: string;
}

/** Calls one devdoc tool directly, for text the bot wrote itself and you approved word for word. */
export async function callNotes(mcpUrl: string, name: string, args: object, fetcher: typeof fetch = fetch): Promise<string> {
  const res = await fetcher(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Notes: HTTP ${res.status}`);
  const body = await res.text();
  // The answer comes as plain JSON or as a server-sent event.
  const data = body.trimStart().startsWith("{") ? body : (body.split("\n").filter((l) => l.startsWith("data:")).at(-1)?.slice(5) ?? "");
  const reply = JSON.parse(data) as { error?: { message: string }; result?: { isError?: boolean; content?: { text?: string }[] } };
  const text = reply.result?.content?.map((c) => c.text ?? "").join("") ?? "";
  if (reply.error || !reply.result || reply.result.isError) throw new Error(`Notes: ${(reply.error?.message ?? text).slice(0, 200) || "no answer"}`);
  return text;
}

export async function publishNote(mcpUrl: string, note: Note, fetcher?: typeof fetch): Promise<string> {
  const text = await callNotes(mcpUrl, "create_share_link", note, fetcher);
  const url = text.match(/https:\/\/[^\s"<>|]+\/v\/[\w-]+/)?.[0];
  if (!url || new URL(url).host !== new URL(mcpUrl).host) throw new Error("Notes: no link came back");
  return url;
}
