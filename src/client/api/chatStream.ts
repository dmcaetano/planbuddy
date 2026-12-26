import { ApiError } from "./client";

/** Request the normal chat response, with optional search progress from newer servers. */
export async function postChat<T>(path: string, body: unknown, onSearching: () => void): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: "POST", credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "X-PlanBuddy-Client": "1" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, typeof data?.error === "string" ? data.error : res.statusText);
  }
  if (!res.headers.get("content-type")?.toLowerCase().includes("application/x-ndjson")) return res.json() as Promise<T>;
  if (!res.body) throw new Error("Chat response was empty.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let result: T | undefined;
  let receivedResult = false;
  const consume = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as { type?: string; result?: T; message?: string };
    if (event.type === "searching") onSearching();
    if (event.type === "error") throw new Error(typeof event.message === "string" ? event.message : "Chat failed.");
    if (event.type === "result" && event.result != null) { result = event.result; receivedResult = true; }
  };
  let done = false;
  while (!done) {
    const chunk = await reader.read();
    const { value } = chunk;
    done = chunk.done;
    pending += decoder.decode(value, { stream: !done });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    lines.forEach(consume);
  }
  consume(pending);
  if (!receivedResult) throw new Error("Chat response ended before the answer arrived.");
  return result as T;
}
