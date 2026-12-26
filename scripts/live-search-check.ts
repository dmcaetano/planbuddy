// Live check of the chat web search against the real provider, with no database (in-memory fakes).
// Usage: OPENROUTER_KEY_FILE=/path/to/key.txt npx tsx scripts/live-search-check.ts
// Bundle check: npx esbuild scripts/live-search-check.ts --bundle --platform=node --format=esm
import { readFileSync } from "node:fs";

const keyFile = process.env.OPENROUTER_KEY_FILE;
if (!keyFile) {
  console.error("Set OPENROUTER_KEY_FILE to a text file containing an sk-or-v1- key.");
  process.exit(2);
}
const key = readFileSync(keyFile, "utf8").trim();
if (!key.startsWith("sk-or-v1-")) {
  console.error("The key file does not contain an sk-or-v1- key.");
  process.exit(2);
}
// env.ts reads the key at import time, so set it before the dynamic imports below.
process.env.OPENROUTER_API_KEY = key;
process.env.NODE_ENV = process.env.NODE_ENV === "test" ? "development" : (process.env.NODE_ENV ?? "development");

const { chatRespond } = await import("../src/server/ai/index.js");
const { sanitizeSearchQuery, searchWeb, isExplicitSearch } = await import("../src/server/chat/webSearch.js");

// In-memory stand-ins for what the database provides.
const snapshot = JSON.stringify({
  today: new Date().toISOString().slice(0, 10),
  homeBase: "Lisboa",
  people: [{ id: "p1", name: "Alice Ferreira", kind: "person", relationship: "partner", isYou: false }],
  constraints: [{ id: "c1", text: "peanut allergy", for: "Alice Ferreira", status: "verified" }],
  tastes: [{ id: "t1", text: "trilhos", polarity: "love", for: "Household" }, { id: "t2", text: "peixe", polarity: "love", for: "Household" }],
  hunches: [], timeOff: [], circle: [],
});
let used = 0;
const takeQuota = async () => ++used <= 15;

const questions = [
  "Há algum concerto em Lisboa a 27 de dezembro?",
  "A que horas abre hoje o Oceanário de Lisboa?",
  "What are good hiking trails near Sintra?",
  "Procura na net restaurantes de peixe em Cascais",
];

for (const question of questions) {
  const started = Date.now();
  const context = { message: question, seed: `live-${started}`, snapshot, history: [] as { role: "user" | "assistant"; content: string }[] };
  const first = await chatRespond(context);
  const asked = first.response.searchQuery?.trim() || null;
  const query = asked ? sanitizeSearchQuery(asked, snapshot, question) : null;
  const web = query ? await searchWeb("live-check-user", query, undefined, takeQuota) : null;
  const hasWeb = web?.status === "ok" && !!web.text && web.sources.length > 0;
  const final = hasWeb ? await chatRespond({ ...context, webData: web.text }) : first;
  console.log(JSON.stringify({
    question,
    explicit: isExplicitSearch(question),
    modelQuery: asked,
    query,
    searchStatus: web?.status ?? "not searched",
    reply: final.response.reply,
    sources: hasWeb ? web.sources : [],
    ms: Date.now() - started,
  }, null, 2));
}
