import { recordAiUsage } from "../ai/usage.js";
import { getDb } from "../db/client.js";
import { env } from "../env.js";
import type { ChatMessage } from "../../shared/types.js";

/** Lower-case, accent-free, same length as the input so match offsets map back to the original text. */
export function fold(text: string): string {
  return text.split("").map((ch) => (ch.normalize("NFD")[0] ?? ch).toLowerCase()).join("");
}
const foldWords = (text: string) => ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

const STREET = "(?:rua|avenida|av|travessa|largo|praca|praceta|estrada|alameda|calcada|beco|street|st|road|rd|lane|ln|avenue|ave|boulevard|blvd|drive|dr|square|sq)";
const PRIVATE_PATTERNS: RegExp[] = [
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/gi,
  /(?:https?:\/\/|www\.)\S+/gi,
  /-?\d{1,3}\.\d{3,}\s*[,;]\s*-?\d{1,3}\.\d{3,}/g,
  /\+?\d[\d\s().-]{6,}\d/g,
  /\b\d{4}-\d{3}\b/g,
  /\b\d{5}(?:-\d{4})?\b(?=\s|$)/g,
  new RegExp(`\\b${STREET}\\.?\\s+(?:[\\p{L}'.-]+\\s+){0,4}(?:n[ºo.°]?\\s*)?\\d+[a-z]?\\b`, "giu"),
  new RegExp(`\\b\\d+[a-z]?,?\\s+(?:[\\p{L}'.-]+\\s+){0,3}${STREET}\\b\\.?`, "giu"),
];
const HEALTH_WORDS = /\b(?:allerg\w*|alerg\w*|diagnos\w*|medical|medic\w*|medicin\w*|medication|health|saude|disease|doenca|patient|paciente|symptom\w*|sintoma\w*|therapy|terapia|insulin\w*|pills?|comprimidos?|passport|passaporte|nif|iban|password|senha)\b/gi;

function blank(text: string, folded: string, pattern: RegExp): string {
  pattern.lastIndex = 0;
  const ranges: [number, number][] = [];
  for (const m of folded.matchAll(pattern)) ranges.push([m.index!, m.index! + m[0].length]);
  let out = text;
  for (const [a, b] of ranges.reverse()) out = out.slice(0, a) + " " + out.slice(b);
  return out;
}

function privateTerms(snapshot: string): string[] {
  const terms: string[] = [];
  try {
    const data = JSON.parse(snapshot) as Record<string, unknown>;
    const add = (value: unknown) => { if (typeof value === "string" && value.trim().length >= 3) terms.push(value.trim()); };
    const each = (value: unknown, fn: (item: Record<string, unknown>) => void) => { if (Array.isArray(value)) value.forEach((item) => item && typeof item === "object" && fn(item as Record<string, unknown>)); };
    each(data.people, (p) => { add(p.name); if (typeof p.name === "string") p.name.split(/\s+/).forEach(add); });
    each(data.circle, (p) => { add(p.name); if (typeof p.name === "string") p.name.split(/\s+/).forEach(add); });
    each(data.constraints, (c) => { add(c.text); add(c.note); add(c.notes); add(c.medication); });
    each(data.people, (p) => { add(p.notes); add(p.note); add(p.health); add(p.medication); });
  } catch { /* an unreadable snapshot means no known private records to remove */ }
  return terms;
}

/**
 * Removes (never refuses) what must not leave the app: emails, URLs, phone numbers, postcodes, street addresses with number,
 * coordinates, the names of people, and the text of private constraints/health/medication unless the user typed that word in
 * the current message. Tastes, cuisines, places, cities, dates and years stay. Returns null when nothing searchable is left.
 */
export function sanitizeSearchQuery(query: string, snapshot: string, userMessage = ""): string | null {
  let text = query.replace(/[\p{Cc}\p{Cf}]/gu, " ");
  for (const pattern of PRIVATE_PATTERNS) text = blank(text, fold(text), pattern);
  const typed = foldWords(userMessage);
  const terms = privateTerms(snapshot).sort((a, b) => b.length - a.length);
  for (const term of terms) {
    const words = foldWords(term).trim();
    if (!words || typed.includes(` ${words} `)) continue;
    const folded = fold(text);
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`, "giu");
    text = blank(text, folded, pattern);
  }
  const folded = fold(text);
  HEALTH_WORDS.lastIndex = 0;
  const typedHealth = new Set((fold(userMessage).match(HEALTH_WORDS) ?? []));
  for (const m of [...folded.matchAll(HEALTH_WORDS)].reverse()) {
    if (typedHealth.has(m[0])) continue;
    text = text.slice(0, m.index!) + " " + text.slice(m.index! + m[0].length);
  }
  const clean = text.replace(/\s+/g, " ").replace(/^[\s,;:.\-–]+|[\s,;:\-–]+$/g, "").trim().slice(0, 120).trim();
  return /\p{L}{2,}/u.test(clean) ? clean : null;
}
export const SEARCH_TIMEOUT_MS = 20000;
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
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) if (/^(?:utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
      const title = (typeof citation.title === "string" ? citation.title : url.hostname)
        .replace(/[\p{Cc}\p{Cf}<>]/gu, " ").trim().slice(0, 160);
      if (title && !out.some((s) => s.url === url.toString())) out.push({ title, url: url.toString() });
    } catch { /* malformed citation */ }
    if (out.length === 4) break;
  }
  return out;
}
async function dbQuota(userId: string): Promise<boolean> {
  const db = await getDb();
  const quota = await db.query(`INSERT INTO chat_web_quota (user_id, day, count) VALUES ($1, $2, 1) ON CONFLICT (user_id, day) DO UPDATE SET count = chat_web_quota.count + 1 WHERE chat_web_quota.count < 15 RETURNING count`, [userId, new Date().toISOString().slice(0, 10)]);
  return quota.rows.length > 0;
}
/** `takeQuota` is injectable so the live check can run without a database. */
export async function searchWeb(userId: string, query: string, onStart?: () => void, takeQuota: (userId: string) => Promise<boolean> = dbQuota): Promise<{text: string; sources: NonNullable<ChatMessage["sources"]>; status: "ok" | "limit" | "failed" | "off"}> {
  if (!env.WEB_SEARCH_ENABLED) return { text: "", sources: [], status: "off" };
  if (!env.OPENROUTER_API_KEY) return { text: "", sources: [], status: "failed" };
  try {
    if (!(await takeQuota(userId))) return { text: "", sources: [], status: "limit" };
    onStart?.();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-v4-flash",
          usage: { include: true },
          messages: [{ role: "user", content: query }],
          reasoning: { enabled: false },
          plugins: [{ id: "web", engine: "parallel", max_results: 4 }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("search unavailable");
      const data = await res.json() as { choices?: { message?: { content?: string; annotations?: unknown[] } }[] };
      recordAiUsage(data, "deepseek/deepseek-v4-flash", "web_search");
      const message = data.choices?.[0]?.message;
      return { text: typeof message?.content === "string" ? message.content.slice(0, 8000) : "", sources: cleanSources(message?.annotations), status: "ok" };
    } finally { clearTimeout(timer); }
  } catch { return { text: "", sources: [], status: "failed" }; }
}
