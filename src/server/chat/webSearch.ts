import { getDb } from "../db/client.js";
import { env } from "../env.js";
import type { ChatMessage } from "../../shared/types.js";

// A query is released only if it is short, public and contains no known private record.
export function validateSearchQuery(query: string, snapshot: string): boolean {
  const q = query.trim();
  if (!q || q.length > 120 || /[\p{N}\p{Cc}\p{Cf}]/u.test(q)) return false;
  if (/@|https?:\/\/|www\.|\b(?:address|morada|residence|residência|rua|avenida|travessa|street|lane|road)\b/i.test(q)) return false;
  if (/\b(?:my|mine|our|ours|me|i|we|meu|minha|meus|minhas|nosso|nossa|nossos|nossas|eu|mim|comigo|fam[ií]lia|household|private|personal|pessoal|privad[oa]|password|senha|email|telefone|phone|passport|nif|iban|allerg\w*|alerg\w*|diagnos\w*|medical|m[eé]dic\w*|sa[uú]de|health|disease|doen[çc]a|patient|paciente|symptom\w*|sintoma\w*|medication|medicamento\w*)\b/i.test(q)) return false;
  try {
    const data = JSON.parse(snapshot) as Record<string, unknown>;
    const privateValues: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === "string") {
        if (value.trim().length >= 3) privateValues.push(value.trim());
      } else if (Array.isArray(value)) {
        value.forEach(collect);
      } else if (value && typeof value === "object") {
        for (const [key, field] of Object.entries(value)) {
          if (key === "name" && typeof field === "string") collect(field.split(/\s+/));
          if (["name", "text", "label", "id"].includes(key) || typeof field === "object") collect(field);
        }
      }
    };
    [data.people, data.circle, data.constraints, data.tastes, data.hunches, data.timeOff].forEach(collect);
    const normal = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const words = ` ${normal(q)} `;
    if (privateValues.map(normal).some(value => value && words.includes(` ${value} `))) return false;
  } catch { return false; }
  return true;
}
export function isExplicitSearch(message: string): boolean {
  return /\b(?:search (?:the )?(?:web|internet|online)|look (?:it )?up|google|pesquis[ae]|procura(?:r)? (?:na|pela) (?:net|internet|web))\b/i.test(message);
}
export function cleanSources(value: unknown): NonNullable<ChatMessage["sources"]> {
  if (!Array.isArray(value)) return [];
  const out: NonNullable<ChatMessage["sources"]> = [];
  for (const item of value) {
    const citation = item?.url_citation ?? item;
    try {
      const url = new URL(citation.url);
      if (url.protocol !== "https:" || url.username || url.password) continue;
      url.hash = ""; url.search = "";
      const title = (typeof citation.title === "string" ? citation.title : url.hostname)
        .replace(/[\p{Cc}\p{Cf}<>]/gu, " ").trim().slice(0, 160);
      if (title && !out.some((s) => s.url === url.toString())) out.push({ title, url: url.toString() });
    } catch { /* malformed citation */ }
    if (out.length === 4) break;
  }
  return out;
}
export async function searchWeb(userId: string, query: string, onStart?: () => void): Promise<{text: string; sources: NonNullable<ChatMessage["sources"]>; status: "ok" | "limit" | "failed" | "off"}> {
  if (!env.WEB_SEARCH_ENABLED) return { text: "", sources: [], status: "off" };
  if (!env.OPENROUTER_API_KEY) return { text: "", sources: [], status: "failed" };
  try {
    const db = await getDb();
    const quota = await db.query(`INSERT INTO chat_web_quota (user_id, day, count) VALUES ($1, $2, 1) ON CONFLICT (user_id, day) DO UPDATE SET count = chat_web_quota.count + 1 WHERE chat_web_quota.count < 15 RETURNING count`, [userId, new Date().toISOString().slice(0, 10)]);
    if (!quota.rows.length) return { text: "", sources: [], status: "limit" };
    onStart?.();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-v4-flash",
          messages: [{ role: "user", content: query }],
          reasoning: { enabled: false },
          plugins: [{ id: "web", engine: "parallel", max_results: 4 }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("search unavailable");
      const data = await res.json() as { choices?: { message?: { content?: string; annotations?: unknown[] } }[] };
      const message = data.choices?.[0]?.message;
      return { text: typeof message?.content === "string" ? message.content.slice(0, 8000) : "", sources: cleanSources(message?.annotations), status: "ok" };
    } finally { clearTimeout(timer); }
  } catch { return { text: "", sources: [], status: "failed" }; }
}
